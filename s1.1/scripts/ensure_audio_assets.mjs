import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';

const exec = promisify(execFile);
const cache = fileURLToPath(new URL('../audio/.cache/', import.meta.url));
const binDirectory = path.join(cache, 'bin');
const venv = path.join(cache, 'venv');
const windows = process.platform === 'win32';
const fluidName = windows ? 'fluidsynth.exe' : 'fluidsynth';
const venvPython = path.join(venv, windows ? 'Scripts' : 'bin', windows ? 'python.exe' : 'python');
const fluidRelease = 'v2.6.3';
// The checksums are published alongside the upstream GitHub release assets.
const windowsPackages = {
  x64: ['win10-x64-cpp11', '5522023a247de0e7d27c7678733d5abe7a591ef3b5fa400a520b8b50e0ae3791'],
  ia32: ['win10-x86-cpp11', '912af7a33b132bb5c3d213f41050bbb4a3ce3637b8853e3ffd6304020137e1b5'],
  arm64: ['win11-arm64-cpp11', '6e43f8cf3733551a104b6deb36fc8cc4b99e7fbf913ed1ae4142ea82d22bfb90'],
};

const soundFontCommit = '97049183643d5fc5a9322a69c5b09efb667c6c3a';
const soundFontBlob = '298b552d2e9d1307e03e5c5c99d2c046aaed9ec3';
const soundFontSha256 = '9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe';
const soundFontBase = `https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/${soundFontCommit}`;
const soundFontSources = [
  { url: `${soundFontBase}/GeneralUser-GS.sf2` },
  {
    url: `https://api.github.com/repos/mrbumpy409/GeneralUser-GS/contents/GeneralUser-GS.sf2?ref=${soundFontCommit}`,
    accept: 'application/vnd.github.raw+json',
  },
];

const packageNames = ['pedalboard', 'numpy', 'scipy', 'soundfile'];
const packagePins = ['pedalboard==0.9.26', 'numpy==2.5.5', 'scipy==1.18.1', 'soundfile==0.14.0'];
const pythonInfo = [
  'import json, sys',
  'print(json.dumps({"executable": sys.executable, "python": sys.version.split()[0], "major": sys.version_info.major, "minor": sys.version_info.minor}))',
].join('\n');
const pythonAudioInfo = [
  'import json, sys',
  'from importlib.metadata import version',
  'from scipy import signal',
  'from pedalboard import Pedalboard, Compressor, Reverb, Limiter, HighpassFilter, LowpassFilter, PeakFilter, LowShelfFilter, HighShelfFilter',
  'import numpy, soundfile',
  `print(json.dumps({"python": sys.version.split()[0], "packages": {name: version(name) for name in ${JSON.stringify(packageNames)}}}))`,
].join('\n');

function command(executable, args, options = {}) {
  return exec(executable, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options });
}

function failure(error) {
  return error.stderr?.trim().split(/\r?\n/).slice(-6).join('\n') || error.message;
}

async function download(source, destination) {
  const headers = { 'User-Agent': 'S1.1-score-assets/1.0' };
  if (source.accept) headers.Accept = source.accept;
  try {
    const response = await fetch(source.url, { headers, signal: AbortSignal.timeout(240_000) });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
  } catch (error) {
    try {
      await command(windows ? 'curl.exe' : 'curl', [
        '--fail', '--location', '--silent', '--show-error', '--max-time', '240',
        ...Object.entries(headers).flatMap(([key, value]) => ['--header', `${key}: ${value}`]),
        '--output', destination, source.url,
      ], { timeout: 245_000 });
    } catch (retryError) {
      throw new Error(`${source.url} 下载失败，fetch ${failure(error)}，curl ${failure(retryError)}`);
    }
  }
}

async function checkFluid(executable) {
  const { stdout, stderr } = await command(executable, ['--version'], { timeout: 12_000 });
  const output = `${stdout}\n${stderr}`;
  const version = output.match(/FluidSynth (?:runtime )?version\s+([\w.-]+)/i)?.[1];
  const executableVersion = output.match(/FluidSynth executable version\s+([\w.-]+)/i)?.[1] ?? version;
  if (!version) throw new Error('fluidsynth --version 未返回可识别的版本号');
  if (/Audio to file rendering:\s*no/i.test(output)) throw new Error('FluidSynth 此构建没有文件渲染支持');
  return { executable, version, executableVersion };
}

async function directoryFluidExecutables(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => entry.name === fluidName && entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name)).sort();
}

async function archiveHash(file) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

async function installWindowsFluid() {
  const pkg = windowsPackages[process.arch];
  if (!pkg) throw new Error(`FluidSynth 官方便携版没有 Windows ${process.arch} 构建`);
  const [arch, checksum] = pkg;
  const archiveName = `fluidsynth-${fluidRelease}-${arch}.zip`;
  const archive = path.join(cache, archiveName);
  const stage = `${archive}.${process.pid}.part`;
  const source = { url: `https://github.com/FluidSynth/fluidsynth/releases/download/${fluidRelease}/${archiveName}` };
  try {
    if (await archiveHash(archive).catch(() => '') !== checksum) {
      await download(source, stage);
      if (await archiveHash(stage) !== checksum) throw new Error(`${archiveName} SHA-256 校验失败`);
      await rename(stage, archive);
    }
    const destination = path.join(binDirectory, `fluidsynth-${fluidRelease}`);
    await command('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Expand-Archive -LiteralPath $env:S11_AUDIO_ARCHIVE -DestinationPath $env:S11_AUDIO_BIN -Force -ErrorAction Stop',
    ], {
      timeout: 45_000,
      env: { ...process.env, S11_AUDIO_ARCHIVE: archive, S11_AUDIO_BIN: destination },
    });
    const [executable] = await directoryFluidExecutables(destination);
    if (!executable) throw new Error(`${archiveName} 解压后找不到 ${fluidName}`);
    return await checkFluid(executable);
  } finally {
    await rm(stage, { force: true });
  }
}

async function installWithWinget() {
  await command('winget.exe', ['install', '-e', '--id', 'FluidSynth.FluidSynth',
    '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], { timeout: 180_000 });
  const installedLink = process.env.LOCALAPPDATA
    && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', fluidName);
  return await checkFluid(installedLink || fluidName).catch(() => checkFluid(fluidName));
}

async function ensureFluidSynth() {
  const errors = [];
  const locations = [fluidName, ...await directoryFluidExecutables(binDirectory)];
  for (const executable of locations) {
    try {
      return await checkFluid(executable);
    } catch (error) {
      errors.push(`${executable}: ${failure(error)}`);
    }
  }
  if (windows) {
    for (const install of [installWindowsFluid, installWithWinget]) {
      try {
        return await install();
      } catch (error) {
        errors.push(failure(error));
      }
    }
  } else if (process.platform === 'darwin') {
    try {
      await command('brew', ['install', 'fluid-synth'], { timeout: 240_000 });
      const { stdout } = await command('brew', ['--prefix', 'fluid-synth']);
      return await checkFluid(path.join(stdout.trim(), 'bin', fluidName));
    } catch (error) {
      errors.push(failure(error));
    }
  } else {
    errors.push('请通过系统包管理器安装 fluidsynth，或在音频缓存 bin/ 中放入可运行的 fluidsynth');
  }
  throw new Error(`FluidSynth 安装或执行失败\n${errors.join('\n')}`);
}

async function readAt(file, position, size) {
  const bytes = Buffer.alloc(size);
  const { bytesRead } = await file.read(bytes, 0, size, position);
  if (bytesRead !== size) throw new Error('SF2 数据块意外截断');
  return bytes;
}

async function riffChunks(file, from, end) {
  const chunks = [];
  let offset = from;
  while (offset + 8 <= end) {
    const header = await readAt(file, offset, 8);
    const length = header.readUInt32LE(4);
    const start = offset + 8;
    if (start + length > end) throw new Error('SF2 数据块尺寸超出 RIFF 边界');
    chunks.push({ id: header.toString('ascii', 0, 4), start, length });
    offset = start + length + length % 2;
  }
  if (offset !== end) throw new Error('SF2 RIFF 数据块对齐错误');
  return chunks;
}

async function validateSoundFont(filename) {
  const file = await open(filename, 'r');
  let bytes;
  try {
    ({ size: bytes } = await file.stat());
    if (bytes <= 20 * 1024 * 1024) throw new Error(`SF2 仅 ${bytes} 字节，需大于 20 MB`);
    const header = await readAt(file, 0, 12);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'sfbk'
      || header.readUInt32LE(4) + 8 !== bytes) {
      throw new Error('前 12 字节须为 RIFF....sfbk，且 RIFF 声明长度须与文件一致');
    }
    const root = await riffChunks(file, 12, bytes);
    const lists = new Map();
    for (const chunk of root.filter(chunk => chunk.id === 'LIST' && chunk.length >= 4)) {
      const type = (await readAt(file, chunk.start, 4)).toString('ascii');
      lists.set(type, await riffChunks(file, chunk.start + 4, chunk.start + chunk.length));
    }
    if (!lists.get('sdta')?.some(chunk => chunk.id === 'smpl' && chunk.length > 0)) {
      throw new Error('SF2 缺少 PCM 采样区');
    }
    const presets = lists.get('pdta')?.find(chunk => chunk.id === 'phdr');
    if (!presets || presets.length < 38 || presets.length % 38 !== 0) throw new Error('SF2 音色表缺失或损坏');
    const records = await readAt(file, presets.start, presets.length);
    const bankZero = new Set();
    for (let offset = 0; offset < records.length - 38; offset += 38) {
      if (records.readUInt16LE(offset + 22) === 0) bankZero.add(records.readUInt16LE(offset + 20));
    }
    const missing = Array.from({ length: 128 }, (_, index) => index).filter(program => !bankZero.has(program));
    if (missing.length) throw new Error(`不完整的 GM Bank 0，缺少 Program ${missing.join(', ')}`);
  } finally {
    await file.close();
  }
  const blob = createHash('sha1').update(`blob ${bytes}\0`);
  const sha256 = createHash('sha256');
  for await (const data of createReadStream(filename)) {
    blob.update(data);
    sha256.update(data);
  }
  const digest = sha256.digest('hex');
  if (blob.digest('hex') !== soundFontBlob || digest !== soundFontSha256) {
    throw new Error('SF2 与发布者固定提交的 Git blob 或 SHA-256 校验值不一致');
  }
  return { bytes, header: 'RIFF....sfbk', sha256: digest, programs: 128 };
}

async function ensureSoundFont() {
  const directory = path.join(cache, 'soundfonts');
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, 'GeneralUser_GS.sf2');
  const stage = `${filename}.${process.pid}.part`;
  const provenance = {
    path: filename,
    name: 'GeneralUser GS 2.0.3',
    source: 'https://github.com/mrbumpy409/GeneralUser-GS/tree/' + soundFontCommit,
    license: `https://github.com/mrbumpy409/GeneralUser-GS/blob/${soundFontCommit}/documentation/LICENSE.txt`,
  };
  const errors = [];
  try {
    return { ...provenance, ...await validateSoundFont(filename) };
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push(`缓存: ${failure(error)}`);
  }
  for (const source of soundFontSources) {
    try {
      await download(source, stage);
      const validated = await validateSoundFont(stage);
      await rename(stage, filename);
      return { ...provenance, ...validated };
    } catch (error) {
      errors.push(`${source.url}: ${failure(error)}`);
    } finally {
      await rm(stage, { force: true });
    }
  }
  throw new Error(`GeneralUser GS SoundFont 所有来源均失败\n${errors.join('\n')}`);
}

async function pythonProbe(executable, args, script) {
  const { stdout } = await command(executable, [...args, '-c', script], { timeout: 15_000 });
  return JSON.parse(stdout.trim());
}

async function checkPedalboard(executable, args = []) {
  const info = await pythonProbe(executable, args, pythonAudioInfo);
  return { engine: 'pedalboard', executable, args, version: info.packages.pedalboard, ...info };
}

async function ensureMastering() {
  const errors = [];
  try {
    return await checkPedalboard(venvPython);
  } catch (error) {
    errors.push(`缓存 Python: ${failure(error)}`);
  }
  const interpreters = [['python', []], ['py', ['-3']], ['python3', []]];
  let managedPython;
  try {
    const { stdout } = await command('uv', ['python', 'find', '3.12'], { timeout: 8_000 });
    managedPython = stdout.trim();
    if (managedPython) interpreters.push([managedPython, []]);
  } catch {
    // uv is optional when a system interpreter is installed.
  }
  const available = [];
  for (const [executable, args] of interpreters) {
    try {
      const info = await pythonProbe(executable, args, pythonInfo);
      if (info.major !== 3 || info.minor < 10) throw new Error(`Python ${info.python} 低于最低版本 3.10`);
      try {
        return await checkPedalboard(info.executable);
      } catch (error) {
        errors.push(`${info.executable}: ${failure(error)}`);
      }
      if (!available.some(candidate => candidate.executable === info.executable)) available.push(info);
    } catch (error) {
      errors.push(`${[executable, ...args].join(' ')}: ${failure(error)}`);
    }
  }
  if (available.length) {
    const selected = available.find(candidate => candidate.minor === 12) ?? available[0];
    try {
      let local;
      try {
        local = await pythonProbe(venvPython, [], pythonInfo);
      } catch {
        if (managedPython === selected.executable) {
          await command('uv', ['venv', '--python', selected.executable, '--seed', '--allow-existing', venv],
            { timeout: 120_000 });
        } else {
          await command(selected.executable, ['-m', 'venv', venv], { timeout: 120_000 });
        }
        local = await pythonProbe(venvPython, [], pythonInfo);
      }
      const packages = local.minor >= 12 ? packagePins : packageNames;
      await command(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--only-binary=:all:', ...packages],
        { timeout: 300_000 });
      return await checkPedalboard(venvPython);
    } catch (error) {
      errors.push(`Python 母带环境安装失败: ${failure(error)}`);
    }
  }
  try {
    const { stdout } = await command('ffmpeg', ['-version'], { timeout: 15_000 });
    const version = stdout.split(/\r?\n/)[0].match(/^ffmpeg version (\S+)/i)?.[1];
    if (!version) throw new Error('ffmpeg -version 未返回可识别的版本号');
    return { engine: 'ffmpeg', executable: 'ffmpeg', args: [], version, reason: errors.join('\n') };
  } catch (error) {
    errors.push(`FFmpeg 母带兜底: ${failure(error)}`);
    throw new Error(`Python 和 FFmpeg 母带环境皆不可用\n${errors.join('\n')}`);
  }
}

export async function ensureAudioAssets() {
  await mkdir(cache, { recursive: true });
  const release = await lockfile.lock(cache, {
    lockfilePath: path.join(cache, '.assets.lock'),
    stale: 120_000,
    update: 5_000,
    retries: { retries: 120, factor: 1, minTimeout: 1_000 },
  });
  try {
    const fluidSynth = await ensureFluidSynth();
    const soundFont = await ensureSoundFont();
    const mastering = await ensureMastering();
    const manifest = { fluidSynth, soundFont, mastering };
    const filename = path.join(cache, 'assets.json');
    const temporary = `${filename}.${process.pid}.part`;
    await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n');
    await rename(temporary, filename);
    return manifest;
  } finally {
    await release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { fluidSynth, soundFont, mastering } = await ensureAudioAssets();
    console.log(`FluidSynth ${fluidSynth.version} (executable ${fluidSynth.executableVersion}) | ${fluidSynth.executable}`);
    console.log(`${soundFont.name} | ${(soundFont.bytes / 1024 / 1024).toFixed(2)} MiB | ${soundFont.header} | GM ${soundFont.programs}/128`);
    console.log(`SF2 SHA-256 ${soundFont.sha256}`);
    console.log(`Mastering ${mastering.engine} ${mastering.version}`);
    if (mastering.packages) console.log(`Python ${mastering.python} | ${JSON.stringify(mastering.packages)}`);
    if (mastering.reason) console.warn(mastering.reason);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
