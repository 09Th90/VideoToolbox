# R5（I4 下载/合并/切片）合规审计报告

- 审计日期：2026-11-28；审计模型：只读合规审计子模型（未修改任何生产代码/文档）
- 冻结依据：`docs/round5/media-adr.md`（ADR-0002）、`contracts/media-service.schema.json`、`contracts/feature.schema.json`、`docs/round5/engine-inventory.md` §5
- 核对对象：P1/P2/P3/P4 实现报告 + 全部交付源码（TS 工程 `D:\Agent Work\软件开发\视频工具箱-TypeScript`、Python 工程 `D:\Agent Work\软件开发\视频工具箱`）
- **总结论：无 P0 契约违反；P1 行为偏差 2 项（1 项未自述）；P2 口径/存疑 5 项。四份报告的自述偏差经逐条核实全部属实。**

---

## 1. 引擎零改动 —— 合规

| 核查项 | 证据 | 结论 |
|---|---|---|
| `src/core/**` | 全目录 `find -newermt "2026-11-28 00:00"` 零命中；全部 mtime 2026-11-26 09:07 | 合规 |
| `features/split/video_split.py` | mtime 2026-11-26 09:07:29.774 | 合规 |
| `features/merge/page.py` | mtime 2026-11-26 09:07:29.751 | 合规 |
| `features/_api/commands/*` | `download.py` mtime 2026-11-26；当日仅 `calibrate.py`（10:43，ADR §9 隔离前置改动，早于 I4 窗口 11:51–12:10） | 合规 |
| `src/video_toolbox.py` | mtime 2026-11-26 09:07 | 合规 |
| `src/agent_cli.py` | 本轮 media 块 +4 行（注释 2 + import 1 + `setup_media_service(sub)` 1），与 P1「5 行注册」口径一致 | 合规 |
| 新增文件 | `_media_service.py`(1453 行) / `_media_cli.py`(40 行薄壳) / `tests/test_media_service.py`，mtime 11:51–12:03 | 与 P1 清单一致 |
| `calib_core/` | `cli.py/kb.py/learn.py` 当日 10:39–10:55 被改（ADR §9 隔离前置修复，早于 I4 窗口）；**`data/ark.py` mtime 12:24:18，晚于 P1 窗口**，内容为校准术语修正（3.3.1→3.3.2） | 见 F5 |

## 2. 服务协议（`_media_service.py`）—— 合规（1 项存疑）

| 核查项 | 证据 | 结论 |
|---|---|---|
| 5 op 信封 version/requestId/op 回显 | `_success/_partial/_failure` L1289-1312 均带 `version:"1.0.0"`+requestId+op；非法 requestId 兜底 `"unknown"` | 合规 |
| stdout 单响应 ≤32MiB | `MAX_RESPONSE_BYTES=32*1024*1024`（L42）；`_write_response` 超限改写 `response-too-large`（L1359-1365）；stdin 同限 | 合规 |
| stderr NDJSON seq 递增 scope=download | `_Emitter` L139-223：scope 硬编码 `"download"`（L145），seq 加锁从 1 递增 | 合规 |
| 错误码在 schema 枚举内 | 全文件 17 个 code 与 schema 枚举逐一对上；`duplicate-queue` 服务侧不产生（P1 自述属实） | 合规 |
| partial 语义 | merge L1172-1175 / split L1270-1273 → `_partial`：`ok:false status:"partial"` + result 保留 + `error.code="partial"`、`partialOutput:true` | 合规 |
| message 中文脱敏 | 经 `_Emitter.redact`→`_settings_service._redact`；脱敏失败降级通用文案 | 合规（URL 见 F3） |
| 全失败 `result:null` | merge/split 抛 `merge-failed/split-failed` → `_failure` result=null | 合规 |

## 3. 五类 op 行为 —— 合规（2 项存疑）

| 核查项 | 证据 | 结论 |
|---|---|---|
| probe 空列表→`no-quality` 不返回空成功 | L695-697 | 合规 |
| probe 复用 `fetch_info_json`+`parse_qualities`、`recommendedFormatId=formats[0]` | L647-649、L686、L705 | 合规 |
| run 任务文件夹 sanitize+unique | L843 `unique_folder(parent, sanitize_folder_name(title,"video"))` | 合规 |
| `dir=null`→`get_saved_download_dir()` | L726 | 合规 |
| job.json 字段 + 5s 心跳 | L750-754 首写；`JOB_UPDATE_SECONDS=5`（L46）+`_updater`；终态重写压竞态 L927-933 | 合规 |
| cancel.request 500ms 轮询 | `CANCEL_POLL_SECONDS=0.5`（L47）+`_poller` L766-773：置 Event + `kill_process_tree` | 合规 |
| 取消清理走引擎 `_cleanup_cancelled` | 引擎 `job.py:767/775` 取消分支调用；服务壳只杀树+置事件 | 合规 |
| cancel 三态 accepted | not-running false（L942-944）、终态重复 false+实际 state（L946-948）、非终态 true→cancelling（L958-968）；不删成品 | 合规（deadline 边界见 F7） |
| `formatId` 校验存在性 | L836-841 → `format-not-found` | 合规 |
| merge auto 不重试 / manual 重试一次 | L1119-1126：`if not ok and mode == "manual"` 才重试 | 合规 |
| auto 用 smart_pair audioType 不二次探测 | L1043-1044；manual 才 `probe_audio_codec`（L1065-1067） | 合规 |
| ass+ignore 摘字幕 | `_resolve_sub` L990-992 + L1111-1112 双保险；vtt/sub/smi/lrc 记 warning | 合规 |
| 输出 `_merged` 递增（从 1） | `_unique_merge_out` L1005-1013 | 合规 |
| ffprobe 实测时长 + >3s warning（D8） | L1143-1152：`get_duration(final_out)` 实测，差 >3.0 追加中文 warning | 合规 |
| split points/durations 恰好一个 | L480 `if bool(points) == bool(durations)` → invalid-request | 合规 |
| `segments = outputs.length` | L1267 `len(outputs)` | 合规 |
| `verified` 必 true | 服务硬编码 L1249；引擎仅 verified 段进 outputs | 合规 |
| 复用引擎、无第二实现 | 仅组装 `DownloadJob+JobHooks+StreamingRunner`→`run_download_job`、`merge_pair`、`probe_media/plan_split/split_video` | 合规 |

## 4. TS 适配层（`media-python.ts`）—— 合规（1 项违规 F1 + 1 项存疑 F4）

| 核查项 | 证据 | 结论 |
|---|---|---|
| 失败 jobId/error 提升顶层 | `downloadRun` L776-782、`downloadCancel` L827-835 | 合规 |
| partial 不当成功 | merge/split partial→`ok:false status:'partial'`+result 保留；download-run 违约 partial 映射 failed | 合规 |
| split segments≠outputs.length→internal | **仅 ok 路径校验（L1273-1286）；partial 路径（splitFailure L1119-1137）未校验**；测试仅锁 ok 信封 | **违规 F1** |
| 超时表 probe120s/run0/cancel30s/merge0/split0 + idle180s | L68-74、L63、L500 | 合规 |
| 入口候选 | 默认 `src/features/_media_cli.py`（L57）；override 受正则约束（L199）；**env 入口不做文件名白名单**（L203-206，与 subtitle 同口径） | 存疑 F4 |
| NDJSON requestId 匹配 + seq 递增 | `handleStderrLine` L423-455 | 合规 |
| 本地拒绝不启动 Python | probe/run/cancel/merge/split 均在 spawn 前拒 | 合规 |
| 32MiB 超限不解析截断 JSON | L530-540 | 合规 |

## 5. 队列（`download-queue.ts`）—— 合规（挂接缺位 F2 已自述）

| 核查项 | 证据 | 结论 |
|---|---|---|
| 并发 2、范围 1-6 钳制、`VT_DL_MAX_CONCURRENT` | L38-62 | 合规 |
| FIFO 补位、调低不打断 | `pump` L340-353；`setMaxConcurrent` L186-197 | 合规 |
| 重复键 `url\0formatId\0height` | `duplicateKeyOf` L65-72 逐字 ADR；先查后入队；完成才清键 | 合规 |
| 排队取消不 spawn | `cancel` L260-268 | 合规 |
| 运行中取消走 op | `cancelRunning` L377-405；终态由 start promise 收口 | 合规 |
| `cancelAll` ≤5s | L289-296 `Promise.race`；**`cancelAllDownloads`/`cleanupMediaJobDirs` 仅导出未挂接**（index.ts 零引用） | **F2 待 P5b** |
| 24h 清理 | `cleanupExpiredJobs` L300-337 | 同上 |
| progress/log `[jobId]` 前缀 | `adapterDepsFor` L429-435 + 锚点 L238/350 | 合规 |

## 6. 通道与 DTO —— 合规

- 25 通道四表一致（IpcContract/IPC_CHANNELS/PRELOAD_INVOKE_CHANNELS/FEATURE_IPC_CHANNELS）；测试 25 断言
- DTO 逐字段 = ADR §6.2（types.ts L595-731）：MergeItemDto 10 字段、SplitOutputDto 6 字段含 verified:true、三态结果形状，无增删
- LogScope 只加 download（types.ts:9）；subtitle hook 补 `download: []`（P2 自述属实）
- preload 白名单 5 新方法全走常量；事件未新增通道（IPC_EVENTS 仍 2）

## 7. panel 机制 —— 合规

- host 存在且≠自身（registry L137-146）；host+slot 唯一冲突跳过后注册者（确定性排序 L131-155）；panel 不进导航（L178-181）；不得 default:true + panel⇒nav:false（manifest L80-84）
- mountPanel 惰性 + 同 slot 缓存 + api/config/events 同实例（App.tsx L65-107）；无顶层 import panel 页
- 三 feature.json = ADR §8.3 清单；download 6 services 为门禁第 7 条强制（P4 自述属实）
- 门禁第 14 条覆盖积木内所有源文件（静态+动态 import，仅排除测试文件）

## 8. 渲染合规 —— 合规

- page.tsx 行数 61/45/45（≤600）；api.ts 唯一 IPC 出口（页面零 window.api/ipcRenderer）；无兄弟积木 import
- 下载目录经 settingsGet 快照（download/api.ts:124-135）；config.values.dirs.download 零命中；start 恒 dir:null
- 无暂停态/无 split 中止/并发只读；merge/split 不渲染页面级标题
- merge/split hook 过滤 `[dl-` 前缀 + scope=download（P4 自述属实）

## 9. 退役 —— 合规

pages/ 仅剩 EditPage/PipelinePage；legacy-pages 仅 edit/pipeline；mock.ts 无 DL_LOGS/MG_LOGS；全仓零残留引用。

## 10. 隔离 —— 合规

tools/media/lib/harness.mjs import subtitle harness 复用模块级钉死；startMediaService 在 extraEnv 之后强制覆盖全套隔离 env；python.test.ts 隔离负例存在（SHA256/size 断言，mtime 同字节重写记录不判失败）。Electron 实机检查 N/A（P5b 范围）。

---

## 违规清单（按严重度排序）

### P0 契约违反
无。

### P1 行为偏差
1. **F1（未自述）split partial 信封缺 `segments === outputs.length` 校验** —— `media-python.ts:1119-1137` partial 分支无校验 vs L1273-1286 ok 分支有；测试仅覆盖 ok。P2 报告 §2.3 声称「ok 与 partial 都校验」与代码不符。实际风险低（Python 恒设 segments=len(outputs)），但适配层校验义务在 partial 路径未兑现。
2. **F2（已自述）退出 cancelAll / 启动 24h 清理未挂接** —— index.ts 零引用；ADR §5.3/§7.1 运行态尚未生效。P5b 任务书已含。

### P2 文档口径 / 存疑
3. **F3 detail 脱敏不过滤 URL 查询串** —— `_settings_service._redact` 仅替换密钥；probe-failed/download-failed detail 取引擎错误最后一行，yt-dlp ERROR 行通常内嵌完整 URL。ADR §4.4「detail 禁止完整 URL 查询串」存在突破窗口。
4. **F4 `VT_MEDIA_SERVICE_ENTRY` 不做文件名白名单** —— 与 subtitle 适配层同口径（既有设计），口径问题非缺陷。
5. **F5 `calib_core/data/ark.py` mtime 12:24:18** 晚于 P1 窗口；内容为校准术语修正（3.3.1→3.3.2）；同窗口 12:21–12:24 产生多个 KB 备份。判断为并行校准活动，与媒体引擎无关。
6. **F6 `nFiles = max(1, len(files))`**（L925）：空文件夹兜底 1，schema ≥1 动机可理解，边界口径记录。
7. **F7 cancel 自身 deadline 分支**（L964-967）：waitMs 内未终态撞 deadline 返回 ok:true cancelling 而非调用方合成 timeout；仅 waitMs>timeoutMs 触发，默认边界重合，影响极小。

---

## 主模型裁决（2026-11-28）

| 项 | 裁决 | 执行 |
|---|---|---|
| F1 | **必修**：partial 分支补 segments 校验 + 负例测试；P2 报告口径同步修正 | 并入 P5b 集成修复 |
| F2 | **必办**：生命周期挂接 | P5b 任务书已含，完成时核验 |
| F3 | **必修**：Python 服务 detail/message 过滤 URL 查询串（保留 scheme+host+path，去 query/fragment；或整体替换为脱敏摘要）+ 负例测试 | 并入 P5b 集成修复 |
| F4 | 记录：与 subtitle 同口径，env 覆盖属测试/运维旁路，不改 | 报告记录 |
| F5 | 归档为并行校准活动（非 R5 改动）；KB 备份与 ark.py 改写不在本轮验收口径 | 报告记录，提请用户知悉 |
| F6/F7 | 记录边界口径，不改（schema 兜底/默认参数边界重合） | 报告记录 |