// @version 4.22.5

/**
 * 资源管理器定位兜底：产物刚写完时先等 Shell 刷新，再定位/打开。
 * 纯函数 + 注入假壳层，不启动 Electron。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  FRESH_FILE_WINDOW_MS,
  SHELL_SETTLE_MS,
  isFreshFile,
  revealPath,
  settleFreshFile
} from '../../apps/desktop/src/main/ipc/features/reveal'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function harness(options: { now?: () => number; openError?: string } = {}) {
  const calls = { revealed: [] as string[], opened: [] as string[], delays: [] as number[] }
  const deps = {
    showItemInFolder: (target: string) => calls.revealed.push(target),
    openPath: async (target: string) => {
      calls.opened.push(target)
      return options.openError ?? ''
    },
    delay: async (ms: number) => {
      calls.delays.push(ms)
    },
    now: options.now ?? (() => Date.now())
  }
  return { calls, deps }
}

test('刚写入的文件：先等一拍再定位', async () => {
  const dir = tempDir('vt-reveal-fresh-')
  try {
    const file = path.join(dir, 'ep01.zh.srt')
    fs.writeFileSync(file, 'x', 'utf8')
    const { calls, deps } = harness()
    const result = await revealPath(file, deps)
    assert.equal(result, 'ok')
    assert.deepEqual(calls.delays, [SHELL_SETTLE_MS])
    assert.deepEqual(calls.revealed, [file])
    assert.deepEqual(calls.opened, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('老文件：不等待，直接定位', async () => {
  const dir = tempDir('vt-reveal-old-')
  try {
    const file = path.join(dir, 'ep01.zh.srt')
    fs.writeFileSync(file, 'x', 'utf8')
    const old = new Date(Date.now() - FRESH_FILE_WINDOW_MS - 10_000)
    fs.utimesSync(file, old, old)
    const { calls, deps } = harness()
    const result = await revealPath(file, deps)
    assert.equal(result, 'ok')
    assert.deepEqual(calls.delays, [])
    assert.deepEqual(calls.revealed, [file])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('等待期间文件被移走：退化为打开所在目录', async () => {
  const dir = tempDir('vt-reveal-moved-')
  try {
    const file = path.join(dir, 'ep01.zh.srt')
    fs.writeFileSync(file, 'x', 'utf8')
    const { calls, deps } = harness()
    const delay = deps.delay
    deps.delay = async (ms: number) => {
      await delay(ms)
      fs.rmSync(file, { force: true })
    }
    const result = await revealPath(file, deps)
    assert.equal(result, 'ok')
    assert.deepEqual(calls.revealed, [])
    assert.deepEqual(calls.opened, [dir])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('文件与目录都不存在：返回 missing', async () => {
  const dir = tempDir('vt-reveal-missing-')
  try {
    const missing = path.join(dir, 'gone', 'ep01.zh.srt')
    const { calls, deps } = harness()
    const result = await revealPath(missing, deps)
    assert.equal(result, 'missing')
    assert.deepEqual(calls.revealed, [])
    assert.deepEqual(calls.opened, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('目录打开失败：按 missing 上报，不假装成功', async () => {
  const dir = tempDir('vt-reveal-openfail-')
  try {
    const target = path.join(dir, 'gone.srt')
    const { deps } = harness({ openError: '拒绝访问' })
    assert.equal(await revealPath(target, deps), 'missing')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('isFreshFile / settleFreshFile：只看时间窗内的新文件', async () => {
  const dir = tempDir('vt-reveal-window-')
  try {
    const file = path.join(dir, 'a.srt')
    fs.writeFileSync(file, 'x', 'utf8')
    const now = Date.now()
    assert.equal(isFreshFile(file, now), true)
    assert.equal(isFreshFile(file, now + FRESH_FILE_WINDOW_MS + 1_000), false)
    assert.equal(isFreshFile(path.join(dir, 'none.srt'), now), false)

    const { calls, deps } = harness({ now: () => now })
    await settleFreshFile(file, deps)
    assert.deepEqual(calls.delays, [SHELL_SETTLE_MS])

    const old = new Date(now - FRESH_FILE_WINDOW_MS - 1)
    fs.utimesSync(file, old, old)
    await settleFreshFile(file, deps)
    assert.deepEqual(calls.delays, [SHELL_SETTLE_MS])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
