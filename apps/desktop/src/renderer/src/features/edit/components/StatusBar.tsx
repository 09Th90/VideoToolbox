
/**
 * 状态栏（行为清单 §10 文案）：视频 / 字幕 / 条数 / 重叠 / 过短 / 编码 /
 * 换行 / 缩放 / 未保存标记，右侧时间码。
 */
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { describePlayerStatus } from '../hooks/useEditorWorkspace'
import { baseName, msToShortClock } from '../model'

export function StatusBar({ workspace }: { workspace: EditorWorkspace }) {
  const meta = workspace.meta
  const segments: string[] = []
  segments.push('视频：' + (workspace.videoPath ? baseName(workspace.videoPath) : '未打开'))
  segments.push('字幕：' + (meta?.path ? baseName(meta.path) : workspace.dirty ? '未保存' : '未打开'))
  if (workspace.tracks.length > 1) segments.push(`${workspace.tracks.length} 轨`)
  segments.push(`${workspace.stats.nCues} 条 / ${workspace.stats.totalChars} 字`)
  if (workspace.stats.overlaps > 0) segments.push(`重叠 ${workspace.stats.overlaps}`)
  if (workspace.stats.tooShort > 0) segments.push(`过短 ${workspace.stats.tooShort}`)
  if (meta) segments.push(`编码 ${meta.encoding}/${meta.newline === '\r\n' ? 'CRLF' : 'LF'}`)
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
  if (workspace.dirty) segments.push('● 未保存')
  if (!workspace.editorReady) segments.push('○ 等待宿主 edit 服务')

  return (
    <div className="ed-status" id="editStatusBar">
      <span className="ed-status-seg">{segments.join('　|　')}</span>
      <span className="ed-timecode mono">
        {msToShortClock(workspace.positionMs)} / {msToShortClock(workspace.durationMs)}
      </span>
    </div>
  )
}
