
/**
 * 跨功能壳层服务：`dialog:pickMedia`。
 *
 * 只做一件事：打开 Electron 原生文件选择框并回传路径。
 * - 支持视频 / 音频 / SRT 字幕三类过滤器；
 * - 取消只返回 `{ ok: true, canceled: true }`，不自动 probe、不写配置；
 * - 不依赖任何页面 / 功能，属于跨功能壳层服务；
 * - 对话框实现可注入，单元测试不弹真实窗口。
 */
import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import type {
  MediaFileKind,
  PickMediaOptions,
  PickMediaResult,
  PickSaveFileFilter,
  PickSaveFileOptions,
  PickSaveFileResult
} from '../../shared/contracts/media'
import { programRoot } from './portable-paths'

export const VIDEO_EXTENSIONS = [
  'mp4', 'mkv', 'mov', 'avi', 'flv', 'ts', 'webm', 'm4v', 'wmv'
]

export const AUDIO_EXTENSIONS = [
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'
]

export const SUBTITLE_EXTENSIONS = ['srt', 'ass', 'ssa', 'vtt']
/** 编辑页字幕入口真实支持范围（与引擎 parse 口径一致，不含 .vtt/.txt）。 */
export const PICK_SUBTITLE_EXTENSIONS = ['srt', 'ass', 'ssa']
export const TEXT_EXTENSIONS = ['txt']

export const PICK_MEDIA_FILTERS: Electron.FileFilter[] = [
  {
    name: '流水线输入（视频 / 音频 / 字幕 / 文本）',
    extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, ...SUBTITLE_EXTENSIONS, ...TEXT_EXTENSIONS]
  },
  { name: '视频文件', extensions: [...VIDEO_EXTENSIONS] },
  { name: '音频文件', extensions: [...AUDIO_EXTENSIONS] },
  { name: '字幕文件', extensions: [...SUBTITLE_EXTENSIONS] },
  { name: '文本链接', extensions: [...TEXT_EXTENSIONS] },
  { name: '所有文件', extensions: ['*'] }
]

/** 专项选择（kind=video/audio/subtitle）：不带「所有文件 *」通配，强选后按扩展名二次拒绝。 */
export const VIDEO_ONLY_FILTERS: Electron.FileFilter[] = [
  { name: '视频文件', extensions: [...VIDEO_EXTENSIONS] }
]
export const AUDIO_ONLY_FILTERS: Electron.FileFilter[] = [
  { name: '音频文件', extensions: [...AUDIO_EXTENSIONS] }
]
export const SUBTITLE_ONLY_FILTERS: Electron.FileFilter[] = [
  { name: '字幕文件（SRT/ASS/SSA）', extensions: [...PICK_SUBTITLE_EXTENSIONS] }
]

/** 按扩展名归类；不认识的扩展名返回 null，由调用方决定如何处理。 */
export function classifyMediaFile(file: string): MediaFileKind | null {
  const ext = path.extname(file).replace(/^\./, '').toLowerCase()
  if (!ext) return null
  if (SUBTITLE_EXTENSIONS.includes(ext)) return 'subtitle'
  if (AUDIO_EXTENSIONS.includes(ext)) return 'audio'
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video'
  return null
}

export interface MediaDialogDeps {
  readonly showOpen?: (
    options: Electron.OpenDialogOptions
  ) => Promise<Electron.OpenDialogReturnValue>
  readonly showSave?: (
    options: Electron.SaveDialogOptions
  ) => Promise<Electron.SaveDialogReturnValue>
}

function defaultShowOpen(
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
}

function defaultShowSave(
  options: Electron.SaveDialogOptions
): Promise<Electron.SaveDialogReturnValue> {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const IMAGE_FILTERS: Electron.FileFilter[] = [
  { name: '图片（背景图）', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'] },
  { name: '所有文件', extensions: ['*'] }
]

/** 弹幕 JSON（YouTube live_chat / 标准化 jsonl）过滤器。 */
export const DANMAKU_EXTENSIONS = ['json', 'jsonl']
const DANMAKU_FILTERS: Electron.FileFilter[] = [
  { name: '弹幕 JSON（.live_chat.json / .jsonl）', extensions: [...DANMAKU_EXTENSIONS] },
  { name: '所有文件', extensions: ['*'] }
]

/**
 * 打开媒体文件选择框。
 * 取消路径不携带 path / name / kind，调用方不会误触发 probe 或写配置。
 */
/**
 * 弹幕 JSON 选择框的起始目录：`<数据根>/data/danmaku_test`（存在时）→ `data/danmaku` → 无。
 * 不传 defaultPath 时 Windows 会记住上次别的功能打开的目录（常见是空的「下载」），
 * 文件过滤器一挡看起来就是「没有可选的 json」。
 */
export function defaultDanmakuDir(root: string = programRoot()): string | undefined {
  try {
    for (const rel of [path.join('data', 'danmaku_test'), path.join('data', 'danmaku')]) {
      const dir = path.join(root, rel)
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir
    }
  } catch {
    /* 目录探测失败按未指定处理 */
  }
  return undefined
}

export async function pickMediaFile(
  options: PickMediaOptions = {},
  deps: MediaDialogDeps = {}
): Promise<PickMediaResult> {
  const raw = options && typeof options === 'object' ? options : {}
  const show = deps.showOpen ?? defaultShowOpen
  const wantImage = raw.kind === 'image'
  const wantDanmaku = raw.kind === 'danmaku'
  const wantVideo = raw.kind === 'video'
  const wantAudio = raw.kind === 'audio'
  const wantSubtitle = raw.kind === 'subtitle'
  const defaultTitle = wantImage
    ? '选择图片'
    : wantDanmaku
      ? '选择弹幕 JSON'
      : wantVideo
        ? '打开视频'
        : wantAudio
          ? '选择音频'
          : wantSubtitle
            ? '打开字幕'
            : '选择媒体文件'
  const filters = wantImage
    ? IMAGE_FILTERS
    : wantDanmaku
      ? DANMAKU_FILTERS
      : wantVideo
        ? VIDEO_ONLY_FILTERS
        : wantAudio
          ? AUDIO_ONLY_FILTERS
          : wantSubtitle
            ? SUBTITLE_ONLY_FILTERS
            : PICK_MEDIA_FILTERS
  const defaultPath =
    optionalText(raw.defaultPath) ?? (wantDanmaku ? defaultDanmakuDir() : undefined)

  try {
    const result = await show({
      title: optionalText(raw.title) || defaultTitle,
      defaultPath,
      properties: ['openFile'],
      filters
    })

    if (result.canceled || !result.filePaths || !result.filePaths[0]) {
      return { ok: true, canceled: true }
    }

    const file = result.filePaths[0]
    const ext = path.extname(file).replace(/^\./, '').toLowerCase()
    const kind = classifyMediaFile(file)
    const isDanmakuJson = DANMAKU_EXTENSIONS.includes(ext)
    const mismatchMsg =
      wantVideo && kind !== 'video'
        ? '所选文件不是受支持的视频格式（文件名：' + path.basename(file) + '）。'
        : wantAudio && kind !== 'audio'
          ? '所选文件不是受支持的音频格式（文件名：' + path.basename(file) + '）。'
          : wantSubtitle && !PICK_SUBTITLE_EXTENSIONS.includes(ext)
            ? '所选文件不是受支持的字幕格式（支持 .srt / .ass / .ssa）：' + path.basename(file)
            : wantDanmaku && !isDanmakuJson
              ? '所选文件不是弹幕 JSON（支持 .json / .jsonl）：' + path.basename(file)
              : null
    if (mismatchMsg) {
      return { ok: false, code: 'kind-mismatch', error: mismatchMsg }
    }
    const picked: PickMediaResult = { ok: true, path: file, name: path.basename(file) }
    if (wantDanmaku) picked.kind = 'danmaku'
    else if (kind) picked.kind = kind
    return picked
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, code: 'dialog-failed', error: '文件选择失败：' + message }
  }
}

/** 另存为过滤器校验：只接受非空 name + 非空 extensions 数组，扩展名去前导点并规范化。 */
function normalizeSaveFilters(
  raw: unknown
): { ok: true; filters: Electron.FileFilter[] } | { ok: false; error: string } {
  if (raw == null) return { ok: true, filters: [] }
  if (!Array.isArray(raw)) return { ok: false, error: 'filters 必须是数组' }
  if (raw.length > 16) return { ok: false, error: 'filters 数量过多' }
  const filters: Electron.FileFilter[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'filters 项必须是对象' }
    }
    const candidate = item as Partial<PickSaveFileFilter>
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    if (!name || name.length > 64) {
      return { ok: false, error: 'filters.name 必须是非空字符串' }
    }
    if (!Array.isArray(candidate.extensions) || candidate.extensions.length === 0) {
      return { ok: false, error: 'filters.extensions 必须是非空数组' }
    }
    if (candidate.extensions.length > 32) {
      return { ok: false, error: 'filters.extensions 数量过多' }
    }
    const extensions: string[] = []
    for (const ext of candidate.extensions) {
      if (typeof ext !== 'string') {
        return { ok: false, error: 'filters.extensions 项必须是字符串' }
      }
      const normalized = ext.trim().replace(/^\.+/, '').toLowerCase()
      if (!normalized || !/^[a-z0-9*_-]+$/.test(normalized)) {
        return { ok: false, error: 'filters.extensions 含非法扩展名' }
      }
      if (!extensions.includes(normalized)) extensions.push(normalized)
    }
    if (extensions.length === 0) {
      return { ok: false, error: 'filters.extensions 必须是非空数组' }
    }
    filters.push({ name, extensions })
  }
  return { ok: true, filters }
}

/**
 * 弹出系统另存为对话框并返回目标路径。
 *
 * 只显示对话框，不创建目录、不写文件、不修改任何状态；取消返回 `{ ok: true, canceled: true }`。
 * 过滤器与默认路径先做校验，非法输入直接失败，不弹窗。
 */
export async function pickSaveFile(
  options: PickSaveFileOptions = {},
  deps: MediaDialogDeps = {}
): Promise<PickSaveFileResult> {
  const raw = options && typeof options === 'object' ? options : {}
  const show = deps.showSave ?? defaultShowSave

  if (raw.defaultPath !== undefined && raw.defaultPath !== null && typeof raw.defaultPath !== 'string') {
    return { ok: false, canceled: false, error: '默认路径必须是字符串' }
  }
  const defaultPathRaw = optionalText(raw.defaultPath)
  if (defaultPathRaw !== undefined && !path.isAbsolute(defaultPathRaw)) {
    return { ok: false, canceled: false, error: '默认路径必须使用绝对路径' }
  }
  const checkedFilters = normalizeSaveFilters(raw.filters)
  if (!checkedFilters.ok) {
    return { ok: false, canceled: false, error: checkedFilters.error }
  }

  try {
    const dialogOptions: Electron.SaveDialogOptions = {
      title: optionalText(raw.title) || '另存为'
    }
    if (defaultPathRaw !== undefined) dialogOptions.defaultPath = defaultPathRaw
    if (checkedFilters.filters.length > 0) dialogOptions.filters = checkedFilters.filters
    const result = await show(dialogOptions)
    if (result.canceled || !result.filePath) {
      return { ok: true, canceled: true }
    }
    if (!path.isAbsolute(result.filePath)) {
      return { ok: false, canceled: false, error: '另存为对话框返回了非绝对路径' }
    }
    return { ok: true, canceled: false, path: result.filePath }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, canceled: false, error: '另存为对话框失败：' + message }
  }
}