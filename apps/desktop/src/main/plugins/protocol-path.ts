/**
 * vt-plugin:// 请求路径解析（纯 Node，不 import Electron，便于单测）。
 *
 * URL 形态：vt-plugin://<插件id>/<相对路径>?v=<revision>
 * 安全约束：
 * - 只接受 vt-plugin: 协议与合法插件 id；
 * - 逐段解码后拒绝 . / .. / 反斜杠 / NUL / 编码斜杠；
 * - resolve + realpath 双重校验，目标真实路径必须位于 <pluginsRoot>/<id> 内；
 * - 仅放行 .js / .mjs 模块文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { PLUGIN_ID_PATTERN } from '../../shared/plugin-contract'

export const PLUGIN_SCHEME = 'vt-plugin'
export const PLUGIN_PROTOCOL_ALLOWED_EXTENSIONS = new Set(['.js', '.mjs'])

export type PluginProtocolPathResult =
  | { ok: true; filePath: string; contentType: string }
  | { ok: false; status: 400 | 403 | 404; reason: string }

function comparablePath(filePath: string): string {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInside(parent: string, child: string): boolean {
  const parentCmp = comparablePath(parent)
  const childCmp = comparablePath(child)
  if (childCmp === parentCmp) return true
  return childCmp.startsWith(parentCmp + path.sep)
}

export function resolvePluginProtocolPath(
  pluginsRoot: string,
  requestUrl: string
): PluginProtocolPathResult {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return { ok: false, status: 400, reason: '非法 URL' }
  }
  if (url.protocol !== `${PLUGIN_SCHEME}:`) {
    return { ok: false, status: 400, reason: '协议不匹配' }
  }

  const pluginId = url.hostname
  if (!PLUGIN_ID_PATTERN.test(pluginId)) {
    return { ok: false, status: 403, reason: '非法插件 id' }
  }

  const rawSegments = url.pathname.split('/').slice(1)
  if (rawSegments.length === 0 || rawSegments.some((segment) => segment.length === 0)) {
    return { ok: false, status: 400, reason: '缺少模块路径' }
  }

  const segments: string[] = []
  for (const raw of rawSegments) {
    let decoded: string
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      return { ok: false, status: 400, reason: '路径编码非法' }
    }
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return { ok: false, status: 403, reason: '路径穿越被拒绝' }
    }
    segments.push(decoded)
  }

  const rootResolved = path.resolve(pluginsRoot)
  const pluginRoot = path.resolve(rootResolved, pluginId)
  const target = path.resolve(pluginRoot, ...segments)
  if (!isInside(rootResolved, pluginRoot) || !isInside(pluginRoot, target)) {
    return { ok: false, status: 403, reason: '路径越界' }
  }

  const ext = path.extname(target).toLowerCase()
  if (!PLUGIN_PROTOCOL_ALLOWED_EXTENSIONS.has(ext)) {
    return { ok: false, status: 403, reason: '只允许读取 .js / .mjs 模块' }
  }

  let realRoot: string
  let realPluginRoot: string
  let realTarget: string
  try {
    realRoot = fs.realpathSync(rootResolved)
    realPluginRoot = fs.realpathSync(pluginRoot)
    if (!isInside(realRoot, realPluginRoot)) {
      return { ok: false, status: 403, reason: '插件目录越界' }
    }
    const stat = fs.statSync(target)
    if (!stat.isFile()) return { ok: false, status: 404, reason: '目标不是文件' }
    realTarget = fs.realpathSync(target)
  } catch {
    return { ok: false, status: 404, reason: '文件不存在' }
  }

  if (!isInside(realRoot, realTarget) || !isInside(realPluginRoot, realTarget)) {
    return { ok: false, status: 403, reason: '真实路径越界' }
  }

  return {
    ok: true,
    filePath: realTarget,
    contentType: 'text/javascript; charset=utf-8'
  }
}