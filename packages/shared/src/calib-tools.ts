// @version 4.22.5

/**
 * Python MCP 校准工具契约（TS 侧唯一清单）。
 *
 * 只固化工具名与必填参数，完整 JSON Schema 由 Python `TOOLS` 提供；
 * `tools/calib-mcp/schema-parity.test.ts` 逐项比对，防止两边漂移。
 */
export interface CalibMcpToolSpec {
  name: string
  requiredArgs: string[]
  /** 会修改会话状态（commit/finalize/close）。 */
  mutating: boolean
}

export const CALIB_MCP_TOOLS: readonly CalibMcpToolSpec[] = [
  { name: 'calib_ping', requiredArgs: [], mutating: false },
  { name: 'calib_session_open', requiredArgs: ['sourcePath', 'mode'], mutating: true },
  { name: 'calib_session_close', requiredArgs: ['sessionId'], mutating: true },
  { name: 'calib_plan', requiredArgs: ['sessionId'], mutating: true },
  { name: 'calib_chunk_context', requiredArgs: ['sessionId', 'chunkId'], mutating: false },
  { name: 'calib_validate_change', requiredArgs: ['sessionId', 'chunkId', 'validationToken', 'changes'], mutating: false },
  { name: 'calib_validate_rewrite', requiredArgs: ['original', 'rewritten'], mutating: false },
  { name: 'calib_commit_chunk', requiredArgs: ['sessionId', 'chunkId', 'validationToken', 'changes', 'idempotencyKey'], mutating: true },
  { name: 'calib_finalize', requiredArgs: ['sessionId'], mutating: true },
  { name: 'calib_verify', requiredArgs: ['sessionId'], mutating: false },
  { name: 'kb_lookup', requiredArgs: ['query'], mutating: false },
  { name: 'web_search', requiredArgs: ['query'], mutating: false },
  { name: 'web_fetch', requiredArgs: ['url'], mutating: false },
  { name: 'media_audio_evidence', requiredArgs: ['path'], mutating: false },
  { name: 'media_frame_evidence', requiredArgs: ['path'], mutating: false },
  { name: 'calib_consistency', requiredArgs: ['sessionId'], mutating: false },
  { name: 'calib_audit', requiredArgs: ['sessionId'], mutating: false },
  { name: 'calib_meta', requiredArgs: ['sessionId', 'action'], mutating: false },
  { name: 'calib_kb_candidates', requiredArgs: ['sessionId'], mutating: false },
  { name: 'calib_kb_promote', requiredArgs: ['kbPath', 'entries'], mutating: true },
  { name: 'srt_context', requiredArgs: ['sessionId', 'cueIndex'], mutating: false },
  { name: 'calib_check_candidate', requiredArgs: ['sessionId', 'cueIndex', 'text'], mutating: false }
] as const

export const CALIB_MCP_TOOL_NAMES = CALIB_MCP_TOOLS.map((tool) => tool.name)
