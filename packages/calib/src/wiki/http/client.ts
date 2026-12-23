
/**
 * 受控 HTTP 客户端（零第三方依赖）。
 *
 * 覆盖原版 urllib 行为：系统代理、中文 URL、重定向、GBK/Big5 解码、567/5xx 退避、
 * 请求限速、字节上限、SSRF 守卫；额外支持 CONNECT 隧道与 DNS 校验。
 */
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'

import { DEFAULT_TIMEOUT_MS, MAX_FETCH_BYTES, REQUEST_PAUSE_MS, RETRY_BACKOFF_MS, UA, UA_MOBILE } from '../constants.js'
import { decodeBody } from './charset.js'
import { assertUrlAllowed, pinAddress, type GuardOptions } from './guard.js'
import { normalizeProxy, resolveProxy, shouldBypassProxy, type ProxyInfo } from './proxy.js'

export interface HttpClientOptions {
  timeoutMs?: number
  maxBytes?: number
  pauseMs?: number
  /** 'direct' = 强制直连；字符串 = 指定代理；缺省 = 系统代理。 */
  proxy?: string
  userAgent?: string
  sleep?: (ms: number) => Promise<void>
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  referer?: string
  mobile?: boolean
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
  allowPrivate?: boolean
  allowlist?: string[]
  /** false = 不做 567/5xx 重试。 */
  retry?: boolean
}

export interface HttpResponse {
  status: number
  text: string
  finalUrl: string
  bytes: number
  headers: http.IncomingHttpHeaders
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504, 567])
const MAX_RETRY_ATTEMPTS = 2

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseRetryAfterMs(header: string | string[] | undefined): number | null {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return null
  const secs = Number(raw.trim())
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 15_000)
  const ts = Date.parse(raw)
  if (Number.isFinite(ts)) return Math.min(Math.max(0, ts - Date.now()), 15_000)
  return null
}

function defaultHeaders(options: HttpRequestOptions, userAgent?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': userAgent || (options.mobile ? UA_MOBILE : UA),
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7',
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    Connection: 'close'
  }
  if (options.referer) headers.Referer = options.referer
  Object.assign(headers, options.headers ?? {})
  return headers
}

function decompress(buffer: Buffer, encoding: string): Buffer {
  const value = (encoding || '').toLowerCase().trim()
  try {
    if (value.includes('gzip')) return zlib.gunzipSync(buffer)
    if (value.includes('deflate')) return zlib.inflateSync(buffer)
    if (value.includes('br')) return zlib.brotliDecompressSync(buffer)
  } catch {
    return buffer
  }
  return buffer
}

interface RawResponse {
  status: number
  body: Buffer
  headers: http.IncomingHttpHeaders
}

export class HttpClient {
  private readonly options: HttpClientOptions
  private proxyCache: { at: number; info: ProxyInfo } | null = null
  private readonly hostLastAt = new Map<string, number>()
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options: HttpClientOptions = {}) {
    this.options = options
    this.sleep = options.sleep ?? sleep
  }

  private async proxyInfo(): Promise<ProxyInfo> {
    if (this.options.proxy === 'direct') return { url: null, source: 'off', bypass: [] }
    if (this.options.proxy) {
      return { url: normalizeProxy(this.options.proxy), source: 'env', bypass: [] }
    }
    if (this.proxyCache && Date.now() - this.proxyCache.at < 60_000) return this.proxyCache.info
    const info = resolveProxy()
    this.proxyCache = { at: Date.now(), info }
    return info
  }

  private async throttle(host: string): Promise<void> {
    const pause = this.options.pauseMs ?? REQUEST_PAUSE_MS
    if (pause <= 0) return
    const last = this.hostLastAt.get(host) ?? 0
    const wait = last + pause - Date.now()
    if (wait > 0) await this.sleep(wait)
    this.hostLastAt.set(host, Date.now())
  }

  /** GET/POST 一个 URL（自动重定向、解码、重试）；失败抛错。 */
  async request(rawUrl: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    const timeoutMs = options.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const maxBytes = options.maxBytes ?? this.options.maxBytes ?? MAX_FETCH_BYTES
    const maxRedirects = options.maxRedirects ?? 5
    const guard: GuardOptions = { allowPrivate: options.allowPrivate, allowlist: options.allowlist }
    let current = rawUrl
    let method = options.method ?? 'GET'
    let body = options.body
    let redirects = 0
    const proxyInfo = await this.proxyInfo()
    for (;;) {
      let hostForProxy = ''
      try {
        hostForProxy = new URL(current).hostname.toLowerCase()
      } catch {
        /* 交给 assertUrlAllowed 报无效 URL */
      }
      const viaProxy = Boolean(
        proxyInfo.url && hostForProxy && !shouldBypassProxy(hostForProxy, proxyInfo.bypass)
      )
      const url = await assertUrlAllowed(current, { ...guard, viaProxy })
      await this.throttle(url.hostname)
      let raw = await this.send(url, { ...options, method, body, timeoutMs, maxBytes }, guard)
      let attempt = 0
      while (RETRY_STATUS.has(raw.status) && options.retry !== false && attempt < MAX_RETRY_ATTEMPTS) {
        const retryAfter = parseRetryAfterMs(raw.headers['retry-after'])
        const backoff = retryAfter ?? RETRY_BACKOFF_MS * Math.pow(2, attempt)
        attempt += 1
        await this.sleep(backoff)
        await this.throttle(url.hostname)
        raw = await this.send(url, { ...options, method, body, timeoutMs, maxBytes }, guard)
      }
      const location = raw.headers.location
      if ([301, 302, 303, 307, 308].includes(raw.status) && location) {
        if (redirects >= maxRedirects) {
          return this.toResponse(raw, current)
        }
        redirects += 1
        current = new URL(String(location), url).href
        if (raw.status === 303) {
          method = 'GET'
          body = undefined
        }
        continue
      }
      return this.toResponse(raw, current)
    }
    // 理论上到不了这里；保留给 TypeScript 收窄。
    throw new Error(`请求失败：${rawUrl}`)
  }

  async getJson<T = Record<string, unknown>>(url: string, options: HttpRequestOptions = {}): Promise<T> {
    try {
      const response = await this.request(url, options)
      return JSON.parse(response.text || '{}') as T
    } catch {
      return {} as T
    }
  }

  async postForm(url: string, data: Record<string, string>, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    const body = new URLSearchParams(data).toString()
    return this.request(url, {
      ...options,
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: 'application/json, text/plain, */*',
        ...(options.headers ?? {})
      }
    })
  }

  private toResponse(raw: RawResponse, finalUrl: string): HttpResponse {
    const encoding = String(raw.headers['content-encoding'] ?? '')
    const decoded = decompress(raw.body, encoding)
    const contentType = String(raw.headers['content-type'] ?? '')
    return {
      status: raw.status,
      text: decodeBody(decoded, contentType),
      finalUrl,
      bytes: decoded.length,
      headers: raw.headers
    }
  }

  private async send(
    url: URL,
    options: HttpRequestOptions & { method: string; body?: string; timeoutMs: number; maxBytes: number },
    guard: GuardOptions
  ): Promise<RawResponse> {
    const proxy = await this.proxyInfo()
    if (proxy.url && !shouldBypassProxy(url.hostname, proxy.bypass)) {
      return this.sendViaProxy(url, proxy.url, options)
    }
    return this.sendDirect(url, options, guard)
  }

  private sendDirect(
    url: URL,
    options: HttpRequestOptions & { method: string; body?: string; timeoutMs: number; maxBytes: number },
    guard: GuardOptions
  ): Promise<RawResponse> {
    const isHttps = url.protocol === 'https:'
    const module = isHttps ? https : http
    const headers = defaultHeaders(options, this.options.userAgent)
    headers.Host = url.host
    const requestOptions: https.RequestOptions = {
      host: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: options.method,
      headers,
      timeout: options.timeoutMs,
      agent: false,
      ...(isHttps ? { servername: url.hostname, rejectUnauthorized: true } : {}),
      // 直连时把已校验的解析结果 pin 给 socket，防止 DNS 重绑定。
      lookup: ((hostname: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        // Node 20+ 的 autoSelectFamily 会带 all=true；无论分支都走同一份已校验地址，防 DNS 重绑定。
        pinAddress(hostname, guard.allowPrivate)
          .then((pinned) => {
            if (!pinned) {
              callback(new Error('DNS 无可用地址'))
              return
            }
            callback(null, lookupOptions?.all ? [pinned] : pinned.address, pinned.family)
          })
          .catch((error: Error) => callback(error))
      }) as unknown as https.RequestOptions['lookup']
    }
    return this.collect(module.request(requestOptions, undefined), options)
  }

  private async sendViaProxy(
    url: URL,
    proxyUrl: string,
    options: HttpRequestOptions & { method: string; body?: string; timeoutMs: number; maxBytes: number }
  ): Promise<RawResponse> {
    const proxy = new URL(proxyUrl)
    const proxyPort = Number.parseInt(proxy.port || '80', 10)
    const proxyAuth =
      proxy.username || proxy.password
        ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
        : ''
    const baseHeaders = defaultHeaders(options, this.options.userAgent)
    const proxyHeaders: Record<string, string> = proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}

    if (url.protocol === 'http:') {
      const headers = { ...baseHeaders, Host: url.host, ...proxyHeaders }
      const req = http.request({
        host: proxy.hostname,
        port: proxyPort,
        path: `${url.origin}${url.pathname}${url.search}`,
        method: options.method,
        headers,
        timeout: options.timeoutMs,
        agent: false
      })
      return this.collect(req, options)
    }

    const socket = await this.connectTunnel(proxy, url, proxyPort, options.timeoutMs, proxyAuth)
    const tlsSocket = tls.connect({ socket, servername: url.hostname })
    await new Promise<void>((resolve, reject) => {
      tlsSocket.once('secureConnect', () => resolve())
      tlsSocket.once('error', reject)
    })
    const agent = new http.Agent({ keepAlive: false })
    ;(agent as unknown as { createConnection: () => net.Socket }).createConnection = () => tlsSocket
    const headers = { ...baseHeaders, Host: url.host }
    const req = http.request({
      host: url.hostname,
      port: 443,
      path: `${url.pathname}${url.search}`,
      method: options.method,
      headers,
      timeout: options.timeoutMs,
      agent
    })
    return this.collect(req, options)
  }

  private connectTunnel(proxy: URL, target: URL, proxyPort: number, timeoutMs: number, proxyAuth: string): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Host: `${target.hostname}:443` }
      if (proxyAuth) headers['Proxy-Authorization'] = proxyAuth
      const req = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: 'CONNECT',
        path: `${target.hostname}:443`,
        headers,
        timeout: timeoutMs,
        agent: false
      })
      req.once('connect', (response, socket) => {
        if (response.statusCode === 200) {
          socket.setTimeout(0)
          resolve(socket)
        } else {
          socket.destroy()
          reject(new Error(`代理 CONNECT 失败：HTTP ${response.statusCode}`))
        }
      })
      req.once('error', reject)
      req.once('timeout', () => req.destroy(new Error('代理 CONNECT 超时')))
      req.end()
    })
  }

  private collect(req: http.ClientRequest, options: { body?: string; timeoutMs: number; maxBytes: number }): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        fn()
      }
      req.once('response', (response) => {
        const chunks: Buffer[] = []
        let total = 0
        response.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total > options.maxBytes) {
            response.destroy()
            req.destroy()
            finish(() => reject(new Error(`响应超过 ${options.maxBytes} bytes`)))
            return
          }
          chunks.push(chunk)
        })
        response.once('end', () => {
          finish(() =>
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks),
              headers: response.headers
            })
          )
        })
        response.once('error', (error) => finish(() => reject(error)))
      })
      req.once('error', (error) => finish(() => reject(error)))
      req.once('timeout', () => req.destroy(new Error('请求超时')))
      if (options.body) req.write(options.body)
      req.end()
    })
  }
}
