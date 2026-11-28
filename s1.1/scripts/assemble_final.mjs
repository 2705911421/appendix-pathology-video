import { randomUUID } from 'node:crypto';
import { access, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { assertBlindReviewText } from '../shared/blindReview.js';
import { DEFAULT_PROFILE, getRenderProfile } from '../shared/renderProfile.js';
import { lockOutput } from './build_lock.mjs';
import { checkVideo, inspectMedia, runMedia, withinSeconds } from './media_probe.mjs';
import { scanWhiteFrames } from './scan_white_frames.mjs';
import { CREDITS_TIMING } from '../shared/timelineHelper.js';
import { voiceFile } from './sync_tts_durations.mjs';
import { ensureStoryAudio } from './render_story_audio.mjs';
import { loadStoryAudioTimeline, outDir, rate } from './story_audio_timeline.mjs';

const title = '盲审稿-一根“香肠”的变质日记：阑尾的粉→红→黄→黑';
export function finalVideoName(profileName, hasVoice) {
  const { outputHeight, fps } = getRenderProfile(profileName);
  if (outputHeight) return `review_s1.1_${outputHeight}p_${fps}fps.mp4`;
  if (profileName === 'teammate_1080p36') return `teammate_s1.1_1080p_36fps${hasVoice ? '_voice' : ''}.mp4`;
  return `${title}${hasVoice ? '' : '（纯配乐版）'}.mp4`;
}

async function checkOutput(file, frames, creditsDuration, profile, review, loudnessTarget, inkAnchors) {
  const duration = frames / profile.fps;
  const { streams, format } = await inspectMedia(file);
  const [video, audio] = streams;
  checkVideo(video, profile);
  const tolerance = 1 / profile.fps + .001;
  if (streams.length !== 2 || Number(video.nb_frames) !== frames
    || !withinSeconds(video.duration, duration, .001) || !withinSeconds(video.start_time, 0, .001)
    || !withinSeconds(format.duration, duration, tolerance) || audio.codec_name !== 'aac'
    || !withinSeconds(audio.start_time, 0, .001) || Number(audio.sample_rate) !== rate
    || audio.channels !== 2 || !withinSeconds(audio.duration, duration, tolerance)) {
    throw new Error('ffprobe 帧数、总时长或 AAC 立体声规格异常');
  }
  const structuralTags = /^(?:major_brand|minor_version|compatible_brands|language|handler_name|vendor_id)$/u;
  for (const tags of [format.tags, ...streams.map(stream => stream.tags)]) {
    for (const [key, value] of Object.entries(tags ?? {})) {
      if (!structuralTags.test(key)) throw new Error(`发现应清除的元数据 ${key}`);
      assertBlindReviewText(value);
    }
  }
  console.log(`ffprobe PASS（${video.width}×${video.height}，${profile.fps} fps，${frames} 帧，${duration.toFixed(3)} 秒）`);

  const detectors = 'blackdetect=d=0:pix_th=0.10:pic_th=0.98,freezedetect=n=-70dB:d=3.5';
  const { stdout, stderr } = await runMedia('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-nostats', '-nostdin',
    '-xerror', '-threads', '4', '-i', file, '-map', '0:v', '-an', '-sn', '-vf', detectors, '-fps_mode', 'passthrough',
    '-threads:v', '2', '-f', 'framemd5', '-']);
  const black = [...stderr.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/gu)]
    .map(([, start, end]) => [Number(start), Number(end)]);
  const freeze = [];
  for (const [, boundary, stamp] of stderr.matchAll(/freeze_(start|end):\s*([\d.]+)/gu)) {
    if (boundary === 'start') freeze.push([Number(stamp), duration]);
    else if (freeze.length) freeze.at(-1)[1] = Number(stamp);
  }
  const ranges = intervals => intervals.map(([start, end]) => `${start.toFixed(3)}–${end.toFixed(3)}s`).join('、');
  if (black.length) throw new Error(`blackdetect 发现黑帧 ${ranges(black)}`);
  const creditsStart = frames - Math.round(creditsDuration * profile.fps);
  const early = freeze.filter(([start]) => start < creditsStart / profile.fps);
  console.log(`blackdetect PASS。freezedetect 标记正片 ${early.length} 处低动量区间${early.length ? ` ${ranges(early)}` : ''}。`);
  const hashes = stdout.split(/\r?\n/u).filter(line => line.startsWith('0,')).map(line => line.slice(line.lastIndexOf(',') + 1).trim());
  if (hashes.length !== frames) throw new Error(`逐帧复核解码出 ${hashes.length} 帧，预期 ${frames} 帧`);
  let longest = 0;
  for (let end = 1, start = 0; end <= creditsStart; end++) {
    if (end < creditsStart && hashes[end] === hashes[start]) continue;
    longest = Math.max(longest, end - start);
    if (end - start > 3 * profile.fps) {
      throw new Error(`正片出现超过 3 秒的完全重复画面 ${ranges([[start / profile.fps, end / profile.fps]])}`);
    }
    start = end;
  }
  console.log(`逐帧哈希 PASS（正片最长连续同帧 ${(longest / profile.fps).toFixed(3)} 秒）。`);
  if (review && creditsDuration > 0) {
    await scanWhiteFrames(file, { frames, fps: profile.fps, creditsDuration, bridges: inkAnchors });
  }
  const { stderr: report } = await runMedia('ffmpeg', ['-hide_banner', '-nostats', '-nostdin', '-xerror', '-i', file,
    '-map', '0:a:0', '-vn', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-']);
  const summary = report.slice(report.lastIndexOf('Summary:'));
  const integrated = Number(/\bI:\s*(-?[\d.]+) LUFS/u.exec(summary)?.[1]);
  const peak = Number(/\bPeak:\s*(-?[\d.]+) dB(?:FS|TP)/u.exec(summary)?.[1]);
  const lra = Number(/\bLRA:\s*(-?[\d.]+) LU/u.exec(summary)?.[1]);
  if (![integrated, peak, lra].every(Number.isFinite) || Math.abs(integrated - loudnessTarget) > 1.0 || peak > -1.0) {
    throw new Error(`成片响度校验失败（${integrated} LUFS，${peak} dBTP，目标 ${loudnessTarget} LUFS，真峰值 ≤ -1 dBTP）`);
  }
  console.log(`ebur128 PASS（${integrated} LUFS，LRA ${lra} LU，${peak} dBTP）。`);
}

const loudnessTarget = -15;
const ffmpegCommon = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-y'];
const metadataOptions = ['-map_metadata', '-1', '-map_metadata:s:v', '-1', '-map_metadata:s:a', '-1',
  '-map_chapters', '-1', '-metadata:s:v:0', 'handler_name=', '-metadata:s:a:0', 'handler_name='];

export function storyMixFilter(samples, voicePath) {
  const fit = `apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB`;
  const input = index => `[${index}:a:0]aresample=${rate},aformat=channel_layouts=stereo,${fit}`;
  const mix = voicePath
    ? `${input(0)},asplit=2[bed][bedDry];${input(1)},volume=-12dB[sfx];`
      + `${input(2)},highpass=f=80,asplit=2[voice][control];`
      + '[bed][control]sidechaincompress=threshold=0.035:ratio=6:attack=15:release=340[duck];'
      // Parallel compression preserves musical detail and caps total ducking at 6.4 dB.
      + "[bedDry][duck]amix=inputs=2:normalize=0:weights='0.48 0.52'[bgm];"
      + '[voice][sfx][bgm]amix=inputs=3:duration=longest:normalize=0[mix];'
    : `${input(0)}[bgm];${input(1)},volume=-5.5dB[sfx];`
      + '[bgm][sfx]amix=inputs=2:duration=longest:normalize=0[mix];';
  return mix + `[mix]loudnorm=I=${loudnessTarget}:TP=-1.5:LRA=11,aresample=${rate},${fit}[master]`;
}

function audioInputs({ bgmPath, sfxPath }, voicePath) {
  return ['-i', bgmPath, '-i', sfxPath, ...(voicePath ? ['-i', voicePath] : [])];
}

async function ifFile(file) {
  try {
    await access(file);
    return file;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function latestReview() {
  const named = /^review_s1\.1_480p_\d+fps(?:[_-][\w.-]+)?\.mp4$/iu;
  const candidates = await Promise.all((await readdir(outDir)).filter(name => named.test(name)
    && !/(?:audit|partial|pending|tmp)/iu.test(name)).map(async name => {
    const file = path.join(outDir, name);
    return { file, info: await stat(file) };
  }));
  for (const { file, info } of candidates.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || a.file.localeCompare(b.file))) {
    if (!info.isFile()) continue;
    const { streams } = await inspectMedia(file);
    const video = streams.find(stream => stream.codec_type === 'video');
    if (video?.height === 480 && video.codec_name === 'h264') return file;
  }
  throw new Error('out/ 中没有找到已渲染的 480P 审片视频');
}

export async function assembleMusicAudit({ source, force = false } = {}) {
  const release = await lockOutput(outDir);
  const destination = path.join(outDir, 'review_s1.1_480p_music_audit.mp4');
  const preview = path.join(outDir, 'story_music_preview.mp3');
  const token = randomUUID();
  const pendingVideo = `${destination}.${token}.pending.mp4`;
  const pendingAudio = `${preview}.${token}.pending.mp3`;
  const premaster = path.join(outDir, `.story-mix-${token}.wav`);
  try {
    const videoPath = source ? path.resolve(source) : await latestReview();
    if (videoPath === destination) throw new Error('审片输入不能与输出相同');
    const { streams } = await inspectMedia(videoPath);
    const video = streams.find(stream => stream.codec_type === 'video');
    const duration = Number(video?.duration);
    if (!Number.isFinite(duration) || video.height !== 480 || video.codec_name !== 'h264') {
      throw new Error('审片输入必须是有明确时长的 480P H.264 视频');
    }
    const voicePath = await ifFile(voiceFile);
    const timeline = await loadStoryAudioTimeline();
    if (!withinSeconds(duration, timeline.totalDurationSec, .10)) {
      throw new Error(`审片时长 ${duration}s 与母带时钟 ${timeline.totalDurationSec}s 不一致，请使用与当前时间轴对应的审片源`);
    }
    const masters = await ensureStoryAudio({ timeline, force });
    const samples = Math.round(duration * rate);
    const mixStart = performance.now();
    await runMedia('ffmpeg', [...ffmpegCommon, ...audioInputs(masters, voicePath),
      '-filter_complex', storyMixFilter(samples, voicePath), '-map', '[master]', '-c:a', 'pcm_f32le',
      '-map_metadata', '-1', '-fflags', '+bitexact', premaster]);
    const mixSeconds = (performance.now() - mixStart) / 1000;
    const started = performance.now();
    const mux = runMedia('ffmpeg', [...ffmpegCommon, '-i', videoPath, '-i', premaster,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
      '-af', 'apad=pad_dur=0.25', '-t', String(duration),
      '-c:a', 'aac', '-b:a', '192k', '-ar', String(rate), '-ac', '2', '-flags:a', '+bitexact',
      ...metadataOptions, '-movflags', '+faststart', '-fflags', '+bitexact', '-shortest', pendingVideo])
      .then(() => (performance.now() - started) / 1000);
    const mp3 = runMedia('ffmpeg', [...ffmpegCommon, '-i', premaster, '-map', '0:a:0',
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', String(rate), '-ac', '2',
      '-map_metadata', '-1', '-fflags', '+bitexact', pendingAudio]);
    const [videoResult, audioResult] = await Promise.allSettled([mux, mp3]);
    if (videoResult.status === 'rejected') throw videoResult.reason;
    if (audioResult.status === 'rejected') throw audioResult.reason;
    const muxSeconds = videoResult.value;
    const { auditStoryAudio, publishStoryAudioAudit } = await import('./audit_story_audio.mjs');
    const report = await auditStoryAudio({ source: videoPath, video: pendingVideo, preview: pendingAudio, destination,
      timeline, record: masters.record, muxSeconds, mixSeconds, voice: Boolean(voicePath) });
    await rename(pendingVideo, destination);
    await rename(pendingAudio, preview);
    await publishStoryAudioAudit(report);
    console.log(`配乐响度处理 ${mixSeconds.toFixed(2)} s · FFmpeg 复制视频流并编码 AAC ${muxSeconds.toFixed(2)} s`);
    console.log(destination);
    console.log(preview);
  } finally {
    await Promise.all([pendingVideo, pendingAudio, premaster].map(file => rm(file, { force: true })));
    await release();
  }
}

export async function assembleFinal({
  segments, frames, voicePath, destination, scratch, bridges = [], inkAnchors = bridges,
  creditsDuration = CREDITS_TIMING.duration, profileName = DEFAULT_PROFILE,
}) {
  const profile = getRenderProfile(profileName);
  const review = profile.outputHeight === 480;
  const manifest = path.join(scratch, '.assemble-segments.ffconcat');
  const pending = path.join(scratch, '.assemble-verified.mp4');
  let totalFrames = 0;
  const lines = ['ffconcat version 1.0'];
  for (const file of segments) {
    const relative = path.relative(scratch, file);
    if (!/^[\w.-]+\.mp4$/u.test(relative)) throw new Error('分段文件必须位于合成临时目录');
    const { streams } = await inspectMedia(file);
    if (streams.length !== 1) throw new Error(`分段应只含视频 ${relative}`);
    checkVideo(streams[0], profile);
    const count = Number(streams[0].nb_frames);
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error(`分段帧数无效 ${relative}`);
    totalFrames += count;
    lines.push(`file ${relative}`, `duration ${(count / profile.fps).toFixed(6)}`);
  }
  const expectedFrames = frames ?? totalFrames;
  if (!totalFrames || totalFrames !== expectedFrames) throw new Error(`分段合计 ${totalFrames} 帧，预期 ${expectedFrames} 帧`);
  try {
    const duration = expectedFrames / profile.fps;
    const timeline = await loadStoryAudioTimeline({ defaults: !voicePath });
    if (!withinSeconds(duration, timeline.totalDurationSec, 1 / profile.fps + .001)) {
      throw new Error(`分段时长 ${duration}s 与母带时钟 ${timeline.totalDurationSec}s 不一致`);
    }
    const masters = await ensureStoryAudio({ timeline });
    await writeFile(manifest, `${lines.join('\n')}\n`);
    await runMedia('ffmpeg', [...ffmpegCommon, ...audioInputs(masters, voicePath),
      '-f', 'concat', '-safe', '1', '-i', manifest,
      '-filter_complex', storyMixFilter(Math.round(duration * rate), voicePath),
      '-map', `${voicePath ? 3 : 2}:v:0`, '-map', '[master]',
      '-c:v', 'copy', '-bsf:v', 'filter_units=remove_types=6',
      '-c:a', 'aac', '-b:a', '192k', '-ar', String(rate), '-ac', '2', '-flags:a', '+bitexact',
      ...metadataOptions, '-fflags', '+bitexact', '-video_track_timescale', String(profile.fps * 1000),
      '-movflags', '+faststart', pending]);
    await checkOutput(pending, expectedFrames, creditsDuration, profile, review, loudnessTarget, inkAnchors);
    await rename(pending, destination);
  } finally {
    await Promise.all([manifest, pending].map(file => rm(file, { force: true })));
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      profile: { type: 'string', default: DEFAULT_PROFILE },
      'segments-dir': { type: 'string' },
      'music-audit': { type: 'boolean' },
      'review-source': { type: 'string' },
      'force-audio': { type: 'boolean' },
    } });
    if (values['music-audit']) {
      await assembleMusicAudit({ source: values['review-source'], force: values['force-audio'] });
    } else {
      if (!values['segments-dir']) {
        throw new Error('用法 node s1.1/scripts/assemble_final.mjs --music-audit 或 --segments-dir=<分段目录>');
      }
      const profileName = values.profile;
      const profile = getRenderProfile(profileName);
      const scratch = path.resolve(values['segments-dir']);
      const segments = Array.from({ length: 6 }, (_, index) => path.join(scratch, `s1.1-${index + 1}${profile.segmentSuffix}.mp4`));
      const voicePath = await ifFile(path.join(scratch, 'voice_master.wav')) ?? await ifFile(voiceFile);
      const destination = path.join(outDir, finalVideoName(profileName, Boolean(voicePath)));
      const release = await lockOutput(outDir);
      try {
        await assembleFinal({ segments, voicePath, destination, scratch, profileName });
      } finally {
        await release();
      }
      console.log(destination);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
