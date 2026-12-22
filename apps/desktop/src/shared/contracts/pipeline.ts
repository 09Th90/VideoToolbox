/**
 * 流水线域契约：阶段、作业状态、命令、事件与错误。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

/* ------------------------------------------------------------------ *
 * 流水线（Round8 B-2）：pipeline.command 业务通道（34 通道契约）；
 * pipeline:state / pipeline:log 为独立事件平面（同 player:state 口径，不计业务通道）。
 * 信封与 contracts/pipeline-service.schema.json 逐字对齐；10 个 op（2026-12-08 增 cancel），不补 setAiCalib。
 * ------------------------------------------------------------------ */

/** 8 个阶段 key（schema StageState.key 枚举）。 */
export type PipelineStageKey =
  | 'download'
  | 'merge'
  | 'transcribe'
  | 'translate'
  | 'calib1'
  | 'calib2'
  | 'publish'
  | 'package'

/** 七态视觉：WAITING/READY/RUNNING/DONE/FAILED/SKIPPED/CANCELLED。 */
export type PipelineStageState = 'waiting' | 'ready' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled'

export type PipelineJobKind = 'link' | 'watch' | 'video' | 'audio' | 'subtitle'

/** 单个阶段条目（schema StageState）。 */
export interface PipelineStage {
  key: PipelineStageKey
  label: string
  state: PipelineStageState
  error: string
  reason: string
  out: string
}

/** 单个任务条目（schema PipelineJob）。 */
export interface PipelineJob {
  id: string
  name: string
  kind: PipelineJobKind
  status: PipelineStageState
  /** 人类可读状态文本（与 Qt status_text 同口径；旧 daemon 可能缺失）。 */
  statusText?: string
  video: string
  dir: string
  url: string
  /** 显式文件/文件夹接管的源路径；链接与 watch 任务为空。 */
  sourcePath?: string
  sourceRoot?: string
  skipPackage?: boolean
  /** 下载进度 0–100（校准链不写该字段，恒 0；块进度看 chunkDone/chunkTotal）。 */
  progress: number
  /** 校准块已完成数（修订账本 head 中 committed 的块数；无账本的旧任务回退事件流；非校准任务为 0）。 */
  chunkDone?: number
  /** 校准块总数（revisions/plan.json 的块数；旧任务回退 PLAN 事件 chunks 长度；非校准任务为 0）。 */
  chunkTotal?: number
  /** 已提交块覆盖的 cue 数（cue 加权进度分子；旧 daemon 可缺省）。 */
  cueDone?: number
  /** 当前计划全部块的 cue 数（cue 加权进度分母；旧 daemon 可缺省）。 */
  cueTotal?: number
  stages: PipelineStage[]
}

/** 全量状态快照（schema StatusResult）。 */
export interface PipelineStatus {
  auto: boolean
  workers: number
  /** ASR 与校准任务级并发上限；旧 daemon 可缺省。 */
  asrWorkers?: number
  calibWorkers?: number
  /** 独立阶段池上限；旧 daemon 可缺省。 */
  downloadWorkers?: number
  publishWorkers?: number
  outputWorkers?: number
  /** 在跑槽位键 "<jobId>:<stageKey>"。 */
  running: string[]
  jobs: PipelineJob[]
  /** 真实下载根目录（daemon 提供；旧 daemon 可能缺失）。 */
  downloadDir?: string
}

/** 流水线服务错误码（schema ServiceError.code 枚举，不多不少）。 */
export type PipelineErrorCode =
  | 'invalid-request'
  | 'invalid-url'
  | 'job-not-found'
  | 'workers-out-of-range'
  | 'engine-error'
  | 'refuse-prod-state'
  | 'already-running'
  | 'timeout'
  | 'canceled'
  | 'internal'

/** 流水线服务错误（与 LibraryServiceError 同形）。 */
export interface PipelineServiceError {
  code: PipelineErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/** 14 个 op（点分名对齐 schema；含多类型输入与独立并发配置）。 */
export type PipelineOp =
  | 'pipeline.start'
  | 'pipeline.status'
  | 'pipeline.addLink'
  | 'pipeline.addInput'
  | 'pipeline.addText'
  | 'pipeline.retry'
  | 'pipeline.cancel'
  | 'pipeline.clear'
  | 'pipeline.scan'
  | 'pipeline.setAuto'
  | 'pipeline.setWorkers'
  | 'pipeline.setAsrWorkers'
  | 'pipeline.setCalibWorkers'
  | 'pipeline.setDownloadWorkers'
  | 'pipeline.setPublishWorkers'
  | 'pipeline.setOutputWorkers'
  | 'pipeline.quit'

/** pipeline:command 动作联合；params 形状对齐 schema 各 Request。 */
export type PipelineCommandAction =
  | { op: 'pipeline.start'; params?: { igniteExisting?: boolean } }
  | { op: 'pipeline.status' }
  | { op: 'pipeline.addLink'; params: { url: string } }
  | { op: 'pipeline.addInput'; params: { paths: string[] } }
  | { op: 'pipeline.addText'; params: { text: string } }
  | { op: 'pipeline.retry'; params: { jobId: string; stage?: string | null } }
  | { op: 'pipeline.cancel'; params: { jobId: string } }
  | { op: 'pipeline.clear' }
  | { op: 'pipeline.scan' }
  | { op: 'pipeline.setAuto'; params: { flag: boolean } }
  | { op: 'pipeline.setWorkers'; params: { workers: number } }
  | { op: 'pipeline.setAsrWorkers'; params: { workers: number } }
  | { op: 'pipeline.setCalibWorkers'; params: { workers: number } }
  | { op: 'pipeline.setDownloadWorkers'; params: { workers: number } }
  | { op: 'pipeline.setPublishWorkers'; params: { workers: number } }
  | { op: 'pipeline.setOutputWorkers'; params: { workers: number } }
  | { op: 'pipeline.quit' }

/** start 结果（schema Overview；可选带回全量 status 快照）。 */
export interface PipelineStartResult {
  auto: boolean
  workers: number
  jobsCount: number
  status?: PipelineStatus
}

/** addLink 结果（schema AddLinkResult）。 */
export interface PipelineAddLinkResult {
  jobId: string
  message: string
  existing: boolean
  status?: PipelineStatus
}

/** addInput/addText 结果。 */
export interface PipelineAddInputResult {
  jobIds: string[]
  message: string
  status?: PipelineStatus
}

/** retry 结果（schema RetryResult）。 */
export interface PipelineRetryResult {
  ok: boolean
  retried: number
  status?: PipelineStatus
}

/** cancel 结果（schema CancelResult；cancelled=false 表示任务不在运行）。 */
export interface PipelineCancelResult {
  ok: boolean
  cancelled: boolean
  status?: PipelineStatus
}

/** clear 结果（schema ClearResult）。 */
export interface PipelineClearResult {
  now: number
  deferred: number
  status?: PipelineStatus
}

/** scan 结果（schema ScanResult）。 */
export interface PipelineScanResult {
  jobsCount: number
  status?: PipelineStatus
}

/** setAuto 结果（schema SetAutoSuccess.result）。 */
export interface PipelineSetAutoResult {
  auto: boolean
  status?: PipelineStatus
}

/** setWorkers 结果（schema SetWorkersSuccess.result）。 */
export interface PipelineSetWorkersResult {
  workers: number
  status?: PipelineStatus
}

/** quit 结果（schema QuitSuccess.result）。 */
export interface PipelineQuitResult {
  saved: boolean
  status?: PipelineStatus
}

/** 各 op 成功 result 联合；status op 的 result 本身即全量快照。 */
export type PipelineOpResult =
  | PipelineStatus
  | PipelineStartResult
  | PipelineAddLinkResult
  | PipelineAddInputResult
  | PipelineRetryResult
  | PipelineCancelResult
  | PipelineClearResult
  | PipelineScanResult
  | PipelineSetAutoResult
  | PipelineSetWorkersResult
  | PipelineQuitResult

/** pipeline:command 信封：ok 带 result；失败带 PipelineServiceError。 */
export type PipelineCommandResult =
  | { ok: true; status: 'ok'; error: null; result: PipelineOpResult }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; error: PipelineServiceError }

/** pipeline:state 差分事件（schema StateEvent；changed 仅携带变化字段）。 */
export interface PipelineStateEvent {
  type: 'pipeline:state'
  seq: number
  ts: string
  changed: Partial<PipelineStatus> & { jobs?: PipelineJob[] }
  removed: string[]
}

/** pipeline:log 事件（schema LogEvent；message 已脱敏）。 */
export interface PipelineLogEvent {
  type: 'pipeline:log'
  seq: number
  ts: string
  scope: 'pipeline'
  level: 'dim' | 'info' | 'ok' | 'warn' | 'err'
  message: string
}
