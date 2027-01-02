
/**
 * 字幕校准 IPC 门面（CL-5 硬切）：直接驱动主进程内置 Hermes-Agent 内核。
 *
 * - 不再启动 Agent Host，不走旧 CalibJobService / CalibHostClient / 旧 Proposer 工作流；
 * - AI / 校准参数 / 运行选项单一真源 = 原生 settings-store（密钥仅内存进入内核 init 帧，
 *   不落日志/不落配置文件）；仅 `calibAdvanced.customReasoningEffort` 仍属 TS config，
 *   由 `buildHermesSettings` 合并为生效思考强度；
 * - 数据根从 programRoot() 派生（userData/hermes-home、userData/calib-jobs、kb、engine）；
 * - 事件向外同时给新 Hermes 事件字段（kind/time/text/stage/info）与旧兼容字段（type/state/data）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { IPC_EVENTS } from '../../shared/ipc-contract'
import type {
  CalibAgentCommand,
  CalibAgentCommandResult,
  CalibAgentEvent,
  CalibAgentEventType,
  CalibJobDoneInfo,
  CalibJobStatus
} from '../../shared/contracts/calib'
import { emitToRenderer } from '../ipc/runtime'
import { getConfig } from './config'
import { registerHermesRunner } from './hermes-lifecycle'
import { probeHermes } from './hermes-probe'
import { HermesRunner } from './hermes-runner'
import { buildHermesSettings, validateCalibModeKey, type HermesLegacyConfig } from './hermes-settings'
import type { HermesCalibEvent, HermesSettingsSnapshot, HermesStartOptions } from './hermes-types'
import type { PipelineCalibCallOutcome } from './pipeline-daemon'
import { programRoot } from './portable-paths'
import { readSettingsStore } from './settings-store'
import { pushInBackground } from './sync-runtime'

type CalibRunnerLike = Pick<HermesRunner, 'start' | 'cancel' | 'hasRunningJob' | 'getJobRuntime'>

let runner: HermesRunner | null = null
let runnerOverride: CalibRunnerLike | null = null
let settingsOverride: HermesSettingsSnapshot | null = null
let unregisterLifecycle: (() => void) | null = null
const jobs = new Map<string, CalibJobStatus>()
let eventSeq = 0

/** 流水线校准日志出口（由 main/index.ts 注入到流水线日志面板；过滤思考链/流式文本）。 */
export type PipelineCalibLogLevel = 'dim' | 'info' | 'ok' | 'warn' | 'err'
export type PipelineCalibLogSink = (level: PipelineCalibLogLevel, message: string) => void
let pipelineLogSink: PipelineCalibLogSink | null = null

export function setPipelineCalibLogSink(sink: PipelineCalibLogSink | null): void {
  pipelineLogSink = sink
}

function emitPipelineCalibLog(level: PipelineCalibLogLevel, message: string): void {
  const text = String(message || '').trim()
  if (!text || !pipelineLogSink) return
  try {
    pipelineLogSink(level, text)
  } catch {
    // 日志出口异常不影响校准作业
  }
}

function rootDir(): string {
  return programRoot()
}

function getRunner(): CalibRunnerLike {
  if (runnerOverride) return runnerOverride
  if (runner) return runner
  const instance = new HermesRunner(rootDir(), (ev) => handleHermesEvent(ev))
  runner = instance
  unregisterLifecycle = registerHermesRunner(instance)
  void unregisterLifecycle
  return instance
}

function currentHermesSettings(): HermesSettingsSnapshot {
  if (settingsOverride) return settingsOverride
  const stored = readSettingsStore()
  let legacyConfig: HermesLegacyConfig = {}
  try {
    legacyConfig = {
      calibAdvanced: (getConfig().calibAdvanced ?? {}) as unknown as Record<string, unknown>
    }
  } catch {
    legacyConfig = {}
  }
  return buildHermesSettings(stored, legacyConfig)
}

function doneEventType(info: CalibJobDoneInfo): CalibAgentEventType {
  if (info.status === 'failed') return 'job.failed'
  if (info.status === 'cancelled') return 'job.cancelled'
  return 'job.done'
}

function handleHermesEvent(ev: HermesCalibEvent): void {
  const at = new Date().toISOString()
  const job = jobs.get(ev.jobId)
  const isPipeline = job?.origin === 'pipeline'
  const now = Date.now()
  let type: CalibAgentEventType = 'step'
  let state: string | undefined
  let data: Record<string, unknown> | undefined

  if (ev.kind === 'log') {
    type = ev.tone === 'think' ? 'reasoning' : 'step'
    state = ev.tone ?? 'info'
    data = { text: ev.text, tone: ev.tone, ...(ev.meta ? { meta: ev.meta } : {}), ...(ev.key ? { key: ev.key } : {}) }
    if (isPipeline && ev.tone !== 'think' && !ev.key) {
      emitPipelineCalibLog(ev.tone === 'err' ? 'err' : ev.tone === 'warn' ? 'warn' : ev.tone === 'ok' ? 'ok' : ev.tone === 'dim' ? 'dim' : 'info', `[校准] ${ev.text}`)
    }
  } else if (ev.kind === 'stage') {
    type = 'stage'
    state = ev.stage
    data = { progress: ev.progress }
    if (job) {
      const stageChanged = job.stage !== ev.stage
      job.stage = ev.stage
      job.updatedAt = now
      if (isPipeline && stageChanged) emitPipelineCalibLog('dim', `[校准] ${ev.stage}`)
    }
  } else if (ev.kind === 'text') {
    type = 'step'
    state = 'text'
    data = { text: ev.text }
  } else if (ev.kind === 'done') {
    type = doneEventType(ev.info)
    state = ev.info.status
    data = { ...ev.info }
    if (job) {
      job.state = ev.info.status === 'running' ? 'running' : ev.info.status
      job.stage = ev.info.status === 'done' ? '已完成' : ev.info.status === 'cancelled' ? '已取消' : '失败'
      job.updatedAt = now
      if (ev.info.outPath) job.outputPath = ev.info.outPath
      if (ev.info.mediaPath) job.mediaPath = ev.info.mediaPath
      if (ev.info.status === 'failed') {
        job.error = ev.info.message
      } else if (ev.info.status === 'cancelled') {
        job.error = ev.info.message || '已取消'
      } else if (ev.info.status === 'done') {
        job.error = undefined
        try {
          if (!isPipeline) pushInBackground('calib', '校准作业收尾')
        } catch {
          // 推送失败不影响作业结果
        }
      }
    }
  }

  // 流水线作业只写入流水线日志与独立状态，不进入校准页事件流（避免污染 UI 作业）。
  if (isPipeline) return

  const payload: CalibAgentEvent = {
    ...ev,
    jobId: ev.jobId,
    seq: ++eventSeq,
    type,
    at,
    ...(state ? { state } : {}),
    ...(data ? { data } : {})
  }
  emitToRenderer(IPC_EVENTS.calibAgentEvent, payload)
}

function startCommand(command: Extract<CalibAgentCommand, { action: 'start' }>): CalibAgentCommandResult {
  const settings = currentHermesSettings()
  const instance = getRunner()
  const pass: 1 | 2 = command.pass === 2 || command.roundNo === 2 ? 2 : 1
  const modeCheck = validateCalibModeKey(command.modeKey || command.mode, settings.calib.modeKey)
  if (!modeCheck.ok) return { ok: false, error: modeCheck.error }
  const modeKey = modeCheck.modeKey
  const startOptions: HermesStartOptions = {
    src: command.sourcePath,
    ...(command.outPath ? { out: command.outPath } : {}),
    modeKey,
    // 请求未显式传值时一律以后端 settings.json 为准（校准页不再本地维护副本）。
    fixEn: command.fixEn ?? settings.calib.fixEn,
    report: command.report ?? settings.calib.report,
    statsOnly: command.statsOnly ?? settings.calib.statsOnly,
    pass,
    mediaEnabled: command.mediaEnabled ?? settings.calib.mediaEnabled,
    clusterEnabled: command.clusterEnabled ?? settings.calib.clusterEnabled,
    ...(command.mediaPath ? { mediaPath: command.mediaPath } : {})
  }
  const started = instance.start(startOptions, settings)
  const now = Date.now()
  const job: CalibJobStatus = {
    jobId: started.jobId,
    state: 'running',
    stage: '已提交',
    sourcePath: command.sourcePath,
    mode: modeKey,
    modeKey,
    runId: started.jobId,
    workDir: path.join(rootDir(), 'userData', 'calib-jobs', started.jobId),
    outputPath: started.outPath,
    roundNo: pass,
    pass,
    ...(command.mediaPath ? { mediaPath: command.mediaPath } : {}),
    startedAt: now,
    updatedAt: now,
    chunks: 0,
    commits: 0,
    origin: 'ui'
  }
  jobs.set(job.jobId, job)
  return { ok: true, jobId: started.jobId, outPath: started.outPath, job: { ...job } }
}

function pipelineCallFail(code: string, message: string): PipelineCalibCallOutcome {
  return { ok: false, error: { code, message } }
}

function paramString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 流水线校准桥：由 pipeline daemon 的 `pipeline:call` 驱动，复用与校准页相同的
 * HermesRunner 单例与 settings（单一真源）。作业会标注 origin='pipeline'，
 * 不进入校准页事件流/作业列表；内核忙时返回结构化 busy 由 Python 侧等待重试。
 */
export async function handlePipelineCalibCall(
  method: string,
  rawParams: Record<string, unknown>
): Promise<PipelineCalibCallOutcome> {
  try {
    const params = rawParams ?? {}
    if (method === 'calib.round.start') return startPipelineCalibJob(params)
    if (method === 'calib.round.status') return pipelineCalibJobStatus(params)
    if (method === 'calib.round.cancel') return pipelineCalibJobCancel(params)
    return pipelineCallFail('unknown-method', `未知流水线校准调用：${method}`)
  } catch (error) {
    return pipelineCallFail('internal', error instanceof Error ? error.message : String(error))
  }
}

function startPipelineCalibJob(params: Record<string, unknown>): PipelineCalibCallOutcome {
  const sourcePath = paramString(params, 'sourcePath')
  const outPath = paramString(params, 'outPath')
  const requestedMode = paramString(params, 'mode')
  if (!sourcePath) return pipelineCallFail('invalid-request', '缺少流水线校准源字幕路径（sourcePath）。')
  if (!outPath) return pipelineCallFail('invalid-request', '缺少流水线校准输出路径（outPath）。')
  if (!requestedMode) return pipelineCallFail('invalid-mode', '缺少片源模式（mode）。')
  const pass: 1 | 2 = params.pass === 2 || params.round === 'R2' ? 2 : 1
  const settings = currentHermesSettings()
  const modeCheck = validateCalibModeKey(requestedMode, settings.calib.modeKey)
  if (!modeCheck.ok) return pipelineCallFail('invalid-mode', modeCheck.error)
  const modeKey = modeCheck.modeKey
  const instance = getRunner()
  if (instance.hasRunningJob()) {
    return pipelineCallFail('busy', '已有校准作业正在运行，请等待其完成')
  }
  const startOptions: HermesStartOptions = {
    src: sourcePath,
    out: outPath,
    modeKey,
    fixEn: settings.calib.fixEn,
    report: settings.calib.report,
    statsOnly: settings.calib.statsOnly,
    pass,
    mediaEnabled: settings.calib.mediaEnabled,
    clusterEnabled: settings.calib.clusterEnabled
  }
  let started: { jobId: string; outPath: string }
  try {
    started = instance.start(startOptions, settings)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('已有校准作业正在运行')) return pipelineCallFail('busy', message)
    return pipelineCallFail('invalid-request', message)
  }
  const now = Date.now()
  const job: CalibJobStatus = {
    jobId: started.jobId,
    state: 'running',
    stage: '已提交',
    sourcePath,
    mode: modeKey,
    modeKey,
    runId: started.jobId,
    workDir: path.join(rootDir(), 'userData', 'calib-jobs', started.jobId),
    outputPath: started.outPath,
    roundNo: pass,
    pass,
    startedAt: now,
    updatedAt: now,
    chunks: 0,
    commits: 0,
    origin: 'pipeline'
  }
  jobs.set(job.jobId, job)
  return {
    ok: true,
    result: { jobId: started.jobId, outPath: started.outPath, jobDir: job.workDir }
  }
}

function pipelineCalibJobStatus(params: Record<string, unknown>): PipelineCalibCallOutcome {
  const jobId = paramString(params, 'jobId')
  if (!jobId) return pipelineCallFail('invalid-request', '缺少流水线校准作业 id（jobId）。')
  const job = jobs.get(jobId)
  if (!job || job.origin !== 'pipeline') {
    return pipelineCallFail('job-not-found', `未找到流水线校准作业：${jobId}`)
  }
  const runtime = getRunner().getJobRuntime(jobId)
  if (runtime) {
    if (runtime.planTotal > 0) job.chunks = runtime.planTotal
    if (runtime.committed > 0) job.commits = runtime.committed
    if (job.state === 'running' && runtime.stageText) job.stage = runtime.stageText
  }
  return {
    ok: true,
    result: {
      jobId,
      state: job.state,
      stage: job.stage,
      error: job.error ?? runtime?.error ?? '',
      outPath: job.outputPath ?? runtime?.outPath ?? '',
      planTotal: runtime?.planTotal ?? job.chunks,
      committed: runtime?.committed ?? job.commits,
      totalCues: runtime?.totalCues ?? 0,
      changedCues: runtime?.changedCues ?? 0,
      progress: runtime?.progress ?? 0
    }
  }
}

function pipelineCalibJobCancel(params: Record<string, unknown>): PipelineCalibCallOutcome {
  const jobId = paramString(params, 'jobId')
  if (!jobId) return pipelineCallFail('invalid-request', '缺少流水线校准作业 id（jobId）。')
  const job = jobs.get(jobId)
  if (!job || job.origin !== 'pipeline') {
    return pipelineCallFail('job-not-found', `未找到流水线校准作业：${jobId}`)
  }
  const cancelled = getRunner().cancel(jobId)
  if (cancelled) {
    job.state = 'cancelling'
    job.stage = '取消中…'
    job.updatedAt = Date.now()
  }
  return { ok: true, result: { jobId, cancelled } }
}

/** daemon 会话重建/退出时回收上一会话遗留的流水线作业，避免占住内核。 */
export function cancelPipelineCalibJobs(): number {
  let count = 0
  for (const job of jobs.values()) {
    if (job.origin !== 'pipeline') continue
    if (job.state !== 'running' && job.state !== 'cancelling') continue
    try {
      if (getRunner().cancel(job.jobId)) {
        job.state = 'cancelling'
        job.stage = '取消中…'
        job.updatedAt = Date.now()
        count += 1
      }
    } catch {
      // 回收失败不影响 daemon 重建
    }
  }
  return count
}

export async function handleCalibAgentCommand(command: CalibAgentCommand): Promise<CalibAgentCommandResult> {
  try {
    switch (command.action) {
      case 'probe': {
        const settings = currentHermesSettings()
        const instance = getRunner()
        const result = await probeHermes(rootDir(), settings, instance as HermesRunner, { warmup: command.warmup === true })
        return {
          ok: result.ok,
          probe: result,
          ...(result.ok ? {} : { error: result.reason || '内置 Hermes 内核探测失败' })
        }
      }
      case 'start':
        return startCommand(command)
      case 'cancel': {
        const job = jobs.get(command.jobId)
        if (!job) return { ok: false, error: `未找到校准作业：${command.jobId}` }
        if (job.origin === 'pipeline') return { ok: false, error: '流水线校准作业请通过流水线任务取消。' }
        const cancelled = getRunner().cancel(command.jobId)
        if (cancelled) {
          job.state = 'cancelling'
          job.stage = '取消中…'
          job.updatedAt = Date.now()
        }
        return { ok: true, cancelled, job: { ...job } }
      }
      case 'status': {
        if (command.jobId) {
          const job = jobs.get(command.jobId)
          return job ? { ok: true, job: { ...job } } : { ok: false, error: `未找到校准作业：${command.jobId}` }
        }
        return {
          ok: true,
          jobs: [...jobs.values()]
            .filter((item) => item.origin !== 'pipeline')
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((item) => ({ ...item }))
        }
      }
      case 'resume':
        return { ok: false, error: '内置 Hermes 校准作业不支持从旧检查点续跑，请重新发起校准。' }
      case 'resolve':
      case 'lineage':
      case 'lineageStatus':
      case 'lineageResume':
      case 'lineageCancel':
      case 'summary':
      case 'forceRerun':
        return { ok: false, error: '旧校准谱系/总结面板已下线，请使用字幕校准工作台。' }
      default:
        return { ok: false, error: '未知作业命令' }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 供测试/诊断读取当前作业（只读快照）。 */
export function listCalibJobs(): CalibJobStatus[] {
  return [...jobs.values()].map((item) => ({ ...item }))
}

/** 测试用：释放单例（不强行杀内核，仅清空引用）。 */
export function resetCalibJobIpcForTest(): void {
  runner = null
  runnerOverride = null
  settingsOverride = null
  unregisterLifecycle?.()
  unregisterLifecycle = null
  jobs.clear()
  eventSeq = 0
  pipelineLogSink = null
}

/** 测试用：注入伪 HermesRunner / settings 覆盖，避免单测拉起真实内核或读写用户配置。 */
export function setCalibJobIpcTestOverridesForTest(overrides: {
  runner?: CalibRunnerLike | null
  settings?: HermesSettingsSnapshot | null
}): void {
  if ('runner' in overrides) runnerOverride = overrides.runner ?? null
  if ('settings' in overrides) settingsOverride = overrides.settings ?? null
}

/** 测试用：直接驱动 Hermes 事件回调（验证流水线作业事件隔离/日志过滤）。 */
export function handleHermesEventForTest(ev: HermesCalibEvent): void {
  handleHermesEvent(ev)
}

export function calibJobsDir(): string {
  const dir = path.join(rootDir(), 'userData', 'calib-jobs')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
