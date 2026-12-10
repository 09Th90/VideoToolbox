// @version 4.22.5

/**
 * merge-native 执行器：真实 ffmpeg 小素材（2–3 秒）链路冒烟。
 *
 * 覆盖：copy / weba 转 AAC / srt 软字幕 / ass 烧录 / ass+mkv 封装 /
 * 手动首败 H.264 重编码重试（reencode）/ partial 缺音频不当成功 /
 * outDir 生效 / 全部失败 failed 三态 / 自动模式扫描配对。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { runMergeNative } from '../../apps/desktop/src/main/services/merge-native'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-merge-native-'))
test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const FFMPEG = process.env.TEST_FFMPEG || 'ffmpeg'
const FFPROBE = process.env.TEST_FFPROBE || 'ffprobe'

const probe = spawnSync(FFPROBE, ['-version'], { windowsHide: true, encoding: 'utf8' })
const HAS_FFMPEG = probe.status === 0

function make(args: string[]): void {
  const result = spawnSync(FFMPEG, args, { windowsHide: true, encoding: 'utf8' })
  assert.equal(result.status, 0, `ffmpeg 生成素材失败：${(result.stderr || '').slice(-400)}`)
}

/** 3 秒 h264+aac mp4。 */
const mp4 = path.join(tmp, 'src.mp4')
/** 3 秒 aac m4a。 */
const m4a = path.join(tmp, 'src.m4a')
/** 3 秒 opus weba（webm 容器）。 */
const weba = path.join(tmp, 'src.weba')
/** 2 秒 vp8 webm（copy 进 mp4 会失败，用于触发重编码重试）。 */
const vp8 = path.join(tmp, 'src-vp8.webm')
const srt = path.join(tmp, 'src.srt')
const ass = path.join(tmp, 'src.ass')

if (HAS_FFMPEG) {
  make([
    '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4
  ])
  make(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'aac', m4a])
  make(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'libopus', '-f', 'webm', weba])
  make(['-y', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=15', '-c:v', 'libvpx', '-an', vp8])
  fs.writeFileSync(
    srt,
    '1\n00:00:00,000 --> 00:00:01,500\n第一句\n\n2\n00:00:01,500 --> 00:00:03,000\n第二句\n',
    'utf8'
  )
  fs.writeFileSync(
    ass,
    [
      '[Script Info]',
      'ScriptType: v4.00+',
      'PlayResX: 320',
      'PlayResY: 240',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Arial,16,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,Hello'
    ].join('\n'),
    'utf8'
  )
}

function probeStreams(file: string): { video: boolean; audio: boolean; sub: boolean; audioCodec: string } {
  const result = spawnSync(
    FFPROBE,
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', file],
    { windowsHide: true, encoding: 'utf8' }
  )
  const lines = (result.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  const TYPES = ['video', 'audio', 'subtitle']
  const types = new Set<string>()
  let audioCodec = ''
  for (const line of lines) {
    const parts = line.split(',')
    const type = parts.find((p) => TYPES.includes(p))
    if (type) types.add(type)
    if (type === 'audio') audioCodec = parts.find((p) => !TYPES.includes(p)) ?? ''
  }
  return { video: types.has('video'), audio: types.has('audio'), sub: types.has('subtitle'), audioCodec }
}

const deps = { ffmpeg: FFMPEG, ffprobe: FFPROBE }

test('真实 ffmpeg：manual copy 产出可被 ffprobe 读出的音视频 mp4', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-copy')
  const result = await runMergeNative(
    { mode: 'manual', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a' }], outDir },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  assert.equal(result.ok && result.status, 'ok')
  assert.ok(result.ok && result.result)
  const item = result.ok ? result.result.items[0] : null
  assert.ok(item)
  assert.equal(item?.mode, 'copy')
  assert.equal(item?.ok, true)
  assert.ok(item?.output && fs.existsSync(item.output))
  const streams = probeStreams(item!.output!)
  assert.ok(streams.video && streams.audio)
})

test('真实 ffmpeg：weba → AAC 192k，warning 落盘，产物音频为 aac', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-weba')
  const result = await runMergeNative(
    { mode: 'manual', pairs: [{ video: mp4, audio: weba, audioType: 'weba' }], outDir },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  const item = result.ok ? result.result.items[0] : null
  assert.ok(item?.output && fs.existsSync(item.output))
  const streams = probeStreams(item!.output!)
  assert.equal(streams.audioCodec, 'aac')
  assert.ok(result.ok && result.result.warnings.some((w) => w.includes('weba → AAC 192k')))
})

test('真实 ffmpeg：srt 软字幕产物带字幕轨（mov_text）', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-srt')
  const result = await runMergeNative(
    { mode: 'manual', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a', subtitle: srt, subtitleType: 'srt' }], outDir },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  const item = result.ok ? result.result.items[0] : null
  assert.ok(item?.output && fs.existsSync(item.output))
  assert.equal(probeStreams(item!.output!).sub, true)
})

test('真实 ffmpeg：ass+burn 烧录，mode=burn，产物可读', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-burn')
  const result = await runMergeNative(
    {
      mode: 'manual',
      assMode: 'burn',
      pairs: [{ video: mp4, audio: m4a, audioType: 'm4a', subtitle: ass, subtitleType: 'ass' }],
      outDir
    },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  const item = result.ok ? result.result.items[0] : null
  assert.equal(item?.mode, 'burn')
  assert.ok(item?.output && fs.existsSync(item.output))
  assert.ok(probeStreams(item!.output!).video)
})

test('真实 ffmpeg：ass+mkv 封装，mode=mkv，产物为 .mkv', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-mkv')
  const result = await runMergeNative(
    {
      mode: 'manual',
      assMode: 'mkv',
      pairs: [{ video: mp4, audio: m4a, audioType: 'm4a', subtitle: ass, subtitleType: 'ass' }],
      outDir
    },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  const item = result.ok ? result.result.items[0] : null
  assert.equal(item?.mode, 'mkv')
  assert.ok(item?.output && item.output.endsWith('.mkv') && fs.existsSync(item.output))
  const streams = probeStreams(item!.output!)
  assert.ok(streams.video && streams.sub)
})

test('真实 ffmpeg：vp8 copy 失败 → 手动重试 H.264，mode=reencode', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-reencode')
  const result = await runMergeNative(
    { mode: 'manual', pairs: [{ video: vp8, audio: m4a, audioType: 'm4a' }], outDir },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  const item = result.ok ? result.result.items[0] : null
  assert.equal(item?.mode, 'reencode')
  assert.ok(item?.output && fs.existsSync(item.output))
  assert.ok(probeStreams(item!.output!).video)
})

test('partial：一对缺音频不当成功，error.code=partial 且 partialOutput=true', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'out-partial')
  const missingAudio = path.join(tmp, 'no-such.m4a')
  const result = await runMergeNative(
    {
      mode: 'manual',
      pairs: [
        { video: mp4, audio: m4a, audioType: 'm4a' },
        { video: mp4, audio: missingAudio, audioType: 'm4a' }
      ],
      outDir
    },
    deps
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'partial')
  assert.equal(result.error.code, 'partial')
  assert.equal(result.error.partialOutput, true)
  assert.ok(result.result)
  assert.equal(result.result.okCount, 1)
  assert.equal(result.result.failCount, 1)
  const failed = result.result.items.find((i) => !i.ok)
  assert.equal(failed?.mode, 'none')
  assert.match(failed?.error ?? '', /音频文件不存在/)
})

test('failed：视频缺失，全部失败 → status failed，code merge-failed', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const result = await runMergeNative(
    {
      mode: 'manual',
      pairs: [{ video: path.join(tmp, 'no-such.mp4'), audio: m4a, audioType: 'm4a' }],
      outDir: path.join(tmp, 'out-failed')
    },
    deps
  )
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.error.code, 'merge-failed')
  assert.equal(result.result, null)
})

test('outDir 生效：产物落在指定目录，result.outDir 一致', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'custom-out', '子目录')
  const result = await runMergeNative(
    { mode: 'manual', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a' }], outDir },
    deps
  )
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  assert.ok(result.ok && result.result.outDir === outDir)
  const item = result.ok ? result.result.items[0] : null
  assert.ok(item?.output && path.dirname(item.output) === outDir)
})

test('auto：扫描目录同名配对，产出合并结果', { timeout: 120_000 }, async () => {
  if (!HAS_FFMPEG) return
  const inputDir = path.join(tmp, 'auto-in')
  fs.mkdirSync(inputDir, { recursive: true })
  fs.copyFileSync(mp4, path.join(inputDir, '自动片.mp4'))
  fs.copyFileSync(m4a, path.join(inputDir, '自动片.m4a'))
  fs.copyFileSync(srt, path.join(inputDir, '自动片.srt'))
  const result = await runMergeNative({ mode: 'auto', inputDir }, deps)
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  assert.ok(result.ok && result.result.okCount === 1)
  const item = result.ok ? result.result.items[0] : null
  assert.ok(item?.output && fs.existsSync(item.output))
})
