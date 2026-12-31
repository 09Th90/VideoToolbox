# -*- coding: utf-8 -*-
"""术语/实体数据表

源：subtitle_calib_merged.py L493-L2378 @ 97d7d463（2026-10-24 冻结快照）
"""
import io
import os
import re
import shutil
import sys
import unicodedata



# =============================================================
# 1. 通用“中文 + 参考行”双语片源资产（原 calib_rules.py）
# =============================================================

# 1.1 专名/译名统一（错误形式 -> 正确形式，出现即改，无条件）
# --- 2026-11-28 《Cartethyia - The Character That Changed Wuthering Waves Forever》二次校准 ---
#   官方中文依据：鸣潮官网 2.4/3.7 角色页与游戏内文本；只改文字，时间轴零改动。
#   本片主要错形：卡迪西娅→卡提希娅、波段→回音频段、Tyuki→Hiyuki（绯雪）、
#   unison team→同奏队、Tune Strain→集谐（Tune Break 才是谐度破坏）。
BILINGUAL_TERMS = {
    # --- 2026-12-31 鸣潮 2.x 终曲《远光点》（APHELION [Galbrena's Lullaby]）reaction 二校回灌 ---
    #   片源：Everything Fantasy《I Finally Understand Aphelion - Wuthering Waves 2.x Finale》
    #   （英语原声 + 谷翻双语，216 cue，中文在上/英文参考行在下，CRLF 无 BOM）。
    #   官方依据：先约电台 EP2.7《远光点（APHELION [Galbrena's Lullaby]）》官方歌词（网易云/QQ音乐）；
    #     黎那汐塔篇 OST Vol.8《梦寐深海》曲目《酣梦于彼岸深红》（Reveries in the Crimson Beyond）；
    #     2.6/2.7 官方剧情（奥古斯塔=七丘总督、安吉尔=嘉贝莉娜真名、奇美拉、黑潮、利维亚坦、残星会）。
    #   只收整串唯一的 ASR 错形/拉丁残留形；「总督/角斗士/天使」等常用词不入裸键，改走 CONTEXT_MAP 锚定。
    "Winging Wave": "鸣潮", "Winging Waves": "鸣潮", "Winging Wave's": "鸣潮",
    "《Crimson Beyond》": "《酣梦于彼岸深红》", "Crimson Beyond": "《酣梦于彼岸深红》",
    "Bren's lullaby": "嘉贝莉娜的摇篮曲", "Bren's lullabi": "嘉贝莉娜的摇篮曲",
    "Gal Brena": "嘉贝莉娜", "GalBrena": "嘉贝莉娜",
    # --- 2026-12-11 鸣潮 4.0「永明的烬焰」新载具「隧铠」---
    #   官方中文依据：4.0 前瞻通讯/官网「隧铠」；ASR 同音误写成「碎凯/遂凯/穗凯」。
    #   英文行保留官方罗马字 Sui Kai，不把英文名改成中文。
    "碎凯": "隧铠", "遂凯": "隧铠", "穗凯": "隧铠",
    # --- 2026-12-04 库洛新作《不完全燃烧》(Burn Nor Blaze) 首曝 reaction 二次校准 ---
    #   官方依据：官网 bnb.kurogames.com / burnnorblaze.kurogames.com、官方四语 PV 标题、
    #     首曝通稿（燃烧者 / 无名·罔理·薇薇利亚·塔罗斯 / 歼灭·压制·协力）。
    #   本片机翻错形：残酷游戏/残忍游戏=Kuro Games、燃烧或燃烧=Burn Nor Blaze、
    #     娜美计划=Project NAMI、Grom Blue=Granblue、Bythos Blast=原爆点、The Exustie=焦壳。
    #   只收无歧义泛化项；「老板→首领」「酒吧→状态条」这类高风险泛词不入表，走侧车逐 cue 覆盖。
    "残酷游戏": "库洛游戏", "残忍游戏": "库洛游戏", "黑罗": "库洛",
    "燃烧或燃烧": "《不完全燃烧》", "娜美计划": "代号 NAMI",
    "扭蛋": "抽卡", "Grom Blue": "《碧蓝幻想》", "Gran Blue": "《碧蓝幻想》",
    "Bythos Blast": "《原爆点》", "The Exustie": "《焦壳》", "Susan oo": "须佐之男",
    # --- 2026-12-06 同作日语 reaction（1159 cue）二校回灌 ---
    #   本片错形/残留：名帝（メイテイ）→《鸣潮》；ZZZ→《绝区零》；DBD→《黎明杀机》；
    #   rate/rank 中文行直留英文；Ignitus/Igniter＝燃烧者，Ignitis＝燃烧。
    #   角色名（罔理/薇薇利亚/塔罗斯）与逐句终稿走 bnbja 侧车，不做裸键。
    "名帝": "《鸣潮》",
    "《ZZZ》": "《绝区零》", "ZZZ": "《绝区零》",
    "《DBD》": "《黎明杀机》", "DBD": "黎明杀机",
    "「rate」": "「评分（rate）」", "「rank」": "「排名（rank）」",
    "pay-to-win（付费即赢）": "付费即赢（pay-to-win）",
    "《Burn Nor Blaze》": "《不完全燃烧》", "Burn Nor Blaze": "《不完全燃烧》",
    "Burn No Blaze": "《不完全燃烧》",
    "《The Exusti》": "《焦壳》", "The Exusti": "《焦壳》",
    "Ignitus": "燃烧者", "Igniter": "燃烧者", "Igniters": "燃烧者",
    "Ignitis": "燃烧", "Vivelia": "薇薇利亚",
    # --- 2026-12-06 同作英文 reaction（291 cue）二校回灌 ---
    #   本片 ASR 断词/错形：Weather ing Waves / Arkn ights / Arkn Rights / Gen ie mod /
    #     Ult Imates / Aetheria Restart / Pv E VP / c url games / K uro Games / hol iverse。
    #   只收无歧义错形；support/assault/Aegis 三职能与 co-op/motes/Gambit 走 CONTEXT_MAP 锚定。
    "Weather ing Waves": "《鸣潮》",
    "Arkn ights": "《明日方舟》", "Arkn Rights": "《明日方舟》",
    "Gen ie模组": "魔灵", "Gen ie mod": "魔灵",
    "Ult Imates": "终结技",
    "Aetheria Restart": "《伊瑟》", "Aetheria: Restart": "《伊瑟》",
    "Etheria Restart": "《伊瑟》",
    "Pv E VP": "PvPvE", "PvEVP": "PvPvE", "Pv EVP": "PvPvE",
    "ages character": "压制型角色",
    "《Night Ring》": "《艾尔登法环 黑夜君临》",
    "Rel ink": "《碧蓝幻想Relink》",
    "《碧蓝幻想 Relink》": "《碧蓝幻想Relink》",
    "《碧蓝幻想：Relink》": "《碧蓝幻想Relink》",
    "《艾尔登法环：黑夜君临》": "《艾尔登法环 黑夜君临》",
    "c url games": "库洛游戏", "K uro Games": "库洛游戏",
    "hol iverse": "米哈游（HoYoverse）", "Hol Iverse": "米哈游（HoYoverse）",
    "Burn or Blaze": "《不完全燃烧》",
    # --- 2026-12-02 《How is Lily's Theme This GOOD (Wuthering Waves - Where Life Blooms)》二次校准 ---
    #   片型：英文 ASR + 谷翻双语（中文在上/英文在下），221 cue。官方依据：
    #     先约电台《群星交错 音乐特辑 Vol.4》曲目页（Where Life Blooms＝《花与生命之咏》，
    #       演唱 Elena Borroni、曲/制作 沐可Linda）、2.4「轻掷欢呼之冕」与 2.5「生命不灭的轻歌」
    #       官网版本说明（七丘/露帕/卡提希娅/拉古那/今州/今汐/岁主「角」/黑海岸/守岸人）、
    #       3.3《自无垠处归航之星》、2.4《致以无名的抗争者》。
    #   谷翻把游戏名逐字直译；「风化波浪/风化浪潮」已在上文登记，这里补齐其余错形。
    "摇摆的波浪": "《鸣潮》", "摇曳的波浪": "《鸣潮》",
    "飞扬的波浪": "《鸣潮》", "飘扬的波浪": "《鸣潮》", "狼波": "《鸣潮》",
    #   曲名：Where Life Blooms 官中《花与生命之咏》（非「生命绽放的地方」）；
    #   Ode to the Nameless Martyr 官中《致以无名的抗争者》（谷翻「无名的玛尔塔/无名超市」）；
    #   Homecoming Star from the Unbound 官中《自无垠处归航之星》（谷翻「无界归来之星」）。
    "生命绽放的地方": "《花与生命之咏》", "生命绽放之处": "《花与生命之咏》",
    "无名的玛尔塔": "《致以无名的抗争者》", "无名超市": "《致以无名的抗争者》",
    #   2026-12-06 三校：曲名被 cue 边界拆成「《致 | 无名的抗争者》」时单行兜底补「以」；
    #   完整形不含该错形，替换幂等；不带书名号，避免叠《》。
    "致无名的抗争者": "致以无名的抗争者",
    "无界归来之星": "《自无垠处归航之星》",
    #   地名/人物：Jinzhou＝今州、Jinhsi＝今汐、Sentinel Jué＝岁主「角」、Ragunna＝拉古那、
    #   Cartethyia＝卡提希娅、Septimont＝七丘、Lupa＝露帕。
    "金乔": "今州", "金希": "今汐", "哨兵杰尔": "岁主「角」",
    "卡特里亚": "卡提希娅", "卡特拉弧": "卡提希娅篇",
    "塞普蒂蒙": "七丘", "塞普蒂蒙特": "七丘",
    #   主播口播专名：Corey / 频道 Everything Fantasy（谷翻「科里，一切幻想」）。
    "科里": "Corey", "一切幻想": "Everything Fantasy",
    #   中文行里残留的英文专名（谷翻未译）：直接回填官中，避免中文行夹带原文。
    "Sentinel Jer": "岁主「角」", "Jingjo": "今州", "Ginshi": "今汐",
    "Shawkeeper": "守岸人", "Luper Mia": "露帕",
    # 角色 / 专名（无条件，出现即改）
    # 2026-11-01《How Did You Join Arknights or Endfield?》：ASR 把 "AK, Endfield" 连读成
    #   AKfield/AKMfield。必须登记在**本表**而不是只放 ENDFIELD_BI_TERMS——默认 bi 趟先跑且含裸键
    #   AK→明日方舟，若本表无长键，"AKfield" 会先被咬成「明日方舟field」，endobi 趟再长的键也救不回来。
    "AKMfield": "明日方舟和终末地", "AKfield": "明日方舟和终末地",
    "Aklands": "明日方舟",           # "AK's" 的 ASR 连读形（#1460/#2560）
    "罗弗": "漂泊者", "罗孚": "漂泊者", "罗浮": "漂泊者",          # Rover
    "德妮雅": "达妮娅", "德娜": "达妮娅", "德尼亚": "达妮娅",      # Dena / Denia
    "拉德娜": "达妮娅",
    "艾美斯": "爱弥斯", "伊穆斯": "爱弥斯",                        # Améis / Immus
    "维丽娜": "维里奈", "维莉娜": "维里奈", "维琳娜": "维里奈",   # Verina
    "出奇西亚": "炽霞",                                            # Chixia
    "阳阳": "秧秧",                                                # Yangyang
    "金汐": "今汐", "今析": "今汐",                                # Jinsy
    "陵阳": "凌阳",                                                # Lingyang
    "金阁": "今州",                                                # Gigo/Jingo 地名→今州（Jinzhou 官方译名；不再经“金戈”中转，消除级联金戈->今州隐患）
    "丹金": "丹瑾", "达宁": "丹瑾",                                # Danjin
    "迅哨": "岁主",                                                # Sentinel 岁主
    "哀歌者": "鸣式",                                              # 鸣式（鸣潮怪物）
    "灵魂誓约者": "昭日者",                                        # soul sworn 官方译名
    "光属性": "衍射属性",                                          # spectro 元素
    "沃奥": "阿尔图罗",                                            # Arcturo
    "日雪": "绯雪",                                                # Xueli?  绯雪
    "大建筑师": "残星会会长",                                      # Fractsidus 首领
    "暮羽": "木禺",                                                # Mu-Yu? 木禺
    "战狼": "Crywolf",                                             # 保留英文专名
    "男爵勋爵": "巴伦阁下",                                        # Lord Baron

    # --- 2026-10-24 《致予新世界》音乐会 reaction 二校（官方中文名）---
    # 曲名（书名号键，避免误伤普通语义）；依据见文件头 docstring。
    "《为你的生命奔跑》": "《无所遁藏》", "《为我的生命奔跑》": "《无所遁藏》",
    "《Unwritten》（未书写）": "《若能触及群星》", "《Unwritten》": "《若能触及群星》",
    "《Light》": "《L!!!!ght》",
    "《Dawn Breaker》": "《Dawnbreaker》", "Dawn Breaker": "Dawnbreaker",
    "《Deadline Disco》": "《极限迪斯科》",
    "《世界觉醒》": "《Waking of a World》",
    "《远航星》": "《远航星的告别》",
    # 夏空（Ciaccona）的英文 ASR 变体；同族 Shakona 已由 CONTEXT_MAP 处理。
    "Chiaona": "夏空", "Chiaakona": "夏空", "Chakona": "夏空",

    # --- 2026-08-29 并入：srt_calibrator.py CHINESE_TERM_FIXES ---
    "泰莎不和谐": "残象",                                          # Tacet Discord 整词优先（勿留中间形态，2026-10-20 修）
    "泰莎": "残象",                                                # Tessa -> Tacet -> 残象
    "吉恩": "忌炎",                                                # Jiyan
    "金戈市政厅": "今州市政厅",                                    # Jinzhou City Hall（长词优先）
    "金戈": "今州",                                                # Jinzhou（"金阁"->金戈 会再级联成今州）
    "静乔": "今州",                                                # Jingjo 音译
    "煌龙": "瑝珑", "煌珑": "瑝珑",                                # Huanglong，官方写法瑝珑（2026-08-29 依 wiki 区域名修正）
    "弗雷杜斯": "残星会",                                          # Fractsidus
    # "弗拉德" 2026-11-18 迁至 CONTEXT_MAP：裸 3 字键会咬穿官方名「埃弗拉德金库」
    "声诺光盘": "声碟",                                            # sono disc（长词优先）
    "声诺": "声碟",                                                # sono
    # --- 2026-08-29 并入：fix_srt.py TERM_FIXES_ZH（中文行里的英文残留名） ---
    "Jingjo": "今州", "Jingo": "今州", "Gingjo": "今州",
    # ↑ 2026-11-02 目标由 Jinzhou 改为官方中文「今州」。旧值是「拉丁→拉丁」归一化：
    #   中文行被改成 Jinzhou 后，下游 ctx (r"\bJinzhou\b"…) 锚的是**参考行**，而 ASR 参考行
    #   实际写 Jingjo/Jingo（不含 Jinzhou），于是一辈子命不中，中文行永久卡着拉丁残留。
    #   实测：鸣潮 reaction Part 1 #881「是Jinzhou的未来。」。同批 :76 Fraidus→残星会 已是正确范式。
    "Hang Long": "Huanglong", "Wang Long": "Huanglong", "Guang Long": "Huanglong",
    "Fraidus": "残星会", "Fraid": "残星会",                # 2026-10-25 中文行直接归官方中文（英文残留另由 EN_LINE 处理）
    "Gian": "忌炎", "Chizzy": "忌炎",
    "sono 光盘": "声碟", "sono disc": "声碟",
    "Sono 光盘": "声碟", "Sono disc": "声碟",
    # --- 2026-08-29 并入：7月 WW 演唱会脚本通用专名（calibrate_ww/auto_correct） ---
    "short守": "守岸人", "Short守": "守岸人",                      # Shorekeeper 半音译
    "查米莉亚": "椿",                                              # 椿（Camellya）官方中文名，依 md 中英对照
    "基地掉落": "贝斯 drop", "基地下降": "贝斯下降", "那个基地": "那个贝斯",  # bass 误听
    # --- 2026-08-29 依 wiki.kurobbs.com 官方名词校准 ---
    "飞镰之猩": "飞廉之猩",                                        # wiki 声骸/敌人条目作 飞廉之猩（全息战略条目"飞镰"为笔误）
    # 注：fix_srt.py 的 刀疤/疤痕->Scar、Threnodian 等->无冠者 存疑/与 CONTEXT_MAP 冲突，未并入

    # --- 2026-08-29 鸣潮 3.6 片源（蜃云灯影，凡尘剑心）名词级校准 ---
    # 清宵（Qingxiao，3.6 新共鸣者）的 ASR 音译残留
    "青霄": "清宵",
    "Ching Xiao": "清宵", "Chingsha": "清宵", "Ching Sha": "清宵",
    "Chingcha": "清宵", "Chingsho": "清宵", "Chingo": "清宵",
    "Ching": "清宵",                                               # 长 key 先行，裸 "Ching" 殿后（本表按键长降序应用）
    # 玄方城（Xuanfang Hold）
    "Schwanfong Hold": "玄方城", "Shwanfong Hold": "玄方城",
    "Schwan Fong": "玄方城", "Schwangfong": "玄方城",
    "Schwanfong": "玄方城", "Shwanfong": "玄方城",
    "Schwanfang": "玄方城", "Schwangfun": "玄方城",
    # 梦州（Mengzhou）
    "Menjo市": "梦州城", "Mong Joe": "梦州", "Mongjo": "梦州",
    "Menjo": "梦州", "Mjo": "梦州",
    # 其它专名
    "Muyu": "木禺",                                                # 3.5 反派木禺
    "月狐岁主希恩": "岁主心月狐",                                  # Sentinel Sheen the Moon Fox（长词优先）
    "Sheen": "心月狐",                                             # 月狐 Sheen 官方全名 心月狐（独立指代用全名，长词规则先行不会重复）
    "月狐希恩": "心月狐",                                          # 语序调整为官方名
    "希恩": "心月狐",                                              # 旧译名统一为官方全名 心月狐
    "哨兵谐振器": "岁主共鸣者",                                    # Sentinel resonator（岁主共鸣者=官方 Resonator；长键先于 ctx 哨兵->岁主）
    "岁主谐振器": "岁主共鸣者",                                    # 防御性收录：ctx 哨兵->岁主 跑过一遍后的中间形态（谐振器=机翻 resonator）
    "谢恩": "心月狐",                                              # Shane（Sheen 音近变体）
    "Sentinel": "岁主",                                            # 中文行残留的英文 Sentinel
    "虚空法师": "幽客",                                            # Nethermancer（幕间官方名「幽客销残声」）
    "tacet标记": "声痕",                                           # tacet mark 官方名 声痕
    "Tazid": "残象", "tusset": "残象",                             # Tacet Discord 误听（沿 泰莎->残象 先例）
    "Jangghue": "江湖", "Jangghu": "江湖",                         # jianghu 误听
    "Fogville Pagoda": "Fogveil Pagoda", "Fogville Pagota": "Fogveil Pagoda",
    "Fog Val": "Fogveil Pagoda",                                   # 统一为正确英文拼写（官方中文名待核）
    "福格维尔宝塔": "Fogveil Pagoda", "福格维尔巴戈塔": "Fogveil Pagoda",  # 同上，音译残留
    "福格维尔皮戈塔": "Fogveil Pagoda",                            # 同上（Fogville Pigota 变体）
    # --- 2026-08-30 清宵与景燃 3.6 主线 Reaction 片源 校准新增 ---
    "清沙": "清宵",                                                # Ching Sha
    "清筱": "清宵",                                                # Ching Shiao
    "施万丰（玄方城）": "玄方城",                                  # 双重写法去重（长 key 先行）
    "施万丰": "玄方城",                                            # Schwanfong 音译残留
    "Schwanfung": "玄方城", "Schwanfun": "玄方城",                 # Schwanfong Hold 变体
    # --- 2026-10-04 英文原声 3.7 反应片：Schwan(=Xuan 玄) 音译残留（施万/施旺/方旺 系）---
    "施万方堡": "玄方城", "施旺丰堡": "玄方城", "施万丰堡": "玄方城",
    "施万方": "玄方", "施旺丰": "玄方",
    "施万": "玄方", "施旺": "玄方", "方旺": "玄方",
    # 英文原声残留：Nexus 未被谷翻，且被裸键"exus->隧者"误咬成"N隧者"（长键 Nexus 先行即可）
    "Nexus": "枢纽", "nexus": "枢纽",
    # 英文原声残留（2026-10-04 3.7 反应片）：谷翻整词未译，中文行内留英文专名
    "Swaming": "锁暝", "Swarming": "锁暝", "Mhjo": "梦州", "mjo": "梦州",
    "Tacet": "残象", "Arbiter": "御者",   # 2026-10-05 用户裁决：Arbiter 官方中文=御者（原误沉淀"仲裁者"；与韩语模式 어자->御者 及 3.7 精校报告一致）
    "模范狗": "模范医生",                                          # exemplary dog 系 ASR 误听（exemplary doc→模范医生，2026-11-13 莉莉 r3）
    # 2026-10-04 二次校准补：英文整词残留（官方中文已核）
    "Taca Discord": "残象", "Tacit Discord": "残象", "Tacet Discord": "残象",
    "Wither Waves": "鸣潮", "Withering Waves": "鸣潮",
    "Schwang": "玄方", "Schwan": "玄方",
    "Mongo": "梦州",                                               # Mongjo/Mong 误听
    "Nethermancer": "幽客",                                        # 中文行残留英文
    # 2026-10-05 第二部 3.7 reaction 片（I Wasn't Ready...）二次校准：中文行英文/生僻错形残留
    "Nexus Fox": "天罗狐影", "枢纽 Fox": "天罗狐影", "枢纽Fox": "天罗狐影",  # 长键先于 Nexus->枢纽
    "Prolog": "序章",                                              # 序章（#5147）
    "Evedroping": "偷听",                                         # eavesdropping 漏听（#2537）
    "Wibes": "感觉", "wibes": "感觉",                             # vibes 错拼（#5739）
    "Thingabob": "那玩意儿", "thingabob": "那玩意儿", "abobb": "玩意儿",  # thingamabob 断词（#5731/#5733）
    "Autopet": "机关宠物", "autopet": "机关宠物",                  # 玄方城机关宠物维修（#1908）
    "shling鸟": "玄翎雀",                                         # Xuanling/Lling bird（#5455；2026-11-10 二校改官方名 玄翎雀，旧目标「天鹅灵鸟」废止）
    "玄方城hold": "玄方城",                                       # Schwanfong Hold 中英混合残留
    "玄方fangjo": "玄方城", "玄方fang": "玄方城",                 # 长键先行
    "玄方 Fong": "玄方", "玄方f": "玄方",                         # 玄方碎形（#3303/#7174）
    "Shrung": "玄方城",                                           # miniature Schwan(fong Hold) 跨行残段（#5680）
    "唐唐宁": "同宁",                                             # Tang Tang Ning 谷翻（长键先于"唐宁"，防单遍残留"唐同宁"，#200）
    # 2026-10-04 补全长键：裸键"枯萎"（学习库 bi|枯萎->鸣潮）会抢先命中，把"枯萎的波浪/枯萎波浪/
    #   枯萎浪潮"咬成"鸣潮的波浪/鸣潮浪/鸣潮潮"；补这些长键（长键先行）即可整体归"鸣潮"。
    "枯萎的波浪": "鸣潮", "枯萎浪潮": "鸣潮", "枯萎波浪": "鸣潮",
    "枯萎之波": "鸣潮", "枯萎浪": "鸣潮",
    "枯萎波": "鸣潮",                                              # Withering Wave -> Wuthering Waves（注意 枯萎 作动词"wither"时不改）
    # --- 2026-09-01 "This is the most I've ever cried over a game"(鸣潮) 校对沉淀 ---
    "西罗诺德": "鸣式",                                            # Thronodian（英文 asr 变体误音译 -> 官方名 鸣式）
    "伊梅思": "爱弥斯",                                            # Imeth/Immeth（asr 变体 -> 爱弥斯）
    # --- 2026-10-16 鸣潮同人番组「二回目のエイメス潮汐任務」二次校准（名词漏校/漏译修正）---
    "埃姆斯": "爱弥斯", "海姆斯": "爱弥斯", "Emes": "爱弥斯",       # Aemeath/爱弥斯（标题「エイメス潮汐任務」）ASR 音译残留：译文 Emes/海姆斯/埃姆斯 三种写法统一回官方名 爱弥斯
    "石头调整任务": "潮汐任务", "石钻任务": "潮汐任务",             # 調石任務 为 潮汐任務(chōseki) 同音 ASR 误识，bing 按字面直译错；依标题「潮汐任務」订正
    "拉海洛伊": "拉海洛",                                          # Lahai-Roi（2026-09-09 依官方对照表/wiki 修正：官方中文=拉海洛，原误统一为"拉海罗伊"）
    "拉海罗伊": "拉海洛",                                          # 同上：旧沉淀目标"拉海罗伊"收敛回官方名（长键"拉海洛伊"先行）
    "西吉鲁姆": "辛吉勒姆",                                        # Sigilum（asr 变体，官方中文 辛吉勒姆，2026-09-10 依官方3.1内容说明/鸣潮助手修正）
    "埃克斯德": "隧者",                                            # Exorder（音译残留 -> 官方中文 隧者，依库街区/鸣潮助手图鉴）
    # --- 2026-09-01 同一鸣潮片源二次精修(fixin round2) 补充沉淀 ---
    "狄奥德": "鸣式",                                              # Theodian（asr 变体 -> 鸣式）
    "Exoriders": "隧者", "Exorider": "隧者",                       # Exostrider 复/单数变体（中文残留英文时统一为官方名 隧者）
    "舰队雪花": "飞行雪绒", "雪绒舰队": "飞行雪绒",              # Fleet Snowfluff = 飞行雪绒（爱弥斯歌手化名，2026-10-24 依萌娘百科/Apple Music《飞行雪绒》EP 修正旧音译）
    "舰队雪绒": "飞行雪绒", "舰队雪绒花": "飞行雪绒",             # 长词优先；裸"雪绒/雪花/雪绒花"是普通词勿在此改
    # --- 2026-09-04 THIS_IS_CRAZY_Hsin（Suoming Gameplay Reaction，鸣潮 3.6）校准新增 ---
    "苏明": "锁暝", "苏凌": "锁暝", "苏舒明": "锁暝",              # Suoming 锁暝（3.6 共鸣者，ASR 音译残留）
    "Suming": "锁暝", "Suling": "锁暝", "Schuming": "锁暝", "Summit": "锁暝",
    "静然": "景燃", "晶隆": "景燃", "Jing Rang": "景燃", "Jingron": "景燃",  # Jing Ran/Jing Rang/Jingron = 景燃
    "丁然": "景燃", "riping ran": "景燃",                          # Ding Ran / riping ran（ASR 变体）= 景燃
    "Yangyang": "秧秧",                                          # 秧秧 英文残留
    "Yang Yang": "秧秧",                                         # 2026-11-09 二次校准：分写英文残留（本片 cue2131/2357），仅作用于中文行
    "Wua": "鸣潮",                                              # Wuthering Waves 误听
    "Mango": "梦州",                                            # Mengzhou 误听（沿 Mongo->梦州 先例）
    "莲吉": "恋次",                                             # Renji（死神）官方中文 恋次
    # --- 2026-09-09 Streamers React to Hsin & Suoming Gameplay Leaks（鸣潮 3.7 心月狐/锁暝 英文谷歌翻译 Reaction 片）首轮验证 ---
    # 首轮 10 处改动全由既有映射覆盖：希恩/Sheen->心月狐、swimming->锁暝、枯萎波(blight wave)->鸣潮、
    # 哨兵->岁主；用户确认 blight wave 保持「鸣潮」不改成 枯萎浪。
    # 二次校准（检索官方中文后新增，2026-09-09）：
    "弗罗洛娃": "弗洛洛", "弗罗洛瓦": "弗洛洛",                    # Frolova（鸣潮湮灭角色，所属残星会）官方 弗洛洛
    "Frolova": "弗洛洛", "Phrolova": "弗洛洛",                     # 英文残留（wuthering.gg 作 Phrolova）
    "Chisa": "千咲", "CHISA": "千咲",                              # Chisa=千咲（英文恰为千咲罗马音；解弦之眼/剪刀角色）
    "恶魔杀手": "鬼灭之刃",                                        # Demon Slayer 官方中文 鬼灭之刃
    "无限城堡": "无限城",                                          # Infinity Castle（鬼灭之刃场景）官方 无限城
    "域扩展": "领域展开",                                         # domain expansion（咒术回战）官方 领域展开；不设"域展开"键，避免与结果"领域展开"的子串级联
    # --- 2026-09-05 This_is_the_most_Ive_ever_cried_over_a_game（鸣潮 3.x 拉海罗伊/星炬学院片）三次校准沉淀 ---
    # 鸣式(Threnodian) ASR/机翻变体全覆盖（西罗诺德/狄奥德 已有）
    "狄奥迪亚": "鸣式", "瑟罗诺德": "鸣式", "瑟罗诺迪安": "鸣式",
    "瑟罗诺迪亚": "鸣式", "斯罗诺多尼亚": "鸣式",
    "索罗诺德人": "鸣式", "索罗诺德": "鸣式",
    "索诺德人": "鸣式", "索诺德": "鸣式",
    "Thronodian": "鸣式", "Thrronodonian": "鸣式", "Thronodonian": "鸣式",
    "Thenodian": "鸣式", "Theodian": "鸣式", "Zenodian": "鸣式", "Tenodian": "鸣式",
    # 鸣式·阿列夫一（ALF1/Alf one/Alfan，官方中文=阿列夫一，虚无鸣式/黑洞形象；2026-09-10 依官方访谈/库街区修正，"阿尔凡"沉淀作废）
    # 注意键序：Alf one/ALF one/ALF 1/ALF1 长键先行，防"Alf"裸键咬出半截
    "阿尔夫": "阿列夫一", "ALF1": "阿列夫一", "LF1": "阿列夫一",
    "阿尔凡": "阿列夫一", "Alfan": "阿列夫一",
    "阿尔夫一人": "阿列夫一", "阿尔夫一定": "阿列夫一", "阿尔法之一": "阿列夫一",
    "ALF one": "阿列夫一", "Alf one": "阿列夫一", "ALF 1": "阿列夫一",
    "ALF": "阿列夫一", "Alf": "阿列夫一",
    # Exostrider 变体（官方中文 隧者，2026-09-08 依库街区/鸣潮助手图鉴确认后统一）
    "Exorder": "隧者", "Exorrider": "隧者",
    "Exo Strider": "隧者", "exor strider": "隧者",
    # Sigilum（黑色机兵/声骸）变体 -> 辛吉勒姆（官方中文，2026-09-10 依官方3.1内容说明/鸣潮助手修正）
    "Sigilum": "辛吉勒姆", "Sigulum": "辛吉勒姆", "Sigilm": "辛吉勒姆", "Sigilium": "辛吉勒姆",
    "Sidelum": "辛吉勒姆", "西古鲁姆": "辛吉勒姆",
    # 爱弥斯(Imeth) ASR 变体补全（伊穆斯 已有）
    "伊莫斯": "爱弥斯", "伊梅斯": "爱弥斯", "伊茅斯": "爱弥斯",
    "阿莫斯": "爱弥斯", "阿梅斯": "爱弥斯",
    "Immeth": "爱弥斯", "Ameth": "爱弥斯",
    # 拉海洛(Lahai-Roi) 地名变体（长键先行，"拉希罗"殿后）；2026-09-09 目标由"拉海罗伊"修正为官方"拉海洛"
    "拉希罗伊": "拉海洛", "拉希罗": "拉海洛",
    "莱艾·罗伊": "拉海洛", "莱伊·罗伊": "拉海洛",
    "La Hairoy": "拉海洛", "La Hyroy": "拉海洛", "La Hyro": "拉海洛",
    # 飞行雪绒(Fleet Snowfluff) 英文残留（长键先行；2026-10-24 修正旧音译"弗利特·斯诺芙"）
    "Fleet Snowfluff's": "飞行雪绒的", "Fleet Snowflow's": "飞行雪绒的",
    "Fleet Snowfluff": "飞行雪绒", "Fleet Snowflow": "飞行雪绒", "Fleet Snowfl": "飞行雪绒",
    # 其它专名/术语
    "Syncrate": "同步率", "Solaris": "索拉里斯",
    "Strider Gate": "隧门", "Stridergate": "隧门",
    "逆雨": "溯洄雨", "风化波浪": "鸣潮", "风化浪潮": "鸣潮", "风化浪": "鸣潮", "星火学院": "星炬学院",
    # --- 同片三次校准补充（Resonator/Lament/Astrite/Crownless 等鸣潮官方词 + ASR 变体）---
    "风化波": "鸣潮",                                              # Weathering Wave 系列
    # 2026-11-13 二校回灌：删除裸键「路虎/漫游车→漂泊者」。
    #   裸键会把 electro rover（电动漫游车）也咬成漂泊者；Rover 改走下方 CONTEXT_MAP
    #   (?<!electro )\bRover\b 参考行锚定，普通 rover/路虎 不再命中。
    # --- 2026-11-08 Jadealy《鸣潮》3.8 前瞻 Reaction 片二校回灌 ---
    #   键一律取中文行实际形态、整串唯一且非通用词；官方依据写行尾（T1=片内官中台词 cue）。
    "海浪版": "《鸣潮》版本",                    # T1 #43「欢迎来到《鸣潮》3 .」；wuth ering waves version
    "Mother ing Waves": "《鸣潮》",             # T1 #43；Wuthering Waves 的 ASR 误听残形
    "VU VA": "鸣潮",                            # T1 #43；WuWa 的 ASR 误听残形
    "wuva livest ream": "鸣潮直播",             # T1 #44「8版本前瞻通讯」；WuWa livestream
    "火星车头": "漂泊者头",                     # T1 #42/#50「漂泊者」；rover head
    "Brand t": "布兰特",                        # T2 Brant=布兰特（bilingual.py:1096）；ASR 断词
    "卢伊拉": "洛瑟菈",                         # T2 Lucilla=洛瑟菈（bilingual.py:450）
    "同步员": "同步者",                                            # synchronist 统一
    "异能跨步者": "隧者", "跨行者": "隧者",                  # exor strider 机翻/简写
    # 2026-09-22 补：Exostrider 的**子词直译**机翻形态（Exo=外骨骼 + strider=行者/跨步者）。
    # 此前只收了音译/简写错形（异能跨步者/跨行者/步行者），漏了这条最高频的直译，导致校准后仍留"外骨骼行者"。
    # 键序无需手排（_replace_report 自动长键优先），但**必须补复数形态**防短键咬出"…们"。
    "外骨骼行者们": "隧者", "外骨骼行者": "隧者",
    "外骨骼的行者": "隧者", "外骨骼跨步者": "隧者",
    "小伊斯": "小爱弥斯", "利莫斯": "爱弥斯",                      # little Ith / Limoth
    "Imeth": "爱弥斯", "IMATH": "爱弥斯", "IMth": "爱弥斯", "IMAD": "爱弥斯",
    "Sigon": "辛吉勒姆",                                           # Sigilum 变体
    "Strider 门": "隧门", "strider门": "隧门", "跨门": "隧门", "跨步门": "隧门",
    "Exor": "隧者",                                              # 裸词残留（Exostrider 不含子串 Exor，安全）
    "skyarch": "天槎",  # Sky Ark=天槎空间站（3.1 稷廷科研站）；旧目标"天弧"为误沉淀，2026-10-27 依官方 3.1 内容说明修正
    "academyy": "学院", "N'avorora": "恩沃拉",
    "Hanglo": "瑝珑",                                              # Huanglong 误听
    "广珠": "广州", "坎特雷拉": "坎特蕾拉", "空隙物质": "虚空物质",
    "Amorei": "OMORI",                                             # 2023 催泪游戏 Omori 误听
    # --- 2026-09-05 补漏（伊思/Rover 残留）---
    "伊思": "爱弥斯",                                              # Ith（#563 伊思的房子）
    "Rover": "漂泊者",                                             # 中文行英文残留（#23/#561）
    # --- 2026-09-08 二次校准沉淀（Thanks La 声优讨论片 + 官方名词检索）---
    # Buling=卜灵（鸣潮 2.4+ 角色，梦州方士；官方中文名依 wiki/genshin-builds 配音表核实；
    # 中文配音 张晔，英文配音 Elizabeth Chu。本片正文未出现，沉淀供后续片源）
    "Buling": "卜灵", "布灵": "卜灵",
    # --- 2026-09-08 NIKKE Player Reacts to WW's BEST Story Cinematics（鸣潮三短片 Reaction）新增 ---
    "呼啸波": "鸣潮",                                              # Wuthering Waves 直译
    "阿马斯": "爱弥斯",                                            # Amath = Aemeath（3.1 共鸣者）
    "卡西亚": "卡提希娅",                                          # Carthia = Cartethyia（2.2 共鸣者）
    "哨兵 Chuy": "岁主·角",                                        # Sentinel Chuy = 岁主角（今州岁主，官方英文 Jué）
    "哨兵 Ju'e": "岁主·角",                                        # Sentinel Ju'e = 岁主角
    "金州爵": "今州角",                                            # Jinzhou Jue（"爵"为"角"音译，整词优先）
    "Carthea": "卡提希娅",                                         # Carthea 王国 = 卡提希娅
    "Exos Rider": "隧者",                                         # Exos Rider = Exostrider 变体（官方中文 隧者）
    "她得救的人": "她拯救的人",                                    # the people she's saved
    "年龄已定": "岁月已定",                                        # age has decreed（岁月已注定）
    "Strider": "隧者",                                             # 《拯救》短片爱弥斯唤醒的隧者机甲（Exostrider 简称）
    # --- 2026-09-10 Wuthering Waves 3.1 Story Reaction (Stream #2) 二次校准沉淀 ---
    # 长键不完整残留根因：首轮只有部分变体键，导致 "Immethy"->"爱弥斯y"、"Exordder"->"隧者dder"、
    # "Exorid"->"隧者id"、"exor striders"->"隧者s" 这类半截替换；本块补全变体键。
    "Immethy": "爱弥斯", "Imethy": "爱弥斯",                       # Aemeath 变体（长键优先，防 Immeth 键先咬出"爱弥斯y"）
    "Exordder": "隧者", "Exorid": "隧者",                          # Exostrider ASR 变体
    "exor striders": "隧者",                                       # 复数键（长键优先，防 exor strider 键咬出"隧者s"）
    "拉罗伊": "拉海洛",                                            # Lahai-Roi 碎片（拉海-罗伊被机翻截断）
    "海罗伊": "拉海洛",                                            # Lahai-Roi 缺"拉"前缀截断（#18628/21408/25153/25543；长键"拉海罗伊"先行不冲突）
    "Thrronodian": "鸣式", "Thrronodians": "鸣式",                 # Threnodian 双r ASR 变体（含复数）
    # --- 2026-09-10 二次校准（依官方中文检索修正）新增 ---
    "虚空风暴潮": "虚质磁暴", "虚质风暴潮": "虚质磁暴",             # 长键先行；官方词条=虚质磁暴（2026-10-24 依萌娘百科/官方剧情文本修正旧目标"虚质风暴"）
    "虚空风暴": "虚质磁暴", "虚质风暴": "虚质磁暴",                 # Voidstorm 官方中文=虚质磁暴（拉海洛区域性海蚀现象）
    "星游学园": "星炬学院",                                         # Star Tour Academy = 星炬学院 ASR 变体（#15214）
    "Laai Roy": "拉海洛",                                           # Lahai-Roi ASR 变体（#4278 Laai Roy is my responsibility）
    # --- 2026-10-12 WuWa 3.3 Story Reaction（I must save Aemeath!，10653 cue）二次校准沉淀 ---
    # 官方依据：库洛 3.3 公告 mc.kurogames.com/news/4551（绯雪=特别对策组唯一成员、隧者计划、
    # 黯原/恒黯之原、罗伊神话中赫龙格被巴德尔封印）、官方英文站（Lahai-Roi = Solaris's
    # Extreme，situated beneath the Roya Frostlands，Spacetrek Collective's Startorch
    # Academy）、NGA 拉海洛考据帖
    # （巴德尔=万米最大隧者/太阳朔尔化身，与灭世邪祇赫龙格终焉之战）、日文 wiki 用语翻译
    # （绯雪=Hiyuki、鸣式=Threnodian）。
    # Lahai-Roi 本片谷翻错形：ASR "La Hyroy/Lyroy" 被谷翻拆成"拉·伊鲁罗伊"等碎片
    "拉·伊鲁罗伊": "拉海洛", "拉·伊鲁伊": "拉海洛", "拉·伊鲁罗": "拉海洛",
    "海洛伊": "拉海洛", "拉伊罗伊罗伊": "拉海洛", "拉伊罗": "拉海洛",
    "莱罗伊": "拉海洛",                                             # 双语表补录（韩语表虽有同名键，双语模式勿依赖他表）
    # ASR "the demer" 谷翻"德默尔"=黯原（Dimmr Plains，#573 既有沉淀：3.3 官方新地区）。
    # ⚠ 教训：wuthering.gg 第三方地图 zh-Hans 页名"迪姆平原"系机翻，一度误导本轮判为
    # "迪姆平原"，与 #573 官方沉淀冲突后被 ENTITIES 注册冲突检查拦下纠正——第三方站
    # 页名不可直接当官方译名，须以库洛公告/游戏内地名为准。
    "德默尔": "黯原",
    # Lahai-Roi 谷翻独立形"拉伊罗伊"（长键须先于"拉伊罗"应用，否则短键咬出"拉海洛伊"畸形；
    # #1062/1148/1170/5683 实测）。同理"海洛伊"的后缀粘连形须先行，防替换后残留"河/气象"：
    "拉伊罗伊": "拉海洛", "海洛伊河": "拉海洛", "海洛伊气象": "拉海洛气象学",
    # Exor Rider 谷翻形：整词"艾克索/埃克索 骑士"->隧者（#396/4015，参考行 exor rider 语境；
    # 裸"骑士"戒律禁入，走 CONTEXT_MAP \brider\b 锚定 #2269）
    "艾克索骑士": "隧者", "埃克索骑士": "隧者",
    # '日向/日行'与 ASR 粘连字的组合（'日树/日纪'先例 #523；组合词无通用歧义，且 BILINGUAL
    # 先于 CONTEXT_MAP 应用，长键先行消化后 ctx 的裸"日向"不再误命中）：
    "日向树": "绯雪", "日向月": "绯雪", "日向梦": "绯雪", "日向木": "绯雪",
    "日行城": "绯雪", "日向城": "绯雪",
    # 特别对策组：3.3 公告官方组织名；ASR "Special Response Force" 谷翻"特种反应部队"
    "特种反应部队": "特别对策组",
    # Thrronodonian：本片 ASR 比先例键 Thrronodian(#448) 多一音节，谷翻当国名"索罗诺多尼亚"；
    # 主播复述剧情用的是类别名 Threnodian=鸣式（"封印隧门之外的那只鸣式"即官方设定中被
    # 巴德尔封印于黯原的赫龙格；个体名主播未念出，勿擅自升级为专名）
    "索罗诺多尼亚人": "鸣式", "索罗诺多尼亚": "鸣式",
    # Nastasha 谷翻错形（诺斯塔系）
    "诺斯塔希亚": "娜斯塔霞", "诺斯塔希": "娜斯塔霞",
    # N'ora/Nav'ora：库内 3.2 片 confirmed "N'vora"->恩沃拉，本片同角色 ASR 变体随库内目标
    "N'ora": "恩沃拉", "Nav'ora": "恩沃拉",
    # Exo Strider 整词错形："隧者游侠"仅 Exo Strider 语境组合，安全裸键
    "隧者游侠": "隧者",
    # Strider Gate 纯音译组合（"斯特赖德门"明确组合可裸键；裸"斯特赖德"走 ctx 防人名误伤）
    "斯特赖德门": "隧门",
    "舰队雪毛": "飞行雪绒",                                          # Fleet Snowfluff（#18043；2026-10-24 修正旧音译）
    # --- 2026-10-12 WUWA CONCERT WATCHPARTY REACTION（演唱会观看派对反应片，3470 cue）校准新增 ---
    # Lahai-Roi 谷翻"拉伊鲁瓦/拉·伊鲁瓦"形：长键须先于"鲁瓦->漂泊者"（Rover ASR 变体键），
    # 否则"拉伊鲁瓦"被咬出"拉伊漂泊者"畸形（#392/2752/2753 实测）：
    "拉伊鲁瓦": "拉海洛", "拉·伊鲁瓦": "拉海洛",
    # Septimont 官方=七丘（库洛 2.4 公告 mc.kurogames.com/news/2744「全新区域：七丘」）；
    # 长键先于学习库"塞普蒂蒙->七丘"，防残尾"七丘特"（#392 实测）：
    "塞普蒂蒙特": "七丘",
    # Dennia ASR 变体 Daniel 谷翻"丹尼尔"：长键先于"丹尼->达妮娅"，防残尾"达妮娅尔"（#2288/2300/2343/2594 实测）：
    "丹尼尔": "达妮娅",
    # Wua 谷翻整体形"吴阿"：长键先于 ctx 裸"吴->鸣潮"，防残尾"鸣潮阿"（#434 实测）：
    "吴阿": "鸣潮", "武阿": "鸣潮",
    # 银林（Yinlin 谷翻错形，与"尹琳->吟霖"同类，#664 漏校）：
    "银林": "吟霖",
    # resonator 机翻"共振器"（学习库已有"谐振器->共鸣者" confirmed，同类补齐，#541 漏校）：
    "共振器": "共鸣者",
    "共振者": "共鸣者",                                             # 共振≠共鸣 错字变体（#827 resonator->共振者）
    "王峰堡": "玄方城", "王方堡": "玄方城",                       # Schwanfong Hold 机翻错形（#976/#1258/#1333/#1189；不碰"王方"本人）
    # Lupa ASR 错形"露巴"（参考行 Luba，#2579 漏校；"露巴"非常用词裸键安全）：
    "露巴": "露帕",
    # Wuthering Waves ASR "Weathering wave" 谷翻"耐候波浪"（#2787；"耐候波浪"裸键安全）：
    "耐候波浪": "鸣潮",
    # Flova 英文残留（拉海洛漫游车"弗洛瓦·达妮娅·西格莉卡号"命名三人组，#3184；裸键安全）：
    "Flova": "弗洛洛", "弗洛瓦": "弗洛洛",
    # --- 2026-10-12 演唱会反应片二次校准（官方中文逐句复查，英文残留/ASR 变体补漏）---
    "Shorekeeper": "守岸人",                                       # #451/474 谷翻保留英文（Shortkeeper 变体已有键，本尊补齐）
    "Ith": "爱弥斯",                                               # #597 "sell as much as Ith" 谷翻保留英文（CONTEXT \bIth\b 只锚中文"伊斯"，补英文残留）
    "Kultcharo": "卡卡罗", "Kolaro": "卡卡罗", "Kcharo": "卡卡罗",
    "Karo": "卡卡罗",                                              # Calcharo 卡卡罗 ASR 变体族（#609/611 长键先行防短键"Karo"咬残）
    "Mangzo": "梦州",                                              # #625 "part of the not Mangzo region"=非梦州地区（Mengjo/Mongjo 同族）
    "PGR": "战双帕弥什",                                           # #633/635/638/648/725 谷翻保留缩写（官方中文全称；#641 被谷翻误译"研究生"走侧车）
    "Wooa": "鸣潮",                                                # #933 WuWa ASR 双 O 变体
    "Immoth": "爱弥斯",                                            # #994 "my bike was playing the Immoth songs"（Imeth 同族 ASR）
    "VUA": "鸣潮",                                                 # #1672 "the actual like VUA concert tour"（WuWa ASR 变体，LA/新加坡巡演语境）
    "Zenless": "绝区零",                                           # #822/896/921/1541 绝区零官方英文名（用户规则：绝区零）
    "Ginsi": "今汐",                                               # #334 Jinhsi ASR（"姜吉"=Gingi 误译走侧车）
    "Dingron": "景燃",                                             # #346 Ding Ran ASR 粘连（"可惜我还没有景燃"抽卡语境）
    "Jiyan": "忌炎",                                               # #661/664 中文行英文残留改官方中文（原沉淀 Gian->Jiyan 保留英文，二次校准统一改中文）
    "Encore": "安可",                                              # 三轮补漏：鸣潮角色官方中文=安可（#2440"她太年轻不能工作"=小孩子角色铁证、
                                                                   #   #2951/2952；zh 行均为角色指代，英文"再来一个"义在中文行未出现）
    # ⚠ 勿收 "Woola"->鸣潮：#1139 "the Woola character" 指代不明（聊配音角色，非 WuWa 本体），留观
    # --- 2026-09-08 NO ONE CAN CONTROL THEMSELVES!（WuWa 3.6 Story Streamers REACTIONS）校准新增 ---
    # 玄方城(Schwanfong Hold) ASR/英文残留变体（3.6 梦州玄方城）
    "Shranong": "玄方城", "Swanfong": "玄方城", "Fong Hold": "玄方城",
    "Swanfang": "玄方城", "Swan Fang": "玄方城",
    # 吟霖(Yinlin，今州共鸣者，本片以“精灵女王”登场) ASR 变体残留
    "Yin Lingling": "吟霖", "Yin Llin": "吟霖", "Yian Llin": "吟霖",
    # 清宵(Ching Sha/Ching Xiao) ASR 变体残留
    "Chincha": "清宵", "Chimcha": "清宵",
    # 残象(Tacet) ASR 变体
    "Tuset": "残象",
    # --- 2026-09-09 I_Was_Wrong_Completely_About_Wuthering_Waves（鸣潮 椿伴星任务 Reaction 片）校准新增 ---
    # 椿（Camellya，黑海岸执花）ASR/机翻变体 -> 官方中文名 椿（查米莉亚 已有）
    "Chamellia": "椿", "Chameleia": "椿", "Chamelia": "椿", "Camila": "椿", "卡米拉": "椿",
    "茶花属": "椿", "茶花": "椿",
    # 漂泊者（Rover）ASR 误听变体（Ruva/Ruver/鲁瓦/鲁弗）
    "Ruva": "漂泊者", "Ruver": "漂泊者", "鲁瓦": "漂泊者", "鲁弗": "漂泊者",
    # 守岸人（Shorekeeper）ASR/机翻变体
    "Shawkeeper": "守岸人", "肖战守护者": "守岸人", "岸边管理员": "守岸人",
    "海岸警卫队": "守岸人", "海岸守护者": "守岸人", "做空者": "守岸人", "岸守": "守岸人",
    # 残象（Tacet Discord）变体
    # 2026-10-28：裸键「塔塞特」会把 tacet mark 咬成「残象标记」，删除并补长键
    # 「塔塞特标记」→声痕（《INSANE LORE DROPS》737 cue #73 实证）。
    "塔塞特人": "残象", "塔塞特标记": "声痕", "Tacet 不和": "残象",
    # 泰缇斯（Tethys 系统，守岸人辅助的运算核心）
    "Tethus": "泰缇斯", "teth系统": "泰缇斯系统",
    # 执花（Bloombearer，黑海岸成员称号）
    "布隆伯": "执花", "布卢姆伯": "执花", "绽放者": "执花",
    # 恒星矩阵（Stellar Matrix）
    "斯特拉矩阵": "恒星矩阵",
    # 黑海岸（Black Shores）机翻变体
    "布莱克酒店": "黑海岸", "黑色海岸": "黑海岸", "黑岸": "黑海岸",
    # 鸣潮（Wuthering Waves）ASR 误听
    "Wolvering Waves": "鸣潮", "翼波": "鸣潮",
    # --- 2026-10-27 ABRAXAS 世界观 PV 反应片（Rubee，173 cue）二校沉淀 ---
    # 官方中文 PV「超验TRANSCENDO」；谷翻把 lore trailer 误作传说/领主预告片、
    # The Land Before Time 误作「土地时间之前的东西」。
    "传说预告片": "世界观预告片",
    "领主预告片": "世界观预告片",
    "较低的拖车": "世界观预告片",
    "土地时间之前的东西": "《小脚板走天涯》",
    "时间之前的东西": "《小脚板走天涯》",
    # --- 2026-09-15 二次校准（检索官方中文后新增，鸣潮 TCG 开包片沉淀）---
    # 燎照之骑（Inferno Rider，归墟港市怒涛级残象；官方中文依萌娘百科+官网《威胁集录》）
    "Inferno Rider": "燎照之骑", "地狱骑士": "燎照之骑", "炼狱骑士": "燎照之骑",
    # 辉萤军势（Lampylumen Myriad，虎口山脉怒涛级残象；官方中文依鸣潮WIKI声骸页）
    "Lampylumen Myriad": "辉萤军势", "Lampylumen": "辉萤军势", "Lampy Lumen": "辉萤军势",
    "Lampulum": "辉萤军势", "兰皮流明": "辉萤军势", "灯管腔": "辉萤军势", "兰普拉姆": "辉萤军势",
    # 桃祈（Taoqi，天工边防事务负责人）ASR 变体
    "Taoi": "桃祈", "陶伊": "桃祈",
    # --- 2026-09-09 同片二次校准（检索官方中文后新增）---
    # 安可（Encore，黑海岸客卿）ASR 误听（Enrew）
    "Enrew": "安可", "恩鲁": "安可",
    # 落香村（Pedalfall Village，椿被救的村庄；官方中文依鸣潮助手图鉴/剧情）
    "踏板落村": "落香村", "Pedalfall Village": "落香村", "Pedalfall": "落香村",
    "Pedaphor村": "落香村", "Petal Fall": "落香村",
    # 噬亡星（Necrostar，黑海岸黑洞；官方中文依库街区 wiki）
    "死灵星": "噬亡星", "Necrostar": "噬亡星",
    # 调律大厅（Modulation Hall，黑海岸设施；官方中文依库街区 wiki）
    "调制大厅": "调律大厅", "modulation hall": "调律大厅",
    # --- 2026-09-10 ARC WuWa Ep.7（she just want to live）二次校准新增：星炬学院角色官方中文 ---
    # 西格莉卡（Sigrika，星炬学院新生/返归者；官方中文依库街区，英文 Sigrika/西格莉卡已有名词表）
    # ⚠ 2026-11-24 角色名共存对（构建闸门 warning）：Sigi/西吉 与同表辛吉勒姆长键
    #   （Sigilum/Sigillum/西吉鲁姆）及隧铠机甲长键（Sigila mech/西吉兰机甲）共用
    #   前缀/后缀；长键降序替换保证输出等价，**禁单边删除、禁拆表**，改动前跑
    #   build_calib_monolith.py --check 看闸门。
    "Sigi": "西格莉卡", "Sigy": "西格莉卡", "Siga": "西格莉卡", "Sigria": "西格莉卡",
    "西吉": "西格莉卡", "锡格利亚": "西格莉卡", "西格利亚": "西格莉卡", "西格琳卡": "西格莉卡",
    "西格莉亚": "西格莉卡",                                      # 2026-11-19 3.8 完整片实测错形
    # 洛瑟菈（Lucilla，星炬学院校长；官方中文依库街区 wiki/3DM/sina 确认）
    # ⚠ 2026-11-24 角色名共存对：露西拉/卢西拉（洛瑟菈）与同表「露西拉总统→洛瑟菈校长」
    #   共用前缀，Luciel 与 Lucielle/Luciella（露希尔）共用前缀；长键降序替换保证
    #   输出等价，禁单边删除/拆表。
    "Lucilla": "洛瑟菈", "露西拉": "洛瑟菈", "卢西拉": "洛瑟菈",
    # --- 2026-10-30 鸣潮 3.5 主线 reaction（8126 cue，英语原声+谷翻）校准沉淀 ---
    # 华胥院(Huashu Academy，3.5 玄方地界官方区域名)：裸键「学院→星炬学院」会把
    #   「胡阿什学院」咬成「胡阿什星炬学院」，长键先行（5 字 > 2 字）即可拦住。
    "胡阿什学院": "华胥院", "胡阿克斯学院": "华胥院", "胡灰乌学院": "华胥院",
    "玄方之地": "玄方地界", "洛西拉": "洛瑟菈",
    # 绯雪（Hiuki/Hyuki，星炬学院巫女，官方 ja 名=ひゆき；英文形残留入表）+ 中文机翻"希希"
    "Hiuki": "绯雪", "Hyuki": "绯雪", "希希": "绯雪",
    # 千咲（Chisa，星炬学院/解弦之眼；已有英文键，补中文机翻形态）
    "奇莎": "千咲", "奇萨": "千咲",
    # 达妮娅（Denia/Dana，星炬学院学生；"达纳"为 Dana 中文机翻）
    "达纳": "达妮娅", "达娜": "达妮娅",
    # 鸣式(Threnodian) 更多 ASR 变体（Turnodian/Therodian，本片英文原形出现）
    "图尔诺迪安": "鸣式", "图尔诺迪亚": "鸣式", "塞罗德": "鸣式",
    # --- 2026-09-10 How is this POSSIBLE - WuWa 3.3 Story Quest Highlight 校准新增 ---
    # 官方中文依库洛官网 3.3 版本公告《自星海尽处回响》(Reverbs From the End of Galaxies) 核实：
    # 第三章·第五幕《昨夜群星》Starlights from Yesterdays / 幕间《愿系铃中》Wishes in the Bell
    # 深空联合 Spacetrek Collective / 星炬学院 Startorch Academy / 地下黯原 Dimmr Plains
    # 绯雪 Hiyuki / 爱弥斯 Aemeath / 达妮娅 Denia / 洛瑟菈 Lucilla / 隧者 Exostrider
    # 绯雪(Hiyuki) ASR/机翻变体（"桧雪""日纪""日树""胡姬""胡基"）
    "桧雪": "绯雪", "日纪": "绯雪", "日树": "绯雪", "胡姬": "绯雪", "胡基": "绯雪",
    "Huki": "绯雪", "kiuki": "绯雪",                                 # 英文/ASR 残留（kiuki=dark Hiuki）
    # 爱弥斯(Aemeath) ASR 变体（Imus/Imameth/Himoth 为本片新见）
    "伊玛美斯": "爱弥斯", "伊美斯": "爱弥斯", "希莫斯": "爱弥斯",
    "Imus": "爱弥斯", "Imameth": "爱弥斯", "Himoth": "爱弥斯",
    # 鸣式(Threnodian) 本片新变体（英文原形 + 中文机翻）
    "Therodian": "鸣式", "Trinodian": "鸣式", "Frenodian": "鸣式", "Folodian": "鸣式",
    "索罗尼亚": "鸣式", "索罗诺迪安": "鸣式", "弗雷诺迪安": "鸣式", "弗洛迪安": "鸣式",
    # 隧者(Exostrider) 小写/连写变体（exus/Exos/exo strider/Exost/Exoswarm）
    "exus": "隧者", "Exos": "隧者", "exos": "隧者", "Exost": "隧者", "Exoswarm": "隧者",
    # 2026-11-24 前缀冲突闸门：Exos/Exost 会切碎官方键 Exostrider（隧者rider），补长键收口
    "Exostrider": "隧者",
    "exo strider": "隧者", "Exos 骑手": "隧者", "exos 骑手": "隧者",
    "exor": "隧者", "exo 跨步者": "隧者", "Therenodian": "鸣式", "Hyroy": "拉海洛",
    "Imth": "爱弥斯", "Christophoro": "克里斯托弗",
    # 鸣潮(Wuthering Waves) ASR 变体 Bua
    "Bua": "鸣潮",
    # 深空联合(Spacetrek Collective) 机翻变体（"太空集体/空间集体/太空迷航集体/太空轨迹"）
    "太空集体": "深空联合", "空间集体": "深空联合", "太空迷航集体": "深空联合",
    "太空轨迹": "深空联合", "Spacetrek": "深空联合", "space track": "深空联合",
    # 幕间(Segue)：3.x 主线章节类型；机翻误作"赛格威"(Segway 平衡车)
    "赛格威": "幕间", "Segue": "幕间", "Segway": "幕间",
    # 原神(Genshin) ASR 误听 Genchin
    "Genchin Impact": "原神", "Genchin": "原神",
    # 黯原(Dimmr Plains，3.3 新增区域；官方地区名=黯原，含落日堤屿/封存地/寂静断崖/恒黯之原)
    "德梅尔平原": "黯原", "demer plains": "黯原", "Dimmr": "黯原",
    # 残星会(Fractsidus) 变体
    "弗莱杜斯": "残星会",
    # 恩沃拉(N'avorora) ASR 变体（Nivora/Nvora/尼奥拉/尼沃拉）
    "尼沃拉": "恩沃拉", "尼奥拉": "恩沃拉", "Nivora": "恩沃拉", "Nvora": "恩沃拉",
    # 拉海洛(Lahai-Roi) 本片新变体（Hyroid/Royer/High Roy/莱艾罗伊）
    "莱艾罗伊": "拉海洛", "Hyroid": "拉海洛", "Royer": "拉海洛",
    "High Roy": "拉海洛", "high roy": "拉海洛", "高罗": "拉海洛",
    # 罗伊(Roya/Royan，拉海洛古文明；官方中文"罗伊神话") —— 长键先于"鲁瓦->漂泊者"防误伤
    "鲁瓦扬": "罗伊", "鲁瓦安": "罗伊", "鲁扬": "罗伊", "罗亚内斯": "罗伊", "罗耶": "罗伊", "Royanes": "罗伊",
    # 弗洛洛(Phrolova) 机翻变体
    "Froolova": "弗洛洛", "Froloova": "弗洛洛", "芙罗洛娃": "弗洛洛",
    # 残星会会长(Grand Architect)：修"伟大建筑师"被"大建筑师"键咬出"伟残星会会长"的半截残形
    # 注意：必须同时收 "伟大建筑师"（5 字），否则会被既有 "大建筑师"(4 字) 键咬成 "伟残星会会长"
    "伟大的建筑师": "残星会会长", "伟大建筑师": "残星会会长", "盛大建筑师": "残星会会长",
    "Grand Architect": "残星会会长", "grand architect": "残星会会长",
    # 漂泊者(Rover) ASR 变体 Wover
    "Wover": "漂泊者", "沃弗": "漂泊者",
    # 库洛(Kuro Games) 英文残留
    "Kuro games": "库洛游戏", "Curo Games": "库洛游戏", "Kuro Games": "库洛游戏",   # 公司全名（2026-10-24 补"游戏"；旧目标"库洛"会留下简称）
    "Kuro系列": "库洛系列",                                              # 同上（cue1340）
    # 艾尔登法环(Elden Ring) ASR 误听"长老戒指/elder ring"
    "长老戒指": "艾尔登法环", "elder ring": "艾尔登法环",
    # --- 2026-09-10 同片二次校准（检索官方中文后修正/新增）---
    # 苇原(Ashinohara)：绯雪故乡，官方中文=苇原（库洛 3.3 公告/库街区 wiki）。
    # 注意：首轮据 ASR 片段"Ashino"推断为"芦野原"有误，官方为"苇原"。
    "Ashinohara": "苇原", "Ashohara": "苇原", "Shinahara": "苇原", "Ashara": "苇原",
    "Ashino": "苇原", "亚夏拉": "苇原", "阿夏拉": "苇原", "阿育王": "苇原",
    "品原": "苇原", "芦野": "苇原", "苇原原": "苇原",
    # 灼樱(Flaming Sakura)：绯雪称号官方=「灼樱巫女/永世灼樱巫女」，非"火樱"
    "火焰樱花": "灼樱", "火樱花": "灼樱", "火樱": "灼樱",
    "Flaming Sakura": "灼樱", "flaming Sakura": "灼樱",
    # 陆·赫斯(Luuk Herssen，星炬学院共鸣医疗科主执校医)：英文 ASR 常作 Luke/Luuk
    "Luke": "陆·赫斯", "Luuk": "陆·赫斯", "卢克": "陆·赫斯",
    # 2026-10-22 Tenha 鸣潮全 EP reaction 片（2015 cue）补录：ASR 整名 Luke Carson / Luke Hson。
    #   必须长键先行，否则短键 "卢克"/"Luke" 命中后留下「陆·赫斯·卡森 / 陆·赫斯·赫森」残尾
    #   （本片 #1343/#1394 基线实测）。“陆·赫斯·卡森”键同时保证二次运行幂等。
    "Luke Carson": "陆·赫斯", "Luke Hson": "陆·赫斯",
    "Luuk Herssen": "陆·赫斯", "Luuk Herrsen": "陆·赫斯",
    "卢克·卡森": "陆·赫斯", "卢克·赫森": "陆·赫斯",
    "陆·赫斯·卡森": "陆·赫斯", "陆·赫斯·赫森": "陆·赫斯",
    # 琳奈(Linny/Lenna，星炬学院预科班学生)：ASR 变体 Lenny/Linny/Lenise；中文机翻"莱妮丝/林尼/莱尼"
    "Linny": "琳奈", "Lenny": "琳奈", "Lenise": "琳奈", "林尼": "琳奈", "莱尼": "琳奈", "莱妮丝": "琳奈",
    # 莫宁(Mornye，深空联合研究院学者/星炬学院教授)：ASR 变体 Mouier/Mor
    "Mouier": "莫宁", "Mornye": "莫宁", "莫尔教授": "莫宁教授", "穆耶教授": "莫宁教授",
    # --- 2026-10-22 Tenha 鸣潮全 EP reaction 片补录（均为非词专名/ASR 整名，裸键安全）---
    #   Suisui=穗穗、Canellilla=坎特蕾拉、Carthais=卡提希娅、Loopa=露帕、Pearlova=弗洛洛；
    #   “卡内利亚”为谷翻对 Cantarella 的音译错形（本片 #350）。
    #   Galena(方铅矿)/Galina(加琳娜)/Bourne(伯恩)/Brand(品牌)/Gian(吉安) 是常用词，
    #   一律走下方 CONTEXT_MAP 参考行锚定，绝不裸键。
    "Suisui": "穗穗", "Canellilla": "坎特蕾拉", "Canelilla": "坎特蕾拉",
    "Carthais": "卡提希娅", "Loopa": "露帕", "Pearlova": "弗洛洛",
    "卡内利亚": "坎特蕾拉",
    # 西格莉卡(Sigrika，星炬学院学生/罗伊符文共鸣者)：ASR 变体 Skiprika/Skip Raa
    "Skiprika": "西格莉卡", "Skip Raa": "西格莉卡", "斯基普里卡": "西格莉卡",
    # 铃(Suzu)：绯雪共鸣能力「预求身」的引子，官方中文=铃；ASR 作 sudsu
    "sudsu": "铃", "Suzu": "铃",
    # --- 2026-09-11 FINALLY MEETING SIGRIKA（鸣潮 3.2 Part 1 反应片）新增 ---
    # 秘日六席（Heliodic Six，罗伊族长老团/六席：视界·灵悉·织星·镌律·拨缕·归律）
    #   官方中文=秘日六席（breeze wiki 多语对照 Chinese(S) 秘日六席；灰机 wiki 罗伊冰原条目同）
    #   英文 ASR 变体 Heliotic/Helionic/Heliodic；中文机翻"赫利奥提/赫利奥六号/太阳六号"
    #   注意："赫利奥六号/赫利奥提人"必须长键先行，否则被"赫利奥"咬成"秘日六席六号"
    "赫利奥六号": "秘日六席", "赫利奥提人": "秘日六席", "赫利奥提病": "秘日六席", "赫利奥提": "秘日六席",
    "赫利奥": "秘日六席", "太阳六号": "秘日六席",
    "Heliotic 6": "秘日六席", "Heliotic Six": "秘日六席", "Helionic 6": "秘日六席", "Helionic Six": "秘日六席", "Heliotic": "秘日六席", "Helionic": "秘日六席", "Heliodic": "秘日六席",
    # 学院暗面（Startorch Academy's Dark Side，学院情绪映照出的空间）
    #   官方中文=暗面/学院暗面（3.2 成就"于学院暗面中见到西格莉卡"）
    #   机翻混用"阴暗面/黑暗面/黑暗的一面"，统一为"暗面"；长键"黑暗的一面"先行
    "黑暗的一面": "暗面", "黑暗面": "暗面", "阴暗面": "暗面",
    # 西格莉卡(Sigrika) 本片新见形态：简称 Sria 及其音译"斯里亚/西格里亚"
    "Sria": "西格莉卡", "斯里亚": "西格莉卡", "西格里亚": "西格莉卡",
    # 恩沃拉(N'avorora) 变体 Navora/纳沃拉
    "纳沃拉": "恩沃拉", "Navora": "恩沃拉",
    # 达妮娅(Denia) 昵称 Denny/Dennia 机翻作"丹尼/丹尼娅"（注意：Daniela=丹妮拉，非同一人，勿收）
    "丹尼娅": "达妮娅", "丹尼": "达妮娅",
    # 星炬学院(Startorch Academy) ASR 误听 Star Tour → 机翻"星游学院"
    "星游学院": "星炬学院", "罗伊斯塔尔学院": "星炬学院",
    # 洛瑟菈(Lucilla) 身份：学院 President=校长，机翻误作"总统"
    #   注意："卢西拉总统/露西拉总统"必须直接映射，否则先被"卢西拉→洛瑟菈"级联成"洛瑟菈总统"后单遍不再回改
    "洛瑟菈总统": "洛瑟菈校长", "露西拉总统": "洛瑟菈校长", "卢西拉总统": "洛瑟菈校长",
    # --- 2026-09-11 同片二次校准新增变体（ERROR行回填时发现）---
    "Hiyuki": "绯雪", "N'vora": "恩沃拉",
    "Sig Gria": "西格莉卡", "Ziggria": "西格莉卡", "saggria": "西格莉卡",
    "Dennia": "达妮娅", "Shortkeeper": "守岸人", "fraodus": "残星会",
    # --- 2026-10-27 3.X 巡演/EP 二次校准补漏 ---
    "哀声鸷沼泽": "怨鸟泽", "whining Ajax's meer": "怨鸟泽",
    "巴耶特林地": "浮光林", "残象领域": "无音区",
    "新世界上海场": "「致予新世界」上海场",
    "Heart of Laoy": "「拉海洛」之心",
    # --- 2026-10-20 Kiri Ahri 洛杉矶演唱会周边开箱片（3531 cue）沉淀 ---
    # 仅收本片实测、且非普通英文词的 ASR 连读形；普通词（cheese=千咲、ameth=a mess、
    #   cardi=card/Cartethyia 两义）一律不裸进表，走逐 cue 侧车。
    "Shorkeeper": "守岸人", "shorkeeper": "守岸人",
    # Camalias 复数须先于 Camalia 命中，否则残留"椿s"；Camelia 为同片异形；
    # 同句连写的 "Camelia Camalia" 用长键折叠，避免产出"椿 椿"
    "Camelia Camalia": "椿", "Camelia camalia": "椿",
    "Camalias": "椿", "camalias": "椿", "Camelia": "椿", "camelia": "椿",
    "Camalia": "椿", "camalia": "椿",
    "Sigiball": "西格莉卡", "sigiball": "西格莉卡",
    "Gingshi": "今汐", "gingshi": "今汐",
    # 2026-10-20 第三轮（官方名核查）补充：非鸣潮 IP 与 WuWa EP 名。
    #   Nikke=《胜利女神：妮姬》/妮姬；RED ASH 官方活动名「RED ASH 不熄之红」；
    #   Elegg/Eluge=伊莱格；Grave=格拉维；Uma Musume=赛马娘；NieR=《尼尔》；
    #   LIFA=西格莉卡 EP《L!!!!ght》；Segreae=西格莉卡。
    #   未入表（普通词/歧义，全部走逐 cue 侧车）：红帽→小红帽（裸键会误伤普通"红帽"）、
    #   Bon Voyage→《远航星的告别》（法语常用语）、Peacock→孔雀剧院（流媒体同名）、
    #   Coron→库洛（人名歧义）、Jen→今汐（常见英文名）、Libby→莉莉（常见英文名）。
    "Nikke": "妮姬", "Nikk": "妮姬", "nikk": "妮姬",
    "Red Ash": "RED ASH",
    "Elegg": "伊莱格", "Eluge": "伊莱格", "eluge": "伊莱格",
    # ⚠ 待收窄隐患（2026-11-02 记录，本轮不动）：裸键 "Grave"→"格拉维"（鸣潮块）会咬任何含
    #   Graveyard/grave 的正当拉丁串——实测《大师决斗》外观名 Graveyard of the Myriad Souls 被咬成
    #   「格拉维yard of…」。正解是挪进 CONTEXT_MAP 加词边界与负向前瞻；因该外观官方简中名不可考，
    #   本片改用语义等价的中文描述形规避，勿据此判定字幕有误。
    # 2026-12-20 前缀冲突闸门：Grave 切碎官方键 Gravel（砾），补长键收口
    "Grave": "格拉维", "Gravel": "砾",
    "Uma Musume": "赛马娘",
    "NieR": "《尼尔》", "Nier": "《尼尔》",
    "LIFA": "《L!!!!ght》",
    "Segreae": "西格莉卡", "segreeae": "西格莉卡", "《Segreae》": "西格莉卡",
    "Crypto.com 体育馆": "Crypto.com 球馆",
    "tab 出去": "切出去",
    # --- 2026-09-15 Opera Singer Reacts 鸣潮清宵/景燃 EP（二次校准沉淀）---
    # 古琴：清宵 EP《尘外客》官方 credit「古琴：翟忻来」（Guqin: Xinlai Di），**不是古筝**；
    #   博主口中的 guqin 被 ASR 听成 Cuchen / cooeng / coogen，谷翻作"库根/库恩/气"。
    #   ⚠ 早期误译为"古筝"，2026-09-15 二次校准依官方 credit 更正为"古琴"。
    "库根": "古琴", "库恩": "古琴", "Cuchen": "古琴", "cooeng": "古琴", "coogen": "古琴",
    "喉咙歌唱": "呼麦",                                             # throat singing（本片两处）
    "铁匠悟空": "黑神话：悟空",                                      # Blackmith Wukong = Black Myth: Wukong
    "凋零波浪": "鸣潮", "风化波浪": "鸣潮", "枯萎波涛": "鸣潮",        # Withering/Weathering Waves 机翻残留
    # --- 2026-09-20 ECHO OPTIMIZATIONS!! Wuthering Waves 3.7 Livestream Reaction（微软翻译前瞻反应片）二次校准沉淀 ---
    # 微软翻译官方前瞻字幕片特性：口播段本身就是中文，痛点是 ASR 同音错形，且"深海/换取/明朝/今夕/
    # 供应者/漂浮者/微型任务/恶障/天宫/灵智异常/林奈/弹切/决心破/玄琴(韩国乐器 가야금)"等误形源自
    # **通用中文词**，按硬契约第 4 条不得入裸键表，只能逐 cue 整行覆盖（见 _calib_tmp_37live/rebuild.py）。
    # 以下仅收专名级安全错形（均为 3.7「镜锁妄世，心照红尘」官方名词的错形，检索依据：官网前瞻通讯+库街区）：
    "索明": "锁暝", "水明": "锁暝",                                  # Suoming 锁暝 微软翻译同音错形
    "星月湖": "心月狐",                                              # 心月狐 Hsin 错形
    "昭昭和年月": "朝朝何年月",                                      # 危行任务官方名
    "梦书天罗": "梦枢天罗", "梦书天炉": "梦枢天罗",                  # 3.7 新区域官方名
    "西米拉克林": "梦枢天罗", "Simiracrim": "梦枢天罗",              # similacrim ASR/机翻残留（同 梦书天罗 家族）
    "天罗湖影": "天罗狐影",                                          # 梦枢天罗巨大狐影
    "信誉稳定值": "心域稳定值",                                      # 心钥井玩法数值
    "全方城": "玄方城",                                              # 玄方城错形
    "图音消除": "无音消除",                                          # 休闲活动官方名
    "洛塞拉": "洛瑟菈", "洛瑟拉": "洛瑟菈",                          # Lucilla 官方名 洛瑟菈
    "潜影于明日": "显影于明日",                                      # 洛瑟菈唤取池官方名
    "玉雀玄华": "玉阙玄华",                                          # 心专武官方名
    "应感仪": "音感仪", "灵感仪": "音感仪",                          # 武器类型官方名
    "星湖年糕": "心狐粘糕",                                          # 心最爱食物官方名
    "千笑": "千咲",                                                  # Qiuxiao? Chisa 千咲 错形
    "成春": "承春", "陈琉璃": "沉琉璃",                              # 心/锁暝饰品官方名
    "巡骁枪卫": "巡霄枪卫",                                          # 新声骸官方名
    "于心所向": "余心所向",                                          # 锁暝唤取池「余心所向九死未悔」
    "慢于银缺石轴": "漫于盈缺时轴", "宠物银线之间": "曙暮一线之间",  # 尤诺/千咲 复刻池官方名
    "雾梦寻迹": "故梦寻契",                                          # 留影收集活动官方名
    "烧烤摩托": "科考摩托",                                          # 奖励载具官方名
    "净世之器": "禁锁十契", "净所时期": "禁锁十契", "禁所实际": "禁锁十契",  # 锁暝组织官方名错形
    "既成琴": "璇情",                                                # 奇谭任务『璇心如月寄尘情』少女名
    "天宫寻物": "天工寻物",                                          # 四字活动名整体专名（"天宫"裸词危险，不加）
    "深海背包": "声骸背包", "深海体系": "声骸体系", "深海装配": "声骸装配",  # 声骸组合词（"深海"裸键危险，只收三字以上组合）
    "深海编队": "声骸编队", "深海推荐": "声骸推荐", "深海种类": "声骸种类",
    "深海们": "声骸们",
    "星月琳琅集": "心月琳琅集",                                      # 飞讯礼包官方名
    # "达尼亚->达妮娅" 不入表：terms-check 报与既有键 "Dasidia->达斯维达尼亚" 级联
    #   （长键先替换后，短键会咬掉"达斯维达尼亚"里的"达尼亚"）；本片该错形走逐 cue 覆盖。
    # --- 2026-10-05 ABSOLUTE HSINEMA｜Wuthering Waves 3.7 主线 reaction（en-谷翻，5423 cue）二次校准沉淀 ---
    # 官方中文依据（本轮检索确认）：瑝珑=Huanglong（百度百科/萌娘百科/鸣潮 huijiwiki；别称皇龙，
    #   所辖今州·梦州·诏州·越州·重州·戎州）；玄方城=瑝珑机关都市（科技源自岁主心月狐，3.5 梦州·玄方地界）；
    #   稷廷=Court of Savantae（官中即"稷廷"，非"稷庭"）；鸣式=Threnodian；残星会=Fractsidus；
    #   玄翎雀=岁主信使；木禺之乱；文明之匣；岁主「心」（梦州）；追月节（典故「心狐追月」）。
    # ⚠ 「黄龙」非官方名（官中=瑝珑）且属同音误写词 → 走 CONTEXT_MAP 英文锚定，不进本裸键表。
    # ⚠ 「苏姐/起诉」同属误译，也用 CONTEXT_MAP 由 \bSuing\b 锚定，不进裸键表。
    # 残象(Tacet Discord) 机翻残留
    "言语不和谐": "残象",                                            # tacet discords（#53）
    # 机傀(auto puppet) 机翻残留
    "汽车傀儡": "机傀",                                              # auto puppets（#419）
    # 稷廷(Court of Savantae) 英文/机翻残留
    "Zeante": "稷廷",                                                # Court of Savantae（#2143）
    "Gju Natalier": "乔贾·纳塔利娅",                                 # 同 #2368「乔贾·纳塔利娅 Joja Natalia」
    "圣工匠": "稷廷工匠",                                            # court of sante artisan（#905）
    # 玄翎雀(Shenling/Shrenling bird，岁主信使) 机翻残留
    "雪万灵鸟": "玄翎雀", "栓灵鸟": "玄翎雀",                         # #2988/#3520
    # 万相神宫(manifold sanctum) 机翻残留
    "密室深处": "万相神宫深处",                                      # deep in the sanctum（#1322）
    # 漂泊者(Rover) 机翻残留
    "轨道飞行器": "漂泊者",                                          # orbiter（#622/#2639）
    # 谛天鉴(Ministry of Sentinel Affairs) 头衔机翻残留
    "岁主事务总管": "谛天鉴州监",                                    # intendant of Sentinel Affairs（#2937）
    # 鸣式(Threnodian) 本片新见 ASR/机翻形态（长键先行，避免残留「鸣式人」）
    "特罗迪亚人": "鸣式", "特罗迪亚": "鸣式", "鸣式人": "鸣式",       # Trodian/Thrronian（#3470/#3545）
    # 溯心(Susheen) / 锁暝(Swarming) 英文残留（出现在中文行 = 未译专名）
    "Sushi": "溯心", "Sushin": "溯心", "Susheen": "溯心",             # #4171/#4172
    "Suing": "锁暝", "Swaming": "锁暝",                               # #4771
    # --- 2026-11-06 《I Played 300 Days of Wuthering Waves》（微软翻译，508 cue）二校沉淀 ---
    #   ⚠ 官方 3.7 公告（mc.kurogames.com/main/news/detail/5569）分档：可玩角色「心」
    #   （Hsin，Shin/Sheena/Shina 皆其 ASR 形）；岁主本体才作 the Moon Fox/Sheen=心月狐。
    #   旧 ctx Shin->心月狐 为剧情片沉淀，评论/抽卡片系统性偏到心月狐（判例见
    #   Entity('心') note）；Sheena/Shina 仅reaction 片指角色「心」，剧情片慎用。
    #   锁暝拉丁音译形（Suwamin/Suvamin/Slonmin/Slongming/Somin/So Min/Swimin）与
    #   Sheena/Shina 归 Entity("锁暝")/Entity("心") variants，本表不重复登记。
    #   ⚠ **禁裸键 "Wuwa"**（terms-check 实测 6 处隐患、kb-lint 9→10 级联互含）：本表已有
    #   实体 "Wuwa Tappo"->呜哇塔波（他游戏角色名），裸键 Wuwa 是其子串，替换后二次咬合。
    #   改由 WUWA_MISSING_CHECK 的 \bWuwa\b 锚「只报不改」，命中交人工逐 cue 判。
    "呼啸的波浪": "鸣潮",                                              # Wuthering Waves 直译（与"呼啸波"无子串关系）
    "Forte面板": "共鸣回路面板", "强项链": "共鸣回路",                  # Forte Circuit 官中=共鸣回路（强力面板/强项链为直译）
    "标志性武器": "专属武器",                                           # signature weapon（中置信：官公告只写武器名+唤取）
    "晶体溶剂": "结晶溶剂",                                             # crystal solvent 微软语序颠倒（官中=结晶溶剂）
    "QB Wars": "团团勇者大乱斗", "Cubie Wars": "团团勇者大乱斗",        # 官中逐字（3.7 公告；QB Wars 为 ASR 形）
    # --- 2026-10-22 3.7 Hsin reaction 二次校准沉淀（官方中文依据：ENTITIES + 3.7 剧情）---
    #   解形煞(Form Renders) / 玄翎雀(Xuanling Bird) / 十重契(锁暝异能) 官方中文名；
    #   旧译「形态渲染(器)」「玄方林鸟」「山陵鸟」「十封印」为谷翻/ASR 直译残留。
    "形态渲染器": "解形煞", "形态渲染": "解形煞",
    "玄方林鸟": "玄翎雀", "山陵鸟": "玄翎雀",
    "十封印": "十重契",
    #   务安面纱/玄元境域/稷廷 中文错形（同片英译残留）
    "梦州帷": "务安面纱", "玄方领域": "玄元境域",
    # 务安面纱(Muan Veil，梦枢天罗内静修处) 英文/机翻残留
    "Monguan Veil": "务安面纱", "Monuan Veil": "务安面纱", "莫努安面纱": "务安面纱",
    # 朝月会(Waking Moon Festival) 机翻直译残留；「醒月」非通用中文词，可安全收表
    #   （更长键「醒月盛宴/醒月节」->朝月会 已先行，按键长降序不会被子串误咬）
    "醒着的月亮": "朝月", "醒来的月光": "朝月的月光", "苏醒之月": "朝月",
    "醒着的月灯": "朝月的月灯", "醒月": "朝月",
    "Raiki Moon Festival": "朝月会", "Shran Hall": "玄方城要塞",     # #3384 英文整段未译
    # 玄元境域(Schwanuan/Shreuan domain) 英文/机翻残留
    "Shreuan 域": "玄元境域", "Schwanuan": "玄元境域",                # #4689（同 #863 玄元境域）
    # 瑝珑(Huanglong) 错形
    "鸿隆": "瑝珑",                                                  # #85
    # 本片确认正确的既有专名补入脚本（此前脚本内 0 处，便于复用）
    # 注：Providence lock 官方中文=锦妙锁（见 ENTITIES），2026-10-05 删除早先误沉淀的音译键"普罗维登斯锁"
    "Mind Watcher": "心灵观察者",
    # --- 2026-10-05 同片二次校准：把上一轮「只走逐 cue 覆盖、未入表」的 3.7 玄方专名补全为脚本规则 ---
    # 硬契约第 4 条：以下只收**非通用中文词**的错形；「圣殿/圣地/胶囊/货舱/总督/管家/蜂拥而至/
    #   中秋节/海豹/山房/宋国」等属通用词或历史名词，一律不进裸键表 → 走 CONTEXT_MAP 英文锚定或保留逐 cue。
    # 梦州(Mengjo/Mhjo/Mong Joe) 机翻错形
    "梦祖": "梦州", "孟乔": "梦州", "姆乔": "梦州", "孟乔万": "梦州",
    # 玄方城(Schwangfong Hold) 机翻音译错形（长键先行）
    "玄方芳": "玄方城", "玄方芬": "玄方城", "玄方方": "玄方城",
    "玄方 fang": "玄方城", "玄方fang": "玄方城", "玄方 Fong": "玄方城",
    "山峰控股": "玄方城", "上风控股": "玄方城", "仁丰控股": "玄方城",
    "身芳": "玄方城", "丰丰堡": "玄方城", "山通堡": "玄方城",
    "栓握会": "玄方城", "海绵牙": "玄方城", "宋国芳": "玄方城",
    "玄方要塞": "玄方城要塞", "玄方之地": "玄方地界",
    # 命运棱镜(Prism of Fate) —— ASR 把 prism 听成 prison
    "命运监狱": "命运棱镜", "命运的监狱": "命运棱镜",
    "命运的牢狱": "命运棱镜", "命运的牢笼": "命运棱镜",
    # 朝月会(Waking Moon Festival)：长键必须显式收，否则会先被「醒月->朝月」咬成「朝月盛宴/朝月节」
    "醒月盛宴": "朝月会", "醒月节": "朝月会", "朝月盛宴": "朝月会", "朝月节": "朝月会",
    # --- 2026-10-06 HSIN玄方终章 reaction 二次校准沉淀（修复裸键"醒月"级联叠字）---
    #   根因：Waking Moon 被谷翻成"清醒月/觉醒月"（清醒/觉醒=通用词，不能裸键入表），
    #   但内含子串"醒月"会被长键降序里最后的裸键「醒月->朝月」咬掉前半"清/觉"，
    #   级联产出无意义叠字"清朝月亮/觉朝月会"。补"清醒月/觉醒月"系长键，
    #   按键长降序先于"醒月"命中，从根上消除叠字（对全部 Waking Moon 片源通用）。
    "清醒月亮": "朝月", "觉醒月亮": "朝月", "清醒月光": "朝月光",
    "清醒月节": "朝月会", "觉醒月节": "朝月会", "清醒月会": "朝月会", "觉醒月会": "朝月会",
    "清醒月": "朝月", "觉醒月": "朝月", "清朝月": "朝月",
    # 瑝珑(Huanglong) 错形
    "还龙": "瑝珑",
    # 秧秧(Yangyang) / 同宁(Tonging)
    "林秧秧": "秧秧", "童宁": "同宁", "通宁": "同宁",
    # 稷廷(Court of Savante) 机翻变体
    "桑特宫廷": "稷廷", "萨万特法院": "稷廷", "萨万特宫廷": "稷廷",
    "桑特法院": "稷廷", "萨万特": "稷廷",
    # 玄翎雀(Shenling，岁主信使) / 玄朱锁(Vermillion lock)
    "神铃": "玄翎雀",
    # --- 2026-11-12 鸣潮 3.7 梦州终章 reaction 二校沉淀（官方依据：H 盘 3.7 精校总表 + ENTITIES）---
    #   一校手工覆盖导致官方形回退；均为非通用长键，按键长降序不会误咬。
    "天意锁": "锦妙锁",
    "心月狐年糕": "心狐粘糕",
    "堡垒与峡谷战争": "云渊之役", "要塞与峡谷战争": "云渊之役",
    "芬蒂莉亚": "芙露德莉丝",
    "景商会": "江陵商会",
    "蒙关帷幕": "梦川帷", "蒙古帷幕": "梦川帷",
    "坎特宫廷": "稷廷",
    "第九封印": "第九重契",
    # "朱锁->玄朱锁" 不入表：terms-check 报 7 处二次命中（"朱红锁/Vermillion lock" 已产出"玄朱锁"，
    #   短键会再咬成"玄玄朱锁"）；按既有判例退回逐 cue 覆盖（本片 #2886/#5168/#5346）。
    # "苏铭->锁暝" 亦不入表：Suming 在多片源可能作人名，属高碰撞逐 cue 覆盖。
    # 机傀(auto puppet)
    "自动木偶": "机傀", "自动人偶": "机傀",
    # 残象(Tacet Discord) 机翻错形
    "塔卡不和谐": "残象", "泰塞特不和": "残象", "策略不和谐": "残象",
    "冷漠的不和谐": "残象", "沉默不和谐": "残象",
    "Tesset 不和谐": "残象", "Tesset不和谐": "残象", "Tesset 不和": "残象",   # #1465
    # 锁暝(Swarming)：swarming 被直译成成语"蜂拥而至"；补长键，收掉裸键"蜂拥"留下的"而至"尾巴
    "蜂拥而至": "锁暝",                                              # #549/#789/#2030/#2872/#2885/#2957
    # 溯心(Susheen) 机翻音译变体
    "苏辛": "溯心", "苏珊": "溯心", "苏夏": "溯心", "苏夏": "溯心",
    # --- 2026-10-06 HSIN!!! XUANFANG FINALE 3.7 reaction 二次校准沉淀 ---
    #   依据官方：溯心=Susheen/Sushin、锁暝=Swarming/Swaming/Swinging(EN ASR)、
    #   天罗狐影=Nexus Fox、梦枢天罗=Simulac(r/m/) Nexus、残星会=Fractsidus/Fraidus。
    #   戒律（同 683 行硬契约）：只收"该英文串出现即鸣潮专名、且不会被短键/子串误咬"
    #   的无歧义**长**键。有歧义的一律留逐 cue 覆盖，不入裸键——
    #     · sin=「心」：sin 是英文常用词，且"罪"有本义(blame/treason)语境 → 逐 cue；
    #     · sushi=「溯心」：与 3.5 共鸣者穗穗(Suisui，脚本裸键 Sushi->穗穗)冲突 → 逐 cue；
    #     · Yuki/Tendant/Cien/Suin 等：会咬进 Hiyuki/Intendant/正常词 → 逐 cue。
    "Sister Swarming": "锁暝姐妹", "Sister Swimming": "锁暝姐妹",
    "Sister Swaming": "锁暝姐妹", "Sister Swinging": "锁暝姐妹",
    "Simulator Lake Nexus": "梦枢天罗",
    "Fractsidus": "残星会",
    # 鸣潮(Wuthering Waves) 的 EN ASR 误听（"Wu"→"Water"），出现即游戏名，无歧义
    "Watering Waves": "鸣潮", "Watering Wave": "鸣潮",
    # --- 2026-10-13 WISH GRANTED!! Hsin 3.7 Main Story Quest FULL REACTION（2341 cue）二次校准沉淀 ---
    #   根因诊断：上一轮只收了 "Sister Swarming" 这类**带前缀的长键**，而本片中文行里的
    #   拉丁残留是**裸名**形态（"Sw ami"、"Sw arming"、"SW 武装"、"Arb iter"、"Sim ul ac rum"），
    #   长键匹配不到 ⇒ 术语 pass 几乎全落空（基线仅 166 处）。本块补裸名长键。
    #   官方依据（3.7 版本内容说明 / 百度百科谛天鉴条 / wutheringwaves.fandom）：
    #     锁暝=Suoming（州监，执掌谛天鉴）  岁主=心月狐  谛天鉴=Ministry of Sentinel Affairs
    #     州监=Intendant（**非"智力"**，机翻把 Intendant 听成"智力"的音译陷阱）
    #     玄方城=Xuanfang Hold（ASR 常听成 Shuangfeng/Shuangfang ⇒ 同指玄方城）
    #     残星会=Fractsidus  稷廷=Court of Savantae  天民=Celestials（**非 Sentinels**，
    #     本片大量 "Sentin els" 其实是 celestial 的 ASR 误听，语境为玄方城匠人）
    #     仲裁者=Arbiter  机傀=Autopuppet（**非"反对宠物"**）
    #     共鸣者=Resonator  梦枢天罗=Simulacrum Nexus
    # 戒律：只收"该串出现即该专名、且不会被通用短键/子串误咬"的**长**键；
    #   "智力/智力代言/智力应答者"是通用中文词 → 不入裸键，走 CONTEXT_MAP 英文锚定。
    # --- 锁暝 Suoming：裸名 ASR 变体（"Sw"+"aming" 之间的空格是 ASR 断词痕迹）---
    "Sw aming": "锁暝", "Sw aming ": "锁暝",
    "Sw aming": "锁暝", "Sw amin": "锁暝", "Sw ami": "锁暝",
    "Sw arming": "锁暝", "Sw arming": "锁暝", "Sw arming": "锁暝",
    "Sw AM": "锁暝", "SW AM": "锁暝", "Sw ammings": "锁暝",
    "sw ammings": "锁暝", "Sw imming": "锁暝", "Sw imming": "锁暝",
    "SW武装": "锁暝", "SW 武装": "锁暝", "sw arming": "锁暝",
    # --- 仲裁者 Arbiter：ASR 把 -bi- 听成空格 ---
    "Arb iter": "仲裁者", "Ar b iter": "仲裁者", "Arb iter": "仲裁者",
    # --- 玄方城 Xuanfang：ASR 把 Xuan 听成 Shuang ---
    "Sh uang f eng Hold": "玄方城", "Sh uang f ang": "玄方地界",
    "Sh uang Fang": "玄方地界", "Sh uang f eng hold": "玄方城",
    "Sh uang y uan": "玄元", "Sh uangling": "玄翎",
    "Xuan f eng Hold": "玄方城", "Xuan f eng": "玄方城",
    # --- 梦枢天罗 Simulacrum Nexus：ASR 把 -la- 听成空格 ---
    "Sim ul ac rum": "梦枢天罗", "simul ac rum": "梦枢天罗",
    "Simulacrum Nexus": "梦枢天罗", "Sim ul ac rum Nexus": "梦枢天罗",
    # --- 残星会 Fractsidus：ASR 把 -ct- 听成 x ---
    "Fr ax id us": "残星会", "Fr ax idus": "残星会", "Fr ax inus": "残星会",
    "Fr ax idas": "残星会", "Fr ax id us": "残星会",
    # --- 2026-10-13 WuWa Exploration Quests and Tales（4349 cue）补键 ---
    "重振器": "共鸣者",                                            # 谷翻 resonator 错形（#917，官方=共鸣者）
    "金习": "今汐",                                                # Jin Xi ASR 音译残留（#2759，"作为岁主"语境）
    # --- 稷廷 Court of Savantae / 天民 Celestials / 岁主 Sheen ---
    "Sav ante": "稷廷", "Sav anti": "稷廷", "Sav ante": "稷廷",
    "Sentin els": "天民", "Sentin el": "天民", "Sentinel s": "天民",
    "森廷": "天民", "森廷艾尔": "天民", "森廷·埃尔斯": "岁主",
    "Cele stials": "天民", "Cele stial": "天民", "Cele stil": "天民",
    "cele stials": "天民",
    "Sh ien": "岁主", "She en": "岁主", "she en": "岁主",
    # --- 其余拉丁残留（长键，无通用词歧义）---
    "Tyr Ant": "暴君", "glo om": "阴郁", "REM": "疏忽",
    "M uyu": "牧羽", "Par agon": "帕尔阿贡", "Bal anafor": "巴拉纳福",
    # --- 2026-10-24 鸣潮 3.7 锁暝 PV「契阔」reaction 二校（英文原声 + 谷翻，165 cue）---
    #   官方依据：TapTap《鸣潮》共鸣者「锁暝」PV | 契阔 CV 表（2026-10-20：蛇菰：卢晓彤）、
    #   3.7 剧情（蛇菰=残星会女会监 / 谛天鉴州监，刺杀心月狐本体）、百度百科「锁暝」。
    #   蛇菰=Balanophora；Balanar/Belenor 是 ASR 漏音节形。⚠ 巴拉纳福 是另一形
    #   Balanafor 的旧译（上一条），不可把本片 Balanar/Belenor 映射成它。
    "Balanar": "蛇菰", "Belenor": "蛇菰", "Balanophora": "蛇菰",
    "巴拉纳尔": "蛇菰", "贝勒诺尔": "蛇菰",
    "Bal ana": "巴拉纳福",                       # 旧键保留：Bal anafor/Bal ana 是另一实体
    "Bal an oph ora": "蛇菰",                    # 修正旧键「巴拉诺弗拉」：官方中文=蛇菰
    # --- 2026-10-24 《Jadealy｜Suoming Trailers》（293 cue）二校补录 ---
    #   长键安全：均为音译专名/基线半成品收口，无通用词歧义。
    "弗拉克萨斯": "残星会",                       # Fraxus，本片 #39/#53
    #   ⚠ 必须用源形态「游泳」：BILINGUAL_TERMS 先于 CONTEXT_MAP 执行，
    #   写中间形「登登锁暝/意图锁暝」不会命中（实测 #48/#145 未收口）。
    "在登登游泳方面": "，州监锁暝",                 # #145 Dendon swimming=Intendant Suoming
    "意图游泳": "州监锁暝",                       # #48 Intended swimming 的源形态
    "在登登锁暝方面": "，州监锁暝",                 # 中间形兜底
    "意图锁暝": "州监锁暝",                       # 中间形兜底
    #   ⚠ 「亚斯玛」不入扁平表：裸键会得到「邪恶的恶瘴」，走 CONTEXT_MAP 整段替换。
    #   Intendant Swamy = 州监锁暝（Swamy 是 Suoming 的 ASR 误听；长键先行，
    #   避免既有 ctx Intendant->总监->州监 留下「斯瓦米州监」残形）
    "斯瓦米总监": "州监锁暝", "斯瓦米州监": "州监锁暝",
    "S assy Ab ird": "萨西·艾伯德", "Saf ar": "萨法尔",
    "Tats": "塔茨", "Y asuri ice": "雅苏里", "Fr ax idus": "残星会",
    "Sim ul ac rum": "梦枢天罗", "Arb iter": "仲裁者",
    "Em i M acha": "AnyMatcha", "Em i M acha": "AnyMatcha",
    "Rover,": "漂泊者", "Lex icon Axis": "轴心图标",
    "Allegs": "小巷", "alle ys": "小巷",
    # --- 2026-10-13 WuWa Exploration Quests and Tales（4349 cue）二次校准 round2 沉淀 ---
    #   side_r2.tsv 侧车回填 466 处（verify OK：时间轴/参考行零变更）；cue 级明细见
    #   wuwa_explore_tales_diff.md「二次校准（round2）」章节。以下为重复模式归纳成的
    #   通用键（该串出现即该专名/该错形、无通用词歧义；歧义条目走 CONTEXT_MAP 英文锚定）。
    "王牌空战": "皇牌空战",                                        # Ace Combat 官方名（#46/52/80/133/180/3555/3596/4156/4240）
    "Gens hin": "原神", "Gens": "原神",                            # Genshin 裸/撕裂残留（#107/200）
    "三华": "散华", "San hua": "散华",                             # Sanhua（#345）
    "库查尔罗": "卡卡罗", "K uchar ro": "卡卡罗", "K Uchar Ro": "卡卡罗",  # Calcharo（#323/324）
    "陆佩": "露帕", "Lu pe": "露帕",                               # Lupa（#333/334）
    "香丽乌": "相里要",                                            # Xiangli Yao（#336）
    "岸上守门员": "守岸人", "岸上守卫": "守岸人",                  # Shorekeeper（#287/298）
    "Card itth ia": "卡提希娅",                                    # Cartethyia（#288）
    "Cam ellia": "椿",                                             # Camellia（#2087/2089/2138）
    # 2026-10-21 废除裸键 "金时"->"今汐"：会误伤「黄金时代」（Fobm4ster 片 #184 实测
    # 「黄今汐代」）。今汐统一走 CONTEXT_MAP 英文锚定（\bJinshi\b / \bJinhsi\b），
    # 短中文裸键不得入表（硬契约第 4 条）。
    "景跑": "忌炎", "Jing ran": "忌炎",                            # Jiyan（#3084/3112）
    "清朝×嚷": "清宵",                                             # Qingxiao（#3317）
    "拉海罗": "拉海洛",                                            # Lahai Roi（"拉海罗伊"长键先行）
    "千佐": "千咲",                                                # Chisa（#3066）
    "Fro lo va": "弗洛洛",                                         # Phrolova（#285）
    "汤呆子": "汤包",                                              # soup dumplings（#2373）
    "拿坡里战争": "拿破仑战争", "拿坡路战争": "拿破仑战争",        # Napoleonic Wars（#1016/3830）
    "全息公羊": "全息投影",                                        # hologram（#617/2785）
    "退货奖励": "回归奖励",                                        # returner rewards（#628）
    "格里菲斯塔": "格里菲斯天文台",                                # Griffith Observatory（#630）
    "鳄梨": "牛油果",                                              # avocado（#636）
    "Pier Ogi": "波兰饺子",                                        # pierogi（#653）
    "Like Wars": "华沙", "Var sh ava": "华沙",                     # Warsaw ASR（#668/673）
    "St arry Stage": "星舞台", "圣艾利2阶段": "星舞台2", "圣艾瑞第二阶段": "星舞台2",  # Starry Stage（#678/691/695/696）
    "红色空缺": "救赎",                                            # Redemption（#693）
    "贝利·瓦布尔": "难以置信",                                     # Unbelievable（#880）
    "森特·里克": "为中心",                                         # centric（#889）
    "幽灵奔跑者": "幽灵行者",                                      # Ghostrunner（#1023）
    "女巫ER3": "巫师3", "女巫ER": "巫师",                          # Witcher 3（#1105/1855/4165）
    "Res 识别 Evil": "生化危机",                                   # Resident Evil（#1073）
    "Onim ush a": "鬼武者",                                        # Onimusha（#1077）
    "Crim son Desert": "红色沙漠",                                 # Crimson Desert（#1097）
    "Dawn Walker": "黎明行者",                                     # Dawnwalker（#1100/1101）
    "Dig Imon": "数码宝贝",                                        # Digimon（#1117）
    "S cri b bl en aut s": "涂鸦冒险家",                           # Scribblenauts（#1120）
    "勇敢前人5": "勇气启示录",                                     # Brave Exvius（#1124）
    "王国红心": "王国之心",                                        # Kingdom Hearts（#1139）
    "Nik Ke": "NIKKE", "Nik kei": "NIKKE", "Nik ke i": "NIKKE",    # NIKKE（#1249/1373）
    "LAR Per": "跑团扮演者", "LAR PER": "跑团扮演者",              # LARPer（#1182/1184）
    "地下城大吃怪": "魔物饭大冒险",                                # Dungeon Munchies（#1412）
    "第一阶梯的后奏": "第一后裔",                                  # First Descendant（#1452）
    "SH罩": "遮罩",                                                # shroud（#1520）
    "月亮雷弗伦斯舞蹈团": "崇月舞团",                              # Moon Reverence Dance Fellowship（#1595）
    "黑色神话": "黑神话", "Wuk ong": "悟空",                       # Black Myth Wukong（#1841/1865）
    "Met aph or": "暗喻幻想",                                      # Metaphor ReFantazio（#1843/1847）
    "光辉之路": "苍炎之轨迹",                                      # Path of Radiance（#1803）
    "Heart of Th orns": "荆棘之心",                                # GW2 Heart of Thorns（#1755）
    "卡门光的动机": "卡门主导动机",                                # Carmen leitmotif（#1781）
    "瓦尔伊里亚的阴影": "瓦伦西亚之影",                            # Shadows of Valyria（#1794）
    "新灌溉": "新联邦",                                            # new fed 谷翻（#1964）
    "孟周": "孟舟",                                                # Meng Zhou 统一写法（#1951/3205）
    "天讯": "腾讯",                                                # Tencent 谷翻（#2288）
    "梅兰克奥利": "忧郁",                                          # melancholy（#2627）
    "偏见主义": "部分主义",                                        # particularism（#2576）
    "雷·阿彦·阿米": "绫波丽",                                      # Rei Ayanami（#2567）
    "神父斧": "残星会",                                            # Frax ASR（#2677）
    "乐初叔": "楚叔",                                              # Uncle Chu（#2697）
    "Ab igail": "阿布",                                            # Abby（#846）
    "Steel Ball Run": "飙马野郎",                                  # JoJo SBR 官方名（#867）
    "Sentin els Res on ator": "岁主共鸣者", "Sentin els reson ator": "岁主共鸣者",  # Sentinel's Resonator（长键先行于 "Sentin els"->天民）
    "Valor Mort": "死之勇气",                                      # Valor Mortis 官方中文名（#277/1012/1110/1806；跨行"Val orm ort is"形态不误咬）
    "Wither ing Waves": "鸣潮", "Wuth ering Waves": "鸣潮",        # WuWa ASR 拉丁残留（#3150/3171/3191 等）
    "吴乐队": "鸣潮", "吴巴": "鸣潮", "WU HA": "鸣潮",             # WuWa ASR 变体（#1458/3718/1904）
    "吴演唱会": "鸣潮演唱会",                                      # Wu concert（#618）
    "他的战斗8": "皇牌空战8",                                      # Ace Combat 8 谷翻（#1336）
    "迷你帽": "缩小帽",                                            # Minish Cap 官方名（#4137）
    "Xen obl ade Chronicles": "异度神剑", "Xen obl ade": "异度神剑",  # Xenoblade（#4180/4192）
    "绝地被放逐": "绝地武士：放逐者",                              # Jedi Outcast（#4040）
    "荒野大人": "荒野大镖客", "荒野大杀人": "荒野大镖客",          # Red Dead 2 谷翻（#4218/4221/4261/4271）
    "Arm ored Core": "装甲核心", "Arm Ored Core": "装甲核心",      # Armored Core 6（#4116-4120）
    "Where Wins Me": "战舰世界",                                   # World of Warships ASR（#3883/3885）
    "莫克斯·伊": "莫克茜", "M ox ie": "莫克茜", "Mox ie": "莫克茜",  # Moxie（#3589-3591）
    "共生症": "共生关系",                                          # symbiotic（#3618）
    "Roc吃了": "回报大家",                                         # reciprocate ASR（#3625）
    "被疏离": "被疏远",                                            # alienated（#3667）
    "传送机": "传送点",                                            # teleporter（#3780）
    "Fires IDE聊天": "炉边谈话",                                   # fireside chat（#4299）
    "VT大学": "虚拟主播", "VT的学生": "虚拟主播",                  # VTubers ASR（#4331/4339）
    "不是艾德": "记下了",                                          # Noted ASR（#4341）
    "西南阿曼": "锁暝",                                            # Swoman=Swarming ASR（#3048）
    "分隔方式": "过渡段", "分离方式": "过渡段", "分隔的方式": "过渡段", "seg ways": "过渡段",  # segue（#3055-3064）
    "H arem": "后宫烂活", "后宫慢速": "后宫烂活",                  # harem slop（#860/861/3404）
    "Gl acio": "冷凝",                                             # Glacio 官方属性=冷凝（#751/753）
    "Day of Def eat": "胜利之日",                                  # Day of Defeat（#4034/4039）
    # --- 2026-10-20 3.7 后日谈《璇心如月寄尘情》reaction 二次校准沉淀（官方中文：璇情）---
    #   官方依据：3.7 奇谭任务「璇心如月寄尘情」攻略（9game/233/18183）明确新 NPC=璇情。
    #   ⚠ 修正旧沉淀：2026-10-16 块曾把 Schwanqing 记作「玄方清」；实际官方名为「璇情」。
    #   长键先行：「施万庆/施万清」必须先于裸键「施万」->玄方 命中，否则会产「玄方庆」。
    "施万庆": "璇情", "施万清": "璇情",
    "玄方庆": "璇情", "玄方清": "璇情",
    #   辛月狐 -> 心月狐：整名替换必须先于 ctx 的「辛」「月狐」短键，否则叠成 心月狐心月狐
    "辛月狐": "心月狐",
    "tacet不和谐": "残象", "tacet 不和谐": "残象",
    "tacet不和": "残象", "tacet 不和": "残象",
    "施万姐姐": "璇情姐姐", "玄方姐姐": "璇情姐姐",
    "施万·辛格": "璇情·辛格", "玄方·辛格": "璇情·辛格",
    #   上级替换的常见级联/叠字（本片基线 report 实际出现；均非通用中文词，可安全裸键）
    "云云梭": "云梭",
    "心月狐心月狐": "心月狐",
    "玄方城 Hold": "玄方城", "玄方城Hold": "玄方城",
    "领领域": "领域",
    "时空梦枢天罗": "梦枢天罗",
    "残象不和谐": "残象",   # 兼作旧键「泰莎/塔塞特/Tacet 不和」的收敛兜底
    #   长键先行，防止短键先跑留下「时空/云」前缀：云班车/云航天飞机->云梭
    #   （「时空枢纽」属可独立成词的通用短语，不入裸键，改走 CONTEXT_MAP 的 Nexus 锚定）
    "云班车": "云梭", "云航天飞机": "云梭",
    # --- 2026-10-22 RBGTalk《MUSICIAN DISCOVERS Wuthering Waves' INSANE OST!》二校 ---
    #   官方 credit（B站《鸣潮》先约电台 EP2.4 卡提希娅《Against the Tide（逆潮）》）：
    #   作曲/作词/编曲/吉他=Obadiah Brown-Beach。谷翻「奥巴代亚·布朗」是音译残留；
    #   长键先于短键，防止短键把「-比奇」叠成残尾。
    #   Persona 只收「音乐」组合，避免误伤 Persona 3 Reload 等作品名（AK_TERMS 已有裸键）。
    "奥巴代亚·布朗-比奇": "Obadiah Brown-Beach",
    "奥巴代亚·布朗": "Obadiah Brown-Beach",
    "奥巴代亚布朗": "Obadiah Brown-Beach",
    "Persona音乐": "《女神异闻录》音乐",
    "Persona 音乐": "《女神异闻录》音乐",
    # --- 2026-10-22 Gacha Games Have A Villain Problem 二校沉淀 ---
    #   生僻长键；「枫丹」因与《原神》枫丹同形不入表（#650 幻胧走逐 cue）。
    #   边狱公司：官方名订正（旧 canonical「边狱巴士」见 ENTITIES 同步修正）。
    "边狱巴士": "边狱公司",
    "林布斯公司": "边狱公司", "林布连": "边狱公司",
    "方丹利亚": "幻胧",                       # Phantylia（#950；ASR Fontainlia）
    "公爵的舞会地狱": "冥火大公",              # Duke Inferno（#950）
    "绝对的身体": "借来的身体",                # A borrowed body（#651）
    "掠夺者领主": "绝灭大君",                  # Lord Ravager（#651）
    "阿姆·法瑞厄斯": "翁法罗斯",              # Amphoreus（#954）
    "阿刻隆": "黄泉",                          # Acheron（#668）
    "崩坏星穹铁道": "《崩坏：星穹铁道》",
    "《崩坏星穹铁道》": "《崩坏：星穹铁道》",
    # --- 2026-10-23 Journey Well'ed（Juno 的鸣潮 3.1 拉海洛实况）二校沉淀 ---
    #   鸣式 / 拉海洛 / 爱弥斯 的 ASR 变体，均为唯一串、无级联风险。
    #   ⚠ 阿列夫->阿列夫一 绝不进扁平表（扁平表无哨兵，已存在的「阿列夫一」会被咬成「阿列夫一一」），只走 CONTEXT_MAP。
    "Fernodian": "鸣式", "tenonian": "鸣式", "Thronodium": "鸣式",   # Threnodian 误听（与 Frenodian/Threnodian 可共存）
    "highroys": "拉海洛",                                            # the highroys people（#1001）
    "Amth": "爱弥斯",                                                # Aemeath 截断（#275）
    # --- 2026-10-24 鸣潮新加坡音乐会 vlog（zKodla，578 cue）二校沉淀 ---
    #   官方依据：巡演《致予新世界》、安可 Encore、露帕 Lupa、百胜站 Bras Basah。
    #   英文键均区分大小写（_replace_report 用 str.replace），不会误伤普通 anchor。
    #   裸键「水浪」「锚点」「锚」是普通词，只走下面的 CONTEXT_MAP 参考行锚定。
    "Weathering Waves": "鸣潮", "Weathering Wave": "鸣潮",   # ASR "Wu"->"Weathering"
    "浇水波浪": "鸣潮",                                      # Watering Waves 谷翻直译
    "水浪经历": "鸣潮经历",                                  # watery wave 谷翻（长键，避免裸「水浪」误伤）
    "安科尔": "安可", "Ankor": "安可", "Anoro": "安可",       # Encore 角色（#536/#547/#551）
    "卢帕": "露帕",                                          # Lupa（#544/#572；非 ko 实体可复用）
    "Zikatla": "zKodla",                                     # 主播名 ASR（频道 @Kodla）
    "铜巴萨站": "百胜站",                                    # Bras Basah 地铁站（#55）
    "西班牙戏剧领域": "滨海艺术中心剧院",                     # Esplanade Theatre 误译（#535）

    # --- 2026-10-25 鸣潮 4.0 新联邦 reaction 片（474 cue）二校沉淀 ---
    # 官方中文依据：新联邦/星炬学院/泰缇斯系统/无归的谬误/索诺拉/角/残星会/守岸人/
    # 漂泊者/陆·赫斯/莫宁/洛瑟菈/爱弥斯/阿布拉克萨斯/伊冯。扁平键只收生僻长键；
    # 通用词（学院/联邦/莫尔/穆/杰尔/乔尔）一律走 CONTEXT_MAP 参考行锚定。
    "茶系统": "泰缇斯系统", "茶叶系统": "泰缇斯系统",
    "Tea system": "泰缇斯系统", "Tea System": "泰缇斯系统",
    "Luke Herson": "陆·赫斯", "卢克·赫尔森": "陆·赫斯",
    "Ivonne": "伊冯", "Ivon": "伊冯",
    "Sonaro 球体": "索诺拉", "Sonoro 球体": "索诺拉",
    "弗拉杜斯": "残星会",
    "Fractus": "残星会", "fractus": "残星会",

    # --- 2026-11-18 鸣潮 4.0《Rover Get's Betrayed By Shorekeeper》reaction 片二校沉淀 ---
    # 官方依据：守岸人/漂泊者/泰缇斯系统/无归的谬误/残星会/黎那汐塔/青龙/引路石（同片 -精校v2）。
    # 只收唯一长键；泛词（流浪车/探测车/分流者/雷娜/康乃馨/七个守卫/泰瑟/肖克）走 CONTEXT_MAP 锚定。
    "肖基珀": "守岸人",                       # Shawkeeper 微软翻译音译（本片 47 处）
    "肖克守护者": "守岸人",                   # #379 a powerhouse of a reborn shawkeeper
    "弗拉克图斯": "残星会",                   # Fractsidus 微软翻译音译
    "弗雷迪乌斯": "残星会",                   # Fraidus 微软翻译音译
    "没有回报的谬误": "无归的谬误",           # fallacy of no rewards 直译错形
    "霍克罗克斯": "魂器",                     # hawkerox=Horcrux（哈利·波特）
    "系绳系统": "泰缇斯系统",                 # tether system 机翻
    "Azure Dragon": "青龙", "Azer Dragon": "青龙",   # 瑝珑七位岁主合体
    "Avinoleum": "阿维纽林",                 # 颠倒塔
    "Waystones": "引路石", "Waystone": "引路石",     # 残星会成员曾为漂泊者的引路石
    "Rinascita": "黎那汐塔",
    "Cartera": "卡提希娅",                   # Cartethyia 的 ASR 形

    # --- 2026-11-19 鸣潮 4.0 前瞻 Drip Marketing reaction 片（732 cue）二校回灌 ---
    # 官方依据（2026-11-18 官宣）：年度篇章「永明的烬焰」、舞台新联邦；七位新角色官中名与标语：
    #   安娜「玫瑰与妄欲」/ 爱普利「真实与假象」/ 格尔黛「缄默与锋芒」/ 露希尔「明日与谎言」/
    #   砂「罪血与净雨」/ 艾娅「幽浮与烂漫」/ 塞谬塞「朽骨与旧梦」；卜灵=近期四星。
    # 戒律：Anna/April/Karen/Ia 是常用词，只进 WUWA_MISSING_CHECK 体检，禁止在此设裸键。
    "戈尔迪亚": "格尔黛", "戈尔黛": "格尔黛", "戈迪亚": "格尔黛", "格尔迪亚": "格尔黛",
    "阿普丽尔": "爱普利", "阿普里尔": "爱普利", "艾普丽尔": "爱普利", "阿普瑞尔": "爱普利",
    "露琪尔": "露希尔", "卢西尔": "露希尔", "卢琪尔": "露希尔", "露西埃尔": "露希尔",
    "萨莫西斯": "塞谬塞", "塞摩西斯": "塞谬塞", "萨摩西斯": "塞谬塞", "萨摩塞斯": "塞谬塞",
    "塞谬赛": "塞谬塞", "塞繆塞": "塞谬塞", "塞缪塞": "塞谬塞",   # 异体字 繆/缪 归正
    "无音标记": "声痕", "无音痕迹": "声痕", "声痕标记": "声痕",   # Tacet Mark 机翻/叠加
    "无音领域": "无音区", "残象领域": "无音区", "无音区域": "无音区",  # Tacet Field（场/领域）
    "阿斯特里特": "星声", "阿斯忒里特": "星声", "星石碎片": "星声",  # Astrite 音译残留（勿收裸"星石"）
    "Tacet Field": "无音区", "Tacet Fields": "无音区", "tacet field": "无音区",
    "Tacet Mark": "声痕", "Tacet Marks": "声痕", "tacet mark": "声痕",
    "tacim mark": "声痕", "tacid mark": "声痕", "tacid marks": "声痕",
    "Astrite": "星声", "asterite": "星声", "asteris": "星声", "Asteris": "星声",
    # 七条官方标语错形（唯一长键，安全）
    "玫瑰与欲望": "玫瑰与妄欲", "玫瑰与渴望": "玫瑰与妄欲",
    "真实与幻觉": "真实与假象", "真实与错觉": "真实与假象",
    "沉默与锋芒": "缄默与锋芒", "静默与锋芒": "缄默与锋芒", "沉默和锋芒": "缄默与锋芒",
    "未来与谎言": "明日与谎言", "明天与谎言": "明日与谎言",
    "血债与净雨": "罪血与净雨", "血与净雨": "罪血与净雨", "血债与净化雨": "罪血与净雨",
    "UFO 与闪光": "幽浮与烂漫", "UFO与闪光": "幽浮与烂漫", "幽浮与闪光": "幽浮与烂漫",
    "骸骨与往事": "朽骨与旧梦", "白骨与旧梦": "朽骨与旧梦", "骸骨与旧梦": "朽骨与旧梦",
    # 片中主播在讨论/纠正读音，Luciel·Lucilla·Luciela 一律保留拉丁，不设中文换算键。
    "Shiao": "清宵", "Siao": "清宵",                            # 3.6 清宵 的截断 ASR（本片 #436）
    "Buling": "卜灵", "Bulling": "卜灵",                        # ⚠ 裸键"欺凌"禁用：普通词会被误伤

    # --- 2026-10-25 《How Did You Join Arknights or Endfield?》首轮+二校沉淀 ---
    # 只收长专名/唯一键；「阿拉斯加」「Aen/Aken」「ZZ」走 CONTEXT_MAP，不做裸键。
    "Arthates": "明日方舟", "阿克兰大": "明日方舟",
    "Alter卡纳": "异格卡池",
    "Union Manor": "缘缘庄",
    "Ancient Forge": "《洪炉示岁》",
    "Dragon's Doma": "龙之信条",
    "Sylve": "银灰",
    "Warframe": "《星际战甲》",
    "Sony": "索尼",
    "Halo 战斗": "《光环》战斗",

    # --- 2026-10-25 TRANSCENDO 单文件补丁回灌（源码此前未同步）---
    "X跨步者": "隧者", "额外的跨步者": "隧者",
    "加尔布隆": "嘉贝莉娜",
    "加尔布琳娜": "嘉贝莉娜", "加尔布丽娜": "嘉贝莉娜", "加尔布莉娜": "嘉贝莉娜",  # 2026-11-19 3.8 完整片 ASR 变体
    "Roachcha": "洛可可",
    "Sonoras": "索诺拉", "Sonora": "索诺拉",
    "索诺拉州": "索诺拉",
    "Canorilla": "坎特蕾拉",
    "卡诺里拉": "坎特蕾拉",
    "丹尼斯": "达妮娅",
    "达妮娅斯": "达妮娅",
    "岁主共鸣器": "岁主共鸣者",
    "字符泄漏": "泄露角色",
    "Woo 刚刚丢": "鸣潮刚刚丢",
    "Transcendo": "超验",
    "超致器": "超验",
    "卡拉西亚": "卡提希娅",
    "屋顶海": "黎那汐塔",
    "雷纳·西": "黎那汐塔",
    # 2026-11-04 官中定案为「伊什梅**尔**」（官网 4.9「流光抛诸寰宇」公告：新增涂装「霜尘拥月」
    #   适用角色 伊什梅尔·幻日），旧目标形「伊什麦尔」系错知识；改对后「伊什梅尔→自身」成恒等键，
    #   故删除。⚠ 该裸键仍会吃掉《边狱巴士》主角官中「以实玛利」，两侧英配同为 Ishmael 无从锚定区分。
    "以实玛利": "伊什梅尔",
    # --- 2026-10-27 鸣潮「索诺拉」活动 / Kiri Ahri 演唱会片二次校准沉淀 ---
    # 2026-10-30 修正：官方译名对照「心之集域 = Somnoire」，索诺拉是 Sonoro Sphere；
    #   原映射把梦境领域改成了另一个活动名（Jadealy TRANSCENDO 片 #635 实证）。
    "Somnoire": "心之集域", "Som Noir": "心之集域", "Somnir": "心之集域", "Somnoir": "心之集域",
    "Sonoro Sphere": "索诺拉", "Sonoro Spheres": "索诺拉",
    # 抓包玩家/书呆子是 gacha ASR 误译的限定长键，不影响技术语境「抓包」。
    "抓包玩家": "抽卡玩家", "抓包书呆子": "抽卡书呆子",
    # --- 2026-10-27 《Back from Vacay! Music Listening Stream》二次校准沉淀 ---
    # 片源 2794 cue，英语原声 + 谷翻；官方依据见脚本技能卡与本片 -校准-r2说明.md。
    # 戒律：只收安全长键/专名；通用词（Demo 2 / Morta / Wua / 陶笛 / 恩菲尔德 / 努尼）
    #       一律走 CONTEXT_MAP 参考行锚定，禁止裸键。
    "无限裸体": "无限暖暖",
    "水枪2": "斯普拉遁2", "Suicadin 2": "斯普拉遁2",
    "卡比星球罗博特": "星之卡比：机器人星球", "罗布特星球": "星之卡比：机器人星球",
    "Hungai Impact Third": "崩坏3", "Hankai impact": "崩坏3",
    "Phenom Blade Zero": "影之刃零",
    "Expedition 33": "光与影：33号远征队", "远征33号": "光与影：33号远征队", "远征33": "光与影：33号远征队",
    "Final Fantasy Residence": "最终幻想：共鸣",
    "Beer Leos": "柏辽兹", "symphony fantastic": "《幻想交响曲》",
    "Alzo Sarathustra": "《查拉图斯特拉如是说》", "harps accord": "大键琴",
    "Heart Seal": "HEARTSTEEL",
    "Kayla Mena Kyn": "凯恩",
    "Moonlight Wilderness": "Moonlit Wilderness",
    "Gundam Rogue Orbit": "GUNDAM 异轨征途",
    "Mongol Star Dive": "魔御：STAR DIVE", "Mongil Star Dive": "魔御：STAR DIVE",
    "Silver Palace": "白银之城",
    "Drippy": "拙皮",
    "Wizardry Proving Grounds of the Mad Overlord": "巫术：狂王的试炼场",
    "特瑟斯": "泰缇斯", "特图斯": "泰缇斯",
    # --- 2026-11-13 《I KNEW WUTHERING WAVES WAS COOKING》（MarcoMeatball，324 cue，默认 bi）TRANSCENDO 精校回灌 ---
    # Tethys 官方中文=泰缇斯（BWIKI 守岸人档案正文统一用字，泰+绞丝旁缇）；机翻/ASR/误沉淀错形一并归正：
    "特提斯": "泰缇斯", "Tedha": "泰缇斯", "忒提斯": "泰缇斯", "泰提斯": "泰缇斯",
    "Short Keeper": "守岸人", "短守门": "守岸人",                  # Shorekeeper 机翻/ASR 错形
    "弗里洛娃": "弗洛洛", "Furilova": "弗洛洛",                    # Phrolova 弗洛洛
    "弗拉克西努斯": "残星会", "Fraxinus": "残星会",                # Fractsidus 残星会（Hydra 系成员代号，官方中文未实装，保留英文）
    "Juet": "角",                                                  # Jué 官方中文「角」（今州岁主；长键防裸键 Jue 咬剩「角t」）
    "乌玛·米苏姆": "赛马娘", "乌姆·米苏姆": "赛马娘",
    "Dimma 2": "花雨旋律",
    "Demo 1 and Demo 2": "《古树旋律》和《花雨旋律》",
    # --- 2026-10-27 鸣潮 5h47 巡演/EP 二次校准（BILINGUAL）---
    # 依据：Roya=罗伊族；Blade Runner=《银翼杀手》；First and Last Gift=《最初和最后的礼物》；
    #       Itasha Coffee 产品名 Driving Me Nuts。
    "罗伊人": "罗伊族",
    "Bladeunner": "《银翼杀手》",
    "Blade Runner": "《银翼杀手》",
    "《First and Last Gift》": "《最初和最后的礼物》",
    "Drive Immune Nuts": "Driving Me Nuts",
    # --- 2026-10-28 wuwa_glossary.tsv 并入（104 行→本表 40 条；行号=原表行号，原表已归档）---
    # 依据：鸣潮官方中文（EN/ASR 误拼 → 官方中文）。只收专名/单义音译名；
    #   通用词与武器类（Sword/Pistol/Gauntlet/Rectifier 等）走 WUWA_MISSING_CHECK 只体检不改写。
    #   ⚠ 华胥研究院：原表写作「华虚学院」为错译，按 entities_part2.py 的官方名纠正。
    # 角色
    "Yangyang: Xuanling": "秧秧·玄翎",                    # wuwa:4
    "Xuanling": "玄翎",                                   # wuwa:5
    "Chixia": "炽霞",                                     # wuwa:6
    "Baizhi": "白芷",                                     # wuwa:7
    "Jianxin": "鉴心",                                    # wuwa:10
    "Taoqi": "桃祈",                                      # wuwa:11
    "Yuanwu": "渊武",                                     # wuwa:12
    "Mortefi": "莫特斐",                                  # wuwa:14
    "Zhezhi": "折枝",                                     # wuwa:16
    "Youhu": "釉瑚",                                      # wuwa:18
    "Camellya": "椿",                                     # wuwa:22
    "Phoebe": "菲比",                                     # wuwa:25
    "Brant": "布兰特",                                    # wuwa:26
    "Carlotta": "珂莱塔",                                 # wuwa:29
    "Qiuyuan": "仇远",                                    # wuwa:38
    "Lynae": "琳奈",                                      # wuwa:40
    # 机制/技能名
    "Resonance Liberation": "共鸣解放",                   # wuwa:61
    "Forte Circuit": "共鸣回路",                          # wuwa:62
    "Inherent Skill": "固有技能",                         # wuwa:63
    "Tune Rupture": "谐度破坏",                           # wuwa:64
    "Cadence Interference": "集谐·干涉",                  # wuwa:65
    "Cadence Shift": "集谐·偏移",                         # wuwa:66
    "Nameless Hero": "无名英雄",                          # wuwa:69
    "Tacet Field": "无音区",                              # wuwa:75（原表写「残象领域」，表内已纠正为无音区）
    "Aleph One": "阿列夫一",                              # wuwa:86
    "Remnant Energy": "残响能量",                         # wuwa:87
    "Stattrace": "深塔",                                  # wuwa:102
    "Whimpering Wastes": "冥歌海墟",                      # wuwa:103（原表「海墟」不完整）
    # --- 2026-11-28 Cartethyia 二校：官中机制/地名补表 ---
    "Aero Erosion": "风蚀效应",
    "Spectro-Frazzle": "光噪效应",
    "Spectro Frazzle": "光噪效应",
    "Tune Break": "谐度破坏",                              # 与旧键 Tune Rupture 同义
    "Tune Strain": "集谐",
    "Sentinel Resonator": "岁主共鸣者",
    "Blessed Maiden": "圣女",
    "Tower of Spire": "逆境深塔",
    "Wavebands": "回音频段",
    "Waveband": "回音频段",
    "Afterglow Coral": "余波珊瑚",
    # 本片谷歌翻译中文错形（无条件）
    "卡迪西娅": "卡提希娅", "卡达西亚": "卡提希娅",
    "卡达西娅": "卡提希娅", "卡迪希娅": "卡提希娅",
    "卡提西娅": "卡提希娅",
    "Simulated Universe": "模拟域",                       # wuwa:104
    # 地名
    "Black Shore": "黑海岸",                              # wuwa:70
    "Huaxu Academy": "华胥研究院",                        # wuwa:72
    "Seven Hills": "七丘",                                # wuwa:81
    "Xuanfang": "玄方",                                   # wuwa:82
    "Mingting": "明庭",                                   # wuwa:84
    # 属性（鸣潮专名，非通用词）
    "Spectro": "衍射",                                    # wuwa:89
    "Havoc": "湮灭",                                      # wuwa:90
    "Glacio": "冷凝",                                     # wuwa:92
    "Electro": "导电",                                    # wuwa:93
    "Aero": "气动",                                       # wuwa:94
    # --- 2026-10-28 《索拉逐星舞台 第二季》reaction 片（774 cue，英语原声+谷翻，bi）---
    #   官方依据：B站官方节目 BV1DzpG6CEEH 节目单 + 官方角色名 + 抽帧目视
    #   （Startorch Kindergarten / Battle of The Mascot / 罗伊冰原片尾 credit）。
    #   仅收唯一长键；通用词/短名一律走下方 CONTEXT_MAP 参考行锚定。
    "皇家霜地的救世主": "罗伊冰原的小小救世主",   # #434 官方节目名 Savior from Royal Frostland
    "超级环球师": "超级露帕",                     # #348 Super Looper 谷翻音译错形
    "卢瓦法": "露帕",                             # #216 Loofa's 谷翻音译
    "游侠踢": "隧者这一脚",                       # #521 Strider=隧者（片尾 credit：LahaiRoi-Human Glazer Exostrider）
    "流浪者队": "漂泊者",                         # #5 Rovers 复数，既有 \bRover\b 锚不命中
    "Lufa": "露帕",                               # #221 中文行残留拉丁
    "Loofa": "露帕", "Loofa's": "露帕",            # 未来中文行残留拉丁
    "Super Looper": "超级露帕",
    # --- 2026-10-28 《INSANE LORE DROPS…TRANSCENDO》reaction 片（737 cue，英语原声+谷翻，bi）---
    #   官方依据：世界观 PV「超验 TRANSCENDO」官方中文；瑝珑岁主「角」/梦州「心月狐」/
    #   泰缇斯系统/索诺拉/黎那汐塔/无归的谬误。只收实测错形，通用词走 CONTEXT_MAP。
    "索姆诺尔": "心之集域",                     # somnoir 旧译形（#496/#518）；2026-10-30 由「索诺拉」修正
    "岸守者": "守岸人",                         # 裸键「岸守」叠出的残形（#439）
    "守岸人者": "守岸人",                       # 上一条替换后的机械残形，兜底
    "巴拉纳夫拉": "蛇菰", "巴拉诺尔瓦": "蛇菰", "贝拉纳弗拉": "蛇菰",  # Balanophora ASR 三形（#159/#162/#171）
    "克里斯托福罗": "克里斯托弗",               # Cristoforo 谷翻音译（#188）
    "克罗诺迪安": "鸣式",                       # Threnodian 音译（#505）
    "theodians": "鸣式", "cronodian": "鸣式",   # 中文行残留拉丁（#542/#505）
    "Slayer 3": "索拉里斯-3",                   # Solaris 3 的 ASR 形（#336）
    "Solaris 3": "索拉里斯-3",                  # 统一官方写法（长键先行）
    "Hangla": "瑝珑",                           # 中文行残留拉丁（#640）
    # --- 2026-10-30 Jadealy《TRANSCENDO》reaction 片二次校准沉淀 ---
    # 只收官方长键/专名；通用词一律走 CONTEXT_MAP 参考行锚定（见下方同名日期块）。
    "Tacetite": "黑石", "tacetite": "黑石",      # 官方专有名词：黑石=Tacetite
    "White Tower": "纯白之塔",                  # 官方：纯白之塔（鸣式）
    "Luuk Herssen": "陆·赫斯",                  # 官方全名 LUUK HERSSEN
    "祖尼": "赞妮", "祖妮": "赞妮", "赞尼": "赞妮",  # Zani 的 ASR 变体（本片 #358-#362）
    # --- 2026-11-02 《Music Listening Stream! HALLOWEEN EDITION》三次校准沉淀 ---
    # 片源：MarcoMeatball 万圣节音乐点听直播，3376 cue，英文 ASR + 谷翻中文。
    # 只收「错形为拉丁专名」或「唯一多字中文形」的安全长键；每个官方简中形都有官方来源（见 _doc.py 同日 changelog）。
    # ⚠ 刻意不收（禁裸键，只能逐 cue 重写）：共振（物理通用词，且本名 FINAL FANTASY RESONANCE 官方**无简中译名**）、
    #   影障守护者（它是正确形《龙腾世纪：影障守护者》的子串，入表会自咬成双前缀）、
    #   米卡伊尔/沃拉/朵拉（同一角色的 ASR 断词，收裸键会伤他作同名）、Carman/Kman（常见姓氏与短串）、
    #   地狱不/病得很厉害/音乐反应器/非常富有（通用词误译，术语表管不到）。
    "Evercold": "银海之天舟",                     # 盛趣官方专题站；FFRS_TERMS 早有，但 bi 通路必须同表登记才生效
    "Village in the Shade": "静谧田园", "荫村": "静谧田园",   # Steam 简中商店页 app/3934250「name: 静谧田园」
    "WoW Forever": "魔兽世界：无限", "Wow Forever": "魔兽世界：无限",  # 暴雪国服公告 wow.blizzard.cn（正式产品，非私服）
    # 2026-11-04：ASR 常把 Wuthering Waves 缩写成 "WoWa"，谷翻原样留在中文行（实测
    #   SenWarchief 鸣潮音乐片 #3/#8/#18 共 3 处）。拉丁专名键，与上一行的 "WoW Forever"
    #   不互相命中（_replace_report 按长键降序，先咬 11 字符那条）。
    #   ⚠ 只收 WoWa，**不收裸 "WoW"**：真·魔兽片的参考行同样写 WoW，全局改会把
    #   「魔兽世界」咬成「鸣潮」——实测本片 #98 "WoW has to offer"、#555 "other World of
    #   Warcraft music" 只能逐 cue 覆盖（见 _doc.py 2026-11-04 条）。
    "WoWa": "鸣潮",
    "Yonowari": "夜回", "Yomawari": "夜回",       # Steam 简中页「由"夜回"系列制作团队打造」；Yonowari 是 ASR 形
    "Krasue": "克拉苏",                           # Steam 简中页 app/4019590「恐怖杀手"克拉苏"…《黎明杀机：邪恶恩典》」
    "Dragon Song": "Dragonsong",                  # FFXIV 国服客户端形为连写《Dragonsong　-千年龙诗-》
    "Horus Stes Alti": "Hortus Regis Alti",       # 皇牌空战8 曲目（Lindsey Stirling），ASR 切碎形
    "Mistia": "米斯蒂娅·萝蕾拉",                    # 官方简中设定集《东方Project人物名鉴 宵暗篇》（天闻角川）
    "Monster Musu": "魔物娘的同居日常", "怪物穆苏": "魔物娘的同居日常",  # Monster Musume（官网域名 monmusu.tv 自证）
    "Veldora": "维鲁德拉", "维尔德拉": "维鲁德拉",   # B站正版番剧声优表 + 百科主词条「维鲁德拉·特恩佩斯特」
    "吃豆人世界": "吃豆人 吃遍世界",                 # 万代南梦宫官方简中游戏名（PAC-MAN WORLD Re-PAC）
    "Craman": "摄像师", "Kraman": "摄像师",          # cameraman 的吞音连读，**不是**合作者姓名（片内「摄像师不是我妻子」自证）
    "Lemidos": "雷米迪奥斯", "雷米多斯": "雷米迪奥斯",  # DNF 官方简体（太初神明 Remedios）
    "米凯拉": "米歇尔",                             # DNF 第十使徒官方简体，外文名即 Michaela（dnf.qq.com 官方前瞻）
    "Paulina Oatinskaya": "Polina Osetinskaya",   # 原神官方通稿用拉丁原名，且 ASR 拼错
    # --- 2026-11-02 《鸣潮》First Time Reacting to ALL Resonator & Combat Showcases! Part 1
    #     （英语原声+谷翻中文，3546 cue，英文参考行在上）二次校准沉淀 ---
    # 收录纪律：只收「本片中文行里实测出现过该形态」的键。拉丁名若**仅**出现在参考行
    # （Changli/Cartethyia/Cantarella/Galbrena/Zani/Augusta 实测中文行 0 次），一律不建裸键，
    # 改登记到 WUWA_MISSING_CHECK 做体检——否则是永远命中不到的死键，还会污染跨游戏默认表。
    "Genshin": "原神", "Genshin Impact": "原神",
    # ↑ 上游长键。旧表只有 "Gens hin"/"Gens"(短键)，_replace_report 逐条 replace 时
    #   短键吃掉 Genshin 的前 4 字母，产出「原神hin」尾巴（本片 #184/#776/#3127 实测 3 处）。
    "Zenless Zone Zero": "绝区零", "Zenless Zone": "绝区零",
    # ↑ 同理，旧 "Zenless" 单独命中会产出「绝区零 Zone」（本片 #1690 实测）。
    #   ⚠ 必须同时收 "Zenless Zone"：#1690 参考行是 ASR 吞尾的 "Nicole from Zenless Zone"，
    #   没有 Zero，只收全名会漏（2026-11-02 候选基线实测残留）。长键降序保证
    #   Zenless Zone Zero > Zenless Zone > Zenless 依次先命中。
    "Amethy": "爱弥斯",   # 旧 "Amth" 咬出「爱弥斯y」（本片 #94）。⚠ 已知代价：Amethy 是
                          #   Amethyst 的子串，收 Amethyst→爱弥斯 会误伤方舟/FFRS 片，故**不收**，
                          #   宁可留 Amethyst 的既有产出。
    "Ragon": "拉古那",     # ASR 吞掉词尾，官方 Raguna/Ragunna=拉古那（本片 #1625 中文行实测残留）
    "Mavika": "玛薇卡", "Mavica": "玛薇卡", "Mabuika": "玛薇卡", "马维卡": "玛薇卡",
    # ↑ 原神纳塔官方中文=玛薇卡。⚠ 勿与「玛拉妮」(Mualani/Malani) 混：本片 #3356 参考行
    #   确为 Malani，故该处「玛拉妮」是正解，不建 玛拉妮→玛薇卡 的键。
    "蒙特利": "莫塔里",    # Montelli 家族官方中文=莫塔里（库街区 WIKI 名词注释+角色页互证）。
                          #   旧 ctx 只锚「蒙特利斯」，覆盖不到「蒙特利」→ 本片 #1530/#1537 漏校。
                          #   ⚠ 蒙特利 ⊂ 蒙特利尔(Montreal)，已配 EXCLUDE_CONTEXT 负例兜底。
    "查米利亚": "椿",      # 旧表只有「查米莉**亚**」(莉≠里)，本片 #2734 实测作「查米利亚」
    "卡蒂亚": "卡提希娅",  # Cartethyia 官方中文；#2746 同句并存 卡蒂亚/卡地亚 两形
    "伍霸": "鸣潮",        # Wuba=WuWa 口播；本片 #3076 漏校（#3405 同类已由人工改）
    # （此处不留「机傀师→傀儡师」裸键：实测产出是「机傀动画」#1090 与「机傀戏」#2080，
    #   长键覆盖不到；统一交给 CONTEXT_MAP 用 \bpuppeteer 参考行锚定，见该表末尾。）
    "想象剧场": "幻想真境剧诗",  # 原神玩法官方中文名（本片 #3155 与 Spiral Abyss 并列提及）
    # --- 2026-11-06 《All 60 Wuthering Waves Gacha Animations REACTION 1.0→3.7》三校沉淀 ---
    # 片源：Izaya's Hub，449 cue，英语原声 + 微软翻译中文。bi 术语基线仅命中 15 处，
    # 价值全在逐 cue 重写；本块只收「本片中文行实测出现过该形态、且错形本身非通用词」的长键。
    # ⚠ 刻意不收（入表必误伤，只能逐 cue 覆盖）：
    #   赤刃/风之冠/果壳/死局/冰原/恶性循环/日间问诊/健康维护/春天在等待/藏在心里/抬头查找——
    #     这些是**官方「初奏」台词与机翻回译之间的措辞差异**（绯刃/流风冠冕/果壳中/切开这个死局/
    #     冻土之下/午后谈心时间/调息养生/自有春山可望…）。台词串不是通用术语，收裸键等于拿
    #     另一款片的句子去改正常句子。
    #   终极者（ultimates 误译）、转动横幅/转动卡池（spin the banners）——通用词/动宾结构，
    #     交逐 cue 重写；「大招/抽卡」本身也绝不入表。
    #   纳维娅/艾什莉/露比/丽贝卡（原神·生化危机·RWBY·赛博浪客的另一音译）——现实常见译名，
    #     跨 IP 且可能同名真人，只走窄英文锚定或参考行体检，不建中文裸键。
    "四维超方": "宇宙魔方",   # Tesseract 的**子词直译路径**（与 Exo+strider 判例同族）；本片 #104
    "韦尔特": "瓦尔特",        # Welt 官方简中=瓦尔特（星穹铁道/崩坏3）；本片 #44 三次「韦尔特」
    "Jing Jo": "今州",     # 带空格 ASR 形（#884 实测），与 :75 的 Jingjo/Jingo 同族

    # --- 2026-11-06 奏咲ルリ《鸣潮 3.2 完全初見 PV 鉴赏会》（日语原声+微软翻译，3164 cue）二次校准回灌 ---
    # ★ 本轮漏校的**结构性根因**：下面 5 个官中名早已登记在 JA_TERMS（ja.py:30/68/123）与
    #   JA_CONTEXT（ja.py:394），但 bi 表一条都没有；而 detect_source_mode 只认终末地，
    #   日语原声片一律落 bi ⇒ --bi 通路对 名長/超月会/新様/师大人/脅迫者 全程零产出，
    #   整片留在这批机翻错形上（实测同一片 ja 通路命中 11 键、bi 通路 16 键但**无一个交集**）。
    #   同 2026-11-02「ko 只挂 bi/ja」、2026-11-01「只在 bi 登记故 --ja 不产出」——第四次踩同坑。
    #   修法沿用既有约定：bi 侧补同形裸键，不删 ja 条目、不改 modes 投影，令两通路等价。
    # ★★ 键一律取**中文行实际形态**（谷翻把日文错转成中文错形，日文原形不落中文行；
    #   登记日文形＝死键，永远命中不到。同 2026-11-03「键必须写源文件形态」判例）。
    #   下列计数为改前机翻源中文行实测：七永2 超月会1 日光六号5 日光式3 弗拉西德斯1
    #   Fractacid1 Start Academy2 卡特西亚1 果糖1 游击者1 勒索者1 硅藻土1 新大人3 志士大人2
    #   师大人2 石先生2 石族1 名式0（名式在参考行侧，非中文行）
    "七永": "鸣潮",              # ← 名長（#9「诶，七永，嗯？」/#2895/#3060）；ja.py:123 同族形
    "名長": "鸣潮",              # 兜日文汉字原形直搬的片源（本片中文行 0 次，ja 通路主用）
    "超月会": "朝月会",            # ← ちょうげつかい（#2151/#2154/#2196）；ja.py:68 既有，bi 补齐
    "日光六号": "秘日六席",         # ← ヘリオディックシックス 直译（5 处：#311/#322/#323/#364/#375）
    "日光式": "秘日六席",           # ← ヘリオディック 按"式"直译（3 处：#312/#336/#391）
    "弗拉西德斯": "残星会",         # ← フラクシデス=Fractsidus（#481；同族 弗拉杜斯/弗莱杜斯 已在表）
    "Fractacid": "残星会",        # ← フラクトシデス 被 ASR 听成英语后原样保留（#124）
    "Start Academy": "星炬学院",     # ← スタート学園（#36/#948）；官方全称「深空联合：星炬学院」
    "卡特西亚": "卡提希娅",         # ← カルテジア（#2849）；2026-11-02 已裁定官中=卡提希娅
    # ↓ 其余本片错形本身是**常用中文词**（新大人/果糖/游击者/勒索者/硅藻土/仪式…），
    #   按硬契约第 4 条禁裸键。其中只有 シリカ→硅藻土（西格莉卡错形）在 CONTEXT_MAP
    #   补了一条窄锚（见该表末尾「奏咲ルリ」块）；其它 心(Shin)/残星会/隧者/漂泊者 的
    #   同形异义族已由 **ja 通路 JA_CONTEXT 承担**（ja.py:394 脅迫者、果糖、隧者锚等），
    #   bi 通路**不重复登记**——这些日文锚一旦进跨游戏默认表就会误伤别的日语片，
    #   留待逐片 --ja 或人工逐 cue（同 2026-11-04「不为单片收窄全局规则」判例）。
    #   ⚠「日光六号/日光式/七永/超月会」等虽含常用字，但作为**整体串**在正常中文里
    #   不会连写（实测全库仅本族错形命中），故留裸键安全；terms-check 已验 0 二次命中。

    # --- 2026-11-19《I Didn't Expect The Wuthering Waves Dating Simulator to be THIS GOOD!》
    #     3.8「第二索拉：未名之梦」Reaction 二校回灌 ---
    # 只收整体串唯一、不会撞日常词义的错形；「第二索拉/学院/商店/小姐」等裸词不建键。
    "第二索拉里学院": "第二索拉学院",                    # 机翻截断形
    "学院徽章": "学院徽记",                              # school badges 活动货币（官中）
    "天马地产": "天马集团",                              # Celestial Steed Corp.（天馬グループ）
    "《我将荣耀地陨落》": "《愿戴荣光坠入天渊》",        # With Glory I Shall Fall 官中曲名
    "我将荣耀地陨落": "愿戴荣光坠入天渊",
    "未书写之梦": "未名之梦",                            # Unwritten Dreams 活动名副标题
    "第二索拉：未书写之梦": "第二索拉：未名之梦",

    # --- 2026-11-07《I have NO Idea What to Expect!! Wuthering Waves 3.8 Dev Stream》
    #     英语原声 reaction（MarcoMeatball，2699 cue，bi，CRLF 无 BOM）二次校准回灌 ---
    # 只收「整体串唯一、不撞常用词」的系统性错形；裸键 陷阱/小径/隐喻/星轨/哈农/韩龙/
    # 田霏宇/声纳/相扑/帕隆 等按硬契约第 4 条一律不入本表，改走 CONTEXT_MAP 英文锚定。
    "新美联储": "新联邦", "新任美联储": "新联邦", "新的美联储": "新联邦", "新喂养": "新联邦",
    "索莫尔": "心之集域", "索米尔": "心之集域", "索姆纳尔": "心之集域", "索马尔": "心之集域",  # Somnoire 音译错形
    "幻影之刃": "影之刃零", "幻刃零式": "影之刃零", "幻刃零": "影之刃零", "芬之刃零": "影之刃零",
    "加尔雷纳": "嘉贝莉娜", "Alrena": "嘉贝莉娜", "Galrena": "嘉贝莉娜",
    "雷尼塔": "黎那汐塔",                             # Renita=Rinascita 音译错形
    "须梅鲁": "须弥", "Sumeu": "须弥", "Sumero": "须弥", "苏美罗": "须弥",
    "胡安龙": "瑝珑",                                 # Huanglong（韩龙/弘工/哈农 走英文锚定）
    "南岛之魂": "对马岛之魂", "泽尔传说": "塞尔达传说",
    "信任第二": "空之轨迹 the 2nd", "星辰之刃": "剑星",
    "博德斯之门": "博德之门", "弧光明日方舟": "明日方舟",
    "星轨铁路": "星穹铁道",                           # 裸「星轨」走锚定（本片 #617 star path≠Star Rail）
    "原神溪": "原神直播",
    "Genchin": "原神", "Ginchin": "原神", "Kenchin": "原神", "Genjin": "原神",
    "inuma": "稻妻", "Inuma": "稻妻",
    "Pentaconi": "匹诺康尼", "Scaramoosh": "散兵",
    "Laairoyy": "拉海洛", "La Hiroya": "拉海洛", "La Hiroy": "拉海洛", "La Heroy": "拉海洛",
    "Yangyuk": "秧秧", "Yangyong": "秧秧", "Yongyong": "秧秧", "Yongyang": "秧秧",
    # --- 2026-11-08 鸣潮 3.8 Lily 前瞻 reaction 片二校回灌 ---
    # 雪平贵飞=Hiyuki 的 ASR/机翻乱码，整串唯一；第二索拉里斯学院→官中「第二索拉学院」。
    "雪平贵飞": "绯雪",
    "第二索拉里斯学院": "第二索拉学院",

    # --- 2026-11-09 同片二次校准回灌（二校漏校补全；键均为完整串/整句，子串替换不误伤）---
    "天魁劫煞": "天傀劫煞",                          # 官中声骸名（ko.py 已收 ASR 族，bi 表补齐缺映射）
    "金属动机丝带": "金属图案丝带",                  # Metallic pattern ribbon；pattern=图案（CONTEXT_MAP 另锚，区别 motif）
    #   ⚠ 2026-11-09 WuWa 3.8 REACTION 片三轮**移除**「绩为目标→以成绩为目标」（原 11-09
    #   同批回灌）：键虽标"整串唯一"，却是 4 字片段，会命中正常句「以取得最高成绩为目标」
    #   （成[绩为目标]子串），产出病句「以取得最高成以成绩为目标」——本片 cue374 实测 A 类
    #   真跑改坏。按「不入裸键」沉淀：原片错形若复发，须以**完整错形句**为键或带参考行锚
    #   回灌，不得恢复裸片段键（2026-11-09 三轮实测教训）。
    "不过他是怎么和列车甚至亡魂扯上关系的呢": "不过她是怎么和列车甚至亡魂扯上关系的呢",  # 指莉莉，人称漏改
    "因此，I need one more Cam ell ia.": "所以我还需要再抽一个椿",  # 中英混合漏译整句（整句唯一）
    # --- 2026-11-13 《I GREATLY Underestimated Arknights》二校回灌（英语 reaction，418 cue，bi 通路）---
    #   官方中文依据：明日方舟/终末地/罗德岛/弑君者/矿石病/集成战略/危机合约/天火（植田佳奈）/鹰角。
    #   只收整体串唯一的错形，无通用词裸键；短键「Roads」仍只留在 ENDFIELD_BI_TERMS（roads=道路 是通用词）。
    "FJO": "FGO",                                  # #87/#346/#347；ASR 把 FGO 听成 FJO（#87 机翻整词漏译，已逐 cue 补《FGO》）
    "Lost Belts": "异闻带",                         # #50-51 跨 cue；FGO 第二部「异闻带」（机翻作「失落之带」的风险形）
    "Skyfire": "天火",                              # #112-113；明日方舟术师干员，日配植田佳奈
    "Kana UA": "植田佳奈", "Kana Ueda": "植田佳奈",   # #111；ASR 把 Ueda 拆成 UA；BWIKI 天火 CV 表：日语植田佳奈
    "Braxone": "Braxophone",                       # #69；频道官方名 Braxophone（视频信息.txt 的频道链接）
    "Holyverse": "鹰角",                            # #351；Hypergryph ASR 误听。表内统一短形式「鹰角」以避开既有的
                                                   #   Hypergryph→鹰角 / endobi「鹰角网络」双目标冲突（本片手校 #351 用全称，属逐片裁决）
    "HyperGrip": "鹰角",                            # #397；同族 ASR 形（Hypergryph 被读成 HyperGrip）
    "Rogike": "肉鸽", "rogike": "肉鸽",             # #211/#215；roguelike 吞尾（与既有 "星罗吉克": "肉鸽" 并存）
    #   2026-11-13 同片 bi 通路实测补口（机翻源中文侧残形 + 只在 bi 生效的 ASR 形）
    "Arkanites": "明日方舟",                        # #261；bi 未挂 --ak 时的兜底
    "Aripathy": "矿石病",                           # #310；同上
    "Hypergri": "鹰角",                             # #353；bi 侧此前只有 AK_CONTEXT 的参考行锚，跑 --bi 命不中
    "由加奈UA": "植田佳奈",                         # #111；谷翻把 Kana UA 译成「由加奈UA」，人名残形（整串唯一）
    # --- 2026-11-18 鸣潮 2.0–2.4 展示会/版本预告 reaction 片二校回灌 ---
    #   只收整串唯一的生僻形/非 canonical 目标；常用词（毕业典礼/女祭司等）走 ENTITIES 的 ctx。
    "卡洛塔夫人": "珂莱塔小姐",                     # Lady Carlotta 谷翻；非 canonical 目标，不能走 Entity.ctx
    "德拉古纳": "拉古那",                           # Ragunna 谷翻音译（本片 #2354）
    "拉布纳": "拉古那",                             # Rabuna 谷翻音译（本片 #2082）
    "蒙泰利": "莫塔里",                             # Montelli 谷翻（既有 蒙特利→莫塔里 同族）
    # --- 2026-11-13 鸣潮 3.8《The Tragic Story of Lily》（11369 cue，英声+谷翻，bi）二次校准回灌 ---
    #   官方依据：3.8 版本「旧梦凋零的百合」、共鸣者莉莉／心理疗愈师、联邦城共鸣者战争、灵魂列车、心之集域。
    #   只收整串唯一的错形；「百合」「摇篮曲」等字面义已在 EXCLUDE_CONTEXT / 本表既有负例中保留。
    "几内亚猪": "小白鼠",                           # guinea pigs 谷翻直译（本片 #7696/#7697 测损兵源）
    "索姆·诺尔": "心之集域",                        # Somnoire 谷翻音译（本片 #10316，官方=心之集域）
    "索姆诺尔": "心之集域",                         #   无中点变体
    "普罗纽斯": "普罗米厄",                         # Pronius/Promus ASR 族（本片 #9494）
    "共鸣者大军": "共鸣者军队",                     # Resonator Army（本片 #776）
    "共鸣者军团": "共鸣者军队",                     # Resonator Army（本片 #11205）
    # --- 2026-11-16 鸣潮 3.8「予以明日的花束」天月日语实况（3803 cue）二校回灌 ---
    #   官方依据：库街区 wiki「予以明日的花束」1548 段全分支台词（任务名「予以」非「献给」）。
    #   只收整串唯一错形；通用词错形（格林/福井/蚊子/鲷鱼/主席/图片/马苏）走 ja.py JA_CONTEXT 日语锚定。
    "卡桑德拉": "卡瓦莎", "卡珊德拉": "卡瓦莎", "恩多拉": "卡瓦莎",
    "赫里曼": "赫利曼", "杰迪戴亚": "杰凯德", "杰迪代亚": "杰凯德",
    "卢西拉": "洛瑟菈", "志古里卡": "西格莉卡", "西古里察": "西格莉卡",
    "拉贾罗": "拉海洛", "拉海尔": "拉海洛", "黑石玉草": "逆相黑石",
    "军作府": "军策府", "余干战士": "英勇战死", "克莱达": "暴击",
    "杰康": "JK", "医疗犯": "医疗班", "纳乔": "鸣潮", "卫星兵": "医护兵",
    "国家转覆": "国家颠覆",
    # --- 2026-11-21 鸣潮 4.0《HOW DOES KURO KEEP DOING THIS?!?》IGN 实机演示 reaction 二校回灌 ---
    #   官方依据：4.0 年度篇章「永明的烬焰」、新共鸣者「安娜」「露希尔」、穿戴式机甲「隧铠」、
    #   新地区「新联邦·布法罗山脉」；3.8 与 P3R 联动人格面具「塔纳托斯」。
    #   戒律：Wu/Rena/Thanos/IG 均为常用词或短词，禁止裸键，一律走 CONTEXT_MAP 参考行锚定；
    #   Anna 同样禁裸键，只进 WUWA_MISSING_CHECK 体检。
    "Embers of the Everbrite": "永明的烬焰",
    "embers of the Everbrite": "永明的烬焰",
    "Embers of Everbrite": "永明的烬焰",
    "embers of Everbrite": "永明的烬焰",
    "Everbrite的余烬": "永明的烬焰",
    "Everbrite 的余烬": "永明的烬焰",
    "Everbrite": "永明",
    "Len and Mor": "琳奈和莫宁",
    "Len和Mor": "琳奈和莫宁",
    "Len 和Mor": "琳奈和莫宁",
    "Len和 Mor": "琳奈和莫宁",
    "Len 和 Mor": "琳奈和莫宁",
    "Mecha Suit": "隧铠",
    "Mecha Suits": "隧铠",
    "mecha suit": "隧铠",
    "Buffalo Mountains": "布法罗山脉",
    "Buffalo Mountain": "布法罗山脉",
    # --- 2026-11-21 二次校准回灌：monolith 既有 4.0/IGN 增量 + 本片新规则 ---
    "Embers of the Everbright": "永明的烬焰",
    "embers of the Everbright": "永明的烬焰",
    "Embers of Everbright": "永明的烬焰",
    "embers of Everbright": "永明的烬焰",
    "Everbright": "永明",
    "Strider Mechsuit": "隧铠",
    "Strider Mech Suit": "隧铠",
    "strider mechsuit": "隧铠",
    "Buffalo Rock": "水牛岩",
    "Reinita": "黎那汐塔",
    "Lahari Roy": "拉海洛",
    "Lahari-Roy": "拉海洛",
    "LahariRoy": "拉海洛",
    "Septimon": "七丘",
    "Sigillum": "辛吉勒姆",
    "Sidulum": "辛吉勒姆",
    "Limbus Cup": "边狱公司杯",
    "Limbus cup": "边狱公司杯",
    "林布斯杯": "边狱公司杯",
    "林布斯公司杯": "边狱公司杯",
    "边狱杯": "边狱公司杯",
    "SHIN 和 SW": "心和锁暝",
    "SHIN AND SW": "心和锁暝",
    "Shin 和 SW": "心和锁暝",
    "SHIN和SW": "心和锁暝",
    "心和 SW": "心和锁暝",
    "asterits": "星声",
    "Asterits": "星声",
    "热热熔奏": "热熔同奏",
    "路易·洛瑟拉": "露希尔",
    "路易·洛瑟菈": "露希尔",
    "西勒姆": "塞谬塞",
    "西鲁姆": "塞谬塞",
    "Sillum": "塞谬塞",
    "Simulsys": "塞谬塞",
    "居所解放": "共鸣解放",
    "聚变整流器": "热熔音感仪",
    "滴滤艺术": "官宣立绘",
    "滴画艺术": "官宣立绘",
    "滴灌画": "官宣立绘",
    "滴灌艺术": "官宣立绘",
    "滴画画": "官宣立绘",
    # --- 2026-11-21 鸣潮 4.0《Anna & Lucielle Reveals & 4.0 Gameplay》reaction 二校回灌 ---
    #   官方依据：4.0 年度篇章「永明的烬焰」/ 穿戴式机甲「隧铠」（EN Mecha Suit，3.0 科考摩托的后继载具）/
    #   共鸣者「安娜」「露希尔」/ 3.6 共鸣者「锁暝」（EN Swarming，3.8 PV「契阔」）/ 3.7「同奏」模式。
    #   戒律：老板/替身/专长/国歌/联邦 等常用词禁裸键，一律走 CONTEXT_MAP 参考行锚定；
    #   本片只收整串唯一的机翻错形（麦加皮肤/标枪队国歌/Gunundevil 等）。
    "麦加皮肤": "隧铠皮肤", "麦加皮肤。": "隧铠皮肤。",
    "标枪队国歌": "《圣歌》的标枪机甲",
    "Saw man 合作": "电锯人联动",
    "锁暝攻击": "锁暝",   # 「蜂群攻击」被短键先咬后的兜底
    "Saw man": "电锯人", "Saw Man": "电锯人", "Sawman": "电锯人",
    "Gunundevil": "枪之恶魔", "Gunvilevil": "枪之恶魔",
    "Old Federation": "旧联邦", "old Federation": "旧联邦",
    "旧新联邦": "旧联邦",   # 裸键「联邦→新联邦」叠字兜底（正常已由 Federation 负向后顾拦住）
    "New Fed": "新联邦", "new fed": "新联邦",
    # 2026-11-28 4.0 IGN 实机 reaction：ASR "New Fans" 被谷翻成「新粉丝」；
    #   归位规则走 CONTEXT_MAP 长键锚定（skip/lineup/character），裸键会误伤普通「新粉丝」。
    "unison team": "同奏队", "Unison Team": "同奏队",
    "Jim Rainor": "吉姆·雷诺", "Jim Raynor": "吉姆·雷诺",
    "福尔特": "共鸣回路",
    # --- 2026-11-21 鸣潮全短片 reaction（636 cue）二校回灌：只收全片唯一、不会命中正常语义的错形 ---
    #   官方依据：《致新世界》/《今昔》/《狂欢序章》/《转校生》/《拯救》/《寻心》；
    #   岁主「角」、今州、今汐、忌炎、莫塔里、珂莱塔、声骸、隧者、虚质、心月狐、朝月会、玲珑球。
    #   戒律：今夕/金州/圣地 等歧义词禁裸键，一律走 CONTEXT_MAP 参考行锚定。
    "岁主角": "岁主「角」",
    "佩纳科尼": "匹诺康尼",
    "月醒节": "朝月会",
    "柯莱塔": "珂莱塔",
    "声骇": "声骸",
    "今洲": "今州",
    # --- 2026-11-24 鸣潮 4.0《What is Kuro Games Even DOING!?》二次校准回灌 ---
    #   官方依据：4.0 年度篇章「永明的烬焰」、PV《在普罗米厄的怀抱下》、
    #   共鸣者「砂」（EN Cairn，标语「罪血与净雨」）、「格尔黛」（EN Gordia）、
    #   穿戴式机甲「隧铠」（EN Mecha Suit）、EA《圣歌》（EN Anthem）。
    #   只收整串唯一的错形/书名号残形；凯伦、国歌 属常用词，禁裸键，走 CONTEXT_MAP。
    "戈迪娅": "格尔黛",
    "共振解放": "共鸣解放",
    "新联邦调查员": "新联邦",
    "《Anthem》": "《圣歌》",
    "《anthem》": "《圣歌》",
    # --- 2026-11-24 鸣潮 4.0《They REVEALED New Federation Gameplay For Wuthering Waves!》二校回灌 ---
    #   官方依据：4.0 年度篇章「永明的烬焰」、新联邦/旧联邦城市、穿戴式机甲「隧铠」、
    #     深海模式、共鸣解放、漂泊者、露希尔/小沧龙、PV《在普罗米厄的怀抱下》；
    #     《星球大战》塔图因/莫斯艾斯利、EA《圣歌》、亚瑟·摩根。
    #   只收整串唯一错形；「龙」「解放」等短词只走 CONTEXT_MAP（_ctx_replace 防叠字）。
    "Underwater mode": "深海模式",
    "underwater mode": "深海模式",
    "Underwater Mode": "深海模式",
    "水下模式": "深海模式",
    "Sigila mech": "隧铠机甲",
    "sigila mech": "隧铠机甲",
    "Sigilan mech": "隧铠机甲",
    "sigilan mech": "隧铠机甲",
    "Sigil mech": "隧铠机甲",
    "sigil mech": "隧铠机甲",
    "Sigil robot": "隧铠机甲",
    "sigil robot": "隧铠机甲",
    "Sigil flight mechanic": "隧铠飞行机制",
    "sigil flight mechanic": "隧铠飞行机制",
    "西吉兰机甲": "隧铠机甲",
    "Sigila机甲": "隧铠机甲",
    "符文机器人": "隧铠机甲",
    "符文飞行机械师": "隧铠飞行机制",
    "Little Grauroth": "小沧龙",
    "little Grauroth": "小沧龙",
    "Grauroth": "小沧龙",
    "Tatooine": "塔图因",
    "Tatwine": "塔图因",
    "Tatawine": "塔图因",
    "塔特温街的T字楼": "塔图因上",
    "塔特温": "塔图因",
    "Moss Eisley": "莫斯艾斯利",
    "Moss Eisly": "莫斯艾斯利",
    "Mos Eisley": "莫斯艾斯利",
    "莫斯·艾斯利": "莫斯艾斯利",
    "莫斯 艾斯利": "莫斯艾斯利",
    "《星报》": "《星球大战》",
    "Star Wars": "《星球大战》",
    "Star War": "《星球大战》",
    "Arthur Morgan": "亚瑟·摩根",
    "Anthem 2.0": "《圣歌 2.0》",
    "Kurame": "库洛",
    # --- 2026-12-12 鸣潮 4.0 前瞻通讯「THE BEST PATCH YET？」React 二校回灌 ---
    #   官方依据：4.0「归于暮乡的旧痂」、年度篇章「永明的烬焰」、
    #   潮汐任务第五章第一幕「锈骨的挽歌」、首都「普罗维亚」、地区「旧伊甸」「灰岭」
    #   「水牛岩」「大盐湖泉」、势力「灰岭·普罗梅斯动力」「幽灵猎犬佣兵团」、
    #   共鸣者「安娜」「露希尔」「卡卡罗」、武器「魇欲」「喵呜」「银棘素冕」「绯玉的风刃」、
    #   系统「共鸣限擎」「逆元魔方」「千傀重楼」「终焉矩阵」、活动「布法罗淘金记」
    #   「昔影寻踪」「铠影跃升」「战域交锋」「壳中之梦」「索拉纪映」、联动「露西」
    #   「丽贝卡」「梦追波纹」「刻影波纹」「边缘幻梦·回响频段」「圆梦调音」「蜃影」「碎骨」。
    #   只收整串唯一的错形；「小苍龙」「小德雷克」「微型任务」「旧衣店」「共鸣现形」
    #   「金州」「换取」「明朝」「达尼亚」等通用/歧义词不入裸键，走逐 cue 侧车。
    "机旅印章": "羁旅印章",
    "灰领能源": "灰岭能源",
    "灰脸能源": "灰岭能源",
    "锈谷的挽歌": "锈骨的挽歌",
    "永明的敬宴": "永明的烬焰",
    "永明的竞宴": "永明的烬焰",
    "归木箱的旧家": "归于暮乡的旧痂",
    "安斯林岛": "共鸣限擎",
    "中烟矩阵": "终焉矩阵",
    "千葵重楼": "千傀重楼",
    "归染银疾": "归染银棘",
    "燕做的矮星": "赝作的矮星",
    "幻声涡纹": "唤声涡纹",
    "吸引行踪": "昔影寻踪",
    "吸引寻踪": "昔影寻踪",
    "新明演练": "梦魇终局",
    "阿托尔战争": "共鸣者战争",
    "洛萨拉": "洛瑟菈",
    # 英文官方名（中文行残留英文时回拉；官方英/日服 2026-12-11 前瞻通讯）
    "Nightmare's Desire": "魇欲",
    "Nightmare’s Desire": "魇欲",
    "Rustbone's Elegy": "锈骨的挽歌",
    "Rustbone's Plaint": "锈骨的挽歌",
    "Fading Home, Unhealed Scars": "归于暮乡的旧痂",
    "Homebound, Into Twilight, Scars and All": "归于暮乡的旧痂",
    "Proventus": "普罗文塔斯",
    "Sierra Buffalo": "布法罗山脉",
    "Old Eden": "旧伊甸",
    "Ashridge Energy": "灰岭能源",
    "Ghosthounds": "幽灵猎犬佣兵团",
    "Resonance Limiter": "共鸣限擎",
    "Inverse Cube": "逆元魔方",
    "Universe Cube": "宇宙魔方",
    "Cube Echo": "魔方残响",
    "Buffalo Gold Rush": "布法罗淘金记",
    "Traces of the Past": "昔影寻踪",
    "Mechsuit Prime": "铠影跃升",
    # --- 2026-11-24 《How NOT to Respond to Criticism as a Content Creator》二校沉淀 ---
    # 依据：3.8 官中公告「旧梦凋零的百合」/「第二索拉：未名之梦」；本片把 Wuthering Waves
    #   的 ASR 变体谷翻成「风化之浪/水浪/枯萎之浪」等十余种中文形。既有 1018 行只覆盖
    #   Weathering / Wither 两族，此处补齐 Watery / Wering / Withered 三族。
    #   英文键均为 ASR 专属长形、无普通语义，可安全做扁平键（中文裸「水浪/枯萎」是普通词，禁入）。
    "Watery Waves": "鸣潮", "Watery Wave": "鸣潮",
    "Wering Waves": "鸣潮", "Wering Wave": "鸣潮",
    "Withered Waves": "鸣潮", "Withered Wave": "鸣潮",
    "Withering Waves": "鸣潮",
    # JPDUB＝JP dub 的 ASR 连写（日语语音包）；谷翻整段未译，本片 #709/#719/#720 实测。
    "JPDUB": "日语语音包", "JpDub": "日语语音包",
    # --- 2026-12-02 《Opera Singer Reacts: Trails of Cold Steel 3 OST Listen pt2》二校回灌 ---
    #   官方依据：云豹《英雄传说 闪之轨迹III》中文化（绯之帝都海姆达尔／蔚蓝海都欧尔迪斯／
    #   欢乐都市拉克威尔／巨硕黄昏／仲夏节），任天堂官方中文《塞尔达传说 姆吉拉的假面》，
    #   Falcom「Super Arrange Version」通译「超级改编版」。
    #   只收「出现即错」的专名长串；破碎的心、廉价的陷阱、前线小镇 等通用语形不入裸键，
    #   曲名一律带书名号（《…》），避免命中正常语义。
    "梅祖拉的假面": "姆吉拉的假面",
    "奥迪斯": "欧尔迪斯",
    "拉奎尔": "拉克威尔",
    "海姆多勒": "海姆达尔",
    "海姆道尔": "海姆达尔",
    "赫姆达尔": "海姆达尔",
    "大暮光": "巨硕黄昏",
    "酵母9": "伊苏IX", "伊苏9": "伊苏IX", "伊苏九": "伊苏IX",
    "冷之人": "闪之轨迹",
    "超级编曲版本": "超级改编版", "超级编曲版": "超级改编版", "超级编曲": "超级改编版",
    "死亡岩石": "死亡摇滚",
    "独翼天使": "片翼天使",
    "Geek 的 Husky": "Husky by the Geek",
    "patreon.com/markball": "patreon.com/marcomeatball",
    "HMI 概念": "《概念HMI》", "HMI概念": "《概念HMI》",
    "《末日姿态》": "《末日恍惚》", "末日姿态": "《末日恍惚》",
    "《疯狂侵蚀》": "《狂气侵蚀》", "疯狂侵蚀": "狂气侵蚀",
    "《自豪的怨恨》": "《高傲的怨恨》", "《骄傲的怨恨》": "《高傲的怨恨》",
    "自豪的怨恨": "高傲的怨恨", "骄傲的怨恨": "高傲的怨恨",
    "《破碎的心》": "《破碎之心》",
    "《廉价的陷阱》": "《廉价陷阱》",
    "《前线小镇》": "《前线之城》", "前线小镇": "前线之城",
    "《蔚蓝港镇奥迪斯》": "《蔚蓝海都欧尔迪斯》",
    "《蔚蓝港镇欧尔迪斯》": "《蔚蓝海都欧尔迪斯》",
    "蔚蓝港镇": "蔚蓝海都",
    "《欢乐小镇拉克威尔》": "《欢乐都市拉克威尔》",
    "欢乐小镇": "欢乐都市",
    "《拉奎尔》": "《拉克威尔》",
    "《决定性的碰撞》": "《决定性冲突》", "决定性的碰撞": "决定性冲突",
    "《那天的承诺》": "《那一天的约定》", "那天的承诺": "那一天的约定",
    "《去冥界的单程路》": "《通往冥界的单程路》", "去冥界的单程路": "通往冥界的单程路",
    "《赫奕的帝都海姆达尔》": "《光辉灿烂的海姆达尔》",
    # --- 2026-12-10 《First Time Hearing Arknights - Cristina Vee "Can Not Wait For"｜OST Reaction》二校回灌 ---
    #   官方依据：PRTS「音律联觉/2021」节目 24「拒绝等待 CanNot Wait For」；塞壬唱片《音律联觉》
    #   原声 EP（2021-06-12 上架，曲序 1 CanNot Wait For，演唱 Cristina Vee、制作
    #   Obadiah Brown-Beach）；终末地厂牌官方署名「铁痕电台-MSR」（Metal Scar Radio）；
    #   Papa Roach 官方中文「蟑螂老爹」（QQ音乐/酷狗）。曲名统一《拒绝等待》，英文原名随行。
    "《Cannot Wait For》": "《拒绝等待》",
    "《Can Not Wait For》": "《拒绝等待》",
    "《Cannot Wait For》。": "《拒绝等待》（CanNot Wait For）。",
    "《Can Not Wait For》。": "《拒绝等待》（CanNot Wait For）。",
    "Cannot Wait For.": "《拒绝等待》。",
    "Can Not Wait For.": "《拒绝等待》。",
    #   Metal Scar Radio 被 ASR/cue 边界切成 Metal / Scar Radio 时整串命不中，补碎形键；
    #   Scar Radio / Metal Scar 均为本厂牌专属长串，无普通语义，可安全裸键。
    "Metal Scar Radio": "铁痕电台", "Metal Scar": "铁痕电台", "Scar Radio": "铁痕电台",
    #   机翻把 Siren 整行留成英文（含中文句号）＝漏译；只收「Siren。」这一残留形，不碰正常英文。
    "Siren。": "塞壬唱片。",
    "Papa Roach": "蟑螂老爹",
    #   ASR 把人名写成 Christina V；只收后接中文标点的残形，避免命中正确形 Cristina Vee。
    "Christina V。": "Cristina Vee。", "Christina V，": "Cristina Vee，",
    "Obadia, Brown Beach": "Obadiah Brown-Beach", "Obadia、Brown Beach": "Obadiah Brown-Beach",
    # --- 2026-12-16 《Music Composer Reacts - A Future Woven from Bouquets｜Lily (Wuthering Waves)》二校回灌 ---
    #   官方依据：3.8 莉莉角色主题曲《予以明日的花束》（A Future Woven from Bouquets）；
    #   Lily＝莉莉、Yangyang＝秧秧、Cartethyia＝卡提希娅、Carlotta＝珂莱塔、Shorekeeper＝守岸人、
    #   Aemeath＝爱弥斯、Dennia＝达妮娅、Kingdom Hearts＝《王国之心》、The Beatles＝披头士乐队、
    #   Mellotron＝梅洛特隆。本片 ASR/机翻错形：Wing Waves→鸣潮、melatron→梅洛特隆、
    #   Shawkeeper→守岸人、Cartia→卡提希娅、Kingdom of Hearts→王国之心。
    #   （"Shawkeeper"/"Cartia 等"的英文参考行订正由 --lilyep 侧车逐 cue 钉正，规则层只收中文行安全键。）
    "Wing Waves": "鸣潮",
    "Melatron": "梅洛特隆", "melatron": "梅洛特隆", "梅洛特龙": "梅洛特隆", "美乐特朗": "梅洛特隆",
    "Cartia": "卡提希娅", "Kingdom of Hearts": "王国之心",
    # --- 2026-12-22 鸣潮 4.0《Anna Viewer Pulls, New Federation, and More!》二校回灌 ---
    #   官方依据：4.0「归于暮乡的旧痂」/「永明的烬焰」、岁主普露丝、普罗米厄/普罗米厄熔炉、
    #   逆相黑石、共鸣者监测装置、深空联合/星炬学院、灰岭能源、水牛岩/布法罗山脉/
    #   无法地带/旧伊甸/普罗文塔斯、鹰爪淘金客、拉贝尔、爱普利、安娜/露希尔/洛瑟菈。
    #   只收整串唯一的官方名/ASR 形，避免伤及常用词；逐 cue 细节由 --wuwa40anna 侧车钉正。
    "Promeus": "普罗米厄", "Promeius": "普罗米厄",
    "Promeus Crucible": "普罗米厄熔炉", "Promoth Crucible": "普罗米厄熔炉",
    "Promised Crucible": "普罗米厄熔炉",
    "inverse tacetite": "逆相黑石", "Inverse Tacetite": "逆相黑石",
    "inverse tacetites": "逆相黑石",
    "Resonator Monitoring Device": "共鸣者监测装置",
    "resonator monitoring device": "共鸣者监测装置",
    "Hawk Gold Runners": "鹰爪淘金客", "Hawk Gold Runner": "鹰爪淘金客",
    "Hawk Goldrunners": "鹰爪淘金客",
    "Larabel": "拉比卢", "Apier": "爱普利",
    "Ash Energy": "灰岭能源", "Ash Energies": "灰岭能源",
    "Spacetrek Collective": "深空联合", "Space Trek Collective": "深空联合",
    "Sentinel Prus": "岁主普露丝", "Sentinel Pruss": "岁主普露丝",
    # --- 2026-12-24 鸣潮 4.0 沙多里斯主题曲《予你无言的心跳》reaction 三校回灌 ---
    #   官方依据：4.0 沙多里斯主题曲《予你无言的心跳》（A Silent Heartbeat for You，
    #   鸣潮先约电台/网易云官方歌词）；新联邦篇 OST Vol.1《锈烬循路，旧邦以西》
    #   （Rustbound Trail, Westbound）；Wuthering Waves＝《鸣潮》；Rover＝漂泊者；Lily＝莉莉。
    #   Wye Oak 是美国独立乐队原名（无官方中文译名，保留拉丁原名，禁音译「怀·奥克」）。
    #   逐句歌词终稿走 --wuwa40heart 214 条侧车，规则层只收整串唯一错形。
    "《咆哮波浪》": "《鸣潮》", "咆哮波浪": "鸣潮",
    "My Bring Waves": "《鸣潮》",
    "《Silent Heartbeat》": "《予你无言的心跳》",
    "Silent Heartbeat for you": "《予你无言的心跳》",
    "Silent Heartbeat for You": "《予你无言的心跳》",
    "Rustbound Trail, Westbound": "《锈烬循路，旧邦以西》",
    "Rustbound": "锈烬",
    "怀·奥克": "Wye Oak", "怀奥克": "Wye Oak",
    # --- 2026-12-24 《I Watched, Inside Wuthering Waves: How The Game Keeps Evolving》IGN 专访 reaction 三校回灌 ---
    #   官方依据：库洛游戏《战场双马尾》（Twin Tails Battleground）；库洛游戏 CEO 李松伦（Solon Lee）；
    #   鸣潮 2.0 黎那汐塔/隐海修会/莫塔里家族、3.6 清宵（御剑/浮空/剑身）、溢彩画册（Overflowing Palette）；
    #   《赛博朋克：边缘行者》；TGA 玩家之声。整串唯一错形走裸键，人名/语境相关走 CONTEXT_MAP。
    "双尾战场": "《战场双马尾》",
    "李索安": "李松伦",
    "Sol on Lee": "李松伦",
    "尼纳西塔": "黎那汐塔",
    "异彩化": "溢彩画册",
    "T GA玩家之声": "TGA玩家之声",
    "3 D空间": "3D空间",
    # --- 2026-12-25 鸣潮 4.0《Wuthering Waves 4.0 Changes EVERYTHING》三校回灌 ---
    #   官方依据：4.0「归于暮乡的旧痂」/「永明的烬焰」、新联邦/普罗文塔斯/旧伊甸/灰岭能源/
    #   哈莫威医疗中心/柯林奇联合广播公司/深空联合/岁主普露丝/普罗米厄熔炉/隧者/隧铠/
    #   鹰爪淘金客/淘金客/水牛岩/小莫比；拉比卢/沙多里斯/洛施密特/波莱莫斯/卡提希娅/
    #   《碧蓝之海》/《小丑牌》/《决战犹马镇》/洛可可/《黑衣人》/《异神剑》/
    #   爆爆飞弹犬/哞哞灼热潘趣酒；逐句终稿走 --wuwa40changes 8287 条侧车。
    #   只收整串唯一的错形/专名；Astri/Astrid/Astro 等普通词形不进裸键。
    "Preventis": "普罗文塔斯",
    "Storus": "沙多里斯", "Sattorius": "沙多里斯", "Satoris": "沙多里斯",
    "Satus": "沙多里斯", "Stous": "沙多里斯",
    "Lshmitt": "洛施密特", "LSIT": "洛施密特", "Lmid": "洛施密特",
    "Lshid": "洛施密特", "Lashm": "洛施密特", "Lmetnik": "洛施密特",
    "Polemos": "波莱莫斯", "Polymos": "波莱莫斯", "Polyomos": "波莱莫斯",
    "Massage Energy": "灰岭能源", "Astridge": "灰岭能源",
    "Ashridge Energies": "灰岭能源",
    "Harmway": "哈莫威医疗中心", "Harmway Medical Center": "哈莫威医疗中心",
    "Kolinch": "柯林奇", "Colinch": "柯林奇",
    "Blake Bloom": "黑花",
    "Moby Jr.": "小莫比", "Moby Jr": "小莫比", "Moa Jun": "小莫比",
    "Moa Jr.": "小莫比", "Moa Jr": "小莫比",
    "Goldrunner": "淘金客", "Goldrunners": "淘金客",
    "Gold Runner": "淘金客", "Gold Runners": "淘金客",
    "Carda": "卡提希娅",
    "Grand Blue": "《碧蓝之海》",
    "bolatro": "《小丑牌》", "Balatro": "《小丑牌》",
    "310 to Yuma": "《决战犹马镇》",
    "Rooko": "洛可可",
    "MIB": "《黑衣人》",
    "Xenolade Chronicles": "《异神剑》",
    "boomie zooi": "爆爆飞弹犬", "boommy zooi": "爆爆飞弹犬",
    "Moo Scorch Punch": "哞哞灼热潘趣酒",
    # --- 2026-12-25 明日方舟《午夜钟敲十三下》作曲家 reaction 三校回灌 ---
    #   官方依据：塞壬唱片 EP《午夜钟敲十三下》（Thirteen Strikes at Midnight，2026-12-02，PRTS）；
    #   制作人员：歌手 ゆっち（牧野由依）、作词 そうちょう、作曲/编曲 永島光(INSPION)、监制/制作人/母带 MSR Studio；
    #   干员 Morpheus 官方简中=莫菲丝；Arknights=《明日方舟》；Everything Fantasy / Corey 保留拉丁原名。
    #   只收整串唯一错形；曲名/署名/服务器口径等歧义写法走 CONTEXT_MAP 英文参考行锚定，逐句终稿走 --akthirteen 侧车。
    "方舟骑士": "《明日方舟》",
    # --- 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction 三校回灌 ---
    #   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045）；
    #   3.1「赠予雪中的你」（news/detail/4211，罗伊冰原·冰原运输港）；4.0 战斗活动「铠影跃升」。
    #   只收整串唯一错形；拉区/内鬼/空气囊/心月狐/机甲战衣/洛瑟菈 等可能合法出现的词走 CONTEXT_MAP。
    "克罗莫斯": "普罗米厄",
    "克罗默斯": "普罗米厄",
    "应许熔炉": "普罗米厄熔炉",
    "歼灭模式": "爆裂模式",
    "Airphere": "空泡",
    "小古鲁斯": "小沧龙",
    "霜地中转港": "冰原运输港",
    "机甲战衣 Prime": "「铠影跃升」",
    "Weline": "飞讯",
    "Kynch": "柯林奇",
    "谢谢突袭": "谢谢你送我",
    # --- 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction 三校回灌 ---
    #   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045）；
    #   3.1「赠予雪中的你」（news/detail/4211，罗伊冰原·冰原运输港）。
    #   只收本片整串唯一的错形；壳币/芒州/安娜斯塔/劳拉·贝尔/联邦诸城/MuMu 等可能在其他语境
    #   合法出现，改走 CONTEXT_MAP 英文参考行锚定（禁裸键）；逐句终稿走 --wuwa40yehaw 3244 条侧车。
    "普雷万蒂斯": "普罗文塔斯",
    "普雷万提斯": "普罗文塔斯",
    "拉拉贝尔": "拉比卢",
    "科林奇": "柯林奇",
    "科林联合": "柯林奇联合",
    "哈纳威": "哈莫威",
    "萨托里乌斯": "沙多里斯",
    "无法无天区": "无法地带",
    "洛什密斯": "洛施密特",
    "拱泉水道": "穹泉水道",
    "侍从菲比": "见习教士菲比",
    "逆黑石": "逆相黑石",
    "反相黑石": "逆相黑石",
    "MuMu 灼热潘趣": "哞哞灼热潘趣酒",

    # --- 2026-12-26 鸣潮 4.0 主线第 2 部分 Reaction《I CRIED... REALLY HARD》三校回灌 ---
    #   官中口径（4.0「归于暮乡的旧痂」版本内容说明 / 瑝览类书官方剧情文本）：无法地带·原爆点·鹰派·鸽派·
    #   浮士德拍卖行·法尔科·普罗维亚·普罗梅斯坩埚·嗜血症·瑝珑·捕梦者·梦魇残象·共鸣拷贝·阿德米托炮。
    #   只收本片整串唯一的错形；零点/法外之地/鹰队/白鸽 等泛词走 CONTEXT_MAP 英文锚定、禁裸键。
    #   普罗文塔斯/普罗米厄熔炉 与旧片共识冲突，不改旧表；本片改判见 --wuwa40cried 侧车。
    "弘公": "瑝珑",
    "捕梦人": "捕梦者",
    "嗜血综合征": "嗜血症",
    "法洛尔": "法尔科",
    "瓦尔科尔": "法尔科",
    "阿德米特大炮": "阿德米托炮",
    "Nightmare 残象": "梦魇残象",
    # --- 2026-12-31 学习库 confirmed 迁移（subtitle_learned_kb.json，348 条） ---
    " Fraidus ": " 残星会 ",
    " 你知道这是哨兵圣所": " 你知道这是岁主万相神宫",
    " 和未来的 Gingjo。它": " 和未来的 今州。它",
    " 怎么了？守望者来来去去。还": " 怎么了？守岸人来来去去。还",
    " 最好先看看游泳管理员": " 最好先看看锁暝州监",
    " 的演讲，如": " 的登场中，如",
    "3.7 传说揭晓": "3.7 的剧情揭晓",
    "> 他是一名天鹅监狱守卫": "> 他是一名玄方监狱守卫",
    ">> 仲裁员,": ">> 御者，",
    ">> 共振时刻": ">> 共鸣一刻",
    ">> 哪怕提供十分之一也是": ">> 哪怕只让出一也是",
    ">> 圆形": ">> 木禺",
    ">> 山房控股会发生什么？": ">> 玄方城会发生什么？",
    ">> 希望这会有所帮助": ">> 希望这能帮助",
    ">> 我有这个。": ">> 我，跟着我。",
    ">> 是时候吸取教训了": ">> 看来今天必须好好教训了",
    ">> 稍后见": ">> 回头见",
    ">> 菲萨拉斯的首领是否把我": ">> 菲萨烈家主是否把我",
    ">> 青沙罗孚，谢天谢地": ">> 清宵漂泊者，谢天谢地",
    "AK": "明日方舟",
    "Arc Knights": "明日方舟",
    "Arkn 光": "明日方舟",
    "Bungae 星铁道": "《崩坏：星穹铁道》",
    "Epic Seven": "《第七史诗》",
    "Eversoul": "《永恒灵魂》",
    "Flur Deise": "芙露德莉斯",
    "Impact Third": "崩坏3",
    "Kuro": "库洛",
    "Lady Shin": "心月狐女士",
    "Lady Shin's": "心月狐女士的",
    "Mecca": "机甲",
    "Mememento": "《MementoMori》",
    "Monster Siren Records": "塞壬唱片",
    "Mu Yu’s chaos": "木禺的动乱",
    "Nvidia": "娜波摩",
    "Shin Lady": "心月狐女士",
    "Shwungfang 握住了这位": "玄方城 握住了这位",
    "TD": "残象",
    "Yum Yum": "NyamNyam",
    "[喘气]": "[倒吸一口气]",
    "[笑]": "[笑声]",
    "for Xuan Feng, Ming Chao,": "利于玄方、梦州，",
    "in Xuan Feng,": "留在玄方，",
    "tacet": "残象",
    "“呜哇tap o ”": "“Wuwa Tap o ”",
    "。哦，保重，珍多": "。哦，保重，Jinzhou",
    "《Sigilum》": "辛吉勒姆",
    "《崩溃》": "《崩坏3》",
    "《崩溃：星穹铁道》": "《崩坏：星穹铁道》",
    "《风暴》": "《鸣潮》",
    "一个。  这有点暗示": "一个。  这多少暗示",
    "一个片段": "一缕分形——",
    "一切都在等待着您": "一切。",
    "一直都在那里": "一直都在，",
    "上线": "直播",
    "下。  和往常一样": "下。  和往，",
    "不意味着我们不能重塑": "不代表我们不能重塑",
    "不战而屈人之兵": "不战而降。",
    "不锈钢": "白铁",
    "与苏的道路相似": "与溯",
    "个人面具": "Persona",
    "为什么它不属于任何人": "为什么它非任何人",
    "为什么艾比艾比有令人讨厌的": "为什么阿布阿布有令人讨厌的",
    "主角类型": "主角简直",
    "主题": "动机",
    "丽娜西塔": "黎那汐塔",
    "乌玛·武藏": "《赛马娘》",
    "乌玛·穆苏梅": "《赛马娘》",
    "九重葛": "《Bougainvillea》",
    "了明祖和": "鸣潮的",
    "人们，这将打开一个": "人们，这会开一个",
    "人民的欢乐": "人民的喜悦，",
    "仍然缺乏冷静和优雅": "还是不够稳重，不够优雅",
    "从不欣赏": "从未正视",
    "从阴影中发起攻击": "从阴影中出击",
    "他们已经设法": "他们已经成功",
    "他们打算这样做。": "就这么定了。",
    "以下。  和往常": "吧。  和往常",
    "以前一样。我会处理的": "以前一样。我。",
    "以及相关性如何": "又多么",
    "以太喷泉": "《深空之眼》",
    "以太盖舍": "《深空之眼》",
    "以想象星桥和": "以想象清宵和",
    "们都没有见过Shin Lady的真实面目": "们都没有见过心月狐女士的真实面目",
    "仲裁员": "御者",
    "仲裁者": "御者",
    "休斯": "绯雪",
    "优雅。无论供应什么": "优雅。无论端上来什么",
    "作为借口": "作为你",
    "你不过是海浪上的泡沫": "只配成为浪上的泡沫",
    "你必须毫不退缩地吞咽": "你都得面不退缩地吞咽",
    "你必须毫不退缩地吞咽下": "你必须毫不改色地吞咽下",
    "你面临的挑战": "你在",
    "使强硬": "做出艰难的",
    "使用仲裁者": "御者",
    "保持士气高昂": "保持士气，哪怕",
    "光明之翼与你同在。 ": "Lightful Wings与你同在。 ",
    "光泽": "心月狐",
    "光辉": "心月狐",
    "兰贾": "漂泊者",
    "共鸣瞬间": "共鸣一刻。",
    "关于申和什么的故事": "关于心、以及",
    "关于申的故事": "知道你们对心的故事",
    "其他人可能会经历什么感觉": "其他人可能会到",
    "决任何问题，而 Shin 就是": "决任何问题，心只是",
    "决定，类似于如何": "决定，那种感受",
    "出生": "吧",
    "制作安装": "载具",
    "制造新": "让心",
    "剪掉它": "轻轻一切。",
    "单的选择。 那是": "单的选择。 这",
    "单芳": "玄方城",
    "卡米尔": "椿",
    "卫报的片段": "或分形。",
    "卫报，而苏": "情感面；而苏",
    "即使在这些之下": "即使在这种",
    "只是采取": "在走",
    "可以想象星桥和": "能想象星桥和",
    "史诗七": "《第七史诗》",
    "各样的圣地了。": "机甲",
    "同步者": "适格者",
    "呼啸之波": "鸣潮",
    "命运大令": "《Fate/Grand Order》",
    "命运大师": "《Fate/Grand Order》",
    "哭到这为止": "哭了多少",
    "善静": "璇情",
    "嘻。  但这，在": "嘻。  但这反",
    "噱头": "机关",
    "困在你的": "困于",
    "圣地": "机甲",
    "圣殿": "万相神宫",
    "在哪些方面有一些相似之处": "她们所领悟的",
    "在模拟器连接中。我处理": "在梦枢天罗中。我处理",
    "在餐桌上，沉默": "在餐时，沉默",
    "塔西佗的不和，但你": "席卷，但你",
    "大秩序": "《Fate/Grand Order》",
    "大约。  故": "在身边。  故",
    "天鹅": "玄方",
    "天鹅坊": "玄方城",
    "她就是那个申": "她就是，心",
    "她说她是Mongjjo的总管": "她说她是梦州的总管",
    "好吧，用言语来说，": "当然是用言语来说，",
    "好好取样": "去仔细地品尝吧。",
    "如果你播放": "展示",
    "如果是这样，": "那么",
    "字符": "角色",
    "它可以成为。  ": "引人共鸣。  ",
    "守安人": "守岸人",
    "实施它。": "探索",
    "对的热情和热爱": "对的热情与爱",
    "对自己很严厉。  原": "太过严厉。  原",
    "寻深​​渊的深处": "寻深​​渊的底部，",
    "就像主角一样": "就像我们扮演的",
    "就像麦加": "机甲",
    "尽了最大的努力": "尽全力",
    "山光辉。下次登山之": "山心月狐。下次登山之",
    "山城会": "残星会",
    "山房控股": "玄方城",
    "山茶花": "椿",
    "并感谢Kuro 的帮助": "并感谢库洛",
    "并把它布置好。": "设定",
    "并让我们充分": "并让我们牢牢",
    "并远离tacet不和谐": "并远离残象不和谐",
    "幻想之塔": "《幻塔》",
    "幻想远塔": "《幻塔》",
    "序幕。  如果其": "梦。  如果其",
    "弗洛罗": "弗洛洛",
    "弧线我会记得": "结局，我会记得",
    "彻底溶解": "彻底消融殆尽。",
    "心月狐的一部分": "罪的一部分",
    "心照不宣": "残象",
    "总是想知道": "一直想知道",
    "总经理": "制作人",
    "总统": "校长",
    "总统露西拉，": "校长洛瑟菈，",
    "恐怕我们必须解决这个问题": "恐怕还得再好好努力一下。",
    "恶心": "帅",
    "悲伤、悲伤和代价": "悲伤、哀恸与代价",
    "懂得道德": "理解了寓意：",
    "我也诊断了": "真的",
    "我以为申是": "我以为心",
    "我们描绘的": "主角一样。",
    "我们看到了最后一个": "我们看到上一个",
    "我们自己的假设": "我们自己的猜测。",
    "我听到警官蜂拥而至[音乐]": "我听到锁暝州监[音乐]",
    "我很高兴听到": "我很乐意听到",
    "我来处理": "我来。",
    "战争部": "军策府",
    "所提升": "强化",
    "找出申的原因": "去弄清为什么心",
    "抗的浪潮": "抗之潮",
    "拉海·罗伊": "拉海洛",
    "探寻大海的心脏": "妄图揣摩幽海的心脏",
    "提供什么，都必须吞下去": "提供什么，都得",
    "提供十分之一也是很棒的": "提供十分之一成，",
    "播送。  这只": "哭出来。  这只",
    "斯特拉·佐拉": "《星塔旅人》",
    "斯特拉·索拉": "《星塔旅人》",
    "斯特拉拉": "《星塔旅人》",
    "新社的": "是心认为",
    "施万芳": "玄方城",
    "日行": "绯雪",
    "旧的方式现在已经远远落后于你了": "旧时代早就过去了",
    "明乔": "鸣潮",
    "明亮和": "吧，",
    "明祖游戏": "《鸣潮》",
    "星桥讲述时的感受": "就像清宵告诉",
    "是 Fraidus ": "是 残星会 ",
    "是时候吸取教训了": "是时候吸取教教你。",
    "是明朝": "鸣潮",
    "晋士": "今汐",
    "更精确。 这么说": "更精确。 告诉她",
    "有多种方法可以选择": "有办法可以选择",
    "有提升": "强化",
    "有道理的地": "以及理的地",
    "有道理的地区": "有道理性。",
    "木偶": "机傀",
    "未来。 和信": "未来。 而心",
    "末日已经来": "终结已经来",
    "杨杨": "秧秧",
    "林巴斯": "《边狱公司》",
    "柜台": "《异界事务所》",
    "标题。  当": "这个头衔。  当",
    "检查一": "确认一",
    "模拟器连接": "梦枢天罗",
    "正如辛也不得": "心也不得",
    "残相": "残象",
    "永魂": "《永恒灵魂》",
    "汽车": "机",
    "汽车傀": "机傀",
    "沿岸": "》",
    "泰然自若": ">> 从容咽下。",
    "游戏造就了我们": "游戏再一次让我们",
    "游泳管理员": "锁暝州监",
    "游者。  她做了": "游者。  她犯",
    "满的": "全部",
    "漫游者": "漂泊者",
    "漫游者。  她做": "漂泊者。  她做",
    "爱。  那么，让我": "爱上的角色身上",
    "爱米丝": "爱弥斯",
    "爱米斯": "爱弥斯",
    "爱过": "太喜欢",
    "玄邦道": "玄方城",
    "珍多": "Jinzhou",
    "瓦阿": "鸣潮",
    "甚至Solaris": "甚至索拉里斯。",
    "画作": "立绘",
    "留下来的勇气": "有勇气",
    "疾病的反面": "《异界事务所》",
    "瘴气开始在芒果身上蔓延": "瘴气开始在梦州身上蔓延",
    "的让步。请务": "的诚意。请务",
    "盛宴": "会",
    "直至解职": "直到卸下职",
    "真正的守护者做出了决定": "真正的岁主",
    "真正的幸福少女": "真正的圣女",
    "知道你的想法": "做到了这点。 那么，让我",
    "知道我有多少次": "数不清自己",
    "碎主": "岁主",
    "碎门": "隧门",
    "神峰要塞": "玄方城",
    "神灵": "玄翎雀",
    "神灵，告诉大家平": "玄翎雀，告诉大家平",
    "神风": "玄方城",
    "福克斯": "狐狸",
    "离纳西塔": "黎那汐塔",
    "素田": "少前",
    "绝望。  库罗再一次": "绝望。  库洛",
    "维德娜": "达妮娅",
    "耐克": "妮姬",
    "自动": "机",
    "自动傀": "机傀",
    "至于变得非常复杂": "展示",
    "至尊青煞可召唤无数": "至尊清宵可召唤无数",
    "至申": "向心道歉，",
    "舒心的替身": "舒心，",
    "舒欣看起来像一个": "舒欣看起来是个",
    "艾克索尔": "隧者",
    "艾比": "阿布",
    "艾比艾比": "阿布阿布",
    "艾瑟·盖瑟": "《深空之眼》",
    "艾米丝": "爱弥斯",
    "艾米斯": "爱弥斯",
    "芒果": "梦州",
    "花瓶画": "立绘",
    "苏欣": "溯心",
    "荷鲁斯说你好": "荷露丝说你好",
    "蒙乔": "梦州",
    "蒙乔想要": "梦州想要",
    "蒙戈": "梦州",
    "蒙朱": "梦州",
    "蒙珠": "梦州",
    "蓝色善意": "《蔚蓝档案》",
    "蓝色档案": "《蔚蓝档案》",
    "蜂群": "锁暝",
    "被策略不和谐所蹂躏，但没": "被残象所蹂躏，但没",
    "被认为是一个梦想": "在序章看似遥不可及的",
    "观点。  ": "次。  ",
    "觉你正在做": "觉得自己没在做",
    "警官蜂拥而至": "锁暝州监",
    "认为她应该是": "认为的样子。",
    "训练她和Shin": "训练她，心",
    "证明如何": "证明了",
    "试图成为像": "试图效仿",
    "诡计": "《Trickcal》",
    "谁支持她": "与她",
    "谢你的分享，斯瓦明": "谢你的分享，锁暝",
    "谢谢你，明乔亚": "谢谢你，鸣潮亚",
    "贤芳": "玄方",
    "贤芳城": "玄方城",
    "转身，困住了她": "而困住了她",
    "较弱的副本，但这就是": "较弱的复制品，但这就是",
    "辛，你们都": "辛，你无非是",
    "达尼亚": "达妮娅",
    "还是相信她": "仍然相信她",
    "这不仅仅是": "光",
    "这个角色赋予了她": "这个角色压在她",
    "这样做与许多": "在许多",
    "这次？管理者": "这次？州监",
    "迪娜": "达妮娅",
    "逃避他的角色": "逃避自身职责",
    "选择了一个。  这有点": "选中者。  这有点",
    "邂逅一些与禁所实际有关的记忆": "邂逅一些与禁锁十契有关的记忆",
    "那就更好了": "做决断，会更好了",
    "那就更好了,": "那就更好，",
    "醒中": "朝",
    "醒着的": "朝",
    "醒着的月": "朝月",
    "里就够了": "吧",
    "阿兹罗·普罗米利亚": "《蓝色星原：旅谣》",
    "阿内斯": "明日方舟",
    "阿尔托": "秋水",
    "阿拉斯加": "明日方舟",
    "阿朱拉·普罗米": "《蓝色星原：旅谣》",
    "阿比特": "御者",
    "阿莎拉": "苇原",
    "障碍。  这使得": "障碍。  这让",
    "露西尔": "洛瑟菈",
    "青煞": "清宵",
    "非常关心她": "深深牵挂着她",
    "高罗伊": "拉海洛",
    "麦加应": "机甲",
    "黑户": "库洛",
    "黑江": "库洛",
    "문명의 상자": "文明之匣",
    "，并感谢 K": "也感谢 K",
    "，用言语来说，是": "，用言语来说得",
    "，罗弗": "，漂泊者。",
    "，至少当时的山城会是这样": "，至少当时的残星会是这样",
}


# 保留英文不译的专名（仅提示，不替换）
KEEP_EN = {"Crywolf", "Among Us"}
# ↑ Crywolf＝曲师名（终末地「向渊行」OST credit），Among Us＝游戏本名，均无官方中文。
#   ⚠ Saving Light **2026-11-07 移出本集合**：官方中文名《致新世界》（萌娘百科
#   《Saving Light（致新世界）》+ QQ音乐/酷我「致新世界 Saving Light」+ 官方 OST 上架公告），
#   music.py `_MUSIC_WW` 早已登记 `致新世界（Saving Light）`；2026-11-02 那句"官方题名保留英文"
#   只看了官方英文视频标题，是把**英文名**当成"无中文名"，已由 CONTEXT_MAP 同名锚定纠正。
#   注意本集合仅作知识登记，引擎不据此改写。


# 上下文相关替换：仅当 参考行 命中该英文正则时才把中文里的错误形式替换掉（仅双语模式）
# 2026-10-20 3.7 后日谈：Schwanqing/Swan Ching 的英文锚点（旧规则目标曾误沉淀为「玄方清」）
_XQ_RX = r"\bSchwanqing\b|\bSchwan\s*Ching\b|\bSwan\s*Ching\b|\bSchwan\s*ching\b|\bSwanching\b"

CONTEXT_MAP = [
    # (英文正则, 仅当英文行匹配时才把中文里的某错误形式替换为正确形式)
    # --- 2026-11-28 Genshin vs Wuwa 论战片二校：notoriety / ASR drawing 语义纠偏 ---
    # 「名声」可褒可贬，notoriety 必为贬义（本片 #35 讲米哈游靠竞争才成长）；只挂英文锚、禁裸键。
    (r"\bnotoriety\b", "名声", "恶名"),
    # 英语 ASR 把 growing 听成 drawing（#38 "didn't really do much drawing"），原译「作为」偏离；
    # 锁定整句锚（下句 grew 构成对照），避免误伤正常的「画画」义。
    (r"\bdidn't really do much drawing\b", "没有太多作为", "没有太多成长"),
    # --- 2026-11-11 鸣潮 3.8 莉莉 PV《忘记恐惧》reaction 二校：Dr. Lily 官方中配=莉莉医生 ---
    # 谷翻把 Dr. Lily 译「莉莉博士」，官方中配 PV（B 站 BV1VmW46bEfC p1，large-v3 中文 ASR）实为「莉莉医生」；
    # 「莉莉博士」含 canonical「莉莉」，不能走 Entity ctx（会归到莉莉），故用 CONTEXT_MAP 指定正确形。
    (r"\bDr\.?\s+Lily\b", "莉莉博士", "莉莉医生"),
    # --- 2026-11-12 鸣潮 3.8 莉莉 PV 韩语反应片二校：谚文锚定官方定名 ---
    # 英文锚（Dr. Lily）命不中韩语参考行；同一组错形再挂 릴리/릴님 锚。
    (r"\bDr\.?\s+Lily\b", "莉尔医生", "莉莉医生"),
    (r"\bDr\.?\s+Lily\b", "莉莉·韩博士", "莉莉医生"),
    (r"릴리|릴님", "莉莉博士", "莉莉医生"),
    (r"릴리|릴님", "莉尔医生", "莉莉医生"),
    (r"릴리|릴님", "莉莉·韩博士", "莉莉医生"),
    # 연방/공방/전선/정신적 외상：只做韩语参考行锚定，禁裸键（英联邦/联合会/车间 是正常中文词）。
    (r"연방", "英联邦", "联邦"),
    (r"연방", "联合会", "联邦"),
    (r"연방", "为联邦城工作", "为联邦城服务"),
    (r"공방", "车间", "工坊"),
    (r"전선", "线化", "前线"),
    (r"전선", "电汇", "前线"),
    (r"정신적\s*외상|향수\s*치료", "心理创伤", "精神创伤"),
    # --- 2026-11-13 鸣潮 3.8 莉莉 reaction 片 r3：官中台词与音乐/政体名词 ---
    # 只做英文参考行锚定：联邦城市/邦联城市 是正常中文搭配，老郎 也可能指老人，禁止裸键。
    (r"\b(?:Federated|Confederated)\s+Cities?\b", "联邦城市", "联邦城"),
    (r"\b(?:Federated|Confederated)\s+Cities?\b", "邦联城市", "联邦城"),
    (r"\b(?:Federated|Confederated)\s+Cities?\b", "联邦市", "联邦城"),
    (r"\b(?:Auld|Old)\s+Lang\s*Syne\b|\bOld\s+Langzyine\b", "老郎", "《友谊地久天长》"),
    (r"\b(?:Auld|Old)\s+Lang\s*Syne\b|\bOld\s+Langzyine\b", "老郎金", "《友谊地久天长》"),
    (r"\b(?:Auld|Old)\s+Lang\s*Syne\b|\bOld\s+Langzyine\b", "郎金", "《友谊地久天长》"),
    (r"\bAmazing\s+Grace\b", "惊人的优雅", "《奇异恩典》"),
    (r"\bAmazing\s+Grace\b", "惊人的恩典", "《奇异恩典》"),
    # --- 2026-11-13 선약 방송국 EP3.8 韩语反应片（bi）：发声标注统一，微软译法漂移 ---
    # [콧방귀]（哼鼻声）本片误译 [哼哼屁声]/[哼哼声]/[嗤之以鼻]；只挂韩语锚、禁裸键。
    # 不收 [웃음] 的「（笑）」：「（笑声）」含该子串，逐键 replace 会产出「[笑声]声」残字，
    # 该形（本片 cue46 落叶（笑））走 sidecar 覆盖，不入 CONTEXT_MAP。
    (r"\[콧방귀\]", "[哼哼屁声]", "[哼声]"),
    (r"\[콧방귀\]", "[哼哼声]", "[哼声]"),
    (r"\[콧방귀\]", "[嗤之以鼻]", "[哼声]"),
    # --- 2026-11-01 How Did You Join Arknights or Endfield?（英文原声+微软翻译，3700 cue）---
    # niche/segment 被微软翻译直译成「细分市场/市场细分」（本片 #1372/#1373/#1374/#2326/#2796/#3395）。
    # 「细分市场」是正常中文商业词，禁止作裸键，只在英文确有 niche/segment 时纠正。
    (r"\bniches?\b|\bsegment of the industry\b", "细分市场", "小众领域"),
    (r"\bniches?\b|\bsegment of the industry\b", "市场细分", "小众领域"),
    # --- 2026-10-27 Kiri Ahri 鸣潮演唱会/3.3 片二次校准沉淀 ---
    # Somnoire 类英文锚定：本片谷翻把 somnoir 译成「睡眠」，只在英文行命中时纠正。
    # 2026-10-30 修正目标：Somnoire=心之集域（官方译名对照），不是「索诺拉」。
    (r"\bSomnoire\b|\bSom\s*Noir\b|\bSomnoir\b|\bSomnir\b", "睡眠", "心之集域"),
    (r"\bSomnoire\b|\bSom\s*Noir\b|\bSomnoir\b|\bSomnir\b", "索姆尼尔", "心之集域"),
    # gacha/gotcha ASR 被谷翻成「抓包」；只在英文行命中时纠正。
    (r"\bgot?cha\b|\bgacha\b", "抓包", "抽卡"),
    # coffee addict 被谷翻成「复制者」；只在英文行命中时纠正。
    (r"\bcoffee addict\b", "复制者", "咖啡成瘾者"),
    # --- 2026-11-28 Cartethyia 二校：本片谷翻中文错形（英文参考行锚定）---
    (r"\bunison\s+teams?\b", "统一团队", "同奏队"),
    (r"\bunison\s+teams?\b", "集谐队", "同奏队"),
    (r"\b(?:toon|Tune)\s+Strain\b", "香椿应变", "集谐"),
    (r"\b(?:toon|Tune)\s+Strain\b", "谐度应变", "集谐"),
    (r"\b(?:toon|Tune)\s+Strain\b", "谐度破坏", "集谐"),
    (r"\bTyuki\b|\bHiyuki\b", "秋琪", "绯雪"),
    # 专名常见音译错形（英文行锚定，避免裸键误伤）。
    (r"\bLumi\b", "卢米", "露米"),
    (r"\bElucia\b", "埃露西娅", "埃露西亚"),
    (r"\bElucia\b", "埃卢西亚", "埃露西亚"),
    (r"\bSqueaky\b", "斯奎基", "吱吱"),
    (r"\bAbora\b", "阿波拉", "阿博拉"),
    (r"\bScar\b", "疤痕", "伤痕"),
    # --- 2026-10-25 《How Did You Join Arknights or Endfield?》二校 ---
    (r"\bAK\b", "阿拉斯加", "明日方舟"),
    (r"\bAK\b", "阿拉斯加州", "明日方舟"),
    (r"\bAen\b|\bAken\b", "艾恩", "秋栗"),
    (r"\bAen\b|\bAken\b", "阿肯", "秋栗"),
    (r"\bAen\b|\bAken\b", "Aen", "秋栗"),
    (r"\bAen\b|\bAken\b", "Aken", "秋栗"),
    (r"\bZezy\b", "ZZ", "绝区零"),
    (r"\bZezy\b", "Zezy", "绝区零"),
    # 2026-10-24 《致予新世界》二校：Mourn 是英文普通词，必须靠参考行锚定，
    # 才能安全落到角色莫宁（Mornye）；裸键「哀悼/Mor」不入扁平表。
    (r"\bMourn\b", "《Mourn》", "《莫宁》"),
    (r"\bMourn\b", "哀悼歌", "莫宁的歌"),
    (r"\bMourn\b", "Mor 的歌", "莫宁的歌"),
    (r"\bDena\n?Denia\n?Denu\b", None, None),  # 占位示例，无实际用途
    # --- 2026-10-22 Gacha Games Have A Villain Problem 二校（官方名）---
    # 李恒->雷横 已由 ENTITIES 的无条件变体覆盖，不再重复 context 规则。
    (r"\bLogos\b", "Logos", "来古士"),           # #974/#978/#992 星铁翁法罗斯管理员（ASR 作 Logos）
    (r"\bNous\b", "诺斯", "博识尊"),             # #957 智识星神 Nous
    # --- 2026-08-29 鸣潮 3.6 片源：需参考行佐证的替换 ---
    (r"\bSentinel\b", "哨兵", "岁主"),           # Sentinel 官方译名 岁主
    (r"\bSentinel\b", "月狐岁主心", "岁主心月狐"),  # 语序调整（须在 哨兵->岁主 之后）
    (r"\bSentinel\b", "守望者", "岁主"),           # 2026-11-18：本片 #257 谷翻作「守望者」
    (r"\bGusto\b", "古斯托", "奥古斯塔"),          # Gusto=Augusta 昵称（本片 #2582/#2587）
    # ── 2026-11-07 收紧 Sushi 锚（实测：本片 cue51/60/69/164/166 五处真食物寿司被误改成「穗穗」）──
    #   原锚 (r"\bSushi\b","寿司","穗穗") 只看「参考行出现 Sushi」，无法区分
    #   ① 鸣潮共鸣者穗穗(Suisui) 的 ASR 形 ② 直播里真·寿司（food）。
    #   本片实证 5 处真食物寿司：c51「>> sushi.」（**参考行只有孤词，无任何食物词可锚**）、
    #   c60「while I indulge in my sushi.」、c69「Man, sushi is a great invention.」、
    #   c164「in love with my sushi.」、c166「that was um a bowl of sushi.」——
    #   说明「靠 EXCLUDE 负例回滚」对 c51 **根本无效**（无词可匹配），
    #   故锚本身必须收紧：改为**双 lookahead**，要求同参考行另见养成/游戏语境词才认定是穗穗。
    #   负例词表（EXCLUDE_CONTEXT["寿司"]）同步扩为第二道防线（享受/器皿/发明/热恋/购买语境）。
    #   官方依据：库洛官网 mc.kurogames.com/main/news/detail/3638「穗穗 SUISUI」为官方名，
    #   本条只保证「ASR 把 Suisui 听成 Sushi」时仍能归正，不动真食物语义。
    (r"(?=.*\bSushi\b)(?=.*\b(?:wuthering|resonator|suisui|gacha|pull(?:ing|s|ed)?|banner|rover|echo|tacet|sentinel|cartethyia|calcharo|chixia|shorekeeper|phrolova|xiagl|concerto|artifacts?|account|server|patch|version|character(?:s)?)\b)",
     "寿司", "穗穗"),
    (r"\bYang\b", "杨和", "秧秧和"),             # Yang=Yangyang 秧秧
    (r"\bYanging\b", "阳绫", "秧秧"),
    (r"\bMirage\b", "幻界", "蜃境"),             # Mirage realm 官方名 蜃境
    (r"\bMirage\b", "幻境", "蜃境"),
    (r"\bSheen\b", "辛", "心月狐"),              # 月狐 Sheen=心月狐，"辛"作名字译官方全名
    (r"\bSheen\b", "光泽", "心月狐"),            # sheen 被按本意误译
    (r"\bTacit\b", "心照不宣", "残象"),          # Tacit=Tacet Discord 误听（沿 泰莎->残象 先例）
    (r"[Cc]entric", "中心笼", "咎笼"),           # centric cage=Censure 系 咎笼
    (r"[Cc]entric", "中心法院", "咎庭"),         # centric court=Censure Court 咎庭
    (r"\bSchwan Paragon\b", "天鹅典范", "玄Paragon"),  # Schwan=Xuan，须先于"典范"
    (r"\bParagon\b", "帕拉贡沙", "Paragon"),
    (r"\bParagon\b", "帕拉贡", "Paragon"),
    (r"\bParagon\b", "百丽宫", "Paragon"),
    (r"\bParagon\b", "典范", "Paragon"),         # Xuan Paragon 称号保留英文
    (r"\bParagon\b", "至尊者", "Paragon"),
    (r"\bChing\w*", "青沙", "清宵"),             # \b 防 watching 误命中
    (r"\bChing\w*", "青晓", "清宵"),
    (r"\bChing\w*", "清晓", "清宵"),
    (r"\bChing\w*", "清秀秀", "清宵"),
    (r"\bChing\w*", "清秀", "清宵"),
    (r"\bChing\w*", "青茶", "清宵"),
    (r"\bChing\w*", "青查", "清宵"),
    (r"\bChing\w*", "肖晴", "清宵"),
    (r"\bChing\w*", "焦伟杰", "清宵"),
    (r"\bChing\w*", "清修", "清宵"),             # Chingsho（清修亦为普通词，故须参考行佐证）
    (r"\bChing\.$", ">> 清.", ">> 清宵。"),
    (r"\bMuyu\b", "木鱼", "木禺"),               # 反派 Muyu 官方名 木禺（防误伤普通"木鱼"）
    (r"\bTacit\b", "Tacit", "残象"),             # 中文行残留英文 Tacit -> 残象
    (r"\bSentinels\b", "哨兵", "岁主"),          # Sentinel 复数形式
    # --- 2026-09-01 同一鸣潮片源二次精修 补充（带英文佐证，防误伤普通词） ---
    (r"\bFodian\b|\bFedian\b", "佛殿", "鸣式"),   # Fodian/Fedian = Threnodian 变体，仅英文佐证时改
    # 爱弥斯：片源英文原形为完整人名 Imeth/Immeth/Ameth（勿用裸 \bmeth\b——
    #   会误伤 "cosplay meth / little eye meth / Lil Meth" 等非人名场合）
    (r"\b(?:Imeth|Immeth|Ameth)\b", "这个存在", "爱弥斯"),
    # 负向后行 (?<![Ss]hu )：Shu Shin 是溯心(Suxin)的 ASR 变体，不可把其中 Shin 当心月狐
    (r"(?<![Ss]hu )\bShin\b", "申", "心月狐"),  # Shin=Sheen 心月狐（仅英文佐证时改，防误伤"申请/申明"）
    # 2026-10-05 3.7 reaction 片：'Lady Shin'/'Shin Lady' 整词英文残留 → 心月狐女士。
    #   目标≠canonical(心月狐)，必须走 CONTEXT_MAP 三元组；长键先行于实体 ctx 的
    #   单字 'Shin'（ctx 条目在 CONTEXT_MAP 之后追加，故本条先命中、不会残留 "Lady"）。
    (r"\bLady\s+Shin'?s\b", "Lady Shin's", "心月狐女士的"),
    (r"\bLady\s+Shin\b|\bShin\s+Lady\b", "Lady Shin", "心月狐女士"),
    (r"\bLady\s+Shin\b|\bShin\s+Lady\b", "Shin Lady", "心月狐女士"),
    # --- 2026-09-04 THIS_IS_CRAZY_Hsin 二次校准：需英文佐证的常见机翻错词（可复用于抽卡 Reaction 片源）---
    (r"\bswimming\b", "游泳", "锁暝"),             # swimming 是 Suoming(锁暝) 的 ASR 误听，非"游泳"
    # 2026-10-05 3.7 reaction 片：Swarming 同为 Suoming(锁暝) ASR 误听，谷翻按 swarm 本意译成
    #   蜂群/蜂拥/群聚（锚点须同时容纳 EN 修正后的 Suoming，--fix-en 先于 ctx 执行）
    (r"\bSwarming\b|\bSuoming\b", "蜂群", "锁暝"),
    (r"\bSwarming\b|\bSuoming\b", "蜂拥", "锁暝"),
    (r"\bSwarming\b|\bSuoming\b", "群聚", "锁暝"),
    (r"\bSwaming\b|\bSuoming\b", "斯瓦明", "锁暝"),     # #4316 Suoming 音译错形（EN 同步修 Swaming）
    # 2026-10-05 3.7 reaction 片：intendant(州监) 被谷翻成"总监/工作人员"（attendant 为 ASR 漏音节形）
    (r"\b[Ii]ntendant\b|\b[Aa]ttendant\b", "总监", "州监"),
    (r"\b[Ii]ntendant\b|\b[Aa]ttendant\b", "工作人员", "州监"),
    # autopuppet(机傀) 被谷翻成"木偶/自动木偶"（鸣潮片 puppet 均指机傀，ctx 锚英文 puppet 防误伤比喻义）
    (r"\bauto[\s-]?puppets?\b|\b[Aa]utopuppets?\b|\b[Pp]uppets?\b", "自动木偶", "机傀"),
    (r"\bauto[\s-]?puppets?\b|\b[Aa]utopuppets?\b|\b[Pp]uppets?\b", "木偶", "机傀"),
    # autopet(机关宠物) 被谷翻成"自动宠物"
    (r"\b[Aa]utopets?\b", "自动宠物", "机关宠物"),
    # 2026-10-05 3.7 reaction 片：Suming(锁暝) 音译"素明"；Arbiter 官方中文即"御者"（岁主对玩家的
    #   称呼，心月狐官方台词"御者，我们终于见面了"），谷翻两处异译"裁决者"统一回御者
    (r"\bSuming\b|\bSuoming\b", "素明", "锁暝"),
    (r"\b[Aa]rbiter\b|\bAbiter\b", "裁决者", "御者"),
    # 2026-10-05 3.7 reaction 片：小狐狸搭档/呼语 Fox 被音译成"福克斯"（普通名词，应译狐狸；
    #   Moon Fox 称号组合的跨 cue 处由 subfix 整行覆盖为"月狐"）
    (r"\b[Ff]ox\b", "福克斯", "狐狸"),
    (r"\bAbiter\b|\bArbiter\b", "阿比特", "御者"),       # #2088 Abiter=Arbiter 漏音节
    (r"\bAby\b|\bAbby\b", "阿比", "阿布"),              # #5846/#5990 Aby=Abby 阿布（小狐狸搭档）
    (r"\bABBY\b", "ABBY", "阿布"),                      # 中文行大写英文残留（Abby=阿布官方伙伴"Little One"，fandom wiki+学习库 confirmed；2026-10-25 TRANSCENDO 反应片 cue206"与阿布战斗"=PV 岁主-阿布循环语境）
    (r"\bLupa\b", "Lupa", "露帕"),                      # 中文行英文残留（官方中文=露帕；JA ルパ 锚不适用英文片，补英文行锚；2026-10-25 TRANSCENDO 反应片 cue105）
    # 2026-10-05 3.7 reaction 片二次校准：
    # Shranong=Schwanfong(玄方城) ASR 形；Ministry 在梦州语境=谛天鉴（Ministry of Sentinel
    #   Affairs），谷翻按哈利波特梗译成"魔法部"；Ministry of War=军策府/兵部 不含"魔法部"不受影响
    (r"\bShranong\b|\bSchwanfong\b", "施拉农", "玄方城"),
    (r"\b[Mm]inistr(?:y|ies)\b", "魔法部", "谛天鉴"),
    # --- 2026-10-24 鸣潮 3.7 锁暝 PV「契阔」reaction 二校（英文原声 + 谷翻，165 cue）---
    #   官方依据：TapTap 官方 PV「契阔」CV 表（锁暝/蛇菰/九契）、3.7 版本说明、百度百科「锁暝」。
    #   以下错形均为通用中文词/短语，禁止裸键，全部靠英文参考行锚定。
    #   已有规则复用、不重复：Intendant->州监、Ministry->谛天鉴、苏明->锁暝、swimming/Swarming->锁暝。
    (r"\bThe warming is coming out\b", "暖化", "锁暝"),    # #1 Suoming 被听成 the warming
    (r"\bher and Shen\b", "沈", "心月狐"),                  # #13 Shen = Hsin = 心月狐
    (r"\bCycle sever\b", "循环中断", "斩断轮回"),           # #15 招式名意译
    (r"\bSix fold collapse\b", "崩溃六倍", "六重崩解"),     # #22 招式名意译
    (r"\bMetal canopy, full ambush\b", "金属遮阳篷，全面伏击", "铁伞如盖，伏击尽出"),  # #11
    (r"\bIntendant swing\b", "督导挥棒", "州监挥伞"),       # #25 Intendant=州监
    (r"\bAll alone victory\b", "孤独的胜利", "孤身取胜"),   # #100
    (r"\bscale that\b", "把它按比例来衡量", "爬上那玩意儿"),  # #88 scale=攀爬
    (r"\brelieving that day\b", "那天的缓解", "重温那一天"),  # #89 reliving 误听
    (r"\bShe's killed sensible\b", "她杀了理智的人", "她杀过岁主"),  # #65 sensible=Sentinel
    (r"\bgotcha games\b", "明白了，游戏", "抽卡游戏"),       # #109 gotcha=gacha
    # --- 2026-10-24 《Jadealy｜Suoming Trailers》二校（293 cue，英语原声 + 谷翻，bi）---
    #   官方依据：TapTap「锁暝」PV｜契阔 CV 表（锁暝/蛇菰/九契）、3.7 版本说明、
    #   萌娘百科「残星会」、官方 PV 台词「此道，孤身难行，所以……且再陪我多走一程吧。」
    #   蛇菰=Balanophora：An offer / an aphora / Offer a crawl 都是 ASR 形，**不是「巴拉纳福」**
    #   （巴拉纳福是另一形 Balanafor 的旧译）。以下错形均为通用中文/短语，禁止裸键。
    (r"\bAn offer\b", "一种从根部爬行的提议", "蛇菰，在根须间爬行"),
    (r"\ban aphora\b", "一股恐惧从根部爬行", "蛇菰在根须间爬行"),
    (r"\bOffer a crawl\b", "提供一条穿越蛇群的爬行", "蛇菰，在蛇群间爬行"),
    #   已有规则复用、不重复：Intendant->州监、swimming->锁暝、Metal canopy, full ambush->铁伞如盖。
    (r"\bMetal canopy,? full unleash\b", "金属罩全面展开", "铁伞如盖，全面展开"),
    (r"\bSeal evil (?:reign|rain)\b", "封印恶雨", "封印邪恶的统治"),
    (r"\bSeal evil (?:reign|rain)\b", "封印邪恶统治", "封印邪恶的统治"),
    (r"\bFraxus overseer\b", "残星会监督者", "残星会会监"),   # Fraxus=残星会；overseer=会监
    (r"\bthe evil Yasma\b", "邪恶的亚斯玛", "恶瘴"),          # Yasma=Evil Miasma ASR
    #   ⚠ 不沉淀：#157 Keep swimming（无官方台词，直译）、#37/38 tacet mark（本片跨 cue 拆词，
    #   走 subfix）、#145 Dendon swimming（整句特化）、#41 Thundering peace（低置信）、
    #   P word / pulling / aura farm（主播梗或有近似规则）。
    (r"\balt\b|\balult\b|\balted\b|\balsated\b", "替代音", "变身形态"),   # alt=alternate form 变身形态
    (r"\balt\b|\balult\b|\balted\b|\balsated\b", "替代项", "变身"),
    (r"\balt\b|\balult\b|\balted\b|\balsated\b", "替代品", "变身形态"),
    (r"\balt\b|\balult\b|\balted\b|\balsated\b", "替代形态", "变身形态"),
    (r"\balsated\b", "阿尔萨德", "变身"),
    # 2026-11-28 二校回灌：Her alt 被谷翻成「她的一切」；只锚英文 alt，避免误伤
    #   "everything about her"（4.0 IGN 实机 reaction #100 实证）。
    (r"\b[Hh]er\s+alt\b", "她的一切", "她的变身"),
    (r"\bpower creep\b", "力量蔓延", "强度膨胀"),   # power creep 抽卡游戏术语 强度膨胀
    (r"\bpower creep\b", "权力蠕变", "强度膨胀"),
    (r"\bpower creep\b", "动画力量", "动画强度膨胀"),
    (r"\bsick\b", "太恶心了", "太帅了"),           # sick 俚语=帅，非"恶心"
    # farming 在抽卡语境=刷本/肝，非「种田」。2026-11-01 加 crop 守卫：
    #   《How Did You Join Arknights or Endfield?》#788 英文 "to crop farming are a massive
    #   quality improvement" —— 终末地 1.6 的真实种地玩法，此处「种田」才正确，不能被吃掉。
    (r"(?<!crop )\bfarming\b", "种田", "刷本"),
    (r"(?<!crop )\bfarming\b", "务农", "刷本"),
    (r"\bpulse\b", "脉搏", "抽卡"),               # pulse=pulls 抽卡误听
    (r"\btent\b", "帐篷", "十连"),               # tent=ten(-pull) 十连误听
    # 2026-09-08 负例沉淀（Thanks La 声优讨论片）：#351 “日本人偷了你写的帐篷”
    # 参考行 Japanese stole your written tent——语境为“日本人借用/偷用中文书面文字”（tent 疑为 text 的
    # ASR 误听），与抽卡无关，勿改“十连”。抽卡话题片源才套用本条。
    (r"\b10p\b", "10点", "十连"),                # 10p=10-pull 十连
    (r"\bfried\b", "油炸", "焦头烂额"),           # fried 俚语同 cooked=焦头烂额，非"油炸"
    (r"\bmusts?\b|musles", "肌肉", "必抽"),        # musles=musts 必抽
    (r"[Tt]s?undere", "Tundere/h", "傲娇"),       # tsundere 傲娇
    (r"\boutro\b", "其他动画", "收招动画"),        # outro animation 收招动画
    (r"\bdetract\b", "减弱", "收缩"),             # detract=retract 收缩
    (r"\bto nothing\b", "无所事事", "消散"),       # to nothing 消散，非成语"无所事事"
    (r"\bto nothing\b", "什么都没有", "消散"),
    (r"\ball falls\b", "瀑布", "坠落"),           # all falls 坠落，非"瀑布"
    (r"\bsentinel health\b", "哨点", "岁主"),      # sentinel health inspector 岁主卫生督察
    (r"\bis let down\b|hair is let down", "很失望", "披散下来"),  # hair is let down 头发披散，非"失望"
    # 2026-11-13 二校回灌：Return to 必须在“废墟/墙壁”语义下才回「重归废墟」；
    #   return to your room / the room 是普通“返回房间”，负向前瞻排除（#1937 判例）。
    (r"\bReturn to\b(?!\s+(?:(?:your|the|my|his|her|their)\s+)?room\b)", "返回房间", "重归废墟"),
    (r"\bReturn to\b(?!\s+(?:(?:your|the|my|his|her|their)\s+)?room\b)", "返回所有墙壁", "重归废墟"),
    # --- 2026-09-05 This_is_the_most 片源三次校准：需英文佐证的语境替换 ---
    (r"[Ss]igil", "印记", "辛吉勒姆"),             # 印记 与"封印/seal"歧义，仅 Sigilum 语境改（官方中文 辛吉勒姆）
    (r"[Ss]triders?\b", "步行者", "隧者"),          # exor striders 被译"步行者"（官方中文 隧者）
    (r"Exoriders?\b", "驱除者", "隧者"),            # Exorider 被译"驱除者"
    (r"synchronist", "同步器", "适格者"),           # 人被译成器件；Synchronist 官方中文=适格者（隧者驾驶员，2026-09-10 修正）
    (r"synchronist", "同步员", "适格者"),           # #10944 学院明星（爱弥斯是隧者适格者；"同步员"无条件键先转中间态，此处收敛）
    (r"synchronist", "同步者", "适格者"),           # 官方中文 适格者（同参考行佐证收敛）
    (r"chosen synchronist", "被选中的同步者", "适格者"),  # #20993 chosen synchronist=适格者（整词先行）
    (r"resonators?\b", "谐振器", "共鸣者"),         # Resonator 官方译名 共鸣者
    (r"resonators?\b", "谐振腔", "共鸣者"),         # 同上（"谐振腔"变体，2026-10-04 英文原声 3.7 反应片）
    # --- 2026-09-28 ASR 断词片源（reacting to resonator showcases）：硬译残留 ---
    # "reson ator showcase" 经 EN_ASR_SPLIT_FIXES 规整后锚定；"展示柜"是正常词，须英文佐证
    (r"\bresonators? showcases?\b", "展示柜", "展示"),   # resonator showcase=共鸣者展示
    (r"reverberation", "混响", "残响"),             # reverberation 语境=残响（官方词；依 NGA/剧情“机傀附着的残响”，2026-09-08 修正）
    (r"\blament\b", "哀叹", "悲鸣"),                # the Lament 官方译名 悲鸣
    (r"\blament\b", "叹息", "悲鸣"),
    (r"asterit|astrite", "星星", "星尘"),           # Astrite 货币误译"星星"
    (r"\bethic\b", "道德怪物", "以太怪物"),         # ethic=aetheric 误听
    (r"\bethic\b", "道德水滴", "以太水滴"),
    # Nora 只在 N'avorora/N'vora/Nav'ora 等全名/近全名语境才归恩沃拉；
    #   裸 Nora 可能是主播话题、其他作品人名（本片 #1863「Nora first broke out to 1.4」
    #   是主播闲聊，不是鸣潮角色），禁止无条件映射。
    (r"\bN'avora\b|\bN'vora\b|\bNav'ora\b|\bN'avorora\b", "诺拉", "恩沃拉"),
    (r"exos swarm", "外星群体", "隧群"),           # 隧者零件分化的机器动物群（官方《寰宇人类注疏》称"隧群"）
    (r"\bexosworm\b", "外蠕虫", "虚诞虫"),          # Voidworm ASR 变体（#1554；官方声骸 虚诞虫，2026-09-10 依游民星空/英文任务名，存疑标注）
    (r"[Cc]rownless", "无冕之王", "无冠者"),        # Crownless 官方译名 无冠者
    (r"talisman", "符咒", "护身符"),                # talisman 统一为 护身符
    # --- 2026-09-05 补漏：meth=Imeth 变体 / 驱逐者 / 救主 / Astrite 官方名 ---
    (r"little eye meth", "小眼睛的方法", "小爱弥斯"),   # little Imeth（须先于裸 meth 规则）
    (r"\bLil Meth\b", "莉尔·梅斯", "小爱弥斯"),        # Lil Meth = 小爱弥斯
    (r"cosplay meth", "冰毒", "爱弥斯"),               # cosplay meth = cosplay 爱弥斯（"冰毒"为误译）
    (r"\bmeth\b", "方法", "爱弥斯"),                   # meth=Imeth 残留（"You look toward meth"被译"方法"）
    (r"Exoriders?\b", "驱逐者", "隧者"),               # Exoriders 被译"驱逐者"（#831 驱逐者的脚）
    (r"\bSavior\b", "救主", "救世主"),                  # savior 统一 救世主
    (r"asterit|astrite", "星尘", "星声"),              # Astrite 官方中文 星声（修正前条"星尘"）
    (r"asterit|astrite", "天星石", "星声"),            # Astrite 谷翻异形"天星石"（2026-10-12 演唱会反应片 #2559/2561 实测；
                                                       #   长键先于"星石"形锚定，否则咬出畸形"天星声"）
    (r"\bfigure\b", "Changi", "长离"),                 # #1868 "new Changi figure"=长离（Changli）手办；Changi 樟宜为新加坡地名，
                                                       #   仅 figure（手办）语境锚定，防误伤旅行话题（2026-10-12 二次校准）
    # --- 2026-09-08 Thanks La 声优讨论片 二次校准：ASR 变体误译（参考行佐证）---
    # #236 "the Ian" = EN(英文版) 的 ASR 误听（语境对比 English VA vs Chinese version 评分）
    (r"\bthe Ian\b", "伊恩", "英文"),
    # #277 "the man drinking" = Mandarin(普通话) 的 ASR 误听（语境：Chinese more used than Cantonese）
    (r"\bman drinking\b", "那个喝酒的人", "普通话"),
    # #335 "menrine" = Mandarin(普通话) 的 ASR 变体（中文行英文残留 -> 官方词）
    (r"\bmenrine\b", "menrine", "普通话"),
    # --- 2026-09-08 NIKKE Player Reacts to WW's BEST Story Cinematics（鸣潮三短片 Reaction）新增 ---
    (r"\bJinzhou\b", "锦州", "今州"),               # Jinzhou 官方译名 今州
    (r"\bJinzhou\b", "晋州", "今州"),
    (r"\bJinzhou\b", "金州", "今州"),               # 裸"金州"（"金州爵"已整词处理，防误伤大连金州）
    (r"\bJinshi\b", "金石", "今汐"),                # Jinshi = Jinhsi 今汐（须英文佐证防误伤"金石"）
    (r"\bWuthering\b", "呼啸山庄", "鸣潮"),          # Wuthering Waves 被误作《呼啸山庄》
    (r"\bscales?\b", "秤", "鳞片"),                  # scales（龙鳞）被误译"秤"
    # --- 2026-10-11 鸣潮音乐会反应片（This actually BROKE me）：学习库裸键治理 ---
    # ⚠ 2026-10-13 废除 (r"\bactually\b", "真的", "其实")：WuWa Exploration Quests 片
    # 实测 9+ 处误改——谷翻把 really/true 也译"真的"，锚定词形过宽（"这是真的"true
    # 被改成"这是其实"病句）。"真的→其实"是风格偏好非专名校准，永久否决，勿再收编。
    # (r"\bactually\b", "真的", "其实"),
    # --- 2026-10-11 同片二次校准（逐句核查 1415 cue；官方名依 references/鸣潮对照表、灰机/萌娘/fandom wiki）---
    (r"\bChisa\b", "千纱", "千咲"),                     # Chisa=千咲（表内已有英文键，谷翻中文形"千纱"漏校，cue75/77）
    (r"\bFroova\b", "弗鲁娃", "弗洛洛"),               # Phrolova ASR 变体（cue310，"杀NPC/撒谎"反派语境）
    (r"\bThrodian\b|\bThrenodian\b", "索德人", "鸣式"), # Threnodian 官方中文=鸣式（cue499，2.7 主线最终战）
    (r"\bThrodian\b|\bThrenodian\b", "索罗迪亚人", "鸣式"),  # 同上谷翻另一音译形（索罗迪亚=Throdian 谷翻；2026-10-25 TRANSCENDO 反应片 cue109）
    (r"\bCarla\b", "卡拉", "珂莱塔"),                   # Carlotta ASR 截断（cue168，2.0 trailer/娃娃语境）
    (r"\bcara\b", "卡拉", "卡提希娅"),                  # Cartethyia 截断（cue389，"2.0/2.x 的耶稣"=圣女救世主梗）
    (r"\bUno\b", "Uno", "尤诺"),                        # Iuno ASR 变体（cue443，与奥古斯塔日/月对比语境）
    (r"\bUnun\b", "Unun", "尤诺"),                      # 同上变体（cue444）
    (r"\bShakona\b", "Shakona", "夏空"),                # Ciaccona=夏空·托卡塔；韩国主播读"샤콘"致 ASR Shakona（cue193，EP/暮光歌词）
    (r"\bAusta\b", "澳大利亚", "奥古斯塔"),             # Augusta ASR 截断被谷翻当国名（cue700，歌手讨论）
    # 2026-11-09 二次校准补：完整拼写 Augusta 英文残留（本片 cue91/104/387，谷翻未译直接保留）。
    # 走参考行佐证（英文行含 Augusta），wrong=英文噪音"Augusta"，不建裸键，沿用奥古斯塔既有口径。
    (r"\bAugusta\b", "Augusta", "奥古斯塔"),
    (r"\bSahroy\b", "萨罗伊", "拉海洛"),                # Lahai-Roi ASR 变体（cue740 介绍）
    (r"\bLa ?Hyroi\b", "拉·希罗伊", "拉海洛"),          # 同上带点形（cue751）
    (r"\bginshi\b", "银人", "今汐"),                    # Jinhsi ASR 变体（cue1135，观众席今汐应援气球）
    (r"I miss'?s\b", "我很想念", "爱弥斯"),             # Immeth ASR 变体被谷翻当短语（cue935）
    (r"\bGata\b", "Gata", "抽卡"),                      # gacha ASR 变体谷翻未译（cue1300）
    (r"\benchor\b", "魔咒", "安可"),                    # encore ASR 变体（cue1357，返场语境）
    (r"\bKur\b", "库尔", "库洛"),                       # Kuro robots ASR 截断（cue1338，"库洛机器人集结"）
    (r"\bIris\b", "艾瑞斯", "I.R.I.S."),                # 星炬学院 AI NPC 官方名不意译（cue1124，灰机/萌娘/fandom 均用 I.R.I.S.）
    (r"\bIMTH\b|\bim{2,}ith\b", "IMTH", "爱弥斯"),      # Immeth ASR 变体英文残留（cue658）
    (r"\bIMTH\b|\bim{2,}ith\b", "Immmith", "爱弥斯"),   # 同上三重m形（cue1318）
    (r"\bImmeth\b", "伊米斯", "爱弥斯"),                # 谷翻音译与表内"爱弥斯"不一致（cue659）
    (r"\bITH\b", "ITH", "爱弥斯"),                      # Immeth 截断英文残留（cue734）
    (r"right has concluded|rite has concluded", "权利已结束", "仪式已结束"),  # right=rite 误听
    (r"\bmagistrate\b", "地方法官", "令尹"),           # 长词先行，防"地方法官"被"法官"规则拆开
    (r"\bmagistrate\b", "法官", "令尹"),               # magistrate 官方译名 令尹（今州管理者）
    (r"\bmagistrate\b", "知县", "令尹"),
    (r"\bA ?Math\b|\bAmath\b", "一道数学题", "爱弥斯"),   # A Math = Aemeath（须先于裸"数学"规则）
    (r"\bA ?Math\b|\bAmath\b", "数学", "爱弥斯"),
    (r"for this short", "现在就这么短", "就这个短片来说"),
    (r"\bshort\b", "简而言之", "这个短片里"),           # short=短片 被误译成语"简而言之"
    (r"\bframe\b", "框架", "画面"),                    # frame=画面/镜头
    (r"\btrailer\b", "拖车", "宣传片"),                # Resonator trailer 共鸣者宣传片
    (r"\bgilded\s+ball\b", "鎏金球", "玲珑球"),        # 3.7《寻心》信物官中=玲珑球（本片 #322）
    (r"\bValinafura\b", "瓦利纳弗拉", "巴利诺拉"),     # Balinaphora 的 ASR 形，官中=巴利诺拉（本片 #401）
    (r"\bNier\b", "提醒我的尼尔", "让我想起尼尔"),     # reminds me of Nier
    (r"set off", "没想到会出发", "没想到会引爆"),       # set off a volcano 引爆火山
    (r"dial back", "拨回设置", "调低设置"),             # Dial back settings 调低设置
    (r"\bbusted\b", "被抓了", "失灵了"),                # It's like busted 机甲失灵（非"被抓"）
    (r"if you want to synchronize", "我是如果你想同步", "我是说如果你想同步"),
    (r"in the beginning of this", "在本文开头", "在这个短片开头"),
    (r"or like the speed", "或喜欢速度", "或者说速度"),
    # --- 2026-09-08 二次校准（检索官方中文后补充）---
    (r"\bSalvation\b", "救赎", "拯救"),            # 爱弥斯动画短片官方标题《拯救》
    (r"the Moras of", "莫拉斯的泥潭", "战争的泥沼"),  # morass of war 误听，岁主角将今州从战争泥沼中救出
    # --- 2026-09-10 WW 3.1 Story Reaction (Stream #2) 二次校准新增（参考行佐证）---
    (r"\bIth\b", "伊斯", "爱弥斯"),                # Ith = Aemeath 简称，机翻"伊斯"（#1581；"伊思"已由 BILINGUAL_TERMS 覆盖）
    (r"\bBodian\b", "博典", "鸣式"),               # Bodian = Threnodian ASR 变体（#2826 Rover's personal Bodian）
    (r"\bseal\b", "海豹", "封印"),                 # seal 动词"封印"被译"海豹"（#4129 rider seal the Threnodian；雪绒海豹由 EXCLUDE 回滚）
    (r"\bVoid\b", "空白", "虚空"),                 # Void 官方术语"虚空"（#3085 拉海洛上空的虚空，存疑已向用户报告）
    (r"\bRaguna\b", "拉古纳", "拉古那"),           # Raguna = Ragunna 官方中文 拉古那（#408）
    (r"chasing after", "一扑扑救", "去救"),        # #1688 "to to to save" 口吃噪音被机翻"一扑扑救"（Alf one=Alfan 连读误拆）
    (r"save La\b", "拯救La", "拯救拉海洛"),        # #4281 Lahai-Roi 跨行截断（下条 Hyroy 续行，见 4282）
    # --- 2026-09-10 二次校准（依官方中文检索修正）新增 ---
    (r"\bVoid\b", "空白", "虚质"),                 # Void=虚质（深空联合对黑洞的称呼；#3085/#4808；官方名词表已有"虚质空间"）
    (r"\bVoid\b", "虚空", "虚质"),                 # #1734 数字幽灵后的孤立 Void（拉海洛语境，勿与黎那汐塔虚空混淆）
    (r"void matter", "虚空物质", "虚质物质"),      # #3004 void matter=虚质物质
    (r"void space", "虚空", "虚质空间"),           # #3014 掉进 void space=虚质空间（隧门之后）
    (r"high void\b", "空隙率", "虚质浓度"),        # #1613 深处 high void=高虚质浓度
    (r"\bRoya\b", "罗亚", "罗伊"),                 # #6949 Roya outfit=罗伊族装束（Roya Civilization=罗伊文明）
    (r"[Ss]igil", "印章", "辛吉勒姆"),             # #2798 "No, it's Sigilium"被机翻"印章"
    (r"[Ss]igilum\b", "海豹", "辛吉勒姆"),         # #14113 sigilum 被机翻"海豹"（非 seal 动词，勿与 \bseal\b 规则混淆）
    (r"\bSnowfluff seals?\b", "雪绒密封", "雪绒海豹"),  # #4149 Snowfluff Seal=雪绒海豹（爱弥斯配件，官方确认）
    (r"\bSnowfluff seals?\b", "雪毛海豹", "雪绒海豹"),  # #3261 snowfluff seals（复数）被机翻"雪毛海豹"
    # --- 2026-09-08 NO ONE CAN CONTROL THEMSELVES!（WuWa 3.6 Streamers REACTIONS）校准新增 ---
    (r"\bMongjo\b", "蒙乔", "梦州"),              # #1277
    # 今州(Jinzhou/Jingjo) 变体
    (r"\bJingjo\b", "京城", "今州"),              # #1276 今州巡卫（防误伤“京城”普通词义）
    # 瑝珑(Huanglong) 变体（恒隆/环龙/斯旺龙）
    (r"\bHang Long\b", "恒隆", "瑝珑"),           # #184
    (r"\bHuan Long\b", "环龙", "瑝珑"),           # #405
    (r"\bSwang Long\b", "斯旺龙", "瑝珑"),        # #1151
    # 玄方城(Schwanfong Hold) ASR 变体（施万夫/双芳抱/什拉农/沙风/天鹅芳）
    (r"\bSchwanf\b", "施万夫", "玄方城"),          # #1275
    (r"\bShuanfang\b", "双芳抱", "玄方城"),        # #137
    (r"\bShranong\b", "什拉农要塞", "玄方城"),     # #105
    (r"\bSha Fong\b", "沙风要塞", "玄方城"),       # #663
    (r"\bSchwanfang\b", "天鹅芳", "玄方城"),       # #1209
    (r"\bSchwan ?Lling\b", "施万林鸟", "玄翎雀"),  # #760 清宵身边的灵鸟（2026-11-10 官方名 玄翎雀）
    # 玄元境(Schwan Yuan domain，3.6 新区域，官方名 玄元境)
    (r"\bSchwan Yuan\b", "天鹅园域", "玄元境"),    # #1078
    (r"\bSchwanuan\b", "施瓦努安", "玄元境"),      # #1096
    # 清宵(Ching Xiao/Ching Sha) ASR 变体（钦戈/清孝/奇姆查河/Ching残留/Chang/Ting* 昵称群）
    (r"\bChingo\b", "钦戈", "清宵"),              # #411
    (r"\bChing Shiao\b", "清孝", "清宵"),          # #711
    (r"\bChimcha\b", "奇姆查河", "清宵"),          # #889 超越清宵
    (r"\bChing[,.]", "清,", "清宵,"),            # #459 清→清宵（防误伤普通“清”；句末无 \b 匹配）
    (r"\bChang's\b", "张", "清宵"),                # #211 清宵正要单挑（Chang=Ching 误听）
    (r"\bTing Xiao\b", "霆骁", "清宵"),            # #99 为清宵而来的姐姐能量
    (r"\bTing Shao\b", "丁绍", "清宵"),            # #136 Paragon 丁绍=清宵（主播昵称群）
    (r"\bTing Sao\b", "婷嫂", "清宵"),             # #1129
    # 2026-10-05 3.7 reaction 片补录：Ching Sha/Ching Shia/独立 Ching 的谷翻错形
    (r"\bChing\w*", "清莎", "清宵"),
    (r"\bChing\w*", "青石", "清宵"),               # #6593 Ching Shia（"青石"为常用词，须 Ching 佐证）
    # ⚠ 2026-10-22 反例：Tenha EP reaction 片 #1077 主播模仿中文韵脚 "ching, right?"，
    #   中文行"是青，对吧？"被本条改成"是清宵"。角色简称必为大写，故改用大小写敏感正则；
    #   原 #1015 "Suming and Ching"（大写）仍命中。
    (r"(?-i:\bChing\b)", "青", "清宵"),             # #1015 Suming and Ching 独立简称
    (r"\bChing\b", "程", "清宵"),                  # #6503 呼语 Ching,（程为常用字，须独立 Ching 佐证）
    # 景燃(Jingran) 2026-10-05 补录
    (r"\bChingan\b|\bJingran\b", "钦安", "景燃"),   # #6776 Chingan（与下句 Jingron 同指一人）
    (r"\bJingron\b|\bJingran\b", "景蓉", "景燃"),   # #6779 Jingron 谷翻错形
    # 景燃(Jingran，寻幽客=幽客，幕间「幽客销残声」主角；Nethermancer) ASR 变体
    (r"\bJing Rang\b", "靖让", "景燃"),            # #332 景燃的狮子（白泽）
    (r"\bJingron\b", "靖荣", "景燃"),              # #336/#990
    (r"\bJingron\b", "靖隆", "景燃"),              # #649
    (r"\bJron\b", "杰伦", "景燃"),                 # #861 Jron=Jingron
    (r"\bnethermancer\b", "虚空巫师", "幽客"),      # #524
    (r"\bnethermaner\b|\bnethermancer\b", "虚空者", "幽客"),   # #858
    # 心月狐(Sheen/Shin/Shane，月狐岁主) ASR 变体
    (r"\bShane\b", "肖恩", "心月狐"),              # #1031
    (r"(?<![Ss]hu )\bShin\b", "辛", "心月狐"),     # #85 心月狐发来消息（负向后行排溯心 Shu Shin）
    (r"(?<![Ss]hu )\bShin\b", "胫", "心月狐"),     # #86
    # 炽霞(Chixia) 变体
    (r"\bChisha\b", "赤煞", "炽霞"),               # #406 炽霞与秧秧
    # --- 2026-09-15 鸣潮 TCG 开包片（DOZEN RARES / 54 Booster Packs，英语原声+谷翻）新增 ---
    # 该片 ASR 变体极多，两条硬经验：
    #   ① Chisha=炽霞(Chixia) 与 Chisa=千咲 仅一字之差，而 BILINGUAL_TERMS 有裸键"奇莎->千咲"，
    #      在英文行是 Chisha 时会误判成千咲 => 下方用参考行锚定把已变成"千咲"的结果回滚为炽霞。
    #   ② "奇莎/桑/空头/短手/基尼系数/三和/岸边妈妈"等属通用中文词，严禁裸键，一律走本表锚定。
    (r"\bChisha\b", "千咲", "炽霞"),
    (r"\bChishia\b|\bShishia\b", "奇希亚", "炽霞"),
    # ── 2026-11-07 补：本片 cue437「什希亚,」/ EN "Shishia," —— 谷翻音译形，
    #   官方中文=炽霞（库洛官网 mc.kurogames.com/main/news/detail/160「炽霞 CHIXIA」；
    #   库街区 wiki item/1240039812638883840）。上方 Chishia 锚的 wrong 侧是「奇希亚」，
    #   本片是「什希亚」故不命中 ⇒ 补一条同锚条目。
    #   「什希亚」为生僻音译形、非通用词，但仍走参考行锚定（硬契约第 4 条），不进裸键表。
    (r"\bShishia\b", "什希亚", "炽霞"),
    (r"\bchameleas?\b|\bchameleons?\b", "变色龙", "椿"),
    (r"\bKamea\b", "卡美亚", "椿"),
    (r"\bChamilleia\b", "夏米勒", "椿"),
    (r"\bChamele\b", "夏梅尔", "椿"),
    (r"\bChinshi\b|\bChinchi\b|\bGinshi\b|\bGinchi\b|\bGinhi\b|\bGishi\b|\bShinshi\b", "钦希", "今汐"),
    (r"\bChinshi\b|\bChinchi\b|\bGinshi\b|\bGinchi\b|\bGinhi\b|\bGishi\b|\bShinshi\b", "钦奇", "今汐"),
    (r"\bGinchi\b|\bGinhi\b|\bGishi\b", "金奇", "今汐"),
    (r"\bGinhi\b|\bGinshi\b", "金希", "今汐"),
    (r"\bShinshi\b|\bGinshi\b", "新石", "今汐"),
    (r"\bRover\b", "流浪者", "漂泊者"),
    (r"\bRober\b", "罗伯", "漂泊者"),                   # Rover ASR 加 r 变体（Re:Zero 死亡回归梗"罗伯回来了吗"；2026-10-25 TRANSCENDO 反应片 cue221）
    (r"\bgini\b", "基尼系数", "今汐"),
    (r"\bsan(?:oa|ho|wa|ua|hoa|has|anga|ang)\b", "萨诺亚", "散华"),
    (r"\bsan(?:oa|ho|wa|ua|hoa|has|anga|ang)\b", "三和", "散华"),
    (r"\bsan(?:oa|ho|wa|ua|hoa|has|anga|ang)\b", "萨努阿", "散华"),
    (r"\bsan(?:oa|ho|wa|ua|hoa|has|anga|ang)\b", "萨南加", "散华"),
    (r"\bsan(?:oa|ho|wa|ua|hoa|has|anga|ang)\b", "萨南", "散华"),
    (r"\bsan(?:has|anga|ang)\b", "桑哈斯", "散华"),
    (r"\bSharkkeeper\b", "鲨鱼饲养员", "守岸人"),
    (r"\bSharkkeeper\b|\bShorekeeper\b", "鲨鱼守护者", "守岸人"),
    (r"\bShorekeeper\b", "岸管家", "守岸人"),
    (r"\bShorekeeper\b|\bShortkeeper\b", "空头", "守岸人"),
    (r"\bShortkeeper\b", "短手", "守岸人"),
    (r"\bShortkeeper\b", "矮子", "守岸"),
    (r"\bTruck\s+Keeper\b", "卡车管理员", "守岸人"),
    (r"\bWithering Waves\b", "枯萎", "鸣潮"),
    (r"\bWithering Waves\b", "枯萎的波浪", "鸣潮"),
    (r"\bWithering Waves\b", "凋零浪潮", "鸣潮"),
    # --- 2026-09-15 同片二次校准（检索官方中文后新增）---
    # 辉萤军势：Lampy Lumen/lumin 被谷翻直译成"灯火通明"（成语）—— 成语禁裸键，走锚定
    (r"\bLampy\s*lum(?:en|in)\b|\bLampylumen\b|\bLampulum\b", "灯火通明", "辉萤军势"),
    # 哀声鸷（Whining Aix，怨鸟泽怒涛级残象）：
    #   ASR 把 Whining Aix 听成 Morning Aix / morning eggs，谷翻再切成"早鸡蛋/我们喜欢早上"。
    #   链路属推断（Whining→Morning 的 M/W 混淆 + 尾音脱落），故只锚定 ASR 形态、不做裸键，
    #   且正则严格限定为 ASR 误形，避免误伤真实语境里的 morning / eggs。
    (r"\b(?:Whining|Morning|Mourning|Wining)\s+(?:Aix|eggs?|Iikes|ikes|Aikes)\b", "早鸡蛋", "哀声鸷"),
    (r"\b(?:Whining|Morning|Mourning|Wining)\s+(?:Aix|eggs?|Iikes|ikes|Aikes)\b", "我们喜欢早上", "哀声鸷"),
    (r"\b(?:Whining|Morning|Mourning|Wining)\s+(?:Aix|eggs?|Iikes|ikes|Aikes)\b", "早上喜欢", "哀声鸷"),
    (r"\b(?:Whining|Morning|Mourning|Wining)\s+(?:Aix|eggs?|Iikes|ikes|Aikes)\b", "Morning Aix", "哀声鸷"),
    # 椿(Camellya)：Camille/Chamille 误形（注："卡米尔/Camille"是西方常见人名，禁裸键）
    (r"\bCamille\b|\bChamille\b|\bCamelle\b", "卡米尔", "椿"),
    # 吟霖(Yinlin) 变体
    (r"\bYin Llin\b", "尹琳", "吟霖"),             # #1244 我的精灵女王
    # 木禺(Muyu) 变体（圆圈/圆形的/穆/穆约）
    (r"\bMuyu\b", "圆圈", "木禺"),                 # #364
    (r"\bMuyu\b", "圆形的", "木禺"),               # #1177
    (r"\bMuyo\b", "穆约", "木禺"),                 # #283
    (r"\bWhere is Mu\b", "穆", "木禺"),            # #882
    # 残象(Tacet) ASR 变体（泰泰特/tacid话语）
    (r"\btacet\b", "泰泰特", "残象"),              # #1045
    (r"\btacid\b", "冷漠的话语", "残象"),            # #278 These tacid discourses（2026-10-20 直归残象，勿留中间形态）
    # 咎庭(Censure Court) 变体（中心球场/中央法院/中央法庭）
    (r"(?:centric|centure|centra|censure)[\s-]?courts?", "中心球场", "咎庭"),   # #248
    (r"(?:centric|centure|centra|censure)[\s-]?courts?", "中央法院", "咎庭"),   # #263/#280
    (r"(?:centric|centure|centra|censure)[\s-]?courts?", "中央法庭", "咎庭"),   # #1044
    # 机傀(autopuppet) 官方词=机傀（琢钧堂/天工部所造、附身死者残响的傀儡；2026-09-08 二次校准由"刃偶"纠正为官方"机傀"）
    (r"autopuppets?\b|auto puppets?\b", "自动傀儡", "机傀"),   # #470/#535/#541/#544/#952/#953/#1043
    # 云梭(cloud shuttle) 机翻残留（航天飞机/班车；#1115 云云梭由侧车处理）
    (r"\bshuttles?\b", "航天飞机", "云梭"),         # #631
    (r"\bshuttles?\b", "班车", "云梭"),             # #487/#491
    # 残响(reverberations) 其它变体
    # 2026-11-15 二校删除无条件规则「回响→残响」：鸣潮 2.2「共鸣者的频率回响」
    #   （reverberations could still carry traces）属正常词义，残响并非官方术语；
    #   旧片「死者的残响」若确需保留，应另建含 dead/fallen 的参考行锚定规则。
    (r"\blingering sessions\b", "挥之不去的会话", "挥之不去的残响"),   # #526
    # 常见机翻错词（参考行佐证）
    # ⚠ 2026-10-13 废除 (r"\bpsycho\b", "心理", "疯子")：WuWa Exploration Quests 片
    # #3563 "psychoanalyze"=心理分析，改"疯子分析"为病句；psychoanalyze 心理学义优先，永久否决。
    # (r"\bpsycho\b", "心理", "疯子"),               # #559
    (r"\bmastermind\b", "大师", "主谋"),           # #594
    (r"\bmaintain the lane\b", "车道", "链接"),     # #671 维持链接
    (r"\bsowed\b|\bswed\b", "瑞典", "播下的"),      # #1069 木禺播下的混乱
    (r"\bmain frames?\b", "主要框架", "主框架"),    # #1082
    (r"\bcivilization capsule\b", "文明舱", "文明之匣"),   # #957 官方中文=文明之匣（灰机wiki/3.7 剧情帖；旧目标"文明胶囊"作废）
    (r"\brover\b", "漫游者", "漂泊者"),            # #582/#693
    (r"^(?!.*\bYang\s*yang\b).*\bYang\b", "杨", "秧秧"),  # #12/#609 秧秧；参考行含 Yang Yang 时不触发，交给下方整词"杨洋/杨阳"规则，避免只咬首字残留"洋"
    # --- 2026-09-08 【字幕】I cannot believe this is a gacha game - WW 2.7 Story Quest Highlight 校准新增 ---
    # 利维亚坦（Leviathan=2.7 鸣式 BOSS 官方译名；防误解作神话"利维坦"）
    (r"\bLeviathan\b", "利维坦", "利维亚坦"),
    # 坎特蕾拉（Cantarella=坎特蕾拉·翡萨烈）各 ASR/主播口误变体
    (r"\bCanell?a\b|\bCaner?a\b", "卡内拉", "坎特蕾拉"),   # #513/#574/#1006
    (r"\bCanerella\b", "卡内雷拉", "坎特蕾拉"),     # #317
    (r"\bCanellilla\b", "卡内利拉", "坎特蕾拉"),    # #574
    (r"\bContella\b", "康特拉", "坎特蕾拉"),        # #657/#660
    (r"\bCartilla\b", "卡提拉", "卡提希娅"),        # #768；Cartilla≈Cartethyia（卡提希娅），非 Cantarella（2026-10-30 修正）
    (r"\bCarti\b", "卡蒂", "坎特蕾拉"),             # #774/#801/#818
    (r"\bCterella\b", "克特雷拉", "坎特蕾拉"),      # #309
    # 莫塔里家族（Montelli=珂莱塔·莫塔里的家族，官方译名 莫塔里）
    (r"\bMontellis?\b", "蒙特利斯", "莫塔里"),      # #353
    # 今州（Jingjo/Jing Joe 音频变体）
    (r"\bJingjo\b", "靖州", "今州"),                # #410
    (r"\bJing ?Joe\b", "荆乔", "今州"),             # #536
    # 安吉尔（Angel=官方角色名；参考行为 Angel 时才改，防神话"天使"误伤）
    #   ⚠ 2026-10-22 反例：Tenha EP reaction 片歌词 "angel consumes"（#945）、
    #   独立成行的 ">> Angel"（#1854）就是天使，被本条误改成"安吉尔"。
    #   歌词语境由 EXCLUDE_CONTEXT 的“天使”负例回滚（见 EXCLUDE_CONTEXT 2026-10-22 段）。
    (r"\bAngel\b", "天使", "安吉尔"),               # #719/#954
    # --- 2026-10-22 Tenha 鸣潮全 EP reaction 片（2015 cue）：普通词被谷翻直译的角色名 ---
    #   全部为常用词，必须参考行锚定；本片实测各 1 处。
    (r"\bGian\b", "吉安", "忌炎"),                  # #51 Gian as their first banner（1.0 首池）
    (r"\bpulling for brand\b", "品牌", "布兰特"),   # #346 not pulling for brand
    (r"\bBrand's personality\b", "布兰德", "布兰特"),
    # 2026-11-08 Jadealy 3.8：Brand 是 Brant 的常见 ASR 形（#407/#434）。
    #   (?!\s+person) 排除「brand person」主播梗（#665/#666 中文「品牌人」）；通用词不建裸键。
    (r"\bBrand\b(?!\s+person)", "布兰德", "布兰特"),
    (r"\bGalena\b", "方铅矿", "嘉贝莉娜"),          # #1017 Galena one（矿物名被直译）
    (r"\bGalina\b", "加琳娜", "嘉贝莉娜"),          # #936 this one's for Galina
    (r"\bBourne\b", "伯恩", "莫宁"),                # #1237 And Bourne（Mornye ASR 变体）
    (r"\bCarthais\b", "迦太", "卡提希娅"),          # #591 Carthais（被当成迦太基截断）
    # 克里斯托弗（Christopho*/Christophoro 变体）
    (r"Christopho", "克里斯托弗罗", "克里斯托弗"),
    # 今汐（Ginshi≈Jinhsi 今汐，主播口音；存疑待人工复核）
    (r"\bGinshi\b", "Ginshi", "今汐"),
    # 原神（Genshin/Genin/Genjin 变体）
    (r"\bGenjin\b|\bGenin\b", "原真", "原神"),
    # 鸣潮（WuWa 主播昵称 Wua）
    (r"\bWua\b", "Wua", "鸣潮"),
    (r"\bWua\b", "瓦阿", "鸣潮"),               # #995 Wua 被音译为"瓦阿"
    # --- 2026-09-08 WW 2.7 二次校准（检索官方中文后补充）---
    (r"\bwaifu", "外婆", "老婆"),              # waifu 被误译"外婆"(主播口语，真义 wife/老婆)
    (r"\bFrover\b", "弗漂泊者", "弗罗弗"),      # 救回 BILINGUAL"罗弗"->漂泊者 对"弗罗弗"(主播昵称)的子串误伤
    (r"\bAbby\b", "艾比", "阿布"),             # Abby 官方名"阿布"(真名阿布拉克萨斯)
    (r"\bAby\b", "艾比", "阿布"),              # Aby = Abby 的 ASR 变体
    (r"\bAbbyus\b|\bAbrais\b", "阿布雷斯", "阿布拉克萨斯"),  # 阿布全名 Abraxas 的主播变体
    (r"\bSeptimont\b", "塞普蒂蒙", "七丘"),      # Septimont 官方"七丘"
    (r"\bLupa\b", "卢帕", "露帕"),              # Lupa 官方"露帕"
    (r"\bLup\b", "卢普", "露帕"),               # Lup ASR 变体
    # --- 2026-09-09 明日方舟 OST 分析片（Analyzing "Ratio Ultima" Arknights OST, Basterd's LFA）新增 ---
    # 证据：arknights.wiki.gg/wiki/Episode_14/OST —— RATIO ULTIMA（14 章「Absolved Will Be the Seekers」OST，
    #       作曲 Yuka Kitamura 北村友香，厂牌 Monster Siren Records 官方中文名 塞壬唱片）
    (r"Monster Siren", "怪物海妖唱片", "塞壬唱片"),   # Monster Siren Records 官方中文 塞壬唱片
    (r"\bArk Knights\b", "方舟骑士团", "明日方舟"),   # Arknights 官方中文 明日方舟（ASR 误拆 Ark Knights）
    (r"\bArk Knights\b", "方舟骑士", "明日方舟"),
    (r"\bArknights\b", "方舟骑士团", "明日方舟"),     # 双保险：EN 行拼写正确时中文行仍是机翻拆名
    (r"\bArknights\b", "方舟骑士", "明日方舟"),
    (r"\bArc Knights\b", "弧骑士", "明日方舟"),       # #495 Arc Knights(=Arknights 误读成 Arc) 弧骑士→明日方舟；须置于通用 Knights 规则之前，否则会被咬成《弧明日方舟》畸形
    # 2026-10-22 反例：Batman: Arkham Knights 的「骑士」被本条改成「明日方舟」
    #   （Gacha Games Have A Villain Problem #61），负向后顾排除 Arkham 前缀。
    (r"(?<!Arkham )\bKnights\b", "骑士", "明日方舟"),  # 名字跨 cue 被拆成 方舟/骑士 时后半补全（#886）
    (r"\bDragon Guard\b", "龙卫", "龙背上的骑兵"),       # #223/#252 Dragon Guard=ASR 误听 Drakengard(龙背上的骑兵)；龙卫→龙背上的骑兵（须英文佐证，防误伤普通词）
    (r"\bDragon Guard\b", "龙之守卫", "龙背上的骑兵"),   # #238/#252 同上，龙之守卫→龙背上的骑兵
    (r"\bStellar Blade\b", "星刃", "剑星"),             # #279/#284/#308 Stellar Blade 官方中文 剑星（星刃为早期海报译名，非现用官方名）
    (r"\bKamura\b|\bKitamura\b", "由加村", "北村"),   # Yuka Kitamura 官方中文 北村（友香）
    (r"\bKamura\b|\bKitamura\b", "卡村", "北村"),     # Kamura 为 Kitamura 的 ASR 误听（片内 #258/#709/#736 作 Kitamura）
    (r"\bRatio Ultima\b", "比率终极", "Ratio Ultima"),     # 曲名保留英文（wiki 曲名 RATIO ULTIMA，无官方中文）
    (r"\bRatio Ultima\b", "比率创世纪", "Ratio Ultima"),   # #1030 机器把 Ultima 误作"创世纪"
    (r"\bRatio Ultima\b", "比率 Ultima", "Ratio Ultima"),
    # --- 2026-09-09 Ratio Ultima 二次校准：音乐术语通行官方中译（参考行佐证，防误伤普通词义）---
    # 依据：通行乐理中译 motif=动机 / counterpoint=对位 / tubular bells=管钟 /
    #       instrumentation=乐器法 / orchestration=配器法 / conductor=指挥 / harmony=和声 /
    #       alto=女低音；Looney Tunes 华纳官方中文《乐一通》
    (r"\bmotifs?\b", "图案", "动机"),                  # motif 全片"主题/图案"混用，统一为 动机
    (r"\bmotifs?\b", "主题", "动机"),
    # 2026-12-02 莉莉角色曲二校：幂等守卫——已校准稿（写「主题动机」）再跑规则时，
    #   上一条 "主题"→"动机" 会把长键切成「动机动机」；本键钉在 motif 英文锚上兜底。
    (r"\bmotifs?\b", "动机动机", "动机"),
    # --- 2026-12-02 莉莉角色曲 reaction（bi）歌词线：谷翻按字面直译，与官方英文词不符 ---
    #   只挂英文锚、禁裸键（「世界」「商店」「大脑」「水」都是正常中文词）。
    #   Ragunna：谷翻音译「劳纳」；官方 2.0 起中文为「拉古那」（2.4 版本说明可证）。
    (r"\bRauna\b|\bRagunna\b", "劳纳", "拉古那"),
    #   when guns start to roar 谷翻「枪声开始响起」（run/响起 均为误听），官中词为「轰鸣」。
    (r"\bguns start to (?:run|roar)\b", "枪声开始响起", "枪炮开始轰鸣"),
    #   trapped inside this storm 谷翻「商店里」（stor(e)）。⟶ 风暴之中。
    (r"\binside the stor\b|\binside this storm\b", "商店里", "风暴之中"),
    #   smoke and gore 谷翻「破碎的地方」；fragrance reach 谷翻「大脑回溯」（brain retrace）。
    (r"\bsmoke and gore\b|\bsearching through this broken\b", "破碎的地方", "硝烟与血污"),
    (r"\bretrace every wound\b|\bMay all my fragrance\b", "大脑回溯", "芬芳抵达"),
    #   Just take the cure 谷翻「纯净的海花」（pure sea flowers）；one more life 前的「水一样香」
    #   实为 Bottle in my hand。
    (r"\b(?:pure sea flowers|Just take the cure)\b", "纯净的海花", "解药"),
    (r"\b(?:Bottle|Water) in(?: \[music\])? my hand\b", "水一样香", "瓶子"),
    #   2026-12-06 三校：曲名跨 cue 断行（#7「《致」→ #8「无名的抗争者》」）补「以」；
    #   官词 "Flowers let all the pain just slowly drown" 漏主语「花」（#50）。只挂英文锚、禁裸键。
    (r"\bNameless\s+Mart", "无名的抗争者》", "以无名的抗争者》"),
    (r"\bFlowers let all the pain\b|\bLet'?s all the\b", "让所有的痛", "花让所有的痛"),
    # 2026-11-09 pattern≠motif：英文 pattern 被谷翻误当 motif 译成"动机"，官中应为"图案"。
    # 不做泛化 pattern 裸锚（pattern 多义：图案/模式/花样），用具体短语锚定最安全。
    (r"\bMetallic pattern ribbon\b", "金属动机丝带", "金属图案丝带"),
    (r"\bcounterpoint\b", "反驳", "对位"),             # counterpoint 误译"反驳"
    (r"tubular", "管状钟", "管钟"),                    # 长词先行
    (r"tubular", "管状", "管钟"),                      # 名字被拆到下一 cue 时
    (r"Looney", "《鲁尼", "《乐一通"),                 # Looney Tunes 官方中文《乐一通》（名字跨 cue，前半）
    (r'Tunes', "曲调”", "》"),                        # 后半：删去误译"曲调"（#376 实际用全角引号）
    # --- 2026-11-13 二校回灌：conduct/conductor 按语境分流，禁止无条件「行为→指挥」---
    #   误伤实证：本片 #3534 军事法庭 "inquiry into my conduct today" 被改成
    #   「调查我今天的指挥」；#657/#4193/#4194 列车语境 Miss/standing in as conductor
    #   仍留「指挥」。故：
    #   · conduct 只在 orchestra/concert/music/symphony/baton/score/piece 同 cue 佐证时改「指挥」；
    #   · conductor 只在音乐语境改「指挥家/指挥」，列车语境（standing in as / Miss Conductor）改「列车长」；
    #   · 普通“行为/进行”一律不动。
    (r"\bconduct(?:s|ed|ing)?\b(?=[^.!?]*\b(?:orchestra|concert|music|symphony|baton|score|piece)\b)", "进行", "指挥"),
    (r"\bconduct(?:s|ed|ing)?\b(?=[^.!?]*\b(?:orchestra|concert|music|symphony|baton|score|piece)\b)", "行为", "指挥"),
    (r"\bconduct(?:s|ed|ing)?\b(?=[^.!?]*\b(?:orchestra|concert|music|symphony|baton|score|piece)\b)", "传导", "指挥"),
    (r"\bconducted\b(?=[^.!?]*\b(?:orchestra|concert|music|symphony|baton|score|piece)\b)", "进行过", "指挥过"),
    (r"\bconductor\b(?=[^.!?]*\b(?:orchestra|concert|music|symphony|baton|score|piece)\b)", "导体", "指挥家"),
    (r"standing in as conductor", "指挥", "列车长"),
    (r"\bMiss\s+Conductor\b", "指挥", "列车长"),
    (r"\bMiss\s+Conductor\b", "指挥家", "列车长"),
    (r"instrumentation", "仪器仪表", "乐器法"),        # instrumentation 误译"仪器仪表"
    (r"orchestration", "编排", "配器法"),              # orchestration 误译"编排"
    (r"\binstruments?\b", "仪器", "乐器"),             # instrument 误译"仪器"
    (r"\bharmony\b", "和谐", "和声"),                  # harmony 音乐语境=和声
    (r"\barrowheads\b", "箭头，由", "箭镞，由"),       # arrowhead=箭镞（锻打语境）
    (r"\bAltos?\b", "中音", "女低音"),                 # alto 声部标准译名 女低音
    (r"\bstreams?\b", "溪流", "直播"),                 # stream 误译"溪流"
    (r"\bstreams?\b", "在流上", "在直播时"),
    (r"stream schedule", "流时间表", "直播时间表"),
    (r"stream schedule", "流式传输您的时间表", "直播时间表"),
    (r"\bstreams\b", "流，然后", "直播，然后"),
    # --- 2026-09-09 I_Was_Wrong_Completely_About_Wuthering_Waves 校准新增 ---
    # 椿（Camellya）机翻变体"变色龙"，仅英文行佐证 Chameleia/Chamellia 时改（防普通词误伤）
    (r"\bChameleia\b|\bChamellia\b", "变色龙", "椿"),
    # 2026-11-15 二校删除「展示会→展示」：展示会本身是正确中文（#291 showcase 语境），
    #   降级规则只会把正确形改错。
    (r"[Ss]creen ?time", "屏幕时间", "镜头时间"),
    # --- 2026-10-04 修正：洛瑟菈（Lucilla）的「总统→校长」必须走本表原生三元组 ---
    #   原挂在 Entity("洛瑟菈").ctx 里写成 (r"\bPresident\b", "总统")，而 Entity.ctx
    #   的语义是「强制替换成 canonical（洛瑟菈）」——于是"露西拉是学院的总统"会被
    #   改成"洛瑟菈是学院的洛瑟菈"。目标词（校长）≠ canonical，必须用本表三元组。
    (r"\bPresident\b", "总统", "校长"),
    # --- 2026-10-05 第二部 3.7 reaction 片（I Wasn't Ready...）二次校准新增 ---
    (r"\bLady\b", "Lady", "心月狐女士"),          # Lady(Shin) 称呼，谷翻留英文（#1662/#3356）
    (r"\bseal\b", "seal", "封印"),                # 玄朱锁语境 seal=封印（#4107）
    (r"\bSector Bing\b", "Bing", "丙"),           # Sector Bing=丙区（天干分区，#1537）
    (r"\bEin said\b", "Ein", "艾因"),             # NPC 艾因（#1944）
    (r"\bbang boo\b|\bbamboo\b", "bang boo", "竹子"),        # bamboo 断词误写（#5757，容纳 EN 修正后形态）
    (r"\bsheen guide\b|\bSheen's guidance\b", "sheen指南", "心月狐指引"),  # Sheen's guide（#5757）
    (r"\b[Tt]ac[ei]t discords?\b", "默契的不和", "残象"),  # Tacet Discord 谷翻系列错形（#3503/#5508）
    (r"\b[Tt]ac[ei]t discords?\b", "默契的分歧", "残象"),  # #4698
    (r"\b[Tt]ac[ei]t discords?\b", "默契的纷争", "残象"),  # #5952
    # --- 2026-10-05 ABSOLUTE HSINEMA｜WuWa 3.7 主线 reaction（5423 cue）二次校准：英文锚定新增 ---
    # 瑝珑(Huanglong)：官中=瑝珑（别称皇龙），「黄龙」是同音误写词，必须英文锚定，禁入裸键表
    (r"\bHuang ?Long\b|\bHong ?Long\b|\bHuan ?Long\b", "黄龙", "瑝珑"),   # #85/#1007/#5084
    # 锁暝(Swimming/Swaming 系) 名称被 ASR 作 Suing，谷翻误译成"苏姐/起诉"
    (r"\bSuing\b", "苏姐", "锁暝姐"),            # #2920/#5005
    (r"\bSuing\b", "起诉", "锁暝"),              # #2851
    # Arbiter 被 ASR 作 Alberta/albat，谷翻误作加拿大省名"艾伯塔省"
    (r"\bAlberta\b|\balbat\b", "艾伯塔省", "御者"),   # #5231
    (r"\bAlberta\b|\balbat\b", "阿尔巴特", "御者"),   # #5235
    # 梦州(Mongjo) 被主播简写作 MJ，谷翻原样保留
    (r"\bmoving to MJ\b|\bto MJ\b|\bMJ\b", "MJ", "梦州"),   # #51
    # --- 2026-10-05 同片二次校准：**通用词/歧义词**错形一律英文锚定，绝不进裸键表（硬契约第 4 条）---
    # 万相神宫(Manifold Sanctum)：sanctum 被直译成"圣殿/圣地/圣所"
    (r"\bsanctums?\b", "圣殿", "万相神宫"),      # #241/#244/#456/#693/#757/#987/#1044/#1072/#2048/#4750
    (r"\bsanctums?\b", "圣地", "万相神宫"),      # #590
    (r"\bsanctums?\b", "圣所", "万相神宫"),      # Entity ctx 已覆盖，双保险
    # 文明之匣(civilization capsule)：capsule 被直译成"胶囊"
    (r"\bcapsules?\b", "文明胶囊", "文明之匣"),  # #1013/#2393/#2427（长键先行）
    (r"\bcapsules?\b", "胶囊", "文明之匣"),      # #867/#2038/#2079/#2086/#2141/#2464/#2490/#3760/#3819/#3983/#4048/#4071/#4091/#4105/#4232/#4538/#4685/#4693/#4818
    # 玄方城(the hold)：hold 被直译成"货舱/山房"（名词义；动词义"持有"按上一轮判例不动）
    # 2026-11-13 二校回灌：裸 \bhold\b 会把列车“货舱”（#49 Everywhere in the hold）误咬成玄方城；
    #   仅保留“地名 + Hold”与“the Hold（大写专名）”两种形态，普通 hold 不命中。
    (r"\b(?:Schwanfong|Schwang|Shang\s*fang|Shuang\s*fang|Xuanfang)\s+Hold\b|(?-i:\b[Tt]he\s+Hold\b)", "货舱", "玄方城"),
    (r"\b(?:Schwanfong|Schwang|Shang\s*fang|Shuang\s*fang|Xuanfang)\s+Hold\b|(?-i:\b[Tt]he\s+Hold\b)", "山房", "玄方城"),
    # 州监(Intendant)：intendant 被直译成"总督/管家/管理员"
    (r"\bintendants?\b|\bintendance\b", "总督", "州监"),   # #2788/#2879/#2921/#2933
    (r"\bintendants?\b|\bintendance\b", "管家", "州监"),   # #690
    (r"\bintendants?\b|\bintendance\b", "管理员", "州监"),
    # 2026-10-30：「管理者/总管」原本是学习库裸键，改为英文锚定（裸键会误伤「岸管家→岸州监」）
    (r"\bintendants?\b|\bintendance\b", "管理者", "州监"),
    (r"\bintendants?\b|\bintendance\b", "总管", "州监"),
    # 朝月会(Waking Moon Festival)：中秋节是通用节日名，必须英文锚定
    (r"\bMoon Festival\b|\bWaking Moon\b|\bwaking moon\b", "中秋节", "朝月会"),   # #814
    # 封印(seal)：seal 被直译成"海豹"（动物名）
    (r"\bseals?\b", "海豹", "封印"),             # #2888/#5365
    # --- 2026-10-10 ADHD REACTS to Wuthering Waves 3.7 Hsin MAIN QUEST（kettletoro）二次校准 ---
    # celestial phantom（单数）->天人幻影：Entity ctx 正确形恒=canonical 会丢"幻影"，故走三元组
    (r"\bcelestial phantom\b", "天界幻影", "天人幻影"),
    # --- 2026-10-10 Jadealy REACTS to Every HSIN Trailers（鸣潮3.7「心」预告片合集 reaction）二次校准 ---
    #   目标非专名的口语/俚语错译，无合适 Entity canonical 承载，直挂本表。
    # 抽卡俚语：pull for=抽（卡）、pools=卡池（旧条 pulse/tent 在上方）
    (r"\bpull(?:ing|ed|s)?\b", "拉力", "抽卡"),       # pull for Shin 被译"为心月狐拉力"
    (r"\bpools?\b", "游泳池", "卡池"),               # our pools=我们的卡池
    (r"\bpools?\b", "泳池", "卡池"),
    # gems：主播对粉丝的昵称（呼语），非宝石；锚定呼语句式防材料/货币语境误伤
    (r"(?:thank you|telling me|you),?\s*gems?\b|\byou gems?\b", "宝石", "宝贝们"),
    # go=gold（金狐/红狐是不是两个心的讨论），谷翻作围棋；锚点收紧到 fox 讨论句（go 为超常用词，绝不裸锚）
    (r"separate like go\b|\bgo(?:ld)? and red fox\b", "围棋", "金"),
    # cinema/cinematics：主播俚语 peak/pure cinema=顶级大片，cinematics=过场动画；非电影院/电影学
    (r"\bcinema\b", "电影院", "大片"),
    (r"\bcinematics?\b", "电影学", "过场动画"),
    # Kuro cooked：褒义俚语"库洛杀疯了/做爆了"，非煮熟（ASR 作 Kura cooked，锚点兼容）
    #   目标用"杀疯"不带"了"：机译"煮熟了"替换后自然成"杀疯了"，避免"杀疯了了"叠字
    (r"\bKur[ao] cooked\b|\bcooked with (?:Shin|Hsin)\b", "煮熟", "杀疯"),
    # sister coded：网络词 sister-coded=姐姐感，非姐姐编码
    (r"\bsister[\s-]?coded\b", "姐姐编码", "姐姐感"),
    # --- 2026-10-10 My Thoughts on Wuwa's 3.7 Story（I Have Cried Again）二次校准 ---
    # Watcher：主播 LightfulWings 对梦州岁主心月狐的换称（the Watcher/Guardian），
    #   非黑海岸守岸人(Shorekeeper)；谷翻 cue45 作"监视者"，参考行 Watcher 锚定归"守望者"。
    #   （"守望者"被误归守岸人的回滚见 EXCLUDE_CONTEXT；"守护者"为 Guardian 正确译法不收。）
    (r"\bwatchers?\b", "监视者", "守望者"),
    # --- 2026-10-12 本片声纹筛选版（108 cue）三次校准 ---
    # past/previous/former Sentinel：官方作『前任岁主』；谷翻按字面出"过去的岁主"。
    #   ⚠ 必须走三元组：Entity('岁主').ctx 的 2 元组目标恒为 canonical「岁主」，
    #   会把"过去的岁主"整串吞成"岁主"、丢掉"前任"这一层（实测 #83 踩坑）。
    (r"\bpast\s+Sentinel\b|\bprevious\s+Sentinel\b|\bformer\s+Sentinel\b", "过去的岁主", "前任岁主"),
    (r"\bpast\s+Sentinel\b|\bprevious\s+Sentinel\b|\bformer\s+Sentinel\b", "以前的岁主", "前任岁主"),
    # --- 2026-10-10 ADHD REACTS to WuWa 3.7 Hsin MAIN QUEST（本片二次校准）---
    # 谷翻把心月狐(Shin)按常用词直译，但目标需保留原句虚词（非 canonical），
    # 只能走扁平 CONTEXT_MAP 三元组（Entity.ctx 的 2 元组目标恒为 canonical）：
    (r"\bShin\b", "真终于", "心月狐终于"),
    (r"\bShin\b", "叫信", "叫心月狐"),
    # --- 2026-10-12 WuWa 3.3 Story Reaction（I must save Aemeath!，10653 cue）二次校准 ---
    # '日向/日行/早之'（Hiyuki 错形）已挂绯雪 Entity.ctx；以下为无 Entity 挂靠点的锚定：
    (r"strider", "游侠门", "隧门"), (r"strider", "游侠之门", "隧门"),   # Strider Gate 谷翻拆词
    (r"strider", "游侠河", "隧门"), (r"strider", "游侠气体", "隧门"),   # ASR gate->河 / gase->气体
    (r"strider", "斯特赖德", "隧门"),                                  # 裸音译（观测站/裂隙等无"门"形）
    (r"\bvoidthirst\b", "虚空摇篮", "虚质渴望摇篮"),                    # Voidthirst Cradle 与 #9068 统一
    (r"\bvoidish\b", "虚空", "虚质色"),                                # gold -> voidish 颜色变化
    (r"\bvoids\b", "虚空", "虚质"),                                    # 复数形（\bVoid\b 命不中 voids/voidish）
    (r"and sol\.?", "太阳系", "太阳"),                                 # voids, storms, and sol（拉海洛地底无太阳）
    (r"\bbatter\b", "虚质击球科学", "虚质科学"),                        # ASR matter->batter（星炬学院虚质科学部）
    (r"\briders?\b", "骑士", "隧者"),                                  # Exor Rider 裸"骑士"（Rider 本义戒律禁裸键；#2269 参考行 rider 佐证）
    (r"Roya (?:designs|partners|are\b)", "Roya", "罗伊"),              # Roya 英文残留窄语境；作品名《Roya Frost》=罗伊冰原走 Entity.ctx
    # --- 2026-10-13 WuWa Exploration Quests and Tales round2：需参考行佐证的歧义错词 ---
    (r"\bChong Li\b", "重力", "长离"),                                 # Chong Li=长离 ASR（#286；"重力"通用词不进裸键）
    (r"\bHi\s?y?uki\b|\bHi\s?[Uu]ki\b", "浮喜", "绯雪"),               # Hiyuki=绯雪（#284）
    (r"\bHi\s?y?uki\b|\bHi\s?[Uu]ki\b", "宇基", "绯雪"),               # （#232）
    # --- 2026-11-08 Jadealy《鸣潮》3.8 前瞻片深度二校：Yuki 族拉丁 ASR 残形 → 绯雪 ---
    #   官中依据：萌娘百科译名对照表 Hiyuki=绯雪；官微「绯雪特别定制『月沉霜』」（3.8 服饰）。
    #   学习库 bi|由纪→绯雪 只处理中文「由纪」；残留的 Y uki / Yuki / Fy uka 由下列
    #   英文锚定三元组收口（长错形先行；一律不建裸键，避免跨片误伤）。
    #   ⚠ EXCLUDE_CONTEXT["由纪"] 已反转为「非 Yuki 语境才回滚」，不会回滚本组替换
    #     （engine.py 触发条件为 wrong in old，本组 old 不含「由纪」）。
    #   ⚠ CONTEXT_MAP 是 AST 字面量表（standalone/kb_admin.py 用 literal_eval 读），
    #     正则必须逐条写全，不可抽成变量。
    (r"\bYuki\b|\bY\s*u\s*ki\b|\bFy\s*u\s*ka\b|\bHi\s?y?uki\b", "Y uki", "绯雪"),
    (r"\bYuki\b|\bY\s*u\s*ki\b|\bFy\s*u\s*ka\b|\bHi\s?y?uki\b", "Yuki", "绯雪"),
    (r"\bYuki\b|\bY\s*u\s*ki\b|\bFy\s*u\s*ka\b|\bHi\s?y?uki\b", "Fy uka", "绯雪"),
    (r"\bpers ?im ?mons\b", "人鱼", "柿子"),                           # persimmons（#2299）
    (r"\bsc ?all ?ions\b", "离子", "葱花"),                            # scallions（#2456）
    (r"\bno rate\b", "没有命运", "没有概率公示"),                      # no rate->no fate ASR（#2431）
    (r"blow smoke up", "吹烟", "溜须拍马"),                            # blow smoke up ass（#2386）
    (r"rebuild", "重构版", "新剧场版"),                                # Evangelion rebuild（#2539/2544）
    (r"rebuild", "福音复兴剧", "EVA新剧场版"),                         # （#2565）
    (r"\bher ?esy\b", "她是这样", "这是异端"),                         # heresy（#2599）
    (r"\bavoid ?ant\b", "避开蚂蚁", "回避型"),                         # avoidant（#2625）
    (r"unt ?angling", "不划船", "解开纠葛"),                           # untangling（#2744）
    (r"rip ?pling", "撕裂着方向", "泛起涟漪"),                         # rippling（#2762）
    (r"\bre ?birth\b", "反叛军", "重生"),                              # rebirth（#2766）
    (r"aura ?farming", "刷气场", "攒气场"),                            # 2026-11-18：长键先行，防「刷气→攒气场」留下「场」残尾
    (r"aura ?farming", "刷气", "攒气场"),                              # aura farming（#2822）
    (r"got ?cha game", "有魅力的游戏", "抽卡游戏"),                    # gacha game（#2855/2906）
    (r"booty ?cheeks", "超级臀部", "烂透了"),                          # booty cheeks（#2889）
    (r"decomp", "分解", "反编译"),                                     # decompiling（#729/730）
    (r"\bGlacial\b", "冰川", "冷凝"),                                  # Glacial Damage Bonus（#733）
    (r"\bechoes\b", "回声", "声骸"),                                   # echoes=声骸（#721）
    # --- 2026-11-06 《I Played 300 Days of Wuthering Waves》（微软翻译，508 cue）二校沉淀 ---
    #   ⚠ **单复数就是判据**（同 2026-11-02 ④ a comments 判例）：上面 \bechoes\b 只认复数，
    #   本片单数 Echo 13 处全程漏校。裸键「回声」是通用词不可收（会误伤他游戏 literal echo），
    #   故补双 lookahead 锚：同参考行须另有养成语境词才改，命中面窄但可复跑。
    (r"(?=.*\b[Ee]cho(?:es)?\b)(?=.*\b(?:level|leveling|build|builds|set|sets|stat|stats|crit|farm|farming|max|roll|slot|substat|strategy|assembly|upgrade|imperfect|awful|valued|worst|best|only|good|option|options)\b)",
     "回声", "声骸"),
    #   ⚠ pity 锚**必须锁 good pity 专形**：#461 "It's a pity, a great pity"（普通可惜义）
    #   首版裸 \bpity\b 命中，把"真遗憾"咬成畸形"真保底"。抽卡黑话只出现在 good pity。
    (r"\bgood\s+pity\b", "好遗憾", "好保底"),                            # pity=抽卡保底（#447"好遗憾"）
    #   微软翻译通道 Sheena/Shina 的**中文侧音译**错形（拉丁侧 Sheena/Shina->心 已投影
    #   BILINGUAL_TERMS；错形长在哪侧规则就写哪侧——希娜/志奈 在中文行，须锚参考行）。
    #   ⚠ "真"（#69 Shin 音译）系超常用字，禁入表，只逐 cue。
    (r"\bSheena?\b|\bShina\b", "希娜", "心"),
    (r"\bSheena?\b|\bShina\b", "志奈", "心"),
    (r"\b(?:introductory|intro)\s+skills?\b", "入门技能", "变奏技能"),   # Introductory skill 官中=变奏技能（延奏=Outro，勿混）
    (r"\bsub-?genres?\b|\bsubstats?\b", "子流派", "副属性"),             # subgenres=ASR 形，官中=副属性（"副词条"为玩家语）
    (r"\bwave\s?(?:band|bands)\b", "波形板", "回音频段"),   # wavebands 官中=回音频段（3.7 同奏系统）
    (r"\bwave\s?(?:band|bands)\b", "波带", "回音频段"),
    (r"\bwave\s?(?:band|bands)\b", "波段", "回音频段"),
    (r"\bwave\s?(?:plate|plates)\b", "波形板", "结晶波片"),  # wave plates 官中=结晶波片
    (r"\bwave\s?(?:plate|plates)\b", "波带", "结晶波片"),
    (r"\btowers?\s+of\s+(?:trials?|discord)\b", "试炼之塔", "逆境深塔"),  # Tower of Trials 官中=逆境深塔
    (r"\btowers?\s+of\s+(?:trials?|discord)\b", "混乱之塔", "逆境深塔"),  # #327 同玩法的 ASR 异形
    (r"\bblooming\s+jade\s*hav?or?\b", "盛开的翡翠港", "玉阙玄华"),       # 心的专武（机翻把 Harbor 拆成"港"）
    (r"start the tails", "反面", "传说任务"),                          # story tails 撕裂（#704）
    (r"\bCritical\b", "关键难度", "Critical难度"),                     # Kingdom Hearts Critical（#1322）
    (r"\bpick ?y\b", "选择Y", "挑剔"),                                 # picky（#1457）
    (r"soft ?locked", "软锁", "卡死"),                                 # softlocked（#1523）
    (r"\barr ?anger\b", "愤怒", "编曲师"),                             # arranger ASR（#1590）
    (r"press in this track", "媒体", "贝斯"),                          # bass ASR->press（#1593）
    (r"tre ?acher ?ous", "非常强烈", "非常凶险"),                      # treacherous（#1607）
    (r"vocal ?fry", "声部炸弹", "气泡音"),                             # vocal fry（#1612）
    (r"imm ?olation", "免疫口服", "自焚"),                             # immolation（#1642）
    (r"gre ?asy", "紧张", "油腻"),                                     # Luna greasy（#1768）
    (r"gre ?asy", "你很有意思", "你好油腻"),                           # （#1770/1773）
    (r"gre ?asy", "全是灰色的", "全是油"),                             # （#1771）
    (r"disillusion ?ed", "失望", "幻灭"),                              # （#1776）
    (r"three houses", "三座房子", "风花雪月"),                         # FE Three Houses（#1802）
    (r"Unicorn Over ?lord", "独角兽", "圣兽之王"),                     # Unicorn Overlord（#1815/1816）
    (r"Hex ?agram", "六角星", "六芒星"),                               # Hexagram（#1190）
    (r"spl ?urge", "SPL有点冲动", "挥霍一下"),                         # splurge（#1432）
    (r"inc ?ensed", "很有把握", "被激怒"),                             # incensed（#881）
    (r"fer ?ocious", "非常神秘", "非常凶猛"),                          # ferocious（#884）
    (r"被药物折磨得很糟糕", "被药物折磨得很糟糕", "真的很失落"),       # bummed out（#1037；英文行锚定）
    (r"service ?able", "还算可以维修", "还算凑合"),                    # serviceable（#1040）
    (r"go ?oner game", "普通的游戏", "卖肉游戏"),                      # gooner game（#3401）
    (r"waif ?us", "我们", "老婆"),                                     # waifus（#3952）
    (r"norm ?ie", "正常的", "普通玩家"),                               # normie（#3985）
    (r"norm ?ie", "常态", "普通玩家"),                                 # （#3991）
    (r"pilled", "迷糊", "入坑"),                                       # pilled（#4005）
    (r"co ?- ?op", "合作社", "联机"),                                  # co-op（#3889）
    (r"co ?- ?op", "合作教育", "联机"),                                # （#3890）
    (r"\bSon ?ny\b", "儿子", "桑尼"),                                  # Sonny 观众名（#3797）
    (r"run ?backs", "回溯", "跑尸流程"),                               # run backs（#3783）
    (r"alien ?ate", "外星人吃掉", "疏远"),                             # alienate（#3657）
    (r"engaged", "订婚", "投入"),                                      # engaged（#4285）
    (r"before the tip", "提示", "旅行"),                               # tip=trip（#4297）
    (r"pass as Ace", "以艾斯的身份", "以王牌难度"),                    # Ace=Ace difficulty（#4158）
    (r"\bdeadlock\b", "僵局", "Deadlock"),                             # Deadlock 保留英文（#4130）
    (r"\bMiho\b", "美穗", "米哈游"),                                   # miHoYo（#3959/3960）
    (r"\bIm ?eth\b", "我是eth", "爱弥斯"),                             # Imeth（#3948）
    (r"\bAn ?anta\b", "Anta", "无限大"),                               # Ananta 谷翻残留（#1715）
    (r"\bAn ?anta\b", "Ananta", "无限大"),                             # 中文行英文残留（#414/3986/3994）
    (r"\bLim ?bus\b", "林巴斯", "边狱公司"),                           # Limbus Company（#409）
    (r"\bLim ?bus\b", "林巴士", "边狱公司"),                           # （#422）
    (r"\bLim ?bus\b", "林姆公交", "边狱公司"),                         # （#455/456）
    (r"bus Company videos", "公交公司", "边狱公司"),                   # （#464）
    (r"behind a pass", "传球后面", "战令后面"),                        # battle pass（#2159）
    (r"\bWu\b", "吴博士", "鸣潮"),                                     # Wu=WuWa（#4231）
    (r"\bWua\b", "演吴", "玩鸣潮"),                                    # （#3880）
    (r"\bWu\b", "锁定在吴", "锁定鸣潮的"),                             # （#3702）
    (r"\bWulu\b", "Wulu", "鸣潮"),                                     # WuWa ASR（#598；英文行佐证）
    (r"from San\b", "从San身上", "从散华身上"),                        # Sanhua（#2186）
    # 2026-11-12 删除重复生效条：该规则已由上方 2026-10-13 废除条永久否决（psychoanalyze 病句）。
    # (r"\bpsycho\b", "心理", "疯子"),               # #559
    # --- 2026-10-14 蓝色星原延期杂谈片 二次校准沉淀（谷翻常用词义错位，全部窄锚定）---
    (r"\bcharacter\b", "追求品格", "追求角色"),     # #321 seek character releases（character=角色，品格义错位）
    (r"\bcharacter\b", "那个性格", "那个角色"),     # #332 get that character（性格=角色 错译）
    (r"\bmultiple tests?\b", "检查", "测试"),       # #254 multiple tests=多次测试（抽卡封闭/内测）
    (r"\bsimultaneous release\b", "释放", "发布"),  # #267 simultaneous release=同步发布
    (r"\bpoor showing\b", "这场比赛", "这次展示"),  # #144 poor showing=这次展示很差（showing 比赛义错位）
    (r"\bdiscus- ?discussions?\b", "Discus讨论", "讨论"),  # #56 ASR 口吃残片 discus- discussions，清残留
    # --- 2026-10-16 3.7 Epilogue reaction 二次校准沉淀（英文佐证，防误伤普通词）---
    (r"\bnexus\b", "核心", "梦枢天罗"),          # #1719 "within the nexus"->核心（#835 proliferation core 正确，故须佐証）
    (r"\bcapsule\b", "舱体", "文明之匣"),        # #169/#183/#326/#393/#1297 全为 capsule，与其余 cue 的文明之匣一致
    (r"\bSentinel\b", "守护者", "岁主"),         # #602/#1747 sentinel->守护者（岁主为本片既定译法）
    # 2026-10-22 撤销：Susheen/Sushin 是 3.7 独立角色「溯心」（ENTITIES canonical），
    #   不是 Sheen 的误读。旧规则会把正确的「溯心」二次改成「心月狐」，本片实测大面积误伤。
    # (r"\bSusheen\b", "溯心", "心月狐"),
    (r"\bSchwanqing\b", "天清", "玄方清"),       # #1046/#1275 Schwanqing->天清（玄方清 形近错字）
    (r"\bShin\b", "信", "心月狐"),               # #692 Shin(=Sheen)机翻单字->信，应为心月狐（信为常见字，须佐証）
    # --- 2026-10-20 谷翻「游戏音乐 WTF reaction」片沉淀（MarcoMeatball，582cue）---
    # 本类片头号漏校模式：英文曲名/游戏名被谷翻**当普通词直译**，中文侧看着是好词
    # （黑帮/失落/沉默街/欲望流下），裸键必误伤正常语境，一律走参考行英文锚定。
    # 依据：本片 verify src↔成品 逐条对照 + kb-lookup 交叉确认（剑星/龙背上的骑兵/明日方舟已有）。
    (r"\bYakuza\b", "黑帮", "人中之龙"),                     # #329 Yakuza->黑帮（SEGA 官方简中 人中之龙，旧译/口语 如龙）
    (r"\bSoken\b", "宗研", "祖坚正庆"),                        # #401 Soken->宗研（FF14 作曲，官方中文 祖坚正庆）
    (r"\b(?:Stellar Blade|Seller\s?blade)\b", "卖家之刃", "剑星"),  # #315 Sellerblade(ASR 连写断词)->卖家之刃，同 #1523 星刃
    (r"\bFire Emblem Fates\b", "火焰纹章命运", "火焰之纹章 if"),    # #157 Fates 被直译成"命运"；本作**无官方简中**，if 为维基/萌百通行形
    (r"\bFire Emblem Fates\b", "火焰纹章：命运", "火焰之纹章 if"),   # #160 同错形的带冒号变体
    (r"\bDesire Below Flow\b", "欲望流下", "Desire Below Flow"),    # #159 曲名直译；单语官方名→保留原语言
    (r"\bSilent Street\b", "沉默街807号", "Silent Street 807"),     # #279 先吃带"号"的整形，防中英粘连
    (r"\bSilent Street\b", "沉默街", "Silent Street"),              # #279 Stellar Blade 曲名直译，同上
    (r"\bTitan Lost\b", "泰坦：失落", "Titan Lost"),                # #365 FF16 曲名直译，同上（不带冒号的"失落"不收）
    # --- 2026-10-20 3.7 后日谈《璇心如月寄尘情》reaction 二次校准沉淀（英文佐证，防误伤通用词）---
    #   官方依据同上；旧条目 (r"\bSchwanqing\b", "天清", "玄方清") 目标有误，本块在其后回滚为璇情。
    #   Swan Ching 曾被裸键 "Ching"->清宵 误咬成「清宵」，须拉回「璇情」。
    (_XQ_RX, "玄方清", "璇情"),
    (_XQ_RX, "玄方 清宵", "璇情"),
    (_XQ_RX, "玄方清宵", "璇情"),
    (_XQ_RX, "清宵", "璇情"),
    (_XQ_RX, "Swan 璇情", "璇情"),
    (_XQ_RX, "Swan璇情", "璇情"),
    #   天鹅=swan 是通用词，只在英文确指人名（Schwan 整词，或整行 Swan/Swan Ching）时才改
    (r"\bSchwan\b", "天鹅", "璇情"),
    (r"(?i)^\s*Swan[,.!?]?\s*$|\bSwan\s+Ching\b", "天鹅", "璇情"),
    #   Schwanfang Wardens=玄方守望者；基线把 Wardens 误映射成守岸人
    (r"\bSchwanfang\s+Wardens\b", "守岸人", "守望者"),
    (r"\bSchwanfang\s+Wardens\b", "天鹅坊", "玄方"),
    #   Heart of Ruin=墟心（3.7 墟心域）；修基线「废墟之心/毁灭之心」
    (r"\bheart of ruin\b|\bHeart of Ruin\b", "废墟之心", "墟心"),
    (r"\bheart of ruin\b|\bHeart of Ruin\b", "毁灭之心", "墟心"),
    #   新任岁主「心」(Hsin) vs 原岁主「心月狐」：new/current day Sheen 指心
    (r"\bnew\s+sheen\b|\bcurrent\s+day\s+sheen\b", "新的心月狐", "新的心"),
    (r"\bnew\s+sheen\b|\bcurrent\s+day\s+sheen\b", "如今的心月狐", "如今的心"),
    (r"\bnew\s+sheen\b|\bcurrent\s+day\s+sheen\b", "现在的心月狐", "现在的心"),
    #   Schwangfong Hold 的「玄方城要塞/玄方要塞」在本片统一为玄方城；不碰其他片的要塞用法
    (r"\bSchwangfong(?:\s+Hold)?\b|\bSchwanfong(?:\s+Hold)?\b|\bSchwanfang\b|\bShwang\s*Fong\b", "玄方城要塞", "玄方城"),
    (r"\bSchwangfong(?:\s+Hold)?\b|\bSchwanfong(?:\s+Hold)?\b|\bSchwanfang\b|\bShwang\s*Fong\b", "玄方要塞", "玄方城"),
    #   「尚方/尚方堡」= Shwang Fong(玄方城) 同音残留；尚方宝剑等历史词不在英文锚点内，安全
    (r"\bShwang\s*Fong\b|\bSchwangfong\b|\bSchwanfong\b", "尚方堡", "玄方城"),
    (r"\bShwang\s*Fong\b|\bSchwangfong\b|\bSchwanfong\b", "尚方", "玄方城"),
    #   级联兜底（长键短键同长度时，中间形态可能落在短键之后，故在 term pass 后再收一次）
    (r"\bShin\b|\bSheen\b|\bMoon\s*Fox\b|\bMoonf\s*Fox\b", "心月狐心月狐", "心月狐"),
    (r"\bNexus\b", "时空枢纽", "梦枢天罗"),
    (r"\bNexus\b", "时空梦枢天罗", "梦枢天罗"),
    (r"\btacet discord\b|\btacid\b", "残象不和谐", "残象"),
    (r"cloud shuttle", "云云梭", "云梭"),
    # --- 2026-10-23 鸣潮 2.0 OST reaction（EchoBoy 音效段）---
    #   ping pong delay = 乒乓延迟；谷翻作「乒乓球」，按英文锚定纠正，
    #   不再依赖 ENTITIES「终末地蓬蓬」的裸变体（该实体已收窄到 endo/endobi）。
    (r"\bping[- ]?pong\b", "乒乓球", "乒乓延迟"),
    # --- 2026-10-23 Journey Well'ed（Juno 的鸣潮 3.1 拉海洛实况）二校沉淀 ---
    #   均为「参考行锚定 + 中文错形」；_ctx_replace 对 wrong⊂right 有 \x00 哨兵保护。
    (r"\bMorier\b", "莫里尔", "莫宁"),        # Professor Morier = 莫宁教授（Mornye 的 ASR 变体）
    (r"\bsynchronous\b", "同步者", "适格者"),  # synchronist 的 ASR 变体（旧锚点只认 synchronist，本片 #178 漏校）
    (r"\bAlf\b", "阿列夫", "阿列夫一"),        # 半截名补全（#1205/#1210/#1214/#1260）；既有「阿列夫一」由哨兵保护
    # --- 2026-10-24 Journey Well'ed 二校补漏（官方中文再核）---
    #   官方依据：萌娘百科「虚质磁暴」「飞行雪绒」、官方角色档案「星炬学院拉贝尔学部」、
    #   官方 3.1 内容说明。以下均为通用中文词/英文 ASR 误听，必须英文锚定，禁止裸键。
    (r"\bRebel College\b", "星炬学院", "拉贝尔学部"),       # 本片 #101-102：Rebel College=拉贝尔学部，非上位机构
    (r"\bKako home\b", "卡可家", "回家"),                  # #690 Kako=back 的 ASR 误听
    (r"\bShawinger'?s cat\b", "Shawinger 的猫", "薛定谔的猫"),  # #815 Schrödinger's cat
    (r"\bAidious\b", "Aidious", "观众"),                    # #1090 audience 误听
    (r"\bInsane (?:lord )?lore drop\b", "疯了一样的掉率", "这剧情爆料太猛了"),  # #396 lore drop≠掉率（整句覆盖，防"疯了一样的剧情爆料"）
    (r"\b(?:Curl|Kuro|Curo) [Gg]ames\b", "抽卡游戏", "库洛游戏"),  # #175 Curl games=Kuro Games；抽卡游戏是通用词，只走英文锚定
    # ── 2026-11-07 补：本片 cue1260「[ __ ] 展示。不像库洛品质，但是」/ EN "Not like in Kuro quality, but"
    #   Kuro Games 官方中文=库洛游戏（官网 kurogame.com「库洛游戏 KURO GAMES」；
    #   库洛用户协议 mc.kurogame.com/p/agreement_public.html 1.1 条「『库洛』或『库洛游戏』」）。
    #   wrong 侧「库洛品质」含通用词「品质」⇒ 只走参考行锚定，禁裸键。
    (r"\bKuro\s+quality\b", "库洛品质", "库洛游戏品质"),
    (r"\bSave her\b", "存档", "救她"),                      # #269 Save her≠存档
    (r"\bI am Ian, the Academy star\b", "我是伊恩", "我是爱弥斯"),  # #771 Ian=Aemeath 误听；Ian 是常见名，只走窄锚定
    (r"\breactor (?:core|drive)\b", "反应堆核心", "炉芯"),    # #189/#492/#1226/#1308 reactor=炉芯
    (r"\breactor (?:core|drive)\b", "反应堆", "炉芯"),
    (r"\breactor (?:core|drive)\b", "核心", "炉芯"),
    # --- 2026-10-24 沉淀 wuwa_explore_tales 侧车 11 条中的通用规则 ---
    #   其余 5 条（月狐罪 ctx 级联 / 阳光玲 / 库洛空格等）属错位或一次性整行，仍按侧车处理。
    (r"\bMid\s*na\b|\bMidna\b", "米达妮娅", "米德娜"),          # #152 Midna 是塞尔达角色，勿套鸣潮达妮娅
    (r"\brem\s*aster\b|\bremaster\b", "疏忽的Aster", "重制版"),    # #1857 rem aster ASR 断词
    (r"\bSentin\s*els?\b", "天民", "岁主"),                      # #2307 Sentin els = Sentinel
    (r"\bSentinel\b", "守护者", "岁主"),                         # #2788 Sentinel 被误译守护者
    (r"\bRes\s*on\s*ator\b", "岁主 Res", "岁主共鸣者"),           # #2307 跨行断词（长键先行）
    (r"\bRes\s*on\s*ator\b", "雷斯", "共鸣者"),                  # #2788/#2307 Res on ator 断词
    # --- 2026-10-24 鸣潮新加坡音乐会 vlog（zKodla）二校沉淀 ---
    #   参考行 Ankor/Anoro/Anchor 才把中文「锚点/锚」还原成角色安可。
    #   ⚠ 不用单字「锚」规则：会把「抛锚」咬成「抛安可」（本片 #510 实测），改用具体短语。
    (r"\bAnkor\b|\bAnoro?\b", "锚点", "安可"),      # #541/#549/#571
    (r"\bAnkor\b|\bAnoro?\b", "抛锚", "安可"),      # #510/#554（整词，防「抛安可」）
    (r"\bAnkor\b|\bAnoro?\b", "那个锚", "那个安可"), # #551
    (r"\bAnkor\b|\bAnoro?\b", "像锚一样", "像安可一样"),  # #553
    (r"\banor\b", "Anor", "安可"),                             # #545 参考行 anor 的英文残留
    (r"\bBras Basah\b|\bbrass basa\b", "铜巴萨站", "百胜站"),   # #55 新加坡地铁 CC2
    # 既有规则的精确回滚（本片实测误伤）：
    (r"\bback Daniel\b", "达妮娅", "Daniel"),                   # #96 工作人员 Daniel≠Dennia

    # --- 2026-10-27 鸣潮 3.1「赠予雪中的你」精校沉淀（官方中文再核）---
    #   官方依据：3.1 内容说明/剧情文本/角色档案；通用词一律英文参考行锚定，禁止裸键。
    (r"\bvoid matter\b", "虚空物质", "虚质"),                    # Fodian void matter=虚质
    (r"\bvoid matter\b", "佛达虚空物质", "虚质"),                # 谷翻'佛达虚空物质'
    (r"\bFodian\b", "佛地亚", "虚质"),                           # ASR Fodian -> 虚质
    (r"\bthe void\b", "虚空", "虚质"),                            # the void=虚质
    (r"\bFrostlands\b", "霜原", "冰原"),                          # Frostlands=冰原
    # 3.1 官方原句（逐行锚定；仅在本片/同场景命中）
    (r"\bI hope to make you proud\b", "但愿我能让你骄傲", "但愿我会让你感到骄傲"),
    (r"\bI haven't made it\.", "我还没做到。", "但愿我没有让你失望。"),
    (r"\bI wish that in your long long life\b", "我希望在你漫长的一生里，", "我希望，在你未来漫长的生命中，"),
    (r"\bnever forget how to \[music\] feel the\b", "永远不要忘记如何[音乐]感受", "仍旧能够感知悲伤，"),
    (r"\bsorrow and the joy\.", "悲伤与喜悦。", "也能时常觉得幸福。"),
    (r"\bTo live a happy life\.", "就是幸福地活着。", "我只希望你能轻松快乐地活着。"),
    (r"\bI will be there for everyone as we head\b", "我会陪在大家身边，一起走向", "我想留在大家身边……"),
    (r"\btoward our shared future, leaving the\b", "共同的未来，把过去留在", "从过去，"),
    (r"\bpast behind\.", "身后。", "一同迈向明天。"),
    (r"\bRover, their pain is no different from\b", "漂泊者，他们的痛苦", "漂泊者，我的痛苦和他们中任意一者的，"),
    (r"^mine\.$", "和我的一样。", "并无区别。"),
    (r"\bNeither is their joy\.", "他们的喜悦也是。", "我的幸福，也与他们无异。"),

    # --- 2026-10-25 鸣潮 4.0 新联邦 reaction 片（474 cue）二校沉淀 ---
    (r"\bSon(?:oro|aro)\s+spheres?\b", "Sonaro 球体", "索诺拉"),
    (r"\bSon(?:oro|aro)\s+spheres?\b", "Sonoro 球体", "索诺拉"),
    (r"\bSon(?:oro|aro)\s+spheres?\b", "球体", "索诺拉"),
    (r"\bFallacy of (?:No )?Return\b", "回报的谬误", "无归的谬误"),
    (r"\bFallacy of (?:No )?Return\b", "归来的谬误", "无归的谬误"),
    (r"\btacit marks?\b", "默认标记", "声痕"),
    (r"\bJer\b", "杰尔", "角"),
    (r"\bJouer\b", "乔尔", "角"),
    # 2026-11-13 负向守卫：含 2B 的行是尼尔梗（2B/2A，TRANSCENDO reaction #173 实测误伤），
    # 不触发 2A→角；无 2B 的行仍按 4.0 新联邦片 Jué 误听修正。
    (r"^(?!.*\b2B\b).*\b2A\b", "2A", "角"),
    (r"\bMour\b", "莫尔", "莫宁"),
    (r"\bMou\b", "穆", "莫宁"),
    (r"\bAbrais\b", "阿布拉伊斯", "阿布拉克萨斯"),
    (r"\bA\s+brais\b", "一个brais", "阿布拉克萨斯"),
    (r"\bArais\b", "Arais", "阿布拉克萨斯"),
    (r"\bA\s+Braxis\b", "布拉克西斯人", "阿布拉克萨斯"),
    (r"\bAmth\b|\bAmoth\b", "阿姆斯", "爱弥斯"),
    (r"\bAmeth\b|\bAmoth\b", "紫草酸", "爱弥斯"),
    # 2026-11-13 二校：参考行同时出现 Federated Cities 时，中文「联邦」可能只是
    #   「联邦城」的子串（#4882「新联邦、联邦城」被咬成「新联邦、新联邦城」），
    #   加负向前瞻跳过该语境；纯 New Federation 行仍照常收「联邦」→新联邦。
    #   2026-11-13 再补 many other：莉莉片 #854「federation. There are many other
    #   federations like it」是泛指「别的联邦」，不是「新联邦」，同样跳过。
    #   2026-11-21 补定长负向后顾 Old：4.0 片「Old Federation」（旧联邦，时间线限定词）
    #   会被裸「联邦」规则咬成「旧新联邦」；Python 定长 lookbehind 4 字符可精确排除。
    (r"(?<!Old\s)\bFederation\b(?!.*\b(?:Federated|Confederated)\s+Cities?\b)(?!.*\bmany\s+other\b)", "联邦", "新联邦"),
    (r"\bFederation\b", "新的新联邦", "新联邦"),   # #355 原文「新的联邦」被通用规则叠成「新的新联邦」
    (r"\bNew\s*$", "New", "新联邦"),
    # 2026-11-28 4.0 IGN 实机 reaction：#178 ASR "New Fans" 被谷翻成「新粉丝」，
    #   锚 skip/lineup/character 语境；普通「新粉丝」不误伤。
    (r"\bNew\s+Fans\b(?=[^.]*\b(?:skip|lineup|character)\b)", "新粉丝", "新联邦"),
    # 2026-11-15 3.8 二校：「sort of this academy」/「that tragic academy」是主播与歌手
    #   聊音乐学院的泛称，非星炬学院（本片 #2059/#2195）；因 right 含 wrong（星炬学院⊃学院），
    #   EXCLUDE 的 replace 回滚会被叠字保护挡掉，故在正向锚上加定长负向后顾。
    (r"(?<!sort\sof\sthis\s)(?<!that\stragic\s)\bAcademy\b", "学院", "星炬学院"),
    # 兜底：若上游仍按大小写不敏感命中，按精确短语把产物「星炬学院」回退为泛称「学院」
    #   （本片 #2059「sort of this academy」/#2195「that tragic academy」）。
    (r"\bsort\s+of\s+this\s+academy\b", "星炬学院", "学院"),
    (r"\bthat\s+tragic\s+academy\b", "星炬学院", "学院"),
    (r"\bShorekeeper\b|\bShortke\b", "岸上管理员", "守岸人"),
    (r"\bShortke\b", "肖特克守门员", "守岸人"),
    (r"\bChang\s+Lee\b", "张李", "长离"),
    # --- 2026-11-13 《I KNEW WUTHERING WAVES WAS COOKING》（MarcoMeatball，324 cue，默认 bi）TRANSCENDO 精校同步 ---
    # 官中台词依据：B 站官中 PV BV1p8nh61Efm 中配音频本地 large-v3 ASR（VAD 阈值 0.15）。
    # 全部英文参考行锚定，仅对应 trailer 台词出现才触发；encounters/be made 跨 cue 断行，用 ^ 锚定行首。
    # 通用词（我还是/打扰一下）不收，防跨片误伤。
    (r"\bdawn of change\b", "变革的黎明", "一切改变的开始"),
    (r"\bof what'?s to come\b", "害怕未来的未来", "成为未来的终局"),
    (r"^encounters\b", "遭遇", "邂逅"),
    (r"\b[Aa] choice\b", "一个选择", "一个抉择"),
    (r"^be made\b", "被制造出来", "做出"),
    (r"\bshall find new life\b", "将找到新生命", "将获得新生"),
    (r"aren'?t you forgetting\b", "但你是不是忘了什么", "还忘了点什么"),
    (r"\bbeyond their gaze\b", "在过去，超越了他们的视线", "在他们目光都无法触及的过去"),
    (r"\bend of the deal\b", "履行我的承诺", "履行着与你的交易哦"),
    (r"\bI know you'?re anxious\b", "我知道你很焦虑", "我知道你很着急"),
    (r"\bplan on dropping by\b", "我打算去看看", "也准备小小的放个风"),
    # Hydra=残星会成员代号（与 Eris/Phrolova 并列），官方中文未实装，保留英文不臆造九头蛇/海德拉：
    (r"\bHydra\b", "九头蛇", "Hydra"),
    # --- 2026-10-25 TRANSCENDO 单文件补丁回灌（源码此前未同步）---
    (r"\bCanorilla\b", "卡诺里拉", "坎特蕾拉"),
    (r"it's Cruel Games\b", "残酷游戏", "库洛游戏"),
    (r"\bArais\b", "阿赖斯", "阿布拉克萨斯"),
    (r"\bARais\b|\bARAIS\b", "阿莱斯", "阿布拉克萨斯"),
    (r"\b[Ll]oop\b.*\bwolf\b|\bwolf\b.*\b[Ll]oop\b", "Loop", "露帕"),
    (r"\b[Cc]arter\s+thers\b", "卡特", "卡提希娅"),
    (r"\b[Ff]allac[iy]", "法拉奇", "无归的谬误"),
    (r"\b[Ff]ouse", "福斯", "无归的谬误"),
    (r"\b[Ii]shmael\b", "以实玛利", "伊什梅尔"),   # 2026-11-04 目标形改对；同表的恒等条目已删
    (r"\blight\s+[Ll]ily\b", "光百合", "光之莉莉"),
    # ── 2026-11-07 补：本片 cue1244「对百合销量影响不大。是的」/ EN "doesn't affect Lily sales much."
    #   Lily=莉莉（鸣潮 3.8 新共鸣者；库洛 3.8 前瞻官方中文「莉莉」，国服媒体同证；
    #   本项目 data/ja.py 已记「官方中文=莉莉（片内一手 #2032/#2035 官方繁中）」）。
    #   「百合」是高频通用词（花卉/食品/俚语），按硬契约第 4 条**禁裸键**，
    #   只走 CONTEXT_MAP 英文参考行锚定；并配 EXCLUDE_CONTEXT["百合"] 防二次咬坏
    #   「光百合 / 光之莉莉」等既有正确形（terms-check 的 ctx 叠字检查查不出「百合」∉「莉莉」）。
    (r"(?-i:\bLily\b)", "百合", "莉莉"),
    # 2026-11-09 二次校准补：中文行直接保留英文 Lily（谷翻整词未译，本片 cue256/2977/2978）。
    # 上条锚 wrong=中文错形"百合"，咬不到英文残留；补 wrong="Lily"，参考行 \bLily\b 佐证。
    (r"(?-i:\bLily\b)", "Lily", "莉莉"),
    # 2026-11-08：Lili 是莉莉的英文 ASR 异形（3.8 Lily 前瞻片 cue66 实测「丽丽」）。
    # 只锚 Lili + 中文错形，不并入 Lily 的「百合」锚，避免复用「光百合」负例语义。
    (r"(?-i:\bLili\b)", "丽丽", "莉莉"),
    (r"(?-i:\bLili\b)", "莉丽", "莉莉"),
    # 2026-11-08 Jadealy 3.8：#39 "Lilies for Lily." 是「花 + 角色」双关。
    #   \bLily\b 锚会把「百合给百合」双改成「莉莉给莉莉」；EXCLUDE 的全行回滚
    #   又会把人工精确修好的「百合给莉莉」一并退回（历史铁律：负例非逐词回滚）。
    #   故改用幂等收口条：源形与终稿经锚后都到「莉莉给莉莉」，再统一收成「百合给莉莉」，
    #   保证「成品再跑一遍 = 0 改动」。
    (r"\blilies\s+for\s+lily\b", "莉莉给莉莉", "百合给莉莉"),
    # --- 2026-10-27 Back from Vacay 二次校准：歧义/短键走参考行锚定 ---
    (r"\bMorta\b|\bMohrta\b", "Morta", "默尔塔"),
    (r"\bWua\b", "Wua", "鸣潮"),
    (r"\bOcarina of Time\b|\bOcarine of Time\b", "陶笛", "时之笛"),
    (r"\bOcarina of Time\b|\bOcarine of Time\b", "时间之笛", "时之笛"),
    # 2026-11-02：锚点补 \bEnfield\b —— ASR 常吞掉 d 只给 Enfield，旧正则命不中导致
    # 「恩菲尔德」漏校（本片 #286/#3241/#3242 实测）。Enfield 亦可指李-恩菲尔德步枪，
    # 故保留「参考行须含 Enfield + 中文行须已出现恩菲尔德」双条件，不做裸键。
    (r"\bEndfield\b|\bEnfield\b|\bArk Knight's Endfield\b", "恩德菲尔德", "终末地"),
    (r"\bEndfield\b|\bEnfield\b|\bArk Knight's Endfield\b", "恩菲尔德", "终末地"),
    (r"\bNouni\b|\bNi no Kuni\b", "努尼", "二之国"),
    (r"\bHeart Seal\b|\bSeal song\b", "封印之歌", "HEARTSTEEL"),
    (r"\bWar of the Worlds\b", "战争之战", "世界大战"),
    (r"Nightmare Before", "噩梦", "《圣诞夜惊魂》"),
    (r"Nightmare Before", "Nightmare", "《圣诞夜惊魂》"),
    (r"for your name, Arkan Knights", "阿尔坎骑士", "Arkan Knights"),
    (r"for your name, Arkan Knights", "阿尔坎明日方舟", "Arkan Knights"),
    # --- 2026-10-27 3.X 巡演/EP 二次校准补漏 ---
    (r"\b(?:Solless|soul ?skin)\b", "小皮肤", "日灵"),
    (r"\bAlissium\b", "极乐", "向彼方行"),
    (r"\bAlissium\b", "伊利西姆", "向彼方行"),
    # --- 2026-10-27 鸣潮 5h47 巡演/EP 二次校准（CONTEXT）---
    (r"\bSeptimont?\b", "Septimon", "七丘"),
    (r"\bSeptimo\b", "Septimo", "七丘"),
    (r"\bJing\b.*\boutshines\b|\boutshines\b.*\bJing\b", "Jing", "景燃"),
    (r"\bEncor\b.*\barea\b|\barea\b.*\bEncor\b", "Encor", "安可"),
    (r"\bchat\.\s*Blade\b", "Blade", "《银翼杀手》"),
    (r"\bThat's (?:just )?Blade\b|\bBlade correct\b", "Blade", "《刀锋战士》"),
    # --- 2026-10-28 《索拉逐星舞台 第二季》reaction 片（同一片源）---
    #   错形均为通用中文词/短名，全部参考行锚定；已排除与既有 Chisa/千纱、Yuki/雪、
    #   Rover/流浪者 的重复。Daniela 旧注“=丹妮拉，非同一人，勿收”，本片只加
    #   “Daniela the teacher”窄锚（#141/#164 抽帧确认幼儿园老师是达妮娅）。
    (r"\bSolar Stage\b|\bSolar story stage\b", "太阳阶段", "索拉逐星舞台"),      # #592
    (r"\bSolar Stage\b|\bSolar story stage\b", "太阳故事阶段", "索拉逐星舞台"),  # #751
    (r"\bBecoming taboo\b", "变成禁忌", "渐成禁忌"),                              # #239 官方节目名
    (r"\bSavior from Royal Frostland\b", "皇家霜地", "罗伊冰原"),                 # #434
    (r"\bSavior from Royal Frostland\b", "皇家冰原", "罗伊冰原"),
    (r"\bthe new world live tour\b", "新世界巡演", "「致予新世界」巡演"),          # #581 官方节目名
    (r"\bLooping June\b|\bLupin June\b", "循环六月", "Loop in June"),             # #693/#704 官方曲名
    (r"\bLooper\b", "环形人", "露帕"),                                            # #33
    (r"\bLooper\b", "环形者", "露帕"),                                            # #33
    (r"\bLooper\b", "环形灯塔", "露帕"),                                          # #38
    (r"\bLoofa\b", "丝瓜络", "露帕"),                                             # #215
    (r"\bLupo\b", "卢波", "露帕"),                                                # #362
    (r"\bLupus world\b", "狼疮", "露帕"),                                         # #408 Lupus=Lupa's ASR
    (r"\bCarlotta\b", "卡洛塔", "珂莱塔"),                                        # #673
    (r"\bBrent\b", "布伦特", "布兰特"),                                           # #223/#224
    (r"\bDaniela the teacher\b", "丹妮拉", "达妮娅"),                             # #141 窄锚
    (r"\bMori\b", "森", "莫宁"),                                                  # #160 抽帧推断（星炬学院教授）
    (r"\bCamellia\b", "山椿地区", "《Camellia》"),                                # #284 长形先行（此处 Camellia 是曲名，非角色椿）
    (r"\bCamellia\b", "山椿", "椿"),                                              # #411/#415/#712/#742
    (r"\bDenia Kindergarten\b", "达妮娅幼儿园", "星炬幼儿园"),                    # #706 官方节目名 Startorch Kindergarten
    (r"\bStrider\b", "游侠", "隧者"),                                             # #521 中文“游侠踢”
    (r"\bYuno\b", "优诺", "尤诺"),                                                # “优诺”是品牌词，禁裸键
    (r"\bRovers\b", "流浪者", "漂泊者"),                                          # #5 复数形
    # --- 2026-10-28 《INSANE LORE DROPS…TRANSCENDO》737 cue ---
    #   通用词/短名一律参考行锚定（定论/洛娃/雷纳/泰图斯）。
    (r"\btheodians?\b|\bThrodian\b", "定论", "鸣式"),                            # #542
    (r"\bLova\b", "洛娃", "弗洛洛"),                                              # #155/#158
    (r"\bRena\b", "雷纳", "黎那汐塔"),                                            # #450
    (r"\bTeeta\b|\bTeta\b|\bTethus\b|\bTethys\b", "泰图斯", "泰缇斯"),            # #579
    # --- 2026-10-30 Jadealy《TRANSCENDO》reaction 片二次校准沉淀 ---
    #   Somnoire=心之集域：旧规则已把部分成品改成「索诺拉」，此处按英文行兜底回滚。
    (r"\bSomnoire\b|\bSom\s*Noir\b|\bSomnoir\b|\bSomnir\b", "索诺拉", "心之集域"),
    #   黑石=Tacetite：谷翻把 tacetite 译成「菱镁石/菱镁矿」。
    (r"\btacetites?\b|\btacetides?\b", "菱镁石", "黑石"),
    (r"\btacetites?\b|\btacetides?\b", "菱镁矿", "黑石"),
    #   2026-10-30《INSANE LORE DROPS》#256：谷翻把 tacetite 逐字直译成「斜斜晶石」。
    #   长键先行，否则 "斜晶石" 会把 "斜斜晶石" 咬成 "斜黑石"。
    (r"\btacetites?\b|\btacetides?\b", "斜斜晶石", "黑石"),
    (r"\btacetites?\b|\btacetides?\b", "斜晶石", "黑石"),
    #   残象=Tacet Discord：谷翻把 tacet discourse 译成「残象话语」。
    (r"\btacet\s+discourses?\b", "残象话语", "残象"),
    #   声痕=Tacet Mark：ASR 把 tet marks 听成「春节标记」。
    (r"\btet\s+marks?\b|\btac[ei]t\s+marks?\b", "春节标记", "声痕"),
    (r"\btet\s+marks?\b|\btac[ei]t\s+marks?\b", "新年标记", "声痕"),
    #   纯白之塔=White Tower（鸣式）；「白塔」是通用词，只在英文行命中时纠正。
    (r"\bWhite Tower\b", "白塔", "纯白之塔"),
    (r"\bWhite Tower\b", "白色之塔", "纯白之塔"),
    #   会监=Overseer（残星会五会监）；监工/监督者/监督员 均为通用词，只在英文行命中时纠正。
    (r"\boverseers?\b", "监工", "会监"),
    (r"\boverseers?\b", "监督者", "会监"),
    (r"\boverseers?\b", "监督员", "会监"),
    #   Shorty Bear = Shorekeeper 的 ASR 误听（2026-10-30《INSANE LORE DROPS》#400
    #   谷翻作「小熊的蝴蝶」；蝴蝶是守岸人的标志）。「小熊」是通用词，只在英文行命中时纠正。
    (r"\bShorty\s+Bear'?s?\b", "小熊", "守岸人"),
    # --- 2026-10-30 鸣潮 3.5 主线 reaction（8126 cue，英语原声+谷翻）---
    # 夜归(Midnight Rangers)：裸键「午夜→月见夜」是明日方舟干员名，跨游戏误伤；
    #   英文行命中时把已替换出的「月见夜」回滚为「夜归」。
    (r"\bMidnight\s*Rangers?\b", "月见夜", "夜归"),
    (r"\bMidnight\s*Rangers?\b", "午夜游侠", "夜归"),
    # 秧秧(Yangyang)：谷翻把拆写人名原样保留；Yap Yap 是主播对她的昵称。
    (r"\bYang\s*yang\b|\bYap\s*Yap\b", "杨阳", "秧秧"),
    (r"\bYang\s*yang\b|\bYap\s*Yap\b", "杨洋", "秧秧"),
    (r"\bYang\s*yang\b|\bYap\s*Yap\b", "杨莹", "秧秧"),
    (r"\bYang\s*yang\b|\bYap\s*Yap\b", "杨宇", "秧秧"),
    # 穗穗(Suisui)：ASR 把姓名拆成 "Sui Sui"，谷翻留拉丁或音译成「隋岁/隋河」。
    (r"\bSui\s*Sui\b", "隋岁", "穗穗"),
    (r"\bSui\s*Sui\b", "隋河", "穗穗"),
    # 洛瑟菈(Lucilla) 被学习库规则并成「陆·赫斯·伊拉」（两个角色混为一人），按 Lucilla 锚定回滚。
    (r"\bLuc\s*illa\b|\bLucilla\b", "陆·赫斯·伊拉", "洛瑟菈"),
    # 华胥院 被「学院→星炬学院」二次替换后的形态回滚。
    (r"\bHu\s*ash\s*u\b", "胡阿什星炬学院", "华胥院"),
    # --- 2026-10-30 r2 官方名复核（3.5 玄方篇）---
    # 天工部(Sky works，玄方地界官方区域名)：谷翻按 works 直译成「天工坊」。
    (r"\bSky\s*works?\b|\bSkyworks\b", "天工坊", "天工部"),
    # 苇原(Ashinohara)：ASR 把地名拆成 "Ash in ohara"，谷翻译成「阿什」。
    (r"\bAsh\s*in\s*ohara\b|\bAshinohara\b", "阿什", "苇原"),
    # 穗波市(Honami/Hanami City)：谷翻音译成「韩美市」。
    (r"\bHan\s*ami\b|\bHon\s*ami\b", "韩美市", "穗波市"),
    # 方擎西峰 / 玄幽东岳（玄方地界官方区域名）：谷翻按 Fang/Xuan Peaks 直译。
    (r"\bWestern\s+Fang\s+Peaks?\b", "西玄峰", "方壶西峰"),  # 2026-11-10 BWIKI 核实：官方写法=方壶西峰，旧 target「方擎西峰」为误写
    (r"\bEastern\s+(?:Xuan|Sh\s*uan)\s+Peaks?\b", "东玄峰", "玄幽东岳"),
    # 灼樱巫女(Miko of Flaming Sakura)：官方中文为「灼樱」，谷翻作「绯樱」。
    (r"\bMiko\s+of\s+Fl\s*aming\s+Sakura\b", "绯樱巫女", "灼樱巫女"),
    # Wardens（玄方巡守）被跨片规则改写成「守岸人」（Shorekeeper），按英文锚定回滚。
    (r"\bWardens?\b", "守岸人", "巡守"),
    # Shang fang Hold 实为玄方城（片中只有这一座 Hold）。
    (r"\bShang\s*fang\s+Hold\b", "上方堡", "玄方城"),
    # Scar（伤痕，残星会成员）被音译成「疤痕」。
    (r"\bScar\b", "疤痕", "伤痕"),
    # --- 2026-11-02 鸣潮 Reaction Part 1 二次校准：以下错形全是**通用中文词**，
    #     按硬契约第 4 条禁入裸键表，只能靠参考行英文佐证。追加在本表**末尾**，
    #     使其天然晚于被锚定的肇事条目（CONTEXT_MAP 按列表顺序执行）：
    #     :1601 (\bYang\b,杨,秧秧)、:1269-1270 puppet→机傀、:2111-2113 overseers、实体投影 ctx。
    (r"\bcharacters?\b", "字符", "角色"),          # #3046/#3167/#3394 等 7 处 character→字符
    (r"\bJing\s?Jo\w*\b|\bJingjo\b|\bJingo\b|\bJinzhou\b", "靖国神社", "今州"),
    # ↑ 谷翻把 ASR 的 Jingjo 整词译成「靖国神社」（#420 实测），属**严重错译**，必须锚定回正。
    (r"\bJing\s?Jo\w*\b|\bJingjo\b|\bJingo\b", "Jinzhou", "今州"),
    # ↑ 兜旧「拉丁→拉丁」归一化留下的 Jinzhou 残留（#881）。:75 已改目标，此处再兜一层。
    (r"\bSaving\s+Light\b", "节能灯", "《Saving Light》"),
    # ↑ 谷翻把 saving light 译成「节能灯」（#280 实测）。官方题名保留英文：先约电台EP0「Saving Light」。
    (r"\bacolytes?\b|\bPhoebe\b", "侍僧", "见习教士"),
    # ↑ 菲比官方身份＝见习教士（隐海修会），非「侍僧」（#1763/#1832 实测）。
    (r"\bImperator\b", "大君", "英白拉多"),
    # ↑ Sentinel Imperator＝岁主英白拉多（黎那汐塔的岁主，名词注释）；「大君」是日译腔（#1739）。
    (r"\bImperator\b", "皇帝", "英白拉多"),
    # ↑ 2026-11-19 3.8 完整片 cue890 实测「仿佛皇帝会允许…」；官方中文＝英白拉多。
    (r"\bChana\b|\bCiaccona\b", "查娜", "夏空"),
    # ↑ 夏空官方 EP「我们依旧歌唱」，#2284 实测「查娜」。⚠ 不做裸键：查娜是通用音译名。
    (r"\b(?:Kartia|Kartilla|Karthia|Cartethyia)\b", "卡地亚", "卡提希娅"),
    # ↑ 卡地亚是 Cartier 官方中文（奢侈品牌），禁裸键；须参考行 Kartia/Kartilla 佐证（#2746）。
    #   ⚠ 2026-11-02 纠错：上一版写成 \bKartil?ia\b，展开要求 Karti+ia 共 7 字符，
    #   而实际 Kartia 只有 6 字符，**永远匹配不上**（候选基线实测「卡地亚」残留）。
    #   枚举 ASR 形，别用可选字符凑拼写。
    (r"\bLing\s*Yang\b|\bLingyang\b", "凌秧秧", "凌阳"),
    # ↑ 兜 :1601 裸键 Yang→秧秧 把「凌杨」咬成「凌秧秧」（#616 实测）。wrong 必须写**被咬坏之后**的形态。
    (r"\boverseers?\b", "大监", "会监"),
    # ↑ Lord Overseer＝会监（残星会职位）；「大监」是本片二次校准中发现的新错形（#1072）。
    (r"\bpuppeteer", "机傀", "傀儡"),
    # ↑ 兜 :1269-1270 把 puppeteering 译成崩铁词「机傀」的产出。实测本片是「机傀动画」(#1090)
    #   与「机傀戏」(#2080)，只收「机傀师」覆盖不到，故 wrong 用 机傀、由参考行 \bpuppeteer 限定。
    #   真正的鸣潮「机傀」（参考行 Auto Puppet / puppet）不落在此锚下，不会被误改；
    #   也因此**不建裸键** 机傀→傀儡（会咬 :645 汽车傀儡→机傀 / :722 自动木偶→机傀 的产出）。
    # --- 2026-11-04 SenWarchief《Wuthering Waves Reaction! Character and Area Songs,
    #     ver 3.5 - 3.7》沉淀（574 cue，英语原声 + 谷翻，bi）。官方依据与逐条考证见片源目录
    #     `-校准说明.md`；曲名一律官方中文 + 书名号，不并注英文。
    # 曲名错译/ASR 误听 → 官方中文曲名。**全部走参考行英文锚，禁裸键**：
    #   清晰度/面纱/野火/等值/进入 都是通用中文词，裸键必误伤（硬契约第 4 条）。
    (r"\bClarity of the\s+Transcendent\b", "超越的清晰度", "《清仙谣》"),
    #   ↑ 玄方篇 OST Vol.2《云影仙迹》清宵角色主题曲，官方中文《清仙谣》(Apple Music 国区 6803333112)。
    (r"\bDreaming\s+(?:Vale|Veil|Vail)\b", "梦中的面纱", "《溪山入梦》"),
    #   ↑ 玄方篇 OST Vol.3《朝月听尘》梦州区域曲《溪山入梦》；ASR 把 Vale 听成 Veil，
    #   谷翻遂译作「面纱」。⚠ 与 :674-676 的官方名「务安面纱」(Muan Veil) 无关，只在本锚下生效。
    #   ⚠ 2026-11-04 首版误写 `Va(?:il|le)`，展开只认 Vail/Vale、**认不到实际 ASR 形 Veil**
    #   （真片回归实测 #388 零命中才发现）。枚举完整词形，别用可选字符凑拼写（同 :2213 Kartia 判例）。
    (r"\bInto the\s*wild\s*fire\b|\bInto\s+Xuanfang\b", "进入野火", "《踏玄方》"),
    #   ↑ 玄方篇 OST Vol.1《万声弥新》器乐曲《踏玄方》；ASR 把 Xuanfang 听成 "wild fire"。
    (r"\bIsodes\b|\bEisodus\b", "等值", "《定玄》"),
    #   ↑ 3.5 玄方区域主题曲《定玄》(Eisodus，黄霄雲)；ASR 听成 Isodes，谷翻译作「等值」。
    (r"\bOld\s+Shin\s+and\s+Moon\b|\bOde\s+to\s+Hsin\b", "老心月狐和月亮", "《心月辞》"),
    (r"\bOld\s+Shin\s+and\s+Moon\b|\bOde\s+to\s+Hsin\b", "老辛和月亮", "《心月辞》"),
    #   ↑ 3.7 心 EP 官方中文《心月辞》；ASR 把 Hsin 听成 Shin，:1553 辛系锚先咬成「心月狐」
    #   ⇒ 两条 wrong 分别覆盖咬前/咬后形态，**长形态（咬后）那条在前**（CONTEXT_MAP 按列表序执行）。
    #   ⚠ 同片 #436 参考行只有单词 "Shin."：3.7 语境指新任岁主「心」、历史片（2026-10-05/10-10）
    #   指「心月狐」，单行无法判别 ⇒ **不做表规则也不加 EXCLUDE 负例**（负例会把历史片一起翻掉），
    #   只逐 cue 覆盖。删 :1553/:1554 同理禁止。
    # 歌词锚：《定玄》**有官方英文词**（Forts / Oil Li，同专辑第 2 曲 Eisodus），第一行
    #   "Time fleets over the fort like a kite in the wind" ⇔ 官方中文「鸢鸟起 轻点流云 画一城涟漪」。
    #   ASR 听成 "like a guiding wind"，谷翻出「像一股引导风一样越过堡垒」。
    #   ⚠ 第二段同位置是「细雨穿檐 拢一池涟漪」（池非城）；本锚只收实测错形串，不做泛化。
    (r"\bguiding\s+wind\b|\bkite\s+in\s+the\s+wind\b", "像一股引导风一样越过堡垒",
     "鸢鸟起 轻点流云 画一城涟漪"),
    # 角色名 ASR 形 → 官方中文（同样必须英文锚佐证）。
    (r"\bQing\s+Shao\b", "青少", "清宵"),                # 谷翻把 Qing Shao 缩成「青少」
    (r"\bYa\s+Ya\b", "丫丫", "秧秧"),                    # 秧秧(Yangyang) 的昵称式 ASR 形
    (r"\bYoung\s*young\b|\bYang\s*yang\b|\bYap\s*Yap\b", "年轻年轻", "秧秧"),
    #   ↑ 谷翻把 "Young young"（Yangyang 的 ASR 形）直译成「年轻年轻」。wrong 与
    #   :2161-2165 的 杨阳/杨洋/杨莹/杨宇 各族不同，不互咬。
    (r"\bSuisei\b", "水成", "穗穗"),                     # 穗穗(Suisui) 另一 ASR 形；负例见 EXCLUDE_CONTEXT
    (r"\bShiori\b", "沙织", "诗织·诺薇拉"),
    #   ↑ hololive English -Advent- 的 Shiori Novella，官方中文「诗织·诺薇拉」。
    #   判据：全 Hololive Production 罗马字为 Shiori 的**仅此一人**（JP 侧只有紫咲シオン、
    #   獅白ぼたん=Shion，无 しおり；holostars 村野しとり 罗马字是 Shitori 且本身男性，
    #   "gender bend" 讲不通）。其招牌造型即黑白不对称发，与鸣潮景燃同构。
    #   ⚠ 本片谷翻根本没译该词（中文行是拉丁 "Shiori"），本锚只兜「被音译成沙织」的情形。
    # 游戏名与通用术语。
    (r"\bWoWa\b|\bWoW\b", "呃哇", "鸣潮"),
    #   ↑ 谷翻把 "WoWa" 整词漏译成「呃哇」；裸键 WoWa→鸣潮 管保留拉丁的情形，本锚管漏译形态。
    (r"\bgacha\b", "扭蛋", "抽卡"),
    #   ↑ "gacha game" 谷翻作「扭蛋游戏」；中文社区与官方口径通行「抽卡」。⚠ 不建裸键
    #   扭蛋→抽卡（扭蛋是通用词，实体周边语境会误伤）。
    (r"\bHonkai\s+Impact\b", "崩坏冲击", "崩坏"),
    #   ↑ "Honkai Impact" 谷翻直译「崩坏冲击」，官方中文系列名无「冲击」二字。
    # --- 2026-11-06 All 60 Gacha Animations REACTION（英语原声 + 微软翻译）：全部走参考行锚定 ---
    #   共同点：错形本身是**常用中文词**，裸键必伤他片，所以只让参考行的拉丁名作证据。
    (r"\bB?ankai\b", "一家进化银行", "进化的卍解"),
    (r"\bB?ankai\b", "银行", "卍解"),
    #   ↑ 《BLEACH》Bankai 官方中文=卍解；微软翻译按 bank 译成「银行」。本片 #436 实测
    #   「鲁奇亚的银行，一家进化银行」。**长形态那条必须在前**：CONTEXT_MAP 按列表序执行，
    #   若先跑短锚会留下「一家进化卍解」的畸形。
    (r"\bRukia\b", "鲁奇亚", "露琪亚"),
    #   ↑ Rukia 官方中文=露琪亚。本片 #306 已是正形、#436 却作「鲁奇亚」⇒ 同专名异形，收锚。
    (r"\bHuaxi\b|\bHuaxu\b", "华溪星炬学院", "华胥"),
    (r"\bHuaxi\b|\bHuaxu\b", "华溪", "华胥"),
    #   ↑ 官方机构=华胥研究院（bilingual.py:1114 已收 "Huaxu Academy"；entities_part2.py 的
    #   「华胥研究院安全科」、维基「鸣潮角色列表」同证；白芷官方初奏逐字「华胥研究员，白芷。」）。
    #   ASR 把 Huaxu 听成 Huaxi ⇒ 同一机构。
    #   ⚠ 第一条 wrong 是**通用锚 \bAcademy\b 的产物形**：它先把「华溪学院」咬成「华溪星炬学院」，
    #   故必须按「咬后形态」再兜一次（咬后长形在前）；根因负例见 EXCLUDE_CONTEXT 的「学院」条。
    (r"\bDan\s+Heung\b|\bDan\s+Hyun\b|\bDan\s+Heng\b", "丹香", "丹恒"),
    (r"\bDan\s+Heung\b|\bDan\s+Hyun\b|\bDan\s+Heng\b", "丹贤", "丹恒"),
    #   ↑ 星穹铁道丹恒；微软翻译把 Dan Heng 落成常用汉字「丹香/丹贤」（本片 #37/#38，主播自己
    #   就在纠正读音 'Not Dan Hyun, sorry'）。丹香/丹贤是中文好词，禁裸键。
    # --- 2026-11-06 奏咲ルリ《鸣潮 3.2 PV 鉴赏会》（日语原声，3164 cue）二校回灌 ---
    #   シリカ（ASR 把 西格莉卡 シグリカ 缩读成 シリカ，谷翻按矿物义直译「硅藻土」，#309）。
    #   ⚠ 「硅藻土」是正常矿物词，**禁裸键**（硬契约第 4 条）；只走参考行锚定，并配
    #   EXCLUDE_CONTEXT 负例（同 2026-10-30「经纪人/雾霾只走锚定」判例）。
    (r"シリカ|シグリカ", "硅藻土", "西格莉卡"),
    # --- 2026-11-07 Velo City Extra《THESE ARE LIKE MOVIES! First Time Reacting to Wuthering Waves Cinematics》二校回灌 ---
    #   本片参考行是**日语**（英语原声→日语机翻→谷翻中文）：2026-09-08 NIKKE 三短片片沉淀的英文锚
    #   （\bWuthering\b→呼啸山庄、\bJinshi\b、\bJinzhou\b）在本片一个字都咬不到，术语基线只命中 3 处。
    #   故给同一批专名补**日语锚定**同义条；既有英文锚不动（两种片源各走各的）。
    #   ⚠ 错形侧是地名/神话人物/常见人名/普通短语（济阳=山东地名、金赛⊂韩国演员「金赛纶」、嫦娥=神话人物、
    #   琪琪=常见人名、老板歌=普通短语、谐振器=声学术语）⇒ 按硬契约第 4 条一律**禁裸键**，只走参考行锚定。
    (r"嵐が丘", "呼啸山庄", "鸣潮"),                       # Wuthering Waves 被谷翻直译成小说名（#64）
    (r"ジヤン", "济阳", "忌炎"),                           # Jiyan 的日语 ASR（#92）
    (r"ジン・セイ|ジンセイ", "金赛", "今汐"),              # Jinhsi 日语 ASR（#107/#125）
    (r"ジン・セイ|ジンセイ", "Jin Sei ", "今汐"),          # 同一 ASR 在中文行里残留的拉丁形（#125，带尾空格防留空）
    (r"ジン・セイ|ジンセイ", "Jin Sei", "今汐"),           # 兜底：行尾/无空格形态
    (r"ジンジョ", "金乔", "今汐"),                         # 同一 ASR 的另一种听法（#113/#116）
    (r"自信を持って前進", "嫦娥", "长离"),                # 1.1 篇 ASR 把 Changli 听成嫦娥（#151）
    (r"自信を持って前進", "改变", "长离"),                # 同句谷翻把专名当动词译成「改变」（#151 实际源形）
    (r"チーチー", "琪琪", "七七"),                         # 原神七七串场（#169）
    (r"ボス曲", "老板歌", "Boss曲"),                       # boss theme 直译（#47）
    (r"共鳴器", "谐振器", "共鸣者"),                       # Resonator（#19）
    (r"\dつ星選手|プレーヤー", "球员", "角色"),            # 「五星选手/プレーヤー」直译（#91/#108）
    (r"予告編", "拖车", "宣传片"),                         # trailer（英文锚 \btrailer\b 的日语等价条）
    (r"夜明けがやってきた", "黎明已经到来", "《天明》"),   # Dawn Arrives 官方中文《天明》（#182）
    # --- 2026-11-07 鸣潮 3.8 开发者直播 reaction 二校（MarcoMeatball，英语原声，2699 cue）---
    # Somnoire 家族：谷翻把 Somoir/Sonoir/Sonor/Sonora/sonar/somir/sumoir 分别译成
    #   索莫尔/索米尔/索诺拉/声纳/相扑(者)。官中=心之集域（2026-10-30 已裁定）。
    #   错形本身是常用词（声纳/相扑）或墨西哥州名（索诺拉）⇒ 禁裸键，只走英文锚定。
    (r"(?i)\b(?:Somnoire|Somnoir|Somnir|Somoir|Sonoir|Sonor|Sonora|sonar|somir|sumoir)\b",
     "索诺拉", "心之集域"),
    (r"(?i)\b(?:Somnoire|Somnoir|Somnir|Somoir|Sonoir|Sonor|Sonora|sonar|somir|sumoir)\b",
     "声纳", "心之集域"),
    (r"(?i)\b(?:Somnoire|Somnoir|Somnir|Somoir|Sonoir|Sonor|Sonora|sonar|somir|sumoir)\b",
     "相扑者", "心之集域"),
    (r"(?i)\b(?:Somnoire|Somnoir|Somnir|Somoir|Sonoir|Sonor|Sonora|sonar|somir|sumoir)\b",
     "相扑", "心之集域"),
    # gotcha/gacha 抽卡语境：本片谷翻把 gotcha 译成 陷阱/陷阱游戏/陷阱玩家/陷阱空间。
    #   CONTEXT_MAP 按列表顺序执行 ⇒ 长形在前、裸「陷阱」最后。
    (r"\bgot?cha\b|\bgacha\b", "陷阱游戏", "抽卡游戏"),
    (r"\bgot?cha\b|\bgacha\b", "陷阱玩家", "抽卡玩家"),
    (r"\bgot?cha\b|\bgacha\b", "陷阱空间", "抽卡游戏圈"),
    (r"\bgot?cha\b|\bgacha\b", "陷阱", "抽卡"),
    # 2026-11-08：鸣潮 bi 语境把已统一的「抽卡」再收敛到官中「唤取」。
    # 必须同参考行另见明确鸣潮锚，通用 gacha games 保持「抽卡」（Lily 3.8 片 cue92 人工处理）。
    (r"(?=.*\b(?:gacha|convene)\b)(?=.*\b(?:wuthering|wuwa|resonator|rover|lily|hiyuki|phoebe|cartethyia|shorekeeper|solaris|jinzhou|huanglong)\b)",
     "抽卡", "唤取"),
    # Star Rail（星穹铁道）：裸「星轨」不入表——本片 #617 的 star path 是抽卡赠礼，不是 Star Rail。
    (r"\bStar\s*Rail\b|\bStarrail\b", "星轨铁路", "星穹铁道"),
    (r"\bStar\s*Rail\b|\bStarrail\b", "星轨", "星穹铁道"),
    # Tinari=提纳里（原神）；「田霏宇」是 UCCA 馆长 Philip Tinari 的中文名（机翻知识库撞车）
    (r"\bTinari\b", "田霏宇", "提纳里"),
    # Raiden Shogun=雷电将军（ASR 作 Ryden Shogun，谷翻成「莱登将军」）
    (r"\b(?:Raiden|Ryden)\s+Shogun\b", "莱登将军", "雷电将军"),
    # Inazuma=稻妻（谷翻按本意译成「闪电」）
    (r"\bInazuma\b", "闪电", "稻妻"),
    # Huanglong=瑝珑（ASR 作 Han Long/Juan Long/Hongong/Hanong）
    (r"\bHuanglong\b|\bHan\s*Long\b|\bJuan\s*Long\b|\bHongong\b|\bHanong\b", "韩龙", "瑝珑"),
    (r"\bHuanglong\b|\bHan\s*Long\b|\bJuan\s*Long\b|\bHongong\b|\bHanong\b", "弘工", "瑝珑"),
    (r"\bHuanglong\b|\bHan\s*Long\b|\bJuan\s*Long\b|\bHongong\b|\bHanong\b", "哈农", "瑝珑"),
    # Spectro=衍射（元素名；「光谱」是通用物理词）
    (r"\bSpectro\b", "光谱", "衍射"),
    # Resonance=共鸣（鸣潮核心术语；「共振」是通用物理词）
    (r"\bresonance\b", "共振能力", "共鸣能力"),
    # Metaphor: ReFantazio=《暗喻幻想》；「隐喻」是通用修辞词。
    # 2026-11-08 收紧：必须同参考行另见 ReFantazio/Atlus，普通 metaphor 不再误改（3.8 Lily 片 cue45 实证）。
    (r"(?=.*\bMetaphor\b)(?=.*\b(?:Re\s*Fantazio|Atlus)\b)", "隐喻", "《暗喻幻想》"),
    # 第二索拉学院：3.8 活动「Second Solaris Academy」官中公告统一作「第二索拉学院」。
    (r"\bSecond\s+Solaris\s+Academy\b|\bSecond\s+Coming\s+of\s+Solaris\b", "第二索拉里斯学院", "第二索拉学院"),
    # 通用 \bAcademy\b→星炬学院 会把上一行的产物二次咬成「第二索拉星炬学院」，此处收口。
    (r"\bSecond\s+Solaris\s+Academy\b|\bSecond\s+Coming\s+of\s+Solaris\b", "第二索拉星炬学院", "第二索拉学院"),
    # Paimon=派蒙（ASR 作 Palon）；「帕隆」同时是藏语地名「帕隆藏布」用字
    (r"\bPalon\b|\bPaimon\b", "帕隆", "派蒙"),
    # tribalism=阵营对立（「部落主义」是人类学术语）
    (r"\btribalism\b", "部落主义", "阵营对立"),
    # --- 2026-11-07 鸣潮 OST 6 reaction（Yuuma，英语原声 + 谷翻，331 cue）二校回灌 ---
    #   曲名一律官方中文 + 书名号（官方名见 music.py `_MUSIC_WW` / `_MUSIC_WW_BGM`）。
    #   错形侧不是通用中文词就是拉丁残留 ⇒ 按硬契约第 4 条禁裸键，只走参考行英文锚定。
    #   依据：萌娘百科《Saving Light（致新世界）》+ QQ音乐/酷我「致新世界 Saving Light」；
    #         《鸣潮》黎那汐塔篇 OST Vol.7《无名长诗》（Apple Music 国区 1824610259）；
    #         萌娘百科译名对照表 先约电台=Pioneer Podcast（日 先駆ラジオ / 韩 선약 방송국）。
    # Saving Light＝《致新世界》：谷翻四态 节能灯/节能/节约光线/拯救光明，拉丁原形亦未译。
    #   长形在前（CONTEXT_MAP 按列表序执行）：节能灯→节约光线→拯救光明→节能→《》→拉丁。
    #   ⚠ 带书名号的形态必须排在裸形之前：裸形会替换书名号**内部**，产出《《…》》双括号
    #   （本片 #136「《拯救光明》」实测）。四态各配一条括号形。
    (r"\bSaving\s*Light\b", "《节能灯》", "《致新世界》"),
    (r"\bSaving\s*Light\b", "《节约光线》", "《致新世界》"),
    (r"\bSaving\s*Light\b", "《拯救光明》", "《致新世界》"),
    (r"\bSaving\s*Light\b", "《节能》", "《致新世界》"),
    (r"\bSaving\s*Light\b", "《Saving Light》", "《致新世界》"),
    (r"\bSaving\s*Light\b", "节能灯", "《致新世界》"),
    (r"\bSaving\s*Light\b", "节约光线", "《致新世界》"),
    (r"\bSaving\s*Light\b", "拯救光明", "《致新世界》"),
    (r"\bSaving\s*Light\b", "节能", "《致新世界》"),
    (r"\bSaving\s*Light\b", "Saving Light", "《致新世界》"),
    # Dancing Through Fantasies＝《悠忽舞于梦中》（罗蕾莱飞行挑战 BGM，人声曲）。
    (r"\bDancing\s+Through\s+Fantas(?:y|ies)\b", "《Dancing Through Fantasies》",
     "《悠忽舞于梦中》"),
    (r"\bDancing\s+Through\s+Fantas(?:y|ies)\b", "舞蹈穿越幻想", "《悠忽舞于梦中》"),
    (r"\bDancing\s+Through\s+Fantas(?:y|ies)\b", "舞动着幻想", "《悠忽舞于梦中》"),
    (r"\bDancing\s+Through\s+Fantas(?:y|ies)\b", "《舞动幻想》", "《悠忽舞于梦中》"),
    (r"\bDancing\s+Through\s+Fantas(?:y|ies)\b", "舞动幻想", "《悠忽舞于梦中》"),
    # Chains of Oath, Echoes of Promise＝《誓约之枷，应许之愿》（#242 标题、#279 歌词碎片）。
    #   ⚠ 「回声→声骸」是更早的 BILINGUAL 键（Echo=声骸，鸣潮核心术语），
    #   故 承诺的声骸/《承诺的声骸》 必须同时登记，否则本锚在基线跑完后已不命中（#242 实测）。
    (r"\bEchoes\s+of\s+Promise\b", "《承诺的声骸》", "《誓约之枷，应许之愿》"),
    (r"\bEchoes\s+of\s+Promise\b", "《承诺的回声》", "《誓约之枷，应许之愿》"),
    (r"\bEchoes\s+of\s+Promise\b", "承诺的声骸", "《誓约之枷，应许之愿》"),
    (r"\bEchoes\s+of\s+Promise\b", "承诺的回声", "《誓约之枷，应许之愿》"),
    (r"\bchains?\s+of\s+oaths?\b", "誓言的链条", "誓约之枷"),
    # Oath to the Nameless Martyr＝《致以无名的抗争者》（《无名长诗》曲1，人声）。
    (r"\bOath\s+to\s+the\s+Nameless\s+Martyr\b", "无名烈士的誓言", "《致以无名的抗争者》"),
    # A Clash of Water and Fire＝《泪焰终响》（《无名长诗》曲16，器乐）。
    #   #92 参考行只剩 "of Water and Fire."（前半被切到上一条 cue），故补行尾锚形态。
    (r"\bClash\s+of\s+Water\s+and\s+Fire\b|\bof\s+Water\s+and\s+Fire\.?\s*$",
     "水与火", "《泪焰终响》"),
    # When the Bird Glides Across the Sky＝《当飞鸟划过天空》。
    (r"\bWhen\s+the\s+Bird\s+Glides?\b", "《当鸟儿滑翔时》", "《当飞鸟划过天空》"),
    (r"\bWhen\s+the\s+Bird\s+Glides?\b", "当鸟儿滑过天空时", "《当飞鸟划过天空》"),
    # 先约电台＝Pioneer Podcast（游戏内的电台/厂牌频道，非「先锋播客」）。
    (r"\bPioneer\s+Podcast\b", "先锋播客", "先约电台"),
    # WoWa/WuWa/Woobles＝鸣潮：谷翻漏译成「哇哇」、音译成「伍布尔斯」，或保留拉丁原形。
    (r"\bWoWa\b|\bWuWa\b|\bWoobles\b", "哇哇", "鸣潮"),
    (r"\bWoobles\b", "伍布尔斯", "鸣潮"),
    (r"\bWoWa\b|\bWuWa\b", "WoWa", "鸣潮"),
    # 《直到下次再见》＝Dasvidaniya（达妮娅 EP3.3，官方 credit Cxssidy 演唱 / Crywolf 制作）；
    #   ASR「Denia, Madania」实为 Denia, Dasvidaniya（NGA 实证俄语「再见」谐音彩蛋）。
    (r"\bMadania\b|\bDasvidaniya\b", "Madania", "《直到下次再见》"),
    (r"\bDenia\b", "Denia", "达妮娅"),
    # Ru＝鸣潮（上下文推断，中高置信）：#65 "the vocalists they have for Ru"、
    #   #91 "Ru song along with Denia…" 均合 WuWa 语义；同片他处 ASR 作 WoWa/Woobles。
    #   ⚠ 只收这两条限定锚，不建裸 \bRu\b（Ru 亦可能是人名缩写或他作专名）。
    (r"\bRu\s+song\b", "Ru Song", "鸣潮歌曲"),
    (r"\bfor\s+Ru\b", "Ru 的", "鸣潮的"),
    (r"\bfor\s+Ru\b|\bRu\s+song\b|\bRu\s+content\b", "Ru", "鸣潮"),
    # #91 句末 "and Clash" 的拉丁残留（同句 Madania 之后）。
    (r"\band\s+Clash\s*$", "Clash", "《泪焰终响》"),
    # 「doesn't have many views」＝没多少播放量：本片 #137 被旧键译成「没有太多的次」。
    (r"\bmany\s+views\b|\bthe\s+views\b", "太多的次", "太多播放量"),
    # --- 2026-11-07 《ソラリス・スターリーステージ Season 2》日语 reaction 片二校沉淀 ---
    #   鷺原鈴音 476 cue，日语原声 + 谷翻中文（bi）。本片实测错形，全部参考行锚定、禁裸键：
    #   菜鸟君（名長君=鳴潮 ASR）、阿尔托/阿尔（アルト=秋水）、拉海莱（ラハイロイ）、
    #   里纳西（リナシ）、Cartesia（カルテジア）、开始短/开始上幼儿园（スタートーチ幼稚園）。
    #   千咲的「千咲n」残留由 Entity('千咲') 补 "Chi-san" 变体修复（长键先行）。
    (r"名長君|鳴潮", "菜鸟君", "鸣潮"),
    (r"スタートーチ幼稚園|スタートちよち", "开始短", "星炬幼儿园"),
    (r"スタートーチ幼稚園|スタート幼稚園", "开始上幼儿园", "星炬幼儿园"),
    (r"アルト|アールト", "阿尔托", "秋水"),
    (r"アル(?:のキャラ|は|が)", "阿尔", "秋水"),
    (r"ラハイロイ?", "拉海莱", "拉海洛"),
    (r"リナシ", "里纳西", "黎那汐塔"),
    (r"カルテジア", "Cartesia", "卡提希娅"),

    # --- 2026-11-09 WuWa 3.8 Looks REACTION 片三轮回灌（二次校准以官方中文为依据）---
    # 本片交付 5 条补丁中 4 条（#311/#320/#385/#511）是词表未覆盖的漏校根因，逐条沉淀；
    # 错形全部取自片内实证、锚取英文参考行，防跨片误伤（无证据不改、禁裸键）。
    (r"\bChang\s*Li\b", "张莉", "长离"),
    #   ↑ #385「我的天啊，张莉看起来太性感了」EN "Chang Li looks hot as fuck"——
    #     长离=鸣潮共鸣者（wiki.biligame.com/wutheringwaves 共鸣者/长离，今州令尹参事/瑝珑）。
    #     原表仅 \bChang\s+Lee\b→「张李」（见 2239 区），漏了 Li 形与片内错形「张莉」。
    #     歧义由中文错形限定（真名张莉的拼音是 Zhang Li，英文不会写 Chang Li）。
    #     ⚠ \s* 而非 \s+：_ref_for_match 会把 "Chang Li" 重组为 "ChangLi"（known 词表
    #       命中 changli，2026-11-09 实测 ref_m='…ChangLi looks hot.'），带 \s+ 必失配。
    (r"\bSuise\s*i\b", "Suise i", "穗穗"),
    #   ↑ #311「一个 Suise i」拉丁 ASR 碎片残留（gloss §2 拉丁须译出）；穗穗=3.5 共鸣者
    #     （Suisui，L534 区沉淀），与 L2458 wrong="水成" 族同锚互补（该条只咬"水成"形）。
    #     同复刻列举内有官方角色秧秧（#313 Yang Yang rerun），鸣潮语境排除 hololive 星街彗星；
    #     EXCLUDE 尾部同日段带同组负锚（EXCLUDE 按 wrong 键匹配，新错形必须自带）。
    (r"\bCamellia\b", "Camellia", "椿"),
    #   ↑ #320「您可以选择Camellia」EN "You can choose from Camellia"——椿=Camellia
    #     （L864 "Cam ellia"→椿、L2321 wrong="山椿"→椿、11-09 整句键三处既有沉淀；
    #     B站 wiki 搜索 Camellia 命中「角色/椿」）。本条覆盖**裸拉丁残留**形；
    #     曲名《Camellia》由 EXCLUDE 尾部负锚保护（L2320 曲名长形先行条不动）。
    (r"\bEcho(?:es)?\b|\bsound\s+skeleton\b", "声音骨架", "声骸"),
    #   ↑ #511（B 类两行不同 cue，本轮用户口径放开）第 1 行谷翻「声音骨架」直译，
    #     同 cue 第 2 行即官方「声骸」（内证）；Echo=声骸 bilingual.py:642 沉淀 + 词表
    #     38 处声骸组合词 + FORBIDDEN 已注册「声音骨架」错形。锚含 sound skeleton
    #     （"声音骨架"的英文字面源形）双保险。
    # --- 2026-11-13 本片二校回灌：官方中文名 + 参考行锚定（全部带 wrong 键，禁裸键）---
    # 普罗米厄(Promeus/Promus/Promeius)：官方中文岁主名=普罗米厄（TapTap 官方剧情对话）。
    #   长错形先行；最后一条「普罗米乌」兜住跨 cue 被截断的残形。
    (r"\bProme(?:us|ius)\b|\bPromus\b", "普罗米乌斯", "普罗米厄"),
    (r"\bProme(?:us|ius)\b|\bPromus\b", "普罗米厄斯", "普罗米厄"),
    (r"\bProme(?:us|ius)\b|\bPromus\b", "普罗米修斯", "普罗米厄"),
    (r"\bProme(?:us|ius)\b|\bPromus\b", "普罗米乌", "普罗米厄"),
    (r"\bProme(?:us|ius)\b|\bPromus\b", "Promeus", "普罗米厄"),
    (r"\bProme(?:us|ius)\b|\bPromus\b", "Promeius", "普罗米厄"),
    (r"\bProme(?:us|ius)\b|\bPromus\b", "Promus", "普罗米厄"),
    # 秋水(Aalto)：中文行直接残留拉丁 Alto/Aalto（#97/#178 实证）。
    (r"\bAalto\b|\bAlto\b", "Alto", "秋水"),
    (r"\bAalto\b|\bAlto\b", "Aalto", "秋水"),
    # 秧秧(Yangyang)：Yinyang 是 ASR 常见误写；只在参考行命中 Yinyang 时纠正。
    (r"\b[Yy]inyang(?:'s)?\b", "阴阳", "秧秧"),
    (r"\b[Yy]inyang(?:'s)?\b", "Yinyang", "秧秧"),
    # 梅塔(Meta，心之集域主人)：官方中文=梅塔。只锚角色台词的具体短语，
    #   Meta glasses / Meta camera / this is meta 等双关或抽卡术语一律不碰。
    (r"call me Meta\b", "Meta", "梅塔"),
    (r"call me Meta\b", "元", "梅塔"),
    (r"^\s*>>\s*Meta\.\s*$", "元", "梅塔"),
    (r"What does Meta want\b", "Meta", "梅塔"),
    (r"Meta was the one\b", "Meta", "梅塔"),
    (r"Meta only came\b", "Meta", "梅塔"),
    (r"Meta mentioned\b", "Meta", "梅塔"),
    (r"Meta is kind of sus\b", "Meta", "梅塔"),
    (r"resonator for meta\b", "元", "梅塔"),
    (r"Oh, Meta\.", "元", "梅塔"),
    (r"Meta's back\b", "元", "梅塔"),
    (r"thank you, Meta\b", "元", "梅塔"),
    # 淘金客(Gold runner)：谷翻高频误作「金牌选手/金行者」；官方中文＝「淘金客」
    #   （3.8 官中剧情文本「自称是来自新联邦的淘金客」+ 本片 CN 语音 ASR 5 处互证）。
    (r"\b(?:gold\s*runners?|goldrunner)\b", "金牌选手", "淘金客"),
    (r"\b(?:gold\s*runners?|goldrunner)\b", "金行者", "淘金客"),
    (r"\b(?:gold\s*runners?|goldrunner)\b", "Gold Runners", "淘金客"),
    (r"\b(?:gold\s*runners?|goldrunner)\b", "淘金者", "淘金客"),
    # 格里姆(Grim)：人名（死神/钢琴家），官方中文＝格姆；旧库曾误记「格里姆」，
    #   3.8 主线「予以明日的花束」实测官中与 CN 语音均作「格姆」，本轮把目标值一并回改。
    #   小写 grim=严峻/残酷 不动（#4755 grim story 判例）。
    (r"(?-i:\bGrim\b)", "严峻", "格姆"),
    (r"(?-i:\bGrim\b)", "格瑞姆", "格姆"),
    # 心之集域(Somnoire)：ASR 变体 Samoa/SOA ma 被谷翻成「萨摩亚/SOA 的妈妈」。
    (r"\b(?:Somnoire|Somoir|Samoir|Samour|Somnir|Sonoir|Sonor)\b", "萨摩亚", "心之集域"),
    (r"\bbeyond the Samoa\b", "萨摩亚", "心之集域"),
    (r"\bSOA\s*ma\b", "SOA 的妈妈", "心之集域"),
    (r"\bsu's troubles\b", "su的麻烦事", "心之集域的麻烦"),
    # 玄方地界(Schwang)：land of Shwang 被直译成「玄方城之地」。
    (r"\b(?:land of )?Shwang\b", "玄方城之地", "玄方地界"),
    # 列车长(conductor)：只在列车语境命中（Miss/standing in as conductor）；
    #   音乐语境由上方 orchestra/concert 条处理，普通 conduct 不动。
    (r"\bMiss\s+Conductor\b|standing in as conductor", "指挥小姐", "列车长小姐"),
    # --- 2026-11-13 鸣潮 3.8 莉莉 reaction 片（11369 cue）二次校准：参考行锚定的名词收口 ---
    # 本节一律英文锚定：普罗米厄/第五区/政府军/共鸣者军队 的中文形都可能是正常搭配，禁裸键。
    (r"\b(?:Promus|Promos|Promeus|Promeius|Pronius|Promius)\b", "晋升", "普罗米厄"),
    (r"\b(?:Promus|Promos|Promeus|Promeius|Pronius|Promius)\b", "前言", "普罗米厄"),
    (r"\b(?:Promus|Promos|Promeus|Promeius|Pronius|Promius)\b", "普罗纽斯", "普罗米厄"),
    # 「西加」只作 Sigrika 的 ASR 形收，禁裸键：裸键会咬正常短语「东西加…」（#6925）。
    (r"\b(?:Sigrika|Sigria|Sria|Sig\s+Gria|Sigy|Siga|Sigi)\b", "西加", "西格莉卡"),
    (r"\b(?:Somnoire|Somoir|Samoir|Somnir|Sonoir)\b", "索姆·诺尔", "心之集域"),
    (r"\bLeviathan\b", "利维坦", "利维亚坦"),
    (r"\b(?:Resonator|Resonance)\s+Army\b", "共鸣者大军", "共鸣者军队"),
    (r"\b(?:Resonator|Resonance)\s+Army\b", "共鸣者军团", "共鸣者军队"),
    # Fifth War Zone/Sector 官方=第五战区（官微 3.8 增援文件；本片 ASR 常作 fifth sector）
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第五区", "第五战区"),
    (r"\bpsychotherapists?\b", "心理治疗师", "心理疗愈师"),
    (r"\bguinea\s+pigs?\b", "几内亚猪", "小白鼠"),
    (r"\b(?:\w+\s+)?tacet\s+marks?\b", "马克斯", "声痕"),
    # 「枫糖」被学习库裸键「枫糖→格莉卡」咬成「格莉卡枫糖」（本片 #6925
    #   "Eat that stuff with maple like it's cereal"）。EXCLUDE 因 new 仍含「枫糖」
    #   子串不会触发，故在 CONTEXT_MAP 里按 maple 参考行正向收回。
    (r"\bmaple\b", "格莉卡枫糖", "枫糖"),
    # --- 2026-11-14 鸣潮 3.8 主线「予以明日的花束」二校回灌 ---
    #   依据：B 站 3.8 版本 PV（BV1L44q6eEyt，官中配音）本地 large-v3 ASR 逐句转录；官微 PV 文案
    #   「联邦第▇▇战区即将到达，请各位做好下车准备」；TapTap/官网 3.8 内容说明；BWIKI/前瞻文本互证。
    #   fifth sector 官方中文只作「第五战区」，谷翻另出 第五扇区/第五部门/第五部分/第五站/第五号，
    #   本片 20 处 + 4 处跨 cue 断字（"the fifth | sector."）实测。
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第五扇区", "第五战区"),
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第五部门", "第五战区"),
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第五部分", "第五战区"),
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第五站", "第五战区"),
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第五号", "第五战区"),
    (r"\bsixth\s+(?:war\s+)?(?:zone|sector)\b", "第六区", "第六战区"),
    #   Rover 官方=漂泊者；谷翻在感叹/自称语境会误作「漫游车」「独自漫游」。
    (r"\bRover\b", "漫游车", "漂泊者"),
    (r"\bRover\b", "独自漫游", "漂泊者"),
    #   Tacet Mark 官方=声痕（既有表只收 ASR 错形「马克斯」）。
    (r"\btacet\s+marks?\b", "连线印记", "声痕"),
    #   New Federation 官方=新联邦。
    (r"\bnew\s+federation\b", "新联盟", "新联邦"),
    #   Gingjo=今州 ASR 变体，谷翻意译成「银城」。
    (r"\b(?:Ging\s?Jo\w*|Jingo)\b", "银城", "今州"),
    #   Ginto/Jingo=今州 ASR 变体，中文侧残留裸「金州」（2026-11-19 3.8 完整片 cue4233 实测）。
    (r"\b(?:Ginto|Jingo)\b", "金州", "今州"),
    #   Resonator War 官方=共鸣者战争（谷翻作「共鸣者大战」）。
    (r"\bresonator\s+war\b", "共鸣者大战", "共鸣者战争"),
    #   resonator soldier = 共鸣者士兵（谷翻合并成「共鸣战士」）。
    (r"\bresonator\s+soldier\b", "共鸣战士", "共鸣者士兵"),
    #   3.8 新联邦 NPC「杰凯德」（自称来自新联邦的淘金客，借「梦路」进入心之集域；官中定名）。
    #   谷翻同一人三写：杰达迪亚 / 耶多底亚 / Jedodia，本片 #23/#28/#77。
    (r"\bJed(?:ad|od)ia(?:h)?\b", "杰达迪亚", "杰凯德"),
    (r"\bJed(?:ad|od)ia(?:h)?\b", "耶多底亚", "杰凯德"),
    (r"\bJed(?:ad|od)ia(?:h)?\b", "杰迪亚", "杰凯德"),
    (r"\bJed(?:ad|od)ia(?:h)?\b", "杰多迪亚", "杰凯德"),
    #   Somnoire 官方=心之集域（地名，不带书名号）。
    (r"\bSomnoire\b", "《心之集域》", "心之集域"),
    #   Liam=利亚姆（本片 #1142 谷翻整段拉丁未译）。
    (r"\bLiam\b", "Liam", "利亚姆"),
    #   Tacet Discord 官方=残象；谷翻在本片多写成「不和谐」（含"沉默的/平静的/微妙的不和谐"）。
    (r"\b(?:passive|tacet|tacid|taca|tess[ae]t)\s+(?:discord|discourse)s?\b", "不和谐", "残象"),
    (r"\bted\s+discords?\b", "特德不和谐", "残象"),
    (r"\btit\s+discords?\b", "山雀不和谐", "残象"),
    (r"\btacit\s+discords?\b", "残象的不和", "残象"),
    # --- 2026-11-19 鸣潮 4.0 前瞻 reaction 片（732 cue）二校回灌 ---
    #   只锚唯一幻想名；Karen/April/Anna/Ia 属常用词，不设 ctx（交侧车 + missing 体检裁决）。
    (r"\bGordia\b", "戈尔迪亚", "格尔黛"),
    (r"\bGordia\b", "戈迪亚", "格尔黛"),
    (r"\bGordia\b", "格尔迪亚", "格尔黛"),
    (r"\bLuciel\b", "露琪尔", "露希尔"),
    (r"\bLuciel\b", "卢西尔", "露希尔"),
    (r"\bSamosis\b", "萨莫西斯", "塞谬塞"),
    (r"\bSamosis\b", "塞摩西斯", "塞谬塞"),
    (r"\b(?:Buling|Bulling)\b", "欺凌", "卜灵"),   # ASR bullying→Buling；真欺凌语境无 \bBuling\b 锚则不动
    (r"\bShiao\b", "Shiao", "清宵"),               # 中文行留拉丁时归一（#436）
    #   ⚠ Tacet Field→无音区 不设 ctx 替换：EN「Tacet field. Tacet discord. Tacet balls.」
    #      这类并列句里，按 wrong 键替换会把「残象」一起咬成「无音区」（本片 #267 实测）。
    #      该词形只走 BILINGUAL_TERMS 的英文残留长键 + WUWA_MISSING_CHECK 体检。
    #   列车乘务员（官方 PV 称「列车长」，一般乘务用「乘务员」，不用「服务员」）。
    (r"\bMr\.?\s+Attendant\b", "服务员先生", "乘务员先生"),
    (r"\bresonator\s+army\b", "共鸣者大军", "共鸣者军队"),
    #   天使（普通名词）不得被 Entity 安吉尔咬成角色名。
    (r"\blike\s+an\s+angel\b", "安吉尔", "天使"),
    # --- 2026-11-14 鸣潮 3.8 reaction 片（5728 cue / 5 小时）二校回灌 ---
    #   同日段另有 11369 cue 长片沉淀（上节）；本节规则全部取自本片实证 + 官方 3.8 内容说明，
    #   一律英文参考行锚定、wrong 键为片内真实错形，禁止裸键。
    # 梅塔(Meta)：本片谷翻大面积残留「元 / 元数据」；Meta glasses、抽卡双关由既有负锚挡。
    (r"^Meta\.\s*You might say", "元", "梅塔"),
    (r"\bthat'?s Meta\b", "这就是元", "这就是梅塔"),
    (r"\bMeta is the villain\b", "Meta 是", "梅塔是"),
    (r"\bMeta is like\b", "元就像", "梅塔就像"),
    (r"\bdeal with Meta\b", "与Meta的交易", "与梅塔的交易"),
    (r"\bshut Meta out\b", "Meta 排除", "梅塔排除"),
    (r"\bAnd now Meta\b", "现在元", "现在梅塔"),
    (r"\bwhite one, Meta\b", "Meta", "梅塔"),
    (r"^\s*>>\s*Meta\s*$", "元数据", "梅塔"),
    (r"^Meta\.?$", "元", "梅塔"),
    (r"^Meta,$", "元", "梅塔"),
    (r"Sum\s*Noir\.\s*Meta", "元", "梅塔"),
    # 列车长(conductor)：本片全在灵魂列车语境，谷翻译成「指挥 / 售票员 / 导体」。
    (r"\bwith the conductor\b", "与指挥", "与列车长"),
    (r"\bspeak to the conductor\b", "售票员", "列车长"),
    (r"\bword of this conductor\b", "这位指挥", "这位列车长"),
    (r"\bconservatory and the conductor\b", "音乐学院和指挥", "音乐学院和列车长"),
    (r"\bYou'?re the conductor\b", "你是指挥", "你是列车长"),
    (r"^conductor\.\s*$", "导体", "列车长"),
    # 声痕(tacet mark)：谷翻把 mark 意译成「标记」（既有表只收「马克斯」「连线印记」）。
    (r"\btac(?:et|id)\s+marks?\b", "温和标记", "声痕"),
    (r"\btac(?:et|id)\s+marks?\b", "沉默标记", "声痕"),
    # 心之集域：本片 ASR 变体 Sumoir / Sum Noir / Somna 被谷翻成「苏莫尔 / 索莫诺尔 / 黑之和 / 索姆纳」，
    #   Somoir 还被意译成「《回忆录》」，Sonoir cats 被音译成「索诺猫」。
    (r"\b(?:Somnoire|Somire|Somoir|Samoir|Somnir|Sonoir|Sumoir|Sum\s*Noir|Somna)\b", "苏莫尔", "心之集域"),
    (r"\b(?:Somnoire|Somire|Somoir|Samoir|Somnir|Sonoir|Sumoir|Sum\s*Noir|Somna)\b", "索莫诺尔", "心之集域"),
    (r"\b(?:Somnoire|Somire|Somoir|Samoir|Somnir|Sonoir|Sumoir|Sum\s*Noir|Somna)\b", "黑之和", "心之集域"),
    (r"\b(?:Somnoire|Somire|Somoir|Samoir|Somnir|Sonoir|Sumoir|Sum\s*Noir|Somna)\b", "索姆纳", "心之集域"),
    (r"\bSomoir\b", "《回忆录》", "心之集域"),
    (r"\bSonoir\s+cats\b", "两只索诺猫", "两只心之集域的猫"),
    (r"\bSomnoir by chance\b", "偶然的机会", "心之集域，碰巧"),
    # 淘金客：官方中文＝淘金客（CN 语音 ASR 与官中剧情文本互证）；本片另有「金牌跑者 / 黄金赛跑者 /
    #   战争黄金赛跑者」三种意译（既有表只收金牌选手/金行者）。
    (r"\bgold\s*runners?\b", "金牌跑者", "淘金客"),
    (r"\bgold\s*runners?\b", "黄金赛跑者", "淘金客"),
    (r"\bWar gold runners\b", "战争黄金赛跑者", "战争淘金客"),
    # 杰凯德(Jedodiah)：既有表收「杰达迪亚 / 耶多底亚」，本片还有拉丁括号残留与裸拉丁形。
    (r"\bJed(?:ad|od)ia(?:h)?\b", "耶多底亚 (Jedodiah)", "杰凯德"),
    (r"\bJedadia\b", "Jedadia", "杰凯德"),
    # 阿布(Abby/Aby)：中文行直接留拉丁（本片 #5193，lullaby 的 lull 由前顾断言挡）。
    (r"(?<!lull\s)\b(?:Abby|Aby)\b", "Aby", "阿布"),
    # 莉莉：谷翻漏译主语（#5491 "has started treating Lily like an"）。
    (r"\btreating Lily like\b", "已经开始像对待一个", "已经开始把莉莉当成一个"),
    # 格里姆：人名形被谷翻成「格林先生」（小写 grim=严峻 不动）。
    (r"\bMr\.\s*Grim\b", "格林先生", "格姆先生"),
    # pianist 被 ASR 截断成 pyist（#1968 "big shot pyist"）。
    (r"\bbig shot pyist\b", "pyist", "钢琴家"),
    # --- 2026-11-14 回灌第二批：裸跑残留收口（拉丁未译 / 替换后空格 / 重复词）---
    # 参考行锚一律不加前导 \b：_ref_for_match 会把参考行空格压掉，
    #   词首 \b 在 "shes the Somnoir" 这类压实串上会失配（本轮 #5454 实证）。
    (r"Prome(?:us|ius)|Promus", "普罗米斯", "普罗米厄"),
    (r"gold\s*runner", "Gold Runner", "淘金客"),
    (r"gold\s*runner", "Goldrunner", "淘金客"),
    (r"gold\s*runner", "Goldrunner", "淘金客"),
    # Somnoire 六种 ASR 变体的拉丁原样残留（谷翻整段未译）。
    (r"Sonoir", "Sonoir", "心之集域"),
    (r"Sonoir", "索努瓦", "心之集域"),
    (r"Sonoir", "索诺", "心之集域"),
    (r"Sunwaire", "Sunwaire", "心之集域"),
    (r"Somoir", "Somoir", "心之集域"),
    (r"Somoir", "Somoir", "心之集域"),
    (r"Sumoir", "Sumoir", "心之集域"),
    (r"Omnoir|Omnoire", "Omnoir", "心之集域"),
    (r"Somnoir cat", "心之集域 猫", "心之集域的猫"),
    (r"tac(?:id|et)\s*marks?", "tacidmark", "声痕"),
    (r"tac(?:id|et)\s*marks?", "tacitmark", "声痕"),
    # Cassandra：官方中文名＝卡瓦莎（CN 语音 ASR 13 处、3.8 官中剧情文本「卡瓦莎指挥官」互证；
    #   韩/英作 Cassandra）。旧库曾误记「卡桑德拉」，本轮回改。
    (r"\bCassandra\b", "Cassandra", "卡瓦莎"),
    (r"\bCassandra\b", "卡桑德拉", "卡瓦莎"),
    # Lady Anna：3.8 新联邦拍卖会主人安娜，官方文本「安娜小姐」；机翻作「安娜夫人」。
    (r"\bLady\s+Anna\b", "安娜夫人", "安娜小姐"),
    (r"\bTDs?\b", "TD", "残象"),
    (r"President\s+Lucil", "总统", "校长"),
    (r"\bLucil(?:la|a)\b", "卢西尔", "洛瑟菈"),
    (r"\bLucil(?:la|a)\b", "卢希尔", "洛瑟菈"),
    (r"Sentinels?", "岁主岁主", "岁主"),
    (r"tac(?:id|et)\s*discords?", "残象 残象", "残象"),
    (r"\bMeta\b", "梅塔 是", "梅塔是"),
    # --- 2026-11-14 回灌第三批：第三轮裸跑残留（拉丁括号 / 错序 / 替换后空格）---
    (r"Jedodiah", "杰凯德 (Jedodiah)", "杰凯德"),
    (r"goldr\s*runner", "Goldr 跑步者", "淘金客"),
    (r"Samoa", "萨摩亚", "心之集域"),
    (r"Sonor", "Sonor", "心之集域"),
    (r"Somnoir", "索莫诺尔", "心之集域"),
    (r"War gold runners", "战争淘金者", "战争淘金客"),
    (r"President\s*Lucil", "总统", "校长"),
    # 注：不写「 心之集域」「 岁主」「 普罗米厄」这类**前导空格**键——
    #   会把行首「>> 」说话人标记后的空格一起吃掉（本轮 #70/#1215/#3740/#4140 实证）。
    (r"Somnoir", "心之集域 的", "心之集域的"),
    (r"Somnoir", "心之集域 网关", "心之集域网关"),
    (r"Somoir", "心之集域 的", "心之集域的"),
    (r"Sumoir", "心之集域 的", "心之集域的"),
    (r"Sonor", "心之集域 的", "心之集域的"),
    (r"Omnoir|Omnoire", "心之集域 中", "心之集域中"),
    (r"TDs?", "这些 残象", "这些残象"),
    (r"TDs?", "那些 残象", "那些残象"),
    (r"TDs?", "残象 的", "残象的"),
    (r"Sentinels?", "岁主 的", "岁主的"),
    (r"Prome(?:us|ius)|Promus", "普罗米厄 的", "普罗米厄的"),
    (r"goldr\s*runner", "一位 淘金者", "一位淘金客"),
    # 「萨摩亚号」（Samoa 泄漏自列车号的谷翻形）须先于裸「萨摩亚」条，否则留下「心之集域号」。
    (r"Samoa", "萨摩亚号", "心之集域"),
    # --- 2026-11-15 鸣潮 3.8「予以明日的花束」（3163 cue）二次校准回灌 ---
    #   依据：3.8 官微「联邦第■■战区」增援文件、库街区 3.8 任务文本、官网 3.8 Patch Notes；
    #   只收本轮逐句复核实证的错形，全部英文参考行锚定，禁裸键。
    # 格姆（Grimm）：官方中文＝「格姆先生」（3.8 官中剧情文本 + 本片 CN 语音 ASR 16 处互证）；
    #   旧库曾误记「格里姆」，首轮又沿谷翻旧形改成「格林」，本轮一并回改「格姆」。
    #   （小写 grim=严峻 由英文锚 \bGrimm?\b 挡住，不动普通词）
    (r"\bGrimm?\b", "格林", "格姆"),
    (r"\bGrimm?\b", "格里姆", "格姆"),
    (r"\bGrimm?\b", "格林先生", "格姆先生"),
    (r"\bGrimm?\b", "格里姆先生", "格姆先生"),
    # 御者（Arbiter）：官方中文=御者（2026-10-05 用户裁决），v1 残留「仲裁者」。
    (r"\b[Aa]rb\s*iter\b", "仲裁者", "御者"),
    # 声痕（Tacet Mark）：v1 把 mark 直译成「无音标记」。
    (r"\b[Tt]ac\s*(?:it|et|id)\s+marks?\b", "无音标记", "声痕"),
    # 共鸣者军队（Resonator Army/Forces）：v1 写「共鸣者部队」。
    (r"\b[Rr]es\s*on\s*ator\s+[Ff]orces\b", "共鸣者部队", "共鸣者军队"),
    # 梅塔（Meta）角色义：v1 残留英文名，按 3.8 官中「梅塔」收口。
    (r"^Oh,?\s*meta\.$", "哦，Meta", "哦，梅塔"),
    (r"\bmeta\s+is\s+not\s+to\s+be\s+trusted\b", "Meta不可信", "梅塔不可信"),
    (r"\bThis\s+is\s+Meta\s*'?\s*s\s+show\b", "Meta的表演", "梅塔的表演"),
    (r"\bdeal\s+with\s+Meta\b", "和Meta的交易", "和梅塔的交易"),
    (r"\bMeta\s+could\s+have\s+ended\b", "Meta随时都能了结", "梅塔随时都能了结"),
    (r"\bworking\s+with\s+Meta\b", "和Meta合作", "和梅塔合作"),
    (r"\bIs\s+Meta\s+a\s+Sentinel\b", "Meta是岁主", "梅塔是岁主"),
    (r"\bMeta\s+is\s+probably\s+even\s+above\b", "Meta可能还凌驾于", "梅塔可能还凌驾于"),
    (r"\bMeta\s+also\s+said\s+the\s+current\b", "Meta也说现任", "梅塔也说现任"),
    # 元叙事（meta）概念义：与「梅塔」同形，靠参考行区分。
    (r"\bSom\s*me\s+Noir\s+meta\b|\bSomnoire\s+meta\b", "心之集域的Meta", "心之集域的元叙事"),
    (r"\bThis\s+must\s+be\s+meta\b", "这一定是Meta", "这一定是元叙事"),
    (r"\bthe\s+meta\s+stuff\b", "Meta的部分", "元叙事的部分"),
    # 普罗米厄（Prometheus）：官方中文岁主名＝普罗米厄；既有表锚的是 Promeus/Promus，
    #   漏了最常见的 Prometheus 拼写（本片 #2084 谷翻作「普罗米修斯」）。
    (r"\bPrometheus\b", "普罗米修斯", "普罗米厄"),
    # 迷途之站（Station of the Lost）：官方站点名＝迷途之站；谷翻另有「失落者站」。
    (r"\b[Ss]tation\s+of\s+the\s+[Ll]ost\b", "失落者站", "迷途之站"),
    # 第五/六战区：数字写法「第5战区 / 第5区」收口（官微 3.8 增援文件＝「联邦第▇▇战区」）。
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第5战区", "第五战区"),
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", "第5区", "第五战区"),
    (r"\bsixth\s+(?:war\s+)?(?:zone|sector)\b", "第6战区", "第六战区"),
    (r"\bsixth\s+(?:war\s+)?(?:zone|sector)\b", "第6区", "第六战区"),
    # 迷失之站→迷途之站（Lost Station，3.8 站点名；术语表定名）。
    (r"\b[Ss]tation\s+of\s+the\s+[Ll]ost\b", "迷失之站", "迷途之站"),
    # 阿兹凯尔→阿尔兹凯尔（Ardscale，3.8 地名；术语表暂定音译）。
    (r"\b[Aa]rds\s*cale\b", "阿兹凯尔", "阿尔兹凯尔"),
    # 《死亡岛》→《死亡之岛》（Island of the Dead，Böcklin 画作官中名）。
    (r"\bIsland\s+of\s+the\s+Dead\b", "《死亡岛》", "《死亡之岛》"),
    # Joyeux Noël 电影官中=《圣诞快乐》（本片 #1015 谷翻保留法语）。
    (r"\b[Jj]o\s*ie\s+Noel\b", "《Joie Noel》", "《圣诞快乐》"),
    # 口播句：She's gonna go away from me（#331）。
    (r"\bgo\s+away\s+from\s+me\b", "她要走了", "她要离开我了"),
    # I feel none of them（#2245）→「哪一种我都感受不到」。
    (r"\bI\s+feel\s+none\s+of\s+them\b", "我一种都感觉不到", "哪一种我都感受不到"),
    # That was a modest paragraph（#844，指乐段）→「朴素的乐段」。
    (r"\bmodest\s+paragraph\b", "朴素的段落", "朴素的乐段"),
    # Tethys System 官方中文=泰缇斯系统（BWIKI 守岸人档案正文；v1 漏「缇」作泰斯系统，本片 #437）。
    (r"\bTeth\s*ys\b", "泰斯系统", "泰缇斯系统"),
    # 花房（conservatory）：灵魂列车场景官方名=花房；谷翻「音乐学院」是普通词，须英文锚定。
    (r"\bconservatory\b", "音乐学院", "花房"),
    # 格姆（Graham）：钢琴家格姆先生的另一 ASR 形 Graham→格雷厄姆（3.8 官中=格姆）。
    (r"\bGraham\b", "格雷厄姆", "格姆"),
    (r"\bGraham\b", "格雷厄姆先生", "格姆先生"),
    # 黑海岸（Black Shores）：ASR Black Short/Black swords→谷翻「黑短/黑剑」（3.8 #155/#74）。
    (r"\bBlack\s+Shor(?:t|e)s?\b", "黑短", "黑海岸"),
    (r"\bBlack\s+swords?\b", "黑剑", "黑海岸"),
    (r"\bBlack\s+Shor(?:t|e)s?\b", "布莱克", "黑海岸"),
    # 逆相黑石（inverse tacetite）：3.8 专有名词；谷翻「逆物质/菱镁矿」（#199/#200）。
    (r"\binverse\s+tacetites?\b", "逆物质", "逆相黑石"),
    (r"\binverse\s+tacetites?\b", "菱镁矿", "逆相黑石"),
    # --- 2026-11-15 鸣潮 3.8「予以明日的花束」R2 二次校准回灌 ---
    #   依据：库街区 WIKI 全台词（p1/p2）+ 3.8 官中文本；只收本轮逐句实证、可安全规则化的错形，
    #   全部英文参考行锚定、wrong 键为片内真实错形。人称/性别、句级重排、编号误听等
    #   无法跨片安全泛化的改动留在 SRT patch，见 script_sync_gap.md。
    # 赫利曼（Harriman/Herr iman/Harry Man/Sah ar iman）：3.8 联邦军官；旧库无此条。
    (r"(?i:\b(?:Harriman|Harry\s+Man|Herr\s+iman|Harr\s+iman|Sah\s+ar\s+iman)\b)", "哈里曼", "赫利曼"),
    (r"(?i:\b(?:Harriman|Harry\s+Man|Herr\s+iman|Harr\s+iman|Sah\s+ar\s+iman)\b)", "哈利曼", "赫利曼"),
    (r"(?i:\b(?:Harriman|Harry\s+Man|Herr\s+iman|Harr\s+iman|Sah\s+ar\s+iman)\b)", "Harriman", "赫利曼"),
    (r"(?i:\b(?:Harriman|Harry\s+Man|Herr\s+iman|Harr\s+iman|Sah\s+ar\s+iman)\b)", "Harry Man", "赫利曼"),
    # 罗杰特（Roget/Rocket）：3.8 主线角色；只收拉丁残留与整行 Raj，不动「火箭」字面义。
    #   「Rocket 先生」须先于裸 Rocket，避免留下「罗杰特 先生」空格。
    (r"\bRocket\b", "Rocket 先生", "罗杰特先生"),
    (r"\bRocket\b", "Rocket ", "罗杰特"),
    (r"\bRocket\b", "Rocket", "罗杰特"),
    (r"\bRaj\b", "Raj 先生", "罗杰特先生"),
    (r"\bRaj\b", "Raj ", "罗杰特"),
    (r"^Raj\.$", "Raj", "罗杰特"),
    # 卡戎（Charon）：黎那汐塔时期的摆渡人；旧库无此条。
    (r"\bCharon\b", "查尔", "卡戎"),
    (r"\bCharon\b", "夏隆", "卡戎"),
    (r"\bCharon\b", "Charon", "卡戎"),
    # 弗拉希达斯（Fraxidas）：3.8 提及的残象/实验体名；无官方中文，按片内定名音译统一（△）。
    (r"\bFrax\s*idas\b", " Fr axidas ", "弗拉希达斯"),
    (r"\bFrax\s*idas\b", " Frax idas ", "弗拉希达斯"),
    (r"\bFrax\s*idas\b", "Frax idas", "弗拉希达斯"),
    (r"\bFrax\s*idas\b", "Fr axidas", "弗拉希达斯"),
    (r"\bFrax\s*idas\b", "Fraxidas", "弗拉希达斯"),
    # 白色/黑色守门人（Ivory/Ebony Gatekeeper）：官方全称＝白色守门人/黑色守门人；
    #   片内短名「小白/小黑」已由人工保留，不在此条误改。
    #   2026-11-19 3.8 完整片 cue2609 的组合形「象牙和乌木守门人」须整词先改，避免只改半截。
    (r"\bIvory\s+and\s+Ebony\s+gatekeepers?\b", "象牙和乌木守门人", "白色和黑色守门人"),
    (r"\bIvory\s+Gate\s*keeper\b", "象牙", "白色守门人"),
    (r"\bIvory\s+Gate\s*keeper\b", "象牙守门人", "白色守门人"),
    (r"\bEbony\s+Gate\s*keeper\b", "乌木", "黑色守门人"),
    (r"\bEbony\s+Gate\s*keeper\b", "乌木守门人", "黑色守门人"),
    # 医生（Doc/Doctor）：官方中文＝医生；谷翻本片把「Doc」误作「博士」。
    (r"\bDoc\b", "博士", "医生"),
    # 漂泊者（Rover）：补小写 ASR 形 rover，旧条只锚大写 \bRover\b，本片 #1566/#1573 漏网。
    (r"(?i:\brover\b)", "漫游车", "漂泊者"),
    # 今州（Jinzhou）：谷翻把 Jinzhou 误作「锦州」；本片 #1290/#1306/#1311 实证。
    (r"\bJin\s*zhou\b", "锦州", "今州"),
    # 军部（Ministry of War）：3.8 官中统一作「军部」，谷翻直译「军策府」。#988 实证。
    (r"\bMinistry\s+of\s+War\b", "军策府", "军部"),
    # 洛瑟菈（Lucilla）：本片前段仍残留「露西拉」4 处，旧条只收卢西尔/卢希尔。
    (r"\bLucil(?:la|a)\b", "露西拉", "洛瑟菈"),
    (r"\bLucil(?:la|a)\b", "卢西拉", "洛瑟菈"),
    (r"\bLucil(?:la|a)\b", "卢克·伊拉。", "洛瑟菈。"),
    (r"\bLucil(?:la|a)\b", "卢克·伊拉", "洛瑟菈"),
    (r"\bLucil(?:la|a)\b", "陆·赫斯·伊拉", "洛瑟菈"),
    # 声痕（Tacet Mark）：本片 #8194/#8197 谷翻把 tessa mark 音译成「泰莎标记」。
    (r"\btessa\s+marks?\b", "泰莎标记", "声痕"),
    (r"\btessa\s+marks?\b", "残象标记", "声痕"),
    # 梅塔（Meta）：本片 #4920 独立成行「元。」，参考行是小写 meta，按角色名收口。
    (r"^meta\.$", "元。", "梅塔。"),
    # --- 2026-11-18 鸣潮 4.0 守岸人 reaction 二校：泛词错形按参考行锚定（禁止裸键）---
    # 官方依据同 BILINGUAL_TERMS 同日块；英文锚点覆盖本片 ASR 变体。
    (r"\b(?:Shaw|Shawkeeper)\b", "肖克", "守岸人"),
    (r"\b(?:Tether|Tethys|Tethus)\b", "泰瑟", "泰缇斯"),        # 泰瑟系统→泰缇斯系统
    (r"\b(?:Fractsidus|Fractus|Fraidus)\b", "分流者", "残星会"),
    (r"\b(?:Fractsidus|Fractus|Fraidus)\b", "弗拉德", "残星会"),  # 2026-11-18 裸键迁 ctx，避免咬穿「埃弗拉德金库」
    (r"\b(?:Rinascita|Rena)\b", "雷娜", "黎那汐塔"),
    (r"\bincarnation\b", "康乃馨", "化身"),                     # carnation 音近误听
    (r"\bSentinels?\b", "七个守卫", "七位岁主"),
    (r"(?<!Range )(?<!Land )(?<!electro )\bRover\b", "流浪车", "漂泊者"),
    (r"(?<!Range )(?<!Land )(?<!electro )\bRover\b", "探测车", "漂泊者"),
    # --- 2026-11-21 鸣潮 4.0 IGN 实机演示 reaction 二校：常用词/短词按参考行锚定 ---
    # 注意：锚点用 EN_ASR_SPLIT_FIXES 规整后的 canonical 形（Wu→Kuro / Thanos→Thanatos / IG→IGN），
    #   不能再写原始 ASR 形，否则 _ref_for_match 先规整会让锚点永远命不中。
    (r"\bKuro\b(?=\s+was\s+trying)", "吴", "库洛"),
    (r"\bKuro\b(?=\s+was\s+trying)", "Wu", "库洛"),
    # Thanos 通常指漫威灭霸；唯与 Persona 3 同现才判为 P3R 人格面具塔纳托斯。
    (r"\bThanatos\b(?=.*\bPersona\s*3\b)", "灭霸", "塔纳托斯"),
    # IG 通常指 Instagram；只锚 IGN 订阅语境（规整后原句为 "not subscribed to IGN."）。
    #   错形带标点收口，避开 terms-check「IG 落在 IGN 内」的叠字隐患。
    (r"\bI'?m\s+not\s+subscribed\s+to\s+IGN\b", "IG。", "IGN。"),
    (r"\bI'?m\s+not\s+subscribed\s+to\s+IGN\b", "IG，", "IGN，"),
    (r"\bI'?m\s+not\s+subscribed\s+to\s+IGN\b", "IG ", "IGN "),
    # Rena 已有 Rinascita 锚；本片机翻错形为「蕾娜」，补同族（与「雷娜」并存）。
    (r"\b(?:Rinascita|Rena)\b", "蕾娜", "黎那汐塔"),
    # 4.0 穿戴式机甲「隧铠」/ 新地区「布法罗山脉」的机翻错形，按英文参考行锚定。
    (r"\bMecha\s+Suits?\b", "机甲套装", "隧铠"),
    (r"\bMecha\s+Suits?\b", "机甲服", "隧铠"),
    (r"\bBuffalo\s+Mountains?\b", "水牛山", "布法罗山脉"),
    (r"\bBuffalo\s+Mountains?\b", "水牛山脉", "布法罗山脉"),
    # --- 2026-11-21 二次校准回灌：monolith 既有 4.0/IGN 语境 + 本片新规则 ---
    ("\\blore\\s+reason\\s+sigil\\b", "有设定依据的印记", "出于设定原因的辛吉勒姆"),
    ("\\blore\\s+reason\\s+sigil\\b", "设定上说得通的印记", "出于设定原因的辛吉勒姆"),
    ("\\b(?:Lucielle|Luciel)\\b", "露西尔", "露希尔"),
    ("\\b(?:Lucielle|Luciel)\\b", "卢西尔", "露希尔"),
    ("\\bLouis\\s+Lucilla\\b", "路易·洛瑟拉", "露希尔"),
    ("\\b(?:Simulsys|Sillum|Simul\\s*Sys)\\b", "西勒姆", "塞谬塞"),
    ("\\b(?:Simulsys|Sillum|Simul\\s*Sys)\\b", "西鲁姆", "塞谬塞"),
    ("\\b(?:Simulsys|Sillum)\\b", "Sillum", "塞谬塞"),
    ("\\bfusion\\s+unison\\b", "融合合奏", "热熔同奏"),
    ("\\bfusion\\s+unison\\b", "融合 unison", "热熔同奏"),
    ("\\b(?:Tune\\s+)?Rupture\\b", "裂变玩法", "震谐玩法"),
    ("\\b(?:Tune\\s+)?Rupture\\b", "裂变", "震谐"),
    ("\\bpistols?\\s+user\\b", "手枪使用者", "佩枪角色"),
    ("\\bpistols?\\s+user\\b", "用佩枪的", "佩枪角色"),
    ("\\b(?:broad|brawl)\\s*blade\\b", "打一场刀刃", "长刃"),
    ("\\bexploration\\b", "到期", "探索"),
    ("\\bunderwater\\s+expiration\\b", "水下呼气", "水下探索"),
    ("\\blarer(?:s)?\\b", "拉拉尔", "内鬼"),
    ("\\blarer(?:s)?\\b", "拉勒", "内鬼"),
    ("\\blarer(?:s)?\\b", "拉尔", "内鬼"),
    ("\\bfield\\b", "田野静止器", "场上"),
    ("\\bnew\\s+federation\\s+cities\\b", "新的联邦城市", "新联邦城市"),
    ("\\bTatawine\\b", "塔塔温", "塔图因"),
    ("\\bspeeder\\b", "速行车", "悬浮摩托"),
    ("\\bAnna\\s+and\\s+Lucia\\b", "安娜和露西亚", "安娜和露希尔"),
    ("\\bAnna\\s+and\\s+Lucia\\b", "安娜和露琪亚", "安娜和露希尔"),
    ("\\bAnna\\s+and\\s+Lucia\\b", "安娜和露西娅", "安娜和露希尔"),
    ("\\bAnna\\s+and\\s+Lucia\\b", "安娜和露西尔", "安娜和露希尔"),
    ("\\b(?:Lucielle|Luciel|Lucille|Lucella)\\b", "露塞拉", "露希尔"),
    ("\\b(?:Lucielle|Luciel|Lucille|Lucella)\\b", "卢塞拉", "露希尔"),
    ("\\b(?:Lucielle|Luciel|Lucille|Lucella)\\b", "卢西奥", "露希尔"),
    ("\\bLucio\\b(?=[^.]*\\bdrip\\b)", "卢西奥", "露希尔"),
    ("\\bLucio\\b(?=[^.]*\\badorable\\b)", "卢西奥", "露希尔"),
    # 2026-11-28 4.0 IGN 实机 reaction 回灌：Lucio/Lucia 均为 Lucielle 的 ASR；
    #   只锚 combat/skip/looks 语境，避免误伤其他作品的 Lucio（守望先锋）等。
    ("\\bLucio\\b(?=[^.]*\\b(?:combat|skip)\\b)", "卢西奥", "露希尔"),
    ("\\bLucia\\b(?=[^.]*\\b(?:also|looks|cool)\\b)", "露西亚", "露希尔"),
    ("\\bLucia\\b(?=[^.]*\\b(?:also|looks|cool)\\b)", "卢西亚", "露希尔"),
    ("\\bperfume\\s+girl\\b", "香水女孩", "调香师女孩"),
    ("\\b2D\\s+art\\b", "2D艺术", "2D立绘"),
    ("\\bforce\\s+of\\s+(?:the\\s+)?water\\b", "原力", "水流的力量"),
    ("\\bwater'?s\\s+force\\b", "原力", "水流的力量"),
    ("\\bidle\\s+animation\\b", "偶像动画", "待机动作"),
    # 本片 ASR 把 idle 听成 idol；两条都收。
    ("\\bidol\\s+animation\\b", "偶像动画", "待机动作"),
    # 安娜与露希尔的组合技：Lucio 在此片是 Lucielle 的 ASR，不设裸键。
    ("\\bAnna's?\\s+and\\s+Lucio's?\\b", "卢西奥", "露希尔"),
    ("\\bS6\\b", "S6", "满链"),
    # 星声（Astrite）：本片 #117 ASR 把 astrites 听成 asteroids，机翻作「小行星」。
    ("\\bnot\\s+everyone\\s+has\\s+asteroids?\\b", "小行星", "星声"),
    # --- 2026-11-21 鸣潮 4.0 Anna & Lucielle 实机 reaction 二校：错形按参考行锚定 ---
    #   本片机翻把 mecha 听成 Mecca（「麦加皮肤」）；4.0 载具官方中文=隧铠，
    #   与 3.0「科考摩托」同属版本载具卖点，皮肤口径统一作「隧铠皮肤」。
    ("\\b(?:mecha|mecca)\\s+skins?\\b", "麦加皮肤", "隧铠皮肤"),
    ("\\b(?:mecha|mecca)\\s+skins?\\b", "机甲皮肤", "隧铠皮肤"),
    ("\\bbike\\s+skins?\\b", "自行车皮肤", "摩托皮肤"),
    # ★ 3.6 共鸣者「锁暝」EN=Swarming：本片 ASR swarming/swaming 被机翻成「蜂群攻击/游泳」，
    #   不是「召唤流」。既有规则只锚大写 Swarming，补小写与 swaming 变体。
    ("(?i)\\b(?:swarming|swaming)\\b", "蜂群攻击", "锁暝"),
    ("(?i)\\b(?:swarming|swaming)\\b", "游泳", "锁暝"),
    ("(?i)\\b(?:swarming|swaming)\\b", "蜂群", "锁暝"),
    ("(?i)\\b(?:swarming|swaming)\\b", "锁暝攻击", "锁暝"),   # 短键先咬后的二次收口
    # unison team = 同奏队（3.7 心月狐「同奏」模式的队伍口径，本片机翻「一支统一的团队」）。
    ("\\bunison\\s+teams?\\b", "统一的团队", "同奏队"),
    ("\\bunison\\s+teams?\\b", "合奏队", "同奏队"),
    # overworld=大世界、mobs=野怪（本片 #76-79「主世界上的暴民」）。
    ("\\boverworld\\b", "主世界", "大世界"),
    ("\\bmobs?\\b", "暴民", "野怪"),
    # field time=站场时间（本片 #198/#199「野外时间」）。
    ("\\bfield\\s+time\\b", "野外时间", "站场时间"),
    # Forte 指角色共鸣回路槽（本片 #139「专长」、#171「福尔特」）。
    ("\\bforte\\b", "专长", "共鸣回路"),
    # alt=另一形态（本片 #141「替身」）。
    ("\\bThere's\\s+her\\s+alt\\b", "替身", "另一形态"),
    # boss 在实机演示里是 BOSS，不是「老板」（#103/#153）。
    ("\\bthis\\s+boss\\b", "老板", "BOSS"),
    ("\\bthe\\s+boss\\s+as\\s+well\\b", "老板", "BOSS"),
    # Chainsaw Man=《电锯人》；Gun Devil=枪之恶魔（#158-160）。
    ("\\bChainsaw\\b", "链锯", "《电锯人》"),
    ("\\bGun\\s+Devil\\b", "《枪魔》", "《电锯人》"),
    ("\\bGun\\s+Devil\\b", "枪魔", "枪之恶魔"),
    # Old Federation=旧联邦（本片机翻「老联盟」）；Len/Linn=琳奈（3.0 角色，本片 #189/#196）。
    ("\\bOld\\s+Federation\\b", "老联盟", "旧联邦"),
    ("\\bOld\\s+Federation\\b", "老联邦", "旧联邦"),
    ("\\bLen\\s*2\\.0\\b", "Len", "琳奈"),
    ("\\bLen\\s+combined\\b", "Len", "琳奈"),
    ("\\bLinn\\b", "琳恩", "琳奈"),
    # Forte 未译残留（#169）按参考行归位共鸣回路。
    ("\\bForte\\b", "Forte", "共鸣回路"),
    # Anthem=《圣歌》；Javelin armor=标枪机甲（#230-235）。
    ("\\bAnthem\\s+Javelin\\b", "标枪队国歌", "《圣歌》的标枪机甲"),
    ("\\bAnthem\\s+javelin\\b", "Anthem 标枪护甲", "《圣歌》的标枪机甲"),
    ("\\bthese\\s+Anthem\\b", "国歌", "《圣歌》"),
    ("\\bjavelin\\s+armou?r\\b", "标枪护甲", "标枪机甲"),
    # --- 2026-11-21 鸣潮全短片 reaction（636 cue）二校：片名/专名，英文参考行锚定，禁裸键 ---
    #   As Fate Destined=《今昔》；Prologue to the Carnival=《狂欢序章》；Exchange Student=《转校生》；
    #   Hissing Trail=《寻心》；Hestia=心月狐（仅鸣潮语境，避免误伤希腊神话）；golden ball=玲珑球。
    ("\\bAs\\s+Fate\\s+Destined\\b", "《命运注定》", "《今昔》"),
    ("\\bAs\\s+Fate\\s+Destined\\b", "命运注定", "《今昔》"),
    ("\\bAs\\s+Fate\\s+Destined\\b", "《命中注定》", "《今昔》"),
    ("\\bAs\\s+Fate\\s+Destined\\b", "命中注定", "《今昔》"),
    ("\\bPrologue\\s+to\\s+the\\s+Carnival\\b", "《狂欢节序章》", "《狂欢序章》"),
    ("\\bPrologue\\s+to\\s+the\\s+Carnival\\b", "狂欢节序章", "《狂欢序章》"),
    ("\\bPrologue\\s+to\\s+the\\s+Carnival\\b", "《狂欢节序幕》", "《狂欢序章》"),
    ("\\bPrologue\\s+to\\s+the\\s+Carnival\\b", "狂欢节序幕", "《狂欢序章》"),
    ("(?=.*\\bExchange\\s+Student\\b)(?=.*\\b(?:short\\s+film|cinematic|trailer|Wuthering)\\b)", "《交换生》", "《转校生》"),
    ("(?=.*\\bExchange\\s+Student\\b)(?=.*\\b(?:short\\s+film|cinematic|trailer|Wuthering)\\b)", "交换生", "《转校生》"),
    ("\\bHissing\\s+Trail\\b", "《嘶嘶踪迹》", "《寻心》"),
    ("\\bHissing\\s+Trail\\b", "嘶嘶踪迹", "《寻心》"),
    ("\\bHissing\\s+Trail\\b", "《嘶鸣之路》", "《寻心》"),
    ("\\bHissing\\s+Trail\\b", "嘶鸣之路", "《寻心》"),
    ("(?=.*\\bHestia\\b)(?=.*\\b(?:Wuthering|Wuwa|Moon|fox|festival|Rinascita)\\b)", "赫斯提亚", "心月狐"),
    ("(?=.*\\bHestia\\b)(?=.*\\b(?:Wuthering|Wuwa|Moon|fox|festival|Rinascita)\\b)", "赫斯缇雅", "心月狐"),
    ("\\bMoon\\s+Awakening\\s+Festival\\b", "月醒节", "朝月会"),
    ("\\bMoon\\s+Awakening\\s+Festival\\b", "月醒祭", "朝月会"),
    ("\\bTake\\s+this\\s+golden\\s+ball\\b", "金球", "玲珑球"),
    ("\\bExostrider\\b", "外骨骼", "隧者"),
    ("\\bGuardian\\s+Ju\\b", "守护者朱", "岁主「角」"),
    ("\\bGuardian\\s+Ju\\b", "守护者巨", "岁主「角」"),
    ("\\bMontelli\\b", "蒙泰利", "莫塔里"),
    ("\\bMontelli\\b", "蒙特利", "莫塔里"),
    ("(?=.*\\bRescue\\b)(?=.*\\b(?:short\\s+film|cinematic|trailer)\\b)", "救援", "《拯救》"),
    # --- 2026-11-24 鸣潮 4.0《What is Kuro Games Even DOING!?》二次校准回灌 ---
    #   Cairn 官方中文=砂（4.0，标语「罪血与净雨」）；ASR 常作 Kairen，谷翻作「凯伦」。
    #   只锚本片 "There's Kairen." 句式，避免误伤 TGA 语境 Cairn=孤山独影；
    #   官方 Cairn 形继续只在 WUWA_MISSING_CHECK 体检。
    (r"\bThere(?:'s|\s+is)\s+Kairen\b", "凯伦", "砂"),
    #   Embers of the Everbrite 官方篇章名=永明的烬焰；谷翻意译成「永恒之火」。
    (r"\bEmbers\s+of\s+(?:the\s+)?Everb(?:rite|right)\b", "永恒之火", "永明的烬焰"),
    #   Anthem=《圣歌》；只锚本片 "into this anthem like figure" 明喻句，避免误伤国歌字面义。
    (r"\binto\s+this\s+anthem\s+like\s+figure\b", "国歌", "《圣歌》"),
    #   4.0 穿戴式机甲=隧铠；只锚本片 "we still have this mech here" 实指句。
    (r"\bwe\s+still\s+have\s+this\s+mech\s+here\b", "这台机甲", "这台隧铠"),
    # --- 2026-11-24 鸣潮 4.0《They REVEALED New Federation Gameplay For Wuthering Waves!》二校回灌 ---
    #   PV 标题 ASR "in the arms of the wing/wind" → 官方《在普罗米厄的怀抱下》。
    #   2026-11-28 收窄：本片同形句是露希尔大招台词「In the arms of the wind, resonance
    #   liberation」，必须保留「在风的怀抱中」；负向排除同句含 resonance/liberation 的台词。
    (r"\bin\s+the\s+arms\s+of\s+the\s+(?:wing|wind)\b(?![^.]*\b(?:resonance|liberation)\b)", "在翼的怀抱中", "在普罗米厄的怀抱下"),
    (r"\bin\s+the\s+arms\s+of\s+the\s+(?:wing|wind)\b(?![^.]*\b(?:resonance|liberation)\b)", "在风的怀抱中", "在普罗米厄的怀抱下"),
    #   dragon=露希尔搭档小沧龙；2026-11-28 收窄：裸 dragon 在 reaction 口语里多指泛称「龙」，
    #   全量替换会产出「小沧龙娘」等怪形；只保留 Grauroth 专名（见 1562-1564 / 4354）。
    #   Liberation 单独出现=共鸣解放；_ctx_replace 保护既有「共鸣解放」不叠字。
    (r"\bLiberation\b", "解放", "共鸣解放"),
    # --- 2026-11-24 《How NOT to Respond to Criticism as a Content Creator》二校回灌 ---
    # ① 第二索拉（Second Solaris）：3.8 休闲活动「第二索拉：未名之梦」官中口径。
    #   学院版由上方 Second Solaris Academy 条单独处理，此处负向环视排除 Academy，
    #   避免把「第二索拉学院」咬成裸活动名（本片 #154 实测「索拉里斯再临」为直译漏校）。
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", "索拉里斯再临", "第二索拉"),
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", "索拉里斯的第二次降临", "第二索拉"),
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", "索拉里斯的再临", "第二索拉"),
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", "索拉里斯二次降临", "第二索拉"),
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", "索拉利斯再临", "第二索拉"),
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", "第二次降临", "第二索拉"),
    # ② Ryuku：创作者名，未查到官方中文，全文沿用拉丁形。ASR 十余种写法被谷翻拆成
    #   龙老师/龙久/龙鹤/龙卡尔/龙光/龙宫（「龙」来自 dragons?→龙 的联想），
    #   另有把 Ryukyu 当冲绳「琉球」的硬伤。中文形一律英文锚定、禁裸键
    #   （「龙老师」是通用称谓，「龙宫/龙光」是地名；本片 #20/#554/#893 实测）。
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "龙老师", "Ryuku"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "龙久", "Ryuku"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "龙鹤", "Ryuku"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "龙卡尔", "Ryuku"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "龙光", "Ryuku"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "龙宫", "Ryuku"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", "琉球", "Ryuku"),
    # ③ PNG＝帧/静态图片：本片「PNG form」被谷翻成国家名「巴布亚新几内亚」。
    #   只锚该错形，正常 PNG 图片格式语境不动。
    (r"\bPNG\s+form\b|\bPNG\b", "巴布亚新几内亚", "静态图片"),
    # ④ the Glaciers＝glazers（吹捧者）的 ASR 同音；谷翻按字面作「冰川」。
    #   裸 Glaciers 也可能是真实冰川/冰河地名，故要求同行另有 hate/glazers 佐证。
    (r"\bglazers?\b", "冰川", "吹捧者"),
    (r"(?=.*\bGlaciers\b)(?=.*\b(?:hate|glazers?)\b)", "冰川", "吹捧者"),
    # ⑤ Chaos Zero Nightmare 官方简中=《卡厄思梦境》（WeGame 商店页「卡厄思梦境」+
    #   国服官方账号 2026-05-27 公测答疑）；谷翻/社区直译作「混沌零噩梦/混沌零梦魇」。
    #   书名号形必须先于裸形替换，否则会叠成「《《卡厄思梦境》》」（本片 #836）。
    (r"\bChaos\s+Zero\s+Nightmare\b", "Zero，混沌零噩梦", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "Zero，混沌零梦魇", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "Zero, 混沌零噩梦", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "Zero, 混沌零梦魇", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "《混沌零梦魇》", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "《混沌零噩梦》", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "混沌零梦魇", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "混沌零噩梦", "《卡厄思梦境》"),
    (r"\bChaos\s+Zero\s+Nightmare\b", "混沌零Nightmare", "《卡厄思梦境》"),
    # --- 2026-11-26 鸣潮 3.8「予以明日的花束」Streamers Reaction 英中片二校沉淀 ---
    # 依据库街区该幕剧情全文（wiki.kurobbs.com/mc/item/1568615037664010240）。
    # 英文 ASR 专名/误听形只在对应英文参考行出现时才改中文，避免污染其他片源。
    # 已在既有表中的不重复：Mr. Grimm/Cassandra/Siggy/Abby/Federated Cities/Resonator Forces。
    (r"\bHerman\b", "赫尔曼", "赫利曼"),
    (r"\b(?:Meta|Meto)\b", "梅托", "梅塔"),
    (r"\bBlin\b", "布林", "卜灵"),
    (r"\bFederica\s+girl\b", "费德丽卡", "联邦人"),
    (r"\bFederica\s+girl\b", "费德里卡", "联邦人"),
    (r"\bMadam\s+Servant\b", "仆人夫人", "乘务员哥哥"),
    (r"\bMadam\s+Servant\b", "女仆夫人", "乘务员哥哥"),
    (r"\bMiss\s+Dora\b", "多拉小姐", "这扇门"),
    (r"\bDay\s+728\b", "第728天", "第727天"),
    (r"\bMay\s+your\s+soul\s+wander\s+no\s+more\b", "愿你的灵魂不再游荡", "愿您的灵魂不再迷惘"),
    (r"\bMay\s+your\s+soul\s+wander\s+no\s+more\b", "愿你的灵魂不再徘徊", "愿您的灵魂不再迷惘"),
    (r"\bMay\s+your\s+soul\s+wander\s+no\s+more\b", "愿您的灵魂不再迷茫", "愿您的灵魂不再迷惘"),
    (r"\bRun,\s+Lily\.?\s+Run\s+to\s+your\s+own\s+tomorrow\b", "跑向属于你的明天", "去跑向属于你的明天"),
    (r"\ba\s+dream\s+that\s+I\s+woke\s+up\s+from\b", "一场醒来的梦", "我编织的一场梦"),
    (r"\ba\s+dream\s+that\s+I\s+woke\s+up\s+from\b", "我醒来的梦", "我编织的一场梦"),
    (r"\bwrote\s+for\s+my\s+girlfriend\b", "女朋友", "友人"),
    (r"\bwrote\s+for\s+my\s+girlfriend\b", "女友", "友人"),
    (r"\ba\s+handful\s+of\s+unfortunate\s+people\b", "少数不幸的人", "少数卑劣者"),
    (r"\ba\s+handful\s+of\s+unfortunate\s+people\b", "一小撮不幸的人", "少数卑劣者"),
    # --- 2026-12-06 库洛《不完全燃烧》英文 reaction（291 cue）二校回灌 ---
    # 三种战斗职能的官方中文＝歼灭/压制/协力；机器翻译常把 assault/support/Aegis
    # 译成「突击/辅助/年龄」。只挂英文参考行锚，禁裸键（「辅助」「年龄」是正常中文词）。
    (r"\bassault\s+characters?\b", "突击型角色", "歼灭型角色"),
    (r"\bassault\s+characters?\b", "突击角色", "歼灭型角色"),
    (r"\bassault\s+characters?\b", "强袭角色", "歼灭型角色"),
    (r"\bsupport\s+characters?\b", "辅助型角色", "协力型角色"),
    (r"\bsupport\s+characters?\b", "辅助角色", "协力型角色"),
    (r"\bsupport\s+characters?\b", "支援角色", "协力型角色"),
    (r"\b(?:Aegis|ages)\s+characters?\b", "年龄角色", "压制型角色"),
    (r"\b(?:Aegis|ages)\s+characters?\b", "护盾角色", "压制型角色"),
    # party system 在本片指队伍职能分工，不是政党/党派制度。
    (r"\bparty\s+system\b", "党派制度", "队伍职能分工"),
    (r"\bparty\s+system\b", "政党制度", "队伍职能分工"),
    (r"\bparty\s+system\b", "聚会系统", "队伍职能分工"),
    # 《命运2》智谋：motes＝荧光（Bungie 官方简中），Gambit＝智谋。
    (r"\bmotes?\b", "微粒", "荧光"),
    (r"\bmotes?\b", "光粒", "荧光"),
    (r"\bGambit\b", "甘比特", "智谋"),
    (r"\bGambit\b", "赌局", "智谋"),
    # Fortnite battle bus＝战斗巴士；final beta test＝最终测试。
    (r"\bbattle\s+bus\b", "战斗车", "战斗巴士"),
    (r"\bfinal\s+beta\s+test\b", "最后的测试", "最终测试"),
    # --- 2026-12-09 鸣潮 3.8 主题曲《予以明日的花束》指弹翻弹（95 cue）二校回灌 ---
    #   曲名/漏译两类可泛化错形；歌词逐句终稿走 --bqt 侧车（规则改不出来）。
    #   psychotherapist→心理疗愈师 本表 #979 已有（3.8 莉莉档案「在战争中成为了一名心理疗愈师」），不重复登记。
    #   a bouquet for tomorrow＝3.8 潮汐任务四章五幕/OST 曲名《予以明日的花束》，禁直译「明天的一束花」。
    (r"\b(?:a\s+)?bouquet\s+for\s+tomorrow\b", "明天的一束花", "《予以明日的花束》"),
    (r"\b(?:a\s+)?bouquet\s+for\s+tomorrow\b", "给明天的花束", "《予以明日的花束》"),
    (r"\b(?:a\s+)?bouquet\s+for\s+tomorrow\b", "明日之花束", "《予以明日的花束》"),
    (r"\b(?:a\s+)?bouquet\s+for\s+tomorrow\b", "明日花束", "《予以明日的花束》"),
    #   shore：原片中文行直留拉丁「Shore。」＝漏译，官中对应「彼岸」。
    (r"\bshores?\b", "Shore", "彼岸"),
    (r"\bfinal\s+beta\s+test\b", "最终内测", "最终测试"),
    # --- 2026-12-10 同上片：#68/#78 的 badger 是主播对观众 Badger 的称呼，不是动物「獾」---
    (r"(?i)\bbadger\b", "獾", "Badger"),
    # --- 2026-12-16 《Music Composer Reacts - A Future Woven from Bouquets｜Lily》二校回灌 ---
    #   A Future Woven from Bouquets＝3.8 莉莉角色主题曲《予以明日的花束》，禁直译成
    #   「由花束编织的未来 / 未来的花束 / 从花束编织的未来」等（英文参考行锚定，仅中文行替换）。
    (r"\b(?:A\s+)?Future\s+Woven\s+from\s+Bouquets\b", "由花束编织的未来", "《予以明日的花束》"),
    (r"\b(?:A\s+)?Future\s+Woven\s+from\s+Bouquets\b", "花束编织的未来", "《予以明日的花束》"),
    (r"\b(?:A\s+)?Future\s+Woven\s+from\s+Bouquets\b", "从花束编织的未来", "《予以明日的花束》"),
    (r"\b(?:A\s+)?Future\s+Woven\s+from\s+Bouquets\b", "未来的花束", "《予以明日的花束》"),
    (r"\b(?:A\s+)?Future\s+Woven\s+from\s+Bouquets\b", "花束织就的未来", "《予以明日的花束》"),
    (r"\b(?:A\s+)?Future\s+Woven\s+from\s+Bouquets\b", "花束编织出的未来", "《予以明日的花束》"),
    # --- 2026-12-24 鸣潮 4.0 沙多里斯主题曲《予你无言的心跳》reaction 三校回灌 ---
    #   歌词 ASR 误听导致整句误译，只挂英文参考行锚、禁裸键（「培根」「溜走了」是正常中文词）。
    #   cold, hard bacon（原词 cold, forsaken place）→ 官中「你是这孤独凄凉的世上最为甜蜜的存在」。
    (r"\bcold,?\s+(?:hard\s+)?bacon\b", "冰凉又硬的培根", "最为甜蜜的存在"),
    #   if boys slip away（原词 'fore it slips away）→ 官中「愿时光在流逝前能迟疑片刻」。
    (r"\bslip\s+away\b", "如果男孩们", "在它"),
    (r"\bslip\s+away\b", "溜走了", "溜走之前"),
    #   Blaze, words just don't（ASR 把 Words 听成 Blaze）→ 官中「千言万语却词不达意」。
    (r"\b(?:blaze|Blaze),?\s+words\s+just\s+don'?t\b", "Blaze，话就是说不", "千言万语却"),
    (r"\bcome\s+out\s+right,\s+but\s+I'?m\s+proud\s+of\b", "好，但我", "词不达意，但我"),
    #   aren't you just sweet as sin? In this cold, forsaken place → 官中「你是这孤独凄凉的世上」。
    (r"\bsweet\s+as\s+sin\b", "你真是甜得要命，不是吗？在这方面", "你是这孤独凄凉的世上"),
    # --- 2026-12-24 鸣潮 3.8 莉莉 EP《Lily Grace》作曲家 reaction 三校回灌 ---
    #   谷翻把 Wuthering Waves 直译成《咆哮之浪》《咆哮之波》；英文参考行锚定，只改中文行（禁裸键）。
    (r"\bW(?:u|ea)?thering\s+Waves\b", "咆哮之浪", "鸣潮"),
    (r"\bW(?:u|ea)?thering\s+Waves\b", "咆哮之波", "鸣潮"),
    #   谷翻把曲名 Grace 音译成「格蕾丝」；官方曲名保留拉丁原名《Lily Grace》。锚在原句 react … Grace 上，免伤同名英文人名。
    (r"\breact\b.*\bGrace\b", "格蕾丝", "《Lily Grace》"),
    # --- 2026-12-24 《I Watched, Inside Wuthering Waves》IGN 专访 reaction 三校 ---
    #   Solon Lee 的 GOAT 梗：人名先由 BILINGUAL_TERMS 归一为「李松伦」；goat 同现时把直译「那只山羊」改「史上最佳」。
    (r"(?i)\bsol\s+on\s+lee\b.*\bgoat\b", "那只山羊", "史上最佳"),
    #   清宵演示段 ASR 音近错形：动销风格→动作风格、浮情→浮空、健身→剑身（只挂同 cue 锚，禁裸键）。
    (r"动销风格", "动销风格", "动作风格"),
    (r"浮情|清宵|万剑归宗", "浮情", "浮空"),
    (r"浮情|清宵|万剑归宗", "健身", "剑身"),
    #   Order of the Deep 官中=隐海修会（黎那汐塔）；仅与莫塔里家族/黎那汐塔同场时纠正泛称「教会」。
    (r"莫塔里家族|黎那汐塔|狂欢节", "教会", "隐海修会"),
    #   IGN 英字 In this poetic experience：充满视野（ASR 误听）→充满诗意。
    (r"充满视野", "充满视野", "充满诗意"),
    #   逻辑漏译：而不是在不理解的情况下反复失败（原译脱「不」）。
    (r"不理解的情况下反复失败", "而是", "而不是"),
    # --- 2026-12-25 明日方舟《午夜钟敲十三下》作曲家 reaction 三校回灌（英文参考行锚定，禁裸键）---
    #   Arknights 被 ASR 记作 Ark Knight's / Ark Knights（#2/#140；#1 裸键已由 BILINGUAL_TERMS 兜底）。
    (r"\bArk\s*Knights?(?:'s)?\b", "方舟骑士", "《明日方舟》"),
    #   曲名《午夜突击》是 13 Strikes at Midnight 的机翻错形；锚在 Midnight / 13 Strikes 上。
    (r"\bMidnight\b|\b(?:13|Thirteen)\b.*\bStrikes?\b", "午夜突击", "《午夜钟敲十三下》"),
    #   干员 Morpheus 官方简中=莫菲丝（非莫菲斯）；只在 operator Morpheus 语境纠偏。
    (r"\boperator\s+Morpheus\b", "莫菲斯", "莫菲丝"),
    #   制作人员：作曲读作 Nakaru Nagashima=永岛光（INSPION）；歌手 Yuchi=ゆっち（牧野由依）；作词人 Sushu=そうちょう。
    (r"\bNagashima\b", "长岛中", "永岛光（INSPION）"),
    (r"\bYuchi\b|\bYucchi\b", "尉尉", "ゆっち（牧野由依）"),
    (r"\bSushu\b|\blyricist\b", "溯心", "そうちょう"),
    #   服务器口径：Chinese servers=国服；global version=国际服。
    (r"\bChinese\s+servers?\b", "大陆服务器", "国服"),
    (r"\bglobal\s+version\b", "全球版本", "国际服"),
    # --- 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction 三校回灌 ---
    #   官中口径：Journey Log=漂泊行迹；La Zone/Lawless Zone=无法地带；Annihilation Mode=爆裂模式；
    #   Airsphere utility=空泡；Strider/mech suit=隧铠（Exostrider=隧者，两者不可混用）；
    #   Prom/Promth/Promise Crucible=普罗米厄（熔炉）；Promeus/Chromos=普罗米厄；
    #   Frostlands Transit Port=冰原运输港；Ashridge-Promith Dynamics=灰岭-普罗梅斯动力；
    #   Mechsuit Prime=「铠影跃升」；WavesLine=飞讯；Lucilla（4.0 露希尔，非 3.x 洛瑟菈）；gloer=格洛尔。
    #   全部英文参考行锚定、禁裸键（拉区/内鬼/空气囊/心月狐/机甲战衣/洛瑟菈 均可能在他处合法出现）。
    (r"\bJourney\s+Log\b", "旅程日志", "漂泊行迹"),
    (r"\bLa\s+Zone\b|\bLawless\s+Zone\b", "拉区", "无法地带"),
    (r"\bannihilation\s+mode\b", "歼灭模式", "爆裂模式"),
    (r"\bair\s*p(?:ocket|here)\b|\bairsphere\b", "空气囊", "空泡"),
    (r"\bMech\s*suit\s+Prime\b", "机甲战衣", "「铠影跃升」"),
    (r"\bmech\s*suit\b|\bstrider\b", "机甲战衣", "隧铠"),
    (r"\b(?:strider|spider(?:-?man)?)\b", "隧者脱离", "隧铠已解除"),
    (r"\bequip\s+the\s+strid", "隧者", "隧铠"),
    (r"\b(?:Promeus|Chromos|Chromus)\b", "克罗莫斯", "普罗米厄"),
    (r"\b(?:Promeus|Chromos|Chromus)\b", "克罗默斯", "普罗米厄"),
    (r"\b(?:Promise|Promth|Prom)\b", "应许", "普罗米厄"),
    (r"\b(?:Prom(?:ise)?|Promth)\s+Crucible\b", "应许熔炉", "普罗米厄熔炉"),
    (r"\b(?:Astridge\s+Promise\s+Dynamics|Ashridge[-\s]+Promi?th\s+Dynamics)\b", "灰岭动力", "灰岭-普罗梅斯动力"),
    (r"\bFrostlands\s+Transit\s+Port\b", "霜地中转港", "冰原运输港"),
    (r"\b(?:include|pick(?:ed)?)\s+Lucilla\b", "洛瑟菈", "露希尔"),
    (r"\blarer\b", "内鬼", "骗子"),
    (r"\bgloer\b", "心月狐", "格洛尔"),
    # --- 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction 三校回灌 ---
    #   官方依据同 40here：4.0 版本内容说明 news/detail/6045；3.1 官方页 news/detail/4211。
    #   以下错形可能在别的语境合法出现（普通人名/地名/通用词/货币），一律英文参考行锚定、禁裸键。
    (r"\bAnasta\b", "安娜斯塔", "安娜"),
    (r"\bshell\s+credits?\b", "壳币", "贝币"),
    (r"\bMangzhou\b", "芒州", "梦州"),
    (r"\b(?:federated|federal)\s+cities\b", "联邦诸城", "联邦城"),
    (r"\bLara(?:belle)?\b|\bLora\s*Bell\b|\bLaura\s*Bell\b|\bLara\s*Bell\b", "劳拉·贝尔", "拉比卢"),
    (r"\bMuMu\b", "MuMu", "哞哞"),

    # --- 2026-12-26 鸣潮 4.0 主线第 2 部分 Reaction《I CRIED... REALLY HARD》三校回灌 ---
    #   泛词/常见意象错形：一律英文参考行锚定、禁裸键（零点/法外之地/鹰队/白鸽 在别处可能合法）。
    (r"\bground\s+zero\b", "零点", "原爆点"),
    (r"\blawless\s+(?:zone|area|land)\b", "法外之地", "无法地带"),
    (r"\bhawks?\b", "鹰队", "鹰派"),
    (r"\bdoves?\b", "白鸽", "鸽派"),
    (r"\bhulk\s+faction\b", "浩克派系", "鹰派"),
    (r"\bFA\s+Auction\b", "FA拍卖行", "浮士德拍卖行"),
    (r"\b(?:Foss|False|Faust)(?:\s+Auction)?\b", "福斯拍卖行", "浮士德拍卖行"),
    (r"\bnightmare\s+(?:td|tacit)", "Nightmare 残象", "梦魇残象"),
    (r"\bcopier\b", "复印机", "共鸣拷贝"),
    (r"\bWavelines?\b|\bWaves?\s*Lines?\b|\bWavesLine\b|\bWeline\b|\bRaiseline\b", "波线", "飞讯"),
    (r"\btacitite\b|\btacetite\b|\btassite\b|\btantalum\b", "黑石", "逆相黑石"),
    # --- 2026-12-31 鸣潮 2.x 终曲《远光点》reaction 二校：曲名/专名英文参考行锚定 ---
    #   以下错形（音译名/直译词）在别处可能合法出现，一律英文参考行锚定、禁裸键。
    #   Aphelion（先约电台 EP2.7 曲名《远光点》）ASR 作 Aelion；谷翻音译「艾利昂」或留拉丁。
    (r"\bA(?:ph)?elion\b", "艾利昂", "《远光点》"),
    (r"\bA(?:ph)?elion\b", "Aelion", "《远光点》"),
    #   Reveries in the Crimson Beyond（OST《梦寐深海》曲目《酣梦于彼岸深红》）被 ASR 吞成 Breeze in the。
    (r"\bCrimson\s+Beyond\b", "Crimson Beyond", "《酣梦于彼岸深红》"),
    (r"\bBreeze\s+in\s+the\b", "微风拂面", "《酣梦于"),
    #   Galbrena（嘉贝莉娜）ASR 断成 Gal / Brena，谷翻音译「加尔·布雷娜/布雷娜」。
    #   长串在前：加尔·布雷娜→嘉贝莉娜 必须先于 布雷娜→嘉贝莉娜，否则拆成「加尔·嘉贝莉娜」。
    (r"\bGalbrena\b|\bGal\s*Brena\b|\bBrena\b", "加尔·布雷娜", "嘉贝莉娜"),
    (r"\bGalbrena\b|\bGal\s*Brena\b|\bBrena\b", "布雷娜", "嘉贝莉娜"),
    #   Bren's lullaby（Galbrena's Lullaby 被 ASR 吞音）谷翻音译「布伦的摇篮曲」。
    (r"\b(?:Galbrena|Bren)'?s\s+lullab\w*", "布伦的摇篮曲", "嘉贝莉娜的摇篮曲"),
    #   Fractsidus（残星会）2.7 终章：ASR 误听 Fraidus，谷翻音译「弗雷迪斯/弗雷杜斯/弗赖杜斯」或留拉丁。
    #   与 WUWA_MISSING_CHECK / ENDFIELD_BI_CONTEXT 既有口径一致（禁写成芙露德莉斯）。
    (r"\b(?:Fraidus|Fractsidus)\b", "弗雷迪斯", "残星会"),
    (r"\b(?:Fraidus|Fractsidus)\b", "弗雷杜斯", "残星会"),
    (r"\b(?:Fraidus|Fractsidus)\b", "弗赖杜斯", "残星会"),
    (r"\b(?:Fraidus|Fractsidus)\b", "Fraidus", "残星会"),
    (r"\b(?:Fraidus|Fractsidus)\b", "Fractsidus", "残星会"),
    #   Dark Tide（黑潮）谷翻直译「黑暗潮汐/黑暗的潮水/暗潮」或留拉丁。
    (r"\b[Dd]ark\s+[Tt]ides?\b", "黑暗潮汐", "黑潮"),
    (r"\b[Dd]ark\s+[Tt]ides?\b", "黑暗的潮水", "黑潮"),
    (r"\b[Dd]ark\s+[Tt]ides?\b", "暗潮", "黑潮"),
    (r"\b[Dd]ark\s+[Tt]ides?\b", "Dark Tide", "黑潮"),
    #   Chimera（奇美拉，利维亚坦所造黑潮造物，寄宿于嘉贝莉娜体内）谷翻作「嵌合体/喀迈拉」或留拉丁。
    (r"\bChimera\b", "嵌合体", "奇美拉"),
    (r"\bChimera\b", "喀迈拉", "奇美拉"),
    (r"\bChimera\b", "Chimera", "奇美拉"),
    #   「州长→总督」仅限奥古斯塔（七丘总督）语境；单行 "governor." 锚不到 Augusta 时留给逐 cue 侧车，
    #   不建通用键，防误伤美国州长等本义（本片 #99 由成品逐条校准处理）。
    (r"(?:saves\s+us\s+all|Augusta|Septimont).*\bgovernor\b|\bgovernor\b.*(?:saves\s+us\s+all|Augusta|Septimont)",
     "州长", "总督"),
]


# --- 2026-09-08 负向排除上下文（高歧义词防护，仅双语模式）---
# BILINGUAL_TERMS/CONTEXT_MAP 中个别词在特定口语/非游戏语境会误伤。例：
#   帐篷=十连 是抽卡术语，但语言讨论语境 tent 是 text 的 ASR 误听；
#   简而言之=这个短片里 是机翻错形，但参考行 in short 本就是"简而言之"。
# 机制：术语被替换后，若参考行(英文)命中下列任一排除正则，回滚该替换并从命中统计移除。
# 结构：{wrong: (right, (排除正则...))}，right 用于回滚（须与所在术语表的 value 一致）。
# 比无条件替换更精准，不依赖人工负例注释。新增歧义词时按此结构追加。
EXCLUDE_CONTEXT = {
    # --- 2026-11-21 《3.8 主线·予以明日的花束》韩语生肉二校（7894 cue） ---
    #   방송 在主播口播里=直播，但列车/报站语境是「广播」；参考行含列车/报站锚点时回滚，
    #   避免「列车售卖直播」「报站直播」这类硬伤（#794/#1286/#1345/#1930/#3531/#3535/#5981）。
    "广播": ("直播", (r"열차|안내\s?방송|정차역|도착역|역\s?안내|방송\s?들었|방송을\s?통해|그\s?방송",)),
    #   수호시 在 3.8 里是「守护城市」的普通短语（#5649），KO_CONTEXT 的「守护城→守护神」
    #   会把「守护城市」咬成「守护神市」；韩文含 수호시는 사람 时回滚。
    "守护城": ("守护神", (r"수호시는\s?사람",)),
    #   별자리→心 是岁主「心」的官中口径；但 하늘의 별자리 是字面「天上的星座」（#5551），
    #   该语境回滚，保留「天上星座」。
    "星座": ("心", (r"하늘의\s?별자리",)),
    # --- 2026-11-18 明日方舟《The Amiya Dance Is a Breakup Song》二校：原视频标题保留英文 ---
    #   AK_TERMS 既有裸键 Amiya→阿米娅 会把中文行里的原视频标题咬成「Chubby 阿米娅 Dance」；
    #   参考行含完整标题 Chubby Amiya Dance 时回滚（本片 #90 唯一命中）。
    "Amiya": ("阿米娅", (r"Chubby\s+Amiya\s+Dance",)),
    # --- 2026-11-18 Kydro 3.8 莉莉主线二校：Cassandra 流行文化梗保留 ---
    #   剧情人物 Cassandra 官中=卡瓦莎；但主播在《生化危机》发布会梗里说的 Cassandra
    #   是流行文化人物，不能改。按参考行 Resident Evil/生化危机 回滚。
    "卡桑德拉": ("卡瓦莎", (r"Resident\s+Evil|生化危机|バイオハザード|레지던트\s*이블",)),
    "卡珊德拉": ("卡瓦莎", (r"Resident\s+Evil|生化危机|バイオハザード|레지던트\s*이블",)),
    # --- 2026-11-08 Jadealy 3.8 片深度二校：由纪→绯雪 正向归正（一校误判已纠正）---
    #   一校把「由纪→绯雪」判为跨片误伤，按参考行含 Yuki 就回滚；实测本片 Yuki/Y uki/Fy uka
    #   均指官中「绯雪」（萌娘百科译名对照表 Hiyuki=绯雪；官微「绯雪特别定制『月沉霜』」；
    #   T1 #363「飞雪的活动换取/将开启」与 #364「又是由纪」呼应；#663-723 绯雪服饰展示段）。
    #   现改为「参考行**不含** Yuki 族锚点才回滚」：本片 Yuki 语境让学习库 confirmed 裸键
    #   bi|由纪→绯雪 正常生效；其它片非 Yuki 语境的真名「由纪」仍原样保留，零跨片误伤。
    #   ⚠ 表达「整行不含 X」必须用 ^ 行首否定环视；re.search 下 (?!.*X) 会从 X 之后的位置误匹配。
    "由纪": ("绯雪", (r"^(?!.*(?:\bYuki\b|\bY\s*u\s*ki\b|\bFy\s*u\s*ka\b|\bHi\s?y?uki\b))",)),
    #   bi|快捷方式→快捷径 把正常词改造成生造词，按 shortcuts / exposition 参考行回滚。
    "快捷方式": ("快捷径", (r"\bshortcuts?\b", r"\bexposition\b")),
    #   2026-11-09 战双「A Comet's Afterglow」二校：#1232 参考行 'Dark skin'（指角色肤色）
    #   被 PGR_EN_TERMS 的裸键「皮肤→涂装」改成「黑涂装」，语义全错。肤色语境按参考行回滚。
    #   ⚠ 只处理「肤色」这一路。#760「These are coatings, I guess, like skins」里的「皮肤」
    #     是对英文 skins 的**注释词**，看似可用 `coatings…like skins` 窄正则一并回滚——
    #     **实测不可行**：EXCLUDE 回滚是 `new.replace(right, wrong)` 的**全行替换**
    #     （已知限制，见 _doc.py 2026-11-07 条目），该行回滚前已含两个「涂装」
    #     （原有的 + 本规则产出的），回滚会把两者一并变回「皮肤」，得到
    #     「我想这些是皮肤，就是皮肤」，比不回滚更糟。故只留肤色两条，#760 作为
    #     可接受残差（幂等检查会显示这 1 处），成品侧保留正确写法。
    #   ⚠ 本条同时约束 bi/ak/pgren 三个分支（pgren 的 EXCLUDE 回滚层同日补上）。
    "皮肤": ("涂装", (
        r"\bdark skin\b", r"\bskin (?:colou?r|tone)\b",
        # 2026-12-27 战双《RANKING…GRAY RAVEN ULTIMATES》1784 版二校复跑实测的 2 处回归（裸键「皮肤→涂装」
        #   误伤本义）：#589 "my skin is"（人身皮肤）；#68 参考行被断词切成 "extra tough"，skin 落在
        #   下一 cue #69（"skin or something"），故两条锚分开写——不能直接用 \bskin\b 放行，否则 #589 漏网。
        r"\b(?:my|your|his|her|our|their)\s+skin\b",
        r"\bextra\s+tough\b",
        # 同一句的下半截：#69 "skin or something"（机翻「皮肤什么的」）同属本义，一并回滚。
        r"\bskin or something\b",
    )),
    # 2026-12-27 同片二校：
    #   #1525 "Nirvana." 独立成句，是主播拿 Nirvatia 玩谐音梗（上一 cue #1523 才念过 Nirvashia），保留「涅槃」。
    #   ⚠ 锚点必须允许「无 >> 前缀」：参考行就是纯 "Nirvana."，写成 >>? 会把 > 变成必选、整条永不命中。
    #   （同片 #1100「超频」不再走 EXCLUDE：错形「超频」是正确形「超频演算」的子串，exclude_rollback 的
    #     `wrong not in new` 判据天然不成立；根因已改为退役 PGR_EN_TERMS 裸键、改走 overclock 英文锚定。）
    "涅槃": ("涅缇娅", (r"^\s*(?:>>\s*)?[Nn]irvana\.?\s*$",)),
    #   T1 官中台词 #363 原文即「飞雪的活动换取」：Entity("绯雪") 的 variants 含「飞雪」，
    #   无条件裸键会改坏官方一手台词。按官中参考行回滚，T1 优先；不收紧 Entity 本体，
    #   以免影响其他片里「飞雪」作为 ASR 错形的正常归正。
    "飞雪": ("绯雪", (r"飞雪的活动换取",)),
    # --- 2026-11-08 鸣潮 3.8 Lily 前瞻片：列车乘客≠明日方舟干员「异客」 ---
    # Entity("异客") 的 ctx 只有裸 passenger，且 _CONTEXT_COMPILED 用 re.I；
    # 交通语境回滚为「乘客」，不收紧 Entity 本体，避免影响明日方舟正常 Passenger 命中。
    "乘客": ("异客", (
        r"\b(?:train|trains|railway|rail|station|platform|lounge|coach|bus|flight|airline|airport|subway|metro|taxi|ferry|cruise)\b",
        r"\ball\s+kinds\s+of\s+passengers\b",   # 2026-11-08 Jadealy #190：泛指列车乘客，非干员
        r"\battention\s+passengers?\b",          # 2026-11-09 WuWa3.8 #57 列车广播"Attention passengers, dinner…"，交通语境铁证
    )),
    # --- 2026-10-22 Tenha 鸣潮全 EP reaction 片负例 ---
    # ① \bAngel\b=安吉尔 的负例：歌词里的“天使”。本片 #945 "angel consumes"、
    #    #1854 独立成行 ">> Angel" 都被基线误改成“安吉尔”，歌词语境回滚。
    "天使": ("安吉尔", (r"\bangel consumes\b", r"^\s*>>?\s*angel\s*$",
                        r"\b50\s*/\s*50\s*angel\b",      # 2026-10-22 #66 频道名 50/50 Angel
                        r"\bfallen\s+angel\b",           # 2026-11-09 本片 cue484：fallen angel 普通"堕落天使"，非角色安吉尔
                        r"\bpurgatory\s+angel\b")),      # 2026-11-09 WuWa3.8 #202 "Purgatory angel"普通意象，非角色安吉尔（re.I 使小写 angel 也命中正向锚）
    "帐篷": ("十连", (r"\bwritten tent\b",)),                              # 语言讨论语境 tent=text 误听
    # --- 2026-10-22 Gacha Games Have A Villain Problem 基线误伤 ---
    # #61 Batman: Arkham Knights 的「骑士」被学习库 bi|骑士（confirmed）改成「明日方舟」；
    #   CONTEXT_MAP 的负向后顾管不到学习库注入，这里按参考行回滚。
    "骑士": ("明日方舟", (r"\bArkham Knights?\b",)),
    # #238 conducted an online survey 被 conduct->指挥 改成「指挥了在线调查」；
    #   调查/研究/访谈语境回滚（音乐语境 conduct=指挥 的规则保持不变）。
    "进行": ("指挥", (r"\bconduct(?:s|ed|ing)?\b[^\n]*\b(?:survey|research|study|interview|investigation|experiment)s?\b",)),
    "行为": ("指挥", (r"\bconduct(?:s|ed|ing)?\b[^\n]*\b(?:survey|research|study|interview|investigation|experiment)s?\b",)),
    # --- 2026-09-08 NO ONE CAN CONTROL THEMSELVES! 负例沉淀 ---
    # #1049 "In short, Fong Hold has weathered..."——In short 本就是"简而言之"，
    # 参考行命中 in short 时回滚，防 \bshort\b=短片 规则误伤。
    "简而言之": ("这个短片里", (r"\bin short\b", r"^\s*short\b", r"\bshort,\s*it\b")),
    # #1041/#1078/#1086 main frame=主框架（玄方城主系统/主机），非"画面"；
    # 参考行命中 main frame 时回滚 \bframe\b=画面 规则（防把主机误译成画面）。
    "框架": ("画面", (r"\bmain frame\b",
                    r"\bwelcome\s+to\s+the\s+frame\b")),  # 2026-11-09 本片 cue773：welcome to the frame 普通"框架"
    # --- 2026-09-10 WW 3.1 Story Reaction (Stream #2) 负例 ---
    # \bseal\b=封印 规则的负例：官方名词"雪绒海豹"（Snowplush Seal）语境下回滚，
    # 参考行命中 seal 时先被 CONTEXT 改成"雪绒封印"再整词换回，不影响行内其他"封印"。
    # 2026-10-27 补：复数 seals / 小海豹（seal pup）两种语境，防止 3.1 雪绒海豹被误改。
    "雪绒海豹": ("雪绒封印", (r"\bseals?\b",)),
    "小海豹": ("小封印", (r"\bseal\b",)),
    # --- 2026-10-05《鸣潮》3.7 精校报告沉淀复查所得高歧义负例（用户："以官方中文为准"）---
    # ① \bSushi\b -> 穗穗(Suisui) 的负例：**真食物寿司**。
    #    实测 "I love eating sushi with my friends" + 中文行"我喜欢吃寿司" 被误改成
    #    "穗穗很好吃"。食物语境回滚；穗穗被 ASR 咬成 Sushi 时不含食物词，仍正确归穗穗。
    "寿司": ("穗穗", (
        r"\beat(?:ing|en|s)?\b", r"\bfood\b", r"\bmeal\b", r"\brestaurant\b",
        r"\bmenu\b", r"\bchef\b", r"\bcook(?:ing|ed)?\b", r"\border(?:ed|ing)?\b",
        r"\bdelicious\b", r"\btasty\b", r"\byummy\b", r"\bsnack\b", r"\brecipe\b",
        r"\brice\b", r"\braw fish\b", r"\bsoy sauce\b", r"\bchopsticks\b",
        r"\bbreakfast\b", r"\blunch\b", r"\bdinner\b", r"\bhungry\b", r"\bplate\b",
        # ── 2026-11-07 补：本片 cue60/69/164/166 四处真食物寿司实证漏网（原词表全不命中）──
        #   c60 "while I indulge in my sushi." / c69 "Man, sushi is a great invention." /
        #   c164 "in love with my sushi." / c166 "that was um a bowl of sushi."
        #   全部用**精确短语**，禁 \bmy\b（过宽会把「穗穗被 ASR 咬成 Sushi」的真场景一起回滚）。
        r"\bindulge\b", r"\binvention\b", r"\binvented\b", r"\bbowl\ of\b",
        r"\bin\ love\ with\b", r"\bsushi\s+bar\b", r"\bpick\ up\b",
        r"\bbuy(?:ing)?\b", r"\bself\b", r"\bsome\b", r"\bgot\s+myself\b",
    )),
    # ── 2026-11-07 补：\bLily\b -> 百合->莉莉 的负例 ——「光百合/光之莉莉」是既有正确形，
    #   不得被 \bLily\b 锚二次咬成「光莉莉」。回滚语义见 engine.py 的 EXCLUDE_CONTEXT 段
    #   （替换后若参考行命中负例正则，则 new.replace(right, wrong) 还原）。
    #   ⚠ 2026-11-07 历史片源回归再补：**「百合」在鸣潮 3.8 是版本标题「旧梦凋零的百合」**，
    #   官方英文 "Lily blooming alone in the crossfire of war" / "Lily weaves fleeting
    #   dreamlands"，此时 Lily 指版本名而非共鸣者「莉莉」；另有关卡元素「几个百合踏板」
    #   （few lily pedals）。两者皆非角色 ⇒ 一并列入负例回滚。
    #   实证：3.8 日语片 src_old.srt #478/#479/#527 + 38dev_before_r3.srt #881 共 4 处误伤。
    #   本片 #1244「doesn't affect Lily sales much.」（角色销量）与 #1364「Lily.」（角色）
    #   不命中以下任一负例 ⇒ 仍正确归「莉莉」。
    "百合": ("莉莉", (
        r"\blight\s+[Ll]ily\b",
        r"\blily\s+blooming\b",
        r"\blily\s+weaves\b",
        r"\blily\s+blooms?\b",
        r"\bdreamlands?\b",
        r"\blily\s+pedals?\b",
        # 2026-11-08 Jadealy 3.8：#281 "a field of lily purple cloud." 是官方百合花田意象，
        #   非共鸣者莉莉；命中则回滚（该 cue 终稿与源同形，回滚后幂等 0 改动）。
        #   #39 "Lilies for Lily." 双关句不在此列：全行回滚会吃掉人工精确修好的第二个「莉莉」，
        #   改由 CONTEXT_MAP 的「幂等收口条」处理（见 3.8 Lily 段）。
        r"\bfield\s+of\s+lily\b",
        r"\blily\s+purple\b",
        # 2026-11-09 WuWa3.8 #18：主播念花义 lilies（ASR 碎片 "l ilies"），中文「百合花呀」
        #   是花非角色；s* 同时覆盖碎片与完整 lilies。负前瞻排除 #39 "Lilies for Lily."
        #   双关句——其幂等收口条要求先到「莉莉给莉莉」，全行回滚会打断链（见 CONTEXT_MAP 收口条）。
        r"\bl\s*ilies\b(?!\s+for\s+lily)",
    )),
    # 2026-11-04：①号负例的姊妹条——\bSuisei\b -> 穗穗 的负例：**hololive 星街すいせい**。
    #   Suisei 这个罗马字在 VTuber 语境里首先是星街彗星（Hoshimachi Suisei），
    #   而鸣潮 3.5 角色穗穗的 ASR 形也是 Suisei；靠企划词回滚，鸣潮语境不受影响。
    "水成": ("穗穗", (
        r"\bhoshimachi\b", r"\bsuper\s*nova\b", r"\bcomet\b", r"\basteroid\b",
        r"\bhololive\b", r"\bfubuki\b", r"\bpekora\b", r"\bkyaruko\b",
    )),
    # ② \bSanctum\b -> 万相神宫 的负例：**普通"圣所/密室"**。实测 "a holy sanctum" 被误改。
    #    宗教/建筑通用语境回滚；Manifold Sanctum 与 ASR 错形 sectum 不含这些词，仍正确归万相神宫。
    "圣所": ("万相神宫", (
        r"\bholy\b", r"\bsacred\b", r"\bshrine\b", r"\btemple\b", r"\bsanctuary\b",
        r"\bchurch\b", r"\bcathedral\b", r"\bmonastery\b", r"\bchapel\b",
        r"\binner sanctum\b", r"\bsanctum sanctorum\b", r"\baltar\b", r"\bdeity\b",
    )),
    # ③ \bParagon\b -> Paragon(称号) 的负例：英语成语 "a paragon of virtue/excellence"
    #    =楷模/典范（普通语义）。实测 "a paragon of virtue" 被误改成称号 Paragon。
    #    注：第 3745/5068 行已注明"'典范'为常用词义错位，不固化"，此处补齐回滚保护。
    "典范": ("Paragon", (r"\bparagon of\b", r"\bparagon\.?\s+(?:of|for)\b",
                        r"\bits\s+paragon\b")),                # 2026-11-09 本片 cue2507：its paragon 普通名词"典范"，非称号
    # ④ \bswimming\b -> 锁暝(Suoming) 的负例：**真·游泳/固定短语与比喻**。
    #    up 主常把 Suoming 玩梗念成 swimming（归锁暝），但 "go swimming"（双关梗，
    #    原文保留游泳二字更忠实原声）与 "swimming in an ocean/sea"（情感比喻）须回滚。
    "游泳": ("锁暝", (
        r"\bgo swimming\b", r"\bgoes swimming\b", r"\bwent swimming\b",
        r"\bswimming in\b", r"\bocean\b", r"\bsea\b", r"\bpool\b", r"\bunderwater\b",
        r"swimming instructor", r"learn(?:ed)? to swim", r"learn how to swim",
    )),
    "游泳教练": ("锁暝州监", (r"swimming instructor",)),
    # ⑤ "守望者" -> 守岸人(Shorekeeper) 的负例：**真·Watcher（守望/观察者）**。
    #    2026-10-10 鸣潮 3.7 reaction 片（I Have Cried Again）：主播把梦州岁主心月狐
    #    称作 the Watcher/Guardian（cue38/45），谷翻作"守望者/监视者"，与黑海岸守岸人
    #    (Shorekeeper) 毫无关系；学习库 bi|守望者->守岸人 候选在此语境误伤。
    #    Shorekeeper 不会被 ASR 咬成 watcher（音不近），命中 \bwatchers?\b 即回滚
    #    （watches 不含 watcher 形，Shorekeeper watches over... 不误回滚，实测）。
    "守望者": ("守岸人", (r"\bwatchers?\b",)),
    # ⑥ "监护人" -> 岁主（Guardian ctx）的负例：**法律/家庭语境的 guardian**。
    #    2026-10-10 实测 "the child's guardian must be present" 被误改成岁主。
    "监护人": ("岁主", (
        r"\bchild(?:'s)?\s+guardian\b", r"\blegal guardian\b",
        r"\bguardians?\s+of\s+(?:a|an|the)?\s*(?:minor|child|children)\b",
        r"\bcustody\b", r"\bminor\b", r"\borphan(?:ed)?\b", r"\bfoster\b",
    )),
    # ⑦ "卫报" -> 岁主（Guardian ctx）的负例：**英国《卫报》(The Guardian)**。
    #    2026-10-10 实测 "The Guardian is a British newspaper" 被误改成岁主。
    "卫报": ("岁主", (
        r"\bnewspaper\b", r"\bBritish\b", r"\beditorial\b", r"\bjournalist\b",
        r"\breporter\b", r"\bheadline\b", r"\bcolumn(?:ist)?\b", r"\btabloid\b",
    )),
    # ⑧ "融合" -> 热熔(Fusion 属性) 的负例：**combine 动词语境**（2026-10-12 演唱会反应片）。
    #    #2125 "This song kind of combines so many elements" 谷翻"这首歌融合了许多元素"
    #    （动词融合），被学习库"融合->热熔"误改成"热熔了许多元素"。参考行命中
    #    combines/combination 即回滚；Fusion 属性语境（fusion girl 热熔女孩）不误回滚。
    "融合": ("热熔", (r"\bcombin\w+\b",)),
    # ⑨ "满的" -> 全部 的负例：**"满满的爱"被子串咬伤**（2026-10-12 演唱会反应片）。
    #    #2925 "so love" 谷翻"满满的爱"、#3696 "lots of love" 同理：学习库"满的->全部"
    #    子串命中"满满【的】爱"，咬出畸形"满全部爱"。参考行命中 so love/lots of love 即回滚。
    #    2026-11-06《I Played 300 Days》二校补：**"不【满的】声音"同被咬坏**（#102
    #    "很多不满的声音"→"很多不全部声音"，参考行 disgruntled）。"不满"表情绪者一律回滚。
    #    2026-11-15 二校补：鸣潮 #24「满满的信任」（Loads of trust）同被子串咬成
    #    「满全部信任」，参考行 loads of 一律回滚。
    "满的": ("全部", (r"\bso love\b", r"\blots of love\b", r"\bfull of longing\b",
                    r"\bupset\b", r"\bfullest\b", r"\bcompass\b", r"\bfull\s+shot\b",
                    r"\bfull love\b", r"\bso full\b", r"\bdisgruntled\b",
                    r"\bdis(?:a)?satisf\w+\b", r"\bunhappy\b", r"\bnot\s+satisfied\b",
                    r"\bloads of\b", r"\bmuch love\b")),   # 2026-11-18：much love→满满的爱，回滚
    # ⑩ 2026-11-18 鸣潮 2.0–2.4 展示会片：Lux 时装名被裸键「卢克→陆·赫斯」咬成「陆·赫斯斯」。
    #    参考行命中 Lux 即回滚为「卢克」，保留「卢克斯」。
    "卢克": ("陆·赫斯", (r"\bLux\b", r"\bLux\s+outfit\b")),
    # --- 2026-10-27 演唱会/3.3 片：普通 nightmare 不应被 AC8 曲目 Nightmare 实体吃掉；
    #   RV/烧烤语境的 trailer 不是电影宣传片。
    "噩梦": ("Nightmare", (r"\bnightmare\s+loop\b", r"\bthat nightmare\.", r"^nightmare\.$",
                          r"^nightmare\.\s+i\s+messed\b",   # 2026-11-09 本片 cue1314：普通 nightmare
                          r"\bthe\s+nightmare\s+\[music\]")), # 2026-11-09 本片 cue2243：普通 nightmare
    "拖车": ("宣传片", (r"\bbarbecues?\b", r"\bRV\b", r"\bcamper\b")),
    # --- 2026-10-24 Journey Well'ed 二校负例 ---
    # 学习库 bi|溪流(confirmed) 把游戏台词 stream=溪流改成直播；参考行 taint this stream 回滚。
    # 2026-11-06 All 60 Gacha REACTION 补两条负例：白芷/穗穗卡池段的官方初奏是
    # 「清流往复处，自有春山可望。」，英文侧 "Where clean streams flow" 属**歌词意象**而非直播；
    # 同片 #6 "in future streams we'll be able to take a look at those" 才是直播 ⇒ 只能按句式回滚。
    "溪流": ("直播", (r"\btaint this stream\b", r"\bwith that curse\b",
                     r"\bclean\s+streams?\b", r"\bstreams?\s+flow\b",
                     r"\bstreams?\s+beckoned\b")),            # 2026-11-09 本片 cue2182：the streams beckoned 诗意"溪流"，非直播
    # seal=封印 规则误伤雪原动物海豹（#676/#677）；comforting/kill 语境回滚。
    "海豹": ("封印", (r"\bcomforting the seals?\b", r"\bkill a seal\b")),
    # 尤诺 Entity 的 Juno 裸变体误伤主播 Juno Umezono；参考行 Juno Umezono/Amazon 回滚。
    "Juno Umezono": ("尤诺Umezono", (r"\bJuno\s+(?:Umezono|Amazon)\b", r"@JunoUmezono\b")),
    # ⑩ "莱昂" -> 伺夜(Vigil，明日方舟) 的负例：**其他游戏联动角色里昂（Leon）**。
    #    2026-10-12 演唱会反应片 #996/#1008 主播聊某游戏摩托车联动皮肤 "the Leon and ADA
    #    skin"（里昂×艾达），伺夜 Entity 的 \bLeon\b 锚定误伤成"伺夜"。ref 同时命中
    #    ADA 即生化危机联动语境回滚；明日方舟片源 Leon 与 ADA 同现概率低，不影响。
    #    2026-11-13 二校补：鸣潮/漂泊者语境也回滚，防跨游戏把 Leon 吃成伺夜。
    "莱昂": ("伺夜", (r"\bADA\b", r"\b(?:Wuthering\s+Waves|WuWa|Rover|Resonator|Lily)\b")),
    # --- 2026-10-25 鸣潮 4.0 片源：Academy/Federation 参考行锚定的通用语境回滚 ---
    "学院": ("星炬学院", (r"\bAcademy Awards?\b", r"\bPolice Academy\b",
                          r"\bMilitary Academy\b", r"\bAcademy of\b",
                          # 2026-11-06 根因修复：通用锚 \bAcademy\b 会把「华胥/华溪学院」咬成
                          # 「华溪星炬学院」（实测片源 #62＝白芷卡池段）。凡参考行是 Huaxi/Huaxu/
                          # Huashu Academy 一律回滚，交给 CONTEXT_MAP 的 华溪→华胥 窄锚处理。
                          r"\bHuax[iu]\s+Academy\b", r"\bHuashu\s+Academy\b",
                          # 2026-11-15 3.8 二校：主播与歌手聊音乐学院往事的泛称，
                          # 非星炬学院（本片 #2059/#2195）。
                          r"\bsort\s+of\s+this\s+academy\b",
                          r"\bthat\s+tragic\s+academy\b")),
    "联邦": ("新联邦", (r"\bFederation of\b", r"\bRussian Federation\b",
                        r"\bGalactic Federation\b")),
    # --- 2026-10-25 《How Did You Join Arknights or Endfield?》负例 ---
    "卡米尔": ("椿", (r"\bcompanion story\b",)),
    # 「凯尔特」是 凯尔希 的机翻错形，但英文真是 Celtic（历史名词）时必须回滚。
    # 2026-11-01 收窄：《How Did You Join Arknights or Endfield?》#1444 英文
    #   "until just before OG Celtic banner" —— 此处 Celtic 是 ASR 误听 Kelsey，
    #   原 \bCeltic\b 会把正确替换一并回滚，故排除 "Celtic banner" 这一形态。
    "凯尔特": ("凯尔希", (r"\bCeltic\b(?! banner)",)),
    "专注于": ("聚焦于", (r"\bfocus(?:ing|ed)?\b", r"\bfixat\w*\b")),
    # --- 2026-10-27 Back from Vacay 音乐点听直播：旧裸键误伤回滚 ---
    # 观众 Daniel 被 WuWa Dennia 的裸键改成达妮娅；问候语境回滚。
    "丹尼尔": ("达妮娅", (r"\bDaniel\b.*(?:what's up|hi|hey|hello)|(?:what's up|hi|hey|hello).*\bDaniel\b",)),
    # 音乐 pulse（脉搏/律动）被 gacha pulse=pulls 规则改成抽卡；音乐语境回滚。
    "脉搏": ("抽卡", (r"\bpulse\b.*\b(?:pumping|rhythm|beat|tempo|music|track|song)\b|(?:pumping|rhythm|beat|tempo|music|track|song)\b.*\bpulse\b",)),
    # 捐赠者用户名 Enfield Arcane 被终末地 Entity 的 Enfield 变体误改。
    "Enfield": ("终末地", (r"\bEnfield Arcane\b",)),
    # 乐队 The Lumineers 被露米 Entity 的 Lumi 变体咬成「露米neers」（ASR 作 Lumers）。
    "Lumi": ("露米", (r"\bLumers?\b|\bLumineers?\b",)),
    # sub activity=支线活动被「subs=字幕」抽卡术语误改（本片 #1037）。
    "潜艇": ("字幕", (r"\bsub activ\w*\b",)),
    # --- 2026-11-02 EP17「相变临界」英语反应片：鸣潮术语跨片串档 ---
    # 根因不在手写表，在学习库：`bi|哨兵→岁主`、`bi|皇帝→英白拉多` 两条 status=confirmed
    # 由 _learned_terms_for_mode 无条件并入 bi 趟裸键层，于是方舟片里
    # #148 "Sentry be duty."（讨论干员职业）被改成「岁主当值」、
    # #302 "Was that just Emperor over there?"（音频两引擎一致，字面就是 emperor）被改成「英白拉多」。
    # 已 learned-reject 这两个裸形；此处再补参考行负例，兜住今后同类（鸣潮的 Sentinel 不会
    # ASR 成 sentry、官方形是 Imperator，说 emperor/tsar 即字面「皇帝」）。
    # 注：EXCLUDE 只能写在字面量表里，不能靠 Entity(exclude=)——那按 variants 建键，
    #     而 岁主/英白拉多 两条的 variants 取不到「哨兵/皇帝」这两个中文错形键。
    "哨兵": ("岁主", (r"\bsentr(?:y|ies)\b",)),
    "皇帝": ("英白拉多", (r"\bemperors?\b", r"\btsar\b", r"\bkaiser\b")),
    "蒙特利": ("莫塔里", (r"\bMontreal\b",)),
    # ↑ 2026-11-02 兜裸键「蒙特利→莫塔里」：蒙特利 同时是 Montreal（蒙特利尔）的既有译名。
    #   ⚠ 机制限制（见本表头注释）：回滚是**整行** right→wrong，若同行另有一处合法「莫塔里」
    #   会被一起倒回去，故本条仅在「蒙特利」于该行单独出现时才安全（本片 #1530/#1537 均为单提）。
    # --- 2026-11-07 鸣潮 OST 6 reaction（Yuuma）---
    # ⚠ 不在本表加「先约电台 → 鸣潮先约电台」回滚：EXCLUDE 的判据是「wrong in old 且
    #   wrong not in new」，而 right（鸣潮先约电台）**包含** wrong（先约电台）⇒ 永远不进回滚
    #   分支（见 engine.py 负向排除段）。本片 #143 人工定稿用短名、脚本产出全称，属口径
    #   差异不是错误，已在 changelog 注明；要统一只能改 BILINGUAL 键本身，影响面过大。

    # ===== 2026-11-09 鸣潮全共鸣者 reaction Part 2（Bellow City/Ars）二次校准幂等收口 =====
    # 下列均为「为其他片源加的静态规则」在本片普通语境/观众名/ASR 乱码上的误伤，
    # 用高度特定于本片参考行的负向正则回滚，不影响其他片源（他片不会出现这些句子）。
    "抽卡": ("唤取", (r"\bgacha\s+game\w*\b",)),                # cue41：gacha game(w) 类型词，"抽卡游戏"固定搭配；\w 兼容 ASR Gamew
    "崩坏星穹铁道": ("《崩坏：星穹铁道》", (r"\bHong\s+Kong\s+Star\s+Rail\b",)),  # cue53：ASR Honkai→Hong Kong
    "Ananta": ("无限大", (r"\bAnanta\s+is\s+there\b",            # cue60：观众名 Ananta
                         r"\bAnanta\s+um\s+comment\b")),         # cue61：观众名（seen...comment）
    # cue255（wrong=新，行内含多个心月狐，全行回滚会误伤）改用逐 cue 侧车，见 process 的 bi_override。
    "救赎": ("拯救", (r"\bthis\s+is\s+Salvation\b",)),           # cue1128：普通"救赎"，非短片标题《拯救》
    "罪": ("心月狐", (r"\bnot\s+a\s+sin\b",)),                   # cue1181：sin 普通"罪"，非心月狐
    "黑暗面": ("暗面", (r"\bdark\s+side\b",)),                   # cue1767：dark side 通行译"黑暗面"
    "Edge Runners": ("边缘行者", (r"\bunfamiliar\s+with\s+Edge\b",)),  # cue1984：终稿保留英文
    "罗伊人": ("罗伊族", (r"\bis\s+a\s+Roya\b",)),               # cue2068：终稿"罗伊人"
    "Schwan": ("玄方", (r"\bYangyang\s+Schwan\b",                # cue2122：无法确认的 ASR 乱码，不臆测
                      r"\bSchwan\s+Ling\b")),                    # cue2126：同上
    # cue2389（裸键 Ching Sha 与 Sha 语境，行内多同形词，全行回滚误伤）改用逐 cue 侧车。

    # --- 2026-11-09 WuWa 3.8 REACTION 三轮回灌负例（配套 CONTEXT_MAP 尾部同日段）---
    "Suise i": ("穗穗", (
        r"\bhoshimachi\b", r"\bsuper\s*nova\b", r"\bcomet\b", r"\basteroid\b",
        r"\bhololive\b", r"\bfubuki\b", r"\bpekora\b", r"\bkyaruko\b")),
    #   ↑ 复制 L2762 "水成" 族负锚：EXCLUDE 按 wrong 键匹配（见 L12472 循环），
    #     新错形「Suise i」必须自带同组，否则 VTuber 星街彗星语境无从回滚。
    "Camellia": ("椿", (
        r"\bsong\b", r"\btrack\b", r"\bost\b", r"\balbum\b",
        r"\bmusical\s+reference\b")),
    #   ↑ 曲名《Camellia》保护（L2320 注释：本片系存在曲名实证 #284）。right="椿" 为
    #     单字，回滚是全句 replace——曲名句同时含角色「椿」的概率极低，按既有机制接受。
    # --- 2026-11-13 鸣潮 3.8 莉莉 reaction 片（11369 cue）二次校准：学习库裸键 vs 字面义回滚 ---
    #   动机：学习库/扁平表把 总统→校长、乘客→异客、天使→安吉尔、噩梦→Nightmare、
    #   丹尼→达妮娅、Jean Hold→忌炎霍尔德、insider→隐现、maple→格莉卡 的**跨片裸键**
    #   直接套到本片字面义上，成品已逐条人工裁决回字面义；此处补负例保证重跑幂等。
    #   机制同 L490：仅当「原行含普通词、替换后变成专名、且参考行命中负例」才回滚。
    "总统": ("校长", (r"\bpresident\b",)),                        # #845/#849/#904 国家总统
    #   2026-11-14 二校修正：原裸键 \bpassengers?\b 触发面过宽（把「Passenger, stay alert.」这类
    #   明日方舟语境的干员称呼也回滚了），改为「交通/列车播报语境才回滚」，并补齐官中 PV 播报词面：
    #   官中 PV 原句「尊敬的乘客们 / 欢迎你们登上列车 / 请耐心地在大厅等待 / 前往下方寻求列车长的帮助 /
    #   谢谢你们的配合 / 现在是列车的用餐时间」——灵魂列车场景「乘客」即官方说法。
    "乘客": ("异客", (
        r"\b(?:train|trains|railway|rail|station|platform|lounge|coach|bus|flight|airline|airport|subway|metro|taxi|ferry|cruise)\b",
        r"\bdear\s+passengers?\b",
        r"\b(?:welcome|good\s+to\s+have\s+you)\s+(?:you\s+)?aboard\b",
        r"\bconductor'?s?\s+help\b",
        r"\bdinner\s+(?:service|time)\b",
        r"\btrain\s+of\s+souls\b",
        r"\bsoul\s+train\b",
        r"\battention\s+passengers?\b",
        r"\ball\s+kinds\s+of\s+passengers\b",
        # 2026-11-15 3.8 二校：以下两句是列车上的普通“乘客”，非明日方舟干员「异客」；
        # 学习库裸键 passenger→异客 在此语境误伤，按参考行回滚（本片 #878/#1023）。
        # 注意：本块为同名 key 的后定义块，优先生效；勿只改上方 3091 区旧块。
        r"\byou\s*'?\s*re\s+a\s+passenger\b",
        r"\bkeeping\s+passengers?\s+safe\b",
    )),  # #1587/#2260/#2282/#2290/#8259 + 2026-11-14 本片 #541 等 9 条
    "天使": ("安吉尔", (r"(?i:\bangel\b)", r"(?i:\bangels\b)")),   # #7288/#8050 字面天使
    "噩梦": ("Nightmare", (
        r"Nightmare\s+Fuel", r"Nightmare\s+last\s+night",
        r"(?-i:\bnightmare\s+fuel\b)")),                          # #2452/#4529
    "丹尼": ("达妮娅", (r"\bDanny\b", r"\bDonnie\b")),              # #2088/#2638「丹尼还是唐尼」
    "吉恩霍尔德": ("忌炎霍尔德", (r"\bJean\s+Hold\b",)),             # #6507 地名音译，非角色忌炎
    "内幕动画": ("隐现动画", (r"\binsider\s+animation\b",)),          # #4571 insider=内幕
    "枫糖": ("格莉卡枫糖", (r"\bmaple\b", r"\bcereal\b")),           # #6925 加枫糖当麦片
    "联邦": ("新联邦", (r"\bmany\s+other\b", r"\bfederations\b")),   # #854 泛指"其他联邦"
    # --- 2026-11-18 4.0 reaction：Coast Guard 是守岸人早期英文命名 ---
    # 本片 #276/#277 中文保留史实表述「海岸警卫队」，不能被裸键「海岸警卫队→守岸人」抹掉。
    "海岸警卫队": ("守岸人", (r"\bCoast\s+Guard\b",)),
    # --- 2026-11-24 Ryuku 片二校：琉球只在 ASR 同音时才归创作者名 ---
    #   CONTEXT_MAP 的 Ryuku 条会把 Ryukyu 的「琉球」统一成 Ryuku；参考行明确是
    #   冲绳/琉球群岛时必须回滚（right 须与 CONTEXT_MAP 目标值一致）。
    "琉球": ("Ryuku", (r"\bOkinawa\b|\bRyukyu\s+Islands?\b|冲绳",)),
    # --- 2026-11-24 本片二校：两处跨片误伤防护（均为「实体锚点过宽」的既有规则）---
    #   Nvidia 实体在 3.3 语境指娜波摩，但本片是字面的英伟达股价（#264/#488）；
    #   参考行是 stock/stocks 时回滚「英伟达→娜波摩」。
    "英伟达": ("娜波摩", (r"\bstocks?\b|stock\s+price",)),
    #   gacha 的「抽卡→唤取」是鸣潮专属口径；本片讲的是泛抽卡圈（#772 "other gacha"），
    #   参考行含 gacha 且中文是「抽卡游戏」固定搭配时回滚（既有 3891 条只锚 gacha game，
    #   "other gacha" 漏网，故此处单独收「抽卡游戏」长键）。
    "抽卡游戏": ("唤取游戏", (r"\bgacha\b",)),
    #   PNG 同时是巴布亚新几内亚的国家缩写；参考行出现 Papua/New Guinea 时回滚「静态图片」。
    "巴布亚新几内亚": ("静态图片", (r"\bPapua\b|\bNew\s+Guinea\b",)),
}


# 鸣潮专名漏译体检（2026-10-27 4.0 Lore Trailer《超越者》reaction 二次校准沉淀）。
# 结构同 ENDFIELD_MISSING_CHECK：(英文参考行正则, (中文必现词…), 说明)。
# 用法：missing <英> <中> --mode wuwa --window 1（专名常跨 cue 断行，务必带窗口）。
# 只收「官方英文专名或其 ASR 误听」，不收泛指词；「角」单字高频，标注为低置信。
WUWA_MISSING_CHECK = [
    (r"\b(?:Shorekeeper|Shortkeeper|Shopkeeper)\b", ("守岸人",),
     "Shorekeeper 官方中文=守岸人；ASR Shopkeeper/Shortkeeper"),
    (r"\b(?:Threnodian|Theronodian|Thernodian|throne\s+odian)\b", ("鸣式",),
     "Threnodian 官方中文=鸣式；ASR Theronodian/Thernodian"),
    (r"\b(?:passive|tacet|tacid|taca)\s+discords?\b", ("残象",),
     "Tacet Discord 官方中文=残象；ASR passive discord"),
    (r"\b(?:Fractsidus|Fractious|Fraidus|Fractus|Fracidus)\b", ("残星会",),
     "Fractsidus 官方中文=残星会；ASR Fractious"),
    (r"\b(?:Jue|Jua|Jewel\s*A)\b", ("角",),
     "岁主·角（Jue）；ASR Jua/Jewel A。单字低置信，命中请人工确认"),
    (r"(?<!lull\s)\b(?:Abby|Aby)\b", ("阿布",),
     "Abby=阿布（昵称；全名阿布拉克萨斯）。2026-11-09 加 lull 定长后顾："
     "『The lull aby.』的 aby 是摇篮曲分写碎片，WuWa3.8 cue261/298 曾报假漏译"),
    (r"\bAbraxas\b", ("阿布拉克萨斯", "阿布"),
     "Abraxas 官方中文=阿布拉克萨斯"),
    (r"\bNew\s+Federation\b", ("新联邦",),
     "New Federation 官方中文=新联邦"),
    # --- 2026-11-21 《Anna & Lucielle Reveals & 4.0 Gameplay》二校补项 ---
    (r"\bOld\s+Federation\b", ("旧联邦",),
     "Old Federation 官方中文=旧联邦（新联邦属地/沙覆下城）；⚠ 裸键「联邦→新联邦」会咬成"
     "「旧新联邦」，已用 Federation 负向后顾 + 旧新联邦兜底键修正（本片 #35）"),
    (r"(?i)\b(?:swarming|swaming)\b", ("锁暝",),
     "Swarming 官方中文=锁暝（3.6 共鸣者，PV「契阔」；ASR swaming/swimming）；不是「召唤流/蜂群」"),
    (r"\bunison\s+teams?\b", ("同奏队",),
     "unison team=同奏队（3.7 心月狐「同奏」模式的队伍口径）"),
    (r"\bForte\b|\bforte\b", ("共鸣回路", "共鸣能力"),
     "Forte=共鸣能力（Forte Circuit=共鸣回路）；本片指角色共鸣回路槽"),
    (r"\bGun\s*Devil\b|\bGunundevil\b|\bGunvilevil\b", ("枪之恶魔",),
     "Gun Devil=枪之恶魔（《电锯人》）；ASR Gunundevil/Gunvilevil"),
    (r"\bAnthem\s+Javelin\b|\bjavelin\s+armou?r\b", ("《圣歌》", "标枪机甲"),
     "Anthem=《圣歌》，Javelin armor=标枪机甲"),
    (r"\b(?:mecha|Mecca)\s+skins?\b", ("隧铠皮肤",),
     "4.0 载具「隧铠」（EN Mecha Suit）的皮肤；机翻 Mecca 为 mecha 误听"),
    (r"\bSentinels?\b", ("岁主",),
     "Sentinel(s) 官方中文=岁主"),
    # --- 2026-10-27 鸣潮 3.1「赠予雪中的你」精校：补 3.1 官方专名（--mode wuwa）---
    (r"\b(?:Aemeath|Immeth|Imth|Immoth|iMath)\b", ("爱弥斯",),
     "Aemeath 官方中文=爱弥斯"),
    (r"\b(?:Sigilum|Sigilium|Sigulum)\b", ("辛吉勒姆",),
     "Sigilum 官方中文=辛吉勒姆"),
    (r"\b(?:Exostrider|Exorrider|Exor Strider|Exorder|Exor Rider)\b", ("隧者",),
     "Exostrider 官方中文=隧者"),
    (r"\b(?:Aleph-1|Alfan|ALF one)\b", ("阿列夫一",),
     "Aleph-1 官方中文=阿列夫一"),
    (r"\b(?:Lahai-Roi|La Hyroy|La Hai Roy|La Hairoy|Laai Roy|Leah Hairoy)\b", ("拉海洛",),
     "Lahai-Roi 官方中文=拉海洛"),
    (r"\b(?:Starward Riseway|Starwood Riseway)\b", ("联运椎骨",),
     "Starward Riseway 官方中文=联运椎骨"),
    (r"\b(?:Bjartr Woods|Bart Woods)\b", ("浮光林",),
     "Bjartr Woods 官方中文=浮光林"),
    (r"\b(?:Sky Ark|Skyark)\b", ("天槎",),
     "Sky Ark 官方中文=天槎"),
    (r"\b(?:Court of Savantae|Court of Sante|Cord of Savante)\b", ("稷廷",),
     "Court of Savantae 官方中文=稷廷"),
    (r"\bFleet Snowfluff\b", ("飞行雪绒",),
     "Fleet Snowfluff 官方中文=飞行雪绒"),
    (r"\bSnowfluff Seal\b", ("雪绒海豹",),
     "Snowfluff Seal 官方中文=雪绒海豹"),
    (r"\b(?:Reactor Core|Reactor Drive)\b", ("炉芯",),
     "Reactor Core 官方中文=炉芯"),
    (r"\bStrider Gate\b", ("隧门",),
     "Strider Gate 官方中文=隧门"),
    (r"\bExoswarm\b", ("隧群",),
     "Exoswarm 官方中文=隧群"),
    (r"\b(?:Void matter|Void space|Void storm)\b", ("虚质", "虚质空间", "虚质磁暴"),
     "Void 官方中文=虚质/虚质空间/虚质磁暴"),
    (r"\b(?:Tacet Mark|tacet mark)\b", ("声痕",),
     "Tacet Mark 官方中文=声痕"),
    (r"\bResonators?\b", ("共鸣者",),
     "Resonator 官方中文=共鸣者"),
    (r"\bLuuk Herssen\b", ("陆·赫斯",),
     "Luuk Herssen 官方中文=陆·赫斯"),
    (r"\b(?:Naborr|Navora)\b", ("娜波摩",),
     "Naborr 官方中文=娜波摩"),
    (r"\b(?:Labell College|Rebell College|Rabelle College)\b", ("拉贝尔学部",),
     "Labell College 官方中文=拉贝尔学部"),
    (r"\b(?:Roya Frostlands|Frostlands)\b", ("罗伊冰原", "冰原"),
     "Frostlands 官方中文=罗伊冰原/冰原"),
    (r"\bStartorch Academy\b", ("星炬学院",),
     "Startorch Academy 官方中文=星炬学院"),
    (r"\bBlack Shores\b", ("黑海岸",),
     "Black Shores 官方中文=黑海岸"),
    (r"\bMoonchasing Festival\b", ("追月节",),
     "Moonchasing Festival 官方中文=追月节"),
    (r"\b(?:Jinzhou|Jing\s?Jo\w*|Jingo|Gingjo)\b", ("今州",),
     "Jinzhou 官方中文=今州；ASR 常吞音作 Jingjo/Jing Jo/Jingo（2026-11-02 本片 #420/#881/#884 实测，"
     "#420 更被谷翻整词译成「靖国神社」，见 CONTEXT_MAP 同名锚定）"),
    (r"\bLeviathan\b", ("利维亚坦",),
     "Leviathan 官方中文=利维亚坦"),
    # --- 2026-10-27 3.X 巡演/EP 二次校准补漏 ---
    (r"\b(?:Sun|Day)\s+Spirits?\b", ("日灵",),
     "Sun Spirit 官方中文=日灵"),
    (r"\bAlissium\b", ("向彼方行",),
     "Alissium=《鸣潮：向彼方行》；勿裸收 Elysium（明日方舟极境）"),
    (r"\b(?:Whining Aix'?s Mire|whining Ajax'?s meer)\b", ("怨鸟泽",),
     "Whining Aix's Mire 官方中文=怨鸟泽"),
    (r"\bMt?\.?\s*Firmament\b", ("乘霄山",),
     "Mt. Firmament 官方中文=乘霄山"),
    (r"\b(?:Heliotic|Heliodic|Heliotix)\s+Six\b", ("秘日六席",),
     "Heliotic Six 官方中文=秘日六席"),
    (r"\bRoya\b", ("罗伊族",),
     "Roya 官方中文=罗伊族（低置信，需语境）"),
    (r"\bTo the New World\b", ("致予新世界",),
     "To the New World 官方中文=「致予新世界」"),
    (r"\bDecensus Ad Nihilum\b", ("坠入虚无",),
     "Decensus Ad Nihilum 官方中文=坠入虚无"),
    (r"\bDasvidaniya\b", ("直到下次再见",),
     "Dasvidaniya 官方中文=直到下次再见"),
    (r"\bL!!!!ght\b", ("L!!!!ght",),
     "L!!!!ght 官方名保留英文"),
    # --- 2026-10-27 鸣潮 5h47 巡演/EP 二次校准（MISSING）---
    (r"\bRover\b", ("漂泊者",), "Rover 官方中文=漂泊者"),
    (r"\b(?:Nikke|NIKKE)\b", ("妮姬",), "NIKKE 官方中文=胜利女神：妮姬/妮姬"),
    (r"\b(?:Septimont?|Septimo)\b", ("七丘",), "Septimont 官方中文=七丘"),
    (r"\b(?:Bladeunner|Blade Runner)\b", ("银翼杀手",), "Blade Runner 官方中文=银翼杀手"),
    (r"\bEncor\b", ("安可",), "Encore 官方中文=安可"),
    (r"\bFirst and Last Gift\b", ("最初和最后的礼物",), "3.3 达妮娅曲官方名"),
    (r"\bDrive Immune Nuts\b", ("Driving Me Nuts",), "Itasha Coffee 产品名"),
    (r"\b(?:Jingron|Jingran|Dingron)\b", ("景燃",),
     "Jingron/Jingran=景燃（2026-11-02 移除裸 Jing：会咬 Jing Jo=今州，本片 #884 实测误报；"
     "outshines 语境的裸 Jing 已由 CONTEXT_MAP 的 \\bJing\\b.*outshines 专项锚定覆盖）"),
    # --- 2026-10-28 wuwa_glossary.tsv 并入（只体检不改写）---
    # 通用词/武器名做裸键会误伤，只按英文参考行体检，命中后人工判断是否逐 cue 修。
    # ⚠ Blade 不入表：CONTEXT_MAP 已按「银翼杀手/刀锋战士」语境处理，泛化会冲突。
    (r"\bMidreal\b", ("在野",), "Midreal 官方中文=在野（wuwa_glossary.tsv:71）；低置信"),
    (r"\bLament\b", ("悲鸣",), "Lament 官方中文=悲鸣（wuwa_glossary.tsv:74）"),
    # 2026-12-26：Annihilation Mode（隧铠「探索/爆裂」两模式）=爆裂模式，见文末 4.0 专名体检；
    #   此处收窄为「非 mode」的 Annihilation（属性/声骸词条）才要求「湮灭」，免与 4.0 爆裂模式互报。
    (r"\bAnnihilation\b(?!\s+mode\b)", ("湮灭",), "Annihilation 官方中文=湮灭（wuwa_glossary.tsv:88）；Annihilation Mode=爆裂模式另表体检"),
    (r"\bPistol\b", ("佩枪", "手枪"), "Pistol 官方中文=佩枪（wuwa_glossary.tsv:96）；2026-11-09 补「手枪」为可接受译——WuWa3.8 cue71/cue298 谷翻「她的手枪/五星级手枪」语义正确，非漏译"),
    (r"\bRectifier\b", ("音感仪",), "Rectifier 官方中文=音感仪（wuwa_glossary.tsv:97）"),
    # 2026-11-13 收窄：裸 \bSword\b 会把「你的剑不该指向我」「连御剑飞行」这类字面剑义判成漏译
    #   （本片 #1301/#4732 实测）；只保留武器类别语境（Sword user/character/resonator/weapon）。
    (r"\bSword\s+(?:users?|characters?|resonators?|weapons?)\b", ("迅刀",),
     "Sword 官方中文=迅刀（wuwa_glossary.tsv:98）；2026-11-13 收窄为类别语境，字面剑义不再报漏"),
    (r"\bGauntlet\b", ("臂铠",), "Gauntlet 官方中文=臂铠（wuwa_glossary.tsv:99）"),
    (r"\bConvene\b", ("唤取",), "Convene 官方中文=唤取（wuwa_glossary.tsv:101）"),
    # --- 2026-11-02 鸣潮 Reaction Part 1（3546 cue，英文参考行在上）二次校准 ---
    # 这批**只在参考行出现拉丁原名、中文行要么没有要么是别的音译**，建裸键永远命中不到
    # （实测中文行 0 次），所以按本表纪律只登记为体检项，命中后人工逐 cue 判断。
    (r"\b(?:Changli|Chang\s*Lee|Chang\s*Lee)\b", ("长离",),
     "Changli 官方中文=长离（今州令尹参事，1.1）"),
    (r"\b(?:Cartethyia|Kartia|Kartilla|Carilla)\b", ("卡提希娅",),
     "Cartethyia 官方中文=卡提希娅（2.4，动画短片《天明》主演）"),
    (r"\b(?:Cantarella|Canerella|Canterella)\b", ("坎特蕾拉",),
     "Cantarella 官方中文=坎特蕾拉（2.2，勿与珂莱塔 Carlotta 混）"),
    (r"\bGalbrena\b", ("嘉贝莉娜",), "Galbrena 官方中文=嘉贝莉娜（2.7）"),
    (r"\bZani\b", ("赞妮",), "Zani 官方中文=赞妮（2.4；ASR 形 Zany 已作裸键收录）"),
    (r"\bAugusta\b", ("奥古斯塔",),
     "Augusta 官方中文=奥古斯塔（2.6「日以灼锋，月以流明」，七丘总督，导电/长刃）"),
    (r"\b(?:Xiangli\s*Yao|Shang\s*Shangi\s*Yao)\b", ("相里要",),
     "Xiangli Yao 官方中文=相里要（1.2）；ASR 常粘连成 Shang Shangi Yao"),
    (r"\b(?:Montelli|Montter|Montellis)\b", ("莫塔里",),
     "Montelli 官方中文=莫塔里（珂莱塔家族，拉古那黑手党；库街区名词注释三处互证）"),
    (r"\bImperator\b", ("英白拉多",),
     "Sentinel Imperator＝岁主英白拉多（黎那汐塔的岁主）；非「大君」"),
    (r"\bacolytes?\b", ("见习教士", "教士", "圣职者"),
     "Acolyte 菲比官方身份=见习教士（隐海修会）；低置信，命中请核对上下文"),
    (r"\b(?:Chana|Ciaccona|Sia\s*Chana)\b", ("夏空",),
     "Ciaccona 官方中文=夏空（2.4，EP「我们依旧歌唱」）；ASR 常作 Chana/Sia Chana"),
    (r"\bCombat\s+Showcases?\b", ("战斗演示",),
     "Combat Showcase 官方中文=共鸣者战斗演示（片源类型词，官方 B站/微博口径）"),
    (r"\bResonator\s+Showcases?\b", ("共鸣者展示", "展示"),
     "Resonator Showcase 官方中文=共鸣者展示 / 共鸣者「XX」展示PV"),
    # --- 2026-11-06 《I Played 300 Days of Wuthering Waves》（微软翻译，508 cue）二校沉淀 ---
    (r"\b(?:Introductory|Intro)\s+skills?\b", ("变奏技能",),
     "Introductory/Intro skill 官中=变奏技能（延奏技能=Outro，2026-11-06 官方核实纠偏）"),
    (r"\bsub-?genres?\b", ("副属性",),
     "声骸 subgenre 官中=副属性（『副词条』为玩家语；微软翻译直译『子流派』）"),
    (r"\bwave\s?(?:band|bands)\b", ("回音频段",),
     "waveband(s) 官中=回音频段（3.7 同奏系统）"),
    (r"\bwave\s?(?:plate|plates)\b", ("结晶波片",),
     "wave plate(s) 官中=结晶波片（Echo 强化材料）"),
    (r"\bTowers?\s+of\s+(?:Trials?|Discord)\b", ("逆境深塔",),
     "Tower of Trials 官中=逆境深塔（官网逐字；Tower of Discord 为同玩法 ASR 异形）"),
    (r"\bBlooming\s+Jade\s*Hav(?:en|or)\b", ("玉阙玄华",),
     "Blooming Jade Harbor/Jadehaven=心的五星音感仪专武官中「玉阙玄华」（3.7 公告逐字）"),
    (r"\bQB\s*Wars\b|\bCubie\s+Wars\b", ("团团勇者大乱斗",),
     "Cubie Wars（QB Wars 为 ASR 形）官中=团团勇者大乱斗（3.7 公告逐字）"),
    (r"\bWuwa\b", ("鸣潮",),
     "Wuthering Waves 缩写 Wuwa（2026-11-06 实测）；⚠禁裸键——本表实体 'Wuwa Tappo'->呜哇塔波 为其超串，裸键会二次咬合（terms-check 6 处/kb-lint 级联互含），只报不改交人工逐 cue 判"),
    (r"\bgood\s+pity\b", ("保底",),
     "pity 抽卡保底（微软翻译误『好遗憾』，#447 实证；⚠只锁 good pity——#461 great pity 属普通可惜义，裸锚会过咬）"),
    (r"\b(?:Suwamin|Suvamin|Slonmin|Slongming|Somin|So Min|Swimin)\b", ("锁暝",),
     "Suoming（锁暝）微软翻译通道 ASR 音译族（2026-11-06 沉淀，实体见 Entity('锁暝')）"),
    (r"\b(?:Sheena|Shina)\b", ("心",),
     "Hsin（心）的 ASR 形 Sheena/Shina（reaction 片指可玩角色，岁主本体作 Moon Fox/Sheen；跨游戏片慎用）"),
    (r"\b(?:Zeni|Zany|Zunny|Zanie)\b", ("赞妮",),
     "Zani（赞妮）的 ASR 形 Zeni/Zany 族；微软翻译落成「善尼」（本片 #220 'This is Zeni, the one "
     "with the big sword'）。⚠ 本条只查「赞妮」是否在位，不查武器类别：她官方武器类型是臂铠"
     "（库街区 role.info），所以 \\bSword\\b→迅刀 那条对本片是误报，勿据此把「大剑」改成「迅刀」。"),
    (r"\bXuan\s*[Ll]in\b|\bXuanling\b", ("秧秧·玄翎",),
     "秧秧·玄翎（3.5 新形态）；微软翻译把 'Yang Yang Xuan Lin.' 落成「杨杨玄林」（本片 #347）。"
     "其官方初奏=「……好久不见，{PlayerName}。」⇒ 台词里被 ASR 写成 Frowere 的那一格是**玩家名"
     "占位符**（中文侧作『漂泊者』），不是弗洛洛（上一轮误判已于 2026-11-06 撤销）。"),
    (r"\bAeon\b", ("星神",),
     "低置信：主播把今州岁主类比成《崩坏：星穹铁道》的星神（Aeon 官中=星神，HSR_CONTEXT:283）。"
     "官方英文里岁主「角」作 Jue/Jué，**不是 Aeon** ⇒ 出现 Aeon 时要分清是星铁类比还是我方误读，"
     "命中请人工裁决，不自动改名。"),
    (r"\b(?:Svarog|Svaroz)\b", ("声骸", "套装"),
     "⚠查无：微软翻译片 #304『Sheen's set on Svaroz』，官方 3.7 三套新合鸣为 衔梦照世之心/镜影流电之瞬/茜染怀想之花，Svarog/Svaroz 无对应官方名，命中请人工裁决（低置信不校名）"),
    # --- 2026-11-13 鸣潮 3.8 莉莉 reaction 片 r3：官中台词名词体检 ---
    (r"\b(?:Federated|Confederated)\s+Cities?\b", ("联邦城",),
     "Federated Cities 官方中文=联邦城；ASR 常作 Confederated Cities"),
    (r"\b(?:Dr\.?|Doctor)\s+Lily\b", ("莉莉医生",),
     "Dr. Lily 官方中配=莉莉医生（非莉莉博士）"),
    (r"\b(?:Xuanfang|Schwanfong|Shwanfong)\s+Hold\b", ("玄方城",),
     "Xuanfang/Schwanfong Hold 官方中文=玄方城"),
    (r"\bMengzhou\b|\bMongjo\b", ("梦州",),
     "Mengzhou 官方中文=梦州；ASR 常作 Mongjo"),
    (r"\b(?:Auld|Old)\s+Lang\s*Syne\b", ("友谊地久天长", "《友谊地久天长》"),
     "Auld Lang Syne 官方中文=《友谊地久天长》"),
    (r"\bAmazing\s+Grace\b", ("奇异恩典", "《奇异恩典》"),
     "Amazing Grace 官方中文=《奇异恩典》"),
    (r"\bPerfumers?\b", ("调香师",),
     "Perfumer 官方中文=调香师"),
    (r"\bshell\s+shock\b", ("弹震症",),
     "shell shock 官方中文=弹震症"),
    (r"\bPTSD\b", ("创伤后应激障碍", "PTSD"),
     "PTSD 中文=创伤后应激障碍；2026-11-13 补：口播片保留英文缩写 PTSD 是可接受译法（本片 #1897）"),
    (r"\bflatlines?\b", ("心跳平线",),
     "flatline 中文=心跳平线"),
    # --- 2026-11-13 鸣潮 3.8「旧梦凋零的百合」莉莉 reaction 片（11369 cue）二校补漏 ---
    #   官方依据：3.8 前瞻通讯（版本名/灵魂列车/潮汐任务第四章第五幕「予以明日的花束」）、
    #   官方角色档案（莉莉＝调香师→心理疗愈师，武器「安魂」）、官网「联邦城共鸣者战争」。
    (r"\bSoul\s+Train\b|\bSpirit\s+Train\b", ("灵魂列车",),
     "Soul Train 官方中文=灵魂列车（3.8 场景名）"),
    (r"\bA\s+Bouquet\s+for\s+Tomorrow\b", ("予以明日的花束", "明日之花"),
     "A Bouquet for Tomorrow 官方中文=予以明日的花束（潮汐任务第四章第五幕）"),
    (r"\b(?:Lilies\s+in\s+a\s+Dying\s+Dream|The\s+Withered\s+Lama)\b",
     ("旧梦凋零的百合", "凋零的百合"),
     "Lilies in a Dying Dream = 3.8 版本名「旧梦凋零的百合」"),
    (r"\bpsychotherapists?\b", ("心理疗愈师", "心理治疗师"),
     "psychotherapist 官方中文=心理疗愈师（莉莉身份，非心理治疗师）"),
    (r"\bResonator\s+War\b", ("共鸣者战争",),
     "Resonator War 官方中文=联邦城共鸣者战争"),
    (r"\bResonator\s+Army\b", ("共鸣者军队", "共鸣者大军", "共鸣者军团"),
     "Resonator Army 官方中文=共鸣者军队"),
    (r"\bReverse\s+Black\s*stone\b|\bInverted\s+Black\s*stone\b", ("逆向黑石",),
     "Reverse/Inverted Blackstone 官方中文=逆向黑石"),
    # Fifth War Zone/Sector 官方=第五战区（官微 3.8 增援文件；本片 ASR 常作 fifth sector）
    (r"\bfifth\s+(?:war\s+)?(?:zone|sector)\b", ("第五战区",),
     "Fifth War Zone/Sector 官方中文=第五战区"),
    (r"\bGovernment\s+(?:Army|Forces|Troops)\b", ("政府军",),
     "Government Army 官方中文=政府军"),
    (r"\bBalinaphora\b", ("巴利诺拉",),
     "Balinaphora 官方中文=巴利诺拉"),
    (r"\b(?:Startorch|Star\s+Tour|Star\s+Torch|Star\s+Touch)\s+Academy\b", ("星炬学院",),
     "Startorch/Star Tour Academy 官方中文=星炬学院（ASR 变体族）"),
    # --- 2026-11-15 3.8「予以明日的花束」二校：本轮新确认官中名 ---
    (r"\b[Aa]rb\s*iter\b", ("御者",),
     "Arbiter 官方中文=御者（2026-10-05 用户裁决；v1 误作仲裁者）"),
    (r"\b[Tt]ac\s*(?:it|et|id)\s+marks?\b", ("声痕",),
     "Tacet Mark 官方中文=声痕（v1 误作无音标记）"),
    (r"\b[Rr]es\s*on\s*ator\s+[Ff]orces\b", ("共鸣者军队",),
     "Resonator Army/Forces 官方中文=共鸣者军队（v1 误作共鸣者部队）"),
    (r"\bMusic\s*ian\s+Grimm?\b", ("格里姆",),
     "Grimm 官方中文=格里姆（Mr. Grimm=格里姆先生）"),
    (r"\bMeta\s+could\s+have\s+ended\b|\bIs\s+Meta\s+a\s+Sentinel\b", ("梅塔",),
     "Meta 角色义=梅塔（心之集域所有者）"),
    (r"\bthe\s+meta\s+stuff\b|\bThis\s+must\s+be\s+meta\b", ("元叙事",),
     "meta 概念义=元叙事"),
    (r"\b[Ss]tation\s+of\s+the\s+[Ll]ost\b", ("迷途之站",),
     "Lost Station 术语表定名=迷途之站（官方汉字待核）"),
    (r"\b[Aa]rds\s*cale\b", ("阿尔兹凯尔",),
     "Ardscale 术语表暂定音译=阿尔兹凯尔（官方汉字待核）"),
    (r"\bTeth\s*ys\b", ("泰缇斯",),
     "Tethys 官方中文=泰缇斯（BWIKI 守岸人档案正文；旧稿误作泰斯）"),
    # --- 2026-11-16 《Music Composer Plays Wuthering Waves #24》三校 r3：官中名词体检 ---
    #   ⚠ 只报不改：裸 \bAlto\b 会咬音乐声部/常见西文人名（秋水 Entity 于 2026-11-15 二校
    #   已把 ctx 收窄为官方英文 Aalto）。本条仅让 missing --mode wuwa 扫到，命中须结合
    #   角色名单上下文人工裁决，禁止据此恢复裸键替换。
    (r"\bAlto\b", ("秋水",),
     "Alto 疑为 Aalto（官方中文=秋水）的 ASR 漏字母形变；鸣潮 #24 #1490「来黑海岸吧」+ "
     "#1491「Join us and all my friends like Alto,」+ #1492「安可，还有椿」角色名单语境"
     "已实证改秋水（灰机 WIKI 秋水页：黑海岸客卿/搭档安可；萌娘百科 英:Aalto；"
     "官方 PV《鸣潮》共鸣者「秋水」展示PV）。音乐声部/常见人名属误报，只体检不改写"),
    # --- 2026-11-18 4.0《Rover Get's Betrayed By Shorekeeper》二校：本片专名漏译体检 ---
    # 只报不改；命中时须结合 window=1 的相邻 cue 判定是否跨行承接。
    (r"\b(?:Rinascita|Rena)\b", ("黎那汐塔",),
     "Rinascita 官方中文=黎那汐塔；Rena 为 ASR 形"),
    (r"\bCartera\b", ("卡提希娅",),
     "Cartera 为 Cartethyia（官方中文=卡提希娅）的 ASR 形"),
    (r"\bAvinoleum\b", ("阿维纽林",),
     "Avinoleum=颠倒塔阿维纽林（官方中文）"),
    (r"\b(?:Azure|Azer)\s+Dragon\b", ("青龙",),
     "Azure Dragon=瑝珑七位岁主合体「青龙」"),
    (r"\bWaystones?\b", ("引路石",),
     "Waystone 官方中文=引路石（残星会成员曾为漂泊者的引路石）"),
    (r"\b(?:Tethys|Tethus)\b|\btether\s+system\b", ("泰缇斯",),
     "Tethys/Tethus/tether system 官方中文=泰缇斯（系统）"),
    (r"\b[Ff]allacy\s+of\s+[Nn]o\s+(?:[Rr]eturn|[Rr]ewards)\b", ("无归的谬误",),
     "Fallacy of No Return 官方中文=无归的谬误；No Rewards 为 ASR"),
    (r"\bCoast\s+Guard\b", ("海岸警卫队", "守岸人"),
     "Coast Guard 是守岸人早期英文命名；中文可保留史实「海岸警卫队」"),
    # --- 2026-11-19 鸣潮 4.0 前瞻 drip marketing reaction 片（732 cue）二校：官中名词体检 ---
    # 只报不改。Anna/April/Karen/Ia 是常用英文词，裸键会误伤，必须结合角色名单语境人工裁决。
    (r"\bTacet\s+(?:Field|Fields)\b|\btacit\s+fields?\b|\btacid\s+fields?\b", ("无音区",),
     "Tacet Field 官方中文=无音区（与 Tacet Mark=声痕 分层；本片 #265-267 主播先说错再纠正，"
     "「无音区→声痕」的语感要保留，不可一律归并）"),
    (r"\b(?:Astrite|Asterite|Asteris|asteris)\b", ("星声",),
     "Astrite 官方中文=星声（4.0 前瞻页预注册奖励文案，本片 #606-607）"),
    (r"\bGordia\b", ("格尔黛",), "Gordia 官方中文=格尔黛（4.0，标语「缄默与锋芒」）"),
    (r"\bLuciel\b", ("露希尔",),
     "Luciel 官方中文=露希尔（4.0，标语「明日与谎言」）；⚠ 勿与既有 Lucilla=洛瑟菈（3.x 角色）混同"),
    (r"\bSamosis\b", ("塞谬塞",), "Samosis 官方中文=塞谬塞（4.0，标语「朽骨与旧梦」）"),
    (r"\b(?:Buling|Bulling)\b", ("卜灵",),
     "Buling 官方中文=卜灵（近期四星；ASR 常作 bullying，本片 #671-673）"),
    (r"\bShiao\b", ("清宵",),
     "Shiao 疑为 3.6 清宵（Ching Shiao）截断 ASR（低置信，命中请人工确认，本片 #436）"),
    (r"\bIlia\b", ("艾娅", "伊莉娅"),
     "Ilia 对应 4.0 艾娅（标语「幽浮与烂漫」）；本片 #496-498 主播在猜读音，保留伊莉娅亦属可接受"),
    (r"\bAnna\b", ("安娜",),
     "Anna 官方中文=安娜（4.0，标语「玫瑰与妄欲」）；常用名，仅角色名单语境可改"),
    # --- 2026-11-21 鸣潮 4.0 IGN 实机演示 reaction 二校：新增 4.0 专名体检（只报不改）---
    (r"\b(?:Everbrite|Embers\s+of\s+(?:the\s+)?Everbrite)\b", ("永明", "永明的烬焰"),
     "Everbrite 官方中文=永明；4.0 年度篇章=永明的烬焰"),
    (r"\bMecha\s+Suits?\b", ("隧铠",),
     "4.0 穿戴式机甲官方中文=隧铠（IGN 实机演示）"),
    (r"\bBuffalo\s+Mountains?\b", ("布法罗山脉",),
     "4.0 新联邦地区官方中文=布法罗山脉"),
    (r"\bLen\s+and\s+Mor\b", ("琳奈", "莫宁"),
     "Lynae and Mornye 的 ASR 截断形（3.0 开门角色）"),
    (r"\bThanos\b", ("塔纳托斯",),
     "Thanos 通常=灭霸；仅 Persona 3 语境=P3R 人格面具塔纳托斯（低置信）"),
    (r"\bApril\b", ("爱普利",),
     "April 官方中文=爱普利（4.0，标语「真实与假象」）；常用名/月份，仅角色名单语境可改"),
    (r"\bKaren\b", ("砂",),
     "Karen 官方中文=砂（4.0，标语「罪血与净雨」）；常用人名，仅角色名单语境可改，"
     "本片 #427-429/#441/#627/#689-691 均指该角色"),
    # --- 2026-11-24 《What is Kuro Games Even DOING!?》二次校准补项（只报不改）---
    (r"\b(?:Cairn|Kairen)\b", ("砂",),
     "Cairn 官方中文=砂（4.0，标语「罪血与净雨」）；Kairen 为 ASR 形，本片 #24 谷翻「凯伦」"),
    (r"\bResonance\s+Liberation\b", ("共鸣解放",),
     "Resonance Liberation 官方中文=共鸣解放；谷翻常作「共振解放」"),
    (r"\bAnthem\b", ("《圣歌》", "圣歌"),
     "Anthem 在 4.0 reaction 片中指 EA《圣歌》（Javelin 机甲）；国歌义须人工排除"),
    (r"\bShe\s+rides\s+a\s+dragon\b", ("沧龙",),
     "4.0 露希尔搭档官方档案=小沧龙；本片 #133 谷翻「一条龙」，人工改「一条沧龙」"),
    # --- 2026-11-24 《They REVEALED New Federation Gameplay...》二校补项（只报不改）---
    (r"\bUnderwater\s+mode\b", ("深海模式",),
     "Underwater mode 官中=深海模式（4.0 隧铠水下玩法）；机翻常作「水下模式」"),
    (r"\b(?:Little\s+)?Grauroth\b", ("小沧龙",),
     "Grauroth 官中=小沧龙（露希尔搭档）；机翻常泛作「龙」"),
    (r"\bSigila(?:n)?\b|\bSigil\s+(?:mech|robot|flight\s+mechanic)\b",
     ("隧铠", "隧铠机甲", "隧铠飞行机制"),
     "4.0 穿戴式机甲=隧铠（EN Strider Mechsuit）；Sigila/Sigil 为 ASR/机翻形"),
    (r"\bPromeus\b", ("普罗米厄",),
     "Promeus 官中=普罗米厄（PV《在普罗米厄的怀抱下》）"),
    (r"\bTatooine\b|\bTatwine\b|\bTatawine\b", ("塔图因",),
     "《星球大战》塔图因；ASR Tatwine/Tatawine"),
    (r"\bMoss\s+Eisley\b|\bMos\s+Eisley\b", ("莫斯艾斯利",),
     "《星球大战》莫斯艾斯利"),
    (r"\bArthur\s+Morgan\b", ("亚瑟·摩根",),
     "《荒野大镖客：救赎2》主角官中=亚瑟·摩根"),
    # 七条官方标语（英文参考行 → 中文须含官中标语原文）
    (r"\broses?\s+and\s+desires?\b", ("玫瑰与妄欲",), "Anna 标语官方中文=「玫瑰与妄欲」"),
    (r"\btruth\s+and\s+illusions?\b", ("真实与假象",), "April 标语官方中文=「真实与假象」"),
    (r"\bsilent\s+and\s+hone+d?\b|\bsilence\s+and\s+sharp(?:ness)?\b", ("缄默与锋芒",),
     "Gordia 标语官方中文=「缄默与锋芒」（ASR silent and honeed）"),
    (r"\bfuture\s+and\s+falsehoods?\b", ("明日与谎言",), "Luciel 标语官方中文=「明日与谎言」"),
    (r"\bblood\s+debts?\b", ("罪血与净雨",), "Karen 标语官方中文=「罪血与净雨」（ASR blood debts in purifying rain）"),
    (r"\bUFOs?\s+and\s+sparkles\b", ("幽浮与烂漫",), "Ia 标语官方中文=「幽浮与烂漫」"),
    (r"\bbones?\s+and\s+bygones\b", ("朽骨与旧梦",), "Samosis 标语官方中文=「朽骨与旧梦」（ASR Bones and bygones）"),
    # --- 2026-11-19 3.8「第二索拉：未名之梦」Reaction 二校：活动专名体检 ---
    # 只报不改；专名常跨 cue 断行，务必带 --window 1 复核。
    (r"\b(?:Second\s+Solaris(?:\s+School|\s+Academy)?|Second\s+Coming\s+of\s+Solaris|Sekensolaris(?:\s+School)?)\b",
     ("第二索拉", "第二索拉学院"),
     "Second Solaris School/Sekensolaris School 官中=第二索拉学院；活动名=第二索拉：未名之梦"),
    (r"\bUnwritten\s+Dreams\b", ("未名之梦",),
     "Unwritten Dreams 活动副标题官中=未名之梦"),
    (r"\b(?:Cheer\s+Cardia|Chicona|Chieko-na|Chieko\s+na)\b", ("夏空",),
     "Ciaccona 官中=夏空（管弦乐社社长）；Cheer Cardia/Chicona 为 ASR 形"),
    (r"\b(?:Rococo|Ruccia|Rochia|Ruijia)\b", ("洛可可",),
     "Rococo 官中=洛可可（学院商店店员）；Ruccia/Rochia/Ruijia 为 ASR 形"),
    (r"\b(?:Booling|Bulin|Buling)\b", ("卜灵",),
     "Buling 官中=卜灵（学校论坛管理员）；Booling/Bulin 为 ASR 形"),
    (r"\bCelestial\s+Steed(?:\s+Corp\.?)?\b", ("天马集团",),
     "Celestial Steed Corp. 官中=天马集团（广告牌；日服 天馬グループ）"),
    (r"\bWith\s+Glory\s+I\s+Shall\s+Fall\b", ("愿戴荣光坠入天渊",),
     "With Glory I Shall Fall 官中曲名=愿戴荣光坠入天渊（卡提希娅 2.2 EP）"),
    (r"\bschool\s+badges?\b", ("学院徽记",),
     "school badges 活动货币官中=学院徽记（非学院徽章）"),
    # --- 2026-11-21 全短片 reaction 二校：片名与 3.x 专名体检项（只报不改）---
    (r"\bAs\s+Fate\s+Destined\b", ("今昔", "《今昔》"),
     "《今昔》官方英文题名 As Fate Destined（1.1 动画短片）"),
    (r"\bPrologue\s+to\s+the\s+Carnival\b", ("狂欢序章", "《狂欢序章》"),
     "2.0 短片官中=《狂欢序章》"),
    (r"\bExchange\s+Student\b", ("转校生", "《转校生》"),
     "3.0 短片官中=《转校生》"),
    (r"\bHissing\s+Trail\b", ("寻心", "《寻心》"),
     "3.7 短片官中=《寻心》（心/玉珏/玉玥）"),
    (r"\bSaving\s+(?:the\s+)?Light\b", ("致新世界", "《致新世界》"),
     "Saving Light 官中曲名/题名=《致新世界》"),
    (r"\bHestia\b", ("心月狐",),
     "心月狐英文常作 Hestia；ASR 亦作 Sheen/Shin（仅鸣潮语境）"),
    (r"\bGuardian\s+Ju\b", ("岁主「角」", "角"),
     "岁主「角」（Jue/Ju）；ASR Guardian Ju"),
    (r"\bMoon\s+Awakening\s+Festival\b", ("朝月会",),
     "朝月会官中；勿作月醒节"),
    (r"\bgolden\s+ball\b", ("玲珑球",),
     "《寻心》信物官中=玲珑球"),
    (r"\bExostrider\b", ("隧者",),
     "Exostrider 官中=隧者（3.1《拯救》）"),
    # --- 2026-11-24 《How NOT to Respond to Criticism as a Content Creator》二校补项 ---
    (r"\bSecond\s+Coming\s+of\s+Solaris\b(?!\s+Academy)", ("第二索拉",),
     "3.8 休闲活动「第二索拉：未名之梦」官中=第二索拉；直译「索拉里斯再临」是漏校（本片 #154）"),
    (r"(?-i:\bRyuk(?:u|usensei|ou|ahr|har|ugu|uh|yu|or)\b)", ("Ryuku",),
     "创作者名 Ryuku，无官方中文，全文沿用拉丁；谷翻拆成龙老师/龙久/琉球等中文形时即为漏校"),
    # --- 2026-11-26 鸣潮 3.8「予以明日的花束」Streamers Reaction 英中片二校体检 ---
    (r"\bRover\b", ("漂泊者",), "Rover 官中=漂泊者"),
    (r"\bResonator\s+Forces?\b", ("共鸣者军队",), "Resonator Forces 官中=共鸣者军队"),
    (r"\b(?:Federated|Confederated)\s+Cities?\b", ("联邦城",), "Federated Cities 官中=联邦城"),
    (r"\b(?:Somnoire|Somnium)\b", ("心之集域",), "Somnoire 官中=心之集域"),
    (r"\bMr\.?\s+Grimm\b", ("格姆先生",), "Mr. Grimm 官中=格姆先生"),
    (r"\bCassandra\b", ("卡瓦莎",), "Cassandra 官中=卡瓦莎"),
    (r"\bHerman\b", ("赫利曼",), "Herman 官中=赫利曼"),
    (r"(?:\bZZZ\b|\bZenless\b).*\b(?:Meta|Meto)\b|\b(?:Meta|Meto)\b.*(?:\bZZZ\b|\bZenless\b)", ("梅塔",),
     "Meta 官中=梅塔（仅绝区零语境；裸 meta 是普通词，勿全局误报）"),
    (r"\bBlin\b", ("卜灵",), "Blin 官中=卜灵"),
    (r"\bSiggy\b", ("西格莉卡",), "Siggy 官中=西格莉卡"),
    (r"\bDay\s+728\b", ("第727天",), "官方日记=第727天（英文字幕 ASR 作 Day 728）"),
    (r"\bMiss\s+Dora\b", ("这扇门",), "Miss Dora 为 ASR 误听，官中=这扇门"),
    (r"\bMadam\s+Servant\b", ("乘务员哥哥",), "Madam Servant 为 ASR 误听，官中=乘务员哥哥"),
    (r"\bFederica\s+girl\b", ("联邦人",), "Federica girl 为 ASR 误听，官中=联邦人"),
    # --- 2026-11-28 Cartethyia 二校：官中名词体检（只报不改）---
    (r"\bCartethyia\b", ("卡提希娅",), "Cartethyia 官中=卡提希娅"),
    (r"\bFleurdelys\b", ("芙露德莉斯",), "Fleurdelys 官中=芙露德莉斯"),
    (r"\bBlessed\s+Maiden\b", ("圣女",), "Blessed Maiden 官中=圣女"),
    (r"\bSentinel\s+Resonator\b", ("岁主共鸣者",), "Sentinel Resonator 官中=岁主共鸣者"),
    (r"\bAero\s+Erosion\b", ("风蚀效应",), "Aero Erosion 官中=风蚀效应"),
    (r"\bSpectro(?:\s*-\s*|\s+)?Frazzle\b", ("光噪效应",), "Spectro-Frazzle 官中=光噪效应"),
    (r"\bWhimpering\s+Wastes\b", ("冥歌海墟",), "Whimpering Wastes 官中=冥歌海墟"),
    (r"\bTower\s+of\s+Spire\b", ("逆境深塔",), "Tower of Spire 官中=逆境深塔"),
    (r"\bAfterglow\s+Coral\b", ("余波珊瑚",), "Afterglow Coral 官中=余波珊瑚"),
    (r"\bWavebands?\b", ("回音频段",), "Wavebands 官中=回音频段"),
    (r"\bTune\s+Break\b", ("谐度破坏",), "Tune Break 官中=谐度破坏"),
    (r"\bTune\s+Strain\b", ("集谐",), "Tune Strain 官中=集谐（不是谐度破坏）"),
    # --- 2026-12-06 《花与生命之咏》三校：曲名跨 cue 断行漏「以」 ---
    (r"\bNameless\s+Mart", ("致以无名的抗争者", "以无名的抗争者》"),
     "Ode to the Nameless Martyr 官中=《致以无名的抗争者》；跨 cue 断行易漏「以」（#8/#91）"),
    # --- 2026-12-24 鸣潮 4.0 沙多里斯主题曲《予你无言的心跳》reaction 三校：4.0 曲名/专辑专名体检 ---
    (r"\b(?:A\s+)?Silent\s+Heartbeat\s+for\s+You\b", ("予你无言的心跳",),
     "A Silent Heartbeat for You 官中=《予你无言的心跳》（4.0 沙多里斯主题曲，鸣潮先约电台）；禁直译「寂静心跳」"),
    (r"\bRustbound\b", ("锈烬", "锈烬循路"),
     "Rustbound 官中=锈烬；Rustbound Trail, Westbound 官中=《锈烬循路，旧邦以西》（新联邦篇 OST Vol.1）"),
    (r"\bWye\s+Oak\b", ("Wye Oak",),
     "Wye Oak＝美国独立乐队原名（无官方中文译名，中文行保留拉丁原名；禁音译「怀·奥克」）"),
    # --- 2026-12-24 《I Watched, Inside Wuthering Waves》IGN 专访 reaction 三校：专名体检 ---
    (r"\bSolon\s+Lee\b|\bsol\s+on\s+lee\b", ("李松伦",),
     "Solon Lee＝库洛游戏 CEO 李松伦（官中）；禁音译「李索安」/「Sol on Lee」"),
    (r"\bTwin\s+Tails\s+Battleground\b", ("战场双马尾",),
     "Twin Tails Battleground＝库洛首作《战场双马尾》；禁直译「双尾战场」"),
    (r"\bOverflowing\s+Palette\b", ("溢彩画册",),
     "Overflowing Palette 官中=溢彩画册；禁写「异彩化」"),
    (r"\bOrder\s+of\s+the\s+Deep\b", ("隐海修会",),
     "Order of the Deep 官中=隐海修会（黎那汐塔）；禁泛称「教会」"),
    # --- 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction 三校：4.0 专名体检 ---
    (r"\bJourney\s+Log\b", ("漂泊行迹",),
     "Journey Log 官中=漂泊行迹（4.0 日志系统）；禁写「旅程日志」"),
    (r"\bAnnihilation\s+Mode\b", ("爆裂模式",),
     "Annihilation Mode 官中=爆裂模式（隧铠「探索/爆裂」两种模式）；禁写「歼灭模式」"),
    (r"\bAirsphere\b|\bairphere\b", ("空泡",),
     "Airsphere utility 官中=空泡工具；禁写「Airphere/空气囊」"),
    (r"\bWaves?Line\b|\bWeline\b|\bRaiseline\b", ("飞讯",),
     "WavesLine/Weline/Raiseline 官中=飞讯（4.0 通讯品牌）；中文行禁留拉丁/禁写「波线」"),
    (r"\bFrostlands\s+Transit\s+Port\b", ("冰原运输港",),
     "Frostlands Transit Port 官中=冰原运输港（3.1 罗伊冰原）；禁写「霜地中转港」"),
    (r"\b(?:Ashridge[-\s]+Promi?th|Astridge\s+Promise)\s+Dynamics\b", ("灰岭-普罗梅斯动力",),
     "Ashridge-Promith Dynamics 官中=灰岭-普罗梅斯动力；禁缩成「灰岭动力」"),
    (r"\bMech\s*suit\s+Prime\b", ("铠影跃升",),
     "Mechsuit Prime＝4.0 战斗活动「铠影跃升」；禁直译「机甲战衣 Prime」"),
    (r"\bLa\s+Zone\b|\bLawless\s+Zone\b", ("无法地带",),
     "La Zone/Lawless Zone 官中=无法地带；禁写「拉区」"),
    (r"\b(?:Prom(?:ise)?|Promth)\s+Crucible\b", ("普罗米厄熔炉",),
     "Prom Crucible 官中=普罗米厄熔炉；禁写「应许熔炉」"),
    (r"\bPromeus\b|\bChromos\b|\bChromus\b", ("普罗米厄",),
     "Promeus/Chromos 官中=普罗米厄（岁主）；禁音译「克罗莫斯」"),
    (r"\bExostrider\b", ("隧者",),
     "Exostrider 官中=隧者（与 Strider 隧铠区分）"),
    (r"\bStrider\b", ("隧铠",),
     "Strider 官中=隧铠（与 Exostrider 隧者区分）；禁写「隧者/机甲战衣」"),
    # --- 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction 三校：4.0 专名体检 ---
    (r"\b(?:Preventis|Provencus|Provenctus)\b", ("普罗文塔斯",),
     "Preventis/Provencus 官中=普罗文塔斯；禁写「普雷万蒂斯/普雷万提斯」"),
    (r"\bLarabelle\b|\bLara\s+Belle?\b|\bLora\s*Bell\b|\bLaura\s*Bell\b", ("拉比卢",),
     "Larabelle/Lara Bell 官中=拉比卢（4.0）；禁写「拉拉贝尔/劳拉·贝尔」"),
    (r"\bColinch\b|\bKolin['’]s\s+United\b", ("柯林奇",),
     "Colinch/Kolin's United 官中=柯林奇（联合）；禁写「科林奇/科林联合」"),
    (r"\bHarmaway\b", ("哈莫威",),
     "Harmaway 官中=哈莫威（医疗中心）；禁写「哈纳威」"),
    (r"\bSartorius\b", ("沙多里斯",),
     "Sartorius 官中=沙多里斯；禁写「萨托里乌斯」"),
    (r"\bLawless\s+Zone\b", ("无法地带",),
     "Lawless Zone 官中=无法地带；禁写「无法无天区」"),
    (r"\bLoshmith\b", ("洛施密特",),
     "Loshmith 官中=洛施密特；禁写「洛什密斯」"),
    (r"\binverse\s+tantalum\b|\btantalum\b|\btacitite\b|\btacetite\b|\bin\s+verse[,\s]+tacitite\b", ("逆相黑石",),
     "inverse tantalum/tacitite 官中=逆相黑石；禁写「逆黑石/反相黑石」"),
    (r"\bshell\s+credits?\b", ("贝币",),
     "shell credits 官中=贝币（鸣潮货币）；禁写「壳币」"),
    (r"\bMangzhou\b", ("梦州",),
     "Mangzhou 官中=梦州；禁写「芒州」"),
    (r"\bArchspring\b", ("穹泉",),
     "Archspring 官中=穹泉；禁写「拱泉」"),
    (r"\bAcolyte\s+Phoebe\b", ("见习教士菲比",),
     "Acolyte Phoebe 官中=见习教士菲比；禁写「侍从菲比」"),
    (r"\bfederated\s+cities\b", ("联邦城",),
     "federated cities 官中=联邦城；禁写「联邦诸城」"),
    (r"\bAnasta\b", ("安娜",),
     "Anasta 官中=安娜；禁写「安娜斯塔」"),
    (r"\bMuMu\b", ("哞哞",),
     "MuMu Scorch Punch 官中=哞哞灼热潘趣酒；禁写「MuMu 灼热潘趣」"),
    (r"\bPuls\b", ("抽卡",),
     "Puls 即抽卡界面；禁按音译留「Puls」"),
    # --- 2026-12-26 鸣潮 4.0 主线第 2 部分 Reaction《I CRIED... REALLY HARD》三校体检 ---
    (r"\bground\s+zero\b", ("原爆点",),
     "ground zero 官中=原爆点；禁写「零点」"),
    (r"\blawless\s+zone\b", ("无法地带",),
     "lawless zone 官中=无法地带；禁写「法外之地」"),
    (r"\bHawks?\b", ("鹰派",),
     "Hawks 官中=鹰派；禁写「鹰队」"),
    (r"\bDoves?\b", ("鸽派",),
     "doves 官中=鸽派；禁写「白鸽」"),
    (r"\bHulk\s+faction\b", ("鹰派",),
     "Hulk faction 官中=鹰派；禁写「浩克派系」"),
    (r"\b(?:Preventis|Proventus|Proventis|Preventi|Provin)\b", ("普罗维亚",),
     "Preventis/Proventus 官中=普罗维亚；禁写「普罗文塔斯」"),
    (r"\bcrucibl\w*\b|\bcruc[ai]b\w*\b", ("坩埚",),
     "Crucible 官中=普罗梅斯坩埚（坩埚）；禁写「熔炉」"),
    (r"\b(?:Falkor|Falcor|Falor|Falk|Valkor|Valkar)\b", ("法尔科",),
     "Falkor/Falcor/Falor 官中=法尔科；禁写「法洛尔」「瓦尔科尔」"),
    (r"\bFA\s+Auction\b|\b(?:Foss|False|Faust)\b", ("浮士德拍卖行",),
     "FA/Foss/False auction 官中=浮士德拍卖行；禁写「福斯拍卖行」「FA拍卖行」"),
    (r"\bnightmare\s+(?:td|tacit\w*)\b", ("梦魇残象",),
     "Nightmare TD/Tacet Discord 官中=梦魇残象；禁写「Nightmare 残象」"),
    (r"\bcopier\b", ("共鸣拷贝",),
     "Copier 官中=共鸣拷贝；禁直译「复印机」"),
    (r"\badmitt?\s+cannon\b", ("阿德米托炮",),
     "Admitt cannon 官中=阿德米托炮；禁写「阿德米特大炮」"),
    # --- 2026-12-31 鸣潮 2.x 终曲《远光点》reaction 二校：2.7 终章专名体检 ---
    (r"\bWinging\s+Waves?\b", ("鸣潮",),
     "Wuthering Waves 的 ASR 误听形 Winging Wave；中文行必须出现「鸣潮」"),
    (r"\b(?:Aphelion|Aelion)\b", ("远光点",),
     "Aphelion 官中=《远光点》（2.7 嘉贝莉娜 EP，制作人 Crywolf）；ASR 作 Aelion，禁音译「艾利昂」"),
    (r"\bReveries\s+in\s+the\s+Crimson\s+Beyond\b|\bCrimson\s+Beyond\b", ("酣梦于彼岸深红",),
     "Reveries in the Crimson Beyond 官中=《酣梦于彼岸深红》（黎那汐塔篇 OST Vol.8《梦寐深海》）；禁直译「深红彼岸」"),
    (r"\bGalbrena'?s\s+Lullab\w*\b|\bBren'?s\s+lullab\w*\b", ("嘉贝莉娜的摇篮曲",),
     "Galbrena's Lullaby 官中=嘉贝莉娜的摇篮曲（EP 副题）；ASR 吞成 Bren's lullaby，禁音译「布伦的摇篮曲」"),
    (r"\b[Dd]ark\s+[Tt]ides?\b", ("黑潮",),
     "Dark Tide 官中=黑潮（黎那汐塔）；禁直译「黑暗潮汐/暗潮」"),
    (r"\bChimera\b", ("奇美拉",),
     "Chimera 官中=奇美拉（利维亚坦所造黑潮造物，寄宿于嘉贝莉娜体内）；禁写「嵌合体」"),
    (r"\bLeviathan\b", ("利维亚坦",),
     "Leviathan 官中=利维亚坦（2.7 鸣式）；禁写「利维坦」"),
]


# 常见机翻错词（在参考行语境下被误译的普通词）
WORD_MAP = {
    "换钥匙": "转调",      # changed key（音乐语境）
    "暴跌": "下落攻击",    # plunging attack（游戏招式）
    # --- 2026-09-04 THIS_IS_CRAZY_Hsin 二次校准沉淀（特定错词短语，出现即改）---
    "allult 线": "变身台词", "allult": "变身",   # alult=alt 变身（长词优先）
    # 2026-11-28 删除裸键「她的一切→她的变身」：会误伤正常句 "everything about her"；
    #   Her alt 的归位改由 CONTEXT_MAP 锚定英文参考行（见下方 alt 规则）。
    "老板地图": "Boss地图",                       # boss map（非"老板"）
    "归于毁灭": "归于废墟",                       # return to ruin（ruin=废墟）
    # --- 2026-09-08 NO ONE CAN CONTROL THEMSELVES! 校准新增（出现即改的固定错形）---
    "什至": "甚至",                                # 甚至 误形（#106 我什至）
    "种光环": "刷光环",                            # aura farming（#67 她只是在刷光环）
}


# =============================================================
# 最终幻想：共鸣（FFRS）专用词表（--ffrs，2026-10-28 新增）
#
# 片源：MarcoMeatball《FINAL FANTASY RESONANCE!!!!!!!!! PART 1》
#   （英语原声 + 微软翻译，4378 cue，每 cue 中文 + 英文参考行，CRLF 无 BOM）
# 官方中文依据：SE 官方中文剧情稿 + FFRS 中文攻略（ali213/139y/dvg/gamersky）+
#   FFBE 中文；本表只收 FFRS 专属、可安全全局替换的长键。
# 歧义词（雨/云/雷恩/泰拉/幻象/眩晕/极限技 等）一律走 FFRS_CONTEXT 参考行锚定，
#   严禁裸键（会误伤天气、普通名词、FF14 的“极限技”等）。
# 句子级重写/一次性道具名（Divine Signate、Oblivion Pallet、Pteranigma、
#   Astral Jacket、D Shell、重弩 等）留在字幕 fix 表，不进本表。
# =============================================================

FFRS_TERMS = {
    # 游戏名
    "最终幻想居民": "《最终幻想：共鸣》",
    "最终幻想住所": "《最终幻想：共鸣》",
    "幻想住宅": "《最终幻想：共鸣》",
    "勇敢修斯": "《最终幻想：勇气启示录》",
    "勇敢的修斯": "《最终幻想：勇气启示录》",
    "勇者Exus": "《最终幻想：勇气启示录》",
    "Brave Xius": "《最终幻想：勇气启示录》",
    # 原文已带书名号时，整段替换，避免出现《《…》》
    "《最终幻想居民》": "《最终幻想：共鸣》",
    "《最终幻想住所》": "《最终幻想：共鸣》",
    "《幻想住宅》": "《最终幻想：共鸣》",
    "《勇敢修斯》": "《最终幻想：勇气启示录》",
    "《勇敢的修斯》": "《最终幻想：勇气启示录》",
    "《勇者Exus》": "《最终幻想：勇气启示录》",
    "《Brave Xius》": "《最终幻想：勇气启示录》",
    "《王牌空战》": "《皇牌空战》",
    "《王牌空战8》": "《皇牌空战8》",
    "《最终幻想：勇者Exus》": "《最终幻想：勇气启示录》",
    "《幻影之刃零》": "《影之刃零》",
    "《幻影之刃》": "《影之刃零》",
    "《光辉之路》": "《火焰纹章：苍炎之轨迹》",
    "《时间之笛》": "《塞尔达传说：时之笛》",
    "《魔兽世界永远》": "《魔兽世界》",
    # 地名
    "地球神社": "土之神殿",
    "地神社": "土之神殿",
    "大地神社": "土之神殿",
    "土神社": "土之神殿",
    "格尔沙尔特": "格兰谢尔特",
    "格谢尔特": "格兰谢尔特",
    "格兰德歇尔": "格兰谢尔特",
    "祖拉德": "索尔达德",
    "科洛波斯": "科洛博斯",
    "科拉博斯": "科洛博斯",
    "科洛布斯": "科洛博斯",
    # 人名/称谓
    "里根爵士": "雷根爵士",
    "拉兹韦尔": "拉斯韦尔",
    "拉斯威尔": "拉斯韦尔",
    "拉兹维尔": "拉斯韦尔",
    "塞弗罗": "萨菲罗斯",
    "齐顿": "吉坦",
    "Zidon": "吉坦",
    "提图斯": "提达",
    "弗里昂": "弗利奥尼尔",
    "光明战士": "光之战士",
    # 作品名
    "王牌空战": "《皇牌空战》",
    "幻影之刃零": "《影之刃零》",
    "幻影之刃": "《影之刃零》",
    "光辉之路": "《火焰纹章：苍炎之轨迹》",
    "时间之笛": "《塞尔达传说：时之笛》",
    "魔兽世界永远": "《魔兽世界》",
    # 系统/道具
    "水晶圣殿": "水晶圣祠",
    "幻视水晶": "幻兵水晶",
    "对价性": "二元性",
    "海妖之塔": "塞壬之塔",
    "平板碎片": "石板碎片",
    "魔药课": "魔药",
    "湿婆": "希瓦",
    "巴哈米特": "巴哈姆特",
    "天秤座": "天秤",
    "魔石碎片": "魔晶石碎片",
    "魔法科技装甲": "魔导装甲",
    "魔法科技护甲": "魔导装甲",
    "多重掩体": "多重掩护",
}

# (英文参考行正则, 中文行错形, 正确形)；只对首中文行生效，参考行一字不动。
FFRS_CONTEXT = [
    # Visions：排除 “true vision of the game”（真正的愿景）
    (r"\bvisions?\b(?!\s+of the game)", "幻象", "幻兵"),
    (r"\bvisions?\b(?!\s+of the game)", "异象", "幻兵"),
    (r"\bvisions?\b(?!\s+of the game)", "愿景", "幻兵"),
    # Stagger
    (r"\bstagger(?:ing|ed|s)?\b", "眩晕", "破防"),
    (r"\bstagger(?:ing|ed|s)?\b", "击退", "破防"),
    (r"\bstagger(?:ing|ed|s)?\b", "踉跄", "破防"),
    (r"\bstagger(?:ing|ed|s)?\b", "蹒跚", "破防"),
    # Rain（大小写敏感，避免 weather 的 rain）
    (r"(?-i:\bRain\b)", "雨", "雷因"),
    (r"(?-i:\bRain\b)", "雷恩", "雷因"),
    # Terra（FF6=蒂娜；KH Birth by Sleep 的 Terra=泰拉，排除）
    (r"^(?!.*Birth by).*\bTerra\b", "地云", "蒂娜"),
    (r"^(?!.*Birth by).*\bTerra\b", "泰拉", "蒂娜"),
    # Cloud（大小写敏感，避免普通“云”）
    (r"(?-i:\bCloud\b)", "云", "克劳德"),
    # 其他角色/系统
    (r"(?-i:\bLeah\b)", "莉娅", "莉亚"),
    (r"(?-i:\bRaegen\b)", "里根", "雷根"),
    (r"(?-i:\bTronn?\b)", "《创：战记》", "特隆"),
    (r"(?-i:\bTronn?\b)", "《创》", "特隆"),
    (r"(?-i:\bTronn?\b)", "创：战记", "特隆"),
    (r"(?-i:\bUmbra\b)", "暗影", "安布拉"),
    (r"(?-i:\bVaan\b)", "沃恩", "梵"),
    # Limit Break（FF14 官方=极限技；FFRS/FF16 官方=极限爆发）
    (r"^(?!.*(?:14|XIV|fourteen)).*limit break", "极限技", "极限爆发"),
    (r"^(?!.*(?:14|XIV|fourteen)).*\bLB\b", "极限技", "极限爆发"),
]


# 鸣潮-日语片漏译体检（2026-12-07 新增；--mode wuwa-ja）。
#   与 WUWA_MISSING_CHECK（英文锚）互不替代：日语片参考行是日语，英文正则永不命中。
WUWA_JA_MISSING_CHECK = [
    (r"エイメス|エイムス|エメス|エイブス|エイス", ("爱弥斯", "小爱"),
     "エイメス 官方中文=爱弥斯（3.1「赠予雪中的你」五星共鸣者）"),
    (r"ラハロイ", ("拉海洛",), "ラハロイ 官方中文=拉海洛（3.0 新地区）"),
    (r"ボイドマター", ("虚质",), "ボイドマター 官方中文=虚质（不是虚空物质）"),
    (r"ゲドの向こう|ゲートの向こう", ("隧门",), "ゲート=隧门（隧者封印鸣式之处）"),
    (r"アブ(?:。|、|\?|！|$)", ("阿布",), "アブ=阿布（谷翻误作马蝇）"),
    (r"\[?ベル\]?", ("铃声",), "[ベル]=铃声（拟音标记，不是人名贝尔）"),
    (r"モデル", ("模特",), "モデル=模特（不是模型）"),
    (r"誰がいい", ("更喜欢", "哪个"), "誰がいい=你更喜欢哪个（不是「谁是好人」）"),
]

# =============================================================
# 忘却前夜（Morimens）英译中校准层（2026-12-06 二校沉淀）
#   官方依据：Steam/Epic 简中页《忘却前夜》；灰机 Wiki（morimens.huijiwiki.com）
#   守密人 / 唤醒体 / 融蚀 / 银芯 / 银钥 / 弥萨格大学 / 黑池 /
#   雕塑家协会 / 提灯教会 / 密斯底亚协定审查会 / 至高意志 / 阿撒托斯 /
#   塔薇 / 拉蒙娜·德克斯特 / 泰旖丝 / 于丽埃特 / 赫伯特 / 哈姆林 /
#   克莱门汀 / 阿利斯泰尔 / 蹈海者 / 詹金。
#   只登记「无条件专名错形」；普通词（解散/溶解/航海者/纪念品/记忆碎片）
#   一律走 MORIMENS_CONTEXT 的英文参考行锚定，避免裸键误伤正常中文。
# =============================================================
MORIMENS_TERMS = {
    # 塔薇（Tawil；ASR 亦作 Towle/Towell/Tao/Tallow）
    "陶尔": "塔薇", "托尔": "塔薇", "托威尔": "塔薇", "托维尔": "塔薇",
    "塔维尔": "塔薇", "塔威": "塔薇",
    # 泰旖丝（Thaïs；ASR 亦作 Thighs/Tice）
    "泰斯": "泰旖丝", "泰丝": "泰旖丝", "泰伊斯": "泰旖丝",
    # 于丽埃特（Juliette）
    "朱丽叶": "于丽埃特", "朱丽埃特": "于丽埃特",
    # 哈姆林（Hamlin；ASR 亦作 Hamon/Hameln）
    "哈蒙": "哈姆林",
    # 詹金（Jenkins；Wiki 1-4 官方写作「詹金」）
    "詹金斯": "詹金",
    # 密斯底亚协定审查会
    "密斯蒂亚": "密斯底亚",
    # 弥萨格大学
    "米特格": "弥萨格", "米瑟格": "弥萨格", "米萨格": "弥萨格",
    # 阿撒托斯
    "阿扎托斯": "阿撒托斯",
    # 永恒者（Aeon）
    "永劫者": "永恒者",
    # 银芯 / 银钥
    "银核心": "银芯", "银色核心": "银芯",
    "银色钥匙": "银钥", "银钥匙": "银钥",
    # 黑池
    "黑水池": "黑池", "黑色水池": "黑池",
    # 雕塑家协会
    "雕塑家公会": "雕塑家协会", "雕塑家工会": "雕塑家协会",
    # 提灯教会
    "光之教会": "提灯教会", "光明教会": "提灯教会", "持光者教会": "提灯教会",
    # campaign brief 的机翻错形（本片高频；不是「竞选」）
    "竞选简报": "宣传简报",
}


MORIMENS_CONTEXT = [
    # Memento / Morimens 被机翻成「纪念品/记忆碎片」等；只在英文参考行确认是游戏名时改。
    (r"\b(?:Memento|Morimens|Moirimance|Mori\s*Mins)\b", "纪念品", "《忘却前夜》"),
    # 审计锚点同时接受不带书名号的「忘却前夜」：标题内嵌（《你拯救了忘却前夜》）时不算漏校。
    (r"\b(?:Memento|Morimens|Moirimance|Mori\s*Mins)\b", "纪念物", "忘却前夜"),
    (r"\b(?:Memento|Morimens|Moirimance|Mori\s*Mins)\b", "记忆碎片", "《忘却前夜》"),
    (r"\b(?:Memento|Morimens|Moirimance|Mori\s*Mins)\b", "莫里·明斯", "《忘却前夜》"),
    (r"\b(?:Memento|Morimens|Moirimance|Mori\s*Mins)\b", "莫里明斯", "《忘却前夜》"),
    # Keeper：普通义「看守者/守门人/管理员」不能裸改，必须由英文 Keeper 锚定。
    (r"\bKeepers?\b", "看守者", "守密人"),
    (r"\bKeepers?\b", "守门人", "守密人"),
    (r"\bKeepers?\b", "管理员", "守密人"),
    # Awakener
    (r"\bAwakeners?\b", "觉醒者", "唤醒体"),
    (r"\bAwakeners?\b", "觉醒体", "唤醒体"),
    # dissolution：普通义「解散/溶解/消融」不能裸改。
    (r"\bdissolution\b|\bdissolve[ds]?\b", "解散", "融蚀"),
    (r"\bdissolution\b|\bdissolve[ds]?\b", "溶解", "融蚀"),
    (r"\bdissolution\b|\bdissolve[ds]?\b", "消融", "融蚀"),
    # Black Pool
    (r"\bBlack\s+Pool\b", "黑水池", "黑池"),
    (r"\bBlack\s+Pool\b", "黑色水池", "黑池"),
    # Sculptors Association
    (r"\bSculptors?(?:\s+Association)?\b", "雕塑家公会", "雕塑家协会"),
    (r"\bSculptors?(?:\s+Association)?\b", "雕塑家工会", "雕塑家协会"),
    # Church of the Light Bearers
    (r"\b(?:Church\s+of\s+the\s+)?Light\s+Bearers?\b", "光之教会", "提灯教会"),
    (r"\b(?:Church\s+of\s+the\s+)?Light\s+Bearers?\b", "光明教会", "提灯教会"),
    (r"\b(?:Church\s+of\s+the\s+)?Light\s+Bearers?\b", "持光者教会", "提灯教会"),
    # Supreme Will
    (r"\bSupreme\s+Will\b", "最高意志", "至高意志"),
    (r"\bSupreme\s+Will\b", "至上意志", "至高意志"),
    # Azathoth
    (r"\bAzathoth\b", "阿扎托斯", "阿撒托斯"),
    # Aeon：普通义「纪元/永劫」不能裸改。
    (r"\bAeon\b", "永劫者", "永恒者"),
    (r"\bAeon\b", "纪元", "永恒者"),
    # Tawil 的 ASR/音译错形
    (r"\b(?:Tawil|Towle|Towell|Tallow|Tao)\b", "陶尔", "塔薇"),
    (r"\b(?:Tawil|Towle|Towell|Tallow|Tao)\b", "托尔", "塔薇"),
    (r"\b(?:Tawil|Towle|Towell|Tallow|Tao)\b", "托威尔", "塔薇"),
    (r"\b(?:Tawil|Towle|Towell|Tallow|Tao)\b", "托维尔", "塔薇"),
    (r"\b(?:Tawil|Towle|Towell|Tallow|Tao)\b", "塔维尔", "塔薇"),
    # Thaïs 的 ASR/音译错形
    (r"\b(?:Thais|Thighs|Tice)\b", "泰斯", "泰旖丝"),
    (r"\b(?:Thais|Thighs|Tice)\b", "泰丝", "泰旖丝"),
    (r"\b(?:Thais|Thighs|Tice)\b", "泰伊斯", "泰旖丝"),
    # Juliette
    (r"\bJuliet(?:te)?\b", "朱丽叶", "于丽埃特"),
    (r"\bJuliet(?:te)?\b", "朱丽埃特", "于丽埃特"),
    # Hamlin
    (r"\b(?:Hamlin|Hamon|Hameln)\b", "哈蒙", "哈姆林"),
    # Jenkins
    (r"\bJenkins\b", "詹金斯", "詹金"),
    # Saga City
    (r"\bSaga\s+City\b", "萨迦城", "萨迦之城"),
    # Seafarers：本片指蹈海者教团，不是普通「航海者/海员」。
    (r"\bSeafarers?\b", "航海者", "蹈海者"),
    (r"\bSeafarers?\b", "海员", "蹈海者"),
]


# =============================================================
# 2026-12-07 《You're not crazy, there are TOO MANY Gacha Games Now》
#   英文 reaction 片（362 cue，中文在上、英文 ASR 在下）一校重写 + 二校复核沉淀。
#   官方依据（简中）：《异环》/《蓝色星原：旅谣》/《白银之城》/《伊瑟：重启日》/
#     《星之救援者》/《卡厄思梦境》/《魔御：STAR DIVE》/《明日方舟：终末地》/
#     《明日方舟》罗德岛/《原神》深境螺旋·幽境危战·幻想真境剧诗·圣遗物·50/50/
#     《崩坏3》/《崩坏：星穹铁道》光锥/《鸣潮》/《绝区零》/《第七史诗》/
#     《胜利女神：妮姬》/《绯红结系》/《碧蓝幻想：Relink》/《轨迹》系列/
#     《传说》系列/《旷野之息》；主播 Braxophone（自称 Bra）。
#   本片横跨十余款作品，故独立建模式：不复用 bi 的全局锚点，避免
#     Keeper→守岸人 / Black→黑海岸 / Arc→明日方舟 等跨作误报。
#   只登记「无条件专名错形」；普通词（比赛/球员/花盆/抓钩，呼啸山庄/小径/
#     永无止境 等本身合法的词）一律走 TOO_MANY_GACHA_CONTEXT 的英文参考行锚定，
#     禁裸键，避免误伤正常中文。
# =============================================================
TOO_MANY_GACHA_TERMS = {
    # 《异环》（Neverness to Everness）：机翻把 everness 当「永无止境」，见 CONTEXT 锚定
    "永恒之环": "异环", "无尽之环": "异环",
    # 《蓝色星原：旅谣》（Azur Promilia）
    "蓝色星原": "蓝色星原：旅谣",
    # 《白银之城》（Silver Palace）
    "银色宫殿": "白银之城", "白银宫殿": "白银之城", "银宫": "白银之城",
    # 《伊瑟：重启日》（Etheria: Restart）
    "以太利亚": "伊瑟：重启日", "埃瑟里亚": "伊瑟：重启日",
    # 《星之救援者》（Star Savior）
    "星之救世主": "星之救援者", "星辰救世者": "星之救援者",
    # 《卡厄思梦境》（Chaos Zero Nightmare）
    "混沌零噩梦": "卡厄思梦境", "混沌零梦魇": "卡厄思梦境", "卡俄斯梦魇": "卡厄思梦境",
    # 《魔御：STAR DIVE》（Mongil: Star Dive）
    "蒙吉尔": "魔御", "萌骑": "魔御",
    # 《明日方舟：终末地》（Arknights: Endfield）
    "终末之地": "明日方舟：终末地",
    # 罗德岛（Rhodes Island）
    "罗兹岛": "罗德岛", "罗德岛州": "罗德岛",
    # 深境螺旋（Spiral Abyss）
    "深渊螺旋": "深境螺旋", "深渊回廊": "深境螺旋",
    # 幽境危战（Stygian Onslaught）
    "冥境突袭": "幽境危战", "幽冥进击": "幽境危战", "冥河突袭": "幽境危战",
    # 幻想真境剧诗（Imaginarium Theater）
    "幻想剧院": "幻想真境剧诗", "遐想剧场": "幻想真境剧诗", "幻想剧场": "幻想真境剧诗",
    # 圣遗物（Artifact）：通用义「神器」走 CONTEXT 锚定
    # 光锥（Light Cone）
    "光椎": "光锥",
    # 《崩坏3》
    "崩坏三": "崩坏3",
    # 《崩坏：星穹铁道》（Honkai: Star Rail）
    "星际铁路": "崩坏：星穹铁道", "星穹列车": "崩坏：星穹铁道",
    # 《绝区零》（Zenless Zone Zero）
    "无泽无区零": "绝区零", "零界区域": "绝区零",
    # 《第七史诗》（Epic Seven）
    "史诗七": "第七史诗", "第七传奇": "第七史诗",
    # 《胜利女神：妮姬》（NIKKE）
    "尼基": "妮姬", "尼姬": "妮姬",
    # 《绯红结系》（Scarlet Nexus）
    "猩红联结": "绯红结系", "猩红结系": "绯红结系",
    # 《碧蓝幻想：Relink》（Granblue Fantasy: Relink）
    "蓝色幻想": "碧蓝幻想", "碧蓝幻想Relink": "碧蓝幻想：Relink",
    # 《轨迹》系列 / 《传说》系列（Trails / Tales）
    "轨迹系列": "《轨迹》系列", "传说系列": "《传说》系列",
    # 《旷野之息》（Breath of the Wild）
    "萨尔达之息": "旷野之息", "野性之息": "旷野之息", "荒野之息": "旷野之息",
}


TOO_MANY_GACHA_CONTEXT = [
    # gacha / gotcha：谷翻常留「抓钩/嘎查/扭蛋/陷阱」等机翻误词，只在英文行命中时改。
    (r"\bgot?cha\b|\bgacha\b", "抓钩", "抽卡"),
    (r"\bgot?cha\b|\bgacha\b", "嘎查", "抽卡"),
    (r"\bgot?cha\b|\bgacha\b", "扭蛋", "抽卡"),
    # game → 「比赛」、player → 「球员」、pot → 「花盆」：本片谷翻高频误词。
    (r"\bgames?\b", "比赛", "游戏"),
    (r"\bplayers?\b", "球员", "玩家"),
    (r"\bpot\b", "花盆", "池子"),
    # 《异环》：everness 被逐词直译成「永无止境/永恒」。
    (r"\b(?:Neverness\s+to\s+Everness|NTE)\b", "永无止境", "《异环》"),
    (r"\b(?:Neverness\s+to\s+Everness|NTE)\b", "永恒之环", "《异环》"),
    # 《原神》
    (r"\b(?:Genshin|Genchin|Ghenshin)\b", "基因冲击", "《原神》"),
    (r"\b(?:Genshin|Genchin|Ghenshin)\b", "原申", "《原神》"),
    # 《鸣潮》：Wuthering 被直译成《呼啸山庄》（本身是名著译名，必须靠参考行锚定）。
    (r"\bWuthering\s+Waves\b", "呼啸山庄", "《鸣潮》"),
    # 《绝区零》
    (r"\bZenless\s+Zone\s+Zero\b", "无泽无区零", "《绝区零》"),
    (r"\bZenless\s+Zone\s+Zero\b", "零区", "《绝区零》"),
    # 《崩坏：星穹铁道》
    (r"\b(?:Honkai:?\s+)?Star\s+Rail\b", "星际铁路", "《崩坏：星穹铁道》"),
    (r"\bHonkai\b", "本海", "崩坏"),
    # 《第七史诗》
    (r"\bEpic\s+(?:Seven|7)\b", "史诗七", "《第七史诗》"),
    # 《妮姬》
    (r"\bNikke\b", "尼基", "《妮姬》"),
    # 《绯红结系》
    (r"\bScarlet\s+Nexus\b", "猩红联结", "《绯红结系》"),
    # 《碧蓝幻想：Relink》：Granblue 被压成「大蓝」。
    (r"\bGranblue\b", "大蓝", "《碧蓝幻想：Relink》"),
    # 《轨迹》系列：Trails 被直译成「小径」（本身合法，靠参考行锚定）。
    (r"\bTrails?\b", "小径", "《轨迹》"),
    # 《旷野之息》
    (r"\bBreath\s+of\s+the\s+Wild\b", "萨尔达之息", "《旷野之息》"),
    (r"\bBreath\s+of\s+the\s+Wild\b", "野性之息", "《旷野之息》"),
    # 圣遗物（artifact）：通用义「神器/文物」不能裸改。
    (r"\bartifacts?\b", "神器", "圣遗物"),
    (r"\bartifacts?\b", "文物", "圣遗物"),
    # 光锥（Light Cone）
    (r"\bLight\s*Cones?\b", "光椎", "光锥"),
    # 《明日方舟：终末地》
    (r"\bEndfield\b", "终末之地", "《明日方舟：终末地》"),
    # 罗德岛：「Roads Island」是 ASR 误听，谷翻会照字面译成「公路岛」。
    (r"\b(?:Rhodes|Roads)\s+Island\b", "公路岛", "罗德岛"),
    (r"\b(?:Rhodes|Roads)\s+Island\b", "道路岛", "罗德岛"),
]


# =============================================================
# 2026-12-12 《Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!》
#   英文排行长片（857 cue，中文在上、英文 ASR 在下，CRLF 无 BOM）二校沉淀。
#   官方依据（简中）：
#     崩坏：星穹铁道（星魂/光锥/遗器/欢愉/笑点；「砺烁新辉」= Novaflare，
#       hsr.hoyoverse.com 3.4 版本页专名；角色：缇宝/星期日/知更鸟/阿哈/诺娃）、
#     原神（深境螺旋/幽境危战/幻想真境剧诗/命座）、
#     绝区零（式舆防卫战/危局强袭战；耀嘉音/星见雅）、
#     鸣潮（逆境深塔/冥歌海墟；琳奈/千咲/守岸人）、
#     明日方舟：终末地（潜能；莱万汀）、明日方舟（集成战略/危机合约；桃金娘/维什戴尔/W/鹰角）、
#     重返未来：1999（心相）、边狱公司（碎片/镜像地牢）、异环（NTE）、白银之城（Silver Palace）、
#     猫咪大战争（Battle Cats）、Fate/Grand Order（FGO）、龙珠 激战传说。
#   只登记「无条件专名错形」；通用词（比赛/无限大/战猫/终末之地 等）一律走
#   GACHA_F2P_CONTEXT 的英文参考行锚定，禁止裸键误伤正常中文。
# =============================================================
GACHA_F2P_TERMS = {
    # 《崩坏：星穹铁道》：一校把 ASR 残形逐字音译成「汉海之星威/破解之星/霍克艾·斯塔威尔」
    "汉海之星威": "崩坏：星穹铁道", "破解之星": "崩坏：星穹铁道",
    "霍克艾·斯塔威尔": "崩坏：星穹铁道", "霍克艾·星穹铁道": "崩坏：星穹铁道",
    "卡威尔": "崩坏：星穹铁道",
    # 星铁 4.x 官方角色强化系统 Novaflare =「砺烁新辉」
    "新星闪焰": "砺烁新辉", "新星耀斑": "砺烁新辉",
    # 星铁抽卡/养成官方术语
    "光椎": "光锥", "光锥圆锥": "光锥",
    # 鸣潮终局玩法
    "逆境之塔": "逆境深塔", "哀鸣废土": "冥歌海墟", "哀鸣荒原": "冥歌海墟",
    # 绝区零终局玩法
    "斯堤克斯猛攻": "幽境危战", "冥河突袭": "幽境危战",
    # 明日方舟肉鸽官方名
    "整合战略": "集成战略", "综合战略": "集成战略",
    # 边狱公司官方简中名（社区常作「边狱巴士」）
    "边狱巴士": "边狱公司",
    # 重返未来：1999 装备系统官方名
    "侧立方": "心相", "旁立方": "心相",
    # 抽卡 / 零氪：一校混用 FTP/F2B/FGP，中文行里统一成「零氪」
    "FTP": "零氪", "F2B": "零氪", "FGP": "零氪", "F2P": "零氪",
}


GACHA_F2P_CONTEXT = [
    # —— 游戏名：ASR 残形五花八门，靠英文参考行锚定后再改中文 ——
    (r"\b(?:Honkai|Hankai|Hawkeye|Ankai|Hi)\s*:?\s*Star(?:\s*Rail|\s*well)?\b|\bKarwell\b|\bHSR\b",
     "汉海之星威", "《崩坏：星穹铁道》"),
    (r"\b(?:Honkai|Hankai|Hawkeye|Ankai|Hi)\s*:?\s*Star(?:\s*Rail|\s*well)?\b|\bKarwell\b|\bHSR\b",
     "破解之星", "《崩坏：星穹铁道》"),
    (r"\b(?:Honkai|Hankai|Hawkeye|Ankai|Hi)\s*:?\s*Star(?:\s*Rail|\s*well)?\b|\bKarwell\b|\bHSR\b",
     "卡威尔", "《崩坏：星穹铁道》"),
    # NTE：一校误作《无限大》（那是网易 Project Mugen），官方简中=《异环》
    (r"\b(?:Neverness\s+to\s+Everness|NTE)\b", "无限大", "《异环》"),
    # Silver Palace 官方简中=《白银之城》
    (r"\bSilver\s+Palace\b", "白银宫殿", "《白银之城》"),
    (r"\bSilver\s+Palace\b", "银色宫殿", "《白银之城》"),
    # ZZZ 的 ASR 残形（Zless / Zelda 均为误听）
    (r"\b(?:Zenless\s+Zone\s+Zero|Zless\s+Zone\s+Zero|Zelda\s+Zone\s+Zero|ZZZ)\b",
     "塞尔达：零区", "《绝区零》"),
    (r"\b(?:Zenless\s+Zone\s+Zero|Zless\s+Zone\s+Zero|Zelda\s+Zone\s+Zero|ZZZ)\b",
     "零区", "《绝区零》"),
    # 鸣潮（Weathering / Wuthering 拼写都不稳）
    (r"\bW(?:u|ea)thering\s+Waves\b", "呼啸山庄", "《鸣潮》"),
    (r"\bW(?:u|ea)thering\s+Waves\b", "风化浪潮", "《鸣潮》"),
    # 终末地
    (r"\b(?:Arknights?:?\s+)?Endfield\b|\bAnfield\b", "终末之地", "《明日方舟：终末地》"),
    # 猫咪大战争（Battle Cats）：一校误作《战猫》
    (r"\bBattle\s*Cats?\b", "战猫", "《猫咪大战争》"),
    # Fate/Grand Order：一校误作《命运大命令》
    (r"\bFate\s*/?\s*Grand\s+Order\b|\bFGO\b|\bFDO\b", "命运大命令", "《Fate/Grand Order》"),
    # 龙珠 激战传说
    (r"\bDragon\s*Ball\s+Legends?\b", "龙珠传奇", "《龙珠 激战传说》"),
    # —— 系统 / 玩法专名 ——
    # 星铁：dupes 被机翻成「傀儡」
    (r"\bdupes?\b|\bEidolons?\b", "傀儡", "重复角色"),
    (r"\bNova\s*Flares?\b", "新星闪焰", "「砺烁新辉」"),
    (r"\bLight\s*Cones?\b", "光椎", "光锥"),
    # 鸣潮终局
    (r"\bWhimpering\s+Wastes?\b", "哀鸣废土", "「冥歌海墟」"),
    (r"\bTower\s+of\s+Adversity\b|\bTower\s+of\s+Trials?\b", "逆境之塔", "「逆境深塔」"),
    (r"\b(?:End)?state\s+Matrix\b", "状态矩阵", "「终局矩阵」"),
    # 原神
    (r"\bStygian\s+Onslaught\b", "斯堤克斯猛攻", "「幽境危战」"),
    (r"\bImaginarium\s+Theater\b", "幻想剧院", "「幻想真境剧诗」"),
    # 明日方舟 / 终末地
    (r"\bIntegrated\s+Strategies\b", "整合战略", "「集成战略」"),
    (r"\bContingency\s+Contract\b", "应急合同", "「危机合约」"),
]

