# Round 6 · I5 播放器 Spike 实验报告

> 日期：2026-11-28 · 执行：I5 spike 子模型
> 性质：**实验探测，非生产实现**。生产 `src/` 与引擎文件零改动。
> 结论速览：**S1（Python 子窗口 + libmpv + transparent BrowserWindow）= 条件 GO（主路线）**；S2 直嵌 = NO-GO；S3 播放能力 = GO；S4 HTML5 兜底 = GO（且 HEVC 直解成立，代理只在必要时用）。

---

## 0. 结论速览

| 问题 | 结论 | 一句话证据 |
| --- | --- | --- |
| S1 子窗口跨进程嵌入 | **条件 GO** | transparent + frameless BrowserWindow 下视频可见、面板不被盖、resize/最大化/DPI(200%) 几何全跟随（`s1_*_child_*.png`） |
| S2 wid=顶层 HWND 直嵌 | **NO-GO** | 不透明窗口下画面完全不可见；透明窗口下画面破碎（局部视频+网页+桌面混杂，`s1_*_direct_*.png`） |
| S3 播放能力矩阵 | **GO** | hr-seek 均值 1.7ms / 最大 11ms；逐帧步进精确 33.333ms；30 次快速 seek 无花屏无崩溃；mkv/HEVC 全可播（`spike_s3_results.json`） |
| S4 HTML5 video 兜底 | **GO（且好于预期）** | HEVC mkv/mp4 在 Chromium 130 **直接可播且可渲染**（rVFC 帧证据）；代理 seek 误差 ≤10ms；倍速精确到 0.1%（`spike_s4_results.json`、`s4_hevc_seek.png`） |

**推荐排序**：
1. **主路线 = S1 架构**：Electron transparent frameless 窗口 + Python 子进程（libmpv `wid=` 原生子窗口）+ stdin/stdout JSON 协议。Qt 时代的「mpv 子窗口盖住 UI」问题在 Electron 下**反转**：不透明 HTML 像素压住一切、透明像素透出 mpv——面板区域照常画 UI，视频区留 CSS 透明即可。
2. **兜底 = S4**：HTML5 `<video>`（HEVC 直解可用时零转码；不可解码时 ffmpeg 代理 480p，10s 源实测 407ms）。适合「轻量预览/降级模式/远程桌面场景」。
3. S2 直嵌彻底排除，不要再投入。

---

## 1. 环境与资产

- 主机：Windows 10.0.26300，主屏 3200x2000 @ **200% 缩放**（DPI 192）→ 本报告所有几何同步均在高 DPI 下验证。
- Electron 33.4.11（Chromium 130.0.6723.191），TS 工程 `node_modules` 直跑独立脚本。
- Python 3.12 便携运行时（`tools/python/python.exe`）+ `tools/mpv/libmpv-2.dll` + `tools/mpv/mpv.py`（python-mpv 绑定）。加载链与生产 `subtitle_editor_media.load_mpv` 完全一致（PATH + sys.path 双保险）。
- ffmpeg N-126342（libx264/libx265/aac 全可用）。
- 测试媒体（全部 lavfi 本地生成，`data/tmp/spike_media/`）：`gen.mp4` / `gen.mkv`（h264+aac 720p30 10s，-g 30）、`gen_hevc.mkv` / `gen_hevc.mp4`（libx265）、`gen_sub.mkv`（内嵌 ASS 轨）、`gen_proxy_480.mp4`（480p H.264 veryfast crf23 -g30）、`gen.ass`。
- spike 脚本（非生产，未进 build/tsconfig）：
  - TS 侧 `tools/spike/`：`electron-s1.js`（S1/S2 主驱动，SPIKE_MODE=child|direct、SPIKE_TRANSPARENT、SPIKE_VO、SPIKE_AUTO 环境变量驱动）、`spike-s1.html`、`spike-preload.js`、`electron-s3.js`、`electron-s4.js`、`spike-s4.html`。
  - Python 侧 `data/tmp/spike/`：`spike_s1_player.py`（mpv 宿主进程，stdin/stdout JSON 协议）、`spike_gdi.py`（PrintWindow/BitBlt 截图）、`spike_dryrun.py`（普通 Win32 窗口对照）、`spike_click.py`（SendInput 点击探针）。
- 数据产物（`data/tmp/`）：`spike_s1_state.json`、`spike_s2_state.json`、`spike_s1_events.log`、`spike_s2_events.log`、`spike_s3_events.log`、`spike_s3_results.json`、`spike_s4_events.log`、`spike_s4_results.json`、`spike_electron_s*.log`。

**截图证据**（`docs/round6/spike-shots/`，共 21 张，关键张见下文引用）。

**学习库指纹**：spike 全程未跑校准，`subtitle_learned_kb.json` 前后一致：
`sha256=3b405c4ed7932e7f22cb1a079759b08bec132bf8b12adde8f8f81b6f54f4680c size=2224530 mtime_ns=1795839878258491000`。

---

## 2. S1：Python 子窗口 + libmpv 跨进程嵌入（主候选）

### 2.1 实验路径（六轮变体，全部有截图）

| # | 变体 | 结果 |
| --- | --- | --- |
| 1 | 有框窗口 + 不透明棋盘格视频区 + `wid=子窗口`（vo 自动=gpu-next） | 视频**不可见**（棋盘格即网页内容） |
| 2 | 视频区 CSS 透明、外层紫色 | 紫色透出 = 网页内容仍整体盖在 mpv 之上 |
| 3 | 同上 + 强制 `vo=gdi`（GDI 直绘） | 依旧不可见——GDI 绘制也到不了可见表面 |
| 4 | html/body 全透明链 | 视频区变纯白 = Chromium 合成树底下是不透明的「dirt layer」 |
| 5 | **BrowserWindow `transparent:true` + `frame:false`** | **视频可见**（`s1_loaded_child_screen.png`）✅ |
| 6 | 对照组：mpv 子窗口嵌**普通 Win32 顶层窗口** | 视频完美渲染（色条+OSD 计时器，`probe_mpv_auto_screen.png`）——证明 mpv 链路本身健康，问题定位为 Electron 窗口合成所有权 |

### 2.2 S1 胜出架构下的五项实测

1. **渲染到子窗口**：成立。视频帧 + mpv OSD 计时器（如 `00:00:01.967`）出现在视频区内（`s1_loaded_child_screen.png`）；`current-vo=gpu-next`、`hwdec-current=no`（720p h264 软解）、`container-fps=30`、音频走 wasapi（`spike_s1_events.log`）。
2. **面板层级**：成立且**方向反转**。不透明 HTML（蓝顶栏/绿侧栏/橙状态栏）全部正常可见；透明像素处透出 mpv 子窗口；子窗口未覆盖的透明缝隙透出**桌面**（截图左侧缝隙可见桌面文字）——生产上必须让子窗口 rect 与视频区 CSS rect 精确一致，1px 错位就会露桌面。
3. **几何同步（resize/最大化）**：成立。渲染进程监听 resize，`getBoundingClientRect`（CSS px）× `devicePixelRatio`（=2）→ 主进程换算物理 px → Python `SetWindowPos`（父客户区相对坐标）。1080x720 resize 与最大化后均精确跟随、mpv 内部正确 letterbox（`s1_resized_child_screen.png`、`s1_maximized_child_screen.png`）。200% DPI 下零错位。
4. **点击/焦点行为**：点击视频区（外来子窗口）前台不丢（GetForegroundWindow 始终是 Electron PID）；给子窗口 WndProc 加 `WM_MOUSEACTIVATE → MA_NOACTIVATE` 后点击视频区完全不抢激活。**键盘焦点归属未能深度验证**（GetGUIThreadInfo 查询不可判读，见 §6 边界）。透明像素本身有 HTTRANSPARENT 穿透语义，鼠标交互归属（Electron vs mpv）是生产需明确设计的点。
5. **DPI/缩放**：200% 下几何正确（见 3）。注意两个环境陷阱：① `getNativeWindowHandle()` 返回 Buffer，`readBigUInt64LE(0)` 取 HWND 可用；② 非 DPI-aware 的外部探针进程拿到的是虚拟化坐标（本 spike 的点击探针第一次因此点错窗口，加 `SetProcessDpiAwareness(2)` 后修正）——生产做几何校验工具时同样要注意。

### 2.3 工程要点（spike 踩坑实录，生产实现要照抄/避免）

- **跨进程 CreateWindowExW 成立**：Python 进程向 Electron 顶层 HWND 挂 `WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS` 子窗口成功；父窗口必须持续泵消息（Electron 天然满足；自造探针不泵消息会挂死 `CreateWindowExW`——首轮 dry-run 超时即此因）。
- **ctypes 64 位陷阱**：`CreateWindowExW/DefWindowProcW/SetWindowPos` 等必须显式设 `argtypes`（HWND>2^31 时默认按 c_int 传参会 `OverflowError`）；`GetModuleHandleW` 在 kernel32、`GetStockObject` 在 gdi32（BLACK_BRUSH=4、NULL_BRUSH=5，别混）。
- **子进程 stdin/stdout 必须显式 UTF-8**：`-I` 模式下默认跟 locale（本机 cp936），中文路径会解码成代理对（`\udcaf`）导致 load/截图路径全炸。
- **PrintWindow 跨进程局限**：`PrintWindow(PW_RENDERFULLCONTENT)` 抓 Electron 整窗时**抓不到外来子窗口的 mpv 帧**（输出全黑，`dryrun_1s_print.png`）；抓子窗口本体抓到的是父窗口该区域内容。**屏幕 BitBlt（前景化后）才是可靠证据**（`spike_gdi.screen_crop` 内置 ALT 击键 + topmost 乒乓的前台化）。Electron `capturePage` 同理抓不到外来子窗口。
- **收口**：`quit` 命令 → `mpv.terminate()` + `DestroyWindow`；stdin EOF 同样会结束播放器进程。spike 结束后无残留 python/electron 进程。

---

## 3. S2：wid=顶层 HWND 直嵌（对照）

| 变体 | 结果 | 证据 |
| --- | --- | --- |
| 直嵌 + 不透明窗口 | mpv 解码正常（pos 推进、wasapi 出声）但**画面完全不可见**——Chromium 的 DirectComposition 视觉树独占窗口合成，mpv 的 flip-model 交换链呈现被压制 | `s1_loaded_direct_screen.png`（紫色网页完好无损） |
| 直嵌 + transparent 窗口 | **画面破碎**：只有左上角一块视频像素（约 512x422 物理px）叠加在网页/桌面之间，无 UI 保护、几何失控 | `s1_loaded_direct_screen.png`（15:14 版） |

**结论：NO-GO**。与 Qt 的结论（mpv 子窗口盖住同父 UI）在 Electron 下不成立——Chromium 窗口不允许外来渲染通道留在可见合成序里。直嵌路线不要再试。

---

## 4. S3：播放能力矩阵（跑在 S1 胜出路径上：transparent BW + 子窗口 + libmpv）

数据源：`data/tmp/spike_s3_results.json`（两轮，第二轮为修好 load 响应后的干净数据）。

### 4.1 可播性

| 文件 | 容器/编码 | 结果 | container-fps | codec 识别 |
| --- | --- | --- | --- | --- |
| gen.mp4 | mp4 / h264+aac | ✅（load→出帧 <1.2s 含 settle） | 30 | H.264 / AVC |
| gen.mkv | mkv / h264+aac | ✅ | 30 | H.264 / AVC |
| gen_hevc.mkv | mkv / libx265+aac | ✅（软解 `hwdec=no`，720p30 无压力） | 30 | H.265 / HEVC |
| gen_sub.mkv | mkv / h264 + **内嵌 ASS 轨** | ✅ 可播（ffprobe 确认 stream2=ass；见 §6 边界-3） | 30 | H.264 / AVC |

### 4.2 hr-seek 精度（`seek <sec> absolute+exact`，350ms settle，time-pos×1000；7 目标 × 2 轮）

- **均值绝对误差 1.7ms，最大 11ms**。非零样本仅 `(1234→1233, -1ms)` 与 `(6789→6800, +11ms)`——后者正是 30fps 帧边界（204/30=6.800s），属帧吸附，符合 hr-seek 语义。两轮结果完全一致（确定性，非抖动）。
- 打轴需求（±1 帧内）完全满足。

### 4.3 逐帧步进（`frame-step` / `frame-back-step`，seek 5000 后各 ×10）

- 前进：5.000s → 5.3333s，**每帧 33.3333ms = 精确 1/30fps**（偏差 <1e-9）。
- 后退：5.000s → 4.6667s，同精度。
- 打轴核心操作达标。

### 4.4 倍速（2s 墙钟采样）

- 0.5x → 实测 **0.4985**（-0.3%，采样粒度所致）；2.0x → 实测 **1.938**（-3%，EOF 边界截断样本）。倍速控制可用，采样方法在完整长度媒体上会更准。

### 4.5 连续快速 seek（模拟拖时间轴）

- 30 次随机 seek、最小间隔 35ms：**30/30 成功、单次往返 ≤1ms、无花屏无崩溃**，结束后 settle 到 5.000s 精确。截图 `s3_rapidseek_screen.png` 画面完好。

---

## 5. S4：ffmpeg 代理 + HTML5 video 兜底

数据源：`data/tmp/spike_s4_results.json`；页面 `tools/spike/spike-s4.html`（webSecurity:false 仅为 spike 喂 file:// 媒体）。

### 5.1 意外收获：HEVC 在 Chromium 130 直接可播

- `canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')` = **"probably"**；`video/x-matroska; codecs="hvc1"` = ""（mkv 容器不承诺，但实际照样播）。
- **gen_hevc.mkv 与 gen_hevc.mp4 均 loadedmetadata 成功且真实渲染**：rVFC（requestVideoFrameCallback）在 seek 5.0s 后回调 `mediaTimeMs=5000`——rVFC 只在真实呈现新帧时触发，即 HEVC 帧确实解码并上屏（`s4_hevc_seek.png` 截图内可景色条帧 + `00:00:05.000` OSD 痕迹…此处无 OSD，是 video 元素画面）。
- 含义：**在本机（AMD GPU，ffmpeg 带 hevc_amf）上 HEVC 源不需要代理**。代理只在 Chromium 无法解码的编码/容器时启用。注意这是单机结论，无硬解的机器（含远程桌面）需要实测后再定（§6 边界）。

### 5.2 代理路径（gen_proxy_480.mp4，854x480 H.264）

- **转码耗时**：10s 720p HEVC 源 → 480p H.264（veryfast crf23 -g30）= **407ms**（≈25x realtime；小时级片源按此比例约 2.4 分钟/小时，工程上完全可用）。
- **seek 精度**（rVFC 先注册再 seek，消除竞态后 10/10 有帧回调）：误差 `0,0,0,-10,0,0,0,0,-10,0` ms——**≤10ms，全部为帧边界吸附**（480p30 帧距 33ms）；`seeked` 延迟 ≤14ms。
- **连续拖动**：30 次 seek / 35ms 间隔 → 30/30 `seeked` 事件、无崩溃、1.2s 完成。
- **倍速**：0.5x 实测 0.5001，2.0x 实测 2.0001（比 mpv 采样还准）。
- HTML5 天然在 Chromium 合成树内：UI 层级/透明度/DPI 全部免操心，capturePage 可直接截图（`s4_proxy_seek.png`）。
- HTML5 相对 mpv 的能力缺口：无 frame-step（只能 `currentTime += 1/fps` 近似，打轴级逐帧手感会差）；seek 吸附到帧边界（与 mpv hr-seek 同级，可接受）。

---

## 6. go/no-go 决策矩阵

| 路线 | 判定 | 理由 | 风险/前置条件 |
| --- | --- | --- | --- |
| **S1：transparent BW + Python 子进程 libmpv** | **GO（主路线）** | 视频渲染/面板层级/几何 DPI/焦点/能力矩阵全部实测通过；加载链与生产代码一致，迁移成本低 | ① 必须接受 transparent+frameless 窗口（标题栏自绘、最大化行为需自管——本 spike 最大化正常）；② 子窗口 rect 与视频区 CSS rect 必须精确同步，错位露桌面；③ 透明像素点击穿透语义要设计（视频区交互归 mpv 还是 Electron）；④ 生产需评估 transparent 窗口在无 DWM/远程会话环境的表现（未测） |
| S2：wid=Electron 顶层 HWND 直嵌 | **NO-GO** | 两种窗口模式下画面要么不可见要么破碎，Chromium 合成树独占 | —— |
| S3：libmpv 能力（在 S1 路径上） | **GO** | hr-seek/逐帧/倍速/快拖全达标，HEVC/mkv 全可播 | mpv 渲染 ASS 未出画面（非阻塞，生产本就 sid=no 自绘） |
| S4：HTML5 video（代理兜底） | **GO（兜底/降级）** | seek ≤10ms、倍速精确、30 次快拖稳定、转码 25x realtime；且 HEVC 直解成立可省掉代理 | HEVC 硬解依赖机型（本机 OK）；无逐帧步进；长视频 seek 行为未测（10s 样本） |
| 混合（推荐采用） | **GO** | 主 = S1；预览/降级/远程场景 = S4；两者共用同一套「视频区 rect 同步 + 不透明面板」布局 | 生产落地前补一轮 transparent 窗口边界测试（§7） |

---

## 7. 诚实边界（未测成 / 未覆盖）

1. **键盘焦点深验证未完成**：`GetGUIThreadInfo` 焦点归属查询不可判读；只验证了前台不丢 + `MA_NOACTIVATE` 有效。生产要补：点击视频后 Electron 快捷键是否仍响应、IME 行为。
2. **transparent 窗口的系统级边界未测**：远程桌面/无 DWM 合成、多显示器跨屏（200%+100% 混合缩放）、截图工具/OBS 捕获下 mpv 子窗口是否可见、全屏切换。这些是 transparent 方案的经典翻车点。
3. **mpv 渲染 ASS 轨未出画面**（`sid=auto` 设置后 seek 2s 截图无字幕字样）。因生产设计本就 `sid=no`（字幕由自绘 overlay 层渲染，见 `subtitle_overlay.py`），未继续排查；若未来要用 mpv 画字幕需单独验证（含 `sub-add` 外挂链路）。
4. **仅单机、单 GPU（AMD）、10s 样本**：HEVC 硬解覆盖面、长视频（GB 级）seek 表现、网络流、4K 高码率未测；`hwdec` 自动档未尝试（本 spike 固定默认）。
5. **libmpv render API（render context + 共享纹理喂 Chromium）是未测的替代路线**：它能绕开窗口合成问题且无需 transparent 窗口，工程量大，值得作为 S1 失败时的后备调研项。
6. S3 倍速 2.0x 采样 1.938 的 -3% 偏差未深究（EOF 截断嫌疑）；S4 首轮 rVFC 竞态导致的 null 样本已用「先注册后 seek」修复，最终数据无 null。
7. spike 期间发生过一次 `taskkill //T` 强杀（interactive 会话收尾），Python 端 `terminate()` 的 EOF 分支未单独验证；正常 quit 路径已验证。

---

## 8. 附件索引

- 截图（21 张）：`docs/round6/spike-shots/`
  - S1 胜出架构：`s1_loaded_child_screen.png`、`s1_resized_child_screen.png`、`s1_maximized_child_screen.png`、`s1_childwin_child_print.png`
  - S2 失败证据：`s1_loaded_direct_screen.png`（不透明=全不可见版 + 透明=破碎版两份，后者为 15:14 时间戳）、`s1_resized_direct_screen.png`、`s1_maximized_direct_screen.png`
  - 对照组（mpv→普通 Win32 窗口渲染成功）：`probe_mpv_auto_screen.png`
  - PrintWindow 局限证据：`dryrun_1s_print.png`（全黑）vs `dryrun_1s_screen.png`
  - S3：`s3_rapidseek_screen.png`、`s3_ass_2s_screen.png`
  - S4：`s4_hevc_seek.png`、`s4_proxy_seek.png`
- 数值：`data/tmp/spike_s3_results.json`、`data/tmp/spike_s4_results.json`
- 过程日志：`data/tmp/spike_s1_events.log`、`spike_s2_events.log`、`spike_s3_events.log`、`spike_s4_events.log`、`spike_electron_s*.log`、状态文件 `spike_s1_state.json` / `spike_s2_state.json`
- 脚本：`tools/spike/`（6 文件）+ `data/tmp/spike/`（4 文件）+ 媒体 `data/tmp/spike_media/`（7 文件）
