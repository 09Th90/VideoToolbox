
/**
 * 流水线工作区状态机（Round8 B-2）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ../api；
 *   - 首拉 pipeline.status 拿全量快照；pipeline:state 差分按 seq 合并，乱序 / 过期帧丢弃；
 *   - 每次 op 响应带回的全量 status 覆盖合并态（D9）；
 *   - 页面卸载 / 切页不 terminate（D4）；quit 收口归应用退出，不暴露页面按钮；
 *   - ai_calib 只读，本积木不提供切换 op（D6 / V-5）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  PipelineCommandAction,
  PipelineErrorCode,
  PipelineJob,
  PipelineLogEvent,
  PipelineOpResult,
  PipelineStateEvent,
  PipelineStatus
} from '../../../../../shared/contracts/pipeline'
import type { FeatureConfigApi, FeatureEventsApi, FeatureShellContext } from '../../../app/feature-types'
import type { LogTone } from '../../../ui/primitives'
import { nowClock } from '../../../lib/format'
import { createPipelineApi } from '../api'
import type { PipelineApiBoundary } from '../api'
import type { PipelineConnStatus, PipelineLogLine, PipelineNotice } from '../types'
import { LOG_BUFFER_LIMIT, PIPELINE_WORKERS_MAX, PIPELINE_WORKERS_MIN } from '../types'
import { pipelineLogDedupeKey } from '../../../../../shared/pipeline-log-history'

interface WorkspaceDeps {
  api: SubtitleApi
  config: FeatureConfigApi
  events: FeatureEventsApi
  shell?: FeatureShellContext | null
}

/** 视为 daemon 不可用、需要落到失败态的错误码。 */
const FATAL_CODES: ReadonlySet<PipelineErrorCode> = new Set([
  'engine-error',
  'refuse-prod-state',
  'already-running',
  'internal'
])

function isStatus(value: unknown): value is PipelineStatus {
  if (!value || typeof value !== 'object') return false
  const candidate = value as PipelineStatus
  return Array.isArray(candidate.jobs) && typeof candidate.auto === 'boolean'
}

/** daemon 事件 ISO 时间 → 面板时钟（回放历史日志时显示原始时间，不用挂载时刻冒充）。 */
function clockFromTs(ts?: string): string | undefined {
  if (!ts) return undefined
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return undefined
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':')
}

/** 从 op 响应 result 中取全量快照：status op 的 result 本身即快照，其余变体挂在 status 字段。 */
function extractStatus(result: PipelineOpResult): PipelineStatus | undefined {
  if (isStatus(result)) return result
  const nested = (result as { status?: PipelineStatus }).status
  return isStatus(nested) ? nested : undefined
}

/** 差分合并：changed.jobs 按 id 合并去重，removed 剔除；未变化字段沿用旧快照。 */
function applyDiff(prev: PipelineStatus | null, event: PipelineStateEvent): PipelineStatus {
  const base: PipelineStatus = prev ?? { auto: false, workers: 3, asrWorkers: 1, calibWorkers: 1, downloadWorkers: 2, publishWorkers: 2, outputWorkers: 2, running: [], jobs: [] }
  const next: PipelineStatus = {
    auto: event.changed.auto ?? base.auto,
    workers: event.changed.workers ?? base.workers,
    asrWorkers: event.changed.asrWorkers ?? base.asrWorkers,
    calibWorkers: event.changed.calibWorkers ?? base.calibWorkers,
    downloadWorkers: event.changed.downloadWorkers ?? base.downloadWorkers,
    publishWorkers: event.changed.publishWorkers ?? base.publishWorkers,
    outputWorkers: event.changed.outputWorkers ?? base.outputWorkers,
    running: event.changed.running ?? base.running,
    downloadDir: event.changed.downloadDir ?? base.downloadDir,
    jobs: base.jobs
  }
  if (event.changed.jobs) {
    const byId = new Map(base.jobs.map((job) => [job.id, job]))
    for (const job of event.changed.jobs) byId.set(job.id, job)
    next.jobs = [...byId.values()]
  }
  if (event.removed?.length) {
    const removed = new Set(event.removed)
    next.jobs = next.jobs.filter((job) => !removed.has(job.id))
  }
  return next
}

const OP_TITLE: Record<string, string> = {
  start: '手动点火',
  addLink: '添加任务',
  addInput: '接管输入',
  addText: '导入文本',
  retry: '重试任务',
  cancel: '取消任务',
  clear: '清空进度',
  scan: '立即扫描',
  setAuto: '自动开关',
  setWorkers: '并发槽',
  setAsrWorkers: 'ASR 并发',
  setCalibWorkers: '校准并发',
  setDownloadWorkers: '下载并发',
  setPublishWorkers: '发布并发',
  setOutputWorkers: '输出并发'
}

export interface PipelineWorkspace {
  conn: PipelineConnStatus
  connReason: string | null
  status: PipelineStatus | null
  logs: PipelineLogLine[]
  busyOp: string | null
  notice: PipelineNotice | null
  streamAvailable: boolean
  downloadDir: string
  dismissNotice: () => void
  refresh: () => Promise<void>
  addLink: (url: string) => Promise<boolean>
  addInputs: (paths: string[]) => Promise<boolean>
  addText: (text: string) => Promise<boolean>
  pickInputFile: () => Promise<void>
  pickInputFolder: () => Promise<void>
  addDroppedFiles: (files: File[]) => Promise<void>
  retryJob: (jobId: string) => Promise<void>
  cancelJob: (jobId: string) => Promise<void>
  retryFailed: () => Promise<void>
  clear: () => Promise<void>
  scan: () => Promise<void>
  setAuto: (flag: boolean) => Promise<void>
  setWorkers: (workers: number) => Promise<void>
  setAsrWorkers: (workers: number) => Promise<void>
  setCalibWorkers: (workers: number) => Promise<void>
  setDownloadWorkers: (workers: number) => Promise<void>
  setPublishWorkers: (workers: number) => Promise<void>
  setOutputWorkers: (workers: number) => Promise<void>
  start: () => Promise<void>
  openDownloadDir: () => Promise<void>
  browseDownloadDir: () => Promise<void>
}

export function usePipelineWorkspace({ api, config, events }: WorkspaceDeps): PipelineWorkspace {
  const pipelineApi = useMemo<PipelineApiBoundary>(() => createPipelineApi(api), [api])

  const [conn, setConn] = useState<PipelineConnStatus>('idle')
  const [connReason, setConnReason] = useState<string | null>(null)
  const [status, setStatus] = useState<PipelineStatus | null>(null)
  const [logs, setLogs] = useState<PipelineLogLine[]>([])
  const [busyOp, setBusyOp] = useState<string | null>(null)
  const [notice, setNotice] = useState<PipelineNotice | null>(null)

  const statusRef = useRef<PipelineStatus | null>(null)
  const lastSeqRef = useRef(0)
  /** 已应用帧的 daemon 时间戳：seq 回退时用它区分「新周期」与「迟到的旧帧」。 */
  const lastStateTsRef = useRef(0)
  /** 全量重拉单飞：daemon 重启后的 seq 回退恢复用，避免同一帧触发多次拉取。 */
  const refreshBusyRef = useRef(false)
  /** 重启恢复节流：daemon 未起来时避免每帧都打一次 status。 */
  const lastRecoverAtRef = useRef(0)

  const applyStatus = useCallback((full: PipelineStatus) => {
    statusRef.current = full
    setStatus(full)
  }, [])

  const pendingLogsRef = useRef<PipelineLogLine[]>([])
  const logFlushTimerRef = useRef<number | null>(null)
  /** 已入队日志去重键：主进程回放快照与实时帧可能交叠，同一条只显示一次。 */
  const seenLogKeysRef = useRef<Set<string>>(new Set())

  const flushLogs = useCallback(() => {
    logFlushTimerRef.current = null
    if (pendingLogsRef.current.length === 0) return
    const batch = pendingLogsRef.current
    pendingLogsRef.current = []
    setLogs((previous) => {
      const next = previous.length > 0 ? [...previous, ...batch] : batch
      return next.length > LOG_BUFFER_LIMIT ? next.slice(next.length - LOG_BUFFER_LIMIT) : next
    })
  }, [])

  useEffect(() => {
    return () => {
      if (logFlushTimerRef.current !== null) {
        window.clearTimeout(logFlushTimerRef.current)
        logFlushTimerRef.current = null
      }
      pendingLogsRef.current = []
    }
  }, [])

  const pushLog = useCallback((tone: LogTone, text: string, time?: string) => {
    pendingLogsRef.current.push({ time: time ?? nowClock(), text, tone })
    if (pendingLogsRef.current.length > LOG_BUFFER_LIMIT) {
      pendingLogsRef.current = pendingLogsRef.current.slice(-LOG_BUFFER_LIMIT)
    }
    if (logFlushTimerRef.current === null) {
      logFlushTimerRef.current = window.setTimeout(flushLogs, 120)
    }
  }, [flushLogs])

  const showNotice = useCallback((next: PipelineNotice) => {
    setNotice(next)
    events.emit('pipeline:notice', next)
  }, [events])

  const dismissNotice = useCallback(() => setNotice(null), [])

  // 页内提示 4.2 秒后自动消失；新提示会重置计时。
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4200)
    return () => window.clearTimeout(timer)
  }, [notice])

  const refresh = useCallback(async () => {
    if (refreshBusyRef.current) return
    refreshBusyRef.current = true
    try {
      setConn('starting')
      setConnReason(null)
      const result = await pipelineApi.command({ op: 'pipeline.status' })
      if (!result.ok) {
        setConn('failed')
        setConnReason(result.error.message)
        pushLog('err', `状态拉取失败：${result.error.message}`)
        return
      }
      const full = extractStatus(result.result)
      if (full) {
        applyStatus(full)
        lastSeqRef.current = 0
      }
      setConn('ready')
    } finally {
      refreshBusyRef.current = false
    }
  }, [pipelineApi, applyStatus, pushLog])

  // 订阅独立事件平面；首拉全量。卸载只退订，不 terminate（D4）。
  useEffect(() => {
    const offState = pipelineApi.onState((event: PipelineStateEvent) => {
      if (event.seq <= lastSeqRef.current) {
        // daemon 崩溃重启后 seq 会从 1 重新计数；旧水位会把这些帧全部当「过期」
        // 丢掉，界面就停在重启前的阶段（实测：真实已进「字幕校准」，卡片仍显示
        // 「字幕翻译」）。seq 严格回退、或 seq 没涨但 daemon 时间戳变新 = 新周期，
        // 全量重拉一次；同号同刻的重复帧仍丢弃。
        const tsMs = Date.parse(event.ts)
        const newCycle =
          event.seq < lastSeqRef.current ||
          (Number.isFinite(tsMs) && tsMs > lastStateTsRef.current)
        if (newCycle && Date.now() - lastRecoverAtRef.current > 1500) {
          lastRecoverAtRef.current = Date.now()
          void refresh()
        }
        return
      }
      lastSeqRef.current = event.seq
      const appliedTs = Date.parse(event.ts)
      if (Number.isFinite(appliedTs)) lastStateTsRef.current = appliedTs
      setStatus((previous) => applyDiff(previous, event))
    })
    const offLog = pipelineApi.onLog((event: PipelineLogEvent) => {
      const key = pipelineLogDedupeKey(event)
      const seen = seenLogKeysRef.current
      if (seen.has(key)) return
      seen.add(key)
      if (seen.size > LOG_BUFFER_LIMIT * 4) {
        const keep = [...seen].slice(-LOG_BUFFER_LIMIT * 2)
        seen.clear()
        for (const item of keep) seen.add(item)
      }
      pushLog(event.level, event.message, clockFromTs(event.ts))
    })
    void refresh()
    return () => {
      offState()
      offLog()
    }
  }, [pipelineApi, refresh, pushLog])

  /** 统一 op 封装：失败如实落提示 / 失败态；成功后以响应全量快照覆盖合并态。 */
  const run = useCallback(
    async (op: string, action: PipelineCommandAction): Promise<boolean> => {
      setBusyOp(op)
      try {
        const result = await pipelineApi.command(action)
        if (!result.ok) {
          pushLog('err', `[${OP_TITLE[op] ?? op}] ${result.error.message}`)
          showNotice({
            title: `${OP_TITLE[op] ?? op}失败`,
            message: result.error.message,
            kind: 'error'
          })
          if (FATAL_CODES.has(result.error.code)) {
            setConn('failed')
            setConnReason(result.error.message)
          }
          return false
        }
        const full = extractStatus(result.result)
        if (full) {
          applyStatus(full)
          lastSeqRef.current = 0
        }
        return true
      } finally {
        setBusyOp(null)
      }
    },
    [pipelineApi, applyStatus, pushLog, showNotice]
  )

  const addLink = useCallback(
    async (url: string): Promise<boolean> => {
      const trimmed = url.trim()
      if (!trimmed) {
        showNotice({ title: '未输入链接', message: '请先粘贴视频链接，再点「添加任务」。', kind: 'warning' })
        return false
      }
      const ok = await run('addLink', { op: 'pipeline.addLink', params: { url: trimmed } })
      if (ok) showNotice({ title: '任务已加入队列', message: '链接任务将按流水线顺序推进。', kind: 'success' })
      return ok
    },
    [run, showNotice]
  )

  const addInputs = useCallback(
    async (paths: string[]): Promise<boolean> => {
      const cleaned = paths.map((item) => item.trim()).filter(Boolean)
      if (cleaned.length === 0) {
        showNotice({ title: '未选择输入', message: '请先选择文件或文件夹。', kind: 'warning' })
        return false
      }
      const ok = await run('addInput', { op: 'pipeline.addInput', params: { paths: cleaned } })
      if (ok) showNotice({ title: '输入已接管', message: '任务将按类型自动跳过无需阶段。', kind: 'success' })
      return ok
    },
    [run, showNotice]
  )

  const addText = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim()
      if (!trimmed) {
        showNotice({ title: '文本为空', message: '请粘贴逐行视频链接。', kind: 'warning' })
        return false
      }
      const ok = await run('addText', { op: 'pipeline.addText', params: { text: trimmed } })
      if (ok) showNotice({ title: '文本已导入', message: '有效链接已分别加入流水线。', kind: 'success' })
      return ok
    },
    [run, showNotice]
  )

  const pickInputFile = useCallback(async () => {
    const picked = await pipelineApi.pickMedia({ title: '选择流水线输入文件' })
    if (!picked.ok) {
      showNotice({ title: '文件选择失败', message: picked.error || '未知错误', kind: 'warning' })
      return
    }
    if (picked.canceled || !picked.path) return
    await addInputs([picked.path])
  }, [pipelineApi, addInputs, showNotice])

  const pickInputFolder = useCallback(async () => {
    const picked = await pipelineApi.browseDir(statusRef.current?.downloadDir || config.values.dirs.download)
    if (!picked.ok) {
      showNotice({ title: '文件夹选择失败', message: picked.error || '未知错误', kind: 'warning' })
      return
    }
    if (picked.canceled || !picked.path) return
    await addInputs([picked.path])
  }, [pipelineApi, addInputs, showNotice, config.values.dirs.download])

  const addDroppedFiles = useCallback(
    async (files: File[]) => {
      const paths = files.map((file) => pipelineApi.pathForFile(file)).filter(Boolean)
      if (paths.length) await addInputs(paths)
    },
    [pipelineApi, addInputs]
  )

  const retryJob = useCallback(
    async (jobId: string) => {
      await run('retry', { op: 'pipeline.retry', params: { jobId } })
    },
    [run]
  )

  const cancelJob = useCallback(
    async (jobId: string) => {
      await run('cancel', { op: 'pipeline.cancel', params: { jobId } })
    },
    [run]
  )

  const retryFailed = useCallback(async () => {
    const jobs = statusRef.current?.jobs ?? []
    const failed = jobs.filter((job: PipelineJob) => job.status === 'failed')
    if (failed.length === 0) {
      showNotice({ title: '没有失败项', message: '当前队列里没有处于失败状态的任务。', kind: 'info' })
      return
    }
    for (const job of failed) {
      // 逐条重试；每条响应带回的全量快照会依次覆盖合并态。
      // eslint-disable-next-line no-await-in-loop
      await run('retry', { op: 'pipeline.retry', params: { jobId: job.id } })
    }
  }, [run, showNotice])

  const clear = useCallback(async () => {
    await run('clear', { op: 'pipeline.clear' })
  }, [run])

  const scan = useCallback(async () => {
    await run('scan', { op: 'pipeline.scan' })
  }, [run])

  const setAuto = useCallback(
    async (flag: boolean) => {
      await run('setAuto', { op: 'pipeline.setAuto', params: { flag } })
    },
    [run]
  )

  const setWorkers = useCallback(
    async (workers: number) => {
      const clamped = Math.max(PIPELINE_WORKERS_MIN, Math.min(PIPELINE_WORKERS_MAX, Math.round(workers)))
      if (clamped !== workers) {
        showNotice({
          title: '并发槽已钳制',
          message: `并发槽范围为 ${PIPELINE_WORKERS_MIN}–${PIPELINE_WORKERS_MAX}，已按 ${clamped} 提交。`,
          kind: 'warning'
        })
      }
      await run('setWorkers', { op: 'pipeline.setWorkers', params: { workers: clamped } })
    },
    [run, showNotice]
  )

  const setAsrWorkers = useCallback(
    async (workers: number) => {
      const clamped = Math.max(PIPELINE_WORKERS_MIN, Math.min(PIPELINE_WORKERS_MAX, Math.round(workers)))
      await run('setAsrWorkers', { op: 'pipeline.setAsrWorkers', params: { workers: clamped } })
    },
    [run]
  )

  const setCalibWorkers = useCallback(
    async (workers: number) => {
      const clamped = Math.max(PIPELINE_WORKERS_MIN, Math.min(PIPELINE_WORKERS_MAX, Math.round(workers)))
      await run('setCalibWorkers', { op: 'pipeline.setCalibWorkers', params: { workers: clamped } })
    },
    [run]
  )

  const setDownloadWorkers = useCallback(
    async (workers: number) => {
      const clamped = Math.max(PIPELINE_WORKERS_MIN, Math.min(PIPELINE_WORKERS_MAX, Math.round(workers)))
      await run('setDownloadWorkers', { op: 'pipeline.setDownloadWorkers', params: { workers: clamped } })
    },
    [run]
  )

  const setPublishWorkers = useCallback(
    async (workers: number) => {
      const clamped = Math.max(PIPELINE_WORKERS_MIN, Math.min(PIPELINE_WORKERS_MAX, Math.round(workers)))
      await run('setPublishWorkers', { op: 'pipeline.setPublishWorkers', params: { workers: clamped } })
    },
    [run]
  )

  const setOutputWorkers = useCallback(
    async (workers: number) => {
      const clamped = Math.max(PIPELINE_WORKERS_MIN, Math.min(PIPELINE_WORKERS_MAX, Math.round(workers)))
      await run('setOutputWorkers', { op: 'pipeline.setOutputWorkers', params: { workers: clamped } })
    },
    [run]
  )

  const start = useCallback(async () => {
    await run('start', { op: 'pipeline.start' })
  }, [run])

  const openDownloadDir = useCallback(async () => {
    // 2026-12-08：优先 daemon 快照的真实下载根（engine.get_saved_download_dir），
    // TS config dirs.download 为空时不再误报「未配置下载目录」。
    const target = statusRef.current?.downloadDir || config.values.dirs.download
    if (!target) {
      showNotice({ title: '未配置下载目录', message: '请先在设置中指定下载目录。', kind: 'warning' })
      return
    }
    const result = await pipelineApi.openPath(target, true)
    if (!result.ok) {
      showNotice({ title: '打开目录失败', message: result.error.message, kind: 'warning' })
    }
  }, [pipelineApi, showNotice, config.values.dirs.download])

  const browseDownloadDir = useCallback(async () => {
    const initial = statusRef.current?.downloadDir || config.values.dirs.download
    const result = await pipelineApi.browseDir(initial)
    if (result.canceled) return
    if (!result.ok || !result.path) {
      showNotice({ title: '目录选择失败', message: result.error || '服务未返回路径。', kind: 'warning' })
      return
    }
    const opened = await pipelineApi.openPath(result.path, true)
    if (!opened.ok) {
      showNotice({ title: '定位目录失败', message: opened.error.message, kind: 'warning' })
    }
  }, [pipelineApi, showNotice, config.values.dirs.download])

  return {
    conn,
    connReason,
    status,
    logs,
    busyOp,
    notice,
    streamAvailable: pipelineApi.streamAvailable,
    downloadDir: status?.downloadDir || config.values.dirs.download,
    dismissNotice,
    refresh,
    addLink,
    addInputs,
    addText,
    pickInputFile,
    pickInputFolder,
    addDroppedFiles,
    retryJob,
    cancelJob,
    retryFailed,
    clear,
    scan,
    setAuto,
    setWorkers,
    setAsrWorkers,
    setCalibWorkers,
    setDownloadWorkers,
    setPublishWorkers,
    setOutputWorkers,
    start,
    openDownloadDir,
    browseDownloadDir
  }
}
