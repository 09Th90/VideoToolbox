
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
} from '../../../shared/contracts/editor'
import type { FeatureIpcHandlers } from '../registry'
import { log, progress, showOpen } from '../runtime'
import { importPack, listPresets, removePreset } from '../../services/font-presets'
import type {
  StylePresetsImportResult,
  StylePresetsListResult,
  StylePresetsRemoveResult
} from '../../../shared/contracts/editor'

const deps = { onLog: log, onProgress: progress }

export const editHandlers = {
  [IPC_CHANNELS.editLoad]: async (
    _event,
    fileOrPayload: string | { file?: string; kind?: unknown },
    kindArg?: unknown
  ): Promise<EditorLoadResult> => {
    const rawFile = typeof fileOrPayload === 'string' ? fileOrPayload : fileOrPayload?.file ?? ''
    const rawKind =
      typeof kindArg === 'string'
        ? kindArg
        : typeof fileOrPayload === 'object' && fileOrPayload !== null
          ? fileOrPayload.kind
          : undefined
    const kind: 'subtitle' | 'danmaku' | undefined =
      rawKind === 'subtitle' || rawKind === 'danmaku' ? rawKind : undefined
    return editorLoad(typeof rawFile === 'string' ? rawFile : '', deps, kind)
  },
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
  ): Promise<PlayerCommandResult> => playerCommand(command),

  /* 字幕样式预设库：列表 / 导入 zip（主进程自己弹对话框）/ 删除 */
  [IPC_CHANNELS.editPresetsList]: async (): Promise<StylePresetsListResult> => listPresets(),

  [IPC_CHANNELS.editPresetsImport]: async (): Promise<StylePresetsImportResult> => {
    const picked = await showOpen({
      title: '选择字体样式数据包（zip）',
      filters: [{ name: '样式数据包', extensions: ['zip'] }],
      properties: ['openFile']
    })
    const file = picked.canceled ? '' : (picked.filePaths[0] ?? '')
    if (!file) {
      return {
        ok: false,
        canceled: true,
        imported: 0,
        skipped: 0,
        warnings: [],
        presets: listPresets().presets
      }
    }
    const result = await importPack(file)
    log(
      'edit',
      result.ok
        ? `样式预设导入：${result.imported} 条（跳过 ${result.skipped}）`
        : `样式预设导入失败：${result.error ?? '未知原因'}`,
      result.ok ? 'ok' : 'warn'
    )
    return result
  },

  [IPC_CHANNELS.editPresetsRemove]: async (_event, id: string): Promise<StylePresetsRemoveResult> =>
    removePreset(id)
} satisfies FeatureIpcHandlers
