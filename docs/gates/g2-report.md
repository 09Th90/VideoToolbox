# G2 验收报告（P2 Agent Core）

- 日期：2026-12-01
- 门禁：`npm run gate:g2` → **1/1 PASS**（`test:agent-core` 10/10）
- 证据：`docs/gates/g2-results.json`
- 约束：`packages/agent-core` 不依赖 Electron，可在纯 Node / CI 运行

## 1. 模块

| 模块 | 文件 | 能力 |
| --- | --- | --- |
| 类型 | `src/types.ts` | 消息、工具调用、事件、运行结果、JSON Schema |
| 事件存储 | `src/event-store.ts` | JSONL 事实源 + `node:sqlite` 索引；`rebuildIndex()` 可重建 |
| 工具注册 | `src/tools.ts` | `defineTool`、JSON Schema 校验、参数/未知工具拒绝 |
| 调度 | `src/scheduler.ts` | 并行保序 / 串行、超时、取消、重试 |
| 策略 | `src/policy.ts` | allowlist、工具预算、重复调用、token 预算 |
| Telemetry | `src/telemetry.ts` | span / counter / histogram |
| LLM | `src/llm.ts` | OpenAI-compatible 适配器（fetch）、MockProvider、流式接口 |
| MCP | `src/mcp-hub.ts` | `server.tool` 命名空间、快照、断线标记 |
| 运行时 | `src/runtime.ts` | turn 状态机、工具循环、取消、max-turns、事件落盘 |

## 2. 门禁覆盖

| 用例 | 结果 |
| --- | --- |
| EventStore 追加/回放/索引重建 + 坏行计数 | PASS |
| ToolRegistry 必填/类型/未知工具/额外参数 | PASS |
| Scheduler 并行保序/串行/超时/重试/取消 | PASS |
| Policy allowlist/预算/重复调用/token | PASS |
| OpenAI 适配器请求映射、tool_calls 解析、HTTP 错误 | PASS |
| MockProvider 脚本耗尽 | PASS |
| McpHub 命名空间/调用/断线 | PASS |
| Runtime `web_search → 结构化结果`、事件序列、seq 连续 | PASS |
| Runtime 外部取消 | PASS |
| Runtime 超过 max-turns | PASS |

## 3. 事件序列（G2 核心场景）

`run.started → turn.started → assistant.message → tool.called → tool.result → turn.finished → turn.started → assistant.message → turn.finished → run.finished`

工具消息内容为 `{"ok":true,"output":{...}}`；`seq` 从 1 连续递增。

## 4. 偏差与遗留

1. JSON Schema 为最小实现（type/properties/required/items/enum/additionalProperties），未覆盖 `oneOf` / `$ref`；P3 的 MCP schema parity 会补专项。
2. LLM 流式接口已定义，OpenAI 适配器目前实现非流式 `complete`；P4 真实运行前补 SSE 解析。
3. `McpHub` 只做命名空间与状态，不负责进程拉起；stdio 客户端在 `apps/agent-host`，P3 接入。
4. EventStore 每个 run 一个全局文件；P5 再按 run 分片/清理策略。

## 5. 复现

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
npm run test:agent-core
npm run gate:g2
```
