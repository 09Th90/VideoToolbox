
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StdioCalibToolPort } from '@vt/calib/workflow'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')

/**
 * v3 W8.1 门禁：calib_kb_promote 权威学习库写入语义。
 * - 置信门槛 0.85：high(0.9) 入库、medium(0.6) 拒；
 * - 去重 / 已 confirmed 跳过 / 空词拒；
 * - 原子写入：成功后 status=confirmed 且其它键不变；
 * - 失败回滚：目标不可写时 state=rollback 且旧库逐字节不变。
 */

function port(): StdioCalibToolPort {
  return new StdioCalibToolPort({
    command: process.env.VT_PYTHON_EXE || 'py',
    args: process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER],
    cwd: ROOT,
    env: { ...process.env },
    timeoutMs: 60000
  })
}

function kbFixture(file: string): void {
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        version: 1,
        candidates: {
          'pgr|帕弥什': {
            wrong: '帕弥什',
            right: '战双帕弥什',
            mode: 'pgr',
            count: 2,
            uncorrected: 0,
            status: 'candidate',
            cues: [3],
            samples: [],
            ref_tokens: {},
            unc_ref_tokens: {},
            first: '2026-01-01',
            last: '2026-01-02',
            alts: {},
            sync: false
          }
        },
        entries: [{ wrong: '既有官方', right: '既有官方名', mode: 'pgr' }]
      },
      null,
      1
    ),
    'utf8'
  )
}

test('W8.1 MCP promote：过闸入库、medium 拒、重复 confirmed 跳过、其它键不变', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-promote-'))
  const kb = path.join(temp, 'subtitle_learned_kb.json')
  kbFixture(kb)
  const client = port()
  try {
    await client.start()
    const result = await client.callTool<{ state: string; promoted: string[]; skipped: Array<{ key: string; reason: string }> }>(
      'calib_kb_promote',
      {
        kbPath: kb,
        entries: [
          { term: '帕弥什', official: '战双帕弥什', mode: 'pgr', confidence: 0.9, cue: 3 },
          { term: '中置信', official: '中置信官方', mode: 'pgr', confidence: 0.6, cue: 4 },
          { term: '', official: '空词官方', mode: 'pgr', confidence: 0.9, cue: 5 }
        ]
      }
    )
    assert.equal(result.state, 'ok')
    assert.deepEqual(result.promoted, ['pgr|帕弥什'])
    assert.equal(result.skipped.length, 2)
    const payload = JSON.parse(fs.readFileSync(kb, 'utf8'))
    assert.equal(payload.candidates['pgr|帕弥什'].status, 'confirmed')
    assert.equal(payload.candidates['pgr|帕弥什'].count, 3)
    assert.equal(payload.candidates['pgr|帕弥什'].sync, true)
    assert.deepEqual(payload.entries, [{ wrong: '既有官方', right: '既有官方名', mode: 'pgr' }])
    assert.equal(payload.candidates['pgr|中置信'], undefined)

    const again = await client.callTool<{ state: string; promoted: string[]; skipped: Array<{ key: string; reason: string }> }>(
      'calib_kb_promote',
      { kbPath: kb, entries: [{ term: '帕弥什', official: '战双帕弥什', mode: 'pgr', confidence: 0.9, cue: 3 }] }
    )
    assert.equal(again.state, 'skip')
    assert.equal(again.promoted.length, 0)
    assert.ok(again.skipped.some((s) => s.reason.includes('confirmed')))
  } finally {
    await client.close().catch(() => undefined)
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('W8.1 MCP promote：写入失败回滚，旧库逐字节不变', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-promote-rb-'))
  const kb = path.join(temp, 'subtitle_learned_kb.json')
  kbFixture(kb)
  const before = fs.readFileSync(kb, 'utf8')
  fs.chmodSync(kb, 0o444)
  const client = port()
  try {
    await client.start()
    const result = await client.callTool<{ state: string; reason?: string; promoted: string[] }>('calib_kb_promote', {
      kbPath: kb,
      entries: [{ term: '帕弥什', official: '战双帕弥什', mode: 'pgr', confidence: 0.9, cue: 3 }]
    })
    assert.equal(result.state, 'rollback', JSON.stringify(result))
    assert.equal(result.promoted.length, 0)
    fs.chmodSync(kb, 0o644)
    assert.equal(fs.readFileSync(kb, 'utf8'), before)
  } finally {
    await client.close().catch(() => undefined)
    try {
      fs.chmodSync(kb, 0o644)
    } catch {
      /* 已恢复 */
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})