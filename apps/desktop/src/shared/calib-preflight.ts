/**
 * 字幕校准「开始前校验」单一真源（主进程 preflight 与渲染层按钮状态共用）。
 *
 * 只做纯字符串/配置判断，不触碰文件系统：
 * - 主进程在存在性检查之后调用，补齐 .srt/输出路径/AI/集群等规则；
 * - 校准页用同一函数决定按钮禁用原因并显示在按钮上方，避免前后端规则漂移。
 */
export interface CalibStartValidationInput {
  src: string
  out?: string
  ai: {
    enabled: boolean
    baseUrl: string
    textModel: string
    /** 是否已配置密钥（渲染层由 AiSettingsView.secret.configured 派生，主进程由 settings.ai.key.trim() 派生）。 */
    keyConfigured: boolean
  }
  calib: {
    clusterEnabled: boolean
    clusterModels: string[]
  }
}

export function isAbsoluteLocalPath(p: string): boolean {
  const s = p.trim()
  return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]/.test(s) || s.startsWith('/')
}

function normalizeForCompare(p: string): string {
  const s = p.trim().replace(/\\/g, '/')
  const unc = s.startsWith('//')
  const drive = /^([A-Za-z]):\//.exec(s)
  const fold = unc || Boolean(drive)
  const prefix = unc ? '//' : drive ? `${drive![1].toLowerCase()}:/` : s.startsWith('/') ? '/' : ''
  const rest = unc ? s.slice(2) : drive ? s.slice(3) : s.startsWith('/') ? s.slice(1) : s
  const parts: string[] = []
  for (const seg of rest.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
      continue
    }
    parts.push(fold ? seg.toLowerCase() : seg)
  }
  return prefix + parts.join('/')
}

export function sameLocalPath(a: string, b: string): boolean {
  return normalizeForCompare(a) === normalizeForCompare(b)
}

/** 返回阻断开始的第一个原因；全部通过返回 null。 */
export function validateCalibStart(input: CalibStartValidationInput): string | null {
  const src = (input.src ?? '').trim()
  if (!src) return '请先选择 .srt 字幕文件'
  if (!/\.srt$/i.test(src)) return `源字幕必须是 .srt 文件：${src}`

  const out = (input.out ?? '').trim()
  if (out) {
    if (!isAbsoluteLocalPath(out)) return `输出路径必须是绝对路径：${out}`
    if (!/\.srt$/i.test(out)) return `输出路径必须是 .srt 文件：${out}`
    if (sameLocalPath(out, src)) return '输出路径不能与源字幕相同，请另选输出文件名'
  }

  if (input.ai.enabled === false) return '全局 AI 未启用：请在「设置 → 全局 AI」开启后再开始校准'
  if (!input.ai.baseUrl.trim() || !input.ai.textModel.trim()) {
    return 'AI 配置不完整：请在「设置 → 全局 AI」填写接口地址与模型名'
  }
  if (!input.ai.keyConfigured) return '尚未配置 AI 密钥：请在「设置 → 全局 AI」填写密钥后重试'

  if (input.calib.clusterEnabled) {
    const models = (input.calib.clusterModels ?? []).map((m) => m.trim()).filter(Boolean)
    if (models.length === 0) {
      return '集群模式已开启但未配置集群成员模型：请在「设置 → 集群成员模型」填写至少一个模型名'
    }
    const mainModel = input.ai.textModel.trim()
    if (!models.some((name) => name !== mainModel)) {
      return '集群成员模型不能与主模型相同：请在设置页填写至少一个不同的参考模型'
    }
  }
  return null
}
