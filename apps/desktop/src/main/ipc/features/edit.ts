// @version 4.22.5

/**
 * 功能：字幕编辑（edit:load / edit:save / edit:transform / edit:waveform）。
 * 全部 cue 变换与 SRT/ASS 字节 IO 在 Python editor-service（引擎单源 subtitle_editor_core），
 * handler 只转发事件与参数；事件复用 subtitle:log / subtitle:progress（scope=edit，ADR D11）。
 *
 * player:command（Round7 Phase 3，ADR §10.5）同样归 edit 功能持有：
 * handler 只把动作联合交给 player-daemon 单例；daemon 生命周期（spawn / 事件转发 /
 * 退出 terminate）由 src/main/index.ts 装配，handler 不触碰窗口。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { editorLoad, editorSave, editorTransform, editorWaveform } from '../../services/editor-python'
import { playerCommand } from '../../services/player-daemon'
import type {
  EditorLoadResult,
  EditorSaveOptions,
  EditorSaveResult,
  EditorTransformOptions,
  EditorTransformResult,
  EditorWaveformOptions,
  EditorWaveformResult,
  PlayerCommandAction,
  PlayerCommandResult
} from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress } from '../runtime'

const deps = { onLog: log, onProgress: progress }

export const editHandlers = {
  [IPC_CHANNELS.editLoad]: async (_event, file: string): Promise<EditorLoadResult> =>
    editorLoad(file, deps),
  [IPC_CHANNELS.editSave]: async (
    _event,
    options: EditorSaveOptions
  ): Promise<EditorSaveResult> => editorSave(options, deps),
  [IPC_CHANNELS.editTransform]: async (
    _event,
    options: EditorTransformOptions
  ): Promise<EditorTransformResult> => editorTransform(options, deps),
  [IPC_CHANNELS.editWaveform]: async (
    _event,
    options: EditorWaveformOptions
  ): Promise<EditorWaveformResult> => editorWaveform(options, deps),
  [IPC_CHANNELS.playerCommand]: async (
    _event,
    command: PlayerCommandAction
  ): Promise<PlayerCommandResult> => playerCommand(command)
} satisfies FeatureIpcHandlers
