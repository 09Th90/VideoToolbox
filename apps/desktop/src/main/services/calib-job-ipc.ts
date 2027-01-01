
/**
 * 字幕校准 IPC 门面（CL-5 硬切）：直接驱动主进程内置 Hermes-Agent 内核。
 *
 * - 不再启动 Agent Host，不走旧 CalibJobService / CalibHostClient / 旧 Proposer 工作流；
 * - AI 配置单一真源 = 原生 settings-store（密钥仅内存进入内核 init 帧，不落日志/不落配置文件）；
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
import type { HermesCalibEvent, HermesSettingsSnapshot, HermesStartOptions } from './hermes-types'
import { parseCalibClusterMembers } from './calib-cluster-config'
import { programRoot } from './portable-paths'
import { readSettingsStore } from './settings-store'
import { pushInBackground } from './sync-runtime'

let runner: HermesRunner | null = null
let unregisterLifecycle: (() => void) | null = null
const jobs = new Map<string, CalibJobStatus>()
let eventSeq = 0

function rootDir(): string {
  return programRoot()
}

function getRunner(): HermesRunner {
  if (runner) return runner
  const instance = new HermesRunner(rootDir(), (ev) => handleHermesEvent(ev))
  runner = instance
  unregisterLifecycle = registerHermesRunner(instance)
  void unregisterLifecycle
  return instance
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function buildHermesSettings(): HermesSettingsSnapshot {
  const stored = readSettingsStore()
  const rawCalib = stored.calib as unknown as Record<string, unknown>
  const rawHermes = ((stored as unknown as Record<string, unknown>).hermes ?? {}) as Record<string, unknown>
  let advanced: { mediaEnabled?: boolean; clusterEnabled?: boolean; clusterMembers?: string } = {}
  try {
    advanced = (getConfig().calibAdvanced ?? {}) as typeof advanced
  } catch {
    advanced = {}
  }
  const clusterModels = Array.isArray(rawCalib.clusterModels)
    ? rawCalib.clusterModels.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
    : parseCalibClusterMembers(String(advanced.clusterMembers ?? ''))
        .map((member) => (member.model || member.name).trim())
        .filter(Boolean)
  return {
    ai: {
      enabled: stored.ai.enabled !== false,
      baseUrl: stored.ai.baseUrl,
      key: stored.ai.secret,
      textModel: stored.ai.textModel
    },
    calib: {
      chunkCues: stored.calib.chunkCues,
      maxChars: stored.calib.maxChars,
      style: stored.calib.style,
      webEnabled: stored.calib.webEnabled !== false,
      reasoningEffort: stored.calib.reasoningEffort || 'high',
      modeKey: str(rawCalib.modeKey) || 'bi',
      mediaEnabled: typeof rawCalib.mediaEnabled === 'boolean' ? rawCalib.mediaEnabled : Boolean(advanced.mediaEnabled),
      clusterEnabled:
        typeof rawCalib.clusterEnabled === 'boolean' ? rawCalib.clusterEnabled : Boolean(advanced.clusterEnabled),
      clusterModels
    },
    hermes: {
      enabled: rawHermes.enabled !== false,
      backgroundReview: rawHermes.backgroundReview !== false
    }
  }
}

function doneEventType(info: CalibJobDoneInfo): CalibAgentEventType {
  if (info.status === 'failed') return 'job.failed'
  if (info.status === 'cancelled') return 'job.cancelled'
  return 'job.done'
}

function handleHermesEvent(ev: HermesCalibEvent): void {
  const at = new Date().toISOString()
  const job = jobs.get(ev.jobId)
  const now = Date.now()
  let type: CalibAgentEventType = 'step'
  let state: string | undefined
  let data: Record<string, unknown> | undefined

  if (ev.kind === 'log') {
    type = ev.tone === 'think' ? 'reasoning' : 'step'
    state = ev.tone ?? 'info'
    data = { text: ev.text, tone: ev.tone, ...(ev.meta ? { meta: ev.meta } : {}), ...(ev.key ? { key: ev.key } : {}) }
  } else if (ev.kind === 'stage') {
    type = 'stage'
    state = ev.stage
    data = { progress: ev.progress }
    if (job) {
      job.stage = ev.stage
      job.updatedAt = now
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
      if (ev.info.outPath) job.outputPath = ev.info.outPath
      if (ev.info.mediaPath) job.mediaPath = ev.info.mediaPath
      if (ev.info.status === 'failed') job.error = ev.info.message
      job.updatedAt = now
    }
    if (ev.info.status === 'done') {
      try {
        pushInBackground('calib', '校准作业收尾')
      } catch {
        // 推送失败不影响作业结果
      }
    }
  }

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
  const settings = buildHermesSettings()
  const instance = getRunner()
  const pass: 1 | 2 = command.pass === 2 || command.roundNo === 2 ? 2 : 1
  const modeKey = (command.modeKey || command.mode || settings.calib.modeKey || 'bi').trim() || 'bi'
  const startOptions: HermesStartOptions = {
    src: command.sourcePath,
    ...(command.outPath ? { out: command.outPath } : {}),
    modeKey,
    fixEn: command.fixEn ?? false,
    report: command.report ?? true,
    statsOnly: command.statsOnly ?? false,
    pass,
    ...(command.mediaEnabled !== undefined ? { mediaEnabled: command.mediaEnabled } : {}),
    ...(command.clusterEnabled !== undefined ? { clusterEnabled: command.clusterEnabled } : {}),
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
    commits: 0
  }
  jobs.set(job.jobId, job)
  return { ok: true, jobId: started.jobId, outPath: started.outPath, job: { ...job } }
}

export async function handleCalibAgentCommand(command: CalibAgentCommand): Promise<CalibAgentCommandResult> {
  try {
    switch (command.action) {
      case 'probe': {
        const settings = buildHermesSettings()
        const instance = getRunner()
        const result = await probeHermes(rootDir(), settings, instance, { warmup: command.warmup === true })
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
          jobs: [...jobs.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((item) => ({ ...item }))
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
  unregisterLifecycle?.()
  unregisterLifecycle = null
  jobs.clear()
  eventSeq = 0
}

export function calibJobsDir(): string {
  const dir = path.join(rootDir(), 'userData', 'calib-jobs')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
