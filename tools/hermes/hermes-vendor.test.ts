/**
 * 内置 Hermes 内核源码（vendor/hermes-agent）完整性 + 无外部依赖静态门禁。
 * 纯 Node，跨平台，不依赖本机 G 盘或环境变量。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VENDOR = path.join(ROOT, 'vendor', 'hermes-agent')
const MANIFEST = path.join(ROOT, 'vendor', 'hermes-agent.manifest.json')

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(abs, out)
    else out.push(abs)
  }
  return out
}

test('vendor/hermes-agent 关键内核文件与 manifest 存在，manifest 记录上游 commit 且抽查哈希逐字节一致', () => {
  for (const rel of ['run_agent.py', 'agent/conversation_loop.py', 'agent/prompt_caching.py']) {
    assert.ok(fs.existsSync(path.join(VENDOR, ...rel.split('/'))), `缺少内置内核文件：vendor/hermes-agent/${rel}`)
  }
  assert.ok(fs.existsSync(MANIFEST), '缺少 vendor/hermes-agent.manifest.json')
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as {
    sourceCommit?: string
    fileCount?: number
    files?: Array<{ path: string; sha256: string }>
  }
  assert.equal(manifest.sourceCommit, '03425d7634dfdbb7975386bcf4d44bbd205a4d08')
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0)
  assert.equal(manifest.fileCount, manifest.files!.length)

  const byPath = new Map(manifest.files!.map((f) => [f.path, f]))
  const samples = ['run_agent.py', 'agent/conversation_loop.py', 'agent/prompt_caching.py']
  for (const rel of samples) {
    const meta = byPath.get(rel)
    assert.ok(meta, `manifest 缺少 ${rel}`)
    const actual = sha256(fs.readFileSync(path.join(VENDOR, ...rel.split('/'))))
    assert.equal(actual, meta!.sha256, `${rel} 与 manifest 哈希不一致`)
  }
})

test('vendor/hermes-agent 是纯净快照：无 .git、无 __pycache__、无 .pyc', () => {
  const files = walkFiles(VENDOR)
  assert.equal(files.length, 8371, '内置内核文件数应与快照一致（8371）')
  const bad = files.filter((f) => {
    const rel = path.relative(VENDOR, f).split(path.sep).join('/')
    return rel === '.git' || rel.startsWith('.git/') || rel.includes('__pycache__') || rel.endsWith('.pyc') || rel.endsWith('.pyo')
  })
  assert.deepEqual(bad, [], `快照目录出现缓存或 VCS 目录：${bad.slice(0, 5).join(', ')}`)
})

test('静态门禁：apps/desktop/src、bridge/、hermes-preset/ 不依赖 G 盘或外部内核环境变量', () => {
  const banned: Array<{ label: string; re: RegExp }> = [
    { label: 'G:\\)', re: /G:\\/ },
    { label: 'G:/', re: /G:\// },
    { label: 'VT_HERMES_VENDOR_DIR', re: /VT_HERMES_VENDOR_DIR/ },
    { label: 'VT_KERNEL_PYTHON_EXE', re: /VT_KERNEL_PYTHON_EXE/ },
    { label: 'VT_HERMES_PYTHON_EXE', re: /VT_HERMES_PYTHON_EXE/ }
  ]
  const scanRoots = [
    path.join(ROOT, 'apps', 'desktop', 'src'),
    path.join(ROOT, 'bridge'),
    path.join(ROOT, 'hermes-preset')
  ]
  const textExt = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.py', '.md', '.json', '.yaml', '.yml', '.txt', '.css', '.html'])
  const hits: string[] = []
  for (const root of scanRoots) {
    for (const file of walkFiles(root)) {
      if (!textExt.has(path.extname(file).toLowerCase())) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const b of banned) {
        if (b.re.test(text)) hits.push(`${path.relative(ROOT, file)} 命中 ${b.label}`)
      }
    }
  }
  assert.deepEqual(hits, [], `发现外部目录/环境变量依赖：\n${hits.join('\n')}`)
})
