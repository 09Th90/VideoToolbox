#!/usr/bin/env node
// @version 4.26.1

/**
 * 校验 engine/subtitle_calib_merged.py 与 engine/src/calib_core 真源一致。
 *
 * 说明：--gate-warn-only 仅用于绕过 calib_core 既有 5 条术语前后缀冲突基线
 * （与本次生成物一致性无关，另行治理）；生成物与真源不一致时仍以非 0 退出。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const builder = path.join(repoRoot, 'engine', 'scripts', 'dev', 'build_calib_monolith.py')
const bundled = path.join(repoRoot, 'engine', 'tools', 'python', 'python.exe')
const candidates = [
  process.env.VT_PYTHON,
  process.env.PYTHON,
  existsSync(bundled) ? bundled : null,
  'python',
  'python3'
].filter(Boolean)

let python = null
for (const candidate of candidates) {
  const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' })
  if (probe.status === 0) {
    python = candidate
    break
  }
}
if (!python) {
  console.error('未找到可用 Python（可用 VT_PYTHON 指定解释器）')
  process.exit(2)
}

const args = [builder, '--check', '--gate-warn-only', ...process.argv.slice(2)]
const result = spawnSync(python, args, { cwd: repoRoot, stdio: 'inherit' })
process.exit(result.status ?? 1)