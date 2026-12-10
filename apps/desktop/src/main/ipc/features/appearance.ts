// @version 4.22.5

/**
 * 功能：界面背景图（appearance:image）。
 *
 * 只读不写：入参是绝对路径，返回缩放后的 data URL；非法入参给结构化错误。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import type { AppearanceImageResult } from '../../../shared/types'
import { readAppearanceImage } from '../../services/appearance'
import type { FeatureIpcHandlers } from '../registry'

export interface AppearanceFeatureDeps {
  readonly read?: (file: string) => AppearanceImageResult
}

export function createAppearanceHandlers(deps: AppearanceFeatureDeps = {}): FeatureIpcHandlers {
  const read = deps.read ?? readAppearanceImage
  return {
    [IPC_CHANNELS.appearanceImage]: (_event, file: string): AppearanceImageResult => {
      try {
        return read(file)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { ok: false, error: message }
      }
    }
  } satisfies FeatureIpcHandlers
}

export const appearanceHandlers = createAppearanceHandlers()
