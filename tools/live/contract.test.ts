// @version 4.26.1

/**
 * test:live:contract —— Round9 C-4 live 契约静态校验。
 *
 * 口径（docs/round9/live-adr.md 附录 A + 裁决修正 R-1/R-2/R-6）：
 * 1. 业务通道 4 处清单一致（IPC_CHANNELS / FEATURE_IPC_CHANNELS /
 *    PRELOAD_INVOKE_CHANNELS / IPC_CHANNEL_LIST）；
 * 2. live:state / live:cues / live:log 为独立平面，**不在** IpcEventContract；
 * 3. overlay:* 为悬浮窗独立窗口平面，不计业务通道；
 * 4. schema 可 JSON.parse：8 op + 8 事件 kind + Cue 字段齐全，与 TS 类型对齐。
 *
 * 运行：node --import tsx --test tools/live/contract.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  IPC_CHANNELS,
  IPC_CHANNEL_LIST,
  FEATURE_IPC_CHANNELS,
  PRELOAD_INVOKE_CHANNELS,
  IPC_EVENTS
} from '../../apps/desktop/src/shared/ipc-contract'
import {
  LIVE_INVOKE_CHANNEL,
  LIVE_EVENT_CHANNELS,
  OVERLAY_SEND_CHANNELS,
  OVERLAY_EVENT_CHANNELS,
  LIVE_EVENT_LIST,
  OVERLAY_CHANNEL_LIST
} from '../../apps/desktop/src/shared/live-contract'
import type { LiveOp } from '../../apps/desktop/src/shared/types'

const TS_ROOT = path.resolve(__dirname, '..', '..')
const SCHEMA_FILE = path.join(TS_ROOT, 'contracts', 'live-service.schema.json')
const TYPES_FILE = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'shared', 'types.ts')

const EXPECTED_OPS = [
  'live.start', 'live.stop', 'live.status', 'live.config.get',
  'live.config.set', 'live.switchSource', 'live.deps.install', 'live.quit'
] as const

const EXPECTED_EVENT_KINDS = [
  'started', 'cues', 'error', 'drop', 'config', 'source_switched',
  'deps_progress', 'stopped'
] as const

const EXPECTED_CUE_FIELDS = [
  'seq', 'main', 'sub', 'backend', 'degraded', 'fallback_from',
  'interim', 't0_ms', 'duration_ms', 'created'
] as const

test('1. schema 可解析：8 op + 8 事件 kind + Cue 10 字段齐全', () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'))
  const ops: string[] = schema.$defs.Op.enum
  const kinds: string[] = schema.$defs.EventKind.enum
  const cueProps = Object.keys(schema.$defs.Cue.properties)
  const cueRequired: string[] = schema.$defs.Cue.required

  assert.deepEqual([...ops].sort(), [...EXPECTED_OPS].sort(), 'schema Op 枚举必须是 8 op（含 live.deps.install）')
  assert.deepEqual([...kinds].sort(), [...EXPECTED_EVENT_KINDS].sort(), 'schema EventKind 必须是 8 种（含 deps_progress）')
  assert.equal(ops.length, 8)
  assert.equal(kinds.length, 8)
  assert.deepEqual([...cueProps].sort(), [...EXPECTED_CUE_FIELDS].sort(), 'Cue 字段集合不一致')
  assert.deepEqual([...cueRequired].sort(), [...EXPECTED_CUE_FIELDS].sort(), 'Cue required 必须覆盖全部字段')
})

test('2. TS LiveOp 联合与 schema Op 枚举逐字对齐', () => {
  // 编译期类型约束已保证 LiveOp 取值；运行期用源文本复核联合成员无漂移。
  const src = fs.readFileSync(TYPES_FILE, 'utf8')
  for (const op of EXPECTED_OPS) {
    assert.ok(src.includes(`'${op}'`), `LiveOp 缺少 ${op}`)
  }
  // 占位引用，避免类型导入被 tree-shake 误判（LiveOp 仅作类型断言锚点）。
  const _op: LiveOp = 'live.status'
  assert.ok(_op)
})

test('3. TS LiveCue 字段与 schema Cue 字段逐字对齐', () => {
  const src = fs.readFileSync(TYPES_FILE, 'utf8')
  const start = src.indexOf('export interface LiveCue {')
  const cueBlock = src.slice(start, src.indexOf('\n}', start) + 2)
  for (const field of EXPECTED_CUE_FIELDS) {
    assert.ok(new RegExp(`\\b${field}\\s*:`).test(cueBlock), `LiveCue 缺少字段 ${field}`)
  }
})

test('4. 业务通道：4 处清单一致且无重复（总数按 IPC_CHANNEL_LIST 计数）', () => {
  const fromChannels = Object.values(IPC_CHANNELS)
  const fromFeature = Object.values(FEATURE_IPC_CHANNELS).flat()
  const fromPreload = Object.values(PRELOAD_INVOKE_CHANNELS)
  const fromList = [...IPC_CHANNEL_LIST]
  const total = IPC_CHANNEL_LIST.length

  assert.equal(fromChannels.length, total, `IPC_CHANNELS 应为 ${total}，实测 ${fromChannels.length}`)
  assert.equal(fromFeature.length, total)
  assert.equal(fromPreload.length, total)
  assert.equal(fromList.length, total)

  const sorted = (arr: string[]) => [...arr].sort()
  assert.deepEqual(sorted(fromFeature), sorted(fromChannels), 'FEATURE_IPC_CHANNELS 与 IPC_CHANNELS 不一致')
  assert.deepEqual(sorted(fromPreload), sorted(fromChannels), 'PRELOAD_INVOKE_CHANNELS 与 IPC_CHANNELS 不一致')
  assert.deepEqual(sorted(fromList), sorted(fromChannels), 'IPC_CHANNEL_LIST 与 IPC_CHANNELS 不一致')

  assert.equal(new Set(fromChannels).size, total, '业务通道存在重复')
})

test('5. live:command 是唯一 live 业务 invoke 通道，归属 live 功能', () => {
  assert.equal(LIVE_INVOKE_CHANNEL, 'live:command')
  assert.ok(fromChannelsIncludes(IPC_CHANNELS, LIVE_INVOKE_CHANNEL))
  assert.deepEqual(FEATURE_IPC_CHANNELS.live, ['live:command'])
})

test('6. live:state / live:cues / live:log 不在 IpcEventContract（独立平面）', () => {
  const eventKeys = Object.keys(IPC_EVENTS)
  const eventValues = Object.values(IPC_EVENTS)
  for (const ch of Object.values(LIVE_EVENT_CHANNELS)) {
    assert.ok(!eventValues.includes(ch), `${ch} 不应进入 IpcEventContract 事件白名单`)
    assert.ok(!eventKeys.includes(ch))
  }
  assert.deepEqual([...LIVE_EVENT_LIST].sort(), [LIVE_EVENT_CHANNELS.state, LIVE_EVENT_CHANNELS.cues, LIVE_EVENT_CHANNELS.log].sort())
  // 三平面也不在业务 invoke 通道集合内。
  const business = new Set(Object.values(IPC_CHANNELS))
  for (const ch of Object.values(LIVE_EVENT_CHANNELS)) assert.ok(!business.has(ch), `${ch} 不计业务通道`)
})

test('7. overlay:* 为悬浮窗独立平面，不计业务通道、不进事件契约', () => {
  const overlayAll = [...Object.values(OVERLAY_SEND_CHANNELS), ...Object.values(OVERLAY_EVENT_CHANNELS)]
  assert.equal(overlayAll.length, 9) // send 8 + event 1（2026-12-11 增 resize-width / content-height / move-by）
  const business = new Set(Object.values(IPC_CHANNELS))
  const eventValues = Object.values(IPC_EVENTS)
  for (const ch of overlayAll) {
    assert.ok(!business.has(ch), `${ch} 不应计入业务 invoke 通道`)
    assert.ok(!eventValues.includes(ch), `${ch} 不应进入 IpcEventContract`)
  }
  assert.deepEqual([...OVERLAY_CHANNEL_LIST].sort(), [...overlayAll].sort())
})

test('8. 声纹扩展为 Stats 可选字段，旧 daemon 快照仍兼容', () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'))
  const stats = schema.$defs.Stats
  assert.ok(stats.properties.voiceprint, 'Stats 必须声明可选 voiceprint')
  assert.ok(!stats.required.includes('voiceprint'), 'voiceprint 不得进入 required')
  assert.ok(
    schema.$defs.LiveErrorCode.enum.includes('voiceprint-unavailable'),
    '错误码必须包含 voiceprint-unavailable'
  )
  const src = fs.readFileSync(TYPES_FILE, 'utf8')
  assert.ok(src.includes('export interface LiveVoiceprintStats'))
  assert.ok(src.includes("'voiceprint-unavailable'"))
  const daemonSrc = fs.readFileSync(
    path.join(TS_ROOT, 'apps', 'desktop', 'src', 'main', 'services', 'live-daemon.ts'),
    'utf8'
  )
  assert.ok(
    daemonSrc.includes("'voiceprint-unavailable'"),
    '主进程错误码白名单必须接受 voiceprint-unavailable'
  )
})

function fromChannelsIncludes(record: Record<string, string>, ch: string) {
  return Object.values(record).includes(ch)
}

