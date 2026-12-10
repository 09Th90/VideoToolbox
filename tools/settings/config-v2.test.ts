// @version 4.22.5

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { getConfig, updateConfig } from '../../apps/desktop/src/main/services/config'

// config.ts 在非 Electron 环境下把配置文件放在 cwd/config.local.json，
// 因此切到临时目录即可隔离真实配置。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-config-v2-'))
const original = process.cwd()
process.chdir(tmp)

test.after(() => {
  process.chdir(original)
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('决策分区可保存并读回', () => {
  updateConfig({ decision: { enabled: true, mode: 'auto', baseUrl: '' } })
  const cfg = getConfig()
  assert.equal(cfg.decision.enabled, true)
  assert.equal(cfg.decision.mode, 'auto')

  updateConfig({ decision: { enabled: false } })
  assert.equal(getConfig().decision.enabled, false, '部分补丁不得冲掉其它字段')
  assert.equal(getConfig().decision.mode, 'auto')
})

test('下载并发越界夹取到 1–6', () => {
  updateConfig({ downloads: { maxConcurrent: 99 } })
  assert.equal(getConfig().downloads.maxConcurrent, 6)
  updateConfig({ downloads: { maxConcurrent: 0 } })
  assert.equal(getConfig().downloads.maxConcurrent, 1)
})

test('校准高级项 token 越界夹取', () => {
  updateConfig({ calibAdvanced: { contextTokens: 1, maxTokens: 1 } })
  const cfg = getConfig()
  assert.equal(cfg.calibAdvanced.contextTokens, 32768)
  assert.equal(cfg.calibAdvanced.maxTokens, 1024)
})

test('非法补丁一律拒绝，且不落盘', () => {
  const before = JSON.stringify(getConfig())
  const bad = [
    { decision: { mode: 'off' } },
    { decision: { baseUrl: 'https://evil.example.com/v1' } },
    { downloads: { cookieMode: 'ie' } },
    { downloads: { cookieBrowser: 'netscape' } },
    { calibAdvanced: { thinkRounds: 'many' } },
    { update: { checkAtStartup: 'yes' } },
    { update: { unknown: true } }
  ]
  for (const patch of bad) {
    assert.throws(
      () => updateConfig(patch as never),
      (error: unknown) => (error as { code?: string }).code === 'invalid-config',
      `应拒绝：${JSON.stringify(patch)}`
    )
  }
  assert.equal(JSON.stringify(getConfig()), before, '被拒绝的补丁不得改变已保存配置')
})
