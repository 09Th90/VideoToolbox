// @version 4.22.5

import { Btn, Combo, LogView, Progress } from '../../../ui/primitives'
import type { SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'
import type { ComposeMode } from '../types'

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

/**
 * 第五段：字幕合成（新增）。
 *
 * 宿主契约（R4-03 shared）支持 video / sub / audio / out / container / mode；
 * 音轨非空时原样透传，由 Python 走 merge_pair，结果 mode 记为 merge。
 * soft / burn 出 MP4，mkv 用 container=mkv + 软字幕。
 */
export function ComposePane({ workspace }: { workspace: SubtitleWorkspace }) {
  const input = workspace.composeInputs
  const status = workspace.composeStatus
  const issue = workspace.composeIssue

  return (
    <>
      <p className="tab-caption">
        视频 + 字幕 + 可选音轨 → 单个容器。soft 软封装（MP4）、burn 硬字幕重编码（MP4）、
        mkv 多轨 MKV；音轨非空时由 Python 合并进输出。
        输出留空由服务按时间戳生成；指定时必须绝对路径且扩展名与容器一致。
      </p>

      <div className="sub-status-banner">
        <span className="grow">
          {workspace.composeSupported
            ? '宿主 compose:run 已就绪：视频 / 字幕 / 可选音轨 / 容器 / 模式经 preload 透传。'
            : '宿主未提供 compose:run；本面板不会伪造执行成功。'}
        </span>
        <span className={`sub-badge is-${workspace.composeSupported ? 'ok' : 'wait'}`}>
          {workspace.composeSupported ? 'compose 就绪' : '等待服务'}
        </span>
      </div>

      <div className="field-row">
        <span className="field-label">视频文件</span>
        <div className="ctl">
          <input className="input grow" readOnly value={input.video} placeholder="选择 mp4 / mkv 等视频" />
          <Btn icon="folder" onClick={() => void workspace.composePick('video')}>浏览…</Btn>
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">字幕文件</span>
        <div className="ctl">
          <input className="input grow" readOnly value={input.sub} placeholder="选择 .srt 字幕" />
          <Btn icon="folder" onClick={() => void workspace.composePick('sub')}>浏览…</Btn>
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">音轨（可选）</span>
        <div className="ctl">
          <input className="input grow" readOnly value={input.audio} placeholder="可选独立音轨；非空时 Python 走 merge_pair" />
          <Btn icon="folder" onClick={() => void workspace.composePick('audio')}>浏览…</Btn>
          {input.audio ? <Btn icon="trash" onClick={workspace.clearComposeAudio}>清除</Btn> : null}
        </div>
        <div className="field-note">
          不选则保持视频原音轨；选择后会把绝对路径透传给服务，合成结果模式记为 merge。
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">合成模式</span>
        <div className="ctl">
          <Combo
            value={input.mode}
            options={MODES}
            onChange={(mode) => workspace.setComposeMode(mode as ComposeMode)}
          />
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">输出位置</span>
        <div className="ctl">
          <input
            className="input grow"
            value={input.out}
            onChange={(event) => workspace.setComposeOut(event.target.value)}
            placeholder="留空 = 服务默认 agent_out/<时间戳>/<stem>.composed.mp4"
          />
        </div>
        <div className="field-note">
          soft / burn 需 .mp4；mkv 需 .mkv。输出路径必须是绝对路径；服务默认使用 unique 策略，不静默覆盖。
        </div>
      </div>

      <div className={`sub-compose-status is-${status.phase}`} id="composeResult">
        <div className="sub-status-head">
          <strong id="composeStage">{status.label}</strong>
          <span className="sub-badge">{PHASE_LABEL[status.phase] || status.phase}</span>
        </div>
        {status.phase === 'running' || status.pct > 0 ? (
          <Progress value={status.pct} />
        ) : null}
        {status.message ? <div className="sub-status-message">{status.message}</div> : null}
        {status.result ? (
          <div className="sub-status-grid">
            <span>输出</span><span className="mono" id="composeOut">{status.result.out || '—'}</span>
            <span>模式</span><span>{status.result.mode || input.mode}</span>
            <span>容器</span><span>{status.result.container || (input.mode === 'mkv' ? 'mkv' : 'mp4')}</span>
            <span>错误码</span><span>{status.result.code || '—'}</span>
            <span>半成品</span><span>{status.result.partialOutput ? '是（不得当成功）' : '否'}</span>
          </div>
        ) : null}
        {issue ? <div className="sub-status-message sub-warn">预检：{issue}</div> : null}
      </div>

      <div className="hrow">
        <span className="field-note">
          状态覆盖：等待宿主 / 预检 / 运行中 / 成功 / 失败 / 半成品；失败或半成品都不会被标记成成功。
        </span>
        <span className="grow" />
        <Btn
          primary
          icon="play"
          disabled={!workspace.composeSupported || workspace.busy.compose || Boolean(issue)}
          onClick={() => void workspace.runCompose()}
        >
          开始合成
        </Btn>
      </div>

      <h3>合成日志</h3>
      <LogView entries={workspace.logs.compose} height={160} />
    </>
  )
}
