/**
 * 字幕校准作业调度器：驱动常驻内置原版 Hermes-Agent 内核（AIAgent.run_conversation）。
 *
 * 解耦与边界：
 *  - 主进程只负责任务参数组装、MCP/预设/vendor 组件预检、进度事件转发与收尾报告；不拦截模型工具决策。
 *  - 与内核通过 bridge/kernel_host.py（双单向管道 NDJSON）解耦；worker 常驻复用，跨作业记忆/技能自然累积。
 *  - 同时只允许一个校准作业；取消走 agent.hard_interrupt，超时未退出由看门狗强杀进程树并自动恢复可用。
 */
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  HermesCalibEvent as CalibEvent,
  HermesJobDoneInfo as JobDoneInfo,
  HermesJobStatus as JobStatus,
  HermesLogTone as LogTone,
  HermesSettingsSnapshot as Settings,
  HermesStartOptions as CalibStartOptions,
  HermesTokenUsage as TokenUsage
} from './hermes-types'
import { calibStyleToHermes } from '../../shared/settings-schema'
import { validateCalibStart } from '../../shared/calib-preflight'
import { KernelBridgeClient } from './hermes-kernel/client'
import { assertKernelComponents, resolveHermesPaths, resolveKernelPythonExe, resolvePythonExe } from './hermes-probe'
import { writeChangeReport } from './srt-tools'

export interface JobRuntime {
  jobId: string
  jobDir: string
  src: string
  outPath: string
  modeKey: string
  options: CalibStartOptions
  status: JobStatus
  startedAt: number
  endedAt?: number
  controller: AbortController
  cancelled: boolean
  tokens?: TokenUsage
  summary?: string
  totalCues?: number
  changedCues?: number
  verified?: boolean
  reportPath?: string
  planTotal?: number
  committed?: number
  toolCallCount: number
  toolNames: Set<string>
  mcpCalibToolCount?: number
  lastProgress?: number
  lastStatusText?: string
  stageText?: string
  errorMessage?: string
  reasoningKey?: string
  reasoningBlockText?: string
  reasoningSeq?: number
  mediaPath?: string
}

const TOOL_PREFIX = 'mcp__vt_calib__'
const VIDEO_EXTS = ['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi', '.ts', '.flv', '.wmv']
const AUDIO_EXTS = ['.mp3', '.m4a', '.wav', '.flac', '.aac', '.ogg', '.opus']

export function findCompanionMedia(srcPath: string): string | null {
  try {
    const dir = path.dirname(srcPath)
    const stem = path.basename(srcPath).replace(/\.[^.]+$/, '').toLowerCase()
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile())
    const mediaFiles = entries
      .map((entry) => entry.name)
      .filter((name) => [...VIDEO_EXTS, ...AUDIO_EXTS].includes(path.extname(name).toLowerCase()))
    const exact = mediaFiles.filter((name) => path.parse(name).name.toLowerCase() === stem)
    const pick = (names: string[]): string | null => {
      if (names.length === 0) return null
      const rank = (name: string): number => {
        const ext = path.extname(name).toLowerCase()
        const v = VIDEO_EXTS.indexOf(ext)
        if (v >= 0) return v
        return VIDEO_EXTS.length + AUDIO_EXTS.indexOf(ext)
      }
      const sorted = [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      return path.join(dir, sorted[0])
    }
    if (exact.length > 0) return pick(exact)
    if (mediaFiles.length === 1) return pick(mediaFiles)
    return null
  } catch {
    return null
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function fmtTime(d = new Date()): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

function makeJobId(): string {
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  return `${stamp}-${randomBytes(2).toString('hex')}`
}

/** 已完成作业在内存里的最大保留条数（超出时从最旧开始淘汰，running 永不淘汰）。 */
export const MAX_RETAINED_FINISHED_JOBS = 20

/** 只淘汰已完成/失败/取消的旧作业记录；Map 插入顺序即创建顺序，最后一条（当前展示）始终保留。 */
export function pruneFinishedJobs<T extends { jobId: string; status: string }>(
  jobs: Map<string, T>,
  limit: number = MAX_RETAINED_FINISHED_JOBS
): void {
  const finished = [...jobs.values()].filter((job) => job.status !== 'running')
  const excess = finished.length - Math.max(1, limit)
  if (excess <= 0) return
  for (const job of finished.slice(0, excess)) jobs.delete(job.jobId)
}

/**
 * 内核 init 参数（纯函数，可单测）：AI / 校准 / 集群 / MCP 全部由 settings 快照派生。
 */
export function buildKernelInitParams(settings: Settings, root: string): Record<string, unknown> {
  const paths = resolveHermesPaths(root)
  const mcpPython = resolvePythonExe(root) ?? path.join(root, 'engine', 'tools', 'python', 'python.exe')
  const clusterModels = (settings.calib.clusterModels ?? []).map((m) => m.trim()).filter(Boolean)
  return {
    ai: {
      baseUrl: settings.ai.baseUrl.trim(),
      key: settings.ai.key.trim(),
      textModel: settings.ai.textModel.trim()
    },
    calib: {
      reasoningEffort: settings.calib.reasoningEffort.trim() || 'high',
      webEnabled: settings.calib.webEnabled,
      clusterEnabled: Boolean(settings.calib.clusterEnabled) && clusterModels.length > 0,
      clusterModels
    },
    hermes: {
      backgroundReview: settings.hermes.backgroundReview !== false
    },
    mcp: {
      pythonExe: mcpPython,
      serverPath: paths.serverPath,
      engineDir: paths.engineDir,
      dataDir: path.join(root, 'data')
    }
  }
}

export function shortToolName(name: string): string {
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name
}

export function briefInput(input: unknown, max = 96): string {
  if (!input || typeof input !== 'object') return ''
  const obj = input as Record<string, unknown>
  const skip = new Set(['changes', 'validationToken', 'idempotencyKey', 'expectedStateToken', 'baseRevision'])
  const parts: string[] = []
  for (const [k, v] of Object.entries(obj)) {
    if (skip.has(k) || v === undefined || v === null) continue
    let text: string
    if (typeof v === 'string') text = v
    else if (Array.isArray(v)) text = `[${v.length} 项]`
    else text = JSON.stringify(v)
    parts.push(`${k}=${text.length > 60 ? text.slice(0, 60) + '…' : text}`)
  }
  const joined = parts.join(', ')
  return joined.length > max ? joined.slice(0, max) + '…' : joined
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

export interface ParsedToolOutput {
  structured: Record<string, unknown> | null
  note: string
}

/** 稳健解析 Hermes 工具回包（字符串 JSON / {content:[{text}]} / structuredContent / {result:"..."} / 直接对象） */
export function parseToolOutput(output: unknown): ParsedToolOutput {
  const unwrap = (val: unknown, depth = 0): Record<string, unknown> | null => {
    if (depth > 4) return null
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>
      if (obj.structuredContent && typeof obj.structuredContent === 'object') {
        const sc = obj.structuredContent as Record<string, unknown>
        if (sc.data && typeof sc.data === 'object') return { ...(sc.data as Record<string, unknown>), __isError: Boolean(sc.ok === false || obj.isError) }
        return { ...sc, __isError: Boolean(sc.ok === false || obj.isError) }
      }
      if (Array.isArray(obj.content) && obj.content.length > 0) {
        const first = obj.content[0] as Record<string, unknown> | undefined
        if (first && typeof first.text === 'string') return unwrap(first.text, depth + 1)
      }
      if (typeof obj.result === 'string') {
        const inner = unwrap(obj.result, depth + 1)
        return inner
      }
      if (obj.data && typeof obj.data === 'object' && ('ok' in obj || 'success' in obj || 'isError' in obj)) {
        return { ...(obj.data as Record<string, unknown>), __isError: Boolean(obj.isError || obj.ok === false) }
      }
      return obj
    }
    if (typeof val === 'string' && val.trim().startsWith('{')) {
      try { return unwrap(JSON.parse(val), depth + 1) } catch { return null }
    }
    return null
  }

  const structured = unwrap(output)
  if (structured) {
    const note =
      typeof structured.message === 'string' ? clip(structured.message, 140)
        : typeof structured.summary === 'string' ? clip(structured.summary, 140)
          : ''
    return { structured, note }
  }
  if (typeof output === 'string') return { structured: null, note: clip(output, 160) }
  return { structured: null, note: '' }
}

function mapTokens(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as Record<string, unknown>
  const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined)
  return {
    input: num(t.input_tokens) ?? num(t.input),
    output: num(t.output_tokens) ?? num(t.output),
    total: num(t.total_tokens) ?? num(t.total),
    cacheRead: num(t.cache_read_tokens) ?? num(t.cache_read) ?? num(t.cacheRead)
  }
}

/** 作业参数提示：给全任务上下文与路径参数，推荐流程在 calib-subtitle 技能中（参考建议，不额外强制工具调用） */
export function buildCalibPrompt(
  jobDir: string,
  src: string,
  outPath: string,
  opts: CalibStartOptions,
  settings: Settings,
  mediaPath?: string | null
): string {
  const pass = opts.pass === 2 ? 2 : 1
  const mediaOn = opts.mediaEnabled ?? settings.calib.mediaEnabled ?? false
  const clusterOn = opts.clusterEnabled ?? settings.calib.clusterEnabled ?? false
  const clusterModels = settings.calib.clusterModels ?? []
  const fixEnText = opts.fixEn
    ? '修正英文/参考行（fixEn）开启'
    : '不改英文参考行（fixEn 关闭；工具结构校验默认要求英文参考行保持不变）'
  const reportText = opts.report
    ? '生成改动对照报告（宿主会在作业结束后按源文件/输出文件自动生成 .report.md，无需你写报告文件）'
    : '不生成改动对照报告'
  const statsText = opts.statsOnly
    ? '仅统计、不写最终产物（statsOnly：宿主会在收尾时删除输出文件，只保留统计与摘要）'
    : '正常输出校准稿'
  const preset = pass === 2
    ? [
        '请完成一次字幕二校作业（输入为一校产物）。',
        '',
        '校准要求：',
        '- 对已有翻译内容进行二次校准：以官方中文版本为依据，结合上下文逐句核查是否存在中文名词漏校或漏译的情况。',
        '- 仅调整文字内容，严格保持时间轴和原有格式不变。',
        '- 若单次无法完整读取，则拆分为多段分别处理，最终合并为完整的校准结果，确保整体一致且不遗漏任何片段。',
        '- 基于已识别的改动同步优化校准库，将检索到的 wiki 内容写入知识库（双库读写工具可用 kb_lookup / wiki_search / wiki_get / calib_kb_candidates / calib_kb_promote / wiki_upsert 等，可按需使用）。'
      ]
    : [
        '请完成一次字幕校准作业（一校）。',
        '',
        '校准要求：',
        '- 按人工精校标准对已翻译字幕内容进行精确校准。',
        '- 以官方中文版本为依据，结合上下文逐句核查是否存在中文名词漏校或漏译的情况；对中文名词进行精确翻译，再优化中文的上下文。',
        '- 知识库和校准库仅供参考；核对名词时可直接检索游戏 wiki 或官方内容，不需要运行脚本。',
        '- 只调整文字内容，不允许对时间轴、序号、空行、换行等原有结构做任何改变。'
      ]
  const mediaText = mediaOn
    ? mediaPath
      ? `已开启，源媒体（mediaPath）：${mediaPath}；需要听音或看画面时可按需使用 media_audio_evidence / media_frame_evidence（只读证据），在 calib_session_open 时带上 mediaPath`
      : '已开启，但未在字幕同目录找到同名源媒体，音画证据不可用'
    : '关闭'
  const clusterText = clusterOn
    ? `已开启（参考模型 ${clusterModels.length} 个：${clusterModels.join('、')}；聚合模型 ${settings.ai.textModel}）`
    : '关闭'
  return [
    ...preset,
    '',
    `- 源字幕文件（sourcePath）：${src}`,
    `- 片源模式（mode）：${opts.modeKey}`,
    `- 工作目录（workDir）：${jobDir}`,
    `- 输出路径（outPath）：${outPath}`,
    `- 分块预算建议：maxCues=${settings.calib.chunkCues}, maxChars=${settings.calib.maxChars}`,
    `- 校准风格（style）：${calibStyleToHermes(settings.calib.style)}`,
    `- 选项：${fixEnText}；${reportText}；${statsText}`,
    `- 音画证据：${mediaText}`,
    `- 集群模式：${clusterText}`,
    '',
    '校准工具在命名空间 mcp__vt_calib__* 下（共 31 个），技能 calib-subtitle 里有工作流与入参格式参考，可按需参考。'
  ].join('\n')
}

const CANCEL_WATCHDOG_MS = 45000
const KERNEL_BUSY_RETRY_MS = 250
const KERNEL_BUSY_MAX_RETRIES = 40

/** 内核返回的「已有校准作业正在运行」属于上一作业尚未完全释放槽位的瞬时冲突。 */
export function isKernelBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes('已有校准作业正在运行')
}

/**
 * 内核 run_job 的 busy 瞬时冲突自动重试：正常情况下内核先释放作业槽位再回包，
 * 这里为取消/进程退出/残留孤儿等边界兜底，最多约 10 秒；用户取消时立即停止等待。
 */
export async function retryKernelRunJob<T>(
  run: () => Promise<T>,
  opts: {
    maxRetries?: number
    delayMs?: number
    cancelled?: () => boolean
    onBusy?: (attempt: number) => void
  } = {}
): Promise<T> {
  const maxRetries = opts.maxRetries ?? KERNEL_BUSY_MAX_RETRIES
  const delayMs = opts.delayMs ?? KERNEL_BUSY_RETRY_MS
  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (attempt > 0 && opts.cancelled?.()) throw new Error('作业已取消')
    try {
      return await run()
    } catch (error) {
      if (!isKernelBusyError(error) || attempt >= maxRetries) throw error
      if (opts.cancelled?.()) throw new Error('作业已取消')
      lastError = error
      if (attempt === 0) opts.onBusy?.(attempt + 1)
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? '内置内核繁忙'))
}

export class HermesRunner {
  private readonly jobs = new Map<string, JobRuntime>()
  private kernel: KernelBridgeClient | null = null
  private activeJob: JobRuntime | null = null
  private readonly eventStreams = new Map<string, fs.WriteStream>()

  constructor(
    private readonly root: string,
    private readonly emit: (ev: CalibEvent) => void
  ) {}

  private kernelHomeDir(): string {
    return path.join(this.root, 'userData', 'hermes-home')
  }

  getKernelRuntimeInfo(): { running: boolean; initialized: boolean } {
    return {
      running: this.kernel?.isRunning ?? false,
      initialized: this.kernel?.isInitialized ?? false
    }
  }

  private kernelClient(): KernelBridgeClient {
    if (this.kernel) return this.kernel
    const paths = resolveHermesPaths(this.root)
    const kernelPython = resolveKernelPythonExe(this.root) ?? undefined
    this.kernel = new KernelBridgeClient({
      root: this.root,
      vendorDir: paths.vendorDir,
      hermesHome: paths.hermesHome,
      presetDir: paths.presetDir,
      bridgeScript: paths.bridgeScript,
      ...(kernelPython ? { pythonExe: kernelPython } : {}),
      onEvent: (msg) => this.handleBridgeEvent(msg),
      onLog: (entry) => {
        const job = this.activeJob
        if (!job) return
        if (entry.tag === 'stderr') {
          this.writeStream(job.jobId, `[stderr] ${entry.text}\n`)
          // 桥接异常/错误行透出到作业日志（不刷屏普通 debug 日志）
          if (/Traceback|Error|Exception|失败|exception/.test(entry.text) && !/checkpoint|init-timeline/.test(entry.text)) {
            this.log(job, clip(entry.text, 220), 'warn')
          }
        }
      },
      onExit: () => {
        // 崩溃后下一次作业会自动重建 worker 并重新 init（KernelBridgeClient.start 惰性拉起）
        const job = this.activeJob
        if (job && job.status === 'running' && !job.cancelled) {
          this.log(job, '内置内核进程异常退出，正在收尾本轮作业…', 'warn')
        }
      }
    })
    return this.kernel
  }

  private kernelInitParams(settings: Settings): Record<string, unknown> {
    return buildKernelInitParams(settings, this.root)
  }

  async warmupKernel(settings: Settings): Promise<Record<string, unknown>> {
    assertKernelComponents(this.root, settings)
    if (!settings.ai.baseUrl.trim() || !settings.ai.textModel.trim() || !settings.ai.key.trim()) {
      throw new Error('AI 接口地址 / 模型名 / 密钥未配置完整，无法初始化内核')
    }
    const client = this.kernelClient()
    return client.init(this.kernelInitParams(settings))
  }

  preflight(opts: CalibStartOptions, settings: Settings): { kernelPythonExe: string; mcpPythonExe: string } {
    const py = assertKernelComponents(this.root, settings)
    if (!opts.src || !fs.existsSync(opts.src)) {
      throw new Error(`源字幕文件不存在：${opts.src || '（未选择）'}`)
    }
    // 与渲染层按钮状态共用同一套开始前校验规则（src 存在性/内核组件由主进程单独负责）
    const reason = validateCalibStart({
      src: opts.src,
      out: opts.out,
      ai: {
        enabled: settings.ai.enabled !== false,
        baseUrl: settings.ai.baseUrl,
        textModel: settings.ai.textModel,
        keyConfigured: Boolean(settings.ai.key.trim())
      },
      calib: {
        clusterEnabled: opts.clusterEnabled ?? settings.calib.clusterEnabled,
        clusterModels: settings.calib.clusterModels ?? []
      }
    })
    if (reason) throw new Error(reason)
    return py
  }

  start(opts: CalibStartOptions, settings: Settings): { jobId: string; outPath: string } {
    this.preflight(opts, settings)
    const running = [...this.jobs.values()].some((j) => j.status === 'running')
    if (running) {
      throw new Error('已有校准作业正在运行，请等待其完成或先取消当前作业')
    }

    const jobId = makeJobId()
    pruneFinishedJobs(this.jobs)
    const jobDir = path.join(this.root, 'userData', 'calib-jobs', jobId)
    const pass = opts.pass === 2 ? 2 : 1
    const stem = path.basename(opts.src).replace(/\.[^.]+$/, '')
    const defaultOutName = pass === 2 ? `${stem}.pass2.srt` : `${stem}.calib.srt`
    const outPath = opts.out && opts.out.trim() ? path.resolve(opts.out.trim()) : path.join(jobDir, defaultOutName)
    if (opts.out && opts.out.trim()) {
      const rawOut = opts.out.trim()
      if (!path.isAbsolute(rawOut)) {
        throw new Error(`输出路径必须是绝对路径：${rawOut}`)
      }
      if (path.extname(outPath).toLowerCase() !== '.srt') {
        throw new Error(`输出路径必须是 .srt 文件：${outPath}`)
      }
      const outDir = path.dirname(outPath)
      if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
        throw new Error(`输出目录不存在：${outDir}`)
      }
      if (outPath.toLowerCase() === path.resolve(opts.src).toLowerCase()) {
        throw new Error('输出路径不能与源字幕相同，请另选输出文件名')
      }
    }
    fs.mkdirSync(jobDir, { recursive: true })

    const mediaEnabled = opts.mediaEnabled ?? settings.calib.mediaEnabled ?? false
    const clusterEnabled = opts.clusterEnabled ?? settings.calib.clusterEnabled ?? false
    const clusterModels = settings.calib.clusterModels ?? []
    const mediaPath = mediaEnabled
      ? (opts.mediaPath && fs.existsSync(opts.mediaPath) ? opts.mediaPath : findCompanionMedia(opts.src))
      : null
    const prompt = buildCalibPrompt(jobDir, opts.src, outPath, opts, settings, mediaPath)
    fs.writeFileSync(path.join(jobDir, 'task-prompt.txt'), prompt, 'utf8')

    const job: JobRuntime = {
      jobId,
      jobDir,
      src: opts.src,
      outPath,
      modeKey: opts.modeKey,
      options: { ...opts, pass, mediaEnabled, clusterEnabled },
      status: 'running',
      startedAt: Date.now(),
      controller: new AbortController(),
      cancelled: false,
      toolCallCount: 0,
      toolNames: new Set<string>(),
      mediaPath: mediaPath ?? undefined
    }
    this.jobs.set(jobId, job)
    this.activeJob = job
    if (mediaEnabled) {
      if (mediaPath) this.log(job, `音画证据：已绑定源媒体 ${mediaPath}`, 'info')
      else this.log(job, '音画证据已开启，但未在字幕同目录找到同名源媒体，本轮仅做文本校准', 'warn')
    }
    if (clusterEnabled) {
      this.log(job, `集群模式：MoA 参考模型 ${clusterModels.length} 个（${clusterModels.join('、')}），聚合模型 ${settings.ai.textModel}`, 'info')
    }

    const stream = fs.createWriteStream(path.join(jobDir, 'events.jsonl'), { encoding: 'utf8' })
    this.eventStreams.set(jobId, stream)

    setImmediate(() => {
      void this.runBuiltinJob(job, settings, prompt)
    })
    return { jobId, outPath }
  }

  private writeStream(jobId: string, line: string): void {
    const s = this.eventStreams.get(jobId)
    try { s?.write(line) } catch { /* ignore */ }
  }

  private closeStreams(jobId: string): void {
    const s = this.eventStreams.get(jobId)
    if (s) {
      try { s.end() } catch { /* ignore */ }
      this.eventStreams.delete(jobId)
    }
  }

  private async runBuiltinJob(job: JobRuntime, settings: Settings, prompt: string): Promise<void> {
    const client = this.kernelClient()
    let cancelWatchdog: NodeJS.Timeout | null = null

    try {
      const passLabel = job.options.pass === 2 ? '二校' : '一校'
      this.log(job, `启动常驻内置 Hermes-Agent 内核：模型 ${settings.ai.textModel}，强度 ${settings.calib.reasoningEffort}，模式 ${job.modeKey}，轮次 ${passLabel}`, 'info')
      this.stage(job, '内置 Hermes 内核初始化…', 3)

      await client.init(this.kernelInitParams(settings), 180000)
      if (job.cancelled || job.status !== 'running') {
        this.finish(job, 'cancelled', '已取消本轮校准')
        return
      }

      // 把取消与后续请求绑定到当前作业上下文（取消看门狗防硬卡死）
      this.activeJob = job
      job.controller.signal.addEventListener('abort', () => {
        cancelWatchdog = setTimeout(() => {
          if (job.status === 'running') {
            this.log(job, '取消后 45s 内核仍未退出，强杀内核进程树并自动恢复', 'warn')
            client.killTree()
          }
        }, CANCEL_WATCHDOG_MS)
        cancelWatchdog.unref?.()
      }, { once: true })

      this.stage(job, '模型主导校准中…', 6)
      const res = await retryKernelRunJob(
        () =>
          client.runJob({
            jobId: job.jobId,
            prompt,
            sourcePath: job.src,
            mode: job.modeKey,
            workDir: job.jobDir,
            outPath: job.outPath,
            runtimeConfig: this.kernelInitParams(settings)
          }),
        {
          cancelled: () => job.cancelled || job.status !== 'running',
          onBusy: () => this.log(job, '内核刚结束上一作业，等待其释放后自动继续本轮校准…', 'warn')
        }
      )
      if (cancelWatchdog) clearTimeout(cancelWatchdog)

      if (job.status !== 'running') return
      if (job.cancelled || res.interrupted) {
        if (job.cancelled) {
          this.finish(job, 'cancelled', '已取消本轮校准')
        } else {
          this.finish(job, 'failed', `内核提前中断：${String(res.turnExitReason || 'interrupted')}（${String(res.error || '无详情')}）`)
        }
        return
      }

      this.finishKernelResult(job, res)
    } catch (err) {
      if (cancelWatchdog) clearTimeout(cancelWatchdog)
      if (job.status !== 'running') return
      if (!job.cancelled) {
        // 作业异常/超时：先请求内核取消该作业；取消被拒或调用抛错则强杀进程树并重建客户端，
        // 避免孤儿作业继续跑、与下一个作业并发竞争同一常驻 worker。
        let cancelled = false
        try {
          cancelled = (await client.cancel(job.jobId)) === true
        } catch {
          cancelled = false
        }
        if (!cancelled) {
          this.log(job, '作业异常后无法取消内核作业，强制终止内核进程树', 'warn')
          try {
            client.killTree()
          } catch {
            /* ignore */
          }
          if (this.kernel === client) this.kernel = null
        }
      }
      if (job.cancelled) {
        this.finish(job, 'cancelled', '已取消本轮校准')
      } else {
        this.finish(job, 'failed', `内置 Hermes 内核异常：${(err as Error).message}`)
      }
    } finally {
      this.closeStreams(job.jobId)
      if (this.activeJob?.jobId === job.jobId) this.activeJob = null
    }
  }

  private finishKernelResult(job: JobRuntime, res: Record<string, unknown>): void {
    job.tokens = mapTokens(res.tokens)
    if (typeof res.finalResponse === 'string') job.summary = res.finalResponse.trim()

    if (res.failed || res.error) {
      this.finish(job, 'failed', `模型回合失败：${clip(String(res.error || res.turnExitReason || '未知错误'), 300)}`)
      return
    }

    const exists = fs.existsSync(job.outPath)
    if (!job.options.statsOnly && !exists) {
      this.finish(
        job,
        'failed',
        `校准循环正常结束，但没有生成输出文件：${job.outPath}${job.summary ? `（摘要：${clip(job.summary, 200)}）` : ''}`
      )
      return
    }

    if (job.options.report && exists) {
      try {
        const reportPath = job.outPath.replace(/\.srt$/i, '') + '.report.md'
        const changed = writeChangeReport(job.src, job.outPath, reportPath)
        job.reportPath = reportPath
        if (typeof job.changedCues !== 'number') job.changedCues = changed
        this.log(job, `改动对照报告：${reportPath}（改动 ${changed} 条）`, 'ok')
      } catch (err) {
        this.log(job, `生成改动对照报告失败：${(err as Error).message}`, 'warn')
      }
    }

    if (job.options.statsOnly && exists) {
      try {
        fs.rmSync(job.outPath, { force: true })
        this.log(job, 'statsOnly：已删除输出文件，只保留统计与摘要', 'info')
      } catch {
        // ignore
      }
    }

    const libAfter = (res.libraryAfter ?? {}) as Record<string, unknown>
    const soul = res.soulLoaded ? '已注入' : '未检出'
    const skill = res.skillPreloaded ? '已预载' : '未检出'
    const wikiPages = typeof libAfter.wikiPages === 'number' ? `${libAfter.wikiPages} 篇` : '—'
    this.log(
      job,
      `自进化状态：SOUL ${soul}，calib-subtitle 技能 ${skill}，库提示已进系统提示=${res.libraryInPrompt ? '是' : '否'}，后台复盘等待 ${Math.round(Number(res.reviewWaitedMs || 0))}ms，知识库 ${wikiPages}，curator 执行=${Boolean(res.curatorRan)}`,
      'dim'
    )
    this.finish(job, 'done')
  }

  private finish(job: JobRuntime, status: JobStatus, message?: string): void {
    if (job.status !== 'running') return
    job.status = status
    job.endedAt = Date.now()
    if (status === 'failed') job.errorMessage = message ?? '内置 Hermes 内核校准失败'
    else if (status === 'cancelled') job.errorMessage = message ?? '已取消'
    else if (status === 'done') job.errorMessage = undefined
    const durationMs = job.endedAt - job.startedAt
    const info: JobDoneInfo = {
      status,
      message,
      outPath: status === 'done' && !job.options.statsOnly ? job.outPath : undefined,
      reportPath: job.reportPath,
      tokens: job.tokens,
      durationMs,
      summary: job.summary,
      totalCues: job.totalCues,
      changedCues: job.changedCues,
      verified: job.verified,
      statsOnly: job.options.statsOnly,
      mediaPath: job.mediaPath
    }
    this.closeStreams(job.jobId)
    if (status === 'done') {
      this.stage(job, '完成', 100)
      const t = job.tokens
      const tokenText = t
        ? `tokens：输入 ${t.input ?? '—'} / 输出 ${t.output ?? '—'} / 缓存读 ${t.cacheRead ?? '—'} · 耗时 ${Math.round(durationMs / 1000)}s`
        : `耗时 ${Math.round(durationMs / 1000)}s`
      this.log(job, `作业完成 ✓ ${tokenText}`, 'ok')
    } else if (status === 'failed') {
      this.log(job, `作业失败 ✗ ${message ?? ''}`, 'err')
    } else if (status === 'cancelled') {
      this.log(job, '作业已取消', 'warn')
    }
    this.emit({ kind: 'done', jobId: job.jobId, info })
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId)
    if (!job || job.status !== 'running') return false
    job.cancelled = true
    this.log(job, '收到取消请求，正在硬中断模型回合（agent.hard_interrupt）…', 'warn')
    try { job.controller.abort() } catch { /* ignore */ }
    if (this.kernel?.isRunning) {
      void this.kernel.cancel(jobId)
    }
    return true
  }

  async dispose(): Promise<void> {
    for (const job of this.jobs.values()) {
      if (job.status === 'running') {
        job.cancelled = true
        try { job.controller.abort() } catch { /* ignore */ }
        this.finish(job, 'cancelled', '应用退出，作业已取消')
      }
    }
    const client = this.kernel
    this.kernel = null
    if (client) await client.shutdown(10000)
  }

  disposeSync(): void {
    try { this.kernel?.killTree() } catch { /* ignore */ }
    this.kernel = null
  }

  private log(job: JobRuntime, text: string, tone: LogTone = 'dim', meta?: string, key?: string): void {
    this.emit({
      kind: 'log',
      jobId: job.jobId,
      time: fmtTime(),
      text,
      tone,
      ...(meta ? { meta } : {}),
      ...(key ? { key } : {})
    })
  }

  private stage(job: JobRuntime, stage: string, progress: number): void {
    const clamped = Math.max(0, Math.min(100, progress))
    job.lastProgress = clamped
    job.stageText = stage
    this.emit({ kind: 'stage', jobId: job.jobId, stage, progress: clamped })
  }

  /** 是否有运行中的校准作业（流水线校准桥用于 busy 判定与排队）。 */
  hasRunningJob(): boolean {
    return [...this.jobs.values()].some((item) => item.status === 'running')
  }

  /** 只读运行态快照：供主进程桥接层同步流水线进度/终态，不暴露内核对象。 */
  getJobRuntime(jobId: string): {
    status: JobStatus
    stageText: string
    progress: number
    planTotal: number
    committed: number
    totalCues: number
    changedCues: number
    outPath: string
    error: string
  } | null {
    const job = this.jobs.get(jobId)
    if (!job) return null
    return {
      status: job.status,
      stageText: job.stageText ?? '',
      progress: typeof job.lastProgress === 'number' ? job.lastProgress : 0,
      planTotal: typeof job.planTotal === 'number' ? job.planTotal : 0,
      committed: typeof job.committed === 'number' ? job.committed : 0,
      totalCues: job.totalCues ?? 0,
      changedCues: job.changedCues ?? 0,
      outPath: job.outPath,
      error: job.errorMessage ?? ''
    }
  }

  private handleBridgeEvent(msg: Record<string, unknown>): void {
    const jobId = String(msg.jobId || '')
    const job = this.jobs.get(jobId)
    if (!job || job.status !== 'running') return
    const ev = (msg.event ?? {}) as Record<string, unknown>

    this.writeStream(job.jobId, JSON.stringify({ at: Date.now(), ...msg }) + '\n')

    if (ev.type === 'tool_start' || ev.type === 'tool_complete' || ev.type === 'step') {
      job.reasoningKey = undefined
    }

    if (ev.type === 'reasoning') {
      const chunk = String(ev.text ?? '').replace(/\r\n?/g, '\n')
      if (!chunk) return
      if (!job.reasoningKey) {
        job.reasoningSeq = (job.reasoningSeq ?? 0) + 1
        job.reasoningKey = `${job.jobId}:reasoning:${job.reasoningSeq}`
        job.reasoningBlockText = ''
      }
      job.reasoningBlockText = (job.reasoningBlockText ?? '') + chunk
      // 同一段思考链复用同一条日志并持续追加，界面只显示模型原始思考文本
      this.log(job, job.reasoningBlockText, 'think', undefined, job.reasoningKey)
      return
    }

    if (ev.type === 'tool_start') {
      const name = String(ev.name || '')
      const short = shortToolName(name)
      job.toolCallCount += 1
      job.toolNames.add(short)
      const brief = briefInput(ev.input)
      this.log(job, `→ ${short}${brief ? ' ' + brief : ''}`, 'info')
      return
    }

    if (ev.type === 'tool_complete') {
      const name = String(ev.name || '')
      const short = shortToolName(name)
      const parsed = parseToolOutput(ev.output)
      const dataIsErr = Boolean(parsed.structured?.__isError) || parsed.structured?.ok === false && typeof parsed.structured?.error === 'string'
      const isError = Boolean(ev.is_error) || dataIsErr
      const msText = typeof ev.durationMs === 'number' ? ` (${Math.round(ev.durationMs)}ms)` : ''
      if (isError) {
        this.log(job, `✗ ${short} 失败${msText}${parsed.note ? '：' + parsed.note : '：' + clip(String(ev.output || ''), 180)}`, 'err')
      } else {
        this.log(job, `✓ ${short}${msText}${parsed.note ? ' · ' + parsed.note : ''}`, 'ok')
      }
      this.afterTool(job, short, parsed, isError)
      return
    }

    if (ev.type === 'status') {
      const text = String(ev.text || '').trim()
      if (!text || text === job.lastStatusText) return
      job.lastStatusText = text
      if (typeof ev.mcpCalibTools === 'number') job.mcpCalibToolCount = ev.mcpCalibTools
      // 过滤底层库过短的调试片段，保留阶段/复盘提示
      if (text.length >= 6) this.log(job, text, 'dim')
      return
    }

    if (ev.type === 'step') {
      // 保留内核步数心跳，不刷界面进度
    }
  }

  /** 从工具结果里抽取结构化信息，驱动进度条与终态统计 */
  private afterTool(job: JobRuntime, short: string, parsed: ParsedToolOutput, isError: boolean): void {
    const data = parsed.structured
    if (isError || !data) return
    if (short === 'calib_session_open') {
      if (typeof data.cueCount === 'number') job.totalCues = data.cueCount
      this.stage(job, `会话已打开：共 ${job.totalCues ?? '?'} 条 cue`, 10)
      return
    }
    if (short === 'calib_plan') {
      const chunks = data.chunks
      if (Array.isArray(chunks)) {
        job.planTotal = chunks.length
        job.committed = 0
        this.log(job, `已分块：共 ${chunks.length} 块`, 'info')
        this.stage(job, `已分块：共 ${chunks.length} 块`, 15)
      }
      return
    }
    if (short === 'calib_chunk_context') {
      const cid = String(data.chunkId ?? '')
      const m = /(\d+)\s*$/.exec(cid)
      const idx = m ? Number.parseInt(m[1], 10) : undefined
      const total = job.planTotal ?? 1
      if (idx !== undefined) {
        this.stage(job, `校对块 ${cid}（${idx}/${total}）`, 15 + (70 * (idx - 1)) / Math.max(1, total))
      }
      return
    }
    if (short === 'calib_commit_chunk') {
      if (data.ok !== false) {
        job.committed = (job.committed ?? 0) + 1
        const total = job.planTotal ?? job.committed
        this.stage(job, `已提交 ${job.committed}/${total} 块`, 15 + (70 * job.committed) / Math.max(1, total))
      }
      return
    }
    if (short === 'calib_finalize') {
      if (typeof data.outputPath === 'string' && data.outputPath) {
        const nextOut = path.resolve(data.outputPath)
        // 只认用户指定的输出目录（默认即作业目录）：定稿不得把产物改写到别处。
        if (path.dirname(nextOut).toLowerCase() === path.dirname(job.outPath).toLowerCase()) job.outPath = nextOut
      }
      if (typeof data.changedCues === 'number') job.changedCues = data.changedCues
      if (typeof data.cueCount === 'number') job.totalCues = data.cueCount
      this.stage(job, '已定稿写出', 90)
      return
    }
    if (short === 'calib_verify') {
      job.verified = Boolean(data.ok)
      this.stage(job, data.ok ? '校验通过' : '校验未通过', 97)
    }
  }
}
