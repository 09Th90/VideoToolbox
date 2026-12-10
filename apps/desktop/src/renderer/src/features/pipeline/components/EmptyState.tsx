// @version 4.22.5

/**
 * 页面三态占位：首拉中 / 空队列 / daemon 不可用。
 * 失败态如实展示原因并提供重试按钮；空态引导添加链接或扫描目录。
 */
import { Btn, Icon } from './ui'

type EmptyVariant = 'loading' | 'empty' | 'failed'

interface EmptyStateProps {
  variant: EmptyVariant
  message?: string | null
  onRetry?: () => void
  busy?: boolean
}

const COPY: Record<Exclude<EmptyVariant, 'loading'>, { title: string; text: string }> = {
  empty: {
    title: '当前没有任务',
    text: '在上方粘贴链接、选择或拖入文件/文件夹即可创建任务。'
  },
  failed: {
    title: '流水线守护不可用',
    text: '未能连上本地流水线进程。请确认应用完整启动后重试；问题持续时查看日志与部署环境。'
  }
}

export function EmptyState({ variant, message, onRetry, busy }: EmptyStateProps) {
  if (variant === 'loading') {
    return (
      <div className="pp-empty">
        <Icon name="sync" size={40} className="pp-empty-spin" />
        <div className="pp-empty-title">正在连接流水线…</div>
        <div className="pp-empty-text">首次拉取全量任务状态，请稍候。</div>
      </div>
    )
  }

  if (variant === 'empty') {
    return (
      <div className="pp-empty-line">
        暂无任务：可粘贴链接、选择或拖入文件/文件夹
      </div>
    )
  }

  const copy = COPY[variant]
  return (
    <div className="pp-empty">
      <Icon name={variant === 'failed' ? 'warning' : 'list'} size={40} />
      <div className="pp-empty-title">{copy.title}</div>
      <div className="pp-empty-text">{message || copy.text}</div>
      {variant === 'failed' && onRetry ? (
        <Btn icon="sync" disabled={busy} onClick={onRetry}>
          重试连接
        </Btn>
      ) : null}
    </div>
  )
}
