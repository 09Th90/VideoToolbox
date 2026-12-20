// @version 4.26.1
/**
 * 合并配对预览（previewMergeNative）：
 * - 自动模式扫描/配对摘要、force 过滤与 skipped
 * - 手动模式 ASS 烧录 / MKV 封装 / 输出已存在覆盖告警
 * - 缺文件阻断、只读探测不建目录不写文件
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { previewMergeNative } from '../../apps/desktop/src/main/services/merge-native'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-merge-preview-'))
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

const pvIn = path.join(tmp, 'pv-in')
fs.mkdirSync(pvIn, { recursive: true })
const ep1v = path.join(pvIn, 'ep1.mp4')
const ep1a = path.join(pvIn, 'ep1.m4a')
const ep1s = path.join(pvIn, 'ep1.srt')
const ep1ass = path.join(pvIn, 'ep1.ass')
const ep2v = path.join(pvIn, 'ep2.mp4')
const ep2a = path.join(pvIn, 'ep2.m4a')
const ep3v = path.join(pvIn, 'ep3.mp4')
const ep3a = path.join(pvIn, 'ep3.m4a')
const lonelyV = path.join(pvIn, 'lonely.mp4')
const otherA = path.join(pvIn, 'other.m4a')

if (HAS_FFMPEG) {
  const video = (file: string, dur: number): void =>
    make([
      '-y', '-f', 'lavfi', '-i', `testsrc=duration=${dur}:size=160x120:rate=10`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', file
    ])
  const audio = (file: string, dur: number): void =>
    make(['-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`, '-c:a', 'aac', file])
  video(ep1v, 3)
  audio(ep1a, 3)
  video(ep2v, 3)
  audio(ep2a, 5)
  video(ep3v, 2)
  audio(ep3a, 2)
  video(lonelyV, 3)
  audio(otherA, 3)
  fs.writeFileSync(ep1s, '1\n00:00:00,000 --> 00:00:01,000\n你好\n', 'utf8')
  fs.writeFileSync(
    ep1ass,
    [
      '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 160', 'PlayResY: 120', '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Arial,14,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,1,0,2,8,8,8,1', '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Hi'
    ].join('\n'),
    'utf8'
  )
}

const deps = { ffmpeg: FFMPEG, ffprobe: FFPROBE }

test('自动预览：配对摘要、SRT 告警、按时长配对、跳过仅同名且不建目录', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'pv-auto-out')
  const res = await previewMergeNative(
    { mode: 'auto', inputDir: pvIn, outDir, force: false, assMode: 'burn' },
    deps
  )
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error))
  if (!res.ok) return
  const { items, summary, outDir: plannedOut } = res.result
  assert.equal(plannedOut, outDir)
  assert.equal(summary.total, 3, 'ep1/ep3/lonely 三对纳入，ep2 仅同名被跳过')
  assert.equal(summary.skipped, 1)
  assert.equal(summary.blocked, 0)
  assert.equal(summary.executable, 3)
  assert.equal(summary.ready, 1)
  assert.equal(summary.warn, 2)
  assert.equal(summary.unpairedVideos, 0)
  assert.equal(summary.unpairedAudios, 0)
  assert.ok(Math.abs(summary.estimatedDurationSec - 8) < 0.05, `预计时长应约为 3+2+3=8，实际 ${summary.estimatedDurationSec}`)
  assert.ok(summary.warnings.some((w) => w.includes('跳过 1 对') && w.includes('ep2')))

  const ep1 = items.find((i) => i.base === 'ep1')
  assert.ok(ep1)
  assert.equal(ep1?.matchType, 'perfect')
  assert.equal(ep1?.subtitleMode, 'soft')
  assert.equal(ep1?.outputMode, 'copy')
  assert.equal(ep1?.status, 'warn')
  assert.ok(ep1?.video.probeOk && ep1.video.codec === 'h264' && ep1.video.durationSec !== null)
  assert.ok(ep1?.audio.probeOk && ep1.audio.codec === 'aac' && ep1.audio.durationSec !== null)
  assert.ok(ep1?.warnings.some((w) => w.includes('SRT 软字幕')))

  const lonely = items.find((i) => i.base === 'lonely')
  assert.ok(lonely)
  assert.equal(lonely?.matchType, 'duration')
  assert.equal(lonely?.audio.path, otherA)
  assert.ok(lonely?.warnings.some((w) => w.includes('按时长自动配对')))

  assert.equal(fs.existsSync(outDir), false, '预览不得创建输出目录或写入文件')
})

test('自动预览 force=true：仅同名配对纳入并标注时长差告警', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const res = await previewMergeNative(
    { mode: 'auto', inputDir: pvIn, outDir: path.join(tmp, 'pv-force-out'), force: true, assMode: 'burn' },
    deps
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  const { items, summary } = res.result
  assert.equal(summary.skipped, 0)
  assert.equal(summary.total, 4)
  const ep2 = items.find((i) => i.base === 'ep2')
  assert.ok(ep2)
  assert.equal(ep2?.matchType, 'name_only')
  assert.equal(ep2?.status, 'warn')
  assert.ok((ep2?.durationDiffSec ?? 0) > 1.5)
  assert.ok(ep2?.warnings.some((w) => w.includes('时长差')))
  assert.ok(ep2?.warnings.some((w) => w.includes('强制合成')))
})

test('自动预览 selection：只保留选中的配对并记 skipped', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const res = await previewMergeNative(
    { mode: 'auto', inputDir: pvIn, outDir: path.join(tmp, 'pv-sel-out'), force: true, selection: [ep1v] },
    deps
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.result.items.length, 1)
  assert.equal(res.result.items[0].base, 'ep1')
  assert.equal(res.result.summary.skipped, 3)
})

test('手动预览 ASS 烧录：输出 mode=burn、mp4 扩展名并给出重编码告警，不建目录', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'pv-burn-out')
  const res = await previewMergeNative(
    {
      mode: 'manual',
      pairs: [{ video: ep1v, audio: ep1a, audioType: 'm4a', subtitle: ep1ass, subtitleType: 'ass' }],
      outDir,
      assMode: 'burn'
    },
    deps
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  const item = res.result.items[0]
  assert.equal(item.matchType, 'manual')
  assert.equal(item.status, 'warn')
  assert.equal(item.subtitleMode, 'burn')
  assert.equal(item.outputMode, 'burn')
  assert.ok(item.output?.endsWith('ep1_merged.mp4'), `输出应为 mp4：${item.output}`)
  assert.ok(item.warnings.some((w) => w.includes('ASS 硬字幕烧录')))
  assert.equal(fs.existsSync(outDir), false)
})

test('手动预览 ASS+mkv：输出 .mkv，已存在时给出覆盖告警', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'pv-mkv-out')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'ep1_merged.mkv'), '', 'utf8')
  const res = await previewMergeNative(
    {
      mode: 'manual',
      pairs: [{ video: ep1v, audio: ep1a, audioType: 'm4a', subtitle: ep1ass, subtitleType: 'ass' }],
      outDir,
      assMode: 'mkv'
    },
    deps
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  const item = res.result.items[0]
  assert.equal(item.subtitleMode, 'mkv')
  assert.equal(item.outputMode, 'mkv')
  assert.ok(item.output?.endsWith('ep1_merged.mkv'))
  assert.ok(item.warnings.some((w) => w.includes('输出文件已存在')))
})

test('手动预览缺音频：阻断且 executable=0，不产生输出路径', { timeout: 60_000 }, async () => {
  if (!HAS_FFMPEG) return
  const outDir = path.join(tmp, 'pv-missing-out')
  const res = await previewMergeNative(
    {
      mode: 'manual',
      pairs: [{ video: ep1v, audio: path.join(pvIn, 'no-such.m4a'), audioType: 'm4a' }],
      outDir
    },
    deps
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  const { items, summary } = res.result
  assert.equal(summary.blocked, 1)
  assert.equal(summary.executable, 0)
  assert.equal(items[0].status, 'blocked')
  assert.ok(items[0].blockedReasons.includes('音频文件不存在'))
  assert.equal(items[0].output, null)
  assert.equal(items[0].outputMode, 'none')
  assert.equal(fs.existsSync(outDir), false)
})