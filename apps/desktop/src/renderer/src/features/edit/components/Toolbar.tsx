
/**
 * 媒体 / 编辑工具条（6 组按钮，行为清单 §1/§4/§5 文案照搬）。
 *
 * 播放组与倍速在 Phase 3 接播放器前如实提示；其余操作全部接工作区动作。
 *
 * 可用性（v1.15.11）：每个按钮按前置条件置灰，并把「为什么不能点」写进
 * title。此前一律可点，条件不满足时只往日志区写一行 warn——日志区常不在
 * 视野里，观感就是「点了没反应」。置灰比静默更有交代。
 */
import { Fragment } from 'react'
import { Icon } from '../../../ui/Icon'
import { Combo } from '../../../ui/primitives'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { PLAYER_SPEEDS } from '../hooks/useEditorWorkspace'

const SPEEDS = PLAYER_SPEEDS.map((speed) => ({
  value: String(speed),
  label: `${speed}×`
}))

interface ToolbarProps {
  workspace: EditorWorkspace
  drawerOpen: boolean
  onToggleDrawer: () => void
  onOpenCompose: () => void
}

interface BarItem {
  icon: string
  /** 悬停说明；不可用时自动追加原因。 */
  title: string
  onClick?: () => void
  on?: boolean
  disabled?: boolean
  /** 置灰理由（拼进 title）。 */
  reason?: string
}

export function Toolbar({ workspace, drawerOpen, onToggleDrawer, onOpenCompose }: ToolbarProps) {
  const playPause = (): void => workspace.playPause()
  const step = (n: number): void => workspace.stepFrame(n)
  const playIcon = workspace.playing ? 'pause' : 'playSolid'
  const playTitle = workspace.playing ? '暂停（空格）' : '播放（空格）'

  const hasVideo = Boolean(workspace.videoPath)
  const canPlay = hasVideo && workspace.playerStatus === 'ready'
  const playerReason = !hasVideo
    ? '先打开视频'
    : workspace.playerStatus === 'ready'
      ? ''
      : '播放器尚未就绪'
  const hasCues = workspace.cues.length > 0
  const hasSelection = workspace.selection.length > 0
  // 切分只需要「播放头落在某条里」；有没有选区都行（splitAt 会兜底取播放头所在条）。
  const playheadOnAnyCue = workspace.cues.some(
    (cue) => workspace.positionMs > cue.startMs && workspace.positionMs < cue.endMs
  )

  const groups: BarItem[][] = [
    [
      { icon: 'video', title: '打开视频（Ctrl+O）', onClick: () => void workspace.openVideo() },
      { icon: 'font', title: '打开字幕（Ctrl+Shift+O）', onClick: () => void workspace.openSubtitle() },
      {
        icon: 'send',
        title: '导入弹幕 JSON（YouTube live_chat / 标准化 jsonl；每条弹幕导入为一条字幕）',
        onClick: () => void workspace.importDanmaku()
      },
      {
        icon: 'plus',
        title: '新建字幕轨（独立空字幕轨道）',
        onClick: () => workspace.newSubtitle()
      },
      {
        icon: 'save',
        title: '保存（Ctrl+S）',
        onClick: () => void workspace.save(),
        disabled: !hasCues,
        reason: '当前没有字幕'
      },
      {
        icon: 'saveAs',
        title: '另存为（Ctrl+Shift+S）',
        onClick: () => workspace.openExport('save'),
        disabled: !hasCues,
        reason: '当前没有字幕'
      },
      {
        icon: 'close',
        title: '关闭视频：卸下当前视频并复位波形（字幕不动）',
        onClick: workspace.closeVideo,
        disabled: !hasVideo,
        reason: '当前没有视频'
      }
    ],
    [
      {
        icon: 'caretLeft',
        title: '上一帧（← 或 ,）',
        onClick: () => step(-1),
        // 播放器没就绪时 stepFrame 会退回本地帧步进（fps 未知按 30 兜底），
        // 所以这里只拦「没有视频」，不拦「未 ready」。
        disabled: !hasVideo,
        reason: '先打开视频'
      },
      { icon: playIcon, title: playTitle, onClick: playPause, on: workspace.playing, disabled: !canPlay, reason: playerReason },
      {
        icon: 'caretRight',
        title: '下一帧（→ 或 .）',
        onClick: () => step(1),
        disabled: !hasVideo,
        reason: '先打开视频'
      }
    ],
    [
      {
        icon: 'cut',
        title: '切分：在播放头处切成两条（Ctrl+K，或在波形上双击）',
        onClick: () => void workspace.splitAt(workspace.positionMs),
        disabled: !playheadOnAnyCue,
        reason: '播放头不在任何字幕内'
      },
      {
        icon: 'merge',
        title: '合并：把选中的多条合并为一条',
        onClick: () => void workspace.mergeSelected(),
        disabled: workspace.selection.length < 2,
        reason: '至少选中两条'
      },
      {
        icon: 'trash',
        title: '删除选中条目（Del）',
        onClick: () => void workspace.deleteSelected(),
        disabled: !hasSelection,
        reason: '先选中条目'
      },
      {
        icon: 'plus',
        // 空文档也要能插：引擎 insert 对空 cue 表返回 changed=true，
        // 否则「新建空字幕」之后第一条永远打不进去。
        title: '插入：在播放头处插入一条 1.5s 空白字幕',
        onClick: () => void workspace.insertAtPlayhead()
      }
    ],
    [
      {
        icon: 'pageLeft',
        title: '取起点：把选中条目的起点设为播放头（[）',
        onClick: () => void workspace.takeBoundary('start'),
        disabled: !hasSelection,
        reason: '先选中条目'
      },
      {
        icon: 'pageRight',
        title: '取终点：把选中条目的终点设为播放头（]）',
        onClick: () => void workspace.takeBoundary('end'),
        disabled: !hasSelection,
        reason: '先选中条目'
      },
      {
        icon: 'arrowLeft',
        title: '前移 0.1s（批量平移选中条）',
        onClick: () => void workspace.shiftSelected(-100),
        disabled: !hasSelection,
        reason: '先选中条目'
      },
      {
        icon: 'arrowRight',
        title: '后移 0.1s（批量平移选中条）',
        onClick: () => void workspace.shiftSelected(100),
        disabled: !hasSelection,
        reason: '先选中条目'
      }
    ],
    [
      {
        icon: 'history',
        title: workspace.undoLabel ? `撤销：${workspace.undoLabel}` : '撤销（Ctrl+Z）',
        onClick: workspace.undo,
        disabled: !workspace.canUndo,
        reason: '没有可撤销的操作'
      },
      {
        icon: 'redo',
        title: workspace.redoLabel ? `重做：${workspace.redoLabel}` : '重做（Ctrl+Y）',
        onClick: workspace.redo,
        disabled: !workspace.canRedo,
        reason: '没有可重做的操作'
      }
    ],
    [
      {
        icon: 'film',
        title: '内嵌字幕：把当前字幕作为独立轨道内嵌进视频（软封装不重编码）',
        onClick: onOpenCompose,
        disabled: !hasVideo || !hasCues,
        reason: !hasVideo ? '先打开视频' : '当前没有字幕'
      },
      {
        icon: 'list',
        title: '展开时间轴下方的全量列表（多选合并 / 批量删除 / 改时间）',
        onClick: onToggleDrawer,
        on: drawerOpen
      }
    ]
  ]

  return (
    <div className="media-bar" id="editMediaBar">
      {groups.map((group, groupIndex) => (
        <Fragment key={groupIndex}>
          {groupIndex > 0 ? <span className="m-divider" /> : null}
          {group.map((item) => {
            const title = item.disabled && item.reason ? `${item.title}（${item.reason}）` : item.title
            return (
              <button
                key={item.title}
                type="button"
                className={`m-btn${item.on ? ' on' : ''}`}
                title={title}
                aria-label={title}
                aria-disabled={item.disabled || undefined}
                disabled={item.disabled}
                onClick={item.onClick}
              >
                <Icon name={item.icon} size={16} />
              </button>
            )
          })}
          {groupIndex === 1 ? (
            <Combo
              value={String(workspace.speed)}
              options={SPEEDS}
              className="speed-combo"
              title={workspace.playerStatus === 'ready' ? '倍速' : '播放器尚未就绪，倍速暂不可用'}
              onChange={(value) => workspace.setSpeed(parseFloat(value))}
            />
          ) : null}
        </Fragment>
      ))}
    </div>
  )
}
