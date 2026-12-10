// @version 4.22.5

/**
 * library-native 执行器单测：错误分支 + 真实 ffmpeg 抽帧 / 缓存命中 / dataUrl。
 *
 * 运行：node --import tsx --test tools/library-native/library-native.test.ts
 *
 * 约束：数据根一律指到 .cache/round13/library/ 下的临时目录，不碰真实用户数据。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { runLibraryScan, runLibraryThumbs, thumbCacheDir } from '../../apps/desktop/src/main/services/library-native'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const tmpRoot = path.join(repoRoot, '.cache', 'round13', 'library', 'native-test')

const EXE = process.platform === 'win32' ? '.exe' : ''

function which(name: string): string | null {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name + EXE)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

const FFMPEG = which('ffmpeg')
const FFPROBE = which('ffprobe')
const HAS_TOOLS = Boolean(FFMPEG && FFPROBE)

const savedEnv = {
  VT_DATA_ROOT: process.env.VT_DATA_ROOT,
  VT_PYTHON_ROOT: process.env.VT_PYTHON_ROOT
}

test.afterEach(() => {
  if (savedEnv.VT_DATA_ROOT === undefined) delete process.env.VT_DATA_ROOT
  else process.env.VT_DATA_ROOT = savedEnv.VT_DATA_ROOT
  if (savedEnv.VT_PYTHON_ROOT === undefined) delete process.env.VT_PYTHON_ROOT
  else process.env.VT_PYTHON_ROOT = savedEnv.VT_PYTHON_ROOT
})

test.beforeEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
  fs.mkdirSync(tmpRoot, { recursive: true })
})

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function makeClip(target: string, seconds: number): void {
  const result = spawnSync(
    FFMPEG!,
    [
      '-y', '-f', 'lavfi', '-i', `color=c=black:s=320x240:d=${seconds}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', target
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(result.status, 0, `ffmpeg 生成素材失败：${(result.stderr || '').slice(-400)}`)
}

test('空文件夹参数 → invalid-request；不存在目录 → dir-not-found；缺 ffprobe → tool-missing', async () => {
  const empty = await runLibraryScan('', { dataRoot: tmpRoot })
  assert.equal(empty.ok, false)
  assert.equal(!empty.ok && empty.error.code, 'invalid-request')

  const missing = await runLibraryScan(path.join(tmpRoot, 'no-such-folder'), { dataRoot: tmpRoot })
  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.error.code, 'dir-not-found')

  const noProbe = await runLibraryScan(tmpRoot, { dataRoot: tmpRoot, ffprobe: null })
  assert.equal(noProbe.ok, false)
  assert.equal(noProbe.error.code, 'tool-missing')
})

test('thumbs：空路径 → invalid-request；相对路径 → invalid-request', async () => {
  const empty = await runLibraryThumbs([], { dataRoot: tmpRoot })
  assert.equal(empty.ok, false)
  assert.equal(empty.error.code, 'invalid-request')

  const relative = await runLibraryThumbs(['relative.mp4'], { dataRoot: tmpRoot })
  assert.equal(relative.ok, false)
  assert.equal(relative.error.code, 'invalid-request')
})

test('真实 ffmpeg：scan 读到时长与缓存状态；thumbs 产出 260 宽 JPEG 与 dataUrl', { timeout: 120_000 }, async () => {
  if (!HAS_TOOLS) return

  const videoDir = path.join(tmpRoot, 'videos')
  fs.mkdirSync(videoDir, { recursive: true })
  const video = path.join(videoDir, '测试 片段(1).mp4')
  makeClip(video, 3)

  const scan = await runLibraryScan(videoDir, { dataRoot: tmpRoot, ffmpeg: FFMPEG, ffprobe: FFPROBE })
  assert.equal(scan.ok, true, scan.ok ? '' : scan.error.message)
  assert.equal(scan.ok && scan.result.videos.length, 1)
  const item = scan.ok ? scan.result.videos[0] : null
  assert.ok(item)
  assert.equal(item!.name, '测试 片段(1).mp4')
  assert.ok(item!.durationSec > 0, `时长应为正实数，实际 ${item!.durationSec}`)
  assert.equal(item!.thumbExists, false)
  assert.ok(item!.thumbPath.startsWith(path.join(tmpRoot, 'data', 'thumb_cache')))

  const logs: string[] = []
  const progress: Array<[string, number]> = []
  const thumbs = await runLibraryThumbs([video], {
    dataRoot: tmpRoot,
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    onLog: (_s, text) => logs.push(text),
    onProgress: (_s, label, pct) => progress.push([label, pct])
  })
  assert.equal(thumbs.ok, true, thumbs.ok ? '' : thumbs.error.message)
  const thumbItem = thumbs.ok ? thumbs.result.items[0] : null
  assert.ok(thumbItem)
  assert.equal(thumbItem!.ok, true)
  assert.equal(thumbItem!.error, null)
  assert.ok(thumbItem!.dataUrl?.startsWith('data:image/jpeg;base64,'))
  assert.ok(fs.existsSync(thumbItem!.thumbPath))

  // JPEG 魔数校验
  const bytes = fs.readFileSync(thumbItem!.thumbPath)
  assert.equal(bytes[0], 0xff)
  assert.equal(bytes[1], 0xd8)
  assert.equal(bytes[2], 0xff)

  // 宽度必须为 260（scale=260:-2）
  const probe = spawnSync(
    FFPROBE!,
    ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width', '-of', 'csv=p=0', thumbItem!.thumbPath],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal((probe.stdout || '').trim(), '260')

  assert.deepEqual(progress, [['缩略图 1/1', 100]])
  assert.ok(logs.some((line) => line.includes('[完成]')))
})

test('真实 ffmpeg：第二次调用命中缓存，不重抽（mtime 不变作证）', { timeout: 120_000 }, async () => {
  if (!HAS_TOOLS) return

  const videoDir = path.join(tmpRoot, 'videos')
  fs.mkdirSync(videoDir, { recursive: true })
  const video = path.join(videoDir, '缓存命中.mp4')
  makeClip(video, 3)

  const first = await runLibraryThumbs([video], { dataRoot: tmpRoot, ffmpeg: FFMPEG, ffprobe: FFPROBE })
  assert.equal(first.ok, true)
  const firstItem = first.ok ? first.result.items[0] : null
  assert.ok(firstItem?.ok)
  const thumbPath = firstItem!.thumbPath
  const before = fs.statSync(thumbPath).mtimeMs

  const second = await runLibraryThumbs([video], { dataRoot: tmpRoot, ffmpeg: FFMPEG, ffprobe: FFPROBE })
  assert.equal(second.ok, true)
  const secondItem = second.ok ? second.result.items[0] : null
  assert.equal(secondItem?.ok, true)
  assert.equal(secondItem?.thumbPath, thumbPath)
  const after = fs.statSync(thumbPath).mtimeMs
  assert.equal(after, before, '缓存命中时不得重写缩略图文件')
})

test('缺 ffmpeg：单项 ok:false，错误文案对齐 Python', { timeout: 120_000 }, async () => {
  if (!HAS_TOOLS) return

  const videoDir = path.join(tmpRoot, 'videos')
  fs.mkdirSync(videoDir, { recursive: true })
  const video = path.join(videoDir, '缺工具.mp4')
  makeClip(video, 3)

  const result = await runLibraryThumbs([video], {
    dataRoot: tmpRoot,
    ffmpeg: null,
    ffprobe: FFPROBE
  })
  assert.equal(result.ok, true)
  const item = result.ok ? result.result.items[0] : null
  assert.equal(item?.ok, false)
  assert.equal(item?.error, 'ffmpeg 不可用：未找到本地 ffmpeg，服务不联网下载。')
  assert.equal(item?.dataUrl, null)
})

test('真实 ffmpeg：≥12s 素材走 -ss 5 分支并成功出图', { timeout: 120_000 }, async () => {
  if (!HAS_TOOLS) return

  const videoDir = path.join(tmpRoot, 'videos')
  fs.mkdirSync(videoDir, { recursive: true })
  const video = path.join(videoDir, '长素材.mp4')
  makeClip(video, 13)

  const probe = spawnSync(
    FFPROBE!,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video],
    { encoding: 'utf8', windowsHide: true }
  )
  const dur = Number.parseFloat((probe.stdout || '').trim())
  assert.ok(dur >= 12, `素材时长 ${dur}s 不足 12s`)

  const result = await runLibraryThumbs([video], { dataRoot: tmpRoot, ffmpeg: FFMPEG, ffprobe: FFPROBE })
  assert.equal(result.ok, true)
  const item = result.ok ? result.result.items[0] : null
  assert.equal(item?.ok, true)
  assert.ok(fs.existsSync(item!.thumbPath))
})

test('thumbCacheDir：<dataRoot>/data/thumb_cache', () => {
  assert.equal(thumbCacheDir({ dataRoot: tmpRoot }), path.join(tmpRoot, 'data', 'thumb_cache'))
})

test('数据根：data_dir.txt 指针指向的临时数据根优先于应用根', () => {
  const pythonRoot = path.join(tmpRoot, 'pyroot')
  const pointerData = path.join(tmpRoot, 'pointer-data')
  fs.mkdirSync(pythonRoot, { recursive: true })
  fs.mkdirSync(pointerData, { recursive: true })
  fs.writeFileSync(path.join(pythonRoot, 'data_dir.txt'), pointerData)

  delete process.env.VT_DATA_ROOT
  process.env.VT_PYTHON_ROOT = pythonRoot

  assert.equal(thumbCacheDir({}), path.join(pointerData, 'data', 'thumb_cache'))
})

test('数据根：VT_DATA_ROOT 优先于 data_dir.txt 指针', () => {
  const pythonRoot = path.join(tmpRoot, 'pyroot')
  const pointerData = path.join(tmpRoot, 'pointer-data')
  const envData = path.join(tmpRoot, 'env-data')
  fs.mkdirSync(pythonRoot, { recursive: true })
  fs.mkdirSync(pointerData, { recursive: true })
  fs.mkdirSync(envData, { recursive: true })
  fs.writeFileSync(path.join(pythonRoot, 'data_dir.txt'), pointerData)

  process.env.VT_PYTHON_ROOT = pythonRoot
  process.env.VT_DATA_ROOT = envData

  assert.equal(thumbCacheDir({}), path.join(envData, 'data', 'thumb_cache'))
})
