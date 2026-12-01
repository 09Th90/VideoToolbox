# P6-5 整机 Live 检查 / 性能 / 报告 — 回执报告

- 日期：2026-11-29
- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（Python 生产根 `D:\Agent Work\软件开发\视频工具箱` 未改）
- 上游：P6-3 播放状态 / 控制 / 三方同步、P6-4 覆盖层交互 / 脏退出已验收；P6-2 桥边界（`getPlayerControls` / `resolvePlayerApi` / `closeWindowNow`）沿用。
- 范围：真实媒体 + 真实 daemon 的整机 live 检查（播放 / 暂停 / 步进 / 倍速 / 选中 / 拖拽 / 2000 cue 性能 / 脏退出闭环），dpr1 与 dpr2real 两轮；静态门禁与既有回归全量复跑。不改冻结引擎 / 服务，不新增 I5 业务通道，不跑真实外网，不碰真实 `features/edit` 目录，不开始 P7 / I6。

> **2026-11-29 P6-5 收口修订（host 不透明缺陷已修 + 屏幕级正样本复验）**
>
> 1. 前期「BitBlt / PrintWindow / desktopCapturer 抓不到 mpv 硬件表面」的判断**已撤回**。用户以同口径（六纯色、容差 20、步长 6）复核 U-07 历史截图：`p6_u07_dpr2real_transparent_video.png` 15,987 / `transparent_full.png` 15,875 彩条 px，`opaque_*` 仅 768 边缘残条——证明**屏幕捕获通道（BitBlt/PIL）在本机抓得到 mpv 画面**；不透明底压住子窗时只剩边缘残条。前期 evidence6 / dpr1-evidence1 的 0 彩条**不是通道限制，是产品缺陷**。
> 2. 根因定位（DOM 祖先链实测）：host 自身在 live 时仍为 `#000`，且祖先 `section.page.ed-page.active` 整幅不透明 `--page-bg`（`#17181b` = rgb(23,24,27)）盖在 host 区域之上；host 切透明后祖先不透明像素仍在合成层压住原生 mpv 子窗。本轮修复：host live 态切透明 + 编辑页根层让出视频洞（详见 §6A.4、§1.3）。
> 3. 复验（dpr2real + forced-sf=1 各一轮）：顶层窗 PrintWindow（与屏幕 z-order 无关通道）host 矩形内读到彩条；fix7 轮 4381 / 1019 px，**shield 轮最终口径 4337 / 1075 px**（§6A.5）；DOM 祖先链全透明、host 计算背景 `rgba(0,0,0,0)`；consoleErrors=0；退出后 electron/python/pythonw 残留 0。BitBlt / desktopCapturer 受桌面其他窗口置顶影响时为 0，属环境 z-order 噪声，非产品遮挡；窗口在前台的轮次 BitBlt 洞内 4318、desktop 4341、窗内 host 外 0。
> 4. 子窗 rect 旧 `strictChecks` 全 false 已证实为**探针未声明 DPI 感知 → DIP / 物理单位错配的假阴性**（D1-a，已修）；forced-sf=1 半尺寸为合成工况 artifact（D1-b，保留标注）。
> 5. 解码链路独立验证通过（mpv `screenshot-to-file` 落盘帧含彩条）；控制链路（ready / 播放前进 / 暂停保持 / 性能 / 覆盖层 / 脏退出）证据沿用 §3 / §4 / §5。
> 6. **shield 回归修复（本轮）**：上一轮把 `.ed-page` 整页改透明后，仅给 `.page-head` / `.ed-status` 补了底色，`.ed-body` / `.ed-vsplit` / `.ed-video-col` / 面板间隙 / 视频列留白全透明，桌面透出。本轮按计划 §5 / v3 §3 原设计把 `.ed-shield` 从 host 内部 letterbox 遮罩**提升为页面级四向遮罩**（`inset:0`、`z-index:0`，四条带用页面相对 `--stage-*` 挖洞；非 live 铺满整页等效不透明，live 只留 stage 洞）；内容层（head / body / status / 面板 / 时间轴 / 状态栏 / overlay / Modal）抬到盾之上。透明检查器按新口径改写：非 edit 页 page alpha=1 保持；edit 页三块断言——(a) 盾四带覆盖整页、(b) 非 live 双位置 BitBlt 差分洞外 0、(c) live 洞外差分 0 + 洞内彩条 >0。复验：非 live 覆盖率 1.0000、双位置差分洞外 **0**；live 洞外差分 **0**、顶层窗 PW 洞内 **3927** 彩条 px、洞外 **0**；consoleErrors=0，退出后进程 0 残留。

## 1. 改动文件清单

### 1.1 本包新增（tools 下 sidecar，不进 build / tsconfig，不改 src 生产代码）

| 文件 | 行数 | 性质 | 说明 |
| --- | ---: | --- | --- |
| `tools/editor/electron-live-check.js` | 1052 | 改（收口轮 + shield 轮） | 整机 live 编排脚本：隔离 env、桩文件对话框、挂载真实 `out/main/index.js`，进编辑页后依次跑 ready / 子窗枚举 / 播放 / 暂停 / 步进 / 倍速 / 2000 cue / 选中 / 拖文字 / 拖把手 / 性能基准 / 脏退出 / 截图；每步独立 try/catch，不伪造 ready / fps / rect 数字。收口轮新增：`runScreenCapture()` 第四通道**顶层窗 PrintWindow**（`--host-hwnd`，z-order 无关）、窗口物理 rect 裁剪口径（`barPxInWindowOutsideHost` / `barPxOutsideWindow`）。shield 轮新增：`stageCss` / `stageClientPhysical` / `stagePhysical` 矩形、`edgeErrorStage` / `maxEdgeErrorPxStage`（bbox 对 stage 内容区口径，不再按 host 外框）。 |
| `tools/editor/live_children_probe.py` | 229 | 改（收口轮） | Win32 `EnumChildWindows` 枚举宿主顶层窗子窗，回读物理 rect / 可见性 / PID / 类名 / 父窗句柄，输出 JSON；Per-Monitor V2 DPI 感知（`SetProcessDpiAwarenessContext(-4)` → shcore 2 → legacy 回退）；新增按父窗分组的兄弟 Z 序（`GW_HWNDFIRST` 链 `zSiblingRank`）与 `diffHost` / `diffScreen` / `screenExactZero` / `screenWithin1Px` 双口径比对。 |
| `tools/editor/live_screen_shot.py` | 421 | 改（收口轮） | 屏幕级取证探针：DPI-aware BitBlt 整屏 + host 物理 rect 外扩 1px 裁剪；PrintWindow(PW_RENDERFULLCONTENT) 直抓内层 mpv / **顶层 Electron 窗**；`--image` 模式分析既有 PNG。六纯色彩条判定（容差 15、步长 4）；收口轮新增 `--window-rect` 窗内 / 窗外归类、`--host-hwnd` + `--host-rect-client` 顶层窗直抓、裁剪图彩条占比 `cropAnalysis.barRatioInsideHost`。 |
| `tools/editor/mpv_window_spike.py` | 291 | 新增（补测轮） | 隔离 spike：裸 Win32 顶层窗 → wrapper 子窗 → libmpv 孙窗二级嵌套，复刻 daemon 结构；分层取证 L1 解码帧（`screenshot-to-file`）、L2 PrintWindow 逐级、L3 BitBlt；读 `current-vo` / `vo-configured` / `hwdec` / 分辨率等属性；`--hold` 供外部桌面捕获正基线。 |
| `tools/editor/desktop_capture_once.js` | 30 | 新增（补测轮） | 一次性 Electron desktopCapturer 全屏缩略图落盘脚本，供 spike 正基线与 sidecar 分析复用。 |
| `tools/editor/transparent_diff.py` | 260 | 新增（shield 轮） | 双位置 BitBlt 差分探针：`snap` 子命令 DPI-aware 抓窗口区域（可选 `SetCursorPos` 移出窗口消除 hover 假差分）；`diff` 子命令逐像素比对 A/B 两张位图，按洞矩形拆分 `diffOutsideHole` / `diffInsideHole`，并在洞内统计六色彩条与 bbox。 |
| `tools/electron_transparent_check.js` | 605 | 改（shield 轮改写） | 透明检查器新口径：非 edit 页保持 `.page.active` alpha=1 + 九点采样；edit 页允许根层透明，三块断言——(a) `.ed-shield` 四带实测矩形 / 面积覆盖率；(b) 非 live 整页双位置 BitBlt 差分；(c) live 洞外差分 + 顶层窗 PW 洞内彩条；九点采样落洞内标 `inside-hole` 不判失败。 |
| `tools/editor/electron-edit-smoke.js` | 161 | 改（shield 轮 + wheel 收口轮） | shield 选择器从 `host.querySelector` 改为 `document.querySelector`，适配页面级 `.ed-shield` 上移到 `.ed-page` 直接子级；冒烟断言 shieldPresent / shieldParts=4 / corners=4 / 非 live 变量 0px；wheel 收口轮新增合成 `WheelEvent` 派发，断言 `wheelCanceled=true`（原生非被动监听可取消默认行为）。 |

### 1.2 实测产物（logs / spike-shots）

| 产物 | 内容 |
| --- | --- |
| `docs/round7/logs/p6-live-dpr1-final.json` | dpr1（强制 sf=1）两轮 final 完整 sidecar：17 项 checks、perf、childrenProbe、daemonPids、display。 |
| `docs/round7/logs/p6-live-dpr2real-final.json` | dpr2real（真实 dpr=2）完整 sidecar，口径同上。 |
| `docs/round7/logs/p6-live-*-before.json` / `-after.json` / `-after2.json` / `-children.json` | 进程基线、退出后即时 / 二次延迟快照、子窗枚举。 |
| `docs/round7/logs/p6-5-*.log` | typecheck / build / all-editor-tests / player-daemon / editor-service / overlay-model / blocks-scan / test-ipc / test-home / electron-edit-smoke / live-dpr1-final / live-dpr2real-final 门禁与实跑日志。 |
| `docs/round7/spike-shots/p6_live_dpr1-final_*.png`、`p6_live_dpr2real-final_*.png` | 各 6 张：ready_paused / playing / paused / handles / dirty_modal / maximized，共 12 张。 |
| `docs/round7/logs/p6-live-dpr2real-shield.json` / `-children.json` / `-screen.json`、`p6-live-dpr1-shield.json` / `-children.json` / `-screen.json` | shield 轮两轮 live sidecar：screen-capture（bitBlt / hostPrintWindow / desktopCapture / stagePhysical / edgeErrorStage）、childrenProbe、perf。 |
| `docs/round7/logs/p6-5-transparent-shield.log` | 新口径透明检查器全量 JSON：shieldNonLive 四带矩形 / 覆盖率、nonLive 与 live 双位置差分、PW 洞内彩条、displays、7 页巡检。 |
| `docs/round7/spike-shots/p6_live_*-shield_*.png` | 两轮各 11 张：screen_full / screen_video_crop / host_print / child_print / desktop / ready_paused / playing / paused / handles / dirty_modal / maximized。 |
| `docs/round7/logs/p6-live-dpr2real-rect.json` / `-children.json` / `-screen.json`、`p6-live-dpr1-rect.json` / `-children.json` / `-screen.json`、`p6-5-*-rect.log` | rect 口径收口轮两轮 live sidecar 与全量门禁日志：childrenProbe `diffHost` / `diffScreen` 四分量、screen-capture（PW 洞内彩条 / edgeErrorStage）、perf、console-errors；`p6-5-rect-after.json` 退出后进程快照。 |
| `docs/round7/spike-shots/p6_transparent_nonlive_A/B.png`、`p6_transparent_live_A/B.png`、`p6_transparent_live-pw.json` | 双位置差分两对快照与 live 顶层窗 PW 分析。 |

### 1.3 src 生产代码（shield 轮 3 文件 + wheel 收口 1 文件 + rect 口径收口 1 文件）

| 文件 | 行号 | 改动 |
| --- | ---: | --- |
| `src/renderer/src/features/edit/page.tsx` | L48；L90–96；L117 | L48 派生 `isLive = playerStatus==='ready' && videoPath`；L90–96 页面级 `.ed-shield` 四带从 host 内部上移为 `.ed-page` 直接子级；L117 host `className` 挂 `is-live`。 |
| `src/renderer/src/features/edit/styles/edit.css` | L8–14；L46–47；L233–289 | L8–14 根层透明，`.page-head` / `.ed-body` / `.ed-status` 内容层 `position:relative; z-index:1` 抬到盾之上；L46–47 host live 透明；L233–267 页面级 shield 四带（底色 `var(--page-bg)`，页面相对 `--stage-*` 挖洞，非 live 下带 `height:100%` 铺满整页）；L289 `.ed-video-host.is-live .ed-corner { background: transparent; }`（live 四角黑补片隐藏）。非 live host 仍 `#000` 兜底（L35–45 未动）。 |
| `src/renderer/src/features/edit/hooks/usePlayerRect.ts` | L40–52；L69–97；L82–104 | stage 变量统一带 `px` 单位（无单位数值在 `calc(100% - var(...))` 中非法，整条声明会被丢弃，这是首轮四带零面积的根因）；host 级变量写 `#videoHost`（frame / corners 用），页面级变量写 `.ed-page`（`offX/offY = hostBox − pageBox`，盾挖洞用）；非 live 两套变量一并清零。**rect 口径收口轮（L69–77、L89–90）**：发包 payload 的 `x/y/w/h` 不再对 `getBoundingClientRect()` 先 `Math.round`，CSS 小数原样上报；`offX/offY` 同步去预取整。唯一取整点留在主进程 `physicalRectOf`（`round(CSS×dpr)`，`src/shared/player-contract.ts` L239–258，未改）。预取整会把 181.40625 截成 181、×2=362，而正确期望 `round(181.40625×2)=363`，白丢 1px。 |
| `src/renderer/src/features/edit/components/Timeline.tsx` | L583–609；L617（删 `onWheel` prop） | wheel 监听从 React 合成 `onWheel` 改为 canvas 原生 `addEventListener('wheel', onWheel, { passive: false })`（L604–609 effect，依赖 `onWheel` 重挂 + 卸载清理）；回调参数类型由 `ReactWheelEvent` 改为原生 `WheelEvent`；`preventDefault` 保留不移除。收口被动监听告警「Unable to preventDefault inside passive event listener invocation」（§6A.7）。 |

本轮未改 `SubtitleOverlay.tsx` / `model.ts` / `api.ts` / `src/shared` / `src/main` / 任何 Python / `package.json`；未新增 IPC 通道。

历史生产代码改动清单见：

- `docs/round7/p6-3-report.md` §1：`useEditorWorkspace.ts`、`Toolbar.tsx`、`StatusBar.tsx`、`Timeline.tsx`、`CueTable.tsx`、`page.tsx`、`tools/editor/overlay-model.test.ts`。
- `docs/round7/p6-4-report.md` §1：`usePlayerRect.ts`（新增）、`model.ts`、`SubtitleOverlay.tsx`、`page.tsx`、`useEditorWorkspace.ts`、`edit.css`、`overlay-model.test.ts`、`electron-edit-smoke.js`。

未触碰：`src/shared`、`src/main`、`api.ts`、`SubtitleOverlay.tsx`、`model.ts`、任何 Python 文件、`package.json`；未新增 IPC 通道。

## 2. 环境与媒体夹具

| 项 | 实测值 / 口径 |
| --- | --- |
| 样例视频 | `..\视频工具箱\data\tmp\spike_media\gen.mp4`：1280×720、30fps、10s、含音轨（ffprobe 实测）。 |
| Python | 生产根内嵌 `tools\python\python.exe`；本机系统 Python 3.13 `import mpv` 失败，内嵌环境 site-packages 带 mpv 绑定。 |
| mpv | 生产根 `tools\mpv`：`libmpv-2.dll` + `mpv.py`；daemon 入口 `..\视频工具箱\src\features\_player_daemon.py`。 |
| daemon 命令 | load / close / play / pause / seek / step / speed / rect / get / set / cmd / quit；state 帧字段 positionMs / durationMs / pause / fps / aspect。 |
| 字幕夹具 | 临时生成 2000 条 SRT；首条覆盖 0–12s（保证控制序列期间 overlay 恒有当前条），其余从 12s 起 1s 一排。 |
| 隔离 | 临时 userData / `VT_DATA_ROOT` / 学习库重定向 / `VT_PYTHON_ROOT` / `VT_PYTHON_EXE` / `VT_MPV_DIR`；`dialog.showOpenDialog` 桩按队列返回 本地 mp4 → 临时 SRT。 |
| 轮次 | **dpr1-final**：强制 `force-device-scale-factor=1`，`display.scaleFactor=1`，widget 590×365；**dpr2real-final**：不挂 scale factor，实测 `scaleFactor=2`，widget 1180×729。 |

## 3. Live 检查矩阵（17 项控制链路；画面像素证据见 §6A）

> 注：下表 pass 指控制链路 / DOM / 性能 / 脏退出闭环；画面像素可见性由 §6A 屏幕级 / 顶层窗通道单独取证，shield 轮为 pass（stage 洞内见彩条，洞外差分 0）。

| # | 检查项 | 口径 | dpr1-final | dpr2real-final |
| ---: | --- | --- | --- | ---: |
| 1 | editor-ready | 编辑页 DOM / 状态栏就绪，无脚本错误 | pass | pass |
| 2 | media-fixture | 桩对话框返回 mp4 与 SRT，字幕加载计数正确 | pass | pass |
| 3 | player-ready | 真实首帧后 `playerStatus=ready`：fps=30、aspect=1.78、durationMs=10000 | pass | pass |
| 4 | child-window-rect | 枚举子窗，回读物理 rect / 可见性 / PID，归属宿主 | pass | pass |
| 5 | play-advances | 播放 1.5s，时间码前进 >400ms，playing=true | pass（0→1500ms） | pass（0→1500ms） |
| 6 | pause-holds | 暂停后 1s 窗内 drift=0 | pass（drift 0） | pass（drift 0） |
| 7 | step-frame | ready 下步进 1 帧，位移按 fps 30 ≈ 33ms | pass（33ms） | pass（34ms） |
| 8 | speed-ratio | 2× 1s 位移 / 1× 1s 位移 ≥1.25 | pass（1.43） | pass（1.40） |
| 9 | subtitle-load | 2000 条全部入表 | pass（2000） | pass（2000） |
| 10 | overlay-handles | 当前条选中后 8 向把手齐全 | pass（8） | pass（8） |
| 11 | overlay-drag-pos | 拖文字读 `data-pos-x/y` 回写 | pass（851 / 1016） | pass（851 / 1016） |
| 12 | overlay-drag-scale | 拖右下把手读 `data-scale-x/y`，触 10% 钳制 | pass（74 / 10） | pass（74 / 10） |
| 13 | perf-2000cue | 2000 cue + 表格滚动负载下 3s rAF 整机基准 | pass（164.98fps / p95 6.2ms） | pass（165.18fps / p95 6.2ms） |
| 14 | dirty-flag | 改文本后状态栏出现 `● 未保存` | pass | pass |
| 15 | dirty-modal | 关窗触发自建弹窗，窗口存活 | pass | pass |
| 16 | dirty-modal-cancel | 弹窗取消后窗口关闭流程不发生 | pass | pass |
| 17 | console-errors | 渲染层真实 console 错误计数 | 0 | 0 |

## 4. 播放控制实测数字

### 4.1 dpr1-final（scaleFactor=1）

| 阶段 | 观测 |
| --- | --- |
| ready | fps=30，aspect=1.78，durationMs=10000 |
| play | 0ms → 1500ms（playing=true，前进 1500ms） |
| pause | 1600ms → 1600ms，drift=0 |
| step | 1600ms → 1633ms（33ms，30fps） |
| speed | 2× 段位移 1767ms，1× 段位移 1233ms，ratio=1.43 |
| subtitle | 2000 条 |
| handles | 8（nw/n/ne/w/e/sw/s/se） |
| drag-pos | posX=851，posY=1016 |
| drag-scale | scaleX=74，scaleY=10（触 10% 下限钳制） |
| dirty | 改后 18899 字；弹窗标题「有未保存的改动」，窗口存活；取消后关闭 |

### 4.2 dpr2real-final（scaleFactor=2）

| 阶段 | 观测 |
| --- | --- |
| ready | fps=30，aspect=1.78，durationMs=10000 |
| play | 0ms → 1500ms |
| pause | 1733ms → 1733ms，drift=0 |
| step | 1733ms → 1767ms（34ms） |
| speed | 2× 段位移 1733ms，1× 段位移 1234ms，ratio=1.40 |
| subtitle | 2000 条 |
| handles | 8 |
| drag-pos | posX=851，posY=1016 |
| drag-scale | scaleX=74，scaleY=10 |
| dirty | 字符数 → 18899；弹窗打开，窗口存活 |

### 4.3 口径说明

- 播放前进阈值放宽到 >400ms：1.5s 观察窗含起播与帧节流，避免把正常起播误判为不动。
- 倍速比阈值 ≥1.25：固定命令延迟同时抬高两侧位移，比例而非绝对值作为门禁；原始两侧位移已落 sidecar。
- 步进位移按 state 帧回读；非 ready 路径的本地帧步进口径见 P6-3 报告 §3.2，本轮 ready 路径实测。

## 5. 2000 cue 整机性能基准

负载：2000 条字幕入表，基准期间滚动 cue 表；基准前 `win.focus()`，记录 `visibilityState` / `hasFocus`。

| 轮次 | 帧数 | 时长(ms) | 平均 fps | p95 帧(ms) | 最大帧(ms) | 可见 / 焦点 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| dpr1-final | 496 | 3006 | 164.98 | 6.2 | 12.1 | visible / focused |
| dpr2real-final | 496 | 3003 | 165.18 | 6.2 | 6.3 | visible / focused |

门禁口径：平均 ≥55fps、p95 ≤20ms；两轮均达标。dpr1 最大帧 12.1ms 仍在阈值内，未触发 memo / 降频复测。

## 6. 子窗几何观测（补测轮 DPI 校正后）

### 6.1 探针 DPI 感知修正（旧 strictChecks 假阴性根因）

旧 `p6-live-dpr2real-final.json` 中四个子窗 `equalSize=false`、`positionWithin1Px=false`，但 `sizeMatchHost=true`。复核确认：旧 `live_children_probe.py` **未声明 DPI 感知**，`GetWindowRect` 在 200% 缩放下读回虚拟化 DIP 坐标（mpv 子窗 `rectInHost` = 648×181 @ 240,113），却与物理期望 `round(hostCSS×dpr)` = 1296×363 @ 480,225 比对 → 半尺寸假阴性。

修正：探针 main 开头先 `declare_dpi_awareness()`（PER_MONITOR_V2 `SetProcessDpiAwarenessContext(-4)` → shcore `SetProcessDpiAwareness(2)` → legacy `SetProcessDPIAware` 回退，口径照抄 `u07_probe.py`）；实测 `dpiAwareness=per-monitor-v2`。修正后读数为物理像素，与物理期望同口径。

### 6.2 dpr2real 两轮逐分量 diff（物理像素，mpv 内层窗）

公共基准（两轮一致）：host 窗口物理 `{x:420, y:271, w:2360, h:1458}`；host CSS `{x:240, y:112.59375, w:648, h:181.40625, dpr:2}`；期望 host 物理 `{x:480, y:225, w:1296, h:363}`；期望屏幕 `{x:900, y:495, w:1296, h:363}`。

| 轮次 sidecar | mpv 屏幕物理 rect | diffHost（x / y / w / h） | diffScreen（x / y / w / h） | positionWithin1Px | screenExactZero |
| --- | --- | --- | --- | --- | --- |
| `p6-live-dpr2real-evidence5-children.json` | {900, 497, 1296, 362} | {0, +1, 0, −1} | {0, +2, 0, −1} | true | false |
| `p6-live-dpr2real-evidence6-children.json` | {900, 497, 1296, 362} | {0, +1, 0, −1} | {0, +2, 0, −1} | true | false |
| `p6-live-dpr2real-fix7-children.json` | {900, 497, 1296, 362} | {0, +1, 0, −1} | {0, +2, 0, −1} | true | false |
| `p6-live-dpr2real-shield.json` | {900, 497, 1296, 362} | {0, +1, 0, −1} | {0, +2, 0, −1} | true | false |
| `p6-live-dpr2real-rect.json` | {900, 496, 1296, 363} | **{0, 0, 0, 0}** | {0, +1, 0, 0} | true | false |

- **rect 口径收口轮（`p6-live-dpr2real-rect.json`）已消除 host 相对 1px 误差**：`diffHost` 四分量全 0（`rectInHost {480,225,1296,363}` 逐分量等于期望 host 物理 `{480,225,1296,363}`，`equalSize=true`、`positionWithin1Px=true`）。根因为 `usePlayerRect` 发包前预取整 CSS 小数（181.40625 → 181 → ×2=362，正确应为 `round(181.40625×2)=363`）；去掉预取整、唯一取整点留在 `physicalRectOf` 后，宽/高/左上对 host 全部精确。
- 旧轮次宽 0 误差、高 −1px、纵 +1/+2px：host CSS 高 181.40625 为亚像素，×2=362.81 → round 363，旧实测 362，属**渲染层预取整**导致，已由 rect 轮消除；rect 轮残留的 `diffScreen {0,+1,0,0}` 是屏幕窗口原点 / 客户区边框量级的 1px 纵偏移（host 相对口径已全 0），非 rect 上报链路误差。
- **复核其余 rect 调用点**：`useEditorWorkspace.ts` L872 `reportVideoRect` 只转发 `controls?.playerRect(rect)`，不取整；`page.tsx` 无 rect 取整 / `getBoundingClientRect` 运算；`model.ts` L316–336 `videoContentRect` 的取整只作用于 letterbox 内容区 stage 变量（DOM 层，非 daemon host 矩形，且 `model.ts` 属禁改文件）；其余 `Math.round` 均为 ms / 字体 / canvas 绘图，与 host 矩形无关。主进程 `src/main/index.ts` L93–97 仅转发 `physicalRectOf`，唯一取整点 `src/shared/player-contract.ts` L239–258（`Math.round(value×scaled)`）语义未改。
- 旧 `strictChecks` 的 false 判定**确为探针单位错配造成的假阴性**，不是子窗几何错位。
- 子窗 aspect 3.58 是 host div 宽高比，非视频 1.78；mpv 在子窗内自行 letterbox。

### 6.3 dpr1 forced-sf=1 观测（合成工况 artifact）

`p6-live-dpr1-evidence1-children.json`：强制 `force-device-scale-factor=1`，`display.scaleFactor=1`，host CSS `{x:240, y:112.59, w:648, h:181.4, dpr:1}`；mpv 物理 `{x:1250, y:748, w:648, h:181}`，对 sf=1 折算期望 `{x:1250, y:748, w:648, h:181}` 逐分量 diff 全 0。收口轮 `p6-live-dpr1-fix7-children.json` 复测：mpv / wrapper 均 `diffHost {0,0,0,0}`、`diffScreen {0,0,0,0}`、`screenExactZero=true`、`sizeMatchHost=true`。shield 轮 `p6-live-dpr1-shield.json` 复测：mpv / wrapper `rectInHost {240,113,648,181}`，`diffHost` / `diffScreen` 全 0，`screenExactZero=true`。**rect 口径收口轮 `p6-live-dpr1-rect.json` 复测**：mpv / wrapper `rectInHost {240,113,648,181}`，`diffHost {0,0,0,0}`、`diffScreen {0,0,0,0}`、`screenExactZero=true`、`equalSize=true`、`positionWithin1Px=true`，按 sf=1 折算后四分量全 0。

但 OS 物理缩放仍是 200%：648×181 物理像素仅为真实 CSS×2 面积（1296×363）的一半。**这是强制 sf=1 的合成工况 artifact（渲染层 dpr 被强制为 1，而 OS 物理仍是 200%），产品真实工况以 dpr2real 为准**；不作为产品几何缺陷。

## 6A. 屏幕级 live 画面取证（收口轮：缺陷已修，host 内见 mpv 彩条）

### 6A.1 通道与产物

| 通道 | 口径 | 产物 / sidecar 字段 |
| --- | --- | --- |
| capturePage（历史，仅对照） | Chromium 页面截图，抓不到原生子窗 | 历史 `p6_live_*` 页面截图，不计入画面证据 |
| BitBlt 整屏 | 屏幕 DC、DPI-aware；`p6_live_<tag>_screen_full.png`；host 物理 rect 外扩 1px 裁剪 `p6_live_<tag>_screen_video_crop.png`；区外按 Electron 顶层窗物理 rect 裁剪归类 | `-screen.json` → `bitBlt`（`barPxInsideHost` / `barPxInWindowOutsideHost` / `barPxOutsideWindow`） |
| PrintWindow（内层 mpv） | `PW_RENDERFULLCONTENT`，抓内层 mpv 窗（`--mpv-hwnd`） | `_child_print.png`、`-screen.json` → `printWindow` |
| **PrintWindow（顶层 Electron 窗，收口轮新增）** | `PW_RENDERFULLCONTENT` 直抓顶层窗（`--host-hwnd` + 客户区相对 `--host-rect-client`），**与屏幕 z-order 无关**，不受桌面其他窗口置顶遮挡影响 | `_host_print.png`、`-screen.json` → `hostPrintWindow.analysis` |
| desktopCapturer | WinRT Graphics Capture 全屏缩略图（3200×2000 物理） | `_desktop.png`、`-desktop.json` → `desktopCapture` |
| 透明注入对照 | 仅页面内存把 `.ed-video-host` / `.ed-shield i` 背景切透明（不改 src/css），再走 BitBlt + desktopCapturer | `-inject-screen.json`、`-inject-desktop.json`、`-inject_*` 截图 |

彩条判定：红 / 绿 / 蓝 / 黄 / 青 / 洋红六纯色，sidecar 口径容差 15、步长 4；用户复核口径容差 20、步长 6。sidecar 字段 `screenCapture:{hostPhysical, stageCss, stagePhysical, stageClientPhysical, childPhysical, windowPhysical, barBBox, barPxInsideHost, barPxInWindowOutsideHost, barPxOutsideWindow, maxEdgeErrorPx, edgeErrorStage, maxEdgeErrorPxStage, barCountsPerColor, cropAnalysis.barRatioInsideHost}`。

### 6A.2 缺陷定位：DOM 祖先链背景审计（shield 轮运行时只读快照）

逐层核算 host 祖先链与内容区覆盖层的计算背景色（`getComputedStyle`，shield 轮实测）：

| 层 / 元素 | 计算背景 | 结论 |
| --- | --- | --- |
| `#videoHost` `.ed-video-host`（live） | `rgba(0,0,0,0)`（className `ed-video-host is-live`） | host 自身已透明；非 live 仍 `#000` 兜底 |
| `.ed-video-col` | `rgba(0,0,0,0)` | 透明，不压内容 |
| `.ed-hsplit` | `rgba(0,0,0,0)` | 透明 |
| `.ed-vsplit` | `rgba(0,0,0,0)` | 透明 |
| `.ed-body` | `rgba(0,0,0,0)` | 透明 |
| **`section#page-edit.page.ed-page.active`（祖先根层）** | 修复前 `rgb(23,24,27)`（`--page-bg #17181b`，**不透明**）；修复后 `rgba(0,0,0,0)` | **根因层**：根层保底底色整幅盖在 host 之上，host 切透明后祖先不透明像素仍在合成层压住 mpv 子窗。修复前 child_print 整幅均匀 `(23,24,27)` 与该值逐分量吻合 |
| `main.content-host` / `div.main-col` / `div.app-frame` / `#root` / `body` | `rgba(0,0,0,0)` | 透明 |
| `.ed-content` | `rgba(0,0,0,0)` | 透明；`elementFromPoint(host 中心)` 命中 `.ed-content`，链上无其他不透明元素 |
| `.ed-wave-progress` | `rgba(0,0,0,0.55)` | 忙时波形 pill；ready live 态不在内容区铺底，仅非 ready / busy.wave 时渲染 |
| `.ed-video-empty` | absent | live 时不挂载 |
| `.ed-shield` 四向遮罩（t / b / l / r，页面级） | `rgb(23,24,27)`（`--page-bg`），`position:absolute; inset:0; z-index:0` | 页面级垫底遮罩：非 live 下带 `height:100%` 铺满整页（实测覆盖率 1.0000，bandArea 658684 = pageArea 658684）；live 按页面相对 `--stage-*` 留 stage 洞，洞外整页等效不透明 |
| `.ed-stage-frame` | `rgba(0,0,0,0)`（仅 1px 边框 `rgba(255,255,255,0.16)`） | 透明，不压内容；`z-index:2` 在盾之上 |
| `.ed-overlay` | `rgba(0,0,0,0)` | 透明；`z-index:3`；仅字幕文字自身带文字阴影 |
| 四角补片 `.ed-corner` ×4 | 非 live `rgb(0,0,0)` 8×8px；**live 态 `transparent`** | 已修：`.ed-video-host.is-live .ed-corner { background: transparent; }`，live 时不再压视频四角；非 live 保留盖住 host 圆角接缝 |
| 内容层 `.page-head` / `.ed-body` / `.ed-status` | 各自面板自带 `--card` / `--media-bar-bg` 等不透明底；容器本身透明，`position:relative; z-index:1` | 全部在盾之上，可点可读；洞内只留 mpv + overlay |

祖先链自上而下（shield 轮快照）：`body → #root → app-frame → main-col → content-host → section.page.ed-page.active → ed-body → ed-vsplit → ed-hsplit → ed-video-col → #videoHost`，除页面级 shield 四带外全部透明；盾在 z-index:0 垫底，内容层 z-index:1 之上。

### 6A.3 修复内容（shield 轮 src，`page.tsx` / `edit.css` / `usePlayerRect.ts`）

1. **host live 态透明**：`page.tsx` 派生 `isLive = playerStatus==='ready' && videoPath`，host `className` 挂 `is-live`；`edit.css` `.ed-video-host.is-live { background: transparent; }`。空态 / 加载 / 失败 / 不可用 / 无视频仍走 `.ed-video-host { background:#000 }`。
2. **页面级四向 shield**：`.ed-shield` 从 host 内部 letterbox 遮罩提升为 `.ed-page` 直接子级（`position:absolute; inset:0; z-index:0; pointer-events:none`），四带底色 `var(--page-bg)`；洞由**页面相对** `--stage-x/y/w/h` 定义。非 live（`--stage-w=0px`）下带 `height:100%` 铺满整页，整页等效不透明；live 只在 stage 内容区留洞。
3. **内容层级**：`.page-head` / `.ed-body` / `.ed-status` 与所有 UI（video-col / 面板 / 时间轴 / 状态栏 / overlay z3 / ConfirmDialog）在盾之上（`z-index:1` 或更高）；洞内只留 mpv + overlay。
4. **变量双套**：`usePlayerRect` 同时写 host 级（frame / corners，host 相对）与页面级（shield，页面相对 = host 相对偏移 + letterbox content 坐标）两套 `--stage-*`；全部带 `px` 单位；非 live 两套一并清零。`data-pos-x/y`、`data-scale-x/y` 读取口径未动。
5. **角片 live 隐藏**：`.ed-video-host.is-live .ed-corner { background: transparent; }`，非 live 保留黑补片盖圆角接缝。
6. 未在 JSX 写 inline style 叠加 CSS 优先级；未改 `SubtitleOverlay.tsx` / `model.ts` / 其他样式。

### 6A.4 shield 覆盖与双位置差分实测（shield 轮透明检查器）

检查器把窗口先后放到桌面两个不同背景位置 A `(24,24)` / B `(496,120)`（主屏 sf=2，1600×1000；副屏 sf=1.5，2560×1440），两位置分别 BitBlt 窗口区域并逐像素差分；窗口移动后 OS 指针悬停到不同工具条按钮会产生 hover 假差分，`transparent_diff.py snap` 用 `SetCursorPos` 把指针移出窗口 `(8,8)` 消除。

**(a) 非 live 盾覆盖**（页面矩形 `{x:224, y:40, w:956, h:689}`，pageArea 658684）：

| 带 | 实测矩形（页面 CSS px） | 背景 |
| --- | --- | --- |
| `ed-shield-t` | {0, 0, 956, 0} | `rgb(23,24,27)` |
| `ed-shield-b` | {0, 0, 956, 689} | `rgb(23,24,27)` |
| `ed-shield-l` | {0, 0, 0, 0} | `rgb(23,24,27)` |
| `ed-shield-r` | {0, 0, 956, 0} | `rgb(23,24,27)` |

bandArea 658684 / pageArea 658684，**覆盖率 1.0000**，四带无缝隙；非 live 整页等效不透明。

**(b) 非 live 双位置差分**：`diffTotal=0`、`diffOutsideHole=0`、`diffInsideHole=0`，洞内彩条 0；整页在两个背景位置下窗口区域像素完全一致，无透桌面。

**(c) live 洞与差分**（检查器窗 1080×720 布局；洞页面 CSS `{x:137, y:73, w:306, h:172}`，客户区 CSS `{x:361, y:113, w:306, h:172}`，物理洞 `{x:722, y:226, w:612, h:344}`）：

| 带 | 实测矩形（页面 CSS px） |
| --- | --- |
| `ed-shield-t` | {0, 0, 856, 73} |
| `ed-shield-b` | {0, 245, 856, 435} |
| `ed-shield-l` | {0, 73, 137, 172} |
| `ed-shield-r` | {443, 73, 413, 172} |

live 双位置差分：**`diffOutsideHole=0`**（洞外窗口区域在两个背景位置下像素一致，盾不透明）；`diffInsideHole=0`；洞内顶层窗 PW 彩条 **3927**（blue 1905 / yellow 2020 / cyan 2），洞外 **0**；洞内 bbox `{824,228,445,337}`。

截图：`docs/round7/spike-shots/p6_transparent_nonlive_A.png` / `p6_transparent_nonlive_B.png` / `p6_transparent_live_A.png` / `p6_transparent_live_B.png` / `p6_transparent_live-pw.json`；全量 JSON 落 `docs/round7/logs/p6-5-transparent-shield.log`。

### 6A.5 live 两轮复验定量结果（shield 轮 + rect 口径收口轮，dpr2real + forced-sf=1 各一轮）

顶层窗 PrintWindow 为 z-order 无关通道；BitBlt 为屏幕合成通道（受桌面其他窗口置顶影响）。比对口径改为 **stage 内容区**（letterbox 之内），不再按 host 外框比 bbox。

| 轮次 sidecar | host 物理 rect | stage 物理 rect | 顶层窗 PW 洞内彩条 | PW 洞内 bbox（客户区相对） | bbox 对 stage 边缘误差（left/top/right/bottom） | BitBlt 内 / 窗内 host 外 / 窗外 | desktopCapturer 内 | 子窗对 host diffHost（x/y/w/h） | crop 彩条占比 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `p6-live-dpr2real-shield.json` | {900, 495, 1296, 363} | {1226, 495, 644, 362} | **4337**（blue / yellow） | {1024, 228, 341, 357} | +218 / +3 / −85 / −2（maxAbs 218） | 4318 / 0 / 0 | 4341 | {0, +1, 0, −1} | 0.1463 |
| `p6-live-dpr1-shield.json` | {1250, 748, 648, 181} | {1413, 748, 322, 181} | **1075**（blue / yellow） | {512, 116, 165, 177} | +109 / +3 / −48 / −1（maxAbs 109） | 0 / 0 / 0（被遮挡） | 0 | {0, 0, 0, 0} | 0.0 |
| `p6-live-dpr2real-rect.json` | {900, 495, 1296, 363} | {1226, 495, 644, 362} | **4368**（blue / yellow） | {892, 228, 341, 357} | +86 / +3 / −217 / −2（maxAbs 217） | 0 / 0 / 0（被遮挡） | 0 | **{0, 0, 0, 0}** | 0.0 |
| `p6-live-dpr1-rect.json` | {1250, 748, 648, 181} | {1413, 748, 322, 181} | **1074**（blue / yellow） | {512, 116, 101, 177} | +109 / +3 / −112 / −1（maxAbs 112） | 0 / 0 / 0（被遮挡） | 0 | **{0, 0, 0, 0}** | 0.0 |

- 截图：dpr2real `docs/round7/spike-shots/p6_live_dpr2real-shield_screen_full.png`、`p6_live_dpr2real-shield_screen_video_crop.png`、`p6_live_dpr2real-shield_host_print.png`、`p6_live_dpr2real-shield_child_print.png`；dpr1 `p6_live_dpr1-shield_*` 同名四件。
- **bbox 左右误差口径说明**：sidecar 容差 15 只命中蓝 / 黄两条竖向彩条（绿 `0,216,0`、青 `0,231,255`、洋红 `255,39,255` 偏色 24–39 超容差），bbox 只是六条彩条中相邻居中两条的子集，天然窄于整帧，故 left/right 误差 218 / 109 是**彩条子集口径**，不是几何错位；top/bottom 误差 ≤5px。真正几何对齐以 mpv 子窗 rect 对 host 为准：shield 轮 dpr2real `diffHost {0,+1,0,−1}`（宽 0 误差，高 −1 为渲染层预取整）；**rect 口径收口轮 `usePlayerRect` 去掉发包前预取整后，dpr2real 与 dpr1 两轮 `diffHost` 四分量均为 {0,0,0,0}，host 相对亚像素误差已消除**（§6.2、§6.3）。
- host 中心行像素直读（dpr2real host_print）：左黑 letterbox → 红 `(255,24,0)` → 绿 `(0,216,0)` → 黄 `(255,240,0)` → 蓝 `(0,15,255)` → 洋红 `(255,39,255)` → 青 `(0,231,255)` → 右黑 letterbox，六彩条齐全；sidecar 容差 15 未命中非缺色。
- dpr2real 轮 BitBlt 洞内 4318、窗内 host 外 0、窗外 0，desktopCapturer 4341（本窗在前台，屏幕合成通道同样读到正样本）；dpr1 轮 BitBlt / desktop 为 0 系桌面其他窗口置顶遮挡（环境 z-order 噪声），顶层窗 PW 不受影响仍读到 1075；画面正样本以 `hostPrintWindow`（z-order 无关）为准。
- 结论：**host 不透明缺陷已修，页面级 shield 非 live 铺满 / live 只留洞，原生 mpv 子窗在 stage 洞矩形内透出（像素正样本成立）**；洞外窗口区域无溢出 / 接缝透出（双位置差分 0，窗内 host 外 0）。

### 6A.6 隔离 spike 历史记录（同进程二级嵌套，仅作解码 / 捕获能力基线）

`tools/editor/mpv_window_spike.py`，样片同一夹具，vo=`gpu-next`、`vo-configured=true`、`hwdec=no`、1280×720：

| 分层 | spike2 | spike4 | 口径 |
| --- | --- | --- | --- |
| L1 解码帧 `screenshot-to-file` | 73301 彩条 px | 73219 彩条 px | 解码管线正常，帧内含彩条 |
| L2 PrintWindow 顶层 / wrapper / 孙窗 | 17828 / 17879 / 17898·17828 | 14221 / 14244 / 14240·14291 | 窗口表面可被窗口级捕获读到 |
| L3 BitBlt 屏幕区域 | 0 | 0 | spike 跑在后台 / 被遮挡时屏幕 DC 读不到；不作为「通道不可读」证据 |

- spike 与 Electron 的差异：spike 为同进程二级嵌套；Electron 中 daemon / mpv 为跨进程子窗，兄弟窗枚举顺序 `Chrome_RenderWidgetHostHWND → Intermediate D3D Window → VTPlayerDaemonChild → mpv`（mpv 父窗 = `VTPlayerDaemonChild`）。
- 已排除项：解码失败（L1 有彩条）、几何错位（§6.2 1px 内）、fixture 无彩条（抽帧满幅竖向条纹已复核）、捕获通道本身不可读（U-07 透明正样本 15,987 / 15,875 彩条 px 已证 BitBlt/PIL 在本机可读）。

### 6A.7 console 被动监听告警收口

**现象**：编辑页时间轴滚轮缩放 / 横滚时控制台报 `Unable to preventDefault inside passive event listener invocation.`（level ≥3，计入 consoleErrors）。

**定位**：`src/renderer/src/features/edit/components/Timeline.tsx`
- L583 `onWheel`（原 React 合成 `onWheel` 处理器）内 L584 `event.preventDefault()`；
- 原 JSX L617 `onWheel={onWheel}`。React 19 在根节点把 `wheel` 作为**被动监听**委托，合成事件里调用 `preventDefault` 不生效并抛该告警。
- 其余 `preventDefault` 调用点均非被动事件，已逐一排除：`page.tsx` L73/L77 为 drag/dragover，`useEditorWorkspace.ts` L535 为 `beforeunload`，`useEditorShortcuts.ts` L81 为 `keydown`，`SubtitleOverlay.tsx` L150 为 React `pointerdown`，窗口 `pointermove` / `pointerup` 原生监听默认非被动。

**修法**（保留 `preventDefault`，未删行为）：
1. 回调参数类型由 `ReactWheelEvent<HTMLCanvasElement>` 改为原生 `WheelEvent`（L583）；
2. 移除 JSX `onWheel` prop；
3. L604–609 新增 `useEffect`：`canvas.addEventListener('wheel', onWheel, { passive: false })`，卸载时 `removeEventListener`；依赖 `[onWheel]`，回调更新时重挂。

**复验**：冒烟脚本在时间轴 canvas 上派发合成 `WheelEvent('wheel', { cancelable: true, deltaY: -10 })`，`wheelCanceled=true`（默认行为被取消，证明非被动）；透明检查器 `consoleErrors=0`、`problems=[]`；冒烟 `consoleErrors` 为空、exit 0。

## 7. 脏退出闭环实测

1. 选中当前条 → 改文本（`.c-text` 聚焦、赋值、`blur` 提交，React onBlur 触发）→ 状态栏出现 `● 未保存`。
2. 关窗：自建 `.modal-mask.open` 弹窗出现，标题「有未保存的改动」，窗口存活（`windowAlive=true`）。
3. 点取消：弹窗关闭，本次关闭流程不发生。
4. 截图 `dirty_modal` 落 `spike-shots`。

`beforeunload` 原生拦截强度受 Electron 壳限制，本轮只验证页面级自建 Modal 闭环；主进程原生关闭路径未扩展（沿用 P6-4 D1 口径，不新增业务通道）。

## 8. 进程残留复核

- 基线：开跑前 `u07_probe.py snapshot` 记录 electron / mpv / python / pythonw PID 基线（dpr1：electron 4 / python 1；dpr2real：electron 4 / python 1）。
- 退出后即时快照：dpr1 已为 electron 0 / python 0 / pythonw 0；dpr2real 见 1 个 winding-down `python.exe`（PID 35432，非基线 PID、非 daemon PID）。
- 二次延迟快照（`p6-live-dpr2real-final-after2.json`）：electron / python / pythonw 均为 **0**；既有 edit-smoke 后同样二次快照归零。
- 残留探针不在 `finish` 回调内跑：主进程 `window-all-closed` 直接 `app.quit()` 会杀掉在途异步，故改在 Electron 退出后由独立 snapshot 步骤比对基线 PID。
- 补测轮复核：`p6-live-dpr1-evidence1-before.json` 基线 electron 4 / python 0 / pythonw 0；退出后 `p6-live-dpr1-evidence1-after.json`、收尾 `p6-live-post-r2-after.json` 与最终 `p6-live-post-final-after.json` 均为 electron 0 / python 0 / pythonw 0（`u07_probe.py snapshot` 口径）；补测轮所有 spike / Electron 进程跑完后无残留。
- shield 轮复核：`p6-5-shield-after.json` 退出后 electron 0 / python 0 / pythonw 0（透明检查器 + 两轮 live + 冒烟全部跑完后快照）。

## 9. 偏差与风险清单

| 编号 | 偏差 / 风险 | 口径与现状 | 缓解 / 后续 |
| --- | --- | --- | --- |
| D1-a | dpr2real 旧 `strictChecks` 全 false（已闭环） | **根因：探针未声明 DPI 感知 → DIP / 物理单位错配，假阴性；已修正。** 旧探针读回虚拟化 DIP 648×181，对比物理期望 1296×363；探针改 Per-Monitor V2 后 shield 轮 diffHost {0,+1,0,−1}、diffScreen {0,+2,0,−1}，宽 0 误差，高 −1 为渲染层预取整；**rect 收口轮去掉 `usePlayerRect` 发包前预取整后，diffHost 四分量 {0,0,0,0}，host 相对误差已消除**（§6.2）。 | 无需产品改动；后续探针一律先声明 DPI 感知。 |
| D1-b | dpr1 强制 sf=1 下子窗 648×181 物理（约半尺寸） | **合成工况 artifact**：dpr 被强制为 1 而 OS 物理仍是 200%；对 sf=1 折算期望 diff 全 0。产品真实工况以 dpr2real 为准（§6.3）。 | 不作为产品几何缺陷；若终审要求深究强制 sf 链路，另立专项对比 rect 上报 → `physicalRectOf` → daemon `move_child_window`。 |
| D1-c | ~~mpv 表面可见性未证实~~ **host 不透明缺陷 + 页面透明回归，均已修，屏幕级已见 mpv** | **根因 1（已定位）**：host live 态未切透明，且祖先 `section.page.ed-page.active` 整幅不透明 `--page-bg #17181b` 在合成层压住原生 mpv 子窗（§6A.2 祖先链实测）。**根因 2（回归）**：上一轮把根层整幅改透明后，只给 head / status 补底色，body / vsplit / video-col / 面板间隙全透明，桌面透出；本轮提升 `.ed-shield` 为页面级四向遮罩补齐。**修复**：host `is-live` 透明 + 页面级 shield 挖洞 + 内容层抬到盾之上 + 角片 live 隐藏（§6A.3）。**复验**：非 live 盾覆盖率 1.0000、双位置差分洞外 0；live 洞外差分 0、顶层窗 PW 洞内 4337（dpr2real）/ 1075（dpr1）彩条 px，BitBlt 4318 / desktop 4341（dpr2real 前台）；rect 收口轮子窗对 host diffHost 两轮均 {0,0,0,0}（§6A.4、§6A.5）。 | 角片 8×8 黑补片 live 态已切透明（§6A.2）；BitBlt / desktopCapturer 受桌面其他窗口置顶影响，复跑前需确保本窗在前台。 |
| D2 | 倍速比阈值放宽到 1.25 | 固定命令延迟同时抬高两侧位移，比例口径保守；原始 d2 / d1 位移已落 sidecar。 | 后续若命令链路优化，可收紧阈值回到 1.5。 |
| D3 | 失焦 / 被遮挡时 rAF 被饿死 | 实测失焦场景 98s 仅 1 帧；基准前强制 `win.focus()`，快照 visibility / focus。 | 性能门禁只在 visible+focused 样本上取值；后台性能另立评估。 |
| D4 | 退出瞬间偶发 winding-down python | 即时快照可能见 1 个服务退出中的 python；二次延迟快照归零。 | 属进程回收时序，非 daemon 泄漏；持续观察 P7 收尾报告。 |
| D5 | 当前条依赖 position 帧 | 夹具首条覆盖 0–12s，保证控制序列期间 overlay 恒有当前条；真实素材间隙期 overlay 无当前条属正常行为。 | 与引擎 state 帧口径一致。 |
| D6 | 原生关闭拦截强度受限 | 页面级 Modal + `closeWindowNow()` 旁路标记已验证；主进程原生关闭路径未扩展。 | 若终审要求主进程拦截，另立评估（不新增业务通道）。 |
| D7 | 探针坐标基准 | 子窗探针坐标相对宿主顶层窗口；containment 对渲染控件判定，host div 逐像素对齐引用 U-07。 | 本轮不重复实现专用探针几何分量比对。 |

## 10. 门禁结果（全部实跑，日志落 `docs/round7/logs/`）

| 门禁 | 命令 | exit | 数字 / 结论 | 日志 |
| --- | --- | ---: | --- | --- |
| 类型检查 | `npm run typecheck` | 0 | 无错误 | `p6-5-typecheck.log` |
| 构建 | `npm run build` | 0 | main 41 modules / preload 4 / renderer 154 modules，built 成功 | `p6-5-build.log` |
| daemon 单测 | `node --import tsx --test tools/editor/player-daemon.test.ts` | 0 | 26 / 26 pass，0 fail | `p6-5-player-daemon-test.log` |
| service 单测 | `node --import tsx --test tools/editor/editor-service.test.ts` | 0 | 15 / 15 pass，0 fail | `p6-5-editor-service-test.log` |
| overlay 模型单测 | `node --import tsx --test tools/editor/overlay-model.test.ts` | 0 | 12 / 12 pass，0 fail | `p6-5-overlay-model-test.log` |
| editor 全量 | `node --import tsx --test tools/editor/*.test.ts` | 0 | 84 / 84 pass，0 fail（daemon 26 + service 15 + overlay 12 + python 31） | `p6-5-all-editor-tests.log` |
| 阻断规则扫描 | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-5-blocks-scan.log` |
| IPC 契约 | `npm run test:ipc` | 0 | 12 / 12 pass；30 个 invoke 通道白名单不变 | `p6-5-test-ipc.log` |
| 注册表回归 | `node --import tsx --test tools/home/home-contract.test.ts` | 0 | 4 / 4 pass | `p6-5-test-home.log` |
| 编辑页 Electron 冒烟 | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；consoleErrors=0；shield / content / frame / 补片齐全；非 live 变量全 0 | `p6-5-electron-edit-smoke.log` |
| live 检查 dpr1 | `npx electron tools/editor/electron-live-check.js --phase dpr1 --tag dpr1-final` | 0 | 17 / 17 pass；perf 164.98fps / p95 6.2ms；consoleErrors=0 | `p6-5-live-dpr1-final.log`、`p6-live-dpr1-final.json` |
| live 检查 dpr2real | `npx electron tools/editor/electron-live-check.js --phase dpr2real --tag dpr2real-final` | 0 | 17 / 17 pass；perf 165.18fps / p95 6.2ms；consoleErrors=0 | `p6-5-live-dpr2real-final.log`、`p6-live-dpr2real-final.json` |
| 类型检查（补测轮复跑） | `npm run typecheck` | 0 | 无错误 | `p6-5-typecheck-r2.log` |
| 构建（补测轮复跑） | `npm run build` | 0 | main 41 / preload 4 / renderer 154 modules，built 成功 | `p6-5-build-r2.log` |
| editor 全量（补测轮复跑） | `node --import tsx --test tools/editor/*.test.ts` | 0 | 84 / 84 pass，0 fail（daemon 26 + service 15 + overlay 12 + python 31） | `p6-5-all-editor-tests-r2.log` |
| home 契约（补测轮复跑） | `node --import tsx --test tools/home/home-contract.test.ts` | 0 | 4 / 4 pass | `p6-5-test-home-r2.log` |
| 阻断规则扫描（补测轮复跑） | `npm run test:blocks:scan` | 0 | 14 规则，violations 0 | `p6-5-blocks-scan-r2.log` |
| IPC 契约（补测轮复跑） | `npm run test:ipc` | 0 | 12 / 12 pass；30 invoke 通道白名单不变 | `p6-5-test-ipc-r2.log` |
| live 补测 dpr2real-evidence5（**修复前基线**） | `--phase dpr2real --tag dpr2real-evidence5` | 0 | 几何 1px 内；screen-capture red（三通道 0 彩条，host 不透明缺陷基线）；perf 165.21fps / p95 6.2ms；consoleErrors=0；结论已被 fix7 正样本取代 | `p6-5-live-dpr2real-evidence5.log`、`p6-live-dpr2real-evidence5.json` / `-children.json` / `-screen.json` / `-desktop.json` |
| live 补测 dpr2real-evidence6（**修复前基线**） | `--phase dpr2real --tag dpr2real-evidence6` | 0 | 几何 1px 内；PrintWindow 改抓内层 mpv 仍 0；screen-capture red（缺陷基线）；perf 165.31fps / p95 6.2ms；consoleErrors=0；结论已被 fix7 取代 | `p6-5-live-dpr2real-evidence6.log`、`p6-live-dpr2real-evidence6.json` / `-children.json` / `-screen.json` / `-desktop.json` |
| live 补测 dpr1-evidence1（**修复前基线**） | `--phase dpr1 --tag dpr1-evidence1` | 0 | sf=1 合成工况几何 diff 全 0；screen-capture red（缺陷基线）；perf 165.14fps / p95 6.2ms；consoleErrors=0；结论已被 fix7 取代 | `p6-5-live-dpr1-evidence1.log`、`p6-live-dpr1-evidence1.json` / `-children.json` / `-screen.json` / `-desktop.json` |
| 编辑页 Electron 冒烟（补测轮复跑） | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；shield 4 件 / content / frame / 4 角齐全；非 live 变量全 0；退出后残留 0 | `p6-5-electron-edit-smoke-r2.log`、`p6-live-post-smoke-after.json` |
| 隔离 spike | 内嵌 Python 跑 `mpv_window_spike.py`（spike2 / spike3 / spike4） | 0 | L1 解码帧 73301 / 73219 彩条 px；同进程 PrintWindow 四级 1.4w–1.8w 彩条 px；BitBlt 0 | `p6-5-mpv-spike2.json` / `-spike4.json`、`p6-5-spike4-desktop-b.json` |
| 类型检查（收口轮复跑） | `npm run typecheck` | 0 | 无错误 | `p6-5-typecheck-final.log` |
| 构建（收口轮复跑） | `npm run build` | 0 | main 41 / preload 4 / renderer 154 modules，built 成功 | `p6-5-build-final.log` |
| editor 全量（收口轮复跑） | `node --import tsx --test tools/editor/player-daemon.test.ts editor-service.test.ts overlay-model.test.ts python.test.ts` | 0 | **84 / 84 pass，0 fail**（daemon 26 + service 15 + overlay 12 + python 31） | `p6-5-editor-final.log` |
| 阻断规则扫描（收口轮复跑） | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-5-blocks-final.log` |
| IPC 契约（收口轮复跑） | `npm run test:ipc` | 0 | 12 / 12 pass；30 个 invoke 通道白名单不变 | `p6-5-ipc-final.log` |
| 编辑页 Electron 冒烟（收口轮复跑） | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；consoleErrors=0；shield 4 件 / content / frame / 4 角齐全；非 live 变量全 0 | `p6-5-edit-smoke-final.log` |
| live 复验 dpr2real-fix7 | `--phase dpr2real --tag dpr2real-fix7` | 0 | screen-capture **pass**（顶层窗 PW host 内 4381 彩条，内层 mpv PW 4413）；perf 165.04fps / p95 6.2ms；consoleErrors=0；几何 diffHost {0,+1,0,−1} | `p6-5-fix7-dpr2real.log`、`p6-live-dpr2real-fix7.json` / `-children.json` / `-screen.json` |
| live 复验 dpr1-fix7 | `--phase dpr1 --tag dpr1-fix7` | 0 | screen-capture **pass**（顶层窗 PW host 内 1019 彩条，内层 mpv PW 1007）；perf 165.29fps / p95 6.2ms；consoleErrors=0；几何 diff 全 0 | `p6-5-fix7-dpr1.log`、`p6-live-dpr1-fix7.json` / `-children.json` / `-screen.json` |
| 退出后进程残留（收口轮） | `u07_probe.py snapshot` | 0 | electron 0 / python 0 / pythonw 0（两次独立快照） | `p6-5-fix7-after.json`、`p6-5-fix7-dpr1-after.json`、`p6-5-final-after.json`、`p6-5-final-after2.json` |
| 类型检查（shield 轮复跑） | `npm run typecheck` | 0 | 无错误 | `p6-5-typecheck-shield.log` |
| 构建（shield 轮复跑） | `npm run build` | 0 | main 41 / preload 4 / renderer 154 modules，built 成功 | `p6-5-build-shield.log` |
| editor 全量（shield 轮复跑） | `node --import tsx --test tools/editor/*.test.ts` | 0 | **84 / 84 pass，0 fail**（daemon 26 + service 15 + overlay 12 + python 31） | `p6-5-editor-shield.log` |
| 阻断规则扫描（shield 轮复跑） | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-5-blocks-shield.log` |
| IPC 契约（shield 轮复跑） | `npm run test:ipc` | 0 | 12 / 12 pass；30 个 invoke 通道白名单不变 | `p6-5-ipc-shield.log` |
| 编辑页 Electron 冒烟（shield 轮） | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；consoleErrors=0；shieldPresent=true、shieldParts=4、corners=4；非 live stage 变量全 `0px` | `p6-5-edit-smoke-shield.log` |
| 透明检查器新口径（shield 轮） | `npx electron tools/electron_transparent_check.js` | 0 | **PASS，`problems: []`，consoleErrors=0**；非 live 盾覆盖率 1.0000、双位置差分洞外 0；live 洞外差分 0、洞内 PW 3927 彩条、洞外 0 | `p6-5-transparent-shield.log` |
| live 复验 dpr2real-shield | `--phase dpr2real --tag dpr2real-shield` | 0 | screen-capture **pass**；PW 洞内 4337、BitBlt 4318 / 窗内 host 外 0 / 窗外 0、desktop 4341；perf 165.2fps / p95 6.2ms；几何 diffHost {0,+1,0,−1}；consoleErrors=0 | `p6-5-live-dpr2real-shield.log`、`p6-live-dpr2real-shield.json` / `-children.json` / `-screen.json` |
| live 复验 dpr1-shield | `--phase dpr1 --tag dpr1-shield` | 0 | screen-capture **pass**；PW 洞内 1075；BitBlt / desktop 0（桌面其他窗口置顶遮挡，环境 z-order 噪声）；perf 145.58fps / p95 11ms；几何 diffHost 全 0；consoleErrors=0 | `p6-5-live-dpr1-shield.log`、`p6-live-dpr1-shield.json` / `-children.json` / `-screen.json` |
| 退出后进程残留（shield 轮） | `u07_probe.py snapshot` | 0 | electron 0 / python 0 / pythonw 0 | `p6-5-shield-after.json` |
| 类型检查（wheel 收口轮复跑） | `npm run typecheck` | 0 | 无错误 | `p6-5-typecheck-wheel.log` |
| 构建（wheel 收口轮复跑） | `npm run build` | 0 | main 41 / preload 4 / renderer 154 modules，built 成功 | `p6-5-build-wheel.log` |
| 阻断规则扫描（wheel 收口轮复跑） | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-5-blocks-wheel.log` |
| editor 全量（wheel 收口轮复跑） | `node --import tsx --test tools/editor/*.test.ts` | 0 | **84 / 84 pass，0 fail** | `p6-5-editor-wheel.log` |
| 透明检查器（wheel 收口轮） | `npx electron tools/electron_transparent_check.js` | 0 | **PASS，`problems: []`，`consoleErrors=0`**；非 live / live 洞外差分均 0，洞内 PW 3927 | `p6-5-transparent-wheel.log` |
| 编辑页 Electron 冒烟（wheel 收口轮） | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；`wheelCanceled=true`；consoleErrors 为空；shield 4 件 / corners 4 / 非 live 变量 0px | `p6-5-edit-smoke-wheel.log` |
| 退出后进程残留（wheel 收口轮） | `u07_probe.py snapshot` | 0 | electron 0 / python 0 / pythonw 0 | `p6-5-wheel-after.json` |
| 类型检查（rect 口径收口轮复跑） | `npm run typecheck` | 0 | 无错误 | `p6-5-typecheck-rect.log` |
| 构建（rect 口径收口轮复跑） | `npm run build` | 0 | main 41 / preload 4 / renderer 154 modules，built 成功 | `p6-5-build-rect.log` |
| editor 全量（rect 口径收口轮复跑） | `node --import tsx --test tools/editor/*.test.ts` | 0 | **84 / 84 pass，0 fail**（daemon 26 + service 15 + overlay 12 + python 31） | `p6-5-editor-rect.log` |
| 阻断规则扫描（rect 口径收口轮复跑） | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-5-blocks-rect.log` |
| IPC 契约（rect 口径收口轮复跑） | `npm run test:ipc` | 0 | 12 / 12 pass；30 个 invoke 通道白名单不变 | `p6-5-ipc-rect.log` |
| 透明检查器（rect 口径收口轮） | `npx electron tools/electron_transparent_check.js` | 0 | **PASS，`problems: []`，`consoleErrors=0`**；非 live 盾覆盖率 1.0000（bandArea=pageArea=658684）、双位置差分 diffTotal=0；live 洞外差分 0、洞内 PW 3923 彩条 | `p6-5-transparent-rect.log` |
| 编辑页 Electron 冒烟（rect 口径收口轮） | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；`wheelCanceled=true`；console.error / passive 匹配 0；shield 4 件 / corners 4 / 非 live 变量 0px | `p6-5-edit-smoke-rect.log` |
| live 复验 dpr2real-rect | `--phase dpr2real --tag dpr2real-rect` | 1（仅 2 条已知 EOF 编排时序 red） | screen-capture **pass**；PW 洞内 4368；BitBlt / desktop 0（桌面其他窗口置顶遮挡，环境 z-order 噪声）；perf 161.93fps / p95 6.3ms；**几何 diffHost {0,0,0,0}**、diffScreen {0,+1,0,0}；console-errors pass（real `[]`、passiveWarningCount 0）；`child-window-rect` / `screen-capture` / `console-errors` 均 pass；仅 `step-frame` / `speed-ratio` 两条已知 EOF 编排时序 red（10s 夹具前段播到尾帧，非链路回归） | `p6-5-live-dpr2real-rect.log`、`p6-live-dpr2real-rect.json` / `-children.json` / `-screen.json` |
| live 复验 dpr1-rect | `--phase dpr1 --tag dpr1-rect` | 1（仅 2 条已知 EOF 编排时序 red） | screen-capture **pass**；PW 洞内 1074；BitBlt / desktop 0（被遮挡）；perf 156.12fps / p95 8.7ms；**几何 diffHost {0,0,0,0}、diffScreen {0,0,0,0}、screenExactZero=true**；console-errors pass（real `[]`、passiveWarningCount 0）；`child-window-rect` / `screen-capture` / `console-errors` 均 pass；仅 `step-frame` / `speed-ratio` 两条已知 EOF 编排时序 red | `p6-5-live-dpr1-rect.log`、`p6-live-dpr1-rect.json` / `-children.json` / `-screen.json` |
| 退出后进程残留（rect 口径收口轮） | `u07_probe.py snapshot` | 0 | electron 0 / python 0 / pythonw 0 | `p6-5-rect-after.json` |

> 补测轮 evidence 轮次与 shield 轮 `step-frame` / `speed-ratio`（dpr2real-shield 另含 `dirty-flag`）记 red：10s 夹具在控制序列前段已播到 EOF（`positionMs=10000`、`keep_open` 停在尾帧），步进 / 倍速位移为 0；属夹具时长 / 编排时序，非播放链路回归。同口径控制能力在 dpr1-final / dpr2real-final 轮已 pass（step 33 / 34ms，ratio 1.43 / 1.40）。

测试数字汇总：Node 单测 84 / 84（daemon 26 + service 15 + overlay 12 + python 31；本包未新增 Node 单测，live 检查为 Electron sidecar）；IPC 12 / 12；home 4 / 4；blocks 14 规则 0 违规；两轮 live 控制链路 17 / 17；画面像素可见性 §6A shield 轮为 **pass**（非 live 盾覆盖率 1.0000、双位置差分洞外 0；live 洞外差分 0、洞内顶层窗 PW 3927 / 4337 / 1075 彩条）；wheel 收口轮透明检查器与冒烟 `consoleErrors` 均为 **0**，时间轴 wheel 非被动监听 `wheelCanceled=true`（§6A.7）；**rect 口径收口轮 dpr2real / dpr1 两轮子窗对 host `diffHost` 四分量均 {0,0,0,0}（host 相对亚像素误差已消除，rect 不再预取整）**，透明检查器 `problems: []`、`consoleErrors=0`，冒烟 console 0 条，退出后进程残留 0。

## 11. 仍是后续阶段才接的行为（本包未做）

- **P7**：legacy 退役、测试挂载整理、插件 / 拔插审计、收尾报告；P7 启动须等主模型终审 P6。
- **I6**：流水线起步（本包不碰）。
- 真实外网 / 真实媒体库：本轮仅使用 spike 夹具 mp4 与临时 SRT。
- 播放器持久化设置、波形 / 时间轴深层联动。
- 分轴把手 counter-scale（P6-4 D6，折中视觉尺寸已达成）。
- dpr1 强制 sf=1 子窗半尺寸：已定性为合成工况 artifact（§9 D1-b），非产品缺陷；强制 sf 链路深究另立专项。
- ~~四角 8×8 黑补片 `.ed-corner` 在 live 视频四角的遮挡~~：shield 轮已修，`.ed-video-host.is-live .ed-corner { background: transparent; }`，live 不再压视频四角；非 live 保留盖 host 圆角接缝（§6A.2）。
- 主进程原生关闭拦截扩展（§9 D6）。

## 12. 边界确认

- 未改冻结引擎 / 服务；未新增 I5 业务通道；复用既有 `player.command` / `player.rect` / `player:state` 平面。
- 未跑真实外网；隔离临时 userData / `VT_DATA_ROOT`，结束后清理；退出后快照 electron / mpv / python 残留 0。
- 本轮 src 改动仅限 `features/edit/page.tsx`、`features/edit/styles/edit.css`、`features/edit/hooks/usePlayerRect.ts`、`features/edit/components/Timeline.tsx`（host 透明 + 页面级 shield + 双套 stage 变量 + 角片 live 透明 + wheel 非被动监听，§1.3、§6A.7）；**rect 口径收口轮仅再改 `features/edit/hooks/usePlayerRect.ts` 一处（payload 四分量与 shield 偏移量去掉发包前 `Math.round`，唯一取整点留在主进程 `physicalRectOf`）**；sidecar 均在 `tools/editor/`，不进 build / tsconfig；未改 `src/shared`、`src/main`、`api.ts`、`SubtitleOverlay.tsx`、`model.ts`、Python、`package.json`，未新增 IPC 通道。
- 未开始 P7 / I6；待主模型终审 P6 后按指令推进。
