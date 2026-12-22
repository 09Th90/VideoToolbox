import type { CalibCue } from './proposer.js'

export interface AutonomousChunkRange {
  startIndex: number
  endIndex: number
  reason?: string
}

export interface AutonomousPlanResult {
  chunks: Array<{ chunkId: string; startIndex: number; endIndex: number; cueCount: number; reason?: string }>
  source: 'model' | 'fallback'
}

export const AUTONOMOUS_PLAN_SYSTEM = `你是字幕校准 Agent 平台的分块规划器。你将收到整份字幕的结构化索引（序号、时间轴、字数与内容预览）。
请根据话题切换、说话人转换、停顿间隙和语义完整性，自主决定最优的分块边界：
1. 每块建议包含 40–150 条连续字幕（极短字幕可更少），避免在句子中间切断。
2. 必须完整、连续、不重叠地覆盖 1 到 totalCues 的每一条字幕。
3. 只输出严格 JSON 数组，不要输出解释或代码围栏，格式如下：
[{"startIndex":1,"endIndex":85,"reason":"开场与背景介绍"},{"startIndex":86,"endIndex":172,"reason":"角色分析"}]`

/**
 * 组装整份字幕的紧凑索引供模型自主分块：
 * - 小文件（<= 300 条且总字符 <= 12000）直接提供完整双语摘要；
 * - 长文件提供紧凑行预览，保证整份文件结构都能一次性喂入模型窗口。
 */
export function buildAutonomousPlanPrompt(cues: readonly CalibCue[], maxPreviewChars = 48_000): string {
  const total = cues.length
  const compact = total > 300
  const lines: string[] = []
  let used = 0
  for (const cue of cues) {
    const joined = cue.lines.join(' / ').replace(/\s+/g, ' ').trim()
    const preview = compact ? joined.slice(0, 36) : joined.slice(0, 90)
    const row = `#${cue.cueIndex} [${cue.timing}] (${joined.length}字) ${preview}`
    if (used + row.length + 1 > maxPreviewChars) {
      lines.push(`...（共 ${total} 条，其余条目按上下文均衡切分）`)
      break
    }
    lines.push(row)
    used += row.length + 1
  }
  return `totalCues=${total}\n请输出覆盖 1..${total} 的连续分块 JSON 数组：\n\n${lines.join('\n')}`
}

/** 解析模型返回的分块范围 JSON 数组；非法返回 null 以便安全回退。 */
export function parseAutonomousPlanRanges(raw: string): AutonomousChunkRange[] | null {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim()
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const out: AutonomousChunkRange[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const rec = item as Record<string, unknown>
      const s = Number(rec.startIndex)
      const e = Number(rec.endIndex)
      if (!Number.isInteger(s) || !Number.isInteger(e) || s < 1 || e < s) return null
      out.push({
        startIndex: s,
        endIndex: e,
        ...(typeof rec.reason === 'string' && rec.reason.trim() ? { reason: rec.reason.trim() } : {})
      })
    }
    return out
  } catch {
    return null
  }
}

/**
 * 校验模型自主分块计划并保证不变量：
 * 严格覆盖 1..totalCues、连续不重叠；若存在小缺口或越界，自动修补或退回确定性回退。
 */
export function validateAndNormalizePlan(
  ranges: readonly AutonomousChunkRange[] | null,
  totalCues: number
): AutonomousPlanResult | null {
  if (!ranges?.length || totalCues < 1) return null
  const sorted = [...ranges].sort((a, b) => a.startIndex - b.startIndex)
  const normalized: AutonomousPlanResult['chunks'] = []
  let cursor = 1
  for (const r of sorted) {
    if (r.endIndex < cursor) continue
    const startIndex = Math.max(cursor, r.startIndex)
    const endIndex = Math.min(totalCues, r.endIndex)
    if (startIndex > endIndex) continue
    if (startIndex > cursor) {
      normalized.push({
        chunkId: `chunk-${String(normalized.length + 1).padStart(3, '0')}`,
        startIndex: cursor,
        endIndex: startIndex - 1,
        cueCount: startIndex - cursor,
        reason: 'gap-filled'
      })
    }
    normalized.push({
      chunkId: `chunk-${String(normalized.length + 1).padStart(3, '0')}`,
      startIndex,
      endIndex,
      cueCount: endIndex - startIndex + 1,
      ...(r.reason ? { reason: r.reason } : {})
    })
    cursor = endIndex + 1
    if (cursor > totalCues) break
  }
  if (cursor <= totalCues) {
    normalized.push({
      chunkId: `chunk-${String(normalized.length + 1).padStart(3, '0')}`,
      startIndex: cursor,
      endIndex: totalCues,
      cueCount: totalCues - cursor + 1,
      reason: 'tail-filled'
    })
  }
  return normalized.length ? { chunks: normalized, source: 'model' } : null
}
