
/**
 * split-core 纯函数单测：解析 / 方案 / 时间格式 / 后缀白名单 / 命名 / argv。
 * 与 `tools/parity/split-parity.mjs` 互补：差分门禁证明与 Python 逐键一致，
 * 本文件守住边界分支与 argv 字节序。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SplitInputError,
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
  uniquePath
} from '../../apps/desktop/src/main/services/split-core'

test('tokenize：逗号/中文逗号/分号/顿号/空格/换行全部切分，空串丢弃', () => {
  assert.deepEqual(tokenize('00:00:02，01:00:00；02:00:00、03:00:00 04:00:00\n05:00:00'), [
    '00:00:02',
    '01:00:00',
    '02:00:00',
    '03:00:00',
    '04:00:00',
    '05:00:00'
  ])
  assert.deepEqual(tokenize('   '), [])
  assert.deepEqual(tokenize(''), [])
})

test('parseHms：HH:MM:SS / MM:SS / SS / 全角冒号 / 小数秒', () => {
  assert.equal(parseHms('01:02:03'), 3723)
  assert.equal(parseHms('02:03'), 123)
  assert.equal(parseHms('45'), 45)
  assert.equal(parseHms('01：02：03'), 3723)
  assert.equal(parseHms('00:00:02.5'), 2.5)
})

test('parseHms：负值 / 分秒越界 / 非数字 / 段数过多 抛 SplitInputError', () => {
  assert.throws(() => parseHms('-01:00:00'), SplitInputError)
  assert.throws(() => parseHms('00:00:60'), /分\/秒必须 < 60/)
  assert.throws(() => parseHms('abc'), /格式不对/)
  assert.throws(() => parseHms('01:02:03:04'), /格式不对/)
  assert.throws(() => parseHms(''), /时间点为空/)
})

test('parseDuration：h/m/s 组合与中文单位；纯数字不猜；0 与非法格式报错', () => {
  assert.equal(parseDuration('1h30m20s'), 5420)
  assert.equal(parseDuration('90m'), 5400)
  assert.equal(parseDuration('45s'), 45)
  assert.equal(parseDuration('1时30分20秒'), 5420)
  assert.throws(() => parseDuration('120'), /时长格式不对/)
  assert.throws(() => parseDuration('0s'), /时长必须大于 0/)
  assert.throws(() => parseDuration('xyz'), /时长格式不对/)
})

test('classify：全冒号 points / 无冒号 durations / 混用报错 / 空输入报错', () => {
  assert.equal(classify(['00:00:02', '01:00:00']), 'points')
  assert.equal(classify(['3s', '90m']), 'durations')
  assert.throws(() => classify([]), /没有可解析的切分输入/)
  assert.throws(() => classify(['00:00:02', '3s']), /不要混用两种语法/)
})

test('planSplit points：去重 / 反序重排 / 忽略 00:00:00 均记 warning', () => {
  const dup = planSplit(10, '00:00:02, 00:00:02, 00:00:07')
  assert.equal(dup.segments.length, 3)
  assert.ok(dup.warnings.some((w) => w.includes('重复时间点')))

  const reversed = planSplit(10, '00:00:07, 00:00:02')
  assert.deepEqual(reversed.segments.map((s) => s.start), [0, 2, 7])
  assert.ok(reversed.warnings.some((w) => w.includes('重排')))

  const zero = planSplit(10, '00:00:00, 00:00:03, 00:00:07')
  assert.deepEqual(zero.segments.map((s) => s.start), [0, 3, 7])
  assert.ok(zero.warnings.some((w) => w.includes('忽略 00:00:00')))
})

test('planSplit points：越界切点 / 超近切点 / 只剩 0 报错', () => {
  assert.throws(() => planSplit(10, '00:00:09'), /已到\/超过片尾/)
  assert.throws(() => planSplit(10, '00:00:02, 00:00:02.5'), /切点挨得太近/)
  assert.throws(() => planSplit(10, '00:00:00'), /没有有效的切点/)
})

test('planSplit durations：片尾余 >=1s 追加一段；余 >0.05s 记 warning 不成段', () => {
  const appended = planSplit(10, '4s, 4s')
  assert.equal(appended.segments.length, 3)
  assert.ok(appended.warnings.some((w) => w.includes('已追加为第 3 段')))

  const small = planSplit(10, '4s, 5.7s')
  assert.equal(small.segments.length, 2)
  assert.ok(small.warnings.some((w) => w.includes('未单独成段')))
})

test('planSplit durations：超片长 / 超短片 / 单段报错', () => {
  assert.throws(() => planSplit(10, '8s, 8s'), /超出片长/)
  assert.throws(() => planSplit(10, '0.5s, 3s'), /时长太短/)
  assert.throws(() => planSplit(10, '9.7s'), /只解析出 1 段/)
})

test('hms / stamp：零值、进位、半偶舍入、毫秒两位、负数钳制', () => {
  assert.equal(hms(0), '00:00:00')
  assert.equal(hms(3661), '01:01:01')
  // 源仓 hms 不做秒→分进位：round(59.6)=60 直接格式化出 60 秒（照抄该行为）。
  assert.equal(hms(59.6), '00:00:60')
  assert.equal(hms(0.5), '00:00:00') // Python round(0.5)=0 半偶
  assert.equal(hms(3661.4, true), '01:01:01.40')
  assert.equal(hms(-5), '00:00:00')
  assert.equal(stamp(3661), '01-01-01')
  assert.equal(stamp(0), '00-00-00')
})

test('targetExt：mp4 白名单命中 mp4，否则 mkv；无音轨只看视频编码；强制 mkv', () => {
  const info = (vcodec: string, acodec: string, hasAudio: boolean) => ({
    duration: 0,
    vcodec,
    acodec,
    width: 0,
    height: 0,
    hasVideo: true,
    hasAudio
  })
  assert.equal(targetExt(info('h264', 'aac', true)), '.mp4')
  assert.equal(targetExt(info('h264', 'mp3', true)), '.mp4')
  assert.equal(targetExt(info('hevc', 'eac3', true)), '.mp4')
  assert.equal(targetExt(info('h264', '', false)), '.mp4')
  assert.equal(targetExt(info('vp9', 'opus', true)), '.mkv')
  assert.equal(targetExt(info('vp8', 'vorbis', true)), '.mkv')
  assert.equal(targetExt(info('h264', 'aac', true), false), '.mkv')
})

test('uniquePath：不冲突直用；冲突后缀从 _2 起递增', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-split-core-'))
  const target = path.join(dir, 'r.mp4')
  fs.writeFileSync(target, 'x')
  fs.writeFileSync(path.join(dir, 'r_2.mp4'), 'x')
  const exists = (p: string) => fs.existsSync(p)
  assert.equal(uniquePath(path.join(dir, 'other.mp4'), exists), path.join(dir, 'other.mp4'))
  assert.equal(uniquePath(target, exists), path.join(dir, 'r_3.mp4'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('copy argv：逐字节对齐 _copy_cmd（含 progress / map / avoid_negative_ts）', () => {
  assert.deepEqual(buildCopyArgv('ffmpeg', 'D:\\src\\v.mp4', 'D:\\out\\x.mp4', 1.2, 2), [
    'ffmpeg',
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    '1.2',
    '-i',
    'D:\\src\\v.mp4',
    '-t',
    '2',
    '-map',
    '0:v:0?',
    '-map',
    '0:a?',
    '-c',
    'copy',
    '-avoid_negative_ts',
    'make_zero',
    'D:\\out\\x.mp4'
  ])
})

test('encode argv：libx264 fast crf20 + x264 调优 / 偶数尺寸滤镜 / aac 192k', () => {
  assert.deepEqual(buildEncodeArgv('ffmpeg', 'D:\\src\\v.mp4', 'D:\\out\\x.mp4', 0, 2.25), [
    'ffmpeg',
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-progress',
    'pipe:1',
    '-nostats',
    '-ss',
    '0',
    '-i',
    'D:\\src\\v.mp4',
    '-t',
    '2.25',
    '-map',
    '0:v:0?',
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '20',
    '-threads',
    '0',
    '-profile:v',
    'high',
    '-x264-params',
    'aq-mode=3:deblock=-1,-1:psy-rd=1.0,0.15',
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    'D:\\out\\x.mp4'
  ])
})
