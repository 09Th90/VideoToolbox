// @version 4.22.5

/** 站内适配器单测：MediaWiki / 库街区 / 森空岛 / fz sitemap / Bing+DDG 兜底。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { HttpClient, HttpResponse } from '../../packages/calib-wiki/src/http/client'
import { mwSearch } from '../../packages/calib-wiki/src/mediawiki'
import { kuroSearch } from '../../packages/calib-wiki/src/providers/kuro'
import { resetSklandTokenCache, sklandSearch } from '../../packages/calib-wiki/src/providers/skland'
import { fzTitles, resetFzCache } from '../../packages/calib-wiki/src/providers/fz'
import { bingHits, parseDdg } from '../../packages/calib-wiki/src/providers/bing'
import { siteHits } from '../../packages/calib-wiki/src/search'
import { WORK_SITES } from '../../packages/calib-wiki/src/sites'

function response(text: string, status = 200, finalUrl = ''): HttpResponse {
  return { status, text, finalUrl, bytes: Buffer.byteLength(text), headers: {} }
}

/** 只实现被测代码用到的三个方法；返回记录便于断言请求参数。 */
function fakeHttp(handlers: {
  getJson?: (url: string) => unknown
  request?: (url: string) => HttpResponse
  postForm?: (url: string, body: Record<string, string>) => HttpResponse
}): { http: HttpClient; calls: string[] } {
  const calls: string[] = []
  const http = {
    getJson: async (url: string) => {
      calls.push(url)
      return handlers.getJson ? handlers.getJson(url) : {}
    },
    request: async (url: string) => {
      calls.push(url)
      return handlers.request ? handlers.request(url) : response('')
    },
    postForm: async (url: string, body: Record<string, string>) => {
      calls.push(`${url}?${new URLSearchParams(body).toString()}`)
      return handlers.postForm ? handlers.postForm(url, body) : response('{}', 500)
    }
  } as unknown as HttpClient
  return { http, calls }
}

test('mwSearch：按标题匹配度重排并清洗摘要', async () => {
  const { http, calls } = fakeHttp({
    getJson: () => ({
      query: {
        search: [
          { title: '阿米娅（近卫）', snippet: '近卫 <span>形态</span>' },
          { title: '阿米娅', snippet: '术师 <b>形态</b>' },
          { title: '罗德岛', snippet: '组织' }
        ]
      }
    })
  })
  const hits = await mwSearch(http, 'https://prts.wiki/api.php', '阿米娅')
  assert.deepEqual(hits.map((hit) => hit.title), ['阿米娅', '阿米娅（近卫）', '罗德岛'])
  assert.equal(hits[0].snippet, '术师 形态')
  assert.match(calls[0], /list=search/)
  assert.match(calls[0], /formatversion=2/)
})

test('kuroSearch：wiki_type=9 过滤首页图鉴与卡片类型，精确名最多 3 条', async () => {
  const { http, calls } = fakeHttp({
    postForm: () =>
      response(
        JSON.stringify({
          code: 200,
          data: {
            results: {
              records: [
                { name: '卡提希娅', id: 16790, fid: 1099, content: { type: 'vertical-figure', star: 5 } },
                { name: '卡提希娅·异格', id: 16791, fid: 1099, content: { type: 'square-figure' } },
                { name: '头像', id: 1, fid: 1363, content: { type: 'vertical-figure' } },
                { name: '同人图', id: 2, fid: 1099, content: { type: 'horizontal-figure' } }
              ]
            }
          }
        })
      )
  })
  const site = WORK_SITES['鸣潮'][0]
  const hits = await kuroSearch(http, site, '卡提希娅')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].url, 'https://wiki.kurobbs.com/mc/item/16790')
  assert.equal(hits[0].tier, '官网')
  assert.match(calls[0], /keyword=%E5%8D%A1%E6%8F%90%E5%B8%8C%E5%A8%85/)
})

test('sklandSearch：refresh 取 token 后签名检索，过滤噪声子类', async () => {
  resetSklandTokenCache()
  const { http, calls } = fakeHttp({
    request: (url) => {
      if (url.includes('/auth/refresh')) return response(JSON.stringify({ code: 0, data: { token: 'tok' } }))
      return response(
        JSON.stringify({
          code: 0,
          data: {
            items: [
              { name: '佩丽卡', itemId: 5, mainType: { name: '干员' }, subType: { name: '先锋' }, brief: { description: '终末地干员' } },
              { name: '佩丽卡壁纸', itemId: 6, mainType: { name: '干员' }, subType: { name: '游戏壁纸' } }
            ]
          }
        })
      )
    }
  })
  const site = WORK_SITES['终末地'][0]
  const hits = await sklandSearch(http, site, '佩丽卡')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].url, 'https://wiki.skland.com/endfield/item/5')
  assert.match(hits[0].snippet, /分类：干员\/先锋/)
  assert.equal(calls.filter((url) => url.includes('/auth/refresh')).length, 1)
  assert.match(calls[1], /\/web\/v1\/wiki\/item\/search\?keyword=/)
})

test('fzTitles：sitemap 索引按相关度 + 短标题排序', async () => {
  resetFzCache()
  const { http } = fakeHttp({
    request: () =>
      response(
        '<urlset><url><loc>https://www.fz.wiki/wiki/%E5%B9%B2%E5%91%98%2F%E4%BD%A9%E4%B8%BD%E5%8D%A1</loc></url>' +
          '<url><loc>https://www.fz.wiki/wiki/%E4%BD%A9%E4%B8%BD%E5%8D%A1</loc></url>' +
          '<url><loc>https://www.fz.wiki/other</loc></url></urlset>'
      )
  })
  const hits = await fzTitles(http, '佩丽卡')
  assert.deepEqual(hits.map(([title]) => title), ['佩丽卡', '干员/佩丽卡'])
})

test('bingHits：cn.bing.com 命中即停，结果做相关性过滤', async () => {
  const { http, calls } = fakeHttp({
    request: () =>
      response(
        '<li class="b_algo"><h2><a href="https://prts.wiki/w/阿米娅">阿米娅 - PRTS</a></h2><p>罗德岛领袖</p></li>' +
          '<li class="b_algo"><h2><a href="https://example.com/x">无关页</a></h2><p>别的游戏</p></li>'
      )
  })
  const hits = await bingHits(http, '明日方舟 阿米娅', '阿米娅')
  assert.equal(hits.length, 1)
  assert.equal(hits[0][1], 'https://prts.wiki/w/阿米娅')
  assert.equal(calls.length, 1)
})

test('bingHits：Bing 无结果时回落 DuckDuckGo', async () => {
  const { http, calls } = fakeHttp({
    request: (url) =>
      url.includes('duckduckgo')
        ? response(
            '<a class="result__a" href="https://prts.wiki/w/%E9%98%BF%E7%B1%B3%E5%A8%85">阿米娅 - PRTS</a>' +
              '<a class="result__snippet">罗德岛领袖</a>'
          )
        : response('<html>no results</html>')
  })
  const hits = await bingHits(http, '阿米娅', '阿米娅')
  assert.equal(hits.length, 1)
  assert.equal(calls.length, 3)
  assert.match(calls[2], /duckduckgo/)
})

test('siteHits：MediaWiki 站内命中带站点名与维基级别', async () => {
  const { http } = fakeHttp({
    getJson: () => ({ query: { search: [{ title: '阿米娅', snippet: '罗德岛领袖' }] } })
  })
  const hits = await siteHits(http, '边狱巴士', '阿米娅')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].tier, '维基')
  assert.equal(hits[0].source, 'wiki.gg·边狱')
})

test('parseDdg：uddg 参数还原真实地址', () => {
  const html =
    '<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fb">标题</a>' +
    '<a class="result__snippet">摘要</a>'
  assert.deepEqual(parseDdg(html), [['标题', 'https://example.com/b', '摘要']])
})
