// @version 4.22.5

/** ToolPort 包装：原生优先、0 命中/异常回落 Python，VT_WIKI_NATIVE=0 整体回退。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { HttpClient, HttpResponse } from '../../packages/calib-wiki/src/http/client'
import { WikiToolPort, nativeEnabled, type ToolPort } from '../../packages/calib-wiki/src/port'

function response(text: string, status = 200): HttpResponse {
  return { status, text, finalUrl: '', bytes: Buffer.byteLength(text), headers: {} }
}

function fakeHttp(handlers: {
  getJson?: (url: string) => unknown
  request?: (url: string) => HttpResponse
  postForm?: () => HttpResponse
}): HttpClient {
  return {
    getJson: async (url: string) => (handlers.getJson ? handlers.getJson(url) : {}),
    request: async (url: string) => {
      if (handlers.request) return handlers.request(url)
      throw new Error('network down')
    },
    postForm: async () => (handlers.postForm ? handlers.postForm() : response('{}', 500))
  } as unknown as HttpClient
}

function innerPort(result: unknown): { port: ToolPort; calls: Array<{ name: string; args: Record<string, unknown> }> } {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  return {
    calls,
    port: {
      start: async () => undefined,
      close: async () => undefined,
      callTool: async <T>(name: string, args: Record<string, unknown>) => {
        calls.push({ name, args })
        return result as T
      }
    }
  }
}

test('native search 命中时不调用 Python，payload 与 MCP 同形', async () => {
  const { port: inner, calls } = innerPort({ query: 'x', results: [], configured: true })
  const http = fakeHttp({
    getJson: () => ({ query: { search: [{ title: '阿米娅', snippet: '罗德岛领袖' }] } })
  })
  const port = new WikiToolPort(inner, { http })
  const payload = await port.callTool<{ source: string; results: Array<{ title: string; tier: string; exact: boolean }> }>(
    'web_search',
    { query: '明日方舟 阿米娅' }
  )
  assert.equal(payload.source, 'native-wiki')
  assert.equal(payload.results.length, 1)
  assert.equal(payload.results[0].title, '阿米娅')
  assert.equal(payload.results[0].tier, 'wiki')
  assert.equal(payload.results[0].exact, true)
  assert.equal(calls.length, 0)
})

test('native search 0 命中回落 Python', async () => {
  const { port: inner, calls } = innerPort({ query: 'x', results: [], configured: true, source: 'calib_web_agent' })
  const http = fakeHttp({
    getJson: () => ({ query: { search: [] } }),
    request: () => response('<html>nothing</html>')
  })
  const port = new WikiToolPort(inner, { http })
  const payload = await port.callTool<{ source: string }>('web_search', { query: '不存在的专名' })
  assert.equal(payload.source, 'calib_web_agent')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'web_search')
})

test('native fetch 成功时返回 {url,status,bytes,text}', async () => {
  const { port: inner, calls } = innerPort({ url: 'x', status: 0, bytes: 0, text: 'python' })
  const http = fakeHttp({
    getJson: () => ({}),
    request: () =>
      response('<html><head><title>阿米娅 - PRTS</title></head><body><p>阿米娅是罗德岛领袖</p></body></html>')
  })
  const port = new WikiToolPort(inner, { http })
  const payload = await port.callTool<{ url: string; status: number; bytes: number; text: string }>('web_fetch', {
    url: 'https://prts.wiki/w/阿米娅'
  })
  assert.equal(payload.status, 200)
  assert.match(payload.text, /阿米娅是罗德岛领袖/)
  assert.equal(calls.length, 0)
})

test('native fetch 异常回落 Python', async () => {
  const { port: inner, calls } = innerPort({ url: 'x', status: 200, bytes: 2, text: 'ok' })
  const http = fakeHttp({ getJson: () => ({}) })
  const port = new WikiToolPort(inner, { http })
  const payload = await port.callTool<{ text: string }>('web_fetch', { url: 'https://prts.wiki/w/阿米娅' })
  assert.equal(payload.text, 'ok')
  assert.equal(calls.length, 1)
})

test('非证据工具一律透传 Python', async () => {
  const { port: inner, calls } = innerPort({ sessionId: 's1' })
  const port = new WikiToolPort(inner, { http: fakeHttp({}) })
  const payload = await port.callTool<{ sessionId: string }>('calib_session_open', { sourcePath: 'x' })
  assert.equal(payload.sessionId, 's1')
  assert.equal(calls[0].name, 'calib_session_open')
})

test('VT_WIKI_NATIVE=0 时整体回退 Python', async () => {
  const previous = process.env.VT_WIKI_NATIVE
  process.env.VT_WIKI_NATIVE = '0'
  try {
    assert.equal(nativeEnabled(), false)
    const { port: inner, calls } = innerPort({ source: 'calib_web_agent' })
    const port = new WikiToolPort(inner, { http: fakeHttp({ getJson: () => ({ query: { search: [{ title: 'x' }] } }) }) })
    const payload = await port.callTool<{ source: string }>('web_search', { query: 'x' })
    assert.equal(payload.source, 'calib_web_agent')
    assert.equal(calls.length, 1)
  } finally {
    if (previous === undefined) delete process.env.VT_WIKI_NATIVE
    else process.env.VT_WIKI_NATIVE = previous
  }
})

test('start/close 委托内层 port', async () => {
  const order: string[] = []
  const inner: ToolPort = {
    start: async () => {
      order.push('start')
    },
    close: async () => {
      order.push('close')
    },
    callTool: async <T>() => ({} as T)
  }
  const port = new WikiToolPort(inner, { http: fakeHttp({}) })
  await port.start()
  await port.close()
  assert.deepEqual(order, ['start', 'close'])
})
