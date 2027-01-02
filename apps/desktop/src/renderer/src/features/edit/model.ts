
/**
 * 编辑积木的纯模型工具：时间换算、cue 查询、本地展示统计。
 *
 * 这里不重实现任何编辑原语（权威变换在 Python subtitle_editor_core）；
 * 只有「展示/查询」性质的纯函数，供时间轴 / 列表 / 状态栏与性能基准复用。
 */

import type { AssStyle, EditorCue, EditorStats } from './types'

/** 引擎 MIN_DURATION_MS（set-boundary / split 的最短条目约束）。 */
export const MIN_DURATION_MS = 40

/** 状态栏「过短」的展示阈值（仅提示口径；权威统计以服务返回为准）。 */
export const TOO_SHORT_MS = 1000

/** 改这些样式键时清自由位置（POS_KEYS 语义，D8）。 */
export const POS_KEYS = ['alignment', 'margin_v', 'margin_l', 'margin_r'] as const

/** 缺省样式 = 契约 ASS_DEFAULT_STYLE（subtitle_style.json 缺失时的服务缺省一致）。 */
export const DEFAULT_ASS_STYLE: AssStyle = {
  font: 'Microsoft YaHei',
  size: 46,
  color: '#FFFFFF',
  outline_color: '#000000',
  outline: 2,
  shadow: 0,
  bold: false,
  italic: false,
  underline: false,
  strikeout: false,
  alignment: 2,
  margin_v: 40,
  margin_l: 10,
  margin_r: 10,
  scale_x: 100,
  scale_y: 100,
  spacing: 0,
  border_style: 1,
  back_color: '#000000',
  pos_x: null,
  pos_y: null
}

/* ------------------------------------------------------------------ */
/* 预设套用                                                            */
/* ------------------------------------------------------------------ */

/**
 * 把像素类预设参数换算到当前字号。
 *
 * 同源 V2 的 outline / shadow / 底框内边距是按 `basisSize`（60px）实测的；
 * ASS 里这些值不随 Fontsize 缩放，所以套用时要按 `当前字号 / basisSize` 等比
 * 换算，否则 46px 字下 5px 描边会比 60px 下看起来更粗。
 * 老数据包/ASS 导入没有 basisSize，按绝对像素原样返回。
 */
export function scalePresetStyle(
  style: Partial<AssStyle>,
  basisSize: number | undefined,
  fontSize: number
): Partial<AssStyle> {
  if (!basisSize || !Number.isFinite(basisSize) || basisSize <= 0) return style
  if (!Number.isFinite(fontSize) || fontSize <= 0) return style
  const k = fontSize / basisSize
  if (Math.abs(k - 1) < 0.01) return style
  const scaled: Partial<AssStyle> = { ...style }
  for (const key of ['outline', 'shadow'] as const) {
    const value = scaled[key]
    if (typeof value === 'number') scaled[key] = Math.round(value * k * 2) / 2
  }
  return scaled
}

/* ------------------------------------------------------------------ */
/* 时间换算（display 口径；权威换算在引擎，非法输入返回 null 交调用方复原） */
/* ------------------------------------------------------------------ */

/** ms → HH:MM:SS,mmm（SRT 表格口径）。 */
export function msToClock(ms: number): string {
  const total = Math.max(0, Math.round(ms))
  const h = Math.floor(total / 3600000)
  const m = Math.floor((total % 3600000) / 60000)
  const s = Math.floor((total % 60000) / 1000)
  const rest = total % 1000
  return (
    String(h).padStart(2, '0') + ':' +
    String(m).padStart(2, '0') + ':' +
    String(s).padStart(2, '0') + ',' +
    String(rest).padStart(3, '0')
  )
}

/** ms → MM:SS.mmm（时间码/刻度口径）。 */
export function msToShortClock(ms: number): string {
  const total = Math.max(0, Math.round(ms))
  const m = Math.floor(total / 60000)
  const s = Math.floor((total % 60000) / 1000)
  const rest = total % 1000
  return (
    String(m).padStart(2, '0') + ':' +
    String(s).padStart(2, '0') + '.' +
    String(rest).padStart(3, '0')
  )
}

/**
 * 宽松 clock → ms：接受 HH:MM:SS[,.]mmm / MM:SS[,.]mmm / SS[,.]mmm。
 * 非法（负数、字段越界、非数字）返回 null —— 表格提交时静默复原该行。
 */
export function clockToMs(text: string): number | null {
  const normalized = text.trim().replace(',', '.')
  if (!/^\d{1,3}(:\d{1,2}){0,2}(\.\d{1,3})?$/.test(normalized)) return null
  const parts = normalized.split(':')
  if (parts.length > 3) return null
  let seconds = 0
  for (let i = 0; i < parts.length; i += 1) {
    const value = parts[i]
    const isLast = i === parts.length - 1
    const numeric = isLast ? parseFloat(value) : parseInt(value, 10)
    if (!Number.isFinite(numeric)) return null
    if (!isLast && (numeric < 0 || numeric > 59)) return null
    seconds = seconds * 60 + numeric
  }
  const ms = Math.round(seconds * 1000)
  if (!Number.isFinite(ms) || ms < 0) return null
  return ms
}

/** 表格时长列：MM:SS,mmm。 */
export function msToDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms))
  const m = Math.floor(total / 60000)
  const s = Math.floor((total % 60000) / 1000)
  const rest = total % 1000
  return (
    String(m).padStart(2, '0') + ':' +
    String(s).padStart(2, '0') + ',' +
    String(rest).padStart(3, '0')
  )
}

/* ------------------------------------------------------------------ */
/* 拖入路径分类（DOM drop 与 mpv 子窗原生拖放共用）                      */
/* ------------------------------------------------------------------ */

export type DroppedFileKind = 'video' | 'subtitle' | 'danmaku' | 'other'

const VIDEO_EXT_RE = /\.(mp4|mkv|mov|webm|avi|m4v|flv|ts|wmv)$/i
const SUBTITLE_EXT_RE = /\.(srt|ass|txt)$/i
const DANMAKU_EXT_RE = /\.(json|jsonl)$/i

/** 编辑页拖入文件按扩展名分类：视频 / 字幕 / 弹幕 JSON（.json .jsonl）/ 其它。 */
export function classifyDroppedPath(path: string): DroppedFileKind {
  const p = String(path || '').trim()
  if (VIDEO_EXT_RE.test(p)) return 'video'
  if (SUBTITLE_EXT_RE.test(p)) return 'subtitle'
  if (DANMAKU_EXT_RE.test(p)) return 'danmaku'
  return 'other'
}

/* ------------------------------------------------------------------ */
/* cue 模型                                                            */
/* ------------------------------------------------------------------ */

export function normalizeCue(raw: unknown, index: number): EditorCue {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const startMs = toInt(source.startMs)
  const endMs = toInt(source.endMs)
  return {
    startMs: startMs < 0 ? 0 : startMs,
    endMs: endMs < 0 ? 0 : endMs,
    text: typeof source.text === 'string' ? source.text.replace(/\r\n|\r/g, '\n') : '',
    speaker: typeof source.speaker === 'string' ? source.speaker : ''
  }
  function toInt(value: unknown): number {
    const numeric = typeof value === 'number' ? value : parseFloat(String(value))
    return Number.isFinite(numeric) ? Math.round(numeric) : 0
  }
  void index
}

export function normalizeCues(raw: unknown): EditorCue[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item, index) => normalizeCue(item, index))
}

export function copyCues(cues: EditorCue[]): EditorCue[] {
  return cues.map((cue) => ({ ...cue }))
}

export function cueDuration(cue: EditorCue): number {
  return Math.max(0, cue.endMs - cue.startMs)
}

export function cuesTotalChars(cues: EditorCue[]): number {
  let total = 0
  for (const cue of cues) total += cue.text.length
  return total
}

/** 播放头所在 cue 下标；无命中返回 -1（display 查询，非原语）。 */
export function indexAtMs(cues: EditorCue[], ms: number): number {
  for (let i = 0; i < cues.length; i += 1) {
    if (ms >= cues[i].startMs && ms <= cues[i].endMs) return i
  }
  return -1
}

/** 最近条下标（↑/↓ 未选中时从最近条起步）；空档返回 -1。 */
export function nearestCueIndex(cues: EditorCue[], ms: number): number {
  if (cues.length === 0) return -1
  let best = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i]
    const distance =
      ms < cue.startMs ? cue.startMs - ms : ms > cue.endMs ? ms - cue.endMs : 0
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }
  return best
}

function bisectLeft(arr: readonly number[], target: number): number {
  let low = 0
  let high = arr.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (arr[mid] < target) low = mid + 1
    else high = mid
  }
  return low
}

/** 参与任意时间重叠的 cue 条数（差分数组 O(n log n)，与引擎 count_overlapping_cues 逐点一致）。 */
export function countOverlaps(cues: readonly EditorCue[]): number {
  const pairs = cues
    .map((cue) => [cue.startMs, Math.max(cue.startMs, cue.endMs)] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const n = pairs.length
  if (n < 2) return 0
  const starts = pairs.map((p) => p[0])
  const diff = new Array<number>(n + 1).fill(0)
  const marks = new Array<boolean>(n).fill(false)
  for (let i = 0; i < n; i += 1) {
    const hi = bisectLeft(starts, pairs[i][1])
    if (hi > i + 1) {
      diff[i + 1] += 1
      diff[hi] -= 1
      marks[i] = true
    }
  }
  let covered = 0
  let count = 0
  for (let i = 0; i < n; i += 1) {
    covered += diff[i]
    if (covered > 0) marks[i] = true
    if (marks[i]) count += 1
  }
  return count
}

/** 过短条数：与引擎 stats.zero 同一口径（end - start < MIN_DURATION_MS(40ms)，不限文本）。 */
export function countTooShort(cues: readonly EditorCue[]): number {
  let count = 0
  for (const cue of cues) {
    if (cue.endMs - cue.startMs < MIN_DURATION_MS) count += 1
  }
  return count
}

/** 可读性偏短（< 1000ms）参考条数，仅用于状态栏悬停补充提示。 */
export function countReadabilityShort(cues: readonly EditorCue[]): number {
  let count = 0
  for (const cue of cues) {
    if (cue.endMs - cue.startMs < TOO_SHORT_MS) count += 1
  }
  return count
}

export function computeDisplayStats(cues: readonly EditorCue[]): EditorStats {
  return {
    nCues: cues.length,
    totalChars: cues.reduce((sum, cue) => sum + cue.text.length, 0),
    overlaps: countOverlaps(cues),
    tooShort: countTooShort(cues)
  }
}

/** 文档时间终点（无视频时的时间轴范围参考）。 */
export function cuesEndMs(cues: readonly EditorCue[]): number {
  let end = 0
  for (const cue of cues) {
    if (cue.endMs > end) end = cue.endMs
    if (cue.startMs > end) end = cue.startMs
  }
  return end
}

/** 是否计入说话人数量的标签（排除空标签、弹幕布局标签）。 */
export function isMeaningfulSpeaker(speaker: string | undefined): boolean {
  const s = (speaker ?? '').trim()
  return s !== '' && s !== '弹幕' && s !== 'SuperChat'
}

/** 首次出现顺序的去重说话人标签列表（排除 '' / 弹幕 / SuperChat）。 */
export function speakerLabels(cues: readonly EditorCue[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const cue of cues) {
    if (!isMeaningfulSpeaker(cue.speaker)) continue
    const label = (cue.speaker as string).trim()
    if (!seen.has(label)) {
      seen.add(label)
      out.push(label)
    }
  }
  return out
}

/** 区分说话人数（≥2 时导出 SRT 询问分轨；不计弹幕与空归属）。 */
export function speakerCount(cues: readonly EditorCue[]): number {
  return speakerLabels(cues).length
}

/** 无归属且非弹幕的正文条目数。 */
export function unassignedCount(cues: readonly EditorCue[]): number {
  let count = 0
  for (const cue of cues) {
    if (!(cue.speaker ?? '').trim()) count += 1
  }
  return count
}

/**
 * 说话人输入归一：空串原样清空；`1` / `说话人 2` / `[说话人3]` / `【3】` 归一成 `说话人N`（N>=1）；
 * 其它自由文本返回 null，由调用方提示格式要求并保持原值（与 split_speaker_prefix 严格对称）。
 */
export function normalizeSpeakerInput(raw: string): string | null {
  const unwrapped = raw.trim().replace(/^[\[【]\s*/, '').replace(/\s*[\]】]$/, '').trim()
  if (!unwrapped) return ''
  const pureNum = /^(\d+)$/.exec(unwrapped)
  if (pureNum) {
    const n = Number.parseInt(pureNum[1], 10)
    return Number.isInteger(n) && n >= 1 && n <= 9999 ? `说话人${n}` : null
  }
  const m = /^说话人\s*(\d+)$/.exec(unwrapped)
  if (m) {
    const n = Number.parseInt(m[1], 10)
    return Number.isInteger(n) && n >= 1 && n <= 9999 ? `说话人${n}` : null
  }
  return null
}

/** 文本草稿展示：换行显示为 ⏎，避免与正文普通斜杠 `/`（如 10/12、A/B、URL）冲突。 */
export function formatCueTextDraft(text: string): string {
  return text.replace(/\r?\n/g, '⏎')
}

/** 文本草稿解析：⏎ 还原为换行；普通 `/` 绝不替换；仅去首尾空白并规范 CRLF。 */
export function normalizeTextDraft(draft: string): string {
  return draft.replace(/\r\n?/g, '\n').replace(/⏎/g, '\n').trim()
}

export const parseCueTextDraft = normalizeTextDraft

/** 上一条下标：有选区取前一条；无选区按播放头定位前一条；空表返回 -1。 */
export function prevCueIndex(
  cues: readonly EditorCue[],
  currentIndex: number | null,
  positionMs = 0
): number {
  if (cues.length === 0) return -1
  if (currentIndex !== null && Number.isInteger(currentIndex) && currentIndex > 0 && currentIndex < cues.length) {
    return currentIndex - 1
  }
  if (currentIndex === 0) return 0
  for (let i = 0; i < cues.length; i += 1) {
    if (cues[i].startMs >= positionMs) return i > 0 ? i - 1 : 0
  }
  return cues.length - 1
}

/** 下一条下标：有选区取下一条；无选区取第一条 startMs > positionMs；空表返回 -1。 */
export function nextCueIndex(
  cues: readonly EditorCue[],
  currentIndex: number | null,
  positionMs = 0
): number {
  if (cues.length === 0) return -1
  if (
    currentIndex !== null &&
    Number.isInteger(currentIndex) &&
    currentIndex >= 0 &&
    currentIndex < cues.length
  ) {
    return Math.min(cues.length - 1, currentIndex + 1)
  }
  for (let i = 0; i < cues.length; i += 1) {
    if (cues[i].startMs > positionMs) return i
  }
  return cues.length - 1
}

/** cue.text 的首行（时间轴块 / 预览用）。 */
export function firstLine(text: string): string {
  const index = text.indexOf('\n')
  return index < 0 ? text : text.slice(0, index)
}

// 前缀最大结束缓存：startMs 单调时 prefixMaxEnd 非降，即使存在长字幕跨多条的
// 重叠也不会因 endMs 非单调而二分跳过仍可见的 cue（WeakMap 随数组引用释放）。
const prefixMaxEndCache = new WeakMap<object, number[]>()

function prefixMaxEnds(sorted: readonly EditorCue[]): number[] {
  const cached = prefixMaxEndCache.get(sorted)
  if (cached) return cached
  const out = new Array<number>(sorted.length)
  let maxEnd = Number.NEGATIVE_INFINITY
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].endMs > maxEnd) maxEnd = sorted[i].endMs
    out[i] = maxEnd
  }
  prefixMaxEndCache.set(sorted, out)
  return out
}

/**
 * 时间轴可见区起始下标（前缀最大结束二分）：返回第一个 prefixMaxEnd[i] > fromMs 的下标。
 * 所有 i < 返回值 的 cue 必然 endMs <= fromMs，绝不漏绘跨区重叠长字幕；空数组返回 0。
 */
export function firstVisibleIndex(sorted: readonly EditorCue[], fromMs: number): number {
  if (sorted.length === 0) return 0
  const prefix = prefixMaxEnds(sorted)
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (prefix[mid] <= fromMs) low = mid + 1
    else high = mid
  }
  return low
}

/** 给拖拽预览用的按位移平移（仅本地预览；权威结果以 transform 返回为准）。 */
export function previewShift(cues: EditorCue[], indices: number[], deltaMs: number): EditorCue[] {
  if (deltaMs === 0 || indices.length === 0) return cues
  const selected = new Set(indices)
  return cues.map((cue, index) => {
    if (!selected.has(index)) return cue
    const startMs = Math.max(0, cue.startMs + deltaMs)
    const applied = startMs - cue.startMs
    return { ...cue, startMs, endMs: Math.max(0, cue.endMs + applied) }
  })
}

/** 拖拽边界预览的可行性钳制：所有受影响条目保持 >= minDur。返回钳制后的位移。 */
export function clampDragDelta(
  cues: EditorCue[],
  indices: number[],
  deltaMs: number,
  kind: 'move' | 'start' | 'end',
  minDurMs = MIN_DURATION_MS
): number {
  if (deltaMs === 0) return 0
  let limit = deltaMs
  for (const index of indices) {
    const cue = cues[index]
    if (!cue) continue
    if (kind === 'move') {
      // 整条平移：起点不得小于 0。
      if (deltaMs < 0) limit = Math.max(limit, -cue.startMs)
    } else if (kind === 'start') {
      // 改起点：向前伸最多到 0；向后压最多压到 end - minDur。
      if (deltaMs > 0) {
        limit = Math.min(limit, Math.max(0, cue.endMs - cue.startMs - minDurMs))
      } else {
        limit = Math.max(limit, -cue.startMs)
      }
    } else {
      // 改终点：向后伸无上限；向前压最多压到 start + minDur。
      if (deltaMs < 0) {
        limit = Math.max(limit, cue.startMs + minDurMs - cue.endMs)
      }
    }
  }
  if (!Number.isFinite(limit)) limit = deltaMs
  return limit
}

/* ------------------------------------------------------------------ */
/* P6-4 覆盖层几何（内容区 / 拖拽定位 / 把手缩放；纯展示口径，不碰引擎） */
/* ------------------------------------------------------------------ */

/** CSS px 矩形（宿主 / 内容区统一口径）。 */
export interface RectCss {
  x: number
  y: number
  w: number
  h: number
}

/** 缩放钳制区间（百分比）。 */
export const SCALE_MIN_PERCENT = 10
export const SCALE_MAX_PERCENT = 1000

/** 引擎 PlayRes 冻结值（render-ass 口径 1920×1080）。 */
export const PLAY_RES_X = 1920
export const PLAY_RES_Y = 1080

/**
 * 按视频宽高比在宿主矩形内 letterbox 出内容区（CSS px）。
 * aspect<=0 或宿主高为 0 时填满宿主；返回整数 px，不做物理 bleed 扩展。
 */
export function videoContentRect(host: { w: number; h: number }, aspect: number | null): RectCss {
  const w = Math.max(0, Math.round(host.w))
  const h = Math.max(0, Math.round(host.h))
  if (!aspect || !(aspect > 0) || h === 0) return { x: 0, y: 0, w, h }
  const hostAspect = w / h
  if (aspect > hostAspect) {
    const contentW = w
    const contentH = w / aspect
    return {
      x: 0,
      y: Math.round((h - contentH) / 2),
      w: Math.round(contentW),
      h: Math.round(contentH)
    }
  }
  const contentH = h
  const contentW = h * aspect
  return {
    x: Math.round((w - contentW) / 2),
    y: 0,
    w: Math.round(contentW),
    h: Math.round(contentH)
  }
}

/** ASS 小键盘对齐 1-9 → 锚点比例（x: 0 左 / .5 中 / 1 右；y: 0 上 / .5 中 / 1 下）。 */
export function alignmentAnchor(alignment: number): { ax: number; ay: number } {
  const column = ((alignment - 1) % 3) - 1 // -1 左 / 0 中 / 1 右
  const row = Math.floor((9 - alignment) / 3) // 0 上 / 1 中 / 2 下
  const ax = column < 0 ? 0 : column > 0 ? 1 : 0.5
  const ay = row === 0 ? 0 : row === 2 ? 1 : 0.5
  return { ax, ay }
}

/**
 * 拖动文字：返回内容区像素下的新左上角（钳制在内容区内）。
 * current 为空时按九宫格对齐 + 边距先算出初始左上角，再叠加位移。
 */
export function posFromDrag(opts: {
  content: RectCss
  current: { x: number; y: number } | null
  alignment: number
  boxW: number
  boxH: number
  marginV: number
  marginL: number
  marginR: number
  dx: number
  dy: number
}): { x: number; y: number } {
  const { content, current, alignment, boxW, boxH, marginV, marginL, marginR, dx, dy } = opts
  let baseX: number
  let baseY: number
  if (current) {
    baseX = current.x
    baseY = current.y
  } else {
    const { ax, ay } = alignmentAnchor(alignment)
    baseX = ax === 0 ? marginL : ax === 1 ? content.w - marginR - boxW : content.w / 2 - boxW / 2
    baseY = ay === 0 ? marginV : ay === 1 ? content.h - marginV - boxH : content.h / 2 - boxH / 2
  }
  const maxX = Math.max(0, content.w - boxW)
  const maxY = Math.max(0, content.h - boxH)
  return {
    x: Math.min(maxX, Math.max(0, baseX + dx)),
    y: Math.min(maxY, Math.max(0, baseY + dy))
  }
}

/** 8 向缩放把手标识。 */
export type ScaleHandle = 'nw' | 'n' | 'ne' | 'w' | 'e' | 'sw' | 's' | 'se'

/**
 * 把手缩放：按锚点固定、对边位移换算新宽高比，回推 scale_x/scale_y（%）。
 * 钳制 10–1000；起始宽高为 0 时保持原缩放。
 */
export function scaleFromHandle(opts: {
  handle: ScaleHandle
  startScale: { x: number; y: number }
  startBox: { w: number; h: number }
  dx: number
  dy: number
}): { scaleX: number; scaleY: number } {
  const { handle, startScale, startBox, dx, dy } = opts
  let scaleX = startScale.x
  let scaleY = startScale.y
  if (startBox.w > 0) {
    const west = handle === 'nw' || handle === 'w' || handle === 'sw'
    const east = handle === 'ne' || handle === 'e' || handle === 'se'
    if (west || east) {
      const nextW = Math.max(1, startBox.w + (east ? dx : -dx))
      scaleX = (startScale.x * nextW) / startBox.w
    }
  }
  if (startBox.h > 0) {
    const north = handle === 'nw' || handle === 'n' || handle === 'ne'
    const south = handle === 'sw' || handle === 's' || handle === 'se'
    if (north || south) {
      const nextH = Math.max(1, startBox.h + (south ? dy : -dy))
      scaleY = (startScale.y * nextH) / startBox.h
    }
  }
  const clamp = (value: number): number =>
    Math.min(SCALE_MAX_PERCENT, Math.max(SCALE_MIN_PERCENT, Math.round(value)))
  return { scaleX: clamp(scaleX), scaleY: clamp(scaleY) }
}

/** PlayRes 坐标 → 内容区 CSS px。 */
export function playResToContent(
  px: number,
  py: number,
  content: RectCss
): { x: number; y: number } {
  return {
    x: Math.round(px * (content.w / PLAY_RES_X)),
    y: Math.round(py * (content.h / PLAY_RES_Y))
  }
}

/** 内容区 CSS px → PlayRes 坐标（写回 style.pos_x/pos_y）。 */
export function contentToPlayRes(
  x: number,
  y: number,
  content: RectCss
): { x: number; y: number } {
  return {
    x: Math.round((x * PLAY_RES_X) / Math.max(1, content.w)),
    y: Math.round((y * PLAY_RES_Y) / Math.max(1, content.h))
  }
}

/** 从文件路径取 basename（渲染层无 Node path；仅展示用）。 */
export function baseName(path: string | null | undefined): string {
  if (!path) return ''
  const trimmed = path.replace(/[\\/]+$/, '')
  const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
  return index >= 0 ? trimmed.slice(index + 1) : trimmed
}

/**
 * 编辑页硬字幕烧录用的临时 ASS 路径：与字幕（或视频）同目录、点开头的隐藏名，
 * 合成结束由主进程删除（ComposeRunOptions.removeSubAfter）。
 * baseFile 为空或没有目录部分时返回 ''（调用方如实失败，不瞎编目录）。
 */
export function buildEditorBurnAssPath(baseFile: string | null | undefined, now: number): string {
  const source = (baseFile ?? '').trim().replace(/[\\/]+$/, '')
  if (!source) return ''
  const index = Math.max(source.lastIndexOf('\\'), source.lastIndexOf('/'))
  if (index < 0) return ''
  const dir = source.slice(0, index).replace(/[\\/]+$/, '')
  const sep = source.includes('\\') ? '\\' : '/'
  const stamp = Math.max(0, Math.floor(now)).toString(36)
  return `${dir}${sep}.vt_edit_burn_${stamp}.ass`
}
