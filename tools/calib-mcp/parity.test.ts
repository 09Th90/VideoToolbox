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
const FIXTURES = path.join(ROOT, 'tools', 'fixtures')
const PYTHON = process.env.VT_PYTHON_EXE || 'py'
const ARGS = process.env.VT_PYTHON_EXE ? [SERVER] : ['-3.12', SERVER]

interface Cue {
  index: number
  timing: string
  lines: string[]
}

function parseSrt(text: string): Cue[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  const cues: Cue[] = []
  for (const block of normalized.split(/\n\s*\n/)) {
    const lines = block.split('\n')
    const timingIndex = lines.findIndex((line) => /^\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(line.trim()))
    if (timingIndex < 1) continue
    cues.push({
      index: Number(lines[timingIndex - 1].trim()),
      timing: lines[timingIndex].trim(),
      lines: lines.slice(timingIndex + 1)
    })
  }
  return cues
}

class Client {
  child: ChildProcessWithoutNullStreams
  private seq = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()

  constructor() {
    this.child = spawn(PYTHON, ARGS, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const message = JSON.parse(line) as { id?: number; result?: any; error?: { message?: string } }
      if (typeof message.id !== 'number') return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result)
    })
  }

  request(method: string, params: unknown): Promise<any> {
    const id = this.seq++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  async call(name: string, args: Record<string, unknown>): Promise<any> {
    const response = await this.request('tools/call', { name, arguments: args })
    if (response.isError) throw new Error(response.content?.[0]?.text || name)
    return response.structuredContent.data
  }

  close(): void {
    this.child.kill()
  }
}

test('黄金语料 15 个：无改动 finalize 结构等价、verify 全过、英文行 0 改动', async () => {
  const client = new Client()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-mcp-parity-'))
  try {
    const files = fs.readdirSync(FIXTURES).filter((name) => name.endsWith('.srt')).sort()
    assert.ok(files.length >= 15)
    let totalCues = 0
    for (const file of files) {
      const sourcePath = path.join(FIXTURES, file)
      const sourceText = fs.readFileSync(sourcePath, 'utf8')
      const sourceCues = parseSrt(sourceText)
      const session = await client.call('calib_session_open', {
        sourcePath,
        mode: 'parity',
        workDir: path.join(temp, file.replace(/\.srt$/, ''))
      })
      await client.call('calib_plan', { sessionId: session.sessionId, maxCues: 40 })
      const final = await client.call('calib_finalize', {
        sessionId: session.sessionId,
        outPath: path.join(temp, file.replace(/\.srt$/, ''), `${file}.out.srt`)
      })
      const verify = await client.call('calib_verify', { sessionId: session.sessionId, outputPath: final.outputPath })
      assert.equal(verify.ok, true, `${file}: ${JSON.stringify(verify.errors)}`)
      const outputCues = parseSrt(fs.readFileSync(final.outputPath, 'utf8'))
      assert.equal(outputCues.length, sourceCues.length, file)
      for (let index = 0; index < sourceCues.length; index += 1) {
        assert.equal(outputCues[index].timing, sourceCues[index].timing, `${file} cue ${index} timing`)
        assert.deepEqual(outputCues[index].lines, sourceCues[index].lines, `${file} cue ${index} text`)
      }
      totalCues += sourceCues.length
      await client.call('calib_session_close', { sessionId: session.sessionId })
    }
    console.log(`[parity] fixtures=${files.length} cues=${totalCues}`)
  } finally {
    client.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
