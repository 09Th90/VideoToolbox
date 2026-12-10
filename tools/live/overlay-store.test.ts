// @version 4.22.5

/**
 * test:live:overlay-store —— 悬浮窗状态存储单测（Round9 C-4）。
 *
 * 不创建真实 BrowserWindow（headless Node 直引 LiveOverlayManager；electron 命名
 * 导入在未启动 Electron 时解析为 undefined，窗口相关路径本测试不触发）。
 *
 * 覆盖：
 * 1. ±2 步进；main 钳 14–72；sub = max(12, main−7)；history = max(12, sub−6)；
 * 2. 穿透状态持久化 / 恢复；bounds 持久化 / 恢复；
 * 3. 原子写：flush 后无 .tmp 残留，文件可 JSON.parse；
 * 4. 损坏状态文件回退默认值；
 * 5. VT_OVERLAY_STATE_FILE 环境变量覆盖生效；deps.stateFilePath 注入生效；
 * 6. 并发多写者：防抖合并 + 原子 rename，不产生半文件。
 *
 * 运行：node --import tsx --test tools/live/overlay-store.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  LiveOverlayManager,
  OVERLAY_FONT_MAIN_DEFAULT,
  OVERLAY_FONT_MAIN_MIN,
  OVERLAY_FONT_MAIN_MAX,
  OVERLAY_FONT_SUB_MIN,
  OVERLAY_FONT_STEP,
  OVERLAY_STATE_FILE_ENV,
  clampMainFont,
  deriveSubFont,
  deriveHistoryFont
} from '../../apps/desktop/src/main/services/live-overlay'

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 持久化防抖 200ms；留出余量等待落盘。 */
const FLUSH_MS = 300

function tempStateFile(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vt-live-overlay-${tag}-`))
  return path.join(dir, 'live_overlay.json')
}

function readState(file: string): { fontMain: number; clickThrough: boolean; bounds: { x: number; y: number; w: number; h: number } | null } {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function makeManager(stateFile: string): LiveOverlayManager {
  return new LiveOverlayManager({ stateFilePath: stateFile })
}

test('1. 纯派生函数：sub = max(12, main−7)；history = max(12, sub−6)；main 钳 14–72', () => {
  assert.equal(deriveSubFont(32), 25)
  assert.equal(deriveSubFont(14), 12) // 下限 12
  assert.equal(deriveSubFont(20), 13)
  assert.equal(deriveSubFont(72), 65)
  assert.equal(deriveHistoryFont(25), 19)
  assert.equal(deriveHistoryFont(12), 12) // history 下限 12

  assert.equal(clampMainFont(32), 32)
  assert.equal(clampMainFont(10), OVERLAY_FONT_MAIN_MIN)
  assert.equal(clampMainFont(99), OVERLAY_FONT_MAIN_MAX)
  assert.equal(clampMainFont(15.9), 15) // floor
  assert.equal(clampMainFont(Number.NaN), OVERLAY_FONT_MAIN_DEFAULT)
})

test('2. ±2 步进：32 → 34 → 32；下探钳 14 / 上探钳 72，sub 同步派生', () => {
  const file = tempStateFile('step')
  const mgr = makeManager(file)
  let state = mgr.getState()
  assert.equal(state.fontMain, OVERLAY_FONT_MAIN_DEFAULT)
  assert.equal(state.fontSub, deriveSubFont(OVERLAY_FONT_MAIN_DEFAULT))

  mgr.setFontSize(OVERLAY_FONT_STEP)
  assert.equal(mgr.getState().fontMain, 34)
  assert.equal(mgr.getState().fontSub, 27)

  mgr.setFontSize(-OVERLAY_FONT_STEP)
  assert.equal(mgr.getState().fontMain, 32)

  // 连续下调越过下限 14。
  for (let i = 0; i < 30; i += 1) mgr.setFontSize(-OVERLAY_FONT_STEP)
  assert.equal(mgr.getState().fontMain, OVERLAY_FONT_MAIN_MIN)
  assert.equal(mgr.getState().fontSub, OVERLAY_FONT_SUB_MIN)

  // 连续上调越过上限 72。
  for (let i = 0; i < 30; i += 1) mgr.setFontSize(OVERLAY_FONT_STEP)
  assert.equal(mgr.getState().fontMain, OVERLAY_FONT_MAIN_MAX)
  assert.equal(mgr.getState().fontSub, deriveSubFont(OVERLAY_FONT_MAIN_MAX))

  mgr.dispose()
})

test('3. 穿透状态持久化：写入 → 落盘 → 新实例恢复', async () => {
  const file = tempStateFile('click')
  const mgr = makeManager(file)
  mgr.setClickThrough(true)
  await sleep(FLUSH_MS)

  const persisted = readState(file)
  assert.equal(persisted.clickThrough, true)
  assert.equal(persisted.fontMain, OVERLAY_FONT_MAIN_DEFAULT)

  const restored = makeManager(file)
  assert.equal(restored.getState().clickThrough, true)
  restored.dispose()
  mgr.dispose()
})

test('4. bounds 持久化 / 恢复：新实例读回 x/y/w/h；字号变化保留 x/y/w', async () => {
  const file = tempStateFile('bounds')
  fs.writeFileSync(file, JSON.stringify({
    fontMain: 40,
    clickThrough: false,
    bounds: { x: 10, y: 20, w: 300, h: 80 }
  }), 'utf8')

  const mgr = makeManager(file)
  const restored = mgr.getState()
  assert.deepEqual(restored.bounds, { x: 10, y: 20, w: 300, h: 80 })
  assert.equal(restored.fontMain, 40)

  mgr.setFontSize(OVERLAY_FONT_STEP)
  await sleep(FLUSH_MS)
  const persisted = readState(file)
  assert.equal(persisted.bounds.x, 10)
  assert.equal(persisted.bounds.y, 20)
  assert.equal(persisted.bounds.w, 300)
  assert.ok(persisted.bounds.h > 0)

  const again = makeManager(file)
  assert.deepEqual(again.getState().bounds, persisted.bounds)
  again.dispose()
  mgr.dispose()
})

test('5. 损坏状态文件回退默认值（不抛崩）', () => {
  const file = tempStateFile('corrupt')
  fs.writeFileSync(file, '{ this is not json ', 'utf8')
  const mgr = makeManager(file)
  const state = mgr.getState()
  assert.equal(state.fontMain, OVERLAY_FONT_MAIN_DEFAULT)
  assert.equal(state.fontSub, deriveSubFont(OVERLAY_FONT_MAIN_DEFAULT))
  assert.equal(state.clickThrough, false)
  assert.equal(state.bounds, null)
  mgr.dispose()
})

test('6. VT_OVERLAY_STATE_FILE 环境变量覆盖生效（无 deps 注入）', async () => {
  const file = tempStateFile('env')
  const prev = process.env[OVERLAY_STATE_FILE_ENV]
  process.env[OVERLAY_STATE_FILE_ENV] = file
  try {
    const mgr = new LiveOverlayManager()
    mgr.setClickThrough(true)
    await sleep(FLUSH_MS)
    assert.ok(fs.existsSync(file), '环境变量指向的状态文件应被创建')
    assert.equal(readState(file).clickThrough, true)
    mgr.dispose()
  } finally {
    if (prev === undefined) delete process.env[OVERLAY_STATE_FILE_ENV]
    else process.env[OVERLAY_STATE_FILE_ENV] = prev
  }
})

test('7. 原子写：落盘后无 .tmp 残留，文件可解析；并发多写不产生半文件', async () => {
  const file = tempStateFile('atomic')
  const mgr = makeManager(file)

  // 并发交错多写：防抖合并到一次落盘；原子 rename 保证不出现半文件。
  for (let i = 0; i < 20; i += 1) {
    mgr.setFontSize(i % 2 === 0 ? OVERLAY_FONT_STEP : -OVERLAY_FONT_STEP)
    mgr.setClickThrough(i % 3 === 0)
  }
  await sleep(FLUSH_MS)

  const tmpSibling = file + '.tmp'
  assert.equal(fs.existsSync(tmpSibling), false, '原子写后不应残留 .tmp 临时文件')
  const persisted = readState(file)
  assert.ok(persisted.fontMain >= OVERLAY_FONT_MAIN_MIN && persisted.fontMain <= OVERLAY_FONT_MAIN_MAX)
  assert.equal(typeof persisted.clickThrough, 'boolean')
  assert.ok(JSON.stringify(persisted).length > 0, '状态文件不应为空')

  // 第二个实例能完整读回（无半文件 / 无截断）。
  const again = makeManager(file)
  assert.equal(again.getState().fontMain, persisted.fontMain)
  again.dispose()
  mgr.dispose()
})
