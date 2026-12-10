// @version 4.22.5

/**
 * Electron 运行时绑定：把注册器接到真实的 `ipcMain`，并对外暴露单例。
 * 业务功能模块不直接 import 本文件，只提供处理器表，由 src/main/ipc.ts 统一装配。
 */
import { ipcMain } from 'electron'
import type { FeatureId, IpcChannel } from '../../shared/ipc-contract'
import {
  IpcFeatureRegistry,
  type FeatureIpcHandlers,
  type IpcMainLike,
  type IpcMainListener
} from './registry'

const electronBus: IpcMainLike = {
  handle(channel: string, listener: IpcMainListener): void {
    ipcMain.handle(channel, listener as Parameters<typeof ipcMain.handle>[1])
  },
  removeHandler(channel: string): void {
    ipcMain.removeHandler(channel)
  }
}

export const ipcRegistry = new IpcFeatureRegistry(electronBus)

/** 挂载一个功能；重复功能或重复通道会抛 IpcRegistrationError。 */
export function registerFeatureIpc(
  featureId: FeatureId,
  handlers: FeatureIpcHandlers
): readonly IpcChannel[] {
  return ipcRegistry.registerFeatureIpc(featureId, handlers)
}

/** 卸载一个功能；只移除它自己的通道。 */
export function unregisterFeatureIpc(featureId: FeatureId): readonly IpcChannel[] {
  return ipcRegistry.unregisterFeatureIpc(featureId)
}
