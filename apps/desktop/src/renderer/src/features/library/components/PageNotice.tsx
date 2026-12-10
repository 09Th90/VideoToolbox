// @version 4.22.5

import type { LibraryNotice } from '../types'

/** 页内轻提示：壳层没有全局 toast 口子，积木自带一个可自动消失的提示条。 */
export function PageNotice({ notice }: { notice: LibraryNotice | null }) {
  if (!notice) return null

  return (
    <div className={`lb-notice lb-notice-${notice.kind ?? 'info'}`} role="status">
      <strong className="lb-notice-title">{notice.title}</strong>
      {notice.message ? <span className="lb-notice-text">{notice.message}</span> : null}
    </div>
  )
}
