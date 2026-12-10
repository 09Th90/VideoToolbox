// @version 4.22.5

/** 抓取：URL -> 站点识别 -> MediaWiki / 森空岛 / 普通 HTML 三路。 */
import { MAX_FETCH_CHARS, RENDER_SHELL_CHARS } from './constants.js'
import { extractDescription, extractTitle, focusText, stripHtml } from './html.js'
import { hostKey } from './query.js'
import { MW_HOSTS, WORK_SITES } from './sites.js'
import type { SiteSpec } from './types.js'
import type { HttpClient } from './http/client.js'
import { mwTarget, mwWikitext } from './mediawiki.js'
import { wikitextToText } from './wikitext.js'

export interface FetchPageResult {
  text: string
  finalUrl: string
  status: number
  bytes: number
}

/** 从 URL 识别站点（BWIKI 一个域名挂多个站，先按路径段区分）。 */
export function siteOf(rawUrl: string): SiteSpec | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  const host = hostKey(url.hostname || '')
  if (host === 'wiki.biligame.com') {
    const match = /^\/([^/]+)\//.exec(url.pathname || '')
    const site = match ? match[1] : ''
    if (site) {
      for (const sites of Object.values(WORK_SITES)) {
        for (const spec of sites) {
          if ((spec.api ?? '').includes(`/${site}/api.php`)) return spec
        }
      }
    }
    return { kind: 'mediawiki', name: 'BWIKI' }
  }
  for (const sites of Object.values(WORK_SITES)) {
    for (const spec of sites) {
      if (spec.host && host === spec.host) return spec
      const api = spec.api ?? ''
      if (api) {
        try {
          if (hostKey(new URL(api).hostname) === host) return spec
        } catch {
          /* 忽略坏模板 */
        }
      }
      const page = spec.page ?? ''
      if (page) {
        try {
          if (hostKey(new URL(page).hostname) === host) return spec
        } catch {
          /* 忽略坏模板 */
        }
      }
    }
  }
  if (host in MW_HOSTS) {
    const [api, page] = MW_HOSTS[host]
    return { kind: 'mediawiki', name: host, api, page, referer: `https://${host}/` }
  }
  return null
}

/** MediaWiki 页面抓取：wikitext -> 可读文本。 */
export async function fetchMediawiki(
  http: HttpClient,
  spec: SiteSpec | null,
  rawUrl: string,
  timeoutMs?: number
): Promise<FetchPageResult> {
  const target = mwTarget(spec, rawUrl)
  const api = target.api || spec?.api || ''
  if (!api || !target.title) return { text: '', finalUrl: rawUrl, status: 0, bytes: 0 }
  const wikitext = await mwWikitext(http, api, target.title, { referer: spec?.referer, timeoutMs })
  if (!wikitext) return { text: '', finalUrl: rawUrl, status: 0, bytes: 0 }
  const body = wikitextToText(wikitext)
  const header = `【${spec?.name || '维基'}｜页面「${target.title}」wikitext 摘录】\n`
  return { text: header + body, finalUrl: rawUrl, status: 200, bytes: Buffer.byteLength(wikitext) }
}

/** 普通 HTML 抓取：标题/描述 + 关键词窗口正文；SPA 壳显式标注。 */
export async function fetchHtmlPage(
  http: HttpClient,
  rawUrl: string,
  spec: SiteSpec | null,
  timeoutMs: number | undefined,
  keywords: string[]
): Promise<FetchPageResult> {
  const mobile = spec?.kind === 'spa'
  const response = await http.request(rawUrl, {
    timeoutMs,
    referer: spec?.referer,
    mobile
  })
  const pageTitle = extractTitle(response.text)
  const description = extractDescription(response.text)
  const body = focusText(stripHtml(response.text), keywords, MAX_FETCH_CHARS)
  if (body.length < RENDER_SHELL_CHARS && ['spa', 'fz', 'kuro', 'skland'].includes(spec?.kind ?? '')) {
    const shell =
      `【${spec?.name || '站点'}｜客户端渲染站】\n` +
      `页面标题：${pageTitle || '（未取到）'}\n` +
      `站点描述：${description || '（无）'}\n` +
      '说明：该站正文由浏览器端脚本渲染，静态抓取只能拿到标题/描述，' +
      '不构成条目正文证据；如需正文请在浏览器打开链接人工核对。'
    return { text: shell, finalUrl: response.finalUrl, status: response.status, bytes: response.bytes }
  }
  const head = `【${spec?.name || '页面'}｜${pageTitle || rawUrl}】`
  const withDescription = description ? `${head}\n站点描述：${description.slice(0, 200)}` : head
  return { text: `${withDescription}\n${body}`, finalUrl: response.finalUrl, status: response.status, bytes: response.bytes }
}
