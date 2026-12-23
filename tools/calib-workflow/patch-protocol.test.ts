import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LlmProposerError,
  extractJsonPayload,
  isEnglishLine,
  normalizePatchPayload,
  type ProposeInput
} from '../../packages/calib/src/workflow/index'

/** 极简 Diff 协议：{"checked":n,"changes":[[cueIndex,"改后的中文行"]]} 的解析与本地无损拼装。 */

function input(): ProposeInput {
  return {
    mode: 'fix',
    round: 0,
    feedback: [],
    previousChanges: [],
    chunk: {
      sessionId: 's1',
      chunkId: 'chunk-001',
      mode: 'fix',
      validationToken: 'token',
      glossary: [],
      cues: [
        { cueIndex: 1, timing: '00:00:01,000 --> 00:00:03,000', lines: ['Hello there.', '你好。'] },
        { cueIndex: 2, timing: '00:00:03,000 --> 00:00:05,000', lines: ['>> 第一行', '第二行'] },
        { cueIndex: 3, timing: '00:00:05,000 --> 00:00:07,000', lines: ['[音乐] 只有中文'] }
      ]
    }
  }
}

test('对象封装 + 二元组：只回中文行，英文行按原行号回填', () => {
  const raw = JSON.stringify({ checked: 3, changes: [[1, '你好呀。']] })
  const result = normalizePatchPayload(input(), raw)
  assert.equal(result.checked, 3)
  assert.deepEqual(result.changes, [{ cueIndex: 1, text: 'Hello there.\n你好呀。' }])
})

test('多行中文用 \\n 分隔：说话人前缀与方括号标记按原行号保护', () => {
  const raw = JSON.stringify({
    checked: 3,
    changes: [
      [2, '第一行改了\n第二行'],
      [3, '[音乐] 还是中文']
    ]
  })
  const result = normalizePatchPayload(input(), raw)
  assert.deepEqual(result.changes, [
    { cueIndex: 2, text: '>> 第一行改了\n第二行' },
    { cueIndex: 3, text: '[音乐] 还是中文' }
  ])
})

test('无改动：changes 为空数组，checked 保留', () => {
  const result = normalizePatchPayload(input(), '{"checked":3,"changes":[]}')
  assert.deepEqual(result.changes, [])
  assert.equal(result.checked, 3)
})

test('兼容旧格式 [{cueIndex,text}] 与裸数组/代码围栏', () => {
  const legacy = normalizePatchPayload(input(), '```json\n[{"cueIndex":1,"text":"你好呀。"}]\n```')
  assert.deepEqual(legacy.changes, [{ cueIndex: 1, text: 'Hello there.\n你好呀。' }])
  const bare = normalizePatchPayload(input(), '[[3,"[音乐] 新中文"]]')
  assert.deepEqual(bare.changes, [{ cueIndex: 3, text: '[音乐] 新中文' }])
  assert.equal(bare.checked, undefined)
})

test('越界且无法换算为局部序号的 cue 硬失败，不静默丢弃', () => {
  assert.throws(
    () => normalizePatchPayload(input(), '{"checked":3,"changes":[[99,"越界"],[1,"你好呀。"]]}'),
    /不属于本块/
  )
  assert.throws(() => normalizePatchPayload(input(), '{"checked":3,"changes":[[99,"越界"]]}'), LlmProposerError)
  assert.throws(() => normalizePatchPayload(input(), '{"checked":3,"changes":[[0,"零号"]]}'), /不属于本块/)
})

test('模型把块内第几条当 cueIndex 时，按块顺序无损换算回全片 #N', () => {
  const blockInput: ProposeInput = {
    ...input(),
    chunk: {
      ...input().chunk,
      chunkId: 'chunk-004',
      cues: Array.from({ length: 100 }, (_, offset) => ({
        cueIndex: 300 + offset,
        timing: `00:${String(offset).padStart(2, '0')}:00,000 --> 00:${String(offset).padStart(2, '0')}:01,000`,
        lines: [`原句 ${300 + offset}`]
      }))
    }
  }
  const result = normalizePatchPayload(blockInput, '{"checked":100,"changes":[[12,"第 12 条改文"]]}')
  assert.deepEqual(result.changes, [{ cueIndex: 311, text: '第 12 条改文' }])
  assert.deepEqual(result.remappedLocalIndexes, [{ from: 12, to: 311 }])

  const mixed = normalizePatchPayload(blockInput, '{"checked":100,"changes":[[305,"全局编号改动"],[51,"局部编号改动"]]}')
  assert.deepEqual(mixed.changes, [
    { cueIndex: 305, text: '全局编号改动' },
    { cueIndex: 350, text: '局部编号改动' }
  ])
  assert.deepEqual(mixed.remappedLocalIndexes, [{ from: 51, to: 350 }])
})

test('格式非法时抛 LlmProposerError', () => {
  assert.throws(() => normalizePatchPayload(input(), ''), LlmProposerError)
  assert.throws(() => normalizePatchPayload(input(), 'not json'), LlmProposerError)
  assert.throws(() => normalizePatchPayload(input(), '{"checked":3}'), /changes/)
  assert.throws(() => normalizePatchPayload(input(), '{"checked":3,"changes":"x"}'), /数组/)
  assert.throws(() => normalizePatchPayload(input(), '{"checked":3,"changes":[[1]]}'), /二元组/)
  assert.throws(() => normalizePatchPayload(input(), '{"checked":3,"changes":[[1,""]]}'), /text 为空/)
})

test('extractJsonPayload 能取对象也能取数组，忽略前后说明', () => {
  assert.deepEqual(extractJsonPayload('好的：\n{"checked":1,"changes":[]}\n完成'), { checked: 1, changes: [] })
  assert.deepEqual(extractJsonPayload('说明\n[1, "x"]'), [1, 'x'])
  assert.throws(() => extractJsonPayload('{"checked":1'), /未闭合/)
})

test('纯拉丁中文行（专名 + 中文标点）不算英文参考行：只回中文行也能按原行数回填', () => {
  // 实测 chunk-131：源行 ['Wooling.', 'Wooling。'] 被误判成两行英文参考，模型只回中文行时
  // preserveEnglishLines 找不到中文行位置 → 1 行 → MCP 硬拒「行数变化 2 → 1」。
  assert.equal(isEnglishLine('Wooling.'), true)
  assert.equal(isEnglishLine('Wooling。'), false)
  assert.equal(isEnglishLine('Endman？'), false)
  assert.equal(isEnglishLine('>> Ascend。'), false)
  assert.equal(isEnglishLine('Light》。'), false)
  assert.equal(isEnglishLine('>> Vicky，'), false)
  assert.equal(isEnglishLine('Hello there. How are you?'), true)

  const woolingInput: ProposeInput = {
    ...input(),
    chunk: {
      ...input().chunk,
      cues: [
        { cueIndex: 5112, timing: '05:00:34,718 --> 05:00:36,400', lines: ['Wooling.', 'Wooling。'] },
        { cueIndex: 5117, timing: '05:00:57,440 --> 05:01:00,600', lines: ['of Wing.', 'Wing。'] }
      ]
    }
  }
  const result = normalizePatchPayload(
    woolingInput,
    JSON.stringify({
      checked: 2,
      changes: [
        [5112, 'Wooling 的一部分。'],
        [5117, 'Wing 缺失的那一半。']
      ]
    })
  )
  assert.deepEqual(result.changes, [
    { cueIndex: 5112, text: 'Wooling.\nWooling 的一部分。' },
    { cueIndex: 5117, text: 'of Wing.\nWing 缺失的那一半。' }
  ])
})