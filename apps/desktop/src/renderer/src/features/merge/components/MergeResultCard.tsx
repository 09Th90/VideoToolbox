// @version 4.22.5

/**
 * 合并结果卡：状态横幅 + 每对产物表 + 警告列表。
 *
 * partial 状态横幅「部分成功」，不得显示为完成（契约裁剪 / ADR D13）；
 * warnings 原样展示（含 SRT -shortest 截短警告）。
 */
import { Btn } from '../../../ui/primitives'
import { fmtBytes, fmtDuration } from '../../../lib/format'
import type { MergeWorkspace } from '../hooks/useMergeWorkspace'

const MODE_TEXT: Record<string, string> = {
  copy: '直封',
  reencode: '重编码',
  mkv: 'MKV 封装',
  burn: '烧录字幕',
  none: '无字幕'
}

export function MergeResultCard({
  workspace,
  onCopyPath
}: {
  workspace: MergeWorkspace
  onCopyPath: (text: string) => void
}) {
  const { runState, result, errorMessage } = workspace
  if (runState === 'idle' || runState === 'running' || !result) return null

  const partial = runState === 'partial'

  return (
    <div className="card">
      <div className="hrow">
        <strong>合成结果</strong>
        <span className={`mg-badge ${partial ? 'is-partial' : 'is-ok'}`}>
          {partial ? '部分成功' : '完成'}
        </span>
        <span className="field-note">
          成功 {result.okCount} / 失败 {result.failCount}
        </span>
        <span className="grow" />
        <span className="field-note mg-outdir" title={result.outDir}>
          {result.outDir}
        </span>
        <Btn small onClick={() => onCopyPath(result.outDir)}>
          复制路径
        </Btn>
      </div>

      {partial && errorMessage ? (
        <div className="mg-partial-banner" role="alert">
          部分成功：{errorMessage}（已产出的文件保留，不会视为完成）
        </div>
      ) : null}

      <div className="table-wrap mg-result-table">
        <table className="grid">
          <thead>
            <tr>
              <th>视频</th>
              <th>音频</th>
              <th>字幕</th>
              <th>输出</th>
              <th>状态</th>
              <th>模式</th>
              <th>时长</th>
              <th>大小</th>
              <th>错误</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((item, index) => (
              <tr key={index} className={item.ok ? '' : 'mg-row-failed'}>
                <td title={item.video}>{fileName(item.video)}</td>
                <td title={item.audio}>{fileName(item.audio)}</td>
                <td title={item.subtitle || ''}>
                  {item.subtitle ? `${item.subtitleType === 'ass' ? 'ASS' : 'SRT'}` : <span className="dim">—</span>}
                </td>
                <td title={item.output || ''}>
                  {item.output ? fileName(item.output) : <span className="dim">—</span>}
                </td>
                <td className={item.ok ? 'mg-ok' : 'mg-err'}>{item.ok ? '成功' : '失败'}</td>
                <td>{MODE_TEXT[item.mode] || item.mode}</td>
                <td>{item.durationSec != null ? fmtDuration(item.durationSec) : '—'}</td>
                <td>{item.size != null ? fmtBytes(item.size) : '—'}</td>
                <td title={item.error || ''} className="mg-err-cell">
                  {item.error || <span className="dim">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {result.warnings.length > 0 ? (
        <div className="mg-warnings">
          <div className="field-note">警告（原样回传）</div>
          <ul>
            {result.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function fileName(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return cut >= 0 ? path.slice(cut + 1) : path
}
