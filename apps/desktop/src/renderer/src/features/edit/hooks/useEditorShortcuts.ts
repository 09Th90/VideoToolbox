// @version 4.22.5

/**
 * 编辑页快捷键全集（行为清单 §4，Qt page.py:574-608 对齐）。
 *
 * Space 播放/暂停；,/./←/→ 逐帧；Shift+←/→ ±100ms（seek 播放头）；
 * Alt+←/→ ±1000ms；↑/↓ 上/下一条（未选中时从最近条起步）；[ ] 取起点/终点；
 * Ctrl+K 切分；Ctrl+A 全选；Del 删除；Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 撤销重做；
 * Ctrl+S / Ctrl+Shift+S 保存/另存；Ctrl+O / Ctrl+Shift+O 打开视频/字幕；
 * Ctrl+=/Ctrl+- 缩放；Ctrl+0 整轨适配；Ctrl+Shift+F 适配选中区间。
 *
 * 焦点在输入框时全部让位（表格/文本编辑优先，Ctrl+A 交还全选文本）。
 */
import { useCallback, useMemo } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { EditorWorkspace } from './useEditorWorkspace'
import { nearestCueIndex } from '../model'

const ZOOM_MIN = 4
const ZOOM_MAX = 20000

export function useEditorShortcuts(
  workspace: EditorWorkspace
): (event: ReactKeyboardEvent<HTMLElement>) => void {
  const zoom = useCallback(
    (factor: number) => {
      const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, workspace.pxPerSec * factor))
      const spanMs = (workspace.viewportWidth / next) * 1000
      workspace.setView({ pxPerSec: next, offsetMs: Math.max(0, workspace.positionMs - spanMs / 2) })
    },
    [workspace]
  )

  const fitAll = useCallback(() => {
    if (workspace.durationMs <= 0 || workspace.viewportWidth <= 0) return
    const pps = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (workspace.viewportWidth / workspace.durationMs) * 1000))
    workspace.setView({ pxPerSec: pps, offsetMs: 0 })
  }, [workspace])

  const fitSelection = useCallback(() => {
    const cues = workspace.cues
    if (!workspace.selection.length || !workspace.viewportWidth) return
    const indices = [...workspace.selection].sort((a, b) => a - b)
    const first = cues[indices[0]]
    const last = cues[indices[indices.length - 1]]
    if (!first || !last) return
    const span = Math.max(1000, last.endMs - first.startMs)
    const pps = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (workspace.viewportWidth / span) * 1000))
    workspace.setView({ pxPerSec: pps, offsetMs: Math.max(0, first.startMs - span * 0.05) })
  }, [workspace])

  const gotoPrev = useCallback(() => {
    const cues = workspace.cues
    if (!cues.length) return
    const index = workspace.selection.length
      ? Math.max(0, workspace.selection[0] - 1)
      : nearestCueIndex(cues, workspace.positionMs)
    workspace.gotoCue(index)
  }, [workspace])

  const gotoNext = useCallback(() => {
    const cues = workspace.cues
    if (!cues.length) return
    const index = workspace.selection.length
      ? Math.min(cues.length - 1, workspace.selection[workspace.selection.length - 1] + 1)
      : nearestCueIndex(cues, workspace.positionMs)
    workspace.gotoCue(index)
  }, [workspace])

  return useMemo(
    () => (event: ReactKeyboardEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return // 输入框优先；Ctrl+A 等交还给文本选区
      }
      const key = event.key
      const ctrl = event.ctrlKey || event.metaKey

      const handled = (): void => {
        event.preventDefault()
        event.stopPropagation()
      }

      if (ctrl) {
        if (key === 'k' || key === 'K') { handled(); void workspace.splitAt(workspace.positionMs); return }
        if (key === 'a' || key === 'A') { handled(); workspace.selectAll(); return }
        if (key === 'z' || key === 'Z') {
          handled()
          if (event.shiftKey) workspace.redo()
          else workspace.undo()
          return
        }
        if (key === 'y' || key === 'Y') { handled(); workspace.redo(); return }
        if (key === 's' || key === 'S') {
          handled()
          if (event.shiftKey) workspace.openExport('save')
          else void workspace.save()
          return
        }
        if (key === 'o' || key === 'O') {
          handled()
          if (event.shiftKey) void workspace.openSubtitle()
          else void workspace.openVideo()
          return
        }
        if (key === '=' || key === '+') { handled(); zoom(1.25); return }
        if (key === '-' || key === '_') { handled(); zoom(0.8); return }
        if (key === '0') { handled(); fitAll(); return }
        if (key === 'f' || key === 'F') { handled(); if (event.shiftKey) fitSelection(); return }
        return
      }

      switch (key) {
        case ' ':
          handled()
          workspace.playPause()
          return
        case ',':
          handled()
          workspace.stepFrame(-1)
          return
        case '.':
          handled()
          workspace.stepFrame(1)
          return
        case 'ArrowLeft':
          handled()
          if (event.shiftKey) workspace.nudgePosition(-100)
          else if (event.altKey) workspace.nudgePosition(-1000)
          else workspace.stepFrame(-1)
          return
        case 'ArrowRight':
          handled()
          if (event.shiftKey) workspace.nudgePosition(100)
          else if (event.altKey) workspace.nudgePosition(1000)
          else workspace.stepFrame(1)
          return
        case 'ArrowUp':
          handled()
          gotoPrev()
          return
        case 'ArrowDown':
          handled()
          gotoNext()
          return
        case '[':
          handled()
          void workspace.takeBoundary('start')
          return
        case ']':
          handled()
          void workspace.takeBoundary('end')
          return
        case 'Delete':
        case 'Backspace':
          handled()
          void workspace.deleteSelected()
          return
        default:
          return
      }
    },
    [fitAll, fitSelection, gotoNext, gotoPrev, workspace, zoom]
  )
}
