// @version 4.22.5

/**
 * 脚本级语法前置门禁（Round8 A-2 补）。
 *
 * 背景：electron-library-smoke.js 曾因同作用域重复 `const failed` 触发
 * SyntaxError，直到 Electron 主进程启动才暴露，日志 0 字节且误判可放行。
 * 本脚本在跑任何 Electron / 测试之前，先用 `node --check` 静态解析
 * tools/ 下全部 *.js / *.mjs，语法错误一律在这一步响亮失败。
 *
 * 用法：node tools/gates/check-syntax.mjs
 * 退出码：0 全部通过；1 存在语法错误（失败清单打印到 stdout）。
 */
'use strict'

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TOOLS_ROOT = path.resolve(HERE, '..')
const EXTENSIONS = new Set(['.js', '.mjs'])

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
      if (entry.name === 'node_modules') continue
      walk(full, out)
    } else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full)
    }
  }
}

const files = []
walk(TOOLS_ROOT, files)
files.sort()

const failures = []
let checked = 0

for (const file of files) {
  checked += 1
  const result = spawnSync(process.execPath, ['--check', file], {
    encoding: 'utf8',
    windowsHide: true
  })
  if (result.status !== 0) {
    failures.push({
      file: path.relative(TOOLS_ROOT, file),
      stderr: (result.stderr || result.stdout || '').trim()
    })
  }
}

console.log(`[check-syntax] 检查 ${checked} 个脚本（.js / .mjs），失败 ${failures.length} 个`)

for (const failure of failures) {
  console.error(`\nFAIL ${failure.file}`)
  console.error(failure.stderr)
}

if (failures.length > 0) {
  console.error(`\n[check-syntax] 语法门禁未通过：${failures.length} 个文件存在 SyntaxError`)
  process.exit(1)
}

console.log('[check-syntax] 全部脚本语法解析通过')
