/**
 * 主进程 JobManager 单例装配。
 *
 * 池默认值：download=2（1–6，设置页可热更新）、split=1；未来 kind 直接复用同一实例。
 * 事件广播由 `registerJobIpc()` 注入（需要 Electron BrowserWindow）。
 */
import { JobManager } from './job-manager'

let singleton: JobManager | null = null

export function getJobManager(): JobManager {
  if (!singleton) {
    singleton = new JobManager({
      pools: {
        download: 2,
        split: 1
      }
    })
  }
  return singleton
}

/** 测试注入：替换单例并在需要时返回旧实例。 */
export function setJobManagerForTest(manager: JobManager | null): JobManager | null {
  const previous = singleton
  singleton = manager
  return previous
}