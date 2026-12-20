---
name: wiki-crawl
description: 字幕校准的证据查证技能：用 web_search / web_fetch 查四款游戏的官方 wiki（鸣潮库街区、明日方舟 PRTS/BWIKI、终末地森空岛/fz/wiki.gg、战双库街区/BWIKI），并用 npm run wiki:roster 更新对象库作品归属。当校准 AI 需要确认专名官方写法、打开 wiki 条目逐字核对、或补全作品归属时使用。触发词：官方名、官方中文、wiki、PRTS、BWIKI、森空岛、库街区、fz.wiki、wiki.gg、wiki:roster。
---

# Wiki 查证技能（字幕校准）

## 什么时候用

- 校准库（`kb_lookup`）查不到，或只给出低置信候选；
- 专名有多个写法，需要官方 wiki 的条目名/正文定名；
- 需要逐字核对技能名、地名、活动名、版本名；
- 需要补全对象库缺失的作品归属（走名单链，不改字幕）。

**只读证据**：wiki 结果用于判断「官方怎么写」，不得整段照抄进字幕，不得因检索不到就臆造译名。

## 工具一：`web_search`

参数：`{ query: string }`。query 建议带作品名 + 专名，例如：

```text
明日方舟 阿米娅 官方名称
鸣潮 卡提希娅 官方中文
终末地 佩丽卡 官方名称
战双帕弥什 21号·森息 官方名称
```

返回 `{ query, results: [{title,url,tier,snippet,exact}], configured, source }`。

- `tier`：`official`（库街区/官网）→ `wiki`（PRTS/BWIKI/fz/wiki.gg）→ `encyclopedia` → `community` → `other`；优先采信高 tier。
- `exact=true` 表示条目标题与核心词完全一致，这是最强的「官方写法」信号；但仍要 `web_fetch` 看正文确认。
- 结果为空或全不相关时，不要重复同一 query；换「作品 + 英文名/日文名」或直接 `web_fetch` 已知 wiki 页面。

## 工具二：`web_fetch`

参数：`{ url: string }`。返回 `{ url, status, bytes, text }`。

- PRTS / BWIKI / wiki.gg 页面会自动转成 wikitext 摘录，优先看 `【站点｜页面「标题」wikitext 摘录】` 后的 infobox 字段（`干员名` / `职业` / `所属势力` 等）。
- 森空岛条目（`https://wiki.skland.com/<game>/item/<id>`）走公开接口返回正文。
- fz.wiki / 库街区页面若返回「客户端渲染站」，说明静态抓不到正文：只能把标题/描述当线索，不要把它当条目正文证据。
- 只允许 `http/https`；私网/本机地址会被拒绝。

## 标准查证流程

1. `kb_lookup` 查校准库；
2. 缺失的专名 → `web_search`（每块不超过 3 次，证据够定名立即停）；
3. 命中 `official`/`wiki` 且标题接近 → `web_fetch` 打开条目，确认正文里的官方写法；
4. 仍无官方写法 → 保留原样，不猜译；在提议里说明「未查证」。

## 名单链（不改字幕）

```bash
npm run wiki:roster
npm run wiki:roster -- --work 鸣潮 --work 战双帕弥什
npm run wiki:roster -- --json
npm run wiki:roster -- --apply-tags
```

- 默认读同级原版工程 `../视频工具箱` 的对象库，写 `data/entities/wiki_supplement.json`；`--apply-tags` 另写 `wiki_work_overlay.json`（只收 high/medium 且原本无 category 的补全）。
- 只补「作品归属」，不改条目正文、不改字幕；跨作品同名且双方都是分类来源时判 `ambiguous`，不采用。

## 边界

- 原生实现异常或 0 命中会自动回落 Python 引擎；`VT_WIKI_NATIVE=0` 可整体回退。
- 需要代理时设 `VT_WEB_PROXY`；域名白名单用 `VT_WEB_FETCH_ALLOW`。
- 检索结果是证据，不是字幕文本；最终改动仍须通过校准工作流的行数/英文行/时间轴硬校验。
