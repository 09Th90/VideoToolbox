/**
 * 视频区点击/选择互斥纯状态机：DOM 覆盖层点击与 native player:pointer 二选一处理，
 * 单击 220ms 窗口内无第二次按下才触发 toggle，双击立即触发并取消待执行单击。
 */

export const VIDEO_CLICK_WINDOW_MS = 220

export function shouldHandleDomVideoPointer(coveredByPlayer: boolean): boolean {
  return !coveredByPlayer
}

export function shouldHandleNativePlayerPointer(coveredByPlayer: boolean): boolean {
  return coveredByPlayer
}

export interface VideoClickWindowState {
  pendingAt: number | null
}

export type VideoClickWindowInput =
  | { type: 'down'; now: number }
  | { type: 'tick'; now: number }
  | { type: 'reset' }

export type VideoClickWindowEffect = 'none' | 'schedule' | 'double' | 'toggle'

export function videoClickWindowStep(
  state: VideoClickWindowState,
  input: VideoClickWindowInput,
  windowMs: number = VIDEO_CLICK_WINDOW_MS
): { state: VideoClickWindowState; effect: VideoClickWindowEffect } {
  if (input.type === 'reset') {
    return { state: { pendingAt: null }, effect: 'none' }
  }
  if (input.type === 'tick') {
    if (state.pendingAt === null || input.now - state.pendingAt < windowMs) {
      return { state, effect: 'none' }
    }
    return { state: { pendingAt: null }, effect: 'toggle' }
  }
  if (state.pendingAt !== null && input.now - state.pendingAt <= windowMs) {
    return { state: { pendingAt: null }, effect: 'double' }
  }
  return { state: { pendingAt: input.now }, effect: 'schedule' }
}
