# B-0 决策记录（ADR）：流水线接真（I6，pipeline daemon 化）

- 日期：2026-11-29；状态：**冻结草案**（先落盘再实现；B-1 接线前若需改动须出新稿等批）。
- 盘点依据：`docs/round8/pipeline-inventory.md`（文件:行号证据）。
- 契约：`contracts/pipeline-service.schema.json`。
- 硬边界：本包不改任何业务代码，`pipeline.py` 一行不动；B-1/B-2/B-3 继承本 ADR 全部冻结项。

## 1. 冻结决策

### D1. 常驻 Python daemon：`_pipeline_daemon.py`

- 新增 `src/features/_pipeline_daemon.py`（Python 生产根），仿 `src/features/_player_daemon.py`：stdin/stdout 行分隔 JSON、显式 UTF-8；请求帧 `{id, op, ...params}`，响应帧信封对齐 `library-service.schema.json`（`version/requestId/op/ok/status/error/result`）；事件帧 `pipeline:state` / `pipeline:log`。
- daemon 只构造并持有一个 `features.pipeline.pipeline.Pipeline` 实例，把 9 个 op 转成对 `Pipeline` 既有方法的调用；**不复制状态机、不重写调度逻辑**（inventory §0、§4、§5 已确认状态机/并发/持久化全在 `Pipeline` 内且与 Qt 控件解耦）。
- daemon **禁止 import** `features.pipeline.page`（QtWidgets/QtGui/QtSvg 硬依赖，inventory §12）。

### D2. 单实例锁（pid 校验 + 陈旧锁回收）

- 锁文件：`<data-root>\pipeline_daemon.lock`（`--data-root` 可覆盖数据根；`--state-file` 另指状态文件时锁仍随数据根）。内容含 `pid` + 启动时间 + 协议版本（`protocol`）。
- 启动时：锁不存在 → 直接占用；锁存在 → 读 pid：
  - pid 不存在（进程已退出）→ 判陈旧，回收并重占，写日志；
  - pid 存在但**进程名 / 命令行不属于本 daemon** → 判陈旧（避免误占别人进程的 pid 复用），回收并重占，写日志；
  - pid 存在且确为本 daemon 实例 → 拒绝第二个实例，错误码 `already-running`，非零退出。
- **不许无脑删除别人的锁**：任何回收都先做 pid 存活 + 身份（进程名/命令行）双重校验，校验不过只报错不删。
- 退出（`quit` / stdin EOF / 致命错误）释放锁；崩溃残留由下一次启动的陈旧回收兜底。

### D3. 状态持久化：现有 `pipeline_state.json` 单源，不建第二份状态文件

- daemon 构造 `Pipeline(..., state_path=<解析后的状态文件路径>)`；`Pipeline.__init__` 已支持 `state_path` 参数（`pipeline.py:1524-1532`），**无需改 pipeline.py**。
- 生产默认路径仍为 `STATE_FILE = engine.DATA_DIR/pipeline_state.json`（`pipeline.py:63`），与 Qt 同源；daemon 内存状态与落盘状态只允许这一份，禁止在 TS 侧或 daemon 侧另存 job 状态快照作为事实源。
- **崩溃重启预算 ≤3 归 B-2 的 TS supervisor**：B-1 只负责给出确定性退出码与崩溃标记文件（供 supervisor 计数与判定），**不自行实现重启循环**；B-2 的主进程客户端仿 `player-daemon.ts` `PLAYER_RESTART_LIMIT=3` 实现重启预算。两边报告各自声明，不得都写「我们实现了 ≤3」。恢复语义沿用 `Pipeline._load` 的 `RUNNING→READY` / `READY→WAITING` / DONE 产物缺失回退（inventory §7），daemon 不自行改写恢复规则。

### D4. 退出收口：`quit` + 落盘；页面卸载不 terminate（跨页存活）

- 应用退出钩子发 `pipeline.quit`：daemon 调 `Pipeline.close()`（强制落盘，`pipeline.py:1740-1757`）→ 释放锁 → 回 bye → 进程退出；宽限后仍不退出再走 killProcessTree（照 player daemon 收口教训）。
- **页面卸载/切页不调 quit、不 terminate**：与 Qt 一致——`Pipeline` 生命周期归宿主（`MainWindow`），页面仅 `defer(attach)` 绑定（inventory §12）；TS 侧 daemon 生命周期归主进程，不随 renderer 页面挂载/卸载销毁。

### D5. 业务通道 33 → 34；`pipeline:state` 独立平面不计通道

- 业务 invoke 通道只新增 **1 个**：`pipeline:command`（计数 33 → 34）。所有 9 个 op 经这一条 invoke 通道下发，op 名点分（`pipeline.start` … `pipeline.quit`），与 `library:scan` 等既有单通道多 op 模式一致。
- `pipeline:state`（主→渲染快照）与 `pipeline:log` 为**独立事件平面**，照 `player:state` 既有口径（`shared/player-contract.ts:6-7,17-20`；`ipc-contract.ts:19-20`）：不进入 `IpcContract`、不计入 30/33/34 业务通道计数、不进 `IpcEventContract` 计数。理由：它们是常驻 daemon 的状态推送流，与 `player:state` 同性质；业务通道计数只统计 renderer 主动 invoke/handle 的请求-响应通道。
- 「打开目录」**复用 A 阶段已落地的 `shell:open`**，不新增通道（inventory §12 页面 `open_btn` 行为迁移到 TS 侧调 `shell:open`）。

### D6. 九个 ops 与既有 Pipeline 方法映射

| op | Pipeline 既有入口 | 语义（对齐 inventory §9/§10） |
|---|---|---|
| `pipeline.start` | `manual_evaluate()` + 自动泵；可选 `igniteExisting` | 手动点火/评估入队；存量任务默认不自动点火 |
| `pipeline.status` | `job_list()` / `auto` / `max_workers` / `_running` | 全量状态快照 |
| `pipeline.addLink` | `add_link(url)` `pipeline.py:1689` | 新增链接任务；非 http(s) → `invalid-url` |
| `pipeline.retry` | `retry(jid, stage=None)` `:2151` | 重置 FAILED/SKIPPED 阶段；job 不存在 → `job-not-found` |
| `pipeline.clear` | `clear_jobs()` `:1630` | 清进度记录，**不删文件**；返回 `(now, deferred)` |
| `pipeline.scan` | `registry.refresh()` + `manual_evaluate()` | 立即扫描并评估 |
| `pipeline.setAuto` | `set_auto(flag)` `:1599` | 自动开关，持久化 config.json |
| `pipeline.setWorkers` | `set_workers(n)` `:1616` | 并发槽 1–8，钳制 + 持久化 + 补泵 |
| `pipeline.quit` | `close()` + 落盘 + 释放锁 | 退出收口 |

- **不补 `pipeline.setAiCalib` op**：严格 9 个 op。`ai_calib` 在页面只读展示；若 B-2 真需要切换，单独回来批。

### D7. 不碰下游实现

- daemon 只包 `features.pipeline.pipeline.Pipeline`；**不 import、不改** download / transcribe / translate / calib / publish / merge 任何下游实现。
- `pipeline.py` 不改。确有必要改时：先出 patch 文稿（差异行 + 理由 + 漂移评估）等批，不许直接改源文件。
- 配置持久化沿用全局 `data/config.json`（`pipeline_auto / pipeline_ai_calib / pipeline_workers`），不新建第二份配置。

### D8. `--fake-stages`：默认关闭，仅测试可用；防误开闸

- daemon 启动参数 `--fake-stages`（等价环境变量 `VT_PIPELINE_FAKE_STAGES=1`）；**默认关闭**。fake 实现切点见 inventory §14（替换 `STAGE_BY_KEY[key].run`，不改 pipeline.py）。
- **防误开闸（硬约束）**：`--fake-stages` 与生产状态文件（默认 `STATE_FILE`，未被 `--data-root`/`--state-file` 指到临时目录）同时出现时，**直接拒绝启动并报错退出**：stderr 打印 `refuse: fake-stages on production state`，退出码非零。唯一豁免：显式传 `--allow-prod-state`；**产品启动参数里永远不带这两个参数**（`--fake-stages` 不进产品 spawn 命令行；`--allow-prod-state` 仅 B-3 排障专用且留痕）。
- 理由：生产状态里可能有 `RUNNING` 任务，按 `RUNNING→READY` 幂等语义会被重新排队；若 fake-stages 关闭而真阶段执行体接管，会触发真实下载/ASR/翻译/校准网络请求，直接违反「真实外网 0 请求」。
- 产品路径校验清单：spawn 参数白名单不含 `--fake-stages`；构建/打包脚本不注入该环境变量；产品启动日志可复核数据根指向生产、fake 标记为 off。

### D9. 错误码 / 载荷 / 推送频率定稿（B-1 裁决后冻结）

- 错误码枚举（schema `ServiceError.code`）：`invalid-request`、`invalid-url`、`job-not-found`、`workers-out-of-range`、`engine-error`、`refuse-prod-state`、`already-running`、`timeout`、`canceled`、`internal`。`already-running` 专用于单实例冲突，不复用 `internal`。
- 响应信封：`{version, requestId, op, ok, status, error, result}`；失败 `error` 为 `{code, message, detail, retryable}`，`detail` 必须脱敏。
- **评估周期**：daemon 自持 tick **1000ms** 调 `registry.refresh()` + `manual_evaluate()`（headless 无 Qt 事件循环，V-1）。
- **推送口径（裁决）**：
  - `pipeline:state` 事件只推**差分**：状态真有变化才推；载荷含变更的 job / 开关 / 并发槽 / 在跑槽，未变化的字段缺省；`seq` 单调递增，renderer 丢乱序/过期帧。
  - **每次 op 的响应都返回全量 `status`**（`auto/workers/running/jobs[]`），renderer 主动拉取时拿全量；事件流只负责增量通知。
  - **不额外发心跳帧**（不设 heartbeat 事件）；存活判定归 B-2 supervisor。
- 日志走独立 `pipeline:log` 平面，逐条不合并。

### D10. 生产状态文件保护（最高等级，与 `subtitle_learned_kb.json` 同档）

`data/pipeline_state.json` 是真实用户数据（基线：size 930,606 B；mtime 2026-11-27 21:54:38；232 个 job），**不是测试文件**。以下四条对 B-1/B-2/B-3 全部生效：

1. **测试/daemon 起停/electron 冒烟一律不得写该文件**。daemon 必须支持 `--data-root`（或 `--state-file`）显式覆盖；测试全部指向 `%TEMP%` 下临时数据根 + 临时下载目录。默认值仍指向生产 `DATA_DIR`（与 Qt 同源），但**测试路径禁止用默认值**。
2. **防误开闸**：见 D8（fake-stages × 生产状态共存即拒绝启动，`refuse: fake-stages on production state`，非零退出；豁免 `--allow-prod-state`，产品不带）。
3. **指纹**：从 B-0 起，把 `data/pipeline_state.json` 加入指纹清单（sha256 + size + mtime_ns），每个 B 包开跑前/跑完后各记一次，**逐位一致才算 PASS**；任何漂移单列红灯，**不适用**「外部漂移不判红」豁免。
4. **B-3 外网证明**须含「从未对生产状态起过 daemon」：状态文件 A/B 指纹 + daemon 启动参数日志（数据根指到 `%TEMP%`）+ 0 网络请求证据，三者齐备才算数。
5. 盘点/报告只看结构、抽样几条，**不得把 930 KB 内容整段抄入文档或读入上下文**。

### D11. Qt 依赖实测结论与解法（决定 B-1 可行性）

实测日志：`docs/round8/logs/b-1-qt-probe.log`（**一模块一全新子进程**，exit 0）。

> **勘误**：B-0 早先 `b-0-import-chain.log` 采用同进程顺序测量，第二次测量被第一次已加载模块污染，得出 pipeline `qt=0` 的假象；该 0 值**已弃用**，不留错版本。以下数字为全新子进程实测。

| 模块（全新子进程） | 新增模块 | Qt 模块数 | 导入耗时 ms |
|---|---:|---:|---:|
| `features.library.media_registry` | 191 | 30 | 1449.98 |
| `features.pipeline.pipeline` | 193 | **30** | 1406.49 |
| `features.pipeline.page` | 217 | 33 | 1800.54 |

- `pipeline.py:56 from features.library.media_registry import KIND_BY_EXT`：registry 在本机 PySide6 已安装环境下连带加载 `PySide6.QtCore` + `shiboken6` 等 30 个 Qt 模块。**daemon 会连带 import 这 30 个模块**；只要不建 QApplication、不起 Qt 事件循环，仍可 headless 运行。
- `page.py` 再追加 `QtGui/QtSvg/QtWidgets`（共 33），daemon **禁止 import**。
- **冷启动耗时**：B-1 必须实测 daemon 冷启动到 ready 的耗时并在报告给数字；若 **>3s** 在报告标红说明取舍（当前模块导入单项约 1.4s 量级，daemon 进程总冷启动以实测为准）。

解法：

- daemon 只 import `features.pipeline.pipeline`；**不 import `page.py`**，即可避开 QtWidgets/QtGui/QtSvg。
- registry 传递加载 QtCore 绑定：`import` 阶段载入模块但**不创建 QApplication、不建事件循环**。daemon 构造 `MediaRegistry(use_watcher=False)`（`media_registry.py:139` 参数已存在），watcher/QTimer 不实例化；headless 下目录感知由 daemon 自持 1000ms tick（D9）兜底，不依赖 Qt 事件循环。
- 无 Qt 环境：pipeline 自身 try/except shim 已存在（`pipeline.py:45-53`），走降级路径；registry 侧 `_HAS_QT=False` 分支同样已存在（`media_registry.py:22-27`）。
- **不采用**「复制状态机到 daemon」：状态机/并发/持久化/崩溃恢复均在 `Pipeline` 内且解耦 Qt；复制会产生双份调度逻辑与漂移风险（下载/转录/校准语义需逐行对齐，长期不可维护）。

## 2. 备选方案（未采纳，留档）

| 方案 | 描述 | 未采纳理由 | 残留风险 |
|---|---|---|---|
| 复制状态机到 daemon | 把 8 阶段状态/队列/落盘在 daemon 侧重写一份，`Pipeline` 仅作库调用 | 双份调度逻辑漂移；与 D7「不碰下游/不改 pipeline.py」相悖；inventory §4/§5 证明现有实现已解耦可直接包 | 低（不实施） |
| 每请求一进程（仿 python-cli） | 每个 op 起一次 Python 进程 | 流水线是长任务常驻模型，内存队列/在跑线程/并发槽无法跨进程保持；与 player daemon 常驻模式不一致 | — |
| 事件推全量快照 | 每帧带全量 jobs[] | 裁决改为差分事件 + 每 op 响应回全量 status（D9）；全量事件帧在高频变更下冗余过大 | 差分合并态由 daemon 侧收敛，renderer 以 op 全量响应兜底 |
| 把 registry watcher 搬进 daemon | 保留 QFileSystemWatcher 即时感知 | headless 无 QApplication，watcher 不触发；周期 refresh 已够 parity | 大目录高频变更下感知延迟略高于 watcher |

## 3. 影响面（B-1 落地时改动清单，本包不动）

### 3.1 Python 生产根（`D:\Agent Work\软件开发\视频工具箱`）

**新增**：

- `src/features/_pipeline_daemon.py`：常驻 daemon 入口；argparse 参数 `--data-root` / `--state-file` / `--fake-stages` / `--allow-prod-state` / `--log`；锁文件管理；stdio JSON 行循环；op 分发到 `Pipeline`；事件桥接（`_Emitter` listener → stdout state/log 帧）；headless 周期 tick。
- 测试夹具（`tools/` 或对应测试根，B-1 定位置）：fake-stages 实现、临时数据根/下载目录夹具、单实例锁测试。

**不改**：`pipeline.py`、`page.py`、`media_registry.py`、download/transcribe/translate/calib/publish/merge 下游实现。

### 3.2 TS 工程根

**契约/共享**：

- `src/shared/ipc-contract.ts`：`IpcContract` 增 `pipeline:command`；`IPC_CHANNELS` / `FEATURE_IPC_CHANNELS`（归 `pipeline` 组）/ `PRELOAD_INVOKE_CHANNELS` / `IPC_CHANNEL_LIST` 同步；头部计数注释 33 → 34。
- 新增 `src/shared/pipeline-contract.ts`（仿 `player-contract.ts`）：`pipeline:command` invoke 类型、`pipeline:state` / `pipeline:log` 独立平面常量与载荷类型、daemon wire 帧类型。
- `src/shared/types.ts`：`PipelineApi` 方法签名 / 错误码类型（B-1 对齐 schema）。

**主进程**：

- `src/main/services/pipeline-daemon.ts`：常驻 daemon 客户端（仿 `player-daemon.ts`：spawn、ready 握手、崩溃重启 ≤3、quit 收口、killProcessTree、transport 可注入）。
- `src/main/ipc/`：注册 `pipeline:command` handler → daemon 客户端；`pipeline:state/log` 事件转发 renderer。
- `src/renderer/src/features/pipeline/`：新积木 `api.ts` / `page.tsx` / `components/` / `feature.json`（services 声明 `pipeline.command` 通道；`shell.open` 复用既有）。

**退役（B-2）**：`PipelinePage.tsx` 整页替换；`legacy-pages.tsx` 删 pipeline 登记；`mock.ts` 删 `PIPE_LOGS/PIPELINE_JOBS/StageState/PipelineJob` 与 `BG_PAGES` 条目；pages.css/components.css pipeline 专属类随新组件重写（清单见 inventory §13）。

### 3.3 通道 33 → 34 执法点（B-1 逐条改，本包不改）

| 文件 | 执法点 |
|---|---|
| `src/shared/ipc-contract.ts` | L12 注释计数；L224 注释；`IpcContract` 增键；`IPC_CHANNELS` L142-176；`FEATURE_IPC_CHANNELS` L193-211 增 `pipeline` 组；`PRELOAD_INVOKE_CHANNELS` L226-260；`IPC_CHANNEL_LIST` L287 |
| `src/main/ipc/ipc-registry.test.ts` | L6-8 注释；L117/L120 通道数组；L122-132 `ALL_CHANNELS`；L167-185 `REAL_FEATURES`；L230 标题、L232 `length 33`；L263 `owned.length 33`；L264 `Set size 33`；L313 标题、L315 preload keys 33；L560 标题「17 个功能」、L568 `handlers.size 33` |
| `tools/settings/ipc-contract.test.ts` | L4 注释；L107 清单注释；L256 preload length 33；L379 `all.size 33`；L446 invoke 计数 33；L520 `owned.size 33`；L521 `IPC_CHANNEL_LIST.length 33`；L313/324/339/348/357/367/377 成员断言文案 |
| `tools/subtitle/contract.test.ts` | L78 标题；L80 `channels.length 33`；L81 Set 33；L83 `owned.length 33`；L85 Set 33 |
| `tools/library/contract.test.ts` | L4/L9 注释；L102 标题；L107 `list.length 33`；L108 Set 33 |
| `src/main/ipc.ts` | L87 注释 33 |

> 行号为 B-0 盘点基线；接线前重新 grep 确认 33 计数未漂移。

### 3.4 check-blocks 登记判断

- `pipeline:command` 是 pipeline 功能自有通道（同 `library:scan`），**不是**跨功能宿主服务；`tools/gates/check-blocks.mjs` 的 `HOST_SERVICE_METHODS`（L634-642，仅 status/info/dialog/settings）**不需要**登记新方法。
- 新积木 `feature.json.services` 声明本功能通道条目（仿 `library/feature.json:14-39`）；`manifest-service-undeclared` 规则对自有通道不触发。
- 若 B-1 复用 `settings:pickDirectory`（下载目录选择），按既有 `settings.pickDirectory` 服务 id 声明，不新增宿主方法。

## 4. 契约摘要（详见 `contracts/pipeline-service.schema.json`）

- 9 op：`pipeline.start / status / addLink / retry / clear / scan / setAuto / setWorkers / quit`。
- 事件：`pipeline:state`（**差分**，状态真变才推；全量 status 由每次 op 响应带回）、`pipeline:log`；独立平面，不计业务通道；不发心跳帧。
- 错误码：`invalid-request / invalid-url / job-not-found / workers-out-of-range / engine-error / refuse-prod-state / already-running / timeout / canceled / internal`。
- 阶段枚举：`download / merge / transcribe / translate / calib1 / calib2 / publish / package`；状态枚举：`waiting / ready / running / done / failed / skipped`。

## 5. 偏离建议（盘点中发现、与冻结方向不完全一致的点；需裁决，不默默改）

| 编号 | 偏离点 | 建议 | 理由 | 风险 |
|---|---|---|---|---|
| V-1 | registry 在 headless daemon 内仅能周期 refresh，无 watcher 即时感知 | **已裁决**：daemon 自持 **1000ms** tick 调 `refresh + manual_evaluate`（D9） | 无 QApplication 时 QFileSystemWatcher/QTimer 不触发（inventory §11） | 大目录变更感知延迟；与 Qt watcher 存在微小 parity 差 |
| V-2 | `Pipeline` 构造即 `_load()`（`pipeline.py:1549`），指向临时状态文件时首启为空；指向生产文件会读入 232 条真实 job | daemon 启动参数解析先于构造；测试强制临时数据根；生产路径默认值保留 | 见 D3/D10；`state_path` 覆盖位已存在，无需改源 | 误指生产文件即触发真实重排（D8 防误开闸兜底） |
| V-3 | publish 阶段在 AI 可用时走 LLM 网络（`publish_material.py:303-309`）；fake-stages 需连 publish 切点一并替换 | 8 阶段 fake 切点清单见 inventory §14，publish 替换 `_stage_publish_run` | B-3 外网 0 请求要求所有网络阶段均被 fake 覆盖 | 漏替 publish 会在 AI 配置存在时发请求 |
| V-4 | download run 内部按 `job.kind` 分派链接/目录两分支 | fake 实现按 link/watch 两类各造夹具；替换整体 `_stage_download_run` | inventory §14 切点说明 | 只替子函数会漏掉另一分支语义 |
| V-5 | `set_ai_calib` 既有方法无事件广播（`pipeline.py:1610-1614`） | **已裁决**：不补 `pipeline.setAiCalib` op，严格 9 op；`ai_calib` 页面只读展示；B-2 若需切换单独回来批（D6） | 任务书 9 op 未含 setAiCalib；冻结范围不扩 | renderer 校准开关状态需经 status 只读同步 |

## 6. 裁决记录（B-1 开工前已拍板，原未决项关闭）

1. **tick 间隔**：1000ms 评估周期；`pipeline:state` 只推差分，每次 op 响应回全量 status；不发心跳帧（D9）。
2. **`already-running`**：进错误码枚举，单实例冲突专用，不复用 `internal`（D2/D9）。
3. **`setAiCalib`**：不补 op，严格 9 个；`ai_calib` 页面只读（D6/V-5）。
4. **锁文件**：`<data-root>\pipeline_daemon.lock`，内容 pid + 启动时间 + 协议版本；陈旧判据＝pid 不存在，或 pid 存在但进程名/命令行不属于本 daemon → 回收并写日志，不无脑删别人的锁（D2）。
5. **崩溃重启 ≤3 归 B-2**：B-1 只给确定性退出码 + 崩溃标记文件；重启预算由 TS supervisor 实现（D3）。
