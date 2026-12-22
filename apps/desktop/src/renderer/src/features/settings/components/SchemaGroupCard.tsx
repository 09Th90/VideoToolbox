
/**
 * 一个声明式分组 = 一张卡片。
 *
 * 卡片只做四件事：按 schema 循环字段、套用条件显示、提供保存 / 还原、渲染
 * schema 里声明的 test / sample 动作。没有针对任何 key 的硬编码。
 */
import { Fragment, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  SecretState,
  SettingsTestResult
} from '../../../../../shared/contracts/settings'
import { Btn, Card, Modal } from '../../../ui/primitives'
import type { SettingsField, SettingsGroup, SettingsValue } from '../schema/types'
import { isFieldVisible } from '../runtime/config'
import type { SettingsRoute } from '../runtime/routes'
import { routeLabel } from '../runtime/routes'
import { SchemaFieldRow } from './SchemaField'

export interface SchemaGroupNotice {
  level: 'info' | 'ok' | 'warning' | 'error'
  text: string
}

export interface SchemaGroupCardProps {
  group: SettingsGroup
  route: SettingsRoute | 'mixed'
  draft: Record<string, SettingsValue>
  dirty: boolean
  /** 设置服务未就绪 / 失败时禁用整组（未迁分组不受影响）。 */
  disabled?: boolean
  saving?: boolean
  /** 已勾选确认框的字段 key。 */
  acknowledged: Record<string, boolean>
  /** 迁移开关的字段 key（默认 false，不持久化）。 */
  migrations: Record<string, boolean>
  /** 有未保存改动、必须先确认的字段。 */
  pendingConfirm: SettingsField[]
  /** 正在打开目录对话框的字段 key。 */
  browsingKey: string | null
  secretStates: Record<string, SecretState | undefined>
  /** 已标记「保存时清除服务端密钥」的字段 key。 */
  clearedSecrets: Record<string, boolean>
  testState: 'idle' | 'running'
  testResult?: SettingsTestResult
  /** 本组上次保存时改动的重启生效字段数量。 */
  savedRestart: number
  notice?: SchemaGroupNotice
  onFieldChange: (key: string, value: SettingsValue) => void
  onBrowse: (field: SettingsField) => void
  onAcknowledge: (key: string, checked: boolean) => void
  onMigrateChange: (key: string, checked: boolean) => void
  onClearSecret: (key: string) => void
  onSave: () => void
  onReset: () => void
  onTest: () => void
  onChipSave?: (key: string, value: SettingsValue) => void
  /** ZCode 化：组顶自定义块（如全局 AI 的模型服务卡）；schema 字段仍保留作单源与契约。 */
  customBlock?: ReactNode
  /** 自定义块已接管的字段 key：不再重复渲染 schema 行，但保留在组内参与 dirty / 保存路由。 */
  hiddenKeys?: readonly string[]
  /** 按字段 key 原位替换成自定义行（如「输出（单次上限）」的自动匹配行）；字段仍按 schema 参与校验 / dirty / 保存。 */
  customRows?: Readonly<Record<string, ReactNode>>
}

export function SchemaGroupCard({
  group,
  route,
  draft,
  dirty,
  disabled = false,
  saving = false,
  acknowledged,
  migrations,
  pendingConfirm,
  browsingKey,
  secretStates,
  clearedSecrets,
  testState,
  testResult,
  savedRestart,
  notice,
  onFieldChange,
  onBrowse,
  onAcknowledge,
  onMigrateChange,
  onClearSecret,
  onSave,
  onReset,
  onTest,
  onChipSave,
  customBlock,
  hiddenKeys,
  customRows
}: SchemaGroupCardProps) {
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [sampleOpen, setSampleOpen] = useState(false)
  const [sampleTab, setSampleTab] = useState(group.sample?.tabs[0]?.id ?? '')

  const visibleFields = group.fields.filter(
    (field) => isFieldVisible(field, draft) && !(hiddenKeys ?? []).includes(field.key)
  )
  const restartCount = group.fields.filter((field) => field.apply === 'restart').length
  const missingConfirm = pendingConfirm.some((field) => acknowledged[field.key] !== true)

  const activeTab = group.sample?.tabs.find((tab) => tab.id === sampleTab) ?? group.sample?.tabs[0]
  const testRunning = testState === 'running'
  // 基线 ai 操作行是三等分按钮（测试接口 / 自动匹配 / 保存并应用），
  // 「自动匹配」暂无 TS 通道，保留禁用占位按钮占住几何，不写未接入文案。
  const tripleActions = group.id === 'ai'

  const content = (
    <>
      {disabled ? (
        <div className="stg-lock-note">
          设置服务当前不可用：本组显示的是分片默认值（不是当前值），只读；修复后点页面上方「重新读取」。
        </div>
      ) : null}

      {customBlock}

      <div
        className={
          group.layout === 'rows'
            ? 'stg-row-list'
            : `stg-fields${group.columns === 2 ? ' stg-cols-2' : ''}`
        }
      >
        {visibleFields.map((field) => {
          const customRow = customRows?.[field.key]
          if (customRow) return <Fragment key={field.key}>{customRow}</Fragment>
          return (
            <SchemaFieldRow
              key={field.key}
              field={field}
              value={draft[field.key] ?? field.defaultValue}
              revealed={field.type === 'secret' ? revealed[field.key] === true : false}
              onReveal={(next) => setRevealed((previous) => ({ ...previous, [field.key]: next }))}
              onChange={(value) => onFieldChange(field.key, value)}
              onBrowse={onBrowse}
              disabled={disabled}
              browsing={browsingKey === field.key}
              secretState={secretStates[field.key]}
              cleared={field.type === 'secret' && clearedSecrets[field.key] === true}
              onClearSecret={() => onClearSecret(field.key)}
              confirmChecked={acknowledged[field.key] === true}
              onConfirmChange={(checked) => onAcknowledge(field.key, checked)}
              migrateChecked={migrations[field.key] === true}
              onMigrateChange={(checked) => onMigrateChange(field.key, checked)}
              onChipSave={onChipSave}
              variant={group.layout === 'rows' ? 'row' : 'plain'}
            />
          )
        })}
      </div>

      {group.test ? (
        <div className="stg-test-block">
          <div className="hrow stg-test-action">
            {tripleActions ? null : (
              <Btn
                icon="send"
                disabled={disabled || testRunning || !group.test.target}
                onClick={onTest}
              >
                {testRunning ? '测试中…' : group.test.label}
              </Btn>
            )}
            {!group.test.target ? (
              <span className="field-note">该组未声明可测试目标（target），只能展示说明，不能显示测试通过。</span>
            ) : (
              <span className="field-note">{group.test.hint}</span>
            )}
          </div>

          {testRunning ? (
            <div className="stg-test-result is-running">
              <strong>正在调用真实设置服务…</strong>
              <div>连通测试可能发起真实网络请求，最长等待 30 秒；结果出来前不会显示「通过」。</div>
            </div>
          ) : testResult ? (
            <div className={`stg-test-result ${testResult.ok ? 'is-ok' : 'is-err'}`}>
              <strong>
                {testResult.ok ? '测试通过' : '测试失败'}
                {typeof testResult.latencyMs === 'number' ? ` · ${testResult.latencyMs} ms` : ''}
              </strong>
              <div>{testResult.message}</div>
              {testResult.detail && testResult.detail !== testResult.message ? (
                <div className="stg-test-detail">{testResult.detail}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className={`hrow stg-actions${tripleActions ? ' stg-actions-triple' : ''}`}>
        {tripleActions && group.test ? (
          <Btn
            icon="send"
            disabled={disabled || testRunning || !group.test.target}
            onClick={onTest}
          >
            {testRunning ? '测试中…' : group.test.label}
          </Btn>
        ) : null}
        {tripleActions ? (
          <Btn icon="robot" disabled className="stg-placeholder-btn">
            自动匹配
          </Btn>
        ) : null}
        {group.sample && !tripleActions ? (
          <Btn icon="code" onClick={() => setSampleOpen(true)}>
            {group.sample.label}
          </Btn>
        ) : null}
        <Btn
          primary
          icon="save"
          disabled={disabled || saving || missingConfirm || !dirty}
          onClick={onSave}
        >
          {saving ? '保存中…' : '保存并应用'}
        </Btn>
        {tripleActions ? null : (
          <Btn icon="sync" disabled={disabled || saving} onClick={onReset}>
            还原默认
          </Btn>
        )}
        <span className={dirty ? 'field-dirty' : 'field-dirty hidden'}>● 有未保存的改动</span>
      </div>

      {missingConfirm ? (
        <div className="field-note stg-confirm-note">
          本组有会影响数据位置的改动：请先勾选上方的确认项，再保存。
        </div>
      ) : null}

      {notice ? (
        <div className={`stg-notice is-${notice.level}`}>{notice.text}</div>
      ) : null}

      {savedRestart > 0 ? (
        <div className="stg-restart-banner">
          已保存，但其中 {savedRestart} 项需重启程序才完全生效（数据根目录变更属于此类）。
        </div>
      ) : restartCount > 0 ? (
        <div className="field-note">
          本组有 {restartCount} 项标记为「重启生效」：保存后立即写入配置，但需重启程序才完全生效。
        </div>
      ) : null}

      {group.sample ? (
        <Modal
          open={sampleOpen}
          title={group.sample.label}
          onClose={() => setSampleOpen(false)}
          width={680}
          footer={
            <Btn primary onClick={() => setSampleOpen(false)}>
              关闭
            </Btn>
          }
        >
          <div className="code-tabs">
            {group.sample.tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`code-tab${activeTab?.id === tab.id ? ' active' : ''}`}
                onClick={() => setSampleTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <pre className="code-block">{activeTab?.code ?? ''}</pre>
        </Modal>
      ) : null}
    </>
  )

  if (group.layout === 'rows') {
    return (
      <section className={`stg-rows-group grp-${group.id}`}>
        <div className="stg-section-title">{group.title}</div>
        {group.caption ? <div className="stg-section-caption">{group.caption}</div> : null}
        {content}
      </section>
    )
  }

  return (
    <Card title={group.title} caption={group.caption} className={`stg-card grp-${group.id}`}>
      {content}
    </Card>
  )
}
