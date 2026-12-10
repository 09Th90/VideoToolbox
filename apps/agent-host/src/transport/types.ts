// @version 4.22.5

import type { RpcMessage } from '@vt/shared'

/** Host 传输层抽象：Electron MessagePort 与 CI stdio 共用同一套 RPC 语义。 */
export interface HostTransport {
  start(): Promise<void>
  send(message: RpcMessage): void
  onMessage(handler: (message: unknown) => void): void
  onClose(handler: () => void): void
  close(): Promise<void>
}
