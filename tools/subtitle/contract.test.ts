/**
 * test:subtitle:contract —— 字幕服务契约与 4/21/10 基线静态校验。
 * 不启动 Python 业务操作；只跑官方 jsonschema 校验脚本 + TS 常量/清单对齐。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { PYTHON_EXE, TS_ROOT } from './lib/harness.mjs'
import {
  SUBTITLE_MAX_STDOUT_BYTES,
  SUBTITLE_OP_TIMEOUT_MS
} from '../../apps/desktop/src/main/services/subtitle-python'
import { IPC_CHANNELS, FEATURE_IPC_CHANNELS } from '../../apps/desktop/src/shared/ipc-contract'
import { LEGACY_CALIB_MODES } from '../../apps/desktop/src/shared/calib-modes'

const SCHEMA = path.join(TS_ROOT, 'contracts', 'subtitle-service.schema.json')
const CASES = path.join(TS_ROOT, 'docs', 'round4', 'probes', 'contract-cases.json')
const VALIDATOR = path.join(TS_ROOT, 'docs', 'round4', 'probes', 'validate_contract.py')
const SETTINGS_MANIFEST = path.join(
  TS_ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features', 'settings', 'feature.json'
)
const SETTINGS_GROUPS = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features', 'settings', 'groups')
const LEGACY_SECTIONS = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'features', 'settings', 'legacy', 'LegacySections.tsx')

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

test('subtitle schema：42 defs / 17 valid / 11 invalid，官方校验脚本无失败', () => {
  const schema = readJson(SCHEMA)
  const cases = readJson(CASES)
  assert.equal(Object.keys(schema.$defs || {}).length, 42)
  assert.equal(cases.valid.length, 17)
  assert.equal(cases.invalid.length, 11)

  const result = spawnSync(PYTHON_EXE, [VALIDATOR], {
    cwd: TS_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  assert.equal(result.status, 0, result.stderr.slice(-500))
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.valid, 17)
  assert.equal(report.invalid, 11)
  assert.deepEqual(report.failures, [])
})

test('TS 适配器常量与 schema 对齐：32 MiB / 五类操作超时 / response-too-large', () => {
  const schema = readJson(SCHEMA)
  const defs = schema.$defs || {}
  const timeout = defs.TimeoutMs
  assert.ok(timeout, 'schema 缺少 TimeoutMs')

  assert.equal(SUBTITLE_MAX_STDOUT_BYTES, 32 * 1024 * 1024)
  assert.ok(String(schema.description || '').includes('32 MiB'))
  assert.ok(JSON.stringify(schema).includes('"response-too-large"'))

  assert.deepEqual(Object.keys(SUBTITLE_OP_TIMEOUT_MS).sort(), [
    'calibrate',
    'calibrate-ai',
    'compose',
    'transcribe',
    'translate'
  ])
  for (const [op, value] of Object.entries(SUBTITLE_OP_TIMEOUT_MS)) {
    assert.equal(typeof value, 'number')
    assert.ok(value >= 0 && value <= timeout.maximum, `${op} timeout=${value}`)
  }
  assert.ok(SUBTITLE_OP_TIMEOUT_MS.calibrate > 0, 'calibrate 必须有硬超时')
})

test('IPC 契约：38 个业务通道，每个通道恰好归属一个功能', () => {
  const channels = Object.values(IPC_CHANNELS)
  assert.equal(channels.length, 38)
  assert.equal(new Set(channels).size, 38)
  const owned = Object.values(FEATURE_IPC_CHANNELS).flat()
  assert.equal(owned.length, 38)
  assert.deepEqual([...owned].sort(), [...channels].sort())
  assert.equal(new Set(owned).size, 38)
})

test('设置基线：4 组 / 21 字段 / 10 卡（静态清单）', () => {
  const manifest = readJson(SETTINGS_MANIFEST)
  assert.equal(manifest.settings.length, 21)
  assert.equal(new Set(manifest.settings).size, 21)

  const groupFiles = fs.readdirSync(SETTINGS_GROUPS).filter((name) => name.endsWith('.json'))
  assert.equal(groupFiles.length, 4)
  const groups = groupFiles
    .map((name) => readJson(path.join(SETTINGS_GROUPS, name)))
    .flatMap((fragment) => fragment.groups || [])
  assert.deepEqual(groups.map((group: any) => group.id).sort(), ['ai', 'asr', 'calib', 'dirs'])

  const fields = groups.flatMap((group) => group.fields || [])
  assert.equal(fields.length, 21)
  assert.deepEqual(fields.map((field) => field.key).sort(), [...manifest.settings].sort())

  const legacy = fs.readFileSync(LEGACY_SECTIONS, 'utf8')
  const sectionComponents = [...legacy.matchAll(/<([A-Za-z]+Section)\b/g)].map((match) => match[1])
  assert.equal(sectionComponents.length, 6, `legacy 卡片数=${sectionComponents.length}`)
  assert.equal(groups.length + sectionComponents.length, 10)
})

test('TS 第二引擎已退役：旧服务文件与 calib-terms 资产不存在', () => {
  const retired = ['calibrate.ts', 'calib-ai.ts', 'calib-data.ts', 'translate.ts', 'transcribe.ts']
  for (const name of retired) {
    const file = path.join(TS_ROOT, 'apps', 'desktop', 'src', 'main', 'services', name)
    assert.equal(fs.existsSync(file), false, `退役文件仍在：${name}`)
  }
  assert.equal(
    fs.existsSync(path.join(TS_ROOT, 'apps', 'desktop', 'src', 'main', 'data', 'calib-terms.json')),
    false,
    'TS 侧 calib-terms.json 不应再存在'
  )
})

test('字幕业务 handler 不再引用旧 TS 引擎或术语表', () => {
  const handlers = ['calib.ts', 'translate.ts', 'transcribe.ts', 'compose.ts']
  for (const name of handlers) {
    const text = fs.readFileSync(path.join(TS_ROOT, 'apps', 'desktop', 'src', 'main', 'ipc', 'features', name), 'utf8')
    assert.doesNotMatch(text, /(?:calibrate|calib-data|calib-ai|translate|transcribe)['"]/)
    assert.doesNotMatch(text, /calib-terms|processBuffer|runCalibrate|translateCues|transcribeFile/)
  }
})

test('calib:modes 只来自 shared 展示目录：12 项且顺序固定', () => {
  assert.equal(LEGACY_CALIB_MODES.length, 12)
  assert.deepEqual(
    LEGACY_CALIB_MODES.map((mode) => mode.key),
    ['bi', 'ja', 'jpe', 'ko', 'ak', 'akko', 'endo', 'zho', 'pgr', 'pgren', 'wwoc', 'react']
  )
  assert.deepEqual(
    LEGACY_CALIB_MODES.map((mode) => mode.flag),
    ['', '--ja', '--jpe', '--ko', '--ak', '--akko', '--endo', '--zho', '--pgr', '--pgren', '--wwoc', '--react']
  )
})
