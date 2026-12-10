// @version 4.22.5

/**
 * 真实 Python filter_srt 端到端验证（Round13 / W2 声纹筛选执行链）。
 *
 * 夹具全部落在目标仓 `.cache/round13/voiceprint/`；源仓只读，不写其 data/。
 * 素材：3 秒正弦音轨（无人声替代素材不可得，如实标注）+ 手工 6 条 SRT +
 * 源仓真实模板名 `EmiMatcha`。真跑 `speaker_voiceprint.filter_srt`，
 * 原始 res 落 `filter-real.json` 作为证据。
 *
 * 运行：node tools/voiceprint/filter-real.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TS_ROOT = path.resolve(HERE, '..', '..')
const ORACLE_ROOT = (process.env.VT_PYTHON_ROOT || path.resolve(TS_ROOT, 'engine')).trim()
const ORACLE_SRC = path.join(ORACLE_ROOT, 'src')
const PYTHON_EXE = (process.env.VT_PYTHON_EXE || 'python').trim()

const CACHE_DIR = path.join(TS_ROOT, '.cache', 'round13', 'voiceprint')
const WAV_PATH = path.join(CACHE_DIR, 'probe.wav')
const SRT_PATH = path.join(CACHE_DIR, 'probe.srt')
const OUT_PATH = path.join(CACHE_DIR, 'probe_主播.srt')
const EVIDENCE_PATH = path.join(CACHE_DIR, 'filter-real.json')

const TEMPLATE_NAME = 'EmiMatcha'

const FILTER_SCRIPT = `
import json, sys
from features.voiceprint import speaker_voiceprint as vp

def _num(value):
    try:
        v = float(value)
        return v if v == v else 0
    except (TypeError, ValueError):
        return 0

def _int(value):
    return int(_num(value))

req = json.load(sys.stdin)
try:
    templates = [str(t).strip() for t in (req.get("templates") or []) if str(t).strip()]
    if not templates:
        out = {"ok": False, "code": "invalid-request",
               "error": "没有可用的声纹模板（先 enroll 录入）"}
    else:
        res = vp.filter_srt(
            src=req["src"], srt_path=req["srtPath"], template=templates,
            out_path=req.get("outPath"), mode=req.get("mode"),
            min_keep_ratio=req.get("minKeepRatio"),
            in_place_backup=req.get("inPlaceBackup"))
        mode = res.get("mode")
        if mode not in ("recall", "precision"):
            mode = "precision"
        thr = res.get("threshold")
        stats = {
            "out": res.get("out"),
            "total": _int(res.get("total")),
            "keep": _int(res.get("keep")),
            "review": _int(res.get("review")),
            "drop": _int(res.get("drop")),
            "keptTotal": _int(res.get("kept_total")),
            "mode": mode,
            "keepRatio": _num(res.get("keep_ratio")),
            "minKeepRatio": _num(res.get("min_keep_ratio")),
            "aborted": bool(res.get("aborted")),
            "keptPath": res.get("kept_path"),
            "reviewPath": res.get("review_path"),
            "threshold": (float(thr) if thr is not None else None),
            "thresholdSource": str(res.get("threshold_source") or ""),
            "templates": [str(n) for n in (res.get("templates") or [])],
        }
        out = {"ok": True, "stats": stats, "raw": res}
except Exception as exc:
    import traceback
    out = {"ok": False, "code": "engine-error", "error": str(exc),
           "traceback": traceback.format_exc()[-1200:]}
sys.stdout.write(json.dumps(out, ensure_ascii=False))
`

function writeSrt() {
  const cues = []
  for (let i = 1; i <= 6; i += 1) {
    const start = (i - 1) * 0.5
    const end = i * 0.5
    const ts = (sec) => {
      const m = Math.floor(sec / 60)
      const s = Math.floor(sec % 60)
      const ms = Math.round((sec - Math.floor(sec)) * 1000)
      return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
    }
    cues.push(String(i), `${ts(start)} --> ${ts(end)}`, `测试字幕 ${i}`, '')
  }
  fs.writeFileSync(SRT_PATH, cues.join('\r\n'), 'utf8')
}

function makeWav() {
  const ff = spawnSync(
    'ffmpeg',
    ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3',
     '-ac', '1', '-ar', '16000', WAV_PATH],
    { encoding: 'utf8' }
  )
  if (ff.status !== 0) {
    throw new Error(`ffmpeg 生成探针音轨失败：${ff.stderr || ff.stdout}`)
  }
}

function runFilter() {
  const payload = JSON.stringify({
    src: WAV_PATH,
    srtPath: SRT_PATH,
    outPath: OUT_PATH,
    templates: [TEMPLATE_NAME],
    mode: 'recall',
    minKeepRatio: 0,
    inPlaceBackup: null
  })
  return new Promise((resolve) => {
    const child = spawn(PYTHON_EXE, ['-c', FILTER_SCRIPT], {
      cwd: ORACLE_SRC,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        VT_DATA_ROOT: ORACLE_ROOT
      }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => { stdout += c.toString('utf8') })
    child.stderr.on('data', (c) => { stderr += c.toString('utf8') })
    child.on('error', (err) => resolve({ ok: false, code: 'engine-error', error: err.message, stderr }))
    child.on('close', (code) => {
      let parsed = null
      try {
        parsed = JSON.parse(stdout.trim())
      } catch {
        parsed = { ok: false, code: 'engine-error', error: 'stdout 无法解析', stdout: stdout.slice(0, 400), stderr }
      }
      resolve({ ...parsed, exitCode: code, stderr })
    })
    child.stdin?.end(payload, 'utf8')
  })
}

function checkConsistency(stats) {
  const checks = []
  const add = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail })
  add('total = keep + review + drop', stats.total === stats.keep + stats.review + stats.drop,
    `total=${stats.total} keep=${stats.keep} review=${stats.review} drop=${stats.drop}`)
  // recall 模式：kept_total = keep + review
  add('recall: keptTotal = keep + review',
    stats.mode !== 'recall' || stats.keptTotal === stats.keep + stats.review,
    `keptTotal=${stats.keptTotal} keep+review=${stats.keep + stats.review}`)
  const expectedRatio = stats.total > 0 ? stats.keptTotal / stats.total : 0
  add('keep_ratio ≈ keptTotal/total',
    Math.abs(stats.keepRatio - expectedRatio) < 1e-6,
    `keepRatio=${stats.keepRatio} expected=${expectedRatio}`)
  add('templates 回显请求模板',
    Array.isArray(stats.templates) && stats.templates.includes(TEMPLATE_NAME),
    `templates=${JSON.stringify(stats.templates)}`)
  add('mode 回显 recall', stats.mode === 'recall', `mode=${stats.mode}`)
  return checks
}

async function main() {
  fs.mkdirSync(CACHE_DIR, { recursive: true })
  makeWav()
  writeSrt()
  const envelope = await runFilter()

  const evidence = {
    generatedAt: new Date().toISOString(),
    oracleRoot: ORACLE_ROOT,
    fixtures: { wav: WAV_PATH, srt: SRT_PATH, outPath: OUT_PATH, template: TEMPLATE_NAME, mode: 'recall' },
    envelope
  }

  if (envelope.ok && envelope.stats) {
    evidence.checks = checkConsistency(envelope.stats)
  } else {
    evidence.checks = [{ name: 'engine 成功返回', pass: false, detail: envelope.error || 'unknown' }]
  }

  fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 1), 'utf8')

  for (const check of evidence.checks) {
    console.log(`${check.pass ? 'PASS' : 'FAIL'} ${check.name} — ${check.detail}`)
  }
  console.log(`证据已写：${EVIDENCE_PATH}`)
  if (!envelope.ok) {
    console.error(`引擎返回失败：${envelope.error}`)
    process.exit(2)
  }
  const failed = evidence.checks.filter((c) => !c.pass)
  if (failed.length > 0) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(2)
})
