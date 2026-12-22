
/**
 * ZCode 式模型服务卡（ZCode 化 M3）：归位「全局 AI」组顶部。
 *
 * 提供商预设 / 端点下拉 / 模型下拉 / 密钥（只写不读）/ 上下文自动识别徽标 + 手动覆盖 /
 * 获取模型按钮。
 * 写回仍走设置单源：连接三键写本组草稿（随卡片「保存并应用」落盘）。
 * 本组件不新增任何写路径，也不持有密钥明文回流。
 * 思考强度曾在卡内做过模型反馈档位拉条（M3），因端点普遍不提供可用档位 metadata、
 * 无法真实实现，已按用户反馈整体移除；该设置仍在「设置 → AI 校准」按原下拉维护。
 */
import { useState } from 'react'
import {
  PROVIDER_DEFAULT_MODEL,
  PROVIDER_PRESETS,
  fallbackCaps,
  fallbackModelIds,
  providerForBaseUrl,
  recommendOutputTokens
} from '../../../../../shared/ai-model-caps'
import type { SettingsSnapshot } from '../../../../../shared/contracts/settings'
import { Btn, Combo, useToast } from '../../../ui/primitives'
import type { SettingsApi } from '../api'
import type { SettingsValue } from '../schema/types'
import { contextLabel } from '../schema/context-label'

export interface ModelServiceCardProps {
  draft: Record<string, SettingsValue>
  snapshot: SettingsSnapshot | null
  disabled: boolean
  service: SettingsApi
  onFieldChange: (key: string, value: SettingsValue) => void
  onClearSecret: (key: string) => void
  onRefresh: () => void
}

const CUSTOM_ENDPOINT = '__custom__'

export function ModelServiceCard({
  draft,
  snapshot,
  disabled,
  service,
  onFieldChange,
  onClearSecret,
  onRefresh
}: ModelServiceCardProps) {
  const toast = useToast()
  const [discovering, setDiscovering] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)

  const baseUrl = String(draft['ai.baseUrl'] ?? '')
  const textModel = String(draft['ai.textModel'] ?? '')
  const manualContext = Number(draft['ai.contextTokens'] ?? 0) || 0
  const providerId = providerForBaseUrl(baseUrl)
  const preset = PROVIDER_PRESETS.find((item) => item.id === providerId) ?? PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1]
  const presetEndpoints = preset.endpoints.map((url) => url.replace(/\/+$/, ''))
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '')
  const isCustomEndpoint = !presetEndpoints.includes(normalizedBase)
  /** 下拉只列该提供商的预设地址 + 一个「自定义地址」入口；当前自定义值只在下方输入框里出现一次。 */
  const showCustomInput = isCustomEndpoint || customOpen

  const endpointOptions = [
    ...preset.endpoints.map((url) => ({ value: url, label: url })),
    { value: CUSTOM_ENDPOINT, label: '自定义地址…' }
  ]

  const discovered = snapshot?.ai.discovered ?? null
  const modelIds = [
    ...(discovered?.models ?? []).map((item) => item.id),
    ...fallbackModelIds(textModel || PROVIDER_DEFAULT_MODEL[providerId] || ''),
    ...(textModel ? [textModel] : [])
  ]
  const modelOptions = [...new Set(modelIds)].map((id) => ({ value: id, label: id }))

  // 只信端点真实返回的 metadata（source=endpoint）；source=fallback 是旧兜底表的派生值，
  // 统一按当前 fallbackCaps(model) 实时解析，升级兜底表后无需重新「获取模型」即可生效。
  const caps =
    discovered &&
    discovered.model === textModel &&
    discovered.source === 'endpoint' &&
    discovered.contextTokens > 0
      ? { tokens: discovered.contextTokens, source: 'endpoint' as const }
      : { tokens: fallbackCaps(textModel).contextTokens, source: 'fallback' as const }
  const contextBadge =
    manualContext > 0
      ? `手动覆盖 ${contextLabel(manualContext)}`
      : `自动识别 ${contextLabel(caps.tokens)} · 来源 ${caps.source === 'endpoint' ? '端点 metadata' : '启发兜底'}`
  // 数字框显示“实际生效值”：自动模式下直接显示识别值，避免出现「框里 0、注记 128K」的自相矛盾。
  const contextValue = manualContext > 0 ? manualContext : caps.tokens

  const keyConfigured = snapshot?.ai.secret.configured === true

  /**
   * 切换模型或刷新发现后：上下文与输出上限都归回自动模式（0 → 跟随当前模型能力实时解析）。
   * 输出上限自动值 = 模型最大输出（同模型端点 metadata 优先，其次兜底表 maxOutputTokens）。
   */
  const applyRecommendedCaps = (): void => {
    onFieldChange('ai.contextTokens', 0)
    onFieldChange('calibAdvanced.maxTokens', 0)
  }

  const runDiscover = async (): Promise<void> => {
    setDiscovering(true)
    const result = await service.discover({ baseUrl: normalizedBase, model: textModel })
    setDiscovering(false)
    onRefresh()
    if (!result.ok) {
      toast('模型发现', result.error ?? '模型发现失败', 'error')
      return
    }
    const matched = result.models.find((m) => m.id === textModel) as
      | { id: string; contextWindow?: number; maxOutputTokens?: number }
      | undefined
    const ctx = result.discovered?.contextTokens ?? matched?.contextWindow ?? fallbackCaps(textModel).contextTokens
    const out = recommendOutputTokens(textModel, matched?.maxOutputTokens)
    applyRecommendedCaps()
    if (result.source === 'endpoint') {
      toast(
        '模型发现',
        `端点返回 ${result.models.length} 个模型；已填入上下文 ${contextLabel(ctx)}、输出上限 ${out}，保存后生效。`,
        'success'
      )
    } else {
      toast(
        '模型发现',
        `端点未给可用 metadata，已按兜底表填入上下文 ${contextLabel(ctx)}、输出上限 ${out}，保存后生效。${result.error ?? ''}`,
        'warning'
      )
    }
  }

  return (
    <fieldset className="ms-card" disabled={disabled}>
      <div className="ms-row">
        <span className="ms-label">文本模型提供商</span>
        <div className="ms-ctl">
          <Combo
            value={providerId}
            options={PROVIDER_PRESETS.map((item) => ({ value: item.id, label: item.label }))}
            onChange={(id) => {
              const next = PROVIDER_PRESETS.find((item) => item.id === id)
              if (!next) return
              if (next.endpoints.length) onFieldChange('ai.baseUrl', next.endpoints[0])
            }}
          />
        </div>
      </div>

      <div className="ms-row">
        <span className="ms-label">API 请求地址</span>
        <div className="ms-ctl">
          <Combo
            value={isCustomEndpoint ? CUSTOM_ENDPOINT : normalizedBase}
            displayText={isCustomEndpoint ? '自定义地址' : undefined}
            options={endpointOptions}
            onChange={(value) => {
              if (value === CUSTOM_ENDPOINT) {
                setCustomOpen(true)
                return
              }
              setCustomOpen(false)
              onFieldChange('ai.baseUrl', value)
            }}
          />
          {showCustomInput ? (
            <input
              className="input ms-input"
              value={baseUrl}
              placeholder="https://…/v1（OpenAI 兼容）"
              onChange={(event) => onFieldChange('ai.baseUrl', event.target.value)}
            />
          ) : null}
        </div>
      </div>

      <div className="ms-row">
        <span className="ms-label">模型名称</span>
        <div className="ms-ctl">
          <Combo
            value={textModel}
            options={modelOptions.length ? modelOptions : [{ value: '', label: '（先获取模型或手填）' }]}
            onChange={(value) => {
              onFieldChange('ai.textModel', value)
              applyRecommendedCaps()
            }}
          />
          <Btn icon="sync" small disabled={discovering} onClick={() => void runDiscover()}>
            {discovering ? '识别中…' : '获取模型'}
          </Btn>
        </div>
      </div>

      <div className="ms-row">
        <span className="ms-label">API Key</span>
        <div className="ms-ctl">
          <input
            className="input ms-input"
            type="password"
            value={String(draft['ai.key'] ?? '')}
            placeholder={keyConfigured ? '已保存（留空则保持不变）' : '填写 API Key'}
            onChange={(event) => onFieldChange('ai.key', event.target.value)}
          />
          <Btn small disabled={!keyConfigured} onClick={() => onClearSecret('ai.key')}>
            清除密钥
          </Btn>
        </div>
      </div>

      <div className="ms-row">
        <span className="ms-label">上下文窗口</span>
        <div className="ms-ctl">
          <input
            className="input ms-num"
            type="number"
            min={0}
            max={2000000}
            step={1000}
            value={contextValue}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10)
              onFieldChange('ai.contextTokens', Number.isFinite(parsed) ? Math.max(0, parsed) : 0)
            }}
          />
          {manualContext > 0 ? (
            <Btn small onClick={() => onFieldChange('ai.contextTokens', 0)}>
              改回自动
            </Btn>
          ) : null}
          <span className="ms-note-line">{contextBadge}</span>
        </div>
      </div>

      <div className="ms-note-line ms-foot">
        配置 OpenAI 兼容接口，用于字幕校对、翻译与总结；密钥只写不读。连接改动随本卡「保存并应用」落盘；
        「获取模型」刷新模型列表 / 上下文的只读发现快照。思考强度不在本卡，见「设置 → AI 校准」。
      </div>
    </fieldset>
  )
}