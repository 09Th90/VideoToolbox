// @version 4.22.5

/**
 * 自动化命令后端（automation:command）。
 *
 * 四个动作都走真实实现，没有任何「假按钮」：
 * - harnessProbe   → Python CLI `status --json`（环境 / AI 配置自检）
 * - visionPlan     → Python CLI `info --json --file <素材>` 取时长，再按粒度切镜头
 * - biliDryRun     → Python CLI `bili-submit --dry-run --json --material <目录>`
 *                    （没有素材目录时退化为纯本地校验，明确说明只做了本地校验）
 * - biliFakeSubmit → 把计划 POST 给本机假服务（默认 127.0.0.1:8791），
 *                    **永不请求 B 站**；假服务没起就如实失败
 *
 * 依赖全部注入：单测不会启动 Python、不会发网络请求。
 */
import type {
  AutomationBiliPayload,
  AutomationBiliPlan,
  AutomationRequest,
  AutomationResult,
  AutomationVisionPlan
} from '../../shared/types'

export interface AutomationDeps {
  /** 调 Python CLI 并拿 JSON 信封；runner 由调用方注入。 */
  callPythonJson(args: readonly string[], label: string): Promise<Record<string, unknown>>
  /** 文件是否存在（素材 / 视频）。 */
  exists(path: string): boolean
  /** POST JSON 到本机假服务。 */
  postJson(url: string, body: unknown): Promise<{ status: number; body: unknown }>
  /** 假服务地址；空串表示未启用。 */
  fakeEndpoint(): string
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
  run(request: AutomationRequest): Promise<AutomationResult>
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

  return {
    async run(request) {
      switch (request.action) {
        case 'harnessProbe':
          return await harnessProbe()
        case 'visionPlan':
          return await visionPlan(request)
        case 'biliDryRun':
          return await biliDryRun(request)
        case 'biliFakeSubmit':
          return await biliFakeSubmit(request)
        default:
          return failResult(request.action, '未知的自动化命令')
      }
    }
  }
}
