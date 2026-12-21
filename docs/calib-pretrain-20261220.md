# 校准库预训练更新与爬取优化报告（2026-12-20）

- 更新日期：`2026-12-20`
- 原则：**零幻觉、零漂移**。所有新登记的官方实体均来自 2026-12-20 联网核实的官方公告、Steam 更新说明、PRTS Wiki 与权威游戏媒体；所有推测的 ASR / 机翻错形均单独存放于 `PRETRAIN_20261220_SPECULATIVE`（及同日补充的 `PRETRAIN_20261220_ALL_WORKS_SPECULATIVE`、`PRETRAIN_20261220_ROUND3_SPECULATIVE`、`PRETRAIN_20261220_SPECULATIVE_EXTRA`、`PRETRAIN_20261220_ROUND4_SPECULATIVE`）并按风险分级，**不写入自动替换 `variants`**，避免误伤正常文本。

## 一、新增预训练官方实体（`entities_pretrain_20261220.py`）

本次共登记 **42 个**已核实的官方实体（不含 `variants` 自动替换键），覆盖 6 个近期活跃作品：

| 作品 | 版本/节点 | 本次补充核心实体（节选） | 核实来源 |
| --- | --- | --- | --- |
| 鸣潮 | 4.0「永明的烬焰」（2026-12-22 上线） | 安娜 (`Anna`)、露希尔 (`Lucielle`)、莫比 (`Glaucoros`)、爱普利 (`April`)、格尔黛 (`Gordia`)、砂 (`Cairn`)、艾娅 (`I.YA`)、塞谬塞 (`Simulsys`)、普罗米厄 (`Promeus`)、隧铠 (`Strider Mechsuit`)、空泡 (`Airsphere`)、艾莉盖特、旧瓶盖 | 触乐试玩、机核GCORES、新浪、17173、TOPUPlive |
| 明日方舟 | 「感谢庆典 2026」/「星星不愿入睡」（2026-11~12） | 莫菲丝 (`Morpheus`, VC30)、罗兰 (`Roland`, VC31)、初旬 (`Renature`, VC32)、行铃 (`Herdbells`, MN10)、镜匠、国度、明晰梦域 | PRTS Wiki 官方活动公告 & 干员一览 |
| 明日方舟：终末地 | 「穿越甚大蘑境与你相逢」（2026-11-25） | 小刻 (`Kay`)、米米诺 (`Mimino`)、提弗洛斯 (`Typhoeus`)、噗切娜 (`Purrchena`)、诀 (`Arcane`)、梨诺 (`Liino`)、弭弗 (`Mi Fu`)、卡缪 (`Camille`)、碾菇虬兽、重建禁区 | Steam 官方更新公告、`endfield.hypergryph.com/operator` |
| 战双帕弥什 | 七周年「愿你生于明日」（2026-12-17） | 卡俄斯 (`Chaos`)、纺时之剑、星间飞驰2.0 | 巴哈姆特 GNN 新闻、巴哈姆特情报帖 |
| 白银之城 | 全球公测（2026-12-14） | 灰姑娘 (`Cinderella` / `Ashley`)、考狄莱·坏学生、边沁、尔阁、法索 | 波波攻略岛角色一览、Steam 创意工坊 |
| 不完全燃烧 | 全球首曝（2026-12-03） | 无名 (`TONN`)、罔理 (`MORI`)、薇薇利亚 (`VIVERIA`)、塔罗斯 (`TALOS`) | 腾讯新闻、渊源友人资料库 |

注：边狱公司 2026-12-10 为 8.5 章复刻「切磋琢春」及第十次「瓦尔普吉斯之夜」（2026-11-12），本次仅作节点记录，未新增未经官方英文/中文逐字确认的实体。

## 二、推测可能出现的 ASR 错误与机翻错误（分级预警）

完整结构化清单见 `engine/src/calib_core/data/entities_pretrain_20261220.py` 的 `PRETRAIN_20261220_SPECULATIVE`（共 39 组），风险分级说明：
- **`safe_bare`**：整串唯一、无正常语义，后续实测出现后可优先晋升为裸键。
- **`context_only`**：易与常见词/他作角色重名，必须由外文参考行或作品语境锚定。
- **`sidecar_only`**：单字/高频普通词，严禁入表自动替换，仅允许逐 cue 侧车处理。

### 高优先级 `safe_bare` 候选（实测出现即可快速收口）
- **鸣潮 4.0**：`塞谬塞` (`Simulsys`) ← `西缪斯 / 西穆尔西斯 / 模拟系统 / Simulsis / Simulcis`
- **明日方舟**：`明晰梦域` ← `明确梦域 / 清晰梦境 / 明西梦域 / 明细梦域`
- **终末地**：`米米诺` (`Mimino`) ← `咪咪诺 / 米诺诺 / 米米娜 / Mimno / Meemino`；`噗切娜` (`Purrchena`) ← `普切娜 / 扑切娜 / 普奇娜 / Puccina / Purchena`；`碾菇虬兽` ← `年菇球兽 / 碾骨球兽 / 碾菇求兽`
- **战双帕弥什**：`纺时之剑` ← `仿时之剑 / 防时之剑 / 纺石之剑`；`星间飞驰2.0` ← `星际飞驰 / 星箭飞驰 / 星间非迟`
- **白银之城**：`蝼蚁的复仇` ← `楼一的复仇 / 漏蚁的复仇 / 蝼蚁的负仇`；`反应釜能量` ← `反应服能量 / 反应符能量 / 反应腐能量`
- **不完全燃烧**：`薇薇利亚` (`VIVERIA`) ← `维维利亚 / 微微利亚 / 薇薇安 / Vivera / Vivaria`

### 高危 `sidecar_only`（严禁裸键，防止漂移）
- **鸣潮 4.0**：`爱普利`（April 直译「四月」）、`艾娅`（「哎呀」）、`旧瓶盖`
- **明日方舟**：`国度`（「过渡/过度/国都」）
- **终末地**：`诀`（Arcane 单字/「奥术/绝/决」）
- **战双帕弥什**：`紊乱`（「混乱/失序」）
- **不完全燃烧**：`无名`（TONN）、`焦壳`

### 跨作品全量推测表（`PRETRAIN_20261220_ALL_WORKS_SPECULATIVE`，2026-12-20 补充）

同日补充的跨作品推测表共 **16 组**，字段为 `canonical` / `work` / `lang` / `tier` / `asr` / `mt`，与上表同级存放在同一模块，**不写入自动替换 `variants`**：

| 作品 | 组数 | 条目（tier） |
| --- | --- | --- |
| 终末地 | 3 | 庄方宜（context_only）、武陵（context_only）、青霆剑（context_only） |
| 影之刃零 | 1 | 影之刃零（safe_bare） |
| 燕云十六声 | 1 | 燕云十六声（safe_bare） |
| 不完全燃烧 | 2 | 不完全燃烧（context_only）、Ignitus（context_only） |
| 边狱巴士 | 4 | PUNCTUM（safe_bare）、李箱（context_only）、良秀（context_only）、山茶花（context_only） |
| 少女前线2 | 2 | OTs-14（context_only）、Capitoline（context_only） |
| 重返未来：1999 | 1 | 重返未来：1999（context_only） |
| 最终幻想14 | 1 | 天际的行路（context_only） |
| 宝可梦 | 1 | 超次元爆涌（context_only） |

分级统计：`safe_bare` 3 组、`context_only` 13 组。

### Round 3 补充推测表（`PRETRAIN_20261220_ROUND3_SPECULATIVE`，2026-12-20）

同日补充的机制/黑话推测表共 **21 组**，字段同全量表（`canonical` / `work` / `lang` / `tier` / `asr` / `mt`；`构造体` 的 `asr` 为空列表，仅登记机翻错形），**不写入自动替换 `variants`**：

| 作品 | 组数 | 条目（tier） |
| --- | --- | --- |
| 明日方舟 | 4 | 巴别塔、萨卡兹、深海猎人、温迪戈（均 context_only） |
| 鸣潮机制 | 5 | 声骸、共鸣者、协奏能量、星声（context_only）、残象（safe_bare） |
| 战双机制 | 3 | 构造体、独域机体、灰鸦小队（均 context_only） |
| 崩坏：星穹铁道 | 5 | 翁法罗斯、遐蝶、白厄、万敌（context_only）、黄金裔（safe_bare） |
| 通用二游 | 4 | 保底、歪了、卡池（context_only）、数值膨胀（safe_bare） |

分级统计：`safe_bare` 3 组、`context_only` 18 组。

### 补充推测表 EXTRA（`PRETRAIN_20261220_SPECULATIVE_EXTRA`，2026-12-20）

共 **17 组**，每条含 `canonical` / `work` / `src`（官方外文名）/ `safe_bare` / `context_only` / `sidecar_only` / `note`（错形计数：safe_bare 54、context_only 100、sidecar_only 48），**不写入自动替换 `variants`**：

| 作品 | 组数 | 条目 |
| --- | --- | --- |
| 鸣潮 | 8 | 清宵、景燃、绯雪、莉莉、西格莉卡、达妮娅、露西、丽贝卡 |
| 明日方舟：终末地 | 3 | 叶明赫、帝江号、大山 |
| 战双帕弥什 | 3 | 露西亚·逆冕、涅缇娅·亡歌、卡列尼娜·烬航 |
| 白银之城 | 3 | 银尼亚、菲莉安娜、索格莉娅 |

### Round 4 补充推测表（`PRETRAIN_20261220_ROUND4_SPECULATIVE`，2026-12-20）

共 **20 组**，字段同 EXTRA 表（错形计数：safe_bare 52、context_only 123、sidecar_only 57；`角`、`扭曲` 的 `safe_bare` 为空列表），**不写入自动替换 `variants`**：

| 作品 | 组数 | 条目 |
| --- | --- | --- |
| 明日方舟 | 6 | 阿米娅、凯尔希、维什戴尔、特蕾西娅、源石、整合运动 |
| 鸣潮 | 5 | 无妄者、角、燎照之骑、漂泊者、岁主 |
| 边狱巴士 | 6 | 但丁、浮士德、希斯克利夫、默尔索、脑叶公司、扭曲 |
| 明日方舟：终末地 | 3 | 佩丽卡、莱瓦汀、洁尔佩塔 |

## 三、本地爬取功能优化（`packages/calib/src/wiki/` & `tools/wiki/`）

1. **HTTP 压缩传输与指数退避重试**（`packages/calib/src/wiki/http/client.ts`）
   - 将 `Accept-Encoding` 从 `'identity'` 改为 `'gzip, deflate, br'`，复用客户端已有的 `decompress()`，显著降低 MediaWiki 大 JSON 响应带宽与耗时。
   - 重试由单次固定退避升级为最多 2 次指数退避，并支持解析服务端 `Retry-After` 响应头（上限 15s）及重新触发域名限速节流。
2. **MediaWiki 批量拉取接口**（`packages/calib/src/wiki/mediawiki.ts`）
   - 新增 `mwWikitextBatch(http, api, titles, { chunkSize: 25 })`，走 `action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1` 一次请求批量拉取最多 50 页，自动解析 `normalized` 与 `redirects` 映射回原始标题，将 N 次串行请求压成约 N/25 次。
3. **Wiki 知识抽取字段增强**（`packages/calib/src/wiki/knowledge/extract.ts`）
   - 放宽 `FIELD_RX` 键长上限（24 → 32），补充 `中文名称`、`官方名称`、`干员代号`、`角色名称`、`外文名称`、`英文名称`、`English name`、`name_en`、`日文名称`、`Japanese name`、`name_ja`、`韩文名称`、`Korean name`、`name_ko` 等多语言字段。
4. **知识爬取脚本批处理与缓存过期控制**（`tools/wiki/knowledge.ts`）
   - 接入 `mwWikitextBatch` 批量预取未命中缓存页面，缺失页自动回落单页 `mwWikitext`。
   - 新增 `--max-age-days <N>`（默认 7 天）与 `--batch-size <N>`（默认 25），避免增量更新时复用过期磁盘缓存。
5. **新作品识别注册**（`packages/calib/src/wiki/sites.ts`、`packages/calib/src/wiki/knowledge/works.ts`）
   - 在 `WORK_ALIASES` 注册 `白银之城`（`Silver Palace`）与 `不完全燃烧`（`Burn Nor Blaze`），并在 `WORK_CATALOG` 登记 `白银之城`（`manual` 状态，标注暂无公开 MediaWiki API）。

## 四、后续接线说明

- 如需让 `engine/src/calib_core/data/entities.py` 自动加载 `ENTITIES_PRETRAIN_20261220`，已遵循与 `ENTITIES_ASR` 相同的 `try/except ImportError` 模式（见 `entities.py`）。
- 因当前工具会话无法在本地 PC 直接执行 PowerShell 命令（`client:run_command` 被策略通道拦截），请在本机运行 `npm run test:unit -- --filter wiki:unit` 与 `npm run typecheck` 验证 TS 侧改动，并用项目 Python 运行一次 `python -c "import sys; sys.path.insert(0,'engine/src'); from calib_core.data import entities; print(len(entities.ENTITIES))"` 校验无语法/导入问题。
