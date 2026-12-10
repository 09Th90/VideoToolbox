// @version 4.22.5

/**
 * 决策模型（Jev）子段：总闸（与顶部「Jev 影子决策」联动）、模式、独立凭据、
 * 区域端点、连通测试、第二音色影子。
 *
 * 落盘口径：decision 分区走 config.save（config 路由），页面回显以 config.values.decision
 * 为唯一真源；独立凭据只写不回填明文，留空表示保留原凭据。
 */
import { useEffect, useState } from 'react'
import type { FeatureConfigApi } from '../../../app/feature-types'
import type { DecisionMode } from '../../../../../shared/settings-v2'
import { DECISION_ENDPOINTS } from '../../../../../shared/settings-v2'
import { Btn, Card, Combo, FieldRow, Switch, useToast } from '../../../ui/primitives'
import type { SettingsApi } from '../api'

const MODE_OPTIONS: { value: DecisionMode; label: string }[] = [
  { value: 'shadow', label: '影子模式 shadow（只留证据，不改字幕）' },
  { value: 'assist', label: '辅助模式 assist（需门禁验证）' },
  { value: 'auto', label: '自动模式 auto（需门禁验证）' }
]

const ENDPOINT_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: '默认（回落全局 AI 接口地址）' },
  { value: DECISION_ENDPOINTS[1], label: '百炼 · 北京' },
  { value: DECISION_ENDPOINTS[2], label: '百炼 · 新加坡' }
]

interface DecisionSectionProps {
  service: SettingsApi
  config: FeatureConfigApi
}

export function DecisionSection({ service, config }: DecisionSectionProps) {
  const toast = useToast()
  const source = config.values.decision

  const [enabled, setEnabled] = useState<boolean>(source.enabled)
  const [mode, setMode] = useState<DecisionMode>(source.mode)
  const [baseUrl, setBaseUrl] = useState<string>(source.baseUrl ?? '')
  const [secretDraft, setSecretDraft] = useState<string>('')
  const [secondVoice, setSecondVoice] = useState<boolean>(source.secondVoice ?? false)
  const [testing, setTesting] = useState(false)
  const [notice, setNotice] = useState<{ level: 'ok' | 'err' | 'info'; text: string } | null>(null)

  // 配置被外部（保存 / 重置）刷新后，回显以配置为唯一真源。
  useEffect(() => {
    setEnabled(source.enabled)
    setMode(source.mode)
    setBaseUrl(source.baseUrl ?? '')
    setSecondVoice(source.secondVoice ?? false)
  }, [source.enabled, source.mode, source.baseUrl, source.secondVoice])

  const configured = Boolean(source.secret && source.secret.trim().length > 0)

  const persist = async (patch: Partial<typeof source>): Promise<boolean> => {
    try {
      await config.save({ decision: { ...source, ...patch } })
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      toast('决策模型', message, 'error')
      setNotice({ level: 'err', text: message })
      return false
    }
  }

  const onEnabled = async (next: boolean): Promise<void> => {
    setEnabled(next)
    const ok = await persist({ enabled: next })
    if (ok) {
      setNotice({ level: 'ok', text: next ? '决策模型已开启。' : 'Jev 已关闭，不会发起结构化决策请求。' })
      toast('决策模型', next ? '决策模型已开启' : '决策模型已关闭', next ? 'success' : 'info')
    } else {
      setEnabled(source.enabled)
    }
  }

  const onMode = async (next: string): Promise<void> => {
    const value = next as DecisionMode
    setMode(value)
    const ok = await persist({ mode: value })
    if (!ok) setMode(source.mode)
  }

  const onEndpoint = async (next: string): Promise<void> => {
    setBaseUrl(next)
    const ok = await persist({ baseUrl: next })
    if (!ok) setBaseUrl(source.baseUrl ?? '')
  }

  const onSecondVoice = async (next: boolean): Promise<void> => {
    setSecondVoice(next)
    const ok = await persist({ secondVoice: next })
    if (!ok) setSecondVoice(source.secondVoice ?? false)
  }

  const saveSecret = async (): Promise<void> => {
    const trimmed = secretDraft.trim()
    if (!trimmed) {
      setNotice({ level: 'info', text: '独立凭据留空：调用时回落全局 AI 密钥，未改动已保存凭据。' })
      return
    }
    const ok = await persist({ secret: trimmed })
    if (ok) {
      setSecretDraft('')
      setNotice({ level: 'ok', text: '独立凭据已保存。' })
      toast('独立凭据', '已保存', 'success')
    }
  }

  const testDecision = async (): Promise<void> => {
    setTesting(true)
    setNotice(null)
    // 决策专用探测通道不在本轮 8 个动作内；复用全局 AI 连通测试做预检，
    // 失败原因原样展示，不把未通过包成成功。
    const result = await service.test('ai')
    setTesting(false)
    if (result.ok) {
      setNotice({ level: 'ok', text: `预检通过：${result.message}` })
      toast('测试决策模型', `通过：${result.message}`, 'success')
    } else {
      setNotice({ level: 'err', text: `预检未通过：${result.message}` })
      toast('测试决策模型', result.message, 'error')
    }
  }

  return (
    <Card title="决策模型（Jev · 预览）" caption="百炼 System One 结构化决策；总闸默认关闭，影子模式只追加证据，不改字幕" className="stg-card">
      <FieldRow label="Jev 影子决策">
        <Switch checked={enabled} onChange={(next) => void onEnabled(next)} />
      </FieldRow>
      <div className="field-note stg-sub-note">
        {enabled ? 'Jev 已开启，影子模式只追加证据，不改字幕。' : 'Jev 已关闭，不会发起结构化决策请求。'}
      </div>

      <FieldRow label="决策模型启用">
        <Switch checked={enabled} onChange={(next) => void onEnabled(next)} />
      </FieldRow>

      {enabled ? (
        <FieldRow label="决策模式">
          <Combo value={mode} options={MODE_OPTIONS} onChange={(next) => void onMode(next)} />
        </FieldRow>
      ) : null}

      <FieldRow label="独立凭据（可选）">
        <input
          className="input grow"
          type="password"
          value={secretDraft}
          placeholder={configured ? '已配置（留空保持不变）' : '未配置（调用时回落全局 AI 密钥）'}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setSecretDraft(event.target.value)}
        />
        <Btn small icon="save" onClick={() => void saveSecret()}>
          保存凭据
        </Btn>
      </FieldRow>
      <div className="field-note stg-sub-note">
        {configured ? '已配置独立凭据；留空保存表示保留原凭据。' : '未配置（调用时回落全局 AI 密钥）'}
      </div>

      {enabled ? (
        <FieldRow label="区域端点">
          <Combo value={baseUrl} options={ENDPOINT_OPTIONS} onChange={(next) => void onEndpoint(next)} />
        </FieldRow>
      ) : null}

      <div className="hrow stg-actions">
        <Btn icon="send" disabled={testing} onClick={() => void testDecision()}>
          {testing ? '测试中…' : '测试决策模型'}
        </Btn>
      </div>

      <FieldRow label="第二音色影子（前瞻）">
        <Switch checked={secondVoice} onChange={(next) => void onSecondVoice(next)} />
      </FieldRow>
      <div className="field-note stg-sub-note">
        影子输出只写证据不改字幕；当前模型未下载（开启后自动降级为待对齐）
      </div>

      {notice ? <div className={`stg-notice is-${notice.level === 'ok' ? 'ok' : notice.level === 'err' ? 'error' : 'info'}`}>{notice.text}</div> : null}
    </Card>
  )
}
