# -*- coding: utf-8 -*-
"""术语/实体数据表

源：subtitle_calib_merged.py L6542-L7171 @ 97d7d463（2026-10-24 冻结快照）
"""
import io
import os
import re
import shutil
import sys
import unicodedata

# 裸键表在 calibrate() 内惰性编译（_compile_map 定义于本文件后部，模块级不可用）

# =============================================================
# 3.1b2 ERROR 占位行批量回填（2026-09-10，명일방주 PV 월드컵 112강 _ko_auto 谷歌翻译）
#   源文件 5031 处 "ERROR" 占位（一些 cue 拆成多行共覆盖 5606 序号），经韩语 ASR
#   重译后以 ERROR行_中文映射.json 回填到首文本列，保留第二行韩语原文。
#   步骤一：ak_ko_err_extract.py 提取 ERROR 序号/时间轴/韩语行 -> ERROR行_提取.tsv
#   步骤二：分批翻译写入 side_001.tsv ~ side_029.tsv（Tab分隔）-> ERROR行_中文映射.json
#   步骤三：merge_final.py 按序号回填，字节级校验：cue 数、序号、时间轴与备份全等，
#     保持 CRLF 换行、无 BOM。对照清册见 对照_PV世界杯_ERROR行.tsv。
#   可确认的官方专名（频率高者）：干员/博士/凯尔希/特蕾西娅/罗德岛/拉芙希妮/
#     临光/瑕光/夜刀/谢拉格/叙拉古/乌萨斯(俄罗斯/苏联主题PV)/萨卡兹/维什戴尔/
#     泥岩/炎熔/赫默/煌/灰烬/傀影/幽灵鲨/霜华/驮兽/龙门/迷迭香。
#   不确定/保留项：语料多为主播 ASR 口语闲聊，机翻专名（如距 雷瓦 相关、스노우샤인
#     Snowshine 等）无官方中文时而保留原文，切勿强行音译进全局表以防误伤。
# =============================================================

# =============================================================
# 3.1c1 流水线 merge --fix 的跨段统一表（2026-08-31 沉淀自 ak_newplayer_qa_calib
#     merge_rebuild.py FIXES；该 6 条既不在 AK_TERMS（未命中=无色差输入），又需在
#     回填后整句统一，故选做 merge 阶段的可选规范化，原 AK 侧车已含人工产物故不双叠）
# =============================================================
MERGE_FIXES = [
    ("巫师", "维什戴尔"),        # Wizard/Wizardell = Wisadel
    ("巫泽尔", "维什戴尔"),      # Wizardell
    ("特蕾迪亚", "酒神"),        # Tradia = Tragodia
    ("可露希尔", "克洛丝"),      # closure = Kroos（抽卡语境）
    ("阿雷迪亚", "arkpedia"),    # Aredia = arkpedia（网站）
    ("夏·新约", "新约能天使"),   # Xia the new covenant
]


# =============================================================
# 3.1c 中文行专属英文噪音替换（2026-08-31 并入 apply_zh_only.py，复用模式 --zho）
#    仅改每个 cue 的首中文行，绝不动英文/参考行；因为 key 原串同时存在于英文行，
#    若写进 ENDFIELD_TERMS/ENDFIELD 全文本遍历会污染英文行，故须独立中文行专属模式。
#    2026-08-31 从终末地评论片（endo_wwstate/endo_state_comments 两处同逻辑）沉淀：
#      Genchin Impact->原神、Nfield(s)->终末地
# =============================================================
ZH_ONLY_TERMS = {
    # 中文行残留的英文游戏名噪音 -> 官方中文（原串同时出现在英文权威行，勿入其它术语表）
    "Genchin Impact": "原神",
    "Nfields": "终末地",
    "Nfield": "终末地",
    # 2026-09-10 ko PV 世界杯（명일방주 PV 월드컵 112강）二次校准：中文首行残留的
    # 明日方舟官方名词英文/音译 -> 官方中文（子代理按 PRTS 等权威源核实）：
    "恩菲尔德": "终末地",                  # Endfield 明日方舟：终末地
    "Mureung": "武陵",                    # 终末地炎国区域（무릉）
    "Mudrock": "泥岩",                    # 重装干员（雇佣兵希瓦）
    "Melantha": "玫兰莎",                  # 近卫干员 N009
    "Majella": "麦哲伦",                  # 辅助/医疗干员（黎博利）
    "Melansarae": "麦哲伦",
    "Magellan": "麦哲伦",
    "Crown Slayer": "弑君者",            # 近卫干员 柳德米拉
    "Guiding Ahead": "吾导先路",          # SideStory（凯尔希，勿译长夜临光）
    "Under Tides": "覆潮之下",            # SideStory（伊比利亚/深海）
    "Undertides": "覆潮之下",
    "Undertide": "覆潮之下",
    "Walk in the Dust": "遗尘漫步",        # SideStory（凯尔希/异客，哥伦比亚）
}


# =============================================================
# 3.1d 音乐/演唱点评通用术语（模式 --react，2026-09-09 新增）
#    源自《Opera Singer Critiques Libera Me From Hell》二次校准（官方中文已检索）：
#      Mori Calliope->森美声（hololive EN 官译）；
#      Elizabeth Rose Bloodflame->伊丽莎白·露丝·布拉德弗雷姆（萌百/官方罗马音）；
#      Gurren Lagann->天元突破红莲螺岩；"Libera Me From Hell" 为拉丁语歌名保留英文。
#    并沉淀声乐/演唱类常用机翻错词（软腭/颤音/换气/高音区/转调/滑音/咏叹调/直声…）。
#    与游戏术语表互斥；仅当显式传 --react 时才套用，避免污染其它片源。
#    注释标注“歧义键”者只在本批演唱语境下正确，慎于它类字幕复用以免误改本义。
# 用法：python subtitle_calib_merged.py <input.srt> --react --out out.srt --report diff.md
# =============================================================
REACT_TERMS = {
    # ---- 人名 / 歌名 / 片名（官方中文）----
    "莫里·卡利俄珀 (Mori Calliope)": "森美声 (Mori Calliope)",
    "莫里·卡利俄珀": "森美声",
    "莫里·卡利彭": "森美声",
    "卡利彭": "森美声",
    "莫里": "森美声",            # 仅指 Mori Calliope 的口语称呼“Mori”
    "伊丽莎白·罗斯·血焰": "伊丽莎白·露丝·布拉德弗雷姆",
    "伊丽莎白·罗丝·血焰": "伊丽莎白·露丝·布拉德弗雷姆",
    "罗斯·血焰": "露丝·布拉德弗雷姆",
    "罗丝·血焰": "露丝·布拉德弗雷姆",
    "血德的": "露丝·布拉德弗雷姆的",
    "格伦·洛根": "天元突破红莲螺岩",
    "古兰贷款": "天元突破红莲螺岩",
    "古林·洛根": "天元突破红莲螺岩",
    "Grun Logan": "天元突破红莲螺岩",
    "Guran Logan": "天元突破红莲螺岩",
    "Gurin Logan": "天元突破红莲螺岩",
    "Liidame": "Libera Me From Hell",
    "利比达姆": "Libera Me From Hell",
    # ---- 声乐 / 演唱通用机翻错词 ----
    "测量 VB": "克制的颤音",
    "VBR": "颤音（Vibrato）",   # vibrato 之 ASR 缩写
    "verd": "颤音",
    "软托盘": "软腭",            # soft palate；歧义键（“托盘”实为“腭”之误）
    "上层寄存器": "高音区",
    "直语": "直声",              # straight tone
    "更改密钥": "转调",          # change key
    "一部分是球场": "一部分在于音高",   # pitch
    "还有很多幻灯片": "还有很多滑音",     # slides ≈ glissando
    "歌剧艾莉亚": "歌剧咏叹调",  # aria
    "杂乱的歌声": "歌剧式演唱",  # operatic
    "干净的oporatic": "干净的歌剧演唱",
    "远离标准的 oporadic": "远离标准的歌剧式唱法",
    "过度发音和宣告": "过度咬字和清晰的吐字",   # overarticulation & enunciation
    "我喜欢咬一口": "我喜欢那种咬字的力度",       # bite of the text；歧义键
    "重新列出它": "再重听一遍",  # relist ≈ relisten
    "10,00%": "100%",
    "凉爽的": "很酷",            # cool；歧义键（温度义的“凉爽”会被误改）
    "谈论两个非常非常的谎言": "聊聊两位非常非常有才华的人（的演绎）",
    "对抗权力。触摸不可触摸的东西": "对抗强权。触摸那不可触碰之物",
    "排，排，对抗力量，就像这样": "划呀，划呀，对抗那力量，就像这样",
    "权力给窥视者。电源为": "力量属于大家。力量为",
    # ---- 2026-09-14 终末地音乐 reaction 片沉淀 ----
    # 片源：《Music Composer Reacts - Alleikhreos Boss Theme (Arknights: Endfield)》
    #   （Everything Fantasy 频道，英语原声 + 谷歌翻译，468 cue；逐 cue 整行覆盖 400 处，
    #    verify 全通过。完整流程见 skill `subtitle-calib-script`。）
    # 官方依据（已检索）：终末地 1.4 最终 BOSS 官方中文＝阿莱克琉斯（千夫长），
    #   主题曲作曲 Crywolf / YMIR、演唱 Crywolf（《众生行记》OST 曲 7 ＝
    #   Somniomancer [null set]，Crywolf，2025-05-04 塞壬唱片-MSR）。
    # 戒律：本片机翻误形绝大部分是**通用中文词**——梦舞者/嗜睡/索曼瑟/歌曼/老板/钥匙/
    #   希米尔/埃米尔/蝙蝠/未成年/通俗圣经/教堂台阶——按硬契约第 4 条**一律不入表**
    #   （会误伤正常语境），只能逐 cue 侧车整行覆盖；下面只收非正常中文词的安全键。
    "冷狼": "Crywolf", "哭狼": "Crywolf",   # crywolf 机翻直译；社区昵称恰为"哭狼"，字幕仍统一保留英文名
    "梦巫师克雷沃尔夫": "Crywolf", "克雷沃尔夫": "Crywolf",
    "我们改变了钥匙": "我们转调了",          # change key 机翻直译（长键，避免误伤"钥匙"本义）
    # ---- 2026-09-21 gacha 争议片《Gacha Games Are Soulless Copies Of Actual Games》沉淀 ----
    # 片源：英语原声 + 谷翻，694 cue（每 cue 恰 2 行：中文 + 英文参考行），主题为
    #   「抽卡游戏(gacha)是否是现实游戏『无灵魂复制品』」的辩论，大量游戏/角色专名。
    # 处理：extract→逐 cue 对着英文参考行整行重写中文→二次检索官方中文后精修；verify+length 全过。
    # 官方依据（均已检索确认）：
    #   Noticefall / Nodusfall = 米哈游新作《源初之结》（类怪物猎人多人共斗 ARPG，Gamescom 2026 首曝，
    #     被指像《艾尔登法环》+《怪物猎人》）；Ananta = 网易《无限大》（Naked Rain，
    #     与 Hotta Studio 的 NTE《异环》是两款不同作品，2026-10-26 官方复核订正）；
    #   Duet Night Abyss(DNA) = 英雄游戏《二重螺旋》（Pan Studio，被指抄袭 Warframe）；
    #   Mighty = 万敌（崩坏：星穹铁道角色，与 Fate 吉尔伽美什立绘撞车引争议）；
    #   Jane Doe = 简·杜（绝区零）；Uncus/Unctus = Eunectes 森蚺（明日方舟萨尔贡重装，盾+斧+机甲）。
    # 戒律：以下键均为**英文专名/特殊串**，作源键安全；替换目标不带书名号（中文行若已用《》包裹会自动衔接）。
    #   ⚠️ DNA / 深空之眼 **不在此表**——"DNA"是通用词（脱氧核糖核酸，本片就有"脱氧核糖核酸"直译）、
    #      "深空之眼"是真实游戏（Aether Gazer）官方名，裸键会误伤正常语境；
    #      它们已通过下方 `REACT_CONTEXT` 参考行佐证机制（英文 \bDNA\b / D Night Abyss 命中才替换）安全入表。
    "Noticefall": "源初之结", "notice fall": "源初之结", "Nodusfall": "源初之结",
    "Neverness to Everness": "异环", "NTE": "异环",       # NTE 官方中文《异环》（长键先行）
    "Ananta": "无限大",                                   # Ananta 官方中文《无限大》，勿与 NTE 混
    "Jane Doe": "简·杜",
    "Mighty": "万敌",
    "Uncus": "森蚺", "Unctus": "森蚺",
    # ---- 2026-10-22 鸣潮 OST reaction 二校（官方 credit 全名 / Persona 中文化）----
    "奥巴代亚·布朗-比奇": "Obadiah Brown-Beach",
    "奥巴代亚·布朗": "Obadiah Brown-Beach",
    "奥巴代亚布朗": "Obadiah Brown-Beach",
    "Persona音乐": "《女神异闻录》音乐",
    "Persona 音乐": "《女神异闻录》音乐",
    # --- 2026-10-27 Back from Vacay 音乐点听（音乐分析/官方名）---
    "Beer Leos": "柏辽兹", "symphony fantastic": "《幻想交响曲》",
    "Alzo Sarathustra": "《查拉图斯特拉如是说》", "harps accord": "大键琴",
    "Heart Seal": "HEARTSTEEL", "Kayla Mena Kyn": "凯恩",
    "Moonlight Wilderness": "Moonlit Wilderness",
    "Final Fantasy Residence": "最终幻想：共鸣",
    "Gundam Rogue Orbit": "GUNDAM 异轨征途",
    "Mongol Star Dive": "魔御：STAR DIVE", "Mongil Star Dive": "魔御：STAR DIVE",
    "Silver Palace": "白银之城", "Drippy": "拙皮",
    "Wizardry Proving Grounds of the Mad Overlord": "巫术：狂王的试炼场",
    # --- 2026-11-19 游戏音乐点听二校（GTA / Soulframe / 作曲名）---
    # 官方依据：GTA 官方中文《侠盗猎车手》（Rockstar）；Soulframe 官方简中
    #   《祖灵战甲》（soulframe.com/zh-hans）；Mick Gordon 采用通用中文名“米克·戈登”。
    # 长键先行：带《》形式在前，避免已加书名号的中文行出现双书名号。
    "《GTA 6》": "《侠盗猎车手6》",
    "《GTA》": "《侠盗猎车手》",
    "GTA 6": "侠盗猎车手6",
    "GTA": "侠盗猎车手",
    "《Soulframe》": "《祖灵战甲》",
    "Soulframe": "祖灵战甲",
    "Mick Gordon": "米克·戈登",
    "soundscape": "声景",
    # 2026-11-24 前缀冲突闸门：实体变体 Roya（罗伊族）倒序切碎 Royanes，补长键收口
    "Royanes": "罗伊族",
    # ---- 2026-12-07 K/DA《VILLAIN》英文 reaction 二校回灌 ----
    #   官方中文：K/DA（官方写法带斜杠，勿写 KDA）、伊芙琳、麦迪逊·比尔、
    #     金·佩特拉斯、《FIRESTARTER（燃）》；VILLAIN 官方中文物料保留英文标题。
    #   只收英文专名/声乐术语安全键；KDA→K/DA、Evelynn 错形与曲名走 REACT_CONTEXT 锚定。
    "Madison Beer": "麦迪逊·比尔",
    "Kim Petras": "金·佩特拉斯",
    "Evelynn": "伊芙琳",
    # 声乐/演唱术语（本片实测机翻/直译）
    "breath work": "气息运用", "breathwork": "气息运用",
    "lilt": "抑扬顿挫", "vocalism": "声乐发声",
    # 2026-12-21 前缀冲突闸门：预训练为露希尔新增 reaction 投影后，Luciel 会切碎洛瑟菈官方错形长键 Luciela，补长键收口
    "Luciela": "洛瑟菈",
}

# 用法：python subtitle_calib_merged.py --react <input.srt> --out out.srt
#   --react 与游戏模式互斥；仅套用 REACT_TERMS 统一首中文行（不动英文/参考行）。

# 3.1e reaction 片「参考行佐证」歧义词表（2026-09-21 新增，仅 --react 生效）
# =============================================================
# 与 REACT_TERMS 的区别：REACT_TERMS 是无条件子串替换（适合英文专名键）；
# 这里收的是**歧义中文词**——裸键会误伤正常语境，必须等英文参考行命中正则才替换。
# 结构：[(英文正则, 中文错误形式, 中文正确形式)]，与 CONTEXT_MAP 同构。
# 应用时机：在 REACT_TERMS 替换之后，仅当该 cue 的英文参考行命中正则且中文行含错误形式才替换。
# 2026-09-21 gacha 争议片沉淀（官方依据见 REACT_TERMS 注释块）：
#   DNA = Duet Night Abyss《二重螺旋》——但 "DNA" 是通用词（脱氧核糖核酸，本片就有直译），
#     且 "DNA Tower Fantasy"（二重螺旋+幻塔）也以 DNA 打头，必须英文 \bDNA\b 佐证；
#   「深空之眼」是真实游戏（Aether Gazer）官方名，本片却是 Duet Night Abyss 的 ASR 误听
#     （英文 D Night Abyss = Duet Night Abyss），须英文佐证才敢替换。
REACT_CONTEXT = [
    (r"\bDNA\b", "DNA", "《二重螺旋》"),
    (r"\bDNA\b", "脱氧核糖核酸", "《二重螺旋》"),
    (r"[Dd] ?[Nn]ight ?[Aa]byss", "深空之眼", "《二重螺旋》"),
    # --- 2026-10-27 Back from Vacay 二次校准 ---
    (r"Heart Seal|Seal song", "封印之歌", "HEARTSTEEL"),
    (r"\bMorta\b|\bMohrta\b", "Morta", "默尔塔"),
    (r"\bNouni\b|\bNi no Kuni\b", "努尼", "二之国"),
    # --- 2026-11-03 终末地 1.4「向渊行」鼓手演绎片（The8BitDrummer，127 cue，--react 基线 0 命中）---
    # 官方曲目 credit 证实阿莱克琉斯战曲的人声是**拉丁语 + 英语嘶吼**（拉丁词取自维吉尔
    #   《埃涅阿斯纪》VII："Flectere si nequeo superos, Acheronta movebo"）⇒ 声乐语境下
    #   shrieking 应作「嘶吼」，谷翻按日常义出「尖叫」。「尖叫」是常用词，禁裸键（硬契约第 4 条），
    #   只按英文参考行 shriek 锚定；替换后量词/句式无需联动，故这条是"语法自洽"的锚定。
    # ⚠ 同片 `big bat`↔`big beat`（ASR 近音，#24）**刻意不入表**：裸换会留下
    #   「一只大重拍」这类量词错配，句子仍不通——属句级问题，按戒律留逐 cue 侧车整行重写。
    (r"shriek", "尖叫", "嘶吼"),
    # --- 2026-12-07 K/DA《VILLAIN》二校：官方写法/曲名（仅英文参考行锚定）---
    #   KDA 也是通用战绩缩写，禁裸键；英文行出现 K/DA 或 KDA 时才把中文 KDA 收口为官方 K/DA。
    (r"\bK\s*/?\s*DA\b", "KDA", "K/DA"),
    #   伊芙琳错形只在英文行出现 Evelynn 时收口（Evelyn 单 n 是常见人名，不裸键）。
    (r"\bEvelynn\b", "伊芙林", "伊芙琳"),
    (r"\bEvelynn\b", "艾芙琳", "伊芙琳"),
    (r"\bEvelynn\b", "伊芙莲", "伊芙琳"),
    #   FIRESTARTER 官方中文名《FIRESTARTER（燃）》；中文行已写《燃》/全名时不重复替换。
    (r"\bFIRESTARTER\b|\bFire\s*Starter\b", "火种", "《FIRESTARTER（燃）》"),
    (r"\bFIRESTARTER\b|\bFire\s*Starter\b", "Fire Starter", "《FIRESTARTER（燃）》"),
]


# =============================================================
# 3.1f 《崩坏：星穹铁道》（HSR）片源术语表（模式 --hsr，2026-10-20 新增）
# =============================================================
# 片源：《WuWa Player REACTS To EVERY HSR Animated Short (It Was Epic)》——鸣潮玩家
#   AmethystAbrams 反应崩铁 12 部官方动画短片，英语原声 + 谷歌翻译中文，684 cue，
#   每 cue 恰 2 文本行（首中文、次英文参考行），CRLF、无 BOM。
#   此前工具箱**没有任何崩铁资产**：--react 命中 0；--bi 会把崩铁语境误改成鸣潮/终末地
#   专名（实测 13 处，其中「骑士们->明日方舟们」4 处、「罪孽->心月狐孽」2 处、「幽灵骑士->
#   幽灵隧者」等全是误伤），故必须独立建表并按模式隔离。
# 官方依据（2026-10-20 联网检索：米哈游官网公告 / 星穹铁道 BWIKI 官方视频页 / 萌娘百科 /
#   维基百科「遐蝶」「黄泉」/ 豆瓣短片条目原文简介）：
#   动画短片 12 部（发布顺序）：「飞光」(景元·彦卿·镜流)、「玄黄」(丹恒·饮月/丹枫)、
#     「永劫轮舞」(黄泉·黑天鹅)、「格拉默的余烬」(流萤·卡芙卡)、「清闲自在身」(景元·飞霄·
#     椒丘·怀炎)、「银河忍法帖•乱武驱魔破邪斩月之卷」(乱破)、「大黑塔的魔法厨房」、
#     「那安息的长夜」(遐蝶)、「跋涉」(丹恒·腾荒)、「你好，世界」、「这游戏还能不能玩了？」
#     (银狼LV.999)、「听！狂欢在那神佑的山巅」(白厄)。
#   世界观：星神(Aeon)／令使(Emanator)／绝灭大君(Lord Ravager，「焚风」「幻胧」等)／
#     反物质军团／云骑军／仙舟「罗浮」／魔阴（身）／长生种／流光忆庭／假面愚者／无名客／
#     星际和平公司／巡海游侠／星穹列车／匹诺康尼／翁法罗斯／格拉默／母虫／女皇陛下／
#     阮·梅（中点为官方写法）／乱破（Rappa，ASR 常吞成 rapper）／银狼LV.999。
# 【硬契约第 4 条】本片大量机翻错形是**通用中文词**（银河战士/亚伦/说唱歌手/东方/赫拉/
#   永恒/阿翁/努克/快递队伍/回忆花园/恐慌篇章/玛拉），裸键必误伤，一律走 HSR_CONTEXT
#   英文参考行锚定；下面只收**专名级、非正常中文词**的安全键（含英文噪音键，谷翻常把
#   它们原样留在中文行里）。
HSR_TERMS = {
    # ---- 阵营 / 组织 ----
    "地狱公爵": "绝灭大君·焚风",          # Duke Inferno（谷翻按字面译）
    "歼灭帮": "反物质军团", "毁灭帮派": "反物质军团",
    # ---- 角色名音译错形 -> 官方中文 ----
    "卡斯特鲁斯": "遐蝶", "卡斯特里斯": "遐蝶",   # Castorice（Caster/Casterus 太短，不收）
    "圣波姆": "帕姆",                       # St Pom pom
    "赫特": "黑塔", "赫特尔": "黑塔",       # Herter/Herta
    #   二次校准补（2026-10-20，同片 #426/#427 实证）：官方「黑塔」是四星**人偶**，
    #   五星成年形态另有专名**大黑塔**；机翻只会写"赫特/黑塔"，故必须收这三条长键，
    #   且要排在「赫特」之前（_replace_report 长键降序），否则会先被短键拆成"黑塔娃娃"。
    "五星级赫特": "大黑塔", "四星级赫特": "四星黑塔", "赫特娃娃": "黑塔人偶",
    "罗恩·梅": "阮·梅", "罗恩梅": "阮·梅", "阮梅": "阮·梅",
    "敦恒": "丹恒", "丹洪": "丹恒", "东恒": "丹恒",   # Dunhung/Dan Hung
    "景流": "镜流", "景柳": "镜流",         # Jinglyu
    "金君": "景元",                          # Jinguen
    "菲南": "白厄",                          # Phainon
    "埃利奥": "艾利欧",                      # Elio（星核猎手首领）
    "Kuffka": "卡芙卡", "Nook": "纳努克",   # 中文行里的英文噪音
    # ---- 仙舟 / 世界观专名 ----
    "西恩霍": "仙舟", "云骑士": "云骑军",   # Cienjo / cloud knight
    "格拉姆母亲": "格拉默", "格拉姆之母": "格拉默",   # Glamoth 被 ASR 拆成 Glam's mother
    "虫群母亲": "母虫", "虫群妈妈": "母虫",
    "发散者": "令使",                        # Emanator
    # ---- 片名 / 作品名 ----
    "黑色四叶草": "黑色五叶草",             # Black Clover 官方简体
    "恶魔泣": "鬼泣",                        # Devil May Cry
    "Panicon": "匹诺康尼",
    "Hongkey Starl": "崩坏：星穹铁道", "Hankai Starl": "崩坏：星穹铁道",
    "半海星": "星穹铁道",                    # Hankai Starl 的汉字化
}


# 3.1g HSR_CONTEXT：崩铁片源的**歧义中文词**锚定表（与 HSR_TERMS 配套，仅 --hsr 生效）
#   结构同 CONTEXT_MAP/AK_CONTEXT：(英文正则, 中文错误形式, 中文正确形式)。
HSR_CONTEXT = [
    (r"\bGalaxy Rangers?\b", "银河战士", "巡海游侠"),
    (r"\bGalaxy Rangers?\b", "银河游侠", "巡海游侠"),
    (r"\bAarons?\b", "亚伦", "黄泉"),                  # Aaron = Acheron 的 ASR 误听
    (r"\brappers?\b|\bRappa\b", "说唱歌手", "乱破"),
    (r"\bexpress crew\b", "快递队伍", "星穹列车组"),
    (r"\bthe Nameless\b", "无名者", "无名客"),
    (r"\bHeras?\b|\bHerters?\b", "赫拉", "黑塔"),
    (r"\bDong\s?Fongs?\b|\bDong\s?Fangs?\b", "东方", "丹枫"),
    (r"\bAons?\b|\bEons?\b|\bAeons?\b", "阿翁", "星神"),
    (r"\bAons?\b|\bEons?\b|\bAeons?\b", "永恒", "星神"),
    (r"\bNooks?\b|\bNanook\b", "努克", "纳努克"),
    (r"\bPanics?\b|\bPanic[kc]\b|\bPanicon\b", "恐慌篇章", "匹诺康尼篇"),
    (r"\bMaras?\b", "被玛拉击中", "身堕魔阴"),
    (r"\bMaras?\b", "玛拉", "魔阴"),
    (r"\bGarden of Recollection\b", "回忆花园", "流光忆庭"),
]


# =============================================================
# 3.1h 《宝可梦 黑／白》城镇主题 reaction 片术语表（模式 --pkm，2026-10-21 新增）
# =============================================================
# 片源：《Pokémon Fans Were Right: Town Themes are ADDICTIVE》——MarcoMeatball
#   英语原声 + 谷歌翻译中文，547 cue，每 cue 恰 2 文本行（首中文、次英文参考行），
#   CRLF、无 BOM。首轮人工逐 cue 复核修正 429 处；本表沉淀可复用的专名规则。
# 官方依据（2026-10-21 检索 52poke / 百度百科 / Bulbapedia）：
#   合众城镇：鹿子镇(Nuvema/カノコ) 唐草镇(Accumula/カラクサ) 三曜市(Striaton/サンヨウ)
#   七宝市(Nacrene/シッポウ) 飞云市(Castelia/ヒウン) 雷文市(Nimbasa/ライモン)
#   帆巴市(Driftveil/ホドモエ) 吹寄市(Mistralton/フキヨセ) 雪花市(Icirrus/セッカ)
#   双龙市(Opelucid/ソウリュウ) 笼目镇(Lacunosa/カゴメ) 海边镇(Undella/サザナミ)
#   金轮镇(Anville/カナワ) 黑色市(Black City) 白色森林(White Forest) 宝可梦联盟。
# ⚠ 谷翻把日文城镇名按罗马音/字面直译，错形与正常中文词高度重叠：
#   「瑞安市」是真实城市、「石浦」是真实地名，「川镇」「黑人/白人」「黑城」「白森林」
#   都可能是正常语义 → 这些**一律走 POKEMON_CONTEXT 英文参考行锚定**，绝不进裸键。
#   只有明确音译错形（可可镇/角草镇/空草镇/索努市/霍德莫市/西鲁市/加贡镇/鹿目镇/
#   索纳米镇/漂移面纱/卡斯特拉城/卡斯特拉市/宝可梦黑…）才作为安全裸键。
POKEMON_TERMS = {
    # ---- 城镇名：谷翻音译/字面直译 -> 官方中文 ----
    "可可镇": "鹿子镇", "角草镇": "鹿子镇",          # Kanoko Town（#75/#52 两处 ASR 变体）
    "空草镇": "唐草镇",                              # Karakusa Town
    "索努市": "三曜市",                              # Sanyou City
    "卡斯特拉城": "飞云市", "卡斯特拉市": "飞云市",    # Castelia City（谷翻按 Castella 音译）
    "霍德莫市": "帆巴市",                            # Hodomoe City
    "霍德莫伊·志布·萨努·卡库萨": "帆巴、七宝、三曜、唐草",  # #236 四城连读
    "漂移面纱": "帆巴市",                            # Drift Veil 字面直译（#210）
    "西鲁市": "双龙市",                              # Souryuu City（Siru/Sour ASR 截断）
    "加贡镇": "笼目镇", "鹿目镇": "笼目镇",          # Kagome Town（#333 自我纠正两次）
    "索纳米镇": "海边镇",                            # Sazanami Town
    "白人代表好": "白色森林",                        # #433 White For Okay 机翻残句
    # ---- 作品名规范化（官方中文用空格/斜杠）----
    "宝可梦黑白": "宝可梦 黑／白",
    "宝可梦黑": "宝可梦 黑",
    "宝可梦白": "宝可梦 白",
}


# 3.1i POKEMON_CONTEXT：宝可梦片源的**歧义中文词**锚定表（仅 --pkm 生效）。
#   结构同 HSR_CONTEXT：(英文参考行正则, 中文错误形式, 中文正确形式)。
POKEMON_CONTEXT = [
    (r"\bShipu City\b|\bShipoo City\b", "石浦市", "七宝市"),
    (r"\bRyan City\b", "瑞安市", "雷文市"),
    (r"\bKawa Town\b|\bKanawa Town\b", "川镇", "金轮镇"),
    (r"\bBlack City\b", "黑城", "黑色市"),
    (r"\bBlack City\b", "黑人", "黑色市"),
    (r"\bWhite Forest\b", "白森林", "白色森林"),
    (r"\bWhite Forest\b", "白人", "白色森林"),
    (r"\bBlack City\b.*\bWhite\b", "白人", "白色森林"),   # #433 两城同句
    (r"\bcalled Drift\b", "漂移", "Drift"),             # #220 讨论英文名，保留原文
    (r"\bwalking base\b", "行走底座", "行进贝斯线"),
    (r"\bwalking base\b", "步行基地", "行进贝斯线"),
    (r"\bwalking track\b", "步行跑道", "散步曲"),
    (r"\bA SA city\b|\bSekka [Cc]ity\b", "南非城市", "雪花市"),
]


# =============================================================
# 5. 英文参考行修正资产（2026-08-29 并入；原 ERROR 占位行翻译表已于同日删除）
#    来源：srt_calibrator.py、fix_srt.py、7月 WW 演唱会脚本通用专名。
#    默认不启用：--fix-en 才动英文/参考行。
# =============================================================

# 5.1 英文/参考行 ASR 错词修正（错误形式 -> 正确形式，子串替换，长词优先）
# 注意：纯子串替换，个别短 key（TD/toa/fract 等）可能误伤含该子串的单词，
# 仅在对照双语片源确认需要时开启 --fix-en。
EN_LINE_TERM_FIXES = {
    # 2026-12-11 鸣潮 4.0 穿戴式机甲「隧铠」：官方英文 Mecha Suit；
    #   ASR/机翻音译 Sui Kai 不是官方名，英文行归正（中文行由 BILINGUAL_TERMS 碎凯→隧铠）。
    "Sui Kai": "Mecha Suit", "Suikai": "Mecha Suit", "Sui-Kai": "Mecha Suit",
    # 角色名（srt_calibrator.py；fix_srt.py 的 Jouer->Jinhsi 自承存疑，跳过）
    "Arctites": "Arknights", "Amiia": "Amiya",
    "Mortafe": "Mortefi", "Mortifi": "Mortefi",
    "Senoa": "Chixia", "Yap Yap": "Yangyang",
    "Chizzy": "Jiyan", "Gian": "Jiyan",
    "Yinllin": "Yinlin", "Yindllin": "Yinlin", "Yinland": "Yinlin",
    "Ginshi": "Jinhsi",
    # 地名
    "Jingo City": "Jinzhou City",                          # 长词优先于 Jingo
    "Jingo": "Jinzhou", "Jingjo": "Jinzhou", "Gingjo": "Jinzhou", "Jindo": "Jinzhou",
    "Hang Long": "Huanglong", "Wang Long": "Huanglong", "Guang Long": "Huanglong",
    # 阵营 / 敌人
    "Fraidus": "Fractsidus", "Fraid": "Fractsidus",        # 残星会官方英文名（依 md 中英对照）
    # 2026-10-05 3.7 英文 reaction 片实测：裸短键 fractur/fract 误伤全部 8 处正常英文词
    # （fractal=万相分形 6 处、fractured strand、a fraction of 各 1 处），而真 Fractsidus
    # 的 ASR 误听均作 Fraidus/Fractidus（本片 10 处 Fraidus 已正确修复），故删除裸短键，
    # 改收精确音近形 Fractus；fractal/fracture/fraction/fractured 等常用词从此免疫。
    "Fractus": "Fractsidus",
    # 断词自动重组(_rejoin_known)后的驼峰形 -> 官方拼写大小写（2026-10-05 3.7 英文 reaction 片）
    "YangYang": "Yangyang", "TongNing": "Tongning", "JingRan": "Jingran",
    # tacid + discord(s)/discourse(s) 原始误写组合键，长于 tacid 先行
    # （#3342 tacid discords / #4734 tacid discord / #5260 tacid discourse，2026-10-05 3.7 片）
    "tacid discourses": "Tacet Discords", "tacid discourse": "Tacet Discord",
    "tacid discords": "Tacet Discords", "tacid discord": "Tacet Discord",
    # --- 2026-10-05 第二部 3.7 英文 reaction 片（I Wasn't Ready...）逐 cue 核实补录 ---
    "Hong Lang": "Huanglong",                                   # 瑝珑（与 Hang Long 同组）
    "Shrungfang hold": "Schwanfong Hold", "Shrung fun hold": "Schwanfong Hold",
    # 2026-11-24 前缀冲突闸门：Shrung 会切碎 Shrungfang（→Schwanfang），补长键收口
    "Shrungfang": "Schwanfong",
    "Schwan Funk": "Schwanfong", "Schwanf.": "Schwanfong.",     # 玄方碎形（land of Schwanf.）
    "moving to MJ": "moving to Mengzhou",                       # MJ=Mengzhou 梦州（短键防误伤）
    "Mojo and the": "Mengzhou and the", "to Mango": "to Mengzhou",
    "balanaphora": "balanophora",                               # 蛇菰英文生词拼写修正
    "Shind": "Shin",                                            # 心月狐 ASR 吞音
    "Evedropping": "Eavesdropping", "Evedroping": "Eavesdropping",
    "wibes": "vibes",                                           # 氛围错拼
    "practal": "fractal",                                       # fractal 口胡形（fractal proliferation）
    "Fox Fox shadow": "Fox shadow",                             # ASR 重复 Fox（Nexus Fox Shadow）
    "S Surgeon Rex": "Surgeon Rex",                             # 句首碎词 S
    "those tacit discords": "those Tacet Discords",             # 残象（tacit=tacet 变体）
    "like Shane": "like Sheen",                                 # Shane=Sheen 心月狐（组合键防常见人名误伤）
    "Swimming said": "Suoming said", "adore swimming": "adore Suoming",
    "get to swimming": "get to Suoming",                        # Swimming=Suoming 锁暝（组合键防游泳语境）
    "Tang Tang Ning": "Tongning",                               # 同宁结巴重复形
    # --- 英文行专名规范（实体 variants 只投中文行表，英文行须在此手动登记）---
    "Tanging": "Tongning",
    "Strongfang's": "Schwanfong's", "Strongfang": "Schwanfong Hold",
    "Shrung": "Schwan", "fun hold": "fong Hold",                # 跨行碎形 miniature Shrung / fun hold
    "Schwanfunhold": "Schwanfong Hold",
    "Schwangfunhold's": "Schwanfong Hold's", "Schwangfunhold": "Schwanfong Hold",
    "Schwangfong": "Schwanfong",
    "Shwanfong Hold": "Schwanfong Hold", "Shwanfang": "Schwanfong",
    "Schwangfang's": "Schwanfong's", "Schwangfangjo": "Schwanfong",
    "Schwang Fong": "Schwanfong",
    "Lor keeper": "Shorekeeper",
    "MJ Joe": "Mengzhou", "Mang Joe": "Mengzhou",
    "Simakum Nexus": "Simulacrum Nexus", "Sumacum Nexus": "Simulacrum Nexus",
    "simakum nexus": "Simulacrum Nexus", "sumacum nexus": "Simulacrum Nexus",
    "tessid discords": "Tacet Discords", "Tessid Discords": "Tacet Discords",
    "Tessid Discord": "Tacet Discord", "Tasa Discord": "Tacet Discord",
    "Tacit discord": "Tacet Discord", "Tacit discords": "Tacet Discords",
    "tacit discords": "Tacet Discords", "those tacit": "those Tacet",
    "Nintendent": "Intendant",
    "Jingan": "Jingran",
    "Susheen": "Suxin", "susheen": "Suxin",
    "Wii Moon Festival": "Waking Moon Festival",
    "bang boo": "bamboo", "sheen guide": "Sheen's guidance",
    "Moonf Fox": "Moon Fox", "moonf fox": "Moon Fox",   # 心月狐英文称号漏 f（8 处，含小写）
    "Shwanfong": "Schwanfong",                          # 玄方城 ASR 形（注意不收短键 Shwan：Shwan School=玄元境学派保留）
    "Swarming": "Suoming",                              # 锁暝 ASR 误听（swarm 蜂群；大写专名形态，小写普通词不动）
    "Swaming": "Suoming",                               # 锁暝 ASR 误听（少 r 形，#4316 Sister Swaming）
    "Auto Puppets": "Autopuppets", "Auto Puppet": "Autopuppet",
    "auto puppets": "autopuppets", "auto puppet": "autopuppet",  # 机傀官方英文 autopuppet 合写
    "the attendant ordered": "the Intendant ordered",  # #927 attendant=intendant(州监) ASR 漏音节，组合键防误伤普通 attendant
    "Suming": "Suoming",                                # 锁暝 ASR 形（#1015 Suming and Ching）
    "Chingan": "Jingran",                               # 景燃 ASR 形（#6776，下句自我纠正为 Jingron）
    "Jingron": "Jingran",                               # 景燃 ASR 形（#6779 等）
    # 2026-11-24 前缀冲突闸门：Jingron 切碎 Jingrong（→Jingrang），补长键收口
    "Jingrong": "Jingran",
    "Abiter": "Arbiter",                                # 御者 Arbiter 漏音节（#2088）
    "Aby": "Abby",                                      # 阿布 Abby ASR 形（#5846/#5990 Aby's）
    "Shranong": "Schwanfong",                           # 玄方城 ASR 形（#5677 land of Shranong）
    "Thrronodians": "Threnodians", "Thrronodian's": "Threnodian's",
    "Thrronodian'": "Threnodian'", "Thrronodian": "Threnodian",
    "Throdian": "Threnodian", "Trinodian": "Threnodian", "Frenodian": "Threnodian",
    # --- 2026-10-27 鸣潮 3.1「赠予雪中的你」精校：英文行专名规范化 ---
    "Exor Strider": "Exostrider", "Exorrider": "Exostrider", "Exorder": "Exostrider",
    "Exorers": "Exostrider", "Exor Rider": "Exostrider",
    "Sigilium": "Sigilum", "Sigulum": "Sigilum",
    "La Hyroy": "Lahai-Roi", "La Hai Roy": "Lahai-Roi", "La Hairoy": "Lahai-Roi",
    "Laai Roy": "Lahai-Roi", "Leah Hairoy": "Lahai-Roi",
    "Immethy": "Aemeath", "Imethy": "Aemeath",
    "Immeth": "Aemeath", "Immoth": "Aemeath", "iMath": "Aemeath",
    "Alfan": "Aleph-1", "ALF one": "Aleph-1",
    "Court of Sante": "Court of Savantae", "Cord of Savante": "Court of Savantae",
    "Rebell College": "Labell College", "Rabelle College": "Labell College",
    "Navora": "Naborr",
    "Starwood Riseway": "Starward Riseway",
    "Bart Woods": "Bjartr Woods",
    "strattergate": "Strider Gate", "stridergate": "Strider Gate",
    "tacet mark": "Tacet Mark",
    "Fleet snowfluff": "Fleet Snowfluff",
    "ID colors": "Aemeath colors", "little ID": "little Aemeath",
    "Renoians": "Lament",
    # --- 2026-11-28 Cartethyia 二校：英文参考行 ASR/机翻错形 ---
    "Kardathia": "Cartethyia", "Cardithea": "Cartethyia",
    "Verlova": "Phrolova", "Galbraitha": "Galbrena",
    "Qingqiu": "Qingxiao", "Tyuki": "Hiyuki",
    "Mongzul": "Mengzhou", "Rinnecita": "Rinascita",
    "Septimons": "Septimont",
    "toon break": "Tune Break", "toon strain": "Tune Strain",
    "Dare Rover": "Aero Rover", "Arrow Rover": "Aero Rover",
    "arrow attacker": "Aero attacker", "mana attribute": "mono-attribute",
    # 游戏术语
    "sauna disc": "sono disc",
    "symphidi": "symphony", "symphodi": "symphony", "symphi": "symphony",
    "tacid": "tacet",
    "Tessa discords": "Tacet discords", "Tessa": "Tacet",  # 长词优先
    "ExoRiders": "Exostrider", "Exoriders": "Exostrider",  # Exostrider 大小写变体（中文残留英文 / 英文参考行）
    "Alisium": "illusion", "Pificant": "insignificant", "Shov": "Sure",
    # 哨兵 / NPC（fix_srt.py 决定保留 Jer 不改，故无 Jer->Jue）
    "Jouer": "Jue", "Jueer": "Jue",
    # fix_srt.py 独有
    "Sono": "sono",                                        # 句中保持小写
    "MSQ": "main story quest",
    "TDs": "Tacet Discords", "TD": "Tacet Discord",        # 短子串，注意误伤
    "tacet discords": "Tacet Discords", "tacet discord": "Tacet Discord",
    "the crownless": "the Crownless", "crownless": "Crownless",
    "Miss Magistrate": "Madame Magistrate", "magistrate": "Magistrate",
    # 7月 WW 演唱会脚本通用专名（calibrate_ww.py / calibrate_ww_v2.py / auto_correct.py）
    "Shortke keeper": "Shorekeeper", "Shortke": "Shorekeeper",
    "Chamilleia": "Camellya", "Chameleia": "Camellya",
    "Chamilia": "Camellya", "Camillia": "Camellya",
    "base drops": "bass drops", "base drop": "bass drop",  # 仅 drop 语境，单词 base 不改
    "Tik Tok": "TikTok", "tik tok": "TikTok",
    "toa": "TOA", "Toa": "TOA",                            # 逆境深塔缩写，注意 toad 类误伤
    # --- 2026-09-09 明日方舟 OST 分析片（Ratio Ultima）ASR 错词 ---
    # 证据：arknights.wiki.gg/wiki/Episode_14/OST（Arknights / Yuka Kitamura）
    "Ark Knights": "Arknights",                            # ASR 误拆
    "Kamura": "Kitamura",                                  # 作曲家 Yuka Kitamura（片内 #258/#709/#736 作 Kitamura）
    # --- 2026-11-01 《最终幻想14》8.0「银海之天舟」(Evercold) 预告片 reaction 片 ---
    #   片源：《Final Fantasy XIV's music shouldn't surprise me anymore… (Evercold Trailer
    #   Reaction)》——英语原声 + 谷歌翻译中文，642 cue，每 cue 恰 2 文本行，CRLF、无 BOM。
    #   官方中文依据（2026-11-01 检索：国服 8.0 专题站 actff1.web.sdo.com/project/20260425evercold
    #   ＋ @最终幻想14 官博）：Evercold＝《银海之天舟》（媒体写的《白银的探求者》是日服副标题
    #   「白銀の探求者」直译，不采）；Dawntrail＝《金曦之遗辉》（《晓月之终途》是 6.0 Endwalker，
    #   勿混）；Shadowbringers＝「暗影之逆焰」；The traveler＝「巡天者」；伪神／第四世界／
    #   冰之力／大至日／光之战士／联盟讨伐战 均为官方原文；EVA 联动副本＝「EVANGELION -
    #   欲望的幽影」(Ghosts of Desire)。《Blinded by Light》**无官方中文名，保留英文**。
    #   本表只规范英文参考行的 ASR 错形；中文行由逐 cue 覆盖产出（成品与对照表在片源目录）。
    #   ⚠ 中文侧本片**不跑任何模式 pass**：--bi 的唯一命中是学习库曲名键把 #534
    #     "the things that he loved"（他曾珍爱的一切）改成"爱过"，纯误伤；本片的真正
    #     痛点是谷翻跨 cue 断句（平均 10.6 字/条），术语表无从着力。
    #   ⚠ "Misatoan"→"Misato" 顺带消除了上表短键 "toa"→"TOA" 对本片 #87/#209 的误伤
    #     （_replace_report 长键降序先行，故 ASR 拖音必须收全长形）。
    "Ever Cold": "Evercold",                               # ASR 拆词（官方连写 Evercold）
    "Dawn Trail": "Dawntrail", "Dawntrails": "Dawntrail",   # 7.0 官方英文连写
    #   ⚠ _ref_for_match 会先用 _rejoin_known 去空格，产出的是**保留原词大小写的驼峰形**
    #     （"Ever Cold"→"EverCold"），上面两条原形键因此在 --fix-en 阶段已匹配不上；
    #     须同时收驼峰形（同 2026-10-05 "YangYang"→"Yangyang" 先例）。
    "EverCold": "Evercold", "DawnTrail": "Dawntrail", "DawnTrails": "Dawntrail",
    "Fantasy 14": "Fantasy XIV",                            # 官方英文用罗马数字（中文行仍写《最终幻想14》）
    "Aorsia": "Eorzea",                                     # 艾欧泽亚 ASR 误听（#171）
    "the liveream": "the Lifestream",                       # 「生命之流」，主播自承忘了 14 里的叫法（#195）
    "Hamuzu": "Hamauzu",                                    # 滨涡正志 Masashi Hamauzu（FF13 作曲）。
    #   ⚠ 2026-11-01 二校纠正：本键原写成 "Hamuzu"→"Hamau" 是**错的**——主播说 "played by
    #   Hamuzu himself" 时指 Hamauzu；FFXIII Piano Collections 的**演奏者是 Aki Kuroda**，
    #   Hamauzu 只作编曲/作曲。另 8.0 典藏版坐骑 Valhallar Odin 的骑乘 BGM 正是 FF13《閃光》
    #   ＝Blinded by Light，与本片 #26→#27 的台词顺序完全对上，故 ASR "Vajaller" 定形为 Valhallar。
    "Vajaller": "Valhallar",                                # 瓦尔哈拉奥丁（#26 ASR 吞音）
    #   ⚠ 2026-11-01 反查补：本片一轮跑过时把 Hamuzu 替成了 "Hamau"（错值），成品英文行里
    #     已不存在 "Hamuzu"，故仅加 "Hamuzu"→"Hamauzu" 修不到历史产出；须按行上下文补两条
    #     组合键。**不要收裸键 "Hamau"**——Hamau 本身是真实存在的钢琴演奏者名，跨片必误伤。
    "phenomenal. Hamau uh": "phenomenal. Hamauzu uh",
    "played by Hamau himself": "played by Hamauzu himself",
    "estinia": "Estinien",                                  # 埃斯蒂尼安（7.0/8.0 角色，#433）
    "and alpha. That's": "and Alphinaud. That's",           # 阿尔菲诺（组合键，裸 alpha 必误伤）
    "see the war of light": "see the Warrior of Light",     # 光之战士 ASR 吞音（组合键防咬 war）
    "that Yoshi P loves": "that Yoshi-P loves",             # 吉田直树昵称官方写法带连字符
    "FanFest": "Fan Festival",                              # 官方活动名（裸键；本片 #601/#602 两处）
    "hear Blinded by light": "hear Blinded by Light",       # 曲目名大小写
    "Vunder": "Wunder",                                     # EVA 新剧场版旗舰 Wunder
    "Evangelian": "Evangelion",
    "Misatoan": "Misato",                                   # 葛城美里（ASR 拖音）
    "Rayanami": "Rei Ayanami",                              # 绫波丽（#204；同片 #150 作 Ray、#216 作 Ry）
    "mention Ry, unless": "mention Rei, unless",            # 绫波丽 ASR 形（组合键，裸 Ry 必误伤）
    "mention Ryu.": "mention Rei.",                         # 同上（Ryu 是别处常见人名，不收裸键）
    "Ry and Shinji": "Rei and Shinji",                      # 绫波丽与真嗣并列（#220）
    "justosition": "juxtaposition",                         # ASR 造词
    "has has come": "has come",                             # 行首结巴形——双侧空格键够不到行首
    #   ⚠ 以下「相邻同词重复」清理键**两侧都带空格**：_replace_report 是纯 str.replace、
    #     没有词边界（见该函数），裸键会成批咬字——" of of"→"kind offf"（咬 "kind of off"）、
    #     " and and"→"and+roid"（咬 "and android"）、" is is" 咬 "this is"（本片 22 处）、
    #     " in in" 咬 "win in"、" less less" 咬 "unless less"、" or or" 咬 "for or"。
    #     两侧补空格即要求前后都是独立词，这些形态不再成立。
    #     跨片实测：19 个既有双语片 699 处命中、token 变形 0（判据＝结果 token 须为原 token
    #     子序列且不产生新 token）。代价是**行尾/句末的重复够不着**（后面没有空格可匹配），
    #     那种形态按片走上面的上下文组合键。
    #     有意不收：'da da da'（#476 拟声唱段）、'something something'（"诸如此类"有语义）、
    #     'my my'/'we we'（感叹用法或跨行结巴，收益低于风险）。
    " and and ": " and ", " the the ": " the ", " of of ": " of ", " a a ": " a ",
    " I I ": " I ", " it it ": " it ", " It's it's ": " It's ",
    " that that ": " that ", " this this ": " this ", " but but ": " but ",
    " in in ": " in ", " are are ": " are ", " these these ": " these ",
    " really really ": " really ", " or or ": " or ", " So so ": " So ",
    " just just ": " just ", " very very ": " very ", " where where ": " where ",
    " has has ": " has ", " they they ": " they ", " less less ": " less ",
    " from from ": " from ", " is is ": " is ",
    " and and and ": " and ", " the the the ": " the ", " of of of ": " of ",
    " a a a ": " a ", " is is is ": " is ", " I I I ": " I ",
    #   本片（2026-11-01）行尾/句末重复，按片补上下文组合键：
    "Then also these these": "Then also these",
    "is uh really really": "is uh really",
    "very reminiscent of of": "very reminiscent of",
    "know, know of of": "know, know of",
    "you know that that": "you know that",
    "about this is the the": "about this is the",
    "you know they they": "you know they",
    "less of the the": "less of the",
    "sharing this this": "sharing this",
    "feels like a a": "feels like a",
    #   同行尾/标点紧邻形（" I I" 后面是缩写或大写时才够得着的）：
    " Nice nice ": " Nice ", " he he's ": " he's ", " I I've ": " I've ",
    " I was I was ": " I was ",
    "heft of of of": "heft of",
    "really imp impressed by": "really impressed by",   # ASR 断词+结巴混合
    "of re reset tonal": "of re-reset tonal",           # re-reset 被 ASR 拆开
    "that blind blinded by": "that blinded by",
    # --- 2026-11-13 鸣潮 3.8 莉莉 reaction 片 r3：英文参考行 ASR 规范 ---
    "harpsacord": "harpsichord",                            # 羽管键琴 ASR 错拼
    "liilt": "lilt",                                        # 轻快感 ASR 拖音
    "Confederated Cities": "Federated Cities",              # 联邦城专名误听
    "Confederated City": "Federated City",
    "Mongjo": "Mengzhou",                                   # 梦州 ASR 形
    "gotacha": "gacha",                                     # 抽卡 ASR 形
    "Surviving Luchm": "Surviving Lucem",                   # 《战双帕弥什》模式名
    "Old Langine": "Auld Lang Syne",                        # 《友谊地久天长》ASR 形
    "Violet Evergardarden": "Violet Evergarden",            # 《紫罗兰永恒花园》ASR 形
    # ---- 2026-12-10 《Can Not Wait For》OST reaction：英文参考行专名/版式残形/ASR 口吃 ----
    #   #5 源参考行是机翻残留「《Cannot Wait For》。」；#7/#9 尾行是「Siren。」「Scar Radio。」；
    #   #1 Arch = Arknights 的 ASR 断词；#4/#70 人名；#14/#57/#77/#81/#82 为 ASR 重复。
    "《Cannot Wait For》。": "CanNot Wait For.",
    "Cannot Wait For.": "CanNot Wait For.",
    "Can not wait for": "CanNot Wait For",
    "OG Arch": "OG Ark",
    "Christina V.": "Cristina Vee.",
    "Obadia, Brown Beach and Christina V that": "Obadiah Brown-Beach and Cristina Vee that",
    "Obadia, Brown Beach": "Obadiah Brown-Beach",
    "Brown Beach": "Brown-Beach",
    "Siren。": "Siren.",
    "Scar Radio。": "Scar Radio.",
    "Ever played Tarkov? Didn't like it.": "Ever played Tarkov?",
    "I It just needs more production.": "It just needs more production.",
    "I did badger": "I did, Badger",
    "Thanks badger": "Thanks Badger",
    "It's a it's a such a strange choice.": "It's such a strange choice.",
    "Yeah, it it feels like it.": "Yeah, it feels like it.",
    "The the song the songs feel like it,": "The songs feel like it,",
    # --- 2026-12-14 TGA 2026 预告片 reaction（《GACHAS GOING CRAZY？》274 cue）二校 ---
    #   一校已逐条订正参考行；此处只回灌**多词独占长键**（短形 Vicha/Kongai 不收，
    #   防咬人名）：
    #     #1  Kongai Star Rail —— Honkai 被 ASR 吞音节（中文行错形见 TGA_TERMS）；
    #     #47 Ark Knights End of Field —— 终末地 ASR 误拆（机翻成「方舟骑士：终点」）；
    #     #172 The Vicha 4 —— Witcher→Vicha；#197 CD Project→CD Projekt；
    #     #15 TLDDR —— TL;DR 的 ASR 粘连。
    "Kongai Star Rail": "Honkai: Star Rail",
    "Ark Knights End of Field": "Arknights: Endfield",
    "The Vicha 4": "The Witcher 4",
    "CD Project Red": "CD Projekt Red",
    "TLDDR": "TL;DR",
}


# =============================================================
# 5.x 塞尔达传说（Zelda）片源术语表（--zel 模式，2026-09-14 新增）
#   片源：《ZELDA NINTENDO DIRECT!!!! OOT RELEASE DATEEEE WHENN》——英文直播反应录像
#     （英语原声 + 谷歌翻译，1596 cue，逐 cue 整行覆盖，verify 全通过）。
#   本表仅供**未来塞尔达片源**的一键术语校准，与鸣潮/方舟/终末地等表严格隔离，勿混用。
#   官方简体中文译名依据（已联网检索 2026-09-14，任天堂 / 萌娘百科 / 百度百科）：
#     Ocarina of Time＝时之笛；Twilight Princess＝黄昏公主；The Wind Waker＝风之律动
#     （旧俗译“风之杖”，官方简体现为“风之律动”，故收录 风之杖→风之律动）；
#     Majora's Mask＝梅祖拉的假面；Phantom Hourglass＝幻影沙漏；Spirit Tracks＝灵魂轨迹；
#     Breath of the Wild＝旷野之息；Tears of the Kingdom＝王国之泪；
#     Hyrule＝海拉鲁；Triforce＝三角力量；Link＝林克；Zelda＝塞尔达；Ganondorf＝加农多夫；
#     Navi＝娜薇；Kokiri＝科奇里；Kakariko＝卡卡利科；Zora＝卓拉；Goron＝鼓隆族；
#     Koji Kondo＝近藤浩治；Eiji Aonuma＝青沼英二；Shigeru Miyamoto＝宫本茂；
#     Hisashi Fujibayashi＝藤林秀麿；Xenoblade Chronicles＝异度神剑（决定版）。
#   戒律（硬契约第 4 条）：本片机翻的系统性误译绝大多数是**通用中文词**——呼吸/狂野/
#     好吃的食物/伟大的一天/精神·曲目(Spirit tracks)/合并曲等——一律**不入裸键**（必误伤正常
#     语境），只能逐 cue 侧车整行覆盖；下面只收专名级、非正常中文词的安全键，长词优先。
ZELDA_TERMS = {
    # ---- 各作标题：俗译/旧译/机翻误形 -> 官方简体中文 ----
    "暮光公主": "黄昏公主",            # Twilight Princess（谷哥常直译“暮光”）
    "风之杖": "风之律动",              # The Wind Waker 官方简体（旧俗译“风之杖”）
    "风之节拍器": "风之律动",          # Wind Waker 另一种直译
    "穆祖拉": "梅祖拉", "姆祖拉": "梅祖拉", "姆朱拉": "梅祖拉",   # Majora 变体
    "穆休拉": "梅祖拉",                # 繁中“穆修拉”系直落简体的误形
    # ---- 地名 / 族名 / 角色（Hyrule 谷哥高频误作“海拉尔”）----
    "海拉尔": "海拉鲁", "海鲁尔": "海拉鲁",   # Hyrule
    "佐拉": "卓拉",                    # Zora；歧义低，卓拉为官方
    "哥隆": "鼓隆", "郭隆": "鼓隆",    # Goron
    "基里森林": "科奇里森林", "可奇里": "科奇里",   # Kokiri
    "卡卡尔里科": "卡卡利科", "卡卡尔·里科": "卡卡利科",  # Kakariko
    "那比": "娜薇", "纳美人": "娜薇", "纳维": "娜薇",   # Navi（“纳美人”系 Avatar 误入，塞尔达语境＝娜薇）
    # ---- 制作人 / 作曲家（人名 ASR·机翻误形 -> 官方）----
    "近藤浩二": "近藤浩治",            # Koji Kondo
    "宫本猫": "宫本茂",                # Shigeru Miyamoto
    # ---- 同场异业作品 ----
    "泽诺之刃": "异度神剑", "割裂之刃": "异度神剑",   # Xenoblade 机翻直译
    # ---- 2026-12-06 终末地 1.7《菌权永铸》reaction：英文参考行专名残形（ASR 误听）----
    #   official：Arknights: Endfield / Fungal Rule Everlasting / Metal Scar Radio /
    #   DARKSTXR / Jonathan Sookdew Sing / Roguenjosh Plays（原片简介与官方歌单）。
    "Arkhon Knight's Enfield": "Arknights: Endfield",
    "Fungal Riley": "Fungal Rule",
    "Metal Sky Radio": "Metal Scar Radio",
    "Rogan and Josh Plays": "Roguenjosh Plays",
    "Jonathan Sukju": "Jonathan Sookdew Sing",
    "Dark Star": "DARKSTXR",
    "Archlight": "Arknights",
}


# =============================================================
# 5.9 英文参考行「ASR 断词/粘连」容错层（2026-09-28 新增）
#
#   问题（用户实测）：英文 ASR 常在**单词内部插空格**——"reson ator"=resonator，
#     "Water ing lace"=Wuthering Waves（断词 + 误听）。谷歌翻译按**字面**直译这些
#     断片，产出中文残渣："浇水蕾丝刚刚在共鸣者展示柜上发布"（正确应为"鸣潮…"）。
#     既有机制挡不住，因为：① 中文残渣是**无穷生成**的，术语表永远列不全；
#     ② CONTEXT_MAP 的英文锚定正则（\bWuthering\b / resonators?）因断词**匹配不上**，
#        所有佐证规则集体失效——这才是根因（事后往中文表补键，挡不住下一部新片）。
#
#   本层只作用于「参考行匹配」这一路（对既有输出零侵入，verify 仍逐字节保结构）：
#     ① EN_ASR_SPLIT_FIXES：人工沉淀的「断词/误听英文形 -> 规范英文」，锚定前先规整；
#        --fix-en 时同时修正英文输出行（与 EN_LINE_TERM_FIXES 同风格，长键优先）。
#     ② _rejoin_known()：通用重组——相邻两段纯字母若拼起来是**已知英文专名**
#        （词表自动取自 ENTITIES 的 en 名 + 两张英文修正表的目标），去掉中间空格。
#        纯断词（reson ator）无需人工补表；误听（Water ing lace）仍须走 ①。
#     ③ _ref_for_match()：①②合体，供 CONTEXT/EXCLUDE 锚定使用；报告里的参考行
#        仍按原样输出（除 --fix-en），保证 verify 结构零改动。
#     ④ scan-split 子命令：扫全片英文行、列出疑似断词候选（只读），便于补 ①。
# =============================================================
EN_ASR_SPLIT_FIXES = {
    # --- 鸣潮：Wuthering Waves 的断词/误听（2026-09-28 用户实测片源）---
    # 实测参考行："Water ing lace just released shin the reson ator showcase,"
    "Water ing lace": "Wuthering Waves",     # Water ing（断词）+ lace（Waves 误听）
    "Watering lace": "Wuthering Waves",
    "Watering Lace": "Wuthering Waves",
    "Wuthering lace": "Wuthering Waves",
    "Watering Ways": "Wuthering Waves",      # 对应既有中文键"浇水方式"（原误置于 ENDFIELD_TERMS）
    "Watering Waves": "Wuthering Waves",
    "Withering Waves": "Wuthering Waves",    # Withering 错拼
    "Weathering Waves": "Wuthering Waves",
    "Wuthering wave": "Wuthering Waves",
    "released shin the": "released in the",  # "shin"=s+in 粘连（存疑，待原片复核）
    # --- 纯断词：resonator 被切成 reson + ator ---
    "reson ator": "resonator",
    "reson ators": "resonators",
    "Reson ator": "Resonator",
    "Reson ators": "Resonators",
    # --- 明日方舟：voicing（音色/和声配置）被切成 vo + ic + ings ---
    # 2026-10-06 实测："I think the chords and vo ic ings of the instruments"
    "vo ic ings": "voicings",
    "vo ic ing": "voicing",
    "Vo ic ings": "Voicings",
    "Vo ic ing": "Voicing",
    # --- 2026-10-09 终末地 1.6「丹青渡」前瞻 reaction 片实测断词 ---
    "En field": "Endfield", "En Field": "Endfield",
    "Del phi": "Delphi",
    "Umb ro": "Umbro",
    "Min us": "Minus", "Radi ant": "Radiant",
    "Vind rian": "Vindrian", "Bl azing": "Blazing", "St ove": "Stove",
    "Inf lict ion": "Infliction",
    "Tal os": "Talos",
    "Sark az": "Sarkaz",
    "Sesh ka": "Seshka",
    "La Fant oma": "La Fantoma",
    "Gyp socea": "Gypsocea",
    "Had amis": "Hadamis",
    "Cre taceous": "Cretaceous",
    "N VIDIA": "NVIDIA",
    "Follow s": "Followers",
    "ep ilogue": "epilogue",
    "tyr ant": "tyrant",
    "ban anas": "bananas",
    "Command er": "Commander",
    "Cook ing": "Cooking",
    "Support er": "Supporter",
    "hyp ed": "hyped",
    "S word": "Sword",
    "neutral ized": "neutralized",
    "anom alous": "anomalous",
    "Cret aceous": "Cretaceous",
    "so cea": "socea",
    "G yp so cea": "Gypsocea", "G yp socea": "Gypsocea",
    "Land ship": "Landship",
    "RTS Spark": "RTX Spark",
    # --- 2026-10-09 终末地片第二轮：人工通读英文参考行补录 ---
    "Real imag iner": "Real imagineer",
    "G onna": "Gonna",
    "imp lore": "implore",
    "in the PBR": "in the banner",
    "Intel lect": "Intellect",
    "Effic acy": "Efficacy",
    "Sus ie": "Susie",
    "Echo es": "Echoes",
    "Ind igo": "Indigo",
    "a bite y": "a bitey",
    "finish er thing": "finisher thing",
    "exp iring": "expiring",
    "ok ami": "okay to me",
    "Se ems": "Seems",
    "what NCU is": "what AIC is",
    "Dn B": "DnB",
    "Fac ilities": "Facilities",
    "the the stream": "the stream",
    "s uff iciency": "sufficiency",
    "Talo ' s": "Talos '",
    "Sam my ' s": "Sami's",
    "Sam i field": "Sami field",
    "witch craft": "witchcraft",
    "for 1 0 0 years": "for 100 years",
    "ex panse": "expanse",
    "Art ificial": "Artificial",
    "unf org iving": "unforgiving",
    "Minoy an": "Minoan",
    "Sav on": "Sargon",
    "U ss is": "Who's this",
    "very kel": "very Kal'tsit",
    "that kel": "that Kal'tsit",
    "more kel": "more Kal'tsit",
    "M 3": "M3",
    "rog uel ike": "roguelike",
    "sh room": "shroom",
    "R ogue": "Rogue",
    "Hong shan": "Hongshan",
    "1 5 2 years": "152 years",
    "un bidden": "unbidden",
    "stre ngthen": "strengthen",
    "Origin ium": "Originium",
    "thr ives": "thrives",
    "livest ream": "livestream",
    "7 0 minutes": "70 minutes",
    "7 : 3 0, 8 : 4 0": "7:30, 8:40",
    "bigger up nights": "bigger update nights",
    "to the to the damage": "to the damage",
    # --- 2026-11-21 鸣潮 4.0 IGN 实机演示 reaction 英文 ASR 修正（锚定前规整 + --fix-en 输出）---
    "Wu was trying": "Kuro was trying",                 # Kuro Games 被 ASR 吞成 Wu
    "Len and Mor": "Lynae and Mornye",                  # 3.0 开门角色 琳奈/莫宁
    "Rena a little bit Septimon": "Rinascita a little bit Septimont",
    "Septimon.": "Septimont.", "Septimon,": "Septimont,",
    "Thanos, bro, from Persona 3": "Thanatos, bro, from Persona 3",
    "subscribed to IG.": "subscribed to IGN.",
    "the lord behind this": "the lore behind this",     # lore 被 ASR 听成 lord
    # --- 2026-12-18 战双七周年实机（Kekvin）英文 ASR 误听 ---
    #   画面叠字铁证「A nihil originator」（空属性·源质角色），ASR 把 nihil 听成 Nier，
    #   谷翻/二校再误落「来自《尼尔》的创始者角色」。只修 "a Nier"/"Nier originator"
    #   这种不可能合法的搭配，裸 Nier 不动（《尼尔》联动仍可能正经出现）。
    "a Nier originator": "a Nihil originator",
    "Nier originator": "Nihil originator",
    "a Nier": "a Nihil",
}


# ASR 断词可疑"尾巴"片段（右片段命中即视为被切断的单词后缀，供 scan-split 报警）
_ASR_SPLIT_SUFFIXES = frozenset((
    "ing", "ings", "ator", "ators", "tor", "tors", "ers", "er", "ed",
    "ly", "tion", "tions", "sion", "sions", "ance", "ence",
    "able", "ible", "ness", "ment", "ments", "ic", "ical", "ive", "ous",
))

# 常见独立英文词（任一片段本身即完整单词 -> 不报；同时**禁止**进已知词表，
#   防 "We re"->Were、"Sh ing"->Shing 这类把正常词边界误当断词重组）
_ASR_COMMON_WORDS = frozenset((
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "by", "for",
    "with", "from", "is", "are", "was", "were", "be", "been", "it", "its",
    "this", "that", "these", "those", "i", "you", "he", "she", "we", "they",
    "me", "my", "your", "his", "her", "our", "their", "not", "no", "so", "up",
    "out", "all", "one", "two", "new", "now", "day", "way", "man", "men",
    "get", "got", "let", "may", "can", "will", "just", "very", "more", "most",
    "also", "but", "have", "has", "had", "do", "does", "did", "go", "see",
    "say", "like", "love", "good", "bad", "big", "small", "here", "there",
    "what", "when", "how", "why", "who", "which", "than", "then", "them", "us",
    "him", "as", "if", "into", "water", "waves", "wave", "showcase", "time",
    "when", "were", "give", "know", "life", "come", "take", "make", "made",
    "work", "well", "only", "over", "such", "play", "game", "show", "open",
    "next", "last", "long", "high", "free", "full", "down", "back", "away",
    "much", "many", "need", "want", "feel", "look", "seem", "talk", "call",
    "said", "says", "went", "gone", "done", "left", "right", "music", "video",
    "sound", "world", "story", "react", "boss", "final", "level", "first",
    "second", "third", "fourth", "fifth", "chapter", "version", "update",
    "stream", "beautiful", "people", "song", "best", "ever", "thing", "things",
))


# =============================================================
# 5.10 《最终幻想14》（FF14 / FFXIV）片源术语表（模式 --ff14，2026-11-01 新增）
# =============================================================
# 片源：《Final Fantasy XIV's music shouldn't surprise me anymore… (Evercold Trailer
#   Reaction)》——博主 MarcoMeatball 逐段点评 8.0「银海之天舟」完整预告片/开场CG 的配乐，
#   英语原声 + 谷歌翻译中文，642 cue，每 cue 恰 2 文本行，CRLF、无 BOM。
# 立表理由（照 HSR 3.1f 先例）：工具箱此前**没有任何 FF14 资产**（--ffrs 是《最终幻想：
#   共鸣》，非 FF14），实测 `--react` 命中 1、`--bi` 命中 1，且那唯一命中还是**误伤**——
#   学习库曲名键把 #534 "the things that he loved"（他曾珍爱的一切）改成"爱过"。
#   更严重的是 `--bi` 会把 #68「残酷天使」、#130/#136 EVA「使徒/Angel」、#223「噩梦」
#   按鸣潮/方舟键改坏（Angel→安吉尔、噩梦→Nightmare 共 5 处），故必须独立建表按模式隔离。
#   ⇒ **FF14/EVA 片源一律用 --ff14，不要用 --bi。**
# 官方依据（2026-11-01 检索：国服 8.0 专题站 actff1.web.sdo.com/project/20260425evercold、
#   @最终幻想14 官博、官方更新笔记、17173 转播官方公告）：
#   Evercold＝《银海之天舟》（媒体写《白银的探求者》是日服副标题「白銀の探求者」直译，不采）；
#   Dawntrail＝《金曦之遗辉》（7.0；**《晓月之终途》是 6.0 Endwalker**）；Shadowbringers＝
#   「暗影之逆焰」（4.0）；the traveler＝「巡天者」；airship＝「飞空艇」；dungeon＝「迷宫」
#   （类别名「迷宫挑战」）；Reaper＝「钐镰客」（6.0 特职，8.0 典藏版手办即此）；
#   Collector's Edition＝「典藏版」；Alliance Raid＝「大型任务」（24 人＝「团队任务（24 人）」，
#   **「联盟讨伐战」未见官方用法**）；Letter from the Producer LIVE＝「制作人来信」；
#   Limit Break＝「极限技」（FFRS/FF16 才作「极限爆发」）；Estinien＝埃斯蒂尼安、
#   Alphinaud＝阿尔菲诺、Ixion＝伊克西翁、Eorzea＝艾欧泽亚、光之战士/伪神/第四世界/
#   冰之力/大至日/管弦乐琴乐谱/魔装盾/坚城卫/迅风猎手/法尔加斯/欲望的幽影/彼岸的星命 均官方；
#   作曲家 Masashi Hamauzu＝滨涡正志（FF13 作曲，ASR 作 Hamuzu；**不是钢琴演奏者**，
#   FF13 Piano Collections 演奏者为 Aki Kuroda）；Valhallar Odin＝瓦尔哈拉奥丁（8.0 典藏版
#   坐骑，骑乘 BGM 即 FF13《閃光》＝Blinded by Light）。
# 官方中文旁白**无文本版可据**（国服另制中文配音与字幕，台词未以文字公开）⇒ 预告片旁白
#   只能按英文参考行做「参考译法」，不得宣称官方口径。
# 【硬契约第 4 条】下面 FF14_TERMS 只收**无正常中文语义的音译专名串**；凡是"飞艇/地牢/
#   收割者/珍藏版/旅行者/福音派/光之战/现场信件/极限爆发"这类**正常中文词**，一律走
#   FF14_CONTEXT 用英文参考行锚定（"福音派"是基督教新教派别正规词、"旅行者"是《原神》
#   主角名，裸键必误伤其它片源）。
FF14_TERMS = {
    "瓦贾勒·奥丁": "瓦尔哈拉奥丁",        # Valhallar Odin（#26；长键须在"瓦贾勒"之前命中）
    "瓦贾勒": "瓦尔哈拉奥丁",             # 同上，单独出现时
    "埃斯蒂尼亚": "埃斯蒂尼安", "艾斯提尼安": "埃斯蒂尼安",   # Estinien
    "哈穆祖": "滨涡正志",                 # Hamauzu 音译错形（ASR 作 Hamuzu）
    "奥尔西亚": "艾欧泽亚",               # Eorzea 的另一音译形
    "依西恩": "伊克西翁",                 # Ixion 老民间译（官方＝伊克西翁）
}

# 5.10a FF14_CONTEXT：FF14/EVA 片源的**歧义中文词**锚定表（仅 --ff14 生效）。
#   结构同 CONTEXT_MAP/HSR_CONTEXT：(英文参考行正则, 中文错误形式, 中文正确形式)。
#   ⚠ 表按列表顺序逐条执行（不是长键降序），故**同一锚下长的 wrong 必须写在前**，
#     否则 `黎明` 会先把 `黎明之路` 咬成 `金曦之遗辉之路`。
FF14_CONTEXT = [
    # ---- Evercold → 银海之天舟（谷翻按子词直译，实测三形：至冷/极冷/常冷；另会整串保留英文）
    (r"Ever\s*-?\s*Cold", "Ever Cold", "银海之天舟"),
    (r"Ever\s*-?\s*Cold", "Evercold", "银海之天舟"),
    (r"Ever\s*-?\s*Cold", "至冷", "银海之天舟"),
    (r"Ever\s*-?\s*Cold", "极冷", "银海之天舟"),
    (r"Ever\s*-?\s*Cold", "常冷", "银海之天舟"),
    (r"Ever\s*-?\s*Cold", "永冷", "银海之天舟"),
    # ---- Dawntrail → 金曦之遗辉（实测被拆成"黎明之路/黎明步道/黎明时分+足迹"）
    #   ⚠ ASR 常把这个词**断在两个 cue**（本片 "…a break during Dawn" / "Trail, but…"），
    #     此时两行的参考行各只含 Dawn 或 Trail，下面锚 `Dawn\s*-?trail` 都不命中——
    #     这类跨 cue 断裂只能逐 cue 覆盖，术语表无从着力（本片 #4/#5 即此情形）。
    (r"Dawn\s*-?trail", "黎明之路", "金曦之遗辉"),
    (r"Dawn\s*-?trail", "黎明步道", "金曦之遗辉"),
    (r"Dawn\s*-?trail", "黎明时分", "《金曦之遗辉》"),
    (r"Dawn\s*-?trail", "黎明", "金曦之遗辉"),
    # ---- 官方系统/内容类目名
    (r"airships?", "飞艇", "飞空艇"),
    (r"dungeons?", "地牢", "迷宫"),
    (r"\bReaper\b", "收割者", "钐镰客"),
    (r"Collector'?s", "珍藏版", "典藏版"),
    (r"Collector'?s", "收藏版", "典藏版"),
    (r"alliance raids?", "联盟突袭", "大型任务"),
    (r"alliance raids?", "联盟讨伐战", "大型任务"),
    (r"live letter|Letter from the Producer", "现场信件", "制作人来信"),
    (r"live letter|Letter from the Producer", "直播信", "来信"),
    (r"warrior of light|\bwar of light", "光之战", "光之战士"),
    (r"Eorzea|\bAorsia", "奥尔西亚", "艾欧泽亚"),
    (r"the traveler|The traveler", "旅行者", "巡天者"),
    (r"Hamuzu|Hamauzu", "哈穆祖", "滨涡正志"),
    (r"Hamuzu|Hamauzu", "Hamuzu", "滨涡正志"),
    (r"Shadowbringers", "暗影使者", "暗影之逆焰"),
    (r"Evangelion|Evangelian", "福音派", "福音战士"),
    (r"limit\s*break", "极限爆发", "极限技"),
    (r"false\s*gods?", "假神", "伪神"),
]

