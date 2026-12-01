# B-1 报告：流水线 daemon 落地（I6 · Round8）

- 日期：2026-11-29
- 范围：**B-1 冷启动恢复幂等 + 单实例 + quit 落盘**；不进 B-2。
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`；TS 根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`。
- 契约：`contracts/pipeline-service.schema.json`；裁决与冻结：`docs/round8/pipeline-adr.md`；盘点：`docs/round8/pipeline-inventory.md`。
- 硬边界：`pipeline.py` 与下游 download/transcribe/translate/calib 实现**一行未改**；B-1 仅新增 daemon / cli / 测试与 additive 注册。

## 0. 生产状态文件保护（落实方式，单列）

`data/pipeline_state.json` 为真实用户数据（基线 size **930,606 B**、mtime **2026-11-27 21:54:38**、sha256 **CFA941A7945996E1F7D24C8EE523F16A9E9CE8AD54FA39072C72D7243AA46775**，232 job）。B-1 落实方式：

1. daemon 提供 `--data-root`（导入引擎前落 `VT_DATA_ROOT`）与 `--state-file` 两个显式覆盖位；**全部测试子进程数据根指向 `%TEMP%` 临时目录**，禁止使用默认生产路径。
2. 防误开闸：`--fake-stages` 与生产 `STATE_FILE` 同时出现 → 启动期直接拒绝，stderr 打印 `refuse: fake-stages on production state`，**非零退出码 3**；仅 `--allow-prod-state` 豁免（产品启动参数不带）。拒绝发生在构造 `Pipeline` 之前，不加载、不写生产状态。
3. 指纹：`pipeline_state.json` 与 `subtitle_learned_kb.json`、`calib_core/**` 同档纳入 A/B 清单（sha256 + size + mtime_ns），跑前/跑完各记一次，逐位一致才算 PASS；漂移单列红灯，不享外部漂移豁免。
4. 本包未对生产状态起过 daemon：所有 daemon 子进程启动参数均带 `--data-root <%TEMP%>`（见测试日志）；生产根目录无 `pipeline_daemon.lock` / `pipeline_daemon.crash.json` 残留；B-3 外网证明所需三证据（状态 A/B 指纹 + 启动参数日志 + 0 网络请求）在 B-1 已备齐前两项。

## 1. 新增 / 改动文件（路径 + 行数）

| 类型 | 路径 | 行数 | 说明 |
|---|---|---:|---|
| 新增 | `src/features/_pipeline_daemon.py` | 649 | 常驻 stdio JSON 行协议 daemon；9 op 分发；单实例锁；差分 state 帧；tick 1000ms；quit 落盘；崩溃标记 + 确定性退出码 |
| 新增 | `src/features/_pipeline_cli.py` | 60 | 薄壳，注册 `pipeline-service`；handler 内延迟导入 daemon |
| 改动（additive） | `src/agent_cli.py` | 213（+5） | 仅追加 `setup_pipeline_service(sub)` 注册块（3 行注释 + import + 调用），无既有行改动 |
| 新增 | `tools/pipeline/lib/harness.mjs` | 279 | 真 spawn 长连接夹具：握手/按 requestId 关联响应/事件收集/拒绝用例/受保护指纹 |
| 新增 | `tools/pipeline/python.test.ts` | 231 | B-1 端到端测试（6 个用例，全部临时数据根 + `--fake-stages`） |
| 改动 | `contracts/pipeline-service.schema.json` | 531 | 错误码补 `already-running`；`StateEvent` 改差分载荷；各 op 结果允许带回全量 `status` |
| 改动 | `docs/round8/pipeline-adr.md` | 194 | D2 锁规格 / D3 重启预算归 B-2 / D6 不补 setAiCalib / D9 裁决口径 / D10 生产保护 / D11 Qt 实测 |
| 改动 | `docs/round8/pipeline-inventory.md` | 229 | §0 Qt 表改为全新子进程实测值；旧同进程顺序测量 0 值标注弃用 |
| 改动 | `package.json` | +1 行 | `test:pipeline:python` 脚本 |

**未触碰**：`src/features/pipeline/pipeline.py`（mtime 2026-11-26 09:07:29）、`feature.py`、`__init__.py`；download/transcribe/translate/calib 下游实现；`page.py`（B-2 退役）。

## 2. Qt 依赖实测（全新子进程重测，修正 B-0 假象）

日志：`docs/round8/logs/b-1-qt-probe.log`（一模块一全新子进程，三组 exit 0）。

> **勘误**：B-0 早先 `b-0-import-chain.log` 为同进程顺序测量，第二次被第一次已加载模块污染，得出 pipeline `qt=0` 的假象；该 0 值**已弃用**，不留错版本。

| 模块（全新子进程） | 新增模块 | Qt 模块数 | 导入耗时 ms |
|---|---:|---:|---:|
| `features.library.media_registry` | 191 | 30 | 1449.98 |
| `features.pipeline.pipeline` | 193 | **30** | 1406.49 |
| `features.pipeline.page` | 217 | 33 | 1800.54 |

- 传递来源：`pipeline.py:56 from features.library.media_registry import KIND_BY_EXT`，registry 在本机 PySide6 环境连带加载 `PySide6.QtCore` + `shiboken6` 等 30 个模块。
- daemon 只 import `features.pipeline.pipeline`，**不 import `page.py`**（避开 `QtGui/QtSvg/QtWidgets`）；不建 QApplication、不起 Qt 事件循环，`MediaRegistry(use_watcher=False)`，headless 可运行。

## 3. daemon 冷启动耗时（实测 3 次全新进程）

日志/数据：`docs/round8/logs/b-1-coldstart.log`、`b-1-coldstart.json`。

| 次数 | startupMs | 状态文件（临时根） |
|---:|---:|---|
| 1 | 878.58 | `%TEMP%\vt-pipe-cold-*\data\pipeline_state.json` |
| 2 | 1053.31 | 同上 |
| 3 | 986.16 | 同上 |

- **最大值 1053.31 ms，阈值 3000 ms → 绿灯（未超 3s，无需标红取舍）**。
- startupMs 由 ready 帧 `startupMs` 字段带回；采样进程均带 `--data-root <%TEMP%>` + `--fake-stages`。

## 4. 9 op 逐个实测

测试：`tools/pipeline/python.test.ts`（`test:pipeline:python`，6/6 通过，0 失败）。每个成功响应带回全量 `status` 快照（`pipeline.status` 的 result 本身即快照）。

| op | 实测结果 | 证据（测试用例） |
|---|---|---|
| `pipeline.start` | ok，`jobsCount=1`；`igniteExisting` 参数透传 | 用例 1 |
| `pipeline.status` | ok，全量快照 `auto/workers/running/jobs`；初始 jobs=0 | 用例 1（s0/s1/s2）、用例 2 |
| `pipeline.addLink` | ok，`jobId=link_*`，`existing=false`；入队后 jobs=1 | 用例 1 |
| `pipeline.retry` | 命中 job：`ok=true, retried=1`；不存在：`ok=false, error.code=job-not-found` | 用例 1 |
| `pipeline.clear` | ok，`now≥1, deferred=0`；清后 jobs=0 | 用例 1 |
| `pipeline.scan` | ok，`jobsCount=1`（registry.refresh + manual_evaluate） | 用例 1 |
| `pipeline.setAuto` | ok，`auto=false`，落盘 `config.json: pipeline_auto=false` | 用例 1 |
| `pipeline.setWorkers` | ok，`workers=5`，落盘 `pipeline_workers=5`；越界 9 → `workers-out-of-range` | 用例 1 |
| `pipeline.quit` | ok，`saved=true`；收口退出码 0；锁释放、无崩溃标记 | 用例 1 / 2 / 3 |

- 差分推送：`addLink` 后至少一帧 `pipeline:state`（changed/removed + seq）；无心跳帧。
- 配置落盘断言：临时根 `data/config.json` 含 `pipeline_auto=false`、`pipeline_workers=5`；状态文件落在临时根，非生产路径。

## 5. 拒绝用例（防误开闸）

- 命令形态：`_pipeline_daemon.py --fake-stages --state-file <生产 pipeline_state.json>`（子进程不带 `VT_DATA_ROOT`）。
- **退出码 3**；stderr 匹配 `refuse: fake-stages on production state`（错误码 `refuse-prod-state`）。
- 生产状态文件 sha256 / size / mtime_ns 前后逐位一致，未被读取加载、未被写入。
- 豁免位 `--allow-prod-state` 存在但产品启动参数不带。

## 6. 单实例 / 重启幂等 / 收口证据

- **单实例**：第一实例持有 `<data-root>\pipeline_daemon.lock`（pid + 启动时间 + 协议版本）；第二实例启动 → pid 存活且镜像为本 python 解释器，判定冲突，**退出码 2**，stderr 含 `already-running`；不删既有锁。陈旧锁判据：pid 不存在，或 pid 存在但进程镜像非本 daemon 解释器 → 回收并写日志；身份无法确认时保守保留。
- **RUNNING→READY 重启幂等**：预置一条 download 阶段 `running` 的状态文件，第二实例冷启动加载后，该阶段**不再是 running**（复位为 READY/WAITING，沿用 `Pipeline._load` 既有恢复语义，daemon 不改写恢复规则）；任务保留。
- **quit 收口**：响应 `saved=true` 后 `pipe.close()`（内部强制 `_save()` 落盘）→ 释放锁 → 发 `bye` 帧 → 退出码 0；临时根无锁文件、无 `pipeline_daemon.crash.json`。
- **确定性退出码**：0 干净退出；1 崩溃/内部异常（写崩溃标记 `<data-root>\pipeline_daemon.crash.json`：pid + ts + 异常类型 + trace）；2 `already-running`；3 `refuse-prod-state`。

## 7. 指纹 A/B（跑前 / 跑完）

- 清单：`subtitle_learned_kb.json`（kb）+ `calib_core/**`（18 项）+ `data/pipeline_state.json`（prodState），共 **20 项**；字段 sha256 + size + mtime_ns。
- 结果：**A/B 逐位一致，0 漂移**（`b-1-fingerprint-A.json` / `b-1-fingerprint-B.json` / 比对输出）。
- 生产状态：sha256 `CFA941A79459…46775`，size `930606`，mtimeNs `1795787678334166400`，与基线一致。

## 8. 门禁数字

| # | 门禁 | 结果 | 日志 |
|---:|---|---|---|
| 1 | `test:syntax` | 41 个脚本（.js/.mjs），**0 失败** | `b-1-syntax.log` |
| 2 | 新增 `test:pipeline:python` | **6/6 通过，0 失败** | `b-1-pipeline-python.log` |
| 3 | `test:library:python` | **10/10**（基线不变） | `b-1-library-python.log` |
| 4 | `test:ipc`（ipc-contract） | **12/12**，业务通道 **33 不变** | `b-1-ipc.log` |
| 4b | ipc-registry 回归 | **58/58** | `b-1-ipc-registry.log` |
| 5 | `typecheck`（node + web） | **0 错误** | `b-1-typecheck.log` |
| 6 | `build` | main **44** / preload **4** / renderer **151**，exit 0 | `b-1-build.log` |
| 7 | `test:home` | **4/4**，导航 7 项 | `b-1-home.log` |
| 8 | `test:blocks:scan` | **14 规则，0 违规** | `b-1-blocks.log` |
| 附 | schema 实例校验 | 5/5 信封（成功/差分事件/两类错误码）合法 | `b-1-schema-instances.log`；结构 sanity `b-1-schema-check.log` |

## 9. 残留

- 临时数据根：测试夹具落在 `%TEMP%\vt-pipe-*`，进程退出后锁与崩溃标记均已释放/未生成；临时文件由系统临时目录回收，不进入生产目录树。
- 生产目录：无 `pipeline_daemon.lock`、无 `pipeline_daemon.crash.json`；`data/config.json`、`data/pipeline_state.json` mtime/size/sha 未变。
- TS 侧未新增 IPC 通道（`pipeline:state` / `pipeline:log` 为独立事件平面，不计业务 invoke 通道，口径同 `player:state`）；通道数维持 33。

## 10. 职责切分（B-1 / B-2 边界）

- **B-1 已实现**：冷启动恢复幂等（复用 `Pipeline._load`）、单实例锁与陈旧回收、`quit` 落盘收口、确定性退出码 + 崩溃标记文件、9 op stdio 协议、差分 state 帧。
- **崩溃重启 ≤3 次的重启预算归 B-2 的 TS supervisor**：本 daemon **不自行重启**，只提供退出码与崩溃标记供 supervisor 计数。该归属已写入 ADR：`docs/round8/pipeline-adr.md` **D3（L30）** 与 **§6 裁决第 5 条（L194）**；B-2 报告须自行声明重启预算实现，两边不得都写「我们实现了 ≤3」。
- 移交 B-2：`src/main/services/pipeline-daemon.ts` 常驻客户端（spawn、ready 握手、重启预算、quit 收口、进程树清理）、preload/ipc 接线、`PipelinePage` 退役与 mock/css 清理（清单见 inventory §13）。

## 11. 已知限制 / 后续

- headless 下目录感知由 daemon 自持 1000ms tick（`registry.refresh + manual_evaluate`）兜底，不依赖 Qt watcher；与 Qt watcher 存在微小感知延迟差（V-1，已裁决可接受）。
- `ai_calib` 仅随 status 只读同步，不提供 `setAiCalib` op（D6/V-5）；B-2 若需切换单独回来批。
- fake-stages 为测试隔离实现，本地写占位 `.fake` 产物；真实 8 阶段执行体由 B-3 在外网 0 请求口径下验证切点覆盖（V-3/V-4）。
