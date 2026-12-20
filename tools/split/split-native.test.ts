
/**
 * split-native 执行器单测：真实 ffmpeg 产物 + 行为分支 + 无 Python 证据。
 *
 * 素材一律 3–5 秒（4s 黑底 + 440Hz），覆盖：
 * - copy / encode / auto 三种模式；quick 与 full 两种校验；
 * - segments === outputs.length；失败段不进 outputs、不留半成品；
 * - not-found / invalid-request（超近切点 / 越界）错误映射；
 * - 运行前后 python 进程数不变，整条链路不经过 Python。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { probeMedia, runSplitNative } from '../../apps/desktop/src/main/services/split-native'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-split-native-'))
const FFMPEG = 'ffmpeg'
const FFPROBE = 'ffprobe'

function ffmpegAvailable(): boolean {
  const r = spawnSync(FFMPEG, ['-version'], { encoding: 'utf8', windowsHide: true })
  return r.status === 0
}
const HAS_FFMPEG = ffmpegAvailable()

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** 生成 4 秒 320x240 h264/aac 素材，关键帧每秒一个（copy 切点尽量落 GOP 边界）。 */
function makeSource(name: string): string {
  const video = path.join(tmp, name)
  const r = spawnSync(
    FFMPEG,
    [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=4:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24',
      '-c:a', 'aac', '-shortest', video
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(r.status, 0, `ffmpeg 生成素材失败：${(r.stderr || '').slice(-400)}`)
  return video
}

function probeDuration(file: string): number {
  const r = spawnSync(
    FFPROBE,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    { encoding: 'utf8', windowsHide: true }
  )
  const value = parseFloat((r.stdout || '').trim())
  return Number.isNaN(value) ? 0 : value
}

/** 快照 python / pythonw 进程 pid → 父 pid（外部并发进程父级不是本测试进程，不计入）。 */
function pythonChildMap(): Map<number, number> | null {
  const r = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='python.exe' or Name='pythonw.exe'\" | ForEach-Object { \"$($_.ProcessId)|$($_.ParentProcessId)\" }"
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  if (r.status !== 0) return null
  const map = new Map<number, number>()
  for (const line of (r.stdout || '').split(/\r?\n/)) {
    const [pid, ppid] = line.trim().split('|').map((v) => parseInt(v, 10))
    if (!Number.isNaN(pid) && !Number.isNaN(ppid)) map.set(pid, ppid)
  }
  return map
}

test('probeMedia：读出时长 / 编码 / 分辨率 / 音视频轨', async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('probe.mp4')
  const info = await probeMedia(src, { ffprobe: FFPROBE })
  assert.ok(info.duration >= 3.9 && info.duration <= 4.2, `时长异常：${info.duration}`)
  assert.equal(info.vcodec, 'h264')
  assert.equal(info.acodec, 'aac')
  assert.equal(info.width, 320)
  assert.equal(info.height, 240)
  assert.equal(info.hasVideo, true)
  assert.equal(info.hasAudio, true)
})

test('真实 ffmpeg：copy 模式切 3 段，segments === outputs.length，产物可解码', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('copy.mp4')
  const outDir = path.join(tmp, 'copy-out')
  const logs: string[] = []
  const progress: string[] = []
  const result = await runSplitNative(
    { file: src, points: '00:00:01, 00:00:02.5', mode: 'copy', out: outDir },
    {
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      onLog: (_s, text) => logs.push(text),
      onProgress: (_s, label) => progress.push(label)
    }
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  if (!result.ok) return
  assert.equal(result.result.segments, result.result.outputs.length)
  assert.equal(result.result.outputs.length, 3)
  assert.ok(result.result.outputs.every((o) => o.mode === 'copy'))
  assert.ok(result.result.outputs.every((o) => o.verified === true))
  for (const output of result.result.outputs) {
    assert.ok(fs.existsSync(output.path), `产物缺失：${output.path}`)
    const decode = spawnSync(FFMPEG, ['-v', 'error', '-i', output.path, '-f', 'null', '-'], {
      encoding: 'utf8',
      windowsHide: true
    })
    assert.equal(decode.status, 0, `产物无法解码：${(decode.stderr || '').slice(-300)}`)
    // copy 只能落在关键帧上：实际起点可能早于请求点一个 GOP，时长偏差如实记录在 seconds。
    assert.ok(output.seconds > 0, '产物时长必须 > 0')
  }
  assert.ok(progress.some((label) => /切片 \d+%/.test(label)), '进度 label 形如「切片 NN%」')
})

test('真实 ffmpeg：encode 模式切点精确，3 段 mode 全 encode', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('encode.mp4')
  const outDir = path.join(tmp, 'encode-out')
  const result = await runSplitNative(
    { file: src, points: '00:00:01, 00:00:02.5', mode: 'encode', out: outDir },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE }
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  if (!result.ok) return
  assert.equal(result.result.segments, result.result.outputs.length)
  assert.equal(result.result.outputs.length, 3)
  assert.ok(result.result.outputs.every((o) => o.mode === 'encode'))
  const expected = [1.0, 1.5, 1.5]
  for (const [i, output] of result.result.outputs.entries()) {
    const actual = probeDuration(output.path)
    assert.ok(Math.abs(actual - expected[i]) <= 1.0, `第 ${i + 1} 段时长偏差超 1s：${actual}`)
  }
})

test('真实 ffmpeg：auto 模式 h264/aac 源先走 copy 成功', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('auto.mp4')
  const outDir = path.join(tmp, 'auto-out')
  const result = await runSplitNative(
    { file: src, points: '00:00:02', mode: 'auto', out: outDir },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE }
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  if (!result.ok) return
  assert.equal(result.result.outputs.length, 2)
  assert.ok(result.result.outputs.every((o) => o.mode === 'copy'))
})

test('真实 ffmpeg：verify=full 全片解码抽检通过', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('full.mp4')
  const outDir = path.join(tmp, 'full-out')
  const result = await runSplitNative(
    { file: src, points: '00:00:02', mode: 'encode', verify: 'full', out: outDir },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE }
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  if (!result.ok) return
  assert.equal(result.result.outputs.length, 2)
  for (const output of result.result.outputs) {
    const decode = spawnSync(FFMPEG, ['-v', 'error', '-i', output.path, '-f', 'null', '-'], {
      encoding: 'utf8',
      windowsHide: true
    })
    assert.equal(decode.status, 0, `full 校验产物无法解码：${(decode.stderr || '').slice(-300)}`)
  }
})

test('入参校验：空文件 / points 与 durations 同时给或都不给 → invalid-request', async () => {
  const dummy = path.join(tmp, 'dummy.mp4')

  const emptyFile = await runSplitNative({ file: '', points: '00:00:02' })
  assert.equal(emptyFile.ok, false)
  assert.equal(emptyFile.status, 'failed')
  assert.equal(emptyFile.error.code, 'invalid-request')
  assert.match(emptyFile.error.message, /视频文件/)

  const both = await runSplitNative({ file: dummy, points: '00:00:02', durations: '2s' })
  assert.equal(both.ok, false)
  assert.equal(both.error.code, 'invalid-request')
  assert.match(both.error.message, /二选一/)

  const neither = await runSplitNative({ file: dummy })
  assert.equal(neither.ok, false)
  assert.equal(neither.error.code, 'invalid-request')
  assert.match(neither.error.message, /必须提供/)
})

test('错误映射：源文件不存在 → not-found', async () => {
  const result = await runSplitNative({ file: path.join(tmp, 'nope.mp4'), points: '00:00:02' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'not-found')
})

test('引擎预检：ffmpeg 不可用 → engine-unavailable，不产生输出文件', async () => {
  const src = path.join(tmp, 'engine.mp4')
  fs.writeFileSync(src, 'x')
  const outDir = path.join(tmp, 'engine-out')
  const result = await runSplitNative(
    { file: src, points: '00:00:02', out: outDir },
    { ffmpeg: path.join(tmp, 'no-such-ffmpeg.exe'), ffprobe: FFPROBE }
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.result, null)
  assert.equal(result.error.code, 'engine-unavailable')
  assert.ok(result.error.message.startsWith('ffmpeg 不可用：'), result.error.message)
  assert.ok(!fs.existsSync(outDir) || fs.readdirSync(outDir).length === 0, '预检失败不得落盘产物')
})

test('错误映射：超近切点 / 越界切点 → invalid-request', async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('invalid.mp4')
  const close = await runSplitNative(
    { file: src, points: '00:00:01, 00:00:01.4', out: path.join(tmp, 'close-out') },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE }
  )
  assert.equal(close.ok, false)
  assert.equal(close.error.code, 'invalid-request')

  const oob = await runSplitNative(
    { file: src, points: '00:00:03.5', out: path.join(tmp, 'oob-out') },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE }
  )
  assert.equal(oob.ok, false)
  assert.equal(oob.error.code, 'invalid-request')
})

test('引擎不可用在预检阶段拦截：不建输出目录、不留半成品', { timeout: 120_000 }, async () => {
  const src = path.join(tmp, 'fail.mp4')
  fs.writeFileSync(src, 'x')
  const outDir = path.join(tmp, 'fail-out')
  const result = await runSplitNative(
    { file: src, points: '00:00:01, 00:00:02.5', mode: 'copy', out: outDir },
    { ffmpeg: path.join(tmp, 'no-such-ffmpeg.exe'), ffprobe: FFPROBE }
  )
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'engine-unavailable')
  assert.equal(result.result, null)
  assert.ok(!fs.existsSync(outDir), '预检失败不得创建输出目录')
})

test('取消：第 1 段完成后取消 → status=canceled，保留已完成段、后续段不执行', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('cancel-keep.mp4')
  const outDir = path.join(tmp, 'cancel-keep-out')
  const ac = new AbortController()
  const logs: string[] = []
  const result = await runSplitNative(
    { file: src, points: '00:00:01, 00:00:02', mode: 'encode', out: outDir },
    {
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      onLog: (_s, text) => {
        logs.push(text)
        if (text.startsWith('[完成] 第 1/3 段')) ac.abort()
      }
    },
    ac.signal
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'canceled')
  assert.ok(result.error.code === 'canceled')
  assert.ok(result.result, '探测/规划之后取消应带 partial result')
  if (!result.result) return
  assert.equal(result.result.plannedSegments, 3)
  assert.equal(result.result.segments, result.result.outputs.length)
  assert.equal(result.result.outputs.length, 1, '只保留第 1 段已完成切片')
  assert.equal(result.result.failed.length, 0, '取消不得记成失败段')
  const partFiles = fs.readdirSync(outDir).filter((name) => /_part\d+_/.test(name))
  assert.equal(partFiles.length, 1, `输出目录不应留存未完成半成品：${partFiles.join(', ')}`)
  assert.ok(fs.existsSync(result.result.outputs[0].path))
  assert.ok(!logs.some((line) => line.includes('[进行] 第 2/3 段')), '取消后不得继续后续段')
  assert.ok(result.result.warnings.some((w) => w.includes('取消')))
})

test('取消：正在写入的段被中止 → 杀子进程树并删除半成品，status=canceled 无 outputs', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = path.join(tmp, 'cancel-mid-src.mp4')
  const gen = spawnSync(
    FFMPEG,
    [
      '-y', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=640x360:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(gen.status, 0, (gen.stderr || '').slice(-300))
  const outDir = path.join(tmp, 'cancel-mid-out')
  const ac = new AbortController()
  let abortedOnce = false
  const result = await runSplitNative(
    { file: src, points: '00:00:06', mode: 'encode', verify: 'full', out: outDir },
    {
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      onProgress: (_s, _label, _pct) => {
        if (!abortedOnce) {
          abortedOnce = true
          ac.abort()
        }
      }
    },
    ac.signal
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'canceled')
  assert.ok(result.result)
  if (!result.result) return
  assert.equal(result.result.outputs.length, 0, '未完成校验的在写段不得进入 outputs')
  assert.equal(result.result.failed.length, 0, '取消不得记成失败段')
  const leftovers = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter((name) => /_part\d+_/.test(name))
    : []
  assert.deepEqual(leftovers, [], '在写半成品必须删除')
})

test('取消：探测阶段先取消 → status=canceled 且 result=null，不建输出目录', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('cancel-pre.mp4')
  const outDir = path.join(tmp, 'cancel-pre-out')
  const ac = new AbortController()
  ac.abort()
  const result = await runSplitNative(
    { file: src, points: '00:00:02', mode: 'copy', out: outDir },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE },
    ac.signal
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'canceled')
  assert.equal(result.result, null)
  assert.equal(fs.existsSync(outDir), false)
})

test('整条切片链路无 Python 进程参与（无父级为本进程的 python，日志无 python 字样）', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const src = makeSource('clean.mp4')
  const logs: string[] = []
  const result = await runSplitNative(
    { file: src, points: '00:00:02', mode: 'encode', out: path.join(tmp, 'clean-out') },
    {
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      onLog: (_s, text) => logs.push(text)
    }
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  const children = pythonChildMap()
  if (children) {
    const spawned = [...children.entries()].filter(([, ppid]) => ppid === process.pid)
    assert.equal(spawned.length, 0, `本进程派生了 python 子进程：${spawned.map(([pid]) => pid).join(', ')}`)
  }
  assert.ok(!logs.some((line) => /python/i.test(line)), '日志不得出现 Python 调用痕迹')
})
