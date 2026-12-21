
/**
 * 站点表与常量（逐项对齐原版 `calib_web_agent.py` 与 `calib_entity/wiki/sources.py`）。
 *
 * 铁律：这里的域名、API、分类、过滤 id 都是实测出来的；改动前先跑活网冒烟。
 */
import type { SiteSpec, TierCn, TierKey } from './types.js'

/** 作品 -> 该作品的权威站点（站内优先检索；顺序即优先级）。 */
export const WORK_SITES: Record<string, SiteSpec[]> = {
  鸣潮: [
    // 官方站优先：同名条目在 dedupe 里先到先得，官方名优先于社区 wiki
    {
      kind: 'kuro',
      name: '库街区WIKI',
      page: 'https://wiki.kurobbs.com/',
      host: 'wiki.kurobbs.com',
      wikiType: 9,
      game: 'mc'
    },
    {
      kind: 'mediawiki',
      name: 'BWIKI·鸣潮',
      api: 'https://wiki.biligame.com/wutheringwaves/api.php',
      page: 'https://wiki.biligame.com/wutheringwaves/{title}',
      referer: 'https://wiki.biligame.com/wutheringwaves/'
    }
  ],
  明日方舟: [
    {
      kind: 'mediawiki',
      name: 'PRTS',
      api: 'https://prts.wiki/api.php',
      page: 'https://prts.wiki/w/{title}',
      referer: 'https://prts.wiki/'
    },
    {
      kind: 'mediawiki',
      name: 'BWIKI·明日方舟',
      api: 'https://wiki.biligame.com/arknights/api.php',
      page: 'https://wiki.biligame.com/arknights/{title}',
      referer: 'https://wiki.biligame.com/arknights/'
    }
  ],
  终末地: [
    // 官方站优先：森空岛条目名即官方名；BWIKI zmd 提供可深抓的 wikitext 正文
    {
      kind: 'skland',
      name: '森空岛WIKI',
      page: 'https://wiki.skland.com/',
      host: 'wiki.skland.com',
      game: 'endfield'
    },
    {
      kind: 'mediawiki',
      name: 'BWIKI·终末地',
      api: 'https://wiki.biligame.com/zmd/api.php',
      page: 'https://wiki.biligame.com/zmd/{title}',
      referer: 'https://wiki.biligame.com/zmd/'
    },
    {
      kind: 'fz',
      name: '终末地Wiki',
      sitemap: 'https://www.fz.wiki/sitemap.xml',
      page: 'https://www.fz.wiki/wiki/{title}'
    },
    {
      kind: 'mediawiki',
      name: 'wiki.gg·终末地',
      api: 'https://endfield.wiki.gg/api.php',
      page: 'https://endfield.wiki.gg/wiki/{title}',
      referer: 'https://endfield.wiki.gg/'
    }
  ],
  战双: [
    {
      kind: 'kuro',
      name: '库街区WIKI·战双',
      page: 'https://wiki.kurobbs.com/',
      host: 'wiki.kurobbs.com',
      wikiType: 2,
      game: 'pns'
    },
    {
      kind: 'mediawiki',
      name: 'BWIKI·战双',
      api: 'https://wiki.biligame.com/zspms/api.php',
      page: 'https://wiki.biligame.com/zspms/{title}',
      referer: 'https://wiki.biligame.com/zspms/'
    }
  ],
  边狱巴士: [
    {
      kind: 'mediawiki',
      name: 'wiki.gg·边狱',
      api: 'https://limbuscompany.wiki.gg/api.php',
      page: 'https://limbuscompany.wiki.gg/wiki/{title}',
      referer: 'https://limbuscompany.wiki.gg/'
    }
  ]
}

/** 作品别名（用于从 query 识别作品；不区分大小写）。 */
export const WORK_ALIASES: Record<string, string[]> = {
  鸣潮: ['鸣潮', 'wuthering waves', 'wuwa'],
  明日方舟: ['明日方舟', 'arknights', '方舟'],
  终末地: ['终末地', 'endfield', '明日方舟终末地'],
  战双: ['战双', '战双帕弥什', 'punishing gray raven', 'pgr'],
  边狱巴士: ['边狱巴士', '边狱公司', 'limbus'],
  白银之城: ['白银之城', 'silver palace'],
  不完全燃烧: ['不完全燃烧', 'burn nor blaze']
}

/** 来源分级（域名后缀 -> 级别）；用于排序与标注。 */
export const TIER_RULES: ReadonlyArray<readonly [TierCn, readonly string[]]> = [
  ['官网', ['kurogames.com', 'hypergryph.com', 'gryphline.com', 'skland.com', 'mihoyo.com', 'hoyoverse.com', 'wiki.kurobbs.com']],
  ['维基', ['biligame.com', 'prts.wiki', 'fz.wiki', 'huijiwiki.com', 'fandom.com', 'moegirl', 'wiki.gg', 'wikipedia.org']],
  ['百科', ['baike.baidu.com', 'baike.sogou.com']],
  ['社区', ['taptap', 'zhihu', 'bilibili', 'tieba', 'weibo', 'xiaohongshu', 'nga', 'reddit', 'youtube', 'douyin', 'kurobbs.com']]
]

export const TIER_ORDER: Record<TierCn, number> = { 官网: 0, 维基: 1, 百科: 2, 社区: 3, 其他: 4 }

/** 中文级别 -> 英文键（结构化检索 / A 级证据判定用；单一分级源的两种视图）。 */
export const TIER_KEYS: Record<TierCn, TierKey> = {
  官网: 'official',
  维基: 'wiki',
  百科: 'encyclopedia',
  社区: 'community',
  其他: 'other'
}

/** query 里的噪声词（检索前剥掉，否则 Bing/站内搜索会被稀释成单字）。 */
export const NOISE_RE = new RegExp(
  '(官方名称|官方中文|官方译名|官方名|官方|名称|译名|中文名|叫什么|是什么|' +
    '怎么读|怎么翻|资料|介绍|百科|词条|角色|技能|设定)',
  'g'
)

/** 可直接从 URL 推导的 MediaWiki 站点（host -> [api, page 模板]）。 */
export const MW_HOSTS: Record<string, readonly [string, string]> = {
  'prts.wiki': ['https://prts.wiki/api.php', 'https://prts.wiki/w/{title}'],
  'endfield.wiki.gg': ['https://endfield.wiki.gg/api.php', 'https://endfield.wiki.gg/wiki/{title}'],
  'limbuscompany.wiki.gg': ['https://limbuscompany.wiki.gg/api.php', 'https://limbuscompany.wiki.gg/wiki/{title}']
}

/** 库街区公开检索（免密）：表单体 POST，wiki_type 区分游戏（9=鸣潮 / 2=战双）。 */
export const KURO_SEARCH_API = 'https://api.kurobbs.com/wiki/core/catalogue/item/search'
export const KURO_WIKI_TYPE: Record<string, number> = { mc: 9, pns: 2 }
/** 库街区卡片类型白名单：角色/机体/词条卡；horizontal-figure 多为影像/同人/攻略。 */
export const KURO_CARD_TYPES = ['vertical-figure', 'square-figure', 'multiple-figure', 'text-list-small'] as const
/** 首页「快捷导航」十类图鉴对应的一级分类 id。 */
export const KURO_HOME_FIDS = new Set([1099, 1328, 1314, 1322, 1334, 1249])
/** 一级分类下要剔除的二级分类（头像/称号/装饰等非图鉴词条）。 */
export const KURO_EXCLUDE_SIDS = new Set([1363, 1613, 1614, 1518, 1523, 1634, 1637])

/** 森空岛公开签名接口（免密）。 */
export const SKLAND_HOST = 'https://zonai.skland.com'
/** 设备标识：只参与签名串拼接；实测服务端不校验设备真实性，固定值即可。 */
export const SKLAND_DID =
  'BJTZZ4OX8A5l0iuZBCMStZ0XY5YrfC5CR+bt+bBkFWZNuUxx5nYdezX' +
  '/42ULqzakrGcfDEcER8bJtVp+0w2ZSqA=='
export const SKLAND_TOKEN_TTL_SEC = 3600
/** 森空岛噪声子类（影像/攻略/装扮不是「官方词条名」证据）。 */
export const SKLAND_NOISE_SUBTYPES = new Set([
  '装扮',
  '游戏视频',
  '同人绘画',
  '任务',
  '活动',
  '情报档案库',
  '游戏壁纸'
])

/** 名单链：四站配置（对齐 `calib_entity/wiki/sources.py`）。 */
export interface RosterSiteConfig {
  api: string
  categories?: string[]
  category?: string
  prefixes?: string[]
  lang: 'zh' | 'en'
}

export const ROSTER_SITES: Record<string, RosterSiteConfig> = {
  明日方舟: {
    api: 'https://wiki.biligame.com/arknights/api.php',
    categories: ['Category:干员'],
    lang: 'zh'
  },
  战双帕弥什: {
    api: 'https://wiki.biligame.com/zspms/api.php',
    categories: ['Category:构造体', 'Category:人物', 'Category:世界观人物'],
    // `世界观/` 616 条：地名、势力、设定词条的集中地
    prefixes: ['世界观/', '人物档案/'],
    lang: 'zh'
  },
  鸣潮: {
    api: 'https://wiki.biligame.com/wutheringwaves/api.php',
    // 共鸣者=可玩角色；声骸/敌人/武器 是专名密度最高的三块
    categories: ['Category:共鸣者', 'Category:声骸', 'Category:敌人', 'Category:武器'],
    // `名词注释/` 409 条：鸣潮地名/术语的官方解释
    prefixes: ['名词注释/', '设定拾遗/'],
    lang: 'zh'
  },
  终末地: {
    api: 'https://endfield.wiki.gg/api.php',
    categories: ['Category:Operators', 'Category:Characters'],
    lang: 'en'
  }
}

/** 需要剔除的页面（分类里混入的列表页/说明页）。 */
export const SKIP_TITLE_RE =
  /^(?:分类|Category|模板|Template|文件|File|沙盒|Sandbox|首页|Main Page)[:：/]|(?:一览|列表|图鉴|导航|说明)$/
