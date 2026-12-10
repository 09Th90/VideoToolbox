// @version 4.22.5

import type { ButtonHTMLAttributes, ReactNode } from 'react'

/**
 * 积木私有 UI 原子：只服务视频库页面，复制自全局 primitives / Icon 的最小片段。
 * 这样整个 features/library 目录可以独立拔插，不依赖外部组件实现。
 */

const ICON_PATHS: Record<string, string> = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderAdd:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.5v5M9.5 13h5"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14-5.3L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5.3L20 16M20 20v-4h-4"/>',
  playCircle: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>',
  media: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9.5" cy="10.5" r="1.6"/><path d="M5 17l4.2-4.2 3.3 3.3 3-3L19 16.6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6v.1"/>',
  warning: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.1"/>'
}

export function Icon({
  name,
  size = 16,
  className
}: {
  name: string
  size?: number
  className?: string
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] || '' }}
    />
  )
}

interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: string
  primary?: boolean
  small?: boolean
}

export function Btn({ icon, primary, small, children, className = '', ...rest }: BtnProps) {
  const classes = [
    'lb-btn',
    primary ? 'lb-btn-primary' : '',
    small ? 'lb-btn-sm' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button type="button" className={classes} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  )
}

export function Card({
  title,
  caption,
  children
}: {
  title?: ReactNode
  caption?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="lb-panel">
      {title ? <div className="lb-panel-title">{title}</div> : null}
      {caption ? <div className="lb-panel-caption">{caption}</div> : null}
      {children}
    </div>
  )
}
