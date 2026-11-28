# 一根“香肠”的变质日记 — 纯代码医学动画与电影级配乐合成指南

本项目是一套 **100% 纯代码驱动、零外部静态图片素材** 的急性阑尾炎病理科普动画生产管线（暖宣纸钢笔淡彩速写风，支持 2024–2026 权威医学教材与指南核验）。项目集成了**流式多档位视频渲染**、**真实原声采样五轨纪录片配乐与水彩拟音合成**，以及**AI 统一音色旁白精准对齐混音**，可直接产出 **4K @ 60FPS 参赛母带**、**1080P @ 36FPS 有声成片** 与 **480P 快速审片版**。

> **给 AI 编程助手（Codex / Claude Code）的执行准则**
> 1. 执行前必须先完成 **【第二章：分支校准与环境初始化】**，核实处于 `origin/main` 最新提交且通过科学门禁；
> 2. 严格按用户指定的 **【路线 B（配音 + 1080P@36FPS）】** 或 **【路线 A（4K@60FPS 母带）】** 顺序推进；
> 3. **硬性红线**：严禁修改已终审的医学台词、病理图谱引擎与默认 `master` 档位；严禁跳过 `verify_science_invariants.mjs`；严禁使用裸正弦/方波降级替代 FluidSynth 采样配乐；严禁单独只跑 `assemble_final.mjs` 绕过分段重渲；严禁将 API Key 写入 Git 追踪文件或擅自 `git push`。

---

## 一、 核心技术栈与所需工具清单

整套产线分为**视频渲染**、**代码配乐与拟音**、**旁白与终混封装**三大子系统，全部依赖均可通过脚本自动部署或标准包管理器安装：

| 子系统 | 所需工具 / 依赖库 | 核心作用 | 安装与管理方式 |
|---|---|---|---|
| **基础运行时** | **Node.js (`>= 18`)**、**Git** | 脚本编排、时间轴计算、构建管线 | 手动安装系统环境 |
| **视频渲染引擎** | **Playwright + Chromium** | 无头浏览器高精度逐帧渲染（支持 `DPR=2` 原生 4K） | `npm ci` + `npx playwright install chromium` |
| **手绘与医学视觉** | **`p5.brush`**、**`perfect-freehand`**、**`flubber`** | 宣纸水彩解剖、方案 D 钢笔淡彩人物、H&E 病理切片、增强 CT 与平滑形变转场 | 已锁入根目录 `package.json` |
| **乐理与五轨编曲** | **`tonal`**、**`@tonejs/midi`** | 六幕 F 大调 / D 小调和声编排、钢琴延音踏板 (`CC64`)、弦乐呼吸 (`CC11`) 与人性化触键 | 已锁入根目录 `package.json` |
| **真实原声采样** | **FluidSynth** + **开源 SoundFont (`.sf2`)** | 将五轨 MIDI 无损渲染为真实木质钢琴、大提琴、暖弦乐、马林巴与拨弦干声（`MuseScore_General.sf2` / `GeneralUser_GS.sf2`） | 运行 `ensure_audio_assets.mjs` 自动拉取并校验至 `.cache/`（不入库） |
| **录音室母带与拟音** | **Python 3** + **`pedalboard`** + **`numpy`** + **`scipy`** + **`soundfile`** | 分轨 EQ / 弱音钢琴 (Felt Piano) 塑形 / 统一室内混响 / 宣纸水彩拟音合成（无 Python 时自动降级至等效 FFmpeg 滤镜链） | `ensure_audio_assets.mjs` 自动检测或本地 `.venv` 安装 |
| **流式编码与混音** | **FFmpeg (`libx264`)** | `image2pipe` 零散帧视频直出、人声侧链闪避 (`sidechaincompress`)、广播响度 (`loudnorm` / `ebur128`)、盲审元数据清零 | 手动安装并加入系统 `PATH` |
| **AI 旁白（路线 B）** | **MiMo-V2.5-TTS-VoiceDesign API** | 统一音色短句切分配音 + 真实语音时长回填时间轴 | API Key 仅存本机 `.env.local` |

---

## 二、 仓库拉取、分支校准与环境初始化（必做）

### 1. 磁盘与硬件建议
- **磁盘空间**：4K 渲染建议预留 `>= 6 GB`，1080P 渲染建议预留 `>= 4 GB`（含 SoundFont 与音频缓存，视频全程管道流式编码，**不会生成散帧 PNG 爆盘**）。
- **内存并发**：渲染脚本会自动检测系统内存（`<= 20 GB` 自动单进程安全渲染，大内存可安全并发），并按固定帧间隔自动重启 Chromium 释放内存。

### 2. 强制拉取最新 `main` 分支（防误拉历史分支）
```bash
# 首次克隆（务必指定 -b main）
git clone -b main https://github.com/2705911421/appendix-pathology-video.git
cd appendix-pathology-video

# 若本地已有仓库，强制同步至最新 origin/main
git fetch origin
git checkout -B main origin/main
git rev-parse --short HEAD
```

### 3. 安装基础依赖与运行科学门禁
```bash
# 检查基础工具
node -v
ffmpeg -version

# 安装 Node 依赖与无头浏览器
npm ci
npx playwright install chromium

# 运行医学学术、盲审合规与文献硬门禁（必须 100% PASS）
node s1.1/scripts/verify_science_invariants.mjs
```

### 4. 初始化专业音频工具链（自动下载校验 SoundFont）
```bash
node s1.1/scripts/ensure_audio_assets.mjs
```
该脚本会自动完成：
1. 检查或安装 `FluidSynth`（Windows 优先 `winget` 或拉取便携版至 `s1.1/audio/.cache/bin/`，macOS 走 `brew`）；
2. 自动下载开源原声 SoundFont（`.sf2`）至 `s1.1/audio/.cache/soundfonts/`，并校验文件体积与 `RIFF....sfbk` 文件头完整性；
3. 检查并准备 Python `pedalboard / numpy / scipy / soundfile` 录音室母带环境。

---

## 三、 渲染档位与时间轴机制说明

本项目在 `s1.1/shared/renderProfile.js` 中采用**原生时间轴节拍缩放**（`tempoScale: 1.15`、`bridgeScale: 0.80`，严禁后期 FFmpeg 抽帧倍速），无旁白版原生总时长约 **05:25 – 05:30**；接入外部配音后自动按真实 `.wav` 时长 1:1 锁定时间轴。

| 档位 (`--profile`) | 输出分辨率 | DPR | 帧率 | 视频编码规范 | 用途 |
|---|---|---|---|---|---|
| **`master`**（默认） | `3840 × 2160` (4K) | `2` | `60 fps` | H.264 High@**L5.2**, `yuv420p` | 路线 A：最终参赛母带 |
| **`teammate_1080p36`** | `1920 × 1080` (1080P) | `1` | `36 fps` | H.264 High@**L4.2**, `yuv420p` | 路线 B：快速有声交付 / 配音审核 |
| **`review`** | `854 × 480` (480P) | `1` | `12 / 15 fps` | H.264 High, `yuv420p` | 快速拉片审稿与音乐听审 |

---

## 四、 代码音乐与宣纸拟音合成原理（动态对齐时间轴）

本片的配乐与音效**全部由代码根据 `s1.1/out/master_timeline.json` 动态生成**，无论无旁白版还是挂入新配音改变了每句时长，6 幕情绪转折与拟音触发点都会自动对齐到 `0.01s`。

### 1. 一键合成或刷新原声双轨（BGM + SFX）
```bash
# 第 1 步：读取 master_timeline.json，用 tonal + @tonejs/midi 生成 5 轨表情化 MIDI
node s1.1/scripts/compose_story_midi.mjs

# 第 2 步：FluidSynth 无损干声渲染 (-R 0 -C 0) → master_audio.py 分轨母带塑形与拟音合成
node s1.1/scripts/render_story_audio.mjs
```
> 正常执行 `build_master_all.mjs` 或 `assemble_final.mjs` 时，若检测到缺失或时间轴更新，会自动按序调用上述音频脚本。

### 2. 五轨分轨结构与录音室母带处理
- **`stem_piano`（Felt Piano 主脊柱）**：贯穿全片不断线，通过精确 `CC64` 踩踏、高切柔化与暖木混响呈现清爽木质触感；开篇 `S01` 亮相 F 大调主题，片尾 `S25` 完整回归首尾呼应；
- **`stem_cello` + `stem_strings`（室内乐大提琴与暖弦乐）**：带 `CC11` 真实弓法呼吸曲线，在第四幕（`S15–S18` 坏疽穿孔危机）由浅入深推高肃穆张力，并于 `2.2–3.6 kHz` 预留人声避让槽；
- **`stem_plucks`（马林巴 / 拨弦 / 竖琴）**：为微观炎症与临床诊断注入清雅克制的秩序感；
- **`stem_pulse`（低频生理脉动）**：严格低通于 `115 Hz` 以下，克制烘托疼痛迁移、急诊高热与动静脉受阻；
- **`sfx_master.wav`（宣纸水彩拟音）**：极轻柔的刷纸轻拂、木质钟摆轻嗒、微距潜入泛音与临床木琴提示音，与 BGM 共用同一室内混响空间，绝不喧宾夺主。

---

## 五、 路线 B：配音合成 + 动态配乐 + 1080P @ 36FPS 完整有声流程

> **执行顺序铁律**：必须严格按 **生成旁白 → 回填真实时长 → 按新时间轴重算配乐音效 → 全量渲染 1080P@36FPS → 三轨闪避混音封装** 依次执行，确保音画 0.00 秒精准同步。

### 1. 配置本机 `.env.local`（严禁提交至 Git）
在仓库根目录新建 `.env.local`（已被 `.gitignore` 忽略），填入负责人提供的 API Key：
```env
MIMO_BASE_URL=https://api.xiaomimimo.com/v1
MIMO_API_KEY=<在此填入你的_MIMO_API_KEY>
MIMO_MODEL=MiMo-V2.5-TTS-VoiceDesign
```

### 2. 导出最新口播表并合成统一音色旁白
```bash
node s1.1/scripts/export_tts_sheet.mjs
```
运行 `s1.1/scripts/generate_mimo_tts.mjs` 生成 `s1.1/external_tts/S01.wav` ~ `S25.wav`，严格遵循以下声学规则：
1. **全局锁死单一音色**：全片 25 条一字不改复用同一 `VOICE_DESIGN_PROMPT`（自然温暖清澈的科普讲述者、带轻微呼吸感、无播音腔无混响）、固定 `speed: 1.08` 与固定 `voice_id`/`seed`（若接口支持）；
2. **短句切分防人机感**：按 `。！？；——：` 拆句，超过 `26` 汉字则在最接近中点的逗号 `，` 处拆成 `8 ~ 26` 字短语，请求间隔 `350ms`，遇 429/5xx 指数退避重试 3 次，片段缓存至 `s1.1/external_tts/_chunks/`；
3. **自然气口拼接与一致化**：短语统一转 `44100Hz` WAV，`silenceremove` 裁去首尾多余死静音（留 `30ms` 起止 + `12ms` 淡入淡出），句内插入自然停顿（逗号 `0.11s`、破折号/分号 `0.18s`、句号 `0.22s`），统一 `highpass=f=80` 并单条归一化至 `-16 LUFS`。

### 3. 回填语音时长并重算同步配乐与音效
```bash
# 回填 S01~S25 真实时长，生成 voice_master.wav 与最新 master_timeline.json
node s1.1/scripts/sync_tts_durations.mjs

# 严格按真实配音时间轴重新编曲并渲染 bgm_master.wav 与 sfx_master.wav
node s1.1/scripts/compose_story_midi.mjs
node s1.1/scripts/render_story_audio.mjs
```

### 4. 全量流式渲染 1080P @ 36FPS 并三轨混音封装
```bash
node s1.1/scripts/build_master_all.mjs --profile=teammate_1080p36 --force
```
- **三轨闪避混音规范**：人声（`0 dB`）通过 `sidechaincompress=threshold=0.035:ratio=6:attack=15:release=340` 自动柔和闪避 BGM，无旁白呼吸桥段（`B01~B08`）BGM 自动温柔回升，SFX 压低至 `-12 ~ -14 dB`；总线响度归一化 `loudnorm=I=-15:TP=-1.5:LRA=11`（`44100Hz` 立体声，`AAC 192kbps`）；
- **盲审清零封装**：强制携带 `-movflags +faststart -map_metadata -1 -fflags +bitexact -shortest`，并自动在片尾 `S26` 第 3 条音频说明中标明含语音合成与程序化配乐；
- **交付给路线 A 队友**：审听通过后，将本机生成的 `s1.1/external_tts/` 与 `s1.1/audio/bgm_master.wav`、`sfx_master.wav` 打包共享给 4K 渲染队友，即可保证两版音画 100% 统一。

---

## 六、 路线 A：4K @ 60FPS 终极参赛母带合成

### 方式 1：挂载路线 B 终审通过的配音与音轨（推荐，最终参赛版）
1. 将路线 B 共享的 `s1.1/external_tts/`（`S01.wav ~ S25.wav`）与 `s1.1/audio/`（`bgm_master.wav`、`sfx_master.wav`）放入对应目录；
2. 同步时间轴并启动 4K @ 60FPS 流式渲染：
```bash
node s1.1/scripts/sync_tts_durations.mjs
npm run build:master
```

### 方式 2：导出纯纪录片配乐版 4K @ 60FPS 母带（无旁白）
```bash
# 确保已执行 node s1.1/scripts/ensure_audio_assets.mjs
npm run build:master
```
> - **断点续渲**：中途意外中断后，直接重跑 `npm run build:master` 会自动跳过已通过校验的分段。
> - **强制全量重渲**：如需忽略所有旧分段从头干净重渲，执行 `node s1.1/scripts/build_master_all.mjs --force`。
> - **快速 480P 审片版**：`node s1.1/scripts/build_master_all.mjs --profile=review --workers=2 --force`。

---

## 七、 交付前终检门禁（FFmpeg / FFprobe 必检项）

每次导出最终成片后，必须核验全部 5 项硬指标：
1. **规格精准**：
   - 4K 版严格 `3840×2160`、`60 fps`、H.264 High@**L5.2**、`yuv420p`；
   - 1080P 版严格 `1920×1080`、`36 fps`、H.264 High@**L4.2**、`yuv420p`；
2. **盲审清零**：`ffprobe` 检查 `format.tags` 与 `stream.tags` 中 **0 敏感元数据**（无用户名、无本机路径、无编辑软件泄露）；
3. **无黑帧与卡死**：`blackdetect` 确认 **0 黑帧**；`freezedetect`（`d=3.5`）确认除片尾 `S26` 静态说明外 **0 卡死**；
4. **声学广播级达标**：`ebur128` 综合响度约 **`-15 LUFS`**（`-16 ~ -14 LUFS`）、True Peak **`<= -1.0 dBTP`**（0 削波）、音视频时长差 **`< 0.15s`**、片尾最后 `0.3s` RMS `< -60 dB`；
5. **仓库洁净**：运行 `git status` 确认 `.env.local`、`s1.1/audio/.cache/`、`.sf2`、`.mid`、`.wav`、`.mp3`、`.mp4` 均未被 Git 追踪。

---

## 八、 核心目录速查与常见避坑

```text
s1.1/
├── s1.1-1 ~ s1.1-6/          # 6 大剧情板块独立渲染入口与 out/cues_s1.1-n.json
├── shared/                   # 共享引擎（方案D人物、水彩解剖、H&E切片、增强CT、renderProfile、参考文献）
├── scripts/
│   ├── verify_science_invariants.mjs  # 医学学术、盲审与文献年份硬门禁
│   ├── ensure_audio_assets.mjs        # 自动部署 FluidSynth + 校验开源 SoundFont + Python 母带环境
│   ├── compose_story_midi.mjs         # 五轨表情化电影编曲 (tonal + @tonejs/midi)
│   ├── master_audio.py                # 录音室分轨母带塑形与宣纸水彩拟音 (pedalboard + scipy)
│   ├── render_story_audio.mjs         # 串联干声渲染与双母带输出 (bgm_master.wav / sfx_master.wav)
│   ├── export_tts_sheet.mjs           # 导出 25 条配音表（含专业符号口播转写）
│   ├── sync_tts_durations.mjs         # 回填真实配音时长并锁定 master_timeline.json
│   ├── build_master_all.mjs           # 多档位流式渲染总控（支持断点续渲与 --force）
│   └── assemble_final.mjs             # 拼接分段、三轨闪避混音与盲审封装
├── audio/                    # 运行时生成，已 .gitignore（含 .cache/、stems/、*_master.wav）
├── external_tts/             # 外部配音目录，已 .gitignore（存放 S01.wav ~ S25.wav）
└── out/                      # 输出成片与时间轴目录，音视频已 .gitignore
```

- **常见坑 1（渲染出旧版画面）**：务必先用 `git rev-parse --short HEAD` 核对当前提交与 `origin/main` 最新哈希一致，并删除旧的 `s1.1/s1.1-*/out/*.mp4` 后带 `--force` 重渲。
- **常见坑 2（只跑 `assemble_final.mjs`）**：该脚本只做音画混音拼合，不会重新渲染源码改动；更新任何视觉代码后必须跑 `build_master_all.mjs` 或 `npm run build:master`。
- **常见坑 3（误传大文件或 Key）**：绝不要用 `git add -f` 强行追踪 `.sf2`、`.wav`、`.mp4` 或 `.env.local`。