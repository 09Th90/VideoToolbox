// @version 4.22.5

/**
 * 声纹文件层（名单 / 开关 / 删除）与 Python 引擎口径的差分。
 *
 * Python 侧 `speaker_voiceprint` 的模板目录、`selection.json` 键语义、
 * 名称净化规则都是既有约定；本文件守住 TS 原生实现与它逐项一致，
 * 同时验证 `voiceprint:call` 五类动作的返回形状。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import {
  templateFileName,
  templateNameOf,
  normalizeSelection,
  withSelection
} from '../../apps/desktop/src/shared/voiceprint'
import {
  deleteVoiceprint,
  readVoiceprintStatus,
  selectVoiceprints,
  setVoiceprintAutoFilter,
  voiceprintCall
} from '../../apps/desktop/src/main/services/voiceprint'

const ORACLE_DIR = path.resolve(process.cwd(), 'engine', 'src')

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vt-vp-'))
}

function seed(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const name of ['主播', 'Guest B', 'kukkikaze']) {
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ name, embedding: [0.1, 0.2] }))
  }
  fs.writeFileSync(
    path.join(dir, 'selection.json'),
    JSON.stringify({
      enabled: ['Guest B', '已删除的声纹'],
      auto_filter: true,
      filter_mode: 'recall',
      updated: '2026-01-01 00:00:00',
      future_key: 'keep-me'
    })
  )
}

test('名称净化照 Python template_path：非法字符剔除、空名回落主播、selection 撞名加后缀', () => {
  assert.equal(templateFileName('主播'), '主播.json')
  assert.equal(templateFileName('a\\b/c:d*e?f"g<h>i|j'), 'abcdefghij.json')
  assert.equal(templateFileName('   '), '主播.json')
  assert.equal(templateFileName('selection'), 'selection_声纹.json')
  assert.equal(templateFileName('Selection'), 'Selection_声纹.json')
  assert.equal(templateNameOf('selection.json'), null)
  assert.equal(templateNameOf('主播.json'), '主播')
  assert.equal(templateNameOf('notes.txt'), null)
})

test('名单归并：只留存在的模板、按勾选顺序去重', () => {
  assert.deepEqual(normalizeSelection(['b', 'a', 'b', 'ghost'], ['a', 'b']), ['b', 'a'])
  assert.deepEqual(normalizeSelection([], ['a']), [])
})

test('withSelection 读-改-写：未知键原样保留，只替换 enabled 与 updated', () => {
  const obj = withSelection({ enabled: ['old'], auto_filter: true, filter_mode: 'recall' }, ['new'], 'now')
  assert.deepEqual(obj, {
    enabled: ['new'],
    auto_filter: true,
    filter_mode: 'recall',
    updated: 'now'
  })
})

test('status：模板排序、剔除已删除名单项、读取 auto_filter / filter_mode', () => {
  const dir = tempDir()
  seed(dir)
  const status = readVoiceprintStatus({ dir })
  assert.deepEqual(status.templates, ['Guest B', 'kukkikaze', '主播'])
  assert.deepEqual(status.selection, ['Guest B'])
  assert.equal(status.autoFilter, true)
  assert.equal(status.filterMode, 'recall')
  assert.equal(status.dir, dir)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('select / autoFilter / delete 都只动自己的键，互不覆盖', () => {
  const dir = tempDir()
  seed(dir)

  const selected = selectVoiceprints(['主播', 'nobody'], { dir })
  assert.deepEqual(selected.selection, ['主播'])
  let raw = JSON.parse(fs.readFileSync(path.join(dir, 'selection.json'), 'utf8'))
  assert.equal(raw.auto_filter, true, '改名单不得把开关抹回默认')
  assert.equal(raw.filter_mode, 'recall')
  assert.equal(raw.future_key, 'keep-me')

  const filtered = setVoiceprintAutoFilter(false, { dir })
  assert.equal(filtered.autoFilter, false)
  raw = JSON.parse(fs.readFileSync(path.join(dir, 'selection.json'), 'utf8'))
  assert.deepEqual(raw.enabled, ['主播'], '改开关不得清空名单')
  assert.equal(raw.future_key, 'keep-me')

  const deleted = deleteVoiceprint('主播', { dir })
  assert.ok(!deleted.templates.includes('主播'))
  assert.deepEqual(deleted.selection, [], '删除模板必须同时摘出名单')
  raw = JSON.parse(fs.readFileSync(path.join(dir, 'selection.json'), 'utf8'))
  assert.equal(raw.auto_filter, false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('voiceprintCall：status / select / autoFilter / delete 返回最新状态', async () => {
  const dir = tempDir()
  seed(dir)

  const status = await voiceprintCall({ action: 'status' }, { dir })
  assert.equal(status.ok, true)
  assert.ok(status.status?.templates.includes('kukkikaze'))

  const selected = await voiceprintCall({ action: 'select', names: ['kukkikaze'] }, { dir })
  assert.deepEqual(selected.status?.selection, ['kukkikaze'])

  const auto = await voiceprintCall({ action: 'autoFilter', enabled: false }, { dir })
  assert.equal(auto.status?.autoFilter, false)

  const removed = await voiceprintCall({ action: 'delete', name: 'kukkikaze' }, { dir })
  assert.ok(!removed.status?.templates.includes('kukkikaze'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('voiceprintCall enroll：成功后回填最新状态，失败原样透出错误', async () => {
  const dir = tempDir()
  seed(dir)

  const ok = await voiceprintCall(
    { action: 'enroll', src: 'D:\\素材\\a.mp4', auto: true, name: '新主播' },
    {
      dir,
      enroll: async (request) => {
        assert.equal(request.name, '新主播')
        fs.writeFileSync(path.join(dir, '新主播.json'), JSON.stringify({ name: '新主播', embedding: [1] }))
        return { ok: true, enrolledName: '新主播', detail: '体检：可用' }
      }
    }
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.enrolledName, '新主播')
  assert.ok(ok.status?.templates.includes('新主播'))

  const failed = await voiceprintCall(
    { action: 'enroll', src: 'D:\\素材\\b.mp4', auto: false },
    { dir, enroll: async () => ({ ok: false, error: '没有检测到可用人声' }) }
  )
  assert.equal(failed.ok, false)
  assert.equal(failed.error, '没有检测到可用人声')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('与 Python 引擎差分：同一目录的模板 / 名单 / 开关 / 策略读取一致', (t) => {
  const dataRoot = tempDir()
  const dir = path.join(dataRoot, 'data', 'voiceprint')
  seed(dir)

  const script = [
    'import json',
    'from features.voiceprint import speaker_voiceprint as vp',
    'print(json.dumps({"templates": vp.list_templates(), "selection": vp.load_selection(),',
    '                  "auto": vp.load_auto_filter(), "mode": vp.load_filter_mode()}, ensure_ascii=False))'
  ].join('\n')
  const py = spawnSync('python', ['-c', script], {
    cwd: ORACLE_DIR,
    encoding: 'utf8',
    env: { ...process.env, VT_DATA_ROOT: dataRoot, PYTHONIOENCODING: 'utf-8' }
  })
  if (py.status !== 0) {
    t.skip(`Python 不可用，跳过差分：${(py.stderr || '').slice(-200)}`)
    fs.rmSync(dataRoot, { recursive: true, force: true })
    return
  }
  const golden = JSON.parse(py.stdout.trim())
  const actual = readVoiceprintStatus({ dir })
  assert.deepEqual(actual.templates, golden.templates)
  assert.deepEqual(actual.selection, golden.selection)
  assert.equal(actual.autoFilter, golden.auto)
  assert.equal(actual.filterMode, golden.mode)
  fs.rmSync(dataRoot, { recursive: true, force: true })
})
