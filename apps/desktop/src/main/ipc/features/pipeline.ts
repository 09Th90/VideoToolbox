// @version 4.22.5

/**
 * 功能：流水线（pipeline:command，Round8 B-2）。
 *
 * 10 个 op 经单条 invoke 通道下发（op 名点分；2026-12-08 增 cancel）；handler 只转调 daemon 门面
 * `pipelineCommand(action)`，不在此文件做参数重校验之外的业务判断——
 * op 合法性由 PipelineCommandAction 类型 + daemon 的 invalid-request 兜底。
 * pipeline:state / pipeline:log 为独立事件平面（见 shared/pipeline-contract.ts），
 * 由 daemon 经主进程转发，不在本处理器表注册、不计业务通道。
 */
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { pipelineCommand } from '../../services/pipeline-daemon'
import type { PipelineCommandAction, PipelineCommandResult } from '../../../shared/types'
import type { FeatureIpcHandlers } from '../registry'

export const pipelineHandlers = {
  [IPC_CHANNELS.pipelineCommand]: (
    _event,
    action: PipelineCommandAction
  ): Promise<PipelineCommandResult> => pipelineCommand(action)
} satisfies FeatureIpcHandlers
