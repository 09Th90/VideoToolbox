
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'fixture_bi.srt')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const PYTHON_ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

class McpProcess {
  child: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  stderr = ''

  constructor() {
    this.child = spawn(PYTHON, PYTHON_ARGS, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => this.onLine(line))
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000)
    })
  }

  private onLine(line: string): void {
    const text = line.trim()
    if (!text) return
    const message = JSON.parse(text) as { id?: number; result?: unknown; error?: { message?: string } }
    if (typeof message.id !== 'number') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new Error(message.error.message || 'MCP error'))
    else pending.resolve(message.result)
  }

  request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP 超时：${method} stderr=${this.stderr}`))
      }, 20000)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  async call(name: string, args: Record<string, unknown>): Promise<any> {
    const response = await this.request('tools/call', { name, arguments: args })
    if (response.isError) throw new Error(response.structuredContent?.data?.error || response.content?.[0]?.text)
    return response.structuredContent.data
  }

  async close(): Promise<void> {
    this.child.stdin.end()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill()
        resolve()
      }, 1500)
      this.child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

test('MCP：初始化、工具清单 22 个、ping', async () => {
  const server = new McpProcess()
  try {
    const init = await server.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
    assert.equal(init.serverInfo.name, 'vt-calib-mcp')
    const tools = await server.request('tools/list', {})
    const names = tools.tools.map((tool: { name: string }) => tool.name)
    assert.deepEqual(names, [
      'calib_ping',
      'calib_session_open',
      'calib_session_close',
      'calib_plan',
      'calib_chunk_context',
      'calib_validate_change',
      'calib_validate_rewrite',
      'calib_commit_chunk',
      'calib_finalize',
      'calib_verify',
      'kb_lookup',
      'web_search',
      'web_fetch',
      'media_audio_evidence',
      'media_frame_evidence',
      'calib_consistency',
      'calib_audit',
      'calib_meta',
      'calib_kb_candidates',
      'calib_kb_promote',
      'srt_context',
      'calib_check_candidate'
    ])
    const ping = await server.call('calib_ping', {})
    assert.equal(ping.pong, true)
  } finally {
    await server.close()
  }
})

test('MCP 校准工作流：plan → context → validate → commit → finalize → verify', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-mcp-flow-'))
  try {
    const session = await server.call('calib_session_open', { sourcePath: FIXTURE, mode: 'ak', workDir: temp, chunkSize: 2 })
    assert.equal(session.cueCount, 142)
    const plan = await server.call('calib_plan', { sessionId: session.sessionId, maxCues: 2, maxChars: 6000 })
    assert.equal(plan.count, 71)
    const first = plan.chunks[0]
    const context = await server.call('calib_chunk_context', { sessionId: session.sessionId, chunkId: first.chunkId })
    assert.equal(context.cues.length, 2)
    assert.match(context.validationToken, /^[a-f0-9]{32}$/)

    const sourceCue = context.cues[0]
    const changedText = `${sourceCue.lines[0]}（修订）\n${sourceCue.lines[1]}`
    const validation = await server.call('calib_validate_change', {
      sessionId: session.sessionId,
      chunkId: first.chunkId,
      validationToken: context.validationToken,
      changes: [{ cueIndex: sourceCue.cueIndex, text: changedText }]
    })
    assert.equal(validation.ok, true)

    const commit = await server.call('calib_commit_chunk', {
      sessionId: session.sessionId,
      chunkId: first.chunkId,
      validationToken: context.validationToken,
      changes: [{ cueIndex: sourceCue.cueIndex, text: changedText }],
      idempotencyKey: 'idem-1'
    })
    assert.equal(commit.committed, 1)
    const again = await server.call('calib_commit_chunk', {
      sessionId: session.sessionId,
      chunkId: first.chunkId,
      validationToken: context.validationToken,
      changes: [{ cueIndex: sourceCue.cueIndex, text: changedText }],
      idempotencyKey: 'idem-1'
    })
    assert.equal(again.idempotent, true)

    const final = await server.call('calib_finalize', { sessionId: session.sessionId, outPath: path.join(temp, 'out.srt') })
    assert.equal(final.cueCount, 142)
    const verify = await server.call('calib_verify', { sessionId: session.sessionId, outputPath: final.outputPath })
    assert.equal(verify.ok, true, JSON.stringify(verify.errors))
    const output = fs.readFileSync(final.outputPath, 'utf8')
    assert.match(output, /（修订）/)
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('MCP：过期 token、英文行改动、越界 cue 均被拒绝', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-mcp-reject-'))
  try {
    const session = await server.call('calib_session_open', { sourcePath: FIXTURE, mode: 'ak', workDir: temp })
    const plan = await server.call('calib_plan', { sessionId: session.sessionId, maxCues: 2 })
    const context = await server.call('calib_chunk_context', { sessionId: session.sessionId, chunkId: plan.chunks[0].chunkId })
    const cue = context.cues[0]

    const stale = await server.call('calib_validate_change', {
      sessionId: session.sessionId,
      chunkId: plan.chunks[0].chunkId,
      validationToken: 'deadbeef',
      changes: [{ cueIndex: cue.cueIndex, text: cue.lines.join('\n') }]
    })
    assert.equal(stale.ok, false)
    assert.deepEqual(stale.errors, ['STALE_CONTEXT'])

    const english = await server.call('calib_validate_change', {
      sessionId: session.sessionId,
      chunkId: plan.chunks[0].chunkId,
      validationToken: context.validationToken,
      changes: [{ cueIndex: cue.cueIndex, text: `${cue.lines[0]}\nchanged english line` }]
    })
    assert.equal(english.ok, false)
    assert.match(english.errors.join(';'), /英文参考行/)
    assert.equal(english.violations?.[0]?.code, 'english_line_changed')
    assert.equal(english.violations?.[0]?.severity, 'hard')

    const bypass = await server.call('calib_validate_change', {
      sessionId: session.sessionId,
      chunkId: plan.chunks[0].chunkId,
      validationToken: context.validationToken,
      changes: [{ cueIndex: cue.cueIndex, text: `${cue.lines[0]}\nchanged english line` }],
      acceptedOverrides: [
        {
          cueIndex: cue.cueIndex,
          code: 'english_line_changed',
          justification: '想保留英文改写',
          evidence: '无'
        }
      ]
    })
    assert.equal(bypass.ok, false)
    assert.ok(bypass.violations?.some((item: { code: string; severity: string; blocking?: boolean }) => item.code === 'english_line_changed' && item.severity === 'hard' && item.blocking === true))
    assert.equal(bypass.violations?.some((item: { code: string }) => item.code === 'invalid_override'), false)

    const outside = await server.call('calib_validate_change', {
      sessionId: session.sessionId,
      chunkId: plan.chunks[0].chunkId,
      validationToken: context.validationToken,
      changes: [{ cueIndex: 99, text: 'x' }]
    })
    assert.equal(outside.ok, false)
    assert.match(outside.errors.join(';'), /不属于/)

    const rewrite = await server.call('calib_validate_rewrite', { original: cue.lines.join('\n'), rewritten: `${cue.lines[0]}\nBAD` })
    assert.equal(rewrite.ok, false)
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('Python 引擎拒绝原因分类：所有引擎原因均为非阻断 soft 建议', () => {
  const cases = [
    '改坏了官方名（展示）',
    "新增了原文没有的拉丁词 'Gambit'",
    '改写后长度 25 相对原文 11 膨胀过大',
    '行数与原文不符：2 → 1',
    '某种没见过的拒绝'
  ]
  const script = `
import importlib.util, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(${JSON.stringify(SERVER)}).parent))
spec = importlib.util.spec_from_file_location('calib_mcp_server', ${JSON.stringify(SERVER)})
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
cases = ${JSON.stringify(cases)}
print(json.dumps({case: list(module.classify_engine_reason(case)) for case in cases}, ensure_ascii=False))
`
  const args = process.env.VT_PYTHON_EXE ? ['-c', script] : ['-3.12', '-c', script]
  const result = spawnSync(PYTHON, args, { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout.trim()) as Record<string, [string, string]>
  assert.deepEqual(parsed[cases[0]], ['canonical_lost', 'soft'])
  assert.deepEqual(parsed[cases[1]], ['latin_added', 'soft'])
  assert.deepEqual(parsed[cases[2]], ['length_growth', 'soft'])
  assert.deepEqual(parsed[cases[3]], ['engine_suggestion', 'soft'])
  assert.deepEqual(parsed[cases[4]], ['engine_suggestion', 'soft'])
})

test('Python 校验器：语义意见只作非阻断建议，结构错误仍阻断', () => {
  const script = `
import importlib.util, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(${JSON.stringify(SERVER)}).parent))
spec = importlib.util.spec_from_file_location('calib_mcp_server', ${JSON.stringify(SERVER)})
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
cues = [module.Cue(1, '00:00:00,000 --> 00:00:01,000', ['Hello.', '你好。'])]
session = module.Session('s1', 'test', Path('x.srt'), Path('.'), cues, '', '\\n', 'hash', engine_mode='delegate')
chunk = {'chunkId': 'c1', 'startIndex': 1, 'endIndex': 1}
module.delegate_validate = lambda *args: [('canonical_lost', 'soft', 'cue 1 参考建议：改坏了官方名（展示）')]
changes = [{'cueIndex': 1, 'text': 'Hello.\\n你好呀。'}]
_, bare = module.validate_changes(session, chunk, changes)
proof = [{'cueIndex': 1, 'code': 'canonical_lost', 'justification': '普通名词', 'evidence': 'Hello.'}]
_, with_proof = module.validate_changes(session, chunk, changes, proof)
_, hard = module.validate_changes(
    session, chunk, [{'cueIndex': 1, 'text': '你好呀。'}],
    [{'cueIndex': 1, 'code': 'line_count_changed', 'justification': 'x', 'evidence': 'y'}]
)
print(json.dumps({'bare': bare, 'with_proof': with_proof, 'hard': hard}, ensure_ascii=False))
`
  const args = process.env.VT_PYTHON_EXE ? ['-c', script] : ['-3.12', '-c', script]
  const result = spawnSync(PYTHON, args, { cwd: ROOT, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout.trim()) as {
    bare: Array<{ code: string; severity: string; blocking: boolean }>
    with_proof: Array<{ code: string; severity: string; blocking: boolean }>
    hard: Array<{ code: string; severity: string; blocking: boolean }>
  }
  assert.equal(parsed.bare.length, 1)
  assert.equal(parsed.bare[0].code, 'canonical_lost')
  assert.equal(parsed.bare[0].severity, 'soft')
  assert.equal(parsed.bare[0].blocking, false)
  assert.deepEqual(parsed.with_proof, parsed.bare, '旧 acceptedOverrides 参数不再改变建议结果')
  assert.ok(parsed.hard.some((item) => item.code === 'line_count_changed' && item.severity === 'hard' && item.blocking === true))
  assert.equal(parsed.hard.some((item) => item.code === 'invalid_override'), false)
})

test('MCP：web_fetch 拒绝本机/内网地址；kb_lookup 无库时不伪造', async () => {
  const server = new McpProcess()
  try {
    await assert.rejects(() => server.call('web_fetch', { url: 'http://127.0.0.1:9/x' }), /本机|内网|禁止/)
    await assert.rejects(() => server.call('web_fetch', { url: 'file:///etc/passwd' }), /http/)
    const kb = await server.call('kb_lookup', { query: 'PGR', mode: 'pgr' })
    assert.ok(Array.isArray(kb.matches))
  } finally {
    await server.close()
  }
})
