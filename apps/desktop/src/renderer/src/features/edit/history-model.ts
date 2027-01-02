/**
 * 按轨道隔离的撤销/重做纯历史模型：每个 trackId 独立 past/future 桶。
 * 切换轨道互不污染；删除轨道显式销毁桶；无激活轨（trackId=null）永不压栈或弹出。
 */
import type { EditorCue } from './types'

export const HISTORY_MAX_DEPTH = 100

export interface HistoryEntry {
  trackId: string
  label: string
  cues: EditorCue[]
}

interface HistoryBucket {
  past: HistoryEntry[]
  future: HistoryEntry[]
}

export interface HistoryModel {
  push(trackId: string | null, label: string, cues: readonly EditorCue[]): void
  undo(trackId: string | null, currentCues: readonly EditorCue[]): HistoryEntry | null
  redo(trackId: string | null, currentCues: readonly EditorCue[]): HistoryEntry | null
  peek(trackId: string | null): { undo: HistoryEntry | null; redo: HistoryEntry | null }
  forgetTrack(trackId: string): void
  clearAll(): void
  bucketSizes(trackId: string): { past: number; future: number }
}

function cloneCues(cues: readonly EditorCue[]): EditorCue[] {
  return cues.map((cue) => ({ ...cue }))
}

export function createHistoryModel(maxDepth: number = HISTORY_MAX_DEPTH): HistoryModel {
  const limit = Math.max(1, Math.floor(maxDepth))
  const buckets = new Map<string, HistoryBucket>()

  const bucketOf = (trackId: string, create: boolean): HistoryBucket | undefined => {
    let bucket = buckets.get(trackId)
    if (!bucket && create) {
      bucket = { past: [], future: [] }
      buckets.set(trackId, bucket)
    }
    return bucket
  }

  const pushCapped = (list: HistoryEntry[], entry: HistoryEntry): void => {
    list.push(entry)
    while (list.length > limit) list.shift()
  }

  return {
    push(trackId, label, cues) {
      if (!trackId) return
      const bucket = bucketOf(trackId, true) as HistoryBucket
      pushCapped(bucket.past, { trackId, label, cues: cloneCues(cues) })
      bucket.future.length = 0
    },

    undo(trackId, currentCues) {
      if (!trackId) return null
      const bucket = bucketOf(trackId, false)
      if (!bucket || bucket.past.length === 0) return null
      const entry = bucket.past.pop() as HistoryEntry
      pushCapped(bucket.future, { trackId, label: entry.label, cues: cloneCues(currentCues) })
      return entry
    },

    redo(trackId, currentCues) {
      if (!trackId) return null
      const bucket = bucketOf(trackId, false)
      if (!bucket || bucket.future.length === 0) return null
      const entry = bucket.future.pop() as HistoryEntry
      pushCapped(bucket.past, { trackId, label: entry.label, cues: cloneCues(currentCues) })
      return entry
    },

    peek(trackId) {
      if (!trackId) return { undo: null, redo: null }
      const bucket = bucketOf(trackId, false)
      if (!bucket) return { undo: null, redo: null }
      return {
        undo: bucket.past.length > 0 ? bucket.past[bucket.past.length - 1] : null,
        redo: bucket.future.length > 0 ? bucket.future[bucket.future.length - 1] : null
      }
    },

    forgetTrack(trackId) {
      buckets.delete(trackId)
    },

    clearAll() {
      buckets.clear()
    },

    bucketSizes(trackId) {
      const bucket = bucketOf(trackId, false)
      return { past: bucket ? bucket.past.length : 0, future: bucket ? bucket.future.length : 0 }
    }
  }
}
