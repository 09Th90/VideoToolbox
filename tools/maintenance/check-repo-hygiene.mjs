#!/usr/bin/env node

/**
 * 仓库卫生门禁：阻止运行期/敏感文件与旧前端归档包重新进入 Git 索引。
 *
 * 规则；
 *   1. data/ 只允许白名单文件（当前仅同步通道默认配置），运行期文件
 *      （凭据、Cookie、config.json、pipeline_state.json 等）一律不得被跟踪；
 *   2. 仓库根目录不得跟踪“视频工具箱-前端UI-*.zip”这类旧 UI 构建归档；
 *   3. .gitignore 必须保留 /data/ 与精确的根目录 UI zip 忽略规则，避免后续误删；
 *   4. 不使用全仓 *.zip 忽略规则，以免误伤字体数据包等受跟踪 zip 资源。
 *
 * 用法：
 *   npm run repo:hygiene
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const DATA_ALLOWLIST = new Set(['data/calib_sync/config.json'])
const ROOT_UI_ZIP = /^视频工具箱-前端UI-.*\.zip$/
const REQUIRED_IGNORE_LINES = ['/data/', '/视频工具箱-前端UI-*.zip']

function listTrackedPaths() {
  const raw = execFileSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  return raw.split('\0').filter(Boolean)
}

const violations = []
const tracked = listTrackedPaths()
for (const rawPath of tracked) {
  const filePath = rawPath.replaceAll('\\', '/')
  if (filePath.startsWith('data/') && !DATA_ALLOWLIST.has(filePath)) {
    violations.push(`运行期/敏感 data 文件被跟踪：${filePath}`)
  }
  if (!filePath.includes('/') && ROOT_UI_ZIP.test(filePath)) {
    violations.push(`根目录旧 UI 归档被跟踪：${filePath}`)
  }
}

const ignorePath = path.join(repoRoot, '.gitignore')
if (!existsSync(ignorePath)) {
  violations.push('缺少 .gitignore')
} else {
  const ignoreLines = new Set(
    readFileSync(ignorePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  )
  for (const rule of REQUIRED_IGNORE_LINES) {
    if (!ignoreLines.has(rule)) violations.push(`.gitignore 缺少必要规则：${rule}`)
  }
  if (ignoreLines.has('*.zip')) {
    violations.push('.gitignore 不得使用全仓 *.zip 规则（会误伤字体数据包等受跟踪资源）')
  }
}

if (violations.length > 0) {
  console.error('[repo-hygiene] FAIL：发现以下仓库卫生问题')
  for (const item of violations) console.error(`- ${item}`)
  process.exit(1)
}

console.log(
  `[repo-hygiene] OK：data/ 仅白名单 ${DATA_ALLOWLIST.size} 个受跟踪文件，` +
    '根目录无旧 UI 归档，.gitignore 忽略规则完整'
)