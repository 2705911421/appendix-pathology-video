"""Apply the score's stem processing and synthesize picture-synchronous foley."""

from __future__ import annotations

import argparse
import importlib.metadata
import json
import math
import os
import tempfile
from contextlib import ExitStack
from pathlib import Path

import numpy as np
import soundfile as sf
from pedalboard import (
    Compressor,
    HighpassFilter,
    HighShelfFilter,
    Limiter,
    LowpassFilter,
    PeakFilter,
    Pedalboard,
    Reverb,
)
from scipy import signal


RATE = 44100
SEED = 20261128
ACTS = (("S01", "S05"), ("B02", "S09"), ("B03", "S14"),
        ("B05", "S18"), ("B06", "S22"), ("B07", "S26"))
COMPARISONS = (("S01", "S01"), ("S11", "S14"), ("S15", "S18"))
STEM_GAIN_DB = {"lead_strings": 0, "cello": -1, "ensemble": -2.5,
                "harp_piano": -10.5, "pizz_pulse": -11}
BOWED_STEMS = ("lead_strings", "cello", "ensemble")
METER_WINDOW = RATE // 100
BLOCK = METER_WINDOW * 1024
FOLEY_CALIBRATION_DB = -14.39845
MASK32 = 0xFFFFFFFF


def sample_at(seconds):
    return math.floor(seconds * RATE + 0.5)


def gain(db):
    return 10.0 ** (db / 20.0)


def decibels(amplitude):
    return 20.0 * math.log10(amplitude) if amplitude > 0 else None


def time_of(cue, key):
    return cue.get(f"{key}Sec", cue.get(key))


def read_timeline(timeline_file):
    data = json.loads(timeline_file.read_text(encoding="utf-8-sig"))
    cues = {}
    cursor = 0
    for cue in data["cues"]:
        cue_id = cue["id"]
        start, end = time_of(cue, "start"), time_of(cue, "end")
        if (cue_id in cues or not math.isfinite(start) or not math.isfinite(end)
                or abs(start - cursor) > 0.0001 or end <= start):
            raise ValueError(f"Invalid timeline boundaries at {cue_id}: {start!r}, {end!r}")
        cues[cue_id] = (start, end)
        cursor = end
    duration = data.get("totalDurationSec", data.get("duration", cursor))
    if not math.isfinite(duration) or duration < 3.5 or abs(duration - cursor) > 0.0001:
        raise ValueError(f"Timeline duration {duration!r} disagrees with final cue end {cursor}")
    return cues, sample_at(duration)


class Mulberry32:
    """JS Math.imul's low 32 bits with unsigned Python integer arithmetic."""

    def __init__(self, seed):
        self.state = seed

    def random(self):
        self.state = (self.state + 0x6D2B79F5) & MASK32
        mixed = ((self.state ^ (self.state >> 15)) * (self.state | 1)) & MASK32
        mixed ^= (mixed + ((mixed ^ (mixed >> 7)) * (mixed | 61))) & MASK32
        return ((mixed ^ (mixed >> 14)) & MASK32) / 4294967296

    def white(self, samples):
        return np.fromiter((2 * self.random() - 1 for _ in range(samples)),
                           dtype=np.float64, count=samples)

    def advance(self, draws):
        self.state = (self.state + 0x6D2B79F5 * draws) & MASK32


def voss_pink(samples, random, rows=12):
    # Each independent random row changes an octave slower than the row before it.
    pink = random.white(samples)
    for row in range(1, rows + 1):
        stride = 1 << row
        pink += np.repeat(random.white((samples + stride - 1) // stride), stride)[:samples]
    return pink / math.sqrt(rows + 1)


def process(board, audio):
    output = board.process(audio, RATE, reset=False)
    if output.shape != audio.shape:
        raise RuntimeError("Mastering effect returned a different sample count or stereo layout")
    return output


def room(room_size, damping, wet_level, dry_level, width):
    return Reverb(room_size=room_size, damping=damping, wet_level=wet_level,
                  dry_level=dry_level, width=width)


def paper_room():
    return room(0.44, 0.72, 0.22, 0.88, 0.85)


def stem_boards():
    return {
        "lead_strings": Pedalboard([
            HighpassFilter(110), PeakFilter(260, 1.5, 0.9),
            PeakFilter(1050, -2.5, 1.3), PeakFilter(2900, -3.2, 1.2),
            LowpassFilter(5400), Compressor(-18, 2.0, 25, 220),
            room(0.58, 0.62, 0.30, 0.80, 0.90),
        ]),
        "cello": Pedalboard([
            HighpassFilter(45), PeakFilter(175, 1.8, 1.0),
            PeakFilter(950, -3.0, 1.4), LowpassFilter(3600),
            Compressor(-19, 2.2, 28, 240), room(0.58, 0.64, 0.30, 0.80, 0.85),
        ]),
        "ensemble": Pedalboard([
            HighpassFilter(85), PeakFilter(2500, -4.0, 1.0), LowpassFilter(4400),
            room(0.68, 0.66, 0.38, 0.72, 1.0),
        ]),
        "harp_piano": Pedalboard([
            HighpassFilter(120), HighShelfFilter(2600, -7.5), LowpassFilter(4600),
            room(0.64, 0.72, 0.42, 0.65, 0.90),
        ]),
        "pizz_pulse": Pedalboard([
            HighpassFilter(33), LowpassFilter(5000),
            room(0.36, 0.68, 0.11, 0.92, 0.85),
        ]),
    }


def sine_ramp(frames):
    return (0.5 - 0.5 * np.cos(np.linspace(0, math.pi, frames)))


def end_fade(audio, first_frame, total_samples):
    fade_samples = sample_at(3.5)
    start = max(0, total_samples - fade_samples - first_frame)
    if start < len(audio):
        position = first_frame + np.arange(start, len(audio), dtype=np.float64)
        fraction = (total_samples - 1 - position) / (fade_samples - 1)
        audio[start:] *= (np.expm1(8 * fraction) / math.expm1(8))[:, None]


def blocks(samples):
    start = 0
    while start < samples:
        end = min(samples, start + BLOCK)
        if 0 < samples - end < 3:
            end = samples
        yield start, end
        start = end


def energy(samples):
    return float(np.einsum("ij,ij->", samples, samples, dtype=np.float64))


class Meter:
    def __init__(self):
        self.samples = 0
        self.loud_samples = 0
        self.peak = 0.0
        self.energy = 0.0

    def update(self, samples):
        if not np.isfinite(samples).all():
            raise ValueError("Non-finite audio samples in the mastering input or output")
        self.peak = max(self.peak, float(np.max(np.abs(samples))))
        self.energy += energy(samples)
        self.samples += len(samples)
        whole = len(samples) - len(samples) % METER_WINDOW
        # A 10 ms stereo window is active when its RMS exceeds -60 dBFS.
        level = gain(-60) ** 2
        window_profile = samples[:whole].reshape((-1, METER_WINDOW * 2))
        window_energies = np.einsum("ij,ij->i", window_profile, window_profile, dtype=np.float64)
        self.loud_samples += int(np.count_nonzero(window_energies > METER_WINDOW * 2 * level)) * METER_WINDOW
        if whole < len(samples) and energy(samples[whole:]) > (len(samples) - whole) * 2 * level:
            self.loud_samples += len(samples) - whole

    def as_json(self):
        return {
            "samples": self.samples,
            "peakDbfs": decibels(self.peak),
            "rmsDbfs": decibels(math.sqrt(self.energy / (2 * self.samples))),
            "activeSeconds": self.loud_samples / RATE,
        }


def master_bgm(stems, output, samples):
    boards = stem_boards()
    master = Pedalboard([
        HighpassFilter(28), Compressor(-14, 1.7, 35, 240),
        Limiter(threshold_db=-1.5, release_ms=100),
    ])
    dry_meters = {f"stem_{stem}_dry.wav": Meter() for stem in STEM_GAIN_DB}
    stem_meters = {stem: Meter() for stem in STEM_GAIN_DB}
    bowed_meter = Meter()
    bgm_meter = Meter()
    with ExitStack() as files:
        sources = {}
        for stem in STEM_GAIN_DB:
            name = f"stem_{stem}_dry.wav"
            source = files.enter_context(sf.SoundFile(stems / name))
            if source.samplerate != RATE or source.channels != 2 or source.frames != samples:
                raise ValueError(f"{name} must contain exactly {samples} stereo frames at {RATE} Hz"
                                 f" (got {source.frames} frames, {source.channels} channels,"
                                 f" {source.samplerate} Hz)")
            sources[stem] = source

        destination = files.enter_context(sf.SoundFile(output, mode="w", samplerate=RATE,
                                                       channels=2, format="WAV", subtype="PCM_24"))
        for start, end in blocks(samples):
            mixed = np.zeros((end - start, 2), dtype=np.float32)
            bowed = np.zeros_like(mixed)
            for stem, source in sources.items():
                raw = source.read(end - start, dtype="float32", always_2d=True)
                dry_meters[f"stem_{stem}_dry.wav"].update(raw)
                processed = process(boards[stem], raw) * gain(STEM_GAIN_DB[stem])
                stem_meters[stem].update(processed)
                mixed += processed
                if stem in BOWED_STEMS:
                    bowed += processed
            bowed_meter.update(bowed)
            mixed = process(master, mixed)
            end_fade(mixed, start, samples)
            bgm_meter.update(mixed)
            destination.write(mixed)

    if any(meter.loud_samples == 0 for meter in dry_meters.values()):
        silent = [name for name, meter in dry_meters.items() if meter.loud_samples == 0]
        raise ValueError("Silent dry stems at the -60 dBFS RMS activity gate: " + ", ".join(silent))
    if bgm_meter.loud_samples == 0 or bgm_meter.peak >= 1:
        raise ValueError("BGM master is silent or clipped")
    far_energy = stem_meters["harp_piano"].energy
    if far_energy <= 0:
        raise ValueError("The harp and piano stem has no measurable energy")
    difference = 10 * math.log10(bowed_meter.energy / far_energy)
    if difference < 8:
        raise ValueError(f"Bowed strings exceed harp/piano by only {difference:.2f} dB; expected at least 8 dB")
    dry_meters["bgm_master.wav"] = bgm_meter
    balance = {
        "stems": {stem: meter.as_json() for stem, meter in stem_meters.items()},
        "bowedRmsDbfs": bowed_meter.as_json()["rmsDbfs"],
        "harpPianoRmsDbfs": stem_meters["harp_piano"].as_json()["rmsDbfs"],
        "bowedOverHarpPianoDb": difference,
    }
    return dry_meters, balance


def foley_schedule(cues):
    events = []

    def add(name, cue, *, offset=None, progress=None, pitch=None):
        start, end = cues[cue]
        time = start + (offset if offset is not None else (end - start) * progress)
        if not start <= time < end:
            raise ValueError(f"{name} at {time:.6f}s falls outside cue {cue} ({start}–{end}s)")
        event = {"name": name, "cue": cue, "timeSec": time}
        if pitch is not None:
            event["pitch"] = pitch
        events.append(event)

    brush = "watercolor_brush_whoosh"
    add(brush, "S01", offset=0.30)
    for offset in (0.7, 1.4, 2.1, 2.8):
        add(brush, "S05", offset=offset)
    add(brush, "S10", offset=0.25)
    for cue in ("B01", "B02", "B03", "B03b", "B04", "B05", "B06", "B07", "B08"):
        add(brush, cue, progress=0.48)

    for cue, offsets in (("S03", (0.30, 0.78)), ("S04", (0.25, 0.67, 1.09))):
        for offset in offsets:
            add("wood_clock_tick", cue, offset=offset)
    add("glass_thermal_shimmer", "S04", progress=0.35)
    add("microscope_dive_bloom", "B03", progress=0.30)
    add("microscope_dive_bloom", "B04", progress=0.25)
    for cue, progress, pitch in (("S19", 0.45, 65), ("S20", 0.50, 69), ("S21", 0.02, 65),
                                 ("S21", 0.32, 67), ("S21", 0.65, 69)):
        add("clinical_marimba_chime", cue, progress=progress, pitch=pitch)
    add("warm_page_settle", "S26", offset=0.10)
    return sorted(events, key=lambda event: event["timeSec"])


def read_events(events_file, cues):
    expected = foley_schedule(cues)
    if events_file is None:
        return expected
    supplied = sorted(json.loads(events_file.read_text(encoding="utf-8-sig"))["events"],
                      key=lambda event: event["timeSec"])
    if len(supplied) != len(expected):
        raise ValueError(f"Expected {len(expected)} foley events; got {len(supplied)}")
    for event, target in zip(supplied, expected):
        time = event["timeSec"]
        fields = ("name", "cue", "pitch")
        if (any(event.get(field) != target.get(field) for field in fields)
                or not math.isfinite(time) or sample_at(time) != sample_at(target["timeSec"])):
            raise ValueError(f"Foley event {event!r} disagrees with cue alignment {target!r}")
    return supplied


def midi_hz(pitch):
    return 440 * 2 ** ((pitch - 69) / 12)


def time_grid(seconds):
    return np.arange(sample_at(seconds), dtype=np.float64) / RATE


def cosine_then_decay(samples, attack, exponent):
    rise = sample_at(attack)
    tail = np.linspace(1, 0, samples - rise)
    return np.concatenate((sine_ramp(rise), np.expm1(exponent * tail) / math.expm1(exponent)))


def panned(mono, pan):
    angle = (np.asarray(pan) + 1) * (math.pi / 4)
    return np.column_stack((mono * np.cos(angle), mono * np.sin(angle)))


def bandpass(samples, low, high):
    filters = signal.butter(2, (low, high), "bandpass", fs=RATE, output="sos")
    return signal.sosfilt(filters, samples)


def moving_bandpass(samples, frequencies, q):
    # RBJ constant-peak-gain bandpass, updated for each input sample.
    radians = 2 * math.pi * frequencies / RATE
    alpha = np.sin(radians) / (2 * q)
    a0 = 1 + alpha
    b0 = alpha / a0
    a1 = -2 * np.cos(radians) / a0
    a2 = (1 - alpha) / a0
    filtered = np.empty_like(samples)
    state1, state2 = 0.0, 0.0
    for index, (value, b0n, a1n, a2n) in enumerate(zip(samples, b0, a1, a2)):
        result = b0n * value + state1
        state1 = state2 - a1n * result
        state2 = -b0n * value - a2n * result
        filtered[index] = result
    return filtered


def watercolor_brush(random, _event):
    duration = 0.35 + 0.13 * random.random()
    samples = sample_at(duration)
    attack = sample_at(duration * 0.38)
    lift, settle = sine_ramp(attack), sine_ramp(samples - attack)[::-1]
    centers = 260 + 520 * sine_ramp(samples)
    texture = moving_bandpass(voss_pink(samples, random), centers, q=1.6)
    envelope = np.concatenate((lift, settle))
    direction = -1 if random.random() < 0.5 else 1
    pan = direction * np.linspace(-0.25, 0.22, samples)
    return panned(texture * envelope, pan)


def wood_clock(random, _event):
    time = time_grid(0.125)
    modes = np.sin(2 * math.pi * 880 * time) + 0.29 * np.sin(2 * math.pi * 2150 * time)
    felt = bandpass(random.white(len(time)), 790, 3600) * np.exp(-time / 0.003)
    pulse = (modes * np.exp(-time / 0.018) + 0.055 * felt)
    pulse[:90] *= sine_ramp(90)
    pulse[-660:] *= sine_ramp(660)[::-1]
    return panned(pulse, -0.10)


def glass_thermal(_random, _event):
    time = time_grid(1.28)
    modes = sum(weight * np.sin(2 * math.pi * midi_hz(pitch) * time)
                for weight, pitch in ((1.0, 77), (0.47, 84), (0.22, 93)))
    return panned(modes * cosine_then_decay(len(time), 0.18, 3.8), 0.06)


def microscope_dive(_random, _event):
    time = time_grid(1.35)
    cents = 15 * sine_ramp(len(time))
    speed = np.power(2, cents / 1200)
    phase = 2 * math.pi * np.cumsum(speed) / RATE
    modes = sum(weight * np.sin(midi_hz(pitch) * phase)
                for weight, pitch in ((1.0, 50), (0.49, 57), (0.22, 65)))
    lowpass = signal.butter(2, 860, "lowpass", fs=RATE, output="sos")
    voice = signal.sosfilt(lowpass, modes) * cosine_then_decay(len(time), 0.45, 3.0)
    return panned(voice, np.linspace(-0.12, 0.08, len(time)))


def clinical_marimba(random, event):
    time = time_grid(0.62)
    phase = 2 * math.pi * midi_hz(event["pitch"]) * time
    body = (np.sin(phase) * np.exp(-time / 0.13)
            + 0.2 * np.sin(phase * 3.98) * np.exp(-time / 0.055))
    mallet = bandpass(random.white(len(time)), 180, 1350) * np.exp(-time / 0.010)
    chime = body + 0.10 * mallet
    attack = sample_at(0.006)
    release = sample_at(0.10)
    chime[:attack] *= sine_ramp(attack)
    chime[-release:] *= sine_ramp(release)[::-1]
    return panned(chime, 0.12)


def warm_page(random, _event):
    time = time_grid(0.55)
    texture = bandpass(voss_pink(len(time), random), 250, 880)
    envelope = cosine_then_decay(len(time), 0.10, 2.6)
    return panned(texture * envelope, np.linspace(-0.14, 0.07, len(time)))


FOLEY = {
    "watercolor_brush_whoosh": (watercolor_brush, -24),
    "wood_clock_tick": (wood_clock, -16),
    "glass_thermal_shimmer": (glass_thermal, -18),
    "microscope_dive_bloom": (microscope_dive, -15),
    "clinical_marimba_chime": (clinical_marimba, -16),
    "warm_page_settle": (warm_page, -18),
}


def original_random_draws(name):
    def pink_draws(duration):
        samples = sample_at(duration)
        return sum((samples + (1 << row) - 1) >> row for row in range(13))

    if name == "watercolor_brush_whoosh":
        return pink_draws(0.72) + 1
    if name == "warm_page_settle":
        return pink_draws(0.55)
    if name == "wood_clock_tick":
        return sample_at(0.125)
    if name == "clinical_marimba_chime":
        return sample_at(0.62)
    return 0


def render_foley(events, samples):
    random = Mulberry32(SEED)
    track = np.zeros((samples, 2), dtype=np.float32)
    rendered = []
    overview_brush = 0
    for event in events:
        name = event["name"]
        synth, peak_db = FOLEY[name]
        event_random = Mulberry32(random.state)
        # Preserve every following event's noise even when a brush is shortened or dropped.
        random.advance(original_random_draws(name))
        if name == "watercolor_brush_whoosh" and event["cue"] == "S05":
            overview_brush += 1
            if overview_brush not in (1, 3):
                continue
        source = synth(event_random, event)
        source *= gain(peak_db) / float(np.max(np.abs(source)))
        first = sample_at(event["timeSec"])
        used = min(len(source), samples - first)
        if used < len(source):
            fade = min(used, sample_at(0.010))
            source[used - fade:used] *= sine_ramp(fade)[::-1, None]
        track[first:first + used] += source[:used]
        rendered.append({**event, "sample": first, "durationSec": used / RATE})

    return track, rendered


def master_foley(events, output, samples):
    track, rendered = render_foley(events, samples)
    reverb = paper_room()
    # Reuse the measured pre-refinement bus trim so each change is absolute.
    level = gain(FOLEY_CALIBRATION_DB)
    meter = Meter()
    with sf.SoundFile(output, mode="w", samplerate=RATE, channels=2,
                      format="WAV", subtype="PCM_24") as destination:
        for start, end in blocks(samples):
            chunk = process(reverb, track[start:end]) * level
            meter.update(chunk)
            destination.write(chunk)
    if meter.loud_samples == 0:
        raise ValueError("SFX master is silent at the -60 dBFS RMS activity gate")
    return meter, rendered


def measure_ranges(bgm, cello, cues, ranges):
    anchor = signal.butter(4, 250, "lowpass", fs=RATE, output="sos")

    def analyze(source, start, count):
        source.seek(start)
        power, low_power = 0, 0
        samples = 0
        state = np.zeros((len(anchor), 2, 2))
        for first, last in blocks(count):
            chunk = source.read(last - first, dtype="float32", always_2d=True)
            low, state = signal.sosfilt(anchor, chunk, axis=0, zi=state)
            power += energy(chunk)
            low_power += energy(low)
            samples += len(chunk)
        return power, low_power, samples * 2

    results = []
    with sf.SoundFile(bgm) as music, sf.SoundFile(cello) as cello_source:
        for index, (first_cue, last_cue) in enumerate(ranges, start=1):
            start, end = cues[first_cue][0], cues[last_cue][1]
            first_sample = sample_at(start)
            count = sample_at(end) - first_sample
            power, low_power, denominator = analyze(music, first_sample, count)
            _, cello_low_power, _ = analyze(cello_source, first_sample, count)
            results.append({
                "index": index,
                "firstCue": first_cue,
                "lastCue": last_cue,
                "startSec": start,
                "endSec": end,
                "rmsDbfs": decibels(math.sqrt(power / denominator)),
                "lowRmsDbfs": decibels(math.sqrt(low_power / denominator)),
                "lowEnergyPercent": low_power / power * 100 if power else 0,
                "celloLowRmsDbfs": decibels(math.sqrt(cello_low_power / denominator)),
            })
    return results


def master(args):
    cues, samples = read_timeline(args.timeline)
    events = read_events(args.sfx_events, cues)
    audio_dir = args.audio_dir
    stems = audio_dir / "stems"
    versions = {name: importlib.metadata.version(name)
                for name in ("pedalboard", "numpy", "scipy", "soundfile")}
    with tempfile.TemporaryDirectory(prefix=".story-master-", dir=audio_dir) as tmp:
        staged = Path(tmp)
        bgm_file = staged / "bgm_master.wav"
        sfx_file = staged / "sfx_master.wav"
        meters, balance = master_bgm(stems, bgm_file, samples)
        bgm_peak = meters[bgm_file.name].peak
        meters[sfx_file.name], rendered_events = master_foley(events, sfx_file, samples)
        if args.metrics is not None:
            cello = stems / "stem_cello_dry.wav"
            result = {
                "engine": "pedalboard",
                "versions": versions,
                "sampleRate": RATE,
                "totalSamples": samples,
                "seed": SEED,
                "tracks": {name: meter.as_json() for name, meter in meters.items()},
                "mixBalance": balance,
                "acts": measure_ranges(bgm_file, cello, cues, ACTS),
                "comparisons": measure_ranges(bgm_file, cello, cues, COMPARISONS),
                "sfxEvents": rendered_events,
                "sfxPeakBelowBgmDb": decibels(bgm_peak / meters[sfx_file.name].peak),
            }
            metrics = json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2) + "\n"
            args.metrics.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", prefix=".story-metrics-",
                                             dir=args.metrics.parent, delete=False) as pending:
                pending.write(metrics)
            try:
                os.replace(pending.name, args.metrics)
            finally:
                Path(pending.name).unlink(missing_ok=True)
        for file in (bgm_file, sfx_file):
            os.replace(file, audio_dir / file.name)
    print("Stem                      Dry RMS dBFS    Post-fader RMS dBFS")
    for stem in STEM_GAIN_DB:
        dry = meters[f"stem_{stem}_dry.wav"].as_json()["rmsDbfs"]
        wet = balance["stems"][stem]["rmsDbfs"]
        print(f"{stem:24s} {dry:12.2f} {wet:20.2f}")
    print(f"Bowed group {balance['bowedRmsDbfs']:.2f} dBFS | harp/piano "
          f"{balance['harpPianoRmsDbfs']:.2f} dBFS | +{balance['bowedOverHarpPianoDb']:.2f} dB")
    print(f"Pedalboard {versions['pedalboard']} mastered 5 stems and {len(rendered_events)} foley events"
          f" to {samples} stereo frames at {RATE} Hz each.")


if __name__ == "__main__":
    project = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeline", type=Path, default=project / "out" / "master_timeline.json")
    parser.add_argument("--audio-dir", type=Path, default=project / "audio")
    parser.add_argument("--metrics", type=Path)
    parser.add_argument("--sfx-events", type=Path)
    master(parser.parse_args())
