# G4 报告：P4 校准工作流

- 日期：2026-12-01
- 结论：**G4 2/2 PASS**
- 证据：`docs/gates/g4-results.json`、`tools/calib-workflow/workflow.test.ts`

## 交付

新建 `packages/calib-workflow`（`@vt/calib-workflow`，无 Electron）：

| 模块 | 作用 |
| --- | --- |
| `state-machine.ts` | OPEN→PLAN→PREPARE→PROPOSE→VALIDATE→FEEDBACK→COMMIT→MERGE→VERIFY→REPORT→DONE；非法迁移抛 `IllegalTransitionError` |
| `events.ts` | 追加式 JSONL 检查点；损坏尾行丢弃；以最后一个 `step.finished` 为恢复点 |
| `mcp-client.ts` | stdio MCP 客户端；一 run 一进程；initialize + tools/call；工具错误结构化 |
| `proposer.ts` | `CalibProposer` 接口；`MarkerProposer` 确定性 Mock；`NoopProposer` |
| `runner.ts` | 完整状态机执行、chunk 循环、校验反馈重试、串行 commit、finalize/verify、报告、崩溃恢复重放 |

恢复策略：重开 Python 会话 → 重新 plan → 按检查点顺序重放已提交 chunks（新 token 校验后 commit）→ 从第一个未提交 chunk 继续。输出 hash 与不中断运行一致。

## 门禁 2/2

| 套件 | 内容 | 结果 |
| --- | --- | --- |
| `typecheck:calib-workflow` | 包级 TypeScript 严格类型检查 | PASS |
| `test:calib:workflow` | 状态机合法/非法迁移；3 个黄金片源端到端；第 2 个 commit 后硬杀恢复；串行/并发 hash 一致 | 4/4 PASS |

端到端片源：`fixture_bi.srt`、`mode_pgr.srt`、`mode_zho.srt`。三者均 `verify.ok=true`，不变量 `cueCountPreserved/timelinePreserved/englishLinesUnchanged` 全为 true，且至少提交一处 Mock 改动。

## 偏差与限制

- 门禁使用 `MarkerProposer`（固定后缀）验证 commit / 幂等 / 恢复链路，**不代表真实翻译质量**；真实 LLM 提议在 P7 用真实端点跑。
- 首版 commit 强制串行；并发测试验证的是多个独立 run 并行时结果一致，不是同一 run 内并发提交。
- 恢复重放会重新执行已提交 chunk 的校验与 commit；依赖 `idempotencyKey` 与 Python 侧确定性渲染保证 hash 一致。
- 事件日志为本地 JSONL 检查点；P5 接入记忆层后再增加跨 run 摘要与评审结果。
