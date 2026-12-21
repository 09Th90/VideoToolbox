
import type { SnapZone } from '../../../shared/contracts/app'

interface SnapLayoutsProps {
  onPick: (zone: SnapZone) => void
}

/** Win11 贴靠布局浮层的自绘版：三排缩略图，点选即落到对应工作区。 */
export function SnapLayouts({ onPick }: SnapLayoutsProps) {
  return (
    <div className="snap-flyout" role="dialog" aria-label="贴靠布局">
      <div className="snap-row">
        <button type="button" className="snap-cell two" onClick={() => onPick('left')}>
          <span />
          <span />
        </button>
        <button type="button" className="snap-cell two" onClick={() => onPick('right')}>
          <span />
          <span />
        </button>
      </div>
      <div className="snap-row">
        <button type="button" className="snap-cell wide" onClick={() => onPick('left-wide')}>
          <span />
          <span />
        </button>
        <button type="button" className="snap-cell narrow" onClick={() => onPick('right-wide')}>
          <span />
          <span />
        </button>
      </div>
      <div className="snap-row">
        <button type="button" className="snap-cell three" onClick={() => onPick('third-left')}>
          <span />
          <span />
          <span />
        </button>
        <button type="button" className="snap-cell three" onClick={() => onPick('third-center')}>
          <span />
          <span />
          <span />
        </button>
        <button type="button" className="snap-cell three" onClick={() => onPick('third-right')}>
          <span />
          <span />
          <span />
        </button>
      </div>
      <div className="snap-row">
        <button type="button" className="snap-cell quarter" aria-label="左上 1/4" onClick={() => onPick('quarter-tl')}>
          <span className="is-target" />
          <span />
          <span />
          <span />
        </button>
        <button type="button" className="snap-cell quarter" aria-label="右上 1/4" onClick={() => onPick('quarter-tr')}>
          <span />
          <span className="is-target" />
          <span />
          <span />
        </button>
        <button type="button" className="snap-cell quarter" aria-label="左下 1/4" onClick={() => onPick('quarter-bl')}>
          <span />
          <span />
          <span className="is-target" />
          <span />
        </button>
        <button type="button" className="snap-cell quarter" aria-label="右下 1/4" onClick={() => onPick('quarter-br')}>
          <span />
          <span />
          <span />
          <span className="is-target" />
        </button>
      </div>
    </div>
  )
}
