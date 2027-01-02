/**
 * 导出模态：先选「字幕 / 视频」，字幕再选 SRT / ASS。
 *
 * - choice：导出分流页。字幕 → SRT / ASS + 目标路径；视频 → 内嵌字幕面板
 *   （compose:run 软封装，不重编码，需要先有字幕文件）；
 * - save：另存为（.srt，接管当前文档路径）；
 * - export-srt / export-ass：直接进某一格式（保留给快捷键与外部入口）。
 *
 * 目标路径只能通过系统原生「另存为」选择（dialog:pickSaveFile），不再手输绝对路径；
 * 未选路径时点导出/保存会用建议路径作默认值弹对话框，取消则留在模态、不触发 editSave。
 * edit:save 本身承担 .bak / 分轨 / 字节不变式。
 */
import { useEffect, useMemo, useState } from 'react'
import { Modal, Btn } from '../../../ui/primitives'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { pickSavePath } from '../api'
import { unassignedCount } from '../model'
import {
  exportDialogTitle,
  exportDraftKey,
  exportSaveFilters,
  resolveChosenPath,
  resolveExportSubmission,
  shouldCloseExportAfterSave,
  suggestExportPath,
  validateExportTargetPath,
  type ExportMode,
  type ExportOpenMode
} from '../export-model'

interface ExportModalProps {
  open: ExportOpenMode
  workspace: EditorWorkspace
  api: SubtitleApi
  onClose: () => void
  /** 视频分支：关闭本模态并打开内嵌字幕面板。 */
  onOpenCompose: () => void
}

export function ExportModal({ open, workspace, api, onClose, onOpenCompose }: ExportModalProps) {
  const mode = open
  const isChoice = mode === 'choice'
  const [target, setTarget] = useState<'subtitle' | 'video'>('subtitle')
  const [format, setFormat] = useState<'srt' | 'ass'>('srt')
  const [draft, setDraft] = useState<{ key: string; path: string } | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [speakerMode, setSpeakerMode] = useState<'merged' | 'split'>('merged')

  /** choice 页由 target + format 决定真实动作，其余模式自带格式。 */
  const effective: ExportMode = isChoice
    ? format === 'ass'
      ? 'export-ass'
      : 'export-srt'
    : mode === 'save' || mode === 'export-srt' || mode === 'export-ass'
      ? mode
      : 'export-srt'

  const scopeKey = workspace.activeTrackId ?? workspace.meta?.path ?? workspace.videoPath ?? ''
  const draftKey = exportDraftKey(mode, target, format, scopeKey)
  // 模式 / 格式切换后 key 变化，已选路径自动失效，回到按新格式算出的建议路径。
  const selectedPath = resolveChosenPath(draft, draftKey)
  const suggested = useMemo(
    () => (mode ? suggestExportPath(workspace.meta?.path ?? workspace.videoPath, effective) : ''),
    [mode, effective, workspace.meta?.path, workspace.videoPath]
  )
  const value = selectedPath ?? suggested
  const hasVisibleExportableTrack = workspace.previewTracks.some((track) =>
    track.cues.some((cue) => cue.text.trim().length > 0)
  )
  const emptyDoc =
    effective === 'export-ass'
      ? !hasVisibleExportableTrack && workspace.cues.length === 0
      : workspace.cues.length === 0
  const askSpeaker = effective === 'export-srt' && workspace.speakers >= 2
  const unassigned = useMemo(() => unassignedCount(workspace.cues), [workspace.cues])
  const subtitleReady = !emptyDoc && Boolean(value.trim()) && target === 'subtitle'
  const canSubmit = mode === 'save' ? !emptyDoc && Boolean(value.trim()) : subtitleReady
  const busy = picking || submitting

  // 打开模态 / 切换模式 / 切换文档作用域时重置选项与错误，不沿用上一次会话状态。
  useEffect(() => {
    if (!mode) return
    setSpeakerMode('merged')
    setSubmitError(null)
    setDialogError(null)
    setDraft(null)
  }, [mode, draftKey])

  const handleChoose = async (): Promise<void> => {
    if (!mode || busy || emptyDoc) return
    setPicking(true)
    setDialogError(null)
    try {
      const defaultPath = value.trim()
      const outcome = await pickSavePath(api, {
        title: exportDialogTitle(effective),
        ...(defaultPath ? { defaultPath } : {}),
        filters: exportSaveFilters(effective)
      })
      if (outcome.canceled) return
      if (!outcome.ok || !outcome.path) {
        const message = outcome.error || '未能取得另存为路径'
        setDialogError(message)
        workspace.pushLog('edit', '选择导出位置失败：' + message, 'warn')
        return
      }
      const pathFormat: 'srt' | 'ass' = effective === 'export-ass' ? 'ass' : 'srt'
      const pathCheck = validateExportTargetPath(outcome.path, pathFormat)
      if (!pathCheck.ok) {
        setDialogError(pathCheck.message)
        workspace.pushLog('edit', pathCheck.message, 'warn')
        return
      }
      setDraft({ key: draftKey, path: outcome.path })
    } finally {
      setPicking(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (!mode || busy || !canSubmit) return
    setSubmitting(true)
    setDialogError(null)
    setSubmitError(null)
    try {
      const decision = await resolveExportSubmission({
        chosenPath: selectedPath,
        suggestedPath: suggested,
        mode: effective,
        pick: (options) => pickSavePath(api, options)
      })
      if (decision.action === 'cancel') return
      if (decision.action === 'error') {
        setDialogError(decision.message)
        workspace.pushLog('edit', decision.message, 'warn')
        return
      }
      setDraft({ key: draftKey, path: decision.path })
      const outcome = await workspace.saveTo(decision.path, effective, speakerMode)
      if (shouldCloseExportAfterSave(outcome)) {
        onClose()
        return
      }
      setSubmitError(outcome.ok ? '保存失败' : outcome.error || '保存失败')
    } finally {
      setSubmitting(false)
    }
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
            readOnly
            placeholder="点击“选择位置…”使用系统另存为对话框"
            title={value || undefined}
          />
          <Btn
            disabled={busy || emptyDoc}
            onClick={() => {
              void handleChoose()
            }}
          >
            {picking ? '选择中…' : '选择位置…'}
          </Btn>
        </div>
      </div>
      {/* 说明文字必须是 field-row 外的独立行：放进 field-row 会作为第三个 flex 子项
          和控件抢同一行宽度（输入框被压窄 / 按钮与文字重叠）。 */}
      <p className="field-note">
        {selectedPath
          ? `已选择：${selectedPath}`
          : `建议：${suggested || '（先打开视频或字幕，才能推算默认位置）'}`}
      </p>
      {dialogError ? <div className="ed-modal-error" role="alert">{dialogError}</div> : null}
      {submitError ? <div className="ed-modal-error" role="alert">{submitError}</div> : null}

      {emptyDoc ? (
        <p className="field-note">当前没有字幕：先打开或新建一份字幕，导出才有内容。</p>
      ) : null}

      {askSpeaker ? (
        <div className="field-row">
          <span className="field-label">说话人</span>
          <div className="ctl ed-radio-col">
            <span className="field-note">
              检测到 {workspace.speakers} 位说话人{unassigned > 0 ? `，另有 ${unassigned} 条无归属` : ''}，按哪种方式导出 SRT？
            </span>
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
          ASS 会导出全部可见轨道（含字幕轨与弹幕轨，各自保留独立样式；弹幕超出同屏容量会顺延显示、全部保留）。
        </p>
      ) : null}
    </>
  )

  return (
    <Modal
      open={mode !== false}
      title={title}
      onClose={() => {
        if (busy) return
        setDialogError(null)
        setSubmitError(null)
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
            disabled={busy}
            onClick={() => {
              setDialogError(null)
              onClose()
            }}
          >
            取消
          </Btn>
          <Btn
            primary
            icon="save"
            disabled={busy || !canSubmit}
            onClick={() => {
              void submit()
            }}
          >
            {submitting ? '处理中…' : mode === 'save' ? '保存' : '导出'}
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