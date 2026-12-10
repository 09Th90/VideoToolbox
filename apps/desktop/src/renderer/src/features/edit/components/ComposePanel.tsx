// @version 4.22.5

/**
 * 内嵌字幕面板（复用共享 compose:run 契约；不 import 兄弟积木）。
 *
 * 视频 = 当前编辑的视频；字幕 = 当前编辑的字幕文件（未保存时提示先保存，
 * 渲染层无 fs，不能写临时 embed.srt —— 契约裁剪记入 README）。
 * 宿主 api 由页面注入（唯一 IPC 边界仍是积木 api.ts）。
 */
import { Btn, Combo, LogView, Modal, Progress } from '../../../ui/primitives'
import type { SubtitleApi } from '../../../../../shared/types'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { pickMediaFile } from '../api'

const MODES = [
  { value: 'soft', label: '软字幕封装（MP4，字幕可开关）' },
  { value: 'burn', label: '硬字幕重编码（MP4，字幕烧进画面）' },
  { value: 'mkv', label: '多轨 MKV（软字幕封装，container=mkv）' }
]

const PHASE_LABEL: Record<string, string> = {
  idle: '等待输入',
  'waiting-host': '等待宿主 compose:run',
  ready: '已就绪',
  running: '运行中',
  success: '成功',
  partial: '失败（可能留下半成品）',
  failed: '失败'
}

interface ComposePanelProps {
  open: boolean
  api: SubtitleApi
  workspace: EditorWorkspace
  onClose: () => void
}

export function ComposePanel({ open, api, workspace, onClose }: ComposePanelProps) {
  const inputs = workspace.composeInputs
  const status = workspace.composeStatus

  const pickAudio = async (): Promise<void> => {
    const result = await pickMediaFile(api, '选择外挂音轨')
    if (result.canceled) return
    if (!result.ok || !result.path) {
      workspace.pushLog('compose', result.error || '选择音轨失败', 'err')
      return
    }
    if (result.kind && result.kind !== 'audio') {
      workspace.pushLog('compose', '所选文件不是音频：' + result.path, 'warn')
      return
    }
    workspace.setComposeInput({ audio: result.path })
  }

  return (
    <Modal open={open} title="内嵌字幕（软封装 copy，不重编码）" onClose={onClose} width={560}>
      <p className="field-note">
        视频 + 当前字幕 + 可选音轨 → 单个容器；字幕用当前编辑的这份。
        {!workspace.videoPath ? '内嵌字幕需要一段视频：请先打开视频（Ctrl+O）。' : ''}
      </p>

      <div className="field-row">
        <span className="field-label">视频文件</span>
        <div className="ctl">
          <input className="input grow mono" readOnly value={inputs.video} placeholder="先打开视频（Ctrl+O）" />
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">字幕文件</span>
        <div className="ctl">
          <input
            className="input grow mono"
            readOnly
            value={inputs.sub}
            placeholder="先保存当前字幕（内嵌需要字幕文件）"
          />
        </div>
        <div className="field-note">
          {inputs.sub ? '' : '当前字幕尚未保存到文件：先 Ctrl+S 保存后再内嵌。'}
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">音轨（可选）</span>
        <div className="ctl">
          <input className="input grow mono" readOnly value={inputs.audio} placeholder="可选独立音轨；非空时 Python 走 merge_pair" />
          <Btn icon="folder" onClick={() => void pickAudio()}>浏览…</Btn>
          {inputs.audio ? <Btn icon="trash" onClick={() => workspace.setComposeInput({ audio: '' })}>清除</Btn> : null}
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">合成模式</span>
        <div className="ctl">
          <Combo
            value={inputs.mode}
            options={MODES}
            onChange={(mode) => workspace.setComposeInput({ mode: mode as 'soft' | 'burn' | 'mkv' })}
          />
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">输出位置</span>
        <div className="ctl">
          <input
            className="input grow mono"
            value={inputs.out}
            onChange={(event) => workspace.setComposeInput({ out: event.target.value })}
            placeholder="留空 = 服务默认 agent_out/<时间戳>/<stem>.composed.mp4"
          />
        </div>
        <div className="field-note">soft / burn 需 .mp4；mkv 需 .mkv；输出必须是绝对路径。</div>
      </div>

      <div className={`sub-compose-status is-${status.phase}`}>
        <div className="sub-status-head">
          <strong>{status.label}</strong>
          <span className="sub-badge">{PHASE_LABEL[status.phase] || status.phase}</span>
        </div>
        {status.phase === 'running' || status.pct > 0 ? <Progress value={status.pct} /> : null}
        {status.message ? <div className="sub-status-message">{status.message}</div> : null}
        {status.result ? (
          <div className="sub-status-grid">
            <span>输出</span><span className="mono">{status.result.out || '—'}</span>
            <span>模式</span><span>{status.result.mode || inputs.mode}</span>
            <span>容器</span><span>{status.result.container || (inputs.mode === 'mkv' ? 'mkv' : 'mp4')}</span>
            <span>半成品</span><span>{status.result.partialOutput ? '是（不得当成功）' : '否'}</span>
          </div>
        ) : null}
      </div>

      <div className="hrow">
        <span className="field-note">失败或半成品都不会被标记成成功。</span>
        <span className="grow" />
        <Btn
          primary
          icon="play"
          disabled={!workspace.composeReady || workspace.busy.compose || !inputs.video || !inputs.sub}
          onClick={() => void workspace.runCompose()}
        >
          开始合成
        </Btn>
      </div>

      <h3>合成日志</h3>
      <LogView entries={workspace.logs.compose} height={140} />
    </Modal>
  )
}
