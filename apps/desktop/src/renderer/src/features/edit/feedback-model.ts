/**
 * 轻量可见反馈（toast notice）纯模型：去重合并计数、TTL 淘汰、最多叠 N 条裁剪。
 * 无 DOM / Node 依赖，供 useEditorWorkspace 与 NoticeHost 消费。
 */
export type NoticeLevel = 'dim' | 'info' | 'ok' | 'warn' | 'err'

export interface EditNotice {
  id: number
  text: string
  level: NoticeLevel
  count: number
  createdAt: number
  expiresAt: number
}

export interface NoticePolicy {
  maxVisible?: number
  dedupWindowMs?: number
  shortTtlMs?: number
  longTtlMs?: number
}

const DEFAULT_POLICY = {
  maxVisible: 4,
  dedupWindowMs: 3000,
  shortTtlMs: 3000,
  longTtlMs: 8000
}

export function noticeTtlMs(level: NoticeLevel, policy: NoticePolicy = {}): number {
  const shortTtl = policy.shortTtlMs ?? DEFAULT_POLICY.shortTtlMs
  const longTtl = policy.longTtlMs ?? DEFAULT_POLICY.longTtlMs
  return level === 'err' || level === 'warn' ? longTtl : shortTtl
}

function nextNoticeId(list: readonly EditNotice[], now: number): number {
  let maxId = Math.floor(now)
  for (const item of list) {
    if (item.id > maxId) maxId = item.id
  }
  return maxId + 1
}

/** 入队：窗口内同文案同级合并 count+1 并刷新过期时间；否则新增并裁剪到 maxVisible。 */
export function pushNoticeToQueue(
  list: readonly EditNotice[],
  input: { text: string; level: NoticeLevel; now: number },
  policy: NoticePolicy = {}
): EditNotice[] {
  const text = input.text.trim()
  if (!text) return list.slice()
  const level = input.level
  if (level === 'dim') return list.slice()
  const maxVisible = Math.max(1, policy.maxVisible ?? DEFAULT_POLICY.maxVisible)
  const dedupWindowMs = policy.dedupWindowMs ?? DEFAULT_POLICY.dedupWindowMs
  const ttl = noticeTtlMs(level, policy)

  const existingIdx = list.findIndex(
    (item) => item.text === text && item.level === level && input.now - item.createdAt <= dedupWindowMs
  )
  const next = list.slice()
  if (existingIdx >= 0) {
    const existing = next[existingIdx]
    next.splice(existingIdx, 1)
    next.push({
      ...existing,
      count: existing.count + 1,
      createdAt: input.now,
      expiresAt: input.now + ttl
    })
    return next
  }

  next.push({
    id: nextNoticeId(list, input.now),
    text,
    level,
    count: 1,
    createdAt: input.now,
    expiresAt: input.now + ttl
  })
  while (next.length > maxVisible) next.shift()
  return next
}

export function dismissNoticeFromQueue(list: readonly EditNotice[], id: number): EditNotice[] {
  return list.filter((item) => item.id !== id)
}

export function pruneNotices(list: readonly EditNotice[], now: number): EditNotice[] {
  const alive = list.filter((item) => item.expiresAt > now)
  return alive.length === list.length ? list.slice() : alive
}
