/**
 * 编辑页导出模态的纯模型：建议路径、过滤器、草稿重置与原生另存为判定。
 *
 * 不依赖 React / DOM / Electron，供 ExportModal 与纯函数单测复用。
 */
import type {
  PickSaveFileFilter,
  PickSaveFileOptions
} from '../../../../shared/contracts/media'

export type ExportMode = 'save' | 'export-srt' | 'export-ass'
export type ExportOpenMode = false | 'choice' | ExportMode

export interface ExportPickOutcome {
  ok: boolean
  canceled: boolean
  path?: string
  error?: string
}

export type PickSavePath = (options?: PickSaveFileOptions) => Promise<ExportPickOutcome>

export type ExportSubmission =
  | { action: 'submit'; path: string }
  | { action: 'cancel' }
  | { action: 'error'; message: string }

/** 导出草稿键：模式或格式或作用域文档变化时键变化，已选路径自动失效（save 与 export-srt 互不串键）。 */
export function exportDraftKey(
  mode: ExportOpenMode,
  target: 'subtitle' | 'video',
  format: 'srt' | 'ass',
  scopeKey = ''
): string {
  if (!mode) return 'closed'
  const scope = scopeKey ? `:${scopeKey}` : ''
  if (mode === 'choice') return `choice:${target}:${format}${scope}`
  return `${mode}:${target}:${format}${scope}`
}

/** 仅当草稿属于当前模式/格式/文档作用域时才沿用已选路径，否则回到建议路径。 */
export function resolveChosenPath(
  draft: { key: string; path: string } | null,
  currentKey: string
): string | null {
  return draft && draft.key === currentKey ? draft.path : null
}

/**
 * 建议落点：优先跟着字幕文档走；字幕未落盘时退到视频同目录。
 * 弹幕 JSON 来源（xxx_弹幕.live_chat.json / xxx.jsonl）丢掉数据后缀，与视频同名。
 */
export function suggestExportPath(source: string | null | undefined, mode: ExportMode): string {
  if (!source) return ''
  const normalized = source.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  const dir = slash >= 0 ? normalized.slice(0, slash) : ''
  const file = slash >= 0 ? normalized.slice(slash + 1) : normalized
  const stem = file
    .replace(/\.live_chat\.json$/i, '')
    .replace(/\.(jsonl|json)$/i, '')
    .replace(/\.[^.]+$/, '')
    .replace(/[. ]+$/g, '')
  if (!stem) return ''
  const sep = source.includes('\\') ? '\\' : '/'
  const prefix = dir ? `${dir.replace(/\//g, sep)}${sep}` : ''
  if (mode === 'export-ass') return `${prefix}${stem}.ass`
  if (mode === 'save') return `${prefix}${stem}.srt`
  return `${prefix}${stem}.export.srt`
}

/** 目标绝对路径与所选格式后缀一致性校验（模态内即时提示 + workspace 提交前二次自守）。 */
export function validateExportTargetPath(
  filePath: string,
  format: 'srt' | 'ass'
): { ok: true } | { ok: false; message: string } {
  const trimmed = (filePath ?? '').trim()
  if (!trimmed) return { ok: false, message: '请先选择保存位置' }
  if (!/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(trimmed)) {
    return { ok: false, message: '保存路径必须是完整绝对路径' }
  }
  const expected = format === 'ass' ? '.ass' : '.srt'
  if (!trimmed.toLowerCase().endsWith(expected)) {
    return {
      ok: false,
      message: `所选格式为 ${expected}，目标文件也必须以 ${expected} 结尾：${trimmed}`
    }
  }
  return { ok: true }
}

/** saveTo 结构化结果决定 ExportModal 是否关闭：仅成功才关窗，失败留在模态内展示错误。 */
export function shouldCloseExportAfterSave(outcome: { ok: boolean }): boolean {
  return outcome.ok === true
}

/** 导出过滤器跟随格式：SRT → .srt，ASS → .ass。 */
export function exportSaveFilters(mode: ExportMode): PickSaveFileFilter[] {
  return mode === 'export-ass'
    ? [{ name: 'ASS 字幕（.ass）', extensions: ['ass'] }]
    : [{ name: 'SRT 字幕（.srt）', extensions: ['srt'] }]
}

export function exportDialogTitle(mode: ExportMode): string {
  return mode === 'export-ass' ? '导出 ASS 字幕' : mode === 'save' ? '保存 SRT 字幕' : '导出 SRT 字幕'
}

/**
 * 提交前决定目标路径：
 * - 已通过「选择位置…」选定路径 → 直接提交；
 * - 否则用建议路径作默认值调原生另存为；
 * - 取消 → `{ action: 'cancel' }`（调用方不得触发 editSave）；
 * - 对话框失败 → `{ action: 'error' }`。
 */
export async function resolveExportSubmission(args: {
  chosenPath: string | null
  suggestedPath: string
  mode: ExportMode
  pick: PickSavePath
}): Promise<ExportSubmission> {
  const chosen = args.chosenPath?.trim()
  if (chosen) return { action: 'submit', path: chosen }

  const options: PickSaveFileOptions = {
    title: exportDialogTitle(args.mode),
    filters: exportSaveFilters(args.mode)
  }
  const defaultPath = args.suggestedPath.trim()
  if (defaultPath) options.defaultPath = defaultPath

  let picked: ExportPickOutcome
  try {
    picked = await args.pick(options)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { action: 'error', message: '另存为对话框失败：' + message }
  }
  if (picked.canceled) return { action: 'cancel' }
  if (!picked.ok || !picked.path) {
    return { action: 'error', message: picked.error || '未能取得另存为路径' }
  }
  return { action: 'submit', path: picked.path }
}