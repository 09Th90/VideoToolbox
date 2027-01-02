/**
 * 状态栏（行为清单 §10 文案）：视频 / 字幕 / 条数 / 重叠 / 过短 / 源编码 /
 * 换行 / 缩放 / 未保存标记 / 弹幕顺延徽标 / 日志开关，右侧时间码。
 */
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { describePlayerStatus } from '../hooks/useEditorWorkspace'
import { baseName, countReadabilityShort, msToShortClock } from '../model'

interface StatusBarProps {
  workspace: EditorWorkspace
  logsOpen?: boolean
  onToggleLogs?: () => void
  /** 抽屉关闭期间新增的错误日志条数（红点计数）。 */
  unreadErrors?: number
}

export function StatusBar({ workspace, logsOpen = false, onToggleLogs, unreadErrors = 0 }: StatusBarProps) {
  const meta = workspace.meta
  const segments: string[] = []
  segments.push('视频：' + (workspace.videoPath ? baseName(workspace.videoPath) : '未打开'))
  segments.push('字幕：' + (meta?.path ? baseName(meta.path) : workspace.dirty ? '未保存' : '未打开'))
  if (workspace.tracks.length > 1) segments.push(`${workspace.tracks.length} 轨`)
  segments.push(`${workspace.stats.nCues} 条 / ${workspace.stats.totalChars} 字`)
  if (workspace.stats.overlaps > 0) segments.push(`重叠 ${workspace.stats.overlaps}`)
  if (workspace.stats.tooShort > 0) segments.push(`过短 ${workspace.stats.tooShort}`)
  if (workspace.danmakuDelayedInfo && workspace.danmakuDelayedInfo.count > 0) {
    segments.push(`弹幕顺延 ${workspace.danmakuDelayedInfo.count}`)
  }
  if (meta) segments.push(`源编码 ${meta.encoding}/${meta.newline === '\r\n' ? 'CRLF' : 'LF'}`)
  segments.push(`缩放 ${Math.round(workspace.pxPerSec)}px/s`)
  segments.push(`播放器 ${describePlayerStatus(workspace.playerStatus)}`)
  if (workspace.videoPath) {
    segments.push(`×${workspace.speed}`)
    segments.push(workspace.fps ? `${workspace.fps.toFixed(1)}fps` : 'fps --')
    if (workspace.aspect && workspace.aspect > 0) segments.push(`比例 ${workspace.aspect.toFixed(2)}`)
  }
  if (
    (workspace.playerStatus === 'failed' || workspace.playerStatus === 'unavailable') &&
    workspace.playerError
  ) {
    segments.push('⚠ ' + workspace.playerError.slice(0, 40))
  }
  if (workspace.dirty || workspace.styleDirty) segments.push('● 未保存')
  if (!workspace.editorReady) segments.push('○ 等待宿主 edit 服务')

  const readabilityShort = countReadabilityShort(workspace.cues)
  const segTitle =
    readabilityShort > 0 ? `< 1s 可读性偏短 ${readabilityShort} 条（仅提示，不影响保存）` : undefined

  return (
    <div className="ed-status" id="editStatusBar">
      <span className="ed-status-seg" title={segTitle}>
        {segments.join('　|　')}
      </span>
      <span className="ed-status-right">
        {typeof onToggleLogs === 'function' ? (
          <button
            type="button"
            className={`ed-log-toggle${logsOpen ? ' on' : ''}`}
            title="编辑日志"
            onClick={onToggleLogs}
          >
            日志
            {unreadErrors > 0 ? <span className="ed-log-unread">{unreadErrors}</span> : null}
          </button>
        ) : null}
        <span className="ed-timecode mono">
          {msToShortClock(workspace.positionMs)} / {msToShortClock(workspace.durationMs)}
        </span>
      </span>
    </div>
  )
}
