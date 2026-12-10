// @version 4.22.5

/**
 * Python 根目录发现与启动接线。
 * 只做路径解析，不启动 Python，不读写用户配置。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { discoverPythonRoot, configurePythonRuntimeFromApp } from '../../apps/desktop/src/main/services/python-runtime'
import { resetPythonCliConfig, resolvePythonCliConfig } from '../../apps/desktop/src/main/services/python-cli'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makePythonProject(root: string): string {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'agent_cli.py'), '# fake\n', 'utf8')
  return root
}

test('显式 VT_PYTHON_ROOT 优先，且不要求目录里已有入口（由调用期如实报错）', () => {
  const appPath = tempDir('vt-py-app-')
  const explicit = path.join(appPath, 'explicit-root')
  try {
    const root = discoverPythonRoot({
      appPath,
      env: { VT_PYTHON_ROOT: explicit } as NodeJS.ProcessEnv
    })
    assert.equal(root, explicit)
  } finally {
    fs.rmSync(appPath, { recursive: true, force: true })
  }
})

test('未设置环境变量时，优先使用应用目录下的 python/', () => {
  const appPath = tempDir('vt-py-app-')
  try {
    makePythonProject(path.join(appPath, 'python'))
    const root = discoverPythonRoot({ appPath, env: {} as NodeJS.ProcessEnv })
    assert.equal(root, path.join(appPath, 'python'))
  } finally {
    fs.rmSync(appPath, { recursive: true, force: true })
  }
})

test('开发布局：应用同级的 视频工具箱/ 可被发现', () => {
  const parent = tempDir('vt-py-parent-')
  const appPath = path.join(parent, '视频工具箱-TypeScript')
  try {
    fs.mkdirSync(appPath, { recursive: true })
    const pythonRoot = makePythonProject(path.join(parent, '视频工具箱'))
    const root = discoverPythonRoot({ appPath, env: {} as NodeJS.ProcessEnv })
    assert.equal(root, pythonRoot)
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('开发布局（v2 monorepo）：apps/desktop 往上三级的 视频工具箱/ 可被发现', () => {
  const workspace = tempDir('vt-py-mono-')
  const appPath = path.join(workspace, '视频工具箱-TypeScript', 'apps', 'desktop')
  try {
    fs.mkdirSync(appPath, { recursive: true })
    const pythonRoot = makePythonProject(path.join(workspace, '视频工具箱'))
    const root = discoverPythonRoot({ appPath, env: {} as NodeJS.ProcessEnv })
    assert.equal(root, pythonRoot)
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})

test('打包布局：resources/python 与 app.asar.unpacked/python 可被发现', () => {
  const parent = tempDir('vt-py-pack-')
  const resources = path.join(parent, 'resources')
  const appPath = path.join(resources, 'app.asar')
  try {
    fs.mkdirSync(appPath, { recursive: true })
    const pythonRoot = makePythonProject(path.join(resources, 'python'))
    const root = discoverPythonRoot({ appPath, env: {} as NodeJS.ProcessEnv })
    assert.equal(root, pythonRoot)
  } finally {
    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('找不到入口时返回 null，而不是猜一个路径', () => {
  const appPath = tempDir('vt-py-app-')
  try {
    const root = discoverPythonRoot({ appPath, env: {} as NodeJS.ProcessEnv })
    assert.equal(root, null)
  } finally {
    fs.rmSync(appPath, { recursive: true, force: true })
  }
})

test('启动接线：发现根目录后写入统一调用器，reset 后清空', () => {
  const appPath = tempDir('vt-py-app-')
  try {
    const pythonRoot = makePythonProject(path.join(appPath, 'python'))
    resetPythonCliConfig()
    const configured = configurePythonRuntimeFromApp(appPath, {} as NodeJS.ProcessEnv)
    assert.equal(configured, pythonRoot)
    const resolved = resolvePythonCliConfig()
    assert.equal(resolved.root, pythonRoot)
    assert.equal(resolved.entry, path.join(pythonRoot, 'src', 'agent_cli.py'))
  } finally {
    resetPythonCliConfig()
    fs.rmSync(appPath, { recursive: true, force: true })
  }
})
