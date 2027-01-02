/**
 * 轻量可见反馈宿主：屏幕右上角最多叠 4 条 toast。
 * 队列状态由 useEditorWorkspace 持有（去重合并计数 / TTL 裁剪在 feedback-model）；
 * 本组件只负责定位、可访问角色（err=alert，其余 status）、手动关闭与按 expiresAt 自动过期。
 */
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { EditNotice } from '../feedback-model'

interface NoticeHostProps {
  notices: EditNotice[]
  onDismiss: (id: number) => void
}

export function NoticeHost({ notices, onDismiss }: NoticeHostProps) {
  useEffect(() => {
    if (notices.length === 0) return
    const now = Date.now()
    let nextExpiry = Number.POSITIVE_INFINITY
    for (const item of notices) {
      if (item.expiresAt <= now) {
        onDismiss(item.id)
        continue
      }
      if (item.expiresAt < nextExpiry) nextExpiry = item.expiresAt
    }
    if (!Number.isFinite(nextExpiry)) return
    const delay = Math.max(20, nextExpiry - now + 10)
    const timer = window.setTimeout(() => {
      const at = Date.now()
      for (const item of notices) {
        if (item.expiresAt <= at) onDismiss(item.id)
      }
    }, delay)
    return () => window.clearTimeout(timer)
  }, [notices, onDismiss])

  if (notices.length === 0) return null
  const host = document.body
  if (!host) return null
  return createPortal(
    <div className="ed-notice-host" aria-live="polite">
      {notices.map((item) => (
        <div
          key={item.id}
          className={`ed-notice is-${item.level}`}
          role={item.level === 'err' ? 'alert' : 'status'}
        >
          <span className="ed-notice-text">{item.text}</span>
          {item.count > 1 ? <span className="ed-notice-count">×{item.count}</span> : null}
          {item.level === 'err' || item.level === 'warn' ? (
            <button
              type="button"
              className="ed-notice-close"
              aria-label="关闭提示"
              onClick={() => onDismiss(item.id)}
            >
              ×
            </button>
          ) : null}
        </div>
      ))}
    </div>,
    host
  )
}
