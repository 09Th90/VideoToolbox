// @version 4.22.5

/**
 * 页内轻提示：壳层没有全局 toast 口子，积木自带一条可自动消失的提示条。
 */
import type { PipelineNotice } from '../types'

export function PageNotice({ notice }: { notice: PipelineNotice | null }) {
  if (!notice) return null
  return (
    <div className={`pp-notice pp-notice-${notice.kind}`} role="status">
      <strong className="pp-notice-title">{notice.title}</strong>
      {notice.message ? <span className="pp-notice-text">{notice.message}</span> : null}
    </div>
  )
}
