/**
 * 批量字幕扫描：收 .srt/.vtt/.ass/.ssa/.json、递归排序、跳过派生/已有译文、去重与上限。
 * 直跑：node --import tsx --test tools/subtitle/translate-batch-scan.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { collectSubtitleSources } from '../../apps/desktop/src/main/services/subtitle-scan'

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-batch-scan-'))

function makeDir(name: string): string {
  const dir = path.join(ROOT, name)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function write(file: string, body = '1\n00:00:00,000 --> 00:00:01,000\nhello\n'): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body, 'utf8')
  return file
}

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true })
})

test('目录递归 + 自然排序 + 收五种字幕格式', async () => {
  const dir = makeDir('basic')
  write(path.join(dir, '第10集.srt'))
  write(path.join(dir, '第2集.SRT'))
  write(path.join(dir, 'notes.txt'), 'not subtitle')
  write(path.join(dir, 'sub', '第1集.srt'))
  write(path.join(dir, 'sub', 'other.ass'), '[Script Info]')
  write(path.join(dir, 'sub', 'clip.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n')

  const result = await collectSubtitleSources({ paths: [dir], target: '简体中文' })

  assert.equal(result.error, undefined)
  assert.equal(result.truncated, false)
  assert.deepEqual(
    result.files.map((item) => path.relative(dir, item.src).replace(/\\/g, '/')),
    ['第2集.SRT', '第10集.srt', 'sub/第1集.srt', 'sub/clip.vtt', 'sub/other.ass']
  )
  assert.equal(result.ignored, 1)
  assert.equal(result.totalCandidates, 5)
})

test('已有译文与派生文件不重复翻译', async () => {
  const dir = makeDir('derived')
  write(path.join(dir, 'a.srt'))
  write(path.join(dir, 'a.zh.srt'))
  write(path.join(dir, 'b.srt'))
  write(path.join(dir, 'b.bilingual.srt'))
  write(path.join(dir, 'c.srt'))
  write(path.join(dir, 'c.calib.srt'))

  const result = await collectSubtitleSources({ paths: [dir], target: '简体中文' })

  assert.deepEqual(result.files.map((item) => path.basename(item.src)), ['b.srt', 'c.srt'])
  assert.deepEqual(result.skipped.map((item) => item.reason), ['已有译文：a.zh.srt'])
})

test('显式 .ass/.vtt/.ssa/.json 放行，未知扩展名跳过', async () => {
  const dir = makeDir('explicit')
  const ass = write(path.join(dir, 'x.ass'), '[Script Info]')
  const vtt = write(path.join(dir, 'x.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n')
  const ssa = write(path.join(dir, 'x.ssa'), '[Script Info]')
  const json = write(path.join(dir, 'x.json'), '{}')
  const txt = write(path.join(dir, 'x.txt'), 'not subtitle')

  const result = await collectSubtitleSources({ paths: [ass, vtt, ssa, json, txt], target: '简体中文' })

  assert.equal(result.files.length, 4)
  assert.deepEqual(result.skipped.map((item) => item.reason), [
    '不是支持的字幕文件（支持 .srt / .vtt / .ass / .ssa / .json）'
  ])
})

test('空文件跳过，重复路径只保留一个', async () => {
  const dir = makeDir('empty')
  const empty = write(path.join(dir, 'empty.srt'), '')
  const ok = write(path.join(dir, 'ok.srt'))

  const result = await collectSubtitleSources({ paths: [empty, ok, ok], target: '简体中文' })

  assert.deepEqual(result.files.map((item) => item.src), [ok])
  assert.deepEqual(result.skipped.map((item) => item.reason), ['空文件'])
})

test('超过上限整批标记 truncated', async () => {
  const dir = makeDir('limit')
  write(path.join(dir, 'a.srt'))
  write(path.join(dir, 'b.srt'))
  write(path.join(dir, 'c.srt'))

  const result = await collectSubtitleSources({ paths: [dir], target: '简体中文', maxFiles: 2 })

  assert.equal(result.truncated, true)
  assert.equal(result.files.length + result.skipped.length, 2)
})

test('隐藏目录/node_modules 被忽略', async () => {
  const dir = makeDir('ignored')
  write(path.join(dir, '.hidden', 'a.srt'))
  write(path.join(dir, 'node_modules', 'b.srt'))
  write(path.join(dir, 'visible.srt'))

  const result = await collectSubtitleSources({ paths: [dir], target: '简体中文' })

  assert.deepEqual(result.files.map((item) => path.basename(item.src)), ['visible.srt'])
  assert.ok(result.ignored >= 2)
})

test('取消信号让扫描提前结束', async () => {
  const dir = makeDir('cancel')
  write(path.join(dir, 'a.srt'))
  const controller = new AbortController()
  controller.abort()

  const result = await collectSubtitleSources({
    paths: [dir],
    target: '简体中文',
    signal: controller.signal
  })

  assert.equal(result.canceled, true)
  assert.equal(result.files.length, 0)
})

test('盘符根目录拒绝', async () => {
  if (process.platform !== 'win32') return
  const root = path.parse(process.cwd()).root
  const result = await collectSubtitleSources({ paths: [root], target: '简体中文' })
  assert.match(result.error || '', /盘符根目录/)
})
