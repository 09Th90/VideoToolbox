// @version 4.22.5

/**
 * merge-run TS 侧「实际值」：纯函数直出，不做 IO 校验（真实 ffmpeg 产物在单测里）。
 *
 * 与 oracle 对齐点：
 * - 扫描 / 配对用同一夹具目录与同一张时长桩表；
 * - selection 用 normcase（Windows 小写 + 反斜杠归一）比对；
 * - 路径一律相对夹具目录表述，避免两侧临时绝对路径污染差分；
 * - argv 与 oracle 共用同一组占位绝对路径，逐字节比对。
 */
import fs from 'node:fs'
import path from 'node:path'

import {
  buildMergeArgv,
  finalMergeOutput,
  pairMedia,
  resolveSubtitle,
  scanMediaDir,
  uniqueMergeOutput
} from '../../apps/desktop/src/main/services/merge-core'

const FIXTURE = process.env.VT_MERGE_FIXTURE || ''
const CACHE = process.env.VT_MERGE_CACHE || path.join(process.cwd(), '.cache', 'round13', 'merge')
if (!FIXTURE || !fs.existsSync(FIXTURE)) {
  throw new Error(`actual: 夹具目录不存在：${FIXTURE}`)
}

const DURATIONS: Record<string, number> = {
  'perfect.mp4': 3.0, 'perfect.m4a': 3.0,
  'name_only.mp4': 3.0, 'name_only.m4a': 8.0,
  'dur_v.mp4': 2.5, 'dur_a.m4a': 2.6,
  'prio.mp4': 3.0, 'prio.m4a': 3.0, 'prio.weba': 3.0,
  'sel.mp4': 3.0, 'sel.m4a': 3.0,
  'force.mp4': 3.0, 'force.m4a': 9.0,
  'sub.mp4': 3.0, 'sub.m4a': 3.0,
  'bad.mp4': 3.0, 'bad.m4a': 3.0,
  'ass.mp4': 3.0, 'ass.m4a': 3.0
}

const rel = (p: string | null): string | null => {
  if (!p) return null
  return path.relative(FIXTURE, p).split(path.sep).join('/')
}

const durationOf = (p: string): number => DURATIONS[path.basename(p)] ?? 0.0

const FFMPEG = 'D:/tools/ffmpeg.exe'
const VIDEO = 'D:\\素材\\视频 1.mp4'
const AUDIO_M4A = 'D:\\素材\\音轨 1.m4a'
const AUDIO_WEBA = 'D:\\素材\\audio.weba'
const SUB_SRT = 'D:\\素材\\字幕 old.srt'
const SUB_ASS = "D:\\素材\\字幕 O'clock.ass"
const OUT_MP4 = 'D:\\输出\\结果.mp4'
const OUT_MKV = 'D:\\输出\\结果.mkv'

const cases: Record<string, unknown> = {}

// 1. 扫描
const scanned = scanMediaDir(FIXTURE)
cases.scan = {
  videos: scanned.videos.map(rel),
  m4as: scanned.m4as.map(rel),
  webas: scanned.webas.map(rel),
  srts: scanned.srts.map(rel),
  asss: scanned.asss.map(rel)
}

// 2. 智能配对
const paired = pairMedia(scanned.videos, scanned.m4as, scanned.webas, scanned.srts, scanned.asss, durationOf)
const rowToJson = (r: (typeof paired.pairs)[number]) => ({
  video: rel(r.video),
  audio: rel(r.audio),
  audioType: r.audioType,
  matchType: r.matchType,
  diff: Math.round(r.diff * 1e6) / 1e6,
  sub: rel(r.sub),
  subType: r.subType
})
cases.pair = {
  pairs: paired.pairs.map(rowToJson),
  remainingVideo: paired.remainingVideo.map(rel),
  remainingM4a: paired.remainingM4a.map(rel),
  remainingWeba: paired.remainingWeba.map(rel)
}

// 3. selection 过滤
const normCase = (p: string) => path.normalize(p).toLowerCase()
const selHit = new Set([normCase('sel.mp4')])
const selMiss = new Set([normCase('no_such.mp4')])
cases.selection = {
  hit: paired.pairs.filter((r) => selHit.has(normCase(r.video))).map(rowToJson),
  miss: paired.pairs.filter((r) => selMiss.has(normCase(r.video))).map(rowToJson)
}

// 4. force / 默认过滤
cases.filter = {
  force: paired.pairs.map(rowToJson),
  default: paired.pairs.filter((r) => r.matchType === 'perfect' || r.matchType === 'duration').map(rowToJson)
}

// 5. 字幕归一
const resolve = (name: string | null, subType: 'srt' | 'ass' | null, assMode: 'burn' | 'mkv' | 'ignore', base: string) => {
  const warnings: string[] = []
  const full = name ? path.join(FIXTURE, name) : null
  const resolved = resolveSubtitle(full, subType, assMode, base, warnings)
  return { sub: rel(resolved.sub), subType: resolved.subType, warnings }
}
cases.resolveSub = {
  ssa_to_ass: resolve('sub.ssa', null, 'burn', 'sub'),
  vtt_illegal: resolve('bad.vtt', null, 'burn', 'bad'),
  ass_ignore: resolve('ass.ass', 'ass', 'ignore', 'ass'),
  srt_plain: resolve('perfect.srt', 'srt', 'burn', 'perfect'),
  ass_burn: resolve('ass.ass', 'ass', 'burn', 'ass')
}

// 6. 输出命名冲突
const namingDir = path.join(CACHE, 'oracle-naming')
fs.mkdirSync(namingDir, { recursive: true })
for (const name of ['xxx_merged.mp4', 'xxx_merged_1.mp4']) {
  fs.writeFileSync(path.join(namingDir, name), 'x')
}
const unique = uniqueMergeOutput(namingDir, 'xxx', (p) => fs.existsSync(p))
cases.naming = { next: path.basename(unique) }

// 7. argv 四分支 + 重编码重试
const argv = (input: Parameters<typeof buildMergeArgv>[0]) => {
  const cmd = buildMergeArgv(input)
  return { ok: cmd !== null, argv: cmd, output: cmd ? finalMergeOutput(input) : input.output }
}
cases.argv = {
  no_sub_m4a: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, audioType: 'm4a', subtitle: null, subType: null, assMode: 'burn', output: OUT_MP4 }),
  no_sub_weba: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_WEBA, audioType: 'weba', subtitle: null, subType: null, assMode: 'burn', output: OUT_MP4 }),
  srt_m4a: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, audioType: 'm4a', subtitle: SUB_SRT, subType: 'srt', assMode: 'burn', output: OUT_MP4 }),
  srt_weba: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_WEBA, audioType: 'weba', subtitle: SUB_SRT, subType: 'srt', assMode: 'burn', output: OUT_MP4 }),
  ass_burn: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, audioType: 'm4a', subtitle: SUB_ASS, subType: 'ass', assMode: 'burn', output: OUT_MP4 }),
  ass_mkv: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_WEBA, audioType: 'weba', subtitle: SUB_ASS, subType: 'ass', assMode: 'mkv', output: OUT_MKV }),
  ass_ignore: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, audioType: 'm4a', subtitle: SUB_ASS, subType: 'ass', assMode: 'ignore', output: OUT_MP4 }),
  reencode_m4a: argv({ ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, audioType: 'm4a', subtitle: null, subType: null, assMode: 'burn', output: OUT_MP4, reencodeVideo: true })
}

// 8. 手动 audioType=auto 编码判定
const decide = (codec: string) => {
  const audioType = codec === 'aac' ? 'm4a' : 'weba'
  return { codec, audioType, label: audioType === 'm4a' ? '直接封装' : '转 AAC 192k' }
}
cases.codecAuto = { aac: decide('aac'), opus: decide('opus'), empty: decide('') }

process.stdout.write(JSON.stringify({ ffmpeg: FFMPEG, cases }, null, 1))
