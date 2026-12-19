# I7 ADR：实时字幕 + 悬浮窗（live）架构冻结

- 日期：2026-11-30；轮次：Round9（冻结包，不写产品代码）。
- 范围：Python live 服务常驻 daemon 化、TS 主进程守护与悬浮窗、`features/live` 页面积木；事件平面与 overlay 独立平面。
- 证据：`docs/round9/live-inventory.md`（77 条盘点，逐条 `文件:行号`）；`contracts/live-service.schema.json`。
- 源码基线：Python `D:\Agent Work\软件开发\视频工具箱`；TS `D:\Agent Work\软件开发\视频工具箱-TypeScript`。
- 本机事实：soundcard 未安装；`tools/live_engine` 不存在；外网禁止；测试数据根一律 `%TEMP%`；生产 `data/live_config.json` 只读。

## 1. 背景与源码事实（裁决前提）

1. Python `features/live/feature.py` 是长生命周期服务，`cli=()` 刻意不注册 agent_cli；`LiveService` 内部为采集线程 + 分发线程 + `ThreadPoolExecutor`，`_push` 发 `{type, t, state, stats, ...}` 事件。
2. `service.py` 对外方法：`is_running / start / switch_source / stop / apply_hot_update / srt_path / stats`；事件 kind 七种：`started / cues / error / drop / stopped / config / source_switched`。
3. `overlay.py` 是独立 `QWidget` 置顶窗；三行 history/main/sub；滚轮 + 右键菜单调字号；穿透走 `WindowTransparentForInput`；状态随 `LiveConfig.ui` 热更新持久化。
4. TS 侧既有范式：业务 invoke 通道 34 个（`ipc-contract.ts`）；独立事件平面 `pipeline:state / pipeline:log`、`player:state`、`win:*` 不计业务通道；daemon 客户端范式见 `src/main/services/pipeline-daemon.ts`。
5. 本机不可验证项：loopback/mic 采集、真实云端 ASR/翻译、本地 crispasr 引擎；冻结期只规定诚实降级，不伪造 ready。

## 2. 既定裁决（D-1 … D-7）

### D-1 通道平面：1 个业务通道 + 3 个独立事件平面 + overlay 独立窗口平面

**裁决**

- 业务通道：新增 `live:command`（invoke），业务通道计数 **34 → 35**。请求信封 `{ requestId, op, params }`，响应信封 `{ ok, result } | { ok:false, error:{ code, message } }`。
- 事件平面（独立于 `IpcEventContract`，同 `pipeline:state / pipeline:log` 口径，不计业务通道）：
  - `live:state`：运行态 / status 快照（started / stopped / source_switched / config 合并视图）；
  - `live:cues`：字幕帧（终版 + interim 混合快照，带 newest seq）；
  - `live:log`：日志帧。
- 悬浮窗控制 `overlay:show / overlay:hide / overlay:set-click-through / overlay:set-font-size / overlay:move-to-bottom / overlay:state` 走独立窗口平面（同 `win:* / player:rect` 口径，不计业务通道，不进 `IpcEventContract`）。
- 执法点共 6 处（实现包逐条改，本包不动）：
  1. `src/shared/ipc-contract.ts`：`IPC_CHANNELS`、`FEATURE_IPC_CHANNELS`、`PRELOAD_INVOKE_CHANNELS`、`IPC_CHANNEL_LIST`、注释计数 34→35；
  2. `tools/settings/ipc-contract.test.ts`：34 计数断言、preload 方法数、归属表、白名单常量扫描；
  3. `tools/subtitle/contract.test.ts`：channels / Set / owned 34→35 断言；
  4. `src/shared/types.ts`：追加 `LiveApi / LiveCommandAction / LiveCommandResult / LiveStateEvent / LiveCuesEvent / LiveLogEvent / OverlayApi / OverlayState` 及相关值类型；
  5. `src/preload/index.ts`：`window.api.live` 桥接 + `window.liveControls` 独立平面暴露；
  6. `src/renderer/src/env.d.ts`：`window.api.live` 与 `window.liveControls` 类型声明。

**理由**：单业务通道收束全部 7 个 op（对齐 `pipeline:command` 一通道多 op 范式），事件与日志走独立平面避免污染 invoke 白名单；overlay 是置顶窗而非主窗控件，控制面与状态面都属窗口平面，与播放器 rect/state 同口径。

**与 Qt 的偏差**：Qt 页面经 `ServiceQueue` 直连 `LiveService` 信号；TS 侧必须经 daemon 行分隔 JSON 信封中转，事件按平面拆分；Qt 无 IPC 通道概念。

**验收点**

- 业务通道恰好 35 个，`live:command` 归属 `live` 功能；三个 `live:*` 事件通道与 `overlay:*` 不出现在业务通道白名单与归属表；
- preload 不暴露 `ipcRenderer / fs / child_process`；每个 invoke 走白名单常量；
- 门禁 `tools/settings/ipc-contract.test.ts`、`tools/subtitle/contract.test.ts` 通道计数与归属断言全绿；
- 附录 A 类型在主进程包与页面包之间逐字一致，两侧不得自行扩字段。

### D-2 Python：新增 `_live_daemon.py` + `_live_cli.py`，包装 `LiveService`，不 import Qt

**裁决**

- 新增 `src/features/_live_daemon.py`（daemon 进程主体，包装 `features.live.service.LiveService`）与 `src/features/_live_cli.py`（CLI 入口，行分隔 stdin/stdout JSON、显式 UTF-8）。
- daemon **不 import `features/live/page.py` / `overlay.py` 等任何 QtWidgets 层**；`LiveService` 本身无 Qt 依赖（信号为可选 shim 口径，对齐 `service.py:17-20`）。
- 冻结 7 个 op：`live.start / live.stop / live.status / live.config.get / live.config.set / live.switchSource / live.quit`。
- 沿用 `_pipeline_daemon.py` 范式：`requestId` 请求关联、`seq` 丢过期帧、崩溃重启预算、quit 宽限 + `killProcessTree`、spawn 前产品 argv 白名单。
- 测试旗标 `--fake-asr`、`--fixture-wav` 只能由测试显式传入；产品 argv 永不含；prod 数据根与测试旗标共存即拒绝启动（口径对齐 pipeline daemon `refuse-prod-state`）。
- **不重写 `features/live/*.py`**：VAD、后端路由、sinks、音源工厂、校准适配全部复用现有实现；daemon 只做信封映射与进程托管。

**理由**：`LiveService` 已是线程化长生命周期服务（采集 + 分发 + 线程池），与 pipeline `Pipeline` 同型，可被常驻 daemon 直接包装；既有 daemon 范式在 Round8 已验证（重启预算 / 宽限 / 进程树清理 / argv 白名单），直接沿用成本最低。

**与 Qt 的偏差**：Qt 进程内直调服务方法；daemon 化后方法调用变为 stdin/stdout JSON 请求-响应，事件为推送帧；`feature.py` 的页面装配逻辑不进入 daemon。

**验收点**

- daemon 冷启动不 import PySide6 / shiboken6（模块清单快照为证）；
- 7 op 每个都有合法请求/响应示例且过 schema；未知 op / 坏参数返回 `invalid-request`，不崩进程；
- `requestId` 一一对应；响应迟到或进程崩溃时主进程按重启预算重建，不向页面伪造成功；
- 产品 argv 不含 `--fake-asr` / `--fixture-wav`；测试数据根指向 `%TEMP%`；
- 生产 `data/live_config.json` 指纹在实现包前后逐位一致。

### D-3 Overlay：独立顶层 BrowserWindow，状态独立持久化到 `data/live_overlay.json`

**裁决**

- 悬浮窗为独立顶层 `BrowserWindow`（非主窗挖洞 / 非主窗内嵌组件）：`transparent: true, frame: false, focusable: false, skipTaskbar: true, alwaysOnTop: 'screen-saver', showInactive()`，无阴影；不抢焦点、不进任务栏。
- 默认 `clickThrough = false`（与 Qt 一致）；开启穿透后 `setIgnoreMouseEvents(true, { forward: false })` 全窗无输入；**穿透时滚轮字号不可用**（Qt 同语义：无输入）；页面与右键菜单均可切回。
- 字号：滚轮 / 菜单 ±2；main 钳制 **14–72**；`sub = max(12, main − 7)`；history = `max(12, sub − 6)`。
- 布局：显示时按光标所在 display 底部居中，margin 40；宽度比 `width_ratio`（默认 0.8，钳 0.3–1），且 ≤ 屏宽 − 40；拖动后记录 `bounds`，重启恢复；保留「回到屏幕底部」动作。
- 字号 / 位置 / 穿透状态独立存 `data/live_overlay.json`（主进程单写，渲染层不可直接落盘）；**不动 settings schema**。

**理由**：置顶透明窗必须脱离主窗生命周期，才能在主窗失焦 / 切页时保持可见；独立窗参数集合与 `overlay.py:36-41` 的 Qt 标志一一映射。状态独立文件避免把悬浮窗临时态混入全局设置 schema，也避免改既有 settings 契约。

**与 Qt 的偏差（记录在案）**

- Qt 把字号 / 穿透 / 位置尺寸写进 `live_config.ui` 段（`overlay.py:168,201` 经 `hot_update` 落 `live_config.json`）；TS 改存独立 `data/live_overlay.json`，`live_config.json` 的 `ui` 段只作首启默认值来源。
- Qt 拖动后只持久化 `width_px/height_px`，不存拖动后的 x/y，重启回底部（`overlay.py:151-164`）；TS 裁决持久化 `bounds` 并重启恢复，属**新增能力**，非 parity 缺陷。
- Qt 右键菜单在窗内呼出；TS 悬浮窗渲染页实现同名菜单，非穿透态可用。

**验收点**

- 窗口六参数与无阴影设置逐项核对；首次显示不激活主窗；
- 穿透开关双向同步；穿透态下滚轮 / 菜单 / 拖拽全部不响应；关闭穿透后输入恢复；
- 字号三步公式与钳制边界（14 / 72）单测覆盖；
- `live_overlay.json` 由主进程单写；缺文件时回落到默认值；settings schema 零改动；
- 底部居中公式、margin 40、宽度上限屏宽−40 有单测；多屏定位取光标所在屏。

### D-4 页面：`features/live` 积木，全真实事件驱动，不 mock

**裁决**

- 页面积木目录 `src/renderer/src/features/live/`（`page.tsx / api.ts / components/ / hooks/ / feature.json`），`page.tsx` ≤ **600** 行；通道名只出现在 `api.ts` / 共享契约，页面组件不直接读 `window.api`。
- 控件清单（对齐盘点 `§1`）：音源 loopback/mic/wav、设备枚举 / 刷新、WAV 选择、calib mode 下拉、SRT 只读勾选、开始 / 停止、显示 / 隐藏悬浮窗、打开输出目录、状态 + stats + SRT 路径、300 条字幕表、日志面板。
- 全部由 `live:state / live:cues / live:log` 真实事件驱动；桥缺失或事件流不可用时如实提示「事件流不可用 / 服务不可用」，不伪造 ready、不内置演示数据。
- 设备枚举失败、soundcard 缺失、ASR / 引擎不可用均落到错误信封与日志面板，页面保持可交互的降级态。

**理由**：沿用 Round8 积木边界（`_template` 与 pipeline 积木口径）；页面只消费冻结接口，主进程 daemon 客户端与悬浮窗服务可并行实现。

**与 Qt 的偏差**：Qt 页面 `QTimer 80ms` 轮询队列；TS 为事件订阅推送，不复刻轮询节奏（口径：事件不丢、积压有界、乱序帧按 seq 丢弃）。

**验收点**

- 积木 `feature.json` 声明 `live:command` 服务；页面无硬编码通道字符串；
- 300 条字幕上限、seq 幂等 upsert、自动滚底在页面层可验；
- 断桥 / daemon 未启动 / 后端不可用三种降级路径均有可见提示，无静态演示字幕；
- `page.tsx` 行数 ≤ 600（以实现包门禁脚本口径为准）。

### D-5 视觉 parity：三行 history / main / sub 与配色字号

**裁决**（数值以 `overlay.py` 与生产 `live_config.json` 为准）

- 三行：history（上）/ main（中）/ sub（下），居中、自动换行。
- history：半透明 `rgba(255,255,255,120)`；取**排除最新终版后**最近 `history_lines`（默认 2）条，以 `"  ·  "` 连接，截 **160** 字（连接符与条数口径见 §3 R-6）。
- main 为空则退回 sub 文本；sub 为空或与 main 相同则隐藏 sub 行。
- degraded 时 main 用 `#FFB86C`；否则 `fg_main #FFFFFF`；sub `fg_sub #9CDCFE`。
- 默认字号：main **32** / sub **25** / history = `max(12, sub − 6)`；alpha **0.88**，钳制 **0.3–1**；背景 `#101010`；圆角 12px。

**理由**：直接冻结 Qt 现有观感数值，避免实现包各自调色；history 截断与回退规则是可读性关键，必须逐字对齐。

**与 Qt 的偏差**：无（除 R-6 条数 / 连接符表述修正外，数值与源码一致）。

**验收点**

- 三行显隐规则（main 空退回 sub、sub==main 隐藏、history 空隐藏）逐规则单测；
- 160 字截断、连接符、history 条数与源码一致；
- 降级色 / 默认字号 / alpha 钳制边界有断言；
- 截图 2720×1800 存 `docs/round9/shots/`，视觉对照 Qt 基线。

### D-6 报告与文档落盘位置

**裁决**

- 文档：`docs/round9/live-inventory.md`、`docs/round9/live-adr.md`、`docs/round9/c-0-report.md`。
- 契约：`contracts/live-service.schema.json`（与 `pipeline-service.schema.json` 并列）。
- 日志：`docs/round9/logs/*.json`（基线指纹 `baseline-before.json` 勿改动；自检指纹 / 计数另立文件）。
- 截图：2720×1800 存 `docs/round9/shots/`（实现包产物；本冻结包不出截图）。

**理由**：沿用 Round8 `b-0/b-1/b-2` 文档-契约-报告三件套体例，第三方可按同口径复算数字。

**与 Qt 的偏差**：无。

**验收点**：四件交付物路径与命名与裁决一致；报告内数字口径写明，可被脚本复算。

### D-7 保护清单：学习库零写入、真实外网禁止、引擎冻结文件不改

**裁决**

- 学习库 / 既有产品代码零写入：本包只写 `docs/round9/` 文档与 logs、`contracts/live-service.schema.json`（新建）；禁止修改任何 `.py / .ts / .tsx` 与既有 `.json`。
- 真实外网禁止：云端 ASR / 翻译链路在冻结与本机验收期不发起真实请求；降级语义 `asr-unavailable / backend-unavailable` 必须可被页面与日志如实呈现。
- 引擎冻结文件不改：`subtitle_editor_core.py`、`features/_media_service.py`、`calib_core/**`、`features/pipeline/pipeline.py`、`features/library/page.py`、`features/library/media_registry.py`。
- 测试一律 `%TEMP%` 数据根；生产 `data/` 目录只读。

**理由**：冻结包不产生产品行为；保护清单防止实现期误改既有稳定链路与生产状态。

**与 Qt 的偏差**：无。

**验收点**

- 实现包开工前后 `src/` 与生产 `data/` 树指纹比对 `treeDiffs = 0`（冻结清单内文件除外）；
- 降级错误码 `asr-unavailable / backend-unavailable` 在 schema 枚举内；
- 冻结文件清单在门禁脚本中列为只读断言目标。

## 3. 裁决修正（与源码事实冲突处，以源码为准）

> 本节记录任务书既定裁决与源码不一致之处；不为自洽修改 Python 源，实现包按源码口径落地。

| 编号 | 任务书 / 既定裁决表述 | 源码事实（证据） | 修正后口径 |
|---|---|---|---|
| R-1 | 事件 kind 枚举：`started / cues / error / drop / config / source_switched`（6 种） | `service.py:250` 与 `:285` 还推送 `stopped`；页面 `page.py:328-329` 显式处理 `stopped` | schema 事件枚举补 **`stopped`**；`live:state` 终态帧与附录 A 事件类型保留该 kind |
| R-2 | history 连接符写作「 · 」 | `overlay.py:112` 实际为 `"  ·  "`（两空格 + 中点 + 两空格） | 连接符逐字 `"  ·  "` |
| R-6 | history「取最近 2 条」 | `overlay.py:110` 为 `cues[::-1][1:1+history_lines]`：**跳过最新 1 条**后取 2 条 | history = 排除最新终版后取最近 `history_lines` 条；最新一条只进 main/sub |
| R-7 | 「拖动后记 bounds 重启恢复」作为 parity 项 | Qt `overlay.py` 拖动后只持久化 `width_px/height_px`（`hot_update` ui 段），不存 x/y，重启回底部 | bounds 持久化是 TS **新增能力**（D-3 偏差），不计入 Qt parity 缺口；验收以 D-3 裁决为准 |
| R-8 | `live.start` params 含 `wav` | 源码 `start(source_kind, device)`，WAV 路径经 `apply_hot_update({"source.wav": ...})` 先行写入（`page.py:250-251`） | daemon 侧 `start.params.wav` 为便利形：收到后先落 `source.wav` 配置再启动；与源码语义等价，不新增服务方法 |
| R-9 | 任务书写穿透 `setIgnoreMouseEvents(true,{forward:true})`；`overlay:move-to-bottom` 被视作 overlay 控制面方法 | D-3 冻结穿透为 `setIgnoreMouseEvents(true,{forward:false})`；「回到屏幕底部」是窗口位置动作，不属 A.8 `OverlayApi` preload 方法集 | 穿透以 **D-3 冻结为准取 `forward:false`**：`forward` 仅控制 hover 事件是否转发底层窗口，false / true 均阻断滚轮 / 拖拽 / 右键，核心输入语义不变；`overlay:move-to-bottom` 只作主进程右键菜单 + 单向 send 平面，不挂进 `window.liveControls` |

复核无冲突项：config 十二段（engine/audio/queue/source/backend/asr/translate/calib/state/sinks/srt/ui）与 `config.py:11-23` `SECTIONS` 一致；7 个 op 与 `service.py` 对外方法一一对应；字号 / 配色 / 布局数值与 `overlay.py`、`live_config.json` 一致。

## 4. 备选方案（未采纳）

| 方案 | 未采纳理由 |
|---|---|
| 悬浮窗嵌主窗挖洞 / 组件化 | 主窗失焦或切页时不可见；置顶透明语义无法保证；与 Qt 独立置顶窗行为不一致（D-3） |
| live 多通道（每 op 一通道） | 通道数膨胀，违背 Round8 单通道多 op 范式；白名单与归属表维护成本高（D-1） |
| TS 侧复刻 VAD / 采集 / 后端路由 | 重写 `features/live/*.py` 既有链路，违反 D-2 / D-7；双实现漂移风险高 |
| 悬浮窗状态写入 settings schema | 污染全局设置契约；临时态与会话绑定，不应进持久化设置表（D-3） |
| 本机用 mock 引擎伪造 ready 演示 | 违反诚实降级原则；掩盖 soundcard / 引擎 / 外网缺失事实（D-4 / D-7） |

## 5. 影响面（实现包并行边界）

- **Python 壳包**：`_live_daemon.py`、`_live_cli.py`；包装 `LiveService`；信封 / 7 op / 事件帧对齐 `contracts/live-service.schema.json`；不动 `features/live/**`。
- **TS 主进程包**：`src/main/services/live-daemon.ts`（守护客户端，对齐 `pipeline-daemon.ts`）、`src/main/services/live-overlay.ts`（置顶窗 + 独立持久化）、`src/main/ipc/features/live.ts`（`live:command` handler）、`src/shared/live-contract.ts`（独立平面常量）；D-1 六处执法点接线。
- **页面 UI 包**：`src/renderer/src/features/live/` 积木；订阅三平面；overlay 渲染页；不碰主进程守护与 daemon 协议细节。
- **冻结不动**：既有 34 通道语义、pipeline / player / win 平面、settings schema、引擎冻结清单。

---

## 附录 A：TS 接口冻结（逐字实现，禁止两侧自由发挥）

> 本附录类型为最终名；主进程包与页面 UI 包按此逐字实现。字段名、可选性、单位（ms / s）、枚举字面量写死。线上 wire 帧字段与 Python dict 同名（snake_case）；TS 内部派生态可用 camelCase，但跨桥边界必须使用下列声明。

### A.1 通道常量（`src/shared/live-contract.ts`）

```ts
/** 业务 invoke 通道（计入 35 通道契约）。 */
export const LIVE_INVOKE_CHANNEL = 'live:command' as const

/** 独立事件平面（不计业务通道，不进 IpcEventContract）。 */
export const LIVE_EVENT_CHANNELS = {
  state: 'live:state',
  cues: 'live:cues',
  log: 'live:log'
} as const

/** 悬浮窗独立窗口平面（同 win: / player:rect 口径，不计业务通道）。 */
export const OVERLAY_SEND_CHANNELS = {
  show: 'overlay:show',
  hide: 'overlay:hide',
  setClickThrough: 'overlay:set-click-through',
  setFontSize: 'overlay:set-font-size',
  moveToBottom: 'overlay:move-to-bottom'
} as const

export const OVERLAY_EVENT_CHANNELS = {
  state: 'overlay:state'
} as const
```

### A.2 基础枚举与值类型

```ts
/** 音源三类（sources/__init__.py 工厂分派键）。 */
export type LiveSourceKind = 'loopback' | 'mic' | 'wav'

/** 路由状态（router.py STATE_CLOUD / LOCAL / PROBING）。 */
export type LiveRouterState = 'CLOUD' | 'LOCAL' | 'PROBING'

/** 后端标记（cue.backend；无后端时为 null）。 */
export type LiveBackend = 'cloud' | 'local' | 'fallback' | null

/** 日志级别（对齐 pipeline:log level 联合）。 */
export type LiveLogLevel = 'dim' | 'info' | 'ok' | 'warn' | 'err'

/** 服务错误码（schema LiveErrorCode 枚举，不多不少）。 */
export type LiveErrorCode =
  | 'invalid-request'
  | 'invalid-source'
  | 'invalid-device'
  | 'wav-not-found'
  | 'asr-unavailable'
  | 'backend-unavailable'
  | 'engine-error'
  | 'already-running'
  | 'timeout'
  | 'internal'

export interface LiveServiceError {
  code: LiveErrorCode
  message: string
  detail: string | null
  retryable: boolean
}
```

### A.3 `LiveCue`（schema Cue，字段同名）

```ts
export interface LiveCue {
  /** 单调递增段序号（丢弃/迟到判定依据）。 */
  seq: number
  /** 译文 / 上行文本；空串表示未产出。 */
  main: string
  /** 原文 / 下行文本。 */
  sub: string
  backend: LiveBackend
  /** 是否降级产出（本地引擎兜底）。 */
  degraded: boolean
  /** 从哪个后端回退而来；无回退为 null。 */
  fallback_from: string | null
  /** 是否 interim 临时稿。 */
  interim: boolean
  /** 段起点，毫秒（音频时钟）。 */
  t0_ms: number
  /** 段时长，毫秒。 */
  duration_ms: number
  /** 入库时刻，epoch 秒。 */
  created: number
}
```

### A.4 统计与状态（`LiveStats` / `LiveStatus`）

```ts
export interface LiveBusStats {
  pending: number
  submitted: number
  processed: number
  dropped_oldest: number
  dropped_stale: number
  stopping: boolean
}

export interface LiveRouterStats {
  state: LiveRouterState
  prefer_cloud: boolean
  no_probe: boolean
  fail_streak: number
  success_streak: number
  local_since: number | null
  cloud_calls: number
  cloud_failures: number
  local_calls: number
  cloud_configured: boolean
  local_configured: boolean
  backend: LiveBackend
  events: number
}

export interface LiveVadStats {
  peak: number
  noise: number
  speaking: boolean
}

export interface LiveLocalStats {
  calls: number
  cues: number
  errors: number
  configured: boolean
  engine_started: boolean
  engine_running: boolean
  start_error: string | null
  [key: string]: unknown
}

export interface LiveCloudStats {
  name: string
  configured: boolean
  model: string
  protocol: string
  url: string
  calls: number
  empty_segments: number
  errors: number
  last_error: string | null
  /** 最近一次云端调用延迟，秒。 */
  last_latency_s: number
  translator: string
  [key: string]: unknown
}

export interface LiveCalibStats {
  enabled: boolean
  mode: string
  normalized: number
  available: boolean
  tables_compiled: number
  error: string | null
}

export interface LiveSinksStats {
  sinks: Array<{ name: string; records: number }>
}

export interface LiveStats {
  running: boolean
  router: LiveRouterStats
  bus: LiveBusStats
  source: Record<string, unknown> & { name: string }
  vad: LiveVadStats
  local: LiveLocalStats
  cloud: LiveCloudStats
  calib: LiveCalibStats
  sinks: LiveSinksStats
  srt: { path: string; records: number }
  asr_configured: boolean
  local_configured: boolean
  segments_produced: number
  /** 进程 uptime，秒。 */
  uptime_s: number
  last_error: string | null
}

/** `live.status` / 各 op 结果内带回的状态快照。 */
export interface LiveStatus {
  running: boolean
  state: LiveRouterState
  stats: LiveStats
  /** SRT 产物绝对路径；未产出为空串。 */
  srt_path: string
}
```

### A.5 配置快照（`LiveConfigSnapshot`，十二段）

```ts
export interface LiveConfigSnapshot {
  engine: {
    exe: string
    model_dir: string
    model: string
    backend: string
    host: string
    port: number
    threads: number
    target_lang: string
    ask: string
    max_tokens: number
    response_format: string
    startup_timeout_s: number
    request_timeout_s: number
    preload: boolean
  }
  audio: {
    sample_rate: number
    frame_ms: number
    gain: number
    vad_min_rms: number
    noise_ratio: number
    silence_ms: number
    interim_enabled: boolean
    interim_interval_ms: number
    min_speech_ms: number
    max_segment_ms: number
    preroll_ms: number
  }
  queue: { max_pending: number; stale_s: number }
  source: { type: LiveSourceKind; device: string; wav: string; realtime: boolean; loop: boolean }
  backend: { cloud_workers: number; local_workers: number }
  asr: { protocol: string; native_path: string; model: string; timeout_s: number; retries: number }
  translate: {
    protocol: string
    enabled: boolean
    endpoint: string
    target_lang: string
    zh_code: string
    en_code: string
    timeout_s: number
    retries: number
  }
  calib: { enabled: boolean; mode: string; extra_terms: Record<string, string> }
  state: {
    fail_threshold: number
    local_min_hold_s: number
    probe_interval_s: number
    recover_success: number
    no_probe_status: number[]
  }
  sinks: { console: boolean; text_files: boolean; jsonl: boolean; srt: boolean; text_dir: string }
  srt: { enabled: boolean; bilingual: boolean; min_duration_ms: number; filename: string }
  ui: {
    enabled: boolean
    font: string
    size_main: number
    size_sub: number
    alpha: number
    click_through: boolean
    position: string
    margin_px: number
    width_ratio: number
    history_lines: number
    bg: string
    fg_main: string
    fg_sub: string
    fg_degraded: string
    width_px: number
    height_px: number
  }
}
```

### A.6 命令动作联合与 op 结果

```ts
export type LiveOp =
  | 'live.start'
  | 'live.stop'
  | 'live.status'
  | 'live.config.get'
  | 'live.config.set'
  | 'live.switchSource'
  | 'live.quit'

export type LiveCommandAction =
  | { op: 'live.start'; params?: { source?: LiveSourceKind; device?: string; wav?: string } }
  | { op: 'live.stop'; params?: { drain?: boolean } }
  | { op: 'live.status' }
  | { op: 'live.config.get' }
  | { op: 'live.config.set'; params: { patch: Record<string, unknown> } }
  | { op: 'live.switchSource'; params: { source: LiveSourceKind; device?: string } }
  | { op: 'live.quit' }

export interface LiveStartResult { running: boolean; status: LiveStatus }
export interface LiveStopResult { running: boolean; status: LiveStatus }
export interface LiveConfigGetResult { config: LiveConfigSnapshot }
export interface LiveConfigSetResult { applied: string[]; rejected: string[]; status: LiveStatus }
export interface LiveSwitchSourceResult { status: LiveStatus }
export interface LiveQuitResult { saved: boolean }

/** 各 op 成功 result 联合；status op 的 result 本身即全量快照。 */
export type LiveOpResult =
  | LiveStatus
  | LiveStartResult
  | LiveStopResult
  | LiveConfigGetResult
  | LiveConfigSetResult
  | LiveSwitchSourceResult
  | LiveQuitResult

/** live:command 信封：ok 带 result；失败带 LiveServiceError。 */
export type LiveCommandResult =
  | { ok: true; status: 'ok'; error: null; result: LiveOpResult }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; error: LiveServiceError }

/** 业务通道 API（preload 暴露于 window.api.live）。 */
export interface LiveApi {
  liveCommand(action: LiveCommandAction): Promise<LiveCommandResult>
}
```

### A.7 事件通道 payload 类型

```ts
/** live:state：运行态 / 状态快照帧（started / stopped / source_switched / config 合并视图）。 */
export interface LiveStateEvent {
  type: 'live:state'
  seq: number
  ts: string
  status: LiveStatus
}

/** live:cues：字幕帧（终版 + interim 混合快照）。 */
export interface LiveCuesEvent {
  type: 'live:cues'
  seq: number
  ts: string
  cues: LiveCue[]
  /** 本帧最新 seq；页面按 seq 幂等 upsert。 */
  newest: number
}

/** 单条日志条目（live:log 载荷元素形态）。 */
export interface LiveLogEntry {
  seq: number
  ts: string
  level: LiveLogLevel
  message: string
}

/** live:log：日志帧（message 已脱敏）。 */
export interface LiveLogEvent {
  type: 'live:log'
  seq: number
  ts: string
  scope: 'live'
  level: LiveLogLevel
  message: string
}
```

### A.8 Overlay 平面（`OverlayApi` / `OverlayState`）

```ts
export interface OverlayBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface OverlayState {
  visible: boolean
  clickThrough: boolean
  fontMain: number
  fontSub: number
  /** 拖动后持久化的窗口几何；未记录为 null。 */
  bounds: OverlayBounds | null
}

/** 悬浮窗独立平面 API（preload 暴露于 window.liveControls，对齐 pipelineControls 口径）。 */
export interface OverlayApi {
  /** 显示悬浮窗（首显回底部）。 */
  show(): void
  /** 隐藏悬浮窗（不销毁窗口）。 */
  hide(): void
  /** 切换鼠标穿透；穿透时全窗无输入（滚轮 / 菜单 / 拖拽均不可用）。 */
  setClickThrough(enabled: boolean): void
  /** 字号微调；delta 通常为 ±2；主进程执行 main 14–72 钳制与 sub 派生。 */
  setFontSize(delta: number): void
  /** 宽度增量（2026-12-11 增补，见 A.12）；anchor 决定固定边，默认 center。 */
  resizeWidth(delta: number, anchor?: 'left' | 'right' | 'center'): void
  /** 渲染层实测内容高度（2026-12-11 增补，见 A.12）；自动高度唯一来源。 */
  reportContentHeight(height: number): void
  /** 自绘拖动位移增量（2026-12-11 增补，见 A.12）。 */
  moveBy(dx: number, dy: number): void
  /** 取当前悬浮窗状态快照。 */
  getState(): OverlayState
  /** 订阅状态变化；返回取消函数。 */
  onState(cb: (state: OverlayState) => void): () => void
}

/**
 * live daemon 独立平面订阅（口径同 PipelineControlsApi）：
 * state / cues / log 三平面事件；不走 invoke 白名单、不计业务通道。
 */
export interface LivePlaneControlsApi {
  onLiveState(cb: (payload: LiveStateEvent) => void): () => void
  onLiveCues(cb: (payload: LiveCuesEvent) => void): () => void
  onLiveLog(cb: (payload: LiveLogEvent) => void): () => void
}
```

### A.9 preload 暴露形状

```ts
// src/preload/index.ts 运行期形状（Object.freeze 后注入），三者并列：
//
// 1) window.api.live: LiveApi        —— 嵌套在 api 下的业务命令面（唯一 invoke 通道）
//      └─ liveCommand(action: LiveCommandAction): Promise<LiveCommandResult>
//
// 2) window.liveControls: OverlayApi —— 悬浮窗独立窗口平面
//      ├─ show(): void
//      ├─ hide(): void
//      ├─ setClickThrough(enabled: boolean): void
//      ├─ setFontSize(delta: number): void
//      ├─ getState(): OverlayState
//      └─ onState(cb: (state: OverlayState) => void): () => void
//
// 3) window.livePlane: LivePlaneControlsApi —— daemon 三平面订阅
//      ├─ onLiveState(cb: (payload: LiveStateEvent) => void): () => void
//      ├─ onLiveCues(cb: (payload: LiveCuesEvent) => void): () => void
//      └─ onLiveLog(cb: (payload: LiveLogEvent) => void): () => void
//
// livePlane 口径同 pipelineControls：独立事件平面订阅，不进 invoke 白名单、不计业务通道。
// 页面积木经 createLiveApi(bridge) 注入；不直接读 window.api.live / window.liveControls / window.livePlane。
```

### A.10 冻结约束

- 附录 A 新增字段必须先改本附录与 `contracts/live-service.schema.json`，再进实现包；不得在页面包或主进程包单方扩字段。
- 跨桥枚举字面量（`LiveSourceKind / LiveRouterState / LiveErrorCode / LiveOp`）以本附录为准；wire 帧缺字段时按类型内 `null / 空串 / 0 / false` 兜底，不抛解析异常。

## A.11 I7 普适性补齐修订（2026-11-30）

- `live.deps.install` 作为第 8 个 op 加入冻结集；params `{component: "capture" | "local_asr" | "all"}`，仅服务停止时允许，补装中经 `deps_progress` 事件回传进度。
- 事件 kind 增加 `deps_progress`（payload：component/stage/percent/message/downloaded/total）；`live.status.result` 增加可选 `deps` 段，首跑依赖卡只读此段。
- `BackendConfig` 增加 `mode`（默认 `local`）、`local_model`、`local_model_dir`；`RouterStats` 增加 `mode`。`mode=local` 不 probe 云端；`mode=cloud` 且 key 完整才进云端，失败回退本地并标 `degraded`。
- 许可门禁：CrispASR runtime MIT、Index-Echo Apache-2.0；`CRISPASR_DISTRIBUTION_ALLOWED=False` 时拒绝下载，默认走 faster-whisper。
- 本修订以本附录 A.11 与 `contracts/live-service.schema.json` 为准；前文“7 op / 七种事件”为 I7-0 冻结时点记录，已被本节替代。

## A.12 悬浮窗显示裁切 / 无法缩放修复（2026-12-11）

现场问题：截图里三行字幕被压扁、长句第二行被裁；用户无法拖动或缩放悬浮窗。

根因与口径修订：

1. **高度必须由渲染层实测**：旧 `measureHeight = (history+main+sub)×1.35+28` 与 CSS 盒模型（`line-height 1.3` + 上下内边距 52 + 行距 8）不一致，默认字号下窗口约 131px、内容约 159px，且长句换行不会长高。现改为 overlay 渲染后上报 `overlay:content-height`（`#ov-content` 实测高度 + computed 内边距），主进程只做钳制（≥ 字号最小高度、≤ 工作区高−80）与锚定（下半屏保底边 / 上半屏保顶边）。`computeMinHeight()` 保留为字号变化 / 回底部 / 首显的最小高度。
2. **尺寸交互自绘，不启用原生 resize**：透明无边框窗在 Windows 上原生 resize 不可靠，`resizable:false` 保持不变；新增左右 10px 热区拖宽（`overlay:resize-width`，payload `{delta, anchor: left|right|center}`）与卡片区域拖动（`overlay:move-by`，payload `{dx, dy}`）。页面“运行状态 → 尺寸”提供字号 ±2 与宽度 ±80 按钮，与滚轮 / 右键菜单同源。
3. **首帧与 history**：主进程缓存最近一帧 `live:cues`（截最近 8 条），overlay `did-finish-load` / `show()` 时补发；最新 cue 为 interim 时 history 不再误删最后一条终版。
4. **通道计数**：overlay 平面由 send 5 + event 1 扩为 send 8 + event 1（新增 `overlay:resize-width` / `overlay:content-height` / `overlay:move-by`），仍属独立窗口平面，不计业务通道（业务 35 不变），`test:live:contract` 同步为 9。

验收：`tools/live/overlay-fit-check.js`（长双语字幕不溢出、600px 宽自动长高、宽度落盘、interim history 保留）+ `test:live:overlay-store`。

## A.13 悬浮窗改为双语两行 + 拖动 / 拖宽二次修复（2026-12-11）

本修订**覆盖 D-5 的三行口径**：用户明确要求「双语双行字幕」，悬浮层只显示两行——第一行译文（main）、第二行原文（sub），不再显示上一句 history。

1. **两行口径**：`overlay.html` 移除 `#ov-history`；`composition.ts` 的 `deriveLines` 只派生 `main/sub/degraded/mainFont/subFont`，`HISTORY_CONNECTOR`、`HISTORY_MAX_CHARS`、history 字号一并删除；main 空仍退回 sub，sub==main 仍隐藏 sub，degraded 仍用 `#FFB86C`。
2. **高度口径**：`computeMinHeight(main) = round((main+sub)×1.3) + 4 + 52`（两行之间只有一个 4px gap）；`OVERLAY_GAP_Y` 由 8 改为 4。默认 32/25 为 **130px**，14/12 为 **90px**；真实高度仍由 `overlay:content-height` 实测。
3. **拖动可靠性**：顶部新增 14px 原生拖拽条 `#ov-drag`（`-webkit-app-region: drag`），由 Windows 命中测试处理，不依赖渲染层 pointer 事件；卡片其余区域保留自绘 pointer 拖动。非客户区右键经 `win.on('system-context-menu')` 拦截后弹同一菜单。
4. **拖宽可发现性**：左右 10px 边条加 1.2% 白底，底部新增 18×18 斜角把手（左右各一，同样映射为宽度调整）；右键菜单新增「宽度 +80 / −80」。
5. **穿透出口**：「运行状态」在 `clickThrough=true` 时显示「取消穿透」按钮。穿透态下悬浮窗收不到任何指针事件，页面是唯一恢复入口。
6. **移动增量兜底**：`pointermove` 优先用 `movementX/Y`，`screenX/Y` 为 0 时仍能拖动；`screenX/Y` 差值保留为兜底。该改动在源码层，需下次构建/重启后生效。

验收：`tools/live/overlay-fit-check.js` 增加「拖拽条 / 边条 / 斜角把手存在」「moveBy 端到端挪窗」「只显示两行、旧 history 文案不出现」三类断言；`test:live:overlay-store` 的 `computeMinHeight` 期望改为 130 / 90。由于用户要求不启动新程序，本轮未再运行 Electron 回归，需在重启后的构建上执行 `npm run test:live:overlay-fit` 复核。

## A.14 实时字幕专有名词粗校 + 去除未翻译上屏（2026-12-11）

1. **翻译前单行粗校**：`CloudBackend.produce` 在 ASR 出原文后、翻译前调 `Calibrator.calibrate(text)`。中文行先归正错形（`碎凯→隧铠`），英文行先修 ASR 断词/英文术语；错专名不能留到翻译后再补，否则译文已经被带偏。
2. **输出前双语对粗校**：`LiveService._emit` 在去重前调 `Calibrator.calibrate_pair(main, sub)`。中文行套 `BILINGUAL_TERMS + CONTEXT_MAP（另一语言行作锚）+ WORD_MAP`；外文行套 `EN_ASR_SPLIT_FIXES + EN_LINE_TERM_FIXES`（仅 `bi` 模式）。本地/云端、预识别/终版统一走同一出口。
3. **未翻译上屏**：删除 `CloudBackend.on_partial` 单语预上屏；`interim` 也先翻译，翻译失败直接返回 `[]`，不再显示「只有原文」的预识别行；终版翻译空时补一次 0.15s 重试；`EdgeTranslator.translate` 加 512 条 FIFO 缓存。
4. **专名补充**：`BILINGUAL_TERMS` 增 `碎凯/遂凯/穗凯 → 隧铠`；`EN_LINE_TERM_FIXES` 增 `Sui Kai/Suikai/Sui-Kai → Mecha Suit`（4.0 穿戴式机甲官方英文名）。
5. **生效条件**：Python 源码改动不需要重新构建 Electron，但运行中的实时字幕 Python 进程不会热加载；需在页面停止/启动实时字幕，或完全退出程序重开。当前遵守用户「不允许启动新的程序 / 不允许动电脑」约束，未做运行期验证。

## A.15 实时字幕声纹过滤（只输出目标角色字幕，2026-12-11）

1. **范围**：新增可选声纹过滤，只控制字幕，不改音频；不做源分离/回放路由，不做说话人分离和角色自动识别。默认 `voiceprint.enabled=false`，不改变现有字幕行为，只在下一次开始时生效。
2. **复用**：过滤器 `features/live/voiceprint_filter.py` 复用 `features/voiceprint/speaker_voiceprint` 的 CAM++ `VoiceprintEncoder`、`load_template`、`resolve_thresholds`；实时页模板列表复用现有 `voiceprint:call`（`action=status`），不新建声纹库或 IPC 通道。
3. **接点**：`LiveService._handle` 在 `router.produce` 前判定；非目标段不消耗 ASR。`start()` 在进入运行态前 `prepare()`，模型/模板/目标缺失抛 `LiveVoiceprintError`，daemon 映射为 `voiceprint-unavailable` 并保持停止态。
4. **策略**：模板校准阈值；`keep` 保留，`drop` 丢弃，`review` 按 `review_policy`：strict 丢弃 / balanced 仅在片段不短于 `review_min_s` 保留 / recall 保留。默认 balanced、`review_min_s=0.8`。
5. **interim**：启用声纹时默认 `skip_interim=true`。interim 用下一 seq 快照，终版若被判定非目标，现有 `_emit` 无撤回语义，错误半句会永久留在悬浮窗；因此只出终版。
6. **运行中不改**：`apply_hot_update` 在运行中拒绝 `voiceprint.*`，页面禁用切换；停止后重新开始才读取新配置，当前已输出字幕不变。
7. **兼容**：schema 的 `Stats.voiceprint` 为可选字段，旧 daemon 快照仍通过；`LiveVoiceprintStats` / `LiveConfigSnapshot.voiceprint` 在 TS 侧可选。
8. **生效条件**：Python 源码改动需停止并重启实时字幕；React 卡片改动需重新构建 Electron。按用户约束本轮未启动程序、未构建、未做运行期验收。
