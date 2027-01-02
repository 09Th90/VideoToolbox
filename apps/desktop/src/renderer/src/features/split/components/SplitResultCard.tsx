
/**
 * 切片结果卡：段表 + 失败段 + 警告。
 *
 * partial 横幅「部分成功」不得显示为完成；failed 逐条展示（index/start/end/error）；
 * warnings / 错误文案原样回传（引擎中文文案）。
 */
import { Btn } from '../../../ui/primitives'
import { fmtBytes, fmtDuration } from '../../../lib/format'
import type { SplitCompanionDto } from '../../../../../shared/contracts/media'
import type { SplitWorkspace } from '../hooks/useSplitWorkspace'

export function SplitResultCard({
  workspace,
  onCopyPath
}: {
  workspace: SplitWorkspace
  onCopyPath: (text: string) => void
}) {
  const { runState, result, errorMessage } = workspace
  if (runState === 'idle' || runState === 'running' || !result) return null

  const partial = runState === 'partial'
  const canceled = runState === 'canceled'
  const companions = result.companions ?? []
  const badgeClass = partial ? 'is-partial' : canceled ? 'is-canceled' : 'is-ok'
  const badgeText = partial
    ? '部分成功'
    : canceled
      ? result.segments > 0
        ? `已取消 · 保留 ${result.segments} 段`
        : '已取消'
      : '完成'

  return (
    <div className="card">
      <div className="hrow">
        <strong>切片结果</strong>
        <span className={`sp-badge ${badgeClass}`}>{badgeText}</span>
        <span className="field-note">
          {result.segments}/{result.plannedSegments} 段（已校验可播）
        </span>
        <span className="grow" />
        <span className="field-note sp-outdir" title={result.outDir}>
          {result.outDir}
        </span>
        <Btn small onClick={() => onCopyPath(result.outDir)}>
          复制路径
        </Btn>
      </div>

      {partial && errorMessage ? (
        <div className="sp-partial-banner" role="alert">
          部分成功：{errorMessage}（已产出的段保留，不会视为完成）
        </div>
      ) : null}

      {canceled ? (
        <div className="sp-partial-banner sp-canceled-banner" role="status">
          已取消：{result.segments > 0 ? `已保留 ${result.segments}/${result.plannedSegments} 段已完成切片` : '未产出已完成分段'}
          ；未完成的半成品已清理，后续段未执行。
        </div>
      ) : null}

      <div className="table-wrap sp-result-table">
        <table className="grid">
          <thead>
            <tr>
              <th>序号</th>
              <th>路径</th>
              <th>模式</th>
              <th>时长</th>
              <th>大小</th>
              <th>校验</th>
              <th>附带</th>
            </tr>
          </thead>
          <tbody>
            {result.outputs.length === 0 ? (
              <tr>
                <td colSpan={7} className="dim">无已产出段</td>
              </tr>
            ) : (
              result.outputs.map((output) => (
                <tr key={output.index}>
                  <td>{output.index}</td>
                  <td title={output.path}>{fileName(output.path)}</td>
                  <td>{output.mode === 'copy' ? '无损快切' : '重编码'}</td>
                  <td>{fmtDuration(output.seconds)}</td>
                  <td>{fmtBytes(output.size)}</td>
                  <td className="sp-ok">通过</td>
                  <td className="sp-comp-cell">{companionSummary(companions, output.index)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {companions.length > 0 ? (
        <div className="sp-companions">
          <div className="field-note">附带切分（{companions.length}）</div>
          <ul>
            {companions.map((item) => (
              <li key={`${item.index}-${item.path}`} title={item.path}>
                <span className="sp-comp-part">第 {item.index} 段</span>
                <span className="sp-comp-kind">{item.kind === 'subtitle' ? '字幕' : '弹幕'}</span>
                {fileName(item.path)}（保留 {item.kept} 条
                {item.dropped > 0 ? ` · 删去段外 ${item.dropped} 条` : ''}
                {item.clamped > 0 ? ` · 贴边裁剪 ${item.clamped} 条` : ''}）
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.failed.length > 0 ? (
        <div className="sp-failed">
          <div className="field-note sp-failed-title">失败段（{result.failed.length}）</div>
          <ul>
            {result.failed.map((failure) => (
              <li key={failure.index}>
                第 {failure.index} 段（{formatSeconds(failure.start)} – {formatSeconds(failure.end)}）：
                <span className="sp-err">{failure.error}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.warnings.length > 0 ? (
        <div className="sp-warnings">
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

function companionSummary(list: SplitCompanionDto[], index: number): string {
  const items = list.filter((item) => item.index === index)
  if (items.length === 0) return '—'
  const subtitles = items.filter((item) => item.kind === 'subtitle').length
  const danmaku = items.length - subtitles
  const parts: string[] = []
  if (subtitles > 0) parts.push(`字幕 ${subtitles}`)
  if (danmaku > 0) parts.push(`弹幕 ${danmaku}`)
  return parts.join(' · ')
}

function formatSeconds(seconds: number): string {
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}
