// @version 4.22.5

/**
 * 音画合并 panel 页（宿主 download 的 slot=merge 板块）。
 *
 * - panel 页面不渲染页面级标题 / 导航（宿主页渲染 h2 label，ADR §8.1 规则 5）；
 * - 页面只组合，不直接调用任何 IPC；宿主能力全部经 api.ts 与 ui 共享组件；
 * - 不 import 兄弟积木（门禁第 14 条）。
 */
import type { FeaturePageProps } from '../../app/feature-types'
import { LogView } from '../../ui/primitives'
import { writeClipboardText } from '../../lib/clipboard'
import { useMergeWorkspace } from './hooks/useMergeWorkspace'
import { MergeForm } from './components/MergeForm'
import { MergeResultCard } from './components/MergeResultCard'
import './styles/merge.css'

export function MergeFeaturePanel({
  api,
  events,
  shell = null
}: FeaturePageProps) {
  const workspace = useMergeWorkspace({ api, events })

  const copyPath = async (text: string): Promise<void> => {
    try {
      await writeClipboardText(text)
      workspace.notify(`[复制] ${text}`, 'ok')
    } catch {
      workspace.notify(`[复制失败] 请手动复制：${text}`, 'warn')
    }
  }

  return (
    <section className="mg-page" data-feature="merge" data-panel-slot="merge">
      <MergeForm workspace={workspace} api={api} shell={shell} />
      <MergeResultCard workspace={workspace} onCopyPath={(text) => void copyPath(text)} />

      <div className="card log-card">
        <div className="card-title">合并日志</div>
        <LogView entries={workspace.logs} height={120} />
      </div>
    </section>
  )
}

export default MergeFeaturePanel
