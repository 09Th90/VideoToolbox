/**
 * Electron 自定义协议绑定：vt-plugin:// 只读插件目录。
 *
 * - registerPluginScheme() 必须在 app ready 前调用一次；
 * - registerPluginProtocol() 在 app.whenReady() 内、createWindow() 之前调用；
 * - 响应加 no-store + CORS 头，配合渲染层 <script-src 'self' vt-plugin:>。
 */
import fs from 'node:fs'
import { protocol } from 'electron'
import {
  PLUGIN_SCHEME,
  resolvePluginProtocolPath
} from './protocol-path'

let schemeRegistered = false

export function registerPluginScheme(): void {
  if (schemeRegistered) return
  schemeRegistered = true
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PLUGIN_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

export function registerPluginProtocol(options: { pluginsRoot: string }): void {
  const pluginsRoot = options.pluginsRoot
  try {
    protocol.unhandle(PLUGIN_SCHEME)
  } catch {
    /* 首次注册时尚未 handle：忽略 */
  }
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { 'Cache-Control': 'no-store' }
      })
    }
    const resolved = resolvePluginProtocolPath(pluginsRoot, request.url)
    if (!resolved.ok) {
      const text = resolved.status === 404 ? 'Not Found' : 'Forbidden'
      return new Response(resolved.status === 400 ? 'Bad Request' : text, {
        status: resolved.status,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      })
    }
    try {
      const body = await fs.promises.readFile(resolved.filePath)
      return new Response(request.method === 'HEAD' ? null : body, {
        status: 200,
        headers: {
          'Content-Type': resolved.contentType,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin'
        }
      })
    } catch {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Cache-Control': 'no-store' }
      })
    }
  })
}

export function unregisterPluginProtocol(): void {
  try {
    protocol.unhandle(PLUGIN_SCHEME)
  } catch {
    /* 未注册：忽略 */
  }
}