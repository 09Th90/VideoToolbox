// @version 4.22.5

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CalibMemoryStore } from '../../packages/calib-memory/src/index'
import {
  CalibWorkflow,
  MarkerProposer,
  NoopProposer,
  StdioCalibToolPort,
  isEnglishLine,
  type CalibProposer,
  type CalibToolPort,
  type ProposeInput,
  type WorkflowEvent,
  type WorkflowReport
} from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const PYTHON_ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]
const GOLDEN = path.join(ROOT, 'tools', 'fixtures')

export type EvalProposerMode = 'accept+reject' | 'accept-only' | 'noop'

/**
 * P7 评测用确定性 proposer：首轮在一个块里同时提交「合法中文改写」与
 * 「英文锁定行 / 行数变化」两类拒绝，第二轮仅保留合法改写。
 * 记忆里有已采纳文本时，次轮不再重复提交，用于观察返修指标下降。
 */
export class EvalProposer implements CalibProposer {
  constructor(private readonly mode: EvalProposerMode = 'accept+reject') {}

  async propose(input: ProposeInput) {
    if (this.mode === 'noop') return []
    const accepted = this.acceptedChange(input)
    if (input.round > 0) return accepted ? [accepted] : []
    if (this.mode === 'accept-only') return accepted ? [accepted] : []
    if (input.previousChanges.length > 0) return []
    const changes = accepted ? [accepted] : []
    const rejected = this.rejectedChange(input, accepted?.cueIndex)
    if (rejected) changes.push(rejected)
    return changes
  }

  private acceptedChange(input: ProposeInput) {
    const cue = input.chunk.cues.find(
      (item) => item.lines.some((line) => /\p{Script=Han}/u.test(line)) && !item.lines.every((line) => isEnglishLine(line))
    )
    if (!cue) return undefined
    if (input.previousChanges.some((previous) => previous.cueIndex === cue.cueIndex)) return undefined
    const text = cue.lines.map((line) => (isEnglishLine(line) ? line : `${line}（校准）`)).join('\n')
    return { cueIndex: cue.cueIndex, text }
  }

  private rejectedChange(input: ProposeInput, excluded?: number) {
    const english = input.chunk.cues.find((cue) => cue.cueIndex !== excluded && cue.lines.some((line) => isEnglishLine(line)))
    if (english) {
      const text = english.lines.map((line) => (isEnglishLine(line) ? `${line} x` : line)).join('\n')
      return { cueIndex: english.cueIndex, text }
    }
    const multiline = input.chunk.cues.find((cue) => cue.cueIndex !== excluded && cue.lines.length > 1)
    if (multiline) return { cueIndex: multiline.cueIndex, text: multiline.lines[0] }
    const first = input.chunk.cues.find((cue) => cue.cueIndex !== excluded)
    return first ? { cueIndex: first.cueIndex, text: '' } : undefined
  }
}

export interface EvalSample {
  file: string
  cues: number
  chunks: number
  accepted: number
  rejected: number
  rejectedSecond: number
  acceptedSecond: number
  outputHash: string
  durationMs: number
  errors: string[]
  /** v3 W8.2：铁律不变量与校验结论（20 片源回归逐片断言）。 */
  verifyOk: boolean
  invariants: { cueCountPreserved: boolean; timelinePreserved: boolean; englishLinesUnchanged: boolean }
}

export interface EvalReport {
  generatedAt: string
  provider: 'mock'
  mode: string
  sources: number
  totalCues: number
  accepted: number
  rejected: number
  acceptedSecond: number
  rejectedSecond: number
  samples: EvalSample[]
}

function port(): CalibToolPort {
  return new StdioCalibToolPort({ command: PYTHON, args: PYTHON_ARGS, cwd: ROOT, timeoutMs: 60000 })
}

function collectRejections(events: WorkflowEvent[]): string[] {
  const errors: string[] = []
  for (const event of events) {
    if (event.type !== 'step.finished' || event.state !== 'VALIDATE') continue
    const data = event.data as { ok?: boolean; errors?: string[] } | undefined
    if (data?.ok === false) errors.push(...(data.errors ?? []))
  }
  return errors
}

function normalizeReason(error: string): string {
  if (error.includes('英文参考行')) return 'ENGLISH_LINE_LOCKED'
  if (error.includes('文本为空')) return 'EMPTY_TEXT'
  if (error.includes('行数变化')) return 'LINE_COUNT_CHANGED'
  if (error.includes('不属于')) return 'CUE_OUT_OF_CHUNK'
  if (error.includes('重复提交')) return 'DUPLICATE_CUE'
  if (error.includes('PREV_CHANGE_CONFLICT')) return 'PREVIOUS_CHANGE_CONFLICT'
  return 'OTHER'
}

export function clusterReasons(errors: string[]): Array<{ reason: string; count: number; sample: string }> {
  const buckets = new Map<string, { count: number; sample: string }>()
  for (const error of errors) {
    const reason = normalizeReason(error)
    const current = buckets.get(reason) ?? { count: 0, sample: error }
    current.count += 1
    buckets.set(reason, current)
  }
  return [...buckets.entries()]
    .map(([reason, value]) => ({ reason, ...value }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
}

async function runOne(
  file: string,
  index: number,
  mode: string,
  workRoot: string,
  memory: CalibMemoryStore,
  runId: string,
  parentRunId?: string
): Promise<{ report: WorkflowReport; errors: string[]; durationMs: number }> {
  const events: WorkflowEvent[] = []
  const started = Date.now()
  const workflow = new CalibWorkflow({
    runId,
    parentRunId,
    sourcePath: file,
    mode,
    workDir: path.join(workRoot, `${index}-${runId}`),
    maxCues: 40,
    maxChars: 4000,
    proposer: new EvalProposer('accept+reject'),
    createPort: port,
    memoryStore: memory,
    onEvent: (event) => events.push(event)
  })
  const report = await workflow.run()
  return { report, errors: collectRejections(events), durationMs: Date.now() - started }
}

export async function runEval(files: string[], options: { mode?: string; workRoot?: string } = {}): Promise<EvalReport> {
  const mode = options.mode ?? 'eval-p7'
  const workRoot = options.workRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vt-eval-'))
  const memory = new CalibMemoryStore()
  const samples: EvalSample[] = []
  let totalCues = 0
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]
    const first = await runOne(file, index, mode, workRoot, memory, `eval-${index}-1`)
    const second = await runOne(file, index, mode, workRoot, memory, `eval-${index}-2`, first.report.runId)
    const output = path.join(workRoot, `${index}-eval-${index}-1`, `${path.basename(file, '.srt')}.calib.srt`)
    const outputHash = fs.existsSync(output)
      ? createHash('sha256').update(fs.readFileSync(output)).digest('hex')
      : ''
    samples.push({
      file: path.relative(ROOT, file).replace(/\\/g, '/'),
      cues: first.report.cueCount,
      chunks: first.report.chunkCount,
      accepted: first.report.changedCues,
      rejected: first.errors.length,
      rejectedSecond: second.errors.length,
      acceptedSecond: second.report.changedCues,
      outputHash,
      durationMs: first.durationMs + second.durationMs,
      errors: first.errors,
      verifyOk: first.report.verify.ok && second.report.verify.ok,
      invariants: first.report.invariants
    })
    totalCues += first.report.cueCount
  }
  return {
    generatedAt: new Date().toISOString(),
    provider: 'mock',
    mode,
    sources: samples.length,
    totalCues,
    accepted: samples.reduce((sum, sample) => sum + sample.accepted, 0),
    rejected: samples.reduce((sum, sample) => sum + sample.rejected, 0),
    acceptedSecond: samples.reduce((sum, sample) => sum + sample.acceptedSecond, 0),
    rejectedSecond: samples.reduce((sum, sample) => sum + sample.rejectedSecond, 0),
    samples
  }
}

export async function runAb(files: string[], workRoot: string): Promise<Record<string, unknown>> {
  const variants = [
    { id: 'A-accept-reject', proposer: () => new EvalProposer('accept+reject') },
    { id: 'B-marker', proposer: () => new MarkerProposer() }
  ]
  const results = []
  for (const variant of variants) {
    let accepted = 0
    let rejected = 0
    for (let index = 0; index < files.length; index += 1) {
      const events: WorkflowEvent[] = []
      const workflow = new CalibWorkflow({
        runId: `ab-${variant.id}-${index}`,
        sourcePath: files[index],
        mode: 'eval-p7-ab',
        workDir: path.join(workRoot, `${variant.id}-${index}`),
        maxCues: 40,
        maxChars: 4000,
        proposer: variant.proposer(),
        createPort: port,
        onEvent: (event) => events.push(event)
      })
      const report = await workflow.run()
      accepted += report.changedCues
      rejected += collectRejections(events).length
    }
    results.push({ id: variant.id, accepted, rejected })
  }
  return {
    generatedAt: new Date().toISOString(),
    provider: 'mock',
    note: '无真实 LLM key；A/B 仅比较确定性 mock 提示策略，不用于质量结论。',
    sources: files.length,
    variants: results
  }
}

export function goldenFiles(): string[] {
  return fs
    .readdirSync(GOLDEN)
    // 产物默认落在源目录（<原名>.calib.srt）：评测集只认原始片源，避免作业产物混进来。
    .filter((name) => name.endsWith('.srt') && !name.endsWith('.calib.srt'))
    .sort()
    .map((name) => path.join(GOLDEN, name))
}

/**
 * v3 W8.2：确定性变体生成（4 片）——与 16 片现有 fixtures 合计 20 片源回归。
 * 变体只改容器格式/截取范围，不改时间轴语义；生成过程零随机、可复现。
 */
export function variantFiles(workRoot: string): string[] {
  const dir = path.join(workRoot, 'variants')
  fs.mkdirSync(dir, { recursive: true })
  const read = (name: string): string => fs.readFileSync(path.join(GOLDEN, name), 'utf8')
  const out: string[] = []
  const write = (name: string, text: string): void => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, text, 'utf8')
    out.push(file)
  }
  // 1) CRLF → LF
  write('variant_bi_lf.srt', read('fixture_bi.srt').replace(/\r\n/g, '\n'))
  // 2) 加 BOM
  write('variant_pgr_bom.srt', `﻿${read('mode_pgr.srt')}`)
  // 3) 前 40 cue 截取并重排序号（时间轴/文本逐字保留）
  const blocks = read('mode_ak.srt')
    .replace(/^﻿/, '')
    .split(/\r?\n\r?\n/)
    .filter((block) => block.split(/\r?\n/).filter((line) => line.length > 0).length >= 2)
    .slice(0, 40)
  write(
    'variant_ak_slice40.srt',
    blocks.map((block, index) => [String(index + 1), ...block.split(/\r?\n/).slice(1)].join('\n')).join('\n\n') + '\n'
  )
  // 4) LF → CRLF
  write('variant_zho_crlf.srt', read('mode_zho.srt').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n'))
  return out
}

export function writeRuleCandidates(report: EvalReport, output: string): void {
  const clusters = clusterReasons(report.samples.flatMap((sample) => sample.errors))
  const candidates = clusters.map((cluster) => ({
    id: `candidate-${cluster.reason.toLowerCase().replace(/_/g, '-')}`,
    reason: cluster.reason,
    observed: cluster.count,
    status: 'pending-human-review',
    action: '人工审核后加入 KB 规则；不得自动生效',
    evidence: cluster.sample
  }))
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, `${JSON.stringify({ generatedAt: new Date().toISOString(), candidates }, null, 2)}\n`, 'utf8')
}
