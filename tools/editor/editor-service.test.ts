
/**
 * Python editor-service 适配层测试（纯 Node / fake runner，不依赖真实 Python）。
 * P1 的 Python 入口（src/features/_editor_cli.py）并行在建，本测试全部走注入 runner。
 *
 * 覆盖（Round7/P2 验收）：
 * 1. 冻结常量：load/save/transform 30s、waveform 0（idle 180s / 32 MiB / 入口环境变量）；
 * 2. 信封校验负例：requestId / op / version 回显、ok 与 status / error / result 一致性、
 *    partial 出现即违约（编辑 op 无 partial）、32 MiB 超限绝不解析截断 JSON；
 * 3. 错误码透传：load-failed / save-failed / invalid-cues / boundary-too-short / waveform-failed
 *    + 本地 invalid-request（不发请求）；
 * 4. transform action 逐字下发 + 12 种 action 映射抽查（shift / stats / render-ass / 空转成功口径）；
 * 5. waveform 无音轨成功口径：hasAudio:false + peaks:[] + sampleCount:0 → ok:true（no-audio 不是错误码）；
 * 6. save params 必填化：meta 只含 newline/hasBom、speakerMode 缺省 merged、persistStyle 缺省 false、
 *    style 仅在提供时下发；
 * 7. deps 注入：stderr NDJSON（log / progress，scope 固定 edit、seq 严格递增、requestId 匹配）、
 *    requestId 注入。
 *
 * 运行：node --import tsx --test tools/editor/editor-service.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  EDITOR_IDLE_TIMEOUT_MS,
  EDITOR_LOG_SCOPE,
  EDITOR_MAX_STDOUT_BYTES,
  EDITOR_OP_TIMEOUT_MS,
  EDITOR_SERVICE_ENTRY_ENV,
  editorLoad,
  editorSave,
  editorTransform,
  editorWaveform,
  type EditorServiceCall
} from '../../apps/desktop/src/main/services/editor-python'
import type {
  AssStyle,
  EditorCue,
  EditorSaveOptions,
  EditorTransformOptions,
  EditorWaveformOptions,
  LogLevel,
  LogScope
} from '../../shared/types'
import type { PythonCliOutcome } from '../../apps/desktop/src/main/services/python-cli'

function outcome(partial: Partial<PythonCliOutcome> = {}): PythonCliOutcome {
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 5, ...partial }
}

function envelopeOut(call: EditorServiceCall, body: Record<string, unknown>): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: true,
      status: 'ok',
      error: null,
      result: body
    })
  })
}

function failureOut(
  call: EditorServiceCall,
  status: 'failed' | 'timeout',
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): PythonCliOutcome {
  return outcome({
    stdout: JSON.stringify({
      version: '1.0.0',
      requestId: call.request.requestId,
      op: call.request.op,
      ok: false,
      status,
      error: { code, message, detail: null, retryable: false, ...extra },
      result: null
    })
  })
}

/** 录制 stdin 请求并回放给定的响应。 */
function fakeRunner(response: (call: EditorServiceCall) => PythonCliOutcome): {
  runner: (call: EditorServiceCall) => Promise<PythonCliOutcome>
  calls: EditorServiceCall[]
} {
  const calls: EditorServiceCall[] = []
  const runner = async (call: EditorServiceCall): Promise<PythonCliOutcome> => {
    calls.push(call)
    return response(call)
  }
  return { runner, calls }
}

interface LogLine {
  scope: LogScope
  text: string
  level: LogLevel
}

function logDeps(): {
  onLog: (scope: LogScope, text: string, level: LogLevel) => void
  onProgress: (scope: LogScope, label: string, pct: number) => void
  logs: LogLine[]
  progresses: Array<{ scope: LogScope; label: string; pct: number }>
} {
  const logs: LogLine[] = []
  const progresses: Array<{ scope: LogScope; label: string; pct: number }> = []
  return {
    onLog: (scope, text, level) => logs.push({ scope, text, level }),
    onProgress: (scope, label, pct) => progresses.push({ scope, label, pct }),
    logs,
    progresses
  }
}

function cue(startMs: number, endMs: number, text: string, speaker = ''): EditorCue {
  return { startMs, endMs, text, speaker }
}

const STYLE: AssStyle = {
  font: 'Microsoft YaHei',
  size: 46,
  color: '#FFFFFF',
  outline_color: '#000000',
  outline: 2,
  shadow: 0,
  bold: false,
  italic: false,
  underline: false,
  strikeout: false,
  alignment: 2,
  margin_v: 40,
  margin_l: 10,
  margin_r: 10,
  scale_x: 100,
  scale_y: 100,
  spacing: 0,
  border_style: 1,
  back_color: '#000000',
  pos_x: null,
  pos_y: null
}

/* ------------------------------------------------------------------ *
 * 1. 冻结常量
 * ------------------------------------------------------------------ */

test('冻结常量：load/save/transform 30s、waveform 0、idle 180s、32 MiB、入口环境变量', () => {
  assert.equal(EDITOR_OP_TIMEOUT_MS.load, 30_000)
  assert.equal(EDITOR_OP_TIMEOUT_MS.save, 30_000)
  assert.equal(EDITOR_OP_TIMEOUT_MS.transform, 30_000)
  assert.equal(EDITOR_OP_TIMEOUT_MS.waveform, 0, 'waveform 无硬截止（600s 看门狗在 Python 侧）')
  assert.equal(EDITOR_IDLE_TIMEOUT_MS, 180_000)
  assert.equal(EDITOR_MAX_STDOUT_BYTES, 32 * 1024 * 1024)
  assert.equal(EDITOR_SERVICE_ENTRY_ENV, 'VT_EDITOR_SERVICE_ENTRY')
  assert.equal(EDITOR_LOG_SCOPE, 'edit', '编辑 4 op 事件 scope 固定 edit（ADR D11）')
})

/* ------------------------------------------------------------------ *
 * 2. editor.load
 * ------------------------------------------------------------------ */

const LOAD_BODY = {
  cues: [
    { startMs: 1000, endMs: 4000, text: '第一句' },
    { startMs: 5000, endMs: 8000, text: '小明：第二句', speaker: '小明' },
    { startMs: 5000, endMs: 4000, text: '倒挂句合法' }
  ],
  meta: { encoding: 'utf-8', newline: '\r\n', hasBom: false, path: 'D:\\素材\\ep01.srt', skippedLines: 3 },
  style: STYLE,
  stats: { nCues: 3, totalChars: 14, overlaps: 0, tooShort: 0 }
}

test('editorLoad：成功逐字段还原；speaker 缺省归一空串；stdin op/params 与超时口径正确', async () => {
  const { runner, calls } = fakeRunner((call) => envelopeOut(call, LOAD_BODY))
  const deps = logDeps()
  const result = await editorLoad('D:\\素材\\ep01.srt', { runner, ...deps })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.status, 'ok')
  assert.equal(result.error, null)
  assert.deepEqual(result.meta, LOAD_BODY.meta)
  assert.deepEqual(result.style, STYLE)
  assert.deepEqual(result.stats, LOAD_BODY.stats)
  assert.equal(result.cues.length, 3)
  assert.deepEqual(result.cues[0], cue(1000, 4000, '第一句'), 'speaker 缺省必须归一为空串')
  assert.deepEqual(result.cues[1], cue(5000, 8000, '小明：第二句', '小明'))
  assert.deepEqual(result.cues[2], cue(5000, 4000, '倒挂句合法'), 'endMs < startMs 合法（clamp-zero 口径）')

  assert.equal(calls.length, 1)
  const call = calls[0]
  assert.equal(call.request.version, '1.0.0')
  assert.equal(call.request.op, 'editor.load')
  assert.deepEqual(call.request.params, { file: 'D:\\素材\\ep01.srt' })
  assert.equal(call.timeoutMs, EDITOR_OP_TIMEOUT_MS.load, 'load 必须有 30s 硬超时')
  assert.equal(call.idleTimeoutMs, EDITOR_IDLE_TIMEOUT_MS)
  assert.equal(call.maxStdoutBytes, EDITOR_MAX_STDOUT_BYTES)
  assert.ok(deps.logs.every((line) => line.scope === 'edit'), '所有事件 scope 必须是 edit')
  assert.ok(deps.logs.some((line) => line.level === 'ok' && /载入 3 条/.test(line.text)))
})

test('editorLoad：空路径 invalid-request 不触 runner；load-failed / timeout 透传', async () => {
  const { runner, calls } = fakeRunner(() => outcome({ stdout: 'never' }))
  const empty = await editorLoad('   ', { runner })
  assert.deepEqual(empty, {
    ok: false,
    status: 'failed',
    error: {
      code: 'invalid-request',
      message: '请先选择要编辑的字幕文件。',
      detail: null,
      retryable: false
    }
  })
  assert.equal(calls.length, 0, '本地校验失败不得发起进程调用')

  const failed = fakeRunner((call) => failureOut(call, 'failed', 'load-failed', '读取或解析字幕文件失败。', { detail: '第 12 行时间码格式非法' }))
  const failResult = await editorLoad('D:\\素材\\bad.srt', { runner: failed.runner })
  assert.equal(failResult.ok, false)
  if (!failResult.ok) {
    assert.equal(failResult.status, 'failed')
    assert.equal(failResult.error.code, 'load-failed')
    assert.equal(failResult.error.retryable, false)
    assert.equal(failResult.error.detail, '第 12 行时间码格式非法')
  }

  const timed = fakeRunner((call) => failureOut(call, 'timeout', 'timeout', '编辑服务超时，已终止进程树。', { retryable: true }))
  const timeoutResult = await editorLoad('D:\\素材\\slow.srt', { runner: timed.runner })
  assert.equal(timeoutResult.ok, false)
  if (!timeoutResult.ok) {
    assert.equal(timeoutResult.status, 'timeout')
    assert.equal(timeoutResult.error.code, 'timeout')
    assert.equal(timeoutResult.error.retryable, true)
  }
})

/* ------------------------------------------------------------------ *
 * 3. 信封校验负例
 * ------------------------------------------------------------------ */

test('信封校验负例：requestId / op / version 不回显、ok 与 status / error / result 不一致、partial → internal', async () => {
  const badPayloads: Array<Record<string, unknown>> = [
    { version: '1.0.0', requestId: 'other', op: 'editor.load', ok: true, status: 'ok', error: null, result: LOAD_BODY },
    { version: '1.0.0', requestId: 'x', op: 'editor.save', ok: true, status: 'ok', error: null, result: LOAD_BODY },
    { version: '2.0.0', requestId: 'x', op: 'editor.load', ok: true, status: 'ok', error: null, result: LOAD_BODY },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: true, status: 'partial', error: null, result: LOAD_BODY },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: true, status: 'ok', error: { code: 'x', message: 'y' }, result: LOAD_BODY },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: true, status: 'ok', error: null, result: null },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: false, status: 'ok', error: null, result: null },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: false, status: 'failed', error: null, result: null },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: false, status: 'failed', error: { code: 'x' }, result: null },
    { version: '1.0.0', requestId: 'x', op: 'editor.load', ok: false, status: 'canceled', error: { code: 'internal', message: 'x' }, result: null }
  ]

  for (const [index, payload] of badPayloads.entries()) {
    const { runner } = fakeRunner(() => outcome({ stdout: JSON.stringify(payload) }))
    const result = await editorLoad('D:\\素材\\ep01.srt', { runner })
    assert.equal(result.ok, false, `负例 ${index} 应失败`)
    if (!result.ok) {
      assert.equal(result.error.code, 'internal', `负例 ${index} 应映射 internal`)
      assert.match(result.error.message, /不符合 1.0.0 契约/)
    }
  }

  const notJson = fakeRunner(() => outcome({ stdout: 'truncated-json {' }))
  const result = await editorLoad('D:\\素材\\ep01.srt', { runner: notJson.runner })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'internal')

  const empty = fakeRunner(() => outcome({ code: 1, stdout: '' }))
  const noStdout = await editorLoad('D:\\素材\\ep01.srt', { runner: empty.runner })
  assert.equal(noStdout.ok, false)
  if (!noStdout.ok) assert.match(noStdout.error.message, /未返回响应/)
})

test('32 MiB 超限：stdoutLimitHit → response-too-large，绝不解析截断 JSON', async () => {
  const envelope = JSON.stringify({
    version: '1.0.0',
    requestId: 'x',
    op: 'editor.load',
    ok: true,
    status: 'ok',
    error: null,
    result: LOAD_BODY
  })
  const { runner } = fakeRunner(() => outcome({ stdout: envelope, stdoutLimitHit: true }))
  const result = await editorLoad('D:\\素材\\ep01.srt', { runner })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.code, 'response-too-large')
    assert.match(result.error.message, /32 MiB/)
  }
})

/* ------------------------------------------------------------------ *
 * 4. editor.save
 * ------------------------------------------------------------------ */

test('editorSave：params 必填化（meta 只含 newline/hasBom、speakerMode/persistStyle 缺省、style 仅显式下发）', async () => {
  const body = {
    files: [{ path: 'D:\\素材\\ep01.srt', bytes: 118, nCues: 2 }],
    bakCreated: true
  }
  const { runner, calls } = fakeRunner((call) => envelopeOut(call, body))
  const options: EditorSaveOptions = {
    file: 'D:\\素材\\ep01.srt',
    cues: [cue(1000, 4000, '第一句'), cue(5000, 8000, '第二句', '小明')],
    meta: { newline: '\r\n', hasBom: false },
    mode: 'save'
  }
  const result = await editorSave(options, { runner })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.files, body.files)
  assert.equal(result.bakCreated, true)
  assert.equal(result.error, null)

  const params = calls[0].request.params as Record<string, unknown>
  assert.equal(params.file, 'D:\\素材\\ep01.srt')
  assert.deepEqual(params.meta, { newline: '\r\n', hasBom: false }, 'save meta 只允许 newline / hasBom')
  assert.equal(params.mode, 'save')
  assert.equal(params.speakerMode, 'merged', 'speakerMode 缺省 merged')
  assert.equal(params.persistStyle, false, 'persistStyle 缺省 false')
  assert.equal('style' in params, false, '未提供 style 时不得下发 null')

  // 显式 style + export-ass + split：逐字下发。
  const exportOptions: EditorSaveOptions = {
    file: 'D:\\素材\\split_dir',
    cues: [cue(1000, 4000, '第一句', '小明')],
    meta: { newline: '\n', hasBom: true },
    mode: 'export-srt',
    speakerMode: 'split',
    style: STYLE,
    persistStyle: true
  }
  const { runner: runner2, calls: calls2 } = fakeRunner((call) => envelopeOut(call, {
    files: [
      { path: 'D:\\素材\\split_dir\\ep01-说话人1.srt', bytes: 60, nCues: 1 },
      { path: 'D:\\素材\\split_dir\\ep01-无归属.srt', bytes: 0, nCues: 0 }
    ],
    bakCreated: false
  }))
  await editorSave(exportOptions, { runner: runner2 })
  const params2 = calls2[0].request.params as Record<string, unknown>
  assert.equal(params2.speakerMode, 'split')
  assert.deepEqual(params2.style, STYLE)
  assert.equal(params2.persistStyle, true)
})

test('editorSave：save-failed 透传；空 files / 缺 bakCreated → internal；空路径本地拒绝', async () => {
  const failed = fakeRunner((call) => failureOut(call, 'failed', 'save-failed', '写出字幕文件失败。', { retryable: true }))
  const failResult = await editorSave(
    { file: 'D:\\素材\\ro.srt', cues: [], meta: { newline: '\n', hasBom: false }, mode: 'save' },
    { runner: failed.runner }
  )
  assert.equal(failResult.ok, false)
  if (!failResult.ok) {
    assert.equal(failResult.error.code, 'save-failed')
    assert.equal(failResult.error.retryable, true)
  }

  const emptyFiles = fakeRunner((call) => envelopeOut(call, { files: [], bakCreated: false }))
  const emptyResult = await editorSave(
    { file: 'D:\\素材\\ep01.srt', cues: [], meta: { newline: '\n', hasBom: false }, mode: 'save' },
    { runner: emptyFiles.runner }
  )
  assert.equal(emptyResult.ok, false)
  if (!emptyResult.ok) {
    assert.equal(emptyResult.error.code, 'internal')
    assert.match(emptyResult.error.message, /files 为空/)
  }

  const noBak = fakeRunner((call) => envelopeOut(call, { files: [{ path: 'D:\\x.srt', bytes: 1, nCues: 1 }] }))
  const bakResult = await editorSave(
    { file: 'D:\\素材\\ep01.srt', cues: [], meta: { newline: '\n', hasBom: false }, mode: 'save' },
    { runner: noBak.runner }
  )
  assert.equal(bakResult.ok, false)
  if (!bakResult.ok) assert.match(bakResult.error.message, /bakCreated/)

  const { runner, calls } = fakeRunner(() => outcome({ stdout: 'never' }))
  const invalid = await editorSave(
    { file: '', cues: [], meta: { newline: '\n', hasBom: false }, mode: 'save' },
    { runner }
  )
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'invalid-request')
  assert.equal(calls.length, 0)
})

/* ------------------------------------------------------------------ *
 * 5. editor.transform
 * ------------------------------------------------------------------ */

test('editorTransform：action 逐字下发；shift 成功映射 cues/changed/label', async () => {
  const action = { type: 'shift', indices: [1], deltaMs: 500, keepOrder: true } as const
  const { runner, calls } = fakeRunner((call) =>
    envelopeOut(call, {
      cues: [cue(1000, 4000, '第一句'), cue(5500, 8500, '第二句', '小明')],
      changed: true,
      label: '平移'
    })
  )
  const options: EditorTransformOptions = {
    cues: [cue(1000, 4000, '第一句'), cue(5000, 8000, '第二句', '小明')],
    action
  }
  const deps = logDeps()
  const result = await editorTransform(options, { runner, ...deps })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.cues, [cue(1000, 4000, '第一句'), cue(5500, 8500, '第二句', '小明')])
  assert.equal(result.changed, true)
  assert.equal(result.label, '平移')
  assert.equal(result.error, null)
  assert.equal(result.extra, undefined)

  const params = calls[0].request.params as Record<string, unknown>
  assert.deepEqual(params.action, action, 'action 必须逐字下发（判别联合）')
  assert.equal(calls[0].timeoutMs, EDITOR_OP_TIMEOUT_MS.transform)
  assert.ok(deps.logs.every((line) => line.scope === 'edit'))
})

test('editorTransform：12 种 action 均按 type 透传（抽查 stats / render-ass / set-boundary / insert extra）', async () => {
  const cases: Array<{ action: Record<string, unknown>; body: Record<string, unknown> }> = [
    {
      action: { type: 'set-boundary', index: 0, which: 'end', ms: 4500 },
      body: { cues: [cue(1000, 4500, '第一句')], changed: true, label: '改终点' }
    },
    {
      action: { type: 'split', index: 0, atMs: 2500, minDurMs: 40 },
      body: { cues: [cue(1000, 2500, '前半'), cue(2500, 4000, '后半')], changed: true, label: '切分' }
    },
    {
      action: { type: 'merge', indices: [0, 1], sep: ' ' },
      body: { cues: [cue(1000, 8000, '第一句 第二句')], changed: true, label: '合并' }
    },
    {
      action: { type: 'delete', indices: [0] },
      body: { cues: [], changed: true, label: '删除' }
    },
    {
      action: { type: 'insert', atMs: 9000, durationMs: 1500, text: '新插入的一句' },
      body: { cues: [cue(1000, 4000, '第一句'), cue(9000, 10500, '新插入的一句')], changed: true, label: '插入', extra: { index: 1 } }
    },
    {
      action: { type: 'fix-overlaps', gapMs: 1 },
      body: { cues: [cue(1000, 3799, '第一句'), cue(3800, 8000, '第二句')], changed: true, label: '修复重叠', extra: { fixed: 1 } }
    },
    {
      action: { type: 'clamp-zero' },
      body: { cues: [cue(5000, 5040, '零长句')], changed: true, label: '清理零时长', extra: { fixed: 1 } }
    },
    {
      action: { type: 'renumber' },
      body: { cues: [cue(1000, 4000, '第一句')], changed: true, label: '重新编号', extra: { fixed: 1 } }
    },
    {
      action: { type: 'stats' },
      body: {
        cues: [cue(1000, 4000, '第一句'), cue(5000, 8000, '第二句', '小明')],
        changed: false,
        label: '统计',
        extra: { stats: { nCues: 2, totalChars: 6, overlaps: 0, tooShort: 0 } }
      }
    },
    {
      action: { type: 'render-ass', style: STYLE, playRes: [1920, 1080] },
      body: { cues: [cue(1000, 4000, '第一句')], changed: false, label: '渲染 ASS', extra: { ass: '[Script Info]\n; preview' } }
    },
    {
      action: { type: 'shift-all', deltaMs: -250 },
      body: { cues: [cue(750, 3750, '第一句')], changed: true, label: '整体平移' }
    }
  ]

  for (const [index, item] of cases.entries()) {
    const { runner, calls } = fakeRunner((call) => envelopeOut(call, item.body))
    const result = await editorTransform({ cues: [cue(1000, 4000, '第一句'), cue(5000, 8000, '第二句', '小明')], action: item.action as EditorTransformOptions['action'] }, { runner })
    assert.equal(result.ok, true, `action ${index}（${String(item.action.type)}）应成功`)
    assert.deepEqual((calls[0].request.params as Record<string, unknown>).action, item.action)
    if (result.ok) {
      const expectedExtra = (item.body.extra as Record<string, unknown> | undefined) ?? undefined
      if (expectedExtra) {
        assert.deepEqual(result.extra, expectedExtra, `action ${index} extra 映射`)
      } else {
        assert.equal(result.extra, undefined)
      }
    }
  }

  // 空转裁决：无重叠 → 成功 changed:false + 提示文案（不是错误信封，TS 不压撤销栈）。
  const nothing = fakeRunner((call) =>
    envelopeOut(call, { cues: [cue(1000, 4000, '第一句')], changed: false, label: '没有需要修复的重叠' })
  )
  const nothingResult = await editorTransform(
    { cues: [cue(1000, 4000, '第一句')], action: { type: 'fix-overlaps' } },
    { runner: nothing.runner }
  )
  assert.equal(nothingResult.ok, true, '业务空转必须是成功信封')
  if (nothingResult.ok) {
    assert.equal(nothingResult.changed, false)
    assert.equal(nothingResult.label, '没有需要修复的重叠')
  }
})

test('editorTransform：boundary-too-short / invalid-cues 透传；缺 label / 坏 cues → internal；缺 action 本地拒绝', async () => {
  const boundary = fakeRunner((call) =>
    failureOut(call, 'failed', 'boundary-too-short', '切分位置太靠近边界（每条至少保留 40ms）。')
  )
  const boundaryResult = await editorTransform(
    { cues: [cue(1000, 4000, '第一句')], action: { type: 'split', index: 0, atMs: 1020 } },
    { runner: boundary.runner }
  )
  assert.equal(boundaryResult.ok, false)
  if (!boundaryResult.ok) assert.equal(boundaryResult.error.code, 'boundary-too-short')

  const invalidCues = fakeRunner((call) =>
    failureOut(call, 'failed', 'invalid-cues', 'cue 结构非法。')
  )
  const invalidResult = await editorTransform(
    { cues: [cue(1000, 4000, '第一句')], action: { type: 'delete', indices: [0] } },
    { runner: invalidCues.runner }
  )
  assert.equal(invalidResult.ok, false)
  if (!invalidResult.ok) assert.equal(invalidResult.error.code, 'invalid-cues')

  // wire 坏 result：label 缺失 / cues 浮点毫秒 → internal（绝不静默补默认值）。
  const noLabel = fakeRunner((call) => envelopeOut(call, { cues: [cue(1000, 4000, 'x')], changed: true }))
  const noLabelResult = await editorTransform(
    { cues: [cue(1000, 4000, '第一句')], action: { type: 'shift-all', deltaMs: 1 } },
    { runner: noLabel.runner }
  )
  assert.equal(noLabelResult.ok, false)
  if (!noLabelResult.ok) assert.match(noLabelResult.error.message, /label/)

  const floatCues = fakeRunner((call) =>
    envelopeOut(call, { cues: [{ startMs: 1000.5, endMs: 4000, text: '浮点毫秒违约' }], changed: true, label: '平移' })
  )
  const floatResult = await editorTransform(
    { cues: [cue(1000, 4000, '第一句')], action: { type: 'shift-all', deltaMs: 1 } },
    { runner: floatCues.runner }
  )
  assert.equal(floatResult.ok, false)
  if (!floatResult.ok) assert.match(floatResult.error.message, /cues 不符合契约/)

  const { runner, calls } = fakeRunner(() => outcome({ stdout: 'never' }))
  const noAction = await editorTransform(
    { cues: [cue(1000, 4000, '第一句')], action: { type: '' } as unknown as EditorTransformOptions['action'] },
    { runner }
  )
  assert.equal(noAction.ok, false)
  if (!noAction.ok) assert.equal(noAction.error.code, 'invalid-request')
  assert.equal(calls.length, 0)
})

/* ------------------------------------------------------------------ *
 * 6. editor.waveform
 * ------------------------------------------------------------------ */

test('editorWaveform：成功映射 peaks/durationSec/sampleCount；peaksPerSec 缺省 200；timeoutMs=0', async () => {
  const body = { peaks: [0.02, 0.08, 0.21], durationSec: 125.5, hasAudio: true, sampleCount: 3 }
  const { runner, calls } = fakeRunner((call) => envelopeOut(call, body))
  const options: EditorWaveformOptions = { file: 'D:\\素材\\ep01.mp4' }
  const result = await editorWaveform(options, { runner })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.peaks, body.peaks)
  assert.equal(result.durationSec, 125.5)
  assert.equal(result.hasAudio, true)
  assert.equal(result.sampleCount, 3)
  assert.equal(result.error, null)

  const params = calls[0].request.params as Record<string, unknown>
  assert.equal(params.file, 'D:\\素材\\ep01.mp4')
  assert.equal(params.peaksPerSec, 200, 'peaksPerSec 缺省 200pps（D9）')
  assert.equal(calls[0].timeoutMs, 0, 'waveform 无硬截止')
  assert.equal(calls[0].idleTimeoutMs, EDITOR_IDLE_TIMEOUT_MS)
})

test('editorWaveform：无音轨成功口径（hasAudio:false + peaks:[] + sampleCount:0 → ok:true）；不一致 → internal', async () => {
  const noAudio = fakeRunner((call) =>
    envelopeOut(call, { peaks: [], durationSec: 0, hasAudio: false, sampleCount: 0 })
  )
  const result = await editorWaveform({ file: 'D:\\素材\\silent.mp4' }, { runner: noAudio.runner })
  assert.equal(result.ok, true, '「该媒体没有音频轨」不是错误（no-audio 不是错误码）')
  if (result.ok) {
    assert.equal(result.hasAudio, false)
    assert.deepEqual(result.peaks, [])
    assert.equal(result.sampleCount, 0)
    assert.equal(result.durationSec, 0)
  }

  // hasAudio:false 却带 peaks → 契约违约 → internal。
  const broken = fakeRunner((call) =>
    envelopeOut(call, { peaks: [0.5], durationSec: 0, hasAudio: false, sampleCount: 1 })
  )
  const brokenResult = await editorWaveform({ file: 'D:\\素材\\x.mp4' }, { runner: broken.runner })
  assert.equal(brokenResult.ok, false)
  if (!brokenResult.ok) assert.match(brokenResult.error.message, /无音轨口径违约/)
})

test('editorWaveform：waveform-failed / timeout 透传；空路径本地拒绝', async () => {
  const failed = fakeRunner((call) =>
    failureOut(call, 'failed', 'waveform-failed', '波形提取失败。', { detail: 'ffmpeg 退出码 1', retryable: true })
  )
  const failResult = await editorWaveform({ file: 'D:\\素材\\corrupt.mp4' }, { runner: failed.runner })
  assert.equal(failResult.ok, false)
  if (!failResult.ok) {
    assert.equal(failResult.error.code, 'waveform-failed')
    assert.equal(failResult.error.detail, 'ffmpeg 退出码 1')
    assert.equal(failResult.error.retryable, true)
  }

  const timed = fakeRunner((call) =>
    failureOut(call, 'timeout', 'timeout', '波形提取超过 600s 看门狗，已强制终止。', { retryable: true })
  )
  const timeoutResult = await editorWaveform({ file: 'D:\\素材\\long.mp4' }, { runner: timed.runner })
  assert.equal(timeoutResult.ok, false)
  if (!timeoutResult.ok) {
    assert.equal(timeoutResult.status, 'timeout')
    assert.equal(timeoutResult.error.code, 'timeout')
  }

  const { runner, calls } = fakeRunner(() => outcome({ stdout: 'never' }))
  const empty = await editorWaveform({ file: '  ' }, { runner })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.error.code, 'invalid-request')
  assert.equal(calls.length, 0)
})

/* ------------------------------------------------------------------ *
 * 7. stderr NDJSON + deps 注入
 * ------------------------------------------------------------------ */

test('stderr NDJSON：log / progress 事件 scope=edit、seq 递增、requestId 匹配；不匹配事件与坏行只落 dim', async () => {
  const deps = logDeps()
  let seq = 0
  const { runner, calls } = fakeRunner((call) => {
    const id = call.request.requestId
    const lines = [
      JSON.stringify({ type: 'log', requestId: id, seq: ++seq, ts: '2026-11-28T02:15:04.120Z', level: 'warn', scope: 'edit', message: '跳过 3 行无法解析的条目' }),
      JSON.stringify({ type: 'progress', requestId: id, seq: ++seq, ts: '2026-11-28T02:15:10.500Z', scope: 'edit', label: '波形提取 40%', current: 40, total: 100, pct: 40 }),
      // requestId 不匹配 / seq 回退 / 坏 JSON：只作为诊断日志。
      JSON.stringify({ type: 'log', requestId: 'other', seq: 99, level: 'ok', scope: 'edit', message: '不该进日志协议' }),
      'plain text stderr line',
      JSON.stringify({ type: 'progress', requestId: id, seq: 1, scope: 'edit', label: 'seq 回退被拒', pct: 50 })
    ]
    // 真 runner 会逐行回调 stderr；fake 必须复刻这一行为。
    for (const line of lines) call.onStderrLine?.(line)
    return outcome({ stderr: lines.join('\n'), stdout: JSON.stringify({ version: '1.0.0', requestId: id, op: call.request.op, ok: true, status: 'ok', error: null, result: LOAD_BODY }) })
  })

  const result = await editorLoad('D:\\素材\\ep01.srt', { runner, ...deps })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)

  const protocolLogs = deps.logs.filter((line) => line.text.includes('跳过 3 行无法解析的条目'))
  assert.equal(protocolLogs.length, 1)
  assert.equal(protocolLogs[0].scope, 'edit')
  assert.equal(protocolLogs[0].level, 'warn')

  assert.deepEqual(deps.progresses, [{ scope: 'edit', label: '波形提取 40%', pct: 40 }], 'seq 回退 / requestId 不匹配的进度不得进入')
  assert.ok(deps.logs.some((line) => line.level === 'dim' && line.text.includes('plain text stderr line')))
})

test('deps 注入：requestId 注入后回显一致；canceled 兜底为 internal（编辑 op 无取消语义）', async () => {
  const { runner, calls } = fakeRunner((call) => envelopeOut(call, LOAD_BODY))
  await editorLoad('D:\\素材\\ep01.srt', { runner, requestId: () => 'edit-fixed-001' })
  assert.equal(calls[0].request.requestId, 'edit-fixed-001')

  const canceled = fakeRunner(() => outcome({ code: null, canceled: true }))
  const result = await editorLoad('D:\\素材\\ep01.srt', { runner: canceled.runner })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.status, 'failed')
    assert.equal(result.error.code, 'internal')
    assert.match(result.error.message, /已取消/)
  }
})

test('editorLoad：kind 透传 subtitle/danmaku（缺省不下发）；回传 kind 与 warnings 过滤空白项', async () => {
  const base = {
    cues: LOAD_BODY.cues,
    meta: LOAD_BODY.meta,
    style: LOAD_BODY.style,
    stats: LOAD_BODY.stats
  }
  const body = { ...base, kind: 'danmaku', warnings: ['弹幕 2 条时间倒挂已截断', '', '   ', 42, '说话人标签缺失'] }
  const { runner, calls } = fakeRunner((call) => envelopeOut(call, body))
  const result = await editorLoad('D:\\素材\\chat.json', { runner }, 'danmaku')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.kind, 'danmaku')
  assert.deepEqual(result.warnings, ['弹幕 2 条时间倒挂已截断', '说话人标签缺失'])
  assert.deepEqual(calls[0].request.params, { file: 'D:\\素材\\chat.json', kind: 'danmaku' })

  const { runner: r2, calls: c2 } = fakeRunner((call) => envelopeOut(call, { ...base, warnings: [] }))
  const res2 = await editorLoad('D:\\素材\\ep01.srt', { runner: r2 }, 'subtitle')
  assert.equal(res2.ok, true)
  if (res2.ok) {
    assert.equal('kind' in res2, false, '服务端不回 kind 时结果不得虚构')
    assert.equal('warnings' in res2, false, '空 warnings 不挂字段')
  }
  assert.deepEqual(c2[0].request.params, { file: 'D:\\素材\\ep01.srt', kind: 'subtitle' })

  const { runner: r3, calls: c3 } = fakeRunner((call) => envelopeOut(call, base))
  await editorLoad('D:\\素材\\ep01.srt', { runner: r3 })
  assert.deepEqual(c3[0].request.params, { file: 'D:\\素材\\ep01.srt' }, '未指定 kind 不下发 kind 字段')
})

test('editorTransform：indexMap 长度按请求旧 cues 校验（split 3→4 / delete 3→2 合法），长度或越界不符 → internal', async () => {
  const input = [cue(1000, 4000, '第一句'), cue(5000, 8000, '第二句'), cue(9000, 11000, '第三句')]
  const splitOut = [
    cue(1000, 2500, '第一句'),
    cue(2500, 4000, ''),
    cue(5000, 8000, '第二句'),
    cue(9000, 11000, '第三句')
  ]
  const okRun = fakeRunner((call) =>
    envelopeOut(call, { cues: splitOut, changed: true, label: '切分', indexMap: [0, 2, 3] })
  )
  const res = await editorTransform(
    { cues: input, action: { type: 'split', index: 0, atMs: 2500 } },
    { runner: okRun.runner }
  )
  assert.equal(res.ok, true, res.ok ? '' : res.error.message)
  if (res.ok) {
    assert.deepEqual(res.cues, splitOut)
    assert.deepEqual(res.indexMap, [0, 2, 3])
  }

  // 回归：过去用响应 cues.length（4）校验旧长度（3）的 indexMap，会把合法变换一律拒成 internal。
  const wrongLen = fakeRunner((call) =>
    envelopeOut(call, { cues: splitOut, changed: true, label: '切分', indexMap: [0, 1, 2, 3] })
  )
  const r2 = await editorTransform(
    { cues: input, action: { type: 'split', index: 0, atMs: 2500 } },
    { runner: wrongLen.runner }
  )
  assert.equal(r2.ok, false)
  if (!r2.ok) assert.match(r2.error.message, /indexMap/)

  // 映射值必须 -1 或落在新 cues 下标范围内。
  const oob = fakeRunner((call) =>
    envelopeOut(call, { cues: splitOut, changed: true, label: '切分', indexMap: [0, 2, 4] })
  )
  const r3 = await editorTransform(
    { cues: input, action: { type: 'split', index: 0, atMs: 2500 } },
    { runner: oob.runner }
  )
  assert.equal(r3.ok, false)
  if (!r3.ok) assert.match(r3.error.message, /indexMap/)

  // delete：3→2，被删项 -1，存活项映射到新下标。
  const delOut = [cue(1000, 4000, '第一句'), cue(9000, 11000, '第三句')]
  const delRun = fakeRunner((call) =>
    envelopeOut(call, { cues: delOut, changed: true, label: '删除', indexMap: [0, -1, 1] })
  )
  const r4 = await editorTransform(
    { cues: input, action: { type: 'delete', indices: [1] } },
    { runner: delRun.runner }
  )
  assert.equal(r4.ok, true)
  if (r4.ok) assert.deepEqual(r4.indexMap, [0, -1, 1])

  // extra.remaining 透传（重叠未清干净提示用）。
  const remRun = fakeRunner((call) =>
    envelopeOut(call, { cues: delOut, changed: true, label: '平移', indexMap: [0, 1], extra: { remaining: 2 } })
  )
  const r5 = await editorTransform(
    { cues: [cue(1000, 4000, 'a'), cue(3000, 6000, 'b')], action: { type: 'shift-all', deltaMs: 0 } },
    { runner: remRun.runner }
  )
  assert.equal(r5.ok, true)
  if (r5.ok) assert.equal(r5.extra?.remaining, 2)
})

test('editorSave：persistStyleFor 透传（去空白/空白不下发）；encoding 与 assStats 透传；坏 assStats → internal', async () => {
  const files = [{ path: 'D:\\素材\\ep01.ass', bytes: 900, nCues: 2 }]
  const assStats = { rendered: 8, total: 8, delayed: 2, lanes: 3, maxDelaySec: 1.25 }
  const { runner, calls } = fakeRunner((call) =>
    envelopeOut(call, { files, bakCreated: false, encoding: 'utf-8-sig', assStats })
  )
  const okRes = await editorSave(
    {
      file: 'D:\\素材\\ep01.ass',
      cues: [cue(1000, 4000, '第一句')],
      meta: { newline: '\n', hasBom: true },
      mode: 'export-ass',
      persistStyle: true,
      persistStyleFor: '  D:\\素材\\ep01.srt  '
    },
    { runner }
  )
  assert.equal(okRes.ok, true)
  if (okRes.ok) {
    assert.equal(okRes.encoding, 'utf-8-sig')
    assert.deepEqual(okRes.assStats, assStats)
    assert.equal(okRes.error, null)
  }
  const params = calls[0].request.params as Record<string, unknown>
  assert.equal(params.persistStyleFor, 'D:\\素材\\ep01.srt', 'persistStyleFor 去首尾空白后下发')
  assert.equal(params.persistStyle, true)

  const { runner: r2, calls: c2 } = fakeRunner((call) => envelopeOut(call, { files, bakCreated: false }))
  const res2 = await editorSave(
    {
      file: 'D:\\素材\\ep01.srt',
      cues: [cue(1000, 4000, 'a')],
      meta: { newline: '\r\n', hasBom: false },
      mode: 'save',
      persistStyleFor: '   '
    },
    { runner: r2 }
  )
  assert.equal(res2.ok, true)
  const p2 = c2[0].request.params as Record<string, unknown>
  assert.equal('persistStyleFor' in p2, false, '空白 persistStyleFor 不得下发')
  if (res2.ok) {
    assert.equal('encoding' in res2, false)
    assert.equal('assStats' in res2, false)
  }

  const badStats = fakeRunner((call) =>
    envelopeOut(call, { files, bakCreated: false, assStats: { rendered: 1, total: 1, delayed: 0, lanes: 1, maxDelaySec: -1 } })
  )
  const res3 = await editorSave(
    { file: 'D:\\素材\\ep01.ass', cues: [cue(1000, 4000, 'a')], meta: { newline: '\n', hasBom: false }, mode: 'export-ass' },
    { runner: badStats.runner }
  )
  assert.equal(res3.ok, false)
  if (!res3.ok) assert.match(res3.error.message, /assStats/)

  const unknownEnc = fakeRunner((call) => envelopeOut(call, { files, bakCreated: false, encoding: 'gbk' }))
  const res4 = await editorSave(
    { file: 'D:\\素材\\ep01.srt', cues: [cue(1000, 4000, 'a')], meta: { newline: '\n', hasBom: false }, mode: 'save' },
    { runner: unknownEnc.runner }
  )
  assert.equal(res4.ok, true)
  if (res4.ok) assert.equal('encoding' in res4, false, '未知 encoding 不虚构透传')
})
