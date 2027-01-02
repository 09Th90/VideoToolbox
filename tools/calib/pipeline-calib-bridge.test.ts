/**
 * 主进程流水线校准桥单测：不启动 Electron / 真实内核，用伪 runner + settings 覆盖。
 * 运行：node --import tsx --test tools/calib/pipeline-calib-bridge.test.ts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  cancelPipelineCalibJobs,
  handleCalibAgentCommand,
  handleHermesEventForTest,
  handlePipelineCalibCall,
  listCalibJobs,
  resetCalibJobIpcForTest,
  setCalibJobIpcTestOverridesForTest,
  setPipelineCalibLogSink
} from '../../apps/desktop/src/main/services/calib-job-ipc'
import type {
  HermesJobStatus,
  HermesSettingsSnapshot,
  HermesStartOptions
} from '../../apps/desktop/src/main/services/hermes-types'

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-pipeline-calib-bridge-'))
const sourcePath = path.join(tempDir, 'sample.srt')
const outPath = path.join(tempDir, 'sample.calib.srt')
fs.writeFileSync(sourcePath, '1\n00:00:00,000 --> 00:00:01,000\n你好\n', 'utf8')

function makeSettings(): HermesSettingsSnapshot {
  return {
    ai: { enabled: true, baseUrl: 'http://127.0.0.1:1/v1', key: 'test-key', textModel: 'test-model' },
    calib: {
      chunkCues: 77,
      maxChars: 8888,
      style: 'term-locked',
      webEnabled: false,
      reasoningEffort: 'high',
      modeKey: 'bi',
      mediaEnabled: true,
      clusterEnabled: true,
      clusterModels: ['m1', 'm2'],
      fixEn: true,
      report: true,
      statsOnly: false
    },
    hermes: { enabled: true, backgroundReview: false }
  }
}

interface FakeRuntime {
  status: HermesJobStatus
  stageText: string
  progress: number
  planTotal: number
  committed: number
  totalCues: number
  changedCues: number
  outPath: string
  error: string
}

class FakeRunner {
  busy = false
  startCalls: Array<{ opts: HermesStartOptions; settings: HermesSettingsSnapshot }> = []
  cancelCalls: string[] = []
  runtime: FakeRuntime | null = null
  jobSeq = 0

  hasRunningJob(): boolean {
    return this.busy
  }

  start(opts: HermesStartOptions, settings: HermesSettingsSnapshot): { jobId: string; outPath: string } {
    if (this.busy) throw new Error('已有校准作业正在运行，请等待其完成或先取消当前作业')
    this.busy = true
    this.jobSeq += 1
    const jobId = `20270102-000000-${String(this.jobSeq).padStart(2, '0')}`
    const target = opts.out || path.join(tempDir, `${jobId}.srt`)
    this.startCalls.push({ opts, settings })
    this.runtime = {
      status: 'running',
      stageText: '准备中',
      progress: 0,
      planTotal: 0,
      committed: 0,
      totalCues: 0,
      changedCues: 0,
      outPath: target,
      error: ''
    }
    return { jobId, outPath: target }
  }

  cancel(jobId: string): boolean {
    this.cancelCalls.push(jobId)
    if (!this.busy || !this.runtime) return false
    this.busy = false
    this.runtime.status = 'cancelled'
    this.runtime.error = '已取消'
    return true
  }

  getJobRuntime(jobId: string): FakeRuntime | null {
    if (!this.runtime || !jobId) return null
    return this.runtime
  }
}

function setup(overrides: { busy?: boolean } = {}): { runner: FakeRunner; settings: HermesSettingsSnapshot } {
  resetCalibJobIpcForTest()
  const runner = new FakeRunner()
  runner.busy = overrides.busy === true
  const settings = makeSettings()
  setCalibJobIpcTestOverridesForTest({ runner: runner as never, settings })
  return { runner, settings }
}

async function startPipelineJob(pass: 1 | 2 = 1): Promise<string> {
  const started = await handlePipelineCalibCall('calib.round.start', {
    sourcePath,
    outPath,
    mode: 'bi',
    pass
  })
  assert.equal(started.ok, true, `start 失败：${JSON.stringify(started)}`)
  return String((started.result as Record<string, unknown>).jobId)
}

test('start：参数映射到同一个 HermesRunner/设置单一真源，作业标注 pipeline 且不出现在校准页列表', async () => {
  const { runner, settings } = setup()
  const started = await handlePipelineCalibCall('calib.round.start', {
    sourcePath,
    outPath,
    mode: 'bi',
    pass: 2
  })
  assert.equal(started.ok, true)
  const result = started.result as Record<string, unknown>
  assert.ok(typeof result.jobId === 'string' && result.jobId.length > 0)
  assert.equal(result.outPath, outPath)
  assert.equal(runner.startCalls.length, 1)
  const { opts, settings: usedSettings } = runner.startCalls[0]
  assert.equal(opts.src, sourcePath)
  assert.equal(opts.out, outPath)
  assert.equal(opts.modeKey, 'bi')
  assert.equal(opts.pass, 2)
  assert.equal(opts.fixEn, settings.calib.fixEn)
  assert.equal(opts.report, settings.calib.report)
  assert.equal(opts.statsOnly, settings.calib.statsOnly)
  assert.equal(opts.mediaEnabled, settings.calib.mediaEnabled)
  assert.equal(opts.clusterEnabled, settings.calib.clusterEnabled)
  assert.equal(usedSettings, settings)

  const pipelineJobs = listCalibJobs()
  assert.equal(pipelineJobs.length, 1)
  assert.equal(pipelineJobs[0].origin, 'pipeline')
  assert.equal(pipelineJobs[0].pass, 2)

  const uiStatus = await handleCalibAgentCommand({ action: 'status' })
  assert.equal(uiStatus.ok, true)
  assert.deepEqual(uiStatus.jobs, [], '流水线作业不能混进校准页的 UI 作业列表')
})

test('start：非法参数与内核 busy 返回结构化错误，不误报失败', async () => {
  setup()
  const missing = await handlePipelineCalibCall('calib.round.start', { outPath, mode: 'bi' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error?.code, 'invalid-request')

  const badMode = await handlePipelineCalibCall('calib.round.start', { sourcePath, outPath, mode: 'not-a-mode' })
  assert.equal(badMode.ok, false)
  assert.equal(badMode.error?.code, 'invalid-mode')

  const busy = setup({ busy: true })
  const busyResult = await handlePipelineCalibCall('calib.round.start', { sourcePath, outPath, mode: 'bi' })
  assert.equal(busyResult.ok, false)
  assert.equal(busyResult.error?.code, 'busy')
  assert.equal(busy.runner.startCalls.length, 0)

  const unknown = await handlePipelineCalibCall('calib.round.unknown', {})
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error?.code, 'unknown-method')
})

test('status：同步 Hermes planTotal/committed/totalCues/changedCues 并保留 running 状态', async () => {
  const { runner } = setup()
  const jobId = await startPipelineJob(1)
  if (runner.runtime) {
    runner.runtime.stageText = '校准块 5/12'
    runner.runtime.progress = 40
    runner.runtime.planTotal = 12
    runner.runtime.committed = 5
    runner.runtime.totalCues = 100
    runner.runtime.changedCues = 2
  }
  const status = await handlePipelineCalibCall('calib.round.status', { jobId })
  assert.equal(status.ok, true)
  const result = status.result as Record<string, unknown>
  assert.equal(result.jobId, jobId)
  assert.equal(result.state, 'running')
  assert.equal(result.stage, '校准块 5/12')
  assert.equal(result.planTotal, 12)
  assert.equal(result.committed, 5)
  assert.equal(result.totalCues, 100)
  assert.equal(result.changedCues, 2)
  assert.equal(result.progress, 40)
  assert.equal(result.outPath, outPath)

  const missing = await handlePipelineCalibCall('calib.round.status', { jobId: 'no-such-job' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error?.code, 'job-not-found')
})

test('cancel：流水线桥只取消 pipeline 作业；校准页 cancel 拒绝操作流水线作业', async () => {
  const { runner } = setup()
  const jobId = await startPipelineJob(1)

  const uiCancel = await handleCalibAgentCommand({ action: 'cancel', jobId })
  assert.equal(uiCancel.ok, false)
  assert.equal(runner.cancelCalls.length, 0)

  const cancel = await handlePipelineCalibCall('calib.round.cancel', { jobId })
  assert.equal(cancel.ok, true)
  assert.deepEqual(cancel.result, { jobId, cancelled: true })
  assert.deepEqual(runner.cancelCalls, [jobId])

  const again = await handlePipelineCalibCall('calib.round.cancel', { jobId })
  assert.equal(again.ok, true)
  assert.deepEqual(again.result, { jobId, cancelled: false })
})

test('事件隔离：流水线作业事件只进流水线日志，过滤思考链/流式文本与重复阶段，不触达渲染层', async () => {
  const { runner } = setup()
  const jobId = await startPipelineJob(1)
  const logs: Array<{ level: string; message: string }> = []
  setPipelineCalibLogSink((level, message) => logs.push({ level, message }))

  handleHermesEventForTest({ kind: 'log', jobId, time: '10:00:00', text: '模型内部思考', tone: 'think' })
  handleHermesEventForTest({ kind: 'log', jobId, time: '10:00:01', text: '流式片段', tone: 'info', key: 'reasoning' })
  handleHermesEventForTest({ kind: 'log', jobId, time: '10:00:02', text: 'calib_commit_chunk 完成', tone: 'ok' })
  handleHermesEventForTest({ kind: 'stage', jobId, stage: '校准块 1/12', progress: 8 })
  handleHermesEventForTest({ kind: 'stage', jobId, stage: '校准块 1/12', progress: 8 })

  assert.deepEqual(logs, [
    { level: 'ok', message: '[校准] calib_commit_chunk 完成' },
    { level: 'dim', message: '[校准] 校准块 1/12' }
  ])

  if (runner.runtime) {
    runner.runtime.planTotal = 12
    runner.runtime.committed = 12
    runner.busy = false
  }
  handleHermesEventForTest({
    kind: 'done',
    jobId,
    info: { status: 'done', outPath, totalCues: 100, changedCues: 3 }
  })
  const status = await handlePipelineCalibCall('calib.round.status', { jobId })
  assert.equal(status.ok, true)
  assert.equal((status.result as Record<string, unknown>).state, 'done')
  assert.equal((status.result as Record<string, unknown>).outPath, outPath)
})

test('daemon 会话回收：cancelPipelineCalibJobs 只取消运行中的 pipeline 作业', async () => {
  const { runner } = setup()
  const jobId = await startPipelineJob(1)
  const cancelled = cancelPipelineCalibJobs()
  assert.equal(cancelled, 1)
  assert.deepEqual(runner.cancelCalls, [jobId])
  const again = cancelPipelineCalibJobs()
  assert.equal(again, 0)
})
