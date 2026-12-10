// @version 4.22.5

/**
 * 媒体 / 编辑工具条（6 组按钮，行为清单 §1/§4/§5 文案照搬）。
 *
 * 播放组与倍速在 Phase 3 接播放器前如实提示；其余操作全部接工作区动作。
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

export function Toolbar({ workspace, drawerOpen, onToggleDrawer, onOpenCompose }: ToolbarProps) {
  const playPause = (): void => workspace.playPause()
  const step = (n: number): void => workspace.stepFrame(n)
  const playIcon = workspace.playing ? 'pause' : 'playSolid'
  const playTitle = workspace.playing ? '暂停（空格）' : '播放（空格）'

  const groups: Array<Array<{ icon: string; title: string; onClick?: () => void; on?: boolean }>> = [
    [
      { icon: 'video', title: '打开视频（Ctrl+O）', onClick: () => void workspace.openVideo() },
      { icon: 'font', title: '打开字幕（Ctrl+Shift+O）', onClick: () => void workspace.openSubtitle() },
      { icon: 'save', title: '保存（Ctrl+S）', onClick: () => void workspace.save() },
      { icon: 'saveAs', title: '另存为 / 导出（Ctrl+Shift+S）', onClick: () => workspace.openExport('save') },
      { icon: 'close', title: '关闭视频：卸下当前视频并复位波形（字幕不动）', onClick: workspace.closeVideo }
    ],
    [
      { icon: 'caretLeft', title: '上一帧（← 或 ,）', onClick: () => step(-1) },
      { icon: playIcon, title: playTitle, onClick: playPause, on: workspace.playing },
      { icon: 'caretRight', title: '下一帧（→ 或 .）', onClick: () => step(1) }
    ],
    [
      { icon: 'cut', title: '切分：在播放头处把选中条目切成两条（Ctrl+K，或在波形上双击）', onClick: () => void workspace.splitAt(workspace.positionMs) },
      { icon: 'merge', title: '合并：把选中的多条合并为一条', onClick: () => void workspace.mergeSelected() },
      { icon: 'trash', title: '删除选中条目（Del）', onClick: () => void workspace.deleteSelected() },
      { icon: 'plus', title: '插入：在播放头处插入一条 1.5s 空白字幕', onClick: () => void workspace.insertAtPlayhead() }
    ],
    [
      { icon: 'pageLeft', title: '取起点：把选中条目的起点设为播放头（[）', onClick: () => void workspace.takeBoundary('start') },
      { icon: 'pageRight', title: '取终点：把选中条目的终点设为播放头（]）', onClick: () => void workspace.takeBoundary('end') },
      { icon: 'arrowLeft', title: '前移 0.1s（批量平移选中条）', onClick: () => void workspace.shiftSelected(-100) },
      { icon: 'arrowRight', title: '后移 0.1s（批量平移选中条）', onClick: () => void workspace.shiftSelected(100) }
    ],
    [
      { icon: 'history', title: workspace.undoLabel ? `撤销：${workspace.undoLabel}` : '撤销（Ctrl+Z）', onClick: workspace.undo },
      { icon: 'redo', title: workspace.redoLabel ? `重做：${workspace.redoLabel}` : '重做（Ctrl+Y）', onClick: workspace.redo }
    ],
    [
      { icon: 'film', title: '内嵌字幕：把当前字幕作为独立轨道内嵌进视频（软封装不重编码）', onClick: onOpenCompose },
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
          {group.map((item) => (
            <button
              key={item.title}
              type="button"
              className={`m-btn${item.on ? ' on' : ''}`}
              title={item.title}
              aria-label={item.title}
              onClick={item.onClick}
            >
              <Icon name={item.icon} size={16} />
            </button>
          ))}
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
