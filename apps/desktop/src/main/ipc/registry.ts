// @version 4.22.5

/**
 * 按功能挂载 / 卸载 IPC 处理器的注册器。
 *
 * 与 Electron 解耦：只依赖一个最小的 `IpcMainLike` 适配接口，
 * 因此既能在主进程里包 `ipcMain`，也能在纯 Node 环境里用假总线做测试。
 *
 * 注册规则：
 * 1. 一个功能只能挂载一次，重复挂载直接抛错；
 * 2. 一个通道只能由一个功能持有，重复注册直接抛错；
 * 3. 功能必须提供其归属表里声明的全部通道（不允许漏注册）；
 * 4. 注销只移除该功能自己的通道，其他功能不受影响。
 */
import {
  FEATURE_IPC_CHANNELS,
  IPC_CHANNEL_LIST,
  type FeatureId,
  type IpcChannel,
  type IpcContract
} from '../../shared/ipc-contract'

/** 最小化的 IPC 事件对象：处理器基本不用它，仅保持 Electron 的实参形状。 */
export interface IpcInvokeEvent {
  readonly sender?: unknown
  readonly senderId?: number
  readonly frameId?: number
  readonly processId?: number
}

export type IpcHandler<C extends IpcChannel> = (
  event: IpcInvokeEvent,
  ...args: IpcContract[C]['args']
) => IpcContract[C]['result'] | Promise<IpcContract[C]['result']>

/** 功能处理器表：键为通道名，值必须匹配该通道的参数与返回值契约。 */
export type FeatureIpcHandlers = {
  [C in IpcChannel]?: IpcHandler<C>
}

export type IpcMainListener = (event: IpcInvokeEvent, ...args: unknown[]) => unknown

/** 与 Electron `ipcMain` 对齐的最小接口（测试可替换为假总线）。 */
export interface IpcMainLike {
  handle(channel: string, listener: IpcMainListener): void
  removeHandler(channel: string): void
}

export type IpcRegistrationErrorCode =
  | 'duplicate-feature'
  | 'duplicate-channel'
  | 'unknown-channel'
  | 'foreign-channel'
  | 'incomplete-feature'
  | 'empty-feature'
  | 'invalid-handler'

/** 注册期的显式错误：错误码 + 中文说明，便于测试与排障。 */
export class IpcRegistrationError extends Error {
  readonly code: IpcRegistrationErrorCode

  constructor(code: IpcRegistrationErrorCode, message: string) {
    super(message)
    this.name = 'IpcRegistrationError'
    this.code = code
  }
}

export class IpcFeatureRegistry {
  private readonly owners = new Map<IpcChannel, FeatureId>()
  private readonly features = new Map<FeatureId, readonly IpcChannel[]>()

  constructor(private readonly bus: IpcMainLike) {}

  /**
   * 挂载一个功能。失败时已挂载的通道会回滚，不留下半注册状态。
   * @returns 本次实际挂载的通道（按功能声明顺序）
   */
  registerFeatureIpc(featureId: FeatureId, handlers: FeatureIpcHandlers): readonly IpcChannel[] {
    const existing = this.features.get(featureId)
    if (existing) {
      throw new IpcRegistrationError(
        'duplicate-feature',
        `[IPC] 功能「${featureId}」重复注册：通道 ${existing.join('、')} 已在 ipcMain 中挂载；` +
          `重新挂载前请先 unregisterFeatureIpc('${featureId}')。`
      )
    }

    const declared = FEATURE_IPC_CHANNELS[featureId] as readonly IpcChannel[]
    const requested = Object.keys(handlers) as IpcChannel[]

    if (requested.length === 0) {
      throw new IpcRegistrationError('empty-feature', `[IPC] 功能「${featureId}」没有提供任何处理器。`)
    }

    for (const channel of requested) {
      if (!(IPC_CHANNEL_LIST as readonly string[]).includes(channel)) {
        throw new IpcRegistrationError(
          'unknown-channel',
          `[IPC] 通道「${channel}」未在 src/shared/ipc-contract.ts 的契约中声明，禁止注册。`
        )
      }
      const owner = this.owners.get(channel)
      if (owner) {
        throw new IpcRegistrationError(
          'duplicate-channel',
          `[IPC] 通道重复注册：「${channel}」已由功能「${owner}」注册，功能「${featureId}」不能再次占用。`
        )
      }
      if (!declared.includes(channel)) {
        throw new IpcRegistrationError(
          'foreign-channel',
          `[IPC] 通道「${channel}」不属于功能「${featureId}」；该功能只能注册：${declared.join('、')}。`
        )
      }
      if (typeof handlers[channel] !== 'function') {
        throw new IpcRegistrationError(
          'invalid-handler',
          `[IPC] 通道「${channel}」的处理器不是函数（功能「${featureId}」）。`
        )
      }
    }

    const missing = declared.filter((channel) => !requested.includes(channel))
    if (missing.length) {
      throw new IpcRegistrationError(
        'incomplete-feature',
        `[IPC] 功能「${featureId}」注册不完整：缺少通道 ${missing.join('、')}（应注册 ${declared.length} 个，实际 ${requested.length} 个）。`
      )
    }

    const mounted: IpcChannel[] = []
    try {
      for (const channel of requested) {
        this.bus.handle(channel, handlers[channel] as IpcMainListener)
        this.owners.set(channel, featureId)
        mounted.push(channel)
      }
    } catch (error) {
      for (const channel of mounted) {
        this.bus.removeHandler(channel)
        this.owners.delete(channel)
      }
      throw error
    }

    const ordered = declared.slice()
    this.features.set(featureId, ordered)
    return ordered
  }

  /**
   * 注销一个功能：只移除该功能持有的通道。
   * 未挂载的功能视为空操作（返回空数组），便于关停时幂等调用。
   */
  unregisterFeatureIpc(featureId: FeatureId): readonly IpcChannel[] {
    const channels = this.features.get(featureId)
    if (!channels) return []

    for (const channel of channels) {
      this.bus.removeHandler(channel)
      this.owners.delete(channel)
    }
    this.features.delete(featureId)
    return channels
  }

  /** 注销全部已挂载功能（测试 / 关停用）。 */
  unregisterAll(): void {
    for (const featureId of [...this.features.keys()]) this.unregisterFeatureIpc(featureId)
  }

  hasFeature(featureId: FeatureId): boolean {
    return this.features.has(featureId)
  }

  channelsOf(featureId: FeatureId): readonly IpcChannel[] {
    return this.features.get(featureId) ?? []
  }

  ownerOf(channel: IpcChannel): FeatureId | undefined {
    return this.owners.get(channel)
  }

  hasChannel(channel: IpcChannel): boolean {
    return this.owners.has(channel)
  }

  /** 当前已注册的通道（按契约声明顺序，便于日志与自检）。 */
  registeredChannels(): readonly IpcChannel[] {
    return IPC_CHANNEL_LIST.filter((channel) => this.owners.has(channel))
  }
}
