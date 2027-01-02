/**
 * 字幕编辑页修复不变量单测（纯模型 / 无 DOM / 无 Electron）。
 *
 * 覆盖：
 * 1. 选区模型：越界丢弃、indexMap 重映射、点击多选保持；
 * 2. 历史模型：按轨分桶隔离、删轨销毁、maxDepth 上限；
 * 3. 反馈队列：同文案合并计数、maxVisible 裁剪、TTL 淘汰；
 * 4. 合成判据：burn / soft / mkv 统一判据与软封装来源提示；
 * 5. 视频点击窗口：单击延迟 toggle、双击立即触发、互斥判定；
 * 6. 文本与统计：⏎ 草稿保留 `/`、说话人归一、重叠/过短/可读性统计、前缀最大结束二分；
 * 7. 导出与合成路径：草稿键按文档作用域隔离、路径校验、失败不关窗、编码参数只在 burn 携带；
 * 8. 快捷键让位：输入类只放行 Ctrl+S，按钮类无修饰键放行原生键。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  clampSelection,
  mapSelectionAfterTransform,
  resolveCueClickSelection
} from '../../apps/desktop/src/renderer/src/features/edit/selection-model'
import { createHistoryModel } from '../../apps/desktop/src/renderer/src/features/edit/history-model'
import {
  dismissNoticeFromQueue,
  noticeTtlMs,
  pruneNotices,
  pushNoticeToQueue
} from '../../apps/desktop/src/renderer/src/features/edit/feedback-model'
import {
  canRunComposeAction,
  describeSoftPackSource,
  isSoftPackSubtitlePath
} from '../../apps/desktop/src/renderer/src/features/edit/compose-model'
import {
  VIDEO_CLICK_WINDOW_MS,
  shouldHandleDomVideoPointer,
  shouldHandleNativePlayerPointer,
  videoClickWindowStep
} from '../../apps/desktop/src/renderer/src/features/edit/video-pointer-model'
import {
  computeDisplayStats,
  countOverlaps,
  countReadabilityShort,
  countTooShort,
  firstVisibleIndex,
  formatCueTextDraft,
  nextCueIndex,
  normalizeSpeakerInput,
  normalizeTextDraft,
  prevCueIndex,
  speakerCount,
  speakerLabels,
  unassignedCount
} from '../../apps/desktop/src/renderer/src/features/edit/model'
import {
  exportDraftKey,
  resolveChosenPath,
  shouldCloseExportAfterSave,
  suggestExportPath,
  validateExportTargetPath
} from '../../apps/desktop/src/renderer/src/features/edit/export-model'
import {
  autoComposeName,
  buildComposeRequest,
  composeOutPath
} from '../../apps/desktop/src/renderer/src/features/edit/api'
import {
  isButtonLikeTarget,
  isEditableTarget,
  shouldYieldShortcut
} from '../../apps/desktop/src/renderer/src/features/edit/hooks/useEditorShortcuts'
import type { ComposeInputs, EditorCue } from '../../apps/desktop/src/renderer/src/features/edit/types'

function cue(startMs: number, endMs: number, text = 'x', speaker = ''): EditorCue {
  return { startMs, endMs, text, speaker }
}

/* ------------------------------------------------------------------ *
 * 1. 选区模型
 * ------------------------------------------------------------------ */

test('clampSelection：越界下标丢弃而非平移，anchor 合法时保留', () => {
  assert.deepEqual(clampSelection([0, 2, 5, -1, 2.5], 5, 3), { selection: [0, 2], anchor: 2 })
  assert.deepEqual(clampSelection([], 9, 2), { selection: [], anchor: null })
  assert.deepEqual(clampSelection([1, 0], 0, 2), { selection: [0, 1], anchor: 0 })
  assert.deepEqual(clampSelection([3], 3, 0), { selection: [], anchor: null })
})

test('mapSelectionAfterTransform：按 indexMap 精确映射并去重 / 过滤 -1', () => {
  // 旧 0→新 2，旧 1 已删除，旧 2→新 0。
  const mapped = mapSelectionAfterTransform([0, 1, 2], 0, { indexMap: [2, -1, 0] })
  assert.deepEqual(mapped, { selection: [0, 2], anchor: 2 })
  // 合并：旧 0/1 都映射到新 1（去重），旧 2 删除。
  const merged = mapSelectionAfterTransform([0, 1, 2], 1, { indexMap: [1, 1, -1] })
  assert.deepEqual(merged, { selection: [1], anchor: 1 })
  // 越界 / 负数被丢弃。
  const dropped = mapSelectionAfterTransform([0, 5, -1], 5, { indexMap: [0, -1] })
  assert.deepEqual(dropped, { selection: [0], anchor: 0 })
})

test('mapSelectionAfterTransform：无 indexMap 时多选部分越界保守只保留首项', () => {
  const view = [cue(0, 100), cue(100, 200)]
  const partial = mapSelectionAfterTransform([0, 2], 2, { cues: view })
  assert.deepEqual(partial, { selection: [0], anchor: 0 })
  const whole = mapSelectionAfterTransform([0, 1], 1, { cues: [cue(0, 1), cue(1, 2), cue(2, 3)] })
  assert.deepEqual(whole, { selection: [0, 1], anchor: 1 })
})

test('resolveCueClickSelection：普通点击多选项保持多选，点击空白项才收敛单选', () => {
  assert.deepEqual(resolveCueClickSelection([0, 2], 0, 2, 3, false), { selection: [0, 2], anchor: 2 })
  assert.deepEqual(resolveCueClickSelection([0, 2], 0, 1, 3, false), { selection: [1], anchor: 1 })
  assert.deepEqual(resolveCueClickSelection([0, 2], 0, 1, 3, true), { selection: [0, 1, 2], anchor: 0 })
  assert.deepEqual(resolveCueClickSelection([0, 2], 0, 2, 3, true), { selection: [0], anchor: 0 })
  assert.deepEqual(resolveCueClickSelection([0], 0, 9, 3, false), { selection: [0], anchor: 0 })
})

/* ------------------------------------------------------------------ *
 * 2. 历史模型（按轨隔离）
 * ------------------------------------------------------------------ */

test('history：按 trackId 分桶隔离，切轨互不污染，删轨销毁对应桶', () => {
  const model = createHistoryModel(10)
  const a1 = [cue(0, 100)]
  const a2 = [cue(0, 200)]
  const b1 = [cue(1000, 1100)]
  model.push('A', '改起点', a1)
  model.push('B', '改终点', b1)
  assert.equal(model.bucketSizes('A').past, 1)
  assert.equal(model.bucketSizes('B').past, 1)
  assert.equal(model.peek('A').undo?.label, '改起点')
  assert.equal(model.peek('B').undo?.label, '改终点')

  const undoneA = model.undo('A', a2)
  assert.equal(undoneA?.label, '改起点')
  assert.deepEqual(undoneA?.cues, a1)
  assert.equal(model.peek('A').undo, null)
  assert.equal(model.peek('B').undo?.label, '改终点', '撤销 A 不影响 B 的栈')
  assert.equal(model.peek('B').redo, null)

  const redoneA = model.redo('A', a1)
  assert.deepEqual(redoneA?.cues, a2)
  model.forgetTrack('A')
  assert.deepEqual(model.bucketSizes('A'), { past: 0, future: 0 })
  assert.equal(model.peek('A').undo, null)
  assert.equal(model.peek('B').undo?.label, '改终点', '删除 A 不影响 B')
})

test('history：无激活轨不压栈不弹出；maxDepth 裁剪最旧记录', () => {
  const model = createHistoryModel(3)
  model.push(null, '空轨', [cue(0, 1)])
  assert.deepEqual(model.undo(null, []), null)
  assert.deepEqual(model.peek(null), { undo: null, redo: null })
  for (let i = 0; i < 5; i += 1) model.push('T', `步骤${i}`, [cue(i, i + 1)])
  assert.equal(model.bucketSizes('T').past, 3)
  const top = model.undo('T', [cue(9, 10)])
  assert.equal(top?.label, '步骤4')
  assert.equal(model.undo('T', [])?.label, '步骤3')
  assert.equal(model.undo('T', [])?.label, '步骤2')
  assert.equal(model.undo('T', []), null, '最旧的两条已被 maxDepth 裁掉')
})

/* ------------------------------------------------------------------ *
 * 3. 反馈队列
 * ------------------------------------------------------------------ */

test('notice：3 秒内同文案同级合并计数，dim 不入队，超 4 条丢最老', () => {
  let list = pushNoticeToQueue([], { text: '保存失败', level: 'err', now: 1000 })
  list = pushNoticeToQueue(list, { text: '保存失败', level: 'err', now: 2000 })
  assert.equal(list.length, 1)
  assert.equal(list[0].count, 2)
  assert.equal(list[0].expiresAt, 2000 + noticeTtlMs('err'))
  // 超出合并窗口后另起一条。
  list = pushNoticeToQueue(list, { text: '保存失败', level: 'err', now: 7000 })
  assert.equal(list.length, 2)
  // dim 不入队。
  const before = list
  list = pushNoticeToQueue(list, { text: '已切换', level: 'dim', now: 7100 })
  assert.deepEqual(list, before)
  // 超过 4 条裁掉最老。
  for (let i = 0; i < 5; i += 1) {
    list = pushNoticeToQueue(list, { text: `提示${i}`, level: 'warn', now: 8000 + i })
  }
  assert.equal(list.length, 4)
  assert.equal(list.some((item) => item.text === '保存失败'), false)
  // 手动关闭 + 过期清理。
  const firstId = list[0].id
  assert.equal(dismissNoticeFromQueue(list, firstId).some((item) => item.id === firstId), false)
  const alive = pruneNotices(list, list[0].expiresAt + 1)
  assert.equal(alive.some((item) => item.id === list[0].id), false)
  assert.equal(noticeTtlMs('warn'), 8000)
  assert.equal(noticeTtlMs('info'), 3000)
})

/* ------------------------------------------------------------------ *
 * 4. 合成判据
 * ------------------------------------------------------------------ */

function composeBase(patch: Partial<ComposeInputs> = {}): ComposeInputs {
  return { video: 'D:\\v.mp4', sub: 'D:\\s.srt', audio: '', mode: 'soft', outDir: '', outName: '', ...patch }
}

test('canRunComposeAction：burn 查可见轨非空文本；soft/mkv 查 .srt/.ass 来源', () => {
  const emptyTracks = [{ cues: [cue(0, 100, '   ')], kind: 'subtitle' as const }]
  const textTracks = [{ cues: [cue(0, 100, '你好')], kind: 'subtitle' as const }]
  assert.equal(canRunComposeAction(composeBase({ video: '' }), textTracks).ok, false)
  assert.equal(canRunComposeAction(composeBase({ mode: 'burn', sub: '' }), emptyTracks).ok, false)
  assert.equal(canRunComposeAction(composeBase({ mode: 'burn', sub: '' }), textTracks).ok, true)

  const noSub = canRunComposeAction(composeBase({ sub: '' }), textTracks, null)
  assert.equal(noSub.ok, false)
  assert.match(noSub.reason, /软封装需要/)
  assert.equal(canRunComposeAction(composeBase({ sub: '' }), textTracks, 'D:\\ep.ass').ok, true)
  assert.equal(canRunComposeAction(composeBase({ mode: 'mkv', sub: 'D:\\ep.ass' }), []).ok, true)

  const danmaku = canRunComposeAction(composeBase({ sub: 'D:\\chat.live_chat.json' }), [])
  assert.equal(danmaku.ok, false)
  assert.match(danmaku.reason, /弹幕轨需先另存为 SRT/)
  const txt = canRunComposeAction(composeBase({ sub: 'D:\\notes.txt' }), [])
  assert.equal(txt.ok, false)
})

test('describeSoftPackSource / isSoftPackSubtitlePath：软封装来源事实行', () => {
  assert.equal(isSoftPackSubtitlePath('D:\\a.ass'), true)
  assert.equal(isSoftPackSubtitlePath('D:\\a.jsonl'), false)
  assert.equal(isSoftPackSubtitlePath(null), false)
  assert.equal(describeSoftPackSource('D:\\ep01.srt', 'subtitle', 2).invalid, false)
  assert.match(describeSoftPackSource('D:\\ep01.srt', 'subtitle', 2).text, /ep01\.srt/)
  const danmaku = describeSoftPackSource('D:\\chat.jsonl', 'danmaku', 1)
  assert.equal(danmaku.invalid, true)
  assert.match(danmaku.text, /弹幕轨需先另存为 SRT/)
  assert.equal(describeSoftPackSource(null, 'subtitle', 1).invalid, true)
})

/* ------------------------------------------------------------------ *
 * 5. 视频点击窗口
 * ------------------------------------------------------------------ */

test('videoClickWindowStep：单击窗口到期 toggle，窗口内第二次按下立即 double', () => {
  const t0 = 1000
  let step = videoClickWindowStep({ pendingAt: null }, { type: 'down', now: t0 })
  assert.equal(step.effect, 'schedule')
  assert.equal(step.state.pendingAt, t0)

  const early = videoClickWindowStep(step.state, { type: 'tick', now: t0 + VIDEO_CLICK_WINDOW_MS - 1 })
  assert.equal(early.effect, 'none')
  const due = videoClickWindowStep(step.state, { type: 'tick', now: t0 + VIDEO_CLICK_WINDOW_MS })
  assert.equal(due.effect, 'toggle')
  assert.equal(due.state.pendingAt, null)

  const dbl = videoClickWindowStep(step.state, { type: 'down', now: t0 + 120 })
  assert.equal(dbl.effect, 'double')
  assert.equal(dbl.state.pendingAt, null)

  const reset = videoClickWindowStep(step.state, { type: 'reset' })
  assert.deepEqual(reset.state, { pendingAt: null })
})

test('视频区点击互斥：coveredByPlayer 时只走原生 player:pointer，否则只走 DOM', () => {
  assert.equal(shouldHandleDomVideoPointer(false), true)
  assert.equal(shouldHandleDomVideoPointer(true), false)
  assert.equal(shouldHandleNativePlayerPointer(true), true)
  assert.equal(shouldHandleNativePlayerPointer(false), false)
})

/* ------------------------------------------------------------------ *
 * 6. 文本与统计
 * ------------------------------------------------------------------ */

test('文本草稿：⏎ 仅表示换行，普通斜杠 / 原样保留', () => {
  assert.equal(formatCueTextDraft('10/12 A/B\n第二行'), '10/12 A/B⏎第二行')
  assert.equal(normalizeTextDraft('10/12 A/B⏎第二行'), '10/12 A/B\n第二行')
  assert.equal(normalizeTextDraft('  https://a.b/c/d  '), 'https://a.b/c/d')
  assert.equal(normalizeTextDraft('a\r\nb'), 'a\nb')
  assert.equal(normalizeTextDraft('   '), '')
  // 往返不变（含换行与斜杠混合）
  const original = '10/12 A/B\n第二行 a/b'
  assert.equal(normalizeTextDraft(formatCueTextDraft(original)), original)
})

test('normalizeSpeakerInput：归一说话人编号，非法格式返回 null', () => {
  assert.equal(normalizeSpeakerInput('1'), '说话人1')
  assert.equal(normalizeSpeakerInput('说话人 2'), '说话人2')
  assert.equal(normalizeSpeakerInput('[说话人3]'), '说话人3')
  assert.equal(normalizeSpeakerInput('【4】'), '说话人4')
  assert.equal(normalizeSpeakerInput(''), '')
  assert.equal(normalizeSpeakerInput('  '), '')
  assert.equal(normalizeSpeakerInput('0'), null)
  assert.equal(normalizeSpeakerInput('10000'), null)
  assert.equal(normalizeSpeakerInput('张三'), null)
})

test('说话人统计：排除空 / 弹幕 / SuperChat；无归属按空标签计', () => {
  const cues = [cue(0, 10, 'a', '说话人1'), cue(10, 20, 'b', '说话人2'), cue(20, 30, 'c', ''), cue(30, 40, 'd', '说话人1')]
  assert.deepEqual(speakerLabels(cues), ['说话人1', '说话人2'])
  assert.equal(speakerCount(cues), 2)
  assert.equal(unassignedCount(cues), 1)
  const danmaku = [cue(0, 10, 'a', '弹幕'), cue(10, 20, 'b', 'SuperChat'), cue(20, 30, 'c', '说话人1')]
  assert.equal(speakerCount(danmaku), 1)
  assert.equal(unassignedCount(danmaku), 0)
})

test('统计口径：重叠与引擎一致；过短 <40ms 不滤文本；可读性偏短 <1s', () => {
  const overlapping = [cue(0, 60000), cue(2000, 3000), cue(4000, 5000)]
  assert.equal(countOverlaps(overlapping), 3)
  assert.equal(countOverlaps([cue(0, 1000), cue(1000, 2000)]), 0, '端点相接不算重叠')
  assert.equal(countOverlaps([cue(0, 1000)]), 0)
  assert.equal(countOverlaps([]), 0)

  assert.equal(countTooShort([cue(0, 39, '')]), 1)
  assert.equal(countTooShort([cue(0, 40, 'x')]), 0)
  assert.equal(countReadabilityShort([cue(0, 999), cue(1000, 2000)]), 1)

  const stats = computeDisplayStats([cue(0, 100, 'ab'), cue(1000, 2000, 'cd'), cue(3000, 3010, '')])
  assert.equal(stats.nCues, 3)
  assert.equal(stats.totalChars, 4)
  assert.equal(stats.tooShort, 1)
  assert.equal(stats.overlaps, 0)
})

test('firstVisibleIndex：前缀最大结束二分不漏绘跨区重叠长字幕', () => {
  const overlapping = [cue(0, 60000), cue(2000, 3000), cue(4000, 5000)]
  assert.equal(firstVisibleIndex(overlapping, 0), 0)
  assert.equal(firstVisibleIndex(overlapping, 30000), 0, '长字幕覆盖 30000ms 时不得跳到 2000ms 之后的短条')
  assert.equal(firstVisibleIndex(overlapping, 60000), 3, '所有结束 <= fromMs 时返回末尾')
  const normal = [cue(0, 1000), cue(2000, 3000)]
  assert.equal(firstVisibleIndex(normal, -1), 0)
  assert.equal(firstVisibleIndex(normal, 1500), 1)
  assert.equal(firstVisibleIndex(normal, 3000), 2)
  assert.equal(firstVisibleIndex([], 0), 0)
})

test('prevCueIndex / nextCueIndex：有选区按相邻条，无选区按播放头定位', () => {
  const list = [cue(1000, 2000), cue(3000, 4000), cue(5000, 6000)]
  assert.equal(prevCueIndex(list, 2), 1)
  assert.equal(prevCueIndex(list, 0), 0)
  assert.equal(prevCueIndex(list, null, 3500), 1)
  assert.equal(prevCueIndex(list, null, 500), 0)
  assert.equal(prevCueIndex(list, null, 9000), 2)
  assert.equal(prevCueIndex([], null, 0), -1)

  assert.equal(nextCueIndex(list, 0), 1)
  assert.equal(nextCueIndex(list, 2), 2)
  assert.equal(nextCueIndex(list, null, 0), 0)
  assert.equal(nextCueIndex(list, null, 3500), 2)
  assert.equal(nextCueIndex(list, null, 9999), 2)
  assert.equal(nextCueIndex([], null, 0), -1)
})

/* ------------------------------------------------------------------ *
 * 7. 导出 / 合成路径
 * ------------------------------------------------------------------ */

test('exportDraftKey：save 与 export-srt 不串键，scopeKey 区分不同文档', () => {
  assert.notEqual(exportDraftKey('save', 'subtitle', 'srt'), exportDraftKey('export-srt', 'subtitle', 'srt'))
  const keyA = exportDraftKey('save', 'subtitle', 'srt', 'track-a')
  const keyB = exportDraftKey('save', 'subtitle', 'srt', 'track-b')
  assert.notEqual(keyA, keyB)
  const draft = { key: keyA, path: 'D:\\out\\a.srt' }
  assert.equal(resolveChosenPath(draft, keyA), 'D:\\out\\a.srt')
  assert.equal(resolveChosenPath(draft, keyB), null)
  assert.equal(exportDraftKey(false, 'subtitle', 'srt', 'track-a'), 'closed')
})

test('validateExportTargetPath / suggestExportPath：路径校验与尾点清理', () => {
  assert.deepEqual(validateExportTargetPath('D:\\out\\ep01.srt', 'srt'), { ok: true })
  assert.deepEqual(validateExportTargetPath('/home/u/ep01.ass', 'ass'), { ok: true })
  assert.deepEqual(validateExportTargetPath('\\\\srv\\share\\ep01.srt', 'srt'), { ok: true })
  const empty = validateExportTargetPath('   ', 'srt')
  assert.equal(empty.ok, false)
  const relative = validateExportTargetPath('out/ep01.srt', 'srt')
  assert.equal(relative.ok, false)
  const mismatch = validateExportTargetPath('D:\\out\\ep01.mp4', 'srt')
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.ok ? '' : mismatch.message, /\.srt/)
  assert.equal(suggestExportPath('D:\\media\\ep01. .mp4', 'save'), 'D:\\media\\ep01.srt')
})

test('shouldCloseExportAfterSave：仅成功才关闭导出模态', () => {
  assert.equal(shouldCloseExportAfterSave({ ok: true }), true)
  assert.equal(shouldCloseExportAfterSave({ ok: false }), false)
})

test('buildComposeRequest：编码参数与 removeSubAfter 只在 burn 携带；soft/mkv 不重编码', () => {
  const soft = buildComposeRequest(composeBase())
  assert.equal(soft.mode, 'soft')
  assert.equal(soft.container, 'mp4')
  assert.equal('encoder' in soft, false)
  assert.equal('crf' in soft, false)
  assert.equal('preset' in soft, false)
  assert.equal('removeSubAfter' in soft, false)

  const softAudio = buildComposeRequest(composeBase({ audio: 'D:\\a.m4a' }))
  assert.equal(softAudio.audio, 'D:\\a.m4a')
  assert.equal('encoder' in softAudio, false, 'soft + 音轨不得带编码参数（不走硬烧）')
  assert.equal('removeSubAfter' in softAudio, false)

  const mkv = buildComposeRequest(composeBase({ mode: 'mkv', sub: 'D:\\ep.ass' }))
  assert.equal(mkv.mode, 'soft')
  assert.equal(mkv.container, 'mkv')

  const burn = buildComposeRequest(composeBase({ mode: 'burn', qualityPreset: 'balanced', removeSubAfter: true }))
  assert.equal(burn.mode, 'burn')
  assert.equal(burn.encoder, 'libx264')
  assert.equal(burn.crf, 22)
  assert.equal(burn.preset, 'medium')
  assert.equal(burn.bitrate, 0)
  assert.equal(burn.tenBit, false)
  assert.equal(burn.removeSubAfter, true)

  const custom = buildComposeRequest(
    composeBase({
      mode: 'burn',
      qualityPreset: 'custom',
      encoder: 'libx265',
      crf: 18,
      preset: 'slow',
      bitrate: 1500,
      tenBit: true
    })
  )
  assert.equal(custom.encoder, 'libx265')
  assert.equal(custom.crf, 18)
  assert.equal(custom.preset, 'slow')
  assert.equal(custom.bitrate, 1500)
  assert.equal(custom.tenBit, true)
  assert.equal('removeSubAfter' in custom, false)
})

test('composeOutPath / autoComposeName：尾点尾空格清理，扩展名跟随模式', () => {
  assert.equal(autoComposeName('D:\\v. .mp4', 'soft'), 'v.composed.mp4')
  assert.equal(autoComposeName('D:\\v.mp4', 'mkv'), 'v.composed.mkv')
  assert.equal(autoComposeName('', 'soft'), '')
  assert.equal(
    composeOutPath(composeBase({ outDir: 'D:\\out\\', outName: 'ep. ', mode: 'soft' })),
    'D:\\out\\ep.mp4'
  )
  assert.equal(
    composeOutPath(composeBase({ outDir: 'D:\\out', outName: '', video: 'D:\\v.mp4', mode: 'mkv' })),
    'D:\\out\\v.composed.mkv'
  )
  assert.equal(composeOutPath(composeBase({ outDir: '' })), '')
})

/* ------------------------------------------------------------------ *
 * 8. 快捷键让位
 * ------------------------------------------------------------------ */

test('快捷键让位：输入类只放行 Ctrl+S；按钮类无修饰键放行原生键', () => {
  const input = { tagName: 'INPUT' }
  const button = { tagName: 'BUTTON' }
  const div = { tagName: 'DIV' }
  assert.equal(isEditableTarget(input), true)
  assert.equal(isEditableTarget(div), false)
  assert.equal(isButtonLikeTarget(button), true)
  assert.equal(shouldYieldShortcut(input, 'a', true), true, '输入框内 Ctrl+A 交还文本全选')
  assert.equal(shouldYieldShortcut(input, 's', true), false, '输入框内 Ctrl+S 仍触发保存')
  assert.equal(shouldYieldShortcut(input, ' ', false), true)
  assert.equal(shouldYieldShortcut(button, ' ', false), true, '按钮内空格交给原生点击')
  assert.equal(shouldYieldShortcut(button, 'Enter', false), true)
  assert.equal(shouldYieldShortcut(button, ' ', true), false, '带修饰键不视为原生键')
  assert.equal(shouldYieldShortcut(div, ' ', false), false)
})
