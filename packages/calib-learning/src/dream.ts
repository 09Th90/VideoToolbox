// @version 4.22.5

/**
 * v3 W8.1：dream 固化（后台合并/衰减/增强，纯确定性）。
 *
 * - 拒绝原因聚类：按 reason 归并计数，供面板/评测查看高频拒绝；
 * - 案例去重合并：同 key 案例 hits 累加、置信取高、lastSeen 取新；
 * - 置信度衰减/增强：长期未见（> decayAfterMs）×0.9 衰减（下限 0.1）；
 *   重复命中（hits>=2）+0.05 增强（上限 0.99）；
 * - 节流：距上次 dream 不足 minIntervalMs 直接跳过（不阻塞校准主链路）。
 * 锁由调用方用 acquireDreamLock 持有（目录原子创建），本函数纯计算。
 */
import fs from 'node:fs'

export interface DreamCase {
  key: string
  reason: string
  term?: string
  official?: string
  confidence: number
  hits: number
  lastSeen: number
}

export interface DreamInput {
  cases: DreamCase[]
  rejections: Array<{ reason: string; count?: number }>
  now: number
  lastDreamAt: number
  minIntervalMs: number
  decayAfterMs: number
}

export type DreamResult =
  | { ran: false; reason: 'throttled' }
  | {
      ran: true
      clusters: Array<{ reason: string; count: number }>
      cases: DreamCase[]
      merged: string[]
      decayed: string[]
      reinforced: string[]
    }

export function consolidate(input: DreamInput): DreamResult {
  if (input.now - input.lastDreamAt < input.minIntervalMs) return { ran: false, reason: 'throttled' }
  const clusterMap = new Map<string, number>()
  for (const rejection of input.rejections) {
    clusterMap.set(rejection.reason, (clusterMap.get(rejection.reason) ?? 0) + (rejection.count ?? 1))
  }
  const clusters = [...clusterMap.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
  const byKey = new Map<string, DreamCase>()
  const merged: string[] = []
  for (const item of input.cases) {
    const prior = byKey.get(item.key)
    if (!prior) {
      byKey.set(item.key, { ...item })
      continue
    }
    merged.push(item.key)
    prior.hits += item.hits
    prior.confidence = Math.max(prior.confidence, item.confidence)
    prior.lastSeen = Math.max(prior.lastSeen, item.lastSeen)
  }
  const decayed: string[] = []
  const reinforced: string[] = []
  for (const item of byKey.values()) {
    if (item.hits >= 2) {
      item.confidence = Math.min(0.99, item.confidence + 0.05)
      reinforced.push(item.key)
    }
    if (input.now - item.lastSeen > input.decayAfterMs) {
      item.confidence = Math.max(0.1, item.confidence * 0.9)
      decayed.push(item.key)
    }
  }
  return { ran: true, clusters, cases: [...byKey.values()], merged, decayed, reinforced }
}

/** 目录原子锁：已存在返回 null（别的 dream 在跑）；成功返回释放函数。 */
export function acquireDreamLock(lockPath: string): (() => void) | null {
  try {
    fs.mkdirSync(lockPath, { recursive: false })
  } catch {
    return null
  }
  return () => {
    try {
      fs.rmSync(lockPath, { recursive: true, force: true })
    } catch {
      /* 释放失败不影响结论；下次 TTL 清理 */
    }
  }
}