import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildNavigation,
  computePanelClaims,
  createFeatureRegistry,
  findPageDefinition,
  listPanels,
  listRegisteredPages,
  resolvePageId
} from '../../apps/desktop/src/renderer/src/app/feature-registry-core'
import type {
  FeatureManifest,
  FeaturePageDefinition
} from '../../apps/desktop/src/renderer/src/app/feature-types'

function manifest(id: string, overrides: Partial<FeatureManifest> = {}): FeatureManifest {
  return {
    id,
    title: `页面 ${id}`,
    version: '1.0.0',
    nav: { section: 'top', label: id },
    order: 50,
    icon: 'code',
    services: [],
    settings: [],
    ui: { entry: './page.tsx' },
    ...overrides
  }
}

function definition(
  id: string,
  overrides: {
    source?: 'feature' | 'plugin'
    revision?: string
    manifest?: Partial<FeatureManifest>
  } = {}
): FeaturePageDefinition {
  const source = overrides.source ?? 'feature'
  const builtManifest = manifest(id, overrides.manifest)
  return {
    source,
    revision: overrides.revision ?? (source === 'feature' ? 'builtin' : 'rev-1'),
    id,
    title: builtManifest.title,
    navLabel: typeof builtManifest.nav === 'object' && builtManifest.nav.label ? builtManifest.nav.label : builtManifest.title,
    icon: builtManifest.icon,
    order: builtManifest.order,
    section: typeof builtManifest.nav === 'object' && builtManifest.nav.section ? builtManifest.nav.section : 'top',
    showInNav: typeof builtManifest.nav === 'boolean' ? builtManifest.nav : builtManifest.nav.show !== false,
    defaultPage: builtManifest.default === true,
    manifest: builtManifest,
    loadPage: async () => (() => null) as never
  }
}

function pluginManifest(id: string, overrides: Partial<FeatureManifest> = {}): FeatureManifest {
  return manifest(id, {
    ui: { entry: './ui/entry.js' },
    nav: { section: 'bottom', label: id },
    order: 90,
    ...overrides
  })
}

function pluginUrl(id: string, revision = 'rev-1'): string {
  return `vt-plugin://${id}/ui/entry.js?v=${revision}`
}

function builtinRegistry(): ReturnType<typeof createFeatureRegistry> {
  return createFeatureRegistry([
    definition('home', { manifest: { order: 1, default: true } }),
    definition('download', { manifest: { order: 10 } }),
    definition('builtin-panel', {
      manifest: {
        order: 20,
        nav: false,
        panel: { host: 'download', slot: 'merge', order: 20, label: '内置板块' }
      }
    })
  ])
}

test('注册表核心：subscribe / upsert / remove，同 revision 幂等且快照引用稳定', () => {
  const registry = builtinRegistry()
  const initial = registry.getPageDefinitions()
  assert.deepEqual(initial.map((item) => item.id), ['home', 'download', 'builtin-panel'])

  let notified = 0
  const unsubscribe = registry.subscribe(() => {
    notified += 1
  })

  registry.upsertPlugin(pluginManifest('plugin-a'), pluginUrl('plugin-a'), 'rev-1')
  assert.equal(notified, 1)
  const afterAdd = registry.getPageDefinitions()
  assert.notEqual(afterAdd, initial)
  const added = findPageDefinition('plugin-a', afterAdd)
  assert.ok(added)
  assert.equal(added?.source, 'plugin')
  assert.equal(added?.revision, 'rev-1')
  assert.equal(added?.showInNav, true)
  assert.deepEqual(registry.listPluginIds(), ['plugin-a'])

  // 同 revision + 同 URL：no-op，不通知、不换快照
  registry.upsertPlugin(pluginManifest('plugin-a'), pluginUrl('plugin-a'), 'rev-1')
  assert.equal(notified, 1)
  assert.equal(registry.getPageDefinitions(), afterAdd)

  // 新 revision：替换定义并通知
  registry.upsertPlugin(pluginManifest('plugin-a', { title: '新标题' }), pluginUrl('plugin-a', 'rev-2'), 'rev-2')
  assert.equal(notified, 2)
  const updated = findPageDefinition('plugin-a', registry.getPageDefinitions())
  assert.equal(updated?.revision, 'rev-2')
  assert.equal(updated?.title, '新标题')

  // remove：移除并通知；重复 remove 不再通知
  registry.removePlugin('plugin-a')
  assert.equal(notified, 3)
  assert.equal(findPageDefinition('plugin-a', registry.getPageDefinitions()), undefined)
  assert.deepEqual(registry.listPluginIds(), [])
  registry.removePlugin('plugin-a')
  assert.equal(notified, 3)

  unsubscribe()
  registry.upsertPlugin(pluginManifest('plugin-b'), pluginUrl('plugin-b'), 'rev-1')
  assert.equal(notified, 3)
})

test('注册表核心：内置 id 冲突、非法 URL、非法 revision 被忽略', () => {
  const registry = builtinRegistry()
  const before = registry.getPageDefinitions()
  let notified = 0
  registry.subscribe(() => {
    notified += 1
  })

  registry.upsertPlugin(pluginManifest('home'), pluginUrl('home'), 'rev-1')
  registry.upsertPlugin(pluginManifest('plugin-a'), 'https://evil.test/ui/entry.js', 'rev-1')
  registry.upsertPlugin(pluginManifest('plugin-a'), 'vt-plugin://other/ui/entry.js', 'rev-1')
  registry.upsertPlugin(pluginManifest('plugin-a'), 'vt-plugin://plugin-a/other/entry.js', 'rev-1')
  registry.upsertPlugin(pluginManifest('plugin-a'), pluginUrl('plugin-a'), '')
  registry.removePlugin('home')

  assert.equal(notified, 0)
  assert.equal(registry.getPageDefinitions(), before)
})

test('panel claims：内置优先于插件，插件冲突与宿主缺失动态重算', () => {
  const registry = builtinRegistry()
  // order 更小的插件 panel 也不能抢走内置已占用的 download:merge 槽位
  registry.upsertPlugin(
    pluginManifest('plugin-early', {
      nav: false,
      order: 1,
      panel: { host: 'download', slot: 'merge', order: 1, label: '抢槽插件' }
    }),
    pluginUrl('plugin-early'),
    'rev-1'
  )
  registry.upsertPlugin(
    pluginManifest('plugin-extra', {
      nav: false,
      panel: { host: 'download', slot: 'extra', order: 5, label: '附加板块' }
    }),
    pluginUrl('plugin-extra'),
    'rev-1'
  )
  registry.upsertPlugin(
    pluginManifest('plugin-extra-late', {
      nav: false,
      panel: { host: 'download', slot: 'extra', order: 6, label: '后注册冲突' }
    }),
    pluginUrl('plugin-extra-late'),
    'rev-1'
  )
  registry.upsertPlugin(
    pluginManifest('plugin-orphan-panel', {
      nav: false,
      panel: { host: 'plugin-host', slot: 'main', order: 1, label: '宿主后到' }
    }),
    pluginUrl('plugin-orphan-panel'),
    'rev-1'
  )

  const defs = registry.getPageDefinitions()
  const claims = computePanelClaims(defs)
  assert.equal(claims.panelSlots.get('download:merge'), 'builtin-panel')
  assert.equal(claims.panelSlots.get('download:extra'), 'plugin-extra')
  assert.equal(claims.panelByFeature.has('plugin-early'), false)
  assert.equal(claims.panelByFeature.has('plugin-extra-late'), false)
  assert.equal(claims.panelByFeature.has('plugin-orphan-panel'), false)

  const downloadPanels = listPanels('download', defs)
  assert.deepEqual(downloadPanels.map((item) => item.featureId), ['plugin-extra', 'builtin-panel'])
  assert.deepEqual(listPanels('plugin-host', defs), [])

  // 宿主插件上线后，之前被跳过的 panel 自动重算出现
  registry.upsertPlugin(pluginManifest('plugin-host'), pluginUrl('plugin-host'), 'rev-1')
  assert.deepEqual(
    listPanels('plugin-host', registry.getPageDefinitions()).map((item) => item.featureId),
    ['plugin-orphan-panel']
  )

  // 占用者移除后，后注册的冲突插件自动接管槽位
  registry.removePlugin('plugin-extra')
  const afterRemove = registry.getPageDefinitions()
  assert.equal(computePanelClaims(afterRemove).panelSlots.get('download:extra'), 'plugin-extra-late')
  assert.deepEqual(listPanels('download', afterRemove).map((item) => item.featureId), [
    'plugin-extra-late',
    'builtin-panel'
  ])
})

test('导航 / 元数据 / 回退：插件的隐藏与 panel 不进导航，拔出后页面回默认页', () => {
  const registry = builtinRegistry()
  registry.upsertPlugin(pluginManifest('plugin-page'), pluginUrl('plugin-page'), 'rev-1')
  registry.upsertPlugin(
    pluginManifest('plugin-panel', {
      nav: false,
      panel: { host: 'download', slot: 'side', order: 1, label: '侧栏板块' }
    }),
    pluginUrl('plugin-panel'),
    'rev-1'
  )

  const defs = registry.getPageDefinitions()
  assert.deepEqual(buildNavigation(defs).top.map((item) => item.id), ['home', 'download'])
  assert.deepEqual(buildNavigation(defs).bottom.map((item) => item.id), ['plugin-page'])

  const pages = listRegisteredPages(defs)
  const pluginPage = pages.find((item) => item.id === 'plugin-page')
  assert.equal(pluginPage?.source, 'plugin')
  const pluginPanel = pages.find((item) => item.id === 'plugin-panel')
  assert.equal(pluginPanel?.panel?.host, 'download')
  assert.equal(pluginPanel?.showInNav, false)

  assert.equal(resolvePageId('plugin-page', defs), 'plugin-page')
  registry.removePlugin('plugin-page')
  const afterRemove = registry.getPageDefinitions()
  assert.equal(resolvePageId('plugin-page', afterRemove), 'home')
  assert.equal(findPageDefinition('plugin-page', afterRemove), undefined)
})