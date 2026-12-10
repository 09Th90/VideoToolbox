// @version 4.22.5

/**
 * 画质单选列表（Qt QualityList 同款观感）。
 *
 * 空态占位「粘贴链接并点『检测画质』，这里会列出可用格式」；探测后每档一行，
 * 首档带「（最高，推荐）」标记；选中行即加入下载时使用的档位。
 */
import type { DownloadWorkspace } from '../hooks/useDownloadWorkspace'

export function QualityList({ workspace }: { workspace: DownloadWorkspace }) {
  const { qualities, selectedQuality, selectQuality, qualityPlaceholder, probing } = workspace

  if (qualities.length === 0) {
    return (
      <div className="dl-quality-list" role="listbox" aria-label="可用画质">
        <div className="dl-quality-empty" data-probing={probing ? 'true' : 'false'}>
          {probing ? '正在检测可用画质 …' : qualityPlaceholder}
        </div>
      </div>
    )
  }

  return (
    <div className="dl-quality-list" role="listbox" aria-label="可用画质">
      {qualities.map((option, index) => (
        <button
          type="button"
          role="option"
          aria-selected={index === selectedQuality}
          key={option.format.formatId + '-' + index}
          className={`dl-quality-item${index === selectedQuality ? ' selected' : ''}`}
          onClick={() => selectQuality(index)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
