/**
 * 「输出（单次上限）」自动匹配行：原位替换校准组 `calibAdvanced.maxTokens` 的 schema 行。
 *
 * 口径与「全局 AI → 上下文窗口」一致：
 * - 0 = 自动：跟随当前文本模型最大输出（同模型端点 metadata 优先，其次兜底表 maxOutputTokens）；
 * - >0 = 手动覆盖 512–1048576。
 * 输入框显示实际生效值，注记写明来源；字段本身仍按 schema（min 0 / max 1048576）参与校验、dirty 与保存。
 */
import { Btn, FieldRow } from '../../../ui/primitives'
import { autoOutputCaps, endpointOutputCapOf } from '../../../../../shared/ai-model-caps'
import type { SettingsSnapshot } from '../../../../../shared/contracts/settings'
import type { SettingsValue } from '../schema/types'
import { contextLabel } from '../schema/context-label'

export interface OutputCapRowProps {
  draft: Record<string, SettingsValue>
  snapshot: SettingsSnapshot | null
  disabled: boolean
  onFieldChange: (key: string, value: SettingsValue) => void
}

export function OutputCapRow({ draft, snapshot, disabled, onFieldChange }: OutputCapRowProps) {
  const textModel = String(draft['ai.textModel'] ?? '')
  const manual = Number(draft['calibAdvanced.maxTokens'] ?? 0) || 0
  const discovered = snapshot?.ai.discovered ?? null
  const caps = autoOutputCaps(textModel, endpointOutputCapOf(discovered, textModel))
  const value = manual > 0 ? manual : caps.tokens
  const badge =
    manual > 0
      ? `手动覆盖 ${contextLabel(manual)}`
      : `自动匹配 ${caps.tokens} · 来源 ${caps.source === 'endpoint' ? '端点 metadata' : '启发兜底'}`
  return (
    <FieldRow
      className="oc-row"
      label="输出（单次上限）"
      note="0 = 自动匹配当前文本模型的最高输出（如 deepseek-v4.1-flash → 393216）；手动填 512–1048576 即固定覆盖。"
    >
      <div className="stg-field-body">
        <div className="stg-inline">
          <input
            className="input"
            type="number"
            min={0}
            max={1048576}
            step={1024}
            disabled={disabled}
            aria-label="输出（单次上限）"
            value={value}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10)
              onFieldChange('calibAdvanced.maxTokens', Number.isFinite(parsed) ? Math.max(0, parsed) : 0)
            }}
          />
          {manual > 0 ? (
            <Btn small disabled={disabled} onClick={() => onFieldChange('calibAdvanced.maxTokens', 0)}>
              改回自动
            </Btn>
          ) : null}
        </div>
        <span className="oc-badge">{badge}</span>
      </div>
    </FieldRow>
  )
}