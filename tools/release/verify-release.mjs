#!/usr/bin/env node
/**
 * 发布产物校验：git tag、package.json、runtime-manifest.json 与安装包/build-report 一致性。
 *
 * 用法：
 *   node tools/release/verify-release.mjs --tag v4.26.1 \
 *     --manifest dist/installer/v4.26.1/runtime-manifest.json \
 *     --runtime-root installer/build/stage/runtime/resources \
 *     --build-report dist/installer/v4.26.1/build-report.json \
 *     --installer dist/installer/v4.26.1/视频工具箱TS_Setup_v4.26.1.exe
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TAG_RE = /^v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/

export function versionFromTag(tag) {
  const match = TAG_RE.exec(String(tag || ''))
  if (!match) throw new Error(`非法 tag（需要 vX.Y.Z 形式）：${tag || '(空)'}`)
  return match[1]
}

export function sha256File(filePath) {
  // 安装包超过 2 GiB，readFileSync 会抛 ERR_FS_FILE_TOO_LARGE；分块同步读取兼容现有同步调用方。
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  try {
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024)
    let bytesRead = 0
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

function readJson(filePath, label, errors) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    errors.push(`${label} 读取失败：${filePath}（${error instanceof Error ? error.message : String(error)}）`)
    return null
  }
}

function gitCommitForTag(repoRoot, tag) {
  const result = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', `${tag}^{commit}`], {
    encoding: 'utf8',
  })
  if (result.error) return { error: result.error.message }
  if (result.status !== 0) return { error: (result.stderr || result.stdout || 'git rev-parse 失败').trim() }
  return { commit: result.stdout.trim() }
}

function isInsideDir(root, target) {
  const rel = path.relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function inferRuntimeRoot(manifestPath) {
  const unpackedDir = path.dirname(path.resolve(manifestPath))
  if (path.basename(unpackedDir) !== 'app.asar.unpacked') return ''
  return path.dirname(unpackedDir)
}

export function verifyRelease(options) {
  const {
    repoRoot = DEFAULT_REPO_ROOT,
    tag,
    manifestPath,
    runtimeRoot = '',
    buildReportPath = '',
    installerPath = '',
  } = options || {}
  const errors = []
  const details = {}

  let version = ''
  try {
    version = versionFromTag(tag)
    details.version = version
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }

  if (errors.length === 0) {
    const rootPkgPath = path.join(repoRoot, 'package.json')
    const rootPkg = readJson(rootPkgPath, '根 package.json', errors)
    if (rootPkg && rootPkg.version !== version) {
      errors.push(`根 package.json 版本 ${rootPkg.version} 与 tag ${tag} 不一致`)
    }
    const workspacePkgs = []
    for (const parent of ['apps', 'packages']) {
      const parentDir = path.join(repoRoot, parent)
      if (!fs.existsSync(parentDir)) continue
      const entries = fs.readdirSync(parentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const rel = path.posix.join(parent, entry.name, 'package.json')
        const abs = path.join(repoRoot, rel)
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) workspacePkgs.push(rel)
      }
    }
    for (const rel of workspacePkgs) {
      const pkg = readJson(path.join(repoRoot, rel), rel, errors)
      if (!pkg) continue
      if (pkg.version !== version) {
        errors.push(`${rel} 版本 ${pkg.version} 与 tag ${tag} 不一致`)
      }
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const deps = pkg[field]
        if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue
        for (const [name, spec] of Object.entries(deps)) {
          if (name.startsWith('@vt/') && spec !== version) {
            errors.push(`${rel} 的 ${field}.${name} 版本 ${spec} 与 tag ${tag} 不一致`)
          }
        }
      }
    }
  }

  let manifest = null
  if (!manifestPath) {
    errors.push('缺少 --manifest 参数')
  } else {
    manifest = readJson(path.resolve(manifestPath), 'runtime-manifest.json', errors)
  }

  if (manifest && errors.length === 0) {
    if (manifest.version !== version) {
      errors.push(`runtime-manifest.json 版本 ${manifest.version} 与 tag ${tag} 不一致`)
    }
    if (manifest.sourceTag && manifest.sourceTag !== tag) {
      errors.push(`runtime-manifest.json sourceTag ${manifest.sourceTag} 与 tag ${tag} 不一致`)
    }
    if (manifest.sourceDirty !== false) {
      errors.push('runtime-manifest.json 的 sourceDirty 不是 false（发布构建要求干净工作区）')
    }
    if (typeof manifest.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/i.test(manifest.sourceCommit)) {
      errors.push('runtime-manifest.json 缺少合法的 sourceCommit')
    } else {
      details.sourceCommit = manifest.sourceCommit
      const tagged = gitCommitForTag(repoRoot, tag)
      if (tagged.error) {
        errors.push(`无法解析 tag ${tag}：${tagged.error}`)
      } else if (tagged.commit.toLowerCase() !== manifest.sourceCommit.toLowerCase()) {
        errors.push(`tag ${tag} 指向 ${tagged.commit}，与 manifest sourceCommit ${manifest.sourceCommit} 不一致`)
      } else {
        details.tagCommit = tagged.commit
      }
    }
  }

  if (manifest && errors.length === 0) {
    const resolvedManifestPath = path.resolve(manifestPath)
    const resolvedRuntimeRoot = path.resolve(runtimeRoot || inferRuntimeRoot(resolvedManifestPath) || '')
    if (!runtimeRoot && !inferRuntimeRoot(resolvedManifestPath)) {
      errors.push('缺少 --runtime-root（manifest 不在 app.asar.unpacked 目录下时必须显式指定 resources 目录）')
    } else if (!fs.existsSync(resolvedRuntimeRoot) || !fs.statSync(resolvedRuntimeRoot).isDirectory()) {
      errors.push(`runtime-root 不存在：${resolvedRuntimeRoot}`)
    } else {
      const unpackedDir = path.join(resolvedRuntimeRoot, 'app.asar.unpacked')
      if (!fs.existsSync(unpackedDir) || !fs.statSync(unpackedDir).isDirectory()) {
        errors.push(`runtime-root 下缺少 app.asar.unpacked：${resolvedRuntimeRoot}`)
      }
      if (!manifest.asar || typeof manifest.asar.path !== 'string' || typeof manifest.asar.sha256 !== 'string') {
        errors.push('runtime-manifest.json 缺少合法的 asar 校验信息')
      } else {
        const asarPath = path.resolve(unpackedDir, manifest.asar.path)
        if (!isInsideDir(resolvedRuntimeRoot, asarPath)) {
          errors.push(`manifest asar.path 越出 runtime-root：${manifest.asar.path}`)
        } else if (!fs.existsSync(asarPath)) {
          errors.push(`ASAR 不存在：${asarPath}`)
        } else {
          const actual = sha256File(asarPath)
          if (actual !== manifest.asar.sha256.toLowerCase()) {
            errors.push(`app.asar SHA-256 不一致：期望 ${manifest.asar.sha256}，实际 ${actual}`)
          } else {
            details.asarSha256 = actual
          }
        }
      }

      if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
        errors.push('runtime-manifest.json 缺少 files 映射')
      } else {
        let checked = 0
        for (const [relPath, expected] of Object.entries(manifest.files)) {
          const filePath = path.resolve(unpackedDir, relPath)
          if (!isInsideDir(resolvedRuntimeRoot, filePath)) {
            errors.push(`manifest files 路径越出 runtime-root：${relPath}`)
            continue
          }
          if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            errors.push(`manifest files 指向的文件不存在：${relPath}`)
            continue
          }
          const actual = sha256File(filePath)
          if (actual !== String(expected).toLowerCase()) {
            errors.push(`${relPath} SHA-256 不一致：期望 ${expected}，实际 ${actual}`)
            continue
          }
          checked += 1
        }
        details.filesChecked = checked
      }
    }
  }

  if (buildReportPath) {
    const report = readJson(path.resolve(buildReportPath), 'build-report.json', errors)
    if (report && version && report.version !== version) {
      errors.push(`build-report.json 版本 ${report.version} 与 tag ${tag} 不一致`)
    }
    if (report && installerPath) {
      const resolvedInstaller = path.resolve(installerPath)
      if (!fs.existsSync(resolvedInstaller)) {
        errors.push(`安装包不存在：${resolvedInstaller}`)
      } else {
        if (report.installer && path.basename(resolvedInstaller) !== report.installer) {
          errors.push(`安装包文件名 ${path.basename(resolvedInstaller)} 与 build-report.json 记录的 ${report.installer} 不一致`)
        }
        const actual = sha256File(resolvedInstaller)
        if (!report.sha256 || actual !== String(report.sha256).toLowerCase()) {
          errors.push(`安装包 SHA-256 不一致：build-report=${report.sha256 || '(空)'}，实际 ${actual}`)
        } else {
          details.installerSha256 = actual
        }
      }
    }
  } else if (installerPath) {
    errors.push('传入 --installer 时必须同时传入 --build-report')
  }

  return { ok: errors.length === 0, errors, details }
}

function parseCliArgs(argv) {
  const options = {}
  const keys = new Map([
    ['--repo-root', 'repoRoot'],
    ['--tag', 'tag'],
    ['--manifest', 'manifestPath'],
    ['--runtime-root', 'runtimeRoot'],
    ['--build-report', 'buildReportPath'],
    ['--installer', 'installerPath'],
  ])
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') return { help: true }
    const key = keys.get(arg)
    if (!key) return { error: `未知参数：${arg}` }
    const value = argv[i + 1]
    if (!value || value.startsWith('--')) return { error: `参数缺少值：${arg}` }
    options[key] = value
    i += 1
  }
  if (!options.tag) return { error: '缺少 --tag' }
  if (!options.manifestPath) return { error: '缺少 --manifest' }
  return { options }
}

function printUsage() {
  console.log(
    '用法：node tools/release/verify-release.mjs --tag vX.Y.Z --manifest <runtime-manifest.json> [--runtime-root <resources>] [--build-report <build-report.json> --installer <setup.exe>] [--repo-root <repo>]'
  )
}

const isMain = process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  const parsed = parseCliArgs(process.argv.slice(2))
  if (parsed.help) {
    printUsage()
    process.exitCode = 0
  } else if (parsed.error) {
    console.error(`[verify-release] ${parsed.error}`)
    printUsage()
    process.exitCode = 2
  } else {
    const result = verifyRelease(parsed.options)
    if (!result.ok) {
      for (const error of result.errors) console.error(`[verify-release] FAIL ${error}`)
      process.exitCode = 1
    } else {
      console.log(
        `[verify-release] OK ${parsed.options.tag} commit=${result.details.tagCommit} asar=${result.details.asarSha256} files=${result.details.filesChecked}`
      )
    }
  }
}