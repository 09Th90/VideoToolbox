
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
import { IPC_CHANNEL_LIST, FEATURE_IPC_CHANNELS } from '../../apps/desktop/src/shared/ipc-contract'
import { CALIB_MODES } from '../../apps/desktop/src/shared/calib-modes'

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

test('IPC 契约：业务通道按 IPC_CHANNEL_LIST 计数，每个通道恰好归属一个功能', () => {
  const channels = [...IPC_CHANNEL_LIST]
  assert.equal(channels.length, IPC_CHANNEL_LIST.length)
  assert.equal(new Set(channels).size, channels.length)
  const owned = Object.values(FEATURE_IPC_CHANNELS).flat()
  assert.equal(owned.length, channels.length)
  assert.deepEqual([...owned].sort(), [...channels].sort())
  assert.equal(new Set(owned).size, channels.length)
})

test('设置基线：清单与分组一致，旧 28 字段全部保留（可增长）', () => {
  const manifest = readJson(SETTINGS_MANIFEST)
  assert.equal(new Set(manifest.settings).size, manifest.settings.length, '清单内字段键重复')

  const groupFiles = fs.readdirSync(SETTINGS_GROUPS).filter((name) => name.endsWith('.json'))
  const groups = groupFiles
    .map((name) => readJson(path.join(SETTINGS_GROUPS, name)))
    .flatMap((fragment) => fragment.groups || [])

  // 首版六个分组是冻结契约，新增分组（如 appearance）只能追加，不能改名或删除。
  const groupIds = groups.map((group: any) => group.id)
  for (const id of ['ai', 'asr', 'calib', 'dirs', 'translate', 'ui']) {
    assert.ok(groupIds.includes(id), `缺少首版分组 ${id}`)
  }
  assert.equal(new Set(groupIds).size, groupIds.length, '分组 id 重复')

  const fields = groups.flatMap((group) => group.fields || [])
  assert.deepEqual(
    fields.map((field) => field.key).sort(),
    [...manifest.settings].sort(),
    'feature.json 清单与分组字段不一致'
  )

  // 这 27 个键是 v1.15.6 就存在的字段（calib.thinking 已在设置清理中作为死设置删除，由 calib-dead-settings.test 守护），任何一轮都不能丢。
  const FROZEN_27 = [
    'dirs.download', 'dirs.dataRoot',
    'ai.enabled', 'ai.key', 'ai.baseUrl', 'ai.textModel', 'ai.visionModel',
    'asr.mode', 'asr.baseUrl', 'asr.key', 'asr.model', 'asr.prompt', 'asr.protocol', 'asr.localModel', 'asr.localModelDir',
    'calib.chunkCues', 'calib.maxChars', 'calib.style', 'calib.webEnabled', 'calib.reasoningEffort',
    'translate.service', 'translate.enabled', 'translate.target', 'translate.threads',
    'ui.themeMode', 'ui.accent', 'ui.scale'
  ]
  for (const key of FROZEN_27) {
    assert.ok(manifest.settings.includes(key), `冻结字段缺失：${key}`)
  }

  const legacy = fs.readFileSync(LEGACY_SECTIONS, 'utf8')
  const sectionComponents = [...legacy.matchAll(/<([A-Za-z]+Section)\b/g)].map((match) => match[1])
  assert.equal(sectionComponents.length, 3, `legacy 卡片数=${sectionComponents.length}`)
  // 首版是 6 组 + 3 张兼容卡 = 9 卡；分组只增不减，卡片总数随分组数走。
  assert.equal(groups.length + sectionComponents.length, groupIds.length + 3)
  assert.ok(groups.length >= 6, `分组数不得少于首版 6 组，实测 ${groups.length}`)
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

test('calib:modes 目录与引擎 MODE_REGISTRY 对齐：64 项、键唯一、按游戏版本分组、旧别名不再暴露', () => {
  assert.equal(CALIB_MODES.length, 64)
  assert.equal(CALIB_MODES[0].key, 'bi')
  assert.equal(new Set(CALIB_MODES.map((mode) => mode.key)).size, CALIB_MODES.length)
  // 2026-11 引擎子键化之后，旧顶层键一律不再出现在 UI 目录里
  for (const legacy of ['ja', 'jpe', 'ko', 'akko', 'pgren', 'pgrja', 'endobi', 'endoko']) {
    assert.ok(!CALIB_MODES.some((mode) => mode.key === legacy), `旧键 ${legacy} 不应出现在目录`)
  }
  // 2027-01 补齐引擎独有模式（含 wuwa-40sp / wuwa-40anna）；fix-en 仍走独立开关不入目录
  for (const key of ['wuwa-40sp', 'wuwa-40anna', 'ak-lowlight', 'endo-qa', 'pgr-7th', 'bnb-ja2']) {
    assert.ok(CALIB_MODES.some((mode) => mode.key === key), `缺失模式 ${key}`)
  }
  assert.ok(!CALIB_MODES.some((mode) => mode.key === 'fix-en'), 'fix-en 不应出现在下拉目录')
  const groups = new Set<string>()
  for (const mode of CALIB_MODES) {
    assert.match(mode.key, /^[a-z0-9-]+$/)
    assert.ok(mode.name.trim().length > 0)
    assert.ok(mode.label.trim().length > 0)
    assert.ok(mode.flag === '' || mode.flag.startsWith('--'), `${mode.key} 的 flag 形态异常`)
    assert.ok(mode.game.trim().length > 0, `${mode.key} 缺 game`)
    assert.ok(mode.gameLabel.trim().length > 0, `${mode.key} 缺 gameLabel`)
    assert.ok(mode.gameVersion.trim().length > 0, `${mode.key} 缺 gameVersion`)
    assert.ok(mode.versionLabel.trim().length > 0, `${mode.key} 缺 versionLabel`)
    groups.add(`${mode.gameLabel} · ${mode.versionLabel}`)
  }
  assert.ok(groups.has('鸣潮 · 4.0'))
  assert.ok(groups.has('鸣潮 · 3.8'))
  assert.ok(groups.has('终末地 · 2.0'))
  assert.ok(groups.has('通用 · 跨作品'))
})
