
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveCalibRuntime, verifyCalibRuntime } from '../../apps/desktop/src/main/services/calib-runtime'
import { createCalibProposer, sanitizeLoneSurrogates } from '../../apps/desktop/src/main/services/calib-llm'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

test('代理字符清洗：合法代理对保留，落单的换成替换字符', () => {
  assert.equal(sanitizeLoneSurrogates('正常中文 abc'), '正常中文 abc')
  assert.equal(sanitizeLoneSurrogates('emoji😀ok'), 'emoji😀ok')
  assert.equal(sanitizeLoneSurrogates('前\udca8后'), '前\uFFFD后')
  assert.equal(sanitizeLoneSurrogates('\ud83d'), '\uFFFD')
  assert.equal(sanitizeLoneSurrogates('a\ud83d\ude00b'), 'a😀b')
})

test('LLM 桥接：提示词含落单代理字符也不崩（不再报 surrogates not allowed）', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-llm-bridge-'))
  try {
    fs.writeFileSync(
      path.join(temp, 'ai_config.json'),
      JSON.stringify({ enabled: true, base_url: 'http://127.0.0.1:9/v1', model: 'probe-model' }),
      'utf8'
    )
    fs.writeFileSync(path.join(temp, 'credentials.json'), JSON.stringify({ api_key: 'sk-probe-0000000000' }), 'utf8')
    const proposer = createCalibProposer({
      pythonExe: 'py',
      pythonArgsPrefix: ['-3.12'],
      serverPath: path.join(ROOT, 'python', 'calib_mcp_server.py'),
      dataDir: temp,
      env: { ...process.env, VT_CALIB_LLM_STYLE: 'term' }
    })
    let message = ''
    try {
      await proposer.propose({
        mode: 'bi',
        round: 0,
        feedback: [],
        previousChanges: [],
        chunk: {
          sessionId: 's-probe',
          chunkId: 'chunk-001',
          mode: 'bi',
          validationToken: 'token',
          glossary: [],
          cues: [
            {
              cueIndex: 1,
              timing: '00:00:01,000 --> 00:00:03,000',
              lines: ['Fungal Riley Everlasting is the name of', '真菌莱利永恒是\udca8（截断的代理对）']
            }
          ]
        }
      })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    if (/无法启动|ENOENT|not found/i.test(message)) {
      t.skip(`本机没有 py -3.12：${message.slice(0, 80)}`)
      return
    }
    assert.ok(message, '桥接应当返回结构化错误而不是空')
    assert.doesNotMatch(message, /codec|surrogate/i)
    assert.match(message, /LLM 连接失败|LLM 桥接失败|LLM 请求超时/)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('运行时解析：开发优先随仓 python，打包用随包 python 且不带 -3.12', () => {
  // 用临时仓库夹具模拟随仓运行时，避免依赖被 .gitignore 排除的本地 engine/tools。
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-runtime-dev-'))
  try {
    fs.mkdirSync(path.join(fakeRepo, 'python'), { recursive: true })
    fs.writeFileSync(path.join(fakeRepo, 'python', 'calib_mcp_server.py'), '# dummy')
    fs.mkdirSync(path.join(fakeRepo, 'engine', 'tools', 'python'), { recursive: true })
    const fakePython = path.join(fakeRepo, 'engine', 'tools', 'python', 'python.exe')
    fs.writeFileSync(fakePython, 'dummy')
    const fakeApp = path.join(fakeRepo, 'apps', 'desktop')
    fs.mkdirSync(fakeApp, { recursive: true })

    const dev = resolveCalibRuntime({ isPackaged: false, appPath: fakeApp, cwd: fakeRepo, env: {} })
    assert.equal(dev.serverPath, path.join(fakeRepo, 'python', 'calib_mcp_server.py'))
    assert.equal(dev.engineRoot, path.join(fakeRepo, 'engine'))
    assert.equal(dev.pythonExe, fakePython)
    assert.deepEqual(dev.pythonArgsPrefix, [])
  } finally {
    fs.rmSync(fakeRepo, { recursive: true, force: true })
  }

  // electron-vite 启动时 cwd 是 apps/desktop：serverPath 必须向上找到仓库根，否则 MCP 进程 code=2。
  const fromApp = resolveCalibRuntime({ isPackaged: false, appPath: path.join(ROOT, 'apps/desktop'), cwd: path.join(ROOT, 'apps/desktop'), env: {} })
  assert.equal(fromApp.baseDir, ROOT)
  assert.equal(fromApp.serverPath, path.join(ROOT, 'python', 'calib_mcp_server.py'))
  assert.equal(fs.existsSync(fromApp.serverPath), true)

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-runtime-'))
  try {
    const appAsar = path.join(temp, 'app.asar')
    const unpacked = `${appAsar}.unpacked`
    fs.mkdirSync(path.join(unpacked, 'python-runtime'), { recursive: true })
    fs.writeFileSync(path.join(unpacked, 'python-runtime', 'python.exe'), 'dummy')
    fs.writeFileSync(path.join(unpacked, 'runtime-manifest.json'), JSON.stringify({ files: {} }))
    const packaged = resolveCalibRuntime({ isPackaged: true, appPath: appAsar, resourcesPath: temp, cwd: ROOT, env: {} })
    assert.equal(packaged.baseDir, unpacked)
    assert.equal(packaged.pythonExe, path.join(unpacked, 'python-runtime', 'python.exe'))
    assert.deepEqual(packaged.pythonArgsPrefix, [])
    assert.equal(packaged.serverPath, path.join(unpacked, 'python', 'calib_mcp_server.py'))
    assert.equal(packaged.manifestPath, path.join(unpacked, 'runtime-manifest.json'))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('ASAR 清单：app.asar 哈希不匹配拒绝，匹配放行', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-runtime-asar-'))
  try {
    const resources = path.join(temp, 'resources')
    const appAsar = path.join(resources, 'app.asar')
    const unpacked = `${appAsar}.unpacked`
    fs.mkdirSync(path.join(unpacked, 'python-runtime'), { recursive: true })
    fs.writeFileSync(path.join(unpacked, 'python-runtime', 'python.exe'), 'dummy')
    fs.writeFileSync(appAsar, 'asar-bytes')
    const hash = createHash('sha256').update('asar-bytes').digest('hex')
    const options = { isPackaged: true, appPath: appAsar, resourcesPath: resources, env: {} }
    fs.writeFileSync(path.join(unpacked, 'runtime-manifest.json'), JSON.stringify({ asar: { path: '../app.asar', sha256: hash }, files: {} }))
    assert.equal(verifyCalibRuntime(options).ok, true)
    fs.writeFileSync(appAsar, 'tampered')
    const bad = verifyCalibRuntime(options)
    assert.equal(bad.ok, false)
    assert.match(bad.errors.join(' '), /ASAR 包哈希不匹配/)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('运行时完整性：清单缺失/文件缺失/哈希不符都拒绝，完整清单放行', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-runtime-verify-'))
  try {
    const appPath = path.join(temp, 'app')
    fs.mkdirSync(path.join(appPath, 'python'), { recursive: true })
    fs.writeFileSync(path.join(appPath, 'python', 'calib_mcp_server.py'), 'server')
    const hash = createHash('sha256').update('server').digest('hex')
    const options = { isPackaged: true, appPath, cwd: ROOT, env: {} }
    assert.equal(verifyCalibRuntime(options).ok, false)
    fs.writeFileSync(path.join(appPath, 'runtime-manifest.json'), JSON.stringify({ files: { 'python/calib_mcp_server.py': hash } }))
    assert.equal(verifyCalibRuntime(options).ok, true)
    fs.writeFileSync(path.join(appPath, 'python', 'calib_mcp_server.py'), 'tampered')
    const bad = verifyCalibRuntime(options)
    assert.equal(bad.ok, false)
    assert.match(bad.errors.join(' '), /哈希不匹配/)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
