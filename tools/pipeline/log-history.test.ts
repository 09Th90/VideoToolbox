import assert from 'node:assert/strict'
import test from 'node:test'
import type { PipelineLogEvent } from '../../apps/desktop/src/shared/contracts/pipeline'
import {
  PIPELINE_LOG_HISTORY_LIMIT,
  createPipelineLogHistory,
  pipelineLogDedupeKey
} from '../../apps/desktop/src/shared/pipeline-log-history'

function event(seq: number, message = `line-${seq}`, ts = '2026-12-22T13:00:00+08:00'): PipelineLogEvent {
  return {
    type: 'pipeline:log',
    seq,
    ts,
    scope: 'pipeline',
    level: 'info',
    message
  }
}

test('日志历史环形缓冲：只保留最近 N 条，快照为副本', () => {
  const history = createPipelineLogHistory(3)
  history.push(event(1))
  history.push(event(2))
  history.push(event(3))
  history.push(event(4))
  assert.equal(history.size(), 3)
  assert.deepEqual(history.snapshot().map((item) => item.seq), [2, 3, 4])

  const copy = history.snapshot()
  copy.pop()
  assert.equal(history.size(), 3, '外部修改快照不能影响主缓冲')
})

test('日志历史默认上限与渲染层对齐', () => {
  assert.equal(PIPELINE_LOG_HISTORY_LIMIT, 300)
  const history = createPipelineLogHistory()
  for (let i = 0; i < 350; i += 1) history.push(event(i))
  assert.equal(history.size(), 300)
  assert.equal(history.snapshot()[0]?.seq, 50)
})

test('快照与实时帧交叠时按 seq|ts|level|message 去重', () => {
  const history = createPipelineLogHistory(10)
  const first = event(1, '正在规划分块…')
  const second = event(2, 'chunk-001 提议完成')
  history.push(first)
  history.push(second)

  // 模拟页面挂载：先收快照 2 条，随后实时帧又把第 2 条重发一次，再追加第 3 条
  const received: PipelineLogEvent[] = []
  const seen = new Set<string>()
  const onLog = (item: PipelineLogEvent): void => {
    const key = pipelineLogDedupeKey(item)
    if (seen.has(key)) return
    seen.add(key)
    received.push(item)
  }
  for (const item of history.snapshot()) onLog(item)
  const secondLive = event(2, 'chunk-001 提议完成')
  onLog(secondLive)
  const third = event(3, 'chunk-001 提交')
  history.push(third)
  onLog(third)

  assert.deepEqual(received.map((item) => item.seq), [1, 2, 3])
})

test('去重键区分不同 daemon 重启周期（同 seq 不同 ts）', () => {
  const a = event(1, 'stage', '2026-12-22T13:00:00+08:00')
  const b = event(1, 'stage', '2026-12-22T13:05:00+08:00')
  assert.notEqual(pipelineLogDedupeKey(a), pipelineLogDedupeKey(b))
  assert.equal(pipelineLogDedupeKey(a), pipelineLogDedupeKey({ ...a }))
})