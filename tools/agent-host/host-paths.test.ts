// @version 4.22.5

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  hostEntryCandidates,
  hostHashPathOf,
  resolveAgentHostEntry,
  sha256OfFile,
  verifyHostEntry
} from '../../apps/desktop/src/main/agent/host-paths'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

test('开发布局：apps/desktop → apps/agent-host/dist/agent-host.cjs', () => {
  const appPath = path.join(ROOT, 'apps', 'desktop')
  assert.equal(resolveAgentHostEntry({ appPath, isPackaged: false }), path.join(ROOT, 'apps', 'agent-host/dist/agent-host.cjs'))
  assert.deepEqual(hostEntryCandidates({ appPath, isPackaged: false }), [
    path.join(ROOT, 'apps', 'agent-host/dist/agent-host.cjs'),
    path.join(ROOT, 'apps', 'agent-host/dist/agent-host.cjs')
  ])
})

test('打包布局：app.asar.unpacked 优先，app.asar 内与 resources/app 兜底', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-host-packaged-'))
  try {
    const resources = path.join(temp, 'resources')
    const appPath = path.join(resources, 'app.asar')
    const unpackedEntry = path.join(resources, 'app.asar.unpacked', 'agent-host', 'agent-host.cjs')
    fs.mkdirSync(path.dirname(unpackedEntry), { recursive: true })
    fs.writeFileSync(unpackedEntry, '// packaged host\n')
    const resolved = resolveAgentHostEntry({ appPath, isPackaged: true, resourcesPath: resources })
    assert.equal(resolved, unpackedEntry)
    assert.deepEqual(hostEntryCandidates({ appPath, isPackaged: true, resourcesPath: resources }), [
      unpackedEntry,
      path.join(appPath, 'agent-host', 'agent-host.cjs'),
      path.join(resources, 'app', 'agent-host', 'agent-host.cjs')
    ])
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})

test('VT_AGENT_HOST_ENTRY 覆盖优先于所有布局', () => {
  const override = path.join(ROOT, 'apps', 'agent-host/dist/agent-host.cjs')
  assert.deepEqual(
    hostEntryCandidates({
      appPath: 'C:/nowhere',
      isPackaged: true,
      env: { VT_AGENT_HOST_ENTRY: override }
    }),
    [override]
  )
})

test('哈希校验：匹配通过，篡改/缺文件失败', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-host-hash-'))
  try {
    const entry = path.join(dir, 'agent-host.cjs')
    fs.writeFileSync(entry, 'console.log("host")\n')
    const hashFile = hostHashPathOf(entry)
    fs.writeFileSync(hashFile, `${sha256OfFile(entry)}\n`)

    assert.equal(verifyHostEntry(entry).ok, true)

    fs.writeFileSync(entry, 'console.log("tampered")\n')
    const tampered = verifyHostEntry(entry)
    assert.equal(tampered.ok, false)
    assert.notEqual(tampered.expected, tampered.actual)

    fs.rmSync(hashFile)
    assert.equal(verifyHostEntry(entry).ok, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('真实构建产物：agent-host.sha256 与 bundle 匹配', () => {
  const entry = path.join(ROOT, 'apps', 'agent-host', 'dist', 'agent-host.cjs')
  assert.ok(fs.existsSync(entry), '缺少 Host 产物，先 npm run build')
  const result = verifyHostEntry(entry)
  assert.equal(result.ok, true, `哈希不匹配：expected=${result.expected} actual=${result.actual}`)
})
