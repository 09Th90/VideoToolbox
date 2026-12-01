# C-2 报告：live 主进程层 + 独立悬浮窗（Round9 I7，非渲染层）

- 日期：2026-11-30；工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`。
- 边界：本包拥有 **非渲染层全部** —— shared 契约 / 类型、preload 桥、main（daemon 客户端 / overlay 管理器 / IPC 接线 / 启动收口）、overlay 独立 HTML 入口与其渲染件、`env.d.ts`。并行包 C-3 负责 `src/renderer/src/features/live/**` 与 app 注册表；本包 **未触碰** 该目录与 `src/renderer/src/app/feature-manifest.ts`。
- 冻结物（只读，逐字实现）：`docs/round9/live-adr.md`（附录 A.1–A.8、D-1/D-3/D-5、裁决修正 R-1/R-2/R-6/R-7）、`contracts/live-service.schema.json`、`docs/round9/live-inventory.md` O 段、`docs/round9/env-harness-probe.md`。
- 范式参照：`pipeline-daemon.ts`、`player-daemon.ts`、`ipc/registry.ts` + `ipc/features/*.ts`、`pipeline-contract.ts`、`window-contract.ts`、`preload/index.ts`、`env.d.ts`、`main/index.ts`、`electron.vite.config.ts`、`renderer/index.html`。
- 环境基线（`env-harness-probe.md` 取证）：node v22.23.2 / npm 10.9.8 / Electron 33.4.11（Chrome 130.0.6723.191 / Node 20.18.3）；`--no-sandbox` 无窗探针可跑；scaleFactor=2。

## 1. 交付清单与行数表

行数口径：`(Get-Content <file>).Count`（含空行；`Measure-Object -Line` 会漏空行，不用）。

### 1.1 新建文件（9 个）

| # | 文件（相对工程根） | 行数 | 职责 |
|---:|---|---:|---|
| 1 | `src/shared/live-contract.ts` | 64 | A.1 通道常量：`LIVE_INVOKE_CHANNEL='live:command'`、`LIVE_EVENT_CHANNELS{state,cues,log}`、`OVERLAY_SEND_CHANNELS{show,hide,setClickThrough,setFontSize,moveToBottom}`、`OVERLAY_EVENT_CHANNELS{state}`；平面清单与类型再导出 |
| 2 | `src/main/services/live-daemon.ts` | 1231 | live daemon 守护客户端：懒启动单飞、requestId 关联、三平面 seq 水位去重、崩溃重启预算 3、quit→EOF→1500ms 宽限→`killProcessTree`、spawn argv 白名单、捆绑解释器优先、诚实降级不伪造 ready |
| 3 | `src/main/services/live-overlay.ts` | 438 | 独立顶层 BrowserWindow 管理器：懒创建、穿透记账、字号公式与钳制、光标屏底部居中、节流落盘 bounds、右键菜单、close 只 hide、原子写状态文件、退出 dispose |
| 4 | `src/main/ipc/features/live.ts` | 46 | `liveHandlers`（`live:command` 转 daemon，返回 `LiveCommandResult` 信封）+ `registerOverlayIpc()`（5 个 overlay send 转门面，回调内懒解析当前单例） |
| 5 | `src/renderer/overlay.html` | 19 | overlay 独立入口 HTML（CSP 同 `index.html`），三行容器 `ov-history / ov-main / ov-sub` |
| 6 | `src/renderer/src/overlay/main.ts` | 63 | overlay 渲染入口：`liveControls.onState` / `livePlane.onLiveCues` 订阅、滚轮 ±2、`render()` 派生三行；独立样式引入 |
| 7 | `src/renderer/src/overlay/composition.ts` | 74 | 三行派生纯函数 + 颜色 / alpha / 字号常量；history 连接符、条数、截断、main 回退 sub、sub==main 隐藏、degraded 着色 |
| 8 | `src/renderer/src/overlay/overlay.css` | 64 | overlay 隔离样式：窗口背景全透明、卡片 `rgba(#101010, alpha)`、圆角 12px、三行居中、history 半透明白；不引入 base/tokens 全局样式 |
| 9 | `tools/live/overlay-selfcheck.js` | 551 | Electron 自证脚本：窗口选项、不抢焦点、穿透记账与探针、字号公式与钳制、持久化、回底部布局、60s bounds 稳定性、子进程快照；机器可读 JSON 落 `docs/round9/logs/c-2-overlay-selfcheck.json` |

### 1.2 修改文件（11 个）

| # | 文件 | 当前行数 | 改动面 |
|---:|---|---:|---|
| 1 | `src/shared/types.ts` | 1725 | 追加 A.2–A.8 全部 35 个类型（live 块自 1376 行起，约 350 行）；另加 `LivePlaneControlsApi`（见 §4 偏离 1） |
| 2 | `src/shared/ipc-contract.ts` | 314 | 四处清单（`IpcContract` / `IPC_CHANNELS` / `FEATURE_IPC_CHANNELS` / `PRELOAD_INVOKE_CHANNELS` + `IPC_CHANNEL_LIST`）加入 `live:command`，计数 34→35；类型 import 与注释同步 |
| 3 | `src/main/ipc.ts` | 132 | 装配表追加 `live`（19 功能，排在 pipeline 之后）；调用 `registerOverlayIpc()`；注册完整性断言覆盖 35 通道 |
| 4 | `src/main/index.ts` | 287 | daemon 三平面（state/cues/log）广播接线、overlay 单例配置与懒创建、退出收口（daemon quit 宽限 + overlay dispose，不留进程） |
| 5 | `src/preload/index.ts` | 254 | `window.api.live`（嵌套 `LiveApi`，`liveCommand`）、`window.liveControls`（`OverlayApi`）、`window.livePlane`；`overlay:state` 初始化即挂监听刷新 preload 缓存，`getState()` 同步返回缓存 |
| 6 | `src/renderer/src/env.d.ts` | 46 | `api.live: LiveApi`、`liveControls: OverlayApi`、`livePlane: LivePlaneControlsApi` 类型声明 |
| 7 | `electron.vite.config.ts` | 29 | renderer 多入口：`{ main: index.html, overlay: overlay.html }` |
| 8 | `tools/settings/ipc-contract.test.ts` | 609 | 35 通道断言、`live` 归属、19 功能 mounts、`liveCommand` 白名单绑定 |
| 9 | `tools/subtitle/contract.test.ts` | 142 | 通道计数 34→35 断言 |
| 10 | `tools/library/contract.test.ts` | 160 | 通道计数 34→35 断言 |
| 11 | `src/main/ipc/ipc-registry.test.ts` | 1733 | import `liveHandlers`、`REAL_FEATURES` 加 `live`、35/19 断言 |

## 2. 门禁自检结果

命令均在工程根、PowerShell 7 下执行；证据 JSON 位于 `docs/round9/logs/`。

| # | 门禁 | 命令 | 结果 | 实测数字 | 证据 |
|---:|---|---|---|---|---|
| 1 | 语法闸（第一道门禁） | `npm run test:syntax` | ✅ 0 失败 | 46 个脚本（.js / .mjs），失败 0 | `c-2-syntax.json` |
| 2 | 类型检查 | `npm run typecheck`（= typecheck:node + typecheck:web） | ✅ 0 错 | node 0 错 / web 0 错，退出码 0 / 0 | `c-2-typecheck.json` |
| 3 | 生产构建 | `npm run build` | ✅ 通过 | main **51** 模块 / preload **6** 模块 / renderer **181** 模块；main 包 316.06 kB、preload 10.49 kB（vite 报告值） | `c-2-build.json` |
| 4 | IPC 契约 | `npm run test:ipc` | ✅ 12 pass / 0 fail | 通道四清单一致：`IPC_CHANNELS` **35** / `FEATURE_IPC_CHANNELS` **19** / `PRELOAD_INVOKE_CHANNELS` **35** / `IPC_CHANNEL_LIST` **35** | `c-2-ipc.json` |
| 5 | 字幕契约 | `npm run test:subtitle:contract` | ✅ 7 pass / 0 fail | tests 7 / pass 7 / fail 0 | `c-2-subtitle-contract.json` |
| 6 | 媒体库契约（补充记录） | `npm run test:library:contract` | ✅ 9 pass / 0 fail | tests 9 / pass 9 / fail 0 | `c-2-library-contract.json` |
| 7 | 架构护栏 | `node tools/gates/check-blocks.mjs --root . --json` | ✅ 0 violations | violations 0 / files 0（14 条规则全绿） | `c-2-blocks.json` |
| 8 | overlay Electron 自证 | `electron tools/live/overlay-selfcheck.js` | ✅ 37 pass / 0 fail / **1 skipped** | 38 项断言；holdMs **60000**、samples **61**，bounds 逐位不变；rogue 子进程 **0** | `c-2-overlay-selfcheck.json` |

### 2.1 overlay 自证明细（摘自证据 JSON）

- 窗口选项（静态源码 + 运行时可回读项双证据）：`transparent:true`、`frame:false`、`focusable:false`、`skipTaskbar:true`、`hasShadow:false`、`showInactive()`、`setAlwaysOnTop(true,'screen-saver')` 全部 pass。
- 不抢焦点：`focus-not-stolen` → `focusedBeforeShow=false`、`focusedAfterShow=false`、`overlayFocusable=false`（show 前后主窗 `isFocused()` 不变）。
- 置顶：`always-on-top-screen-saver` → `alwaysOnTop=true`；`getAlwaysOnTopLevel()` 在本机 Windows 回读 `null`，层级由静态源码断言佐证（见 §7）。
- 穿透：`click-through-ledger` 状态广播记账；`click-through-ignore-spy` 记录 `setIgnoreMouseEvents` 三次调用 `{flag:false,forward:false}` → `{flag:true,forward:false}` → `{flag:false,forward:false}`，穿透态确认。
- 字号：`font-sub-formula` trail **54** 条；`font-clamp-max-72`（main 72 / sub 65，再 +2 钳回 72）、`font-clamp-min-14`（main 14 / sub 12，再 −2 钳回 14）；sub 全程 `max(12, main−7)`。
- 回底部布局：`move-to-bottom-layout` → workArea `{1600×1000}`，bounds `x=160, y=881, w=1280, h=79`，与公式期望值逐位一致（底部居中、margin 40、宽度 `min(1600×0.8, 1600−40)=1280`）。
- 持久化：`state-persisted-atomic` → 临时状态文件落盘 `{fontMain:14, clickThrough:false, bounds:null}`；临时根 `%TEMP%\vt-overlay-selfcheck-JCvKSB\`，未碰生产 `data\`。
- 稳定性：`bounds-stable-hold` → 60000ms 内 61 个样本，首末 bounds 逐位相同。
- 子进程：`no-new-child-process` → 新增进程仅 electron.exe / powershell.exe（探针自身），`rogue: []`（无 python/ffmpeg/node 等游离子进程）。

## 3. 实现口径（对齐冻结附录）

### 3.1 shared 契约（A.1 / A.2–A.8）

- `live-contract.ts` 通道字面量单点定义，main / preload / features 只引用常量，不手写通道字符串。
- `types.ts` 追加 35 个类型，字段名与可选性照抄附录：`LiveSourceKind / LiveRouterState / LiveBackend / LiveLogLevel / LiveErrorCode / LiveServiceError / LiveCue / LiveBusStats / LiveRouterStats / LiveVadStats / LiveLocalStats / LiveCloudStats / LiveCalibStats / LiveSinksStats / LiveStats / LiveStatus / LiveConfigSnapshot / LiveOp / LiveCommandAction / LiveStartResult / LiveStopResult / LiveConfigGetResult / LiveConfigSetResult / LiveSwitchSourceResult / LiveQuitResult / LiveOpResult / LiveCommandResult / LiveApi / LiveStateEvent / LiveCuesEvent / LiveLogEntry / LiveLogEvent / OverlayBounds / OverlayState / OverlayApi`。
- 信封形状：`{ ok:true; status:'ok'; error:null; result:LiveOpResult }` | `{ ok:false; status:'failed'|'timeout'|'canceled'; error:LiveServiceError }`；7 个 op 与 A.6 联合一致。
- 事件 payload：`LiveStateEvent{type,seq,ts,status}`、`LiveCuesEvent{type,seq,ts,cues,newest}`、`LiveLogEntry{seq,ts,level,message}`、`LiveLogEvent{type,seq,ts,scope:'live',level,message}`。

### 3.2 daemon 客户端（D-2 范式，参照 pipeline-daemon）

- **懒启动**：`configureLiveDaemon` 只装配依赖（三平面转发、诊断日志），不预 spawn；首次 `live:command` 才拉起进程；命令失败返回失败信封，不阻塞窗口。
- **requestId 关联**：响应帧按 `requestId` 一一配对；迟到 / 超期响应挂入超时失败信封，不串号。
- **seq 水位去重**：state / cues / log 三平面各自维护 seq 水位，乱序与过期帧丢弃；新 transport 周期复位水位。
- **崩溃重启预算**：`LIVE_RESTART_LIMIT = 3`；supervisor 侧计数，daemon 自身不重启；超预算进入 `failed` 终态。
- **quit 收口**：quit 帧 → stdin EOF → `LIVE_QUIT_GRACE_MS = 1500` 宽限 → `killProcessTree`（Qt 教训：不 terminate 临时目录删不掉）；与 pipeline daemon 相互独立，并行收口后退出进程。
- **argv 白名单**：`FORBIDDEN_PROD_FLAGS = ['--fake-asr', '--fixture-wav', '--allow-prod-config']`；非测试隔离 launch 启动前 `assertProductionArgvAllowed` 拦截；测试隔离只能经显式注入的 `testIsolation` 标记放行。
- **解释器解析**：优先工程捆绑 `tools/python/python.exe`（Windows）/ `python3`（POSIX），不存在时退回 PATH `python` / `python3`；选中的实际解释器路径记入日志 / 证据；`VT_PYTHON_EXE` 可显式覆盖。不混用 PATH 上无 soundcard 的裸 python 3.13。
- **诚实降级（D-4）**：daemon 未就绪、ASR 不可用、后端不可用均落到错误信封与日志平面；错误码含 `asr-unavailable` / `backend-unavailable`；不伪造 ready、不内置演示数据。TS 侧不重写 ASR / 分段 / 校准，语义一律以 Python daemon 为准。
- 常量：`LIVE_READY_TIMEOUT_MS = 15000`、`LIVE_REQUEST_TIMEOUT_MS = 15000`、`LIVE_SERVICE_ENTRY_ENV = 'VT_LIVE_SERVICE_ENTRY'`。

### 3.3 overlay 管理器（D-3 / D-5 / R-7）

- **窗口六参数 + 无阴影**：`transparent:true, frame:false, focusable:false, skipTaskbar:true, alwaysOnTop:'screen-saver', hasShadow:false`；`showInactive()` 显示；`close` 只 `hide()`（窗口生命周期归主进程）。
- **懒创建**：首显前不建窗；`ensureWindow()` 首次 `show()` 时构造；退出 `dispose()` 销毁窗口、清监听、释放单例，不留进程。
- **穿透**：默认 `clickThrough=false`；`setIgnoreMouseEvents(clickThrough, { forward:false })`；穿透开启后滚轮 / 拖拽 / 右键全部失效（Qt 同语义，不是 bug）；穿透状态主进程记账并随 `overlay:state` 广播（Electron 33 无 `isIgnoreMouseEvents()` getter，不能回读）。
- **字号**：滚轮 / 菜单 ±2（`OVERLAY_FONT_STEP = 2`）；main 钳 **14–72**；`sub = max(12, main−7)`；`history = max(12, sub−6)`；默认 main 32 / sub 25。
- **布局**：显示时按 `screen.getCursorScreenPoint()` 所在 display 的 `workArea` 底部居中，`margin 40`；宽度 `min(workArea.width×0.8, workArea.width−40)`（比例钳 0.3–1）；拖动后经 `move` 事件记录 bounds（`suppressMovePersist` 抑制程序化定位期间的误记），200ms 节流落盘；「回到屏幕底部」= 清 bounds 回默认布局（R-7：TS 裁决持久化 bounds 并重启恢复，属相对 Qt 的新增能力）。
- **右键菜单**：回到屏幕底部 / 鼠标穿透（checkbox）/ 字号 +2 / 字号 −2 / 隐藏；非穿透态可用。
- **状态持久化**：`data/live_overlay.json`（主进程单写，渲染层不可直接落盘）；原子写 `mkdirSync` → 写 `.tmp` → `renameSync`；路径解析顺序：`VT_OVERLAY_STATE_FILE` 环境变量覆盖 → `VT_DATA_ROOT/data/` → userData `data/` → cwd `data/`；缺文件 / 坏 JSON 回落默认值；**不动 settings schema**。

### 3.4 IPC 接线与 preload 桥

- `live:command` 为唯一业务 invoke 通道，handler 只转 daemon 门面 `liveCommand(action)`，不做参数重校验之外的业务判断；`live:state / live:cues / live:log` 为独立事件平面，不进 `IpcContract` / `IpcEventContract`，不计业务通道。
- overlay 平面：5 个单向 send（`overlay:show / hide / set-click-through / set-font-size / move-to-bottom`）+ 1 个状态广播 `overlay:state`；同 `win:` / `player:rect` 窗口平面口径，不计入 35 业务通道。
- `registerOverlayIpc()` 五个回调内每次调用 `getLiveOverlay()` 懒解析当前单例：`configureLiveOverlay()` 可能在 IPC 注册之后才注入带日志依赖的单例，闭包不得提前捕获旧实例（否则命令走旧实例、广播订阅挂新实例，探针收不到 `overlay:state`）。
- preload：`window.api.live = { liveCommand }`（A.9 嵌套形状，其余功能保持扁平 `api.*`）；`window.liveControls`（`show/hide/setClickThrough/setFontSize/getState/onState`）；`window.livePlane`（`onLiveState/onLiveCues/onLiveLog`）。
- `getState()` 同步返回 preload 侧缓存；缓存由 `overlay:state` 事件刷新，监听在 preload 初始化时即挂载（不要求页面先调 `onState`）；主进程 `did-finish-load` 后先推一帧。**未为此新增第 6 个 overlay 通道**。

### 3.5 overlay 渲染入口（R-2 / R-6 / D-5）

- 独立 HTML 入口 `overlay.html`，独立 JS/CSS 包；不引入主应用 base.css / tokens.css / React 树，样式隔离。
- 三行派生（`composition.ts` 纯函数）：
  - history：连接符逐字 `"  ·  "`（两空格 + 中点 + 两空格，R-2）；**排除最新终版后**取最近 **2** 条终版（R-6）；截 **160** 字；
  - main 为空退回 sub；sub 与 main 相同则隐藏 sub；
  - degraded 时 main 用 `#FFB86C`；
  - 颜色：bg `#101010`、fg_main `#FFFFFF`、fg_sub `#9CDCFE`、fg_degraded `#FFB86C`；history 固定半透明白 `rgba(255,255,255,0.47)`；alpha 默认 **0.88**，钳 **0.3–1**；
  - 字号：默认 main 32 / sub 25 / history `max(12, sub−6)`；窗口背景全透明。
- 渲染入口：`onState` / `onLiveCues` 触发 `render()`；滚轮 `deltaY<0` → +2，否则 −2；穿透态滚轮事件根本收不到（Qt 同语义）。

## 4. 冻结附录偏离与显式说明

| # | 点 | 冻结 / 任务书口径 | 本实现 | 理由与处置 |
|---:|---|---|---|---|
| 1 | daemon 三平面订阅接口 | 附录 A.8 只定义 overlay 平面；未规定 daemon 三平面的 preload 桥形状 | 参照 `PipelineControlsApi` 范式新增 `LivePlaneControlsApi`，暴露 `window.livePlane`（`onLiveState/onLiveCues/onLiveLog`） | ADR D-4 要求页面由 `live:state/cues/log` 真实事件驱动；pipeline 已有同款独立平面订阅范式。类型在 `types.ts` 标注为 TS 新增，未改动 A.2–A.8 既有字段 |
| 2 | 穿透 `forward` 标志 | D-3 冻结 `setIgnoreMouseEvents(true, { forward:false })`；任务书 §4 写 `{forward:true}` | 按冻结 ADR 取 **`forward:false`**（两处调用点 + 探针 spy 断言均为 false） | 冻结物标注「只读，逐字实现」，D-3 优先于任务书措辞。`forward` 仅控制 hover 事件是否转发底层窗口；两种取值均阻断滚轮 / 拖拽 / 右键，核心语义不变 |
| 3 | `overlay:move-to-bottom` 归属 | A.8 `OverlayApi` preload 方法集为 show/hide/setClickThrough/setFontSize/getState/onState，不含回底部 | 该动作只经主进程右键菜单与 `overlay:move-to-bottom` send 平面使用；未挂到 `window.liveControls` 方法集 | 与 A.8 方法清单保持一致；自证脚本在主进程侧 `ipcMain.emit('overlay:move-to-bottom')` 触发验证 |
| 4 | 重启后字号 / bounds 恢复 | D-3 验收：拖动后记录 bounds，重启恢复 | 覆盖口径为：静态源码断言（`restorePersisted` 读 `parsed.fontMain / clickThrough / bounds`）+ 原子写落盘文件证据；**未做跨进程二次启动恢复实测** | bundle 未导出 `resetLiveOverlayForTest` / `getLiveOverlay` 供进程内构造第二实例；单进程探针无法拉起第二实例比对。恢复逻辑路径已在源码与落盘 JSON 上验证，跨进程启动留待集成阶段补测 |
| 5 | overlay alpha 取值来源 | D-5：alpha 默认 0.88，钳 0.3–1 | 默认 0.88 与钳制函数 `clampAlpha` 在位；`config.ui.alpha` 热更新值尚未从 daemon 配置快照接入 overlay | 默认视觉口径已满足；配置段 alpha 下发属 daemon→overlay 后续接线，不影响本轮冻结的默认色板与钳制区间 |

## 5. skipped 项与替代证据

- **`click-through-blocks-wheel`（1 skipped）**：本机 Electron 33.4.11 / CDP 构建下 `Input.dispatchWheelEvent` 返回 "wasn't found"，CDP 滚轮注入不可用；探针 `cdpAvailable=false`，该项降级 skipped，未放宽为 pass。
- 替代证据（双重）：
  1. 主进程记账：穿透开关经 `overlay:state` 广播，`click-through-ledger` 确认穿透态 `clickThrough=true`；
  2. 调用 spy：`setIgnoreMouseEvents` 三次调用被记录 flag/forward，`click-through-ignore-spy` 确认穿透态 `flag:true`；
  3. 输入探针：`webContents before-input-event` 计数，穿透态 `wheel=0 / mouseDown=0 / contextMenu=0`（探针字段已记入证据 JSON）。
- 穿透时滚轮字号不可用为 Qt 同语义（全窗无输入）；`overlay:set-font-size` 通道与右键菜单在非穿透态仍可用。

## 6. 边界与未触碰项

- **未触碰**：`src/renderer/src/features/live/**`（C-3 产物）、`src/renderer/src/app/feature-manifest.ts`；settings schema 零改动；既有 34 通道语义未改；pipeline / player / win 平面未动；未写任何 Python 引擎文件（VAD / 分段 / 校准 / 路由全部复用 Python daemon 实现）。
- **隔离**：状态文件 / 数据根一律临时路径（`%TEMP%\vt-overlay-selfcheck-*`）；生产 `data\` 只读；未联网、未装包。
- 门禁先行：所有新增 / 修改的 `.js / .mjs` 先过 `test:syntax` 再往下；TS 改动过 `typecheck` 0 错。

## 7. 已知限制（如实记录）

- 本机无真实 ASR 引擎与云端后端（禁联网）；daemon 未就绪 / 后端不可用路径以错误信封覆盖，不伪造 ready。本轮 overlay 自证不拉起真实 daemon 业务流，只验证窗口 / 穿透 / 字号 / 布局 / 持久化 / 稳定性 / 进程收口。
- Electron 33 API 勘误：无 `isTransparent()`、无 `isIgnoreMouseEvents()` getter；透明性靠窗口选项静态断言 + 选项回读证明，穿透状态主进程记账广播。`getAlwaysOnTopLevel()` 在本机 Windows 回读 `null`，`screen-saver` 层级由 `setAlwaysOnTop(true,'screen-saver')` 静态源码断言佐证。
- 捆绑解释器 `tools/python/python.exe` 存在时优先使用；缺失时退回 PATH `python`，实际 argv 记入日志 / 证据；PATH 裸 python 3.13 无 soundcard，不与捆绑解释器混用。

## 8. 复现命令（Windows + PowerShell 7）

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
npm run test:syntax
npm run typecheck
npm run build
npm run test:ipc
npm run test:subtitle:contract
npm run test:library:contract
node tools/gates/check-blocks.mjs --root . --json
# overlay 自证（默认 60s 稳观窗口；调试可用 $env:VT_OVERLAY_SELFCHECK_HOLD_MS='2000' 缩短）
npx electron tools/live/overlay-selfcheck.js
```

证据目录：`docs/round9/logs/c-2-syntax.json`、`c-2-typecheck.json`、`c-2-build.json`、`c-2-ipc.json`、`c-2-subtitle-contract.json`、`c-2-library-contract.json`、`c-2-blocks.json`、`c-2-overlay-selfcheck.json`。
