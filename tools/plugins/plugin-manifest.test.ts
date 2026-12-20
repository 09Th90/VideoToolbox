import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseFeatureManifest,
  parsePluginManifest
} from '../../apps/desktop/src/shared/feature-manifest'

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'hello-plugin',
    title: '热插拔示例',
    version: '1.0.0',
    nav: { section: 'bottom', label: '示例插件' },
    order: 90,
    icon: 'code',
    services: [],
    settings: [],
    ui: { entry: './ui/entry.js' },
    ...overrides
  }
}

test('插件清单：接受 ./ui/entry.js 并保留常用字段', () => {
  const result = parsePluginManifest(baseManifest(), 'hello-plugin')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.manifest.id, 'hello-plugin')
  assert.equal(result.manifest.ui.entry, './ui/entry.js')
  assert.equal(result.manifest.version, '1.0.0')
})

test('插件清单：内置解析器仍拒绝 .js 入口，插件解析器拒绝 .tsx', () => {
  const builtin = parseFeatureManifest(baseManifest(), 'hello-plugin')
  assert.equal(builtin.ok, false)
  const plugin = parsePluginManifest(baseManifest({ ui: { entry: './page.tsx' } }), 'hello-plugin')
  assert.equal(plugin.ok, false)
  if (!plugin.ok) assert.match(plugin.errors.join('；'), /ui\.entry/)
})

test('插件清单：拒绝路径穿越、反斜杠、非 ./ui/ 入口与缺失 ui', () => {
  for (const entry of [
    './ui/../entry.js',
    './ui\\entry.js',
    './other/entry.js',
    '/abs/ui/entry.js',
    './ui/entry.tsx',
    './ui/entry.js/'
  ]) {
    const result = parsePluginManifest(baseManifest({ ui: { entry } }), 'hello-plugin')
    assert.equal(result.ok, false, `应拒绝 ${entry}`)
  }
  const missingUi = parsePluginManifest(baseManifest({ ui: undefined }), 'hello-plugin')
  assert.equal(missingUi.ok, false)
})

test('插件清单：id 必须与目录名一致且符合规则', () => {
  assert.equal(parsePluginManifest(baseManifest({ id: 'Hello' }), 'Hello').ok, false)
  assert.equal(parsePluginManifest(baseManifest(), 'other-plugin').ok, false)
})

test('插件清单：services / settings 必填且规则与内置一致', () => {
  assert.equal(parsePluginManifest(baseManifest({ services: undefined }), 'hello-plugin').ok, false)
  assert.equal(parsePluginManifest(baseManifest({ settings: undefined }), 'hello-plugin').ok, false)
  assert.equal(parsePluginManifest(baseManifest({ services: ['bad'] }), 'hello-plugin').ok, false)
  assert.equal(parsePluginManifest(baseManifest({ settings: ['no-dot'] }), 'hello-plugin').ok, false)
})

test('插件清单：panel 声明要求 nav 隐藏且不得 default', () => {
  const visiblePanel = parsePluginManifest(
    baseManifest({
      nav: true,
      panel: { host: 'home', slot: 'extra', order: 1, label: '插件板块' }
    }),
    'hello-plugin'
  )
  assert.equal(visiblePanel.ok, false)

  const hiddenPanel = parsePluginManifest(
    baseManifest({
      nav: false,
      panel: { host: 'home', slot: 'extra', order: 1, label: '插件板块' }
    }),
    'hello-plugin'
  )
  assert.equal(hiddenPanel.ok, true)
  if (hiddenPanel.ok) {
    assert.equal(hiddenPanel.manifest.panel?.host, 'home')
    assert.equal(hiddenPanel.manifest.nav, false)
  }
})