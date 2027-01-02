# -*- coding: utf-8 -*-
"""片源模式目录元数据（游戏 / 游戏版本 / UI 文案）。

真源约束：
  · 本文件只描述「展示目录」元数据，不参与引擎规则执行；
  · key 必须覆盖 engine/src/calib_core/data/modes.py 的 MODE_REGISTRY 全部键；
  · UI 展示顺序即本列表顺序（通用/跨作品 → 鸣潮 → 终末地 → 明日方舟 → 战双 → 其它作品）；
  · fix-en 为页面独立开关，ui=False，不进入下拉；
  · apps/desktop/src/shared/calib-modes.ts 由本文件 + MODE_REGISTRY 生成，禁止手改。

version 取值约定：
  · "all"            跨版本 / 全版本通用
  · 数字版本字符串    如 "4.0" / "3.8" / "1.4" / "2.0"
  · "event"          活动 / 联动 / 音乐会 / 周年等非版本周期片源
"""

MODE_CATALOG = [
    # ---------------- 通用 / 跨作品 ----------------
    {"key": "bi", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "中英双语（默认，BILINGUAL_TERMS）"},
    {"key": "react", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "音乐点评（reaction / OST 点评）"},
    {"key": "zho", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "中文行专属（只套中文噪音表）"},
    {"key": "wwoc", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "综合手游OST"},
    {"key": "too-many-gacha", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "抽卡游戏泛滥（跨十余款作品评述）"},
    {"key": "gacha-f2p", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "2026 热门抽卡 F2P 友好度排行"},
    {"key": "gachasame", "game": "generic", "game_label": "通用", "game_version": "all", "version_label": "跨作品",
     "label": "抽卡游戏都一样？二校"},

    # ---------------- 鸣潮 ----------------
    {"key": "wuwa-ja", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "all", "version_label": "全版本",
     "label": "鸣潮 · 日语原声"},
    {"key": "wuwa-ko", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "all", "version_label": "全版本",
     "label": "鸣潮 · 韩语原声"},
    {"key": "wuwa-showcase", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "all", "version_label": "全版本",
     "label": "鸣潮 · 全角色战斗演示"},
    {"key": "wuwa-38ly", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "3.8", "version_label": "3.8",
     "label": "鸣潮 · 3.8 利亚姆韩语"},
    {"key": "wuwa-40ko", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 韩语"},
    {"key": "wuwa-40ign", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 IGN 实机演示（韩语）"},
    {"key": "wuwa-40pv", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 新地区 PV"},
    {"key": "wuwa-40main2", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 主线第 2 部分韩语"},
    {"key": "wuwa-40reveal", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 新联邦实机"},
    {"key": "wuwa-40anim", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 IGN 实机 reaction"},
    {"key": "wuwa-40vs", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 对原神论战"},
    {"key": "wuwa-40sp", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 前瞻通讯"},
    {"key": "wuwa-40anna", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 安娜直播 reaction"},
    {"key": "wuwa-40heart", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 沙多里斯主题曲 reaction"},
    {"key": "wuwa-40changes", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 Changes Everything reaction"},
    {"key": "wuwa-40here", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 HERE WE GO reaction"},
    {"key": "wuwa-40yehaw", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 YEE-HAW reaction"},
    {"key": "wuwa-40cried", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · 4.0 主线第 2 部分 reaction"},
    {"key": "wuwa-ign", "game": "wuthering-waves", "game_label": "鸣潮", "game_version": "4.0", "version_label": "4.0",
     "label": "鸣潮 · IGN 专访 reaction"},

    # ---------------- 终末地 ----------------
    {"key": "endo", "game": "endfield", "game_label": "终末地", "game_version": "all", "version_label": "全版本",
     "label": "终末地（单语）"},
    {"key": "endo-bi", "game": "endfield", "game_label": "终末地", "game_version": "all", "version_label": "全版本",
     "label": "终末地 · 双语"},
    {"key": "endo-bi-en", "game": "endfield", "game_label": "终末地", "game_version": "all", "version_label": "全版本",
     "label": "终末地 · 英上中下双语"},
    {"key": "endo-ja", "game": "endfield", "game_label": "终末地", "game_version": "all", "version_label": "全版本",
     "label": "终末地 · 日语原声"},
    {"key": "endo-ko", "game": "endfield", "game_label": "终末地", "game_version": "all", "version_label": "全版本",
     "label": "终末地 · 韩语原声"},
    {"key": "endo-moredev", "game": "endfield", "game_label": "终末地", "game_version": "all", "version_label": "全版本",
     "label": "终末地 · 开发者应向终末地学习"},
    {"key": "endo-si", "game": "endfield", "game_label": "终末地", "game_version": "1.4", "version_label": "1.4",
     "label": "终末地 · 1.4 祀与阿莱克琉斯"},
    {"key": "endo-qa", "game": "endfield", "game_label": "终末地", "game_version": "2.0", "version_label": "2.0",
     "label": "终末地 · 2.0 前瞻问答"},

    # ---------------- 明日方舟 ----------------
    {"key": "ak", "game": "arknights", "game_label": "明日方舟", "game_version": "all", "version_label": "全版本",
     "label": "明日方舟"},
    {"key": "ak-ja", "game": "arknights", "game_label": "明日方舟", "game_version": "all", "version_label": "全版本",
     "label": "明日方舟 · 日语"},
    {"key": "ak-ko", "game": "arknights", "game_label": "明日方舟", "game_version": "all", "version_label": "全版本",
     "label": "明日方舟 · 韩语"},
    {"key": "ak-arcaea", "game": "arknights", "game_label": "明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "明日方舟 · Arcaea 联动"},
    {"key": "ak-cc5", "game": "arknights", "game_label": "明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "明日方舟 · 危机合约 #5 实况"},
    {"key": "ak-ko-zh", "game": "arknights", "game_label": "明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "明日方舟 · OST 韩语歌词"},
    {"key": "ak-lowlight", "game": "arknights", "game_label": "明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "明日方舟 · 海猫见面记"},
    {"key": "ak-vtuber", "game": "arknights", "game_label": "明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "明日方舟 · VTuber 看设计排梯度"},
    {"key": "ak-vtuber1", "game": "arknights", "game_label": "明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "明日方舟 · VTuber 看设计排梯度（首期）"},

    # ---------------- 战双帕弥什 ----------------
    {"key": "pgr", "game": "pgr", "game_label": "战双帕弥什", "game_version": "all", "version_label": "全版本",
     "label": "战双帕弥什"},
    {"key": "pgr-en", "game": "pgr", "game_label": "战双帕弥什", "game_version": "all", "version_label": "全版本",
     "label": "战双 · 英文原声"},
    {"key": "pgr-ja", "game": "pgr", "game_label": "战双帕弥什", "game_version": "all", "version_label": "全版本",
     "label": "战双 · 日语原声"},
    {"key": "pgr-7th", "game": "pgr", "game_label": "战双帕弥什", "game_version": "7th", "version_label": "七周年",
     "label": "战双 · 七周年剧情回顾"},

    # ---------------- 其它作品 ----------------
    {"key": "hsr", "game": "honkai-star-rail", "game_label": "崩坏：星穹铁道", "game_version": "all", "version_label": "全版本",
     "label": "崩坏：星穹铁道"},
    {"key": "gfl2", "game": "girls-frontline-2", "game_label": "少女前线2：追放", "game_version": "all", "version_label": "全版本",
     "label": "少女前线2：追放"},
    {"key": "limbus", "game": "limbus-company", "game_label": "边狱巴士", "game_version": "all", "version_label": "全版本",
     "label": "边狱巴士"},
    {"key": "ff14", "game": "ff14", "game_label": "最终幻想14", "game_version": "all", "version_label": "全版本",
     "label": "最终幻想14"},
    {"key": "ffrs", "game": "ff14-resonance", "game_label": "最终幻想：共鸣", "game_version": "all", "version_label": "全版本",
     "label": "最终幻想：共鸣"},
    {"key": "pbz", "game": "phantom-blade-zero", "game_label": "影之刃零", "game_version": "all", "version_label": "全版本",
     "label": "影之刃零"},
    {"key": "ssv", "game": "star-savior", "game_label": "星之救援者", "game_version": "all", "version_label": "全版本",
     "label": "星之救援者"},
    {"key": "tga26", "game": "tga", "game_label": "TGA 2026", "game_version": "all", "version_label": "全版本",
     "label": "TGA 2026 游戏大奖"},
    {"key": "pkm", "game": "pokemon", "game_label": "宝可梦", "game_version": "all", "version_label": "全版本",
     "label": "宝可梦城镇主题"},
    {"key": "wwm", "game": "where-winds-meet", "game_label": "燕云十六声", "game_version": "all", "version_label": "全版本",
     "label": "燕云十六声"},
    {"key": "zel", "game": "zelda", "game_label": "塞尔达传说", "game_version": "all", "version_label": "全版本",
     "label": "塞尔达传说"},
    {"key": "reverse1999", "game": "reverse-1999", "game_label": "重返未来：1999", "game_version": "event", "version_label": "活动/联动",
     "label": "重返未来：1999 · 音乐会"},
    {"key": "silver-palace-ko", "game": "silver-palace", "game_label": "白银之城", "game_version": "event", "version_label": "活动/联动",
     "label": "白银之城 · 第一章韩语"},
    {"key": "morimens", "game": "morimens", "game_label": "忘却前夜", "game_version": "all", "version_label": "全版本",
     "label": "忘却前夜"},
    {"key": "limbus-ak", "game": "limbus-ak", "game_label": "边狱公司×明日方舟", "game_version": "event", "version_label": "活动/联动",
     "label": "边狱公司×明日方舟联动"},
    {"key": "bnb-ja", "game": "burn-nor-blaze", "game_label": "不完全燃烧", "game_version": "all", "version_label": "全版本",
     "label": "不完全燃烧 · 日语原声"},
    {"key": "bnb-ja2", "game": "burn-nor-blaze", "game_label": "不完全燃烧", "game_version": "all", "version_label": "全版本",
     "label": "不完全燃烧 · 日语 1300"},

    # ---------------- 独立开关（不入下拉） ----------------
    {"key": "fix-en", "game": "system", "game_label": "系统", "game_version": "toggle", "version_label": "独立开关",
     "label": "英文参考行修正", "ui": False},
]

MODE_CATALOG_META = {item["key"]: item for item in MODE_CATALOG}
