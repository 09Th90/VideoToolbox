#!/usr/bin/env node

/**
 * 积木隔离门禁（只读扫描，不修改任何业务文件）。
 *
 * 规则：
 *   sibling-page-import   页面入口不得 import 另一个页面入口（app/ 注册表除外）
 *   renderer-node-electron 渲染层不得 import Electron / Node 内置模块
 *   bare-ipc              主进程 / preload / 渲染层不得使用契约外的裸 IPC 通道名
 *   window-contract       窗口控制通道必须与 WinControlsApi 契约一致
 *   missing-feature-json  每个启用中的 features/<id>/ 必须有 feature.json
 *   invalid-feature-json  feature.json 必填字段与类型必须符合 contracts/feature.schema.json 的运行时子集
 *                         （含 panel 子校验与 panel host/slot 的注册表级跨清单校验）
 *   manifest-service-undeclared 积木使用宿主服务但 feature.json.services 未声明
 *   page-too-large        页面入口不得超过 600 行
 *   page-bridge-bypass    页面层不得直接访问 window.api / window.filePath
 *   settings-dual-write   设置字段不得走第二写回路径（ai_config.json / 直写文件 / 直连 config:set）
 *   calib-dual-write      calib 六字段只能走 settings:patch，不得回落到 config:set / config.calib 直写
 *   subtitle-engine-bypass 字幕四通道不得重新路由到旧 TS 引擎（calibrate / translate / transcribe / calib-ai）
 *   settings-secret-leak  密钥不得进入 argv / 返回值 / stdout / stderr / 异常 / 日志（stdin 除外）
 *   cross-feature-import  features/<id>/ 下源文件不得相对 import 另一积木 features/<other>/ 的文件
 *
 * 用法：
 *   node tools/gates/check-blocks.mjs --root <工程根> [--json]
 *   node tools/gates/check-blocks.mjs --self-test
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(HERE, '../..')

/**
 * 源码根归一化：
 * - v2 monorepo：桌面端源码在 <repo>/apps/desktop/src；
 * - 自测夹具 / v1 布局：源码直接在 <root>/src。
 * 两个布局共用同一套规则，避免门禁脚本分裂。
 */
function sourceRootOf(root) {
  const monorepo = path.join(root, 'apps', 'desktop')
  return fs.existsSync(path.join(monorepo, 'src')) ? monorepo : root
}
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const IGNORED_DIRS = new Set(['node_modules', 'out', 'build', 'dist', 'harness', '.git', '.idea', '.vscode'])
const MAX_PAGE_LINES = 600

/**
 * 窗口控制契约（与 src/shared/types.ts 的 WinControlsApi 一一对应）。
 * 这是规则级契约，不是文件豁免：只放行这四个已声明的窗口通道。
 */
const WINDOW_CONTRACT = {
  methods: ['minimize', 'toggleMaximize', 'close', 'startSystemMove', 'snapTo', 'onMaximizedChange'],
  channels: [
    'win:minimize',
    'win:toggle-maximize',
    'win:close',
    'win:start-system-move',
    'win:snap-to',
    'win:maximized'
  ]
}

const RULES = [
  {
    id: 'sibling-page-import',
    title: '兄弟页面 import',
    hint: '页面入口只允许依赖 ui / lib / 本积木内部文件；跨页面编排走 app 注册表。'
  },
  {
    id: 'renderer-node-electron',
    title: '渲染层 Node / Electron 依赖',
    hint: '渲染层只能使用 DOM 与 preload 白名单；文件、进程、网络一律回主进程。'
  },
  {
    id: 'bare-ipc',
    title: '裸 IPC',
    hint: '通道名必须来自 src/shared/ipc-contract.ts；窗口控制通道归 window-contract 规则单独校验。'
  },
  {
    id: 'window-contract',
    title: '窗口控制契约',
    hint: 'WinControlsApi 的四个方法、四个 win: 通道必须一一对应；preload 只能暴露这四个窗口控制方法。'
  },
  {
    id: 'missing-feature-json',
    title: '缺失 feature.json',
    hint: 'features/<id>/ 必须有 feature.json，否则该积木无法被注册表发现。'
  },
  {
    id: 'invalid-feature-json',
    title: 'feature.json 无效',
    hint: '按 contracts/feature.schema.json 的必填字段校验；旧版清单字段不算有效积木。'
  },
  {
    id: 'manifest-service-undeclared',
    title: '服务依赖未声明',
    hint: '积木使用宿主服务（status:get / info:probe / dialog:pickMedia / settings:get|patch|test|pickDirectory）时，必须在 feature.json 的 services 里声明对应 id 或 channel；只扫描 features，不追溯 pages/ 下的四张旧页面。'
  },
  {
    id: 'page-too-large',
    title: '单页超 600 行',
    hint: '页面入口超过 600 行时拆到 components/，页面只保留装配与布局。'
  },
  {
    id: 'page-bridge-bypass',
    title: '页面直连 preload bridge',
    hint: '页面层不得直接读 window.api / window.filePath；统一经 features/<id>/api.ts。'
  },
  {
    id: 'settings-dual-write',
    title: '设置双写',
    hint: '设置字段只允许 settings:patch → services/settings.ts → Python stdin 单一路由；未迁分区才可走 config.save。禁止页面直连 config:set、禁止把 ai_config.json 当第二写目标、禁止设置积木直接写文件。'
  },
  {
    id: 'calib-dual-write',
    title: 'calib 双写',
    hint: 'calib 六字段只允许 settings:patch；config:set / updateConfig / config.calib 直写都属于第二写回路径。'
  },
  {
    id: 'subtitle-engine-bypass',
    title: '字幕引擎回流',
    hint: '字幕四通道必须走 services/subtitle-python.ts → Python 服务；IPC / preload / 渲染层不得 import 旧 TS 引擎。'
  },
  {
    id: 'settings-secret-leak',
    title: '密钥泄漏',
    hint: '密钥不得进入 argv / 返回值 / stdout / stderr / 异常消息 / 日志；stdin 是唯一允许的密钥传输通道，输出前必须先过 redactSettings。'
  },
  {
    id: 'cross-feature-import',
    title: '跨积木相对 import',
    hint: 'features/<id>/ 下源文件不得相对 import 另一积木 features/<other>/ 的文件；共享代码上移 app/ ui/ lib/，宿主装配走 panel/slot'
  }
]

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile() && SOURCE_EXTS.has(path.extname(entry.name))) out.push(full)
  }
  return out
}

function rel(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

function read(file) {
  return fs.readFileSync(file, 'utf8')
}

function lineAt(text, index) {
  let line = 1
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1
  }
  return line
}

function countLines(text) {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.length
}

/** 测试 / 夹具文本允许出现 ai_config.json 字面量，不能算生产第二配置源。 */
function isTestFile(file) {
  return /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file)
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function listFeatureDirs(root) {
  const featuresDir = path.join(root, 'src', 'renderer', 'src', 'features')
  if (!fs.existsSync(featuresDir)) return []
  return fs
    .readdirSync(featuresDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => ({ id: entry.name, dir: path.join(featuresDir, entry.name) }))
}

function listPageEntries(root) {
  const pagesDir = path.join(root, 'src', 'renderer', 'src', 'pages')
  const entries = []
  if (fs.existsSync(pagesDir)) {
    for (const entry of fs.readdirSync(pagesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.tsx')) entries.push(path.join(pagesDir, entry.name))
    }
  }
  for (const feature of listFeatureDirs(root)) {
    const page = path.join(feature.dir, 'page.tsx')
    if (fs.existsSync(page)) entries.push(page)
  }
  return entries
}

function extractImports(text) {
  const found = []
  const staticRe = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g
  const dynamicRe = /import\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const re of [staticRe, dynamicRe]) {
    let match
    while ((match = re.exec(text)) !== null) {
      found.push({ spec: match[1], index: match.index })
    }
  }
  return found
}

function resolveImport(file, spec) {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(file), spec)
  const candidates = [base, `${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')]
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return path.resolve(candidate)
    } catch {
      /* 继续尝试下一个后缀 */
    }
  }
  return null
}

function collectPageEntries(root) {
  const entries = listPageEntries(root)
  const set = new Set(entries.map((file) => path.resolve(file)))
  const violations = []
  for (const file of entries) {
    const text = read(file)
    for (const item of extractImports(text)) {
      const target = resolveImport(file, item.spec)
      if (!target || target === path.resolve(file)) continue
      if (!set.has(target)) continue
      violations.push({
        file: rel(root, file),
        line: lineAt(text, item.index),
        message: `页面入口 import 了另一个页面入口：${item.spec} -> ${rel(root, target)}`
      })
    }
  }
  return violations
}

/**
 * 跨积木相对 import：features/<id>/ 下所有源文件（跳过测试文件）不得相对 import
 * 另一启用中积木 features/<other>/（other ≠ id）的文件。
 * 共享代码上移 app/ ui/ lib/；宿主装配走 panel/slot。
 * 只拦相对导入并实际解析落点；落在 features 目录之外（app / ui / lib / shared）不算违规。
 */
function collectCrossFeatureImportViolations(root) {
  const features = listFeatureDirs(root)
  if (features.length === 0) return []
  const featuresRoot = path.join(root, 'src', 'renderer', 'src', 'features')
  const violations = []
  for (const feature of features) {
    const files = walk(feature.dir).filter((file) => !isTestFile(file))
    for (const file of files) {
      const text = read(file)
      for (const item of extractImports(text)) {
        const target = resolveImport(file, item.spec)
        if (!target) continue
        const relTarget = path.relative(featuresRoot, target)
        if (!relTarget || relTarget.startsWith('..') || path.isAbsolute(relTarget)) continue
        const ownerId = relTarget.split(path.sep)[0]
        if (!ownerId || ownerId === feature.id) continue
        if (!features.some((other) => other.id === ownerId)) continue
        violations.push({
          file: rel(root, file),
          line: lineAt(text, item.index),
          message: `features/${feature.id}/ 相对 import 另一积木 features/${ownerId}/ 的文件：${item.spec} -> ${rel(root, target)}`
        })
      }
    }
  }
  return violations
}

function collectRendererNodeViolations(root) {
  const rendererDir = path.join(root, 'src', 'renderer', 'src')
  const files = walk(rendererDir)
  const violations = []
  const re = /(?:from\s+|require\(\s*)['"](electron(?:\/[^'"]*)?|node:[^'"]+|fs|path|os|child_process|crypto|http|https|stream|util|zlib|events|buffer)['"]/g
  for (const file of files) {
    const text = read(file)
    let match
    while ((match = re.exec(text)) !== null) {
      violations.push({
        file: rel(root, file),
        line: lineAt(text, match.index),
        message: `渲染层引用了 Node / Electron 模块：${match[1]}`
      })
    }
    if (/\bwindow\.require\s*\(|\bglobal\.require\s*\(/.test(text)) {
      violations.push({
        file: rel(root, file),
        line: lineAt(text, text.search(/\bwindow\.require\s*\(|\bglobal\.require\s*\(/)),
        message: '渲染层出现 require() 桥'
      })
    }
  }
  return violations
}

function contractChannels(root) {
  const contract = path.join(root, 'src', 'shared', 'ipc-contract.ts')
  const channels = new Set()
  if (!fs.existsSync(contract)) return channels
  const text = read(contract)
  const re = /['"]([a-z][a-z0-9-]*:[a-z][a-z0-9-]*)['"]/g
  let match
  while ((match = re.exec(text)) !== null) channels.add(match[1])
  return channels
}

function collectBareIpcViolations(root) {
  const channels = contractChannels(root)
  const roots = [path.join(root, 'src', 'main'), path.join(root, 'src', 'preload'), path.join(root, 'src', 'renderer')]
  const files = roots.flatMap((dir) => walk(dir))
  const callPatterns = [
    /ipcMain\.(?:handle|on|once)\(\s*['"]([^'"]+)['"]/g,
    /ipcRenderer\.(?:invoke|send|on|once|removeListener)\(\s*['"]([^'"]+)['"]/g,
    /webContents\.send\(\s*['"]([^'"]+)['"]/g,
    /subscribeRaw(?:<[^>\n]*>)?\(\s*['"]([^'"]+)['"]/g
  ]
  const violations = []
  for (const file of files) {
    const text = read(file)
    for (const re of callPatterns) {
      re.lastIndex = 0
      let match
      while ((match = re.exec(text)) !== null) {
        const channel = match[1]
        if (!/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(channel)) continue
        if (channel.startsWith('win:')) continue // 由 window-contract 规则单独校验
        if (channels.has(channel)) continue
        violations.push({
          file: rel(root, file),
          line: lineAt(text, match.index),
          message: `裸 IPC 通道 "${channel}" 未在 src/shared/ipc-contract.ts 声明`
        })
      }
    }
  }
  return violations
}

function sameStringSet(left, right) {
  const a = [...left].sort()
  const b = [...right].sort()
  return a.length === b.length && a.every((item, index) => item === b[index])
}

function interfaceMethods(text, name) {
  const match = text.match(new RegExp(`export\\s+interface\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`))
  if (!match) return null
  const methods = []
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/)
    if (item) methods.push(item[1])
  }
  return methods
}

function objectMethodNames(text, pattern) {
  const match = text.match(pattern)
  if (!match) return null
  const methods = []
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s*([A-Za-z_$][\w$]*)\s*:/)
    if (item) methods.push(item[1])
  }
  return methods
}

/**
 * 窗口控制契约：只认 WinControlsApi + winControls 暴露块 + 四个 win: 通道。
 * 项目没有窗口控制源时规则不适用（门禁夹具可以只放单一规则的素材）。
 */
function collectWindowContractViolations(root) {
  // 契约拆分后 WinControlsApi 位于 src/shared/contracts/ipc-api.ts；旧夹具仍可用 types.ts。
  const legacyTypesFile = path.join(root, 'src', 'shared', 'types.ts')
  const typesFile =
    [path.join(root, 'src', 'shared', 'contracts', 'ipc-api.ts'), path.join(root, 'src', 'shared', 'contracts', 'app.ts')].find(
      (candidate) => fs.existsSync(candidate)
    ) ?? legacyTypesFile
  const contractFile = path.join(root, 'src', 'shared', 'window-contract.ts')
  const preloadFile = path.join(root, 'src', 'preload', 'index.ts')
  const mainFile = path.join(root, 'src', 'main', 'index.ts')
  const hasContract = fs.existsSync(contractFile)
  const used = new Set()
  // 正式契约存在时，通道字面量只认 contract 文件；否则退回旧口径扫 main/preload。
  for (const file of hasContract ? [contractFile] : [mainFile, preloadFile]) {
    if (!fs.existsSync(file)) continue
    const text = read(file)
    for (const match of text.matchAll(/['"](win:[A-Za-z0-9-]+)['"]/g)) used.add(match[1])
  }
  const applicable =
    hasContract || fs.existsSync(typesFile) || fs.existsSync(preloadFile) || used.size > 0
  if (!applicable) return []

  const violations = []
  const push = (file, message) => violations.push({ file: rel(root, file), line: 1, message })

  if (hasContract) {
    for (const file of [mainFile, preloadFile]) {
      if (!fs.existsSync(file)) continue
      if (/['"]win:[A-Za-z0-9-]+['"]/.test(read(file))) {
        push(file, '窗口通道字面量必须集中在 src/shared/window-contract.ts')
      }
    }
  }

  if (!fs.existsSync(typesFile)) {
    push(typesFile, '缺少 WinControlsApi 契约源 src/shared/contracts/ipc-api.ts（旧布局为 src/shared/types.ts）')
  } else {
    const methods = interfaceMethods(read(typesFile), 'WinControlsApi')
    if (!methods) push(typesFile, '未找到 export interface WinControlsApi')
    else if (!sameStringSet(methods, WINDOW_CONTRACT.methods)) {
      push(
        typesFile,
        `WinControlsApi 方法集 ${JSON.stringify(methods)} 与窗口契约 ${JSON.stringify(WINDOW_CONTRACT.methods)} 不一致`
      )
    }
  }

  if (fs.existsSync(preloadFile)) {
    const text = read(preloadFile)
    const methods = objectMethodNames(text, /const\s+winControls\s*:\s*WinControlsApi\s*=\s*\{([\s\S]*?)\n\}/)
    if (!methods) push(preloadFile, '未找到 const winControls: WinControlsApi 暴露块')
    else if (!sameStringSet(methods, WINDOW_CONTRACT.methods)) {
      push(
        preloadFile,
        `winControls 暴露方法 ${JSON.stringify(methods)} 与窗口契约 ${JSON.stringify(WINDOW_CONTRACT.methods)} 不一致`
      )
    }
  } else if (used.size > 0) {
    push(preloadFile, '存在 win: 通道但没有 preload 窗口控制桥')
  }

  const expected = new Set(WINDOW_CONTRACT.channels)
  for (const channel of used) {
    if (!expected.has(channel)) push(mainFile, `窗口通道 "${channel}" 不在 window-contract 内`)
  }
  for (const channel of expected) {
    if (!used.has(channel)) push(mainFile, `缺少窗口通道 "${channel}"`)
  }
  return violations
}

function collectMissingManifestViolations(root) {
  const violations = []
  for (const feature of listFeatureDirs(root)) {
    const manifest = path.join(feature.dir, 'feature.json')
    if (!fs.existsSync(manifest)) {
      violations.push({
        file: rel(root, feature.dir),
        line: 1,
        message: `features/${feature.id}/ 缺少 feature.json`
      })
    }
  }
  return violations
}

function isServiceEntry(item) {
  if (typeof item === 'string') return item.trim().length > 0
  if (!isRecord(item)) return false
  if (typeof item.id !== 'string' || !/^[a-z][a-z0-9-]*(\.[A-Za-z][A-Za-z0-9-]*)+$/.test(item.id.trim())) {
    return false
  }
  if (
    item.channel !== undefined &&
    (typeof item.channel !== 'string' || !/^[a-z][A-Za-z0-9-]*:[a-z][A-Za-z0-9-]*$/.test(item.channel))
  ) {
    return false
  }
  if (item.optional !== undefined && typeof item.optional !== 'boolean') return false
  if (
    item.purpose !== undefined &&
    (typeof item.purpose !== 'string' || !item.purpose.trim() || item.purpose.length > 120)
  ) {
    return false
  }
  return true
}

function validateManifest(raw, dirName) {
  const errors = []
  if (!isRecord(raw)) return ['feature.json 顶层必须是对象']
  if (typeof raw.id !== 'string' || !raw.id.trim()) errors.push('缺少 id')
  else if (raw.id !== dirName) errors.push(`id "${raw.id}" 必须与目录名 "${dirName}" 一致`)
  if (typeof raw.title !== 'string' || !raw.title.trim()) errors.push('缺少 title')
  if (typeof raw.order !== 'number' || !Number.isFinite(raw.order) || raw.order < 0 || raw.order > 9999) {
    errors.push('缺少 order，或 order 不是 0–9999 之间的数字')
  }
  if (typeof raw.icon !== 'string' || !raw.icon.trim()) errors.push('缺少 icon')
  if (raw.nav === undefined) errors.push('缺少 nav（不显示写 false）')
  else if (typeof raw.nav !== 'boolean' && !isRecord(raw.nav)) errors.push('nav 必须是布尔值或对象')
  if (raw.services === undefined) errors.push('缺少 services（无依赖时写 []）')
  else if (!Array.isArray(raw.services) || !raw.services.every(isServiceEntry)) {
    errors.push('services 必须是数组，元素为服务 id 字符串或 { id, channel?, optional?, purpose? } 对象（无依赖时写 []）')
  }
  if (raw.default !== undefined && typeof raw.default !== 'boolean') {
    errors.push('default 必须是布尔值')
  }
  if (raw.settings === undefined) errors.push('缺少 settings（无配置时写 []）')
  else if (!Array.isArray(raw.settings) || !raw.settings.every((item) => typeof item === 'string' && item.trim())) {
    errors.push('settings 必须是非空字符串数组（无配置时写 []）')
  }
  if (raw.ui === undefined) errors.push('缺少 ui（至少写 { "entry": "./page.tsx" }）')
  else if (!isRecord(raw.ui)) errors.push('ui 必须是对象')
  else if (typeof raw.ui.entry !== 'string' || !/^\.\/(?:[A-Za-z0-9_-]+\/)*page\.tsx$/.test(raw.ui.entry)) {
    errors.push('ui.entry 必须是以 ./ 开头、以 .tsx 结尾的 page.tsx 相对路径')
  }
  if (raw.panel !== undefined) {
    if (!isRecord(raw.panel)) {
      errors.push('panel 必须是对象')
    } else {
      const panel = raw.panel
      if (typeof panel.host !== 'string' || !panel.host.trim()) errors.push('panel.host 缺失')
      else if (!/^[a-z][a-z0-9-]{0,31}$/.test(panel.host)) {
        errors.push(`panel.host "${panel.host}" 不符合 1–32 位小写字母/数字/连字符规则`)
      }
      if (typeof panel.slot !== 'string' || !panel.slot.trim()) errors.push('panel.slot 缺失')
      else if (!/^[a-z][a-z0-9-]{0,31}$/.test(panel.slot)) {
        errors.push(`panel.slot "${panel.slot}" 不符合 1–32 位小写字母/数字/连字符规则`)
      }
      if (
        typeof panel.order !== 'number' ||
        !Number.isFinite(panel.order) ||
        panel.order < 0 ||
        panel.order > 9999
      ) {
        errors.push('panel.order 缺失，或 order 不是 0–9999 之间的数字')
      }
      if (typeof panel.label !== 'string' || !panel.label.trim()) errors.push('panel.label 缺失')
      else if (panel.label.length > 12) errors.push('panel.label 必须是 1–12 个字符的字符串')
      if (
        panel.description !== undefined &&
        (typeof panel.description !== 'string' || panel.description.length > 120)
      ) {
        errors.push('panel.description 必须是不超过 120 字的字符串')
      }
      if (typeof panel.host === 'string' && panel.host === raw.id) {
        errors.push('panel.host 不能等于积木自身 id')
      }
    }
    const navVisible =
      raw.nav === undefined || (raw.nav !== false && !(isRecord(raw.nav) && raw.nav.show === false))
    if (navVisible) errors.push('声明 panel 的积木必须 nav: false 或 { "show": false }')
    if (raw.default === true) errors.push('声明 panel 的积木不得设 default: true')
  }
  return errors
}

/**
 * panel 注册表级校验（ADR §8.1 规则 2/3，跨清单，单条 validateManifest 看不到）：
 * - host 必须是同注册表内已存在的可见积木 id（nav 未隐藏）；
 * - host + slot 全局唯一，冲突时报后注册者（与注册表运行时口径一致：order 升序、id 字典序）。
 * 只对自身清单有效的 panel 声明做判定；坏清单由逐条校验负责。
 */
function navVisibleOf(raw) {
  if (!isRecord(raw)) return true
  if (raw.nav === undefined) return true
  if (raw.nav === false) return false
  if (isRecord(raw.nav)) return raw.nav.show !== false
  return true
}

function collectPanelSlotViolations(root, parsed) {
  const valid = parsed.filter(
    (item) => item.errors.length === 0 && isRecord(item.raw) && isRecord(item.raw.panel)
  )
  if (valid.length === 0) return []
  const knownIds = new Set(parsed.filter((item) => item.errors.length === 0).map((item) => item.id))
  const byId = new Map(parsed.filter((item) => item.errors.length === 0).map((item) => [item.id, item]))
  const violations = []
  const claimed = new Map()
  for (const item of [...valid].sort((a, b) => a.raw.order - b.raw.order || a.id.localeCompare(b.id))) {
    const panel = item.raw.panel
    if (!knownIds.has(panel.host)) {
      violations.push({
        file: rel(root, item.manifest),
        line: 1,
        message: `panel.host "${panel.host}" 不是注册表内已存在的积木 id`
      })
      continue
    }
    if (!navVisibleOf(byId.get(panel.host).raw)) {
      violations.push({
        file: rel(root, item.manifest),
        line: 1,
        message: `panel.host "${panel.host}" 不是注册表内的可见积木（nav 必须显示）`
      })
      continue
    }
    const slotKey = `${panel.host}:${panel.slot}`
    const occupant = claimed.get(slotKey)
    if (occupant) {
      violations.push({
        file: rel(root, item.manifest),
        line: 1,
        message: `panel 槽位 "${slotKey}" 已被积木 "${occupant}" 声明；后注册者 "${item.id}" 冲突`
      })
      continue
    }
    claimed.set(slotKey, item.id)
  }
  return violations
}

function collectInvalidManifestViolations(root) {
  const violations = []
  const parsed = []
  for (const feature of listFeatureDirs(root)) {
    const manifest = path.join(feature.dir, 'feature.json')
    if (!fs.existsSync(manifest)) continue
    let raw
    try {
      raw = JSON.parse(read(manifest))
    } catch (error) {
      violations.push({
        file: rel(root, manifest),
        line: 1,
        message: `feature.json 不是有效 JSON：${error.message}`
      })
      continue
    }
    const errors = validateManifest(raw, feature.id)
    parsed.push({ id: feature.id, manifest, raw, errors })
    if (errors.length > 0) {
      violations.push({
        file: rel(root, manifest),
        line: 1,
        message: errors.join('；')
      })
    }
  }
  violations.push(...collectPanelSlotViolations(root, parsed))
  return violations
}

/**
 * 宿主服务方法 → 服务 id / 通道。
 *
 * 只登记「跨功能服务」：status / info / dialog / settings。
 * subtitle:probe、config:get、ffmpeg:check 等属于旧功能自己的通道，
 * 不是 feature.json.services 要声明的跨功能服务；library 的 probe 复用
 * 旧通道，因此不在此表内。
 */
const HOST_SERVICE_METHODS = {
  statusGet: { id: 'status.get', channel: 'status:get' },
  infoProbe: { id: 'info.probe', channel: 'info:probe' },
  pickMedia: { id: 'dialog.pickMedia', channel: 'dialog:pickMedia' },
  settingsGet: { id: 'settings.get', channel: 'settings:get' },
  settingsPatch: { id: 'settings.patch', channel: 'settings:patch' },
  settingsTest: { id: 'settings.test', channel: 'settings:test' },
  pickDirectory: { id: 'settings.pickDirectory', channel: 'settings:pickDirectory' }
}

function declaredServices(raw) {
  const ids = new Set()
  const channels = new Set()
  if (!isRecord(raw) || !Array.isArray(raw.services)) return { ids, channels }
  for (const item of raw.services) {
    if (typeof item === 'string') {
      ids.add(item.trim())
      continue
    }
    if (!isRecord(item) || typeof item.id !== 'string') continue
    ids.add(item.id.trim())
    if (typeof item.channel === 'string' && item.channel.trim()) channels.add(item.channel.trim())
  }
  return { ids, channels }
}

/**
 * 找出积木源码里「明确使用」的宿主服务：
 * - 服务路由表：{ id: 'status.get', channel: 'status:get', method: 'statusGet' }
 *   或早期的 preferred: { method: 'statusGet', channel: 'status:get' }；
 * - 直接属性访问 / 可选链：api.statusGet、candidate?.settingsGet、bridge.pickMedia。
 *
 * 刻意不把独立的 method 字符串当成声明依据：只有出现在路由对象 method: 里，
 * 或页面直接属性访问时才算「使用」，避免注释 / 降级文案误报。
 */
function hostServiceUsage(text) {
  const usage = new Map()

  function remember(method, index) {
    const service = HOST_SERVICE_METHODS[method]
    if (!service) return
    if (!usage.has(service.id)) usage.set(service.id, { ...service, method, index })
  }

  const routeRe = /\bmethod\s*:\s*['"]([A-Za-z0-9_]+)['"]/g
  let match
  while ((match = routeRe.exec(text)) !== null) remember(match[1], match.index)

  const preferredRe = /preferred\s*:\s*\{[^}]*?method\s*:\s*['"]([A-Za-z0-9_]+)['"]/gs
  while ((match = preferredRe.exec(text)) !== null) remember(match[1], match.index)

  const accessRe = new RegExp(
    `(?:\\?\\.|\\.)\\s*(${Object.keys(HOST_SERVICE_METHODS).join('|')})\\b`,
    'g'
  )
  while ((match = accessRe.exec(text)) !== null) remember(match[1], match.index)

  return [...usage.values()]
}

function collectManifestServiceViolations(root) {
  const violations = []
  for (const feature of listFeatureDirs(root)) {
    const manifestPath = path.join(feature.dir, 'feature.json')
    if (!fs.existsSync(manifestPath)) continue
    let raw
    try {
      raw = JSON.parse(read(manifestPath))
    } catch {
      continue // invalid-feature-json 负责报告坏 JSON，避免一条坏清单报两条
    }
    if (validateManifest(raw, feature.id).length > 0) continue

    const declared = declaredServices(raw)
    const files = walk(feature.dir).filter((file) => !isTestFile(file))
    for (const file of files) {
      const text = read(file)
      for (const usage of hostServiceUsage(text)) {
        if (declared.ids.has(usage.id) || declared.channels.has(usage.channel)) continue
        violations.push({
          file: rel(root, file),
          line: lineAt(text, usage.index),
          message:
            `使用了宿主服务 "${usage.id}"（方法 ${usage.method} / 通道 ${usage.channel}），` +
            `但 features/${feature.id}/feature.json 的 services 未声明；` +
            `请补 {"id":"${usage.id}","channel":"${usage.channel}"}。`
        })
      }
    }
  }
  return violations
}

function collectLargePageViolations(root) {
  const violations = []
  for (const file of listPageEntries(root)) {
    const lines = countLines(read(file))
    if (lines > MAX_PAGE_LINES) {
      violations.push({
        file: rel(root, file),
        line: MAX_PAGE_LINES + 1,
        message: `页面入口 ${lines} 行，超过 ${MAX_PAGE_LINES} 行上限`
      })
    }
  }
  return violations
}

function pageLayerFiles(root) {
  const files = []
  const pagesDir = path.join(root, 'src', 'renderer', 'src', 'pages')
  if (fs.existsSync(pagesDir)) files.push(...walk(pagesDir))
  for (const feature of listFeatureDirs(root)) {
    const page = path.join(feature.dir, 'page.tsx')
    if (fs.existsSync(page)) files.push(page)
    const componentsDir = path.join(feature.dir, 'components')
    if (fs.existsSync(componentsDir)) files.push(...walk(componentsDir))
  }
  return [...new Set(files.map((file) => path.resolve(file)))]
}

function collectBridgeBypassViolations(root) {
  const violations = []
  const re = /\bwindow\.(api|filePath)\b/g
  for (const file of pageLayerFiles(root)) {
    const text = read(file)
    let match
    while ((match = re.exec(text)) !== null) {
      violations.push({
        file: rel(root, file),
        line: lineAt(text, match.index),
        message: `页面层直接访问 window.${match[1]}；应经 features/<id>/api.ts`
      })
    }
  }
  return violations
}

/**
 * 设置双写：设置只允许一条写回路径
 * ConfigPatch → config:set → services/config.ts。
 * 任何 Python ai_config.json 第二源、设置积木直写文件 / 直连 config:set、
 * 或主进程第二处 config.json 写入点都算红灯。
 */
function collectSettingsDualWriteViolations(root) {
  const violations = []
  const writeSinkRe =
    /(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|renameSync|rename|copyFileSync|copyFile|truncateSync)\s*\(/

  for (const file of walk(path.join(root, 'src'))) {
    if (isTestFile(file)) continue
    const text = read(file)
    const lines = text.split(/\r?\n/)
    const aiVars = new Set()
    for (const line of lines) {
      const match = line.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^\n]*ai_config\.json/)
      if (match) aiVars.add(match[1])
    }

    lines.forEach((line, index) => {
      // 只有「路径字面量 + 同一行写动作」才算第二写目标；
      // 一次性迁移读取 ai_config.json 不是第二配置源。
      if (line.includes('ai_config.json') && writeSinkRe.test(line)) {
        violations.push({
          file: rel(root, file),
          line: index + 1,
          message: '把 Python ai_config.json 当第二写目标；TS 侧只允许 config.json / config.local.json 单一路由'
        })
        return
      }
      if (!aiVars.size || !writeSinkRe.test(line)) return
      for (const name of aiVars) {
        if (!new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(line)) continue
        violations.push({
          file: rel(root, file),
          line: index + 1,
          message: `把 ai_config.json 路径变量 ${name} 交给写动作，形成第二写目标`
        })
        break
      }
    })
  }

  const settingsDir = path.join(root, 'src', 'renderer', 'src', 'features', 'settings')
  const patterns = [
    {
      re: /(?:from\s+|require\(\s*)['"](?:node:)?(?:fs|electron|child_process|ipcRenderer)['"]/g,
      message: '设置积木直接引用文件 / Electron / 进程模块，绕过 config.save 单一路由'
    },
    { re: /\bipcRenderer\b|\bipcMain\b/g, message: '设置积木出现裸 IPC，绕过 config.save 单一路由' },
    { re: /\.configSet\s*\(/g, message: '设置积木直连 config:set，绕过 config.save 单一路由' },
    {
      re: /\.(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\s*\(/g,
      message: '设置积木直接写文件，形成第二条写回路径'
    }
  ]
  for (const file of walk(settingsDir)) {
    const text = read(file)
    for (const pattern of patterns) {
      pattern.re.lastIndex = 0
      let match
      while ((match = pattern.re.exec(text)) !== null) {
        violations.push({
          file: rel(root, file),
          line: lineAt(text, match.index),
          message: pattern.message
        })
      }
    }
  }

  const allowedWriter = path.resolve(path.join(root, 'src', 'main', 'services', 'config.ts'))
  const writerRoots = [path.join(root, 'src', 'main'), path.join(root, 'src', 'preload')]
  for (const file of writerRoots.flatMap((dir) => walk(dir))) {
    if (path.resolve(file) === allowedWriter) continue
    const text = read(file)
    const lines = text.split(/\r?\n/)
    const configVars = new Set()
    for (const line of lines) {
      const match = line.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^\n]*config(?:\.local)?\.json/)
      if (match) configVars.add(match[1])
    }
    lines.forEach((line, index) => {
      const direct = /(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\s*\([^)\n]*['"][^'"]*config(?:\.local)?\.json['"]/.test(line)
      let viaVariable = false
      if (configVars.size && writeSinkRe.test(line)) {
        for (const name of configVars) {
          if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(line)) {
            viaVariable = true
            break
          }
        }
      }
      if (!direct && !viaVariable) return
      violations.push({
        file: rel(root, file),
        line: index + 1,
        message: '出现第二个设置配置文件写入点；只允许 services/config.ts 写 config.json'
      })
    })
  }

  return violations
}

/**
 * calib 双写：calib 六字段只允许 settings:patch。
 * config:set / updateConfig / config.calib 直写都算第二写回路径。
 */
function collectCalibDualWriteViolations(root) {
  const targets = [
    path.join(root, 'src', 'main'),
    path.join(root, 'src', 'preload'),
    path.join(root, 'src', 'renderer', 'src', 'features', 'settings')
  ]
  const violations = []
  for (const file of targets.flatMap((target) => walk(target))) {
    if (isTestFile(file)) continue
    const text = read(file)
    const callRe = /\b(?:configSet|updateConfig|resetConfig|saveConfig)\s*\(([\s\S]{0,800}?)\)/g
    let match
    while ((match = callRe.exec(text)) !== null) {
      if (!/\bcalib\s*:/.test(match[1])) continue
      violations.push({
        file: rel(root, file),
        line: lineAt(text, match.index),
        message: 'calib 通过 config 写回路径保存；应走 settings:patch → Python settings'
      })
    }
    const assignRe = /\b(?:config|patch)\s*\.\s*calib\s*=/g
    while ((match = assignRe.exec(text)) !== null) {
      violations.push({
        file: rel(root, file),
        line: lineAt(text, match.index),
        message: '直接写 config.calib；calib 六字段归 settings:patch 所有'
      })
    }
  }
  return violations
}

/**
 * 字幕引擎回流：IPC / preload / 渲染层不得 import 旧 TS 引擎。
 * I3 起旧引擎文件已退役；规则同时把术语表装载器（calib-data / calib-terms）
 * 纳入回流面，防止第二套校准数据源复活。
 */
function collectSubtitleEngineBypassViolations(root) {
  const roots = [
    path.join(root, 'src', 'main', 'ipc'),
    path.join(root, 'src', 'preload'),
    path.join(root, 'src', 'renderer', 'src', 'features', 'subtitle'),
    path.join(root, 'src', 'main', 'services', 'subtitle-python.ts')
  ]
  const files = []
  for (const target of roots) {
    if (!fs.existsSync(target)) continue
    if (fs.statSync(target).isDirectory()) files.push(...walk(target))
    else if (SOURCE_EXTS.has(path.extname(target))) files.push(target)
  }
  const engineRe =
    /(?:from\s+|require\(\s*)['"](?:[^'"]*\/)?(?:services\/)?(?:calibrate|translate|transcribe|calib-ai|calib-data)['"]|\b(?:processBuffer|runCalibrate|translateCues|transcribeFile|calibrateAiSrt|modeAssets|uiModes)\b|\bcalib-terms(?:\.json)?\b/g
  const violations = []
  for (const file of files) {
    if (isTestFile(file)) continue
    const text = read(file)
    let match
    while ((match = engineRe.exec(text)) !== null) {
      violations.push({
        file: rel(root, file),
        line: lineAt(text, match.index),
        message: `字幕通道重新引用旧 TS 引擎：${match[0].replace(/\s+/g, ' ').slice(0, 80)}`
      })
    }
  }
  return violations
}

/**
 * 密钥泄漏：设置积木、设置服务与设置 IPC 里，密钥值进入
 * argv / 返回值 / stdout / stderr / 异常消息 / 日志 都算红灯。
 * stdin 是设计允许的唯一密钥传输通道，不在此规则中判红。
 * 只做「明显的值传递」检测，不猜测业务语义。
 */
function collectSettingsSecretLeakViolations(root) {
  const targets = [
    path.join(root, 'src', 'renderer', 'src', 'features', 'settings'),
    path.join(root, 'src', 'main', 'services', 'settings.ts'),
    path.join(root, 'src', 'main', 'ipc', 'features', 'settings.ts'),
    path.join(root, 'src', 'main', 'services', 'config.ts'),
    path.join(root, 'src', 'main', 'ipc', 'features', 'config.ts')
  ]
  const files = []
  for (const target of targets) {
    if (!fs.existsSync(target)) continue
    if (fs.statSync(target).isDirectory()) files.push(...walk(target))
    else if (SOURCE_EXTS.has(path.extname(target))) files.push(target)
  }

  const secretExpr =
    /\b(?:rawSecret|secretValue|apiKey|deeplKey|aiKey|asrKey)\b|\b[A-Za-z0-9_$.[\]'"]+\.(?:key|secret|token|password)\b/i
  const sinks = [
    { re: /console\.(?:log|info|warn|error|debug)\s*\(/, message: '密钥进入 console 日志' },
    { re: /(?:process\.stdout|process\.stderr)\.write\s*\(/, message: '密钥进入 stdout / stderr' },
    { re: /(?:appendFile|writeFile|createWriteStream)[A-Za-z]*\s*\(.*(?:log|Log)/, message: '密钥进入日志文件' },
    { re: /(?:throw\s+new\s+\w*Error|reject\s*\(\s*new\s+\w*Error)/, message: '密钥进入异常消息' },
    { re: /process\.argv(?:\s*\[[^\]]*\])?(?:\s*\.\s*\w+)?/, message: '密钥进入 argv' },
    {
      re: /(?:execFile|execFileSync|exec|execSync|spawn|spawnSync)\s*\(/,
      message: '密钥进入子进程 argv'
    }
  ]

  const violations = []
  for (const file of [...new Set(files)]) {
    const text = read(file)
    text.split(/\r?\n/).forEach((line, index) => {
      if (!secretExpr.test(line)) return
      for (const sink of sinks) {
        if (!sink.re.test(line)) continue
        violations.push({
          file: rel(root, file),
          line: index + 1,
          message: sink.message + '；输出前必须先过 redactSettings'
        })
      }
    })
  }
  return violations
}

function runGate(root = DEFAULT_ROOT) {
  root = sourceRootOf(path.resolve(root))
  const sourceRoot = path.join(root, 'src')
  if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) {
    throw new Error(`扫描根无效：${sourceRoot} 不存在（检查 --root 或 apps/desktop/src 布局）`)
  }
  const scannable = walk(sourceRoot)
  if (scannable.length === 0) {
    throw new Error(`扫描根无源文件：${sourceRoot}（路径错会导致 0 违规假绿，已拒绝）`)
  }
  const collectors = {
    'sibling-page-import': collectPageEntries,
    'renderer-node-electron': collectRendererNodeViolations,
    'bare-ipc': collectBareIpcViolations,
    'window-contract': collectWindowContractViolations,
    'missing-feature-json': collectMissingManifestViolations,
    'invalid-feature-json': collectInvalidManifestViolations,
    'manifest-service-undeclared': collectManifestServiceViolations,
    'page-too-large': collectLargePageViolations,
    'page-bridge-bypass': collectBridgeBypassViolations,
    'settings-dual-write': collectSettingsDualWriteViolations,
    'calib-dual-write': collectCalibDualWriteViolations,
    'subtitle-engine-bypass': collectSubtitleEngineBypassViolations,
    'settings-secret-leak': collectSettingsSecretLeakViolations,
    'cross-feature-import': collectCrossFeatureImportViolations
  }
  const rules = RULES.map((rule) => {
    const violations = collectors[rule.id](root)
    return { ...rule, count: violations.length, violations }
  })
  const total = rules.reduce((sum, rule) => sum + rule.count, 0)
  const files = new Set(rules.flatMap((rule) => rule.violations.map((v) => v.file)))
  return { root, rules, totals: { violations: total, files: files.size, scanned: scannable.length } }
}

function printText(result) {
  for (const rule of result.rules) {
    const status = rule.count > 0 ? 'FAIL' : 'PASS'
    console.log(`[${status}] ${rule.id} (${rule.title}) = ${rule.count}`)
    for (const violation of rule.violations) {
      console.log(`  ${violation.file}:${violation.line} ${violation.message}`)
    }
    if (rule.count === 0) console.log(`  ${rule.hint}`)
  }
  console.log(`TOTAL: ${result.totals.violations} violations in ${result.totals.files} files (scanned ${result.totals.scanned})`)
}

const CASES = [
  { name: 'good', expect: [] },
  { name: 'sibling-page-import', expect: ['sibling-page-import'] },
  { name: 'renderer-node-electron', expect: ['renderer-node-electron'] },
  { name: 'bare-ipc', expect: ['bare-ipc'] },
  { name: 'window-contract-good', expect: [] },
  { name: 'window-contract-bad', expect: ['window-contract'] },
  { name: 'missing-feature-json', expect: ['missing-feature-json'] },
  { name: 'invalid-feature-json', expect: ['invalid-feature-json'] },
  { name: 'manifest-service-good', expect: [] },
  { name: 'manifest-service-undeclared', expect: ['manifest-service-undeclared'] },
  { name: 'page-too-large', expect: ['page-too-large'] },
  { name: 'page-bridge-bypass', expect: ['page-bridge-bypass'] },
  { name: 'settings-dual-write', expect: ['settings-dual-write'] },
  { name: 'calib-dual-write', expect: ['calib-dual-write'] },
  { name: 'subtitle-engine-bypass', expect: ['subtitle-engine-bypass'] },
  { name: 'settings-secret-leak', expect: ['settings-secret-leak'] },
  { name: 'cross-feature-import', expect: ['cross-feature-import'] }
]

function runSelfTest() {
  let failed = false
  for (const testCase of CASES) {
    const root = path.join(HERE, 'fixtures', testCase.name)
    const result = runGate(root)
    const actual = result.rules
      .filter((rule) => rule.count > 0)
      .map((rule) => rule.id)
      .sort()
    const expected = [...testCase.expect].sort()
    const pass = JSON.stringify(actual) === JSON.stringify(expected)
    if (!pass) failed = true
    console.log(`[${pass ? 'PASS' : 'FAIL'}] fixture ${testCase.name}: expected [${expected.join(', ') || 'none'}], got [${actual.join(', ') || 'none'}]`)
    if (!pass) {
      for (const rule of result.rules.filter((item) => item.count > 0)) {
        for (const violation of rule.violations) {
          console.log(`  - ${rule.id}: ${violation.file}:${violation.line} ${violation.message}`)
        }
      }
    }
  }
  let guardPass = false
  try {
    runGate(path.join(HERE, 'fixtures', '__missing-root__'))
  } catch {
    guardPass = true
  }
  console.log(`[${guardPass ? 'PASS' : 'FAIL'}] guard invalid-root: 路径错误必须抛错，不能静默 0 违规`)
  if (!guardPass) failed = true
  console.log(failed ? 'SELF-TEST FAILED' : 'SELF-TEST PASSED')
  process.exitCode = failed ? 1 : 0
}

function main() {
  const argv = process.argv.slice(2)
  let root = DEFAULT_ROOT
  let json = false
  let selfTest = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--root') root = path.resolve(argv[++i] || DEFAULT_ROOT)
    else if (arg === '--json') json = true
    else if (arg === '--self-test') selfTest = true
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node tools/gates/check-blocks.mjs [--root <工程根>] [--json] | --self-test')
      return
    } else {
      console.error(`未知参数：${arg}`)
      process.exitCode = 2
      return
    }
  }
  if (selfTest) {
    runSelfTest()
    return
  }
  let result
  try {
    result = runGate(root)
  } catch (error) {
    console.error(`[FAIL] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 2
    return
  }
  if (json) console.log(JSON.stringify(result, null, 2))
  else printText(result)
  process.exitCode = result.totals.violations > 0 ? 1 : 0
}

main()
