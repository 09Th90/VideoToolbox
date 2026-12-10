// @version 4.22.5

/**
 * 校准知识 / 声纹模板同步服务（主进程唯一出口）。
 *
 * 分工：所有通道逻辑都在 Python 侧（`calib_core.sync` 与
 * `features/voiceprint/voiceprint_sync.py`），本文件只做三件事：
 * 1. 解析引擎根/数据根，拼出子进程环境（含"自动上传关闭"门禁）；
 * 2. 调 `python/sync_bridge.py` 子命令，把单 JSON 信封翻成渲染层可用的快照；
 * 3. 失败一律降级为可读文案，绝不把堆栈或密钥抛给上层。
 *
 * 产品语义（用户 2026-12-03 定）：**下载手动、上传自动**。
 * 因此 `pull()` 只在设置页按钮里调用，`push()` 由校准收尾 / 声纹录入 / 退出触发。
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  createPythonCliRunner,
  parseJsonOutput,
  PythonCliError,
  resolvePythonCliConfig,
  type PythonCliOutcome,
  type PythonCliRunner
} from './python-cli'
import type {
  SyncCalibStatus,
  SyncChannel,
  SyncStatusSnapshot,
  SyncVoiceprintStatus
} from '../../shared/types'

/** 单次同步调用的默认上限：首次 push 可能一次导出上百条，给足 60s。 */
export const DEFAULT_SYNC_TIMEOUT_MS = 60_000
/** 退出收尾上限：宁可放弃本次，也不能拖住关窗。 */
export const QUIT_SYNC_TIMEOUT_MS = 3_000

export interface SyncServiceOptions {
  /** 同步桥绝对路径（生产：<appBase>/python/sync_bridge.py）。 */
  bridgePath: string
  /** 注入执行器（测试用假实现；缺省走真实子进程）。 */
  runner?: PythonCliRunner
  /** 引擎根（Python 工程根）；缺省由 resolvePythonCliConfig 解析。 */
  engineRoot?: string
  /** 数据根（程序根，其下才是 data/）；缺省用 resolvePythonCliConfig().root。 */
  dataRoot?: string
  /**
   * 声纹模板所在的数据根：模板已落程序目录后与校准数据根分开。
   * 缺省与 dataRoot 相同（老布局：两条通道共用一个数据根）。
   */
  voiceprintDataRoot?: string
  /** 声纹同步远端根（缺省沿用 `<dataRoot>/data/calib_sync_remote`）。 */
  voiceprintRemoteRoot?: string
  /** 声纹同步状态目录（缺省沿用 `<dataRoot>/data/vp_sync`）。 */
  voiceprintStateDir?: string
  /** 自动上传开关；false 时给子进程加 VT_NO_*_SYNC 门禁。 */
  autoUpload?: () => boolean
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

export interface SyncCallResult {
  ok: boolean
  message: string
  snapshot?: SyncStatusSnapshot
  code?: string
}

export interface SyncService {
  status(): Promise<SyncCallResult>
  pull(channel: SyncChannel | 'all'): Promise<SyncCallResult>
  push(channel: SyncChannel, timeoutMs?: number): Promise<SyncCallResult>
  pushAll(timeoutMs?: number): Promise<SyncCallResult[]>
}

/** 自动上传关闭时追加的引擎侧门禁（只加不删，避免覆盖用户显式设置）。 */
export function buildSyncEnv(input: {
  base?: NodeJS.ProcessEnv
  engineRoot?: string | null
  dataRoot?: string | null
  appBase?: string | null
  gate?: boolean
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(input.base ?? process.env) }
  // 同步桥同样走 JSON over stdio：固定 UTF-8，避免中文路径/文本按 ANSI 码页解码。
  env.PYTHONUTF8 = env.PYTHONUTF8 || '1'
  env.PYTHONIOENCODING = env.PYTHONIOENCODING || 'utf-8'
  if (input.engineRoot) env.VT_CALIB_ENGINE_ROOT = input.engineRoot
  if (input.dataRoot) env.VT_DATA_ROOT = input.dataRoot
  if (input.appBase) env.VT_APP_BASE = input.appBase
  if (input.gate) {
    env.VT_NO_CALIB_SYNC = '1'
    env.VT_NO_VP_SYNC = '1'
  }
  return env
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asCalibStatus(value: unknown): SyncCalibStatus {
  const raw = asRecord(value)
  if (raw.available === false) {
    return {
      available: false,
      reason: typeof raw.reason === 'string' ? raw.reason : '校准通道不可用',
      code: typeof raw.code === 'string' ? raw.code : undefined
    }
  }
  return {
    available: true,
    enabled: raw.enabled === true,
    mode: typeof raw.mode === 'string' ? raw.mode : undefined,
    disabledByEnv: raw.disabledByEnv === true,
    clientId: typeof raw.clientId === 'string' ? raw.clientId : undefined,
    lastSeq: typeof raw.lastSeq === 'string' ? raw.lastSeq : undefined,
    syncRoot: typeof raw.syncRoot === 'string' ? raw.syncRoot : undefined,
    remoteOk: raw.remoteOk === true,
    inboxFiles: typeof raw.inboxFiles === 'number' ? raw.inboxFiles : 0,
    baselineSeq: typeof raw.baselineSeq === 'number' ? raw.baselineSeq : 0,
    baselineEntries: typeof raw.baselineEntries === 'number' ? raw.baselineEntries : 0,
    appliedEntries: typeof raw.appliedEntries === 'number' ? raw.appliedEntries : 0,
    conflicts: typeof raw.conflicts === 'number' ? raw.conflicts : 0,
    kbPath: typeof raw.kbPath === 'string' ? raw.kbPath : undefined,
    kbConfirmed: typeof raw.kbConfirmed === 'number' ? raw.kbConfirmed : 0,
    pushedLedger: typeof raw.pushedLedger === 'number' ? raw.pushedLedger : 0
  }
}

function asVoiceprintStatus(value: unknown): SyncVoiceprintStatus {
  const raw = asRecord(value)
  if (raw.available === false) {
    return {
      available: false,
      reason: typeof raw.reason === 'string' ? raw.reason : '声纹通道不可用',
      code: typeof raw.code === 'string' ? raw.code : undefined
    }
  }
  const num = (key: string): number => (typeof raw[key] === 'number' ? (raw[key] as number) : 0)
  const text = (key: string): string | undefined =>
    typeof raw[key] === 'string' ? (raw[key] as string) : undefined
  return {
    available: true,
    templates: num('templates'),
    synced: num('synced'),
    local_only: num('local_only'),
    pending: num('pending'),
    remote_files: num('remote_files'),
    remote_root: text('remote_root'),
    client_id: text('client_id'),
    last_pull_ts: text('last_pull_ts'),
    last_push_ts: text('last_push_ts'),
    conflicts: num('conflicts'),
    disabledByEnv: raw.disabledByEnv === true,
    modulePath: text('modulePath')
  }
}

function asSnapshot(value: unknown): SyncStatusSnapshot {
  const raw = asRecord(value)
  return {
    engineRoot: typeof raw.engineRoot === 'string' ? raw.engineRoot : undefined,
    dataRoot: typeof raw.dataRoot === 'string' ? raw.dataRoot : undefined,
    calib: asCalibStatus(raw.calib),
    voiceprint: asVoiceprintStatus(raw.voiceprint)
  }
}

/** 单条快照摘要：给「立即下载」按钮用一句话讲清结果。 */
export function describePull(snapshot: SyncStatusSnapshot, channel: SyncChannel | 'all'): string {
  const parts: string[] = []
  if (channel !== 'voiceprint') {
    const calib = snapshot.calib
    if (!calib.available) parts.push(`校准知识不可用：${calib.reason || '未知原因'}`)
    else if (!calib.remoteOk) parts.push('校准知识：远端目录不存在')
    else {
      parts.push(
        `校准知识：生效 ${calib.appliedEntries ?? 0} 条 / 收件箱 ${calib.inboxFiles ?? 0} 文件` +
          `（学习库 confirmed ${calib.kbConfirmed ?? 0} 条）`
      )
    }
  }
  if (channel !== 'calib') {
    const vp = snapshot.voiceprint
    if (!vp.available) parts.push(`声纹模板不可用：${vp.reason || '未知原因'}`)
    else {
      parts.push(
        `声纹模板：${vp.templates ?? 0} 个（他人同步 ${vp.synced ?? 0} / 本机 ${vp.local_only ?? 0}）` +
          `，收件箱 ${vp.remote_files ?? 0} 文件`
      )
    }
  }
  return parts.join('；')
}

export function createSyncService(options: SyncServiceOptions): SyncService {
  const baseEnv = options.env ?? process.env
  const timeoutMs = options.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS
  const autoUpload = options.autoUpload ?? (() => true)

  function resolveRunner(gate: boolean, scope: SyncChannel): PythonCliRunner {
    if (options.runner) return options.runner
    const config = resolvePythonCliConfig(baseEnv)
    if (!fs.existsSync(options.bridgePath)) {
      throw new PythonCliError('missing-entry', `同步桥不存在：${options.bridgePath}`)
    }
    const env = buildSyncEnv({
      base: baseEnv,
      engineRoot: options.engineRoot ?? config.root,
      dataRoot: dataRootFor(scope),
      gate
    })
    if (scope === 'voiceprint') {
      // 模板跟程序目录走，但远端收件箱与本机 client_id / 待传队列要继续沿用原位置，
      // 否则一次搬迁就会让「远端不可用」或把别人的同步副本当成本机新录入。
      if (options.voiceprintRemoteRoot && !env.VT_VP_SYNC_ROOT) {
        env.VT_VP_SYNC_ROOT = options.voiceprintRemoteRoot
      }
      if (options.voiceprintStateDir && !env.VT_VP_SYNC_DIR) {
        env.VT_VP_SYNC_DIR = options.voiceprintStateDir
      }
    }
    return createPythonCliRunner({
      ...config,
      entry: options.bridgePath,
      timeoutMs,
      env
    })
  }

  /** 某条通道应该用的数据根（其下才是 data/）。 */
  function dataRootFor(scope: SyncChannel): string {
    const config = resolvePythonCliConfig(baseEnv)
    const calibRoot = options.dataRoot ?? config.root
    if (scope !== 'voiceprint') return calibRoot
    return options.voiceprintDataRoot?.trim() || calibRoot
  }

  /** 声纹模板根与校准数据根不同：状态要分两次取，避免两栏数字互相串源。 */
  function voiceprintRootSplit(): boolean {
    if (!options.voiceprintDataRoot?.trim()) return false
    return path.resolve(dataRootFor('voiceprint')) !== path.resolve(dataRootFor('calib'))
  }

  async function run(
    command: string,
    opt: { gate?: boolean; timeoutMs?: number; scope?: SyncChannel } = {}
  ): Promise<{ ok: boolean; message: string; data?: unknown; code?: string }> {
    const scope: SyncChannel = opt.scope ?? (command.startsWith('vp-') ? 'voiceprint' : 'calib')
    let runner: PythonCliRunner
    try {
      runner = resolveRunner(Boolean(opt.gate), scope)
    } catch (error) {
      const message =
        error instanceof PythonCliError
          ? error.message
          : `同步执行器初始化失败：${(error as Error).message}`
      return { ok: false, code: 'runner-init', message }
    }

    let outcome: PythonCliOutcome
    try {
      outcome = await runner({
        args: [command],
        timeoutMs: opt.timeoutMs ?? timeoutMs,
        maxStdoutBytes: 4 * 1024 * 1024
      })
    } catch (error) {
      const message =
        error instanceof PythonCliError ? error.message : `同步调用失败：${(error as Error).message}`
      return { ok: false, code: 'spawn-failed', message }
    }

    if (outcome.timedOut) {
      return { ok: false, code: 'timeout', message: `同步超时（${opt.timeoutMs ?? timeoutMs}ms）已放弃。` }
    }
    const parsed = parseJsonOutput(outcome.stdout)
    if (!parsed) {
      const tail = outcome.stderr.trim().split(/\r?\n/).slice(-4).join(' ')
      return {
        ok: false,
        code: 'bad-output',
        message: `同步桥返回无法解析的输出（退出码 ${outcome.code}）${tail ? `：${tail}` : ''}`
      }
    }
    if (parsed.ok !== true) {
      const code = typeof parsed.code === 'string' ? parsed.code : 'failed'
      const error = typeof parsed.error === 'string' ? parsed.error : '同步失败'
      return { ok: false, code, message: error }
    }
    return { ok: true, message: 'ok', data: parsed.data }
  }

  async function status(): Promise<SyncCallResult> {
    const result = await run('status')
    if (!result.ok) return result
    let snapshot = asSnapshot(result.data)
    if (voiceprintRootSplit()) {
      const voiceprint = await run('status', { scope: 'voiceprint' })
      if (voiceprint.ok) snapshot = { ...snapshot, voiceprint: asSnapshot(voiceprint.data).voiceprint }
    }
    return { ok: true, message: '已读取同步状态', snapshot }
  }

  async function pull(channel: SyncChannel | 'all'): Promise<SyncCallResult> {
    const targets: SyncChannel[] = channel === 'all' ? ['calib', 'voiceprint'] : [channel]
    const messages: string[] = []
    let snapshot: SyncStatusSnapshot | undefined
    // 两条通道数据根不同时，先用一次状态打好另一栏的底，避免单通道拉取把另一栏冲成空数。
    if (voiceprintRootSplit()) snapshot = (await status()).snapshot
    let firstError: string | undefined
    let anyOk = false
    for (const target of targets) {
      const command = target === 'calib' ? 'calib-pull' : 'vp-pull'
      const result = await run(command)
      if (!result.ok) {
        messages.push(`${target === 'calib' ? '校准知识' : '声纹模板'}下载失败：${result.message}`)
        firstError = firstError ?? result.message
        continue
      }
      anyOk = true
      const next = asSnapshot(result.data)
      snapshot = snapshot
        ? target === 'voiceprint'
          ? { ...snapshot, voiceprint: next.voiceprint }
          : { ...snapshot, calib: next.calib }
        : next
      messages.push(describePull(next, target))
    }
    const finalSnapshot = snapshot ?? (await status()).snapshot
    return {
      ok: anyOk,
      message: messages.join('；') || (firstError ?? '无变化'),
      snapshot: finalSnapshot
    }
  }

  async function push(channel: SyncChannel, overrideTimeout?: number): Promise<SyncCallResult> {
    const gate = !autoUpload()
    const command = channel === 'calib' ? 'calib-push' : 'vp-push'
    const result = await run(command, { gate, timeoutMs: overrideTimeout ?? timeoutMs })
    if (!result.ok) return result
    const snapshot = asSnapshot(result.data)
    const label = channel === 'calib' ? '校准知识' : '声纹模板'
    return { ok: true, message: `${label}已上传`, snapshot }
  }

  async function pushAll(overrideTimeout?: number): Promise<SyncCallResult[]> {
    return Promise.all([push('calib', overrideTimeout), push('voiceprint', overrideTimeout)])
  }

  return { status, pull, push, pushAll }
}
