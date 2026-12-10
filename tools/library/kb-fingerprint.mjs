// @version 4.22.5

/**
 * A-3 run-delta 紧包裹：学习库 + calib_core 前后指纹快照 / 比对。
 *
 * 用法：
 *   node tools/library/kb-fingerprint.mjs write <out.json>
 *   node tools/library/kb-fingerprint.mjs compare <a.json> <b.json>
 *
 * 快照字段：sha256 / size / mtime_ns（逐位一致才通过）；只读，绝不写入受保护文件。
 */
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import { realKbAndCalibFingerprints, assertFingerprintsUnchanged } from './lib/harness.mjs'

const [, , mode, a, b] = process.argv

if (mode === 'write') {
  const snapshot = { takenAt: new Date().toISOString(), fingerprints: realKbAndCalibFingerprints() }
  fs.mkdirSync(path.dirname(a), { recursive: true })
  fs.writeFileSync(a, JSON.stringify(snapshot, null, 2), 'utf8')
  const keys = Object.keys(snapshot.fingerprints)
  console.log(`fingerprint write ${a} entries=${keys.length}`)
  for (const key of keys) {
    const f = snapshot.fingerprints[key]
    console.log(`  ${key} sha=${f.sha256} size=${f.size} mtimeNs=${f.mtimeNs}`)
  }
  process.exit(0)
}

if (mode === 'compare') {
  const before = JSON.parse(fs.readFileSync(a, 'utf8')).fingerprints
  const after = JSON.parse(fs.readFileSync(b, 'utf8')).fingerprints
  try {
    assertFingerprintsUnchanged(before, after)
    console.log(`fingerprint compare OK: ${Object.keys(before).length} entries 逐位一致`)
    process.exit(0)
  } catch (error) {
    console.error('RED: run-delta 指纹不一致：' + error.message)
    process.exit(1)
  }
}

console.error('未知模式：' + mode)
process.exit(2)
