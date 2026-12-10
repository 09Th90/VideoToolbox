#!/usr/bin/env node
// @version 4.22.5

/**
 * 串行化「构建 + 截图」：多路 Worker 共用一个仓库时，vite 会写同一个 out/，
 * 并发 build 会互相破坏产物；Electron 截图也会抢同一份缓存的 userData。
 *
 * 用法：
 *   node tools/visual/locked.mjs npm run build
 *   node tools/visual/locked.mjs npx electron tools/visual/capture_ts.js --only=home,library
 *
 * 规则：
 * - 锁文件 .cache/round14/build.lock 用 O_EXCL 创建，抢不到就等（默认最长 15 分钟）；
 * - 锁超过 10 分钟未更新视为僵尸锁，可被抢占（进程崩了不会永久堵死）；
 * - 子进程退出（含失败）一定释放锁；SIGINT/SIGTERM 也释放。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const ROOT = process.cwd()
const LOCK_DIR = path.join(ROOT, '.cache', 'round14')
const LOCK = path.join(LOCK_DIR, 'build.lock')
const STALE_MS = 10 * 60 * 1000
const MAX_WAIT_MS = 15 * 60 * 1000

const argv = process.argv.slice(2)
if (argv.length === 0) {
  console.error('usage: node tools/visual/locked.mjs <command> [args...]')
  process.exit(2)
}

fs.mkdirSync(LOCK_DIR, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function acquire() {
  const started = Date.now()
  for (;;) {
    try {
      const fd = fs.openSync(LOCK, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      fs.closeSync(fd)
      return started
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        const stat = fs.statSync(LOCK)
        if (Date.now() - stat.mtimeMs > STALE_MS) {
          fs.rmSync(LOCK, { force: true })
          continue
        }
      } catch {
        continue
      }
      if (Date.now() - started > MAX_WAIT_MS) {
        console.error('[locked] 等锁超时（15 分钟）')
        process.exit(3)
      }
      await sleep(1500)
    }
  }
}

function release() {
  try {
    fs.rmSync(LOCK, { force: true })
  } catch {
    /* 忽略 */
  }
}

const waitStarted = await acquire()
const waitedSec = Math.round((Date.now() - waitStarted) / 1000)
if (waitedSec > 2) console.error(`[locked] 排队 ${waitedSec}s 后拿到锁`)

const child = spawn(argv[0], argv.slice(1), {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: process.env
})

let released = false
const done = (code) => {
  if (!released) {
    released = true
    release()
  }
  process.exit(code ?? 0)
}

child.on('exit', (code) => done(code))
child.on('error', (error) => {
  console.error(`[locked] 启动失败：${error.message}`)
  done(1)
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try {
      child.kill()
    } catch {
      /* 忽略 */
    }
    done(1)
  })
}
