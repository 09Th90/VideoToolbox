/**
 * 目录偏好持久化（renderer 共享层）。
 *
 * 用途：把用户在面板里「浏览…」或手填过的目录固定下来，重开应用 / 面板重新挂载后
 * 仍能自动回填并沿用同一目录（视频处理页的 merge / split 目录位共用）。
 *
 * 沿用 edit 积木 compose 输出目录的 localStorage 口径；存空串 = 取消固定（删除键，
 * 回落默认目录）。localStorage 不可用时静默降级为不记忆，不阻断面板使用。
 */

const KEY_PREFIX = 'vt.dir.'

function storage(): Storage | null {
  try {
    const s = (globalThis as { localStorage?: Storage }).localStorage
    return s ?? null
  } catch {
    return null
  }
}

export function loadPersistedDir(key: string): string {
  const s = storage()
  if (!s) return ''
  try {
    return (s.getItem(KEY_PREFIX + key) ?? '').trim()
  } catch {
    return ''
  }
}

export function savePersistedDir(key: string, value: string): void {
  const s = storage()
  if (!s) return
  const next = value.trim()
  try {
    if (next) s.setItem(KEY_PREFIX + key, next)
    else s.removeItem(KEY_PREFIX + key)
  } catch {
    /* 配额或隐私模式：记忆失败不阻断面板 */
  }
}