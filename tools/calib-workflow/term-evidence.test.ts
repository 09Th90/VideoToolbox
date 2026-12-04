import test from 'node:test'
import assert from 'node:assert/strict'
import type { LlmGateway } from '@vt/agent-core'
import { collectTermEvidence, renderTermEvidence } from '../../packages/calib-workflow/src/term-evidence'
import type { CalibToolPort } from '../../packages/calib-workflow/src/mcp-client'
import type { CalibCue } from '../../packages/calib-workflow/src/proposer'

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
