interface PluginMainContext {
  pluginId: string
  revision: string
  pluginDir: string
  userDataDir: string
  log?: {
    info(message: string, detail?: unknown): void
    warn(message: string, detail?: unknown): void
    error(message: string, detail?: unknown): void
  }
}

type PluginHandler = (args: unknown, ctx: PluginMainContext) => unknown | Promise<unknown>

export function register(ctx: PluginMainContext): Record<string, PluginHandler> {
  ctx.log?.info?.('hello plugin registered')
  return {
    ping(args: unknown) {
      return {
        pong: true,
        pluginId: ctx.pluginId,
        revision: ctx.revision,
        echo: args ?? null
      }
    }
  }
}

export function unregister(): void {
  // 示例没有需要释放的资源；真实插件在这里清理定时器 / 子进程 / 句柄。
}