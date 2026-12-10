// @version 4.22.5

/**
 * settings-actions 服务单测（纯 Node / 假 deps，不碰真机对话框、文件系统与网络）。
 *
 * 覆盖 apps/desktop/src/main/services/settings-actions.ts 的 8 个 op：
 * - cookieDetect   有 cookies.txt / 只有浏览器库 / 都没有 三种路径；
 * - cookieImport   非法行 0 条失败、有效 3 条成功并写出目标路径；
 * - cookiesOpen    缺文件时先生成模板再定位；
 * - dataRootApply  相对路径拒绝、绝对路径写入指针、无 Python 根拒绝；
 * - checkUpdate    无更新源失败、版本相同不算更新、更高版本算更新、拉取异常失败；
 * - 另测 compareVersions 与 countCookieLines 的边界。
 *
 * 运行：node --import tsx --test tools/settings/settings-actions.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  compareVersions,
  countCookieLines,
  cookiesPathOf,
  createSettingsActions,
  type SettingsActionDeps,
  type SettingsSyncPort
} from '../../apps/desktop/src/main/services/settings-actions'
import type { SettingsActionRequest, SyncStatusSnapshot } from '../../apps/desktop/src/shared/types'

const DATA_ROOT = '/vt/data'
const PYTHON_ROOT = '/vt/python'
const PROGRAM_ROOT = '/vt/program'

const VALID_COOKIE = [
  '# Netscape HTTP Cookie File',
  'example.com\tTRUE\t/\tFALSE\t1735689600\tsid\tabc123',
  'example.com\tTRUE\t/\tFALSE\t1735689601\ttoken\txyz789',
  'cdn.example.org\tFALSE\t/\tTRUE\t1735689602\tsession\tqwe000'
].join('\n')

const EMPTY_COOKIE = [
  '# 只有注释，没有有效行',
  '',
  '   '
].join('\n')

interface FakeState {
  texts: Map<string, string>
  files: Set<string>
  dirs: Set<string>
  copied: Array<{ from: string; to: string }>
  shown: string[]
  feedUrl: string
  feed: Map<string, unknown>
  browserPaths: { browser: 'edge' | 'chrome' | 'firefox'; path: string }[]
  fetchError: Error | null
}

function makeDeps(overrides: Partial<FakeState> = {}): { deps: SettingsActionDeps; state: FakeState } {
  const state: FakeState = {
    texts: new Map(),
    files: new Set(),
    dirs: new Set(),
    copied: [],
    shown: [],
    feedUrl: '',
    feed: new Map(),
    browserPaths: [],
    fetchError: null,
    ...overrides
  }
  const deps: SettingsActionDeps = {
    dataRoot: () => DATA_ROOT,
    engineWorkdir: () => '/vt/work',
    pythonRoot: () => PYTHON_ROOT,
    programRoot: () => PROGRAM_ROOT,
    currentVersion: () => '3.4.0',
    pickDirectory: async () => null,
    showInFolder: async (target) => {
      state.shown.push(target)
      return ''
    },
    readText: (target) => state.texts.get(target) ?? null,
    writeText: (target, text) => state.texts.set(target, text),
    ensureDir: (target) => state.dirs.add(target),
    copyFile: (from, to) => {
      state.copied.push({ from, to })
      state.texts.set(to, state.texts.get(from) ?? '')
    },
    exists: (target) => state.texts.has(target) || state.files.has(target),
    fetchJson: async (url) => {
      if (state.fetchError) throw state.fetchError
      const hit = state.feed.get(url)
      if (hit === undefined) throw new Error('404')
      return hit
    },
    updateFeed: () => state.feedUrl,
    browserCookiePaths: () => state.browserPaths
  }
  return { deps, state }
}

function req(op: SettingsActionRequest['op'], extra: Partial<SettingsActionRequest> = {}): SettingsActionRequest {
  return { op, ...extra }
}

test('cookieDetect：存在 cookies.txt 时统计有效条数并回传路径', async () => {
  const { deps, state } = makeDeps()
  const target = cookiesPathOf(DATA_ROOT)
  state.texts.set(target, VALID_COOKIE)

  const result = await createSettingsActions(deps).run(req('cookieDetect'))
  assert.equal(result.ok, true)
  assert.equal(result.op, 'cookieDetect')
  assert.equal(result.count, 3)
  assert.equal(result.path, target)
})

test('cookieDetect：没有 cookies.txt 但检测到浏览器 cookie 库时降级提示', async () => {
  const { deps, state } = makeDeps({
    browserPaths: [{ browser: 'edge', path: 'C:/Users/u/AppData/Local/Microsoft/Edge/User Data/Default/Network/Cookies' }]
  })
  state.files.add('C:/Users/u/AppData/Local/Microsoft/Edge/User Data/Default/Network/Cookies')

  const result = await createSettingsActions(deps).run(req('cookieDetect'))
  assert.equal(result.ok, true)
  assert.equal(result.count, 0)
  assert.match(result.message, /浏览器 cookie 库/)
  assert.ok(result.detail)
})

test('cookieDetect：cookies.txt 与浏览器库都没有时如实失败', async () => {
  const { deps } = makeDeps()
  const result = await createSettingsActions(deps).run(req('cookieDetect'))
  assert.equal(result.ok, false)
  assert.match(result.message, /未发现 cookies.txt/)
})

test('cookieImport：0 条有效行时失败，不拷贝文件', async () => {
  const { deps, state } = makeDeps()
  const source = '/tmp/empty-cookies.txt'
  state.texts.set(source, EMPTY_COOKIE)

  const result = await createSettingsActions(deps).run(req('cookieImport', { path: source }))
  assert.equal(result.ok, false)
  assert.equal(result.count, undefined)
  assert.equal(state.copied.length, 0)
})

test('cookieImport：来源路径为空 / 文件不存在时失败', async () => {
  const { deps } = makeDeps()
  const noPath = await createSettingsActions(deps).run(req('cookieImport', { path: '   ' }))
  assert.equal(noPath.ok, false)

  const missing = await createSettingsActions(deps).run(req('cookieImport', { path: '/tmp/nope.txt' }))
  assert.equal(missing.ok, false)
})

test('cookieImport：3 条有效行成功并落到数据根 cookies.txt', async () => {
  const { deps, state } = makeDeps()
  const source = '/tmp/valid-cookies.txt'
  state.texts.set(source, VALID_COOKIE)
  const target = cookiesPathOf(DATA_ROOT)

  const result = await createSettingsActions(deps).run(req('cookieImport', { path: source }))
  assert.equal(result.ok, true)
  assert.equal(result.count, 3)
  assert.equal(result.path, target)
  assert.deepEqual(state.copied, [{ from: source, to: target }])
  assert.equal(state.texts.get(target), VALID_COOKIE)
})

test('cookiesOpen：缺文件时先生成模板，再在资源管理器定位', async () => {
  const { deps, state } = makeDeps()
  const target = cookiesPathOf(DATA_ROOT)

  const result = await createSettingsActions(deps).run(req('cookiesOpen'))
  assert.equal(result.ok, true)
  assert.equal(result.path, target)
  assert.ok(state.texts.has(target), '缺失时应写出模板')
  assert.match(state.texts.get(target) ?? '', /Netscape HTTP Cookie File/)
  assert.deepEqual(state.shown, [target])
})

test('dataRootApply：相对路径被拒绝，不写指针', async () => {
  const { deps, state } = makeDeps()
  const result = await createSettingsActions(deps).run(req('dataRootApply', { path: 'relative/dir' }))
  assert.equal(result.ok, false)
  assert.match(result.message, /绝对路径/)
  assert.equal(state.texts.size, 0)
})

test('dataRootApply：未配置程序目录时拒绝写指针', async () => {
  const deps: SettingsActionDeps = {
    ...makeDeps().deps,
    programRoot: () => ''
  }
  const result = await createSettingsActions(deps).run(req('dataRootApply', { path: 'D:/vt/data2' }))
  assert.equal(result.ok, false)
  assert.match(result.message, /程序目录/)
})

test('dataRootApply：绝对路径写入程序目录的 data_dir.txt 指针', async () => {
  const { deps, state } = makeDeps()
  const result = await createSettingsActions(deps).run(req('dataRootApply', { path: 'D:/vt/data2' }))
  assert.equal(result.ok, true)
  assert.equal(result.path, 'D:/vt/data2')
  assert.ok(state.dirs.has('D:/vt/data2/data'))
  assert.equal(state.texts.get(`${PROGRAM_ROOT}/data_dir.txt`), 'D:/vt/data2\n')
  assert.equal(state.texts.has(`${PYTHON_ROOT}/data_dir.txt`), false)
})

test('envProbe：未接入体检端口时如实失败', async () => {
  const { deps } = makeDeps()
  const result = await createSettingsActions(deps).run(req('envProbe'))
  assert.equal(result.ok, false)
  assert.match(result.message, /体检未接入/)
})

test('envProbe：透传体检报告与缺失项', async () => {
  const { deps } = makeDeps()
  const withProbe: SettingsActionDeps = {
    ...deps,
    probeDependencies: async () => ({ ok: false, checkedAt: '2026-12-03T00:00:00.000Z', items: [], missing: ['ffmpeg'] })
  }
  const result = await createSettingsActions(withProbe).run(req('envProbe'))
  assert.equal(result.ok, false)
  assert.match(result.message, /ffmpeg/)
  assert.deepEqual(result.dependencies?.missing, ['ffmpeg'])
})

test('checkUpdate：未配置更新源时返回失败原因', async () => {
  const { deps } = makeDeps()
  const result = await createSettingsActions(deps).run(req('checkUpdate'))
  assert.equal(result.ok, false)
  assert.match(result.message, /最新版本 v3\.4\.0/)
  assert.ok(result.detail)
})

test('checkUpdate：最新版本与当前相同时 hasUpdate=false', async () => {
  const built = makeDeps({ feedUrl: 'https://example.com/release' })
  built.state.feed.set('https://example.com/release', { tag_name: 'v3.4.0', html_url: 'https://x/y' })
  const result = await createSettingsActions(built.deps).run(req('checkUpdate'))
  assert.equal(result.ok, true)
  assert.equal(result.update?.hasUpdate, false)
  assert.equal(result.update?.latest, 'v3.4.0')
})

test('checkUpdate：存在更高版本时 hasUpdate=true', async () => {
  const built = makeDeps({ feedUrl: 'https://example.com/release' })
  built.state.feed.set('https://example.com/release', { tag_name: 'v3.5.0', html_url: 'https://x/y' })
  const result = await createSettingsActions(built.deps).run(req('checkUpdate'))
  assert.equal(result.ok, true)
  assert.equal(result.update?.hasUpdate, true)
  assert.equal(result.update?.latest, 'v3.5.0')
})

test('checkUpdate：拉取异常时如实失败，不抛到渲染层', async () => {
  const built = makeDeps({ feedUrl: 'https://example.com/release', fetchError: new Error('network down') })
  const result = await createSettingsActions(built.deps).run(req('checkUpdate'))
  assert.equal(result.ok, false)
  assert.match(result.detail ?? '', /network down/)
})

test('compareVersions：相等 / 更大 / 更小 / v 前缀 / 补齐位数边界', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1)
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1)
  assert.equal(compareVersions('v1.2.0', '1.2'), 0)
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1)
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1)
  assert.equal(compareVersions('1.0', '1.0.0.1'), -1)
})

test('countCookieLines：跳过注释 / 空行，7 列才算有效，CRLF 兼容', () => {
  assert.equal(countCookieLines(''), 0)
  assert.equal(countCookieLines('# comment\n\n   \n'), 0)
  assert.equal(countCookieLines(VALID_COOKIE), 3)
  const sixCols = 'example.com\tTRUE\t/\tFALSE\t1735689600\tsid'
  assert.equal(countCookieLines(sixCols), 0)
  const crlf = VALID_COOKIE.replace(/\n/g, '\r\n')
  assert.equal(countCookieLines(crlf), 3)
})

const SYNC_SNAPSHOT: SyncStatusSnapshot = {
  engineRoot: 'D:/vt/python',
  dataRoot: 'D:/vt/python',
  calib: {
    available: true,
    remoteOk: true,
    appliedEntries: 777,
    inboxFiles: 18,
    kbConfirmed: 323,
    pushedLedger: 422,
    syncRoot: 'D:/vt/python/data/calib_sync_remote'
  },
  voiceprint: {
    available: true,
    templates: 11,
    synced: 8,
    local_only: 3,
    pending: 0,
    conflicts: 1
  }
}

function withSync(port: Partial<SettingsSyncPort>): SettingsActionDeps {
  const { deps } = makeDeps()
  const sync: SettingsSyncPort = {
    status: port.status ?? (async () => ({ ok: true, message: 'ok', snapshot: SYNC_SNAPSHOT })),
    pull: port.pull ?? (async () => ({ ok: true, message: '下载完成', snapshot: SYNC_SNAPSHOT }))
  }
  return { ...deps, sync }
}

test('syncStatus：未接入同步端口时如实失败（不假装已同步）', async () => {
  const { deps } = makeDeps()
  const result = await createSettingsActions(deps).run(req('syncStatus'))
  assert.equal(result.ok, false)
  assert.match(result.message, /同步通道未接入/)
})

test('syncStatus：摘要包含两条通道的真实数字并透传快照', async () => {
  const result = await createSettingsActions(withSync({})).run(req('syncStatus'))
  assert.equal(result.ok, true)
  assert.equal(result.op, 'syncStatus')
  assert.match(result.message, /校准知识 远端可用/)
  assert.match(result.message, /生效 777 条/)
  assert.match(result.message, /声纹模板 11 个/)
  assert.equal(result.sync?.calib.appliedEntries, 777)
})

test('syncPull：远端不可用时失败，并把快照带给界面', async () => {
  const offline: SyncStatusSnapshot = {
    ...SYNC_SNAPSHOT,
    calib: { available: true, remoteOk: false, appliedEntries: 0, inboxFiles: 0 }
  }
  const deps = withSync({
    pull: async () => ({ ok: false, message: '校准知识下载失败：远端不可用', snapshot: offline })
  })
  const result = await createSettingsActions(deps).run(req('syncPull', { channel: 'calib' }))
  assert.equal(result.ok, false)
  assert.match(result.message, /远端不可用/)
  assert.equal(result.sync?.calib.remoteOk, false)
})

test('syncPull：成功时回传真实文案，channel 原样下传', async () => {
  const seen: string[] = []
  const deps = withSync({
    pull: async (channel) => {
      seen.push(channel)
      return { ok: true, message: '声纹模板：11 个（他人同步 8 / 本机 3）', snapshot: SYNC_SNAPSHOT }
    }
  })
  const result = await createSettingsActions(deps).run(req('syncPull', { channel: 'voiceprint' }))
  assert.equal(result.ok, true)
  assert.deepEqual(seen, ['voiceprint'])
  assert.match(result.message, /声纹模板：11 个/)
  assert.equal(result.sync?.voiceprint.templates, 11)
})
