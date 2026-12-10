// @version 4.22.5

/**
 * 临时残留清理：只看前缀与修改时间，不误删其他程序或刚创建的目录。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { cleanupTempResidue, isTempResidue } from '../../apps/desktop/src/main/services/temp-cleanup'

test('前缀判定只认 vt- / vt_（大小写不敏感）', () => {
  assert.equal(isTempResidue('vt_chain_aborted_x'), true)
  assert.equal(isTempResidue('VT-ASR-123'), true)
  assert.equal(isTempResidue('vtuber'), false)
  assert.equal(isTempResidue('tmp123'), false)
})

test('只删过期且命中的条目，保留新目录与其他文件', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cleanup-test-'))
  const old = path.join(root, 'vt_old')
  const fresh = path.join(root, 'vt_fresh')
  const other = path.join(root, 'other-app')
  try {
    fs.mkdirSync(old, { recursive: true })
    fs.writeFileSync(path.join(old, 'a.bin'), 'x')
    fs.mkdirSync(fresh, { recursive: true })
    fs.mkdirSync(other, { recursive: true })
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    fs.utimesSync(old, twoHoursAgo, twoHoursAgo)

    const result = await cleanupTempResidue({
      dirs: [root],
      minAgeMs: 60 * 60 * 1000,
      now: Date.now()
    })

    assert.equal(result.deleted, 1)
    assert.equal(result.scanned, 2)
    assert.ok(!fs.existsSync(old))
    assert.ok(fs.existsSync(fresh))
    assert.ok(fs.existsSync(other))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('单次删除数量受 maxEntries 限制', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-cleanup-limit-'))
  try {
    for (let i = 0; i < 5; i++) {
      const dir = path.join(root, `vt_job_${i}`)
      fs.mkdirSync(dir)
      const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
      fs.utimesSync(dir, old, old)
    }
    const result = await cleanupTempResidue({
      dirs: [root],
      minAgeMs: 60 * 60 * 1000,
      maxEntries: 2
    })
    assert.equal(result.deleted, 2)
    const left = fs.readdirSync(root).filter((name) => name.startsWith('vt_'))
    assert.equal(left.length, 3)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
