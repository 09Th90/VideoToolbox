// @version 4.22.5

import type { DragEvent } from 'react'
import { Btn, useToast } from '../../../ui/primitives'
import { Icon } from '../../../ui/Icon'
import { fmtBytes, fmtDuration } from '../../../lib/format'
import { summarizeFiles, type SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'

/**
 * 第一段：任务创建。
 *
 * 拖拽路径不直接读 preload 桥 —— 文件交给 workspace.addDroppedFiles，
 * 由壳层注入的 filePathForDroppedFile 解析；无壳层时明确提示无法读取。
 */
export function TaskPane({
  workspace,
  onStart
}: {
  workspace: SubtitleWorkspace
  onStart: () => void
}) {
  const toast = useToast()

  const handleDrop = async (event: DragEvent): Promise<void> => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    const added = await workspace.addDroppedFiles(files)
    if (!added) toast('添加视频', '未能读取拖入文件的路径', 'warn')
  }

  return (
    <>
      <p className="tab-caption">添加视频/音频后「开始任务」：自动转录为 SRT（输出在源文件同目录）</p>

      <div
        className="drop-zone"
        id="taskDrop"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => void handleDrop(event)}
        onClick={() => void workspace.pickTaskVideos()}
      >
        <div className="dz-icon"><Icon name="folderAdd" size={44} /></div>
        <div className="dz-main">把视频 / 音频拖到这里</div>
        <div className="field-note">或点击选择（支持 mp4 / mkv / mp3 / wav 等）</div>
      </div>

      <div className="hrow">
        <Btn icon="plus" onClick={() => void workspace.pickTaskVideos()}>添加文件</Btn>
        <Btn icon="trash" onClick={workspace.clearTaskFiles}>清空</Btn>
        <span className="grow" />
        <span className="field-note" id="taskSummary">{summarizeFiles(workspace.taskFiles)}</span>
      </div>

      <div className="table-wrap">
        <table className="grid">
          <colgroup><col /><col style={{ width: 110 }} /><col style={{ width: 100 }} /><col style={{ width: 90 }} /></colgroup>
          <thead>
            <tr><th>文件</th><th>大小</th><th>时长</th><th>操作</th></tr>
          </thead>
          <tbody id="taskBody">
            {workspace.taskFiles.length === 0 ? (
              <tr><td colSpan={4} className="dim">尚未添加文件</td></tr>
            ) : (
              workspace.taskFiles.map((file, index) => (
                <tr key={file.path}>
                  <td title={file.path}>{file.name}</td>
                  <td>{fmtBytes(file.size)}</td>
                  <td>{fmtDuration(file.duration)}</td>
                  <td>
                    <button
                      type="button"
                      className="subtle-link"
                      onClick={() => workspace.removeTaskFile(index)}
                    >
                      移除
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="hrow">
        <span className="grow" />
        <span className="field-note" id="taskStatus">
          {workspace.taskFiles.length ? '就绪' : '等待添加文件'}
        </span>
        <Btn
          primary
          icon="send"
          disabled={!workspace.taskFiles.length || workspace.busy.transcribe}
          onClick={onStart}
        >
          开始任务
        </Btn>
      </div>
    </>
  )
}
