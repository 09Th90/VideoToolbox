// @version 4.26.0

/**
 * 离线 ASR Agent（20 节点，`engine/src/features/transcribe/agent/`）主进程辅助层。
 *
 * 职责边界：
 * - 内部 `strategy` 组装：转录请求里的 `strategy` 字段是本层在**主进程内部**附带的
 *   运行策略，不改前端、不新增 IPC / 设置项（UI 不变）；
 * - 运行产物只读访问：`<data>/asr_agent/runs/<runId>/{result.json,bill.json,subtitle.agent.jsonl}`，
 *   供声纹 0 重转写重算（voiceprint-filter.refilterFromJsonl）与账单汇总使用；
 * - 默认引擎不在 TS 侧钉死：只有显式传 `engine` 才写进 strategy；否则由 Python 侧
 *   `VT_ASR_AGENT_ENGINE` > `<data>/asr_agent.json` > 代码默认决定（完整验收后缺省 agent；
 *   legacy 只作内部回退）。
 *
 * 本文件不 import Electron、不写任何文件。
 */
import fs from 'node:fs'
import path from 'node:path'

import { programRoot } from './portable-paths'
import { parseSubtitleAgentJsonl, renderRowsSrt, type VoiceprintFilterMode } from './voiceprint-filter'
import { copyFileAtomic, writeTextAtomic } from './atomic-fs'

/** 与 Python `agent/contracts.py` 的 SCHEMA_VERSION 对齐。 */
export const ASR_AGENT_SCHEMA_VERSION = 1

export const AGENT_RUN_FILE = {
  jsonl: 'subtitle.agent.jsonl',
  bill: 'bill.json',
  result: 'result.json',
  checkpoint: 'checkpoint.json'
} as const

/** 引擎 transcribe 结果里 `jobs[i].agent` 的视图（不污染 shared/types 的 TranscribeJob）。 */
export interface AsrAgentJobInfo {
  runId: string
  jsonl: string | null
  bill: string | null
  result: string | null
  degraded: string[]
}

export interface AgentStrategyInput {
  /** 只在内部回退 / 单测时显式传；缺省留给 Python 侧默认决策。 */
  engine?: 'legacy' | 'agent' | null
  /** UI 语言下拉选择的 ISO 码（`en` / `zh` / `ja`…）；null/空 = 自动检测。 */
  language?: string | null
  /** 声纹筛选已启用时附带，让后端声纹流与转写并行跑同一份 PCM。 */
  voiceprint?: { templates: string[]; mode?: VoiceprintFilterMode } | null
  workId?: string | null
  topology?: 'cascade' | 'consensus' | 'single' | null
  hotwords?: string[] | null
}

/**
 * 组装 transcribe 请求的 `strategy` 子对象（白名单键，与 `validate_strategy` 对齐）。
 * 没有任何可写字段时返回 null（请求里不带 strategy，Python 全默认）。
 */
export function buildTranscribeStrategy(input: AgentStrategyInput): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  const engine = (input.engine || '').trim().toLowerCase()
  if (engine === 'legacy' || engine === 'agent') out.engine = engine
  const language = (input.language || '').trim().toLowerCase()
  if (language) out.language = language
  const workId = (input.workId || '').trim()
  if (workId) out.workId = workId
  const topology = (input.topology || '').trim().toLowerCase()
  if (topology === 'cascade' || topology === 'consensus' || topology === 'single') out.topology = topology
  if (Array.isArray(input.hotwords)) {
    const terms = input.hotwords.map((t) => String(t ?? '').trim()).filter(Boolean)
    if (terms.length) out.hotwords = { terms }
  }
  const vp = input.voiceprint
  if (vp && Array.isArray(vp.templates)) {
    const templates = Array.from(
      new Set(vp.templates.map((t) => String(t ?? '').trim()).filter(Boolean))
    )
    if (templates.length) {
      out.voiceprint = {
        templates,
        mode: vp.mode === 'recall' ? 'recall' : 'precision'
      }
    }
  }
  return Object.keys(out).length ? out : null
}

/** 解析 `jobs[i].agent`；缺 runId 或无对象一律 null（旧链路 job 没有该字段）。 */
export function parseAgentJobInfo(raw: unknown, env?: NodeJS.ProcessEnv): AsrAgentJobInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const runId = typeof obj.runId === 'string' ? obj.runId.trim() : ''
  if (!runId || !sanitizeAgentRunId(runId)) return null
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
  let jsonl = strOrNull(obj.jsonl)
  let bill = strOrNull(obj.bill)
  let result = strOrNull(obj.result)
  // 缺路径时按约定目录补齐（runs/<runId>/...），便于旧 payload / 部分字段缺失时兜底。
  const dir = agentRunDir(runId, env)
  const fallback = (p: string | null, name: string): string | null => {
    if (p) return p
    const candidate = path.join(dir, name)
    return fs.existsSync(candidate) ? candidate : null
  }
  jsonl = fallback(jsonl, AGENT_RUN_FILE.jsonl)
  bill = fallback(bill, AGENT_RUN_FILE.bill)
  result = fallback(result, AGENT_RUN_FILE.result)
  const degraded = Array.isArray(obj.degraded)
    ? obj.degraded.map((d) => String(d ?? '').trim()).filter(Boolean)
    : []
  return { runId, jsonl, bill, result, degraded }
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v ?? '')).filter(Boolean) : []
}

/** `<data>/asr_agent`（与 Python `paths.agent_dir()` 同口径，数据根取 programRoot）。 */
export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(programRoot(env), 'data', 'asr_agent')
}

/** `<data>/asr_agent/runs`。 */
export function agentRunsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(agentDir(env), 'runs')
}

/** 清洗并校验 runId：替换路径非法字符后为空 / `.` / `..` 一律视为非法（返回 null）。 */
export function sanitizeAgentRunId(runId: string): string | null {
  const safe = String(runId || '').replace(/[\\/:*?"<>|]/g, '_').trim()
  if (!safe || safe === '.' || safe === '..') return null
  return safe
}

/** `<data>/asr_agent/runs/<runId>`（runId 非法时抛错，保证不越出 runs 目录）。 */
export function agentRunDir(runId: string, env: NodeJS.ProcessEnv = process.env): string {
  const safe = sanitizeAgentRunId(runId)
  const root = path.resolve(agentRunsDir(env))
  const dir = safe ? path.resolve(root, safe) : null
  if (!safe || dir === null || path.dirname(dir) !== root) {
    throw new Error(`非法 runId：${JSON.stringify(String(runId ?? ''))}`)
  }
  return dir
}

export interface AgentRunFiles {
  runId: string
  runDir: string
  jsonl: string | null
  bill: string | null
  result: string | null
  checkpoint: string | null
}

function existingOrNull(file: string): string | null {
  try {
    return fs.existsSync(file) ? file : null
  } catch {
    return null
  }
}

/** 按 runId 定位一次运行的落盘文件（存在才返回路径）。 */
export function resolveAgentRunFiles(runId: string, env: NodeJS.ProcessEnv = process.env): AgentRunFiles {
  const runDir = agentRunDir(runId, env)
  return {
    runId,
    runDir,
    jsonl: existingOrNull(path.join(runDir, AGENT_RUN_FILE.jsonl)),
    bill: existingOrNull(path.join(runDir, AGENT_RUN_FILE.bill)),
    result: existingOrNull(path.join(runDir, AGENT_RUN_FILE.result)),
    checkpoint: existingOrNull(path.join(runDir, AGENT_RUN_FILE.checkpoint))
  }
}

function readJsonObject(file: string | null): Record<string, unknown> | null {
  if (!file) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** 读取 `result.json`（RunManifest）；缺失 / 损坏返回 null。 */
export function readAgentResult(resultPath: string | null): Record<string, unknown> | null {
  return readJsonObject(resultPath)
}

/** 读取 `bill.json`；缺失 / 损坏返回 null。 */
export function readAgentBill(billPath: string | null): Record<string, unknown> | null {
  return readJsonObject(billPath)
}

/** 账单展示用的扁平视图（主进程日志 / 文档示例 / 单测断言用）。 */
export interface AgentBillSummary {
  runId: string
  chunks: number
  cloudChunks: number
  localChunks: number
  cachedChunks: number
  skippedChunks: number
  cloudRatio: number
  billableSeconds: number
  arbitratedSeconds: number
  degradedCount: number
  rows: number
  engines: string[]
}

export function summarizeAgentBill(bill: Record<string, unknown> | null): AgentBillSummary | null {
  if (!bill) return null
  const totals = (bill.totals && typeof bill.totals === 'object' ? bill.totals : {}) as Record<string, unknown>
  const num = (v: unknown): number => {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
  }
  const byNode = (bill.byNode && typeof bill.byNode === 'object' ? bill.byNode : {}) as Record<string, unknown>
  const n19 = (byNode['19'] && typeof byNode['19'] === 'object' ? byNode['19'] : {}) as Record<string, unknown>
  const byEngine = (bill.byEngine && typeof bill.byEngine === 'object' ? bill.byEngine : {}) as Record<string, unknown>
  return {
    runId: String(bill.runId || ''),
    chunks: num(totals.chunks),
    cloudChunks: num(totals.cloudChunks),
    localChunks: num(totals.localChunks),
    cachedChunks: num(totals.cachedChunks),
    skippedChunks: num(totals.skippedChunks),
    cloudRatio: num(totals.cloudRatio),
    billableSeconds: num(totals.billableSeconds),
    arbitratedSeconds: num(totals.arbitratedSeconds),
    degradedCount: num(totals.degraded),
    rows: num(n19.rows),
    engines: Object.keys(byEngine)
  }
}

export interface AgentRunSummary {
  runId: string
  status: string
  workId: string
  source: string
  language: string | null
  rows: number
  chunks: number
  durationSec: number
  degraded: string[]
  createdAt: string | null
  updatedAt: string | null
  files: AgentRunFiles
  bill: AgentBillSummary | null
}

/**
 * 列出 `<data>/asr_agent/runs` 下的运行记录（按 updatedAt 倒序；只读，不抛异常）。
 * 无 result.json 的目录（跑到一半 / 旧残留）也列出，status 标 `unknown`。
 */
export function listAgentRuns(env: NodeJS.ProcessEnv = process.env): AgentRunSummary[] {
  const root = agentRunsDir(env)
  let names: string[]
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return []
  }
  const out: AgentRunSummary[] = []
  for (const name of names) {
    const files = resolveAgentRunFiles(name, env)
    const manifest = readAgentResult(files.result)
    const numOf = (v: unknown): number => {
      const n = Number(v)
      return Number.isFinite(n) ? n : 0
    }
    out.push({
      runId: name,
      status: manifest ? String(manifest.status || 'unknown') : 'unknown',
      workId: manifest ? String(manifest.workId || '') : '',
      source: manifest ? String(manifest.source || '') : '',
      language: manifest && typeof manifest.language === 'string' ? manifest.language : null,
      rows: manifest ? numOf(manifest.rows) : 0,
      chunks: manifest ? numOf(manifest.chunks) : 0,
      durationSec: manifest ? numOf(manifest.durationSec) : 0,
      degraded: manifest ? asStringArray(manifest.degraded) : [],
      createdAt: manifest && typeof manifest.createdAt === 'string' ? manifest.createdAt : null,
      updatedAt: manifest && typeof manifest.updatedAt === 'string' ? manifest.updatedAt : null,
      files,
      bill: summarizeAgentBill(readAgentBill(files.bill))
    })
  }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.runId.localeCompare(b.runId))
  return out
}

/* ------------------------------------------------------------------ *
 * 节点 19：导出（仅服务函数，不新增 IPC / 不改前端导出入口）
 * ------------------------------------------------------------------ */

export interface AgentExportResult {
  ok: boolean
  runId: string
  error?: string
  /** 导出到 `destDir` 的实际文件（bill/result 缺失时为 null；不伪造）。 */
  files?: { jsonl: string; bill: string | null; result: string | null; srt: string }
}

/**
 * 把一次 agent 运行导出到 `destDir`（文件名规则：`<workId>.agent.jsonl` / `.bill.json` / `.result.json` / `.srt`）：
 * - JSONL / bill / result 原样字节拷贝（临时文件 + rename 原子替换）；
 * - SRT 由 JSONL 行重渲染（全部行，不套声纹筛选——筛选后成品由 `refilterFromJsonl` 产出 `_主播.srt`）。
 */
export function exportAgentRun(
  runId: string,
  destDir: string,
  env: NodeJS.ProcessEnv = process.env
): AgentExportResult {
  if (!sanitizeAgentRunId(runId)) {
    return { ok: false, runId, error: `非法 runId：${JSON.stringify(String(runId ?? ''))}` }
  }
  const files = resolveAgentRunFiles(runId, env)
  if (!files.jsonl) {
    return { ok: false, runId, error: `运行 ${runId} 缺少 subtitle.agent.jsonl，无法导出。` }
  }
  if (!String(destDir || '').trim()) {
    return { ok: false, runId, error: '缺少导出目录 destDir。' }
  }
  try {
    fs.mkdirSync(destDir, { recursive: true })
    const rows = parseSubtitleAgentJsonl(fs.readFileSync(files.jsonl, 'utf8'))
    const manifest = readAgentResult(files.result)
    const rawWorkId = String(manifest?.workId || runId).replace(/[\\/:*?"<>|]/g, '_').trim() || runId
    const outJsonl = path.join(destDir, `${rawWorkId}.agent.jsonl`)
    const outSrt = path.join(destDir, `${rawWorkId}.srt`)
    const outBill = files.bill ? path.join(destDir, `${rawWorkId}.bill.json`) : null
    const outResult = files.result ? path.join(destDir, `${rawWorkId}.result.json`) : null
    copyFileAtomic(files.jsonl, outJsonl)
    if (files.bill && outBill) copyFileAtomic(files.bill, outBill)
    if (files.result && outResult) copyFileAtomic(files.result, outResult)
    writeTextAtomic(outSrt, renderRowsSrt(rows))
    return { ok: true, runId, files: { jsonl: outJsonl, bill: outBill, result: outResult, srt: outSrt } }
  } catch (error) {
    return { ok: false, runId, error: `导出失败：${(error as Error).message}` }
  }
}