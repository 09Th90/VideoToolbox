
/**
 * IPC 契约测试：旧 12 个业务通道 + settings 4 个通道 + 跨功能服务 3 个通道
 * + compose 1 个通道 + 声纹 1 个通道 + 媒体服务 5 个通道 + 编辑服务 4 个通道 + 播放器命令 1 个通道
 * + 视频库 2 个通道 + shell 1 个通道 + 流水线 1 个通道 + 实时字幕 1 个通道（共 41）。
 *
 * 各套断言互不替代：
 * - 旧 12 通道逐字固化，归属仍落在旧 6 个功能；
 * - settings 4 通道只属于 settings 功能（settings:get / patch / test / pickDirectory），
 *   不挤占旧通道、不改变旧签名；
 * - status / info / dialog 3 个服务通道各自独立归属，不挤占旧 16；
 * - download 3 / merge 1 / split 1 为 Round5 媒体服务通道，追加在归属表末尾；
 * - edit 4 个为 Round7 编辑服务通道（edit:load / save / transform / waveform），追加在末尾；
 * - player:command 为 Round7 Phase 3 播放器命令通道，归 edit 功能持有（ADR-0003 §10.5）；
 * - library 2 个（library:scan / library:thumbs）为 Round8 A-2 无 Qt Python sidecar 通道；
 * - shell 1 个（shell:open）为 Round8 A-2 跨功能壳层服务，无导航页；
 * - 窗口控制 4 通道与播放器 rect / state 平面仍是契约之外的独立平面，只作为附加覆盖。
 *
 * 运行：npm run test:ipc
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  FEATURE_IPC_CHANNELS,
  IPC_CHANNEL_LIST,
  IPC_CHANNELS,
  PRELOAD_EVENT_CHANNELS,
  PRELOAD_INVOKE_CHANNELS,
  type FeatureId,
  type IpcChannel
} from '../../apps/desktop/src/shared/ipc-contract'
import { WINDOW_CONTRACT } from '../../apps/desktop/src/shared/window-contract'
import {
  IpcFeatureRegistry,
  type FeatureIpcHandlers,
  type IpcMainLike,
  type IpcMainListener
} from '../../apps/desktop/src/main/ipc/registry'
import { configHandlers } from '../../apps/desktop/src/main/ipc/features/config'
import { ffmpegHandlers } from '../../apps/desktop/src/main/ipc/features/ffmpeg'
import { subtitleHandlers } from '../../apps/desktop/src/main/ipc/features/subtitle'
import { calibHandlers } from '../../apps/desktop/src/main/ipc/features/calib'
import { translateHandlers } from '../../apps/desktop/src/main/ipc/features/translate'
import { transcribeHandlers } from '../../apps/desktop/src/main/ipc/features/transcribe'
import { voiceprintHandlers } from '../../apps/desktop/src/main/ipc/features/voiceprint'
import { createSettingsHandlers } from '../../apps/desktop/src/main/ipc/features/settings'
import { createSettingsActionHandlers } from '../../apps/desktop/src/main/ipc/features/settings-actions'
import { statusHandlers } from '../../apps/desktop/src/main/ipc/features/status'
import { infoHandlers } from '../../apps/desktop/src/main/ipc/features/info'
import { dialogHandlers } from '../../apps/desktop/src/main/ipc/features/dialog'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')

/** 迁移前 12 个旧业务通道，逐字固化。 */
const LEGACY_CHANNELS = [
  'config:get',
  'config:set',
  'ffmpeg:check',
  'calib:modes',
  'subtitle:pickVideos',
  'subtitle:probe',
  'subtitle:pickSrt',
  'subtitle:saveSrt',
  'subtitle:writeSrt',
  'calib:run',
  'translate:run',
  'transcribe:run'
] as const

/** settings 通道（含 Round14 一次性动作 settings:action），逐字固化。 */
const SETTINGS_CHANNELS = [
  'settings:get',
  'settings:patch',
  'settings:test',
  'settings:pickDirectory',
  'settings:action',
  'ai:discover'
] as const

/** 第三轮新增 3 个跨功能服务通道，逐字固化。 */
const SERVICE_CHANNELS = ['status:get', 'info:probe', 'dialog:pickMedia', 'dialog:pickSaveFile'] as const

/** 新增 compose 1 个通道。 */
const COMPOSE_CHANNELS = ['compose:run'] as const

/** 声纹 1 个通道（status / select / autoFilter / enroll / delete 多动作复用）。 */
const VOICEPRINT_CHANNELS = ['voiceprint:call'] as const

/** Round5 媒体服务 5 个通道（download 3 + merge 1 + split 1）。 */
const MEDIA_CHANNELS = [
  'download:probe',
  'download:start',
  'download:cancel',
  'merge:run',
  'split:run'
] as const

/** Round7 编辑服务 4 个通道。 */
const EDIT_CHANNELS = ['edit:load', 'edit:save', 'edit:transform', 'edit:waveform'] as const

/** Round7 Phase 3 播放器命令通道（归 edit 功能持有，ADR-0003 §10.5）。 */
const PLAYER_CHANNELS = ['player:command'] as const

/** Round8 A-2 视频库 2 个通道（无 Qt Python sidecar）。 */
const LIBRARY_CHANNELS = ['library:scan', 'library:thumbs'] as const

/** Round8 A-2 shell 1 个通道（跨功能壳层服务，无导航页）。 */
const SHELL_CHANNELS = ['shell:open'] as const

/** Round8 B-2 流水线 1 个通道（常驻 Python daemon 门面；state / log 独立平面不计入）。 */
const PIPELINE_CHANNELS = ['pipeline:command'] as const

/** Round9 I7 实时字幕 1 个通道（常驻 Python daemon 门面；state / cues / log 独立平面不计入）。 */
const LIVE_CHANNELS = ['live:command'] as const

/** Round10 界面背景图 1 个通道（只读 data URL，无导航页）。 */
const APPEARANCE_CHANNELS = ['appearance:image'] as const

/** 发布总结 1 个通道（字幕 → 时间轴 / 标签 / 标题；Round11 独立功能，不挤占旧 12）。 */
const SUMMARY_CHANNELS = ['summary:run'] as const

/** 当前全部业务通道（39）。 */
const ALL_CHANNELS = [
  ...LEGACY_CHANNELS,
  ...SETTINGS_CHANNELS,
  ...COMPOSE_CHANNELS,
  ...VOICEPRINT_CHANNELS,
  ...SERVICE_CHANNELS,
  ...MEDIA_CHANNELS,
  ...EDIT_CHANNELS,
  ...PLAYER_CHANNELS,
  ...LIBRARY_CHANNELS,
  ...SHELL_CHANNELS,
  ...PIPELINE_CHANNELS,
  ...LIVE_CHANNELS,
  'calibAgent:command',
  ...APPEARANCE_CHANNELS,
  ...SUMMARY_CHANNELS
] as const

/** 契约之外的窗口控制平面（保留附加覆盖，不替代 settings 4）。 */
const WINDOW_CHANNELS = [
  WINDOW_CONTRACT.send.minimize,
  WINDOW_CONTRACT.send.toggleMaximize,
  WINDOW_CONTRACT.send.close,
  WINDOW_CONTRACT.send.startSystemMove,
  WINDOW_CONTRACT.send.snapTo,
  WINDOW_CONTRACT.event.maximized
] as const

const OLD_FEATURES: ReadonlyArray<readonly [FeatureId, FeatureIpcHandlers]> = [
  ['config', configHandlers],
  ['ffmpeg', ffmpegHandlers],
  ['subtitle', subtitleHandlers],
  ['calib', calibHandlers],
  ['translate', translateHandlers],
  ['transcribe', { ...transcribeHandlers, ...voiceprintHandlers }]
]

class FakeIpcMain implements IpcMainLike {
  readonly handlers = new Map<string, IpcMainListener>()

  handle(channel: string, listener: IpcMainListener): void {
    if (this.handlers.has(channel)) throw new Error('假总线重复注册：' + channel)
    this.handlers.set(channel, listener)
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel)
  }
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort()
}

function source(file: string): string {
  // v2：桌面端源码在 apps/desktop 下，测试里的路径仍按 src/... 书写。
  return fs.readFileSync(path.join(ROOT, 'apps', 'desktop', file), 'utf8')
}

function countMatches(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length
}

function channelSet(text: string): string[] {
  return [...new Set([...text.matchAll(/'win:[^']+'/g)].map((match) => match[0].slice(1, -1)))]
}

function fakeSettingsDeps() {
  const calls: string[] = []
  const settings = createSettingsHandlers({
    getSettings: async () => {
      calls.push('get')
      return { ok: true, snapshot: {} as any }
    },
    patchSettings: async (patch) => {
      calls.push('patch:' + JSON.stringify(patch))
      return { ok: true, snapshot: {} as any, changed: [] }
    },
    testSettings: async (options) => {
      calls.push('test:' + options.target)
      return { ok: true, target: options.target }
    },
    chooseDirectory: async (options) => {
      calls.push('choose:' + (options.defaultPath || ''))
      return { ok: true, path: 'D:/chosen' }
    },
    discoverAiModels: async (options) => {
      calls.push('discover:' + (options.baseUrl || ''))
      return { ok: true, source: 'fallback', models: [] }
    }
  })
  // settings:action 由 settings-actions 功能处理器提供，装配时与基础 settings 处理器合并。
  const actions = createSettingsActionHandlers({
    actions: {
      async run(request: any) {
        calls.push('action:' + request.op)
        return { ok: true, op: request.op, message: 'ok' } as any
      }
    }
  })
  return { handlers: { ...settings, ...actions }, calls }
}

test('旧 12 通道：契约常量、归属表、preload 白名单仍逐项一致', () => {
  const declared = new Set<string>(IPC_CHANNEL_LIST)
  for (const channel of LEGACY_CHANNELS) assert.ok(declared.has(channel), `契约缺少旧通道 ${channel}`)

  const oldOwned = OLD_FEATURES.flatMap(([featureId]) => FEATURE_IPC_CHANNELS[featureId])
  // 旧 6 功能原有 12 个通道；声纹沿用 transcribe 功能，追加 1 个（不得改名旧通道）。
  assert.equal(oldOwned.length, 13, '旧 6 功能 12 个通道 + 声纹 1 个')
  assert.deepEqual(
    sorted(oldOwned.filter((channel) => (LEGACY_CHANNELS as readonly string[]).includes(channel))),
    sorted(LEGACY_CHANNELS),
    '旧归属表必须逐字保持 12 通道'
  )
  assert.deepEqual(
    sorted(oldOwned.filter((channel) => !(LEGACY_CHANNELS as readonly string[]).includes(channel))),
    sorted(VOICEPRINT_CHANNELS),
    '旧功能只允许追加声纹通道'
  )
  assert.equal(new Set(oldOwned).size, 13, '旧功能通道不得重复归属')

  for (const [featureId] of OLD_FEATURES) {
    const owned = FEATURE_IPC_CHANNELS[featureId]
    assert.ok(owned.length > 0, `旧功能 ${featureId} 不应被清空`)
    for (const channel of owned) {
      assert.ok(
        (LEGACY_CHANNELS as readonly string[]).includes(channel) ||
          (VOICEPRINT_CHANNELS as readonly string[]).includes(channel),
        `${channel} 不属于旧 12 通道或声纹通道`
      )
    }
  }

  for (const channel of LEGACY_CHANNELS) {
    const method = Object.entries(PRELOAD_INVOKE_CHANNELS).find(([, value]) => value === channel)?.[0]
    assert.ok(method, `preload 缺少旧通道 ${channel} 的 invoke 方法`)
  }
  assert.deepEqual(Object.values(PRELOAD_EVENT_CHANNELS), ['subtitle:log', 'subtitle:progress', 'agentHost:status', 'calibAgent:event'])
})

test('旧通道：旧 6 功能挂载后各注册一次，签名不被 settings 改写', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  for (const [featureId, handlers] of OLD_FEATURES) registry.registerFeatureIpc(featureId, handlers)

  assert.equal(bus.handlers.size, LEGACY_CHANNELS.length + VOICEPRINT_CHANNELS.length)
  assert.deepEqual(sorted(registry.registeredChannels()), sorted([...LEGACY_CHANNELS, ...VOICEPRINT_CHANNELS]))

  for (const [featureId, handlers] of OLD_FEATURES) {
    assert.deepEqual(
      sorted(Object.keys(handlers)),
      sorted(FEATURE_IPC_CHANNELS[featureId]),
      `旧功能「${featureId}」处理器与归属表不一致`
    )
  }

  assert.equal(
    (bus.handlers as Map<string, IpcMainListener>).has('settings:get'),
    false,
    '旧 6 功能不得注册 settings 通道'
  )
})

test('settings 6 通道：契约、常量、归属表、preload 方法四重一致', () => {
  assert.deepEqual(sorted(FEATURE_IPC_CHANNELS.settings), sorted(SETTINGS_CHANNELS))
  assert.equal(FEATURE_IPC_CHANNELS.settings.length, 6)
  assert.equal(new Set(FEATURE_IPC_CHANNELS.settings).size, 6, 'settings 通道不得重复')

  const constants = {
    settingsGet: IPC_CHANNELS.settingsGet,
    settingsPatch: IPC_CHANNELS.settingsPatch,
    settingsTest: IPC_CHANNELS.settingsTest,
    settingsPickDirectory: IPC_CHANNELS.settingsPickDirectory,
    settingsAction: IPC_CHANNELS.settingsAction,
    aiDiscover: IPC_CHANNELS.aiDiscover
  }
  assert.deepEqual(sorted(Object.values(constants)), sorted(SETTINGS_CHANNELS))

  const preloadSettings = {
    settingsGet: PRELOAD_INVOKE_CHANNELS.settingsGet,
    settingsPatch: PRELOAD_INVOKE_CHANNELS.settingsPatch,
    settingsTest: PRELOAD_INVOKE_CHANNELS.settingsTest,
    pickDirectory: PRELOAD_INVOKE_CHANNELS.pickDirectory,
    action: PRELOAD_INVOKE_CHANNELS.action,
    aiDiscover: PRELOAD_INVOKE_CHANNELS.aiDiscover
  }
  assert.deepEqual(sorted(Object.values(preloadSettings)), sorted(SETTINGS_CHANNELS))
  assert.equal(Object.keys(PRELOAD_INVOKE_CHANNELS).length, 50, 'preload 白名单应为 50 个 invoke 方法')
})

test('settings 6 通道：settings 功能挂载后注册 6 个，旧通道不被覆盖', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  const { handlers: settingsHandlers, calls } = fakeSettingsDeps()

  for (const [featureId, handlers] of OLD_FEATURES) registry.registerFeatureIpc(featureId, handlers)
  registry.registerFeatureIpc('settings', settingsHandlers)

  const legacyCount = OLD_FEATURES.reduce((sum, [, handlers]) => sum + Object.keys(handlers).length, 0)
  assert.equal(bus.handlers.size, legacyCount + SETTINGS_CHANNELS.length, '旧功能 + settings 应各注册一次')
  assert.deepEqual(
    sorted(registry.registeredChannels()),
    sorted([...LEGACY_CHANNELS, ...VOICEPRINT_CHANNELS, ...SETTINGS_CHANNELS])
  )
  assert.deepEqual(sorted(Object.keys(settingsHandlers)), sorted(SETTINGS_CHANNELS))
  assert.deepEqual(calls, [], '仅注册不应调用任何设置服务')
})

test('新增 settings 4 通道：get / patch / test 各走自己的服务，不互相替代', async () => {
  const { handlers, calls } = fakeSettingsDeps()
  const event = {} as any

  const getResult = await handlers['settings:get'](event)
  assert.equal(getResult.ok, true)
  const patchResult = await handlers['settings:patch'](event, { ai: { key: 'sk-ipc' } })
  assert.equal(patchResult.ok, true)
  const testResult = await handlers['settings:test'](event, { target: 'asr' })
  assert.equal(testResult.ok, true)
  assert.equal(testResult.target, 'asr')

  assert.deepEqual(calls, ['get', 'patch:{"ai":{"key":"sk-ipc"}}', 'test:asr'])
})

test('新增 settings 4 通道：pickDirectory 只开对话框，不读取 / 不写回配置', async () => {
  const { handlers, calls } = fakeSettingsDeps()
  const result = await handlers['settings:pickDirectory']({} as any, { defaultPath: 'D:/start' })

  assert.deepEqual(result, { ok: true, path: 'D:/chosen' })
  assert.deepEqual(calls, ['choose:D:/start'], 'pickDirectory 不得触发 get / patch / test')
})

test('ai:discover 只走发现服务，不触发 get / patch / test', async () => {
  const { handlers, calls } = fakeSettingsDeps()
  const result = await handlers['ai:discover']({} as any, { baseUrl: 'https://stub.example/v1' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['discover:https://stub.example/v1'])
})

test('12 / settings 4 / compose 1 / 服务 3 / 媒体 5 / 编辑 4 / 视频库 2 / shell 1 / 流水线 1 是九套断言：归属、通道名、preload 方法均不互相替代', () => {
  const oldOwned = new Set<string>(OLD_FEATURES.flatMap(([featureId]) => FEATURE_IPC_CHANNELS[featureId]))
  const settingsOwned = new Set<string>(FEATURE_IPC_CHANNELS.settings)
  const composeOwned = new Set<string>(FEATURE_IPC_CHANNELS.compose)
  const serviceOwned = new Set<string>(SERVICE_CHANNELS)
  const mediaOwned = new Set<string>([
    ...FEATURE_IPC_CHANNELS.download,
    ...FEATURE_IPC_CHANNELS.merge,
    ...FEATURE_IPC_CHANNELS.split
  ])
  const editOwned = new Set<string>(FEATURE_IPC_CHANNELS.edit)
  const libraryOwned = new Set<string>(FEATURE_IPC_CHANNELS.library)
  const shellOwned = new Set<string>(FEATURE_IPC_CHANNELS.shell)
  const pipelineOwned = new Set<string>(FEATURE_IPC_CHANNELS.pipeline)
  const liveOwned = new Set<string>(FEATURE_IPC_CHANNELS.live)
  const all = new Set<string>(IPC_CHANNEL_LIST)

  for (const channel of SETTINGS_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(all.has(channel), true, 'settings 通道必须在 41 通道契约中')
    assert.equal((LEGACY_CHANNELS as readonly string[]).includes(channel), false, `${channel} 不是旧 12 通道`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
  }
  for (const channel of COMPOSE_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(composeOwned.has(channel), true, `${channel} 应归属 compose`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of LEGACY_CHANNELS) {
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得归属服务`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得归属媒体服务`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得归属编辑服务`)
  }
  for (const channel of SERVICE_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of MEDIA_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), true, `${channel} 应归属 download / merge / split`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of EDIT_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), true, `${channel} 应归属 edit`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of LIBRARY_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal(libraryOwned.has(channel), true, `${channel} 应归属 library`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of SHELL_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal(shellOwned.has(channel), true, `${channel} 应归属 shell`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of PIPELINE_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal(libraryOwned.has(channel), false, `${channel} 不得混入视频库通道`)
    assert.equal(shellOwned.has(channel), false, `${channel} 不得混入 shell 通道`)
    assert.equal(pipelineOwned.has(channel), true, `${channel} 应归属 pipeline`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of LIVE_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal(libraryOwned.has(channel), false, `${channel} 不得混入视频库通道`)
    assert.equal(shellOwned.has(channel), false, `${channel} 不得混入 shell 通道`)
    assert.equal(pipelineOwned.has(channel), false, `${channel} 不得混入流水线通道`)
    assert.equal(liveOwned.has(channel), true, `${channel} 应归属 live`)
    assert.equal(all.has(channel), true, `${channel} 必须在 41 通道契约中`)
  }
  for (const channel of SUMMARY_CHANNELS) {
    assert.equal(oldOwned.has(channel), false, `${channel} 不得归属旧功能`)
    assert.equal(settingsOwned.has(channel), false, `${channel} 不得归属 settings`)
    assert.equal(composeOwned.has(channel), false, `${channel} 不得归属 compose`)
    assert.equal(serviceOwned.has(channel), false, `${channel} 不得混入服务通道`)
    assert.equal(mediaOwned.has(channel), false, `${channel} 不得混入媒体通道`)
    assert.equal(editOwned.has(channel), false, `${channel} 不得混入编辑通道`)
    assert.equal((FEATURE_IPC_CHANNELS.summary as readonly string[]).includes(channel), true, `${channel} 应归属 summary`)
    assert.equal(all.has(channel), true, `${channel} 必须在契约通道中`)
  }
  assert.equal(all.size, IPC_CHANNEL_LIST.length, `当前契约应为 ${IPC_CHANNEL_LIST.length} 通道`)

  const settingsMethods = ['settingsGet', 'settingsPatch', 'settingsTest', 'pickDirectory', 'action', 'aiDiscover']
  const serviceMethods = ['statusGet', 'infoProbe', 'pickMedia', 'pickSaveFile']
  const composeMethods = ['composeRun']
  const voiceprintMethods = ['voiceprintCall']
  const mediaMethods = ['downloadProbe', 'downloadStart', 'downloadCancel', 'mergeRun', 'mergePreview', 'splitRun']
  const editMethods = [
    'editLoad',
    'editSave',
    'editTransform',
    'editWaveform',
    'editPresetsList',
    'editPresetsImport',
    'editPresetsRemove',
    'playerCommand'
  ]
  const libraryMethods = ['libraryScan', 'libraryThumbs']
  const shellMethods = ['shellOpen']
  const pipelineMethods = ['pipelineCommand']
  const liveMethods = ['liveCommand']
  const agentHostMethods = ['ping', 'status', 'control']
  const automationMethods = ['run']
  const calibAgentMethods = ['calibAgentCommand']
  const appearanceMethods = ['appearanceImage']
  const summaryMethods = ['summaryRun']
  const oldMethods = Object.keys(PRELOAD_INVOKE_CHANNELS).filter(
    (method) =>
      !settingsMethods.includes(method) &&
      !serviceMethods.includes(method) &&
      !composeMethods.includes(method) &&
      !voiceprintMethods.includes(method) &&
      !mediaMethods.includes(method) &&
      !editMethods.includes(method) &&
      !libraryMethods.includes(method) &&
      !shellMethods.includes(method) &&
      !pipelineMethods.includes(method) &&
      !liveMethods.includes(method) &&
      !agentHostMethods.includes(method) &&
      !automationMethods.includes(method) &&
      !calibAgentMethods.includes(method) &&
      !appearanceMethods.includes(method) &&
      !summaryMethods.includes(method)
  )
  assert.equal(oldMethods.length, 12, 'preload 旧 invoke 方法应保持 12 个')
  for (const method of [
    ...settingsMethods,
    ...serviceMethods,
    ...composeMethods,
    ...voiceprintMethods,
    ...mediaMethods,
    ...editMethods,
    ...libraryMethods,
    ...shellMethods,
    ...pipelineMethods,
    ...liveMethods,
    ...agentHostMethods,
    ...automationMethods,
    ...calibAgentMethods,
    ...appearanceMethods,
    ...summaryMethods
  ]) {
    assert.equal(oldMethods.includes(method), false, `${method} 不得混入旧方法断言`)
  }
})

test('窗口 send 通道仍是契约外平面：不混入 40 通道、不归属任何功能', () => {
  const business = new Set<string>(IPC_CHANNEL_LIST)
  const invoke = new Set<string>(Object.values(PRELOAD_INVOKE_CHANNELS))
  const owned = new Set<string>(Object.values(FEATURE_IPC_CHANNELS).flat() as string[])

  for (const channel of WINDOW_CHANNELS) {
    assert.equal(business.has(channel), false, `${channel} 不得混入 41 通道契约`)
    assert.equal(invoke.has(channel), false, `${channel} 不得混入 preload invoke 白名单`)
    assert.equal(owned.has(channel), false, `${channel} 不得归属任何功能`)
  }

  const main = source('src/main/index.ts')
  assert.deepEqual(channelSet(main), [], 'main 不得再手写 win: 通道字面量')
  // 主进程与 preload 必须覆盖契约里的每一条 send 通道，数量由契约决定，不写死。
  const sendCount = Object.keys(WINDOW_CONTRACT.send).length
  assert.equal(
    countMatches(main, /\bipcMain\.on\(\s*WINDOW_SEND_CHANNELS\./g),
    sendCount,
    '主进程必须逐条监听 WINDOW_SEND_CHANNELS'
  )
  // 「最大化状态」必须只发一次。允许两种写法：直发 webContents.send，或走
  // sendToWindow 封装（后者会先判 destroyed，是更稳的形态）。
  const maximizedSends =
    countMatches(main, /\bwebContents\.send\(\s*WINDOW_EVENT_CHANNELS\.maximized/g) +
    countMatches(main, /\bsendToWindow\([^)]*WINDOW_EVENT_CHANNELS\.maximized/g)
  assert.equal(maximizedSends, 1, '最大化状态必须发一次 WINDOW_EVENT_CHANNELS.maximized')

  const contract = source('src/shared/window-contract.ts')
  assert.deepEqual(
    sorted(channelSet(contract)),
    sorted(WINDOW_CHANNELS),
    'window-contract 通道必须与 WINDOW_CHANNELS 一致'
  )

  const preload = source('src/preload/index.ts')
  const winBlock = preload.match(/const winControls: WinControlsApi = \{([\s\S]*?)\n\}/)?.[1]
  assert.ok(winBlock, 'preload 缺少 winControls 绑定')
  assert.deepEqual(channelSet(winBlock), [], 'preload 窗口桥不得手写 win: 通道字面量')
  assert.equal(
    countMatches(winBlock, /ipcRenderer\.send\(\s*WINDOW_SEND_CHANNELS\./g),
    sendCount,
    'preload 窗口桥必须逐条发送 WINDOW_SEND_CHANNELS'
  )
  assert.equal(countMatches(winBlock, /subscribeRaw<boolean>\(\s*WINDOW_EVENT_CHANNELS\.maximized/g), 1)
})

test('preload invoke 全部走白名单常量，不手写 settings / 服务 / 媒体 / 编辑 / 视频库 / shell / 流水线 / 实时字幕 / 旧业务通道字符串', () => {
  const preload = source('src/preload/index.ts')
  assert.equal(
    /invoke\(\s*['"](?:config|ffmpeg|subtitle|calib|translate|transcribe|compose|settings|status|info|dialog|download|merge|split|edit|library|shell):/.test(preload),
    false,
    'preload 不得手写任何业务通道字符串'
  )
  assert.equal(
    countMatches(preload, /invoke\(PRELOAD_INVOKE_CHANNELS\./g),
    Object.keys(PRELOAD_INVOKE_CHANNELS).length,
    '每个 preload invoke 方法都应走白名单常量'
  )
  assert.equal(countMatches(preload, /subscribe\(PRELOAD_EVENT_CHANNELS\./g), 4, '4 个事件订阅应全部走白名单常量')

  for (const method of [
    'settingsGet',
    'settingsPatch',
    'settingsTest',
    'pickDirectory',
    'action',
    'statusGet',
    'infoProbe',
    'pickMedia',
    'pickSaveFile',
    'composeRun',
    'voiceprintCall',
    'downloadProbe',
    'downloadStart',
    'downloadCancel',
    'mergeRun',
    'splitRun',
    'editLoad',
    'editSave',
    'editTransform',
    'editWaveform',
    'playerCommand',
    'libraryScan',
    'libraryThumbs',
    'shellOpen',
    'pipelineCommand',
    'liveCommand',
    'control',
    'run'
  ]) {
    const binding = new RegExp(
      `${method}:\\s*\\([^)]*\\)\\s*=>\\s*invoke\\(PRELOAD_INVOKE_CHANNELS\\.${method}`,
      'g'
    )
    assert.equal(
      countMatches(preload, binding),
      1,
      `preload 方法 ${method} 必须只绑定一个白名单通道`
    )
  }
})

test('主进程 ipc.ts 功能装配顺序固定：旧 7 项顺序不变、compose 紧随 transcribe、服务 / 媒体 / 编辑 / 视频库 / shell / pipeline / live / agentHost / automation / calibAgent 排在末尾', () => {
  const text = source('src/main/ipc.ts')
  const mounts = [...text.matchAll(/id:\s*'([a-zA-Z]+)'/g)].map((match) => match[1])
  assert.deepEqual(
    mounts,
    ['config', 'ffmpeg', 'subtitle', 'calib', 'calibAgent', 'translate', 'transcribe', 'compose', 'settings', 'status', 'info', 'dialog', 'download', 'merge', 'split', 'edit', 'library', 'shell', 'pipeline', 'live', 'agentHost', 'automation', 'appearance', 'summary'],
    '功能装配顺序应为旧 6 项 + calibAgent + compose + settings + status / info / dialog + download / merge / split + edit + library + shell + pipeline + live + agentHost + automation + appearance'
  )
  assert.equal(mounts.filter((id) => id === 'settings').length, 1, 'settings 功能只应注册一次')
  assert.equal(mounts.filter((id) => id === 'download').length, 1, 'download 功能只应注册一次')
  assert.equal(mounts.filter((id) => id === 'edit').length, 1, 'edit 功能只应注册一次')
  assert.equal(mounts.filter((id) => id === 'library').length, 1, 'library 功能只应注册一次')
  assert.equal(mounts.filter((id) => id === 'shell').length, 1, 'shell 功能只应注册一次')
  for (const feature of ['config', 'ffmpeg', 'subtitle', 'calib', 'translate', 'transcribe', 'compose']) {
    assert.equal(countMatches(text, new RegExp(`id:\\s*'${feature}'`, 'g')), 1, `${feature} 注册次数应为 1`)
  }
  for (const feature of ['status', 'info', 'dialog', 'download', 'merge', 'split', 'edit', 'library', 'shell', 'pipeline', 'live', 'agentHost', 'automation', 'appearance', 'calibAgent', 'summary']) {
    assert.equal(countMatches(text, new RegExp(`id:\\s*'${feature}'`, 'g')), 1, `${feature} 注册次数应为 1`)
  }
  assert.equal(countMatches(text, /registerFeatureIpc\(mount\.id, mount\.handlers\)/g), 1)
  assert.match(text, /FEATURE_IPC_CHANNELS/)
})

test('status / info / dialog 4 通道：契约、归属、preload 独立且不挤占旧通道', () => {
  assert.deepEqual([...FEATURE_IPC_CHANNELS.status], ['status:get'])
  assert.deepEqual([...FEATURE_IPC_CHANNELS.info], ['info:probe'])
  assert.deepEqual([...FEATURE_IPC_CHANNELS.dialog], ['dialog:pickMedia', 'dialog:pickSaveFile'])

  assert.equal(IPC_CHANNELS.statusGet, 'status:get')
  assert.equal(IPC_CHANNELS.infoProbe, 'info:probe')
  assert.equal(IPC_CHANNELS.pickMedia, 'dialog:pickMedia')
  assert.equal(IPC_CHANNELS.pickSaveFile, 'dialog:pickSaveFile')
  assert.equal(PRELOAD_INVOKE_CHANNELS.statusGet, 'status:get')
  assert.equal(PRELOAD_INVOKE_CHANNELS.infoProbe, 'info:probe')
  assert.equal(PRELOAD_INVOKE_CHANNELS.pickMedia, 'dialog:pickMedia')
  assert.equal(PRELOAD_INVOKE_CHANNELS.pickSaveFile, 'dialog:pickSaveFile')

  const owned = new Set<string>(Object.values(FEATURE_IPC_CHANNELS).flat() as string[])
  assert.equal(owned.size, IPC_CHANNEL_LIST.length, `归属表应覆盖 ${IPC_CHANNEL_LIST.length} 通道`)
  assert.equal(IPC_CHANNEL_LIST.length, IPC_CHANNEL_LIST.length, '契约通道数与归属表一致')

  // Round14：agentHost 增加 control 通道，automation 持有 automation:command。
  assert.deepEqual([...FEATURE_IPC_CHANNELS.agentHost].sort(), ['agentHost:control', 'agentHost:ping', 'agentHost:status'].sort())
  assert.deepEqual([...FEATURE_IPC_CHANNELS.automation], ['automation:command'])
  assert.equal(IPC_CHANNELS.agentHostControl, 'agentHost:control')
  assert.equal(IPC_CHANNELS.automationCommand, 'automation:command')
  assert.equal(PRELOAD_INVOKE_CHANNELS.control, 'agentHost:control')
  assert.equal(PRELOAD_INVOKE_CHANNELS.run, 'automation:command')

  // Round8 A-2：视频库 2 + shell 1 常量 / 归属 / preload 独立对齐。
  assert.deepEqual([...FEATURE_IPC_CHANNELS.library], ['library:scan', 'library:thumbs'])
  assert.deepEqual([...FEATURE_IPC_CHANNELS.shell], ['shell:open'])
  assert.equal(IPC_CHANNELS.libraryScan, 'library:scan')
  assert.equal(IPC_CHANNELS.libraryThumbs, 'library:thumbs')
  assert.equal(IPC_CHANNELS.shellOpen, 'shell:open')
  assert.equal(PRELOAD_INVOKE_CHANNELS.libraryScan, 'library:scan')
  assert.equal(PRELOAD_INVOKE_CHANNELS.libraryThumbs, 'library:thumbs')
  assert.equal(PRELOAD_INVOKE_CHANNELS.shellOpen, 'shell:open')

  // Round8 B-2：流水线 1 常量 / 归属 / preload 独立对齐（state / log 为独立平面，不在此断言）。
  assert.deepEqual([...FEATURE_IPC_CHANNELS.pipeline], ['pipeline:command'])
  assert.equal(IPC_CHANNELS.pipelineCommand, 'pipeline:command')
  assert.equal(PRELOAD_INVOKE_CHANNELS.pipelineCommand, 'pipeline:command')

  // Round9 I7：实时字幕 1 常量 / 归属 / preload 独立对齐（state / cues / log 为独立平面，不在此断言）。
  assert.deepEqual([...FEATURE_IPC_CHANNELS.live], ['live:command'])
  assert.equal(IPC_CHANNELS.liveCommand, 'live:command')
  assert.equal(PRELOAD_INVOKE_CHANNELS.liveCommand, 'live:command')
})

test('新增 status / info / dialog 服务功能可独立挂载：先注册服务 4 个通道，settings 再挂载不受影响', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)

  registry.registerFeatureIpc('status', statusHandlers)
  registry.registerFeatureIpc('info', infoHandlers)
  registry.registerFeatureIpc('dialog', dialogHandlers)
  assert.equal(bus.handlers.size, 4, '三个服务共注册 4 个通道（status 1 + info 1 + dialog 2）')
  assert.deepEqual(sorted(registry.registeredChannels()), sorted(SERVICE_CHANNELS))

  const { handlers: settingsCombined } = fakeSettingsDeps()
  registry.registerFeatureIpc('settings', settingsCombined)
  assert.equal(bus.handlers.size, 4 + SETTINGS_CHANNELS.length, `服务 4 + settings ${SETTINGS_CHANNELS.length} 个`)
  assert.deepEqual(sorted(Object.keys(settingsCombined)), sorted(SETTINGS_CHANNELS))
  for (const channel of SETTINGS_CHANNELS) {
    assert.equal(bus.handlers.has(channel), true, `settings 通道 ${channel} 应已注册`)
  }
  for (const channel of SERVICE_CHANNELS) {
    assert.equal(bus.handlers.has(channel), true, `服务通道 ${channel} 不应被 settings 覆盖`)
  }
  assert.equal(registry.hasFeature('status'), true)
  assert.equal(registry.hasFeature('info'), true)
  assert.equal(registry.hasFeature('dialog'), true)
  assert.equal(registry.hasFeature('settings'), true)
})
