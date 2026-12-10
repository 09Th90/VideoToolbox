// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER = path.join(ROOT, 'python', 'calib_mcp_server.py')
const FIXTURE = path.join(ROOT, 'tools', 'fixtures', 'mode_pgr.srt')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const PYTHON_ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

/**
 * v3 W4 门禁：MCP 领域层委托权威引擎。
 * - delegate 全链路（规则接地 term 改动）+ 逐字节铁律（时间轴/英文行/BOM/CRLF）；
 * - parity：同一确定性改动集合，legacy 与 delegate 输出语义等价（分块边界可不同）；
 * - term 闸门拒绝无知识库依据的改动；rewrite 口径接受同一接地改动；
 * - consistency / meta / kb_candidates 三个新工具；
 * - resumeFrom 起点语义（二校从一校产物起步，绝不回退原始源）；
 * - 引擎不可用 → 显式硬失败，legacy 会话不受影响（flag 关闭行为不变）。
 */

class McpProcess {
  child: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  stderr = ''

  constructor(env: Record<string, string> = {}) {
    this.child = spawn(PYTHON, PYTHON_ARGS, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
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
      }, 60000)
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

interface SrtCue { num: string; timing: string; lines: string[] }

function parseSrt(text: string): SrtCue[] {
  const cues: SrtCue[] = []
  for (const block of text.replace(/^﻿/, '').split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((line) => line.length > 0)
    if (lines.length < 2) continue
    cues.push({ num: lines[0], timing: lines[1], lines: lines.slice(2) })
  }
  return cues
}

const CJK = /[㐀-鿿豈-﫿]/

/** 与引擎 _longest_match_replace 同判据：键长降序、互不重叠单遍最长匹配。 */
function longestMatchReplace(text: string, rules: Array<[string, string]>): { text: string; used: Array<[string, string]> } {
  const pairs = rules
    .filter(([w, c]) => w && c && w !== c)
    .sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  let out = ''
  let i = 0
  const used: Array<[string, string]> = []
  while (i < text.length) {
    const hit = pairs.find(([w]) => text.startsWith(w, i))
    if (hit) {
      out += hit[1]
      used.push(hit)
      i += hit[0].length
    } else {
      out += text[i]
      i += 1
    }
  }
  return { text: out, used }
}

/** 从 chunk_context 的 glossary 挑热规则，对该 cue 中文行做引擎同判据的全量接地替换。 */
function groundedChange(context: any, cueIndex: number): { cueIndex: number; text: string; wrong: string; canon: string } | null {
  const cue = context.cues.find((c: any) => c.cueIndex === cueIndex)
  if (!cue) return null
  const rules = (context.glossary as string[])
    .map((line) => line.split(' → '))
    .filter((pair): pair is [string, string] => pair.length === 2 && Boolean(pair[0]) && Boolean(pair[1]) && pair[0] !== pair[1])
  let firstUsed: [string, string] | null = null
  let changed = false
  const lines = cue.lines.map((line: string) => {
    if (!CJK.test(line)) return line
    const hits = rules.filter(([w]) => line.includes(w))
    if (hits.length === 0) return line
    const result = longestMatchReplace(line, hits)
    if (result.text !== line) {
      changed = true
      if (!firstUsed && result.used.length > 0) firstUsed = result.used[0]
    }
    return result.text
  })
  if (!changed || !firstUsed) return null
  return { cueIndex, text: lines.join('\n'), wrong: firstUsed[0], canon: firstUsed[1] }
}

async function openDelegate(server: McpProcess, temp: string, extra: Record<string, unknown> = {}): Promise<any> {
  return server.call('calib_session_open', {
    sourcePath: FIXTURE, mode: 'pgr', workDir: temp, engine: 'delegate', style: 'term', ...extra
  })
}

async function firstGrounded(server: McpProcess, session: any): Promise<{ chunk: any; context: any; change: { cueIndex: number; text: string; wrong: string; canon: string } }> {
  const plan = await server.call('calib_plan', { sessionId: session.sessionId, maxCues: 4, maxChars: 6000 })
  for (const chunk of plan.chunks) {
    const context = await server.call('calib_chunk_context', { sessionId: session.sessionId, chunkId: chunk.chunkId })
    for (const cue of context.cues) {
      const change = groundedChange(context, cue.cueIndex)
      if (change) return { chunk, context, change }
    }
  }
  throw new Error('黄金语料未找到任何知识库接地改动')
}

test('W4 delegate：全链路 + 逐字节铁律（时间轴/英文行/CRLF/无 BOM 源）', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w4-delegate-'))
  try {
    const session = await openDelegate(server, temp)
    assert.equal(session.engine, 'delegate')
    // 壳解析含空文本块共 251；引擎 parse 计 249 个可校准 cue（空文本块原样保留）。
    assert.equal(session.cueCount, 251)
    assert.ok(session.rulesStats)
    const { chunk, context, change } = await firstGrounded(server, session)
    assert.ok(Array.isArray(context.glossary))
    assert.ok(typeof context.rulesText === 'string')
    assert.equal(context.style, 'term')

    const validation = await server.call('calib_validate_change', {
      sessionId: session.sessionId, chunkId: chunk.chunkId, validationToken: context.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }]
    })
    assert.equal(validation.ok, true, JSON.stringify(validation.errors))
    const commit = await server.call('calib_commit_chunk', {
      sessionId: session.sessionId, chunkId: chunk.chunkId, validationToken: context.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }], idempotencyKey: 'w4-1'
    })
    assert.equal(commit.committed, 1)

    // 旧 chunk_id/text_hash 的 token 提交必须被拒（跨块 token / 伪造 token）。
    const planAgain = await server.call('calib_plan', { sessionId: session.sessionId, maxCues: 4, maxChars: 6000 })
    const otherChunk = planAgain.chunks.find((c: any) => c.chunkId !== chunk.chunkId)
    const otherContext = await server.call('calib_chunk_context', { sessionId: session.sessionId, chunkId: otherChunk.chunkId })
    const cross = await server.call('calib_validate_change', {
      sessionId: session.sessionId, chunkId: chunk.chunkId, validationToken: otherContext.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }]
    })
    assert.equal(cross.ok, false)
    assert.deepEqual(cross.errors, ['STALE_CONTEXT'])
    const forged = await server.call('calib_validate_change', {
      sessionId: session.sessionId, chunkId: chunk.chunkId, validationToken: 'deadbeefdeadbeefdeadbeefdeadbeef',
      changes: [{ cueIndex: change.cueIndex, text: change.text }]
    })
    assert.equal(forged.ok, false)
    assert.deepEqual(forged.errors, ['STALE_CONTEXT'])

    const final = await server.call('calib_finalize', { sessionId: session.sessionId, outPath: path.join(temp, 'out.srt') })
    const verify = await server.call('calib_verify', { sessionId: session.sessionId, outputPath: final.outputPath })
    assert.equal(verify.ok, true, JSON.stringify(verify.errors))

    const raw = fs.readFileSync(final.outputPath)
    assert.ok(raw.includes(Buffer.from('\r\n')), 'CRLF 必须保留')
    assert.ok(!raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), '无 BOM 源不得引入 BOM')
    const sourceCues = parseSrt(fs.readFileSync(FIXTURE, 'utf8'))
    const outCues = parseSrt(raw.toString('utf8'))
    assert.equal(outCues.length, sourceCues.length)
    for (let i = 0; i < sourceCues.length; i += 1) {
      assert.equal(outCues[i].num, sourceCues[i].num)
      assert.equal(outCues[i].timing, sourceCues[i].timing)
      assert.equal(outCues[i].lines.length, sourceCues[i].lines.length)
      for (let j = 0; j < sourceCues[i].lines.length; j += 1) {
        if (!CJK.test(sourceCues[i].lines[j])) {
          assert.equal(outCues[i].lines[j], sourceCues[i].lines[j], `英文行 ${sourceCues[i].num}:${j} 被改动`)
        }
      }
    }
    const changed = outCues.find((c) => c.num === String(change.cueIndex))
    const changedZh = changed?.lines.filter((line) => CJK.test(line)).join('\n') ?? ''
    assert.ok(changedZh.includes(change.canon))
    assert.ok(!changedZh.includes(change.wrong))
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('W4 parity：同一改动集合 legacy 与 delegate 输出语义等价', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w4-parity-'))
  try {
    const delegate = await openDelegate(server, path.join(temp, 'd'))
    const { change } = await firstGrounded(server, delegate)
    const dPlan = await server.call('calib_plan', { sessionId: delegate.sessionId, maxCues: 4 })
    const dChunk = dPlan.chunks.find((c: any) => c.startIndex <= change.cueIndex && c.endIndex >= change.cueIndex)
    const dContext = await server.call('calib_chunk_context', { sessionId: delegate.sessionId, chunkId: dChunk.chunkId })
    await server.call('calib_commit_chunk', {
      sessionId: delegate.sessionId, chunkId: dChunk.chunkId, validationToken: dContext.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }], idempotencyKey: 'p-d'
    })
    const dFinal = await server.call('calib_finalize', { sessionId: delegate.sessionId, outPath: path.join(temp, 'd', 'out.srt') })

    const legacy = await server.call('calib_session_open', { sourcePath: FIXTURE, mode: 'pgr', workDir: path.join(temp, 'l') })
    const lPlan = await server.call('calib_plan', { sessionId: legacy.sessionId, maxCues: 4 })
    const lChunk = lPlan.chunks.find((c: any) => c.startIndex <= change.cueIndex && c.endIndex >= change.cueIndex)
    const lContext = await server.call('calib_chunk_context', { sessionId: legacy.sessionId, chunkId: lChunk.chunkId })
    const lValidation = await server.call('calib_validate_change', {
      sessionId: legacy.sessionId, chunkId: lChunk.chunkId, validationToken: lContext.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }]
    })
    assert.equal(lValidation.ok, true, JSON.stringify(lValidation.errors))
    await server.call('calib_commit_chunk', {
      sessionId: legacy.sessionId, chunkId: lChunk.chunkId, validationToken: lContext.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }], idempotencyKey: 'p-l'
    })
    const lFinal = await server.call('calib_finalize', { sessionId: legacy.sessionId, outPath: path.join(temp, 'l', 'out.srt') })

    const dCues = parseSrt(fs.readFileSync(dFinal.outputPath, 'utf8'))
    const lCues = parseSrt(fs.readFileSync(lFinal.outputPath, 'utf8'))
    const sourceCues = parseSrt(fs.readFileSync(FIXTURE, 'utf8'))
    // delegate 必须保留源的全部块结构（含空文本块）；legacy render 会丢空文本块（已知差异）。
    assert.equal(dCues.length, sourceCues.length)
    const dMap = new Map(dCues.map((c) => [c.num, c]))
    const lMap = new Map(lCues.map((c) => [c.num, c]))
    for (const cue of lCues) {
      const d = dMap.get(cue.num)
      assert.ok(d, `delegate 缺少 cue ${cue.num}`)
      assert.deepEqual(d.lines, cue.lines, `cue ${cue.num} 文本不等价`)
      assert.equal(d.timing, cue.timing)
    }
    // 改动所在 cue 两侧都必须落实同一替换。
    const changedNum = String(change.cueIndex)
    assert.ok(dMap.get(changedNum)?.lines.join('\n').includes(change.canon))
    assert.ok(lMap.get(changedNum)?.lines.join('\n').includes(change.canon))
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('W4 证据闸门：term 拒绝无依据后缀；rewrite 接受同一接地改动；BOM 源保留 BOM', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w4-gate-'))
  try {
    const session = await openDelegate(server, temp)
    const { chunk, context, change } = await firstGrounded(server, session)
    const cue = context.cues.find((c: any) => c.cueIndex === change.cueIndex)
    const suffixLines = cue.lines.map((line: string) => (CJK.test(line) ? `${line}（校准）` : line))
    const rejected = await server.call('calib_validate_change', {
      sessionId: session.sessionId, chunkId: chunk.chunkId, validationToken: context.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: suffixLines.join('\n') }]
    })
    assert.equal(rejected.ok, false)
    assert.match(rejected.errors.join(';'), /引擎校验拒绝/)

    // rewrite 口径：同一接地改动应被接受（整句重写闸门更宽）。
    const rewriteSession = await openDelegate(server, path.join(temp, 'r'), { style: 'rewrite' })
    const r = await firstGrounded(server, rewriteSession)
    const rValidation = await server.call('calib_validate_change', {
      sessionId: rewriteSession.sessionId, chunkId: r.chunk.chunkId, validationToken: r.context.validationToken,
      changes: [{ cueIndex: r.change.cueIndex, text: r.change.text }]
    })
    assert.equal(rValidation.ok, true, JSON.stringify(rValidation.errors))
    const toolRewrite = await server.call('calib_validate_rewrite', {
      sessionId: rewriteSession.sessionId,
      original: r.context.cues.find((c: any) => c.cueIndex === r.change.cueIndex).lines.join('\n'),
      rewritten: r.change.text
    })
    assert.equal(toolRewrite.ok, true, JSON.stringify(toolRewrite.errors))

    // BOM + CRLF 源：delegate finalize 必须原样保留 BOM（legacy render 会丢，属权威对齐改进）。
    const bomSource = path.join(temp, 'bom.srt')
    fs.writeFileSync(bomSource, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fs.readFileSync(FIXTURE)]))
    const bomSession = await server.call('calib_session_open', {
      sourcePath: bomSource, mode: 'pgr', workDir: path.join(temp, 'b'), engine: 'delegate', style: 'term'
    })
    const b = await firstGrounded(server, bomSession)
    await server.call('calib_commit_chunk', {
      sessionId: bomSession.sessionId, chunkId: b.chunk.chunkId, validationToken: b.context.validationToken,
      changes: [{ cueIndex: b.change.cueIndex, text: b.change.text }], idempotencyKey: 'bom-1'
    })
    const bFinal = await server.call('calib_finalize', { sessionId: bomSession.sessionId, outPath: path.join(temp, 'b', 'out.srt') })
    const bVerify = await server.call('calib_verify', { sessionId: bomSession.sessionId, outputPath: bFinal.outputPath })
    assert.equal(bVerify.ok, true, JSON.stringify(bVerify.errors))
    assert.ok(fs.readFileSync(bFinal.outputPath).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'BOM 必须保留')
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('W4 新工具：consistency / meta(prompt+finalize) / kb_candidates', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w4-tools-'))
  try {
    const session = await openDelegate(server, temp)
    const { chunk, context, change } = await firstGrounded(server, session)
    await server.call('calib_commit_chunk', {
      sessionId: session.sessionId, chunkId: chunk.chunkId, validationToken: context.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }], idempotencyKey: 't-1'
    })

    const consistency = await server.call('calib_consistency', { sessionId: session.sessionId })
    assert.ok(Array.isArray(consistency.findings))

    const audit = await server.call('calib_audit', { sessionId: session.sessionId })
    assert.ok(Array.isArray(audit.findings))
    assert.equal(audit.count, audit.findings.length)

    const prompt = await server.call('calib_meta', { sessionId: session.sessionId, action: 'prompt' })
    assert.match(prompt.prompt, /标题/)
    assert.match(prompt.prompt, /10/)
    assert.ok(prompt.sampleCount > 0)
    const meta = await server.call('calib_meta', {
      sessionId: session.sessionId, action: 'finalize',
      raw: JSON.stringify({ title: '战双帕弥什 剧情校准', tags: ['战双帕弥什', '无佐证标签XYZ'], official_terms: [], script_suggestions: [] })
    })
    assert.equal(meta.meta.parsed, true)
    assert.equal(meta.meta.title, '战双帕弥什 剧情校准')
    assert.ok(meta.meta.tags.includes('战双帕弥什'))
    assert.ok(!meta.meta.tags.includes('无佐证标签XYZ'))
    assert.equal(meta.meta.tags.length, 10)

    const candidates = await server.call('calib_kb_candidates', { sessionId: session.sessionId })
    assert.ok(Array.isArray(candidates.candidates))
    assert.ok(candidates.candidates.some((c: any) => change.text.includes(c.official)), JSON.stringify(candidates.candidates.slice(0, 5)))
    assert.match(candidates.note, /不自动入库/)

    // legacy 会话调用新工具 → 显式拒绝（不静默第二套实现）。
    const legacy = await server.call('calib_session_open', { sourcePath: FIXTURE, mode: 'pgr', workDir: path.join(temp, 'l') })
    await assert.rejects(() => server.call('calib_consistency', { sessionId: legacy.sessionId }), /delegate/)
    await assert.rejects(() => server.call('calib_audit', { sessionId: legacy.sessionId }), /delegate/)
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('W4 resumeFrom：二校从一校产物起步，无改动 finalize 与一校输出逐字节一致', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w4-resume-'))
  try {
    const first = await openDelegate(server, path.join(temp, 'r1'))
    const { chunk, context, change } = await firstGrounded(server, first)
    await server.call('calib_commit_chunk', {
      sessionId: first.sessionId, chunkId: chunk.chunkId, validationToken: context.validationToken,
      changes: [{ cueIndex: change.cueIndex, text: change.text }], idempotencyKey: 'r1-1'
    })
    const firstFinal = await server.call('calib_finalize', { sessionId: first.sessionId, outPath: path.join(temp, 'r1', 'round1.srt') })

    const second = await server.call('calib_session_open', {
      sourcePath: FIXTURE, mode: 'pgr', workDir: path.join(temp, 'r2'),
      engine: 'delegate', style: 'term', round: 2, resumeFrom: firstFinal.outputPath,
      lineageId: 'L-w4', prevChanges: [{ cueIndex: change.cueIndex, text: change.text }]
    })
    assert.equal(second.round, 2)
    assert.equal(second.sourceHash, first.sourceHash, '不变量仍以原始源为基准')
    const plan = await server.call('calib_plan', { sessionId: second.sessionId, maxCues: 4 })
    assert.ok(plan.count > 0)
    const ctx = await server.call('calib_chunk_context', { sessionId: second.sessionId, chunkId: plan.chunks[0].chunkId })
    assert.equal(ctx.round, 2)
    assert.equal(ctx.lineageId, 'L-w4')
    const secondFinal = await server.call('calib_finalize', { sessionId: second.sessionId, outPath: path.join(temp, 'r2', 'round2.srt') })
    assert.deepEqual(fs.readFileSync(secondFinal.outputPath), fs.readFileSync(firstFinal.outputPath), '无改动二校输出必须等于一校产物')
    const verify = await server.call('calib_verify', { sessionId: second.sessionId, outputPath: secondFinal.outputPath })
    assert.equal(verify.ok, true, JSON.stringify(verify.errors))
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('W4 引擎不可用：delegate 显式硬失败，legacy 不受影响', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w4-noengine-'))
  const server = new McpProcess({ VT_CALIB_ENGINE_ROOT: path.join(temp, 'definitely-missing') })
  try {
    const ping = await server.call('calib_ping', {})
    assert.equal(ping.authorityEngine.available, false)
    await assert.rejects(
      () => server.call('calib_session_open', { sourcePath: FIXTURE, mode: 'pgr', workDir: temp, engine: 'delegate' }),
      /权威引擎不可用/
    )
    const legacy = await server.call('calib_session_open', { sourcePath: FIXTURE, mode: 'pgr', workDir: temp })
    assert.equal(legacy.engine, 'legacy')
    const plan = await server.call('calib_plan', { sessionId: legacy.sessionId, maxCues: 4 })
    assert.ok(plan.count > 0)
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('W7 只读：round=3 会话 commit 硬拒；meta finalize 防幻觉过滤编造 tag', async () => {
  const server = new McpProcess()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-w7-readonly-'))
  try {
    // 不传 readOnly：round>=3 自动只读（SUMMARY 语义）。
    const session = await openDelegate(server, temp, { round: 3 })
    const plan = await server.call('calib_plan', { sessionId: session.sessionId, maxCues: 4, maxChars: 6000 })
    const context = await server.call('calib_chunk_context', { sessionId: session.sessionId, chunkId: plan.chunks[0].chunkId })
    await assert.rejects(
      () =>
        server.call('calib_commit_chunk', {
          sessionId: session.sessionId,
          chunkId: plan.chunks[0].chunkId,
          validationToken: context.validationToken,
          changes: [],
          idempotencyKey: 'w7-readonly'
        }),
      /只读|SUMMARY/
    )
    const meta = await server.call('calib_meta', {
      sessionId: session.sessionId,
      action: 'finalize',
      raw: JSON.stringify({ title: '战双名场面', tags: ['编造词xyz', '终极技能'], synopsis: '摘要' })
    })
    assert.ok(Array.isArray(meta.meta.tags))
    assert.ok(meta.meta.tags.length <= 10)
    assert.ok(!meta.meta.tags.includes('编造词xyz'), '编造 tag 必须被引擎过滤')
    // 防幻觉口径以引擎为准：编造词剔除、配额封顶、别名佐证（自身或别名有据）由 _build_tags 负责。
    assert.equal(meta.meta.parsed, true)
    assert.ok(meta.meta.tags.length > 0)
  } finally {
    await server.close()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})