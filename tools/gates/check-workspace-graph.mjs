// @version 4.22.5

/**
 * Workspace 依赖图门禁（干净 clone 可复现性保障）。
 *
 * 检查 A：每个 workspace 源码（apps/*\/src、packages/*\/src）里的 @vt/* import
 *         必须已在该 workspace 的 package.json 声明
 *         （dependencies / devDependencies / peerDependencies / optionalDependencies）。
 * 检查 B：根 package.json 的 build 脚本中 `npm run build -w <name>` 序列
 *         必须覆盖所有含 build 脚本的 workspace，且满足依赖拓扑序（被依赖者先构建）。
 *
 * 背景：packages/*\/dist 被 gitignore，干净 clone 下若 build 顺序缺漏或依赖未声明，
 * 构建 / 类型检查 / dev 启动会因缺少 dist 而不可复现。
 *
 * 用法：node tools/gates/check-workspace-graph.mjs
 * 退出码：0 全部通过；1 存在违规（失败清单打印到 stdout）。
 */
'use strict'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SRC_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts'])
const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out'])

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** 展开根 workspaces 配置（本仓库仅使用 "apps/*" / "packages/*" 形式）。 */
function listWorkspaces() {
  const root = readJson(path.join(ROOT, 'package.json'))
  const workspaces = []
  for (const pattern of root.workspaces ?? []) {
    const base = pattern.replace(/\/\*$/, '')
    const baseDir = path.join(ROOT, base)
    if (!fs.existsSync(baseDir)) continue
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const pkgFile = path.join(baseDir, entry.name, 'package.json')
      if (!fs.existsSync(pkgFile)) continue
      workspaces.push({ dir: path.join(baseDir, entry.name), pkg: readJson(pkgFile) })
    }
  }
  return { root, workspaces }
}

function walk(dir, out) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(full, out)
    } else if (entry.isFile() && SRC_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full)
    }
  }
}

/** 剥离块注释与行注释，避免注释里的示例 import 造成误报（保留冒号后的 //，如 URL）。 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/** 匹配 from '@vt/x'、import '@vt/x'、import('@vt/x')、require('@vt/x')，含子路径。 */
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"](@vt\/[a-zA-Z0-9._-]+)(?:\/[^'"]*)?['"]/g

const { root, workspaces } = listWorkspaces()
const byName = new Map(workspaces.map((w) => [w.pkg.name, w]))
const failures = []
let checkedFiles = 0
let checkedImports = 0

// ---- 检查 A：源码 @vt/* import 必须已声明 ----
for (const ws of workspaces) {
  const declared = new Set()
  for (const field of DEP_FIELDS) {
    for (const name of Object.keys(ws.pkg[field] ?? {})) declared.add(name)
  }
  const srcDir = path.join(ws.dir, 'src')
  const files = []
  walk(srcDir, files)
  files.sort()
  for (const file of files) {
    checkedFiles += 1
    const text = stripComments(fs.readFileSync(file, 'utf8'))
    for (const match of text.matchAll(IMPORT_RE)) {
      checkedImports += 1
      const name = match[1]
      if (name === ws.pkg.name) continue // 自引用豁免
      if (!declared.has(name)) {
        failures.push(
          `[A] ${path.relative(ROOT, file)} 引用了 ${name}，但 ${ws.pkg.name} 的 package.json 未声明该依赖`
        )
      }
    }
  }
}

// ---- 检查 B：根 build 序列覆盖 + 拓扑序 ----
const buildScript = root.scripts?.build ?? ''
const sequence = [...buildScript.matchAll(/npm run build -w (\S+)/g)].map((m) => m[1])
const seqIndex = new Map()
sequence.forEach((name, i) => {
  if (!seqIndex.has(name)) seqIndex.set(name, i)
})

for (const ws of workspaces) {
  const name = ws.pkg.name
  const hasBuild = Boolean(ws.pkg.scripts?.build)
  if (hasBuild && !seqIndex.has(name)) {
    failures.push(`[B] 根 build 脚本缺少 ${name}（该 workspace 含 build 脚本）`)
  }
  for (const field of DEP_FIELDS) {
    for (const dep of Object.keys(ws.pkg[field] ?? {})) {
      const depWs = byName.get(dep)
      if (!depWs) continue // 非 workspace 依赖不参与拓扑检查
      if (!depWs.pkg.scripts?.build) continue
      if (!seqIndex.has(dep) || !seqIndex.has(name)) continue // 缺漏已由覆盖检查报告
      if (seqIndex.get(dep) >= seqIndex.get(name)) {
        failures.push(`[B] 根 build 顺序违拓扑：${dep} 必须先于 ${name} 构建`)
      }
    }
  }
}

console.log(
  `[check-workspace-graph] workspace ${workspaces.length} 个，扫描源码 ${checkedFiles} 个文件、@vt/* import ${checkedImports} 处，build 序列 ${sequence.length} 项，违规 ${failures.length} 个`
)

for (const failure of failures) {
  console.error(`FAIL ${failure}`)
}

if (failures.length > 0) {
  console.error(`\n[check-workspace-graph] 依赖图门禁未通过：${failures.length} 项违规`)
  process.exit(1)
}

console.log('[check-workspace-graph] 依赖声明与 build 拓扑序全部通过')
