// @version 4.22.5

/**
 * library-core 纯函数单测：扩展名表 / 命名 / 扫描收集 / 展示名 / argv 拼装。
 *
 * 运行：node --import tsx --test tools/library-native/library-core.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  VIDEO_EXTS,
  displayName,
  probeDurationArgv,
  scanVideoFiles,
  thumbArgv,
  thumbCacheName
} from '../../apps/desktop/src/main/services/library-core'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const tmpRoot = path.join(repoRoot, '.cache', 'round13', 'library', 'core-test')

test.beforeEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
  fs.mkdirSync(tmpRoot, { recursive: true })
})

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

test('VIDEO_EXTS 与源仓 _media.py 一致（小写、29 项）', () => {
  assert.equal(VIDEO_EXTS.length, 29)
  for (const ext of VIDEO_EXTS) {
    assert.equal(ext, ext.toLowerCase())
    assert.ok(ext.startsWith('.'))
  }
  for (const ext of ['.mp4', '.mkv', '.avi', '.mov', '.flv', '.wmv', '.ts', '.m4v',
    '.webm', '.av1', '.264', '.h264', '.x264', '.265', '.h265',
    '.x265', '.hevc', '.m2ts', '.mts', '.vob', '.ogv', '.3gp',
    '.mpg', '.mpeg', '.divx', '.rm', '.rmvb', '.asf', '.mxf']) {
    assert.ok(VIDEO_EXTS.includes(ext), `缺少 ${ext}`)
  }
})

test('thumbCacheName：净化非 \\w.- 字符、md5 前 8 位、mtime 秒级、固定 .jpg', () => {
  const file = path.join(tmpRoot, '视频 片段(1).MP4')
  fs.writeFileSync(file, 'x')
  const name = thumbCacheName(file, 1_700_000_000_000)
  const match = /^(.+)__([0-9a-f]{8})__(\d+)\.jpg$/.exec(name)
  assert.ok(match, `命名形态不符：${name}`)
  const [, stemPart, digest, stamp] = match!
  // 空格与括号被替换为 _；中文属 Unicode 字母，两边 Python/JS 都保留。
  assert.ok(stemPart.includes('视频'))
  assert.ok(!stemPart.includes(' ') && !stemPart.includes('(') && !stemPart.includes(')'))
  assert.equal(digest.length, 8)
  assert.equal(stamp, '1700000000')
  // 扩展名不进 stem
  assert.ok(!stemPart.endsWith('.mp4'))
})

test('thumbCacheName：超长 stem 截到 60 字符；stat 失败时 stamp=0', () => {
  const longStem = '很'.repeat(80)
  const file = path.join(tmpRoot, `${longStem}.mkv`)
  const name = thumbCacheName(file, 1_700_000_000_000)
  const stemPart = name.split('__')[0]
  assert.equal(stemPart.length, 60)

  const missing = path.join(tmpRoot, '不存在的文件.avi')
  const fallback = thumbCacheName(missing)
  assert.ok(/__0\.jpg$/.test(fallback))
})

test('scanVideoFiles：递归收集、跳过点目录与 thumb_cache、扩展名小写命中、按 basename 小写排序', () => {
  const tree = [
    'b 视频.MP4',
    'a 片段.mkv',
    '子目录/c 镜头.avi',
    '子目录/深层/d 镜头.MOV',
    '.hidden/藏起来.mp4',
    'thumb_cache/缓存.mp4',
    '说明.txt',
    '子目录/笔记.srt'
  ]
  for (const rel of tree) {
    const full = path.join(tmpRoot, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, 'x')
  }

  const collected = scanVideoFiles(tmpRoot)
  const rels = collected.map((p) => path.relative(tmpRoot, p))
  assert.deepEqual(rels, [
    'a 片段.mkv',
    'b 视频.MP4',
    path.join('子目录', 'c 镜头.avi'),
    path.join('子目录', '深层', 'd 镜头.MOV')
  ])
})

test('displayName：根目录取 basename；子目录取相对路径（含分隔符）', () => {
  const top = path.join(tmpRoot, 'a.mp4')
  const nested = path.join(tmpRoot, '子目录', 'b.mkv')
  assert.equal(displayName(top, tmpRoot), 'a.mp4')
  assert.equal(displayName(nested, tmpRoot), path.join('子目录', 'b.mkv'))
})

test('probeDurationArgv：ffprobe 参数与 Python 逐字一致（-of csv=p=0）', () => {
  assert.deepEqual(probeDurationArgv('ffprobe.exe', 'D:\\v\\a.mp4'), [
    'ffprobe.exe', '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'csv=p=0',
    'D:\\v\\a.mp4'
  ])
})

test('thumbArgv：seek=0 不带 -ss；seek=5 在前；scale=260:-2；无 -q:v', () => {
  assert.deepEqual(thumbArgv('ffmpeg.exe', 'D:\\v\\a.mp4', 'D:\\t\\a.jpg', 0), [
    'ffmpeg.exe', '-y',
    '-i', 'D:\\v\\a.mp4',
    '-frames:v', '1',
    '-vf', 'scale=260:-2',
    'D:\\t\\a.jpg'
  ])
  assert.deepEqual(thumbArgv('ffmpeg.exe', 'D:\\v\\a.mp4', 'D:\\t\\a.jpg', 5), [
    'ffmpeg.exe', '-y', '-ss', '5',
    '-i', 'D:\\v\\a.mp4',
    '-frames:v', '1',
    '-vf', 'scale=260:-2',
    'D:\\t\\a.jpg'
  ])
})
