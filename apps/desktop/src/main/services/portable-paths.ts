
/**
 * 运行期路径收口：配置 / 缓存 / 临时文件全部落程序目录，不写系统盘（C:）。
 *
 * 口径与 Python 引擎的 `VT_DATA_ROOT` 对齐：
 *   1. `VT_DATA_ROOT` 显式指定（便携部署 / 自动化测试），原样使用；
 *   2. 打包态：exe 所在目录（安装目录）；
 *   3. 开发态：仓库根（`apps/desktop` 的上两级）。
 * 实际用户数据固定在 `<基目录>/userData`，临时文件在 `<基目录>/userData/tmp`。
 *
 * 调用时机：必须在 app ready 之前。Electron 的 userData / sessionData / temp
 * 一旦被首个 session 或窗口使用，再 setPath 不会迁移已经打开的缓存，
 * Chromium 仍会继续往旧目录写。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface PortablePathApp {
  isPackaged: boolean
  getAppPath(): string
  getPath(name: 'exe' | 'userData'): string
  setPath(name: string, value: string): void
}

export interface PortablePaths {
  /** 数据基目录（`<基目录>/userData` 的父级，不含 userData 本身）。 */
  baseRoot: string
  /** Electron userData / sessionData：配置、Chromium 缓存、calib 作业。 */
  userData: string
  /** 运行期插件根目录：默认 <userData>/plugins，可用 VT_PLUGINS_DIR 覆盖。 */
  plugins: string
  /** Electron temp + TEMP/TMP/TMPDIR：ffmpeg / python / sqlite 的中间文件。 */
  temp: string
  crashDumps: string
  /** 迁移前的系统 userData（%APPDATA%\视频工具箱），仅用于日志与清理。 */
  legacyUserData: string
  /** 迁移前的系统临时目录，启动清扫会顺带清历史残留。 */
  legacyTemp: string
  /** 本次实际迁移过来的条目名。 */
  migrated: string[]
}

/** 迁移清单：只搬用户可见配置，不搬缓存/媒体作业目录。 */
const MIGRATE_FILES = ['config.json', 'settings.json'] as const
const MIGRATE_DIRS = ['calib-jobs'] as const

let programRootValue: string | null = null

/** 记录本次启动解析出的程序目录（`applyPortablePaths` 调用）。 */
export function setProgramRoot(dir: string): void {
  programRootValue = path.resolve(dir)
}

/**
 * 程序目录（`<基目录>`）：`VT_DATA_ROOT` > 打包态 exe 目录 > 开发态仓库根。
 * 业务服务要落「程序目录」的数据（而不是 Python 引擎目录）时统一走这里，
 * 与 `applyPortablePaths` 同一口径；启动收口未执行时按环境变量 / cwd 兜底。
 */
export function programRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (programRootValue) return programRootValue
  const explicit = (env.VT_DATA_ROOT ?? '').trim()
  return explicit ? path.resolve(explicit) : path.resolve(process.cwd())
}

function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 运行期插件根目录：显式 VT_PLUGINS_DIR（开发 / 自动化测试）优先，
 * 否则落在收口后的 <userData>/plugins。目录不存在时自动创建。
 */
export function resolvePluginsDir(userData: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.VT_PLUGINS_DIR ?? '').trim()
  return ensureDir(explicit ? path.resolve(explicit) : path.join(userData, 'plugins'))
}

/**
 * 程序目录下的数据根指针（`<程序目录>\data_dir.txt`）。
 *
 * 与 Python 侧的 `<APP_DIR>\data_dir.txt` 同名但**位置不同**：这里指向程序自己的目录，
 * 不再往引擎目录写东西。内容为一行绝对路径；读不到或不是绝对路径时视为未配置。
 */
export const DATA_ROOT_POINTER = 'data_dir.txt'

export function readDataRootPointer(programDir: string): string | null {
  try {
    const text = fs.readFileSync(path.join(programDir, DATA_ROOT_POINTER), 'utf8').trim().replace(/^"|"$/g, '')
    return text && path.isAbsolute(text) ? path.resolve(text) : null
  } catch {
    return null
  }
}

/** 数据骨架：Python 侧 import 期会 mkdir 的目录，提前落好，避免它去写引擎目录。 */
const DATA_SKELETON_DIRS = ['data', 'logs', '.cache', path.join('data', 'media_jobs'), path.join('data', 'tmp')] as const

/**
 * 首启从安装包模板 seed 的配置（存在即不覆盖，用户改过的不动）。
 * 故意**不含** Python 侧的 AI 配置：那份默认值由引擎自己生成，
 * 主程序再放一份就成了第二配置源。
 */
const DATA_TEMPLATE_FILES = ['config.json', 'subtitle_style.json'] as const

function defaultDataTemplates(): string | null {
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
  if (!resources) return null
  const dir = path.join(resources, 'data-templates')
  return fs.existsSync(dir) ? dir : null
}

export function ensureDataSkeleton(baseRoot: string, templatesDir: string | null = defaultDataTemplates()): void {
  for (const name of DATA_SKELETON_DIRS) ensureDir(path.join(baseRoot, name))
  if (!templatesDir) return
  for (const name of DATA_TEMPLATE_FILES) {
    const source = path.join(templatesDir, name)
    const target = path.join(baseRoot, 'data', name)
    if (!fs.existsSync(source) || fs.existsSync(target)) continue
    try {
      fs.copyFileSync(source, target)
    } catch {
      // 模板缺一个不影响启动：Python 侧会按默认值补。
    }
  }
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
}

/**
 * 开发态把数据放仓库根，避免 `apps/desktop/userData` 被误当成源码目录；
 * 打包态直接用安装目录，整个文件夹拷走即完成迁移。
 */
export function resolvePortableBase(input: {
  isPackaged: boolean
  appPath: string
  exePath: string
  env?: NodeJS.ProcessEnv
}): string {
  const explicit = (input.env?.VT_DATA_ROOT ?? '').trim()
  if (explicit) return path.resolve(explicit)

  if (input.isPackaged) return path.resolve(path.dirname(input.exePath))

  const appPath = path.resolve(input.appPath)
  const parent = path.dirname(appPath)
  if (path.basename(appPath) === 'desktop' && path.basename(parent) === 'apps') {
    return path.dirname(parent)
  }
  return appPath
}

function copyFileIfAbsent(
  source: string,
  target: string,
  migrated: string[],
  label: string
): void {
  if (!fs.existsSync(source) || fs.existsSync(target)) return
  ensureDir(path.dirname(target))
  fs.copyFileSync(source, target)
  migrated.push(label)
}

function copyDirIfAbsent(source: string, target: string, migrated: string[], label: string): void {
  if (!fs.existsSync(source) || fs.existsSync(target)) return
  fs.cpSync(source, target, { recursive: true, force: false, errorOnExist: false })
  migrated.push(label)
}

/**
 * 一次性把旧版 `%APPDATA%\视频工具箱` 的配置搬到新数据目录。
 * 只补缺失项：新目录已有同名文件时不覆盖（避免回退版本后把新配置冲掉）。
 */
export function migrateLegacyUserData(targetRoot: string, legacyRoot: string): string[] {
  const migrated: string[] = []
  if (!legacyRoot || samePath(targetRoot, legacyRoot) || !fs.existsSync(legacyRoot)) {
    return migrated
  }
  for (const name of MIGRATE_FILES) {
    copyFileIfAbsent(path.join(legacyRoot, name), path.join(targetRoot, name), migrated, name)
  }
  for (const name of MIGRATE_DIRS) {
    copyDirIfAbsent(path.join(legacyRoot, name), path.join(targetRoot, name), migrated, name)
  }
  // data 下只搬小型 JSON（如 live_overlay.json），媒体作业 / 缩略图缓存不搬。
  const legacyData = path.join(legacyRoot, 'data')
  if (fs.existsSync(legacyData)) {
    for (const entry of fs.readdirSync(legacyData, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.json$/i.test(entry.name)) continue
      copyFileIfAbsent(
        path.join(legacyData, entry.name),
        path.join(targetRoot, 'data', entry.name),
        migrated,
        path.join('data', entry.name)
      )
    }
  }
  return migrated
}

/**
 * 应用路径收口（在 app ready 之前调用）。
 * 返回解析结果，供启动日志与临时目录清扫复用。
 */
export function applyPortablePaths(
  app: PortablePathApp,
  env: NodeJS.ProcessEnv = process.env
): PortablePaths {
  const legacyUserData = app.getPath('userData')
  const legacyTemp = (env.TEMP || env.TMP || '').trim()

  const baseRoot = resolvePortableBase({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    exePath: app.getPath('exe'),
    env
  })
  // 指针文件（程序目录）可把数据根改到别的盘；优先级低于显式 VT_DATA_ROOT。
  const pointed = (env.VT_DATA_ROOT ?? '').trim() ? null : readDataRootPointer(baseRoot)
  const effectiveBase = pointed ?? baseRoot
  const userData = ensureDir(path.join(effectiveBase, 'userData'))
  const plugins = resolvePluginsDir(userData, env)
  const temp = ensureDir(path.join(userData, 'tmp'))
  const crashDumps = ensureDir(path.join(userData, 'crashDumps'))
  setProgramRoot(effectiveBase)
  ensureDataSkeleton(effectiveBase)
  // 所有子进程（python / ffmpeg / sqlite）继承同一数据根，Python 侧口径即 VT_DATA_ROOT。
  env.VT_DATA_ROOT = effectiveBase

  const migrated = migrateLegacyUserData(userData, legacyUserData)

  app.setPath('userData', userData)
  // sessionData 默认跟随 userData，但只在首次创建 session 前设置才生效。
  app.setPath('sessionData', userData)
  app.setPath('temp', temp)
  try {
    app.setPath('crashDumps', crashDumps)
  } catch {
    /* 旧版 Electron 没有该路径名：崩溃转储继续走默认，不影响主流程 */
  }

  // 子进程（ffmpeg / python / sqlite / 未来的工具）全部继承这一份临时目录。
  env.TEMP = temp
  env.TMP = temp
  env.TMPDIR = temp
  setAppTempDir(temp)

  return { baseRoot: effectiveBase, userData, plugins, temp, crashDumps, legacyUserData, legacyTemp, migrated }
}

let appTempOverride: string | null = null

/** 记录 app 专属临时目录（applyPortablePaths 调用后设置）。 */
export function setAppTempDir(dir: string): void {
  appTempOverride = dir
}

/** 业务代码取临时目录：优先 app 收口目录，未初始化时退回系统默认。 */
export function appTempDir(): string {
  return appTempOverride ?? os.tmpdir()
}
