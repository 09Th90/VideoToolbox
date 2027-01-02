
/**
 * 编辑积木的唯一宿主服务边界。
 *
 * 只有本文件可以触碰宿主桥（props.api / window.playerControls / window.winControls）；
 * components / hooks 不直接调用 window.* 宿主桥，也不 import Node / Electron 或兄弟积木；
 * 文件仅以标准浏览器 API 做纯桥接；所有调用返回服务原意（ok/status/error 内联，无 partial），
 * 桥缺失或宿主未实现时返回可读失败，绝不伪造成功。
 *
 * 通道归属（ADR-0003 §7）：editLoad/editSave/editTransform/editWaveform 经
 * preload 白名单；compose 复用共享 compose:run；文件对话框经 dialog:pickMedia。
 */
import type {
  EditorLoadResult,
  EditorSaveOptions,
  EditorSaveResult,
  EditorServiceError,
  EditorTransformOptions,
  EditorTransformResult,
  EditorWaveformOptions,
  EditorWaveformResult,
  StylePreset,
  StylePresetsImportResult,
  StylePresetsListResult,
  StylePresetsRemoveResult
} from '../../../../shared/contracts/editor'
import type {
  EditorApi,
  PlayerApi,
  PlayerControlsApi,
  SubtitleApi
} from '../../../../shared/contracts/ipc-api'
import type {
  PickSaveFileOptions,
  PickSaveFileResult
} from '../../../../shared/contracts/media'
import type {
  ComposeRunOptions,
  ComposeRunResult
} from '../../../../shared/contracts/subtitle'
import type { ComposeInputs, ComposeStatus } from './types'
import { baseName } from './model'

/* ------------------------------------------------------------------ */
/* 桥接：props.api（SubtitleApi 形状）→ EditorApi                       */
/* ------------------------------------------------------------------ */

/**
 * 结构化桥接：preload 已暴露 editLoad/editSave/editTransform 时返回可用桥，
 * 否则返回 null（页面降级为「等待宿主服务」，不伪造成功）。
 */
export function resolveEditorApi(api: SubtitleApi): EditorApi | null {
  const candidate = api as unknown as Partial<EditorApi>
  if (
    typeof candidate.editLoad === 'function' &&
    typeof candidate.editSave === 'function' &&
    typeof candidate.editTransform === 'function' &&
    typeof candidate.editWaveform === 'function'
  ) {
    return candidate as EditorApi
  }
  return null
}

export function composeSupported(api: SubtitleApi): boolean {
  return typeof api.composeRun === 'function'
}

/* ------------------------------------------------------------------ */
/* 编辑四通道薄包装（异常 → 同形失败联合，信封语义不伪造）                */
/* ------------------------------------------------------------------ */

export async function editLoad(
  editor: EditorApi,
  file: string,
  kind?: 'subtitle' | 'danmaku'
): Promise<EditorLoadResult> {
  try {
    return kind === undefined ? await editor.editLoad(file) : await editor.editLoad(file, kind)
  } catch (error) {
    return failure('读取字幕失败：' + errorText(error))
  }
}

export async function editSave(
  editor: EditorApi,
  options: EditorSaveOptions
): Promise<EditorSaveResult> {
  try {
    return await editor.editSave(options)
  } catch (error) {
    return failure('写出字幕失败：' + errorText(error))
  }
}

export async function editTransform(
  editor: EditorApi,
  options: EditorTransformOptions
): Promise<EditorTransformResult> {
  try {
    return await editor.editTransform(options)
  } catch (error) {
    return failure('变换失败：' + errorText(error))
  }
}

export async function editWaveform(
  editor: EditorApi,
  options: EditorWaveformOptions
): Promise<EditorWaveformResult> {
  try {
    return await editor.editWaveform(options)
  } catch (error) {
    return failure('波形提取失败：' + errorText(error))
  }
}

function failure(message: string): { ok: false; status: 'failed'; error: EditorServiceError } {
  return {
    ok: false,
    status: 'failed',
    error: { code: 'internal', message, detail: null, retryable: false }
  }
}

/* ------------------------------------------------------------------ */
/* 样式预设库（edit:presets.*）                                          */
/* ------------------------------------------------------------------ */

export interface PresetsApi {
  editPresetsList(): Promise<StylePresetsListResult>
  editPresetsImport(): Promise<StylePresetsImportResult>
  editPresetsRemove(id: string): Promise<StylePresetsRemoveResult>
}

export function resolvePresetsApi(api: SubtitleApi): PresetsApi | null {
  if (
    typeof api.editPresetsList === 'function' &&
    typeof api.editPresetsImport === 'function' &&
    typeof api.editPresetsRemove === 'function'
  ) {
    return api as PresetsApi
  }
  return null
}

export async function listStylePresets(api: SubtitleApi): Promise<StylePresetsListResult> {
  const presets = resolvePresetsApi(api)
  if (!presets) return { ok: false, presets: [], fonts: [], dir: '', error: '宿主未接 edit:presets.*' }
  try {
    return await presets.editPresetsList()
  } catch (error) {
    return { ok: false, presets: [], fonts: [], dir: '', error: '读取预设失败：' + errorText(error) }
  }
}

export async function importStylePresets(api: SubtitleApi): Promise<StylePresetsImportResult> {
  const presets = resolvePresetsApi(api)
  if (!presets) {
    return { ok: false, imported: 0, skipped: 0, warnings: [], presets: [], error: '宿主未接 edit:presets.*' }
  }
  try {
    return await presets.editPresetsImport()
  } catch (error) {
    return {
      ok: false,
      imported: 0,
      skipped: 0,
      warnings: [],
      presets: [],
      error: '导入失败：' + errorText(error)
    }
  }
}

export function findPreset(presets: StylePreset[], id: string): StylePreset | null {
  return presets.find((preset) => preset.id === id) ?? null
}

/* ------------------------------------------------------------------ */
/* 文件对话框（dialog:pickMedia）                                       */
/* ------------------------------------------------------------------ */

export interface PickOutcome {
  ok: boolean
  canceled: boolean
  path?: string
  name?: string
  kind?: 'video' | 'audio' | 'subtitle' | 'danmaku'
  code?: string
  error?: string
}

export async function pickMediaFile(
  api: SubtitleApi,
  title: string,
  kind?: 'media' | 'image' | 'danmaku' | 'video' | 'audio' | 'subtitle'
): Promise<PickOutcome> {
  try {
    const result = await api.pickMedia(kind ? { title, kind } : { title })
    if (result.canceled) return { ok: true, canceled: true }
    if (!result.ok || !result.path) {
      return {
        ok: false,
        canceled: false,
        ...(result.code ? { code: result.code } : {}),
        error: result.error || '文件选择失败'
      }
    }
    return { ok: true, canceled: false, path: result.path, name: result.name, kind: result.kind }
  } catch (error) {
    return { ok: false, canceled: false, error: '文件选择失败：' + errorText(error) }
  }
}


export interface PickSaveOutcome {
  ok: boolean
  canceled: boolean
  path?: string
  error?: string
}

/**
 * 原生另存为包装（dialog:pickSaveFile）：只取路径，不写盘。
 * 桥缺失返回可读失败；取消返回 `{ ok: true, canceled: true }`。
 */
export async function pickSavePath(
  api: SubtitleApi,
  options: PickSaveFileOptions = {}
): Promise<PickSaveOutcome> {
  if (typeof api.pickSaveFile !== 'function') {
    return { ok: false, canceled: false, error: '宿主未接入原生另存为对话框（dialog:pickSaveFile）' }
  }
  try {
    const result: PickSaveFileResult = await api.pickSaveFile(options)
    if (result.canceled) return { ok: true, canceled: true }
    if (!result.ok || !result.path) {
      return { ok: false, canceled: false, error: result.error || '另存为对话框未返回路径' }
    }
    return { ok: true, canceled: false, path: result.path }
  } catch (error) {
    return { ok: false, canceled: false, error: '另存为对话框失败：' + errorText(error) }
  }
}

/* ------------------------------------------------------------------ */
/* 内嵌字幕（compose:run，复用共享契约；不 import 兄弟积木）              */
/* ------------------------------------------------------------------ */

/**
 * 自动输出文件名：`<视频名>.composed.<mp4|mkv>`（与 compose-core 的
 * defaultComposeName 同口径；没有视频时返回空串，UI 留占位提示）。
 */
export function autoComposeName(video: string, mode: ComposeInputs['mode']): string {
  const stem = baseName(video).replace(/\.[^.]+$/, '').replace(/[. ]+$/g, '')
  if (!stem) return ''
  return `${stem}.composed${mode === 'mkv' ? '.mkv' : '.mp4'}`
}

/**
 * 「输出文件夹 + 文件名」→ compose:run 的 out 绝对路径。
 * 文件夹留空返回空串（服务默认 data/agent_out/<时间戳>/）。
 * 文件名缺省时按视频名自动生成，扩展名跟随 mode；清理 Windows 非法尾点/尾空格。
 */
export function composeOutPath(inputs: ComposeInputs): string {
  const dir = inputs.outDir.trim()
  if (!dir) return ''
  const ext = inputs.mode === 'mkv' ? '.mkv' : '.mp4'
  const raw = inputs.outName.trim() || autoComposeName(inputs.video, inputs.mode)
  if (!raw) return ''
  const stem = raw
    .replace(/\.(mp4|mkv)$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!stem) return ''
  const sep = dir.includes('\\') ? '\\' : '/'
  return /[\\/]$/.test(dir) ? `${dir}${stem}${ext}` : `${dir}${sep}${stem}${ext}`
}

export const COMPOSE_QUALITY_PRESETS: Record<
  Exclude<NonNullable<ComposeInputs['qualityPreset']>, 'custom'>,
  {
    encoder: NonNullable<ComposeInputs['encoder']>
    crf: number
    preset: string
    bitrate: number
    tenBit: boolean
  }
> = {
  balanced: { encoder: 'libx264', crf: 22, preset: 'medium', bitrate: 0, tenBit: false },
  high: { encoder: 'libx264', crf: 19, preset: 'medium', bitrate: 0, tenBit: false },
  small: { encoder: 'libx265', crf: 24, preset: 'medium', bitrate: 0, tenBit: false },
  'fast-nvenc': { encoder: 'nvenc', crf: 23, preset: 'p5', bitrate: 0, tenBit: false },
  'fast-h264-nvenc': { encoder: 'h264_nvenc', crf: 23, preset: 'p5', bitrate: 0, tenBit: false }
}

export function buildComposeRequest(inputs: ComposeInputs): ComposeRunOptions {
  const container = inputs.mode === 'mkv' ? 'mkv' : 'mp4'
  const request: ComposeRunOptions = {
    video: inputs.video.trim(),
    sub: inputs.sub.trim(),
    container,
    mode: inputs.mode === 'burn' ? 'burn' : 'soft'
  }
  const audio = inputs.audio.trim()
  if (audio) request.audio = audio
  const out = composeOutPath(inputs)
  if (out) request.out = out
  if (inputs.mode === 'burn' && inputs.removeSubAfter === true) request.removeSubAfter = true
  if (inputs.mode === 'burn') {
    const presetKey = inputs.qualityPreset ?? 'balanced'
    if (presetKey !== 'custom') {
      const p = COMPOSE_QUALITY_PRESETS[presetKey]
      request.encoder = p.encoder
      request.crf = p.crf
      request.preset = p.preset
      request.bitrate = p.bitrate
      request.tenBit = p.tenBit
    } else {
      if (inputs.encoder) request.encoder = inputs.encoder
      if (inputs.crf !== undefined) request.crf = inputs.crf
      if (inputs.preset) request.preset = inputs.preset
      if (inputs.bitrate !== undefined) request.bitrate = inputs.bitrate
      if (inputs.tenBit !== undefined) request.tenBit = inputs.tenBit
    }
  }
  return request
}

export async function runCompose(api: SubtitleApi, inputs: ComposeInputs): Promise<ComposeStatus> {
  if (typeof api.composeRun !== 'function') {
    return {
      phase: 'waiting-host',
      pct: 0,
      label: '等待宿主 compose:run',
      message: '当前 preload 未暴露 compose:run；UI 不会伪造成功。'
    }
  }
  const video = inputs.video.trim()
  const sub = inputs.sub.trim()
  if (!video) return composeFail('请先打开一段视频')
  if (!sub) return composeFail('请先保存当前字幕（内嵌字幕需要字幕文件）')
  try {
    const raw: ComposeRunResult = await api.composeRun(buildComposeRequest(inputs))
    const ok = raw.ok === true
    return {
      phase: ok ? 'success' : raw.partialOutput === true ? 'partial' : 'failed',
      pct: ok ? 100 : 0,
      label: ok ? '合成完成' : raw.partialOutput === true ? '失败（可能留下半成品）' : '合成失败',
      ...(raw.error ? { message: raw.error } : {}),
      result: raw
    }
  } catch (error) {
    return composeFail('合成调用失败：' + errorText(error))
  }
}

function composeFail(message: string): ComposeStatus {
  return { phase: 'failed', pct: 0, label: '合成失败', message }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* ------------------------------------------------------------------ */
/* 播放器纯边界（P6-2 底座；P6-3/P6-4 才接线，本文件不发起播放命令）        */
/* ------------------------------------------------------------------ */

/**
 * 结构化桥接：preload 已暴露 playerCommand 时返回可用 PlayerApi，否则 null
 * （页面降级为「等待宿主服务」，不伪造成功）。
 */
export function resolvePlayerApi(api: SubtitleApi): PlayerApi | null {
  const candidate = api as unknown as Partial<PlayerApi>
  if (typeof candidate.playerCommand === 'function') return candidate as PlayerApi
  return null
}

/**
 * 取播放器独立平面桥（playerRect / onPlayerState）。
 * 本模块是全渲染层唯一允许触碰 `window.playerControls` 的位置；桥缺失或形状不符返回 null。
 */
export function getPlayerControls(): PlayerControlsApi | null {
  const controls = window.playerControls
  if (
    controls &&
    typeof controls.playerRect === 'function' &&
    typeof controls.onPlayerState === 'function'
  ) {
    return controls
  }
  return null
}

/**
 * 立即关闭窗口：先置 beforeunload 旁路标记（供 P6-4 的关闭确认逻辑读取放行），
 * 再走 winControls.close()。本函数不发起任何播放器命令。
 */
export function closeWindowNow(): void {
  window.__playerCloseBypass = true
  window.winControls?.close()
}