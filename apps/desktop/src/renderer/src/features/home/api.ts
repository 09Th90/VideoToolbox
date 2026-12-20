
/**
 * 首页积木的唯一服务边界。
 *
 * feature.json 用对象声明三个服务端口，本文件把它们落到 preload 的三个类型化方法：
 *   status.get       → status:get（statusGet）       → Python `status --json`
 *   info.probe       → info:probe（infoProbe）       → Python `info <path> --json`
 *   dialog.pickMedia → dialog:pickMedia（pickMedia） → 系统媒体选择对话框
 *
 * 页面只调用这里返回的 HomeApi；preload 方法名、通道名与结果归一全部收在本文件，
 * 页面和组件不直接读取 preload 桥对象，也不出现裸 ipcRenderer。
 *
 * 服务缺失 / 返回失败 / 用户取消 / 空结果都返回明确状态，绝不伪造“正常”。
 */
import type {
  StatusAiInfo,
  StatusSnapshot,
  StatusToolInfo
} from '../../../../shared/contracts/app'
import type {
  MediaFileKind,
  MediaInfo
} from '../../../../shared/contracts/media'
import type {
  HomeApi,
  HomeCheckState,
  HomePickResult,
  HomeProbeResult,
  HomeServiceAvailability,
  HomeServiceKey,
  HomeServiceRoute,
  HomeStatusCheck,
  HomeStatusFeatures,
  HomeStatusLevel,
  HomeStatusReport
} from './types'

/** 首页对象化服务依赖的声明顺序，和 feature.json 的 services 保持一致。 */
export const HOME_SERVICE_ROUTES: readonly HomeServiceRoute[] = [
  {
    key: 'status',
    id: 'status.get',
    channel: 'status:get',
    purpose: '模块注册与运行状态',
    method: 'statusGet'
  },
  {
    key: 'info',
    id: 'info.probe',
    channel: 'info:probe',
    purpose: '媒体元信息探测',
    method: 'infoProbe'
  },
  {
    key: 'dialog',
    id: 'dialog.pickMedia',
    channel: 'dialog:pickMedia',
    purpose: '媒体文件选择对话框',
    method: 'pickMedia'
  }
]

type UnknownFn = (...args: unknown[]) => unknown
type BridgeRecord = Record<string, unknown>

/* ------------------------------------------------------------------ */
/* 运行时收窄与调用                                                     */
/* ------------------------------------------------------------------ */

function bridgeOf(api: unknown): BridgeRecord | null {
  if (typeof api !== 'object' || api === null) return null
  return api as BridgeRecord
}

function fnOf(bridge: BridgeRecord | null, method: string): UnknownFn | null {
  if (!bridge) return null
  const candidate = bridge[method]
  return typeof candidate === 'function' ? (candidate as UnknownFn) : null
}

function call(bridge: BridgeRecord, fn: UnknownFn, args: unknown[] = []): Promise<unknown> {
  try {
    return Promise.resolve(fn.apply(bridge, args))
  } catch (error) {
    return Promise.reject(error)
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function routeOf(key: HomeServiceKey): HomeServiceRoute {
  const route = HOME_SERVICE_ROUTES.find((item) => item.key === key)
  if (!route) throw new Error(`[home] 未声明服务端口：${key}`)
  return route
}

function transportLabel(route: HomeServiceRoute): string {
  return `${route.channel}（${route.method}）`
}

function missingReason(route: HomeServiceRoute): string {
  return `宿主未暴露 ${route.method}；${route.channel} 尚未接线。`
}

/** 服务失败信封统一成「code：原因」，便于界面直接展示。 */
function serviceFailure(raw: Record<string, unknown>, fallback: string): string {
  const code = readString(raw.code)
  const reason = readString(raw.error) ?? fallback
  return code ? `${code}：${reason}` : reason
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}

/* ------------------------------------------------------------------ */
/* 服务路由表可用性                                                     */
/* ------------------------------------------------------------------ */

export function readHomeServiceAvailability(bridge?: unknown): HomeServiceAvailability[] {
  const api = bridgeOf(bridge)

  return HOME_SERVICE_ROUTES.map((route) => {
    const ready = fnOf(api, route.method) !== null
    return {
      key: route.key,
      id: route.id,
      channel: route.channel,
      state: ready ? 'ready' : 'unavailable',
      transport: ready ? transportLabel(route) : '无可用传输',
      reason: ready ? undefined : missingReason(route)
    }
  })
}

/* ------------------------------------------------------------------ */
/* status.get                                                          */
/* ------------------------------------------------------------------ */

export function createHomeApi(bridge?: unknown): HomeApi {
  const api = bridgeOf(bridge)

  return {
    routes: HOME_SERVICE_ROUTES,
    availability: () => readHomeServiceAvailability(bridge),
    status: () => readStatus(api),
    pickMedia: () => readPickMedia(api),
    probe: (path) => readProbe(api, path)
  }
}

async function readStatus(bridge: BridgeRecord | null): Promise<HomeStatusReport> {
  const fetchedAt = new Date().toISOString()
  const route = routeOf('status')

  if (!bridge) {
    return {
      level: 'unavailable',
      transport: '无可用传输',
      summary: '壳层未注入 preload api，status.get 无法执行。',
      checks: [],
      fetchedAt
    }
  }

  const fn = fnOf(bridge, route.method)
  if (!fn) {
    return {
      level: 'unavailable',
      transport: '无可用传输',
      summary: missingReason(route),
      checks: [],
      fetchedAt
    }
  }

  try {
    const raw = await call(bridge, fn)
    return normalizeStatus(raw, fetchedAt)
  } catch (error) {
    return {
      level: 'failed',
      transport: transportLabel(route),
      summary: `status:get 调用失败：${errorText(error)}`,
      checks: [],
      fetchedAt
    }
  }
}

function normalizeStatus(raw: unknown, fetchedAt: string): HomeStatusReport {
  if (!isRecord(raw)) {
    return failedStatus('status:get 返回的不是对象。', fetchedAt)
  }
  if (raw.ok === false) {
    return failedStatus(serviceFailure(raw, 'status:get 返回 ok=false。'), fetchedAt)
  }
  if (raw.ok !== true) {
    return failedStatus('status:get 返回结构无法识别（缺少 ok 字段）。', fetchedAt)
  }
  if (!isRecord(raw.status)) {
    return failedStatus('status:get 返回 ok=true，但缺少 status 快照。', fetchedAt)
  }

  const snapshot = raw.status as unknown as StatusSnapshot
  const checks = buildStatusChecks(snapshot)
  const features = readFeatures(snapshot)
  const ok = checks.filter((check) => check.state === 'ok').length
  const failed = checks.filter((check) => check.state === 'failed').length
  const unavailable = checks.filter((check) => check.state === 'unavailable').length

  let level: HomeStatusLevel
  if (failed === 0 && unavailable === 0) level = 'ok'
  else if (failed === checks.length) level = 'failed'
  else level = 'partial'

  const version = readString(snapshot.version)
  return {
    level,
    transport: 'status:get（statusGet）',
    summary: `status:get${version ? ` v${version}` : ''} · ${checks.length} 项检查：${ok} 成功 / ${failed} 失败 / ${unavailable} 未就绪`,
    checks,
    version,
    features,
    fetchedAt
  }
}

function buildStatusChecks(snapshot: StatusSnapshot): HomeStatusCheck[] {
  const version = readString(snapshot.version)
  const appRoot = readString(snapshot.appRoot)
  const probe = readString(snapshot.probe) ?? 'unknown'

  const checks: HomeStatusCheck[] = [
    {
      id: 'python.status',
      label: 'Python 状态',
      state: 'ok',
      detail: `${version ? `v${version}` : '版本未知'} · ${appRoot || '根目录未知'} · probe=${probe}`
    }
  ]

  const ffmpeg = toolInfo(snapshot.ffmpeg)
  const ffprobe = toolInfo(snapshot.ffprobe)
  const codecsOk = ffmpeg.available && ffprobe.available
  checks.push({
    id: 'ffmpeg',
    label: 'ffmpeg / ffprobe',
    state: codecsOk ? 'ok' : 'failed',
    detail: `ffmpeg ${toolDetail(ffmpeg)} / ffprobe ${toolDetail(ffprobe)}`
  })

  const ytDlp = toolInfo(snapshot.ytDlp)
  const deno = toolInfo(snapshot.deno)
  const downloadReady = ytDlp.available && deno.available
  checks.push({
    id: 'download-tools',
    label: '下载工具',
    state: downloadReady ? 'ok' : 'unavailable',
    detail: `yt-dlp ${ytDlp.available ? '在位' : '缺失'} · deno ${deno.available ? '在位' : '缺失'}`
  })

  const ai = snapshot.ai as StatusAiInfo | undefined
  const asr = ai?.asr
  const aiConfigured = ai?.configured === true
  const asrReady = asr?.ready === true
  checks.push({
    id: 'ai-asr',
    label: 'AI / ASR',
    state: aiConfigured && asrReady ? 'ok' : 'unavailable',
    detail: `AI ${aiConfigured ? '已配置' : '未配置'}${ai?.model ? `（${ai.model}）` : ''} · ASR ${asrReady ? '就绪' : '未就绪'}${asr?.mode ? `（${asr.mode}）` : ''}`
  })

  const features = readFeatures(snapshot)
  const featuresOk = !features.error && features.total > 0 && features.available === features.total
  checks.push({
    id: 'python.features',
    label: '功能模块',
    state: featuresOk ? 'ok' : 'failed',
    detail: features.error
      ? features.error
      : `${features.available}/${features.total} 个模块在位（${features.probe}，仅模块存在性）`
  })

  return checks
}

function toolInfo(value: StatusToolInfo | undefined): StatusToolInfo {
  if (!value || typeof value !== 'object') return { detail: '', available: false }
  return { detail: readString(value.detail) ?? '', available: value.available === true }
}

function toolDetail(tool: StatusToolInfo): string {
  if (tool.available) return tool.detail || '在位'
  return tool.detail || '缺失'
}

function readFeatures(snapshot: StatusSnapshot): HomeStatusFeatures {
  const list = Array.isArray(snapshot.features) ? snapshot.features : []
  const available = list.filter((feature) => feature && feature.available === true).length
  return {
    total: list.length,
    available,
    probe: readString(snapshot.probe) ?? 'unknown',
    error: readString(snapshot.featuresError)
  }
}

function failedStatus(summary: string, fetchedAt: string): HomeStatusReport {
  return {
    level: 'failed',
    transport: 'status:get（statusGet）',
    summary,
    checks: [{ id: 'status.get', label: 'status:get', state: 'failed', detail: summary }],
    fetchedAt
  }
}

/* ------------------------------------------------------------------ */
/* dialog.pickMedia                                                    */
/* ------------------------------------------------------------------ */

async function readPickMedia(bridge: BridgeRecord | null): Promise<HomePickResult> {
  const route = routeOf('dialog')
  if (!bridge) {
    return { state: 'unavailable', reason: '壳层未注入 preload api，无法打开媒体选择对话框。', transport: '无可用传输' }
  }

  const fn = fnOf(bridge, route.method)
  if (!fn) {
    return { state: 'unavailable', reason: missingReason(route), transport: '无可用传输' }
  }

  try {
    const raw = await call(bridge, fn, [{}])
    return normalizePick(raw, transportLabel(route))
  } catch (error) {
    return {
      state: 'failed',
      reason: `dialog:pickMedia 调用失败：${errorText(error)}`,
      transport: transportLabel(route)
    }
  }
}

function normalizePick(raw: unknown, transport: string): HomePickResult {
  if (!isRecord(raw)) {
    return { state: 'failed', reason: '选择服务返回的不是对象。', transport }
  }
  if (raw.ok === false) {
    return { state: 'failed', reason: serviceFailure(raw, '选择服务返回 ok=false。'), transport }
  }
  if (raw.canceled === true) {
    return { state: 'canceled', reason: '对话框返回 canceled，用户取消了选择。', transport }
  }

  const path = readString(raw.path)
  if (!path) {
    return { state: 'failed', reason: '选择服务返回 ok=true，但缺少 path。', transport }
  }

  const kind = raw.kind === 'video' || raw.kind === 'audio' || raw.kind === 'subtitle' ? raw.kind : undefined
  return {
    state: 'picked',
    file: {
      path,
      name: readString(raw.name) ?? baseName(path),
      kind
    },
    transport
  }
}

/* ------------------------------------------------------------------ */
/* info.probe                                                          */
/* ------------------------------------------------------------------ */

async function readProbe(bridge: BridgeRecord | null, path: string): Promise<HomeProbeResult> {
  const target = path.trim()
  if (!target) {
    return { state: 'empty', reason: '没有待探测的媒体路径。', transport: '—' }
  }

  const route = routeOf('info')
  if (!bridge) {
    return { state: 'unavailable', reason: '壳层未注入 preload api，无法执行 info.probe。', transport: '无可用传输' }
  }

  const fn = fnOf(bridge, route.method)
  if (!fn) {
    return { state: 'unavailable', reason: missingReason(route), transport: '无可用传输' }
  }

  try {
    const raw = await call(bridge, fn, [target])
    return normalizeProbe(raw, transportLabel(route))
  } catch (error) {
    return {
      state: 'failed',
      reason: `info:probe 调用失败：${errorText(error)}`,
      transport: transportLabel(route)
    }
  }
}

function normalizeProbe(raw: unknown, transport: string): HomeProbeResult {
  if (!isRecord(raw)) {
    return { state: 'failed', reason: '探测服务返回的不是对象。', transport }
  }
  if (raw.ok === false) {
    return { state: 'failed', reason: serviceFailure(raw, '探测服务返回 ok=false。'), transport }
  }
  if (raw.ok !== true) {
    return { state: 'failed', reason: '探测服务返回结构无法识别（缺少 ok 字段）。', transport }
  }
  if (!isRecord(raw.info)) {
    return { state: 'empty', reason: 'info:probe 返回 ok=true，但没有 info 字段。', transport }
  }

  const info = normalizeMediaInfo(raw.info)
  if (!info) {
    return {
      state: 'failed',
      reason: 'info:probe 返回的 info 缺少 path / kind，无法安全展示。',
      transport
    }
  }
  return { state: 'ok', info, transport }
}

function normalizeMediaInfo(raw: Record<string, unknown>): MediaInfo | null {
  const path = readString(raw.path)
  const kind: MediaFileKind | null =
    raw.kind === 'video' || raw.kind === 'audio' || raw.kind === 'subtitle' ? raw.kind : null
  if (!path || !kind) return null

  const videoRaw = isRecord(raw.video) ? raw.video : null
  const audioRaw = isRecord(raw.audio) ? raw.audio : null

  return {
    path,
    kind,
    format: readString(raw.format) ?? '',
    durationSec: readNumberOrNull(raw.durationSec),
    sizeBytes: readNumberOrNull(raw.sizeBytes),
    video: videoRaw
      ? {
          codec: readString(videoRaw.codec) ?? '',
          width: readNumberOrNull(videoRaw.width),
          height: readNumberOrNull(videoRaw.height),
          fps: readNumberOrNull(videoRaw.fps)
        }
      : null,
    audio: audioRaw
      ? {
          codec: readString(audioRaw.codec) ?? '',
          channels: readNumberOrNull(audioRaw.channels),
          sampleRate: readNumberOrNull(audioRaw.sampleRate)
        }
      : null,
    nStreams: readNumberOrNull(raw.nStreams),
    nCues: readNumberOrNull(raw.nCues),
    timeSpan: readString(raw.timeSpan) ?? '',
    nTranslated: readNumberOrNull(raw.nTranslated)
  }
}

/** 供页面展示前检查：三个端口是否都在当前 bridge 上。 */
export function isHomeBridgeComplete(bridge?: unknown): boolean {
  return readHomeServiceAvailability(bridge).every((item) => item.state === 'ready')
}
