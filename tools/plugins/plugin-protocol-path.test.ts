import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolvePluginProtocolPath } from '../../apps/desktop/src/main/plugins/protocol-path'

function setup(): { root: string; pluginDir: string; outside: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-protocol-'))
  const root = path.join(base, 'plugins')
  const pluginDir = path.join(root, 'demo')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(path.join(pluginDir, 'ui'), { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'ui', 'entry.js'), 'export default 1', 'utf8')
  fs.writeFileSync(path.join(pluginDir, 'secret.json'), '{}', 'utf8')
  fs.writeFileSync(path.join(pluginDir, 'ui', 'entry.js.map'), '{}', 'utf8')
  fs.writeFileSync(path.join(outside, 'leak.js'), 'export default 2', 'utf8')
  return { root, pluginDir, outside }
}

test('vt-plugin 路径：正常解析并忽略 query revision', () => {
  const { root } = setup()
  const resolved = resolvePluginProtocolPath(
    root,
    'vt-plugin://demo/ui/entry.js?v=abc123'
  )
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.contentType, 'text/javascript; charset=utf-8')
    assert.ok(resolved.filePath.endsWith(path.join('demo', 'ui', 'entry.js')))
  }
})

test('vt-plugin 路径：拒绝目录穿越与编码绕过', () => {
  const { root } = setup()
  const cases = [
    'vt-plugin://demo/ui/%2e%2e/secret.js',
    'vt-plugin://demo/%2e%2e/%2e%2e/outside/leak.js',
    'vt-plugin://demo/ui%2f..%2f..%2foutside%2fleak.js',
    'vt-plugin://demo/ui%5c..%5coutside%5cleak.js',
    'vt-plugin://demo/ui/entry.js%00.js'
  ]
  for (const url of cases) {
    const resolved = resolvePluginProtocolPath(root, url)
    assert.equal(resolved.ok, false, url)
    if (!resolved.ok) assert.ok([403, 404].includes(resolved.status), `${url} -> ${resolved.status}`)
  }
})

test('vt-plugin 路径：只放行 .js/.mjs，拒绝 json/map 与空路径', () => {
  const { root } = setup()
  for (const url of [
    'vt-plugin://demo/secret.json',
    'vt-plugin://demo/ui/entry.js.map',
    'vt-plugin://demo/ui/',
    'vt-plugin://demo/'
  ]) {
    const resolved = resolvePluginProtocolPath(root, url)
    assert.equal(resolved.ok, false, url)
  }
  const map = resolvePluginProtocolPath(root, 'vt-plugin://demo/ui/entry.js.map')
  assert.equal(map.ok, false)
  if (!map.ok) assert.equal(map.status, 403)
})

test('vt-plugin 路径：非法协议 / 非法插件 id / 缺失文件', () => {
  const { root } = setup()
  assert.equal(resolvePluginProtocolPath(root, 'https://demo/ui/entry.js').ok, false)
  const badId = resolvePluginProtocolPath(root, 'vt-plugin://../ui/entry.js')
  assert.equal(badId.ok, false)
  if (!badId.ok) assert.equal(badId.status, 403)

  const missing = resolvePluginProtocolPath(root, 'vt-plugin://demo/ui/missing.js')
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.status, 404)

  const other = resolvePluginProtocolPath(root, 'vt-plugin://other/ui/entry.js')
  assert.equal(other.ok, false)
  if (!other.ok) assert.equal(other.status, 404)

  const dir = resolvePluginProtocolPath(root, 'vt-plugin://demo/ui')
  assert.equal(dir.ok, false)
})

test('vt-plugin 路径：拒绝符号链接 / junction 逃逸出插件目录', () => {
  const { root, pluginDir, outside } = setup()
  const link = path.join(pluginDir, 'linked')
  let created = false
  try {
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    created = true
  } catch {
    created = false
  }
  if (!created) return
  const resolved = resolvePluginProtocolPath(root, 'vt-plugin://demo/linked/leak.js')
  assert.equal(resolved.ok, false)
  if (!resolved.ok) assert.equal(resolved.status, 403)
})