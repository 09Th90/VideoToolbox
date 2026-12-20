import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { sha256File, verifyRelease, versionFromTag } from './verify-release.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'tools', 'release', 'verify-release.mjs')

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createFixture(t, { version = '9.9.9' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-release-verify-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', version }, null, 2))
  write(path.join(dir, 'apps', 'desktop', 'package.json'), JSON.stringify({ name: '@vt/desktop', version }, null, 2))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'ci@example.invalid'])
  git(dir, ['config', 'user.name', 'CI'])
  git(dir, ['add', 'package.json', 'apps/desktop/package.json'])
  git(dir, ['commit', '-q', '-m', 'init'])
  const tag = `v${version}`
  git(dir, ['tag', tag])
  const commit = git(dir, ['rev-parse', 'HEAD'])

  const resources = path.join(dir, 'resources')
  const unpacked = path.join(resources, 'app.asar.unpacked')
  const portableScript = path.join(unpacked, 'python', 'sync_bridge.py')
  const snapshot = path.join(resources, 'python-engine', 'SNAPSHOT.json')
  const appAsar = path.join(resources, 'app.asar')
  const bridgeContent = 'print("bridge")\n'
  const snapshotContent = JSON.stringify({ version })
  const asarContent = 'fixture-asar-bytes'
  write(portableScript, bridgeContent)
  write(snapshot, snapshotContent)
  write(appAsar, asarContent)

  const manifest = {
    version,
    generatedAt: '2026-12-20T00:00:00+08:00',
    sourceCommit: commit,
    sourceTag: tag,
    sourceDirty: false,
    files: {
      'python/sync_bridge.py': crypto.createHash('sha256').update(bridgeContent).digest('hex'),
      '../python-engine/SNAPSHOT.json': crypto.createHash('sha256').update(snapshotContent).digest('hex'),
    },
    asar: {
      path: '../app.asar',
      sha256: crypto.createHash('sha256').update(asarContent).digest('hex'),
    },
  }
  const manifestAtUnpacked = path.join(unpacked, 'runtime-manifest.json')
  write(manifestAtUnpacked, JSON.stringify(manifest, null, 2))

  const outDir = path.join(dir, 'dist')
  const manifestPath = path.join(outDir, 'runtime-manifest.json')
  write(manifestPath, JSON.stringify(manifest, null, 2))
  const installerPath = path.join(outDir, `Setup_v${version}.exe`)
  const installerContent = 'fixture-installer-bytes'
  write(installerPath, installerContent)
  const installerSha = crypto.createHash('sha256').update(installerContent).digest('hex')
  const buildReportPath = path.join(outDir, 'build-report.json')
  write(
    buildReportPath,
    JSON.stringify({ version, installer: path.basename(installerPath), sha256: installerSha }, null, 2)
  )

  return {
    dir,
    tag,
    version,
    resources,
    manifest,
    manifestPath,
    manifestAtUnpacked,
    buildReportPath,
    installerPath,
    portableScript,
    bridgeContent,
  }
}

test('版本解析只接受 vX.Y.Z 形式', () => {
  assert.equal(versionFromTag('v4.26.1'), '4.26.1')
  assert.throws(() => versionFromTag('4.26.1'))
  assert.throws(() => versionFromTag('release-1'))
})

test('发布校验通过：tag / manifest / 运行时哈希 / 安装包报告一致', (t) => {
  const fx = createFixture(t)
  const result = verifyRelease({
    repoRoot: fx.dir,
    tag: fx.tag,
    manifestPath: fx.manifestPath,
    runtimeRoot: fx.resources,
    buildReportPath: fx.buildReportPath,
    installerPath: fx.installerPath,
  })
  assert.deepEqual(result.errors, [])
  assert.equal(result.ok, true)
  assert.equal(result.details.filesChecked, 2)
  assert.equal(result.details.asarSha256, fx.manifest.asar.sha256)
  assert.equal(result.details.installerSha256, sha256File(fx.installerPath))
})

test('发布校验拒绝版本不一致与脏工作区 manifest', (t) => {
  const fx = createFixture(t)
  const mismatch = verifyRelease({
    repoRoot: fx.dir,
    tag: 'v9.9.8',
    manifestPath: fx.manifestPath,
    runtimeRoot: fx.resources,
  })
  assert.equal(mismatch.ok, false)
  assert.ok(mismatch.errors.some((error) => error.includes('package.json')))

  const dirtyManifest = { ...fx.manifest, sourceDirty: true }
  const dirtyPath = path.join(fx.dir, 'dirty-manifest.json')
  write(dirtyPath, JSON.stringify(dirtyManifest))
  const dirty = verifyRelease({
    repoRoot: fx.dir,
    tag: fx.tag,
    manifestPath: dirtyPath,
    runtimeRoot: fx.resources,
  })
  assert.equal(dirty.ok, false)
  assert.ok(dirty.errors.some((error) => error.includes('sourceDirty')))
})

test('发布校验拒绝工作区包版本或内部依赖未统一', (t) => {
  const fx = createFixture(t)
  write(
    path.join(fx.dir, 'packages', 'shared', 'package.json'),
    JSON.stringify({ name: '@vt/shared', version: '0.1.0' }, null, 2)
  )
  write(
    path.join(fx.dir, 'apps', 'agent-host', 'package.json'),
    JSON.stringify(
      { name: '@vt/agent-host', version: fx.version, dependencies: { '@vt/shared': '0.1.0' } },
      null,
      2
    )
  )
  const result = verifyRelease({
    repoRoot: fx.dir,
    tag: fx.tag,
    manifestPath: fx.manifestPath,
    runtimeRoot: fx.resources,
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('packages/shared/package.json 版本 0.1.0')))
  assert.ok(result.errors.some((error) => error.includes('apps/agent-host/package.json 的 dependencies.@vt/shared 版本 0.1.0')))
})

test('发布校验拒绝运行时文件或安装包被篡改', (t) => {
  const fx = createFixture(t)
  write(fx.portableScript, `${fx.bridgeContent}# tampered\n`)
  const tampered = verifyRelease({
    repoRoot: fx.dir,
    tag: fx.tag,
    manifestPath: fx.manifestPath,
    runtimeRoot: fx.resources,
  })
  assert.equal(tampered.ok, false)
  assert.ok(tampered.errors.some((error) => error.includes('SHA-256 不一致')))

  const fx2 = createFixture(t)
  write(fx2.installerPath, 'tampered-installer')
  const tamperedInstaller = verifyRelease({
    repoRoot: fx2.dir,
    tag: fx2.tag,
    manifestPath: fx2.manifestPath,
    runtimeRoot: fx2.resources,
    buildReportPath: fx2.buildReportPath,
    installerPath: fx2.installerPath,
  })
  assert.equal(tamperedInstaller.ok, false)
  assert.ok(tamperedInstaller.errors.some((error) => error.includes('安装包 SHA-256 不一致')))
})

test('CLI 校验成功与失败退出码', (t) => {
  const fx = createFixture(t)
  const args = [SCRIPT, '--repo-root', fx.dir, '--tag', fx.tag, '--manifest', fx.manifestPath, '--runtime-root', fx.resources]
  const ok = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' })
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, /\[verify-release\] OK v9\.9\.9/)

  const bad = spawnSync(
    process.execPath,
    args.map((value) => (value === fx.tag ? 'v9.9.8' : value)),
    { cwd: ROOT, encoding: 'utf8' }
  )
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /\[verify-release\] FAIL/)
})