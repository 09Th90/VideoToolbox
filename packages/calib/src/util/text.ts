
import { createHash } from 'node:crypto'

/**
 * 校准域通用文本/身份纯函数（CL-5：从旧 packages/calib/src/memory 迁出，
 * 保留 context / registry 仍依赖的稳定工具，不携带旧记忆存储实现）。
 */
export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

/** 字幕级身份：源内容 + 模式，跨 run 稳定。 */
export function stableSubtitleId(sourceSha256: string, mode: string): string {
  return sha256Hex(`${sourceSha256}:${mode}`).slice(0, 16)
}

export function textHash(text: string): string {
  return sha256Hex(text).slice(0, 16)
}

/** cue 身份：字幕 + 原始序号 + 原始文本 hash；文本变化即失效。 */
export function cueKey(subtitleId: string, cueIndex: number, text: string): string {
  return sha256Hex(`${subtitleId}:${cueIndex}:${textHash(text)}`).slice(0, 16)
}

export function chunkBindingKey(runId: string, chunkId: string): string {
  return `${runId}:${chunkId}`
}

/** 解析 SRT 时间轴行（`start --> end`）；非法格式返回 undefined。 */
export function parseTiming(timing: string): { start: string; end: string } | undefined {
  const parts = timing.split('-->')
  if (parts.length !== 2) return undefined
  const start = parts[0].trim()
  const end = parts[1].trim()
  if (!start || !end) return undefined
  return { start, end }
}

/** cue 锚：谱系 + 序号 + 时间轴；文本改动不失效，跨轮稳定。 */
export function cueAnchor(lineageId: string, cueIndex: number, start: string, end: string): string {
  return sha256Hex(`${lineageId}:${cueIndex}:${start}:${end}`).slice(0, 16)
}

const CJK = /[㐀-鿿豈-﫿]/

/** 确定性 token 估算：CJK 1 字 ≈ 1 token，其余 4 字符 ≈ 1 token。 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (CJK.test(ch)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}
