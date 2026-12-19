// @version 4.24.0

/**
 * 导出模态：先选「字幕 / 视频」，字幕再选 SRT / ASS。
 *
 * - choice：导出分流页。字幕 → SRT / ASS + 目标路径；视频 → 内嵌字幕面板
 *   （compose:run 软封装，不重编码，需要先有字幕文件）；
 * - save：另存为（.srt，接管当前文档路径）；
 * - export-srt / export-ass：直接进某一格式（保留给快捷键与外部入口）。
 *
 * 契约裁剪：宿主暂无纯「保存路径」对话框（saveSrt 会用 TS 引擎写文件，编辑
 * 域禁用），目标路径用手输绝对路径 + 默认建议值；edit:save 本身承担 .bak /
 * 分轨 / 字节不变式。
 */
import { useEffect, useMemo, useState } from 'react'
import { Modal, Btn } from '../../../ui/primitives'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { baseName } from '../model'

type ExportMode = 'save' | 'export-srt' | 'export-ass'

interface ExportModalProps {
  open: false | 'choice' | ExportMode
  workspace: EditorWorkspace
  onClose: () => void
  /** 视频分支：关闭本模态并打开内嵌字幕面板。 */
  onOpenCompose: () => void
}

function suggestPath(workspace: EditorWorkspace, mode: ExportMode): string {
  // 优先跟着字幕文档走；字幕还没落盘时退到视频同目录，
  // 免得「打开视频 → 做完字幕 → 想导出」被一个必然为空的输入框卡住。
  const source = workspace.meta?.path ?? workspace.videoPath
  if (!source) return ''
  const dir = source.replace(/[\\/][^\\/]+$/, '')
  // 弹幕 JSON 来源（xxx_弹幕.live_chat.json / xxx.jsonl）直接丢掉数据后缀，
  // 建议落点与视频同名而不是 xxx_弹幕.live_chat.srt。
  const stem = baseName(source)
    .replace(/\.live_chat\.json$/i, '')
    .replace(/\.(jsonl|json)$/i, '')
    .replace(/\.[^.]+$/, '')
  const sep = source.includes('\\') ? '\\' : '/'
  if (mode === 'export-ass') return `${dir}${sep}${stem}.ass`
  if (mode === 'save') return `${dir}${sep}${stem}.srt`
  return `${dir}${sep}${stem}.export.srt`
}

export function ExportModal({ open, workspace, onClose, onOpenCompose }: ExportModalProps) {
  const mode = open
  const isChoice = mode === 'choice'
  const [target, setTarget] = useState<'subtitle' | 'video'>('subtitle')
  const [format, setFormat] = useState<'srt' | 'ass'>('srt')
  const [file, setFile] = useState<string | null>(null)
  const [speakerMode, setSpeakerMode] = useState<'merged' | 'split'>('merged')

  /** choice 页由 target + format 决定真实动作，其余模式自带格式。 */
  const effective: ExportMode =
    mode === 'save' || mode === 'export-srt' || mode === 'export-ass'
      ? mode
      : format === 'ass'
        ? 'export-ass'
        : 'export-srt'

  const suggested = useMemo(
    () => (mode ? suggestPath(workspace, effective) : ''),
    [mode, effective, workspace]
  )
  const value = file ?? suggested
  const emptyDoc = workspace.cues.length === 0
  const askSpeaker = effective === 'export-srt' && workspace.speakers >= 2
  const subtitleReady = !emptyDoc && Boolean(value.trim()) && target === 'subtitle'

  // 模式 / 格式切换后清掉手输草稿，回到按新格式算出的建议路径。
  useEffect(() => {
    setFile(null)
  }, [mode, format])

  const submit = (): void => {
    if (!mode) return
    if (mode !== 'save' && !subtitleReady) return
    void workspace.saveTo(value, effective, speakerMode)
    setFile(null)
    onClose()
  }

  const title = isChoice
    ? '导出（字幕 / 视频）'
    : mode === 'save'
      ? '另存为（首次覆盖自动留 .bak）'
      : effective === 'export-ass'
        ? '导出 ASS（当前样式；PlayRes 1920x1080；恒 UTF-8 + LF）'
        : '导出 SRT（恒 UTF-8 ± 原 BOM；不改动当前文档状态）'

  const subtitleForm = (
    <>
      {isChoice ? (
        <div className="field-row">
          <span className="field-label">格式</span>
          <div className="ctl ed-radio-col">
            <label className="ed-toggle">
              <input
                type="radio"
                checked={format === 'srt'}
                onChange={() => setFormat('srt')}
              />
              SRT（纯文本，兼容播放器与剪辑软件；恒 UTF-8 ± 原 BOM）
            </label>
            <label className="ed-toggle">
              <input
                type="radio"
                checked={format === 'ass'}
                onChange={() => setFormat('ass')}
              />
              ASS（保留字体 / 字号 / 颜色 / 位置等样式；PlayRes 1920×1080，UTF-8 + LF）
            </label>
          </div>
        </div>
      ) : null}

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
      </div>
      {/* 说明文字必须是 field-row 外的独立行：放进 field-row 会作为第三个 flex 子项
          和控件抢同一行宽度（输入框被压窄 / 按钮与文字重叠）。 */}
      <p className="field-note">
        建议：{suggested || '（先打开视频或字幕，才能推算默认位置）'}
      </p>

      {emptyDoc ? (
        <p className="field-note">当前没有字幕：先打开或新建一份字幕，导出才有内容。</p>
      ) : null}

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

      {effective === 'export-ass' ? (
        <p className="field-note">
          ASS 使用当前样式面板的样式（persistStyle 随保存写入 subtitle_style.json）。
        </p>
      ) : null}
    </>
  )

  return (
    <Modal
      open={mode !== false}
      title={title}
      onClose={() => {
        setFile(null)
        onClose()
      }}
      width={560}
      footer={
        <>
          <span className="field-note grow">
            {isChoice && target === 'video'
              ? '视频走内嵌字幕（软封装，不重编码），需要先把字幕保存成文件（Ctrl+S）。'
              : '导出不改 dirty / path；保存（.srt）会接管当前文档路径。'}
          </span>
          <Btn
            onClick={() => {
              setFile(null)
              onClose()
            }}
          >
            取消
          </Btn>
          <Btn
            primary
            icon="save"
            disabled={mode === 'save' ? !value.trim() : !subtitleReady}
            onClick={submit}
          >
            {mode === 'save' ? '保存' : '导出'}
          </Btn>
        </>
      }
    >
      {isChoice ? (
        <div className="field-row">
          <span className="field-label">导出对象</span>
          <div className="ctl ed-radio-col">
            <label className="ed-toggle">
              <input
                type="radio"
                checked={target === 'subtitle'}
                onChange={() => setTarget('subtitle')}
              />
              字幕（SRT / ASS 文件）
            </label>
            <label className="ed-toggle">
              <input
                type="radio"
                checked={target === 'video'}
                onChange={() => setTarget('video')}
              />
              视频（把当前字幕内嵌进视频）
            </label>
          </div>
        </div>
      ) : null}

      {isChoice && target === 'video' ? (
        <div className="field-row">
          <span className="field-label">视频</span>
          <div className="ctl">
            <Btn
              onClick={() => {
                onClose()
                onOpenCompose()
              }}
            >
              打开内嵌字幕面板
            </Btn>
          </div>
        </div>
      ) : (
        subtitleForm
      )}
    </Modal>
  )
}