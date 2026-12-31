
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CalibWorkflow, type CalibToolPort } from '../../packages/calib/src/workflow/index'
import type { CalibProposer, ChunkContext, ProposeInput, ProposedChange } from '../../packages/calib/src/workflow/proposer'

/**
 * 轮末一致性修补：分块校验看不到书名号跨条断裂；CONSISTENCY 阶段只改被点名的 cue，
 * 修补提交不能伪装成普通 COMMIT（否则恢复重放会与 plan 顺序冲突）。
 */

class RepairProposer implements CalibProposer {
  seen: ProposeInput[] = []
  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    this.seen.push(input)
    if (!input.feedback.some((line) => line.includes('一致性') || line.includes('审计'))) return []
    const scope = input.feedback.join('\n').match(/只允许改这些 cue：([\d,\s]+)/)
    const cueIndex = scope ? Number(scope[1].split(',')[0]?.trim()) : input.chunk.cues[0]?.cueIndex
    if (!Number.isFinite(cueIndex)) return []
    const cue = input.chunk.cues.find((item) => item.cueIndex === cueIndex)
    if (!cue) return []
    if (input.feedback.some((line) => line.includes('审计'))) {
      return [{ cueIndex, text: '审计修补：库洛游戏宣布新作' }]
    }
    return [{ cueIndex, text: `一致性修补：${cue.lines[0]}` }]
  }
}

function contextFor(sessionId: string, chunkId: string, cues: Array<{ cueIndex: number; lines: string[] }>): ChunkContext {
  return {
    sessionId,
    chunkId,
    mode: 'test',
    validationToken: `token-${chunkId}`,
    glossary: [],
    cues: cues.map((cue) => ({
      cueIndex: cue.cueIndex,
      timing: `00:00:0${cue.cueIndex},000 --> 00:00:0${cue.cueIndex},900`,
      lines: cue.lines
    }))
  }
}

function fakePort(options: { consistencyCalls: number[]; auditCalls?: number[] }): CalibToolPort {
  const chunks = [
    { chunkId: 'c1', startIndex: 0, endIndex: 1, cueCount: 2, textChars: 20, textHash: 'h1' },
    { chunkId: 'c2', startIndex: 2, endIndex: 3, cueCount: 2, textChars: 20, textHash: 'h2' }
  ]
  const contexts: Record<string, ChunkContext> = {
    c1: contextFor('s1', 'c1', [
      { cueIndex: 0, lines: ['第一条'] },
      { cueIndex: 1, lines: ['《未完的书名'] }
    ]),
    c2: contextFor('s1', 'c2', [
      { cueIndex: 2, lines: ['续上的书名》'] },
      { cueIndex: 3, lines: ['最后一条'] }
    ])
  }
  return {
    async start() {},
    async close() {},
    async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
      const result = (() => {
        switch (name) {
          case 'calib_session_open':
            return { sessionId: 's1', cueCount: 4, sourcePath: args.sourcePath }
          case 'calib_plan':
            return { sessionId: 's1', chunks }
          case 'calib_chunk_context':
            return contexts[String(args.chunkId)]
          case 'calib_validate_change':
            return { ok: true, errors: [] }
          case 'calib_commit_chunk':
            return { ok: true, sessionId: 's1', chunkId: args.chunkId, committed: 1, revision: 2 }
          case 'calib_consistency': {
            options.consistencyCalls.push(1)
            return options.consistencyCalls.length === 1
              ? { findings: [{ kind: 'book_split', nums: [1, 2], detail: '《书名》被拆到相邻两条' }] }
              : { findings: [] }
          }
          case 'calib_audit': {
            if (!options.auditCalls) return { findings: [] }
            options.auditCalls.push(1)
            return options.auditCalls.length === 1
              ? { findings: [{ kind: 'term_missed', nums: [1], detail: '残留错形「残酷游戏」→「库洛游戏」' }] }
              : { findings: [] }
          }
          case 'calib_finalize':
            return { outputPath: String(args.outPath), sha256: 'a'.repeat(64), cueCount: 4, changedCues: 2 }
          case 'calib_verify':
            return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'a'.repeat(64) }
          default:
            return {}
        }
      })()
      return result as T
    }
  }
}

test('一致性：跨块 finding 只写入参考建议，不自动重提、不修改字幕', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-consistency-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(
      source,
      ['1', '00:00:01,000 --> 00:00:02,000', '第一条', '', '2', '00:00:03,000 --> 00:00:04,000', '《未完的书名', ''].join('\n'),
      'utf8'
    )
    const calls: number[] = []
    const proposer = new RepairProposer()
    const workflow = new CalibWorkflow({
      runId: 'consistency-run',
      sourcePath: source,
      mode: 'test',
      workDir: path.join(temp, 'work'),
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: () => fakePort({ consistencyCalls: calls }),
      consistency: true
    })
    const report = await workflow.run()

    assert.equal(report.consistency?.findings, 1)
    assert.equal(report.consistency?.repairedChunks, 0)
    assert.equal(report.consistency?.repairedCues, 0)
    assert.equal(report.consistency?.unresolved, 1)
    assert.equal(report.consistency?.suggestions?.length, 1)
    assert.equal(calls.length, 1, '只扫描一次，不再自动重提修补或复核')
    assert.equal(proposer.seen.length, 2, '只有两块常规提议，轮末不会再次调用模型修改')
    assert.ok(report.advisories?.some((item) => item.chunkId === 'consistency-scan' && item.code === 'book_split'))
    // 只有两块常规提交；一致性问题只报告建议。
    const events = fs
      .readFileSync(path.join(temp, 'work', 'run.events.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { type: string; state?: string })
    const commits = events.filter((event) => event.type === 'step.finished' && event.state === 'COMMIT')
    assert.equal(commits.length, 2)
    assert.ok(events.some((event) => event.type === 'state.entered' && event.state === 'CONSISTENCY'))
    assert.ok(events.some((event) => event.type === 'consistency.suggestions'))
    assert.equal(events.at(-1)?.type, 'run.finished')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('R2 审计：名词残留 finding 只写入参考建议，不自动重提或修改字幕', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-audit-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(
      source,
      ['1', '00:00:01,000 --> 00:00:02,000', '残酷游戏宣布新作', '', '2', '00:00:03,000 --> 00:00:04,000', '第二条', ''].join('\n'),
      'utf8'
    )
    const consistencyCalls: number[] = []
    const auditCalls: number[] = []
    const workflow = new CalibWorkflow({
      runId: 'audit-run',
      sourcePath: source,
      mode: 'test',
      workDir: path.join(temp, 'work'),
      outPath: path.join(temp, 'out.srt'),
      proposer: new RepairProposer(),
      createPort: () => fakePort({ consistencyCalls, auditCalls }),
      consistency: true,
      roundNo: 2
    })
    const report = await workflow.run()
    assert.equal(report.audit?.termsFindings, 1)
    assert.equal(report.audit?.omissionFindings, 0)
    assert.equal(report.audit?.repairedChunks, 0)
    assert.equal(report.audit?.repairedCues, 0)
    assert.equal(report.audit?.unresolved, 1)
    assert.equal(report.audit?.suggestions?.length, 1)
    assert.equal(auditCalls.length, 1, '只扫描一次，不再自动修补或复核')
    assert.ok(report.advisories?.some((item) => item.chunkId === 'audit-scan' && item.code === 'term_missed'))
    assert.equal(report.coverage?.checkedChunks, 2)
    assert.equal(report.coverage?.checkedCues, 4)
    assert.equal(report.verify.ok, true)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('一致性：引擎不支持（legacy）时跳过，不阻塞 MERGE', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-consistency-skip-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(source, '1\n00:00:01,000 --> 00:00:02,000\n第一条\n', 'utf8')
    const port = fakePort({ consistencyCalls: [] })
    const original = port.callTool.bind(port)
    port.callTool = async (name: string, args: Record<string, unknown>) => {
      if (name === 'calib_consistency') throw new Error('calib_consistency 仅 delegate 引擎可用')
      return original(name, args)
    }
    const workflow = new CalibWorkflow({
      runId: 'consistency-skip',
      sourcePath: source,
      mode: 'test',
      workDir: path.join(temp, 'work'),
      outPath: path.join(temp, 'out.srt'),
      proposer: new RepairProposer(),
      createPort: () => port,
      consistency: true
    })
    const report = await workflow.run()
    assert.equal(report.consistency?.skipped, 'calib_consistency 仅 delegate 引擎可用')
    assert.equal(report.verify.ok, true)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
