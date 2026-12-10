// @version 4.22.5

/**
 * compose argv TS 侧「实际值」：纯函数直出，不做 IO 校验（校验在执行器里）。
 *
 * 与 oracle 的语义对齐点：
 * - burn 只比 argv；`sub.<ext>` 由执行器复制，argv 不含 workdir；
 * - merge_ass_mkv 会同时记下被改写成 .mkv 的输出路径；
 * - naming 用与 oracle 相同的临时目录布局（r.mp4 + r(2).mp4 已存在）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SOFT_CODECS,
  buildBurnArgv,
  buildMergeArgv,
  buildSoftArgv,
  parseComposeProgress,
  resolveOutputPath
} from '../../apps/desktop/src/main/services/compose-core'

const FFMPEG = 'D:/tools/ffmpeg.exe'
const VIDEO = 'D:\\素材\\视频 1.mp4'
const SUB_SRT = 'D:\\素材\\字幕 old.srt'
const SUB_ASS = "D:\\素材\\字幕 O'clock.ass"
const AUDIO_M4A = 'D:\\素材\\音轨 1.m4a'
const AUDIO_WEBA = 'D:\\素材\\audio.weba'
const OUT_MP4 = 'D:\\输出\\结果.mp4'
const OUT_MKV = 'D:\\输出\\结果.mkv'

const cases: Record<string, unknown> = {}

// soft：TS 的 argv 构造不校验文件存在，目录/文件校验在执行器，故这里只比 argv。
cases.soft_mp4 = { err: '', argv: buildSoftArgv(FFMPEG, VIDEO, SUB_SRT, OUT_MP4) }
cases.soft_mkv = { err: '', argv: buildSoftArgv(FFMPEG, VIDEO, SUB_SRT, OUT_MKV) }
try {
  buildSoftArgv(FFMPEG, VIDEO, SUB_SRT, 'D:\\输出\\o.avi')
  cases.soft_avi = { err: '', argv: null }
} catch (error) {
  cases.soft_avi = { err: (error as Error).message, argv: null }
}

cases.burn_srt = { err: '', argv: buildBurnArgv(FFMPEG, VIDEO, 'sub.srt', OUT_MP4), copied: true }
cases.burn_ass = { err: '', argv: buildBurnArgv(FFMPEG, VIDEO, 'sub.ass', OUT_MP4), copied: true }

const merge = (input: Parameters<typeof buildMergeArgv>[0]) => {
  const argv = buildMergeArgv(input)
  return { ok: argv !== null, argv, output: input.output }
}

cases.merge_srt_m4a = merge({
  ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, subtitle: SUB_SRT,
  subType: 'srt', audioType: 'm4a', assMode: 'burn', output: OUT_MP4
})
cases.merge_srt_weba = merge({
  ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_WEBA, subtitle: SUB_SRT,
  subType: 'srt', audioType: 'weba', assMode: 'burn', output: OUT_MP4
})
cases.merge_ass_burn = merge({
  ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, subtitle: SUB_ASS,
  subType: 'ass', audioType: 'm4a', assMode: 'burn', output: OUT_MP4
})
cases.merge_ass_mkv = merge({
  ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_WEBA, subtitle: SUB_ASS,
  subType: 'ass', audioType: 'weba', assMode: 'mkv', output: OUT_MKV
})
cases.merge_ass_ignore = merge({
  ffmpeg: FFMPEG, video: VIDEO, audio: AUDIO_M4A, subtitle: SUB_ASS,
  subType: 'ass', audioType: 'm4a', assMode: 'ignore', output: OUT_MP4
})

const progressLines = [
  'out_time_us=0',
  'out_time_us=1250000',
  'out_time_ms=999999999',
  'out_time_us=-500',
  'progress=continue',
  'progress=end',
  'out_time_us=abc',
  'frame=12',
  ''
]
const progress: Record<string, number | null> = {}
const progressNoTotal: Record<string, number | null> = {}
for (const line of progressLines) {
  progress[line] = parseComposeProgress(line, 10000)
  progressNoTotal[line] = parseComposeProgress(line, 0)
}
cases.progress = progress
cases.progress_no_total = progressNoTotal

const namingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt_name_'))
const target = path.join(namingDir, 'r.mp4')
for (const name of [target, path.join(namingDir, 'r(2).mp4')]) {
  fs.writeFileSync(name, 'x')
}
const naming: Record<string, unknown> = {}
for (const policy of ['unique', 'overwrite', 'fail-if-exists'] as const) {
  const resolved = resolveOutputPath(target, policy, (candidate) => fs.existsSync(candidate))
  naming[policy] = resolved.ok
    ? { ok: true, path: path.basename(resolved.path) }
    : {
        ok: false,
        code: resolved.code,
        message: resolved.message.replace(target, path.basename(target))
      }
}
cases.naming = naming
fs.rmSync(namingDir, { recursive: true, force: true })

const payload = {
  ffmpeg: FFMPEG,
  cases,
  probe: {
    soft_codecs: SOFT_CODECS
  }
}

process.stdout.write(JSON.stringify(payload, null, 1))
