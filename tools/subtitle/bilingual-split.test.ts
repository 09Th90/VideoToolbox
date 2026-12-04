/**
 * 双语字幕拆分：一条 cue 里同时有原文和译文时，按语种切回「原文 / 译文」两列。
 *
 * 守住的口径：
 *   - 只在两种语种各成一段时拆，同语种多行（折行）原样保留；
 *   - 方向跟目标语言走（译文在上 / 原文在上都能落位）；
 *   - 已有 translated 的条目一律不动。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  scriptOfLine,
  scriptOfTarget,
  splitBilingualCue,
  splitBilingualCues,
  splitBilingualLines
} from '../../apps/desktop/src/shared/subtitle-bilingual'
import type { CueDto } from '../../apps/desktop/src/shared/types'

const cue = (no: number, text: string, translated?: string): CueDto => ({
  no,
  start: '00:00:00,000',
  end: '00:00:01,000',
  text,
  ...(translated ? { translated } : {})
})

test('语种识别：假名 / 谚文 / 汉字 / 拉丁 优先级', () => {
  assert.equal(scriptOfLine('I have been a fan'), 'latin')
  assert.equal(scriptOfLine('我从他们开始做《战双帕弥什》起就是粉丝了'), 'han')
  assert.equal(scriptOfLine('ありがとうございます'), 'kana')
  assert.equal(scriptOfLine('감사합니다'), 'hangul')
  assert.equal(scriptOfLine('——'), 'other')
  // 汉字优先于拉丁：中文里夹英文书名仍算汉字，宁可判成同语种不拆
  assert.equal(scriptOfLine('他们公布了《Burn Nor Blaze》'), 'han')
})

test('目标语言 → 译文语种', () => {
  assert.equal(scriptOfTarget('简体中文'), 'han')
  assert.equal(scriptOfTarget('繁体中文'), 'han')
  assert.equal(scriptOfTarget('英语'), 'latin')
  assert.equal(scriptOfTarget('日语'), 'kana')
  assert.equal(scriptOfTarget('韩语'), 'hangul')
  assert.equal(scriptOfTarget(''), null)
})

test('原文在上：英文在前、中文在后，按目标语言落位', () => {
  const split = splitBilingualLines([
    "I ' ve been a fan of cruel games now since they ' re punishing",
    '我从他们开始做《战双帕弥什》起就是库洛游戏的粉丝了'
  ])
  assert.deepEqual(split, {
    source: "I ' ve been a fan of cruel games now since they ' re punishing",
    translated: '我从他们开始做《战双帕弥什》起就是库洛游戏的粉丝了'
  })

  const fixed = splitBilingualCue(
    cue(1, "I ' ve been a fan\n我从他们开始做起就是粉丝了"),
    '简体中文'
  )
  assert.equal(fixed.text, "I ' ve been a fan")
  assert.equal(fixed.translated, '我从他们开始做起就是粉丝了')
})

test('译文在上：中文在前、英文在后，仍认出英文是原文', () => {
  const fixed = splitBilingualCue(cue(2, '每天都是《战双帕弥什》。\ngray or every day.'), '简体中文')
  assert.equal(fixed.text, 'gray or every day.')
  assert.equal(fixed.translated, '每天都是《战双帕弥什》。')
})

test('目标语言是英语时方向反过来', () => {
  const fixed = splitBilingualCue(cue(3, '你好，世界\nHello world'), '英语')
  assert.equal(fixed.text, '你好，世界')
  assert.equal(fixed.translated, 'Hello world')
})

test('同语种折行不拆', () => {
  assert.equal(
    splitBilingualLines(['This is a long English line that', 'wraps onto the second line.']),
    null
  )
  assert.equal(splitBilingualLines(['这是第一行中文', '这是第二行中文']), null)
  const keep = cue(4, 'This is a long English line that\nwraps onto the second line.')
  assert.equal(splitBilingualCue(keep, '简体中文'), keep)
})

test('已有译文、单行、空行都不动', () => {
  const done = cue(5, 'Hello', '你好')
  assert.equal(splitBilingualCue(done, '简体中文'), done)
  assert.equal(splitBilingualLines(['only one line']), null)
  assert.equal(splitBilingualLines([]), null)
  assert.equal(splitBilingualLines(['', '   ']), null)
})

test('整表拆分返回拆开的条数', () => {
  const cues: CueDto[] = [
    cue(1, 'Hello world\n你好，世界'),
    cue(2, 'Just one english line'),
    cue(3, '每天都是《战双帕弥什》。\ngray or every day.')
  ]
  const { cues: next, split } = splitBilingualCues(cues, '简体中文')
  assert.equal(split, 2)
  assert.equal(next[0]?.text, 'Hello world')
  assert.equal(next[0]?.translated, '你好，世界')
  assert.equal(next[1], cues[1])
  assert.equal(next[2]?.text, 'gray or every day.')
  assert.equal(next[2]?.translated, '每天都是《战双帕弥什》。')
})
