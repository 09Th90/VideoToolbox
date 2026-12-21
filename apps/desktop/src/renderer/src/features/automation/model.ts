/** 自动化页共享的轻量类型、常量与纯函数。 */
import type { AutomationInputPayload } from '../../../../shared/contracts/app'

export type LogTone = 'dim' | 'info' | 'ok' | 'warn' | 'err'
export type SourceMode = 'browser' | 'vision'
export type CanvasMode = 'crop' | 'click'

export interface LogEntry {
  at: string
  tone: LogTone
  text: string
}

export interface MacroStep {
  id: string
  label: string
  payload: AutomationInputPayload
}

export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

export const DEFAULT_BROWSER_URL = 'https://member.bilibili.com/platform/upload/video/frame'
export const QUICK_KEYS = ['ctrl+a', 'enter', 'tab', 'backspace', 'escape'] as const

export function now(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

export function summarizeInput(input: AutomationInputPayload): string {
  if (input.kind === 'typeText') return `输入 "${(input.text ?? '').slice(0, 24)}"`
  if (input.kind === 'key') return `按键 [${input.keys ?? 'enter'}]`
  if (input.kind === 'wait') return `等待 ${input.waitMs ?? 300}ms`
  if (input.kind === 'wheel') return `滚轮 (${input.deltaX ?? 0}, ${input.deltaY ?? -120})`
  const name =
    input.kind === 'rightClick'
      ? '右键'
      : input.kind === 'dblclick'
        ? '双击'
        : input.kind === 'move'
          ? '移动'
          : '点击'
  return `${name} (${Math.round(input.x ?? 0)}, ${Math.round(input.y ?? 0)})`
}
