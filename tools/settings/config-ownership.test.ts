// @version 4.22.5

/**
 * 配置所有权：AI / ASR / dirs 已迁移到 Python 设置服务，config:set 不得再写。
 * 测试在临时目录创建 config.local.json，不触碰用户真实配置。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  ConfigSectionOwnershipError,
  SecretNotWritableError,
  assertSettingsOwnedSections,
  getRedactedConfig,
  updateConfig
} from '../../apps/desktop/src/main/services/config'
import { configHandlers } from '../../apps/desktop/src/main/ipc/features/config'
import { IPC_CHANNELS } from '../../apps/desktop/src/shared/ipc-contract'

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
}

test('config:set 拒绝 ai / asr / dirs / calib，未迁分组仍可写入', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-config-ownership-'))
  const originalCwd = process.cwd()
  try {
    process.chdir(dir)
    fs.writeFileSync(
      path.join(dir, 'config.local.json'),
      JSON.stringify(
        {
          translate: { service: 'bing', deeplKey: 'sk-legacy-deepl' },
          ai: { enabled: true, baseUrl: 'https://legacy.example/v1', key: 'legacy-ai-key' },
          asr: { mode: 'service', key: 'legacy-asr-key' },
          dirs: { download: 'D:/legacy-downloads' }
        },
        null,
        2
      ),
      'utf8'
    )

    const before = readJson(path.join(dir, 'config.local.json'))
    for (const patch of [
      { ai: { textModel: 'should-not-write' } },
      { asr: { mode: 'local' as const } },
      { dirs: { download: 'D:/should-not-write' } },
      { calib: { chunkCues: 500 } }
    ]) {
      assert.throws(
        () => updateConfig(patch as any),
        (error: unknown) =>
          error instanceof ConfigSectionOwnershipError &&
          error.section === Object.keys(patch)[0]
      )
    }
    assert.deepEqual(readJson(path.join(dir, 'config.local.json')), before)

    // DeepL 明文一律拒绝；空串 / 缺省只表示保留，不得覆盖已有密钥。
    assert.throws(
      () => updateConfig({ translate: { deeplKey: 'sk-new-should-not-write' } }),
      (error: unknown) =>
        error instanceof SecretNotWritableError &&
        error.code === 'secret-not-writable' &&
        error.field === 'translate.deeplKey'
    )
    assert.doesNotThrow(() => updateConfig({ translate: { deeplKey: '' } }))
    assert.doesNotThrow(() => updateConfig({ translate: {} }))
    const raw = readJson(path.join(dir, 'config.local.json')).translate as Record<string, unknown>
    assert.equal(raw.deeplKey, 'sk-legacy-deepl', '空串不得清掉已有 DeepL 密钥')

    // 渲染层可读配置：三个密钥字段固定空串。
    const redacted = getRedactedConfig()
    assert.equal(redacted.ai.key, '')
    assert.equal(redacted.asr.key, '')
    assert.equal(redacted.translate.deeplKey, '')
    assert.equal(redacted.translate.service, 'bing')

    const afterTranslate = updateConfig({ translate: { service: 'deepl' } })
    assert.equal(afterTranslate.translate.service, 'deepl')
    assert.equal(
      (readJson(path.join(dir, 'config.local.json')).translate as Record<string, unknown>).service,
      'deepl'
    )

    // IPC 层同样只回脱敏配置，并拒绝 calib 写回。
    const viaGet = (configHandlers[IPC_CHANNELS.configGet] as any)({})
    assert.equal(viaGet.ai.key, '')
    assert.equal(viaGet.asr.key, '')
    assert.equal(viaGet.translate.deeplKey, '')
    assert.throws(
      () =>
        configHandlers[IPC_CHANNELS.configSet]({} as any, {
          calib: { chunkCues: 600 }
        }),
      (error: unknown) =>
        error instanceof ConfigSectionOwnershipError && error.section === 'calib'
    )
  } finally {
    process.chdir(originalCwd)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('空分区不算写回，断言器放行', () => {
  assert.doesNotThrow(() => assertSettingsOwnedSections({ ai: {} }))
  assert.doesNotThrow(() => assertSettingsOwnedSections({ translate: { service: 'bing' } }))
  assert.throws(() => assertSettingsOwnedSections({ asr: { mode: 'service' } }))
})
