# G3 报告：P3 Python MCP 领域引擎

- 日期：2026-12-01
- 结论：**G3 4/4 PASS**
- 证据：`docs/gates/g3-results.json`、`tools/calib-mcp/*.test.ts`

## 交付

`python/calib_mcp_server.py` 升级为 v0.3.0，stdio MCP Server，15 个工具：

| 类别 | 工具 |
| --- | --- |
| 会话 | `calib_ping`、`calib_session_open`、`calib_session_close` |
| 计划与上下文 | `calib_plan`、`calib_chunk_context` |
| 校验与提交 | `calib_validate_change`、`calib_validate_rewrite`、`calib_commit_chunk` |
| 收尾 | `calib_finalize`、`calib_verify` |
| 知识 | `kb_lookup`、`web_search`、`web_fetch` |
| 媒体证据 | `media_audio_evidence`、`media_frame_evidence` |

不变量：SRT 原始时间轴保留；英文行（拉丁字母、无 CJK、拉丁占比 ≥0.8）禁止改动；`validation_token=sha256(source_hash:mode:chunkId:textHash)[:32]`；commit 需 token，`idempotencyKey` 幂等；finalize 输出 SRT；verify 复核 cue 数、时间轴与英文行。

## 门禁 4/4

| 套件 | 内容 | 结果 |
| --- | --- | --- |
| `test:calib:mcp` | 15 工具清单；plan→context→validate→commit→finalize→verify 全链路；stale token、英文行改动、越界拒绝；web_fetch 私网拒绝 | 4/4 PASS |
| `test:calib:schema` | TS `CALIB_MCP_TOOLS` 与 Python `tools/list` 的名称、必填参数逐项一致 | 1/1 PASS |
| `test:calib:host` | Host bundle 以 stdio 启动，`host.mcpProbe` 连 Python，列出 15 工具并调用 `calib_ping` | 1/1 PASS |
| `test:calib:parity` | 15 个黄金语料（1010 cues）无改动 finalize 后 cue 数/时间轴/文本逐行等价，verify 全过 | 1/1 PASS |

## 本轮修复

1. **空文本 cue 丢失**：`parse_srt` 原要求块至少 3 行，导致 `mode_pgr.srt` 的 2 个无文本 cue 被丢弃（251→249）。改为至少 2 行后，15 语料 1010 cues 全量保留，parity 通过。
2. **块间分隔**：`render_srt` 用双 EOL 连接，修复 verify 只能解析出 1 cue 的旧问题。
3. **stale token**：改为结构化 `isError:false` 返回，便于上层决策。

## 偏差与限制（如实记录）

- `calib_chunk_context` 的 `glossary` 目前恒为 `[]`，尚未接引擎 `modes.py` / `engine.py` 术语表。
- `web_search` 仅在设置 `VT_WEB_SEARCH_URL` 时可用，否则返回 `configured:false`；`web_fetch` 已做 http(s)、私网/回环拦截与 2MB 限制。
- `media_*` 依赖 `VT_FFMPEG` 或 PATH 中的 ffmpeg；无 ffmpeg 时返回结构化错误，不伪造证据。
- Host 侧当前使用 `VT_HOST_DIAGNOSTICS=1` 的 `host.mcpProbe` 完成连通验证；P4/P5 由 Agent Core `McpHub` 接管正式调用。
