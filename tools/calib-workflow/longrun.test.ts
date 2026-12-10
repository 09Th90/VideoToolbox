// @version 4.22.5

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CalibMemoryStore, microcompact } from '@vt/calib-memory'
import { ContextBuilder } from '@vt/calib-context'
import { CalibWorkflow, MarkerProposer, StdioCalibToolPort } from '../../packages/calib-workflow/src/index'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const python = process.env.VT_PYTHON_EXE || 'py'
const args = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

const CUE_COUNT = 3200

function buildSource(file: string): void {
  const blocks: string[] = []
  for (let i = 0; i < CUE_COUNT; i += 1) {
    const start = i * 2
    const end = start + 1.5
    const fmt = (s: number): string => {
      const h = Math.floor(s / 3600)
      const m = Math.floor((s % 3600) / 60)
      const sec = Math.floor(s % 60)
      const ms = Math.round((s - Math.floor(s)) * 1000)
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`
    }
    const zh = i % 40 === 3 ? '这是终极技能释放瞬间 PGR 名场面' : `第${i}句普通叙述内容`
    blocks.push(`${i + 1}\r\n${fmt(start)} --> ${fmt(end)}\r\nPGR reference line ${i}\r\n${zh}\r\n`)
  }
  fs.writeFileSync(file, blocks.join('\r\n'), 'utf8')
}

test('长 run 门禁：3200 cue 无 OOM、单块≤窗口60%、digest 保真不丢', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-longrun-'))
  const sourcePath = path.join(workDir, 'long.srt')
  buildSource(sourcePath)
  const memoryPath = path.join(workDir, 'memory.jsonl')
  const heapBefore = process.memoryUsage().heapUsed

  try {
    const workflow = new CalibWorkflow({
      sourcePath,
      mode: 'pgr',
      workDir,
      memoryPath,
      engine: 'delegate',
      maxCues: 40,
      maxChars: 6000,
      proposer: new MarkerProposer(),
      createPort: () => new StdioCalibToolPort({ command: python, args, cwd: ROOT, timeoutMs: 60_000 })
    })
    const report = await workflow.run()
    assert.ok(report.chunkCount >= 80, `chunkCount=${report.chunkCount}`)
    assert.equal(report.committedChunks, report.chunkCount)
    assert.equal(report.cueCount, CUE_COUNT)
    assert.equal(report.verify.ok, true)

    // 单块预算：sentence_aware 块 ≤40 cue，取 40 cue 上界逐块验证 ≤ 窗口 60%。
    const builder = new ContextBuilder({ windowTokens: 8000, outputReserve: 500, safetyMargin: 200 })
    const cues = Array.from({ length: 40 }, (_, i) => ({
      cueIndex: i,
      timing: '00:00:01,000 --> 00:00:02,500',
      lines: [`PGR reference line ${i}`, i % 40 === 3 ? '这是终极技能释放瞬间 PGR 名场面' : `第${i}句普通叙述内容`]
    }))
    for (let slice = 0; slice < CUE_COUNT / 40; slice += 1) {
      const part = cues
        .map((cue) => `[cue ${slice * 40 + cue.cueIndex}] ${cue.timing}\n${cue.lines.join('\n')}`)
        .join('\n\n')
      const assembled = builder.assemble([
        { kind: 'chunk-cues', text: part },
        { kind: 'hot-rules', relevance: 0.9, text: '终极技能 → 终结技\nPGR → 战双帕弥什' }
      ])
      assert.equal(assembled.needsBisect, false, `slice ${slice}`)
      assert.ok(assembled.tokens <= builder.budgetTokens(), `slice ${slice} tokens=${assembled.tokens}`)
    }

    // digest 保真：滚动统计与 confirmed 表不丢；microcompact 后仍保真。
    const store = new CalibMemoryStore()
    store.load(memoryPath)
    const digests = store.query<{ stats: { chunksDone: number }; confirmedTerms: Array<{ wrong: string; canonical: string }> }>({ layer: 'L3' })
    const latest = digests.filter((record) => record.key.endsWith(':digest')).pop()
    assert.ok(latest, '缺少语义 digest 记录')
    assert.equal(latest.payload.stats.chunksDone, report.chunkCount)
    assert.ok(
      latest.payload.confirmedTerms.some((term) => term.wrong === '终极技能' && term.canonical === '终结技'),
      'confirmed_terms 丢失接地术语'
    )
    const compacted = microcompact(latest.payload as never, 200)
    assert.deepEqual(compacted.confirmedTerms, latest.payload.confirmedTerms)
    assert.deepEqual(compacted.unresolved, (latest.payload as { unresolved: unknown }).unresolved)

    // 无 OOM：堆增量受控（3200 cue 全量记忆落盘，不在内存堆积）。
    const heapDelta = process.memoryUsage().heapUsed - heapBefore
    assert.ok(heapDelta < 200 * 1024 * 1024, `heap delta ${(heapDelta / 1024 / 1024).toFixed(1)}MB`)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})