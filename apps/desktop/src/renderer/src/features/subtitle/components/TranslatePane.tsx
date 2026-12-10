// @version 4.22.5

import { useState } from 'react'
import { Btn, Combo, LogView, MenuBtn, Progress, Spin, Switch } from '../../../ui/primitives'
import {
  SUBTITLE_LAYOUTS,
  SUBTITLE_SAVE_FORMATS,
  type SubtitleLayout,
  type SubtitleSaveFormat
} from '../../../../../shared/subtitle-export'
import type { SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'
import '../styles/translate.css'

/** 与 Python PromptDialog 的占位文案同源（术语表 / 原稿 / 修正要求三类用法）。 */
const PROMPT_PLACEHOLDER = [
  '请输入文稿提示（辅助校正字幕和翻译）',
  '',
  '支持以下内容:',
  '1. 术语表 - 专业术语、人名、特定词语的修正对照表',
  '示例:',
  '机器学习->Machine Learning',
  '马斯克->Elon Musk',
  '打call->应援',
  '',
  '2. 原字幕文稿 - 视频的原有文稿或相关内容',
  '示例: 完整的演讲稿、课程讲义等',
  '',
  '3. 修正要求 - 内容相关的具体修正要求',
  '示例: 统一人称代词、规范专业术语等',
  '',
  '注意: 使用小型LLM模型时建议控制文稿在1千字内。对于不同字幕文件,请使用与该字幕相关的文稿提示。'
].join('\n')

const SERVICES = [
  { value: 'bing', label: '微软翻译' },
  { value: 'deepl', label: 'DeepL' },
  { value: 'deeplx', label: 'DeepLx' },
  { value: 'google', label: '谷歌翻译' }
]

const TARGETS = ['简体中文', '繁体中文', '英语', '日语', '韩语'].map((label) => ({ value: label, label }))

function fileNameOf(path: string | undefined): string {
  if (!path) return ''
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

type EditField = 'text' | 'translated'

/**
 * 字幕翻译：对齐原版命令栏（单行工具条：保存 / 排布 / 翻译开关 / 目标语言 / Prompt /
 * 设置 / 打开 / 更多 / 开始）+ 四列表格 + 底部进度。
 *
 * 表格直接承载开始/结束时间、原文与译文；原文 / 译文单元格可点开就改，
 * 编辑框用 defaultValue + DOM 取值，避免 3000+ 行表格每敲一个字全量重渲染。
 * 翻译服务 / 线程 / 端点 / 密钥收进「更多」溢出面板，命令栏保持单行不换行。
 */
export function TranslatePane({
  workspace,
  dragging,
  onOpenSettings
}: {
  workspace: SubtitleWorkspace
  /** 拖拽高亮由宿主页统一持有（page.tsx 接管整个字幕页的 drop）。 */
  dragging?: boolean
  onOpenSettings?: () => void
}) {
  const { tlOptions, setTlOptions } = workspace
  const fileName = fileNameOf(workspace.tlSrc?.path)
  const empty = workspace.tlCues.length === 0
  const [edit, setEdit] = useState<{ no: number; field: EditField } | null>(null)
  const [promptOpen, setPromptOpen] = useState(false)
  const [promptDraft, setPromptDraft] = useState('')
  const [moreOpen, setMoreOpen] = useState(false)

  const openPrompt = (): void => {
    setPromptDraft(workspace.customPrompt)
    setPromptOpen(true)
  }

  const commitPrompt = (): void => {
    setPromptOpen(false)
    void workspace.saveCustomPrompt(promptDraft)
  }

  const startEdit = (no: number, field: EditField): void => {
    if (workspace.busy.translate) return
    if (edit && edit.no === no && edit.field === field) return
    setEdit({ no, field })
  }

  const commitEdit = (value: string): void => {
    if (!edit) return
    const target = edit
    setEdit(null)
    workspace.updateCue(target.no, target.field === 'text' ? { text: value } : { translated: value })
  }

  const renderCell = (
    no: number,
    field: EditField,
    value: string,
    original: string,
    placeholder: string
  ) => {
    if (edit && edit.no === no && edit.field === field) {
      return (
        <textarea
          className="tl-cell-input"
          autoFocus
          defaultValue={original}
          onClick={(event) => event.stopPropagation()}
          onBlur={(event) => commitEdit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              // 还原原值再失焦，等价于取消（不写回 workspace）。
              event.currentTarget.value = original
              event.currentTarget.blur()
            } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }}
        />
      )
    }
    return (
      <span
        className={`tl-cell${value.trim() ? '' : ' is-empty'}`}
        title={value.trim() ? `${value}\n\n点击修改（Esc 取消，Ctrl+Enter 保存本条）` : '点击输入'}
      >
        {value.trim() ? value : placeholder}
      </span>
    )
  }

  return (
    <div className={`vc-page tl-editor${dragging ? ' is-drop' : ''}`}>
      <div className="tl-cmdbar">
        <MenuBtn
          className="tl-btn-save"
          label="保存"
          disabled={empty}
          options={SUBTITLE_SAVE_FORMATS.map((format) => ({ value: format, label: format }))}
          onPick={(format) => void workspace.saveTranslateAs(format as SubtitleSaveFormat)}
        />
        <MenuBtn
          className="tl-btn-layout"
          label={workspace.tlLayout}
          options={SUBTITLE_LAYOUTS.map((layout) => ({ value: layout, label: layout }))}
          onPick={(layout) => void workspace.selectTlLayout(layout as SubtitleLayout)}
        />
        <button
          type="button"
          className={`tl-translate-toggle${tlOptions.enabled ? ' is-on' : ''}`}
          title="开启后校准结果会按目标语言翻译"
          onClick={() => setTlOptions({ ...tlOptions, enabled: !tlOptions.enabled })}
        >
          字幕翻译
        </button>
        <Combo
          className="tl-combo-target"
          value={tlOptions.target}
          options={TARGETS}
          onChange={(target) => setTlOptions({ ...tlOptions, target })}
        />
        <Btn
          icon="document"
          className={`tl-btn-prompt${workspace.customPrompt.trim() ? ' is-set' : ''}`}
          title={
            workspace.customPrompt.trim()
              ? '已设置文稿提示（术语表 / 原稿 / 修正要求）'
              : '文稿提示（术语表 / 原稿 / 修正要求）'
          }
          onClick={() => openPrompt()}
        >
          Prompt
        </Btn>
        <button
          type="button"
          className="tl-icon-btn"
          title="打开字幕引擎设置"
          onClick={onOpenSettings}
          disabled={!onOpenSettings}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3.2" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.1.3.32.7.6 1 .3.3.7.4 1.1.4H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1.1Z" />
          </svg>
        </button>
        <button
          type="button"
          className="tl-icon-btn"
          title="选择要翻译的字幕文件"
          onClick={() => void workspace.pickTranslateSource()}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
          </svg>
        </button>
        <div className="tl-more">
          <button
            type="button"
            className="tl-icon-btn"
            title="更多翻译选项"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((previous) => !previous)}
          >
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>
          {moreOpen ? (
            <div className="tl-more-panel">
              <label className="tl-more-field">
                <span>翻译服务</span>
                <Combo
                  value={tlOptions.service}
                  options={SERVICES}
                  onChange={(service) =>
                    setTlOptions({ ...tlOptions, service: service as typeof tlOptions.service })
                  }
                />
              </label>
              <label className="tl-more-field">
                <span>线程数</span>
                <Spin
                  value={tlOptions.threads}
                  min={1}
                  max={16}
                  onChange={(threads) => setTlOptions({ ...tlOptions, threads })}
                />
              </label>
              {tlOptions.service === 'deeplx' ? (
                <label className="tl-more-field grow">
                  <span>DeepLx 端点</span>
                  <input
                    className="input grow"
                    value={tlOptions.deeplxEndpoint}
                    onChange={(event) =>
                      setTlOptions({ ...tlOptions, deeplxEndpoint: event.target.value })
                    }
                    placeholder="http://127.0.0.1:1188 或 https://api.deeplx.org"
                  />
                </label>
              ) : null}
              {tlOptions.service === 'deepl' ? (
                <label className="tl-more-field grow">
                  <span>DeepL Key</span>
                  <input
                    className="input grow"
                    type="password"
                    value={tlOptions.deeplKey}
                    onChange={(event) => setTlOptions({ ...tlOptions, deeplKey: event.target.value })}
                    placeholder="DeepL API Key（仅本次运行，不保存）"
                  />
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
        <Btn
          primary
          icon="play"
          className="tl-btn-start"
          disabled={workspace.busy.translate}
          onClick={() => void workspace.runTranslate()}
        >
          开始
        </Btn>
      </div>

      <div
        className={`tl-table-wrap${empty ? ' is-empty' : ''}`}
        onClick={empty ? () => void workspace.pickTranslateSource() : undefined}
      >
        <table className="tl-table">
          <colgroup>
            <col className="tl-col-time" />
            <col className="tl-col-time" />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>开始时间</th>
              <th>结束时间</th>
              <th>原文</th>
              <th>译文</th>
            </tr>
          </thead>
          <tbody>
            {workspace.tlCues.map((cue) => (
              <tr key={cue.no}>
                <td className="num">{cue.start}</td>
                <td className="num">{cue.end}</td>
                <td
                  className="tl-text-cell"
                  onClick={() => startEdit(cue.no, 'text')}
                >
                  {renderCell(cue.no, 'text', cue.text, cue.text, '—')}
                </td>
                <td
                  className="tl-text-cell"
                  onClick={() => startEdit(cue.no, 'translated')}
                >
                  {renderCell(cue.no, 'translated', cue.translated || '', cue.translated || '', '—')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {empty && dragging ? (
          <div className="tl-drop-empty">
            <span>松手载入字幕</span>
          </div>
        ) : null}
      </div>

      <div className="tl-footer">
        <Progress value={workspace.tlProgress.pct} className="grow" />
        <span className="tl-status">{workspace.tlProgress.label || '请拖入字幕文件'}</span>
      </div>

      {promptOpen ? (
        <div className="tl-prompt-mask" role="dialog" aria-modal="true" aria-label="文稿提示">
          <div className="tl-prompt-dialog">
            <div className="tl-prompt-title">文稿提示</div>
            <textarea
              className="tl-prompt-text"
              value={promptDraft}
              placeholder={PROMPT_PLACEHOLDER}
              onChange={(event) => setPromptDraft(event.target.value)}
            />
            <div className="tl-prompt-actions">
              <Btn onClick={() => setPromptOpen(false)}>取消</Btn>
              <Btn primary onClick={commitPrompt}>
                确定
              </Btn>
            </div>
          </div>
        </div>
      ) : null}

      {workspace.logs.translate.length ? (
        <details className="tl-log">
          <summary>翻译日志 · {workspace.logs.translate.length} 条</summary>
          <LogView entries={workspace.logs.translate} height={96} />
        </details>
      ) : null}
    </div>
  )
}
