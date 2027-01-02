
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
interface TargetLike {
  tagName?: string
  isContentEditable?: boolean
  getAttribute?: (name: string) => string | null
  closest?: (selector: string) => unknown
}

function toTargetLike(target: unknown): TargetLike | null {
  return target && typeof target === 'object' ? (target as TargetLike) : null
}

export function isEditableTarget(target: unknown): boolean {
  const t = toTargetLike(target)
  if (!t) return false
  const tag = (t.tagName ?? '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (t.isContentEditable) return true
  if (typeof t.getAttribute === 'function' && t.getAttribute('role') === 'textbox') return true
  if (typeof t.closest === 'function') {
    if (t.closest('[role="textbox"], [contenteditable="true"], input, textarea, select')) return true
  }
  return false
}

export function isButtonLikeTarget(target: unknown): boolean {
  const t = toTargetLike(target)
  if (!t) return false
  const tag = (t.tagName ?? '').toUpperCase()
  if (tag === 'BUTTON' || tag === 'A') return true
  const role = typeof t.getAttribute === 'function' ? t.getAttribute('role') : null
  return role !== null && ['button', 'combobox', 'listbox', 'menuitem', 'switch', 'slider'].includes(role)
}

const BUTTON_NATIVE_KEYS = new Set([
  ' ', 'Spacebar', 'Enter', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '[', ']', 'f', 'F'
])

export function shouldYieldShortcut(target: unknown, key: string, ctrl: boolean): boolean {
  if (isEditableTarget(target)) return !(ctrl && key.toLowerCase() === 's')
  if (isButtonLikeTarget(target) && !ctrl && BUTTON_NATIVE_KEYS.has(key)) return true
  return false
}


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

  return useMemo(
    () => (event: ReactKeyboardEvent<HTMLElement>) => {
      const nativeEvt = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number } | undefined
      if (nativeEvt && (nativeEvt.isComposing || nativeEvt.keyCode === 229)) return
      const target = event.target as HTMLElement | null
      const key = event.key
      const ctrl = event.ctrlKey || event.metaKey
      if (shouldYieldShortcut(target, key, ctrl)) return

      const handled = (): void => {
        event.preventDefault()
        event.stopPropagation()
      }

      if (ctrl) {
        if (event.altKey) return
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
        if ((key === 'f' || key === 'F') && event.shiftKey) { handled(); fitSelection(); return }
        return
      }

      if (event.altKey && key !== 'ArrowLeft' && key !== 'ArrowRight') return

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
          workspace.gotoPrevCue()
          return
        case 'ArrowDown':
          handled()
          workspace.gotoNextCue()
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
    [fitAll, fitSelection, workspace, zoom]
  )
}