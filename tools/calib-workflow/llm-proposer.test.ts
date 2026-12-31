
import test from 'node:test'
import assert from 'node:assert/strict'
import { LlmProposer, extractJsonArray, buildLlmProposePrompt, type ProposeInput } from '../../packages/calib/src/workflow/index'

function input(): ProposeInput {
  return {
    mode: 'bi',
    round: 0,
    feedback: [],
    previousChanges: [],
    chunk: {
      sessionId: 's1',
      chunkId: 'chunk-001',
      mode: 'bi',
      validationToken: 'token',
      glossary: [],
      cues: [
        { cueIndex: 1, timing: '00:00:01,000 --> 00:00:02,000', lines: ['Hello there.', '你好。'] },
        { cueIndex: 2, timing: '00:00:02,000 --> 00:00:03,000', lines: ['只有中文'] }
      ]
    }
  }
}

test('真实 proposer 提示词按行标注 EN/ZH，并要求 JSON 数组', () => {
  const messages = buildLlmProposePrompt(input(), 'rewrite')
  assert.equal(messages.length, 2)
  assert.match(messages[1].content, /EN\(只读\)\[1\]: Hello there\./)
  assert.match(messages[1].content, /ZH\[2\]: 你好。/)
  assert.match(messages[1].content, /"cueIndex"/)
})

test('英文参考行由代码侧硬保护，模型输出带角色前缀也会被清理', async () => {
  const proposer = new LlmProposer({
    complete: async () =>
      JSON.stringify([
        { cueIndex: 1, text: 'EN(只读)[1]: Hello there, translated\nZH[2]: 你好呀。' },
        { cueIndex: 2, text: '只是中文' }
      ])
  })
  const changes = await proposer.propose(input())
  assert.deepEqual(changes, [
    { cueIndex: 1, text: 'Hello there.\n你好呀。' },
    { cueIndex: 2, text: '只是中文' }
  ])
})

test('未改动的 cue 不提交；空数组是合法结果', async () => {
  const proposer = new LlmProposer({
    complete: async () => '[]'
  })
  assert.deepEqual(await proposer.propose(input()), [])
})

test('模型只返回中文行：英文参考行按原位置自动补回', async () => {
  const proposer = new LlmProposer({
    complete: async () => JSON.stringify([{ cueIndex: 1, text: '你好呀。' }])
  })
  const changes = await proposer.propose(input())
  assert.deepEqual(changes, [{ cueIndex: 1, text: 'Hello there.\n你好呀。' }])
})

test('首次 JSON 损坏时重试，第二次采纳', async () => {
  let calls = 0
  const proposer = new LlmProposer({
    complete: async () => {
      calls += 1
      return calls === 1 ? 'not json' : '```json\n[{"cueIndex":2,"text":"只是中文。"}]\n```'
    }
  })
  const changes = await proposer.propose(input())
  assert.equal(calls, 2)
  assert.deepEqual(changes, [{ cueIndex: 2, text: '只是中文。' }])
})

test('不属于本块的 cue 被拒绝，避免越界写入', async () => {
  const proposer = new LlmProposer({
    complete: async () => '[{"cueIndex":99,"text":"越界"}]'
  })
  await assert.rejects(() => proposer.propose(input()), /不属于本块/)
})

test('extractJsonArray 支持代码围栏和前后说明', () => {
  assert.deepEqual(extractJsonArray('说明\n```json\n[{"cueIndex":1,"text":"x"}]\n```\n尾部'), [{ cueIndex: 1, text: 'x' }])
})

test('一校提示词：标注第 1 轮，不带二校约束', () => {
  const messages = buildLlmProposePrompt(input(), 'rewrite')
  assert.match(messages[1].content, /【本轮】第 1 轮 · 一校/)
  assert.doesNotMatch(messages[0].content, /本轮是二校/)
})

test('二校提示词：标注第 2 轮与起点，允许在一校基础上继续校准或回退', () => {
  const secondPass: ProposeInput = {
    ...input(),
    calibRound: 2,
    resumeFrom: 'D:\\原片\\demo\\ep01.zh.calib.srt',
    previousChanges: [{ cueKey: 's1:1', cueIndex: 1, text: '你好。', textHash: 'h1' }]
  }
  const messages = buildLlmProposePrompt(secondPass, 'rewrite')
  assert.match(messages[0].content, /二校参考（R2：一校稿 → 二校稿）/)
  assert.match(messages[0].content, /可以按你的判断修改或回退此前改动/)
  assert.match(messages[0].content, /可逐句参考专名写法/)
  assert.doesNotMatch(messages[0].content, /禁止为了「更好听」重写/)
  assert.match(messages[1].content, /【本轮】第 2 轮 · 二校（R2，起点：D:\\原片\\demo\\ep01\.zh\.calib\.srt）/)
  assert.match(messages[1].content, /【上一轮已保存的改动（仅供参考，可继续修改或回退）】/)
})

test('块内校验重试与校准轮次分开表达，不会把重试说成「第 2 轮」', () => {
  const retry: ProposeInput = { ...input(), round: 1 }
  const messages = buildLlmProposePrompt(retry, 'rewrite')
  assert.match(messages[1].content, /【本轮】第 1 轮/)
  assert.match(messages[1].content, /【块内尝试】第 2 次/)
})
