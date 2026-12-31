/**
 * Hermes 后端真实链路执行器（非门禁，人工验收/对照用）。
 *
 * 走常驻 `hermes gateway run` + `/api/ws`（HermesGatewayClient）+ HermesProposer，
 * 其余（Python MCP 引擎、分块、校验、提交、定稿、verify）与生产链路一致。
 *
 * 用法：
 *   npx tsx tools/calib-workflow/hermes-subtitle-run.ts "<源字幕.srt>" [--out <path>] [--workdir <dir>]
 *     [--hermes-exe <hermes.exe>] [--preset <hermes-preset/vt-calib>] [--concurrency <n>] [--reasoning <low|medium|high|xhigh|max>]
 *
 * 环境变量：
 *   VT_CALIB_HERMES_EXE / VT_HERMES_EXE   hermes 可执行文件（缺省 PATH 中的 hermes）
 *   VT_CALIB_HERMES_PRESET                预置包目录（缺省 <repo>/hermes-preset/vt-calib）
 */
import fs from 'node:fs'
import path from 'node:path'
import { CalibWorkflow, HermesGatewayClient, HermesProposer, StdioCalibToolPort } from '@vt/calib/workflow'
import { presetFor } from '@vt/calib/rounds'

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
  console.error('用法: npx tsx tools/calib-workflow/hermes-subtitle-run.ts <原字幕.srt> [--out ...] [--workdir ...] [--hermes-exe ...] [--preset ...] [--concurrency N] [--reasoning LEVEL]')
  process.exit(2)
}

const sourcePath = path.resolve(sourceArg)
if (!fs.existsSync(sourcePath)) throw new Error(`源字幕不存在：${sourcePath}`)

const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) as {
  ai?: { enabled?: boolean; baseUrl?: string; textModel?: string; secret?: string }
  calib?: { reasoningEffort?: string }
}
const ai = settings.ai ?? {}
const baseUrl = (process.env.VT_CALIB_LLM_BASE_URL || ai.baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
const model = (process.env.VT_CALIB_LLM_MODEL || ai.textModel || '').trim()
const apiKey = (process.env.VT_CALIB_LLM_API_KEY || ai.secret || '').trim()
if (ai.enabled === false) throw new Error('设置里 AI 已关闭')
if (!baseUrl || !model || !apiKey) throw new Error('AI 配置不完整（baseUrl / model / secret）')

const preset = presetFor('R1')
const workDir = path.resolve(option('workdir') || path.join(DATA_DIR, 'calib-jobs', `hermes-${Date.now()}`))
fs.mkdirSync(workDir, { recursive: true })
const outPath = path.resolve(
  option('out') || path.join(path.dirname(sourcePath), `${path.basename(sourcePath, path.extname(sourcePath))}.hermes.calib.srt`)
)
const concurrency = Math.max(1, Math.min(8, Math.floor(Number(option('concurrency') || process.env.VT_CALIB_CHUNK_CONCURRENCY || 1))))
const hermesExe = option('hermes-exe') || process.env.VT_CALIB_HERMES_EXE || process.env.VT_HERMES_EXE || 'hermes'
const presetDir = path.resolve(option('preset') || process.env.VT_CALIB_HERMES_PRESET || path.join(ROOT, 'hermes-preset', 'vt-calib'))
const reasoningEffort = option('reasoning') || settings.calib?.reasoningEffort || 'medium'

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

const enginePort = new StdioCalibToolPort({
  command: PY_EXE,
  args: [...PY_ARGS, SERVER],
  cwd: ROOT,
  env: { ...process.env, ...pythonEnv },
  timeoutMs: 60000
})
const client = new HermesGatewayClient({
  hermesExe,
  presetDir,
  cwd: workDir,
  python: { exe: PY_EXE, ...(PY_ARGS.length ? { argsPrefix: PY_ARGS } : {}), serverPath: SERVER, cwd: ROOT, env: pythonEnv },
  model: { baseUrl, model, apiKey, reasoningEffort },
  exposeTools: ['kb_lookup', 'web_search', 'web_fetch'],
  turnTimeoutMs: Math.max(preset.budget.budgetMs, 240000),
  log: (line) => process.stderr.write(`${line}\n`)
})
const proposers: HermesProposer[] = []
const debugPath = process.env.VT_CALIB_HERMES_DEBUG === '1' ? path.join(workDir, 'hermes-debug.jsonl') : null
const createProposer = (): HermesProposer => {
  const proposer = new HermesProposer({
    client,
    style: preset.validationPolicy.style,
    turnTimeoutMs: Math.max(preset.budget.budgetMs, 240000),
    ...(debugPath
      ? {
          debug: (event) => {
            fs.appendFileSync(debugPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, 'utf8')
          }
        }
      : {})
  })
  proposers.push(proposer)
  return proposer
}
const first = createProposer()

const startedAt = Date.now()
console.log(JSON.stringify({
  event: 'run.config',
  backend: 'hermes',
  hermesExe,
  presetDir,
  sourcePath,
  outPath,
  workDir,
  model,
  reasoningEffort,
  concurrency,
  style: preset.validationPolicy.style
}))

const workflow = new CalibWorkflow({
  runId: `hermes-real-${Date.now()}`,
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
  roundNo: 1,
  consistency: preset.validationPolicy.consistency,
  proposer: first,
  createProposer,
  chunkConcurrency: concurrency,
  createPort: () => enginePort,
  sediment: true,
  onEvent: (event) => {
    if (event.type === 'state.entered' && event.state) {
      process.stdout.write(`[state] ${event.state}${event.chunkId ? ` ${event.chunkId}` : ''}\n`)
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
      process.stdout.write(`[adjudicate] ${event.chunkId} decision=${data.decision} accepted=${data.accepted?.length ?? 0}\n`)
    } else if (event.type === 'run.finished') {
      process.stdout.write('[run.finished]\n')
    }
  }
})

async function main(): Promise<void> {
  try {
    const report = await workflow.run()
    const combined = proposers.reduce(
      (acc, item) => {
        const usage = item.usage().llm?.proposer
        if (usage) {
          acc.requests += usage.requests
          acc.promptTokens += usage.promptTokens
          acc.completionTokens += usage.completionTokens
          acc.cachedPromptTokens += usage.cachedPromptTokens ?? 0
          acc.errors += usage.errors
          acc.toolCalls += item.usage().toolCalls
        }
        return acc
      },
      { requests: 0, promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0, errors: 0, toolCalls: 0 }
    )
    console.log(JSON.stringify({
      event: 'report',
      backend: 'hermes',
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
      hermesUsage: combined,
      durationMs: Date.now() - startedAt
    }, null, 2))
    if (!report.verify.ok) process.exitCode = 1
  } finally {
    await Promise.all(proposers.map((item) => item.close().catch(() => undefined)))
    await client.shutdown().catch(() => undefined)
    await enginePort.close().catch(() => undefined)
  }
}

main().catch((error) => {
  console.error('HERMES_SUBTITLE_RUN_FAILED:', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
