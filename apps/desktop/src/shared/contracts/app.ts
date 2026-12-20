/**
 * 应用壳层契约：状态页、窗口、Agent Host、自动化与通用错误。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

/** status / info 两个只读 Python 服务共用的失败码（与设置服务同口径，不含设置专属码）。 */
export type PythonServiceErrorCode =
  | 'python-not-configured'
  | 'python-missing-entry'
  | 'python-spawn-failed'
  | 'python-timeout'
  | 'python-exit'
  | 'python-bad-json'
  | 'python-contract'
  | 'python-rejected'
  | 'unknown'

/** 工具在位性：detail 是 Python 原样返回的路径或缺失说明。 */
export interface StatusToolInfo {
  detail: string
  available: boolean
}

export interface StatusAsrInfo {
  mode: string
  baseUrl: string
  model: string
  ready: boolean
}

export interface StatusAiInfo {
  configured: boolean
  baseUrl: string
  model: string
  visionModel: string
  asr: StatusAsrInfo
}

/** Python registry.probe 的功能可用性结果（默认 find_spec，零副作用）。 */
export interface StatusFeatureInfo {
  id: string
  title: string
  available: boolean
  detail: string
}

/** `status:get` 的类型化快照；字段来自 Python `status --json`。 */
export interface StatusSnapshot {
  version: string
  appRoot: string
  dataRoot: string
  dataDir: string
  python: string
  toolsDir: string
  toolsFiles: string[]
  ffmpeg: StatusToolInfo
  ffprobe: StatusToolInfo
  ytDlp: StatusToolInfo
  deno: StatusToolInfo
  ai: StatusAiInfo
  features: StatusFeatureInfo[]
  /** features 不是数组时 Python 返回的错误说明。 */
  featuresError?: string
  /**
   * 可用性探针口径固定为 find_spec：
   * Python registry.probe 只查模块在位性，不 import、不联网、零副作用。
   */
  probe: 'find_spec'
}

export interface StatusGetResult {
  ok: boolean
  status?: StatusSnapshot
  error?: string
  code?: PythonServiceErrorCode
}

export type SnapZone =
  | 'left'
  | 'right'
  | 'left-wide'
  | 'right-wide'
  | 'third-left'
  | 'third-center'
  | 'third-right'

/** Agent Host 生命周期状态（主进程 Supervisor 维护，渲染层只读）。 */
export type AgentHostState = 'stopped' | 'starting' | 'ready' | 'restarting' | 'failed'

export interface AgentHostStatus {
  state: AgentHostState
  /** utilityProcess 的 OS 进程号；未启动为 null。 */
  pid: number | null
  /** 已发生的非预期重启次数（上限 3）。 */
  restarts: number
  /** 最近一次 ping 往返毫秒；未 ping 过为 null。 */
  lastPingMs: number | null
  /** 首次 ready 的时间戳（ms）；未 ready 为 null。 */
  readyAt: number | null
  /** 最近一次错误（已脱敏，最长 500 字符）；无错误为 null。 */
  lastError: string | null
  /** Host 入口路径（诊断用，不含用户数据）。 */
  entry: string | null
  /** 传输方式：Electron 内固定 utility-process。 */
  transport: 'utility-process'
}

export interface AgentHostPingResult {
  pong: true
  ts: number
  uptimeMs: number
  pid: number | null
}

/** Agent Host 控制动作：生命周期 + 只读 RPC 透传。 */
export type AgentHostControlAction = 'start' | 'stop' | 'restart' | 'status' | 'capabilities' | 'rpc'

export interface AgentHostControlRequest {
  action: AgentHostControlAction
  /** action='rpc' 时的 Host 方法名。 */
  method?: string
  params?: unknown
}

export interface AgentHostControlResult {
  ok: boolean
  status: AgentHostStatus
  /** action='rpc' / 'capabilities' 的返回值。 */
  result?: unknown
  /** Host 已注册的方法名（capabilities 可获得时填充）。 */
  methods?: string[]
  error?: string
}

/** 自动化命令：投稿演练 / 本地假服务投稿 / 视觉任务计划。 */
export type AutomationAction = 'biliDryRun' | 'biliFakeSubmit' | 'visionPlan' | 'harnessProbe'

export interface AutomationBiliPayload {
  /** 发布素材目录（bili-submit --material 的入参，优先使用）。 */
  materialDir?: string
  videoPath?: string
  title?: string
  desc?: string
  tags?: string[]
  tid?: number
  cover?: string
}

export interface AutomationBiliPlan {
  materialDir: string
  videoPath: string
  title: string
  desc: string
  tags: string[]
  tid: number
  cover: string
  /** 投稿前的硬校验结论（缺一不可）。 */
  checks: { id: string; ok: boolean; label: string }[]
  ready: boolean
  /** Python 演练的真实退出码与输出（materialDir 路径下）。 */
  exitCode?: number
  stdout?: string
}

export interface AutomationVisionShot {
  index: number
  startSec: number
  endSec: number
  label: string
}

export interface AutomationVisionPlan {
  sourcePath: string
  durationSec: number
  shots: AutomationVisionShot[]
}

export interface AutomationRequest {
  action: AutomationAction
  payload?: AutomationBiliPayload
  /** visionPlan 的素材路径。 */
  sourcePath?: string
  /** 镜头切分粒度（秒），默认 3。 */
  shotSec?: number
}

export interface AutomationResult {
  ok: boolean
  action: AutomationAction
  message: string
  plan?: AutomationBiliPlan
  vision?: AutomationVisionPlan
  /** 假服务返回体 / 探针结果（结构化，便于页面展示）。 */
  response?: unknown
  error?: string
}
