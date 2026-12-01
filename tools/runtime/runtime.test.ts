import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveCalibRuntime, verifyCalibRuntime } from '../../apps/desktop/src/main/services/calib-runtime'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

test('运行时解析：开发用 py -3.12，打包用随包 python 且不带 -3.12', () => {
  const dev = resolveCalibRuntime({ isPackaged: false, appPath: path.join(ROOT, 'apps/desktop'), cwd: ROOT, env: {} })
  assert.equal(dev.serverPath, path.join(ROOT, 'python', 'calib_mcp_server.py'))
  assert.equal(dev.pythonExe, 'py')
  assert.deepEqual(dev.pythonArgsPrefix, ['-3.12'])

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-runtime-'))
  try {
    fs.mkdirSync(path.join(temp, 'python-runtime'), { recursive: true })
    fs.writeFileSync(path.join(temp, 'python-runtime', 'python.exe'), 'dummy')
    const packaged = resolveCalibRuntime({ isPackaged: true, appPath: temp, resourcesPath: path.join(temp, '..'), cwd: ROOT, env: {} })
    assert.equal(packaged.baseDir, temp)
    assert.equal(packaged.pythonExe, path.join(temp, 'python-runtime', 'python.exe'))
    assert.deepEqual(packaged.pythonArgsPrefix, [])
    assert.equal(packaged.serverPath, path.join(temp, 'python', 'calib_mcp_server.py'))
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
