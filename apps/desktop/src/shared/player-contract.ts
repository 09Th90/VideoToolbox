// @version 4.22.5

/**
 * 播放器契约（ADR-0003 §10 冻结；§10.5 通道平面）。
 *
 * - `player:command` 为业务 invoke 通道（计入 30 通道契约，Round7 Phase 3 接线），
 *   动作 / 结果联合定义在 shared/types.ts（PlayerCommandAction / PlayerCommandResult）；
 * - `player:rect`（渲染 → 主，单向 send）与 `player:state`（主 → 渲染事件）为独立平面，
 *   与 win: 平面同口径，不计业务通道，也不进入 IpcEventContract；
 * - 通道字面量只允许出现在本文件，main / preload 必须引用这里的常量；
 * - daemon wire 协议（§10.3）：常驻 Python 子进程，stdin/stdout 行分隔 JSON、显式 UTF-8。
 */

/** 渲染 → 主：视频区几何（CSS 像素 × dpr → 主进程 SetWindowPos）。 */
export const PLAYER_SEND_CHANNELS = {
  rect: 'player:rect'
} as const

/** 主 → 渲染：mpv 属性节流推送（~40ms，对齐 Qt 轮询）。 */
export const PLAYER_EVENT_CHANNELS = {
  state: 'player:state'
} as const

export type PlayerSendChannel =
  (typeof PLAYER_SEND_CHANNELS)[keyof typeof PLAYER_SEND_CHANNELS]
export type PlayerEventChannel =
  (typeof PLAYER_EVENT_CHANNELS)[keyof typeof PLAYER_EVENT_CHANNELS]

/** player:rect 载荷：视频区在窗口内的几何（CSS 像素）+ 设备像素比。 */
export interface PlayerRectPayload {
  x: number
  y: number
  w: number
  h: number
  dpr: number
}

/**
 * player:state 载荷：节流推送的播放器状态快照（增量字段，未变化的字段缺省）。
 * 对应 daemon 事件流 position / duration / state / fps / aspect（ADR §10.3）。
 */
export interface PlayerStatePayload {
  positionMs?: number
  durationMs?: number
  pause?: boolean
  fps?: number
  aspect?: number | null
}

/* ------------------------------------------------------------------ *
 * daemon wire 协议（§10.3 冻结）：行分隔 JSON / 显式 UTF-8，三类帧
 * ------------------------------------------------------------------ */

/** daemon 请求 op（与 PlayerCommandAction 一一对应；quit 仅由主进程退出钩子使用）。 */
export type PlayerDaemonOp =
  | 'load'
  | 'play'
  | 'pause'
  | 'seek'
  | 'step'
  | 'speed'
  | 'close'
  | 'rect'
  | 'quit'

/** TS → daemon 请求帧（一行一个 JSON 对象，不含换行符；由 transport 追加行分隔）。 */
export interface PlayerDaemonRequestFrame {
  id: number
  op: PlayerDaemonOp
  /** load：媒体文件绝对路径。 */
  file?: string
  /** seek：目标毫秒；exact=true 走 hr-seek absolute+exact。 */
  ms?: number
  exact?: boolean
  /** step：步进帧数（负数回退）。 */
  n?: number
  /** speed：倍率。 */
  rate?: number
  /** rect：父窗口客户区相对坐标（物理像素）。 */
  x?: number
  y?: number
  w?: number
  h?: number
}

/**
 * daemon → TS 响应帧：`{event:'resp', req:<请求 id>, ok, error?}`（req/id 双口径兼容 spike）。
 * 错误字段双口径：`error`（ADR）/ `err`（spike）；成功载荷双口径：`value`（ADR）/ `result`（spike）。
 */
export interface PlayerDaemonRespFrame {
  kind: 'resp'
  id: number | null
  ok: boolean
  error: string | null
  value?: unknown
}

/**
 * daemon → TS 事件帧：ready 握手 + position/duration/state/fps/aspect 属性推送。
 * `pos` 是 daemon 实际发射的 `position` 别名；`bye` 为诊断事件（不进 player:state、不新增通道）。
 */
export interface PlayerDaemonEventFrame {
  kind: 'event'
  event: 'ready' | 'position' | 'duration' | 'state' | 'fps' | 'aspect' | 'bye'
  positionMs?: number
  durationMs?: number
  pause?: boolean
  fps?: number
  aspect?: number | null
  /** bye 诊断帧：daemon 主动退出（fatal=true 表示致命错误兜底退出）。 */
  fatal?: boolean
}

export type PlayerDaemonFrame = PlayerDaemonRespFrame | PlayerDaemonEventFrame

/** 正式事件名 + daemon 实际别名（`pos` → `position`）；`bye` 为诊断事件，不映射进 player:state。 */
const DAEMON_EVENTS = new Set(['ready', 'position', 'pos', 'duration', 'state', 'fps', 'aspect', 'bye'])

/** 容错数值：接受 number，拒绝 NaN / Infinity。 */
function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** daemon 的响应关联字段兼容双口径：spike 用 `req`，ADR 帧用 `id`。 */
function correlationId(record: Record<string, unknown>): number | null {
  const req = record.req ?? record.id
  return typeof req === 'number' && Number.isInteger(req) ? req : null
}

/**
 * 响应错误字段双口径：`error`（ADR）/ `err`（spike）。
 * 只接受字符串；非字符串视为无错误文本。
 */
function respErrorText(record: Record<string, unknown>): string | null {
  const raw = record.error !== undefined ? record.error : record.err
  return typeof raw === 'string' ? raw : null
}

/**
 * 响应成功载荷双口径：`value`（ADR）/ `result`（spike）。
 * 用 `!== undefined` 判空，保留 `false` / `0` 等合法假值；两者都缺省返回 undefined。
 */
function respValue(record: Record<string, unknown>): unknown {
  if (record.value !== undefined) return record.value
  if (record.result !== undefined) return record.result
  return undefined
}

/**
 * 解析 daemon 的单行输出（已是 UTF-8 文本；非 JSON 或不属于三类帧的行返回 null，
 * 调用方可降级为诊断日志）。
 */
export function parsePlayerDaemonFrame(line: string): PlayerDaemonFrame | null {
  const text = line.trim()
  if (!text) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const event = typeof record.event === 'string' ? record.event : ''

  if (event === 'resp') {
    const value = respValue(record)
    return {
      kind: 'resp',
      id: correlationId(record),
      ok: record.ok === true,
      error: respErrorText(record),
      ...(value !== undefined ? { value } : {})
    }
  }

  // 兼容口径：无 event 字段但带 ok + 关联 id 的对象同样视为响应帧。
  if (!event && record.ok !== undefined && correlationId(record) !== null) {
    const value = respValue(record)
    return {
      kind: 'resp',
      id: correlationId(record),
      ok: record.ok === true,
      error: respErrorText(record),
      ...(value !== undefined ? { value } : {})
    }
  }

  if (DAEMON_EVENTS.has(event)) {
    switch (event) {
      case 'ready':
        return { kind: 'event', event: 'ready' }
      case 'pos':
      case 'position': {
        // `pos` 是 daemon 实际发射的 position 别名；同一帧若带 pause:boolean，一并落进该帧，
        // 让 statePayloadOf 在同一帧同时更新 position 与 playing。
        const ms = asFiniteNumber(record.ms ?? record.value)
        return {
          kind: 'event',
          event: 'position',
          ...(ms !== null ? { positionMs: Math.round(ms) } : {}),
          ...(typeof record.pause === 'boolean' ? { pause: record.pause } : {})
        }
      }
      case 'duration':
        return { kind: 'event', event, ...(asFiniteNumber(record.ms ?? record.value) !== null
          ? { durationMs: Math.round(asFiniteNumber(record.ms ?? record.value) as number) }
          : {}) }
      case 'state':
        return { kind: 'event', event, ...(typeof record.pause === 'boolean' ? { pause: record.pause } : {}) }
      case 'fps':
        return { kind: 'event', event, ...(asFiniteNumber(record.fps ?? record.value) !== null
          ? { fps: asFiniteNumber(record.fps ?? record.value) as number }
          : {}) }
      case 'bye': {
        // 诊断事件：daemon 主动退出；不映射进 player:state，也不新增通道。
        const fatal = record.fatal
        return {
          kind: 'event',
          event: 'bye',
          ...(typeof fatal === 'boolean' ? { fatal } : fatal !== undefined ? { fatal: true } : {})
        }
      }
      case 'aspect':
      default:
        return {
          kind: 'event',
          event: 'aspect',
          aspect: record.aspect !== undefined ? asFiniteNumber(record.aspect) : asFiniteNumber(record.value)
        }
    }
  }
  return null
}

/**
 * player:rect 载荷 → 物理像素矩形（spike electron-s1.js L139-148 逐字口径：
 * dpr 先四舍五入到 2 位小数，CSS 坐标 × dpr 后取整）。
 * 非法载荷（非有限数 / 负坐标 / dpr≤0）返回 null，调用方直接丢弃该帧。
 */
export function physicalRectOf(
  payload: unknown
): { x: number; y: number; w: number; h: number } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const rect = payload as Record<string, unknown>
  const dpr = asFiniteNumber(rect.dpr)
  if (dpr === null || dpr <= 0) return null
  const scaled = Math.round(dpr * 100) / 100
  const axis = (key: string): number | null => {
    const value = asFiniteNumber(rect[key])
    if (value === null || value < 0) return null
    return Math.round(value * scaled)
  }
  const x = axis('x')
  const y = axis('y')
  const w = axis('w')
  const h = axis('h')
  if (x === null || y === null || w === null || h === null) return null
  return { x, y, w, h }
}

/** 供门禁 / 测试读取的完整播放器独立平面（2 个通道，不含业务 player:command）。 */
export const PLAYER_CONTRACT = {
  send: PLAYER_SEND_CHANNELS,
  event: PLAYER_EVENT_CHANNELS
} as const
