#!/usr/bin/env node
/**
 * 将技能真源 .agents/skills 镜像到 .claude/skills。
 *
 * 用法：
 *   node tools/skills/sync-agent-skills.mjs --sync
 *   node tools/skills/sync-agent-skills.mjs --check
 */
import { copyFile, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SOURCE_ROOT = path.join(ROOT, '.agents', 'skills')
const TARGET_ROOT = path.join(ROOT, '.claude', 'skills')
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', '__pycache__', '.pytest_cache'])

function isIgnored(name) {
  return IGNORED_NAMES.has(name) || name.endsWith('.pyc')
}

function toFsPath(root, relPath) {
  return path.join(root, ...relPath.split('/'))
}

async function listFiles(root, relDir = '') {
  let entries
  try {
    entries = await readdir(path.join(root, ...relDir.split('/').filter(Boolean)), { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }

  const files = []
  for (const entry of entries) {
    if (isIgnored(entry.name)) continue
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...await listFiles(root, relPath))
    } else if (entry.isFile()) {
      files.push(relPath)
    }
  }
  return files.sort((a, b) => a.localeCompare(b))
}

async function collectDiff() {
  const sourceFiles = await listFiles(SOURCE_ROOT)
  if (sourceFiles.length === 0) {
    throw new Error(`技能真源为空或不存在：${SOURCE_ROOT}`)
  }
  const targetFiles = await listFiles(TARGET_ROOT)
  const sourceSet = new Set(sourceFiles)
  const targetSet = new Set(targetFiles)

  const missing = sourceFiles.filter((file) => !targetSet.has(file))
  const extra = targetFiles.filter((file) => !sourceSet.has(file))
  const different = []

  for (const file of sourceFiles) {
    if (!targetSet.has(file)) continue
    const [sourceBuffer, targetBuffer] = await Promise.all([
      readFile(toFsPath(SOURCE_ROOT, file)),
      readFile(toFsPath(TARGET_ROOT, file)),
    ])
    if (!sourceBuffer.equals(targetBuffer)) different.push(file)
  }

  return { sourceFiles, missing, extra, different }
}

async function syncMirror() {
  const sourceFiles = await listFiles(SOURCE_ROOT)
  if (sourceFiles.length === 0) {
    throw new Error(`技能真源为空或不存在：${SOURCE_ROOT}`)
  }

  await rm(TARGET_ROOT, { recursive: true, force: true })
  await mkdir(TARGET_ROOT, { recursive: true })

  for (const file of sourceFiles) {
    const sourcePath = toFsPath(SOURCE_ROOT, file)
    const targetPath = toFsPath(TARGET_ROOT, file)
    await mkdir(path.dirname(targetPath), { recursive: true })
    await copyFile(sourcePath, targetPath)
  }

  console.log(`skills 已同步：${sourceFiles.length} 个文件 → .claude/skills`)
}

async function checkMirror() {
  const { sourceFiles, missing, extra, different } = await collectDiff()
  if (missing.length === 0 && extra.length === 0 && different.length === 0) {
    console.log(`skills 镜像一致：${sourceFiles.length} 个文件`)
    return
  }

  console.error('skills 镜像与真源不一致（请修改 .agents/skills 后运行 npm run skills:sync）：')
  for (const file of missing) console.error(`  缺失  .claude/skills/${file}`)
  for (const file of extra) console.error(`  多余  .claude/skills/${file}`)
  for (const file of different) console.error(`  漂移  .claude/skills/${file}`)
  process.exitCode = 1
}

const args = process.argv.slice(2)
if (args.length !== 1 || (args[0] !== '--sync' && args[0] !== '--check')) {
  console.error('用法：node tools/skills/sync-agent-skills.mjs --sync | --check')
  process.exit(2)
}

try {
  if (args[0] === '--sync') {
    await syncMirror()
  } else {
    await checkMirror()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
}