// @version 4.26.0

/**
 * 字体文件（TTF / OTF / TTC）`name` 表解析：只取字体家族名与完整名。
 *
 * 用途：数据包附带字体的文件名叫 `SourceHanSansSC-Bold.ttf`，但 libass / ASS 的
 * Fontname 要的是字体 `name` 表里的**族名**（如 `Source Han Sans SC`）。用文件名
 * 当字体名会让「选了字体却找不到字体」。这里按 SFNT 规范纯 TS 读取 `name` 表：
 *   - TTC：取第一个字体的表目录（readUInt32BE(12) 处的偏移）；
 *   - name 表：format/count/stringOffset + 每条 12 字节记录；
 *   - 优先 Windows（platform 3，UTF-16BE）en-US，其次其它 Windows 语言、
 *     Unicode（platform 0），最后 Mac（platform 1，单字节）；
 *   - 族名取 nameID 16（typographic family，存在时）否则 nameID 1；完整名 nameID 4。
 * 解析失败返回 null，调用方回落到文件名。
 */
import fs from 'node:fs'

export interface FontNameInfo {
  /** 字体族名（ASS Fontname / libass 匹配用）。 */
  family: string
  /** 完整名（nameID 4，可能含字重后缀）。 */
  fullName: string
}

const TAG_TTCF = 0x74746366 // 'ttcf'
const TAG_NAME = 'name'

interface NameRecord {
  platformID: number
  encodingID: number
  languageID: number
  nameID: number
  bytes: Buffer
}

export function readFontName(filePath: string): FontNameInfo | null {
  let buf: Buffer
  try {
    buf = fs.readFileSync(filePath)
  } catch {
    return null
  }
  try {
    const names = parseNameTable(buf)
    if (!names) return null
    const family = pickName(names, [16]) || pickName(names, [1])
    const fullName = pickName(names, [4]) || family
    if (!family && !fullName) return null
    return { family: family || fullName || '', fullName: fullName || family || '' }
  } catch {
    return null
  }
}

function parseNameTable(buf: Buffer): NameRecord[] | null {
  if (buf.length < 12) return null
  let sfnt = 0
  if (buf.readUInt32BE(0) === TAG_TTCF) {
    if (buf.length < 16) return null
    const numFonts = buf.readUInt32BE(8)
    if (numFonts < 1) return null
    sfnt = buf.readUInt32BE(12)
  }
  if (sfnt < 0 || sfnt + 12 > buf.length) return null
  const numTables = buf.readUInt16BE(sfnt + 4)
  const dirStart = sfnt + 12
  if (dirStart + numTables * 16 > buf.length) return null

  let nameOffset = -1
  let nameLength = 0
  for (let i = 0; i < numTables; i += 1) {
    const rec = dirStart + i * 16
    if (rec + 16 > buf.length) break
    const tag = buf.toString('ascii', rec, rec + 4)
    if (tag === TAG_NAME) {
      nameOffset = buf.readUInt32BE(rec + 8)
      nameLength = buf.readUInt32BE(rec + 12)
      break
    }
  }
  if (nameOffset < 0 || nameOffset + nameLength > buf.length || nameLength < 6) return null

  const count = buf.readUInt16BE(nameOffset + 2)
  const stringOffset = buf.readUInt16BE(nameOffset + 4)
  const stringsBase = nameOffset + stringOffset
  const records: NameRecord[] = []
  for (let i = 0; i < count; i += 1) {
    const rec = nameOffset + 6 + i * 12
    if (rec + 12 > nameOffset + nameLength) break
    const length = buf.readUInt16BE(rec + 8)
    const offset = buf.readUInt16BE(rec + 10)
    const start = stringsBase + offset
    const end = start + length
    if (start < 0 || end > buf.length) continue
    records.push({
      platformID: buf.readUInt16BE(rec),
      encodingID: buf.readUInt16BE(rec + 2),
      languageID: buf.readUInt16BE(rec + 4),
      nameID: buf.readUInt16BE(rec + 6),
      bytes: buf.subarray(start, end)
    })
  }
  return records
}

function pickName(records: NameRecord[], nameIDs: number[]): string {
  for (const nameID of nameIDs) {
    const hits = records.filter((item) => item.nameID === nameID)
    if (!hits.length) continue
    const windows = hits.filter((item) => item.platformID === 3)
    const en = windows.find((item) => item.languageID === 0x0409)
    const unicode = hits.filter((item) => item.platformID === 0)
    const mac = hits.filter((item) => item.platformID === 1)
    const ordered = [
      en,
      ...windows.filter((item) => item !== en),
      ...unicode,
      ...mac
    ].filter((item): item is NameRecord => item !== undefined)
    for (const record of ordered) {
      const text = decodeRecord(record)
      if (text) return text
    }
  }
  return ''
}

function decodeRecord(record: NameRecord): string {
  let text = ''
  if (record.platformID === 3 || record.platformID === 0) {
    const even = record.bytes.length - (record.bytes.length % 2)
    if (!even) return ''
    const swapped = Buffer.allocUnsafe(even)
    for (let i = 0; i < even; i += 2) {
      swapped[i] = record.bytes[i + 1]
      swapped[i + 1] = record.bytes[i]
    }
    text = swapped.toString('utf16le')
  } else if (record.platformID === 1) {
    text = record.bytes.toString('latin1')
  }
  return text.replace(/\u0000/g, '').trim()
}