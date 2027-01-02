/**
 * 选区与锚点纯模型：变换后按 indexMap 重映射、越界裁剪、点击互斥下的选择规则。
 * 纯 TS，不依赖 DOM / Node，可直接被 tsx-test 单测。
 */
import type { EditorCue } from './types'

export interface SelectionState {
  selection: number[]
  anchor: number | null
}

export interface TransformSelectionSource {
  indexMap?: readonly number[]
  cues?: readonly EditorCue[]
}

function isValidIndex(value: unknown, count: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < count
}

/** 只保留仍在 [0, cueCount) 内的整数下标（越界丢弃而不平移到其它 cue），去重升序。 */
export function clampSelection(
  selection: readonly number[],
  anchor: number | null,
  cueCount: number
): SelectionState {
  const count = Number.isFinite(cueCount) ? Math.max(0, Math.floor(cueCount)) : 0
  const seen = new Set<number>()
  const next: number[] = []
  for (const item of selection) {
    if (!isValidIndex(item, count) || seen.has(item)) continue
    seen.add(item)
    next.push(item)
  }
  next.sort((a, b) => a - b)
  let nextAnchor: number | null = null
  if (isValidIndex(anchor, count)) {
    nextAnchor = anchor
    if (next.length === 0) next.push(nextAnchor)
  } else if (next.length > 0) {
    nextAnchor = next[next.length - 1]
  }
  return { selection: next, anchor: nextAnchor }
}

/**
 * 变换回包后重映射选区：
 * - 有 indexMap（长度 = 旧 cues 长度，删除项 -1）时按身份精确映射，滤 -1、越界与重复，升序；
 * - 无 indexMap 时仅做安全越界保留；若发生裁剪且原为多选，保守只保留首个存活项，绝不盲目把旧下标当同一 cue 删改。
 */
export function mapSelectionAfterTransform(
  prevSelection: readonly number[],
  prevAnchor: number | null,
  result: TransformSelectionSource
): SelectionState {
  const map = result.indexMap
  const newLen = result.cues ? result.cues.length : undefined
  if (map && Array.isArray(map)) {
    const mapped: number[] = []
    const seen = new Set<number>()
    const inRange = (idx: unknown): idx is number =>
      typeof idx === 'number' &&
      Number.isInteger(idx) &&
      idx >= 0 &&
      (newLen === undefined || idx < newLen)
    for (const oldIdx of prevSelection) {
      if (!Number.isInteger(oldIdx) || oldIdx < 0 || oldIdx >= map.length) continue
      const nextIdx = map[oldIdx]
      if (!inRange(nextIdx) || seen.has(nextIdx)) continue
      seen.add(nextIdx)
      mapped.push(nextIdx)
    }
    mapped.sort((a, b) => a - b)
    let nextAnchor: number | null = null
    if (
      prevAnchor !== null &&
      Number.isInteger(prevAnchor) &&
      prevAnchor >= 0 &&
      prevAnchor < map.length &&
      inRange(map[prevAnchor])
    ) {
      nextAnchor = map[prevAnchor]
    } else if (mapped.length > 0) {
      nextAnchor = mapped[mapped.length - 1]
    }
    return { selection: mapped, anchor: nextAnchor }
  }
  const fallbackLen = newLen ?? 0
  const kept: number[] = []
  for (const item of prevSelection) {
    if (isValidIndex(item, fallbackLen) && !kept.includes(item)) kept.push(item)
  }
  if (prevSelection.length > 1 && kept.length !== prevSelection.length) {
    const one = kept.slice(0, 1)
    return { selection: one, anchor: one.length > 0 ? one[0] : null }
  }
  return clampSelection(kept, prevAnchor, fallbackLen)
}

/** 统一行/画面点选规则：Ctrl/Shift 多选切换；普通点击已在多选中的项保持多选并只更新 anchor。 */
export function resolveCueClickSelection(
  prevSelection: readonly number[],
  prevAnchor: number | null,
  index: number,
  cueCount: number,
  additive: boolean
): SelectionState {
  if (!isValidIndex(index, cueCount)) return clampSelection(prevSelection, prevAnchor, cueCount)
  if (!additive) {
    if (prevSelection.length > 1 && prevSelection.includes(index)) {
      return { selection: prevSelection.slice(), anchor: index }
    }
    return { selection: [index], anchor: index }
  }
  const next = prevSelection.includes(index)
    ? prevSelection.filter((item) => item !== index)
    : [...prevSelection, index]
  return {
    selection: next.sort((a, b) => a - b),
    anchor: next.includes(prevAnchor as number) && prevAnchor !== index ? prevAnchor : index
  }
}
