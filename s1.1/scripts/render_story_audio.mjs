import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { lockOutput } from './build_lock.mjs';
import { inspectMedia, runMedia } from './media_probe.mjs';
import { audioDir, loadStoryAudioTimeline, rate, storySfxEvents } from './story_audio_timeline.mjs';

const exec = promisify(execFile);
export const stemNames = ['lead_strings', 'cello', 'ensemble', 'harp_piano', 'pizz_pulse'].map(name => `stem_${name}`);
export const bgmMaster = path.join(audioDir, 'bgm_master.wav');
export const sfxMaster = path.join(audioDir, 'sfx_master.wav');
export const audioBuildRecord = path.join(audioDir, '.cache', 'story-audio.json');

function exactFit(samples) {
  return `apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB`;
}

async function audioCodeSignature() {
  const names = ['ensure_audio_assets.mjs', 'compose_story_midi.mjs', 'master_audio.py', 'render_story_audio.mjs',
    'story_audio_timeline.mjs', 'story_audio_ffmpeg.mjs', 'audit_story_audio.mjs', '../../package-lock.json'];
  const hash = createHash('sha256');
  for (const name of names) hash.update(await readFile(new URL(name, import.meta.url)));
  return hash.digest('hex');
}

async function selectStringSoundFont(assets) {
  const filename = path.join(path.dirname(assets.soundFont.path), 'MuseScore_General_Full.sf2');
  let handle;
  try {
    handle = await open(filename, 'r');
    const info = await handle.stat();
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (!info.isFile() || info.size < 20 * 1024 * 1024 || bytesRead !== 12
      || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'sfbk'
      || header.readUInt32LE(4) + 8 !== info.size) {
      throw new Error('MuseScore General HQ SF2 RIFF 头或完整性检查失败');
    }
    const hash = createHash('sha256');
    for await (const block of createReadStream(filename)) hash.update(block);
    const soundFont = {
      ...assets.soundFont,
      path: filename,
      name: 'MuseScore General HQ lossless 0.2.1',
      source: 'https://packages.debian.org/trixie/all/musescore-general-soundfont-lossless',
      license: 'https://sources.debian.org/src/musescore-general-soundfont/0.2.1-1/COPYING',
      bytes: info.size,
      header: 'RIFF....sfbk',
      sha256: hash.digest('hex'),
      programs: 128,
    };
    console.log(`弦乐 SoundFont PASS · ${soundFont.name} · ${(info.size / 1e6).toFixed(1)} MB`);
    return { ...assets, soundFont };
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.warn('MuseScore General HQ 未安装，沿用 ensure_audio_assets.mjs 校验通过的 GM SoundFont。');
      return assets;
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

async function renderDry(stem, stage, assets, samples) {
  const relative = file => path.relative(stage, file);
  const source = path.join(stage, 'stems', `${stem}.mid`);
  const raw = path.join(stage, `${stem}_raw.wav`);
  const dry = path.join(stage, 'stems', `${stem}_dry.wav`);
  const soundFont = assets.soundFont.path;
  try {
    const { stderr } = await exec(assets.fluidSynth.executable, [
      '-ni', '-F', relative(raw), '-r', String(rate), '-g', '0.60', '-R', '0', '-C', '0',
      '-T', 'wav', '-O', 'float', '-f', 'fluidsynth.conf', '-o', 'synth.polyphony=256',
      '-o', 'synth.cpu-cores=1', '-o', 'player.timing-source=sample', relative(soundFont), relative(source),
    ], { cwd: stage, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    if (/(?:error|failed to|no preset found)/iu.test(stderr)) throw new Error(stderr.trim());
    const { streams: [stream] } = await inspectMedia(raw);
    if (stream?.codec_name !== 'pcm_f32le' || Number(stream.sample_rate) !== rate || stream.channels !== 2) {
      throw new Error('FluidSynth 未输出 44.1 kHz 立体声浮点 WAV');
    }
    await runMedia('ffmpeg', ['-hide_banner', '-v', 'error', '-xerror', '-nostdin', '-y', '-i', raw,
      '-map', '0:a:0', '-af', exactFit(samples), '-c:a', 'pcm_f32le', '-fflags', '+bitexact', '-map_metadata', '-1', dry]);
    console.log(`FluidSynth PASS ${stem} · ${samples} 样本`);
  } catch (error) {
    throw new Error(`${stem} 的 FluidSynth 干声渲染失败\n${error.stderr?.trim() || error.message}`, { cause: error });
  } finally {
    await rm(raw, { force: true });
  }
}

async function wavMatches(file, samples) {
  try {
    const { streams: [stream] } = await inspectMedia(file);
    return stream?.codec_name?.startsWith('pcm_') && Number(stream.sample_rate) === rate
      && stream.channels === 2 && stream.time_base === `1/${rate}` && Number(stream.duration_ts) === samples;
  } catch {
    return false;
  }
}

async function reuseBuild(timeline, codeSignature) {
  try {
    const record = JSON.parse(await readFile(audioBuildRecord, 'utf8'));
    if (record.timelineSignature !== timeline.signature || record.codeSignature !== codeSignature) return null;
    const stems = path.join(audioDir, 'stems');
    const [score, ...checks] = await Promise.all([
      readFile(path.join(stems, 'score_report.json'), 'utf8').then(JSON.parse),
      ...stemNames.map(name => stat(path.join(stems, `${name}.mid`)).then(info => info.isFile() && info.size > 14)),
      ...[bgmMaster, sfxMaster, ...stemNames.map(name => path.join(stems, `${name}_dry.wav`))]
        .map(file => wavMatches(file, timeline.totalSamples)),
    ]);
    return score.timelineSignature === timeline.signature && checks.every(Boolean) ? record : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function buildAudio(timeline, codeSignature) {
  const { ensureAudioAssets } = await import('./ensure_audio_assets.mjs');
  const assets = await selectStringSoundFont(await ensureAudioAssets());
  const { composeStoryMidi } = await import('./compose_story_midi.mjs');
  const cache = path.join(audioDir, '.cache');
  await mkdir(cache, { recursive: true });
  const stage = await mkdtemp(path.join(cache, 'render-'));
  const stemsDir = path.join(stage, 'stems');
  const timelinePath = path.join(stage, 'timeline.json');
  const eventsPath = path.join(stage, 'sfx-events.json');
  const metricsPath = path.join(stage, 'metrics.json');
  try {
    await mkdir(stemsDir);
    const events = storySfxEvents(timeline);
    await Promise.all([
      writeFile(timelinePath, JSON.stringify(timeline)),
      writeFile(eventsPath, JSON.stringify({ events })),
      writeFile(path.join(stage, 'fluidsynth.conf'), '\n'),
    ]);
    await composeStoryMidi(timeline, { stemsDir });
    for (const stem of stemNames) await renderDry(stem, stage, assets, timeline.totalSamples);
    if (assets.mastering.engine === 'pedalboard') {
      const { stdout, stderr } = await exec(assets.mastering.executable, [...assets.mastering.args,
        fileURLToPath(new URL('./master_audio.py', import.meta.url)),
        '--timeline', timelinePath, '--audio-dir', stage, '--metrics', metricsPath, '--sfx-events', eventsPath,
      ], { windowsHide: true, encoding: 'utf8',
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, maxBuffer: 4 * 1024 * 1024 }).catch(error => {
        throw new Error(`pedalboard 母带处理失败\n${error.stderr?.trim() || error.message}`, { cause: error });
      });
      if (stdout.trim()) console.log(stdout.trim());
      if (stderr.trim()) console.warn(stderr.trim());
    } else if (assets.mastering.engine === 'ffmpeg') {
      throw new Error('弓弦导向分轨使用五条新分轨，当前 pedalboard 不可用，不能用旧五轨 FFmpeg 兜底预设。');
    } else {
      throw new Error(`无法识别母带引擎 ${assets.mastering.engine}`);
    }
    const files = [bgmMaster, sfxMaster].map(file => path.join(stage, path.basename(file)));
    if (!(await Promise.all(files.map(file => wavMatches(file, timeline.totalSamples)))).every(Boolean)) {
      throw new Error(`双母带未严格对齐 ${timeline.totalSamples} 个 44.1 kHz 立体声样本`);
    }
    const finalStems = path.join(audioDir, 'stems');
    await mkdir(finalStems, { recursive: true });
    const metrics = await readFile(metricsPath, 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT' && assets.mastering.engine === 'ffmpeg') return null;
      throw error;
    });
    const record = { timelineSignature: timeline.signature, codeSignature, samples: timeline.totalSamples,
      assets, metrics, events };
    const pendingRecord = path.join(stage, 'story-audio.json');
    await writeFile(pendingRecord, `${JSON.stringify(record, null, 2)}\n`);
    // Invalidate the old marker before any multi-file replacement. A partial run will be rebuilt.
    await rm(audioBuildRecord, { force: true });
    for (const name of await readdir(stemsDir)) {
      await rename(path.join(stemsDir, name), path.join(finalStems, name));
    }
    await rename(files[0], bgmMaster);
    await rename(files[1], sfxMaster);
    for (const legacyStem of ['piano', 'strings', 'plucks', 'pulse']) {
      for (const extension of ['mid', 'wav']) {
        const suffix = extension === 'wav' ? '_dry.wav' : '.mid';
        await rm(path.join(finalStems, `stem_${legacyStem}${suffix}`), { force: true });
      }
    }
    await rename(pendingRecord, audioBuildRecord);
    console.log(`双母带 PASS · ${timeline.totalDurationSec.toFixed(3)} s · ${assets.mastering.engine}`);
    return record;
  } finally {
    if (path.dirname(stage) !== cache || !path.basename(stage).startsWith('render-')) {
      throw new Error('母带临时目录路径异常');
    }
    await rm(stage, { recursive: true, force: true });
  }
}

export async function ensureStoryAudio({ timeline, force = false } = {}) {
  const activeTimeline = timeline ?? await loadStoryAudioTimeline();
  const release = await lockOutput(audioDir);
  try {
    const codeSignature = await audioCodeSignature();
    const record = (!force && await reuseBuild(activeTimeline, codeSignature)) || await buildAudio(activeTimeline, codeSignature);
    return { bgmPath: bgmMaster, sfxPath: sfxMaster, record, timeline: activeTimeline };
  } finally {
    await release();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { force: { type: 'boolean' } } });
    const { bgmPath, sfxPath } = await ensureStoryAudio({ force: values.force });
    console.log(bgmPath);
    console.log(sfxPath);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
