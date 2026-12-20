
/**
 * test:voiceprint:refilter —— ASR Agent JSONL 0 重转写重算（节点 17）。
 *
 * 覆盖：
 * 1. 阈值判定 keep/review/drop 边界（>=threshold / <low / 中间与 NaN → review）；
 * 2. precision vs recall 成品集合与 `_待复核.srt` 落盘差异；
 * 3. SRT 版式与 `ASRData.to_srt` 对齐（HH:MM:SS,mmm、块间空行、LF 无 BOM）；
 * 4. 熔断：keepRatio < minKeepRatio → 成品不写，候选落 `_疑似误杀.srt`，原 SRT 不动；
 * 5. 阈值优先级：explicit > selection.threshold_override > 模板 calib（多模板取窄）> 出厂；
 * 6. 失败路径：空模板 / 文件缺失 / 坏 JSONL 一律 ok:false 不落任何文件。
 *
 * 运行：node --import tsx --test tools/voiceprint/refilter-jsonl.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  formatSrtTimestamp,
  parseSubtitleAgentJsonl,
  refilterFromJsonl,
  renderRowsSrt,
  renderRowsVtt,
  resolveRefilterThresholds,
  summarizeRefilter,
  type RefilterSubtitleRow,
  type VoiceprintRefilterPolicy
} from '../../apps/desktop/src/main/services/voiceprint-filter'

const createdDirs: string[] = []

function tempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vt_refilter_${tag}_`))
  createdDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function row(id: number, simScore: number | null, extra: Partial<RefilterSubtitleRow> = {}): RefilterSubtitleRow {
  const startMs = extra.startMs ?? (id - 1) * 2000
  return {
    id,
    startMs,
    endMs: extra.endMs ?? startMs + 900,
    text: extra.text ?? `line ${id}`,
    simScore,
    speakerId: extra.speakerId ?? 'host'
  }
}

function policy(overrides: Partial<VoiceprintRefilterPolicy> = {}): VoiceprintRefilterPolicy {
  return { templates: ['EmiMatcha'], mode: 'precision', ...overrides }
}

function writeJsonl(dir: string, rows: RefilterSubtitleRow[], name = 'subtitle.agent.jsonl'): string {
  const file = path.join(dir, name)
  const text = rows
    .map((r) =>
      JSON.stringify({
        schemaVersion: 1,
        id: r.id,
        startMs: r.startMs,
        endMs: r.endMs,
        text: r.text,
        lang: 'zh',
        chunkId: 'c0001',
        engine: 'local',
        track: 'COMMENTARY',
        speakerId: r.speakerId,
        simScore: r.simScore,
        cluster: 'c0',
        flags: []
      })
    )
    .join('\n')
  fs.writeFileSync(file, `${text}\n`, 'utf8')
  return file
}

test('summarizeRefilter：precision 默认阈值 0.55/0.45，边界与 NaN 归类正确', () => {
  const rows = [
    row(1, 0.9),
    row(2, 0.55), // 等于 threshold → keep
    row(3, 0.5), // 中间 → review
    row(4, 0.45), // 等于 low（不小于）→ review
    row(5, 0.44), // < low → drop
    row(6, null) // 无分数 → review
  ]
  const res = summarizeRefilter(rows, policy({ srtPath: path.join('X:', 'demo.srt') }))
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.total, 6)
  assert.equal(res.stats.keep, 2)
  assert.equal(res.stats.review, 3)
  assert.equal(res.stats.drop, 1)
  assert.equal(res.stats.keptTotal, 2)
  assert.equal(res.stats.mode, 'precision')
  assert.equal(res.stats.threshold, 0.55)
  assert.equal(res.stats.thresholdSource, 'factory')
  assert.equal(res.stats.aborted, false)
  assert.deepEqual(res.kept.map((r) => r.id), [1, 2])
  assert.deepEqual(res.review.map((r) => r.id), [3, 4, 6])
  assert.deepEqual(res.dropped.map((r) => r.id), [5])
  assert.deepEqual(
    res.decisions.map((d) => d.state),
    ['keep', 'keep', 'review', 'review', 'drop', 'review']
  )
  assert.equal(res.stats.out, path.join('X:', 'demo_主播.srt'))
})

test('summarizeRefilter：recall 成品 = keep + review，保持时间顺序', () => {
  const rows = [row(1, 0.9), row(2, 0.5), row(3, 0.1), row(4, 0.8)]
  const res = summarizeRefilter(rows, policy({ mode: 'recall', outPath: path.join('X:', 'demo_主播.srt') }))
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.mode, 'recall')
  assert.equal(res.stats.keptTotal, 3)
  assert.deepEqual(res.kept.map((r) => r.id), [1, 2, 4])
  assert.equal(res.stats.keepRatio, 0.75)
})

test('summarizeRefilter：显式阈值生效；keepRatio < minKeepRatio → aborted 且不写成品', () => {
  const rows = [row(1, 0.9), row(2, 0.2), row(3, 0.1)]
  const res = summarizeRefilter(
    rows,
    policy({ threshold: 0.8, low: 0.5, minKeepRatio: 0.5, outPath: path.join('X:', 'demo_主播.srt') })
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.threshold, 0.8)
  assert.equal(res.stats.thresholdSource, 'explicit')
  assert.equal(res.stats.keep, 1)
  assert.ok(Math.abs(res.stats.keepRatio - 1 / 3) < 1e-9)
  assert.equal(res.stats.aborted, true)
  assert.equal(res.stats.out, null)
  // 纯函数只做推导：keptPath 不预填（实际落盘路径由 refilterFromJsonl 写盘后回填）
  assert.equal(res.stats.keptPath, null)
})

test('summarizeRefilter：纯函数不碰磁盘（不存在的目录下熔断分支照常计算）', () => {
  const rows = [row(1, 0.9), row(2, 0.2), row(3, 0.1)]
  const res = summarizeRefilter(
    rows,
    policy({
      threshold: 0.8,
      low: 0.5,
      minKeepRatio: 0.5,
      outPath: path.join('Q:', 'no-such-dir', 'demo_主播.srt')
    })
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.aborted, true)
  assert.equal(res.stats.keptPath, null)
  assert.equal(res.stats.reviewPath, null)
})

test('formatSrtTimestamp / renderRowsSrt 与 ASRData.to_srt 版式一致', () => {
  assert.equal(formatSrtTimestamp(0), '00:00:00,000')
  assert.equal(formatSrtTimestamp(3723456), '01:02:03,456')
  assert.equal(formatSrtTimestamp(59999), '00:00:59,999')
  const srt = renderRowsSrt([
    { startMs: 0, endMs: 1000, text: '第一句' },
    { startMs: 2000, endMs: 3250, text: '第二句' }
  ])
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n2\n00:00:02,000 --> 00:00:03,250\n第二句\n')
  assert.ok(!srt.startsWith('\uFEFF'))
  assert.ok(!srt.includes('\r\n'))

  const vtt = renderRowsVtt([
    { startMs: 0, endMs: 1000, text: '第一句，带逗号' },
    { startMs: 2000, endMs: 3250, text: 'second, with comma' }
  ])
  assert.equal(
    vtt,
    'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n第一句，带逗号\n\n' +
      '2\n00:00:02.000 --> 00:00:03.250\nsecond, with comma\n'
  )
  assert.ok(!/^\d{2}:\d{2}:\d{2},\d{3} -->/m.test(vtt), '仅时间戳行逗号改为点号')
  assert.ok(vtt.includes('第一句，带逗号') && vtt.includes('second, with comma'), '正文逗号保持原样')
})

test('refilterFromJsonl：precision 写 _主播.srt 与 _待复核.srt，原 SRT 不动', () => {
  const dir = tempDir('precision')
  const srt = path.join(dir, 'ep01.srt')
  fs.writeFileSync(srt, '原字幕原样保留', 'utf8')
  const jsonl = writeJsonl(dir, [row(1, 0.9), row(2, 0.82), row(3, 0.5), row(4, 0.1)])
  const res = refilterFromJsonl(jsonl, policy({ srtPath: srt, mode: 'precision' }))
  assert.equal(res.ok, true)
  if (!res.ok) return
  const out = path.join(dir, 'ep01_主播.srt')
  assert.equal(res.stats.out, out)
  assert.equal(res.stats.keptPath, null)
  assert.equal(res.stats.keep, 2)
  assert.equal(res.stats.review, 1)
  assert.equal(res.stats.drop, 1)
  assert.equal(
    fs.readFileSync(out, 'utf8'),
    '1\n00:00:00,000 --> 00:00:00,900\nline 1\n\n2\n00:00:02,000 --> 00:00:02,900\nline 2\n'
  )
  // 与 Python `_review_path(out_path)` 同规则：后缀加在成品（_主播）stem 后
  const reviewPath = path.join(dir, 'ep01_主播_待复核.srt')
  assert.equal(res.stats.reviewPath, reviewPath)
  assert.equal(fs.readFileSync(reviewPath, 'utf8'), '1\n00:00:04,000 --> 00:00:04,900\nline 3\n')
  assert.equal(fs.readFileSync(srt, 'utf8'), '原字幕原样保留')
  // 原子写：落盘完成后不残留 .tmp- 临时文件
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('.tmp-')), [])

  // 再跑一次（改阈值）：_待复核 已存在 → 写 _待复核_1.srt，不覆盖上一份
  const again = refilterFromJsonl(jsonl, policy({ srtPath: srt, mode: 'precision', threshold: 0.555, low: 0.3 }))
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(again.stats.reviewPath, path.join(dir, 'ep01_主播_待复核_1.srt'))
  assert.equal(again.stats.keep, 2)
  assert.equal(again.stats.review, 1) // 0.5 现在在 0.555~0.3 存疑区 → still review
  assert.ok(fs.existsSync(path.join(dir, 'ep01_主播_待复核_1.srt')))
})

test('refilterFromJsonl：recall 写 keep+review 成品，不产生 _待复核.srt', () => {
  const dir = tempDir('recall')
  const jsonl = writeJsonl(dir, [row(1, 0.9), row(2, 0.5), row(3, 0.1)])
  const res = refilterFromJsonl(jsonl, policy({ outPath: path.join(dir, 'out.srt'), mode: 'recall' }))
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.mode, 'recall')
  assert.equal(res.stats.keptTotal, 2)
  assert.equal(res.stats.reviewPath, null)
  assert.ok(!fs.existsSync(path.join(dir, 'out_待复核.srt')))
  const text = fs.readFileSync(path.join(dir, 'out.srt'), 'utf8')
  assert.ok(text.includes('line 1') && text.includes('line 2'))
  assert.ok(!text.includes('line 3'))
})

test('refilterFromJsonl：熔断时不写成品，候选写 _疑似误杀.srt，原 SRT 不动', () => {
  const dir = tempDir('aborted')
  const srt = path.join(dir, 'ep01.srt')
  fs.writeFileSync(srt, '原字幕原样保留', 'utf8')
  const jsonl = writeJsonl(dir, [row(1, 0.9), row(2, 0.2), row(3, 0.1), row(4, 0.15)])
  const res = refilterFromJsonl(jsonl, policy({ srtPath: srt, minKeepRatio: 0.5 }))
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.aborted, true)
  assert.equal(res.stats.out, null)
  assert.ok(!fs.existsSync(path.join(dir, 'ep01_主播.srt')))
  assert.equal(res.stats.keptPath, path.join(dir, 'ep01_主播_疑似误杀.srt'))
  assert.equal(fs.readFileSync(res.stats.keptPath as string, 'utf8'), '1\n00:00:00,000 --> 00:00:00,900\nline 1\n')
  assert.equal(fs.readFileSync(srt, 'utf8'), '原字幕原样保留')
})

test('阈值优先级：explicit > selection.threshold_override > 模板 calib（取窄）> 出厂', () => {
  const dir = tempDir('thr')
  const vpDir = path.join(dir, 'voiceprint')
  fs.mkdirSync(vpDir, { recursive: true })

  // 出厂
  const factory = resolveRefilterThresholds(policy())
  assert.equal(factory.ok, true)
  if (factory.ok) {
    assert.equal(factory.threshold, 0.55)
    assert.equal(factory.low, 0.45)
    assert.equal(factory.source, 'factory')
  }

  // 模板 calib：A(0.8,0.5) + B(0.6,0.4) → threshold=min=0.6，low=max=0.5
  fs.writeFileSync(path.join(vpDir, 'A.json'), JSON.stringify({ name: 'A', calib: { threshold: 0.8, low: 0.5 } }))
  fs.writeFileSync(path.join(vpDir, 'B.json'), JSON.stringify({ name: 'B', calib: { threshold: 0.6, low: 0.4 } }))
  const calib = resolveRefilterThresholds(policy({ templates: ['A', 'B'], voiceprintDir: vpDir }))
  assert.equal(calib.ok, true)
  if (calib.ok) {
    assert.equal(calib.threshold, 0.6)
    assert.equal(calib.low, 0.5)
    assert.equal(calib.source, 'template_calib')
  }

  // 只给 threshold：low 回落到模板 calib 的 max(0.5)
  const partial = resolveRefilterThresholds(policy({ templates: ['A', 'B'], voiceprintDir: vpDir, threshold: 0.9 }))
  assert.equal(partial.ok, true)
  if (partial.ok) {
    assert.equal(partial.threshold, 0.9)
    assert.equal(partial.low, 0.5)
    assert.equal(partial.source, 'explicit')
  }

  // selection.json threshold_override 压过模板 calib
  fs.writeFileSync(
    path.join(vpDir, 'selection.json'),
    JSON.stringify({ auto_filter: true, enabled: ['A'], threshold_override: { threshold: 0.7, low: 0.3 } })
  )
  const override = resolveRefilterThresholds(policy({ templates: ['A', 'B'], voiceprintDir: vpDir }))
  assert.equal(override.ok, true)
  if (override.ok) {
    assert.equal(override.threshold, 0.7)
    assert.equal(override.low, 0.3)
    assert.equal(override.source, 'global_override')
  }

  // 交互微调 thresholdOverride 压过 selection
  const tweak = resolveRefilterThresholds(
    policy({ templates: ['A'], voiceprintDir: vpDir, thresholdOverride: { threshold: 0.65, low: 0.55 } })
  )
  assert.equal(tweak.ok, true)
  if (tweak.ok) {
    assert.equal(tweak.threshold, 0.65)
    assert.equal(tweak.low, 0.55)
    assert.equal(tweak.source, 'explicit')
  }

  // 非法阈值（low > threshold）
  const bad = resolveRefilterThresholds(policy({ threshold: 0.2, low: 0.5 }))
  assert.equal(bad.ok, false)
})

test('失败路径：空模板 / 文件缺失 / 坏 JSONL 一律 ok:false，不落任何文件', () => {
  const dir = tempDir('fail')
  const jsonl = writeJsonl(dir, [row(1, 0.9)])

  const noTpl = refilterFromJsonl(jsonl, { templates: [], srtPath: path.join(dir, 'ep01.srt') })
  assert.equal(noTpl.ok, false)
  if (!noTpl.ok) assert.equal(noTpl.code, 'invalid-request')

  const missing = refilterFromJsonl(path.join(dir, 'nope.jsonl'), policy({ srtPath: path.join(dir, 'ep01.srt') }))
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.code, 'engine-error')

  const badFile = path.join(dir, 'bad.jsonl')
  fs.writeFileSync(badFile, '{"id":1,"startMs":0,"endMs":1,"text":"ok"}\nnot-json\n', 'utf8')
  const bad = refilterFromJsonl(badFile, policy({ srtPath: path.join(dir, 'ep01.srt') }))
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.code, 'engine-error')

  assert.ok(!fs.existsSync(path.join(dir, 'ep01_主播.srt')))
  assert.ok(!fs.existsSync(path.join(dir, 'ep01_主播_待复核.srt')))
  assert.ok(!fs.existsSync(path.join(dir, 'ep01_主播_疑似误杀.srt')))
})

test('性能：5000 行 JSONL 重算 + 落盘 < 200ms（验收硬指标）', () => {
  const dir = tempDir('perf')
  const rows = Array.from({ length: 5000 }, (_, i) =>
    row(i + 1, i % 10 === 0 ? 0.2 : 0.8 + (i % 5) * 0.01, { startMs: i * 2000, endMs: i * 2000 + 1800 })
  )
  const jsonl = writeJsonl(dir, rows)
  const t0 = performance.now()
  const res = refilterFromJsonl(jsonl, policy({ srtPath: path.join(dir, 'long.srt') }))
  const ms = performance.now() - t0
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.stats.total, 5000)
  assert.equal(res.stats.drop, 500)
  assert.equal(res.stats.keep, 4500)
  assert.ok(fs.existsSync(path.join(dir, 'long_主播.srt')))
  assert.ok(ms < 200, `5000 行重算耗时 ${ms.toFixed(1)}ms，超过 200ms 验收线`)
})

test('parseSubtitleAgentJsonl：缺 startMs/endMs 报错；id 缺省按行号补', () => {
  const rows = parseSubtitleAgentJsonl(
    '{"startMs":0,"endMs":100,"text":"a","simScore":0.8}\n\n{"id":7,"startMs":200,"endMs":300,"text":"b","simScore":null}\n'
  )
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, 1)
  assert.equal(rows[0].simScore, 0.8)
  assert.equal(rows[1].id, 7)
  assert.equal(rows[1].simScore, null)
  assert.throws(() => parseSubtitleAgentJsonl('{"id":1,"text":"x"}'), /startMs/)
})