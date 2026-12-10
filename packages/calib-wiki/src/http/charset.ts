// @version 4.22.5

/** 响应解码：Content-Type -> meta charset -> BOM -> 常见中文编码依次尝试。 */
import { TextDecoder } from 'node:util'

const FALLBACKS = ['utf-8', 'gb18030', 'big5', 'shift_jis', 'latin1']

export function decodeBody(raw: Buffer, contentType: string): string {
  let declared = ''
  const fromHeader = /charset=["']?([a-z0-9_-]+)/i.exec(contentType || '')
  if (fromHeader) declared = fromHeader[1].toLowerCase()
  if (!declared) {
    const head = raw.subarray(0, 2048).toString('latin1')
    const fromMeta = /charset=["']?([a-zA-Z0-9_-]+)/i.exec(head)
    if (fromMeta) declared = fromMeta[1].toLowerCase()
  }
  const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf
  const body = hasBom ? raw.subarray(3) : raw
  const candidates = [...(declared ? [declared] : []), ...FALLBACKS]
  for (const candidate of candidates) {
    try {
      // 未声明编码时先严格试 UTF-8；失败再换 GB18030/Big5，避免把 GBK 页面静默解成乱码。
      return new TextDecoder(candidate, { fatal: candidate !== 'latin1' }).decode(body)
    } catch {
      /* 换下一个编码 */
    }
  }
  return new TextDecoder('utf-8').decode(body)
}
