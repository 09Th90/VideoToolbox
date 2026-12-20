
/**
 * IPC 功能模块共用的主进程运行时助手：
 * 窗口定位、事件推送、日志 / 进度、文件元信息、系统对话框、Cue 轻量化。
 *
 * 这些能力原先堆在 src/main/ipc.ts 顶部；抽出来之后，
 * 各 feature 只关心自己的通道实现，不再各自重复实现一套。
 */
import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import { IPC_EVENTS, type IpcEventChannel, type IpcEventContract } from '../../shared/ipc-contract'
import type { PlayerEventChannel, PlayerStatePayload } from '../../shared/player-contract'
import { probeDuration } from '../services/ffmpeg'
import { sendToWindow } from '../services/window-send'
import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  CueDto,
  FileMeta
} from '../../shared/contracts/subtitle'

export const VIDEO_EXTS = [
  'mp4', 'mkv', 'mov', 'avi', 'flv', 'ts', 'webm', 'm4v', 'wmv',
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'
]

/** 翻译目标语言 → 输出文件后缀（与迁移前一致）。 */
export const TARGET_SUFFIX: Record<string, string> = {
  简体中文: 'zh-Hans',
  繁体中文: 'zh-Hant',
  英语: 'en',
  日语: 'ja',
  韩语: 'ko'
}

export function focusedWindow(): BrowserWindow | null {
  return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
}

/** 向当前聚焦窗口发送事件（无窗口时静默丢弃，与迁移前一致）。 */
export function emitToRenderer<C extends IpcEventChannel>(
  channel: C,
  payload: IpcEventContract[C]
): void {
  sendToWindow(focusedWindow(), channel, payload)
}

/**
 * player:state 独立平面（不进 IpcEventContract，同 win: 口径）：
 * 向**所有存活窗口**广播播放器状态增量。
 *
 * 早期实现只发聚焦窗口（`focusedWindow()`）；直播 overlay 悬浮窗存在时，
 * `getAllWindows()` 顺序不保证主窗在前，状态帧可能落进 overlay，主编缉页
 * 收不到 → playerStatus 永远 loading → 视频区保持 #000 不透明，表现为
 * 「有声音、时间轴在走，但画面全黑」。广播后由各窗口自行订阅，overlay 的
 * preload 不订阅该通道，事件直接丢弃，无副作用。
 *
 * 函数名保留（历史调用点不改），语义已是广播。
 */
export function emitToFocusedPlayer(channel: PlayerEventChannel, payload: PlayerStatePayload): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendToWindow(win, channel, payload)
  }
}

export function log(scope: LogScope, text: string, level: LogLevel = 'dim'): void {
  emitToRenderer(IPC_EVENTS.log, { scope, text, level })
}

export function progress(scope: LogScope, label: string, pct: number): void {
  emitToRenderer(IPC_EVENTS.progress, { scope, label, pct })
}

export async function fileMeta(file: string): Promise<FileMeta> {
  const stat = fs.statSync(file)
  const duration = await probeDuration(file)
  return { path: file, name: path.basename(file), size: stat.size, duration }
}

export async function showOpen(
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const win = focusedWindow()
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
}

export async function showSave(
  options: Electron.SaveDialogOptions
): Promise<Electron.SaveDialogReturnValue> {
  const win = focusedWindow()
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
}

export function toDto(cue: {
  no: number
  start: string
  end: string
  text: string
  translated?: string
}): CueDto {
  return { no: cue.no, start: cue.start, end: cue.end, text: cue.text, translated: cue.translated }
}
