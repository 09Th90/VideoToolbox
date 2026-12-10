// @version 4.22.5

/**
 * 同步桥 · 校准知识通道（真实 Python + 临时数据根，不触碰真实学习库与远端）。
 *
 * 覆盖：
 * - status       远端存在 → remoteOk / inboxFiles / baselineSeq 计数正确；
 * - calib-pull   合并落地：applied.json 条目数、学习库新增候选；重复拉取幂等；
 * - calib-push   学习库 confirmed 候选导出到本机收件箱；
 * - 错误路径     远端缺失 → ok=false / code=remote-unavailable（不伪成功）。
 *
 * 数据隔离：全部写入 os.tmpdir() 下的临时根（VT_DATA_ROOT），
 * 远端与状态目录都随数据根走（<根>/data/calib_sync_remote 与 <根>/data/calib_sync）。
 *
 * 运行：node --import tsx --test tools/calib-sync/sync-bridge.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const BRIDGE = path.join(ROOT, 'python', 'sync_bridge.py')

function findEngineRoot(): string | null {
  const explicit = (process.env.VT_PYTHON_ROOT ?? '').trim()
  const candidates = [explicit, path.resolve(ROOT, '..', '视频工具箱')].filter(Boolean)
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'src', 'calib_core', '__init__.py'))) return candidate
  }
  return null
}

const ENGINE_ROOT = findEngineRoot()
const PYTHON =
  (ENGINE_ROOT && fs.existsSync(path.join(ENGINE_ROOT, 'tools', 'python', 'python.exe'))
    ? path.join(ENGINE_ROOT, 'tools', 'python', 'python.exe')
    : process.env.VT_PYTHON_EXE || 'py')
const PYTHON_ARGS = PYTHON === 'py' ? ['-3.12', BRIDGE] : [BRIDGE]

interface BridgeEnvelope {
  ok: boolean
  command: string
  code?: string
  error?: string
  data?: Record<string, any>
}

function runBridge(dataRoot: string, command: string, extraEnv: Record<string, string> = {}): BridgeEnvelope {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VT_DATA_ROOT: dataRoot,
    VT_CALIB_ENGINE_ROOT: ENGINE_ROOT ?? '',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    ...extraEnv
  }
  // 清掉可能从外部继承的通道开关与旧路径，保证隔离。
  for (const key of ['VT_SYNC_ROOT', 'VT_SYNC_DIR', 'VT_VP_SYNC_ROOT', 'VT_SYNC_MODE', 'VT_NO_SYNC', 'VT_KB_READONLY']) {
    delete env[key]
  }
  if (!extraEnv.VT_NO_VP_SYNC) env.VT_NO_VP_SYNC = '1'
  const result = spawnSync(PYTHON, [...PYTHON_ARGS, command], {
    encoding: 'utf8',
    env,
    timeout: 60_000,
    windowsHide: true
  })
  const stdout = (result.stdout ?? '').trim()
  try {
    return JSON.parse(stdout) as BridgeEnvelope
  } catch {
    throw new Error(`同步桥输出无法解析（${command}）：${stdout.slice(0, 400)} | ${(result.stderr ?? '').slice(-400)}`)
  }
}

function entry(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'e-1',
    author: 'tester',
    ts: '2026-12-03T00:00:01+0000',
    op: 'upsert',
    table: 'LEARNED_CANDIDATE',
    mode: 'bi',
    key: '喵语错形甲',
    value: '喵语正形甲',
    supersedes: null,
    evidence: { count: 6, cues: ['cue-1'], author: 'tester' },
    ...overrides
  }
}

function seedRemote(dataRoot: string, entries: Record<string, unknown>[]): string {
  const remote = path.join(dataRoot, 'data', 'calib_sync_remote')
  const inbox = path.join(remote, 'inbox', 'peer-001')
  fs.mkdirSync(inbox, { recursive: true })
  fs.writeFileSync(
    path.join(remote, 'baseline.json'),
    `${JSON.stringify({ seq: 1, meta: { seq: 1 }, entries: {} })}\n`,
    'utf8'
  )
  fs.writeFileSync(path.join(inbox, '0001.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  return remote
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

test('同步桥 · 校准通道 status / pull / push 往返（真实引擎）', { skip: ENGINE_ROOT ? false : '未找到 Python 引擎根' }, () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sync-calib-'))
  try {
    const remote = seedRemote(dataRoot, [
      entry({ id: 'e-1', key: '喵语错形甲', value: '喵语正形甲' }),
      entry({ id: 'e-2', key: '喵语错形乙', value: '喵语正形乙', ts: '2026-12-03T00:00:02+0000' })
    ])

    // 1) status：远端与收件箱都该被看见
    const status = runBridge(dataRoot, 'status')
    assert.equal(status.ok, true, JSON.stringify(status))
    const calib = status.data?.calib ?? {}
    assert.equal(calib.available, true)
    assert.equal(calib.remoteOk, true)
    assert.equal(calib.inboxFiles, 1)
    assert.equal(calib.baselineSeq, 1)
    assert.equal(calib.appliedEntries, 0)
    assert.equal(calib.syncRoot, remote)

    // 2) pull：两条增量落地
    const pulled = runBridge(dataRoot, 'calib-pull')
    assert.equal(pulled.ok, true, JSON.stringify(pulled))
    assert.equal(pulled.data?.calib?.appliedEntries, 2)

    const kbPath = path.join(dataRoot, 'subtitle_learned_kb.json')
    const kb = readJson<{ candidates: Record<string, { right?: string }> }>(kbPath)
    assert.ok(kb, '拉取后应写出学习库')
    assert.equal(kb?.candidates['bi|喵语错形甲']?.right, '喵语正形甲')
    assert.equal(kb?.candidates['bi|喵语错形乙']?.right, '喵语正形乙')

    // 3) 幂等：重复拉取不叠加
    const again = runBridge(dataRoot, 'calib-pull')
    assert.equal(again.ok, true)
    assert.equal(again.data?.calib?.appliedEntries, 2)
    const kbAgain = readJson<{ candidates: Record<string, unknown> }>(kbPath)
    assert.equal(Object.keys(kbAgain?.candidates ?? {}).length, 2)

    // 4) push：把本地 confirmed 候选导出到本机收件箱
    const kbRaw = readJson<Record<string, any>>(kbPath)!
    for (const candidate of Object.values(kbRaw.candidates ?? {})) {
      if (candidate && typeof candidate === 'object') candidate.status = 'confirmed'
    }
    fs.writeFileSync(kbPath, `${JSON.stringify(kbRaw, null, 2)}\n`, 'utf8')

    const pushed = runBridge(dataRoot, 'calib-push')
    assert.equal(pushed.ok, true, JSON.stringify(pushed))
    const clientId = String(pushed.data?.calib?.clientId ?? '')
    assert.ok(clientId, '客户端必须有 client_id')
    const ownDir = path.join(remote, 'inbox', clientId)
    assert.ok(fs.existsSync(ownDir), `推送后应出现本机收件箱：${ownDir}`)
    const ownFiles = fs.readdirSync(ownDir).filter((name) => name.endsWith('.jsonl'))
    assert.ok(ownFiles.length >= 1, '推送后应有增量文件')
    const lines = fs
      .readFileSync(path.join(ownDir, ownFiles[0]), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
    assert.ok(lines.length >= 2, `两条 confirmed 候选都应上传，实际 ${lines.length}`)
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true })
  }
})

test('同步桥 · 远端缺失时如实失败（不伪成功）', { skip: ENGINE_ROOT ? false : '未找到 Python 引擎根' }, () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sync-offline-'))
  try {
    const status = runBridge(dataRoot, 'status')
    assert.equal(status.ok, true)
    assert.equal(status.data?.calib?.remoteOk, false)

    const pulled = runBridge(dataRoot, 'calib-pull')
    assert.equal(pulled.ok, false)
    assert.equal(pulled.code, 'remote-unavailable')
    assert.match(String(pulled.error), /远端不可用/)
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true })
  }
})

test('同步桥 · VT_NO_CALIB_SYNC 门禁生效', { skip: ENGINE_ROOT ? false : '未找到 Python 引擎根' }, () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sync-gated-'))
  try {
    seedRemote(dataRoot, [entry({})])
    const status = runBridge(dataRoot, 'status', { VT_NO_CALIB_SYNC: '1' })
    assert.equal(status.data?.calib?.disabledByEnv, true)

    const pulled = runBridge(dataRoot, 'calib-pull', { VT_NO_CALIB_SYNC: '1' })
    assert.equal(pulled.ok, false)
    assert.equal(pulled.code, 'disabled')
    assert.equal(fs.existsSync(path.join(dataRoot, 'data', 'calib_sync', 'applied.json')), false)
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true })
  }
})
