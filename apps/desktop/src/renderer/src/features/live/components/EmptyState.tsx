// @version 4.22.5

/**
 * 页面三态占位：首拉中 / 空字幕 / daemon 不可用。
 * 失败态如实展示原因并提供重试按钮；不渲染任何伪造条目。
 */
import { Btn } from '../../../ui/primitives'
import { Icon } from '../../../ui/Icon'

type EmptyVariant = 'loading' | 'empty' | 'failed'

interface EmptyStateProps {
  variant: EmptyVariant
  message?: string | null
  busy?: boolean
  onRetry?: () => void
}

const COPY: Record<Exclude<EmptyVariant, 'loading'>, { title: string; text: string }> = {
  empty: {
    title: '暂无字幕',
    text: '选择音源后点「开始」，识别结果会实时出现在这里；interim 为临时稿，终版会覆盖同序号条目。'
  },
  failed: {
    title: '实时字幕服务不可用',
    text: '未能连上本地实时字幕进程。请确认应用完整启动、本机实时引擎已安装后重试；问题持续时查看日志。'
  }
}

export function EmptyState({ variant, message, busy, onRetry }: EmptyStateProps) {
  if (variant === 'loading') {
    return (
      <div className="lv-empty">
        <Icon name="sync" size={40} className="lv-empty-spin" />
        <div className="lv-empty-title">正在连接实时字幕…</div>
        <div className="lv-empty-text">首次拉取状态快照，请稍候。</div>
      </div>
    )
  }

  const copy = COPY[variant]
  return (
    <div className="lv-empty">
      <Icon name={variant === 'failed' ? 'warning' : 'list'} size={40} />
      <div className="lv-empty-title">{copy.title}</div>
      <div className="lv-empty-text">{message || copy.text}</div>
      {variant === 'failed' && onRetry ? (
        <Btn icon="sync" disabled={busy} onClick={onRetry}>
          重试连接
        </Btn>
      ) : null}
    </div>
  )
}
