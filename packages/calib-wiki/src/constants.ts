// @version 4.22.5

/** 与原版 `calib_web_agent.py` 对齐的网络与返回上限。 */

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36'

export const UA_MOBILE =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36'

/** 名单链专用 UA（原版 `calib_entity/wiki/client.py`）。 */
export const UA_BOT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 ' +
  'VideoToolbox-CalibBot/1.0 (+local use)'

/** 单次抓页最多回填给模型的正文字符数。 */
export const MAX_FETCH_CHARS = 6000
/** 搜索结果保留条数（每通道）。 */
export const MAX_RESULTS = 5
/** 汇总后最多回填条数。 */
export const MAX_TOTAL_HITS = 8
/** Bing 超时（秒）。 */
export const BING_TIMEOUT = 12
/** DDG 只用更短的独立超时（秒）。 */
export const DDG_TIMEOUT = 5
/** 页面正文少于该字符数且站点为 SPA/Next.js 时，判定「客户端渲染」。 */
export const RENDER_SHELL_CHARS = 220
/** 默认单请求超时（毫秒，对齐原版 12s）。 */
export const DEFAULT_TIMEOUT_MS = 12_000
/** 站点适配单站上限（毫秒，对齐原版 `min(timeout, 8)`）。 */
export const SITE_TIMEOUT_MS = 8_000
/** 单次工具总预算（毫秒）。 */
export const TOOL_BUDGET_MS = 20_000
/** web_fetch 响应上限（字节，对齐 MCP 的 2_000_000）。 */
export const MAX_FETCH_BYTES = 2_000_000
/** 请求间最小间隔（毫秒）。 */
export const REQUEST_PAUSE_MS = 150
/** BWIKI 567 等状态的重试退避（毫秒）。 */
export const RETRY_BACKOFF_MS = 400
/** 进程内检索/抓取缓存时长（毫秒）。 */
export const CACHE_TTL_MS = 10 * 60 * 1000
