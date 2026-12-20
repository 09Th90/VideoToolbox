/**
 * 运行期插件独立 IPC 平面契约（口径同 job-contract.ts）。
 *
 * - 本文件只放纯类型、常量与解析函数，node / web 两套 tsconfig 均可编译；
 * - `plugin:command` / `plugin:event` 为独立平面，不进入 `ipc-contract.ts` 的
 *   核心业务通道契约与计数；主进程经 registerPluginIpc() 单独挂载，preload
 *   暴露 window.pluginHost；
 * - 插件新增任意后端 op 只需插件自己的 main/index.js 返回对应 handler，
 *   不需要再修改 shared/ipc-contract.ts、preload/index.ts 或 main/ipc.ts。
 */
import type { FeatureManifest } from './feature-manifest'

export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
/** op 名：字母开头，允许字母/数字/下划线/点/连字符，最长 64。 */
export const PLUGIN_OP_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export const PLUGIN_COMMAND_CHANNEL = 'plugin:command' as const

export const PLUGIN_EVENT_CHANNELS = {
  changed: 'plugin:event'
} as const

export type PluginEventChannel = (typeof PLUGIN_EVENT_CHANNELS)[keyof typeof PLUGIN_EVENT_CHANNELS]

export type PluginErrorCode =
  | 'invalid-request'
  | 'plugin-not-found'
  | 'unknown-op'
  | 'handler-error'
  | 'invalid-result'

export interface PluginError {
  code: PluginErrorCode
  message: string
  detail: string | null
}

/** 主进程维护的已加载插件描述；list / changed 事件都复用这一结构。 */
export interface PluginDescriptor {
  id: string
  version: string | null
  revision: string
  manifest: FeatureManifest
  /** vt-plugin://<id>/ui/entry.js?v=<revision> */
  uiUrl: string
  hasMain: boolean
  ops: string[]
}

export type PluginChangeType = 'added' | 'removed' | 'updated'

/** removed 事件携带最后一次已知的 descriptor，方便渲染层清缓存与日志。 */
export interface PluginChangeEvent {
  type: PluginChangeType
  plugin: PluginDescriptor
}

export type PluginCommand =
  | { action: 'list' }
  | { action: 'invoke'; pluginId: string; op: string; args?: unknown }

export type PluginListResult =
  | { ok: true; plugins: PluginDescriptor[]; error: null }
  | { ok: false; error: PluginError }

export type PluginInvokeResult =
  | { ok: true; result: unknown; error: null }
  | { ok: false; error: PluginError }

/** `plugin:command` 的返回信封：list 或 invoke，永远不向渲染层抛裸异常。 */
export type PluginCommandResult = PluginListResult | PluginInvokeResult

/** preload 注入 window.pluginHost 的 API。 */
export interface PluginHostApi {
  list(): Promise<PluginListResult>
  invoke(pluginId: string, op: string, args?: unknown): Promise<PluginInvokeResult>
  onChanged(callback: (event: PluginChangeEvent) => void): () => void
}

export function makePluginError(
  code: PluginErrorCode,
  message: string,
  detail: string | null = null
): PluginError {
  return { code, message, detail }
}

/** 归一化主进程 / preload 收到的未知 command，非法形状返回 null（IPC 边界防御）。 */
export function parsePluginCommand(input: unknown): PluginCommand | null {
  if (!input || typeof input !== 'object') return null
  const record = input as Record<string, unknown>
  if (record.action === 'list') return { action: 'list' }
  if (record.action !== 'invoke') return null

  const pluginId = typeof record.pluginId === 'string' ? record.pluginId.trim() : ''
  const op = typeof record.op === 'string' ? record.op.trim() : ''
  if (!PLUGIN_ID_PATTERN.test(pluginId)) return null
  if (!PLUGIN_OP_PATTERN.test(op)) return null

  return {
    action: 'invoke',
    pluginId,
    op,
    ...(Object.prototype.hasOwnProperty.call(record, 'args') ? { args: record.args } : {})
  }
}