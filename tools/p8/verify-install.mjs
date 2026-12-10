#!/usr/bin/env node
// @version 4.22.5

/**
 * P8 安装目录验收：不看构建目录，只看真实安装后的文件、哈希、随包 Python。
 * 用法：node tools/p8/verify-install.mjs [installDir]
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const dir = path.resolve(process.argv[2] || process.env.VT_P8_INSTALL_DIR || 'D:\\VT-Clean')
const resources = path.join(dir, 'resources')
const appAsar = path.join(resources, 'app.asar')
const legacyApp = path.join(resources, 'app')
const app = fs.existsSync(appAsar) ? `${appAsar}.unpacked` : legacyApp
const errors = []
const checks = []

function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail })
  if (!condition) errors.push(`${name}${detail ? `：${detail}` : ''}`)
}

check('安装目录存在', fs.existsSync(dir), dir)
check('主程序存在', fs.existsSync(path.join(dir, '视频工具箱.exe')))
check('卸载程序存在', fs.existsSync(path.join(dir, '卸载程序.exe')))
check('安装回执存在', fs.existsSync(path.join(dir, 'installer-receipt.txt')))
check('应用归档存在（app.asar 或 app 目录）', fs.existsSync(appAsar) || fs.existsSync(legacyApp))
check('运行时解包目录存在', fs.existsSync(app), app)
check('Python MCP Server 存在', fs.existsSync(path.join(app, 'python', 'calib_mcp_server.py')))
const engineRoot = [path.join(resources, 'python-engine'), path.join(app, 'python-engine')].find((dir) =>
  fs.existsSync(path.join(dir, 'src', 'agent_cli.py'))
)
check('随包 Python 引擎存在（src/agent_cli.py）', Boolean(engineRoot), engineRoot ?? '缺失')
const enginePython = engineRoot
  ? path.join(engineRoot, 'tools', 'python', 'python.exe')
  : path.join(app, 'python-runtime', 'python.exe')
check('随包 Python 解释器存在', fs.existsSync(enginePython), enginePython)
check('随包 ffmpeg 存在', Boolean(engineRoot && fs.existsSync(path.join(engineRoot, 'tools', 'ffmpeg.exe'))))
check('随包 ffprobe 存在', Boolean(engineRoot && fs.existsSync(path.join(engineRoot, 'tools', 'ffprobe.exe'))))
check('数据模板存在', fs.existsSync(path.join(resources, 'data-templates', 'config.json')))
check('引擎快照存在', Boolean(engineRoot && fs.existsSync(path.join(engineRoot, 'SNAPSHOT.json'))))
check('运行时清单存在', fs.existsSync(path.join(app, 'runtime-manifest.json')))

let manifest
try {
  manifest = JSON.parse(fs.readFileSync(path.join(app, 'runtime-manifest.json'), 'utf8'))
} catch (error) {
  errors.push(`运行时清单不可读：${error.message}`)
}
for (const [relative, expected] of Object.entries(manifest?.files ?? {})) {
  const file = path.join(app, relative)
  if (!fs.existsSync(file)) {
    check(`清单文件 ${relative}`, false, '缺失')
    continue
  }
  const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  check(`清单哈希 ${relative}`, actual === String(expected).toLowerCase(), actual)
}
if (manifest?.asar?.sha256) {
  const asarFile = path.resolve(app, manifest.asar.path ?? '../app.asar')
  const actual = fs.existsSync(asarFile)
    ? createHash('sha256').update(fs.readFileSync(asarFile)).digest('hex')
    : ''
  check('ASAR 包哈希', actual === String(manifest.asar.sha256).toLowerCase(), actual || '缺失')
}

let pythonVersion = ''
try {
  pythonVersion = execFileSync(enginePython, ['--version'], {
    encoding: 'utf8',
    env: { PATH: 'C:\\Windows\\System32;C:\\Windows', SystemRoot: 'C:\\Windows' }
  }).trim()
  check('随包 Python 可执行（PATH 无 Node/Python）', /^Python 3\.12\./.test(pythonVersion), pythonVersion)
} catch (error) {
  check('随包 Python 可执行（PATH 无 Node/Python）', false, error.message)
}

const output = {
  generatedAt: new Date().toISOString(),
  installDir: dir,
  pythonVersion,
  checks,
  errors,
  ok: errors.length === 0
}
const outFile = path.resolve('docs', 'gates', 'p8-install-check.json')
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, 'utf8')
console.log(`[p8] install=${dir} checks=${checks.length} pass=${checks.filter((item) => item.ok).length} errors=${errors.length}`)
for (const error of errors) console.error(` - ${error}`)
process.exit(errors.length === 0 ? 0 : 1)
