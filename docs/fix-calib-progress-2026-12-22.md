# 修复：校准块进度显示错误（2026-12-22）

关联文档：`docs/calib-full-context-ai-plan-2026-12-22.md` §4.6、`docs/calib-rollback-longrun-final-plan-2026-12-22.md` §2.5.6。

## 现象

流水线任务卡显示「18/37 块 · 49%」，而同一时刻流水线日志里是：

```
[一校] 提交 chunk-009 (19/37 块，51%)
[一校] 提交 chunk-010 (19/37 块，51%)
[一校] 提交 chunk-011 (19/37 块，51%)
[一校] 提交 chunk-012 (19/37 块，51%)
[一校] 提交 chunk-013 (19/37 块，51%)
```

1. 卡片与日志差 1（18 vs 19）；
2. chunk-010..013 并发提交时 5 行日志的分子卡在同一个 19；
3. 两者都不对：修订账本（`revisions/ledger.jsonl` head）真实 committed 只有 13 块（chunk-001..013）。

## 根因

1. **用事件并集当进度**：`_CalibEventTailer` 与 daemon `_chunk_progress()` 都只扫
   `run.events.jsonl` 里所有 `step.finished COMMIT` 的 `chunkId` 去重。
   同一 lineage 的事件文件是追加写的：旧 run（账本还没启用/账本重建前）已经提交过的
   chunk-014..017、020、021 的 COMMIT 记录仍在文件里，账本 head 里它们并不算 committed，
   事件并集却把并集凑成了 18 个（含 chunk-009 提交后为 19）。
   同时，账本续跑时已提交块只回放 `resume.replay`，不再重发 COMMIT 事件，事件增量本身就
   无法反映账本被重建/回滚后的真实状态。
2. **并发提交的分子不递增**：tailer 的 `done` 集合里早已有旧 run 的 chunk-010..013，
   新 run 再次提交时 `len(self.done)` 不变，于是连续打印同一个 19/37。
3. **卡片刷新滞后**：daemon 只在收到 pipeline 的 `jobs/auto/workers` 事件时才推
   `pipeline:state` 差分；校准期间账本/事件文件在写，但 pipeline 不发这些事件，
   所以卡片停在页面打开那一刻的快照（18/37），日志却实时在走（19/37）。

## 修复

| 文件 | 改动 |
| --- | --- |
| `engine/src/features/pipeline/calib_progress.py`（新增） | 统一进度口径：轮次目录有 `revisions/` 时以 `plan.json` + `ledger.jsonl` 折叠出的 head 为唯一权威（`chunkDone` = 当前计划内 committed 块数去重；`cueDone/cueTotal` = cueCount 加权分子分母；`rollback` 让块退出 done、`staleChunks` 不再算 committed；`skip/replaceChunk/repair` 与 `calib_ledger._fold_transactions` 同口径）；没有 `revisions/` 的旧任务回退解析事件流。容忍尾半行/坏行，按文件签名（mtime_ns+size）缓存，异常退化为全 0。 |
| `engine/src/features/_pipeline_daemon.py` | `_chunk_stats()` / `_chunk_progress()` 改用 `calib_progress`（模块级 `_calib_chunk_stats` 兼容自检替身）；任务快照新增 `cueDone/cueTotal`；新增 `_active_progress_signature()` + `_push_progress_if_changed()`：tick 线程每秒兜底比对 + 流水线日志到达时节流触发，进度变化立即推 `pipeline:state` 差分；`_push_diff` 加 `_push_lock` 串行化（tick/事件/主线程都会调）。 |
| `engine/src/features/pipeline/pipeline.py` | `_CalibEventTailer` 接收 `work_dir`：seed 后、`run.started`/`OPEN`、`resume.replay`、每批事件末尾均与账本 head 对账（`_sync_from_ledger`）；`done/total/cue` 以账本为准，后续每个 COMMIT 事件在账本基线上逐个 +1 打日志；`resume.replay` 后在批末补一行「继续上次：已完成 n/N 块（p%）」。无账本目录保持原事件流逻辑。 |
| `apps/desktop/src/shared/contracts/pipeline.ts`、`contracts/pipeline-service.schema.json` | 新增可选 `cueDone/cueTotal`，更新 `chunkDone/chunkTotal` 口径描述。 |
| `apps/desktop/src/renderer/.../TaskCard.tsx` | running 时校准进度百分比优先按 cue 加权（`cueTotal>0` 用 `cueDone/cueTotal`，否则块数比）；校准阶段 running 且 `chunkTotal===0`（PLAN 之前）显示「规划分块中…」而不是 `0%`。 |

## 验证

- 真实数据（`data/pipeline_work/lineage/eae38da3090da131/R1`）：新逻辑 daemon 与 tailer 均返回
  `17/37 块`、`cueDone 673/1466 = 46%`（截图时刻账本为 13/37，旧算法事件并集为 18/19）。
- `engine/tests/test_pipeline_calib_progress.py`（新增，21 条）：账本优先/旧事件不污染/
  rollback & stale & skip & replaceChunk & repair/半行容忍/缓存失效/旧目录事件兜底/
  daemon `_chunk_progress` `_chunk_stats` `_map_job` `_push_progress_if_changed`/
  tailer seed、并发批提交逐行递增（2/6→6/6 不再卡同一个数）、resume.replay 补账本、OPEN 后账本重建归零。
- 既有 `tests.test_pipeline_calib_event_tailer`（6）、`tests.test_pipeline_progress_v2`（2）、
  `engine/src/_selftest_pipeline_chunk_progress.py`（14 项）全部通过。
- `tsc -p apps/desktop/tsconfig.web.json --noEmit`、`tsconfig.node.json` 0 错；
  `node tools/test-runner.mjs unit --filter test:pipeline:daemon` 20/20。

## 备注

重跑已被旧代码打断/重启的应用即可生效（Python daemon 与渲染层都是启动时加载）。