// @version 4.22.5

import { useState } from 'react'
import type { AppConfig } from '../../../../../shared/types'
import {
  TRANSCRIBE_ENGINE_MODES,
  TRANSCRIBE_OUTPUT_FORMATS,
  languageOptions
} from '../../../../../shared/transcribe-prefs'
import { Btn, Combo, LogView, Progress, Spin, Switch } from '../../../ui/primitives'
import { summarizeFiles, type SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'
import defaultThumb from '../../../assets/backgrounds/transcribe-thumb.jpg'
import '../styles/transcribe.css'

const fmtDuration = (seconds: number) => {
  if (!seconds || !Number.isFinite(seconds)) return '--:--'
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

const fmtSize = (bytes: number) => {
  if (!bytes || !Number.isFinite(bytes)) return '--'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

/**
 * 语音转录：对齐原版字幕引擎转录页（v3.3.1）。
 *
 * 结构：页内命令栏 → 预览 + 拖放工作台 → 引擎说明 → 主播声纹 → 结果 / 日志。
 * 结果区只在真正跑过任务后出现，空闲态保持原版的大面积留白。
 */
export function TranscribePane({
  workspace,
  onOpenSettings
}: {
  workspace: SubtitleWorkspace
  asr: AppConfig['asr']
  onOpenSettings?: () => void
}) {
  const first = workspace.trFiles[0]
  const busy = workspace.busy.transcribe
  const progress = workspace.trProgress
  const [showVoiceList, setShowVoiceList] = useState(false)
  const hasRun =
    Boolean(workspace.trResult) || workspace.trCues.length > 0 || busy || progress.pct > 0

  return (
    <div className="vc-page">
      <div className="vc-cmdbar">
        <Btn icon="folder" onClick={() => void workspace.pickTranscribeFiles()}>
          打开文件
        </Btn>
        <Combo
          className="vc-combo vc-combo-mode"
          value={workspace.trMode}
          options={TRANSCRIBE_ENGINE_MODES.map((mode) => ({
            value: mode.value,
            label: mode.label
          }))}
          onChange={(mode) => void workspace.selectTranscribeMode(mode as 'local' | 'service')}
        />
        <Combo
          className="vc-combo vc-combo-language"
          value={workspace.trLanguage}
          options={languageOptions(workspace.trLanguage)}
          onChange={(language) => void workspace.commitTrLanguage(language)}
        />
        <Combo
          className="vc-combo vc-combo-format"
          value={workspace.trFormat}
          options={TRANSCRIBE_OUTPUT_FORMATS.map((format) => ({
            value: format,
            label: `格式：${format}`
          }))}
          onChange={(format) =>
            void workspace.selectOutputFormat(format as (typeof TRANSCRIBE_OUTPUT_FORMATS)[number])
          }
        />
        <button
          type="button"
          className="vc-gear"
          title="打开声纹库"
          aria-label="打开声纹库"
          onClick={() => {
            void workspace.refreshVoiceprints()
            setShowVoiceList(true)
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3.2" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.1.3.32.7.6 1 .3.3.7.4 1.1.4H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1.1Z" />
          </svg>
        </button>
        <div className="vc-filter" title="只保留匹配到的声纹">
          <Switch
            checked={workspace.voiceprintAutoFilter}
            onChange={(checked) => void workspace.setVoiceprintAutoFilter(checked)}
          />
          <button
            type="button"
            className="vp-open"
            title="查看 / 勾选声纹筛选名单"
            onClick={() => {
              void workspace.refreshVoiceprints()
              setShowVoiceList(true)
            }}
          >
            声纹筛选
          </button>
        </div>
      </div>

      <div
        className="vc-dropzone"
        onClick={() => void workspace.pickTranscribeFiles()}
      >
        <div className="vc-preview" aria-hidden="true">
          {first ? (
            <span className="vc-preview-name">{first.name}</span>
          ) : (
            <img className="vc-preview-img" src={defaultThumb} alt="" />
          )}
        </div>
        <div className="vc-drop-main">
          <div className="vc-drop-title">请拖入音频或视频文件</div>
          <div className="vc-chips">
            <span>画质</span>
            <span>{first ? `文件大小 ${fmtSize(first.size)}` : '文件大小'}</span>
            <span>{first ? `时长 ${fmtDuration(first.duration)}` : '时长'}</span>
          </div>
          {workspace.trFiles.length > 0 ? (
            <div className="vc-file-line" title={workspace.trFiles.map((file) => file.path).join('\n')}>
              {summarizeFiles(workspace.trFiles)}
            </div>
          ) : null}
        </div>
        <div className="vc-drop-actions" onClick={(event) => event.stopPropagation()}>
          <Btn icon="folder" onClick={() => void workspace.pickTranscribeFiles()}>
            打开文件夹
          </Btn>
          <Btn primary disabled={busy || workspace.trFiles.length === 0} onClick={() => void workspace.runTranscribe()}>
            开始转录
          </Btn>
        </div>
      </div>

      <p className="vc-note">
        本地：电脑里的 faster-whisper 模型（离线，tools\asr_model 下）；云端：设置页{' '}
        <button type="button" className="vc-link" onClick={onOpenSettings} disabled={!onOpenSettings}>
          「ASR 语音识别」
        </button>
        填的服务商接口。点下拉即切换并写入引擎转录配置，失败原因请看旁边的提示条。
      </p>

      <div className="vc-voice">
        <div className="vc-voice-head">
          <span className="vc-voice-title">主播声纹</span>
          <span className="vc-voice-hint">录入主播的声音，转录后可只保留主播的字幕</span>
        </div>
        <div className="vc-voice-source">
          <span>源文件</span>
          <input
            className="input"
            value={workspace.voiceSource}
            placeholder="拖入或选择含主播人声的音视频（默认自动选段，整段丢进来即可）"
            onChange={(event) => workspace.setVoiceSource(event.target.value)}
          />
          <Btn icon="folder" onClick={() => void workspace.pickVoiceSource()}>
            浏览
          </Btn>
        </div>
        <div className="vc-voice-controls">
          <label className="vc-check">
            <input
              type="checkbox"
              checked={workspace.voiceAutoSegment}
              onChange={(event) => workspace.setVoiceAutoSegment(event.target.checked)}
            />
            自动选段（推荐）
          </label>
          <label className="vc-stepper">
            起点
            <Spin value={workspace.voiceStartAt} min={0} max={36000} onChange={workspace.setVoiceStartAt} />
            秒
          </label>
          <label className="vc-stepper">
            时长
            <Spin value={workspace.voiceDuration} min={1} max={600} onChange={workspace.setVoiceDuration} />
            秒
          </label>
          <label className="vc-name">
            名称
            <input
              className="input"
              value={workspace.voiceSpeaker}
              onChange={(event) => workspace.setVoiceSpeaker(event.target.value)}
            />
          </label>
          <div className="vc-voice-tail">
            <label className="vc-check vc-check-wide">
              <input
                type="checkbox"
                checked={workspace.voiceAppend}
                onChange={(event) => workspace.setVoiceAppend(event.target.checked)}
              />
              追加到已有同名声纹
            </label>
            <Btn
              primary
              className="vc-record"
              title="调用引擎录入主播声纹；自动选段会先做素材体检"
              disabled={workspace.voiceprintBusy || !workspace.voiceSource.trim()}
              onClick={() => void workspace.enrollVoiceprint()}
            >
              {workspace.voiceprintBusy ? '录入中…' : '开始录入'}
            </Btn>
          </div>
        </div>
        {workspace.voiceprintNote ? (
          <div className="vc-voice-note">{workspace.voiceprintNote}</div>
        ) : null}
      </div>

      {showVoiceList ? (
        <div className="vp-mask" role="dialog" aria-modal="true" onClick={() => setShowVoiceList(false)}>
          <div className="vp-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="vp-title">声纹库</div>
            <div className="vp-hint">
              勾选即落盘（与转录引擎共用 selection.json）；未勾选任何声纹时不会筛掉字幕。
            </div>
            <div className="vp-list">
              {workspace.vpTemplates.length === 0 ? (
                <div className="vp-empty">还没有录入过声纹。先在上方选择素材并点「开始录入」。</div>
              ) : (
                workspace.vpTemplates.map((name) => (
                  <div className="vp-row" key={name}>
                    <label className="vp-check">
                      <input
                        type="checkbox"
                        checked={workspace.vpSelection.includes(name)}
                        onChange={(event) => void workspace.selectVoiceprint(name, event.target.checked)}
                      />
                      <span>{name}</span>
                    </label>
                    <Btn className="vp-del" onClick={() => void workspace.deleteVoiceprint(name)}>
                      删除
                    </Btn>
                  </div>
                ))
              )}
            </div>
            <div className="vp-dir" title={workspace.vpDir}>
              目录：{workspace.vpDir || '未解析'}
            </div>
            <div className="vp-actions">
              <Btn onClick={() => void workspace.refreshVoiceprints()}>刷新</Btn>
              <Btn primary onClick={() => setShowVoiceList(false)}>
                关闭
              </Btn>
            </div>
          </div>
        </div>
      ) : null}

      {hasRun ? (
        <>
          <div className="vc-progress-row">
            <Progress value={progress.pct} className="grow" />
            <span className="vc-progress-label">{progress.label || '等待开始'}</span>
            <Btn icon="save" disabled={!workspace.trCues.length} onClick={() => void workspace.exportTranscribe()}>
              导出字幕
            </Btn>
          </div>

          <div className="vc-result">
            <div className="vc-section-head">
              <span className="vc-section-title">转录结果预览</span>
              <span className="vc-note">前 500 条；逐字稿与 SRT 输出到源文件同目录</span>
            </div>
            <div className="table-wrap vc-table-wrap">
              <table className="grid">
                <colgroup><col style={{ width: 50 }} /><col style={{ width: 110 }} /><col style={{ width: 110 }} /><col /></colgroup>
                <thead>
                  <tr><th>#</th><th>开始</th><th>结束</th><th>文本</th></tr>
                </thead>
                <tbody>
                  {workspace.trCues.length === 0 ? (
                    <tr><td colSpan={4} className="dim">尚无结果</td></tr>
                  ) : (
                    workspace.trCues.slice(0, 500).map((cue) => (
                      <tr key={cue.no}>
                        <td>{cue.no}</td>
                        <td>{cue.start}</td>
                        <td>{cue.end}</td>
                        <td title={cue.text}>{cue.text}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="vc-log">
            <div className="vc-section-head">
              <span className="vc-section-title">转录日志</span>
              <span className="vc-note">
                {workspace.trResult
                  ? `完成 ${workspace.trResult.total - workspace.trResult.failed}/${workspace.trResult.total}`
                  : '等待任务'}
              </span>
            </div>
            <LogView entries={workspace.logs.transcribe} height={110} />
          </div>
        </>
      ) : null}
    </div>
  )
}
