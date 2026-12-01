# C-3 交付报告：renderer 实时字幕页积木 `features/live`（Round9 I7）

- 日期：2026-11-30；轮次：Round9 C-3（renderer 侧积木）。
- 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`。
- 边界：本包只写 `src/renderer/src/features/live/**` 与本报告；`src/shared/**`、`src/preload/**`、`src/main/**`、`src/renderer/src/env.d.ts`、`src/renderer/src/overlay/**`、`electron.vite.config.ts` 全部未改。未 `npm run build`、未启动 Electron、未装包、未联网、未动生产 `data/`。
- 关联冻结物：`docs/round9/live-adr.md`（D-4/D-5 + 附录 A.1–A.9 + 裁决修正 R-1/R-2/R-6）、`docs/round9/live-inventory.md`（L 段 34 条）、`docs/round9/env-harness-probe.md`。
- 范式参照：`features/_template/`、`features/pipeline/`（状态机 + 日志面板 + 独立平面订阅）、`features/library/`（六态机 + 列表）。

## 1. 交付清单与行数表

积木目录：`src/renderer/src/features/live/`，共 **13** 个文件（11 个 TS/TSX + 1 个 CSS + 1 个 feature.json）。行数口径：`check-blocks.mjs` 的 `countLines`（`\r\n?` 归一为 `\n`，末行空串剔除），与门禁同一口径。

| # | 文件（相对工程根） | 行数 | 职责 |
|---:|---|---:|---|
| 1 | `src/renderer/src/features/live/feature.json` | 40 | 积木清单：id `live`、order 47、icon `video`；services 声明 `live.command` / `dialog.pickMedia` / `shell.open`；settings `[]`；ui.entry `./page.tsx`、minWidth 960 |
| 2 | `src/renderer/src/features/live/live-types.ts` | 147 | 本地类型与常量：连接态 / 提示 / 日志行 / 设备条目；`CUE_LIMIT=300`、`LOG_BUFFER_LIMIT=300`；音源三选项、18 项校准模式；`sourceLabel` / `backendLabel` / `fmtMs` / `logTone` / `errorCopy` |
| 3 | `src/renderer/src/features/live/live-api.ts` | 194 | 唯一宿主服务边界 `createLiveApi(bridge)`：`live:command` 7 op 封装；三平面 `window.livePlane` 订阅；悬浮窗 `window.liveControls`（OverlayApi）；`shell:open`、`dialog:pickMedia` 复用；桥缺失返回失败信封 / 空取消函数，不伪造成功 |
| 4 | `src/renderer/src/features/live/use-live.ts` | 432 | 状态机 hook `useLiveWorkspace`：首拉快照、三平面订阅、seq 幂等 upsert、300 条截断、环形日志、全部动作（start/stop/refreshDevices/selectSource/selectDevice/browseWav/setWavPath/selectCalib/toggleOverlay/openOutDir/refresh） |
| 5 | `src/renderer/src/features/live/page.tsx` | **131** | 页面装配：三态 + 横幅 + 提示条 + 各卡片；默认导出 `LiveFeaturePage`（硬门禁 ≤600，实测 131） |
| 6 | `src/renderer/src/features/live/components/SourcePicker.tsx` | 94 | 音源 Combo / 设备 Combo 三态占位 / 刷新按钮 / WAV 输入 + 浏览；四控件启用矩阵 |
| 7 | `src/renderer/src/features/live/components/ParamPanel.tsx` | 35 | 校准 Combo（18 项）+ SRT 只读 Switch（禁用 + tooltip） |
| 8 | `src/renderer/src/features/live/components/ControlBar.tsx` | 58 | 开始 / 停止 / 悬浮窗显隐 / 打开输出目录；禁用态与原因提示 |
| 9 | `src/renderer/src/features/live/components/StatusCard.tsx` | 60 | 状态文案 + 八字段统计行 + SRT 路径 + 悬浮窗状态回显 + 穿透提示 |
| 10 | `src/renderer/src/features/live/components/CueTable.tsx` | 62 | 4 列字幕表（时间 / 译文 / 原文 / 后端）；interim 徽章；降级着色；自动滚底；空态占位 |
| 11 | `src/renderer/src/features/live/components/LogPanel.tsx` | 30 | 日志面板：折叠 / 展开、错误计数、`LogView` 高 140 |
| 12 | `src/renderer/src/features/live/components/EmptyState.tsx` | 52 | 加载 / 空 / 失败三态占位；失败态原因文案 + 重试按钮 |
| 13 | `src/renderer/src/features/live/styles/live.css` | 257 | `lv-` 前缀私有样式，作用域到 `#page-live` / `.lv-page`；不污染全局，overlay 另有入口 |

行数合计：TS/TSX **1295** 行，CSS **257** 行，JSON **40** 行。

### 1.1 app 层改动

**0 行。** 注册表 `src/renderer/src/app/feature-registry.ts` 以 `import.meta.glob('../features/*/feature.json')` 自动发现积木；目录整体被移出时导航自动 7→6 优雅降级，无需在 `feature-manifest.ts` / `feature-config.ts` 手挂条目（已核对两文件无任何 `live` 引用）。导航参数落在 `feature.json`：order 47（介于 pipeline 45 与 settings 60 之间）、icon `video`、nav label「实时字幕」。

## 2. 自检结果（命令 + 输出）

允许命令：`npm run test:syntax`、`npm run typecheck:web`、`npm run test:blocks:scan -- --json`。未跑 build、未起 Electron。

### 2.1 语法闸

命令：`npm run test:syntax`

结果：exit 0；`[check-syntax] 检查 46 个脚本（.js / .mjs），失败 0 个`；`全部脚本语法解析通过`。

### 2.2 类型闸

命令：`npm run typecheck:web`（`tsc --noEmit -p tsconfig.web.json`）

结果：exit 0，**0 错误**（无 stderr / 无 TS 诊断输出）。

### 2.3 积木门禁闸

命令：`node tools/gates/check-blocks.mjs --root . --json`

结果：`totals.violations = 0`，`totals.files = 0`。14 条规则逐条计数：

| 规则 | violations |
|---|---:|
| sibling-page-import | 0 |
| renderer-node-electron | 0 |
| bare-ipc | 0 |
| window-contract | 0 |
| missing-feature-json | 0 |
| invalid-feature-json | 0 |
| manifest-service-undeclared | 0 |
| page-too-large | 0 |
| page-bridge-bypass | 0 |
| settings-dual-write | 0 |
| calib-dual-write | 0 |
| subtitle-engine-bypass | 0 |
| settings-secret-leak | 0 |
| cross-feature-import | 0 |

- `page.tsx` 实测 **131 行**，`MAX_PAGE_LINES=600` 硬门禁余量 469 行。
- live 目录 import 边界复核：仅 `react`、`shared/types`、`app/feature-types`、`ui/primitives`、`ui/Icon`、`lib/format` 与本积木兄弟文件；无跨 feature import、无直连 `window.api` / `window.filePath`（宿主边界只在 `live-api.ts` 一处，照 pipeline/api.ts 范式防御性 cast）。

## 3. L 段 34 条逐条落地表

状态口径：**已覆盖** = renderer 侧真实事件 / 通道链路落地，本机静态可验；**部分覆盖** = UI 与降级链路已就位，成功路径依赖主进程 / daemon 或真机；**未覆盖** = 归属主进程 / 并行包，renderer 不实现。

| ID | 落点文件 : 符号 | 状态 | 落地说明 / 偏差 |
|---|---|---|---|
| L-01 | `components/SourcePicker.tsx`：`SOURCE_OPTIONS` + 音源 Combo | 已覆盖 | 三项值集合 `loopback` / `mic` / `wav` 与文案「系统内录（WASAPI）/ 麦克风 / WAV 文件（回归）」逐字对齐 Qt `SOURCE_ITEMS`；选中值为冻结 `LiveSourceKind` |
| L-02 | `components/SourcePicker.tsx`：`deviceOptions` 三态占位 | 部分覆盖 | 三态占位齐全：默认口「（默认）」标记、「（无可用设备）」、「（设备枚举失败）」；真实枚举列表待 daemon 在状态快照带回（见 §6 缺口 G-1），当前回显 `stats.source.name` 单条 |
| L-03 | `components/SourcePicker.tsx`：刷新 Btn → `use-live.ts` `refreshDevices` | 部分覆盖 | 按钮与重新拉取链路已接；wav 音源下禁用；枚举失败只记日志不清空已选项。枚举成功路径同 G-1，需真机 + soundcard |
| L-04 | `components/SourcePicker.tsx`：WAV 输入框 | 已覆盖 | 占位文案「选择 16 kHz / 单声道 / 16-bit WAV」逐字一致；非 wav 音源 / 运行中禁用；路径为裸字符串，可手输 |
| L-05 | `live-api.ts`：`browseWav` | 部分覆盖 | 复用 `dialog:pickMedia`，标题「选择 WAV（16 kHz / 单声道 / 16-bit）」；取消不清空既有路径。**过滤器缺口**：`PickMediaOptions` 无扩展名 / 过滤器字段（G-2），renderer 仅在选中后做 `.wav` 正则事后校验 |
| L-06 | `components/ParamPanel.tsx`：校准 Combo；`use-live.ts` `selectCalib` | 已覆盖 | 18 个模式键与中文标签逐字对齐 `calib_adapter.MODE_LABELS`（bi/ak/ak-ja/ak-ko/endo/endo-bi/endo-ja/endo-ko/wwoc/wuwa-ja/wuwa-ko/pgr-en/pgr-ja/ff14/ffrs/pkm/react/zho）；运行中切换走 `live.config.set` 补丁 `calib.mode` |
| L-07 | `components/ParamPanel.tsx`：SRT Switch | 已覆盖 | 禁用只读，tooltip「SRT 始终同步输出；关闭请改 data/live_config.json」；renderer 不提供第二写回路径（对齐 Qt `setEnabled(False)`） |
| L-08 | `use-live.ts`：`start` + `run` | 部分覆盖 | 前置校验：wav 路径非空、`.wav` 后缀；失败走 `live:command` 失败信封落提示 / 日志。soundcard 预检、文件存在性、引擎装配在 daemon 侧（G-3）；启动失败不置 running 假态 |
| L-09 | `use-live.ts`：`stop`；`components/ControlBar.tsx`：停止 Btn | 已覆盖 | 调 `live.stop`；停止后开始可用、停止禁用；状态文案「已停止」由 `live:state` running=false 驱动 |
| L-10 | `components/ControlBar.tsx`：悬浮窗 Btn；`use-live.ts` `toggleOverlay` | 部分覆盖 | 文案双态「显示悬浮窗 / 隐藏悬浮窗」一致；经 overlay 平面 show/hide。懒构造窗口与首显字幕快照灌入归主进程 overlay 服务（G-4） |
| L-11 | `use-live.ts`：`openOutDir`；`live-api.ts`：`openPath` | 部分覆盖 | 取 `srt_path` 所在目录，空则兜底配置 `sinks.text_dir`；经 `shell:open`（reveal）。目录创建与 `{data}` 占位符展开归主进程（G-5） |
| L-12 | `components/StatusCard.tsx`：`statusText` | 已覆盖 | 三态文案：初始「未开始」；运行中「运行中 · <音源文案>」；停止「已停止」；运行中文案携带音源显示名 |
| L-13 | `components/StatusCard.tsx`：SRT 行 | 已覆盖 | 前缀「SRT：」一致；空路径显示「—」；路径取自 `LiveStatus.srt_path`（srt sink 实际产物） |
| L-14 | `components/StatusCard.tsx`：`statsLine` | 已覆盖 | 八字段顺序与口径一致：ASR 已配置/未配置 · 本地引擎 在位/未安装 · 状态 · 段 · 队列 · 丢段（oldest+stale）· ASR 延迟 `s` 后缀 · 校准（normalized 或「直通」）。偏差：router.state 与 backend 标记做了中文映射（见 §5 偏差 D-1/D-2） |
| L-15 | `components/CueTable.tsx`；`use-live.ts` `onCues` | 已覆盖 | 4 列表头一致；只读；300 条上限按 seq 淘汰最旧；时间列居中；表体最小高 260；新帧自动滚底；交替行色 |
| L-16 | `components/LogPanel.tsx`；`use-live.ts` `pushLog` | 已覆盖 | 只读；最大高 140；时间戳 `HH:MM:SS`（`nowClock`）；逐条追加不合并；错误计数进 caption |
| L-17 | `components/SourcePicker.tsx`：四控件禁用矩阵 | 已覆盖 | wav 模式启用 WAV 输入 / 浏览、禁用设备下拉与刷新；反之禁用 WAV、启用设备与刷新；与 Qt `_on_source_changed` 逐格一致 |
| L-18 | `use-live.ts`：`selectCalib` | 已覆盖 | 服务运行中走 `live.config.set` 热更新白名单键 `calib.mode`；未运行只记录 UI 选择，不报错 |
| L-19 | `use-live.ts`：`refreshDevices` | 部分覆盖 | 三态占位、异常不崩页面口径一致；默认口选中顺序依赖 daemon 带回的完整设备列表（G-1）。本机 soundcard 缺失，枚举失败占位为本机可验路径 |
| L-20 | `live-api.ts`：`browseWav` | 部分覆盖 | 对话框标题一致；取消不改输入框；过滤器缺口同 G-2 |
| L-21 | `use-live.ts`：`start` / `run` / `FATAL_CODES` | 部分覆盖 | 校验顺序与错误分支一致；采集依赖缺失 / 设备占用 / 引擎缺失均落到失败信封与日志，**不置 running 假态**。真实采集 + 后端不可验（本机无引擎、外网禁止） |
| L-22 | `use-live.ts`：`stop` | 已覆盖 | 与 L-09 同一收口路径；重复停止幂等（daemon 侧保证，renderer 重复调用安全） |
| L-23 | `components/SourcePicker.tsx` / `ControlBar.tsx`：运行态禁用矩阵 | 已覆盖 | 运行中禁用开始 / 音源 / 设备 / 刷新 / WAV，启用停止；wav 分支条件与设备控件互斥，六控件矩阵逐格对齐 Qt `_set_running_ui` |
| L-24 | `use-live.ts`：`toggleOverlay` | 部分覆盖 | 文案双态、幂等点击一致；悬浮窗生命周期独立于页面切页。懒构造与首显 `_cues` 全量灌入归主进程 overlay 服务（G-4） |
| L-25 | `use-live.ts`：`openOutDir` | 部分覆盖 | 路径解析优先 srt 产物目录、兜底 `sinks.text_dir`；打开失败只记提示不抛崩。`mkdir(parents=True, exist_ok=True)` 与占位符展开归主进程（G-5） |
| L-26 | （主进程退出钩子，renderer 不实现） | 未覆盖 | 应用退出时 daemon `live.quit` 宽限 + killProcessTree、悬浮窗销毁归主进程 `terminateLiveDaemon` / `terminateLiveOverlay`；renderer 页面卸载只退订三平面与 overlay 订阅，不调 quit |
| L-27 | （主进程 daemon 懒启动单飞，renderer 不实现） | 未覆盖 | daemon 首次 `live:command` 懒启动、单飞、崩溃重启上限归主进程 `LiveDaemonService`；renderer 首拉 `live.status` 建立 ready / failed 视图，首启失败落 failed 不伪造 ready |
| L-28 | `use-live.ts`：三平面订阅 | 已覆盖（口径变更） | 不复刻 Qt 80ms QTimer 轮询；按 ADR D-4/D-5 改为 `live:state` / `live:cues` / `live:log` 独立平面事件驱动。口径要求：事件不丢、积压有界（日志环形 300、字幕上限 300）、乱序帧按 seq 丢弃 |
| L-29 | `use-live.ts`：三平面分派 | 已覆盖 | `started` / `stopped` / `source_switched` / `config` 合并进 `live:state` 状态快照；`cues` 进字幕平面；`error` / `drop` 进 `live:log`（err / warn 色调）；未知载荷忽略不崩 |
| L-30 | `components/StatusCard.tsx`：`statsLine` 字段选择 | 已覆盖 | 字段来源与 L-14 口径一致；缺省兜底：未配置 / 未安装 / 直通 |
| L-31 | `use-live.ts`：`onCues` upsert；`components/CueTable.tsx`：滚底 | 已覆盖 | seq 幂等 upsert（同 seq 覆盖不追加）；终版不被同 seq interim 覆盖；超 300 淘汰最旧；自动滚底 |
| L-32 | `components/CueTable.tsx`：行填充 | 已覆盖 | 时间 `MM:SS`；四列 = main / sub / backend +（`/ 降级`）；degraded 行 main 列深黄前景；interim 带「临时稿」徽章 |
| L-33 | `use-live.ts`：`pushLog` | 已覆盖 | 空文本忽略；`HH:MM:SS` 打戳；逐条追加 |
| L-34 | `use-live.ts`：`backfillConfig` | 已覆盖 | 首挂 `live.config.get` 回填 `source.type` / `source.device` / `source.wav` / `calib.mode` / `srt.enabled`；SRT 勾选只读展示回填值 |

### 3.1 覆盖统计

| 状态 | 条数 | ID |
|---|---:|---|
| 已覆盖 | **21** | L-01、L-04、L-06、L-07、L-09、L-12、L-13、L-14、L-15、L-16、L-17、L-18、L-22、L-23、L-28、L-29、L-30、L-31、L-32、L-33、L-34 |
| 部分覆盖 | **11** | L-02、L-03、L-05、L-08、L-10、L-11、L-19、L-20、L-21、L-24、L-25 |
| 未覆盖（主进程 / 并行包范围） | **2** | L-26、L-27 |

合计 **34 / 34** 行有落点；部分覆盖与未覆盖条目的原因与归属见 §6。

## 4. 三态与失败态说明（真实触发路径，不 mock）

### 4.1 加载态（loading）

- 触发：`conn` 为 `idle` / `starting`；首挂或点「重试连接」时 `live.status` 尚未应答。
- 呈现：`EmptyState` loading 变体（同步图标 + 「正在连接实时字幕…」）。
- 路径：`use-live.ts` `refresh()` → `liveApi.command({ op: 'live.status' })`。

### 4.2 空态（empty）

- 触发：`conn = ready` 且 `cues` 为空（daemon 已应答，尚无字幕产出）。
- 呈现：字幕表占位行「暂无字幕」；`EmptyState` empty 变体文案说明 interim / 终版覆盖口径。
- 路径：`live:cues` 平面尚未推送或首帧为空；不写死任何示例字幕。

### 4.3 失败态（failed）

- 触发路径（任一）：
  1. `live.status` 首拉失败（daemon 未启动 / 通道缺失 / 进程退出）；
  2. `live.start` / 其他 op 返回 `FATAL_CODES`：`asr-unavailable`、`backend-unavailable`、`engine-error`、`timeout`、`internal`；
  3. 宿主未提供 `live:command` 方法（api 边界返回不可用信封）。
- 呈现：`EmptyState` failed 变体，标题「实时字幕服务不可用」，正文为错误码可读文案 + 「重试连接」按钮；同时进 `live:log` 环形缓冲。
- 错误码文案（`live-types.ts` `errorCopy`）：
  - `asr-unavailable` →「本机未安装实时引擎（ASR 不可用）」；
  - `backend-unavailable` →「后端不可用：云端与本地后端均未就绪」；
  - `engine-error` →「实时引擎出错」；`timeout` →「请求超时」；`internal` →「内部错误」；其余码对齐 schema 枚举。
- 口径红线：失败态文案**不出现「运行中」**冒充成功；`asr-unavailable` / `backend-unavailable` 显式可见；桥缺失时 `streamAvailable=false` 顶部横幅提示「事件流不可用」，允许手动刷新 / 重试，不假装有事件流。

### 4.4 悬浮窗状态回显

- 订阅 `window.liveControls.onState` + 首帧 `getState()`；状态卡回显：可见 / 隐藏 · 字号 主 `fontMain` / 副 `fontSub` · 穿透 开 / 关。
- 穿透开启时额外提示「穿透中：滚轮与拖动不可用」（对齐 O-13 语义）。
- overlay 平面缺失时显示「悬浮窗平面不可用」，按钮禁用，不伪造显隐结果。

### 4.5 打开输出目录

- 可用条件：`srt_path` 非空（取其所在目录）或配置 `sinks.text_dir` 非空；两者皆空时按钮禁用，tooltip「尚未产出 SRT，输出目录不可用」。
- 打开失败经 `shell:open` 失败信封回提示，不抛崩。

## 5. 偏差与口径记录（截图以外）

- **D-1 router.state 中文映射**：Qt 状态列显示原始 `CLOUD` / `LOCAL` / `PROBING`；renderer 映射为「云端 / 本地 / 探测中」，未识别值回退原始串。纯展示层映射，不改协议字段。
- **D-2 backend 标记中文映射**：Qt 后端列显示原始 `cloud` / `local` / `fallback`；renderer 映射为「云端 / 本地 / 回退」，`null` 显示「—」；降级后缀「 / 降级」保留。
- **D-3 轮询口径变更**：L-28 不复刻 80ms QTimer 与每轮 20 条排空；三平面事件驱动（ADR D-4/D-5 裁决）。日志环形 300、字幕上限 300 为 renderer 侧缓冲口径，不抄 Qt 队列 200 容量。
- **D-4 校准模式表来源**：18 项键与标签固化在 `live-types.ts` `CALIB_MODES`，来源 Python `calib_adapter.MODE_LABELS`；术语表与归一仍在 Python 侧，renderer 只透传键值给 `live.config.set`。
- **D-5 未实现的 renderer 侧动作**：运行中切源 `live.switchSource` op 已在类型联合内，但页面音源切换在未运行时只记 UI 选择；运行中切源归 daemon 装配（S-04），页面不主动调 switchSource。

## 6. 需主进程 / 并行包补的缺口清单

以下条目 renderer 侧已留好降级链路与类型引用，**本地未造重复类型、未补通道**；请对应包收口：

| 编号 | 缺口 | 现状（renderer 侧） | 建议归属 |
|---|---|---|---|
| G-1 | **设备枚举结果**：冻结协议当前无独立枚举 op；renderer 只能从 `stats.source.name` 回显单条设备，无法填充完整设备列表与默认口选中 | `refreshDevices` 已接 `live.status` 回拉；三态占位（默认标记 / 无设备 / 枚举失败）就位 | 主进程 daemon 客户端：在 `live.status` 快照补 `source.devices: Array<{ name, channels?, default }>`，或新增独立枚举 op；对齐 S-16 设备对象三字段 |
| G-2 | **WAV 过滤器参数**：`PickMediaOptions` 仅 `{ title?, defaultPath? }`，无扩展名 / 过滤器字段，对话框无法限定 `*.wav` | `browseWav` 已传标题；选中后 renderer 做 `.wav` 正则事后校验并提示 | 主进程 / preload：`dialog:pickMedia` 增 `extensions` / `filters` 参数，或新增音频选择变体；对齐 Qt `WAV 音频 (*.wav)` |
| G-3 | **采集依赖预检归属**：soundcard 可导入性、WAV 文件 `os.path.isfile` 存在性、引擎装配均在 daemon 侧；renderer 只做空路径 / 后缀前置校验 | 缺依赖 / 文件不存在由 daemon 失败信封（`invalid-device` / `wav-not-found` / `asr-unavailable` 等）回显 | 主进程 daemon：预检分支与回滚语义对齐 S-02；renderer 消费信封落失败态 |
| G-4 | **悬浮窗懒构造与首显字幕快照**：窗口创建、首次显示灌入当前字幕集、穿透 / 字号持久化归 overlay 服务 | renderer 只调 overlay 平面 show / hide 并回显 `OverlayState` | 主进程 `live-overlay.ts` + 悬浮窗渲染页（`src/renderer/src/overlay/**`，并行包）；O-07 终版快照规则在渲染页落地 |
| G-5 | **输出目录创建**：Qt `mkdir(parents=True, exist_ok=True)` 后再打开；`shell:open` 通道不建目录，`{data}` 占位符展开在配置侧 | renderer 解析 srt 产物目录 / `sinks.text_dir` 兜底后调 `shell:open` | 主进程：打开前确保 `sinks.text_dir` 存在并完成占位符展开；创建失败回错误信封 |
| G-6 | **退出收口**：应用退出时 daemon quit 宽限 + killProcessTree、悬浮窗销毁 | renderer 页面卸载只退订订阅，不调 `live.quit` | 主进程退出钩子（`terminateLiveDaemon` / `terminateLiveOverlay`，L-26） |

### 6.1 已就位、本包直接复用的并行包产物（未本地复制）

- `src/shared/types.ts`：`LiveSourceKind` / `LiveErrorCode` / `LiveServiceError` / `LiveCue` / `LiveStats` / `LiveStatus` / `LiveConfigSnapshot` / `LiveOpResult` / `LiveCommandResult` / `LiveApi` / 三事件帧 / `OverlayState` / `LivePlaneControlsApi` / `OverlayApi` 均直接 import。
- `src/preload/index.ts`：`api.liveCommand`、`window.livePlane`（三平面）、`window.liveControls`（OverlayApi）已暴露。
- `src/renderer/src/env.d.ts`：`window.api` 已并入 `LiveApi`，`livePlane: LivePlaneControlsApi`、`liveControls: OverlayApi` 类型已合并。
- `src/shared/ipc-contract.ts` / `src/shared/live-contract.ts`：`live:command` 通道与三平面 / overlay 通道常量已登记。

## 7. 零改动证据

- 本包新增 / 修改文件全部位于 `src/renderer/src/features/live/` 与 `docs/round9/c-3-report.md`。
- 未触碰：`src/shared/**`、`src/preload/**`、`src/main/**`、`src/renderer/src/env.d.ts`、`src/renderer/src/overlay/**`、`electron.vite.config.ts`。
- `src/renderer/src/app/feature-manifest.ts`、`feature-config.ts` 无 `live` 引用（自动 glob 发现），app 层改动 0 行。
- 未执行：`npm run build`、Electron 启动、依赖安装、联网请求；生产 `data/` 只读未写。

## 8. 最终数字（交付口径）

| 口径 | 数值 |
|---|---:|
| 积木文件数 | 13（TS/TSX 11 + CSS 1 + JSON 1） |
| TS/TSX 行数 | 1295 |
| `page.tsx` 实测行数（门禁口径） | **131** / 上限 600 |
| `typecheck:web` 错误数 | **0** |
| `test:syntax` 失败脚本数 | **0**（46 脚本） |
| `test:blocks:scan` violations | **0**（14 条规则，0 文件） |
| L 段覆盖：已覆盖 / 部分覆盖 / 未覆盖 | **21 / 11 / 2**（共 34） |
| app 层改动行数 | **0** |
