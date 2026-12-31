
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
    {
      今州: {
        results: [
          {
            title: '今州 - 维基',
            snippet: '今州（Jinzhou）是游戏中的城邦。',
            url: 'https://wiki.biligame.com/wutheringwaves/jinzhou',
            tier: 'wiki',
            exact: false
          }
        ]
      }
    }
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
  assert.match(text, /卡提希娅：校准库·已确认官方中文为「卡提希娅」（供参考）/)
  assert.match(text, /今州：未定/)
  assert.match(text, /今州（Jinzhou）是游戏中的城邦/)
})

test('证据预检：库里的整句例句不算官方名，且未查证中文错形绝不单独锁定', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = gatewayReturning('["漂泊者"]')
  const port = fakePort(calls, { 漂泊者: [{ wrong: '漂泊者', right: '漂泊者踏上了旅途。', status: 'confirmed' }] }, {})
  const report = await collectTermEvidence({ gateway, port, sessionId: 's1', mode: 'wuthering', cues })
  assert.equal(report.stats.kbHits, 0)
  assert.equal(report.items.some((item) => item.term === '漂泊者' && item.source === 'unverified'), false)
  const text = renderTermEvidence(report)
  assert.doesNotMatch(text, /禁止改动该专名/)
  assert.doesNotMatch(text, /漂泊者 → 未查证/)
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
  assert.match(renderTermEvidence(report), /Zenless：校准库·已确认官方中文为「绝区零」/)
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
  const responses = Array.from({ length: 6 }, (_, index) => `["TestTerm${index + 1}"]`)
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
      cues: [{ cueIndex, timing: '00:00:01,000 --> 00:00:02,000', lines: [`TestTerm${cueIndex}`] }],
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
      return { content: '["卡提希娅","Wanderer"]' }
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
    {
      今州: {
        results: [
          {
            title: '今州',
            snippet: `今州（Jinzhou）是城邦。${'补充说明'.repeat(60)}`,
            url: 'https://wiki.biligame.com/wutheringwaves/jinzhou',
            tier: 'wiki'
          }
        ]
      }
    }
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
  assert.match(text, /卡提希娅：校准库·已确认官方中文为「卡提希娅」（供参考）/)
  assert.match(text, /Wanderer：暂未查到权威中文名/)
  assert.match(text, /保留原名/)
  assert.doesNotMatch(text, /禁止改动该专名/)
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


test('证据预检：entityMatches 只凭 en 命中权威实体（前8个variants不含en），不再联网', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const gateway = gatewayReturning('["Wuthering Waves"]')
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') {
        return {
          matches: [{ wrong: '爱过', right: '太喜欢', status: 'confirmed' }],
          entityMatches: [{
            canonical: '鸣潮', en: 'Wuthering Waves', ja: '鳴潮', ko: '명조',
            variants: ['Wither Waves', 'Withering Waves', '枯萎的波浪', '枯萎浪潮', '枯萎波浪', '枯萎之波', '枯萎浪', '枯萎波'],
            modes: ['bi']
          }]
        }
      }
      if (name === 'web_search') return { results: [{ title: '垃圾', snippet: '无关', url: 'https://tyler-brown.com/x', tier: 'other' }] }
      return {}
    }
  }
  const wuwaCues: CalibCue[] = [
    { cueIndex: 2, timing: '', lines: ['某个《咆哮波浪》角色。在', 'a certain Wuthering Waves character. In'] }
  ]
  const report = await collectTermEvidence({
    gateway, port, sessionId: 's1', mode: 'DETECT=bi', cues: wuwaCues,
    sourceName: 'Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0).zh.srt'
  })
  assert.equal(report.items.some((i) => i.official === '鸣潮' && i.source === 'kb'), true, JSON.stringify(report))
  assert.equal(report.stats.kbHits, 1)
  assert.equal(calls.filter((c) => c.name === 'web_search').length, 0, 'KB 已命中不应联网')
  const text = renderTermEvidence(report)
  assert.match(text, /Wuthering Waves：校准库·已确认官方中文为「鸣潮」（供参考）/)
  assert.doesNotMatch(text, /咆哮波浪 →/)
  assert.doesNotMatch(text, /禁止改动/)
})

test('证据预检：子串陷阱消除（查 Wuthering Waves 绝不命中 Wuthering Waves Meet → 燕云十六声）', async () => {
  clearTermEvidenceCache()
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') {
        return {
          matches: [{ wrong: 'Wuthering Waves Meet', right: '燕云十六声', status: 'confirmed' }],
          entityMatches: [{ canonical: '燕云十六声', en: 'Where Winds Meet', variants: ['Wuthering Waves Meet'], modes: ['bi'] }]
        }
      }
      return { results: [] }
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["Wuthering Waves"]'), port, sessionId: 's1', mode: 'bi',
    cues: [{ cueIndex: 1, timing: '', lines: ['燕云十六声游戏', 'I play Wuthering Waves'] }]
  })
  assert.equal(report.items.some((i) => i.official === '燕云十六声'), false, JSON.stringify(report))
})

test('证据预检：配对抽取把中文错形挂到源词上，未查证时回退源文 S 且不回显中文错形', async () => {
  clearTermEvidenceCache()
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') return { matches: [] }
      return { results: [] }
    }
  }
  const pairGateway = gatewayReturning('[{"sourceTerm":"Unknown Relic","zhSurface":"神秘遗物甲"}]')
  const report = await collectTermEvidence({
    gateway: pairGateway, port, sessionId: 's1', mode: 'bi',
    cues: [{ cueIndex: 1, timing: '', lines: ['获得神秘遗物甲', 'Got an Unknown Relic'] }]
  })
  assert.equal(report.items.length, 1, JSON.stringify(report))
  assert.equal(report.items[0]?.source, 'unverified')
  assert.equal(report.items[0]?.sourceTerm ?? report.items[0]?.term, 'Unknown Relic')
  const text = renderTermEvidence(report)
  assert.match(text, /Unknown Relic/)
  assert.match(text, /保留原名/)
  assert.doesNotMatch(text, /神秘遗物甲/, 'unverified 行不得回显中文错形造成 priming')
  assert.doesNotMatch(text, /禁止改动该专名/)
  assert.equal(text, renderTermEvidence(report), '同一 report 渲染必须逐字节稳定')
})

test('证据预检：指定保留拉丁原名（Corey）单独标注，不与官中混淆', async () => {
  clearTermEvidenceCache()
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') {
        return { matches: [], entityMatches: [{ canonical: 'Corey', en: '', variants: ['科里'], modes: ['bi'] }] }
      }
      return { results: [] }
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["Corey"]'), port, sessionId: 's1', mode: 'bi',
    cues: [{ cueIndex: 1, timing: '', lines: ['我是科里', "I'm Corey"] }]
  })
  assert.equal(report.items[0]?.official, 'Corey')
  assert.equal(report.items[0]?.keepLatin, true)
  assert.match(renderTermEvidence(report), /保留.*原名/)
})

test('证据预检：垃圾/越级/标题不相关的联网结果一律拒收，且垃圾结果不写负缓存与不计 webHits', async () => {
  clearTermEvidenceCache()
  const badResults = [
    { title: '白丝 Porn HD Videos', url: 'https://tyler-brown.com/video/x', snippet: 'Unrelated content', tier: 'other', exact: false },
    { title: 'DeepSeek', url: 'https://cdn.deepseek.com/', snippet: 'Chat with DeepSeek AI assistant', tier: 'other', exact: false },
    // tier 虽是 wiki（wiki.gg 其他游戏站），但标题不含待查词，也不是 exact：
    { title: 'Epic Battle Fantasy Wiki', url: 'https://epicbattlefantasy.wiki.gg/wiki/welcome', snippet: 'Welcome to the Epic Battle Fantasy Wiki, a great game wiki.', tier: 'wiki', exact: false }
  ]
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') return { matches: [] }
      if (name === 'web_search') return { results: badResults }
      return {}
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["Unknown Relic"]'), port, sessionId: 's1', mode: 'bi',
    cues: [{ cueIndex: 1, timing: '', lines: ['未知遗物', 'an Unknown Relic'] }]
  })
  assert.equal(report.stats.webHits, 0, JSON.stringify(report))
  assert.equal(report.items[0]?.source, 'unverified')

  // 紧接着同一词 KB/web 恢复正常时，第二次查询必须能查到（证明 unverified 没被缓存 2h）
  clearTermEvidenceCache() // 清理只限内存正缓存不影响；下面显式测「不清缓存也能恢复」用独立词
  let healthy = false
  const recoverPort: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') {
        return healthy ? { matches: [{ wrong: 'RareItemXYZ', right: '珍稀道具XYZ', status: 'confirmed' }] } : { matches: [] }
      }
      return { results: [] }
    }
  }
  const opts = {
    gateway: gatewayReturning('["RareItemXYZ"]'), port: recoverPort, sessionId: 's1', mode: 'recover-mode',
    cues: [{ cueIndex: 1, timing: '', lines: ['获得 RareItemXYZ', 'Got RareItemXYZ'] }]
  }
  const first = await collectTermEvidence(opts)
  assert.equal(first.stats.kbHits, 0)
  healthy = true
  const second = await collectTermEvidence(opts)
  assert.equal(second.stats.kbHits, 1, '未命中不得写入 2h 负缓存')
})

test('证据预检：web 检索词只用作品短名 + 源词，不拼视频长标题与 .zh 后缀', async () => {
  clearTermEvidenceCache()
  const queries: string[] = []
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      if (name === 'kb_lookup') return { matches: [] }
      if (name === 'web_search') { queries.push(String(args.query)); return { results: [] } }
      return {}
    }
  }
  await collectTermEvidence({
    gateway: gatewayReturning('["Rustbound"]'), port, sessionId: 's1', mode: 'DETECT=bi',
    sourceName: 'Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0).zh.srt',
    cues: [{ cueIndex: 138, timing: '', lines: ['哦，Rustbound。', 'Oh, Rustbound.'] }]
  })
  assert.ok(queries.length > 0)
  for (const q of queries) {
    assert.ok(!q.includes('Music Composer Reacts'), q)
    assert.ok(!q.includes('Silent Heartbeat'), q)
    assert.ok(!q.includes('.zh'), q)
    assert.ok(q.includes('Rustbound'), q)
  }
})

test('证据预检：确定性参考行预扫兜底（抽取只给中文错形仍输出 Wuthering Waves → 鸣潮）', async () => {
  clearTermEvidenceCache()
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args })
      if (name === 'kb_lookup') {
        return {
          matches: [],
          // 模拟只返回旧式单查结果、未按 en 命中：预扫仍须独立兜底。
          batchResults: [{ query: '咆哮波浪', matches: [], entityMatches: [] }],
          prescanMatches: [{
            canonical: '鸣潮', en: 'Wuthering Waves', ja: '鳴潮', ko: '명조',
            modes: ['bi'], matchedForms: ['Wuthering Waves'], cueIndexes: [2, 19], hitCount: 2
          }]
        }
      }
      return { results: [] }
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["咆哮波浪"]'), port, sessionId: 's1', mode: 'DETECT=bi',
    maxWebLookups: 0,
    sourceName: 'Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0).zh.srt',
    cues: [
      { cueIndex: 2, timing: '', lines: ['某个《咆哮波浪》角色。在', 'a certain Wuthering Waves character. In'] },
      { cueIndex: 19, timing: '', lines: ['穿越《咆哮波浪》', 'through Wuthering Waves, so if there\'s'] }
    ]
  })
  assert.equal(report.stats.kbHits, 1, JSON.stringify(report))
  assert.equal(report.stats.unresolved, 0, JSON.stringify(report))
  const kbCall = calls.find((c) => c.name === 'kb_lookup')
  assert.ok(kbCall && Array.isArray(kbCall.args.refs) && kbCall.args.refs.length === 2, JSON.stringify(calls))
  const text = renderTermEvidence(report)
  assert.match(text, /- Wuthering Waves：校准库·已确认官方中文为「鸣潮」（供参考）/, text)
  assert.doesNotMatch(text, /咆哮波浪/, text)
})

test('证据预检：未查证纯中文错形不进入证据表（旧版“禁止改动该专名”不再出现）', async () => {
  clearTermEvidenceCache()
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') return { matches: [] }
      return { results: [] }
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["咆哮波浪"]'), port, sessionId: 's1', mode: 'DETECT=bi',
    maxWebLookups: 0,
    cues: [{ cueIndex: 2, timing: '', lines: ['某个《咆哮波浪》角色。在', 'a certain Wuthering Waves character. In'] }]
  })
  assert.equal(report.items.length, 0, JSON.stringify(report))
  assert.equal(report.diagnostics?.omittedUnverifiedZh, 1, JSON.stringify(report))
  const text = renderTermEvidence(report)
  assert.equal(text, '')
  assert.doesNotMatch(text, /禁止改动该专名/)
})

test('证据预检：韩文片名也能识别作品短名（명조 → 鸣潮），query 带作品锚点且不拼长标题', async () => {
  clearTermEvidenceCache()
  const queries: string[] = []
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      if (name === 'kb_lookup') return { matches: [] }
      if (name === 'web_search') { queries.push(String(args.query)); return { results: [] } }
      return {}
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["Huanglong"]'), port, sessionId: 's1', mode: 'endo-bi',
    sourceName: '[26.12.22.] 명조 4.0 메인 스토리 ｜ 조수 임무 5장 서막부터「노을빛에 다시 타오르는 지난날」- 매드라이프 다시보기-_ko_auto.zh_第1部分.srt',
    cues: [{ cueIndex: 1, timing: '', lines: ['我们到了瑝珑。', 'We are in Huanglong.'] }]
  })
  assert.ok(queries.length > 0)
  for (const q of queries) {
    assert.ok(q.startsWith('鸣潮 '), q)
    assert.ok(!q.includes('메인 스토리') && !q.includes('.zh'), q)
  }
  assert.equal(report.diagnostics?.webWork, '鸣潮')
  assert.equal(report.diagnostics?.webAttempted, 1, JSON.stringify(report.diagnostics))
  assert.equal(report.diagnostics?.webQueries, queries.length, JSON.stringify(report.diagnostics))
  assert.equal(report.stats.webHits, 0)
  assert.equal(report.diagnostics?.webEmpty, queries.length, JSON.stringify(report.diagnostics))
})

test('证据预检：中文标题的 wiki 条目只要摘要含源词即可采纳（不再要求标题含英文源词）', async () => {
  clearTermEvidenceCache()
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string) {
      if (name === 'kb_lookup') return { matches: [] }
      if (name === 'web_search') {
        return {
          results: [{
            title: '角色/洛瑟菈',
            url: 'https://wiki.biligame.com/wutheringwaves/%E8%A7%92%E8%89%B2/%E6%B4%9B%E7%91%9F%E8%8F%88',
            snippet: '洛瑟菈的英语名称 Lucilla，来自于拉丁语，意为“光”。',
            tier: 'wiki',
            exact: false
          }]
        }
      }
      return {}
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["Lucilla"]'), port, sessionId: 's1', mode: 'bi',
    sourceName: 'Wuthering Waves 4.0 主线剧情 第1部分.srt',
    cues: [{ cueIndex: 3, timing: '', lines: ['露西拉笑了。', 'Lucilla smiled.'] }]
  })
  assert.equal(report.stats.webHits, 1, JSON.stringify(report))
  const item = report.items.find((row) => row.source === 'web')
  assert.ok(item, JSON.stringify(report.items))
  assert.match(item.snippet ?? '', /Lucilla/)
  assert.equal(item.tier, 'wiki')
  assert.equal(report.diagnostics?.webWork, '鸣潮')
  assert.equal(report.diagnostics?.webRejected, 0, JSON.stringify(report.diagnostics))
})

test('证据预检：联网遥测记录 webAttempted/webQueries/webRejected/webEmpty/webWork', async () => {
  clearTermEvidenceCache()
  const port: CalibToolPort = {
    async start() {}, async close() {},
    async callTool(name: string, args: Record<string, unknown>) {
      if (name === 'kb_lookup') return { matches: [] }
      if (name === 'web_search') {
        if (String(args.query).includes('Unknown Relic')) {
          return {
            results: [{
              title: 'Epic Battle Fantasy Wiki',
              url: 'https://epicbattlefantasy.wiki.gg/wiki/welcome',
              snippet: 'Welcome to the Epic Battle Fantasy Wiki, a great game wiki.',
              tier: 'wiki',
              exact: false
            }]
          }
        }
        return { results: [] }
      }
      return {}
    }
  }
  const report = await collectTermEvidence({
    gateway: gatewayReturning('["Unknown Relic","Zyra"]'), port, sessionId: 's1', mode: 'bi',
    cues: [{ cueIndex: 1, timing: '', lines: ['未知遗物和 Zyra。', 'an Unknown Relic and Zyra.'] }]
  })
  assert.equal(report.stats.webHits, 0, JSON.stringify(report))
  assert.equal(report.diagnostics?.webWork, '', JSON.stringify(report.diagnostics))
  assert.equal(report.diagnostics?.webAttempted, 2, JSON.stringify(report.diagnostics))
  assert.equal(report.diagnostics?.webQueries, 4, JSON.stringify(report.diagnostics))
  assert.equal(report.diagnostics?.webRejected, 2, JSON.stringify(report.diagnostics))
  assert.equal(report.diagnostics?.webEmpty, 2, JSON.stringify(report.diagnostics))
})
