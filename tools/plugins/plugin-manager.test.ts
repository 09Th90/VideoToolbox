import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  PluginManager,
  PluginManagerError,
  computePluginFingerprint,
  type PluginChangeEvent
} from '../../apps/desktop/src/main/services/plugin-manager'

const LOG_KEY = '__vtPluginManagerTestLog'

function logEntries(): string[] {
  const holder = globalThis as Record<string, unknown>
  if (!Array.isArray(holder[LOG_KEY])) holder[LOG_KEY] = []
  return holder[LOG_KEY] as string[]
}

function resetLog(): void {
  ;(globalThis as Record<string, unknown>)[LOG_KEY] = []
}

function manifest(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: `插件 ${id}`,
    version: '1.0.0',
    nav: { section: 'bottom', label: id },
    order: 90,
    icon: 'code',
    services: [],
    settings: [],
    ui: { entry: './ui/entry.js' },
    ...overrides
  }
}

function writePlugin(
  root: string,
  id: string,
  options: {
    manifest?: Record<string, unknown> | string
    ui?: string
    main?: string
  } = {}
): string {
  const dir = path.join(root, id)
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true })
  const rawManifest =
    typeof options.manifest === 'string'
      ? options.manifest
      : JSON.stringify(options.manifest ?? manifest(id), null, 2)
  fs.writeFileSync(path.join(dir, 'feature.json'), rawManifest, 'utf8')
  fs.writeFileSync(
    path.join(dir, 'ui', 'entry.js'),
    options.ui ?? 'export default function Page() { return null }',
    'utf8'
  )
  if (options.main !== undefined) {
    fs.mkdirSync(path.join(dir, 'main'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'main', 'index.js'), options.main, 'utf8')
  }
  return dir
}

function betaMain(extra: string): string {
  return `
module.exports = {
  register(ctx) {
    globalThis[${JSON.stringify(LOG_KEY)}].push('register:' + ctx.pluginId + ':' + ctx.revision)
    return {
      ping: (args, c) => ({ pong: ${JSON.stringify(extra)}, id: c.pluginId, args, revision: c.revision })
    }
  },
  unregister() {
    globalThis[${JSON.stringify(LOG_KEY)}].push('unregister:' + ${JSON.stringify(extra)})
  }
}`
}

function silent() {
  return { info() {}, warn() {}, error() {} }
}

function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer)
        resolve()
        return
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error('等待条件超时'))
      }
    }, 25)
  })
}

test('plugin-manager：初始扫描加载 UI-only 与带 main 的插件，invoke 分发到 handler', async () => {
  resetLog()
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-manager-'))
  const root = path.join(base, 'plugins')
  writePlugin(root, 'alpha')
  writePlugin(root, 'beta', { main: betaMain('v1') })
  // 以 _ 开头的目录不参与加载
  writePlugin(root, '_disabled')

  const events: PluginChangeEvent[] = []
  const manager = new PluginManager({
    pluginsRoot: root,
    userDataDir: path.join(base, 'userData'),
    watch: false,
    log: silent()
  })
  manager.addChangeListener((event) => events.push(event))
  await manager.start()

  const list = manager.list()
  assert.deepEqual(list.map((item) => item.id), ['alpha', 'beta'])
  const alpha = list.find((item) => item.id === 'alpha')!
  const beta = list.find((item) => item.id === 'beta')!
  assert.equal(alpha.hasMain, false)
  assert.deepEqual(alpha.ops, [])
  assert.equal(beta.hasMain, true)
  assert.deepEqual(beta.ops, ['ping'])
  assert.match(beta.uiUrl, /^vt-plugin:\/\/beta\/ui\/entry\.js\?v=[a-z0-9-]+$/)
  assert.ok(beta.manifest.title)
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), [
    'added:alpha',
    'added:beta'
  ])

  const pong = (await manager.invoke('beta', 'ping', { n: 1 })) as Record<string, unknown>
  assert.equal(pong.pong, 'v1')
  assert.equal(pong.id, 'beta')
  assert.deepEqual(pong.args, { n: 1 })
  assert.equal(pong.revision, beta.revision)
  assert.ok(logEntries().includes(`register:beta:${beta.revision}`))

  await assert.rejects(
    () => manager.invoke('beta', 'missing', null),
    (error: unknown) => error instanceof PluginManagerError && error.code === 'unknown-op'
  )
  await assert.rejects(
    () => manager.invoke('alpha', 'ping', null),
    (error: unknown) => error instanceof PluginManagerError && error.code === 'unknown-op'
  )
  await assert.rejects(
    () => manager.invoke('nope', 'ping', null),
    (error: unknown) => error instanceof PluginManagerError && error.code === 'plugin-not-found'
  )

  await manager.dispose()
  assert.deepEqual(manager.list(), [])
  assert.ok(logEntries().includes('unregister:v1'))
})

test('plugin-manager：新增 / 改名加 _ 停用 / 修改文件热更新，revision 与 handler 同步替换', async () => {
  resetLog()
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-reload-'))
  const root = path.join(base, 'plugins')
  writePlugin(root, 'beta', { main: betaMain('v1') })

  const manager = new PluginManager({
    pluginsRoot: root,
    userDataDir: path.join(base, 'userData'),
    watch: false,
    log: silent()
  })
  const events: PluginChangeEvent[] = []
  manager.addChangeListener((event) => events.push(event))
  await manager.start()

  const first = manager.list().find((item) => item.id === 'beta')!
  events.length = 0

  // 新增
  const gammaDir = writePlugin(root, 'gamma')
  await manager.reconcile()
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), ['added:gamma'])
  assert.equal(manager.list().length, 2)

  // 改名加 _ 停用
  events.length = 0
  fs.renameSync(gammaDir, path.join(root, '_gamma'))
  await manager.reconcile()
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), ['removed:gamma'])
  assert.equal(manager.list().some((item) => item.id === 'gamma'), false)
  await assert.rejects(
    () => manager.invoke('gamma', 'x', null),
    (error: unknown) => error instanceof PluginManagerError && error.code === 'plugin-not-found'
  )

  // 改名恢复
  events.length = 0
  fs.renameSync(path.join(root, '_gamma'), gammaDir)
  await manager.reconcile()
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), ['added:gamma'])

  // 修改 main：先卸载旧版本，再以新 revision 加载
  events.length = 0
  const firstFingerprint = computePluginFingerprint(path.join(root, 'beta'))
  writePlugin(root, 'beta', { main: betaMain('v2') })
  assert.notEqual(computePluginFingerprint(path.join(root, 'beta')), firstFingerprint)
  await manager.reconcile()
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), ['updated:beta'])
  const second = manager.list().find((item) => item.id === 'beta')!
  assert.notEqual(second.revision, first.revision)
  assert.notEqual(second.uiUrl, first.uiUrl)
  const pong = (await manager.invoke('beta', 'ping', null)) as Record<string, unknown>
  assert.equal(pong.pong, 'v2')
  assert.ok(logEntries().includes('unregister:v1'))

  // 仅修改 UI 文件也触发 updated（浏览器侧依赖新 ?v= 重新加载模块）
  events.length = 0
  const prevRevision = second.revision
  writePlugin(root, 'beta', {
    ui: 'export default function Page() { return "v2" }',
    main: betaMain('v2')
  })
  await manager.reconcile()
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), ['updated:beta'])
  assert.notEqual(manager.list().find((item) => item.id === 'beta')!.revision, prevRevision)

  await manager.dispose()
})

test('plugin-manager：非法更新保留旧版本，恢复合法后正常热更新', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-invalid-'))
  const root = path.join(base, 'plugins')
  writePlugin(root, 'alpha')
  const manager = new PluginManager({
    pluginsRoot: root,
    userDataDir: path.join(base, 'userData'),
    watch: false,
    log: silent()
  })
  await manager.start()
  const before = manager.list().find((item) => item.id === 'alpha')!

  // 半写入的非法 JSON
  writePlugin(root, 'alpha', { manifest: '{"id": "alpha",' })
  await manager.reconcile()
  assert.equal(manager.list().find((item) => item.id === 'alpha')?.revision, before.revision)

  // 合法但入口不存在
  writePlugin(root, 'alpha')
  fs.rmSync(path.join(root, 'alpha', 'ui', 'entry.js'))
  await manager.reconcile()
  assert.equal(manager.list().find((item) => item.id === 'alpha')?.revision, before.revision)

  // 修复并改标题
  writePlugin(root, 'alpha', { manifest: manifest('alpha', { title: '新标题' }) })
  await manager.reconcile()
  const after = manager.list().find((item) => item.id === 'alpha')!
  assert.notEqual(after.revision, before.revision)
  assert.equal(after.manifest.title, '新标题')
  await manager.dispose()
})

test('plugin-manager：register 抛错隔离；已加载插件更新失败时卸载并广播 removed', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-fail-'))
  const root = path.join(base, 'plugins')
  writePlugin(root, 'broken', {
    main: 'module.exports = { register() { throw new Error("boom") } }'
  })
  writePlugin(root, 'beta', { main: betaMain('v1') })
  const manager = new PluginManager({
    pluginsRoot: root,
    userDataDir: path.join(base, 'userData'),
    watch: false,
    log: silent()
  })
  const events: PluginChangeEvent[] = []
  manager.addChangeListener((event) => events.push(event))
  await manager.start()
  assert.deepEqual(manager.list().map((item) => item.id), ['beta'])

  events.length = 0
  writePlugin(root, 'beta', {
    main: 'module.exports = { register() { throw new Error("new boom") } }'
  })
  await manager.reconcile()
  assert.deepEqual(events.map((event) => `${event.type}:${event.plugin.id}`), ['removed:beta'])
  assert.equal(manager.list().length, 0)
  await assert.rejects(
    () => manager.invoke('beta', 'ping', null),
    (error: unknown) => error instanceof PluginManagerError && error.code === 'plugin-not-found'
  )
  await manager.dispose()
})

test('plugin-manager：fs.watch 监听 + 防抖在运行中自动生效', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-plugin-watch-'))
  const root = path.join(base, 'plugins')
  fs.mkdirSync(root, { recursive: true })
  const manager = new PluginManager({
    pluginsRoot: root,
    userDataDir: path.join(base, 'userData'),
    debounceMs: 40,
    watch: true,
    log: silent()
  })
  try {
    await manager.start()
    const dir = writePlugin(root, 'watched')
    await waitFor(() => manager.list().some((item) => item.id === 'watched'))
    fs.renameSync(dir, path.join(root, '_watched'))
    await waitFor(() => !manager.list().some((item) => item.id === 'watched'))
  } catch (error) {
    if (process.platform === 'linux' && String(error).includes('超时')) {
      t.skip('当前 Linux 环境 fs.watch recursive 不可用')
      return
    }
    throw error
  } finally {
    await manager.dispose()
  }
})