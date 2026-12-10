#!/usr/bin/env node
// @version 4.22.5

/**
 * W1.5 设置服务差分门禁（Python 是行为基准，TS 是待验收实现）。
 *
 * 三条独立对比：
 *  1. ASR 协议下拉：Python 源码常量 ↔ TS 映射（顺序、键、标签逐字一致）
 *  2. settings get 快照：同一份配置种子下，两侧快照的可比投影必须一致
 *  3. 非法补丁错误码：Python 的 {code, field} ↔ TS 的 {pythonCode, field}
 *
 * 用法：node tools/parity/settings-parity.mjs
 * 退出码：0 全部一致；1 有差异（差异会打印）
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const PY_ROOT = path.resolve(ROOT, '..', '视频工具箱')
const PY_SRC = path.join(PY_ROOT, 'src')
const OUT_DIR = path.join(ROOT, 'docs', 'round11', 'parity')
const NODE = process.execPath
const COMPARE = path.join(ROOT, 'tools', 'parity', 'compare.mjs')

fs.mkdirSync(OUT_DIR, { recursive: true })

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function runPython(args, stdin) {
  return run('python', args, { cwd: PY_SRC, input: stdin })
}

function runTs(args, stdin) {
  return run(NODE, ['--import', 'tsx', 'tools/parity/settings-actual.mts', ...args], {
    cwd: ROOT,
    input: stdin
  })
}

function jsonOf(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label} 输出不是 JSON：${text.slice(0, 200)}`)
  }
}

let failures = 0

function gate(name, golden, actual, fileBase) {
  const goldenFile = path.join(OUT_DIR, `${fileBase}.golden.json`)
  const actualFile = path.join(OUT_DIR, `${fileBase}.actual.json`)
  fs.writeFileSync(goldenFile, JSON.stringify(golden, null, 2), 'utf8')
  fs.writeFileSync(actualFile, JSON.stringify(actual, null, 2), 'utf8')
  const diff = run(NODE, [COMPARE, '--golden', goldenFile, '--actual', actualFile], { cwd: ROOT })
  if (diff.code === 0) {
    console.log(`[parity] OK   ${name}`)
  } else {
    failures += 1
    console.log(`[parity] FAIL ${name}`)
    console.log(
      (diff.stdout || diff.stderr)
        .split('\n')
        .slice(0, 22)
        .map((line) => '   ' + line)
        .join('\n')
    )
  }
}

// ---------------------------------------------------------------- 1. 协议表
const protoGolden = jsonOf(
  runPython([path.join(ROOT, 'tools', 'parity', 'oracles', 'settings_protocol_oracle.py'), PY_SRC]).stdout,
  'protocol oracle'
)
const protoActual = jsonOf(runTs(['protocol']).stdout, 'ts protocol')
gate('ASR 协议下拉表', protoGolden, protoActual, 'protocol')

// ------------------------------------------------------------- 2. get 快照
const pyGet = runPython(['agent_cli.py', 'settings', 'get', '--json'])
if (pyGet.code !== 0) {
  console.error('[parity] Python settings get 失败：' + pyGet.stderr.slice(0, 400))
  process.exit(1)
}
const pySnapshot = jsonOf(pyGet.stdout, 'python get').settings

const seedFile = path.join(OUT_DIR, 'get.seed.json')
fs.writeFileSync(seedFile, JSON.stringify(pySnapshot, null, 2), 'utf8')
const tsGet = runTs(['get', '--seed', seedFile])
const tsResult = jsonOf(tsGet.stdout, 'ts get')
if (!tsResult.ok) {
  console.error('[parity] TS settings get 失败：' + JSON.stringify(tsResult).slice(0, 400))
  process.exit(1)
}

/** 两侧快照 → 同一份可比投影（去掉机器相关路径与时间）。 */
function projectPython(settings) {
  return {
    ai: {
      enabled: settings.ai.enabled,
      baseUrl: settings.ai.baseUrl,
      textModel: settings.ai.textModel,
      visionModel: settings.ai.visionModel,
      keyConfigured: settings.ai.secretConfigured === true
    },
    asr: {
      mode: settings.asr.mode,
      baseUrl: settings.asr.baseUrl,
      model: settings.asr.model,
      prompt: settings.asr.prompt,
      protocol: settings.asr.protocol,
      language: settings.asr.language,
      diarize: settings.asr.diarize,
      separate: settings.asr.separate,
      localModel: settings.asr.localModel,
      localModelDir: settings.asr.localModelDir,
      keyConfigured: settings.asr.secretConfigured === true
    },
    calib: {
      chunkCues: settings.calib.chunkCues,
      maxChars: settings.calib.maxChars,
      style: settings.calib.style,
      thinking: settings.calib.thinking,
      webEnabled: settings.calib.webEnabled,
      reasoningEffort: settings.calib.reasoningEffort
    },
    dirs: { downloadConfigured: settings.dirs.downloadConfigured === true },
    dataRoot: { isDefault: settings.dataRoot?.isDefault === true, apply: 'restart' }
  }
}

function projectTs(snapshot) {
  return {
    ai: {
      enabled: snapshot.ai.enabled,
      baseUrl: snapshot.ai.baseUrl,
      textModel: snapshot.ai.textModel,
      visionModel: snapshot.ai.visionModel,
      keyConfigured: snapshot.ai.key.configured === true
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
      keyConfigured: snapshot.asr.key.configured === true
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
}

gate('settings get 快照投影', projectPython(pySnapshot), projectTs(tsResult.snapshot), 'get')

// ---------------------------------------------------------- 3. 非法补丁错误码
const badPatches = [
  {},
  { nope: { x: 1 } },
  { ai: { nope: 1 } },
  { ai: { enabled: 'yes' } },
  { asr: { mode: 'x' } },
  { asr: { protocol: 3 } },
  { calib: { chunkCues: 10 } },
  { calib: { style: 'x' } },
  { dataRoot: { path: 'D:/x', reset: true } }
]

const errGolden = []
const errActual = []
for (const patch of badPatches) {
  const payload = JSON.stringify(patch)
  const py = runPython(['agent_cli.py', 'settings', 'patch', '--stdin', '--json'], payload)
  const pyOut = jsonOf(py.stdout, 'python patch ' + payload)
  errGolden.push({
    patch: payload,
    code: pyOut.error?.code ?? null,
    field: pyOut.error?.field ?? null
  })

  const ts = runTs(['patch', payload])
  const tsOut = jsonOf(ts.stdout, 'ts patch ' + payload)
  errActual.push({ patch: payload, code: tsOut.pythonCode ?? null, field: tsOut.field ?? null })
}

gate('非法补丁错误码', { cases: errGolden }, { cases: errActual }, 'errors')

if (failures > 0) {
  console.log(`[parity] 设置差分未通过：${failures} 组`)
  process.exit(1)
}
console.log('[parity] 设置差分全部一致')

