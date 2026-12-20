/**
 * 运行期插件管理器：扫描 / 文件监听 / 生命周期 / 主进程 handler 分发。
 *
 * 纯 Node 实现，不 import Electron（便于单测）；Electron 绑定在
 * main/ipc/plugin-plane.ts 与 main/plugins/protocol.ts。
 *
 * 目录约定：<pluginsRoot>/<id>/{feature.json, ui/entry.js, main/index.js(可选)}
 * - 修改文件：校验新清单/入口 → 卸载旧版本 → 新 revision 重新加载 → updated；
 * - 新增：加载 → added；目录删除或改名加 _ / . 前缀 → 卸载 → removed；
 * - 200ms 防抖 + 全量对账 + 串行队列，覆盖批量写入 / 原子替换 / 快速连续保存。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  parsePluginManifest,
  type FeatureManifest
} from '../../shared/feature-manifest'
import {
  PLUGIN_ID_PATTERN,
  PLUGIN_OP_PATTERN,
  type PluginChangeEvent,
  type PluginDescriptor
} from '../../shared/plugin-contract'

export interface PluginLogger {
  info(message: string, detail?: unknown): void
  warn(message: string, detail?: unknown): void
  error(message: string, detail?: unknown): void
}

/** 插件主进程 register(ctx) 能拿到的最小上下文：不注入 ipcMain / BrowserWindow。 */
export interface PluginMainContext {
  pluginId: string
  revision: string
  pluginDir: string
  userDataDir: string
  log: {
    info(message: string, detail?: unknown): void
    warn(message: string, detail?: unknown): void
    error(message: string, detail?: unknown): void
  }
}

export type PluginOpHandler = (
  args: unknown,
  ctx: PluginMainContext
) => unknown | Promise<unknown>

export type PluginMainModule = {
  register?: (
    ctx: PluginMainContext
  ) => Record<string, PluginOpHandler> | void | Promise<Record<string, PluginOpHandler> | void>
  unregister?: () => void | Promise<void>
}

export type PluginManagerErrorCode = 'plugin-not-found' | 'unknown-op' | 'handler-error'

export class PluginManagerError extends Error {
  readonly code: PluginManagerErrorCode
  readonly detail: string | null

  constructor(code: PluginManagerErrorCode, message: string, detail: string | null = null) {
    super(message)
    this.name = 'PluginManagerError'
    this.code = code
    this.detail = detail
  }
}

export interface PluginManagerOptions {
  pluginsRoot: string
  userDataDir: string
  /** 文件事件防抖，默认 200ms。 */
  debounceMs?: number
  /** 测试可关闭 fs.watch 并手动调用 reconcile()。 */
  watch?: boolean
  /** 生成 revision 的时间源（测试可注入固定值）。 */
  now?: () => number
  log?: PluginLogger
}

interface LoadedPlugin {
  descriptor: PluginDescriptor
  pluginDir: string
  fingerprint: string
  handlers: Map<string, PluginOpHandler>
  unregister?: () => void | Promise<void>
  ctx: PluginMainContext
}

const DEFAULT_LOGGER: PluginLogger = {
  info: (message, detail) => console.info(message, ...(detail === undefined ? [] : [detail])),
  warn: (message, detail) => console.warn(message, ...(detail === undefined ? [] : [detail])),
  error: (message, detail) => console.error(message, ...(detail === undefined ? [] : [detail]))
}

const IGNORED_FILE_PATTERNS = [/~$/, /\.tmp$/i, /\.swp$/i, /\.swn$/i, /\.tmp\./i, /^\.#/]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function comparablePath(filePath: string): string {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** child 必须等于 parent 或位于 parent 内。 */
export function isPathInside(parent: string, child: string): boolean {
  const parentCmp = comparablePath(parent)
  const childCmp = comparablePath(child)
  if (childCmp === parentCmp) return true
  return childCmp.startsWith(parentCmp + path.sep)
}

function safeRealpath(target: string): string | null {
  try {
    return fs.realpathSync(target)
  } catch {
    return null
  }
}

/** 目标是常规文件，且真实路径仍位于 rootDir 内（防符号链接逃逸）。 */
function isFileInside(rootDir: string, target: string): boolean {
  try {
    const stat = fs.statSync(target)
    if (!stat.isFile()) return false
    const realRoot = safeRealpath(rootDir)
    const realTarget = safeRealpath(target)
    if (!realRoot || !realTarget) return false
    return isPathInside(realRoot, realTarget)
  } catch {
    return false
  }
}

function isIgnoredName(name: string): boolean {
  return IGNORED_FILE_PATTERNS.some((pattern) => pattern.test(name))
}

function listSortedFiles(dir: string, baseDir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (isIgnoredName(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      listSortedFiles(full, baseDir, out)
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).split(path.sep).join('/'))
    }
  }
}

/**
 * 插件内容指纹：feature.json + ui/** + main/** 的相对路径与内容摘要。
 * 忽略临时文件；不扫描插件根目录的其他文件（避免插件运行时写状态导致重载循环）。
 */
export function computePluginFingerprint(pluginDir: string): string | null {
  const manifestPath = path.join(pluginDir, 'feature.json')
  let manifest: Buffer
  try {
    manifest = fs.readFileSync(manifestPath)
  } catch {
    return null
  }
  const hash = crypto.createHash('sha1')
  hash.update('feature.json\0')
  hash.update(manifest)
  for (const sub of ['ui', 'main'] as const) {
    const files: string[] = []
    listSortedFiles(path.join(pluginDir, sub), pluginDir, files)
    for (const rel of files) {
      try {
        hash.update('\0')
        hash.update(rel)
        hash.update('\0')
        hash.update(fs.readFileSync(path.join(pluginDir, rel)))
      } catch {
        // 文件在读取瞬间被替换/删除：跳过，下一次事件会再对账。
      }
    }
  }
  return hash.digest('hex')
}

function purgeRequireCache(rootDir: string): void {
  const rootCmp = comparablePath(rootDir)
  for (const key of Object.keys(require.cache)) {
    if (isPathInside(rootCmp, comparablePath(key))) {
      delete require.cache[key]
    }
  }
}

function pickModuleApi(mod: unknown): Record<string, unknown> {
  if (!isRecord(mod)) return {}
  if (typeof mod.register === 'function' || typeof mod.unregister === 'function') return mod
  if (isRecord(mod.default)) {
    const merged: Record<string, unknown> = { ...mod.default }
    for (const key of ['register', 'unregister'] as const) {
      if (typeof merged[key] !== 'function' && typeof mod[key] === 'function') {
        merged[key] = mod[key]
      }
    }
    return merged
  }
  return mod
}

export class PluginManager {
  private readonly pluginsRoot: string
  private readonly userDataDir: string
  private readonly debounceMs: number
  private readonly watchEnabled: boolean
  private readonly now: () => number
  private readonly log: PluginLogger

  private readonly loaded = new Map<string, LoadedPlugin>()
  private readonly changeListeners = new Set<(event: PluginChangeEvent) => void>()
  private readonly pluginLoggers = new Map<string, PluginMainContext['log']>()

  private chain: Promise<void> = Promise.resolve()
  private watcher: fs.FSWatcher | null = null
  private debounceTimer: NodeJS.Timeout | null = null
  private revisionSequence = 0
  private lastStamp = 0
  private started = false
  private disposed = false

  constructor(options: PluginManagerOptions) {
    this.pluginsRoot = path.resolve(options.pluginsRoot)
    this.userDataDir = path.resolve(options.userDataDir)
    this.debounceMs = options.debounceMs ?? 200
    this.watchEnabled = options.watch !== false
    this.now = options.now ?? Date.now
    this.log = options.log ?? DEFAULT_LOGGER
  }

  get rootDir(): string {
    return this.pluginsRoot
  }

  /** 启动：确保目录存在 → 初始全量对账 → 开启递归监听。 */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    try {
      fs.mkdirSync(this.pluginsRoot, { recursive: true })
    } catch (error) {
      this.log.warn(`[plugins] 创建插件目录失败：${this.pluginsRoot}`, errorMessage(error))
      return
    }
    await this.reconcile()
    if (this.watchEnabled && !this.disposed) this.startWatcher()
  }

  /** 监听变化回调（plugin-plane 用它向渲染层广播）。 */
  setChangeListener(listener: ((event: PluginChangeEvent) => void) | null): void {
    this.changeListeners.clear()
    if (listener) this.changeListeners.add(listener)
  }

  addChangeListener(listener: (event: PluginChangeEvent) => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  /** 当前已加载插件清单（稳定排序，返回浅拷贝）。 */
  list(): PluginDescriptor[] {
    return [...this.loaded.values()]
      .map((item) => this.cloneDescriptor(item.descriptor))
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  isLoaded(pluginId: string): boolean {
    return this.loaded.has(pluginId)
  }

  /** 调用插件主进程 handler；未加载 / op 不存在 / handler 异常抛 PluginManagerError。 */
  async invoke(pluginId: string, op: string, args: unknown): Promise<unknown> {
    const plugin = this.loaded.get(pluginId)
    if (!plugin) {
      throw new PluginManagerError('plugin-not-found', `插件 "${pluginId}" 未注册或已停用`)
    }
    const handler = plugin.handlers.get(op)
    if (!handler) {
      throw new PluginManagerError('unknown-op', `插件 "${pluginId}" 没有注册操作 "${op}"`)
    }
    try {
      return await handler(args, plugin.ctx)
    } catch (error) {
      throw new PluginManagerError(
        'handler-error',
        `插件 "${pluginId}" 的操作 "${op}" 执行失败：${errorMessage(error)}`,
        errorMessage(error)
      )
    }
  }

  /** 立即执行一次全量对账（测试 / 手动刷新用），与文件监听走同一串行队列。 */
  reconcile(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    return this.enqueue(() => this.reconcileOnce())
  }

  /** 关闭监听并卸载全部插件（退出收口，不广播 removed）。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        /* ignore */
      }
      this.watcher = null
    }
    await this.enqueue(async () => {
      for (const id of [...this.loaded.keys()]) {
        const plugin = this.loaded.get(id)
        if (!plugin) continue
        this.loaded.delete(id)
        await this.teardown(plugin)
      }
    })
    this.changeListeners.clear()
    this.pluginLoggers.clear()
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task)
    this.chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private nextRevision(): string {
    this.revisionSequence += 1
    this.lastStamp = Math.max(this.lastStamp, this.now())
    return `${this.lastStamp.toString(36)}-${this.revisionSequence.toString(36)}`
  }

  private cloneDescriptor(descriptor: PluginDescriptor): PluginDescriptor {
    return {
      ...descriptor,
      manifest: { ...descriptor.manifest },
      ops: [...descriptor.ops]
    }
  }

  private emit(event: PluginChangeEvent): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener(event)
      } catch (error) {
        this.log.warn('[plugins] 变更监听器抛错', errorMessage(error))
      }
    }
  }

  private startWatcher(): void {
    try {
      this.watcher = fs.watch(
        this.pluginsRoot,
        { recursive: true },
        (_eventType, filename) => {
          const name = filename === null ? '' : filename.toString()
          const base = name.split(/[\\/]/).filter(Boolean).pop() ?? ''
          if (base && isIgnoredName(base)) return
          this.scheduleReconcile()
        }
      )
      this.watcher.on('error', (error) => {
        this.log.warn(`[plugins] 插件目录监听异常：${errorMessage(error)}`)
      })
    } catch (error) {
      // 平台不支持 recursive 时至少监听根目录的增删改名。
      this.log.warn('[plugins] 递归监听不可用，降级为根目录监听：', errorMessage(error))
      try {
        this.watcher = fs.watch(this.pluginsRoot, () => this.scheduleReconcile())
        this.watcher.on('error', (watchError) => {
          this.log.warn(`[plugins] 插件根目录监听异常：${errorMessage(watchError)}`)
        })
      } catch (fallbackError) {
        this.log.warn('[plugins] 插件目录监听启动失败：', errorMessage(fallbackError))
      }
    }
  }

  private scheduleReconcile(): void {
    if (this.disposed) return
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (this.disposed) return
      void this.enqueue(() => this.reconcileOnce()).catch((error) => {
        this.log.warn('[plugins] 对账失败：', errorMessage(error))
      })
    }, this.debounceMs)
  }

  private listPluginDirectories(): string[] {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(this.pluginsRoot, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        this.log.warn('[plugins] 读取插件目录失败：', errorMessage(error))
      }
      return []
    }
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => !name.startsWith('_') && !name.startsWith('.') && PLUGIN_ID_PATTERN.test(name))
      .sort((a, b) => a.localeCompare(b))
  }

  private async reconcileOnce(): Promise<void> {
    fs.mkdirSync(this.pluginsRoot, { recursive: true })
    const directories = this.listPluginDirectories()
    const seen = new Set<string>(directories)
    for (const id of directories) {
      try {
        await this.processDirectory(id)
      } catch (error) {
        this.log.error(`[plugins] 处理插件 "${id}" 失败：${errorMessage(error)}`)
      }
    }
    // 已加载但目录消失 / 改名加 _ 或 . 前缀
    for (const id of [...this.loaded.keys()]) {
      if (seen.has(id)) continue
      const plugin = this.loaded.get(id)
      if (!plugin) continue
      this.loaded.delete(id)
      await this.teardown(plugin)
      this.emit({ type: 'removed', plugin: this.cloneDescriptor(plugin.descriptor) })
    }
  }

  private async processDirectory(id: string): Promise<void> {
    const pluginDir = path.join(this.pluginsRoot, id)
    const manifestPath = path.join(pluginDir, 'feature.json')
    let rawText: string
    try {
      rawText = fs.readFileSync(manifestPath, 'utf8')
    } catch {
      // 目录刚建好但还没写 feature.json：新插件忽略；已加载插件（文件被删）保留旧版直到恢复/删除目录。
      return
    }

    let raw: unknown
    try {
      raw = JSON.parse(rawText)
    } catch (error) {
      this.log.warn(`[plugins] 插件 "${id}" 的 feature.json 不是合法 JSON：${errorMessage(error)}`)
      return
    }

    const parsed = parsePluginManifest(raw, id)
    if (!parsed.ok) {
      this.log.warn(`[plugins] 跳过插件 "${id}"：${parsed.errors.join('；')}`)
      return
    }
    const manifest = parsed.manifest
    const entryRel = manifest.ui.entry.replace(/^\.\//, '')
    const entryPath = path.resolve(pluginDir, entryRel)
    if (!isPathInside(pluginDir, entryPath) || !isFileInside(pluginDir, entryPath)) {
      this.log.warn(`[plugins] 跳过插件 "${id}"：找不到入口 ${entryRel}`)
      return
    }

    const fingerprint = computePluginFingerprint(pluginDir)
    if (!fingerprint) return

    const existing = this.loaded.get(id)
    if (existing && existing.fingerprint === fingerprint) return

    // 校验通过后才动旧版本：先卸载旧版本，再用新 revision 加载。
    if (existing) {
      this.loaded.delete(id)
      await this.teardown(existing)
    }

    const revision = this.nextRevision()
    try {
      const loaded = await this.buildPlugin({
        id,
        pluginDir,
        manifest,
        entryRel,
        fingerprint,
        revision
      })
      this.loaded.set(id, loaded)
      this.emit({
        type: existing ? 'updated' : 'added',
        plugin: this.cloneDescriptor(loaded.descriptor)
      })
    } catch (error) {
      this.log.error(`[plugins] 加载插件 "${id}" 失败：${errorMessage(error)}`)
      if (existing) {
        // 旧版本已卸载但新版本未起来：让渲染层移除旧页面，等待下一次修改重试。
        this.emit({ type: 'removed', plugin: this.cloneDescriptor(existing.descriptor) })
      }
    }
  }

  private async buildPlugin(input: {
    id: string
    pluginDir: string
    manifest: FeatureManifest
    entryRel: string
    fingerprint: string
    revision: string
  }): Promise<LoadedPlugin> {
    const { id, pluginDir, manifest, entryRel, fingerprint, revision } = input
    const ctx = this.createContext(id, revision, pluginDir)
    const handlers = new Map<string, PluginOpHandler>()
    let hasMain = false
    let unregister: (() => void | Promise<void>) | undefined

    const mainFile = path.join(pluginDir, 'main', 'index.js')
    if (isFileInside(pluginDir, mainFile)) {
      hasMain = true
      purgeRequireCache(pluginDir)
      let required: unknown
      try {
        // 运行期加载插件主进程入口；缓存已在加载前按插件目录清理。
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        required = require(mainFile)
      } catch (error) {
        throw new Error(`加载 main/index.js 失败：${errorMessage(error)}`)
      }
      const api = pickModuleApi(required)
      const register = api.register
      const unregisterFn = api.unregister
      if (typeof register === 'function') {
        const returned = await (register as PluginMainModule['register'])?.(ctx)
        if (returned !== undefined && returned !== null) {
          if (!isRecord(returned)) {
            throw new Error('register(ctx) 必须返回 { [op]: handler } 对象或不返回值')
          }
          for (const [op, handler] of Object.entries(returned)) {
            if (!PLUGIN_OP_PATTERN.test(op)) throw new Error(`register(ctx) 返回了非法操作名 "${op}"`)
            if (typeof handler !== 'function') throw new Error(`操作 "${op}" 的 handler 不是函数`)
            handlers.set(op, handler as PluginOpHandler)
          }
        }
      } else {
        throw new Error('main/index.js 必须导出 register(ctx) 函数')
      }
      if (typeof unregisterFn === 'function') {
        const target = api
        unregister = () => (unregisterFn as () => void | Promise<void>).call(target)
      }
    }

    const uiUrl = `vt-plugin://${id}/${entryRel}?v=${encodeURIComponent(revision)}`
    const descriptor: PluginDescriptor = {
      id,
      version: manifest.version ?? null,
      revision,
      manifest,
      uiUrl,
      hasMain,
      ops: [...handlers.keys()].sort((a, b) => a.localeCompare(b))
    }

    return {
      descriptor,
      pluginDir,
      fingerprint,
      handlers,
      unregister,
      ctx
    }
  }

  private createContext(pluginId: string, revision: string, pluginDir: string): PluginMainContext {
    let pluginLog = this.pluginLoggers.get(pluginId)
    if (!pluginLog) {
      const prefix = `[plugin:${pluginId}]`
      pluginLog = {
        info: (message, detail) => this.log.info(`${prefix} ${message}`, detail),
        warn: (message, detail) => this.log.warn(`${prefix} ${message}`, detail),
        error: (message, detail) => this.log.error(`${prefix} ${message}`, detail)
      }
      this.pluginLoggers.set(pluginId, pluginLog)
    }
    return {
      pluginId,
      revision,
      pluginDir,
      userDataDir: this.userDataDir,
      log: pluginLog
    }
  }

  /** 摘除 handler → unregister → 清 require 缓存；任何一步异常都不阻断后续清理。 */
  private async teardown(plugin: LoadedPlugin): Promise<void> {
    plugin.handlers.clear()
    if (plugin.unregister) {
      try {
        await plugin.unregister()
      } catch (error) {
        this.log.warn(`[plugins] 插件 "${plugin.descriptor.id}" unregister() 抛错：${errorMessage(error)}`)
      }
    }
    purgeRequireCache(plugin.pluginDir)
  }
}