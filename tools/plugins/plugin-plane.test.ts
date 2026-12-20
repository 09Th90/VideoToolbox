import assert from 'node:assert/strict'
import test from 'node:test'
import {
  handlePluginCommand
} from '../../apps/desktop/src/main/ipc/plugin-command'
import { PluginManagerError } from '../../apps/desktop/src/main/services/plugin-manager'
import {
  parsePluginCommand,
  type PluginDescriptor
} from '../../apps/desktop/src/shared/plugin-contract'
import type { FeatureManifest } from '../../apps/desktop/src/shared/feature-manifest'

function descriptor(id: string): PluginDescriptor {
  const manifest: FeatureManifest = {
    id,
    title: `插件 ${id}`,
    nav: { section: 'bottom', label: id },
    order: 90,
    icon: 'code',
    services: [],
    settings: [],
    ui: { entry: './ui/entry.js' }
  }
  return {
    id,
    version: '1.0.0',
    revision: 'rev-1',
    manifest,
    uiUrl: `vt-plugin://${id}/ui/entry.js?v=rev-1`,
    hasMain: true,
    ops: ['ping']
  }
}

test('parsePluginCommand：只接受 list / invoke 与合法 id/op', () => {
  assert.deepEqual(parsePluginCommand({ action: 'list' }), { action: 'list' })
  assert.deepEqual(parsePluginCommand({ action: 'invoke', pluginId: 'demo', op: 'ping' }), {
    action: 'invoke',
    pluginId: 'demo',
    op: 'ping'
  })
  assert.deepEqual(
    parsePluginCommand({ action: 'invoke', pluginId: 'demo', op: 'math.add', args: { a: 1 } }),
    { action: 'invoke', pluginId: 'demo', op: 'math.add', args: { a: 1 } }
  )

  for (const bad of [
    null,
    'list',
    { action: 'other' },
    { action: 'invoke', pluginId: 'Demo', op: 'ping' },
    { action: 'invoke', pluginId: '../demo', op: 'ping' },
    { action: 'invoke', pluginId: 'demo', op: '' },
    { action: 'invoke', pluginId: 'demo', op: '../ping' },
    { action: 'invoke', pluginId: 'demo', op: 'bad op' }
  ]) {
    assert.equal(parsePluginCommand(bad), null, JSON.stringify(bad))
  }
})

test('handlePluginCommand：list 返回插件清单，非法命令返回错误信封', async () => {
  const plugins = [descriptor('demo')]
  const manager = {
    list: () => plugins,
    invoke: async () => null
  }

  const listResult = await handlePluginCommand(manager, { action: 'list' })
  assert.equal(listResult.ok, true)
  if (listResult.ok && 'plugins' in listResult) {
    assert.equal(listResult.plugins.length, 1)
    assert.equal(listResult.plugins[0].uiUrl, 'vt-plugin://demo/ui/entry.js?v=rev-1')
  } else {
    assert.fail('list 结果形态错误')
  }

  const invalid = await handlePluginCommand(manager, { action: 'invoke', pluginId: '../x', op: 'ping' })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'invalid-request')
})

test('handlePluginCommand：invoke 返回结构化结果，并归类 manager 错误', async () => {
  const manager = {
    list: () => [],
    invoke: async (pluginId: string, op: string, args: unknown) => {
      if (pluginId !== 'demo') throw new PluginManagerError('plugin-not-found', '插件未加载')
      if (op === 'ping') return { pong: pluginId, args }
      if (op === 'throw') throw new PluginManagerError('handler-error', 'handler 抛错', 'boom')
      if (op === 'unknown') throw new PluginManagerError('unknown-op', '没有该操作')
      if (op === 'clone') return { fn: () => 1 }
      throw new Error('unexpected')
    }
  }

  const ok = await handlePluginCommand(manager, {
    action: 'invoke',
    pluginId: 'demo',
    op: 'ping',
    args: { n: 2 }
  })
  assert.deepEqual(ok, { ok: true, result: { pong: 'demo', args: { n: 2 } }, error: null })

  const missing = await handlePluginCommand(manager, {
    action: 'invoke',
    pluginId: 'missing',
    op: 'ping'
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'plugin-not-found')

  const thrown = await handlePluginCommand(manager, {
    action: 'invoke',
    pluginId: 'demo',
    op: 'throw'
  })
  assert.equal(thrown.ok, false)
  if (!thrown.ok) {
    assert.equal(thrown.error.code, 'handler-error')
    assert.equal(thrown.error.detail, 'boom')
  }

  const unknown = await handlePluginCommand(manager, {
    action: 'invoke',
    pluginId: 'demo',
    op: 'unknown'
  })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.error.code, 'unknown-op')

  const clone = await handlePluginCommand(manager, {
    action: 'invoke',
    pluginId: 'demo',
    op: 'clone'
  })
  assert.equal(clone.ok, false)
  if (!clone.ok) assert.equal(clone.error.code, 'invalid-result')

  const unexpected = await handlePluginCommand(manager, {
    action: 'invoke',
    pluginId: 'demo',
    op: 'other'
  })
  assert.equal(unexpected.ok, false)
  if (!unexpected.ok) {
    assert.equal(unexpected.error.code, 'handler-error')
    assert.equal(unexpected.error.detail, 'unexpected')
  }
})