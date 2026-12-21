/**
 * 自动化命令后端（automation:command）。
 *
 * 动作均走真实实现，依赖全部注入以便单测隔离：
 * - harnessProbe    → Python CLI `status --json`
 * - visionPlan      → Python CLI `info --json --file <素材>` 按粒度切镜头
 * - biliDryRun      → Python CLI `bili-submit --dry-run --json --material <目录>`（无目录则纯本地校验）
 * - biliFakeSubmit  → 本机假投稿服务（永不请求真实 B 站）
 * - browserNavigate / browserControl / browserCapture → 主进程 Electron WebContentsView
 * - inputSimulate   → 内置浏览器 webContents.sendInputEvent / insertText（支持 dryRun）
 * - saveTemplate    → 保存裁剪后的 PNG 模板到 userData/auto_vision/bili
 */
import type {
  AutomationBiliPayload,
  AutomationBiliPlan,
  AutomationBounds,
  AutomationBrowserCommand,
  AutomationCapture,
  AutomationInputPayload,
  AutomationRequest,
  AutomationResult,
  AutomationTemplateInfo,
  AutomationTemplatePayload,
  AutomationVisionPlan
} from '../../shared/contracts/app'

export interface AutomationDeps {
  /** 调 Python CLI 并拿 JSON 信封；runner 由调用方注入。 */
  callPythonJson(args: readonly string[], label: string): Promise<Record<string, unknown>>
  /** 文件是否存在（素材 / 视频）。 */
  exists(path: string): boolean
  /** POST JSON 到本机假服务。 */
  postJson(url: string, body: unknown): Promise<{ status: number; body: unknown }>
  /** 假服务地址；空串表示未启用。 */
  fakeEndpoint(): string
  /** 可选：内置浏览器导航。 */
  browserNavigate?(url: string, hostWindow?: unknown): Promise<{ url: string; title: string; visible: boolean }>
  /** 可选：内置浏览器控制（前进/后退/刷新/显隐/定位）。 */
  browserControl?(
    command: AutomationBrowserCommand,
    bounds?: AutomationBounds,
    hostWindow?: unknown
  ): { url: string; title: string; visible: boolean }
  /** 可选：内置浏览器 capturePage 抓帧。 */
  browserCapture?(hostWindow?: unknown): Promise<AutomationCapture>
  /** 可选：向内置浏览器注入键鼠动作。 */
  inputSimulate?(input: AutomationInputPayload, hostWindow?: unknown): Promise<string>
  /** 可选：将裁剪后的 PNG dataUrl 保存为模板。 */
  saveTemplate?(template: AutomationTemplatePayload): AutomationTemplateInfo
}

const BILI_TITLE_MAX = 80
const BILI_TAG_MAX = 12

function check(id: string, okFlag: boolean, label: string): { id: string; ok: boolean; label: string } {
  return { id, ok: okFlag, label }
}

/** 纯本地校验：把 payload 变成可读的投稿计划（不触网、不投稿）。 */
export function buildBiliPlan(payload: AutomationBiliPayload | undefined): AutomationBiliPlan {
  const materialDir = (payload?.materialDir ?? '').trim()
  const videoPath = (payload?.videoPath ?? '').trim()
  const title = (payload?.title ?? '').trim()
  const desc = (payload?.desc ?? '').trim()
  const tags = (payload?.tags ?? []).map((tag) => tag.trim()).filter(Boolean)
  const cover = (payload?.cover ?? '').trim()
  const tid = Number.isFinite(payload?.tid) ? Number(payload?.tid) : 0
  const checks = [
    check('material', materialDir.length > 0, '已选择发布素材目录'),
    check('video', videoPath.length > 0, '已指定视频文件'),
    check('title', title.length > 0 && title.length <= BILI_TITLE_MAX, `标题非空且不超过 ${BILI_TITLE_MAX} 字`),
    check('tags', tags.length > 0 && tags.length <= BILI_TAG_MAX, `标签 1~${BILI_TAG_MAX} 个`),
    check('tid', tid > 0, '已选择分区')
  ]
  return {
    materialDir,
    videoPath,
    title,
    desc,
    tags,
    tid,
    cover,
    checks,
    ready: checks.every((item) => item.ok)
  }
}

/** 按时长切镜头：不足一段时返回 1 段。 */
export function planShots(durationSec: number, shotSec: number): AutomationVisionPlan['shots'] {
  const total = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  const step = Number.isFinite(shotSec) && shotSec > 0 ? shotSec : 3
  if (total <= 0) return []
  const shots: AutomationVisionPlan['shots'] = []
  let start = 0
  let index = 1
  while (start < total - 1e-6) {
    const end = Math.min(total, start + step)
    shots.push({ index, startSec: Number(start.toFixed(2)), endSec: Number(end.toFixed(2)), label: `镜头 ${index}` })
    start = end
    index += 1
  }
  return shots
}

function okResult(action: AutomationResult['action'], message: string, extra: Partial<AutomationResult> = {}): AutomationResult {
  return { ok: true, action, message, ...extra }
}

function failResult(action: AutomationResult['action'], message: string, error?: string): AutomationResult {
  return { ok: false, action, message, ...(error ? { error } : {}) }
}

export interface AutomationOps {
  run(request: AutomationRequest, context?: { window?: unknown }): Promise<AutomationResult>
}

export function createAutomationOps(deps: AutomationDeps): AutomationOps {
  async function harnessProbe(): Promise<AutomationResult> {
    try {
      const payload = await deps.callPythonJson(['status', '--json'], 'Python 状态服务')
      return okResult('harnessProbe', payload.ok === true ? 'Python 环境与 AI 配置可用' : 'Python 环境返回异常', {
        response: payload
      })
    } catch (error) {
      return failResult('harnessProbe', 'Python 环境自检失败', error instanceof Error ? error.message : String(error))
    }
  }

  async function visionPlan(request: AutomationRequest): Promise<AutomationResult> {
    const sourcePath = (request.sourcePath ?? '').trim()
    if (!sourcePath) return failResult('visionPlan', '请先选择要拆镜的素材')
    if (!deps.exists(sourcePath)) return failResult('visionPlan', '素材不存在', sourcePath)
    try {
      const payload = await deps.callPythonJson(['info', '--json', '--file', sourcePath], '媒体信息')
      const nested = (payload.info ?? payload) as Record<string, unknown>
      const duration = Number(nested?.duration ?? nested?.durationSec ?? 0)
      const shots = planShots(duration, request.shotSec ?? 3)
      if (shots.length === 0) return failResult('visionPlan', '未能从素材读取时长', sourcePath)
      return okResult('visionPlan', `已规划 ${shots.length} 个镜头`, {
        vision: { sourcePath, durationSec: Number(duration.toFixed(2)), shots }
      })
    } catch (error) {
      return failResult('visionPlan', '拆镜失败', error instanceof Error ? error.message : String(error))
    }
  }

  async function biliDryRun(request: AutomationRequest): Promise<AutomationResult> {
    const plan = buildBiliPlan(request.payload)
    if (plan.materialDir) {
      try {
        const payload = await deps.callPythonJson(
          ['bili-submit', '--dry-run', '--json', '--material', plan.materialDir],
          'B 站投稿演练'
        )
        const exitCode = Number(payload.exit_code ?? (payload.ok === true ? 0 : 1))
        return okResult('biliDryRun', exitCode === 0 ? '演练通过（未投稿）' : '演练发现阻塞项（未投稿）', {
          plan: { ...plan, exitCode, stdout: String(payload.stdout ?? '') }
        })
      } catch (error) {
        return failResult('biliDryRun', '演练调用失败', error instanceof Error ? error.message : String(error))
      }
    }
    return okResult(
      'biliDryRun',
      plan.ready ? '本地校验通过（未投稿）' : '本地校验发现缺失项（未投稿）',
      { plan }
    )
  }

  async function biliFakeSubmit(request: AutomationRequest): Promise<AutomationResult> {
    const endpoint = deps.fakeEndpoint().trim()
    if (!endpoint) return failResult('biliFakeSubmit', '未配置本机假投稿服务')
    const plan = buildBiliPlan(request.payload)
    if (!plan.ready) return failResult('biliFakeSubmit', '投稿计划不完整，未发送', '本地校验未通过')
    try {
      const response = await deps.postJson(endpoint, plan)
      if (response.status < 200 || response.status >= 300) {
        return failResult('biliFakeSubmit', `假投稿服务返回 HTTP ${response.status}`, JSON.stringify(response.body))
      }
      return okResult('biliFakeSubmit', '假投稿服务已接收（未发往 B 站）', { plan, response: response.body })
    } catch (error) {
      return failResult('biliFakeSubmit', '假投稿服务不可达', error instanceof Error ? error.message : String(error))
    }
  }

  async function browserNavigate(request: AutomationRequest, hostWindow?: unknown): Promise<AutomationResult> {
    if (!deps.browserNavigate) return failResult('browserNavigate', '宿主未启用内置浏览器')
    try {
      const browser = await deps.browserNavigate(request.url ?? '', hostWindow)
      return okResult('browserNavigate', `已打开：${browser.url}`, { browser })
    } catch (error) {
      return failResult('browserNavigate', '内置浏览器跳转失败', error instanceof Error ? error.message : String(error))
    }
  }

  function browserControl(request: AutomationRequest, hostWindow?: unknown): AutomationResult {
    if (!deps.browserControl) return failResult('browserControl', '宿主未启用内置浏览器')
    const command = request.browserCommand ?? 'status'
    try {
      const browser = deps.browserControl(command, request.bounds, hostWindow)
      return okResult('browserControl', `浏览器指令：${command}`, { browser })
    } catch (error) {
      return failResult('browserControl', '浏览器控制失败', error instanceof Error ? error.message : String(error))
    }
  }

  async function browserCapture(hostWindow?: unknown): Promise<AutomationResult> {
    if (!deps.browserCapture) return failResult('browserCapture', '宿主未启用内置浏览器抓帧')
    try {
      const capture = await deps.browserCapture(hostWindow)
      return okResult('browserCapture', `已抓帧（${capture.width}×${capture.height}）`, { capture })
    } catch (error) {
      return failResult('browserCapture', '内置浏览器抓帧失败', error instanceof Error ? error.message : String(error))
    }
  }

  async function inputSimulate(request: AutomationRequest, hostWindow?: unknown): Promise<AutomationResult> {
    const input = request.input
    if (!input) return failResult('inputSimulate', '缺少键鼠动作载荷')
    if (input.target === 'dryRun') {
      return okResult('inputSimulate', `演练：${input.kind}${input.x !== undefined ? ` (${Math.round(input.x)}, ${Math.round(input.y ?? 0)})` : ''}${input.keys ? ` [${input.keys}]` : ''}${input.text ? ` "${input.text}"` : ''}`)
    }
    if (!deps.inputSimulate) return failResult('inputSimulate', '宿主未启用键鼠模拟通道')
    try {
      const message = await deps.inputSimulate(input, hostWindow)
      return okResult('inputSimulate', message)
    } catch (error) {
      return failResult('inputSimulate', '键鼠模拟失败', error instanceof Error ? error.message : String(error))
    }
  }

  function saveTemplate(request: AutomationRequest): AutomationResult {
    const payload = request.template
    if (!payload || !payload.name.trim() || !payload.dataUrl.startsWith('data:image/png;base64,')) {
      return failResult('saveTemplate', '模板名称或 PNG 数据无效')
    }
    if (!deps.saveTemplate) return failResult('saveTemplate', '宿主未启用模板保存')
    try {
      const template = deps.saveTemplate(payload)
      return okResult('saveTemplate', `已保存模板：${template.name}（共 ${template.count} 张）`, { template })
    } catch (error) {
      return failResult('saveTemplate', '模板保存失败', error instanceof Error ? error.message : String(error))
    }
  }

  return {
    async run(request, context) {
      const hostWindow = context?.window
      switch (request.action) {
        case 'harnessProbe':
          return await harnessProbe()
        case 'visionPlan':
          return await visionPlan(request)
        case 'biliDryRun':
          return await biliDryRun(request)
        case 'biliFakeSubmit':
          return await biliFakeSubmit(request)
        case 'browserNavigate':
          return await browserNavigate(request, hostWindow)
        case 'browserControl':
          return browserControl(request, hostWindow)
        case 'browserCapture':
          return await browserCapture(hostWindow)
        case 'inputSimulate':
          return await inputSimulate(request, hostWindow)
        case 'saveTemplate':
          return saveTemplate(request)
        default:
          return failResult(request.action, '未知的自动化命令')
      }
    }
  }
}
