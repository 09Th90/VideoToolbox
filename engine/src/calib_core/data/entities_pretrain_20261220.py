# -*- coding: utf-8 -*-
"""2026-12-20 联网核实预训练实体与候选 ASR/机翻错形表。

设计铁律（防漂移 / 防幻觉）：
1. `ENTITIES_PRETRAIN_20261220` **只登记**经 2026-12-20 联网核实的官方中文名、
   外文名、分类与来源链接，**不填 `variants`**——避免未经实测的推测错形直接污染自动替换链。
2. `PRETRAIN_20261220_SPECULATIVE` 单独存放基于语音/字形/机翻规律推测的
   ASR 错形与机翻错形，每条显式标注 `risk`（`safe_bare` / `context_only` / `sidecar_only`）
   与 `basis`（依据类型），仅作预训练参考、人工审阅与后续实测命中时升级晋升。
3. `PRETRAIN_20261220_ALL_WORKS_SPECULATIVE`（2026-12-20 补充）为跨作品全量推测表，
   字段为 `canonical` / `work` / `lang` / `tier`（`safe_bare` / `context_only`）/
   `asr`（ASR 错形）/ `mt`（机翻错形）；同样只作预训练参考，不写入自动替换 `variants`。
4. `PRETRAIN_20261220_ROUND3_SPECULATIVE`（2026-12-20 Round 3）为机制/黑话补充推测表，
   字段同第 3 节（`asr` 可为空列表，表示仅登记到机翻错形）；同样不写入自动替换 `variants`。
5. `PRETRAIN_20261220_SPECULATIVE_EXTRA` 与 `PRETRAIN_20261220_ROUND4_SPECULATIVE`
   （2026-12-20 补充 / Round 4）为分级更细的推测表：每条含 `canonical` / `work` /
   `src`（官方外文名）/ `safe_bare` / `context_only` / `sidecar_only` / `note`；
   同样只作预训练参考，不写入自动替换 `variants`。
"""
from __future__ import annotations

from .entities_base import Entity

PRETRAIN_DATE = "2026-12-20"

# =============================================================================
# 1. 官方实体预训练登记（无 variants，零自动替换风险）
# =============================================================================
ENTITIES_PRETRAIN_20261220 = [
    # --- 鸣潮 4.0「永明的烬焰」（2026-12-22 上线；前瞻与媒体试玩 2026-12-10~18 核实） ---
    Entity(
        "安娜",
        modes=("bi", "wuwa-ja", "wuwa-ko", "react"),
        en="Anna",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 5★热熔·音感仪，旧伊甸女主人，专武「魇欲」，震谐/恒谐模态。"
             "来源：chuapp.com/article/291834.html, gcores.com/articles/223476, topuplive.com。",
    ),
    Entity(
        "露希尔",
        modes=("bi", "wuwa-ja", "wuwa-ko", "react"),
        en="Lucielle",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 5★衍射·佩枪，水牛岩猫耳淘金客，专武「喵呜」，异能力「黑石塑形」。"
             "来源：gcores.com/articles/223476, news.17173.com, sportskeeda.com。",
    ),
    Entity(
        "莫比",
        modes=("bi", "wuwa-ja", "wuwa-ko", "react"),
        en="Glaucoros",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 露希尔的搭档小沧龙。"
             "来源：gcores.com/articles/223476, topuplive.com。",
    ),
    Entity(
        "爱普利",
        modes=("bi", "react"),
        en="April",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 新联邦 4.x 新共鸣者（Truth & Illusion）。"
             "来源：3g.sina.com.cn/news/detail/5366627780529294.html, gamsgo.com。",
    ),
    Entity(
        "格尔黛",
        modes=("bi", "react"),
        en="Gordia",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 新联邦 4.x 新共鸣者（Silent & Honed）。"
             "来源：3g.sina.com.cn/news/detail/5366627780529294.html, gamsgo.com。",
    ),
    Entity(
        "砂",
        modes=("bi", "react"),
        en="Cairn",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 新联邦 4.x 男性新共鸣者（Blood Debts & Purifying Rain）。"
             "来源：3g.sina.com.cn/news/detail/5366627780529294.html, gamsgo.com。",
    ),
    Entity(
        "艾娅",
        modes=("bi", "react"),
        en="I.YA",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 新联邦 4.x 新共鸣者（UFOs & Sparkles）。"
             "来源：3g.sina.com.cn/news/detail/5366627780529294.html, gamsgo.com。",
    ),
    Entity(
        "塞谬塞",
        modes=("bi", "react"),
        en="Simulsys",
        category="角色/鸣潮4.0",
        note="[预训练 2026-12-20] 新联邦 4.x 新共鸣者（Bones & Bygones）。"
             "来源：3g.sina.com.cn/news/detail/5366627780529294.html, gamsgo.com。",
    ),
    Entity(
        "普罗米厄",
        modes=("bi", "wuwa-ja", "wuwa-ko", "react"),
        en="Promeus",
        category="角色/岁主·鸣潮4.0",
        note="[预训练 2026-12-20] 新联邦区域岁主，短片《在普罗米厄的怀抱下》（Beneath Promeus's Embrace）。"
             "来源：gamsgo.com, kuku.baidu.com。",
    ),
    Entity(
        "隧铠",
        modes=("bi", "react"),
        en="Strider Mechsuit",
        category="术语/鸣潮4.0",
        note="[预训练 2026-12-20] 4.0 新载具（穿戴式机甲），支持深海模式与空泡。"
             "来源：chuapp.com/article/291834.html, topuplive.com。",
    ),
    Entity(
        "空泡",
        modes=("bi", "react"),
        en="Airsphere",
        category="术语/鸣潮4.0",
        note="[预训练 2026-12-20] 水下开辟空气空间的探索/战斗机制（旧伊甸）。"
             "来源：chuapp.com/article/291834.html, topuplive.com。",
    ),
    Entity(
        "艾莉盖特",
        modes=("bi", "react"),
        en="",
        category="NPC/鸣潮4.0",
        note="[预训练 2026-12-20] 水牛岩「极饿餐厅」侍应生 NPC（鳄鱼娘）。"
             "来源：chuapp.com/article/291834.html。",
    ),
    Entity(
        "旧瓶盖",
        modes=("bi", "react"),
        en="",
        category="术语/鸣潮4.0",
        note="[预训练 2026-12-20] 布法罗山脉宝箱探索代币。"
             "来源：chuapp.com/article/291834.html。",
    ),
    # --- 明日方舟（2026-11~12 PRTS 官方公告核实） ---
    Entity(
        "莫菲丝",
        modes=("ak", "bi", "react"),
        en="Morpheus",
        category="角色/明日方舟",
        note="[预训练 2026-12-20] 6★术师（VC30），「惊奇幻想夜」限时寻访（2026-12-02）。"
             "来源：prts.wiki/w/星星不愿入睡/活动公告, prts.wiki/w/干员一览。",
    ),
    Entity(
        "罗兰",
        modes=("ak", "bi", "react"),
        en="Roland",
        category="角色/明日方舟",
        note="[预训练 2026-12-20] 5★狙击（VC31），「惊奇幻想夜」限时寻访（2026-12-02）。"
             "来源：prts.wiki/w/星星不愿入睡/活动公告, prts.wiki/w/干员一览。",
    ),
    Entity(
        "初旬",
        modes=("ak", "bi", "react"),
        en="Renature",
        category="角色/明日方舟",
        note="[预训练 2026-12-20] 5★医疗（VC32），SideStory「星星不愿入睡」活动赠送干员。"
             "来源：prts.wiki/w/星星不愿入睡/活动公告, prts.wiki/w/干员一览。",
    ),
    Entity(
        "行铃",
        modes=("ak", "bi", "react"),
        en="Herdbells",
        category="角色/明日方舟",
        note="[预训练 2026-12-20] 4★特种（MN10），2026「感谢庆典」采购凭证商店兑换。"
             "来源：prts.wiki/w/感谢庆典2026/活动公告, wiki.arkrec.com/operator-info。",
    ),
    Entity(
        "镜匠",
        modes=("ak", "bi", "react"),
        en="",
        category="角色/明日方舟",
        note="[预训练 2026-12-20] 5★干员，2026「感谢庆典」采购凭证商店兑换。"
             "来源：prts.wiki/w/感谢庆典2026/活动公告。",
    ),
    Entity(
        "国度",
        modes=("ak", "bi", "react"),
        en="",
        category="角色/明日方舟",
        note="[预训练 2026-12-20] 6★活动干员，SideStory「时间啊，向前！」获取。"
             "来源：prts.wiki/w/感谢庆典2026/活动公告。",
    ),
    Entity(
        "明晰梦域",
        modes=("ak", "bi", "react"),
        en="",
        category="术语/明日方舟",
        note="[预训练 2026-12-20] 「星星不愿入睡」活动机制区域，配合「觉醒道标」恢复技力。"
             "来源：prts.wiki/w/星星不愿入睡。",
    ),
    # --- 明日方舟：终末地「穿越甚大蘑境与你相逢」（2026-11-25 Steam 官方公告核实） ---
    Entity(
        "小刻",
        modes=("endo", "endo-bi", "react"),
        en="Kay",
        category="角色/终末地",
        note="[预训练 2026-12-20] 6★自然属性先锋干员，专武「甜美交易」（长柄武器），终结技「超甜蜜复合重锤！」。"
             "来源：store.steampowered.com/news/app/4732690/view/717922167860233621, endfield.hypergryph.com/operator。",
    ),
    Entity(
        "米米诺",
        modes=("endo", "endo-bi", "react"),
        en="Mimino",
        category="角色/终末地",
        note="[预训练 2026-12-20] 5★物理属性辅助干员，「行军者的报到」免费满潜，武器「明日之星」（手铳）。"
             "来源：store.steampowered.com/news/app/4732690/view/717922167860233621, endfield.hypergryph.com/operator。",
    ),
    Entity(
        "提弗洛斯",
        modes=("endo", "endo-bi", "react"),
        en="Typhoeus",
        category="角色/终末地",
        note="[预训练 2026-12-20] 6★干员（官网干员列表 09/37）。"
             "来源：endfield.hypergryph.com/operator。",
    ),
    Entity(
        "噗切娜",
        modes=("endo", "endo-bi", "react"),
        en="Purrchena",
        category="角色/终末地",
        note="[预训练 2026-12-20] 干员（官网干员列表 10/37）。"
             "来源：endfield.hypergryph.com/operator。",
    ),
    Entity(
        "诀",
        modes=("endo", "endo-bi", "react"),
        en="Arcane",
        category="角色/终末地",
        note="[预训练 2026-12-20] 6★干员（官网干员列表 11/37），形态「阵诀·智」。"
             "来源：endfield.hypergryph.com/operator, Steam 更新公告。",
    ),
    Entity(
        "梨诺",
        modes=("endo", "endo-bi", "react"),
        en="Liino",
        category="角色/终末地",
        note="[预训练 2026-12-20] 干员（官网干员列表 12/37）。"
             "来源：endfield.hypergryph.com/operator。",
    ),
    Entity(
        "弭弗",
        modes=("endo", "endo-bi", "react"),
        en="Mi Fu",
        category="角色/终末地",
        note="[预训练 2026-12-20] 干员（官网干员列表 13/37）。"
             "来源：endfield.hypergryph.com/operator。",
    ),
    Entity(
        "卡缪",
        modes=("endo", "endo-bi", "react"),
        en="Camille",
        category="角色/终末地",
        note="[预训练 2026-12-20] 干员（官网干员列表 14/37）。"
             "来源：endfield.hypergryph.com/operator。",
    ),
    Entity(
        "碾菇虬兽",
        modes=("endo", "endo-bi", "react"),
        en="",
        category="敌人/终末地",
        note="[预训练 2026-12-20] 「穿越甚大蘑境与你相逢」新增敌人（同批：储菌、碾菇破城者、碾菇先锋）。"
             "来源：store.steampowered.com/news/app/4732690/view/717922167860233621。",
    ),
    Entity(
        "重建禁区",
        modes=("endo", "endo-bi", "react"),
        en="",
        category="玩法/终末地",
        note="[预训练 2026-12-20] 集成工业新玩法（武陵-旧水坝 / 北部禁区，活动「阵列建设：旧伤弥合」）。"
             "来源：store.steampowered.com/news/app/4732690/view/717922167860233621。",
    ),
    # --- 战双帕弥什 七周年「愿你生于明日」（2026-12-17 上线，巴哈姆特 GNN 核实） ---
    Entity(
        "卡俄斯",
        modes=("bi", "react"),
        en="Chaos",
        category="角色/战双帕弥什",
        note="[预训练 2026-12-20] 七周年新 S 级空属性·湮灭型·源质角色，武器「纺时之剑」，效应「紊乱」，涂装「众生巡礼」。"
             "来源：gnn.gamer.com.tw/detail.php?sn=316295。",
    ),
    Entity(
        "纺时之剑",
        modes=("bi", "react"),
        en="",
        category="武器/战双帕弥什",
        note="[预训练 2026-12-20] 卡俄斯适用 6 星武器。"
             "来源：forum.gamer.com.tw/C.php?bsn=37463&snA=3202。",
    ),
    Entity(
        "星间飞驰2.0",
        modes=("bi", "react"),
        en="",
        category="玩法/战双帕弥什",
        note="[预训练 2026-12-20] 七周年回归竞猜玩法（同期：超链协阵2.0、绯夜铸色时）。"
             "来源：gnn.gamer.com.tw/detail.php?sn=316295。",
    ),
    # --- 白银之城 Silver Palace（2026-12-14 全球公测） ---
    Entity(
        "灰姑娘",
        modes=("silver-palace-ko", "bi", "react"),
        en="Cinderella",
        aliases=("厄什莉", "Ashley"),
        category="角色/白银之城",
        note="[预训练 2026-12-20] 全球公测首发限定五星角色，卡池「蝼蚁的复仇」。"
             "来源：bobogameguides.com/silver-palace/characters.html, steamcommunity.com。",
    ),
    Entity(
        "考狄莱·坏学生",
        modes=("silver-palace-ko", "bi", "react"),
        en="",
        category="角色/白银之城",
        note="[预训练 2026-12-20] 四星角色，全球预约里程碑奖励。"
             "来源：bobogameguides.com/silver-palace/characters.html。",
    ),
    Entity(
        "边沁",
        modes=("silver-palace-ko", "bi", "react"),
        en="",
        category="角色/白银之城",
        note="[预训练 2026-12-20] 四星角色，「蝼蚁的复仇」UP。"
             "来源：bobogameguides.com/silver-palace/characters.html。",
    ),
    Entity(
        "尔阁",
        modes=("silver-palace-ko", "bi", "react"),
        en="",
        category="角色/白银之城",
        note="[预训练 2026-12-20] 四星角色，「蝼蚁的复仇」UP。"
             "来源：bobogameguides.com/silver-palace/characters.html。",
    ),
    Entity(
        "法索",
        modes=("silver-palace-ko", "bi", "react"),
        en="",
        category="角色/白银之城",
        note="[预训练 2026-12-20] 四星角色，「蝼蚁的复仇」UP。"
             "来源：bobogameguides.com/silver-palace/characters.html。",
    ),
    # --- 不完全燃烧 Burn Nor Blaze（库洛游戏，2026-12-03 首曝） ---
    Entity(
        "无名",
        modes=("bi", "react"),
        en="TONN",
        category="角色/不完全燃烧",
        note="[预训练 2026-12-20] 定位「歼灭」，概念CG《焦壳》首发四角色之一。"
             "来源：news.qq.com/rain/a/20261203A0A6PF00, eryou-wiki.com/bnb/。",
    ),
    Entity(
        "罔理",
        modes=("bi", "react"),
        en="MORI",
        category="角色/不完全燃烧",
        note="[预训练 2026-12-20] 定位「歼灭」。"
             "来源：news.qq.com/rain/a/20261203A0A6PF00, eryou-wiki.com/bnb/。",
    ),
    Entity(
        "薇薇利亚",
        modes=("bi", "react"),
        en="VIVERIA",
        category="角色/不完全燃烧",
        note="[预训练 2026-12-20] 定位「协力」。"
             "来源：news.qq.com/rain/a/20261203A0A6PF00, eryou-wiki.com/bnb/。",
    ),
    Entity(
        "塔罗斯",
        modes=("bi", "react"),
        en="TALOS",
        category="角色/不完全燃烧",
        note="[预训练 2026-12-20] 定位「压制」。"
             "来源：news.qq.com/rain/a/20261203A0A6PF00, eryou-wiki.com/bnb/。",
    ),
]


# =============================================================================
# 2. 推测可能出现的 ASR 错误与机翻错误（仅供预训练审阅 / 审计预警，严禁自动裸替换）
# =============================================================================
# risk:
#   - "safe_bare":    整串唯一、无正常语义，实测命中后可考虑晋升裸键
#   - "context_only": 易与普通词/他作重名，必须由外文参考行或作品语境锚定
#   - "sidecar_only": 高歧义通用词/短词，严禁入表，仅逐 cue 侧车人工处理
PRETRAIN_20261220_SPECULATIVE = [
    # --- 鸣潮 4.0 ---
    {"work": "鸣潮4.0", "official": "露希尔", "en": "Lucielle", "kind": "asr", "wrong_candidates": ["路西尔", "鲁希尔", "露西娅", "Lucille", "Luciella"], "risk": "context_only", "note": "注意与联动角色露西(Lucy)区分"},
    {"work": "鸣潮4.0", "official": "爱普利", "en": "April", "kind": "mt", "wrong_candidates": ["四月", "艾普丽", "艾普莉尔"], "risk": "sidecar_only", "note": "April 直译「四月」属常见词，禁裸键"},
    {"work": "鸣潮4.0", "official": "砂", "en": "Cairn", "kind": "asr+mt", "wrong_candidates": ["凯恩", "凯尔恩", "石冢", "Karen", "Kern"], "risk": "context_only", "note": "Cairn 易误听为 Karen/Kern 或直译「石堆/石冢」"},
    {"work": "鸣潮4.0", "official": "艾娅", "en": "I.YA", "kind": "asr", "wrong_candidates": ["哎呀", "艾亚", "IYA", "Eya", "Aya"], "risk": "sidecar_only", "note": "「哎呀」为高频感叹词，禁裸键"},
    {"work": "鸣潮4.0", "official": "塞谬塞", "en": "Simulsys", "kind": "asr+mt", "wrong_candidates": ["西缪斯", "西穆尔西斯", "模拟系统", "Simulsis", "Simulcis"], "risk": "safe_bare", "note": "英文构词唯一，ASR 易切分成 Simul + sys"},
    {"work": "鸣潮4.0", "official": "隧铠", "en": "Strider Mechsuit", "kind": "mt", "wrong_candidates": ["漫游者机甲", "步履者机甲", "跨行者机甲", "水凯", "岁凯"], "risk": "context_only", "note": "中文 ASR 同音「水凯/碎凯」，英文直译「漫游者机甲」"},
    {"work": "鸣潮4.0", "official": "空泡", "en": "Airsphere", "kind": "mt", "wrong_candidates": ["空气球", "气球空间", "大气层球", "空炮"], "risk": "context_only", "note": "中文 ASR 易混「空炮」"},
    {"work": "鸣潮4.0", "official": "莫比", "en": "Glaucoros", "kind": "asr", "wrong_candidates": ["格劳科罗斯", "格洛科罗斯", "Glaucos", "Moby"], "risk": "context_only", "note": "英服名 Glaucoros 易音译偏离官中「莫比」"},
    {"work": "鸣潮4.0", "official": "艾莉盖特", "en": "Alligator", "kind": "mt", "wrong_candidates": ["鳄鱼小姐", "短吻鳄", "艾丽盖特"], "risk": "context_only", "note": "极饿餐厅鳄鱼娘 NPC 音译名"},
    {"work": "鸣潮4.0", "official": "旧瓶盖", "en": "Old Bottle Caps", "kind": "mt", "wrong_candidates": ["老瓶盖", "废弃瓶盖", "旧盖子"], "risk": "sidecar_only", "note": "与《辐射》梗重叠，语境锚定"},
    # --- 明日方舟 ---
    {"work": "明日方舟", "official": "莫菲丝", "en": "Morpheus", "kind": "asr+mt", "wrong_candidates": ["墨菲斯", "摩尔菲斯", "莫非丝", "Morfis", "Morepheus"], "risk": "context_only", "note": "《黑客帝国》Morpheus 常译「墨菲斯」，PRTS 官译「莫菲丝」"},
    {"work": "明日方舟", "official": "罗兰", "en": "Roland", "kind": "asr", "wrong_candidates": ["劳伦", "洛兰", "Rolan"], "risk": "context_only", "note": "注意与《边狱公司》/《废墟图书馆》罗兰重名"},
    {"work": "明日方舟", "official": "初旬", "en": "Renature", "kind": "mt", "wrong_candidates": ["重生", "再自然", "自然复原", "初勋", "出旬"], "risk": "context_only", "note": "Renature 易被直译为「自然复原/重生」"},
    {"work": "明日方舟", "official": "行铃", "en": "Herdbells", "kind": "mt", "wrong_candidates": ["牧铃", "牛铃", "兽群铃", "兴龄", "刑铃"], "risk": "context_only", "note": "Herdbells 易被机翻成「牧铃/兽群之铃」"},
    {"work": "明日方舟", "official": "镜匠", "en": "", "kind": "asr", "wrong_candidates": ["静江", "进将", "敬匠"], "risk": "context_only", "note": "中文 ASR 同音错形"},
    {"work": "明日方舟", "official": "国度", "en": "", "kind": "asr", "wrong_candidates": ["过渡", "过度", "国都"], "risk": "sidecar_only", "note": "「过渡/过度/国都」均为高频通用词，严禁裸键"},
    {"work": "明日方舟", "official": "明晰梦域", "en": "", "kind": "asr", "wrong_candidates": ["明确梦域", "清晰梦境", "明西梦域", "明细梦域"], "risk": "safe_bare", "note": "「星星不愿入睡」专属机制名"},
    # --- 终末地 ---
    {"work": "终末地", "official": "小刻", "en": "Kay", "kind": "asr+mt", "wrong_candidates": ["凯", "K", "小客", "小克", "小可"], "risk": "context_only", "note": "英文 Kay 极短，极易与人名/字母 K 混淆"},
    {"work": "终末地", "official": "米米诺", "en": "Mimino", "kind": "asr", "wrong_candidates": ["咪咪诺", "米诺诺", "米米娜", "Mimno", "Meemino"], "risk": "safe_bare", "note": "角色名唯一性高"},
    {"work": "终末地", "official": "提弗洛斯", "en": "Typhoeus", "kind": "asr+mt", "wrong_candidates": ["提丰", "泰丰斯", "提夫洛斯", "Typhus", "Typhoon"], "risk": "context_only", "note": "英文易被 ASR 听成 Typhoon/Typhus 或机翻成「提丰」"},
    {"work": "终末地", "official": "噗切娜", "en": "Purrchena", "kind": "asr", "wrong_candidates": ["普切娜", "扑切娜", "普奇娜", "Puccina", "Purchena"], "risk": "safe_bare", "note": "官方拼写含双 r（Purr）"},
    {"work": "终末地", "official": "诀", "en": "Arcane", "kind": "mt", "wrong_candidates": ["奥术", "神秘", "绝", "决"], "risk": "sidecar_only", "note": "单字极高歧义，严禁裸键"},
    {"work": "终末地", "official": "梨诺", "en": "Liino", "kind": "asr", "wrong_candidates": ["利诺", "里诺", "莉诺", "Lino", "Leeno"], "risk": "context_only", "note": "双 i 拼写易塌缩为 Lino"},
    {"work": "终末地", "official": "甜美交易", "en": "", "kind": "mt", "wrong_candidates": ["甜蜜交易", "好买卖", "甜美买卖"], "risk": "context_only", "note": "小刻 6★长柄武器"},
    {"work": "终末地", "official": "碾菇虬兽", "en": "", "kind": "asr", "wrong_candidates": ["年菇球兽", "碾骨球兽", "碾菇求兽"], "risk": "safe_bare", "note": "「穿越甚大蘑境与你相逢」新敌名"},
    # --- 战双帕弥什 ---
    {"work": "战双帕弥什", "official": "纺时之剑", "en": "", "kind": "asr", "wrong_candidates": ["仿时之剑", "防时之剑", "纺石之剑"], "risk": "safe_bare", "note": "卡俄斯 6★专武"},
    {"work": "战双帕弥什", "official": "紊乱", "en": "", "kind": "asr+mt", "wrong_candidates": ["混乱", "失序", "文乱", "纹乱"], "risk": "sidecar_only", "note": "「混乱/失序」属通用词，严禁裸键"},
    {"work": "战双帕弥什", "official": "星间飞驰2.0", "en": "", "kind": "asr", "wrong_candidates": ["星际飞驰", "星箭飞驰", "星间非迟"], "risk": "safe_bare", "note": "七周年玩法名"},
    # --- 白银之城 ---
    {"work": "白银之城", "official": "考狄莱·坏学生", "en": "", "kind": "asr", "wrong_candidates": ["考迪莱", "考地莱", "卡狄莱"], "risk": "context_only", "note": "公测预约四星角色"},
    {"work": "白银之城", "official": "边沁", "en": "", "kind": "asr", "wrong_candidates": ["边青", "边清", "编沁", "Bentham"], "risk": "context_only", "note": "若原文为 Bentham 易与哲学家边沁混淆"},
    {"work": "白银之城", "official": "尔阁", "en": "", "kind": "asr", "wrong_candidates": ["尔哥", "耳阁", "二阁"], "risk": "context_only", "note": "公测 UP 四星角色"},
    {"work": "白银之城", "official": "法索", "en": "", "kind": "asr", "wrong_candidates": ["法所", "发索", "法锁"], "risk": "context_only", "note": "公测 UP 四星角色"},
    {"work": "白银之城", "official": "蝼蚁的复仇", "en": "", "kind": "asr", "wrong_candidates": ["楼一的复仇", "漏蚁的复仇", "蝼蚁的负仇"], "risk": "safe_bare", "note": "灰姑娘限定五星卡池名"},
    {"work": "白银之城", "official": "反应釜能量", "en": "", "kind": "asr", "wrong_candidates": ["反应服能量", "反应符能量", "反应腐能量"], "risk": "safe_bare", "note": "核心战斗机制词"},
    # --- 不完全燃烧 ---
    {"work": "不完全燃烧", "official": "无名", "en": "TONN", "kind": "asr+mt", "wrong_candidates": ["托恩", "汤恩", "顿", "Ton", "Tonn"], "risk": "sidecar_only", "note": "「无名」为通用词，仅在 Burn Nor Blaze 语境下映射"},
    {"work": "不完全燃烧", "official": "罔理", "en": "MORI", "kind": "asr+mt", "wrong_candidates": ["莫里", "森", "网理", "忘理", "Mori"], "risk": "context_only", "note": "日语森(Mori)易机翻成「森林/森」"},
    {"work": "不完全燃烧", "official": "薇薇利亚", "en": "VIVERIA", "kind": "asr", "wrong_candidates": ["维维利亚", "微微利亚", "薇薇安", "Vivera", "Vivaria"], "risk": "safe_bare", "note": "唯一性高"},
    {"work": "不完全燃烧", "official": "塔罗斯", "en": "TALOS", "kind": "asr", "wrong_candidates": ["泰洛斯", "塔洛斯", "Talos", "Taurus"], "risk": "context_only", "note": "易与希腊神话/金牛座 Taurus 混淆"},
    {"work": "不完全燃烧", "official": "焦壳", "en": "", "kind": "asr", "wrong_candidates": ["交客", "焦客", "胶壳"], "risk": "sidecar_only", "note": "概念 CG 标题"},
]


# =============================================================================
# 3. 跨作品全量推测表（2026-12-20 补充）
# =============================================================================
# 字段：
#   canonical  官方中文名/拉丁名（替换目标）
#   work       适用作品
#   lang       可能出现的语种（en/ja/ko）
#   tier       风险分级：
#                - "safe_bare":    整串唯一、无正常语义，实测出现后可优先晋升为裸键
#                - "context_only": 易与普通词/他作角色重名，必须由外文参考行或作品语境锚定
#   asr        ASR 可能错形
#   mt         机翻可能错形
# 与 `PRETRAIN_20261220_SPECULATIVE` 同级：仅作预训练参考，严禁写入自动替换 `variants`。
PRETRAIN_20261220_ALL_WORKS_SPECULATIVE = [
    # --- 终末地 ---
    {
        "canonical": "庄方宜", "work": "终末地", "lang": "en/ja/ko", "tier": "context_only",
        "asr": ["zhuang fang yi", "john fang yi", "strong fang yi", "jwong fang yi", "そうほうぎ", "장방희", "장팡이", "잠방이"],
        "mt": ["庄方一", "庄芳仪", "张方宜", "庄方怡", "张方伊", "长方仪"],
    },
    {
        "canonical": "武陵", "work": "终末地", "lang": "en/ko", "tier": "context_only",
        "asr": ["wooling", "woo ling", "무령", "무능"],
        "mt": ["羊毛", "乌林", "无能"],
    },
    {
        "canonical": "青霆剑", "work": "终末地", "lang": "en", "tier": "context_only",
        "asr": ["chintin", "ching ting"],
        "mt": ["蜻蜓"],
    },
    # --- 影之刃零 ---
    {
        "canonical": "影之刃零", "work": "影之刃零", "lang": "en/ko", "tier": "safe_bare",
        "asr": ["phantom laid zero", "fantom blade zero", "phantom played zero", "펜텀블레이드"],
        "mt": ["幽灵刀片零", "幻影刀锋零"],
    },
    # --- 燕云十六声 ---
    {
        "canonical": "燕云十六声", "work": "燕云十六声", "lang": "en/ko", "tier": "safe_bare",
        "asr": ["where wind meet", "wear winds meet", "we're winds meet", "where wings meet"],
        "mt": ["风相遇的地方", "微风相会", "翅膀相遇之处", "风的交汇处"],
    },
    # --- 不完全燃烧 ---
    {
        "canonical": "不完全燃烧", "work": "不完全燃烧", "lang": "en", "tier": "context_only",
        "asr": ["burn no blaze", "born or blaze", "burn or blaze", "burn nor blades"],
        "mt": ["既不燃烧也不闪耀", "不燃不烈", "燃烧或烈焰"],
    },
    {
        "canonical": "Ignitus", "work": "不完全燃烧", "lang": "en", "tier": "context_only",
        "asr": ["ignite us", "ig night us", "iggy nidus"],
        "mt": ["点燃我们"],
    },
    # --- 边狱巴士 ---
    {
        "canonical": "PUNCTUM", "work": "边狱巴士", "lang": "en", "tier": "safe_bare",
        "asr": ["punk tum", "punk tom", "functor"],
        "mt": ["刺点", "标点", "穿孔"],
    },
    {
        "canonical": "李箱", "work": "边狱巴士", "lang": "en/ko", "tier": "context_only",
        "asr": ["ee sang", "yee song", "he sang", "e sang"],
        "mt": ["异常", "以上", "理想"],
    },
    {
        "canonical": "良秀", "work": "边狱巴士", "lang": "en/ja", "tier": "context_only",
        "asr": ["rio shoe", "real shoe", "leo shoe", "領収"],
        "mt": ["凉鞋", "真鞋", "里奥秀", "领收", "收据"],
    },
    {
        "canonical": "山茶花", "work": "边狱巴士", "lang": "en", "tier": "context_only",
        "asr": ["spice bush", "spiced bush"],
        "mt": ["香料灌木", "辣灌木"],
    },
    # --- 少女前线2 ---
    {
        "canonical": "OTs-14", "work": "少女前线2", "lang": "en", "tier": "context_only",
        "asr": ["oats fourteen", "oh ts 14", "otis 14"],
        "mt": ["燕麦14", "奥蒂斯14"],
    },
    {
        "canonical": "Capitoline", "work": "少女前线2", "lang": "en", "tier": "context_only",
        "asr": ["capital line", "capitol line"],
        "mt": ["资本线", "国会山线"],
    },
    # --- 重返未来：1999 ---
    {
        "canonical": "重返未来：1999", "work": "重返未来：1999", "lang": "en/ja/ko", "tier": "context_only",
        "asr": ["rivers 1999", "rebirth 1999"],
        "mt": ["逆转1999", "反转1999", "河流1999", "重生1999"],
    },
    # --- 最终幻想14 ---
    {
        "canonical": "天际的行路", "work": "最终幻想14", "lang": "en/ja", "tier": "context_only",
        "asr": ["trial to the heavens", "train to the heavens", "カナダに至る道"],
        "mt": ["通往天堂的试炼", "天国列车", "通往加拿大的路"],
    },
    # --- 宝可梦 ---
    {
        "canonical": "超次元爆涌", "work": "宝可梦", "lang": "en/ja/ko", "tier": "context_only",
        "asr": ["mega dementia", "make a dimension"],
        "mt": ["超级维度", "巨型次元", "兆维空间", "兆次元", "超级痴呆"],
    },
]


# =============================================================================
# 4. Round 3 补充推测表：机制/黑话（2026-12-20）
# =============================================================================
# 字段同第 3 节（canonical / work / lang / tier / asr / mt）；
# `asr` 为空列表表示该条只登记到机翻错形。同样严禁写入自动替换 `variants`。
PRETRAIN_20261220_ROUND3_SPECULATIVE = [
    # --- 明日方舟 ---
    {
        "canonical": "巴别塔", "work": "明日方舟", "lang": "en/ja", "tier": "context_only",
        "asr": ["babble", "baby bell", "barbel", "バルブ"],
        "mt": ["巴比伦", "胡言乱语", "阀门"],
    },
    {
        "canonical": "萨卡兹", "work": "明日方舟", "lang": "en/ja", "tier": "context_only",
        "asr": ["sarcasm", "carcass", "sarcas", "scar cars", "猿数"],
        "mt": ["讽刺", "尸体", "萨卡斯", "猿数"],
    },
    {
        "canonical": "深海猎人", "work": "明日方舟", "lang": "en/ja", "tier": "context_only",
        "asr": ["a bristle hunters", "abysmal hunters", "abyss soul hunters", "アビセル"],
        "mt": ["糟糕的猎人", "深渊灵魂猎手"],
    },
    {
        "canonical": "温迪戈", "work": "明日方舟", "lang": "en", "tier": "context_only",
        "asr": ["when they go", "windy go", "when to go"],
        "mt": ["当他们走时", "温迪狗"],
    },
    # --- 鸣潮机制 ---
    {
        "canonical": "声骸", "work": "鸣潮", "lang": "en", "tier": "context_only",
        "asr": ["eco", "egg oh"],
        "mt": ["回声", "回响", "艾可"],
    },
    {
        "canonical": "共鸣者", "work": "鸣潮", "lang": "en", "tier": "context_only",
        "asr": ["resonation", "reasoner"],
        "mt": ["谐振器", "共振器"],
    },
    {
        "canonical": "残象", "work": "鸣潮", "lang": "en", "tier": "safe_bare",
        "asr": ["asset discord", "tacit discord", "task it discord"],
        "mt": ["默契不和", "塔西特不和谐", "资产冲突"],
    },
    {
        "canonical": "协奏能量", "work": "鸣潮", "lang": "en", "tier": "context_only",
        "asr": ["concert to energy", "concern to energy"],
        "mt": ["音乐会能量", "协奏曲能量"],
    },
    {
        "canonical": "星声", "work": "鸣潮", "lang": "en", "tier": "context_only",
        "asr": ["ass tried", "asteroid", "a sprite"],
        "mt": ["小行星", "星岩", "雪碧"],
    },
    # --- 战双机制 ---
    {
        "canonical": "构造体", "work": "战双帕弥什", "lang": "en", "tier": "context_only",
        "asr": [],
        "mt": ["构建体", "结构物"],
    },
    {
        "canonical": "独域机体", "work": "战双帕弥什", "lang": "en", "tier": "context_only",
        "asr": ["uni frame", "unit frame"],
        "mt": ["单框架"],
    },
    {
        "canonical": "灰鸦小队", "work": "战双帕弥什", "lang": "en", "tier": "context_only",
        "asr": ["grey raving", "great raven"],
        "mt": ["灰乌鸦", "灰色渡鸦", "大乌鸦"],
    },
    # --- 崩坏：星穹铁道 ---
    {
        "canonical": "翁法罗斯", "work": "崩坏：星穹铁道", "lang": "en/ja/ko", "tier": "context_only",
        "asr": ["am for us", "amphibious", "amorphous", "オンバロス"],
        "mt": ["安弗罗斯", "阿姆福瑞斯", "两栖动物", "无定形"],
    },
    {
        "canonical": "黄金裔", "work": "崩坏：星穹铁道", "lang": "en", "tier": "safe_bare",
        "asr": ["crisis heirs", "cry sauce heirs", "crises airs"],
        "mt": ["危机继承人", "克里斯托继承人", "哭酱"],
    },
    {
        "canonical": "遐蝶", "work": "崩坏：星穹铁道", "lang": "en", "tier": "context_only",
        "asr": ["caster rice", "castor ice", "cast a rice"],
        "mt": ["施法者米饭", "卡斯托里斯"],
    },
    {
        "canonical": "白厄", "work": "崩坏：星穹铁道", "lang": "en", "tier": "context_only",
        "asr": ["fine on", "pie none", "feign on"],
        "mt": ["法伊农", "派无"],
    },
    {
        "canonical": "万敌", "work": "崩坏：星穹铁道", "lang": "en", "tier": "context_only",
        "asr": ["midday", "my die"],
        "mt": ["迈迪"],
    },
    # --- 跨作品通用黑话 ---
    {
        "canonical": "保底", "work": "通用二游", "lang": "en/ja/ko", "tier": "context_only",
        "asr": ["petty", "피티"],
        "mt": ["怜悯", "天花板"],
    },
    {
        "canonical": "歪了", "work": "通用二游", "lang": "ja/ko", "tier": "context_only",
        "asr": ["すりぬけ"],
        "mt": ["滑落", "穿透", "对半开"],
    },
    {
        "canonical": "数值膨胀", "work": "通用二游", "lang": "en", "tier": "safe_bare",
        "asr": ["power crap", "power grip", "power clip"],
        "mt": ["权力爬行", "通货膨胀"],
    },
    {
        "canonical": "卡池", "work": "通用二游", "lang": "en/ko", "tier": "context_only",
        "asr": ["ban her", "banger"],
        "mt": ["横幅", "旗帜", "皮卡"],
    },
]


# =============================================================================
# 5. 补充推测表 EXTRA（2026-12-20）
# =============================================================================
# 字段：canonical / work / src（官方外文名）/ safe_bare / context_only /
#       sidecar_only / note。三档分级均只作预训练参考，严禁写入自动替换 `variants`。
PRETRAIN_20261220_SPECULATIVE_EXTRA = [
    # ── 鸣潮（3.x 新角色与关联词）──
    {
        "canonical": "清宵",
        "work": "鸣潮",
        "src": {"en": "Qingxiao", "ko": "청초"},
        "safe_bare": ["青宵", "轻宵", "清霄", "庆霄"],
        "context_only": ["青草", "清扫", "清空", "倾销", "青椒", "Qingshao", "Chinshao"],
        "sidecar_only": ["清小", "晴晓", "청소(误听为清扫)"],
        "note": "EN 卷舌/送气音易糊成 Qingshao/Ching-shiao；KO 청초 与 청소(清扫)近音。",
    },
    {
        "canonical": "景燃",
        "work": "鸣潮",
        "src": {"en": "Jingran", "ko": "경연"},
        "safe_bare": ["景然", "井燃", "境燃"],
        "context_only": ["惊然", "居然", "竞演", "公演", "经验", "Jingren", "Jinglan"],
        "sidecar_only": ["静燃", "敬燃", "经然"],
        "note": "EN r/l 混淆易听作 Jinglan；KO 경연 直译常翻成「竞演/公演」。",
    },
    {
        "canonical": "绯雪",
        "work": "鸣潮",
        "src": {"en": "Hiyuki", "ja": "緋雪", "ko": "히유키"},
        "safe_bare": ["飞雪", "菲雪", "绯血", "希尤基", "日雪"],
        "context_only": ["非雪", "肥雪", "日之雪", "姬雪", "火雪", "Miyuki", "Kiyuki"],
        "sidecar_only": ["皮尤基", "喜由纪", "绯色之雪"],
        "note": "JA/EN 声母 H→M/K 易误听为 Miyuki/Kiyuki；KO 히유키 音译常漂移为希尤基/喜由纪。",
    },
    {
        "canonical": "莉莉",
        "work": "鸣潮",
        "src": {"en": "Lily", "ja": "リリー", "ko": "릴리"},
        "safe_bare": ["利利", "丽丽", "厘厘"],
        "context_only": ["百合", "百合花", "粒粒", "立力", "Riri", "Reerie"],
        "sidecar_only": ["理理", "里里", "李丽"],
        "note": "EN→ZH 机翻常直译为「百合/百合花」；JA リリー 易误听为 Riri/里里。",
    },
    {
        "canonical": "西格莉卡",
        "work": "鸣潮",
        "src": {"en": "Sigrika", "ja": "シグリカ", "ko": "시그리카"},
        "safe_bare": ["西格里卡", "西格丽卡", "希格莉卡", "西格利卡"],
        "context_only": ["西格尼卡", "希格里加", "西克里卡", "Sigrica", "Cygrika", "死格里卡"],
        "sidecar_only": ["西格拉卡", "喜格莉卡", "西格瑞卡"],
        "note": "已核实官方译名 Sigrika/シグリカ/시그리카；EN g/k 浊清混读、JA グ→ク 易听成西克里卡。",
    },
    {
        "canonical": "达妮娅",
        "work": "鸣潮",
        "src": {"en": "Denia", "ja": "ダーニャ", "ko": "데니아"},
        "safe_bare": ["达尼亚", "丹妮娅", "黛妮娅"],
        "context_only": ["达尼娅", "大尼亚", "打妮娅", "Dania", "Tania", "达尼亚克"],
        "sidecar_only": ["塔妮娅", "德尼亚", "达娜"],
        "note": "官方译名 Denia/ダーニャ/데니아；EN D/T 易混为 Tania，JA ダーニャ 长音常误切为「大尼亚」。",
    },
    {
        "canonical": "露西",
        "work": "鸣潮",
        "src": {"en": "Lucy"},
        "safe_bare": ["路西", "陆西"],
        "context_only": ["露希", "鲁西", "卢西", "Lusi", "Loosey"],
        "sidecar_only": ["露丝", "卢丝"],
        "note": "联动角色；口语连读易与「露丝/鲁西」混淆。",
    },
    {
        "canonical": "丽贝卡",
        "work": "鸣潮",
        "src": {"en": "Rebecca"},
        "safe_bare": ["蕾贝卡", "瑞贝卡", "雷贝卡"],
        "context_only": ["利贝卡", "丽佩卡", "热贝卡", "Rebeca", "Rebeka"],
        "sidecar_only": ["黎贝卡", "丽北卡"],
        "note": "EN b/p 轻微送气及重音差异导致「丽佩卡/瑞贝卡」分流。",
    },
    # ── 明日方舟：终末地 ──
    {
        "canonical": "叶明赫",
        "work": "明日方舟：终末地",
        "src": {"en": "Argent Flow", "ja": "ミンホ", "ko": "명하"},
        "safe_bare": ["叶明贺", "叶铭赫", "夜明赫", "明赫"],
        "context_only": ["银流", "银色之流", "白银流动", "叶明何", "民浩", "敏浩", "Minho"],
        "sidecar_only": ["野明赫", "叶冥赫", "明夏"],
        "note": "EN 别名 Argent Flow 机翻必出「银流/白银流动」；JA/KO 音译易混成韩国常见人名「民浩/敏浩」。",
    },
    {
        "canonical": "帝江号",
        "work": "明日方舟：终末地",
        "src": {"en": "Dijiang", "ko": "제강호"},
        "safe_bare": ["帝江", "地江号", "弟江号"],
        "context_only": ["迪江号", "底江号", "制钢号", "帝港号", "Dijan", "Dijang"],
        "sidecar_only": ["低江号", "堤江号", "济江号"],
        "note": "EN 尾音 g 脱落易听作 Dijan；KO 제강호 与「제강(制钢)」同音，机翻极易译成「制钢号」。",
    },
    {
        "canonical": "大山",
        "work": "明日方舟：终末地",
        "src": {"en": "Fjall", "ja": "フィエル"},
        "safe_bare": ["大杉", "打山"],
        "context_only": ["菲亚尔", "菲尔", "菲耶尔", "峡谷", "山地", "Fjord", "Fieru"],
        "sidecar_only": ["皮尔", "比尔", "费尔"],
        "note": "EN Fjall 易被 ASR 吞作 Fjord(峡湾/峡谷) 或音译「菲亚尔」；JA フィエル 常误译「菲尔」。",
    },
    # ── 战双帕弥什 ──
    {
        "canonical": "露西亚·逆冕",
        "work": "战双帕弥什",
        "src": {"ja": "ルシア・逆冠"},
        "safe_bare": ["露西亚逆冕", "露西亚·逆免", "露西亚·逆面"],
        "context_only": ["露西亚·逆冠", "露西亚逆冠", "露西亚·逆转", "路西亚逆冕", "露西娅逆冕"],
        "sidecar_only": ["逆眠", "拟冕", "霓冕", "卢西亚逆冠"],
        "note": "JA「逆冠(ぎゃっかん)」与ZH「逆冕」字形差异大，机翻必保留「逆冠」；ASR「冕」高频误出「免/面/眠」。",
    },
    {
        "canonical": "涅缇娅·亡歌",
        "work": "战双帕弥什",
        "src": {"en": "Netia"},
        "safe_bare": ["涅蒂娅·亡歌", "涅缇娅亡歌", "涅提娅·亡歌"],
        "context_only": ["涅缇娅·王歌", "涅缇娅·忘歌", "亡者之歌", "奈提亚", "内蒂亚"],
        "sidecar_only": ["聂缇娅", "涅体亚", "网歌"],
        "note": "「亡歌」在汉语 ASR 里极易误听为同音的「王歌/忘歌/网歌」。",
    },
    {
        "canonical": "卡列尼娜·烬航",
        "work": "战双帕弥什",
        "src": {"en": "Karenina"},
        "safe_bare": ["卡列尼娜烬航", "卡列尼娜·进航", "卡列尼娜·近航"],
        "context_only": ["卡列妮娜·烬航", "卡连尼娜", "卡列尼纳", "禁航", "尽航", "灰烬航行"],
        "sidecar_only": ["卡列尼亚", "劲航", "金航"],
        "note": "「烬航」同音误听高发为「进航/近航/禁航」；EN Karenina 机翻常出现「卡列尼纳」。",
    },
    # ── 白银之城 ──
    {
        "canonical": "银尼亚",
        "work": "白银之城",
        "src": {"en": "Silvernia", "ja": "シルバニア"},
        "safe_bare": ["银妮亚", "银尼娅", "西尔瓦尼亚"],
        "context_only": ["希尔巴尼亚", "森贝家族", "森林家族", "银之尼亚", "Sylvanian"],
        "sidecar_only": ["白银尼亚", "银利亚", "银霓亚"],
        "note": "JA シルバニア 与玩具品牌「森贝家族(Sylvanian Families)」同音同形，ASR/MT 极易串词。",
    },
    {
        "canonical": "菲莉安娜",
        "work": "白银之城",
        "src": {"en": "Feliana", "ja": "フェリアナ"},
        "safe_bare": ["费莉安娜", "菲利安娜", "菲莉亚娜"],
        "context_only": ["费利亚纳", "菲丽安娜", "佩莉安娜", "Feryana", "Periana"],
        "sidecar_only": ["飞莉安娜", "菲连娜"],
        "note": "EN/JA F→P 辅音易漂移为「佩莉安娜」；长元音切分不稳易出「菲连娜」。",
    },
    {
        "canonical": "索格莉娅",
        "work": "白银之城",
        "src": {"en": "Soglia", "ja": "ソグリア"},
        "safe_bare": ["索格里亚", "索格利亚", "索格丽娅"],
        "context_only": ["索古利亚", "苏格里亚", "索克里亚", "Soguria", "门槛"],
        "sidecar_only": ["所格莉娅", "搜格利亚"],
        "note": "意语 soglia 意为「门槛」，EN→ZH 机翻偶发意译；JA ソグリア 直译常带「古(グ)」音。",
    },
]


# =============================================================================
# 6. Round 4 补充推测表（2026-12-20）
# =============================================================================
# 字段同第 5 节（canonical / work / src / safe_bare / context_only / sidecar_only / note）。
PRETRAIN_20261220_ROUND4_SPECULATIVE = [
    # ── 明日方舟（核心干员与世界观）──
    {
        "canonical": "阿米娅",
        "work": "明日方舟",
        "src": {"en": "Amiya", "ja": "アーミヤ", "ko": "아미야"},
        "safe_bare": ["阿米亚", "阿弥娅", "阿咪娅"],
        "context_only": ["啊米娅", "啊米亚", "阿米雅", "Ameeya", "Amia", "驴"],
        "sidecar_only": ["艾米娅", "亚米娅", "阿蜜娅"],
        "note": "EN 易听作 Amia/艾米娅；JA アーミヤ 长音拉拖常断成「啊米亚」。",
    },
    {
        "canonical": "凯尔希",
        "work": "明日方舟",
        "src": {"en": "Kal'tsit", "ja": "ケルシー", "ko": "켈시"},
        "safe_bare": ["凯尔西", "凯尔茜", "开尔希"],
        "context_only": ["凯尔丝", "卡尔希", "卡尔西特", "卡尔特西特", "Kelsi", "Kelcy"],
        "sidecar_only": ["凯儿希", "凯而西", "Kelsey"],
        "note": "EN 声门塞音 Kal'tsit 易误拼/音译为「卡尔西特/Kelsey」；JA ケルシー 常误译成「凯尔西/Kelsi」。",
    },
    {
        "canonical": "维什戴尔",
        "work": "明日方舟",
        "src": {"en": "Wiš'adel", "ja": "ウィシャデル", "ko": "위셔델"},
        "safe_bare": ["维什德尔", "维什代尔", "维什戴耳"],
        "context_only": ["威沙德尔", "维沙德尔", "为什戴尔", "为什么戴尔", "Wishadel", "Wisherdel"],
        "sidecar_only": ["薇什戴尔", "维氏戴尔", "卫什戴尔"],
        "note": "中文口语快读极易被 ASR 切为「为什么戴尔」；EN/JA 均偏「威沙德尔/维沙德尔」。",
    },
    {
        "canonical": "特蕾西娅",
        "work": "明日方舟",
        "src": {"en": "Theresa", "ja": "テレジア", "ko": "테레시아"},
        "safe_bare": ["特蕾西亚", "特雷西娅", "特雷西亚"],
        "context_only": ["德蕾西娅", "泰蕾莎", "特蕾莎", "特丽莎", "Teresa", "Tereshia"],
        "sidecar_only": ["提蕾西娅", "特累西娅"],
        "note": "EN Theresa 机翻必偏向「特蕾莎/泰蕾莎」；JA テレジア 浊音易译「特雷西亚/特丽莎」。",
    },
    {
        "canonical": "源石",
        "work": "明日方舟",
        "src": {"en": "Originium", "ja": "源石 / オリジニウム", "ko": "오리지늄"},
        "safe_bare": ["原石", "元石", "缘石"],
        "context_only": ["原始", "源氏", "圆石", "奥利金", "起源石", "Originiun", "Primogem"],
        "sidecar_only": ["原食", "元始", "源食"],
        "note": "极高危跨游混词：汉语同音必错为《原神》「原石」；EN Originium 常音译「奥利金」或意译「起源石」。",
    },
    {
        "canonical": "整合运动",
        "work": "明日方舟",
        "src": {"en": "Reunion", "ja": "レユニオン", "ko": "리유니온"},
        "safe_bare": ["整合运懂", "正合运动"],
        "context_only": ["重聚", "团聚", "联合", "雷乌尼翁", "莱尤尼昂", "Reunion Movement"],
        "sidecar_only": ["征合运动", "整和运动", "雷尤尼恩"],
        "note": "EN Reunion 机翻必直译为「重聚/团聚/联合」；JA レユニオン 音译易出「雷乌尼翁」。",
    },
    # ── 鸣潮（高频声骸与世界观）──
    {
        "canonical": "无妄者",
        "work": "鸣潮",
        "src": {"en": "Dreamless", "ja": "無妄者", "ko": "무망자"},
        "safe_bare": ["无忘者", "无望者", "无往者"],
        "context_only": ["无梦者", "无梦", "无网者", "无亡者", "Dream less"],
        "sidecar_only": ["污妄者", "巫妄者", "木忘者"],
        "note": "EN Dreamless 机翻必直译为「无梦者」；中文 ASR 中「妄」几乎稳定误听为「望/忘/往」。",
    },
    {
        "canonical": "角",
        "work": "鸣潮",
        "src": {"en": "Jué", "ja": "角"},
        "safe_bare": [],
        "context_only": ["决", "绝", "爵", "诀", "觉", "Jue", "角(jiǎo/jué)", "犄角"],
        "sidecar_only": ["脚", "叫", "搅", "角色(误切)"],
        "note": "单字极高歧义，严禁 bare 替换！多音字 jué 常被 ASR 听作「决/绝/爵」，EN→ZH 易误译回「犄角」。",
    },
    {
        "canonical": "燎照之骑",
        "work": "鸣潮",
        "src": {"en": "Inferno Rider", "ja": "燎照の騎"},
        "safe_bare": ["燎照之奇", "燎照之齐", "辽照之骑"],
        "context_only": ["地狱骑士", "炼狱骑士", "烈焰骑士", "燎罩之骑", "料照之骑"],
        "sidecar_only": ["了照之骑", "疗照之骑", "燎找之骑"],
        "note": "EN Inferno Rider 机翻必出「地狱骑士/炼狱骑士」；中文罕见字「燎」易误出「辽/料/了」。",
    },
    {
        "canonical": "漂泊者",
        "work": "鸣潮",
        "src": {"en": "Rover", "ja": "漂泊者", "ko": "방랑자"},
        "safe_bare": ["飘泊者", "漂波者", "瓢泼者"],
        "context_only": ["流浪者", "漫游者", "巡游者", "探测器", "火星车", "浪人", "罗弗"],
        "sidecar_only": ["漂驳者", "票伯者", "漂博者"],
        "note": "EN Rover 机翻极易出「漫游者/探测器/火星车」；KO 방랑자 直译必撞《原神》「流浪者」。",
    },
    {
        "canonical": "岁主",
        "work": "鸣潮",
        "src": {"en": "Sentinel", "ja": "歳主", "ko": "수호신"},
        "safe_bare": ["碎主", "隧主", "穗主"],
        "context_only": ["哨兵", "守护者", "守卫", "守护神", "岁煮", "睡主", "岁足"],
        "sidecar_only": ["随主", "脆主", "最主"],
        "note": "EN Sentinel 机翻必为「哨兵/守卫」；KO 수호신 直译「守护神」；中文「岁」高频误为「碎/睡」。",
    },
    # ── 边狱巴士（核心罪人与概念）──
    {
        "canonical": "但丁",
        "work": "边狱巴士",
        "src": {"en": "Dante", "ja": "ダンテ", "ko": "단테"},
        "safe_bare": ["蛋丁", "淡丁"],
        "context_only": ["但听", "担丁", "单丁", "旦丁", "Danti", "Danteh"],
        "sidecar_only": ["弹定", "诞丁"],
        "note": "社区/配音里拉长称呼「Danteh」常导致 ASR 错切为多音节。",
    },
    {
        "canonical": "浮士德",
        "work": "边狱巴士",
        "src": {"en": "Faust", "ja": "ファウスト", "ko": "파우스트"},
        "safe_bare": ["浮世德", "福士德", "符士德"],
        "context_only": ["浮市德", "浮适德", "法乌斯特", "帕乌斯特", "Fast", "Foust"],
        "sidecar_only": ["弗士德", "伏士德", "扶士德"],
        "note": "EN Faust 在语速快时易被 ASR 吞作 Fast；KO 파우스트 辅音 p 音译常出「帕乌斯特」。",
    },
    {
        "canonical": "希斯克利夫",
        "work": "边狱巴士",
        "src": {"en": "Heathcliff", "ja": "ヒースクリフ", "ko": "히스클리프"},
        "safe_bare": ["希斯克里夫", "西斯克利夫", "希思克利夫"],
        "context_only": ["希斯克力夫", "喜斯克利夫", "希斯克李夫", "黑斯克利夫", "Heathclif", "Keithcliff"],
        "sidecar_only": ["希斯克利芙", "席斯克利夫"],
        "note": "长专有名词，ASR 极易漏掉尾音 f 或将 th 听作 t/s；EN 首音 H 偶尔漂移为 K。",
    },
    {
        "canonical": "默尔索",
        "work": "边狱巴士",
        "src": {"en": "Meursault", "ja": "ムルソー", "ko": "뫼르소"},
        "safe_bare": ["默尔搜", "莫尔索", "墨尔索"],
        "context_only": ["默儿索", "默二索", "穆尔索", "梅尔索", "默尔绍", "Mersault", "Morso"],
        "sidecar_only": ["末尔索", "磨尔索", "默尔所"],
        "note": "法语源词，EN 读音导致机翻/音译在「默/莫/梅/穆」间大幅摇摆，JA ムルソー 偏「穆尔索」。",
    },
    {
        "canonical": "脑叶公司",
        "work": "边狱巴士",
        "src": {"en": "Lobotomy Corporation", "ja": "ロボトミーコーポレーション", "ko": "로보토미 코퍼레이션"},
        "safe_bare": ["脑页公司", "脑夜公司", "恼叶公司"],
        "context_only": ["脑白质切除公司", "额叶切除公司", "脑叶集团", "罗博托米", "Lobotomy Corp"],
        "sidecar_only": ["老叶公司", "脑业公司", "脑液公司"],
        "note": "EN Lobotomy 机翻必直译医学术语「脑白质切除/额叶切除」；汉语「叶」常误为「页/夜/业」。",
    },
    {
        "canonical": "扭曲",
        "work": "边狱巴士",
        "src": {"en": "Distortion", "ja": "ねじれ", "ko": "뒤틀림"},
        "safe_bare": [],
        "context_only": ["失真", "畸变", "扭转", "扭屈", "钮曲", "牛曲", "Distort"],
        "sidecar_only": ["扭区", "纽曲"],
        "note": "高频通用词，仅限上下文判定；EN Distortion 机翻极易译为音频/图形术语「失真」。",
    },
    # ── 明日方舟：终末地（高曝光核心干员）──
    {
        "canonical": "佩丽卡",
        "work": "明日方舟：终末地",
        "src": {"en": "Perlica", "ja": "ペリカ", "ko": "펠리카"},
        "safe_bare": ["佩莉卡", "佩里卡", "配丽卡"],
        "context_only": ["培丽卡", "贝丽卡", "佩利卡", "佩尔利卡", "Perica", "Pelica"],
        "sidecar_only": ["佩力卡", "佩礼卡", "佩立卡"],
        "note": "EN r/l 连读易漏音为 Perica/Pelica；JA ペリカ 音译易简写为「佩里卡/贝丽卡」。",
    },
    {
        "canonical": "莱瓦汀",
        "work": "明日方舟：终末地",
        "src": {"en": "Laevatain", "ja": "レーヴァテイン", "ko": "레바테인"},
        "safe_bare": ["莱瓦廷", "来瓦汀", "莱瓦厅"],
        "context_only": ["雷瓦汀", "雷瓦廷", "莱瓦泰因", "拉瓦汀", "雷瓦泰因", "Lævateinn"],
        "sidecar_only": ["莱娃汀", "来挖汀", "莱瓦听"],
        "note": "北欧神剑词源，译名跨游分流严重（雷瓦汀/莱瓦泰因/雷瓦廷）；中文尾字「汀」常误出「廷/厅/听」。",
    },
    {
        "canonical": "洁尔佩塔",
        "work": "明日方舟：终末地",
        "src": {"en": "Gilberta", "ja": "ギルベルタ", "ko": "질베르타"},
        "safe_bare": ["洁尔佩塌", "杰尔佩塔", "洁尔贝塔"],
        "context_only": ["吉尔伯塔", "吉尔贝塔", "洁耳佩塔", "吉尔贝尔塔", "Gilbert"],
        "sidecar_only": ["结尔佩塔", "截尔佩塔", "姐儿佩塔"],
        "note": "EN/JA 均读作浊音 G/B，机翻稳定偏向「吉尔伯塔/吉尔贝塔」；极易被 ASR 截断为男名 Gilbert。",
    },
]
