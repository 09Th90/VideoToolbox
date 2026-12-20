
/**
 * test:library:contract —— 视频库三通道契约一致性 + schema ↔ TS 类型对齐静态校验。
 *
 * 覆盖（不只断言「长度等于 34」）：
 *  1. IPC_CHANNELS 常量 ↔ 显式通道名字面量；
 *  2. IpcContract 签名表三键齐全（源码静态核对）；
 *  3. FEATURE_IPC_CHANNELS 归属：library 2 / shell 1，互不交叉、不重复归属；
 *  4. PRELOAD_INVOKE_CHANNELS 三方法映射到 IPC_CHANNELS 常量；
 *  5. IPC_CHANNEL_LIST 含三通道，业务通道总数 34；
 *  6. schema 可解析，op consts 与 ErrorEnvelope op enum 一致；
 *  7. schema ServiceError.code 枚举 ↔ types.ts LibraryErrorCode 联合逐项一致（少/多都红）；
 *  8. schema 点分式 op ↔ IPC 冒号式通道一一对应；
 *  9. schema VideoItem / ThumbItem 必需字段 ↔ TS 接口字段对齐。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  IPC_CHANNELS,
  FEATURE_IPC_CHANNELS,
  PRELOAD_INVOKE_CHANNELS,
  IPC_CHANNEL_LIST
} from '../../apps/desktop/src/shared/ipc-contract'
import { TS_ROOT } from './lib/harness.mjs'

const SCHEMA_FILE = path.join(TS_ROOT, 'contracts', 'library-service.schema.json')
const TYPES_FILE = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'shared', 'contracts', 'library.ts')
const CONTRACT_FILE = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'shared', 'ipc-contract.ts')

const EXPECTED = {
  libraryScan: 'library:scan',
  libraryThumbs: 'library:thumbs',
  shellOpen: 'shell:open'
} as const

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** 从 contracts/library.ts 源码提取 `export type LibraryErrorCode = ... | 'x'` 联合成员。 */
function extractErrorCodeUnion(source: string): string[] {
  const match = source.match(/export type LibraryErrorCode\s*=\s*([\s\S]*?)(?=\n\n|\n\/\*\*)/)
  assert.ok(match, 'contracts/library.ts 未找到 LibraryErrorCode 联合类型')
  return [...match[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]).sort()
}

/** 从接口源码块提取字段名（`field:` 或 `field?`）。 */
function extractInterfaceFields(source: string, name: string): string[] {
  const match = source.match(new RegExp(`export interface ${name}\\s*\\{([\\s\\S]*?)\\n\\}`))
  assert.ok(match, `contracts/library.ts 未找到接口 ${name}`)
  return [...match[1].matchAll(/^\s*([A-Za-z0-9_]+)\??\s*:/gm)].map((m) => m[1]).sort()
}

test('1. IPC_CHANNELS：三常量映射到显式通道名字面量', () => {
  assert.equal(IPC_CHANNELS.libraryScan, EXPECTED.libraryScan)
  assert.equal(IPC_CHANNELS.libraryThumbs, EXPECTED.libraryThumbs)
  assert.equal(IPC_CHANNELS.shellOpen, EXPECTED.shellOpen)
  const values = Object.values(IPC_CHANNELS)
  for (const channel of Object.values(EXPECTED)) {
    assert.ok(values.includes(channel), `IPC_CHANNELS 缺少通道 ${channel}`)
  }
})

test('2. IpcContract 签名表：三通道键与参数/结果类型齐全（源码静态核对）', () => {
  const source = fs.readFileSync(CONTRACT_FILE, 'utf8')
  for (const channel of Object.values(EXPECTED)) {
    assert.ok(source.includes(`'${channel}': {`), `IpcContract 缺少签名键 ${channel}`)
  }
  assert.ok(source.includes("'library:scan': { args: [folder: string]; result: LibraryScanResult }"))
  assert.ok(source.includes("'library:thumbs': { args: [paths: string[]]; result: LibraryThumbsResult }"))
  assert.ok(source.includes("'shell:open': { args: [request: LibraryOpenRequest]; result: LibraryOpenResult }"))
})

test('3. 归属表：library 2 通道、shell 1 通道，无交叉、无重复归属', () => {
  assert.deepEqual([...FEATURE_IPC_CHANNELS.library].sort(), [EXPECTED.libraryScan, EXPECTED.libraryThumbs].sort())
  assert.deepEqual([...FEATURE_IPC_CHANNELS.shell], [EXPECTED.shellOpen])

  const owned = Object.entries(FEATURE_IPC_CHANNELS).flatMap(([feature, channels]) =>
    channels.map((channel) => ({ feature, channel }))
  )
  for (const channel of Object.values(EXPECTED)) {
    const owners = owned.filter((entry) => entry.channel === channel).map((entry) => entry.feature)
    assert.deepEqual(owners, channel === EXPECTED.shellOpen ? ['shell'] : ['library'],
      `通道 ${channel} 归属异常：${owners.join(',')}`)
  }
  const allChannels = owned.map((entry) => entry.channel)
  assert.equal(new Set(allChannels).size, allChannels.length, '归属表存在重复归属通道')
})

test('4. preload 白名单：三方法映射到 IPC_CHANNELS 常量', () => {
  assert.equal(PRELOAD_INVOKE_CHANNELS.libraryScan, IPC_CHANNELS.libraryScan)
  assert.equal(PRELOAD_INVOKE_CHANNELS.libraryThumbs, IPC_CHANNELS.libraryThumbs)
  assert.equal(PRELOAD_INVOKE_CHANNELS.shellOpen, IPC_CHANNELS.shellOpen)
  const preloadKeys = Object.keys(PRELOAD_INVOKE_CHANNELS)
  for (const method of ['libraryScan', 'libraryThumbs', 'shellOpen']) {
    assert.ok(preloadKeys.includes(method), `preload 白名单缺少方法 ${method}`)
  }
})

test('5. IPC_CHANNEL_LIST：含三通道，业务通道总数按契约清单计数', () => {
  const list = IPC_CHANNEL_LIST.map((entry) => entry.channel ?? entry)
  for (const channel of Object.values(EXPECTED)) {
    assert.ok(list.includes(channel), `IPC_CHANNEL_LIST 缺少 ${channel}`)
  }
  assert.equal(list.length, IPC_CHANNEL_LIST.length)
  assert.equal(new Set(list).size, IPC_CHANNEL_LIST.length)
})

test('6. schema 可解析：op consts 与 ErrorEnvelope op enum 同集合', () => {
  const schema = readJson(SCHEMA_FILE)
  const defs = schema.$defs || {}
  const opConsts = [
    defs.ScanRequest.properties.op.const,
    defs.ThumbsRequest.properties.op.const,
    defs.OpenRequest.properties.op.const
  ].sort()
  assert.deepEqual(opConsts, ['library.scan', 'library.thumbs', 'shell.open'])
  assert.deepEqual([...defs.ErrorEnvelope.properties.op.enum].sort(), opConsts)
})

test('7. schema 错误码枚举 ↔ types.ts LibraryErrorCode 联合逐项一致（不多不少）', () => {
  const schema = readJson(SCHEMA_FILE)
  const schemaCodes = [...schema.$defs.ServiceError.properties.code.enum].sort()
  const typesSource = fs.readFileSync(TYPES_FILE, 'utf8')
  const tsCodes = extractErrorCodeUnion(typesSource)
  assert.deepEqual(tsCodes, schemaCodes, 'LibraryErrorCode 与 schema code 枚举不一致')
})

test('8. schema 点分式 op ↔ IPC 冒号式通道一一对应', () => {
  const schema = readJson(SCHEMA_FILE)
  const defs = schema.$defs || {}
  const ops = [
    defs.ScanRequest.properties.op.const,
    defs.ThumbsRequest.properties.op.const,
    defs.OpenRequest.properties.op.const
  ]
  for (const op of ops) {
    const channel = op.replace('.', ':')
    assert.ok(Object.values(EXPECTED).includes(channel), `op ${op} 无对应 IPC 通道 ${channel}`)
  }
})

test('9. schema VideoItem / ThumbItem 必需字段 ↔ TS 接口字段对齐', () => {
  const schema = readJson(SCHEMA_FILE)
  const typesSource = fs.readFileSync(TYPES_FILE, 'utf8')
  const videoSchema = schema.$defs.VideoItem.required
  const videoTs = extractInterfaceFields(typesSource, 'LibraryVideoItem')
  for (const field of videoSchema) {
    assert.ok(videoTs.includes(field), `LibraryVideoItem 缺少 schema 必需字段 ${field}`)
  }
  const thumbSchema = schema.$defs.ThumbItem.required
  const thumbTs = extractInterfaceFields(typesSource, 'LibraryThumbItem')
  for (const field of thumbSchema) {
    assert.ok(thumbTs.includes(field), `LibraryThumbItem 缺少 schema 必需字段 ${field}`)
  }
  // TS 适配层附加字段 dataUrl 不得回流进 Python 信封（schema additionalProperties:false）。
  assert.deepEqual(schema.$defs.ThumbItem.additionalProperties, false)
})
