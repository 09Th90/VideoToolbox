
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StdioCalibToolPort } from '@vt/calib/workflow'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')

/**
 * 校准库接线门禁：legacy 会话也要从知识库挑出「错形 → 官方名」热规则，
 * 并且只收可信条目（短通用词 / 低置信候选不进块上下文）。
 */
const SRT = `1
00:00:01,000 --> 00:00:04,000
All right, the next one also from Carl
好了，下一个也是卡尔的

2
00:00:04,000 --> 00:00:07,000
Lotta. This one's for Rogan and Josh
戏剧。谢谢你，卡尔·洛塔。

3
00:00:07,000 --> 00:00:10,000
That is Fungal Riley Everlasting
真菌莱利永恒是
`

function kbFixture(file: string): void {
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      candidates: {
        'bi|戏剧。谢谢你，卡尔·洛塔。': {
          wrong: '戏剧。谢谢你，卡尔·洛塔。',
          right: '播放。谢谢你，卡尔·洛塔。',
          mode: 'bi',
          count: 2,
          status: 'confirmed',
          sync: true
        },
        'bi|真菌莱利永恒是': {
          wrong: '真菌莱利永恒是',
          right: '《Fungal Rule》就是这个名字',
          mode: 'bi',
          count: 1,
          status: 'confirmed'
        },
        'bi|主题': {
          wrong: '主题',
          right: '动机',
          mode: 'bi',
          count: 1,
          status: 'confirmed'
        },
        'bi|候选句': {
          wrong: '候选句',
          right: '候选句官方',
          mode: 'bi',
          count: 9,
          status: 'candidate'
        }
      }
    }),
    'utf8'
  )
}

test('校准库：legacy 会话的块上下文带真实热规则，过滤低置信与短通用词', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-kb-glossary-'))
  const kb = path.join(temp, 'subtitle_learned_kb.json')
  kbFixture(kb)
  const srt = path.join(temp, 'sample.en.zh.srt')
  fs.writeFileSync(srt, SRT, 'utf8')
  const client = new StdioCalibToolPort({
    command: process.env.VT_PYTHON_EXE || 'py',
    args: process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER],
    cwd: ROOT,
    env: { ...process.env, VT_CALIB_KB: kb, VT_CALIB_DATA_DIR: temp },
    timeoutMs: 60000
  })
  try {
    await client.start()
    const session = await client.callTool<{ sessionId: string }>('calib_session_open', {
      sourcePath: srt,
      mode: 'bi',
      workDir: path.join(temp, 'work')
    })
    const plan = await client.callTool<{ chunks: Array<{ chunkId: string }> }>('calib_plan', {
      sessionId: session.sessionId,
      maxCues: 40,
      maxChars: 6000
    })
    const context = await client.callTool<{
      glossary: string[]
      kb: { source: string | null; total: number; hits: number }
    }>('calib_chunk_context', { sessionId: session.sessionId, chunkId: plan.chunks[0].chunkId })

    assert.ok(context.glossary.length >= 2, `glossary=${JSON.stringify(context.glossary)}`)
    assert.ok(context.glossary.some((line) => line.includes('戏剧。谢谢你，卡尔·洛塔。') && line.includes('播放。')))
    assert.ok(context.glossary.some((line) => line.includes('真菌莱利永恒是')))
    assert.ok(!context.glossary.some((line) => line.startsWith('主题')), '两字通用词不得套用')
    assert.ok(!context.glossary.some((line) => line.includes('候选句')), '候选条目不得进入块上下文')
    assert.equal(context.kb.hits, context.glossary.length)
    assert.equal(context.kb.source, kb)
    assert.ok(context.kb.total >= 2)
  } finally {
    await client.close().catch(() => undefined)
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
