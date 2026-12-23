/**
 * 关窗确认（全局）：编辑页有未保存改动时，beforeunload 会拦下窗口关闭。
 *
 * 确认框必须挂在壳层（App），不能留在编辑页内部：
 * 页面切走后 `.page:not(.active)` 是 `display:none`，弹在编辑页里的 Modal 会跟着
 * 隐藏；而 beforeunload 仍一直拦着关窗，用户看到的就是「点 × 没反应」。
 * 所以这里用一个模块级存储把请求交给壳层渲染，任意页面都能看到确认框。
 */

export interface CloseGuardRequest {
  /** 确认框正文（如「关闭窗口将丢弃未保存改动」）。 */
  label: string
  /** 用户点「放弃改动」后要执行的动作（置旁路并关窗）。 */
  confirm: () => void
}

let current: CloseGuardRequest | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function subscribeCloseGuard(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getCloseGuardSnapshot(): CloseGuardRequest | null {
  return current
}

/** 拦下关闭后请求壳层弹出确认框；重复触发（连点 ×）只保留最新一条。 */
export function requestCloseGuard(request: CloseGuardRequest): void {
  current = request
  emit()
}

/** 取消 / 点遮罩关闭确认框：留在当前页面，不改任何状态。 */
export function dismissCloseGuard(): void {
  if (current === null) return
  current = null
  emit()
}

/** 用户确认放弃改动：先收起确认框，再执行关闭动作。 */
export function confirmCloseGuard(): void {
  const pending = current
  if (pending === null) return
  current = null
  emit()
  pending.confirm()
}