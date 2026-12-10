// @version 4.22.5

/**
 * schema 校验问题的可见化。
 *
 * 分片写错时不让整页崩掉：坏字段被跳过并在卡片顶部列出原因，
 * 列表里只有 key / 路径，不包含任何配置值。
 */
import { Card } from '../../../ui/primitives'
import type { SettingsIssue } from '../schema/types'

export function SchemaIssues({ issues }: { issues: SettingsIssue[] }) {
  if (issues.length === 0) return null

  return (
    <Card
      title="settings schema 校验问题"
      caption="以下分片未完全生效：问题字段已跳过，其余分组继续渲染；列表只含 key / 路径，不含配置值。"
      className="stg-issue-card"
    >
      <div className="stg-issue-list">
        {issues.map((issue, index) => (
          <div className="stg-issue" key={`${issue.source}:${index}`}>
            <span className="stg-issue-src">{issue.source}</span>
            <span>{issue.message}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}
