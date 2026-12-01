/**
 * 校准知识同步（未迁）：手写 JSX 兼容层，状态只在页面内。
 *
 * 为什么没进 schema：这组没有真实配置键（AppConfig 里没有同步开关），
 * 强行造一个 key 会违反「不改变现有配置字段含义」，所以保留为演示开关。
 */
import { useState } from 'react'
import { Btn, Card, Switch, useToast } from '../../../ui/primitives'
import { CompatNote } from './CompatNote'

export function SyncSection() {
  const toast = useToast()
  const [autoSync, setAutoSync] = useState(true)

  return (
    <Card title="校准知识同步" className="stg-card">
      <CompatNote reason="未 schema 化：本组没有对应配置键（AppConfig 无同步开关），当前只有演示状态，待同步服务落地后再补 key 与分片。" />

      <div className="card-caption">
        「更新」从共享仓库拉取全体使用者沉淀的校准知识并在本地合并（启动时也会自动更新一次）；你校准学到的新内容会在退出程序时自动上传，全程无需操作、不占用界面。
      </div>
      <div className="hrow">
        <span className="grow">启用自动同步（启动自动更新 + 退出后台上传）</span>
        <Switch checked={autoSync} onChange={setAutoSync} />
      </div>
      <div className="hrow">
        <Btn icon="sync" onClick={() => toast('校准知识同步', '当前版本未接入同步服务，未执行任何更新。', 'info')}>
          立即更新
        </Btn>
      </div>
      <div className="field-note">
        只上传校准产生的增量知识、不触碰程序代码；合并确定性幂等，多用户最终收敛到全体条目的并集。
      </div>
    </Card>
  )
}
