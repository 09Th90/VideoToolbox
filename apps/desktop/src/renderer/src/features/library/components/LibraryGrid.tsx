// @version 4.22.5

import type { LibraryEntry } from '../types'
import { LibraryCard } from './LibraryCard'

/** 视频卡片网格；条目来源由页面决定（真实扫描结果）。 */
export function LibraryGrid({
  items,
  onActivate,
  onReveal
}: {
  items: readonly LibraryEntry[]
  onActivate: (item: LibraryEntry) => void
  onReveal: (item: LibraryEntry) => void
}) {
  return (
    <div className="lb-grid" aria-label="视频库条目">
      {items.map((item, index) => (
        <LibraryCard
          key={item.path}
          item={item}
          index={index}
          onActivate={onActivate}
          onReveal={onReveal}
        />
      ))}
    </div>
  )
}
