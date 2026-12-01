import type { LibraryEntry } from '../types'
import { formatDuration, formatSize } from '../format'
import { Icon } from './ui'

/** 缩略图缺失 / 失败时的占位渐变（保留原页面深色兜底）。 */
const FALLBACK_GRADIENT: readonly [string, string] = ['#2b3138', '#1d2126']

export function LibraryCard({
  item,
  onActivate,
  onReveal
}: {
  item: LibraryEntry
  onActivate: (item: LibraryEntry) => void
  onReveal: (item: LibraryEntry) => void
}) {
  const loading = item.thumbState === 'pending' || item.thumbState === 'loading'
  const showImage = item.thumbState === 'loaded' && item.thumbUrl

  return (
    <div
      className="lb-card"
      role="button"
      tabIndex={0}
      title={item.path}
      onClick={() => onActivate(item)}
      onContextMenu={(event) => {
        event.preventDefault()
        onReveal(item)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onActivate(item)
      }}
    >
      <div
        className="lb-thumb"
        style={{ background: `linear-gradient(135deg, ${FALLBACK_GRADIENT[0]}, ${FALLBACK_GRADIENT[1]})` }}
      >
        {showImage ? (
          <img className="lb-thumb-img" src={item.thumbUrl ?? ''} alt={item.name} draggable={false} />
        ) : (
          <>
            <Icon name="playCircle" size={38} />
            {loading ? <span className="lb-thumb-hint">生成缩略图中…</span> : null}
          </>
        )}
        <span className="lb-dur">{formatDuration(item.durationSec)}</span>
      </div>
      <div className="lb-name" title={item.path}>
        {item.name}
      </div>
      <div className="lb-meta">
        {formatSize(item.size)} · {formatDuration(item.durationSec)}
      </div>
    </div>
  )
}
