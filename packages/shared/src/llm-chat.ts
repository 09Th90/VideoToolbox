
/**
 * 跨进程共享的 LLM 对话消息契约。
 *
 * 放在 @vt/shared 供桌面主进程、agent-host 与其它包共用，避免业务代码反向依赖
 * @vt/calib/workflow 的内部类型。
 */
export interface LlmChatMessage {
  role: 'system' | 'user'
  content: string
}
