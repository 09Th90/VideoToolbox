/**
 * test:pipeline:python —— 真 Python pipeline-daemon 端到端（Round8 B-1）。
 *
 * 全部走真实 Python 子进程（<Python根>/tools/python/python.exe
 * src/features/_pipeline_daemon.py），fixture 全部落在 %TEMP% / 临时数据根，
 * 一律 --fake-stages；生产 pipeline_state.json 只做指纹比对，绝不写入。
 *
 * 覆盖（docs/round8/pipeline-adr.md B-1 验收口径）：
 * 1. 握手 ready + 冷启动 startupMs；status 全量快照；
 * 2. addLink 入队；retry 命中 / job-not-found；
 * 3. clear 收口；setAuto / setWorkers 生效并落盘 config.json；workers 越界拒绝；
 * 4. scan / start 返回 jobsCount；
 * 5. RUNNING→READY 重启幂等（预置 RUNNING 阶段，重启后不再是 running）；
 * 6. 单实例：第二实例 already-running，退出码 2；
 * 7. 拒绝用例：fake-stages × 生产状态路径 → 退出码 3，不动生产文件；
 * 8. quit 干净退出（exit 0、锁释放、无崩溃标记、临时根无残留锁）；
 * 9. 隔离负例：真实学习库 / calib_core / 生产状态 SHA256+size+mtime_ns 全程一致。
 *
 * 运行：node --import tsx --test tools/pipeline/python.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  PROD_STATE,
  assertProtectedUnchanged,
  fileFingerprint,
  protectedFingerprints,
  runRejectedDaemon,
  startPipelineDaemon,
  tempDir,
  uniqueRequestId,
  verifyPipeline,
  verifyPython
} from './lib/harness.mjs'

// 隔离负例基线：模块加载时（任何测试开始前）抓取受保护文件指纹。
const FINGERPRINT_BEFORE = protectedFingerprints()

function req(op: string, params: Record<string, unknown> = {}) {
  return { version: '1.0.0', requestId: uniqueRequestId('pipe'), op, params }
}

const CHAIN = ['download', 'transcribe', 'translate', 'calib1', 'calib2', 'publish', 'package']

function emptyStages(): Record<string, { state: string; error: string; reason: string; out: string; ts: number }> {
  const out: Record<string, { state: string; error: string; reason: string; out: string; ts: number }> = {}
  for (const k of CHAIN) out[k] = { state: 'waiting', error: '', reason: '', out: '', ts: 0 }
  return out
}

test('0. 前置依赖与隔离基线', () => {
  verifyPython()
  verifyPipeline()
  assert.ok(fs.existsSync(PROD_STATE), '生产状态文件应存在（只读指纹）')
  assert.ok(Object.keys(FINGERPRINT_BEFORE).length >= 1, '应至少收录受保护文件指纹')
})

test('1. 握手 / status 全量快照 / addLink / retry / clear / setAuto / setWorkers / scan / start / quit', async () => {
  const root = tempDir('vt-pipe-main-')
  const d = startPipelineDaemon({ dataRoot: root })

  const ready = await d.ready
  assert.equal(ready.protocol, '1.0.0')
  assert.equal(ready.fakeStages, true)
  assert.ok(typeof ready.startupMs === 'number' && ready.startupMs >= 0, 'ready 帧带冷启动耗时')
  assert.ok(ready.stateFile.startsWith(root), '状态文件必须落在临时数据根')

  // status 初始为空（status op 的 result 本身即全量快照）
  const s0 = await d.request(req('pipeline.status'))
  assert.equal(s0.ok, true)
  assert.equal(s0.result.jobs.length, 0)
  assert.equal(s0.result.auto, true)
  assert.equal(s0.result.workers, 3)

  // addLink 入队
  const add = await d.request(req('pipeline.addLink', { url: 'https://example.com/ep1' }))
  assert.equal(add.ok, true)
  assert.ok(add.result.jobId.startsWith('link_'))
  assert.equal(add.result.existing, false)
  const jobId = add.result.jobId

  const s1 = await d.request(req('pipeline.status'))
  assert.equal(s1.result.jobs.length, 1)
  assert.equal(s1.result.jobs[0].id, jobId)

  // retry 命中
  const retry = await d.request(req('pipeline.retry', { jobId }))
  assert.equal(retry.ok, true)
  assert.equal(retry.result.ok, true)

  // retry 不存在 → job-not-found
  const retryMiss = await d.request(req('pipeline.retry', { jobId: 'link_nope' }))
  assert.equal(retryMiss.ok, false)
  assert.equal(retryMiss.error.code, 'job-not-found')

  // setAuto 关闭
  const auto = await d.request(req('pipeline.setAuto', { flag: false }))
  assert.equal(auto.ok, true)
  assert.equal(auto.result.auto, false)

  // setWorkers 5
  const workers = await d.request(req('pipeline.setWorkers', { workers: 5 }))
  assert.equal(workers.ok, true)
  assert.equal(workers.result.workers, 5)

  // workers 越界 → workers-out-of-range
  const badWorkers = await d.request(req('pipeline.setWorkers', { workers: 9 }))
  assert.equal(badWorkers.ok, false)
  assert.equal(badWorkers.error.code, 'workers-out-of-range')

  // scan / start
  const scan = await d.request(req('pipeline.scan'))
  assert.equal(scan.ok, true)
  assert.equal(scan.result.jobsCount, 1)
  const start = await d.request(req('pipeline.start'))
  assert.equal(start.ok, true)
  assert.equal(start.result.jobsCount, 1)

  // 差分事件：addLink 后至少有一帧 pipeline:state
  assert.ok(d.stateEvents().length >= 1, '应推送差分 state 事件')

  // clear
  const clear = await d.request(req('pipeline.clear'))
  assert.equal(clear.ok, true)
  assert.ok(clear.result.now >= 1)
  assert.equal(clear.result.deferred, 0)
  const s2 = await d.request(req('pipeline.status'))
  assert.equal(s2.result.jobs.length, 0)

  // 落盘断言：config.json 在临时根，auto/workers 已持久化
  const configPath = path.join(root, 'data', 'config.json')
  assert.ok(fs.existsSync(configPath), 'config.json 应落在临时数据根')
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  assert.equal(cfg.pipeline_auto, false)
  assert.equal(cfg.pipeline_workers, 5)

  // 状态文件落在临时根，不是生产路径
  const statePath = path.join(root, 'data', 'pipeline_state.json')
  assert.ok(fs.existsSync(statePath), '临时状态文件应存在')

  // quit 干净收口
  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  assert.equal(quit.result.saved, true)
  const code = await d.byePromise
  assert.equal(code, 0, 'quit 退出码应为 0')

  // 锁释放、无崩溃标记、无残留锁
  assert.ok(!fs.existsSync(path.join(root, 'pipeline_daemon.lock')), '退出后锁文件应释放')
  assert.ok(!fs.existsSync(path.join(root, 'pipeline_daemon.crash.json')), '干净退出不应留崩溃标记')
})

test('2. RUNNING→READY 重启幂等：预置 RUNNING 阶段，重启后不再是 running', async () => {
  const root = tempDir('vt-pipe-restart-')
  const stateFile = path.join(root, 'data', 'pipeline_state.json')
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })

  const stages = emptyStages()
  stages.download.state = 'running'
  const job = {
    id: 'link_restart1',
    name: '重启任务',
    dir: '',
    video: '',
    kind: 'link',
    url: 'https://example.com/restart',
    chain: CHAIN,
    files: {},
    created: Date.now() / 1000,
    status: '',
    bootstrap: false,
    stages
  }
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    saved: Date.now() / 1000,
    auto: true,
    ai_calib: true,
    workers: 3,
    dismissed: {},
    jobs: { [job.id]: job }
  }), 'utf8')

  const d = startPipelineDaemon({ dataRoot: root, stateFile })
  await d.ready
  const snap = await d.request(req('pipeline.status'))
  const loaded = snap.result.jobs.find((j: { id: string }) => j.id === job.id)
  assert.ok(loaded, '重启后任务应被恢复')
  const dl = loaded.stages.find((s: { key: string }) => s.key === 'download')
  assert.notEqual(dl.state, 'running', 'RUNNING 阶段重启后应复位（READY/WAITING），不得保持 running')

  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  const code = await d.byePromise
  assert.equal(code, 0)
})

test('3. 单实例：第二实例 already-running，退出码 2', async () => {
  const root = tempDir('vt-pipe-lock-')
  const d1 = startPipelineDaemon({ dataRoot: root })
  await d1.ready

  const d2 = startPipelineDaemon({ dataRoot: root })
  const code2 = await d2.byePromise
  assert.equal(code2, 2, '第二实例应被拒绝，退出码 2')
  assert.match(d2.stderr(), /already-running/, 'stderr 应含 already-running')

  const quit = await d1.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  const code1 = await d1.byePromise
  assert.equal(code1, 0)
})

test('4. 拒绝用例：fake-stages × 生产状态路径 → 退出码 3，不动生产文件', () => {
  const before = fileFingerprint(PROD_STATE)
  const r = runRejectedDaemon({ stateFile: PROD_STATE, keepDataRoot: false })
  assert.equal(r.code, 3, '拒绝启动退出码应为 3')
  assert.match(r.stderr, /refuse: fake-stages on production state/, '应打印防误开闸提示')
  const after = fileFingerprint(PROD_STATE)
  assert.equal(after.sha256, before.sha256, '生产状态文件 sha 不得变化')
  assert.equal(after.size, before.size, '生产状态文件 size 不得变化')
  assert.equal(after.mtimeNs, before.mtimeNs, '生产状态文件 mtime 不得变化')
})

test('5. 隔离负例：受保护文件指纹 A/B 逐位一致', () => {
  const after = protectedFingerprints()
  assertProtectedUnchanged(FINGERPRINT_BEFORE, after)
})
