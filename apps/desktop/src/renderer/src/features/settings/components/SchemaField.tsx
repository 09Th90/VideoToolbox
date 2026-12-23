
/**
 * 单个设置字段的渲染。
 *
 * 只按 field.type 分派，不认识任何具体 key（ai.key / asr.mode 之类都不在这里出现），
 * 所以新增一个声明式设置项不需要改这个文件。
 */
import type { ReactNode } from 'react'
import type { SecretState } from '../../../../../shared/contracts/settings'
import { Btn, Combo, FieldRow, Slider, Spin, Switch } from '../../../ui/primitives'
import { Icon } from '../../../ui/Icon'
import type { SettingsField, SettingsValue } from '../schema/types'
import { secretStateLabel } from '../runtime/secret'

/** 行卡片模式下的默认图标：声明了 icon 就用声明的。 */
function iconOf(field: SettingsField): string {
  if (field.icon) return field.icon
  switch (field.type) {
    case 'enum':
      return 'list'
    case 'boolean':
      return 'settings'
    case 'number':
      return 'settings'
    case 'path':
      return 'folder'
    case 'secret':
      return 'certificate'
    default:
      return 'document'
  }
}

export interface SchemaFieldProps {
  field: SettingsField
  value: SettingsValue
  /** 仅 secret 使用：是否临时取消掩码（默认 false，即掩码）。 */
  revealed: boolean
  onReveal: (revealed: boolean) => void
  onChange: (value: SettingsValue) => void
  onBrowse: (field: SettingsField) => void
  /** 设置服务未就绪 / 读取失败时整组禁用。 */
  disabled?: boolean
  /** path 字段正在打开目录对话框。 */
  browsing?: boolean
  /** secret 的只读状态：只显示「已配置 / 未配置」，不含服务端密钥。 */
  secretState?: SecretState
  /** secret 已被标记为「保存时清除服务端密钥」。 */
  cleared?: boolean
  onClearSecret?: () => void
  /** confirm 字段：确认框是否已勾选（默认 false，不持久化）。 */
  confirmChecked?: boolean
  onConfirmChange?: (checked: boolean) => void
  /** migrate 字段：迁移开关是否已勾选（默认 false，不持久化）。 */
  migrateChecked?: boolean
  onMigrateChange?: (checked: boolean) => void
  /** number 快捷档：点击后直接写入并保存。 */
  onChipSave?: (key: string, value: SettingsValue) => void
  /**
   * 排版母版：plain = 卡片里的紧凑表单行（默认）；row = refs 的行卡片
   * （图标 + 名称 + 说明 + 右侧控件，每条字段各占一行白卡）。
   */
  variant?: 'plain' | 'row'
}

export function SchemaFieldRow({
  field,
  value,
  revealed,
  onReveal,
  onChange,
  onBrowse,
  disabled = false,
  browsing = false,
  secretState,
  cleared = false,
  onClearSecret,
  confirmChecked = false,
  onConfirmChange,
  migrateChecked = false,
  onMigrateChange,
  onChipSave,
  variant = 'plain'
}: SchemaFieldProps) {
  const label: ReactNode = (
    <>
      {field.label}
      {field.apply === 'restart' ? (
        <span className="stg-badge" title="保存后需重启程序才完全生效">重启生效</span>
      ) : null}
    </>
  )

  let control: ReactNode

  if (field.type === 'boolean') {
    control = (
      <Switch
        checked={value === true}
        disabled={disabled}
        onChange={(checked) => onChange(checked)}
      />
    )
  } else if (field.type === 'enum') {
    control =
      field.options.length > 0 ? (
        <div className={`stg-control${disabled ? ' is-disabled' : ''}`}>
          <Combo value={String(value)} options={field.options} onChange={(next) => onChange(next)} />
        </div>
      ) : (
        <span className="field-note">当前模型没有可选档位</span>
      )
  } else if (field.type === 'secret') {
    control = (
      <>
        <span
          className={`stg-secret-state${secretState?.configured ? ' is-on' : ' is-off'}`}
          title="服务端密钥状态；旧密钥不会回传渲染层"
        >
          {secretStateLabel(secretState)}
        </span>
        <input
          className="input"
          type={revealed ? 'text' : 'password'}
          value={String(value)}
          placeholder={field.placeholder ?? '留空保持不变'}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <Btn
          small
          icon="eye"
          disabled={disabled || String(value).length === 0}
          onClick={() => onReveal(!revealed)}
          title={revealed ? '重新掩码' : '临时显示新输入的明文'}
        >
          {revealed ? '掩码' : '显示'}
        </Btn>
        {secretState?.configured || cleared ? (
          <Btn
            small
            icon="trash"
            disabled={disabled}
            onClick={onClearSecret}
            title={cleared ? '撤销本次清除标记' : '保存后删除服务端已保存的密钥'}
          >
            {cleared ? '撤销清除' : '清除已保存密钥'}
          </Btn>
        ) : null}
        {cleared ? <span className="field-note">已标记清除：点「保存并应用」后才删除服务端密钥。</span> : null}
      </>
    )
  } else if (field.type === 'number') {
    const numeric = typeof value === 'number' ? value : Number(value)
    const safeValue = Number.isFinite(numeric) ? numeric : (field.min ?? 0)
    if (field.widget === 'slider') {
      const min = field.min ?? 0
      const max = field.max ?? 100
      // 0–100 是百分比量（界面美化那几档），沿用「▬▬ 42%」；
      // 其它量程（如线程数 1–16）按 refs 显示成「16 ▬▬」，不带百分号。
      const percentScale = min === 0 && max === 100
      // 复用全局滑杆：填充宽度按圆点可走区间算，绿条右端始终压在圆心。
      control = (
        <Slider
          value={safeValue}
          min={min}
          max={max}
          step={field.step ?? 1}
          disabled={disabled}
          ariaLabel={field.label}
          showValue
          valueText={percentScale ? undefined : String(Math.round(safeValue))}
          valueFirst={!percentScale}
          onChange={(next) => onChange(next)}
        />
      )
    } else {
      control =
        field.min !== undefined && field.max !== undefined ? (
          <Spin
            value={safeValue}
            min={field.min}
            max={field.max}
            step={field.step}
            onChange={(next) => onChange(next)}
          />
        ) : (
          <input
            className="input grow"
            type="number"
            value={String(safeValue)}
            placeholder={field.placeholder}
            step={field.step}
            disabled={disabled}
            onChange={(event) => {
              const next = Number(event.target.value)
              // 空输入不写回 NaN，避免把非法数字塞进配置。
              if (Number.isFinite(next)) onChange(next)
            }}
          />
        )
    }
  } else if (field.type === 'path') {
    control = (
      <>
        <input
          className="input grow"
          value={String(value)}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        {field.browse ? (
          <Btn
            icon="folder"
            disabled={disabled || browsing}
            onClick={() => onBrowse(field)}
          >
            {browsing ? '选择中…' : '浏览…'}
          </Btn>
        ) : null}
        {field.clearable ? (
          <Btn
            icon="trash"
            disabled={disabled || String(value).length === 0}
            onClick={() => onChange('')}
            title="清除背景图，回落到全局背景"
          >
            清除
          </Btn>
        ) : null}
      </>
    )
  } else {
    control = (
      <input
        className="input grow"
        value={String(value)}
        placeholder={field.placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    )
  }

  const chipsNode =
    field.chips && field.chips.length > 0 ? (
      <div className="stg-chips">
        {field.chips.map((chip) => (
          <button
            key={chip.label}
            type="button"
            className={`stg-chip${Number(value) === chip.value ? ' is-on' : ''}`}
            disabled={disabled}
            onClick={() => onChipSave?.(field.key, chip.value)}
          >
            {chip.label}
          </button>
        ))}
      </div>
    ) : null

  const migrateNode = field.migrateLabel ? (
    <label className={`stg-migrate${migrateChecked ? ' is-on' : ''}`}>
      <input
        type="checkbox"
        checked={migrateChecked}
        disabled={disabled}
        onChange={(event) => onMigrateChange?.(event.target.checked)}
      />
      <span>
        {field.migrateLabel}
        {field.migrateNote ? <em className="stg-migrate-note">{field.migrateNote}</em> : null}
      </span>
    </label>
  ) : null

  const confirmNode = field.confirm ? (
    <label className={`stg-confirm${confirmChecked ? ' is-on' : ''}`}>
      <input
        type="checkbox"
        checked={confirmChecked}
        disabled={disabled}
        onChange={(event) => onConfirmChange?.(event.target.checked)}
      />
      <span>{field.confirm}</span>
    </label>
  ) : null

  if (variant === 'row') {
    const desc = field.description ?? ''
    return (
      <div className={`stg-row${disabled ? ' is-disabled' : ''}`}>
        <span className="stg-row-icon" aria-hidden="true">
          <Icon name={iconOf(field)} />
        </span>
        <div className="stg-row-text">
          <div className="stg-row-label">{label}</div>
          {desc ? <div className="stg-row-desc">{desc}</div> : null}
        </div>
        <div className="stg-row-ctl">
          <div className="stg-inline">{control}</div>
          {chipsNode}
          {migrateNode}
          {confirmNode}
        </div>
      </div>
    )
  }

  return (
    <FieldRow
      label={label}
      className={field.chips && field.chips.length > 0 ? 'has-chips' : undefined}
    >
      <div className="stg-field-body">
        <div className="stg-inline">{control}</div>
        {chipsNode}
        {migrateNode}
        {confirmNode}
      </div>
    </FieldRow>
  )
}
