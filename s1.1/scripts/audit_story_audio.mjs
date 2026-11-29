import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBlindReviewText } from '../shared/blindReview.js';
import { inspectMedia, runMedia } from './media_probe.mjs';
import { bgmMaster, sfxMaster, stemNames } from './render_story_audio.mjs';
import { audioDir, outDir, projectDir, rate } from './story_audio_timeline.mjs';

const ffArgs = ['-hide_banner', '-nostats', '-nostdin', '-xerror'];
const astats = 'astats=metadata=0:measure_perchannel=DC_offset+Peak_level:measure_overall=Peak_level+RMS_level+Number_of_samples';
const structuralTags = /^(?:major_brand|minor_version|compatible_brands|language|handler_name|vendor_id)$/u;
const decibels = '(?:[+-]?[\\d.]+|-inf)';
const val = (label, output) => {
  const value = new RegExp(`${label}:\\s*(${decibels})`, 'u').exec(output)?.[1];
  return value === '-inf' ? -Infinity : Number(value);
};
const fmt = (value, precision = 2) => Number.isFinite(value) ? value.toFixed(precision) : '−∞';
const root = path.resolve(projectDir, '..');
const clock = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${(seconds % 60).toFixed(3).padStart(6, '0')}`;

function need(condition, reason) {
  if (!condition) throw new Error(`音频硬门禁失败 · ${reason}`);
}

const audioFilter = (file, filters) => runMedia('ffmpeg', [...ffArgs, '-i', file,
  '-map', '0:a:0', '-vn', '-af', filters, '-f', 'null', '-']);

async function videoHash(file) {
  const { stdout } = await runMedia('ffmpeg', [...ffArgs, '-v', 'error', '-i', file,
    '-map', '0:v:0', '-c:v', 'copy', '-f', 'hash', '-hash', 'sha256', '-']);
  return stdout.trim();
}

async function measureTrack(file, timeline, metrics) {
  const { streams: [stream] } = await inspectMedia(file);
  need(stream?.codec_name?.startsWith('pcm_') && stream.channels === 2 && Number(stream.sample_rate) === rate
    && stream.time_base === `1/${rate}` && Number(stream.duration_ts) === timeline.totalSamples, `${path.basename(file)} 样本数或格式异常`);
  let measured = metrics?.tracks?.[path.basename(file)];
  if (!measured) {
    const { stderr } = await audioFilter(file, `silencedetect=n=-60dB:d=0.02,${astats}`);
    const silence = [...stderr.matchAll(/silence_duration:\s*([\d.]+)/gu)].reduce((sum, match) => sum + Number(match[1]), 0);
    const overall = stderr.slice(stderr.lastIndexOf('Overall'));
    measured = { peakDbfs: val('Peak level dB', overall), rmsDbfs: val('RMS level dB', overall),
      activeSeconds: Math.max(0, timeline.totalDurationSec - silence), samples: Number(stream.duration_ts) };
  }
  need(Number.isFinite(measured.peakDbfs) && measured.peakDbfs < 0 && Number.isFinite(measured.rmsDbfs)
    && measured.activeSeconds > .10 && measured.samples === timeline.totalSamples,
  `${path.basename(file)} 静默、削波或计量样本数异常`);
  return [path.basename(file), measured];
}

async function measureMix(file, duration) {
  const tailFrom = Math.round((duration - .30) * rate);
  const collect = audioFilter(file, `ebur128=peak=true:framelog=verbose,${astats}`);
  const first = Math.round(duration * rate) - 2205;
  const last = Math.round(duration * rate);
  const tail = audioFilter(file, `atrim=start_sample=${tailFrom}:end_sample=${last},${astats},`
    + `atrim=start_sample=${first - tailFrom},astats=metadata=0:measure_perchannel=none:measure_overall=Max_difference`);
  const [{ stderr }, { stderr: tailLog }] = await Promise.all([collect, tail]);
  const ebur = stderr.slice(stderr.lastIndexOf('Summary:'));
  const overallAt = stderr.lastIndexOf('Overall');
  const summary = stderr.slice(overallAt);
  const peakDbfs = val('Peak level dB', summary);
  const dc = [...stderr.slice(0, overallAt).matchAll(/DC offset:\s*([+-]?[\d.]+)/gu)].map(([, value]) => Math.abs(Number(value)));
  const integrated = Number(/\bI:\s*(-?[\d.]+) LUFS/u.exec(ebur)?.[1]);
  const truePeak = Number(/\bPeak:\s*(-?[\d.]+) dB(?:FS|TP)/u.exec(ebur)?.[1]);
  const lra = Number(/\bLRA:\s*(-?[\d.]+) LU/u.exec(ebur)?.[1]);
  const tailRms = val('RMS level dB', tailLog);
  const tailMaxDelta = val('Max difference', tailLog);
  const dcOffset = Math.max(...dc);
  need(integrated >= -16 && integrated <= -14 && Number.isFinite(lra), `综合响度 ${integrated} LUFS`);
  need(truePeak <= -1, `True Peak ${truePeak} dBTP`);
  need(peakDbfs < 0, `astats 检出满量程样本（峰值 ${peakDbfs} dBFS）`);
  need(dc.length >= 2 && dcOffset < .005, `DC Offset ${dcOffset}`);
  need(tailRms < -60 && tailMaxDelta < .004,
    `最后 0.30 秒 RMS ${tailRms} dBFS，最后 50 ms 最大样本差 ${tailMaxDelta}`);
  return { integrated, truePeak, lra, dcOffset, peakDbfs, tailRms, tailMaxDelta, clipped: 0 };
}

async function rangeMetrics(timeline, ranges) {
  const cues = new Map(timeline.cues.map(cue => [cue.id, cue]));
  const cello = path.join(audioDir, 'stems', 'stem_cello_dry.wav');
  const lowpass = 'lowpass=f=250:p=2,lowpass=f=250:p=2';
  return Promise.all(ranges.map(async ([firstCue, lastCue]) => {
    const { startSec } = cues.get(firstCue);
    const { endSec } = cues.get(lastCue);
    const measure = async (file, filter = '') => {
      const trim = `atrim=start=${startSec}:end=${endSec}`;
      const { stderr } = await audioFilter(file, `${trim},${filter}${astats}`);
      const level = val('RMS level dB', stderr.slice(stderr.lastIndexOf('Overall')));
      return Number.isNaN(level) ? -Infinity : level;
    };
    const [rmsDbfs, lowRmsDbfs, celloLowRmsDbfs] = await Promise.all([
      measure(bgmMaster), measure(bgmMaster, `${lowpass},`), measure(cello, `${lowpass},`),
    ]);
    const lowEnergyPercent = 100 * 10 ** ((lowRmsDbfs - rmsDbfs) / 10);
    return { firstCue, lastCue, startSec, endSec, rmsDbfs, lowRmsDbfs, lowEnergyPercent, celloLowRmsDbfs };
  }));
}

async function gitGate(paths) {
  const git = args => runMedia('git', ['-C', root, ...args]);
  const [{ stdout: tracked }, { stdout: status }, { stdout: ignored }] = await Promise.all([
    git(['ls-files', '-z']),
    git(['status', '--short', '--branch']),
    git(['check-ignore', '--no-index', ...paths.map(file => path.relative(root, file).replaceAll('\\', '/'))]),
  ]);
  const media = tracked.split('\0').filter(file => /\.(?:sf2|mid|wav|mp3|mp4)$/iu.test(file)
    || file.startsWith('s1.1/audio/stems/') || file.startsWith('s1.1/audio/.cache/'));
  need(media.length === 0, `Git 仍追踪媒体或工具缓存：${media.join('、')}`);
  need(ignored.trim().split(/\r?\n/u).length === paths.length, '有生成的媒体或工具未命中 Git 忽略规则');
  return status.trim();
}

export async function auditStoryAudio({ source, video, preview, destination, timeline, record, muxSeconds, mixSeconds, voice }) {
  const stemDir = path.join(audioDir, 'stems');
  const tracks = [...stemNames.map(name => path.join(stemDir, `${name}_dry.wav`)), bgmMaster, sfxMaster];
  const { metrics, events: scheduled, assets } = record;
  const events = metrics?.sfxEvents ?? scheduled;
  const [{ streams, format }, { streams: [mp3] }, sourceMedia, originalHash, copiedHash, gitStatus, score, rows] = await Promise.all([
    inspectMedia(video), inspectMedia(preview), inspectMedia(source), videoHash(source), videoHash(video),
    gitGate([...tracks, ...stemNames.map(name => path.join(stemDir, `${name}.mid`)), assets.soundFont.path,
      path.join(outDir, 'story_music_preview.mp3'), destination]),
    readFile(path.join(stemDir, 'score_report.json'), 'utf8').then(JSON.parse),
    Promise.all(tracks.map(file => measureTrack(file, timeline, metrics))),
  ]);
  const [picture, audio] = streams;
  const original = sourceMedia.streams.find(stream => stream.codec_type === 'video');
  const duration = Number(audio?.duration);
  const gap = Math.abs(Number(picture?.duration) - duration);
  need(streams.length === 2 && picture.height === 480 && picture.codec_name === 'h264'
    && picture.nb_frames === original.nb_frames && picture.duration === original.duration
    && originalHash.startsWith('SHA256=') && originalHash === copiedHash, '视频流哈希、时长或帧数与源片不符');
  need(audio.codec_name === 'aac' && Number(audio.sample_rate) === rate && audio.channels === 2 && gap < .15, 'AAC 采样率、声道或音画时长差不符');
  need(mp3.codec_name === 'mp3' && Number(mp3.sample_rate) === rate && mp3.channels === 2
    && Number(mp3.bit_rate) === 192000, 'MP3 试听规格不符');
  for (const tags of [format.tags, ...streams.map(stream => stream.tags)]) {
    for (const [key, value] of Object.entries(tags ?? {})) {
      need(structuralTags.test(key), `容器含未授权的元数据键 ${key}`);
      assertBlindReviewText(value);
    }
  }
  const withNames = Object.fromEntries(rows);
  const below = withNames['bgm_master.wav'].peakDbfs - withNames['sfx_master.wav'].peakDbfs;
  need(below >= 6, `SFX 峰值只低于 BGM ${below.toFixed(2)} dB`);
  const [mix, acts, comparisons] = await Promise.all([
    measureMix(video, duration),
    metrics?.acts ?? rangeMetrics(timeline, [['S01', 'S05'], ['B02', 'S09'], ['B03', 'S14'], ['B05', 'S18'],
      ['B06', 'S22'], ['B07', 'S26']]),
    metrics?.comparisons ?? rangeMetrics(timeline, [['S01', 'S01'], ['S11', 'S14'], ['S15', 'S18']]),
  ]);
  const crisis = comparisons.find(row => row.firstCue === 'S15');
  const contrasts = comparisons.filter(row => row.firstCue !== 'S15');
  need(crisis && contrasts.length === 2 && contrasts.every(row => crisis.celloLowRmsDbfs > (row.celloLowRmsDbfs ?? -Infinity) + 3
    && crisis.lowEnergyPercent > row.lowEnergyPercent + 5),
  'S15–S18 低频与 S01、S11–S14 缺少明显对比');
  const isOverviewBrush = event => event.cue === 'S05' && event.name === 'watercolor_brush_whoosh';
  const key = ({ name, cue, timeSec, pitch }) => JSON.stringify([name, cue, timeSec, pitch]);
  const authored = new Set(scheduled.map(key));
  const rendered = new Set(events.map(key));
  const expectedBrushes = metrics ? 2 : scheduled.filter(isOverviewBrush).length;
  const maxSfxSampleError = Math.max(...events.map(({ sample, timeSec }) =>
    Math.abs((sample ?? Math.round(timeSec * rate)) / rate - timeSec)));
  need(rendered.size === events.length && events.every(event => authored.has(key(event)))
    && scheduled.filter(event => !isOverviewBrush(event)).every(event => rendered.has(key(event)))
    && events.filter(isOverviewBrush).length === expectedBrushes
    && maxSfxSampleError < .01 && score.maxSimultaneousStems <= 5
    && score.maxSimultaneousStrings <= 3 && score.maxAnchorErrorSec <= .01, '拟音定位、弦乐群密度或重拍同步不合规');
  need(metrics?.mixBalance?.bowedOverHarpPianoDb >= 8, '弓弦组相对竖琴/钢琴未高出 8 dB');
  console.log(`音画门禁 PASS · ${picture.nb_frames} 帧视频流一致 · ${mix.integrated.toFixed(1)} LUFS · ${mix.truePeak.toFixed(1)} dBTP`);
  console.log('开始核对六幕科学不变量。');
  const science = await runMedia(process.execPath, [fileURLToPath(new URL('./verify_science_invariants.mjs', import.meta.url))]);
  need(science.stdout.includes('SCIENCE INVARIANTS · 100% PASS'), '科学不变量未返回 100% PASS');
  console.log(science.stdout.trim());
  const soundfont = assets.soundFont;
  return [
    '# S1.1 配乐与拟音声学门禁',
    '',
    `- 源片 ${path.basename(source)} · ${picture.width} × ${picture.height} · ${picture.avg_frame_rate} fps · ${picture.nb_frames} 帧`,
    `- 审片 ${path.basename(destination)} · ${voice ? '带旁白' : '纯配乐'} · 响度处理 ${mixSeconds.toFixed(2)} s · 复制视频流并编码 AAC ${muxSeconds.toFixed(2)} s`,
    `- 源片与成片视频流 ${originalHash} · 帧数和编码数据一致`,
    `- 音乐时间轴 ${timeline.totalDurationSec.toFixed(3)} s · ${timeline.totalSamples} 样本每声道 · ${timeline.source}`,
    `- FluidSynth ${assets.fluidSynth.version} · 44.1 kHz · 混响、合唱均关闭`,
    `- SoundFont ${soundfont.name} · ${path.basename(soundfont.path)} · ${(soundfont.bytes / 1e6).toFixed(2)} MB · RIFF....sfbk PASS · GM ${soundfont.programs}/128 · SHA-256 ${soundfont.sha256}。[音源发行文件](${soundfont.source}) [许可证](${soundfont.license})`,
    `- 母带引擎 ${assets.mastering.engine} ${assets.mastering.version}`,
    `- MIDI 与拟音随机种子 ${score.seed} · 最大 ${score.maxSimultaneousStems} 条并行分轨 · 最大重拍误差 ${(score.maxAnchorErrorSec * 1000).toFixed(3)} ms · ${events.length} 条拟音触发，最大采样误差 ${(maxSfxSampleError * 1000).toFixed(3)} ms`,
    '- 时间误差以未量化的母带时间轴为基准，画面显示仍遵循源片帧网格。',
    '',
    '## 五条干声与双母带',
    '',
    '| 文件 | 峰值 dBFS | RMS dBFS | 非静音 s | 每声道样本 |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...rows.map(([name, row]) => `| ${name} | ${fmt(row.peakDbfs)} | ${fmt(row.rmsDbfs)} | ${fmt(row.activeSeconds)} | ${row.samples} |`),
    '',
    `弓弦组 RMS ${fmt(metrics.mixBalance.bowedRmsDbfs)} dBFS；竖琴/钢琴 RMS ${fmt(metrics.mixBalance.harpPianoRmsDbfs)} dBFS；弓弦组高出 ${metrics.mixBalance.bowedOverHarpPianoDb.toFixed(2)} dB。`,
    `MIDI 同时活跃轨数峰值 ${score.maxSimultaneousStems}/5；弦乐群声部峰值 ${score.maxSimultaneousStrings}/3。`,
    `使用 −60 dBFS 活动门限。静默或无效分轨 0 条。拟音峰值低于 BGM ${below.toFixed(2)} dB。`,
    '',
    '## 六幕时间轴与动力',
    '',
    '| 幕 | Cue | 开始 | 结束 | BGM RMS dBFS | 低频 RMS dBFS | 低频能量占比 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...acts.map((row, index) => `| ${index + 1} | ${row.firstCue}–${row.lastCue} | ${clock(row.startSec)} | ${clock(row.endSec)} | ${fmt(row.rmsDbfs)} | ${fmt(row.lowRmsDbfs)} | ${fmt(row.lowEnergyPercent)}% |`),
    '',
    '低频采用 250 Hz 低通后的能量估计，过渡桥以其音乐归属计入相邻幕。',
    '',
    '| 对照片段 | BGM 低频 RMS dBFS | BGM 低频占比 | 大提琴干声低频 RMS dBFS |',
    '| --- | ---: | ---: | ---: |',
    ...comparisons.map(row => `| ${row.firstCue}–${row.lastCue} | ${fmt(row.lowRmsDbfs)} | ${fmt(row.lowEnergyPercent)}% | ${fmt(row.celloLowRmsDbfs)} |`),
    '',
    '## 成片广播指标',
    '',
    '| 项目 | 实测 | 结果 |',
    '| --- | --- | --- |',
    `| AAC | ${audio.sample_rate} Hz · ${audio.channels} 声道 · 192 kbps 编码目标 | PASS |`,
    `| 音画时长差 | ${gap.toFixed(6)} s | PASS |`,
    '| 敏感元数据 | 0 项 | PASS |',
    `| ebur128 综合响度 | ${mix.integrated.toFixed(1)} LUFS | PASS |`,
    `| ebur128 真峰值 | ${mix.truePeak.toFixed(1)} dBTP | PASS |`,
    `| ebur128 响度范围 | ${mix.lra.toFixed(1)} LU | 实测 |`,
    `| astats 削波样本 | ${mix.clipped} · 样本峰值 ${mix.peakDbfs.toFixed(2)} dBFS | PASS |`,
    `| astats 最大通道 DC Offset | ${mix.dcOffset.toFixed(8)} | PASS |`,
    `| 结尾 0.30 s RMS | ${fmt(mix.tailRms)} dBFS | PASS |`,
    `| 结尾 50 ms 最大相邻样本差 | ${mix.tailMaxDelta.toFixed(8)} | PASS |`,
    '| 科学不变量 | 100% PASS | PASS |',
    '| Git 媒体与工具 | 0 个追踪项 · 生成路径全部忽略 | PASS |',
    '',
    '## 拟音触发',
    '',
    '| Cue | 时间 s | 样本 | 事件 | MIDI 音高 |',
    '| --- | ---: | ---: | --- | ---: |',
    ...events.map(event => `| ${event.cue} | ${event.timeSec.toFixed(4)} | ${event.sample ?? Math.round(event.timeSec * rate)} | ${event.name} | ${event.pitch ?? '—'} |`),
    '',
    '## Git 状态',
    '',
    '```text',
    gitStatus,
    '```',
    '',
  ].join('\n');
}

export async function publishStoryAudioAudit(text) {
  const report = path.join(outDir, 'audio_audit_report.md');
  const pending = `${report}.${randomUUID()}.tmp`;
  try {
    await writeFile(pending, text);
    await rename(pending, report);
  } finally {
    await rm(pending, { force: true });
  }
  console.log(text);
  console.log(report);
}
