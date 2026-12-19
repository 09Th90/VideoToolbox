// @version 4.26.0

/**
 * test:live:overlay-store —— 悬浮窗状态存储单测（Round9 C-4）。
 *
 * 不创建真实 BrowserWindow（headless Node 直引 LiveOverlayManager；electron 命名
 * 导入在未启动 Electron 时解析为 undefined，窗口相关路径本测试不触发）。
 *
 * 覆盖：
 * 1. ±2 步进；main 钳 14–72；sub = max(12, main−7)（双语两行，无 history 行）；
 * 2. 穿透状态持久化 / 恢复；bounds 持久化 / 恢复；
 * 3. 损坏状态文件回退默认值；
 * 4. VT_OVERLAY_STATE_FILE 环境变量覆盖生效；deps.stateFilePath 注入生效；
 * 5. 纯几何：宽度 clamp / 三锚点、移动可见性、内容高度锚定，与 overlay.css 盒模型对齐；
 * 6. 原子写：flush 后无 .tmp 残留，文件可 JSON.parse；并发多写不产生半文件。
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
  OVERLAY_MIN_WIDTH,
  OVERLAY_STATE_FILE_ENV,
  clampMainFont,
  clampOverlayWidth,
  computeMinHeight,
  deriveSubFont,
  fittedBounds,
  movedBounds,
  resizedBounds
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

test('1. 纯派生函数：sub = max(12, main−7)；main 钳 14–72', () => {
  assert.equal(deriveSubFont(32), 25)
  assert.equal(deriveSubFont(14), 12) // 下限 12
  assert.equal(deriveSubFont(20), 13)
  assert.equal(deriveSubFont(72), 65)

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

test('7. 纯几何：宽度 clamp / 三锚点、移动可见性、内容高度锚定（与 CSS 盒模型对齐）', () => {
  const wa = { x: 0, y: 0, w: 1600, h: 900 }
  const base = { x: 300, y: 600, w: 1000, h: 160 }

  // 宽度：默认下限 320，上限工作区宽。
  assert.equal(clampOverlayWidth(100, 1600), OVERLAY_MIN_WIDTH)
  assert.equal(clampOverlayWidth(9999, 1600), 1600)
  assert.equal(clampOverlayWidth(1000.4, 1600), 1000)
  assert.equal(clampOverlayWidth(100, 240), 240, '屏宽小于下限时以屏宽为上限')

  // 三锚点：left = 左边缘固定；right = 右边缘固定；center = 两边分摊。
  assert.deepEqual(resizedBounds(base, 100, 'left', wa), { x: 300, y: 600, w: 1100, h: 160 })
  assert.deepEqual(resizedBounds(base, 100, 'right', wa), { x: 200, y: 600, w: 1100, h: 160 })
  assert.deepEqual(resizedBounds(base, 100, 'center', wa), { x: 250, y: 600, w: 1100, h: 160 })
  // 缩到下限：右边缘回缩（左锚）。
  assert.deepEqual(resizedBounds(base, -900, 'left', wa), { x: 300, y: 600, w: OVERLAY_MIN_WIDTH, h: 160 })
  // 不动：delta 0 原样返回。
  assert.deepEqual(resizedBounds(base, 0, 'left', wa), base)

  // 移动：至少保留 120×48 在屏内，纵向不越过顶边。
  assert.deepEqual(movedBounds({ x: 100, y: 100, w: 600, h: 200 }, 10, 20, wa), {
    x: 110,
    y: 120,
    w: 600,
    h: 200
  })
  assert.equal(movedBounds({ x: 100, y: 100, w: 600, h: 200 }, 5000, 0, wa).x, 1600 - 120)
  assert.equal(movedBounds({ x: 100, y: 100, w: 600, h: 200 }, 0, -5000, wa).y, 0)

  // 内容高度：下半屏保底边（向上长高），上半屏保顶边；小于最小高度抬到 minHeight。
  assert.deepEqual(fittedBounds(base, 220, 159, 820, wa), { x: 300, y: 540, w: 1000, h: 220 })
  assert.deepEqual(fittedBounds({ x: 300, y: 40, w: 1000, h: 160 }, 220, 159, 820, wa), {
    x: 300,
    y: 40,
    w: 1000,
    h: 220
  })
  assert.equal(fittedBounds({ ...base, h: 200 }, 80, 159, 820, wa).h, 159)
  // 变化 ≤1px 视为不变，避免 IPC 抖动（159 与 160 之间不重设窗口）。
  assert.equal(fittedBounds(base, 100, 159, 820, wa).h, 160)
  assert.equal(fittedBounds(base, 161, 159, 820, wa).h, 160)

  // minHeight 与 overlay.css 对齐（双语两行）：line-height 1.3 + gap 4 + padding 52。
  // 32/25 → round((32+25)×1.3)=74 → 74+56=130。
  assert.equal(computeMinHeight(32), 130)
  assert.equal(computeMinHeight(14), 90)
})

test('8. 原子写：落盘后无 .tmp 残留，文件可解析；并发多写不产生半文件', async () => {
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
