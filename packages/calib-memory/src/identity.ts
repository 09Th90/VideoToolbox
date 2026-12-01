import { createHash } from 'node:crypto'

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
