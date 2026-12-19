// @version 4.26.1

/**
 * 退出清理编排：幂等、单项失败隔离、全局超时兜底。
 *
 * - 同一个 cleanup 函数多次调用共享同一个 Promise，只执行一次；
 * - 每个任务包一层 Promise.resolve().then，同步抛错也只影响自己；
 * - 超过 timeoutMs 立即 resolve，保证 app.quit() 不会被卡住的清理拖死。
 */
export function createQuitCleanup(
  tasks: ReadonlyArray<() => unknown>,
  timeoutMs = 8000
): () => Promise<void> {
  let shared: Promise<void> | null = null

  return function runQuitCleanup(): Promise<void> {
    if (shared) return shared
    shared = new Promise<void>((resolve) => {
      let settled = false
      let timer: NodeJS.Timeout | null = null
      const finish = (): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve()
      }
      timer = setTimeout(finish, timeoutMs)
      timer.unref?.()
      const runs = tasks.map((task) => Promise.resolve().then(() => task()))
      void Promise.allSettled(runs).then(finish, finish)
    })
    return shared
  }
}