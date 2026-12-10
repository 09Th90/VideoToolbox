// @version 4.22.5

/**
 * 功能：设置（settings:get / settings:patch / settings:test / settings:pickDirectory）。
 *
 * - 读取 / 保存 / 连通测试全部委托 main/services/settings.ts（Python CLI 为唯一真源）；
 * - 目录选择只开 Electron dialog，**不调用 Python Qt**；取消时不写任何配置，
 *   选中后也只回传路径，真正落盘由调用方显式发 settings:patch。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { getSettings, patchSettings, testSettings } from '../../services/settings'
import { discoverAiModels, type AiDiscoverDeps } from '../../services/ai-discover'
import type {
  AiDiscoverOptions,
  AiDiscoverResult,
  PickDirectoryOptions,
  PickDirectoryResult,
  SettingsGetResult,
  SettingsPatch,
  SettingsPatchResult,
  SettingsTestOptions,
  SettingsTestResult
} from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { showOpen } from '../runtime'

/** 可注入依赖：测试用假服务 / 假对话框，不启动真实 Python 或弹窗。 */
export interface SettingsFeatureDeps {
  readonly getSettings?: () => Promise<SettingsGetResult>
  readonly patchSettings?: (patch: SettingsPatch) => Promise<SettingsPatchResult>
  readonly testSettings?: (options: SettingsTestOptions) => Promise<SettingsTestResult>
  readonly chooseDirectory?: (options: PickDirectoryOptions) => Promise<PickDirectoryResult>
  readonly discoverAiModels?: (options: AiDiscoverOptions, deps?: AiDiscoverDeps) => Promise<AiDiscoverResult>
}

/** 默认目录选择：Electron dialog；取消 → canceled，不触碰任何配置。 */
export async function chooseDirectoryWithDialog(
  options: PickDirectoryOptions
): Promise<PickDirectoryResult> {
  try {
    const result = await showOpen({
      title: options.title || '选择目录',
      defaultPath: options.defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory']
    })
    const chosen = result.canceled ? '' : result.filePaths[0] || ''
    if (!chosen) return { ok: true, canceled: true }
    return { ok: true, path: chosen }
  } catch (error) {
    return { ok: false, error: '目录选择失败：' + (error as Error).message }
  }
}

export function createSettingsHandlers(deps: SettingsFeatureDeps = {}): FeatureIpcHandlers {
  const read = deps.getSettings ?? (() => getSettings())
  const write = deps.patchSettings ?? ((patch: SettingsPatch) => patchSettings(patch))
  const test = deps.testSettings ?? ((options: SettingsTestOptions) => testSettings(options))
  const choose = deps.chooseDirectory ?? chooseDirectoryWithDialog
  const discover = deps.discoverAiModels ?? ((options: AiDiscoverOptions) => discoverAiModels(options))

  return {
    [IPC_CHANNELS.settingsGet]: () => read(),
    [IPC_CHANNELS.settingsPatch]: (_event, patch) => write(patch),
    [IPC_CHANNELS.settingsTest]: (_event, options) => test(options),
    [IPC_CHANNELS.settingsPickDirectory]: (_event, options = {}) => choose(options),
    [IPC_CHANNELS.aiDiscover]: (_event, options = {}) => discover(options)
  } satisfies FeatureIpcHandlers
}

export const settingsHandlers = createSettingsHandlers()
