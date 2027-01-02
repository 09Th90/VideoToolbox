
/**
 * test:editor:python —— 真 Python editor-service 端到端（Round7/I5，P7 集成前置）。
 *
 * 与 tools/editor/editor-service.test.ts（P2 fake 单测）互补：本文件全部走
 * 真实 Python 子进程（<Python根>/tools/python/python.exe src/features/_editor_cli.py），
 * 引擎单源 subtitle_editor_core。覆盖（ADR-0003 §9 验收口径）：
 * 1. 字节级 round-trip：editor.load → editor.save 零编辑 Buffer.equals 原文件
 *    （UTF-8 CRLF / UTF-8 BOM CRLF / UTF-8 LF；gb18030 按 P1 偏差验内容级 +
 *    产物合法 UTF-8）；assertTimelineUnchanged 口径；
 * 2. 变换等价：12 种 action 各 1+，服务输出 cues vs 直调引擎原语
 *    （子进程直跑 subtitle_editor_core）逐字段一致；
 * 3. 零长/倒挂 cue 合法入参 + clamp-zero 拉直；set-boundary 压短
 *    boundary-too-short；空选中 changed:false（label 逐字）；
 * 4. speaker 对称：load 剥 [说话人N] 前缀、save/export 拼回、export-srt
 *    说话人分轨（-说话人N/-无归属）、export-ass PlayRes 1920x1080；
 * 5. waveform 有/无音轨（lavfi 本地造媒体，无外网）；hasAudio:false 成功口径；
 * 6. 协议：stdout 恰好一个响应信封、stderr NDJSON seq 递增 scope=edit、
 *    未知字段/未知 action invalid-request；
 * 7. schema：输出对照 contracts/editor-service.schema.json（Python jsonschema 子进程）；
 * 8. 隔离负例：真实学习库 / 真实样式文件 SHA256 / size / mtime_ns 全程一致。
 *
 * 运行：node --import tsx --test tools/editor/python.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  EDITOR_SCHEMA_FILE,
  FIXTURE_CUES,
  HARNESS_DATA_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  assertCuesEqualPerField,
  assertFingerprintsUnchanged,
  assertTimelineUnchanged,
  canonicalSrtText,
  editorEntry,
  engineStatsToDto,
  loadRequest,
  makeShortMedia,
  makeSrtFixture,
  makeVideoOnlyMedia,
  readBytes,
  realLibraryFingerprints,
  readText,
  runEditorService,
  runEnginePrimitive,
  saveRequest,
  srtStructure,
  tempDir,
  transformRequest,
  uniqueRequestId,
  validateSchemaInstances,
  verifyPython,
  waveformRequest
} from './lib/harness.mjs'

// 隔离负例基线：模块加载时（任何测试开始前）抓取真实用户库 / 真实样式指纹。
const FINGERPRINT_BEFORE = realLibraryFingerprints()

/** schema example 的 AssStyle（21 键逐字）。 */
const STYLE = {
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

function assertOk(raw, what) {
  assert.equal(raw.code, 0, `${what} 进程码非 0：${raw.stderr.slice(-500)}`)
  assert.ok(raw.envelope?.ok, `${what} 失败：${raw.envelope?.error?.message || '无信封'}`)
  assert.equal(raw.envelope.status, 'ok')
  assert.equal(raw.envelope.error, null)
}

function assertFailed(raw, code, what) {
  assert.equal(raw.code, 1, `${what} 进程码应为 1：${raw.stderr.slice(-500)}`)
  assert.ok(raw.envelope, `${what} 缺信封`)
  assert.equal(raw.envelope.ok, false, `${what} 应为失败信封`)
  assert.equal(raw.envelope.status, 'failed')
  assert.equal(raw.envelope.result, null, `${what} 失败信封 result 应为 null`)
  assert.equal(raw.envelope.error.code, code, `${what} 错误码不符：${raw.envelope.error.code}`)
}

/** 变换等价左右路同跑：服务 editor.transform vs 子进程直调引擎原语。 */
async function assertTransformEquivalence(cues, action, fn, args, what) {
  const raw = await runEditorService(transformRequest(cues, action))
  assertOk(raw, `${what}（服务）`)
  const result = raw.envelope.result
  const engine = runEnginePrimitive({ fn, cues, args })
  assertCuesEqualPerField(result.cues, engine.cues, `${what} 服务输出 vs 引擎直调`)
  return { result, engine, raw }
}

// ============================================================
// 1. 入口与夹具自检
// ============================================================

test('editor-service 入口固定为真实 Python 链路；VT_EDITOR_SERVICE_ENTRY 可覆盖', () => {
  verifyPython()
  assert.match(editorEntry(), /_editor_cli\.py$/, '默认入口应为 src/features/_editor_cli.py')
  assert.ok(fs.existsSync(editorEntry()), `入口缺失：${editorEntry()}`)
  const original = process.env.VT_EDITOR_SERVICE_ENTRY
  process.env.VT_EDITOR_SERVICE_ENTRY = 'X:\\override\\entry.py'
  try {
    assert.equal(editorEntry(), 'X:\\override\\entry.py', 'VT_EDITOR_SERVICE_ENTRY 未生效')
  } finally {
    if (original === undefined) delete process.env.VT_EDITOR_SERVICE_ENTRY
    else process.env.VT_EDITOR_SERVICE_ENTRY = original
  }
  assert.match(editorEntry(), /_editor_cli\.py$/, '恢复后应回到默认入口')
})

// ============================================================
// 2. 字节级 round-trip（ADR-0003 §9.1：load→save 零编辑 Buffer.equals）
// ============================================================

const ROUNDTRIP_VARIANTS = [
  { variant: 'utf8-crlf', bom: false, newline: '\r\n', encoding: 'utf-8' },
  { variant: 'utf8-bom-crlf', bom: true, newline: '\r\n', encoding: 'utf-8-sig' },
  { variant: 'utf8-lf', bom: false, newline: '\n', encoding: 'utf-8' }
] as const

for (const item of ROUNDTRIP_VARIANTS) {
  test(`字节级 round-trip ${item.variant}：load→save 零编辑 Buffer.equals + assertTimelineUnchanged`, async () => {
    const dir = tempDir('vt-editor-rt-')
    const src = makeSrtFixture(path.join(dir, 'roundtrip.srt'), { variant: item.variant })
    const original = readBytes(src)

    const load = await runEditorService(loadRequest(src))
    assertOk(load, `load ${item.variant}`)
    const { cues, meta, stats } = load.envelope.result
    assert.equal(meta.encoding, item.encoding, `encoding=${meta.encoding}`)
    assert.equal(meta.newline, item.newline, `newline=${JSON.stringify(meta.newline)}`)
    assert.equal(meta.hasBom, item.bom, `hasBom=${meta.hasBom}`)
    assert.equal(meta.path, src)
    // 合法 SRT 序号行不计入 skipped：标准 3 条 SRT → skippedLines=0。
    assert.equal(meta.skippedLines, 0, `skippedLines=${meta.skippedLines}`)
    assert.equal(stats.nCues, 3)
    assert.equal(stats.totalChars, 9, 'totalChars=第一句+第二句+第三句 共 9 字')
    // speaker 对称（load 侧）：[说话人1] 前缀剥离进 speaker 字段。
    assert.deepEqual(cues, FIXTURE_CUES, 'load cues 应与夹具逐字段一致（speaker 剥离/纯文本）')

    const save = await runEditorService(
      saveRequest({
        file: src,
        cues,
        meta: { newline: meta.newline, hasBom: meta.hasBom },
        mode: 'save'
      })
    )
    assertOk(save, `save ${item.variant}`)
    assert.equal(save.envelope.result.bakCreated, true, '首次覆盖应留 .bak')
    const files = save.envelope.result.files
    assert.equal(files.length, 1)
    assert.equal(files[0].path, src)
    assert.equal(files[0].nCues, 3)

    const after = readBytes(src)
    assert.ok(after.equals(original), `字节不一致：原 ${original.length}B / 现 ${after.length}B`)
    assert.equal(files[0].bytes, after.length, 'files[].bytes 与实际字节数不符')
    assertTimelineUnchanged(original.toString('utf8'), after.toString('utf8'))

    // 二次保存：已有同名 .bak 不再覆盖。
    const second = await runEditorService(
      saveRequest({ file: src, cues, meta: { newline: meta.newline, hasBom: meta.hasBom }, mode: 'save' })
    )
    assertOk(second, `save 二次 ${item.variant}`)
    assert.equal(second.envelope.result.bakCreated, false, '已有 .bak 不再覆盖')
    assert.ok(readBytes(src).equals(original), '二次保存后字节仍不变')
  })
}

test('gb18030 round-trip：内容级（P1 偏差 2）+ 产物为规范 UTF-8', async () => {
  const dir = tempDir('vt-editor-gb-')
  const src = makeSrtFixture(path.join(dir, 'gb.srt'), { variant: 'gb18030-crlf' })
  const original = readBytes(src)
  // 夹具本身确认是 gb18030 字节（不是 UTF-8）。
  assert.ok(!original.equals(Buffer.from(canonicalSrtText().replace(/\n/g, '\r\n'), 'utf8')), '夹具应为 gb18030 编码')

  const load = await runEditorService(loadRequest(src))
  assertOk(load, 'load gb18030')
  const { cues, meta } = load.envelope.result
  assert.equal(meta.encoding, 'gb18030', `encoding=${meta.encoding}`)
  assert.equal(meta.hasBom, false)
  assert.equal(meta.newline, '\r\n')
  assert.deepEqual(cues, FIXTURE_CUES, 'gb18030 内容级 round-trip：load cues 应与夹具逐字段一致')

  const save = await runEditorService(
    saveRequest({ file: src, cues, meta: { newline: meta.newline, hasBom: meta.hasBom }, mode: 'save' })
  )
  assertOk(save, 'save gb18030')
  const after = readBytes(src)
  // 引擎「写出统一 UTF-8」语义：产物是规范 UTF-8 CRLF，而非原 gb18030 字节。
  const expectedUtf8 = Buffer.from(canonicalSrtText().replace(/\n/g, '\r\n'), 'utf8')
  assert.ok(after.equals(expectedUtf8), 'gb18030 产物应为规范 UTF-8 CRLF（内容级等价）')
  assert.ok(!after.equals(original), 'gb18030 非字节级 round-trip（P1 偏差 2，照实记录）')
})

// ============================================================
// 3. 变换等价（ADR-0003 §9.2：12 action 服务输出 vs 引擎原语逐字段一致）
// ============================================================

const BASE_CUES = [
  { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
  { startMs: 5000, endMs: 8000, text: '第二句', speaker: '说话人1' },
  { startMs: 9000, endMs: 12000, text: '第三句', speaker: '' }
]

test('变换等价 shift：服务输出 == 引擎 shift_cues（逐字段）', async () => {
  const cues = [BASE_CUES[0], BASE_CUES[1]]
  const action = { type: 'shift', indices: [1], deltaMs: 500, keepOrder: true }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'shift_cues', { indices: [1], deltaMs: 500, keepOrder: true }, 'shift')
  assert.equal(engine.ret, 500, `引擎实际平移量=${engine.ret}`)
  assert.equal(result.changed, true)
  assert.equal(result.label, '平移')
  assert.equal(result.cues[1].startMs, 5500, 'schema example 口径 5500')
  assert.equal(result.cues[1].endMs, 8500, 'schema example 口径 8500')
  assert.equal(result.cues[0].startMs, 1000, '未选条目不动')
})

test('变换等价 shift-all：服务输出 == 引擎 shift_all（逐字段）', async () => {
  const action = { type: 'shift-all', deltaMs: -250 }
  const { result, engine } = await assertTransformEquivalence(BASE_CUES, action, 'shift_all', { deltaMs: -250 }, 'shift-all')
  assert.equal(engine.ret, -250)
  assert.equal(result.changed, true)
  assert.equal(result.label, '整体平移')
  assert.equal(result.cues[0].startMs, 750, '首条起点 1000-250')
})

test('变换等价 set-boundary：服务输出 == 引擎 set_boundary（逐字段）', async () => {
  const action = { type: 'set-boundary', index: 0, which: 'end', ms: 4500 }
  const { result, engine } = await assertTransformEquivalence(BASE_CUES, action, 'set_boundary', { index: 0, which: 'end', ms: 4500 }, 'set-boundary')
  assert.equal(engine.ret, true)
  assert.equal(result.changed, true)
  assert.equal(result.label, '改终点')
  assert.equal(result.cues[0].endMs, 4500)
})

test('变换等价 split：服务输出 == 引擎 split_cue（tail 保 speaker，逐字段）', async () => {
  const cues = [{ startMs: 1000, endMs: 4000, text: '第一句第二句', speaker: '说话人1' }]
  const action = { type: 'split', index: 0, atMs: 2500, minDurMs: 40 }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'split_cue', { index: 0, atMs: 2500, minDurMs: 40 }, 'split')
  assert.equal(engine.ret, true)
  assert.equal(result.changed, true)
  assert.equal(result.label, '切分')
  assert.deepEqual(result.cues, [
    { startMs: 1000, endMs: 2500, text: '第一句第二句', speaker: '说话人1' },
    { startMs: 2500, endMs: 4000, text: '第一句第二句', speaker: '说话人1' }
  ], 'tail 应保 speaker（引擎 v1.16.5 修复口径）')
})

test('变换等价 merge：服务输出 == 引擎 merge_cues（speaker 异清，extra.index）', async () => {
  const cues = [
    { startMs: 1000, endMs: 4000, text: '第一句', speaker: '说话人1' },
    { startMs: 3800, endMs: 8000, text: '第二句', speaker: '说话人2' },
    { startMs: 9000, endMs: 12000, text: '第三句', speaker: '说话人1' }
  ]
  const action = { type: 'merge', indices: [0, 1], sep: ' ' }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'merge_cues', { indices: [0, 1], sep: ' ' }, 'merge')
  assert.equal(engine.ret, 0, '引擎返回新下标 0')
  assert.equal(result.changed, true)
  assert.equal(result.label, '合并')
  assert.equal(result.extra.index, 0, 'merge 应返回 extra.index（P1 偏差 8）')
  assert.deepEqual(result.cues[0], { startMs: 1000, endMs: 8000, text: '第一句 第二句', speaker: '' },
    '时间取并集、文本 sep 拼接、speaker 异清')
})

test('变换等价 delete：服务输出 == 引擎 delete_cues（逐字段）', async () => {
  const action = { type: 'delete', indices: [1] }
  const { result, engine } = await assertTransformEquivalence(BASE_CUES, action, 'delete_cues', { indices: [1] }, 'delete')
  assert.equal(engine.ret, 1, '删除条数')
  assert.equal(result.changed, true)
  assert.equal(result.label, '删除')
  assert.equal(result.cues.length, 2)
  assert.deepEqual(result.cues, [BASE_CUES[0], BASE_CUES[2]])
})

test('变换等价 insert：服务输出 == 引擎 insert_cue（extra.index，schema example 口径）', async () => {
  const cues = [{ startMs: 1000, endMs: 4000, text: '第一句', speaker: '' }]
  const action = { type: 'insert', atMs: 9000, durationMs: 1500, text: '新插入的一句' }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'insert_cue', { atMs: 9000, durationMs: 1500, text: '新插入的一句' }, 'insert')
  assert.equal(engine.ret, 1, '新条下标 1')
  assert.equal(result.changed, true)
  assert.equal(result.label, '插入')
  assert.equal(result.extra.index, 1)
  assert.deepEqual(result.cues[1], { startMs: 9000, endMs: 10500, text: '新插入的一句', speaker: '' },
    'schema example 口径 (9000,10500)')
})

test('变换等价 fix-overlaps：服务输出 == 引擎 fix_overlaps（3799 口径，extra.fixed）', async () => {
  const cues = [
    { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
    { startMs: 3800, endMs: 8000, text: '第二句', speaker: '' }
  ]
  const action = { type: 'fix-overlaps', gapMs: 1 }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'fix_overlaps', { gapMs: 1 }, 'fix-overlaps')
  assert.equal(engine.ret, 1)
  assert.equal(result.changed, true)
  assert.equal(result.label, '修复重叠')
  assert.equal(result.extra.fixed, 1)
  assert.equal(result.cues[0].endMs, 3799, 'schema example 口径 3799')
})

test('变换等价 clamp-zero：零长/倒挂合法入参 + 拉直 5040/9040（schema example 口径）', async () => {
  const cues = [
    { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
    { startMs: 5000, endMs: 5000, text: '零长句', speaker: '' },
    { startMs: 9000, endMs: 8500, text: '倒挂句', speaker: '' }
  ]
  const action = { type: 'clamp-zero' }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'clamp_zero_length', {}, 'clamp-zero')
  assert.equal(engine.ret, 2)
  assert.equal(result.changed, true)
  assert.equal(result.label, '清理零时长')
  assert.equal(result.extra.fixed, 2)
  assert.equal(result.cues[1].endMs, 5040, '零长拉直 end=start+40')
  assert.equal(result.cues[2].endMs, 9040, '倒挂拉直 end=start+40')
})

test('变换等价 renumber：服务输出 == 引擎 renumber（乱序拉直）', async () => {
  const cues = [
    { startMs: 9000, endMs: 12000, text: '第三句', speaker: '' },
    { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
    { startMs: 5000, endMs: 8000, text: '第二句', speaker: '' }
  ]
  const action = { type: 'renumber' }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'renumber', {}, 'renumber')
  assert.equal(engine.ret, 3)
  assert.equal(result.changed, true, '乱序时 tuples 变化 → changed:true')
  assert.equal(result.label, '重新编号')
  assert.equal(result.extra.fixed, 3)
  assert.deepEqual(result.cues.map((c) => c.text), ['第一句', '第二句', '第三句'])
})

test('变换等价 stats：cues 不变 changed:false，extra.stats == 引擎 stats 映射', async () => {
  const action = { type: 'stats' }
  const { result, engine } = await assertTransformEquivalence(BASE_CUES, action, 'stats', {}, 'stats')
  assert.equal(result.changed, false)
  assert.equal(result.label, '统计')
  assert.deepEqual(result.extra.stats, engineStatsToDto(engine.ret), 'count→nCues / chars→totalChars / zero→tooShort')
  assert.deepEqual(result.cues, BASE_CUES, 'stats 不改 cues')
  assert.equal(result.extra.stats.nCues, 3)
  assert.equal(result.extra.stats.totalChars, 9)
  assert.equal(result.extra.stats.overlaps, 0)
  assert.equal(result.extra.stats.tooShort, 0)
})

test('变换等价 render-ass：extra.ass == 引擎 render_ass 逐字节（PlayRes 1920x1080）', async () => {
  const cues = [{ startMs: 1000, endMs: 4000, text: '第一句', speaker: '' }]
  const action = { type: 'render-ass', style: STYLE, playRes: [1920, 1080] }
  const { result, engine } = await assertTransformEquivalence(cues, action, 'render_ass', { style: STYLE, playRes: [1920, 1080] }, 'render-ass')
  assert.equal(result.changed, false)
  assert.equal(result.label, '渲染 ASS')
  assert.equal(result.extra.ass, engine.ret, 'extra.ass 与引擎直调输出逐字节一致')
  assert.match(result.extra.ass, /PlayResX: 1920/)
  assert.match(result.extra.ass, /PlayResY: 1080/)
  assert.deepEqual(result.cues, cues, 'render-ass 不改 cues')
})

// ============================================================
// 4. 错误口径（冻结裁决：boundary-too-short / invalid-cues / 空选中）
// ============================================================

test('set-boundary 压短 → boundary-too-short（引擎钳制语义被服务前置收紧）', async () => {
  const cues = [{ startMs: 1000, endMs: 4000, text: '第一句', speaker: '' }]
  // 压终点：end-ms=20 < MIN_DURATION_MS=40
  const endShort = await runEditorService(
    transformRequest(cues, { type: 'set-boundary', index: 0, which: 'end', ms: 1020 })
  )
  assertFailed(endShort, 'boundary-too-short', '压终点')
  assert.ok(endShort.envelope.error.message.includes('40'), 'message 应说明最小时长 40ms')
  // 压起点：end-ms=20 < 40
  const startShort = await runEditorService(
    transformRequest(cues, { type: 'set-boundary', index: 0, which: 'start', ms: 3980 })
  )
  assertFailed(startShort, 'boundary-too-short', '压起点')
  // split 太近也归 boundary-too-short（引擎 split_cue 返回 False）
  const splitClose = await runEditorService(
    transformRequest(cues, { type: 'split', index: 0, atMs: 1020, minDurMs: 40 })
  )
  assertFailed(splitClose, 'boundary-too-short', 'split 太近')
})

test('cue 结构非法 → invalid-cues；负数起点/坏 speaker 拒绝', async () => {
  const badStart = await runEditorService(
    transformRequest([{ startMs: -1, endMs: 4000, text: 'x', speaker: '' }], { type: 'stats' })
  )
  assertFailed(badStart, 'invalid-cues', '负 startMs')
  const badSpeaker = await runEditorService(
    transformRequest([{ startMs: 0, endMs: 10, text: 'x', speaker: 3 } as any], { type: 'stats' })
  )
  assertFailed(badSpeaker, 'invalid-cues', 'speaker 非字符串')
  const extraField = await runEditorService(
    transformRequest([{ startMs: 0, endMs: 10, text: 'x', note: 'y' } as any], { type: 'stats' })
  )
  assertFailed(extraField, 'invalid-cues', 'cue 多余字段')
})

test('空选中/无重叠/无零长：成功 changed:false + 提示文案入 label（逐字）', async () => {
  const noOverlap = [
    { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
    { startMs: 5000, endMs: 8000, text: '第二句', speaker: '' }
  ]
  const fix = await runEditorService(transformRequest(noOverlap, { type: 'fix-overlaps' }))
  assertOk(fix, 'fix-overlaps 无重叠')
  assert.equal(fix.envelope.result.changed, false)
  assert.equal(fix.envelope.result.label, '没有需要修复的重叠', 'schema example label 逐字')
  assert.equal(fix.envelope.result.extra, undefined)

  const shift = await runEditorService(transformRequest(noOverlap, { type: 'shift', indices: [9], deltaMs: 500 }))
  assertOk(shift, 'shift 越界选中')
  assert.equal(shift.envelope.result.changed, false)
  assert.equal(shift.envelope.result.label, '没有可平移的条目')

  const clamp = await runEditorService(transformRequest(noOverlap, { type: 'clamp-zero' }))
  assertOk(clamp, 'clamp-zero 无零长')
  assert.equal(clamp.envelope.result.changed, false)
  assert.equal(clamp.envelope.result.label, '没有零时长的条目')
})

// ============================================================
// 5. 导出（speaker 分轨 / ASS PlayRes）
// ============================================================

test('export-srt 说话人分轨：-说话人N / -无归属（出场顺序，无归属恒最后）', async () => {
  const dir = tempDir('vt-editor-split-')
  const cues = [
    { startMs: 1000, endMs: 4000, text: '甲一句话', speaker: '说话人1' },
    { startMs: 4500, endMs: 8000, text: '无归属一句', speaker: '' },
    { startMs: 8500, endMs: 12000, text: '乙一句话', speaker: '说话人2' },
    { startMs: 12500, endMs: 16000, text: '甲又一句', speaker: '说话人1' }
  ]
  const base = path.join(dir, 'ep01_split')
  const raw = await runEditorService(
    saveRequest({
      file: base,
      cues,
      meta: { newline: '\r\n', hasBom: false },
      mode: 'export-srt',
      speakerMode: 'split'
    })
  )
  assertOk(raw, 'export-srt split')
  const files = raw.envelope.result.files
  assert.equal(files.length, 3)
  const names = files.map((f) => path.basename(f.path))
  assert.deepEqual(names, ['ep01_split-说话人1.srt', 'ep01_split-说话人2.srt', 'ep01_split-无归属.srt'],
    '分轨顺序=出场顺序，无归属轨恒最后')
  assert.deepEqual(files.map((f) => f.nCues), [2, 1, 1])

  const first = srtStructure(readText(files[0].path))
  assert.equal(first.cueCount, 2)
  assert.match(first.cues[0].text, /^\[说话人1\] 甲一句话$/, '说话人前缀应拼回')
  assert.match(first.cues[1].text, /^\[说话人1\] 甲又一句$/)
  assert.equal(first.cues[0].no, 1, '分轨内重新从 1 编号')
  const orphan = srtStructure(readText(files[2].path))
  assert.equal(orphan.cueCount, 1)
  assert.equal(orphan.cues[0].text, '无归属一句', '无归属轨不拼前缀')
  for (const f of files) {
    assert.equal(f.bytes, readBytes(f.path).length, `${f.path} bytes 字段与实际不符`)
  }
})

test('export-ass：恒 UTF-8+LF 无 BOM，PlayRes 1920x1080，speaker 写 Name 列', async () => {
  const dir = tempDir('vt-editor-ass-')
  const out = path.join(dir, 'out.ass')
  const cues = [
    { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
    { startMs: 5000, endMs: 8000, text: '第二句', speaker: '说话人1' }
  ]
  const raw = await runEditorService(
    saveRequest({ file: out, cues, meta: { newline: '\r\n', hasBom: true }, mode: 'export-ass', style: STYLE })
  )
  assertOk(raw, 'export-ass')
  const files = raw.envelope.result.files
  assert.equal(files.length, 1)
  assert.equal(files[0].path, out)
  assert.equal(files[0].nCues, 2, 'nCues 计非空文本条数')

  const bytes = readBytes(out)
  assert.equal(files[0].bytes, bytes.length)
  assert.equal(bytes[0], 0x5b, 'ASS 恒无 BOM（首个字节为 "["）')
  assert.ok(!bytes.includes(0x0d), 'ASS 恒 LF（不含 CR）')
  const text = bytes.toString('utf8')
  assert.match(text, /PlayResX: 1920/, 'PlayResX 恒 1920')
  assert.match(text, /PlayResY: 1080/, 'PlayResY 恒 1080')
  assert.match(text, /Dialogue: 0,[^,]*,[^,]*,Spk1,说话人1,/, 'speaker 写入 Name 列（Spk1 样式）')
  assert.match(text, /第一句/)
  // meta 的 CRLF/BOM 被忽略（export-ass 恒 LF 无 BOM）
})

// ============================================================
// 6. save 细节（.bak 首次覆盖 / persistStyle 隔离数据根）
// ============================================================

test('save .bak：首次覆盖留 .bak、二次不覆盖；新文件无 .bak', async () => {
  const dir = tempDir('vt-editor-bak-')
  const file = path.join(dir, 'doc.srt')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, Buffer.from(canonicalSrtText().replace(/\n/g, '\r\n'), 'utf8'))
  const original = readBytes(file)

  const cues = [{ startMs: 1000, endMs: 4000, text: '改写后的第一句', speaker: '' }]
  const first = await runEditorService(
    saveRequest({ file, cues, meta: { newline: '\r\n', hasBom: false }, mode: 'save' })
  )
  assertOk(first, 'save 首次')
  assert.equal(first.envelope.result.bakCreated, true, '首次覆盖应留 .bak')
  assert.ok(readBytes(file + '.bak').equals(original), '.bak 应为改写前原字节')
  assert.match(readText(file), /改写后的第一句/)

  const second = await runEditorService(
    saveRequest({ file, cues, meta: { newline: '\r\n', hasBom: false }, mode: 'save' })
  )
  assertOk(second, 'save 二次')
  assert.equal(second.envelope.result.bakCreated, false, '已有 .bak 不再覆盖')
  assert.ok(readBytes(file + '.bak').equals(original), '.bak 不被二次覆盖')

  const fresh = path.join(dir, 'fresh.srt')
  const third = await runEditorService(
    saveRequest({ file: fresh, cues, meta: { newline: '\r\n', hasBom: false }, mode: 'save' })
  )
  assertOk(third, 'save 新文件')
  assert.equal(third.envelope.result.bakCreated, false, '新文件无 .bak')
  assert.ok(!fs.existsSync(fresh + '.bak'))
})

test('persistStyle：原子写隔离数据根 subtitle_style.json，下次 load 生效（D8）', async () => {
  const dir = tempDir('vt-editor-style-')
  const dataRoot = path.join(dir, 'data-root')
  fs.mkdirSync(dataRoot, { recursive: true })
  const src = makeSrtFixture(path.join(dir, 's.srt'), { variant: 'utf8-crlf' })
  const custom = { ...STYLE, font: 'SimHei', size: 60, color: '#00FF00' }

  const saved = await runEditorService(
    saveRequest({
      file: path.join(dir, 'out.srt'),
      cues: FIXTURE_CUES,
      meta: { newline: '\r\n', hasBom: false },
      mode: 'save',
      style: custom,
      persistStyle: true
    }),
    { dataRoot }
  )
  assertOk(saved, 'persistStyle save')
  const styleFile = path.join(dataRoot, 'data', 'subtitle_style.json')
  assert.ok(fs.existsSync(styleFile), '样式应原子写 <数据根>/data/subtitle_style.json')
  assert.deepEqual(JSON.parse(readText(styleFile)), custom)

  const loaded = await runEditorService(loadRequest(src), { dataRoot })
  assertOk(loaded, 'load 回读样式')
  assert.equal(loaded.envelope.result.style.font, 'SimHei', '下次 load 应返回持久化样式')
})

// ============================================================
// 7. waveform（lavfi 本地造媒体，无外网）
// ============================================================

test('waveform 有音轨：peaks 0..255 整数、缓存命中一致、缓存目录落点正确', async () => {
  const dir = tempDir('vt-editor-wave-')
  const media = makeShortMedia(path.join(dir, 'short.mp4'), { seconds: 1, frequency: 440 })
  const first = await runEditorService(waveformRequest(media, 200))
  assertOk(first, 'waveform 有音轨')
  const result = first.envelope.result
  assert.equal(result.hasAudio, true)
  assert.equal(result.sampleCount, result.peaks.length)
  assert.ok(result.peaks.length >= 100 && result.peaks.length <= 400, `1s@200pps 峰值数=${result.peaks.length}`)
  assert.ok(result.peaks.some((p) => p > 0), '正弦音应有非零峰值')
  for (const p of result.peaks) {
    assert.ok(Number.isInteger(p) && p >= 0 && p <= 255, `峰值应为 0..255 整数：${p}`)
  }
  assert.ok(result.durationSec > 0.5 && result.durationSec < 2.5, `durationSec=${result.durationSec}`)
  assert.ok(first.events.some((e) => e.type === 'progress' && e.scope === 'edit'), '波形应有 progress 事件（scope=edit）')

  const second = await runEditorService(waveformRequest(media, 200))
  assertOk(second, 'waveform 缓存命中')
  assert.deepEqual(second.envelope.result.peaks, result.peaks, '缓存命中应产出相同峰值')
  assert.equal(second.envelope.result.sampleCount, result.sampleCount)

  const cacheDir = path.join(HARNESS_DATA_ROOT, 'data', 'waveform_cache')
  assert.ok(fs.existsSync(cacheDir), `缓存目录落点 <数据根>/data/waveform_cache：${cacheDir}`)
  assert.ok(fs.readdirSync(cacheDir).some((n) => n.endsWith('.bin')), '缓存目录应有 .bin 峰值文件')
})

test('waveform 无音轨：成功 hasAudio:false + peaks:[] + sampleCount:0（D9 冻结口径）', async () => {
  const dir = tempDir('vt-editor-wave-silent-')
  const media = makeVideoOnlyMedia(path.join(dir, 'silent.mp4'), { seconds: 1 })
  const raw = await runEditorService(waveformRequest(media, 200))
  assertOk(raw, 'waveform 无音轨')
  const result = raw.envelope.result
  assert.equal(result.hasAudio, false)
  assert.deepEqual(result.peaks, [])
  assert.equal(result.sampleCount, 0)
  assert.equal(result.durationSec, 0, '无音轨 durationSec 恒 0（schema allOf）')
})

test('waveform 媒体不存在 → not-found', async () => {
  const raw = await runEditorService(waveformRequest(path.join(tempDir('vt-editor-wave-miss-'), 'nope.mp4'), 200))
  assertFailed(raw, 'not-found', '媒体不存在')
})

// ============================================================
// 8. 协议（stdout 单信封 / stderr NDJSON / invalid-request）
// ============================================================

test('协议：stdout 恰好一个响应信封；stderr 全 NDJSON，scope=edit、seq 递增、requestId 匹配', async () => {
  const dir = tempDir('vt-editor-proto-')
  const src = makeSrtFixture(path.join(dir, 'proto.srt'), { variant: 'utf8-crlf' })
  const requestId = uniqueRequestId('proto-load')
  const raw = await runEditorService(loadRequest(src, requestId))
  assertOk(raw, '协议 load')

  // stdout 单信封：trim 后恰好一个 JSON，键集冻结。
  const trimmed = raw.stdout.replace(/^\uFEFF/, '').trim()
  const envelope = JSON.parse(trimmed)
  assert.deepEqual(Object.keys(envelope).sort(),
    ['error', 'ok', 'op', 'requestId', 'result', 'status', 'version'], '信封键集冻结')
  assert.equal(envelope.version, '1.0.0')
  assert.equal(envelope.requestId, requestId, 'requestId 回显')
  assert.equal(envelope.op, 'editor.load')
  assert.equal(envelope.ok, true)
  assert.equal(envelope.status, 'ok')
  assert.equal(envelope.error, null)

  // stderr NDJSON：每行一个事件；seq 全局递增；scope 恒 edit。
  assert.ok(raw.events.length >= 1, `stderr 事件数=${raw.events.length}`)
  let seq = 0
  for (const event of raw.events) {
    assert.ok(event.type === 'log' || event.type === 'progress',
      `stderr 应全为 NDJSON 事件，得到 ${event.type || 'raw'}：${JSON.stringify(event).slice(0, 120)}`)
    assert.equal(event.scope, 'edit', 'scope 恒 edit（D11）')
    assert.equal(event.requestId, requestId)
    assert.ok(event.seq > seq, `seq 严格递增：${event.seq} !> ${seq}`)
    seq = event.seq
    assert.ok(typeof event.ts === 'string' && event.ts.length > 0, '事件应带 ts')
  }
  // 标准 SRT 序号行合法，不应出现 skipped warn；仍有载入成功日志。
  assert.equal(raw.events.some((e) => e.type === 'log' && e.level === 'warn'), false,
    '标准 SRT 不应报 skipped warn')
  const okLog = raw.events.find((e) => e.type === 'log' && e.level === 'ok')
  assert.ok(okLog, '应有载入成功日志')
  assert.equal(okLog.message, '载入 3 条字幕')
})

test('协议：仅真正垃圾行计入 skipped 并告警', async () => {
  const dir = tempDir('vt-editor-proto-skip-')
  const base = readText(makeSrtFixture(path.join(dir, 'clean.srt'), { variant: 'utf8-crlf' }))
  const src = path.join(dir, 'dirty.srt')
  fs.writeFileSync(src, '垃圾行\n' + base, 'utf8')
  const raw = await runEditorService(loadRequest(src))
  assertOk(raw, '带垃圾行 load')
  assert.equal(raw.envelope.result.meta.skippedLines, 1)
  assert.equal(raw.envelope.result.stats.nCues, 3)
  const skippedWarn = raw.events.find((e) => e.type === 'log' && e.level === 'warn')
  assert.ok(skippedWarn, '真垃圾行应产生 skipped warn 日志')
  assert.equal(skippedWarn.message, '跳过 1 行无法解析的条目')
})

test('协议负例：未知 action / params 未知字段 / params 携带 timeoutMs → invalid-request', async () => {
  const cues = [{ startMs: 1000, endMs: 4000, text: '第一句', speaker: '' }]

  const unknownAction = await runEditorService(
    transformRequest(cues, { type: 'no-such-action' } as any)
  )
  assertFailed(unknownAction, 'invalid-request', '未知 action')
  assert.ok(unknownAction.envelope.error.message.includes('action 类型未知'), 'message 逐字口径')
  assert.equal(unknownAction.envelope.op, 'editor.transform', 'op 回显')

  const unknownParam = await runEditorService({
    version: '1.0.0',
    requestId: uniqueRequestId('proto-bad'),
    op: 'editor.load',
    params: { file: 'C:\\nope.srt', unexpected: 1 } as any
  })
  assertFailed(unknownParam, 'invalid-request', 'params 未知字段')

  // 契约冻结：params 不携带 timeoutMs（additionalProperties:false）。
  const timeoutParam = await runEditorService({
    version: '1.0.0',
    requestId: uniqueRequestId('proto-bad'),
    op: 'editor.transform',
    params: { cues, action: { type: 'stats' }, timeoutMs: 1000 } as any
  })
  assertFailed(timeoutParam, 'invalid-request', 'params 携带 timeoutMs')

  const unknownOp = await runEditorService({
    version: '1.0.0',
    requestId: uniqueRequestId('proto-bad'),
    op: 'editor.noop',
    params: {}
  })
  assertFailed(unknownOp, 'invalid-request', '未知 op')
})

// ============================================================
// 9. schema 校验（输出对照 contracts/editor-service.schema.json）
// ============================================================

test('schema 校验：成功/失败信封与 NDJSON 事件对照 editor-service.schema.json（Python jsonschema）', async () => {
  const dir = tempDir('vt-editor-schema-')
  const src = makeSrtFixture(path.join(dir, 's.srt'), { variant: 'utf8-crlf' })

  const load = await runEditorService(loadRequest(src))
  assertOk(load, 'schema load')
  const save = await runEditorService(
    saveRequest({ file: path.join(dir, 'out.srt'), cues: FIXTURE_CUES, meta: { newline: '\r\n', hasBom: false }, mode: 'save' })
  )
  assertOk(save, 'schema save')
  const transform = await runEditorService(
    transformRequest([{ startMs: 1000, endMs: 4000, text: '第一句', speaker: '' }],
      { type: 'insert', atMs: 9000, durationMs: 1500, text: '新插入的一句' })
  )
  assertOk(transform, 'schema transform')
  const silent = makeVideoOnlyMedia(path.join(dir, 'silent.mp4'), { seconds: 1 })
  const wave = await runEditorService(waveformRequest(silent, 200))
  assertOk(wave, 'schema waveform')
  const bad = await runEditorService(transformRequest([], { type: 'no-such' } as any))
  assertFailed(bad, 'invalid-request', 'schema 失败信封')

  const instances: Array<{ name: string; ref: string | null; value: unknown }> = [
    { name: 'LoadSuccess', ref: null, value: load.envelope },
    { name: 'SaveSuccess', ref: null, value: save.envelope },
    { name: 'TransformSuccess', ref: null, value: transform.envelope },
    { name: 'WaveformSuccess(no-audio)', ref: null, value: wave.envelope },
    { name: 'ErrorEnvelope', ref: null, value: bad.envelope }
  ]
  const logEvent = [...load.events, ...save.events].find((e) => e.type === 'log')
  const progressEvent = [...wave.events].find((e) => e.type === 'progress')
  assert.ok(logEvent, '应有 log 事件可校验')
  instances.push({ name: 'LogEvent', ref: '#/$defs/LogEvent', value: logEvent })
  if (progressEvent) instances.push({ name: 'ProgressEvent', ref: '#/$defs/ProgressEvent', value: progressEvent })

  validateSchemaInstances(instances)
})

// ============================================================
// 10. 隔离负例：真实用户库 / 真实样式文件全程零写入
// ============================================================

test('隔离负例：真实学习库/样式文件 SHA256/size/mtime_ns 全程一致', () => {
  const after = realLibraryFingerprints()
  assert.ok(FINGERPRINT_BEFORE.kb, '真实学习库应存在')
  assertFingerprintsUnchanged(FINGERPRINT_BEFORE, after)
  // 全部临时产物隔离口径自检：服务数据根只可能是 HARNESS_DATA_ROOT。
  assert.ok(HARNESS_DATA_ROOT.includes(path.sep), `HARNESS_DATA_ROOT=${HARNESS_DATA_ROOT}`)
  assert.ok(!HARNESS_DATA_ROOT.startsWith(PYTHON_ROOT), '数据根不得指向 Python 工程根')
})
