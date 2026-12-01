/**
 * IPC 注册器 + 设置服务 + 跨功能服务最小测试（纯 Node，不启动 Electron、不发起真实 AI / ASR 请求）。
 * 运行：npx tsx src/main/ipc/ipc-registry.test.ts
 *
 * 覆盖验收点：
 * A. 契约 37 通道 = 旧 12 逐字保留 + 设置 4 + 跨功能服务 3 + compose 1 + 媒体服务 5 + 编辑服务 4 + 播放器命令 1 + 视频库 2 + shell 1 + 流水线 1 + 实时字幕 1；归属唯一；
 * B. preload 37 个 invoke 方法，旧 12 方法名与通道映射不变；
 * C. 20 个功能挂载后恰好 37 通道；settings / status / info / dialog 均可独立注销；
 * D. 设置服务：fake runner 验证 stdin 补丁、secret 不入 argv / 不回传、非零退出码、超时；
 * E. settings:pickDirectory 取消与选中都不写配置（目录选择只回传路径）；
 * F. status 服务：fake runner 覆盖超时 / 非零退出 / 坏 JSON，DTO 明确 probe=find_spec；
 * G. info 服务：路径注入 / URL / 文件不存在在调用 Python 前拒绝；对话框取消不 probe；
 * H. compose：完整契约（通道 / 结果 / 错误）与 mkv / 编码覆盖规则。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FEATURE_IPC_CHANNELS,
  IPC_CHANNELS,
  IPC_CHANNEL_LIST,
  PRELOAD_EVENT_CHANNELS,
  PRELOAD_INVOKE_CHANNELS,
  featureOfChannel,
  type FeatureId,
  type IpcChannel
} from '../../shared/ipc-contract'
import {
  IpcFeatureRegistry,
  IpcRegistrationError,
  type FeatureIpcHandlers,
  type IpcMainLike,
  type IpcMainListener
} from './registry'
import { configHandlers } from './features/config'
import { ffmpegHandlers } from './features/ffmpeg'
import { subtitleHandlers } from './features/subtitle'
import { calibHandlers } from './features/calib'
import { composeHandlers } from './features/compose'
import { translateHandlers } from './features/translate'
import { transcribeHandlers } from './features/transcribe'
import { createSettingsHandlers, settingsHandlers } from './features/settings'
import { createStatusHandlers, statusHandlers } from './features/status'
import { createInfoHandlers, infoHandlers } from './features/info'
import { createDialogHandlers, dialogHandlers } from './features/dialog'
import { downloadHandlers } from './features/download'
import { mergeHandlers } from './features/merge'
import { splitHandlers } from './features/split'
import { editHandlers } from './features/edit'
import { libraryHandlers } from './features/library'
import { pipelineHandlers } from './features/pipeline'
import { liveHandlers } from './features/live'
import { shellHandlers } from './features/shell'
import { agentHostHandlers } from './features/agent-host'
import { SECRET_MASK, getSettings, patchSettings, testSettings } from '../services/settings'
import { composeSubtitles } from '../services/subtitle-python'
import { STATUS_PROBE, getStatus } from '../services/status'
import { probeMedia, validateMediaPath } from '../services/info'
import { PICK_MEDIA_FILTERS, classifyMediaFile, pickMediaFile } from '../services/dialog'
import {
  createPythonCliRunner,
  type PythonCliOutcome,
  type PythonCliRunner
} from '../services/python-cli'
import type {
  MediaProbeResult,
  PickDirectoryResult,
  PickMediaResult,
  StatusGetResult
} from '../../shared/types'

/** 迁移前的 12 个通道名，逐字固化，防止改名 / 漏注册。 */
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

/** 新增的 4 个设置通道，顺序与 FEATURE_IPC_CHANNELS.settings 一致。 */
const SETTINGS_CHANNELS = [
  'settings:get',
  'settings:patch',
  'settings:test',
  'settings:pickDirectory'
] as const

/** 新增的 3 个跨功能服务通道，顺序与 FEATURE_IPC_CHANNELS 末尾一致。 */
const SERVICE_CHANNELS = ['status:get', 'info:probe', 'dialog:pickMedia'] as const

/** 新增的内嵌字幕通道。 */
const COMPOSE_CHANNELS = ['compose:run'] as const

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

/** Round8 B-2 流水线 1 个通道（常驻 Python daemon 门面；state / log 为独立平面，不计入）。 */
const PIPELINE_CHANNELS = ['pipeline:command'] as const

/** Round9 I7 实时字幕 1 个通道（常驻 Python daemon 门面；state / cues / log 为独立平面，不计入）。 */
const LIVE_CHANNELS = ['live:command'] as const

const ALL_CHANNELS = [
  ...LEGACY_CHANNELS,
  ...SETTINGS_CHANNELS,
  ...COMPOSE_CHANNELS,
  ...SERVICE_CHANNELS,
  ...MEDIA_CHANNELS,
  ...EDIT_CHANNELS,
  ...PLAYER_CHANNELS,
  ...LIBRARY_CHANNELS,
  ...SHELL_CHANNELS,
  ...PIPELINE_CHANNELS,
  ...LIVE_CHANNELS
]

/** 旧 6 个功能的通道清单（迁移前原样），用于逐项兼容断言。 */
const LEGACY_FEATURE_CHANNELS = [
  ['config', ['config:get', 'config:set']],
  ['ffmpeg', ['ffmpeg:check']],
  ['subtitle', ['subtitle:pickVideos', 'subtitle:probe', 'subtitle:pickSrt', 'subtitle:saveSrt', 'subtitle:writeSrt']],
  ['calib', ['calib:modes', 'calib:run']],
  ['translate', ['translate:run']],
  ['transcribe', ['transcribe:run']]
] as const

/** 新增 3 个跨功能服务的通道清单（各 1 个，独立归属）。 */
const SERVICE_FEATURE_CHANNELS = [
  ['status', ['status:get']],
  ['info', ['info:probe']],
  ['dialog', ['dialog:pickMedia']]
] as const

/** 旧 12 个 preload 方法名（迁移前原样），防止方法改名导致页面回归。 */
const LEGACY_PRELOAD_METHODS = [
  'configGet',
  'configSet',
  'ffmpegCheck',
  'calibModes',
  'pickVideos',
  'probe',
  'pickSrt',
  'saveSrt',
  'writeSrt',
  'calibRun',
  'translateRun',
  'transcribeRun'
] as const

const REAL_FEATURES: ReadonlyArray<readonly [FeatureId, FeatureIpcHandlers]> = [
  ['config', configHandlers],
  ['ffmpeg', ffmpegHandlers],
  ['subtitle', subtitleHandlers],
  ['calib', calibHandlers],
  ['translate', translateHandlers],
  ['transcribe', transcribeHandlers],
  ['compose', composeHandlers],
  ['settings', settingsHandlers],
  ['status', statusHandlers],
  ['info', infoHandlers],
  ['dialog', dialogHandlers],
  ['download', downloadHandlers],
  ['merge', mergeHandlers],
  ['split', splitHandlers],
  ['edit', editHandlers],
  ['library', libraryHandlers],
  ['shell', shellHandlers],
  ['pipeline', pipelineHandlers],
  ['live', liveHandlers],
  ['agentHost', agentHostHandlers]
]

/** 假 ipcMain：记录通道 → 监听器，可模拟挂载失败。 */
class FakeIpcMain implements IpcMainLike {
  readonly handlers = new Map<string, IpcMainListener>()
  failOn: string | null = null

  handle(channel: string, listener: IpcMainListener): void {
    if (this.failOn === channel) throw new Error('假总线故障：' + channel)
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

function expectRegistrationError(
  fn: () => unknown,
  code: IpcRegistrationError['code'],
  pattern: RegExp
): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof IpcRegistrationError, '应抛出 IpcRegistrationError，实际：' + String(error))
    assert.equal(error.code, code)
    assert.match(error.message, pattern)
    return true
  })
}

function stubs(featureId: FeatureId): FeatureIpcHandlers {
  const table: Record<string, () => unknown> = {}
  for (const channel of FEATURE_IPC_CHANNELS[featureId]) table[channel] = () => ({ ok: true })
  return table as FeatureIpcHandlers
}

// ============================================================
// A. 契约与归属
// ============================================================

test('契约：37 通道 = 旧 12 逐字保留 + 设置 4 + compose 1 + 跨功能服务 3 + 媒体服务 5 + 编辑服务 4 + 播放器命令 1 + 视频库 2 + shell 1 + 流水线 1 + 实时字幕 1，归属唯一', () => {
  assert.deepEqual(sorted(IPC_CHANNEL_LIST), sorted(ALL_CHANNELS))
  assert.equal(IPC_CHANNEL_LIST.length, 37)

  for (const channel of LEGACY_CHANNELS) {
    assert.ok(
      (IPC_CHANNEL_LIST as readonly string[]).includes(channel),
      `旧通道「${channel}」不得改名或删除`
    )
  }
  for (const channel of SETTINGS_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少设置通道「${channel}」`)
  }
  for (const channel of COMPOSE_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少 compose 通道「${channel}」`)
  }
  for (const channel of SERVICE_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少服务通道「${channel}」`)
  }
  for (const channel of MEDIA_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少媒体服务通道「${channel}」`)
  }
  for (const channel of EDIT_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少编辑服务通道「${channel}」`)
  }
  for (const channel of LIBRARY_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少视频库通道「${channel}」`)
  }
  for (const channel of SHELL_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少 shell 通道「${channel}」`)
  }
  for (const channel of PIPELINE_CHANNELS) {
    assert.ok((IPC_CHANNEL_LIST as readonly string[]).includes(channel), `缺少流水线通道「${channel}」`)
  }

  const owned = Object.values(FEATURE_IPC_CHANNELS).flat() as readonly string[]
  assert.equal(owned.length, 37, '归属表通道总数应为 37')
  assert.equal(new Set(owned).size, 37, '同一通道不得归属两个功能')
  assert.deepEqual(sorted(owned), sorted(ALL_CHANNELS), '归属表必须覆盖全部契约通道')
})

test('旧 12 通道逐项兼容：功能归属与声明顺序均未变', () => {
  for (const [featureId, channels] of LEGACY_FEATURE_CHANNELS) {
    assert.deepEqual(
      [...(FEATURE_IPC_CHANNELS[featureId] as readonly string[])],
      [...channels],
      `功能「${featureId}」的通道清单被改动了`
    )
  }

  const legacyOwners: Record<(typeof LEGACY_CHANNELS)[number], FeatureId> = {
    'config:get': 'config',
    'config:set': 'config',
    'ffmpeg:check': 'ffmpeg',
    'calib:modes': 'calib',
    'subtitle:pickVideos': 'subtitle',
    'subtitle:probe': 'subtitle',
    'subtitle:pickSrt': 'subtitle',
    'subtitle:saveSrt': 'subtitle',
    'subtitle:writeSrt': 'subtitle',
    'calib:run': 'calib',
    'translate:run': 'translate',
    'transcribe:run': 'transcribe'
  }

  for (const channel of LEGACY_CHANNELS) {
    assert.equal(featureOfChannel(channel), legacyOwners[channel], `旧通道「${channel}」归属变了`)
  }
  for (const channel of SETTINGS_CHANNELS) {
    assert.equal(featureOfChannel(channel), 'settings', `设置通道「${channel}」应归属 settings`)
  }
  for (const channel of COMPOSE_CHANNELS) {
    assert.equal(featureOfChannel(channel), 'compose', `compose 通道「${channel}」应归属 compose`)
  }
  for (const [featureId, channels] of SERVICE_FEATURE_CHANNELS) {
    assert.deepEqual(
      [...(FEATURE_IPC_CHANNELS[featureId] as readonly string[])],
      [...channels],
      `服务「${featureId}」的通道清单被改动了`
    )
    for (const channel of channels) {
      assert.equal(featureOfChannel(channel), featureId, `服务通道「${channel}」应归属 ${featureId}`)
    }
  }
})

test('preload 白名单：37 个 invoke 方法；旧 12 方法名与映射逐项不变', () => {
  assert.deepEqual(sorted(Object.values(PRELOAD_INVOKE_CHANNELS)), sorted(ALL_CHANNELS))
  assert.equal(Object.keys(PRELOAD_INVOKE_CHANNELS).length, 37)

  for (const method of LEGACY_PRELOAD_METHODS) {
    assert.ok(method in PRELOAD_INVOKE_CHANNELS, `旧 preload 方法「${method}」不得删除或改名`)
    const channel = PRELOAD_INVOKE_CHANNELS[method]
    assert.ok(
      (LEGACY_CHANNELS as readonly string[]).includes(channel),
      `旧方法「${method}」仍应指向旧通道`
    )
  }

  assert.equal(PRELOAD_INVOKE_CHANNELS.settingsGet, 'settings:get')
  assert.equal(PRELOAD_INVOKE_CHANNELS.settingsPatch, 'settings:patch')
  assert.equal(PRELOAD_INVOKE_CHANNELS.settingsTest, 'settings:test')
  assert.equal(PRELOAD_INVOKE_CHANNELS.pickDirectory, 'settings:pickDirectory')
  assert.equal(PRELOAD_INVOKE_CHANNELS.statusGet, 'status:get')
  assert.equal(PRELOAD_INVOKE_CHANNELS.infoProbe, 'info:probe')
  assert.equal(PRELOAD_INVOKE_CHANNELS.pickMedia, 'dialog:pickMedia')
  assert.equal(PRELOAD_INVOKE_CHANNELS.composeRun, 'compose:run')
  assert.equal(PRELOAD_INVOKE_CHANNELS.downloadProbe, 'download:probe')
  assert.equal(PRELOAD_INVOKE_CHANNELS.downloadStart, 'download:start')
  assert.equal(PRELOAD_INVOKE_CHANNELS.downloadCancel, 'download:cancel')
  assert.equal(PRELOAD_INVOKE_CHANNELS.mergeRun, 'merge:run')
  assert.equal(PRELOAD_INVOKE_CHANNELS.splitRun, 'split:run')
  assert.deepEqual(Object.values(PRELOAD_EVENT_CHANNELS), ['subtitle:log', 'subtitle:progress'])
})

test('真实功能处理器表与归属表逐项一致（无遗漏、无改名）', () => {
  for (const [featureId, handlers] of REAL_FEATURES) {
    assert.deepEqual(
      sorted(Object.keys(handlers)),
      sorted(FEATURE_IPC_CHANNELS[featureId]),
      `功能「${featureId}」的处理器与归属表不一致`
    )
  }
})

// ============================================================
// A2. compose：完整契约独立断言
// ============================================================

function subtitleEnvelope(
  call: { request: { requestId: string; op: string } },
  body: Record<string, unknown>
): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: true,
      status: 'ok',
      error: null,
      result: body
    })
  })
}

function tempComposePair(): { dir: string; video: string; sub: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-compose-'))
  const video = path.join(dir, 'ep01.mp4')
  const sub = path.join(dir, 'ep01.srt')
  fs.writeFileSync(video, 'video-fixture', 'utf8')
  fs.writeFileSync(sub, '1\n00:00:00,000 --> 00:00:01,000\n你好\n', 'utf8')
  return { dir, video, sub }
}

test('compose：成功时把 mode=mkv / 绝对 out 原样交给服务，结果按契约回填', async () => {
  const { dir, video, sub } = tempComposePair()
  try {
    let seen: any = null
    const runner = async (call: any) => {
      seen = call.request.params
      return subtitleEnvelope(call, {
        output: path.join(dir, 'ep01.composed.mkv'),
        video,
        subtitle: sub,
        audio: null,
        mode: 'mkv',
        container: 'mkv'
      })
    }
    const logs: string[] = []
    const out = path.join(dir, 'ep01.composed.mkv')
    const result = await composeSubtitles(
      { video, sub, out, container: 'mkv', mode: 'soft' },
      { runner, onLog: (_scope, text) => logs.push(text) }
    )

    assert.equal(result.ok, true)
    assert.equal(result.out, out)
    assert.equal(result.mode, 'mkv')
    assert.equal(result.container, 'mkv')
    assert.equal(seen?.mode, 'mkv', 'container=mkv + soft 应映射为服务既有的 mode=mkv')
    assert.equal(seen?.audio, null)
    assert.equal(seen?.out, out)
    assert.equal(seen?.outputPolicy, 'unique')
    assert.ok(logs.some((line) => line.includes('[完成]')))
  } finally {
    cleanupDir(dir)
  }
})

test('compose：输出扩展名与容器不一致 / 编码覆盖 → 本地拒绝或 override-ignored', async () => {
  const { dir, video, sub } = tempComposePair()
  try {
    let calls = 0
    const runner = async () => {
      calls += 1
      return outcome({ code: 0, stdout: '{}' })
    }
    const bad = await composeSubtitles(
      { video, sub, out: path.join(dir, 'ep01.avi'), container: 'mp4' },
      { runner }
    )
    assert.equal(bad.ok, false)
    assert.match(bad.error || '', /\.mp4 或 \.mkv/)
    assert.equal(calls, 0, '非法输出路径不得启动 Python')

    const mismatch = await composeSubtitles(
      { video, sub, out: path.join(dir, 'ep01.mkv'), container: 'mp4' },
      { runner }
    )
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.error || '', /容器不一致/)
    assert.equal(calls, 0)

    const logs: string[] = []
    const okRunner = async (call: any) =>
      subtitleEnvelope(call, {
        output: path.join(dir, 'ep01.mp4'),
        video,
        subtitle: sub,
        audio: null,
        mode: 'soft',
        container: 'mp4'
      })
    const result = await composeSubtitles(
      { video, sub, videoCodec: 'h265', audioCodec: 'copy' },
      { runner: okRunner, onLog: (_scope, text) => logs.push(text) }
    )
    assert.equal(result.ok, true)
    assert.match(logs.join('\n'), /override-ignored/)
    assert.match(logs.join('\n'), /videoCodec=h265/)
  } finally {
    cleanupDir(dir)
  }
})

test('compose：失败信封保留 error / partialOutput，绝不伪报成功', async () => {
  const { dir, video, sub } = tempComposePair()
  try {
    const out = path.join(dir, 'ep01.composed.mp4')
    const runner = async (call: any) =>
      outcome({
        code: 1,
        stdout: JSON.stringify({
          version: '1.0.0',
          requestId: call.request.requestId,
          op: 'compose',
          ok: false,
          status: 'failed',
          error: {
            code: 'output-exists',
            message: '输出已存在',
            detail: null,
            retryable: false,
            partialOutput: true
          },
          result: null
        })
      })
    const result = await composeSubtitles({ video, sub, out }, { runner })

    assert.equal(result.ok, false)
    assert.equal(result.error, '输出已存在')
    assert.equal(result.code, 'output-exists')
    assert.equal(result.partialOutput, true)
    assert.equal(result.out, out, '半成品路径应如实回传，供界面提示')
  } finally {
    cleanupDir(dir)
  }
})

test('compose：独立音轨走 merge_pair，mode=mkv 显式映射且输出必须是 .mkv', async () => {
  const { dir, video, sub } = tempComposePair()
  try {
    const audio = path.join(dir, 'ep01.m4a')
    const out = path.join(dir, 'ep01.composed.mkv')
    fs.writeFileSync(audio, 'audio-fixture', 'utf8')
    let seen: any = null
    const runner = async (call: any) => {
      seen = call.request.params
      return subtitleEnvelope(call, {
        output: out,
        video,
        subtitle: sub,
        audio,
        mode: 'merge',
        container: 'mkv'
      })
    }
    const result = await composeSubtitles(
      { video, sub, audio, out, mode: 'mkv' },
      { runner }
    )

    assert.equal(result.ok, true)
    assert.equal(seen.audio, audio)
    assert.equal(seen.mode, 'mkv')
    assert.equal(seen.out, out)
    assert.equal(result.mode, 'merge', '有独立音轨时服务回显 merge')
    assert.equal(result.container, 'mkv')

    const bad = await composeSubtitles(
      { video, sub, audio, out: path.join(dir, 'ep01.mp4'), mode: 'mkv' },
      { runner: async () => outcome({ code: 0, stdout: '{}' }) }
    )
    assert.equal(bad.ok, false)
    assert.match(bad.error || '', /容器不一致/)
  } finally {
    cleanupDir(dir)
  }
})

test('compose：超时信封只回 ok=false，不把半成品当成功', async () => {
  const { dir, video, sub } = tempComposePair()
  try {
    const out = path.join(dir, 'ep01.composed.mp4')
    fs.writeFileSync(out, 'partial-fixture', 'utf8')
    const runner = async () => outcome({ code: null, timedOut: true, timeoutKind: 'hard' })
    const result = await composeSubtitles({ video, sub, out }, { runner })

    assert.equal(result.ok, false)
    assert.match(result.error || '', /超时/)
    assert.equal(result.out, out)
  } finally {
    cleanupDir(dir)
  }
})

// ============================================================
// B. 注册器行为
// ============================================================

test('20 个功能挂载后恰好注册 37 个通道', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)

  for (const [featureId, handlers] of REAL_FEATURES) {
    registry.registerFeatureIpc(featureId, handlers)
  }

  assert.equal(bus.handlers.size, 37)
  assert.deepEqual(sorted(registry.registeredChannels()), sorted(ALL_CHANNELS))
  for (const [featureId] of REAL_FEATURES) {
    assert.equal(registry.hasFeature(featureId), true, `功能「${featureId}」应处于挂载状态`)
  }
})

test('重复注册同一功能 → 明确报错且不重复挂载', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  registry.registerFeatureIpc('config', configHandlers)

  expectRegistrationError(
    () => registry.registerFeatureIpc('config', configHandlers),
    'duplicate-feature',
    /重复注册.*config:get/
  )
  assert.equal(bus.handlers.size, 2, '失败的重注册不得额外占用通道')
})

test('重复通道注册 → 明确报错并指出原持有功能', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  registry.registerFeatureIpc('config', configHandlers)

  expectRegistrationError(
    () =>
      registry.registerFeatureIpc('ffmpeg', {
        ...stubs('ffmpeg'),
        'config:get': () => ({ ok: true })
      } as unknown as FeatureIpcHandlers),
    'duplicate-channel',
    /通道重复注册：「config:get」已由功能「config」/
  )
  assert.equal(bus.handlers.size, 2)
})

test('功能注册不完整 / 通道越界 → 明确报错', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)

  const partial = { ...stubs('config') } as FeatureIpcHandlers
  delete partial['config:set']
  expectRegistrationError(
    () => registry.registerFeatureIpc('config', partial),
    'incomplete-feature',
    /缺少通道 config:set/
  )

  expectRegistrationError(
    () =>
      registry.registerFeatureIpc('ffmpeg', {
        ...stubs('ffmpeg'),
        'calib:run': () => ({ ok: true })
      } as unknown as FeatureIpcHandlers),
    'foreign-channel',
    /通道「calib:run」不属于功能「ffmpeg」/
  )

  expectRegistrationError(
    () =>
      registry.registerFeatureIpc('config', {
        ...stubs('config'),
        'not:a-channel': () => ({ ok: true })
      } as unknown as FeatureIpcHandlers),
    'unknown-channel',
    /未在 src\/shared\/ipc-contract\.ts 的契约中声明/
  )
  assert.equal(bus.handlers.size, 0, '校验失败的注册不得触碰 ipcMain')
})

test('注销只影响本功能，且可重新挂载', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  registry.registerFeatureIpc('config', configHandlers)
  registry.registerFeatureIpc('ffmpeg', ffmpegHandlers)
  assert.equal(bus.handlers.size, 3)

  const removed = registry.unregisterFeatureIpc('ffmpeg')
  assert.deepEqual(removed, ['ffmpeg:check'])
  assert.equal(bus.handlers.has('ffmpeg:check'), false)
  assert.equal(bus.handlers.has('config:get'), true)
  assert.equal(bus.handlers.has('config:set'), true)
  assert.equal(registry.ownerOf('ffmpeg:check'), undefined)
  assert.equal(registry.hasFeature('config'), true)
  assert.equal(registry.hasFeature('ffmpeg'), false)

  registry.registerFeatureIpc('ffmpeg', ffmpegHandlers)
  assert.equal(bus.handlers.size, 3, '卸载后应能原位重新挂载')
  assert.equal(registry.hasFeature('ffmpeg'), true)
})

test('settings 独立注销：只移除 4 个设置通道，旧通道原样保留', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  registry.registerFeatureIpc('config', configHandlers)
  registry.registerFeatureIpc('settings', settingsHandlers)
  assert.equal(bus.handlers.size, 6)

  const removed = registry.unregisterFeatureIpc('settings')
  assert.deepEqual([...removed], [...SETTINGS_CHANNELS])
  for (const channel of SETTINGS_CHANNELS) {
    assert.equal(bus.handlers.has(channel), false, `注销后不应残留 ${channel}`)
    assert.equal(registry.ownerOf(channel), undefined)
  }
  assert.equal(bus.handlers.has('config:get'), true)
  assert.equal(bus.handlers.has('config:set'), true)
  assert.equal(registry.hasFeature('settings'), false)
  assert.equal(registry.hasFeature('config'), true)

  registry.registerFeatureIpc('settings', settingsHandlers)
  assert.equal(bus.handlers.size, 6, 'settings 卸载后应能原位重挂')
  assert.equal(registry.hasFeature('settings'), true)
})

test('status / info / dialog 可独立注销，互不牵连 settings 与旧通道', () => {
  const bus = new FakeIpcMain()
  const registry = new IpcFeatureRegistry(bus)
  registry.registerFeatureIpc('config', configHandlers)
  registry.registerFeatureIpc('settings', settingsHandlers)
  registry.registerFeatureIpc('status', statusHandlers)
  registry.registerFeatureIpc('info', infoHandlers)
  registry.registerFeatureIpc('dialog', dialogHandlers)
  assert.equal(bus.handlers.size, 9, '2 旧 + 4 设置 + 3 服务 = 9')

  const remainingServices = new Set<string>(['status', 'info', 'dialog'])
  for (const featureId of ['status', 'info', 'dialog'] as const) {
    const removed = registry.unregisterFeatureIpc(featureId)
    assert.deepEqual(
      [...removed],
      [...SERVICE_FEATURE_CHANNELS.find(([id]) => id === featureId)![1]],
      `注销 ${featureId} 应只移除自己的通道`
    )
    assert.equal(registry.hasFeature(featureId), false)
    remainingServices.delete(featureId)

    // 尚未注销的服务、settings 4 通道、旧通道全部保留。
    for (const [otherId, channels] of SERVICE_FEATURE_CHANNELS) {
      if (!remainingServices.has(otherId)) continue
      for (const channel of channels) {
        assert.equal(bus.handlers.has(channel), true, `注销 ${featureId} 不应影响 ${otherId}`)
      }
    }
    for (const channel of SETTINGS_CHANNELS) {
      assert.equal(bus.handlers.has(channel), true, `注销 ${featureId} 不应影响 settings`)
    }
    assert.equal(bus.handlers.has('config:get'), true)
    assert.equal(registry.hasFeature('settings'), true)
  }

  assert.equal(bus.handlers.size, 6, '三个服务全部注销后只剩 2 旧 + 4 设置')
  for (const [featureId, handlers] of [
    ['status', statusHandlers],
    ['info', infoHandlers],
    ['dialog', dialogHandlers]
  ] as const) {
    registry.registerFeatureIpc(featureId, handlers)
  }
  assert.equal(bus.handlers.size, 9, '服务卸载后应能原位重挂')
})

test('注销未挂载功能是空操作', () => {
  const registry = new IpcFeatureRegistry(new FakeIpcMain())
  assert.deepEqual(registry.unregisterFeatureIpc('translate'), [])
  assert.deepEqual(registry.registeredChannels(), [])
})

test('挂载中途失败会回滚，不留半注册状态', () => {
  const bus = new FakeIpcMain()
  bus.failOn = 'config:set'
  const registry = new IpcFeatureRegistry(bus)

  assert.throws(() => registry.registerFeatureIpc('config', configHandlers), /假总线故障：config:set/)
  assert.equal(bus.handlers.size, 0)
  assert.equal(registry.ownerOf('config:get'), undefined)
  assert.equal(registry.hasFeature('config'), false)
})

// ============================================================
// C. 设置服务（fake runner）
// ============================================================

interface RunnerCall {
  readonly args: readonly string[]
  readonly stdin?: string
  readonly timeoutMs?: number
}

interface RecordingRunner {
  readonly runner: PythonCliRunner
  readonly calls: RunnerCall[]
}

function recordingRunner(
  handler: (call: RunnerCall) => PythonCliOutcome | Promise<PythonCliOutcome>
): RecordingRunner {
  const calls: RunnerCall[] = []
  const runner: PythonCliRunner = async (request) => {
    const call: RunnerCall = {
      args: [...request.args],
      stdin: request.stdin,
      timeoutMs: request.timeoutMs
    }
    calls.push(call)
    return handler(call)
  }
  return { runner, calls }
}

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function jsonOutcome(payload: unknown): PythonCliOutcome {
  return outcome({ stdout: JSON.stringify(payload) })
}

type PatchFixture = ReturnType<typeof snapshotPayload> & {
  changed?: string[]
  secretActions?: Record<string, string>
  dataRootOperation?: Record<string, unknown>
}

/** Python 侧 settings-service 契约 v1 的成功信封；可注入明文 key 验证被丢弃。 */
function snapshotPayload(plaintext = '') {
  return {
    ok: true,
    command: 'get',
    service: { name: 'settings', version: '1.0.0', python: 'C:/python/python.exe' },
    settings: {
      dirs: {
        download: 'D:/downloads',
        downloadConfigured: true,
        downloadDefault: 'D:/default-downloads',
        downloadExists: true,
        downloadWritable: true
      },
      ai: {
        enabled: true,
        baseUrl: 'https://example.test/v1',
        textModel: 'glm-4.7-flash',
        visionModel: 'glm-4.6v-flash',
        secretConfigured: true,
        configured: true,
        ...(plaintext ? { key: plaintext } : {})
      },
      asr: {
        mode: 'service',
        baseUrl: 'https://asr.test/v1',
        model: 'whisper-1',
        prompt: '',
        protocol: 'openai',
        language: '日本語',
        diarize: false,
        separate: false,
        localModel: '',
        localModelDir: '',
        secretConfigured: true,
        ready: true,
        configured: true,
        ...(plaintext ? { key: plaintext + '-asr' } : {})
      },
      dataRoot: {
        current: 'D:/data-root',
        pending: '',
        isDefault: false,
        source: '用户自定义（data_dir.txt）',
        apply: 'restart',
        restartRequired: false,
        writable: true
      }
    },
    capabilities: {
      ai: { configured: true, enabled: true },
      asr: { configured: true, ready: true },
      downloadDir: { exists: true, writable: true },
      dataRoot: { writable: true }
    }
  }
}

test('设置 get：成功时丢弃明文密钥，只给 configured + 固定掩码', async () => {
  const secret = 'sk-fixture-secret-1234'
  const { runner, calls } = recordingRunner(() => jsonOutcome(snapshotPayload(secret)))
  const result = await getSettings({ runner })

  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.deepEqual([...calls[0].args], ['settings', 'get', '--json'])
  assert.equal(calls[0].stdin, undefined)
  assert.equal(result.snapshot?.ai.key.configured, true)
  assert.equal(result.snapshot?.ai.key.masked, SECRET_MASK)
  assert.equal(result.snapshot?.ai.secretConfigured, true)
  assert.equal(result.snapshot?.asr.key.configured, true)
  assert.equal(result.snapshot?.asr.key.masked, SECRET_MASK)
  assert.equal(result.snapshot?.dirs.download, 'D:/downloads')
  assert.equal(result.snapshot?.dirs.dataRoot, 'D:/data-root')
  assert.equal(result.snapshot?.asr.protocol, 'OpenAI Whisper 兼容')
  assert.equal(result.snapshot?.dataRoot?.current, 'D:/data-root')
  assert.equal(result.snapshot?.service?.version, '1.0.0')
  assert.equal(
    JSON.stringify(result).includes(secret),
    false,
    '明文密钥不得出现在 IPC 返回值'
  )
})

test('设置 get：Python 失败信封是 error 对象 → 保留可读原因，不抛出', async () => {
  const { runner } = recordingRunner(() =>
    outcome({
      code: 1,
      stdout: JSON.stringify({
        ok: false,
        command: 'get',
        error: { code: 'unavailable', message: '读取设置失败：设置文件损坏', field: 'settings' }
      })
    })
  )
  const result = await getSettings({ runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-rejected')
  assert.equal(result.pythonCode, 'unavailable')
  assert.equal(result.field, 'settings')
  assert.match(result.error || '', /设置文件损坏/)
  assert.equal(result.error?.includes('退出码'), false, '结构化失败不应退化成退出码提示')
})

test('设置 get：缺少 dirs / ai / asr 分区 → python-contract', async () => {
  const { runner } = recordingRunner(() => jsonOutcome({ ok: true, settings: { ai: {}, asr: {} } }))
  const result = await getSettings({ runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-contract')
  assert.match(result.error || '', /dirs \/ ai \/ asr/)
})

test('设置 get：stdout 不是 JSON → python-bad-json', async () => {
  const { runner } = recordingRunner(() => outcome({ stdout: 'this is not json' }))
  const result = await getSettings({ runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-bad-json')
})

test('设置 patch：密钥只写 stdin，argv 不含密钥，返回值不回显明文', async () => {
  const secret = 'sk-patch-only-stdin-9876'
  const payload = { ...snapshotPayload(), changed: ['ai.textModel'] }
  const { runner, calls } = recordingRunner(() => jsonOutcome(payload))
  const result = await patchSettings({ ai: { key: secret, textModel: 'glm-x' } }, { runner })

  assert.equal(result.ok, true)
  assert.deepEqual(result.changed, ['ai.textModel', 'ai.key'])
  assert.equal(calls.length, 1)
  assert.deepEqual([...calls[0].args], ['settings', 'patch', '--stdin', '--json'])
  assert.equal(calls[0].args.some((arg) => arg.includes(secret)), false, '密钥不得出现在 argv')

  const stdin = JSON.parse(calls[0].stdin || '{}') as {
    ai?: { secret?: string; textModel?: string; key?: string }
  }
  assert.equal(stdin.ai?.secret, secret, '设置页的 key 应翻译成 Python 的 secret，经 stdin 传递')
  assert.equal(stdin.ai?.key, undefined, '不得把 key 字段名直接发给 Python')
  assert.equal(stdin.ai?.textModel, 'glm-x')
  assert.equal(JSON.stringify(result).includes(secret), false, '返回值不得回显明文密钥')
})

test('设置 patch：空 secret=保留；刚写入的非空密钥补正 configured 状态', async () => {
  const payload = snapshotPayload()
  payload.settings.ai.secretConfigured = false
  payload.settings.asr.secretConfigured = true
  const { runner } = recordingRunner(() => jsonOutcome(payload))
  const result = await patchSettings(
    { ai: { key: 'sk-new-secret-777' }, asr: { key: '' } },
    { runner }
  )

  assert.equal(result.ok, true)
  assert.equal(result.snapshot?.ai.key.configured, true, '刚写入的非空密钥应显示为已配置')
  assert.equal(result.snapshot?.ai.key.masked, SECRET_MASK)
  assert.equal(
    result.snapshot?.asr.key.configured,
    true,
    '空字符串表示保留原密钥，不得误判为清除'
  )
  assert.equal(result.snapshot?.asr.key.masked, SECRET_MASK)
  assert.deepEqual(result.secretActions, undefined, '夹具没有 secretActions 时不应臆造')
  assert.equal(JSON.stringify(result).includes('sk-new-secret-777'), false)
})

test('设置 patch：clearSecret=true 才清除，changed 带 asr.key 但不含密钥值', async () => {
  const payload: PatchFixture = snapshotPayload()
  payload.settings.asr.secretConfigured = false
  payload.secretActions = { asr: 'cleared' }
  payload.changed = []
  const { runner, calls } = recordingRunner(() => jsonOutcome(payload))
  const result = await patchSettings({ asr: { clearSecret: true } }, { runner })

  assert.equal(result.ok, true)
  assert.deepEqual(result.changed, ['asr.key'])
  assert.equal(result.snapshot?.asr.key.configured, false)
  assert.equal(result.snapshot?.asr.key.masked, '')
  assert.deepEqual(result.secretActions, { asr: 'cleared' })
  assert.equal(JSON.stringify(result).includes('clearSecret'), false, '返回值不得回显密钥请求体')
  const stdin = JSON.parse(calls[0].stdin || '{}') as { asr?: { clearSecret?: boolean } }
  assert.equal(stdin.asr?.clearSecret, true)
})

test('设置 patch：设置页协议标签归一为 Python 规范值，快照再翻译回标签', async () => {
  const payload = snapshotPayload()
  payload.settings.asr.protocol = 'openai'
  const { runner, calls } = recordingRunner(() => jsonOutcome(payload))
  const result = await patchSettings(
    { asr: { protocol: 'OpenAI Whisper 兼容', baseUrl: 'https://asr.test/v1' } },
    { runner }
  )

  assert.equal(result.ok, true)
  const stdin = JSON.parse(calls[0].stdin || '{}') as { asr?: { protocol?: string } }
  assert.equal(stdin.asr?.protocol, 'openai', '界面标签必须翻译成规范值')
  assert.equal(result.snapshot?.asr.protocol, 'OpenAI Whisper 兼容', '快照应回填界面标签')
})

test('设置 patch：dirs.dataRoot 为空表示「不修改数据根」，不误发 reset', async () => {
  const { runner, calls } = recordingRunner(() => jsonOutcome(snapshotPayload()))
  const result = await patchSettings({ dirs: { download: '', dataRoot: '' } }, { runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'empty-patch', '空字段不应触发 Python 写入')
  assert.equal(calls.length, 0)

  const downloadOnly = await patchSettings(
    { dirs: { download: 'D:/downloads', dataRoot: '' } },
    { runner }
  )
  assert.equal(downloadOnly.ok, true)
  const stdin = JSON.parse(calls[0].stdin || '{}') as {
    dirs?: { download?: string; dataRoot?: string }
    dataRoot?: { reset?: boolean; path?: string }
  }
  assert.equal(stdin.dirs?.download, 'D:/downloads')
  assert.equal(stdin.dataRoot, undefined, '空 dataRoot 不得变成 reset=true')
})

test('设置 patch：dataRoot.reset 走独立字段，不误带 path', async () => {
  const payload: PatchFixture = snapshotPayload()
  payload.changed = ['dataRoot.path']
  payload.dataRootOperation = {
    path: 'D:/program-root',
    reset: true,
    migrate: false,
    detail: '已切回程序目录'
  }
  const { runner, calls } = recordingRunner(() => jsonOutcome(payload))
  const result = await patchSettings({ dataRoot: { reset: true } }, { runner })

  assert.equal(result.ok, true)
  assert.deepEqual(result.changed, ['dirs.dataRoot'])
  assert.deepEqual(result.dataRootOperation, {
    path: 'D:/program-root',
    reset: true,
    migrate: false,
    detail: '已切回程序目录'
  })
  const stdin = JSON.parse(calls[0].stdin || '{}') as { dataRoot?: { reset?: boolean; path?: string } }
  assert.equal(stdin.dataRoot?.reset, true)
  assert.equal(stdin.dataRoot?.path, undefined)
})

test('设置 patch：dirs.dataRoot 翻译为 dataRoot.path；changed 映射回设置页字段', async () => {
  const payload: PatchFixture = snapshotPayload()
  payload.settings.dataRoot.current = 'D:/new-root'
  payload.settings.dataRoot.isDefault = false
  payload.changed = ['dirs.download', 'dataRoot.path']
  const { runner, calls } = recordingRunner(() => jsonOutcome(payload))
  const result = await patchSettings(
    { dirs: { download: 'D:/new-downloads', dataRoot: 'D:/new-root' } },
    { runner }
  )

  assert.equal(result.ok, true)
  assert.deepEqual(result.changed, ['dirs.download', 'dirs.dataRoot'])
  const stdin = JSON.parse(calls[0].stdin || '{}') as {
    dirs?: { download?: string; dataRoot?: string }
    dataRoot?: { path?: string }
  }
  assert.equal(stdin.dirs?.download, 'D:/new-downloads')
  assert.equal(stdin.dirs?.dataRoot, undefined, 'Python 的 dirs 分区没有 dataRoot')
  assert.equal(stdin.dataRoot?.path, 'D:/new-root')
})

test('设置 test：草稿只允许与 target 同名的分区，避免把目录/数据根写进测试', async () => {
  const { runner, calls } = recordingRunner(() => jsonOutcome({ ok: true, passed: true }))
  const result = await testSettings(
    { target: 'ai', draft: { ai: { textModel: 'glm-x' }, dirs: { download: 'D:/x' } } },
    { runner }
  )

  assert.equal(result.ok, false)
  assert.equal(result.code, 'invalid-patch')
  assert.equal(calls.length, 0, '非法测试草稿不得启动 Python')
})

test('设置 patch：非零退出码 → python-exit，即使 stdout 写了 ok=true 也不认', async () => {
  const secret = 'sk-failing-secret-0001'
  const { runner } = recordingRunner(() =>
    outcome({
      code: 3,
      stdout: JSON.stringify(snapshotPayload()),
      stderr: 'trace: write failed for key=' + secret
    })
  )
  const result = await patchSettings({ ai: { key: secret } }, { runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-exit')
  assert.match(result.error || '', /退出码 3/)
  assert.equal(result.error?.includes(secret), false, '异常文本必须脱敏')
  assert.equal(result.snapshot, undefined, '失败时不得返回快照')
})

test('设置 patch：非零退出但有 ok=false 信封 → python-rejected，保留 code / field', async () => {
  const { runner } = recordingRunner(() =>
    outcome({
      code: 1,
      stdout: JSON.stringify({
        ok: false,
        command: 'patch',
        error: { code: 'unknown_field', message: '不支持的字段：ai.notAMigratedField', field: 'ai.notAMigratedField' }
      })
    })
  )
  const result = await patchSettings({ ai: { textModel: 'glm-x' } }, { runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-rejected')
  assert.equal(result.pythonCode, 'unknown_field')
  assert.equal(result.field, 'ai.notAMigratedField')
  assert.match(result.error || '', /不支持的字段/)
  assert.equal(result.error?.includes('退出码'), false)
})

test('设置 patch：超时 → python-timeout，且不返回快照', async () => {
  const { runner } = recordingRunner(() =>
    outcome({ code: null, timedOut: true, stderr: 'still running' })
  )
  const result = await patchSettings({ dirs: { download: 'D:/x' } }, { runner, timeoutMs: 7000 })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-timeout')
  assert.match(result.error || '', /7000 ms/)
  assert.equal(result.snapshot, undefined)
})

test('设置 patch：空补丁 / 未知字段 → 本地拒绝，不启动 Python', async () => {
  const { runner, calls } = recordingRunner(() => jsonOutcome(snapshotPayload()))

  const empty = await patchSettings({ ai: {} }, { runner })
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'empty-patch')

  const unknown = await patchSettings(
    { ai: { notAMigratedField: 'x' } } as unknown as Parameters<typeof patchSettings>[0],
    { runner }
  )
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'invalid-patch')
  assert.match(unknown.error || '', /ai\.notAMigratedField/)
  assert.equal(calls.length, 0, '本地校验失败不得调用 Python')
})

test('设置 patch：保存成功但无快照 → 自动回读一次，仍失败则 ok=true + warning', async () => {
  let call = 0
  const { runner, calls } = recordingRunner(() => {
    call += 1
    return call === 1 ? jsonOutcome({ ok: true }) : outcome({ code: 1, stderr: 'read failed' })
  })
  const result = await patchSettings({ dirs: { download: 'D:/new' } }, { runner })

  assert.equal(result.ok, true, 'Python 已确认保存成功')
  assert.equal(calls.length, 2, '缺少快照时应回读一次')
  assert.deepEqual([...calls[1].args], ['settings', 'get', '--json'])
  assert.match(result.warning || '', /重新读取失败/)
})

test('设置 test：--target + 草稿 stdin，只有 passed=true 才算通过', async () => {
  const secret = 'sk-test-draft-abc-123'
  const { runner, calls } = recordingRunner(() =>
    jsonOutcome({
      ok: true,
      command: 'test',
      target: 'ai',
      passed: true,
      detail: '收到请只回复两个字：正常',
      secret: 'provided',
      fields: ['ai.baseUrl', 'ai.textModel'],
      restartRequired: false
    })
  )
  const result = await testSettings({ target: 'ai', draft: { ai: { key: secret } } }, { runner })

  assert.equal(result.ok, true)
  assert.equal(result.target, 'ai')
  assert.equal(result.message, '收到请只回复两个字：正常')
  assert.equal(result.secretState, 'provided')
  assert.deepEqual(result.fields, ['ai.baseUrl', 'ai.textModel'])
  assert.deepEqual([...calls[0].args], ['settings', 'test', '--target', 'ai', '--stdin', '--json'])
  assert.equal(calls[0].args.some((arg) => arg.includes(secret)), false, '测试草稿密钥不得进 argv')
  const stdin = JSON.parse(calls[0].stdin || '{}') as { ai?: { secret?: string; key?: string } }
  assert.equal(stdin.ai?.secret, secret, '设置页 key 应翻译为 Python secret')
  assert.equal(stdin.ai?.key, undefined)
})

test('设置 test：ok=true 但 passed=false → 不伪报成功，code=test-failed', async () => {
  const secret = 'sk-probe-failed-secret-99'
  const payload = {
    ok: true,
    command: 'test',
    target: 'asr',
    passed: false,
    detail: `鉴权失败：${secret}`,
    secret: 'provided',
    fields: ['asr.baseUrl', 'asr.model'],
    restartRequired: false
  }
  const { runner } = recordingRunner(() => jsonOutcome(payload))
  const result = await testSettings({ target: 'asr', draft: { asr: { key: secret } } }, { runner })

  assert.equal(result.ok, false, 'passed=false 时不得返回成功')
  assert.equal(result.code, 'test-failed')
  assert.match(result.message, /鉴权失败/)
  assert.equal(result.message.includes(secret), false, '失败详情必须脱敏')
  assert.equal(result.detail?.includes(secret), false)
  assert.equal(result.error, result.message)
})

test('设置 test：ok=false → python-rejected，message 与 detail 不带明文', async () => {
  const secret = 'sk-rejected-test-5566'
  const { runner } = recordingRunner(() =>
    jsonOutcome({
      ok: false,
      command: 'test',
      error: { code: 'invalid_value', message: `鉴权失败：${secret}`, field: 'asr.baseUrl' }
    })
  )
  const result = await testSettings({ target: 'asr', draft: { asr: { key: secret } } }, { runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-rejected')
  assert.equal(result.pythonCode, 'invalid_value')
  assert.equal(result.field, 'asr.baseUrl')
  assert.equal(result.message.includes(secret), false)
  assert.equal(result.detail?.includes(secret), false)
})

test('设置 test：非法 target → 本地拒绝，不启动 Python', async () => {
  const { runner, calls } = recordingRunner(() => jsonOutcome({ ok: true }))
  const result = await testSettings({ target: 'tts' as never }, { runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'invalid-target')
  assert.equal(calls.length, 0)
})

test('Python 调用器：真实子进程超时会杀进程并返回 timedOut', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-python-cli-'))
  try {
    const entry = path.join(dir, 'sleep-cli.cjs')
    fs.writeFileSync(
      entry,
      'setTimeout(() => { process.stdout.write(JSON.stringify({ ok: true })) }, 4000)\n',
      'utf8'
    )
    const runner = createPythonCliRunner({
      root: dir,
      executable: process.execPath,
      entry,
      timeoutMs: 250
    })

    const started = Date.now()
    const result = await runner({ args: ['settings', 'get', '--json'] })
    const elapsed = Date.now() - started

    assert.equal(result.timedOut, true)
    assert.ok(elapsed < 3000, `超时应在 250ms 左右返回，实际 ${elapsed}ms`)
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      /* Windows 上子进程刚退出时可能短暂占用目录，忽略清理失败 */
    }
  }
})

// ============================================================
// D. 目录选择：取消 / 选中都不写配置
// ============================================================

type AnyFeatureHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>

function featureHandler(handlers: FeatureIpcHandlers, channel: IpcChannel): AnyFeatureHandler {
  const handler = handlers[channel]
  assert.equal(typeof handler, 'function', `功能处理器缺少通道 ${channel}`)
  return handler as AnyFeatureHandler
}

test('settings:pickDirectory 取消 → canceled，且不调用读取 / 写入', async () => {
  let patchCalls = 0
  let getCalls = 0
  const handlers = createSettingsHandlers({
    chooseDirectory: async () => ({ ok: true, canceled: true }),
    patchSettings: async () => {
      patchCalls += 1
      return { ok: true }
    },
    getSettings: async () => {
      getCalls += 1
      return { ok: true }
    }
  })

  const result = (await featureHandler(handlers, IPC_CHANNELS.settingsPickDirectory)(
    {},
    {}
  )) as PickDirectoryResult

  assert.deepEqual(result, { ok: true, canceled: true })
  assert.equal(patchCalls, 0, '取消不得写配置')
  assert.equal(getCalls, 0, '取消不触发任何设置读写')
})

test('settings:pickDirectory 选中 → 只回传路径，落盘仍由 settings:patch 显式触发', async () => {
  let patchCalls = 0
  const handlers = createSettingsHandlers({
    chooseDirectory: async () => ({ ok: true, path: 'D:/chosen-dir' }),
    patchSettings: async () => {
      patchCalls += 1
      return { ok: true }
    }
  })

  const result = (await featureHandler(handlers, IPC_CHANNELS.settingsPickDirectory)({}, {
    title: '选择下载目录'
  })) as PickDirectoryResult

  assert.equal(result.ok, true)
  assert.equal(result.path, 'D:/chosen-dir')
  assert.equal(result.canceled, undefined)
  assert.equal(patchCalls, 0, '选目录本身不得修改配置')
})

test('settings 处理器把服务失败原样透出（不吞错误、不伪造成功）', async () => {
  const handlers = createSettingsHandlers({
    getSettings: async () => ({
      ok: false,
      code: 'python-not-configured',
      error: '未配置 Python 根目录：请设置 VT_PYTHON_ROOT。'
    })
  })

  const result = (await featureHandler(handlers, IPC_CHANNELS.settingsGet)({})) as {
    ok: boolean
    code?: string
    error?: string
  }

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-not-configured')
  assert.match(result.error || '', /VT_PYTHON_ROOT/)
})

// ============================================================
// E. status 服务（fake runner）
// ============================================================

/** 与 docs/round1/status.json 同形的 Python status --json 成功信封。 */
const STATUS_FIXTURE = {
  ok: true,
  version: '1.0.0',
  app_root: 'D:/app-root',
  data_root: 'D:/data-root',
  data_dir: 'D:/data-root/data',
  python: 'D:/app-root/tools/python/python.exe',
  tools_dir: 'D:/app-root/tools',
  ffmpeg: 'ffmpeg.exe',
  ffprobe: 'ffprobe.exe',
  yt_dlp: '缺失（首次用时自动下载）',
  deno: 'deno.exe',
  tools_files: ['ffmpeg.exe', 'ffprobe.exe', 'yt-dlp.exe'],
  ai: {
    configured: true,
    base_url: 'https://example.test/v1',
    model: 'qwen-max',
    vision_model: 'qwen-vl',
    asr: {
      mode: 'local',
      base_url: '',
      model: 'whisper-local',
      ready: true
    }
  },
  features: [
    { id: 'download', title: '视频下载', available: true, detail: 'core.download.job' },
    { id: 'broken', title: '损坏功能', available: false, detail: '缺少模块 broken.mod' }
  ]
}

test('status:get 走固定参数 status --json，DTO 明确 probe=find_spec', async () => {
  const { runner, calls } = recordingRunner(() => jsonOutcome(STATUS_FIXTURE))
  const result = await getStatus({ runner })

  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.deepEqual([...calls[0].args], ['status', '--json'], '不追加 --ping，不发起真实 AI 请求')
  assert.equal(calls[0].args.includes('--ping'), false)
  assert.equal(calls[0].stdin, undefined)

  assert.equal(result.status?.probe, STATUS_PROBE, 'DTO 必须明确 probe=find_spec')
  assert.equal(result.status?.version, '1.0.0')
  assert.equal(result.status?.appRoot, 'D:/app-root')
  assert.equal(result.status?.dataRoot, 'D:/data-root')
  assert.equal(result.status?.ai.baseUrl, 'https://example.test/v1')
  assert.equal(result.status?.ai.asr.mode, 'local')
  assert.equal(result.status?.ai.asr.ready, true)
  assert.equal(result.status?.ffmpeg.available, true)
  assert.equal(result.status?.ffprobe.available, true)
  assert.equal(result.status?.ytDlp.available, false, '「缺失…」必须判定为不可用')
  assert.equal(result.status?.deno.available, true)
  assert.deepEqual(result.status?.toolsFiles, ['ffmpeg.exe', 'ffprobe.exe', 'yt-dlp.exe'])
  assert.deepEqual(result.status?.features, [
    { id: 'download', title: '视频下载', available: true, detail: 'core.download.job' },
    { id: 'broken', title: '损坏功能', available: false, detail: '缺少模块 broken.mod' }
  ])
})

test('status:get 超时 → python-timeout，不返回快照', async () => {
  const { runner, calls } = recordingRunner(() =>
    outcome({ code: null, timedOut: true, stderr: 'still running' })
  )
  const result = await getStatus({ runner, timeoutMs: 9000 })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-timeout')
  assert.match(result.error || '', /9000 ms/)
  assert.equal(result.status, undefined)
  assert.equal(calls[0].timeoutMs, 9000)
})

test('status:get 非零退出 → python-exit，即使 stdout 有 JSON 也不认', async () => {
  const { runner } = recordingRunner(() =>
    outcome({ code: 2, stdout: JSON.stringify(STATUS_FIXTURE), stderr: 'boom' })
  )
  const result = await getStatus({ runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-exit')
  assert.match(result.error || '', /退出码 2/)
  assert.equal(result.status, undefined)
})

test('status:get 坏 JSON → python-bad-json', async () => {
  const { runner } = recordingRunner(() => outcome({ code: 0, stdout: 'this is not json' }))
  const result = await getStatus({ runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-bad-json')
})

test('status:get ok=false 信封 → python-rejected，保留可读原因', async () => {
  const { runner } = recordingRunner(() =>
    outcome({ code: 1, stdout: JSON.stringify({ ok: false, error: 'AI 配置不可用' }) })
  )
  const result = await getStatus({ runner })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'python-rejected')
  assert.match(result.error || '', /AI 配置不可用/)
})

// ============================================================
// F. info 服务（fake runner + 本地临时文件）
// ============================================================

function tempMedia(name = 'ep01.mp4'): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-info-'))
  const file = path.join(dir, name)
  fs.writeFileSync(file, 'fixture', 'utf8')
  return { dir, file }
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Windows 上文件可能短暂被占用，忽略清理失败 */
  }
}

function videoPayload(file: string) {
  return {
    ok: true,
    file,
    kind: 'video',
    duration_sec: 12.5,
    size_bytes: 345,
    format: 'mov,mp4,m4a,3gp,3g2,mj2',
    video: { codec: 'h264', width: 1920, height: 1080, fps: 30 },
    audio: { codec: 'aac', channels: 2, sample_rate: 48000 },
    n_streams: 2
  }
}

test('info:probe 走固定参数 info <path> --json，并归一化为类型化 DTO', async () => {
  const { dir, file } = tempMedia()
  try {
    const { runner, calls } = recordingRunner(() => jsonOutcome(videoPayload(file)))
    const result = await probeMedia(file, { runner })

    assert.equal(result.ok, true)
    assert.equal(calls.length, 1)
    assert.deepEqual([...calls[0].args], ['info', file, '--json'], '固定 argv 数组，无 shell 拼接')
    assert.equal(calls[0].stdin, undefined)

    assert.equal(result.info?.path, file)
    assert.equal(result.info?.kind, 'video')
    assert.equal(result.info?.format, 'mov,mp4,m4a,3gp,3g2,mj2')
    assert.equal(result.info?.durationSec, 12.5)
    assert.equal(result.info?.sizeBytes, 345)
    assert.deepEqual(result.info?.video, { codec: 'h264', width: 1920, height: 1080, fps: 30 })
    assert.deepEqual(result.info?.audio, { codec: 'aac', channels: 2, sampleRate: 48000 })
    assert.equal(result.info?.nStreams, 2)
    assert.equal(result.info?.nCues, null)
    assert.equal(result.info?.timeSpan, '')
    assert.equal(result.info?.nTranslated, null)
  } finally {
    cleanupDir(dir)
  }
})

test('info:probe 字幕文件：n_cues / time_span 归一化，视频音频为 null', async () => {
  const { dir, file } = tempMedia('ep01.srt')
  try {
    const payload = {
      ok: true,
      file,
      kind: 'subtitle',
      format: 'srt',
      n_cues: 142,
      time_span: '00:00:00.000 → 00:00:01.500',
      n_translated: 0
    }
    const { runner } = recordingRunner(() => jsonOutcome(payload))
    const result = await probeMedia(file, { runner })

    assert.equal(result.ok, true)
    assert.equal(result.info?.kind, 'subtitle')
    assert.equal(result.info?.nCues, 142)
    assert.equal(result.info?.timeSpan, '00:00:00.000 → 00:00:01.500')
    assert.equal(result.info?.nTranslated, 0)
    assert.equal(result.info?.video, null)
    assert.equal(result.info?.audio, null)
    assert.equal(result.info?.durationSec, null)
  } finally {
    cleanupDir(dir)
  }
})

test('info:probe 在调用 Python 前拒绝路径注入 / URL / 不存在 / 目录', async () => {
  const { dir, file } = tempMedia()
  try {
    const missing = path.join(dir, 'missing.mp4')
    const { runner, calls } = recordingRunner(() => jsonOutcome(videoPayload(file)))

    const cases: Array<[unknown, string, RegExp]> = [
      [123, 'invalid-path', /字符串/],
      ['', 'invalid-path', /不能为空/],
      ['relative-ep01.mp4', 'invalid-path', /绝对路径/],
      ['--out=evil', 'invalid-path', /不能以 - 开头|绝对路径/],
      ['C:relative.mp4', 'invalid-path', /绝对路径/],
      [file + '\n--out=evil', 'invalid-path', /控制字符/],
      ['https://example.test/ep01.mp4', 'url-not-allowed', /URL/],
      ['file:///D:/ep01.mp4', 'url-not-allowed', /URL/],
      [missing, 'file-not-found', /文件不存在/],
      [dir, 'not-a-file', /不是普通文件/]
    ]

    for (const [input, code, pattern] of cases) {
      const result = await probeMedia(input, { runner })
      assert.equal(result.ok, false, `应拒绝：${String(input)}`)
      assert.equal(result.code, code, `错误码应为 ${code}：${String(input)}`)
      assert.match(result.error || '', pattern)
      assert.equal(result.info, undefined)
    }
    assert.equal(calls.length, 0, '所有非法路径都必须在调用 Python 前拒绝')
  } finally {
    cleanupDir(dir)
  }
})

test('info:probe 的 Python 失败码：超时 / 非零退出 / 坏 JSON / ok=false 信封 / 缺字段', async () => {
  const { dir, file } = tempMedia()
  try {
    const timed = await probeMedia(file, {
      runner: async () => outcome({ code: null, timedOut: true }),
      timeoutMs: 8000
    })
    assert.equal(timed.ok, false)
    assert.equal(timed.code, 'python-timeout')
    assert.match(timed.error || '', /8000 ms/)

    const exited = await probeMedia(file, {
      runner: async () => outcome({ code: 3, stdout: '', stderr: 'boom' })
    })
    assert.equal(exited.ok, false)
    assert.equal(exited.code, 'python-exit')
    assert.match(exited.error || '', /退出码 3/)

    const badJson = await probeMedia(file, {
      runner: async () => outcome({ code: 0, stdout: 'not json' })
    })
    assert.equal(badJson.ok, false)
    assert.equal(badJson.code, 'python-bad-json')

    const rejected = await probeMedia(file, {
      runner: async () =>
        outcome({ code: 1, stdout: JSON.stringify({ ok: false, error: 'ffprobe 解析失败' }) })
    })
    assert.equal(rejected.ok, false)
    assert.equal(rejected.code, 'python-rejected')
    assert.match(rejected.error || '', /ffprobe 解析失败/)

    const contract = await probeMedia(file, {
      runner: async () => jsonOutcome({ ok: true })
    })
    assert.equal(contract.ok, false)
    assert.equal(contract.code, 'python-contract')
  } finally {
    cleanupDir(dir)
  }
})

test('validateMediaPath 纯函数口径：合法绝对文件通过，目录 / 相对 / URL 拒绝', () => {
  const { dir, file } = tempMedia()
  try {
    assert.deepEqual(validateMediaPath(file), { ok: true, path: file })
    assert.equal(validateMediaPath(dir).ok, false)
    assert.equal(validateMediaPath('relative.mp4').ok, false)
    assert.equal(validateMediaPath('https://example.test/a.mp4').ok, false)
  } finally {
    cleanupDir(dir)
  }
})

// ============================================================
// G. dialog 服务（假对话框，不弹真实窗口）
// ============================================================

test('dialog:pickMedia 取消只返回 canceled，不 probe、不写配置', async () => {
  const result = await pickMediaFile(
    {},
    { showOpen: async () => ({ canceled: true, filePaths: [] }) }
  )

  assert.deepEqual(result, { ok: true, canceled: true })
  assert.equal('path' in result, false, '取消不得携带路径')
  assert.equal('name' in result, false)
  assert.equal('kind' in result, false)
})

test('dialog:pickMedia 支持视频 / 音频 / SRT，选中只回传路径与类型', async () => {
  let seen: Electron.OpenDialogOptions | undefined
  const result = await pickMediaFile(
    { title: '选择字幕' },
    {
      showOpen: async (options) => {
        seen = options
        return { canceled: false, filePaths: ['D:/media/ep01.srt'] }
      }
    }
  )

  assert.equal(result.ok, true)
  assert.equal(result.canceled, undefined)
  assert.equal(result.path, 'D:/media/ep01.srt')
  assert.equal(result.name, 'ep01.srt')
  assert.equal(result.kind, 'subtitle')
  assert.deepEqual(seen?.properties, ['openFile'])
  assert.equal(seen?.title, '选择字幕')

  const extensions = (seen?.filters || []).flatMap((filter) => filter.extensions)
  for (const ext of ['mp4', 'mkv', 'mp3', 'wav', 'flac', 'srt']) {
    assert.ok(extensions.includes(ext), `过滤器应包含 ${ext}`)
  }
  assert.ok(
    (seen?.filters || []).some((filter) => filter.name.includes('SRT')),
    '应有独立的 SRT 字幕过滤器'
  )
})

test('classifyMediaFile：扩展名归类视频 / 音频 / 字幕，未知返回 null', () => {
  assert.equal(classifyMediaFile('EP01.MP4'), 'video')
  assert.equal(classifyMediaFile('track.flac'), 'audio')
  assert.equal(classifyMediaFile('sub.SRT'), 'subtitle')
  assert.equal(classifyMediaFile('notes.txt'), null)
  assert.equal(classifyMediaFile('no-extension'), null)
})

test('dialog:pickMedia 对话框异常 → dialog-failed，不伪报选中', async () => {
  const result = await pickMediaFile(
    {},
    {
      showOpen: async () => {
        throw new Error('dialog crashed')
      }
    }
  )

  assert.equal(result.ok, false)
  assert.equal(result.code, 'dialog-failed')
  assert.match(result.error || '', /dialog crashed/)
  assert.equal(result.path, undefined)
})

test('status / info / dialog 处理器只绑定各自通道，并原样透出服务结果', async () => {
  const probeCalls: string[] = []
  const status = createStatusHandlers({ getStatus: async () => ({ ok: true }) })
  const info = createInfoHandlers({
    probeMedia: async (file) => {
      probeCalls.push(file)
      return { ok: false, code: 'file-not-found', error: '文件不存在：' + file }
    }
  })
  const dialog = createDialogHandlers({ pickMedia: async () => ({ ok: true, canceled: true }) })

  assert.equal(
    ((await featureHandler(status, IPC_CHANNELS.statusGet)({})) as StatusGetResult).ok,
    true
  )
  const infoResult = (await featureHandler(info, IPC_CHANNELS.infoProbe)(
    {},
    'D:/media/missing.mp4'
  )) as MediaProbeResult
  assert.equal(infoResult.ok, false)
  assert.equal(infoResult.code, 'file-not-found')
  assert.deepEqual(probeCalls, ['D:/media/missing.mp4'], 'info 处理器只把路径交给 info 服务')
  assert.deepEqual(
    (await featureHandler(dialog, IPC_CHANNELS.pickMedia)({}, {})) as PickMediaResult,
    { ok: true, canceled: true }
  )
})

