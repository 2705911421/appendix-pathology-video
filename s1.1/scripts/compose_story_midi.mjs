import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ToneMidi from '@tonejs/midi';
import { Chord, Note } from 'tonal';
import { audioDir, loadStoryAudioTimeline } from './story_audio_timeline.mjs';

const { Midi } = ToneMidi;
const seed = 20261128;
const ppq = 960;
const stems = {
  piano: [0, 0], cello: [42], strings: [49, 49], plucks: [12, 45, 46], pulse: [47],
};
const anchors = new Set(['S04', 'S05', 'S10', 'S18', 'S19', 'S25', 'S26']);
const protectedCues = new Set(['S01', 'S23', 'S24', 'S25', 'S26']);
// Draw positions within the approved performance, from the same seeded sequence.
const approvedDraws = { B07: 2744, S23: 2748, S24: 2824, B08: 2900, S25: 2904, S26: 3042 };
const pivotPitches = { S02: ['A4', 'F4'], B02: ['F4'], B03: ['D4'], S11: ['A4'],
  B05: ['A4'], B06: ['F4'], B07: ['F4'], B08: ['A4'] };
const pivotPreroll = 1.2;
const pivotPostroll = 1.3;
const fadePreroll = 1.5;
const pizzicatoExpression = 95;
const actPlan = [
  { style: 'theme', bpm: 74, mode: 'F major', cues: { S01: ['Fmaj9', 'Dm9', 'Bbmaj7', 'C6sus4', 'C6'] } },
  { style: 'unease', bpm: 72, mode: 'D minor', fixedBars: true, cues: {
    S02: ['Dm9', 'Bbmaj7/D'], S03: ['Gm7', 'Asus4', 'Dm9', 'Bbmaj7/D', 'Gm7', 'Asus4', 'Gm7', 'Asus4'],
  } },
  { style: 'urgent', bpm: 78, mode: 'D minor', cues: {
    B01: ['Dm(add9)'], S04: ['C/E', 'Fmaj7', 'Gm9', 'A7sus4'],
  } },
  { style: 'overview', bpm: 78, mode: 'F major / D Dorian', cues: { S05: ['Bbmaj7', 'C6', 'Dm9', 'Fmaj9'] } },
  { style: 'healthy', bpm: 80, mode: 'F major', cues: { B02: ['Fmaj9'], S06: ['Fmaj9', 'C/E'] } },
  { style: 'study', bpm: 80, mode: 'D Dorian', cues: {
    S07: ['Dm9', 'G13'], S08: ['G13', 'Bbmaj7'], S09: ['Bbmaj7', 'A7sus4'],
  } },
  { style: 'ink', bpm: null, mode: 'D Dorian', cues: { B03: ['Dm9'], S10: ['Dm9'], B03b: ['Dm9'] } },
  { style: 'micro', bpm: 88, mode: 'D Dorian / D minor', cues: {
    S11: ['Dm9', 'Fmaj7/C'], S12: ['G9/B'], S13: ['Bbmaj7'], B04: ['Am7'], S14: ['Am7'],
  } },
  { style: 'crisis', bpm: 70, mode: 'D minor', cues: {
    B05: ['Dm(add9)'], S15: ['Dm(add9)', 'Bbmaj7/D'], S16: ['Gm9'], S17: ['EbMaj7(#11)', 'A7sus4'], S18: ['Dm'],
  } },
  { style: 'diagnosis', bpm: 82, mode: 'Bb major / F major', fixedBars: true, cues: {
    B06: ['Dm', 'Gm7', 'C9sus4', 'Bbmaj7'], S19: ['Bbmaj7', 'F/A', 'Gm7', 'C9sus4'],
    S20: ['Gm7', 'F/A', 'Bbmaj7', 'C9sus4'],
  } },
  { style: 'treatment', bpm: 72, mode: 'F major', fixedBars: true, cues: {
    S21: ['Fmaj7', 'Dm7', 'Bbmaj7', 'Csus4'], S22: ['Fmaj7', 'Dm7', 'Bbmaj7', 'Csus4'],
  } },
  { style: 'reflect', bpm: 68, mode: 'D minor / F major', cues: {
    B07: ['Dm9'], S23: ['Dm9', 'Bbmaj7'], S24: ['Fmaj9/C', 'C6'],
  } },
  { style: 'theme', bpm: 74, mode: 'F major', cues: {
    B08: ['Fmaj9'], S25: ['Fmaj9', 'Dm9', 'Bbmaj7', 'C6sus4', 'Fmaj9'],
  } },
  { style: 'credits', bpm: null, mode: 'F major', cues: { S26: ['Fmaj9'] } },
];

// Positions and lengths are in beats. Bars 1, 2 and 4 leave deliberate space.
const ricePaperMotif = [
  [[0, 'A4', 1.5], [1.5, 'C5', .5], [2, 'G4', 1]],
  [[0, 'F4', 1.5], [1.5, 'A4', .5], [2, 'E4', 1]],
  [[0, 'D4', 1], [1, 'F4', 1], [2, 'A4', 1.5], [3.5, 'G4', .5]],
  [[0, 'G4', 2]],
];
const healthyVariation = [ricePaperMotif[0], [[0, 'E4', 1.5], [1.5, 'G4', .5], [2, 'C5', 1.05]]];
// Eight bars of rising, returning and descending gestures, voiced from each local chord.
const arpeggioPhrase = [
  [[.75, 64, .72], [1.75, 67, 1.02], [2.75, 71, .94]],
  [[.50, 62, .67], [1.45, 65, .81], [2.45, 69, 1.02], [3.45, 66, .43]],
  [[.65, 64, .58], [1.30, 69, .55], [2.05, 72, .88], [3.15, 67, .66]],
  [[.80, 65, 1.08], [2.10, 70, .91], [3.15, 66, .77]],
  [[.40, 62, .62], [1.10, 65, .66], [1.90, 69, .76], [2.80, 74, .89]],
  [[.55, 64, .68], [1.30, 70, .64], [2.05, 72, .77], [2.95, 67, .78]],
  [[.68, 67, .72], [1.50, 72, .76], [2.40, 69, 1.06], [3.50, 64, .42]],
  [[.82, 70, .95], [2.05, 67, 1.00], [3.14, 64, .68]],
];
const bridgeVoices = {
  B01: ['cello', 0, 50], B02: ['piano', 0, 65], B03: ['plucks', 2, 69],
  B03b: ['plucks', 2, 69], B04: ['strings', 1, 69], B05: ['piano', 0, 64],
  B07: ['cello', 0, 50], B08: ['strings', 1, 69],
};

function mulberry32(initialSeed, drawOffset = 0) {
  let state = (initialSeed + Math.imul(drawOffset, 0x6D2B79F5)) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const clip = (value, low, high) => Math.min(high, Math.max(low, value));
const chroma = pitch => ((pitch % 12) + 12) % 12;

function resolveChord(symbol) {
  const spelling = { 'Dm(add9)': 'Dmadd9', 'EbMaj7(#11)': 'Ebmaj7#11', C6sus4: 'Csus4' };
  const harmony = Chord.get(spelling[symbol] ?? symbol);
  if (harmony.empty) throw new Error(`无法解析和弦 ${symbol}`);
  const tones = harmony.notes.map(tone => Note.chroma(tone));
  if (symbol === 'C6sus4') tones.push(Note.chroma('A'));
  return { symbol, bass: Note.chroma(harmony.bass || harmony.tonic), tones };
}

function pitchNear(tones, target, low, high) {
  const candidates = [];
  for (let pitch = low; pitch <= high; pitch++) if (tones.includes(chroma(pitch))) candidates.push(pitch);
  if (!candidates.length) throw new Error(`音域 ${low}–${high} 中找不到和弦音（${tones.join(', ')}）`);
  return candidates.reduce((nearest, pitch) => Math.abs(target - pitch) < Math.abs(target - nearest) ? pitch : nearest);
}

function makeCells(timeline) {
  const cuePlan = new Map(actPlan.flatMap(({ cues, ...section }) => Object.entries(cues)
    .map(([id, symbols]) => [id, { ...section, symbols }])));
  let ticks = 0;
  const cells = timeline.cues.flatMap(cue => {
    const config = cuePlan.get(cue.id);
    if (!config) throw new Error(`缺少 ${cue.id} 的配器和和声`);
    const { style, bpm, mode, symbols, fixedBars } = config;
    const duration = cue.endSec - cue.startSec;
    const tempo = bpm ?? 64;
    const isBridge = cue.type === 'bridge';
    const isTheme = style === 'theme' && !isBridge;
    const count = isTheme ? 5 : fixedBars ? symbols.length : isBridge || style === 'credits' ? 1
      : Math.max(symbols.length, Math.round(duration * tempo / 240));
    const bridgeBeats = clip(Math.round(duration * tempo / 60), 1, 4);
    const beatSizes = isTheme ? [4, 4, 4, 2, 2] : Array(count).fill(isBridge ? count > 1 ? 1 : bridgeBeats : 4);
    const beatsInCue = beatSizes.reduce((sum, beats) => sum + beats, 0);
    if (duration / beatsInCue < .035) throw new Error(`${cue.id} 无法容纳指定乐句，时间轴节点过短`);
    let elapsedBeats = 0;
    return beatSizes.map((beats, index) => {
      const start = cue.startSec + duration * elapsedBeats / beatsInCue;
      elapsedBeats += beats;
      const end = index === count - 1 ? cue.endSec : cue.startSec + duration * elapsedBeats / beatsInCue;
      const cell = { cue, index, count, style, bpm, mode, beats, start, end, ticks, beat: (end - start) / beats,
        harmony: resolveChord(symbols[Math.min(symbols.length - 1, Math.floor(index * symbols.length / count))]) };
      ticks += beats * ppq;
      return cell;
    });
  });
  if (new Set(timeline.cues.map(({ id }) => id)).size !== cuePlan.size) throw new Error('时间轴未覆盖完整的六幕乐谱');
  return cells;
}

function makeScore(timeline, cells) {
  let random = mulberry32(seed);
  function gaussian() {
    return Math.sqrt(-2 * Math.log(Math.max(1 / 4294967296, random()))) * Math.cos(2 * Math.PI * random());
  }
  const notes = [];
  const transitionNotes = [];
  const approved = timeline.cues.filter(cue => protectedCues.has(cue.id));
  const pivots = timeline.cues.filter(cue => pivotPitches[cue.id]).map(({ id, startSec }) => {
    const first = startSec - pivotPreroll;
    const last = startSec + pivotPostroll;
    const prev = approved.find(cue => cue.startSec < startSec && cue.endSec > first && cue.endSec <= startSec);
    const next = approved.find(cue => cue.startSec >= startSec && cue.startSec < last);
    return { cue: id, cutSec: startSec, startSec: first, endSec: last, fadeStartSec: startSec - fadePreroll,
      supportStartSec: prev?.endSec ?? first, supportEndSec: next?.startSec ?? last, pitches: pivotPitches[id] };
  });
  const smooth = x => .5 - .5 * Math.cos(Math.PI * clip(x, 0, 1));
  function transitionLevel(cue, time) {
    if (protectedCues.has(cue) || cue === 'B07' || cue === 'B08') return 1;
    const pivot = pivots.find(item => item.fadeStartSec <= time && time < item.endSec);
    if (!pivot) return 1;
    if (time < pivot.cutSec) return 1 - .31 * smooth((time - pivot.fadeStartSec) / fadePreroll);
    return .73 + .27 * smooth((time - pivot.cutSec) / pivotPostroll);
  }
  function play(cell, stem, midi, beat, duration, velocity, options = {}) {
    const { channel = 0, touch = 'ensemble', rolled = 0, exact = false, expressive, until = cell.end } = options;
    const shift = gaussian();
    const offset = exact ? 0 : touch === 'bass' ? clip(shift * .0015, -.003, .003)
      : touch === 'right' ? clip(.0065 + shift * .0018, .004, .009) : clip(shift * .004, -.008, .008);
    const start = Math.max(cell.cue.startSec, cell.start + beat * cell.beat + offset + rolled);
    const end = Math.min(until, start + duration * cell.beat);
    const range = ({ bass: [36, 52], right: [50, 72] })[touch]
      ?? ({ plucks: [42, 62], pulse: [30, 46] })[stem] ?? [1, 127];
    const level = clip(Math.round((velocity + gaussian() * 2.2) * transitionLevel(cell.cue.id, start)), ...range);
    if (end - start < .012) return;
    const note = { stem, channel, midi, start, end, level, cue: cell.cue.id, expressive };
    notes.push(note);
    return note;
  }

  function piano(cell, { airy = false, sparse = false, chord = false, final = false, thematic = false } = {}) {
    const { harmony, index, cue, beats } = cell;
    const hasLowPulse = ['unease', 'urgent'].includes(cell.style);
    const bass = pitchNear([harmony.bass], airy || hasLowPulse || cell.style === 'micro' ? 53 : 46,
      airy || hasLowPulse ? 48 : 41, 57);
    const anchor = index === 0;
    const bassDuration = final ? beats * .97 : airy ? 1.26 : sparse ? .93 : thematic ? 1.62 : 1.38;
    const root = play(cell, 'piano', bass, 0, bassDuration, sparse ? 40 : thematic ? 43 : 45, { touch: 'bass', exact: anchor });

    if (chord || final) {
      const upper = [];
      const ordered = [...new Set(harmony.tones.filter(tone => tone !== harmony.bass))];
      for (const tone of ordered) upper.push(pitchNear([tone], final ? 68 : 65, 60, 75));
      upper.sort((a, b) => a - b);
      let roll = root.start - cell.start;
      for (const [voice, pitch] of upper.slice(0, final ? 4 : 2).entries()) {
        roll += .014 + random() * .008;
        play(cell, 'piano', pitch, 0, final ? beats * .93 : 1.13, 53 + voice * 2, {
          touch: 'right', rolled: roll, exact: true,
        });
      }
      if (final) return;
    }

    if (thematic) {
      const motif = cell.style === 'healthy' ? healthyVariation : ricePaperMotif;
      for (const [beat, note, length] of motif[index] ?? []) {
        const emphasis = cue.id === 'S25' ? 4 : cell.style === 'healthy' ? -2 : 0;
        play(cell, 'piano', Note.midi(note), beat, length, 61 + emphasis - (beat > 0 ? 4 : 0), { touch: 'right' });
      }
      const countertone = ['E4', 'C4', undefined, 'F4'][index];
      if (countertone && cell.style === 'theme') play(cell, 'piano', Note.midi(countertone), .58, .88, 50, { touch: 'right' });
      if (index === 4 && cue.id === 'S25') {
        play(cell, 'piano', Note.midi('A4'), .24, 1.40, 52, { touch: 'right' });
        play(cell, 'piano', Note.midi('E5'), .59, .82, 51, { touch: 'right' });
      }
      return;
    }

    const color = harmony.tones.filter(tone => tone !== harmony.bass);
    if (beats >= 3) {
      const phrases = airy ? [[1.5, 74, .65], [2.65, 76, .72]]
        : sparse ? (index % 2 ? [[2.45, 65, .71]] : [[1.6, 67, .84]])
          : index % 3 === 1 ? [[1, 66, .65], [2.5, 73, .78]]
            : [[.85, 64, .58], [2.1, 69, .72], [2.9, 65, .53]];
      for (const [offset, aim, length] of phrases) {
        play(cell, 'piano', pitchNear(color, aim, 60, 79), offset, length, airy ? 53 : 55, { touch: 'right' });
      }
      if (!airy && !sparse && index % 2 === 0) {
        const fifth = chroma(harmony.bass + 7);
        const tone = harmony.tones.includes(fifth) ? fifth : harmony.bass;
        const support = pitchNear([tone, ...harmony.tones], 54, 48, 57);
        play(cell, 'piano', support, 2.72, .62, 37, { touch: 'bass' });
      }
    }
  }

  function bowed(cell, stem, { deep = false, voice = 0, entry = 0, lowPulse = false,
    aim, level, expression } = {}) {
    const { harmony, beats, index } = cell;
    const cello = stem === 'cello';
    const tones = cello && !lowPulse ? [harmony.bass] : harmony.tones;
    const safeCrisisTone = cell.cue.id === 'S17' && harmony.symbol === 'A7sus4' ? 52 : 51;
    const target = cello ? lowPulse ? cell.cue.id === 'S17' ? safeCrisisTone : 51 : deep ? 41 : 49
      : (deep ? 58 : 64) + 7 * voice + (index % 3 === 1 ? 3 : 0);
    const pitch = pitchNear(tones, aim ?? target, cello ? lowPulse ? 48 : 38 : voice ? 66 : 57,
      cello ? 53 : voice ? 74 : 65);
    const velocity = cello ? deep ? 63 : cell.style === 'study' ? 50 : 49 : deep ? 46 : 43;
    const duration = (beats - entry) * (deep ? .95 : .87);
    play(cell, stem, pitch, entry, duration, level ?? velocity, { channel: voice,
      expressive: expression ?? (deep ? 92 + index % 5 : 83 + index % 6), exact: entry === 0 && index === 0 });
  }

  function pluck(cell, channel, pattern) {
    for (const [beat, aim, length, velocity] of pattern) {
      play(cell, 'plucks', pitchNear(cell.harmony.tones, aim, 62, 84), beat, length, velocity, { channel });
    }
  }

  function pulse(cell, first = .22, quiet = false) {
    const pitch = Note.midi(cell.harmony.bass === Note.chroma('A') ? 'A1' : 'D2');
    for (let beat = first; beat + .54 < cell.beats; beat += quiet ? 2 : 1) {
      const accent = beat < 1 ? 2 : 0;
      play(cell, 'pulse', pitch, beat, .18, (quiet ? 32 : 38) + accent);
      play(cell, 'pulse', pitch, beat + .33, .13, 30 + accent);
    }
  }

  function flowingPiano(cell, phraseBar, { texture = 'flow', low = false, openingSpace = 0 } = {}) {
    const { harmony, index } = cell;
    const bass = pitchNear([harmony.bass], low ? 46 : 54, low ? 41 : 46, 57);
    const touch = texture === 'settle' ? 41 : texture === 'pulse' ? 46 : 44;
    play(cell, 'piano', bass, 0, texture === 'pulse' ? .46 : 1.52, touch, { touch: 'bass', exact: index === 0 });
    const chordTones = harmony.tones.filter(tone => tone !== harmony.bass);
    if (texture === 'pulse') {
      const fifth = chroma(harmony.bass + 7);
      const support = pitchNear(harmony.tones.includes(fifth) && fifth !== 10 && fifth !== 11 ? [fifth] : harmony.tones,
        55, 48, 57);
      for (const beat of [1.1, 2.1, 3.05]) play(cell, 'piano', beat === 2.1 ? bass : support, beat, .45, 40, { touch: 'bass' });
    }
    let phrase = arpeggioPhrase[phraseBar % arpeggioPhrase.length];
    if (texture === 'sparse') phrase = [phrase[0], phrase.at(-1)];
    if (texture === 'settle') phrase = [[.90, 67, 1.15], [2.25, 64, 1.05]];
    for (const [offset, aim, length] of phrase) {
      if (offset * cell.beat < openingSpace) continue;
      play(cell, 'piano', pitchNear(chordTones, aim, 60, 79), offset, length,
        texture === 'settle' ? 50 : texture === 'flow' ? 55 : 52, { touch: 'right' });
    }
  }

  function uneasyPiano(cell, phraseBar) {
    const { harmony, index } = cell;
    const bass = pitchNear([harmony.bass], 53, 48, 57);
    const colors = harmony.tones.filter(tone => tone !== harmony.bass);
    const aims = [[65, 69], [65, 72], [70, 65], [69, 64]][phraseBar % 4];
    play(cell, 'piano', bass, 0, 1.52, 39, { touch: 'bass', exact: index === 0 });
    play(cell, 'piano', pitchNear(colors, aims[0], 60, 79), .45, 1.61, 52, { touch: 'right' });
    play(cell, 'piano', pitchNear(colors, aims[1], 60, 79), phraseBar < 4 ? 2.25 : 2.01, 1.36, 50, { touch: 'right' });
  }

  function diagnosisBridge(cell) {
    const { harmony, start, index, count } = cell;
    const resolve = index === count - 1;
    const bass = pitchNear([harmony.bass], 49, 41, 57);
    const end = resolve ? start + 2 : cell.end;
    play(cell, 'piano', bass, 0, cell.beats, 42, { touch: 'bass', exact: true });
    const colors = [...new Set(harmony.tones.filter(tone => tone !== harmony.bass))]
      .map(tone => pitchNear([tone], 64, 60, 76)).sort((a, b) => a - b);
    for (const [voice, pitch] of colors.slice(0, resolve ? 3 : 2).entries()) {
      play(cell, 'piano', pitch, 0, (end - start) / cell.beat, 52, {
        touch: 'right', exact: true, rolled: .018 * (voice + 1), until: end,
      });
    }
  }

  function bridge(cell, previous, next) {
    const [stem, channel, target] = bridgeVoices[cell.cue.id];
    const previousAndNext = (previous?.harmony.tones ?? cell.harmony.tones)
      .filter(tone => next.harmony.tones.includes(tone));
    const allThree = previousAndNext.filter(tone => cell.harmony.tones.includes(tone));
    const tones = allThree.length ? allThree : cell.harmony.tones.filter(tone => next.harmony.tones.includes(tone));
    const ranges = { piano: [60, 79], cello: [38, 53], strings: [57, 74], plucks: [62, 84] };
    const midi = pitchNear(tones.length ? tones : cell.harmony.tones, target, ...ranges[stem]);
    const length = clip(cell.end - cell.start + .22, 1.5, 2.4);
    const expressive = stem === 'cello' || stem === 'strings' ? 84 : undefined;
    const note = play(cell, stem, midi, 0, length / cell.beat, expressive ? 44 : 50,
      { channel, touch: stem === 'piano' ? 'right' : 'ensemble', exact: true, expressive, until: next.cue.endSec });
    transitionNotes.push(note);
  }

  let microBar = 0;
  for (const [index, cell] of cells.entries()) {
    if (cell.index === 0 && Object.hasOwn(approvedDraws, cell.cue.id)) random = mulberry32(seed, approvedDraws[cell.cue.id]);
    if (cell.cue.type === 'bridge') {
      if (cell.cue.id === 'B06') diagnosisBridge(cell);
      else bridge(cell, cells[index - 1], cells[index + 1]);
      continue;
    }
    const bar = cell.index;
    const id = cell.cue.id;
    switch (cell.style) {
      case 'theme':
        piano(cell, { thematic: true, chord: bar === 4 });
        if (cell.cue.id === 'S25' || bar >= 2) bowed(cell, 'strings', { entry: bar === 2 ? .65 : .27 });
        if (cell.cue.id === 'S25' && [1, 3, 4].includes(bar)) pluck(cell, 2, [[1.2, 77, .52, 44], [1.56, 81, .38, 42]]);
        break;
      case 'unease':
        uneasyPiano(cell, bar + (id === 'S03' ? 2 : 0));
        pulse(cell, .38, true);
        break;
      case 'urgent':
        piano(cell, { chord: bar < 3, sparse: true });
        bowed(cell, 'cello', { lowPulse: true, entry: bar === 0 ? .32 : .08 });
        pulse(cell, .17);
        break;
      case 'overview':
        piano(cell, { chord: true });
        bowed(cell, 'strings', { entry: .4 });
        pluck(cell, 2, [[.75, 66, .50, 45], [1.1, 71, .5, 49], [1.45, 76, .6, 50], [1.8, 81, .73, 47]]);
        break;
      case 'healthy':
        piano(cell, { thematic: bar < 2, sparse: true });
        if (bar % 2 === 0) pluck(cell, 0, [[1.35, 76, .33, 44], [2.75, 72, .35, 47]]);
        break;
      case 'study':
        piano(cell, { sparse: true, chord: bar === 0 });
        if (cell.cue.id !== 'S07' || bar > 0) bowed(cell, 'cello', { entry: .12 });
        if (cell.cue.id !== 'S07' || bar > 1) bowed(cell, 'strings', { entry: .48 });
        break;
      case 'ink':
        if (bar === 0 || bar === cell.count - 1) piano(cell, { airy: true });
        if (bar === 0 || bar % 2 === 1) pluck(cell, 2, [[1.52, 67, .42, 43], [1.78, 72, .51, 47], [2.08, 77, .62, 44]]);
        break;
      case 'micro':
        flowingPiano(cell, microBar++, { texture: { S11: 'sparse', S12: 'flow', S13: 'flow', S14: 'settle' }[id] });
        if (id === 'S12' && bar % 3 === 1) pluck(cell, 1, [[1.85, 66, .28, 50], [3.28, 69, .22, 47]]);
        if (id === 'S13' && bar % 3 !== 0) bowed(cell, 'strings', {
          entry: .61, aim: 58 + bar % 2, level: 43, expression: 62 + bar % 5,
        });
        break;
      case 'crisis':
        if (id === 'S15' || id === 'S16') {
          flowingPiano(cell, bar + (id === 'S16' ? 4 : 0), { texture: 'flow' });
          bowed(cell, 'cello', { entry: .47, aim: 44, level: 47 + Math.min(4, bar),
            expression: Math.min(58, (id === 'S15' ? 50 : 54) + 2 * bar) });
        } else if (id === 'S17') {
          flowingPiano(cell, bar, { texture: 'pulse' });
          pulse(cell, .28, true);
          if (bar < Math.ceil(cell.count / 2)) bowed(cell, 'strings', {
            deep: true, entry: .24, expression: 72 + Math.min(10, 4 * bar),
          });
          else bowed(cell, 'cello', { deep: true, lowPulse: true, entry: .34, expression: 88 });
        } else {
          flowingPiano(cell, bar, { texture: 'settle', low: true });
          bowed(cell, 'cello', { deep: true, level: 68, expression: 96 });
          bowed(cell, 'strings', { deep: true, entry: .19 });
          if (bar > 0 && bar % 2 !== 0) bowed(cell, 'strings', { deep: true, voice: 1, entry: .86 });
        }
        break;
      case 'diagnosis':
        flowingPiano(cell, bar + (id === 'S20' ? 4 : 0), {
          texture: 'sparse', openingSpace: id === 'S19' && bar === 0 ? 1.55 : 0,
        });
        if (bar % 2 === 1 || (id === 'S20' && bar === 0)) pluck(cell, 0, [[2.12, bar % 2 ? 72 : 68, .29, 42]]);
        break;
      case 'treatment':
        flowingPiano(cell, bar + (id === 'S22' ? 4 : 0), { texture: bar === 3 ? 'settle' : 'flow' });
        bowed(cell, 'strings', { entry: .44, aim: 63, level: 43 + bar % 2, expression: 70 + 2 * bar });
        break;
      case 'reflect':
        piano(cell, { sparse: true, chord: bar % 2 === 0 });
        if (cell.cue.id === 'S23' || bar % 2 !== 0) bowed(cell, 'cello', { entry: .44 });
        if (cell.cue.id === 'S24' || bar % 2 !== 0) bowed(cell, 'strings', { entry: .62 });
        break;
      case 'credits':
        piano(cell, { final: true });
        break;
      default:
        throw new Error(`未知配器 ${cell.style}`);
    }
  }

  for (const pivot of pivots) {
    for (const [voice, pitch] of pivot.pitches.entries()) notes.push({
      stem: 'piano', channel: 1, midi: Note.midi(pitch), start: pivot.supportStartSec, end: pivot.supportEndSec,
      level: voice ? 50 : 52, cue: pivot.cue, pivot: true,
    });
  }

  // A single MIDI channel cannot release one instance of a pitch while sustaining another.
  notes.sort((a, b) => a.start - b.start);
  const lastByVoice = new Map();
  for (const note of notes) {
    const key = `${note.stem}/${note.channel}/${note.expressive && !note.pivot ? 'bow' : note.midi}`;
    const previous = lastByVoice.get(key);
    if (previous?.end >= note.start) previous.end = note.start - .001;
    lastByVoice.set(key, note);
  }
  const transitions = transitionNotes.map(({ cue, stem, midi, start, end }) =>
    ({ cue, stem, note: Note.fromMidi(midi), durationSec: Number((end - start).toFixed(3)) }));
  return { notes: notes.filter(note => note.end > note.start), transitions, pivots, transitionLevel,
    total: timeline.totalDurationSec };
}

function writeSustain(track, header, cells, total) {
  const events = new Map([[0, 0]]);
  const event = (time, raw) => events.set(header.secondsToTicks(clip(time, 0, total)), raw);
  let previous;
  for (const [index, cell] of cells.entries()) {
    if (cell.harmony.symbol !== previous || cell.cue.type === 'bridge'
      || (cell.index === 0 && (anchors.has(cell.cue.id) || cells[index - 1]?.cue.type === 'bridge'))) {
      event(cell.start - .045, 0);
      event(cell.start + .030, 127);
    }
    if (cell.cue.type === 'bridge' && cell.index === cell.count - 1) event(cell.end - .120, 0);
    previous = cell.harmony.symbol;
  }
  event(total - .120, 0);
  for (const [ticks, raw] of events) track.addCC({ number: 64, ticks, value: normalized(raw) });
}

const normalized = raw => raw === 127 ? 1 : (raw + .1) / 127;

function writeExpression(track, header, notes, transitionLevel) {
  const events = new Map();
  const event = (time, level) => events.set(header.secondsToTicks(time), level);
  for (const { start, end, cue, expressive: peak } of notes) {
    const duration = end - start;
    const shape = (time, level) => event(time, Math.round(level * transitionLevel(cue, time)));
    shape(start, 36);
    for (let step = 1; start + step / 20 < end; step++) {
      const position = step / (20 * duration);
      const baseline = 36 - 4 * position;
      shape(start + step / 20, baseline + (peak - 34) * (.5 - .5 * Math.cos(2 * Math.PI * position)));
    }
    shape(end, 32);
  }
  for (const [ticks, level] of events) track.addCC({ number: 11, ticks, value: normalized(level) });
}

function writePivotExpression(track, header, pivots) {
  const events = new Map([[0, 0]]);
  for (const { cue, supportStartSec: start, supportEndSec: end } of pivots) {
    // The ink scene leaves room before this pickup, so its first piano attack must carry the crossfade.
    const attack = cue === 'S11' ? 36 : 0;
    events.set(header.secondsToTicks(start), attack);
    for (let step = 1; start + step / 20 < end; step++) {
      const time = start + step / 20;
      const phase = (time - start) / (end - start);
      const pickup = attack * Math.cos(Math.PI * Math.min(.5, phase)) ** 2;
      events.set(header.secondsToTicks(time), Math.round(pickup + 74 * Math.sin(Math.PI * phase) ** 2));
    }
    events.set(header.secondsToTicks(end), 0);
  }
  for (const [ticks, level] of events) track.addCC({ number: 11, ticks, value: normalized(level) });
}

function conductor(cells) {
  const tempos = [];
  const meta = [];
  const timeSignatures = [];
  const keySignatures = [];
  let meter;
  let key;
  for (const cell of cells) {
    const { ticks, beats, start, end, cue, mode, index, style } = cell;
    const microseconds = Math.round((end - start) * 1e6 / beats);
    // ToneMidi floors the MIDI tempo field; a fractional microsecond prevents a float round-off below integer.
    tempos.push({ ticks, bpm: 60000000 / (microseconds + .0001) });
    if (index === 0) meta.push({ ticks, type: 'marker', text: cue.id });
    const numerator = style === 'theme' && cue.type !== 'bridge' ? 4 : beats;
    if (numerator !== meter) timeSignatures.push({ ticks, timeSignature: [numerator, 4] });
    meter = numerator;
    const intendedKey = mode.startsWith('Bb') ? 'Bb major' : mode.startsWith('D') ? 'D minor' : 'F major';
    if (intendedKey !== key) {
      const [name, scale] = intendedKey.split(' ');
      keySignatures.push({ ticks, key: name, scale });
      key = intendedKey;
    }
  }
  return { name: 'The Rice-Paper Motif', ppq, tempos, meta, timeSignatures, keySignatures };
}

function encodeStem(stem, programs, score, cells, header) {
  const midi = new Midi();
  midi.header.fromJSON(header);
  for (const [channel, program] of programs.entries()) {
    const track = midi.addTrack();
    track.name = `${stem} GM ${program}`;
    track.channel = channel;
    track.instrument.number = program;
    const notes = score.notes.filter(note => note.stem === stem && note.channel === channel);
    for (const { start, end, midi: pitch, level } of notes) {
      const ticks = midi.header.secondsToTicks(start);
      const durationTicks = Math.max(1, midi.header.secondsToTicks(end) - ticks);
      track.addNote({ midi: pitch, ticks, durationTicks, velocity: normalized(level) });
    }
    if (stem === 'piano') {
      if (channel === 0) writeSustain(track, midi.header, cells, score.total);
      else writePivotExpression(track, midi.header, score.pivots);
    }
    if (stem === 'cello' || stem === 'strings') writeExpression(track, midi.header, notes, score.transitionLevel);
    if (stem === 'plucks' && channel === 1) track.addCC({ number: 11, ticks: 0, value: normalized(pizzicatoExpression) });
    track.addCC({ number: 123, ticks: midi.header.secondsToTicks(score.total), value: 0 });
  }
  return midi.toArray();
}

function verifyScore(score, cells, encoded) {
  const events = [];
  const report = {};
  let maxAnchorError = 0;
  let maxCueMarkerError = 0;
  let maxSimultaneousStems = 0;
  let maxSimultaneousStrings = 0;
  let earlyCrisisCelloMaxExpression = 0;
  const ranges = { bass: [41, 57], right: [60, 79], cello: [38, 53], strings: [57, 74], plucks: [62, 84] };
  const firstHits = new Map();
  const cues = new Map(cells.filter(cell => cell.index === 0).map(cell => [cell.cue.id, cell.cue]));
  for (const [stem, bytes] of Object.entries(encoded)) {
    const midi = new Midi(bytes);
    const tracks = midi.tracks.filter(track => track.notes.length);
    const notes = tracks.flatMap(track => track.notes);
    if (!notes.length || JSON.stringify(tracks.map(track => track.instrument.number)) !== JSON.stringify(stems[stem])) {
      throw new Error(`MIDI 音色或音符验证失败 ${stem}`);
    }
    const markers = midi.header.meta.filter(event => event.type === 'marker');
    if (markers.length !== cues.size) throw new Error(`MIDI 分镜标记不完整 ${stem}`);
    for (const marker of markers) {
      const error = Math.abs(midi.header.ticksToSeconds(marker.ticks) - cues.get(marker.text)?.startSec);
      if (!Number.isFinite(error) || error > .01) throw new Error(`MIDI 分镜标记偏离 ${stem}/${marker.text}`);
      maxCueMarkerError = Math.max(maxCueMarkerError, error);
    }
    const sustainUps = stem === 'piano' ? tracks[0].controlChanges[64].filter(cc => cc.value === 0) : [];
    for (const track of tracks) for (const note of track.notes) {
      const range = ranges[stem === 'piano' ? note.midi < 60 ? 'bass' : 'right' : stem];
      if (range ? note.midi < range[0] || note.midi > range[1] : ![33, 38].includes(note.midi)) {
        throw new Error(`MIDI 分轨 ${stem} 超音域，音高 ${note.midi}`);
      }
      const noteEnd = note.time + note.duration;
      const lastPedal = stem === 'piano' && track.channel === 0
        ? track.controlChanges[64].findLast(cc => cc.time <= noteEnd) : undefined;
      const sustainEnd = lastPedal?.value === 1 ? sustainUps.find(cc => cc.time >= noteEnd)?.time ?? noteEnd : noteEnd;
      events.push({ time: note.time, stem, pitch: note.midi, delta: 1 }, { time: sustainEnd, stem, pitch: note.midi, delta: -1 });
    }
    if (stem === 'cello') {
      const { startSec } = cues.get('S15');
      const { endSec } = cues.get('S16');
      const expression = tracks[0].controlChanges[11].filter(cc => cc.time >= startSec && cc.time < endSec);
      earlyCrisisCelloMaxExpression = Math.max(...expression.map(cc => Math.round(cc.value * 127)));
      if (earlyCrisisCelloMaxExpression <= 0 || earlyCrisisCelloMaxExpression > 58) throw new Error('S15–S16 大提琴 CC11 超出呼吸范围');
    }
    if (stem === 'plucks') {
      const { startSec, endSec } = cues.get('S12');
      if (tracks[1].notes.some(note => note.time < startSec || note.time >= endSec)) throw new Error('拨弦须仅用于 S12');
      const treatment = cues.get('S21').startSec;
      const treatmentEnd = cues.get('S22').endSec;
      if (tracks[0].notes.some(note => note.time >= treatment && note.time < treatmentEnd)) throw new Error('S21–S22 不含马林巴配器');
    }
    for (const [id, cue] of cues) {
      if (!anchors.has(id)) continue;
      const time = notes.find(note => note.time >= cue.startSec - .004)?.time;
      if (time !== undefined && Math.abs(time - cue.startSec) < Math.abs((firstHits.get(id) ?? Infinity) - cue.startSec)) firstHits.set(id, time);
    }
    report[stem] = { notes: notes.length, programs: tracks.map(track => track.instrument.number),
      controllers: tracks.map(track => Object.fromEntries(Object.entries(track.controlChanges).map(([key, values]) => [key, values.length]))) };
  }
  for (const cell of cells.filter(cell => cell.index === 0 && anchors.has(cell.cue.id))) {
    const error = Math.abs(firstHits.get(cell.cue.id) - cell.start);
    if (!Number.isFinite(error) || error > .01) throw new Error(`${cell.cue.id} 的和声重拍偏离分镜超过 0.01s`);
    maxAnchorError = Math.max(maxAnchorError, error);
  }
  const active = new Map();
  for (const { time, stem, pitch, delta } of events.sort((a, b) => a.time - b.time || a.delta - b.delta)) {
    const key = `${stem}/${pitch}`;
    const count = (active.get(key) ?? 0) + delta;
    if (count > 0) active.set(key, count);
    else active.delete(key);
    const positions = [...active.keys()].map(value => value.split('/'));
    const simultaneous = new Set(positions.map(([name]) => name)).size;
    const stringNotes = [...active.entries()].reduce((count, [name, voices]) =>
      count + (name.startsWith('strings/') ? voices : 0), 0);
    maxSimultaneousStems = Math.max(maxSimultaneousStems, simultaneous);
    maxSimultaneousStrings = Math.max(maxSimultaneousStrings, stringNotes);
    const bass = [...new Set(positions.map(([, value]) => Number(value)).filter(value => value < 48))].sort((a, b) => a - b);
    if (simultaneous > 3 || stringNotes > 2 || bass.length > 2 || (bass.length === 2 && bass[1] - bass[0] !== 7)) {
      throw new Error(`MIDI 配器密度门禁失败 ${time.toFixed(3)}s，${positions.map(position => position.join('=')).join('，')}`);
    }
  }
  return { stems: report, maxAnchorErrorSec: maxAnchorError, maxCueMarkerErrorSec: maxCueMarkerError,
    maxSimultaneousStems, maxSimultaneousStrings, earlyCrisisCelloMaxExpression,
    notes: score.notes.length };
}

export async function composeStoryMidi(timeline, { stemsDir = path.join(audioDir, 'stems') } = {}) {
  const cells = makeCells(timeline);
  const score = makeScore(timeline, cells);
  const header = conductor(cells);
  const encoded = Object.fromEntries(Object.entries(stems).map(([stem, programs]) =>
    [stem, encodeStem(stem, programs, score, cells, header)]));
  const verification = verifyScore(score, cells, encoded);
  const report = { seed, timelineSignature: timeline.signature, totalDurationSec: timeline.totalDurationSec, ...verification,
    transitions: score.transitions, pivots: score.pivots, pizzicatoExpression, cues: cells.filter(cell => cell.index === 0).map(cell => ({
      id: cell.cue.id, startSec: cell.start, endSec: cell.cue.endSec, mode: cell.mode,
      nominalBpm: cell.bpm, adaptedBpm: Number((60 / cell.beat).toFixed(2)),
      harmony: cells.filter(other => other.cue.id === cell.cue.id).map(other => other.harmony.symbol),
    })) };
  await mkdir(stemsDir, { recursive: true });
  await Promise.all([
    ...Object.entries(encoded).map(([stem, bytes]) => writeFile(path.join(stemsDir, `stem_${stem}.mid`), bytes)),
    writeFile(path.join(stemsDir, 'score_report.json'), `${JSON.stringify(report, null, 2)}\n`),
  ]);
  console.log(`编曲 PASS · ${score.notes.length} 个音符 · ${Object.keys(encoded).length} 轨 · 最大同时 ${report.maxSimultaneousStems} 轨 · 重拍误差 ${(report.maxAnchorErrorSec * 1000).toFixed(3)} ms`);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await composeStoryMidi(await loadStoryAudioTimeline());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
