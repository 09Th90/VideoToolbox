/**
 * 未迁分组的兼容标注。
 *
 * 每一张还留在旧实现的卡片都要显式写出「为什么还没 schema 化」，
 * 避免以后看页面分不清哪些是声明式、哪些是手写兼容层。
 */
import type { ReactNode } from 'react'
import { Icon } from '../../../ui/Icon'

export function CompatNote({ reason, children }: { reason: string; children?: ReactNode }) {
  return (
    <div className="stg-compat-note">
      <Icon name="info" size={13} />
      <span>
        兼容实现：{reason}
        {children}
      </span>
    </div>
  )
}
