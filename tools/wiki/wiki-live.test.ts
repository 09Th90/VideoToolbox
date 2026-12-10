// @version 4.22.5

/** 活网冒烟（默认跳过；VT_WIKI_LIVE=1 开启）：真实站点检索/抓取可用性。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createWikiTools } from '../../packages/calib-wiki/src/tools'

const LIVE = process.env.VT_WIKI_LIVE === '1'

test('活网：PRTS 检索阿米娅命中维基条目', { skip: !LIVE }, async () => {
  const tools = createWikiTools({ work: '明日方舟', timeoutMs: 15000 })
  const hits = await tools.searchStructured('明日方舟 阿米娅 官方名称')
  assert.ok(hits.length > 0)
  assert.ok(hits.some((hit) => hit.url.includes('prts.wiki')))
  assert.ok(hits.some((hit) => hit.title.includes('阿米娅')))
})

test('活网：PRTS wikitext 抓取含 infobox 字段', { skip: !LIVE }, async () => {
  const tools = createWikiTools({ timeoutMs: 15000 })
  const page = await tools.fetchStructured('https://prts.wiki/w/阿米娅')
  assert.equal(page.status, 200)
  assert.match(page.text, /干员名：阿米娅/)
})

test('活网：森空岛条目接口返回正文', { skip: !LIVE }, async () => {
  const tools = createWikiTools({ timeoutMs: 15000 })
  const page = await tools.fetchStructured('https://wiki.skland.com/endfield/item/5')
  assert.equal(page.status, 200)
  assert.match(page.text, /佩丽卡/)
  assert.ok(page.bytes > 1000)
})
