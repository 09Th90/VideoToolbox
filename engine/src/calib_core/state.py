# -*- coding: utf-8 -*-
"""术语表注册表、实体投影与上下文缓存

源：subtitle_calib_merged.py L2198-L10667 @ 97d7d463（2026-10-24 冻结快照）
"""
import io
import os
import re
import shutil
import sys
import unicodedata
from .data.arcak import ARCAK_CONTEXT, ARCAK_TERMS
from .data.ark import (AK_CONTEXT, AK_JA_CONTEXT, AK_JA_TERMS, AK_KO_CONTEXT,
                       AK_KO_TERMS, AK_TERMS, PGR7_CONTEXT, PGR7_TERMS,
                       PGR_EN_CONTEXT, PGR_EN_TERMS,
                       WWOC_CONTEXT, WWOC_TERMS)
from .data.bilingual import (BILINGUAL_TERMS, CONTEXT_MAP, EXCLUDE_CONTEXT,
                             GACHA_F2P_CONTEXT, GACHA_F2P_TERMS,
                             MORIMENS_CONTEXT, MORIMENS_TERMS,
                             FFRS_CONTEXT, FFRS_TERMS, WORD_MAP,
                             TOO_MANY_GACHA_CONTEXT, TOO_MANY_GACHA_TERMS)
from .data.endfield import (ENDFIELD_BI_CONTEXT, ENDFIELD_BI_TERMS,
                            ENDFIELD_KO_CONTEXT, ENDFIELD_KO_TERMS,
                            ENDFIELD_TERMS)
from .data.entities import ENTITIES
from .data.ja import (JA_CONTEXT, JA_ENDFIELD_CONTEXT, JA_ENDFIELD_TERMS,
                      JA_PGR_CONTEXT, JA_PGR_TERMS, JA_TERMS)
from .data.ko import (KO_ASR_CONTEXT, KO_ASR_TERMS, KO_CONTEXT, KO_TERMS,
                      WW40MAIN2_CONTEXT, WW40IGN_CONTEXT, WW40KO_CONTEXT,
                      WW40PV_CONTEXT)
from .data.limbus import LIMBUS_CONTEXT, LIMBUS_TERMS
from .data.limbus_ak import LIMBUS_AK_CONTEXT, LIMBUS_AK_TERMS
from .data.misc import (EN_LINE_TERM_FIXES, FF14_CONTEXT, FF14_TERMS,
                        HSR_CONTEXT, HSR_TERMS,
                        POKEMON_CONTEXT, POKEMON_TERMS, REACT_CONTEXT,
                        REACT_TERMS, ZELDA_TERMS, ZH_ONLY_TERMS)
from .data.pbz import PBZ_CONTEXT, PBZ_TERMS
from .data.ssv import SSV_CONTEXT, SSV_TERMS
from .data.tga import TGA_CONTEXT, TGA_TERMS
from .data.wwm import WWM_CONTEXT, WWM_TERMS
from .data.gfl2 import GFL2_CONTEXT, GFL2_TERMS
from .data.reverse1999 import REVERSE1999_TERMS
from .data.silver_palace import SILVER_PALACE_KO_CONTEXT, SILVER_PALACE_KO_TERMS
from .data.modes import (_MODE_CTX_TABLE, _MODE_TERM_TABLE, MODE_REGISTRY, WUWA38LY_CONTEXT,
                         WWSHOWCASE_TERMS)


# 扁平术语表注册表：顺序沿用原文件定义顺序，供 terms-check / kb-sync 扫描。
TABLES = {
    "BILINGUAL_TERMS": BILINGUAL_TERMS,
    "MORIMENS_TERMS": MORIMENS_TERMS,
    # 2026-12-07 新增：抽卡泛滥（Too Many Gacha Games）片源表
    "TOO_MANY_GACHA_TERMS": TOO_MANY_GACHA_TERMS,
    # 2026-12-12 新增：2026 热门抽卡 F2P 友好度排行（857 cue 侧车整行覆盖）
    "GACHA_F2P_TERMS": GACHA_F2P_TERMS,
    "WORD_MAP": WORD_MAP,
    "JA_TERMS": JA_TERMS,
    "JA_ENDFIELD_TERMS": JA_ENDFIELD_TERMS,
    "JA_PGR_TERMS": JA_PGR_TERMS,
    "WWOC_TERMS": WWOC_TERMS,
    "KO_TERMS": KO_TERMS,
    "WW40KO_CONTEXT": WW40KO_CONTEXT,
    "WW40IGN_CONTEXT": WW40IGN_CONTEXT,
    "WW40PV_CONTEXT": WW40PV_CONTEXT,
    "WW40MAIN2_CONTEXT": WW40MAIN2_CONTEXT,
    "PGR_EN_TERMS": PGR_EN_TERMS,
    "ENDFIELD_TERMS": ENDFIELD_TERMS,
    "ENDFIELD_BI_TERMS": ENDFIELD_BI_TERMS,
    "ENDFIELD_KO_TERMS": ENDFIELD_KO_TERMS,
    "AK_TERMS": AK_TERMS,
    "AK_KO_TERMS": AK_KO_TERMS,
    "KO_ASR_TERMS": KO_ASR_TERMS,
    "ZH_ONLY_TERMS": ZH_ONLY_TERMS,
    "REACT_TERMS": REACT_TERMS,
    "HSR_TERMS": HSR_TERMS,
    "POKEMON_TERMS": POKEMON_TERMS,
    "EN_LINE_TERM_FIXES": EN_LINE_TERM_FIXES,
    "ZELDA_TERMS": ZELDA_TERMS,
    "LIMBUS_TERMS": LIMBUS_TERMS,
    # 2026-12-12 新增：边狱公司×明日方舟联动解析片（1585 cue 侧车整行覆盖）
    "LIMBUS_AK_TERMS": LIMBUS_AK_TERMS,
    "FFRS_TERMS": FFRS_TERMS,
    "PBZ_TERMS": PBZ_TERMS,
    # 2026-11-01 新增：最终幻想14 片源表
    "FF14_TERMS": FF14_TERMS,
    # 2026-11-15 新增：星之救援者（Star Savior）评测片源表
    "SSV_TERMS": SSV_TERMS,
    # 2026-11-18 新增：TGA 2026 游戏大奖直播片源表
    "TGA_TERMS": TGA_TERMS,
    # 2026-11-18 新增：Arcaea × 明日方舟联动直播片源表
    "ARCAK_TERMS": ARCAK_TERMS,
    # 2026-11-21 新增：燕云十六声（Where Winds Meet）片源表
    "WWM_TERMS": WWM_TERMS,
    "GFL2_TERMS": GFL2_TERMS,
    "REVERSE1999_TERMS": REVERSE1999_TERMS,
    # 2026-12-16 新增：《白银之城》第一章韩中双语片源表（10,056 条终稿侧车，独立于鸣潮 KO_TERMS）
    "SILVER_PALACE_KO_TERMS": SILVER_PALACE_KO_TERMS,
    # 2026-11-03 新增：明日方舟日语原声片源表（engine 的 --akja 用 AK_TERMS ∪ 本表）
    "AK_JA_TERMS": AK_JA_TERMS,
    # 2026-11-29 新增：鸣潮全角色战斗演示片增量错形表（engine 用 BILINGUAL_TERMS ∪ 本表）
    "WWSHOWCASE_TERMS": WWSHOWCASE_TERMS,
    # 2026-12-08 新增：战双七周年剧情回顾片源表（410 cue 侧车整行覆盖，本表供复跑/换源收口）
    "PGR7_TERMS": PGR7_TERMS,
}

# 上下文表注册表：包含未接入 _MODE_CTX_TABLE 的 REACT/HSR/KO_ASR 三张。
CTX_TABLES = {
    "CONTEXT_MAP": CONTEXT_MAP,
    "MORIMENS_CONTEXT": MORIMENS_CONTEXT,
    "ENDFIELD_BI_CONTEXT": ENDFIELD_BI_CONTEXT,
    "ENDFIELD_KO_CONTEXT": ENDFIELD_KO_CONTEXT,
    "JA_CONTEXT": JA_CONTEXT,
    "JA_ENDFIELD_CONTEXT": JA_ENDFIELD_CONTEXT,
    "JA_PGR_CONTEXT": JA_PGR_CONTEXT,
    "AK_CONTEXT": AK_CONTEXT,
    "AK_KO_CONTEXT": AK_KO_CONTEXT,
    "KO_CONTEXT": KO_CONTEXT,
    "WW40KO_CONTEXT": WW40KO_CONTEXT,
    "WW40IGN_CONTEXT": WW40IGN_CONTEXT,
    "WW40PV_CONTEXT": WW40PV_CONTEXT,
    "WW40MAIN2_CONTEXT": WW40MAIN2_CONTEXT,
    "WUWA38LY_CONTEXT": WUWA38LY_CONTEXT,
    "KO_ASR_CONTEXT": KO_ASR_CONTEXT,
    "REACT_CONTEXT": REACT_CONTEXT,
    "HSR_CONTEXT": HSR_CONTEXT,
    "POKEMON_CONTEXT": POKEMON_CONTEXT,
    "WWOC_CONTEXT": WWOC_CONTEXT,
    "LIMBUS_CONTEXT": LIMBUS_CONTEXT,
    # 2026-12-12 新增：边狱公司×明日方舟联动解析片（英文锚定，防裸键误伤）
    "LIMBUS_AK_CONTEXT": LIMBUS_AK_CONTEXT,
    "FFRS_CONTEXT": FFRS_CONTEXT,
    "PBZ_CONTEXT": PBZ_CONTEXT,
    # 2026-11-01 新增：最终幻想14 歧义中文词锚定表
    "FF14_CONTEXT": FF14_CONTEXT,
    # 2026-11-03 新增：明日方舟日语原声锚定表（正常中文词禁裸键，全靠日语参考行佐证）
    "AK_JA_CONTEXT": AK_JA_CONTEXT,
    # 2026-11-04 新增：战双英文原声锚定表（余辉/光伏/丝带/克洛伊 全是正常中文词，禁裸键）
    "PGR_EN_CONTEXT": PGR_EN_CONTEXT,
    # 2026-11-15 新增：星之救援者评测片锚定表（尼克/脉搏/烧灼/天井 等通用词，禁裸键）
    "SSV_CONTEXT": SSV_CONTEXT,
    # 2026-11-18 新增：TGA 2026 直播片锚定表（Karen/武者/轨道站/马拉松/共振 等普通词，禁裸键）
    "TGA_CONTEXT": TGA_CONTEXT,
    # 2026-11-18 新增：Arcaea×方舟直播片锚定表（医生/操作员/老板/光谱/叛徒 等普通词，禁裸键）
    "ARCAK_CONTEXT": ARCAK_CONTEXT,
    # 2026-11-21 新增：燕云十六声锚定表（老板/头目/副本/地下城/军械库 等普通词，禁裸键）
    "WWM_CONTEXT": WWM_CONTEXT,
    # 2026-11-21 新增：少女前线2锚定表（全速前进/改装间 等正常中文词，禁裸键）
    "GFL2_CONTEXT": GFL2_CONTEXT,
    # 2026-12-07 新增：抽卡泛滥片锚定表（比赛/球员/花盆/神器/呼啸山庄/小径 等正常词，禁裸键）
    "TOO_MANY_GACHA_CONTEXT": TOO_MANY_GACHA_CONTEXT,
    # 2026-12-12 新增：F2P 友好度排行锚定表（无限大/战猫/比赛 等正常词，禁裸键）
    "GACHA_F2P_CONTEXT": GACHA_F2P_CONTEXT,
    # 2026-12-08 新增：战双七周年剧情回顾锚定表（混沌/权威/蓝宝石/魔鬼/巴比伦/尼古拉 等正常词，禁裸键）
    "PGR7_CONTEXT": PGR7_CONTEXT,
    # 2026-12-16 新增：《白银之城》韩语参考行锚定表（露娜家族/元塔/LS马/罗姆/监察官 等错形）
    "SILVER_PALACE_KO_CONTEXT": SILVER_PALACE_KO_CONTEXT,
}


# =============================================================
# 2026-09-09 I_Was_Wrong_Completely_About_Wuthering_Waves（鸣潮 椿伴星任务 Reaction 片）校准总结
#   片源：I_Was_Wrong_Completely_About_Wuthering_Waves_en_auto.srt（中英双语，1315 cues）
#   模式：bi。78 处中文行改动，序号/时间轴/参考行/空行/换行/BOM 原样保留。
#   错误形式 -> 正确形式（对照，均依官方名/原文修正，已入 BILINGUAL_TERMS/CONTEXT_MAP）：
#     罗孚/路虎/漫游者/Ruva/Ruver/鲁瓦/鲁弗 -> 漂泊者（Rover ASR 变体）
#     岸边管理员/海岸警卫队/海岸守护者/做空者/岸守/肖战守护者/Shawkeeper -> 守岸人（Shorekeeper）
#     Chamellia/Chameleia/Chamelia/Camila/卡米拉/茶花属/茶花/变色龙 -> 椿（Camellya，黑海岸执花）
#     布隆伯/布卢姆伯/绽放者 -> 执花（Bloombearer，黑海岸成员称号）
#     塔塞特(人)/Tacet 不和 -> 残象（Tacet Discord）
#     Tethus/teth系统 -> 泰缇斯（Tethys 系统，守岸人辅助的运算核心）
#     斯特拉矩阵 -> 恒星矩阵（Stellar Matrix）
#     布莱克酒店/黑色海岸/黑岸/布莱克的领导者 -> 黑海岸（Black Shores）
#     Wolvering Waves/翼波 -> 鸣潮（Wuthering Waves ASR 误听）
#   [手动修复] ERROR 占位 3 处（#740/#916/#1181）按参考行补译；#515 布莱克绽放=黑花(Black blooms)；
#   #9 上集回顾 翼波->《鸣潮》；#704/#707/#708/#1144 黑海岸跨行断句理顺；#1287 TVA=时间变异管理局。
#   [不确定项] ①Aalto(#13 阿尔托)官方中文名待核(疑阿托)；②Enrew(#20 恩鲁)疑 Encore 安可，未改；
#   ③Beatrice(#532/#534/#1180) 音译 比阿特丽斯 待官方核实；④Pedalfall Village 官方译名未知，保留音译；
#   ⑤stellar matrix 官方译名待核(暂用 恒星矩阵)；⑥forte=强项、rebel test=反叛者测试 官方术语待核；
#   ⑦aerosel=气溶胶、Blasar=布拉萨尔、Eden=伊登、Yugi=勇利、梅伊(mey) 等玩梗/歌词按音译保留。
#   二次校准（检索官方中文后，累计 88 处）：
#     恩鲁/Enrew -> 安可（Encore，黑海岸客卿，官方）
#     踏板落村/Pedalfall(Village)/Pedaphor村/Petal Fall -> 落香村（椿被救村庄，官方依鸣潮助手图鉴/剧情）
#     死灵星/Necrostar -> 噬亡星（黑海岸黑洞，官方依库街区 wiki）
#     调制大厅/modulation hall -> 调律大厅（黑海岸设施，官方依库街区 wiki）
#   [二次校准确认无误] Aalto=阿尔托（Theria 中文指南），不改；泰缇斯(Tethys) 确认。
# =============================================================

# =============================================================
# 256 2026-09-08 WW 2.7 Story Quest Highlight（gacha reaction）校准总结
#   片源：【字幕】I cannot believe this is a gacha game - WW 2.7
#   模式：bi（中英双语）。51+ 处文本改动，序号/时间轴/空行/换行/BOM 原样保留。
#   错误形式 -> 正确形式（对照）：
#     基督波弗罗/克里斯托弗罗 -> 克里斯托弗   (Christophoro 各变体)
#     坎特雷拉/卡内拉/卡内雷拉/卡内利拉/康特拉/卡提拉/卡蒂/克特雷拉
#                           -> 坎特蕾拉       (Cantarella=坎特蕾拉·翡萨烈)
#     利维坦                  -> 利维亚坦       (Leviathan=2.7 鸣式 BOSS)
#     漫游者/漫游车/罗孚/罗弗 -> 漂泊者         (Rover)
#     阳阳                    -> 秧秧           (Yangyang)
#     蒙特利斯                -> 莫塔里         (Montelli=珂莱塔·莫塔里家族)
#     靖州/荆乔                -> 今州           (Jingjo/Jing Joe)
#     天使                    -> 安吉尔         (Angel 角色名；参考行为 Angel 时)
#     谐振器                  -> 共鸣者         (Resonator 官方译名)
#     疤痕                    -> 伤痕           (Scar 角色；拉链人)
#     原真                    -> 原神           (Genshin)
#     Wua/瓦阿                -> 鸣潮           (主播对 WuWa 的昵称)
#   [二期对照；2026-09-08 二次校准，检索官方中文后统一] 共 61 处
#     waifu 佐证 外婆->老婆；Frover 佐证 弗漂泊者->弗罗弗(自动救回 BILINGUAL 误伤,不再人工)
#     Abby/Aby 佐证 艾比->阿布（官方名，真名阿布拉克萨斯）；Abbyus/Abrais 佐证 阿布雷斯->阿布拉克萨斯
#     Septimont 佐证 塞普蒂蒙->七丘；Lupa/Lup 佐证 卢帕/卢普->露帕
#   [不确定项] ①Ginshi->今汐(#221,主播口音,疑为 Jinhsi)；②Trinodian/Throdian/Sorodians
#   阵营名音译不一(疑鸣式阵营,无官方对应),保留音译未统一；③"索罗狄安""弗罗弗和莫尔"等主播自造词按音译保留。
#   已解决边界：BILINGUAL"罗弗"->漂泊者 对"弗罗弗"的子串误伤，已用 CONTEXT_MAP Frover->弗罗弗 自动兜底。
# =============================================================

# 预编译上下文规则：正则只编译一次，占位规则(wrong/right 为 None)剔除；
# 应用时先查 wrong 是否出现在中文行，再跑正则，避免无谓匹配。
#
# 2026-11-21 工程重构：各缓存由 _CTX_COMPILE_SPEC 规格表统一驱动（构建+原地重建），
#   消除逐表复制单行与「漏重建静默失效」事故类。规格 = (缓存名, 源表, re flags, 剔除占位)。
#   ⚠ 日语/韩语锚点（片假名/旧字体汉字/谚文）**不带 re.I**：加 re.I 无意义且放宽匹配面；
#     拉丁/英文 ASR 锚点带 re.I（大小写不稳）。_filter=True 剔除 wrong/right 为 None 的占位规则。
#   ⚠ 缓存名必须保持模块级可见：engine 在 import 时绑定这些 list 的引用，
#     重建必须原地 [:] 更新（重新绑定会让 kb 运行期注入静默失效）。
def _compile_ctx(table, flags, drop_placeholder):
    if drop_placeholder:
        return [(re.compile(rx, flags), wrong, right)
                for rx, wrong, right in table if wrong and right]
    return [(re.compile(rx, flags), wrong, right) for rx, wrong, right in table]


_CTX_COMPILE_SPEC = [
    ("_CONTEXT_COMPILED", CONTEXT_MAP, re.I, True),
    ("_JA_CONTEXT_COMPILED", JA_CONTEXT, 0, False),
    ("_JA_ENDFIELD_CONTEXT_COMPILED", JA_ENDFIELD_CONTEXT, 0, False),
    # --pgrja 锚点是日语原文（片假名/旧字体），不带 re.I
    ("_JA_PGR_CONTEXT_COMPILED", JA_PGR_CONTEXT, 0, False),
    ("_AK_CONTEXT_COMPILED", AK_CONTEXT, re.I, False),
    # --akja 锚点是日语原文（片假名/日服旧字体汉字），不带 re.I
    ("_AK_JA_CONTEXT_COMPILED", AK_JA_CONTEXT, 0, False),
    ("_AK_KO_CONTEXT_COMPILED", AK_KO_CONTEXT, 0, False),
    ("_KO_CONTEXT_COMPILED", KO_CONTEXT, 0, False),
    ("_WW40KO_CONTEXT_COMPILED", WW40KO_CONTEXT, 0, False),
    ("_WW40IGN_CONTEXT_COMPILED", WW40IGN_CONTEXT, 0, False),
    ("_WW40PV_CONTEXT_COMPILED", WW40PV_CONTEXT, 0, False),
    ("_WW40MAIN2_CONTEXT_COMPILED", WW40MAIN2_CONTEXT, 0, False),
    ("_WUWA38LY_CONTEXT_COMPILED", WUWA38LY_CONTEXT, 0, False),
    ("_KO_ASR_CONTEXT_COMPILED", KO_ASR_CONTEXT, 0, False),
    ("_REACT_CONTEXT_COMPILED", REACT_CONTEXT, re.I, True),
    ("_LIMBUS_CONTEXT_COMPILED", LIMBUS_CONTEXT, re.I, True),
    # --limbus-ak 锚点是英文 ASR（Seaborn / Originium / Theresis），带 re.I
    ("_LIMBUS_AK_CONTEXT_COMPILED", LIMBUS_AK_CONTEXT, re.I, True),
    ("_FFRS_CONTEXT_COMPILED", FFRS_CONTEXT, re.I, True),
    ("_HSR_CONTEXT_COMPILED", HSR_CONTEXT, re.I, True),
    ("_POKEMON_CONTEXT_COMPILED", POKEMON_CONTEXT, re.I, True),
    ("_WWOC_CONTEXT_COMPILED", WWOC_CONTEXT, re.I, True),
    ("_PBZ_CONTEXT_COMPILED", PBZ_CONTEXT, re.I, True),
    ("_FF14_CONTEXT_COMPILED", FF14_CONTEXT, re.I, True),
    # --pgren 锚点是拉丁（after glow / PV / ribbon / Chloe），带 re.I
    ("_PGR_EN_CONTEXT_COMPILED", PGR_EN_CONTEXT, re.I, True),
    # --ssv 锚点是拉丁（Nikke / pulse / burn / limit break），带 re.I
    ("_SSV_CONTEXT_COMPILED", SSV_CONTEXT, re.I, True),
    # --tga26 锚点是英文 ASR（Cairn/Onimusha/Marathon/Saros），带 re.I
    ("_TGA_CONTEXT_COMPILED", TGA_CONTEXT, re.I, True),
    # --arcak 锚点是英文 ASR（doctor/Originium/chart/Renegade），带 re.I
    ("_ARCAK_CONTEXT_COMPILED", ARCAK_CONTEXT, re.I, True),
    ("_WWM_CONTEXT_COMPILED", WWM_CONTEXT, re.I, True),
    ("_GFL2_CONTEXT_COMPILED", GFL2_CONTEXT, re.I, True),
    ("_ENDFIELD_KO_CONTEXT_COMPILED", ENDFIELD_KO_CONTEXT, 0, False),
    ("_ENDFIELD_BI_CONTEXT_COMPILED", ENDFIELD_BI_CONTEXT, re.I, False),
    ("_MORIMENS_CONTEXT_COMPILED", MORIMENS_CONTEXT, re.I, True),
    # --too-many-gacha 锚点是英文 ASR（gacha / Genchin / Wuthering Waves），带 re.I
    ("_TOO_MANY_GACHA_CONTEXT_COMPILED", TOO_MANY_GACHA_CONTEXT, re.I, True),
    # --gacha-f2p 锚点是英文 ASR（Hankai Starwell / NTE / Endfield），带 re.I
    ("_GACHA_F2P_CONTEXT_COMPILED", GACHA_F2P_CONTEXT, re.I, True),
    # --pgr7 锚点是英文 ASR（Chaos / Sapphire / Church of Machina），带 re.I
    ("_PGR7_CONTEXT_COMPILED", PGR7_CONTEXT, re.I, True),
    # --silverpalace 锚点是韩语原文（루나가문/원탑/LS 말/롬/감독관），不带 re.I
    ("_SILVER_PALACE_KO_CONTEXT_COMPILED", SILVER_PALACE_KO_CONTEXT, 0, False),
]

# 初始构建（import 时一次；_register_entities 后再由 _rebuild_context_caches 原地重建）
for _name, _tbl, _flags, _filt in _CTX_COMPILE_SPEC:
    globals()[_name] = _compile_ctx(_tbl, _flags, _filt)

_EXCLUDE_COMPILED = {w: (right, [re.compile(rx, re.I) for rx in rxs])
                     for w, (right, rxs) in EXCLUDE_CONTEXT.items()}

# P2-2 派生缓存代次：ctx 表被原地重建（kb-sync 注入）时自增，mention._CTX_INDEX_CACHE
#   等派生索引据此判失效。拍平后为顶层全局，包模式由 mention 读 state._CACHE_GEN。
_CACHE_GEN = 0


def _ctx_compiled_by_table():
    """语境表名 → 预编译缓存（P2-1）。

    engine 原先手写了一张 28 项字典来把注册表 ctx 名映射到缓存对象：漏登记一个表名
    就静默 `.get() or []`，整片语境层无声失效（无告警、无回归）。改为从
    _CTX_COMPILE_SPEC 派生（规格表是唯一真源），并由 _check_ctx_slots 在 import 期
    校验「注册表声明的每个 ctx 槽都有缓存」。
    """
    by_obj = {id(t): n for n, t in CTX_TABLES.items()}
    return {by_obj[id(_tbl)]: globals()[_cache]
            for _cache, _tbl, _flags, _filt in _CTX_COMPILE_SPEC
            if id(_tbl) in by_obj}


_CTX_COMPILED_BY_TABLE = _ctx_compiled_by_table()


def _check_ctx_slots():
    """P2-1 守卫：注册表每条声明的 ctx 槽必须有预编译缓存（否则语境层静默失效）。"""
    for _m, _e in MODE_REGISTRY.items():
        _c = _e.get("ctx")
        if _c and _c not in _CTX_COMPILED_BY_TABLE:
            raise SystemExit(
                f"MODE_REGISTRY[{_m!r}].ctx={_c!r} 无预编译缓存"
                f"（_CTX_COMPILE_SPEC 漏登记，语境层会静默返回空表）")


_check_ctx_slots()



def _register_entities(entities=ENTITIES):
    """把 ENTITIES 投影进扁平表，并重建正则缓存（import 时执行一次）。

    幂等：变体键已存在且目标一致 -> 跳过；目标不一致 -> 报错（新旧知识冲突）。
    """
    for e in entities:
        for m in e.modes:
            tname = _MODE_TERM_TABLE.get(m)
            if tname and e.variants:
                tbl = TABLES[tname]
                for v in e.variants:
                    if v in tbl and tbl[v] != e.canonical:
                        raise SystemExit(
                            f"ENTITIES 注册冲突：变体 {v!r} 在 {tname} 已映射 "
                            f"{tbl[v]!r}，实体要求 {e.canonical!r}")
                    tbl.setdefault(v, e.canonical)
            cname = _MODE_CTX_TABLE.get(m)
            if cname and e.ctx:
                lst = CTX_TABLES[cname]
                for rx, wrong in e.ctx:
                    if not any(r == rx and w == wrong and rt == e.canonical
                               for r, w, rt in lst):
                        lst.append((rx, wrong, e.canonical))
        if e.exclude:
            exc = EXCLUDE_CONTEXT
            for v in e.variants:
                if v in exc:
                    right, rxs = exc[v]
                    exc[v] = (right, tuple(rxs) + tuple(
                        r for r in e.exclude if r not in rxs))
                else:
                    exc[v] = (e.canonical, tuple(e.exclude))



def _rebuild_context_caches():
    """实体注册可能追加 CONTEXT/EXCLUDE 条目，重建各预编译缓存。

    缓存必须原地更新：engine/其他模块在 import 时已持有这些 list/dict 的引用，
    重新绑定会让 kb-sync 运行期注入静默失效。规格表驱动：新增缓存只要进
    _CTX_COMPILE_SPEC 即自动纳入构建与重建（消除「漏重建静默失效」事故类）。

    每次重建自增 _CACHE_GEN：mention 的 ctx AC 索引等派生缓存据此判失效（P2-2）。
    """
    global _CACHE_GEN
    _CACHE_GEN += 1
    for _name, _tbl, _flags, _filt in _CTX_COMPILE_SPEC:
        globals()[_name][:] = _compile_ctx(_tbl, _flags, _filt)
    _CTX_COMPILED_BY_TABLE.clear()
    _CTX_COMPILED_BY_TABLE.update(_ctx_compiled_by_table())
    _EXCLUDE_COMPILED.clear()
    _EXCLUDE_COMPILED.update(
        {w: (right, [re.compile(rx, re.I) for rx in rxs])
         for w, (right, rxs) in EXCLUDE_CONTEXT.items()})



_register_entities()

_rebuild_context_caches()

