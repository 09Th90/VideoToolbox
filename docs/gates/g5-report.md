# G5 报告：P5 记忆 / 隔离 / 评审

- 日期：2026-12-01
- 结论：**G5 4/4 PASS**
- 证据：`docs/gates/g5-results.json`、`tools/calib-memory/memory.test.ts`、`tools/calib-workflow/workflow-memory.test.ts`

## 交付

新建 `packages/calib-memory`（`@vt/calib-memory`）：

| 模块 | 作用 |
| --- | --- |
| `identity.ts` | `subtitle_id = sha256(source_sha256:mode)[:16]`；`cue_key = sha256(subtitle_id:cue_index:text_hash)[:16]`；`text_hash` 文本变化即失效 |
| `store.ts` | L0 源 cue / L1 run / L2 chunk 提议 / L3 已提交变更 / L4 全局学习；JSONL 落盘与重载 |
| `run-memory.ts` | run 作用域绑定；`assertCommit` 校验 subtitle/run/chunk/text_hash；`previousChanges`、`filterPreviousChanges`、`runDigest`、`ContextPackage` |
| `review.ts` | `ReviewGate`：reviewer 异常降级 accept；仅 `diverge` 启用 arbiter；arbiter 异常同样降级 |

工作流已接入：`run.started` / `COMMIT` 事件写入 `subtitleId/runId/chunkId/textHash`；报告输出 `subtitleId/parentRunId/runDigest/reviews`；`memoryStore` / `memoryPath` / `parentRunId` / `reviewer` / `arbiter` 可选注入。

## 门禁 4/4

| 套件 | 内容 | 结果 |
| --- | --- | --- |
| `typecheck:calib-memory` | 包级严格类型检查 | PASS |
| `test:calib:memory` | 身份键稳定；L0–L4 读写与落盘；prev_changes 回退拒绝；交错 A/B 零串扰；跨 run/旧 text_hash/旧 chunk_id 拒绝；reviewer/arbiter | 5/5 PASS |
| `test:calib:workflow:memory` | 工作流身份键全链路一致；reviewer 异常降级；parent_run 第二轮续接，previous_changes 非空 | 1/1 PASS |
| `test:calib:workflow` | P4 回归：3 片源端到端、硬杀恢复、串并行一致 | 4/4 PASS |

关键拒绝路径：`SCOPE_MISMATCH`、`STALE_CONTEXT`、`UNKNOWN_CHUNK`、`PREV_CHANGE_CONFLICT`。

## 偏差与限制

- 记忆层当前为进程内 Store + 可选 JSONL；P6 作业服务负责把 `memoryPath` 放到每个作业目录。
- `previousChanges` 取同一字幕历史 L3 的最新记录；跨字幕全局术语仍走 L4，未强绑 glossary。
- reviewer 目前仅门禁层实现，真实 reviewer/arbiter LLM 在 P7 接真实端点；端口已就绪。
- 一 run 一 Python MCP 进程由 `createPort()` 每次新建保证；P4 并发测试已验证独立 run 无串扰。
