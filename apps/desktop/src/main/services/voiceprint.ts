// @version 4.22.5

/**
 * 主播声纹服务：文件层（模板 / 启用名单 / 筛选开关）原生读写，
 * 向量推理（录入）复用 Python `features/voiceprint/speaker_voiceprint`。
 *
 * 为什么不重写：
 * - 声纹编码器是 192 维 CAM++ 前向 + 自研 fbank / 归一化，重写等于重训一套口径，
 *   跨端得分不可比；Python 侧还有多片段一致性校验、素材体检、库内混淆检查。
 * - 名单与开关只是 JSON 读改写，原生化省掉一次 2.5s 的 numpy 冷启动。
 *
 * 读写语义照 `speaker_voiceprint`：`selection.json` 里同时住 `enabled` /
 * `auto_filter` / `filter_mode`，任何一处写入都必须读-改-写，不许整份重建。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

import type { VoiceprintAction, VoiceprintCallResult, VoiceprintStatus } from '../../shared/types'
import {
  VOICEPRINT_DIR_NAME,
  VOICEPRINT_SELECTION_FILE,
  normalizeSelection,
  templateFileName,
  templateNameOf,
  toStatus,
  withSelection
} from '../../shared/voiceprint'
import { resolvePythonDataRoot } from './calib-migration'
import { programRoot } from './portable-paths'
import { resolvePythonCliConfig } from './python-cli'

export interface VoiceprintDeps {
  /** 覆盖声纹目录（测试用） */
  dir?: string
  env?: NodeJS.ProcessEnv
  /** 覆盖录入执行（测试用） */
  enroll?: (request: Extract<VoiceprintAction, { action: 'enroll' }>) => Promise<VoiceprintCallResult>
}

/**
 * 声纹目录：`VT_VOICEPRINT_DIR` > 程序目录/data/voiceprint。
 *
 * 声纹是用户数据，必须跟程序目录走（便携 = 整个文件夹拷走即可带走声纹库）；
 * Python 引擎目录只是运行时依赖，不能把用户声纹写回引擎目录，否则换版本/重装即丢。
 */
export function voiceprintDir(deps: VoiceprintDeps = {}): string {
  if (deps.dir) return path.resolve(deps.dir)
  const env = deps.env ?? process.env
  const override = (env.VT_VOICEPRINT_DIR || '').trim()
  if (override) return path.resolve(override)
  return path.join(programRoot(env), 'data', VOICEPRINT_DIR_NAME)
}

/** 旧口径目录（Python 引擎数据根/data/voiceprint）：只用于一次性搬迁。 */
function legacyVoiceprintDir(env: NodeJS.ProcessEnv): string | null {
  const root = resolvePythonDataRoot(env)
  if (!root) return null
  const legacy = path.resolve(root, 'data', VOICEPRINT_DIR_NAME)
  const current = path.resolve(programRoot(env), 'data', VOICEPRINT_DIR_NAME)
  return legacy.toLowerCase() === current.toLowerCase() ? null : legacy
}

let legacyStoreChecked = false

/**
 * 程序目录接管声纹库：把旧引擎数据根下的模板与名单搬一份过来（只补缺，不覆盖）。
 * 失败不影响主流程——新目录照样可读写，最坏是用户重新录入一次。
 */
function adoptLegacyStore(dir: string, env: NodeJS.ProcessEnv): void {
  if (legacyStoreChecked) return
  legacyStoreChecked = true
  const legacy = legacyVoiceprintDir(env)
  if (!legacy || !fs.existsSync(legacy)) return
  try {
    const files = fs.readdirSync(legacy).filter((name) => /\.json$/i.test(name))
    if (!files.length) return
    fs.mkdirSync(dir, { recursive: true })
    for (const name of files) {
      const target = path.join(dir, name)
      if (fs.existsSync(target)) continue
      fs.copyFileSync(path.join(legacy, name), target)
    }
  } catch {
    /* 搬迁失败按「新库为空」继续，不阻塞状态读取 */
  }
}

function nowText(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  )
}

function listTemplates(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .map(templateNameOf)
      .filter((name): name is string => Boolean(name))
      .sort()
  } catch {
    return []
  }
}

function readSelectionObject(dir: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, VOICEPRINT_SELECTION_FILE), 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function readSelection(dir: string, templates: readonly string[]): string[] {
  const obj = readSelectionObject(dir)
  const raw = Array.isArray(obj?.enabled) ? (obj?.enabled as unknown[]) : []
  return normalizeSelection(raw.map(String), templates)
}

function readAutoFilter(dir: string): boolean {
  return readSelectionObject(dir)?.auto_filter === true
}

function readFilterMode(dir: string): 'precision' | 'recall' {
  return readSelectionObject(dir)?.filter_mode === 'recall' ? 'recall' : 'precision'
}

function writeSelectionObject(dir: string, obj: Record<string, unknown>): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, VOICEPRINT_SELECTION_FILE), JSON.stringify(obj, null, 1), 'utf8')
}

export function readVoiceprintStatus(deps: VoiceprintDeps = {}): VoiceprintStatus {
  const dir = voiceprintDir(deps)
  if (!deps.dir) adoptLegacyStore(dir, deps.env ?? process.env)
  const templates = listTemplates(dir)
  return toStatus(templates, readSelection(dir, templates), readAutoFilter(dir), readFilterMode(dir), dir)
}

export function selectVoiceprints(names: readonly string[], deps: VoiceprintDeps = {}): VoiceprintStatus {
  const dir = voiceprintDir(deps)
  const templates = listTemplates(dir)
  const keep = normalizeSelection(names, templates)
  const obj = withSelection(readSelectionObject(dir), keep, nowText())
  writeSelectionObject(dir, obj)
  return readVoiceprintStatus(deps)
}

export function setVoiceprintAutoFilter(enabled: boolean, deps: VoiceprintDeps = {}): VoiceprintStatus {
  const dir = voiceprintDir(deps)
  const obj = readSelectionObject(dir) ?? {}
  obj.auto_filter = Boolean(enabled)
  obj.updated = nowText()
  writeSelectionObject(dir, obj)
  return readVoiceprintStatus(deps)
}

export function deleteVoiceprint(name: string, deps: VoiceprintDeps = {}): VoiceprintStatus {
  const dir = voiceprintDir(deps)
  const file = path.join(dir, templateFileName(name))
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* 删不掉也要把名单更新到真实状态 */
  }
  const templates = listTemplates(dir)
  const selection = readSelection(dir, templates)
  const obj = withSelection(readSelectionObject(dir), selection, nowText())
  writeSelectionObject(dir, obj)
  return readVoiceprintStatus(deps)
}

/** 录入脚本：只做「参数 → Python 引擎 → JSON」的翻译，不改引擎任何行为。 */
const ENROLL_SCRIPT = `
import json, sys
from features.voiceprint import speaker_voiceprint as vp

req = json.load(sys.stdin)
name = str(req.get("name") or "主播")
try:
    if req.get("auto", True):
        obj = vp.enroll_auto(req["src"], name=name, append=bool(req.get("append")))
    else:
        obj = vp.enroll(req["src"], start=req.get("start"), dur=req.get("duration"),
                        name=name, append=bool(req.get("append")))
    warnings = obj.get("warnings") or []
    quality = obj.get("quality") or {}
    out = {"ok": True, "name": obj.get("name") or name,
           "path": obj.get("path"),
           "warnings": [str(w) for w in warnings],
           "verdict": quality.get("verdict")}
except Exception as exc:
    out = {"ok": False, "error": str(exc)}
sys.stdout.write(json.dumps(out, ensure_ascii=False))
`

function runEnroll(
  request: Extract<VoiceprintAction, { action: 'enroll' }>,
  dir: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<VoiceprintCallResult> {
  const config = resolvePythonCliConfig(env)
  const srcDir = path.join(config.root, 'src')
  // Python 侧口径是 `<VT_DATA_ROOT>/data/voiceprint`，这里要把声纹目录上溯两级，
  // 否则引擎会把模板写回自己的安装目录。
  const dataRoot = path.resolve(dir, '..', '..')
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(config.executable, ['-c', ENROLL_SCRIPT], {
        cwd: srcDir,
        windowsHide: true,
        env: { ...env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', VT_DATA_ROOT: dataRoot }
      })
    } catch (error) {
      resolve({ ok: false, error: `无法启动 Python 声纹引擎：${(error as Error).message}` })
      return
    }
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve({ ok: false, error: '声纹录入超时（15 分钟）。' })
    }, 15 * 60 * 1000)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, error: `Python 声纹引擎启动失败：${error.message}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const tail = stderr.trim().split(/\r?\n/).slice(-6).join('\n')
      if (code !== 0) {
        resolve({ ok: false, error: `声纹录入失败（退出码 ${code}）：${tail || '无输出'}` })
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          ok?: boolean
          name?: string
          error?: string
          warnings?: string[]
          verdict?: string
        }
        if (!parsed.ok) {
          resolve({ ok: false, error: parsed.error || '声纹录入失败。', detail: tail || undefined })
          return
        }
        const notes = [...(parsed.warnings ?? []), parsed.verdict ? `体检：${parsed.verdict}` : '']
          .filter(Boolean)
          .join('；')
        resolve({
          ok: true,
          enrolledName: parsed.name,
          detail: notes || undefined
        })
      } catch {
        resolve({ ok: false, error: '声纹引擎返回了无法解析的输出。', detail: stdout.slice(0, 400) })
      }
    })
    child.stdin?.end(JSON.stringify(request))
  })
}

/** IPC 入口：一个通道四类动作，统一返回最新状态。 */
export async function voiceprintCall(
  request: VoiceprintAction,
  deps: VoiceprintDeps = {}
): Promise<VoiceprintCallResult> {
  try {
    const dir = voiceprintDir(deps)
    if (!deps.dir) adoptLegacyStore(dir, deps.env ?? process.env)
    switch (request.action) {
      case 'status':
        return { ok: true, status: readVoiceprintStatus(deps) }
      case 'select':
        return { ok: true, status: selectVoiceprints(request.names ?? [], deps) }
      case 'autoFilter':
        return { ok: true, status: setVoiceprintAutoFilter(Boolean(request.enabled), deps) }
      case 'delete':
        return { ok: true, status: deleteVoiceprint(request.name, deps) }
      case 'enroll': {
        const result = deps.enroll
          ? await deps.enroll(request)
          : await runEnroll(request, dir, deps.env ?? process.env)
        if (!result.ok) return result
        return { ...result, status: readVoiceprintStatus(deps) }
      }
      default:
        return { ok: false, error: '未知的声纹操作。' }
    }
  } catch (error) {
    return { ok: false, error: `声纹操作失败：${(error as Error).message}` }
  }
}
