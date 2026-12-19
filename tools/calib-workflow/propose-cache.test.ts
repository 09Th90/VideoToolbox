// @version 4.26.1

/**
 * test:calib:workflow —— ProposeCache（块级提议缓存）：
 * 1. get 命中刷新顺序 → 真正 LRU（而非 FIFO）；
 * 2. flushDelayMs 去抖批量落盘，flush() / close() 立即落盘，数据不丢；
 * 3. 脏条目攒够阈值立即落盘；TTL 过期惰性清理；损坏缓存文件静默回退。
 *
 * 运行：node --import tsx --test tools/calib-workflow/propose-cache.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ProposeCache } from '../../packages/calib-workflow/src/index'

const createdDirs: string[] = []

function tempFile(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vt_propose_cache_${tag}_`))
  createdDirs.push(dir)
  return path.join(dir, 'propose-cache.json')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function changes(text: string) {
  return [{ cueIndex: 1, text }]
}

test.after(() => {
  for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true })
})

test('LRU：get 命中刷新顺序，淘汰最久未使用的条目（不是最早写入的）', () => {
  const file = tempFile('lru')
  const cache = new ProposeCache(file, { maxEntries: 2, flushDelayMs: 0 })
  cache.set('a', changes('A'))
  cache.set('b', changes('B'))
  assert.deepEqual(cache.get('a'), changes('A')) // 命中 a → a 变为最新
  cache.set('c', changes('C')) // 应淘汰 b 而不是 a
  assert.equal(cache.get('b'), undefined)
  assert.deepEqual(cache.get('a'), changes('A'))
  assert.deepEqual(cache.get('c'), changes('C'))
  cache.close()
})

test('去抖落盘：flushDelayMs 内多次 set 不立即写盘，到期后一次写入全部条目', async () => {
  const file = tempFile('debounce')
  const cache = new ProposeCache(file, { maxEntries: 10, flushDelayMs: 40 })
  cache.set('a', changes('A'))
  cache.set('b', changes('B'))
  assert.equal(fs.existsSync(file), false) // 还在去抖窗口内
  await sleep(15)
  assert.equal(fs.existsSync(file), false)
  await sleep(120)
  assert.equal(fs.existsSync(file), true)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Record<string, unknown> }
  assert.deepEqual(Object.keys(saved.entries).sort(), ['a', 'b'])
  cache.close()
})

test('flush()/close()：不等计时器立即落盘；无脏数据时为空操作；新实例可读回', () => {
  const file = tempFile('close')
  const cache = new ProposeCache(file, { flushDelayMs: 60_000 })
  cache.set('a', changes('A'))
  assert.equal(fs.existsSync(file), false)
  cache.flush()
  assert.equal(fs.existsSync(file), true)
  const first = fs.readFileSync(file, 'utf8')
  cache.flush()
  assert.equal(fs.readFileSync(file, 'utf8'), first)
  cache.set('b', changes('B'))
  cache.close()
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Record<string, unknown> }
  assert.deepEqual(Object.keys(saved.entries).sort(), ['a', 'b'])

  const reopened = new ProposeCache(file, { flushDelayMs: 0 })
  assert.equal(reopened.size(), 2)
  assert.deepEqual(reopened.get('b'), changes('B'))
  reopened.close()
})

test('脏条目攒够 20 条立即落盘（不等去抖计时器）', () => {
  const file = tempFile('burst')
  const cache = new ProposeCache(file, { maxEntries: 100, flushDelayMs: 60_000 })
  for (let i = 0; i < 19; i += 1) cache.set(`k${i}`, changes(`V${i}`))
  assert.equal(fs.existsSync(file), false)
  cache.set('k19', changes('V19'))
  assert.equal(fs.existsSync(file), true)
  cache.close()
})

test('TTL 过期与损坏文件：过期命中即失效并最终从快照移除；坏 JSON 静默回退', () => {
  const file = tempFile('ttl')
  let now = 1_000_000
  const cache = new ProposeCache(file, { ttlMs: 1000, flushDelayMs: 0, now: () => now })
  cache.set('a', changes('A'))
  assert.deepEqual(cache.get('a'), changes('A'))
  now += 2000
  assert.equal(cache.get('a'), undefined)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Record<string, unknown> }
  assert.deepEqual(saved.entries, {})

  const bad = tempFile('corrupt')
  fs.mkdirSync(path.dirname(bad), { recursive: true })
  fs.writeFileSync(bad, '{not-json', 'utf8')
  const cache2 = new ProposeCache(bad, { flushDelayMs: 0 })
  assert.equal(cache2.get('x'), undefined)
  cache2.set('x', changes('X'))
  const saved2 = JSON.parse(fs.readFileSync(bad, 'utf8')) as { entries: Record<string, unknown> }
  assert.deepEqual(Object.keys(saved2.entries), ['x'])
  cache2.close()
})

test('delete 命中即标脏并落盘；删不存在的 key 为空操作', () => {
  const file = tempFile('delete')
  const cache = new ProposeCache(file, { flushDelayMs: 0 })
  cache.set('a', changes('A'))
  assert.equal(cache.delete('a'), true)
  assert.equal(cache.delete('a'), false)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Record<string, unknown> }
  assert.deepEqual(saved.entries, {})
  cache.close()
})