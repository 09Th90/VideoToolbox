#!/usr/bin/env node

/**
 * 设置域差分门禁：以冻结的 canonical 夹具为基准，校验 TS 设置服务实现。
 *
 * 三条独立对比（不再依赖外部旧 Python 工程）：
 *  1. ASR 协议下拉：canonical 协议表与展示标签
 *  2. settings get 快照：同一份种子下的快照可比投影
 *  3. 非法补丁错误码：{ok, code, issue, field}
 *
 * 用法：node tools/parity/settings-parity.mjs
 * 退出码：0 全部一致；1 有差异。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const NODE = process.execPath
const FIXTURE = path.join(ROOT, 'tools', 'parity', 'fixtures', 'settings-canonical.json')
const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-settings-parity-'))

function runTs(args) {
  const result = spawnSync(NODE, ['--import', 'tsx', 'tools/parity/settings-actual.mts', ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function jsonOf(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label} 输出不是 JSON：${text.slice(0, 200)}`)
  }
}

let failures = 0

function gate(name, golden, actual) {
  if (JSON.stringify(golden) === JSON.stringify(actual)) {
    console.log(`[parity] OK   ${name}`)
    return
  }
  failures += 1
  console.log(`[parity] FAIL ${name}`)
  console.log('   golden: ' + JSON.stringify(golden))
  console.log('   actual: ' + JSON.stringify(actual))
}

try {
  // 1. 协议表
  const protoActual = jsonOf(runTs(['protocol']).stdout, 'ts protocol')
  gate('ASR 协议下拉表', fixture.protocol, protoActual)

  // 2. get 快照投影
  const seedFile = path.join(tempDir, 'get.seed.json')
  fs.writeFileSync(seedFile, JSON.stringify(fixture.get.seed, null, 2), 'utf8')
  const tsGet = runTs(['get', '--seed', seedFile])
  const tsResult = jsonOf(tsGet.stdout, 'ts get')
  if (!tsResult.ok) {
    console.error('[parity] TS settings get 失败：' + JSON.stringify(tsResult).slice(0, 400))
    process.exit(1)
  }

  const snapshot = tsResult.snapshot
  const projection = {
    ai: {
      enabled: snapshot.ai.enabled,
      baseUrl: snapshot.ai.baseUrl,
      textModel: snapshot.ai.textModel,
      visionModel: snapshot.ai.visionModel,
      keyConfigured: snapshot.ai.secret.configured === true
    },
    asr: {
      mode: snapshot.asr.mode,
      baseUrl: snapshot.asr.baseUrl,
      model: snapshot.asr.model,
      prompt: snapshot.asr.prompt,
      protocol: snapshot.asr.protocol,
      language: snapshot.asr.language,
      diarize: snapshot.asr.diarize,
      separate: snapshot.asr.separate,
      localModel: snapshot.asr.localModel,
      localModelDir: snapshot.asr.localModelDir,
      keyConfigured: snapshot.asr.secret.configured === true
    },
    calib: {
      chunkCues: snapshot.calib?.chunkCues,
      maxChars: snapshot.calib?.maxChars,
      style: snapshot.calib?.style,
      thinking: snapshot.calib?.thinking,
      webEnabled: snapshot.calib?.webEnabled,
      reasoningEffort: snapshot.calib?.reasoningEffort
    },
    dirs: { downloadConfigured: snapshot.dirs.downloadConfigured === true },
    dataRoot: { isDefault: snapshot.dataRoot?.isDefault === true, apply: snapshot.dataRoot?.apply }
  }
  gate('settings get 快照投影', fixture.get.expectedProjection, projection)

  // 3. 非法补丁错误码
  const actualCases = fixture.invalidPatches.map(({ patch }) => {
    const payload = JSON.stringify(patch)
    const ts = runTs(['patch', payload])
    return { patch, expected: jsonOf(ts.stdout, 'ts patch ' + payload) }
  })
  gate(
    '非法补丁错误码',
    fixture.invalidPatches,
    actualCases
  )
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}

if (failures > 0) {
  console.log(`[parity] 设置差分未通过：${failures} 组`)
  process.exit(1)
}
console.log('[parity] 设置差分全部一致')