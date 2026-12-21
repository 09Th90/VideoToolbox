
/**
 * 字幕批量扫描：把「文件 + 文件夹」混合输入展开成确定的字幕任务列表。
 *
 * 纪律：
 * - 收 .srt / .vtt / .ass / .ssa / .json（与底层 ASRData.from_subtitle_file 对齐）；
 * - 目录扫描跳过本应用产物与已有译文，避免重复翻译；
 * - 全程异步 fs，不阻塞主进程；符号链接/ junction 默认不跟随；
 * - 上限触发时整批拒绝，不悄悄只跑前 N 个。
 */
import fs from 'node:fs'
import type { Dirent, Stats } from 'node:fs'
import path from 'node:path'

import { siblingOutput } from './file-paths'
import { targetSuffix } from './subtitle-python'
import { TRANSLATE_INPUT_LABEL, isTranslateSubtitleFile } from '../../shared/subtitle-formats'

export interface ScanInput {
  paths: string[]
  target: string
  recursive?: boolean
  maxFiles?: number
  maxDepth?: number
  signal?: AbortSignal
}

export interface ScanItem {
  src: string
  origin: 'file' | 'dir'
}

export interface ScanResult {
  files: ScanItem[]
  /** 字幕候选被跳过：显式非 .srt、空文件、已有译文、重复等。 */
  skipped: Array<{ path: string; reason: string }>
  /** 文件夹里的非字幕 / 忽略目录 / 链接等，仅用于日志。 */
  ignored: number
  /** 字幕候选总数（files + skipped）。 */
  totalCandidates: number
  /** 达到 maxFiles 上限，队列应整批拒绝。 */
  truncated: boolean
  /** 根路径级致命错误（盘符根等）。 */
  error?: string
  /** 读目录/stat 失败等非致命告警。 */
  warnings: string[]
  canceled: boolean
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '__pycache__',
  '$recycle.bin',
  'system volume information'
])

const SUBTITLE_EXT_RE = /\.(?:srt|vtt|ass|ssa|json)$/i

const NATURAL_COLLATOR = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' })

function canonicalKey(input: string): string {
  const resolved = path.resolve(input)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function realKey(input: string): Promise<string> {
  try {
    return canonicalKey(await fs.promises.realpath(input))
  } catch {
    return canonicalKey(input)
  }
}

function isSupportedSubtitle(input: string): boolean {
  return isTranslateSubtitleFile(input)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 本应用可能产出的派生字幕：当前目标译文 + 双语/校准/AI/翻译副本。 */
function isDerivedSubtitle(name: string, target: string): boolean {
  const suffix = escapeRegExp(targetSuffix(target))
  if (new RegExp(`${suffix}(?: ?\\(\\d+\\))?\\.(?:srt|vtt|ass|ssa|json)$`, 'i').test(name)) return true
  return /\.(?:bilingual|calib\d*|ai|translated)(?: ?\(\d+\))?\.(?:srt|vtt|ass|ssa|json)$/i.test(name)
}

function isIgnoredDirName(name: string): boolean {
  const lower = name.toLowerCase()
  return name.startsWith('.') || IGNORED_DIRS.has(lower)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.promises.access(file)
    return true
  } catch {
    return false
  }
}

/**
 * 展开输入。显式文件优先于目录里扫到的同一路径；结果按目录自然顺序排列。
 */
export async function collectSubtitleSources(input: ScanInput): Promise<ScanResult> {
  const recursive = input.recursive !== false
  const maxFiles = Math.max(1, Math.floor(input.maxFiles ?? 1000))
  const maxDepth = Math.max(1, Math.floor(input.maxDepth ?? 8))
  const target = input.target || '简体中文'

  const files: ScanItem[] = []
  const fileIndex = new Map<string, number>()
  const skipped: Array<{ path: string; reason: string }> = []
  const warnings: string[] = []
  let ignored = 0
  let truncated = false
  let canceled = false

  const candidateCount = () => files.length + skipped.length

  const addFile = async (src: string, origin: 'file' | 'dir'): Promise<void> => {
    const key = await realKey(src)
    const existing = fileIndex.get(key)
    if (existing !== undefined) {
      if (origin === 'file' && files[existing].origin === 'dir') files[existing] = { src, origin }
      return
    }
    fileIndex.set(key, files.length)
    files.push({ src, origin })
  }

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (canceled || truncated || input.signal?.aborted) {
      if (input.signal?.aborted) canceled = true
      return
    }
    let entries: Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch (error) {
      warnings.push(`无法读取目录：${dir}（${errorMessage(error)}）`)
      return
    }
    entries.sort((a, b) => NATURAL_COLLATOR.compare(a.name, b.name))

    for (const entry of entries) {
      if (canceled || truncated || input.signal?.aborted) {
        if (input.signal?.aborted) canceled = true
        return
      }
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        ignored += 1
        continue
      }
      if (entry.isDirectory()) {
        if (!recursive || depth + 1 > maxDepth || isIgnoredDirName(entry.name)) {
          ignored += 1
          continue
        }
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) {
        ignored += 1
        continue
      }
      if (!isSupportedSubtitle(entry.name)) {
        ignored += 1
        continue
      }
      if (isDerivedSubtitle(entry.name, target)) {
        ignored += 1
        continue
      }
      if (candidateCount() >= maxFiles) {
        truncated = true
        return
      }
      let stat: Stats
      try {
        stat = await fs.promises.stat(full)
      } catch (error) {
        skipped.push({ path: full, reason: `无法读取文件：${errorMessage(error)}` })
        continue
      }
      if (stat.size === 0) {
        skipped.push({ path: full, reason: '空文件' })
        continue
      }
      const expected = siblingOutput(full, targetSuffix(target))
      if (expected && (await fileExists(expected))) {
        skipped.push({ path: full, reason: `已有译文：${path.basename(expected)}` })
        continue
      }
      await addFile(full, 'dir')
    }
  }

  for (const raw of input.paths) {
    if (canceled || truncated) break
    if (input.signal?.aborted) {
      canceled = true
      break
    }
    const value = (raw || '').trim()
    if (!value) continue
    const resolved = path.resolve(value)
    if (path.parse(resolved).root === resolved) {
      return {
        files: [],
        skipped: [],
        ignored,
        totalCandidates: 0,
        truncated: false,
        error: '请拖入具体的字幕文件或文件夹，不要拖盘符根目录。',
        warnings,
        canceled: false
      }
    }

    let stat: Stats
    try {
      stat = await fs.promises.stat(resolved)
    } catch {
      skipped.push({ path: resolved, reason: '路径不存在' })
      continue
    }

    if (stat.isDirectory()) {
      if (candidateCount() >= maxFiles) {
        truncated = true
        break
      }
      await walk(resolved, 0)
      continue
    }

    if (!stat.isFile()) {
      skipped.push({ path: resolved, reason: '不是文件或文件夹' })
      continue
    }
    if (!SUBTITLE_EXT_RE.test(resolved)) {
      skipped.push({ path: resolved, reason: `不是支持的字幕文件（支持 ${TRANSLATE_INPUT_LABEL}）` })
      continue
    }
    if (stat.size === 0) {
      skipped.push({ path: resolved, reason: '空文件' })
      continue
    }
    if (candidateCount() >= maxFiles) {
      truncated = true
      break
    }
    await addFile(resolved, 'file')
  }

  return {
    files,
    skipped,
    ignored,
    totalCandidates: candidateCount(),
    truncated,
    warnings,
    canceled
  }
}
