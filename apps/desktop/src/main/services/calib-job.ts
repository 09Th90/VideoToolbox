
import type {
  CalibAgentEvent,
  CalibAgentStartOptions,
  CalibJobState,
  CalibJobStatus
} from '../../shared/contracts/calib'
import fs from 'node:fs'
import path from 'node:path'
import type { CalibHostClusterParams, CalibHostProposerParams, CalibHostStartParams } from '@vt/shared'
import type { WorkflowEvent, WorkflowReport } from '@vt/calib/workflow'
import { presetFor } from '@vt/calib/rounds'
import { WikiToolPort } from '@vt/calib/wiki'
import { AgentEventBridge } from './agent-event-bridge'
import type { CalibHostClient } from './calib-host-client'
import { syncCalibScript } from './calib-script-sync'
import {
  CalibWorkflow,
  NoopProposer,
  StdioCalibToolPort,
  WorkflowCancelledError,
  nextRoundArtifactPath,
  preferredResumeArtifact,
  readCalibrationChain,
  type CalibProposer,
  type CalibToolPort,
  type WorkflowOptions
} from '@vt/calib/workflow'

export interface JobRecord {
  status: CalibJobStatus
  controller: AbortController
  bridge: AgentEventBridge
  /** v3：该作业是否委托给 Agent Host 执行。 */
  viaHost?: boolean
  /** 本轮起点：二校 = 一校产物；一校 = 原始源（undefined）。 */
  resumeFrom?: string
  /** 二校官方中文参考（同目录自动发现；不存在则 undefined）。 */
  officialPath?: string
}

export interface CalibJobServiceOptions {
  workRoot: string
  memoryPath?: string
  serverPath: string
  pythonExe?: string
  pythonArgsPrefix?: string[]
  /** 脚本回灌工具路径；缺省与 MCP server 同目录。 */
  scriptPath?: string
  /** Python 数据根（放 AI 配置 / 校准知识库）；缺省退回 serverPath 同级的 data/。 */
  dataDir?: string
  /** 旧工程根（学习库 subtitle_learned_kb.json 通常在它的根目录）。 */
  pythonRoot?: string
  onEvent?: (event: CalibAgentEvent) => void
  createPort?: () => CalibToolPort
  createWorkflow?: (options: WorkflowOptions) => CalibWorkflow
  /** 生产环境注入真实 LLM proposer；测试可注入 Marker/Noop。 */
  createProposer?: () => CalibProposer
  /** v3 W3：配置后作业委托 Host 执行（flag 开启时由 calib-job-ipc 注入）。 */
  host?: CalibHostClient
  hostProposer?: () => CalibHostProposerParams
  /** 真实集群配置（来自 settings/config 的 calibAdvanced.cluster*）；只有启用时返回。 */
  hostCluster?: () => CalibHostClusterParams | undefined
  /** 音画证据开关与源媒体发现（来自 calibAdvanced.mediaEnabled + 字幕同目录源视频/音频）。 */
  hostMedia?: (sourcePath: string) => { mediaEnabled?: boolean; mediaPath?: string; mediaConfig?: CalibHostStartParams['mediaConfig'] } | undefined
  /** 正确率优先：AI 校准必须有证据工具，Host 缺失时直接失败而不是静默降级成单发 LLM。 */
  requireHost?: boolean
}

function now(): number {
  return Date.now()
}

/** 二校官方中文参考自动发现：同目录 `<根名>.official.zh.srt` 等；不阻塞。 */
function findOfficialPath(sourcePath: string): string | undefined {
  const chain = readCalibrationChain(sourcePath)
  const ext = path.extname(chain.rootPath) || '.srt'
  const stem = path.basename(chain.rootPath, path.extname(chain.rootPath))
  const stems = new Set([stem, stem.replace(/\.zh$/i, '')])
  const names = ['.official.zh', '.official', '.zh.official']
  for (const base of stems) {
    for (const suffix of names) {
      const candidate = path.join(path.dirname(chain.rootPath), `${base}${suffix}${ext}`)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Main 侧校准作业服务：start/cancel/resume/status。
 * 一作业一 run 一 Python MCP 进程；取消通过 AbortSignal，工作流在下一个状态边界退出。
 */
export class CalibJobService {
  private readonly jobs = new Map<string, JobRecord>()
  private seq = 0

  constructor(private readonly options: CalibJobServiceOptions) {}

  start(input: CalibAgentStartOptions): CalibJobStatus {
    if (this.options.requireHost && !this.options.host) {
      throw new Error('AI 校准需要 Agent Host（证据检索）才能保证正确率；Host 不可用，请检查安装或设置 VT_CALIB_FORCE_LOCAL_LLM=1 强制本地单发')
    }
    const jobId = `job-${now()}-${++this.seq}`
    const sourcePath = path.resolve(input.sourcePath)
    const outPath = input.outPath ? path.resolve(input.outPath) : undefined
    if (outPath && outPath === sourcePath) {
      throw new Error('输出路径不能与源字幕相同，请另存为其他文件')
    }
    const workDir = input.workDir ?? path.join(this.options.workRoot, jobId)
    // 轮次由输入自证：原始源 = 一校；一校产物（.calib/.r2/.ai）= 二校，起点就是该产物。
    // 以前这里恒按一校起跑，把已校稿当新源重做一遍（已采纳改动被重写、甚至改回错形）。
    const chain = readCalibrationChain(sourcePath)
    const roundNo = input.roundNo ?? chain.round
    const preset = presetFor(roundNo === 2 ? 'R2' : 'R1')
    const resumeFrom =
      input.resumeFrom ??
      (chain.calibrated ? (preferredResumeArtifact(sourcePath) ?? sourcePath) : undefined)
    const officialPath =
      roundNo === 2
        ? process.env.VT_CALIB_OFFICIAL
          ? path.resolve(process.env.VT_CALIB_OFFICIAL)
          : findOfficialPath(resumeFrom ?? sourcePath)
        : undefined
    // 默认产物落在源字幕同目录：一校 <名字>.calib.srt，二校 <根名>.calib2.srt
    //（绝不再叠出 .calib.calib）；源目录不可写时回落到作业目录。
    const defaultOutPath = (() => {
      const beside = nextRoundArtifactPath(sourcePath)
      if (beside === sourcePath) return path.join(workDir, path.basename(beside))
      try {
        fs.accessSync(path.dirname(beside), fs.constants.W_OK)
        return beside
      } catch {
        return path.join(workDir, path.basename(beside))
      }
    })()
    const status: CalibJobStatus = {
      jobId,
      state: 'queued',
      stage: 'OPEN',
      sourcePath: input.sourcePath,
      mode: input.mode,
      runId: input.runId ?? jobId,
      parentRunId: input.parentRunId,
      workDir,
      outputPath: outPath ?? defaultOutPath,
      roundNo,
      startedAt: now(),
      updatedAt: now(),
      chunks: 0,
      commits: 0
    }
    const controller = new AbortController()
    const viaHost = Boolean(this.options.host)
    const record: JobRecord = { status, controller, bridge: this.createBridge(jobId), viaHost, resumeFrom, officialPath }
    this.jobs.set(jobId, record)
    if (viaHost && this.options.host) {
      const params: CalibHostStartParams = {
        jobId,
        sourcePath: input.sourcePath,
        mode: input.mode,
        workDir,
        outPath: status.outputPath,
        maxCues: input.maxCues,
        maxChars: input.maxChars,
        runId: status.runId,
        parentRunId: input.parentRunId,
        lineageId: input.lineageId,
        engine: input.engine ?? 'delegate',
        sessionStyle: preset.validationPolicy.style,
        roundNo,
        resumeFrom,
        ...(officialPath ? { officialPath } : {}),
        workRoot: this.options.workRoot,
        memoryPath: this.options.memoryPath,
        python: {
          exe: this.options.pythonExe ?? process.env.VT_PYTHON_EXE ?? 'py',
          argsPrefix: this.options.pythonArgsPrefix,
          serverPath: this.options.serverPath,
          // 证据工具在 Host 子进程里跑：KB 路径必须一起带过去，否则 kb_lookup 恒 0 命中。
          env: this.pythonEnv()
        },
        proposer: this.options.hostProposer?.() ?? { kind: 'noop' },
        ...(this.options.hostCluster ? (() => {
          const cluster = this.options.hostCluster?.()
          return cluster ? { cluster } : {}
        })() : {}),
        ...(this.options.hostMedia ? (this.options.hostMedia(input.sourcePath) ?? {}) : {})
      }
      void this.options.host
        .start(params)
        .then((remote) => this.mergeRemote(record, remote))
        .catch((error: unknown) => this.failLocal(record, error))
      return { ...status }
    }
    this.emit(record, { type: 'job.started', at: new Date().toISOString(), data: { workDir: status.workDir } })
    void this.execute(record, input)
    return { ...status }
  }

  /** 把模型返回的思考链投到运行中作业的事件流；没有运行中作业时丢弃，不缓存。 */
  noteReasoning(payload: { reasoning?: string; thinking?: boolean; fallback?: boolean }): void {
    const text = (payload.reasoning ?? '').trim()
    if (!text && !payload.fallback) return
    this.jobs.forEach((record) => {
      if (record.status.state !== 'running' && record.status.state !== 'queued') return
      this.emit(record, {
        type: 'reasoning',
        at: new Date().toISOString(),
        data: {
          text,
          thinking: payload.thinking === true,
          fallback: payload.fallback === true
        }
      })
    })
  }

  cancel(jobId: string): CalibJobStatus {
    const record = this.require(jobId)
    if (record.status.state !== 'running' && record.status.state !== 'queued') {
      throw new Error(`作业当前不可取消：${record.status.state}`)
    }
    record.status.state = 'cancelling'
    record.status.updatedAt = now()
    record.controller.abort()
    if (record.viaHost && this.options.host) {
      void this.options.host.cancel(jobId).catch((error: unknown) => this.failLocal(record, error))
    }
    return { ...record.status }
  }

  resume(jobId: string): CalibJobStatus {
    const record = this.require(jobId)
    if (record.status.state !== 'cancelled' && record.status.state !== 'failed') {
      throw new Error(`作业当前不可恢复：${record.status.state}`)
    }
    const controller = new AbortController()
    record.controller = controller
    record.status.state = 'queued'
    record.status.error = undefined
    record.status.updatedAt = now()
    if (record.viaHost && this.options.host) {
      void this.options.host.resume(jobId).catch((error: unknown) => this.failLocal(record, error))
      return { ...record.status }
    }
    this.emit(record, { type: 'resumed', at: new Date().toISOString() })
    void this.execute(record, {
      sourcePath: record.status.sourcePath,
      mode: record.status.mode,
      workDir: record.status.workDir,
      outPath: record.status.outputPath,
      runId: record.status.runId,
      parentRunId: record.status.parentRunId
    })
    return { ...record.status }
  }

  status(jobId?: string): CalibJobStatus | CalibJobStatus[] {
    if (jobId) return { ...this.require(jobId).status }
    return [...this.jobs.values()].map((record) => ({ ...record.status }))
  }

  private require(jobId: string): JobRecord {
    const record = this.jobs.get(jobId)
    if (!record) throw new Error(`未知作业：${jobId}`)
    return record
  }

  private createBridge(jobId: string): AgentEventBridge {
    return new AgentEventBridge((event) => this.options.onEvent?.(event))
  }

  /** Python MCP 的数据根 / KB 路径：Host 与本地两条链路必须一致，否则证据预检读不到库。 */
  private pythonEnv(): Record<string, string> {
    const serverDir = path.dirname(this.options.serverPath)
    const dataDir = this.options.dataDir || process.env.VT_CALIB_DATA_DIR || path.join(serverDir, 'data')
    const pythonRoot =
      this.options.pythonRoot ||
      (path.basename(dataDir) === 'data' ? path.dirname(dataDir) : process.env.VT_PYTHON_ROOT || serverDir)
    const env: Record<string, string> = {
      VT_PYTHON_ROOT: process.env.VT_PYTHON_ROOT || pythonRoot,
      VT_CALIB_DATA_DIR: dataDir
    }
    if (!process.env.VT_CALIB_KB) {
      // 学习库是 entries 列表（kb_lookup 能直接查）；calib_sync 导出是 candidates 结构，只作兜底。
      for (const candidate of [
        path.join(dataDir, 'subtitle_learned_kb.json'),
        path.join(pythonRoot, 'subtitle_learned_kb.json'),
        path.join(serverDir, '..', 'subtitle_learned_kb.json'),
        path.join(dataDir, 'calib_sync_kb_base.json')
      ]) {
        if (fs.existsSync(candidate)) {
          env.VT_CALIB_KB = candidate
          break
        }
      }
    }
    return env
  }

  /** v3：Host 事件回流更新本地镜像（渲染层 status 轮询读镜像，事件直发渲染层）。 */
  applyHostEvent(event: CalibAgentEvent): void {
    const record = this.jobs.get(event.jobId)
    if (!record || !record.viaHost) return
    const status = record.status
    status.updatedAt = now()
    switch (event.type) {
      case 'job.started':
        if (status.state === 'queued') status.state = 'running'
        break
      case 'stage':
        if (event.state) status.stage = event.state
        if (status.state === 'queued') status.state = 'running'
        break
      case 'commit':
        status.commits += 1
        break
      case 'job.done': {
        status.state = 'done'
        const report = event.data?.report as { outputPath?: string; committedChunks?: number; chunkCount?: number } | undefined
        status.report = report
        if (report?.outputPath) status.outputPath = report.outputPath
        if (typeof report?.committedChunks === 'number') status.commits = report.committedChunks
        if (typeof report?.chunkCount === 'number') status.chunks = report.chunkCount
        break
      }
      case 'job.failed':
        status.state = 'failed'
        status.error = String((event.data?.error as string | undefined) ?? 'Host 作业失败')
        break
      case 'job.cancelled':
        status.state = 'cancelled'
        break
      default:
        break
    }
  }

  private mergeRemote(record: JobRecord, remote: CalibJobStatus): void {
    if (remote.updatedAt < record.status.updatedAt) return
    record.status.state = remote.state
    record.status.stage = remote.stage
    record.status.chunks = remote.chunks
    record.status.commits = remote.commits
    record.status.outputPath = remote.outputPath
    record.status.report = remote.report
    record.status.error = remote.error
    record.status.updatedAt = remote.updatedAt
    if (remote.state === 'done' && remote.report) {
      void this.syncScriptIfNeeded(record, remote.report as unknown as WorkflowReport).then((report) => {
        record.status.report = report
      })
    }
  }

  /** R2 完成后回灌高置信术语；失败只记录，不影响校准产物。 */
  private async syncScriptIfNeeded(record: JobRecord, report: WorkflowReport): Promise<WorkflowReport> {
    if (record.status.roundNo !== 2) return report
    if ((process.env.VT_CALIB_NO_SCRIPT_SYNC ?? '').trim() === '1') {
      report.scriptSync = { ok: false, error: '已用 VT_CALIB_NO_SCRIPT_SYNC=1 关闭脚本回灌' }
      return report
    }
    const candidates = report.sediment?.candidates ?? []
    if (!candidates.length) return report
    const scriptPath = this.options.scriptPath ?? path.join(path.dirname(this.options.serverPath), 'calib_script_sync.py')
    if (!fs.existsSync(scriptPath)) {
      report.scriptSync = { ok: false, error: `脚本回灌工具不存在：${scriptPath}` }
      return report
    }
    const serverDir = path.dirname(this.options.serverPath)
    const dataDir = this.options.dataDir || process.env.VT_CALIB_DATA_DIR || path.join(serverDir, 'data')
    const pythonRoot =
      this.options.pythonRoot ||
      (path.basename(dataDir) === 'data' ? path.dirname(dataDir) : process.env.VT_PYTHON_ROOT || serverDir)
    this.emit(record, {
      type: 'stage',
      at: new Date().toISOString(),
      state: 'SCRIPT_SYNC',
      data: { phase: 'scriptSync', candidates: candidates.length }
    })
    const result = await syncCalibScript(
      candidates.map((item) => ({
        term: item.term,
        official: item.official,
        confidence: item.confidence,
        evidence: item.evidence
      })),
      {
        scriptPath,
        pythonRoot,
        ...(process.env.VT_CALIB_SCRIPT ? { monolithPath: process.env.VT_CALIB_SCRIPT } : {}),
        pythonExe: this.options.pythonExe ?? process.env.VT_PYTHON_EXE ?? 'py',
        pythonArgsPrefix: this.options.pythonArgsPrefix,
        runId: record.status.runId
      }
    )
    report.scriptSync = result
    this.emit(record, {
      type: 'stage',
      at: new Date().toISOString(),
      state: 'SCRIPT_SYNC',
      data: { phase: 'scriptSyncDone', ...result }
    })
    return report
  }

  private failLocal(record: JobRecord, error: unknown): void {
    if (record.status.state === 'done' || record.status.state === 'cancelled') return
    record.status.state = 'failed'
    record.status.error = error instanceof Error ? error.message : String(error)
    record.status.updatedAt = now()
    this.emit(record, {
      type: 'job.failed',
      at: new Date().toISOString(),
      data: { error: record.status.error }
    })
  }

  private emit(
    record: JobRecord,
    input: Omit<CalibAgentEvent, 'jobId' | 'seq'>
  ): void {
    const event: Omit<CalibAgentEvent, 'seq'> = { ...input, jobId: record.status.jobId }
    if (record.viaHost && this.options.host) {
      // Host 模式下 seq 只能有一个来源：统一走 Host 客户端的 per-job 事件桥。
      this.options.host.emitLocal(event)
      return
    }
    record.bridge.push(event)
    record.bridge.flush()
  }

  private async execute(record: JobRecord, input: CalibAgentStartOptions): Promise<void> {
    record.status.state = 'running'
    record.status.updatedAt = now()
    try {
      const preset = presetFor(record.status.roundNo === 2 ? 'R2' : 'R1')
      const workflow = (this.options.createWorkflow ?? ((options) => new CalibWorkflow(options)))({
        runId: record.status.runId,
        sourcePath: record.status.sourcePath,
        mode: record.status.mode,
        workDir: record.status.workDir,
        outPath: record.status.outputPath,
        maxCues: input.maxCues ?? preset.chunkPolicy.maxCues,
        maxChars: input.maxChars ?? preset.chunkPolicy.maxChars,
        maxRounds: preset.feedbackPolicy.maxRounds,
        adjudication: preset.validationPolicy.adjudication === 'soft',
        maxOverridesPerChunk: preset.validationPolicy.maxOverridesPerChunk,
        memoryPath: this.options.memoryPath ?? path.join(record.status.workDir, 'calib-memory.jsonl'),
        parentRunId: record.status.parentRunId,
        // 轮次必须一路带到工作流：否则二校会按一校提示词重跑（本 bug 的根因）。
        roundNo: record.status.roundNo,
        ...(record.resumeFrom ? { resumeFrom: record.resumeFrom } : {}),
        ...(record.officialPath ? { officialPath: record.officialPath } : {}),
        consistency: preset.validationPolicy.consistency,
        ...(input.engine ? { engine: input.engine } : {}),
        // 一校/二校的整句改写口径由预设决定（rewrite），不再被界面旧 style 覆盖。
        sessionStyle: preset.validationPolicy.style,
        proposer: this.options.createProposer ? this.options.createProposer() : new NoopProposer(),
        sediment: record.status.roundNo === 2,
        createPort:
          this.options.createPort ??
          (() => {
            // 校准库要能被 Python 侧找到：数据根/KB 路径与 Host 链路共用 pythonEnv()。
            const env: NodeJS.ProcessEnv = { ...process.env, ...this.pythonEnv() }
            const enginePort = new StdioCalibToolPort({
              command: this.options.pythonExe ?? process.env.VT_PYTHON_EXE ?? 'py',
              args: this.options.pythonArgsPrefix
                ? [...this.options.pythonArgsPrefix, this.options.serverPath]
                : [this.options.serverPath],
              cwd: process.cwd(),
              env,
              timeoutMs: 60000
            })
            // 原生 TS wiki 能力优先，异常/0 命中回落 Python（VT_WIKI_NATIVE=0 可关闭）。
            return new WikiToolPort(enginePort, { timeoutMs: 15000 })
          }),
        signal: record.controller.signal,
        onEvent: (event) => this.onWorkflowEvent(record, event)
      })
      const report = await this.syncScriptIfNeeded(record, await workflow.run())
      record.status.state = 'done'
      record.status.report = report
      record.status.outputPath = report.outputPath
      record.status.commits = report.committedChunks
      record.status.chunks = report.chunkCount
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.done', at: new Date().toISOString(), data: { report } })
    } catch (error) {
      if (error instanceof WorkflowCancelledError || record.controller.signal.aborted) {
        record.status.state = 'cancelled'
        record.status.updatedAt = now()
        this.emit(record, { type: 'job.cancelled', at: new Date().toISOString() })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      record.status.state = 'failed'
      record.status.error = message
      record.status.updatedAt = now()
      this.emit(record, { type: 'job.failed', at: new Date().toISOString(), data: { error: message } })
    }
  }

  private onWorkflowEvent(record: JobRecord, event: WorkflowEvent): void {
    if (event.type === 'state.entered' && event.state) {
      record.status.stage = event.state
      record.status.updatedAt = now()
      this.emit(record, {
        type: 'stage',
        at: event.at,
        state: event.state
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'PLAN') {
      record.status.chunks = Number((event.data as { count?: number } | undefined)?.count ?? record.status.chunks)
    }
    if (event.type === 'step.finished' && event.state === 'PROPOSE') {
      // 让日志能证明这一轮真的调了模型、真的用了校准库（模型名 + 术语命中 + 提议条数）。
      const data = (event.data ?? {}) as {
        changes?: unknown[]
        model?: string
        termHits?: number
        kbSource?: string | null
      }
      this.emit(record, {
        type: 'propose',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: {
          proposed: Array.isArray(data.changes) ? data.changes.length : 0,
          model: data.model ?? '',
          termHits: Number(data.termHits ?? 0),
          kbSource: data.kbSource ?? null
        }
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'COMMIT') {
      record.status.commits += 1
      record.status.updatedAt = now()
      this.emit(record, {
        type: 'commit',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'step.finished' && event.state === 'VALIDATE') {
      this.emit(record, {
        type: 'validation',
        at: event.at,
        state: event.state,
        chunkId: event.chunkId,
        data: event.data
      })
      return
    }
    if (event.type === 'run.resumed') {
      this.emit(record, { type: 'resumed', at: event.at })
    }
  }
}
