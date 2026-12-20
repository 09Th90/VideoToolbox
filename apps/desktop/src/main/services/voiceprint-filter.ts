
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
import { writeTextAtomic } from './atomic-fs'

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

/* ------------------------------------------------------------------ *
 * 新链路（ASR Agent JSONL）0 重转写重算（节点 16/17）
 *
 * 新链路转写时声纹流已与转写并行跑完，`subtitle.agent.jsonl` 每行都带
 * `simScore` / `speakerId` / `flags`。此处只读 JSONL 重算 keep/review/drop，
 * 不再解码音频、不再起 Python 进程——调阈值或切 precision/recall 都是毫秒级。
 * 语义与 Python `speaker_voiceprint.filter_srt` 对齐：
 * - score >= threshold → keep；score < low → drop；其余（含无分数 / NaN）→ review；
 * - precision：成品只留 keep，review 另存 `_待复核.srt`；recall：成品留 keep+review；
 * - keepRatio < minKeepRatio → 熔断：原成品不动，候选另存 `_疑似误杀.srt`。
 * ------------------------------------------------------------------ */

export const REFILTER_DEFAULT_THRESHOLD = 0.55
export const REFILTER_DEFAULT_LOW = 0.45
export const REFILTER_DEFAULT_MIN_KEEP_RATIO = 0.05

/** JSONL 里重算需要的最小行结构（其余字段原样忽略，不丢行）。 */
export interface RefilterSubtitleRow {
  id: number
  startMs: number
  endMs: number
  text: string
  simScore: number | null
  speakerId: string | null
}

/** 重算策略：默认值全可覆写；`thresholdOverride` 供交互式微调（不改 selection.json）。 */
export interface VoiceprintRefilterPolicy {
  /** agent 链路产出的成品 SRT（用于推导默认输出路径）。 */
  srtPath?: string | null
  /** 缺省 `<srt stem>_主播.srt`。 */
  outPath?: string | null
  templates: string[]
  mode?: VoiceprintFilterMode
  threshold?: number | null
  low?: number | null
  /** 缺省 0.05；传 0 关闭熔断。 */
  minKeepRatio?: number
  /** 声纹目录（`selection.json` 的 `threshold_override` 与模板 `calib` 所在）。 */
  voiceprintDir?: string | null
  thresholdOverride?: { threshold?: number | null; low?: number | null } | null
}

export interface VoiceprintRefilterDecision {
  id: number
  startMs: number
  endMs: number
  state: 'keep' | 'review' | 'drop'
  score: number | null
  speakerId: string | null
  text: string
}

export type VoiceprintRefilterResult =
  | {
      ok: true
      stats: VoiceprintFilterStats
      decisions: VoiceprintRefilterDecision[]
      kept: RefilterSubtitleRow[]
      review: RefilterSubtitleRow[]
      dropped: RefilterSubtitleRow[]
    }
  | { ok: false; code: 'invalid-request' | 'engine-error'; error: string; detail?: string | null }

export interface ResolvedThresholds {
  threshold: number
  low: number
  source: 'explicit' | 'global_override' | 'template_calib' | 'factory'
}

type ThresholdResolve =
  | ({ ok: true } & ResolvedThresholds)
  | { ok: false; error: string }

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function readTemplateCalib(dir: string, name: string): { threshold: number | null; low: number | null } {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return { threshold: null, low: null }
    const calib = (parsed as Record<string, unknown>).calib
    if (!calib || typeof calib !== 'object') return { threshold: null, low: null }
    const c = calib as Record<string, unknown>
    return { threshold: finiteOrNull(c.threshold), low: finiteOrNull(c.low) }
  } catch {
    return { threshold: null, low: null }
  }
}

function readGlobalThresholdOverride(dir: string): { threshold: number | null; low: number | null } {
  const read = readSelectionRaw(dir)
  if (read.status !== 'ok') return { threshold: null, low: null }
  const ov = read.obj.threshold_override
  if (!ov || typeof ov !== 'object' || Array.isArray(ov)) return { threshold: null, low: null }
  const o = ov as Record<string, unknown>
  return { threshold: finiteOrNull(o.threshold), low: finiteOrNull(o.low) }
}

/**
 * 阈值解析，优先级与 Python `resolve_thresholds` 对齐：
 * explicit（策略显式 / 交互微调）> selection.json `threshold_override` > 模板 `calib`（多模板取窄：threshold 取最小、low 取最大）> 出厂 0.55/0.45。
 * 只给一个键时，另一个按键位同规则从模板 calib / 出厂补齐。
 */
export function resolveRefilterThresholds(policy: VoiceprintRefilterPolicy): ThresholdResolve {
  const calibs: Array<{ threshold: number; low: number }> = []
  const vpDir = (policy.voiceprintDir || '').trim()
  if (vpDir) {
    for (const name of cleanTemplateNames(policy.templates)) {
      const c = readTemplateCalib(vpDir, name)
      if (c.threshold !== null && c.low !== null && c.low > 0 && c.threshold <= 1 && c.low <= c.threshold) {
        calibs.push({ threshold: c.threshold, low: c.low })
      }
    }
  }
  const calibThr = calibs.length ? Math.min(...calibs.map((c) => c.threshold)) : null
  const calibLow = calibs.length ? Math.max(...calibs.map((c) => c.low)) : null

  let threshold: number | null = null
  let low: number | null = null
  let source: ResolvedThresholds['source'] = 'factory'

  const explicit = policy.thresholdOverride ?? {
    threshold: policy.threshold ?? null,
    low: policy.low ?? null
  }
  const exT = finiteOrNull(explicit.threshold)
  const exL = finiteOrNull(explicit.low)
  if (exT !== null || exL !== null) {
    threshold = exT
    low = exL
    source = 'explicit'
  }
  if (source === 'factory' && vpDir) {
    const ov = readGlobalThresholdOverride(vpDir)
    if (ov.threshold !== null || ov.low !== null) {
      threshold = ov.threshold
      low = ov.low
      source = 'global_override'
    }
  }
  if (source === 'factory' && calibs.length) {
    threshold = calibThr
    low = calibLow
    source = 'template_calib'
  }
  if (source === 'factory') {
    threshold = REFILTER_DEFAULT_THRESHOLD
    low = REFILTER_DEFAULT_LOW
  }
  if (threshold === null) threshold = calibThr ?? REFILTER_DEFAULT_THRESHOLD
  if (low === null) low = calibLow ?? REFILTER_DEFAULT_LOW
  if (!(low > 0 && low <= threshold && threshold <= 1)) {
    return {
      ok: false,
      error: `阈值非法（应满足 0 < low <= threshold <= 1）：threshold=${threshold} low=${low}（来源 ${source}）`
    }
  }
  return { ok: true, threshold, low, source }
}

/** 解析 `subtitle.agent.jsonl`；坏行（非法 JSON / 非对象）直接报错，不静默丢行。 */
export function parseSubtitleAgentJsonl(text: string): RefilterSubtitleRow[] {
  const rows: RefilterSubtitleRow[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (error) {
      throw new Error(`第 ${i + 1} 行不是合法 JSON：${(error as Error).message}`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`第 ${i + 1} 行不是对象。`)
    }
    const obj = parsed as Record<string, unknown>
    const startMs = finiteOrNull(obj.startMs)
    const endMs = finiteOrNull(obj.endMs)
    if (startMs === null || endMs === null) {
      throw new Error(`第 ${i + 1} 行缺少 startMs / endMs。`)
    }
    rows.push({
      id: finiteOrNull(obj.id) ?? rows.length + 1,
      startMs,
      endMs,
      text: typeof obj.text === 'string' ? obj.text : String(obj.text ?? ''),
      simScore: finiteOrNull(obj.simScore),
      speakerId: typeof obj.speakerId === 'string' && obj.speakerId.trim() ? obj.speakerId : null
    })
  }
  return rows
}

function refilterOutPath(policy: VoiceprintRefilterPolicy): string | null {
  if (policy.outPath) return policy.outPath
  const srt = (policy.srtPath || '').trim()
  if (!srt) return null
  const ext = path.extname(srt) || '.srt'
  return path.join(path.dirname(srt), `${path.basename(srt, path.extname(srt))}_主播${ext}`)
}

/** 与 Python `_suspect_path` / `_review_path` 同规则：`<stem><suffix><ext>`，已存在加 `_1`、`_2`。 */
function siblingWithSuffix(outPath: string, suffix: string): string {
  const ext = path.extname(outPath)
  const stem = path.basename(outPath, ext)
  const dir = path.dirname(outPath)
  let candidate = path.join(dir, `${stem}${suffix}${ext}`)
  let seq = 0
  while (fs.existsSync(candidate)) {
    seq += 1
    candidate = path.join(dir, `${stem}${suffix}_${seq}${ext}`)
  }
  return candidate
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** SRT 时间戳 `HH:MM:SS,mmm`（与 `ASRData.to_srt` 的 `to_srt_ts` 一致）。 */
export function formatSrtTimestamp(ms: number): string {
  const total = Math.max(0, Math.round(ms))
  const h = Math.floor(total / 3_600_000)
  const m = Math.floor((total % 3_600_000) / 60_000)
  const s = Math.floor((total % 60_000) / 1000)
  const rem = total % 1000
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${String(rem).padStart(3, '0')}`
}

/** 与 `ASRData.to_srt` 同版式：块间空行、块尾换行、LF、无 BOM、序号从 1 连续。 */
export function renderRowsSrt(rows: Array<Pick<RefilterSubtitleRow, 'startMs' | 'endMs' | 'text'>>): string {
  const blocks = rows.map(
    (row, index) =>
      `${index + 1}\n${formatSrtTimestamp(row.startMs)} --> ${formatSrtTimestamp(row.endMs)}\n${row.text}\n`
  )
  return blocks.join('\n')
}

/**
 * 复用 `renderRowsSrt` 的分块与文本处理，仅做两处 VTT 适配：前置 `WEBVTT` +
 * 空行；时间戳行的毫秒分隔符 `,` → `.`（按整行时间戳正则匹配，绝不全局
 * 替换，正文里的逗号原样保留）。
 */
export function renderRowsVtt(rows: Array<Pick<RefilterSubtitleRow, 'startMs' | 'endMs' | 'text'>>): string {
  const timestampLine = /^\d+:\d{2}:\d{2},\d{3} --> \d+:\d{2}:\d{2},\d{3}$/
  const srt = renderRowsSrt(rows)
  const body = srt
    .split('\n')
    .map((line) => (timestampLine.test(line) ? line.replace(/,/g, '.') : line))
    .join('\n')
  return `WEBVTT\n\n${body}`
}

/**
 * 纯函数重算（不碰磁盘、不起进程）：读入 JSONL 行，按策略给出每条 keep/review/drop 与统计。
 * `stats.out` 只是按命名规则推导的**目标路径**；`stats.keptPath` / `stats.reviewPath` 恒为 null，
 * 实际落盘路径（含已存在避让序号）由 `refilterFromJsonl` 写盘后回填。
 */
export function summarizeRefilter(
  rows: RefilterSubtitleRow[],
  policy: VoiceprintRefilterPolicy
): VoiceprintRefilterResult {
  const resolved = resolveRefilterThresholds(policy)
  if (!resolved.ok) return { ok: false, code: 'invalid-request', error: resolved.error }
  const { threshold, low, source } = resolved
  const mode: VoiceprintFilterMode = policy.mode === 'recall' ? 'recall' : 'precision'
  const minKeepRatio =
    typeof policy.minKeepRatio === 'number' && Number.isFinite(policy.minKeepRatio)
      ? Math.max(0, policy.minKeepRatio)
      : REFILTER_DEFAULT_MIN_KEEP_RATIO

  const decisions: VoiceprintRefilterDecision[] = []
  const kept: RefilterSubtitleRow[] = []
  const review: RefilterSubtitleRow[] = []
  const dropped: RefilterSubtitleRow[] = []
  for (const row of rows) {
    const score = row.simScore
    let state: VoiceprintRefilterDecision['state']
    if (score === null || !Number.isFinite(score)) state = 'review'
    else if (score >= threshold) state = 'keep'
    else if (score < low) state = 'drop'
    else state = 'review'
    decisions.push({
      id: row.id,
      startMs: row.startMs,
      endMs: row.endMs,
      state,
      score,
      speakerId: row.speakerId,
      text: row.text
    })
    if (state === 'keep') kept.push(row)
    else if (state === 'drop') dropped.push(row)
    else {
      review.push(row)
      if (mode === 'recall') kept.push(row)
    }
  }
  // 保持原时间顺序（recall 模式下 keep/review 交错进来）
  kept.sort((a, b) => a.startMs - b.startMs || a.id - b.id)

  const total = rows.length
  const keepCount = decisions.filter((d) => d.state === 'keep').length
  const reviewCount = review.length
  const dropCount = dropped.length
  const keptTotal = kept.length
  const keepRatio = total > 0 ? keptTotal / total : 0
  const aborted = minKeepRatio > 0 && keepRatio < minKeepRatio
  const outPath = refilterOutPath(policy)

  const stats: VoiceprintFilterStats = {
    out: aborted || !outPath || keptTotal === 0 ? null : outPath,
    total,
    keep: keepCount,
    review: reviewCount,
    drop: dropCount,
    keptTotal,
    mode,
    keepRatio,
    minKeepRatio,
    aborted,
    keptPath: null,
    reviewPath: null,
    threshold,
    thresholdSource: source,
    templates: cleanTemplateNames(policy.templates)
  }
  return { ok: true, stats, decisions, kept, review, dropped }
}

/**
 * 节点 17 入口：从 agent JSONL 重算声纹筛选并落盘（0 重转写、0 子进程）。
 * - fresh（非熔断）：写 `<stem>_主播.srt`；precision 且存在存疑行时另写 `<stem>_待复核.srt`；
 * - 熔断（aborted）：**不写成品**，候选另写 `<stem>_疑似误杀.srt`，原 SRT 不动；
 * - 任何失败只在返回值体现，不删除、不改写已存在的成品字幕。
 */
export function refilterFromJsonl(
  jsonlPath: string,
  policy: VoiceprintRefilterPolicy
): VoiceprintRefilterResult {
  const templates = cleanTemplateNames(policy.templates)
  if (!templates.length) {
    return { ok: false, code: 'invalid-request', error: '没有可用的声纹模板（先 enroll 录入）。' }
  }
  const cleanPolicy: VoiceprintRefilterPolicy = { ...policy, templates }
  if (!jsonlPath || !fs.existsSync(jsonlPath)) {
    return { ok: false, code: 'engine-error', error: `找不到 agent 字幕 JSONL：${jsonlPath || '(空路径)'}` }
  }
  let rows: RefilterSubtitleRow[]
  try {
    rows = parseSubtitleAgentJsonl(fs.readFileSync(jsonlPath, 'utf8'))
  } catch (error) {
    return { ok: false, code: 'engine-error', error: `解析 agent 字幕 JSONL 失败：${(error as Error).message}` }
  }
  const summary = summarizeRefilter(rows, cleanPolicy)
  if (!summary.ok) return summary

  const stats: VoiceprintFilterStats = { ...summary.stats }
  try {
    const outPath = refilterOutPath(cleanPolicy)
    if (stats.aborted) {
      if (outPath && summary.kept.length > 0) {
        const suspect = siblingWithSuffix(outPath, '_疑似误杀')
        writeTextAtomic(suspect, renderRowsSrt(summary.kept))
        stats.keptPath = suspect
      }
    } else if (outPath && summary.kept.length > 0) {
      writeTextAtomic(outPath, renderRowsSrt(summary.kept))
      stats.out = outPath
      if (stats.mode === 'precision' && summary.review.length > 0) {
        const reviewPath = siblingWithSuffix(outPath, '_待复核')
        writeTextAtomic(reviewPath, renderRowsSrt(summary.review))
        stats.reviewPath = reviewPath
      }
    }
  } catch (error) {
    return { ok: false, code: 'engine-error', error: `写入声纹筛选字幕失败：${(error as Error).message}` }
  }
  return { ...summary, stats }
}
