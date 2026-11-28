# 一根“香肠”的变质日记

`s1.1` 是六段水彩阑尾病理科普动画，画面使用 1920×1080 逻辑坐标。路线 A 导出 **4K、60 fps 纯配乐母带**，路线 B 导出 **1080p、36 fps 的 MiMo TTS 配音版**。Chromium 负责绘制，FFmpeg 负责编码和合片。

## 1. 确认仓库与运行环境

在 harness 中打开仓库根目录。这个目录同时有 `package.json`、`package-lock.json` 和 `s1.1/`。在 `main` 分支使用已同步的发布版本。开始前记录当前提交，便于交付时追溯。

```sh
git rev-parse --show-toplevel
git branch --show-current
git rev-parse --short=7 HEAD
git status --short
node --version
npm --version
ffmpeg -hide_banner -h encoder=libx264
ffprobe -version
```

- Node.js 至少为 22.12，`ffmpeg` 和 `ffprobe` 都能从当前终端的 `PATH` 找到。编码器检查应显示 `Encoder libx264`。
- 路线 A 的输出盘至少留出 10 GiB，路线 B 至少 3 GiB。构建期间终端需允许启动本地 Chromium、FFmpeg 和用于渲染的环回地址服务。首次准备音频资源需要联网。
- 以下命令均从仓库根目录执行。一次只在同一工作目录运行一个全片构建或配音回填任务。
- Windows PowerShell 若拦截 npm 的脚本入口，把下文的 `npm` 和 `npx` 分别写成 `npm.cmd` 和 `npx.cmd`，参数照旧。

按锁文件安装依赖和渲染用 Chromium。

```sh
npm ci
npx playwright install chromium
```

Linux 若缺 Chromium 系统库，可用 `npx playwright install --with-deps chromium` 替代第二条。如果机器已有可用的系统 Chrome，也可以跳过 Chromium 下载。渲染脚本在 Playwright Chromium 缺失时会回退到系统 Chrome。需要指定浏览器时，在当前终端设置 `CHROME_PATH` 为其可执行文件的绝对路径。PowerShell 使用 `$env:CHROME_PATH = '实际的 chrome.exe 路径'`，Bash 使用 `export CHROME_PATH='/实际的 Chrome 可执行文件路径'`。字体随 npm 锁定依赖安装，使用 Noto Sans SC、Noto Serif SC 和 LXGW WenKai（SIL Open Font License 1.1）。

## 2. 选定这次交付的音轨

| 交付版本 | 构建前的输入 | 成片文件名 |
| --- | --- | --- |
| 路线 A · 4K 纯配乐 | `s1.1/external_tts/` 中没有匹配 `S01`–`S25` 的 WAV 或 MP3，目录不存在也可以 | 构建日志打印的 4K 纯配乐 MP4 |
| 路线 B · 1080p MiMo TTS | `s1.1/external_tts/` 中有 `S01`–`S25` 各一份 WAV 或 MP3 | `teammate_s1.1_1080p_36fps_voice.mp4` |

路线 B 先运行 `npm run export:tts`，生成 `s1.1/out/tts_cue_sheet.json` 和配音目录。用团队的 MiMo TTS 流程按清单生成 25 条配音，将音频保存到本机 `s1.1/external_tts/`，例如 `S01.wav`、`S02.mp3`。每个编号只保留一个文件，桥段及 `S26` 由时间线留空。构建会核查编号和完整性。MiMo 凭据由团队的配音环境管理，仓库构建只读取本机音频文件。走路线 A 时，可把已有配音移到团队约定的本地素材目录。

正式构建会自动读取配音时长，生成 `s1.1/out/master_timeline.json` 和 `s1.1/audio/voice_master.wav`，按录音实长对齐字幕、画面和配乐。口播段自动压低配乐，两个版本的响度目标均为 −15 LUFS。

配乐采用 `tonal + @tonejs/midi + FluidSynth + 开源原声 SoundFont + pedalboard`。前两者编写六幕五轨 MIDI，FluidSynth 以原声采样渲染干声，Pedalboard 输出 44.1 kHz 立体声配乐和拟音母带。运行 `assemble_final.mjs`、`build_master_all.mjs` 或 `node s1.1/scripts/render_story_audio.mjs` 时，需要生成母带就会自动调用 `ensure_audio_assets.mjs` 下载及校验 SoundFont，并检查 FluidSynth 和母带环境。音色库缓存在 `s1.1/audio/.cache/`，无需手动寻找。

已有 480P 审片时，从仓库根目录运行 `node s1.1/scripts/assemble_final.mjs --music-audit`。该命令选取最新审片并复制其视频流，生成音乐审片 MP4、试听 MP3 和声学报告，均位于 `s1.1/out/`。首次运行会下载原声音色库并准备本地母带环境。

## 3. 跑门禁并验证选定档位

逐条执行，前一条退出码为 0 后再继续。科学门禁要求当前分支为 `main`。

```sh
npm test
node s1.1/scripts/verify_science_invariants.mjs
```

科学门禁应输出 `SCIENCE INVARIANTS · 100% PASS`。按路线选择下面一条冒烟命令，再运行第 4 步的同档位命令。

| 路线 | 冒烟命令 |
| --- | --- |
| A · 4K、60 fps | `npm run smoke -- --profile=master` |
| B · 1080p、36 fps | `npm run smoke -- --profile=teammate_1080p36` |

## 4. 正式构建并跟踪到结束

| 路线 | 正式构建命令 |
| --- | --- |
| A · 4K、60 fps | `npm run build:master -- --profile=master --workers=1` |
| B · 1080p、36 fps + MiMo TTS | `npm run build:master -- --profile=teammate_1080p36 --workers=1` |

保留命令里的 npm 参数分隔符 `--` 和完整的 `--profile`。路线 A 使用 3840×2160、60 fps 和 H.264 High@5.2，路线 B 使用原生 1920×1080、36 fps 和 H.264 High@4.2。两个档位均使用 `yuv420p` 并按时间线逐帧采样。`--workers=1` 使用一路渲染，浏览器每 360 帧重启一次以控制内存。

harness 须保留并跟踪同一个构建进程，直到退出并输出最终文件路径。日志中的「开始 s1.1-n」「已校验并保存」「续渲命中」是分段进度。合并后还会检查视频规格、黑场、连续同帧、响度及元数据。**只有命令退出码为 0 且日志打印了最终路径，才将该文件作为本次交付**，因为输出目录可能留有上次成片。

分段缓存在 `s1.1/out/.render-cache/<profile>/`。中断并确认原进程结束后，直接重跑同一路线的构建命令。脚本会按源码、时间线、渲染环境、帧数和校验和验证缓存，复用已完成的分段。只有明确需要重做该档位全部分段时，才在命令末尾附加 `--force`。

| 报错 | 处理 |
| --- | --- |
| 找不到 FFmpeg、ffprobe 或 Chromium | 回到第 1 步检查当前终端环境，校验和冒烟通过后再构建 |
| 配音缺条或编号重复 | 按日志列出的编号补齐或移出重复文件，然后用同一个构建命令重试 |
| 同一目录已有构建或配音回填任务 | 查看原任务的日志，等它退出后再重试 |
| 成片校验失败 | 记录第一条失败和对应的时间点，保留分段缓存。修复后重跑，并根据新日志确认成片路径 |

## 5. 核对成片并交付

用 `ffprobe` 检查构建日志给出的 `s1.1/out/` 文件。下面以路线 B 为例，走路线 A 时将文件名换成日志给出的 4K 纯配乐 MP4。

```sh
ffprobe -v error -show_entries stream=codec_name,profile,level,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_frames,duration,sample_rate,channels:format=duration -of json s1.1/out/teammate_s1.1_1080p_36fps_voice.mp4
```

- 两条路线均应为 H.264 High、`yuv420p` 和 44.1 kHz 立体声 AAC。路线 A 核对 3840×2160、`60/1`、`level=52`，路线 B 核对 1920×1080、`36/1`、`level=42`。
- 路线 A 使用 329.980 秒的默认时间线，输出按 60 fps 帧网格取整。路线 B 以本次构建打印的帧数和时长为准。两条路线的片尾 `S26` 时间线均保留 6.5 秒。
- 构建日志应有 `ffprobe PASS`、`blackdetect PASS`、`逐帧哈希 PASS`、`ebur128 PASS`。`freezedetect` 的低动量标记用逐帧哈希进一步复核。正片超过 3 秒的完全连续同帧会使构建失败。
- 播放抽查 `S01` 的片头标题、`S17` 的引线、`S21` 的三型字幕和 CT 换型、`S25` 到 `S26` 的留白和片尾。带配音版同时听查口播是否贴合画面。
- 交付时回报提交号、文件路径、是否有配音、实际分辨率、帧率、帧数、精确时长和检测结果。成片和配音通过团队文件渠道交付，`.env*` 留在本地忽略路径。

## 档位对照

切换档位时，在第 3、4 步同时替换 `--profile` 的值。第 5 步使用实际打印的文件路径，并按下表的尺寸、帧率和构建日志的帧数验收。

| 档位 | 用途 | 成片尺寸与帧率 | 构建最低可用磁盘 |
| --- | --- | --- | --- |
| `teammate_1080p36` | 本页的队友交付档 | 1920×1080，36 fps | 3 GiB |
| `master` | 4K 母带，命令省略档位时使用 | 3840×2160，60 fps | 10 GiB |
| `review` | 480p 审片 | 854×480，12 fps | 1 GiB |
| `review15` | 480p 审片 | 854×480，15 fps | 1 GiB |
