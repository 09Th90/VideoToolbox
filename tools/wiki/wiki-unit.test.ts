// @version 4.22.5

/** 纯函数单测：查询归一 / HTML / wikitext / 标题规范化 / 必应解析 / URL 识别。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cleanQuery,
  dedupe,
  detectWork,
  formatResults,
  isLatin,
  isRelevant,
  normalizeTitle,
  sortHits,
  tierKeyOf,
  tierOf,
  titleRank
} from '../../packages/calib-wiki/src/query'
import { fillTitle } from '../../packages/calib-wiki/src/search'
import { decodeEntities, extractDescription, extractTitle, focusText, stripHtml, stripTags } from '../../packages/calib-wiki/src/html'
import { wikitextToText } from '../../packages/calib-wiki/src/wikitext'
import { siteOf } from '../../packages/calib-wiki/src/fetch'
import { parseBing, parseDdg, unwrapBingLink } from '../../packages/calib-wiki/src/providers/bing'
import { sklandSign } from '../../packages/calib-wiki/src/providers/skland'
import type { RawHit } from '../../packages/calib-wiki/src/types'

test('detectWork/cleanQuery：别名剥离后保留核心词', () => {
  assert.equal(detectWork('鸣潮 卡提希娅 官方名称'), '鸣潮')
  assert.equal(detectWork('绝区零 仪玄'), '')
  assert.deepEqual(cleanQuery('明日方舟 阿米娅 官方名称'), ['明日方舟', '阿米娅'])
  assert.deepEqual(cleanQuery('战双帕弥什 21号·森息 官方中文'), ['战双', '21号·森息'])
  // 只有作品名时回退原 query，不能把 term 洗成空串
  assert.deepEqual(cleanQuery('鸣潮'), ['鸣潮', '鸣潮'])
})

test('isRelevant/titleRank：整词与 2-gram 覆盖', () => {
  assert.equal(isRelevant('卡提希娅', '卡提希娅', ''), true)
  assert.equal(isRelevant('卡提希娅', '漂泊者', '无关摘要'), false)
  assert.equal(isRelevant('', '任何标题', ''), true)
  assert.equal(titleRank('阿米娅', '阿米娅'), 0)
  assert.equal(titleRank('阿米娅（近卫）', '阿米娅'), 1)
  assert.equal(titleRank('魔王阿米娅', '阿米娅'), 2)
  assert.equal(titleRank('罗德岛', '阿米娅'), 3)
})

test('tierOf/tierKeyOf：官网 > 维基 > 百科 > 社区', () => {
  assert.equal(tierOf('https://wiki.kurobbs.com/mc/item/16790'), '官网')
  assert.equal(tierOf('https://prts.wiki/w/阿米娅'), '维基')
  assert.equal(tierOf('https://baike.baidu.com/item/阿米娅'), '百科')
  assert.equal(tierOf('https://www.bilibili.com/video/BV1'), '社区')
  assert.equal(tierOf('https://example.com/x'), '其他')
  assert.equal(tierKeyOf('维基'), 'wiki')
  assert.equal(tierKeyOf('https://wiki.kurobbs.com/mc/item/1'), 'official')
})

test('dedupe/sortHits/formatResults：URL 归一与来源排序', () => {
  const hits: RawHit[] = [
    { title: 'A', url: 'https://www.example.com/a/', snippet: '', tier: '其他', source: 'Bing' },
    { title: 'A2', url: 'http://example.com/a', snippet: '重复', tier: '其他', source: 'Bing' },
    { title: 'B', url: 'https://prts.wiki/w/B', snippet: '维基', tier: '维基', source: 'PRTS' },
    { title: 'C', url: 'https://wiki.kurobbs.com/c', snippet: '官网', tier: '官网', source: '库街区WIKI' }
  ]
  const ordered = sortHits(dedupe(hits), '')
  assert.deepEqual(ordered.map((hit) => hit.title), ['C', 'B', 'A'])
  const text = formatResults('测试', '', '', ordered)
  assert.match(text, /共 3 条/)
  assert.match(text, /\[官网·库街区WIKI\] C/)
  assert.match(text, /\[维基·PRTS\] B/)
})

test('normalizeTitle：命名空间/括号/战双主名', () => {
  assert.deepEqual(normalizeTitle('鸣潮', '共鸣者/爱弥斯'), ['爱弥斯'])
  assert.deepEqual(normalizeTitle('明日方舟', '阿米娅（近卫）'), ['阿米娅（近卫）', '阿米娅'])
  assert.deepEqual(normalizeTitle('战双帕弥什', '21号·森息'), ['21号·森息', '21号'])
  assert.deepEqual(normalizeTitle('明日方舟', '干员一览'), [])
  assert.deepEqual(normalizeTitle('明日方舟', 'Category:干员'), [])
  assert.deepEqual(normalizeTitle('明日方舟', '■■'), [])
  assert.equal(isLatin('Mon3tr'), true)
  assert.equal(isLatin('阿米娅'), false)
})

test('html：实体/标签/正文窗口/标题描述', () => {
  assert.equal(decodeEntities('A&amp;B&nbsp;&#65;'), 'A&B\u00a0A')
  assert.equal(stripTags('<b>标题</b>'), '标题')
  assert.equal(stripHtml('<p>第一段</p><p>第二段</p>'), '第一段\n第二段')
  const page = '<html><head><title>测试页 - 站点</title><meta name="description" content="描述文本"></head><body><p>无关</p><p>关键词在这里</p></body></html>'
  assert.equal(extractTitle(page), '测试页 - 站点')
  assert.equal(extractDescription(page), '描述文本')
  assert.match(focusText(stripHtml(page), ['关键词'], 100), /关键词在这里/)
})

test('wikitextToText：infobox 字段优先 + 长模板保留 + 标记剥离', () => {
  const text = wikitextToText(
    '{{干员信息\n|干员名=阿米娅\n|职业=术师\n|所属势力=罗德岛\n}}[[文件:x.png]]\n正文[[罗德岛|罗德岛]]说明'
  )
  assert.match(text, /^干员名：阿米娅；职业：术师；所属势力：罗德岛/)
  assert.match(text, /正文罗德岛说明/)
  assert.doesNotMatch(text, /\[\[|\{\{/)
})

test('siteOf：BWIKI 按路径段识别，wiki.gg 按域名', () => {
  assert.equal(siteOf('https://wiki.biligame.com/arknights/阿米娅')?.name, 'BWIKI·明日方舟')
  assert.equal(siteOf('https://wiki.biligame.com/wutheringwaves/共鸣者/爱弥斯')?.name, 'BWIKI·鸣潮')
  assert.equal(siteOf('https://endfield.wiki.gg/wiki/Akekuri')?.name, 'wiki.gg·终末地')
  assert.equal(siteOf('https://prts.wiki/w/阿米娅')?.name, 'PRTS')
  assert.equal(siteOf('https://wiki.skland.com/endfield/item/5')?.name, '森空岛WIKI')
  assert.equal(siteOf('https://example.com/x'), null)
})

test('fillTitle：中文按 path 段编码，保留斜杠', () => {
  assert.equal(fillTitle('https://prts.wiki/w/{title}', '阿米娅'), 'https://prts.wiki/w/%E9%98%BF%E7%B1%B3%E5%A8%85')
  assert.equal(fillTitle('https://x/wiki/{title}', '共鸣者/爱弥斯'), 'https://x/wiki/%E5%85%B1%E9%B8%A3%E8%80%85/%E7%88%B1%E5%BC%A5%E6%96%AF')
})

test('bing：ck/a 还原、结果解析、DDG uddg 还原', () => {
  const target = 'https://prts.wiki/w/阿米娅'
  const encoded = Buffer.from(target, 'utf8').toString('base64url')
  assert.equal(unwrapBingLink(`https://www.bing.com/ck/a?u=a1${encoded}`), target)
  const html =
    '<li class="b_algo"><h2><a href="https://example.com/a">标题<b>A</b></a></h2><p>摘要&nbsp;文本</p></li>'
  assert.deepEqual(parseBing(html), [['标题A', 'https://example.com/a', '摘要\u00a0文本']])
  const ddg =
    '<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fb">DDG 标题</a>' +
    '<a class="result__snippet">DDG 摘要</a>'
  assert.deepEqual(parseDdg(ddg), [['DDG 标题', 'https://example.com/b', 'DDG 摘要']])
})

test('sklandSign：确定性 32 位小写 hex', () => {
  const sign = sklandSign('/web/v1/wiki/item/search', 'keyword=%E9%85%8D%E4%B8%BD%E5%8D%A1', '1700000000', 'token')
  assert.match(sign, /^[0-9a-f]{32}$/)
  assert.equal(sign, sklandSign('/web/v1/wiki/item/search', 'keyword=%E9%85%8D%E4%B8%BD%E5%8D%A1', '1700000000', 'token'))
})
