import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCueSheets } from './export_tts_sheet.mjs';
import { cueDurationMs } from '../shared/timelineHelper.js';

export const projectDir = fileURLToPath(new URL('../', import.meta.url));
export const outDir = path.join(projectDir, 'out');
export const audioDir = path.join(projectDir, 'audio');
export const masterTimelinePath = path.join(outDir, 'master_timeline.json');
export const rate = 44100;

function normalize(master, authored) {
  if (master.cues?.length !== authored.length) throw new Error('母带时间轴与六幕分镜条数不符');
  let cursor = 0;
  const cues = authored.map(({ id, module, type }, index) => {
    const row = master.cues[index];
    const startSec = row?.startSec ?? row?.start;
    const endSec = row?.endSec ?? row?.end;
    if (row?.id !== id || (row.module ?? module) !== module || (row.type ?? type) !== type
      || !Number.isFinite(startSec) || !Number.isFinite(endSec)
      || Math.abs(startSec - cursor) > 1e-7 || endSec <= startSec) {
      throw new Error(`母带时间轴的 ${id} 顺序、时间或节点类型无效`);
    }
    cursor = endSec;
    return { id, module, type, startSec, endSec };
  });
  const totalDurationSec = master.totalDurationSec ?? master.duration;
  if (!Number.isFinite(totalDurationSec) || Math.abs(totalDurationSec - cursor) > 1e-7
    || totalDurationSec <= 3) throw new Error('母带时间轴总时长无效');
  const totalSamples = Math.round(totalDurationSec * rate);
  if (master.totalSamples !== undefined && master.totalSamples !== totalSamples) {
    throw new Error('母带时间轴总样本数与 44.1 kHz 时长不一致');
  }
  const sections = Array.from({ length: 6 }, (_, index) => {
    const module = `s1.1-${index + 1}`;
    const rows = cues.filter(cue => cue.module === module);
    return { module, startSec: rows[0].startSec, endSec: rows.at(-1).endSec };
  });
  const signature = createHash('sha256').update(JSON.stringify(cues)).digest('hex');
  return { cues, sections, totalDurationSec, totalSamples, signature, sourcePath: masterTimelinePath,
    source: master.source === 'cue-defaults' ? 'cue-defaults' : 'master-timeline' };
}

export async function loadStoryAudioTimeline({ defaults = false } = {}) {
  const { cues } = await readCueSheets();
  const existing = await readFile(masterTimelinePath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const master = existing === null ? null : JSON.parse(existing.replace(/^\uFEFF/u, ''));
  if (!defaults && master && master.source !== 'cue-defaults') return normalize(master, cues);
  let elapsedMs = 0;
  const fallback = normalize({
    source: 'cue-defaults',
    cues: cues.map(cue => {
      const startSec = elapsedMs / 1000;
      elapsedMs += cueDurationMs(cue, { defaults: true });
      return { id: cue.id, startSec, endSec: elapsedMs / 1000 };
    }),
    get totalDurationSec() { return elapsedMs / 1000; },
  }, cues);
  // Preserve a synchronized voice timeline even during a separate music-only build.
  if (master && master.source !== 'cue-defaults') return fallback;
  if (master?.signature !== fallback.signature) {
    const temporary = `${masterTimelinePath}.${randomUUID()}.tmp`;
    const { sourcePath, ...content } = fallback;
    await mkdir(outDir, { recursive: true });
    try {
      await writeFile(temporary, `${JSON.stringify(content, null, 2)}\n`, { flag: 'wx' });
      await rename(temporary, masterTimelinePath);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return fallback;
}

export function storySfxEvents(timeline) {
  const events = [];
  const cues = new Map(timeline.cues.map(cue => [cue.id, cue]));
  function add(name, cue, value, { relative = false, pitch } = {}) {
    const { startSec, endSec } = cues.get(cue);
    const length = endSec - startSec;
    const offset = relative ? length * value : value;
    if (offset >= length) throw new Error(`${cue} 太短，无法容纳指定的拟音触发点 +${offset}s`);
    events.push({ name, cue, timeSec: startSec + offset, ...(pitch === undefined ? {} : { pitch }) });
  }
  const brush = 'watercolor_brush_whoosh';
  const tick = 'wood_clock_tick';
  const dive = 'microscope_dive_bloom';
  const chime = 'clinical_marimba_chime';
  add(brush, 'S01', .30);
  for (const offset of [.7, 1.4, 2.1, 2.8]) add(brush, 'S05', offset);
  add(brush, 'S10', .25);
  for (const { id, type } of timeline.cues) {
    if (type === 'bridge') add(brush, id, .48, { relative: true });
  }
  for (const offset of [.30, .78]) add(tick, 'S03', offset);
  for (const offset of [.25, .67, 1.09]) add(tick, 'S04', offset);
  add('glass_thermal_shimmer', 'S04', .35, { relative: true });
  add(dive, 'B03', .30, { relative: true });
  add(dive, 'B04', .25, { relative: true });
  for (const [cue, progress, pitch] of [
    ['S19', .45, 65], ['S20', .50, 69], ['S21', .02, 65], ['S21', .32, 67], ['S21', .65, 69],
  ]) add(chime, cue, progress, { relative: true, pitch });
  add('warm_page_settle', 'S26', .10);
  return events.sort((a, b) => a.timeSec - b.timeSec);
}
