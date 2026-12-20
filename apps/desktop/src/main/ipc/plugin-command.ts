/**
 * 插件命令分发纯逻辑（不 import Electron，便于单测）。
 * plugin-plane.ts 负责把它挂到 ipcMain 并广播 plugin:event。
 */
import {
  makePluginError,
  parsePluginCommand,
  type PluginCommandResult
} from '../../shared/plugin-contract'
import { PluginManagerError, type PluginManager } from '../services/plugin-manager'

/** 解析 → manager.list / manager.invoke → 永远返回类型化结果信封，不抛裸异常。 */
export async function handlePluginCommand(
  manager: Pick<PluginManager, 'list' | 'invoke'>,
  rawInput: unknown
): Promise<PluginCommandResult> {
  const command = parsePluginCommand(rawInput)
  if (!command) {
    return {
      ok: false,
      error: makePluginError('invalid-request', '无效的 plugin 命令。')
    }
  }

  if (command.action === 'list') {
    return { ok: true, plugins: manager.list(), error: null }
  }

  try {
    const raw = await manager.invoke(command.pluginId, command.op, command.args)
    let result: unknown
    try {
      result = raw === undefined ? undefined : structuredClone(raw)
    } catch {
      return {
        ok: false,
        error: makePluginError(
          'invalid-result',
          `插件 "${command.pluginId}" 的操作 "${command.op}" 返回了无法经 IPC 传输的值`
        )
      }
    }
    return { ok: true, result, error: null }
  } catch (error) {
    if (error instanceof PluginManagerError) {
      return {
        ok: false,
        error: makePluginError(error.code, error.message, error.detail)
      }
    }
    return {
      ok: false,
      error: makePluginError(
        'handler-error',
        `插件 "${command.pluginId}" 的操作 "${command.op}" 执行失败`,
        error instanceof Error ? error.message : String(error)
      )
    }
  }
}