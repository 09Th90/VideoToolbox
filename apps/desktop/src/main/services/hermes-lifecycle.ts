
/**
 * Hermes 内核进程生命周期登记（CL-4）。
 *
 * 主进程退出时先异步 dispose()（shutdown 帧 + 超时）；若系统直接触发 exit，
 * 再由同步 disposeSync() 强杀 worker 进程树，确保不残留 python.exe。
 */
export interface HermesLifecycleTarget {
  dispose(): Promise<void>
  disposeSync(): void
}

const runners = new Set<HermesLifecycleTarget>()
let exitHooked = false

function ensureExitHook(): void {
  if (exitHooked) return
  exitHooked = true
  process.once('exit', () => {
    disposeHermesRunnersSync()
  })
}

export function registerHermesRunner(runner: HermesLifecycleTarget): () => void {
  runners.add(runner)
  ensureExitHook()
  return () => {
    runners.delete(runner)
  }
}

export async function disposeHermesRunners(): Promise<void> {
  const list = [...runners]
  runners.clear()
  await Promise.allSettled(list.map((r) => Promise.resolve().then(() => r.dispose())))
}

export function disposeHermesRunnersSync(): void {
  for (const runner of [...runners]) {
    try {
      runner.disposeSync()
    } catch {
      // 退出阶段不抛出
    }
  }
  runners.clear()
}
