// @version 4.22.5

/**
 * library-service 测试夹具（Round8 A-1，真 Python 端到端）。
 *
 * 复用 subtitle harness 的模块级隔离（import 即生效：临时数据根、禁 kb-sync、
 * sitecustomize 学习库重定向），本文件不做二次隔离实现；提供：
 * 1. library-service stdin 信封调用（runLibraryService）：spawn
 *    `<Python根>/src/features/library/_library_cli.py`，隔离 env 强制覆盖，
 *    超时 taskkill 进程树；返回 { stdout 信封, stderr NDJSON[], code, timedOut }；
 * 2. 真实学习库 + calib_core 全量指纹（fileFingerprint），run-delta A/B 比对；
 * 3. 契约 schema 校验（Python jsonschema 子进程）；
 * 4. parity 双路桥：直引 Qt page.thumb_cache_name 对照，不可行时退回转写参考
 *    实现 + 结构黄金断言，并显式给出 pageAvailable=false 与原因（禁止静默 pass）。
 *
 * 不修改生产 Python；临时产物全部落在 HARNESS_DATA_ROOT / os.tmpdir()。
 */
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  FFMPEG,
  FFPROBE,
  HARNESS_DATA_ROOT,
  HARNESS_PYTHONPATH,
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  makeShortMedia,
  probeMedia,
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
  HARNESS_SYNC_DIR,
  HARNESS_SYNC_KB,
  HARNESS_SYNC_ROOT,
  PYTHON_EXE,
  PYTHON_ROOT,
  REAL_KB,
  TS_ROOT,
  makeShortMedia,
  probeMedia,
  tempDir,
  uniqueRequestId,
  verifyPython
}

/** library-service 入口（薄注册壳 _library_cli.py）。 */
export const LIBRARY_ENTRY = (
  process.env.VT_LIBRARY_SERVICE_ENTRY ||
  path.join(PYTHON_ROOT, 'src', 'features', 'library', '_library_cli.py')
).trim()

/** 契约 schema（contracts/library-service.schema.json）。 */
export const LIBRARY_SCHEMA_FILE = path.join(TS_ROOT, 'contracts', 'library-service.schema.json')

export function libraryEntry() {
  return (process.env.VT_LIBRARY_SERVICE_ENTRY || LIBRARY_ENTRY).trim()
}

export function verifyLibrary() {
  for (const file of [PYTHON_EXE, libraryEntry()]) {
    if (!fs.existsSync(file)) throw new Error(`缺少 library 测试依赖：${file}`)
  }
}

/** 纯视频夹具（无音轨；lavfi color + libx264，兼容 mp4/mkv/mov 容器）。 */
export function makeVideoMedia(file, { seconds = 1, size = '320x180' } = {}) {
  if (!fs.existsSync(FFMPEG)) throw new Error(`缺少 ffmpeg：${FFMPEG}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const result = spawnSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=${size}:d=${seconds}`,
    '-an',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    file
  ], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (result.status !== 0) throw new Error(`ffmpeg 生成纯视频夹具失败：${(result.stderr || '').slice(-400)}`)
  return file
}

/** 解析 stderr NDJSON 行；非 JSON 行原样保留为 {type:'raw', line}。 */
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

/**
 * 启动一次 library-service 子进程（不等待结束），返回 { promise, child }。
 * 隔离口径与 editor harness startEditorService 逐行对齐；extraEnv 之后强制覆盖。
 */
export function startLibraryService(request, options = {}) {
  verifyPython()
  verifyLibrary()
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
    VT_LIBRARY_SERVICE_ENTRY: libraryEntry(),
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    ...env,
    ...extraEnv,
    // 最后钉死隔离口径：测试期间禁止 kb-sync，数据根只能是临时目录。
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
  const child = spawn(exe, [entry || libraryEntry()], {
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
      reject(new Error(`library-service 超时（${timeoutMs}ms）`))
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

/** 一次一请求的封装：startLibraryService + await promise。 */
export async function runLibraryService(request, options = {}) {
  const { promise } = startLibraryService(request, options)
  return promise
}

// ============================================================
// 隔离负例：真实学习库 + calib_core 全量指纹（只读，绝不写入）
// ============================================================

/** 单文件指纹：SHA256（大写）+ size + mtime_ns。 */
export function fileFingerprint(file) {
  const st = fs.statSync(file, { bigint: true })
  const sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex')
    .toUpperCase()
  return { path: file, sha256, size: String(st.size), mtimeNs: String(st.mtimeNs) }
}

/** 汇总目录下全部 *.py 指纹（calib_core 全量，不只 5 个）。 */
function dirPythonFingerprints(dir, prefix) {
  const out = {}
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.py')) continue
    const full = path.join(dir, entry.name)
    out[`${prefix}/${entry.name}`] = fileFingerprint(full)
  }
  return out
}

/** 真实学习库 + 真实 calib_core 指纹快照（存在才收录）。 */
export function realKbAndCalibFingerprints() {
  const out = {}
  if (fs.existsSync(REAL_KB)) out.kb = fileFingerprint(REAL_KB)
  if (fs.existsSync(REAL_KB + '.bak')) out.kbBak = fileFingerprint(REAL_KB + '.bak')
  const calibDir = path.join(PYTHON_ROOT, 'src', 'calib_core')
  Object.assign(out, dirPythonFingerprints(calibDir, 'calib_core'))
  return out
}

/** 断言两个指纹快照逐字段一致（全程零写入）。 */
export function assertFingerprintsUnchanged(before, after) {
  for (const key of Object.keys(before)) {
    const b = before[key]
    const a = after[key]
    if (!a) throw new Error(`受保护文件 ${key} 在测试期间消失：${b.path}`)
    for (const field of ['sha256', 'size', 'mtimeNs']) {
      if (b[field] !== a[field]) {
        throw new Error(`受保护文件 ${key} 被改写：${b.path} ${field} ${b[field]} -> ${a[field]}`)
      }
    }
  }
}

// ============================================================
// 契约 schema 校验（Python jsonschema 子进程；与 editor 同款口径）
// ============================================================

const SCHEMA_CHECK_BRIDGE = `# -*- coding: utf-8 -*-
"""契约 schema 校验桥（仅测试用）。

argv[1] = library-service.schema.json 路径
stdin   = [{"name": ..., "ref": "#/$defs/ScanSuccess"|null, "value": {...}}, ...]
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
        sch = {"$ref": ref, "$defs": defs} if ref else schema
        messages = ["%s: %s" % (list(e.path), e.message)
                    for e in sorted(Draft202012Validator(sch).iter_errors(item["value"]),
                                    key=lambda e: list(e.path))]
        if messages:
            errors.append({"name": item.get("name"), "messages": messages})
    sys.stdout.write(json.dumps({"errors": errors}, ensure_ascii=False))


if __name__ == "__main__":
    main()
`

const SCHEMA_CHECK_BRIDGE_FILE = path.join(HARNESS_DATA_ROOT, 'library_schema_check.py')
fs.writeFileSync(SCHEMA_CHECK_BRIDGE_FILE, SCHEMA_CHECK_BRIDGE, 'utf8')

/** 用 Python jsonschema（Draft 2020-12）批量校验实例；全过返回 null。 */
export function validateSchemaInstances(instances, { timeoutMs = 60000 } = {}) {
  if (!fs.existsSync(LIBRARY_SCHEMA_FILE)) throw new Error(`契约 schema 不存在：${LIBRARY_SCHEMA_FILE}`)
  const result = spawnSync(PYTHON_EXE, [SCHEMA_CHECK_BRIDGE_FILE, LIBRARY_SCHEMA_FILE], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    input: JSON.stringify(instances),
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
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

// ============================================================
// parity 双路桥：Qt page.thumb_cache_name 直引对照 / 转写参考实现兜底
// ============================================================

const PARITY_BRIDGE = `# -*- coding: utf-8 -*-
"""thumb_cache_name parity 桥（仅测试用）。

左路：features.library._library_service.thumb_cache_name（被测实现）。
右路优先：features.library.page.thumb_cache_name（Qt 源函数，headless 只
import 不建 QApplication）；Qt 不可用时退回从 page.py:33-45 转写的参考实现，
并在 pageAvailable=False + pageReason 显式标注，禁止静默 pass。
"""
import hashlib
import json
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.join(os.environ["VT_PYTHON_ROOT"], "src"))

from features.library._library_service import thumb_cache_name as svc_name  # noqa: E402

ref_name = None
page_available = False
page_reason = None
try:
    from features.library.page import thumb_cache_name as ref_name  # noqa: E402
    page_available = True
except Exception as e:  # noqa: BLE001
    page_reason = "%s: %s" % (type(e).__name__, str(e)[:300])

    def ref_name(path):  # 逐字转写自 page.py:33-45
        stem = os.path.splitext(os.path.basename(path))[0]
        try:
            stamp = int(os.path.getmtime(path))
        except OSError:
            stamp = 0
        digest = hashlib.md5(os.path.abspath(path).encode("utf-8", "replace")).hexdigest()[:8]
        return re.sub(r"[^\\w.-]", "_", stem)[:60] + "__" + digest + "__" + str(stamp) + ".jpg"


def main():
    base = tempfile.mkdtemp(prefix="vt-lib-parity-")

    def add(rel, content=b"x" * 10):
        p = os.path.join(base, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as fh:
            fh.write(content)
        return p

    fixtures = [
        ("cjk", add("中文 片段.mp4")),
        ("japanese", add("サンプル動画.mkv")),
        ("long-stem", add("长" * 70 + ".webm")),
        ("ext-upper", add("UPPER.MP4")),
        ("ext-mixed", add("mixed.Mkv")),
        ("same-name-A", add("dirA/same.mp4")),
        ("same-name-B", add("dirB/same.mp4")),
        ("sanitize", add("a#b&c d!.ts")),
        ("missing-mtime", os.path.join(base, "no-such-file.mov")),
    ]
    cases = []
    for name, p in fixtures:
        svc = svc_name(p)
        ref = ref_name(p)
        m = re.fullmatch(r"(.+)__([0-9a-f]{8})__(\\d+)\\.jpg", svc)
        structural = {
            "endswithJpg": svc.endswith(".jpg"),
            "digest8Hex": bool(m),
            "stampDigits": bool(m),
            "stemLenLe60": (len(m.group(1)) <= 60) if m else False,
        }
        cases.append({"name": name, "path": p, "svc": svc, "ref": ref,
                      "match": svc == ref, "structural": structural})
    json.dump({"pageAvailable": page_available, "pageReason": page_reason,
               "cases": cases}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
`

const PARITY_BRIDGE_FILE = path.join(HARNESS_DATA_ROOT, 'library_parity_bridge.py')
fs.writeFileSync(PARITY_BRIDGE_FILE, PARITY_BRIDGE, 'utf8')

/** 跑 parity 桥，返回 { pageAvailable, pageReason, cases }。 */
export function runParityBridge({ timeoutMs = 60000 } = {}) {
  const result = spawnSync(PYTHON_EXE, [PARITY_BRIDGE_FILE], {
    cwd: PYTHON_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      VT_PYTHON_ROOT: PYTHON_ROOT,
      VT_DATA_ROOT: HARNESS_DATA_ROOT,
      PYTHONPATH: HARNESS_PYTHONPATH
    }
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`parity 桥失败：${(result.stderr || '').slice(-500)}`)
  }
  return JSON.parse(result.stdout.trim())
}
