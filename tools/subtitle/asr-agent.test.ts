// @version 4.26.0

/**
 * test:asr:agent —— 新链路（20 节点 ASR Agent）主进程辅助层与转写接线。
 *
 * 覆盖：
 * 1. `buildTranscribeStrategy`：内部 strategy 白名单键、空 → null、模板去重、语言归一；
 * 2. `parseAgentJobInfo` / `resolveAgentRunFiles` / `listAgentRuns` / `summarizeAgentBill`；
 * 3. `transcribeSubtitles` 接线：
 *    - 语言 → `params.strategy.language`；声纹开启 → `params.strategy.voiceprint`；
 *    - 新链路 job（带 `agent.jsonl`）走 `refilterJsonl` 0 重转写重算，旧链 job 仍走 `voiceprintFilter`；
 *    - `agentStrategy` 覆盖整份内部策略（内部回退 legacy / 关闭）；UI / 返回结构不变（job 里不泄漏 agent 字段）。
 *
 * 运行：node --import tsx --test tools/subtitle/asr-agent.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  agentRunDir,
  agentRunsDir,
  buildTranscribeStrategy,
  exportAgentRun,
  listAgentRuns,
  parseAgentJobInfo,
  resolveAgentRunFiles,
  summarizeAgentBill
} from '../../apps/desktop/src/main/services/asr-agent'
import { transcribeSubtitles } from '../../apps/desktop/src/main/services/subtitle-python'
import type { PythonCliOutcome } from '../../apps/desktop/src/main/services/python-cli'
import type {
  VoiceprintFilterRequest,
  VoiceprintFilterResult,
  VoiceprintRefilterPolicy
} from '../../apps/desktop/src/main/services/voiceprint-filter'

const createdDirs: string[] = []

function tempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vt_asr_agent_${tag}_`))
  createdDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function writeSelection(dir: string, obj: Record<string, unknown>): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify(obj), 'utf8')
}

function okStats(overrides: Record<string, unknown> = {}) {
  return {
    out: 'X:\\out\\ep01_主播.srt',
    total: 2,
    keep: 2,
    review: 0,
    drop: 0,
    keptTotal: 2,
    mode: 'precision' as const,
    keepRatio: 1,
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

function makeRunner(srtPath: string, srcName: string, agent?: Record<string, unknown> | null) {
  const seen: Array<Record<string, unknown>> = []
  const runner = async (call: {
    request: { requestId: string; op: string; params: Record<string, unknown> }
  }): Promise<PythonCliOutcome> => {
    seen.push(call.request.params)
    const job: Record<string, unknown> = {
      name: srcName,
      output: srtPath,
      count: 2,
      language: 'zh',
      durationSec: 2,
      error: null
    }
    if (agent) job.agent = agent
    const envelope = {
      version: '1.0.0',
      requestId: call.request.requestId,
      op: 'transcribe',
      ok: true,
      status: 'ok',
      error: null,
      result: { jobs: [job], active: null, failed: 0, total: 1 }
    }
    return { code: 0, stdout: JSON.stringify(envelope), stderr: '', timedOut: false, durationMs: 1 }
  }
  return { runner, seen }
}

function fixture(tag: string) {
  const root = tempDir(tag)
  const src = path.join(root, 'ep01.mp4')
  fs.writeFileSync(src, 'fake-media', 'utf8')
  const srt = path.join(root, 'ep01.srt')
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nhi\n', 'utf8')
  const jsonl = path.join(root, 'subtitle.agent.jsonl')
  fs.writeFileSync(
    jsonl,
    `${JSON.stringify({ id: 1, startMs: 0, endMs: 900, text: 'hi', simScore: 0.9, speakerId: 'host' })}\n` +
      `${JSON.stringify({ id: 2, startMs: 1000, endMs: 1900, text: 'yo', simScore: 0.2, speakerId: 'other:c0' })}\n`,
    'utf8'
  )
  const vpDir = path.join(root, 'voiceprint')
  return { root, src, srt, jsonl, vpDir }
}

test('buildTranscribeStrategy：空 → null；语言归一；模板去重/去空；非法 engine 忽略', () => {
  assert.equal(buildTranscribeStrategy({}), null)
  assert.equal(buildTranscribeStrategy({ language: '  ', voiceprint: null }), null)
  assert.deepEqual(buildTranscribeStrategy({ language: ' EN ' }), { language: 'en' })
  assert.deepEqual(
    buildTranscribeStrategy({ voiceprint: { templates: [' A ', 'A', '', 'B'] } }),
    { voiceprint: { templates: ['A', 'B'], mode: 'precision' } }
  )
  assert.deepEqual(
    buildTranscribeStrategy({
      engine: 'agent',
      language: 'ja',
      voiceprint: { templates: ['A'], mode: 'recall' },
      hotwords: [' 原神 ', '']
    }),
    { engine: 'agent', language: 'ja', hotwords: { terms: ['原神'] }, voiceprint: { templates: ['A'], mode: 'recall' } }
  )
  assert.equal(buildTranscribeStrategy({ engine: 'bogus' as 'agent' }), null)
  assert.equal(buildTranscribeStrategy({ voiceprint: { templates: [] } }), null)
})

test('parseAgentJobInfo：缺 runId → null；字段透传；缺路径按 runs/<runId>/ 兜底', () => {
  assert.equal(parseAgentJobInfo(null), null)
  assert.equal(parseAgentJobInfo('x'), null)
  assert.equal(parseAgentJobInfo({ jsonl: 'a.jsonl' }), null)

  const direct = parseAgentJobInfo({
    runId: 'ep01-abc',
    jsonl: 'J:\\a.jsonl',
    bill: 'J:\\b.json',
    result: 'J:\\r.json',
    degraded: ['local-unavailable', '', 3]
  })
  assert.deepEqual(direct, {
    runId: 'ep01-abc',
    jsonl: 'J:\\a.jsonl',
    bill: 'J:\\b.json',
    result: 'J:\\r.json',
    degraded: ['local-unavailable', '3']
  })

  const dataRoot = tempDir('envroot')
  const env = { ...process.env, VT_DATA_ROOT: dataRoot }
  const runId = 'ep01-deadbeef'
  const dir = agentRunDir(runId, env)
  assert.equal(dir, path.join(dataRoot, 'data', 'asr_agent', 'runs', runId))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'subtitle.agent.jsonl'), '{}\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'result.json'), '{}', 'utf8')
  const fallback = parseAgentJobInfo({ runId }, env)
  assert.equal(fallback?.jsonl, path.join(dir, 'subtitle.agent.jsonl'))
  assert.equal(fallback?.result, path.join(dir, 'result.json'))
  assert.equal(fallback?.bill, null)

  const missing = parseAgentJobInfo({ runId: 'no-such-run' }, env)
  assert.equal(missing?.jsonl, null)
  assert.deepEqual(resolveAgentRunFiles('no-such-run', env).jsonl, null)
})

test('runId 边界：. / .. / 空串 → agentRunDir 抛错，parse 与 export 优雅拒绝', () => {
  const dataRoot = tempDir('boundary')
  const env = { ...process.env, VT_DATA_ROOT: dataRoot }
  for (const bad of ['.', '..', '', '   ']) {
    assert.throws(() => agentRunDir(bad, env), /非法 runId/)
  }
  // 含分隔符的输入会被清洗成普通目录名，仍固定在 runs/ 下一层
  const normalized = agentRunDir('../x', env)
  assert.equal(path.dirname(normalized), path.resolve(agentRunsDir(env)))
  const good = agentRunDir('ep01-ok', env)
  assert.equal(path.dirname(good), path.resolve(agentRunsDir(env)))
  // 恶意 payload：解析返回 null、导出返回 ok:false，均不抛异常
  assert.equal(parseAgentJobInfo({ runId: '..' }, env), null)
  assert.equal(parseAgentJobInfo({ runId: '.' }, env), null)
  const res = exportAgentRun('..', path.join(dataRoot, 'exports'), env)
  assert.equal(res.ok, false)
  assert.match(String(res.error), /非法 runId/)
})

test('listAgentRuns / summarizeAgentBill：按 updatedAt 倒序汇总 result.json 与 bill.json', () => {
  const dataRoot = tempDir('runs')
  const env = { ...process.env, VT_DATA_ROOT: dataRoot }
  assert.deepEqual(listAgentRuns(env), [])

  const r1 = path.join(agentRunsDir(env), 'ep01-aaa')
  const r2 = path.join(agentRunsDir(env), 'ep02-bbb')
  fs.mkdirSync(r1, { recursive: true })
  fs.mkdirSync(r2, { recursive: true })
  fs.writeFileSync(
    path.join(r1, 'result.json'),
    JSON.stringify({
      runId: 'ep01-aaa',
      status: 'done',
      workId: 'ep01',
      source: 'D:\\v\\ep01.mp4',
      language: 'zh',
      rows: 12,
      chunks: 4,
      durationSec: 61.5,
      degraded: [],
      createdAt: '2026-12-19T01:00:00Z',
      updatedAt: '2026-12-19T01:01:00Z'
    }),
    'utf8'
  )
  fs.writeFileSync(
    path.join(r1, 'bill.json'),
    JSON.stringify({
      runId: 'ep01-aaa',
      totals: {
        chunks: 3,
        cloudChunks: 1,
        localChunks: 1,
        cachedChunks: 1,
        skippedChunks: 1,
        cloudRatio: 0.33,
        billableSeconds: 20.5,
        arbitratedSeconds: 5,
        degraded: 0
      },
      byEngine: { local: { chunks: 1 }, cloud: { chunks: 1 } },
      byNode: { '19': { rows: 12 } }
    }),
    'utf8'
  )
  fs.writeFileSync(
    path.join(r2, 'result.json'),
    JSON.stringify({
      runId: 'ep02-bbb',
      status: 'partial',
      workId: 'ep02',
      source: 'D:\\v\\ep02.mp4',
      language: 'en',
      rows: 3,
      chunks: 2,
      durationSec: 30,
      degraded: ['local-unavailable'],
      updatedAt: '2026-12-19T02:00:00Z'
    }),
    'utf8'
  )
  // 无 result.json 的残留目录也列出
  fs.mkdirSync(path.join(agentRunsDir(env), 'orphan-ccc'), { recursive: true })

  const runs = listAgentRuns(env)
  assert.deepEqual(
    runs.map((r) => r.runId),
    ['ep02-bbb', 'ep01-aaa', 'orphan-ccc']
  )
  const first = runs[1]
  assert.equal(first.status, 'done')
  assert.equal(first.rows, 12)
  assert.equal(first.durationSec, 61.5)
  assert.deepEqual(first.bill, {
    runId: 'ep01-aaa',
    chunks: 3,
    cloudChunks: 1,
    localChunks: 1,
    cachedChunks: 1,
    skippedChunks: 1,
    cloudRatio: 0.33,
    billableSeconds: 20.5,
    arbitratedSeconds: 5,
    degradedCount: 0,
    rows: 12,
    engines: ['local', 'cloud']
  })
  assert.equal(runs[0].status, 'partial')
  assert.deepEqual(runs[0].degraded, ['local-unavailable'])
  assert.equal(runs[0].bill, null)
  assert.equal(runs[2].status, 'unknown')
  assert.equal(summarizeAgentBill(null), null)
})

test('exportAgentRun：导出 JSONL/bill/result 原样字节 + 由 JSONL 重渲染全量 SRT', () => {
  const dataRoot = tempDir('export')
  const env = { ...process.env, VT_DATA_ROOT: dataRoot }
  const runId = 'ep07-cafe'
  const dir = agentRunDir(runId, env)
  fs.mkdirSync(dir, { recursive: true })
  const jsonlText =
    `${JSON.stringify({ schemaVersion: 1, id: 1, startMs: 0, endMs: 900, text: '第一句', chunkId: 'c0000' })}\n` +
    `${JSON.stringify({ schemaVersion: 1, id: 2, startMs: 61000, endMs: 62500, text: '第二句', chunkId: 'c0001' })}\n`
  fs.writeFileSync(path.join(dir, 'subtitle.agent.jsonl'), jsonlText, 'utf8')
  fs.writeFileSync(path.join(dir, 'bill.json'), '{"runId":"ep07-cafe"}', 'utf8')
  fs.writeFileSync(
    path.join(dir, 'result.json'),
    JSON.stringify({ runId, workId: 'ep07:作品' }),
    'utf8'
  )

  const dest = path.join(dataRoot, 'exports')
  const res = exportAgentRun(runId, dest, env)
  assert.equal(res.ok, true)
  if (!res.ok) return
  // workId 里的 Windows 非法字符被替换
  assert.equal(res.files?.jsonl, path.join(dest, 'ep07_作品.agent.jsonl'))
  assert.equal(res.files?.srt, path.join(dest, 'ep07_作品.srt'))
  assert.equal(res.files?.bill, path.join(dest, 'ep07_作品.bill.json'))
  assert.equal(res.files?.result, path.join(dest, 'ep07_作品.result.json'))
  assert.equal(fs.readFileSync(res.files?.jsonl as string, 'utf8'), jsonlText)
  assert.equal(fs.readFileSync(res.files?.bill as string, 'utf8'), '{"runId":"ep07-cafe"}')
  assert.equal(
    fs.readFileSync(res.files?.srt as string, 'utf8'),
    '1\n00:00:00,000 --> 00:00:00,900\n第一句\n\n2\n00:01:01,000 --> 00:01:02,500\n第二句\n'
  )
  // 无残留临时文件
  assert.deepEqual(
    fs.readdirSync(dest).filter((n) => n.includes('.tmp-')),
    []
  )

  const missing = exportAgentRun('no-such-run', dest, env)
  assert.equal(missing.ok, false)
  assert.match(String(missing.error), /缺少 subtitle\.agent\.jsonl/)
  const noDest = exportAgentRun(runId, '  ', env)
  assert.equal(noDest.ok, false)
})

test('transcribeSubtitles：新链路 job 走 refilterJsonl 重算；strategy 带语言与声纹；返回结构不变', async () => {
  const f = fixture('agent_hit')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: true, filter_mode: 'recall' })
  const { runner, seen } = makeRunner(f.srt, path.basename(f.src), {
    runId: 'ep01-run',
    jsonl: f.jsonl,
    bill: null,
    result: null,
    degraded: ['local-unavailable']
  })
  const logs: string[] = []
  const policies: Array<{ jsonlPath: string; policy: VoiceprintRefilterPolicy }> = []
  let legacyCalls = 0
  const result = await transcribeSubtitles(
    { files: [f.src], options: { language: '英语' } },
    {
      runner,
      voiceprintDir: f.vpDir,
      onLog: (_s, text) => logs.push(text),
      voiceprintFilter: async () => {
        legacyCalls += 1
        return { ok: true, stats: okStats() }
      },
      refilterJsonl: (jsonlPath, policy) => {
        policies.push({ jsonlPath, policy })
        return {
          ok: true,
          stats: okStats({ mode: 'recall', keep: 1, review: 1, drop: 0, keptTotal: 2, keepRatio: 1, reviewPath: null }),
          decisions: [],
          kept: [],
          review: [],
          dropped: []
        }
      }
    }
  )
  assert.equal(result.ok, true)
  assert.equal(result.jobs.length, 1)
  assert.equal(result.jobs[0].out, f.srt)
  assert.equal('agent' in (result.jobs[0] as unknown as Record<string, unknown>), false)
  assert.equal(legacyCalls, 0)
  assert.equal(policies.length, 1)
  assert.equal(policies[0].jsonlPath, f.jsonl)
  assert.equal(policies[0].policy.srtPath, f.srt)
  assert.equal(policies[0].policy.mode, 'recall')
  assert.deepEqual(policies[0].policy.templates, ['EmiMatcha'])
  assert.equal(policies[0].policy.voiceprintDir, f.vpDir)

  const params = seen[0]
  assert.deepEqual(params.strategy, {
    language: 'en',
    voiceprint: { templates: ['EmiMatcha'], mode: 'recall' }
  })
  assert.ok(logs.some((l) => l.includes('[新链路]') && l.includes('ep01-run') && l.includes('local-unavailable')), logs.join('\n'))
  assert.ok(logs.some((l) => l.includes('新链路 JSONL 重算')), logs.join('\n'))
  assert.ok(logs.some((l) => l.includes('[声纹] 完成')), logs.join('\n'))
})

test('transcribeSubtitles：真实 refilterFromJsonl 落盘（无注入）；旧链 job 仍走 voiceprintFilter', async () => {
  const f = fixture('agent_real')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: true })
  const { runner, seen } = makeRunner(f.srt, path.basename(f.src), {
    runId: 'ep01-real',
    jsonl: f.jsonl,
    degraded: []
  })
  const logs: string[] = []
  let legacyCalls = 0
  const result = await transcribeSubtitles(
    { files: [f.src] },
    {
      runner,
      voiceprintDir: f.vpDir,
      onLog: (_s, text) => logs.push(text),
      voiceprintFilter: async () => {
        legacyCalls += 1
        return { ok: true, stats: okStats() }
      }
    }
  )
  assert.equal(result.ok, true)
  assert.equal(legacyCalls, 0)
  // 语言自动检测：strategy 只带 voiceprint
  assert.deepEqual(seen[0].strategy, { voiceprint: { templates: ['EmiMatcha'], mode: 'precision' } })
  // 真实重算：0.9 keep → 成品 _主播.srt；0.2 drop，无存疑 → 无 _待复核.srt
  const out = path.join(f.root, 'ep01_主播.srt')
  assert.ok(fs.existsSync(out))
  assert.equal(fs.readFileSync(out, 'utf8'), '1\n00:00:00,000 --> 00:00:00,900\nhi\n')
  assert.ok(!fs.existsSync(path.join(f.root, 'ep01_主播_待复核.srt')))
  assert.ok(logs.some((l) => l.includes('[声纹] 完成')), logs.join('\n'))

  // 旧链 job（无 agent 字段）：走 voiceprintFilter
  const legacyDir = tempDir('legacy')
  const legacySrc = path.join(legacyDir, 'ep02.mp4')
  fs.writeFileSync(legacySrc, 'fake-media', 'utf8')
  const legacySrt = path.join(legacyDir, 'ep02.srt')
  fs.writeFileSync(legacySrt, '1\n00:00:00,000 --> 00:00:01,000\nhi\n', 'utf8')
  const vpDir2 = path.join(legacyDir, 'voiceprint')
  writeSelection(vpDir2, { enabled: ['EmiMatcha'], auto_filter: true })
  const legacyRunner = makeRunner(legacySrt, 'ep02.mp4')
  const requests: VoiceprintFilterRequest[] = []
  const outcome = await transcribeSubtitles(
    { files: [legacySrc] },
    {
      runner: legacyRunner.runner,
      voiceprintDir: vpDir2,
      voiceprintFilter: async (request): Promise<VoiceprintFilterResult> => {
        requests.push(request)
        return { ok: true, stats: okStats() }
      }
    }
  )
  assert.equal(outcome.ok, true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].srtPath, legacySrt)
})

test('transcribeSubtitles：agentStrategy 覆盖（内部回退 legacy / 关闭 strategy）', async () => {
  const f = fixture('override')
  writeSelection(f.vpDir, { enabled: ['EmiMatcha'], auto_filter: true, filter_mode: 'recall' })
  const { runner: r1, seen: s1 } = makeRunner(f.srt, path.basename(f.src))
  await transcribeSubtitles(
    { files: [f.src] },
    {
      runner: r1,
      voiceprintDir: f.vpDir,
      agentStrategy: { engine: 'legacy' },
      voiceprintFilter: async () => ({ ok: true, stats: okStats() })
    }
  )
  // agentStrategy 是整份内部策略的覆盖（不回填 voiceprint）：只写 engine → 只带 engine
  assert.deepEqual(s1[0].strategy, { engine: 'legacy' })

  const { runner: r2, seen: s2 } = makeRunner(f.srt, path.basename(f.src))
  await transcribeSubtitles(
    { files: [f.src], options: { language: '日语' } },
    {
      runner: r2,
      voiceprintDir: f.vpDir,
      agentStrategy: null,
      voiceprintFilter: async () => ({ ok: true, stats: okStats() })
    }
  )
  assert.equal('strategy' in s2[0], false)
  assert.equal(s2[0].language, 'ja')
})