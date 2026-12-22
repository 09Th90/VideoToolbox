
/**
 * 模型自动识别服务（ZCode 化 M1）：GET {base}/models → 模型列表 / 上下文窗口 / 思考档位。
 *
 * 口径：
 * - OpenAI 兼容 /models；base 剥 /chat/completions 与 calib-ai-config 同口径；
 * - 密钥只在主进程内使用：仅当请求 base 与设置保存 base 一致时带 Bearer，错误信息 redact；
 * - 端点 metadata 优先（context_length / reasoning_efforts 等），缺失走 shared/ai-model-caps 启发兜底，
 *   并以 source='fallback' 明示，不假装端点识别；
 * - SSRF 闸：仅 http(s)，拒私网 / 本机 / 链路本地；VT_AI_DISCOVER_ALLOW 白名单只豁免名字启发，不豁免内网 IP；
 * - 单飞 + 60s 结果缓存，避免设置页连点打爆端点；发现快照经 writeAiDiscovered 原子落盘（只读键）。
 */
import {
  fallbackCaps,
  fallbackModelIds,
  parseModelEntry,
  type ParsedModelEntry
} from '../../shared/ai-model-caps'
import type {
  AiDiscoverOptions,
  AiDiscoverResult,
  AiDiscoveredModel,
  AiDiscoveredRecord
} from '../../shared/contracts/settings'
import { currentSecrets, readSettingsStore, writeAiDiscovered } from './settings-store'
import { redactSettingsText } from './settings'

export interface AiDiscoverDeps {
  env?: NodeJS.ProcessEnv
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>
  now?: () => number
}

const TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 60_000

export function stripCompletionsSuffix(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
}

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const parts = match.slice(1).map((item) => Number(item))
  if (parts.some((part) => part > 255)) return false
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

function isPrivateIpv6(host: string): boolean {
  const lower = host.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true
  }
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower)
  if (mapped) return isPrivateIpv4(mapped[1])
  return false
}

function looksLocalName(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal')
  )
}

/** SSRF 闸（移植 python check_url 口径）：白名单不豁免内网 IP 字面量。 */
export function checkDiscoverUrl(
  baseUrl: string,
  env: NodeJS.ProcessEnv = process.env
): { ok: true; url: string } | { ok: false; error: string } {
  const raw = (baseUrl || '').trim()
  if (!raw) return { ok: false, error: '未配置 API 请求地址：请先填写并保存' }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, error: 'API 请求地址不是合法 URL' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'API 请求地址仅支持 http / https' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) {
    return { ok: false, error: 'API 请求地址指向内网 / 本机，已拒绝出网（SSRF 闸）' }
  }
  const allow = (env.VT_AI_DISCOVER_ALLOW ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  if (!allow.includes(host) && looksLocalName(host)) {
    return { ok: false, error: 'API 请求地址指向本机 / 内网名字，已拒绝出网（SSRF 闸）' }
  }
  return { ok: true, url: stripCompletionsSuffix(raw) }
}

function toView(entry: ParsedModelEntry): AiDiscoveredModel {
  return {
    id: entry.id,
    ...(entry.contextWindow ? { contextWindow: entry.contextWindow } : {}),
    ...(entry.maxOutputTokens ? { maxOutputTokens: entry.maxOutputTokens } : {}),
    ...(entry.efforts?.length ? { efforts: [...entry.efforts] } : {})
  }
}

function buildRecord(
  model: string,
  contextTokens: number,
  efforts: readonly string[],
  source: 'endpoint' | 'fallback',
  models: AiDiscoveredModel[],
  now: () => number
): AiDiscoveredRecord {
  return {
    model,
    contextTokens,
    efforts: [...efforts],
    source,
    at: new Date(now()).toISOString(),
    models
  }
}

const inflight = new Map<string, Promise<AiDiscoverResult>>()
const resultCache = new Map<string, { at: number; result: AiDiscoverResult }>()

/** 测试隔离：清空单飞与缓存（生产不需要调用）。 */
export function resetDiscoverCache(): void {
  inflight.clear()
  resultCache.clear()
}

async function runDiscover(
  base: string,
  focus: string,
  deps: AiDiscoverDeps
): Promise<AiDiscoverResult> {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const doFetch = deps.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init))
  const stored = readSettingsStore()
  const secret = base === stripCompletionsSuffix(stored.ai.baseUrl) ? currentSecrets().ai : ''
  const secrets = secret ? [secret] : []

  const fallback = (note?: string): AiDiscoverResult => {
    const caps = fallbackCaps(focus)
    const models = fallbackModelIds(focus).map((id) => ({ id }))
    const record = buildRecord(focus, caps.contextTokens, caps.efforts, 'fallback', models, now)
    writeAiDiscovered(record)
    return {
      ok: true,
      source: 'fallback',
      models,
      discovered: record,
      ...(note ? { error: redactSettingsText(note, secrets) } : {})
    }
  }

  let response: Response
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      response = await doFetch(`${base}/models`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(secret ? { Authorization: `Bearer ${secret}` } : {})
        },
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    return fallback(`模型列表请求失败：${(error as Error).message}`)
  }
  if (!response.ok) return fallback(`模型列表请求失败：HTTP ${response.status}`)

  let entries: ParsedModelEntry[] = []
  try {
    const json = (await response.json()) as Record<string, unknown>
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : []
    entries = list
      .map((item) => parseModelEntry(item))
      .filter((item): item is ParsedModelEntry => item !== null)
  } catch (error) {
    return fallback(`模型列表解析失败：${(error as Error).message}`)
  }
  if (!entries.length) return fallback('端点返回空模型列表')

  const models = entries.map(toView)
  const entry = entries.find((item) => item.id === focus)
  const caps = fallbackCaps(focus)
  const contextTokens = entry?.contextWindow ?? caps.contextTokens
  const efforts = entry?.efforts?.length ? entry.efforts : caps.efforts
  const source: 'endpoint' | 'fallback' =
    entry && (entry.contextWindow || entry.maxOutputTokens || entry.efforts?.length) ? 'endpoint' : 'fallback'
  const record = buildRecord(focus, contextTokens, efforts, source, models, now)
  writeAiDiscovered(record)
  return { ok: true, source, models, discovered: record }
}

/**
 * 模型 / 上下文 / 思考档位自动识别入口（IPC ai:discover）。
 * 失败（除 SSRF / 非法 URL）一律回退兜底表并明示 source=fallback，不伪报端点识别。
 */
export async function discoverAiModels(
  options: AiDiscoverOptions = {},
  deps: AiDiscoverDeps = {}
): Promise<AiDiscoverResult> {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const stored = readSettingsStore()
  const guard = checkDiscoverUrl(options.baseUrl?.trim() || stored.ai.baseUrl, env)
  if (!guard.ok) return { ok: false, source: 'fallback', models: [], error: guard.error }
  const base = guard.url
  const focus = (options.model || '').trim() || stored.ai.textModel
  const key = `${base}|${focus}`

  const cached = resultCache.get(key)
  if (cached && now() - cached.at < CACHE_TTL_MS) return cached.result
  const pending = inflight.get(key)
  if (pending) return pending

  const promise = runDiscover(base, focus, deps).then((result) => {
    resultCache.set(key, { at: now(), result })
    return result
  })
  inflight.set(key, promise)
  try {
    return await promise
  } finally {
    inflight.delete(key)
  }
}