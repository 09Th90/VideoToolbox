// @version 4.22.5

/**
 * 设置页「一次性动作」后端（settings:action）。
 *
 * 这些动作都不是「写一个配置项」，而是真的碰文件系统 / 系统对话框 / 网络：
 * - cookieDetect   扫候选 cookies.txt 与浏览器 cookie 库是否存在
 * - cookieImport   把 Netscape cookies.txt 校验后落到数据根
 * - cookiesOpen    生成模板（缺失时）并在资源管理器里定位
 * - cookiesTemplate 只写模板，不打开
 * - engineWorkdirPick / dataRootPick  系统目录选择
 * - dataRootApply  写 data_dir.txt 指针（Python 侧解析顺序：env > 指针 > 程序根）
 * - checkUpdate    读 VT_UPDATE_FEED 的 JSON（无源时如实返回失败原因）
 *
 * 设计约束：
 * 1. 所有外部依赖（对话框 / 文件 / 网络）都从 deps 注入，单测用假实现，不碰真机；
 * 2. 返回值只有一个信封 SettingsActionResult，失败也带可读 message，不抛到渲染层；
 * 3. 不写死任何本机绝对路径，路径一律来自 deps 解析。
 */
import type {
  DependencyReport,
  SettingsActionRequest,
  SettingsActionResult,
  SettingsUpdateInfo,
  SyncChannel,
  SyncStatusSnapshot
} from '../../shared/types'

/**
 * 同步端口：设置页只依赖这一个窄接口，真实实现是 sync-service.ts。
 * 单独抽出来的原因：设置动作的单测不该拉起 Python 子进程。
 */
export interface SettingsSyncPort {
  status(): Promise<{ ok: boolean; message: string; snapshot?: SyncStatusSnapshot }>
  pull(
    channel: SyncChannel | 'all'
  ): Promise<{ ok: boolean; message: string; snapshot?: SyncStatusSnapshot }>
}

/** 注入面：默认实现见 createSettingsActions()。 */
export interface SettingsActionDeps {
  /** 当前数据根（绝对路径）。 */
  dataRoot(): string
  /** 当前引擎工作目录（绝对路径）。 */
  engineWorkdir(): string
  /** Python 工程根；未配置返回空串（只读，用于展示与兼容旧指针）。 */
  pythonRoot(): string
  /** 程序目录（数据根指针写在这里）；未接入返回空串。 */
  programRoot?(): string
  /** 当前应用版本。 */
  currentVersion(): string
  /** 选择目录；取消返回 null。 */
  pickDirectory(title: string): Promise<string | null>
  /** 在系统文件管理器里定位文件；返回空串表示成功。 */
  showInFolder(path: string): Promise<string>
  /** 读 UTF-8 文本；不存在返回 null。 */
  readText(path: string): string | null
  writeText(path: string, text: string): void
  ensureDir(path: string): void
  copyFile(from: string, to: string): void
  exists(path: string): boolean
  /** GET 一个 JSON 文档（带超时）；失败抛错。 */
  fetchJson(url: string): Promise<unknown>
  /** 更新源 URL；空串表示未配置。 */
  updateFeed(): string
  /** 浏览器 cookie 库候选（按优先级）。 */
  browserCookiePaths(): { browser: 'edge' | 'chrome' | 'firefox'; path: string }[]
  /** 校准知识 / 声纹模板同步通道；未接入时同步动作如实失败。 */
  sync?: SettingsSyncPort
  /** 外部依赖体检（envProbe）；未接入时如实返回失败，不伪造全绿。 */
  probeDependencies?: () => Promise<DependencyReport>
}

const COOKIE_TEMPLATE = [
  '# Netscape HTTP Cookie File',
  '# 每行 7 列：domain\tflag\tpath\tsecure\texpiry\tname\tvalue',
  '# 填好后保存，再点「检测 Cookie」确认条数。',
  ''
].join('\n')

/** cookies.txt 的有效行数（跳过注释与空行，要求 7 列）。 */
export function countCookieLines(text: string): number {
  let count = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line.split('\t').length >= 7) count += 1
  }
  return count
}

/** cookies.txt 落点：<数据根>/data/cookies.txt（与 Python ytdlp_cookie_args 同口径）。 */
export function cookiesPathOf(dataRoot: string): string {
  return `${dataRoot.replace(/[\\/]+$/, '')}/data/cookies.txt`
}

function ok(op: SettingsActionResult['op'], message: string, extra: Partial<SettingsActionResult> = {}): SettingsActionResult {
  return { ok: true, op, message, ...extra }
}

function fail(op: SettingsActionResult['op'], message: string, detail?: string): SettingsActionResult {
  return { ok: false, op, message, ...(detail ? { detail } : {}) }
}

function normalizeVersion(text: string): number[] {
  return String(text)
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .map((part) => Number.parseInt(part, 10))
    .map((value) => (Number.isFinite(value) ? value : 0))
}

/** 语义化版本比较：a>b → 1，a<b → -1，相等 → 0。 */
export function compareVersions(a: string, b: string): number {
  const left = normalizeVersion(a)
  const right = normalizeVersion(b)
  const len = Math.max(left.length, right.length)
  for (let index = 0; index < len; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

export interface SettingsActions {
  run(request: SettingsActionRequest): Promise<SettingsActionResult>
}

export function createSettingsActions(deps: SettingsActionDeps): SettingsActions {
  async function cookieDetect(request: SettingsActionRequest): Promise<SettingsActionResult> {
    const target = cookiesPathOf(deps.dataRoot())
    if (deps.exists(target)) {
      const count = countCookieLines(deps.readText(target) ?? '')
      return ok('cookieDetect', `已找到 cookies.txt，可用 ${count} 条`, { path: target, count })
    }
    const browsers = deps
      .browserCookiePaths()
      .filter((item) => (request.browser ? item.browser === request.browser : true))
      .filter((item) => deps.exists(item.path))
    if (browsers.length > 0) {
      const first = browsers[0]
      return ok(
        'cookieDetect',
        `未发现 cookies.txt；检测到 ${browsers.length} 个浏览器 cookie 库（${first.browser}）`,
        { path: first.path, count: 0, detail: '浏览器库为加密格式，请导出为 cookies.txt 后导入' }
      )
    }
    return fail('cookieDetect', '未发现 cookies.txt，也没有可用的浏览器 cookie 库', target)
  }

  async function cookieImport(request: SettingsActionRequest): Promise<SettingsActionResult> {
    const source = (request.path ?? '').trim()
    if (!source) return fail('cookieImport', '请先选择 cookies.txt 文件')
    if (!deps.exists(source)) return fail('cookieImport', '文件不存在', source)
    const text = deps.readText(source)
    if (text === null) return fail('cookieImport', '无法读取文件', source)
    const count = countCookieLines(text)
    if (count <= 0) return fail('cookieImport', '文件里没有有效的 cookie 行（需要 Netscape 7 列格式）', source)
    const target = cookiesPathOf(deps.dataRoot())
    deps.ensureDir(target.slice(0, Math.max(0, target.lastIndexOf('/'))))
    deps.copyFile(source, target)
    return ok('cookieImport', `已导入 ${count} 条 cookie`, { path: target, count })
  }

  async function cookiesOpen(request: SettingsActionRequest): Promise<SettingsActionResult> {
    const target = cookiesPathOf(deps.dataRoot())
    if (!deps.exists(target)) {
      deps.ensureDir(target.slice(0, Math.max(0, target.lastIndexOf('/'))))
      deps.writeText(target, COOKIE_TEMPLATE)
    }
    const error = await deps.showInFolder(target)
    if (error) return fail(request.op, '定位文件失败', error)
    return ok(request.op, '已在资源管理器中定位 cookies.txt', { path: target })
  }

  async function cookiesTemplate(): Promise<SettingsActionResult> {
    const target = cookiesPathOf(deps.dataRoot())
    deps.ensureDir(target.slice(0, Math.max(0, target.lastIndexOf('/'))))
    deps.writeText(target, COOKIE_TEMPLATE)
    return ok('cookiesTemplate', '已生成 cookies.txt 模板', { path: target, count: 0 })
  }

  async function engineWorkdirPick(): Promise<SettingsActionResult> {
    const picked = await deps.pickDirectory('选择字幕引擎工作目录')
    if (!picked) return fail('engineWorkdirPick', '已取消')
    return ok('engineWorkdirPick', '已选择引擎工作目录', { path: picked })
  }

  async function dataRootPick(): Promise<SettingsActionResult> {
    const picked = await deps.pickDirectory('选择数据根目录')
    if (!picked) return fail('dataRootPick', '已取消')
    return ok('dataRootPick', '已选择数据根目录', { path: picked })
  }

  async function dataRootApply(request: SettingsActionRequest): Promise<SettingsActionResult> {
    const target = (request.path ?? '').trim()
    if (!target) return fail('dataRootApply', '请先选择数据根目录')
    if (!/^[a-zA-Z]:[\\/]/.test(target) && !target.startsWith('\\\\')) {
      return fail('dataRootApply', '数据根必须是绝对路径', target)
    }
    const programDir = (deps.programRoot?.() ?? '').trim()
    if (!programDir) return fail('dataRootApply', '未配置程序目录，无法写入数据根指针')
    try {
      deps.ensureDir(`${target.replace(/[\\/]+$/, '')}/data`)
      // 指针写在**程序目录**，不再往 Python 工程根写任何东西；
      // 启动时由 portable-paths 读取，并作为 VT_DATA_ROOT 传给所有子进程。
      deps.writeText(`${programDir.replace(/[\\/]+$/, '')}/data_dir.txt`, `${target}\n`)
    } catch (error) {
      return fail('dataRootApply', '写入数据根指针失败', error instanceof Error ? error.message : String(error))
    }
    return ok('dataRootApply', '数据根指针已更新（写入程序目录），重启程序后完全生效', { path: target })
  }

  async function checkUpdate(): Promise<SettingsActionResult> {
    const feed = deps.updateFeed().trim()
    const current = deps.currentVersion()
    if (!feed) {
      return fail('checkUpdate', `当前已是最新版本 v${current}`, '未配置更新源，可手动下载安装包')
    }
    try {
      const raw = (await deps.fetchJson(feed)) as { tag_name?: string; name?: string; html_url?: string; published_at?: string; body?: string }
      const latest = String(raw?.tag_name ?? raw?.name ?? '').trim()
      if (!latest) return fail('checkUpdate', '更新源返回内容缺少版本号', feed)
      const hasUpdate = compareVersions(latest, current) > 0
      const update: SettingsUpdateInfo = {
        current,
        latest,
        hasUpdate,
        url: String(raw?.html_url ?? ''),
        ...(raw?.published_at ? { publishedAt: String(raw.published_at) } : {}),
        ...(raw?.body ? { notes: String(raw.body).slice(0, 400) } : {})
      }
      return ok('checkUpdate', hasUpdate ? `发现新版本 ${latest}` : `当前已是最新版本 v${current}`, { update })
    } catch (error) {
      return fail('checkUpdate', '检查更新失败', error instanceof Error ? error.message : String(error))
    }
  }

  /** 同步状态摘要：一句话说清两条通道各自能不能用、有多少货。 */
  function summarizeSync(snapshot: SyncStatusSnapshot): string {
    const parts: string[] = []
    const calib = snapshot.calib
    if (!calib.available) parts.push(`校准知识不可用：${calib.reason || '未知原因'}`)
    else {
      parts.push(
        `校准知识 ${calib.remoteOk ? '远端可用' : '远端缺失'}·生效 ${calib.appliedEntries ?? 0} 条` +
          `·收件箱 ${calib.inboxFiles ?? 0} 文件·待传 confirmed ${calib.kbConfirmed ?? 0} 条`
      )
    }
    const vp = snapshot.voiceprint
    if (!vp.available) parts.push(`声纹模板不可用：${vp.reason || '未知原因'}`)
    else {
      parts.push(
        `声纹模板 ${vp.templates ?? 0} 个（他人同步 ${vp.synced ?? 0} / 本机 ${vp.local_only ?? 0}）` +
          `·待传 ${vp.pending ?? 0}`
      )
    }
    return parts.join('；')
  }

  async function syncStatus(): Promise<SettingsActionResult> {
    if (!deps.sync) return fail('syncStatus', '同步通道未接入（缺少 sync 端口）')
    const result = await deps.sync.status()
    if (!result.ok || !result.snapshot) return fail('syncStatus', result.message || '读取同步状态失败')
    return ok('syncStatus', summarizeSync(result.snapshot), { sync: result.snapshot })
  }

  async function syncPull(request: SettingsActionRequest): Promise<SettingsActionResult> {
    if (!deps.sync) return fail('syncPull', '同步通道未接入（缺少 sync 端口）')
    const channel: SyncChannel | 'all' = request.channel ?? 'all'
    const result = await deps.sync.pull(channel)
    if (!result.ok) {
      // 失败也要把快照带回界面：用户需要看到"远端缺失"这类客观状态。
      return {
        ok: false,
        op: 'syncPull',
        message: result.message || '下载失败',
        ...(result.snapshot ? { sync: result.snapshot, detail: summarizeSync(result.snapshot) } : {})
      }
    }
    return ok('syncPull', result.message, result.snapshot ? { sync: result.snapshot } : {})
  }

  async function envProbe(): Promise<SettingsActionResult> {
    if (!deps.probeDependencies) return fail('envProbe', '环境体检未接入（缺少 probeDependencies 端口）')
    const report = await deps.probeDependencies()
    const message = report.ok
      ? `运行环境完整（${report.items.length} 项全部就绪）`
      : `缺少 ${report.missing.length} 项必需依赖：${report.missing.join('、')}`
    return { ok: report.ok, op: 'envProbe', message, dependencies: report }
  }

  return {
    async run(request) {
      try {
        switch (request.op) {
          case 'cookieDetect':
            return await cookieDetect(request)
          case 'cookieImport':
            return await cookieImport(request)
          case 'cookiesOpen':
            return await cookiesOpen(request)
          case 'cookiesTemplate':
            return await cookiesTemplate()
          case 'engineWorkdirPick':
            return await engineWorkdirPick()
          case 'dataRootPick':
            return await dataRootPick()
          case 'dataRootApply':
            return await dataRootApply(request)
          case 'checkUpdate':
            return await checkUpdate()
          case 'syncStatus':
            return await syncStatus()
          case 'syncPull':
            return await syncPull(request)
          case 'envProbe':
            return await envProbe()
          default:
            return fail(request.op, '未知的设置动作')
        }
      } catch (error) {
        return fail(request.op, '动作执行失败', error instanceof Error ? error.message : String(error))
      }
    }
  }
}
