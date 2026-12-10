// @version 4.22.5

/**
 * AI 校准（历史快照 · 只读）。
 *
 * 六个可编辑参数已经迁到声明式分片 groups/calib.json，真源是 Python 设置服务；
 * 这里只展示 config.values.calib（旧 AppConfig）里的持久值，便于对照迁移结果。
 * 本卡不提供保存、不提供测试按钮，也不再调用 config.save —— calib 写回只允许
 * settings:patch，避免旧快照被二次写活。
 */
import type { FeatureConfigApi } from '../../../app/feature-types'
import { Card, FieldRow } from '../../../ui/primitives'

const STYLE_LABEL: Record<string, string> = {
  '': '自动（旧默认）',
  auto: '自动（旧默认）',
  term: '术语级（旧）',
  'term-locked': '术语级（旧）',
  rewrite: '整句重写（旧）'
}

function styleText(value: string): string {
  return STYLE_LABEL[value] ?? value ?? '—'
}

export function CalibSection({ config }: { config: FeatureConfigApi }) {
  const calib = config.values.calib

  return (
    <Card
      title="AI 校准（历史快照 · 只读）"
      caption="参数已迁到上方「AI 校准（Python）」；本卡只读取 config.json 的旧值作对照，不再写 config.save，也没有测试按钮。"
      className="stg-card"
    >
      <FieldRow label="每块最多条数（旧 blockSize）">
        <input className="input" readOnly value={String(calib.blockSize)} />
      </FieldRow>
      <FieldRow label="每块字符预算（旧 blockChars）">
        <input className="input" readOnly value={String(calib.blockChars)} />
      </FieldRow>
      <FieldRow label="校准风格（旧 style）">
        <input className="input" readOnly value={styleText(calib.style)} />
      </FieldRow>
      <FieldRow label="思考模式（旧 thinking）">
        <input className="input" readOnly value={calib.thinking ? '开启' : '关闭'} />
      </FieldRow>
      <FieldRow label="联网补充术语（旧 webEnabled）">
        <input className="input" readOnly value={calib.webEnabled ? '开启' : '关闭'} />
      </FieldRow>
      <FieldRow label="思考强度（旧 effort）">
        <input className="input" readOnly value={calib.effort || '高'} />
      </FieldRow>
      <div className="field-note">
        旧值只在 Python 首次迁移时读取一次；之后以设置服务快照为准。迁移口径见 docs/round4/calib-settings-migration.md。
      </div>
    </Card>
  )
}
