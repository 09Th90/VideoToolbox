# P2 实现报告：TS 主进程媒体接线（R5/I4：download / merge / split）

- 日期：2026-11-28
- 范围：冻结契约（`docs/round5/media-adr.md` §4–§7 + `contracts/media-service.schema.json`）的 TS 主进程落地
- 结论：**全部交付完成；验证全绿**（typecheck 0 错、test:ipc 12/12、test:subtitle:contract 7/7、ipc-registry 58/58、media-service 18/18、test:settings 46/46 无回归、test:calib 16/16、test:status-info 10/10）

---

## 1. 交付清单（文件逐项）

### 1.1 共享契约

| 文件 | 改动 |
| --- | --- |
| `src/shared/types.ts` | ① `LogScope` 增加 `'download'`（L8，不新增 merge/split scope）；② ADR §6.2 全部 18 个 DTO **逐字段照抄**：`MediaStatus` / `MediaServiceError` / `DownloadFormatOption` / `DownloadStartOptions` / `DownloadCancelOptions` / `MergeRunOptions` / `SplitRunOptions` / `DownloadProbeResult` / `DownloadRunResult` / `DownloadCancelState` / `DownloadCancelResult` / `MergePairDto` / `MergeItemDto` / `MergeResultDto` / `MergeRunResult` / `SplitOutputDto` / `SplitFailureDto` / `SplitResultDto` / `SplitRunResult`；③ 新增 `MediaApi` 接口（5 方法，与 ADR §6.3 逐字一致） |
| `src/shared/ipc-contract.ts` | `IpcContract` 追加 5 通道（`download:probe` args[url] / `download:start` / `download:cancel` / `merge:run` / `split:run`）；`IPC_CHANNELS` +5；`FEATURE_IPC_CHANNELS` 追加 `download:[3] / merge:[1] / split:[1]`（归属表末尾，旧顺序不动）；`PRELOAD_INVOKE_CHANNELS` +5（downloadProbe / downloadStart / downloadCancel / mergeRun / splitRun）；`SubtitleInvokeMethod` 改为基于 `SubtitleApi & MediaApi`（编译期强制 25 方法）；注释 20→25 同步 |

### 1.2 主进程服务（新建）

| 文件 | 内容 |
| --- | --- |
| `src/main/services/media-python.ts`（新建，约 940 行） | 照 subtitle-python.ts 结构：入口候选表只认 `_media_cli|_media_service.py` 文件名，默认 `['src','features','_media_cli.py']`，`VT_MEDIA_SERVICE_ENTRY` 覆盖；复用 `getPythonCliOverrides` / `defaultPythonExecutable` / `PYTHON_ROOT_ENV` / `createPythonCliRunner`；`MEDIA_OP_TIMEOUT_MS={probe:120000,run:0,cancel:30000,merge:0,split:0}`、idle 180s、32 MiB；`parseEnvelope` 同款校验（version/requestId/op 回显、ok↔status↔error↔result 一致性）；`handleStderrLine` 同款 NDJSON（seq 严格递增、scope 固定 `download`）；错误合成 canceled / timeout（idle 加固文案）/ response-too-large / internal；**wire→DTO 映射**见 §2 |
| `src/main/services/download-queue.ts`（新建，约 400 行） | 主进程单例队列（ADR §7.1）：并发默认 2、硬范围 1–6、`VT_DL_MAX_CONCURRENT` 越界钳制（`resolveMaxConcurrent`/`clampConcurrency`）；FIFO 空槽补位；调低不打断运行中（`setMaxConcurrent` 只影响下次补位）；重复键 `url+'\0'+(formatId??'')+'\0'+(height??0)` 在 queued/running 存在即拒 `duplicate-queue` 不占槽；排队取消→移出队列直接 resolve `status=canceled` 的 DownloadRunResult 不 spawn；运行中取消→调 download-cancel op 等 waitMs，终态由 start 的 promise 收口；`cancelAll` 排队直接 resolve + 运行中发取消，最多等 5s（`CANCEL_ALL_GRACE_MS`）；`cleanupExpiredJobs` 清 `<数据根>/data/media_jobs/` 下 24h 前目录（数据根：注入 provider → `VT_DATA_ROOT` → settings:get 快照 `dirs.dataRoot`，与 Python `VT_DATA_ROOT` 语义一致）；队列状态经 log/progress 透出（scope download） |

### 1.3 IPC 功能与装配

| 文件 | 改动 |
| --- | --- |
| `src/main/ipc/features/download.ts`（新建） | 照 compose.ts 样板 `deps={onLog:log,onProgress:progress}`；probe 直调适配层；start/cancel 走队列实例（`DownloadQueueService`，runner/canceler 绑适配层 downloadRun/downloadCancel）；导出 `cancelAllDownloads` / `cleanupMediaJobDirs` 供退出/启动钩子 |
| `src/main/ipc/features/merge.ts`（新建） | `merge:run` → 适配层 `mergeRun` |
| `src/main/ipc/features/split.ts`（新建） | `split:run` → 适配层 `splitRun` |
| `src/main/ipc.ts` | `FEATURE_MOUNTS` 11→14（download / merge / split 追加在 dialog 之后，旧顺序不动）；头注释与自检注释同步（25 通道口径） |
| `src/preload/index.ts` | `apiImpl` 类型改 `SubtitleApi & MediaApi`；+5 方法，全部走 `PRELOAD_INVOKE_CHANNELS` 白名单常量 |

### 1.4 测试与计数断言

| 文件 | 改动 |
| --- | --- |
| `tools/media/media-service.test.ts`（新建，18 用例） | fake-runner 单测（node:test）：信封校验 9 负例、32 MiB 超限、partial 不当成功（merge/split）、失败 jobId/error 提升、split segments≠outputs → internal、NDJSON seq/requestId 校验 + 非 JSON 行兜底、超时/取消合成、常量冻结、队列 6 用例（并发/FIFO/重复拒绝/排队取消/运行中取消/调低不打断/cancelAll，含 `VT_DL_MAX_CONCURRENT` 与 jobId 前缀断言） |
| `tools/subtitle/contract.test.ts` | L78-85：20→25，标题同步 |
| `tools/settings/ipc-contract.test.ts` | 头注释、`MEDIA_CHANNELS` + `ALL_CHANNELS`、preload 白名单 25、五套互斥断言（新增 media 组，oldMethods 保持 12）、preload 绑定清单 +5、mounts 11→14（追加 download/merge/split）、归属表/契约 25、窗口平面消息同步；旧 12 通道组与 2 事件断言逐字未动 |
| `src/main/ipc/ipc-registry.test.ts` | 头注释、`MEDIA_CHANNELS` + `ALL_CHANNELS`、`REAL_FEATURES` +3（handlers 一致性断言自动覆盖）、契约 25、preload 25 + 5 方法映射断言、`14 个功能挂载后恰好注册 25 个通道` |

## 2. wire→DTO 映射责任（ADR §6.2 关键语义，均有测试锁定）

1. **失败信封 result:null → jobId/error 提升顶层**：`download:run` / `download:cancel` 的失败分支返回 `{ok:false, status, jobId, error}`，jobId 取自请求 options（信封 result 为 null 无可取）。
2. **partial 不当成功**：merge/split 的 `status=partial` 映射为 `{ok:false, status:'partial', result(保留), error.code 固定 'partial', partialOutput:true}`；download-run 若违约返回 partial，映射为 `failed` 并保留 error（含 partialOutput 标记）。
3. **split segments 校验**：`segments !== outputs.length`（含 verified!==true 的段被剔除后的偏差）一律视为 internal、result 弃用；ok 与 partial 信封都校验。
4. **SplitRunOptions 缺省必填化**：`mode` 缺省 `'auto'`、`verify` 缺省 `'quick'`，必填化后发送（schema 的 SplitParams required）。
5. **超时/超限合成**：probe 硬 120s、cancel 硬 30s（并作为 params.timeoutMs 下发）；run/merge/split 0（仅 180s idle 看门狗）；idle 超时文案 `媒体服务超过 180s 无任何输出，已终止进程树。`；32 MiB 超限一律 `response-too-large` 且不解析截断 JSON。
6. **本地拒绝不启动 Python**：probe URL 前缀、run jobId/url、cancel jobId、merge auto/manual 互斥（auto 必填 inputDir、禁 pairs；manual 必填 ≥1 对、禁 inputDir/selection/force）、split file + points/durations 二选一，全部在 spawn 之前拒绝（`invalid-request`）。
7. **手动字幕对归一**：`.ssa` 归一为 `subtitleType:'ass'`；非 srt/ass 扩展名按无字幕处理并记 warning（schema MergePair 冻结口径）。
8. **requestId**：download-run 的 requestId 取 jobId（ADR §4.2 建议）；其余 op 用 `deps.requestId?.() || randomUUID()`；deps 全可注入（runner/config/onLog/onProgress/now/requestId）。

## 3. 与契约/任务的偏差（如实）

1. **`download:cancel` 经队列分流而非字面“直调适配层”**：任务书 §5 写“download:probe/cancel 直调适配层”，但 ADR §5.3/§7.1（冻结契约，优先）要求“排队任务由 TS 队列直接取消、不调用 op”。因此 handler 的 cancel 走 `downloadQueue.cancel`：排队→队列直接 resolve（不 spawn）；运行中/未知→转发适配层 `downloadCancel`（此时即直调适配层语义）。测试锁定两条路径。
2. **一行 renderer 触碰**：`src/renderer/src/features/subtitle/hooks/useSubtitleWorkspace.ts` 的 `Record<LogScope, LogEntry[]>` 初始化对象补 `download: []`（一行）。这是 `LogScope += 'download'`（ADR D11）的直接必然后果，不改则 typecheck:web 无法通过；未触碰该文件其它任何逻辑。
3. **probe 的 URL 日志脱敏处理**：适配层日志不打印完整 URL（ADR §4.4 detail 禁含完整 URL 查询串），只打 `[探测] 开始解析画质`。
4. **`MEDIA_OP_TIMEOUT_MS` 键名**：按任务书逐字使用短键 `{probe,run,cancel,merge,split}`（非完整 op 名），测试锁定。
5. **队列单例的落点**：队列实例在 `features/download.ts` 内创建（该模块由 ipc.ts 只装配一次 → 进程内唯一），`download-queue.ts` 导出类供测试构造独立实例；`cancelAllDownloads` / `cleanupMediaJobDirs` 已导出，等阶段3统一挂接 app 退出 / 启动钩子（任务书交付清单未含 `src/main/index.ts`，未越界改）。
6. **progress 事件**：队列入队/开始各发一条 `[<jobId>] 排队中/下载中`（pct 0）作任务行锚点；真实进度由 Python stderr NDJSON 经适配层转发，队列出口统一加 jobId 前缀（协调者集成约定，见 §4）。

## 4. 并行协调事项（已响应）

- 协调者两条集成约定均已落实：① 单任务 log/progress 一律 `[<jobId>] ` 前缀（渲染层靠前缀归属任务行；全局队列事件保留 `[队列]` 前缀）；② 未新增并发配置通道，保持默认 2 + `VT_DL_MAX_CONCURRENT`（1–6 钳制）。
- Python 服务壳（`src/features/_media_cli.py`）由并行任务实现；本层入口候选/默认路径已按 `VT_MEDIA_SERVICE_ENTRY` 约定就绪，单测全部 fake runner，不依赖真实 Python。

## 5. 验证证据（日志：`docs/round5/logs/p2-typecheck-ipc.log`、`docs/round5/logs/p2-media-settings-regression.log`）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| TS 双 typecheck | `npm run typecheck` | 0 error（node + web） |
| IPC 契约测试 | `npm run test:ipc` | **12/12** |
| 字幕契约测试（25 通道口径） | `npm run test:subtitle:contract` | **7/7** |
| 注册器/服务测试 | `node --import tsx --test src/main/ipc/ipc-registry.test.ts` | **58/58** |
| 媒体服务单测（新） | `node --import tsx --test tools/media/media-service.test.ts` | **18/18** |
| 设置回归（types.ts 改动确认） | `npm run test:settings` | **46/46** |
| 校准回归（额外） | `npm run test:calib` | 16/16 |
| status/info 回归（额外） | `npm run test:status-info` | 10/10 |

未执行 `npm run build`（out/ 由阶段 3 统一构建）；未触碰 `app/`、`features/`（除上述一行 `download: []`）、`tools/gates/`、`tools/home/`、`package.json`、Python 工程。
