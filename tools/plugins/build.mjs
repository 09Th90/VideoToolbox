#!/usr/bin/env node
/**
 * 轻量插件构建器（esbuild）：把一个插件源码目录编成运行期约定产物。
 *
 * 输入约定（<src>）：
 *   feature.json
 *   src/ui/entry.tsx（或 src/ui/index.tsx / src/ui.tsx，可用 --ui 指定）
 *   src/main.ts（可选，可用 --main 指定）
 *
 * 输出（--out，默认 plugins-dev/<id>）：
 *   feature.json
 *   ui/entry.js      ESM 单文件，react* 不打包，改读宿主 __VT_PLUGIN_RUNTIME__
 *   main/index.js    CJS 单文件，external electron / node 内建模块
 *
 * 用法：
 *   node tools/plugins/build.mjs <plugin-src> [--out <dir>] [--watch] [--ui <file>] [--main <file>]
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/

const RUNTIME_SPECIFIERS = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime'
]

const JS_RESERVED = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function',
  'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null',
  'package', 'private', 'protected', 'public', 'return', 'static', 'super', 'switch', 'this',
  'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield'
])

/** 从宿主已安装的 React 运行时枚举导出名，生成读取 globalThis.__VT_PLUGIN_RUNTIME__ 的 shim。 */
export function generateRuntimeShims() {
  const require = createRequire(path.join(ROOT, 'package.json'))
  const shims = {}
  for (const specifier of RUNTIME_SPECIFIERS) {
    let mod
    try {
      mod = require(specifier)
    } catch (error) {
      throw new Error(`无法加载宿主依赖 ${specifier}：${error instanceof Error ? error.message : String(error)}`)
    }
    const fallback = mod && typeof mod === 'object' && mod.default && typeof mod.default === 'object'
      ? mod.default
      : mod && typeof mod === 'object'
        ? mod
        : {}
    const names = new Set([...Object.keys(fallback), ...(mod && typeof mod === 'object' ? Object.keys(mod) : [])])
    const exported = [...names]
      .filter((name) => name !== 'default' && name !== '__esModule')
      .filter((name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !JS_RESERVED.has(name))
      .sort()

    const lines = [
      '// 自动生成：宿主运行时桥 shim（不打包 React 本体，保证单例）',
      `const ns = globalThis.__VT_PLUGIN_RUNTIME__ && globalThis.__VT_PLUGIN_RUNTIME__[${JSON.stringify(specifier)}]`,
      `if (!ns) throw new Error(${JSON.stringify(`插件运行时桥未初始化（${specifier}）`)})`,
      'const fallback = ns.default && typeof ns.default === "object" ? ns.default : ns',
      'const pick = (name) => ns[name] !== undefined ? ns[name] : fallback[name]',
      'export default ns.default !== undefined ? ns.default : ns'
    ]
    for (const name of exported) {
      lines.push(`export const ${name} = pick(${JSON.stringify(name)})`)
    }
    shims[specifier] = lines.join('\n')
  }
  return shims
}

function runtimeShimPlugin(shims) {
  return {
    name: 'vt-plugin-runtime-shim',
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom|react-dom\/client|react\/jsx-runtime|react\/jsx-dev-runtime)$/ }, (args) => ({
        path: args.path,
        namespace: 'vt-plugin-runtime'
      }))
      build.onLoad({ filter: /.*/, namespace: 'vt-plugin-runtime' }, (args) => ({
        contents: shims[args.path],
        loader: 'js'
      }))
    }
  }
}

let atomicSeq = 0
function writeAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  atomicSeq += 1
  const tmp = `${filePath}.${process.pid}.${atomicSeq}.tmp`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, filePath)
}

function atomicOutputPlugin() {
  return {
    name: 'vt-plugin-atomic-output',
    setup(build) {
      build.onEnd((result) => {
        if (result.errors.length > 0) return
        for (const file of result.outputFiles ?? []) {
          writeAtomic(file.path, file.contents)
        }
      })
    }
  }
}

function resolveFirstExisting(baseDir, candidates) {
  for (const candidate of candidates) {
    const full = path.resolve(baseDir, candidate)
    if (fs.existsSync(full)) return full
  }
  return null
}

export function parseArgs(argv) {
  const options = { src: null, out: null, watch: false, ui: null, main: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--watch') options.watch = true
    else if (arg === '--out') options.out = argv[++i] ?? null
    else if (arg === '--ui') options.ui = argv[++i] ?? null
    else if (arg === '--main') options.main = argv[++i] ?? null
    else if (!arg.startsWith('--') && !options.src) options.src = arg
  }
  if (!options.src) throw new Error('缺少插件源码目录：node tools/plugins/build.mjs <plugin-src> [--out <dir>] [--watch]')
  options.src = path.resolve(options.src)
  return options
}

async function main(argv = process.argv.slice(2)) {
  let esbuild
  try {
    esbuild = await import('esbuild')
  } catch {
    throw new Error('缺少 esbuild 依赖：请先在仓库根执行 npm install（devDependencies.esbuild）')
  }

  const options = parseArgs(argv)
  const srcDir = options.src
  const manifestPath = path.join(srcDir, 'feature.json')
  if (!fs.existsSync(manifestPath)) throw new Error(`找不到 ${manifestPath}`)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`feature.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof manifest.id !== 'string' || !PLUGIN_ID_PATTERN.test(manifest.id)) {
    throw new Error('feature.json 缺少合法 id（小写字母开头，字母/数字/连字符）')
  }
  if (manifest.ui?.entry && manifest.ui.entry !== './ui/entry.js') {
    throw new Error('构建产物入口固定为 ./ui/entry.js，请把 feature.json 的 ui.entry 改为 "./ui/entry.js"')
  }

  const outDir = options.out ? path.resolve(options.out) : path.join(ROOT, 'plugins-dev', manifest.id)
  const uiEntry = options.ui
    ? path.resolve(options.ui)
    : resolveFirstExisting(srcDir, ['src/ui/entry.tsx', 'src/ui/index.tsx', 'src/ui.tsx', 'src/ui/entry.ts'])
  if (!uiEntry || !fs.existsSync(uiEntry)) {
    throw new Error('找不到 UI 入口（默认查找 src/ui/entry.tsx / src/ui/index.tsx / src/ui.tsx）')
  }
  const mainEntry = options.main
    ? path.resolve(options.main)
    : resolveFirstExisting(srcDir, ['src/main.ts', 'src/main/index.ts', 'src/main.js'])

  const shims = generateRuntimeShims()
  const uiOut = path.join(outDir, 'ui', 'entry.js')
  const mainOut = path.join(outDir, 'main', 'index.js')

  const copyManifest = () => {
    writeAtomic(path.join(outDir, 'feature.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  }
  copyManifest()

  const uiOptions = {
    entryPoints: [uiEntry],
    outfile: uiOut,
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['chrome120'],
    jsx: 'automatic',
    jsxImportSource: 'react',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'info',
    plugins: [runtimeShimPlugin(shims), atomicOutputPlugin()]
  }

  let mainOptions = null
  if (mainEntry && fs.existsSync(mainEntry)) {
    mainOptions = {
      entryPoints: [mainEntry],
      outfile: mainOut,
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      target: ['node22'],
      external: ['electron'],
      logLevel: 'info',
      plugins: [atomicOutputPlugin()]
    }
  } else {
    // 源码中已移除 main 入口时，清掉旧产物，避免 dev 目录残留旧 handler。
    fs.rmSync(mainOut, { force: true })
  }

  if (!options.watch) {
    await esbuild.build(uiOptions)
    if (mainOptions) await esbuild.build(mainOptions)
    console.log(`[plugin-build] ${manifest.id} → ${outDir}`)
    return
  }

  const uiCtx = await esbuild.context(uiOptions)
  await uiCtx.watch()
  let mainCtx = null
  if (mainOptions) {
    mainCtx = await esbuild.context(mainOptions)
    await mainCtx.watch()
  }

  let manifestTimer = null
  const manifestWatcher = fs.watch(srcDir, { persistent: true }, (_event, filename) => {
    if (filename && filename.toString() !== 'feature.json') return
    if (manifestTimer) clearTimeout(manifestTimer)
    manifestTimer = setTimeout(() => {
      manifestTimer = null
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
        copyManifest()
        console.log(`[plugin-build] 已同步 feature.json（${manifest.id}）`)
      } catch (error) {
        console.warn('[plugin-build] 读取 feature.json 失败：', error instanceof Error ? error.message : error)
      }
    }, 100)
  })

  console.log(`[plugin-build] watching ${srcDir} → ${outDir}（Ctrl+C 退出）`)
  const stop = async () => {
    manifestWatcher.close()
    if (manifestTimer) clearTimeout(manifestTimer)
    await uiCtx.dispose()
    if (mainCtx) await mainCtx.dispose()
    process.exit(0)
  }
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  main().catch((error) => {
    console.error(`[plugin-build] 失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}