export interface CalibCue {
  cueIndex: number
  timing: string
  lines: string[]
}

export interface ChunkContext {
  sessionId: string
  chunkId: string
  mode: string
  cues: CalibCue[]
  glossary: string[]
  validationToken: string
}

export interface ProposedChange {
  cueIndex: number
  text: string
}

export interface ProposeInput {
  mode: string
  chunk: ChunkContext
  round: number
  feedback: string[]
  previousChanges: PreviousChangeText[]
}

export interface PreviousChangeText {
  cueKey: string
  cueIndex: number
  text: string
  textHash: string
}

export interface CalibProposer {
  propose(input: ProposeInput): Promise<ProposedChange[]>
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
const LATIN = /[A-Za-z]/g
const ALPHA = /\p{L}/gu

export function isEnglishLine(line: string): boolean {
  const text = line.trim()
  if (!text || CJK.test(text)) return false
  const latin = text.match(LATIN)?.length ?? 0
  const alpha = text.match(ALPHA)?.length ?? 0
  return latin > 0 && alpha > 0 && latin / alpha >= 0.8
}

/**
 * 确定性 Mock：每个 chunk 只改前两个「含中文且不含英文参考行」的 cue。
 * 用固定后缀证明 commit / 幂等 / 恢复链路，不冒充真实翻译质量。
 */
export class MarkerProposer implements CalibProposer {
  constructor(private readonly marker = '（校准）') {}

  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    const changes: ProposedChange[] = []
    for (const cue of input.chunk.cues) {
      if (changes.length >= 2) break
      let changed = false
      const lines = cue.lines.map((line) => {
        if (isEnglishLine(line) || !CJK.test(line)) return line
        changed = true
        return line.endsWith(this.marker) ? line : `${line}${this.marker}`
      })
      if (changed) changes.push({ cueIndex: cue.cueIndex, text: lines.join('\n') })
    }
    return changes
  }
}

export class NoopProposer implements CalibProposer {
  async propose(): Promise<ProposedChange[]> {
    return []
  }
}
