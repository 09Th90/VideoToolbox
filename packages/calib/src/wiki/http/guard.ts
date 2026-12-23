
/** SSRF 守卫：协议/主机/私网地址/域白名单（对齐 MCP `check_url`，并补 DNS 缓存）。 */
import { promises as dns } from 'node:dns'
import net from 'node:net'

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BlockedUrlError'
  }
}

const PRIVATE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '[::1]'])

interface Resolved {
  at: number
  addresses: Array<{ address: string; family: number }>
}

const dnsCache = new Map<string, Resolved>()
const DNS_TTL_MS = 60_000

/** 域名白名单（VT_WEB_FETCH_ALLOW，逗号分隔，后缀匹配）。 */
export function readAllowList(): string[] {
  return (process.env.VT_WEB_FETCH_ALLOW ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

function ipv4Private(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return false
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true // 组播/保留
  return false
}

function isFakeIp(ip: string): boolean {
  if (net.isIP(ip) !== 4) return false
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10))
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)
}

/** 返回首个应拦截的解析地址；全部经代理命中 fake-IP 段时放行。 */
export function firstBlockedAddress(addresses: string[], options: GuardOptions = {}): string | null {
  if (options.allowPrivate) return null
  const privateAddresses = addresses.filter(isPrivateIp)
  if (privateAddresses.length === 0) return null
  // 仅当经 HTTP 代理转发、且全部解析结果都是 fake-IP 段时放行；
  // 混入真实内网地址或直连场景仍按 SSRF 拦截。
  const fakeIpViaProxy =
    Boolean(options.viaProxy) &&
    privateAddresses.length === addresses.length &&
    privateAddresses.every(isFakeIp)
  return fakeIpViaProxy ? null : (privateAddresses.find((address) => !isFakeIp(address)) ?? privateAddresses[0])
}

/** 私网/回环/链路本地/保留地址判定（IPv4 + IPv6）。 */
export function isPrivateIp(ip: string): boolean {
  const value = ip.trim().toLowerCase()
  const family = net.isIP(value)
  if (family === 4) return ipv4Private(value)
  if (family !== 6) return true
  if (value === '::1' || value === '::') return true
  if (value.startsWith('::ffff:')) {
    const tail = value.slice('::ffff:'.length)
    return net.isIP(tail) === 4 ? ipv4Private(tail) : true
  }
  if (value.startsWith('fc') || value.startsWith('fd')) return true // ULA
  if (/^fe[89ab]/.test(value)) return true // 链路本地
  if (value.startsWith('ff')) return true // 组播
  return false
}

async function lookupPublic(host: string): Promise<Array<{ address: string; family: number }>> {
  const cachedAddress = dnsCache.get(host)
  const now = Date.now()
  if (cachedAddress && now - cachedAddress.at < DNS_TTL_MS) return cachedAddress.addresses
  let addresses: Array<{ address: string; family: number }>
  try {
    addresses = await dns.lookup(host, { all: true, verbatim: true })
  } catch (error) {
    throw new BlockedUrlError(`DNS 解析失败：${(error as Error).message}`)
  }
  dnsCache.set(host, { at: now, addresses })
  return addresses
}

export interface GuardOptions {
  /** 仅测试用：放行本机/内网（生产路径绝不开启）。 */
  allowPrivate?: boolean
  allowlist?: string[]
  /**
   * 当前请求经 HTTP 代理转发：域名由代理侧解析，允许本机 TUN/Clash 等
   * fake-IP 代理返回的 198.18.0.0/15 地址（仍拒绝其它私网地址与 IP 字面量）。
   */
  viaProxy?: boolean
}

/** 校验 URL（协议、主机、白名单、解析后的私网地址）；返回解析后的 URL 对象。 */
export async function assertUrlAllowed(rawUrl: string, options: GuardOptions = {}): Promise<URL> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new BlockedUrlError('无效 URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlockedUrlError('只允许 http/https')
  }
  const host = url.hostname.toLowerCase()
  if (!host || PRIVATE_HOSTS.has(host)) {
    throw new BlockedUrlError('禁止访问本机/空主机')
  }
  const allow = (options.allowlist ?? readAllowList()).filter(Boolean)
  if (allow.length && !allow.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new BlockedUrlError(`域不在白名单：${host}`)
  }
  if (net.isIP(host)) {
    if (!options.allowPrivate && isPrivateIp(host)) {
      throw new BlockedUrlError(`禁止访问内网地址：${host}`)
    }
    return url
  }
  const addresses = await lookupPublic(host)
  if (!options.allowPrivate) {
    const blocked = firstBlockedAddress(
      addresses.map((item) => item.address),
      options
    )
    if (blocked) throw new BlockedUrlError(`禁止访问内网地址：${blocked}`)
  }
  return url
}

/** 取一个可用公网地址用于连接 pin（直连时传给 http.request 的 lookup）。 */
export async function pinAddress(host: string, allowPrivate = false): Promise<{ address: string; family: number } | null> {
  if (net.isIP(host)) return { address: host, family: net.isIP(host) as 4 | 6 }
  const addresses = await lookupPublic(host)
  const usable = addresses.find((item) => allowPrivate || !isPrivateIp(item.address))
  return usable ?? null
}

/** 测试隔离用。 */
export function resetDnsCache(): void {
  dnsCache.clear()
}
