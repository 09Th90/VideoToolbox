import { app } from 'electron'
import os from 'node:os'
import path from 'node:path'
import { IPC_EVENTS } from '../../shared/ipc-contract'
import type { CalibAgentCommand, CalibAgentCommandResult } from '../../shared/types'
import { emitToRenderer } from '../ipc/runtime'
import { CalibJobService } from '../services/calib-job'
import { resolveCalibRuntime, verifyCalibRuntime } from './calib-runtime'

let service: CalibJobService | null = null

function runtime() {
  return resolveCalibRuntime({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  })
}

/** Main 单例；作业根放 userData，测试/CLI 环境退回临时目录。 */
export function getCalibJobService(): CalibJobService {
  if (service) return service
  const verified = verifyCalibRuntime({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    cwd: process.cwd()
  })
  if (!verified.ok) throw new Error(`Python 运行时完整性校验失败：${verified.errors.join('；')}`)
  const workRoot = (() => {
    try {
      return path.join(app.getPath('userData'), 'calib-jobs')
    } catch {
      return path.join(os.tmpdir(), 'vt-calib-jobs')
    }
  })()
  const paths = runtime()
  service = new CalibJobService({
    workRoot,
    serverPath: paths.serverPath,
    pythonExe: paths.pythonExe,
    pythonArgsPrefix: paths.pythonArgsPrefix,
    onEvent: (event) => emitToRenderer(IPC_EVENTS.calibAgentEvent, event)
  })
  return service
}

export function handleCalibAgentCommand(command: CalibAgentCommand): CalibAgentCommandResult {
  try {
    const jobs = getCalibJobService()
    switch (command.action) {
      case 'start':
        return { ok: true, job: jobs.start(command) }
      case 'cancel':
        return { ok: true, job: jobs.cancel(command.jobId) }
      case 'resume':
        return { ok: true, job: jobs.resume(command.jobId) }
      case 'status': {
        const result = jobs.status(command.jobId)
        return Array.isArray(result) ? { ok: true, jobs: result } : { ok: true, job: result }
      }
      default:
        return { ok: false, error: '未知作业命令' }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
