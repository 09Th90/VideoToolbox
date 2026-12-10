// @version 4.22.5

import type { ReactNode } from 'react'
import { Card } from '../../../ui/primitives'

/** 模板私有组件：积木内部的展示块都放在 components/ 下。 */
export function StatusCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Card title={label}>
      <div className="field-note">{children}</div>
    </Card>
  )
}
