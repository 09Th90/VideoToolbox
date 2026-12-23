
import test from 'node:test'
import assert from 'node:assert/strict'
import { LlmGatewayError, type LlmGateway } from '@vt/agent-core'
import {
  collectGlobalTermEvidence,
  collectTermEvidence,
  clearTermEvidenceCache,
  renderTermEvidence
} from '../../packages/calib/src/workflow/term-evidence'
import type { CalibToolPort } from '../../packages/calib/src/workflow/mcp-client'
import type { CalibCue } from '../../packages/calib/src/workflow/proposer'

/**
 * 一校证据预检：专名抽取 → kb_lookup → web_search → 证据表。
 * 关注三件事：库里的官方名必须进表；库里没有的必须联网；都没命中的必须标「未查证」。
 */

function gatewayReturning(content: string): LlmGateway {
  return {
    async complete() {
      return { content, usage: { prompt_tokens: 1, completion_tokens: 1 } }
    }
  } as unknown as LlmGateway
}

function fakePort(
  calls: Array<{ name: string; args: Record<string, unknown> }>,
  kbMatches: Record<string, unknown[]>,
  webResults: Record<string, unknown>
): CalibToolPort {
  return {
    async start() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') return { matches: kbMatches[String(args.query)] ?? [] }
      if (name === 'web_search') {
        const key = Object.keys(webResults).find((term) => String(args.query).includes(term))
        return key ? webResults[key] : { results: [] }
      }
      return {}
    },
    async close() {}
  }
}

const cues: CalibCue[] = [
  { cueIndex: 0, timing: '00:00:01,000 --> 00:00:02,000', lines: ['卡提希娅拔出了剑', 'Cartethyia drew her sword'] },
  { cueIndex: 1, timing: '00:00:03,000 --> 00:00:04,000', lines: ['我们回今州吧', 'Let us return to Jinzhou'] }
]

test('证据预检：库命中取官方名，未命中联网，仍无据标未查证', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = gatewayReturning('["卡提希娅","卡提西亚","今州"]')
  const port = fakePort(
    calls,
    {
      卡提希娅: [{ wrong: '卡提西亚', right: '卡提希娅', status: 'confirmed' }],
      卡提西亚: [{ wrong: '卡提西亚', right: '卡提希娅', status: 'confirmed' }]
    },
    { 今州: { results: [{ title: '今州 - 维基', snippet: '今州（Jinzhou）是游戏中的城邦。', url: 'https://example.com/jinzhou' }] } }
  )
  const report = await collectTermEvidence({
    gateway,
    port,
    sessionId: 's1',
    mode: 'arknights',
    cues,
    sourceName: '明日方舟 剧情合集.zh.srt'
  })

  assert.deepEqual(report.stats, { candidates: 3, kbHits: 2, webHits: 1, unresolved: 0 })
  const kbCall = calls.find((call) => call.name === 'kb_lookup')
  assert.equal(kbCall?.args.mode, 'arknights')
  assert.equal(kbCall?.args.limit, 5)
  const text = renderTermEvidence(report)
  assert.match(text, /卡提希娅 → 卡提希娅（校准库·已确认）/)
  assert.match(text, /今州 → 未定/)
  assert.match(text, /今州（Jinzhou）是游戏中的城邦/)
})

test('证据预检：库里的整句例句不算官方名，回落联网/未查证', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = gatewayReturning('["漂泊者"]')
  const port = fakePort(calls, { 漂泊者: [{ wrong: '漂泊者', right: '漂泊者踏上了旅途。', status: 'confirmed' }] }, {})
  const report = await collectTermEvidence({ gateway, port, sessionId: 's1', mode: 'wuthering', cues })
  assert.equal(report.stats.kbHits, 0)
  assert.equal(report.items[0]?.source, 'unverified')
  assert.match(renderTermEvidence(report), /未查证（禁止改动该专名）/)
})

test('证据预检：entityMatches（权威实体库）也能给出官方名', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = gatewayReturning('["Zenless"]')
  const port = {
    async start() {},
    async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') {
        return {
          matches: [],
          entityMatches: [{ canonical: '绝区零', variants: ['Zenless', 'Zenless Zone Zero'], modes: ['bi'] }]
        }
      }
      return {}
    }
  } as CalibToolPort
  const report = await collectTermEvidence({ gateway, port, sessionId: 's1', mode: 'bi', cues })
  assert.equal(report.stats.kbHits, 1)
  assert.equal(report.items[0]?.official, '绝区零')
  assert.equal(report.items[0]?.confidence, 'high')
  assert.match(renderTermEvidence(report), /Zenless → 绝区零/)
})

test('证据预检：抽词失败不阻塞（返回空表，交给术语表兜底）', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = {
    async complete() {
      throw new Error('endpoint down')
    }
  } as unknown as LlmGateway
  const report = await collectTermEvidence({
    gateway,
    port: fakePort(calls, {}, {}),
    sessionId: 's1',
    mode: 'fix',
    cues
  })
  assert.deepEqual(report.stats, { candidates: 0, kbHits: 0, webHits: 0, unresolved: 0 })
  assert.equal(calls.length, 0)
})

test('证据预检：抽取与 KB 命中按 key 缓存，第二次不重复请求', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  let extracts = 0
  const gateway = {
    async complete() {
      extracts += 1
      return { content: '["漂泊者"]' }
    }
  } as unknown as LlmGateway
  const options = {
    gateway,
    port: fakePort(calls, { 漂泊者: [{ wrong: '漂泊者', right: '漂泊者', status: 'confirmed' }] }, {}),
    sessionId: 's1',
    mode: 'cache-test',
    cues: [{ cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: ['漂泊者'] }],
    sourceName: '缓存测试'
  }

  const first = await collectTermEvidence(options)
  const second = await collectTermEvidence(options)
  assert.equal(first.stats.kbHits, 1)
  assert.equal(second.stats.kbHits, 1)
  assert.equal(extracts, 1, '相同块文本只应抽取一次')
  assert.equal(calls.filter((call) => call.name === 'kb_lookup').length, 1, '相同 term/mode 只应查一次 KB')
  clearTermEvidenceCache()
})

test('证据预检：连续 5 个词联网 0 命中后熔断，第 6 个词不再 web_search', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const responses = Array.from({ length: 6 }, (_, index) => `["测试词${index + 1}"]`)
  let index = 0
  const gateway = {
    async complete() {
      const content = responses[Math.min(index, responses.length - 1)] ?? '[]'
      index += 1
      return { content }
    }
  } as unknown as LlmGateway
  const circuit = { misses: 0, disabled: false }
  const run = (cueIndex: number) =>
    collectTermEvidence({
      gateway,
      port: fakePort(calls, {}, {}),
      sessionId: 's1',
      mode: 'circuit-test',
      cues: [{ cueIndex, timing: '00:00:01,000 --> 00:00:02,000', lines: [`测试词${cueIndex}`] }],
      sourceName: '熔断测试',
      webCircuit: circuit
    })

  for (let cueIndex = 1; cueIndex <= 5; cueIndex += 1) await run(cueIndex)
  assert.equal(circuit.disabled, true)
  const afterFiveTerms = calls.filter((call) => call.name === 'web_search').length
  // 每个词 2 条 query（官方名 + 英文参考）；5 个词全部 0 命中后熔断。
  assert.equal(afterFiveTerms, 10)
  const sixth = await run(6)
  assert.equal(sixth.stats.unresolved, 1)
  assert.equal(calls.filter((call) => call.name === 'web_search').length, afterFiveTerms, '熔断后不得再联网')
  clearTermEvidenceCache()
})

test('全片证据：分批抽词（不截断全片）+ 全局去重 + kb/web 缓存复用 + 摘录截断', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  let extracts = 0
  const gateway = {
    async complete(_role: string, request: { messages: Array<{ content: string }> }) {
      extracts += 1
      const user = request.messages[1]?.content ?? ''
      if (user.includes('今州')) return { content: '["卡提希娅","今州"]' }
      return { content: '["卡提希娅","漂泊者"]' }
    }
  } as unknown as LlmGateway
  const globalCues: CalibCue[] = [
    { cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: [`卡提希娅回到今州${'啊'.repeat(220)}`] },
    { cueIndex: 2, timing: '00:00:02,000 --> 00:00:03,000', lines: [`漂泊者${'嗯'.repeat(220)}`] },
    { cueIndex: 3, timing: '00:00:03,000 --> 00:00:04,000', lines: [`卡提希娅再次出现${'哦'.repeat(220)}`] }
  ]
  const port = fakePort(
    calls,
    { 卡提希娅: [{ wrong: '卡提西亚', right: '卡提希娅', status: 'confirmed' }] },
    { 今州: { results: [{ title: '今州', snippet: `今州（Jinzhou）是城邦。${'补充说明'.repeat(60)}`, url: 'https://example.com' }] } }
  )
  const report = await collectGlobalTermEvidence({
    gateway,
    port,
    sessionId: 's1',
    mode: 'global-test',
    cues: globalCues,
    sourceName: '全片测试',
    batchChars: 200,
    maxWebLookups: 3,
    maxSnippetChars: 120
  })
  assert.ok(extracts >= 2, '全片应按批抽词，不截断')
  assert.deepEqual(report.stats, { candidates: 3, kbHits: 1, webHits: 1, unresolved: 1 })
  assert.equal(calls.filter((call) => call.name === 'kb_lookup').length, 3, '唯一专名每个只查一次 KB')
  const text = renderTermEvidence(report)
  assert.match(text, /卡提希娅 → 卡提希娅（校准库·已确认）/)
  assert.match(text, /漂泊者 → 未查证（禁止改动该专名）/)
  const webItem = report.items.find((item) => item.term === '今州')
  assert.ok((webItem?.snippet?.length ?? 0) <= 120, '全局摘录按 maxSnippetChars 截断')
  clearTermEvidenceCache()
})

test('证据预检：抽词显式关思考，截断时提额到 8192 重试一次', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const requests: Array<{ maxTokens?: number; thinking?: boolean }> = []
  const gateway = {
    async complete(_role: string, request: { maxTokens?: number; thinking?: boolean }) {
      requests.push({ maxTokens: request.maxTokens, thinking: request.thinking })
      if (requests.length === 1) throw new LlmGatewayError('truncated', 'LLM 输出被截断（finish_reason=length）')
      return { content: '["漂泊者"]' }
    }
  } as unknown as LlmGateway
  const report = await collectTermEvidence({
    gateway,
    port: fakePort(calls, { 漂泊者: [{ wrong: '漂泊者', right: '漂泊者', status: 'confirmed' }] }, {}),
    sessionId: 's1',
    mode: 'retry-test',
    cues: [{ cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: ['漂泊者'] }],
    sourceName: '重试测试'
  })
  assert.equal(requests.length, 2)
  assert.equal(requests[0]?.thinking, false, '专名枚举显式关思考，避免 reasoning 吃光额度')
  assert.equal(requests[0]?.maxTokens, 4096)
  assert.equal(requests[1]?.maxTokens, 8192)
  assert.equal(report.stats.kbHits, 1)
  clearTermEvidenceCache()
})

test('全片证据：部分批失败保留部分结果与批级诊断，全部失败不伪装成无专名', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const globalCues: CalibCue[] = [
    { cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: [`卡提希娅${'啊'.repeat(260)}`] },
    { cueIndex: 2, timing: '00:00:02,000 --> 00:00:03,000', lines: [`漂泊者${'嗯'.repeat(260)}`] }
  ]
  const partialGateway = {
    async complete(_role: string, request: { messages: Array<{ content: string }> }) {
      if ((request.messages[1]?.content ?? '').includes('漂泊者')) throw new Error('batch boom')
      return { content: '["卡提希娅"]' }
    }
  } as unknown as LlmGateway
  const partial = await collectGlobalTermEvidence({
    gateway: partialGateway,
    port: fakePort(calls, { 卡提希娅: [{ wrong: '卡提西亚', right: '卡提希娅', status: 'confirmed' }] }, {}),
    sessionId: 's1',
    mode: 'global-partial',
    cues: globalCues,
    batchChars: 200
  })
  assert.deepEqual(partial.batches, { total: 2, ok: 1, failed: 1 })
  assert.equal(partial.errors?.length, 1)
  assert.match(partial.errors?.[0] ?? '', /batch boom/)
  assert.equal(partial.stats.kbHits, 1)

  clearTermEvidenceCache()
  const allFailGateway = {
    async complete() {
      throw new LlmGatewayError('truncated', 'LLM 输出被截断（finish_reason=length）')
    }
  } as unknown as LlmGateway
  const failed = await collectGlobalTermEvidence({
    gateway: allFailGateway,
    port: fakePort(calls, {}, {}),
    sessionId: 's1',
    mode: 'global-fail',
    cues: globalCues,
    batchChars: 200
  })
  assert.equal(failed.items.length, 0)
  assert.deepEqual(failed.batches, { total: 2, ok: 0, failed: 2 })
  assert.equal(failed.errors?.length, 2)
  assert.match(failed.errors?.[0] ?? '', /truncated/)
  clearTermEvidenceCache()
})
