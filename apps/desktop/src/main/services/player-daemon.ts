
/**
 * 播放器 daemon 客户端（常驻 stdio JSON-RPC；工程内第一个常驻子进程）。
 *
 * 协议冻结依据 docs/round6/editor-adr.md §10.3 / §10.5：
 * - 主 BrowserWindow 透明 + Python 子进程（libmpv 子窗口）常驻，播放有状态，
 *   偏离「一次一进程」模型；TS 主进程持有 daemon 生命周期：
 *   editor 页挂载 spawn（P6 接线）、卸载 / 应用退出 terminate、崩溃自动重启 ≤3 次；
 * - wire：stdin/stdout 行分隔 JSON、**显式 UTF-8**（cp936 会炸中文路径）；
 *   请求帧 {id, op, ...params}，响应帧 {event:'resp', req, ok, error?}，
 *   事件帧 ready / position / duration / state / fps / aspect（~40ms 节流由 Python 侧负责）；
 * - 退出收口：quit 帧 → stdin EOF → 1.5s 宽限 → killProcessTree（照 spike killPy，
 *   Qt 教训：不 terminate 临时目录删不掉）。
 *
 * 与 python-cli.ts（一次一进程）的分工：
 * - 复用 python-cli 的根目录发现 / 显式配置与 killProcessTree；
 * - 不复用 PythonCliRunner（那个是一次请求一次进程，且会 end stdin）；
 * - transport 可注入（单测用 fake，不 spawn 真 Python；真 daemon 联调归集成轮）。
 *
 * 入口候选：configurePythonCli.entry（文件名匹配 _player_daemon|_player_service）
 * > VT_PLAYER_SERVICE_ENTRY > 默认 <Python root>/src/features/_player_daemon.py（P4 在途，
 * 未就绪时 start 报 spawn-failed，不猜测路径）。
 */
import fs from 'node:fs'
import path from 'node:path'

import {
  parsePlayerDaemonFrame,
  type PlayerDaemonEventFrame,
  type PlayerDaemonFrame,
  type PlayerDaemonOp,
  type PlayerDaemonRequestFrame,
  type PlayerDaemonRespFrame,
  type PlayerDropPayload,
  type PlayerStatePayload
} from '../../shared/player-contract'
import type {
  LogLevel,
  LogScope
} from '../../shared/contracts/common'
import type {
  PlayerCommandAction,
  PlayerCommandResult,
  PlayerServiceErrorCode
} from '../../shared/contracts/editor'
import {
  PYTHON_ROOT_ENV,
  defaultPythonExecutable,
  getPythonCliOverrides
} from './python-cli'
import {
  DaemonError,
  StdioDaemonSupervisor,
  createNodeStdioTransport,
  type StdioDaemonTransport
} from './stdio-daemon-supervisor'

/** 播放器 daemon 入口覆盖环境变量。 */
export const PLAYER_SERVICE_ENTRY_ENV = 'VT_PLAYER_SERVICE_ENTRY'
/** libmpv 目录覆盖环境变量（默认 <Python root>/tools/mpv，与 spike 同布局）。 */
export const PLAYER_MPV_DIR_ENV = 'VT_MPV_DIR'
/** 数据包字体目录环境变量（daemon 读它传给 libmpv 的 sub-fonts-dir）。 */
export const PLAYER_FONTS_DIR_ENV = 'VT_PLAYER_FONTS_DIR'

/**
 * 把数据包字体目录注入 daemon 启动环境（VT_PLAYER_FONTS_DIR）。
 * 空白/未配置时原样返回（不改动 config.env）；已有 env 时合并不覆盖其它键。
 */
export function applyFontsDir(config: PlayerLaunchConfig, fontsDir?: string): PlayerLaunchConfig {
  const dir = (fontsDir ?? '').trim()
  if (!dir) return config
  return { ...config, env: { ...(config.env ?? {}), [PLAYER_FONTS_DIR_ENV]: dir } }
}

/** daemon 日志固定落 edit scope（ADR D11：播放器不新增 scope）。 */
const PLAYER_LOG_SCOPE: LogScope = 'edit'

/** ready 握手超时（Python 建 child window + 初始化 libmpv；spike 实测 ≤5s，留余量）。 */
export const PLAYER_READY_TIMEOUT_MS = 15000
/** 普通请求超时。 */
export const PLAYER_REQUEST_TIMEOUT_MS = 8000
/** load 涉及打开媒体文件，单独放宽。 */
export const PLAYER_LOAD_TIMEOUT_MS = 15000
/**
 * sub 要在 daemon 侧渲整份 ASS 再写盘 + sub-add：5805 条片源实测
 * render_ass 约 30 ms、写 600 KB 约 5 ms，8 s 余量足够；放宽只是为了让
 * 「第一次挂轨」（libass 初始化字体）不被误判成超时。
 */
export const SUB_ATTACH_TIMEOUT_MS = 20000
/** 崩溃重启上限（ADR §10.3：≤3 次）。 */
export const PLAYER_RESTART_LIMIT = 3
/**
 * spawn 子窗初始尺寸 1×1：避免首帧 800×450@0,0 在父窗左上角闪一下；
 * daemon `--width/--height` 为 plain int（无下限校验），首个 rect 帧到达后由 SetWindowPos 归位。
 */
const SPAWN_CHILD_WIDTH = 1
const SPAWN_CHILD_HEIGHT = 1
/** 退出收口：quit 后等待进程自行退出的宽限。 */
export const PLAYER_QUIT_GRACE_MS = 1500
/** killProcessTree 之后的回收等待。 */
const TERMINATE_POST_KILL_MS = 300

export type PlayerDaemonState = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed'

/** daemon 调用的显式错误：code 供命令结果映射，message 已是可读中文。 */
export class PlayerDaemonError extends DaemonError<PlayerServiceErrorCode> {}

/* ------------------------------------------------------------------ *
 * transport 抽象（生产 = Python 子进程；测试注入 fake）
 * ------------------------------------------------------------------ */

/**
 * daemon 传输通道：一行一个 JSON 帧。
 * write(line) 接收不含换行符的完整帧文本，实现负责追加行分隔（'\n'）；
 * onData 回调收到的是原始 UTF-8 文本块（可能一次含多行 / 半行，行缓冲在客户端）。
 */
export type PlayerTransport = StdioDaemonTransport

export type PlayerTransportFactory = () => PlayerTransport

/** daemon 启动参数（显式注入优先；缺省按 python-cli 配置 + 环境变量解析）。 */
export interface PlayerLaunchConfig {
  /** Python 工程根（spawn 的 cwd）。 */
  root: string
  /** 解释器绝对路径或 PATH 命令名。 */
  executable: string
  /** _player_daemon.py 入口绝对路径。 */
  entry: string
  /** libmpv 目录（--mpv-dir）。 */
  mpvDir: string
  /** Electron 顶层 HWND（十进制字符串；Python ctypes 64 位 argtypes）。 */
  parentHwnd: string
  /** 追加环境变量（继承生产 env）。 */
  env?: NodeJS.ProcessEnv
}

export interface PlayerDaemonDeps {
  /** 传输工厂（生产缺省 = spawn Python；测试注入 fake）。 */
  transport?: PlayerTransportFactory
  /** 启动参数（显式注入优先，跳过环境解析；测试用）。 */
  launch?: PlayerLaunchConfig | null
  /** 主窗口 HWND 来源；缺省启动时按 provider 取（返回 null → not-configured）。 */
  parentHwndProvider?: () => string | null
  /** ready 握手超时（毫秒）。 */
  readyTimeoutMs?: number
  /** 普通请求超时（毫秒；load 单独放宽）。 */
  requestTimeoutMs?: number
  /** 崩溃重启上限。 */
  restartLimit?: number
  /** quit 后等待自行退出的宽限（毫秒）。 */
  quitGraceMs?: number
  /** daemon 事件 → 渲染层转发（index.ts 注入 emitToFocusedPlayer）。 */
  onEvent?: (payload: PlayerStatePayload) => void
  /**
   * mpv 子窗的鼠标事件（daemon `pointer` 帧）→ index.ts 用 sendInputEvent 注回渲染层。
   *
   * 为什么必须走这条路：子窗是 daemon 进程创建的原生子窗，永远盖在 Chromium 之上，
   * 鼠标点击由它捕获；跨进程的 `HTTRANSPARENT` 不被系统尊重（实测 hittest 仍命中子窗），
   * 于是 DOM 收不到任何 pointer/click。Win32 层面的 PostMessage 转发也只到窗口过程，
   * 不能保证 Chromium 生成 DOM 事件；`sendInputEvent` 直接进渲染层的输入管线，链路确定。
   */
  onPointer?: (payload: { kind: string; x: number; y: number; dpr: number; delta?: number }) => void
  /**
   * mpv 子窗的原生拖放（daemon `drop` 帧 → 拖到视频区松手的文件路径）→ 渲染层
   * `player:drop`，由编辑页按扩展名分发（视频 / 字幕 / 弹幕 JSON）。
   */
  onDrop?: (payload: PlayerDropPayload) => void
  /**
   * 数据包字体目录（<programRoot>/font_style_presets/fonts）：非空时经
   * VT_PLAYER_FONTS_DIR 传给 daemon，libmpv 用 sub-fonts-dir 找数据包字体。
   */
  fontsDir?: string
  /** 日志出口（scope 固定 edit）。 */
  onLog?: (scope: LogScope, text: string, level: LogLevel) => void
  /** 等待实现（terminate 收口；测试注入 0ms 立即返回）。 */
  sleep?: (ms: number) => Promise<void>
}

/* ------------------------------------------------------------------ *
 * 生产 transport：spawn Python daemon（--parent-hwnd / --mpv-dir，显式 UTF-8）
 * ------------------------------------------------------------------ */

/** 生产 transport 工厂：argv 与环境照 spike electron-s1.js L50-56 口径。 */
export function createChildTransport(launch: PlayerLaunchConfig): PlayerTransport {
  return createNodeStdioTransport({
    executable: launch.executable,
    args: [
      launch.entry,
      '--parent-hwnd', launch.parentHwnd,
      '--mpv-dir', launch.mpvDir,
      '--width', String(SPAWN_CHILD_WIDTH),
      '--height', String(SPAWN_CHILD_HEIGHT)
    ],
    cwd: launch.root,
    env: launch.env,
    onSpawnError: (executable, error) => new PlayerDaemonError(
      'spawn-failed',
      `无法启动播放器 daemon（${executable}）：${(error as Error).message}`
    )
  })
}

/* ------------------------------------------------------------------ *
 * 启动参数解析（照 editor-python.ts 的入口候选模式；绝不写死本机路径）
 * ------------------------------------------------------------------ */

interface EntryCandidate {
  label: string
  path: string
}

function playerEntryCandidates(
  root: string,
  env: NodeJS.ProcessEnv,
  overrides: { entry?: string }
): EntryCandidate[] {
  const candidates: EntryCandidate[] = []
  const override = (overrides.entry || '').trim()
  if (override && /(?:^|[\\/])(?:_player_daemon|_player_service)\.py$/.test(override)) {
    candidates.push({ label: 'configurePythonCli.entry', path: path.resolve(override) })
  }
  const envEntry = (env[PLAYER_SERVICE_ENTRY_ENV] || '').trim()
  if (envEntry) {
    candidates.push({ label: PLAYER_SERVICE_ENTRY_ENV, path: path.resolve(envEntry) })
  }
  candidates.push({
    label: '默认入口',
    path: path.join(root, 'src', 'features', '_player_daemon.py')
  })
  const seen = new Set<string>()
  return candidates.filter((candidate) => {
    const key = path.resolve(candidate.path).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 解析 daemon 启动参数：root / executable 与 python-cli 共用显式配置与环境变量；
 * 未配置 / 入口缺失抛 PlayerDaemonError（不猜测路径）。
 */
export function resolvePlayerLaunchConfig(
  parentHwnd: string,
  env: NodeJS.ProcessEnv = process.env
): PlayerLaunchConfig {
  const overrides = getPythonCliOverrides()
  const rawRoot = (overrides.root || env[PYTHON_ROOT_ENV] || '').trim()
  if (!rawRoot) {
    throw new PlayerDaemonError(
      'not-configured',
      `未配置 Python 根目录：请设置环境变量 ${PYTHON_ROOT_ENV}，或在启动时调用 configurePythonCli({ root })。`
    )
  }
  const root = path.resolve(rawRoot)
  if (!fs.existsSync(root)) {
    throw new PlayerDaemonError('not-configured', `Python 根目录不存在：${root}。`)
  }

  const executable = (overrides.executable || env['VT_PYTHON_EXE'] || defaultPythonExecutable(root)).trim()
  const mpvDir = path.resolve((env[PLAYER_MPV_DIR_ENV] || '').trim() || path.join(root, 'tools', 'mpv'))
  if (!fs.existsSync(mpvDir)) {
    throw new PlayerDaemonError(
      'not-configured',
      `libmpv 目录不存在：${mpvDir}（请检查 ${PLAYER_MPV_DIR_ENV} 或 Python 工程布局）。`
    )
  }

  const candidates = playerEntryCandidates(root, env, overrides)
  const entry = candidates.find((candidate) => fs.existsSync(candidate.path))?.path
  if (!entry) {
    const checked = candidates.map((candidate) => `- ${candidate.label}: ${candidate.path}`).join('\n')
    throw new PlayerDaemonError(
      'spawn-failed',
      `播放器 daemon 入口不存在（播放器服务可能尚未部署；可通过 ${PLAYER_SERVICE_ENTRY_ENV} 指定入口）。已检查：\n${checked}`
    )
  }

  return { root, executable, entry, mpvDir, parentHwnd, ...(overrides.env ? { env: overrides.env } : {}) }
}

/* ------------------------------------------------------------------ *
 * 命令校验（本地拒绝，不启动 daemon）
 * ------------------------------------------------------------------ */

type ParsedCommand =
  | { ok: true; op: PlayerDaemonOp; params: Omit<PlayerDaemonRequestFrame, 'id' | 'op'>; timeoutMs: number }
  | { ok: false; error: PlayerCommandResult }

function failedResult(
  status: 'failed' | 'timeout',
  code: PlayerServiceErrorCode,
  message: string,
  retryable: boolean,
  detail: string | null = null
): PlayerCommandResult {
  return { ok: false, status, error: { code, message, detail, retryable } }
}

function parseCommand(
  action: PlayerCommandAction,
  defaultTimeoutMs: number
): ParsedCommand {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return { ok: false, error: failedResult('failed', 'invalid-request', '播放器命令必须是对象。', false) }
  }
  switch (action.action) {
    case 'load': {
      const file = typeof action.file === 'string' ? action.file.trim() : ''
      if (!file) {
        return { ok: false, error: failedResult('failed', 'invalid-request', 'load 命令缺少媒体文件路径。', false) }
      }
      return { ok: true, op: 'load', params: { file }, timeoutMs: PLAYER_LOAD_TIMEOUT_MS }
    }
    case 'play':
      return { ok: true, op: 'play', params: {}, timeoutMs: defaultTimeoutMs }
    case 'pause':
      return { ok: true, op: 'pause', params: {}, timeoutMs: defaultTimeoutMs }
    case 'seek': {
      const ms = action.ms
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
        return { ok: false, error: failedResult('failed', 'invalid-request', 'seek 命令的 ms 必须是非负数字。', false) }
      }
      return {
        ok: true,
        op: 'seek',
        params: { ms: Math.round(ms), ...(action.exact === true ? { exact: true } : {}) },
        timeoutMs: defaultTimeoutMs
      }
    }
    case 'step': {
      const n = action.n
      if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) {
        return { ok: false, error: failedResult('failed', 'invalid-request', 'step 命令的 n 必须是整数（可为负）。', false) }
      }
      return { ok: true, op: 'step', params: { n }, timeoutMs: defaultTimeoutMs }
    }
    case 'speed': {
      const rate = action.rate
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
        return { ok: false, error: failedResult('failed', 'invalid-request', 'speed 命令的 rate 必须是正数。', false) }
      }
      return { ok: true, op: 'speed', params: { rate }, timeoutMs: defaultTimeoutMs }
    }
    case 'close':
      return { ok: true, op: 'close', params: {}, timeoutMs: defaultTimeoutMs }
    case 'sub': {
      // 预览字幕：整份 cues 一次送过去（daemon 侧 render_ass_tracks 全量重建）。
      // 上限 5 万条只为挡住畸形载荷；本机 5805 条的片源约 600 KB，按
      // 「改文本 / 改样式 / 换片」这类低频事件发送，不需要增量协议。
      // 多轨：tracks 里每条可见轨道携带自己的 cues + style（弹幕 / 字幕 / 多条
      // 字幕轨各自独立样式）；同时带上合并后的 cues + 当前 style，旧版 daemon
      // 会忽略 tracks 并按单轨渲染，不会直接失效。
      const rawTracks = Array.isArray(action.tracks) ? action.tracks : null
      const cues = Array.isArray(action.cues) ? action.cues : null
      if (!rawTracks && !cues) {
        return { ok: false, error: failedResult('failed', 'invalid-request', 'sub 命令的 cues 必须是数组。', false) }
      }
      const badCue = (list: unknown[]): string | null => {
        for (const cue of list) {
          if (
            !cue ||
            typeof cue !== 'object' ||
            typeof (cue as { startMs?: unknown }).startMs !== 'number' ||
            typeof (cue as { endMs?: unknown }).endMs !== 'number' ||
            typeof (cue as { text?: unknown }).text !== 'string'
          ) {
            return 'sub 命令的每条字幕需要 startMs / endMs / text。'
          }
        }
        return null
      }
      let totalCues = 0
      const tracks: Array<Record<string, unknown>> = []
      if (rawTracks) {
        for (const track of rawTracks) {
          if (!track || typeof track !== 'object' || !Array.isArray(track.cues)) {
            return {
              ok: false,
              error: failedResult('failed', 'invalid-request', 'sub 命令的 tracks 每项需要 cues 数组。', false)
            }
          }
          totalCues += track.cues.length
          if (totalCues > 50000) {
            return { ok: false, error: failedResult('failed', 'invalid-request', 'sub 命令的 cues 超过 5 万条上限。', false) }
          }
          const bad = badCue(track.cues)
          if (bad) {
            return { ok: false, error: failedResult('failed', 'invalid-request', bad, false) }
          }
          tracks.push({
            ...(typeof track.id === 'string' ? { id: track.id } : {}),
            ...(track.kind === 'subtitle' || track.kind === 'danmaku' ? { kind: track.kind } : {}),
            cues: track.cues,
            ...(track.style ? { style: { ...track.style } as Record<string, unknown> } : {})
          })
        }
      } else {
        totalCues = cues ? cues.length : 0
        if (totalCues > 50000) {
          return { ok: false, error: failedResult('failed', 'invalid-request', 'sub 命令的 cues 超过 5 万条上限。', false) }
        }
        const bad = badCue(cues ?? [])
        if (bad) {
          return { ok: false, error: failedResult('failed', 'invalid-request', bad, false) }
        }
      }
      return {
        ok: true,
        op: 'sub',
        params: {
          ...(rawTracks ? { tracks } : {}),
          ...(cues ? { cues } : {}),
          ...(action.style ? { style: { ...action.style } as Record<string, unknown> } : {})
        },
        timeoutMs: SUB_ATTACH_TIMEOUT_MS
      }
    }
    default:
      return {
        ok: false,
        error: failedResult(
          'failed',
          'invalid-request',
          '未知的播放器命令 action（冻结集：load / play / pause / seek / step / speed / close / sub）。',
          false
        )
      }
  }
}

/* ------------------------------------------------------------------ *
 * daemon 服务（单例）
 * ------------------------------------------------------------------ */

type ReadyOutcome = 'ready' | 'closed' | 'timeout'

interface PendingRequest {
  readonly resolve: (frame: PlayerDaemonRespFrame) => void
  readonly reject: (error: PlayerDaemonError) => void
  readonly timer: NodeJS.Timeout
}

export class PlayerDaemonService {
  private readonly deps: PlayerDaemonDeps
  private readonly supervisor: StdioDaemonSupervisor<PlayerDaemonFrame, PlayerTransport, PlayerDaemonError>
  private nextId = 1
  /**
   * 最后一次合法 rect（物理像素）。sendRect 无论是否 ready 都只缓存这一份：
   * 未 ready 时缓存且不反向拉起 daemon；ready 握手完成前先 flush 再放行 activeReady
   * （调用方 await ready 之后才发 load，daemon 收到的第一帧 rect 一定在 load 之前）；
   * 崩溃重启 / 重新 spawn 后重套最后一次。terminate 后保留最后一份（重新 load 时复用），
   * 新的 sendRect 覆盖它。
   */
  private pendingRect: { x: number; y: number; w: number; h: number } | null = null
  /** 上一次打进日志的几何：只在变化时落一条，避免 rAF 帧刷屏。 */
  private lastLoggedRect: { x: number; y: number; w: number; h: number } | null = null
  /** bye 诊断帧只记一条 dim 日志，重复到达不刷屏；新 transport 周期复位。 */
  private byeNoted = false

  constructor(deps: PlayerDaemonDeps = {}) {
    this.deps = deps
    this.supervisor = new StdioDaemonSupervisor<PlayerDaemonFrame, PlayerTransport, PlayerDaemonError>({
      readyTimeoutMs: this.readyTimeoutMs,
      restartLimit: this.restartLimit,
      quitGraceMs: this.quitGraceMs,
      postKillMs: TERMINATE_POST_KILL_MS,
      sleep: deps.sleep,
      createTransport: () =>
        this.deps.transport ? this.deps.transport() : createChildTransport(this.launchConfig),
      parseFrame: (line) => parsePlayerDaemonFrame(line),
      inspectFrame: (frame) =>
        frame.kind === 'resp'
          ? { isResponse: true, requestId: frame.id === null ? null : String(frame.id) }
          : { isResponse: false, requestId: null },
      onEventFrame: (frame) => this.handleEventFrame(frame),
      onNonFrameLine: (text) => this.log('dim', `[daemon] ${text}`),
      onStderrLine: (line) => this.log('dim', `[daemon] ${line}`),
      onProcessError: (error) => this.log('err', `[播放器] daemon 进程错误：${error.message}`),
      onResponseMissingId: () => this.log('dim', '[daemon] 响应缺少关联 id，已丢弃。'),
      onTransportAttached: () => {
        // pendingRect 跨重启保留：新 transport ready 后由 flushPendingRect 重套最后一次几何。
        this.byeNoted = false
      },
      onReady: () => {
        this.log('ok', `[播放器] daemon 已就绪（pid=${this.supervisor.transport?.pid ?? '?'}）。`)
      },
      onStartRestart: (info) => {
        this.log(
          'warn',
          `[播放器] daemon 未就绪（${describeOutcome(info.outcome)}），第 ${info.restarts}/${info.limit} 次重启。`
        )
      },
      onRuntimeRestart: (info) => {
        this.log(
          'warn',
          `[播放器] 进程崩溃（code=${info.exitCode ?? 'null'}），第 ${info.restarts}/${info.limit} 次自动重启。`
        )
      },
      onRuntimeExhausted: (info) => {
        this.log('err', `[播放器] 进程崩溃且已达到重启上限（${info.limit} 次），不再自动重启。`)
      },
      makeExhaustedError: (info) =>
        new PlayerDaemonError(
          'spawn-failed',
          `播放器 daemon 连续 ${info.restarts + 1} 次未就绪（${describeOutcome(info.outcome)}），已放弃自动重启。`
        ),
      closedWaitersMessage: (code) => `播放器进程已退出（code=${code ?? 'null'}）。`,
      closingWaitersMessage: () => '播放器正在关闭，未完成的请求已丢弃。',
      notReadyMessage: () => '播放器 daemon 未就绪。',
      terminatingMessage: () => '播放器正在关闭，无法开始新的会话。',
      failedMessage: () =>
        '播放器 daemon 处于失败状态（已达崩溃重启上限或启动失败）；先 terminate 才能重新尝试。',
      requestTimeoutMessage: (label, timeoutMs) =>
        `播放器 daemon「${label}」请求超时（${timeoutMs} ms）。`,
      writeFailedMessage: () => '播放器 daemon 管道写入失败（进程可能已退出）。',
      makeError: (code, message) =>
        new PlayerDaemonError(code === 'timeout' ? 'timeout' : 'daemon-down', message),
      quitFrame: () => JSON.stringify({ id: this.nextId++, op: 'quit' as const }),
      onDisposed: (reason) => this.log('dim', `[播放器] daemon 已终止（${reason}）。`)
    })
  }

  get daemonState(): PlayerDaemonState {
    return this.supervisor.state as PlayerDaemonState
  }

  get ready(): boolean {
    return this.supervisor.state === 'ready'
  }

  get restartCount(): number {
    return this.supervisor.restartCount
  }

  /** 就绪后返回 true；未就绪先走 spawn→ready 握手（单飞；含崩溃重启）。 */
  ensureStarted(): Promise<void> {
    return this.supervisor.ensureStarted()
  }

  private handleEventFrame(frame: PlayerDaemonFrame): void {
    if (frame.kind === 'resp') return
    if (frame.event === 'pointer') {
      // 指针帧不进 player:state：它是输入通道，与播放状态无关。
      if (frame.pointer) this.deps.onPointer?.(frame.pointer)
      return
    }
    if (frame.event === 'drop') {
      // 子窗原生拖放（WM_DROPFILES）：同样不进 player:state，只转发给渲染层分发。
      if (frame.paths && frame.paths.length) this.deps.onDrop?.({ paths: frame.paths })
      return
    }
    if (frame.event === 'bye') {
      // 诊断事件：只记一条 dim 日志，不映射进 player:state，也不新增通道；重复到达不刷屏。
      if (!this.byeNoted) {
        this.byeNoted = true
        this.log('dim', `[daemon] 收到 bye 诊断帧（${frame.fatal ? 'fatal' : '正常'}退出），不转发 player:state。`)
      }
      return
    }
    if (frame.event === 'ready') {
      // 先把缓存的最后一次 rect 写下去，再放行 activeReady：调用方 await ready 之后发出的
      // load 帧，一定排在 rect 帧之后到达 daemon（daemon 收到的第一帧 rect 在 load 之前）。
      this.flushPendingRect()
      this.supervisor.completeReady()
      return
    }
    this.deps.onEvent?.(withFrameMeta(statePayloadOf(frame), frame))
  }

  /* ---------------- 请求 / 响应关联（照 electron-s3.js waiters 口径） ---------------- */

  private rpc(
    op: PlayerDaemonOp,
    params: Omit<PlayerDaemonRequestFrame, 'id' | 'op'>,
    timeoutMs: number
  ): Promise<PlayerDaemonRespFrame> {
    const id = this.nextId++
    return this.supervisor.request(
      op,
      String(id),
      () => JSON.stringify({ id, op, ...params }),
      timeoutMs
    ) as Promise<PlayerDaemonRespFrame>
  }

  /* ---------------- 对外能力 ---------------- */

  /** player:command 统一入口：本地校验 → rpc → 结果映射。绝不伪造成功。 */
  async command(action: PlayerCommandAction): Promise<PlayerCommandResult> {
    const parsed = parseCommand(action, this.requestTimeoutMs)
    if (!parsed.ok) return parsed.error
    try {
      const resp = await this.rpc(parsed.op, parsed.params, parsed.timeoutMs)
      if (!resp.ok) {
        return failedResult(
          'failed',
          'internal',
          resp.error || `播放器 daemon 拒绝了「${parsed.op}」请求。`,
          false
        )
      }
      const out: PlayerCommandResult = { ok: true, status: 'ok', error: null }
      const v = resp.value
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const rec = v as Record<string, unknown>
        if (typeof rec.gen === 'number' && Number.isInteger(rec.gen) && rec.gen >= 0) out.gen = rec.gen
        if (typeof rec.attached === 'boolean') out.attached = rec.attached
        if (typeof rec.delayedCount === 'number' && Number.isFinite(rec.delayedCount)) {
          out.delayedCount = Math.max(0, Math.round(rec.delayedCount))
        }
        if (typeof rec.renderedCount === 'number' && Number.isFinite(rec.renderedCount)) {
          out.renderedCount = Math.max(0, Math.round(rec.renderedCount))
        }
        if (typeof rec.nCues === 'number' && Number.isInteger(rec.nCues)) out.nCues = rec.nCues
        if (typeof rec.err === 'string' && rec.err.trim()) out.err = rec.err
      }
      return out
    } catch (error) {
      return this.commandErrorResult(error)
    }
  }

  private commandErrorResult(error: unknown): PlayerCommandResult {
    if (error instanceof PlayerDaemonError) {
      if (error.code === 'timeout') return failedResult('timeout', 'timeout', error.message, true)
      if (error.code === 'not-configured' || error.code === 'spawn-failed') {
        return failedResult('failed', error.code, error.message, false)
      }
      return failedResult('failed', 'daemon-down', error.message, true)
    }
    return failedResult(
      'failed',
      'internal',
      error instanceof Error ? error.message : '播放器命令执行异常。',
      false
    )
  }

  /**
   * player:rect 平面（单向 send）：无论 daemon 是否 ready 都只缓存最后一次合法 rect；
   * 未就绪时缓存等待 ready 后 flush，不反向拉起 daemon（几何同步不触发 spawn）。
   */
  sendRect(rect: { x: number; y: number; w: number; h: number }): void {
    this.pendingRect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h }
    // 几何只在变化时留一条日志：子窗残留这类问题全都表现为「最后一次几何是谁发的」，
    // 没有这条记录只能靠猜（用户报「首页浮着视频」时无法区分是漏发零矩形还是 daemon 收到没执行）。
    const previous = this.lastLoggedRect
    if (
      !previous ||
      previous.x !== rect.x ||
      previous.y !== rect.y ||
      previous.w !== rect.w ||
      previous.h !== rect.h
    ) {
      this.lastLoggedRect = { ...rect }
      this.log(
        'dim',
        `[播放器] rect ${rect.w}x${rect.h}@${rect.x},${rect.y} state=${this.supervisor.state}` +
          (rect.w <= 0 || rect.h <= 0 ? '（零矩形→隐藏子窗）' : '')
      )
    }
    if (this.supervisor.state !== 'ready' || !this.supervisor.transport) return
    this.writeRect(rect)
  }

  /** 把一份物理像素 rect 帧写给当前 transport（调用方需保证 transport 存在）。 */
  private writeRect(rect: { x: number; y: number; w: number; h: number }): void {
    const transport = this.supervisor.transport
    if (!transport) return
    const sent = transport.write(JSON.stringify({ id: this.nextId++, op: 'rect' as const, ...rect }))
    if (!sent) this.log('dim', '[播放器] 几何同步写入失败（daemon 可能刚退出）。')
  }

  /** ready 握手 / 重启就绪后重套最后一次缓存 rect（无缓存或无 transport 时为空操作）。 */
  private flushPendingRect(): void {
    if (!this.pendingRect || !this.supervisor.transport) return
    this.writeRect(this.pendingRect)
  }

  /**
   * 退出收口（照 spike killPy）：quit 帧 → stdin EOF → 宽限 1.5s → killProcessTree。
   * 幂等：无 transport 且 idle 时为空操作；failed 状态也会复位到 idle。
   */
  terminate(reason = '应用退出'): Promise<void> {
    // pendingRect 保留最后一份：terminate 后重新 spawn / load 时复用，由 ready flush 重套；
    // 新的 sendRect 到达时覆盖。
    return this.supervisor.terminate(reason)
  }

  /* ---------------- 私有杂项 ---------------- */

  private resolveLaunch(): PlayerLaunchConfig {
    let config: PlayerLaunchConfig
    if (this.deps.launch) {
      config = this.deps.launch
    } else {
      const parentHwnd = this.deps.parentHwndProvider?.() ?? null
      if (!parentHwnd) {
        throw new PlayerDaemonError(
          'not-configured',
          '主窗口原生句柄不可用（窗口尚未创建或已销毁），无法挂载播放器子窗口。'
        )
      }
      config = resolvePlayerLaunchConfig(parentHwnd)
    }
    return applyFontsDir(config, this.deps.fontsDir)
  }

  private get launchConfig(): PlayerLaunchConfig {
    return this.resolveLaunch()
  }

  private get readyTimeoutMs(): number {
    return this.deps.readyTimeoutMs ?? PLAYER_READY_TIMEOUT_MS
  }

  private get requestTimeoutMs(): number {
    return this.deps.requestTimeoutMs ?? PLAYER_REQUEST_TIMEOUT_MS
  }

  private get restartLimit(): number {
    return this.deps.restartLimit ?? PLAYER_RESTART_LIMIT
  }

  private get quitGraceMs(): number {
    return this.deps.quitGraceMs ?? PLAYER_QUIT_GRACE_MS
  }

  private log(level: LogLevel, text: string): void {
    this.deps.onLog?.(PLAYER_LOG_SCOPE, text, level)
  }
}
function describeOutcome(outcome: ReadyOutcome): string {
  return outcome === 'timeout' ? '握手超时' : '进程提前退出'
}

/** daemon 事件帧 → player:state 增量载荷（缺失字段不编造）。 */
function statePayloadOf(frame: PlayerDaemonEventFrame): PlayerStatePayload {
  switch (frame.event) {
    case 'position': {
      // pos/position 帧同帧带 pause 时，position 与 playing 在同一帧落地（不拆成两帧）。
      const payload: PlayerStatePayload = {}
      if (frame.positionMs !== undefined) payload.positionMs = frame.positionMs
      if (frame.pause !== undefined) payload.pause = frame.pause
      return payload
    }
    case 'duration':
      return frame.durationMs !== undefined ? { durationMs: frame.durationMs } : {}
    case 'state':
      return frame.pause !== undefined ? { pause: frame.pause } : {}
    case 'fps':
      return frame.fps !== undefined ? { fps: frame.fps } : {}
    case 'aspect':
      return frame.aspect !== undefined ? { aspect: frame.aspect } : {}
    default:
      return {}
  }
}

/* ------------------------------------------------------------------ *
 * 单例（照 download-queue 生命周期模式：feature 装配时配置，退出 terminate）
 * ------------------------------------------------------------------ */

let singleton: PlayerDaemonService | null = null

/** 启动时配置单例（必须在首次使用前调用；重复调用直接替换）。 */
export function configurePlayerDaemon(deps: PlayerDaemonDeps): PlayerDaemonService {
  singleton = new PlayerDaemonService(deps)
  return singleton
}

/** 取单例（未配置时按缺省依赖惰性创建，生产路径应由 index.ts 先 configure）。 */
export function getPlayerDaemon(): PlayerDaemonService {
  if (!singleton) singleton = new PlayerDaemonService()
  return singleton
}

/** 应用退出钩子：terminate daemon（幂等）。 */
export function terminatePlayerDaemon(reason?: string): Promise<void> {
  if (!singleton) return Promise.resolve()
  return singleton.terminate(reason)
}

/** 测试隔离：丢弃单例（不 terminate；测试自行管理 transport）。 */
export function resetPlayerDaemonForTest(): void {
  singleton = null
}

/** player:command handler 的便捷入口。 */
export function playerCommand(action: PlayerCommandAction): Promise<PlayerCommandResult> {
  return getPlayerDaemon().command(action)
}

function withFrameMeta(payload: PlayerStatePayload, frame: PlayerDaemonEventFrame): PlayerStatePayload {
  const out: PlayerStatePayload = { ...payload }
  if (frame.gen !== undefined) out.gen = frame.gen
  if (frame.loaded !== undefined) out.loaded = frame.loaded
  return out
}
