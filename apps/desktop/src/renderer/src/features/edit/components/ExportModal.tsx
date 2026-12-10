// @version 4.22.5

/**
 * 保存 / 导出模态（另存为 Ctrl+Shift+S、导出 SRT / ASS、内嵌分轨询问）。
 *
 * 契约裁剪：宿主暂无纯「保存路径」对话框（saveSrt 会用 TS 引擎写文件，编辑
 * 域禁用），目标路径用手输绝对路径 + 默认建议值；edit:save 本身承担 .bak /
 * 分轨 / 字节不变式。
 */
import { useEffect, useMemo, useState } from 'react'
import { Modal, Btn } from '../../../ui/primitives'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { baseName } from '../model'

interface ExportModalProps {
  open: false | 'save' | 'export-srt' | 'export-ass'
  workspace: EditorWorkspace
  onClose: () => void
}

function suggestPath(workspace: EditorWorkspace, mode: 'save' | 'export-srt' | 'export-ass'): string {
  const source = workspace.meta?.path
  if (!source) return ''
  const dir = source.replace(/[\\/][^\\/]+$/, '')
  const stem = baseName(source).replace(/\.[^.]+$/, '')
  const sep = source.includes('\\') ? '\\' : '/'
  if (mode === 'export-ass') return `${dir}${sep}${stem}.ass`
  if (mode === 'save') return `${dir}${sep}${stem}.srt`
  return `${dir}${sep}${stem}.export.srt`
}

export function ExportModal({ open, workspace, onClose }: ExportModalProps) {
  const mode = open
  const [file, setFile] = useState<string | null>(null)
  const [speakerMode, setSpeakerMode] = useState<'merged' | 'split'>('merged')
  const suggested = useMemo(
    () => (mode ? suggestPath(workspace, mode) : ''),
    [mode, workspace]
  )
  const value = file ?? suggested
  const askSpeaker = mode === 'export-srt' && workspace.speakers >= 2

  // 模式切换 / 关闭后清掉手输草稿，回到建议路径。
  useEffect(() => {
    setFile(null)
  }, [mode])

  const submit = (): void => {
    if (!mode) return
    void workspace.saveTo(value, mode, speakerMode)
    setFile(null)
    onClose()
  }

  const title =
    mode === 'save'
      ? '另存为（首次覆盖自动留 .bak）'
      : mode === 'export-srt'
        ? '导出 SRT（恒 UTF-8 ± 原 BOM；不改动当前文档状态）'
        : '导出 ASS（当前样式；PlayRes 1920x1080；恒 UTF-8 + LF）'

  return (
    <Modal
      open={mode !== false}
      title={title}
      onClose={() => {
        setFile(null)
        onClose()
      }}
      width={520}
      footer={
        <>
          <span className="field-note grow">导出不改 dirty / path；保存（.srt）会接管当前文档路径。</span>
          <Btn onClick={() => {
            setFile(null)
            onClose()
          }}>取消</Btn>
          <Btn primary icon="save" disabled={!value.trim()} onClick={submit}>
            {mode === 'save' ? '保存' : '导出'}
          </Btn>
        </>
      }
    >
      <div className="field-row">
        <span className="field-label">目标路径</span>
        <div className="ctl">
          <input
            className="input grow mono"
            value={value}
            placeholder="绝对路径，如 D:\\素材\\ep01.srt"
            onChange={(event) => setFile(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit()
            }}
          />
        </div>
        <div className="field-note">建议：{suggested || '（先打开一份字幕以取得默认位置）'}</div>
      </div>

      {askSpeaker ? (
        <div className="field-row">
          <span className="field-label">说话人</span>
          <div className="ctl ed-radio-col">
            <span className="field-note">检测到 {workspace.speakers} 个说话人，按哪种方式导出 SRT？</span>
            <label className="ed-toggle">
              <input
                type="radio"
                checked={speakerMode === 'merged'}
                onChange={() => setSpeakerMode('merged')}
              />
              合并为一个文件（行首带 [说话人N] 前缀）
            </label>
            <label className="ed-toggle">
              <input
                type="radio"
                checked={speakerMode === 'split'}
                onChange={() => setSpeakerMode('split')}
              />
              按说话人拆分（每人一份独立 SRT，命名 -说话人N / -无归属）
            </label>
          </div>
        </div>
      ) : null}

      {mode === 'export-ass' ? (
        <p className="field-note">
          ASS 使用当前样式面板的样式（persistStyle 随保存写入 subtitle_style.json）。
        </p>
      ) : null}
    </Modal>
  )
}
