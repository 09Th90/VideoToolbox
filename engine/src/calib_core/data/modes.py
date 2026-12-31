# -*- coding: utf-8 -*-
"""术语/实体数据表

源：subtitle_calib_merged.py L2797-L7340 @ 97d7d463（2026-10-24 冻结快照）
"""
import io
import os
import re
import shutil
import sys
import unicodedata

# 片源自动识别特征词（P2-1 markers 字段 / P2-5 detect 打分表共用同一份数据，
#   不再由 modes.py 与 engine.py 各自引用 ENDFIELD_AUTO_MARKERS 常数）。
from .endfield import ENDFIELD_AUTO_MARKERS


# =============================================================
# 2. 韩语原声片源资产（原 calib_input_ko_out.py）
#    鸣潮官方韩文译名参见《鸣潮_故事相关专有名词中英日韩对照.md》韩语列
#    （如 残象=잔상、今州=금주、瑝珑=황룡），校准韩语片源新对照时先查该表。
# =============================================================

KO_INFO = {
    "src": r"g:\SOLO工作\input_ko_out.srt",
    "dst": r"g:\SOLO工作\input_ko_out_calib\input_ko_out_已校准.srt",
}


# 2.2 二次元手游 OST 理想型世界杯（韩语原声·综合手游节目）片源资产
# 2026-09-01 沉淀：跨段统一 妮姬/胜利女神->NIKKE、禅心在世->绝区零、蓝档案->蔚蓝档案，
#   以及主播常规口癖/机翻误词。该片源覆盖 崩坏/原神/明日方舟/绝区零/NIKKE/蔚蓝档案/
#   女神异闻录/Limbus/反转移期/国王突袭/歧路旅人 等综合游戏，勿与 KO_TERMS(鸣潮)混用。
# 用法：python subtitle_calib_merged.py <input.srt> --wwoc --out out.srt --report diff.md
WWOC_INFO = {
    "src": r"g:\SOLO工作\ost_worldcup_calib\input.srt",
    "dst": r"g:\SOLO工作\ost_worldcup_calib\calibrated.srt",
}


# =============================================================
# 3. 终末地（Arknights: Endfield）片源资产（原 calibrate_srt.py）
# =============================================================

ENDO_INFO = {
    "src": r"c:\Users\LENOVO\.trae-cn\attachments\6a8e517006175886fb7bf086\1c9fb9b8-cba8-4629-9055-d1cad976d527_efc96848-b18d-4832-8392-806dd67fe7ad_videoplayback (3).srt",
    "dst": r"g:\SOLO工作\videoplayback(3)_已校准.srt",
}

# 2026-11-29 《2027 终末回响-镌宇留声》先导预告韩语反应片（239 cue）
# 用法：python subtitle_calib_merged.py --endoechoes
#   版式 first_zh（中上韩下），规则层 ENDFIELD_KO_TERMS + ENDFIELD_KO_CONTEXT，
#   侧车 239 条人工终稿命中即整行覆盖（不叠加术语表）。
ENDFIELD_ECHOES_INFO = {
    "src": r"D:\原片\[엔드필드] 음악회 티저 떴다!「2027 종말의 메아리 우주에 새긴 소리」감상\【字幕】[엔드필드] 음악회 티저 떴다!「2027 종말의 메아리 우주에 새긴 소리」감상.ko-微软翻译.srt",
    "dst": r"D:\原片\[엔드필드] 음악회 티저 떴다!「2027 종말의 메아리 우주에 새긴 소리」감상\【字幕】[엔드필드] 음악회 티저 떴다!「2027 종말의 메아리 우주에 새긴 소리」감상.ko-微软翻译_精校_v2.srt",
}
ENDFIELD_ECHOES_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\endfield_echoes_ko_zh.tsv"

# 2026-12-07 《重返未来：1999》音乐会「众声漫游夜」韩语反应片（1099 cue，二校终稿）
#   版式 first_zh（中上韩下），规则层 REVERSE1999_TERMS；侧车 1099 条人工终稿命中即整行覆盖。
#   用法：python subtitle_calib_merged.py --reverse1999
REVERSE1999_INFO = {
    "src": r"D:\原片\[리버스1999] 음악회 같이 보기 - 콘서트 [뭇소리가 거니는 밤] 공식 VOD 공개\[리버스1999] 음악회 같이 보기 - 콘서트 [뭇소리가 거니는 밤] 공식 VOD 공개.ko.zh.srt",
    "dst": r"D:\原片\[리버스1999] 음악회 같이 보기 - 콘서트 [뭇소리가 거니는 밤] 공식 VOD 공개\[리버스1999] 음악회 같이 보기 - 콘서트 [뭇소리가 거니는 밤] 공식 VOD 공개.ko.zh_calibrated.srt",
}
REVERSE1999_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\reverse1999_concert_zh.tsv"


# 2026-12-07 终末地 1.4「向渊行」Lady Si / Alleikhreos Boss Themes reaction
#   （480 cue，Jesse/Auditorium，中上英下；一校全片重译 + 二校 12 处中文名词/上下文修订
#     + #192 英文 ASR 1 处订正）
# 用法：python subtitle_calib_merged.py --endosi
#   版式 first_zh；规则层 ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT；
#   侧车 480 条逐 cue 终稿（「中文\n英文」双行式），命中即整行覆盖，复跑与终稿逐字节一致。
#   官方依据：终末地干员「祀」EP《花祀时》（Graceful Dance，铁痕电台-MSR/Hyunmin Cho/seibin）、
#     《向渊行》OST 曲目 23–27（Adelphoclast / Acheron / Abyssus, Abyssum, Invocat /
#     Reaper / Amaranthus Caudatus）、1.4 剧情台词
#     （Why disown us, the hearth of your own. / My Maker is only deceived by her.）。
ENDO_SI_INFO = {
    "src": r"D:\原片\Arknights Endfield - Lady Si Alleikhreos Boss Themes Reacting To Video Game Musi\Arknights： Endfield - Lady Si ⧸ Alleikhreos Boss Themes ｜ Reacting To Video Game Music!.zh.srt",
    "dst": r"D:\原片\Arknights Endfield - Lady Si Alleikhreos Boss Themes Reacting To Video Game Musi\Arknights： Endfield - Lady Si ⧸ Alleikhreos Boss Themes ｜ Reacting To Video Game Music!.zh_calibrated_v2.srt",
}
ENDO_SI_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\endo_si_alleikhreos_bi_override.tsv"


# 2026-12-08 《More Developers Should Learn From Endfield》英文评述片（296 cue，中上英下）
#   用法：python subtitle_calib_merged.py --endo-moredev
#   版式 first_zh；规则层 ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT；
#   侧车 296 条逐 cue 终稿，命中即整行覆盖，复跑与终稿逐字节一致。
#   官方依据：终末地官网 news/6094（影拓丰碑）、news/7201（6星干员/120次寻访）、
#     《鸣潮》声骸、《原神》圣遗物。
ENDO_MOREDEV_INFO = {
    "src": r"D:\原片\More Developers Should Learn From Endfield\More Developers Should Learn From Endfield_en.zh.srt",
    "dst": r"D:\原片\More Developers Should Learn From Endfield\More Developers Should Learn From Endfield_en.zh_calibrated.srt",
}
ENDO_MOREDEV_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\endfield_moredev_296_override.tsv"


# 2026-12-26 kukkikaze《A Bigger, Unfiltered Pre-2.0 Q&A Discussion | Arknights: Endfield》
#   终末地 2.0 前瞻问答英文 reaction（1985 cue，中上英下；二校→三校净改 237 条中文行）
# 用法：python subtitle_calib_merged.py --endoqa
#   版式 first_zh；规则层 ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT；
#   侧车 1985 条逐 cue 中文终稿整行覆盖（单行式，只覆盖中文行），复跑与终稿逐字节一致。
#   官方依据：终末地干员 1.7 官方名录（骏卫/黎风/别礼/艾尔黛拉/余烬/小刻/洛茜/诀/汤汤/梨诺/
#     明河/祀/提弗洛斯/华法琳/梅斯/南奇/米米诺/弭弗/卡契尔/秋栗/狼卫/M3）、
#     影拓丰碑/战争回响/破碎协议/暗影协议/密境行者/地理寻图/四号谷地/武陵/罗德岛；
#     《明日方舟》卫戍协议/集成战略/生息演算/危机合约/《无限大》。
#   本片关键修正：#679-687/#829-890/#1785-1824 重复与错位重排去重；#120-126 等 20+ 处
#     ASR 残名回正；#94/#101 重聚者→再旅者；#252/#272/#274/#277 要塞→卫戍协议。
ENDO_QA_INFO = {
    "src": r"D:\原片\A Bigger, Unfiltered Pre-2.0 Q&A Discussion Arknights Endfield\【二校】A Bigger, Unfiltered Pre-2.0 Q&A Discussion _ Arknights_ Endfield.srt",
    "dst": r"D:\原片\A Bigger, Unfiltered Pre-2.0 Q&A Discussion Arknights Endfield\【三校】A Bigger, Unfiltered Pre-2.0 Q&A Discussion _ Arknights_ Endfield.srt",
}
ENDO_QA_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\endo_qa_1985_override.tsv"


# 2026-12-06 终末地 1.7「穿越甚大蘑境与你相逢」《菌权永铸》OST reaction（66 cue，Roguenjosh Plays）
# 用法：python subtitle_calib_merged.py --endo17
#   版式 bilingual「英上中下」——--mode endo-bi 是 first_zh（中上英下），本片顺序相反，
#   故注册 endo-bi-en（同表同 ctx，只换版式）。规则层 ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT；
#   侧车 65 条逐 cue 终稿（#56 中文行仅 "RPG"，与源一致且无中文标点，按纯拉丁行跳过），
#   其中 9 条用「中文\n英文参考行」双行式，把 ASR 残形
#   （Arkhon Knight's Enfield / Fungal Riley / Metal Sky Radio / Dark Star / Rogan and Josh Plays）
#   一并钉成官方写法，复跑与终稿逐字节一致。
ENDO17_INFO = {
    "src": r"D:\原片\Arknights Endfield 1.7 - Fungal Rule Everlasting Reaction\Arknights： Endfield 1.7 - Fungal Rule Everlasting Reaction.en.zh.srt",
    "dst": r"D:\原片\Arknights Endfield 1.7 - Fungal Rule Everlasting Reaction\Arknights： Endfield 1.7 - Fungal Rule Everlasting Reaction.en.zh_calibrated_v2.srt",
}
ENDO17_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\endo17_fungal_rule_bi_override.tsv"


# 2026-12-16 鸣潮 3.8 莉莉角色主题曲《予以明日的花束》作曲家 reaction
#   （192 cue，Everything Fantasy / Cory，中上英下；一校全片校准 + 二校逐句复核）
# 用法：python subtitle_calib_merged.py --lilyep
#   版式 bilingual，规则层 BILINGUAL_TERMS + CONTEXT_MAP；侧车 192 条逐 cue 终稿，
#   每条用「中文\n英文参考行」双行式，把 ASR 误听/专名残形（Wing Waves / Weathering
#   Waves / melatron / Kingdom of Hearts / Cartia / Shawkeeper / Bouquett / fads /
#   sight / help 等）与中文终稿一并钉死，复跑与终稿逐字节一致。
#   官方依据：《鸣潮》3.8 莉莉角色主题曲《予以明日的花束》（A Future Woven from Bouquets）、
#     Lily＝莉莉、Yangyang＝秧秧、Cartethyia＝卡提希娅、Carlotta＝珂莱塔、Shorekeeper＝守岸人、
#     Aemeath＝爱弥斯、Dennia＝达妮娅、Kingdom Hearts＝《王国之心》、
#     The Beatles＝披头士乐队、Mellotron＝梅洛特隆。
LILYEP_INFO = {
    "src": r"D:\原片\Music Composer Reacts - A Future Woven from Bouquets Lily (Wuthering Waves)\Music Composer Reacts - A Future Woven from Bouquets ｜ Lily (Wuthering Waves)_en.zh.srt",
    "dst": r"D:\原片\Music Composer Reacts - A Future Woven from Bouquets Lily (Wuthering Waves)\Music Composer Reacts - A Future Woven from Bouquets ｜ Lily (Wuthering Waves)_en.zh_calibrated_v2.srt",
}
LILYEP_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww_lily_future_bouquets_192_override.tsv"

# 2026-12-24 鸣潮 3.8 莉莉角色 EP《Lily Grace》作曲家 reaction（145 cue，Everything Fantasy / Corey，中上英下）
#   三校以官方中文版本逐句复核：净改 52 条中文行（专名漏校 + 歌词按官方中译回正 + 机翻病句/漏译补齐）。
#   用法：python subtitle_calib_merged.py --lilygrace
#   与 --lilyep 同构：bi 规则层 + 145 条逐 cue 中文终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：《鸣潮》3.8 莉莉角色 EP《Lily Grace》（鸣潮先约电台，作词 Oil Li、演唱 Aurora Sky）
#     网易云音乐官方中英歌词；Wuthering Waves＝《鸣潮》、Lily＝莉莉（全名莉莉·格蕾丝）、Honkai: Star Rail＝《崩坏：星穹铁道》、
#     Everything Fantasy＝频道原名（保留拉丁）、Corey＝主播名（保留拉丁）；曲名官方保留拉丁原名《Lily Grace》。
#   本片关键修正：#2 格蕾丝→《Lily Grace》；#7-9 咆哮之浪→《鸣潮》；#40-46/#50-57/#78-89/#97/#99/#107-108
#     歌词按官方中译逐句回正；#34-36 标点归位、#47-48 语序、#63-64 更像这样、#66 另一件事、#69 补「嗯，」、
#     #70-71 加一大堆混响、#74-77 空灵/一场梦、#124 变化。
LILYGRACE_INFO = {
    "src": r"D:\原片\Music Composer Reacts - Grace Lily (Wuthering Waves)\【二校】Music Composer Reacts - Grace _ Lily (Wuthering Waves).srt",
    "dst": r"D:\原片\Music Composer Reacts - Grace Lily (Wuthering Waves)\【三校】Music Composer Reacts - Grace _ Lily (Wuthering Waves).srt",
}
LILYGRACE_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww_lily_grace_145_override.tsv"

# 2026-12-25 明日方舟 EP《午夜钟敲十三下》作曲家 reaction（197 cue，Everything Fantasy / Corey，中上英下）
#   三校以官方中文版本逐句复核：净改 146 条中文行（专名漏校 + 歌词 ASR 误听按官方英文歌词回正 +
#   机翻病句/漏译补齐 + #159/#160 重复行修复）。
#   用法：python subtitle_calib_merged.py --akthirteen
#   与 --lilygrace 同构：bi 规则层 + 197 条逐 cue 中文终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：塞壬唱片 EP《午夜钟敲十三下》（Thirteen Strikes at Midnight，2026-12-02，PRTS）；
#     歌手 ゆっち（牧野由依）、作词 そうちょう、作曲/编曲 永岛光（INSPION）、监制/制作人/母带 MSR Studio；
#     干员 Morpheus 官方简中=莫菲丝；Arknights=《明日方舟》；Everything Fantasy / Corey 保留拉丁原名。
#   本片关键修正：#1-2/#140 方舟骑士→《明日方舟》；#7 午夜突击→《午夜钟敲十三下》、莫菲丝 EP；
#     #154-156 长岛中/尉尉/溯心→永岛光（INSPION）/ゆっち（牧野由依）/そうちょう；#168 莫菲斯→莫菲丝；
#     #170/#173 服务器口径→国服/国际服；#159-160 重复行修复；歌词段 #30-35/#79-82/#111-114/
#     #117-119/#124-133/#143-146 按官方英文歌词回正；#36-77/#84-107 混音/编曲术语与口播顺句。
AKTHIRTEEN_INFO = {
    "src": r"D:\原片\Music Composer Reacts - Thirteen Strikes at Midnight (Arknights)\【二校】Music Composer Reacts - Thirteen Strikes at Midnight (Arknights).srt",
    "dst": r"D:\原片\Music Composer Reacts - Thirteen Strikes at Midnight (Arknights)\【三校】Music Composer Reacts - Thirteen Strikes at Midnight (Arknights).srt",
}
AKTHIRTEEN_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ak_thirteen_strikes_197_override.tsv"

# 2026-12-16 《실버 팰리스》 1장「잿더미 신데렐라」1편 韩语双语反应片（10,056 cue）
#   用法：python subtitle_calib_merged.py --silverpalace
#   版式 ko_zh（韩语 ASR 在上、中文在下）；规则层 SILVER_PALACE_KO_TERMS +
#   SILVER_PALACE_KO_CONTEXT；侧车 10,056 条逐 cue 终稿命中即整行覆盖。
#   二校修正：#2025–2051 / #3833–3895 语义错位 1 行；#9046 韩文残留「什么음」；
#     罗姆→罗米娅/罗米娅医生、露娜家族→朔那家族、元塔→环塔（展销会）、LS马→液态银马、
#     侦探事务所→数探事务所、监察官→督察、斯凯恩医院→斯基亚医院；
#     #5787/#5810/#6384/#6432/#7800 纯英文行中译；#8822–8826/#8869–8873/#9602–9604 顺句。
#   官方依据：官网/官方微博/wiki（《白银之城》、「焚尽灰姑娘」、朔那家族、环塔展销会、
#     液态银马、数探事务所、雷可司·督察、罗米娅、斯基亚医院）。
SILVER_PALACE_KO_INFO = {
    # 二校以「一校 4 行终稿」为输入基线（原始片源 #501–520 为 3 行缺中文，引擎按零结构改动
    #   原则不增删行；一校已补齐），输出 v2；时间轴/序号/韩语参考行与一校逐行一致。
    "src": r"D:\原片\《실버 팰리스》 시작합니다! · 1장 「잿더미 신데렐라」 1편🍓2026.12.15 월\《실버 팰리스》 시작합니다! · 1장 「잿더미 신데렐라」 1편🍓2026.12.15 월_ko.zh_calibrated.srt",
    "dst": r"D:\原片\《실버 팰리스》 시작합니다! · 1장 「잿더미 신데렐라」 1편🍓2026.12.15 월\《실버 팰리스》 시작합니다! · 1장 「잿더미 신데렐라」 1편🍓2026.12.15 월_ko.zh_calibrated_v2.srt",
}
SILVER_PALACE_KO_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\silver_palace_ko_zh_10056_override.tsv"

# 2026-12-06 明日方舟《Why Does Wlfmster Sound Incredible? (Arknights)》OST reaction
#   （178 cue，Everything Fantasy / Cory Lawrence，英上中下；一校逐句重写 + 二校 9 处文字修订）
# 用法：python subtitle_calib_merged.py --wlfmster
#   版式 bilingual，规则层 BILINGUAL_TERMS + CONTEXT_MAP；侧车 178 条逐 cue 终稿，
#   每条用「中文\n英文参考行」双行式，把 ASR 断词/专名残形（Arkn / Lap land / Syracuse /
#   Wlfmster）与中文终稿一并钉死，复跑与终稿逐字节一致。
#   官方依据：塞壬唱片《叙拉古人 (Original Soundtrack)》第 03 曲「狼之主」；PRTS「扎罗，'狼之主'」。
WLFMSTER_INFO = {
    "src": r"D:\原片\Why Does Wlfmster Sound Incredible (Arknights)\Why Does Wlfmster Sound Incredible？ (Arknights).zh.srt",
    "dst": r"D:\原片\Why Does Wlfmster Sound Incredible (Arknights)\Why Does Wlfmster Sound Incredible？ (Arknights).zh_calibrated_v2.srt",
}
WLFMSTER_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\wlfmster_arknights_bi_override.tsv"

# 2026-12-06 《Morimens Is Genuinely One Of The Best Gacha Games》英文测评片（841 cue）
#   英上中下双语（中文在上、英文参考行在下）；一校逐句重译 + 二校 5 处衔接修订。
#   用法：python subtitle_calib_merged.py --morimens
#   规则层 MORIMENS_TERMS + MORIMENS_CONTEXT；侧车 841 条逐 cue 中文终稿，
#   命中即整行覆盖，复跑与终稿逐字节一致（英文参考行/时间轴零改动）。
MORIMENS_INFO = {
    "src": r"D:\原片\Morimens Is Genuinely One Of The Best Gacha Games\Morimens Is Genuinely One Of The Best Gacha Games_en.zh.srt",
    "dst": r"D:\原片\Morimens Is Genuinely One Of The Best Gacha Games\Morimens Is Genuinely One Of The Best Gacha Games_en.zh_calibrated.srt",
}
MORIMENS_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\morimens_en_zh_override.tsv"


# 2026-12-07 K/DA《VILLAIN》英文 reaction 二次校准（218 cue，中文上/英文 ASR 下）
#   用法：python subtitle_calib_merged.py --kda-villain
#   版式 first_zh（中上英下），规则层 REACT_TERMS + REACT_CONTEXT；
#   侧车 218 条逐 cue 中文终稿命中即覆盖中文行（时间轴/序号/英文参考行零改动）。
#   官方依据：K/DA 官方写法（非 KDA）、伊芙琳、麦迪逊·比尔、金·佩特拉斯、
#     《FIRESTARTER（燃）》；VILLAIN 官方中文物料保留英文标题，首次出现加注“（反派）”。
KDA_VILLAIN_INFO = {
    "src": r"D:\原片\Can't Believe I Was Missing Out on This INSANE Music KDA Villain\Can't Believe I Was Missing Out on This INSANE Music ｜ KDA Villain_en.zh_calibrated.srt",
    "dst": r"D:\原片\Can't Believe I Was Missing Out on This INSANE Music KDA Villain\Can't Believe I Was Missing Out on This INSANE Music ｜ KDA Villain_en.zh_calibrated_v2.srt",
}
KDA_VILLAIN_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\kda_villain_218_override.tsv"


# 3.2 战双帕弥什（PGR）音乐会片源 —— 侧车整行覆盖模式
# 用法：python subtitle_calib_merged.py --pgr （不带文件）一键重跑；
#       或 python subtitle_calib_merged.py <PGR输入.srt> --pgr --out 输出.srt --report diff.md
PGR_INFO = {
    "src": r"g:\SOLO工作\pgr_rhythm_rough\input.srt",
    "dst": r"g:\SOLO工作\pgr_rhythm_rough\PGR_OneHeartOneHertz_calibrated.srt",
}

PGR_OVERRIDES_SRC = r"g:\SOLO工作\pgr_rhythm_rough\pgr_overrides.tsv"   # 序号<TAB>校准后中文


# 3.2b 战双帕弥什·七周年剧情回顾（PGR 7th Anniversary Lore Recap，410 cue，中上英下）
#   用法：python subtitle_calib_merged.py --pgr7
#   版式 first_zh；规则层 PGR7_TERMS + PGR7_CONTEXT；
#   侧车 410 条逐 cue 终稿，命中即整行覆盖（不叠加术语表），复跑与终稿逐字节一致。
#   一校：410 条中文逐句重写（原理由英 ASR 机翻）；二校：按 ASR 分句边界重排 18 行
#   （#15/#16、#29-31、#41-44、#45、#146/#147、#169/#170、#212、#298、#371/#372），净改 18 条；
#   序号/时间轴/英文参考行（2050 行块式，CRLF 无 BOM）零改动。
PGR7_INFO = {
    "src": r"D:\原片\PGR 7th Anniversary Lore Recap\PGR 7th Anniversary Lore Recap_en.zh.srt",
    "dst": r"D:\原片\PGR 7th Anniversary Lore Recap\PGR 7th Anniversary Lore Recap_en.zh_calibrated_v2.srt",
}
PGR7_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\pgr_7th_lore_410_override.tsv"


# 3.3 鸣潮 3.8 主线「予以明日的花束」莉莉实况片 —— 双语逐 cue 侧车整行覆盖
# 用法：python subtitle_calib_merged.py --wuwa38
#   等价于 <src> --mode bi --bi-override <sidecar>：规则先跑，侧车命中即整行覆盖（不叠加术语表）。
#   侧车只收「规则层改不出来」的逐句改动（官方名/上下文润色），规则层负责可泛化错形。
WW38_INFO = {
    "src": r"D:\原片\I Cried So Much... Wuthering Waves 3.8 Main Story Playthrough\【字幕】I Cried So Much... Wuthering Waves 3.8 Main Story Playthrough-微软翻译.srt",
    "dst": r"D:\原片\I Cried So Much... Wuthering Waves 3.8 Main Story Playthrough\【字幕】I Cried So Much... Wuthering Waves 3.8 Main Story Playthrough-微软翻译_校准_v2.srt",
}
WW38_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38_lily_main_bi_override.tsv"

# 2026-11-19 鸣潮 3.8 主线「予以明日的花束」终章 EmiMatcha Reaction 片（2534 cue）二次校准
# 用法：python subtitle_calib_merged.py --wuwa38h
#   与 --wuwa38 同构（bi 规则 + 逐 cue 侧车整行覆盖），区别是侧车覆盖时**保留原行 >> 前缀形态**，
#   避免本片 481 条旁白/画外音前缀被覆盖抹掉（engine.bi_override_preserve）。
WW38H_INFO = {
    "src": r"D:\原片\A HAPPY ENDING ! 3.8 Lily Main Story Quest FINALE REACTION Wuthering Waves\【字幕】A HAPPY ENDING？! 3.8 Lily Main Story Quest FINALE REACTION ｜ Wuthering Waves.en-微软翻译.srt",
    "dst": r"D:\原片\A HAPPY ENDING ! 3.8 Lily Main Story Quest FINALE REACTION Wuthering Waves\【校准v2】A HAPPY ENDING？! 3.8 Lily Main Story Quest FINALE REACTION ｜ Wuthering Waves.zh-CN.srt",
}
WW38H_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38h_lily_happy_ending_bi_override.tsv"

# 2026-11-25 鸣潮 3.8 第四章第五幕「予以明日的花束」莉莉线 韩语直播生肉（8934 cue）
# 用法：python subtitle_calib_merged.py --wuwa38lilyko
#   版式 ko_zh（韩语 ASR 在上、中文在下，CRLF 无 BOM），走 ko_override 逐 cue 整行覆盖；
#   侧车收全片 8934 条人工终稿，命中即用、不叠加 KO_TERMS（终稿含刻意保留的口语断句）。
#   二校口径（库街区该幕剧情全文 + 3.8 版本页）：카산드라=卡瓦莎、제도 다이아=杰凯德、
#     골드러너=淘金客、제오구역=第五战区、마음의 영역=心之集域、스타토치=星炬学院。
WW38LILY_KO_INFO = {
    "src": r"D:\原片\[2026.11.20] 역대급 또대급 고점 명조 3.8 4장 5막 릴리 스토리 + 가챠\[2026.11.20] 역대급 또대급 고점 ｜ 명조 3.8 4장 5막 릴리 스토리 + 가챠.ko-orig.zh.srt",
    "dst": r"D:\原片\[2026.11.20] 역대급 또대급 고점 명조 3.8 4장 5막 릴리 스토리 + 가챠\[2026.11.20] 역대급 또대급 고점 ｜ 명조 3.8 4장 5막 릴리 스토리 + 가챠.ko-orig.zh.calibrated.srt",
}
WW38LILY_KO_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38lily_ko_zh.tsv"

# 2026-12-08 鸣潮 3.8 四章五幕「予以明日的花束」利亚姆捉迷藏段 韩语 reaction 短片（202 cue）
#   用法：python subtitle_calib_merged.py --wuwa38ly
#   片源版式与上一条相反：**中文在上、韩语 ASR 在下**（202/202 例，无倒置），CRLF 无 BOM；
#   #199 原文件只有 3 行（缺中文行＝漏译），一校补「真是的……」后全片 202 条各 4 行。
#   一校按库街区该幕剧情全文逐句重译 168 条中文；二校分两段（1–101 / 102–202）逐句复核，净改 2 条：
#     #63「死了都没能把捉迷藏结束掉」→「就算死了，也没能结束这场捉迷藏」（补「就算…也」让步）；
#     #87 与 #89 语义重复的「我不想继续这场游戏了」→「我做不到」（ASR 뭐하려고，原文该句只出现一次）。
#   官方口径（库街区 wiki.kurobbs.com/mc/item/1568615037664010240）：
#     승무원형/승원이형=乘务员哥哥、숨박꼭질=捉迷藏、제복=制服（街上穿制服的人）、
#     참치김밥=金枪鱼紫菜包饭、땡초=辣椒、방랑자=漂泊者、리암=利亚姆、릴리=莉莉；
#     #138 어머니쇼 为主播口播「妈妈秀」、#16/#198/#199 为 ASR 碎片，按语气处理不入规则表。
WUWA38LY_CONTEXT = [
    # —— 승무원형/승원이형：第五节车厢「乘务员哥哥」，谷翻出 乘员类型/承元/乘务员 ——
    (r"승무원형|승원이형|승무원", "乘员类型", "乘务员哥哥"),
    (r"승무원형|승원이형|승무원", "乘务员类型", "乘务员哥哥"),
    (r"승무원형|승원이형|승무원", "承元", "乘务员哥哥"),
    (r"승무원형|승원이형|승무원", "乘务员", "乘务员哥哥"),
    # —— 숨박꼭질（捉迷藏）：ASR 常咬成 순박꼭질/숨박꼭지，谷翻出 采蜜瓜/水果 ——
    (r"숨박꼭질|순박꼭질|순박꼭지|숨박꼭지", "采蜜瓜", "捉迷藏"),
    (r"숨박꼭질|순박꼭질|순박꼭지|숨박꼭지", "水果", "捉迷藏"),
    # —— 제복（制服）：ASR 与 제국（帝国）同音，谷翻整句作「帝国服饰」 ——
    (r"제복", "帝国服饰", "制服"),
    (r"제복", "帝国", "制服"),
    # —— 어머니쇼（妈妈秀）：主播吐槽，字面「母亲秀」 ——
    (r"어머니쇼|어머니\s?쇼", "母亲秀", "妈妈秀"),
    # —— 하모니카（口琴）：偶作「口风琴」 ——
    (r"하모니카", "口风琴", "口琴"),
    # —— 땡초（辣椒，方言）：字面留「唐椒」 ——
    (r"땡초", "唐椒", "辣椒"),
]
WUWA38LY_INFO = {
    "src": r"D:\原片\리암한테 폭행당하기ㅣ명조 3.8 릴리 스토리 반응 wuwa 3.8 Lily reaction\리암한테 폭행당하기ㅣ명조 3.8 릴리 스토리 반응 wuwa 3.8 Lily reaction_ko.zh.srt",
    "dst": r"D:\原片\리암한테 폭행당하기ㅣ명조 3.8 릴리 스토리 반응 wuwa 3.8 Lily reaction\리암한테 폭행당하기ㅣ명조 3.8 릴리 스토리 반응 wuwa 3.8 Lily reaction_ko.zh_calibrated_v2.srt",
}
WUWA38LY_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38ly_ko_zh.tsv"

# 2026-12-09 鸣潮 3.8 主题曲《予以明日的花束》指弹翻弹（VeryNize，95 cue，中文在上／英文 ASR 在下）
#   用法：python subtitle_calib_merged.py --bqt
#   与 --wuwa38 同构（bi 规则层 + 逐 cue 侧车整行覆盖）；侧车收全片 95 条中文终稿。
#   片型：指弹吉他翻弹，原曲人声不在音轨；25–95 条歌词系 ASR 依原曲记忆生成，
#     按官方歌词本（QQ音乐《梦中花》曲目 01，作词 hellokiki/lzq、演唱 Moon Jelly）逐句对齐，
#     只改文字、不增删 cue，时间轴/序号/英文参考行零改动。
#   官方口径：a bouquet for tomorrow＝《予以明日的花束》、Lily＝莉莉（莉莉·格蕾丝）、
#     perfumer＝调香师、psychotherapist＝心理疗愈师（官中职业名，非「心理治疗师」）、
#     shore＝彼岸（原片中文行直留拉丁 Shore 属漏译）。
#   二校按 1–24／25–64／65–95 三段逐句复核，净改 6 条（#26 去顿号、#53 补「为你」、
#     #82-84 重排「就此到来——你一直都是」、#91 标记前置）。
BQT_INFO = {
    "src": r"D:\原片\A Song for Lily - A Bouquet for Tomorrow - Acoustic Guitar Cover\A Song for Lily - A Bouquet for Tomorrow - Acoustic Guitar Cover_en.zh.srt",
    "dst": r"D:\原片\A Song for Lily - A Bouquet for Tomorrow - Acoustic Guitar Cover\A Song for Lily - A Bouquet for Tomorrow - Acoustic Guitar Cover_en.zh_calibrated.srt",
}
BQT_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww_bqt_song_95_override.tsv"

# 2026-11-26 鸣潮 3.8 第四章第五幕「予以明日的花束」Streamers Reaction 英中双语片（628 cue）
# 用法：python subtitle_calib_merged.py --wuwa38s
#   与 --wuwa38 同构（bi 规则 + 逐 cue 侧车整行覆盖）；侧车收全片 628 条人工终稿。
#   二校口径（库街区该幕剧情全文）：Rover=漂泊者、Resonator Forces=共鸣者军队、
#     Federated Cities=联邦城、Somnoire/Somnium=心之集域、Mr. Grimm=格姆先生、
#     Cassandra=卡瓦莎、Herman=赫利曼、Meta/Meto=梅塔、Blin=卜灵、Siggy=西格莉卡、
#     Miss Dora=这扇门、Madam Servant=乘务员哥哥、Federica girl=联邦人、Day 728=第727天。
WW38S_INFO = {
    "src": r"D:\原片\Streamers Reaction To The Lily Arc\【字幕】Streamers Reaction To The Lily Arc.en-谷歌翻译.srt",
    "dst": r"D:\原片\Streamers Reaction To The Lily Arc\【字幕】Streamers Reaction To The Lily Arc.zh-CN校准_v2.srt",
}
WW38S_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38s_streamers_lily_arc_bi_override.tsv"

# 2026-12-02 鸣潮 3.8 莉莉展示 PV 主题曲《花与生命之咏》reaction 片（221 cue，英文 ASR + 谷翻双语）
# 用法：python subtitle_calib_merged.py --wuwa38lb
#   与 --wuwa38s 同构（bi 规则 + 逐 cue 侧车整行覆盖）；侧车收全片 221 条人工终稿（含 >> 前缀）。
#   二校口径（官方页/曲目页）：Where Life Blooms＝《花与生命之咏》、
#     Ode to the Nameless Martyr＝《致以无名的抗争者》、Homecoming Star from the Unbound＝《自无垠处归航之星》、
#     Jinzhou＝今州、Jinhsi＝今汐、Sentinel Jué＝岁主「角」、Ragunna＝拉古那、Septimont＝七丘、
#     Cartethyia＝卡提希娅、Lupa＝露帕、Elena Borroni＝埃琳娜·博罗尼、作曲署名 沐可Linda；
#     motif 统一「动机」（禁「主题动机」，否则 motif 规则叠成「动机动机」）。
#   2026-12-06 三校（用户口径“二次校准”）：221 条分 1–80/81–160/161–221 三段逐句复核，
#     净改 3 条文字（#8/#91 曲名补「以」、#50 官词补主语「花」）；#30 中文行补回 >> 标记，
#     与机翻源/英文行对齐；侧车同步 221 条，--wuwa38lb 复跑与终稿逐字节一致（22517 B）。
WW38LB_INFO = {
    "src": r"D:\原片\How is Lily's Theme This GOOD (Wuthering Waves - Where Life Blooms)\【字幕】How_is_Lilys_Theme_This_GOOD_Wuthering_Waves_-_Where_Life_Blooms_en_auto-谷歌翻译.srt",
    "dst": r"D:\原片\How is Lily's Theme This GOOD (Wuthering Waves - Where Life Blooms)\【校准】How_is_Lilys_Theme_This_GOOD_Wuthering_Waves_-_Where_Life_Blooms_en_auto.srt",
}
WW38LB_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38lb_life_blooms_bi_override.tsv"

# 2026-12-04 库洛新作《不完全燃烧》（Burn Nor Blaze）首曝 reaction 片（155 cue，英文 ASR + 谷翻双语）
# 用法：python subtitle_calib_merged.py --bnb
#   与 --wuwa38lb 同构（bi 规则 + 逐 cue 侧车整行覆盖）；一校逐句重写 145 条中文行，
#   二校逐句复核 155 条后再净改 7 行（#1/#2 语序、#33 钢炼全称、#44 补「也」、
#   #63 in a lot of ways、#65 补「设计」、#93 去重「首领」）。
#   官方依据：官网 bnb.kurogames.com / burnnorblaze.kurogames.com、官方四语 PV 标题、
#     首曝通稿与媒体报道（燃烧者、无名/罔理/薇薇利亚/塔罗斯、歼灭/压制/协力）。
#   核心判例：Burn Nor Blaze＝《不完全燃烧》；First Trailer: The Bythos Blast＝首曝PV《原爆点》；
#     Concept Trailer: The Exusti＝概念CG《焦壳》；Ignitus＝燃烧者；Project NAMI＝代号 NAMI 项目；
#     Kuro Games＝库洛游戏；PGR＝《战双帕弥什》；Wuthering Waves＝《鸣潮》；
#     Granblue Fantasy: Relink＝《碧蓝幻想：Relink》；Susanoo/FFXIV＝须佐之男/《最终幻想14》。
BNB_INFO = {
    "src": r"D:\原片\MMO-LITE CO-COP NO GACHA Burn Nor Blaze Reaction\MMO-LITE？ CO-COP？ NO GACHA？ ｜｜ Burn Nor Blaze Reaction.zh.srt",
    "dst": r"D:\原片\MMO-LITE CO-COP NO GACHA Burn Nor Blaze Reaction\MMO-LITE？ CO-COP？ NO GACHA？ ｜｜ Burn Nor Blaze Reaction.zh_calibrated_v2.srt",
}
BNB_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\bnb_burn_nor_blaze_bi_override.tsv"

# 2026-12-06 同作英文 reaction 完整片（291 cue，英文 ASR 在上、机翻中文在下）
# 用法：python subtitle_calib_merged.py --bnb2
#   与 --bnb 同构（bi 规则 + 逐 cue 侧车整行覆盖）。本片不是 155 cue 的首曝 reaction，
#   而是另一支英文 reaction（THIS GACHA COMPANY TEASED A REAL GAME），故单列片源 + 侧车。
#   一校 291 条中文逐句重写；二校逐句复核，净改 19 条：
#     #16 默认它就是抽卡游戏；#59/#60 「本身就放弃了角色抽卡系统的游戏」断句；
#     #71 某种战术技能（原「战术用途」）；#100 去重复「目前」；
#     #105/#106 PlayStation 5 移行；#121 「并能在某种程度上」；
#     #160/#163 BOSS→Boss；#171/#228 碧蓝幻想Relink（官方中文无空格）；
#     #175 《Relink》→《碧蓝幻想Relink》；#197/#198 荧光存入（原「银行」非官方）；
#     #221 有时才会显示；#253 众所周知；#274/#275 去重复「上次」。
#   核心判例：Burn Nor Blaze＝《不完全燃烧》；Ignitus＝燃烧者；歼灭/压制/协力；
#     无名/罔理/薇薇利亚/塔罗斯；Geniemon＝魔灵；Duet Night Abyss＝《二重螺旋》；
#     Etheria: Restart＝《伊瑟》；Granblue Fantasy: Relink＝《碧蓝幻想Relink》；
#     Elden Ring Nightreign＝《艾尔登法环 黑夜君临》；Gambit＝智谋；motes＝荧光。
#   门禁：291 cue；序号/时间轴 0 差异；--bnb2 复跑与终稿逐字节一致。
BNB2_INFO = {
    "src": r"D:\原片\THIS GACHA COMPANY TEASED A REAL GAME\THIS GACHA COMPANY TEASED A REAL GAME....zh.calib.srt",
    "dst": r"D:\原片\THIS GACHA COMPANY TEASED A REAL GAME\THIS GACHA COMPANY TEASED A REAL GAME....zh.calib_calibrated.srt",
}
BNB2_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\bnb2_burn_nor_blaze_291_override.tsv"

# 2026-12-06 同作日语 reaction 完整片（1159 cue，日语 ASR 在上、机翻中文在下）
# 用法：python subtitle_calib_merged.py --bnbja
#   与 --bnb 同构（bi 规则 + 逐 cue 侧车整行覆盖）；一校（v2）67 处中文修订，
#   二校（v3）逐句复核再净改 19 条（#101/#102 补全《艾尔登法环 黑夜君临》、
#   #196 去「之前左右」、#319 4个（或者再多一点）、#390 连通、#498 概念本身、
#   #560 公平条件、#585 本作为 PvE、#589 《怪物猎人》、#603 付费即赢语序、
#   #663/#664 rate/rank 补词义、#741 打击停顿、以及、#795/#797 主语是《源初之结》、
#   #855 这条线、#973 DBD→《黎明杀机》、#1028 按这个标准/砍掉、#1041 对局数量）。
#   核心判例：名帝（メイテイ）＝《鸣潮》；库洛洛＝《全职猎人》角色，非库洛公司；
#     ZZZ＝《绝区零》；DBD＝《黎明杀机》；Ignitus/Igniter＝燃烧者；Ignitis＝燃烧；
#     NAMI/SUN＝两个在研项目代号；燃烧者/罔理/薇薇利亚/塔罗斯、歼灭/压制/协力。
BNB_JA_INFO = {
    "src": r"D:\原片\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？.ja.zh_calibrated.srt",
    "dst": r"D:\原片\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？.ja.zh_calibrated_v3.srt",
}
BNB_JA_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\bnb_ja_burn_nor_blaze_override.tsv"

# 2026-12-06 同作日语 reaction 完整片·重切片版（1300 cue，中文在上、日语在下，CRLF 无 BOM）
# 用法：python subtitle_calib_merged.py --bnbja2
#   与 --bnbja 同构（ref_first 版式 + 逐 cue 侧车整行覆盖）。这一段直播的机翻双语版被重切过一次
#   （.ja.zh(2).srt，1300 cue，句界更细），与旧的 1159 条侧车无法逐条对位，故单列一套片源 + 侧车。
#   一校：1300 条中文逐句重写，不动机翻断句、只换文字（时间轴/日文行零改动）。
#   二校（本轮）：逐句复核净改 41 条，重点是把一校留下的「半句/断句接不上」补齐：
#     #148/#149 细节「没怎么细看」；#254 按定位打；#257/#258「也变得重要起来」；
#     #342/#343 连刀也没有名字；#361 首发 4 个；#386 每个 Boss 不同的机制；#414 开放世界存疑；
#     #437 断句「接着。」；#487「哪个都喜欢」；#536/#539 断句；#731 やし→「吧。」；
#     #784 くる→「来了。」（原误作省略号）；#794 遺物→遗物；#819/#820《怪物猎人》；
#     #824/#838/#971/#978/#1017/#1146/#1206 句尾助词补「吧。/呢。/哦。/啦。」（原为纯标点行）；
#     #827 ヒットストップ→打击停顿；#926 同角色重复；#931「会被硬塞的。」；#936「的话」；
#     #949 Jig→Zig；#1019「希望如此。」；#1052「吧。」；#1116「也是。」；#1153「很想发。」；
#     #1199「实装」；#1202 像《鸣潮》的美兽；#1221 バンバンノア→诺亚砰砰；
#     #1232/#1233 靠游戏性卖；#1263 社交平台推荐；#1275「必须得去。」；#1278 バノブレ→《巴诺布雷》。
#   核心判例（官方中文为准）：不完全燃烧 / 燃烧者 / 无名·罔理·薇薇利亚·塔罗斯 /
#     歼灭·压制·协力 / 无名刀·蝠刃·法杖·拳炮 / 原爆点 / 焦壳 / 燃烧·燃烧者（Ignitus·Igniter）；
#     脅迫者＝胁迫者（克洛罗）、キングイグナイター＝王者伊格奈特（无官中，音译）；
#     バンブレ＝班布雷、バノブレ＝巴诺布雷（口头简称）；遺物＝遗物（《黑夜君临》）；
#     ヒットストップ＝打击停顿；カロン/ほかの視聴者名按音译；クロロ 取音译「克洛罗」——
#     本片是库洛新作 Boss 名，不作《全职猎人》库洛洛（旧 1159 版侧车那套口径不适用）。
#   门禁：1300 cue；序号/时间轴/日文行 0 差异；--bnbja2 复跑与 (2)_calibrated_v2.srt 逐字节一致；
#     verify 需带 --allow-ref（本片有 13 条源中文槽是纯拉丁未译、#949 为拉丁名，会被判别器
#     记到参考侧；日文列另有独立逐字节比对，0 差异）。
BNB_JA2_INFO = {
    "src": r"D:\原片\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？.ja.zh(2).srt",
    "dst": r"D:\原片\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？\【バーン・ノア・ブレイズ】クロゲ新作トレーラー公開だと！？.ja.zh(2)_calibrated_v2.srt",
}
BNB_JA2_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\bnb_ja2_burn_nor_blaze_1300_override.tsv"

# 2026-11-19 鸣潮 3.8「literally broke me」Reaction 完整片（7045 cue）二次校准
# 用法：python subtitle_calib_merged.py --wuwa38b
#   与 --wuwa38h 同构（bi 规则 + 逐 cue 侧车整行覆盖）；侧车收全片终稿（含 >> 前缀），
#   供一键重跑与增量校准时对位。
WW38B_INFO = {
    "src": r"D:\原片\Wuthering Waves 3.8 literally broke me\【字幕】Wuthering Waves 3.8 literally broke me..en-微软翻译.srt",
    "dst": r"D:\原片\Wuthering Waves 3.8 literally broke me\【字幕】Wuthering Waves 3.8 literally broke me..zh-Hans-人工校准_v2.srt",
}
WW38B_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38b_literally_broke_me_bi_override.tsv"

# 3.8 鸣潮 3.8 主线「予以明日的花束」Jadealy 反应片 —— 双语逐 cue 侧车整行覆盖
# 用法：python subtitle_calib_merged.py --wuwa38j
WW38_J_INFO = {
    "src": r"D:\原片\I Lost Count of How Many Times I Cried Wuthering Waves 3.8 Main Quest Reaction\【字幕】I Lost Count of How Many Times I Cried ｜ Wuthering Waves 3.8 Main Quest Reaction.en-谷歌翻译.srt",
    "dst": r"D:\原片\I Lost Count of How Many Times I Cried Wuthering Waves 3.8 Main Quest Reaction\【字幕】I Lost Count of How Many Times I Cried ｜ Wuthering Waves 3.8 Main Quest Reaction.en-谷歌翻译_calibrated.r2.srt",
}
WW38_J_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38_jadealy_main_bi_override.tsv"

# 2026-11-24 鸣潮 3.8/3.7/3.6 混合 reaction《Kuro Games Keeps Traumatizing Gigguk》（620 cue）二次人工校准
# 用法：python subtitle_calib_merged.py --wuwa38g
#   与 --wuwa38b 同构（bi 规则 + 逐 cue 侧车整行覆盖）；侧车收全片终稿（含 >> 前缀，无需 preserve）。
#   本轮官中依据：3.8 联邦城/莉莉医生/调香师、3.7 梦州/心月狐/朝月会/玲珑球/锁暝/岁主、
#   3.4 洛瑟菈；ASR 形修正 Balinaphora→巴利诺拉、Jer/Jouer→角、genuine→真实的。
WW38G_INFO = {
    "src": r"D:\原片\Kuro Games Keeps Traumatizing Gigguk\【字幕】Kuro Games Keeps Traumatizing Gigguk.en-微软翻译.srt",
    "dst": r"D:\原片\Kuro Games Keeps Traumatizing Gigguk\【字幕】Kuro Games Keeps Traumatizing Gigguk.zh-官方名词精校-v2.srt",
}
WW38G_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww38g_traumatizing_gigguk_bi_override.tsv"


# 3.9 鸣潮 4.0 前瞻「Drip Marketing」Xlice reaction 片 —— 双语逐 cue 侧车整行覆盖
# 用法：python subtitle_calib_merged.py --wuwa40
#   等价于 <src> --mode bi --bi-override <sidecar>；规则层负责可泛化错形（4.0 七角色/术语/标语），
#   侧车收逐句人工精校（口语衔接、断句、读音讨论处保留拉丁、跨 cue 承接）。
WW40_INFO = {
    "src": r"D:\原片\AN INSANE NEW CAST! Xlice Reacts to Wuthering Waves Version 4.X Drip Marketing\【字幕】AN INSANE NEW CAST!？ Xlice Reacts to Wuthering Waves Version 4.X Drip Marketing.en-微软翻译.srt",
    "dst": r"D:\原片\AN INSANE NEW CAST! Xlice Reacts to Wuthering Waves Version 4.X Drip Marketing\【字幕】AN INSANE NEW CAST!？ Xlice Reacts to Wuthering Waves Version 4.X Drip Marketing.zh校准.r2.srt",
}
WW40_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40_drip_bi_override.tsv"

# 2026-11-19 鸣潮 4.0 新联邦 PV 韩语反应片 —— 韩语原声 + KO_TERMS + WW40KO_CONTEXT
# 用法：python subtitle_calib_merged.py --wuwa40ko
#   片源为韩语 ASR + 微软翻译双语（中文在上/韩语参考行在下，349 cue）。
#   与 --ko 的区别：① 追加 4.0 专用语境（岁主/声痕/瑝珑/残星会/拉海洛）；
#   ② 侧车 349 条逐 cue 整行覆盖，命中即不叠加术语表；③ 侧车已是终稿，含 >> 前缀。
WW40KO_INFO = {
    "src": r"D:\原片\[명조] 신연방 신규 캐릭터 대거 공개!「프로메우스의 품에 깃들어」PV 분석 & 캐릭터 쇼츠 감상\【字幕】[명조] 신연방 신규 캐릭터 대거 공개!「프로메우스의 품에 깃들어」PV 분석 & 캐릭터 쇼츠 감상.ko-微软翻译.srt",
    "dst": r"D:\原片\[명조] 신연방 신규 캐릭터 대거 공개!「프로메우스의 품에 깃들어」PV 분석 & 캐릭터 쇼츠 감상\【字幕】[명조] 신연방 신규 캐릭터 대거 공개!「프로메우스의 품에 깃들어」PV 분석 & 캐릭터 쇼츠 감상.ko-微软翻译_人工精校_v2.srt",
}
WW40KO_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40ko_newfed_pv_zh.tsv"

# 2026-11-21 鸣潮 4.0「永明的烬焰」IGN 独家实机演示 韩语反应片 —— 二次校准 + 逐 cue 侧车整行覆盖
# 用法：python subtitle_calib_merged.py --wuwa40ign
#   片源为韩语 ASR + 微软翻译双语（中文在上/韩语参考行在下，162 cue）。
#   KO_TERMS + WW40IGN_CONTEXT；侧车 162 条为终稿（含 >> 前缀），命中即整行覆盖、不叠加术语表。
WW40IGN_INFO = {
    "src": r"D:\原片\명조 초대박 공식 유출 떴다 ㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋ\【字幕】명조 초대박 공식 유출 떴다 ㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋ.ko-微软翻译.calib.srt",
    "dst": r"D:\原片\명조 초대박 공식 유출 떴다 ㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋ\【字幕】명조 초대박 공식 유출 떴다 ㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋㅋ.ko-微软翻译.calib.精校_v2.srt",
}
WW40IGN_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40ign_ign_preview_zh.tsv"

# 2026-11-22 鸣潮 4.0「永明的烬焰」先行映像 日文实况（1194 cue，2h03m）—— 二次校准 + 逐 cue 侧车整行覆盖
# 用法：python subtitle_calib_merged.py --wuwa40ja
#   片源为日语 ASR + 微软翻译双语（中文在上/日语参考行在下），CRLF 无 BOM。
#   模式走 ja（JA_TERMS + JA_CONTEXT）；侧车 1194 条收全片终稿，命中即整行覆盖、不叠加术语表。
#   官方依据：4.0 年度篇章「永明的烬焰」、新联邦/布法罗山脉、隧铠、安娜/露希尔/莉莉/格尔黛、
#     星炬学院/黑海岸/莫宁/莫特斐/千咲/嘉贝莉娜/秋水/砂；谐度破坏/协奏能量/共鸣解放。
WW40JA_INFO = {
    "src": r"D:\原片\【鳴潮】Ver4.0先行映像がぶっ飛んでる【Wuthering Waves】 (2)\【字幕】【鳴潮】Ver4.0先行映像がぶっ飛んでる【Wuthering Waves】.ja-微软翻译.srt",
    "dst": r"D:\原片\【鳴潮】Ver4.0先行映像がぶっ飛んでる【Wuthering Waves】 (2)\【字幕】【鳴潮】Ver4.0先行映像がぶっ飛んでる【Wuthering Waves】.ja-微软翻译_calibrated_v2.srt",
}
WW40JA_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40ja_preview_bi_override.tsv"

# 2026-11-23 鸣潮 4.0「永明的烬焰」新地区 PV + 新角色实机 韩语反应片（951 cue，53m39s）
#   用法：python subtitle_calib_merged.py --wuwa40pv
#   片源为韩语 ASR + 微软翻译双语（中文在上/韩语参考行在下），UTF-8 无 BOM、CRLF、末尾单 CRLF。
#   与 --wuwa40ko/--wuwa40ign 同构：KO_TERMS + WW40PV_CONTEXT + 951 条逐 cue 侧车整行覆盖
#   （命中即整行覆盖、不叠加术语表）。二校净改 25 条（#63/#79/#91/#95/#98/#99/#100/#120/#121/
#     #145/#177/#200/#237/#243/#318/#377/#439/#598/#643/#815/#830/#856-857/#921/#949），
#     其中 #856-857 为「나도 릴리도 쉬어가는 버전」主语漏译修复。
#   官方依据：4.0 年度篇章「永明的烬焰」、新联邦/旧联邦遗址、七角色、PV 台词、
#     系统词 声痕/守岸人/残星会/隧铠/黎那汐塔。
WW40PV_INFO = {
    "src": r"D:\原片\[명조] 누가 탈것을 아이언맨을 내주나요 ! ! 신규 지역 PV, 신캐 쇼츠, 공식 유출 4.0 신캐릭터 선행 플레이 영상 같이보기\【字幕】[명조] 누가 탈것을 아이언맨을 내주나요？!？! ｜ 신규 지역 PV, 신캐 쇼츠, 공식 유출 4.0 신캐릭터 선행 플레이 영상 같이보기.ko-微软翻译.srt",
    "dst": r"D:\原片\[명조] 누가 탈것을 아이언맨을 내주나요 ! ! 신규 지역 PV, 신캐 쇼츠, 공식 유출 4.0 신캐릭터 선행 플레이 영상 같이보기\【字幕】[명조] 누가 탈것을 아이언맨을 내주나요？!？! ｜ 신규 지역 PV, 신캐 쇼츠, 공식 유출 4.0 신캐릭터 선행 플레이 영상 같이보기.ko-人工精校_v2.srt",
}
WW40PV_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40pv_newfed_pv_ko_zh.tsv"

# 2026-12-26 鸣潮 4.0 主线第 2 部分（第五章序幕「风沙尽处的喧嚣」＋第一幕《锈骨的挽歌》＋《未尽之曲》结尾）
#   韩语直播二校终稿（1128 cue，韩语 ASR + 机翻双语，中文在上/韩语在下，UTF-8 无 BOM、CRLF）
#   用法：python subtitle_calib_merged.py --wuwa40main2
#   与 --wuwa40ko/--wuwa40ign/--wuwa40pv 同构：KO_TERMS + WW40MAIN2_CONTEXT + 1128 条逐 cue 侧车整行覆盖
#   （命中即整行覆盖、不叠加术语表；>> 前缀、序号/时间轴/韩语原行零改动）。
#   一校净改 1009 条中文行；二校分 8 段（每段 150 条以内）逐句复核净改 33 条：
#     4.0 官方战斗术语回正（#94/#95 共鸣模态·增益效果、#99 偏谐值累积效率、#101/#103/#104/#109 震谐/恒谐/黯月轮舞）、
#     角色与专名（#114/#115/#116 锁暝、#117 心月狐、#162 波莱莫斯、#227 隧者、#320/#321 普罗米厄、
#     #539 隧铠模式、#782 满共鸣、#1023/#1031 拔枪对决）、
#     《未尽之曲》官方对白回正（#1002 她们、#1039/#1040/#1041/#1042 老爹教我的歌）、
#     漏译/误译补齐（#338 主菜、#419 世界观、#463 支线任务、#554-555 记忆令人痛苦、
#     #585 信念、#607 陈酒、#656 别看我、#1067 提前铺垫好、#1107 制造出来吧）。
#   官方依据：4.0 版本内容说明 https://mc.kurogames.com/main/news/detail/6045（共鸣模态·恒谐/共鸣模态·震谐/
#     偏谐值累积效率/谐度破坏/普攻·黯月轮舞/恒谐·偏移/震谐·偏移/探索模式/爆裂模式/飞行模式）、官方术语库
#     （조화 파동=震谐、조화 유지 피해=恒谐伤害、전자=电磁、엑소스트라이더=隧者、스트라이더 메카슈트=隧铠、
#     폴레모스=波莱莫斯）、瑝览类书 4.0 剧情与《未尽之曲》官方对白（老爹/斯凯勒/娅米/卡瓦莎/拉比卢阿姨）。
WW40MAIN2_INFO = {
    "src": r"D:\原片\[26.12.22.] 명조 4.0 메인 스토리 조수 임무 5장 서막부터「노을빛에 다시 타오르는 지난날」- 매드라이프 다시보기 (3)\[26.12.22.] 명조 4.0 메인 스토리 ｜ 조수 임무 5장 서막부터「노을빛에 다시 타오르는 지난날」- 매드라이프 다시보기-_ko_auto.zh_第2部分.srt",
    "dst": r"D:\原片\[26.12.22.] 명조 4.0 메인 스토리 조수 임무 5장 서막부터「노을빛에 다시 타오르는 지난날」- 매드라이프 다시보기 (3)\【二校】[26.12.22.] 명조 4.0 메인 스토리 ｜ 조수 임무 5장 서막부터「노을빛에 다시 타오르는 지난날」- 매드라이프 다시보기-_ko_auto.zh_第2部分.srt",
}
WW40MAIN2_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40main_ko_part2_zh.tsv"


# 2026-11-24 鸣潮 4.0「永明的烬焰」新联邦实机 英语 reaction 片（251 cue）二次校准 + 逐 cue 侧车整行覆盖
#   用法：python subtitle_calib_merged.py --wuwa40reveal
#   片源为英语 ASR + 微软翻译双语（中文在上/英文参考行在下），UTF-8 无 BOM、CRLF、末尾单 CRLF。
#   与 --wuwa40 同构（bi 规则 + 251 条侧车整行覆盖，命中即不叠加术语表）。
#   二校净改 11 条（#20/#33/#46-47/#103-104/#136-137/#169-170/#235）；
#   官方依据：4.0 年度篇章「永明的烬焰」、新联邦/旧联邦城市、穿戴式机甲「隧铠」、
#     深海模式、共鸣解放、漂泊者、露希尔/小沧龙、PV《在普罗米厄的怀抱下》。
WW40REVEAL_INFO = {
    "src": r"D:\字幕\【字幕】They REVEALED New Federation Gameplay For Wuthering Waves!.en-微软翻译.srt",
    "dst": r"D:\字幕\【字幕】They REVEALED New Federation Gameplay For Wuthering Waves!.en-微软翻译_calibrated_v2.srt",
}
WW40REVEAL_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40reveal_newfed_bi_override.tsv"

# 2026-11-28 鸣潮 4.0「永明的烬焰」IGN 实机 英文 reaction 片（262 cue）二次校准 + 逐 cue 侧车整行覆盖
#   用法：python subtitle_calib_merged.py --wuwa40anim
#   片源为英语 ASR + 谷歌翻译双语（中文在上/英文参考行在下），UTF-8 无 BOM、CRLF。
#   与 --wuwa40reveal 同构（bi 规则 + 262 条侧车整行覆盖，命中即不叠加术语表）。
#   二校净改 3 条（#73 Liberation→共鸣解放、#143 Underwater mode→深海模式、#170 Luke Herson→陆·赫斯）。
#   官方依据：4.0 年度篇章「永明的烬焰」、新联邦、安娜/露希尔、音感仪（Rectifier）、
#     深海模式、共鸣解放、陆·赫斯（Luke Herson）。
WW40ANIM_INFO = {
    "src": r"D:\原片\INSANE ANIMATIONS ! !!!!! 4.0 Gameplay Reveal REACTION Wuthering Waves\【字幕】INSANE ANIMATIONS？!？!!!!! 4.0 Gameplay Reveal REACTION ｜ Wuthering Waves.en-谷歌翻译.srt",
    "dst": r"D:\原片\INSANE ANIMATIONS ! !!!!! 4.0 Gameplay Reveal REACTION Wuthering Waves\【字幕】INSANE ANIMATIONS？!？!!!!! 4.0 Gameplay Reveal REACTION ｜ Wuthering Waves.en-谷歌翻译_人工校准_v2.srt",
}
WW40ANIM_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40anim_insane_bi_override.tsv"

# 2026-11-28 《Genshin Vs Wuwa OFFICIALLY Dies…》抽卡论战片（339 cue）二校 + 逐 cue 侧车整行覆盖
#   用法：python subtitle_calib_merged.py --wuwa40vs
#   片源为英语 ASR + 谷歌翻译双语（中文在上/英文参考行在下），UTF-8 无 BOM、CRLF、末尾单 CRLF。
#   与 --wuwa40reveal/--wuwa40anim 同构（bi 规则 + 339 条侧车整行覆盖，命中即不叠加术语表）。
#   二校净改 4 条：#35 名声→恶名（notoriety）、#38 作为→成长（ASR drawing=growing）、
#     #63 去冗余「又」、#303 补「会」；其余 335 条复核维持一轮终稿。
#   官方依据：原神/鸣潮/白银之城（Silver Palace，乐元素）/新联邦/拉海洛/黎那汐塔/
#     库洛游戏/米哈游；4.0 机甲官方名「隧铠」，片中作者以 “a Gundam” 作喻，译文保留「高达式机甲」。
WW40VS_INFO = {
    "src": r"D:\原片\Genshin Vs Wuwa OFFICIALLY Dies With The New Fed And A New Era OF Gacha Discours\【字幕】Genshin Vs Wuwa OFFICIALLY Dies With The New Fed And A New Era OF Gacha Discourse BEGINS.en-谷歌翻译.srt",
    "dst": r"D:\原片\Genshin Vs Wuwa OFFICIALLY Dies With The New Fed And A New Era OF Gacha Discours\【字幕】Genshin Vs Wuwa OFFICIALLY Dies With The New Fed And A New Era OF Gacha Discourse BEGINS.en-谷歌翻译-校准-v2.srt",
}
WW40VS_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40vs_genshin_vs_wuwa_bi_override.tsv"

# 2026-12-12 鸣潮 4.0 前瞻通讯「THE BEST PATCH YET？」React（1236 cue，92 分钟）
#   官方中文广播 + 英文 reaction 双语；中文在上/参考行在下，UTF-8 无 BOM、CRLF。
#   一校 511 条中文修正；二校逐句复核净改 27 条（小苍龙→小沧龙、小德雷克→小莫比、
#   拉海洛伊→拉海洛、普罗维亚/米拉波MBD-01/羁旅印章/1.2亿 断行回正、她们 等）。
#   bi 规则层 + 1236 条终稿侧车整行覆盖（命中即不叠加术语表）；--wuwa40sp 一键重跑。
WW40SP_INFO = {
    "src": r"D:\原片\THE BEST PATCH YET ! Wuthering Waves Version 4.0 Preview Special Broadcast REACT\THE BEST PATCH YET？! ｜ Wuthering Waves Version 4.0 Preview Special Broadcast REACTION.zh.srt",
    "dst": r"D:\原片\THE BEST PATCH YET ! Wuthering Waves Version 4.0 Preview Special Broadcast REACT\THE BEST PATCH YET？! ｜ Wuthering Waves Version 4.0 Preview Special Broadcast REACTION.zh.校准_v2.srt",
}
WW40SP_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww40sp_preview_bi_override.tsv"

# 2026-12-22 鸣潮 4.0《4.0 WUWA PATCH - Anna Viewer Pulls, New Federation, and More!》直播 reaction
#   （6556 cue，英语 ASR + 一校双语，中文在上/英文参考在下，UTF-8 无 BOM、CRLF）
#   二校以官方中文逐段复核，净改 818 条中文行（专名漏校/漏译/机翻病句/抽卡术语统一）。
#   用法：python subtitle_calib_merged.py --wuwa40anna
#   与 --wuwa40sp 同构：bi 规则层 + 6556 条逐 cue 终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：4.0 新联邦/普罗文塔斯/水牛岩/布法罗山脉/无法地带/旧伊甸/灰岭能源/
#     柯林奇联合广播公司/哈莫威医疗中心/鹰爪淘金客/淘金客/深空联合/星炬学院/岁主普露丝/
#     普罗米厄/普罗米厄熔炉/逆相黑石/残象/声骸/隧者/隧铠/共鸣者监测装置/魇欲/月相/
#     洛瑟菈/露希尔/安娜/爱普利/拉贝尔/艾比·弗劳尔。
WW40ANNA_INFO = {
    "src": r"D:\原片\4.0 WUWA PATCH - Anna Viewer Pulls, New Federation, and More! Wuthering Waves\【一校】4.0 WUWA PATCH - Anna Viewer Pulls, New Federation, and More! _ Wuthering Waves.srt",
    "dst": r"D:\原片\4.0 WUWA PATCH - Anna Viewer Pulls, New Federation, and More! Wuthering Waves\【二校】4.0 WUWA PATCH - Anna Viewer Pulls, New Federation, and More! _ Wuthering Waves.srt",
}
WW40ANNA_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40_anna_bi_override.tsv"

# 2026-12-24 鸣潮 4.0 沙多里斯主题曲《予你无言的心跳》作曲家 reaction（Everything Fantasy / Corey）
#   （214 cue，英语 ASR + 二校双语，中文在上/英文参考在下，UTF-8 无 BOM、CRLF）
#   三校以官方中文版本逐句复核：净改 82 条中文行（专名漏校/ASR 误译歌词/机翻病句/漏译补齐）。
#   用法：python subtitle_calib_merged.py --wuwa40heart
#   与 --wuwa40anna 同构：bi 规则层 + 214 条逐 cue 终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：4.0 沙多里斯主题曲《予你无言的心跳》（A Silent Heartbeat for You，
#     鸣潮先约电台/网易云官方歌词，词曲 jixwang / Sophia Gripari / Matt Elliott）；
#     新联邦篇 OST Vol.1《锈烬循路，旧邦以西》（Rustbound Trail, Westbound）；4.0「归于暮乡的旧痂」；
#     Wuthering Waves＝《鸣潮》、Rover＝漂泊者、Lily＝莉莉、Wye Oak＝美国乐队原名（无官中，保拉丁原名）。
#   本片关键修正：#2/#19 咆哮波浪→鸣潮；#5 《Silent Heartbeat》→《予你无言的心跳》；
#     #42-47/#64-77/#95-117 歌词按官方中译逐句回正（sweet as sin / cold, hard bacon /
#     if boys slip away / Blaze, words just don't / my eyes will always 等）；#53 怀·奥克→Wye Oak；
#     #138-139 Rustbound→锈烬；#151-152 漂泊者……相当危险的人；#163-164 编曲；#210 My Bring Waves→《鸣潮》。
WW40HEART_INFO = {
    "src": r"D:\原片\Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0)\【二校】Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0).srt",
    "dst": r"D:\原片\Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0)\【三校】Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0).srt",
}
WW40HEART_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40_heart_bi_override.tsv"

# 2026-12-24 鸣潮 IGN 专访 reaction《I Watched, Inside Wuthering Waves: How The Game Keeps Evolving》（227 cue，中上英下）三校
#   片源：【二校】…srt（227 cue，CRLF 无 BOM）；三校以官方中文逐句复核，净改 39 条中文行。
#   用法：python subtitle_calib_merged.py --wuwaign
#   与 --wuwa40anna 同构：bi 规则层 + 227 条逐 cue 终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：《战场双马尾》（Twin Tails Battleground）；库洛游戏 CEO 李松伦（Solon Lee）；黎那汐塔/隐海修会/莫塔里家族；
#     清宵（御剑/浮空/剑身）、溢彩画册（Overflowing Palette）；《赛博朋克：边缘行者》；TGA 玩家之声。
#   本片关键修正：#22 双尾战场→《战场双马尾》；#32 Eir Forgotten→他们被遗忘的；#35 EVED Global→取得全球；
#     #38 补「登顶」漏译；#43/#45 李索安/Sol on Lee→李松伦、那只山羊→史上最佳；#46 达妮娅→丹尼尔；
#     #65 动销风格→动作风格；#68 浮情→浮空、健身→剑身；#92-94 尼纳西塔→黎那汐塔、landmark 补译、教会→隐海修会；
#     #96-97 场景化→场景原画、3 D→3D；#108 充满视野→充满诗意；#116-118 K ara→库洛；#123 异彩化→溢彩画册；
#     #127 like satisfying puzzles 补译；#140 技能循环叠词；#150 而是→而不是；#185 边缘行者→《赛博朋克：边缘行者》；
#     #196/#211-214 3./2. 拆字归一、2.0→2.x；#221/#225 叠词清理；#223 T GA→TGA。
WUWAIGN_INFO = {
    "src": r"D:\原片\I Watched, Inside Wuthering Waves How The Game Keeps Evolving.. [Reaction Highli\【二校】I Watched, Inside Wuthering Waves_ How The Game Keeps Evolving.. [Reaction Highl.srt",
    "dst": r"D:\原片\I Watched, Inside Wuthering Waves How The Game Keeps Evolving.. [Reaction Highli\【三校】I Watched, Inside Wuthering Waves_ How The Game Keeps Evolving.. [Reaction Highl.srt",
}
WUWAIGN_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\wuwa_ign_inside_bi_override.tsv"

# 2026-12-25 鸣潮 4.0《Wuthering Waves 4.0 Changes EVERYTHING》reaction（8287 cue，中上英下）三校
#   片源：【二校】…srt（8287 cue，UTF-8 无 BOM、CRLF）；三校以官方中文逐句复核，净改 813 条中文行。
#   用法：python subtitle_calib_merged.py --wuwa40changes
#   与 --wuwa40anna 同构：bi 规则层 + 8287 条逐 cue 终稿侧车整行覆盖（命中即不叠加术语表）。
#   三校修正：大面积错位块重排（937-985、1328-1395、1619-1636、3653-3682、8123-8144 等）/
#     专名漏校（沙多里斯、洛施密特、波莱莫斯、普罗文塔斯、灰岭能源、哈莫威医疗中心、柯林奇、
#     拉比卢、淘金客、小莫比、卡提希娅、《碧蓝之海》《小丑牌》《决战犹马镇》《黑衣人》等）/
#     漏译与机翻病句补齐、片尾主播发言回正；只改中文行，序号/时间轴/英文参考行零改动。
#   官方依据：4.0「归于暮乡的旧痂」/「永明的烬焰」；4.0 版本内容说明
#     https://mc.kurogames.com/main/news/detail/6045
WW40CHANGES_INFO = {
    "src": r"D:\原片\Wuthering Waves 4.0 Changes EVERYTHING\【二校】Wuthering Waves 4.0 Changes EVERYTHING.srt",
    "dst": r"D:\原片\Wuthering Waves 4.0 Changes EVERYTHING\【三校】Wuthering Waves 4.0 Changes EVERYTHING.srt",
}
WW40CHANGES_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40_changes_bi_override.tsv"

# 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction（1645 cue，中上英下）三校
#   片源：【二校】…srt（1645 cue，UTF-8 无 BOM、CRLF）；三校以官方中文逐句复核，净改 49 条中文行。
#   用法：python subtitle_calib_merged.py --wuwa40here
#   与 --wuwa40changes 同构：bi 规则层 + 1645 条逐 cue 终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045；
#     英文页 wutheringwaves.kurogames.com/en/main/news/detail/6037）；3.1 官方页 news/detail/4211
#     （罗伊冰原·冰原运输港）。
#   本片关键修正：#142/#248/#265/#267 内鬼→骗子（larer=liar）；#186 旅程日志→漂泊行迹（Journey Log）；
#     #200 尘埃之外的喧嚣→风沙尽处的喧嚣；#240 霜地中转港→冰原运输港；#313 谢谢突袭→谢谢你送我；
#     #349 灰岭动力→灰岭-普罗梅斯动力；#444-449 断行归位；#498 拉区→无法地带；
#     #650/#710/#711/#718/#1047 机甲/隧者→隧铠；#747/#768/#772/#775/#776/#797/#803 克罗莫斯/应许→普罗米厄（熔炉）；
#     #857/#1359 Weline→飞讯；#862/#1133 洛瑟菈→露希尔；#881 Kynch→柯林奇；
#     #940/#1089/#1090/#1221/#1560 歼灭模式→爆裂模式；#1009 机甲战衣 Prime→「铠影跃升」；
#     #1017/#1019 心月狐→格洛尔（gloer）；#1069 Airphere→空泡、#1071 空气囊→空泡；
#     #1109/#1116/#1143 隧者脱离→隧铠已解除；#1149 小古鲁斯→小沧龙；#1252 补译「一部 iPhone 18」；#1517 wa→哇。
#   保留未改：Chase/Kadian/Binhard/Kai Kitan/BUMP OF CHICKEN（无可靠官中）；#315、#1428 为 ASR 残片未定改。
WW40HERE_INFO = {
    "src": r"D:\原片\HERE WE GO! WUTHERING WAVES 4.0 IS HERE\【二校】HERE WE GO! WUTHERING WAVES 4.0 IS HERE.srt",
    "dst": r"D:\原片\HERE WE GO! WUTHERING WAVES 4.0 IS HERE\【三校】HERE WE GO! WUTHERING WAVES 4.0 IS HERE.srt",
}
WW40HERE_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40_here_bi_override.tsv"

# 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction（3244 cue，中上英下）三校
#   片源：【二校】…srt（3244 cue / 16220 行，UTF-8 无 BOM、CRLF）；按分段逐句复核再合并，
#   对照官方中文核查名词漏校与漏译，净改 100 条中文行。
#   用法：python subtitle_calib_merged.py --wuwa40yehaw
#   与 --wuwa40here 同构：bi 规则层 + 3244 条逐 cue 终稿侧车整行覆盖（命中即不叠加术语表）。
#   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045；
#     英文页 wutheringwaves.kurogames.com/en/main/news/detail/6037）；3.1 官方页 news/detail/4211
#     （罗伊冰原·冰原运输港）；4.0 活动「铠影跃升」。
#   本片关键修正：#222/#508/#517/#522/#567/#1087/#1855/#2230/#3124 普雷万蒂斯/提斯→普罗文塔斯；
#     #1087/#1763/#2974/#3002/#3037/#3043/#3056 逆黑石/反相黑石→逆相黑石；
#     #1152-1153 及全片 拉拉贝尔/劳拉·贝尔→拉比卢；#584 科林奇→柯林奇；#2136 科林联合→柯林奇联合；
#     #2137 哈纳威→哈莫威；#825 萨托里乌斯→沙多里斯；#1984/#2475/#2487/#2521/#2615/#2551-2552 无法无天区→无法地带；
#     #3107/#3109/#3114/#3125 洛什密斯→洛施密特；#2151 壳币→贝币；#2154 芒州→梦州；#1291 拱泉水道→穹泉水道；
#     #1492 侍从菲比→见习教士菲比；#3110 联邦诸城→联邦城；#2954 安娜斯塔→安娜；
#     #906/#907/#922 MuMu 灼热潘趣→哞哞灼热潘趣酒；#11-12 霜地/转运站→冰原/运输港（冰原运输港）；
#     #1378 歼灭模式→爆裂模式（Annihilation Mode）；#698 Puls→抽卡好运；#241/#1656/#2967 漏译补齐；
#     #553/#554/#1325/#1628/#2404 波线→飞讯（Waveline/Raiseline）；#1754/#1820/#1831 黑石→逆相黑石（tantalum/Tacitite）。
WW40YEHAW_INFO = {
    "src": r"D:\原片\WUTHERING WAVES 4.0 IS HERE! YEE-HAW!! 【Wuthering Waves 4.0】\【二校】WUTHERING WAVES 4.0 IS HERE! YEE-HAW!! 【Wuthering Waves 4.0】.srt",
    "dst": r"D:\原片\WUTHERING WAVES 4.0 IS HERE! YEE-HAW!! 【Wuthering Waves 4.0】\【三校】WUTHERING WAVES 4.0 IS HERE! YEE-HAW!! 【Wuthering Waves 4.0】.srt",
}
WW40YEHAW_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40_yehaw_bi_override.tsv"

# 2026-12-26 鸣潮 4.0 主线第 2 部分 Reaction《I CRIED... REALLY HARD | Wuthering Waves 4.0 Main Story Quest Part 2 REACTION》三校（3751 cue，中上英下）
#   二校逐段通读、以官方中文逐句复核；净改 81 条中文行（术语漏校/漏译/重复译句）；
#   侧车 3751 条整行覆盖＝终稿；用法：python subtitle_calib_merged.py --wuwa40cried
#   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045）与瑝览类书剧情文本。
WW40CRIED_INFO = {
    "src": r"D:\原片\I CRIED... REALLY HARD Wuthering Waves 4.0 Main Story Quest Part 2 REACTION\【二校】I CRIED... REALLY HARD _ Wuthering Waves 4.0 Main Story Quest Part 2 REACTION.srt",
    "dst": r"D:\原片\I CRIED... REALLY HARD Wuthering Waves 4.0 Main Story Quest Part 2 REACTION\【三校】I CRIED... REALLY HARD _ Wuthering Waves 4.0 Main Story Quest Part 2 REACTION.srt",
}
WW40CRIED_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ww40_cried_bi_override.tsv"


# 3.8 鸣潮「第二索拉：未名之梦」Reaction 片 —— 双语逐 cue 侧车整行覆盖
# 用法：python subtitle_calib_merged.py --wuwasol
#   二校 1407 cue；侧车为六段人工复核合并后的终稿，供一键重跑与后续增量校准时对位。
WUSOL_INFO = {
    "src": r"D:\原片\I Didn't Expect The Wuthering Waves Dating Simulator to be THIS GOOD!\【中文精校】I Didn't Expect The Wuthering Waves Dating Simulator to be THIS GOOD!.srt",
    "dst": r"D:\原片\I Didn't Expect The Wuthering Waves Dating Simulator to be THIS GOOD!\【中文精校v2】I Didn't Expect The Wuthering Waves Dating Simulator to be THIS GOOD!.srt",
}
WUSOL_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ww_solaris_bi_override.tsv"


# 2026-11-19 Arcaea×明日方舟《Motion Amiya Partner Play｜All Songs Pure Memory》全曲纯享
#   （271 cue，28m33s，英语 ASR + 微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM）。
#   歌词向短片：`--arcak` 的曲名回拉（叛徒/叛逆者→Renegade）会把歌词义改回英文，
#   故走 `--arcakamiya` = ARCAK 术语表 + 271 条逐 cue 侧车整行覆盖（命中即不叠加术语表）。
#   用法：python subtitle_calib_merged.py --arcakamiya
ARCAK_AMIYA_INFO = {
    "src": r"D:\原片\Arcaea x Arknights Motion Amiya Partner Play All Songs Pure Memory ( )\【字幕】Arcaea x Arknights ｜ Motion Amiya Partner Play ｜ All Songs Pure Memory (？).en-微软翻译.srt",
    "dst": r"D:\原片\Arcaea x Arknights Motion Amiya Partner Play All Songs Pure Memory ( )\【字幕】Arcaea x Arknights ｜ Motion Amiya Partner Play ｜ All Songs Pure Memory (？)（中文校准版v2）.srt",
}
ARCAK_AMIYA_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\arcak_amiya_motion_zh.tsv"

# 2026-11-21 鸣潮全短片 Reaction《Star Rail Player REACTS To ALL Wuthering Waves Cinematic Shorts》
#   （636 cue，英文 ASR + 谷歌翻译双语，中文在上/英文参考行在下，CRLF 无 BOM）
#   首轮人工重写 481 条，二校净改 23 条（#29/#173/#183-184/#198-200/#290/#293-294/#310/#327/
#     #334/#345/#370/#416-417/#438/#459/#488/#520/#616-617）。
#   用法：python subtitle_calib_merged.py --wuwaall
#   与 --wuwa38h 同构（bi 规则 + 逐 cue 侧车整行覆盖，无 >> 前缀），侧车收全片终稿 636 条。
WUWAALL_INFO = {
    "src": r"D:\原片\Star Rail Player REACTS To ALL Wuthering Waves Cinematic Shorts\【字幕】Star Rail Player REACTS To ALL Wuthering Waves Cinematic Shorts-谷歌翻译.srt",
    "dst": r"D:\原片\Star Rail Player REACTS To ALL Wuthering Waves Cinematic Shorts\【字幕】Star Rail Player REACTS To ALL Wuthering Waves Cinematic Shorts-谷歌翻译_calibrated_v2.srt",
}
WUWAALL_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\wuwaall_all_shorts_bi_override.tsv"

# 2026-11-29 鸣潮《Wuwa Newbie REACTS to ALL Combat Showcases》全角色战斗演示 reaction
#   （1259 cue，英语 ASR + 微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM）
#   一校：逐句重译 1155 条 + 28 条纯英文块补译（原块只有 "A."/"." 两行，补一行中文、
#     原两行英文保留）；二校：逐句复核净改 16 条（#2/#193/#306-307/#403/#447/#502/
#     #511/#728/#733/#1024/#1131-1132/#1187-1188/#1190）。
#   官方依据：mc.kurogames.com 3.2/3.5/3.6/3.7 版本说明与共鸣者战斗演示页；
#     3.6「景燃」(Jingran)、3.5「穗穗」(Suisui，秧秧之姐)、3.6「清宵」(Qingxiao)、
#     3.8「仇远」(Chiyun)、3.7「锁暝」(Suoming)、4.x「爱弥斯」(Aemeath，机兵/隧者兵装)、
#     「陆·赫斯」(Luuk Herssen，官方战斗演示台词「由我主刀，您的葬礼」)。
#   术语层：BILINGUAL_TERMS ∪ WWSHOWCASE_TERMS（只登记本片新增错形，投影视图同源）；
#     语境层沿用 CONTEXT_MAP（Camellia→椿 / Denia→达妮娅 / Aalto→秋水 等）。
#   侧车 1259 条全覆盖（28 条含字面 \n，整行覆盖时展开为多行），命中即终稿、不叠加术语表。
#   用法：python subtitle_calib_merged.py --wuwa-showcase
WWSHOWCASE_INFO = {
    "src": r"D:\原片\Wuwa Newbie REACTS to ALL Combat Showcases\【字幕】Wuwa Newbie REACTS to ALL Combat Showcases.en-微软翻译.srt",
    "dst": r"D:\原片\Wuwa Newbie REACTS to ALL Combat Showcases\【字幕】Wuwa Newbie REACTS to ALL Combat Showcases.zh-人工精校版.srt",
}
WWSHOWCASE_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\wuwa_showcase_bi_override.tsv"

# 本片专用增量术语（只在新模式生效，禁混入全局 BILINGUAL_TERMS 以免跨片误伤）。
#   键均为具体专名/音译错形，不含通用词；与 BILINGUAL_TERMS 同名键同值（景然→景燃）。
WWSHOWCASE_TERMS = {
    "景然": "景燃",      # 官方 3.6 五星「景燃」(Jingran)；一校人工误写 2 处，二校订正
    "奇云": "仇远",      # 官方 3.8 五星「仇远」(Chiyun)；原机翻音译
    "青雀": "清宵",      # 官方 3.6 五星「清宵」(Qingxiao)；ASR Qing Que 误听
    "苏晓雨": "穗穗",    # 官方 3.5 五星「穗穗」(Suisui)；ASR Su Xiao Yu 误听
    "奇西亚": "千咲",    # 官方 2.8「千咲」(Chisa)；ASR Chisiya 变体
    "金仕": "今汐",      # 官方「今汐」(Jinhsi)；原机翻 Jinshi 音译
    "晋士": "今汐",
    "金瑶": "今州",      # 官方地名「今州」(Jinzhou)；ASR Jin Yao
}







# =============================================================
# 3.1b 明日方舟（本尊）系统片源资产（2026-08-31 沉淀自《The Grand Arknights
#     New Player QA》2465 cue 校准；非终末地，独立 AK_TERMS）
#    ENFIELD_TERMS 是"终末地"游戏术语；本片是"明日方舟"本体 Q&A，
#    术语（生息演算/危机合约/集成战略/保全派驻/要塞协议 等）不得与 ENDFIELD_TERMS 混用。
# =============================================================
AK_INFO = {
    "src": r"g:\SOLO工作\ak_newplayer_qa_calib\input.srt",
    "dst": r"g:\SOLO工作\ak_newplayer_qa_calib\calibrated_merged.srt",
}

# AK_MODE 并入 process：与 endo 类似，但仅精调 ARKNIGHTS 中文行（首中文行）

# =============================================================
# 3.1b1 明日方舟 PV 世界杯（韩语原声，명일방주 PV 월드컵 112강，_ko_auto 谷歌翻译）专用资产
# 2026-09-10 沉淀：第一轮人工对照 117 处（对照_PV世界杯_第一轮.tsv）+ 第二轮新增。
# 参考行为韩语 ASR（如 이네스=Ines、머드락=Mudrock），中文行为谷歌机翻。
# 模式 --akko：AK_KO_TERMS（无歧义全局替换）+ AK_KO_CONTEXT（韩语参考行佐证）。
# 戒律：歧义词（医生/沉默/火焰/铅/熔岩/幻影/沙拉/霜 等）必须韩语佐证，防误伤普通词义；
#   韩语片绝不加载 KO_TERMS（鸣潮）或 WWOC_TERMS（综合手游）表。
# 用法：python subtitle_calib_merged.py <input.srt> --akko --out out.srt --report diff.md
# =============================================================
AK_KO_INFO = {
    "src": r"D:\字幕\【字幕】게임 PV 만든거 맞죠  명일방주 PV 월드컵 112강_ko_auto-谷歌翻译.srt",
    "dst": r"D:\字幕\【字幕】게임 PV 만든거 맞죠  명일방주 PV 월드컵 112강_ko_auto-谷歌翻译_校准.srt",
}

# 2026-12-04 《명일방주 OST 보컬곡 월드컵 64강 2부》（푸르다，4 小时 3992 cue）韩语原声二校终稿
# 用法：python subtitle_calib_merged.py --ark64v2
#   版式 ko_zh（序号/时间轴/韩语 ASR 在上、中文在下，CRLF 无 BOM）；侧车 3992 条逐 cue 整行覆盖。
#   一校全片重译 3427 条中文行；二校以国服官中为依据逐句复核，净改 83 条。
#   核心判例：대지（大地）被 ASR 听成 돼지（猪）→《Till the Lands Become an Orange》曲名回正；
#     올삐삐/울비비/울삐삐＝乌尔比安（粉丝昵称）、파들로＝艾雅法拉、던시커＝危机合约#8《寻昼行动》、
#     블레이드＝《利刃行动》、리드 씰＝《铅封行动》、3첸＝第三个陈、Plume/Skadi/Dorothy/Nearl/
#     Rosmontis/Mantra＝翎羽/斯卡蒂/多萝西/临光/迷迭香/曼特拉、Milli＝Mili、Ukawuri＝OKAWARI。
AK64V2_INFO = {
    "src": r"D:\原片\[명일방주 OST 보컬곡 월드컵 64강 2부] 여기서 1등 어떻게 골라 난 못해\[명일방주 OST 보컬곡 월드컵 64강 2부] 여기서 1등 어떻게 골라 난 못해.ko.zh.srt",
    "dst": r"D:\原片\[명일방주 OST 보컬곡 월드컵 64강 2부] 여기서 1등 어떻게 골라 난 못해\[명일방주 OST 보컬곡 월드컵 64강 2부] 여기서 1등 어떻게 골라 난 못해.ko.zh_calibrated_v2.srt",
}
AK64V2_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\ak64v2_ost_worldcup2_ko_zh.tsv"

# =============================================================
# 2026-12-10 《First Time Hearing Arknights - Cristina Vee "Can Not Wait For"｜OST Reaction》
#   87 cue，中文在上、英文 ASR 在下；一校＝流水线 calib1（与谷翻逐字节相同），
#   二校分 A/B/C 三段逐句复核：净改 44 条中文行 + 12 条英文参考行。
#   官方依据：PRTS 音律联觉/2021 节目 24「拒绝等待 CanNot Wait For」；塞壬唱片《音律联觉》
#   原声 EP（Cristina Vee 演唱 / Obadiah Brown-Beach 制作）；终末地 铁痕电台-MSR；
#   Papa Roach=蟑螂老爹。
#   侧车 87 条逐 cue 终稿；#5/#7/#9 用两行式修复机翻「中文槽留英文+中文标点」的行序异常。
#   2026-12-10 三校：抽帧核对直播聊天区，#68「I did, Badger」由「我问过 Badger」改为「是啊，Badger」。
# =============================================================
AK_CNW_INFO = {
    "src": r"D:\原片\First Time Hearing Arknights - Cristina Vee Can Not Wait For OST Reaction\【一校】First Time Hearing Arknights - Cristina Vee ＂Can Not Wait For＂ ｜ OST Reaction_en.srt",
    "dst": r"D:\原片\First Time Hearing Arknights - Cristina Vee Can Not Wait For OST Reaction\【三校】First Time Hearing Arknights - Cristina Vee ＂Can Not Wait For＂ ｜ OST Reaction_en.srt",
}
AK_CNW_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\engine\data\calib_sidecars\ak_cnw_87_override.tsv"

# =============================================================
# 2026-12-18 《The Story of Meeting Lowlight, The Face of Arknights》（kukkikaze，525 cue）
#   中上英下；一校整篇人工重译，二校分 1–180/181–360/361–525 三段逐句复核，净改 8 条中文行。
#   官方依据：鹰角网络/萌娘百科（海猫络合物=Lowlight、唯@W=Hoshi Eve、RUA牛=乐俊伟）、
#   终末地官微（洁尔佩塔=Gilberta，原型安洁莉娜）、PRTS（卫戍协议=Stronghold Protocol、
#   试制巧克力、危机合约、引航者试炼、集成战略、生息演算）、2026 鹰角嘉年华官网。
#   版式 ak_zh；规则层 AK_TERMS + AK_CONTEXT + 525 条逐 cue 终稿侧车（override:bi）。
#   用法：python subtitle_calib_merged.py --lowlight（dst=_en.zh_calibrated.srt，复跑逐字节一致）。
# =============================================================
AK_LOWLIGHT_INFO = {
    "src": r"D:\原片\The Story of Meeting Lowlight, The Face of Arknights\The Story of Meeting Lowlight, The Face of Arknights_en.zh.srt",
    "dst": r"D:\原片\The Story of Meeting Lowlight, The Face of Arknights\The Story of Meeting Lowlight, The Face of Arknights_en.zh_calibrated.srt",
}
AK_LOWLIGHT_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ak_lowlight_525_override.tsv"

# =============================================================
# 2026-12-24 《Vtuber first impressions of Arknights character designs and making a tier list》
#   （2716 cue，中上英下，UTF-8 无 BOM、CRLF；#2716 为 3 文本行含空行）三校
#   片源：【二校】…srt；三校以《明日方舟》官方简中文版本（PRTS 泰拉词库 / 干员页）逐句复核
#   名词漏校与漏译、优化中文上下文，净改 203 条中文行（如 #41 戴菲恩、#320 夕、#469 莱塔尼亚、
#   #460 黑键、#838 大耳狗、#1352 《怪化猫》、#1717 萨米、#1883 玻利瓦尔、#2195-2232 整段错位重写）。
#   版式 bilingual；规则层 AK_TERMS + AK_CONTEXT + 2716 条逐 cue 终稿侧车（override:bi，命中即整行覆盖）。
#   用法：python subtitle_calib_merged.py --akvtuber（dst=【三校】…srt，复跑逐字节一致）。
# =============================================================
AK_VTUBER_INFO = {
    "src": r"D:\原片\Vtuber first impressions of Arknights character designs and making a tier list P\【二校】Vtuber first impressions of Arknights character designs and making a tier list P.srt",
    "dst": r"D:\原片\Vtuber first impressions of Arknights character designs and making a tier list P\【三校】Vtuber first impressions of Arknights character designs and making a tier list P.srt",
}
AK_VTUBER_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ak_vtuber_tier_2716_override.tsv"

# =============================================================
# 2026-12-26 《Vtuber first impressions of Arknights character designs and making a tier list》首期
#   （2559 cue，中上英下，UTF-8 无 BOM、CRLF；英文自动字幕 rolling 去重后）
#   二校片源：【一校】…srt；以《明日方舟》官方简中文版本（PRTS 干员页/干员一览/泰拉词库）逐句复核
#   名词漏校、漏译与 ASR 误译，净改 21 条中文行（如 #55 安德切尔、#137 黎博利、#594 席德佳、
#   #763 红松骑士团成员、#926 皇家近卫学校、#957 礼仪官、#1434-1436 游牧民、#1995-1996 魔王、
#   #2001 移动城市）。
#   版式 bilingual；规则层 AK_TERMS + AK_CONTEXT + 2559 条逐 cue 终稿侧车（override:bi，命中即整行覆盖）。
#   用法：python subtitle_calib_merged.py --akvtuber1（dst=【二校】…srt，复跑逐字节一致）。
#   ⚠ 与上文 ak-vtuber（2716 cue，另一期、目录带「 P」后缀）是两份不同片源，侧车/常量互不复用。
# =============================================================
AK_VTUBER1_INFO = {
    "src": r"D:\原片\Vtuber first impressions of Arknights character designs and making a tier list\【一校】Vtuber first impressions of Arknights character designs and making a tier list.srt",
    "dst": r"D:\原片\Vtuber first impressions of Arknights character designs and making a tier list\【二校】Vtuber first impressions of Arknights character designs and making a tier list.srt",
}
AK_VTUBER1_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ak_vtuber_2559_override.tsv"

# =============================================================
# 2026-12-26 明日方舟 危机合约 #5「涤墨作战」620分 韩语实况（891 cue）
#   片源：【二校】…srt（UTF-8 无 BOM、CRLF；890 条双语块 + #876 单行日文 + #891 尾部换行块）。
#   三校以官方简中版本（PRTS 干员语音/危机合约涤墨作战指标与地图页）逐句复核名词漏校、
#   漏译与 ASR 误译，净改 192 条中文行（如 百波/百帕→风笛、赛菈/赛拉→琴柳、斯鲁特→史尔特尔、
#   娜兰蒂亚→娜仁图亚、特拉戈迪亚→酒神、怪物→Mon3tr、石头→活字印章、国王→望、
#   零式/佩罗斯油罐→零号油罐、丧失合约→缺失指标、无法放置→不可部署、共享→分享、
#   工程系→工程部、格子→地块；可露希尔/忍冬/斩业星熊/维什戴尔/圣聆初雪/酒神/黍/
#   阿斯卡纶/风笛/琴柳等台词按官方语音回正；#876 うん。→嗯。）。
#   版式 first_zh（自动识别中/日/韩参考行，倒置块只改第 3 行中文）；规则层 AK_TERMS +
#   AK_CONTEXT；891 条逐 cue 终稿侧车（override:bi，含 override_nocjk 处理 #39/#681 无中文行、
#   override_single 处理 #876 单文本行），命中即整行覆盖。
#   用法：python subtitle_calib_merged.py --akcc5（dst=【三校】…srt，复跑逐字节一致）。
# =============================================================
AK_CC5_INFO = {
    "src": r"D:\原片\[26.12.19.-20.] 명일방주 위기 협약 #5 '적묵 작전' 620점 코팅 - 매드라이프 다시보기\【二校】[26.12.19.-20.] 명일방주 위기 협약 #5  '적묵 작전'  620점 코팅 - 매드라이프 다시보기.srt",
    "dst": r"D:\原片\[26.12.19.-20.] 명일방주 위기 협약 #5 '적묵 작전' 620점 코팅 - 매드라이프 다시보기\【三校】[26.12.19.-20.] 명일방주 위기 협약 #5  '적묵 작전'  620점 코팅 - 매드라이프 다시보기.srt",
}
AK_CC5_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\ak_cc5_891_override.tsv"

# =============================================================
# 2026-12-26 《I Thought All Gacha Games Were the Same... I Was Wrong》二校（3590 cue，英上中下）
#   片源：微软翻译双语 SRT（3590 cue / 17949 行，每 cue 4 行：序号/时间轴/英文/中文，
#   UTF-8 无 BOM、CRLF，末尾单 CRLF）；上一轮一校已改 3116 条中文 + 12 条英文 ASR 参考行。
#   本轮以《原神》《白银之城》《崩坏：星穹铁道》《绝区零》《明日方舟：终末地》《鸣潮》
#   各官方简中版本逐句复核名词漏校、漏译与上下文，净改 64 条中文行（含游戏名统一书名号、
#   白银之城 梭闪/菲斯、绝区零 哲/乔普/独家频段、《绝区零》、
#   终末地 协议源石/零号委托/陈千语/监督/锚点坠落/天使/联盟工团/U.W.S.T./集成工业系统、
#   鸣潮 天空海/授任大典/残响）。
#   版式 bilingual；规则层 BILINGUAL_TERMS + CONTEXT_MAP；3590 条逐 cue 终稿侧车
#   （override:bi + override_nocjk；#463/#1790/#1804/#2060/#2377/#3169 无中文行块用「英文\n中文」两行式，
#   12 条英文参考行修正用「中文\n英文」两行式，其余单行式只覆盖中文行）。
#   用法：python subtitle_calib_merged.py --gachasame（dst=…_calibrated_v2.srt，复跑逐字节一致）。
# =============================================================
GACHA_SAME_INFO = {
    "src": r"D:\原片\I Thought All Gacha Games Were the Same...I Was Wrong\【字幕】I Thought All Gacha Games Were the Same...I Was Wrong-微软翻译.srt",
    "dst": r"D:\原片\I Thought All Gacha Games Were the Same...I Was Wrong\【字幕】I Thought All Gacha Games Were the Same...I Was Wrong-微软翻译_calibrated_v2.srt",
}
GACHA_SAME_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\gachasame_3590_bi_override.tsv"

# 用法：python subtitle_calib_merged.py --zho <input.srt> --out out.srt
#   --zho 与 --endo/--ak/--ko 互斥；同属"仅改首中文行"，但只套用 ZH_ONLY_TERMS 这一张表。
ZHO_INFO = {
    "src": r"g:\SOLO工作\endo_wwstate_calib\input.srt",
    "dst": r"g:\SOLO工作\endo_wwstate_calib\calibrated.srt",
}



# =============================================================
# 6. 对象级知识层（Entity Knowledge Base，2026-09-11）
#
#    动机：扁平表时代，一个"对象"（如 漂泊者）的知识散落在几十条
#    互无关联的 错形->正确 键里；它的官方 EN/JA/KO 名、适用片源模式、
#    哪些变体需要参考行佐证、哪些语境要负向回滚，只存在于注释中，
#    机器不可读、投喂给 AI 校准时也无法整体携带。
#
#    本层把知识单元从"字符串对"提升为"实体对象"：
#      Entity(canonical="漂泊者", en="Rover", ja="漂泊者", ko="방랑자",
#             category="角色", modes=("bi", "ja"),
#             variants=(...),            # 无条件变体：ASR/机翻错形，出现即改
#             ctx=((r"\brover\b", "漫游者"), ...),  # 条件变体：参考行佐证才改
#             exclude=(r"\bLand Rover\b", ...),     # 负向排除：参考行命中则回滚
#             note="...")
#
#    工作机制（对校准引擎零侵入、行为与扁平表逐字节一致）：
#      import 时 _register_entities() 把 ENTITIES 投影进既有扁平表
#      （variants->*_TERMS / ctx->*_CONTEXT / exclude->EXCLUDE_CONTEXT），
#      并重建各正则缓存；process() 主路径一字未改。
#      冲突即报错：实体变体与扁平表既有键映射到不同目标时直接 SystemExit，
#      防止新旧两套知识静默打架。
#
#    维护约定（自本层起）：
#      · 新校准沉淀一律追加为 ENTITIES 里的 Entity，不再直接改扁平表；
#      · 旧扁平表保持冻结（历史资产，零回归），kb-export 会把它们与
#        ENTITIES 折叠成统一的对象级视图；
#      · 新增 Entity 后跑 `kb-lint` 自查（变体冲突/级联/模式错放），
#        再跑 `terms-check` 查二次命中。
#
#    子命令：
#      kb-export [--json] [--out 路径]   导出完整对象级知识库（默认 MD，
#                                        扁平表按 canonical 折叠 + ENTITIES
#                                        元数据合并；即"投喂用"知识文件）
#      kb-lookup <词>                    按任意形态（中文名/EN/JA/KO/变体）
#                                        反查实体，列出它的全部知识
#      kb-lint                           对象级体检：跨实体变体冲突、
#                                        变体⊂他实体官方名（同模式级联）、
#                                        条件变体与无条件变体重复、
#                                        ENTITIES 元数据完整性
# =============================================================

# =============================================================
# 模式注册表（单一真源，2026-11-21 工程重构；2026-11-22 变体键降级为「游戏-细类」子键）
#   新增一个片源模式 = 新建 data/<mode>.py 词表 + 本表加一条注册。
#   字段：
#     terms         引擎术语表名（__AKJA_MERGE__=AK_TERMS∪AK_JA_TERMS，__EMPTY__={}）
#     ctx           引擎语境表名（None=无语境槽）
#     project_terms 实体投影术语槽（_MODE_TERM_TABLE 值；None=不投影，如 zel/hsr/pgr）
#     project_ctx   实体投影语境槽（_MODE_CTX_TABLE 值；None=不投影，如 endo/zho/react）
#     name          显示名（_MODE_NAMES 值；None=不进显示名表，如 zel/hsr/pgr）
#     parent        父游戏 ASCII 键（顶层=None；纯分组/显示字段，引擎不依赖 parent 键存在——
#                   如 wuwa-ja/wuwa-ko 的 parent="wuwa" 是逻辑组名，registry 并无 wuwa 键）
#   2026-11-24 P2-1 图层驱动（新增四字段，引擎不再硬编码模式集合）：
#     layout        版式/分发骨架，取值见 LAYOUTS：
#                     first_zh  规则「首中文行」通用路径（术语 + 语境锚定）
#                     ref_first 参考行在上、中文行在下（显式取末文本行为中文行，
#                               防「。 最高難易度。」这类纯汉字日语行被误判成中文行）
#                     bilingual 双语版式（首中文行 + EXCLUDE 回滚 + WORD_MAP + 侧车覆盖）
#                     ko_zh     韩语原声（改**全部**中文行，锚点=同 cue 谚文行逐行配对）
#                     ak_zh     明日方舟式（改全部中文行，锚点=全部英文行拼接）
#                     endo_zh   终末地单语（只改中文行，无锚点）
#                     sidecar   纯侧车整行覆盖（无术语表，如 pgr）
#     layers        该模式实际启用的图层（LAYER_TOKENS 子集，顺序不敏感）：
#                     term             术语表替换
#                     ctx              语境锚定（ctx 字段那张表）
#                     exclude          EXCLUDE_CONTEXT 负向回滚
#                     word_map         WORD_MAP（不计命中统计）
#                     override:bi      侧车覆盖取 bi_override
#                     override:ko      侧车覆盖取 ko_override
#                     override:pgr     侧车覆盖取 pgr_override
#                     override_nocjk  无中文行 cue 也允许侧车整行覆盖
#                   同一模式至多一个 override:*；wuwa-40reveal 与 bi 同表同版式，
#                   2026-11-24 起图层完全对齐（侧车全覆盖 → 对齐后逐字节零漂移）。
#     markers       片源自动识别特征词（detect 打分表，见 modes.detect_mode_score）
#     sidecar       该模式的缺省侧车 TSV（None=无内置侧车，由一键重跑/--bi-override 装配）
#   2026-11-22 重命名（12 个变体校准键 → 父游戏 ASCII 子键「游戏-细类」，纯重命名零行为漂移：
#     terms/ctx/project_*/表名全部不变；旧键经 _MODE_ALIASES + normalize_mode 兼容归一）：
#     akja→ak-ja、akko→ak-ko、arcak→ak-arcaea、endobi→endo-bi、endoko→endo-ko、jpe→endo-ja、
#     ja→wuwa-ja、ko→wuwa-ko、wuwa40ko→wuwa-40ko、wuwa40ign→wuwa-40ign、pgren→pgr-en、pgrja→pgr-ja
#   三张投影视图（_MODE_TERM_TABLE/_MODE_CTX_TABLE/_MODE_NAMES）由本表推导；
#   monolith 生成时由 build_calib_monolith 序列化为字面量（兼容旧 merge core / ast_compat）。
#   ⚠ project_terms/project_ctx 决定 ENTITIES 投影目标，与引擎 terms/ctx 是两回事：
#     ak-ja 引擎用合并表但投影只登记增量 AK_JA_TERMS；zel/hsr 引擎有表但无投影槽。
# =============================================================
#: 版式骨架取值（P2-1）。新增模式必须从这些值里选一个，引擎按它分发。
LAYOUTS = ("first_zh", "ref_first", "bilingual", "ko_zh", "ak_zh", "endo_zh", "sidecar")
#: 图层 token 取值（P2-1）。引擎只认这些 token，未知 token 直接构建失败。
LAYER_TOKENS = frozenset({"term", "ctx", "exclude", "word_map",
                          "override:bi", "override:ko", "override:pgr",
                          "override_nocjk", "override_single", "auto_terms", "fix_en"})

# 2026-12-07 《You're not crazy, there are TOO MANY Gacha Games Now》英文评述片
#   用法：python subtitle_calib_merged.py --too-many-gacha
#   版式 first_zh（中上英下），规则层 TOO_MANY_GACHA_TERMS + TOO_MANY_GACHA_CONTEXT，
#   侧车 362 条人工终稿命中即整行覆盖；不改时间轴/序号/英文参考行。
TOO_MANY_GACHA_INFO = {
    "src": r"D:\原片\You're not crazy, there are TOO MANY Gacha Games Now\You're not crazy, there are TOO MANY Gacha Games Now._en.zh.srt",
    "dst": r"D:\原片\You're not crazy, there are TOO MANY Gacha Games Now\You're not crazy, there are TOO MANY Gacha Games Now._en.zh_calibrated.srt",
}
TOO_MANY_GACHA_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\gacha_too_many_362_override.tsv"

# 2026-12-12 《Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!》
#   英文排行长片（857 cue，中文在上、英文 ASR 在下，CRLF 无 BOM）。
#   一校遗留大量机翻错形（汉海之星威/卡威尔/布里德温/Ly 锥/State Matrix/endame 等），
#   二校按官方简中逐句重译 623 条中文行；版式 first_zh，规则层
#   GACHA_F2P_TERMS + GACHA_F2P_CONTEXT，侧车 857 条终稿命中即整行覆盖。
#   用法：python subtitle_calib_merged.py --gacha-f2p
GACHA_F2P_INFO = {
    "src": r"D:\原片\Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!\【一校】Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!_en.srt",
    "dst": r"D:\原片\Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!\【二校】Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!_en.srt",
}
GACHA_F2P_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\gacha_f2p_857_override.tsv"

# 2026-12-12 《The Perfect Collab Between Limbus Company and Arknights》联动解析片
#   英文 ASR 长片（1585 cue，中文在上、英文在下，CRLF 无 BOM）。
#   一校已按官方简中逐句重写；二校再按 1-200/201-400/…/1401-1585 分八段复核，
#   净改 20 余条中文行（术语主客体、疑句、重复词、断句重排）。
#   版式 first_zh；规则层 LIMBUS_AK_TERMS + LIMBUS_AK_CONTEXT；
#   侧车 1585 条终稿命中即整行覆盖，不改时间轴/序号/英文参考行。
#   用法：python subtitle_calib_merged.py --limbus-ak
LIMBUS_AK_INFO = {
    "src": r"D:\原片\The Perfect Collab Between Limbus Company and Arknights\The Perfect Collab Between Limbus Company and Arknights_en.zh.srt",
    "dst": r"D:\原片\The Perfect Collab Between Limbus Company and Arknights\The Perfect Collab Between Limbus Company and Arknights_en.zh_calibrated.srt",
}
LIMBUS_AK_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱-TypeScript\data\calib_sidecars\limbus_ak_collab_1585_override.tsv"

# 2026-12-08 鸣潮公测PV首次反应《FIRST TIME WATCHING WUTHERING WAVES...》（346 cue）
#   中文在上、英文 ASR 在下，CRLF 无 BOM；一校逐句重写 346 条中文；二校净改 8 条：
#     #5/#172《Burn No Blaze》→《不完全燃烧》（库洛新作 bnb.kurogames.com 官方简中）；
#     #165《Saving Light》→《致新世界》（鸣潮先约电台 EP0 官方中文名）；
#     #58/#59/#68/#69/#267《GTA 6》→《侠盗猎车手 VI》（官方简中，勿保留缩写）。
#   版式 bilingual（中文在上自动识别）+ bi 规则层 BILINGUAL_TERMS + CONTEXT_MAP；
#   侧车 346 条逐 cue 终稿命中即整行覆盖（不叠加术语表），不改时间轴/序号/英文参考行。
WWFTW_INFO = {
    "src": r"D:\原片\FIRST TIME WATCHING WUTHERING WAVES... HOLY SH T NOW I NEED TO PLAY!!\FIRST TIME WATCHING WUTHERING WAVES... HOLY SH＊T NOW I NEED TO PLAY!!_en.zh.srt",
    "dst": r"D:\原片\FIRST TIME WATCHING WUTHERING WAVES... HOLY SH T NOW I NEED TO PLAY!!\FIRST TIME WATCHING WUTHERING WAVES... HOLY SH＊T NOW I NEED TO PLAY!!_en.zh_calibrated.srt",
}
WWFTW_OVERRIDES_SRC = r"D:\Agent Work\软件开发\视频工具箱\data\calib_sidecars\wuwa_ftw_waking_of_a_world_bi_override.tsv"

MODE_REGISTRY = {
    "ak": {"terms": "AK_TERMS", "ctx": "AK_CONTEXT",
           "project_terms": "AK_TERMS", "project_ctx": "AK_CONTEXT",
           "name": "明日方舟", "parent": None,
           "layout": "ak_zh", "layers": ("term", "ctx", "exclude"),
           # 2026-11-25 自动选模式：高判别方舟特征词
           "markers": ("明日方舟", "罗德岛", "阿米娅", "凯尔希", "干员", "泰拉",
                       "Arknights", "整合运动", "霜星", "塔露拉", "能天使",
                       "德克萨斯", "源石技艺", "斯卡蒂", "浊心"),
           "sidecar": None},
    # 2026-12-18 《The Story of Meeting Lowlight, The Face of Arknights》（kukkikaze，525 cue）
    #   ak 规则层 + 525 条逐 cue 终稿侧车（override:bi，命中即整行覆盖）。
    "ak-lowlight": {"terms": "AK_TERMS", "ctx": "AK_CONTEXT",
                    "project_terms": "AK_TERMS", "project_ctx": "AK_CONTEXT",
                    "name": "明日方舟-海猫见面记", "parent": "ak",
                    "layout": "ak_zh",
                    "layers": ("term", "ctx", "exclude", "override:bi"),
                    "markers": (),
                    "sidecar": AK_LOWLIGHT_OVERRIDES_SRC},
    # 2026-12-24 《Vtuber first impressions of Arknights character designs and making a tier list》
    #   （2716 cue）AK 规则层 + 2716 条逐 cue 终稿侧车（override:bi，命中即整行覆盖）。
    "ak-vtuber": {"terms": "AK_TERMS", "ctx": "AK_CONTEXT",
                  "project_terms": "AK_TERMS", "project_ctx": "AK_CONTEXT",
                  "name": "明日方舟-VTuber看设计排梯度", "parent": "ak",
                  "layout": "bilingual",
                  "layers": ("term", "ctx", "exclude", "word_map",
                             "override:bi", "override_nocjk"),
                  "markers": (), "sidecar": AK_VTUBER_OVERRIDES_SRC},
    # 2026-12-26 《Vtuber first impressions…》首期（2559 cue）AK 规则层 + 2559 条逐 cue 终稿侧车（中上英下）。
    "ak-vtuber1": {"terms": "AK_TERMS", "ctx": "AK_CONTEXT",
                   "project_terms": "AK_TERMS", "project_ctx": "AK_CONTEXT",
                   "name": "明日方舟-VTuber看设计排梯度(首期)", "parent": "ak",
                   "layout": "bilingual",
                   "layers": ("term", "ctx", "exclude", "word_map",
                              "override:bi", "override_nocjk"),
                   "markers": (), "sidecar": AK_VTUBER1_OVERRIDES_SRC},
    # 2026-12-26 明日方舟 危机合约 #5「涤墨作战」620分 韩语实况（891 cue）
    #   first_zh 自动识别中文行（正常块第 2 行 / 倒置块第 3 行），891 条终稿侧车整行覆盖；
    #   override_nocjk 处理无中文行块 #39/#681，override_single 处理单文本行 #876。
    "ak-cc5": {"terms": "AK_TERMS", "ctx": "AK_CONTEXT",
               "project_terms": "AK_TERMS", "project_ctx": "AK_CONTEXT",
               "name": "明日方舟-危机合约#5实况", "parent": "ak",
               "layout": "first_zh",
               "layers": ("term", "ctx", "exclude", "override:bi",
                          "override_nocjk", "override_single"),
               "markers": (), "sidecar": AK_CC5_OVERRIDES_SRC},
    # 2026-12-26 《I Thought All Gacha Games Were the Same... I Was Wrong》二校（3590 cue，英上中下）
    #   BILINGUAL_TERMS + CONTEXT_MAP + 3590 条逐 cue 终稿侧车（override:bi + override_nocjk）。
    "gachasame": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                  "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                  "name": "抽卡游戏都一样？二校", "parent": None,
                  "layout": "bilingual",
                  "layers": ("term", "ctx", "exclude", "word_map",
                             "override:bi", "override_nocjk"),
                  "markers": (), "sidecar": GACHA_SAME_OVERRIDES_SRC},
    # 2026-11-03 明日方舟日语原声（奈渡ナオト 首播）：引擎 AK_TERMS∪AK_JA_TERMS，投影只登记增量表
    # 2026-11-22 降级子键：akja → ak-ja（parent=ak）
    "ak-ja": {"terms": "__AKJA_MERGE__", "ctx": "AK_JA_CONTEXT",
              "project_terms": "AK_JA_TERMS", "project_ctx": "AK_JA_CONTEXT",
              "name": "明日方舟-日语", "parent": "ak",
              "layout": "first_zh", "layers": ("term", "ctx"),
              "markers": (), "sidecar": None},
    "ak-ko": {"terms": "AK_KO_TERMS", "ctx": "AK_KO_CONTEXT",
              "project_terms": "AK_KO_TERMS", "project_ctx": "AK_KO_CONTEXT",
              "name": "明日方舟-韩语", "parent": "ak",
              "layout": "first_zh", "layers": ("term", "ctx"),
              "markers": (), "sidecar": None},
    # 2026-12-04 明日方舟 OST 人声曲世界杯 64강 2부（푸르다，3992 cue，韩语原声二校终稿）
    #   与 ak-ko 同表同语境，但版式走 ko_zh（韩语参考行在上、中文在下，改全部中文行）
    #   + 逐 cue 侧车整行覆盖（override:ko）；侧车已是终稿，命中即不叠加术语表。
    "ak-ko-zh": {"terms": "AK_KO_TERMS", "ctx": "AK_KO_CONTEXT",
                 "project_terms": "AK_KO_TERMS", "project_ctx": "AK_KO_CONTEXT",
                 "name": "明日方舟-韩语歌词", "parent": "ak",
                 "layout": "ko_zh",
                 "layers": ("term", "ctx", "exclude", "override:ko", "override_nocjk"),
                 "markers": (), "sidecar": AK64V2_OVERRIDES_SRC},
    # 2026-11-18 Arcaea×明日方舟联动直播（英语 ASR + 微软翻译）
    # 2026-11-22 降级子键：arcak → ak-arcaea（parent=ak）
    "ak-arcaea": {"terms": "ARCAK_TERMS", "ctx": "ARCAK_CONTEXT",
                  "project_terms": "ARCAK_TERMS", "project_ctx": "ARCAK_CONTEXT",
                  "name": "明日方舟-Arcaea", "parent": "ak",
                  "layout": "ak_zh", "layers": ("term", "ctx", "exclude", "override:bi"),
                  "markers": (), "sidecar": None},
    # 2026-12-07 《重返未来：1999》音乐会「众声漫游夜」韩语反应片
    #   first_zh（中上韩下）+ REVERSE1999_TERMS + 1099 条终稿侧车；侧车命中即整行覆盖。
    "reverse1999": {"terms": "REVERSE1999_TERMS", "ctx": None,
                    "project_terms": "REVERSE1999_TERMS", "project_ctx": None,
                    "name": "重返未来：1999-音乐会", "parent": None,
                    "layout": "first_zh",
                    "layers": ("term", "override:bi", "override_nocjk"),
                    "markers": (), "sidecar": REVERSE1999_OVERRIDES_SRC},
    # 2026-12-16 《白银之城》第一章「焚尽灰姑娘」1편 韩中双语 reaction（10,056 cue）
    #   ko_zh（韩语 ASR 在上、中文在下）+ 独立术语/语境表 + 10,056 条终稿侧车整行覆盖。
    "silver-palace-ko": {"terms": "SILVER_PALACE_KO_TERMS", "ctx": "SILVER_PALACE_KO_CONTEXT",
                         "project_terms": "SILVER_PALACE_KO_TERMS", "project_ctx": "SILVER_PALACE_KO_CONTEXT",
                         "name": "白银之城-韩语", "parent": None,
                         "layout": "ko_zh",
                         "layers": ("term", "ctx", "exclude", "override:ko", "override_nocjk"),
                         "markers": (), "sidecar": SILVER_PALACE_KO_OVERRIDES_SRC},
    "bi": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
           "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
           "name": "中英双语", "parent": None,
           "layout": "bilingual",
           "layers": ("term", "ctx", "exclude", "word_map", "override:bi",
                      "override_nocjk", "auto_terms", "fix_en"),
           "markers": (), "sidecar": None},
    # 2026-12-06 忘却前夜（Morimens）英文测评片：中文在上、英文在下（first_zh）。
    #   独立模式，避免 bi 的全局锚点（Keeper→守岸人 / Black→黑海岸 / Arc→明日方舟）
    #   在本片英文参考行上误报；规则层只带本作官方术语。
    "morimens": {"terms": "MORIMENS_TERMS", "ctx": "MORIMENS_CONTEXT",
                 "project_terms": "MORIMENS_TERMS", "project_ctx": "MORIMENS_CONTEXT",
                 "name": "忘却前夜", "parent": None,
                 "layout": "first_zh",
                 "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                 "markers": ("忘却前夜", "Morimens", "守密人", "唤醒体", "融蚀",
                             "银芯", "银钥", "弥萨格", "塔薇"),
                 "sidecar": MORIMENS_OVERRIDES_SRC},
    # endo 单语片每 cue 仅一行，ref 即中文行本身，英文锚定永不命中 → 不建语境槽
    "endo": {"terms": "ENDFIELD_TERMS", "ctx": None,
             "project_terms": "ENDFIELD_TERMS", "project_ctx": None,
             "name": "终末地", "parent": None,
             "layout": "endo_zh", "layers": ("term",),
             "markers": (), "sidecar": None},
    # 2026-10-20 endobi 补语境槽（通用中文词类官方名靠英文参考行锚定）
    # 2026-11-22 降级子键：endobi → endo-bi（parent=endo）
    "endo-bi": {"terms": "ENDFIELD_BI_TERMS", "ctx": "ENDFIELD_BI_CONTEXT",
                "project_terms": "ENDFIELD_BI_TERMS", "project_ctx": "ENDFIELD_BI_CONTEXT",
                "name": "终末地-双语", "parent": "endo",
                "layout": "first_zh", "layers": ("term", "ctx"),
                "markers": ENDFIELD_AUTO_MARKERS, "sidecar": None},
    # 2026-12-06 终末地「英上中下」倒序双语（英文 ASR 行在上、谷翻中文在下；同表同 ctx，只换版式）
    "endo-bi-en": {"terms": "ENDFIELD_BI_TERMS", "ctx": "ENDFIELD_BI_CONTEXT",
                   "project_terms": "ENDFIELD_BI_TERMS", "project_ctx": "ENDFIELD_BI_CONTEXT",
                   "name": "终末地-英上双语", "parent": "endo",
                   "layout": "bilingual",
                   "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                   "markers": (), "sidecar": None},
    # 2026-12-07 终末地 1.4 Lady Si / Alleikhreos Boss Themes reaction（480 cue，中上英下）
    #   版式 first_zh；规则层 ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT；侧车 480 条终稿。
    "endo-si": {"terms": "ENDFIELD_BI_TERMS", "ctx": "ENDFIELD_BI_CONTEXT",
                "project_terms": "ENDFIELD_BI_TERMS", "project_ctx": "ENDFIELD_BI_CONTEXT",
                "name": "终末地-祀与阿莱克琉斯", "parent": "endo",
                "layout": "first_zh",
                "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                "markers": ("Lady Si", "Alleikhreos", "祀", "花祀时", "终末地"),
                "sidecar": ENDO_SI_OVERRIDES_SRC},
    # 2026-12-08 《More Developers Should Learn From Endfield》296 cue（中上英下）
    #   endo-bi 规则层 + 296 条终稿侧车；--endo-moredev 一键重跑。
    "endo-moredev": {"terms": "ENDFIELD_BI_TERMS", "ctx": "ENDFIELD_BI_CONTEXT",
                     "project_terms": "ENDFIELD_BI_TERMS", "project_ctx": "ENDFIELD_BI_CONTEXT",
                     "name": "终末地-开发者应向终末地学习", "parent": "endo",
                     "layout": "first_zh",
                     "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                     "markers": ("More Developers Should Learn",),
                     "sidecar": ENDO_MOREDEV_OVERRIDES_SRC},
    # 2026-12-26 终末地 2.0 前瞻问答 reaction《A Bigger, Unfiltered Pre-2.0 Q&A Discussion》（1985 cue）
    #   endoQa 规则层 + 1985 条终稿侧车；--endoqa 一键重跑。
    "endo-qa": {"terms": "ENDFIELD_BI_TERMS", "ctx": "ENDFIELD_BI_CONTEXT",
                "project_terms": "ENDFIELD_BI_TERMS", "project_ctx": "ENDFIELD_BI_CONTEXT",
                "name": "终末地-2.0前瞻问答", "parent": "endo",
                "layout": "first_zh",
                "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                "markers": ("A Bigger, Unfiltered Pre-2.0",),
                "sidecar": ENDO_QA_OVERRIDES_SRC},
    # 2026-11-22 降级子键：endoko → endo-ko（parent=endo）
    "endo-ko": {"terms": "ENDFIELD_KO_TERMS", "ctx": "ENDFIELD_KO_CONTEXT",
                "project_terms": "ENDFIELD_KO_TERMS", "project_ctx": "ENDFIELD_KO_CONTEXT",
                "name": "终末地-韩语", "parent": "endo",
                # 2026-11-29：补 override:bi 侧车槽 + override_nocjk——终末回响先导
                #   预告片用 239 条人工终稿整行覆盖；#84 原行是纯拉丁残片 Ttudi
                #   （识别不出中文行），需该图层才允许按侧车改成「迪士尼。」。
                #   无侧车传入时 bi_override=None，历史行为零变化。
                "layout": "first_zh", "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                "markers": (), "sidecar": None},
    # 2026-11-01 最终幻想14（FFXIV）英语原声+谷翻 reaction
    "ff14": {"terms": "FF14_TERMS", "ctx": "FF14_CONTEXT",
             "project_terms": "FF14_TERMS", "project_ctx": "FF14_CONTEXT",
             "name": "最终幻想14", "parent": None,
             "layout": "first_zh", "layers": ("term", "ctx", "fix_en"),
             "markers": (), "sidecar": None},
    # 2026-10-28 最终幻想：共鸣（FFRS）HD-2D 实况
    "ffrs": {"terms": "FFRS_TERMS", "ctx": "FFRS_CONTEXT",
             "project_terms": "FFRS_TERMS", "project_ctx": "FFRS_CONTEXT",
             "name": "最终幻想：共鸣", "parent": None,
             "layout": "first_zh", "layers": ("term", "ctx"),
             "markers": (), "sidecar": None},
    "fix-en": {"terms": None, "ctx": None,
               "project_terms": None, "project_ctx": None,
               "name": "英文参考行修正", "parent": None,
               "layout": "bilingual",
               "layers": ("term", "ctx", "exclude", "word_map", "override:bi", "override_nocjk"),
               "markers": (), "sidecar": None},
    # 2026-11-21 少女前线2：追放（GFL2 Exilium）二周年反应片
    "gfl2": {"terms": "GFL2_TERMS", "ctx": "GFL2_CONTEXT",
             "project_terms": "GFL2_TERMS", "project_ctx": "GFL2_CONTEXT",
             "name": "少女前线2：追放", "parent": None,
             "layout": "first_zh", "layers": ("term", "ctx"),
             # 2026-11-25 自动选模式：高判别少前2特征词
             "markers": ("少女前线2", "追放", "Exilium", "Girls' Frontline 2",
                         "克莱妲", "伊利昂", "纳美西丝", "寇尔芙", "佩里缇亚",
                         "克罗丽科", "黛烟", "玛绮朵", "苏米", "托洛洛"),
             "sidecar": None},
    # 2026-10-20 崩坏：星穹铁道（引擎用 HSR_CONTEXT，但无实体投影槽）
    "hsr": {"terms": "HSR_TERMS", "ctx": "HSR_CONTEXT",
            "project_terms": None, "project_ctx": None,
            "name": None, "parent": None,
            "layout": "first_zh", "layers": ("term", "ctx"),
            "markers": (), "sidecar": None},
    # 2026-11-22 降级子键：ja → wuwa-ja（parent=wuwa 为逻辑组名，registry 无 wuwa 键）
    "wuwa-ja": {"terms": "JA_TERMS", "ctx": "JA_CONTEXT",
                "project_terms": "JA_TERMS", "project_ctx": "JA_CONTEXT",
                "name": "鸣潮-日语", "parent": "wuwa",
                "layout": "first_zh",
                "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                "markers": (), "sidecar": None},
    # 2026-11-22 降级子键：jpe → endo-ja（parent=endo）
    "endo-ja": {"terms": "JA_ENDFIELD_TERMS", "ctx": "JA_ENDFIELD_CONTEXT",
                "project_terms": "JA_ENDFIELD_TERMS", "project_ctx": "JA_ENDFIELD_CONTEXT",
                "name": "终末地-日语", "parent": "endo",
                "layout": "first_zh", "layers": ("term", "ctx"),
                "markers": (), "sidecar": None},
    # 2026-11-22 降级子键：ko → wuwa-ko（parent=wuwa 为逻辑组名）
    "wuwa-ko": {"terms": "KO_TERMS", "ctx": "KO_CONTEXT",
                "project_terms": "KO_TERMS", "project_ctx": "KO_CONTEXT",
                "name": "鸣潮-韩语", "parent": "wuwa",
                # 2026-11-25：补 override:ko 图层——wuwa-ko 此前无侧车槽，导致 _RERUN 的 ko=True
                #   （ko_override）在 ko_zh 分支永不生效，整片退化为术语表替换（330 处误改）。
                #   无侧车传入时 ko_override=None，条件短路，历史行为零变化。
                #   override_nocjk：中文行整行为纯拉丁残片（Ppongi/Ana/Ys → 人工终稿改中文）
                #   时无 CJK 可判，需该图层才允许按侧车整行覆盖（本片 94 处）。
                "layout": "ko_zh", "layers": ("term", "ctx", "exclude",
                                              "override:ko", "override_nocjk"),
                "markers": (), "sidecar": None},
    # 2026-12-08 鸣潮 3.8 四章五幕 利亚姆捉迷藏段 韩语 reaction 短片（中上韩下，202 cue）
    #   与 wuwa-ko 同表同版式，只把语境表换成该片专用（승무원형/숨박꼭질/제복 等 ASR 错形）；
    #   侧车槽接 --wuwa38ly 的 202 条逐 cue 终稿；独立键是为了不动 8934 cue 那片的口径。
    "wuwa-38ly": {"terms": "KO_TERMS", "ctx": "WUWA38LY_CONTEXT",
                  "project_terms": "KO_TERMS", "project_ctx": "WUWA38LY_CONTEXT",
                  "name": "鸣潮-3.8利亚姆韩语", "parent": "wuwa",
                  "layout": "ko_zh", "layers": ("term", "ctx", "exclude",
                                                "override:ko", "override_nocjk"),
                  "markers": (), "sidecar": WUWA38LY_OVERRIDES_SRC},
    # 2026-10-26 边狱巴士（Limbus Company）音乐 reaction
    "limbus": {"terms": "LIMBUS_TERMS", "ctx": "LIMBUS_CONTEXT",
               "project_terms": "LIMBUS_TERMS", "project_ctx": "LIMBUS_CONTEXT",
               "name": "边狱巴士", "parent": None,
               "layout": "first_zh", "layers": ("term", "ctx"),
               # 2026-11-25 自动选模式：高判别边狱特征词
               "markers": ("边狱巴士", "边狱公司", "Limbus", "Limbus Company",
                           "但丁", "维吉尔", "浮士德", "堂吉诃德", "希斯克利夫",
                           "以实玛利", "良秀", "辛克莱", "罗佳", "格里高尔"),
               "sidecar": None},
    # 2026-12-12 《The Perfect Collab Between Limbus Company and Arknights》联动解析片
    #   1585 cue 中上英下；官方简中二校 + 1585 条逐 cue 终稿侧车（命中即整行覆盖）。
    "limbus-ak": {"terms": "LIMBUS_AK_TERMS", "ctx": "LIMBUS_AK_CONTEXT",
                  "project_terms": "LIMBUS_AK_TERMS", "project_ctx": "LIMBUS_AK_CONTEXT",
                  "name": "边狱公司×明日方舟联动", "parent": None,
                  "layout": "first_zh",
                  "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                  "markers": ("Limbus Company", "Arknights", "Seaborn", "Originium",
                              "Ishar-mla", "边狱公司", "明日方舟", "海嗣", "源石"),
                  "sidecar": LIMBUS_AK_OVERRIDES_SRC},
    # 2026-10-30 影之刃零（Phantom Blade Zero）英语原声+谷翻实况
    "pbz": {"terms": "PBZ_TERMS", "ctx": "PBZ_CONTEXT",
            "project_terms": "PBZ_TERMS", "project_ctx": "PBZ_CONTEXT",
            "name": "影之刃零", "parent": None,
            "layout": "first_zh", "layers": ("term", "ctx"),
            "markers": (), "sidecar": None},
    # pgr 侧车整行覆盖模式：无术语表（引擎 __EMPTY__），无投影槽
    "pgr": {"terms": "__EMPTY__", "ctx": None,
            "project_terms": None, "project_ctx": None,
            "name": None, "parent": None,
            "layout": "sidecar", "layers": ("override:pgr",),
            "markers": (), "sidecar": PGR_OVERRIDES_SRC},
    # 2026-11-04 战双英文原声（余辉/光伏/丝带/克洛伊 全是正常中文词，禁裸键）
    # 2026-11-22 降级子键：pgren → pgr-en（parent=pgr）
    "pgr-en": {"terms": "PGR_EN_TERMS", "ctx": "PGR_EN_CONTEXT",
               "project_terms": "PGR_EN_TERMS", "project_ctx": "PGR_EN_CONTEXT",
               "name": "战双-英文", "parent": "pgr",
               "layout": "first_zh", "layers": ("term", "ctx", "exclude"),
               # 2026-11-25 自动选模式：高判别战双特征词（≥2 命中认出，避免泛词误判）
               # 2026-12-18：补谷翻把游戏名译成的「惩罚灰乌鸦/惩罚灰鸦」变体——否则机翻源
               #   中文行没有「战双/帕弥什」，只靠英文参考行命中 1 个 marker，差 1 票回落 bi。
               "markers": ("战双", "帕弥什", "Punishing Gray Raven", "Punishing: Gray Raven",
                           "PGR", "构造体", "惩罚灰乌鸦", "惩罚性灰乌鸦", "惩罚灰鸦",
                           "卡列尼娜", "比安卡", "库洛姆", "赛琳娜", "薇拉", "露西亚",
                           "丽芙", "神威", "渡边", "艾拉", "七实", "蒲牢"),
               "sidecar": None},
    # 2026-11-03 战双日语原声（联动朗读直播）：参考行日语，与 pgr-en 互斥
    # 2026-11-22 降级子键：pgrja → pgr-ja（parent=pgr）
    "pgr-ja": {"terms": "JA_PGR_TERMS", "ctx": "JA_PGR_CONTEXT",
               "project_terms": "JA_PGR_TERMS", "project_ctx": "JA_PGR_CONTEXT",
               "name": "战双-日语", "parent": "pgr",
               "layout": "first_zh", "layers": ("term", "ctx"),
               "markers": (), "sidecar": None},
    # 2026-10-21 宝可梦城镇主题
    "pkm": {"terms": "POKEMON_TERMS", "ctx": "POKEMON_CONTEXT",
            "project_terms": "POKEMON_TERMS", "project_ctx": "POKEMON_CONTEXT",
            "name": "宝可梦城镇主题", "parent": None,
            "layout": "first_zh", "layers": ("term", "ctx"),
            "markers": (), "sidecar": None},
    # react 引擎用 REACT_CONTEXT，但无实体投影语境槽
    # 2026-12-07：补 override:bi 层，供音乐 reaction 片逐 cue 侧车整行覆盖（无侧车时 0 影响）。
    "react": {"terms": "REACT_TERMS", "ctx": "REACT_CONTEXT",
              "project_terms": "REACT_TERMS", "project_ctx": None,
              "name": "音乐点评", "parent": None,
              "layout": "first_zh", "layers": ("term", "ctx", "override:bi"),
              "markers": (), "sidecar": None},
    # 2026-11-15 星之救援者（Star Savior）英语原声+谷翻评测
    "ssv": {"terms": "SSV_TERMS", "ctx": "SSV_CONTEXT",
            "project_terms": "SSV_TERMS", "project_ctx": "SSV_CONTEXT",
            "name": "星之救援者", "parent": None,
            "layout": "first_zh", "layers": ("term", "ctx"),
            "markers": (), "sidecar": None},
    # 2026-11-18 TGA 2026 游戏大奖直播（英语原声 + 微软翻译）
    "tga26": {"terms": "TGA_TERMS", "ctx": "TGA_CONTEXT",
              "project_terms": "TGA_TERMS", "project_ctx": "TGA_CONTEXT",
              "name": "TGA 2026 游戏大奖", "parent": None,
              "layout": "first_zh", "layers": ("term", "ctx"),
              "markers": (), "sidecar": None},
    # 2026-11-21 鸣潮 4.0 IGN 实机演示韩语反应片
    # 2026-11-22 降级子键：wuwa40ign → wuwa-40ign（parent=wuwa 为逻辑组名）
    "wuwa-40ign": {"terms": "KO_TERMS", "ctx": "WW40IGN_CONTEXT",
                   "project_terms": "KO_TERMS", "project_ctx": "WW40IGN_CONTEXT",
                   "name": "鸣潮-4.0IGN", "parent": "wuwa",
                   "layout": "ko_zh",
                   "layers": ("term", "ctx", "exclude", "override:ko", "override_nocjk"),
                   "markers": (), "sidecar": WW40IGN_OVERRIDES_SRC},
    # 2026-11-19 鸣潮 4.0 新联邦 PV 韩语反应片
    # 2026-11-22 降级子键：wuwa40ko → wuwa-40ko（parent=wuwa 为逻辑组名）
    "wuwa-40ko": {"terms": "KO_TERMS", "ctx": "WW40KO_CONTEXT",
                  "project_terms": "KO_TERMS", "project_ctx": "WW40KO_CONTEXT",
                  "name": "鸣潮-4.0韩语", "parent": "wuwa",
                  "layout": "ko_zh",
                  "layers": ("term", "ctx", "exclude", "override:ko", "override_nocjk"),
                  "markers": (), "sidecar": WW40KO_OVERRIDES_SRC},
    # 2026-11-23 鸣潮 4.0 新地区 PV/新角色实机 韩语反应片（951 cue）
    # 2026-11-23 降级子键：wuwa40pv → wuwa-40pv（parent=wuwa 为逻辑组名）
    "wuwa-40pv": {"terms": "KO_TERMS", "ctx": "WW40PV_CONTEXT",
                  "project_terms": "KO_TERMS", "project_ctx": "WW40PV_CONTEXT",
                  "name": "鸣潮-4.0新地区PV", "parent": "wuwa",
                  "layout": "ko_zh",
                  "layers": ("term", "ctx", "exclude", "override:ko", "override_nocjk"),
                  "markers": (), "sidecar": WW40PV_OVERRIDES_SRC},
    # 2026-12-26 鸣潮 4.0 主线第 2 部分 韩语直播（1128 cue，二校终稿）
    "wuwa-40main2": {"terms": "KO_TERMS", "ctx": "WW40MAIN2_CONTEXT",
                     "project_terms": "KO_TERMS", "project_ctx": "WW40MAIN2_CONTEXT",
                     "name": "鸣潮-4.0主线第2部分韩语", "parent": "wuwa",
                     "layout": "ko_zh",
                     "layers": ("term", "ctx", "exclude", "override:ko", "override_nocjk"),
                     "markers": (), "sidecar": WW40MAIN2_OVERRIDES_SRC},
    # 2026-11-24 鸣潮 4.0 新联邦实机 英语 reaction 片（251 cue）
    #   P2-1：与 bi 同表同版式 → 图层完全对齐（侧车 251 条全覆盖，对齐后零漂移）
    "wuwa-40reveal": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                      "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                      "name": "鸣潮-4.0新联邦实机", "parent": "wuwa",
                      "layout": "bilingual",
                      "layers": ("term", "ctx", "exclude", "word_map",
                                 "override:bi", "override_nocjk"),
                      "markers": (), "sidecar": WW40REVEAL_OVERRIDES_SRC},
    # 2026-11-28 鸣潮 4.0 IGN 实机 英文 reaction 片（262 cue）
    #   与 bi 同表同版式；侧车 262 条全覆盖，对齐后零漂移
    "wuwa-40anim": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                    "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                    "name": "鸣潮-4.0IGN实机reaction", "parent": "wuwa",
                    "layout": "bilingual",
                    "layers": ("term", "ctx", "exclude", "word_map",
                               "override:bi", "override_nocjk"),
                    "markers": (), "sidecar": WW40ANIM_OVERRIDES_SRC},
    # 2026-11-28 《Genshin Vs Wuwa》抽卡论战片（339 cue）
    #   与 bi 同表同版式；侧车 339 条全覆盖，对齐后零漂移
    "wuwa-40vs": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                  "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                  "name": "鸣潮-4.0对原神论战", "parent": "wuwa",
                  "layout": "bilingual",
                  "layers": ("term", "ctx", "exclude", "word_map",
                             "override:bi", "override_nocjk"),
                  "markers": (), "sidecar": WW40VS_OVERRIDES_SRC},
    # 2026-12-12 鸣潮 4.0 前瞻通讯 React（1236 cue，官方中文广播 + 英文 reaction）
    #   bi 同版式；1236 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-40sp": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                  "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                  "name": "鸣潮-4.0前瞻通讯", "parent": "wuwa",
                  "layout": "bilingual",
                  "layers": ("term", "ctx", "exclude", "word_map",
                             "override:bi", "override_nocjk"),
                  "markers": (), "sidecar": WW40SP_OVERRIDES_SRC},
    # 2026-12-22 鸣潮 4.0《Anna Viewer Pulls, New Federation, and More!》直播 reaction（6556 cue）
    #   bi 同版式；6556 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-40anna": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                    "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                    "name": "鸣潮-4.0安娜直播reaction", "parent": "wuwa",
                    "layout": "bilingual",
                    "layers": ("term", "ctx", "exclude", "word_map",
                               "override:bi", "override_nocjk"),
                    "markers": (), "sidecar": WW40ANNA_OVERRIDES_SRC},
    # 2026-12-24 鸣潮 4.0 沙多里斯主题曲《予你无言的心跳》作曲家 reaction（214 cue）
    #   bi 同版式；214 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-40heart": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                     "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                     "name": "鸣潮-4.0沙多里斯主题曲reaction", "parent": "wuwa",
                     "layout": "bilingual",
                     "layers": ("term", "ctx", "exclude", "word_map",
                                "override:bi", "override_nocjk"),
                     "markers": (), "sidecar": WW40HEART_OVERRIDES_SRC},
    # 2026-12-24 鸣潮 IGN 专访 reaction《I Watched, Inside Wuthering Waves》（227 cue）
    #   bi 同版式；227 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-ign": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                 "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                 "name": "鸣潮-IGN专访reaction", "parent": "wuwa",
                 "layout": "bilingual",
                 "layers": ("term", "ctx", "exclude", "word_map",
                            "override:bi", "override_nocjk"),
                 "markers": (), "sidecar": WUWAIGN_OVERRIDES_SRC},
    # 2026-12-25 鸣潮 4.0《Wuthering Waves 4.0 Changes EVERYTHING》reaction（8287 cue）
    #   bi 同版式；8287 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-40changes": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                       "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                       "name": "鸣潮-4.0ChangesEverything reaction", "parent": "wuwa",
                       "layout": "bilingual",
                       "layers": ("term", "ctx", "exclude", "word_map",
                                  "override:bi", "override_nocjk"),
                       "markers": (), "sidecar": WW40CHANGES_OVERRIDES_SRC},
    # 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction（1645 cue）
    #   bi 同版式；1645 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-40here": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                    "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                    "name": "鸣潮-4.0HERE WE GO reaction", "parent": "wuwa",
                    "layout": "bilingual",
                    "layers": ("term", "ctx", "exclude", "word_map",
                               "override:bi", "override_nocjk"),
                    "markers": (), "sidecar": WW40HERE_OVERRIDES_SRC},
    # 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction（3244 cue）
    #   bi 同版式；3244 条终稿侧车整行覆盖，命中即不叠加术语表。
    "wuwa-40yehaw": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                     "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                     "name": "鸣潮-4.0YEE-HAW reaction", "parent": "wuwa",
                     "layout": "bilingual",
                     "layers": ("term", "ctx", "exclude", "word_map",
                                "override:bi", "override_nocjk"),
                     "markers": (), "sidecar": WW40YEHAW_OVERRIDES_SRC},
    # 2026-12-26 鸣潮 4.0 主线第 2 部分 Reaction（3751 cue）：bi 同版式 + 3751 条侧车整行覆盖
    "wuwa-40cried": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                     "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                     "name": "鸣潮-4.0主线第2部分reaction", "parent": "wuwa",
                     "layout": "bilingual",
                     "layers": ("term", "ctx", "exclude", "word_map",
                                "override:bi", "override_nocjk"),
                     "markers": (), "sidecar": WW40CRIED_OVERRIDES_SRC},
    # 2026-11-29 鸣潮全角色战斗演示 reaction（1259 cue）：bi 同版式 + 增量术语表 + 1259 条侧车
    #   一校人工重写 1155 条、补译 28 条；二校逐句复核净改 16 条。侧车命中即终稿，零漂移。
    "wuwa-showcase": {"terms": "__WWSHOWCASE_MERGE__", "ctx": "CONTEXT_MAP",
                      "project_terms": "WWSHOWCASE_TERMS", "project_ctx": "CONTEXT_MAP",
                      "name": "鸣潮-全角色战斗演示", "parent": "wuwa",
                      "layout": "bilingual",
                      "layers": ("term", "ctx", "exclude", "word_map",
                                 "override:bi", "override_nocjk"),
                      "markers": (), "sidecar": WWSHOWCASE_OVERRIDES_SRC},
    # 2026-11-21 燕云十六声（Where Winds Meet）滹沱实机片
    "wwm": {"terms": "WWM_TERMS", "ctx": "WWM_CONTEXT",
            "project_terms": "WWM_TERMS", "project_ctx": "WWM_CONTEXT",
            "name": "燕云十六声", "parent": None,
            "layout": "first_zh", "layers": ("term", "ctx", "override:bi"),
            "markers": (), "sidecar": None},
    # 2026-10-25 wwoc 补语境槽（多游戏韩语片歧义错形）
    "wwoc": {"terms": "WWOC_TERMS", "ctx": "WWOC_CONTEXT",
             "project_terms": "WWOC_TERMS", "project_ctx": "WWOC_CONTEXT",
             "name": "综合手游OST", "parent": None,
             "layout": "first_zh", "layers": ("term", "ctx"),
             "markers": (), "sidecar": None},
    # 2026-09-14 塞尔达传说（引擎用 ZELDA_TERMS，无语境槽、无投影槽）
    "zel": {"terms": "ZELDA_TERMS", "ctx": None,
            "project_terms": None, "project_ctx": None,
            "name": None, "parent": None,
            "layout": "first_zh", "layers": ("term",),
            "markers": (), "sidecar": None},
    "zho": {"terms": "ZH_ONLY_TERMS", "ctx": None,
            "project_terms": "ZH_ONLY_TERMS", "project_ctx": None,
            "name": "中文行专属", "parent": None,
            "layout": "first_zh", "layers": ("term",),
            "markers": (), "sidecar": None},
    # 2026-12-06 日语原声·《不完全燃烧》完整片：参考行（日语）在上、中文行在下。
    #   显式 ref_first，避免「。 最高難易度。」这类纯汉字日语行被字符集判成中文行，
    #   侧车覆盖时写错行。只改末文本行，日语参考行一字不动。
    "bnb-ja": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
               "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
               "name": "不完全燃烧-日语", "parent": None,
               "layout": "ref_first",
               "layers": ("term", "ctx", "exclude",
                          "override:bi", "override_nocjk"),
               "markers": (), "sidecar": BNB_JA_OVERRIDES_SRC},
    # 2026-12-06 同作日语完整片·重切片 1300 cue 版：与 bnb-ja 同构，只换片源/侧车。
    #   ⚠ 版式与前一代相反：这个 (2) 号文件是「中文在上、日语在下」，必须 first_zh
    #   （ref_first 会把侧车写进日语那行，把参考行整列换成中文）。
    "bnb-ja2": {"terms": "BILINGUAL_TERMS", "ctx": "CONTEXT_MAP",
                "project_terms": "BILINGUAL_TERMS", "project_ctx": "CONTEXT_MAP",
                "name": "不完全燃烧-日语1300", "parent": None,
                "layout": "first_zh",
                "layers": ("term", "ctx", "exclude",
                           "override:bi", "override_nocjk"),
                "markers": (), "sidecar": BNB_JA2_OVERRIDES_SRC},
    # 2026-12-07 《You're not crazy, there are TOO MANY Gacha Games Now》英文评述片
    #   （362 cue，中文在上/英文 ASR 在下；一校逐句重写 340 条 + 二校净改 27 行）。
    #   独立模式：本片横跨十余款作品，bi 的全局锚点会跨作误报；规则层只带本片官方术语，
    #   侧车 362 条终稿命中即整行覆盖（不叠加术语表）。
    "too-many-gacha": {"terms": "TOO_MANY_GACHA_TERMS", "ctx": "TOO_MANY_GACHA_CONTEXT",
                       "project_terms": "TOO_MANY_GACHA_TERMS",
                       "project_ctx": "TOO_MANY_GACHA_CONTEXT",
                       "name": "抽卡游戏泛滥", "parent": None,
                       "layout": "first_zh",
                       "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                       "markers": ("抽卡游戏", "Gacha Games", "异环", "终末地",
                                   "深境螺旋", "幽境危战", "星穹铁道", "鸣潮"),
                       "sidecar": TOO_MANY_GACHA_OVERRIDES_SRC},
    # 2026-12-12 《Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!》
    #   （857 cue，中文在上/英文 ASR 在下；一校机翻残留多，二校逐句重译 623 条）。
    #   独立模式：横跨星铁/原神/绝区零/鸣潮/终末地/方舟/1999/边狱等十余款作品，
    #   规则层只带本片官方术语，侧车 857 条终稿命中即整行覆盖（不叠加术语表）。
    "gacha-f2p": {"terms": "GACHA_F2P_TERMS", "ctx": "GACHA_F2P_CONTEXT",
                  "project_terms": "GACHA_F2P_TERMS",
                  "project_ctx": "GACHA_F2P_CONTEXT",
                  "name": "2026 热门抽卡 F2P 友好度排行", "parent": None,
                  "layout": "first_zh",
                  "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                  "markers": ("F2P FRIENDLINESS", "F2P", "抽卡游戏", "砺烁新辉",
                              "冥歌海墟", "终末地", "星穹铁道"),
                  "sidecar": GACHA_F2P_OVERRIDES_SRC},
    # 2026-12-08 《PGR 7th Anniversary Lore Recap》战双七周年剧情回顾英文评述片
    #   （410 cue，中文在上/英文 ASR 在下；一校 410 条中文逐句重写，二校净改 18 行）。
    #   独立模式：本片术语横跨七周年全线（卡俄斯/质点/生命树/塔罗席位/各集团），
    #   bi 的全局锚点会跨作误报；规则层只带战双官方术语，侧车 410 条终稿命中即整行覆盖。
    "pgr-7th": {"terms": "PGR7_TERMS", "ctx": "PGR7_CONTEXT",
                "project_terms": "PGR7_TERMS", "project_ctx": "PGR7_CONTEXT",
                "name": "战双-七周年剧情回顾", "parent": "pgr",
                "layout": "first_zh",
                "layers": ("term", "ctx", "override:bi", "override_nocjk"),
                "markers": ("七周年", "Lore Recap", "卡俄斯", "生命树", "质点",
                            "亚利乌斯", "含英", "浮点纪实"),
                "sidecar": PGR7_OVERRIDES_SRC},
}

# 简单模式旗标（--<mode> 直接设 mode）。排除：bi（默认无旗标）、fix-en（--fix-en 布尔）、
#   12 个「游戏-细类」子键（2026-11-22 变体键降级后不再设顶层简单旗标，原 --ja/--ko/--akja/
#   --akko/--arcak/--endobi/--endoko/--jpe/--pgren/--pgrja 一并移除，子键经 --mode <子键>/别名进入；
#   其中 wuwa-40ko/wuwa-40ign 另走一键重跑链，需 info+侧车装配）、
#   wwm（原 cli 无 --wwm 简单旗标，仅经 --mode wwm 别名进入；擅自补旗标会让 --wwm 从「忽略落 bi」漂移成 wwm）。
_NO_SIMPLE_FLAG = {"bi", "fix-en", "wwm",
                   "ak-ja", "ak-ko", "ak-arcaea", "ak-lowlight", "ak-vtuber", "ak-vtuber1", "ak-cc5",
                   "gachasame",
                   "endo-bi", "endo-si", "endo-ko", "endo-ja",
                   "wuwa-ja", "wuwa-ko", "wuwa-40ko", "wuwa-40ign", "wuwa-40pv", "wuwa-40reveal",
                   "wuwa-40anim", "wuwa-40vs", "wuwa-40sp", "wuwa-showcase",
                   "wuwa-40changes", "wuwa-40here", "wuwa-40yehaw", "wuwa-40main2", "wuwa-40cried",
                   "pgr-en", "pgr-ja", "bnb-ja", "bnb-ja2", "wuwa-38ly"}
_MODE_FLAGS = {"--" + m: m for m in MODE_REGISTRY if m not in _NO_SIMPLE_FLAG}

# --mode 别名 → 模式（精确沿用原 elif 链 + 三元兜底的全部别名；未列出的 --mode 值落 bi）。
#   ⚠ 别名集必须与原链逐字一致：react/wwoc 等原本就没有 --mode 别名，不可擅自补全，否则行为漂移。
#   2026-11-22 变体键降级：指向被重命名键的别名值同步改新键（ja/japanese→wuwa-ja、ko/korean→wuwa-ko、
#     akja 组→ak-ja、arcak 组→ak-arcaea）；末段新增「旧顶层键 → 新子键」兼容映射（含原本无
#     --mode 别名的 jpe/endobi/endoko/akko/pgren/pgrja/wuwa40ko/wuwa40ign，仅作旧键归一入口，
#     normalize_mode 同源），除此之外不新增任何别名。
_MODE_ALIASES = {
    # 三元兜底组（值随 2026-11-22 重命名同步改新子键）
    "ja": "wuwa-ja", "japanese": "wuwa-ja",
    "ko": "wuwa-ko", "korean": "wuwa-ko",
    "ak": "ak", "arknights": "ak",
    "zho": "zho", "zhonly": "zho", "zh_only": "zho",
    "endo": "endo", "endfield": "endo",
    "zel": "zel", "zelda": "zel", "legend of zelda": "zel", "zelda_direct": "zel",
    # 显式 elif 组
    "limbus": "limbus", "limbuscompany": "limbus", "边狱巴士": "limbus",
    "ffrs": "ffrs", "ffresonance": "ffrs", "finalfantasyresonance": "ffrs", "共鸣": "ffrs",
    "pkm": "pkm", "pokemon": "pkm", "pokémon": "pkm", "pocket_monsters": "pkm",
    "hsr": "hsr", "starrail": "hsr", "star_rail": "hsr", "honkai_starrail": "hsr", "honkaistarrail": "hsr",
    "pbz": "pbz", "phantomblade": "pbz", "phantombladezero": "pbz", "影之刃零": "pbz", "影之刃": "pbz",
    "ff14": "ff14", "ffxiv": "ff14", "finalfantasy14": "ff14", "finalfantasixiv": "ff14",
    "最终幻想14": "ff14", "最终幻想xiv": "ff14", "银海之天舟": "ff14",
    "ssv": "ssv", "starsavior": "ssv", "star_savior": "ssv", "星之救援者": "ssv",
    "arcak": "ak-arcaea", "arcakn": "ak-arcaea", "arcaea_arknights": "ak-arcaea", "arcaea×arknights": "ak-arcaea",
    "arcaea明日方舟": "ak-arcaea", "arcaea方舟": "ak-arcaea", "arcaea联动": "ak-arcaea",
    "tga26": "tga26", "tga2026": "tga26", "tga": "tga26", "thegameawards": "tga26",
    "gameawards": "tga26", "游戏大奖": "tga26", "tga直播": "tga26",
    "wwm": "wwm", "wherewindsmeet": "wwm", "where_winds_meet": "wwm",
    "燕云十六声": "wwm", "燕云": "wwm", "yanyun": "wwm",
    "gfl2": "gfl2", "gf2": "gfl2", "exilium": "gfl2", "gfl2exilium": "gfl2",
    "morimens": "morimens", "memento": "morimens", "moriens": "morimens",
    "忘却前夜": "morimens", "忘却前夜morimens": "morimens",
    "reverse1999": "reverse1999", "r1999": "reverse1999", "重返未来": "reverse1999",
    "重返未来1999": "reverse1999", "重返未来：1999": "reverse1999", "리버스1999": "reverse1999",
    "少女前线2": "gfl2", "少女前线2：追放": "gfl2", "追放": "gfl2", "少前2": "gfl2",
    "akja": "ak-ja", "ak_ja": "ak-ja", "arknights_ja": "ak-ja", "arknightsja": "ak-ja",
    "明日方舟日语": "ak-ja", "日语原声明日方舟": "ak-ja",
    # 2026-11-22 旧顶层变体键 → 新「游戏-细类」子键（兼容归一映射，供 --mode 旧键与
    #   normalize_mode / learned 库 / KB 旧键解析；jpe/endobi/endoko/akko/pgren/pgrja/
    #   wuwa40ko/wuwa40ign 原本无 --mode 别名，此处属旧→新兼容而非补全模式别名）
    "jpe": "endo-ja", "endobi": "endo-bi", "endoko": "endo-ko",
    "akko": "ak-ko", "pgren": "pgr-en", "pgrja": "pgr-ja",
    "wuwa40ko": "wuwa-40ko", "wuwa40ign": "wuwa-40ign", "wuwa40pv": "wuwa-40pv",
    "wuwa40main2": "wuwa-40main2",
    "wuwa40reveal": "wuwa-40reveal",
    "wuwa40anim": "wuwa-40anim",
    "wuwa40vs": "wuwa-40vs",
    "gacha-f2p": "gacha-f2p", "f2p-ranking": "gacha-f2p", "f2p友好度": "gacha-f2p",
    "抽卡游戏f2p排行": "gacha-f2p", "gacha_f2p": "gacha-f2p",
    # 2026-12-12 边狱公司×明日方舟联动解析片
    "limbus-ak": "limbus-ak", "limbusak": "limbus-ak", "limbus_ak": "limbus-ak",
    "limbus-arknights": "limbus-ak", "arknights-limbus": "limbus-ak",
    "边狱公司明日方舟联动": "limbus-ak", "边狱方舟联动": "limbus-ak",
    # 2026-12-18 kukkikaze《The Story of Meeting Lowlight, The Face of Arknights》
    "ak-lowlight": "ak-lowlight", "aklowlight": "ak-lowlight", "lowlight": "ak-lowlight",
    "海猫见面记": "ak-lowlight", "meeting-lowlight": "ak-lowlight",
}


def normalize_mode(m):
    """模式键归一：registry 键原样返回；旧顶层变体键/既有别名 → 新「游戏-细类」子键。

    供 engine/cli/kb/learn/audit/sync 在消费入口统一归一（旧键 akja/ja/jpe/… 与别名
    arknights_ja/… 均落新键），保 learned 库/KB 中以旧键沉淀的记录可解析；
    未知键原样返回（是否落 bi 由消费面决策）。
    """
    return m if m in MODE_REGISTRY else _MODE_ALIASES.get(m, m)

# 一键重跑注册表（2026-11-22 M1-A1 数据驱动）。键=旗标名（去 --），**声明序=装配序**。
#   字段：mode（设的模式）/ info（内置片源 dict）/ overrides（缺省侧车路径）/
#         preserve（bi_override_preserve，仅 wuwa38h）/ ko（ko_override 复用 bi_override，仅 wuwa40ko/ign）/
#         zh_first（仅 wuwaall）。
#   ⚠ 三套优先级语义（cli 装配/渲染须保真）：
#     mode = argv 中最后出现的旗标赢；info = 本表声明序最后命中赢；
#     缺省侧车 bi_override_path = 声明序第一命中赢（is None 守卫，显式 --bi-override 优先于一切）；
#     names["bi"] 后缀 = 另一序（wuwa38b→38/38j→38h→40→wuwasol→wuwaall）第一命中赢（见 cli names）。
#   新增一键重跑 = 本表加一条 + cli names 后缀（若 bi）；解析/装配/process 旗标自动表驱动。
_RERUN = {
    "wuwa38": {"mode": "bi", "info": WW38_INFO, "overrides": WW38_OVERRIDES_SRC},
    "wuwa38h": {"mode": "bi", "info": WW38H_INFO, "overrides": WW38H_OVERRIDES_SRC, "preserve": True},
    "wuwa38lilyko": {"mode": "wuwa-ko", "info": WW38LILY_KO_INFO, "overrides": WW38LILY_KO_OVERRIDES_SRC, "ko": True},
    # 2026-12-08 鸣潮 3.8 四章五幕 利亚姆捉迷藏段 韩语 reaction 短片（202 cue，一校 168 条 + 二校 2 条）
    #   中上韩下；ko=True 走 ko_override，侧车 202 条逐 cue 终稿（覆盖点见 engine.py ko_zh 分支 2026-12-08 注）。
    "wuwa38ly": {"mode": "wuwa-38ly", "info": WUWA38LY_INFO, "overrides": WUWA38LY_OVERRIDES_SRC, "ko": True},
    "wuwa38s": {"mode": "bi", "info": WW38S_INFO, "overrides": WW38S_OVERRIDES_SRC},
    "wuwa38b": {"mode": "bi", "info": WW38B_INFO, "overrides": WW38B_OVERRIDES_SRC},
    "wuwa38j": {"mode": "bi", "info": WW38_J_INFO, "overrides": WW38_J_OVERRIDES_SRC},
    "wuwa38g": {"mode": "bi", "info": WW38G_INFO, "overrides": WW38G_OVERRIDES_SRC},
    # 2026-12-02 莉莉展示 PV 主题曲《花与生命之咏》reaction（221 cue，一校逐句重写 + 二校 7 处修正）
    "wuwa38lb": {"mode": "bi", "info": WW38LB_INFO, "overrides": WW38LB_OVERRIDES_SRC},
    # 2026-12-04 库洛新作《不完全燃烧》首曝 reaction（155 cue，一校重写 145 行 + 二校净改 7 行）
    "bnb": {"mode": "bi", "info": BNB_INFO, "overrides": BNB_OVERRIDES_SRC},
    # 2026-12-06 同作英文 reaction 完整片（291 cue，二校净改 18 行）
    #   zh_first=True：本片固定英上中下；#106/#281 源文两行都是纯拉丁残片（5./0 2 9.），
    #   语言探测判不出中文行，若走 override_nocjk 会把两行式侧车塞进一行 → 多出一行。
    #   强制首文本行=中文后，走 bilingual 两行式覆盖，序号/行数零改动。
    "bnb2": {"mode": "bi", "info": BNB2_INFO, "overrides": BNB2_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-07 K/DA《VILLAIN》英文 reaction（218 cue，二校净改 8 行）
    #   react 模式（first_zh）+ 218 条逐 cue 终稿侧车；不改时间轴/序号/英文参考行。
    "kda-villain": {"mode": "react", "info": KDA_VILLAIN_INFO, "overrides": KDA_VILLAIN_OVERRIDES_SRC},
    # 2026-12-06 同作日语 reaction 完整片（1159 cue，二校 v3）
    "bnbja": {"mode": "bnb-ja", "info": BNB_JA_INFO, "overrides": BNB_JA_OVERRIDES_SRC},
    # 2026-12-06 同作日语完整片·重切片 1300 cue（二校 v2，净改 25 条）
    "bnbja2": {"mode": "bnb-ja2", "info": BNB_JA2_INFO, "overrides": BNB_JA2_OVERRIDES_SRC},
    "wuwa40": {"mode": "bi", "info": WW40_INFO, "overrides": WW40_OVERRIDES_SRC},
    "wuwa40ko": {"mode": "wuwa-40ko", "info": WW40KO_INFO, "overrides": WW40KO_OVERRIDES_SRC, "ko": True},
    "wuwa40ign": {"mode": "wuwa-40ign", "info": WW40IGN_INFO, "overrides": WW40IGN_OVERRIDES_SRC, "ko": True},
    "wuwa40pv": {"mode": "wuwa-40pv", "info": WW40PV_INFO, "overrides": WW40PV_OVERRIDES_SRC, "ko": True},
    # 2026-12-26 鸣潮 4.0 主线第 2 部分 韩语直播（1128 cue，二校终稿净改 33 条）
    #   zh_first=True：本片为「中文在上/韩语参考行在下」，但部分 cue 的上行是纯拉丁/纯数字/韩文残片
    #   （#72 50. / #81 >> 뜬 / #237 Ddu / #290 >> every），按字符集判不出中文行；固定首文本行=中文，
    #   1128 条终稿侧车只覆盖首文本行，时间轴/序号/次行参考零改动，复跑与终稿逐字节一致。
    "wuwa40main2": {"mode": "wuwa-40main2", "info": WW40MAIN2_INFO, "overrides": WW40MAIN2_OVERRIDES_SRC, "ko": True, "zh_first": True},
    "wuwa40reveal": {"mode": "wuwa-40reveal", "info": WW40REVEAL_INFO, "overrides": WW40REVEAL_OVERRIDES_SRC},
    "wuwa40anim": {"mode": "wuwa-40anim", "info": WW40ANIM_INFO, "overrides": WW40ANIM_OVERRIDES_SRC},
    "wuwa40vs": {"mode": "wuwa-40vs", "info": WW40VS_INFO, "overrides": WW40VS_OVERRIDES_SRC},
    "wuwa40sp": {"mode": "wuwa-40sp", "info": WW40SP_INFO, "overrides": WW40SP_OVERRIDES_SRC},
    # 2026-12-22 鸣潮 4.0 Anna 直播 reaction（6556 cue，二校 818 条中文行修正）
    #   zh_first=True：本片中文行含大量纯拉丁残片（wormies./Promeus./Colinch...），
    #   语言探测会把两行颠倒；强制首文本行=中文后走 bilingual 两行式侧车，零漂移。
    "wuwa40anna": {"mode": "wuwa-40anna", "info": WW40ANNA_INFO,
                   "overrides": WW40ANNA_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-24 鸣潮 4.0 沙多里斯主题曲《予你无言的心跳》作曲家 reaction（214 cue，二校→三校净改 82 行）
    #   zh_first=True：固定中文在上/英文参考行在下，214 条终稿侧车只覆盖中文行，英文参考行零改动。
    "wuwa40heart": {"mode": "wuwa-40heart", "info": WW40HEART_INFO,
                    "overrides": WW40HEART_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-24 鸣潮 IGN 专访 reaction（227 cue，二校→三校净改 39 行）
    #   zh_first=True：固定中文在上/参考行在下，227 条终稿侧车只覆盖中文行，参考行零改动。
    "wuwaign": {"mode": "wuwa-ign", "info": WUWAIGN_INFO,
                "overrides": WUWAIGN_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-25 鸣潮 4.0《Wuthering Waves 4.0 Changes EVERYTHING》reaction（8287 cue，二校→三校净改 813 行）
    #   zh_first=True：固定中文在上/英文参考行在下，8287 条终稿侧车只覆盖中文行，英文参考行零改动。
    "wuwa40changes": {"mode": "wuwa-40changes", "info": WW40CHANGES_INFO,
                      "overrides": WW40CHANGES_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction（1645 cue，二校→三校净改 49 行）
    #   zh_first=True：固定中文在上/英文参考行在下，1645 条终稿侧车只覆盖中文行，英文参考行零改动。
    "wuwa40here": {"mode": "wuwa-40here", "info": WW40HERE_INFO,
                   "overrides": WW40HERE_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction（3244 cue，二校→三校净改 92 行）
    #   zh_first=True：固定中文在上/英文参考行在下，3244 条终稿侧车只覆盖中文行，英文参考行零改动。
    "wuwa40yehaw": {"mode": "wuwa-40yehaw", "info": WW40YEHAW_INFO,
                    "overrides": WW40YEHAW_OVERRIDES_SRC, "zh_first": True},
    "wuwa40cried": {"mode": "wuwa-40cried", "info": WW40CRIED_INFO,
                    "overrides": WW40CRIED_OVERRIDES_SRC, "zh_first": True},
    "wuwa40ja": {"mode": "wuwa-ja", "info": WW40JA_INFO, "overrides": WW40JA_OVERRIDES_SRC},
    "wuwasol": {"mode": "bi", "info": WUSOL_INFO, "overrides": WUSOL_OVERRIDES_SRC},
    "wuwaall": {"mode": "bi", "info": WUWAALL_INFO, "overrides": WUWAALL_OVERRIDES_SRC, "zh_first": True},
    # 2026-11-29 鸣潮全角色战斗演示 reaction（1259 cue，一校重写 + 二校 16 处修正）
    "wuwa-showcase": {"mode": "wuwa-showcase", "info": WWSHOWCASE_INFO, "overrides": WWSHOWCASE_OVERRIDES_SRC},
    "arcakamiya": {"mode": "ak-arcaea", "info": ARCAK_AMIYA_INFO, "overrides": ARCAK_AMIYA_OVERRIDES_SRC},
    # 2026-11-29 终末回响-镌宇留声先导预告韩语反应片：endo-ko 规则层 + 239 条终稿侧车
    "endoechoes": {"mode": "endo-ko", "info": ENDFIELD_ECHOES_INFO, "overrides": ENDFIELD_ECHOES_OVERRIDES_SRC},
    # 2026-12-06 终末地 1.7《菌权永铸》OST reaction（66 cue，英上中下双语）：endo-bi-en + 66 条终稿侧车
    "endo17": {"mode": "endo-bi-en", "info": ENDO17_INFO, "overrides": ENDO17_OVERRIDES_SRC},
    # 2026-12-07 终末地 1.4 Lady Si / Alleikhreos Boss Themes reaction（480 cue，中上英下双语）
    #   endo-si 模式 + 480 条终稿侧车；--endosi 一键重跑。
    "endosi": {"mode": "endo-si", "info": ENDO_SI_INFO, "overrides": ENDO_SI_OVERRIDES_SRC},
    # 2026-12-08 《More Developers Should Learn From Endfield》296 cue（中上英下）
    #   endo-moredev 规则层 + 296 条终稿侧车；--endo-moredev 一键重跑。
    "endo-moredev": {"mode": "endo-moredev", "info": ENDO_MOREDEV_INFO,
                     "overrides": ENDO_MOREDEV_OVERRIDES_SRC},
    # 2026-12-26 终末地 2.0 前瞻问答（1985 cue，二校→三校净改 237 条中文行）
    #   endo-qa 规则层 + 1985 条中文终稿侧车（单行式，只覆盖中文行）；--endoqa 一键重跑。
    "endoqa": {"mode": "endo-qa", "info": ENDO_QA_INFO, "overrides": ENDO_QA_OVERRIDES_SRC},
    # 2026-12-06 明日方舟《Why Does Wlfmster Sound Incredible? (Arknights)》OST reaction
    #   （178 cue，英上中下双语）：bi 版式 + 178 条终稿侧车（中文\n英文双行式）
    "wlfmster": {"mode": "bi", "info": WLFMSTER_INFO, "overrides": WLFMSTER_OVERRIDES_SRC},
    # 2026-12-04 明日方舟 OST 人声曲世界杯 64강 2부（3992 cue，一校重译 3427 行 + 二校净改 83 行）
    "ark64v2": {"mode": "ak-ko-zh", "info": AK64V2_INFO, "overrides": AK64V2_OVERRIDES_SRC, "ko": True},
    # 2026-12-07 重返未来：1999 音乐会「众声漫游夜」韩语反应片（1099 cue，二校终稿）
    "reverse1999": {"mode": "reverse1999", "info": REVERSE1999_INFO, "overrides": REVERSE1999_OVERRIDES_SRC},
    # 2026-12-06 忘却前夜 841 cue 英文测评片（中文上/英文下）：morimens 规则 + 841 条终稿侧车
    "morimens": {"mode": "morimens", "info": MORIMENS_INFO, "overrides": MORIMENS_OVERRIDES_SRC},
    # 2026-12-07 《You're not crazy, there are TOO MANY Gacha Games Now》英文评述片
    #   （362 cue，中上英下）：too-many-gacha 规则 + 362 条终稿侧车
    "too-many-gacha": {"mode": "too-many-gacha", "info": TOO_MANY_GACHA_INFO,
                       "overrides": TOO_MANY_GACHA_OVERRIDES_SRC},
    # 2026-12-12 《Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!》
    #   （857 cue，中上英下）：gacha-f2p 规则 + 857 条终稿侧车；--gacha-f2p 一键重跑。
    "gacha-f2p": {"mode": "gacha-f2p", "info": GACHA_F2P_INFO,
                  "overrides": GACHA_F2P_OVERRIDES_SRC},
    # 2026-12-12 《The Perfect Collab Between Limbus Company and Arknights》
    #   1585 cue 联动解析片：limbus-ak 规则层 + 1585 条终稿侧车；--limbus-ak 一键重跑。
    "limbus-ak": {"mode": "limbus-ak", "info": LIMBUS_AK_INFO,
                  "overrides": LIMBUS_AK_OVERRIDES_SRC},
    # 2026-12-08 鸣潮公测PV首次反应（346 cue，中文在上/英文 ASR 在下）
    #   bi 规则层 + 346 条终稿侧车；--wuwaftw 一键重跑（dst=_en.zh_calibrated.srt）。
    "wuwaftw": {"mode": "bi", "info": WWFTW_INFO, "overrides": WWFTW_OVERRIDES_SRC},
    # 2026-12-08 战双七周年剧情回顾（410 cue，中上英下）
    #   pgr-7th 规则层 + 410 条终稿侧车；--pgr7 一键重跑（dst=_en.zh_calibrated_v2.srt）。
    "pgr7": {"mode": "pgr-7th", "info": PGR7_INFO, "overrides": PGR7_OVERRIDES_SRC},
    # 2026-12-09 鸣潮 3.8 主题曲《予以明日的花束》指弹翻弹（95 cue，一校重写 64 行 + 二校净改 6 行）
    #   bi 规则层 + 95 条终稿侧车；--bqt 一键重跑（dst=_en.zh_calibrated.srt，复跑逐字节一致）。
    "bqt": {"mode": "bi", "info": BQT_INFO, "overrides": BQT_OVERRIDES_SRC},
    # 2026-12-16 鸣潮 3.8 莉莉角色主题曲《予以明日的花束》作曲家 reaction（192 cue，中上英下）
    #   bi 规则层 + 192 条终稿侧车（中文\n英文双行式）；--lilyep 一键重跑（dst=_en.zh_calibrated_v2.srt，复跑逐字节一致）。
    "lilyep": {"mode": "bi", "info": LILYEP_INFO, "overrides": LILYEP_OVERRIDES_SRC},
    # 2026-12-24 鸣潮 3.8 莉莉角色 EP《Lily Grace》作曲家 reaction（145 cue，二校→三校净改 52 行）
    #   bi 规则层 + 145 条中文终稿侧车（单行式，只覆盖中文行）；--lilygrace 一键重跑（dst=【三校】…，复跑逐字节一致）。
    "lilygrace": {"mode": "bi", "info": LILYGRACE_INFO, "overrides": LILYGRACE_OVERRIDES_SRC},
    # 2026-12-25 明日方舟 EP《午夜钟敲十三下》作曲家 reaction（197 cue，二校→三校净改 146 行）
    #   bi 规则层 + 197 条中文终稿侧车（单行式，只覆盖中文行）；zh_first 固定首文本行为中文行；
    #   --akthirteen 一键重跑（dst=【三校】…，复跑逐字节一致）。
    "akthirteen": {"mode": "bi", "info": AKTHIRTEEN_INFO, "overrides": AKTHIRTEEN_OVERRIDES_SRC,
                   "zh_first": True},
    # 2026-12-16 《白银之城》第一章「焚尽灰姑娘」1편 韩中双语 reaction（10,056 cue）
    #   silver-palace-ko 规则层 + 10,056 条逐 cue 终稿侧车；--silverpalace 一键重跑。
    "silverpalace": {"mode": "silver-palace-ko", "info": SILVER_PALACE_KO_INFO,
                     "overrides": SILVER_PALACE_KO_OVERRIDES_SRC, "ko": True, "zh_first": True},
    # 2026-12-10 明日方舟《Can Not Wait For》OST reaction（87 cue，中上英下；二校净改 44 中 + 12 英）
    #   bi + 87 条终稿侧车；zh_first 固定首行中文（源 #5/#7/#9 中文槽在次行），
    #   fix_en 归一英文参考行（--fix-en 由 _RERUN 声明自动开启）；--akcnw 一键重跑。
    "akcnw": {"mode": "bi", "info": AK_CNW_INFO, "overrides": AK_CNW_OVERRIDES_SRC,
              "zh_first": True, "fix_en": True},
    # 2026-12-18 kukkikaze《The Story of Meeting Lowlight, The Face of Arknights》（525 cue）
    #   ak-lowlight 规则层 + 525 条终稿侧车；--lowlight 一键重跑（dst=_en.zh_calibrated.srt）。
    "lowlight": {"mode": "ak-lowlight", "info": AK_LOWLIGHT_INFO,
                 "overrides": AK_LOWLIGHT_OVERRIDES_SRC},
    # 2026-12-24 《Vtuber first impressions of Arknights character designs and making a tier list》
    #   ak-vtuber 规则层 + 2716 条终稿侧车；zh_first 固定首文本行为中文行；--akvtuber 一键重跑。
    "ak-vtuber": {"mode": "ak-vtuber", "info": AK_VTUBER_INFO,
                 "overrides": AK_VTUBER_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-26 《Vtuber first impressions…》首期（2559 cue，二校净改 21 行）
    #   ak-vtuber1 规则层 + 2559 条终稿侧车；zh_first 固定首文本行为中文行；--akvtuber1 一键重跑。
    "akvtuber1": {"mode": "ak-vtuber1", "info": AK_VTUBER1_INFO,
                  "overrides": AK_VTUBER1_OVERRIDES_SRC, "zh_first": True},
    # 2026-12-26 明日方舟 危机合约 #5「涤墨作战」620分 韩语实况（891 cue，二校→三校净改 192 行）
    #   ak-cc5 规则层 + 891 条中文终稿侧车（单行式，只覆盖中文行）；--akcc5 一键重跑（复跑逐字节一致）。
    "akcc5": {"mode": "ak-cc5", "info": AK_CC5_INFO,
              "overrides": AK_CC5_OVERRIDES_SRC},
    # 2026-12-26 《I Thought All Gacha Games Were the Same... I Was Wrong》二校（3590 cue，英上中下）
    #   gachasame 规则层 + 3590 条终稿侧车；--gachasame 一键重跑（复跑逐字节一致）。
    "gachasame": {"mode": "gachasame", "info": GACHA_SAME_INFO,
                  "overrides": GACHA_SAME_OVERRIDES_SRC},
}

# 模式 -> 无条件变体表 / 条件变体表（实体注册时的投影目标）
# ⚠ 字面量顺序被 kb._kb_view 的实体 modes 累积依赖（kb-export/lookup/lint 输出顺序），
#   不可改为字母序推导；与 MODE_REGISTRY 的 project_terms 由文件末守卫强制一致。
_MODE_TERM_TABLE = {
    "bi": "BILINGUAL_TERMS", "morimens": "MORIMENS_TERMS", "wuwa-ja": "JA_TERMS", "endo-ja": "JA_ENDFIELD_TERMS",
    "wuwa-ko": "KO_TERMS", "wuwa-40ko": "KO_TERMS", "wuwa-40ign": "KO_TERMS", "wuwa-40pv": "KO_TERMS", "wuwa-40main2": "KO_TERMS", "wwoc": "WWOC_TERMS", "endo": "ENDFIELD_TERMS", "wuwa-38ly": "KO_TERMS",
    "wuwa-40reveal": "BILINGUAL_TERMS",
    "wuwa-40anim": "BILINGUAL_TERMS",
    "wuwa-40vs": "BILINGUAL_TERMS",
    "wuwa-40sp": "BILINGUAL_TERMS",
    "wuwa-40anna": "BILINGUAL_TERMS",
    "wuwa-40heart": "BILINGUAL_TERMS",
    "wuwa-ign": "BILINGUAL_TERMS",
    "wuwa-40changes": "BILINGUAL_TERMS",
    "wuwa-40here": "BILINGUAL_TERMS",
    "wuwa-40yehaw": "BILINGUAL_TERMS",
    "wuwa-40cried": "BILINGUAL_TERMS",
    "wuwa-showcase": "WWSHOWCASE_TERMS",
    "ak": "AK_TERMS", "ak-ko": "AK_KO_TERMS", "ak-ko-zh": "AK_KO_TERMS", "zho": "ZH_ONLY_TERMS",
    "ak-lowlight": "AK_TERMS",
    "ak-vtuber": "AK_TERMS",
    "ak-vtuber1": "AK_TERMS",
    "ak-cc5": "AK_TERMS",
    "gachasame": "BILINGUAL_TERMS",
    "pgr-en": "PGR_EN_TERMS", "react": "REACT_TERMS",
    "endo-bi": "ENDFIELD_BI_TERMS", "endo-bi-en": "ENDFIELD_BI_TERMS", "endo-si": "ENDFIELD_BI_TERMS", "endo-moredev": "ENDFIELD_BI_TERMS", "endo-qa": "ENDFIELD_BI_TERMS", "endo-ko": "ENDFIELD_KO_TERMS",
    "pkm": "POKEMON_TERMS",
    "limbus": "LIMBUS_TERMS",
    "limbus-ak": "LIMBUS_AK_TERMS",
    "ffrs": "FFRS_TERMS",
    "pbz": "PBZ_TERMS",
    "ff14": "FF14_TERMS",
    "ssv": "SSV_TERMS",
    "ak-arcaea": "ARCAK_TERMS",
    "wwm": "WWM_TERMS",
    "gfl2": "GFL2_TERMS",
    "reverse1999": "REVERSE1999_TERMS",
    "silver-palace-ko": "SILVER_PALACE_KO_TERMS",
    "tga26": "TGA_TERMS",
    "pgr-ja": "JA_PGR_TERMS",
    # ak-ja 引擎用 AK_TERMS∪AK_JA_TERMS 合并表，投影只登记增量那张
    "ak-ja": "AK_JA_TERMS",
    "bnb-ja": "BILINGUAL_TERMS",
    "bnb-ja2": "BILINGUAL_TERMS",
    "too-many-gacha": "TOO_MANY_GACHA_TERMS",
    "gacha-f2p": "GACHA_F2P_TERMS",
    "pgr-7th": "PGR7_TERMS",
}

_MODE_CTX_TABLE = {
    "bi": "CONTEXT_MAP", "morimens": "MORIMENS_CONTEXT", "wuwa-ja": "JA_CONTEXT", "endo-ja": "JA_ENDFIELD_CONTEXT",
    "wuwa-40reveal": "CONTEXT_MAP",
    "wuwa-40anim": "CONTEXT_MAP",
    "wuwa-40vs": "CONTEXT_MAP",
    "wuwa-40sp": "CONTEXT_MAP",
    "wuwa-40anna": "CONTEXT_MAP",
    "wuwa-40heart": "CONTEXT_MAP",
    "wuwa-ign": "CONTEXT_MAP",
    "wuwa-40changes": "CONTEXT_MAP",
    "wuwa-40here": "CONTEXT_MAP",
    "wuwa-40yehaw": "CONTEXT_MAP",
    "wuwa-40cried": "CONTEXT_MAP",
    "wuwa-showcase": "CONTEXT_MAP",
    "ak-ko": "AK_KO_CONTEXT", "ak-ko-zh": "AK_KO_CONTEXT", "wuwa-ko": "KO_CONTEXT", "wuwa-40ko": "WW40KO_CONTEXT", "wuwa-40ign": "WW40IGN_CONTEXT", "wuwa-40pv": "WW40PV_CONTEXT", "wuwa-40main2": "WW40MAIN2_CONTEXT", "ak": "AK_CONTEXT", "ak-lowlight": "AK_CONTEXT", "ak-vtuber": "AK_CONTEXT", "ak-vtuber1": "AK_CONTEXT", "ak-cc5": "AK_CONTEXT", "gachasame": "CONTEXT_MAP", "wuwa-38ly": "WUWA38LY_CONTEXT",
    "endo-ko": "ENDFIELD_KO_CONTEXT", "pkm": "POKEMON_CONTEXT",
    "wwoc": "WWOC_CONTEXT",
    # endo 不建槽：单语片源每 cue 仅一行，ref 即该中文行本身，英文锚定永不命中
    "endo-bi": "ENDFIELD_BI_CONTEXT",
    "endo-bi-en": "ENDFIELD_BI_CONTEXT",
    "endo-si": "ENDFIELD_BI_CONTEXT",
    "endo-moredev": "ENDFIELD_BI_CONTEXT",
    "endo-qa": "ENDFIELD_BI_CONTEXT",
    "limbus": "LIMBUS_CONTEXT",
    "limbus-ak": "LIMBUS_AK_CONTEXT",
    "ffrs": "FFRS_CONTEXT",
    "pbz": "PBZ_CONTEXT",
    "ff14": "FF14_CONTEXT",
    "pgr-ja": "JA_PGR_CONTEXT",
    "ak-ja": "AK_JA_CONTEXT",
    "pgr-en": "PGR_EN_CONTEXT",
    "ssv": "SSV_CONTEXT",
    "ak-arcaea": "ARCAK_CONTEXT",
    "wwm": "WWM_CONTEXT",
    "gfl2": "GFL2_CONTEXT",
    "tga26": "TGA_CONTEXT",
    "bnb-ja": "CONTEXT_MAP",
    "bnb-ja2": "CONTEXT_MAP",
    "too-many-gacha": "TOO_MANY_GACHA_CONTEXT",
    "gacha-f2p": "GACHA_F2P_CONTEXT",
    "pgr-7th": "PGR7_CONTEXT",
    "silver-palace-ko": "SILVER_PALACE_KO_CONTEXT",
}

_MODE_NAMES = {
    "bi": "中英双语", "wuwa-ja": "鸣潮-日语", "endo-ja": "终末地-日语",
    "wuwa-ko": "鸣潮-韩语", "wuwa-40ko": "鸣潮-4.0韩语", "wuwa-40ign": "鸣潮-4.0IGN", "wuwa-40pv": "鸣潮-4.0新地区PV", "wuwa-40main2": "鸣潮-4.0主线第2部分韩语", "wwoc": "综合手游OST", "endo": "终末地", "wuwa-38ly": "鸣潮-3.8利亚姆韩语",
    "wuwa-40reveal": "鸣潮-4.0新联邦实机",
    "wuwa-40anim": "鸣潮-4.0IGN实机reaction",
    "wuwa-40vs": "鸣潮-4.0对原神论战",
    "wuwa-40sp": "鸣潮-4.0前瞻通讯",
    "wuwa-40anna": "鸣潮-4.0安娜直播reaction",
    "wuwa-40heart": "鸣潮-4.0沙多里斯主题曲reaction",
    "wuwa-ign": "鸣潮-IGN专访reaction",
    "wuwa-40changes": "鸣潮-4.0ChangesEverything reaction",
    "wuwa-40here": "鸣潮-4.0HERE WE GO reaction",
    "wuwa-40yehaw": "鸣潮-4.0YEE-HAW reaction",
    "wuwa-40cried": "鸣潮-4.0主线第2部分reaction",
    "wuwa-showcase": "鸣潮-全角色战斗演示",
    "ak": "明日方舟", "ak-ko": "明日方舟-韩语", "ak-ko-zh": "明日方舟-韩语歌词", "zho": "中文行专属",
    "ak-lowlight": "明日方舟-海猫见面记",
    "ak-vtuber": "明日方舟-VTuber看设计排梯度",
    "ak-vtuber1": "明日方舟-VTuber看设计排梯度(首期)",
    "ak-cc5": "明日方舟-危机合约#5实况",
    "gachasame": "抽卡游戏都一样？二校",
    "pgr-en": "战双-英文", "react": "音乐点评", "endo-bi": "终末地-双语", "fix-en": "英文参考行修正",
    "endo-bi-en": "终末地-英上双语",
    "endo-si": "终末地-祀与阿莱克琉斯",
    "endo-moredev": "终末地-开发者应向终末地学习",
    "endo-qa": "终末地-2.0前瞻问答",
    "endo-ko": "终末地-韩语", "pkm": "宝可梦城镇主题",
    "limbus": "边狱巴士",
    "limbus-ak": "边狱公司×明日方舟联动",
    "ffrs": "最终幻想：共鸣",
    "pbz": "影之刃零",
    "ff14": "最终幻想14",
    "pgr-ja": "战双-日语",
    "ak-ja": "明日方舟-日语",
    "ssv": "星之救援者",
    "ak-arcaea": "明日方舟-Arcaea",
    "tga26": "TGA 2026 游戏大奖",
    "wwm": "燕云十六声",
    "gfl2": "少女前线2：追放",
    "reverse1999": "重返未来：1999-音乐会",
    "silver-palace-ko": "白银之城-韩语",
    "morimens": "忘却前夜",
    "bnb-ja": "不完全燃烧-日语",
    "bnb-ja2": "不完全燃烧-日语1300",
    "too-many-gacha": "抽卡游戏泛滥",
    "gacha-f2p": "2026 热门抽卡 F2P 友好度排行",
    "pgr-7th": "战双-七周年剧情回顾",
}


# =============================================================
# 一致性守卫：MODE_REGISTRY 是声明真源，三视图是保序字面量镜像。
#   新增/修改模式时两处必须同步（值相等，顺序无关）；不一致即导入失败，
#   防止注册表与投影表静默打架。引擎 terms/ctx 与投影 project_* 故意不同
#   （akja 合并表 vs 增量投影、zel/hsr 有引擎表无投影槽），守卫只校验投影字段。
# =============================================================
def _check_registry_layers():
    """P2-1 图层字段守卫：四条新字段必须齐全且取值合法。

    2026-11-24 起引擎的版式分发、图层开关、片源识别、缺省侧车全部只读本表，
    因此这四字段写成非法值（拼错的 layout / 未知 layer token / 两个 override 槽 /
    非 tuple 的 markers）必须在 import 期炸掉，而不是运行期静默降级。
    """
    for m, e in MODE_REGISTRY.items():
        for f in ("layout", "layers", "markers", "sidecar"):
            if f not in e:
                raise SystemExit(f"MODE_REGISTRY[{m!r}] 缺字段 {f!r}（P2-1 图层驱动必填）")
        if e["layout"] not in LAYOUTS:
            raise SystemExit(
                f"MODE_REGISTRY[{m!r}].layout={e['layout']!r} 非法，可选 {LAYOUTS}")
        layers = e["layers"]
        if not isinstance(layers, (tuple, list)) or not layers:
            raise SystemExit(f"MODE_REGISTRY[{m!r}].layers 必须是非空 tuple/list")
        unknown = [x for x in layers if x not in LAYER_TOKENS]
        if unknown:
            raise SystemExit(f"MODE_REGISTRY[{m!r}].layers 含未知图层 {unknown}")
        ov = [x for x in layers if str(x).startswith("override:")]
        if len(ov) > 1:
            raise SystemExit(f"MODE_REGISTRY[{m!r}].layers 只能有一个 override 槽，实得 {ov}")
        if ov and e["layout"] not in ("first_zh", "ref_first", "bilingual", "ko_zh", "ak_zh", "sidecar"):
            raise SystemExit(
                f"MODE_REGISTRY[{m!r}] layout={e['layout']} 不支持侧车覆盖，却声明 {ov[0]}")
        if e["layout"] == "sidecar" and not ov:
            raise SystemExit(f"MODE_REGISTRY[{m!r}] layout=sidecar 必须声明 override 槽")
        if "override_nocjk" in layers and not ov:
            raise SystemExit(f"MODE_REGISTRY[{m!r}] override_nocjk 需配合 override:*")
        if "override_single" in layers and not ov:
            raise SystemExit(f"MODE_REGISTRY[{m!r}] override_single 需配合 override:*")
        if "word_map" in layers and e["layout"] != "bilingual":
            raise SystemExit(f"MODE_REGISTRY[{m!r}] word_map 仅 bilingual 版式可用")
        if not isinstance(e["markers"], (tuple, list)):
            raise SystemExit(f"MODE_REGISTRY[{m!r}].markers 必须是 tuple/list")
        if e["sidecar"] is not None and not isinstance(e["sidecar"], str):
            raise SystemExit(f"MODE_REGISTRY[{m!r}].sidecar 必须是 str 或 None")


def _check_registry_consistency():
    proj_t = {m: e["project_terms"] for m, e in MODE_REGISTRY.items() if e["project_terms"]}
    proj_c = {m: e["project_ctx"] for m, e in MODE_REGISTRY.items() if e["project_ctx"]}
    proj_n = {m: e["name"] for m, e in MODE_REGISTRY.items() if e["name"]}
    for label, proj, view in (("project_terms/_MODE_TERM_TABLE", proj_t, _MODE_TERM_TABLE),
                              ("project_ctx/_MODE_CTX_TABLE", proj_c, _MODE_CTX_TABLE),
                              ("name/_MODE_NAMES", proj_n, _MODE_NAMES)):
        # 2026-12-08：视图允许含「同步增量先到、注册表尚未合并」的多余条目
        #   （如远端已下发 wuwa-38ly 三视图、本地 MODE_REGISTRY 还没有该模式）。
        #   这类多余项不参与运行期查表，不应阻断导入；仍严格校验注册表条目的
        #   缺失与取值不一致。
        missing = sorted(set(proj) - set(view))
        diff = sorted(k for k in proj if k in view and proj[k] != view[k])
        if missing or diff:
            raise SystemExit(
                f"MODE_REGISTRY 与视图不一致 [{label}]：注册表缺视图 {missing} / "
                f"值不同 {diff}")


_check_registry_consistency()
_check_registry_layers()

