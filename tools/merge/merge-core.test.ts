
/**
 * merge-core 纯函数单测：校验 / 扫描 / 配对 / 命名 / 字幕归一 / argv 拼装。
 *
 * 行为口径对齐源仓 `core/download/media.py` 与 `features/_media_service.py`；
 * 真实 ffmpeg 产物在 merge-native.test.ts。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildMergeArgv,
  getBaseName,
  pairMedia,
  resolveSubtitle,
  scanMediaDir,
  uniqueMergeOutput,
  validateMergeOptions,
  MERGE_VIDEO_EXTS
} from '../../apps/desktop/src/main/services/merge-core'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-merge-core-'))
test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('validateMergeOptions：模式 / 目录 / pairs / selection / force 前置校验', () => {
  assert.equal(validateMergeOptions({ mode: 'auto' }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'auto', inputDir: tmp }).ok, true)
  assert.equal(validateMergeOptions({ mode: 'auto', inputDir: tmp, pairs: [{ video: 'a', audio: 'b' }] }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'manual' }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'manual', pairs: [{ video: 'a', audio: 'b' }] }).ok, true)
  assert.equal(validateMergeOptions({ mode: 'manual', inputDir: tmp, pairs: [{ video: 'a', audio: 'b' }] }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'manual', pairs: [], selection: ['x'] }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'manual', pairs: [{ video: 'a', audio: 'b' }], force: true }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'manual', pairs: [{ video: '', audio: 'b' }] }).ok, false)
  assert.equal(validateMergeOptions({ mode: 'weird' as 'auto', inputDir: tmp }).ok, false)
})

test('scanMediaDir：视频多容器去重；音频 / 字幕按扩展名归类（vtt 不入列）', () => {
  const dir = path.join(tmp, 'scan')
  fs.mkdirSync(dir, { recursive: true })
  const names = [
    'a.mp4', 'b.mkv', 'c.webm', 'd.m4a', 'e.WEBA', 'f.srt', 'g.ASS', 'h.vtt', 'i.txt'
  ]
  for (const name of names) fs.writeFileSync(path.join(dir, name), 'x')

  const scanned = scanMediaDir(dir)
  assert.deepEqual(scanned.videos.map((p) => path.basename(p)).sort(), ['a.mp4', 'b.mkv', 'c.webm'])
  // Windows glob 大小写不敏感：小写与大写模式各命中一次（与 Python glob 同口径，保留重复）。
  assert.ok(scanned.m4as.length >= 1)
  assert.ok(scanned.webas.length >= 1)
  // Windows glob 大小写不敏感：两条扩展名模式各命中一次，列表保留重复（与 Python glob 同口径）。
  assert.deepEqual(scanned.srts.map((p) => path.basename(p)), ['f.srt', 'f.srt'])
  assert.deepEqual(scanned.asss.map((p) => path.basename(p)), ['g.ASS', 'g.ASS'])
  assert.ok(!scanned.srts.concat(scanned.asss).some((p) => p.endsWith('.vtt')))
  assert.ok(MERGE_VIDEO_EXTS.includes('.f4v'))
})

test('pairMedia：perfect / name_only / duration 三态，m4a 优先于 weba，字幕同名关联', () => {
  const durations: Record<string, number> = {
    'v1.mp4': 3.0, 'v1.m4a': 3.0,
    'v2.mp4': 3.0, 'v2.m4a': 8.0,
    'v3.mp4': 2.5, 'a3.m4a': 2.6,
    'v4.mp4': 3.0, 'v4.m4a': 3.0, 'v4.weba': 3.0
  }
  const base = (f: string) => path.basename(f)
  const v = ['v1.mp4', 'v2.mp4', 'v3.mp4', 'v4.mp4'].map((n) => path.join(tmp, n))
  const m4a = ['v1.m4a', 'v2.m4a', 'a3.m4a', 'v4.m4a'].map((n) => path.join(tmp, n))
  const weba = ['v4.weba'].map((n) => path.join(tmp, n))
  const srt = [path.join(tmp, 'v1.srt')]
  const ass: string[] = []

  const result = pairMedia(v, m4a, weba, srt, ass, (p) => durations[base(p)] ?? 0)
  const byVideo = Object.fromEntries(result.pairs.map((r) => [base(r.video), r]))

  assert.equal(byVideo['v1.mp4'].matchType, 'perfect')
  assert.equal(byVideo['v1.mp4'].audioType, 'm4a')
  assert.equal(byVideo['v1.mp4'].subType, 'srt')
  assert.equal(byVideo['v2.mp4'].matchType, 'name_only')
  assert.equal(byVideo['v3.mp4'].matchType, 'duration')
  assert.equal(byVideo['v4.mp4'].audioType, 'm4a', '同名同时有 m4a/weba 时必须 m4a 优先')
  assert.ok(Math.abs(byVideo['v3.mp4'].diff - 0.1) < 1e-6)

  // 排序：perfect → duration → name_only。
  assert.deepEqual(result.pairs.map((r) => r.matchType), ['perfect', 'perfect', 'duration', 'name_only'])
})

test('uniqueMergeOutput：基础名 _merged.mp4，冲突从 _1 起递增到 _2', () => {
  const dir = path.join(tmp, 'naming')
  fs.mkdirSync(dir, { recursive: true })
  const taken = new Set([path.join(dir, 'xxx_merged.mp4'), path.join(dir, 'xxx_merged_1.mp4')])
  const next = uniqueMergeOutput(dir, 'xxx', (p) => taken.has(p))
  assert.equal(path.basename(next), 'xxx_merged_2.mp4')
})

test('resolveSubtitle：ssa→ass；vtt 丢弃并 warning；ass+ignore 丢弃并 warning；srt/ass 保留', () => {
  const warnings: string[] = []
  const ssa = resolveSubtitle(path.join(tmp, 'x.ssa'), null, 'burn', 'x', warnings)
  assert.equal(ssa.subType, 'ass')

  const vtt = resolveSubtitle(path.join(tmp, 'y.vtt'), null, 'burn', 'y', warnings)
  assert.equal(vtt.sub, null)
  assert.equal(vtt.subType, null)
  assert.match(warnings.at(-1) ?? '', /格式不受支持/)

  const ignored = resolveSubtitle(path.join(tmp, 'z.ass'), 'ass', 'ignore', 'z', warnings)
  assert.equal(ignored.sub, null)
  assert.match(warnings.at(-1) ?? '', /assMode=ignore 丢弃/)

  const srt = resolveSubtitle(path.join(tmp, 'p.srt'), 'srt', 'burn', 'p', warnings)
  assert.equal(srt.subType, 'srt')
  const ass = resolveSubtitle(path.join(tmp, 'q.ass'), 'ass', 'mkv', 'q', warnings)
  assert.equal(ass.subType, 'ass')
  assert.equal(resolveSubtitle(null, null, 'burn', 'n', warnings).sub, null)
})

test('buildMergeArgv：四分支参数顺序逐字对齐；burn 转义反斜杠与单引号；mkv 改写扩展名', () => {
  const video = 'D:\\素材\\视频 1.mp4'
  const audioM4a = 'D:\\a.m4a'
  const audioWeba = 'D:\\a.weba'
  const subSrt = 'D:\\s.srt'
  const subAss = "D:\\素材\\O'clock.ass"
  const outMp4 = 'D:\\o.mp4'

  const none = buildMergeArgv({ ffmpeg: 'ff', video, audio: audioM4a, audioType: 'm4a', subtitle: null, subType: null, assMode: 'burn', output: outMp4 })
  assert.deepEqual(none, [
    'ff', '-y', '-fflags', '+genpts', '-i', video, '-i', audioM4a,
    '-c:v', 'copy', '-c:a', 'copy',
    '-map', '0:v:0', '-map', '1:a:0',
    '-movflags', '+faststart', '-avoid_negative_ts', 'make_zero', '-shortest', outMp4
  ])

  const weba = buildMergeArgv({ ffmpeg: 'ff', video, audio: audioWeba, audioType: 'weba', subtitle: null, subType: null, assMode: 'burn', output: outMp4 })
  assert.ok(weba && weba.includes('-c:a') && weba.includes('aac') && weba.includes('192k'))

  const srt = buildMergeArgv({ ffmpeg: 'ff', video, audio: audioM4a, audioType: 'm4a', subtitle: subSrt, subType: 'srt', assMode: 'burn', output: outMp4 })
  assert.deepEqual(srt?.slice(10, 18), ['-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text', '-map', '0:v:0'])
  assert.ok(srt?.includes('-metadata:s:s:0') && srt.includes('language=chi'))

  const burn = buildMergeArgv({ ffmpeg: 'ff', video, audio: audioM4a, audioType: 'm4a', subtitle: subAss, subType: 'ass', assMode: 'burn', output: outMp4 })
  assert.ok(burn?.includes("subtitles='D:/素材/O\\'clock.ass'"))
  assert.ok(burn?.includes('-c:v') && burn.includes('libx264') && burn.includes('-crf') && burn[burn.indexOf('-crf') + 1] === '22')
  assert.ok(!burn?.includes('-avoid_negative_ts'))

  const mkv = buildMergeArgv({ ffmpeg: 'ff', video, audio: audioWeba, audioType: 'weba', subtitle: subAss, subType: 'ass', assMode: 'mkv', output: 'D:\\o.mkv' })
  assert.equal(mkv?.at(-1), 'D:\\o.mkv')
  assert.ok(!mkv?.includes('+faststart'))

  assert.equal(buildMergeArgv({ ffmpeg: 'ff', video, audio: audioM4a, audioType: 'm4a', subtitle: subAss, subType: 'ass', assMode: 'ignore', output: outMp4 }), null)

  const reencode = buildMergeArgv({ ffmpeg: 'ff', video, audio: audioM4a, audioType: 'm4a', subtitle: null, subType: null, assMode: 'burn', output: outMp4, reencodeVideo: true })
  assert.deepEqual(reencode?.slice(8, 10), ['-c:v', 'libx264'])
})

test('getBaseName：去扩展名取基础名', () => {
  assert.equal(getBaseName('D:\\dir\\片段 01.mp4'), '片段 01')
})
