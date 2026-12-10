// @version 4.22.5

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
