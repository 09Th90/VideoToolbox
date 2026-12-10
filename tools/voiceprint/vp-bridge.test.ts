// @version 4.22.5

/**
 * 同步桥 · 声纹模板通道（真实 Python + 临时数据根）。
 *
 * 覆盖：
 * - status  模板计数与"本机自录"分类来自真实模板目录；
 * - vp-pull 远端收件箱缺失 → ok=false / code=remote-unavailable（不伪成功）；
 * - vp-push 空待传队列也如实返回 ok（幂等、无副作用）。
 *
 * 隔离：VT_DATA_ROOT 指向临时根 → 模板 <根>/data/voiceprint、
 * 状态 <根>/data/vp_sync、远端 <根>/data/calib_sync_remote 全部落在临时目录。
 *
 * 运行：node --import tsx --test tools/voiceprint/vp-bridge.test.ts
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
  const candidates = [explicit, path.resolve(ROOT, 'engine')].filter(Boolean)
  for (const candidate of candidates) {
    if (
      fs.existsSync(path.join(candidate, 'src', 'calib_core', '__init__.py')) &&
      fs.existsSync(path.join(candidate, 'src', 'features', 'voiceprint', 'voiceprint_sync.py'))
    ) {
      return candidate
    }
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

function runBridge(dataRoot: string, command: string): BridgeEnvelope {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VT_DATA_ROOT: dataRoot,
    VT_CALIB_ENGINE_ROOT: ENGINE_ROOT ?? '',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1'
  }
  for (const key of ['VT_SYNC_ROOT', 'VT_SYNC_DIR', 'VT_VP_SYNC_ROOT', 'VT_SYNC_MODE', 'VT_NO_SYNC', 'VT_NO_CALIB_SYNC', 'VT_NO_VP_SYNC', 'VT_KB_READONLY']) {
    delete env[key]
  }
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

test('同步桥 · 声纹通道 status / 下载失败路径 / 空队列上传', { skip: ENGINE_ROOT ? false : '未找到 Python 引擎根' }, () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-sync-vp-'))
  try {
    const templateDir = path.join(dataRoot, 'data', 'voiceprint')
    fs.mkdirSync(templateDir, { recursive: true })
    fs.writeFileSync(path.join(templateDir, '主播甲.json'), JSON.stringify({ name: '主播甲' }), 'utf8')

    // 1) status：模板计数与分类来自真实目录
    const status = runBridge(dataRoot, 'status')
    assert.equal(status.ok, true, JSON.stringify(status))
    const vp = status.data?.voiceprint ?? {}
    assert.equal(vp.available, true)
    assert.equal(vp.templates, 1)
    assert.equal(vp.local_only, 1)
    assert.equal(vp.synced, 0)
    assert.equal(vp.remote_files, 0)
    assert.equal(vp.pending, 0)

    // 2) 下载：远端 vp_inbox 不存在时必须如实失败
    const pulled = runBridge(dataRoot, 'vp-pull')
    assert.equal(pulled.ok, false, '远端缺失不能伪装成功')
    assert.equal(pulled.code, 'remote-unavailable')
    assert.match(String(pulled.error), /vp_inbox/)

    // 3) 上传：空待传队列不报错（幂等）
    const pushed = runBridge(dataRoot, 'vp-push')
    assert.equal(pushed.ok, true, JSON.stringify(pushed))
    assert.equal(pushed.data?.voiceprint?.pending, 0)
    assert.equal(pushed.data?.voiceprint?.templates, 1)
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true })
  }
})
