/**
 * 单个设置字段的渲染。
 *
 * 只按 field.type 分派，不认识任何具体 key（ai.key / asr.mode 之类都不在这里出现），
 * 所以新增一个声明式设置项不需要改这个文件。
 */
import type { ReactNode } from 'react'
import type { SecretState } from '../../../../../shared/types'
import { Btn, Combo, FieldRow, Switch } from '../../../ui/primitives'
import type { SettingsField, SettingsValue } from '../schema/types'
import { secretStateLabel } from '../runtime/secret'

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
  onMigrateChange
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
    control = (
      <div className={`stg-control${disabled ? ' is-disabled' : ''}`}>
        <Combo value={String(value)} options={field.options} onChange={(next) => onChange(next)} />
      </div>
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
      </>
    )
  } else {
    control = (
      <input
        className="input"
        value={String(value)}
        placeholder={field.placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    )
  }

  return (
    <FieldRow label={label} note={field.note}>
      <div className="stg-field-body">
        <div className="stg-inline">{control}</div>
        {field.migrateLabel ? (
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
        ) : null}
        {field.confirm ? (
          <label className={`stg-confirm${confirmChecked ? ' is-on' : ''}`}>
            <input
              type="checkbox"
              checked={confirmChecked}
              disabled={disabled}
              onChange={(event) => onConfirmChange?.(event.target.checked)}
            />
            <span>{field.confirm}</span>
          </label>
        ) : null}
      </div>
    </FieldRow>
  )
}
