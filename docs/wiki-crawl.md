
# 字幕校准 · Wiki 查证链（原生 TS）

`@vt/calib/wiki`（`packages/calib/src/wiki/`）把原版 Python `calib_web_agent.py`（查证链）与 `calib_entity/wiki/*`（名单链）复刻进 TypeScript，供「字幕校准」的 AI 子代理直接调用，不再依赖 Python 引擎在场。

## 1. 能力与落点

| 能力 | 入口 | 说明 |
|---|---|---|
| 联网检索 | `web_search` 工具（AgentProposer） | 先站内 wiki，再 Bing 两域名，最后 DuckDuckGo；0 命中回落 Python MCP |
| 打开页面 | `web_fetch` 工具（AgentProposer） | MediaWiki 取 wikitext、森空岛条目走公开签名接口、其余抓 HTML 正文；异常回落 Python |
| 名单链 | `node --import tsx tools/wiki/roster.ts` | 抓四站分类/前缀名单，匹配对象库，产出 `wiki_supplement.json` 与运行时覆盖层 |

工具名保持 `CALIB_MCP_TOOLS` 的 22 项 parity，不新增模型可见工具；`web_fetch` 此前只在 presets 白名单与提示词里出现，现已补上 `EVIDENCE_TOOLS` 的真实定义。

## 2. 站点覆盖

| 作品 | 站点（按优先级） | 适配方式 |
|---|---|---|
| 鸣潮 | 库街区 WIKI、BWIKI·鸣潮 | 公开表单检索 / MediaWiki API |
| 明日方舟 | PRTS、BWIKI·明日方舟 | MediaWiki API |
| 终末地 | 森空岛 WIKI、BWIKI·终末地、fz.wiki、wiki.gg | 公开签名检索 + 条目正文 / MediaWiki / sitemap 标题索引 |
| 战双帕弥什 | 库街区 WIKI·战双、BWIKI·战双 | 公开表单检索 / MediaWiki API |
| 边狱巴士 | wiki.gg·边狱 | MediaWiki API |

来源分级（`tier`）：`官网`（kurogames.com / wiki.kurobbs.com）> `维基`（biligame / prts / fz / wiki.gg）> `百科`（萌娘/百度）> `社区`（bilibili 等）> `其他`。结构化结果用英文键 `official/wiki/encyclopedia/community/other`。

## 3. 原生优先、Python 兜底

```text
AgentProposer
  └─ WikiToolPort            # 只拦 web_search / web_fetch
       ├─ 原生 createWikiTools ── 成功且非空 → 返回 source: native-wiki
       └─ 失败 / 0 命中 ────────→ StdioCalibToolPort（python/calib_mcp_server.py）
```

- 开关：`VT_WIKI_NATIVE=0` 整体回退 Python；默认开启。
- 两处接入：`apps/agent-host/src/calib/service.ts`（生产 Host 链路）与 `apps/desktop/src/main/services/calib-job.ts`（本地兜底链路）。
- 原生结果缓存 10 分钟（检索按作品+核心词、抓取按 URL）；检索的 0 命中同样缓存，避免模型反复打空；抓取失败不缓存，留给下一次重试。

返回载荷与 MCP 契约同形：

```json
{ "query": "明日方舟 阿米娅 官方名称", "results": [{ "title": "阿米娅", "url": "https://prts.wiki/w/…", "tier": "wiki", "snippet": "…", "exact": true }], "configured": true, "source": "native-wiki" }
```

```json
{ "url": "https://prts.wiki/w/阿米娅", "status": 200, "bytes": 12345, "text": "【PRTS｜页面「阿米娅」wikitext 摘录】\n…" }
```

## 4. 名单链

```bash
node --import tsx tools/wiki/roster.ts                                   # 抓全部四站，写回原版工程 data/entities/
node --import tsx tools/wiki/roster.ts --work 鸣潮 --work 战双帕弥什    # 只抓指定作品
node --import tsx tools/wiki/roster.ts --json                         # 机器可读
node --import tsx tools/wiki/roster.ts --apply-tags                   # 写运行时覆盖层
node --import tsx tools/wiki/roster.ts --registry out/entities.json    # 不调 Python，直接读对象库导出
```

- 默认原版工程根：`../视频工具箱`（可用 `--engine` 或 `VT_PYTHON_ROOT` 覆盖）。
- 产物：
  - `data/entities/wiki_supplement.json`，schema `calib-entity-wiki/1`：`report / conflicts / patches / sources`；
  - `data/entities/wiki_work_overlay.json`，schema `calib-entity-work-overlay/1`：只收 `high/medium` 且原本无 `category` 的真补全。
- 匹配口径：中文名精确匹配；分类来源=`high`，前缀来源=`low`；跨作品双 `high` 判 `ambiguous` 不采用；终末地英文名走对象库 `en` 字段（`/` 分隔）→ `medium`。
- `before` 统计只读源库 `category`（Python 侧 `build_registry(..., use_overlay=False)`），避免上次覆盖层把基线抬高。

## 5. 环境变量

| 变量 | 作用 |
|---|---|
| `VT_WIKI_NATIVE=0` | 关闭原生 wiki，整体走 Python |
| `VT_WEB_PROXY` | 显式代理（`system`/`none` 或 `http://host:port`）；缺省读环境变量与 Windows IE 设置 |
| `VT_WEB_FETCH_ALLOW` | 域名白名单（逗号分隔，后缀匹配），同时约束原生抓取与 Python `check_url` |
| `VT_PYTHON_EXE` / `VT_PYTHON_ROOT` | 名单链选 Python / 原版工程根 |

SSRF 守卫：仅 `http/https`，拒绝空主机/本机/私网/回环/链路本地/保留地址；DNS 解析后再校验并 pin 地址，防 DNS rebinding。

## 6. 测试

```bash
npm run test:unit -- --filter wiki:unit       # 纯函数 + 站点适配 + port 回退 + 名单匹配
npm run test:unit -- --filter wiki:security   # SSRF / 代理 / bypass
npm run test:unit -- --filter wiki:parity     # 与 Python 纯函数逐项对拍
npm run test:unit -- --filter wiki:live       # 活网冒烟（需 VT_WIKI_LIVE=1）
```

三套离线测试已加入 `tools/gates/p0-gate.mjs`；活网测试不进默认门禁。

## 7. 已知边界

- fz.wiki / 库街区 / 森空岛是客户端渲染站：静态抓取只保证标题/描述与森空岛条目正文；壳页会显式标注「客户端渲染站」，不冒充条目正文。
- Bing 会忽略 `site:` 限定，站内兜底结果必须再按域名过滤（已实现）。
- 名单链只覆盖分类与前缀名单，不抓正文；正文查证由 `web_fetch` 按需完成。
- 原生检索没有命中时回落 Python，是刻意的正确率优先策略；不要在原生侧伪造「未查证」结论。
