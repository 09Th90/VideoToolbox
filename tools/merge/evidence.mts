// @version 4.22.5

/**
 * merge-run 真实 ffmpeg 产物证据生成器。
 *
 * 在 `.cache/round13/merge/sample/` 生成 2–3 秒小素材，跑通 copy / srt / burn / mkv /
 * reencode 五条真实链路，ffprobe 回读流信息与时长，落盘 `sample-probe.json`。
 * 仅作证据留存；单测口径见 tools/merge/merge-native.test.ts。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { runMergeNative } from '../../apps/desktop/src/main/services/merge-native'

const ROOT = process.cwd()
const sampleDir = path.join(ROOT, '.cache', 'round13', 'merge', 'sample')
fs.rmSync(sampleDir, { recursive: true, force: true })
fs.mkdirSync(sampleDir, { recursive: true })

const FFMPEG = process.env.TEST_FFMPEG || 'ffmpeg'
const FFPROBE = process.env.TEST_FFPROBE || 'ffprobe'

function make(args: string[]): void {
  const r = spawnSync(FFMPEG, args, { windowsHide: true, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`素材生成失败：${(r.stderr || '').slice(-300)}`)
}

const mp4 = path.join(sampleDir, 'src.mp4')
const m4a = path.join(sampleDir, 'src.m4a')
const weba = path.join(sampleDir, 'src.weba')
const vp8 = path.join(sampleDir, 'src-vp8.webm')
const srt = path.join(sampleDir, 'src.srt')
const ass = path.join(sampleDir, 'src.ass')

make([
  '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=15',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4
])
make(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'aac', m4a])
make(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'libopus', '-f', 'webm', weba])
make(['-y', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=15', '-c:v', 'libvpx', '-an', vp8])
fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,500\n第一句\n\n2\n00:00:01,500 --> 00:00:03,000\n第二句\n', 'utf8')
fs.writeFileSync(ass, [
  '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 320', 'PlayResY: 240', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,16,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1',
  '', '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,Hello'
].join('\n'), 'utf8')

function probe(file: string): Record<string, unknown> {
  const streams = spawnSync(
    FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', file],
    { windowsHide: true, encoding: 'utf8' }
  )
  const dur = spawnSync(
    FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { windowsHide: true, encoding: 'utf8' }
  )
  const lines = (streams.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  const types = new Set<string>()
  const codecs: string[] = []
  for (const line of lines) {
    const parts = line.split(',')
    const type = parts.find((p) => ['video', 'audio', 'subtitle'].includes(p))
    if (type) types.add(type)
    const codec = parts.find((p) => !['video', 'audio', 'subtitle'].includes(p))
    if (codec) codecs.push(codec)
  }
  return {
    size: fs.statSync(file).size,
    durationSec: Math.round(parseFloat((dur.stdout || '').trim() || '0') * 1000) / 1000,
    streams: [...types],
    codecs
  }
}

const scenarios = [
  { name: 'copy', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a' as const }] },
  { name: 'srt', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a' as const, subtitle: srt, subtitleType: 'srt' as const }] },
  { name: 'burn', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a' as const, subtitle: ass, subtitleType: 'ass' as const }], assMode: 'burn' as const },
  { name: 'mkv', pairs: [{ video: mp4, audio: m4a, audioType: 'm4a' as const, subtitle: ass, subtitleType: 'ass' as const }], assMode: 'mkv' as const },
  { name: 'reencode', pairs: [{ video: vp8, audio: m4a, audioType: 'm4a' as const }] }
]

const report: Record<string, unknown> = { sampleDir, products: [] }
for (const sc of scenarios) {
  const outDir = path.join(sampleDir, sc.name)
  const result = await runMergeNative(
    { mode: 'manual', assMode: sc.assMode ?? 'burn', pairs: sc.pairs, outDir },
    { ffmpeg: FFMPEG, ffprobe: FFPROBE }
  )
  if (!result.ok || !result.result) throw new Error(`${sc.name} 未成功：${JSON.stringify(result.error)}`)
  const item = result.result.items[0]
  const entry: Record<string, unknown> = {
    name: sc.name,
    mode: item.mode,
    output: path.relative(ROOT, item.output ?? ''),
    ok: item.ok,
    durationSec: item.durationSec,
    size: item.size
  }
  if (item.output && fs.existsSync(item.output)) entry.probe = probe(item.output)
  ;(report.products as unknown[]).push(entry)
}

fs.writeFileSync(path.join(sampleDir, 'sample-probe.json'), JSON.stringify(report, null, 2), 'utf8')
console.log(JSON.stringify(report, null, 2))
