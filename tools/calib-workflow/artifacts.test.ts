// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  nextRoundArtifactPath,
  preferredResumeArtifact,
  readCalibrationChain
} from '../../packages/calib-workflow/src/index'

const DIR = path.join('D:', '原片', 'demo')

test('产物链：原始源是一校起点', () => {
  const chain = readCalibrationChain(path.join(DIR, 'ep01.zh.srt'))
  assert.equal(chain.calibrated, false)
  assert.equal(chain.passes, 0)
  assert.equal(chain.round, 1)
  assert.equal(chain.rootPath, path.join(DIR, 'ep01.zh.srt'))
  assert.equal(nextRoundArtifactPath(path.join(DIR, 'ep01.zh.srt')), path.join(DIR, 'ep01.zh.calib.srt'))
})

test('产物链：一校产物按二校处理，根回到原始源，产物落 .calib2', () => {
  const artifact = path.join(DIR, 'ep01.zh.calib.srt')
  const chain = readCalibrationChain(artifact)
  assert.equal(chain.calibrated, true)
  assert.equal(chain.passes, 1)
  assert.equal(chain.round, 2)
  assert.equal(chain.rootPath, path.join(DIR, 'ep01.zh.srt'))
  assert.deepEqual(chain.markers, ['.calib'])
  assert.equal(nextRoundArtifactPath(artifact), path.join(DIR, 'ep01.zh.calib2.srt'))
})

test('产物链：重复一校留下的 .calib.calib 仍按二校（绝不落到只读的第 3 轮）', () => {
  const artifact = path.join(DIR, 'ep01.zh.calib.calib.srt')
  const chain = readCalibrationChain(artifact)
  assert.equal(chain.passes, 2)
  assert.equal(chain.round, 2)
  assert.equal(chain.rootPath, path.join(DIR, 'ep01.zh.srt'))
  assert.equal(nextRoundArtifactPath(artifact), path.join(DIR, 'ep01.zh.calib2.srt'))
})

test('产物链：去重后缀 / .ai / .r2 同样识别', () => {
  const dedup = readCalibrationChain(path.join(DIR, 'ep01.zh.calib(2).srt'))
  assert.equal(dedup.calibrated, true)
  assert.equal(dedup.rootPath, path.join(DIR, 'ep01.zh.srt'))
  assert.equal(readCalibrationChain(path.join(DIR, 'ep01.zh.r2.srt')).round, 2)
  assert.equal(readCalibrationChain(path.join(DIR, 'ep01.zh.ai.srt')).round, 2)
})

test('产物链：普通文件名不会被吃穿（calib 只在末尾才算标记）', () => {
  const chain = readCalibrationChain(path.join(DIR, 'calib-notes.zh.srt'))
  assert.equal(chain.calibrated, false)
  assert.equal(chain.rootPath, path.join(DIR, 'calib-notes.zh.srt'))
})

test('二校起点优先取真正的一校稿，而不是重复一校的副本', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-chain-'))
  try {
    const root = path.join(temp, 'ep01.zh.srt')
    const first = path.join(temp, 'ep01.zh.calib.srt')
    const second = path.join(temp, 'ep01.zh.calib.calib.srt')
    fs.writeFileSync(root, '1\n00:00:00,000 --> 00:00:01,000\n源\n', 'utf8')
    fs.writeFileSync(first, '1\n00:00:00,000 --> 00:00:01,000\n一校\n', 'utf8')
    fs.writeFileSync(second, '1\n00:00:00,000 --> 00:00:01,000\n被重复一校\n', 'utf8')

    assert.equal(preferredResumeArtifact(second), first)
    assert.equal(preferredResumeArtifact(first), first)
    assert.equal(preferredResumeArtifact(root), undefined)

    fs.rmSync(first)
    assert.equal(preferredResumeArtifact(second), second, '一校稿缺失时退回用户手里的产物')
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
