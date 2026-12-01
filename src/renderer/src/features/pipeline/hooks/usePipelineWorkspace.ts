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
import type {
  PipelineCommandAction,
  PipelineErrorCode,
  PipelineJob,
  PipelineLogEvent,
  PipelineOpResult,
  PipelineStateEvent,
  PipelineStatus,
  SubtitleApi
} from '../../../../../shared/types'
import type { FeatureConfigApi, FeatureEventsApi, FeatureShellContext } from '../../../app/feature-types'
import type { LogTone } from '../../../ui/primitives'
import { nowClock } from '../../../lib/format'
import { createPipelineApi } from '../api'
import type { PipelineApiBoundary } from '../api'
import type { PipelineConnStatus, PipelineLogLine, PipelineNotice } from '../types'
import { LOG_BUFFER_LIMIT, PIPELINE_WORKERS_MAX, PIPELINE_WORKERS_MIN } from '../types'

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

/** 从 op 响应 result 中取全量快照：status op 的 result 本身即快照，其余变体挂在 status 字段。 */
function extractStatus(result: PipelineOpResult): PipelineStatus | undefined {
  if (isStatus(result)) return result
  const nested = (result as { status?: PipelineStatus }).status
  return isStatus(nested) ? nested : undefined
}

/** 差分合并：changed.jobs 按 id 合并去重，removed 剔除；未变化字段沿用旧快照。 */
function applyDiff(prev: PipelineStatus | null, event: PipelineStateEvent): PipelineStatus {
  const base: PipelineStatus = prev ?? { auto: false, workers: 3, running: [], jobs: [] }
  const next: PipelineStatus = {
    auto: event.changed.auto ?? base.auto,
    workers: event.changed.workers ?? base.workers,
    running: event.changed.running ?? base.running,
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
  retry: '重试任务',
  clear: '清空进度',
  scan: '立即扫描',
  setAuto: '自动开关',
  setWorkers: '并发槽'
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
  retryJob: (jobId: string) => Promise<void>
  retryFailed: () => Promise<void>
  clear: () => Promise<void>
  scan: () => Promise<void>
  setAuto: (flag: boolean) => Promise<void>
  setWorkers: (workers: number) => Promise<void>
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

  const applyStatus = useCallback((full: PipelineStatus) => {
    statusRef.current = full
    setStatus(full)
  }, [])

  const pushLog = useCallback((tone: LogTone, text: string) => {
    setLogs((previous) => {
      const next = [...previous, { time: nowClock(), text, tone }]
      return next.length > LOG_BUFFER_LIMIT ? next.slice(next.length - LOG_BUFFER_LIMIT) : next
    })
  }, [])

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
  }, [pipelineApi, applyStatus, pushLog])

  // 订阅独立事件平面；首拉全量。卸载只退订，不 terminate（D4）。
  useEffect(() => {
    const offState = pipelineApi.onState((event: PipelineStateEvent) => {
      if (event.seq <= lastSeqRef.current) return // 乱序 / 过期帧丢弃
      lastSeqRef.current = event.seq
      setStatus((previous) => applyDiff(previous, event))
    })
    const offLog = pipelineApi.onLog((event: PipelineLogEvent) => {
      pushLog(event.level, event.message)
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

  const retryJob = useCallback(
    async (jobId: string) => {
      await run('retry', { op: 'pipeline.retry', params: { jobId } })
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

  const start = useCallback(async () => {
    await run('start', { op: 'pipeline.start' })
  }, [run])

  const openDownloadDir = useCallback(async () => {
    const target = config.values.dirs.download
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
    const result = await pipelineApi.browseDir(config.values.dirs.download)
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
    downloadDir: config.values.dirs.download,
    dismissNotice,
    refresh,
    addLink,
    retryJob,
    retryFailed,
    clear,
    scan,
    setAuto,
    setWorkers,
    start,
    openDownloadDir,
    browseDownloadDir
  }
}
