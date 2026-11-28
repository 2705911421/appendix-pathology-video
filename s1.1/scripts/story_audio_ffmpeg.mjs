import { writeFile } from 'node:fs/promises';
import { endianness } from 'node:os';
import path from 'node:path';
import { runMedia } from './media_probe.mjs';
import { rate } from './story_audio_timeline.mjs';

const stems = ['piano', 'cello', 'strings', 'plucks', 'pulse'];
const gains = [0, -3.5, -6.5, -4.5, -9.5];
const paperRoom = Object.freeze({ size: 0.44, damping: 0.72, wet: 0.22, dry: 0.88, width: 0.85 });
const rooms = [
  paperRoom,
  { size: 0.52, damping: 0.65, wet: 0.28, dry: 0.82, width: 0.85 },
  { size: 0.62, damping: 0.70, wet: 0.34, dry: 0.76, width: 0.95 },
  { size: 0.34, damping: 0.60, wet: 0.16, dry: 0.92, width: 0.90 },
];
const amplitude = db => 10 ** (db / 20);
const samplesFor = seconds => Math.round(seconds * rate);
const fit = samples => 'apad=whole_len=' + samples + ',atrim=end_sample=' + samples + ',asetpts=N/SR/TB';
const waveArgs = ['-ar', String(rate), '-ac', '2', '-c:a', 'pcm_s24le',
  '-map_metadata', '-1', '-fflags', '+bitexact'];
const ffmpeg = (args, verbosity = 'error') => runMedia('ffmpeg',
  ['-hide_banner', '-loglevel', verbosity, '-nostats', '-nostdin', '-xerror', '-y', ...args]);

async function writeFloatWave(file, data) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (endianness() === 'BE') bytes.swap32();
  const header = Buffer.alloc(56);
  header.write('RIFF');
  header.writeUInt32LE(48 + bytes.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 8, 28);
  header.writeUInt16LE(8, 32);
  header.writeUInt16LE(32, 34);
  header.write('fact', 36);
  header.writeUInt32LE(4, 40);
  header.writeUInt32LE(data.length / 2, 44);
  header.write('data', 48);
  header.writeUInt32LE(bytes.length, 52);
  await writeFile(file, [header, bytes]);
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function pinkNoise(samples, random) {
  const texture = Float64Array.from({ length: samples }, () => 2 * random() - 1);
  for (let row = 1; row <= 12; row++) {
    const stride = 2 ** row;
    for (let start = 0; start < samples; start += stride) {
      const value = 2 * random() - 1;
      const end = Math.min(start + stride, samples);
      for (let frame = start; frame < end; frame++) texture[frame] += value;
    }
  }
  return texture;
}

function cosine(fraction) {
  return 0.5 - 0.5 * Math.cos(Math.PI * fraction);
}

function envelope(time, attack, duration, curvature) {
  if (time < attack) return cosine(time / attack);
  return Math.expm1(curvature * (duration - time) / (duration - attack)) / Math.expm1(curvature);
}

function bandpass(source, centerAt, q) {
  const samples = new Float64Array(source.length);
  let state1 = 0;
  let state2 = 0;
  for (let index = 0; index < source.length; index++) {
    const radians = 2 * Math.PI * centerAt(index) / rate;
    const alpha = Math.sin(radians) / (2 * q);
    const divisor = 1 + alpha;
    const input = source[index] * alpha / divisor;
    const output = input + state1;
    state1 = state2 + 2 * Math.cos(radians) * output / divisor;
    state2 = -input - (1 - alpha) * output / divisor;
    samples[index] = output;
  }
  return samples;
}

function fixedBand(source, low, high) {
  const center = Math.sqrt(low * high);
  return bandpass(source, () => center, center / (high - low));
}

function dampedModes(tones, time) {
  return tones.reduce((sum, [frequency, level]) => sum + level * Math.sin(2 * Math.PI * frequency * time), 0);
}

function midiFrequency(pitch) {
  return 440 * 2 ** ((pitch - 69) / 12);
}

function brush(frames, random) {
  const attack = samplesFor(0.72 * 0.30);
  const rise = frame => cosine(Math.min(frame / (attack - 1), 1));
  const fall = frame => cosine(Math.min((frames - 1 - frame) / (frames - attack - 1), 1));
  const texture = bandpass(pinkNoise(frames, random),
    frame => frame < attack ? 360 + 920 * rise(frame) : 480 + 800 * fall(frame), 1.6);
  const direction = random() < 0.5 ? -1 : 1;
  return {
    sample: frame => texture[frame] * rise(frame) * fall(frame),
    pan: frame => direction * (-0.25 + 0.47 * frame / (frames - 1)),
  };
}

function wood(frames, random) {
  const felt = fixedBand(Float64Array.from({ length: frames }, () => 2 * random() - 1), 790, 3600);
  return {
    sample: (frame, time) => (
      dampedModes([[880, 1], [2150, 0.29]], time) * Math.exp(-time / 0.018)
        + 0.055 * felt[frame] * Math.exp(-time / 0.003)
    ) * cosine(Math.min(1, frame / 89)) * cosine(Math.min(1, (frames - 1 - frame) / 659)),
    pan: () => -0.10,
  };
}

function glass(frames) {
  const tones = [[77, 1], [84, 0.47], [93, 0.22]].map(([pitch, level]) => [midiFrequency(pitch), level]);
  return {
    sample: (_frame, time) => dampedModes(tones, time) * envelope(time, 0.18, (frames - 1) / rate, 3.8),
    pan: () => 0.06,
  };
}

function microscope(frames) {
  const tones = [[50, 1], [57, 0.49], [65, 0.22]].map(([pitch, level]) => [midiFrequency(pitch), level]);
  const lowpass = 1 - Math.exp(-2 * Math.PI * 860 / rate);
  let low = 0;
  let phase = 0;
  return {
    sample: (frame, time) => {
      const cents = 15 * cosine(frame / (frames - 1));
      phase += 2 ** (cents / 1200) / rate;
      low += lowpass * (dampedModes(tones, phase) - low);
      return low * envelope(time, 0.45, (frames - 1) / rate, 3);
    },
    pan: frame => -0.12 + 0.20 * frame / (frames - 1),
  };
}

function marimba(frames, random, pitch) {
  const fundamental = midiFrequency(pitch);
  const felt = fixedBand(Float64Array.from({ length: frames }, () => 2 * random() - 1), 180, 1350);
  return {
    sample: (frame, time) => {
      const phase = 2 * Math.PI * fundamental * time;
      const wood = Math.sin(phase) * Math.exp(-time / 0.13) + 0.2 * Math.sin(phase * 3.98) * Math.exp(-time / 0.055);
      const attack = cosine(Math.min(1, time / 0.006));
      const release = cosine(Math.min(1, (frames - 1 - frame) / samplesFor(0.10)));
      return (wood + 0.10 * felt[frame] * Math.exp(-time / 0.010)) * attack * release;
    },
    pan: () => 0.12,
  };
}

function page(frames, random) {
  const texture = fixedBand(pinkNoise(frames, random), 250, 880);
  return {
    sample: (frame, time) => texture[frame] * envelope(time, 0.10, (frames - 1) / rate, 2.6),
    pan: frame => -0.14 + 0.21 * frame / (frames - 1),
  };
}

const foley = {
  watercolor_brush_whoosh: { synthesize: brush, duration: 0.72, level: -16 },
  wood_clock_tick: { synthesize: wood, duration: 0.125, level: -16 },
  glass_thermal_shimmer: { synthesize: glass, duration: 1.28, level: -18 },
  microscope_dive_bloom: { synthesize: microscope, duration: 1.35, level: -15 },
  clinical_marimba_chime: { synthesize: marimba, duration: 0.62, level: -14 },
  warm_page_settle: { synthesize: page, duration: 0.55, level: -18 },
};

async function writeFoley(file, events, frames) {
  const data = new Float32Array(frames * 2);
  const random = mulberry32(20261128);
  for (const event of events) {
    const { synthesize, duration, level } = foley[event.name];
    const count = samplesFor(duration);
    const first = samplesFor(event.timeSec);
    const { sample, pan } = synthesize(count, random, event.pitch);
    const source = new Float32Array(count * 2);
    let peak = 0;
    for (let index = 0; index < count; index++) {
      const pressure = sample(index, index / rate);
      const angle = (pan(index) + 1) * Math.PI / 4;
      const left = pressure * Math.cos(angle);
      const right = pressure * Math.sin(angle);
      source[2 * index] = left;
      source[2 * index + 1] = right;
      peak = Math.max(peak, Math.abs(left), Math.abs(right));
    }
    const used = Math.min(count, frames - first);
    const gain = amplitude(level) / peak;
    for (let index = 0; index < used; index++) {
      const tail = used === count ? 1 : cosine(Math.min(1, (used - 1 - index) / samplesFor(0.010)));
      const position = (first + index) * 2;
      data[position] += source[2 * index] * gain * tail;
      data[position + 1] += source[2 * index + 1] * gain * tail;
    }
  }
  await writeFloatWave(file, data);
}

// Freeverb's public-domain delay tunings and feedback topology, represented by a finite
// stereo impulse so FFmpeg applies it with FFT convolution rather than real-time recursion.
async function writeRoom(file, { size, damping, wet, width }) {
  const length = samplesFor(3.4);
  const combDelays = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const diffusionDelays = [556, 441, 341, 225];
  const feedback = 0.70 + size * 0.28;
  const lowpass = damping * 0.40;
  const responses = [0, 23].map(spread => {
    const response = new Float64Array(length);
    const excitation = 0.015;
    for (const delay of combDelays) {
      const delayLine = new Float64Array(delay + spread);
      delayLine[0] = excitation;
      let low = 0;
      for (let sample = delayLine.length; sample < length; sample++) {
        const tap = sample % delayLine.length;
        const delayed = delayLine[tap];
        low = delayed * (1 - lowpass) + low * lowpass;
        response[sample] += delayed;
        delayLine[tap] = low * feedback;
      }
    }
    for (const delay of diffusionDelays) {
      const delayLine = new Float64Array(delay + spread);
      for (let sample = 0; sample < length; sample++) {
        const tap = sample % delayLine.length;
        const delayed = delayLine[tap];
        const input = response[sample];
        delayLine[tap] = input + delayed * 0.50;
        response[sample] = delayed - input;
      }
    }
    return response;
  });
  const ir = new Float32Array(length * 2);
  const same = 1.5 * wet * (1 + width);
  const cross = 1.5 * wet * (1 - width);
  for (let sample = 0; sample < length; sample++) {
    const tail = cosine(Math.min(1, (length - 1 - sample) / samplesFor(0.2)));
    ir[2 * sample] = (responses[0][sample] * same + responses[1][sample] * cross) * tail;
    ir[2 * sample + 1] = (responses[1][sample] * same + responses[0][sample] * cross) * tail;
  }
  await writeFloatWave(file, ir);
}

function roomGraph(name, irInput, { dry }) {
  return [
    '[' + name + ']asplit=2[' + name + 'dry][' + name + 'feed]',
    '[' + name + 'dry]volume=' + dry * 2 + '[' + name + 'direct]',
    '[' + name + 'feed]pan=stereo|FL=FL+FR|FR=FL+FR[' + name + 'center]',
    '[' + name + 'center][' + irInput + ':a]afir=irfmt=input:irnorm=-1:dry=1:wet=1:minp=256:maxp=4096[' + name + 'tail]',
    '[' + name + 'direct][' + name + 'tail]amix=inputs=2:normalize=0:duration=first[' + name + 'room]',
  ];
}

const high = (frequency, poles = 1) => 'highpass=f=' + frequency + ':p=' + poles;
const low = (frequency, poles = 1) => 'lowpass=f=' + frequency + ':p=' + poles;
const bell = (frequency, db, q) => 'equalizer=f=' + frequency + ':t=q:w=' + q + ':g=' + db;
const compress = (db, ratio, attack, release) =>
  'acompressor=threshold=' + amplitude(db) + ':ratio=' + ratio + ':attack=' + attack + ':release=' + release
  + ':knee=1:detection=peak';
const evalStereo = expression => "aeval=exprs='" + expression(0) + '|' + expression(1) + "':c=stereo";

function stemFilters() {
  const steep = (name, frequency) => [0.541196100146197, 1.306562964876377]
    .map(q => name + '=f=' + frequency + ':p=2:t=q:w=' + q);
  const saturation = evalStereo(channel => {
    const input = 'val(' + channel + ')';
    return '0.96*' + input + '+0.04*tanh(1.15*' + input + ')';
  });
  return [
    [high(65), 'lowshelf=f=220:t=q:w=0.707106781186548:g=1.5', bell(2600, -2, 1.2),
      'highshelf=f=3200:t=q:w=0.707106781186548:g=-6.5', low(6800), compress(-18, 2.2, 18, 180)],
    [high(45), bell(160, 1.8, 1), bell(2800, -3.5, 1.4), low(5500), compress(-20, 2.5, 25, 220)],
    [high(95), bell(2500, -4, 1), low(4800), compress(-22, 2, 35, 260)],
    [high(130), bell(1600, 1, 1.2), low(8500), 'adelay=0|' + samplesFor(0.008) + 'S'],
    [...steep('highpass', 32), ...steep('lowpass', 115), saturation],
  ];
}

function gainForStem(stem, gain, cueMap) {
  if (stem !== 'cello') return 'volume=' + gain + 'dB';
  const start = samplesFor(cueMap.get('S15').startSec);
  const end = samplesFor(cueMap.get('S18').endSec);
  const ramp = samplesFor(0.42);
  const rise = '(n-' + (start - ramp) + ')/' + ramp;
  const fall = '(' + (end + ramp) + '-n)/' + ramp;
  const boost = '1-cos(PI*clip(min(' + rise + ',' + fall + '),0,1))';
  return evalStereo(channel => 'val(' + channel + ')*pow(10,(' + gain + '+' + boost + ')/20)');
}

function finalFade(samples) {
  const fade = samplesFor(3);
  const start = samples - fade;
  const fraction = '(' + (samples - 1) + '-n)/' + (fade - 1);
  const multiplier = 'if(lt(n,' + start + '),1,(exp(8*' + fraction + ')-1)/(exp(8)-1))';
  return evalStereo(channel => 'val(' + channel + ')*' + multiplier);
}

async function peakDbfs(file) {
  const { stderr } = await ffmpeg(['-i', file, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-'], 'info');
  const overall = stderr.slice(stderr.lastIndexOf('Overall'));
  const peak = Number(/Peak level dB:\s*(-?[\d.]+)/u.exec(overall)?.[1]);
  if (!Number.isFinite(peak)) throw new Error('FFmpeg 无法检测有效音频峰值 ' + file);
  return peak;
}

export async function masterWithFfmpeg({ timeline, events, stage }) {
  const samples = timeline.totalSamples;
  const cueMap = new Map(timeline.cues.map(cue => [cue.id, cue]));
  const roomPaths = rooms.map((_, index) => path.join(stage, 'room-' + index + '.wav'));
  await Promise.all(rooms.map((room, index) => writeRoom(roomPaths[index], room)));

  const graph = [];
  const effects = stemFilters();
  for (const [index, stem] of stems.entries()) {
    graph.push('[' + index + ':a]' + effects[index].join(',') + '[' + stem + ']');
    const room = rooms[index];
    if (room) graph.push(...roomGraph(stem, stems.length + index, room));
    graph.push('[' + stem + (room ? 'room' : '') + ']' + gainForStem(stem, gains[index], cueMap)
      + ',' + fit(samples) + '[' + stem + 'mix]');
  }
  graph.push(stems.map(stem => '[' + stem + 'mix]').join('')
    + 'amix=inputs=5:duration=longest:normalize=0,' + high(28) + ',' + compress(-14, 1.8, 30, 200)
    + ',alimiter=limit=' + amplitude(-1.5) + ':attack=5:release=100:level=0:latency=1,'
    + fit(samples) + ',' + finalFade(samples) + '[bgm]');
  const stemPaths = stems.map(stem => path.join(stage, 'stems', 'stem_' + stem + '_dry.wav'));
  const bgm = path.join(stage, 'bgm_master.wav');
  await ffmpeg([...stemPaths, ...roomPaths].flatMap(file => ['-i', file]).concat(
    ['-filter_complex_threads', '1', '-filter_complex', graph.join(';'), '-map', '[bgm]', ...waveArgs, bgm],
  ));

  const dryFoley = path.join(stage, 'foley-fallback-dry.wav');
  const wetFoley = path.join(stage, 'foley-fallback-wet.wav');
  await writeFoley(dryFoley, events, samples);
  const wet = ['[0:a]anull[foley]', ...roomGraph('foley', 1, paperRoom), '[foleyroom]' + fit(samples) + '[fx]'];
  await ffmpeg(['-i', dryFoley, '-i', roomPaths[0], '-filter_complex_threads', '1',
    '-filter_complex', wet.join(';'), '-map', '[fx]', '-c:a', 'pcm_f32le', wetFoley]);
  const [bgmPeak, foleyPeak] = await Promise.all([peakDbfs(bgm), peakDbfs(wetFoley)]);
  await ffmpeg(['-i', wetFoley, '-af', 'volume=' + (bgmPeak - foleyPeak - 8) + 'dB,' + fit(samples),
    ...waveArgs, path.join(stage, 'sfx_master.wav')]);
  console.log('FFmpeg 完成 5 条分轨母带及 ' + events.length + ' 处拟音 · ' + samples + ' 样本/声道');
}
