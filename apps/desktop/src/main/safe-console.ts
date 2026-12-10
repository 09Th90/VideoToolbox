// @version 4.22.5

/**
 * 主进程控制台兜底。
 *
 * 从控制台 / 批处理 / 管道启动时，启动器进程退出会让主进程的 stdout、stderr 变成断管；
 * 此后任何一次 console.* 写入都会抛 `EPIPE: broken pipe, write`，被 Electron 当成主进程
 * 未捕获异常，弹出「A JavaScript error occurred in the main process」。
 * 日志写不出去可以接受（本来就没人接了），主进程不能因此崩溃：这里把管道类错误吞掉，
 * 其余写入异常保持原有行为，不掩盖真正的程序错误。
 */

const PIPE_ERROR_CODES: ReadonlySet<string> = new Set([
  'EPIPE',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END'
])

function isPipeError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && PIPE_ERROR_CODES.has(code)
}

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug' | 'trace'

export function installSafeConsole(): void {
  // 1) 断管只是「读者没了」，不该冒成 uncaughtException。
  //    其余写失败同样没有可用的上报通道（上报的就是这条坏掉的流），一律不中断进程。
  for (const stream of [process.stdout, process.stderr]) {
    if (!stream || typeof stream.on !== 'function') continue
    stream.on('error', () => undefined)
  }

  // 2) 已经断开的流再写会同步抛错，逐方法包一层。
  const target = console as unknown as Record<ConsoleMethod, (...args: unknown[]) => void>
  const methods: ConsoleMethod[] = ['log', 'info', 'warn', 'error', 'debug', 'trace']
  for (const method of methods) {
    const original = target[method].bind(console)
    target[method] = (...args: unknown[]): void => {
      try {
        original(...args)
      } catch (error) {
        if (isPipeError(error)) return
        throw error
      }
    }
  }
}
