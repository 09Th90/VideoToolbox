// @version 4.22.5

/** 名单链单测：中文精确匹配、跨作品歧义、en 匹配、报告与覆盖层口径。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildReport,
  buildWorkOverlay,
  loadRegistryJson,
  matchRoster,
  saveJson
} from '../../packages/calib-wiki/src/roster'
import type { RosterRegistry, RosterWorkData } from '../../packages/calib-wiki/src/types'

function workData(work: string, names: string[], sources: Record<string, string[]>): RosterWorkData {
  return {
    work,
    api: `https://example.com/${work}/api.php`,
    categories: [],
    perCategory: {},
    raw: names,
    names,
    nameSources: sources,
    error: ''
  }
}

test('matchRoster：高置信覆盖低置信，双高置信判歧义，英文名走 en 字段', () => {
  const reg: RosterRegistry = new Map([
    ['甲', { category: '' }],
    ['乙', { category: '鸣潮' }],
    ['丙', { category: '', en: 'Perlica/Perlica2' }],
    ['丁', { category: '' }],
    ['戊', { category: '' }],
    ['歧', { category: '' }]
  ])
  const fetched: Record<string, RosterWorkData> = {
    战双帕弥什: workData('战双帕弥什', ['乙', '丁', '戊', '歧'], {
      乙: ['prefix:世界观/'],
      丁: ['prefix:世界观/'],
      戊: ['prefix:世界观/'],
      歧: ['cat:Category:构造体']
    }),
    明日方舟: workData('明日方舟', ['甲', '乙', '丁', '歧'], {
      甲: ['cat:Category:干员'],
      乙: ['cat:Category:干员'],
      丁: ['cat:Category:干员'],
      歧: ['cat:Category:干员']
    }),
    终末地: workData('终末地', ['Perlica', 'Akekuri'], {
      Perlica: ['cat:Category:Operators'],
      Akekuri: ['cat:Category:Operators']
    })
  }
  const matched = matchRoster(reg, fetched)
  const byId = new Map(matched.patches.map((patch) => [patch.id, patch]))
  assert.equal(byId.get('甲')?.work, '明日方舟')
  assert.equal(byId.get('甲')?.confidence, 'high')
  assert.equal(byId.get('乙')?.work, '明日方舟')
  assert.equal(byId.get('乙')?.confidence, 'high')
  assert.equal(byId.get('戊')?.confidence, 'low')
  assert.equal(byId.get('丙')?.confidence, 'medium')
  assert.match(byId.get('丙')?.evidence ?? '', /en=Perlica$/)
  assert.equal(byId.has('歧'), false)
  assert.deepEqual(
    matched.conflicts.filter(([name]) => name === '歧'),
    [['歧', '战双帕弥什', '明日方舟']]
  )
  assert.equal(matched.unmatched.includes('歧'), true)
  assert.equal(matched.unmatched.includes('丁'), false)
})

test('buildReport：before 只统计源库 category，newly 只算真补全', () => {
  const reg: RosterRegistry = new Map([
    ['甲', { category: '' }],
    ['乙', { category: '鸣潮' }],
    ['丙', { category: '' }],
    ['丁', { category: '战双' }]
  ])
  const fetched: Record<string, RosterWorkData> = {
    明日方舟: workData('明日方舟', ['甲', '乙', '丙'], { 甲: ['cat:x'], 乙: ['cat:x'], 丙: ['cat:x'] })
  }
  const patches = [
    { id: '甲', work: '明日方舟', action: 'set-work' as const, confidence: 'high' as const, evidence: '', category: '' },
    { id: '乙', work: '明日方舟', action: 'set-work' as const, confidence: 'high' as const, evidence: '', category: '鸣潮' },
    { id: '丙', work: '明日方舟', action: 'set-work' as const, confidence: 'medium' as const, evidence: '', category: '' }
  ]
  const report = buildReport(reg, fetched, { 甲: '明日方舟', 乙: '明日方舟', 丙: '明日方舟' }, patches)
  assert.equal(report.objects, 4)
  assert.equal(report.work_tagged_before, 2)
  assert.equal(report.work_tagged_before_pct, 50)
  assert.equal(report.work_newly_tagged, 2)
  assert.equal(report.work_tagged_after, 4)
  assert.deepEqual(report.patch_confidence, { high: 2, medium: 1, low: 0 })
  assert.deepEqual(report.wiki_counts, { 明日方舟: 3 })
  assert.deepEqual(report.wiki_errors, {})
})

test('buildWorkOverlay：只写 high/medium 且原本无 category 的补丁', () => {
  const overlay = buildWorkOverlay({
    generated: '2026-12-07T00:00:00',
    patches: [
      { id: '甲', work: '明日方舟', action: 'set-work', confidence: 'high', evidence: '', category: '' },
      { id: '乙', work: '鸣潮', action: 'set-work', confidence: 'medium', evidence: '', category: '' },
      { id: '丙', work: '战双帕弥什', action: 'set-work', confidence: 'low', evidence: '', category: '' },
      { id: '丁', work: '明日方舟', action: 'set-work', confidence: 'high', evidence: '', category: '已有' },
      { id: '', work: '明日方舟', action: 'set-work', confidence: 'high', evidence: '', category: '' }
    ]
  })
  assert.equal(overlay.schema, 'calib-entity-work-overlay/1')
  assert.deepEqual(overlay.tags, { 甲: '明日方舟', 乙: '鸣潮' })
  assert.deepEqual(overlay.skipped, { low: 1, already_tagged: 1, bad_patch: 1 })
  assert.equal(overlay.source, '2026-12-07T00:00:00')
})

test('loadRegistryJson/saveJson：接受 calib-entity/1 并保留末尾换行', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-wiki-test-'))
  try {
    const file = path.join(dir, 'entities.json')
    saveJson({ schema: 'calib-entity/1', objects: [{ id: '甲', category: '', en: 'A' }] }, file)
    const raw = fs.readFileSync(file, 'utf8')
    assert.equal(raw.endsWith('\n'), true)
    const reg = loadRegistryJson(file)
    assert.equal(reg.size, 1)
    assert.equal(reg.get('甲')?.en, 'A')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
