// @version 4.22.5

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

test('1. 握手 / status 全量快照 / addLink / retry / clear / setAuto / setWorkers / scan / start / quit', async (t) => {
  const root = tempDir('vt-pipe-main-')
  const downloadDir = path.join(root, 'data', 'downloads')
  fs.mkdirSync(downloadDir, { recursive: true })
  fs.writeFileSync(
    path.join(root, 'data', 'config.json'),
    JSON.stringify({ download_dir: downloadDir }),
    'utf8'
  )
  const d = startPipelineDaemon({ dataRoot: root })
  t.after(() => d.close())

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
  const savedState = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  assert.ok(savedState.session, '状态文件必须带非空 session（空串会让下次启动误判同会话）')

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
  const liveLock = fs.existsSync(path.join(process.cwd(), 'pipeline_daemon.lock'))
  const before = liveLock ? null : fileFingerprint(PROD_STATE)
  const r = runRejectedDaemon({ stateFile: PROD_STATE, keepDataRoot: false })
  assert.equal(r.code, 3, '拒绝启动退出码应为 3')
  assert.match(r.stderr, /refuse: fake-stages on production state/, '应打印防误开闸提示')
  if (!liveLock) {
    const after = fileFingerprint(PROD_STATE)
    assert.equal(after.sha256, before?.sha256, '生产状态文件 sha 不得变化')
    assert.equal(after.size, before?.size, '生产状态文件 size 不得变化')
    assert.equal(after.mtimeNs, before?.mtimeNs, '生产状态文件 mtime 不得变化')
  }
})

test('5. 隔离负例：受保护文件指纹 A/B 逐位一致', () => {
  // 真实应用 daemon 运行时，生产状态本来就会持续落盘；此时只验证文件仍在。
  if (fs.existsSync(path.join(process.cwd(), 'pipeline_daemon.lock'))) {
    assert.ok(fs.existsSync(PROD_STATE), '生产状态文件应存在')
    return
  }
  const after = protectedFingerprints()
  assertProtectedUnchanged(FINGERPRINT_BEFORE, after)
})

/* ------------------------------------------------------------------ *
 * 2026-12-08 下载链路修复回归
 * ------------------------------------------------------------------ */

async function pollJob(
  d: ReturnType<typeof startPipelineDaemon>,
  jobId: string,
  pred: (job: any) => boolean,
  timeoutMs = 10000
): Promise<any> {
  const started = Date.now()
  for (;;) {
    const s = await d.request(req('pipeline.status'))
    const job = (s.result.jobs as any[]).find((j) => j.id === jobId)
    if (job && pred(job)) return job
    if (Date.now() - started > timeoutMs) throw new Error('pollJob 超时')
    await new Promise((r) => setTimeout(r, 200))
  }
}

test('6. cancel op：running 可停止 / statusText 与 downloadDir 在场 / retry 撤销取消', async () => {
  const root = tempDir('vt-pipe-cancel-')
  const d = startPipelineDaemon({ dataRoot: root, extraEnv: { VT_FAKE_STAGE_DELAY: '30' } })
  await d.ready

  const add = await d.request(req('pipeline.addLink', { url: 'https://example.com/cancel-me' }))
  assert.equal(add.ok, true)
  const jobId = add.result.jobId as string

  const running = await pollJob(d, jobId, (j) => j.status === 'running')
  assert.equal(typeof running.statusText, 'string')
  assert.ok(running.statusText.length > 0, 'statusText 必须非空')
  const snap = await d.request(req('pipeline.status'))
  assert.equal(typeof snap.result.downloadDir, 'string', '快照应带真实下载根 downloadDir')

  const cancel = await d.request(req('pipeline.cancel', { jobId }))
  assert.equal(cancel.ok, true)
  assert.equal(cancel.result.ok, true)
  assert.equal(cancel.result.cancelled, true)

  const cancelled = await pollJob(d, jobId, (j) => j.status === 'cancelled')
  assert.match(cancelled.statusText, /已取消/, '取消后卡片文本应如实显示已取消')
  const dl = cancelled.stages.find((s: any) => s.key === 'download')
  assert.equal(dl.state, 'cancelled')
  assert.match(dl.error, /用户已取消/)

  // 不在运行 → cancelled:false
  const cancel2 = await d.request(req('pipeline.cancel', { jobId }))
  assert.equal(cancel2.ok, true)
  assert.equal(cancel2.result.cancelled, false)

  // jobId 不存在 → job-not-found
  const miss = await d.request(req('pipeline.cancel', { jobId: 'link_nope' }))
  assert.equal(miss.ok, false)
  assert.equal(miss.error.code, 'job-not-found')

  // retry 清除取消标志，可再次运行
  const retry = await d.request(req('pipeline.retry', { jobId }))
  assert.equal(retry.ok, true)
  assert.equal(retry.result.ok, true)
  await pollJob(d, jobId, (j) => j.status === 'running')

  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  const code = await d.byePromise
  assert.equal(code, 0)
})

test('7. 状态口径回归：任一 done 不再判整条 done（审计 P0-1 反例）', async () => {
  const root = tempDir('vt-pipe-status-')
  const stateFile = path.join(root, 'data', 'pipeline_state.json')
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  const outFile = path.join(root, 'artifact.bin')
  fs.writeFileSync(outFile, 'x')

  const mk = (id: string, video: string, mut: (st: ReturnType<typeof emptyStages>) => void) => {
    const stages = emptyStages()
    mut(stages)
    return {
      id, name: id, dir: '', video, kind: 'link', url: 'https://example.com/' + id,
      chain: CHAIN, files: {}, created: Date.now() / 1000, status: '', bootstrap: false, stages
    }
  }
  const jobA = mk('link_missing', '', (st) => { st.download.state = 'done'; st.download.out = outFile })
  const jobB = mk('link_waiting', 'X', (st) => { st.download.state = 'done'; st.download.out = outFile })
  const jobC = mk('link_done', 'X', (st) => {
    for (const k of CHAIN) { st[k].state = 'done'; st[k].out = outFile }
  })
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1, saved: Date.now() / 1000, auto: false, ai_calib: true, workers: 3,
    dismissed: {}, jobs: { [jobA.id]: jobA, [jobB.id]: jobB, [jobC.id]: jobC }
  }), 'utf8')

  const d = startPipelineDaemon({ dataRoot: root, stateFile })
  await d.ready
  const snap = await d.request(req('pipeline.status'))
  const byId = new Map((snap.result.jobs as any[]).map((j) => [j.id, j]))
  const a = byId.get('link_missing')
  const b = byId.get('link_waiting')
  const c = byId.get('link_done')
  assert.equal(a.status, 'waiting')
  assert.match(a.statusText, /素材缺失/)
  assert.equal(b.status, 'waiting')
  assert.equal(b.statusText, '等待文件')
  assert.equal(c.status, 'done')
  assert.equal(c.statusText, '已完成')

  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  const code = await d.byePromise
  assert.equal(code, 0)
})

test('8. 多类型输入：文件/音频/字幕/txt/文件夹递归 + 智能跳步 + 持久化', async (t) => {
  const root = tempDir('vt-pipe-inputs-')
  const downloads = path.join(root, 'downloads')
  fs.mkdirSync(downloads, { recursive: true })
  fs.mkdirSync(path.join(root, 'userData'), { recursive: true })
  fs.writeFileSync(path.join(root, 'userData', 'settings.json'), JSON.stringify({ dirs: { download: downloads } }), 'utf8')

  const srt = (body: string) => `1\n00:00:01,000 --> 00:00:02,000\n${body}\n\n`
  fs.writeFileSync(path.join(downloads, 'a.mp4'), 'video')
  fs.writeFileSync(path.join(downloads, 'b.mp4'), 'video')
  fs.writeFileSync(path.join(downloads, 'b.srt'), srt('Original line'), 'utf8')
  fs.writeFileSync(path.join(downloads, 'c.srt'), srt('Original line\n中文译文'), 'utf8')
  fs.writeFileSync(path.join(downloads, 'd.mp3'), 'audio')
  fs.writeFileSync(path.join(downloads, 'links.txt'), '# comment\n\nhttps://example.com/1\nhttps://example.com/2\ninvalid\n', 'utf8')
  const folder = path.join(downloads, 'folder')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'x.mp4'), 'video')
  fs.writeFileSync(path.join(folder, 'y.srt'), srt('Folder line'), 'utf8')

  const d = startPipelineDaemon({ dataRoot: root })
  t.after(() => d.close())
  await d.ready
  const added = await d.request(req('pipeline.addInput', {
    paths: ['a.mp4', 'b.mp4', 'c.srt', 'd.mp3', 'links.txt', 'folder'].map((name) => path.join(downloads, name))
  }))
  assert.equal(added.ok, true)
  assert.equal(added.result.jobIds.length, 8)

  const snap = await d.request(req('pipeline.status'))
  const jobs = snap.result.jobs as any[]
  assert.equal(jobs.length, 8)
  const bySource = new Map(jobs.map((job) => [job.sourcePath, job]))
  const video = bySource.get(path.join(downloads, 'a.mp4'))
  const withSub = bySource.get(path.join(downloads, 'b.mp4'))
  const bilingual = bySource.get(path.join(downloads, 'c.srt'))
  const audio = bySource.get(path.join(downloads, 'd.mp3'))
  const nested = bySource.get(path.join(folder, 'x.mp4'))
  assert.equal(video.kind, 'video')
  assert.equal(withSub.kind, 'video')
  assert.equal(bilingual.kind, 'subtitle')
  assert.equal(audio.kind, 'audio')
  assert.equal(audio.skipPackage, true)
  assert.equal(audio.stages.some((stage: any) => stage.key === 'package'), false)
  assert.equal(nested.sourceRoot, folder)

  await pollJob(d, video.id, (job) => job.stages.find((s: any) => s.key === 'transcribe')?.state === 'done')
  await pollJob(d, withSub.id, (job) => job.stages.find((s: any) => s.key === 'transcribe')?.state === 'skipped')
  await pollJob(d, bilingual.id, (job) => job.stages.find((s: any) => s.key === 'translate')?.state === 'skipped')

  const again = await d.request(req('pipeline.addInput', { paths: [path.join(downloads, 'a.mp4')] }))
  assert.equal(again.ok, true)
  assert.deepEqual(again.result.jobIds, [video.id])

  const text = await d.request(req('pipeline.addText', { text: '# skip\n\nhttps://example.com/3\n' }))
  assert.equal(text.ok, true)
  assert.equal(text.result.jobIds.length, 1)

  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  assert.equal(await d.byePromise, 0)

  const restarted = startPipelineDaemon({ dataRoot: root })
  t.after(() => restarted.close())
  await restarted.ready
  const restored = await restarted.request(req('pipeline.status'))
  assert.equal(restored.result.jobs.length, 9)
  assert.equal((restored.result.jobs as any[]).find((job) => job.id === audio.id).kind, 'audio')
  const quit2 = await restarted.request(req('pipeline.quit'))
  assert.equal(quit2.ok, true)
  assert.equal(await restarted.byePromise, 0)
})

test('9. 分阶段独立并发：setter、快照、越界拒绝与重启持久化', async (t) => {
  const root = tempDir('vt-pipe-workers-')
  const d = startPipelineDaemon({ dataRoot: root })
  t.after(() => d.close())
  await d.ready
  const asr = await d.request(req('pipeline.setAsrWorkers', { workers: 2 }))
  assert.equal(asr.ok, true)
  assert.equal(asr.result.workers, 2)
  const calib = await d.request(req('pipeline.setCalibWorkers', { workers: 3 }))
  assert.equal(calib.ok, true)
  assert.equal(calib.result.workers, 3)
  const download = await d.request(req('pipeline.setDownloadWorkers', { workers: 2 }))
  assert.equal(download.ok, true, JSON.stringify(download))
  const publish = await d.request(req('pipeline.setPublishWorkers', { workers: 2 }))
  assert.equal(publish.ok, true)
  const output = await d.request(req('pipeline.setOutputWorkers', { workers: 2 }))
  assert.equal(output.ok, true)
  const snap = await d.request(req('pipeline.status'))
  assert.equal(snap.result.asrWorkers, 2)
  assert.equal(snap.result.calibWorkers, 3)
  assert.equal(snap.result.downloadWorkers, 2)
  assert.equal(snap.result.publishWorkers, 2)
  assert.equal(snap.result.outputWorkers, 2)
  const bad = await d.request(req('pipeline.setAsrWorkers', { workers: 9 }))
  assert.equal(bad.ok, false)
  assert.equal(bad.error.code, 'workers-out-of-range')
  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  assert.equal(await d.byePromise, 0)

  const restarted = startPipelineDaemon({ dataRoot: root })
  t.after(() => restarted.close())
  await restarted.ready
  const restored = await restarted.request(req('pipeline.status'))
  assert.equal(restored.result.asrWorkers, 2)
  assert.equal(restored.result.calibWorkers, 3)
  assert.equal(restored.result.downloadWorkers, 2)
  assert.equal(restored.result.publishWorkers, 2)
  assert.equal(restored.result.outputWorkers, 2)
  const quit2 = await restarted.request(req('pipeline.quit'))
  assert.equal(quit2.ok, true)
  assert.equal(await restarted.byePromise, 0)
})

test('10. 项目级去重：同目录视频/原文字幕/双语字幕只留最高进度任务', async (t) => {
  const root = tempDir('vt-pipe-project-')
  const downloads = path.join(root, 'downloads')
  fs.mkdirSync(downloads, { recursive: true })
  fs.mkdirSync(path.join(root, 'userData'), { recursive: true })
  fs.writeFileSync(path.join(root, 'userData', 'settings.json'), JSON.stringify({ dirs: { download: downloads } }), 'utf8')
  fs.writeFileSync(path.join(downloads, 'clip.mp4'), 'video')
  fs.writeFileSync(path.join(downloads, 'clip_en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOriginal line\n\n', 'utf8')
  fs.writeFileSync(path.join(downloads, 'clip_en.zh.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOriginal line\n中文译文\n\n', 'utf8')
  fs.writeFileSync(path.join(downloads, 'clip2.mp4'), 'video')
  const other = path.join(downloads, 'other')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'clip_en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOther\n\n', 'utf8')

  const d = startPipelineDaemon({ dataRoot: root })
  t.after(() => d.close())
  await d.ready
  const added = await d.request(req('pipeline.addInput', {
    paths: ['clip.mp4', 'clip_en.srt', 'clip_en.zh.srt', 'clip2.mp4', 'other/clip_en.srt']
      .map((name) => path.join(downloads, name))
  }))
  assert.equal(added.ok, true)
  assert.equal(added.result.jobIds.length, 3)
  const snap = await d.request(req('pipeline.status'))
  const jobs = snap.result.jobs as any[]
  assert.equal(jobs.length, 3)
  const winner = jobs.find((job) => job.sourcePath === path.join(downloads, 'clip_en.zh.srt'))
  assert.ok(winner)
  assert.equal(winner.kind, 'subtitle')
  assert.equal(winner.stages.some((stage: any) => stage.key === 'transcribe' || stage.key === 'package'), false)
  assert.equal(jobs.some((job) => job.sourcePath === path.join(downloads, 'clip.mp4')), false)
  assert.equal(jobs.some((job) => job.sourcePath === path.join(downloads, 'clip_en.srt')), false)
  assert.equal(jobs.filter((job) => job.sourcePath === path.join(other, 'clip_en.srt')).length, 1)

  const again = await d.request(req('pipeline.addInput', { paths: [path.join(downloads, 'clip_en.zh.srt')] }))
  assert.equal(again.ok, true)
  assert.deepEqual(again.result.jobIds, [winner.id])
  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  assert.equal(await d.byePromise, 0)
})

test('11. 存量重复任务合并：失败项不压过同阶段可执行项', async (t) => {
  const root = tempDir('vt-pipe-existing-')
  const dir = path.join(root, 'downloads')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(root, 'data'), { recursive: true })
  fs.mkdirSync(path.join(root, 'userData'), { recursive: true })
  fs.writeFileSync(path.join(root, 'userData', 'settings.json'), JSON.stringify({ dirs: { download: dir } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'clip.mp4'), 'video')
  fs.writeFileSync(path.join(dir, 'clip_en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOriginal\n\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'clip_en.zh.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOriginal\n中文\n\n', 'utf8')
  const now = Date.now() / 1000
  const makeJob = (id: string, name: string, kind: string, sourcePath: string, chain: string[], states: Record<string, string>) => ({
    id, name, kind, source_path: sourcePath, dir, video: kind === 'video' ? sourcePath : '', url: '',
    chain, files: { subtitle: kind === 'subtitle' ? [sourcePath] : [] }, created: now,
    status: '', bootstrap: false,
    stages: Object.fromEntries(chain.map((key) => [key, {
      state: states[key] || 'waiting', error: '', reason: '', out: '', ts: now
    }]))
  })
  const state = {
    version: 2, saved: now, auto: false, ai_calib: true, workers: 3,
    asr_workers: 1, calib_workers: 1, dismissed: {},
    jobs: {
      file_video: makeJob('file_video', 'clip', 'video', path.join(dir, 'clip.mp4'),
        ['transcribe', 'translate', 'calib1', 'calib2', 'publish', 'package'], { transcribe: 'ready' }),
      file_en: makeJob('file_en', 'clip_en', 'subtitle', path.join(dir, 'clip_en.srt'),
        ['translate', 'calib1', 'calib2', 'publish'], { translate: 'done', calib1: 'waiting' }),
      file_en_zh: makeJob('file_en_zh', 'clip_en.zh', 'subtitle', path.join(dir, 'clip_en.zh.srt'),
        ['translate', 'calib1', 'calib2', 'publish'], { translate: 'skipped', calib1: 'failed' })
    }
  }
  fs.writeFileSync(path.join(root, 'data', 'pipeline_state.json'), JSON.stringify(state), 'utf8')
  const d = startPipelineDaemon({ dataRoot: root })
  t.after(() => d.close())
  await d.ready
  const snap = await d.request(req('pipeline.status'))
  const jobs = snap.result.jobs as any[]
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].sourcePath, path.join(dir, 'clip_en.srt'))
  assert.equal(jobs[0].kind, 'subtitle')
  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  assert.equal(await d.byePromise, 0)
})

test('12. 关闭目录自动接管：下载目录视频不建任务，显式添加才处理', async (t) => {
  const root = tempDir('vt-pipe-no-watch-')
  const downloads = path.join(root, 'downloads')
  fs.mkdirSync(downloads, { recursive: true })
  fs.mkdirSync(path.join(root, 'userData'), { recursive: true })
  fs.writeFileSync(path.join(root, 'userData', 'settings.json'), JSON.stringify({ dirs: { download: downloads } }), 'utf8')
  fs.writeFileSync(path.join(downloads, 'uninput.mp4'), 'video')
  fs.writeFileSync(path.join(downloads, 'uninput.srt'), '1\n00:00:01,000 --> 00:00:02,000\nOriginal\n\n', 'utf8')
  const d = startPipelineDaemon({ dataRoot: root })
  t.after(() => d.close())
  await d.ready
  const empty = await d.request(req('pipeline.status'))
  assert.equal(empty.result.jobs.length, 0)
  const scan = await d.request(req('pipeline.scan'))
  assert.equal(scan.ok, true)
  assert.equal(scan.result.jobsCount, 0)
  const added = await d.request(req('pipeline.addInput', { paths: [path.join(downloads, 'uninput.mp4')] }))
  assert.equal(added.ok, true)
  assert.equal(added.result.jobIds.length, 1)
  const snap = await d.request(req('pipeline.status'))
  assert.equal(snap.result.jobs.length, 1)
  assert.equal(snap.result.jobs[0].kind, 'video')
  const quit = await d.request(req('pipeline.quit'))
  assert.equal(quit.ok, true)
  assert.equal(await d.byePromise, 0)
})
