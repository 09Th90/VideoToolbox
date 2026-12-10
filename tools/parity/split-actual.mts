// @version 4.22.5

/**
 * split TS 侧「实际值」：纯函数直出，不做 IO 校验（探测/校验在执行器）。
 *
 * 与 `tools/parity/oracles/split_oracle.py` 一一对应；plan 错误用 {ok:false,error}
 * 收口，字符串与 Python SplitError 文案逐字对齐。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  buildCopyArgv,
  buildEncodeArgv,
  classify,
  hms,
  parseDuration,
  parseHms,
  planSplit,
  stamp,
  targetExt,
  tokenize,
  uniquePath,
  type MediaInfo
} from '../../apps/desktop/src/main/services/split-core'

const FFMPEG = 'ffmpeg'
const SRC_FILE = 'D:\\src\\v.mp4'
const OUT_FILE = 'D:\\out\\x.mp4'

const cases: Record<string, unknown> = {}

function plan(dur: number, text: string, kind: 'auto' | 'points' | 'durations' = 'auto') {
  try {
    return { ok: true, plan: planSplit(dur, text, kind) }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

function hmsCase(token: string) {
  try {
    return { ok: true, value: parseHms(token) }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

function durCase(token: string) {
  try {
    return { ok: true, value: parseDuration(token) }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

function classifyCase(tokens: string[]) {
  try {
    return { ok: true, value: classify(tokens) }
  } catch (error) {
    return { ok: false, error: (error as Error).message }
  }
}

function extCase(vcodec: string, acodec: string, hasAudio: boolean, preferMp4 = true) {
  const info = { duration: 0, vcodec, acodec, width: 0, height: 0, hasVideo: true, hasAudio }
  return targetExt(info as MediaInfo, preferMp4)
}

// ---- points ----
cases.points_normal = plan(10, '00:00:02, 00:00:05')
cases.points_duplicate = plan(10, '00:00:02, 00:00:02, 00:00:07')
cases.points_reversed = plan(10, '00:00:07, 00:00:02')
cases.points_with_zero = plan(10, '00:00:00, 00:00:03, 00:00:07')
cases.points_oob = plan(10, '00:00:09')
cases.points_too_close = plan(10, '00:00:02, 00:00:02.5')
cases.points_only_zero = plan(10, '00:00:00')

// ---- durations ----
cases.dur_normal = plan(10, '3s, 3s')
cases.dur_exceed = plan(10, '8s, 8s')
cases.dur_too_short = plan(10, '0.5s, 3s')
cases.dur_tail_appended = plan(10, '4s, 4s')
cases.dur_tail_small = plan(10, '4s, 5.7s')
cases.dur_single_segment = plan(10, '9.7s')

// ---- 混用语法 ----
cases.mixed_syntax = plan(10, '00:00:02, 3s')

// ---- 单 token 解析 ----
cases.parse_hms = {
  hhmmss: hmsCase('01:02:03'),
  mmss: hmsCase('02:03'),
  ss: hmsCase('45'),
  fullwidth_colon: hmsCase('01：02：03'),
  float: hmsCase('00:00:02.5'),
  negative: hmsCase('-00:01:00'),
  sec_ge60: hmsCase('00:00:60'),
  bad: hmsCase('abc'),
  three_parts_bad: hmsCase('01:02:03:04')
}
cases.parse_duration = {
  hms: durCase('1h30m20s'),
  m_only: durCase('90m'),
  s_only: durCase('45s'),
  chinese: durCase('1时30分20秒'),
  plain_number: durCase('120'),
  zero: durCase('0s'),
  bad: durCase('xyz')
}
cases.tokenize = tokenize('00:00:02，01:00:00；02:00:00、03:00:00 04:00:00\n05:00:00')
cases.classify = {
  points: classifyCase(['00:00:02', '01:00:00']),
  durations: classifyCase(['3s', '90m']),
  empty: classifyCase([]),
  mixed: classifyCase(['00:00:02', '3s'])
}

// ---- 容器后缀白名单 ----
cases.target_ext = {
  h264_aac: extCase('h264', 'aac', true),
  h264_mp3: extCase('h264', 'mp3', true),
  hevc_eac3: extCase('hevc', 'eac3', true),
  h264_no_audio: extCase('h264', '', false),
  vp9_opus: extCase('vp9', 'opus', true),
  vp8_vorbis: extCase('vp8', 'vorbis', true),
  force_mkv: extCase('h264', 'aac', true, false)
}

// ---- argv 逐字节 ----
cases.argv_copy = buildCopyArgv(FFMPEG, SRC_FILE, OUT_FILE, 1.2, 2)
cases.argv_encode = buildEncodeArgv(FFMPEG, SRC_FILE, OUT_FILE, 0, 2.25)

// ---- _unique：冲突后缀从 _2 起 ----
const nameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt_split_name_'))
const target = path.join(nameDir, 'r.mp4')
fs.writeFileSync(target, 'x')
fs.writeFileSync(path.join(nameDir, 'r_2.mp4'), 'x')
const resolved = uniquePath(target, (candidate) => fs.existsSync(candidate))
cases.unique = {
  taken: [path.basename(target), 'r_2.mp4'],
  resolved: path.basename(resolved)
}
fs.rmSync(nameDir, { recursive: true, force: true })

// ---- hms / stamp 边界 ----
cases.hms = {
  zero: hms(0),
  plain: hms(3661),
  round_sec: hms(59.6),
  frac: hms(3661.4, true),
  negative_clamped: hms(-5)
}
cases.stamp = {
  plain: stamp(3661),
  zero: stamp(0)
}

const payload = { ffmpeg: FFMPEG, src: SRC_FILE, out: OUT_FILE, cases }
process.stdout.write(JSON.stringify(payload, null, 1))
