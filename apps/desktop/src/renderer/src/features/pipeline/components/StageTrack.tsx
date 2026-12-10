// @version 4.22.5

/**
 * 阶段轨道：8 阶段圆点 + 标签，点击圆点按 STAGE_JUMP 跳转到对应功能页。
 * 组件本身不接触注册表 / 壳层，跳转回调由页面注入。
 */
import type { PipelineStage, PipelineStageKey } from '../../../../../shared/types'
import { STAGE_JUMP, STAGE_STATE_LABEL } from '../stages'

interface StageTrackProps {
  stages: PipelineStage[]
  onJump: (stageKey: PipelineStageKey) => void
}

export function StageTrack({ stages, onJump }: StageTrackProps) {
  return (
    <div className="pp-stage-link">
      {stages.map((stage, index) => (
        <span className="pp-stage-wrap" key={stage.key}>
          <button
            type="button"
            className={`pp-dot ${stage.state}`}
            title={`${stage.label}：${STAGE_STATE_LABEL[stage.state]}${stage.reason ? `（${stage.reason}）` : ''}${stage.error ? `（${stage.error}）` : ''}`}
            onClick={() => onJump(stage.key)}
          />
          <span className="pp-stage-text">{stage.label}</span>
          {index < stages.length - 1 ? <span className="pp-connector" /> : null}
        </span>
      ))}
    </div>
  )
}

/** 供任务卡判断某阶段是否可跳转（当前所有阶段均映射到目标页）。 */
export function jumpTarget(stageKey: PipelineStageKey): string {
  return STAGE_JUMP[stageKey]
}
