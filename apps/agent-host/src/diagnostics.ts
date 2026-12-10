// @version 4.22.5

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RpcHandlerError, type RpcDispatcher } from './rpc/dispatcher'
import { McpStdioClient } from './mcp/stdio-client'

/**
 * P0 诊断能力：只在 VT_HOST_DIAGNOSTICS=1 时开放 sqlite / mcp 探针。
 * 它们不是产品功能，P2 接入 McpHub 后由正式实现替代；echo 无副作用，始终可用。
 */

function requireDiagnostics(): void {
  if ((process.env.VT_HOST_DIAGNOSTICS || '').trim() !== '1') {
    throw new RpcHandlerError('forbidden', '诊断探针未开启（VT_HOST_DIAGNOSTICS != 1）')
  }
}

async function sqliteProbe(params: unknown): Promise<unknown> {
  requireDiagnostics()
  const input = (params ?? {}) as { dir?: string }
  const dir = input.dir && input.dir.trim() ? path.resolve(input.dir) : fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sqlite-'))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'probe.db')

  let sqlite: typeof import('node:sqlite')
  try {
    sqlite = await import('node:sqlite')
  } catch (error) {
    return { available: false, error: (error as Error).message }
  }

  const result: Record<string, unknown> = { available: true, file }
  try {
    const db = new sqlite.DatabaseSync(file)
    try {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA foreign_keys = ON')
      db.exec('CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)')
      const insert = db.prepare('INSERT INTO t (v) VALUES (?)')
      for (const value of ['alpha', 'beta', 'gamma']) insert.run(value)
      const rows = db.prepare('SELECT id, v FROM t ORDER BY id').all() as Array<{ id: number; v: string }>
      result.rows = rows
      result.count = rows.length
      result.journalMode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string }).journal_mode
    } finally {
      db.close()
    }

    const reopened = new sqlite.DatabaseSync(file)
    try {
      result.reopenedCount = (reopened.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n
      result.integrity = (reopened.prepare('PRAGMA integrity_check').get() as { integrity_check?: string }).integrity_check
    } finally {
      reopened.close()
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.rmSync(`${file}${suffix}`, { force: true })
      } catch {
        /* 诊断清理失败不影响结论 */
      }
    }
    if (!input.dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* 同上 */
      }
    }
  }
  return result
}

async function mcpProbe(params: unknown): Promise<unknown> {
  requireDiagnostics()
  const input = (params ?? {}) as { serverPath?: string; pythonPath?: string; timeoutMs?: number }
  const serverPath = (input.serverPath || process.env.VT_CALIB_MCP_SERVER || '').trim()
  if (!serverPath) throw new RpcHandlerError('invalid_params', '缺少 serverPath')
  if (!fs.existsSync(serverPath)) throw new RpcHandlerError('not_found', `MCP Server 不存在：${serverPath}`)

  const pythonPath = (input.pythonPath || process.env.VT_PYTHON_EXE || 'python').trim()
  const client = new McpStdioClient({
    command: pythonPath,
    args: [serverPath],
    cwd: path.dirname(serverPath),
    timeoutMs: input.timeoutMs ?? 15000
  })

  const startedAt = Date.now()
  await client.start()
  try {
    const initialize = await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'vt-agent-host-p0-probe', version: '0.1.0' }
    })
    client.notify('notifications/initialized', {})
    const tools = (await client.request('tools/list', {})) as { tools?: Array<{ name: string }> }
    const firstTool = tools.tools?.[0]?.name
    const call = await client.request('tools/call', {
      name: firstTool ?? 'calib_ping',
      arguments: {}
    })
    return {
      serverPath,
      pythonPath,
      durationMs: Date.now() - startedAt,
      initialize,
      toolNames: (tools.tools ?? []).map((tool) => tool.name),
      call
    }
  } finally {
    await client.close()
  }
}

export function registerDiagnostics(dispatcher: RpcDispatcher): void {
  dispatcher.register('host.echo', (params) => {
    const text = typeof (params as { text?: unknown } | null)?.text === 'string' ? (params as { text: string }).text : ''
    return {
      bytes: Buffer.byteLength(text, 'utf8'),
      sha256: createHash('sha256').update(text).digest('hex')
    }
  })
  dispatcher.register('host.sqliteProbe', (params) => sqliteProbe(params))
  dispatcher.register('host.mcpProbe', (params) => mcpProbe(params))
}
