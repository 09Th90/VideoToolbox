
/**
 * P6-3 编辑积木模型 / 播放器会话纯逻辑单测（fake transport，不 spawn 真 Python）。
 *
 * 覆盖：
 * 1. 当前 cue 同源计算 indexAtMs（边界闭区间、空档 -1、空表）；
 * 2. 播放器纯辅助：倍速钳制、首帧判定、seek 防回跳窗口、step 瞬变窗口、状态文案；
 * 3. 「不伪造 ready」不变量：清零帧（duration=0 / position=-1）不算首帧；
 * 4. 定时器收口：daemon terminate 后无新增残留 ref Timeout（getActiveResourcesInfo 观测）。
 *
 * 运行：node --import tsx --test tools/editor/overlay-model.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  alignmentAnchor,
  buildEditorBurnAssPath,
  contentToPlayRes,
  indexAtMs,
  playResToContent,
  posFromDrag,
  scaleFromHandle,
  videoContentRect,
  type EditorCue
} from '../../apps/desktop/src/renderer/src/features/edit/model'
import {
  clampPlayerSpeed,
  describePlayerStatus,
  firstFrameArrived,
  isLatePosition,
  isStepTransient,
  PLAYER_SPEEDS
} from '../../apps/desktop/src/renderer/src/features/edit/hooks/useEditorWorkspace'
import { PlayerDaemonService, type PlayerDaemonDeps, type PlayerTransport } from '../../apps/desktop/src/main/services/player-daemon'

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms))

function cue(startMs: number, endMs: number, text = 'x'): EditorCue {
  return { startMs, endMs, text, speaker: '' }
}

/* ------------------------------------------------------------------ *
 * 1. 当前 cue 同源计算（indexAtMs；overlay / 表格 / 时间轴 / PropsPanel 共用）
 * ------------------------------------------------------------------ */

test('indexAtMs：闭区间命中，边界毫秒归属正确，空档返回 -1', () => {
  const cues = [cue(1000, 2000), cue(3000, 4000)]
  assert.equal(indexAtMs(cues, 1000), 0)
  assert.equal(indexAtMs(cues, 2000), 0)
  assert.equal(indexAtMs(cues, 2500), -1)
  assert.equal(indexAtMs(cues, 3000), 1)
  assert.equal(indexAtMs(cues, 4000), 1)
  assert.equal(indexAtMs(cues, 4001), -1)
  assert.equal(indexAtMs([], 1200), -1)
})

/* ------------------------------------------------------------------ *
 * 2. 播放器纯辅助
 * ------------------------------------------------------------------ */

test('clampPlayerSpeed：只接受冻结集合 0.5/1/1.5/2，其余归一到 1', () => {
  for (const speed of PLAYER_SPEEDS) assert.equal(clampPlayerSpeed(speed), speed)
  assert.equal(clampPlayerSpeed(0.25), 1)
  assert.equal(clampPlayerSpeed(0.75), 1)
  assert.equal(clampPlayerSpeed(1.25), 1)
  assert.equal(clampPlayerSpeed(3), 1)
  assert.equal(clampPlayerSpeed(Number.NaN), 1)
})

test('firstFrameArrived：仅 loaded===true 且 positionMs>=0 算首帧；清零/过渡帧不算', () => {
  assert.equal(firstFrameArrived({ loaded: true, positionMs: 0 }), true)
  assert.equal(firstFrameArrived({ loaded: true, positionMs: 500 }), true)
  // 未明确归属当前媒体（loaded 非 true）或清零帧（duration=0 / position<0）不得据此置 ready。
  assert.equal(firstFrameArrived({ durationMs: 12000 }), false)
  assert.equal(firstFrameArrived({ positionMs: 0 }), false)
  assert.equal(firstFrameArrived({ loaded: true, positionMs: -1 }), false)
  assert.equal(firstFrameArrived({ durationMs: 0 }), false)
  assert.equal(firstFrameArrived({ loaded: false, positionMs: 100 }), false)
  assert.equal(firstFrameArrived({}), false)
})

test('isLatePosition：seek 250ms 内且未播放忽略迟到 position；播放中或出窗放行', () => {
  assert.equal(isLatePosition({ sinceSeekMs: 100, playing: false }), true)
  assert.equal(isLatePosition({ sinceSeekMs: 249, playing: false }), true)
  assert.equal(isLatePosition({ sinceSeekMs: 250, playing: false }), false)
  assert.equal(isLatePosition({ sinceSeekMs: 100, playing: true }), false)
  assert.equal(isLatePosition({ sinceSeekMs: -5, playing: false }), false)
})

test('isStepTransient：step 150ms 内的 pause 瞬变忽略，出窗放行', () => {
  assert.equal(isStepTransient(0), true)
  assert.equal(isStepTransient(149), true)
  assert.equal(isStepTransient(150), false)
  assert.equal(isStepTransient(200), false)
  assert.equal(isStepTransient(-1), false)
})

test('describePlayerStatus：五态均有可读文案', () => {
  assert.equal(describePlayerStatus('idle'), '未打开视频')
  assert.equal(describePlayerStatus('loading'), '加载中…')
  assert.equal(describePlayerStatus('ready'), '就绪')
  assert.equal(describePlayerStatus('failed'), '播放失败')
  assert.equal(describePlayerStatus('unavailable'), '播放器桥不可用')
})

/* ------------------------------------------------------------------ *
 * 2b. P6-4 覆盖层几何纯函数
 * ------------------------------------------------------------------ */

test('videoContentRect：16:9 宿主填满；宽屏视频上下留 letterbox；竖屏视频左右留边', () => {
  // 16:9 宿主 + 16:9 视频：填满。
  assert.deepEqual(videoContentRect({ w: 960, h: 540 }, 16 / 9), { x: 0, y: 0, w: 960, h: 540 })
  // 更宽的视频（2.39:1）塞进 16:9 宿主：宽度撑满，上下留黑。
  const wide = videoContentRect({ w: 960, h: 540 }, 2.39)
  assert.equal(wide.w, 960)
  assert.ok(wide.h < 540)
  assert.equal(wide.y, Math.round((540 - wide.h) / 2))
  // 竖屏视频（0.5）：高度撑满，左右留边。
  const tall = videoContentRect({ w: 960, h: 540 }, 0.5)
  assert.equal(tall.h, 540)
  assert.ok(tall.w < 960)
  assert.equal(tall.x, Math.round((960 - tall.w) / 2))
  // aspect 非法：填满宿主，不做 bleed 扩展。
  assert.deepEqual(videoContentRect({ w: 960, h: 540 }, null), { x: 0, y: 0, w: 960, h: 540 })
  assert.deepEqual(videoContentRect({ w: 960, h: 540 }, 0), { x: 0, y: 0, w: 960, h: 540 })
})

test('alignmentAnchor：ASS 小键盘 1-9 映射到左中右 / 上中下锚点', () => {
  assert.deepEqual(alignmentAnchor(7), { ax: 0, ay: 0 })
  assert.deepEqual(alignmentAnchor(8), { ax: 0.5, ay: 0 })
  assert.deepEqual(alignmentAnchor(9), { ax: 1, ay: 0 })
  assert.deepEqual(alignmentAnchor(4), { ax: 0, ay: 0.5 })
  assert.deepEqual(alignmentAnchor(5), { ax: 0.5, ay: 0.5 })
  assert.deepEqual(alignmentAnchor(6), { ax: 1, ay: 0.5 })
  assert.deepEqual(alignmentAnchor(1), { ax: 0, ay: 1 })
  assert.deepEqual(alignmentAnchor(2), { ax: 0.5, ay: 1 })
  assert.deepEqual(alignmentAnchor(3), { ax: 1, ay: 1 })
})

test('posFromDrag：自由位置叠加位移；无自由位置时按九宫格 + 边距起步；钳制在内容区内', () => {
  const content = { x: 0, y: 0, w: 960, h: 540 }
  // 底部居中（alignment 2）起步：水平居中，底边距 40。
  const init = posFromDrag({
    content,
    current: null,
    alignment: 2,
    boxW: 200,
    boxH: 60,
    marginV: 40,
    marginL: 10,
    marginR: 10,
    dx: 0,
    dy: 0
  })
  assert.equal(init.x, 380) // (960-200)/2
  assert.equal(init.y, 540 - 40 - 60)
  // 已有自由位置：叠加位移。
  const moved = posFromDrag({
    content,
    current: { x: 100, y: 100 },
    alignment: 2,
    boxW: 200,
    boxH: 60,
    marginV: 40,
    marginL: 10,
    marginR: 10,
    dx: 50,
    dy: -20
  })
  assert.deepEqual(moved, { x: 150, y: 80 })
  // 越界钳制。
  const clamped = posFromDrag({
    content,
    current: { x: 100, y: 100 },
    alignment: 2,
    boxW: 200,
    boxH: 60,
    marginV: 40,
    marginL: 10,
    marginR: 10,
    dx: 9999,
    dy: 9999
  })
  assert.deepEqual(clamped, { x: 760, y: 480 })
})

test('scaleFromHandle：右/下把手增大，左/上把手减小；水平/垂直独立；钳制 10–1000', () => {
  const start = { x: 100, y: 100 }
  const box = { w: 200, h: 60 }
  // 右下：宽高同时增大 20%。
  const se = scaleFromHandle({ handle: 'se', startScale: start, startBox: box, dx: 40, dy: 12 })
  assert.deepEqual(se, { scaleX: 120, scaleY: 120 })
  // 左边把手：向左拖（dx 负）增大宽度。
  const nw = scaleFromHandle({ handle: 'nw', startScale: start, startBox: box, dx: -40, dy: -12 })
  assert.deepEqual(nw, { scaleX: 120, scaleY: 120 })
  // 上边把手只改纵向。
  const n = scaleFromHandle({ handle: 'n', startScale: start, startBox: box, dx: 0, dy: -15 })
  assert.deepEqual(n, { scaleX: 100, scaleY: 125 })
  // 缩放下限钳制 10：右边把手向左拖、下边把手向上拖 → 宽高收缩。
  const min = scaleFromHandle({ handle: 'se', startScale: start, startBox: box, dx: -9999, dy: -9999 })
  assert.equal(min.scaleX, 10)
  assert.equal(min.scaleY, 10)
  // 缩放上限钳制 1000。
  const max = scaleFromHandle({ handle: 'e', startScale: start, startBox: box, dx: 99999, dy: 0 })
  assert.equal(max.scaleX, 1000)
  assert.equal(max.scaleY, 100)
})

test('PlayRes ↔ 内容区换算：1920×1080 映射到内容矩形，往返一致', () => {
  const content = { x: 0, y: 0, w: 960, h: 540 }
  const inContent = playResToContent(960, 540, content)
  assert.deepEqual(inContent, { x: 480, y: 270 })
  const back = contentToPlayRes(inContent.x, inContent.y, content)
  assert.deepEqual(back, { x: 960, y: 540 })
})

/* ------------------------------------------------------------------ *
 * 2c. 硬字幕烧录临时 ASS 路径（burn 前 edit:save(export-ass) 的目标）
 * ------------------------------------------------------------------ */

test('buildEditorBurnAssPath：与源文件同目录、隐藏名、.ass 扩展名；时间戳可区分', () => {
  const now = 1_800_000_000_000
  const win = buildEditorBurnAssPath('D:\\原片\\SILVER PALACE!\\SILVER PALACE!.mp4', now)
  assert.equal(win, `D:\\原片\\SILVER PALACE!\\.vt_edit_burn_${now.toString(36)}.ass`)
  assert.ok(win.endsWith('.ass'))
  // 同一目录、不同时间戳 → 不同文件名（连续两次合成不会互相覆盖）。
  assert.notEqual(buildEditorBurnAssPath('D:\\片\\a.srt', now), buildEditorBurnAssPath('D:\\片\\a.srt', now + 1))
  // 正斜杠路径保持正斜杠。
  assert.equal(buildEditorBurnAssPath('/data/sub/a.srt', 1000), `/data/sub/.vt_edit_burn_${(1000).toString(36)}.ass`)
  // 末尾多余分隔符不影响目录解析；根目录下的文件落在根目录。
  assert.equal(buildEditorBurnAssPath('D:\\a.srt', 1000), `D:\\.vt_edit_burn_${(1000).toString(36)}.ass`)
})

test('buildEditorBurnAssPath：空值 / 相对路径无目录 → 返回空串，调用方如实失败', () => {
  assert.equal(buildEditorBurnAssPath('', 1000), '')
  assert.equal(buildEditorBurnAssPath(null, 1000), '')
  assert.equal(buildEditorBurnAssPath(undefined, 1000), '')
  assert.equal(buildEditorBurnAssPath('only-name.srt', 1000), '')
  assert.equal(buildEditorBurnAssPath('   ', 1000), '')
})

/* ------------------------------------------------------------------ *
 * 3. 定时器收口：terminate 后无新增残留 ref Timeout
 * ------------------------------------------------------------------ */

class FakeTransport implements PlayerTransport {
  readonly pid = 9001
  readonly written: string[] = []
  ended = false
  killed = false
  private dataCb: ((chunk: string) => void) | undefined
  private closeCb: ((code: number | null) => void) | undefined

  write(line: string): boolean {
    if (this.ended || this.killed) return false
    this.written.push(line)
    return true
  }

  end(): void {
    this.ended = true
  }

  kill(): void {
    this.killed = true
  }

  onData(cb: (chunk: string) => void): void {
    this.dataCb = cb
  }

  onStderr(): void {
    /* 测试不收集 stderr */
  }

  onClose(cb: (code: number | null) => void): void {
    this.closeCb = cb
  }

  onError(): void {
    /* 测试不注入错误 */
  }

  emit(obj: unknown): void {
    this.dataCb?.(JSON.stringify(obj) + '\n')
  }
}

function timeoutCount(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length
}

function makeService(transport: FakeTransport, overrides: Partial<PlayerDaemonDeps> = {}) {
  const daemon = new PlayerDaemonService({
    transport: () => transport,
    sleep: async () => {},
    onEvent: () => undefined,
    onLog: () => undefined,
    ...overrides
  })
  return daemon
}

test('terminate：握手 / 在途命令定时器全部收口，无新增残留 ref Timeout', async () => {
  const transport = new FakeTransport()
  const daemon = makeService(transport)

  const started = daemon.ensureStarted()
  await sleep(20)
  transport.emit({ event: 'ready' })
  await started
  assert.equal(daemon.ready, true)

  // 在途一条 pause 命令：waiter 定时器挂上后再回响应，验证响应路径也 clear。
  const pending = daemon.command({ action: 'pause' })
  await sleep(20)
  const pauseFrame = transport.written.map((line) => JSON.parse(line) as { id: number; op: string }).find((f) => f.op === 'pause')
  assert.ok(pauseFrame, 'ready 后应写出 pause 帧')
  transport.emit({ event: 'resp', req: pauseFrame.id, ok: true })
  await pending

  const beforeTerminate = timeoutCount()
  await daemon.terminate('P6-3 定时器收口复核')
  await sleep(10)
  const afterTerminate = timeoutCount()

  assert.equal(daemon.daemonState, 'idle')
  assert.ok(transport.ended, 'terminate 应关闭 stdin')
  assert.ok(transport.killed, 'terminate 应终止进程树')
  // 只允许持平：terminate 不得留下服务自有的 ref 定时器句柄。
  assert.ok(
    afterTerminate <= beforeTerminate,
    `terminate 后 Timeout 资源增加：${beforeTerminate} -> ${afterTerminate}`
  )

  // 幂等：再次 terminate 同样不挂定时器。
  const beforeSecond = timeoutCount()
  await daemon.terminate('幂等复核')
  await sleep(10)
  assert.ok(timeoutCount() <= beforeSecond, '二次 terminate 后 Timeout 资源增加')
})
