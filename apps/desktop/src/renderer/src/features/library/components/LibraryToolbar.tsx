// @version 4.22.5

import { Btn, Card } from './ui'

/**
 * 视频库文件夹工具条：目录输入 + 浏览 / 同步下载目录 / 刷新 / 打开文件夹。
 * 四个动作全部由页面转交 api，组件本身不接触 IPC。
 */
export function LibraryToolbar({
  folder,
  summary,
  busy,
  onFolderChange,
  onBrowse,
  onSyncDownload,
  onRefresh,
  onOpenFolder
}: {
  folder: string
  summary: string
  busy: boolean
  onFolderChange: (value: string) => void
  onBrowse: () => void
  onSyncDownload: () => void
  onRefresh: () => void
  onOpenFolder: () => void
}) {
  return (
    <Card title="视频库文件夹">
      <div className="lb-row">
        <input
          className="lb-input lb-grow"
          value={folder}
          placeholder="选择或输入视频库目录"
          spellCheck={false}
          onChange={(event) => onFolderChange(event.target.value)}
        />
        <Btn icon="folder" disabled={busy} onClick={onBrowse}>
          浏览…
        </Btn>
        <Btn icon="sync" disabled={busy} onClick={onSyncDownload}>
          同步下载目录
        </Btn>
        <Btn icon="sync" disabled={busy} onClick={onRefresh}>
          刷新
        </Btn>
        <Btn icon="folderAdd" disabled={busy} onClick={onOpenFolder}>
          打开文件夹
        </Btn>
      </div>
      <div className="lb-summary">{summary}</div>
      <div className="lb-empty-caption">该文件夹下没有找到视频文件</div>
    </Card>
  )
}
