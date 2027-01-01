/**
 * 将原版 Hermes-Agent 源码逐字节同步到程序根 vendor/hermes-agent。
 * 仅在升级内核快照时由维护者手动执行：
 *   node tools/hermes/sync-hermes-source.mjs <hermes-agent源仓目录>
 * - 源仓库只读；目标目录清空后整体重建（不残留非原版文件）。
 * - 复制 pyproject.toml [tool.setuptools.packages.find].include 涉及的全部包目录、根级 *.py、skills/ 与元文件。
 * - 排除 __pycache__ / *.pyc / .git / tests / evals 等缓存与测试目录。
 * - 清单写在 vendor/hermes-agent.manifest.json（快照目录之外），不影响快照目录纯净性。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SRC = (process.argv[2] || '').trim()
if (!SRC) {
  console.error('用法：node tools/hermes/sync-hermes-source.mjs <hermes-agent 源仓目录>')
  process.exit(2)
}
const VENDOR_ROOT = path.join(root, 'vendor')
const DEST = path.join(VENDOR_ROOT, 'hermes-agent')
const MANIFEST_PATH = path.join(VENDOR_ROOT, 'hermes-agent.manifest.json')

const TOP_PACKAGES = [
  'agent', 'tools', 'hermes_cli', 'hermes_sdk', 'gateway', 'tui_gateway', 'cron',
  'acp_adapter', 'plugins', 'providers', 'hermes_platform', 'hermes_agent',
  'hermes_secret_port', 'pm', 'persistence', 'session_rules', 'utils', 'browser',
  'speech', 'approval', 'bots', 'terminal_backends'
]
const EXTRA_DIRS = ['skills', 'locales', 'assets', 'optional-skills', 'plugin-catalog']
const EXTRA_ROOT_FILES = ['pyproject.toml', 'uv.lock', 'LICENSE', 'LICENSE.md', 'README.md']

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function isExcluded(name, isDir) {
  if (name === '__pycache__' || name === '.git' || name === '.pytest_cache' || name === '.mypy_cache') return true
  if (isDir && (name === 'tests' || name === 'evals' || name === 'node_modules' || name === '.venv')) return true
  if (!isDir && (name.endsWith('.pyc') || name.endsWith('.pyo') || name === '.DS_Store')) return true
  return false
}

const files = []

function copyDir(relDir) {
  const srcDir = path.join(SRC, relDir)
  if (!fs.existsSync(srcDir)) throw new Error(`源目录不存在：${srcDir}`)
  const entries = fs.readdirSync(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    const rel = path.join(relDir, entry.name)
    const sPath = path.join(SRC, rel)
    const dPath = path.join(DEST, rel)
    const st = fs.lstatSync(sPath)
    if (st.isSymbolicLink()) {
      throw new Error(`遇到符号链接，拒绝静默解引用（请检查）：${sPath}`)
    }
    if (entry.isDirectory()) {
      if (isExcluded(entry.name, true)) continue
      fs.mkdirSync(dPath, { recursive: true })
      copyDir(rel)
    } else if (entry.isFile()) {
      if (isExcluded(entry.name, false)) continue
      fs.mkdirSync(path.dirname(dPath), { recursive: true })
      fs.copyFileSync(sPath, dPath)
      // 保持只读/普通权限不强制 0444，避免后续维护不便；内容保持原字节
      const buf = fs.readFileSync(sPath)
      const hash = sha256(buf)
      const destBuf = fs.readFileSync(dPath)
      if (sha256(destBuf) !== hash) throw new Error(`复制后哈希不一致：${rel}`)
      files.push({ path: rel.split(path.sep).join('/'), size: buf.length, sha256: hash })
    }
  }
}

function main() {
  if (!fs.existsSync(SRC)) throw new Error(`找不到源仓库：${SRC}`)
  fs.rmSync(DEST, { recursive: true, force: true })
  fs.mkdirSync(DEST, { recursive: true })

  for (const pkg of TOP_PACKAGES) copyDir(pkg)
  for (const dir of EXTRA_DIRS) copyDir(dir)

  for (const entry of fs.readdirSync(SRC, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.py')) copyDirFile(entry.name)
  }
  for (const f of EXTRA_ROOT_FILES) {
    if (fs.existsSync(path.join(SRC, f))) copyDirFile(f)
  }

  const unique = new Map(files.map((f) => [f.path, f]))
  files.length = 0
  files.push(...Array.from(unique.values()).sort((a, b) => a.path.localeCompare(b.path)))
  let commit = null
  try {
    commit = execFileSync('git', ['-C', SRC, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    commit = null
  }

  const manifest = {
    sourceDir: SRC,
    sourceCommit: commit,
    generatedAt: new Date().toISOString(),
    packages: TOP_PACKAGES,
    extraDirs: EXTRA_DIRS,
    fileCount: files.length,
    files
  }
  fs.mkdirSync(VENDOR_ROOT, { recursive: true })
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log(`Copied ${files.length} files to ${DEST}`)
  console.log(`Manifest: ${MANIFEST_PATH} (commit ${commit || 'unknown'})`)
}

function copyDirFile(name) {
  const sPath = path.join(SRC, name)
  const dPath = path.join(DEST, name)
  fs.copyFileSync(sPath, dPath)
  const buf = fs.readFileSync(sPath)
  files.push({ path: name, size: buf.length, sha256: sha256(buf) })
}

main()
