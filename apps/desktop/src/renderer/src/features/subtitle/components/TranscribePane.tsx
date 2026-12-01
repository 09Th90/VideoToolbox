import type { AppConfig } from '../../../../../shared/types'
import { Btn, Combo, LogView, Progress } from '../../../ui/primitives'
import { summarizeFiles, type SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'

const LANGUAGES = ['自动检测', '英语', '日语', '韩语', '中文'].map((label) => ({ value: label, label }))

/**
 * 第二段：语音转录。
 *
 * 本页只允许临时修改「识别语言」。source / model / smartSplit / wordTimestamps
 * 不提供可编辑控件，而是显示设置页 ASR 组的当前快照，并明确指路到设置页；
 * 请求里也只带 language，避免“看起来生效、实际被主进程忽略”。
 */
export function TranscribePane({
  workspace,
  asr,
  onOpenSettings
}: {
  workspace: SubtitleWorkspace
  asr: AppConfig['asr']
  onOpenSettings?: () => void
}) {
  return (
    <>
      <p className="tab-caption">
        把视频/音频转录成 SRT；源文件与输出同目录，同名不覆盖会自动加 (2)。本页只临时改识别语言，
        模型来源 / 模型名 / 智能切分 / 逐字时间戳请到「设置 → ASR」修改。
      </p>

      <div className="field-row">
        <span className="field-label">输入文件</span>
        <div className="ctl">
          <input
            className="input"
            readOnly
            value={summarizeFiles(workspace.trFiles)}
            placeholder="尚未选择文件"
          />
          <Btn icon="folder" onClick={() => void workspace.pickTranscribeFiles()}>选择视频</Btn>
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">识别语言（仅本页可改）</span>
        <div className="ctl">
          <Combo
            value={workspace.trLanguage}
            options={LANGUAGES}
            onChange={(language) => workspace.setTrLanguage(language)}
          />
          <span className="field-note">其余转录参数由设置页 ASR 组持有</span>
        </div>
      </div>

      <div className="stg-readonly-panel">
        <div className="stg-readonly-title">引擎参数（只读）</div>
        <div className="field-row">
          <span className="field-label">模型来源</span>
          <div className="ctl">
            <input
              className="input"
              readOnly
              value={asr.mode === 'local' ? '本地独立模型（faster-whisper）' : '自有 ASR 服务（Whisper 兼容）'}
            />
          </div>
        </div>
        <div className="field-row">
          <span className="field-label">模型名</span>
          <div className="ctl">
            <input className="input" readOnly value={asr.model || '—'} />
          </div>
        </div>
        <div className="hrow">
          <span className="grow">长音频智能切分</span>
          <span className="dim">{asr.smartSplit ? '开启' : '关闭'}</span>
        </div>
        <div className="hrow">
          <span className="grow">逐字时间戳（部分服务不支持）</span>
          <span className="dim">{asr.wordTimestamps ? '开启' : '关闭'}</span>
        </div>
        <div className="hrow">
          <span className="field-note">以上来自启动时 AppConfig 快照；Python ASR 设置保存后需服务化切换才生效。</span>
          <span className="grow" />
          <Btn icon="settings" onClick={onOpenSettings} disabled={!onOpenSettings}>
            去设置页修改
          </Btn>
        </div>
      </div>

      <div className="hrow">
        <Progress value={workspace.trProgress.pct} className="grow" />
        <span className="dim nowrap" style={{ fontSize: 12 }} id="trStage">
          {workspace.trProgress.label}
        </span>
        <Btn primary icon="play" disabled={workspace.busy.transcribe} onClick={() => void workspace.runTranscribe()}>
          开始转录
        </Btn>
      </div>

      <h3>转录结果预览 <span className="field-note">（前 500 条）</span></h3>
      <div className="table-wrap">
        <table className="grid">
          <colgroup><col style={{ width: 50 }} /><col style={{ width: 110 }} /><col style={{ width: 110 }} /><col /></colgroup>
          <thead>
            <tr><th>#</th><th>开始</th><th>结束</th><th>文本</th></tr>
          </thead>
          <tbody id="trBody">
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

      <div className="hrow">
        <span className="field-note" id="trResultSummary">
          {workspace.trResult
            ? `完成 ${workspace.trResult.total - workspace.trResult.failed}/${workspace.trResult.total}`
            : '逐字稿及 SRT 内嵌输出到源文件同目录'}
        </span>
        <span className="grow" />
        <Btn icon="save" onClick={() => void workspace.exportTranscribe()}>导出字幕</Btn>
      </div>

      <span style={{ display: 'none' }} id="trOut"></span>

      <h3>转录日志</h3>
      <LogView entries={workspace.logs.transcribe} height={150} />
    </>
  )
}
