
/**
 * 功能：字幕发布总结（summary:run）。
 *
 * 读源 .srt → 走 Python AI 桥（calib_mcp_server.py --llm-chat，配置由设置服务注入）
 * 生成 10 段时间轴 / 10 个标签 / 中文标题 → 同名 `.总结.md` 落盘。
 * 与校准谱系解耦：不要求先跑完一校 / 二校，任何时候都能对源字幕生成。
 */
import { app } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { resolveSettingsAiRuntime, buildSettingsAiOptions } from '../../services/settings-ai-chat'
import { runSubtitleSummary } from '../../services/subtitle-summary'
import type { FeatureIpcHandlers } from '../registry'

export const summaryHandlers = {
  [IPC_CHANNELS.summaryRun]: async (_event, options) => {
    const runtime = resolveSettingsAiRuntime({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      cwd: process.cwd()
    })
    // 单源对齐设置页（userData/settings.json）；总结是结构化整理，不开启长思考链。
    const built = buildSettingsAiOptions(runtime, { VT_CALIB_LLM_THINKING: '0' })
    if (!built.ok || !built.options) {
      return { ok: false, error: built.error ?? '未配置可用的 AI 通道' }
    }
    return runSubtitleSummary(options, built.options)
  }
} satisfies FeatureIpcHandlers
