// @version 4.22.5

/**
 * 转录 → 声纹筛选执行链的接线测试（Round13）。
 *
 * 覆盖：开关关闭 / auto_filter 关闭 / 名单为空 / 开启命中 / 熔断 / 引擎失败 / 全局 off。
 * 一律用注入的 fake runner 与 fake filter，不起真实 Python 进程；
 * 真实引擎路径由 tools/voiceprint/filter-real.test.ts 覆盖。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { transcribeSubtitles } from '../../apps/desktop/src/main/services/subtitle-python'
import type { PythonCliOutcome } from '../../apps/desktop/src/main/services/python-cli'
import type {
  VoiceprintFilterRequest,
  VoiceprintFilterResult
} from '../../apps/desktop/src/main/services/voiceprint-filter'

const createdDirs: string[] = []

function tempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vt_chain_${tag}_`))
  createdDirs.push(dir)
  return dir
}

// 失败/中断的测试也必须收尾：曾经因为不清理，Temp 里堆了上千个
// vt_chain_aborted_* 目录。这里统一在进程退出前删掉。
test.after(() => {
  for (const dir of createdDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function writeSelection(dir: string, obj: Record<string, unknown> | string): void {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'selection.json')
  fs.writeFileSync(file, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8')
}

function okStats(overrides: Record<string, unknown> = {}) {
  return {
    out: 'X:\\out\\ep01_主播.srt',
    total: 10,
    keep: 7,
    review: 2,
    drop: 1,
    keptTotal: 9,
    mode: 'precision' as const,
    keepRatio: 0.9,
    minKeepRatio: 0.05,
    aborted: false,
    keptPath: null,
    reviewPath: null,
    threshold: 0.55,
    thresholdSource: 'factory',
    templates: ['EmiMatcha'],
    ...overrides
  }
}

/** 模拟 Python 服务的 transcribe 成功信封。 */
function transcribeRunner(srtPath: string, srcName: string) {
  const calls: string[] = []
  const runner = async (call: {
    request: { requestId: string; op: string; params: Record<string, unknown> }
  }): Promise<PythonCliOutcome> => {
    calls.push(call.request.op)
    const envelope = {
      version: '1.0.0',
      requestId: call.request.requestId,
      op: 'transcribe',
      ok: true,
      status: 'ok',
      error: null,
      result: {
        jobs: [
          {
            name: srcName,
            output: srtPath,
            count: 3,
            language: 'zh',
            durationSec: 3,
            error: null
          }
        ],
        active: null,
        failed: 0,
        total: 1
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify(envelope),
      stderr: '',
      timedOut: false,
      durationMs: 1
    }
  }
  return { runner, calls }
}

function fixture(tag: string) {
  const root = tempDir(tag)
  const src = path.join(root, 'ep01.mp4')
  fs.writeFileSync(src, 'fake-media', 'utf8')
  const srt = path.join(root, 'ep01.srt')
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nhi\n', 'utf8')
  const vpDir = path.join(root, 'voiceprint')
  return { root, src, srt, vpDir }
}

test('auto_filter=false：不调用筛选，日志说明跳过', async () => {
  const f = fixture('off_select')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: false })
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  const logs: string[] = []
  let called = 0
  const result = await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      onLog: (_s, text) => logs.push(text),
      voiceprintFilter: async () => {
        called += 1
        return { ok: true, stats: okStats() }
      }
    }
  )
  assert.equal(result.ok, true)
  assert.equal(called, 0)
  assert.ok(logs.some((l) => l.includes('跳过') && l.includes('auto_filter')), logs.join('\n'))
})

test('名单为空：不调用筛选', async () => {
  const f = fixture('empty_list')
  writeSelection(f.vpDir, { enabled: [], auto_filter: true })
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  let called = 0
  const result = await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      voiceprintFilter: async () => {
        called += 1
        return { ok: true, stats: okStats() }
      }
    }
  )
  assert.equal(result.ok, true)
  assert.equal(called, 0)
})

test('selection.json 缺失：不调用筛选', async () => {
  const f = fixture('missing')
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  let called = 0
  await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      voiceprintFilter: async () => {
        called += 1
        return { ok: true, stats: okStats() }
      }
    }
  )
  assert.equal(called, 0)
})

test('开启且名单非空：按 src/srt/模板/模式调用一次，成功落日志', async () => {
  const f = fixture('hit')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha', 'Kiri Ahri'], auto_filter: true, filter_mode: 'recall' })
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  const requests: VoiceprintFilterRequest[] = []
  const logs: string[] = []
  const result = await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      onLog: (_s, text) => logs.push(text),
      voiceprintFilter: async (request) => {
        requests.push(request)
        return { ok: true, stats: okStats({ mode: 'recall', review: 2 }) }
      }
    }
  )
  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].src, f.src)
  assert.equal(requests[0].srtPath, f.srt)
  assert.deepEqual(requests[0].templates, ['EmiMatcha', 'Kiri Ahri'])
  assert.equal(requests[0].mode, 'recall')
  assert.ok(logs.some((l) => l.includes('[声纹] 完成')), logs.join('\n'))
})

test('熔断 aborted=true：不覆盖成品，落「疑似误杀」日志', async () => {
  const f = fixture('aborted')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: true })
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  const logs: string[] = []
  const before = fs.readFileSync(f.srt, 'utf8')
  const result = await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      onLog: (_s, text) => logs.push(text),
      voiceprintFilter: async () => ({
        ok: true,
        stats: okStats({ aborted: true, keepRatio: 0.01, keptPath: path.join(f.root, 'ep01_疑似误杀.srt') })
      })
    }
  )
  assert.equal(result.ok, true)
  assert.equal(fs.readFileSync(f.srt, 'utf8'), before)
  assert.ok(logs.some((l) => l.includes('疑似误杀') && l.includes('成品未改动')), logs.join('\n'))
})

test('筛选失败：不影响转录结果，原字幕保留', async () => {
  const f = fixture('engine_error')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: true })
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  const logs: string[] = []
  const before = fs.readFileSync(f.srt, 'utf8')
  const result: VoiceprintFilterResult = { ok: false, code: 'engine-error', error: '模型不可用' }
  const outcome = await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      onLog: (_s, text) => logs.push(text),
      voiceprintFilter: async () => result
    }
  )
  assert.equal(outcome.ok, true)
  assert.equal(outcome.jobs[0].out, f.srt)
  assert.equal(fs.readFileSync(f.srt, 'utf8'), before)
  assert.ok(logs.some((l) => l.includes('筛选失败') && l.includes('原字幕保留未改动')), logs.join('\n'))
})

test('全局开关 VT_VOICEPRINT_FILTER=off：即使开关与名单都开启也不调用', async () => {
  const f = fixture('global_off')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: true })
  const { runner } = transcribeRunner(f.srt, path.basename(f.src))
  let called = 0
  const previous = process.env.VT_VOICEPRINT_FILTER
  process.env.VT_VOICEPRINT_FILTER = 'off'
  try {
    await transcribeSubtitles(
      { files: [f.src] },
      {
        runner,
        voiceprintDir: f.vpDir,
        voiceprintFilter: async () => {
          called += 1
          return { ok: true, stats: okStats() }
        }
      }
    )
  } finally {
    if (previous === undefined) delete process.env.VT_VOICEPRINT_FILTER
    else process.env.VT_VOICEPRINT_FILTER = previous
  }
  assert.equal(called, 0)
})
