# B-0 报告：流水线（I6）盘点与冻结

- 日期：2026-11-29；范围：**只读盘点 + 冻结**，不进 B-1。
- 边界：本包不改任何业务代码，`pipeline.py` 一行不动；除新增文档 / 契约 / 日志外无文件变化（§6 证据）。
- 关联交付：`docs/round8/pipeline-inventory.md`、`docs/round8/pipeline-adr.md`、`contracts/pipeline-service.schema.json`。

## 1. 交付清单

| # | 文件 | 行数 | 说明 |
|---|---|---:|---|
| 1 | `docs/round8/pipeline-inventory.md` | 219 | 15 条盘点，逐条带 `文件:行号` 证据 |
| 2 | `docs/round8/pipeline-adr.md` | 178 | 冻结决策 D1–D11 + 备选方案 + 影响面 + 偏离建议 V-1~V-5 |
| 3 | `contracts/pipeline-service.schema.json` | 509 | 9 op 请求/响应 + `pipeline:state`/`pipeline:log` 事件 + 错误码枚举；Draft 2020-12，envelope 对齐 library schema |
| 4 | `docs/round8/b-0-report.md` | 本文件 | 门禁 + 零改动证据 + 回执口径 |

日志（`docs/round8/logs/`）：`b-0-import-chain.log`、`b-0-state-sample.log`、`b-0-syntax.log`、`b-0-typecheck.log`、`b-0-build.log`、`b-0-home.log`、`b-0-blocks.log`、`b-0-ipc.log`、`b-0-ipc-registry.log`（旁证）、`b-0-schema-check.log`、`b-0-fingerprint-A.json`、`b-0-fingerprint-B.json`、`b-0-fingerprint-compare.json`。

## 2. Qt 依赖实测（决定 B-1 可行性）

探针：隔离环境 `import` 后快照 `sys.modules`，逐模块记录新增 Qt 模块；日志 `logs/b-0-import-chain.log`（exit 0）。

| 导入模块 | 新增 Qt 模块 | 数量 |
|---|---|---:|
| `features.library.media_registry` | `PySide6`、`PySide6.QtCore`、`PySide6.support.*`、`shiboken6`、`shibokensupport.*` | 30 |
| `features.pipeline.pipeline` | **无**（`qt_modules: []`；模块自身 0 个新 Qt 模块） | 0 |
| `features.pipeline.page` | `PySide6.QtGui`、`PySide6.QtSvg`、`PySide6.QtWidgets` | 3 |

- 汇总：`pyside6_importable=true`，qt_total 33。
- 结论：**`pipeline.py` 自身不是硬 Qt 依赖**（L45-53 可选 shim：无 Qt 时 `QObject=object`、`Signal` 伪装饰器）；传递依赖 registry 在本机已装 PySide6 环境下加载 QtCore + shiboken6，但不创建 QApplication、不建事件循环。
- 解法（ADR D11）：daemon 只 import `features.pipeline.pipeline`，**禁止 import `page.py`**；registry 以 `use_watcher=False` 构造，headless 周期 tick 兜底。**不需要复制状态机。**

## 3. 与冻结方向的冲突点（V 编号）

| 编号 | 性质 | 结论 |
|---|---|---|
| V-1 | 注意点，非冲突 | headless 无 QApplication，watcher/QTimer 不触发；daemon 需自持周期 `refresh + manual_evaluate`（ADR §5 V-1） |
| V-2 | 注意点，非冲突 | `Pipeline` 构造即 `_load()`；测试必须经 `state_path` 指临时目录，禁止用生产默认值（ADR D3/D10） |
| V-3 | 注意点，非冲突 | publish 阶段 AI 可用时走 LLM 网络；fake-stages 必须连 publish 切点一并替换（ADR §5 V-3） |
| V-4 | 注意点，非冲突 | download run 内按 link/watch 分派两分支；fake 按两类造夹具（ADR §5 V-4） |
| V-5 | 待裁决 | `set_ai_calib` 既有方法无事件广播；B-1 是否补 `pipeline.setAiCalib` op 留待开工前确认（ADR §5 V-5、§6） |

**无方向性冲突**：状态机、并发、持久化、崩溃恢复、失败隔离均可由 `Pipeline` 直接包装，无需改 `pipeline.py`。

## 4. fake-stages 切点（8 阶段）

依据 inventory §14；替换点为 `STAGE_BY_KEY[key].run`（`pipeline.py:769`）或对应模块级函数，不改源文件。

| 阶段 | 切点 | 干净切点 |
|---|---|:---:|
| download | `_stage_download_run` `:328`（分派 `_download_link_run_job` `:1004` / `_download_link_run` `:1050`） | 有（替整体 run；注意 link/watch 两分支） |
| merge | `_stage_merge_run` `:412` | 有 |
| transcribe | `_stage_transcribe_run` `:470`（底层 `_run_transcribe_api` `:445`） | 有 |
| translate | `_stage_translate_run` `:503`（行级 `_translate_srt_file` `:1400`） | 有 |
| calib1 | `_stage_calib1_run` `:532` | 有 |
| calib2 | `_stage_calib2_run` `:571` | 有 |
| publish | `_stage_publish_run` `:614` | 有 |
| package | `_stage_package_run` `:693` | 有 |

- 无干净切点的阶段：**0**。
- ready 谓词一般不需替换；若要绕过输入条件，可同法替换 `sd.ready`。

## 5. `pipeline_state.json` 现状（结构抽样，不抄全文）

- 路径：`D:\Agent Work\软件开发\视频工具箱\data\pipeline_state.json`；由 `pipeline.py:63 STATE_FILE = os.path.join(engine.DATA_DIR, "pipeline_state.json")` 决定；`Pipeline(state_path=...)` `:1532` 可覆盖。
- 基线指纹（A/B 一致）：size **930,606** B；mtime_ns **1795787678334166400**；sha256 **CFA941A7945996E1F7D24C8EE523F16A9E9CE8AD54FA39072C72D7243AA46775**；jobs **232**。
- 顶层字段：`version / saved / auto / ai_calib / workers / dismissed / jobs`（`_save` `:2195-2199`）；version=1，auto=true，ai_calib=true，workers=5，dismissed=0。
- job 字段：`bootstrap / chain / created / dir / files / id / kind / name / stages / status / url / video`。
- stage 字段：`state / error / reason / out / ts / auto_skip / no_content`。
- 恢复语义：`RUNNING→READY`、`READY→WAITING`、DONE 产物缺失回退 WAITING（download 除外）；损坏备份 `.broken` 重建；缺失空起（`_load` `:2206-2241`）。

## 6. 零代码改动证据

- 树快照：TS `src/` + Python 生产 `src/` 共 **902** 个文件，A/B 两轮 `size + mtimeNs` 比对 **treeDiffs = 0**（`logs/b-0-fingerprint-compare.json`）。
- 生产状态文件：A/B 指纹逐位一致（sha256 / size / mtimeNs），`stateUnchanged = true`，`pass = true`。
- 本轮新增仅：§1 四份交付物 + `logs/b-0-*` 日志；未触碰 `src/` 与 Python 生产根业务代码。
- 外部漂移单列（不判红）：`src/features/library/page.py` Qt 并行改动属 A 阶段既有外部漂移，B-0 未触碰。

## 7. TS 现有 mock 影响面（B-2 退役清单）

共 **5** 个文件含 pipeline 假位：

| 文件 | 行数 | 假位 |
|---|---:|---|
| `src/renderer/src/pages/PipelinePage.tsx` | 112 | 整页静态演示；按钮 toast「演示界面」；遍历 `PIPELINE_JOBS`；本地 `PIPE_LOGS` |
| `src/renderer/src/app/legacy-pages.tsx` | 30 | legacy 登记 `id:'pipeline'`、order 50、section bottom、icon sync |
| `src/renderer/src/data/mock.ts` | 100 | `BG_PAGES` 条目、`PIPE_LOGS` 8 条、`StageState`、`PipelineJob`、`PIPELINE_JOBS` 3 条 |
| `src/renderer/styles/pages.css` | 110 | `job-card/job-head/job-name/job-status/job-stages/stage-link/stage-connector` |
| `src/renderer/styles/components.css` | 519 | `stage-dot` 五态、`sd-label`、`stage-wrap`、`sd-text` |

调用点：仅 `PipelinePage.tsx` 引用 mock 数据；`legacy-pages.tsx` 为唯一渲染挂载点。

## 8. 通道 33 → 34 执法点清单（B-1 接线时逐条改，本包不改）

| 文件 | 执法点 |
|---|---|
| `src/shared/ipc-contract.ts` | L12 / L224 注释计数；`IpcContract` 增 `pipeline:command`；`IPC_CHANNELS` L142-176；`FEATURE_IPC_CHANNELS` L193-211 增 `pipeline` 组；`PRELOAD_INVOKE_CHANNELS` L226-260；`IPC_CHANNEL_LIST` L287 |
| `src/main/ipc/ipc-registry.test.ts` | L6-8 注释；L117/L120 通道数组；L122-132 `ALL_CHANNELS`；L167-185 `REAL_FEATURES`；L230/L232 `length 33`；L263/L264 owned/Set 33；L313/L315 preload 33；L560/L568 17 功能 / handlers 33 |
| `tools/settings/ipc-contract.test.ts` | L4 注释；L107 清单注释；L256 preload 33；L379 `all.size 33`；L446 invoke 33；L520/L521 owned / LIST 33；L313/324/339/348/357/367/377 成员断言 |
| `tools/subtitle/contract.test.ts` | L78 标题；L80/L81/L83/L85 channels / Set / owned 33 |
| `tools/library/contract.test.ts` | L4/L9 注释；L102 标题；L107/L108 list / Set 33 |
| `src/main/ipc.ts` | L87 注释 33 |

- `pipeline:state` / `pipeline:log` 为独立事件平面（同 `player:state` 口径），**不计** 30/33/34 业务通道计数。
- check-blocks：`pipeline:command` 是功能自有通道，`HOST_SERVICE_METHODS`（status/info/dialog/settings）**不需**登记新方法；`feature.json.services` 声明本通道即可（ADR §3.4）。

## 9. 门禁结果（第一项 `test:syntax`，任一非零即标红）

| # | 门禁 | 命令 | exit | 关键数字 | 日志 |
|---|---|---|---:|---|---|
| 1 | 语法 | `npm run test:syntax` | **0** | 40 脚本，失败 0 | `b-0-syntax.log` |
| 2 | 类型 | `npm run typecheck` | **0** | node + web 均无错 | `b-0-typecheck.log` |
| 3 | 构建 | `npm run build` | **0** | main **44** / preload **4** / renderer **151** modules | `b-0-build.log` |
| 4 | home | `npm run test:home` | **0** | **4/4**，导航 **7** | `b-0-home.log` |
| 5 | blocks | `npm run test:blocks:scan` | **0** | **14** 规则，violations **0**，files 0 | `b-0-blocks.log` |
| 6 | ipc | `npm run test:ipc` | **0** | **12/12**，业务通道 **33** 不变 | `b-0-ipc.log` |

旁证（非 6 项门禁内，补充留痕）：

- `ipc-registry.test.ts` 直跑：**58/58 pass**，契约 33 通道、preload 33 方法、17 功能注册 33 通道（`b-0-ipc-registry.log`）。
- 新 schema：JSON 解析 + 结构自检 **9 op / 9 Request / 13 oneOf**，`structural sanity OK`（`b-0-schema-check.log`）。

## 10. 生产状态文件保护（落实方式）

- **只读访问**：B-0 全程仅抽样结构与指纹，未把 930 KB 内容读入上下文或抄入文档。
- **路径覆盖位**：daemon 设计沿用既有 `Pipeline(state_path=...)`（`pipeline.py:1532`），支持 `--data-root` / `--state-file` 显式覆盖；测试一律指 `%TEMP%` 临时数据根 + 临时下载目录，禁止用生产默认值（ADR D3/D10-1）。
- **防误开闸**：`--fake-stages` 与生产状态共存即拒绝启动，`refuse: fake-stages on production state`，非零退出；豁免 `--allow-prod-state` 仅排障用、产品参数永不携带（ADR D8/D10-2）。
- **指纹清单**：`pipeline_state.json` 已纳入本轮 A/B 指纹（sha256 + size + mtime_ns），`b-0-fingerprint-A/B.json` + `b-0-fingerprint-compare.json`，逐位一致；后续每个 B 包开跑前/跑完后各记一次，漂移单列红灯，不适用外部漂移豁免（ADR D10-3）。
- **B-3 外网证明**：须同时具备状态 A/B 指纹、daemon 启动参数日志（数据根指 `%TEMP%`）、0 网络请求证据；并证明从未对生产状态起过 daemon（ADR D10-4）。

## 11. 未决项（B-1 开工前确认，不阻塞本包冻结）

1. daemon 周期 tick 间隔取值（V-1）；
2. `already-running` 是否单列为错误码，或复用 `internal`；
3. 是否补 `pipeline.setAiCalib` op（V-5）；
4. 锁文件命名与位置定稿。

## 12. 回执口径对照

- 新增文件路径 + 行数：见 §1。
- qt_modules 实测清单：见 §2，日志 `logs/b-0-import-chain.log`。
- 状态/幂等/并发/失败隔离冲突点：见 §3（V-1~V-5，无方向性冲突）。
- 8 阶段 fake 切点：见 §4，全部有干净切点，无切点阶段 0。
- state.json 路径与字段：见 §5。
- TS mock 影响面：见 §7，5 个文件。
- 33→34 执法点：见 §8。
- 门禁 6 项数字：见 §9。
- 零改动证据：见 §6（902 文件 treeDiffs 0；状态指纹 A/B 一致）。
- 生产状态文件保护：见 §10。
