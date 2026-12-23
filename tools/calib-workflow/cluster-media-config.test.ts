import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  clampCalibClusterConcurrency,
  findCompanionMediaPath,
  parseCalibClusterMembers,
  parseCalibClusterModelSpec,
  resolveCalibClusterModel
} from '../../apps/desktop/src/main/services/calib-cluster-config'

test('集群成员解析：分号/换行分隔、空字段保留为空以便继承全局、role 保留', () => {
  const members = parseCalibClusterMembers(
    'calibrate|DeepSeek-A|||deepseek-a; calibrate|DeepSeek-B|https://b.example/v1||deepseek-b\nreview|Reviewer|https://r.example/v1|sk-r|review-model'
  )
  assert.equal(members.length, 3)
  assert.deepEqual(members[0], { role: 'calibrate', name: 'DeepSeek-A', baseUrl: '', apiKey: '', model: 'deepseek-a' })
  assert.equal(members[1]?.baseUrl, 'https://b.example/v1')
  assert.equal(members[1]?.model, 'deepseek-b')
  assert.equal(members[2]?.role, 'review')
})

test('集群成员解析：省略角色前缀仍按 calibrate，并兼容只填名称的继承成员', () => {
  const members = parseCalibClusterMembers('# comment\nModelA||||\ncalibrate|OnlyName||||')
  assert.equal(members[0]?.role, 'calibrate')
  assert.equal(members[0]?.name, 'ModelA')
  assert.equal(members[0]?.model, '')
  assert.equal(members[1]?.name, 'OnlyName')
})

test('子模型规格：识别五档 $low/$medium/$high/$xhigh/$max，未知后缀按模型名保留', () => {
  assert.deepEqual(parseCalibClusterModelSpec(' deepseek-v4.1-flash-1214$high '), {
    model: 'deepseek-v4.1-flash-1214',
    reasoningEffort: 'high'
  })
  assert.deepEqual(parseCalibClusterModelSpec('model-x$MEDIUM'), {
    model: 'model-x',
    reasoningEffort: 'medium'
  })
  assert.deepEqual(parseCalibClusterModelSpec('model-x$max'), {
    model: 'model-x',
    reasoningEffort: 'max'
  })
  assert.deepEqual(parseCalibClusterModelSpec('model-x$XHIGH'), {
    model: 'model-x',
    reasoningEffort: 'xhigh'
  })
  assert.deepEqual(parseCalibClusterModelSpec('model-x$ultra'), { model: 'model-x$ultra' })
  assert.deepEqual(parseCalibClusterModelSpec('   '), { model: '' })
})

test('子模型优先级：成员模型 > 子模型配置 > 全局模型', () => {
  assert.deepEqual(resolveCalibClusterModel('member-model$low', 'sub-model$high', 'global-model'), {
    model: 'member-model',
    reasoningEffort: 'low',
    source: 'member'
  })
  assert.deepEqual(resolveCalibClusterModel('', 'sub-model$high', 'global-model'), {
    model: 'sub-model',
    reasoningEffort: 'high',
    source: 'subModel'
  })
  assert.deepEqual(resolveCalibClusterModel('', '', 'global-model'), {
    model: 'global-model',
    source: 'global'
  })
})

test('并发上限：0=自动，手动夹取到 1–8', () => {
  assert.equal(clampCalibClusterConcurrency(0), 0)
  assert.equal(clampCalibClusterConcurrency(-2), 0)
  assert.equal(clampCalibClusterConcurrency('abc'), 0)
  assert.equal(clampCalibClusterConcurrency(4.9), 4)
  assert.equal(clampCalibClusterConcurrency(99), 8)
})

test('同目录媒体发现：字幕名带前缀/翻译标记也能匹配到源视频，视频优先于音频', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-media-find-'))
  try {
    const srt = path.join(dir, '【字幕】What Were The BEST Gacha Games of 2026_-谷歌翻译.srt')
    const video = path.join(dir, 'What Were The BEST Gacha Games of 2026？.mp4')
    const audio = path.join(dir, 'What Were The BEST Gacha Games of 2026？.mp3')
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nhello\n')
    fs.writeFileSync(video, 'fake-video')
    fs.writeFileSync(audio, 'fake-audio')
    assert.equal(findCompanionMediaPath(srt), video)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})