/**
 * 内置 Hermes 内核源码（vendor/hermes-agent）完整性 + 无外部依赖静态门禁。
 * 纯 Node，跨平台，不依赖本机 G 盘或环境变量。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const VENDOR = path.join(ROOT, 'vendor', 'hermes-agent')
const MANIFEST = path.join(ROOT, 'vendor', 'hermes-agent.manifest.json')
const RUNTIME_DIR = path.join(ROOT, '.runtime')
const RUNTIME_VENV = path.join(RUNTIME_DIR, 'hermes-venv')

function git(args: string[]): { ok: boolean; out: string } {
  const res = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' })
  return { ok: res.status === 0, out: `${res.stdout || ''}${res.stderr || ''}`.trim() }
}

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

test('.runtime 运行时以展开目录随程序本体入库：关键文件齐备、被 git 跟踪，且不再以压缩包形式存在', () => {
  const pythonRoot = path.join(RUNTIME_DIR, 'python')
  assert.ok(fs.existsSync(pythonRoot), '缺少 .runtime/python（独立 Python 基线应直接展开入库）')
  const baseDirs = fs
    .readdirSync(pythonRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(pythonRoot, d.name, 'python.exe')))
  assert.ok(baseDirs.length >= 1, '缺少 .runtime/python/<版本>/python.exe 基线 Python')
  const basePyRel = ['.runtime', 'python', baseDirs[0].name, 'python.exe'].join('/')
  for (const rel of [basePyRel, '.runtime/hermes-venv/Scripts/python.exe', '.runtime/hermes-venv/pyvenv.cfg']) {
    assert.ok(fs.existsSync(path.join(ROOT, ...rel.split('/'))), `缺少内置运行时文件：${rel}`)
  }
  assert.ok(fs.existsSync(path.join(RUNTIME_VENV, 'Lib', 'site-packages')), '缺少 .runtime/hermes-venv/Lib/site-packages')
  assert.ok(!fs.existsSync(path.join(ROOT, 'vendor', 'hermes-runtime')), '不得再以压缩包/归档形式存放运行时（vendor/hermes-runtime 应不存在）')
  assert.ok(!fs.existsSync(path.join(ROOT, 'tools', 'hermes', 'pack-runtime-archive.ps1')), '不得保留把运行时打包成 zip 的脚本')
  assert.ok(!fs.existsSync(path.join(ROOT, 'vendor', 'hermes-runtime-win-x64.zip')), '程序本体不得包含运行时压缩包')
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')
  assert.ok(!/^\s*\/?\.runtime\/?\s*$/m.test(gitignore), '.runtime 不得被 .gitignore 忽略（必须是程序本体的一部分）')
  for (const rel of [basePyRel, '.runtime/hermes-venv/Scripts/python.exe', '.runtime/hermes-venv/pyvenv.cfg']) {
    const res = git(['ls-files', '--error-unmatch', '--', rel])
    if (!res.ok && /not a git repository/i.test(res.out)) continue
    assert.equal(res.ok, true, `程序本体缺少已跟踪的运行时文件：${rel}${res.out ? `（${res.out}）` : ''}`)
  }
})

test('.runtime 运行时纯净：无 __pycache__/.pyc/.pyo 与 venv 自忽略文件，pyvenv.cfg home 位于程序根 .runtime/python', () => {
  const files = walkFiles(RUNTIME_DIR)
  assert.ok(files.length >= 7000, `内置运行时文件数异常偏少：${files.length}`)
  const bad = files.filter((f) => {
    const rel = path.relative(RUNTIME_DIR, f).split(path.sep).join('/')
    return rel.includes('__pycache__') || rel.endsWith('.pyc') || rel.endsWith('.pyo')
  })
  assert.deepEqual(bad.slice(0, 5), [], '运行时目录不应包含字节码缓存')
  assert.ok(!fs.existsSync(path.join(RUNTIME_VENV, '.gitignore')), '.runtime/hermes-venv 不应包含 * 自忽略 .gitignore（否则运行时无法入库）')
  assert.ok(!fs.existsSync(path.join(RUNTIME_VENV, '.lock')), '.runtime/hermes-venv 不应包含 uv .lock 运行态文件')
  assert.ok(!fs.existsSync(path.join(RUNTIME_VENV, 'CACHEDIR.TAG')), '.runtime/hermes-venv 不应包含缓存标记文件')

  const cfg = fs.readFileSync(path.join(RUNTIME_VENV, 'pyvenv.cfg'), 'utf8')
  const m = /^home\s*=\s*(.+)$/m.exec(cfg)
  assert.ok(m, 'pyvenv.cfg 缺少 home')
  const home = m![1].trim()
  const homeAbs = path.isAbsolute(home) ? path.resolve(home) : path.resolve(ROOT, home)
  const norm = (s: string) => (process.platform === 'win32' ? path.resolve(s).toLowerCase() : path.resolve(s))
  assert.ok(norm(homeAbs).startsWith(norm(path.join(RUNTIME_DIR, 'python'))), `pyvenv.cfg home 不在程序根 .runtime/python：${home}`)
  assert.match(cfg, /include-system-site-packages\s*=\s*false/)
})

test('静态门禁：安装器直接使用程序本体的展开 .runtime，不含压缩包/清单/Release 下载残留', () => {
  const files = [
    'installer/online/OnlineInstallEngine.cs',
    'installer/online/OnlineProgram.cs',
    'installer/online/OnlineWizard.cs',
    'installer/src/UninstallEngine.cs',
    'installer/online/install.sh',
    'installer/build-online.ps1',
    'installer/README.md'
  ]
  const banned: Array<{ label: string; re: RegExp }> = [
    { label: 'releases/download', re: /releases\/download/ },
    { label: 'RUNTIME_URL', re: /RUNTIME_URL/ },
    { label: 'RUNTIME_SHA256', re: /RUNTIME_SHA256/ },
    { label: 'VT_RUNTIME_URL', re: /VT_RUNTIME_URL/ },
    { label: 'VT_RUNTIME_SHA256', re: /VT_RUNTIME_SHA256/ },
    { label: 'hermes-runtime-win-x64.zip', re: /hermes-runtime-win-x64\.zip/ },
    { label: 'hermes-runtime.manifest.json', re: /hermes-runtime\.manifest\.json/ },
    { label: 'vendor/hermes-runtime', re: /vendor[\\/]hermes-runtime/ },
    { label: 'pack-runtime-archive', re: /pack-runtime-archive/ },
    { label: 'ExtractRuntimeZip', re: /ExtractRuntimeZip/ }
  ]
  const hits: string[] = []
  for (const rel of files) {
    const text = fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8')
    for (const b of banned) {
      if (b.re.test(text)) hits.push(`${rel} 命中 ${b.label}`)
    }
  }
  assert.deepEqual(hits, [], `安装器/文档仍存在压缩包或外链下载运行时痕迹：\n${hits.join('\n')}`)

  const engine = fs.readFileSync(path.join(ROOT, 'installer', 'online', 'OnlineInstallEngine.cs'), 'utf8')
  assert.match(engine, /RuntimeDirName\s*=\s*"\.runtime"/, '安装器必须直接使用程序本体展开的 .runtime 目录')
  assert.match(engine, /pyvenv\.cfg/, '安装器必须重定位 .runtime\\hermes-venv\\pyvenv.cfg 的 home')
  assert.match(engine, /程序本体缺少内置校准内核运行时/, '缺少 .runtime 时应有明确中文错误')
  assert.ok(!/InstallRuntime\s*\(/.test(engine), '安装器不应再有独立的“部署/释放运行时归档”步骤')
  const sh = fs.readFileSync(path.join(ROOT, 'installer', 'online', 'install.sh'), 'utf8')
  assert.match(sh, /RUNTIME_ROOT="\$INSTALL_DIR\/\.runtime"/, 'POSIX 脚本必须直接读取程序本体展开的 .runtime 目录')
  const build = fs.readFileSync(path.join(ROOT, 'installer', 'build-online.ps1'), 'utf8')
  assert.match(build, /\$runtimeDir = Join-Path \$root "\.runtime"/, '构建脚本必须校验仓库内展开的 .runtime')
  assert.ok(!/\.zip/.test(build.split('Step "校验程序本体内置 Hermes 运行时')[1]?.split('Step "生成校验与报告"')[0] ?? ''), '构建脚本的运行时校验段不得再涉及 zip')
})
