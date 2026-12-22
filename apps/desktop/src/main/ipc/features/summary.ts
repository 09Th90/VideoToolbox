
/**
 * 功能：字幕发布总结（summary:run）。
 *
 * 读源 .srt → 走 Python AI 桥（calib_mcp_server.py --llm-chat，配置由设置服务注入）
 * 生成 10 段时间轴 / 10 个标签 / 中文标题 → 同名 `.总结.md` 落盘。
 * 与校准谱系解耦：不要求先跑完一校 / 二校，任何时候都能对源字幕生成。
 */
import { app } from 'electron'
import { IPC_CHANNELS } from '../../../shared/ipc-contract'
import { readCalibAiRoles } from '../../services/calib-ai-config'
import { resolveCalibRuntime } from '../../services/calib-runtime'
import { discoverPythonRoot } from '../../services/python-runtime'
import { runSubtitleSummary } from '../../services/subtitle-summary'
import type { FeatureIpcHandlers } from '../registry'

export const summaryHandlers = {
  [IPC_CHANNELS.summaryRun]: async (_event, options) => {
    const runtime = resolveCalibRuntime({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      cwd: process.cwd()
    })
    const pythonRoot = discoverPythonRoot({ appPath: app.getAppPath() })
    // 单源对齐设置页（userData/settings.json）：注入 VT_CALIB_LLM_* 到子进程 env，
    // 避免 Python 桥接只读旧版 data/credentials.json 误报「未找到 AI API Key」。
    const { roles, error } = readCalibAiRoles()
    const proposer = roles.proposer
    const llmEnv: NodeJS.ProcessEnv = { ...process.env }
    if (proposer) {
      llmEnv.VT_CALIB_LLM_BASE_URL = proposer.baseUrl
      llmEnv.VT_CALIB_LLM_MODEL = proposer.model
      llmEnv.VT_CALIB_LLM_API_KEY = proposer.apiKey
    } else if (error) {
      return { ok: false, error }
    }
    return runSubtitleSummary(options, {
      pythonRoot,
      pythonExe: runtime.pythonExe,
      pythonArgsPrefix: runtime.pythonArgsPrefix,
      serverPath: runtime.serverPath,
      env: llmEnv
    })
  }
} satisfies FeatureIpcHandlers
