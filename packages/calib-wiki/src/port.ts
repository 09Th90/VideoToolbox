// @version 4.22.5

/** 原生优先、Python 兜底的 tool port 包装（工具名与 MCP 契约保持一致）。 */
import type { FetchPayload, SearchHit } from './types.js'
import { createWikiTools, type WikiTools, type WikiToolsOptions } from './tools.js'

export interface ToolPort {
  start(): Promise<void>
  callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T>
  close(): Promise<void>
}

export interface WikiToolPortOptions extends WikiToolsOptions {
  /** 显式关闭原生实现（等价 VT_WIKI_NATIVE=0）。 */
  native?: boolean
}

/** 环境变量 VT_WIKI_NATIVE=0 时整体回退 Python 引擎。 */
export function nativeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.VT_WIKI_NATIVE ?? '').trim() !== '0'
}

/**
 * 原生优先：web_search 先走 TS（站内 wiki + Bing），0 命中或异常再回落 Python；
 * web_fetch 先走 TS（MediaWiki/森空岛/HTML），异常再回落。
 */
export class WikiToolPort implements ToolPort {
  private readonly tools: WikiTools
  private readonly log: (message: string) => void
  private readonly enabled: boolean

  constructor(
    private readonly inner: ToolPort,
    options: WikiToolPortOptions = {}
  ) {
    this.tools = createWikiTools(options)
    this.log = options.log ?? (() => {})
    this.enabled = options.native ?? nativeEnabled()
  }

  start(): Promise<void> {
    return this.inner.start()
  }

  close(): Promise<void> {
    return this.inner.close()
  }

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    if (this.enabled && name === 'web_search') {
      const query = String(args.query ?? '')
      try {
        const results = await this.tools.searchStructured(query)
        if (results.length) {
          return {
            query,
            results,
            configured: true,
            source: 'native-wiki'
          } as T
        }
        this.log('  · 原生 wiki 检索 0 命中，回落 Python 引擎')
      } catch (error) {
        this.log(`  · 原生 wiki 检索异常（${(error as Error).name}），回落 Python 引擎`)
      }
    }
    if (this.enabled && name === 'web_fetch') {
      const url = String(args.url ?? '')
      try {
        const page = await this.tools.fetchStructured(url)
        return page as unknown as T
      } catch (error) {
        this.log(`  · 原生抓取异常（${(error as Error).name}），回落 Python 引擎`)
      }
    }
    return this.inner.callTool<T>(name, args)
  }
}

export { createWikiTools }
export type { SearchHit }
