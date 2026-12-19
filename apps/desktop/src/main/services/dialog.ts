// @version 4.24.0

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
import type { MediaFileKind, PickMediaOptions, PickMediaResult } from '../../shared/types'
import { programRoot } from './portable-paths'

export const VIDEO_EXTENSIONS = [
  'mp4', 'mkv', 'mov', 'avi', 'flv', 'ts', 'webm', 'm4v', 'wmv'
]

export const AUDIO_EXTENSIONS = [
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'
]

export const SUBTITLE_EXTENSIONS = ['srt', 'ass', 'ssa', 'vtt']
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
}

function defaultShowOpen(
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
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
  const defaultTitle = wantImage ? '选择图片' : wantDanmaku ? '选择弹幕 JSON' : '选择媒体文件'
  const filters = wantImage ? IMAGE_FILTERS : wantDanmaku ? DANMAKU_FILTERS : PICK_MEDIA_FILTERS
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
    const kind = classifyMediaFile(file)
    const picked: PickMediaResult = { ok: true, path: file, name: path.basename(file) }
    if (kind) picked.kind = kind
    return picked
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, code: 'dialog-failed', error: '文件选择失败：' + message }
  }
}
