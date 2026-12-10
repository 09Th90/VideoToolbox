// @version 4.22.5

/**
 * editor-service 测试夹具（Round7/I5，真 Python 端到端前置）。
 *
 * 只做三件事：
 * 1. 复用 subtitle harness 的模块级隔离 —— import 即生效（HARNESS_DATA_ROOT
 *    临时数据根、VT_NO_SYNC / VT_NO_CALIB_SYNC / VT_SYNC_* / VT_TEST_* 钉死、
 *    sitecustomize 学习库路径重定向），本文件不做任何二次隔离实现；
 * 2. 提供 editor-service 的 stdin 信封调用（startEditorService / runEditorService）：
 *    spawn <Python根>/tools/python/python.exe <Python根>/src/features/_editor_cli.py
 *    （VT_EDITOR_SERVICE_ENTRY 可覆盖），隔离 env 在 extraEnv 之后强制覆盖，
 *    超时 taskkill 进程树；返回 { stdout 信封, stderr NDJSON[], rc }；
 * 3. 测试专用小工具：makeSrtFixture（UTF-8±BOM / CRLF / LF / gb18030 变体 SRT）、
 *    runEnginePrimitive（子进程直调 subtitle_editor_core 引擎原语）、
 *    makeVideoOnlyMedia（lavfi 无音轨媒体）、真实库指纹（fileFingerprint）与
 *    契约 schema 校验（validateSchemaInstances，Python jsonschema 子进程）。
 *
 * 不修改生产 Python；临时产物全部落在 HARNESS_DATA_ROOT / os.tmpdir()。
 */
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import iconv from 'iconv-lite'

// ---- 1) subtitle harness 的模块级隔离（import 即生效，禁止改它） ----
import {
  FFMPEG,
  FFPROBE,
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SHIM_DIR,
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  assertTimelineUnchanged,
  makeShortMedia,
  probeMedia,
  readBytes,
  readText,
  srtStructure,
  tempDir,
  uniqueRequestId,
  verifyPython
} from '../../subtitle/lib/harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export {
  FFMPEG,
  FFPROBE,
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SHIM_DIR,
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  assertTimelineUnchanged,
  makeShortMedia,
  probeMedia,
  readBytes,
  readText,
  srtStructure,
  tempDir,
  uniqueRequestId,
  verifyPython
}

/** 真实样式文件（默认数据根=程序根；隔离负例只读指纹，绝不写入）。 */
export const REAL_STYLE = path.join(PYTHON_ROOT, 'data', 'subtitle_style.json')

/** editor-service 入口（薄注册壳 _editor_cli.py）；VT_EDITOR_SERVICE_ENTRY 可覆盖。 */
export const EDITOR_ENTRY = (
  process.env.VT_EDITOR_SERVICE_ENTRY ||
  path.join(PYTHON_ROOT, 'src', 'features', '_editor_cli.py')
).trim()

/** 暴露给测试的入口解析；每次调用都读最新 env，便于 diagnose。 */
export function editorEntry() {
  return (
    process.env.VT_EDITOR_SERVICE_ENTRY ||
    path.join(PYTHON_ROOT, 'src', 'features', '_editor_cli.py')
  ).trim()
}

export function verifyEditor() {
  for (const file of [PYTHON_EXE, editorEntry()]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 editor 测试依赖：${file}`)
  }
}

/** 契约 schema（contracts/editor-service.schema.json）。 */
export const EDITOR_SCHEMA_FILE = path.join(TS_ROOT, 'contracts', 'editor-service.schema.json')

/**
 * 启动一次 editor-service 子进程（不等待结束），返回 { promise, child }。
 *
 * 隔离口径与 media harness startMediaService（L103-135）逐行对齐：隔离 env
 * 放在 extraEnv 之后强制覆盖，任何调用方都不能把测试指回真实用户数据根。
 * 超时 taskkill /T /F 杀整棵进程树（Windows）。
 */
export function startEditorService(request, options = {}) {
  verifyPython()
  const {
    dataRoot = HARNESS_DATA_ROOT,
    timeoutMs = 120000,
    env = {},
    extraEnv = {},
    entry,
    exe = PYTHON_EXE,
    cwd = PYTHON_ROOT
  } = options
  const isolatedRoot = dataRoot || HARNESS_DATA_ROOT
  const childEnv = {
    ...process.env,
    VT_PYTHON_ROOT: PYTHON_ROOT,
    VT_EDITOR_SERVICE_ENTRY: EDITOR_ENTRY,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    ...env,
    ...extraEnv,
    // 最后钉死隔离口径（放在 extraEnv 之后）：测试期间禁止 kb-sync，
    // 数据根只能是临时目录；编辑服务不碰学习库，这里兜底防串台。
    VT_DATA_ROOT: isolatedRoot,
    VT_NO_SYNC: '1',
    VT_NO_CALIB_SYNC: '1',
    VT_SYNC_DIR: HARNESS_SYNC_DIR,
    VT_SYNC_ROOT: HARNESS_SYNC_ROOT,
    VT_SYNC_KB: HARNESS_SYNC_KB,
    VT_TEST_KB_PATH: HARNESS_SYNC_KB,
    VT_TEST_DATA_ROOT: HARNESS_DATA_ROOT,
    VT_TEST_REAL_KB: REAL_KB,
    PYTHONPATH: HARNESS_PYTHONPATH
  }

  let timedOut = false
  const child = spawn(exe, [entry || editorEntry()], {
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: childEnv
  })
  const promise = new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let finished = false
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      timedOut = true
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } else {
        child.kill('SIGKILL')
      }
      reject(new Error(`editor-service 超时（${timeoutMs}ms）`))
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      let envelope = null
      try {
        envelope = JSON.parse(stdout.replace(/^\uFEFF/, '').trim())
      } catch {
        /* stdout 不是单 JSON 时调用方自行断言 raw stdout */
      }
      const events = parseNdjsonEvents(stderr)
      resolve({ code, stdout, stderr, envelope, events, timedOut })
    })
    child.stdin.on('error', () => { /* 服务提前退出时 stdin EPIPE 不致命 */ })
    child.stdin.end(JSON.stringify(request))
  })
  return { promise, child }
}

/** 一次一请求的封装：startEditorService + await promise。 */
export async function runEditorService(request, options = {}) {
  const { promise } = startEditorService(request, options)
  return promise
}

/** 解析 stderr NDJSON 行；非 JSON 行原样保留为 {type:'raw', line} 以便断言失败。 */
export function parseNdjsonEvents(stderr) {
  return String(stderr || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { type: 'raw', line }
      }
    })
}

// ============================================================
// SRT 夹具（字节级 round-trip 用；形态必须与引擎 dump() 规范形完全一致）
// ============================================================

/** 夹具基准 cue（2 号带说话人前缀，覆盖 speaker 剥离/拼回对称）。 */
export const FIXTURE_CUES = [
  { startMs: 1000, endMs: 4000, text: '第一句', speaker: '' },
  { startMs: 5000, endMs: 8000, text: '第二句', speaker: '说话人1' },
  { startMs: 9500, endMs: 12000, text: '第三句', speaker: '' }
]

export function msToSrt(ms) {
  const clamped = Math.max(0, Math.floor(ms))
  const h = Math.floor(clamped / 3600000)
  const m = Math.floor((clamped % 3600000) / 60000)
  const s = Math.floor((clamped % 60000) / 1000)
  const mmm = clamped % 1000
  const pad = (n, w) => String(n).padStart(w, '0')
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(mmm, 3)}`
}

/** 引擎 SubtitleDoc.dump() 的规范形：块间空行 + 结尾换行（LF 内部表示）。 */
export function canonicalSrtText(cues = FIXTURE_CUES) {
  const blocks = cues.map((cue, i) => {
    const body = (cue.speaker ? `[${cue.speaker}] ` : '') + cue.text
    return `${i + 1}\n${msToSrt(cue.startMs)} --> ${msToSrt(cue.endMs)}\n${body}`
  })
  return blocks.join('\n\n') + '\n'
}

/**
 * 生成 SRT 夹具文件；variant：
 * - 'utf8-crlf'     UTF-8 / CRLF / 无 BOM（项目一贯形态）
 * - 'utf8-bom-crlf' UTF-8 / CRLF / 带 BOM
 * - 'utf8-lf'       UTF-8 / LF / 无 BOM
 * - 'gb18030-crlf'  gb18030 / CRLF / 无 BOM（引擎「写出统一 UTF-8」：round-trip 内容级）
 */
export function makeSrtFixture(file, { variant = 'utf8-crlf', cues = FIXTURE_CUES } = {}) {
  const lfText = canonicalSrtText(cues)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let data
  switch (variant) {
    case 'utf8-crlf':
      data = Buffer.from(lfText.replace(/\n/g, '\r\n'), 'utf8')
      break
    case 'utf8-bom-crlf':
      data = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lfText.replace(/\n/g, '\r\n'), 'utf8')])
      break
    case 'utf8-lf':
      data = Buffer.from(lfText, 'utf8')
      break
    case 'gb18030-crlf':
      data = iconv.encode(lfText.replace(/\n/g, '\r\n'), 'gb18030')
      break
    default:
      throw new Error(`未知 SRT 变体：${variant}`)
  }
  fs.writeFileSync(file, data)
  return file
}

/** editor.load 请求。 */
export function loadRequest(file, requestId = uniqueRequestId('edit-load')) {
  return { version: '1.0.0', requestId, op: 'editor.load', params: { file } }
}

/** editor.save 请求（meta 只含 newline/hasBom；照 SaveParams 契约）。 */
export function saveRequest(params, requestId = uniqueRequestId('edit-save')) {
  return { version: '1.0.0', requestId, op: 'editor.save', params }
}

/** editor.transform 请求。 */
export function transformRequest(cues, action, requestId = uniqueRequestId('edit-tf')) {
  return { version: '1.0.0', requestId, op: 'editor.transform', params: { cues, action } }
}

/** editor.waveform 请求。 */
export function waveformRequest(file, peaksPerSec = 200, requestId = uniqueRequestId('edit-wave')) {
  return { version: '1.0.0', requestId, op: 'editor.waveform', params: { file, peaksPerSec } }
}

// ============================================================
// 引擎原语直调桥（变换等价右路；桥文件落在 HARNESS_DATA_ROOT，不进生产代码）
// ============================================================

const ENGINE_BRIDGE = `# -*- coding: utf-8 -*-
"""编辑服务 <-> 引擎原语直调桥（仅测试用）。

stdin : {"fn": "<subtitle_editor_core 原语名>", "cues": [EditorCue...], "args": {...}}
stdout: {"ret": <原语返回值>, "cues": [EditorCue...]（变换后的整档）}
"""
import json
import sys

import subtitle_editor_core as core


def cue_dto(c):
    return {
        "startMs": int(c.start),
        "endMs": int(c.end),
        "text": str(getattr(c, "text", "") or ""),
        "speaker": str(getattr(c, "speaker", "") or ""),
    }


def main():
    p = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    cues = [
        core.Cue(int(c["startMs"]), int(c["endMs"]), str(c.get("text") or ""),
                 str(c.get("speaker") or ""))
        for c in (p.get("cues") or [])
    ]
    a = p.get("args") or {}
    fn = p.get("fn")
    if fn == "shift_cues":
        ret = core.shift_cues(cues, a["indices"], a["deltaMs"], a.get("keepOrder", True))
    elif fn == "shift_all":
        ret = core.shift_all(cues, a["deltaMs"])
    elif fn == "set_boundary":
        ret = core.set_boundary(cues, a["index"], a["which"], a["ms"])
    elif fn == "split_cue":
        ret = core.split_cue(cues, a["index"], a["atMs"], a.get("minDurMs", core.MIN_DURATION_MS))
    elif fn == "merge_cues":
        ret = core.merge_cues(cues, a["indices"], a.get("sep", " "))
    elif fn == "delete_cues":
        ret = core.delete_cues(cues, a["indices"])
    elif fn == "insert_cue":
        ret = core.insert_cue(cues, a["atMs"], a.get("durationMs", 1500), a.get("text", ""))
    elif fn == "fix_overlaps":
        ret = core.fix_overlaps(cues, a.get("gapMs", 1))
    elif fn == "clamp_zero_length":
        ret = core.clamp_zero_length(cues)
    elif fn == "renumber":
        ret = core.renumber(cues)
    elif fn == "stats":
        ret = core.stats(cues)
    elif fn == "render_ass":
        ret = core.render_ass(cues, a.get("style"), tuple(a.get("playRes") or (1920, 1080)))
    else:
        raise SystemExit("unknown fn: %r" % (fn,))
    sys.stdout.write(json.dumps({"ret": ret, "cues": [cue_dto(c) for c in cues]},
                                ensure_ascii=False))


if __name__ == "__main__":
    main()
`

const ENGINE_BRIDGE_FILE = path.join(HARNESS_DATA_ROOT, 'editor_engine_bridge.py')
fs.writeFileSync(ENGINE_BRIDGE_FILE, ENGINE_BRIDGE, 'utf8')

/**
 * 直调引擎原语（ADR-0003 §9.2 变换等价右路）：不经服务壳，直接
 * `python editor_engine_bridge.py`（subtitle_editor_core），逐字段对照用。
 */
export function runEnginePrimitive(payload, { timeoutMs = 120000 } = {}) {
  const result = spawnSync(PYTHON_EXE, [ENGINE_BRIDGE_FILE], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    input: JSON.stringify(payload),
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      VT_DATA_ROOT: HARNESS_DATA_ROOT,
      VT_NO_SYNC: '1',
      VT_NO_CALIB_SYNC: '1',
      PYTHONPATH: HARNESS_PYTHONPATH
    }
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`引擎直调失败（${payload.fn}）：${(result.stderr || '').slice(-500)}`)
  }
  return JSON.parse(result.stdout.trim())
}

/** EditorCue[] 逐字段对照（服务输出 vs 引擎直调输出）。 */
export function assertCuesEqualPerField(actual, expected, message = 'cues 逐字段不一致') {
  if (!Array.isArray(actual) || actual.length !== expected.length) {
    throw new Error(`${message}：条数 ${actual?.length} != ${expected.length}`)
  }
  for (let i = 0; i < expected.length; i += 1) {
    for (const key of ['startMs', 'endMs', 'text', 'speaker']) {
      if (actual[i][key] !== expected[i][key]) {
        throw new Error(
          `${message} @cue${i}.${key}: ${JSON.stringify(actual[i][key])} != ${JSON.stringify(expected[i][key])}`
        )
      }
    }
  }
}

/** 引擎 stats() → EditorStats 映射（count→nCues / chars→totalChars / zero→tooShort）。 */
export function engineStatsToDto(st) {
  return {
    nCues: st.count,
    totalChars: st.chars,
    overlaps: st.overlaps,
    tooShort: st.zero
  }
}

// ============================================================
// 媒体夹具
// ============================================================

/** lavfi 无音轨媒体（waveform hasAudio:false 成功口径用）。 */
export function makeVideoOnlyMedia(file, { seconds = 1, size = '320x180' } = {}) {
  if (!fs.existsSync(FFMPEG)) throw new Error(`缺少 ffmpeg：${FFMPEG}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const result = spawnSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=${size}:d=${seconds}`,
    '-an',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    file
  ], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (result.status !== 0) throw new Error(`ffmpeg 生成无音轨媒体失败：${(result.stderr || '').slice(-400)}`)
  return file
}

// ============================================================
// 隔离负例：真实用户库 / 真实样式文件指纹（只读，绝不写入）
// ============================================================

/** 单文件指纹：SHA256（大写）+ size + mtime_ns（bigint 精度，Windows NTFS 可用）。 */
export function fileFingerprint(file) {
  const st = fs.statSync(file, { bigint: true })
  const sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex')
    .toUpperCase()
  return { path: file, sha256, size: String(st.size), mtimeNs: String(st.mtimeNs) }
}

/** 真实学习库 + 真实样式文件的指纹快照（存在才收录）。 */
export function realLibraryFingerprints() {
  const out = {}
  for (const [key, file] of [['kb', REAL_KB], ['kbBak', REAL_KB + '.bak'], ['style', REAL_STYLE]]) {
    if (fs.existsSync(file)) out[key] = fileFingerprint(file)
  }
  return out
}

/** 断言两个指纹快照逐字段一致（全程零写入）。 */
export function assertFingerprintsUnchanged(before, after) {
  for (const key of Object.keys(before)) {
    const b = before[key]
    const a = after[key]
    if (!a) throw new Error(`真实库 ${key} 在测试期间消失：${b.path}`)
    for (const field of ['sha256', 'size', 'mtimeNs']) {
      if (b[field] !== a[field]) {
        throw new Error(`真实库 ${key} 被改写：${b.path} ${field} ${b[field]} -> ${a[field]}`)
      }
    }
  }
}

// ============================================================
// 契约 schema 校验（Python jsonschema 子进程；与 P1 同款口径）
// ============================================================

const SCHEMA_CHECK_BRIDGE = `# -*- coding: utf-8 -*-
"""契约 schema 校验桥（仅测试用）。

argv[1] = editor-service.schema.json 路径
stdin   = [{"name": ..., "ref": "#/$defs/LoadSuccess"|null, "value": {...}}, ...]
          ref=null 时对整份 schema（顶层 oneOf）校验（信封口径）。
stdout  = {"errors": [{"name", "messages": [...]}]}
"""
import json
import sys

from jsonschema import Draft202012Validator


def main():
    with open(sys.argv[1], "rb") as fh:
        schema = json.loads(fh.read().decode("utf-8"))
    payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    defs = schema.get("$defs", {})
    errors = []
    for item in payload:
        ref = item.get("ref")
        if ref:
            sch = {"$ref": ref, "$defs": defs}
        else:
            sch = schema
        messages = ["%s: %s" % (list(e.path), e.message)
                    for e in sorted(Draft202012Validator(sch).iter_errors(item["value"]),
                                    key=lambda e: list(e.path))]
        if messages:
            errors.append({"name": item.get("name"), "messages": messages})
    sys.stdout.write(json.dumps({"errors": errors}, ensure_ascii=False))


if __name__ == "__main__":
    main()
`

const SCHEMA_CHECK_BRIDGE_FILE = path.join(HARNESS_DATA_ROOT, 'editor_schema_check.py')
fs.writeFileSync(SCHEMA_CHECK_BRIDGE_FILE, SCHEMA_CHECK_BRIDGE, 'utf8')

/**
 * 用 Python jsonschema（Draft 2020-12）批量校验实例。
 * instances: [{ name, ref, value }]；ref=null 校验整份 schema（信封 oneOf），
 * ref 形如 '#/$defs/LogEvent' 校验对应 $def（stderr 事件口径）。
 * 全部通过返回 null；有错抛出并携带全部 message。
 */
export function validateSchemaInstances(instances, { timeoutMs = 60000 } = {}) {
  if (!fs.existsSync(EDITOR_SCHEMA_FILE)) throw new Error(`契约 schema 不存在：${EDITOR_SCHEMA_FILE}`)
  if (!fs.existsSync(ENGINE_BRIDGE_FILE)) throw new Error('schema 校验桥缺失')
  const result = spawnSync(PYTHON_EXE, [SCHEMA_CHECK_BRIDGE_FILE, EDITOR_SCHEMA_FILE], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    input: JSON.stringify(instances),
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8'
    }
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`schema 校验桥失败：${(result.stderr || '').slice(-500)}`)
  }
  const parsed = JSON.parse(result.stdout.trim())
  if (parsed.errors.length > 0) {
    const lines = parsed.errors.map((e) => `${e.name}: ${(e.messages || []).join(' | ')}`)
    throw new Error(`契约 schema 校验失败：\n${lines.join('\n')}`)
  }
  return null
}
