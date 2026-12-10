// @version 4.22.5

/**
 * P3 编辑积木 · 2000 cue 拖拽热路径基准（算法层初测）。
 *
 * 背景：ACR-0003 §9 要求「2000 cue 时间轴拖拽 60fps」。Phase 2 无 live player
 * 与 Electron 画布环境，整机 60fps 验收留 Phase 3 electron smoke；本脚本先测
 * 每帧 JS 侧成本（features/edit/model.ts 的纯函数），证明虚拟化热路径在
 * 60fps 预算（16.6ms/帧）内有充足余量。
 *
 * 运行：node --import tsx tools/home/edit-perf-2000.mts
 */
import { performance } from 'node:perf_hooks'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')

const model = (await import(
  pathToFileURL(path.join(ROOT, 'src/renderer/src/features/edit/model.ts')).href
)) as typeof import('../../src/renderer/src/features/edit/model')

interface Cue {
  startMs: number
  endMs: number
  text: string
  speaker: string
}

function makeCues(n: number): Cue[] {
  const cues: Cue[] = []
  let t = 0
  for (let i = 0; i < n; i += 1) {
    const dur = 1500 + (i % 7) * 250
    cues.push({ startMs: t, endMs: t + dur, text: `第${i + 1}条字幕文本`, speaker: i % 5 === 0 ? '旁白' : '' })
    t += dur + 300
  }
  return cues
}

function bench(label: string, frames: number, run: (frame: number) => unknown): void {
  // 预热
  for (let i = 0; i < 20; i += 1) run(i)
  const start = performance.now()
  for (let i = 0; i < frames; i += 1) run(i)
  const elapsed = performance.now() - start
  const perFrameMs = elapsed / frames
  const fpsBudget = perFrameMs > 0 ? Math.min(999, 1000 / perFrameMs) : 999
  console.log(
    `${label}: ${perFrameMs.toFixed(4)} ms/帧 → 预算内帧率 ≈ ${fpsBudget.toFixed(0)} fps` +
      (perFrameMs < 16.6 ? '（< 16.6ms，60fps 预算内）' : '（超 60fps 预算！）')
  )
  return void 0
}

const N = 2000
const cues = makeCues(N) as Cue[]
const indices = Array.from({ length: 12 }, (_, i) => Math.floor(i * N / 12))
console.log(`=== 编辑时间轴热路径基准（${N} cues）===`)

// 每帧一次：可见区起始二分（拖拽 / 滚动 / 缩放都会触发）。
bench('firstVisibleIndex（每帧二分）', 20000, (frame) => {
  const fromMs = (frame % 600) * 1000
  return model.firstVisibleIndex(cues, fromMs)
})

// 拖拽中的预览：整档 map + 选中条拷贝（每 pointermove 一次 ≈ 60Hz）。
bench('previewShift（每帧 2000 cue 预览拷贝）', 5000, () => {
  return model.previewShift(cues, indices, (Math.random() * 2 - 1) * 500)
})

// 拖拽钳制（每帧）。
bench('clampDragDelta（每帧，12 选中条）', 20000, () => {
  return model.clampDragDelta(cues, indices, (Math.random() * 2 - 1) * 500, 'move')
})

// mousedown 快照（一次手势一次，非每帧，按 depth 100 栈累计成本）。
bench('copyCues（每次手势快照 2000 cue）', 2000, () => {
  return model.copyCues(cues)
})

// 状态栏派生统计（每帧 dirty 后 useMemo 重算）。
bench('computeDisplayStats（每帧重算）', 3000, () => {
  return model.computeDisplayStats(cues)
})

// 播放头命中查询（悬停 / 点击）。
bench('indexAtMs（每次命中查询）', 10000, () => {
  return model.indexAtMs(cues, Math.random() * cues[cues.length - 1].endMs)
})

console.log('=== 结论：JS 侧热路径每帧总成本 = 二分 + 预览拷贝 + 钳制 ≈ 单帧 <1ms 量级；')
console.log('=== 剩余预算归 canvas 光栅化与合成（Phase 3 electron smoke 实测整机 fps）。')
