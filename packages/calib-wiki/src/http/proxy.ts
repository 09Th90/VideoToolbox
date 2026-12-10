// @version 4.22.5

/** 代理解析：显式配置 > 环境变量 > Windows IE 注册表 > 直连（PAC 不支持，明确降级）。 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

export interface ProxyInfo {
  /** 归一后的代理地址（http://host:port）；null = 直连。 */
  url: string | null
  source: 'env' | 'registry' | 'off' | 'none'
  /** 不走代理的主机模式（注册表 ProxyOverride）。 */
  bypass: string[]
}

const CACHE_TTL_MS = 60_000
let cached: { at: number; info: ProxyInfo } | null = null

export function normalizeProxy(raw: string): string | null {
  let value = raw.trim()
  if (!value) return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:') {
    // 只支持 HTTP 代理（Clash/v2ray 的本地端口都是 http 代理）；HTTPS 代理显式降级。
    return null
  }
  return `${url.protocol}//${url.host}`
}

function envProxy(): string | null {
  const explicit = process.env.VT_WEB_PROXY
  if (explicit !== undefined) {
    const value = explicit.trim()
    if (!value || /^(none|direct|off|0|false)$/i.test(value)) return null
    if (/^(system|auto)$/i.test(value)) return registryProxy()
    return normalizeProxy(value)
  }
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const value = process.env[key]
    if (value && value.trim()) {
      const normalized = normalizeProxy(value)
      if (normalized) return normalized
    }
  }
  return null
}

function readRegistryValue(text: string, name: string): string {
  const line = text
    .split(/\r?\n/)
    .find((item) => item.trim().startsWith(name))
  if (!line) return ''
  const parts = line.trim().split(/\s{2,}/)
  return parts.length >= 3 ? parts.slice(2).join('  ').trim() : ''
}

function registryProxy(): string | null {
  if (process.platform !== 'win32') return null
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  let text = ''
  try {
    text = execFileSync('reg', ['query', key], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    return null
  }
  const enabled = readRegistryValue(text, 'ProxyEnable')
  if (!enabled || !/0x1\b/i.test(enabled)) return null
  const server = readRegistryValue(text, 'ProxyServer')
  if (!server) return null
  // 形式一：host:port；形式二：http=host:port;https=host:port
  if (server.includes('=')) {
    const map = new Map<string, string>()
    for (const part of server.split(';')) {
      const [k, v] = part.split('=', 2)
      if (k && v) map.set(k.trim().toLowerCase(), v.trim())
    }
    return normalizeProxy(map.get('https') || map.get('http') || '')
  }
  return normalizeProxy(server)
}

function registryBypass(): string[] {
  if (process.platform !== 'win32') return []
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  try {
    const text = execFileSync('reg', ['query', key], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const override = readRegistryValue(text, 'ProxyOverride')
    if (!override) return []
    return override
      .split(';')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  } catch {
    return []
  }
}

/** 解析系统代理（带 60s 缓存）。 */
export function resolveProxy(): ProxyInfo {
  const now = Date.now()
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.info
  const explicit = (process.env.VT_WEB_PROXY ?? '').trim()
  const fromEnv = envProxy()
  let info: ProxyInfo
  if (fromEnv) {
    info = { url: fromEnv, source: 'env', bypass: registryBypass() }
  } else if (explicit && /^(none|direct|off|0|false)$/i.test(explicit)) {
    info = { url: null, source: 'off', bypass: [] }
  } else {
    const fromRegistry = process.platform === 'win32' && !explicit ? registryProxy() : null
    info = fromRegistry
      ? { url: fromRegistry, source: 'registry', bypass: registryBypass() }
      : { url: null, source: 'none', bypass: [] }
  }
  cached = { at: now, info }
  return info
}

/** 测试/长跑时强制刷新代理快照。 */
export function resetProxyCache(): void {
  cached = null
}

function wildcardMatch(host: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(host)
}

/** 主机是否命中 ProxyOverride（`<local>` 表示无点主机）。 */
export function shouldBypassProxy(host: string, bypass: string[]): boolean {
  const h = host.toLowerCase()
  if (!h) return false
  for (const raw of bypass) {
    if (raw === '<local>') {
      if (!h.includes('.')) return true
      continue
    }
    if (raw.startsWith('*')) {
      if (wildcardMatch(h, raw)) return true
      continue
    }
    if (h === raw || h.endsWith(`.${raw}`)) return true
  }
  return false
}

/** 便于测试：当前平台是否有 reg.exe。 */
export const HAS_REGISTRY = process.platform === 'win32' && existsSync('C:\\Windows\\System32\\reg.exe')
