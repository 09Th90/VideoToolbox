// @version 4.22.5

/** Python 纯函数对拍：查询归一/相关性/分级/wikitext/签名/标题规范化/站点识别。 */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cleanQuery, detectWork, isRelevant, normalizeTitle, tierOf, titleRank } from '../../packages/calib-wiki/src/query'
import { wikitextToText } from '../../packages/calib-wiki/src/wikitext'
import { sklandSign } from '../../packages/calib-wiki/src/providers/skland'
import { siteOf } from '../../packages/calib-wiki/src/fetch'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ENGINE = path.resolve(ROOT, 'engine')

function pythonCommand(): { exe: string; prefix: string[] } {
  const exe = process.env.VT_PYTHON_EXE || 'py'
  return { exe, prefix: /(?:^|[\\/])py(?:\.exe)?$/i.test(exe) ? ['-3.12'] : [] }
}

function canRunPython(): boolean {
  const { exe, prefix } = pythonCommand()
  const probe = spawnSync(exe, [...prefix, '-c', 'import sys'], { encoding: 'utf8' })
  return !probe.error && probe.status === 0
}

const QUERIES = ['明日方舟 阿米娅 官方名称', '战双帕弥什 21号·森息 官方中文', '鸣潮 卡提希娅', '鸣潮', '  wuthering waves  卡提希娅  ', '']
const TITLES: Array<[string, string]> = [
  ['阿米娅', '阿米娅'],
  ['阿米娅（近卫）', '阿米娅'],
  ['魔王阿米娅', '阿米娅'],
  ['罗德岛', '阿米娅'],
  ['卡提希娅', '卡提希娅']
]
const RELEVANT: Array<[string, string, string]> = [
  ['卡提希娅', '卡提希娅', ''],
  ['卡提希娅', '漂泊者', '无关摘要'],
  ['阿米娅', '阿米娅（近卫）', '术师形态']
]
const TIERS = [
  'https://wiki.kurobbs.com/mc/item/16790',
  'https://prts.wiki/w/阿米娅',
  'https://baike.baidu.com/item/阿米娅',
  'https://www.bilibili.com/video/BV1',
  'https://example.com/x'
]
const WIKITEXT = [
  '{{干员信息\n|干员名=阿米娅\n|职业=术师\n|所属势力=罗德岛\n}}[[文件:x.png]]\n正文[[罗德岛|罗德岛]]说明',
  '{{#invoke:Data|get|name=测试}}\n== 一级标题 ==\n{| class="wikitable"\n|-\n| 表格 || 内容\n|}\n普通文本<ref>注释</ref>',
  '短模板{{color|red|红字}}与长模板{{模板|参数一=这是一个足够长的参数值用于保留|参数二=另一个足够长的参数值}}'
]
const SIGNS: Array<[string, string, string, string]> = [
  ['/web/v1/wiki/item/search', 'keyword=%E4%BD%A9%E4%B8%BD%E5%8D%A1', '1700000000', 'token'],
  ['/web/v1/auth/refresh', '', '1700000001', ''],
  ['/web/v1/wiki/item/search', 'keyword=test', '1700000002', 'abc123']
]
const NORMALIZE: Array<[string, string]> = [
  ['鸣潮', '共鸣者/爱弥斯'],
  ['明日方舟', '阿米娅（近卫）'],
  ['战双帕弥什', '21号·森息'],
  ['明日方舟', '干员一览'],
  ['明日方舟', 'Category:干员'],
  ['明日方舟', '■■']
]
const SITE_URLS = [
  'https://wiki.biligame.com/arknights/阿米娅',
  'https://wiki.biligame.com/wutheringwaves/共鸣者/爱弥斯',
  'https://endfield.wiki.gg/wiki/Akekuri',
  'https://prts.wiki/w/阿米娅',
  'https://wiki.skland.com/endfield/item/5',
  'https://example.com/x'
]

test('Python 纯函数对拍（clean_query/title_rank/is_relevant/tier_of/wikitext/sign/normalize/site_of）', { skip: !canRunPython() }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-wiki-parity-'))
  const input = path.join(dir, 'in.json')
  const output = path.join(dir, 'out.json')
  const script = path.join(dir, 'parity.py')
  fs.writeFileSync(
    input,
    JSON.stringify({ queries: QUERIES, titles: TITLES, relevant: RELEVANT, tiers: TIERS, wikitext: WIKITEXT, signs: SIGNS, normalize: NORMALIZE, siteUrls: SITE_URLS }),
    'utf8'
  )
  fs.writeFileSync(
    script,
    `# -*- coding: utf-8 -*-
import json, os, sys
root = os.environ["VT_ENGINE_ROOT"]
sys.path.insert(0, os.path.join(root, "src", "features", "calibrate"))
sys.path.insert(0, os.path.join(root, "src"))
import calib_web_agent as a
from calib_entity.wiki import sources

data = json.load(open(os.environ["VT_PARITY_IN"], encoding="utf-8"))
out = {
  "clean": [list(a._clean_query(q)) for q in data["queries"]],
  "detect": [a._detect_work(q) for q in data["queries"]],
  "titleRank": [a._title_rank(t, k) for t, k in data["titles"]],
  "relevant": [a._is_relevant(k, t, s) for k, t, s in data["relevant"]],
  "tiers": [a._tier_of(u) for u in data["tiers"]],
  "wikitext": [a._wikitext_to_text(w) for w in data["wikitext"]],
  "signs": [a._skland_sign(p, q, ts, key) for p, q, ts, key in data["signs"]],
  "normalize": [sources.normalize_title(w, t) for w, t in data["normalize"]],
  "siteNames": [((a._site_of(u) or {}).get("name") or None) for u in data["siteUrls"]],
}
json.dump(out, open(os.environ["VT_PARITY_OUT"], "w", encoding="utf-8"), ensure_ascii=False)
`,
    'utf8'
  )
  try {
    const { exe, prefix } = pythonCommand()
    const result = spawnSync(exe, [...prefix, script], {
      cwd: ENGINE,
      env: { ...process.env, VT_ENGINE_ROOT: ENGINE, VT_PARITY_IN: input, VT_PARITY_OUT: output, PYTHONIOENCODING: 'utf-8' },
      encoding: 'utf8'
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const py = JSON.parse(fs.readFileSync(output, 'utf8')) as Record<string, unknown[]>

    assert.deepEqual(QUERIES.map((query) => cleanQuery(query)), py.clean)
    assert.deepEqual(QUERIES.map((query) => detectWork(query)), py.detect)
    assert.deepEqual(TITLES.map(([title, term]) => titleRank(title, term)), py.titleRank)
    assert.deepEqual(RELEVANT.map(([term, title, snippet]) => isRelevant(term, title, snippet)), py.relevant)
    assert.deepEqual(TIERS.map((url) => tierOf(url)), py.tiers)
    assert.deepEqual(WIKITEXT.map((text) => wikitextToText(text)), py.wikitext)
    assert.deepEqual(SIGNS.map(([p, q, ts, key]) => sklandSign(p, q, ts, key)), py.signs)
    assert.deepEqual(NORMALIZE.map(([work, title]) => normalizeTitle(work, title)), py.normalize)
    assert.deepEqual(SITE_URLS.map((url) => siteOf(url)?.name ?? null), py.siteNames)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
