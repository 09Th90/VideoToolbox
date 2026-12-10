// @version 4.22.5

import type { LibraryStatus } from '../types'
import { Btn, Icon } from './ui'

const ERROR_COPY: Record<'invalid' | 'failed', { title: string; text: string }> = {
  invalid: { title: '文件夹不存在', text: '请检查目录路径，或通过「浏览…」选择一个有效文件夹。' },
  failed: { title: '扫描失败', text: '请根据下方提示排查；工具缺失或扫描错误不会自动联网下载依赖。' }
}

/**
 * 空态 / 失败态：对齐 refs/library-empty——扫描成功但无条目时不渲染占位面板，
 * 仅保留工具条摘要与提示文案；只有目录无效 / 扫描失败才展示降级面板。
 */
export function LibraryEmpty({
  status,
  message,
  busy,
  onScan
}: {
  status: LibraryStatus
  message?: string | null
  busy: boolean
  onScan: () => void
}) {
  if (status === 'scanning') {
    return <div className="lb-empty-line">正在扫描…</div>
  }

  if (status === 'empty' || status === 'idle' || status === 'success') {
    return null
  }

  const copy = ERROR_COPY[status] ?? ERROR_COPY.failed
  return (
    <div className="lb-empty">
      <Icon name="media" size={44} />
      <div className="lb-empty-title">{copy.title}</div>
      <div className="lb-empty-text">{message || copy.text}</div>
      <Btn icon="sync" disabled={busy} onClick={onScan}>
        重新扫描
      </Btn>
    </div>
  )
}
