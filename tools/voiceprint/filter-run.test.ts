// @version 4.22.5

/**
 * test:voiceprint:filter-run —— 筛选执行链（runVoiceprintFilter）。
 *
 * 注入 fake runner，覆盖：
 * 1. stats 映射透传（含 aborted:true 熔断分支）；
 * 2. engine-error / timeout 错误码原样透出；
 * 3. invalid-request（空 templates / 缺 src / 缺 srtPath）在进入 runner 前拦截；
 * 4. 失败隔离：任何失败路径都不删除 / 改写已产出的原 SRT（mtime + 内容快照比对）。
 *
 * 运行：node --import tsx --test tools/voiceprint/filter-run.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  runVoiceprintFilter,
  type VoiceprintFilterRequest,
  type VoiceprintFilterResult,
  type VoiceprintFilterStats
} from '../../apps/desktop/src/main/services/voiceprint-filter'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-vp-run-'))
}

function stats(overrides: Partial<VoiceprintFilterStats> = {}): VoiceprintFilterStats {
  return {
    out: 'D:\\素材\\demo_主播.srt',
    total: 6,
    keep: 4,
    review: 1,
    drop: 1,
    keptTotal: 5,
    mode: 'precision',
    keepRatio: 5 / 6,
    minKeepRatio: 0.05,
    aborted: false,
    keptPath: null,
    reviewPath: 'D:\\素材\\demo_待复核.srt',
    threshold: 0.55,
    thresholdSource: 'factory',
    templates: ['EmiMatcha'],
    ...overrides
  }
}

function baseRequest(dir: string): VoiceprintFilterRequest {
  return {
    src: path.join(dir, 'demo.mp4'),
    srtPath: path.join(dir, 'demo.srt'),
    templates: ['EmiMatcha', 'kukkikaze'],
    mode: 'recall',
    outPath: path.join(dir, 'demo_主播.srt'),
    minKeepRatio: 0,
    inPlaceBackup: path.join(dir, 'demo.backup.srt')
  }
}

test('成功：stats 字段原样透传，runner 收到装配后的请求', async () => {
  const dir = tempDir()
  const request = baseRequest(dir)
  let seen: VoiceprintFilterRequest | null = null
  const runner = async (req: VoiceprintFilterRequest): Promise<VoiceprintFilterResult> => {
    seen = req
    return { ok: true, stats: stats() }
  }

  const result = await runVoiceprintFilter(request, { runner })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.stats.keep, 4)
  assert.equal(result.stats.keptTotal, 5)
  assert.equal(result.stats.aborted, false)
  assert.deepEqual(seen?.templates, ['EmiMatcha', 'kukkikaze'])
  assert.equal(seen?.mode, 'recall')
  assert.equal(seen?.minKeepRatio, 0)
  assert.equal(seen?.inPlaceBackup, path.join(dir, 'demo.backup.srt'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('熔断分支：aborted:true 的 stats 完整保留（keptPath 指向疑似误杀候选）', async () => {
  const dir = tempDir()
  const abortedStats = stats({
    aborted: true,
    out: null,
    keptPath: path.join(dir, 'demo_疑似误杀.srt'),
    reviewPath: null,
    keepRatio: 0.0,
    keep: 0,
    review: 0,
    keptTotal: 0
  })
  const runner = async (): Promise<VoiceprintFilterResult> => ({ ok: true, stats: abortedStats })

  const result = await runVoiceprintFilter(baseRequest(dir), { runner })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.stats.aborted, true)
  assert.equal(result.stats.keep, 0)
  assert.equal(result.stats.keptPath, path.join(dir, 'demo_疑似误杀.srt'))
  assert.equal(result.stats.out, null)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('engine-error：错误码与 detail 原样透出', async () => {
  const dir = tempDir()
  const runner = async (): Promise<VoiceprintFilterResult> => ({
    ok: false,
    code: 'engine-error',
    error: '字幕里没有解析到任何 cue',
    detail: 'Traceback 尾部…'
  })
  const result = await runVoiceprintFilter(baseRequest(dir), { runner })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'engine-error')
  assert.equal(result.error, '字幕里没有解析到任何 cue')
  assert.equal(result.detail, 'Traceback 尾部…')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('timeout：超时码原样透出，runner 不需要自己判超时', async () => {
  const dir = tempDir()
  const runner = async (): Promise<VoiceprintFilterResult> => ({
    ok: false,
    code: 'timeout',
    error: '声纹筛选超时（15 分钟），已终止引擎进程。'
  })
  const result = await runVoiceprintFilter(baseRequest(dir), { runner })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'timeout')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('invalid-request：空 templates / 缺 src / 缺 srtPath 一律拦截，runner 零调用', async () => {
  const dir = tempDir()
  const cases: VoiceprintFilterRequest[] = [
    { ...baseRequest(dir), templates: [] },
    { ...baseRequest(dir), src: '   ' },
    { ...baseRequest(dir), srtPath: '' }
  ]
  for (const request of cases) {
    let calls = 0
    const runner = async (): Promise<VoiceprintFilterResult> => {
      calls += 1
      return { ok: true, stats: stats() }
    }
    const result = await runVoiceprintFilter(request, { runner })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'invalid-request')
    }
    assert.equal(calls, 0, '非法入参不得进入执行器')
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

test('失败隔离：engine-error / timeout 后原 SRT 内容与 mtime 均不变', async () => {
  const dir = tempDir()
  const srtPath = path.join(dir, 'demo.srt')
  const original = [
    '1',
    '00:00:00,000 --> 00:00:01,000',
    '第一条字幕',
    '',
    '2',
    '00:00:01,000 --> 00:00:02,000',
    '第二条字幕',
    ''
  ].join('\r\n')
  fs.writeFileSync(srtPath, original, 'utf8')
  const before = fs.statSync(srtPath)
  const beforeContent = fs.readFileSync(srtPath, 'utf8')

  const failingRunners: Array<() => Promise<VoiceprintFilterResult>> = [
    async () => ({ ok: false, code: 'engine-error', error: 'boom' }),
    async () => ({ ok: false, code: 'timeout', error: 'timeout' })
  ]
  for (const runner of failingRunners) {
    const result = await runVoiceprintFilter({ ...baseRequest(dir), srtPath }, { runner })
    assert.equal(result.ok, false)
    const after = fs.statSync(srtPath)
    const afterContent = fs.readFileSync(srtPath, 'utf8')
    assert.equal(afterContent, beforeContent, '失败路径不得改写原 SRT 内容')
    assert.equal(after.mtimeMs, before.mtimeMs, '失败路径不得触碰原 SRT mtime')
    assert.equal(after.size, before.size)
  }
  fs.rmSync(dir, { recursive: true, force: true })
})
