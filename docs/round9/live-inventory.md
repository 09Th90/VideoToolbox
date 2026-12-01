# I7 盘点：实时字幕 + 悬浮窗（live）现状与冻结依据

- 日期：2026-11-30；范围：**只读盘点 + 冻结**；本包不改任何 `.py / .ts / .tsx` 产品代码。
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`；TS 根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`。
- 证据口径：每条结论附 `文件:行号`；行号以盘点时磁盘为准。
- 关联文档：`docs/round9/live-adr.md`、`contracts/live-service.schema.json`、`docs/round9/c-0-report.md`。
- 本机事实（任务书给定，勿重复探测）：系统 Python 3.13.18 + numpy 2.5.5；**soundcard 未安装**；`tools/live_engine` 不存在（无 crispasr.exe / 模型）；真实外网禁止；生产配置 `data/live_config.json` 存在（2803 B，sha256 `09b295e8…`），测试数据根必须放 `%TEMP%`。

## 0. 可验证性口径

| 档位 | 含义 | 本机可否复核 |
|---|---|---|
| 可 | 纯 UI 结构 / 信封形状 / 配置白名单 / 内存队列与截断 / 布局数学 / 收口逻辑，本机静态审查、单测或 `%TEMP%` 夹具即可判定一致 | 是 |
| 需真机 | 依赖真实声卡设备枚举、真实音频采集、置顶透明窗的鼠标拖拽 / 滚轮 / 右键菜单、跨显示器定位；需装有 soundcard 与真实音频设备的 Windows 机器 | 否（本机 soundcard 缺失） |
| 不可 | 依赖云端 ASR / 翻译外网请求，或本机不存在的本地 crispasr 引擎；冻结期只规定诚实降级语义（`asr-unavailable` / `backend-unavailable`），**绝不伪造 ready** | 否 |

parity 判定口径列说明「TS 侧做到什么程度即算与 Qt 一致」；凡标「不可」的行为，TS 侧允许只落地降级占位与错误信封，不要求产出真实字幕。

## 1. Qt 页面控件（`src/features/live/page.py`）

| 行为 ID | Python 实现位置 | Qt / 服务侧语义 | TS 目标落点 | parity 判定口径 | 可验证性 |
|---|---|---|---|---|---|
| L-01 | `page.py:67-69,73-75` | 音源下拉 `source_combo`，三项：`loopback` 系统内录（WASAPI）/ `mic` 麦克风 / `wav` WAV 文件（回归）；项数据存 kind 键 | `features/live/components/SourcePicker.tsx`；积木 `api.ts` 经 `live:command` 下发 | 下拉三项字面量与值集合一一对应；选中值为 `loopback \| mic \| wav`；切换触发 L-17 联动 | 可 |
| L-02 | `page.py:70,74-75` | 设备下拉 `device_combo`，填充枚举结果；默认口标「（默认）」，无设备时占位「（无可用设备）」，枚举失败占位「（设备枚举失败）」 | `features/live/components/SourcePicker.tsx`；设备列表经 `live:command` 的 `status`/枚举 op 或独立枚举结果带回 | 占位文案三态（默认标记 / 无设备 / 枚举失败）与选中默认口逻辑一致；soundcard 缺失时显示失败占位，不抛未捕获异常 | 需真机（枚举成功路径）；失败占位行本机可验 |
| L-03 | `page.py:71-72,181-204` | 刷新设备按钮 `refresh_btn`（FIF.SYNC「刷新设备」）；按当前音源重新枚举，静默模式 `silent=True` 用于首启 | `features/live/components/SourcePicker.tsx`；按钮调用积木 api 的 `refreshDevices()` | 点击触发重新枚举；wav 音源下按钮禁用（L-17）；枚举失败只记日志不清空已选项的降级口径一致 | 需真机 |
| L-04 | `page.py:77-78,81` | WAV 路径输入框 `wav_edit`，占位文案「选择 16 kHz / 单声道 / 16-bit WAV」；仅 wav 音源可编辑 | `features/live/components/WavPicker.tsx` | 占位文案、禁用态（非 wav 音源 / 运行中）与 Qt 一致；路径为裸字符串 | 可 |
| L-05 | `page.py:79-80,206-211` | 浏览按钮 `wav_browse`（FIF.FOLDER「浏览…」）；`QFileDialog.getOpenFileName` 过滤器 `WAV 音频 (*.wav)`，选中回填输入框 | 复用既有 `dialog:pickMedia` / `settings:pickDirectory` 同族文件选择通道；积木 `api.ts` 封装 `browseWav()` | 过滤器仅 `.wav`；取消选择不清空既有路径；回填字符串与 Qt 一致 | 可 |
| L-06 | `page.py:83-86,175-178` | 校准模式下拉 `calib_combo`，项来自 `calib_adapter.MODE_LABELS`（18 项，`bi/ak/ak-ja/ak-ko/endo/endo-bi/endo-ja/endo-ko/wwoc/wuwa-ja/wuwa-ko/pgr-en/pgr-ja/ff14/ffrs/pkm/react/zho`）；变更经 `apply_hot_update({"calib.mode": mode})` 热更新 | `features/live/components/CalibPicker.tsx`；模式表在主进程/共享侧只读提供，变更走 `live.config.set` | 18 个模式键与标签集合一致；运行中切换即时生效（对齐 `apply_hot_update` 对 `calib.mode` 的热更新分支 `service.py:367-368`） | 可（模式表与热更新通道）；真实术语替换效果不可验 |
| L-07 | `page.py:87-90` | SRT 勾选框 `srt_check`「同步输出 SRT」，默认勾选但**禁用**（`setEnabled(False)`），tooltip「SRT 始终同步输出；关闭请改 data/live_config.json」 | `features/live/components/SourcePicker.tsx` 内只读勾选展示 | 禁用态 + tooltip 文案一致；TS 侧不提供关闭动作（对齐 Qt 只读语义） | 可 |
| L-08 | `page.py:94,98,228-261` | 开始按钮 `start_btn`（FIF.PLAY「开始」）；校验：wav 模式路径非空且文件存在；非 wav 模式先 `import soundcard`，缺依赖记安装提示；构造服务后 `service.start(kind, device)`；成功后刷新 SRT 标签、悬浮窗若可见则重显 | `features/live/page.tsx`；积木 api `start()` → `live:command` op `live.start` | 前置校验三项（空路径 / 文件不存在 / soundcard 缺失）的错误文案与降级一致；启动失败不进入运行态；**本机缺 soundcard 时必须落到缺依赖提示，不得伪造运行中** | 不可（真实采集 + 后端）；校验分支与缺依赖提示本机可验 |
| L-09 | `page.py:95,99,263-269` | 停止按钮 `stop_btn`（FIF.CANCEL「停止」）；`service.stop()` → 隐藏悬浮窗 → 控件复位 → 状态「已停止」 | `features/live/page.tsx`；api `stop()` → `live.stop` | 停止后悬浮窗隐藏、开始按钮可用、停止按钮禁用；状态文案「已停止」 | 可 |
| L-10 | `page.py:96,100,280-291` | 悬浮窗开关按钮 `overlay_btn`（FIF.VIDEO）；首次点击惰性构造 `OverlayWindow` 并灌入当前字幕；可见则隐藏、文案切「显示悬浮窗」，否则显示、文案切「隐藏悬浮窗」 | `features/live/page.tsx`；经 overlay 独立平面（`overlay:*`）调主进程悬浮窗服务 | 按钮文案双态切换一致；首次打开携带当前字幕快照；重复点击幂等 | 可（窗管理与文案）；置顶窗真实观感需真机 |
| L-11 | `page.py:97,101,293-300` | 打开输出目录按钮 `out_btn`（FIF.FOLDER「打开输出目录」）；解析 `sinks.text_dir`（`{data}/live_out`），`mkdir(parents=True, exist_ok=True)` 后 `QDesktopServices.openUrl` | 复用既有 `shell:open` 通道；积木 api `openOutDir()` | 目录不存在先创建再打开；失败记日志不抛崩；路径取配置 `sinks.text_dir` 解析结果 | 可 |
| L-12 | `page.py:108,258,269,334` | 状态标签 `status_label`（StrongBodyLabel）：初始「未开始」；运行中「运行中 · <音源文案>」；停止 / `stopped` 事件后「已停止」 | `features/live/components/StatusCard.tsx` | 三态文案口径一致；运行中文案携带音源显示名 | 可 |
| L-13 | `page.py:109-110,261,336,358-360` | SRT 路径标签 `srt_label`（CaptionLabel，可选中文本）：初始「SRT：—」；`started` 事件与 stats 刷新时回填 `stats.srt`（空则保持「—」） | `features/live/components/StatusCard.tsx`；取自 `LiveStatus.srtPath` | 前缀「SRT：」一致；空路径显示「—」；路径来自 srt sink 实际文件 | 可（标签与路径字段映射）；真实 SRT 文件产出不可验 |
| L-14 | `page.py:111,341-357` | 统计标签 `stats_label`：拼装「ASR：已配置/未配置 · 本地引擎：在位/未安装 · 状态：<router.state> · 段：<segments_produced> · 队列：<pending> · 丢段：<dropped_oldest+dropped_stale> · ASR 延迟：<last_latency_s>s · 校准：<normalized 或 直通>」 | `features/live/components/StatusCard.tsx`；字段取自 `LiveStats` | 八个字段顺序、取值口径与布尔文案（已配置/未配置、在位/未安装、直通）一致；延迟秒数带 `s` 后缀 | 可（字段映射）；真实延迟数值不可验 |
| L-15 | `page.py:119-131,362-389` | 字幕流表格 `table`（QTableWidget 4 列：时间 / 译文 / 原文 / 后端；只读、行选择、交替行色；时间列居中；后端列窄、译文/原文拉伸；最小高 260）；上限 **300 条**，超出按 seq 最旧淘汰并重排行号；始终滚动到底部 | `features/live/components/CueTable.tsx` | 4 列表头一致；只读不可编辑；300 条截断与 seq upsert 语义一致；新行滚动到底 | 可 |
| L-16 | `page.py:136-139,408-412` | 日志面板 `log`（PlainTextEdit，只读，最大高 140，Consolas 9）；`_log` 追加 `[HH:MM:SS] <文本>` | `features/live/components/LogPanel.tsx`；订阅 `live:log` 平面 | 时间戳格式 `HH:MM:SS`；逐条追加不合并；只读 | 可 |
| L-17 | `page.py:167-173` | 音源切换联动 `_on_source_changed`：wav 模式启用 WAV 输入/浏览、禁用设备下拉与刷新；反之禁用 WAV、启用设备与刷新 | `features/live/components/SourcePicker.tsx` 受控态 | 四控件（wav_edit/wav_browse/device_combo/refresh_btn）启用矩阵与 Qt 一致 | 可 |
| L-18 | `page.py:175-178` | 校准模式切换 `_on_calib_changed`：服务存在时 `apply_hot_update({"calib.mode": mode})`；服务未启动时仅记录 UI 选择 | `features/live/api.ts` → `live.config.set` | 未启动不报错；启动后切换走热更新白名单键 `calib.mode` | 可 |
| L-19 | `page.py:181-204` | 设备枚举 `refresh_devices(silent)`：wav 音源直接回落联动；调 `sources.list_devices(kind)`；异常填「（设备枚举失败）」并按 `silent` 决定是否记日志；空列表填「（无可用设备）」；默认口优先选中 | 主进程 daemon 客户端经 `live.status` 或枚举结果带出设备列表；积木 api `refreshDevices()` | 三态占位、默认口选中顺序、异常不崩页面的口径一致 | 需真机 |
| L-20 | `page.py:206-211` | WAV 文件选择 `browse_wav`：文件对话框标题「选择 WAV（16 kHz / 单声道 / 16-bit）」，过滤器 `*.wav`；选中回填 | 积木 api `browseWav()` 复用文件选择通道 | 标题与过滤器一致；取消不改输入框 | 可 |
| L-21 | `page.py:228-261` | 启动流程 `start_live`：取音源/设备；wav 校验路径非空、`os.path.isfile` 存在；非 wav 预检 `soundcard` 可导入（缺依赖记 pip 安装提示）；wav 先 `hot_update(source.wav/source.type)`；`service.start(kind, device)` 异常记「启动失败：…」并返回；成功后 `_set_running_ui(True)`、状态文案、悬浮窗重显、SRT 标签回填 | 主进程 `live-daemon.ts` → daemon `live.start`；页面错误经失败信封回显 | 校验顺序与错误分支一致；采集依赖缺失 / 设备占用 / 引擎缺失均落到错误信封与日志，**不置 running 假态**（对齐 `service.py:164-178` 回滚语义） | 不可（采集 + 后端）；校验与降级分支可验 |
| L-22 | `page.py:263-269` | 停止流程 `stop_live`：服务存在则 `stop()`；悬浮窗隐藏；UI 复位；状态「已停止」 | 积木 api `stop()` → `live.stop` | 与 L-09 同一收口路径；重复停止幂等 | 可 |
| L-23 | `page.py:271-278` | 运行态控件矩阵 `_set_running_ui(running)`：运行中禁用开始/音源/设备/刷新/WAV 控件，启用停止；wav 音源下 WAV 控件的启用条件与设备控件互斥 | `features/live/components/SourcePicker.tsx` 派生禁用态 | 六控件启用/禁用矩阵逐格一致（含 wav 分支条件） | 可 |
| L-24 | `page.py:280-291` | 悬浮窗显隐 `toggle_overlay`：懒构造窗口（复用服务配置，无服务则读 `LiveConfig.load()`），构造时灌入 `_cues` 全量；可见隐藏 + 文案「显示悬浮窗」，不可见显示 + 文案「隐藏悬浮窗」 | 主进程悬浮窗服务 `live-overlay.ts`；页面经 overlay 平面调用 | 懒构造、首显携带字幕快照、文案双态一致；悬浮窗生命周期独立于页面切页 | 可 |
| L-25 | `page.py:293-300` | 打开输出目录 `open_out_dir`：取服务配置或重载配置的 `sinks.text_dir`；创建目录；`QDesktopServices.openUrl(QUrl.fromLocalFile)`；异常记日志 | 积木 api `openOutDir()` → `shell:open` | 路径解析占位符 `{data}` 口径一致；创建失败 / 打开失败只记日志 | 可 |
| L-26 | `page.py:302-306` | 退出收口 `shutdown`：应用 `aboutToQuit` 时停止服务、隐藏悬浮窗；只连接一次（`_connected_quit`） | 主进程退出钩子 `terminateLiveDaemon()` + 悬浮窗销毁；对齐 pipeline-daemon 收口范式 | 应用退出时 daemon 走 quit 宽限 + killProcessTree；悬浮窗随主窗销毁；页面卸载不 terminate | 可 |
| L-27 | `page.py:214-226` | 服务惰性构造 `_ensure_service`：首次使用才建 `queue.Queue(maxsize=200)` 与 `LiveService(LiveConfig.load(), queue)`；`aboutToQuit` 单次连接 | 主进程 daemon 懒启动（对齐 `PipelineDaemonService.start()` 单飞范式） | 首启失败置 failed 不伪造 ready；队列容量口径记录在案（TS 事件缓冲另定，不抄 200） | 可 |
| L-28 | `page.py:143-146,309-317` | 队列轮询 `_drain`：QTimer 80ms，每轮最多排空 20 条 `ui_queue` 消息 | TS 侧由 `live:state / live:cues / live:log` 独立平面事件驱动，无轮询 | 不要求复刻 80ms 轮询节奏；口径要求：事件不丢、积压时有界、乱序帧按 seq 丢弃 | 可 |
| L-29 | `page.py:319-339` | 事件分发 `_handle`：按 `type` 分派 —— `cues` upsert 并推悬浮窗；`error` 记日志；`drop` 记「丢段：…」；`stopped` 复位 UI；`started` 回填 SRT 标签；`config` 触发悬浮窗 `apply_ui()` | 积木 hooks 按三个事件平面（`live:state / live:cues / live:log`）订阅分派 | 七类 kind（含 `stopped`）的页面动作映射一致；未知 kind 忽略不崩 | 可（信封与映射）；真实 cue 载荷不可验 |
| L-30 | `page.py:341-357` | 状态文本合成 `_update_status`：从 stats 读 router.state / bus.pending / bus.dropped_oldest+dropped_stale / cloud.last_latency_s / segments_produced / asr_configured / local_configured / calib.normalized，拼 L-14 文案 | `features/live/components/StatusCard.tsx` 选择器 | 字段来源与 L-14 文案口径一致；缺省字段按「未配置/未安装/直通」兜底 | 可 |
| L-31 | `page.py:362-389` | 字幕 upsert 与截断 `_upsert_cues`：按 seq 入 `_cues`；新 seq 插行；超 300 淘汰最旧并重排行号映射；末尾 `scrollToBottom` | `features/live/hooks/useLiveCues.ts` | seq 幂等 upsert（同 seq 覆盖不追加）；300 条上限；淘汰后行号重排；自动滚底 | 可 |
| L-32 | `page.py:391-406` | 行填充 `_fill_row`：四列 = 格式化毫秒 `MM:SS` / main / sub / `backend` +（`/ 降级`）；degraded 行 main 列深黄前景 | `features/live/components/CueTable.tsx` | 时间格式 `MM:SS`；后端列降级后缀；degraded 着色一致 | 可 |
| L-33 | `page.py:408-412` | 日志追加 `_log`：空文本忽略；`time.strftime("%H:%M:%S")` 打戳后 `appendPlainText` | `features/live/components/LogPanel.tsx` | 时间戳格式与忽略空串口径一致 | 可 |
| L-34 | `page.py:153-165` | 配置回填 `_load_config_to_ui`：读 `source.type / source.wav / calib.mode / srt.enabled` 回填下拉与输入；末尾触发一次 `_on_source_changed` | 积木首挂时以 `live.status` / `live.config.get` 快照回填 | 回填键与默认选中项一致；srt 勾选只读展示回填值 | 可 |

## 2. 悬浮窗行为（`src/features/live/overlay.py`）

| 行为 ID | Python 实现位置 | Qt / 服务侧语义 | TS 目标落点 | parity 判定口径 | 可验证性 |
|---|---|---|---|---|---|
| O-01 | `overlay.py:36-41` | 窗口标志：`Tool \| FramelessWindowHint \| WindowStaysOnTopHint \| NoDropShadowWindowHint`；属性 `WA_TranslucentBackground / WA_ShowWithoutActivating / WA_NoSystemBackground` | 主进程 `live-overlay.ts` 创建独立顶层 `BrowserWindow`：`transparent:true, frame:false, focusable:false, skipTaskbar:true, alwaysOnTop:'screen-saver', showInactive(), 无阴影` | 标志集合一一对应；窗口不抢焦点、不进任务栏、置顶、无框无阴影、背景透明 | 可（窗口参数静态审查）；真实置顶观感需真机 |
| O-02 | `overlay.py:56-67` | 三行结构：`history_label / main_label / sub_label`，均居中、自动换行；纵向排列，边距 `26,14,26,16`，行距 4 | 悬浮窗渲染页 `features/live/overlay/` 三行布局 | 行序 history → main → sub；居中对齐；换行；内边距/行距口径一致 | 可 |
| O-03 | `overlay.py:70-74` | 初始 history / sub 隐藏；应用字体与样式；初始尺寸 `900×140`（首显由 `_fit` 重算宽度） | 悬浮窗渲染页初始态 | 首帧 history/sub 不可见；初始宽度不锁定（以 `_fit` 为准） | 可 |
| O-04 | `overlay.py:77-89` | 字体应用 `_apply_fonts`：族 `ui.font`（默认 Microsoft YaHei UI）；main `size_main`（默认 32）；sub `size_sub`（默认 25）；history 字号 `max(12, size_sub-6)`；main 色 `fg_main`、sub 色 `fg_sub`、history 固定 `rgba(255,255,255,120)` | 悬浮窗渲染页 + `OverlayState.fontMain/fontSub` | 三行字号公式（history=max(12,sub−6)）与颜色口径一致；history 半透明白固定 | 可 |
| O-05 | `overlay.py:91-96` | 背景样式 `_apply_style`：取 `ui.bg`（默认 `#101010`）RGB；alpha `clamp(0.3, 1.0, ui.alpha)`（默认 0.88）；圆角 12px | 悬浮窗渲染页容器样式 | 底色、alpha 钳制区间 0.3–1、圆角 12px 一致 | 可 |
| O-06 | `overlay.py:98-102` | 配置重载 `apply_ui`：重算字体、背景、穿透态并应用（对应页面 `config` 事件 `page.py:337-339`） | overlay 平面收到状态变更后重渲染；`onState` 回推 | 配置变化后三行字号 / 颜色 / 背景 / 穿透态同步刷新 | 可 |
| O-07 | `overlay.py:105-125` | 字幕渲染 `set_cues`：只取非 interim 且 main/sub 非空的终版；history 取倒数第 2 条以前，以 `"  ·  "` 连接后截 **160** 字；main 取末条 `main or sub`；sub 为空或与 main 相同则隐藏；degraded 时 main 用 `fg_degraded`（`#FFB86C`），否则 `fg_main` | 悬浮窗渲染页订阅 `live:cues` 终版快照 | history 条数（最近 2 条之外）、连接符、160 字截断；main 空退回 sub；sub==main 隐藏；降级着色五项口径一致 | 可（渲染规则）；真实 cue 数据不可验 |
| O-08 | `overlay.py:127-137` | 宽度自适应 `_fit`：取光标所在屏（缺省主屏）；宽度 `min(屏宽 × clamp(0.3,1,width_ratio), 屏宽−40)`；固定宽度后 `adjustSize` | 主进程 `live-overlay.ts` 按 `screen-saver` 所在 display 计算宽度 | 宽度公式（ratio 钳 0.3–1、上限屏宽−40）一致；屏选取光标所在屏 | 需真机（多屏/光标屏）；公式可单测 |
| O-09 | `overlay.py:140-146` | 显示 `show_overlay`：未定位过先 `move_to_bottom()`；应用穿透态；`show()` + `raise_()`；置 `_positioned=True` | overlay 平面 `show()`；主进程建窗/显隐 | 首显回底部；显示后置顶抬起；定位标记复位口径一致 | 可 |
| O-10 | `overlay.py:148-149` | 隐藏 `hide_overlay`：`hide()` | overlay 平面 `hide()` | 隐藏不销毁窗口（对齐 Qt 复用实例） | 可 |
| O-11 | `overlay.py:151-164` | 回到底部 `move_to_bottom`：光标屏（缺省主屏）；先 `_fit()`；`margin=ui.margin_px`（默认 40）；水平居中；y = 屏底 − 窗高 − margin；边界钳制到屏内；置已定位 | overlay 平面菜单项 / 首显调用 | margin 40、水平居中、底部对齐、屏内钳制公式一致 | 需真机（跨屏定位）；公式可单测 |
| O-12 | `overlay.py:167-170` | 穿透开关 `set_click_through(enabled)`：写 `ui.click_through` 热更新 + 记录本地态 + 应用 | overlay 平面 `setClickThrough(flag)`；状态持久化到独立 `data/live_overlay.json`（见 ADR D-3 偏差） | 开关双向同步；默认 `false`（与 Qt 一致）；持久化键位见 ADR | 可 |
| O-13 | `overlay.py:172-175` | 穿透应用 `_apply_click_through`：`WindowTransparentForInput` 标志；可见时重新 `show()` 刷新标志 | 主进程 `win.setIgnoreMouseEvents(true, { forward: false })`；关闭时 `setIgnoreMouseEvents(false)` | 穿透时全窗无鼠标输入（含滚轮、菜单、拖动）；关闭后恢复输入；可见态切换立即生效 | 需真机（穿透后桌面交互）；标志语义可静态审查 |
| O-14 | `overlay.py:177-182` | 拖拽按下 `mousePressEvent`：仅左键且**非穿透**时记录偏移；穿透或其他键放行父类 | 悬浮窗渲染页 / 主进程窗口拖拽消息 | 穿透态不响应拖拽；左键记录 `光标−窗左上` 偏移 | 需真机 |
| O-15 | `overlay.py:184-189` | 拖拽移动 `mouseMoveEvent`：拖拽中左键按住则 `move(光标−偏移)` | 主进程置顶窗拖拽（`win.setPosition`） | 拖拽跟手；偏移不跳变；松开结束 | 需真机 |
| O-16 | `overlay.py:191-193` | 拖拽释放 `mouseReleaseEvent`：清空拖拽态 | 拖拽结束回推 `bounds` 持久化 | 释放后拖拽态清除；最终位置记入 bounds | 需真机 |
| O-17 | `overlay.py:195-202` | 滚轮调字号 `wheelEvent`：上行 `+2` / 下行 `−2`；main 钳制 **14–72**；`sub=max(12, main−7)`；热更新持久化；重算字体与宽度 | overlay 平面 `setFontSize(delta)`；钳制在主进程 | 步长 ±2、main 14–72、sub=max(12,main−7) 公式一致；**穿透态滚轮不可用**（无输入，与 Qt 同语义）；字号持久化 | 需真机（滚轮事件）；钳制公式可单测 |
| O-18 | `overlay.py:204-212` | 右键菜单 `contextMenuEvent`：五项 —— 回到屏幕底部 / 点击穿透：开启或关闭（文案随态切换）/ 字号 +2 / 字号 −2 / 隐藏 | 悬浮窗渲染页右键菜单（非穿透态可用）；菜单项映射到 overlay 平面方法 | 五项顺序与文案双态一致；穿透态菜单不可呼出（无输入） | 需真机 |
| O-19 | `overlay.py:214-219` | 菜单字号微调 `_bump(step)`：与滚轮同一钳制公式（main 14–72、sub=max(12,main−7)），持久化并重排 | overlay 平面 `setFontSize(±2)` 复用同一主进程方法 | 菜单与滚轮走同一钳制/持久化路径，结果一致 | 可（公式与复用路径）；触发需真机 |
| O-20 | `overlay.py:221-223` | 关闭事件拦截 `closeEvent`：`ignore()` 后 `hide()` —— 标题栏/系统关闭按钮不销毁窗口 | 主进程拦截置顶窗 `close` 事件，改为隐藏 | 关闭请求只隐藏不销毁；再次打开复用同一窗口 | 可 |

## 3. 服务对外方法与音源工厂（`service.py` / `sources/`）

| 行为 ID | Python 实现位置 | Qt / 服务侧语义 | TS 目标落点 | parity 判定口径 | 可验证性 |
|---|---|---|---|---|---|
| S-01 | `service.py:124-126` | `is_running` 属性：`_running and not _stopping.is_set()` | `LiveStatus.running`；daemon 客户端 state 派生 | 运行态布尔口径一致（停止过程中不计 running） | 可 |
| S-02 | `service.py:128-179` | `start(source_kind=None, device=None)`：幂等（已运行直接返回）；重置 cues/seq/时钟/段计数；重建 bus 与 VAD；sinks 新会话；可选引擎预启动；建线程池（`cloud_workers`）；先起分发线程再起采集线程；采集启动失败回滚到可重试停止态并抛出；成功推 `started` | daemon `live.start` op；params `{ source?, device?, wav? }` | 幂等重复 start；启动失败不留「running 但无采集线程」假态；成功后回 status；采集/依赖缺失落到错误信封 | 不可（采集 + 后端）；信封与回滚分支可验 |
| S-03 | `service.py:181-195` | `_start_source(kind, device)`：清理存活线程；device 入覆盖；kind 入配置热更新；`build_source`；VAD reset；起采集线程 | daemon 内部源装配（不单独出 op） | 源工厂分派三类；VAD 复位；线程命名/守护属性口径记录 | 不可（采集）；wav 装配分支可夹具验 |
| S-04 | `service.py:197-206` | `switch_source(kind, device="")`：未运行只热更新配置；运行中停旧源、清 bus、起新源，推 `source_switched` | daemon `live.switchSource` op | 未运行仅记配置；运行中切换不清云端状态；切换后推事件；设备/音源参数一致 | 需真机（运行中切换采集）；离线配置分支可验 |
| S-05 | `service.py:208-250` | `stop(drain=False)`：`drain=True` 等队列排空（12s 宽限）后关；普通停止立即取消；停源、bus 置 stopping、线程池 shutdown、线程 join（2s 超时）、sinks close、引擎 stop、本地懒启动复位；推 `stopped` | daemon `live.stop` op（params `{ drain? }`） | 立即停止 vs 排空停止两档；资源清理顺序；终态推 `stopped`；重复 stop 幂等 | 可（收口路径）；排空档真实等待需夹具 |
| S-06 | `service.py:253-290` | 采集循环 `_capture_loop`：逐帧 VAD；段起点按音频时钟回推；interim 快照入 bus；终版段编号入 bus；异常记 `采集中断` 推 `error` + `stopped`；音源自然结束（WAV 播完）兜底 `stop(drain=True)` | daemon 内采集线程（TS 不复刻，仅消费事件） | TS 侧不实现采集；口径要求：采集中断必须出 `error` + `stopped`，音源结束走排空收口 | 不可 |
| S-07 | `service.py:292-303` | 分发循环 `_dispatch_loop`：阻塞取段（0.3s 超时）提交线程池；线程池关闭即退出 | daemon 内部分发（测试可注入 fake source / fake-asr 夹具） | 队列 → 线程池分派模型在 daemon 内保留；TS 只见事件流 | 可（夹具口径）；真实采集路径不可验 |
| S-08 | `service.py:305-315` | 段处理 `_handle`：stopping 直接返回；`router.produce(seg)` 异常记 `处理失败 seq=…` 推 `error`；有 cue 则 `_emit` | daemon 内部 worker | 失败不中断循环；错误带 seq；成功结果进广播 | 不可（后端调用）；异常分支可夹具验 |
| S-09 | `service.py:317-318` | 丢段回调 `_on_drop(reason, seg)`：推 `drop`，文案 `<reason> seq=<seg.seq>`（reason = `oldest` / `stale`） | `live:log` / `live:state` 携带丢段计数；drop 事件 kind 保留 | 两类丢段（满队丢最旧 / 超时陈旧）计数与文案口径一致 | 可（队列满 / 陈旧夹具可验） |
| S-10 | `service.py:321-342` | 字幕广播 `_emit`：按 seq 幂等 upsert；迟到 interim 不覆盖终版；文本/译文/interim 变化才发布；cues 超 500 淘汰最旧；取最近 `history_lines` 条随 `cues` 事件推送，带 `newest` | `live:cues` 事件 payload `{ cues: LiveCue[], newest }` | seq 幂等、interim 不覆盖终版、500 条内部上限、history 条数口径一致；事件带 newest seq | 可（内存 upsert 规则）；真实 cue 不可验 |
| S-11 | `service.py:344-352` | 事件推送 `_push(kind, **extra)`：消息 `{ type, t, state, stats, ...extra }`；队列满丢弃 | daemon 事件帧信封（schema EventEnvelope） | 信封字段映射：`type`→事件 kind、`state`→router 状态、`stats`→LiveStats；推送失败不阻塞 worker | 可 |
| S-12 | `service.py:355-377` | 热更新 `apply_hot_update(payload)`：按 `HOT_KEYS` 白名单校验类型（bool 严格、数值为正、str）；applied/rejected 分离；audio.* 命中后回写 VAD 字段；`calib.mode/enabled` 热更新；`source.*` 命中且运行中触发切源；推 `config` 事件 | daemon `live.config.set` op；params 为 dotted-key 补丁；result `{ applied, rejected, status }` | 白名单键集与类型口径一致；未知键进 rejected 不报错；audio/calib/source 副作用分支一致 | 可（白名单校验纯内存） |
| S-13 | `service.py:379-383` | SRT 路径 `srt_path()`：在 sinks 中找 `name=="srt"` 的 sink，返回其 `path`，无则空串 | `LiveStatus.srtPath` | 路径取自 srt sink 实际文件；未启用/未产出为空串 | 可（字段映射）；真实文件不可验 |
| S-14 | `service.py:385-399` | 统计快照 `stats()`：`running / router / bus / source / vad / local / cloud / calib / sinks / srt / asr_configured / local_configured / segments_produced / uptime_s / last_error` | `LiveStats`（schema 逐段定型） | 顶层字段名与嵌套结构一致；`uptime_s` 秒、`last_error` 脱敏；缺省后端给空对象 | 可（结构映射）；真实计数不可验 |
| S-15 | `sources/__init__.py:15-32` | 音源工厂 `build_source(cfg, name, **overrides)`：`wav` → `WavSource`（realtime/loop/frame_size）；`loopback/mic` → `SoundcardSource`；未知 kind 抛 `ValueError` | daemon 内部源装配；`live.start`/`switchSource` 的 source 枚举校验 | 三类分派一致；未知 kind 拒为 `invalid-source`；WAV 格式不符报错不静默重采样（`wav.py:31-36`） | 需真机（loopback/mic）；wav 分支可夹具验 |
| S-16 | `sources/__init__.py:10-12` → `soundcard_source.py:29-41` | 设备枚举 `list_devices(kind)`：loopback 取 loopback 麦克风 + 默认扬声器口；mic 取普通麦克风 + 默认麦克风口；返回 `[{ name, channels, default }]`；未知 kind 抛 `ValueError` | daemon 枚举结果经 `live.status` 或专用结果带回页面 | 设备对象三字段一致；default 标记口径一致；依赖缺失抛可识别错误 | 需真机（本机 soundcard 未装，落到 `backend-unavailable`/缺依赖降级） |

## 4. 事件 kind（`service._push` 发出，`service.py`）

| 行为 ID | Python 实现位置 | 事件语义 | TS 目标落点 | parity 判定口径 | 可验证性 |
|---|---|---|---|---|---|
| E-01 | `service.py:179` | `started`：采集线程起来后推送；页面回填 SRT 标签 | `live:state` / `live:cues` 平面启动态；schema `started` 事件 | 启动成功后首帧携带 running=true 与初始 stats；与 `stopped` 成对 | 可（握手帧）；真实采集不可验 |
| E-02 | `service.py:341` | `cues`：字幕变化推送，payload `cues`（最近 history_lines 条）+ `newest` seq | `live:cues` 事件平面 | 载荷为终版 + interim 混合快照（对齐 `_emit` 发布集）；newest 单调；页面按 seq upsert | 不可（依赖后端产出）；信封形状可静态校验 |
| E-03 | `service.py:283,312` | `error`：采集中断 / 段处理失败；`message` 为脱敏错误摘要 | `live:log` 平面 err 级 + `live:state` lastError | 错误不中断服务循环；消息脱敏；页面记日志并更新 lastError | 可（异常分支夹具可触发） |
| E-04 | `service.py:318` | `drop`：满队丢最旧 / 陈旧超时丢弃；`message` 含 reason 与 seq | `live:log` 平面 warn 级；stats.bus 计数同步 | 两类 reason 文案一致；计数进入 bus 统计 | 可（队列夹具） |
| E-05 | `service.py:250,285` | `stopped`：正常停止或采集异常收口后推送；页面复位 UI | `live:state` 平面 running=false；schema `stopped` 事件（**裁决修正：任务书枚举漏列，源码实有**，见 ADR §裁决修正 R-1） | 停止终态必须推 `stopped`；页面据此复位按钮与状态文案 | 可 |
| E-06 | `service.py:375` | `config`：热更新完成；`message` 汇总 `applied=… rejected=…`；页面触发悬浮窗 `apply_ui()` | `live:state` 配置快照刷新；overlay 收到重载 | applied/rejected 回传；配置变更后悬浮窗样式同步 | 可 |
| E-07 | `service.py:206` | `source_switched`：运行中切源完成推送 | `live:state` 音源字段刷新；schema `source_switched` 事件 | 切换后状态反映新音源；未运行切源不推本事件（只记配置） | 需真机；离线配置分支可验 |

## 5. 覆盖统计（口径）

- 统计口径：本表每个 ID 一行；`§1` 控件 + 交互、`§2` 悬浮窗行为、`§3` 服务方法/工厂、`§4` 事件 kind 四类合计。无「其他」兜底行。
- 控件/交互：`§1` L-01 … L-34 共 **34** 条。
- 悬浮窗：`§2` O-01 … O-20 共 **20** 条。
- 服务方法/工厂：`§3` S-01 … S-16 共 **16** 条。
- 事件 kind：`§4` E-01 … E-07 共 **7** 条。
- **总条目数：77**（脚本复核见 `docs/round9/c-0-report.md` §3）。
- 可验证性计数（行首档位口径，脚本 `c-0-breakdown.json`）：**可 55 / 需真机 15 / 不可 7**；分组：L 29/3/2，O 12/8/0，S 9/3/4，E 5/1/1。
- 覆盖缺口：**22 条**（需真机 15 + 不可 7）。本机因 soundcard 缺失、引擎目录不存在、外网禁止而无法端到端验证的行为，已在各行标注降级语义；冻结不要求这些行为在本机产出真实字幕。
