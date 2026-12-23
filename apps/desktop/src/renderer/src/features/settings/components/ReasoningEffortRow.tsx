/**
 * 思考强度行：原位替换校准组 `calib.reasoningEffort` 的 schema 行。
 *
 * 普通档位来自当前文本模型与 Plan 端点的官方文档能力表；下拉底部直接提供
 * 「自定义」输入项（不再单独占一行）。填写自定义值时写入
 * `calibAdvanced.customReasoningEffort` 并原样下发；选择普通档位会清空自定义值。
 * 两个字段仍按原 schema 参与校验、dirty 与保存。
 */
import { Combo, FieldRow } from '../../../ui/primitives'
import { describeModelEffort, effortOptionsForModel } from '../../../../../shared/ai-model-caps'
import type { SettingsValue } from '../schema/types'

export interface ReasoningEffortRowProps {
  value: string
  model: string
  baseUrl: string
  customValue: string
  disabled: boolean
  onFieldChange: (key: string, value: SettingsValue) => void
}

export function ReasoningEffortRow({
  value,
  model,
  baseUrl,
  customValue,
  disabled,
  onFieldChange
}: ReasoningEffortRowProps) {
  const options = effortOptionsForModel(model, baseUrl).map((item) => ({
    value: item.value,
    label: item.label
  }))
  const note = model
    ? describeModelEffort(model, baseUrl, customValue)
    : '先选择文本模型和接口地址；档位会按该模型及平台 Plan 的官方文档自动更新，也可在下拉底部「自定义」直接填写任意值。'

  return (
    <FieldRow label="思考强度" note={note} className="effort-row">
      <div className="stg-field-body">
        <div className="stg-inline">
          <div className={`stg-control${disabled ? ' is-disabled' : ''}`}>
            <Combo
              value={value}
              options={options}
              displayText={
                options.length === 0 && customValue.trim() === ''
                  ? '未配置档位（可自定义）'
                  : undefined
              }
              onChange={(next) => {
                onFieldChange('calib.reasoningEffort', next)
                onFieldChange('calibAdvanced.customReasoningEffort', '')
              }}
              customOption={{
                label: '自定义',
                value: customValue,
                placeholder: '直接填写，如 ultra',
                disabled,
                onChange: (next) => onFieldChange('calibAdvanced.customReasoningEffort', next)
              }}
            />
          </div>
        </div>
      </div>
    </FieldRow>
  )
}