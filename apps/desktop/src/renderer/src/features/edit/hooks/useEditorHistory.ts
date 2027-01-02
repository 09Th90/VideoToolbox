
/**
 * 编辑工作区 · 撤销/重做快照栈子域（按 trackId 分桶隔离）。
 * 本地 depth 100 快照栈，不走 Python 服务；切换轨道各自保留历史，删轨销毁对应桶。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { createHistoryModel } from '../history-model'
import type { HistoryEntry } from '../history-model'
import { copyCues } from '../model'
import type { EditLogScope, EditorCue, EditorUndoEntry } from '../types'

export interface UseEditorHistoryOptions {
  activeTrackId: string | null
  cuesRef: { current: EditorCue[] }
  applyCues: (next: EditorCue[]) => void
  setDirty: Dispatch<SetStateAction<boolean>>
  pushLog: (scope: EditLogScope, text: string, level?: 'dim' | 'info' | 'ok' | 'warn' | 'err') => void
}

export function useEditorHistory(options: UseEditorHistoryOptions) {
  const { activeTrackId, cuesRef, applyCues, setDirty, pushLog } = options
  const modelRef = useRef(createHistoryModel())
  const activeTrackIdRef = useRef<string | null>(activeTrackId)
  activeTrackIdRef.current = activeTrackId
  const [undoTop, setUndoTop] = useState<EditorUndoEntry | null>(null)
  const [redoTop, setRedoTop] = useState<EditorUndoEntry | null>(null)

  const toUiEntry = (entry: HistoryEntry | null): EditorUndoEntry | null =>
    entry ? { label: entry.label, cues: entry.cues } : null

  const syncUndoTops = useCallback(() => {
    const top = modelRef.current.peek(activeTrackIdRef.current)
    setUndoTop(toUiEntry(top.undo))
    setRedoTop(toUiEntry(top.redo))
  }, [])

  useEffect(() => {
    syncUndoTops()
  }, [activeTrackId, syncUndoTops])

  const pushUndo = useCallback(
    (label: string, base: EditorCue[]) => {
      const trackId = activeTrackIdRef.current
      if (!trackId) return
      modelRef.current.push(trackId, label, base)
      syncUndoTops()
    },
    [syncUndoTops]
  )

  const undo = useCallback(() => {
    const trackId = activeTrackIdRef.current
    if (!trackId) return
    const entry = modelRef.current.undo(trackId, cuesRef.current)
    if (!entry || entry.trackId !== activeTrackIdRef.current) {
      if (!entry) pushLog('edit', '没有可撤销的操作', 'warn')
      return
    }
    applyCues(copyCues(entry.cues))
    setDirty(true)
    syncUndoTops()
    pushLog('edit', `已撤销：${entry.label}`, 'dim')
  }, [applyCues, cuesRef, pushLog, setDirty, syncUndoTops])

  const redo = useCallback(() => {
    const trackId = activeTrackIdRef.current
    if (!trackId) return
    const entry = modelRef.current.redo(trackId, cuesRef.current)
    if (!entry || entry.trackId !== activeTrackIdRef.current) {
      if (!entry) pushLog('edit', '没有可重做的操作', 'warn')
      return
    }
    applyCues(copyCues(entry.cues))
    setDirty(true)
    syncUndoTops()
    pushLog('edit', `已重做：${entry.label}`, 'dim')
  }, [applyCues, cuesRef, pushLog, setDirty, syncUndoTops])

  const forgetTrack = useCallback(
    (trackId: string) => {
      modelRef.current.forgetTrack(trackId)
      if (activeTrackIdRef.current === trackId) syncUndoTops()
    },
    [syncUndoTops]
  )

  const clearHistory = useCallback(() => {
    modelRef.current.clearAll()
    syncUndoTops()
  }, [syncUndoTops])

  return { undoTop, redoTop, pushUndo, undo, redo, forgetTrack, clearHistory, refreshHistory: syncUndoTops }
}