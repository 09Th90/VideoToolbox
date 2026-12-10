// @version 4.22.5

/**
 * 真实 API + 真实字幕的校准执行器（非门禁，人工验收用）。
 *
 * 复刻桌面 Host 的生产链路：AgentProposer（证据工具 + 上下文预算）+ LlmGateway（真实模型）
 * + Python MCP 权威引擎 + CalibWorkflow（分块/校验/提交/快照）。
 *
 * 用法：
 *   npx tsx tools/calib-workflow/real-subtitle-run.ts "D:\path\xxx.zh.srt"
 * 可选：
 *   --out <path>        指定产物路径（默认源文件同目录 <名字>.calib.srt；二校为 .calib2.srt）
 *   --workdir <path>    指定作业目录（默认 userData/calib-jobs/real-r<轮次>-<时间戳>）
 *   --round <1|2>       轮次（2=二校；需同时给 --resume-from）
 *   --resume-from <path> 二校起点（一校产物；不变量仍以第一个参数的原源为准）
 *   --official <path>   可选官方中文参考字幕（二校逐句依据）
 */
import fs from 'node:fs'
import path from 'node:path'
import { AgentProposer, CalibWorkflow, StdioCalibToolPort } from '@vt/calib-workflow'
import { LlmGateway } from '@vt/agent-core'
import { ContextBuilder, SpillStore } from '@vt/calib-context'
import { presetFor } from '@vt/calib-rounds'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DATA_DIR = process.env.VT_DATA_ROOT || path.join(ROOT, 'userData')
const SETTINGS = path.join(DATA_DIR, 'settings.json')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const PY_EXE = process.env.VT_PYTHON_EXE || 'py'
const PY_ARGS = process.env.VT_PYTHON_EXE ? [] : ['-3.12']
const PY_ROOT = process.env.VT_PYTHON_ROOT || path.join(path.dirname(ROOT), '视频工具箱')

const argv = process.argv.slice(2)
const sourceArg = argv.find((value) => !value.startsWith('--'))
const option = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : undefined
}
if (!sourceArg) {
  console.error('用法: npx tsx tools/calib-workflow/real-subtitle-run.ts <原字幕.srt> [--out ...] [--workdir ...] [--round 1|2 --resume-from <一校产物>] [--official <官方中文>]')
  process.exit(2)
}

const sourcePath = path.resolve(sourceArg)
if (!fs.existsSync(sourcePath)) throw new Error(`源字幕不存在：${sourcePath}`)
const roundNo = Math.max(1, Number(option('round') ?? 1))
if (!Number.isFinite(roundNo) || ![1, 2].includes(roundNo)) throw new Error(`轮次只支持 1 或 2：${option('round')}`)
const resumeFromArg = option('resume-from')
const resumeFrom = resumeFromArg ? path.resolve(resumeFromArg) : undefined
if (roundNo === 2 && !resumeFrom) throw new Error('二校必须提供 --resume-from <一校产物>')
if (resumeFrom && !fs.existsSync(resumeFrom)) throw new Error(`二校起点不存在：${resumeFrom}`)
const officialArg = option('official')
const officialPath = officialArg ? path.resolve(officialArg) : undefined
if (officialPath && !fs.existsSync(officialPath)) throw new Error(`官方中文参考不存在：${officialPath}`)

const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) as {
  ai?: { enabled?: boolean; baseUrl?: string; textModel?: string; secret?: string }
}
const ai = settings.ai ?? {}
const baseUrl = (process.env.VT_CALIB_LLM_BASE_URL || ai.baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
const model = (process.env.VT_CALIB_LLM_MODEL || ai.textModel || '').trim()
const apiKey = (process.env.VT_CALIB_LLM_API_KEY || ai.secret || '').trim()
if (ai.enabled === false) throw new Error('设置里 AI 已关闭')
if (!baseUrl || !model || !apiKey) throw new Error('AI 配置不完整（baseUrl / model / secret）')

const preset = presetFor(roundNo === 2 ? 'R2' : 'R1')
const workDir = path.resolve(
  option('workdir') || path.join(DATA_DIR, 'calib-jobs', `real-r${roundNo}-${Date.now()}`)
)
fs.mkdirSync(workDir, { recursive: true })
const outPath = path.resolve(
  option('out') ||
    path.join(
      path.dirname(sourcePath),
      `${path.basename(sourcePath, path.extname(sourcePath))}${roundNo === 2 ? '.calib2' : '.calib'}.srt`
    )
)

const kbCandidates = [
  path.join(DATA_DIR, 'subtitle_learned_kb.json'),
  path.join(PY_ROOT, 'subtitle_learned_kb.json'),
  path.join(ROOT, 'subtitle_learned_kb.json'),
  path.join(DATA_DIR, 'calib_sync_kb_base.json')
]
const pythonEnv: Record<string, string> = {
  VT_PYTHON_ROOT: PY_ROOT,
  VT_CALIB_ENGINE_ROOT: PY_ROOT,
  VT_CALIB_DATA_DIR: DATA_DIR
}
const kb = kbCandidates.find((candidate) => fs.existsSync(candidate))
if (kb && !process.env.VT_CALIB_KB) pythonEnv.VT_CALIB_KB = kb

const gateway = new LlmGateway({
  roles: {
    proposer: {
      baseUrl,
      apiKey,
      model,
      temperature: 0.2,
      maxTokens: 32768,
      timeoutMs: 180000
    }
  }
})
const spill = new SpillStore(workDir)
const port = new StdioCalibToolPort({
  command: PY_EXE,
  args: [...PY_ARGS, SERVER],
  cwd: ROOT,
  env: { ...process.env, ...pythonEnv },
  timeoutMs: 60000
})
const proposer = new AgentProposer({
  gateway,
  port,
  style: preset.validationPolicy.style,
  evidenceTools: [...preset.toolAllowlist],
  evidencePreflight: true,
  maxTurns: preset.budget.maxTurns,
  maxToolCalls: preset.budget.maxToolCalls,
  budgetMs: preset.budget.budgetMs,
  spill,
  contextBuilder: new ContextBuilder({ windowTokens: 128_000, spill })
})

const startedAt = Date.now()
console.log(JSON.stringify({
  event: 'run.config',
  sourcePath,
  outPath,
  workDir,
  roundNo,
  ...(resumeFrom ? { resumeFrom } : {}),
  ...(officialPath ? { officialPath } : {}),
  model,
  baseUrl,
  style: preset.validationPolicy.style,
  maxCues: preset.chunkPolicy.maxCues,
  maxTurns: preset.budget.maxTurns
}))

const workflow = new CalibWorkflow({
  runId: `real-${Date.now()}`,
  sourcePath,
  mode: 'bi',
  workDir,
  outPath,
  maxCues: preset.chunkPolicy.maxCues,
  maxChars: preset.chunkPolicy.maxChars,
  maxRounds: preset.feedbackPolicy.maxRounds,
  adjudication: preset.validationPolicy.adjudication === 'soft',
  maxOverridesPerChunk: preset.validationPolicy.maxOverridesPerChunk,
  memoryPath: path.join(DATA_DIR, 'calib-memory.jsonl'),
  engine: 'delegate',
  sessionStyle: preset.validationPolicy.style,
  roundNo,
  ...(resumeFrom ? { resumeFrom } : {}),
  ...(officialPath ? { officialPath } : {}),
  consistency: preset.validationPolicy.consistency,
  proposer,
  createPort: () => port,
  sediment: roundNo !== 3,
  onEvent: (event) => {
    if (event.type === 'state.entered' && event.state === 'PREPARE') {
      process.stdout.write(`[prepare] ${event.chunkId}\n`)
    } else if (event.type === 'step.finished' && event.state === 'PROPOSE') {
      const data = event.data as { changes?: unknown[]; round?: number; skipped?: boolean; reason?: string }
      process.stdout.write(
        data.skipped
          ? `[propose.skip] ${event.chunkId} ${data.reason ?? ''}\n`
          : `[propose] ${event.chunkId} round=${data.round} changes=${data.changes?.length ?? 0}\n`
      )
    } else if (event.type === 'step.finished' && event.state === 'VALIDATE') {
      const data = event.data as { ok?: boolean; errors?: string[] }
      if (!data.ok) process.stdout.write(`[validate.fail] ${event.chunkId}: ${(data.errors ?? []).join(' | ')}\n`)
    } else if (event.type === 'step.finished' && event.state === 'COMMIT') {
      process.stdout.write(`[commit] ${event.chunkId}\n`)
    } else if (event.type === 'validation.adjudicated') {
      const data = event.data as { decision?: string; accepted?: unknown[]; reason?: string }
      process.stdout.write(
        `[adjudicate] ${event.chunkId} decision=${data.decision} accepted=${data.accepted?.length ?? 0}${data.reason ? ` reason=${data.reason}` : ''}\n`
      )
    } else if (event.type === 'chunk.skipped') {
      process.stdout.write(`[chunk.skipped] ${event.chunkId} ${(event.data as { reason?: string })?.reason ?? ''}\n`)
    } else if (event.type === 'run.finished') {
      process.stdout.write('[run.finished]\n')
    }
  }
})

async function main(): Promise<void> {
  const report = await workflow.run()
  console.log(JSON.stringify({
    event: 'report',
    outputPath: report.outputPath,
    cueCount: report.cueCount,
    chunkCount: report.chunkCount,
    committedChunks: report.committedChunks,
    changedCues: report.changedCues,
    skippedChunks: report.skippedChunks ?? [],
    adjudications: report.adjudications ?? [],
    verify: report.verify,
    invariants: report.invariants,
    usage: report.usage ?? null,
    durationMs: Date.now() - startedAt
  }, null, 2))
  if (!report.verify.ok) process.exitCode = 1
}

main().catch((error) => {
  console.error('REAL_SUBTITLE_RUN_FAILED:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
