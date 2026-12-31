import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CalibWorkflow, type CalibToolPort } from '../../packages/calib/src/workflow/index'
import type { CalibProposer, ChunkContext, ProposeInput, ProposedChange } from '../../packages/calib/src/workflow/proposer'

/**
 * R2 审计修补回归：
 *  1) 同一批提议里个别 cue 硬校验失败（如丢 [音乐]）时，合法子集仍能重验并 patch 提交；
 *  2) STALE_CONTEXT / 无 violations 时绝不盲目剔除或提交子集；
 *  3) calib_audit 请求包含 anchor_gap，report.audit 字段形状不变；
 *  4) global-evidence-cache.json v2 带 stats 且旧版缓存自然失效。
 */

class FeedbackProposer implements CalibProposer {
  seen: ProposeInput[] = []
  constructor(private readonly changes: ProposedChange[]) {}
  async propose(input: ProposeInput): Promise<ProposedChange[]> {
    this.seen.push(input)
    if (!input.feedback.some((line) => line.includes('审计') || line.includes('一致性'))) return []
    return this.changes
  }
}

function makeContext(): ChunkContext {
  return {
    sessionId: 's1',
    chunkId: 'c1',
    mode: 'bi',
    validationToken: 'token-c1',
    glossary: [],
    cues: [
      { cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: ['某个《咆哮波浪》角色', 'a certain Wuthering Waves character'] },
      { cueIndex: 2, timing: '00:00:02,000 --> 00:00:03,000', lines: ['第二句[音乐]', 'second [music]'] }
    ]
  }
}

async function runAuditScenario(options: {
  validate: (changes: ProposedChange[]) => { ok: boolean; errors: string[]; violations?: unknown[] }
  findingsAfterRepair: unknown[]
}): Promise<{ report: Awaited<ReturnType<CalibWorkflow['run']>>; commits: Array<Record<string, unknown>>; auditChecks: unknown[]; port: CalibToolPort }> {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-audit-repair-'))
  const commits: Array<Record<string, unknown>> = []
  const auditChecks: unknown[] = []
  let auditCalls = 0
  let validateCalls = 0
  const ctx = makeContext()
  const port: CalibToolPort = {
    async start() {},
    async close() {},
    async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
      switch (name) {
        case 'calib_session_open':
          return { sessionId: 's1', cueCount: 2, sourcePath: args.sourcePath } as T
        case 'calib_plan':
          return { sessionId: 's1', chunks: [{ chunkId: 'c1', startIndex: 1, endIndex: 2, cueCount: 2, textHash: 'h1' }] } as T
        case 'calib_chunk_context':
          return ctx as T
        case 'calib_validate_change': {
          validateCalls += 1
          const changes = (args.changes as ProposedChange[]) ?? []
          // 修补提议中的第 2 条必丢标记；第 1 条本身合法
          if (validateCalls === 1 && changes.some((c) => c.cueIndex === 2)) {
            return options.validate(changes) as T
          }
          return options.validate(changes) as T
        }
        case 'calib_commit_chunk': {
          const changes = (args.changes as ProposedChange[]) ?? []
          // 空改动提交不改变字幕，只记录实际产生改动的子集提交。
          if (changes.length > 0) commits.push(JSON.parse(JSON.stringify(args)) as Record<string, unknown>)
          return { ok: true, sessionId: 's1', chunkId: args.chunkId, committed: changes.length, revision: commits.length } as T
        }
        case 'calib_consistency':
          return { findings: [] } as T
        case 'calib_audit': {
          auditChecks.push(args.checks)
          auditCalls += 1
          if (auditCalls === 1) return { findings: [{ kind: 'term_missed', nums: [1, 2], detail: '测试漏校' }] } as T
          return { findings: options.findingsAfterRepair } as T
        }
        case 'calib_finalize':
          return { outputPath: String(args.outPath), sha256: 'a'.repeat(64), cueCount: 2, changedCues: commits.length } as T
        case 'calib_verify':
          return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'a'.repeat(64) } as T
        default:
          return {} as T
      }
    }
  }
  const source = path.join(temp, 'src.srt')
  fs.writeFileSync(source, '1\n00:00:01,000 --> 00:00:02,000\n中文一\nEnglish 1\n\n2\n00:00:02,000 --> 00:00:03,000\n中文二\nEnglish 2\n', 'utf8')
  const proposer = new FeedbackProposer([
    { cueIndex: 1, text: '某个《鸣潮》角色' },
    { cueIndex: 2, text: '第二句丢了标记' }
  ])
  try {
    const workflow = new CalibWorkflow({
      runId: 'repair-partial',
      sourcePath: source,
      mode: 'bi',
      workDir: path.join(temp, 'work'),
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: () => port,
      consistency: true,
      roundNo: 2
    })
    const report = await workflow.run()
    return { report, commits, auditChecks, port }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

test('R2 审计只读建议：不自动重提或提交修补，保留 anchor_gap 与建议列表', async () => {
  const remaining = [{ kind: 'term_missed', nums: [2], detail: '参考行锚点「Foo」未在中文行出现' }]
  const { report, commits, auditChecks } = await runAuditScenario({
    validate: (changes) => {
      const bad = changes.some((c) => c.cueIndex === 2)
      return {
        ok: !bad,
        errors: bad ? ['cue 2 引擎校验拒绝：丢失标记 [音乐]'] : [],
        violations: bad
          ? [{ cueIndex: 2, code: 'engine_reject', severity: 'hard', message: 'cue 2 引擎校验拒绝：丢失标记 [音乐]', overridden: false }]
          : []
      }
    },
    findingsAfterRepair: remaining
  })

  assert.equal(commits.length, 0, '审计 finding 只作为建议，不自动提交修补')
  assert.equal(report.audit?.termsFindings, 1)
  assert.equal(report.audit?.omissionFindings, 0)
  assert.equal(report.audit?.repairedChunks, 0)
  assert.equal(report.audit?.repairedCues, 0)
  assert.equal(report.audit?.unresolved, 1)
  assert.equal(report.audit?.suggestions?.length, 1)
  assert.equal(auditChecks.length, 1)
  for (const checks of auditChecks) assert.ok(Array.isArray(checks) && (checks as string[]).includes('anchor_gap'))
})

test('R2 审计修补：STALE_CONTEXT（无 violations）不误删也不提交部分子集', async () => {
  const { commits } = await runAuditScenario({
    validate: () => ({ ok: false, errors: ['STALE_CONTEXT'] }),
    findingsAfterRepair: [{ kind: 'term_missed', nums: [1, 2], detail: '仍未修复' }]
  })
  assert.equal(commits.length, 0)
})

test('全局证据缓存 v2：写入 stats、传递 globalEvidenceStats，旧版无 version 缓存不复用', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-ev-cache-'))
  try {
    const source = path.join(temp, 'src.srt')
    fs.writeFileSync(source, '1\n00:00:01,000 --> 00:00:02,000\n中文\nEnglish\n', 'utf8')
    const workDir = path.join(temp, 'work')
    fs.mkdirSync(workDir, { recursive: true })
    // 预置旧版无 version 的缓存文件（即使 entries 非空也不得沿用）
    fs.writeFileSync(path.join(workDir, 'global-evidence-cache.json'), JSON.stringify({ entries: { legacy: '旧毒化证据' } }), 'utf8')

    let buildCalls = 0
    const proposer = new FeedbackProposer([])
    const port: CalibToolPort = {
      async start() {}, async close() {},
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        switch (name) {
          case 'calib_session_open': return { sessionId: 's1', cueCount: 1, sourcePath: args.sourcePath } as T
          case 'calib_plan': return { sessionId: 's1', chunks: [{ chunkId: 'c1', startIndex: 1, endIndex: 1, cueCount: 1, textHash: 'h1' }] } as T
          case 'calib_chunk_context':
            return {
              sessionId: 's1', chunkId: 'c1', mode: 'bi', validationToken: 't', glossary: [],
              cues: [{ cueIndex: 1, timing: '', lines: ['中文', 'English'] }]
            } as T
          case 'calib_validate_change': return { ok: true, errors: [] } as T
          case 'calib_consistency': return { findings: [] } as T
          case 'calib_finalize': return { outputPath: String(args.outPath), sha256: 'a'.repeat(64), cueCount: 1, changedCues: 0 } as T
          case 'calib_verify': return { ok: true, errors: [], outputPath: args.outputPath, sha256: 'a'.repeat(64) } as T
          default: return {} as T
        }
      }
    }
    const workflow = new CalibWorkflow({
      runId: 'ev-cache-v2',
      sourcePath: source,
      mode: 'bi',
      workDir,
      outPath: path.join(temp, 'out.srt'),
      proposer,
      createPort: () => port,
      buildGlobalEvidence: async () => {
        buildCalls += 1
        return {
          text: '专名证据表（系统预查，优先级高于模型记忆）\n- Wuthering Waves → 鸣潮（校准库·已确认）',
          stats: { candidates: 1, kbHits: 1, webHits: 0, unresolved: 0 }
        }
      }
    })
    const report = await workflow.run()
    assert.equal(buildCalls, 1)
    assert.equal(report.evidenceGlobal?.ok, true)
    assert.deepEqual(report.evidenceGlobal?.stats, { candidates: 1, kbHits: 1, webHits: 0, unresolved: 0 })
    const seenGlobal = proposer.seen.find((p) => p.globalEvidenceText)
    assert.ok(seenGlobal, '至少有一个 propose 收到 globalEvidenceText')
    assert.deepEqual(seenGlobal?.globalEvidenceStats, { candidates: 1, kbHits: 1, webHits: 0, unresolved: 0 })

    const cache = JSON.parse(fs.readFileSync(path.join(workDir, 'global-evidence-cache.json'), 'utf8'))
    assert.equal(cache.version, 2)
    assert.equal(typeof cache.logic, 'string')
    const values = Object.values(cache.entries) as Array<{ text: string; stats?: unknown }>
    assert.ok(values.length >= 1 && values.every((v) => typeof v === 'object' && typeof v.text === 'string'))
    assert.ok(values.some((v) => (v.stats as { kbHits?: number } | undefined)?.kbHits === 1))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
