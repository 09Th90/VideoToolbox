/**
 * 外部 DeepSeek Harness（dsh）独立 IPC 平面契约（同 job / plugin 口径，不计入 50 通道业务表）。
 *
 * 纯类型与常量：不引入 Electron、Node 或 DOM 依赖。
 */

export const HARNESS_COMMAND_CHANNEL = 'harness:command'

export const HARNESS_EVENT_CHANNELS = {
  status: 'harness:status',
  log: 'harness:log'
} as const

export type HarnessState =
  | 'ready'
  | 'missing'
  | 'no_node'
  | 'not_installed'
  | 'no_launcher'
  | 'disabled'

export type HarnessLogTone = 'dim' | 'info' | 'ok' | 'warn' | 'err'

export interface HarnessStatus {
  state: HarnessState
  detail: string
  dir: string
  source: 'env' | 'config' | 'appRoot' | 'sibling' | 'missing'
  launcher: string[]
  webAlive: boolean
  webUrl: string
  webPid: number | null
  runningTask: boolean
  lastError: string | null
}

export interface HarnessLogEvent {
  at: string
  tone: HarnessLogTone
  text: string
}

export type HarnessCommand =
  | { action: 'probe' }
  | { action: 'startWeb' }
  | { action: 'openWeb' }
  | { action: 'stopWeb' }
  | { action: 'runTask'; task: string; timeoutSec?: number }
  | { action: 'stopTask' }

export interface HarnessCommandResult {
  ok: boolean
  status: HarnessStatus
  url?: string
  answer?: string
  detail?: string
  error?: string
}

export interface HarnessApi {
  command(cmd: HarnessCommand): Promise<HarnessCommandResult>
  onStatus(cb: (status: HarnessStatus) => void): () => void
  onLog(cb: (event: HarnessLogEvent) => void): () => void
}
