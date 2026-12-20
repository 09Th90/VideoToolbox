/**
 * 合并配对预览卡（merge:preview）：执行前展示每对音视频的时长 / 编码 / 码率摘要、
 * 配对方式、字幕与输出方式、告警与阻断原因；存在阻断项时不允许确认合并。
 */
import { fmtBytes, fmtDuration } from '../../../lib/format'
import type {
  MergePreviewItemDto,
  MergePreviewMediaDto
} from '../../../../../shared/contracts/media'
import type { MergeWorkspace } from '../hooks/useMergeWorkspace'

const MATCH_TEXT: Record<MergePreviewItemDto['matchType'], string> = {
  perfect: '同名 · 时长一致',
  duration: '按时长配对',
  name_only: '仅同名（强制）',
  manual: '手动配对'
}

const SUB_MODE_TEXT: Record<MergePreviewItemDto['subtitleMode'], string> = {
  none: '无字幕',
  soft: 'SRT 软字幕',
  burn: 'ASS 烧录',
  mkv: 'ASS 封装 MKV'
}

const OUT_MODE_TEXT: Record<MergePreviewItemDto['outputMode'], string> = {
  copy: '直封 copy',
  reencode: '重编码',
  burn: '烧录重编码',
  mkv: 'MKV 封装',
  none: '—'
}

const STATUS_TEXT: Record<MergePreviewItemDto['status'], string> = {
  ready: '就绪',
  warn: '告警',
  blocked: '阻断'
}

function fileName(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return cut >= 0 ? path.slice(cut + 1) : path
}

function mediaSummary(media: MergePreviewMediaDto): string {
  if (!media.exists) return '文件不存在'
  const parts: string[] = []
  if (!media.probeOk) {
    parts.push('探测失败')
  } else {
    parts.push(media.durationSec !== null ? fmtDuration(media.durationSec) : '时长未知')
    parts.push(media.codec || (media.hasStream ? '编码未知' : '无对应轨道'))
    if (media.bitrateKbps !== null) parts.push(`${media.bitrateKbps} kbps`)
    if (!media.hasStream) parts.push('缺少轨道')
  }
  if (media.sizeBytes !== null) parts.push(fmtBytes(media.sizeBytes))
  return parts.join(' · ')
}

export function MergePreviewCard({ workspace }: { workspace: MergeWorkspace }) {
  const { preview, previewError, busy } = workspace

  if (previewError && !preview) {
    return (
      <div className="card mg-preview-card">
        <div className="hrow">
          <strong>配对预览</strong>
          <span className="mg-badge is-blocked">预览失败</span>
        </div>
        <div className="mg-preview-error" role="alert">{previewError}</div>
      </div>
    )
  }
  if (!preview) return null

  const s = preview.summary
  const blocked = s.blocked > 0 || s.executable === 0

  return (
    <div className="card mg-preview-card">
      <div className="hrow">
        <strong>配对预览</strong>
        <span className={`mg-badge ${blocked ? 'is-blocked' : s.warn > 0 ? 'is-warn' : 'is-ok'}`}>
          {blocked ? '存在阻断项' : '可确认合并'}
        </span>
        <span className="field-note">
          共 {s.total} 对 · 可执行 {s.executable}（就绪 {s.ready} / 告警 {s.warn}）· 阻断 {s.blocked}
          {s.skipped > 0 ? ` · 跳过 ${s.skipped}` : ''}
        </span>
        <span className="grow" />
        <span className="field-note">预计总时长 {s.estimatedDurationSec > 0 ? fmtDuration(s.estimatedDurationSec) : '—'}</span>
      </div>
      <div className="field-note mg-preview-out" title={preview.outDir}>
        输出目录：{preview.outDir}
        {s.unpairedVideos > 0 || s.unpairedAudios > 0
          ? ` · 未配对：视频 ${s.unpairedVideos} 个 / 音频 ${s.unpairedAudios} 个`
          : ''}
      </div>

      {s.warnings.length > 0 ? (
        <ul className="mg-preview-global-warnings">
          {s.warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
      ) : null}

      <div className="table-wrap mg-preview-table">
        <table className="grid">
          <thead>
            <tr>
              <th>配对</th>
              <th>视频（时长 · 编码 · 码率 · 大小）</th>
              <th>音频（时长 · 编码 · 码率 · 大小）</th>
              <th>配对方式</th>
              <th>字幕方式</th>
              <th>输出方式</th>
              <th>状态</th>
              <th>告警 / 阻断原因</th>
            </tr>
          </thead>
          <tbody>
            {preview.items.map((item) => {
              const notes = [...item.blockedReasons, ...item.warnings]
              return (
                <tr key={item.index} className={`mg-preview-row is-${item.status}`}>
                  <td title={item.base}>
                    <span className="mg-preview-index">{item.index}</span>
                    {item.base}
                  </td>
                  <td title={item.video.path}>
                    <div>{fileName(item.video.path)}</div>
                    <div className="field-note">{mediaSummary(item.video)}</div>
                  </td>
                  <td title={item.audio.path}>
                    <div>
                      {fileName(item.audio.path)}
                      <span className="mg-audio-tag">{item.audioType}</span>
                    </div>
                    <div className="field-note">{mediaSummary(item.audio)}</div>
                    {item.durationDiffSec !== null ? (
                      <div className={`field-note${item.durationDiffSec > 1.0 ? ' mg-diff-warn' : ''}`}>
                        时长差 {item.durationDiffSec.toFixed(2)}s
                      </div>
                    ) : null}
                  </td>
                  <td>{MATCH_TEXT[item.matchType]}</td>
                  <td title={item.subtitle || ''}>
                    {SUB_MODE_TEXT[item.subtitleMode]}
                    {item.subtitle ? <div className="field-note">{fileName(item.subtitle)}</div> : null}
                  </td>
                  <td title={item.output || ''}>
                    {OUT_MODE_TEXT[item.outputMode]}
                    {item.output ? <div className="field-note">{fileName(item.output)}</div> : null}
                  </td>
                  <td>
                    <span className={`mg-badge is-${item.status === 'ready' ? 'ok' : item.status}`}>
                      {STATUS_TEXT[item.status]}
                    </span>
                  </td>
                  <td className="mg-preview-notes">
                    {notes.length === 0 ? (
                      <span className="dim">—</span>
                    ) : (
                      <ul>
                        {notes.map((note, idx) => (
                          <li key={idx} className={idx < item.blockedReasons.length ? 'is-blocked' : ''}>
                            {note}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {blocked ? (
        <div className="mg-preview-banner" role="alert">
          预览中有 {s.blocked} 对被阻断{s.executable === 0 ? '且没有可执行配对' : ''}：请修正输入或选项后再合并。
        </div>
      ) : (
        <div className="field-note mg-preview-hint">
          以上为只读探测结果。点击下方「确认合并（{s.executable} 对）」后才会真正开始合并；执行时会重新探测一次。
          {busy ? '（当前正在处理…）' : ''}
        </div>
      )}
    </div>
  )
}