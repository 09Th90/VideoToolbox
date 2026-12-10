// @version 4.22.5

/**
 * test:live:python —— C-4 包装 C-1 live-daemon 自检 + 独立 netguard 0-socket 探针
 * + 基线指纹 A/B 逐位比对（Round9 C-4）。
 *
 * 边界：
 * - 不重写 C-1 已落地的 Python 自检（tools/live/live-python-selfcheck.py，39 项断言）；
 *   本测试以捆绑解释器绝对路径真跑该脚本，解析机器可读 JSON，逐项复核关键断言；
 * - 另起一条 TS 侧独立 netguard 探针：fake-asr daemon 全链期间 socket 尝试行数 === 0；
 * - 受保护文件（KB / live_config / pipeline_state / config.json / 引擎冻结文件）
 *   跑前跑后与 baseline-before.json 逐位比对；唯一允许差异 = I7 live/service.py、config.py、router.py 与前序 sync.py（补丁单列）。
 *
 * 运行：node --import tsx --test tools/live/python.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  BASELINE_FILE,
  LIVE_SELFCHECK,
  PROD_CONFIG,
  PROD_KB,
  PROD_LIVE_CONFIG,
  PROD_PIPELINE_STATE,
  PYTHON_EXE,
  PYTHON_ROOT,
  TS_ROOT,
  compareWithBaseline,
  ensureNetguard,
  liveReq,
  netguardAttempts,
  snapshotProtected,
  startLiveDaemon,
  tempDir,
  verifyLive,
  verifyPython,
  writeBadRateWav,
  writeFixtureWav
} from './lib/harness.mjs'

const LOG_DIR = path.join(TS_ROOT, 'docs', 'round9', 'logs')
const EVIDENCE_FILE = path.join(LOG_DIR, 'c-4-python-evidence.json')

const evidence: Record<string, unknown> = {
  runAt: new Date().toISOString(),
  python: PYTHON_EXE,
  pythonRoot: PYTHON_ROOT,
  cases: 0,
  results: [] as unknown[]
}

function record(name: string, ok: boolean, detail: unknown) {
  evidence.cases += 1
  ;(evidence.results as unknown[]).push({ name, ok, detail })
}

// 跑前指纹快照（模块加载即抓，任何测试开始前）。
const FINGERPRINT_BEFORE = snapshotProtected()

function readJson(file: string) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

test('0. 前置依赖与基线指纹清单在位', () => {
  verifyPython()
  verifyLive()
  assert.ok(fs.existsSync(BASELINE_FILE), '基线指纹清单应存在')
  assert.ok(fs.existsSync(PROD_KB), '生产学习库应存在（只读指纹）')
  assert.ok(fs.existsSync(PROD_LIVE_CONFIG), '生产 live_config 应存在（只读指纹）')
  assert.ok(fs.existsSync(PROD_PIPELINE_STATE), '生产 pipeline_state 应存在（只读指纹）')
  assert.ok(fs.existsSync(PROD_CONFIG), '生产 config.json 应存在（只读指纹）')
  const baseline = readJson(BASELINE_FILE)
  assert.ok((baseline.files || []).length >= 40, '基线受保护文件清单应覆盖 40+ 项')
  record('deps-present', true, { baselineFiles: baseline.files.length })
})

test('1. 包装 C-1 Python 自检：全链 / 回滚 / 热更新 / switchSource / quit / schema / 无 Qt / 零写入', async () => {
  const work = tempDir('vt-live-c4-py-')
  const outJson = path.join(work, 'c-1-selfcheck.json')
  const result = spawnSync(PYTHON_EXE, [LIVE_SELFCHECK, '--json', outJson], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })
  const stdout = result.stdout || ''
  const stderr = result.stderr || ''
  assert.equal(result.status, 0, `C-1 自检退出码非 0：\n${stderr.slice(-1200)}\n${stdout.slice(-1200)}`)

  const parsed = fs.existsSync(outJson) ? readJson(outJson) : JSON.parse(stdout)
  const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = parsed.checks || []
  assert.ok(checks.length >= 30, `自检断言数应 ≥30，实测 ${checks.length}`)
  assert.equal(parsed.pass, true, 'C-1 自检整体 pass 应为 true')

  const byName = new Map(checks.map((c) => [c.name, c]))
  // 关键口径逐条复核（不许只看总 pass）。
  const required = [
    'chain-start-ok', 'chain-event-started', 'chain-interim-present', 'chain-final-present',
    'chain-stop-ok', 'chain-event-stopped', 'chain-status-stopped', 'chain-quit-code0',
    'rollback-missing-wav-error', 'rollback-missing-not-running',
    'rollback-bad-rate-error', 'rollback-bad-rate-not-running',
    'config-applied-whitelist', 'config-rejected-others', 'config-get-reflects',
    'switch-wav-to-wav', 'switch-wav-event', 'switch-mic-acceptable',
    'quit-frame-exit-3s', 'stdin-eof-exit-3s',
    'schema-envelope-conformance', 'schema-status-conformance', 'schema-config-conformance',
    'netguard-zero-socket', 'zerowrite-protected-fingerprint', 'zerowrite-no-new-files-outside-temp',
    'no-qt-import', 'no-residual-daemon'
  ]
  const missing = required.filter((n) => !byName.has(n))
  assert.deepEqual(missing, [], `自检缺少关键断言：${missing.join(', ')}`)
  for (const name of required) {
    assert.equal(byName.get(name)!.ok, true, `自检断言 ${name} 未通过：${JSON.stringify(byName.get(name)!.detail)}`)
  }

  // 全链事件口径复核：started / interim+final / stopped 齐备。
  const fullchain = parsed.fullchain || {}
  assert.ok((fullchain.interimCount ?? 0) >= 1, '应至少 1 条 interim')
  assert.ok((fullchain.finalCount ?? 0) >= 1, '应至少 1 条终版')
  assert.equal(fullchain.runningAfterStop, false, 'stop drain 后 status.running 必须为 false')

  evidence.c1 = {
    checkCount: checks.length,
    pass: parsed.pass,
    fullchain,
    rollback: parsed.rollback,
    hotupdate: parsed.hotupdate,
    switch: parsed.switch,
    quit: parsed.quit,
    netguard: parsed.netguard,
    zerowrite: parsed.zerowrite,
    qt: parsed.qt,
    residualPython: parsed.residualPython
  }
  record('c1-selfcheck-wrapped', true, { checkCount: checks.length, pass: parsed.pass })
})

test('2. 独立 netguard 探针：fake-asr daemon 全程 0 socket 尝试（TS 侧硬证据）', async () => {
  const work = tempDir('vt-live-c4-net-')
  const root = path.join(work, 'root')
  fs.mkdirSync(root, { recursive: true })
  const fixture = path.join(work, 'fixture.wav')
  writeFixtureWav(fixture, [{ sec: 1.2, amp: 0.6, freq: 220 }])
  const { dir: ngDir, log: ngLog } = ensureNetguard(work)

  const d = startLiveDaemon({
    dataRoot: root,
    fakeAsr: true,
    fixtureWav: fixture,
    netguardDir: ngDir,
    netguardLog: ngLog
  })
  const ready = await d.ready
  assert.equal(ready.protocol, '1.0.0')
  assert.equal(ready.fakeAsr, true)

  const status = await d.request(liveReq('live.status'))
  assert.equal(status.ok, true)
  assert.equal(status.result.running, false)

  const start = await d.request(liveReq('live.start', { source: 'wav' }))
  assert.equal(start.ok, true, `start 失败：${JSON.stringify(start.error)}`)
  assert.equal(start.result.running, true)

  const stop = await d.request(liveReq('live.stop', { drain: true }))
  assert.equal(stop.ok, true)
  assert.equal(stop.result.running, false)

  const quit = await d.request(liveReq('live.quit'))
  assert.equal(quit.ok, true)
  const code = await d.byePromise
  assert.equal(code, 0, 'quit 退出码应为 0')

  const attempts = netguardAttempts(ngLog)
  assert.equal(attempts, 0, `netguard 记录到 ${attempts} 次外网尝试，应为 0`)
  evidence.netguardProbe = { attempts, log: ngLog, fixture }
  record('netguard-zero-socket-ts', true, { attempts })
})

test('3. 负例：非法 / 缺失 WAV start 回滚，status 非 running（TS 侧独立复核）', async () => {
  const work = tempDir('vt-live-c4-rollback-')
  const root = path.join(work, 'root')
  fs.mkdirSync(root, { recursive: true })
  const fixture = path.join(work, 'ok.wav')
  writeFixtureWav(fixture, [{ sec: 1.0, amp: 0.6, freq: 220 }])
  const badRate = path.join(work, 'bad.wav')
  writeBadRateWav(badRate)
  const missing = path.join(work, 'missing.wav')

  const d = startLiveDaemon({ dataRoot: root, fakeAsr: true, fixtureWav: fixture })
  await d.ready

  const miss = await d.request(liveReq('live.start', { source: 'wav', wav: missing }))
  assert.equal(miss.ok, false)
  assert.equal(miss.error.code, 'wav-not-found')
  const stMiss = await d.request(liveReq('live.status'))
  assert.equal(stMiss.result.running, false)

  const bad = await d.request(liveReq('live.start', { source: 'wav', wav: badRate }))
  assert.equal(bad.ok, false)
  assert.ok(['invalid-source', 'wav-not-found'].includes(bad.error.code), `错误码=${bad.error.code}`)
  const stBad = await d.request(liveReq('live.status'))
  assert.equal(stBad.result.running, false)

  const quit = await d.request(liveReq('live.quit'))
  assert.equal(quit.ok, true)
  const code = await d.byePromise
  assert.equal(code, 0)
  evidence.rollbackTs = { missing: miss.error, badRate: bad.error, missingRunning: stMiss.result.running, badRateRunning: stBad.result.running }
  record('rollback-ts', true, { missing: miss.error.code, badRate: bad.error.code })
})

test('4. 隔离负例：受保护文件指纹与基线逐位一致（I7 live + 前序 sync 补丁单列）', () => {
  const after = snapshotProtected()
  const compare = compareWithBaseline(after)

  // 跑前跑后自身也要一致（无中途写入）。
  for (const key of Object.keys(FINGERPRINT_BEFORE)) {
    const b = FINGERPRINT_BEFORE[key]
    const a = after[key]
    if (!b.exists) continue
    assert.equal(a?.exists, true, `受保护文件消失：${b.path}`)
    for (const field of ['sha256', 'size', 'mtime_ticks']) {
      assert.equal(a[field], b[field], `受保护文件 ${b.path} ${field} 跑前跑后被改写`)
    }
  }

  assert.equal(compare.same, true, `基线指纹出现非允许差异：${JSON.stringify(compare.deltas, null, 2)}`)
  evidence.fingerprint = {
    baseline: BASELINE_FILE,
    same: compare.same,
    deltas: compare.deltas,
    allowedPatch: compare.allowedPatch
  }
  record('fingerprint-baseline-match', compare.same, { deltas: compare.deltas.length, allowedPatch: compare.allowedPatch.length })
})

test.after(() => {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2), 'utf8')
  } catch {
    /* 证据落盘失败不阻断结论 */
  }
})
