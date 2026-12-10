// @version 4.22.5

/**
 * W2 转录页偏好：常量归一 + 配置落盘校验。
 *
 * 两条铁律：
 *  - 语言与输出格式的取值、顺序、文案都以 Python 为 oracle（另由
 *    tools/parity/transcribe-prefs-parity.mjs 逐字比对）；
 *  - 非法补丁必须被拒且不落盘，不允许界面显示一个值、引擎用另一个值。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_TRANSCRIBE_LANGUAGE,
  TRANSCRIBE_OUTPUT_FORMATS,
  engineModeLabel,
  languageOptions,
  normalizeLanguageLabel,
  normalizeOutputFormat
} from '../../apps/desktop/src/shared/transcribe-prefs'
import { getConfig, resetConfig, updateConfig } from '../../apps/desktop/src/main/services/config'

// config.ts 在非 Electron 下写 cwd/config.local.json，切目录即隔离。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-transcribe-prefs-'))
const original = process.cwd()
process.chdir(tmp)
resetConfig()

test.after(() => {
  process.chdir(original)
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('输出格式与 Python 枚举一致：SRT / ASS / VTT / TXT / All（顺序不变）', () => {
  assert.deepEqual([...TRANSCRIBE_OUTPUT_FORMATS], ['SRT', 'ASS', 'VTT', 'TXT', 'All'])
})

test('语言归一：空值回落「自动检测」，历史标签原样保留', () => {
  assert.equal(normalizeLanguageLabel(''), DEFAULT_TRANSCRIBE_LANGUAGE)
  assert.equal(normalizeLanguageLabel('   '), DEFAULT_TRANSCRIBE_LANGUAGE)
  assert.equal(normalizeLanguageLabel(undefined), DEFAULT_TRANSCRIBE_LANGUAGE)
  assert.equal(normalizeLanguageLabel('中文'), '中文')
  assert.equal(normalizeLanguageLabel('Klingon'), 'Klingon', '未知历史标签不得静默改写')
})

test('语言下拉：标准 19 项；未知当前值插在「自动检测」之后', () => {
  const standard = languageOptions('自动检测')
  assert.equal(standard.length, 19)
  assert.equal(standard[0].value, '自动检测')
  assert.equal(standard[3].value, '日本語', '顺序照抄 Python，不改成「日语」')
  assert.equal(standard[0].label, '语言：自动检测')

  const custom = languageOptions('Klingon')
  assert.equal(custom.length, 20)
  assert.equal(custom[1].value, 'Klingon', '历史值必须可选，否则下拉显示不出真值')
})

test('输出格式归一：大小写与 All 别名收口，非法值回落 SRT', () => {
  assert.equal(normalizeOutputFormat('ass'), 'ASS')
  assert.equal(normalizeOutputFormat(' all '), 'All')
  assert.equal(normalizeOutputFormat('ALL'), 'All')
  assert.equal(normalizeOutputFormat('srt'), 'SRT')
  assert.equal(normalizeOutputFormat('mkv'), 'SRT')
  assert.equal(normalizeOutputFormat(undefined), 'SRT')
})

test('引擎档位文案：本地 / 云端，未知值按云端兜底', () => {
  assert.equal(engineModeLabel('local'), '本地')
  assert.equal(engineModeLabel('service'), '云端')
  assert.equal(engineModeLabel('whatever'), '云端')
})

test('转录偏好可原子保存并读回，且不冲掉其它分区', () => {
  updateConfig({ transcribe: { outputFormat: 'VTT' } })
  assert.equal(getConfig().transcribe.outputFormat, 'VTT')
  assert.equal(getConfig().transcribe.voiceprintAutoFilter, false, '出厂默认关')

  updateConfig({ transcribe: { voiceprintAutoFilter: true } })
  assert.equal(getConfig().transcribe.outputFormat, 'VTT', '部分补丁不得回退其它字段')
  assert.equal(getConfig().transcribe.voiceprintAutoFilter, true)
})

test('非法转录偏好一律拒绝，且不落盘', () => {
  const before = JSON.stringify(getConfig())
  const bad = [
    { transcribe: { outputFormat: 'MKV' } },
    { transcribe: { outputFormat: 1 } },
    { transcribe: { voiceprintAutoFilter: 'yes' } },
    { transcribe: { unknownKey: true } },
    { transcribe: 'SRT' }
  ]
  for (const patch of bad) {
    assert.throws(
      () => updateConfig(patch as never),
      (error: unknown) => (error as { code?: string }).code === 'invalid-config',
      `应拒绝：${JSON.stringify(patch)}`
    )
  }
  assert.equal(JSON.stringify(getConfig()), before, '拒绝后配置必须完全不变')
})
