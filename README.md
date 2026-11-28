# 一根“香肠”的变质日记

`s1.1` 是六段水彩阑尾病理科普动画，画面使用 1920×1080 逻辑坐标。以下流程用于队友通过 DeepSeek harness 导出 **1080p、36 fps**。harness 负责执行仓库命令、跟踪进度和汇报结果，Chromium 逐帧绘制，FFmpeg 编码和合成。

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
- 输出盘至少留出 3 GiB 可用空间。构建期间终端需允许启动本地 Chromium、FFmpeg 和用于渲染的环回地址服务。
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
| 纯配乐版 | `s1.1/external_tts/` 中没有匹配 `S01`–`S25` 的 WAV 或 MP3，目录不存在也可以 | `teammate_s1.1_1080p_36fps.mp4` |
| 带配音版 | `s1.1/external_tts/` 中有 `S01`–`S25` 各一份 WAV 或 MP3 | `teammate_s1.1_1080p_36fps_voice.mp4` |

带配音时先用 `npm run export:tts` 生成 `s1.1/out/tts_cue_sheet.json` 和配音目录。按清单录制或领取音频，逐条命名，例如 `S01.wav`、`S02.mp3`。每个编号只保留一个文件，桥段及 `S26` 由时间线留空。即使只放入一条匹配音频，构建也会核查其余编号是否齐全。纯配乐交付时，若目录里已有配音文件，将它们移到团队约定的本地素材目录留存。

正式构建会自动读取配音时长，生成 `s1.1/out/master_timeline.json` 和 `s1.1/audio/voice_master.wav`，按录音实长对齐字幕和画面。音轨统一为 44.1 kHz 立体声，口播段配乐自动压低。这个档位的带配音版响度目标为 −16 LUFS，纯配乐版为 −24 LUFS。

## 3. 跑门禁和 1080p 冒烟

逐条执行，前一条退出码为 0 后再继续。科学门禁要求当前分支为 `main`。

```sh
npm test
node s1.1/scripts/verify_science_invariants.mjs
npm run smoke -- --profile=teammate_1080p36
```

科学门禁应输出 `SCIENCE INVARIANTS · 100% PASS`。冒烟会渲染 `S01`、`S03`、`S13`、`S21`，用实际的 1920×1080 画面检查绘制内容和字幕边界。正式成片由下一步生成。

## 4. 正式构建并跟踪到结束

```sh
npm run build:master -- --profile=teammate_1080p36 --workers=1
```

保留命令里的 npm 参数分隔符 `--` 和完整的 `--profile`。省略档位时仓库默认构建 4K 母带。上面的命令使用原生 1920×1080（`deviceScaleFactor=1`）、36 fps 恒定帧率、H.264 High@4.2、`yuv420p`，并从原时间线逐帧采样。`--workers=1` 使用一路渲染，浏览器每 360 帧重启一次以控制内存。

harness 须保留并跟踪同一个构建进程，直到退出并输出最终文件路径。日志中的「开始 s1.1-n」「已校验并保存」「续渲命中」是分段进度。合并后还会检查视频规格、黑场、连续同帧、响度及元数据。**只有命令退出码为 0 且日志打印了最终路径，才将该文件作为本次交付**，因为输出目录可能留有上次成片。

分段缓存在 `s1.1/out/.render-cache/teammate_1080p36/`。中断并确认原进程结束后，直接重跑上面的构建命令。脚本会按源码、时间线、渲染环境、帧数和校验和验证缓存，复用已完成的分段。只有明确需要重做该档位全部分段时，才在命令末尾附加 `--force`。

| 报错 | 处理 |
| --- | --- |
| 找不到 FFmpeg、ffprobe 或 Chromium | 回到第 1 步检查当前终端环境，校验和冒烟通过后再构建 |
| 配音缺条或编号重复 | 按日志列出的编号补齐或移出重复文件，然后用同一个构建命令重试 |
| 同一目录已有构建或配音回填任务 | 查看原任务的日志，等它退出后再重试 |
| 成片校验失败 | 记录第一条失败和对应的时间点，保留分段缓存。修复后重跑，并根据新日志确认成片路径 |

## 5. 核对成片并交付

用 `ffprobe` 检查构建日志给出的 `s1.1/out/` 文件。下面以纯配乐版为例，带配音版使用第 2 步表中带 `_voice` 的文件名。

```sh
ffprobe -v error -show_entries stream=codec_name,profile,level,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_frames,duration,sample_rate,channels:format=duration -of json s1.1/out/teammate_s1.1_1080p_36fps.mp4
```

- 视频流应为 `h264`、`High`、`level=42`、1920×1080、`yuv420p`，`r_frame_rate` 与 `avg_frame_rate` 均为 `36/1`。音频流应为 `aac`、44100 Hz、2 声道。
- 纯配乐版应为 11,880 帧、330.000 秒。原始默认时间线为 329.980 秒，输出按 36 fps 帧网格取整。带配音版以本次构建打印的帧数与时长为准，片尾 `S26` 保留 6.5 秒。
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
