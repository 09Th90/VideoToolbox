import type { LibraryStatus } from '../types'
import { Btn, Icon } from './ui'

const EMPTY_COPY: Record<Exclude<LibraryStatus, 'success' | 'scanning'>, { title: string; text: string }> = {
  idle: { title: '尚未扫描', text: '选择视频文件夹后点击「刷新」，这里会展示磁盘上的真实视频。' },
  invalid: { title: '文件夹不存在', text: '请检查目录路径，或通过「浏览…」选择一个有效文件夹。' },
  empty: { title: '该文件夹下没有找到视频文件', text: '支持常见视频格式；子目录会递归扫描，点目录与缩略图缓存目录已自动排除。' },
  failed: { title: '扫描失败', text: '请根据下方提示排查；工具缺失或扫描错误不会自动联网下载依赖。' }
}

/** 空态 / 失败态：按状态机变体展示文案，不渲染任何伪造条目。 */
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
    return (
      <div className="lb-empty">
        <Icon name="media" size={44} />
        <div className="lb-empty-title">正在扫描…</div>
      </div>
    )
  }

  const copy = EMPTY_COPY[status as keyof typeof EMPTY_COPY] ?? EMPTY_COPY.idle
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
