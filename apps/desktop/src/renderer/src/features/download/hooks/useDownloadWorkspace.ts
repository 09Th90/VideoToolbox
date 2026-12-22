
/**
 * 下载工作区状态机（视频处理宿主页）。
 *
 * 纪律：
 *   - 不出现 window.* / Node / Electron；所有宿主调用经 ../api；
 *   - 任务状态机只有 排队中 / 下载中 / 取消中 / 已取消 / 完成 / 失败
 *     （契约裁剪：冻结 op 集没有暂停 / 继续）；
 *   - 事件按 ProgressPayload.label 的「[jobId] 」前缀归属任务行
 *     （P2 队列约定：ProgressPayload 无独立 jobId 字段）；
 *   - download:start 的 Promise 只在终态收口，duplicate-queue 时移除刚加的行。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LogLevel } from '../../../../../shared/contracts/common'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type {
  DownloadFormatOption,
  DownloadProbeResult,
  DownloadRunResult
} from '../../../../../shared/contracts/media'
import type { JobSnapshot, JobStatus } from '../../../../../shared/job-contract'
import type { FeatureConfigApi, FeatureEventsApi } from '../../../app/feature-types'
import type { LogEntry } from '../../../ui/primitives'
import { consumeDownloadUrl, onIntake } from '../../../app/intake'
import { onJobEvent, sendJobCommand } from '../../../lib/job-controls'
import { fmtBytes, fmtDuration, nowClock } from '../../../lib/format'
import { useToast } from '../../../ui/primitives'
import {
  cancelDownload,
  probeQualities,
  readClipboardText,
  readDownloadDir,
  saveDownloadDir,
  startDownload,
  writeClipboardText
} from '../api'

/** 并发上限硬范围（与主进程 clampConcurrency 一致）；config 为唯一可写真源。 */
export const DOWNLOAD_CONCURRENCY_MIN = 1
export const DOWNLOAD_CONCURRENCY_MAX = 6

/** 日志分桶上限（scope=download 单桶，含队列与 merge/split 面板日志）。 */
export const DOWNLOAD_LOG_LIMIT = 1500

/** 下载任务状态（ADR-110：暂停/继续/重试经统一 Job 平面）。 */
export type DownloadTaskState =
  | 'queued'
  | 'downloading'
  | 'pausing'
  | 'paused'
  | 'resuming'
  | 'cancelling'
  | 'canceled'
  | 'completed'
  | 'failed'

export const DOWNLOAD_STATE_TEXT: Record<DownloadTaskState, string> = {
  queued: '排队中',
  downloading: '下载中',
  pausing: '暂停中',
  paused: '已暂停',
  resuming: '继续中',
  cancelling: '取消中',
  canceled: '已取消',
  completed: '完成',
  failed: '失败'
}

const TERMINAL_STATES: ReadonlySet<DownloadTaskState> = new Set(['canceled', 'completed', 'failed'])

/** JobSnapshot.status → 下载行状态。 */
const JOB_STATUS_TO_TASK_STATE: Record<JobStatus, DownloadTaskState> = {
  queued: 'queued',
  running: 'downloading',
  pausing: 'pausing',
  paused: 'paused',
  resuming: 'resuming',
  canceling: 'cancelling',
  succeeded: 'completed',
  failed: 'failed',
  canceled: 'canceled'
}

export interface DownloadTaskRow {
  jobId: string
  url: string
  /** 选择档位的 formatId（服务侧查重键之一）。 */
  formatId: string
  quality: string
  state: DownloadTaskState
  pct: number
  /** 字节/秒；未知为 null。 */
  speed: number | null
  /** 剩余秒数；未知为 null。 */
  eta: number | null
  /** 最近一条进度明细（如「[1/3] 提取视频信息 …」）。 */
  detail: string
  /** 终态后的任务文件夹（result.dir；完成前为空）。 */
  dir: string
  /** error.partialOutput：任务目录存在残留。 */
  partial: boolean
  error: string | null
  /** 当前 attempt；>1 表示经过重试。 */
  attempt: number
  /** JobManager 当前是否仍允许重试（终态后由快照 capabilities.retry 给出）。 */
  canRetry: boolean
}

export interface QualityOption {
  format: DownloadFormatOption
  label: string
  recommended: boolean
}

/** Qt 同款画质行文案：`1080p 60fps   ~152.1 MB   （最高，推荐）`。 */
export function formatQualityLabel(format: DownloadFormatOption, recommended: boolean): string {
  const size = format.filesize ?? format.filesizeApprox ?? 0
  const fps = Math.round(format.fps ?? 0)
  return `${format.height}p ${fps}fps   ~${fmtBytes(size || undefined)}${recommended ? '   （最高，推荐）' : ''}`
}

const QUALITY_PLACEHOLDER = '粘贴链接并点「检测画质」，这里会列出可用格式'

/** 队列状态进度标签 → 行状态（「[jobId] 排队中 / 下载中」）。 */
const QUEUE_STATE_LABELS: Record<string, DownloadTaskState> = {
  排队中: 'queued',
  下载中: 'downloading'
}

/** `[jobId] 其余文本`（R5 集成约定，见 download-queue.ts adapterDepsFor）。 */
const JOB_LABEL_RE = /^\[([^\]]+)\]\s*(.*)$/

const ACTIVE_STATES: ReadonlySet<DownloadTaskState> = new Set([
  'queued',
  'downloading',
  'pausing',
  'paused',
  'resuming',
  'cancelling'
])

export interface DownloadWorkspace {
  url: string
  setUrl: (value: string) => void
  pasteUrl: () => Promise<void>
  probing: boolean
  probe: DownloadProbeResult | null
  detectedUrl: string
  qualities: QualityOption[]
  qualityPlaceholder: string
  selectedQuality: number
  selectQuality: (index: number) => void
  withSubs: boolean
  setWithSubs: (value: boolean) => void
  withDanmaku: boolean
  setWithDanmaku: (value: boolean) => void
  saveDir: string
  setSaveDirDraft: (value: string) => void
  commitSaveDir: (value?: string) => Promise<void>
  /** 检测当前链接的可用画质（进行中禁用按钮）。 */
  detect: () => Promise<void>
  tasks: DownloadTaskRow[]
  selectedJobId: string | null
  selectTask: (jobId: string) => void
  selectedProgress: { pct: number; label: string }
  canStart: boolean
  submitByEnter: () => Promise<void>
  addDownload: () => Promise<void>
  cancelSelected: () => Promise<void>
  pauseSelected: () => Promise<void>
  resumeSelected: () => Promise<void>
  retrySelected: () => Promise<void>
  clearFinished: () => void
  logs: LogEntry[]
  pushLog: (text: string, level?: LogLevel) => void
  copyPath: (text: string) => Promise<void>
  /** 最近一次探测到的标题（画质卡片副标题用；未探测为空）。 */
  probeTitle: string
  /** 下载并发上限（config.values.downloads.maxConcurrent 的镜像）。 */
  concurrency: number
  /** 改并发：写 config；主进程 config:set 会热更新队列。 */
  setConcurrency: (value: number) => Promise<void>
}

/** 用统一 Job 快照更新下载任务行（纯函数，便于单测）。 */
export function applyJobSnapshotToTask(
  task: DownloadTaskRow,
  snapshot: JobSnapshot
): DownloadTaskRow {
  const state = JOB_STATUS_TO_TASK_STATE[snapshot.status] ?? task.state
  const next: DownloadTaskRow = {
    ...task,
    state,
    attempt: snapshot.attempt,
    canRetry: snapshot.capabilities.retry
  }
  switch (snapshot.status) {
    case 'queued':
      return { ...next, pct: 0, speed: null, eta: null, detail: '排队中', error: null }
    case 'running':
      return {
        ...next,
        pct: snapshot.progress !== null ? snapshot.progress : task.pct,
        speed: snapshot.speed,
        eta: snapshot.eta,
        detail: snapshot.stage || task.detail,
        error: null
      }
    case 'pausing':
      return { ...next, speed: 0, eta: null, detail: snapshot.message || '暂停中' }
    case 'paused':
      return { ...next, speed: 0, eta: null, detail: snapshot.stage || '已暂停' }
    case 'resuming':
      return { ...next, speed: null, eta: null, detail: snapshot.message || '继续中' }
    case 'canceling':
      return { ...next, speed: 0, eta: null, detail: snapshot.message || '取消中' }
    case 'succeeded':
      return {
        ...next,
        pct: 100,
        speed: null,
        eta: null,
        detail: '',
        error: null,
        partial: false,
        dir: task.dir || snapshot.resultSummary || ''
      }
    case 'failed':
      return {
        ...next,
        pct: 0,
        speed: null,
        eta: null,
        detail: '',
        partial: snapshot.error?.partialOutput === true,
        error: snapshot.error?.message || '未知错误'
      }
    case 'canceled':
      return {
        ...next,
        pct: 0,
        speed: null,
        eta: null,
        detail: '',
        partial: snapshot.error?.partialOutput === true,
        error: snapshot.error?.message || null
      }
  }
}

/** 由主进程 JobSnapshot 重建下载任务行（用于渲染进程崩溃重载 / 页面重建后恢复）。 */
export function taskRowFromJobSnapshot(snapshot: JobSnapshot): DownloadTaskRow {
  const state = JOB_STATUS_TO_TASK_STATE[snapshot.status] ?? 'downloading'
  const base: DownloadTaskRow = {
    jobId: snapshot.id,
    url: snapshot.title || snapshot.id,
    formatId: '',
    quality: '后台恢复',
    state,
    pct: snapshot.progress !== null ? snapshot.progress : 0,
    speed: snapshot.speed,
    eta: snapshot.eta,
    detail: snapshot.stage || snapshot.message || '后台任务进行中',
    dir: '',
    partial: false,
    error: null,
    attempt: snapshot.attempt,
    canRetry: snapshot.capabilities.retry
  }
  return applyJobSnapshotToTask(base, snapshot)
}

export function useDownloadWorkspace({
  api,
  events,
  config
}: {
  api: SubtitleApi
  events: FeatureEventsApi
  config: FeatureConfigApi
}): DownloadWorkspace {
  const toast = useToast()

  const [url, setUrl] = useState('')
  const [probing, setProbing] = useState(false)
  const [probe, setProbe] = useState<DownloadProbeResult | null>(null)
  /** 本次画质检测结果对应的请求 URL（校验链用它比对，Qt detected_url 同语义）。 */
  const [detectedUrl, setDetectedUrl] = useState('')
  const [selectedQuality, setSelectedQuality] = useState(-1)
  const [withSubs, setWithSubs] = useState(true)
  const [withDanmaku, setWithDanmaku] = useState(true)
  const [saveDir, setSaveDir] = useState('')
  const [tasks, setTasks] = useState<DownloadTaskRow[]>([])
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [concurrency, setConcurrencyState] = useState(
    config.values.downloads.maxConcurrent
  )

  const seqRef = useRef(0)
  const tasksRef = useRef<DownloadTaskRow[]>([])
  tasksRef.current = tasks

  const pendingLogsRef = useRef<LogEntry[]>([])
  const logFlushTimerRef = useRef<number | null>(null)

  const flushLogs = useCallback(() => {
    logFlushTimerRef.current = null
    if (pendingLogsRef.current.length === 0) return
    const batch = pendingLogsRef.current
    pendingLogsRef.current = []
    setLogs((previous) => {
      const next = previous.length > 0 ? [...previous, ...batch] : batch
      return next.length > DOWNLOAD_LOG_LIMIT ? next.slice(next.length - DOWNLOAD_LOG_LIMIT) : next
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

  const pushLog = useCallback((text: string, level: LogLevel = 'dim') => {
    pendingLogsRef.current.push({ time: nowClock(), text, tone: level })
    if (pendingLogsRef.current.length > DOWNLOAD_LOG_LIMIT) {
      pendingLogsRef.current = pendingLogsRef.current.slice(-DOWNLOAD_LOG_LIMIT)
    }
    if (logFlushTimerRef.current === null) {
      logFlushTimerRef.current = window.setTimeout(flushLogs, 120)
    }
  }, [flushLogs])

  /* ---------------- 并发上限：config 是唯一真源 ---------------- */
  useEffect(() => {
    setConcurrencyState(config.values.downloads.maxConcurrent)
  }, [config.values.downloads.maxConcurrent])

  const setConcurrency = useCallback(
    async (value: number): Promise<void> => {
      const next = Math.max(
        DOWNLOAD_CONCURRENCY_MIN,
        Math.min(DOWNLOAD_CONCURRENCY_MAX, Math.trunc(value))
      )
      const previous = config.values.downloads.maxConcurrent
      if (next === previous) {
        setConcurrencyState(previous)
        return
      }
      setConcurrencyState(next) // 先回显滚轮/输入，失败再回滚
      try {
        await config.save({ downloads: { maxConcurrent: next } })
        pushLog(
          `[设置] 下载并发上限已改为 ${next}（运行中的任务不受影响，空槽后按新上限补位）`,
          'ok'
        )
        toast('下载并发上限', `已改为 ${next}`, 'success')
      } catch (error) {
        setConcurrencyState(previous)
        const message = error instanceof Error ? error.message : String(error)
        pushLog(`[设置] 并发上限保存失败：${message}`, 'err')
        toast('并发上限保存失败', message, 'error')
      }
    },
    [config, pushLog, toast]
  )

  /* ---------------- 首页带入的链接（原版任务创建 → 视频下载） ---------------- */
  useEffect(() => {
    const take = (): void => {
      const pending = consumeDownloadUrl()
      if (pending) setUrl(pending)
    }
    take()
    return onIntake(take)
  }, [])

  /* ---------------- 事件：日志分桶 + 进度归属任务行 ---------------- */
  useEffect(() => {
    const offLog = events.onLog((payload) => {
      if (payload.scope !== 'download') return
      pushLog(payload.text, payload.level)
    })
    const offProgress = events.onProgress((payload) => {
      if (payload.scope !== 'download') return
      const match = JOB_LABEL_RE.exec(payload.label)
      if (!match) return // merge/split 面板的进度没有 jobId 前缀，不归属任务行
      const jobId = match[1]
      const rest = match[2].trim()
      const stateLabel = QUEUE_STATE_LABELS[rest]
      setTasks((previous) =>
        previous.map((task) => {
          if (task.jobId !== jobId) return task
          if (TERMINAL_STATES.has(task.state)) return task
          if (task.state === 'cancelling' || task.state === 'pausing' || task.state === 'paused') {
            return task
          }
          if (stateLabel) {
            const state = stateLabel
            return { ...task, state, pct: stateLabel === 'queued' ? 0 : task.pct, detail: rest }
          }
          return {
            ...task,
            state: 'downloading',
            pct: payload.pct,
            detail: rest || task.detail
          }
        })
      )
    })
    const upsertFromSnapshot = (snapshot: JobSnapshot): boolean => {
      const mapped = JOB_STATUS_TO_TASK_STATE[snapshot.status]
      const isActive = mapped !== undefined && !TERMINAL_STATES.has(mapped)
      let added = false
      setTasks((previous) => {
        const idx = previous.findIndex((task) => task.jobId === snapshot.id)
        if (idx >= 0) {
          const next = [...previous]
          next[idx] = applyJobSnapshotToTask(previous[idx], snapshot)
          return next
        }
        if (!isActive) return previous
        added = true
        return [...previous, taskRowFromJobSnapshot(snapshot)]
      })
      if (added) {
        setSelectedJobId((current) => current || snapshot.id)
      }
      return added
    }
    const offJob = onJobEvent((event) => {
      const snapshot = event.snapshot
      if (snapshot.kind !== 'download') return
      upsertFromSnapshot(snapshot)
    })
    // 渲染进程崩溃重载或切页重建时，主动从主进程 JobManager 拉取进行中的下载任务。
    let alive = true
    void sendJobCommand({ action: 'list' }).then((result) => {
      if (!alive || !result.ok || !('jobs' in result)) return
      const activeDownloads = result.jobs.filter((job) => {
        if (job.kind !== 'download') return false
        const mapped = JOB_STATUS_TO_TASK_STATE[job.status]
        return mapped !== undefined && !TERMINAL_STATES.has(mapped)
      })
      if (activeDownloads.length === 0) return
      let restored = 0
      for (const job of activeDownloads) {
        if (upsertFromSnapshot(job)) restored += 1
      }
      if (restored > 0) {
        pushLog(`[恢复] 已从后台恢复 ${restored} 个进行中的下载任务`, 'info')
      }
    })
    return () => {
      alive = false
      offLog()
      offProgress()
      offJob()
    }
  }, [events, pushLog])

  /* ---------------- 保存位置（Python 设置唯一真源） ---------------- */
  useEffect(() => {
    let alive = true
    void readDownloadDir(api).then((dir) => {
      if (!alive) return
      if (dir) setSaveDir(dir)
      else pushLog('[设置] 未能读取保存位置快照；留空时由服务端按 Python 设置决定目录。', 'warn')
    })
    return () => {
      alive = false
    }
  }, [api, pushLog])

  const commitSaveDir = async (value?: string): Promise<void> => {
    const target = (value ?? saveDir).trim()
    if (!target) {
      toast('保存位置', '请先填写或选择目录', 'warning')
      return
    }
    setSaveDir(target)
    const result = await saveDownloadDir(api, target)
    if (result.ok) {
      pushLog(`[设置] 保存位置已改为：${target}（已记住）`, 'ok')
      toast('保存位置已保存', target, 'success')
    } else {
      pushLog('[设置] ' + (result.error || '保存失败'), 'err')
      toast('保存位置', result.error || '保存失败', 'error')
    }
  }

  /* ---------------- 画质探测 ---------------- */
  const qualities = useMemo<QualityOption[]>(() => {
    if (!probe || !probe.ok) return []
    return probe.formats.map((format, index) => ({
      format,
      label: formatQualityLabel(format, index === 0),
      recommended: index === 0
    }))
  }, [probe])

  const pasteUrl = async (): Promise<void> => {
    const text = await readClipboardText()
    if (!text) {
      toast('粘贴', '剪贴板为空或不可读取', 'warning')
      return
    }
    setUrl(text)
  }

  const detect = async (): Promise<void> => {
    const target = url.trim()
    if (!target.toLowerCase().startsWith('http')) {
      toast('提示', '请先填入有效的 http 链接', 'warning')
      pushLog('[提示] 请先填入有效的 http 链接', 'err')
      return
    }
    if (probing) return
    setProbing(true)
    pushLog('[信息] 正在检测可用画质 ...', 'dim')
    const result = await probeQualities(api, target)
    setProbing(false)
    if (!result.ok) {
      setProbe(null)
      setDetectedUrl('')
      setSelectedQuality(-1)
      const message = result.error?.message || '未找到 ≥720p 格式'
      pushLog(`[错误] 画质检测失败：${message}`, 'err')
      toast('画质检测失败', message, 'error')
      return
    }
    setProbe(result)
    setDetectedUrl(target)
    setSelectedQuality(result.formats.length > 0 ? 0 : -1)
    pushLog(`[OK] 检测到 ${result.formats.length} 档画质；点击「加入并行下载」后可继续添加新链接`, 'ok')
  }

  const probeTitle = probe && probe.ok ? probe.title : ''

  /* ---------------- 加入并行下载 ---------------- */
  const nextJobId = (): string => {
    seqRef.current += 1
    return `dl-${nowClock().replace(/:/g, '')}-${seqRef.current}`
  }

  const finalizeTask = useCallback(
    (jobId: string, result: DownloadRunResult): void => {
      setTasks((previous) => {
        const index = previous.findIndex((task) => task.jobId === jobId)
        if (index < 0) return previous
        const next = previous.slice()
        if (result.ok) {
          next[index] = {
            ...next[index],
            state: 'completed',
            pct: 100,
            detail: '',
            dir: result.dir,
            error: null
          }
        } else {
          const partial = result.error?.partialOutput === true
          next[index] = {
            ...next[index],
            state: result.status === 'canceled' ? 'canceled' : 'failed',
            pct: 0,
            detail: '',
            partial,
            error: result.error?.message || '未知错误'
          }
        }
        return next
      })

      if (result.ok) {
        pushLog(`[任务 ${jobId}] [完成] 已打包到独立文件夹: ${result.dir}`, 'ok')
        toast('下载完成', `${result.title || jobId} → ${result.dir}`, 'success')
        return
      }
      if (result.status === 'canceled') {
        pushLog(`[任务 ${jobId}] [已取消] 未完成的部分已清理`, 'err')
        if (result.error?.partialOutput) {
          pushLog(`[任务 ${jobId}] 任务目录存在残留文件。`, 'warn')
        }
        toast('下载已取消', result.error?.message || jobId, 'info')
        return
      }
      // failed / timeout（duplicate-queue 在 addDownload 里单独兜底）
      pushLog(`[任务 ${jobId}] [错误] 下载失败：${result.error?.message || '未知错误'}`, 'err')
      if (result.error?.partialOutput) {
        pushLog(`[任务 ${jobId}] 任务目录存在残留文件，未当作完成。`, 'warn')
      }
      toast('下载失败', result.error?.message || '未知错误', 'error')
    },
    [pushLog, toast]
  )

  const addDownload = async (): Promise<void> => {
    const target = url.trim()
    // 校验链照 Qt：http → 已检测且 URL 一致 → 已选档 → 本地查重。
    if (!target.toLowerCase().startsWith('http')) {
      toast('提示', '请先填入有效的 http 链接', 'warning')
      pushLog('[提示] 请先填入有效的 http 链接', 'err')
      return
    }
    if (!probe || !probe.ok || qualities.length === 0 || target !== detectedUrl) {
      toast('提示', '当前链接尚未检测画质，请先点击「检测画质」', 'warning')
      pushLog('[提示] 当前链接尚未检测画质，请先点击「检测画质」', 'err')
      return
    }
    if (selectedQuality < 0 || selectedQuality >= qualities.length) {
      toast('提示', '请选择一档画质', 'warning')
      pushLog('[提示] 请选择一档画质', 'err')
      return
    }
    const chosen = qualities[selectedQuality]
    const duplicate = tasksRef.current.find(
      (task) =>
        task.url === target &&
        task.formatId === chosen.format.formatId &&
        ACTIVE_STATES.has(task.state)
    )
    if (duplicate) {
      setSelectedJobId(duplicate.jobId)
      toast('提示', '这个视频已在队列中，无需重复添加', 'info')
      return
    }

    const jobId = nextJobId()
    const row: DownloadTaskRow = {
      jobId,
      url: target,
      formatId: chosen.format.formatId,
      quality: `${chosen.format.height}p`,
      state: 'queued',
      pct: 0,
      speed: null,
      eta: null,
      detail: '排队中',
      dir: '',
      partial: false,
      error: null,
      attempt: 1,
      canRetry: false
    }
    setTasks((previous) => [...previous, row])
    setSelectedJobId(jobId)
    const subNote = withSubs ? '（含字幕）' : ''
    const dmNote = withDanmaku ? '（含弹幕 JSON）' : ''
    pushLog(
      `[任务 ${jobId}] ${chosen.format.height}p 已加入队列${subNote}${dmNote}${saveDir ? ` → ${saveDir}` : ''}`,
      'dim'
    )
    pushLog('[提示] 达到并发上限后会等待槽位；可继续检测并添加下一个视频', 'dim')

    const result = await startDownload(api, {
      jobId,
      url: target,
      formatId: chosen.format.formatId,
      height: chosen.format.height,
      // 保存位置显式带上：settings-store 的 dirs.download 与 Python 引擎的
      // legacy download_dir 已不同源，只传 null 会让引擎落回 data/downloads。
      dir: saveDir.trim() || null,
      withSubs,
      withDanmaku,
      timeoutMs: 0
    })

    if (!result.ok && result.error?.code === 'duplicate-queue') {
      // 服务侧查重兜底：移除刚加的行，选中已存在的同任务（Qt 同语义）。
      const existing = tasksRef.current.find(
        (task) =>
          task.jobId !== jobId &&
          task.url === target &&
          task.formatId === chosen.format.formatId &&
          ACTIVE_STATES.has(task.state)
      )
      setTasks((previous) => previous.filter((task) => task.jobId !== jobId))
      if (existing) setSelectedJobId(existing.jobId)
      toast('提示', '这个视频已在队列中，无需重复添加', 'info')
      return
    }
    finalizeTask(jobId, result)
  }

  /* ---------------- 取消选中 ---------------- */
  const cancelSelected = async (): Promise<void> => {
    const task = tasksRef.current.find((item) => item.jobId === selectedJobId)
    if (!task) {
      toast('提示', '请先在任务列表中选中要取消的任务', 'warning')
      return
    }
    if (TERMINAL_STATES.has(task.state)) {
      toast('提示', `任务 ${task.jobId} 已结束（${DOWNLOAD_STATE_TEXT[task.state]}），无需取消`, 'info')
      return
    }
    if (task.state === 'cancelling') return
    const previousState = task.state
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId ? { ...item, state: 'cancelling', detail: '取消中' } : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 已请求取消，正在停止下载并清理临时文件 ...`, 'err')
    const result = await cancelDownload(api, { jobId: task.jobId, waitMs: 5000 })
    if (result.ok) {
      if (result.state === 'cancelling') {
        pushLog(`[任务 ${task.jobId}] 取消请求已受理；终态由下载任务收口。`, 'dim')
      } else if (result.state === 'not-running') {
        pushLog(`[任务 ${task.jobId}] 任务不在运行（${result.state}）。`, 'dim')
      }
      // cancelled / completed / failed 的终态由 download:start 的 Promise 收口。
      return
    }
    // 取消请求本身失败：回滚状态，任务继续按原状态运行。
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId && item.state === 'cancelling'
          ? { ...item, state: previousState, detail: '' }
          : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 取消失败：${result.error?.message || '未知错误'}`, 'err')
    toast('取消失败', result.error?.message || '未知错误', 'error')
  }

  /* ---------------- 暂停 / 继续 / 重试（统一 Job 平面） ---------------- */
  const pauseSelected = async (): Promise<void> => {
    const task = tasksRef.current.find((item) => item.jobId === selectedJobId)
    if (!task) {
      toast('提示', '请先在任务列表中选中要暂停的任务', 'warning')
      return
    }
    if (task.state !== 'downloading') {
      toast('提示', `任务 ${task.jobId} 当前为「${DOWNLOAD_STATE_TEXT[task.state]}」，不能暂停`, 'info')
      return
    }
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId
          ? { ...item, state: 'pausing', speed: 0, eta: null, detail: '正在暂停…' }
          : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 正在暂停下载（保留已下载分片）…`, 'dim')
    const result = await sendJobCommand({ action: 'pause', jobId: task.jobId })
    if (result.ok) return
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId && item.state === 'pausing'
          ? { ...item, state: 'downloading', detail: task.detail }
          : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 暂停失败：${result.error.message}`, 'err')
    toast('暂停失败', result.error.message, 'error')
  }

  const resumeSelected = async (): Promise<void> => {
    const task = tasksRef.current.find((item) => item.jobId === selectedJobId)
    if (!task) {
      toast('提示', '请先在任务列表中选中要继续的任务', 'warning')
      return
    }
    if (task.state !== 'paused') {
      toast('提示', `任务 ${task.jobId} 当前为「${DOWNLOAD_STATE_TEXT[task.state]}」，无需继续`, 'info')
      return
    }
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId
          ? { ...item, state: 'resuming', detail: '等待恢复…' }
          : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 请求继续下载…`, 'dim')
    const result = await sendJobCommand({ action: 'resume', jobId: task.jobId })
    if (result.ok) return
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId && item.state === 'resuming'
          ? { ...item, state: 'paused', detail: task.detail }
          : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 继续失败：${result.error.message}`, 'err')
    toast('继续失败', result.error.message, 'error')
  }

  const retrySelected = async (): Promise<void> => {
    const task = tasksRef.current.find((item) => item.jobId === selectedJobId)
    if (!task) {
      toast('提示', '请先在任务列表中选中要重试的任务', 'warning')
      return
    }
    if ((task.state !== 'failed' && task.state !== 'canceled') || !task.canRetry) {
      toast('提示', `任务 ${task.jobId} 当前不能重试`, 'info')
      return
    }
    setTasks((list) =>
      list.map((item) =>
        item.jobId === task.jobId
          ? {
              ...item,
              state: 'queued',
              pct: 0,
              speed: null,
              eta: null,
              detail: '排队中',
              error: null,
              partial: false
            }
          : item
      )
    )
    pushLog(`[任务 ${task.jobId}] 请求重试下载…`, 'dim')
    const result = await sendJobCommand({ action: 'retry', jobId: task.jobId })
    if (result.ok) return
    setTasks((list) => list.map((item) => (item.jobId === task.jobId ? task : item)))
    pushLog(`[任务 ${task.jobId}] 重试失败：${result.error.message}`, 'err')
    toast('重试失败', result.error.message, 'error')
  }

  const selectTask = (jobId: string): void => setSelectedJobId(jobId)

  const clearFinished = (): void => {
    const before = tasksRef.current
    const kept = before.filter((task) => !TERMINAL_STATES.has(task.state))
    const removed = before.length - kept.length
    if (removed === 0) return
    setTasks(kept)
    if (selectedJobId && !kept.some((task) => task.jobId === selectedJobId)) {
      setSelectedJobId(kept[0]?.jobId ?? null)
    }
    pushLog(`[队列] 已清理 ${removed} 个已结束任务`, 'dim')
  }

  const urlMatched = url.trim().length > 0 && url.trim() === detectedUrl
  const canStart = qualities.length > 0 && selectedQuality >= 0 && urlMatched

  const submitByEnter = async (): Promise<void> => {
    if (probing) return
    if (canStart) {
      await addDownload()
    } else {
      await detect()
    }
  }

  const selectedTask = tasks.find((task) => task.jobId === selectedJobId) || null
  const selectedProgress = useMemo(() => {
    if (!selectedTask) return { pct: 0, label: '等待检测' }
    if (selectedTask.state === 'downloading') {
      const parts = [`${selectedTask.pct.toFixed(1)}%`]
      if (selectedTask.speed !== null && selectedTask.speed > 0) {
        parts.push(`${fmtBytes(selectedTask.speed)}/s`)
      }
      if (selectedTask.eta !== null && selectedTask.eta >= 0) {
        parts.push(`剩余 ${fmtDuration(selectedTask.eta)}`)
      }
      return { pct: selectedTask.pct, label: parts.join(' · ') }
    }
    return { pct: selectedTask.state === 'queued' ? 0 : selectedTask.pct, label: DOWNLOAD_STATE_TEXT[selectedTask.state] }
  }, [selectedTask])

  const copyPath = async (text: string): Promise<void> => {
    try {
      await writeClipboardText(text)
      toast('已复制', text, 'success')
    } catch (error) {
      toast('复制失败', error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return {
    url,
    setUrl,
    pasteUrl,
    probing,
    probe,
    detectedUrl,
    qualities,
    qualityPlaceholder: QUALITY_PLACEHOLDER,
    selectedQuality,
    selectQuality: setSelectedQuality,
    withSubs,
    setWithSubs,
    withDanmaku,
    setWithDanmaku,
    saveDir,
    setSaveDirDraft: setSaveDir,
    commitSaveDir,
    detect,
    tasks,
    selectedJobId,
    selectTask,
    selectedProgress,
    canStart,
    submitByEnter,
    addDownload,
    cancelSelected,
    pauseSelected,
    resumeSelected,
    retrySelected,
    clearFinished,
    logs,
    pushLog,
    copyPath,
    probeTitle,
    concurrency,
    setConcurrency
  }
}

/** 显示用链接截断（Qt `_display_url` 同款：过长省中段）。 */
export function displayUrl(url: string, limit = 44): string {
  const value = url.trim()
  if (value.length <= limit) return value
  const head = value.slice(0, Math.ceil((limit - 1) / 2))
  const tail = value.slice(-Math.floor((limit - 1) / 2))
  return `${head}…${tail}`
}
