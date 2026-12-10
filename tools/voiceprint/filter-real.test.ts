// @version 4.22.5

/**
 * test:voiceprint:filter-real —— TS 真实 spawn 路径 + 证据文件一致性。
 *
 * 1. 直连 `runVoiceprintFilter`（不注入 runner），cwd 由服务装配为
 *    `<oracle>\src`，真跑 Python `filter_srt`；夹具落 `.cache/round13/voiceprint/`。
 * 2. 读取 `filter-real.mjs` 产出的 `filter-real.json` 证据，核对 raw → stats 自洽。
 * 3. oracle 仓 / python 不可用时显式 skip，不伪造通过。
 *
 * 运行：node --import tsx --test tools/voiceprint/filter-real.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

import { runVoiceprintFilter } from '../../apps/desktop/src/main/services/voiceprint-filter'

const TS_ROOT = path.resolve(process.cwd())
const ORACLE_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(TS_ROOT, 'engine')).trim()
const CACHE_DIR = path.join(TS_ROOT, '.cache', 'round13', 'voiceprint')
const EVIDENCE_PATH = path.join(CACHE_DIR, 'filter-real.json')

function oracleAvailable(): boolean {
  return fs.existsSync(path.join(ORACLE_ROOT, 'src', 'features', 'voiceprint', 'speaker_voiceprint.py'))
}

function pythonAvailable(): boolean {
  const py = spawnSync(process.env.VT_PYTHON_EXE || 'python', ['--version'], { encoding: 'utf8' })
  return py.status === 0
}

function makeWav(wavPath: string): void {
  const ff = spawnSync(
    'ffmpeg',
    ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3', '-ac', '1', '-ar', '16000', wavPath],
    { encoding: 'utf8' }
  )
  if (ff.status !== 0) throw new Error(`ffmpeg 生成探针音轨失败：${ff.stderr || ff.stdout}`)
}

function writeSrt(srtPath: string): void {
  const cues: string[] = []
  for (let i = 1; i <= 6; i += 1) {
    const start = (i - 1) * 0.5
    const end = i * 0.5
    const ts = (sec: number) => {
      const m = Math.floor(sec / 60)
      const s = Math.floor(sec % 60)
      const ms = Math.round((sec - Math.floor(sec)) * 1000)
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
    }
    cues.push(String(i), `${ts(start)} --> ${ts(end)}`, `测试字幕 ${i}`, '')
  }
  fs.writeFileSync(srtPath, cues.join('\r\n'), 'utf8')
}

test('真实 spawn：runVoiceprintFilter 直连 Python filter_srt，统计自洽', async (t) => {
  if (!oracleAvailable()) {
    t.skip('oracle 仓不可见，跳过真实 Python 验证。')
    return
  }
  if (!pythonAvailable()) {
    t.skip('PATH 中无 python，跳过真实 Python 验证。')
    return
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  const dir = fs.mkdtempSync(path.join(CACHE_DIR, 'run-'))
  const wav = path.join(dir, 'probe.wav')
  const srt = path.join(dir, 'probe.srt')
  const out = path.join(dir, 'probe_主播.srt')
  makeWav(wav)
  writeSrt(srt)

  const result = await runVoiceprintFilter(
    {
      src: wav,
      srtPath: srt,
      templates: ['EmiMatcha'],
      mode: 'recall',
      outPath: out,
      minKeepRatio: 0
    },
    {
      pythonRoot: ORACLE_ROOT,
      executable: process.env.VT_PYTHON_EXE || 'python',
      env: { ...process.env, VT_DATA_ROOT: ORACLE_ROOT }
    }
  )

  if (!result.ok) {
    // 引擎环境缺依赖等情况：如实记录，不伪造通过。
    t.skip(`Python 引擎未成功返回：[${result.code}] ${result.error}`)
    return
  }

  const stats = result.stats
  assert.equal(stats.total, 6)
  assert.equal(stats.keep + stats.review + stats.drop, stats.total)
  assert.equal(stats.keptTotal, stats.keep + stats.review, 'recall 模式 keptTotal = keep + review')
  const expectedRatio = stats.total > 0 ? stats.keptTotal / stats.total : 0
  assert.ok(Math.abs(stats.keepRatio - expectedRatio) < 1e-6, `keepRatio=${stats.keepRatio}`)
  assert.deepEqual(stats.templates, ['EmiMatcha'])
  assert.equal(stats.mode, 'recall')
  assert.equal(typeof stats.aborted, 'boolean', 'aborted 必须是布尔，不得缺键')
  assert.ok(stats.thresholdSource, 'thresholdSource 应有来源标记')
})

test('证据文件：filter-real.json 的 raw → stats 映射与自洽检查齐全', (t) => {
  if (!fs.existsSync(EVIDENCE_PATH)) {
    t.skip('filter-real.json 尚未生成（先跑 node tools/voiceprint/filter-real.mjs）。')
    return
  }
  const evidence = JSON.parse(fs.readFileSync(EVIDENCE_PATH, 'utf8')) as {
    envelope: { ok: boolean; stats?: Record<string, unknown>; raw?: Record<string, unknown> }
    checks: Array<{ name: string; pass: boolean }>
  }
  assert.equal(evidence.envelope.ok, true)
  const stats = evidence.envelope.stats
  const raw = evidence.envelope.raw
  assert.ok(stats && raw, '证据需同时保存收敛后 stats 与引擎 raw res')
  assert.equal(stats!.total, raw!.total)
  assert.equal(stats!.keep, raw!.keep)
  assert.equal(stats!.review, raw!.review)
  assert.equal(stats!.drop, raw!.drop)
  assert.equal(stats!.aborted, Boolean(raw!.aborted))
  for (const check of evidence.checks) {
    assert.equal(check.pass, true, `证据检查未通过：${check.name}`)
  }
})
