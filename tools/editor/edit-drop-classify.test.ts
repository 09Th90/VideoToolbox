// @version 4.26.0

/**
 * 编辑页拖入路径分类（classifyDroppedPath）回归。
 * 运行：node --import tsx --test tools/editor/edit-drop-classify.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { classifyDroppedPath } from '../../apps/desktop/src/renderer/src/features/edit/model'

test('classifyDroppedPath：视频 / 字幕 / 弹幕 JSON / 其它按扩展名分类（大小写不敏感）', () => {
  assert.equal(classifyDroppedPath('D:/vid/clip.MP4'), 'video')
  assert.equal(classifyDroppedPath('D:/vid/clip.mkv'), 'video')
  assert.equal(classifyDroppedPath('D:/vid/clip.webm'), 'video')
  assert.equal(classifyDroppedPath('D:/sub/a.srt'), 'subtitle')
  assert.equal(classifyDroppedPath('D:/sub/a.ASS'), 'subtitle')
  assert.equal(classifyDroppedPath('D:/sub/a.txt'), 'subtitle')
  assert.equal(classifyDroppedPath('D:/弹幕/弹幕.json'), 'danmaku')
  assert.equal(classifyDroppedPath('D:/弹幕/弹幕.JSONL'), 'danmaku')
  assert.equal(classifyDroppedPath('D:/x/readme.md'), 'other')
  assert.equal(classifyDroppedPath(''), 'other')
  assert.equal(classifyDroppedPath('  D:/弹幕/带空格.json  '), 'danmaku')
})