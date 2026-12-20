/**
 * 实时字幕域契约：实时状态、依赖补装、命令事件与悬浮窗 DTO。
 *
 * 纯类型契约：不引入 Electron / Node / DOM，也不反向导入 shared/types.ts。
 */

/* ------------------------------------------------------------------ *
 * Round9 I7 live 实时字幕 + 悬浮窗（附录 A.2–A.8，字段名 / 可选性逐字冻结）
 * ------------------------------------------------------------------ */

/** 音源三类（sources/__init__.py 工厂分派键）。 */
export type LiveSourceKind = 'loopback' | 'mic' | 'wav'

/** 路由状态（router.py STATE_CLOUD / LOCAL / PROBING）。 */
export type LiveRouterState = 'CLOUD' | 'LOCAL' | 'PROBING'

/** 后端标记（cue.backend；无后端时为 null）。 */
export type LiveBackend = 'cloud' | 'local' | 'fallback' | null

/** 日志级别（对齐 pipeline:log level 联合）。 */
export type LiveLogLevel = 'dim' | 'info' | 'ok' | 'warn' | 'err'

/** 服务错误码（schema LiveErrorCode 枚举，不多不少）。 */
export type LiveErrorCode =
  | 'invalid-request'
  | 'invalid-source'
  | 'invalid-device'
  | 'wav-not-found'
  | 'asr-unavailable'
  | 'backend-unavailable'
  | 'engine-error'
  | 'voiceprint-unavailable'
  | 'already-running'
  | 'timeout'
  | 'internal'

export interface LiveServiceError {
  code: LiveErrorCode
  message: string
  detail: string | null
  retryable: boolean
}

/** schema Cue，字段同名。 */
export interface LiveCue {
  /** 单调递增段序号（丢弃/迟到判定依据）。 */
  seq: number
  /** 译文 / 上行文本；空串表示未产出。 */
  main: string
  /** 原文 / 下行文本。 */
  sub: string
  backend: LiveBackend
  /** 是否降级产出（本地引擎兜底）。 */
  degraded: boolean
  /** 从哪个后端回退而来；无回退为 null。 */
  fallback_from: string | null
  /** 是否 interim 临时稿。 */
  interim: boolean
  /** 段起点，毫秒（音频时钟）。 */
  t0_ms: number
  /** 段时长，毫秒。 */
  duration_ms: number
  /** 入库时刻，epoch 秒。 */
  created: number
}

export interface LiveBusStats {
  pending: number
  submitted: number
  processed: number
  dropped_oldest: number
  dropped_stale: number
  stopping: boolean
}

export interface LiveRouterStats {
  state: LiveRouterState
  /** I7 本地优先默认 local；cloud 仅用户显式选择。 */
  mode?: 'local' | 'cloud'
  prefer_cloud: boolean
  no_probe: boolean
  fail_streak: number
  success_streak: number
  local_since: number | null
  cloud_calls: number
  cloud_failures: number
  local_calls: number
  cloud_configured: boolean
  local_configured: boolean
  backend: LiveBackend
  events: number
}

export interface LiveVadStats {
  peak: number
  noise: number
  speaking: boolean
}

export interface LiveLocalStats {
  calls: number
  cues: number
  errors: number
  configured: boolean
  engine_started: boolean
  engine_running: boolean
  start_error: string | null
  [key: string]: unknown
}

export interface LiveCloudStats {
  name: string
  configured: boolean
  model: string
  protocol: string
  url: string
  calls: number
  empty_segments: number
  errors: number
  last_error: string | null
  /** 最近一次云端调用延迟，秒。 */
  last_latency_s: number
  translator: string
  [key: string]: unknown
}

export interface LiveCalibStats {
  enabled: boolean
  mode: string
  normalized: number
  available: boolean
  tables_compiled: number
  error: string | null
}

/** 实时声纹过滤统计；旧 daemon 可能缺省整个字段。 */
export interface LiveVoiceprintStats {
  enabled: boolean
  name: string
  ready: boolean
  model_present: boolean
  threshold: number | null
  low: number | null
  source: string
  policy: string
  skip_interim: boolean
  on_error: string
  seen: number
  kept: number
  dropped: number
  review_kept: number
  errors: number
  last_score: number | null
  last_state: string
  last_ms: number
  last_error: string | null
}

export interface LiveSinksStats {
  sinks: Array<{ name: string; records: number }>
}

export interface LiveStats {
  running: boolean
  router: LiveRouterStats
  bus: LiveBusStats
  source: Record<string, unknown> & { name: string }
  vad: LiveVadStats
  local: LiveLocalStats
  cloud: LiveCloudStats
  calib: LiveCalibStats
  /** 实时声纹过滤；旧 daemon / 测试桩可能缺省。 */
  voiceprint?: LiveVoiceprintStats
  sinks: LiveSinksStats
  srt: { path: string; records: number }
  asr_configured: boolean
  local_configured: boolean
  segments_produced: number
  /** 进程 uptime，秒。 */
  uptime_s: number
  last_error: string | null
}

/** 单个补装组件状态（capture / cloud）。 */
export interface LiveDepsComponent {
  ok: boolean
  name: string
  version: string
  detail: string
  error: string | null
  action: 'install' | 'configure' | null
}

/** 本地 ASR 补装状态：CrispASR/Index-Echo 与 faster-whisper 兜底。 */
export interface LiveDepsLocal extends LiveDepsComponent {
  backend: 'local-index-echo' | 'local-faster-whisper' | 'none'
  download_bytes: number
  crispasr: Record<string, unknown> & {
    ok?: boolean
    missing?: string[]
    distribution_allowed?: boolean
    error?: string | null
  }
  faster_whisper: Record<string, unknown> & {
    ok?: boolean
    model?: string
    model_dir?: string
    available?: string[]
  }
}

/** `live.status` 的 deps 段：首跑引导 / 一键补装的事实来源。 */
export interface LiveDepsStatus {
  capture: LiveDepsComponent
  local_asr: LiveDepsLocal
  cloud: LiveDepsComponent
  local_backend: 'local-index-echo' | 'local-faster-whisper' | 'none'
  all_ready: boolean
  package_bytes: number
  license: string
}

/** `deps_progress` 事件载荷。 */
export interface LiveDepsProgress {
  component: 'capture' | 'local_asr'
  stage: 'check' | 'pip' | 'install' | 'download' | 'done' | 'error'
  percent: number
  message: string
  downloaded?: number
  total?: number
}

/** `live.status` / 各 op 结果内带回的状态快照。 */
export interface LiveStatus {
  running: boolean
  state: LiveRouterState
  stats: LiveStats
  /** SRT 产物绝对路径；未产出为空串。 */
  srt_path: string
  /** 补装状态；旧 daemon / 测试桩可能缺省。 */
  deps?: LiveDepsStatus
}

/** 配置快照（十二段）。 */
export interface LiveConfigSnapshot {
  engine: {
    exe: string
    model_dir: string
    model: string
    backend: string
    host: string
    port: number
    threads: number
    target_lang: string
    ask: string
    max_tokens: number
    response_format: string
    startup_timeout_s: number
    request_timeout_s: number
    preload: boolean
  }
  audio: {
    sample_rate: number
    frame_ms: number
    gain: number
    vad_min_rms: number
    noise_ratio: number
    silence_ms: number
    interim_enabled: boolean
    interim_interval_ms: number
    min_speech_ms: number
    max_segment_ms: number
    preroll_ms: number
  }
  queue: { max_pending: number; stale_s: number }
  source: { type: LiveSourceKind; device: string; wav: string; realtime: boolean; loop: boolean }
  backend: {
    /** 默认 local（离线开箱）；cloud 仅可选增强。 */
    mode?: 'local' | 'cloud'
    cloud_workers: number
    local_workers: number
    local_model?: string
    local_model_dir?: string
  }
  asr: { protocol: string; native_path: string; model: string; timeout_s: number; retries: number }
  translate: {
    protocol: string
    enabled: boolean
    endpoint: string
    target_lang: string
    zh_code: string
    en_code: string
    timeout_s: number
    retries: number
  }
  calib: { enabled: boolean; mode: string; extra_terms: Record<string, string> }
  /** 实时声纹过滤；旧 daemon 快照可能缺省。 */
  voiceprint?: {
    enabled: boolean
    name: string
    review_policy: 'strict' | 'balanced' | 'recall'
    min_speech_ms: number
    review_min_s: number
    skip_interim: boolean
    on_error: 'drop' | 'pass'
  }
  state: {
    fail_threshold: number
    local_min_hold_s: number
    probe_interval_s: number
    recover_success: number
    no_probe_status: number[]
  }
  sinks: { console: boolean; text_files: boolean; jsonl: boolean; srt: boolean; text_dir: string }
  srt: { enabled: boolean; bilingual: boolean; min_duration_ms: number; filename: string }
  ui: {
    enabled: boolean
    font: string
    size_main: number
    size_sub: number
    alpha: number
    click_through: boolean
    position: string
    margin_px: number
    width_ratio: number
    history_lines: number
    bg: string
    fg_main: string
    fg_sub: string
    fg_degraded: string
    width_px: number
    height_px: number
  }
}

export type LiveOp =
  | 'live.start'
  | 'live.stop'
  | 'live.status'
  | 'live.config.get'
  | 'live.config.set'
  | 'live.switchSource'
  | 'live.deps.install'
  | 'live.quit'

export type LiveCommandAction =
  | { op: 'live.start'; params?: { source?: LiveSourceKind; device?: string; wav?: string } }
  | { op: 'live.stop'; params?: { drain?: boolean } }
  | { op: 'live.status' }
  | { op: 'live.config.get' }
  | { op: 'live.config.set'; params: { patch: Record<string, unknown> } }
  | { op: 'live.switchSource'; params: { source: LiveSourceKind; device?: string } }
  | { op: 'live.deps.install'; params: { component: LiveDepsComponentKind } }
  | { op: 'live.quit' }

export type LiveDepsComponentKind = 'capture' | 'local_asr' | 'all'

export interface LiveStartResult { running: boolean; status: LiveStatus }

export interface LiveStopResult { running: boolean; status: LiveStatus }

export interface LiveConfigGetResult { config: LiveConfigSnapshot }

export interface LiveConfigSetResult { applied: string[]; rejected: string[]; status: LiveStatus }

export interface LiveSwitchSourceResult { status: LiveStatus }

export interface LiveDepsInstallResult {
  ok: boolean
  component: LiveDepsComponentKind
  /** 补装后重建的本地后端名；capture 补装为 null。 */
  backend?: string | null
  deps: LiveDepsStatus
}

export interface LiveQuitResult { saved: boolean }

/** 各 op 成功 result 联合；status op 的 result 本身即全量快照。 */
export type LiveOpResult =
  | LiveStatus
  | LiveStartResult
  | LiveStopResult
  | LiveConfigGetResult
  | LiveConfigSetResult
  | LiveSwitchSourceResult
  | LiveDepsInstallResult
  | LiveQuitResult

/** live:command 信封：ok 带 result；失败带 LiveServiceError。 */
export type LiveCommandResult =
  | { ok: true; status: 'ok'; error: null; result: LiveOpResult }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; error: LiveServiceError }

/** live:state：运行态 / 状态快照帧（started / stopped / source_switched / config 合并视图）。 */
export interface LiveStateEvent {
  type: 'live:state'
  seq: number
  ts: string
  status: LiveStatus
}

/** live:cues：字幕帧（终版 + interim 混合快照）。 */
export interface LiveCuesEvent {
  type: 'live:cues'
  seq: number
  ts: string
  cues: LiveCue[]
  /** 本帧最新 seq；页面按 seq 幂等 upsert。 */
  newest: number
}

/** 单条日志条目（live:log 载荷元素形态）。 */
export interface LiveLogEntry {
  seq: number
  ts: string
  level: LiveLogLevel
  message: string
  /** 补装进度（deps_progress 事件附带）。 */
  progress?: LiveDepsProgress
}

/** live:log：日志帧（message 已脱敏）。 */
export interface LiveLogEvent {
  type: 'live:log'
  seq: number
  ts: string
  scope: 'live'
  level: LiveLogLevel
  message: string
  /** 补装进度（deps_progress 事件附带）。 */
  progress?: LiveDepsProgress
}

export interface OverlayBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface OverlayState {
  visible: boolean
  clickThrough: boolean
  fontMain: number
  fontSub: number
  /** 拖动后持久化的窗口几何；未记录为 null。 */
  bounds: OverlayBounds | null
}

/** 宽度调整锚点：left = 左边缘固定（向右扩），right = 右边缘固定（向左扩），center = 两边分摊。 */
export type OverlayResizeAnchor = 'left' | 'right' | 'center'
