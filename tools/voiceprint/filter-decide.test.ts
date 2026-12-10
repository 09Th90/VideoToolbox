// @version 4.22.5

/**
 * test:voiceprint:filter-decide —— 筛选触发决策（resolveFilterDecision / readSelectionState）。
 *
 * 覆盖六种 selection.json 形态：
 * 1. 文件缺失；2. auto_filter=false；3. auto_filter=true + 空名单；
 * 4. auto_filter=true + 名单（precision）；5. filter_mode=recall；6. 损坏 JSON。
 * 并证明：run:false 时调用方不会触碰注入的执行器（零 spawn / 零 runner 调用）。
 *
 * 运行：node --import tsx --test tools/voiceprint/filter-decide.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  readSelectionState,
  resolveFilterDecision,
  runVoiceprintFilter,
  type VoiceprintFilterRequest,
  type VoiceprintFilterResult
} from '../../apps/desktop/src/main/services/voiceprint-filter'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-vp-decide-'))
}

function writeSelection(dir: string, body: string): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'selection.json'), body, 'utf8')
}

const REQUEST: VoiceprintFilterRequest = {
  src: 'D:\\素材\\demo.mp4',
  srtPath: 'D:\\素材\\demo.srt',
  templates: ['EmiMatcha']
}

test('决策：文件缺失 → run:false，reason 明确，不跑任何执行器', () => {
  const dir = tempDir()
  const decision = resolveFilterDecision(dir)
  assert.equal(decision.run, false)
  assert.match(decision.reason, /不存在/)
  assert.deepEqual(decision.templates, [])
  assert.equal(decision.mode, 'precision')
  assert.deepEqual(readSelectionState(dir), { autoFilter: false, enabled: [], filterMode: 'precision' })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('决策：auto_filter=false → run:false，名单保留在状态里但不触发', () => {
  const dir = tempDir()
  writeSelection(dir, JSON.stringify({ auto_filter: false, enabled: ['EmiMatcha'], filter_mode: 'recall' }))
  const decision = resolveFilterDecision(dir)
  assert.equal(decision.run, false)
  assert.match(decision.reason, /auto_filter/)
  assert.deepEqual(decision.templates, [])
  assert.equal(decision.mode, 'recall')
  const state = readSelectionState(dir)
  assert.equal(state.autoFilter, false)
  assert.deepEqual(state.enabled, ['EmiMatcha'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('决策：auto_filter=true + 空名单 → run:false，reason 指向名单为空', () => {
  const dir = tempDir()
  writeSelection(dir, JSON.stringify({ auto_filter: true, enabled: [] }))
  const decision = resolveFilterDecision(dir)
  assert.equal(decision.run, false)
  assert.match(decision.reason, /名单为空/)
  assert.deepEqual(decision.templates, [])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('决策：auto_filter=true + 名单 → run:true，模板名归一保序去重', () => {
  const dir = tempDir()
  writeSelection(
    dir,
    JSON.stringify({ auto_filter: true, enabled: [' EmiMatcha ', 'kukkikaze', 'EmiMatcha', ''], filter_mode: 'precision' })
  )
  const decision = resolveFilterDecision(dir)
  assert.equal(decision.run, true)
  assert.match(decision.reason, /执行声纹筛选/)
  assert.deepEqual(decision.templates, ['EmiMatcha', 'kukkikaze'])
  assert.equal(decision.mode, 'precision')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('决策：filter_mode=recall → 模式透传 recall，其余脏值回落 precision', () => {
  const dir = tempDir()
  writeSelection(dir, JSON.stringify({ auto_filter: true, enabled: ['EmiMatcha'], filter_mode: 'recall' }))
  const decision = resolveFilterDecision(dir)
  assert.equal(decision.run, true)
  assert.equal(decision.mode, 'recall')

  const dirty = tempDir()
  writeSelection(dirty, JSON.stringify({ auto_filter: true, enabled: ['EmiMatcha'], filter_mode: 'bogus' }))
  assert.equal(resolveFilterDecision(dirty).mode, 'precision')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(dirty, { recursive: true, force: true })
})

test('决策：损坏 JSON → run:false，按不跑处理', () => {
  const dir = tempDir()
  writeSelection(dir, '{ this is not json,,, ')
  const decision = resolveFilterDecision(dir)
  assert.equal(decision.run, false)
  assert.match(decision.reason, /损坏/)
  assert.deepEqual(decision.templates, [])
  assert.deepEqual(readSelectionState(dir), { autoFilter: false, enabled: [], filterMode: 'precision' })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('run:false 分支零执行器调用：只有 decision.run 才允许调用 runner', async () => {
  const cases: Array<() => string> = [
    () => {
      const dir = tempDir()
      resolveFilterDecision(dir)
      return dir
    },
    () => {
      const dir = tempDir()
      writeSelection(dir, JSON.stringify({ auto_filter: false, enabled: ['EmiMatcha'] }))
      resolveFilterDecision(dir)
      return dir
    },
    () => {
      const dir = tempDir()
      writeSelection(dir, JSON.stringify({ auto_filter: true, enabled: [] }))
      resolveFilterDecision(dir)
      return dir
    },
    () => {
      const dir = tempDir()
      writeSelection(dir, '{ broken')
      resolveFilterDecision(dir)
      return dir
    }
  ]

  for (const build of cases) {
    const dir = build()
    const decision = resolveFilterDecision(dir)
    let runnerCalls = 0
    const runner = async (): Promise<VoiceprintFilterResult> => {
      runnerCalls += 1
      return { ok: true, stats: fakeStats() }
    }
    // 调用方（Organizer 接线处）的标准接法：决策不通过就不进入执行链。
    if (decision.run) {
      await runVoiceprintFilter(REQUEST, { runner })
    }
    assert.equal(runnerCalls, 0, 'run:false 时不得调用执行器')
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function fakeStats() {
  return {
    out: null,
    total: 6,
    keep: 4,
    review: 1,
    drop: 1,
    keptTotal: 5,
    mode: 'precision' as const,
    keepRatio: 5 / 6,
    minKeepRatio: 0.05,
    aborted: false,
    keptPath: null,
    reviewPath: null,
    threshold: 0.55,
    thresholdSource: 'factory',
    templates: ['EmiMatcha']
  }
}
