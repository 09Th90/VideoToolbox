// @version 4.22.5

/**
 * 主播声纹筛选执行链（Round13 / W2 补齐）：转录成功后，按 `selection.json`
 * 的开关自动调用 Python `speaker_voiceprint.filter_srt` 生成主播字幕。
 *
 * 职责边界（与同目录 `voiceprint.ts` 区分）：
 * - `voiceprint.ts`：模板 / 名单 / 开关的文件层读写与录入（enroll）；
 * - 本文件：转录完成后的**筛选触发决策**与 **filter_srt 执行链**——
 *   触发条件判定、参数装配、熔断（aborted）处置、失败隔离。
 *
 * 铁律：
 * - 筛选失败 / 超时 / 熔断一律**不删除、不改写**已产出的原 SRT；失败路径只返回
 *   `ok:false`，文件系统不动。
 * - `aborted` 状态必须来自引擎返回值；缺键时拒绝伪造 `aborted=false`，按
 *   `engine-error` 收口。
 * - 本文件不新增 IPC 通道；上层（Organizer 接线）只消费此处导出的纯函数与类型。
 *
 * 行为口径照 oracle：`D:\Agent Work\软件开发\视频工具箱\src\features\voiceprint\speaker_voiceprint.py`
 * 的 `filter_srt`（约 2683 行起）与其 CLI 段（约 3310–3343 行）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

import { VOICEPRINT_SELECTION_FILE } from '../../shared/voiceprint'
import { programRoot } from './portable-paths'
import { resolvePythonCliConfig } from './python-cli'

export type VoiceprintFilterMode = 'precision' | 'recall'

export interface VoiceprintSelectionState {
  autoFilter: boolean
  /** 已归一（去空、去重、保序）的模板名；不校验模板文件是否存在。 */
  enabled: string[]
  filterMode: VoiceprintFilterMode
}

export interface VoiceprintFilterRequest {
  /** 转录源媒体（音频 / 视频）。 */
  src: string
  /** 转录产出的 SRT。 */
  srtPath: string
  /** 模板名列表（多声纹取并集）；空列表引擎会抛 VoiceprintError。 */
  templates: string[]
  mode?: VoiceprintFilterMode
  /** 缺省 `<srt stem>_主播.srt`。 */
  outPath?: string
  /** 缺省用 Python 默认（0.05）；传 0 关闭熔断。 */
  minKeepRatio?: number
  inPlaceBackup?: string | null
}

export interface VoiceprintFilterStats {
  out: string | null
  total: number
  keep: number
  review: number
  drop: number
  keptTotal: number
  mode: 'precision' | 'recall'
  keepRatio: number
  minKeepRatio: number
  aborted: boolean
  keptPath: string | null
  reviewPath: string | null
  threshold: number | null
  thresholdSource: string
  templates: string[]
}

export type VoiceprintFilterResult =
  | { ok: true; stats: VoiceprintFilterStats }
  | {
      ok: false
      code: 'skipped' | 'not-configured' | 'timeout' | 'engine-error' | 'invalid-request'
      error: string
      detail?: string | null
    }

export interface VoiceprintFilterDecision {
  run: boolean
  reason: string
  templates: string[]
  mode: VoiceprintFilterMode
}

export interface VoiceprintFilterDeps {
  env?: NodeJS.ProcessEnv
  /** 注入执行器（单测用）；不给就真跑 python -c。 */
  runner?: (request: VoiceprintFilterRequest) => Promise<VoiceprintFilterResult>
  /** 覆盖 python 可执行 / 源仓根（测试用）。 */
  executable?: string
  pythonRoot?: string
  timeoutMs?: number
}

/** 与录入同档：15 分钟硬超时（长片解码 + 提取 + 聚类才是最贵的一步）。 */
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000

const DEFAULT_SELECTION: VoiceprintSelectionState = {
  autoFilter: false,
  enabled: [],
  filterMode: 'precision'
}

function cleanTemplateNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const name = String(item ?? '').trim()
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

function normalizeMode(value: unknown): VoiceprintFilterMode {
  return value === 'recall' ? 'recall' : 'precision'
}

type SelectionRead =
  | { status: 'ok'; obj: Record<string, unknown> }
  | { status: 'missing' }
  | { status: 'corrupt' }

function readSelectionRaw(dir: string): SelectionRead {
  const file = path.join(dir, VOICEPRINT_SELECTION_FILE)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' }
    return { status: 'corrupt' }
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { status: 'ok', obj: parsed as Record<string, unknown> }
    }
    return { status: 'corrupt' }
  } catch {
    return { status: 'corrupt' }
  }
}

/**
 * 读 `selection.json` 的 `auto_filter` / `enabled` / `filter_mode` 原始值；
 * 文件缺失 / 损坏 / 非对象一律返回默认（视为不跑）。
 */
export function readSelectionState(dir: string): VoiceprintSelectionState {
  const read = readSelectionRaw(dir)
  if (read.status !== 'ok') return { ...DEFAULT_SELECTION }
  return {
    autoFilter: read.obj.auto_filter === true,
    enabled: cleanTemplateNames(read.obj.enabled),
    filterMode: normalizeMode(read.obj.filter_mode)
  }
}

/**
 * 触发决策：转录成功后是否自动跑筛选。
 * - 文件缺失 / 损坏 / `auto_filter !== true` / `enabled` 为空 → `run:false`，
 *   reason 明确给出分支；调用方据此**根本不 spawn**。
 */
export function resolveFilterDecision(
  dir: string,
  _env?: NodeJS.ProcessEnv
): VoiceprintFilterDecision {
  const read = readSelectionRaw(dir)
  if (read.status === 'missing') {
    return { run: false, reason: 'selection.json 不存在，视为不跑筛选。', templates: [], mode: 'precision' }
  }
  if (read.status === 'corrupt') {
    return { run: false, reason: 'selection.json 损坏或格式非法，视为不跑筛选。', templates: [], mode: 'precision' }
  }

  const state = readSelectionState(dir)
  if (!state.autoFilter) {
    return {
      run: false,
      reason: '自动筛选未开启（auto_filter 不为 true）。',
      templates: [],
      mode: state.filterMode
    }
  }
  if (state.enabled.length === 0) {
    return {
      run: false,
      reason: '启用名单为空（enabled 无可用模板），视为不跑筛选。',
      templates: [],
      mode: state.filterMode
    }
  }
  return {
    run: true,
    reason: '开关开启且名单非空，执行声纹筛选。',
    templates: state.enabled,
    mode: state.filterMode
  }
}

/** 入参自检：缺 src / srtPath / 空名单一律 invalid-request，不进执行器。 */
function validateRequest(request: VoiceprintFilterRequest): string | null {
  if (!String(request.src ?? '').trim()) return '缺少转录源媒体 src。'
  if (!String(request.srtPath ?? '').trim()) return '缺少转录产出 SRT 路径 srtPath。'
  const templates = cleanTemplateNames(request.templates)
  if (templates.length === 0) return '没有可用的声纹模板（先 enroll 录入）。'
  return null
}

/**
 * Python 内联脚本：参数 → `filter_srt` → 收敛成 TS 侧 stats 信封。
 * - stdout 只落一个 JSON；过程异常走信封 `ok:false`，不抛到进程外。
 * - `aborted` 缺键时拒绝伪造 false，直接按引擎错误收口。
 */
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
        kwargs = {
            "src": req["src"],
            "srt_path": req["srtPath"],
            "template": templates,
            "out_path": req.get("outPath"),
        }
        if req.get("mode") in ("recall", "precision"):
            kwargs["mode"] = req["mode"]
        if req.get("minKeepRatio") is not None:
            kwargs["min_keep_ratio"] = float(req["minKeepRatio"])
        if req.get("inPlaceBackup") is not None:
            kwargs["in_place_backup"] = req.get("inPlaceBackup")
        res = vp.filter_srt(**kwargs)
        if "aborted" not in res:
            raise RuntimeError("filter_srt 返回结果缺少 aborted 标记，拒绝伪造熔断状态")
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
            "aborted": bool(res["aborted"]),
            "keptPath": res.get("kept_path"),
            "reviewPath": res.get("review_path"),
            "threshold": (float(thr) if thr is not None else None),
            "thresholdSource": str(res.get("threshold_source") or ""),
            "templates": [str(n) for n in (res.get("templates") or [])],
        }
        out = {"ok": True, "stats": stats}
except Exception as exc:
    out = {"ok": False, "code": "engine-error", "error": str(exc)}
sys.stdout.write(json.dumps(out, ensure_ascii=False))
`

function toNumber(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** TS 侧二次收敛：引擎信封字段再兜底一遍，缺键按 0 / null 处理；aborted 不伪造。 */
function normalizeStats(raw: Record<string, unknown>): VoiceprintFilterStats {
  const abortedRaw = raw.aborted
  if (typeof abortedRaw !== 'boolean') {
    throw new Error('引擎结果缺少有效的 aborted 标记，拒绝伪造熔断状态。')
  }
  const mode: VoiceprintFilterMode = raw.mode === 'recall' ? 'recall' : 'precision'
  return {
    out: toStringOrNull(raw.out),
    total: toNumber(raw.total),
    keep: toNumber(raw.keep),
    review: toNumber(raw.review),
    drop: toNumber(raw.drop),
    keptTotal: toNumber(raw.keptTotal),
    mode,
    keepRatio: toNumber(raw.keepRatio),
    minKeepRatio: toNumber(raw.minKeepRatio),
    aborted: abortedRaw,
    keptPath: toStringOrNull(raw.keptPath),
    reviewPath: toStringOrNull(raw.reviewPath),
    threshold:
      raw.threshold == null
        ? null
        : Number.isFinite(Number(raw.threshold))
          ? Number(raw.threshold)
          : null,
    thresholdSource: typeof raw.thresholdSource === 'string' ? raw.thresholdSource : '',
    templates: Array.isArray(raw.templates) ? raw.templates.map(String) : []
  }
}

interface ResolvedPython {
  root: string
  executable: string
  srcDir: string
}

function resolvePython(deps: VoiceprintFilterDeps, env: NodeJS.ProcessEnv): ResolvedPython | null {
  let root = (deps.pythonRoot || '').trim()
  if (!root) {
    try {
      root = resolvePythonCliConfig(env).root
    } catch {
      return null
    }
  }
  root = path.resolve(root)
  const srcDir = path.join(root, 'src')
  if (!fs.existsSync(srcDir)) return null
  let executable = (deps.executable || '').trim()
  if (!executable) {
    try {
      executable = resolvePythonCliConfig(env).executable
    } catch {
      executable = process.platform === 'win32' ? 'python' : 'python3'
    }
  }
  return { root, executable, srcDir }
}

type FilterErrorCode = 'skipped' | 'not-configured' | 'timeout' | 'engine-error' | 'invalid-request'

function fail(code: FilterErrorCode, error: string, detail?: string | null): VoiceprintFilterResult {
  return { ok: false, code, error, ...(detail ? { detail } : {}) }
}

/** 真实子进程执行：`python -c <FILTER_SCRIPT>`，cwd = `<pythonRoot>\src`，stdin 传 JSON。 */
function spawnPythonFilter(
  request: VoiceprintFilterRequest,
  deps: VoiceprintFilterDeps,
  env: NodeJS.ProcessEnv
): Promise<VoiceprintFilterResult> {
  const resolved = resolvePython(deps, env)
  if (!resolved) {
    return Promise.resolve(
      fail('not-configured', '未配置可用的 Python 引擎根目录（VT_PYTHON_ROOT 或显式配置）。')
    )
  }

  const timeoutMs = deps.timeoutMs && deps.timeoutMs > 0 ? deps.timeoutMs : DEFAULT_TIMEOUT_MS
  const stdinPayload = JSON.stringify({
    src: request.src,
    srtPath: request.srtPath,
    outPath: request.outPath ?? null,
    templates: cleanTemplateNames(request.templates),
    mode: request.mode ?? null,
    minKeepRatio: typeof request.minKeepRatio === 'number' ? request.minKeepRatio : null,
    inPlaceBackup: request.inPlaceBackup ?? null
  })

  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(resolved.executable, ['-c', FILTER_SCRIPT], {
        cwd: resolved.srcDir,
        windowsHide: true,
        env: {
          ...env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          VT_DATA_ROOT: programRoot(env)
        }
      })
    } catch (error) {
      resolve(fail('engine-error', `无法启动 Python 声纹引擎：${(error as Error).message}`))
      return
    }

    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve(fail('timeout', `声纹筛选超时（${Math.round(timeoutMs / 60000)} 分钟），已终止引擎进程。`))
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve(fail('engine-error', `Python 声纹引擎启动失败：${error.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const tail = stderr.trim().split(/\r?\n/).slice(-6).join('\n')
      if (code !== 0) {
        resolve(fail('engine-error', `声纹筛选失败（退出码 ${code}）：${tail || '无输出'}`, tail || null))
        return
      }
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
      } catch {
        resolve(
          fail('engine-error', '声纹引擎返回了无法解析的输出。', stdout.slice(0, 400) || tail || null)
        )
        return
      }
      if (parsed.ok === false) {
        const codeTag =
          parsed.code === 'invalid-request' || parsed.code === 'not-configured'
            ? parsed.code
            : 'engine-error'
        resolve(
          fail(codeTag, String(parsed.error || '声纹筛选失败。'), tail || (parsed.detail ? String(parsed.detail) : null))
        )
        return
      }
      try {
        const stats = normalizeStats((parsed.stats ?? {}) as Record<string, unknown>)
        resolve({ ok: true, stats })
      } catch (error) {
        resolve(fail('engine-error', `声纹筛选结果收敛失败：${(error as Error).message}`, tail || null))
      }
    })
    child.stdin?.on('error', () => {})
    try {
      child.stdin?.end(stdinPayload, 'utf8')
    } catch {
      /* 进程已退出 / 管道关闭：以 close 事件结果为准 */
    }
  })
}

/**
 * 筛选执行入口：先做入参自检，再走注入 runner 或真实子进程。
 * 失败路径不触碰任何字幕文件；原 SRT 的保留 / 改写由引擎按熔断规则自行决定。
 */
export async function runVoiceprintFilter(
  request: VoiceprintFilterRequest,
  deps: VoiceprintFilterDeps = {}
): Promise<VoiceprintFilterResult> {
  const env = deps.env ?? process.env
  const invalid = validateRequest(request)
  if (invalid) {
    return fail('invalid-request', invalid)
  }
  try {
    if (deps.runner) {
      return await deps.runner(request)
    }
    return await spawnPythonFilter(request, deps, env)
  } catch (error) {
    return fail('engine-error', `声纹筛选执行异常：${(error as Error).message}`)
  }
}
