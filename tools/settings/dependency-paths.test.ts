
/**
 * 依赖定位与体检：只做路径判断与假命令，不启动真实进程。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { resolveDependencyPaths, resolveTool } from '../../apps/desktop/src/main/services/dependency-resolver'
import { probeDependencies, summarizeDependencyReport } from '../../apps/desktop/src/main/services/dependency-probe'

// 虚拟绝对根目录：两端都按绝对路径语义解析，不依赖盘符或真实磁盘。
const FAKE_ROOT = path.resolve(path.sep, 'vt-dependency-test')
const FFMPEG_EXE = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
const FFPROBE_EXE = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'

test('开发态：不写死目录名，能扫到同级任意名字的引擎根', () => {
  const appPath = path.join(FAKE_ROOT, 'work', '视频工具箱-TypeScript', 'apps', 'desktop')
  const engine = path.join(FAKE_ROOT, 'work', '引擎-随便叫什么')
  const entry = path.join(engine, 'src', 'agent_cli.py')
  const listing: Record<string, string[]> = {
    [path.join(FAKE_ROOT, 'work', '视频工具箱-TypeScript')]: ['apps', 'docs'],
    [path.join(FAKE_ROOT, 'work')]: ['视频工具箱-TypeScript', '引擎-随便叫什么']
  }
  const resolved = resolveDependencyPaths({
    appPath,
    env: {} as NodeJS.ProcessEnv,
    existsSync: (candidate) => candidate.toLowerCase() === entry.toLowerCase(),
    readdirSync: (directory) => listing[directory] ?? []
  })
  assert.equal(resolved.engineRoot, engine)
  assert.equal(resolved.engineSource, 'scan')
})

test('打包态：resources/python 优先于扫描', () => {
  const resources = path.join(FAKE_ROOT, 'app', 'resources')
  const appPath = path.join(resources, 'app.asar')
  const engine = path.join(resources, 'python')
  const resolved = resolveDependencyPaths({
    appPath,
    resourcesPath: resources,
    isPackaged: true,
    env: {} as NodeJS.ProcessEnv,
    existsSync: (candidate) => candidate === path.join(engine, 'src', 'agent_cli.py'),
    readdirSync: () => []
  })
  assert.equal(resolved.engineRoot, engine)
  assert.equal(resolved.engineSource, 'packaged')
})

test('显式配置优先于环境变量', () => {
  const explicitEngine = path.join(FAKE_ROOT, 'explicit')
  const envEngine = path.join(FAKE_ROOT, 'from-env')
  const resolved = resolveDependencyPaths({
    appPath: path.join(FAKE_ROOT, 'repo', 'apps', 'desktop'),
    env: { VT_PYTHON_ROOT: envEngine } as NodeJS.ProcessEnv,
    explicit: { engineRoot: explicitEngine },
    existsSync: (candidate) => candidate.endsWith('agent_cli.py'),
    readdirSync: () => []
  })
  assert.equal(resolved.engineRoot, path.resolve(explicitEngine))
  assert.equal(resolved.engineSource, 'explicit')
})

test('VT_TOOLS_ROOT 覆盖引擎自带的 tools', () => {
  const toolsRoot = path.join(FAKE_ROOT, 'shared-tools')
  const resolved = resolveDependencyPaths({
    appPath: path.join(FAKE_ROOT, 'repo', 'apps', 'desktop'),
    env: { VT_TOOLS_ROOT: toolsRoot, VT_PYTHON_ROOT: path.join(FAKE_ROOT, 'engine') } as NodeJS.ProcessEnv,
    existsSync: (candidate) => candidate === path.join(FAKE_ROOT, 'engine', 'src', 'agent_cli.py') || candidate === toolsRoot,
    readdirSync: () => []
  })
  assert.equal(resolved.toolsRoot, toolsRoot)
  assert.equal(resolved.toolsSource, 'env')
})

test('找不到引擎根时返回 null，不退回裸命令', () => {
  const resolved = resolveDependencyPaths({
    appPath: path.join(FAKE_ROOT, 'nowhere', 'apps', 'desktop'),
    env: {} as NodeJS.ProcessEnv,
    existsSync: () => false,
    readdirSync: () => []
  })
  assert.equal(resolved.engineRoot, null)
  assert.equal(resolved.pythonExe, null)
  assert.equal(resolveTool(resolved, 'ffmpeg', () => false), null)
})

test('工具解析：直接命中与 tools/<name>/ 嵌套布局都支持', () => {
  const direct = resolveTool({ toolsRoot: path.join(FAKE_ROOT, 't') }, 'ffmpeg', (candidate) => candidate.endsWith(FFMPEG_EXE))
  const nested = resolveTool({ toolsRoot: path.join(FAKE_ROOT, 't') }, 'ffmpeg', (candidate) =>
    candidate.endsWith(path.join('ffmpeg', FFMPEG_EXE))
  )
  assert.ok(direct?.endsWith(FFMPEG_EXE))
  assert.ok(nested?.endsWith(path.join('ffmpeg', FFMPEG_EXE)))
  assert.equal(resolveTool({ toolsRoot: null }, 'ffmpeg', () => true), null)
})

test('体检：全绿时 ok=true，摘要包含各项状态', async () => {
  const report = await probeDependencies({
    checkDataDir: () => true,
    paths: {
      engineRoot: path.join(FAKE_ROOT, 'engine'),
      engineSource: 'explicit',
      pythonExe: path.join(FAKE_ROOT, 'engine', 'tools', 'python', 'python.exe'),
      toolsRoot: path.join(FAKE_ROOT, 'engine', 'tools'),
      toolsSource: 'engine',
      dataRoot: path.join(FAKE_ROOT, 'data'),
      resourcesRoot: null
    },
    run: async () => ({ code: 0, stdout: '3.12.10', stderr: '' }),
    existsSync: (candidate) => !candidate.endsWith('libmpv-2.dll')
  })
  assert.equal(report.ok, true)
  assert.deepEqual(report.missing, [])
  assert.match(summarizeDependencyReport(report), /python=3\.12\.10/)
})

test('体检：缺 ffmpeg 时只标红该项，其余不受影响', async () => {
  const report = await probeDependencies({
    checkDataDir: () => true,
    paths: {
      engineRoot: path.join(FAKE_ROOT, 'engine'),
      engineSource: 'explicit',
      pythonExe: path.join(FAKE_ROOT, 'engine', 'tools', 'python', 'python.exe'),
      toolsRoot: path.join(FAKE_ROOT, 'engine', 'tools'),
      toolsSource: 'engine',
      dataRoot: path.join(FAKE_ROOT, 'data'),
      resourcesRoot: null
    },
    run: async (file, args) => {
      if (args[0] === '-version' || args[0] === '--version') return { code: 0, stdout: 'ok', stderr: '' }
      return { code: 0, stdout: 'Python 3.12.10', stderr: '' }
    },
    existsSync: (candidate) => !candidate.endsWith(FFMPEG_EXE) && !candidate.endsWith(FFPROBE_EXE)
  })
  assert.equal(report.ok, false)
  assert.deepEqual(report.missing, ['ffmpeg', 'ffprobe'])
  assert.ok(report.items.some((item) => item.id === 'python' && item.found))
})

test('体检：解释器启动失败时轮子检查也跟着红', async () => {
  const report = await probeDependencies({
    checkDataDir: () => true,
    paths: {
      engineRoot: path.join(FAKE_ROOT, 'engine'),
      engineSource: 'explicit',
      pythonExe: path.join(FAKE_ROOT, 'engine', 'tools', 'python', 'python.exe'),
      toolsRoot: null,
      toolsSource: 'none',
      dataRoot: path.join(FAKE_ROOT, 'data'),
      resourcesRoot: null
    },
    run: async () => ({ code: 1, stdout: '', stderr: 'boom' }),
    existsSync: () => false
  })
  assert.equal(report.ok, false)
  assert.ok(report.missing.includes('python'))
  assert.ok(report.missing.includes('python-modules'))
  assert.ok(report.missing.includes('ffmpeg'))
})

