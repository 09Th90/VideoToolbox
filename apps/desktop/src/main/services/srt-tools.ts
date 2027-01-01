import * as fs from 'node:fs'

/** 极简 SRT 解析：按空行分块，取「序号 + 时间轴」之后的所有文本行。 */
export interface SrtCue {
  index: number
  text: string
}

export function parseSrt(content: string): SrtCue[] {
  const cleaned = content.replace(/^\uFEFF/, '')
  const blocks = cleaned.split(/\r?\n\r?\n+/)
  const cues: SrtCue[] = []
  for (const block of blocks) {
    const lines = block.split(/\r?\n/)
    if (lines.length < 2) continue
    const index = Number.parseInt(lines[0].trim(), 10)
    if (!Number.isFinite(index)) continue
    if (!lines[1]?.includes('-->')) continue
    cues.push({ index, text: lines.slice(2).join('\n') })
  }
  return cues
}

function fence(text: string): string {
  const safe = text.includes('```') ? text.replace(/```/g, '`\u200b``') : text
  return '```\n' + safe + '\n```'
}

/**
 * 宿主侧生成改动对照报告（.md）：对比源 SRT 与输出 SRT 每条 cue 的文本。
 * 返回实际改动的 cue 数。
 */
export function writeChangeReport(srcPath: string, outPath: string, reportPath: string): number {
  const srcCues = parseSrt(fs.readFileSync(srcPath, 'utf8'))
  const outCues = parseSrt(fs.readFileSync(outPath, 'utf8'))
  const outMap = new Map(outCues.map((cue) => [cue.index, cue.text]))
  const lines: string[] = []
  lines.push('# 字幕校准改动对照报告', '')
  lines.push(`- 源文件：\`${srcPath}\``)
  lines.push(`- 输出文件：\`${outPath}\``)
  lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
  let changed = 0
  const body: string[] = []
  for (const cue of srcCues) {
    const after = outMap.get(cue.index)
    if (after === undefined || after === cue.text) continue
    changed += 1
    body.push(`## cue ${cue.index}`, '', '原：', '', fence(cue.text), '', '改后：', '', fence(after), '')
  }
  lines.push(`- 改动 cue 数：${changed}`, '')
  lines.push(...body)
  fs.writeFileSync(reportPath, lines.join('\n') + '\n', 'utf8')
  return changed
}
