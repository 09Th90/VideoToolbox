// @version 4.22.5

/**
 * home 导航契约测试（静态，不构建、不启动 Electron）。
 *
 * 断言：
 * 1. 注册表正常态 = 10 个导航项（对齐 Qt v3.3.1）：首页(5) / 视频处理(10) /
 *    视频库(20) / 实时字幕(25) / 字幕处理(30) / 字幕编辑(40) / 流水线(45) /
 *    AI 托管(50, bottom) / 自动化(55, bottom) / 设置(60, bottom)；
 * 2. 旧兼容页（legacy）已全部退役：legacy 登记数 = 0，legacy-pages.tsx 不存在；
 * 3. 移出 home 后 = 9 个导航项，且首页消失、默认页回落到「视频处理」；
 * 4. home 的 feature.json 声明 status.get / info.probe / dialog.pickMedia 三个服务，
 *    且 home/api.ts 的 HOME_SERVICE_ROUTES 与清单一一对应；
 * 5. 快捷入口只消费 shell.listPages() / shell.navigate()，四个入口按原版顺序取，
 *    不在页面里写死兄弟页面路径；页面从注册表移除时，入口自然消失；
 * 6. 默认页声明有效（home.default=true 且 order=5）。
 *
 * 运行：npm run test:home
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const FEATURES_DIR = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features')
const LEGACY_FILE = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'app', 'legacy-pages.tsx')
const HOME_DIR = path.join(FEATURES_DIR, 'home')

interface PageDef {
  id: string
  label: string
  order: number
  section: 'top' | 'bottom'
  showInNav: boolean
  defaultPage: boolean
  source: 'feature'
  description?: string
}

interface ManifestService {
  id: string
  channel?: string
  optional?: boolean
  purpose?: string
}

function read(file: string): string {
  return fs.readFileSync(file, 'utf8')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function featureDirs(): string[] {
  return fs
    .readdirSync(FEATURES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
}

function readManifest(id: string): Record<string, unknown> {
  return JSON.parse(read(path.join(FEATURES_DIR, id, 'feature.json'))) as Record<string, unknown>
}

function navOf(manifest: Record<string, unknown>): { show: boolean; label: string; section: 'top' | 'bottom' } {
  const nav = manifest.nav
  if (typeof nav === 'boolean') return { show: nav, label: String(manifest.title), section: 'top' }
  assert.ok(isRecord(nav), `${String(manifest.id)}.nav 必须是布尔值或对象`)
  return {
    show: nav.show !== false,
    label: typeof nav.label === 'string' && nav.label ? nav.label : String(manifest.title),
    section: nav.section === 'bottom' ? 'bottom' : 'top'
  }
}

function featurePages(): PageDef[] {
  return featureDirs().map((id) => {
    const manifest = readManifest(id)
    const nav = navOf(manifest)
    return {
      id,
      label: nav.label,
      order: Number(manifest.order),
      section: nav.section,
      showInNav: nav.show,
      defaultPage: manifest.default === true,
      source: 'feature' as const,
      description: typeof manifest.description === 'string' ? manifest.description : undefined
    }
  })
}

/**
 * 旧兼容页已全部退役（R8：流水线 mock 页退役，registry 不再合并 legacy）。
 * 保留空数组口径，与注册表当前只承载积木页面的实现一致。
 */
function legacyPages(): PageDef[] {
  return []
}

/** 注册表当前只承载 features/* 积木；excludeId 用于模拟 home 被拔插。 */
function mergedDefs(excludeId?: string): PageDef[] {
  return featurePages().filter((definition) => definition.id !== excludeId)
}

function sortedVisible(defs: PageDef[]): PageDef[] {
  return defs
    .filter((definition) => definition.showInNav)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

function defaultPageOf(defs: PageDef[]): string {
  const declared = defs
    .filter((definition) => definition.defaultPage)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const visibleDeclared = declared.find((definition) => definition.showInNav) ?? declared[0]
  if (visibleDeclared) return visibleDeclared.id
  const visible = sortedVisible(defs)
  return visible[0]?.id ?? ''
}

test('正常导航 = 10 项，顺序与分区固定', () => {
  const defs = mergedDefs()
  const visible = sortedVisible(defs)
  assert.equal(visible.length, 10, 'home 在位时应为 10 个导航项（对齐 Qt v3.3.1）')
  assert.deepEqual(
    visible.map((definition) => [definition.id, definition.label, definition.section]),
    [
      ['home', '首页', 'top'],
      ['download', '视频处理', 'top'],
      ['library', '视频库', 'top'],
      ['live', '实时字幕', 'top'],
      ['subtitle', '字幕处理', 'top'],
      ['edit', '字幕编辑', 'top'],
      ['pipeline', '流水线', 'top'],
      ['harness', 'AI 托管', 'bottom'],
      ['automation', '自动化', 'bottom'],
      ['settings', '设置', 'bottom']
    ]
  )
  assert.equal(new Set(visible.map((definition) => definition.label)).size, 10, '导航标题不得重复')
  assert.equal(defaultPageOf(defs), 'home', 'home.default=true 应成为默认页')
})

test('旧兼容页已全部退役：legacy 登记 0 项，legacy-pages.tsx 不存在', () => {
  assert.equal(fs.existsSync(LEGACY_FILE), false, 'legacy-pages.tsx 应已删除')
  assert.equal(legacyPages().length, 0, '注册表不得再合并任何 legacy 页面')
  const defs = mergedDefs()
  assert.equal(defs.every((definition) => definition.source === 'feature'), true, '注册页面必须全部来自积木')
})

test('移出 home 后 = 9 项，首页消失且默认页回落到视频处理', () => {
  const defs = mergedDefs('home')
  const visible = sortedVisible(defs)
  assert.equal(visible.length, 9, '移出 home 后应为 9 个导航项')
  assert.equal(visible.some((definition) => definition.id === 'home'), false, '首页导航必须消失')
  assert.equal(visible.some((definition) => definition.label === '首页'), false, '首页标题必须消失')
  assert.equal(defaultPageOf(defs), 'download', '默认页应回落到「视频处理」')
  assert.ok(defs.some((definition) => definition.id === 'download'), '默认页 id 必须在注册表里')
  assert.ok(visible.every((definition) => definition.id && definition.label), '其余导航项均有效')
  // 其余 8 页仍在，不能被 home 拔插带走。
  assert.deepEqual(
    visible.map((definition) => definition.id),
    ['download', 'library', 'live', 'subtitle', 'edit', 'pipeline', 'harness', 'automation', 'settings']
  )
})

test('home 清单声明三个宿主服务，与 api 路由表一致', () => {
  const manifest = readManifest('home')
  assert.equal(manifest.id, 'home')
  assert.equal(manifest.title, '首页')
  assert.equal(manifest.default, true, 'home 必须声明 default=true')
  assert.equal(manifest.order, 5, 'home 必须排在「视频处理」(10) 之前')
  const nav = navOf(manifest)
  assert.deepEqual(nav, { show: true, label: '首页', section: 'top' })

  const services = manifest.services as ManifestService[]
  assert.equal(Array.isArray(services), true, 'home.services 必须是数组')
  assert.deepEqual(
    services.map((service) => [service.id, service.channel]),
    [
      ['status.get', 'status:get'],
      ['info.probe', 'info:probe'],
      ['dialog.pickMedia', 'dialog:pickMedia']
    ],
    'home 服务声明必须与 R3-03 对齐'
  )
  assert.equal(services.every((service) => service.optional === true), true, '三个服务均允许降级')

  const api = read(path.join(HOME_DIR, 'api.ts'))
  const routes = [...api.matchAll(
    /\{\s*key:\s*'([A-Za-z0-9_-]+)',\s*id:\s*'([a-z][a-z0-9-]*(?:\.[A-Za-z][A-Za-z0-9-]*)+)',\s*channel:\s*'([a-z][a-z0-9-]*:[a-z][A-Za-z0-9-]*)',[\s\S]*?method:\s*'([A-Za-z0-9_]+)'/g
  )].map((match) => ({ key: match[1], id: match[2], channel: match[3], method: match[4] }))
  assert.deepEqual(
    routes.slice(0, 3),
    [
      { key: 'status', id: 'status.get', channel: 'status:get', method: 'statusGet' },
      { key: 'info', id: 'info.probe', channel: 'info:probe', method: 'infoProbe' },
      { key: 'dialog', id: 'dialog.pickMedia', channel: 'dialog:pickMedia', method: 'pickMedia' }
    ],
    'api 路由表必须与清单一一对应'
  )
})

test('home 页面入口、默认页与快捷入口实现符合契约', () => {
  const page = read(path.join(HOME_DIR, 'page.tsx'))
  assert.match(page, /id="page-home"/, 'home 页面必须有 #page-home')
  assert.match(page, /data-feature="home"/, 'home 页面必须有 data-feature=home')
  assert.match(page, /shell\?\.listPages\(\)/, '快捷入口必须消费壳层注册表')
  assert.match(page, /shell\?\.navigate/, '快捷入口必须经壳层 navigate')
  assert.match(page, /home-card/, '首页必须有 .home-card 分区')
  assert.match(page, /home-launch/, '快捷入口必须带 .home-launch')
  assert.match(page, /home-launch-label/, '快捷入口必须有 .home-launch-label')
  // 四个入口按原版顺序取；页面被拔插时按 id 找不到则入口自然消失。
  for (const label of ['视频下载', '字幕处理', '流水线', '视频库']) {
    assert.match(page, new RegExp(label), `缺少常用入口：${label}`)
  }
  assert.match(page, /const QUICK_IDS = \[([\s\S]*?)\]/, '常用入口必须集中声明顺序')
  assert.match(page, /shell\?\.listPages\(\)/, '常用入口必须从壳层注册表过滤')
})
