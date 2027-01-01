/**
 * 设置域唯一 canonical schema。
 *
 * 写入路径只接受这里声明的规范值；旧别名仅允许出现在存储读取迁移与 UI 展示适配层。
 */
import type { AsrProtocol, CalibEffort, CalibSettingsStyle } from './contracts/settings'

/** AI 校准风格 canonical 值。'' = 自动（推荐）。 */
export const CALIB_SETTINGS_STYLES = ['', 'term-locked', 'rewrite'] as const

/** AI 校准思考强度 canonical 值。 */
export const CALIB_SETTINGS_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/** ASR 协议 canonical 值；界面只保存这些键，展示标签留在渲染层。 */
export const ASR_PROTOCOLS = [
  'auto',
  'openai',
  'azure',
  'chat_audio',
  'deepgram',
  'elevenlabs',
  'gemini',
  'volcengine',
  'assemblyai',
  'dashscope_realtime',
  'dashscope_native',
  'dashscope_filetrans'
] as const

/** 密钥补丁在 canonical 协议里的字段名。 */
export const SETTINGS_SECRET_PATCH_FIELD = 'secret'

const LEGACY_CALIB_STYLE: Readonly<Record<string, CalibSettingsStyle>> = {
  auto: '',
  term: 'term-locked'
}

const LEGACY_CALIB_EFFORT: Readonly<Record<string, CalibEffort>> = {
  低: 'low',
  中: 'medium',
  高: 'high',
  极高: 'xhigh',
  极致: 'max'
}

const LEGACY_ASR_PROTOCOL: Readonly<Record<string, AsrProtocol>> = {
  dashscope: 'chat_audio',
  '自动识别（推荐）': 'auto',
  'OpenAI Whisper 兼容': 'openai',
  'Azure OpenAI': 'azure',
  'Chat 音频转写（百炼 / MiMo）': 'chat_audio',
  Deepgram: 'deepgram',
  'ElevenLabs Scribe': 'elevenlabs',
  'Google Gemini': 'gemini',
  '火山引擎（豆包）': 'volcengine',
  AssemblyAI: 'assemblyai',
  '百炼实时（WebSocket）': 'dashscope_realtime',
  '百炼原生（ASR 专用端点）': 'dashscope_native',
  '百炼 Filetrans（异步转写）': 'dashscope_filetrans',
  '百炼异步文件转写': 'dashscope_filetrans'
}

export function isCanonicalCalibStyle(value: unknown): value is CalibSettingsStyle {
  return typeof value === 'string' && (CALIB_SETTINGS_STYLES as readonly string[]).includes(value)
}

/** Hermes/分仓校准风格枚举（只出现在边界转换，不写入主仓 canonical 设置）。 */
export type HermesCalibStyle = 'smart' | 'term' | 'rewrite'

/** 主仓 canonical 风格 → Hermes 风格：'' ↔ smart、term-locked ↔ term。 */
export function calibStyleToHermes(value: CalibSettingsStyle | string | null | undefined): HermesCalibStyle {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === 'term-locked' || raw === 'term') return 'term'
  if (raw === 'rewrite') return 'rewrite'
  return 'smart'
}

/** Hermes 风格 → 主仓 canonical 风格：smart → ''、term → term-locked。 */
export function calibStyleFromHermes(value: unknown): CalibSettingsStyle {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (raw === 'term' || raw === 'term-locked') return 'term-locked'
  if (raw === 'rewrite') return 'rewrite'
  return ''
}

export interface HermesEffortMapping {
  thinking: boolean
  effort: CalibEffort
}

/**
 * Hermes/端点思考档位 → 主仓 canonical 设置。
 *
 * 主仓磁盘只写 low..max 五档；Hermes 传来的 none/minimal 在边界归一：
 * - none：关闭 thinking，落最低档 low；
 * - minimal：开启 thinking，落最低档 low；
 * - 其它未知值不伪造档位，回落到默认 high（保留调用方 thinking 默认值）。
 */
export function normalizeHermesCalibEffort(
  value: unknown,
  thinkingFallback = true,
  effortFallback: CalibEffort = 'high'
): HermesEffortMapping {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!raw) return { thinking: thinkingFallback, effort: effortFallback }
  if (raw === 'none' || raw === 'off' || raw === 'disabled') return { thinking: false, effort: 'low' }
  if (raw === 'minimal') return { thinking: true, effort: 'low' }
  const migrated = migrateCalibEffort(raw)
  return { thinking: thinkingFallback, effort: migrated ?? effortFallback }
}

/** 主仓 canonical 档位 → Hermes/请求层档位（不产生 none/minimal）。 */
export function calibEffortToHermes(value: CalibEffort): CalibEffort {
  return isCanonicalCalibEffort(value) ? value : 'high'
}

export function isCanonicalCalibEffort(value: unknown): value is CalibEffort {
  return typeof value === 'string' && (CALIB_SETTINGS_EFFORTS as readonly string[]).includes(value)
}

export function isCanonicalAsrProtocol(value: unknown): value is AsrProtocol {
  return typeof value === 'string' && (ASR_PROTOCOLS as readonly string[]).includes(value)
}

/**
 * 旧存储 / 旧快照风格迁移：只由读取迁移层调用；非法值返回 null。
 */
export function migrateCalibStyle(value: unknown): CalibSettingsStyle | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (isCanonicalCalibStyle(raw)) return raw
  return LEGACY_CALIB_STYLE[raw] ?? null
}

/** 旧存储 / 旧快照中文强度迁移；非法值返回 null。 */
export function migrateCalibEffort(value: unknown): CalibEffort | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (isCanonicalCalibEffort(raw)) return raw
  return LEGACY_CALIB_EFFORT[raw] ?? null
}

/** 旧存储 / 旧快照协议迁移：仅用于读取迁移，不用于补丁写入校验。 */
export function migrateAsrProtocol(value: unknown): AsrProtocol | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (isCanonicalAsrProtocol(raw)) return raw
  return LEGACY_ASR_PROTOCOL[raw] ?? LEGACY_ASR_PROTOCOL[raw.toLowerCase()] ?? null
}

export function asrProtocolLabel(value: AsrProtocol | string): string {
  const labels: Readonly<Record<string, string>> = {
    auto: '自动识别（推荐）',
    openai: 'OpenAI Whisper 兼容',
    azure: 'Azure OpenAI',
    chat_audio: 'Chat 音频转写（百炼 / MiMo）',
    deepgram: 'Deepgram',
    elevenlabs: 'ElevenLabs Scribe',
    gemini: 'Google Gemini',
    volcengine: '火山引擎（豆包）',
    assemblyai: 'AssemblyAI',
    dashscope_realtime: '百炼实时（WebSocket）',
    dashscope_native: '百炼原生（ASR 专用端点）',
    dashscope_filetrans: '百炼 Filetrans（异步转写）'
  }
  return labels[value] ?? value
}