// @version 4.22.5

import type { LibraryEntry } from '../types'
import { formatDuration, formatSize } from '../format'

/** 缩略图缺失 / 失败时的纯色兜底块（对齐基线纯色缩略图，不放播放图标）。 */
const FALLBACK_COLORS: readonly string[] = ['#397da4', '#69994d', '#5a6470']

export function LibraryCard({
  item,
  index,
  onActivate,
  onReveal
}: {
  item: LibraryEntry
  index: number
  onActivate: (item: LibraryEntry) => void
  onReveal: (item: LibraryEntry) => void
}) {
  const showImage = item.thumbState === 'loaded' && item.thumbUrl
  const fallback = FALLBACK_COLORS[index % FALLBACK_COLORS.length]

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
      <div className="lb-thumb" style={{ background: showImage ? undefined : fallback }}>
        {showImage ? (
          <img className="lb-thumb-img" src={item.thumbUrl ?? ''} alt={item.name} draggable={false} />
        ) : null}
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
