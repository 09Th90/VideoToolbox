// @version 4.24.0

/**
 * 编辑工作区 · 撤销/重做快照栈子域。
 * 本地 depth 100 快照栈，不走 Python 服务；与 cuesRef/applyCues/setDirty 解耦注入。
 */
import { useCallback, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { copyCues } from '../model'
import type { EditLogScope, EditorCue, EditorUndoEntry } from '../types'

const UNDO_DEPTH = 100

export interface UseEditorHistoryOptions {
  cuesRef: { current: EditorCue[] }
  applyCues: (next: EditorCue[]) => void
  setDirty: Dispatch<SetStateAction<boolean>>
  pushLog: (scope: EditLogScope, text: string, level?: 'dim' | 'info' | 'ok' | 'warn' | 'err') => void
}

export function useEditorHistory(options: UseEditorHistoryOptions) {
  const { cuesRef, applyCues, setDirty, pushLog } = options
  const undoStackRef = useRef<EditorUndoEntry[]>([])
  const redoStackRef = useRef<EditorUndoEntry[]>([])
  const [undoTop, setUndoTop] = useState<EditorUndoEntry | null>(null)
  const [redoTop, setRedoTop] = useState<EditorUndoEntry | null>(null)

  const syncUndoTops = useCallback(() => {
    setUndoTop(undoStackRef.current[undoStackRef.current.length - 1] ?? null)
    setRedoTop(redoStackRef.current[redoStackRef.current.length - 1] ?? null)
  }, [])

  const pushUndo = useCallback(
    (label: string, base: EditorCue[]) => {
      undoStackRef.current.push({ label, cues: copyCues(base) })
      if (undoStackRef.current.length > UNDO_DEPTH) undoStackRef.current.shift()
      redoStackRef.current = []
      syncUndoTops()
    },
    [syncUndoTops]
  )

  const undo = useCallback(() => {
    const entry = undoStackRef.current.pop()
    if (!entry) {
      pushLog('edit', '没有可撤销的操作', 'warn')
      return
    }
    redoStackRef.current.push({ label: entry.label, cues: copyCues(cuesRef.current) })
    applyCues(copyCues(entry.cues))
    setDirty(true)
    syncUndoTops()
    pushLog('edit', `已撤销：${entry.label}`, 'dim')
  }, [applyCues, cuesRef, pushLog, setDirty, syncUndoTops])

  const redo = useCallback(() => {
    const entry = redoStackRef.current.pop()
    if (!entry) {
      pushLog('edit', '没有可重做的操作', 'warn')
      return
    }
    undoStackRef.current.push({ label: entry.label, cues: copyCues(cuesRef.current) })
    applyCues(copyCues(entry.cues))
    setDirty(true)
    syncUndoTops()
    pushLog('edit', `已重做：${entry.label}`, 'dim')
  }, [applyCues, cuesRef, pushLog, setDirty, syncUndoTops])

  return { undoTop, redoTop, pushUndo, undo, redo }
}