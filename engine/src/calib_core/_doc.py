# -*- coding: utf-8 -*-
"""无参运行时打印的用法文档（源文件模块 docstring 快照）。"""

# 2026-10-25 《How Did You Join Arknights or Endfield?》校准沉淀：
# 缘缘庄（Union Manor）/秋栗（Akekuri）/武陵（Wuling）/银灰（Sylve）/泥岩（Mu）/
# 灰烬（Ash）/《星际战甲》（Warframe）/《光环》（Halo）/索尼（Sony）；
# 阿拉斯加、Aen/Aken、Zezy/ZZ 走 CONTEXT_MAP，不做裸键；卡米尔/游泳/Chin/Discord 等
# audit 跨游戏误伤不采纳。

USAGE_DOC = '''字幕校准统一脚本（唯一入口，可复用，每次校准任务优先调用本脚本）
# 2026-12-31 鸣潮 2.x 终曲《远光点》（APHELION [Galbrena's Lullaby]）reaction 二校（Everything Fantasy，216 cue，中上英下）
#   片源：…\\I Finally Understand Aphelion - Wuthering Waves 2.x Finale_en.zh.srt（216 cue / 1079 行，UTF-8 无 BOM、CRLF、
#   末尾单 CRLF；中文列=机翻，第 4 行=英文 ASR 原列，一字不动）。成品同名 + _calibrated.srt。
#   一校：人工逐条重译中文列 172 条；二校：全 216 条分两段（1-108 / 109-216）复读，净改 5 条（#23 Fraidus 勘正为
#   残星会——原误判芙露德莉斯，按 WUWA_MISSING_CHECK 既有 Fraidus=Fractsidus ASR 误听口径与 2.7 终章残星会被击退蛰伏
#   的剧情改正；#129/#130 嘉贝莉娜断名合并回 #129；#186/#187「成了那个真正成为…而她自己曾被」去重复续句）。
#   官方依据：先约电台 EP2.7《远光点（APHELION [Galbrena's Lullaby]）》官方歌词（网易云 2750998233 / QQ音乐）；
#     黎那汐塔篇 OST Vol.8《梦寐深海》曲目 3《酣梦于彼岸深红》（Reveries in the Crimson Beyond，VGMdb 151518）；
#     2.6/2.7 官方剧情（奥古斯塔=七丘总督、安吉尔=嘉贝莉娜真名、奇美拉、黑潮、利维亚坦、残星会、D 小调）。
#   术语校准：Wuthering Waves=《鸣潮》（Winging Wave/Wing Waves 误听）；Aphelion=《远光点》（Aelion 误听，禁音译「艾利昂」）；
#     Galbrena's Lullaby=嘉贝莉娜的摇篮曲（Bren's lullaby）；Reveries in the Crimson Beyond=《酣梦于彼岸深红》
#     （Breeze in the，禁直译「深红彼岸」）；Gal Brena=嘉贝莉娜（布雷娜/加尔·布雷娜）；Augusta=奥古斯塔；
#     Angel=安吉尔（歌词语境 "The angel that consumes" 仍作「天使」）；Leviathan=利维亚坦；Dark Tide=黑潮（禁「黑暗潮汐/暗潮」）；
#     Chimera=奇美拉（禁「嵌合体」）；Fleurdelys=芙露德莉斯；Fractsidus/Fraidus=残星会；Governor=总督（仅七丘语境）。
#   结构：216 块 × 4 行 + 空行（1079 行）；序号/时间轴/第 4 行/空行与原片逐字节 0 差异；只改第 3 行中文。
#   脚本固化：bilingual.py BILINGUAL_TERMS 2026-12-31 鸣潮 2.x 块 +9 键（Winging Wave/Winging Waves/Winging Wave's/
#   《Crimson Beyond》/Crimson Beyond/Bren's lullaby/Bren's lullabi/Gal Brena/GalBrena）；CONTEXT_MAP +20 条英文锚定
#   （A(ph)elion→艾利昂/Aelion→《远光点》、Crimson Beyond→《酣梦于彼岸深红》、Breeze in the→微风拂面→《酣梦于、
#   Galbrena/Gal Brena/Brena→加尔·布雷娜/布雷娜→嘉贝莉娜（长串在前）、Galbrena/Bren's lullab→布伦的摇篮曲→嘉贝莉娜的摇篮曲、
#   Fraidus/Fractsidus→弗雷迪斯/弗雷杜斯/弗赖杜斯/Fraidus/Fractsidus→残星会、
#   Dark Tide→黑暗潮汐/黑暗的潮水/暗潮/Dark Tide→黑潮、
#   Chimera→嵌合体/喀迈拉/Chimera→奇美拉、governor（Augusta/saves us all 锚定）→州长→总督）；
#   WUWA_MISSING_CHECK +7 条体检（Winging Wave/Aphelion/Crimson Beyond/Galbrena's Lullaby/Dark Tide/Chimera/Leviathan）；
#   music.py _MUSIC_WW +酣梦于彼岸深红（Reveries in the Crimson Beyond）。
#   门禁：build_calib_monolith.py --check OK；engine/ 与仓库根 subtitle_calib_merged.py SHA256 相同。
# 2026-12-31 终末地《The Foundation Theme》作曲人 reaction 二校（Everything Fantasy，156 cue，中上英下）
#   片源：…\\Music Composer Reacts - The Foundation Theme (Arknights Endfield)_en.zh.srt
#         （156 cue / 779 行，UTF-8 无 BOM、CRLF、末尾单 CRLF；中文列=谷歌机翻，第 4 行=英文 ASR 原列）。
#   一校：人工逐块改写中文列 132 条；二校：全 156 条复读，净改 6 条（#2 科里→Cory、#36 拿《明日方舟》来打比方、
#   #53 夸张化（去「会挺有意思」增补）、#90 按官方特别映像「基石」台词改「新生的文明」、
#   #129/#130 断句理顺为「《明日方舟：终末地》里 / 主要反派的主题曲」）。
#   官方依据：终末地官网特别映像「基石」（The Foundation=基石；新生的文明）；
#         《鸣潮》官微（Fractsidus=残星会）；云豹《英雄传说 黎之轨迹II》官方中文站（Ouroboros=噬身之蛇）；
#         《最终幻想VII》神罗；《明日方舟》罗德岛；Everything Fantasy 频道名保留拉丁原名。
#   术语校准：The Foundation=「基石」（非地基/基金会）、Arknights: Endfield=《明日方舟：终末地》、
#         罗德岛、Wuthering Waves=《鸣潮》、Fractsidus=残星会（Fraudus/Fraidus 误听、骗子/弗雷杜斯/弗赖杜斯错形）、
#         The Legend of Heroes=《英雄传说》、Ouroboros=噬身之蛇、Final Fantasy VII 神罗（Shinro Final Fantasy）。
#   结构：156 块 × 4 行 + 空行（779 行）；序号/时间轴/第 4 行/空行与原片逐字节 0 差异；只改第 3 行中文。
#   脚本固化：endfield.py ENDFIELD_BI_TERMS 2026-12-31 二校块 +18 键（方舟骑士恩菲尔德/方舟骑士的恩菲尔德/
#   Ark Knight Enfield/Ark Knight's Enfield/翅膀波浪/弗雷杜斯/弗赖杜斯/Fraudus/Fraidus/Ouroboros/Ora Boros/
#   The Legend of Heroes/《神罗最终幻想》/神罗最终幻想/Shinro Final Fantasy/Shinra Final Fantasy/Shinro/Shinra），
#   ENDFIELD_BI_CONTEXT +7 条英文锚定（foundation→地基→基石、I'm Cory→科里→Cory、fraudus/Fraidus→骗子/弗雷杜斯/
#   弗赖杜斯→残星会（3 条）、Wing/Wthering Waves→翅膀波浪→鸣潮、Legend of Heroes→英雄传说→《英雄传说》）。
#   门禁：build_calib_monolith.py --check OK；engine/ 与仓库根 subtitle_calib_merged.py SHA256 相同。
# 2026-12-31 终末地 2.0 直播反应片《Arknights: Endfield Massive 2.0 Livestream REACTION》（SmugSlav，2664 cue，中上英下）
#   片源：…\【字幕】Arknights_ Endfield Massive 2.0 Livestream REACTION-谷歌翻译.srt（2664 cue / 13319 行，UTF-8 无 BOM、CRLF、
#   末尾单 CRLF；中文列=谷歌翻译，第 4 列=英文 ASR / 官方直播中文 ASR 原列，一字不动）。成品同名 + _calibrated.srt。
#   一校：人工逐块（11 块）改写中文列 1737 条；二校：全 2664 条按 8 段（333 条/段）复读，净改 52 条。
#   官方依据：官网「苍白的终结者」研发通讯 news/0415（白垩洲/金枝部族/金枝余尘/唤生航道/四号谷地/武陵/
#   影拓丰碑/危机合约/前行足迹/缘缘庄/协议核心/集成转化凭证/自主运行/助剂支援箱A型/白垩洲·武陵精锻助剂/
#   萝卜明信片/热爱图章/宏运连连乐/金绒树之尘）、周年庆赠礼一览（嵌晶玉/折金票/自选常驻6星/佩丽卡「光的回归点」/
#   庄方宜「梅落满庭芳」+头像「冬时寒香」/兔兔五重奏/帝江号）、英文 DEV Comm（Warfarin/Namtch/Golden Branch Tribe/
#   Tasselite/Habsite/Talosite/Navway Revival）、TapTap 2.0 内容汇总（远洲加速单元/塔晶集换）。
#   术语校准：南契（非南奇/南汽/南七/南气/南希）、庄方宜、佩丽卡、陈千语、华法琳、骏卫、余烬、艾尔黛拉、小刻、米米诺、
#   秋栗、别礼、狼卫、艾维文娜、弧光；白垩洲（白鄂/白幼/白俄/白欧洲/白鹤/白鹅洲→）、金枝部族、金枝余尘、塔卫二、
#   帝江号、源石弧、源石研究区、衍质源石、嵌晶玉、金绒之光/金绒弹、远洲加速单元、塔晶集换、协议通行证、影拓丰碑、
#   危机合约、赛希、洁尔佩塔、镌宇留声。
#   二校修：358-360 华法琳创始人拼行、370/371 2.0 直播句、425/447-450/478 影拓丰碑、505 吉普索西亚人、
#   606/635/641 南契代词与「给先锋嘛」、1055-1057 滑索拆句、1176-1178 连携技（原「联系机」）、1184/1213 艾维文娜/秋栗、
#   1422/1437/1451/1456/1481-1483 官方赠礼与周行游记、1540/1548/1576/1588/1591/1594 帝江号/兔兔五重奏/宏运连连乐、
#   1718 装备模板、1814 镌宇留声、1829-1830 1:7 手办、1850 她、2422 协议通行证、2437 下周一开放、2480 别礼。
#   结构：2664 块 × 4 行 + 空行（13319 行）；序号/时间轴/第4行/空行与原片逐字节 0 差异；只改第3行中文。
#   脚本固化：endfield.py ENDFIELD_BI_TERMS 2026-12-31 块 +55 键（白垩洲/金枝部族/金枝余尘/衍质源石/金绒/梅落满庭芳/
#   冬时寒香/远洲/兔兔五重奏/宏运连连乐/倦与留声/唤生航道/南契/庄方宜/陈千语/骏卫/华法琳/艾维文娜/Talosite/Tasselite/
#   Habsite/Habbers），并勘正 Namchi/Namtch 南奇→南契。
#   门禁：build_calib_monolith.py --check OK；engine/ 与仓库根 subtitle_calib_merged.py SHA256 相同。
# 2026-12-30 《서브컬처 OST 노래 좋은게 많더라! | 이상형 월드컵》弹幕二次校准（206 条 live_chat.json，韩语原弹幕/中文译文）
#   目标：…\서브컬처 OST 노래 좋은게 많더라! 이상형 월드컵 (2)\서브컬처 OST 노래 좋은게 많더라! ｜ 이상형 월드컵_弹幕.live_chat.zh.json
#   结构：key "1".."206" 的 {start_time,end_time,original_subtitle,translated_subtitle}，UTF-8 无 BOM、2 空格缩进、CRLF、末尾无换行。
#   二次校准净改 5 条：61 作画“一部比一部好”→“一部部都这么出色”；62 “只听了第一段…”→“整首歌都太好听了，只听第一段哪够”；
#   92 Kinopio→Kinyopio（키뇨피오 蟾蜍音梗，来源是 Stellive 三期生青云凛/Aokumo Rin，非乐队 Kinopio）；
#   105 右直拳→右手直拳；127 Rin/琳→青云凛（린 = Stellive 三期生青雲凛/Aokumo Rin，同社成员梗；不是韩国歌手 LYn）。
#   只改 translated_subtitle；
#   key/start_time/end_time/original_subtitle 逐条比对改前 0 差异；JSON 206 条、格式 0 差异。
#   官方中文口径：《少女前线》《异界事务所》《永恒灵魂》《万象物语》《失落之剑》（韩服/国际服简中官名；港澳台《遗忘之剑》；
#   不要写成 Sdorica/须多丽卡）《永远的7日之都》《MementoMori》《棕色尘埃》《白夜极光》《鸣潮》《边狱公司》
#   《扩散性百万亚瑟王》《格林笔记》《崩坏3》《Rubia》（周深）《Be My Star》（《胜利女神：妮姬》）《No Why》
#   （《少女前线》最终章片尾）《白银之城》《无限大》；人名/称呼：洛克茜、白雪ひな（Stellive；亦有中译“白雪雏”）、
#   青云凛（青雲凛/Aokumo Rin，Stellive 三期生）、Kinyopio、符华、库洛、妮姬、崩铁、『应急食品』、『炎之魔女』。
#   脚本固化：ark.py WWOC_TERMS +11（Abersoul/counterside/GrimmNotes/Grimm Notes/须多丽卡/须陀利卡/须多利卡/鲁比安/
#   鲁比亚/Chinupio/Bungsam）；WWOC_CONTEXT +23 条韩语参考行锚定（메멘토→《MementoMori》、No Why→《No Why》、
#   록시→洛克茜、시라유키→白雪ひな、후카→符华、화염의 마녀→炎之魔女、비상식량→应急食品、붕스/붕삼→崩铁/崩坏3、
#   실버팰리스→《白银之城》、무한대→《无限大》、영칠→《永远的7日之都》、쿠로→库洛、가나리→がなり、타스→其他主播、
#   키뇨피오→Kinyopio、아내의 린(Rin/琳)→青云凛）。
#   复用 wwoc 综合手游 OST 表，不新增模式；脚本不解析 JSON 弹幕，规则供同类韩语 OST 片源 SRT 复用。
#   保留原样：#57/#130「め！！」、#104/#189「のだ/ですのだ」、#164/167/172/195/202/204/206 句尾 ~라는 것이다 的“呀/的说”、
#   #187 表情代码 :medal-yellow-first-red:；#72「록하」无确证按音译「洛哈」。
#   门禁：build_calib_monolith.py --check OK；engine/ 与仓库根 subtitle_calib_merged.py SHA256 相同。
# 2026-12-27 战双《RANKING IF I COULD SURVIVE PUNISHING GRAY RAVEN ULTIMATES》一校 + 二校（1784 cue，序号/时间轴/参考行/中文行）
#   片源：…-微软翻译.srt（1784 cue / 8919 行，每 cue 4 行：序号/时间轴/英文或日文参考行/中文行，UTF-8 无 BOM、CRLF、
#   末尾单 CRLF；参考行含 NBSP 打码脏话与 >> 引用块）。成品：…-微软翻译_人工精校.srt（一校，1721/1784 条中文行重写）
#   → …-微软翻译_人工精校_二次校准.srt（二校，净改 9 条，逐块逐行断言结构 0 差异）。
#   官方依据：战双官网角色索引 pns.kurogame.com/role、BWiki 机体语音页、客户端 Cv.json / CvText 中文槽、
#     七周年公告与版本名；跨作品名取各作通行中文名（《崩坏3》《崩坏：星穹铁道》《鸣潮》《绝区零》《尼尔：机械纪元》
#     《鬼泣》《铁拳》《真人快打》《功夫熊猫》《女神异闻录》《JOJO》《坂本日常》《约会大作战V》《合金装备：崛起》
#     《Fate/Grand Order》《GTA6》《漫威vs卡普空3》《死神》《猎天使魔女》）。
#   一校要点：角色名统一（露西亚/丽芙/里/七实/薇拉/赛琳娜/蒲牢/布偶熊/布丽姬特/卡列尼娜/维罗妮卡/卡俄斯/时崎狂三/
#     但丁/维吉尔/尼禄/姬莉叶/贝优妮塔/涅缇娅）；术语（必杀技、世界观平衡 verse equalization、领域展开 domain expansion、
#     灰飞烟灭 / 死亡 / 重伤 / 小菜一碟 四档、涂装 coding）；官中台词按语音回正（#247/#423 这一箭，就是我对您的怜悯。、
#     #469/#471 鸦羽，成为我的刀刃吧！、#633/#638 闭上眼睛，安息吧。、#651/#652 现在是咏叹调的时间。、
#     #662/#668 这一击将开拓胜利的道路！、#727/#730 观众们可都在盯着你呢。、#748/#766/#771/#775 感谢您欣赏华彩乐段。、
#     #811/#813/#816/#817 高功率作战回路，激活。/锁定。/解析/破坏。、#822 已发现防御薄弱点。、#856/#859 我不想让你痛苦太久。、
#     #871 此刻，见证终焉之光。、#892 你们的存在违逆了主人！、#906/#935/#941 你已无路可退！/在时间的尽头……湮灭吧！、
#     #948/#954 画布准备好了！/用这份色彩，重漆未来！、#960/#967/#969 化为利刃……/宿命的/由我斩断！、
#     #1038/#1039 崩裂大地/让决意的锋芒，、#1197 无所遁形，无处可逃！、#1247/#1248 欢迎光临……统统——拿下！/终极——必杀技——！、
#     #1275 看来这一次的尝试，也没有改变结局。、#1290/#1291 领域展开。来吧，指挥官阁下。看他们溺死在欲望中吧！、
#     #1297/#1307/#1310 序曲已了，该进入正篇了。/点缀一些转调。/谢幕的终章、#1391/#1392 头奖！/演出时刻！、
#     #1404/#1415 太慢了……/去死吧！、#1476 沐浴鲜光吧。以苦厄，澄我心镜。、#1574 深渊、#1654 我的回合）。
#   二校净改 9 条（1784 条逐句复核，以官方中文/语音为准）：#59 档名统一「小菜一碟」；#274/#275 丽芙·仰光必杀按官中
#     「光明的结晶啊，请让我们浴光重生。」拆行（原「驱散烈焰」是 ASR 炎を消すよ 的误译）；#280 去「光的光束」叠字；
#     #817 结束。→破坏。（哈卡玛·隐星 战斗3 官中「锁定，解析——破坏。」）；#1201/#1202 regular dad = regular death
#     （普通老爸→普通的“死亡”，与 #1507 that's just regular death 同句）；#1523 涅瓦希娅→涅缇娅（Nirvatia: Dirge 官中）；
#     #1681 海洋公司→海洋，酷（co 不是 company）。
#   保留未改（脚本复跑误伤点，已补 EXCLUDE 回滚/退役裸键）：#68/#589 皮肤（本义 skin，非涂装）；#1100 超频模式
#     （overdrive 通用游戏词，非官方玩法「超频演算」——裸键「超频→超频演算」退役，改走 overclock 英文锚定）；
#     #1525 涅槃。（Nirvatia→Nirvana 谐音梗）；#537 翡翠女王（主播对曲·雀翎的戏称，保留戏称）；
#     #988 “Feral”（森息）（同音双关）；#754 希望，在灰烬中重生。（丽芙·极昼 必杀2 官中原文）。
#   脚本固化：bilingual.py EXCLUDE_CONTEXT +2 处（皮肤扩 possessive+skin / extra tough / skin or something 三条锚；
#     涅槃 + 独立成句 Nirvana.）；ark.py PGR_EN_TERMS 退役裸键「超频→超频演算」、+3 条（涅尔瓦希亚/涅瓦希娅→涅缇娅、
#     瓦塔纳·贝→渡边）；PGR_EN_CONTEXT +32 条英文参考行锚定（Nami/Nanami→七实、Liv→丽芙、Selena→赛琳娜×2、
#     Hulao→蒲牢、Teddy→布偶熊、Lucina→露西亚、Dante→但丁、Watana Bay→渡边、Wuthering Waves→鸣潮、
#     Honkai(?!Star Rail)→《崩坏3》、Automata→机械纪元、Bane from DC→DC、Zola→阿祖拉、Hot Wheels→风火轮、
#     Excalibur(s)→誓约胜利之剑×2、Carmina→卡列尼娜、Karoni→狂三、alive collab→《约会大作战V》、
#     Takmoro→《坂本日常》、Magia Tree→生命树、Chaos→卡俄斯、Garnet→绯耀、middle get rising→《合金装备：崛起》、
#     regular dad→普通的“死亡”×2、Luna→露娜、黒楽シューター→黑岩射手、Crow, Hoyo→库洛要跟米哈游、
#     overclock→超频演算）；PGR_MISSING_CHECK +12 条只报不改体检；entities_part2.py 追加 Entity 4 条
#     （涅缇娅/布偶熊/蒲牢/七实，pgr-en，仅作 KB 元数据、不带 variants 与 ctx）。
#   门禁：1784 cue；序号/时间轴/参考行/空行 0 差异（逐块逐行断言）；CRLF 8919 / 无 BOM / 末尾单 CRLF；
#     重建 engine/subtitle_calib_merged.py 并同步仓库根同名副本（两份 SHA256 一致）；--mode pgr-en 复跑二次校准成品
#     0 处改动（逐字节一致）。
# 2026-12-26 《I Thought All Gacha Games Were the Same... I Was Wrong》二校（3590 cue，英上中下）
#   片源：上一轮一校 …_calibrated.srt（3590 cue / 17949 行，每 cue 4 行：序号/时间轴/英文/中文，
#   UTF-8 无 BOM、CRLF，末尾单 CRLF）；按原神 1–491 / 白银之城 492–1298 / 星穹铁道 1299–2020 /
#   绝区零 2021–2526 / 终末地 2527–3137 / 鸣潮 3138–3590 分段复核，以六款游戏官方简中版本逐句核查
#   名词漏校、漏译与上下文，净改 64 条中文行；序号/时间轴/英文参考行/空行 0 差异，--gachasame 复跑逐字节一致。
#   官方依据：原神官方名（西风骑士团/侦察骑士、爆弹玩偶、天理的维系者、神之眼、丘丘人、深渊法师）；
#     白银之城 BWIKI 角色页（侦探、梭闪、菲斯、阿芙、红蔷薇、厄什栗、蓝舌；城市名白银城；飞艇永恒号）；
#     星穹铁道官方名（姬子、三月七、丹恒、黑塔、银狼、卡芙卡、末日兽、托帕与账账、镜流、玲可）；
#     绝区零官方名（哲、铃、法厄同、邦布、音擎、空洞、以骸、独家频段、S级信号、11号、乔普）；
#     终末地 PRTS/萌娘百科/BWIKI（终末地工业、管理员、佩丽卡、陈千语、狼卫、安德烈、菲奥娜、
#       协议源石/协议核心、零号委托、监督、危机处理小组、锚点坠落、天使、裂地者、联盟工团 U.W.S.T.、
#       集成工业系统 AIC、四号谷地/枢纽区）；
#     鸣潮官方名（漂泊者、今汐、折枝、白芷、华胥研究院、攀花饭馆、今州、令尹、岁主、无音区、残象、
#       声骸、无冠者、糖珍珠、授任大典、天空海、残响）。
#   本片关键修正（64 条）：游戏名统一书名号（#64/#121《塞尔达传说》、#473/#760/#894/#1289/#1303/#1322/#1517/#1661/#2004/#2540《原神》、
#     #491《罗布乐思》、#653/#1518/#1664/#1665《白银之城》、#1526《崩坏：星穹铁道》、#875《侠盗猎车手 V》、
#     #2587《绝区零》）；#385 爆炸玩偶→爆弹玩偶；#524-525 Vins→文斯家族；#1024 Sylvarum→白银城；
#     #1273 苏珊→梭闪；#1279 Phase→菲斯；#1478/#1530 Riko→里科；#1498/#1625/#1985 三月→三月七；
#     #1757 Jing→镜流；#1984 Lux→玲可；#2377 Minverse→明弗斯（音译）；#2427 独家频道→独家频段；#2460 智者→哲；
#     #2496 Chopi→乔普；#2769/#2984 CEO→首席执行官；#2781/#2792 协议核心→协议源石；#2793 终极进化→终极形态；
#     #2798-2799 第零号指令→零号委托；#2913 特殊升级员，陈→终末地干员陈千语，前来报到；#2949/#2981 主管→监督；
#     #2959/#2961 锚落→锚点坠落；#2965 枢纽基地→枢纽区基地；#2971 锚落→天使；#2982 终末地危机小组→危机处理小组；
#     #3016-3017 塔洛斯二号→塔卫二工人；#3053 枯萎病→侵蚀；#3054/#3056 UWW→联盟工团；#3057 WST→工团的人；
#     #3099 AIC工厂→集成工业系统工厂；#3171/#3224 以太海→天空海；#3188 任命仪式→授任大典；#3295/#3300 回响→残响。
#   保留未改：#168 侦察骑士（前句已有西风骑士团，Outrider 官方侦察骑士）；#2141-2142 以太（Aether，跨行正确）；
#     #2643-2644 Scout/Ace/Outcast/Whitesmith 为《明日方舟》精英干员官方代号（保留拉丁）；#2609/#2656 RC 为专名缩写，保留。
#   脚本固化：modes.py 新增 GACHA_SAME_INFO/GACHA_SAME_OVERRIDES_SRC、MODE_REGISTRY["gachasame"]
#     （bilingual + term/ctx/exclude/word_map/override:bi/override_nocjk）、_NO_SIMPLE_FLAG、_RERUN["gachasame"]
#     及三张映射表；cli.py 导入 GACHA_SAME_* 并登记 --gachasame 模式名；侧车
#     data/calib_sidecars/gachasame_3590_bi_override.tsv（3590 条：普通单行式中文；12 条英文修正「中文\n英文」；
#     #463/#1790/#1804/#2060/#2377/#3169 无中文行块「英文\n中文」）。
#   门禁：3590 cue；序号/时间轴/英文参考行/空行 0 差异；CRLF 无 BOM、末尾单 CRLF；重建 engine/subtitle_calib_merged.py
#     并同步仓库根同名副本（两份 SHA256 一致）；--gachasame 复跑与 _calibrated_v2.srt 逐字节一致。
# 2026-12-26 明日方舟《Vtuber first impressions of Arknights character designs and making a tier list》首期 二校/三校（2559 cue，中上英下）
#   片源：【一校】…srt（2559 cue / 12794 行，每 cue 4 行：序号/时间轴/中文/英文，UTF-8 无 BOM、CRLF；英文为自动字幕 rolling 去重后）；
#   按 320 cue 分 8 段通读（data/tmp/vt_tierlist2/c2_01..08.txt），以《明日方舟》官方简中版本（PRTS 干员页/干员一览/泰拉词库）逐句复核
#   名词漏校、漏译与 ASR 误译，净改 21 条中文行；序号/时间轴/英文参考行/空行 0 差异，--akvtuber1 复跑终稿逐字节一致。
#   官方依据：PRTS 干员页（酸糖=Liberi 黎博利、安德切尔 Adnachiel、空弦本名席德佳/兰登修道院、灰毫=红松骑士团、深律=双塔宫廷礼仪官、
#     风笛=维多利亚皇家近卫学校、贝洛内家族、水灯心本名布莉吉/游牧民、协律=托妮娅·克朗、魔王 Civilight Eterna=特蕾西娅/卡兹戴尔移动城市的建立者、
#     杏仁=Almond、谬因、阿兰娜、蚀清=Corroserum）；行动预备组A4。
#   本片关键修正（21 条）：#55 阿→安德切尔（Oc=Adnachiel ASR）；#137 "Berry"→“黎博利”（race is Liberi）；#34/#42/#44 12F 性别 hers→他的；
#     #299 微风→Vian（微风=Breeze，无官方对应的 ASR 人名保留拉丁）；#491/#1648 预备干员(A4)小队→行动预备组(A4)；#594 希尔德加德→席德佳；
#     #763 夜总会成员→红松骑士团成员（nightclub=knights club ASR）；#926 皇家卫队学院→皇家近卫学校；#957 礼宾官→礼仪官；
#     #1096 教父→家主（贝洛内家族）；#1434-1436 Nomad/流浪部落→游牧民/游牧部族（水灯心 PRTS 原文）；#1995-1996 Civilight Eterna→魔王；
#     #2001 游牧城市→移动城市；#2/#137 直引号→全角引号；#47 也不太大→也不太。
#   脚本固化：modes.py 新增 AK_VTUBER1_INFO/AK_VTUBER1_OVERRIDES_SRC、MODE_REGISTRY["ak-vtuber1"]（bilingual + term/ctx/exclude/word_map/
#     override:bi/override_nocjk）、_NO_SIMPLE_FLAG、_RERUN["akvtuber1"]（zh_first=True）及三张映射表；cli.py 导入 AK_VTUBER1_* 并登记
#     --akvtuber1 模式名；ark.py AK_TERMS +9（希尔德加德→席德佳、巴格派普→风笛、克莱门蒂亚/克莱门蒂娅→克莱门莎、卡兹德尔→卡兹戴尔、
#     贝隆家族→贝洛内家族、游牧城市→移动城市、皇家卫队学院→皇家近卫学校、预备作战小组A4→行动预备组A4），AK_CONTEXT +17 条英文锚定
#     （Oc→安德切尔、berry→黎博利、Hildegard→席德佳、Lando→兰登、nightclub→红松骑士团成员、Protocol officer→礼仪官、Bellone/Bellin→贝洛内、
#     Brigid/Brigitte→水灯心、Nomad→游牧民、Reserve Op Team→行动预备组、Civilight/Eterna→魔王、nomadic→移动城市、Vian→维安·莫尔→Vian、
#     Click→卡达），AK_MISSING_CHECK +9 条只报不改体检；侧车 data/calib_sidecars/ak_vtuber_2559_override.tsv（2559 条）。
#     ⚠ 与既有 ak-vtuber（2716 cue，另一期，目录带「 P」后缀，侧车 ak_vtuber_tier_2716_override.tsv）为两份不同片源，常量/侧车互不复用。
#   门禁：2559 cue；序号/时间轴/英文参考行/空行 0 差异；CRLF 无 BOM、末尾单 CRLF；重建 engine/subtitle_calib_merged.py 并同步
#     仓库根同名副本（两份 SHA256 一致）；--akvtuber1 复跑与【二校】终稿逐字节一致。
# 2026-12-26 战双《RANKING IF I COULD SURVIVE PUNISHING GRAY RAVEN ULTIMATES》三校（885 cue，中上英下）
#   片源：【二校】…srt（885 cue / 4424 行，每 cue 4 行，UTF-8 无 BOM、CRLF，末尾单 CRLF）。885 cue 全文通读 +
#   谷歌→一校→二校跨版本对照 + 关键画面抽帧核对官方英文名，以《战双帕弥什》官方中文逐句核查名词漏校与漏译，
#   净改 16 条中文行；序号/时间轴/英文参考行/空行 0 差异（verify OK），--mode pgr-en 复跑【三校】0 处改动
#   （逐字节一致）；二校复跑自动改 8 处（#17/#84/#91/#139/#364/#464/#720/#787），其余 8 处
#   （#106/#275/#417/#495/#558/#865/#866/#874）为纯拉丁残片行/日文行/跨 cue 顺句，引擎不识别为中文行，保留人工终稿。
#   官方依据：战双官网角色索引 pns.kurogame.com/role（Qu: Pavo=曲·雀翎、Vera: Garnet=薇拉·绯耀、Liv: Eclipse=丽芙·蚀暗）；
#     画面叠字：#139 04:03「Liv: Eclipse (B) Physical Support」、#364 18:39「Qu: Pavo (S) Physical Vanguard」、
#     #464 24:16「Vera: Garnet (S) Lightning Tank」、#787 59:25「Kurumi Tokisaki (S) Dark Attacker」；
#     PGR 官方皮肤叫「涂装」（#84）；ZZZ=《绝区零》（#17）。
#   本片关键修正（16 条）：#17 ZZZ→《绝区零》；#84 皮肤→涂装；#91 靠运气→靠 Dumb Luck（频道名 DUMB LUCK，
#     保留拉丁，#811 已正确）；#106 e ultimate→系列”，（#105-107 断行归位）；#139 实时物理支援→丽芙·蚀暗，物理辅助
#     （Liv 被 ASR 听成 Live）；#275 I.→我——；#364 玉女王→曲·雀翎（jade queen 是主播戏称）；#417 安らかに眠れ。→
#     安息吧。（中文位误留日文原句，参考行不动）；#464 Garnet 之类的→薇拉·绯耀之类的（残留拉丁）；
#     #495 inc iner ate→反复烧成了灰，；#558 Bru h.→兄弟。；#720 维拉→薇拉（同片人名统一，前文均作薇拉）；
#     #787 Karumi→狂三（Kurumi=时崎狂三）；#865/#866 Honkai Impact 3→《崩坏3》（拆行重复「《崩坏》/《崩坏3》」顺句）；
#     #874 f into→投影进。保留未改：#224 蓝宝石、#383-384 EP/BOSS、#590 王者之剑、#856 BPR、#720 her finance 等。
#   脚本固化：ark.py PGR_EN_TERMS +3（ZZZ→《绝区零》、Karumi Tokisaki→时崎狂三、Karumi→狂三）；
#     PGR_EN_CONTEXT +11 条英文参考行锚定（Live physical support→丽芙·蚀暗，物理辅助、jade queen→曲·雀翎、
#     Garn et→薇拉·绯耀之类的、dumb luck→靠 Dumb Luck、E ultimate→系列”、^I\\.$→我——、inc iner ate→反复烧成了灰，、
#     Bru h→兄弟。、f into→投影进、安らかに眠れ。→安息吧。（#417 日文行回正）、Vera+维拉→薇拉）；
#     PGR_MISSING_CHECK +7 条只报不改体检（Liv/Eclipse→丽芙·蚀暗、Pavo→雀翎、(?<!Vera )Garn et→绯耀、
#     Karumi→狂三、dumb luck→Dumb Luck、ZZZ→绝区零、Honkai Impact→崩坏3）；
#     entities_part2.py 追加 Entity 3 条（pgr-en：蚀暗/Liv: Eclipse、雀翎/Qu: Pavo、绯耀/Vera: Garnet，含官方依据与
#     禁裸键说明；不加裸 Liv 锚点以免重演前片误伤）。未新增独立 mode/侧车（沿用 --mode pgr-en 复跑）。
#   门禁：885 cue；序号/时间轴/英文参考行/空行 0 差异；CRLF 无 BOM、末尾单 CRLF；重建 engine/subtitle_calib_merged.py
#     并同步仓库根同名副本（两份 SHA256 一致）。
# 2026-12-26 明日方舟 危机合约 #5「涤墨作战」620分 韩语实况（891 cue，【二校】→【三校】）
#   片源：【二校】…srt（891 cue，890 双语块 + #876 单行日文 + #891 尾部换行块；UTF-8 无 BOM、CRLF）。
#   三校以官方简中版本（PRTS 干员语音/危机合约涤墨作战指标与地图页）逐句复核名词漏校、漏译与 ASR 误译，
#   净改 192 条中文行；序号/时间轴/韩语或日文参考行/空行 0 差异，CRLF/无 BOM 原样。
#   关键修正：百波/百帕→风笛、赛菈/赛拉→琴柳、斯鲁特→史尔特尔、娜兰蒂亚→娜仁图亚、特拉戈迪亚→酒神、
#     怪物→Mon3tr、石头→活字印章、国王→望、零式/佩罗斯油罐→零号油罐、丧失合约→缺失指标、
#     无法放置→不可部署、共享→分享、工程系→工程部、格子→地块；可露希尔/忍冬/斩业星熊/维什戴尔/
#     圣聆初雪/酒神/黍/阿斯卡纶/风笛/琴柳等官方台词按语音回正；#876 うん。→ 嗯。
#   固化：AK_CC5_INFO/AK_CC5_OVERRIDES_SRC + MODE_REGISTRY["ak-cc5"]（first_zh，layers 含 override:bi/
#     override_nocjk/override_single）+ _NO_SIMPLE_FLAG + _RERUN["akcc5"] + 三张映射表 + cli.py 登记
#     --akcc5 模式名；engine.py 新增 override_single 单文本行侧车覆盖；侧车 ak_cc5_891_override.tsv（891 条）。
#   门禁：891 cue；timestamp/reference/行数 0 差异；--akcc5 复跑与【三校】逐字节一致。
# 2026-12-26 鸣潮 4.0 主线第 2 部分 Reaction《I CRIED... REALLY HARD | Wuthering Waves 4.0 Main Story Quest Part 2 REACTION》三校（3751 cue，中上英下）
#   片源：【二校】…srt（3751 cue / 18754 行，UTF-8 无 BOM、CRLF）。按 250 cue 分 16 段通读再合并，以官方中文逐句核查
#   名词漏校/漏译/重复译句，净改 81 条中文行；序号/时间轴/英文参考行/空行 0 差异（verify OK），
#   --wuwa40cried 复跑与本终稿逐字节一致。仅改中文行，结构/编码/换行零改动。
#   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045：无法地带/大盐瑚泉/穹泉山底/
#     沙中海渊/沉落海/荒弃平原/锈骨的挽歌/灰岭能源/旧伊甸/水牛岩/淘金客/隧铠「先锋者」）；瑝览类书官方剧情文本
#     （普罗维亚/普罗梅斯坩埚/嗜血症/鹰派·鸽派/浮士德拍卖行/法尔科/阿德米托炮/瑝珑/捕梦者/梦魇残象/共鸣拷贝）。
#   本片关键修正（81 条）：#7/#13/#66 法外之地→无法地带；#219/#227/#614/#619/#632/#647 零点→原爆点；
#     #204/#269/#279/#283/#446/#1145 鹰队→鹰派、#1144/#1465 白鸽→鸽派、#2995 浩克派系→鹰派；
#     #296 弘公→瑝珑；#342/#348/#421 捕梦人→捕梦者；#494/#528/#546/#2508 嗜血综合征→嗜血症；
#     #339/#340/#356/#1958/#1967/#1982/#2002/#2082/#2320/#2322/#2341/#2565/#2581 法洛尔/瓦尔科尔→法尔科；
#     #362/#507/#526/#535/#555/#1878/#1963/#2122/#2465 普罗米厄熔炉→普罗梅斯坩埚（另 #362/#1878/#1963 熔炉→坩埚）；
#     #512-513/#1536/#1807/#1826/#1830/#1880/#1895/#1900/#1933/#1982/#2171/#2339/#2371 普罗文塔斯→普罗维亚；
#     #1057/#1847/#1857 FA拍卖行/福斯拍卖行→浮士德拍卖行；#1703/#1710 Nightmare 残象→梦魇残象；
#     #1730 复印机→共鸣拷贝；#2914 阿德米特大炮→阿德米托炮；#1552 无法无天区→无法地带；
#     漏译补齐 #502 Books→书、#2091 Astridge Energy and Harmway Medicine→灰岭能源和哈莫威医疗中心、
#     #2121 Preventis→普罗维亚、#2142 myself→。、#3468/#3469/#3479 Kitty→猫咪；重复译句清理 #1197/#2053/#2374-2376。
#   脚本固化：modes.py 新增 WW40CRIED_INFO/WW40CRIED_OVERRIDES_SRC、MODE_REGISTRY["wuwa-40cried"]（bi 同版式，
#     layers 含 override:bi/override_nocjk）、_NO_SIMPLE_FLAG、_RERUN["wuwa40cried"]（zh_first=True）及三张映射表；
#     cli.py 导入 WW40CRIED_* 并登记 --wuwa40cried 模式名；bilingual.py BILINGUAL_TERMS +7（弘公→瑝珑、捕梦人→捕梦者、
#     嗜血综合征→嗜血症、法洛尔/瓦尔科尔→法尔科、阿德米特大炮→阿德米托炮、Nightmare 残象→梦魇残象），
#     CONTEXT_MAP +9 英文锚定（ground zero / lawless zone / hawks / doves / Hulk faction / FA Auction /
#     Foss·False·Faust / Nightmare TD·Tacit / copier→共鸣拷贝；零点/法外之地/鹰队/白鸽 禁裸键），
#     WUWA_MISSING_CHECK +12 条 4.0 专名体检（只报不改）；侧车 data/calib_sidecars/ww40_cried_bi_override.tsv（3751 条）。
#     ⚠ 普罗文塔斯/普罗米厄熔炉 与旧片（4.0 changes/here/main2 等）共识冲突：共享表未改旧词，本片按官方改判，
#     --wuwa40cried 默认侧车即终稿；后续如需统一全站口径再单独评审。
# 2026-12-26 鸣潮 4.0《WUTHERING WAVES 4.0 IS HERE! YEE-HAW!!》reaction 三校（3244 cue，中上英下）
#   片源：【二校】…srt（3244 cue / 16220 行，UTF-8 无 BOM、CRLF）。按分段逐句复核再合并，
#   对照官方中文核查名词漏校与漏译，净改 100 条中文行；序号/时间轴/英文参考行/空行 0 差异（verify OK），
#   --wuwa40yehaw 复跑与本终稿逐字节一致。仅改中文行，结构/编码/换行零改动。
#   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045，英文页 6037）；
#     3.1 官方页 news/detail/4211（罗伊冰原·冰原运输港）。
#   本片关键修正（100 条）：#222/#508/#517/#522/#567/#1087/#1855/#2230/#3124 普雷万蒂斯/普雷万提斯→普罗文塔斯；
#     #1087/#1763/#2974/#3002/#3037/#3043/#3056 逆黑石/反相黑石→逆相黑石；#1754/#1820/#1831 黑石→逆相黑石（tantalum/Tacitite 裸译漏校）；#1152-1153 等全片 拉拉贝尔/劳拉·贝尔→拉比卢；
#     #584 科林奇→柯林奇；#2136 科林联合→柯林奇联合；#2137 哈纳威→哈莫威；#2138 制药→医疗中心；
#     #825 萨托里乌斯→沙多里斯；#1984/#2475/#2487/#2521/#2615 无法无天区→无法地带（含 #2551-2552 断行）；
#     #3107/#3109/#3114/#3125 洛什密斯→洛施密特；#2151 壳币→贝币；#2154 芒州→梦州；#1291 拱泉水道→穹泉水道；
#     #1492 侍从菲比→见习教士菲比；#3110 联邦诸城→联邦城；#2954 安娜斯塔→安娜；
#     #906/#907/#922 MuMu 灼热潘趣→哞哞灼热潘趣酒；#11-12 霜地/转运站→冰原/运输港（冰原运输港）；
#     #1378 歼灭模式→爆裂模式（Annihilation Mode）；#698 Puls→抽卡好运；#241/#1656/#2967 漏译补齐；
#     #553/#554/#1325/#1628/#2404 波线→飞讯（Waveline/Raiseline）。
#   脚本固化：modes.py 新增 WW40YEHAW_INFO/WW40YEHAW_OVERRIDES_SRC、MODE_REGISTRY["wuwa-40yehaw"]（bi 同版式，
#     layers 含 override:bi/override_nocjk）、_NO_SIMPLE_FLAG、_RERUN["wuwa40yehaw"]（zh_first=True）及三张映射表；
#     cli.py 导入 WW40YEHAW_* 并登记 --wuwa40yehaw 模式说明；bilingual.py BILINGUAL_TERMS +14 条整串唯一错形
#     （普雷万蒂斯/普雷万提斯→普罗文塔斯、拉拉贝尔→拉比卢、科林奇/科林联合→柯林奇（联合）、哈纳威→哈莫威、
#     萨托里乌斯→沙多里斯、无法无天区→无法地带、洛什密斯→洛施密特、拱泉水道→穹泉水道、侍从菲比→见习教士菲比、
#     逆黑石/反相黑石→逆相黑石、MuMu 灼热潘趣→哞哞灼热潘趣酒），
#     CONTEXT_MAP +8 条英文锚定（Anasta→安娜、shell credits→贝币、Mangzhou→梦州、federated cities→联邦城、
#     Lara/Lora/Laura Bell→劳拉·贝尔→拉比卢、MuMu→哞哞、Waveline/Raiseline→波线→飞讯、tantalum/tacitite→黑石→逆相黑石），
#     WUWA_MISSING_CHECK +16 条 4.0 专名体检（只报不改）；侧车 data/calib_sidecars/ww40_yehaw_bi_override.tsv（3244 条）。
# 2026-12-26 终末地 2.0 前瞻问答 reaction《A Bigger, Unfiltered Pre-2.0 Q&A Discussion | Arknights: Endfield》三校（1985 cue，中上英下）
#   片源：【二校】…srt（1985 cue，CRLF 无 BOM，每 cue 4 行）。按 150 cue 分 14 段通读再合并，以官方中文逐句核查
#   名词漏校与漏译，净改 237 条中文行；序号/时间轴/英文参考行/空行 0 差异，--endoqa 复跑与终稿逐字节一致。
#   官方依据：终末地干员名录（骏卫/黎风/别礼/艾尔黛拉/余烬/小刻/洛茜/诀/汤汤/梨诺/明河/祀/提弗洛斯/华法琳/梅斯/南奇/
#     米米诺/弭弗/卡契尔/秋栗/狼卫/M3）、影拓丰碑/战争回响/破碎协议/暗影协议/密境行者/地理寻图/四号谷地/武陵/罗德岛、
#     《明日方舟》卫戍协议/集成战略/生息演算/危机合约/《无限大》/《崩坏：星穹铁道》。
#   本片关键修正（237 条）：名词漏校 Pugranishnake/Pogranishnake/Pugardishnake→骏卫、Leang→黎风、Last→别礼、
#     Adelia/阿黛莉亚→艾尔黛拉、K/Kay/Kie/Kylie/Karie/Kari's→小刻、Lo→梨诺、Rossy→洛茜、Tiff/Tifas→提弗洛斯、
#     Arjent Flow→明河、S→祀、Wolf Guard→狼卫、Arcane→诀、Tang→汤汤、Warfraine/Warren/Warin/沃伦/沃弗雷恩→华法琳、
#     Namchi/Namtch→南奇、Maze/梅兹→梅斯、Mimino/米莫→米米诺、Mi Fu/米芙→弭弗、Aurori→秋栗、Catcher→卡契尔、
#     Widi→温蒂、Aken/阿肯→陈、卡米尔→卡缪、罗登→罗丹、奈法尔→聂菲斯、Ooling→武陵、第四谷/Valor→四号谷地、
#     ANO→《无限大》、HSR→《崩坏：星穹铁道》、重聚者→再旅者、Umbra Monument/Umbreel→影拓丰碑、
#     Triglous/Trigos/Triglo→三位一体、GeoGesser→地理寻图、AK 里的要塞→《明日方舟》里的卫戍协议；
#     重复/错位块重排去重（中文行数结构不变）：#679-688 镀层奖章/影拓丰碑、#829-890 AIC 回答（剔除重复错位段）、
#     #1785-1824 再办活动/科隆游戏展（整段超前 2-3 cue 且 #1819-1820 与 #1821-1822 重复）；#1059-1060 跨行断词
#     Arjent/Flow 归并；#13 CC→内容创作者、#615 QL→QoL；保留未改：Shield/Kill/TM/Mexophone/bug/Ash K/K/M 直播/CF。
#   脚本固化：modes.py 新增 ENDO_QA_INFO/ENDO_QA_OVERRIDES_SRC、MODE_REGISTRY["endo-qa"]（first_zh，layers 含
#     term/ctx/override:bi/override_nocjk）、_RERUN["endoqa"]（--endoqa 一键重跑）及 _MODE_TERM_TABLE/_MODE_CTX_TABLE/
#     _MODE_NAMES 三视图；cli.py 登记 --mode 说明；endfield.py ENDFIELD_BI_TERMS 回灌 2.0 已确认错形/别名 +50 条
#     （含更正旧表「密境行者→秘境行者」反写 bug：官方名＝密境行者，现为 秘境行者→密境行者）、
#     ENDFIELD_BI_CONTEXT 增 12 条英文锚定（Stronghold→卫戍协议、AK 里的→《明日方舟》里的、Warren/Warin/Warfraine/
#     Warframe→华法琳、Aken/Ch'en→陈、Valor/Valley 4→四号谷地、Last→别礼、Leang→黎风、Tang→汤汤）；
#     裸键冲突闸门拦截 Leang/Tang（切碎 Leangu/Tanging），故二者只走英文锚定；单字母短词 K/S/Lo 只走逐 cue 侧车。
#     侧车 data/calib_sidecars/endo_qa_1985_override.tsv（1985 条，单行式中文终稿）。
# 2026-12-26 鸣潮 4.0《HERE WE GO! WUTHERING WAVES 4.0 IS HERE》reaction 三校（1645 cue，中上英下）
#   片源：【二校】…srt（1645 cue / 8225 行，UTF-8 无 BOM、CRLF）。按 150 cue 分 11 段逐句复核再合并，
#   对照官方中文核查名词漏校与漏译，净改 49 条中文行；序号/时间轴/英文参考行/空行 0 差异（verify OK），
#   --wuwa40here 复跑与本终稿逐字节一致。仅改中文行，结构/编码/换行零改动。
#   官方依据：4.0「归于暮乡的旧痂」版本内容说明（mc.kurogames.com/main/news/detail/6045，英文页 6037）；
#     3.1「赠予雪中的你」官方页 news/detail/4211（罗伊冰原·冰原运输港）；4.0 活动「铠影跃升」。
#   本片关键修正（49 条）：#142/#248/#265/#267 内鬼→骗子（larer=liar，回退二校回归）；
#     #186 旅程日志→漂泊行迹（Journey Log）；#200 尘埃之外的喧嚣→风沙尽处的喧嚣；#240 霜地中转港→冰原运输港；
#     #313 谢谢突袭→谢谢你送我（thank you for the ride）；#349 灰岭动力→灰岭-普罗梅斯动力（Ashridge-Promith Dynamics）；
#     #444-449 断行归位（拒绝向新联邦政府和企业屈服的人来到布法罗山脉，追寻自由和机会的呼唤）；
#     #498 拉区→无法地带（La Zone）；#650/#710/#711/#718/#1047 机甲/隧者→隧铠（Strider）；
#     #747/#768/#772/#775/#776/#797/#803 克罗莫斯/应许→普罗米厄（熔炉）（Promeus/Chromos/Promth/Prom Crucible）；
#     #857/#1359 Weline→飞讯；#862/#1133 洛瑟菈→露希尔（Lucilla 4.0，非 3.x 洛瑟菈）；#881 Kynch→柯林奇；
#     #940/#1089/#1090/#1221/#1560 歼灭模式→爆裂模式（Annihilation Mode）；#1009 机甲战衣 Prime→「铠影跃升」；
#     #1017/#1019 心月狐→格洛尔（gloer 音译，无官中）；#1069 Airphere→空泡工具、#1071 空气囊→空泡；
#     #1109/#1116/#1143 隧者脱离→隧铠已解除；#1149 小古鲁斯→小沧龙（Guorus）；#1252 补译「一部 iPhone 18。」；
#     #1517 wa→哇。保留未改：Chase/Kadian/Binhard/Kai Kitan/BUMP OF CHICKEN 无可靠官中；#315、#1428 为 ASR 残片。
#   脚本固化：modes.py 新增 WW40HERE_INFO/WW40HERE_OVERRIDES_SRC、MODE_REGISTRY["wuwa-40here"]（bi 同版式，
#     layers 含 override:bi/override_nocjk）、_NO_SIMPLE_FLAG、_RERUN["wuwa40here"]（zh_first=True）及三张映射表；
#     cli.py 导入 WW40HERE_* 并登记 --wuwa40here 模式说明；bilingual.py BILINGUAL_TERMS +11 条整串唯一错形
#     （克罗莫斯/克罗默斯→普罗米厄、应许熔炉→普罗米厄熔炉、歼灭模式→爆裂模式、Airphere→空泡、小古鲁斯→小沧龙、
#     霜地中转港→冰原运输港、机甲战衣 Prime→「铠影跃升」、Weline→飞讯、Kynch→柯林奇、谢谢突袭→谢谢你送我）、
#     CONTEXT_MAP +17 条英文锚定（Journey Log→漂泊行迹、La Zone→无法地带、Annihilation Mode→爆裂模式、
#     air pocket→空泡、Mechsuit Prime→「铠影跃升」、mech suit/Strider→隧铠、隧者脱离→隧铠已解除、equip strid→隧铠、
#     Promeus/Chromos→普罗米厄、Promise/Promth→普罗米厄、Prom Crucible→普罗米厄熔炉、Astridge Dynamics→灰岭-普罗梅斯动力、
#     Frostlands Transit Port→冰原运输港、include/pick Lucilla→露希尔、larer→骗子、gloer→格洛尔）、
#     WUWA_MISSING_CHECK +12 条 4.0 专名体检（只报不改）；侧车 data/calib_sidecars/ww40_here_bi_override.tsv（1645 条）。
# 2026-12-26 《PGR Just Raised the Bar for Older Gacha Games》三校（Glaivekiyo，397 cue，中上英下）
#   片源：【二校】…srt（397 cue / 1984 行，CRLF 无 BOM，末尾单 CRLF）。按 1-100/101-200/201-300/301-397
#   分 4 段处理再合并，逐句对照官方中文复核后净改 37 条中文行；序号/时间轴/英文参考行/空行 0 差异（verify OK）。
#   官方依据：库洛《战双帕弥什》七周年版本「愿你生于明日」更新公告（biligame，2026-12-17；七周年 LIVE
#     2026-11-22）、TapTap 7 周年前瞻速览、库街区/官方微博角色页、Google Play 官方英文更新条目逐项对齐。
#   本片关键修正（37 条）：#43 愿明日降临→《愿你生于明日》；#117-119 漏译/存疑整句重译；
#     #146 薇拉·加内特→薇拉·灼惘（Vera: Geiravor，英文 ASR 误听 Vera Garnet）；#153 艾特尼昂→神威·不落日
#     （Aeturnion→Aeternion）；#188-191 七周年奖励整段（主界面场景/头像/记忆与收藏品/比安卡·晖暮 泛用式·终 异色涂装）；
#     #194 授格者→独域机体（uniframe）；#196 动态→动态的；#223-229 卡俄斯 空属性·源质型·紊乱 机制整段
#     （Nihil 裸拉丁 / 起源者→空属性·源质型角色 / 瓦解→紊乱 / 歼灭型→湮灭型 / 空属性「角色」）；#233 李→里（Lee）；
#     #259 模因污染→污染模因；#276-277 万物奥德赛→《众生巡礼》（Odyssey of All Beings）；
#     #282-284 FOS 学院→法奥斯学院、露西亚·逆冕、剑之倒影→《拭剑问尘》；
#     #302-303 瓦伦丁·安魂→海伦汀·安魂、硬核服务→《硬核侍礼》；#317-324 超链协阵/星间飞驰（Stella→Stellar Rush）/
#     绯夜铸色时（Route→Wrought in Crimson）；#354 Jettavee→洁塔薇；#358 米里亚姆→蜜莉恩；
#     #373 归乡航程→《长路归航》；#396 Glaive Keo→Glaivekiyo。PGR/Glaivekiyo 拉丁等 16 处保留（audit 扫1 白名单）。
#   脚本固化：entities_part2 末尾新增 23 条 pgren Entity（愿你生于明日/众生巡礼/拭剑问尘/硬核侍礼/长路归航/
#     星间飞驰/超链协阵/绯夜铸色时/洁塔薇/蜜莉恩/不落日/灼惘/晖暮/逆冕/海伦汀/法奥斯学院/污染模因/紊乱/
#     湮灭型/独域机体/异色涂装/里/Glaivekiyo），空属性 Entity 加 variants=("Nihil",)；ark.py
#     PGR_EN_CONTEXT 追加七周年英文锚定（Nihil originator→空属性·源质型角色 必须先于 originator→源质，
#     其后 3 条收 Nihil→空属性遗留的中英混排空格；disruption→瓦解→紊乱 / annihilator(s)→歼灭型→湮灭型 /
#     uniframe(s)→授格者→独域机体 / memetic contamination→模因污染→污染模因 /
#     alternate coding→替换涂装→异色涂装 / Vera (Garnet|Geiravor)→薇拉·加内特→薇拉·灼惘 /
#     Valentine|Helentine Lacrimosa→瓦伦丁→海伦汀）；PGR_EN_TERMS 的 Aeternion 目标由「不落日」补全为
#     「神威·不落日」，配套变体 Aeturnion/艾特尼昂/神威·艾特尼昂；
#     #191「替换涂装」、#194「授格者」、#283-284 Invert Crown、#336-337 Route in Crimson 的英文锚点
#     在邻条（跨 cue 断行），脚本不自动改、保留人工；另有 #117-119/#188-189/#196/#276/#317-318 属漏译顺句；
#     #233「李→里」的英文 or Liv or Lee 跨 cue 落在 #234，不做锚点（会误报丽芙），里 Entity 只登记不设 en；
#     PGR_MISSING_CHECK 的 Pyroath 规则补 Pyreus/Pyreths/Pyroth 变体，
#     并新增 25 条七周年名录体检（Nihil/originator/disruption/annihilator/uniframe/FOS/污染模因/
#     四涂装/三玩法/两版本/九角色）。通用中文词一律禁裸键（只英文锚定），跨作同位词只挂 pgren。
# 2026-12-25 《Music Composer Reacts - Thirteen Strikes at Midnight (Arknights)》三校（197 cue，中上英下）
#   片源：【二校】…srt（197 cue，CRLF 无 BOM）。逐句复核净改 146 条中文行；序号/时间轴/英文参考行/空行 0 差异。
#   官方依据：塞壬唱片 EP《午夜钟敲十三下》（Thirteen Strikes at Midnight，2026-12-02，PRTS）；
#     制作人员：歌手 ゆっち（牧野由依）、作词 そうちょう、作曲/编曲 永岛光（INSPION）、监制/制作人/母带 MSR Studio；
#     干员 Morpheus 官方简中=莫菲丝；Arknights=《明日方舟》；Everything Fantasy / Corey 保留拉丁原名；
#     歌词以 PRTS 官方英文歌词为底本回正（曲名官方中译《午夜钟敲十三下》）。
#   本片关键修正：#1-2/#140 方舟骑士→《明日方舟》；#7 午夜突击→《午夜钟敲十三下》、莫菲丝 EP；
#     #154-156 长岛中/尉尉/溯心→永岛光（INSPION）/ゆっち（牧野由依）/そうちょう；#168 莫菲斯→莫菲丝；
#     #170/#173 服务器口径→国服/国际服；#159-160 重复行修复；歌词段 #30-35/#79-82/#111-114/
#     #117-119/#124-133/#143-146 按官方英文歌词回正；#36-77/#84-107 混音/编曲术语与口播顺句。
#   固化：BILINGUAL_TERMS +1（方舟骑士→《明日方舟》）+ CONTEXT_MAP +8（Arknights/曲名/莫菲斯/署名三人/服务器口径，
#     均英文参考行锚定）+ AK_TERMS +1（莫菲斯→莫菲丝）+ AK_CONTEXT +6 + AKTHIRTEEN_INFO/AKTHIRTEEN_OVERRIDES_SRC
#     + _RERUN["akthirteen"]（--akthirteen 一键重跑，zh_first 固定首文本行为中文行）+ 197 条终稿侧车
#     data/calib_sidecars/ak_thirteen_strikes_197_override.tsv（单行式，只覆盖中文行，英文参考行零改动）。
#   门禁：197 cue；timestamp 0、reference 0、marker 0、逐 cue 行数 0 差异；CRLF/BOM 原样；
#     --akthirteen 复跑与【三校】人工终稿逐字节一致（SHA256 见回执）。
# 2026-12-24 《Vtuber first impressions of Arknights character designs and making a tier list》三校（2716 cue，中上英下）
#   片源：D:\\原片\\Vtuber first impressions of Arknights character designs and making a tier list P\\【二校】…srt（2716 cue，CRLF 无 BOM）。
#   分 14 段（每 200 cue）逐句复核后合并，净改 203 条中文行；序号/时间轴/英文参考行/空行 0 差异，CRLF/BOM 原样。
#   官方依据：PRTS 泰拉词库（炎国/卡西米尔/玻利瓦尔/乌萨斯/切尔诺伯格/萨米/阿撒兹勒/梅兰德基金会/行动预备组A1）；
#     PRTS 干员页官方中文名：戴菲恩/折光/黑键/隐德来希/送葬人/能天使/艾雅法拉/芬/远牙/食铁兽/守林人/炎客/焰尾/
#     燧石/亚叶/芙兰卡/霜华/嘉维尔/远山/歌蕾蒂娅/钩索师/格劳克斯/灵知/澄闪/聆音/小满/格拉尼/格雷伊/承曦格雷伊/
#     哈蒂娅/和弦/哈洛德/夜烟/暴雨/海蒂/赫拉格/行铃/芙蓉/炎熔/濯尘芙蓉/赫德雷/蜜莓/号角/双月/地灵/年/夕/
#     特蕾西娅/莫斯提马；《石纪元》《怪化猫》、三丽鸥美乐蒂；Doctor＝博士（玩家代号，非「医生」）。
#   本片关键修正：#41 戴菲恩、#95 折光、#320 夕、#469 莱塔尼亚、#460 黑键、#633 隐德来希、#822 送葬人、
#     #838 大耳狗、#871 能天使、#957 艾雅法拉、#972 美乐蒂、#1054 芬、#1237 食铁兽、#1352 《怪化猫》、#1403 守林人、
#     #1464 炎客、#1466 《石纪元》、#1495 焰尾、#1528 燧石、#1564 亚叶、#1585 芙兰卡、#1605 霜华、#1655 嘉维尔、
#     #1708 远山、#1717 萨米、#1727 歌蕾蒂娅、#1761 钩索师、#1792 灵知、#1821 澄闪、#1861 聆音、#1894 小满、
#     #1930 格拉尼、#2019 格雷伊、#2034 承曦格雷伊、#2067 乌萨斯、#2068 切尔诺伯格、#2108 和弦、#2142 哈洛德、
#     #2224→2232 夜烟等整段错位重写（#2195-2232 去重补译）、#2248 暴雨、#2273 海蒂、#2308 赫拉格、#2339 行铃、
#     #2363 芙蓉、#2382 炎熔、#2392 濯尘芙蓉、#2416 双月、#2544 赫德雷、#2604 蜜莓、#2637 号角；#1036/#1167/
#     #2347/#2599 日文/繁体行回正；#1259-1295 食铁兽段整段重写。
#   固化：AK_TERMS +9（特蕾西亚→特蕾西娅、莫斯提玛→莫斯提马、哈罗德→哈洛德、弗林特→燧石、富利涅茨→亚叶、
#     格拉迪娅→歌蕾蒂娅、博利瓦尔→玻利瓦尔、卡齐米日→卡西米尔、切尔诺博格→切尔诺伯格）+ AK_CONTEXT +50
#     （黄昏→夕、木槿花→芙蓉、熔岩→炎熔、神知→灵知、金色光辉→澄闪、恩典使者→聆音、绿色花苞→小满、
#     大地之灵→地灵、火焰使者→炎客、火焰尾巴→焰尾、钩子大师→钩索师、切尔诺贝利→切尔诺伯格、俄罗斯→乌萨斯、
#     《Dr. Stone》→《石纪元》、《Melody Like A Sheep》→美乐蒂、cinnamon roll→大耳狗、F Eater→食铁兽 等，均英文参考行锚定）
#     + 模式 ak-vtuber（AK_TERMS + AK_CONTEXT，bilingual 版式）+ _RERUN["akvtuber"]（--akvtuber 一键重跑）
#     + 2716 条终稿侧车 data/calib_sidecars/ak_vtuber_tier_2716_override.tsv + AK_VTUBER_INFO/AK_VTUBER_OVERRIDES_SRC。
#   门禁：2716 cue；timestamp 0、reference 0、marker 0、逐 cue 行数 0 差异；CRLF 无 BOM；
#     --akvtuber 复跑与【三校】人工终稿逐字节一致（SHA256 见回执）。
# 2026-12-24 《Music Composer Reacts - Grace | Lily (Wuthering Waves)》三校（145 cue，中上英下）
#   片源：【二校】…srt（145 cue，CRLF 无 BOM）。逐句复核净改 52 条中文行；序号/时间轴/英文参考行/空行 0 差异。
#   官方依据：《鸣潮》3.8 莉莉角色 EP《Lily Grace》（鸣潮先约电台，作词 Oil Li、演唱 Aurora Sky）网易云音乐官方中英歌词；
#     Wuthering Waves＝《鸣潮》、Lily＝莉莉（全名莉莉·格蕾丝）、Honkai: Star Rail＝《崩坏：星穹铁道》；
#     曲名官方保留拉丁原名《Lily Grace》（不音译「格蕾丝」）、Everything Fantasy / Corey 保留拉丁原名。
#   本片关键修正：#2 格蕾丝→《Lily Grace》；#7-9 咆哮之浪→《鸣潮》；歌词 ASR 误听按官中回正：
#     #40-46 distorted and lost / illusive home → 可我们已变得扭曲而迷惘 / 找到我们吧，让我们重归于家；
#     #50-52 Calm repose → 宁谧的安息，请你降临于此 / 拥抱所有疲惫的魂灵；
#     #53-57 → 在温暖的烛光海里 / 我们会漂流着穿过长夜 / 涤荡哀痛 / 弥合于一场馥郁的梦中；
#     #78-89 Foul, hurt … tender silhouettes → 污秽、疼痛 / 支离破碎的捕梦网 / 仍盼能捉住往日温柔剪影的遗存；
#     #97/#99 'Cause they said → 缘于有人曾如是言说：；#107-108 Now sleeps the child now the lily → 孩童睡熟了，百合也坠入梦乡；
#   其余：#34-36 标点归位、#47-48 语序、#63-64 更像这样、#66 另一件事、#69 补「嗯，」、#70-71 加一大堆混响、#74-77 空灵/一场梦、#124 变化。
#   固化：CONTEXT_MAP +3（咆哮之浪/咆哮之波→鸣潮、格蕾丝→《Lily Grace》，均英文参考行锚定）+ LILYGRACE_INFO
#     + LILYGRACE_OVERRIDES_SRC + _RERUN["lilygrace"]（--lilygrace 一键重跑）+ 145 条终稿侧车
#     data/calib_sidecars/ww_lily_grace_145_override.tsv（单行式，只覆盖中文行，英文参考行零改动）。
# 2026-12-24 《I Watched, Inside Wuthering Waves: How The Game Keeps Evolving》IGN 专访 reaction（227 cue，中上英下）三校
#   片源：D:\\原片\\I Watched, Inside Wuthering Waves How The Game Keeps Evolving.. [Reaction Highli\\【二校】…srt（227 cue，CRLF 无 BOM）。
#   分 #1-113 / #114-227 两段逐句复核后合并，净改 39 条中文行；序号/时间轴/参考行/空行 0 差异，CRLF/BOM 原样。
#   官方依据：库洛游戏《战场双马尾》（Twin Tails Battleground）；CEO 李松伦（Solon Lee）；黎那汐塔/隐海修会/莫塔里家族；
#     清宵（御剑/浮空/剑身）、溢彩画册（Overflowing Palette）；《赛博朋克：边缘行者》；TGA 玩家之声。
#   固化：BILINGUAL_TERMS +7（双尾战场→《战场双马尾》、李索安/Sol on Lee→李松伦、尼纳西塔→黎那汐塔、异彩化→溢彩画册、
#     T GA玩家之声→TGA玩家之声、3 D空间→3D空间）+ CONTEXT_MAP +7（GOAT 史上最佳 / 动作风格 / 浮空 / 剑身 / 隐海修会 /
#     充满诗意 / 而是→而不是）+ EXCLUDE 丹尼尔回滚补 hello 问候 + 模式 wuwa-ign + --wuwaign 一键重跑
#     + 227 条终稿侧车 data/calib_sidecars/wuwa_ign_inside_bi_override.tsv。
# 2026-12-24 《Music Composer Reacts - A Silent Heartbeat for You (Wuthering Waves 4.0)》三校（214 cue，中上英下）
#   片源：【二校】…srt（214 cue，CRLF 无 BOM）。逐句复核净改 82 条中文行；序号/时间轴/英文参考行/空行 0 差异。
#   官方依据：4.0 沙多里斯主题曲《予你无言的心跳》（A Silent Heartbeat for You，鸣潮先约电台/网易云官方歌词）；
#     新联邦篇 OST Vol.1《锈烬循路，旧邦以西》（Rustbound Trail, Westbound）；Wuthering Waves＝《鸣潮》；
#     Lily＝莉莉、Rover＝漂泊者；Wye Oak＝美国乐队原名（无官方中文译名，中文行保留拉丁原名）。
#   固化：BILINGUAL_TERMS +10（《咆哮波浪》→《鸣潮》、My Bring Waves→《鸣潮》、《Silent Heartbeat》→《予你无言的心跳》、
#     Rustbound→锈烬、怀·奥克→Wye Oak 等）+ CONTEXT_MAP +6（cold, hard bacon / if boys slip away / Blaze, words just do not come out right
#     等 ASR 误译歌词纠正）+ WUWA_MISSING_CHECK +3（予你无言的心跳 / 锈烬 / Wye Oak）+ 模式 wuwa-40heart
#     + --wuwa40heart 一键重跑 + 214 条终稿侧车 data/calib_sidecars/ww40_heart_bi_override.tsv。
# 2026-12-22 《FINISHING 1.2 AND STARTING 1.4 (For Real this time)》1.2/1.4/2.0 reaction（5608 cue，中上英下）二次校准
#   片源：D:\\原片\\FINISHING 1.2 AND STARTING 1.4 (For Real this time)\\【一校】…srt（5608 cue，CRLF 无 BOM）。
#   分 15 段逐句人工复核，净改 717 条中文行；序号/时间轴/英文参考行/空行 0 差异，CRLF/BOM 原样。
#   二校固化（ENDFIELD_TERMS / ENDFIELD_BI_TERMS / ENDFIELD_BI_CONTEXT / ENDFIELD_MISSING_CHECK 同步补入）：
#     界石坪→首墩（Marker Stone）、天师柱阵→天师桩阵列、息壤中枢→枢壤仪（Xiranite Nexus）、
#     侵蚀雾→侵蚀瘴（blight miasma）、侵蚀暗影→蚀影（blight shades）、光之暗影→白色蚀影（light shades）、
#     再构者/重构者→再旅者（Reconvener）、基金会→基石（Foundation）、甚大裂隙（very large rift）、
#     Wooling→武陵、Yingloom/Yinlong Pass→应龙关、Warfaren→华法琳、Ink Spirit 墨魂→墨魉。
# 2026-12-18 《I Tried Punishing Gray Raven for The First Time on the 7th Anniversary》（Kekvin，463s）纠错沉淀：
#   字幕：画面叠字 A nihil originator＝空属性·源质角色；ASR 把 nihil 听成 Nier，谷翻/二校误作「来自《尼尔》的创始者角色」；
#   Chaos 被直译「混沌」（官方=卡俄斯）。
#   回灌：PGR_EN_CONTEXT +4（Chaos→卡俄斯 / a Nihil→空属性的 / originator→源质）+ EN_ASR_SPLIT_FIXES（a Nier→a Nihil）+
#   pgr-en 自动识别 markers（惩罚灰乌鸦/惩罚灰鸦等机翻变体）+ PGR_MISSING_CHECK +3 + Entity（卡俄斯/空属性/源质）。
# 2026-12-18 《ARKNIGHTS: ENDFIELD CATCHING UP 1.2 (BLUEPRINTS/LEVELING)》终末地 1.2「春晓时」蓝图/等级 reaction（4177 cue，中上英下）
#   片源：D:\\原片\\ARKNIGHTS ENDFIELD CATCHING UP 1.2 (BLUEPRINTS LEVELING)\\…_zh.srt（CRLF 无 BOM；4177 cue / 20884 行）。
#   一校人工逐句 + 二校分块复核（#1–3360 / #3361–4177，再跑 audit/missing 复检），净改 736 条中文行（含 2 处纯拉丁残片归一）；
#   序号/时间轴/英文参考行/空行 0 差异（verify --allow-ref 通过），CRLF/BOM 原样，--mode endo-bi 复跑逐字节一致（幂等 0 改动）。
#   二校固化进脚本（ENDFIELD_BI_TERMS +113 / ENDFIELD_BI_CONTEXT +15 / ENDFIELD_MISSING_CHECK +27）：
#     · 角色/人名：Typhon·Typhoeus→提弗洛斯（终末地官方名，勿作本体「提丰」）、通通→汤汤、方宜→庄方宜（Fang yi 锚定）、
#       聂菲斯 Nephareth、阿达希尔 Ardashir、阿莱克琉斯 Alekrios、骏卫 Pogranichnik、弭弗 Mifue、洛茜 Rossi、
#       黎风 Li Feng、阮一 Ruan Yi、大潘 Da Pan、小刻 Kay；Arknights 本体的「Chen」用 ctx 回滚为「陈」（星熊同场）。
#     · 地名/机构：凤星大道→方兴衢（Fengxing Avenue）、清波寨 Qingbo、景玉谷 Jungu Vale、首墩 Marker Stone、
#       应龙关 Yinglong Pass、应龙特勤队、宏山/宏山科学院（Hongshan / HGS）、北部禁区。
#     · 1.2 武陵物项：赫铜 Hetonite、赤铜 Cuprium、壤晶 Zironite、息壤/重息壤 Shironite、源石外壳/源石矿 Originium crust·ore、
#       天有洪炉 Forge of the Sky、天师桩阵列 Tian Shi Pillar Array、息壤大坝/息壤计划、沉积酸、芽针 Yazhen、沙叶 Sandleaf、
#       播种机 seed machine、液体泵、电线杆 pylon、管道分流器 splitter、巡卫 watch guards、苍泽海寇 Cangze pirates。
#     · 机器误译/残形：PAC→协议核心、墨灵→墨魉（Ink Spirit）、La Fantoma→菈梵朵玛、AIC→集成工业系统、以太→超域、阿森纳→武库、
#       Hyper Griff→鹰角网络、Warframe→《星际战甲》、装甲→护甲、Dang→靠、Sic→酷、Min erals→矿物、MS Q→MSQ、
#       sy ring es→注射器、1 3 5 k→135k、4 0 0,0 0 0→400,000、6 9 %→69% 等 ASR 拆字归一。
#   复检：missing --mode endo 锚命中 4 cue，未发现漏译；audit --loose 残余拉丁串均为有意保留的社区专名/按键（Wolsey、Kiyosta V 等）。
# 2026-12-18 《The Story of Meeting Lowlight, The Face of Arknights》（kukkikaze，525 cue，中上英下）二次校准
#   片源：D:\\原片\\The Story of Meeting Lowlight, The Face of Arknights\\…_en.zh.srt；
#   CRLF 无 BOM；525 cue / 2625 行；一校整篇人工重译，二校分 1–180/181–360/361–525 三段逐句复核，
#   净改 8 条中文行，序号/时间轴/英文参考行 0 差异。
#   二校修正（已固化进 AK_TERMS / AK_CONTEXT，禁止再犯）：
#     #13 Poke 先生→Poke；#62 和他一起签名→找他签名；#80 稳坐钓鱼台→正进入状态；
#     #104 不再“锁定”→终于“解除锁定”；#178 也就是安洁莉娜→或者说安洁莉娜；
#     #352 保全派驻→卫戍协议（Stronghold Protocol 官中）；#370 翻译方式→发音方式；
#     #468 必须做一个艰难的决定→让我不得不做一个艰难的决定。
#   官方依据：鹰角网络/萌娘百科（海猫络合物=Lowlight、唯@W=Hoshi Eve、RUA牛=乐俊伟）、
#     终末地官微（洁尔佩塔=Gilberta，原型安洁莉娜）、PRTS（卫戍协议、试制巧克力、危机合约、
#     引航者试炼、集成战略、生息演算）、2026 鹰角嘉年华官网。
#   回灌：AK_TERMS（Hypergri/Hyper's/Hyperg's→鹰角、Hyperfest→鹰角嘉年华、Arches/Arnes→明日方舟、
#     Waybo→微博、Gilberta→洁尔佩塔、Alchemdiac/Alchemistic→Alchemaniac、Scaddyy→斯卡蒂、
#     Aketto→空弦、Shindless Tankelli→申德勒加油站西餐厅、Cookie Kaz→kukkikaze、
#     阿尔凯迪亚克奶奶→Alchemaniac）+ AK_CONTEXT 英文锚定（低光线/低光/光线低/光线昏暗/萝拉/
#     萝拉光/低夜→海猫络合物、类风湿/拉神/布拉/拉赫→RUA、星志伊芙→唯@W、吉比小姐/吉尔伯塔→
#     洁尔佩塔、阿尔凯迪亚克→Alchemaniac、阿凯托→空弦、斯卡迪→斯卡蒂、要塞协议/据点协议/
#     保全派驻→卫戍协议、游戏大奖→TGA 游戏大奖、北极→明日方舟等）+ AK_MISSING_CHECK 4 条 +
#     AK_LOWLIGHT_INFO + AK_LOWLIGHT_OVERRIDES_SRC + MODE_REGISTRY["ak-lowlight"] +
#     _RERUN["lowlight"]（--lowlight 一键重跑）；侧车 data/calib_sidecars/ak_lowlight_525_override.tsv
#     （525 条逐 cue 终稿，命中即整行覆盖）。
#   门禁：525 cue / 2625 行；序号·时间轴·英文参考行 0 差异；空中文 0；ERROR 0；
#     CRLF 2624 / bareLF 0 / 无 BOM；--lowlight 复跑与终稿逐字节一致。
# 2026-12-16 《실버 팰리스》 1장「잿더미 신데렐라」1편 韩中双语 reaction（10,056 cue）二次校准
#   片源：D:\\原片\\《실버 팰리스》…2026.12.15 월\\…_ko.zh.srt（中文在上、韩语参考行在下，CRLF 无 BOM；
#   原 #501–520 为三行缺中文，一校已补齐至 10,056×4 行 / 50,279 行）。
#   一校整片逐句校准；二校按 26 块逐句复核并对照一校逐条比对，净改 134 条中文行；
#   序号/时间轴/韩语参考行 0 差异，空中文 0，韩文残留 0。
#   二校修正：
#     #2025–2051 / #3833–3895 两段语义错位 1 行（按韩语原文重新对位并重译）；
#     #9046 韩文残留「什么음」→「什么啊？」；
#     #5787/#5810/#6384/#6432/#7800 纯英文行中译（#5879 扑克牌面保留）；
#     #8822–8826/#8869–8873/#9602–9604 上下文顺句；
#     官方专名统一：罗姆→罗米娅（老师→医生）、露娜家族→朔那家族、元塔→环塔（博览会→展销会）、
#       LS马→液态银马、侦探事务所→数探事务所、监察官→督察（雷可司督察）、斯凯恩医院→斯基亚医院。
#   官方依据：官网/官方微博/wiki（《白银之城》、「焚尽灰姑娘」、朔那家族、环塔展销会、液态银马、
#     数探事务所、雷可司·督察、罗米娅、斯基亚医院）。
#   回灌：SILVER_PALACE_KO_TERMS / SILVER_PALACE_KO_CONTEXT + SILVER_PALACE_KO_INFO +
#     SILVER_PALACE_KO_OVERRIDES_SRC + MODE_REGISTRY["silver-palace-ko"] + _RERUN["silverpalace"]
#     （--silverpalace 一键重跑，zh_first 固定首行中文；engine.py ko_zh 分支支持 zh_first）+
#     侧车 data/calib_sidecars/silver_palace_ko_zh_10056_override.tsv（10,056 条逐 cue 终稿）。
#   门禁：10,056 cue / 50,279 行；序号·时间轴·韩语参考行 0 差异；空中文 0；韩文残留 0；
#     --silverpalace 复跑与终稿逐字节一致。
# 2026-12-14 《GACHAS GOING CRAZY？ Game Awards Trailers Reaction》（TGA 2026 预告片 reaction，274 cue，中上英下）二次校准
#   片源：D:\\原片\\GACHAS GOING CRAZY Game Awards Trailers Reaction Wuthering Waves, Arknights, HSR\\…_en.zh.srt；
#   CRLF 无 BOM；274 cue / 1369 行。一校整篇重写中文层并订正英文参考行专名（Kongai→Honkai、
#   Wthering→Wuthering、Tifa/Luciel/Aaron→Aerith、Vicha→Witcher、CD Project→CD Projekt）；
#   二校逐句复核中英对应，净改 9 行（#80/#89/#90/#112/#164/#204/#205/#212/#213），
#   时间轴·序号·英文参考行结构零改动。
#   名实订正（已固化进 TGA_TERMS / TGA_MISSING_CHECK / EN_LINE_TERM_FIXES / ENDFIELD_BI_TERMS）：
#     哨兵 → 岁主（鸣潮 Sentinel 官方简中；#112「Show off them sentinels.」）；
#     主控 → 管理员（终末地 Endministrator 官方简中；#80 与 #53「管理员没戴面具」统一）；
#     金刚外星穹铁道 → 《崩坏：星穹铁道》（Kongai Star Rail 音译错形）；
#     末影侠 → 管理员（Enderman 为 Endministrator 吞音节，勿与 MC 末影人混）；
#     Silver Palace 银宫 → 《白银之城》（2026-12-14 官方简中已公布，旧拟译作废）；
#     Kongai Star Rail→Honkai: Star Rail；Ark Knights End of Field→Arknights: Endfield；
#     The Vicha 4→The Witcher 4；CD Project Red→CD Projekt Red；TLDDR→TL;DR；#164 a le→a leak。
#   版式：first_zh；图层 term+ctx（tga26 模式，中文行在上、英文参考行在下，逐 cue 两文本行）。
#   门禁：274 cue / 1369 行；序号·时间码 0 差异；空中文 0；ERROR 0；CRLF 1369 / bareLF 0 / 无 BOM。
#   备注：Sentinel→岁主只做人工口径与 missing 体检（Sentinel 是他作常见词，不建裸键/ctx 自动替换）。
# 2026-12-12 《The Perfect Collab Between Limbus Company and Arknights》联动解析片（1585 cue，中上英下）二次校准
#   片源：D:\\原片\\The Perfect Collab Between Limbus Company and Arknights\\…_en.zh.srt；
#   CRLF 无 BOM；1585 cue / 7924 行；一校 1490 条中文重写，二校按 1-200/201-400/…/1401-1585
#   分八段逐句复核，净改 20 余条中文行，时间轴/序号/英文参考行零改动。
#   二校修正示例（已固化进 LIMBUS_AK_TERMS / LIMBUS_AK_CONTEXT）：
#     Seaborn 海军/海生→海嗣；Originium 原石/奥利根→源石；We Many 小人→大群；
#     Firstborn 长子→初生；Priestess 女祭司→普瑞赛斯；Theresis 特蕾莎→特雷西斯；
#     Mon3tr 怪物→Mon3tr；Ama-10 阿玛滕/Almaten→AMA-10；Limbus Company 林布斯→边狱公司；
#     Arknights 方舟骑士→明日方舟；凯尔西→凯尔希；阿米亚→阿米娅；沙玛拉→伊莎玛拉；
#     马利图斯→玛利图斯；斯科蒂→斯卡蒂；双子循环→双生循环；天界生灵→天体。
#   版式：first_zh；图层 term+ctx+override:bi+override_nocjk（#1039/#1097 中文槽为纯拉丁残片）；
#     侧车 data/calib_sidecars/limbus_ak_collab_1585_override.tsv（1585 条逐 cue 终稿，命中即整行覆盖）。
#   回灌：LIMBUS_AK_TERMS / LIMBUS_AK_CONTEXT + LIMBUS_AK_INFO + LIMBUS_AK_OVERRIDES_SRC +
#     MODE_REGISTRY["limbus-ak"] + _RERUN["limbus-ak"]（--limbus-ak 一键重跑）。
#   门禁：1585 cue / 7924 行；序号·时间轴·英文参考行 0 差异；空中文 0；ERROR 0；
#     CRLF 7924 / bareLF 0 / 无 BOM；--limbus-ak 复跑与终稿逐字节一致。
# 2026-12-12 《Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!》（857 cue，中上英下）二次校准
#   片源：D:\\原片\\Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!\\【一校】…_en.srt；
#   CRLF 无 BOM；857 cue / 4284 行；一校为谷翻机翻，逐句重译 857 条中文，二校净改 623 条。
#   典型错形（已固化进 GACHA_F2P_TERMS / GACHA_F2P_CONTEXT，禁止再犯）：
#     汉海之星威 / 破解之星 / 霍克艾·斯塔威尔 / 卡威尔 → 崩坏：星穹铁道；无限大 →《异环》（NTE）；
#     Silver Palace / 白银宫殿 →《白银之城》；战猫 →《猫咪大战争》；命运大命令 →《Fate/Grand Order》；
#     塞尔达：零区 →《绝区零》；E1/E2 → 一魂/二魂；Ly cone → 光锥；Nova Flares →「砺烁新辉」；
#     dupes 傀儡 → 重复角色；Whimpering Waste → 冥歌海墟；Tower of Adversity → 逆境深塔；
#     State Matrix → 终局矩阵；Stigian Onslaught → 幽境危战；Imaginarium Theater → 幻想真境剧诗；
#     Myrtle → 桃金娘；Wis'adel → 维什戴尔；Hypergri → 鹰角；Lavatane → 莱万汀；
#     Tribbie → 缇宝；Sunday → 星期日；Robin → 知更鸟；Aha → 阿哈；game 比赛 → 游戏。
#   版式：first_zh；图层 term+ctx+override:bi+override:nocjk；
#     侧车 data/calib_sidecars/gacha_f2p_857_override.tsv（857 条逐 cue 终稿，命中即整行覆盖）。
#   回灌：GACHA_F2P_TERMS / GACHA_F2P_CONTEXT + GACHA_F2P_INFO + GACHA_F2P_OVERRIDES_SRC +
#     MODE_REGISTRY["gacha-f2p"] + _RERUN["gacha-f2p"]（--gacha-f2p 一键重跑）。
#   门禁：857 cue / 4284 行；序号·时间轴·英文参考行 0 差异；空中文 0；ERROR 0；超长(>40字) 0；
#     CRLF 4283 / bareLF 0 / 无 BOM / 结尾 "e.\\r\\n"；--gacha-f2p 复跑与终稿逐字节一致。
# 2026-12-09 鸣潮 3.8 主题曲《予以明日的花束》指弹翻弹（VeryNize，95 cue）二次校准
#   片源：原片目录 …_en.zh.srt（中文在上、英文 ASR 在下，CRLF 无 BOM）；95 cue / 474 行。
#   片型：指弹翻弹，原曲人声不在音轨，25–95 条歌词系 ASR 依原曲记忆生成，按官方歌词本逐句对齐。
#   一校整层重写 64 条中文行；二校分 1–24／25–64／65–95 三段逐句复核，净改 6 条
#     （#26 去顿号、#53 补「为你」、#82-84 重排「就此到来——你一直都是」、#91 标记前置）。
#   官方依据：QQ音乐《梦中花》曲目 01（hellokiki/lzq 词、Moon Jelly 唱）、
#     3.8 莉莉档案（联邦城调香师／心理疗愈师／绮梦织香）、官微 2026-11-08 档案公开。
#   回灌：CONTEXT_MAP +5（明天的一束花·给明天的花束·明日之花束·明日花束→《予以明日的花束》；
#     Shore→彼岸；心理治疗师→心理疗愈师为 #979 既有条目，未重复登记）+ BQT_INFO + BQT_OVERRIDES_SRC +
#     _RERUN["bqt"]（--bqt 一键重跑）；侧车 data/calib_sidecars/ww_bqt_song_95_override.tsv（95 条逐 cue 终稿）。
#   门禁：95 cue / 474 行；序号·时间轴 0 差异；英文参考行仅 12 处 ASR 误听订正；--bqt 复跑与终稿逐字节一致。
# 2026-12-16 鸣潮 3.8 莉莉角色主题曲《予以明日的花束》作曲家 reaction（192 cue，Everything Fantasy）
#   片源：Music Composer Reacts - A Future Woven from Bouquets ｜ Lily (Wuthering Waves)_en.zh.srt
#   （中文在上、英文 ASR 在下，CRLF 无 BOM）；192 cue / 958 行；一校全片校准，二校分三段
#   （1–64 / 65–128 / 129–192）逐句复核：修复 #37 漏校专名 Aemeath/Dennia（爱弥斯／达妮娅）、
#   #133–134 漏译歌词（Hope remains / All of the dreams we keep / Rising as light for you）、
#   #25 Mellotron 统一「梅洛特隆」、#73/#161–162/#178–179 上下文顺句；官方依据：3.8 莉莉角色主题曲
#   《予以明日的花束》（A Future Woven from Bouquets）、库街区/wiki 官中名（莉莉／秧秧／卡提希娅／
#   珂莱塔／守岸人／爱弥斯／达妮娅）、《王国之心》／披头士乐队／梅洛特隆通译。
#   回灌：BILINGUAL_TERMS +7（Wing Waves→鸣潮、Melatron/melatron→梅洛特隆、梅洛特龙→梅洛特隆、
#     美乐特朗→梅洛特隆、Cartia→卡提希娅、Kingdom of Hearts→王国之心）；CONTEXT_MAP +6
#     （A Future Woven from Bouquets 各种直译→《予以明日的花束》）；LILYEP_INFO + LILYEP_OVERRIDES_SRC +
#     _RERUN["lilyep"]（--lilyep 一键重跑）；侧车 data/calib_sidecars/ww_lily_future_bouquets_192_override.tsv
#     （192 条「中文\n英文参考行」双行式终稿）。
#   门禁：192 cue；序号/时间轴/空行/换行/BOM 与源一致；--lilyep 复跑与终稿逐字节一致。
# 2026-12-08 鸣潮 3.8 四章五幕「予以明日的花束」利亚姆捉迷藏段 韩语 reaction（202 cue）二次校准
#   片源：同目录 …_ko.zh.srt（中文在上、韩语 ASR 在下，CRLF 无 BOM）；202 cue / 1009 行；
#   #199 原文件缺中文行＝漏译，一校补「真是的……」后全片 202 条各 4 行。
#   一校按官方简中逐句重译 168 条中文行；二校分两段（1–101 / 102–202）逐句复核，净改 2 条：
#     #63「死了都没能把捉迷藏结束掉」→「就算死了，也没能结束这场捉迷藏」（补「就算…也」让步）；
#     #87 与 #89 语义重复的「我不想继续这场游戏了」→「我做不到」（ASR 뭐하려고，原文该句只出现一次）。
#   官方依据：库街区 wiki.kurobbs.com/mc/item/1568615037664010240 该幕剧情全文（乘务员哥哥 /
#     男孩子可不要哭鼻子哦 / 没有让街上穿制服的人找到我 / 我讨厌怎么也数不完的数字 / 跑起来吧，莉莉）。
#   回灌：WUWA38LY_CONTEXT（승무원형·승원이형→乘务员哥哥、숨박꼭질→捉迷藏、제복→制服、어머니쇼→妈妈秀）+ 
#     KO_MISSING_CHECK 4 条 + WUWA38LY_INFO + WUWA38LY_OVERRIDES_SRC + MODE_REGISTRY["wuwa-38ly"] +
#     _RERUN["wuwa38ly"]（--wuwa38ly 一键重跑）；侧车 data/calib_sidecars/ww38ly_ko_zh.tsv（202 条逐 cue 终稿）。
#   引擎：ko_zh 分支侧车覆盖补「本 cue 唯一中文行」判据（中上韩下片源末文本行是谚文，原按末行取不到侧车）。
#   门禁：202 cue / 1009 行；序号/时间轴/韩语参考行 0 差异；--wuwa38ly 复跑与终稿逐字节一致。
# 2026-12-08 《PGR 7th Anniversary Lore Recap》战双七周年剧情回顾英文评述片（410 cue，中上英下）
#   片源：D:\\原片\\PGR 7th Anniversary Lore Recap\\PGR 7th Anniversary Lore Recap_en.zh.srt；
#   CRLF 无 BOM；410 cue / 2050 行；一校 410 条中文逐句重写（原为谷翻机翻）。
#   二校逐句复核（官方简中为准；按 1-100/101-200/201-300/301-410 分四段），净改 18 条中文行，
#   全部是「按 ASR 分句边界重排」，时间轴/序号/英文参考行零改动：
#     #15/#16「而考虑到」下移；#29-31 阿提拉计划段长定语还给 #30/#31；
#     #41-44 #41 英文仅 [music]（0.58s 塞 15 字 = 25.9 字/秒），整句后移成
#       「它早在《摇篮游行》里 / 就以此面貌出现过，/ 因为那里同样是 / 卡俄斯从米拉哈格孵化而出的地方。」；
#     #45 去冗余「本章的」；#146/#147 收尾句拆行；#169/#170 觉醒机械与生命树；
#     #212 去「剧情里」；#298「见识了…之后」→「看过…后」；#371/#372「门徒」下移。
#   官方名词核定（BWiki 角色页/世界观「免疫时代」、七周年「愿你生于明日」官宣、浮点纪实 ER 目录）：
#     卡俄斯（S「源质」，非混沌）/ 0号代行者 / 位权 / 升格网络「筛选」/ 质点（Sapphire）/
#     生命树（File Trick、Pilot Tree）/ 异人型构造体 / 亚利乌斯（艾丝琳集团门徒；同门 艾丝琳、
#     阿玛济格、马莉丝、格兰杰）/ 含英 / 洁塔薇 / 蜜莉恩 / 凡妮莎 / 九龙 / 维里耶 / 尼科拉 /
#     冯·内古特 / 多米尼克 / 格式塔 / 空中花园 / 科学理事会 / 机械教会（代号「死神」「命运之轮」
#     「恶魔」）/ 浮点纪实（ER00–ER14）/ 摇篮游行 / 阿迪莱商业联盟 / 北极航线联合 /
#     环大西洋经济共同体 / 变异帕弥什病毒。
#   未获官方写法、保留音译并在交付说明中列明：瓦尼尔 / 阿提拉计划 / 斯特劳特教授 / 米拉哈格 /
#     莱斯蒂 / 凯尔斯 / 铽网格（Terabian grid）/ 艾伦 / 诺拉 /「真机体」/ 逆位领域 / 最终之树。
#   回灌：PGR7_TERMS（机翻错形表）+ PGR7_CONTEXT（英文锚定）+ PGR7_INFO + PGR7_OVERRIDES_SRC +
#     MODE_REGISTRY["pgr-7th"] + _RERUN["pgr7"]（--pgr7 一键重跑）；
#     侧车 data/calib_sidecars/pgr_7th_lore_410_override.tsv（410 条逐 cue 终稿，含 #SIDECAR 签名头）。
#   门禁：410 cue / 2050 行；序号/时间轴/英文参考行 0 差异；CRLF 2049 / bareLF 0 / 无 BOM；
#     --pgr7 复跑与终稿逐字节一致。
# 2026-12-08 《The Endfield 2.X Design Debacle》终末地 2.X 设计评述（782 cue，中上英下）二次校准
#   片源：D:\\原片\\The Endfield 2.X Design Debacle\\The Endfield 2.X Design Debacle_en.zh.srt；
#   CRLF 无 BOM；782 cue / 3909 行；一校 782 条中文逐句重写，时间轴/序号/英文行 0 差异。
#   二校逐句复核（官方简中为准；按 1-200/201-400/401-600/601-782 分四段），净改 24 条中文行：
#     #3 GTA 6→《侠盗猎车手 VI》；#73/#74/#75 阵营标签补全（TGCC 塔卫二总商会 /
#     Hannabit Circuit 众生长地 / Cabal Tranquility 寂语修会）；#143 Arkpedia→Aridia（按英文参考行，站名保留拉丁）；
#     #197 整体收藏→整体阵容；#251/#252 五个左右→最多五个；#278/#279 裸的→露就露吧（跨 cue 重排）；
#     #285 还有一堆皮肤→还露了不少肤；#347/#348 别指望 90%→不敢奢望 90%；
#     #483 提丰→提弗洛斯（终末地官方名）；#601 声音→选择（voice=choice 的 ASR 误听）；
#     #637/#638 断句「才能让鹰角 / 做出更好的预告」；#666「金色光辉」→Golden Glow（未证实译名，保留原文）；
#     #667 山→大山（1.0 雪藏干员 0008）；#670/#671 重排「展示很多人；既然他们 / 以后还会这么做，那就让它」；
#     #725 视点定位→视线锚定行动（官方玩法名）；#735/#736「也不该是该走的路」→「但这样也不行， / 因为毕竟」。
#   专名统一：Enfield/Nfield→终末地；Hyper Grief→鹰角网络；Warframe→华法琳；
#     Necrass→死芒、Wulfenite→钼铅、Brigid→水灯心、Liino→梨诺、Typhon→提弗洛斯、
#     Gladiia→歌蕾蒂娅、Utage→宴、Blemishine→瑕光、Schwarz→黑、Vina Victoria→维娜·维多利亚；
#     Cretaceous Frontier→白垩洲；Hannabit Circuit→众生长地；Cabal of Tranquility→寂语修会；
#     Shatter Protocol→破碎协议；geoguessr→视线锚定行动。
#   保留原文（未获官方简中）：San Mixato、Territoria、Golden Glow、Aridia、Hey、Liuk、Cookie。
#   回灌：ENDFIELD_BI_TERMS（+23 键）+ ENDFIELD_BI_CONTEXT（+8 条英文锚定）。
#   门禁：782 cue / 3909 行；序号/时间轴/英文参考行 0 差异；CRLF 3909 / bareLF 0 / 无 BOM。
# 2026-12-08 《More Developers Should Learn From Endfield》英文评述片二次校准（296 cue）
#   片源：...\\More Developers Should Learn From Endfield_en.zh.srt；
#   中文在上、英文 ASR 在下，CRLF 无 BOM；296 cue / 1480 行；一校 292 条中文逐句重写。
#   二校逐句复核（官方简中为准；按 1-75/76-150/151-225/226-296 分四段处理再合并），
#   净改 5 条中文行：#138 暗影纪念/映像丰碑→影拓丰碑（Umbral Monument 官方玩法名，
#   官网 news/6094）；#146 高级保险→付费货币（premium currency）；
#   #255/#256「我希望终末地在 / 它独特的地方」断句改为「我希望 / 终末地在独特之处」；
#   #262 去掉多余的「也」（I don't want Genshin to introduce a...）。
#   专名统一：恩菲尔德→终末地、《明日方舟：终末地》；Hypergryph→鹰角网络/鹰角；
#     operators→干员、bosses→Boss、characters→角色、mechanics→机制；
#     echoes→声骸（鸣潮）、artifacts→圣遗物（原神）；power creep→强度膨胀；
#     banner→卡池、pity→保底、rates→出率、pull income→抽卡资源、equipment system→装备系统。
#   回灌：ENDFIELD_BI_TERMS（暗影纪念/映像纪念碑/映像丰碑→影拓丰碑）+ ENDFIELD_BI_CONTEXT
#     （12 条英文锚定规则）+ ENDO_MOREDEV_INFO + ENDO_MOREDEV_OVERRIDES_SRC +
#     MODE_REGISTRY["endo-moredev"] + _RERUN["endo-moredev"]（--endo-moredev 一键重跑）；
#     侧车 data/calib_sidecars/endfield_moredev_296_override.tsv（296 条逐 cue 终稿，含签名头）。
#   门禁：296 cue / 1480 行；序号/时间轴/英文参考行 0 差异；audit 三扫 0 高置信候选；
#     --endo-moredev 复跑与终稿逐字节一致。
# 2026-12-08 《FIRST TIME WATCHING WUTHERING WAVES... HOLY SH*T NOW I NEED TO PLAY!!》鸣潮公测PV reaction 二次校准
#   片源：D:\\原片\\FIRST TIME WATCHING WUTHERING WAVES... HOLY SH＊T NOW I NEED TO PLAY!!_en.zh.srt；
#   中文在上、英文 ASR 在下，CRLF 无 BOM；346 cue / 1730 行；一校逐句重写 346 条中文。
#   二校逐句复核（官方简中为准），净改 8 条中文行（3 组），英文参考行零改动：
#     #5/#172《Burn No Blaze》→《不完全燃烧》（库洛新作 Burn Nor Blaze，bnb.kurogames.com）；
#     #165《Saving Light》→《致新世界》（鸣潮先约电台 EP0 官方中文名，2026-11-07 沉淀）；
#     #58/#59/#68/#69/#267《GTA 6》→《侠盗猎车手 VI》（官方简中，勿保留 GTA 6 缩写）。
#   一校已落定的官方名词：鸣潮 / 库洛游戏 / 共鸣者 / 公测PV《Waking of a World》/
#     《无限大》（Ananta，非《异环》）/《影之刃零》/《赛博朋克：边缘行者》/《东京复仇者》/
#     《黑色五叶草》/《龙珠超：布罗利》/《刃牙》/《拳愿阿修罗》/《第一神拳》。
#   回灌：WWFTW_INFO + WWFTW_OVERRIDES_SRC + _RERUN["wuwaftw"]（--wuwaftw 一键重跑）；
#     侧车 data\\calib_sidecars\\wuwa_ftw_waking_of_a_world_bi_override.tsv（346 条逐 cue 终稿）。
#   门禁：346 cue / 1730 行；序号/时间轴/英文参考行 0 差异；--wuwaftw 复跑与终稿逐字节一致。
# 2026-12-07 终末地 1.4《向渊行》Lady Si / Alleikhreos Boss Themes reaction 二次校准
#   片源：...\\Arknights： Endfield - Lady Si ⧸ Alleikhreos Boss Themes ｜ Reacting To Video Game Music!.zh.srt；
#   中文在上、英文 ASR 在下，CRLF 无 BOM；480 cue / 2399 行；一校逐句重译 433 条中文 + 84 条英文 ASR。
#   二校逐句复核，净改 12 条中文行（10 组）+ #192 英文 ASR 1 处：
#     #4 reaction→反应视频；#5 回归→回归了；#15/#205 C 女士→C 小姐；
#     #71 小 Wei→Lil Wei；#106/#192 优雅之舞/优雅终幕→《花祀时》（Graceful Dance 官方中文名，
#     #192 英文同步订正 Graceful End→Graceful Dance）；#110 大短信→一大段文字；
#     #129 泪眼→眼眶湿了；#156《火焰纹章》→《火焰之纹章》；
#     #253 往上堆叠→渐强推进；#352 这名字→他的名字。
#   官方依据：终末地干员「祀」EP《花祀时》（Graceful Dance，铁痕电台-MSR/Hyunmin Cho/seibin）、
#     《向渊行》OST 曲目 23–27、1.4 剧情台词（Why disown us... / My Maker...）、
#     任天堂官方简中《火焰之纹章》。
#   回灌：ENDFIELD_BI_TERMS（火焰纹章→火焰之纹章）+ ENDFIELD_BI_CONTEXT（花祀时/祀/C 小姐/
#     Lil Wei/眼眶湿了/一大段文字/渐强推进）+ ENDO_SI_INFO + ENDO_SI_OVERRIDES_SRC +
#     MODE_REGISTRY["endo-si"] + _RERUN["endosi"]（--endosi 一键重跑）；
#     侧车 data/calib_sidecars/endo_si_alleikhreos_bi_override.tsv（480 条逐 cue 中英终稿）。
#   门禁：480 cue / 2399 行；序号/时间轴 0 差异；英文参考行仅 #192 ASR 订正 1 处；
#     --endosi 复跑与终稿逐字节一致。
# 2026-12-07 《You're not crazy, there are TOO MANY Gacha Games Now》英文评述片二校
#   片源：...\\You're not crazy, there are TOO MANY Gacha Games Now._en.zh.srt；
#   中文在上、英文 ASR 在下，CRLF 无 BOM；362 cue / 1809 行；一校逐句重写约 340 条
#   （整层中文由机翻改写为口语短句，含 #80 半英文残片补全）。
#   二校逐句复核，净改 27 条中文行（14 组）：
#     #1 时间来到→现在已经是（贴原意）、#5/#6 去「极为相似/容易搞混」重复并把
#     「其实完全不同」并入 #6、#11 持续更新→一直玩下去（去掉 live-service 引申）、
#     #29/#30《原神》归位到 Genshin 那条（原跨行只剩「你往」）、
#     #37/#38「6周」不再跨 cue 切断、#52/#53《崩坏：星穹铁道》书名号完整、
#     #67/#68《星之救援者》书名号完整、
#     #97-99「抽卡工业化的革命开端」三行重组、#221/#222《旷野之息》书名号完整 +
#     「虽然经过了好几个版本」、#264/#265「而我最了解的领域就是YouTube」、
#     #289/#290「但需要说明的是，」不再切断「说清楚」、#294/#297 星穹铁道用全称、
#     #304/#305 埃隆·马斯克 / 杰夫·贝索斯 两名不再跨行切断、
#     #328/#329「数值膨胀」不再跨 cue 切断。
#   官方依据（简中）：《异环》/《蓝色星原：旅谣》/《白银之城》/《伊瑟：重启日》/
#     《星之救援者》/《卡厄思梦境》/《魔御：STAR DIVE》/《明日方舟：终末地》/罗德岛/
#     《原神》深境螺旋·幽境危战·幻想真境剧诗·圣遗物·50/50、《崩坏3》/
#     《崩坏：星穹铁道》光锥·75/25、《鸣潮》/《绝区零》/《第七史诗》/
#     《胜利女神：妮姬》/《绯红结系》/《碧蓝幻想：Relink》/《轨迹》系列/《传说》系列/
#     《旷野之息》；主播 Braxophone（自称 Bra）；片尾梗 Tong 无法核实指代，保留原拼写。
#   回灌：TOO_MANY_GACHA_TERMS + TOO_MANY_GACHA_CONTEXT + TOO_MANY_GACHA_INFO +
#     TOO_MANY_GACHA_OVERRIDES_SRC + _RERUN["too-many-gacha"]（--too-many-gacha 一键重跑）；
#     侧车 data/calib_sidecars/gacha_too_many_362_override.tsv（362 条逐 cue 中文终稿）。
#   门禁：362 cue / 1809 行；序号/时间轴/英文参考行 0 差异；--too-many-gacha 复跑与终稿逐字节一致。
#   三扫：扫 2 已佐证/未佐证均 0；扫 3 仅 #69「Chaos Zero」的 Zero 被误锚《绝区零》1 处
#     （该行中文已给《卡厄思梦境》，误报）；扫 1 的 9 处拉丁串均为平台/缩写
#     （Relink / JRPG / STAR DIVE / FGO / FOMO / RNG / Braxophone / Tong）。
# 2026-12-07 K/DA《VILLAIN》英文 reaction 二次校准（218 cue / 1089 处 CRLF）
#   片源：...en.zh.srt；中文在上、英文 ASR 在下，CRLF 无 BOM；一校逐句重写 182 条。
#   二校逐句复核，净改 8 条中文行：#6/#7 麦迪逊·比尔不再跨行切断、#8 讨论→聊、
#     #57 去逗号、#81 去跨 cue 重复「它」、#87 可以→能（贴轴）、#127 无痛→没有痛苦、
#     #196 去「然后」（贴轴）。
#   官方依据：K/DA 官方写法（非 KDA）、伊芙琳、麦迪逊·比尔、金·佩特拉斯、
#     《FIRESTARTER（燃）》；VILLAIN 官方中文物料保留英文标题，首次出现加注“（反派）”。
#   回灌：REACT_TERMS + REACT_CONTEXT + KDA_VILLAIN_INFO + KDA_VILLAIN_OVERRIDES_SRC +
#     _RERUN["kda-villain"]（--kda-villain 一键重跑）；侧车 data/calib_sidecars/kda_villain_218_override.tsv。
#   门禁：218 cue；序号/时间轴/英文行 0 差异；--kda-villain 复跑与终稿逐字节一致。
# 2026-12-06 《Morimens Is Genuinely One Of The Best Gacha Games》英文测评片二校（841 cue / 4204 行）
#   片源：...en.zh.srt；中文在上、英文 ASR 在下，CRLF 无 BOM；一校逐句重译 829 条。
#   二校逐句复核，净改 14 条中文行（8 组）：#59/#60 断句、#100/#101 合并标题、
#     #144 中文名与英文名并置、#148/#149 去「尽管」、#202/#203 冒号衔接、
#     #602/#603「永远封印」、#624「联系→羁绊」、#652/#653 跨行「中的你」。
#   专名（官方中文）：忘却前夜/守密人/唤醒体/融蚀/银芯/银钥/弥萨格大学/黑池/
#     雕塑家协会/提灯教会/密斯底亚协定审查会/至高意志/阿撒托斯/塔薇/拉蒙娜/
#     德克斯特/泰旖丝/于丽埃特/赫伯特/哈姆林/克莱门汀/阿利斯泰尔/蹈海者/詹金。
#   回灌：MORIMENS_TERMS + MORIMENS_CONTEXT + MORIMENS_INFO + _RERUN["morimens"]；
#     侧车 data/calib_sidecars/morimens_en_zh_override.tsv（841 条逐 cue 终稿）。
#   门禁：841 cue；序号/时间轴/英文行 0 差异；--morimens 复跑与终稿逐字节一致；
#     audit --mode morimens --window 2 三扫全过。
# 2026-12-06 库洛《不完全燃烧》英文 reaction 二次人工校准（291 cue，THIS GACHA COMPANY TEASED A REAL GAME）
#   片源：...zh.calib.srt；英文 ASR 在上、机翻中文在下，CRLF 无 BOM，291 cue / 1454 行。
#   一校 291 条中文逐句重写，英文只修专名/ASR 断词；二校逐句复核，净改 19 条：
#     #16 默认它就是抽卡游戏；#59/#60 「本身就放弃了角色抽卡系统的游戏」断句；
#     #71 某种战术技能（原「战术用途」）；#100 去重复「目前」；#105/#106 PlayStation 5 移行；
#     #121 「并能在某种程度上」；#160/#163 BOSS→Boss；#171/#228 碧蓝幻想Relink（官方无空格）；
#     #175 《Relink》→《碧蓝幻想Relink》；#197/#198 荧光存入（原「银行」非官方）；
#     #221 有时才会显示；#253 众所周知；#274/#275 去重复「上次」。
#   格式：第一版成品误写成 LF，本轮回正为源文件 CRLF；#106/#281 源文两行都是纯拉丁残片，
#     故 _RERUN["bnb2"] 加 zh_first=True，verify 对 --allow-ref 下的补译 cue 放行版式升级。
#   官方依据：库洛官网/首曝通稿（不完全燃烧/燃烧者/无名·罔理·薇薇利亚·塔罗斯/歼灭·压制·协力）；
#     Bungie《命运2：智谋指南》（智谋/荧光/存入）；Cygames 中文站（碧蓝幻想Relink）；
#     Steam《ELDEN RING NIGHTREIGN》简中页（艾尔登法环 黑夜君临）。
#   回灌：BILINGUAL_TERMS + CONTEXT_MAP + BNB2_INFO + BNB2_OVERRIDES_SRC +
#     _RERUN["bnb2"]（--bnb2 一键重跑）；侧车 data/calib_sidecars/bnb2_burn_nor_blaze_291_override.tsv。
#   门禁：291 cue；序号/时间轴 0 差异；--bnb2 复跑与终稿逐字节一致。
# 2026-12-07 《重返未来：1999》音乐会「众声漫游夜」韩语反应片二校（1099 cue）
#   片源：...ko.zh.srt；中文在上、韩语 ASR 在下，CRLF 无 BOM。
#   一校逐句重写 919 条；二校再复核 1–1099，净改 8 条（#452 #619/#620 #657/#658 #713/#714 #993 #1054）。
#   专名：洁西卡、金蜜儿、恐怖通、星锑、维尔汀、伊索尔德、莫莉德尔、阿蒂克斯；
#     音乐会名「众声漫游夜」、2.2「忧郁的的热带」（官方双“的”）。
#   回灌：REVERSE1999_TERMS + REVERSE1999_INFO + _RERUN["reverse1999"]（--reverse1999 一键重跑）；
#     侧车 data/calib_sidecars/reverse1999_concert_zh.tsv（1099 条逐 cue 终稿）。
#   门禁：1099 cue；序号/时间轴/原文行 0 差异；--reverse1999 复跑与终稿逐字节一致。
# 2026-12-07 《JP Rovers Experience What "JOURNEY WELL" Means… ｜ VTuber Moments In Gacha Games #6》日语实况二校（108 cue）
#   片源：鸣潮 3.1「赠予雪中的你」潮汐任务第三章第三幕「远航星」；中文在上、日语 ASR 在下，CRLF 无 BOM，108 cue / 539 行。
#   一校逐句重写中文（专名 6/6 命中）；二校逐句复核，净改 7 条中文：
#     #4 标点（啊、诶？→啊，诶？）；#8「有东西被夺走了／这也太不安全了」→「有什么被抢走了／一点都不安全啊」；
#     #20「原来是说」→「也就是说，正因为……」；#23「状况下行动」→「情况下移动」（贴日语 移動）；
#     #48「那段」→「那一段」；#60「这动画也太厉害了吧」→「动画开始了」（アニメーションが始まった 的 ASR）；
#     #86「动物探险」→「动物探索」。
#   专名口径（官方中文为准）：エイメス=爱弥斯、ラハロイ=拉海洛、ボイドマター=虚质、
#     ゲート=隧门、アブ=阿布、[ベル]=铃声、モデル=模特；昵称 ひちゃん/んちゃん 按上下文作「小爱」。
# 2026-12-06 库洛《不完全燃烧》日语 reaction 完整片二校（1159 cue / 1:15:10）
#   片源：...ja.zh_calibrated.srt；日语 ASR 在上、机翻中文在下，CRLF 无 BOM。
#   一校（v2）全片逐条通读，67 处中文修订：库洛洛＝《全职猎人》角色（非库洛公司）、
#     NAMI/SUN、燃烧者/罔理/薇薇利亚/塔罗斯、歼灭/压制/协力、名帝→《鸣潮》、CBT 双关等。
#   二校（v3）再逐句复核，净改 19 条：#101/#102 补全《艾尔登法环 黑夜君临》；
#     #196 去「之前左右」；#319 「4个（或者再多一点）」；#390 连通；#498 概念本身；
#     #560 公平条件；#585 本作为 PvE（原译「虽然不是PvE」前后矛盾）；#589 《怪物猎人》书名号；
#     #603 付费即赢（pay-to-win）语序；#663/#664 rate/rank 补词义；#741 打击停顿、以及；
#     #795/#797 主语是《源初之结》，ZZZ 仅作类比；#855 这条线；#973 DBD→《黎明杀机》；
#     #1028 按这个标准/砍掉；#1041 对局数量。
#   回灌：BILINGUAL_TERMS + 名帝/ZZZ/DBD/rate/rank/Burn Nor Blaze/The Exusti/Ignitus/Vivelia；
#     新片源 BNB_JA_INFO + BNB_JA_OVERRIDES_SRC + _RERUN["bnbja"]（--bnbja 一键重跑）；
#     侧车 data/calib_sidecars/bnb_ja_burn_nor_blaze_override.tsv（1159 条逐 cue 终稿）。
#   门禁：1159 cue；序号/时间轴/日文行 0 差异；--bnbja 复跑与 v3 逐字节一致。
# 2026-12-06 同作日语完整片·重切片版二次校准（1300 cue / 1:15:10，中文在上、日语在下）
#   片源：...ja.zh(2).srt；同一段直播的机翻双语版被重切过（1300 条），句界比旧版 1159 条更细，
#     旧侧车无法逐条对位 ⇒ 新片源 BNB_JA2_INFO + 新侧车 + 新重跑键，与 bnb-ja 并存不互相覆盖。
#   一校：1300 条中文逐句重写（只换文字，时间轴/日文行零改动）；二校逐句复核，净改 41 条：
#     #148/#149 细节「没怎么细看」（原两句自相矛盾）；#254 按定位打；#257/#258「也变得重要起来」；
#     #342/#343 连刀也没有名字（原「不是靠雪」为 ASR 误读）；#361 首发 4 个；#437 断句「接着。」；
#     #386 每个 Boss 不同的机制；#414 开放世界存疑；#428 这段也是单人演示；
#     #487「哪个都喜欢」（原「都玩」重出）；#536/#539 断句；#731 やし→「吧。」；
#     #784 くる→「来了。」（一校误压成省略号）；#794 遺物→遗物；#819/#820《怪物猎人》断句去重复「吧」；
#     #824/#838/#971/#978/#1017/#1146/#1206 句尾助词补「吧。/呢。/哦。/啦。」（一校留成纯标点行，
#       既算漏译、又会让 verify 的中文/参考行判别翻槽）；#827 ヒットストップ→打击停顿；
#     #926 同角色重复（原「也算常见」与下句「不太会有」打架）；#931「会被硬塞的。」；#936「的话」；
#     #949 Jig→Zig；#1019「希望如此。」；#1052「吧。」；#1116「也是。」；#1153「很想发。」；
#     #1199 実装→实装（原误作「单人模式」）；#1202 像《鸣潮》的美兽；#1221 バンバンノア→诺亚砰砰；
#     #1232/#1233 靠游戏性卖；#1263 社交平台推荐冒出来；#1275「必须得去。」；
#     #1278 バノブレ→《巴诺布雷》（原误作「这次的风波」）。
#   口径：クロロ 取音译「克洛罗」（本片为库洛新作 Boss 名，不套《全职猎人》库洛洛）；
#     薇薇利亚（官方通稿/媒体一致，官网 i18n 的「薇薇莉亚」并存时不采用）；王者伊格奈特、
#     罗达斯霍尔、诺达斯考尔 无官中，一律音译；バンブレ/バノブレ＝班布雷/巴诺布雷（口头简称）。
#   回灌：BNB_JA2_INFO + BNB_JA2_OVERRIDES_SRC + _RERUN["bnbja2"]（--bnbja2 一键重跑）+
#     模式 bnb-ja2（first_zh：本片中文在上、日语在下，与 bnb-ja 的 ref_first 相反；无简单旗标）；
#     侧车 data/calib_sidecars/bnb_ja2_burn_nor_blaze_1300_override.tsv。
#   门禁：1300 cue；序号/时间轴/日文行 0 差异；--bnbja2 复跑与 (2)_calibrated_v2.srt 逐字节一致
#     （127788 B / sha256 见本轮交付记录）；verify 走 --allow-ref 通过（该片 13 条源中文槽本身是
#     纯拉丁「Pocho's/Denfami/Aegis/Viveria。/Palm。/Manyo Blaze/YouTube」为补译，另 #949「Jig。」→
#     「Zig。」仍为拉丁名，被判别器计入参考侧；日文列另有独立逐字节比对 0 差异）。
# 2026-12-06 明日方舟《Why Does Wlfmster Sound Incredible? (Arknights)》二次人工校准（178 cue）
#   片源：Everything Fantasy / Cory Lawrence，英文 ASR 在上、机翻中文在下，CRLF 无 BOM。
#   一校已逐句重写 178 条中文并修正英文 ASR 断词/专名；二校逐句复核，净改 16 条：
#     #7/#8 读音句改「读作…这是按 / 在 Everything Fantasy 上提交它的人的说法」；#9 补「网址：」；
#     #12 去重复「我」；#27 never good for nothing→一无是处；#45/#46 把 Boss 移入下一行；
#     #50 「这种事就是这样」；#66 「这名字也一样」；#74 去「（big band）」只留「大乐团」；
#     #83 第三个部分→第三点在于；#86 去「在感觉上」；#124 clashy→刺耳；
#     #137 「讲的是两个……我其实觉得自己好像遇到过」；#140/#145 mafia→「黑手党家族（的过去/成员）」。
#   官方依据：塞壬唱片《叙拉古人 (Original Soundtrack)》第 03 曲「狼之主」
#     （QQ音乐 albumDetail/003lvgKB2Lh8t6、Shazam 1654679884）；PRTS「扎罗，'狼之主'」；
#     PRTS 叙拉古人活动页、德克萨斯/拉普兰德页。
#   名词裁决：Wlfmster/Wlfmstr＝《狼之主》（推翻旧「无官中、保留英文」注）；Siracusa/Syracuse＝叙拉古；
#     Texas＝德克萨斯（异格缄默德克萨斯）；Lappland＝拉普兰德（异格荒芜拉普兰德）；wolf spirit＝狼之兽主。
#   回灌：WWOC_TERMS Wlfmster/Wlfmstr→狼之主；AK_TERMS +13（曲名/ASR 断词/乐理术语）；
#     AK_CONTEXT +13（狼主/狼大师、Syracuse 三形、Texas 两形、chromatic/discordant/clashy）；
#     AK_MISSING_CHECK +4（曲名/叙拉古/拉普兰德/德克萨斯）；AK_CONTEXT 的 Texas out/alter 正则
#     改小写 texas（re.I 匹配力不变），修掉 audit 把普通 Texas 误判为「缄默德克萨斯」的 3 条误报；
#     新片源 WLFMSTER_INFO + WLFMSTER_OVERRIDES_SRC + _RERUN["wlfmster"]（--wlfmster 一键重跑）；
#     侧车 data/calib_sidecars/wlfmster_arknights_bi_override.tsv（178 条逐 cue 终稿，
#     「中文\n英文参考行」双行式，ASR 断词/专名残形一并钉死）。
#   门禁：178 cue；序号/时间轴/空行/换行/BOM 0 差异；--wlfmster 复跑与终稿逐字节一致；
#     --mode ak 复跑幂等 0 改动；单体 --check OK（hard 0）。
# 2026-12-06 终末地 1.7《菌权永铸》(Fungal Rule Everlasting) OST reaction 二校 + 脚本案（66 cue）
#   片源：Roguenjosh Plays《Arknights: Endfield 1.7 - Fungal Rule Everlasting Reaction》
#     （英文 ASR 行在上、谷翻中文在下，CRLF 无 BOM，66 cue）。
#   一校全片 66 条中文行逐句重写；二校全片复核，净改 3 条：#48 STARSET 统一官方全大写（英/中两行）、
#     #64/#65 "I love it" 我爱了→太爱了；另 #56 中文行回退为源文「RPG」（去逗号——纯拉丁行
#     无中文标点会被版式判定当成参考行，侧车覆盖会写错行，故该条不入侧车）。
#   官方依据：官方微博「穿越甚大蘑境与你相逢OST」曲目页（08《菌权永铸》=Fungal Rule Everlasting）、
#     酷狗/Apple Music 制作名单（铁痕电台-MSR、DARKSTXR、Alec Justice、Javier Melo）、
#     原片简介（Malignant Hyphal Mass / 旧水坝 / 武陵 / 1.7「穿越甚大蘑境与你相逢」）。
#   核心判例：Arkhon Knight's Enfield / Archlight＝Arknights: Endfield；Metal Sky Radio＝Metal Scar Radio
#     ＝铁痕电台；Fungal Riley Everlasting＝《菌权永铸》；Jonathan Sukju of Dark Star＝DARKSTXR 的
#     Jonathan Sookdew Sing；world of rooms＝World o'Shrooms＝蘑境；Rogan and Josh Plays＝Roguenjosh Plays。
#   误译判例：used to love→以前特别迷（非「去爱」）；sick→太炸了（非「生病」）；double kick→双踩；
#     metal breakdown→breakdown（非「崩溃」）；makes them gacha→这才成了抽卡游戏；innocence→纯真（非「无辜的人」）。
#   回灌：ENDFIELD_BI_TERMS +11（曲名/电台/人名/频道名整名长键）；ENDFIELD_BI_CONTEXT +11（半名与通用词走英文锚定）；
#     ENDFIELD_MISSING_CHECK +2（曲名/电台名漏译体检）；EN_LINE_TERM_FIXES +7（英文行 ASR 残形）；
#     新片源 ENDO17_INFO + ENDO17_OVERRIDES_SRC + _RERUN["endo17"]（--endo17 一键重跑）；
#     新模式 endo-bi-en（bilingual 英上中下版式，复用 ENDFIELD_BI_* 两表）；
#     侧车 data/calib_sidecars/endo17_fungal_rule_bi_override.tsv（65 条逐 cue 终稿，9 条带英文参考行双行式；
#     #56 中文行仅 "RPG"、与源一致且无中文标点，按纯拉丁行规则跳过，不入侧车）。
#   回归：撤除 ENDFIELD_BI_TERMS 裸键「电台→电磁附着」（通用词误伤「铁痕电台」），
#     改由 ENDFIELD_BI_CONTEXT 的 electr(o/ic/ical) 英文锚定接续；实测成品复跑幂等 0 改动。
#   门禁：66 cue；序号/时间轴/空行 0 差异；中文行无残英；--endo17 复跑与终稿逐字节一致（SHA256）；
#     v2 --mode endo-bi-en 复跑幂等 0 改动；单体 --check OK（hard 0）。
# 2026-12-06 《How is Lily's Theme This GOOD (Wuthering Waves - Where Life Blooms)》三校（用户口径“二次校准”）
#   （221 cue；分 1–80/81–160/161–221 三段逐句复核；官方中文名 + 官方英文歌词逐句对照）。
#   净改 3 条文字：#8/#91 曲名跨 cue 漏「以」（《致…》→《致以无名的抗争者》）、
#     #50 官词 "Flowers let all the pain…" 漏主语「花」；另 #30 中文行补回 >> 标记，与源对齐。
#   官方依据：QQ音乐/酷狗《群星交错 音乐特辑 Vol.4》曲目页（词 Anderson、曲/制作 沐可Linda、
#     演唱 Elena Borroni，官方英文歌词全文）、Apple Music《致以无名的抗争者》《自无垠处归航之星》。
#   沉淀：BILINGUAL_TERMS +1（致无名的抗争者→致以无名的抗争者）；CONTEXT_MAP +2（Nameless Mart 补「以」、
#     Flowers…/Let's all the 补「花」）；WUWA_MISSING_CHECK +1（Nameless Mart 必现全称）。
#   门禁：221 cue；timestamp/reference/marker diff 0；missing（英文单语 ref）--mode wuwa --window 1 零命中；
#     --wuwa38lb 复跑与终稿逐字节一致（SHA256 相等、22517 B）。
# 2026-12-02 《How is Lily's Theme This GOOD (Wuthering Waves - Where Life Blooms)》二次校准
#   （221 cue；英文 ASR + 谷翻双语，中文在上/英文在下，CRLF 无 BOM，--mode bi）。
#   一校逐句重写全片 221 条中文行（与机翻源逐 cue 比对实测 204 条不同）；二校全片 221 条逐句复核，
#   净改 7 条（#24/#29/#46/#99/#149/#151/#172）。
#   官方依据：先约电台《群星交错 音乐特辑 Vol.4》曲目页（Where Life Blooms＝《花与生命之咏》，
#     Elena Borroni 演唱、沐可Linda 作曲）、2.4「轻掷欢呼之冕」/2.5「生命不灭的轻歌」官网版本说明
#     （七丘/露帕/卡提希娅/拉古那/今州/今汐/岁主「角」/黑海岸/守岸人）、3.3《自无垠处归航之星》、
#     2.4《致以无名的抗争者》。
#   核心判例：where life blooms＝花与生命之咏（非「生命绽放的地方」）；Ode to the Nameless Martyr＝
#     致以无名的抗争者（非「无名的玛尔塔/无名超市」）；Homecoming Star from the Unbound＝自无垠处归航之星
#     （非「无界归来之星」）；Rauna＝拉古那；Carteria/Septimont＝卡提希娅/七丘；
#     motif 统一「动机」（勿写「主题动机」，会被 motif 规则叠成「动机动机」）。
#   回灌：BILINGUAL_TERMS +18 条（曲名 3 组、地名人物 8 条、主播频道 2 条、残留英文专名 5 条）；
#     CONTEXT_MAP +7 条英文锚定歌词线（商店→风暴、破碎的地方→硝烟与血污、大脑回溯→芬芳抵达、
#     纯净的海花→解药、水一样香→瓶子、枪声开始响起→枪炮开始轰鸣、劳纳→拉古那）。
#   终轮回灌：modes.py +WW38LB_INFO/WW38LB_OVERRIDES_SRC + _RERUN["wuwa38lb"]（--wuwa38lb 一键重跑）；
#     侧车 data/calib_sidecars/ww38lb_life_blooms_bi_override.tsv（221 条逐 cue 终稿，含 >> 前缀）；
#     CONTEXT_MAP +1 幂等守卫（motif 锚，动机动机→动机）。
#   门禁：221 cue；序号/时间轴/英文参考行/空行 逐块比对 0 差异；无 ERROR 残留；
#     --wuwa38lb 复跑与终稿逐字节一致（SHA256 相等、22505 B）；规则层单跑 0 改动、无「动机动机」。
#   顺带修正：片源自适应日志原先 0 命中仍打印「已并入 ENDFIELD_BI_TERMS」，改为按命中分支输出。
# 2026-12-02 《Opera Singer Reacts: The Legend of Heroes - Trails of Cold Steel 3 OST Listen pt2》二校回灌
#   （1401 cue；英语 ASR + 谷翻中文，中文在上/英文参考行在下，UTF-8 无 BOM、CRLF 7004 行，--mode bi；
#     一校 698 条中文行改写；二校分三段 1–500/501–1000/1001–1401 逐句复核，再净改 12 条）。
#   官方依据：云豹《英雄传说 闪之轨迹III》中文化（绯之帝都海姆达尔、蔚蓝海都欧尔迪斯、欢乐都市拉克威尔、
#     巨硕黄昏、仲夏节）；任天堂官中《塞尔达传说 姆吉拉的假面》；Falcom「Super Arrange Version」＝超级改编版。
#   核心判例：#690–#691 机翻重复句去除；#6/#7、#410/#411、#995/#996、#1112/#1113、#1193/#1194 书名号不再跨 cue 切断；
#     Doomsday Stance＝Doomsday Trance 的 ASR 误听（同曲两次出现，统一《末日恍惚》）；Orice＝Ordis；
#     weathering waves＝Wuthering Waves；Husky by the Geek／marcomeatball 为专名，不音译。
#   沉淀：BILINGUAL_TERMS +37 条（梅祖拉的假面→姆吉拉的假面、奥迪斯→欧尔迪斯、拉奎尔→拉克威尔、
#     海姆多勒/海姆道尔/赫姆达尔→海姆达尔、大暮光→巨硕黄昏、酵母9/伊苏9/伊苏九→伊苏IX、冷之人→闪之轨迹、
#     超级编曲(版/版本)→超级改编版、死亡岩石→死亡摇滚、末日姿态→《末日恍惚》、独翼天使→片翼天使、
#     《疯狂侵蚀》→《狂气侵蚀》、《自豪的怨恨》/《骄傲的怨恨》→《高傲的怨恨》、patreon.com/markball→marcomeatball 等）；
#     曲名错形一律带书名号收键，破碎的心/廉价的陷阱 等通用语形不入裸键。
#   门禁：monolith 重建 --check OK（1117 Entity / hard 0）；合成样本 6 cue 全规则命中且无叠括号/叠「版」；
#     成品 1401 cue 时间轴·序号·空行 0 差异，ERROR 0。
# 2026-11-30 《목감기 환자를 6시간 동안 울게 만든 명조 워더링 웨이브 3.8 하이라이트》二次人工校准
#   （475 cue；韩语 ASR + 微软翻译双语，中文在上/韩语参考行在下，CRLF 无 BOM，--mode wuwa-ko；
#     一校净改 402 条中文行，二校逐句复核 475 条后再净改 9 条）。
#   官方依据：库街区 3.8 潮汐任务「予以明日的花束」剧情全文 + 本片画面烧录字幕逐点抽帧
#     （1:31 승무원님 / 2:36 리암을 위한 / 2:47 게임 시작 / 5:00 옆집 여자아이들 / 5:06 쏙 빼닮았네 /
#      8:39 죽음이에요 / 20:29 배가 너무 부르다 / 21:19 방송 뽀뽀）。
#   核心判例：#46「这位客人」→「乘务员先生」（승무원님，非 숙모님）；#76 官中第一人称「为我准备惊喜」
#     （不补「利亚姆」）；#139-141 母亲原话「男孩子可不要哭鼻子…」+ 利亚姆回应；
#     #143「魂都快哭出来」→「和利亚姆一个模子刻出来的」（리암이랑 쏙 빼닮았네）；
#     #202「开出了花」→「燃起火焰」（官中「身体燃起了火焰」）；#252「突然做起梦」→「编织着梦境」；
#     #460「你太嫩了」→「肚子太撑了」（배가 너무 부르다）；#472「送别」→「直播飞吻」（방송 뽀뽀）。
#   回灌：KO_TERMS +1（卡赞德拉→卡瓦莎）；KO_CONTEXT +35 条韩语锚定
#     （릴리야/릴리아→莉莉 6、장인 역할→战士 4、숙모원→乘务员 5、숙모님→乘务员先生 6、
#      카잔드라/카잔다→卡瓦莎 10、소금이에요→死亡 3、이사장→董事长 1）。
#   门禁：monolith 重建 --check OK（硬闸 0）；成品 475 cue / 40,453 B / CRLF 2,374 / 无 BOM /
#     中文行无韩文残留；序号·时间轴·韩文行·空行 0 差异；二校相对一校净改 9 条。
# 2026-11-30 《모르면 간첩 취급 당하는 명조 캐릭터 대사 맞추기 [난이도 극상]》二次人工校准
#   （297 cue；韩语 ASR + 微软翻译双语，中文在上/韩语参考行在下，CRLF 无 BOM，--mode wuwa-ko；
#     基线＝11-30 一校 …ko-微软翻译.校准.srt）。逐句复核 297 条，二校净改 12 条中文行：
#     #31 补「这节目里」/ #123 收金完毕 / #147 补「去什么去」/ #162 能称之为爱 / #167 辣椒 /
#     #168 对吧 / #268 两年→一段缘分 / #274-278 换官方台词 / #294 因为都是阿布。
#   官方依据：鸣潮 3.1「赠予雪中的你」官网 news/detail/4211（爱弥斯/罗伊冰原/星海/电子幽灵）、
#     3.1 剧情台词（「原点的光，由我们支撑」「我只希望你能轻松快乐地活着」
#     「我早已做好肩负责任的准备，我不后悔」）、库街区 WIKI（守岸人/阿布拉克萨斯/虚空/未知边界）。
#   核心判例：밥동명＝沉迷鸣潮（直播口播，语义推断）；화영해방＝火焰解放、번제인트＝燔祭坛
#     （直播口播，待官方复核）；피아노신＝彼岸之神（主播对守岸人的称呼，非官方称号）；
#     짬통배＝杂鱼 / 장태＝长泰 / 제나＝杰娜 / 기은＝基恩（观众/主播友人名，保留音译）。
#   回灌：KO_TERMS +8 条裸键（钢琴罪/明珠族/艾玛斯/艾梅斯/延武大莎/安赤级别/
#     Hunminjeongeum/明祖语首辅音）；KO_CONTEXT +30 条韩语锚定（초성→初声、쿠라→库洛、
#     연무→渊武、2년에 불과→一段缘分、수금 원료→收金完毕、피아노신→彼岸之神、
#     번제인트→燔祭坛、화영해방→火焰解放、밥동명→沉迷鸣潮、짬통배→杂鱼、장태→长泰、
#     아이마스→偶像大师、훈민정음→训民正音、에이매스→爱弥斯、명족→鸣潮、안척급→装懂级、
#     틴트→티읕、고추→辣椒、앵코→安可、아이돌 마트→偶像超市、플로로→弗洛洛、ABS→阿布、
#     누구 대사→谁的台词、장기를 둘→要放装置）；KO_MISSING_CHECK +11 条
#     （초성/별바다/보이드/원점/알 수 없는 경계/앵코/연무/훈민정음/피아노신/번제인트/화영해방）。
#   门禁：monolith 重建 --check OK（2,331,662 B / 23,138 行）；机翻源重跑 27 处文本改动、
#     明祖语首辅音/明珠族/守望者/钢琴罪/艾玛斯/Hunminjeongeum/延武大莎 残留 0；
#     终稿自检 0 处文本改动；成品结构 297 cue / CRLF 1,484 / 无 BOM / 34,257 B，
#     时间轴·序号·韩语行·空行 0 差异，>> 67/67。
# 2026-11-29 《Arknights: Endfield 1.6 OST - Si Boss Theme On Drums!》二次人工校准
#   （52 cue；英语 ASR + 微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--mode endo-bi；
#     基线＝11-29 一校 …zh-人工精校.srt）。逐句复核 52 条，二校净改 0 条，维持一校终稿。
#   官方依据：endfield.hypergryph.com/news/6094（1.6「丹青渡」六星干员「祀」，英文 Si）、
#     官方微博「祀」干员演示（巨兽代理人）、FF 系列官方简中《最终幻想》。
#   本片为 The8BitDrummer Twitch 打鼓直播 reaction，正文无游戏台词；专名层只有
#     Final Fantasy→《最终幻想》；标题层 Si→「祀」、Arknights: Endfield→《明日方舟：终末地》。
#   核心判例：raid/raiders＝突袭（raid）观众（非「21号的利率/掠夺者」）；
#     stream＝直播（非「溪流」）；A rod＝YouTube 会员 ID（保留英文，非「一根竿」）；
#     69 months＝会员月数；cut out＝断线（非「突然停了」）；
#     collapsed at you＝在你面前倒下（非「对你倒下」）。
#   回灌：ENDFIELD_BI_CONTEXT +19 条英文锚定（通用词一律参考行锚定，禁裸键）；
#     机翻源重跑 14 处文本改动（仅中文行）；一根竿/21号的利率/掠夺者/鼓点的节奏/溪流/
#     突然停了/对你倒下了/埃德·博利安/伊兹·邦妮/科迪·克罗布 残留 0。
#   门禁：monolith 重建 --check OK；重跑产物 52 cue / 时间轴·序号·英文行·空行 0 差异。
# 2026-11-28 《Violet Mizutsune, Kirin R Yato & The Monster Hunter Gang｜Arknights Theme Play｜TD-EX-1~8》
#   怪物猎人二期「泡影苍霆」实况二次人工校准（489 cue，英语 ASR + 谷歌翻译双语，
#   中文在上/英文参考行在下，CRLF 无 BOM，--ak；基线＝11-28 一校 …_calibrated.srt）：
#   逐句复核 489 条，净改 3 条中文行（#459 Holy [__]→「天哪 [ __ ]」/ #462 Zema alter→「凛冬异格」/
#     #466 中英混排补空格）；其余 486 条维持一校终稿。
#   官方依据：ak.hypergryph.com/news/0701（泡影苍霆/焰狐龙梓兰/雷狼龙S空爆/罗德岛隐秘队）、
#     news/8588（2026 复刻「麒麟R夜刀」）、PRTS 泡影苍霆·猎人笔记（反壳龟/影丝蛛/翔虫技/御龙/御轮）。
#   核心判例：Orchid=梓兰（焰狐龙梓兰简称）/ Catapult=空爆 / Popukar=泡普卡（Papuka/Popa/Paka=ASR 变体）/
#     Yato=夜刀、Kirinato=麒麟R夜刀 / Zema=凛冬（Zema alter=凛冬异格）/
#     stage=关卡（非阶段/舞台）/ lane=路线（非车道）/ block=箱子（非街区/堵塞）/ caster=术师（非脚轮）/
#     medic=医疗干员（非医务人员）/ range unit=远程位 / spawn=刷怪 / supercharged=强化 / Doctor=博士。
#   回灌：entities_part1 +空爆/泡普卡/夜刀/麒麟R夜刀/凛冬（梓兰扩 ak）；
#     AK_TERMS +Orit→梓兰；AK_CONTEXT +turtle→反壳龟、spider→影丝蛛、wire bug→翔虫技、weapon riding→御龙、
#     stage→关卡、lane→路线、block→箱子、caster→术师、medic→医疗干员、range unit→远程位、
#     spawn→刷怪、supercharged→强化、Doctor→博士、Orit/阻塞 锚定（全部参考行锚定，禁裸键）。
#   门禁：monolith 重建 --check OK（2,299,775 B / 22,790 行）；机翻源重跑 61 处文本改动、
#     奥里特/帕卡/弹射/阻塞/兰花/乌龟/车道/脚轮/街区/堵塞/产卵/增压/射程单位/医务人员/阶段/舞台 残留 0；
#     成品结构 489 cue / CRLF 2,444 / 无 BOM / 48,784 B，时间轴·序号·英文行·空行 0 差异。
#   已知边界：#466/#470 Wong、#469 Monster Hunter 是主播名字梗，保留英文；脚本裸键按历史判例不改（未强改全局表）。
# 2026-11-28 《Genshin Vs Wuwa OFFICIALLY Dies…》抽卡论战片二次人工校准
#   （339 cue，英语 ASR + 谷歌翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwa40vs）：
#   逐句复核 339 条，净改 4 条中文行（#35 名声→恶名 notoriety / #38 作为→成长 ASR drawing=growing /
#     #63 去冗余「又」/ #303 补「会」）；其余 335 条维持一校终稿。
#   官方依据：原神/鸣潮/白银之城（Silver Palace）/新联邦/拉海洛/黎那汐塔/库洛游戏/米哈游；
#     #90 "a Gundam" 是作者比喻，译「高达式机甲」，不强行替换 4.0 官方名「隧铠」。
#   沉淀：BILINGUAL CONTEXT_MAP +notoriety→恶名、didn't really do much drawing→没有太多成长（英文锚，禁裸键）；
#     modes.py +WW40VS_INFO/OVERRIDES_SRC + 注册 wuwa-40vs/--wuwa40vs；侧车 339 条终稿。
#   门禁：--wuwa40vs 从原始机翻重跑与人工终稿逐字节一致（37,132 B、CRLF 1,694、无 BOM、cue 339）。
# 2026-11-27 《라디오처럼 듣는 명조 중국개발자 인터뷰 (공포주의)》韩语反应片二次校准
#   （864 cue；韩语 ASR + 谷歌翻译双语，中文在上/韩语参考行在下，CRLF 无 BOM；
#     基线＝11-27 一校 …ko-谷歌翻译_calibrated.srt；二校净改 5 条中文行：153/338/460/543/787；
#     时间轴·序号·韩文行·空行 0 差异，CRLF 4319、无 BOM）。
#   官方依据：游戏葡萄 2026-11-21 专访《独家对话库洛：〈鸣潮〉的2027，选择「地狱开局」》
#     ＋鸣潮 4.0 官方名词（永明的烬焰/新联邦/旧联邦/隧铠/隧者/辛吉勒姆/爱弥斯/莉莉/达妮娅/菲比）。
#   核心判例：#153/#460 몽주＝梦州（非鸣潮）；#338 영혼을 밝힐 붓＝照亮灵魂的画笔（非灯光）；
#     #543 시과 선생님＝西瓜老师（敬称）；#787 이주년＝二周年（非泛称周年）。
#   回灌：KO_TERMS +Head Eternity Revealed/Exo Strider/Sigillon/西吉尔姆/明州风化波/明州守望夜/
#     神行者/斯特莱德/梅卡登/印记火流浪者/路西尔/林内/林奈/菲碧/马塔姆；
#     KO_CONTEXT +몽주→梦州、영혼을 밝힐 붓→画笔、메카 스트라이더→隧铠、메카든→机甲、
#     시길룸 불방랑자→辛吉勒姆就是漂泊者、루시엘→露希尔、린내/린네→琳奈、피비→菲比、
#     시과 선생님→西瓜老师、이주년→二周年；
#     KO_MISSING_CHECK +梦州/隧铠/隧者/辛吉勒姆/永明的烬焰/菲比/西瓜/云云云/西瓜老师。
# 2026-11-27 《【鳴潮】廃虚がインフレしすぎ! 海外で賛否! コンテンツを廃止するべき？》日语实况二次校准
#   （219 个序号 / 218 条有效 cue / 1093 行；基线＝11-27 一校 …ja-人工精校.srt；
#     二校净改 10 条中文行：62/67/85/108/144/147/156/160/170/187；
#     时间轴·序号·日文参考行·空行 0 差异，CRLF 1093、无 BOM）。
#   官方依据：2.6 公告（冥歌海墟/再生海域-海隙/湍渊/焚烬/焚潮）、3.5 秧秧·玄翎档案、
#     3.6 清宵档案、3.8 冥歌海墟当期信物（明镜-虚湮/巧技-电磁/炬火-气动+声骸/同奏）。
#   核心判例：#62「原例」=玄翎（明镜只给秧秧·玄翎/千咲）；#67「聖唱」=清宵（非声骸技能）；
#     #147/#156/#170「わに任せる」=我に任せる=交给我（非鳄鱼）；#85「がり入り」=ガチ入り=认真打。
#   回灌：JA_TERMS +浮游阿尔玛/漂浮阿尔玛/魔像君/傀儡君/哥雷姆/戈雷姆→浮灵偶/浮灵魔像、
#     Verina/贝里娜/贝琳娜→维里奈；JA_CONTEXT +廃墟→冥歌海墟、キャズム→海隙、アビス→湍渊、
#     贈り物→信物、延長ゲージ→焚烬槽/焚潮（含延伸量规）、近畿の怪域→禁忌海域、
#     逆境透→逆境深塔/深境区、起動→气动、恩外→声骸、電磁→电磁效应、同窓→同奏、
#     拒滅→虚湮（含抑制效应）、聖唱→清宵（含念诵）、原例→秧秧·玄翎、
#     わに任せる→交给我（含把它留给鳄鱼）、日向っこ/雏田→向阳小姑娘、がり入り→认真打
#     （全部日语行锚定，禁裸键）。原始谷翻回归：34 处文本改动，序号/时间轴/日文行 0 差异。
# 2026-11-27 同片三校（逐帧硬字幕重写）
#   （以画面内嵌日文硬字幕为准重写日文行；0–490s 有对白硬字幕、490–897s 仅 UI、897–909s 片尾字幕；
#     219 序号 / 218 条有效 cue / 1093 行不变，时间轴 0 差异，CRLF 1093、无 BOM、29,340 bytes；
#     中文净改 21 条：34/37/38/43/44/58/62/63/65/68/85/93/94/97/99/101/103/107/108/121/138）。
#   核心判例：緋雪（非雏雪）、玄翎（非秧秧·玄翎）、忌炎（非辅助位）、心（非正经编队）、琳奈（非认真打）、
#     逆境深塔深境之塔4层（非深境区）、副C用常驻角色（非副C向编队）、SSS（非SS）、协和破坏、这次的9层。
#   回灌：JA_CONTEXT +リンネーいりなら→琳奈入队、シンの編成用→心的编队、忌炎は現環境→忌炎、
#     サブアタッカー恒常→副C用常驻角色、今回の9層→这次的9层、SSS→SSS、伸びづらくなった→更难涨、
#     苦情の投稿→抱怨帖、公式reddit→官方Reddit、クリアが得意→擅长通关、
#     インフレとフロートアルマ→膨胀和浮灵偶、炎潮ゲージ→焚烬槽、気動ダメージ→气动伤害、
#     緋雪/雛雪→绯雪、玄関境/玄翊→玄翎、協和破壊→协和破坏；逆境透の中央→深境之塔。
#   成品复跑 --mode wuwa-ja 0 改动；硬字幕文本字符级覆盖 2837/2837、ratio 1.0。
# 2026-11-27 同片对轴版时间基准修正（60fps 帧时码）
#   用户写的 `00:00:00:44` = 第44帧 = 0.733s；`00:00:01:30` = 1s+30帧 = 1.500s（正是0s版首条）。
#   仅 cue1 起点 1.500→0.733、end 保持 2.500；其余 242 条保持 0s 版硬字幕段起点，不做全片平移。
#   首条 0.733–2.500、末条 904.5–909.5；243 cue、29,880 bytes、CRLF 1,214、无 BOM；实拍首条在 0.735s 出现。
# 2026-11-28 同片对轴版二次时间修正（第二条起前移 1s）
#   cue1 起点 0.733 不动、终点 2.500→1.500（与第二条新起点相接，防重叠）；cue2–243 全部 −1.000s。
#   首条 0.733–1.500、第二条 1.500–5.500、末条 903.5–908.5；243 cue、29,880 bytes、CRLF 1,214、无 BOM。
# 2026-11-27 《JP VTubers LOCKED IN As Endfield Shows PEAK!!!｜Arknights: Endfield Dev Log 2.0》
#   日语反应片二次人工校准（248 cue，EN 谷翻双语，中文在上/英文参考行在下，CRLF 无 BOM，--mode endo-bi）：
#   官方依据：终末地 2.0「穿越甚大蘑境与你相逢」前瞻特别节目（小刻＝刻俄柏、蜜饼、旧水坝、米米诺、
#     武陵新闻早知道、战争回响、方兴！竞技大会！、秘境行者特别篇「蘑菇秘话」、「幸运胡萝卜」的妙趣游乐）
#     ＋2.0 篇章「基石」PV（阿达希尔、阿莱克琉斯、造主/万灵存在之基石、文明地带、塔卫二与泰拉）。
#   二校净改 28 条中文行（#10-11/#14/#17/#42-43/#75-76/#102-103/#111-112/#132-133/#153-154/
#     #193-196/#206-207/#228/#233/#241-244）：11 条只有「。」的 cue 填成承接前句的实词，
#     另有 2 处按官方引文校正（「新生的文明迟早会」「万灵存在之基石」）；
#     结构 248 cue / 1229 行 / 时间轴·序号·英文行·空行 0 差异。
#   回灌：ENDFIELD_BI_TERMS +瓦鲁巴林/瓦鲁巴琳/蜂蜜华夫饼/加特林机枪/迷人的探险家/蘑菇金翅雀/
#     购物竞技场/伽玛车/伊克洛斯/Kei-chan/Keobe/Warubarin/Sancta/Icleus/Ryo News/新食町/
#     传递无人新闻/光伏发电/支持男性的基金会；ENDFIELD_BI_CONTEXT +High Dam→旧水坝、Sancta→萨科塔、
#     Hoko Arena→方兴！竞技大会！、Jōbutsu→造主、Crescent Moon→暴虐者、Gamma car→玩具车、
#     civilized area→文明地带、Manager→管理员、Kei-chan→小刻（英文锚定，禁裸键）。
# 2026-11-26 《I Analyzed Arknights Endfield’s New Design Controversy》二次人工校准
#   （385 cue，EN 原声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--mode endo-bi）：
#   官方依据：终末地官网 operator（Yvonne/伊冯、Last Rite/别礼、Warfarin/华法琳）、
#     wiki.biligame/zmd（Liberi/黎博利）、HSR 3.x（Amphoreus/翁法罗斯）。
#   二校净改 13 条中文行（#30-31/#99/#122-123/#130/#188/#238-240/#303/#372-373）；
#     时间轴·序号·英文行·空行 0 差异。
#   回灌：ENDFIELD_BI_TERMS +Anfield/Stormy Enfield/Storm Waves/Rushing Waves/Liberi/Liberia/
#     Karanta/Empyrius/hoyofide 系/woofied 系/Hoyoslop/Nike scum/Snowbreak/Gach community；
#     ENDFIELD_BI_CONTEXT +Ivan→伊冯、利比里亚→黎博利、耐克渣滓→妮姬垃圾、《奔波》→《鸣潮》（英文锚定，禁裸键）。
# 2026-11-26 《WHO LET ARKNIGHTS MUSIC COOK THIS HARD？？？｜Arknights Music React》音乐 reaction 二次校准
#   （1269 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--ak 通路）：
#   官方依据：明日方舟/终末地国服与 PRTS、塞壬唱片、危机合约赛季名（寻昼行动/起源行动/净罪作战/利刃行动）、
#     音律联觉 2026「昔时我见」、能天使/史尔特尔/莱万汀、蒙塔山工作室/悠星/鹰角网络、边狱公司/月亮计划。
#   本轮二校净改 8 条中文行（#72/#462/#540/#561/#774/#837-838/#849）；结构 1269 cue / 6344 行 /
#     时间轴·序号·英文行·空行 0 差异。
#   回灌：AK_TERMS +Laevatain/Levatain/Levitane/Levatane→莱万汀、Monster Siren→塞壬唱片、
#     Studio Montagne→蒙塔山工作室、Yostar→悠星、Project Moon→月亮计划、Ambience Synesthesia→音律联觉、
#     Tower of Fears/the Prince→Tower Fierce、Arc Knight/Artzknights→明日方舟、
#     林布公司/Limbo Company/Limbs Company→边狱公司、怪物海妖→塞壬唱片、Exia→能天使；
#     AK_MISSING_CHECK +8 条漏校体检（只报不改）。
# 2026-11-24 《How NOT to Respond to Criticism as a Content Creator》3.8 争议复盘二次校准
#   （1001 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，bi 通路）：
#   官方依据：3.8「旧梦凋零的百合」、休闲活动「第二索拉：未名之梦」/第二索拉学院、莉莉/格姆/
#     爱弥斯/漂泊者/共鸣者战争/新联邦/索拉里斯/灵魂列车；《卡厄思梦境》（Chaos Zero Nightmare，
#     WeGame 国服页与官方账号 2026-05-27 公推简中名）。
#   二校净改 31 条中文行（#24/#154/#279/#292/#303/#537/#544/#555/#574-575/#772/#789-790/
#     #819/#836/#892-893/#909-910/#917-919/#929-930/#934-936/#956-960）；时间轴·序号·英文行·空行 0 差异。
#   回灌：BILINGUAL_TERMS +Watery/Wering/Withered Waves→鸣潮、JPDUB→日语语音包；
#     CONTEXT_MAP +Second Coming of Solaris→第二索拉（负向后顾 Academy）、Ryuku 全系 ASR 形→Ryuku
#     （龙老师/龙久/龙鹤/龙卡尔/龙光/龙宫/琉球，英文锚定禁裸键）、PNG form→静态图片、the Glaciers→吹捧者、
#     Chaos Zero Nightmare→《卡厄思梦境》；EXCLUDE_CONTEXT +琉球（冲绳语境回滚）、英伟达（stock 语境回滚）、
#     抽卡游戏（gacha 泛语境回滚）；WUWA_MISSING_CHECK +第二索拉/Ryuku 两项。
#   门禁：monolith 重建 hard 0，复跑 43 处术语改动全为预期；--check OK。
# 2026-11-24 《Kuro Games Keeps Traumatizing Gigguk》鸣潮 3.4/3.6–3.8 混合 reaction 二次人工校准
#   （620 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwa38g）：
#   官方依据：3.8 联邦城/莉莉医生/调香师、3.7 梦州/心月狐/朝月会/玲珑球/锁暝/岁主、
#     3.4 洛瑟菈（Lucilla）；Balinaphora 的 ASR 形→巴利诺拉、Jer/Jouer→岁主「角」。
#   二校净改 14 条中文行（#37/#321-322/#343/#346/#384-385/#401-403/#445/#453/#460/#484）；
#     三校依 B 站官中 PV（穗穗「重明」/景燃「问神」/锁暝「契阔」）再改 10 条
#     （#163/#176/#178/#214/#260-261/#385/#412/#430-431：万川奇珍会/昭明商会/穗穗/阿景/心绝/正道）；
#     结构 620 cue / 3099 行 / 时间轴·序号·英文行·空行 0 差异。
#   回灌：CONTEXT_MAP 收 gilded ball（英锚）下 鎏金球→玲珑球、Valinafura→巴利诺拉；
#     新增 --wuwa38g 一键重跑（侧车 620 条，含 >> 前缀）；monolith 重建 CHECK OK，
#     --wuwa38g 复跑与 v2 逐字节一致（52,511 字符）。
#   边界：雪家/Howling/Isra/Ba 无官方中文来源，维持音译。
# 2026-11-24 《They REVEALED New Federation Gameplay For Wuthering Waves!》鸣潮 4.0 新联邦实机 reaction 二校
#   （251 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwa40reveal）：
#   官方依据：4.0 年度篇章「永明的烬焰」、新联邦/旧联邦城市、穿戴式机甲「隧铠」、
#     深海模式、共鸣解放、漂泊者、露希尔/小沧龙、PV《在普罗米厄的怀抱下》；
#     《星球大战》塔图因/莫斯艾斯利、EA《圣歌》、亚瑟·摩根。
#   二校净改 11 条中文行（#20/#33/#46-47/#103-104/#136-137/#169-170/#235）；
#     结构 251 cue / 时间轴 0 差异 / 序号·英文行·空行 0 差异。
#   回灌：BILINGUAL_TERMS +Underwater mode→深海模式、Sigila/Sigil mech→隧铠机甲、
#     Grauroth→小沧龙、Tatooine/Tatwine→塔图因、Moss Eisley→莫斯艾斯利、Anthem 2.0→《圣歌 2.0》等；
#     CONTEXT_MAP +in the arms of the wing/wind→普罗米厄、dragon 语境→小沧龙、Liberation→共鸣解放；
#     新增 --wuwa40reveal 一键重跑（侧车 251 条）；monolith 重建 CHECK OK。
# 2026-11-21 《Star Rail Player REACTS To ALL Wuthering Waves Cinematic Shorts》全短片 reaction 二校
#   （636 cue，英声+谷歌翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwaall）：
#   官方依据：《致新世界》/《今昔》/《狂欢序章》/《转校生》/《拯救》/《寻心》官方题名与 3.x 角色/地名口径。
#   首轮 481 条重写；二校净改 23 条（片名《致新世界》、岁主「角」、断句归位 #183-184/#198-200/#416-417/#616-617）。
#   回灌：新增 --wuwaall（侧车 636 条）；BILINGUAL_TERMS 收 岁主角/佩纳科尼/月醒节/柯莱塔/声骇/今洲；
#     CONTEXT_MAP 收 As Fate Destined/Prologue to the Carnival/Exchange Student/Hissing Trail/Hestia/golden ball/Exostrider/Guardian Ju/Montelli；
#     WUWA_MISSING_CHECK 增 10 条体检项；engine.process 增 zh_first（跳过语言探测，防 "Jan。" 全角句号误判）。
#     门禁：--wuwaall 复跑与 v2 逐字节一致（除 dst 名），时间轴 SHA256 53BF214983FC6D90。
# 2026-11-21 《HOW DOES KURO KEEP DOING THIS?!?》鸣潮 4.0 IGN 实机演示 reaction 二校
#   （148 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，bi 通路）：
#   官方依据：4.0 年度篇章「永明的烬焰」、新共鸣者「安娜」「露希尔」、穿戴式机甲「隧铠」、
#     新地区「新联邦·布法罗山脉」；3.8 与 P3R 联动人格面具「塔纳托斯」。
#   二校净改 5 条中文行（#9/#10/#28/#63-64）；结构 148 cue / 时间轴 0 差异 / 序号·英文行·空行 0 差异。
#   回灌：Everbrite→永明、Embers of the Everbrite→永明的烬焰、Len and Mor→琳奈和莫宁、
#     Mecha Suit→隧铠、Buffalo Mountains→布法罗山脉；Wu/Rena/Thanos/IG 一律走 CONTEXT_MAP
#     参考行锚定（禁止裸键），Anna 仅进 WUWA_MISSING_CHECK 体检；EN_ASR_SPLIT_FIXES 增 8 条 ASR 修正。
# 2026-11-19 《A HAPPY ENDING？! 3.8 Lily Main Story Quest FINALE REACTION》二次校准 + 3.8 终章术语/断句修复
#   （2534 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwa38h）：
#   官方依据：库街区 3.8 主线「予以明日的花束」剧情全文（1287 行，角色：台词）+ 既有 canon 译名口径。
#   一校（v1）成品 2534 cue 全量复核，二校净改 65 条中文行；结构 2534 cue / 时间轴 SHA256 5651E87B… / 序号·英文行·空行 0 差异。
#   核心判例：哨兵→岁主（#1270/#1442/#1520/#1920/#2509，官方 1219/1389/1466 对位）、元共鸣者→梅塔的共鸣者（#2195）、
#     预告片党→唱衰者（#2488）、President Lucila→洛瑟菈校长（#2295）、里斯比特大人→里兹比特勋爵（#172）；
#     断句归位 #2126/2127、#2146/2147、#2162/2163、#2313–2315、#2348–2350、#2428/2429、#1762–1764；
#     错译修复 #1272「看着吧」、#1499「条件另说」、#2155「我不会让你走」、#1883–1885 记忆代价段。
#   回灌：新增 --wuwa38h 一键重跑（侧车 2534 条）；engine 增 bi_override_preserve，覆盖时按原行还原 >> 形态（481 条）。
#   门禁：--wuwa38h 复跑与 v2 逐字节一致（除 dst 名）、时间轴/序号/英文行/空行 0 差异、>> 481 条形态保持。
# 2026-11-19 《Wuthering Waves 3.8 literally broke me》二校 + 3.8 完整片术语回灌
#   （7045 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwa38b）：
#   基准＝11-19 v1 人工校准成品（7045 cue / 672579 B）；全量扫描+分段复核，净改 58 条中文行（含 7 条 >> 形态补齐）。
#   官方依据：库街区 3.8 主线「予以明日的花束」剧情全文、3.8 角色档案/版本页、鸣潮角色列表。
#   核心判例：露西拉/露西尔→洛瑟菈（校长，非议长）#6590–6622；加尔布琳娜→嘉贝莉娜 #6922；西格莉亚→西格莉卡 #6866/6870/6871；
#     卡桑德拉→卡瓦莎 16 处；元共鸣者→梅塔的共鸣者 #6443/6445/6520；是它→是梅塔 #6167；哨兵→岁主 #6105；
#     安娜夫人→安娜小姐 #6382；金州→今州 #4233/4243/4355；卡内拉/卡内雷拉→坎特蕾拉 #6377/6379；
#     皇帝→英白拉多 #890；迪娅/迪娜→达妮娅 #698/3959；阿比→阿布 #5487/5680；象牙和乌木守门人→白色和黑色守门人 #2609；
#     广播词归位 #2804–2806；填充任务断句 #6961–6963；声骸 #1621。
#   回灌：新增 --wuwa38b（侧车 7045 条整行覆盖）；BILINGUAL_TERMS +西格莉亚/加尔布琳娜系；CONTEXT_MAP +Imperator→英白拉多/皇帝、
#     Ginto|Jingo→今州、Lady Anna→安娜小姐、Ivory and Ebony gatekeepers→白色和黑色守门人。
#   门禁：--wuwa38b 复跑与 v2 逐字节一致（sha256 ec733e18…）；7045 cue / 35,224 CRLF / 无 BOM；序号·时间轴·英文行 0 差异。
# 2026-11-19 《Arknights: Endfield COULD Win Game Of The Year?》二校 + TGA/终末地术语回灌
#   （244 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--endobi）：
#   基准＝11-19 一校成品（244 cue / 27150 B）；四段（1–61/62–122/123–183/184–244）逐句复核，净改 6 条中文行。
#   核心判例：官方全名《明日方舟：终末地》跨 cue 去重（#1/#2）；#57 补「终末地」；#114「最后筹码」；
#     #164/#211《侠盗猎车手 VI》；海猫头衔「制作人」；TGA 2026 提名名单（怪物猎人：旅人/燕云十六声/异环/宝可梦冠军）。
#   回灌：Entity 海猫扩 endobi+tga26、怪物猎人：旅人/宝可梦冠军/侠盗猎车手 VI/风骚律师/弹丸论破/Arkpedia.net/TGA；
#     ENDFIELD_BI_TERMS +4 直键、ENDFIELD_BI_CONTEXT +6 条、ENDFIELD_MISSING_CHECK +10 条、TGA_TERMS +1 条。
#   门禁：verify 6 zh diffs / 0 结构差异；length 0 超限；audit high 0；--endobi 幂等 0；terms-check 0 隐患。
# 2026-11-19 《AN INSANE NEW CAST! Xlice Reacts to Wuthering Waves Version 4.X Drip Marketing》二校 + 4.0 前瞻术语回灌
#   （732 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwa40）：
#   基准＝11-19 一校 …zh校准.srt（732 cue / 3660 行）；四段（1–183/184–366/367–549/550–732）逐句复核，净改 38 条中文行。
#   核心判例：Shiao→清宵（3.6，audit 实证）；Tacet Field→无音区（#265-266 保留“叫错再纠正”的语感，与声痕分层）；
#     Luciel→露希尔（#414-418/#686 读音讨论处保留 Lucilla/Luciela 拉丁）；Samosis→塞谬塞；Buling→卜灵（ASR bullying）；
#     sixing/sicking→六命；Astrite→星声；七条 4.0 标语按官方原文归位（玫瑰与妄欲/真实与假象/缄默与锋芒/明日与谎言/罪血与净雨/幽浮与烂漫/朽骨与旧梦）。
#   回灌：BILINGUAL_TERMS +七角色错形/标语/术语；CONTEXT_MAP +Gordia/Luciel/Samosis/Buling/Shiao
#     （常用名 Anna/April/Karen/Ia 不设 ctx，只进体检）；WUWA_MISSING_CHECK +18 条；新增 --wuwa40 一键重跑（侧车 732 条）。
#   门禁：时间轴·序号·英文行·空行·行数 0 差异；--wuwa40 复跑与 r2 逐字节一致；monolith 重建 CHECK OK。
# 2026-11-19 《I Didn't Expect The Wuthering Waves Dating Simulator to be THIS GOOD!》二校 + 3.8「第二索拉：未名之梦」术语回灌
#   （1407 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--wuwasol）：
#   基准＝一校成品【中文精校】…srt（138733 B / 1407 cue）；六段（1–235/236–470/471–705/706–940/941–1175/1176–1407）逐句复核，
#   净改 26 条中文行（含 #234/#381 说话人标记归位）；结构 1407 cue / 时间轴·序号·英文行·空块·CRLF·BOM 零差异。
#   核心判例：曲名《我将荣耀地陨落》→《愿戴荣光坠入天渊》（卡提希娅 2.2 EP 官中）；
#     学院徽章→学院徽记（活动货币）；天马地产→天马集团（Celestial Steed Corp./天馬グループ）；
#     活动名补全《第二索拉：未名之梦》；豆/沫断词、轻咬下巴→轻敲下巴、
#     “既然她也没再坚持”否定误译→“这么坚持”等 16 处断句/语义修复，另补回 #234/#381 的 >> 标记。
#   回灌：BILINGUAL_TERMS +旧曲名/学院徽章/天马地产/未书写之梦；
#     WUWA_MISSING_CHECK +Second Solaris/Unwritten Dreams/Cheer Cardia/Rococo/Booling/
#     Celestial Steed/With Glory I Shall Fall/school badges；新增 --wuwasol 一键重跑（侧车 1407 条）。
#   门禁：verify OK（1407/1407，结构 0 差异）；terms-check 0 新增互咬；missing --mode wuwa 仅白名单误报；幂等复跑 0 改动。
# 2026-11-19 《JP VTubers Experience PEAK Endfield!!! ... Chapter 2 Part 4》二次校准 + 日语术语回灌
#   （982 cue；ja_auto + 微软翻译，中文在上/日文参考行在下，CRLF 无 BOM，--jpe）：
#   基准＝11-18 一校成品 …_人工校准.srt（121581 B / 982 cue）；五段（1–200/201–400/401–600/601–800/801–982）
#   逐句复核，净改 10 条中文行；结构 982 cue / 时间轴·序号·日文行·空块·CRLF·BOM 零差异
#   （时间码 SHA256 e49585f4ddb924a83b57994381a62742a980a43089c46ad16eb2c19fa5331386）。
#   核心判例：#61/#62「奥」→诀；#334 补“应龙”特勤队；#833/#838「急速文明」→前文明；
#     #841/#847/#852/#853 管理员以源石对抗“被放逐者”、却被源石免于消亡；#889「シル」→祀（不是阿达希尔）。
#   官方依据：官网 1.4「向渊行」/ BWiki 武陵篇 / NGA 1.4 剧情引文（“即使是前文明的造物……”）。
#   回灌：JA_ENDFIELD_TERMS +塔罗牌/塔洛斯数字形→塔卫二/五；JA_ENDFIELD_CONTEXT +奥义/奥屋/神秘/谜/秘技→诀、
#     シル→祀（排除アルダシル）、聂斯→聂菲斯、急速文明→前文明、教约→协议、懲域/学科领域→超域、
#     食物营地/餐营/食营→侵蚀、断剑道/断剑拳→谈剑堂、天师杭→天师桩、李金→李织烟；
#     移除旧裸键「叹→唉」（会误伤“叹了口气”），はあ 仅按带标点的独立拟声处理。
#     新增 JA_ENDFIELD_MISSING_CHECK（24 条，日语正则锚日文参考行，jpe 专用）。
#   存疑不改：李织烟号（リージン号）/ 苏达努斯·纳克拉比 / 梅洛琪亚 / 卡丽 / 艾法利斯 / 克蕾莎。
#   门禁：verify OK（982 cue / time SHA e49585f4… / JA diff 0 / CRLF / 无 BOM / 末尾换行）；
#     terms-check 0 新增互咬；missing --mode jpe --window 1 锚定数 > 0；audit 旧片零新增。
#   戒律：奥义/神秘/谜/急速文明/教约/食营 禁裸键；シル 必须带アルダシル 负向断言。
# 2026-11-18 《鸣潮 4.0 Reaction：漂泊者被守岸人背叛》三校（同片续校，精校 → 精校v2）+ 4.0 专名回灌
#   （440 cue，英声+微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，bi；本条为 _doc 重构后补记）：
#   基线＝精校.srt（49807 B）；净改 12 条中文行；结构 440 cue / 时间轴·序号·英文行·空行·>>·CRLF·BOM 零差异。
#   核心判例：苍龙→青龙（Azure/Azer Dragon，瑝珑七位岁主合体，#173/#226）；路标→引路石（Waystone，#204）；
#     变革的黎明→一切改变的开始（dawn of change 沿用既有官方译法，#156/#166）；新联邦跨 cue 断行归位（#46/#47）；
#     秧秧→秧秧·玄翎（3.5 SP 官方全名，#377）；Ching Sha→清宵（脚本既有键，#421）；
#     Men Xiao 无官方中文可证，按句意泛化「那段剧情」，不臆造译名不建键（#306）；口吃语序理顺保留原视频口误（#25）。
#   回灌：CONTEXT_MAP +2 条（Azure/Azer Dragon+苍龙→青龙、way stone(s)+路标→引路石；
#     裸键「苍龙」「路标」是普通词，禁入扁平表）；英文专名键 Azure Dragon/Azer Dragon→青龙、Waystone(s)→引路石 在扁平表。
#   保留项：Naru（爆料者 ID）拉丁保留；海岸警卫队（守岸人早期命名史实）EXCLUDE_CONTEXT 保护；4.x/3.x/SP 缩写原样。
#   门禁：verify OK[bi]（content 12 / timestamp·reference·marker 0）；v1 干跑命中 7 条规则、v2 干跑 0 改动（幂等）。
# 2026-11-18 《The Amiya Dance Is a Breakup Song. Here's the Full Story｜Arknights CN》二次校准 + 术语回灌
#   （204 cue，英声 + 微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM，--ak）：
#   基准＝11-17 一校成品 …_已校准.srt（22215 B）；分 4 段（1–51/52–102/103–153/154–204）逐句复核，
#   净改 39 条中文行，全部为断词/搭配/上下文衔接（无名词错、无漏译）；结构 204 cue / 时间轴·序号·英文行·CRLF·BOM 零差异。
#   核心判例：灵魂/画师→灵魂画师；鳄鱼/舞→鳄鱼舞；歌/词→歌词；完整/回复→完整回复；七大短/视频 App→七大短视频 App；
#     天才狂人→癫狂天才（unhinged genius）；就扎得有点太准→就有点太扎心；陈雪/凝→陈雪凝；7700/万→7700 万；
#     崩坏/3→《崩坏3》；哭了七年→这一哭就是七年；为它伤心不起来了→没法为它伤心了；初音未来/到→从初音未来到；
#     两亿/年→两亿年；地球Online 新/赛季→“地球Online 新赛季”；DJ/版→DJ 版；一/句“AI”→一句“AI”；是/的→是的；
#     分手/歌→分手歌；中国短/视频应用→中国短视频应用；更/癫→更癫的。
#   官方依据：原视频简介 SOURCES & CREDITS（Jiuren 疚刃 BV16Vap6yEGP / Bingxu 冰嘘 BV1opHK6TE8T /
#     JinRey 阿洛娜舞源头 / Chen Xuening 陈雪凝《绿色》2019）；蔚蓝档案国服官网「阿洛娜」；PRTS 阿米娅；
#     方舟 SideStory「生于黑夜」（Darknights Memoir）。
#   回灌：AK_TERMS +19 键（尤伦/约伦/Yoren/Yoden→疚刃，Bing Shoe/Bingxiu→冰嘘，Jin Ray/Jinray→JinRey，
#     阿梅娅/Ameia→阿米娅，蓝色档案→蔚蓝档案，夸伊修/Kuaishou→快手，崩坏冲击→崩坏3，Minecraft→我的世界，
#     Liusu→《绿色》，地球在线→地球Online，鳄鱼大叔/Uncle Croc→鳄鱼叔叔）；
#     AK_CONTEXT +7 条（feed→信息流、baseline→贝斯线、Bingxiu→冰嘘、Arona→阿洛娜、Dark Knights→《生于黑夜》、
#     Chun Shui→陈雪凝、Team Fortress 2→《军团要塞2》）；AK_MISSING_CHECK +7 条（Amiya/Darknights Memoir/
#     Blue Archive/Arona/Clementia/Chen Xuening/Uncle Croc）；ENTITIES +7（疚刃/冰嘘/JinRey/阿洛娜/地球Online/
#     鳄鱼叔叔/陈雪凝，仅元数据）。
#   戒律：绿色/医生/饲料/基线/骑士/黑暗/冰秀/阿罗娜/春水/要塞2 一律禁裸键；医生由既有 doctors? 锚覆盖，
#     不再重复添加；Dark Knights 跨 cue 断行（#110“Dark”/#111“Knights.”）只登记 MISSING_CHECK，不拼跨行正则。
#   门禁：verify OK[bi]（content 39 / timestamp·reference·marker 0）、LENGTH OK（0 超限，最宽 18.0）、
#     audit 扫 1 白名单拉丁 13 处、扫 2 佐证误报 1 处（《Chubby Amiya Dance》原名）、扫 3 2 处（跨 cue/原名）。
# 2026-11-17 《Is This What Endfield's Endgame Should Be About?》三校（同片续校，zh-二次校准 → zh-三次校准）：
#   基线＝11-16 二校成品【字幕】…zh-二次校准.srt（108058 B / 1013 cue / 中文在上 / 纯 CRLF / 无 BOM），不回滚；
#   三段（1–350 / 351–700 / 701–1013）逐句通读 + 官方简中取证 + 漏译启发式扫描。
#   净改 5 条中文行，全部为 BOSS 名名词漏校：#130 特里亚戈洛斯→三位一体、奈弗雷特→聂菲斯；
#     #186 特里亚戈洛斯→三位一体；#187 奈弗雷特→聂菲斯；#188 阿拉·克雷奥斯→阿莱克琉斯；
#     #198 鲁阿尼→阮一。官方依据：endfield.wiki.gg 简中栏（Triaggelos=三位一体 /
#     Nefarith=聂菲斯 / Alleikhreos, Chiliarch=阿莱克琉斯，千夫长 / Ruan_Yi=阮一）。
#   核验：漏译启发式 0 真异常（31 处候选均为跨 cue 分句）；audit 扫 1 仅 3 处白名单拉丁
#     （Surf/twitch/Genesis）、扫 2 已佐证 0、扫 3 5 处跨 cue 正常分布；
#     --endobi 干跑「存在术语表错误形式的块：无」。
#   守恒：1013 cue / 序号·时间轴·英文行·空行·CRLF·无 BOM 逐字节 0 差异。
#   回灌：Entity 新增 2（三位一体 Triaggelos / 阮一 Ruan Yi，modes endo+endobi）；
#     补 variants 1（聂菲斯 +奈弗雷特）；ENDFIELD_BI_TERMS +2（阿拉·克雷奥斯/阿拉克雷奥斯→
#     阿莱克琉斯；不挂 Entity，避免全称「阿莱克琉斯，千夫长」投影与本片简称不一致/叠形）。
# 2026-11-17 《【#鳴潮】Ver3.8 潮汐任務 第四章第五幕「明日へ捧ぐ花束」…【天月】》三校 r3（同片续校）：
#   基线＝11-16 二校成品 src_r2.srt（491228 B / 3803 cue / 中文在上 / 纯 CRLF / 无 BOM），不回滚不重译；
#   8 段×480 cue 逐句复核 + 四类定向扫描（错形全表/拉丁残留/漏译候选/官方 5-gram 对齐）。
#   净改 12 条中文（日文 0）：官方台词对齐 4 处（#88 日文ネオユニオン↔官中黑海岸跨版本差异、
#     #249 这些声音越来越密集了、#250 不对、#284 疯子疯子前缀）；标点碎片 6 处
#     （#345/464/479/1085/1316/2941 的「的/就是/了/、」→「。」）；错字 1 处（#1204 令骸→令人）；
#     机翻病句 1 处（#3383 現れがち → 这种事倒是经常有）。
#   官方全文未收录段（皇帝/方舟/马皮亚诺伊/教典浮世之海/汤姆·艾姆斯段）保持日译不臆造；
#     沃伊斯/莫尼陈 仍为保留项（禁形表命中的唯二例外）。
#   回灌：JA_TERMS +1（令骸→令人，非词错字裸键安全）；JA_CONTEXT +1（現れがち → 这种事倒是经常有）。
#   守恒：3803 cue / 序号·逐条时间轴·21 空 cue / CRLF 18993 / 无 BOM / {2:3782,0:21} 全过；叠形 0。
# 2026-11-16 《Is This What Endfield's Endgame Should Be About?》
#   （英声 + 谷歌翻译双语，1013 cue，中文在上）一校交付后二次人工校准（v1→v2）：
#   官方依据：官网 operator 页（Estella=埃特拉 / Wulfgard=狼卫 / Typhoeus=提弗洛斯 /
#     Arcane=诀 / Si=祀）、news/2659（指标 / 指标总计 / 锁闭指标 / 密钥指标 / 指标集）、
#     news/6094（危机合约 浸蓝测试作战 / 战争回响 / 影拓丰碑）、NGA 危机合约#2 截图
#     （环境：锁闭 / 环境：沉寂）。
#   净改 22 条中文行：接缝重复 3 组（#249–250、#300–301、#400–401）、
#     语序倒装 2 组（#110–112、#233–234）、危机合约 risk→指标 6 处
#     （#448/#529/#541/#821/#830/#842）、口语/精度 6 处（AFK→暂时退坑、RNG→随机数、
#     保底→基础、43/46 分第一周、甚至都）、密钥指标全名 #594「环境：沉寂」。
#   结构：1013 cue / 序号·时间轴·英文行·空行·CRLF·无 BOM 逐字节 0 差异；missing 0 漏译；
#     audit 扫 1 仅 3 处白名单拉丁（Surf/twitch/Genesis），扫 2 已佐证 0，扫 3 27 处跨游戏误报。
#   回灌：ENDFIELD_BI_TERMS 新增 19 键（Umbral/Humble Monument 复数与单数、Shattered Protocol、
#     Echoes of War、Arts Intensity、Typhius、Wulfgard/Wolfguard、Estella、Emergency Contract、
#     应急合同、本影/暗影/谦卑纪念碑、伤寒杆菌、破碎的协议）；
#     ENDFIELD_BI_CONTEXT 新增 20 条（criteria/prestige/keystone/meta team/player agency/
#     infliction、Stella 词边界锚定、影拓丰碑「碑/丰碑」变体）；
#     ENDFIELD_MISSING_CHECK 新增 8 条（Contingency Contract/keystone/criteria/prestige/
#     Shattered Protocol/meta team/player agency/Arts Intensity）。
#   判例：裸 risk→指标 禁用（本片《哈迪斯》热度语境仍作「风险」）；裸 轮换→循环 撤下
#     （#99/#131/#157/#190 的 rotation 是关卡/首领轮换，裸键会误改成「循环」）；
#     Umbral 长形先于 Umbra（防「影拓丰碑l」）；Stella 不走裸键（会咬 Estella/Stellar）；
#     meta team=环境队仅为社区口径，非官方定名。
#   门禁：subfix --strict 22/22 命中；v2 --endobi 幂等 0 命中；原始机翻回归 167 处文本改动、
#     结构 1013 cue 零差异、应急合同/本影纪念碑/伤寒杆菌/破碎的协议 残留全 0；
#     build_calib_monolith --check CHECK OK；terms-check 29 处既有隐患未新增；kb-lint 返回码 0。
# 2026-11-16 《【#鳴潮】Ver3.8 潮汐任務 第四章第五幕「明日へ捧ぐ花束」どうみても儚い神ストーリー完全初見！【天月】》
#   （日语实况 3803 cue，中文在上/日文在下）一校 + 二校：
#   官方依据：库街区 wiki 潮汐任务剧情「予以明日的花束」1548 段全分支台词（任务名「予以」非「献给」）。
#   一校净改 3320（逐句对齐官方 + 本地 faster-whisper large-v3 重识别 260 超宽 cue，坐实原字幕文本溢出）；
#   二校净改 238（碎片叠字/语序倒装/漏译病句/残留音译）。时间轴与格式零改动（3803 cue、21 空 cue、CRLF、无 BOM 守恒）。
#   回灌专名：卡瓦莎(カサンドラ)/格姆(グリム)/赫利曼/杰凯德/洛瑟菈/西格莉卡/拉海洛/逆相黑石/军策府/
#     英勇战死/暴击/医护兵/国家颠覆/调香师/乘务员/摇篮曲/小天蝎/心之集域/馥郁/梅塔/平凡/救援；
#     实体对应：卡瓦莎=第五战区指挥官·利亚姆之母，格姆=钢琴家，梅塔=心之集域现任主人，莉莉·格蕾丝=调香师·共鸣者。
#   戒律：格林/福井/蚊子/鲷鱼/主席/图片/马苏/小歌/纱丽/空姐/售票员/Major 等通用词禁裸键，走 JA_CONTEXT 日语窄锚；
#         狂金/助賞/タードイユニット/黒と石連盟/兆候と長候/沃伊斯/莫尼陈 无官方依据，保留逐 cue 标注不臆造。
# 2026-11-16 《Music Composer Plays Wuthering Waves #24》（作曲家 reaction，2048 cue）第三校 r3：
#   基线＝11-15 二次校准成品（199477 B / 中文在上 / 纯 CRLF / 无 BOM），不回滚、不重译；
#   8 段×256 cue 逐句复核 + audit 三扫 + missing --mode wuwa + 官中锚定，全片确证改动仅 1 处。
#   核心判例：#1491「阿尔托」→「秋水」——Aalto 官方中文=秋水（灰机 WIKI 黑海岸客卿/安可搭档、
#   萌娘百科 英:Aalto、官方 PV《鸣潮》共鸣者「秋水」展示PV）；#1490「来黑海岸吧」与
#   #1492「安可，还有椿」构成角色名单，推翻 11-15 二校「like Alto 指主播友人」的误判。
#   ⚠ 裸 \\bAlto\\b 仍禁用（音乐声部/常见人名），ctx/variants 不动；只加 WUWA_MISSING_CHECK 只报不改体检项。
#   沿用上一轮裁定：Imperator→英白拉多、Arbiter→御者正确；#1756/#1364/#1848–1869 按英文参考行 KEEP；
#   #359 SW、#1052 Max、6 处断句位移、33 cue 保留白名单零补丁。
#   门禁：subfix --strict 命中 1 cue；逐行字节校验仅第 7453 行不同（199477→199474 B）；
#   verify / audit / missing / 幂等 / 负向 N1–N8 全过；build_calib_monolith --check CHECK OK。
# 2026-11-15 《What Makes Endfield So Visually Unique?》（SmugSlav reaction，正片 @SKYBIRD__，24:47，706 cue，
#   en-谷歌翻译双语，中文在上）一校人工精校 + 二次校准：
#   官方依据：官网/Wiki/WebSearch 逐项取证（AIC=集成工业系统、UWST/DWST=联盟工团、Valley 4=四号谷地、
#     North Wuling Exclusion Zone=北部禁区、Forest Snow Zone=雪松林、Echoes of War=战争回响、
#     Baker=贝克、PROTORIG=协议源石、spatial UI=空间式UI）；疑难人名本地 large-v3 截段音证
#     （Tang Tang=汤汤非唐糖、Yvon=Yvonne=伊冯、floor item=Fluorite=萤石误听、Arkin=Arcane=诀、
#     Typhus/Defoyus=提弗洛斯、Tianqi=Tianshi=天师）；唯@W=Lowlight（美术总监）。
#   一校净改 700/706（逐句重写+专名归位）；二校净改 19（去「官中（拉丁）」括注 5 处防裸键互咬——
#     「集成工业系统（AIC）」「贝克（Baker）」「协议源石（PROTORIG）」「诀（Arcane）」会被
#     ENDFIELD 裸键咬成叠形，成品字幕勿嵌拉丁括注；另修语病 4、空格统一 2、跨行重组 1）。
#   留痕：Hoshie（总监名，Fami通四人名单无此人）、Thymol（4 轮转写无对映）、Sky Bird（频道名）、
#     UICC/IIC 按上下文意译；DWST 段与 Tevyat 段系双声重叠，以英文字幕行为锚。
#   回灌：ENTITIES +13（联盟工团/贝克/协议源石/四号谷地拉丁形/诀/汤汤全形/伊冯 Yvon/萤石 Fluorite/
#     战争回响/危机合约谷翻形/北部禁区/雪松林/空间式UI），ENDFIELD_MISSING_CHECK +10 体检；
#     新键 "Tang Tang"/"Tangtang" 长键先行防既有裸键 Tang 咬成「汤汤 汤汤」。
#   门禁：二校稿结构校验 706 cue 时间轴·英文行逐字节 0 差异；--endobi 统计对二校稿 0 命中（幂等）；
#     build_calib_monolith --check CHECK OK；_selftest FAIL 0；terms-check 隐患 0；kb-lint 0。
# 2026-11-15 《I Cried So Much... Wuthering Waves 3.8 Main Story Playthrough》二次人工校准（4221 cue，微软翻译，默认 bi）：
#   官方依据：3.8 主线「予以明日的花束」CN 原声 ASR（320975 B）逐句口播用词 + 官中剧情文本/官网 3.8 资料互证。
#   净改 95 条中文行（v1→v2），37 条中文参考行同步；结构校验 cue 4221 / 时间轴·序号·正文行数 0 差异 / 无 BOM / 全 CRLF。
#   核心判例：格林→格姆（34 处，纠一版误改；旧库「格里姆」亦错）、卡桑德拉→卡瓦莎（5 处）、卢希尔→洛瑟菈（4 处）、
#     杰迪亚→杰凯德、普罗米修斯→普罗米厄、失落者站→迷途之站、第5/6战区→第五/六战区、服务员/侍从→乘务员、
#     路易斯·包→路易威登包、哈维和象牙猫→乌木和象牙猫、苹果→阿布、新的联邦主题→新联邦的主题、联邦城市→联邦城。
#   回灌：CONTEXT_MAP 修正 Grimm（格林/格里姆→格姆）、Cassandra（卡桑德拉→卡瓦莎）、gold runner（→淘金客，War→战争淘金客）、
#     补 Lucilla「卢希尔→洛瑟菈」、Prometheus→普罗米厄、Station of the Lost「失落者站→迷途之站」、第5/6战区数字形；
#     engine 放行「无中文行但侧车指定」的整行覆盖（本片 12 条英文残片）；否决学习库误规则「联邦→Federal」「图案→动机」。
#   侧车：data/calib_sidecars/ww38_lily_main_bi_override.tsv（1314 条逐 cue 终稿），--wuwa38 一键重跑。
#   门禁：--wuwa38 复跑首中文行 4221/4221 与 v2 一致、时间轴/序号/行数 0 差异；单文件 --check OK。
# 2026-11-15 《A gacha game made me weep AGAIN 3.8 wuwa playthrough》（3163 cue，英声+谷歌翻译，默认 bi）v1 精校稿二次校准（成品相对 v1 净改 58 cue）：
#   官方依据：3.8 官微「联邦第■■战区」增援文件、库街区 3.8 任务文本/角色档案、官网 3.8 Patch Notes；沿用既有 canon（御者/声痕/共鸣者军队/梅塔/元叙事/格里姆）。
#   核心判例：格林→格里姆（9 处）、第五区/第六区→第五战区/第六战区（8 处）、Meta 按语境分「梅塔」9 处 /「元叙事」3 处、
#     仲裁者→御者 2 处、无音标记→声痕、共鸣者部队→共鸣者军队、泰斯系统→泰缇斯系统（BWIKI 守岸人档案）、卢克→陆·赫斯、Silver Palace→白银之城、
#     Joie Noël→《圣诞快乐》、联邦战争→新联邦战争、a choice→抉择；口琴句 1039/1040 语序归位、她要走了→她要离开我了、我一种都感觉不到→哪一种我都感受不到。
#   回灌：CONTEXT_MAP 新增英文锚定规则（Grimm/Arbiter/Tacet Mark/Resonator Army/Meta 两义/Tethys/Ardscale/Lost Station/Island of the Dead 等），
#     WUWA_MISSING_CHECK 同步 7 条；误伤修复：乘客→异客 在「You're a passenger」「Keeping passengers safe」回滚（同名 key 后定义块），
#     Academy→星炬学院 在「sort of this academy」「that tragic academy」由 Entity ctx 定长负向后顾回滚（right 含 wrong 致 EXCLUDE 叠字保护失效）。
#   门禁：verify all_pass（3163 cue / 时间轴·英文·EOL·BOM 零差异）；改动仅 58 处中文；脚本复跑 v2 0 改动（幂等）；monolith 重建 CHECK OK。
# 2026-11-14 《The Wuthering Waves 3.8 Story BROKE ME!》英声+谷歌翻译（5728 cue / 5 小时）二次校准（成品相对源文件净改 354 处）：
#   官方依据：官网/游侠转载「旧梦凋零的百合」3.8 内容说明全文（莉莉=衍射佩枪共鸣者·调香师→心理疗愈师；灵魂列车=运输战士的军用列车；心之集域异变；联邦城共鸣者战争；玄方地界；第四章第五幕「予以明日的花束」）；
#     官微 PV 文案「联邦第▇▇战区即将到达，请各位做好下车准备」；BWIKI 被 robots.txt 拒绝自动访问，未采、不绕过。
#   二校净增 77 处（一校 277 → 354）。核心判例：Meta→梅塔（元/元数据 12 处收口）；conductor→列车长（指挥/售票员/导体 6 处）；tacet mark→声痕（连线印记/温和标记/沉默标记）；
#     Somnoire 变体→心之集域（苏莫尔/索莫诺尔/黑之和/索姆纳/《回忆录》/索诺猫/萨摩亚/萨摩亚号）；Rover→漂泊者（漫游车/独自漫游）；杰凯德（杰达迪亚/耶多底亚/Jedodiah）；
#     淘金者（金牌跑者/黄金赛跑者/战争黄金赛跑者）；共鸣者士兵（共鸣战士）；第 X 战区（第五区/第五部门/第五扇区/第五部分）；残象（不和谐/特德不和谐/山雀不和谐）；
#     乘务员先生（服务员先生）；今州（银城）；共鸣者战争（共鸣者大战）；心理疗愈师（心理治疗师）；洛瑟菈（卢西尔）+校长（总统）；卡桑德拉拉丁；pyist→钢琴家；Liam→利亚姆；Aby→阿布。
#   回灌：CONTEXT_MAP 三批规则（拉丁未译 / Somnoire 变体 / 错序 / 替换后空格），一律英文参考行锚定、wrong 键取片内实证。
#     **禁写前导空格键**（「 普罗米厄」「 岁主」「 卡桑德拉」「 残象」会把「>> 」标记后的空格一起吃掉，#70/#1215/#3740/#4140 实证）。
#   门禁：verify OK[bi]（354 差异结构零）；length 0 超限（最宽 23.5）；missing 0 漏译；align-audit 仅 5405→5406 重复句误报；幂等复跑字节一致（SHA256 D5C0BE9E…B840B6）。
#   留痕：#98 双语同文（谷翻未译，脚本判「无中文行」），强改会让 verify 的 language layout 断言失败，保留原样；#4768 的「不」×69 由 fix.tsv 整行处理（规则层不做长串去噪）。
# 2026-11-13 《The Existential Philosophy of Arknights》（560 cue，英声+微软翻，--ak）二次校准（成品相对一校净改 10 处）：
#   官方依据：PRTS 14-19 凯尔希「源石的内部，存在一个宇宙」与第14章「内化宇宙」原文；7-18 爱国者台词「厄运与惨剧·事在人为」；加缪《西西弗神话》通行中译「足以充实一颗人心」。
#   成品回改：同化宇宙→内化宇宙；舞台→背景（#77/#386 及 #117 actors in the setting 三处同口径）；一切都在我们手中→事在人为（#369/#372）；
#   战争与悲剧→厄运与惨剧（#365）；填满一个人的/心→充实一颗/人心（#453-454）；太人性了→太人性的（#458）。
#   裁决：#371「萨卡兹的小国王」保留（little king of Sarkaz 直译准确，「幼小的魔王」系 7-18 爱国者技能名，不套台词）；#44 Planet Arknights 系节目名；
#   #128/#273/#324/#506/#555 均为跨 cue 断句或普通词误报；audit 扫 1 拉丁残留 BBC/W/MMO 合理保留。
#   回灌：AK_CONTEXT 补「战争与悲剧」错形（原只收「战争与惨剧」致 #365 漏命中）、补 actors? in the setting 锚点（#117）；monolith 重建 CHECK OK。
#   verify：560 cue / 序号·时间轴·英文零差异 / 正文 CRLF 2799 且无 LF-only / 无 BOM / 说话人标记 27 守恒 / 术语黑名单 0；幂等 0 改动。
# 2026-11-13 《선약 방송국 EP3.8——릴리「Lily Grace」- 절대 PV 이후에 보지마》（韩语反应片，176 cue，默认 bi）r1 拆 6 段逐句净改 67 处 + r2 官中复查净改 11 处（累计 78）：
#   官中依据：B 站官中 PV BV1VmW46bEfC 本地 large-v3 ASR 18 句（留存 data/tmp/lily_38_calib/guanzhong_pv_lines.txt）；本片为 EP《Lily Grace》歌曲 reaction，无 PV 对白段，官中作名词与歌词上下文依据。
#   r2 核心判例：cue94「공부에(学习)」实为「공포에(恐惧)」ASR 误听——同片第二遍歌词 cue147「해골이 되어서도 영원히 공포에 떨면서」互证；뭐야/그러게/좀 그만/개쳐 漏译补；야→喂、싸우지 마→别打架 统一。
#   回灌：CONTEXT_MAP 新增 [콧방귀] 三错形（[哼哼屁声]/[哼哼声]/[嗤之以鼻]）→[哼声]；[웃음] 的（笑）因「（笑声）」子串残字风险不入表，sidecar 处理。
#   低置信留痕：cue5 기덕/피폐물、cue40 마→嘿、cue66/67 어 막、cue114 태영、cue119 동화 어서、cue156 공명장、cue170 텀→톤。
#   verify OK[bi] 78 差异结构零、length 0 超限/最宽 19.0、幂等 0 改动、覆盖 176/176。
# 2026-11-13 同片脚本同步优化（全量）：2B/2A 尼尔梗误伤修复——误伤源头是「角」Entity 的两处 ctx 锚点 \b2A\b（entities_part2.py）与 CONTEXT_MAP 2A→角，三处统一加负向守卫 ^(?!.*2B)，含 2B 的行不触发（保留 4.0 新联邦片 Jué 误听修正）；只改 CONTEXT_MAP 不够，Entity ctx 独立编译进 _CONTEXT_COMPILED 仍会触发；
#   沉淀 TRANSCENDO 官中台词 ctx 规则 11 条（变革的黎明→一切改变的开始、害怕未来的未来→成为未来的终局、遭遇→邂逅、一个选择→一个抉择、被制造出来→做出、将找到新生命→将获得新生、但你是不是忘了什么→还忘了点什么、在过去超越了他们的视线→在他们目光都无法触及的过去、履行我的承诺→履行着与你的交易哦、我知道你很焦虑→我知道你很着急、我打算去看看→也准备小小的放个风）+ Hydra ctx（九头蛇→Hydra，残星会成员代号、官方中文未实装保留英文）。
#   官中依据 BV1p8nh61Efm 中配 ASR；全部英文参考行锚定防跨片误伤，encounters/be made 跨 cue 断行用行首锚定；通用词（我还是/打扰一下）不收。Chisa→千咲 既有键保留（真实角色），本片炽霞系逐 cue 覆盖。
# 2026-11-13 《I KNEW WUTHERING WAVES WAS COOKING》（MarcoMeatball，324 cue，默认 bi）TRANSCENDO 精校（三校）：对二校稿净改 33 cue。
#   官方依据：B 站官中 PV BV1p8nh61Efm 中配 playurl 直取音频→本地 large-v3 ASR（VAD 阈值 0.15 保全配乐段台词）+ BWIKI 守岸人词条。
#   核心裁决：Tethys 官方中文=泰缇斯（BWIKI 档案正文统一用字，泰+绞丝旁缇；泰提斯仅角色相关栏个别处，忒提斯未出现）——纠正上轮误沉淀忒提斯，成品 3 处归泰缇斯。
#   官中台词对齐：一切改变的开始成为未来的终局/新的邂逅/做出抉择/大家是不是还忘了点什么/在他们目光都无法触及的过去/我可还履行着与你的交易哦/我知道你很着急所以也准备小小的放个风。
#   Hydra 系残星会成员代号（与 Eris/Phrolova 并列），官方中文未实装，保留英文不臆造九头蛇/海德拉；the high royal 译至高无上的存在待考；Chisa 本片归炽霞（与既有键千咲冲突，逐 cue 覆盖待裁决）。
#   回灌：bilingual.py 新增 特提斯/Tedha/忒提斯/泰提斯→泰缇斯、Short Keeper/短守门→守岸人、弗里洛娃/Furilova→弗洛洛、弗拉克西努斯/Fraxinus→残星会、Juet→角；ko.py 테티스→泰缇斯。
#   verify OK[bi] 结构零改动、length 0 超限/最宽 20.0、align-audit A/C/D 0、B 1 处（#64→65 英文口吃忠实映射）。
# 2026-11-13 同片二次校准（r2）：以官中 ASR（BV1VmW46bEfC 重跑本地 large-v3，18 句，去 initial_prompt 防 prompt 幻觉）逐句对齐 PV 对白，净改 13 cue：
#   「您成功阻止了一名士兵死亡」「我所做的只是稳定了你的伤势」「她是战士，现在她该回到前线了」（两遍回放统一同译）
#   「我们都知道，你能用香水治愈战士们的精神创伤」；Resonator Showcase→共鸣者 PV（官方栏目口径，先例：展示→角色PV）；
#   witch→wish 裁决如愿以偿（与同主播 #270 She'll get her wish 同表达互证）；piece→乐曲、troop→部队、western American terrain 漏校补；
#   verify OK[bi] 145 差异、length 0 超限、幂等 0 改动；cue85 Nice or inciner / #462 卢赫姆（PGR）无官方依据留痕。
#   回灌：莉莉 Entity note 补官中台词 4 句；月见夜/Nightmare ctx 收窄判例同步写回 entities_part1/part2；monolith 重建。
# 2026-11-13 《Lily is Marking THE BIGGER SHIFT For Wuthering Waves Future》（MarcoMeatball，475 cue，默认 bi）一校 20 处 + 分 5 段逐句二校，对机翻源净改 138 cue：
#   官方依据：B 站官方 PV【中】BV1VmW46bEfC（共鸣者「莉莉」PV《忘记恐惧》，261s）playurl 直取中配音频 → 本地 large-v3 中文 ASR；
#   3.8 版本官方名「旧梦凋零的百合」（2026-11-12 上线，联网官网/Fandom 核对）。
#   官方台词对齐（复用莉莉 3.8 PV 官方中配沉淀）：战士们需要你/您将作为一名优秀的医生为联邦城服务/联邦城向你致意感谢/您为什么停下了呢；
#   专名：凋零之波/枯萎波浪→鸣潮、塔塞特→残象、模范犬→模范医生（exemplary dog 系 ASR 误听）、Violet Evergarden→薇尔莉特·伊芙加登、
#   邦联城市→联邦城、Old Lang Syne→《友谊地久天长》+ 奇异恩典歌词段收顺、midnight→午夜回滚一校误伤；
#   回灌判例：Entity 月见夜 ctx 前置 (?<!of )+(?!\\s+to\\b)、Entity Nightmare ctx 前置 (?<!my )——
#   lookbehind 必须放在 \\b 之前才检查命中起点左侧（放在后面检查的是命中结束处，实测失效）。
#   verify OK[bi] 结构零改动（对机翻源收口）、length 0 超限、幂等重跑 0 改动；NBSP 占位行 [\\xa0__\\xa0] 须原样保字符。
# 2026-11-13 《Lily is Marking THE BIGGER SHIFT For Wuthering Waves Future》（MarcoMeatball，475 cue，默认 bi）r3 二次校准（在 r2 终稿上净改 48 cue + 3 处说话人标记归位）：
#   官方依据：B 站官中 PV BV1VmW46bEfC 中配台词（「您能用香水疗愈战士们的精神创伤」「您成功阻止了一名士兵死亡，联邦城向您致以感谢」「您的精神状态是合格的，您将作为一名优秀的医生，为联邦城服务」「战士们需要您」）；
#   修正：418-419 歌词反问句语义反向；147-148/158-163/77-79 官中措辞对齐；407-409 补「唱起」；120 精神症→精神错乱；34/36 仲裁者→御者；178 接缝；213-214 官中致谢；248 住→留；293-294 语序；305/306 艺术表述；337-338 脸上→人脸上；371-375 断句重组；400 奇异恩典补「拯救了」；425-426 童年/成年句；436/457 去重复。
#   专名裁决：Violet Evergarden 取作品名《紫罗兰永恒花园》（非角色名）；Resonator Showcase 保留「共鸣者展示」；Schwanfong/Xuanfang 英文拼写冲突留待官方英文核实。
#   回灌：CONTEXT_MAP 联邦城市/邦联城市/联邦市→联邦城、老郎/老郎金/郎金→《友谊地久天长》、惊人的优雅/惊人的恩典→《奇异恩典》；BILINGUAL_TERMS 模范狗→模范医生；WUWA_MISSING_CHECK 补联邦城/莉莉医生/玄方城/梦州/友谊地久天长/奇异恩典/调香师/弹震症/创伤后应激障碍/心跳平线；EN_LINE_TERM_FIXES 补 harpsacord/liilt/Confederated Cities/Mongjo/gotacha/Surviving Luchm/Old Langine/Violet Evergardarden。
#   verify：475 cue / 序号·时间轴零差异 / 说话人标记守恒 / 中文空行 0 / CRLF 2374 / 无 BOM；monolith verify 的 REFERENCE LINES 差异来自英文 ASR 修正（非结构问题）。
# 2026-11-12 《Playing Wuthering Waves 3.7 | MENGZHOU FINALE》（Garnt/Gigguk，5473 cue，默认 bi）二次校准 + 术语回灌：
#   官方依据：H:\\精校修改对照报告.md（3.7 同版本 5026 句精校 + 45 项术语总表）与仓库 ENTITIES 交叉核对；
#   联网 BWIKI/百度/Fandom 分别 567/403/超时，按「官方网页 > 本地底表 > 片内机翻」降级并留痕。
#   二校在一校 09_final.srt 上净改 147 处：术语回退 41（醒月节→朝月会、天意锁→锦妙锁、朱红锁→玄朱锁、
#   玄方林鸟→玄翎雀、心月狐年糕→心狐粘糕、堡垒与峡谷战争→云渊之役、芬蒂莉亚→芙露德莉丝、景商会→江陵商会、
#   蒙关帷幕→梦川帷、玄方领域→玄元境、第九→老九/第九重契）；心/心大人称呼 66 处（对话尊称心大人，
#   自我介绍用「心」，Moon Fox 保留心月狐/月狐）；H 报告漏译补全 32 处 + 残余错形 8 处。
#   verify OK[bi] 结构零改动（对 09_final 收口）、length 0 超限、align-audit A/C/D 0、B 12 存量接缝。
#   回灌：BILINGUAL_TERMS 新增天意锁/心月狐年糕/堡垒与峡谷战争/要塞与峡谷战争/芬蒂莉亚/景商会/
#   蒙关帷幕/蒙古帷幕/坎特宫廷/第九封印；朱红锁、苏铭按既有判例逐 cue 覆盖不入表；心月狐→心大人不建裸键。
#   待裁决：老九（Ninth）仅对角色昵称生效，第九封印/第九重契分语境；"施万方"现有规则→玄方（非玄方城）保留。
# 2026-11-11 《Lily's Beginning is Tragic | Wuthering Waves Showcase - FORGET FEAR Reaction》二次校准（LightfulWings，80 cue，默认 bi）+ 官方中配对齐回灌：
#   以官方中文版本为依据：B 站官方 PV p1【中】（BV1VmW46bEfC，261s）playurl API 直取中配音频 → large-v3 中文 ASR（CT2_USE_MKL=0 避 mkl_malloc）转录官方台词。
#   一校成品基础上再改 12 cue（PV 对白对齐官方原句）：核心纠正 Dr. Lily 官方中配=莉莉医生（非莉莉博士，谷翻误译），
#   及「联邦城向你致意感谢」「您的精神状态是合格的」「您将作为一名优秀的医生为联邦城服务」「战士们需要你」「不会有事的，不会的」「您为什么停下了呢」；#5 展示→角色PV。
#   verify OK[bi] 结构零改动（对原始机翻源收口，累计 74 cue 改）、length 0 超限/最宽 20.0。
#   回灌：莉莉 Entity 加 ctx（Dr. Lily 锚定 莉莉博士→莉莉医生）+ note 记官方台词；missing/audit 体检无实质漏项（Twitch/PTSD 有意保留、That's 缩写误报、#58 Rena 为嘉贝莉娜正确覆盖）。
#   待裁决：#58 嘉贝莉娜（Galbrena，gombrana/Gom Rena 语音收敛，中置信；梦境归属疑主播联想）。tag/标题按成品频次另出。
# 2026-11-11 《Clementia VS Potential Woman｜Who is Better?》二次校准 + 脚本误伤修复（FrostByte262，142 cue，--ak）：
#   逐句二校对照 PRTS 官方中文：字幕本体 0 改动（一校已覆盖）；数值全对（5000/-120、7000/-20、30%减伤、
#   重量8、5充能、90%庇护、10弹药、3次伤害）；「海怪」是官方天赋用词不改海嗣；天赋/技能官名视频未提及不硬塞。
#   星级取证：PRTS wikitext 稀有度字段 0 起始（阿米娅 5★=4 对照），稀有度=5 即 6★，视频「六星」正确。
#   脚本修复（一校幂等 4 处误伤的根因）：① AK_CONTEXT elemental 锚收窄 \\belemental\\b→\\belemental\\s+injur
#   （官方口径积累=损伤、爆发数值=伤害，elemental damage 不再误改）；② potential 锚加 (?<!damage ) 负向后行断言
#   （damage potential=伤害潜力≠潜能）。克莱门莎实体 note 补天赋「生死定夺」「习得性防御」、S1「冲蚀」。
#   audit --loose 10 条低置信提示全部裁决误报（爆发数值元素伤害/accessibility含cc/elite enemies/伤害潜力等），留痕二校报告。
# 2026-11-11 《Lily's Beginning is Tragic | Wuthering Waves Showcase - FORGET FEAR Reaction》（LightfulWings，80 cue，英声+谷翻，默认 bi）校准 + 术语回灌：
#   鸣潮 3.8 莉莉角色 PV《忘记恐惧》反应片。基线 bi 仅 2 处且全是误伤（Rena→黎那汐塔、Guardian→岁主），
#   价值全在逐 cue 重写：80 cue 全覆盖、净改 74 处中文行；verify OK[bi] 结构零改动、length 超限 0/最宽 20.0。
#   本地 faster-whisper（small.en/large-v3 CPU）抽段音频实证主播口播，纠正 YouTube ASR 三处误形：
#   ① Reliable Keeper/reliable Guardian 实为 Shorekeeper(surekeeper)=守岸人（基线 Guardian→岁主 误伤已逐 cue 回退）；
#   ② dream path 实为 dreamscape=梦境；③ Gom Rena 实为 gombrana/Galbrena=嘉贝莉娜（中置信，梦境归属疑主播联想，留痕）。
#   回灌：entities_part1 新增 联邦城（Federated Cities，ctx 锚定 federated/federal cities→联邦城市，区别于新联邦）、
#   忘记恐惧（Forget Fear PV）、绮梦织香（Dream Weaving 异能）；丰富莉莉 note；嘉贝莉娜 note 补 Gom Rena/gombrana ASR 留痕（不入规则）；
#   entities_part2 岁主 note 追加 reliable Guardian=守岸人 误伤警示（高碰撞逐 cue 回退，不加全局回滚以免伤 3.7 岁主锚）。
#   官方依据：官方微博「档案公开 | 绮梦织香——莉莉」、PV《忘记恐惧》（B 站 2026-11-10）、百度百科/游侠/17173「联邦城共鸣者战争」；#33 对齐官方核心台词「至少这样……我能救下一个人。」。
#   5 个孤立标点 cue（#15/53/60/76/78）按原样保留 "."（verify 版式探测判为参考行类，改全角会触发 language layout changed）。
# 2026-11-11 《Clementia VS Potential Woman｜Who is Better?》（FrostByte262，142 cue，英声+谷翻，--ak）校准 + 术语回灌：
#   克莱门莎 vs 塔露拉对比评测。基线 --ak 54 处 → 逐 cue 重写 138 cue / 228 中文行（rebuild 整行覆盖，
#   因 89 条 cue 为 2 中文行+2 英文行、subfix 只改首中文行）；裁决基准=用户此前 ChatGLM 三轮精校参考件
#   （D:/Agent Work/日常编程/ChatGLM对话提取_克莱门莎字幕精校_2026-11-11.md，官方名词已查证），按原 cue 行数拆回。
#   verify OK[bi] 结构零改动（含全部英文行逐字节断言）、length 超限 0（最宽中文行 23.0）、audit 高置信错形 0。
#   回灌：AK_TERMS 新增 克莱门蒂娅/塔鲁拉/Talulah/talulah/Botani→伯塔尼/原始警卫/IS模式/sp成本；
#   AK_CONTEXT 修订 boss→boss(?:es)?、talent→talents?（复数漏命中），新增 enabler→促成因素、sanctuary→圣所、
#   Hydro mommy→水力妈妈/Hydro妈咪→水系妈妈、water Changli→水昌黎→水系长离、burn enabler→刻录使能器、
#   lane hold→车道保持/对线→守路、solo lane→单独车道、spamable→是垃圾邮件→可以频繁释放。
#   实体：伯塔尼（5★辅助·巫役侵蚀，「人们，我们」赠送）、余（5★限定本源铁卫灼燃，2025 春节「炽吾生平」，PRTS 核实）、
#   浮游放逐舱（克莱门莎 S2 召唤物，仅元数据）；克莱门莎 note 补技能机制。
#   仅逐 cue 不入表：放逐舱→浮游放逐舱（短键咬自身产出）、油罐车车道/核武器/仇恨增加/精英2（语法级）、
#   燃烧/烧伤裸词、爆发数值语境的「元素伤害」（官方口径：积累=损伤、爆发=伤害，audit 低置信提示属误报）。
# 2026-11-11 《Should You Save for Talulah?》（FrostByte262，130 cue，英声+谷翻，--ak）二次校准 + 术语回灌：
#   塔露拉 playable 评测（2026 感谢庆典「将雪投火」）。基线 --ak 28 处 → 逐 cue 重写 210 处（rebuild 整行覆盖，
#   因每 cue 2 中文行+2 英文行、subfix 只改首中文行）；verify OK[bi] 结构零改动、length 超限 0。
#   回灌：AK_TERMS 新增 克莱门莎/妮芙/烛煌/酒神/波卜/霍尔海雅/白铁/冻河(Fyodor)/妲露拉/回收算法/艺术损害·损坏/IS 5/SP buff；
#   AK_CONTEXT 新增 sanctuary→庇护、Stainless→白铁、bobbing→波卜、Reed→苇草、block count→阻挡数、high/low res→高/低法抗、
#   resistance→抵抗力·法术抗性、frozen→冻结、trash mob→杂兵。新干员实体注册 entities_part2（仅元数据）。
#   口径修正：① enabler 统一 启动器→损伤拐（社区通用语，参考件全片用此；删 :827 笔误锚 \bbenablers?\b）；
#   ② CC effects 回滚锚 危机合约效果→控制效果（crowd control，非危机合约）；
#   ③ 冻河裸键「冻和」咬「冰冻和眩晕」→「冰冻河眩晕」，移除裸键改实体 ctx 锚定 (Toska|Fyodor|taka)。
#   官方依据：PRTS 塔露拉页（照霎白夜/阂断骤雪/日冕重烈/庇护/簇火/足迹；天赋绝不妥协/我即火焰）、萌百/百科、官方微博。
#   仅逐 cue 不入表：老板→Boss（已有锚）、水妈/火妈、火球→簇火、燃烧的瓷砖→足迹、you→余（英文常用词禁锚）、次数盾（社区术语）。
# 2026-11-10 新增 `--bi-override PATH`：逐 cue 整行覆盖侧车（`序号<TAB>终稿中文`），
#   优先于环境变量 `VT_BI_OVERRIDE`；用于纯英文/术语表无法命中的 cue 或整段重译。
# 2026-11-10 GBK 控制台/管道崩溃 + 合并器实体注册冲突漏检修复（只改真源，生成物重出）
#   ① cli.main_argv 入口统一把 sys.stdout/sys.stderr 的**错误策略**降为 replace（只降 errors、不换 encoding）。实测 cp936 管道下：无参在 print(USAGE_DOC) 崩于 U+2604、默认 bi 模式在 engine.py:133 崩于 U+26A0；修复后两处均 exit 0，不可表示字符退化为 ?，中文仍按 GBK 输出，agent_cli.py:713-727 继承 stdout 的子进程无需改动。
#   ② calib_merge_core._registry_conflicts 从「只比对静态表」升级为按 state._register_entities（state.py:207-238）语义复算运行期投影：先复制静态表，再按 ENTITIES 顺序逐实体逐模式逐 variant 先查后 setdefault，修掉实体间同变体不同目标漏检。实测 data/calib_sync_base.py 旧算法 0 冲突 / 新算法 34 冲突（全部归属已删除的 Entity("阿莱克琉斯千夫长")），健康生成物 955 实体仍 0 冲突。
#   ③ 门禁行为：此类合并由「通过并写出起不来的脚本」变为「整体放弃并入、保留本地」，sync 仍按整文件上传本地版，远端修正后自动恢复收敛。
#   ④ 基线处置：本轮**不覆盖** data/calib_sync_base.py。实测覆盖成干净 monolith 会让远端旧实体重新并入（added=13、旧门禁 0 冲突），且 base==local 会把远端旧值当「远端修改」采纳；脏基线当前起旧实体墓碑作用，由下一次有新增的合并（sync.py:286-287）或成功推送（sync.py:370-374）自动重写祖先。
#   ⑤ 门禁：build --check CHECK OK、_selftest_calib_core PASS 381 / FAIL 0。
# 2026-11-10 《명방 OST 월드컵 433강 1일차》**二次校准** + `--akko` 术语回灌（요이요다요，1546 cue，4:14:09，韩语原声 + 谷歌翻译中文，CRLF 无 BOM，每 cue 两行＝中文在上、韩语参考行在下）：以官方中文为依据全片口语化重写，相对旧 final 净改 **1407 cue**、保留 139 cue；`verify`（#29/#1163 用补位源）结构零改动，`length` 内容行超限 0（旧 final 18 处超宽、最大 136.5，已全部压到 ≤32），`subfix --strict` 覆盖 1544/1544，另 2 条（#29 纯谚文、#1163 罗马字歌词）由 post-step 直接替换首文本行。
#   ① 官方中文补漏：莱茵生命（Line Rap/Line Lab）、愚人号（凳子自卸车/油菜花/Stultifera Navis）、尘影余音（Ringer Ringing Echoes/铃声）、孤星（Lone Trail）、相见欢（尚延湾/Sanggyeonwan/会议）、画中人（华静仁/华津仁）、春弦（Springs Pulse/弹簧脉冲）、日落即逝（AUS/Alive Until Sunset）、紫野遥（Haruka）、真言（Mantra/曼陀罗）、令（凛）、能天使（艾克希亚）、杰西卡（詹西卡）、空弦（Alketo）、红豆（比格纳/Bigna）、阿米娅（Amia）、凯尔希（凯尔西）、特蕾西娅（特雷莎）、特雷西斯（特蕾西斯）、萨卡兹（萨尔卡兹）、整合运动（Reunion/团圆）、罗德岛（罗多顿岛）、边狱巴士（角膜缘/Limbus）、妮姬（耐克/Nike）、卡涅利安（Carnelian）、卫戍协议、孤岛风云（Mansfield Break）、次生预案、偶像梦幻祭（Ensemble Stars）。
#   ② 回灌：`AK_KO_TERMS` 增 13 键（艾克希亚/艾克西亚→能天使、詹西卡→杰西卡、萨尔卡兹→萨卡兹、比格纳 (Bigna)/比格纳/Bigna→红豆、特蕾西斯→特雷西斯、罗多顿岛→罗德岛、Limbus Company→边狱公司、Limbus→边狱巴士、NeverGiveUp→Never Give Up、Day by die day by day→Day by Day）；`AK_KO_CONTEXT` 增 49 条，事件/歌曲/歧义词全部用韩语参考行锚定，禁裸键；另加 Sami Longla/Terra Bob 两条曲名误伤回滚。
#   ③ 低置信保留原形（无可靠官方中文，不臆造）：Unetics、YOARI、Uino、Saikaz、Prusnova、Pista、Jakila、Haemu、Wedraire、Manuzol、Endosup、Grotecuris Qualis 等，逐条在片源 `_calib_*` 报告的“低置信”节留痕。
#   ④ 门禁：`build_calib_monolith.py --check` 一致；`_selftest_calib_core.py` FAIL 0；`terms-check AK_KO_TERMS AK_KO_CONTEXT` 隐患 0；对成品再跑 `--akko` 期望 0 改动（术语自洽、无二次替换）。
# 2026-11-09 《【Punishing: Gray Raven】A Comet's Afterglow ☄️ !pgr #ad》**二次校准** + 脚本三处缺陷修正（姫宮りえ / Phase Connect，4667 cue，4:05:34 赞助直播 reaction，英语原声 + 谷翻中文，中文在上/英文参考行在下，CRLF 无 BOM，--pgren）：二校以官方中文为依据**串行逐段通读全片 10 段**（不并行——润色属主观风格，多 worker 必漂移，一校的译名漂移即前车之鉴），相对一校成品净改 **110 cue**（R1 18 + R2 76 + R3 17，去重后 110），相对原始机翻源累计 **4132 cue**。
#   ① **三段式改动链**：R1 用现成 `flow <成品> --out`（**不加 --fix-style**）机械清 **18 处行首悬挂标点**（`format.py:403-422` 只写 `lines[st]` 首中文行做 lstrip(LEAD_PUNCT)，保留 crlf/bom，不动参考行/序号/时间轴；`verify` 实测 chinese diffs=18、其余全 0；C 起首标点由一校 18 → **0**）→ R2 名词/官方名 76 条 → R3 口语润色 17 条。⚠ **R2 最终写成整行覆盖（old 留空）而非子串**：因为要顺带清「汉字↔汉字」之间的残留空格（`(?<=[\\u4e00-\\u9fff]) +(?=[\\u4e00-\\u9fff])`），整行覆盖才能保证落盘文本 == 已校验文本；子串 old/new 仍作为判据写进 r2_决策.tsv 留痕。
#   ② **二校查出的真漏校（一校按 ASR 噪声直译所致）**：科学委员会→**科学理事会**（#1813/#2042，EN science council，官方名，与 #1912/#2029 统一）；巴洛尼亚→**空中花园**（#2041，EN Rabalonia = Babylonia 变体）；雅典娜→**阿特拉斯**（#2022，EN Atlas shield，与 #3049/#3065「阿特拉斯之盾」互证）；Watab/渡边比→**渡边**（#1280/#1328）；Roland→**罗兰**（#970）；Chameleia→**椿**（#1096，bilingual.py:389 既有映射，pgren 不加载该表故漏校）；火焰兵/喷火兵/Pyroflucia→**誓焰**（#821/823/2621/2622/3211，Lucia: Pyroath 官方名，与 #2860 露西亚·誓焰 互证）；Esimo→**阿西莫夫**（#2618）；**镍指挥官→尼科拉指挥官**（#2403，EN Nickel 是 Nicola 的 ASR 变体，一校把 Nickel 直译成金属「镍」）；**盖茨→大门**（#2588，EN gates 指城门缺口，一校误作人名音译）；**情妇→主人**（5 处 #4203/4204/4218/4467/4565，EN mistress 是女主人义，游戏角色称玩家「主人」，全片 #3553/3867/3977 一致）；**内莎→凡妮莎**（4 处，EN Nessa 是 Vanessa 截断）；米娅→**澪**（#4338，EN Mia 是 Mio 变体）；肯定者→**蜉蝣族**（#4514/#4518，EN effirmer/ephemeran）；林巴的/公司→**边狱巴士**（#4083/4084，Limbus Company，与 #3076 统一）；迪娜→**邦比娜塔**（#3581，EN Dina 是 Bambinata 截断）；哈利→**埃里克**（#3663，EN Harry 是 Eric 误听）；脐带追猎者→**伞状追猎者**（#3484，EN umbil/umbrell stalker 同指一生物）。
#   ③ **同一角色多写法统一**（本轮主力工作量）：阿什琳/阿什利/艾瑟琳/Ashling/Illing/Eling 六形同指一人 → 统一**阿什琳**（#1713/1716/1719 讨论名字读音处保留拉丁）；卢西奥/Leu/露西亚 同指导演 → 统一 **Leu**（#3671 的「露西亚」实为导演，该学院场景根本没有露西亚）；门徒/弟子 → **弟子**（EN Disciples）；Granger/格兰杰 → **格兰杰**；Iceling/Illing/Eling → 阿什琳；泰迪/Teddy → **泰迪**；比安卡/Bianca → **比安卡**；Omega/欧米茄 → **欧米茄**（5:4 多数形）；李/里 → **里**（EN Lee，PGR 角色官中）；红色形态/红色虚空 → **红色虚空**（EN red void）；希腊「里」的假计数已剔除（方位词里面/这里，非角色 Lee）。
#   ④ **两个必须记住的子串陷阱（本轮靠人工核对拦住，工具不会报）**：`flow` 的 STYLE_MAP 命中里 **#2259「戛然而止」含「然而」**、**#4286「十分钟」含「十分」**——都不是书面腔，**绝不能改**；`missing` 的 Player 规则会把 **Nikki player / GBF player** 误判漏译（跨游戏译「玩家」正确）。⇒ 任何「命中即改」的机械 pass 都必须先人工过一遍命中明细。
#   ⑤ **B1/B2 修 PGR_MISSING_CHECK 的两处真缺陷**（只读报告工具，不改 SRT 字节，**无需逐字节回归**）：(a) 原规则1 `\\bPunishing\\b|\\bGray ?Raven\\b|\\bPGR\\b`→须含「战双」，会把 **punishing virus**（中文已正确译帕弥什病毒）与 **Gray Raven=灰鸦小队** 都判成漏译 ⇒ 收窄为完整形 + PGR/GGR，virus 与灰鸦各自另立规则；(b) 原规则6 `\\bPlayer\\b`→须含「指挥官」会把跨游戏玩家误判 ⇒ 可接受词扩为 ("指挥官","玩家")。同时**手工补齐一校 10 专名 + 二校新确证名**（corrupted/Babylonia/Vanessa/Egret/strike hawk/ascendant/Bambinata 变体簇/Asimov/Nicol/science council/Pyroath/Atlas/Watanabe/Roland/Disciples/Omega/mistress/Mio/heterero/ephemer/Limbus）。⚠ **本表不由 `_register_entities` 投影**（state.py 只投影 TERMS/CTX/EXCLUDE），新增实体后必须手工同步这里，否则 audit 有锚、missing 查不到——这是本轮实测到的断层。实测规则 **9→32 条**、锚命中 **102→323 cue**、疑似漏译 **17→4**（剩余 4 处均为专名被跨 cue 拆开的假警报，如「异种」在 #3130、「生物」在 #3131）。⚠ 锚 `\\bNicol` **天然不匹配 Nicholas**（Nic-h-olas 第4字符 h≠o），故历史人名 Nicolas Flamel 不清算；**严禁放宽到 Nichol**。
#   ⑥ **B3 给 audit 扫3 加 `--window N`**（`kb.py:_cmd_audit` 签名加 window=0；扫2/3 判「官方名是否已译」改走 `zh_around`，与 missing `inspect.py:273-277` 同规；`cli.py:328-336` 传参并补 usage）。动机：ASR 常把专名跨 cue 切断（'a member of Vanessa's' / 'Egret squad.'），逐 cue 判定会误报漏校——本片实测扫3 的 5 处（#2615/3572/3587/3769/3807）**全是这类误报**。加 `--window 1` 后扫3 **5→0**；默认 window=0 时报告**逐字节不变**（additive，旧行为保留）。
#   ⑦ **B5 修既有裸键「皮肤→涂装」的肤色误伤**（改 `process()` 输出，**已做逐字节回归**）：`EXCLUDE_CONTEXT` 此前**只在 bi/ak 分支生效，pgren 分支没有回滚层**（engine.py 原 334-343）⇒ 新增 `EXCLUDE_CONTEXT["皮肤"]=("涂装",(r"\\bdark skin\\b", r"\\bskin (?:colou?r|tone)\\b"))` 的同时，在 pgren 分支补上与 bi/ak 同构的负向排除回滚。回归：本片 src 重跑 `--pgren`，改前/改后基线**逐 cue 差异恰好 1 处 = #1232**（'Dark skin' 不再变「黑涂装」），其余 22 处 `皮肤→涂装` 照常生效。⚠ 残差：#760「These are coatings, I guess, like skins」里的「皮肤」是对英文 skins 的**注释词**（不替换则重跑成「涂装，就是涂装」）。**本轮实测：想用窄正则 `coatings…like skins` 把它一并回滚是行不通的**——EXCLUDE 回滚是 `new.replace(right, wrong)` 的**全行替换**（已知限制，见本文件 2026-11-07 条目），该行回滚前已含两个「涂装」（原有的 + 本规则产出的），回滚会把两者一并变回「皮肤」，得到「我想这些是皮肤，就是皮肤」，**比不回滚更糟** ⇒ 只保留肤色两条正则，#760 作为可接受残差（幂等检查显示这 1 处），成品侧保留正确写法。**要根治需把回滚改成「只还原本规则产出的那一处」**（按位置而非全行 str.replace），属待办。
#   ⑧ **未做（明确记录）：B4 tag 硬约束校验**。用户本轮要求优化的是 `subtitle_calib_merged.py`，而 tag 约束在 `calib_ai_agent.py:_build_tags`（考 5:2:2:1 配额、`_tag_work_rank` 频次、`_tag_attested` 佐证），且改动需 `_selftest_calib_ai` 回归。代码现状：**只有 `seen` 全等去重，没有「tag 间不重复用词/字」与「tag 与标题子串级不重复」的校验**。本轮 tag 用人工按「成品频次降序 + 单字级互斥 + 与标题单字级互斥」选出并附校验表；代码化留后续。
#   ⑨ 门禁：`verify OK[bi]`（timestamp/reference/marker diffs 全 0，content diffs **4132**）、`LENGTH OK`（超限 0，最宽 22.0）、`flow` **FLOW OK**（行首标点 0 / 超宽 0 / 语气填充词 0 / 悬挂连词 0；书面腔 36→33 且余下全在剧情旁白与 PV 军事段，属该文体正常用词，按方案保留）、**12 项自研严格结构断言全 PASS**（含方括号标记字符级守恒、无假名/谚文混入）、18 项定向残留全 0、`align-audit --strict` 的 A 类 48 处**经与一校成品对比证明为相似度启发式误报**（一校同样 48 处、样本全是「嗯，」「很可爱。」这类泛用短句；verify 已证时间轴与序号逐条字节相同，无真串位）、`build --check` CHECK OK、`terms-check` 两表各 0 隐患、`_selftest_calib_core` **PASS 381 / FAIL 0**、`kb-lint` 12 处/494 提示（与改前一致，本轮新增条目零新增问题）。
# 2026-11-09 《【Punishing: Gray Raven】A Comet's Afterglow ☄️ !pgr #ad》续校合成 + 真源回灌（姫宮りえ / Phase Connect，4667 cue，4:05:34 赞助直播 reaction，英语原声 + 谷翻中文，**中文在上/英文参考行在下**，CRLF 无 BOM，--pgren）：本轮是**接续 2026-11-08 22:46 中断的半成品**并首次合成成品。旧产物＝--pgren 基线 126 处 ＋ 21 个 fix TSV（3082 cue）＋ 未落盘的 seg08 全量 579 条（内嵌在 data/tmp/gen08.py 的 DATA 字符串）；本轮回收后覆盖 3662/4667，补写真实缺口 **1005 cue**（865-1168 涂装闲聊 / 1620-1752 奥斯曼·君士坦丁堡历史跑题 / 2053-2336 剧情场景 / 2637-2920 4.9 PV 军事旁白，四区并行 worker + 统一口径卡），再做全片译名一致性 45 处、方括号标记原样恢复 84 处。终稿相对机翻源 **4116 cue 中文行改动 / 551 保留**，覆盖率断言 4667/4667 零遗漏。
#   ① **三个会静默失败的坑（本轮实测坐实）**：(a) `subfix` 的 `_load_subfix_tsv` 要求 **≥3 列**，而旧 worker 产物全是**两列** `序号\\t新行/keep` ⇒ 直接喂进去会**一条规则都不加载、0 改动且不报错**；必须转三列 `num\\t\\tnew` 并**丢弃 keep 哨兵**（脚本不认识它）。(b) **`--pgr` 是死模式**：engine 里 terms={}、侧车路径写死 `g:\\SOLO工作\\pgr_rhythm_rough\\pgr_overrides.tsv`（本机不存在）且无 CLI 可换路径 ⇒ 战双英语片必须用 **`--pgren`**。(c) **不要用 `merge`**（不支持多行校准文本且 verify 查不出行数变化），本片每 cue 恰 1 中文行，`subfix` 多轮叠加即可。
#   ② **旧半成品两处数据缺陷**：`seg03.fix.part3.tsv` 第 131 行序号误标 1500（实为 1600，用英文参考行 "like myths and legends?" vs #1500 "ear now. This is awesome." 双向坐实）；**5 处纯标记行覆盖**（#593/#608/#612/#613 `[笑声]`→`[笑]`、#4151 `>> [清喉咙]`→`>> [清嗓子]`）会被 `_MARKER_ONLY` 判 INVALID ⇒ 一律剔除保留原标记并留痕。
#   ③ **译名漂移根因＝旧口径卡缺世界观术语**：上一轮各段 worker 把 Corrupted 写成「腐化者/腐化」37 处（官方**感染体**）、Babylonia 写成「巴比伦」4 处（官方**空中花园**）、Vanessa 写成「瓦妮莎」6 处（官方**凡妮莎**）。本轮扩充口径卡后按官方中文逐 cue 纠偏 45 处（感染体 28 / 空中花园 4 / 凡妮莎 6 / 意识 6 / 清庭白鹭小队 1）。**5 处英文锚定落在邻接 cue** 的 corrupted 碎句（#2470/#2491/#2583/#3047/#3056）靠人工读上下文坐实，机械锚定抓不到属预期。
#   ④ **短键误伤陷阱（保留不改）**：#473「塞莉亚」内含子串「莉亚」，但参考行是 `Selia` 而非 `Leia` ⇒ 探针实测原始源「莉亚」8 次、英文锚定成立 **0** 次，坐实不是莱亚，**禁加 莉亚→莱亚 键**。同理 #760「皮肤」是对英文 skins 的注释词（'These are coatings, I guess, like skins'）、#1232「Dark skin」指肤色 ⇒ 两处均保留；#1869/#3921/#4431 的「记忆」是叙事/病症本义（The memory fades / Memory loss / These memories）⇒ 保留，只改 6 处游戏装备系统语境。#2816-2818 英文 'strike. Strike what?' 是主播拿词开玩笑 ⇒ 保留「打击」，不改突击鹰。
#   ⑤ **方括号标记必须字符级原样守恒（verify 查不出）**：`verify` 只断言 `>>` 计数，**不查方括号标记**。本轮自研严格检查抓出 **84 处**标记被改动：NBSP `[\\xa0__\\xa0]` 被换成 ASCII `[ __ ]`、`[笑声]`→`[笑]`/`[哭泣]`→`[哭]`/`[哼哼]`→`[轻哼]`/`[歌唱]`→`[唱歌]`/`[清嗓子]`→`[清嗓]`、全角 `【音乐】`→半角 `[音乐]`、零宽字符 `[\\u200b\\u200b音乐]` 被清掉、**15 处审查符 `[ __ ]` 被直接删掉换成脏话**（狗屁/他妈/卧槽）、**1 处凭空添加标记**（#3092 参考行无 [music] 却加了，实为把 #3093 的标记上移）。修法：68 处按序自动把新标记替换回原标记文本，16 处逐 cue 手工定位插入点（依英文参考行语序），审查符一律还原不写脏话。⇒ **新增终验断言：`re.findall(r"[\\[【][^\\]】]*[\\]】]", 原中文行) == 同(终中文行)`**，建议后续同类片纳入门禁。
#   ⑥ 回灌（按 ark.py:300-304 约定**一律走 ENTITIES**，不写扁平表，否则丢 en/category/note）：新增 9 个 `modes=("pgren",)` 实体 —— 感染体(ctx 腐化者/腐化/腐败者，**长形必须在短形前**，因 pgren 分支的 ctx 按列表顺序执行而非长键降序)、空中花园(variant 巴比伦尼亚 + ctx 巴比伦)、凡妮莎(ctx 瓦妮莎)、清庭白鹭小队(ctx 白鹭队)、突击鹰小队(ctx 打击鹰/击钟，锚 `strike (?:hawk|clock)` —— ASR 把 Strike Hawk 听成 Strike clock)、帕弥什病毒(variants 惩罚性病毒/惩罚病毒，完整复合错形非通用词)、升格者(ctx 上升者)、莫斯梅/聆璃(**仅元数据无键**，本片零命中无实测错形，同 2026-09-22 音乐实体判例)；另经 audit + 官方检索追加 3 个（见 ⑨）：邦比娜塔(variant 阿米纳塔)、阿西莫夫(variants Asimov/Asimoth/阿斯莫斯)、尼科拉(ctx 尼古拉斯/尼古拉，长形在前)。ENTITIES 943→955、pgren 9→21。新表对本片机翻源基线 **126→164 处**（+38 逐条核验全为预期改进、零误伤，且新表是旧表严格超集无回退）；其中仅 #1878/#2012 落在整行重写覆盖之外，而这两条一致性轮早已改成空中花园 ⇒ **成品与新表管线输出等价，无需重建**。
#   ⑦ **未回灌**：记忆→意识（叙事/病症本义太多，ark.py 3.3a 戒律③已有判例）、皮肤→涂装（**既有裸键缺陷，见 ⑩；本轮不动它以免波及历史片**）、司令→指挥官（参考行 chief commander 语义含混，且终稿已由逐 cue 清零）、莉亚→莱亚（④ 坐实为塞莉亚/Selia）、**Asma**（是 plasma 子串，见 ⑨）、Iceling/Pepei/Omega/Deadlock/EFDon/Sarfish/Daminada Yakuro 等查无实据专名（一律保留拉丁原文，不臆造）；Ember 是**另一主播名**非游戏角色、Twitch/YouTube 是平台名，均正确保留。
#   ⑧ 门禁：`verify OK[bi]`（timestamp/reference/marker diffs 全 0，content diffs **4118**）、`LENGTH OK`（超限 0，最宽 22.0；**原始源本来 FAIL 2 处** #1433/#1434 是 ASR `tap tap tap` 被谷翻成「敲敲敲」重复 80/97 次、宽 82.5/97.0，改写后压到 ≤21）、11 项自研严格结构断言全 PASS（cue 数/序号/时间轴/每 cue 行数/英文参考行/BOM/CRLF 23334/无裸 LF/`>>` 计数/**方括号标记字符级守恒**/行宽）、覆盖率 4667/4667 零遗漏、译名异形残留 0、`build --check` CHECK OK、`terms-check` PGR_EN_TERMS/PGR_EN_CONTEXT **各 0 隐患**、`_selftest_calib_core` **PASS 381 / FAIL 0**（文档旧基线 319；工作树既有未提交改动 + 本轮新增实体使断言数上升，FAIL 0 且 PASS 未减少即无中途崩溃）、`kb-lint` 12 处问题全为既有项（**本轮 12 个新实体零新增问题**）。⚠ **用户要求不改格式 ⇒ 全程禁用 rewrap/断行**，每 cue 永远 1 行中文。
#   ⑨ **audit 顺藤摸出 3 个真漏校（都是「同一专名多种写法，出现次数少的那个是异形」判例），并踩出 2 个必须记住的边界**：pass4 再改 **37 cue**（邦比娜塔 9 / 尼科拉 26 / 阿西莫夫 3，其中 #2073 一条含两项）。
#     · **邦比娜塔 Bambinata**：谷翻按 ASR 噪声直译「阿米纳塔」9 处，参考行一簇变体 Aminata/Vamada/Babinatada/Bab/Ainatada/Amada/Babinada/Baminata 同指一人。三源确证官中（维基百科《战双帕弥什角色列表》直给「邦比娜塔（バンビナータ，Bambinata）」+ BWIKI 机体编号 BPM-11/指挥官凡妮莎 + 萌百导航「清庭白鹭小队（凡妮莎·忒修·邦比娜塔）」）；片内铁证＝该角色全程与凡妮莎/莱亚同框，且 BWIKI 载其出自**黑野**福利院、被黑野研究员收养成为凡妮莎的「妹妹」，与本片 #3569-3571 黑野澪线吻合。
#     · **阿西莫夫 Asimov**：科学理事会现任负责人（首席技官），出处 BWIKI 世界观/阿西莫夫 + 萌百导航「科学理事会 阿西莫夫」。本片 #1902/#1935/#1972 已正确作「阿西莫夫」，而 #2055/#2073/#2641 却留拉丁 Asimoth/Asma/Asimov ⇒ 少的那三个是异形。#2073 'Nicola pats Asma on the shoulder' 与 BWIKI 载「雷文治事件后阿西莫夫被**尼科拉**调用、远程对露西亚做意识海手术」的人物关系吻合。⚠⚠ **短形 Asma 禁入表**：它是 plasma 的子串，而 `_replace_report` 是无词边界的裸 str.replace，会产出「pl阿西莫夫」（#4259 参考行就有 plasma，只因中文行恰好无拉丁才没炸）⇒ 只逐 cue 处理。入表的是完整形 Asimov/Asimoth/阿斯莫斯，三者互不为子串、结果不含任一错形，幂等。
#     · **尼科拉 Nicola**：指挥中心成员（与哈桑/希尔达/赛利卡同列），官中「尼科拉」不是通用俄式音译「尼古拉」。双源：萌百战双导航「指挥中心 哈桑·尼科拉·希尔达·赛利卡」（多页面一致）+ BWIKI 阿西莫夫页对话原文「尼科拉：你……对保护构造体的意识这件事情好像有些特别的执着」。本片错写 29 处。⚠⚠ **本轮最险的误伤，靠抽样打印抓住**：盲目「尼古拉→尼科拉」会把 #1595/#1596/#1598 的「**尼古拉斯**·拉梅尔/帕拉梅尔」一起改掉，而那是主播历史闲聊里的**炼金术士 Nicolas Flamel**（EN 明写 Nicholas Lamel / Nicholas Palamel），不是游戏角色 ⇒ 显式黑名单排除这 3 条。反之 #2522 'Under Nicholas's orders' / #2540 'Commander Nicholas' 与 #2921 'Following Nicola's orders' / #3025 'Commander Nicola' **同句式同角色**，是 Nicola 的 ASR 变体，应改 ⇒ 也不能简单用「尼古拉后面不是斯」一刀切，那会漏掉这 2 条。入表锚为词边界+Nicol，**天然不匹配 Nicholas**（Nic**h**olas 第 4 字符 h≠o）⇒ Flamel 永不误伤；代价是这 2 条 Nicholas 变体保守漏放、由逐 cue 收口。**严禁为捞它们把锚放宽到 Nichol**，那会炸 Flamel。另 ctx 长形「尼古拉斯」必须排在「尼古拉」前，否则产出「尼科拉斯」。
#   ⑩ **终稿幂等检查暴露一个既有表缺陷（非本轮引入，带证据留档待裁决）**：用新表对成品再跑 `--pgren` 只剩 **2 处**改动，且**两处都是错的**——既有裸键「皮肤→涂装」（ark.py:297，2026-09-11 入表）把 #760「我想这些是涂装，就是皮肤」改成「**涂装，就是涂装**」（EN 'These are coatings, I guess, like skins'，此处「皮肤」是对英文 skins 的注释词），把 #1232「黑皮肤」改成「**黑涂装**」（EN 'Dark skin' 指肤色）。⇒ 坐实硬契约第 4 条：「皮肤」是通用中文词，本不该作裸键。**本轮按既定方案不动该既有键**（避免波及 2026-09-11 远信回响等历史 pgren 片），成品保留正确的「皮肤」；建议后续单独一轮改为 ctx 锚定 + EXCLUDE_CONTEXT 负例（dark skin / coatings…like skins），并跑历史片逐字节回归。
#   ⑪ **本轮流程事故留痕**：①一个被中断的规划 subagent 越权改了片源目录的 `seg03.fix.part3.tsv`（11:41:08，把第 131 行误标的 1500 改成 1600）——改动本身正确且经英文参考行双向坐实，予以保留并写进 dropped.tsv；原始机翻源与英文源全程未被动过（mtime 仍 11-08 10:49）。②4 个补写 worker 各自在片源目录根留下了未授权草稿 `seg02g/03g/04g/05g.fix.tsv` + `seg08a/08b.fix.tsv`（其中 seg05g 用的是错误术语「腐化者」、seg08a/b 重做了已被 gen08 覆盖的区段）⇒ **原件一律不删不改**，复制归档到 WD/_agent_scratch/ 保全，只采用通过验收的授权产物。⇒ 教训：给 worker 的授权必须显式写明「唯一可写路径」，且验收要独立重跑断言而不是信汇报。
# 2026-11-08 《ARKNIGHTS X ARCAEA SONG LIST REACTION》二校 + 真源回灌（kukkikaze，204 cue，英语原声 + 谷歌翻译中文，**中文在上、英文参考行在下**，CRLF 无 BOM，--ak）：一校 --ak 基线 15 处（Arcaea/CC/横幅，多数方向不对，仅作诊断）→ 逐 cue 整行重写 201 处（204 条全覆盖，fix.tsv old 留空）→ 二轮润色 3 处 → 二校以官方中文逐句复核再改 2 处（#162/#163「明日方舟第一次在中国开服务器」改判为《韵律源点》：国服 2026-11-03 由 lowiro 开发、心动发行上线、百万预约，而方舟国服 2019-05 早已存在；原句「只有现在才在中国发布，就在我拍视频时」精准对应国服时间线，后续 #166/#167 的「不知道明日方舟是什么」指国服新玩家，保持不动）。官方底表（TapTap 韵律源点公告 8 首付费曲 + Renegade 免费曲、Arcaea 中文维基、PRTS）：Speed of Light=喧闹法则 EP、Miss You=艾雅法拉角色曲、Radiant=耀骑士临光角色曲、ALIVE=2020-08-25 单曲、Operation Spectrum Battle Theme=危机合约#5 光谱行动、Fading Sky=危机合约#8 寻昼行动、Somniomancer [null set]=Crywolf 众生行记。回灌：AK_TERMS 补 拖车光伏→预告 PV / 拖车 PV→预告 PV（谷翻把 trailer 固定译成拖车）、IS5→集成战略5（表内原只有 IS-5/IS6）；AK_CONTEXT 补 12 条英文锚定：Aikatsu 三态按「联动全名→Aikatsu staff（方舟）→其余一律韵律源点」固定顺序（顺序动了会互相吃掉）、cybermiso→网络导弹、tigerlily→老虎莉莉、Ajurika→阿朱里卡、Nekomancer→Somniomancer [null set]、mortal Taiko skin→桃金娘的太鼓联动皮肤（方舟×太鼓之达人 2025-07-22 皮肤是桃金娘 Myrtle）、Pirate and Blade 两形→黄铁行动和利刃行动、Mensa→「……已至。」；_MUSIC_AK 补 Operation Spectrum Battle Theme / Fading Sky（Alive 已在表；Somniomancer [null set] 已于 2026-11-08 众生行记轮入表）。**未回灌**：Aikatsu→韵律源点的裸键（同一 ASR 形对应方舟/韵律源点两义，只能靠锚点顺序）、Mensa→「……已至。」的歌单位置推理（依据是官方 8 曲序与视频枚举顺序吻合，非逐字音证）、Nols/AS→临光/艾雅法拉（全片仅两首角色曲的推断）、「……已至。」本身未进 _MUSIC_AK（塞壬唱片归属未确证，不臆造）、「拖车」单字裸键（拖车=tow truck 会误伤）、#162 的 Arknights→韵律源点（国服语境推断，只在 fix.tsv 落地）。门禁：build --check + _selftest_calib_core + terms-check + kb-lint + 终稿幂等 + 历史片回归；verify OK[bi]（timestamp/reference/marker diffs 0）、LENGTH OK（超限 0，最宽 24.0）。
# 2026-11-08 《VTubers can't wait to meet Lily!!! | Wuthering Waves 3.8 Special Broadcast》二校（英声+谷翻中文，111 cue，bi，CRLF 无 BOM）：一校 76 处；二校按官方 3.8 中文修 13 处（安魂、第二索拉学院/三年级转学生、月沉霜/星炬学院戏服、联邦战区播报、服饰/唤取），并把误伤回灌真源：EXCLUDE_CONTEXT 交通语境「乘客→异客」回滚；Metaphor 收紧为需 ReFantazio/Atlus；CONTEXT_MAP 增 Lili→丽丽/莉丽→莉莉、鸣潮 gacha 抽卡→唤取（双锚）、Second Solaris Academy→第二索拉学院；BILINGUAL_TERMS 增雪平贵飞→绯雪、第二索拉里斯学院→第二索拉学院；ja.py 第2ソラリス学園目标纠为第二索拉学院。低置信未回灌：梅塔/Releader/站名/Kokei/首相。
# 2026-11-08 《TOP 5 Arknights OST!! | The Masses' Travels OST reaction & commentary》二校 + 真源回灌（Seku-Senpai，494 cue，英语原声+谷翻中文，**中文在上/英文参考行在下**，CRLF 无 BOM，--ak）：一轮 --ak 基线 7 ＋ 逐 cue 整行重写 355 ＋ 二轮 2；二校以官方中文逐句复核再改 6 处：亚当·古布曼（#291，按 AK_TERMS 既有权威键回改）、音律联觉（#483 Amity≈Ambience Synesthesia，上文刚看完音律联觉 Crywolf 现场自证）、记不住名字（#230 Elvis Names≈bad with names，全片记不住名字自证）、撤回 FedEx→Faith Enlightenment 推断（#113 时间轴不符：08:28 战斗曲2尚未开始，改中性表述）、萨科塔（#142 Sanka≈Sankta）、The Blessed Movement（#145 官方系列名，Terra Wiki：众生行记＝该系列第三作）。回灌：ENTITIES 新增 众生行记（variant 弥撒旅行）/音律联觉（variant 氛围和麻醉）/塑心（Virtuosa，仅元数据无键）；AK_TERMS 补 方舟战争/光环环球化；AK_CONTEXT 补 Crywolf 的「狼来了」参考行锚定（狼来了是普通成语禁裸键；react 无 ctx 槽故落 ak）；_MUSIC_AK 补众生行记 OST 6 曲并把 Somniomancer (Null Set) 规范为官方写法 [null set]；Crywolf 实体 modes 补 ak。**未回灌**：朝圣/The Pilgrimage（锚不唯一：re.I 下定冠词与泛指同形）、organ/verse/bridge/brass（英文锚多义，剧情片合法义误伤不可控）、未决项 Trig odia 等（查无实据保留原样）。门禁：build --check ＋ _selftest_calib_core PASS 319 ＋ terms-check ＋ kb-lint ＋ 终稿幂等 ＋ 历史片回归；verify OK[bi]（timestamp/reference/marker diffs 0）、LENGTH OK（超限 0，最宽 27.0）。
# 2026-11-07 《[명조] 띵연시 + 릴리 드디어 나오는 구나! ｜ 3.8공방 같이보기》二校 + 真源回灌（감군장，874 cue，韩语原声＋谷翻中文，中文在上/韩语参考行在下，CRLF 无 BOM，--ko）：一校名词级 54 处；二校按用户裁决做**全片逐句精修**，并以官方 3.8 中文逐句核查漏校/漏译。新增 KO_CONTEXT 批次：로버/Rover→漂泊者（9 种错形；负向前瞻排 랜드로버/Land Rover）、레조네이터/공명기/공진기→共鸣者、페이쉐/Feixue→绯雪、진저우→今州、릴리→百合→莉莉（백합 不动）、쿠로→Kuro→库洛、Ming.Q→明Q、황룡→黄龙→瑝珑、세컨드 소라/소울/소라 2/Second Soul→第二索拉、소울:/네임 오브 드림즈→第二索拉：未名之梦、라하이 블록 역전→拉海洛方块·逆转、가챠→唤取（长错形先行，避开扭蛋机）、Waves/웨이브스/폭풍의 파도→鸣潮、꿈속의 백합/The Withered Lama→旧梦凋零的百合、PSS的→PSSR的（长错形保幂等）。另追加：공명→共鸣、스피릿 트레인→灵魂列车、내일의 꽃→予以明日的花束、드림 챌린지/꿈결 같은 도전→梦野寻奇、속성→属性、선수→玩家、플래너→策划。KO_MISSING_CHECK 同步补 18 条。官方依据：3.8 前瞻通讯（TapTap/微博官方帖、版本 PV「旧梦凋零的百合」、第二索拉：未名之梦、拉海洛方块·逆转、唤取、瑝珑、PSSR）。收尾：build --check ＋ _selftest_calib_core ＋ terms-check ＋ kb-lint ＋ 历史韩语片回归 ＋ r2 幂等。
# 2026-11-07 《3.8 Livestream Watch Party! - Lily the Armed Healer! - Episode 68》二次校准 + 真源回灌（AleXXorTV，2675 cue，英语原声 + 谷歌翻译中文，**中文在上、英文参考行在下**，CRLF 无 BOM，bi）：一校 81 处（术语趟 62 → 人工回退 30 处误伤 → 干净基线 32 ＋ 逐 cue 精校 56）；二校以官方中文逐句复核漏校/漏译。verify OK[bi]（timestamp/reference/marker diffs 全 0）＋ 独立字节级断言（2675 cue／13374 CRLF／无 BOM／924 个 >>／240 个 NBSP／12 条纯拉丁豁免行）。
#   ① **Sushi 锚是本轮最贵的真 bug**：`CONTEXT_MAP` 的 (r"\\\bSushi\\\b","寿司","穗穗") 只看「参考行出现 Sushi」，无法区分共鸣者穗穗(Suisui) 的 ASR 形与真·寿司 ⇒ 一校 5 处真食物寿司被误改（c51/60/69/164/166）。且 `EXCLUDE_CONTEXT["寿司"]` 现有 21 个食物词对这 5 处**全不命中**——c51 参考行只有孤词 "sushi."，无任何词可锚 ⇒ **「靠负例回滚」对 c51 根本无效，锚本身必须收紧**。修法：改为**双 lookahead**（要求同参考行另见养成/游戏语境词 wuthering/resonator/pull/banner/… 才认定是穗穗），同时把负例词表扩为第二道防线（indulge/invention/bowl of/in love with/寿司店/购买…；**禁 \\\bmy\\\b**，过宽会把真穗穗场景一起回滚）。
#   ② **Echo 单数全漏**：Entity("声骸") 的 ctx 正则 \\\bechoes?\\\b 只匹配 "echoe/echoes"，**不匹配单数 "echo"**（实测 re.search 返回 False）⇒ c432「回响技能DPS」/ c481「老回声回声的改造」两处单数 Echo 全漏。修法：ctx 改 \\\becho(?:es)?\\\b 并补 wrong 侧「回声」（覆盖 ASR 叠词行）；**只动 ctx 不动 variants**（避开 state.py 投影冲突 SystemExit），且 `bilingual.py` 侧的双 lookahead 锚（要求养成语境词）**保持不动** ⇒ 历史片源命中面不变，仅新增单数 Echo 命中（须走逐字节回归）。
#   ③ 新增映射（全部走参考行锚定，硬契约第 4 条禁裸键）：Shishia「什希亚」→炽霞（库洛官网 mc.kurogames.com/main/news/detail/160「炽霞 CHIXIA」；上方 Chishia 锚的 wrong 侧是「奇希亚」，本片是「什希亚」故不命中）；Lily「百合」→莉莉（3.8 新共鸣者，官方中文「莉莉」；**「百合」是高频通用词，禁裸键**，另配 EXCLUDE_CONTEXT["百合"] 防把既有正确形「光百合/光之莉莉」二次咬成「光莉莉」——terms-check 的 ctx 叠字检查查不出「百合」∉「莉莉」）；Kuro quality「库洛品质」→「库洛游戏品质」（官网 kurogame.com「库洛游戏 KURO GAMES」）。Abrais→阿布拉克萨斯 的锚本就存在且命中，一轮以「证据不足」回退，本轮补齐官方依据后**解除回退**。
#   ④ **AION 2 段官方中文几乎不存在**：国服主体是**盛趣游戏（世纪华通）不是腾讯**；检索 aion.sdo.com / aionact3.web.sdo.com / tw.ncsoft.com/aion2 后，除 Shugo=树古（国服任务文本）、Balaur=龙族（系列沿用）、Kaisinel=凯西内尔（台服）外，22 个专名（Sura/Drana/Thronos/Sumion/Atraa/Poeta/Aarius/Davian/Sever/Feros/Foss/Furnus/Hagna/Ethna/Ludus/Prophy/Zolon/Akarus/Bulwark…）**无任何官方中英对照** ⇒ 一律保持音译并列入未采纳清单。⚠ 八大职业官方中文名（剑星/守护星/杀星/弓星/魔道星/精灵星/治愈星/护法星，国服官网有）但**本片全片零命中**。
#   ⑤ 刻意不改：Ananta「阿南塔」→「无限大」（无限大是**网易另一游戏**，本片 c536/c540 上下文是主播聊别家游戏，改了误导）；c857「哪个」（Yang+beautiful 跨 cue 碎片，改「秧秧」=凭空造义）；c481 的 ASR 叠词「回声回声」只换术语不删叠词（删字属整句改写，超「只做名词级校准」准入）。
#   ⑥ **二校终稿相对机翻源 86 处**（一校 81 ＋ 二校 6，其中 #1260 为同行二次改动只计一次）；本轮新增 6 处＝#384 阿布拉克萨斯（解除一轮「证据不足」回退）、#432 声骸技能DPS、#481 老声骸声骸的改造、#437 炽霞、#1244 莉莉、#1260 库洛游戏品质。回灌与门禁：随本次重新生成一并回灌 ja.py 的 47 条新锚 ＋ 生成物 9 条旧锚、bilingual 6 条新键、ko 2 条旧键；build --check CHECK OK、_selftest_calib_core PASS 319 / FAIL 0、terms-check 23 处（基线 22 ＋ ja 回灌带入 1 处哨兵型）、kb-lint 9 处问题 / 491 提示（基线 9 / 493）；**5 个历史片源逐字节回归全 IDENTICAL**（3.8 日语片 / 方舟 EP17×2 / 300 天片 / 38dev），本片 11 条差异全为预期改进；旧单体备份 data/backup/monolith_before_20261107_aion38r2.py。
#   ⑦ **「百合→莉莉」的历史片源误伤与二次收窄**（本轮最险的一次，**逐 cue 人工发现不了，是历史片源逐字节回归抓到的**）：\\bLily\\b 锚首版把鸣潮 3.8 版本标题「旧梦凋零的百合」的官方英文 "Lily blooming alone in the crossfire of war" / "Lily weaves fleeting dreamlands"、以及关卡元素「几个百合踏板」（few lily pedals）共 4 处误改成角色「莉莉」——3.8 日语片 src_old.srt #478/#479/#527 ＋ 38dev_before_r3.srt #881。修法＝**不动锚**，只扩 EXCLUDE_CONTEXT["百合"] 负例（blooming / weaves / blooms / dreamlands / lily pedals ＋ 既有「光百合/光之莉莉」），修后 5 个历史片源全部 IDENTICAL；本片 #1244（Lily sales，角色销量）与 #1364（Lily.）不命中负例 ⇒ 仍正确归「莉莉」。⚠ 负例回滚实现是 new.replace(right, wrong) 的**全行替换**，若同一行同时出现正确的「莉莉」与需保留的「百合」会一并被换（本轮 5 处均无此情况）。
#   ⑧ **terms-check 的盲区（负向验证实测）**：故意加一条必误伤裸键「寿司→穗穗」时，terms-check **不报警**（它只查「短键命中另一条目替换结果」与「错形落在自己正确形内」），是 kb-lint 报出「条件冗余[bi]: ctx 规则永不生效」才拦住。⇒ **裸键类风险必须靠 kb-lint 兜底，不能只跑 terms-check**；同理短键类风险（负向 2「声骸→声骸堆叠」）terms-check 会报 10 处，说明其短键检测有效。
# 2026-11-07 《ソラリス・スターリーステージ Season 2》日语 reaction 二校 + 真源回灌（鷺原鈴音，476 cue，日语原声 + 谷翻中文，bi，CRLF 无 BOM）：一轮逐 cue 精修 223 行；二轮以 B 站官方中文 CC（BV1DzpG6CEEH，323 条、覆盖 Torch/风的名字/Loop in June/渐成禁忌/Close to you/致予新世界幕后/Felice 歌曲段）逐句复核，改用官中歌词措辞 42 处，并对 #128「越过六月」、#215「靠近你」两个有歌声无文本的空 cue 各补 1 行（时间轴不动）；verify OK[bi]（timestamp/reference/marker diffs 0）、LENGTH 16 处超宽均不宽于各自源行。
#   ① CONTEXT_MAP 表尾追加 8 条日语锚定（bi 生效）：菜鸟君（名長君=鳴潮 ASR）、开始短/开始上幼儿园（スタートーチ幼稚園，含 ASR 形 スタートちよち）、阿尔托/阿尔（アルト/アールト=秋水；短形只认 アルのキャラ/は/が，防 alto=中音）、拉海莱（ラハイロイ）、里纳西（リナシ）、Cartesia（カルテジア）。错形均为通用中文词/拉丁残留 ⇒ 按硬契约第 4 条禁裸键。
#   ② Entity('千咲')（entities_part1.py）补 "Chi-san" 变体：旧变体 "Chi-sa" 会把 Chi-san 咬成「千咲n」（本片 #98 实测），长键先行后修复。
#   ③ 回灌后对原始源片基线 7 → 14 处：新增菜鸟君→鸣潮、开始上幼儿园→星炬幼儿园、阿尔托/阿尔→秋水、拉海莱→拉海洛、Cartesia→卡提希娅、里纳西→黎那汐塔，#98 千咲n→千咲。
#   ④ 门禁：build --check CHECK OK；_selftest_calib_core PASS 319 / FAIL 0；terms-check BILINGUAL_TERMS 0 隐患。
#   ⑤ 低置信不入表：佑树桑、莫迪、露西老师、凛、莱因桑、碧、七山、Mawari、サート、カルテ、Doko式、库帕的拉斐罗伊；[音乐] 段不注入歌词（ASR 未检出语音）。
# 2026-11-07 《Vtuber reacts to Wuthering Waves OST 6: Dancing Through Fantasies, Chains of Oath, Saving Light +more》（Yuuma，331 cue，英语原声 + 谷翻中文，bi，CRLF 无 BOM，321 双语 + 10 个「.」占位）：一轮逐 cue 整行重写 297 行，二轮以官方中文复核补 11 行（累计 308 行）；verify OK[bi]（timestamp/reference/marker diffs 0）、LENGTH OK（超限 0，最宽 22.0）。
#   ① 官方名裁决（**推翻一轮「保留英文」**）：Saving Light＝《致新世界》（萌娘百科《Saving Light（致新世界）》+ QQ音乐/酷我「致新世界 Saving Light」+ 官方 OST 上架公告），KEEP_EN 里同时移除并改写注释；Pioneer Podcast＝先约电台（萌百译名对照表，日 先駆ラジオ / 韩 선약 방송국）；Madania＝Dasvidaniya＝《直到下次再见》（达妮娅 EP3.3，Cxssidy 演唱 / Crywolf 制作；NGA 实证俄语「再见」谐音彩蛋）；Ru＝鸣潮（上下文推断、中高置信）；当飞鸟划过天空英文名纠正为 When the Bird Glides Across the Sky（一轮记的 Glides In 是 ASR 截断）。
#   ② 曲名沉淀（music.py）：_MUSIC_WW 补 3 首人声曲——悠忽舞于梦中 / Dancing Through Fantasies（罗蕾莱飞行挑战 BGM）、誓约之枷，应许之愿 / Chains of Oath, Echoes of Promise、致以无名的抗争者 / Ode to the Nameless Martyr（《无名长诗》曲1，Thena A/Tarokiki/VISION SOUND）；当飞鸟划过天空补 en；_MUSIC_WW_BGM 补《泪焰终响》A Clash of Water and Fire（《无名长诗》曲16，credit 仅 Gokou、全辑演唱名单无其名 ⇒ 判器乐），entities.py 的 BGM note 同步补 Vol.7 出处。
#   ③ CONTEXT_MAP 表尾追加 35 条英文锚定：Saving Light 十态（节能灯/节约光线/拯救光明/节能 × 裸形与《》形，另加拉丁原形）、Dancing 五态（含《Dancing Through Fantasies》拉丁形）、Echoes of Promise 四态（含「承诺的声骸」——回声→声骸 是更早的 Bilingual 键产物，只登记 回声 会漏）、chains of oaths、无名烈士的誓言、水与火（含行尾锚，本片 #92 参考行只剩 "of Water and Fire."）、当鸟儿滑翔时 / 当鸟儿滑过天空时、先锋播客、哇哇 / 伍布尔斯 / WoWa、Madania / Denia、Ru Song / Ru 的 / Ru（只收 for Ru、Ru song、Ru content 三个限定锚，不建裸 Ru）、句末 and Clash、many views→太多播放量（旧键把 views 译成「次」）。错形全是通用中文词或拉丁残留 ⇒ 按硬契约第 4 条禁裸键。⚠ 带书名号的 wrong 必须排在裸形前，否则裸形替换书名号内部产出《《…》》（本片 #136 实测）。
#   ④ 门禁：build --check CHECK OK；_selftest_calib_core PASS 319 / FAIL 0；terms-check CONTEXT_MAP 11 处＝既有基线（新增条目零隐患）、BILINGUAL_TERMS 0；kb-lint 9 处＝既有基线。术语 pass 对本片机翻源命中 **7 → 26**（逐条与人工成品同向，无越权改写参考行：verify OK[bi]、reference diffs 0）；对人工成品复跑仅剩 **#143 一处**（先约电台 → 鸣潮先约电台），系 BILINGUAL 既有键的全称展开、EXCLUDE 因 right 含 wrong 无法回滚（engine 判据 wrong not in new），属口径差异非错误。⚠ 本轮自检起初 7 条 FAIL 全是并发会话写 _doc.py 带入的 SyntaxWarning（子进程 stderr 非空），以 PYTHONWARNINGS=ignore 复跑即 PASS 319 / FAIL 0，非本轮引入。
# 2026-11-07 《I have NO Idea What to Expect!! Wuthering Waves 3.8 Dev Stream》二次校准 + 真源回灌（MarcoMeatball，2699 cue，英语原声 + 谷翻中文，中文在上／英文参考行在下，CRLF 无 BOM，bi）：一校 246 处、二校相对一校净 **343** 处，终稿相对机翻源 **547** 处中文行改动；`VERIFY OK[bi]`（timestamp/reference/marker diffs 全 0）＋ 独立字节级断言（2699 cue／13494 CRLF／无 BOM／每 cue 恰 2 行）＋ `LENGTH OK`（超限 0，最宽 27.0）＋ 覆盖台账 2699＝改写 546＋keep 2147＋豁免 6（差集为空）。
#   ① 官方口径（阶段 A 检索）：Somnoire=**心之集域**（IGN 官方英文 Somnoire: Night City＝3.4 联动「心之集域·夜之城」）、Lily 双形态=甜梦/噩梦、Evercold=FF14 8.0**银海之天舟**（百度百科；⚠ 一校曾拟把「银海之天舟」当误译改英文，实为正确译名，已保留并改「永远寒冷」）、3.5「遗音扶剑，荡梦而歌」（秧秧·玄翎/穗穗）、3.6 清宵/景燃、3.7 心/锁暝、3.8「旧梦凋零的百合」＋主线「予以明日的花束」＋活动「第二索拉：未名之梦」「梦野寻奇」「天傀劫煞」。
#   ② 主要错形族：新美联储/新任美联储/新的美联储/新喂养→新联邦（12）、相扑(者)/Sonoir/Somoir/somir/sonar/Sonora→心之集域（10）、陷阱(游戏/玩家/空间)→抽卡(游戏/玩家/圈)（20）、幻影之刃/幻刃零(式)/芬之刃零→影之刃零（7）、ZZ/Zen→绝区零、Star Rail/星轨→星穹铁道、Genchin/Ginchin/Kenchin→原神、inuma/Ryden Shogun/闪电→稻妻/雷电将军、韩龙/胡安龙/弘工/哈农→瑝珑、须梅鲁/Sumeu/Sumero/苏美罗→须弥、方丹→枫丹、斯尼什娜雅/斯内斯→至冬、Leu/Liuit→璃月、Pentaconi→匹诺康尼、Scaramoosh→散兵、法图勒→愚人众、加尔雷纳/Galrena/Alrena→嘉贝莉娜、雷尼塔→黎那汐塔、Laairoyy/La Hiroya/La Hiroy/La Heroy→拉海洛、帕隆/Palon→派蒙。
#   ③ **回灌后按既有表回退自己引入的 3 处「伪新形」**：`边狱巴士→边狱公司`、`Craman/Kraman→摄像师`（2026-11-02 判例：cameraman 吞音，非合作者姓名）⇒ 二校把 #1460 改成「边狱巴士」、#2598/#2599 改成「Kraman」属方向性错误，已回退。判据：**回灌后先跑一次 bi dry-run，看「存在术语表错误形式的块」是否归零**——它一次就抓出这 3 处冲突。
#   ④ **纯拉丁中文行会让 verify 崩 `language layout changed`**（本片 #200/#298/#599/#794/#915 实测；subfix 对这类 cue 直接报 UNLOCATABLE「无中文行」）⇒ 落点必须带汉字：`前言→Promeius 这个词`、`元→元（Meta）`、`BLOOMINGFLOWERS→就是 BLOOMINGFLOWERS`、`SCHOOLLIFE→SCHOOLLIFE 这个码`、`《Denture Attack》→《Denture Attack》这游戏`、`（Odyssey）→（英文名 Odyssey）`。subfix 无法定位时用一次性 `fix_latin.py` 精确替换首文本行，改后 check_layout 归零。
#   ⑤ **AC8 曲目 Nightmare 的既有 Entity ctx 会吃掉所有含 nightmare 的「噩梦」**（本片 #231/#574/#1004 实测）⇒ 按最小改动改用同义「梦魇」，`entities_part2.py` 的 AC8 锚不动（同 2026-11-02「不为单片收窄全局规则」判例）。
#   ⑥ 沉淀（只动 DATA 侧、LOGIC 零改动）：`BILINGUAL_TERMS` +41 键（全部整体串唯一：新美联储族/索莫尔/索米尔/影之刃零族/嘉贝莉娜族/须弥族/拉丁 ASR 族 Genchin/Ginchin/Kenchin/Genjin/inuma/Inuma/Pentaconi/Scaramoosh/Laairoyy/La Hiroya/La Hiroy/La Heroy/Yangyuk/Yangyong/Yongyong/Yongyang）；`CONTEXT_MAP` +20 条窄英文锚（Somnoire 族 4／gotcha 陷阱族 4（长形在前、裸「陷阱」最后）／Star Rail 2／Tinari／Raiden Shogun／Inazuma／Huanglong 3／Spectro／resonance／Metaphor／Palon／tribalism）。裸键拒绝项与理由写进表注释（陷阱/星轨/小径/隐喻/帕隆/声纳/相扑/田霏宇/韩龙/哈农/索诺拉）。
#   ⑦ 验收：`build_calib_monolith --check` CHECK OK；`_selftest_calib_core` **PASS 319 / FAIL 0**（与改前持平）；terms-check `BILINGUAL_TERMS` 0 隐患、`CONTEXT_MAP` 11 处＝既有基线；kb-lint 9 处问题＝基线（提示 467→482 系 20 条 ctx 派生伪实体缺 en，信息级）；幂等：新表对终稿 **0 改动**、对机翻源命中 223→**308**；跨片回归：3.8 Watch Party 片 5 处差异**100% 可归因于新增键**（幻刃零式/Genjin/索诺拉/声纳×2，均为改进）、3.8 Preview 片与日语参考行鸣潮片 **逐字节相同**。旧单体备份 `data/backup/monolith_before_20261107_38dev.py`。
# 2026-11-07 《影之刃零》EP.1 二校（Shylily Gaming，1418 cue，--pbz）：以官方中文核对后修正 30 cue——庞镇（原旁镇）、虚空/虚空大人（Lady Inanis/Anise，原安妮丝）、炼邪（Forge，原福尔奇）、斧老大（Axemaster，原斧头大师）、巨凶斧（Axe of terror，原恐怖之斧）、残钢刃（Jagged Steel，原锯齿钢刃）、怪面（masked walkers，原面具行者）、冥主/冥使（Shadow Sovereign/shadow edict，原影主/暗影诏令）；PBZ_TERMS 增 9 键、PBZ_CONTEXT 增 15 条英文锚定，PBZ_MISSING_CHECK 排除 Phantom Edge 误报；`VERIFY OK[bi]`（timestamp/reference/marker diffs 0）、`LENGTH OK`（超限 0，最宽 24.0）、PASS 319 / FAIL 0。另修上轮 heredoc 写入把反斜杠 b 误写成 0x08 的 108 处控制字符（导致新增锚定规则失效）。
# 2026-11-07 《명조》3.8 버전 프리뷰 「아득한 꿈속, 잔잔히 스러진 백합」 리액션 二校 + 真源回灌（Minimallow，693 cue，韩语原声＋谷翻中文，中文在上/韩语参考行在下，CRLF 无 BOM）：一校逐 cue 精修 520 首行＋官方简繁重复行同步 52，二校补 #14 瑝珑、#519/#525/#526 椿（카멜=Camellya）。
#   ① 本片最大类错译＝**韩语专名被谷翻当普通词直译**：치사→「致命」、카멜→「卡梅莉/Camel/骆驼」、리나시타→「里纳西塔/Rinasita」、퀵스→「快速闪避/跳跃/求和/剪辑」。这些中文错形均为普通词，裸键必误伤，全部走 KO_CONTEXT 韩语锚定（카멜 必须 (?!탈) 排 카멜탈=坎特蕾拉）。
#   ② 裸键只收非词专名错形：里纳西塔/卡提西亚/心智狱/换梦/王魂/百和花/神方地/为名之梦/天奎结煞/全西战略/获得新干。**「黄龙→瑝珑」按 bilingual.py 既有判例（同音误写词、禁入裸键）不进表，#14 由逐 cue 修正**；瑝珑以萌娘百科＋百度百科「瑝珑一庭六州」为准（上一轮误作「煌珑」，本轮纠正）。
#   ③ 刻意不收：糟糕→千咲（一词多义，替换产病句，保留逐 cue）、百花→百合花（官方原句「百花不再只能开在战场之上」本身正确）、库洛游戏→游戏公司（口语语境）、低置信专名（十王子/希基/Tteoksem/杨米/阿梅卡/Kaedo/梦奇/生批灵/中端葫芦）。
#   ④ 验证：回归 diff 恰为 27 cue（16/25/105/127/152/183/184/249/250/251/253/285/317/323/389/396/397/493/494/497/519/521/522/525/526/611/669；#14 无规则、人工修），无二次替换；#153/#336 首行带谚文残尾，被 _split_cue_text 判为参考行、TERMS 不可达，按混排乱码逐 cue 处理（本轮已修）。成品结构 693 cue/CRLF 3464/BOM 无；length 超宽 41（源 42）、最宽 134.5（源 139）。
# 2026-11-07 Velo City Extra《THESE ARE LIKE MOVIES! First Time Reacting to Wuthering Waves Cinematics》（314 cue，英语原声→日语机翻参考行→谷翻中文，bi，CRLF 无 BOM，303 双语＋11 空 cue）：一期逐 cue 重写 169＋术语基线 3，二期以官方中文对撞补 15，终稿相对机翻源 **176** 处中文改动；verify OK[bi]（timestamp/reference/marker diffs 0）＋LENGTH OK（超限 0，最宽 31.5）＋11 空 cue 与逐 cue 行数断言全过。\n#   ① **日语参考行吃不到既有英文锚（本轮根因）**：2026-09-08 NIKKE 三短片片沉淀的 Wuthering→呼啸山庄、Jinshi→今汐、Jinzhou→今州 全按英文写，本片参考行是 嵐が丘／ジヤン／ジン・セイ／ジンジョ ⇒ 术语基线只命中 3 处。修法＝CONTEXT_MAP 末尾新增**日语锚定同义条 14 条**（既有英文锚不动，两种片源各走各的），复跑对本片机翻源命中 3→15（含 #125 的拉丁残留形 Jin Sei 与 #151 的「改变」，键一律取中文行实际形态）。判据复述：同一专名要按「参考行语种」逐通路登记，跨语种不会自动继承。\n#   ② 二期官方口径：Dawn Arrives 官方中文＝《天明》（B 站官方合集 BV1XJjZzkEfm），官方宣传语「被传至手中的剑，将为人们带来天明。」⇒ #264/#265 逐字回写（两行比原机翻行宽 +1／+3，仍远低于 32 上限，属官方台词精度优先，已在校准说明留痕）。\n#   ③ **通用词／地名一律锚定（硬契约 4）**：济阳（山东地名）、金赛（⊂韩国演员「金赛纶」）、嫦娥（神话人物）、琪琪（常见人名）、老板歌、谐振器（声学术语）全部只走参考行锚定，未进裸键表——哪怕它们是纯音译串，子串误伤面也不为零，这是本轮与 2026-10-30「金汐／今析可直接裸键」判例的分界依据。\n#   ④ 二校推翻／修正：#157/158「她统治这个国家」判为误译（彼女は国をまたいで移動する＝跨越国境）⇒「她要跨越这个／国家吗？」；#225-227 主语错乱（彼女は自分が…予知夢を見た）⇒「她以为／自己／做了个预知梦…」；#274-276 重写为「所以，另一个我／说，骑士／这个称谓早已失传」。\n#   ⑤ 低置信保留（勿再硬猜）：塔 Setmark、阿尔门德拉城、卡纳克、Katea、LBA、扎克、珍妮——无可点验官中，按戒律留原形并在《校准说明》§4 逐条列明。\n# 2026-11-07 《影之刃零》EP.1 校准（Shylily Gaming，1418 cue，英语原声 + 微软翻译双语，--pbz）：基线 2 处 + 逐 cue 整行重写 1005 cue，合计中文改动 1007 行；VERIFY OK[bi]（timestamp/reference/marker diffs 全 0）、LENGTH OK（超限 0，最宽 24.0）。沉淀 20 条专名级键（库亚寺→苦叶寺、北熙/北希→碧海、蓬仁/蓬占/蓬灿/潘根/蓬镇→旁镇、查奇→杀气、呼啸波涛→《鸣潮》、血腥/血质成就→血色成就、伊诺尼斯/伊纳尼斯→安妮丝、绝地组织/绝地武士团→组织、血肉百合→血肉莉莉）与 26 条英文锚定语境（Anise/Beihi/Kuya/Pangen/Sanguine/order/axe/bumper/keys/boss/mortar/charge/camera/invisible wall/Nuggets/Herald）；通用词（老板/勋章/密钥/保险杠/冲锋/掘金队等）一律走 CONTEXT，不入裸键。低置信保留：武殷、灵魂裂谷岩石、舒、Y（玉儿原名）、祖江、幻刃、洪克大师、治疗马、奥林人、CDA 等。⚠ 4 个 cue（#187/#289/#746/#1040）中文行本身是 ASCII（?/I/. A），subfix 无法定位且改首行会触发 verify 版式断言，按「格式零改动」保持原样。\n# 2026-11-06 《샘웨 다시보기 23.07.01 ｜ 서브컬쳐 OST 월드컵 최신판》r3 精校回灌（samewaylong，4082 cue，韩语原声 ASR + 微软翻译中文，中文在上／谚文参考行在下，CRLF 无 BOM，--wwoc）：r1 逐 cue 整行重写 2170 + r2 统名 4（相对机翻 2176），**r3 相对 r2 再改 795 行、累计 2371 行**。本轮沉淀后 `--wwoc` 对机翻基线 **48 处**（沉淀前该表在本片只有 23 候选、人工实采 18）、对 r2 **20 处**、**对 r3 成品 0 处**——「对人工成品 0 改动」是脚本与人工结论等价的硬判据。收口：`VERIFY OK[bi]`（timestamp/reference/marker diffs 全 0）＋`LENGTH OK`（超限 0，最宽 27.0）＋`terms-check WWOC_TERMS/WWOC_CONTEXT 各 0 隐患`＋`PASS 319 / FAIL 0`。\n#   ① **决定性证据源是屏上对阵页，不是 wiki**：这类「서브컬쳐 OST 월드컵」片用 PIKU「이상형 월드컵」页面播放，屏上直接标 **轮次＋对局号**（如 `128강 43/64`、`결승전`）与 **左右两侧「[作品] 曲名」**。做法：按 cue 时间码 +3s 抽帧（`tools\\ffmpeg.exe`，1920×1080，时间码与视频零偏移），裁「标题行 1700×85@y=50」＋「对阵标签行 1700×85@y=690」两条纵向拼成 1700×170 条带，6 条一张联系表批量判读 ⇒ 215 节点／36 张表拿到 **193 条对阵、47 个作品、134 组「作品+曲名」**（含决赛＝[명일방주] Under Tides vs [킹스레이드] 자격）。比逐条检索快一个数量级，且能钉死 ASR 破碎形（물레캐스마일＝Moonlike Smile、스타이탄스＝AGE of TITANS、에픽세븐도 홀아비＝39/64 的《Promise》）。\n#   ② **键形必须取自机翻基线中文行的实际写法，不能取谚文/英文原形**（第五次踩同一坑）：先按参考行正则反查中文行实际形态 —— 천년의 깃털→**千年羽毛**、베리타스→**问真理**、라이브 피기스→**活猪**、정토 심판→**纯土判断**、물레캐스마일→**穆勒卡斯迈尔**、메멘토모리→**记忆碎片**、시인의 업무→**诗人职责**、아이언사가→**机动战争铁篇**、언더타이즈→**紧身裤／解开绑带**。按原形登记的键全是死键。\n#   ③ **通用词与正常语境词一律不入表**（硬契约 4），本轮明确拒绝 5 条并把理由写进表注释，免得后人再塞：`리버스→重返未来：1999` 与本片 60/64 屏上证据冲突（左标签实为 [림버스 컴퍼니] Canto Ⅳ Boss 1 Battle，리버스 컴퍼니 判为其误形），但参考行只有「리버스 그리고」不含 컴퍼니、无法锚定 ⇒ **不改既有行为**（会波及其它 OST 世界杯片），留逐 cue 覆盖；`검사`（本片 5 处命中里 3 处与黑色沙漠无关）、`밀레니엄→千年`、`비스마르크→俾스麦`（碧蓝航线里是角色名，正常语境要用）、`킹스레이드 자격→资格`／`라스트 샌드→最后的沙滩`（整串通用，只在单一片段成立）。\n#   ④ **CJK→纯拉丁会让 `verify` 判 `language layout changed`**（c2744 实测崩）：`紧身裤→Under Tides` 使整行再无汉字，行语言分类从「中文行」翻成「参考行」。⇒ **凡值可能独占整行的拉丁曲名一律加书名号**（本轮 10 处：《Under Tides》《Life Begins As Gone》《Memento Mori》《Luminous Memory》《Nightglow》《Promise》《Across the wind》《Dominatus》等），既与本片曲名版式一致，又保住门禁；纯拉丁→纯拉丁的键（Munhalo→Moon Halo、Wlfmster→Wlfmstr）不受影响。\n#   ⑤ **terms-check 抓到本轮唯一级联**：`Tender Strangest→Tender Strength` 会被短键 `Tender Strength→同伴的力量` 二次命中 ⇒ 异形一律**直指终形**，不留中间态。\n#   ⑥ **专名对了≠句子对了**：脚本对机翻的 48 处里，有 11 处与人工 r3 结论仍有**句法层**差异（c192 脚本「鹤城那会儿用来着，跟副本」vs 人工「…用过，跟工厂」；c2744 脚本「I Mingbang StockUnder Tides」；c202「妮露是妮露中最弱的」），属预期的半成品，术语表的价值上限就是这 48 处，句子仍须逐 cue 通读。\n#   ⑦ 器乐曲**不进 `music.py`**（该表只收人声曲，2026-09-22 戒律），OST 世界杯曲名一律走 WWOC_TERMS/WWOC_CONTEXT；`Wlfmstr` 的中文官方名存证冲突（PRTS「叙拉古人OST」第03曲作「狼之主」vs 项目 memory `gacha-music-tracklist` 判「无官中、保留英文」）⇒ 本轮只规范拼写 `Wlfmster→Wlfmstr`，**留待裁决**。\n# 2026-11-06 《【鳴潮】完全初見🔰素敵な推しを見つけたい💙3.2PV〜【公式PV鑑賞会】》二次校准 + 真源回灌（奏咲ルリ，3164 cue，**日语原声 ASR + 微软翻译中文**，中文在上／日语参考行在下，CRLF 无 BOM，detect-mode=bi）：一校 12 段逐 cue 整行重写 2896 条 + 二校 r6 35 / r7 24 / r8 7 / r9 5 共 **71** 条官方口径复核，终稿相对机翻源 **2901** 处中文行改动；`VERIFY OK[bi]`（timestamp/reference/marker diffs 全 0）＋ `LENGTH OK`（超限 0）＋ 锚点漏校复扫 **0** ＋ 覆盖台账 3014 可编辑＝2899 改＋114 显式 keep（差集为空）、锁定 104 多行＋46 无汉字。\n#   ① **本轮头号漏校根因＝modes 通路缺口（第四次踩同一坑）**：名長→鸣潮、超月会→朝月会、新様→心、脅迫者→漂泊者 等官中名**早已登记在 ja.py:30/68/123/394**，但只挂 ja 通路；本片 detect_source_mode 判成 bi（它目前只认终末地）⇒ --bi 对这批错形全程零产出。实测同一片 ja 命中 11 键、bi 命中 16 键且**两集合无交集**——bi 那 16 键全是 BILINGUAL 通用形，日语专属形一个不产。修法沿用既有约定：**bi 侧补同形键、不删 ja 条目、不改 modes 投影**，令两通路等价。判据复述：**新增官中名必须逐通路核覆盖，bi 是全语种兜底表、不是默认表的别名**。\n#   ② **键必须取「中文行实际形态」而非日文原形（本轮返工最贵的一条）**：首版按参考行登记 名長/新様/脅迫者/硅藻/赫利奥迪克 六键，实测机翻源**中文行**写的是 七永/日光六号/日光式/卡特西亚/Start Academy/Fractacid/硅藻土——日文原形根本不落中文行＝死键，永不命中（同 2026-11-03 akja 那条判例的 bi 复现）。改登记源形态后 dry-run 命中 40→**57** 处、新键本片命中 17 处。**动手前先在源文件中文行侧数一遍该串实际写法**。\n#   ③ **通用词一律禁裸键、走参考行锚定（硬契约 4）**：硅藻土（矿物）、果糖、游击者、勒索者、新大人／志士大人／师大人／石先生（心 敬称族异形）全是正常中文词，裸键必误伤他片；只给 シリカ→硅藻土 补一条 ctx 窄锚并配前瞻（才能／天才），其余留 ja 通路或逐 cue。反向判据：**整体串（日光六号／超月会／七永）在正常中文里不会连写，留裸键安全**——terms-check 22 处＝基线未增。\n#   ④ **推翻自己上一轮的批量误改（比错译更糟的是把对的改错）**：r7/r8 曾把 式は巡り／人生とは巡る式 等绯雪 PV 台词一律改成「鸣式轮回」，据官方《绯雪》PV 神乐舞祭文（四季巡回，神恩沛然；谨以此舞，奉纳神前）复核后判为**方向性错误**：此处的 式 是**神乐舞之式（仪式）**，只有 名式の輪（#799）才对应官方句「终结鸣式轮回」。r9 回退 5 条并按官方逐字重写。教训：**同形词按句子分档，别按词频一刀切**；批量替换后必须回读官方文案原文。\n#   ⑤ 跨片零污染直证（新表 9 裸键＋1 锚，对另外 7 个片源中文行命中数）：I Played 300 Days／All 60 Gacha／HEAVY FLOW／パニグレ／명조／奈渡ナオト／Phantom Blade 全 **0**，仅本片 17。（⚠ 不要用 git HEAD 单体当回归基线——本机为共享工作树，HEAD 已混入其它会话沉淀，直接按**新增键命中面**取证比按产物哈希归因更干净。）\n#   ⑥ 验收：build --check CHECK OK；_selftest_calib_core **PASS 319 / FAIL 0**；terms-check 全表 **22 处＝基线**、BILINGUAL_TERMS 单表 0 隐患；kb-lint **9 处 / 467 提示＝基线**（一度 11 处系并发会话写入所致，非本轮引入，复核后归零）；幂等：新表复跑终稿仅剩 #970/#2926 两处**刻意保留**的表内裸键误伤（露西←ルーシー 联动角色 Lucy 无误、可爱过头←可愛すぎ 人工形正确），属逐片裁决、不为单片收窄全局规则（2026-11-02 判例）。旧单体备份 data/backup/monolith_before_20261106_ruri32pv.py。\n# 2026-11-06 《All 60 Wuthering Waves Gacha Animations REACTION ｜ 1.0 to 3.7》三校 + 真源回灌（Izaya's Hub，449 cue，**英语原声 + 微软翻译中文**，中文在上／英文参考行在下，UTF-8 无 BOM，CRLF 2244；13 条中文槽只有标点，按判例保留不回写）：bi 术语基线仅命中 **15** 处，一校逐 cue 整行重写 **364** 条、二校统名 **28** 条、三校回官方台词 **86** 条，终稿相对机翻源 **381** 处中文行改动；`VERIFY OK[bi]`（timestamp/reference/marker diffs 全 0）＋ `LENGTH OK`（内容行超限 0，最宽 22.0）＋ `FLOW OK`（行首悬挂标点 0、书面腔 0）＋ 覆盖台账 449＝改写 381＋维持 55＋豁免 13（缺号 0）＋ 片级 gloss 54 canon／103 ban **错形残留 0**。
#   ① **卡池 reaction 片的正解查法＝官方「初奏」台词反锚**，不是继续读中文行：库街区每个共鸣者的语音表里场景=初奏 的那一条**就是卡池动画收尾台词**（实测：心 的初奏「遍尝世间万念，方知……心有所归。」正是本片 #371/#380 那句 "I have felt every longing under heaven…" 的原文）。全片 449 cue 的参考行里拉丁专名只有十余个 token ⇒ `missing` 的拉丁锚召回率天然低；改用「初奏↔中文行**滑窗拼接**比对」（官方一句常被机翻切成 2~6 个 cue，单 cue 比必漏），一次定位 **37** 个角色的段落并暴露 **84** 处措辞／名词错译（赤刃→**绯刃**、风之冠→**流风冠冕**、奥秘→**果壳**、恶性循环→**死局**、日间问诊→**午后谈心时间**、健康维护→**调息养生**、健身房→**来找我**、放下欲望…→**遣其欲而心自静，澄其心而神自清**、星空→**繁星之夜**…）。
#   ② **官方英文与既有 KB 冲突时以 KB 为准并留痕，且要敢于推翻自己上一轮的判断**：上一轮把参考行的 "Aeon."（#151）判成今州岁主「角」，本轮三源复核（萌百「岁主」条＝角/Jué、Fandom Jué 页 "Chinese: 角, 'horn'"、baike EN "Jue … One of the Huanglong Sentinels"）证明**官方英文是 Jue 不是 Aeon** ⇒ 撤销该判断，且**绝不给 bi 通道加 `永恒→角 (Aeon)` 锚**（会固化错解）。`Entity("角")` 早已存在且 en="Jue"（三处），故只补 `WUWA_MISSING_CHECK` 的 `(\\bAeon\\b, ("星神",))` 作**低置信人工裁决**提示：这位 UP 主整片都在用星铁/死神/生化危机做类比（瓦尔特 #44、丹恒 #37、黑天鹅 #204、娜维娅 #409、露琪亚 #306/#436），"Aeon" 是星铁类比 ⇒ 该词官中＝星神（misc.py HSR_CONTEXT:283 已有，属 --hsr 通道，bi 不受影响）。
#   ③ **{PlayerName} 占位符是最容易翻错的一格**：秧秧·玄翎 的初奏逐字「……好久不见，{PlayerName}。」，英文侧玩家名被 ASR 写成 "Frowere"（#345/#355），机翻落成「弗劳韦尔」⇒ 中文侧应作『漂泊者』。上一轮据此猜「弗洛洛」**已撤销**（弗洛洛 的真身在 #237-239 的初奏「来吧，让我们一起，完成这场万众期待的演奏。」）。
#   ④ 真源回灌（**只动 DATA 侧，LOGIC 零改动**）：`BILINGUAL_TERMS` +2 长键（四维超方→宇宙魔方、韦尔特→瓦尔特）；`CONTEXT_MAP` +7 窄英文锚（bankai→卍解 两条**必须长形在前**，否则「一家进化银行」被短锚咬成「一家进化卍解」；Rukia→露琪亚；华溪→华胥 两条含**咬后形态**；Dan Heung/Hyun→丹恒 两条）；`EXCLUDE_CONTEXT` 的「学院」负例补 `\\bHuax[iu]\\s+Academy\\b`/`\\bHuashu\\s+Academy\\b` —— 这是**根因修复**：通用锚 `\\bAcademy\\b`→「学院→星炬学院」会把白芷卡池段的「华溪学院」咬成「华溪星炬学院」，只加回滚不如把负例补齐；`WUWA_MISSING_CHECK` +3（Zeni 族→赞妮、Xuan Lin→秧秧·玄翎、Aeon→星神 低置信）；`ENTITIES` 927→928：今汐 variants+晋石、赞妮 variants+善尼、新增 Entity("秧秧·玄翎")。
#   ⑤ **刻意不收的清单与理由**（防止后人再塞）：台词措辞串（赤刃/果壳/死局/冰原/春天在等待/藏在心里…）——它们是官方句子内部的用词，收裸键等于拿另一款片的台词去改正常句子；终极者（ultimates 误译）、转动横幅/转动卡池（spin the banners）——通用词与动宾结构；大招/抽卡 本身也绝不入表；纳维娅/艾什莉/露比/丽贝卡 —— 跨 IP 现实常见译名，可能同名真人，只走窄锚或体检。
#   ⑥ 本片工作目录 `_calib_wuwa_gacha60`：`fetch_roster.py`/`parse_roster.py`（库街区 65 条共鸣者 → roster.tsv + 4276 行台词语料）、`mk_chusou.py`/`mk_chusou2.py`（初奏反锚与前三候选，供人工裁定）、`mk_t1.py`（86 条三校决策，逐条对 r2 实际行 assert，非官方子串必须填「偏离说明」）、`mk_gloss2.py`（canon/ban 生成，含**自咬断言**：ban ⊂ canon 直接 assert 失败——本轮就抓到 「藏在心里 ⊂ 珍藏在心里」一条）、`covercheck.py`（覆盖台账 + namecount）、`aligncheck.py`（N3/N4 串号）。
\n# 2026-11-06 《명조》 이제서야 밝혀지는 대회의 진실「띵킹 2」Day3 大赛 reaction 二校 + 真源回灌（Minimallow，7112 cue，韩语 ASR＋谷翻中文，**中文在上、谚文参考行在下**，行首带 `>>`，CRLF 无 BOM）：一校 `--ko` 只命中 **164/7112**，二校 25 段逐 cue 整行重写 **6949** 条，r2 统名再收 **79** 处，终稿相对机翻源 **6950** 处中文行改动，`VERIFY OK[bi]`（timestamp/reference diffs 0）＋ `LENGTH OK`（最宽 27.0）＋ 成品禁用形直扫 0/7404 行。真源回灌 KO_TERMS 450→**459**、KO_CONTEXT 1209→**1278**，并同日给 `subfix` 补上 UNLOCATABLE 门禁。\n#   ① 只沉「同一谚文锚 → 同一机翻错形」的系统性错形（平A 族 평타/평평/평탄、变奏技 변주、练度 재련、打击垫 패드、辛吉勒姆 시길룸、LoL 黑话 정글/베인/원딜/PC방/5인큐/CS、王者级 킹티어、人名多形归一），通用中文词一律走参考行锚定（硬契约 4）。**两片回归**：Day3 164→**284**、Day2 140→**188**；新增命中逐条与人工成品比对，**116/118 方向一致**（余 2 条是人工整句重构不留该词，非冲突）。\n#   ② **从源头收紧裸键，比写回滚更值钱**：(a)「明州」->「鸣潮」会吃 명주/몽주（**梦州**，Day3 c456）⇒ 加 `명주|몽주` 回滚；(b)「福京/富京」->「伏翎」把选手人名 **양복경＝杨福京** 咬成"杨伏翎"（c1240），而**回滚式 ctx 的 right「杨福京」含变体「福京」，会把 kb-lint 从 9 顶到 10**（级联互含判据）⇒ 正确做法是把两条裸键降级为 `(?<!양)복령` 锚定、删掉回滚规则，lint 回到 **9/467**。教训：**加 ctx 前先想它会不会造出一个包含既有变体的新 canonical**。\n#   ③ **同形异义必须语境分档**：(a) 무관 = 无冠／无关(者)／武官，先 `(?=.*무관)(?=.*(시즌|우승|트로피|챔피언))` 军官→无冠（c3077「10시즌 무관으로서」＝十季无冠），再 무관 军官→无关者（c2215 头衔梗）；(b) 앙리 三口不并（악리=Akri／앙리형=Akriyoung／앙리쿤=Akri Kun），**쿤 组只吃带间隔号的"亨利·库恩/亨利·昆"**，裸"亨利"仅当同行无 앙리쿤 时才动（c358「앙리. 앙리쿤.」两处并存，按单字替换会一起改错）。\n#   ④ **subfix 静默吞规则（本轮最贵的隐性坑，已修）**：双语 cue 定位不到中文行时旧实现直接 `continue`，既不记 MISS 也不打印——Day3 的 c267 `99%`、c850 `s`、c6569 `>> 4`、c6848 `>> 6L` 四条差点被当成"已改"。现登记 `unloc`、打印 `[UNLOCATABLE] #n: …规则未生效`，并在 `--strict` 下计入失败（实测 2 规则 1 命中 1 UNLOCATABLE、退出码 1）。
# 2026-11-15 《The Over-complicated Gacha Review | Star Savior》（Pseychie，1001 cue，英语原声+谷歌翻译，中文在上/英文参考行在下，CRLF 无 BOM，35m15s 评测片，新增 **--ssv**）：全人工逐句重写 996/1001（一校）+ 二校补 8 条；r2_apply.py 字节级断言（序号/时间轴/英文行/空行 0 差异）。
#   ① 官方名裁决：Star Savior=**星之救援者**（starsavior.com/tw 繁中官网；Google Play 简中页「星之救世主」非官方弃用）；Chaos Zero Nightmare=**卡厄思梦境**（Smilegate 官方繁中定名，⚠ 片内自动字幕把 CZN 听成 "KL0 Nightmare"，裸键收整词形）；CounterSide=**未来战**（官方繁中，非社区讹传「反击哨兵」）；Nikke Pilgrim=**朝圣者**（妮姬官方阵营）；Epic Seven 的 Burn=**烧伤**（官方繁中公告「以50%的機率造成燒傷」，一校曾写「烧灼」二校纠正）；装备刷取关卡=**装备副本**（gamekee《装备的获取之装备副本》，relic stage 不作「遗物关卡」——旅程模式 roguelike relic=遗物仍正确，故裸键只收「遗物关卡」整词）。
#   ② 系统词：Star Link=星链、Flash Point=闪点、Cosmo Gate=宇宙之门、Operation=作战（官方繁中公告）；Journey=旅程、Lavistar=拉维斯塔（繁中官网）；Arcana=阿尔卡纳（gamekee/StarSaviorDB 通行）、Nova gauge=新星量表（社区通行）；Pulse=星光石（抽卡货币，单抽200/硬保底200）；limit break=**共鸣**（巴哈攻略通行「共鸣8/共鸣3/0命」，未见官方公告原文=低置信留痕）；cubes（技能升级材料）查无官中，保留「方块」留痕。
#   ③ 沉淀：新建 data/ssv.py（SSV_TERMS 31 键 + SSV_CONTEXT 16 锚 + SSV_MISSING_CHECK 15 条）；通用词（尼克/脉搏/烧灼/天井/巡礼者）禁裸键走英文参考行锚定（硬契约 4）；接线 modes 三表/state 预编译/engine 选表+分支/cli --ssv+别名/inspect missing/build_monolith DATA_FILES 六处；sync.py 按既有留痕同规**不收**（ffrs/pbz/ff14 判例）。
#   ④ 门禁：build --check CHECK OK；_selftest_calib_core **PASS 386 / FAIL 0**——其中修复一个**既有** stabilize FAIL（与 ssv 无关）：selftest CLI_FIXTURES 漏拷 calib_stabilize.py，monolith 副本按 format.py「同级候选」契约导入失败 rc=2（上一轮模块独立文件夹搬迁遗留），_prepare_cli 补拷后全绿；terms-check SSV_TERMS/SSV_CONTEXT 0 隐患；正向：新表对机翻源命中 15 错形 53 处（明星救世主×6/Nikke×8/乌玛娘×4/Epic 7×3/CounterSide×2/其余×1），幂等：对人工成品 --ssv 与 --mode 星之救援者 均 **0 改动**。
# 2026-11-15 《The Over-complicated Gacha Review | Star Savior》三校（同片 1001 cue，--ssv 已建模式）：分段逐句深查连读/语义漂移，修 13 条——cue900「你能把这个问题的/问题缓解到什么程度」跨行重复消除（EN "mitigate this / problem" 拆行陷阱）、cue966/967 数字拆行（100/个小时）、cue989/990「超」悬挂、cue42 叠词、cue124 介词堆叠、cue731 三字短行重组等；missing_scan.py 按 SSV_MISSING_CHECK 15 锚扫成品，17 报告项全为专名跨 cue 拆行 ±1 窗口效应、实际漏译 0；「共鸣」获巴哈"共鸣材料/共鸣10"帖强化佐证（置信升级，不改字幕）；cubes 与"共鸣材料"确认不同系统（技能升级 vs 角色突破），维持「方块」留痕。r3 改动全为语序层、无新专名错形 ⇒ SSV 表零增补、monolith 仅随台账重建。r3_apply.py 旧文本快照断言 + 幂等复跑 0 改动。
# 2026-11-18 《ARCAEA X ARKNIGHTS IS LIVE NOW!》（kukkikaze，2340 cue，英语直播 ASR+微软翻译，中文在上/英文参考行在下，CRLF 无 BOM，5h40m 打歌/剧情实况）：
#   两轮全人工逐句（一校 1503 条 + 二校 30 条，r2_apply 字节级断言：序号/时间轴/英文行/空行 0 差异），新增 **--arcak** 模式。
#   沉淀 data/arcak.py（ARCAK_TERMS 45 键 + ARCAK_CONTEXT 31 锚 + ARCAK_MISSING_CHECK 11 条）；硬契约：Arcaea/Lethe/曲名保留英文
#   （用户裁决），普通中文词（医生/操作员/老板/光谱/叛徒/光辉/奇点/活着/弧线）禁裸键、只走英文参考行锚定；与 --ak 严格隔离
#   （AK_TERMS 的 Arcaea→韵律源点 / Radiant→《Radiant》与本片口径冲突，不合并）。
#   接线：modes 三表 / state 预编译+原地重建 / engine 选表+分支（仿 ak）/ cli --arcak+别名+names / inspect missing /
#   sync 两表 / build DATA_FILES / __init__ 导出 / features.calibrate CALIB_MODE_FLAGS / selftest MODES+正负例。
#   ⑤ **verify 新增「说话人标记 >> 守恒」断言**：判据取"本 cue 内 `>>` 出现次数相等"而非逐行前缀相等——后者会把"把落在句中的 >> 归位到行首"（Day3 c4460 实证）误判成丢失。默认拦截（实测删一处 `>>` ⇒ `AssertionError: SPEAKER MARKERS CHANGED! #93: 2->1`），**刻意剥标记的流水线**（Day2 的 strip_marker）须显式传 `--allow-marker-drop`，此时仍打印 `marker diffs: N` 并在 OK 行标注豁免——漂移必须是主动决定，不能悄悄过去。**凡是自研分段驱动脚本，必须自己复算这条**。\n#   ⑤ 遗留与信息项：本表只保证专名一致，**句法语病仍需逐 cue 通读**（c3260「长时间达到平A」、c4447「正在一一练度」即实证，与 2026-10-13「专名对了、句子废了」同判例）；kb-lint 提示 465→**467** 是 ctx 派生伪实体缺 `en` 元数据，属信息级、不拦门禁；명당님→Myungdang 未与 Myungtteok 合并（证据不足），低置信项见片目录《…·校准说明.md》§4。\n#   ⑥ **共享工作树并发写入实证**：本轮 09:20–09:27 期间 `_doc.py` 被另一会话多次改写，一度因 USAGE_DOC 巨串里出现裸撇号导致**整包无法导入**（build 报 SyntaxError、自检假 FAIL）。恢复后重建即 `CHECK OK` ＋ `PASS 319 / FAIL 0`。⇒ 改 calib_core 前后各跑一次 `--check`，遇到莫名 FAIL 先看 `_doc.py` mtime 再动手。\n# 2026-11-06 《HEAVY FLOW!! Argent Flow Trailer & EP REACTION｜Arknights：Endfield》二次校准 + 终末地双语通路沉淀（EmiMatcha，174 cue，英语原声 + 微软翻译中文，CRLF 无 BOM，每 cue 恰 2 行＝**中文在上、英文参考行在下**，--endobi）：一校逐 cue 整行重写 155 处，二校以官方中文逐句核查补 8 处，终稿相对机翻源 **157 处**。\n#   ① 官方中文依据（一手，逐条可点验）：B站 干员叙事[明河：归客] p01【中】BV1Dwx26mEb9。该 PV **无 CC 字幕**（yt-dlp --list-subs 只返回 danmaku），云 ASR 端点本机 404 ⇒ 屏上烧录中文字幕改由**逐秒抽帧 + 字幕带亮字密度切卡 + 目视读取**取得（工作目录 pv/、wide_sheet_*.png、pv_dialog.png），拿到「早啊，明河」「给你装点新酿的酱油」「咦？」「不速之客？」「呵……无妨」「无休！」六条；官方简介另给「此剑既成，也到了报恩的时候。走吧，老伙计。该赴约了。」。⇒ 一校凭语感写的「老伙计」被官方逐字证实；「该兑现那个承诺了」按官方改「该赴约了」；「不速之客」补官方问号；「酱油」由官方字幕坐实（非「豆浆」）。\n#   ② 曲名：官方微博「明河EP - 逐星河」曲目表＝逐星河 / 逐星河 (English Ver.) / 逐星河 (Instrumental)；UP 主双语标题 "EP - Argent Flow [The Starry Flow Winds On] English / Chinese" 给出**英文官方名** ⇒ _MUSIC_ENDO 补 ("逐星河","The Starry Flow Winds On","","")（同 编织光流/For Your Name 先例；日/韩无独立官方名留空，不臆造）。⚠ 中文歌词 11-05 才上架，各平台与检索均未收录 ⇒ 歌词 cue（#88-98 英文版、#148-152 中文版）**保留顺译，不臆造官方歌词**。\n#   ③ 沉淀 ENDFIELD_BI_TERMS 6 键 + ENDFIELD_BI_CONTEXT 8 条。⚠ **本片中文行零拉丁残留**（实测纯拉丁串只有 YouTube/Kick/EmiMatcha/twitch 四个正当词），故 "The Starry Flow Winds On"/"Yan clan"/"Emmy Matcha" 一律**不建拉丁键**（同 2026-11-02「体检项不是规则」：错形长在哪侧，规则就写在哪侧），只收中文错形：星光流淌着/星光流淌→逐星河（长键先跑，否则产「逐星河着」尾巴）、方舟骑士的恩菲尔德在银河→《明日方舟：终末地》的明河篇、恩菲尔德在银河→终末地的明河（⚠ 禁裸键「银河」——本表 634 行既有 银河流→明河，会二次咬合）、艾米·马查→EmiMatcha、燕氏→炎国（⚠ 禁裸 Yan：Yangyang 含子串 Yan，会把秧秧咬坏）。Returning Traveler→归客 **本片零证据 ⇒ 不沉淀**（官中名只进交付说明，不入表）。\n#   ④ 通用中文词一律走英文参考行锚定（硬契约第 4 条）：民调→抽卡（"good luck on your polls" 实为 **pulls**）、豆浆→酱油、生成标题→自动生成字幕、英国的那张→英文版（"the English one"＝英文版，不是英国）、把它撕了→把场子炸翻了（"tore it up"＝炸场）、老姑娘→老伙计、不用问我→不用劝我（"don\'t need to ask me twice"）、不知疲倦→无休 **改为** 没有休息→无休（⚠ 首版把 wrong 写成了人工成品的「不知疲倦」，源侧其实是「没有休息」⇒ 实测 0 命中；ctx 的 wrong 与 terms 的键同律，**必须取源文件形态**，同 2026-11-03 判例）。**否决两条并写明理由**：热→燃（单字 wrong，且同 cue 既有裸键 Heat→灼热 会咬出「灼燃」「开始燃度」）⇒ 留逐 cue；谁在乎呢？→谁在乎呢（属标点/口播规范，是 flow 与逐 cue 层，不是术语层）。\n#   ⑤ 低置信定案与保留：#51 "Luka, you sexy back" 判为 **look at your** 的 ASR 连读 ⇒「看看这背影，真性感」；#41 "Annie cooks" 判为 and he cooks（官方 PV 确有明河做饭桥段，t=47s 屏上是切好的藕片）；#69 "let my thunder set stars of flame" 取表内既有 Thunder=殷雷 ⇒「让我的殷雷点燃星辰」，audit 的「雷霆→殷雷」提示由此转为**正确命中**；#68 mods、#79 good car、#97 common fire、#102/103 残句、#148/150 歌词仍查无 ⇒ 保留原样。\n#   ⑥ 漏译体检假阳性一条（留判据）：`missing --mode endobi --window 1` 在 #104/#152 报「Heat 须含 灼热/火」——那是**歌唱语气**的 heat（按 2026-09-14 先例译「燃」），不是元素灼热 ⇒ 不改，也别为此动 MISSING_CHECK。\n#   ⑦ 验收：build --check CHECK OK；_selftest_calib_core **PASS 319 / FAIL 0**（与改前同数）；terms-check ENDFIELD_BI_TERMS **0 隐患**、ENDFIELD_BI_CONTEXT **1 处**（既有 陈⊂陈千语）、全表 **22 处**＝改前基线；kb-lint **9 处**＝改前基线；幂等：新表对 r3 成品跑 --endobi **0 改动**；对机翻源命中 8→**16**（新增键按预期产出）；跨片零污染：鸣潮《Reacting to Wuthering Waves Character Ultimates…》--bi 产物与改前**逐字节一致**（135 处不变）。字幕侧：verify OK[bi]（timestamp/reference diffs 0、content 157）、length 超限 0（最宽 17.0）、refgate 结构零改动、widthgate 0-0-0、gate S1-S12 全绿（CRLF==LF==869、无 BOM、`>>` 21→21、`[ __ ]` 3→3）。旧单体备份 data/backup/monolith_before_20261106_heavyflow.py。\n# 2026-11-05 奈渡ナオト《明日方舟》新米博士「穿搭」鉴赏直播（3980 cue，4:32:08，CRLF 无 BOM，每 cue 首行谷翻中文 + 末行日语 ASR 参考行，--akja）：一校保守改（只修专名与硬误译）+ 二校逐句补漏（名词漏校 / 漏译 / 异形统一），终稿相对机翻源 **499 处**中文行改动；真源回灌 AK_JA_TERMS 51→**72**（+21 裸键）、AK_JA_CONTEXT 70→**86**（+16 锚定）。\n#   ① 本片新证官中（PRTS 日文名重定向页一手，逐条可点验）：クルース=**克洛丝**、アンジェリーナ=**安洁莉娜**、マッターホルン=**角峰**、アドナキエル=**安德切尔**、アイリーニ=**艾丽妮**、ルーメン=**流明**、イネス=**伊内丝**、メランサ=**玫兰莎**、ウィスパーレイン=**絮雨**、ヘイズ=**夜烟**、テキサス=**德克萨斯**、トター=**铅踝**、アンセル=**安赛尔**、ソーンズ=**棘刺**、フェン=**芬**。两条靠**页面正文**而非重定向：Vigna 页正文 `#redirect [[红豆]]`（⇒ 谷翻「维格纳/维尼亚/比格纳」全错）、PRTS「荆棘」页正文 `#REDIRECT [[棘刺]]`。又一条靠档案正文：安洁莉娜 档案3「本名**安心院安洁莉娜**」⇒ アジム(谷翻「阿齐姆」)/安心員(谷翻「保安」) 皆指此，#3207-#3231 整簇回正。\n#   ② **四条撤销判例（比新增更值钱，写死防后人再塞）**：\n#     (a)「流星」不得当「陨星」的禁形——`メテオ` 的官中**就是「流星」**（PRTS 干员页），上一片口径表把「流星→陨星」列为禁形是**方向性错误**（本片 4 处机翻本来就对）。本轮补反向锚点 `メテオ(?!リーテ)` 陨星→流星，与既有 :927 的 `メテオリーテ` 正向锚互斥共存。\n#     (b)「经纪人」不得作裸键——ASR 还会写本词「代理人」，#1555/#2436/#2478 机翻「经纪人」是忠实的；改判为锚点 `ブローカ` 才替换。**裸键必须证明该中文串在日语侧只有这一个来源**。\n#     (c)「雾霾/阴霾」同理只走 `ヘイズ` 锚定：一校把参考行 `もやばくない?`（も+やばい，"不也离谱吗"）里的「雾霾」按禁形改成干员「夜烟」，等于**凭空造出一处干员提及**——裸禁形闸门的假阳性会直接生产事实错误。\n#     (d) 本轮自加的裸键「荆棘→棘刺」被 **kb-lint 从 9 涨到 10** 拦下：`bilingual.py:876` 有 GW2 资料片「荆棘之心」，且 `entities_part1.py:1370` 早已裁定「荆棘是正常中文词，只走 ctx」⇒ 撤裸键、改 `ソーンズ` 锚定，kb-lint 回到 9/465 与 HEAD 一致。教训：**往表里加任何短中文键之前，先跑 kb-lint 与 terms-check，别信「这词一看就是音译」**。\n#   ③ **上一片「整条撤销」是错的**：r2 因「快递/信使」是通用词撤掉了整条 讯使 条目，但本片 #3038 参考行确写 `クーリエ`（谷翻「导游」）⇒ 通用词禁裸键不等于该专名不该有条目，正确做法是**只留锚定**。本轮补 `クーリエ` 导游→讯使。\n#   ④ 跨段一致性（分段并行的必然代价）：二校按参考行 token 反查全片写法，扫出一批单段 worker 看不见的系统性不同步并统一——`配信` 17 cue 里的 7 处「广播/分发/经销商/溪流」→直播/主播、`復刻|再販` 的「重印/转载/再版」→复刻、`ロドス` 的截断形「罗德」→罗德岛、`ハイビスカス`「木槿」→芙蓉、`論面`「理论工匠」→龙门商会、`音立`「翁塔奇/Ontachi」→音律联觉、`アンセル`「安塞尔」→安赛尔、`ロンパ`「龙帕/龙巴/Ronpa」→连体衣（**不留臆造音译**）、`皇手/御手/コ手`→穿搭。\n#   ⑤ **本轮最严重的工具面缺陷（位置式 out 协议验不出错位）**：段表按行序配对、worker 不写号，`chkseg2` 的 B1 只比「段表列2 == 基线当前行」，两侧都出自段表 ⇒ **段内整体位移它完全看不出来**，行数对得上就放行。实测段 C 把 #479/#480/#543 的改写落到 #503/#539/#540（其中 #503 拿到邻条整句），成品出现「中文行与自己的日语参考行毫不相干」。修法三条：② 出口改**带号** TSV（号必须从段表逐字复制）；③ N3 断言「新行与自己号的基线相似度 ≥0.45，或基线 ≤6 字」——本轮只改专名/补词，整行换成别处的句子正是错位的指纹；④ N4 断言「新行不得比同段任何别的号的基线更像」（窗口从上一版的 ±4 放宽到**整段**，实测错位距离就有 60）。另：一校的 #163（抄邻条内容）与此同因，不是 worker 判断错。\n#   ⑥ 结构判据（本片实测，同类片必用）：`_common.parse` 必须容忍 **texts==[]**——源片有 **53 条无任何文本行的空 cue**，原实现 `len(ls)<3` 直接 SystemExit 会让全套下游脚本崩。⚠ 空 cue 的兜底门只有 `refgate`：`verify`/`extract` 的解析器都跳过无文本行 cue，**本片 verify 报 3927 cues = 3980-53，不是漏条目**；`final_scan` S3 另有 6 行「？」是源片先天（无汉字、只有全角标点），逐字节比对与 src 相同。不可写豁免合计 **71** = 18 条两行皆无中文 + 53 条空 cue。\n#   ⑦ 工作区侧的坑（留档）：`成品.sha1` 存的其实是**基线哈希**（merge_fix2 写的是 sha1(base)），别拿它当成品指纹；`Entity.ctx` 与 `variants` 的冲突行为**不对称**——variants 异目标 `SystemExit`、ctx 只静默 append，所以锚点撞车只能靠 xtable_check 与 kb-lint，不能指望 import 期报错。\n#   ⑧ **本轮按用户指定写扁平表**（AK_JA_* 字面量），未走项目 `.workbuddy` 约定的「新沉淀一律追加 Entity」。代价：这批条目不带 en/category/note，kb-export 与 AI Agent 拿不到对象级元数据；后续若要升级成 Entity，键与锚点必须逐条比对现表，否则 `state.py:207-239` 的 variants 异目标会直接 SystemExit。\n#   ⑨ 验收全绿：`build_calib_monolith --check` CHECK OK；`_selftest_calib_core` **PASS 319 / FAIL 0**（含 ⑩ 的尾巴金标；改前真源已涨表、单体未重建时报 4 FAIL，重建后归零）；terms-check AK_JA_TERMS/AK_JA_CONTEXT **0 隐患**、全表 22 处 = 既有基线；kb-lint **9 处 / 465 提示** = HEAD 基线（见 ②d，中途一度 10 处）；xtable_check X1/X3=0。逐字节回归（改动前单体 vs 改动后）：鸣潮 day2 / sen357 / arkch17(--ak) / pgrdal(--pgrja) **IDENTICAL**，上一片 nawaton 走 bi **IDENTICAL**，两片 akja 各 DIFF 9 与 74 行且**可归因率 100%**（差异新词全部落在本轮新增 canon 内）。字幕侧：refgate 结构零改动（3980 号位/时间轴/行数/非内容行逐字节）、widthgate 0-0-0、verify content=499 与 refgate 及对照表改写数三数相等、length 超限 57 与源片**逐号相同**（零断行）。\n#   ⑩ **回灌后复跑抓到一处非幂等，据此补第 16 条锚点**：拿新单体重跑 r2 终稿本该 0 改动，实测 #2219 变了——`AK_TERMS` 的拉丁裸键 `Pepe->佩佩` 咬住 ASR 形 **Pepei**（参考行「本当にまだペーペイだからさ」）产**尾巴**「佩佩i」。尾巴类在 akja 通路**无法靠 EXCLUDE 兜**：① engine 的 akja 分支照 jpe 形状，**根本没有 _EXCLUDE_COMPILED 回滚层**（2026-11-02 只给 ak/bi 补了）；② 就算补上，它的回滚是 `new.replace(right, wrong)` 整词替换，这里只会把「佩佩i」换成「Pepeii」，i 还留着。⇒ 正确落点是 **ctx**：`(r"ペーペイ|ペイペイ", "佩佩i", "Pepei")`——ctx 的错形是拿**术语 pass 之后的 new** 比对的，所以「登记产物形态作错形」在这里成立（与 2026-11-03 「别拿产物当 terms 键」不矛盾，那条讲的是**源侧键**）。\n#     判例两面记清：**佩佩 与 ペーペイ 是否同一干员查无证件 ⇒ 按「低置信不校名」保留拉丁原形**，终稿该行维持 `Pepei`（final_scan S4 里它本就是待人工裁决项）；本轮只求机器不再产出畸形串。复跑实测：终稿 --akja **0 改动 = 幂等达成**，一校成品 20→19 处命中，回归表里该 cue 归入「尾巴豁免」（reg_cmp 的 `TAIL`），四路非 akja 仍逐字节 IDENTICAL。\n#     ⚠ 遗留：akja 分支缺 EXCLUDE 层是**结构性缺口**，本轮没顺手补——补它要动 engine 且会改变所有 akja 片的历史产出，与「最小改动」冲突，留待单独裁决（同类先例见 2026-11-04 ④ 拆 pgren/zel 分支）。\n# 2026-11-04 《Jadealy Reacts to A Comet’s Afterglow Trailers ｜ Punishing: Gray Raven》r2 二次校准 + **--pgren 通路补齐**（216 cue，英语原声+谷翻中文，CRLF 无 BOM，每 cue 恰 2 行中上英下）：一校逐 cue 整行重写 155 处，二校 10 处（取用官方逐字台词）。\n#   ① **本片头号隐性漏校＝ASR 把 Kuro 听成 Chloe**。谷翻据此落「克洛伊」，看着是个好人名字，任何术语表都抓不到。定案靠**片内自证句**：#45 ‘Chloe always cook with the soundtrack’ 与 #205 ‘Kuro cooked. Again.’ 同一说话人 + 同一动词 cook，且 #39 ‘same company for PGR’ 紧跟 #40 ‘right? Yep.’ 在谈公司 ⇒ 三处全是**库洛**。⚠ 一校曾把它判成“另一位同行主播”并写进交付说明——**低置信不等于可以编一个解释**，二校据片内证据推翻。另 ‘Kuro cooked’ 按社区口径译「发力/杀疯了」，不直译“煮”。\n#   ② **--pgren 此前没有语境槽**（_MODE_CTX_TABLE 缺键），凡错形本身是正常中文词的规则都只能逐 cue。本轮新建 `PGR_EN_CONTEXT`（ark.py 3.3b，6 条：afterglow→余辉/余晖、a comments→一条评论、PV→光伏、ribbon→丝带→缎带、Chloe→克洛伊→库洛）。\n#   ③ ⚠⚠ **登记一个语境槽实际要动 8 处，不是 4 处**（技能卡原口径不足）：ark.py 定义 / modes.py `_MODE_CTX_TABLE` / state.py（import + `CTX_TABLES` + `_PGR_EN_CONTEXT_COMPILED` 预编译 + `_rebuild_context_caches` 原地重建）/ **engine.py 分支** / cli.py `names` / **sync.py `_SYNC_MODE_CTX_TABLE`**（漏了 kb 增量被 `_sync_validate` 判 mode 非法拒收，同 2026-11-03 pgrja 那条坑）/ __init__.py import+__all__ / inspect.py（如带 MISSING_CHECK）。漏任一处都是“旗标能传但没表可查”或“改了不生效”的静默故障。\n#   ④ **engine 里 `pgren` 与 `zel` 原本共用一条无 ctx 的分支** ⇒ 给战双加锚定必须先**拆分支**，否则塞尔达片会吃到战双锚点（丝带/克洛伊 都是正常中文词，误伤面大）。拆后实测 --zel 对同一文件**逐字节不变**。\n#   ⑤ ctx 的**单复数就是判据**：锚 `\ba comments\b` 只认复数（误听形恒为复数），单数 ‘a comment’ 是正常语义不动。⚠ ASR 重复时（本片 #43 ‘a comments a comments’）机械替换会产**双版本名**，属已知“半成品”，由逐 cue 收口——别为此放弃入表。\n#   ⑥ 新增 `PGR_MISSING_CHECK`（ark.py 3.3c，9 条拉丁锚→中文必现词）并接进 `missing --mode pgren`：漏校/漏译从此可复跑机检。⚠ 双语片必须先把英文参考行**派生成单行 SRT** 再当 ref（`_cue_first_text_map` 对双语 cue 取到的是中文行，直接喂双语文件会 0 命中并安静打印“未发现漏译”＝假绿灯，同 2026-11-02 ⑦）。\n#   ⑦ 官方逐字台词到手（TapTap 官方版本预约页 + 官网公告 5682 + 预告PV「时尚大师」BV1EGJ96YEnj）：「**锵锵~莱亚大英雄——登场！**咳咳……按照淑女的方式，应该说……**清庭白鹭小队**莱亚，向您致意。」→ #128/#130 取用；「不愧是我，每个都是绝妙的主意！」→ #23。⚠ 反例纪律照旧：#114 相机梗（揽光一瞬「我要拍咯——3、2、1，茄子！」）与 #163-171 冰封独白（霜尘拥月「…正逢来自封冻世界的女王投来一瞥」）**语义相近、句式不对应 ⇒ 不回写官方整句**；#143 ‘Constellation’ 有「群星起舞」与「星光……就此闪耀！」两个官方候选、单行不可判 ⇒ 不改；#97 ‘Yang Yang’ 二次检索仍查无 ⇒ 不改。\n#   ⑧ 沉淀：新增 9 个 pgren Entity（917→**926**）——莱亚（variants 莱娅）、伊什梅尔（variants 以实玛利）、战双帕弥什（variants 灰乌鸦，补“惩罚灰乌鸦”够不着的半截 ASR 形）、库洛（variants 九郎，**同 canonical 另立 pgren 第二条，不改原 bi 条目**）、指挥官/流光抛诸寰宇/揽光一瞬/霜尘拥月/《回旋于微光之上》（en=Dance With The Gleam，**日文版存在但日文曲名未公布⇒ja 留空不臆造**）。新错形一律走 Entity 不再写扁平表：写 ark.py 会丢 en/category/note，kb-export 与 AI Agent 拿不到。\n#   ⑨ ⚠ 本片让 **Agent 通路行为发生变化**：`calib_ai_agent.py` 对“按模式过滤后实体数 < 10”退化为全量规则，pgren 实体由 0 涨到 9 ⇒ 越过阈值，此后战双英文原声片按模式取规则（不再全量投喂）。同步同日用 [[BILINGUAL_TERMS 伊什麦尔->伊什梅尔 订正]] 另条。\n#   ⑩ 验收：build --check OK；`_selftest_calib_core` **PASS 315→317 / FAIL 0**（新增两张表的金标覆盖，PASS 变多才叫改完）；terms-check PGR_EN_TERMS 与 PGR_EN_CONTEXT 各 **0 隐患**；kb-lint 仍 **9 处**（提示 459→465，问题数未增）；真片回归——本片 src 命中 13→**20**（新增键全部按预期产出）、Tavis Spelmin 片 --pgren **0 差异**、One Heart One Hertz 片 --pgr **逐字节一致**、--zel **逐字节一致**、成品复跑 --pgren 仅剩 皮肤×2（#117/#118 同义词列举，刻意保留）、`missing --mode pgren --window 1` 未发现漏译。成品 r2 相对机翻源 155 处，VERIFY OK[bi]（timestamp/reference diffs 0）。\n# 2026-11-04 纠正 BILINGUAL_TERMS 的**知识错误**：战双帕弥什 4.9「流光抛诸寰宇」新增涂装「霜尘拥月」适用角色，官网/17173/TapTap 三源一致写作**伊什梅尔·幻日**（梅），而表里 `伊什梅尔->伊什麦尔`、`以实玛利->伊什麦尔` 把目标形定成了错字（麦）。判据：pns.kurogames.com/news/5682《流光抛诸寰宇》版本更新公告；触发片源《Jadealy Reacts to A Comet’s Afterglow Trailers ｜ Punishing: Gray Raven》#80/81/151（--pgren 通路不加载 BILINGUAL_TERMS，故该片靠逐 cue 覆盖出正确形，本表修正供跨游戏片复用）。\n#   ① 目标形改 麦->梅 之后，`伊什梅尔->伊什麦尔` 与 ctx `(Ishmael, 伊什梅尔, 伊什麦尔)` 两条**自动变成恒等键**（源形==目标形），按 2026-11-02「不设恒等 variants」约定直接删除，故 4 处收缩为 2 处。\n#   ② 运行面已核实无干扰：全仓 `伊什麦尔` 仅这 4 处真源 + 生成物镜像；`data/calib_sync_remote/baseline.json`/`applied.json` 均无此键（2026-10-22「改 BILINGUAL 值须同步 baseline.json 否则被 _sync_maybe_auto 回滚」那条坑**不适用**）；装机版 `D:/VideoToolbox/subtitle_calib_merged.py` 亦 0 处。\n#   ③ ⚠ **遗留风险（本轮刻意不动，待单独裁决）**：`以实玛利` 同时是《边狱巴士》(Limbus Company) 主角的官中名，而两部作品英配同写 Ishmael ⇒ 参考行无法区分，该裸键留在跨游戏默认 bi 表里必然误伤边狱片源。`LIMBUS_TERMS` 现无此键（风险只在默认 bi 通道）。建议后续把它从 BILINGUAL_TERMS 撤下、改由 `--pgren`/逐 cue 承担；本轮按「最小改动」只改正错字，不改变规则的存续与适用面。\n#   ④ 回归：旧单体（`data/backup/monolith_before_20261104_pgr_ishmael.py`）vs 新单体跑 `--bi`——终末地鼓手片、How Did You Join 片输出**逐字节相同**（0 差异行），本片仅 3 行按预期由 伊什麦尔 变 伊什梅尔；terms-check BILINGUAL_TERMS 0 隐患；kb-lint 仍 9 处（基线未增）；build --check OK；`_selftest_calib_core` PASS 315 / FAIL 0（与改动前同数）。\n# 2026-11-04 SenWarchief《Wuthering Waves Reaction! Character and Area Songs, ver 3.5 - 3.7》（574 cue，英语原声 + 谷歌翻译中文，bi，每 cue 恰 2 行，CRLF 无 BOM）：一校逐 cue 整行重写 420 条 + 二校 15 条 + 三校（官方中文依据）5 条；术语 pass 命中 15 -> 29。\n#   ① 曲名沉淀 10 首（Apple Music 美服/国区同一条目交叉验证）：`_MUSIC_WW` 增《清仙谣》(Clarity of the Transcendent，玄方篇 OST Vol.2《云影仙迹》清宵角色主题曲) / 《千劫起，一念生》(Oaths Unbent，锁暝 EP3.7)，并给《待春归》补 en=When Spring Returns；**新建 `_MUSIC_WW_BGM_XF`**（玄方篇器乐《踏玄方》Into Xuanfang /《溪山入梦》The Dreaming Vale）+ 独立注册循环。不并进 `_MUSIC_WW_BGM` 的理由：那张表的 category 与 note 出处写死「黎那汐塔 OST Vol.1《幻昼狂想》」，混入即挂错出处。新表已同步 `__init__.py` 的 import 与 `__all__`。ENTITIES 913 -> 917。\n#   ② ⚠《契阔》是 3.7 锁暝**角色 PV 标题**（TapTap CV 表），不是曲名，勿再当 Oaths Unbent 的官中名。\n#   ③ CONTEXT_MAP 追加 13 条英文锚（曲名 5 + 歌词 1 + 角色名 5 + 呃哇/扭蛋/崩坏 3）：清晰度/面纱/野火/等值/进入/丫丫/青少/水成/年轻年轻 **全是通用中文词，一律禁裸键**；「老心月狐和月亮」与「老辛和月亮」两条 wrong 按**咬后形态在前**排列（辛系锚 :1553 会先把「胫/辛」咬成心月狐）。\n#   ④ BILINGUAL_TERMS 收 `WoWa -> 鸣潮`（拉丁专名，与相邻 "WoW Forever" 长键不互咬）；**明确拒绝** 单词级 WoW 与 `World of Warcraft -> 鸣潮` 的全局规则——实测 ASR 在本片把 Wuthering Waves 听成 WoW 并扩展成 "World of Warcraft"（#98/#555），但真魔兽片同样这么写 ⇒ 只能逐 cue，判例同 2026-09-14「老板/钥匙/嗜睡不入表」。`死灵法师 -> 幽客` 同理拒绝（WoW/Diablo 的职业名）。\n#   ⑤ EXCLUDE_CONTEXT 加「水成 -> 穗穗」负例（hololive 星街すいせい 的罗马字同为 Suisei）；「沙织 -> 诗织·诺薇拉」判据：全 Hololive Production 罗马字 Shiori 仅此一人（JP 侧只有シオン=Shion，holostars 村野しとり 罗马字是 Shitori 且本身男性）。\n#   ⑥ **踩坑**：面纱锚首版把词尾写成 `Va(?:il|le)` 的可选字符凑法，只认 Vail/Vale、认不到实际 ASR 形 **Veil**，`terms-check` 完全报不出，靠真片回归（#388 零命中）才抓到 ⇒ 已改为完整枚举 `(?:Vale|Veil|Vail)`。同 :2213 Kartia 判例：**别用可选字符凑拼写，逐形枚举 ASR 变体**。\n#   ⑦ #436 参考行仅 "Shin." 一词，3.7 语境指新任岁主「心」、历史片（2026-10-05/10-10）指「心月狐」，单行不可判 ⇒ 不删辛系旧规则、也不加 EXCLUDE（负例会把历史片一起翻掉），只逐 cue 覆盖并在片源说明标注。\n#   ⑧ 自检：build --check OK；`_selftest_calib_core` **PASS 315 / FAIL 0**（改前改后同数，无回归）；terms-check BILINGUAL_TERMS 干净、CONTEXT_MAP 11 处＝既有基线未增；kb-lint 9 处＝既有基线未增；真片 `verify src.srt term3c.srt` VERIFY OK（timestamp/reference diffs 0）。\n# 2026-11-03 《明日方舟》日语原声首播直播（奈渡ナオト，3856 cue，4:23:29，CRLF 无 BOM，每 cue 恰 2 行＝首行谷翻中文 + 末行日语参考行）一校 3472 处 + r2 逐句复核：新增 `--akja` 模式（AK_JA_TERMS + AK_JA_CONTEXT，落 data/ark.py，与英语向 --ak 分表）。\n#   ① **分表判据**：不问「属于哪个游戏」，问「**这个错形会不会出现在英语原声片源里**」。会 → 留 AK_TERMS/AK_CONTEXT；不会（片假名音译串、同音汉字误听、日服旧字体直搬、谷翻把カタカナ写成的拉丁串）→ 进 AK_JA_TERMS。实测两表**同名键 0 条**（不靠"两边都写一份"，那样只会让 terms-check 各查各的）。\n#   ② 引擎侧 **合并两表、单次编译**（terms = dict(AK_TERMS); terms.update(AK_JA_TERMS)），**不是跑两遍 _replace_report**：跑两遍会让第一遍的产出被第二遍的短键二次命中，而 terms-check 只在单表内查二次命中，跨表咬键查不出来。\n#   ③ **akja 分支照 jpe 而不是照 ak**（本轮最重要的结构结论）：本片有 **61 条纯汉字日语参考行**（#78 四四章、#859 陽光騎士、#2013 塚地、#1527 HP 1万2 0 0 0…）被 _split_cue_text 判成中文行 ⇒ 该 cue ref_pos 为空 ⇒ ak 分支的 `if ak_zh and ak_en` 进不去、走 `elif ak_zh` 兜底**完全不跑 ctx**；而 jpe 形状只写 out[zh_idx]、锚点在 ref 缺失时自动回落到末文本行 ⇒ 既让 **汉字形锚点**（陽光騎士/四四章/上級エリート/公開求人/購買資格証）在那些行上命中，又保证参考行逐字节不动。\n#   ④ **键必须写源文件形态**：src 里是拉丁 "Ifrita"（#2435/#2488/#2542），"伊芙利特a" 只是 --ak 跑完之后的产物 —— 把产物登记成键永远命中不到（同 2026-10-21 「长键要同时登记进 bi」那条一脉，只是这次是"别拿产物当源"）。\n#   ⑤ **正常中文词一律锚定**（硬契约第 4 条）：天灾/祸害→斯卡蒂（スカージ|スカジ）、标志/徽标→逻各斯（ロゴス）、喇叭→号角（ホルン）、小苏打→重装（重曹，じゅうそう 同音）、团聚→整合运动（レユニオン）、深渊猎人→深海猎人（アビサル）、流星→陨星（メテオリーテ）、坐标/协调→搭配（コーデ）、医生→博士（ドクター）、模块→模组（モジュール）、成本→费用（コスト）、冰霜新星→霜星（フロストノヴァ）、高级精英→高级资深干员（上級エリート）、空缺职位→公开招募（公開求人）、购买资格→采购凭证（購買資格証）、阳光骑士→耀骑士（陽光騎士）。\n#   ⑥ 三条定案证据链（同类片可直接复用）：シンギンザン→**真银斩**——ASR 全片写成"新银山/真银山/真金山"，靠 #522「防御-70% 换攻击+110%、攻击范围扩大、最多挡 3 个」与技能逐项对上才敢入表；スカジ/スカージ→**斯卡蒂**——日服官方名本就是スカジ（**不是** スカティ），三证为 #2589「シャチで殴ってる」（虎鲸）+ #2590 威嚇 + #2611 深海猎人队，一手出处是百度百科日文条目的「中国語名 斯卡蒂」字段；はるか/ブレミシャイン→**瑕光**——#2011 直接说出 Blemishine，#2017「花澤香菜…ニヤールの妹」与 PRTS「瑕光／CV 花泽香菜／临光之妹」吻合，同批 ニヤール→临光、陽光騎士→耀骑士。\n#   ⑦ **新坑（工具面，未改脚本只留判据）**：align-audit 的 A 串位/B 接缝叠字在**整句重写片**上必然失真——它的判据是「与 ±5 邻位的相似度 > 与本体的 1.45 倍」，而整行重写会把本体相似度压到地板，本片 A62/B41 逐条核对全为误报。替代证据链三条：号集两两不交且并集==1..3856（merge）、每条 old 逐字节断言自记录的成品 sha1（B1/C8）、以及「重写结果与基线逐字相同」的条数（本片 254 条；若发生号位漂移该数会≈0）。**不要用 --window/--ratio 调参消音**。\n#   ⑧ 二校（r2）把 ⑧ 的「查无」清单**改写了大半**——PRTS 有「日文名→官中」重定向页与 `{{干员页面名|官中|EN|JP}}` 字段，一手可点验：ムリナール=**玛恩纳**(Młynar)、ゴールデングロー=**澄闪**(Goldenglow)、ファントム=**傀影**(Phantom，#703 CV 石田彰互证)、サンタラ=**寒檀**、マルシル=**玛露西尔**、カタパルト=**空爆**(Catapult)、クーリエ=**讯使**(Courier)、クラウンスレイヤー=**弑君者**、マドロック=**泥岩**(Mudrock)、マトイマル=**缠丸**、ケオベ=**刻俄柏**、トター=**铅踝**、コロセラム=**蚀清**、ヘラグ=**赫拉格**、オーロラ=**极光**、ウルピスフォリア=**忍冬**、メランサ=**玫兰莎**、ヘドリー/テドリー=**赫德雷**、スカルクラッシャー/スカルシュレッダー=**碎骨**、前衛=**近卫**、剣豪=**剑豪**、ペルソナ=**女神异闻录**。仍查无并保留原形：レミアン、ジマー、ポグニキ、ビグナ、クラックボーン、アルデリア、サンディオ、タチャンカ、オノーディ、パラゴーリア、ミキシン、強靭号、無謀、デュエリスト、イーサンプリンハニーベリー、塚地、アリサロハンターナオト(ASR 碎串)。\n#   ⑨ **双向核验只认「逐字等于 jp 字段」，不认子串**：PRTS 别名页会把碎片也命中——ライン→深律(真形ベースライン)、マス→休谟斯(真形ヒューマス)、スレイヤー/クラウン→弑君者(真形クラウンスレイヤー)、パー→絮雨(真形ウィスパーレイン) 全是**碎片误命中**，本轮否决 6 项。判据：`干员名jp` 与片内 token 全等才算证件。\n#   ⑩ **锚点只写片假名会静默漏校**：瑕光的 ASR 实体写作**平假名「はるか」**，只锚 ハルカ 时本片 13 处一条不出；补 はるか(后接 が/は/も/の/、或句末) 与 ハルカ 并列 后归零。⚠ 必须带后置断言——`はるか` 作副词＝「远远地」(#998 はるか後か/はるか前)，无断言会把「相差很远」改花。**同类：ムリナール 的 ASR 汉字化「無理なある」也要并进锚点**，否则 #1220/#1594/#1595 这类整批漏。\n#   ⑪ **撤销的两条（实测反例，写死防再塞）**：`(回復→医疗)`、`(支援→辅助)`。回復/支援 在日语里是通用动词，只有在「回復を2人置いて」这类**数职业**的句子里才等于职业名；入表后 recon 类3 由 22 涨到 34，产出「它就会医疗」「你医疗的时候为什么不能打我」。判据复述：**词性通用与否决定能不能进表，不看它是否官方词**。另 (艾雅→艾雅法拉) 因**自咬**（艾雅 ⊂ 艾雅法拉，str.replace 撑成「艾雅法拉法拉」）刻意不入表，#2603/#2605/#2611 留逐 cue。\n#   ⑫ **纠正两处知识错误（比错译更糟的是表里的错知识）**：上一步登记的 `马德洛克/麦德洛克→疯眼` 系**无据臆造**（PRTS 全文检索「疯眼」0 命中，マドロック=Mudrock=泥岩），已改为泥岩；一校把 カタパルト 按字面量写成「投石车」，官中是**空爆**。另 r1 的同音误形「信使」官中作**讯使**。教训：**每登记一个官中名都要给一行可点验出处**，「我记得官方叫 X」不成立。\n# 2026-11-03 《战双帕弥什》×《约会大作战V》「空滞轮旋之梦」联动剧情朗读直播（日语原声+谷翻中文，4051 cue；r1 逐 cue 对齐官方稿 + r2 官方措辞回校）：新增 `--pgrja` 模式。\n#   ① **这类片「中文是原文、日语是日服译本」**：主播照 BWIKI 官方中文剧情稿（DAL-1…DAL-8，1239 行）念，剧情段的中文行要**取用官方原文措辞**，不是从日语再翻一遍。⚠ 前 40 分钟（看莱亚视频+听新录日配语音）与朗读段专名**不通用**：レイヤ(26) 全在段首，ドミナ/シェディム/ザフキエル 只在朗读段 —— 别把整片 レイヤ 当剧情词。\n#   ② **时间轴不能只信机翻件**：原片 3848 cue 有 41 个区段「一条 cue 塞了两句以上台词」（谷翻按整段切、ASR 时间戳没跟上），逐 cue 重写会把两句挤进同一区间。修法=对热点区段**局部重转录**取真实时间点（faster-whisper large-v3，CPU int8，word_timestamps=True；云 ASR 端点本机 404，GPU 缺 cublas64_12.dll）+ 中文与日语行**一同拆**，3848→4051。坑：写盘 cue 间必须 `\r\n\r\n`，写成单 `\r\n` 会得到非法 SRT（extract 只报 1 cue）。\n#   ③ **占位符必须是含汉字的串**：拆句产生的待译行先填 `ERROR`，`_split_cue_text` 判它不是中文行，subfix 会把新行写到**日语参考行**上；换成 `待补译` 后禁改号从 299 降到 49。同类坑：新行只剩标点（`。`/`？`/`OK。`）会让 verify 直接报 `language layout changed at cue N`，装配器 A2「汉字属性不翻转」就是为此加的。\n#   ④ **subfix 硬契约：纯标记行一律不许改写**。`[笑][哭]`/`[叹气][喘气声]` 这类多标记行，自己写的单括号正则测不出来 —— 判据必须 import `_MARKER_ONLY`，否则装配器放行、subfix 报 INVALID 覆盖纯标记行＝假绿灯。`[尖叫声]→[尖叫]` 这种同义归一只能放弃。\n#   ⑤ **gate 自咬**：禁用形 `刻帝` 是官方形 `刻刻帝` 的子串，闸门把正确写法判成违规、逼 worker 写「时之天使」。已删该短键并在 glossgate 加自咬过滤。判例：**禁用形之间也要查包含关系**。\n#   ⑥ **皮肤→涂装 误伤判例**：战双官方把外观叫「涂装」，但杂谈段里「皮肤」真是主播自己的词，裸键会把「换皮肤」改花 ⇒ 走 JA_PGR_CONTEXT 锚定（スキン|肌着）。同类禁裸键：图层/赤潮/瓦妮莎/艾德琳/尤米/空中庭园/梦境制造者/梦的讲述者。另判例：主播名 こよみ 查无官方中文 ⇒ 中文行写罗马字 **Koyomi**（禁假名，禁尤米/爱读物/读书）。\n#   ⑦ **r2 官方措辞回校法（未念不补）**：见 `_calib_pgrdal_p114/_r2/`。三分类分流（C 逐字命中 / B 念了没取官中 / A 未念）用 DP 最长单调链定位锚点 + **同语种**相似度判痕迹 —— 日服文本用旧字体（夢・層・黒・満），官方简中与日语汉字 2-gram 几乎零重叠，拿汉字 2-gram 当痕迹判据会把「确实念了」误判成 A。写盘门禁：A10 有据性（新行的 ≥5 字串必须来自官方行±2 或该 cue 的 v1 原行）+ A11 取用度必须涨（分母是官方行）+ G1 单调 + G6 纯 A 隔离。防的是比错译更糟的事故：**把主播没念的官方台词补进字幕**。\n# 2026-11-03 《Arknights Endfield 1.4 - Alleikhreos Boss Theme On Drums!》二次校准 + endobi/react 通路漏校根因修复（The8BitDrummer 鼓手演绎片，127 cue，英语原声+谷翻中文，CRLF 无 BOM，每 cue 恰 2 行中上英下）：\n#   ① **开工先测三旗标基线：bi=1、react=0、endobi=0；且工具箱 GUI 早前产在 data/pipeline_work 的 .calib.srt 与同目录 .zh.srt 逐 cue 零差异（AI 校准命中 0 处）**。⇒ 本类终末地音乐 reaction 片的术语 pass 已耗尽，价值全在逐 cue 复核，别再指望表里捞东西。基线 N<5 时直接丢弃基线、以原始机翻件做 subfix 输入（对照表才是完整的「机翻→终稿」链路，verify 基准也天然对齐）。另注意 GUI 那份 .zh.srt 是**英文在上**的反版式且中文出自另一通道（#2 电气/电台、#16 胸部/箱子），不可当基线复用。\n#   ② 覆盖率台账（用户要求「不遗漏任何片段」）：127 cue 按 _MARKER_ONLY 实测拆成 **52 条纯标记行（锁定）+ 75 条可编辑行**，按 cue 区间分 4 段处理、合并成一张 fix 表；断言「可编辑集合 ⊆ 已改 ∪ 显式 keep」，实测 53 改 + 22 keep = 75 零差集。⚠ **不用 merge 子命令**：_load_calib_records 对三列 num⇥⇥new 记录直接 continue 静默跳过＝零改动还打印成功，合并一律走文本拼接。\n#   ③ **二/三轮复核推翻了自己上一轮的臆造**（这是本轮最该记住的一条）：官方证件到手后，#75 Chrome quick 在官网 35 名干员 + BOSS/NPC/地名全表里**查无音近项**，于是把上轮写的「快点，半音阶过门」撤回为「Chrome，快点」；#3 的「这位英雄」按官方条目全名改回「琉斯，千夫长」。⇒ 判据：**低置信段宁可不校名，也不要为了给个说法而造专名**；查无对应就保留原词并在对照表标「推断/查无」。\n#   ④ 官方证件（一手，逐条可点验）：endfield.wiki.gg/wiki/Alleikhreos,_Chiliarch?action=raw 的 `cnname = 阿莱克琉斯，千夫长`（**带全角逗号**）、Title=`Alleikhreos, Chiliarch`、Faction=Foundite(造裔)、「A creation of the Foundation(基石)」；官方微博「危境情报」原文同带逗号。1.4 版本名「向渊行」（官网更新说明 2026.07.16）、主舞台 武陵、新增 应龙关/北部禁区。玩家主角=管理员(Endministrator)、陆行舰总部=帝江号(OMV Dijiang)。\n#   ⑤ 修 `阿莱克琉斯千夫长` 实体**两处知识错误**：canonical 漏官方全角逗号；`en` 写作 Alektios Chiliarch 系无中生有（官方英文 Alleikhreos, Chiliarch）。旧无逗号形与错误 en 一并降为 variants 兜历史产出。⚠ 扩模式**不改原条目 modes**，按 entities.py 2026-11-02 既有约定**另立同 canonical 第二条** modes=(endobi,react)：这是本片头号漏校根因——官中全称早已登记 19 个错形，却只挂 endo/jpe，而 _register_entities 严格按 modes 投影 ⇒ 终末地双语片与音乐 reaction 通路一个字都不产出。同 2026-11-02 ko 通路、2026-11-01 --ja 隧者/星炬学院，**第三次踩同一坑**。\n#   ⑥ REACT_CONTEXT 新增 1 条锚定 (shriek, 尖叫, 嘶吼)：官方 credit 证实本曲人声＝**拉丁语（维吉尔《埃涅阿斯纪》VII Flectere si nequeo superos, Acheronta movebo）+ 英语嘶吼**，谷翻按日常义出「尖叫」。尖叫是常用词，禁裸键，只走英文参考行锚定。⚠ 同片 `big bat`↔`big beat`（ASR 近音，#24）**刻意不入表**：裸换会留下「一只大重拍」量词错配、句子仍不通，属句级问题只能逐 cue 整行重写。`Elec`/`heroes Elechero\\\\s` 这类 ASR 切碎形同样不入表（电气/英雄皆通用词），沿用 2026-10-20 已记的不可沉淀边界。\n#   ⑦ 音乐/署名侧新增 8 个 Entity（905→913）：_MUSIC_ENDO_BOSS「向渊行」OST 阿莱克琉斯战曲 **5 段官方曲名** ADELPHOCLAST／ACHERON／ABYSSUS, ABYSSUM, INVOCAT／REAPER／AMARANTHUS CAUDATUS（**无官方简中⇒保留拉丁原文，ja/ko 留空不臆造**，同 _MUSIC_LIMBUS 先例；依据 TapTap 官方动态 831623591383533608 + musicbrainz release 5c10e8d8…，署名 铁痕电台-MSR & Crywolf & YMIR）+ 音乐人 Crywolf、YMIR（YMIR 此前全库只在注释里出现、grep 0 命中）。**推论价值**：官方本就按 序章/一阶段/阶段转换/二阶段/尾声 分段 ⇒ 反应片里 HE HAS ANOTHER PHASE、multi-part 一类分段感叹从此**有据可依**，phase 统一译「阶段」。\n#   ⑧ 效果与自检：--react 对原始片源命中 **0→1**（#73 尖叫声→嘶吼声，与人工成品同向），对成品 **0＝幂等**；--endobi 本片仍 0（19 错形本片未出现，键已就位供同类片复用）。成品 校准3.srt 相对机翻源 53 处中文改动（三轮累计 69 次改写落在 53 个 cue），verify OK[bi]、timestamp/reference diffs 0、CRLF 634/无 BOM/每 cue 2 行全同，length 超限 0、最宽 18.0/32。**未动格式**：本片零断行（断行＝增行＝改格式）。terms-check 六表：REACT_TERMS/REACT_CONTEXT/ENDFIELD_TERMS/ENDFIELD_BI_TERMS/JA_ENDFIELD_TERMS 各 0 隐患，ENDFIELD_BI_CONTEXT 的 1 处（陈⊂陈千语）经与 data/backup/monolith_before_20261103_alleikhreos.py 对照确认**改动前后同为 1 处、非本次引入**；kb-lint 同为 9 问题（与 2026-11-02 基线一致，零新增）；build --check CHECK OK；_selftest_calib_core PASS 293/FAIL 0（与改动前持平）。\n#   ⑨ 待裁决/查无（保留原样，勿再硬猜）：Bye, Larry（#27）、Rego Leiva（#120，形近 Laevatain=莱万汀 但语气与来源均不合，证据不足）、Chrome（#75）；BOSS「会不会尖叫/胸口有什么」官方无描述，#16 chest 取「胸甲」属按铠甲设定的合理读法、未经官方逐字证实。网传 BOSS 阶段名（星海命脉/幼神堕落/僭王降罪 等）出自 B 站玩家自制视频简介，**非官方，禁止入表**。\n# 2026-11-02 《Wuthering Waves - First Time Reacting to ALL Resonator & Combat Showcases! Part 1》（Velo City Extra／主播 Aasif，英语原声+谷翻中文，3546 cue，**英文 ASR 参考行在上＋中文在下**，CRLF 无 BOM，默认 bi 链）一校 2141 处＋二校 21 处沉淀：\n#   ① **「拉丁→拉丁」归一化是静默漏校发生器**：:75 旧值 Jingjo/Jingo/Gingjo→Jinzhou 把中文行换成**另一个拉丁词**，而下游 ctx (r"\\bJinzhou\\b"…) 锚的是**参考行**，ASR 参考行实际写 Jingjo/Jingo ⇒ 永远命不中，#881 成品卡在「是Jinzhou的未来」。修法＝目标直取官方中文「今州」（同批 :76 Fraidus→残星会 早已是这个范式）。推广判据：**凡键值本身是拉丁的条目，都要追问它的下游锚点能否命中**。\n#   ② **上游短键咬源串产「尾巴」，而 _check_term_hazards 测不出**（它只查短键咬他键的*替换结果*，不查咬*源串*）：旧 Gens/Gens hin 咬 Genshin⇒「原神hin」3 处、Amth⇒「爱弥斯y」、Zenless⇒「绝区零 Zone」。修法＝补上游长键 Genshin/Genshin Impact、Amethy、Zenless Zone Zero。⚠ 必须**同时收 "Zenless Zone"**：#1690 参考行是 ASR 吞尾的 "Nicole from Zenless Zone"（无 Zero），只收全名照样漏（候选基线实测）。⇒ 尾巴类改动一律拿真片 grep 断言归零，**别拿 terms-check 的 0 隐患当交差**。\n#   ③ **体检项不是规则**：实测 Changli/Cartethyia/Cantarella/Galbrena/Zani/Augusta 在**中文行 0 次**、只在参考行出现，给它们建裸键＝造死键＋污染跨游戏默认表（bi 是全语种兜底表）。改登记进 WUWA_MISSING_CHECK（只报不改，命中后人工逐 cue 判），与 ko 通路 KO_MISSING_CHECK 同构。一句话判据：**错形长在哪一侧，规则就写在哪一侧**。\n#   ④ 三个**既有正则缺陷**由实测揪出，均非本片专名问题：(a) :2040 Endfield 锚缺 \\bEnfield\\b —— ASR 吞掉 d，致「恩菲尔德」3 处漏校；(b) :2411 景燃体检锚里的裸 \\bJing\\b 咬住 Jing Jo=今州，制造 missing 假阳性（#884），收窄为 Jingron|Jingran|Dingron；(c) 本会话自查——我先写 \\bKartil?ia\\b 以为覆盖 Kartia，其实该式展开要求 7 字符而 Kartia 只有 6 个，**永不匹配**（候选实测残留），改为枚举 ASR 形。教训：**用可选字符凑拼写是错觉，宁枚举**。\n#   ⑤ 通用词一律走 ctx 锚定（硬契约第 4 条）：字符←characters?；侍僧←acolytes?|Phoebe（菲比官方身份＝见习教士，非「侍僧」）；大君←Imperator（Sentinel Imperator＝岁主英白拉多，「大君」是日译腔）；查娜←Chana|Ciaccona→夏空；卡地亚←Kartia|Kartilla→卡提希娅（卡地亚是 Cartier 官中，禁裸键）；大监←overseers?→会监（残星会职位）；凌秧秧←Ling\\\\s*Yang→凌阳，且 wrong 必须写**被 :1601 咬坏之后**的形态。\n#   ⑥ **两处离谱误译已锚定回正**：#420 谷翻把 ASR 的 Jingjo 整词译成「靖国神社」（官方地名＝今州，瑝珑边塞重城）；#280 把 saving light 译成「节能灯」（官方《鸣潮》先约电台EP0 保留英文题名）。中文行不含该拉丁 ⇒ 裸键无解，只能靠 ctx 锚参考行回滚。\n#   ⑦ 官方中文**三处互证才入表**：Montelli＝**莫塔里**（库街区 WIKI 名词注释＋珂莱塔角色页＋万象见闻；旧 ctx 只锚「蒙特利斯」，覆盖不到实测「蒙特利」2 处，故补裸键）。⚠ 蒙特利 ⊂ 蒙特利尔 ⇒ 配 EXCLUDE_CONTEXT 负例；且 EXCLUDE 回滚是**整行** right→wrong，只在单行单次出现时安全（本片 #1530/#1537 均单提）。\n#   ⑧ **刻意不收清单**（防后人再塞）：Amethyst→爱弥斯（Amethy 是其子串，收全名必误伤方舟/FFRS 片，宁可留 Amethyst 产出）；裸键 机傀→傀儡（机傀 本身是鸣潮官词，且会咬 :645 汽车傀儡→机傀 / :722 自动木偶→机傀 得「傀儡师师」；改由 ctx \\bpuppeteer 锚定——实测产出是「机傀动画」#1090/「机傀戏」#2080，**只收「机傀师」覆盖不到**）；裸键 秧秧→X（咬 Yangyang/阳阳/林秧秧/杨阳/秧秧·玄翎 五处产出）；玛拉妮→玛薇卡（#3356 参考行确为 Malani，是另一角色，「玛拉妮」是正解）。奥古斯塔/露帕 实体 modes 仍只 ja/ko，**不补 bi**（会把「奥古斯特」等通用译名灌进跨游戏表）。\n#   ⑨ #1313 echoes in the silence 判官方文案诗意取「回响」、不回表内「声骸」——这是**新表与人工成品的唯一分歧**（对账：新表 181 处命中里 180 处与人工同向＝99%），属逐片裁决，**不为单片收窄全局 Echo 规则**。\n#   验收：命中 157→181；terms-check BILINGUAL_TERMS 0 隐患、CONTEXT_MAP 仍 11 处（未新增哨兵型）、kb-lint 仍 9 问题；_selftest PASS 293/FAIL 0；build --check OK；verify src↔基线 timestamp/reference diffs=0、content=181；length 内容行超限 0 且与 src 的参考行超限数完全相等。\n# 2026-11-02 《명조》 Day 2「띵킹 2」韩语直播片 r2 二次校准 + ko 通路补口（主播 미니보기，5773 cue，谚文 ASR 参考行在上 + 机翻中文在下，CRLF 无 BOM，--ko）：\n#   ① **结构性发现（比任何单个译名都值钱）**：鸣潮官方中文实体只挂 bi/ja、**没挂 ko**，于是 --ko 对 치사=千咲（17 处）、모니=莫宁（5 处）、린네=琳奈（2 处）**全程零产出**，整片留在机翻形与人工罗马字里。这是 2026-11-01「只在 bi/react 行登记过的形，--ja 一律不产出」那条硬教训在 ko 通路上的复现。修法沿用本文件既有约定（见 2026-11-02 方舟片第 ⑤ 条）：**同 canonical 另立第二条 Entity(modes=("ko",))，绝不改原 bi 条目的 modes**——千咲的 variants 含 Chisa/千校/千效/千肖 等正常中文词与拉丁串，整条搬过去就成 --ko 裸键、误伤所有韩语片源，而 _register_entities 只查同表键冲突，**查不出这种语义误伤**。新三条一律只挂 ctx、零 variants。\n#   ② 新增 KO_MISSING_CHECK（ko.py，26 条）+ **missing --mode ko** 实装。⚠ 关键坑：_cue_first_text_map 经 _cue_zh_ref 对「谚文行在上、中文行在下」的双语 cue 取到的是**中文行**，拿双语文件当 ref 会让所有谚文正则 0 命中，然后安静打印「未发现漏译 ✓」——**假绿灯**。故 ref 侧必须喂**纯韩 .ko.srt**，并在 _cmd_missing 加「锚命中总数为 0 即 WARN + 退出 1」护栏。三证缺一不算改完：norm.srt 真阳性 152 处、r2 成品真阴性 0 处（锚命中 200 cue，证明确实扫了而非空转）、双语 ref 护栏 rc=1。_selftest 加 missing-ko / missing-ko-guard 两条一致性用例，并额外**单独钉一次返回码**——一致性对照测不出「单体与真源一起坏」。\n#   ③ 表锚两次收紧均由实测假阳性驱动：把 마음 从 心 的锚里**剔除**（它就是韩语普通词「心情」，아쉬운 마음/죄송한 마음 会把「惋惜/过意不去」误报成漏校，实测 2 处）；모니 加 (?!터|다) —— (?!터) 排 모니터=显示器，(?!다) 排 모니다(=보다，看在眼里，cue 4750)。延续 섭종(?!사)、용의 별자리 的负向断言纪律。\n#   ④ ctx 的 wrong 必须**长形在前并防子串咬合**：先只收 Chisa，实测把机翻 Chisas 咬成「千咲**s**」；补 Chisas 置前才干净（_replace_report 是纯 str.replace，无词边界）。同批补漏网形 Mony。\n#   ⑤ r2 人工统名 64 处，其中**推翻本会话上一版自定口径**两条：베네피트 系列统一为中文通用术语「加成」（它不是人名，写罗马字 Benefit 反而不自然；回改 Benefit 11 处 + 福利 2 处）、리트/리트권 统一「重开」（竞速语境全指重开一把，撤销此前主导权/重试的二分）。其余：名王/冥王→鸣潮王 5、Henri Young/Henri 哥→Akriyoung 3（我上一版误立第三人）、亡命者/亡者→Mangmang 4、明队→Myung 队 3、制度战→再挑战 2、Junsunyu→Junseo、Kartisia→卡提希娅、奇萨→千咲、Echo→声骸。**两处故意不改**：#177「너는 치사하고」译你真小气、#2241「치사니까」译致死判定——치사 在韩语同时是普通词，逐句核查后才判不作角色名，靠前瞻 (?!하|니|해|고|적) 挡住。\n#   ⑥ 跨段一致性靠**三层机检**而非口头提醒：gloss.md 头部 @GLOSS-VER 版本戳 + 驱动脚本 A8 断言（新写段必须标注所依据的口径版本，不标即 exit 1）；term_gate.py 禁用形闸门；每批结束跑同族异形频次计数。实测新委派的 9 段零禁用形，旧 11 段被抓出 8 处（写于裁决之前）。⚠ 闸门第一版按 prose 表格自动解析，16 处报障里 8 处是误报（Denia 被 Denian 子串误伤、选择/选拔本身是正常词、把表格说明列当成错形列）——**噪声大的闸门等于没有闸门**，agent 很快就学会忽略它；改为只解析显式 gate 块 + 解析为空即 FAIL，纯拉丁禁用形按 token 边界匹配。\n#   ⑦ 覆盖性可证（用户要求「不遗漏任何片段」）：合并器**不硬编码号段**，改从 seg_*.tsv 反推段界并断言 每段 R 号集==该段 seg 号集、二十段两两不交、并集==1..5773、首尾相接；据此 5773 cue 全部有判读记录，5463 条实际改写。\n#   ⑧ 踩点：合并阶段曾把 cue 1870 的 22% 写进 fix_all——因为合并器用了 srt._cue_zh_ref（对首末行都无汉字的 cue 退回**位置约定**，会把谚文参考行当中文行返回），而写入端 subfix 用 text._split_cue_text（按字符集）。**合并器的行定位判据必须与写入端同函数**；已改同判据，并把 1870/5319 显式登记为禁改行（A7）：这两行 subfix 根本写不进去，改了只会造成已改的假象。\n#   ⑨ 起点状态与扩表判据：开工时 build --check 为 CHECK FAIL（根单体落后真源一条 _cue_zh_ref 修复），期间单体被外部重建为 CHECK OK。本轮是**有意扩表**，所以回归判据不是「新旧单体产物 0 差异」，而是「增量必须恰为新增键的命中、且谚文参考行 0 变动」：实测 old 134 → new 139、+6 cue、参考行全等。备份单体留在 data/backup/monolith_before_20261102_ko_r2.py。\n#   效果：成品 r2.srt（verify norm→r2 时间轴/参考行/CRLF/BOM 0 差异、length 最宽 24.0、missing --mode ko 0 疑似）；同批产物 审计_ko.md、r2_entities.tsv（实体级漏校工作单）、r2_miss/r2_family/r2_shape.tsv、gloss.md、片源档案.md。_AUDIT_LATIN_OK 补入本片已裁决保留拉丁的选手/栏目/品牌 ID；**Chisa/Moni/Linne/Kartisia 故意不入白名单**——它们该被扫 1 报出来，改掉才是正确行为。\n# 2026-11-02 《SURPRISES I DID NOT EXPECT! ｜ Arknights Critical Phase Transition Trailers Reaction》二次校准沉淀（The Special K Experience，394 cue，英文 ASR 在上 + 谷翻中文在下，链 bi→ak；r1 逐 cue 369 处 + r2 官方文案 38 处）：\n#   ① 官方书写规范：**凯尔希的召唤物写作 Mon3tr**（首字母大写、以 3 代 i），不是 mon3tr。第一手＝游戏内「共享终端」线索原文「Mon3tr的线索」「一枚方解石-Mon3tr的线索」。r1 我按英文社区习惯整片写成小写 14 处 ⇒ 本轮补 AK_TERMS 大小写敏感裸键 mon3tr->Mon3tr 机械固化；不设恒等 variants（Mon3tr->Mon3tr 无意义，同 endfield.py 既有约定）。\n#   ② 章名：**相变临界**（EP17），谷翻按词序直译成「临界相变」是错形（4 字专名、非常用词，可裸键）。依据＝官网公告 ak.hypergryph.com/news/3046「主题曲EP17【相变临界】」+ PRTS 词条。第 16 章官中「反常光谱」（PRTS 章节导航）备查；主播未报章名，字幕仍作「第 16 章」。\n#   ③ **跨游戏串档的根因在学习库，不在手写表**：bi|哨兵->岁主、bi|皇帝->英白拉多 两条 status=confirmed 由 _learned_terms_for_mode 无条件并入 bi 趟裸键层，于是方舟片 #148 "Sentry be duty."（讨论干员职业）变「岁主当值」、#302 "Was that just Emperor over there?"（音频两引擎一致）变「英白拉多」。处置＝learned-reject 两个裸形（按 wrong 全等匹配，哨兵圣所->岁主万相神宫 等合法复合条目不受影响）+ LEARN_AUTOCONFIRM_DENY 补「皇帝」+ EXCLUDE_CONTEXT 加「哨兵/(岁主, sentry 词边界锚定)」「皇帝/(英白拉多, emperor|tsar|kaiser)」负例。⚠ EXCLUDE 只能写在字面量表里：Entity(exclude=) 按 variants 建键，而 岁主/英白拉多 的 variants 取不到这两个中文错形键。存量其余约 23 条 confirmed 违规本轮**不降级**（会抹掉鸣潮 bi 片的合法产出，属破坏性变更，需单独批准）。\n#   ④ 新增 **ak 分支的负向排除回滚层**（engine.py，与 bi 分支同构，锚点用全部英文行拼接的 ak_anchor）。此前 EXCLUDE 只在 bi 生效，--ak 片源改错了无从撤销。\n#   ⑤ 「扩 ak」的正确写法＝**同 canonical 的第二条 Entity(modes=("ak",))**，不是改原 bi 条目的 modes：_register_entities 逐 modes 投影，整条搬过去会把 bi 侧高危裸键「凯尔特->凯尔希」灌进 AK_TERMS，而 Celtic 语境全靠 EXCLUDE 兜。本批新增 Mon3tr/可露希尔/重装/博士/相变临界/裂响/乌萨斯 + 凯尔希、卡池 的 ak 第二条（凯尔希 ak 明确不写凯尔特）。关闭/后卫/医生/怪物/愈伤组织 一律走 ctx 英文行锚定（常用词禁裸键）；Cal/Calit/Cow/Kyle 不入表（短拉丁键会咬 Calcite，Kyle 是真人姓名）。\n#   ⑥ 官方旁白整句取用的分级与纪律：T1＝PRTS 词条正文；T2＝B站图文帖转录 + 媒体转引官方前瞻PV（官方视频 BV1ai92BXEND 的 player/v2 字幕接口返回空数组，即**官方 PV 无 CC 字幕**，故旁白中文最高只有 T2，成品说明须标注未经官方页面逐字复核）；T3＝查无 ⇒ 禁配对。本轮取用「乌萨斯。我将为你带来，永恒的春天。」(#105-106)、「我不会再质疑自己存在的意义，在旅途的尽头，名为凯尔希的个体已经找到了她自己。」(#226-227)、人类/造物/国家三段(#85-104，含 r1 误作「民族」->官方作「国家」)。**断句只在 cue 边界重新分配字量、断点取官方句原有标点，绝不 rewrap 增行**（本片版式每 cue 恰 4 行）；主播插话（#91 dang、#92-93 谁念得这么快、#99 让我先调整节奏）保留 own cue 语义，不塞进官方句。\n#   ⑦ 「英文在上」版式的门禁坑：missing 的 ref 侧经 _cue_first_text_map 取的是**中文行** ⇒ 必须先把英文参考行派生成单行 SRT（范式见 _calib_arkend_ms/harvest.py，本片 _calib_arkch17/r2/eng2.srt），否则英文正则永不命中＝静默假绿灯。二校门禁加**并集断言** diff(机翻源,终态) == 术语趟 ∪ fix_r1 ∪ fix_r2，防二校抹掉一校成果。本片终态改动 372 cue、Mon3tr 计数 14、21 个错形清零、verify OK[bi] 且 reference diffs 0、1969 行/CRLF/无 BOM 全同；漏校候选由 15 处（自研 harvest2 与内置 missing 各自独立报出同一组）清零。\n#   ⑧ 更正与查无清单：既有实体「重启锚点」原 note 把它关联到 EP17 系统名，本轮复核官网公告与 PRTS/BWIKI 本章系统名清单**查无「生息演算·重启锚点」** ⇒ 已改 note 标待复核。查无官方、保留原形且不入表：Salaga / Annie / Grace bear / Happy Cheese / seepion / 费奥多尔（“=乌萨斯皇帝”之说无官方依据）；"Real anga" 判为 real angst 的 ASR 误识（非专名）；#20 "Ark Knights Enfield" 曾被音频探针另两种听法（filmista / "and let me stop"）推翻判否，**属错判**：用户以实际发音确认就是 Endfield，且 --ak 趟本就产出「终末地」⇒ 已按英文行恢复《明日方舟：终末地》。\n#   ⑨ **铁律（2026-11-02 用户纠正）：严格基于英文参考行校准。** asr_probe 只能用来*确认*参考行写了什么，绝不能反过来以"另一引擎听得不一样"去推翻参考行、把参考行明写的词删掉。同类被删的实词共 9 处（#92 bro、#121 Damn、#167 holy、#188/#214 listen、#232 man、#333 damn good、#340 break、#388 y-all）与凭猜测改写的 #321 Ana / #322 anga / #382 seepion，全部在 r3 恢复；为此写了覆盖普查 _calib_arkch17/r3/cov_audit.py（±1 cue 窗口，与 missing --window 1 同构），r3 成品复算 **0 实例未覆盖**。\n# 2026-11-02 鸣潮韩语直播校准 + ko 通路漏校根因修复（《명조》 Day 1 팀장이 되었어요「띵킹 2」，7554 cue，韩语原声+机翻中文，CRLF 无 BOM，--ko）：\n#   版式特征：每 cue 恰 2 个文本行，**第一行=韩语/英语 ASR 原声、第二行=中文机翻**（参考行在上）。\n#   2026-10-23 的字符集选行已兼容此版式，--ko 可直接跑：谚文行做锚点、非谚文行（中文）被改，\n#   verify 的 reference diffs 恒 0。⚠ 首行是拉丁的 184 个 cue 会被 --ko 划进中文区，本片实测\n#   KO_TERMS 对其 0 命中，但**新增拉丁裸键前必须先数这类行的碰撞面**。\n#   流程：--ko 基线 121 处 → extract 三列 → 硬切 16 段（473 cue/段，每段约 34KB）逐段通读整行重写\n#   → 合并 5913 条 fix（自动归正 >> 标记 24 条、略宽于原行但仍在 32 上限内 80 条、剔除 3 条硬违规）\n#   → subfix 命中 5863 → r2 统一跨段异形 44 条 → 累计 **5886 处**；VERIFY OK[bi]、length 超限 0\n#   （原片 3 处 50.0/33.5/54.0 随重写消除，成品最宽 28.5）、终版复跑 --ko **0 命中**（幂等）。\n#   ★ 本轮最大收获＝漏校根因不是词表缺项，而是 **modes 没覆盖片源模式**：维里奈/散华/莫宁/千咲/\n#   椿/珂莱塔 的官中名早已登记，但只有 modes=("bi",)，而 _register_entities 按 modes 投影\n#   （variants→_MODE_TERM_TABLE[m]、ctx→_MODE_CTX_TABLE[m]）⇒ --ko 通路一个字都不产出，\n#   于是韩语片整批漏校（维里奈 12 处、共鸣链 16 处、莫宁 7 处、椿 5 处、千咲 5 处）。同 2026-11-01\n#   「隧者/星炬学院只在 bi 登记故 --ja 不生效」——**同一坑第二次踩，新增官中名必须逐语种核 modes**。\n#   沉淀（新增 7 个 ko 侧 Entity；KO_TERMS 449→450、KO_CONTEXT 1182→1192、ENTITIES 886→893）：\n#   维里奈←벨리나（裸键「贝琳娜」，唯一音译串）、散华←산화（ctx 锚「氧化」）、莫宁←모니에\n#   （ctx 锚「莫尼/气槽/钱」）、千咲←치사（ctx 锚「智沙/千佐渡/奇萨」）、椿←카멜리아（ctx 锚\n#   「茶花/山茶花」，长形在前——KO_CONTEXT 按列表顺序执行）、珂莱塔←카를로타（仅登记知识，本片\n#   是整句吞名，不作替换键）、共鸣链←돌파（**仅知识，禁止 突破→共鸣链**：韩服 돌파 与「等级突破」\n#   同形，任何锚定都会咬掉等级突破语境，本片 16 处按句内链数词逐 cue 判）。\n#   官方依据：百度百科/萌娘百科「维里奈·散华·莫宁」条目的外文名韩文形（벨리나/산화/모니에）、\n#   维基百科「鸣潮角色列表」千咲=치사（本名朽叶千咲）、Fandom「Camellya」Other Languages 椿=카멜리아；\n#   ⚠ 维基「鸣潮角色列表」把 Carlotta 的韩文写成 카멜리아 是笔误，与 椿 撞形，故 珂莱塔 只按 카를로타 记。\n#   ⚠ 版式陷阱（同类片必查）：22 个 cue 的中文行不是纯中文——10 条「汉字+谚文混排」靠中文标点\n#   兜底判成 zh=[1]，剔掉谚文后分类不变、verify 仍 OK；**12 条 zh=[] 的 cue 一旦写入汉字就会翻转\n#   语言分类，verify 的 language layout changed 断言立刻失败**（本片 #124/127/1512/2226/3327/3401/\n#   3453/5813/5984/6204/6205/7129），只能保留原样并在交付文档登记理由。\n#   另：本片韩语 ASR 把 팀장/대회/선정 混出，「선정→璇情」既有锚定在 #5421（팀 선정순=组队选拔顺序）\n#   误伤一次，已逐 cue 回退——锚定表命中量大时**必须通读 report diff**，误伤走 subfix 不改表。\n#   自检：terms-check KO_TERMS 无二次命中、KO_CONTEXT 隐患 7 处（与改动前同数，新增 0）；\n#   build --check OK；_selftest_calib_core PASS 265/FAIL 0；跨片回归 ff14（--ff14 命中 0、bi 3 处\n#   既有哨兵）、wuwa_saming（--ja 0）、arkend_ms（bi 0）命中数不变。\n# 2026-11-02 《Music Listening Stream! HALLOWEEN EDITION (Patreon Suggestions Only)》三次校准沉淀（MarcoMeatball，3376 cue，英文 ASR + 谷翻中文，音乐点听片，链 bi）：\n#   前两轮（r1 2527 处、r2 408 处）只做断句/翻译腔/异形，本轮 r3 是**首次逐条对照官方简体中文考证专名**，并把结论回灌真源。\n#   ① BILINGUAL_TERMS 新增 21 个安全长键（错形为拉丁专名或唯一多字中文形）：Evercold→银海之天舟、Village in the Shade/荫村→静谧田园、\n#      WoW Forever→魔兽世界：无限、Yonowari/Yomawari→夜回、Krasue→克拉苏、Dragon Song→Dragonsong、\n#      Horus Stes Alti→Hortus Regis Alti、Mistia→米斯蒂娅·萝蕾拉、Monster Musu/怪物穆苏→魔物娘的同居日常、\n#      Veldora/维尔德拉→维鲁德拉、吃豆人世界→吃豆人 吃遍世界、Craman/Kraman→摄像师、Lemidos/雷米多斯→雷米迪奥斯、\n#      米凯拉→米歇尔、Paulina Oatinskaya→Polina Osetinskaya。另新增 13 个 Entity（作品/资料片/曲目/角色）。\n#   ⚠ 延续 2026-11-01 的硬教训：**只在模式表登记不够**——Evercold→银海之天舟 早在 FFRS_TERMS，但默认 bi 趟先跑且音乐点听片不带\n#      --ffrs，所以本片 7 处只能人工改；本轮已同表登记进 BILINGUAL_TERMS。\n#   ② 官方简中来源（逐条可点验）：Steam 简中商店页 app/3934250「name: 静谧田园」与「由"夜回"系列制作团队打造」；\n#      暴雪国服公告 wow.blizzard.cn/news/20261013/43836_1316404.html「《魔兽世界》："无限"11月5日全球同步上线」\n#      ——**它是暴雪正式产品而非私服**（本轮纠正了此前"私服/项目"的错误前提）；盛趣官方专题站 actff1.web.sdo.com/project/20260425evercold；\n#      Steam 简中页 app/4019590「恐怖杀手"克拉苏"……尽在《黎明杀机：邪恶恩典》」；app/658150 与 app/1812370 证明\n#      Skeleton Boomerang 是 DS **游戏名**、Little Goody Two Shoes 不支持简中；万代南梦宫官方公告定《吃豆人 吃遍世界》《幽灵之岛》；\n#      dnf.qq.com 官方前瞻定「米歇尔/大天使米迦勒/狄瑞吉/雷米迪奥斯」；官方简中设定集《东方Project人物名鉴 宵暗篇》（天闻角川）定\n#      「米斯蒂娅·萝蕾拉」；B站正版声优表 + 百科主词条定「维鲁德拉」；国服客户端形定《Dragonsong　-千年龙诗-》（连写）；\n#      原神官方通稿保留拉丁原名 Robert Ziegler / Polina Osetinskaya（并纠正 ASR 拼错 Paulina Oatinskaya）。\n#   ③ 判定为**无官方简中 ⇒ 保留原语言**，严禁臆造：FINAL FANTASY RESONANCE（Steam 简中页名称未译，此前谷翻按子词直译成\n#      「共振」「新共鸣」皆为误译，媒体形《最终幻想：共鸣》非官方）、Blessed King（DNF 官方只发韩/英/日曲名）、\n#      The Light of Hope（曲名无官中；游戏名有官中《索尼克 力量》）、Graveyard of the Myriad Souls（大师决斗有简中客户端\n#      但该外观名查无官方条目）、Ghostly Field Club 与 Strange Bird of the Moon（东方官方CD 仅日文名，**不得由日文反推中文**）、\n#      Bloody Tears、Lost Painting（官方为**单数**，片内多 s 属 ASR）、Shamblers Blues（RimWorld 非英语翻译全部由粉丝维护）、\n#      Among Stately Peaks / Enveloped in Kindness、Whispers of the Moon、Stilzkin、Wanted: Dead、Memento Mori、Lunacid。\n#   ④ 两处**归属判错**的纠正（不是译名问题，是知识问题）：\n#      曲名《圣剑》实为《血源诅咒》老猎人 DLC 的 Ludwig, The Holy Blade（Ryan Amon）——**不是 FFXVI**，\n#        依据 SE 官方 FF16 OST 曲目表 SQEX-11031-8 全 8 碟无 Ludvig；\n#      《希望之光》是《索尼克 力量》片尾曲 The Light of Hope——**不是《索尼克英雄》**，与片内 #2797 主播自查\n#        「是《索尼克 力量》，不是《英雄》」互证（世嘉音乐总监官方译页仍写英文曲名）。\n#   ⑤ 最有价值的一条：**Craman/Carman/Kraman/Kman 不是合作者姓名，而是 cameraman 的吞音连读**。\n#      片内自证句 #256-257「在和我的妻子还有 Kman 聊这个 / 其实 Kman 不是我妻子，只是声明一下」——\n#      把它当人名会导致整段"团队致谢"凭空多出两个不存在的人。已改译「摄像师」，但刻意**不收 Carman/Kman**\n#      （常见姓氏与短串，误伤面大），只收 Craman/Kraman 两个明显 ASR 形。\n#   ⑥ 三条禁入表的理由（硬契约第 4 条 + 第 5 条自咬）：\n#      「共振」是物理通用词；「影障守护者」是正确形《龙腾世纪：影障守护者》的**子串**，入表会自咬成\n#        「龙腾世纪：龙腾世纪：影障守护者」双前缀（这类"正确形包含错形"的情况一律不入表，改走逐 cue 或 CONTEXT_MAP 锚定）；\n#        此型风险由 terms-check 的「错形落在正确形内」提示捕获，本轮 BILINGUAL_TERMS 新增键已逐条核对为无自咬。\n#      「米卡伊尔/沃拉/朵拉」是同一角色的 ASR 断词，收裸键会伤他作同名角色。\n#   ⑦ 无法确证、仍保留原形待人工听辨的：Towel（十一月档期新作，Steam 无此名，Tallow/Towerborne/Hytale 均不合档期）、\n#      Colon Lan 与"Made of Scare"（疑 Maid of Sker 误听但对不上任何英国乡村恐怖新作）、Pray/Cry for Eidola（官方曲目表未命中）、\n#      Eve Velocity（拼写待核）、Nia OST、Gracini project、Stone Mach、Deu Nuts、Dongo、Elise/「115」、\n#      Inspector Mills（歌词段，ASR 自身给出 Mills/Mouse/M. 三形，属歌词内容而非专名，不加书名号不音译）、\n#      Ephrovescent（实为形容词 effervescent，主播当场自纠，**不是曲名**）、Sean Plow（可判定是"被看的作品"非人名，但片名不可考）。\n#   效果（回归实测，见下节判据）：本片 r3 成品相对机翻源累计 2579 处；新表对本片 r3 成品空跑命中数与改动前\n#      **持平（既有 11 处均为旧键跨片误伤，本轮不动 CONTEXT_MAP/EXCLUDE_CONTEXT 故仍在那儿）**，\n#      对上一版已定稿的《How Did You Join Arknights or Endfield?》校准r2 成品保持 **0** 命中，对机翻源命中数由 53 上升。\n#   同批产出：片源目录 verify_terms.md（三批考证全表）、fix_r3.tsv、cmp_r3.tsv、gates_r3.md。\n# 2026-11-01 《How Did You Join Arknights or Endfield?》二次校准（kukkikaze/署名 Kukki，3700 cue，英文 ASR + 微软翻译中文，链 bi→--endobi→--ak）：\n#   本片源 2026-10-25 已沉淀过一轮（缘缘庄/秋栗/武陵/银灰/泥岩/灰烬/星际战甲/光环/索尼），本次是逐句二次核查后的增量：\n#   ① 复合长键 AKfield/AKMfield→明日方舟和终末地、Aklands→明日方舟（AK 的 ASR 连读形）、阿拉斯卡→明日方舟。\n#      阿拉斯卡非既用译名可作裸键；阿拉斯加仍沿用 2026-10-25 的决定只走 CONTEXT_MAP（真实地名，禁裸键）。\n#      硬教训：长键必须**同时**登记进 BILINGUAL_TERMS——默认 bi 趟先跑且含裸键 AK，只放 ENDFIELD_BI_TERMS 救不回来\n#      （bi 已把 AKfield 咬成「明日方舟field」，endobi 的长键此后再无从匹配；实测第一版 r2 因此残留 1 处）。\n#   ② 新建 Entity(鹰角网络)（此前仓库无该 canonical，只有 Entity(海猫, category=作者/鹰角网络)）：\n#      variants 海珀格里/hyperf，ctx 锚定裸 Hyper（负向前瞻排除 hyper grave/hypermonetized）；只挂 endobi 不挂 ak——\n#      AK_TERMS 既有 Hypergryph→鹰角（短形式），改它会牵动其它方舟片源的 ak 通路输出。kb-lint 报的 Hypergryph 变体冲突系既有问题，非本次引入（改动前后同为 9 处）。\n#   ③ EXCLUDE_CONTEXT 的 凯尔特 排除式收窄为 \\bCeltic\\b(?! banner)：#1444 英文 OG Celtic banner 里的 Celtic 是 ASR 误听 Kelsey，\n#      原式会把正确替换一并回滚。另注意 bi 分支次序是 术语表→CONTEXT→**EXCLUDE 最后回滚**，只加 CONTEXT 规则压不过排除式。\n#   ④ CONTEXT_MAP 加 niche/segment of the industry 锚定→小众领域（「细分市场」是正常商业词，禁裸键）；\n#      farming 锚加 (?<!crop ) 守卫——#788 终末地 1.6 的真实 crop farming 玩法，此处「种田」才正确，不该被「刷本」吃掉。\n#   ⑤ kb.py 的 _AUDIT_LATIN_OK（整 token 锚定匹配，是扫 1 的唯一白名单，KEEP_EN 全仓零消费者不可依赖）补 40+ 串已裁决保留英文原形的\n#      主播/频道/平台名与无第二佐证的 ASR 连读专名：Kukki/Billy/Kiara/Felix/Zephron/Ardia/Preminix/Rosotis/Celer/Ryden/Oka/Hoy/Waring/Lland/Calcul/HSI/ZC/GI/WW/GFL/OJK/ZMA/CVT/NFL/GA/TCG 等。\n#   效果：三趟链命中 291/233/24 → 298/243/23；中文内容行错形合计 源 365 → 上轮成品 32 → 本轮 15；专名类（恩菲尔德/安菲尔德/Nfield/Mfield/阿拉斯加/阿拉斯卡/方舟骑士/操作员/算符/球员/反应堆/逆转家园/海珀格里/西澳/库奇/同情/泳池/横幅/Hyper/细分市场/凯尔特/Aklands/AKfield）全部归零；\n#      余 15 处（班纳上校/儿童教育/你打电话/机器协作/快磨/名单是/副官分身/E键/Muaha/NFL/创办 等）全是通用词误译或跨 cue 残断，任何术语表都修不了，只能逐 cue 重写。\n#   防漂移（工作目录 _calib_arkend_ms）：mkseg.py 改「基线必须显式传参 + 强制全量并排回读 + 两条断言」；\n#      断言为**新行与源行的汉字属性不得翻转**（纯拉丁行会让 verify 抛 language layout changed，cue 818 实测中招；\n#      而 cue 1080 源行本身就是 RPG，保持纯拉丁合法——绝对式「必须含汉字」是错的判据）+ 序号必须落在本段号段。\n#      废弃 pair 的逐行等长流程：少写一行即整段串号，按序号建字典可把错误局部化。\n#   回归：_calib_tmp_ff14 默认 bi 与其 base.srt 差异 **0**；_calib_wuwa_saming --ja 与最新金标准 base4.srt 差异仅 **1** 处（#2094 Shore），\n#      系上一会话已写入真源的 ショア→Shore 撤规则之传播（该 cue 的 ショア 经与 2093/2098 同句互证实为 ブラックショア/黑海岸），非本次引入。\n#   自检：build --check CHECK OK；_selftest_calib_core PASS 247/FAIL 0；terms-check 38 表 22 处隐患（与改动前同数，新增键 0 命中）；kb-lint 9 处（同数）。\n#   起点排障：本轮开始时仓库并非干净——build --check FAIL、自检 PASS 243/FAIL 4，根因是生成物落后于真源一条已撤销的守岸人规则；\n#      经逐行比对（行数与行尾全同、仅 1 行不同、差异方向为「真源已删该键」）确认安全后才替换，四条 FAIL 随即全清。\n# 2026-11-01 r2 鸣潮日语直播《#鳴潮 引換コード配布》世界観PV / 鎖暝PV 二次校准沉淀（Manmaru，2391 cue，日语 ASR + 微软翻译中文，--ja）：\n#   新增/扩展 23 个 ja 实体，JA_CONTEXT 465→608；--ja 对同片源的自动命中 130→321 处（对撞验证）。\n#   族：锁暝(サめ/サミー/3め→Same酱·萨梅查·东鮫酱·贤者·三梅酱)、漂泊者(表白者/標拍者/表者→看台·流浪者·认罪者·忏悔神父·《死神》·Bleacher·两名代表；ひ/ょ/おちゃん 昵称 22 cue→Hi-chan·孝酱·冰酱·日央酱·Gahi酱)、守岸人(シャーキーパー/シャキ/ケート/ゲート守→鲨鱼守护者·摇晃者·稳妥守料·Keto Keeper·Shore·沙基·守门的人)、残星会(子词直译整条路径→骨折·分叉酸·碎片酸·灭绝罪犯·分裂城·果实果树·苞叶·断乳石·Fract·fractosi)、无音区(温コ/ムオンク/無音句→温暖的女孩·暖核·Onko·muonku·无音区的短语；铁证 cue 954 主播自纠「温というよりムオンク」)、黑海岸(シャワー/シェア/ストック 拆译→黑色淋浴·黑共享·黑股票·黑名单股份·布莱克郡·黑查尔·《黑人》；短形「布莱克谢」靠 ctx 列表顺序保护，长形在 ja.py 字面表先跑)、悲鸣(悲鳴→尖叫/呐喊，日服官网原文即「悲鳴」)、实例(インスタンス→例子/法庭/第N次)、想象与心灵的边界(境界=教会 同音 きょうかい)、岁主(最主→赛兽)、心(シ様→师父)、星炬学院(スタート学園→Start Academy；官方全称「深空联合：星炬学院」)、新联邦(ネオンユニ→霓虹大学·新大学)、黎那汐塔(莉娜西塔·莉娜·西格)、拉海洛(拉哈色)、隧者(外骨骼行者/游侠——只登记在 bi 行故 --ja 不生效)、阿布(木贼)、英白拉多(叶轮)、阿列夫一(Aleph 1·阿勒夫 1·Alf 1)、爱弥斯(Enimes)、达妮娅(达尼亚酱：裸「达尼亚」咬「达斯维达尼亚」只收长形)、弗洛洛(弗洛拉·Probo：错形不带「大人」，否则机械替换吞敬称)、陆老师(绿小姐·龙九老师·琉久·Deriku博士)、章鱼(ダコ→警察·达科·奥科·多子)、时雨(しぐれ→时车)、世界观PV(世界设定·设定世界·世界虚拟)、实机预告(実践トレーラー→实用预告片)、纯白之塔(纯白塔·纯白色的塔)、阿布拉克萨斯(Abraxas)、Manmaru(こんまる/ままる→金丸·真丸)。\n#   两条硬教训：① 中文行**不能写假名**——首中文行一旦含假名会被 _split_cue_text 判成参考行，该 cue 再也定位不到中文行，verify 的 language layout 断言直接失败（故主播名取罗马字 Manmaru）；② 同一 canonical 的 variants/ctx 按 modes 分行登记，**只在 bi/react 行登记过的形，--ja 一律不产出**（本次 隧者/新联邦/星炬学院/阿布/岁主 等都属此类漏校）。\n#   存疑未落地（保留原样）：テス/TES、調石、大姫、黒岩·母石·菩石、精霊園、オクコン·モニュモニュ、ダークスシデス、跨 cue 截断的 サめ/フラクト/ブラック 残句。\n#   自检：build --check CHECK OK；_selftest_calib_core PASS 247/FAIL 0；terms-check JA_* 0 隐患；成品 verify src→final：timestamp/reference diffs 0、358+ cue 中文改动、CRLF/无 BOM/行数 11923 全同。\n# 2026-11-01 最终幻想14（FFXIV）8.0「银海之天舟」预告片 reaction（642 cue，英原声+谷翻，CRLF 无 BOM）：新增 --ff14 模式（FF14_TERMS + FF14_CONTEXT，落 data/misc.py）。\n#   立表理由：工具箱此前无任何 FF14 资产，实测 --react 命中 1、--bi 命中 1 且唯一命中是学习库曲名键把「他曾珍爱的一切」改成"爱过"；--bi 还会把 EVA 语境「残酷天使/使徒/噩梦」按鸣潮方舟键改坏 5 处 ⇒ **FF14/EVA 片一律用 --ff14，不要用 --bi**。\n#   官方口径（国服 8.0 专题站+官博+更新笔记）：Evercold＝银海之天舟（媒体《白银的探求者》是日服副标题直译，不采）；Dawntrail＝金曦之遗辉（《晓月之终途》是 6.0 Endwalker）；the traveler＝巡天者；airship＝飞空艇；dungeon＝迷宫；Reaper＝钐镰客；Collector Edition＝典藏版；Alliance Raid＝大型任务（「联盟讨伐战」非官方）；Letter from the Producer＝制作人来信；Limit Break＝极限技；Hamuzu＝滨涡正志 Hamauzu（FF13 作曲，**不是钢琴演奏者**，演奏者为 Aki Kuroda）；Vajaller Odin＝瓦尔哈拉奥丁（8.0 典藏版坐骑，其骑乘 BGM 即 FF13《閃光》＝Blinded by Light）。\n#   裸键戒律：至冷/极冷/常冷、黎明/足迹、飞艇、地牢、收割者、珍藏版、旅行者、福音派、光之战、现场信件、极限爆发 **全是正常中文词**（"福音派"是基督教派别、"旅行者"是《原神》主角），一律走 FF14_CONTEXT 英文锚定；FF14_TERMS 只留瓦贾勒/埃斯蒂尼亚/哈穆祖/奥尔西亚/依西恩等无意义音译串。\n#   CONTEXT 表按列表顺序执行（非长键降序），同一锚下长的 wrong 必须写前面，否则「黎明」会把「黎明之路」咬成「金曦之遗辉之路」。\n#   --fix-en 生效范围由 `mode == "bi"` 扩为 `mode in ("bi", "ff14")`（双语版式才能改参考行）。\n#   英文行侧沉淀 73 键进 EN_LINE_TERM_FIXES：专名 25（Ever Cold/Dawn Trail/Fantasy 14/Aorsia/estinia/Vunder/Misatoan/Rayanami/Ry…）+ 相邻同词重复 34 + 行尾组合 14。\n#   ⚠ 重复清理键**必须两侧都带空格**：_replace_report 是纯 str.replace 无词边界，裸键「 of of」会把「kind of off」咬成「kind offf」、「 and and」咬「and android」、「 is is」咬「this is」（本片 22 处）；两侧补空格后要求前后皆空白，跨 19 个既有双语片 699 处命中、token 变形 0。代价是行尾/句末重复够不着，那种按片走上下文组合键。\n#   ⚠ _rejoin_known 会把断词拼成**保留原大小写的驼峰形**（Ever Cold→EverCold），故原形键匹配不上，须同收驼峰形（同 2026-10-05 YangYang→Yangyang 先例）。\n#   自检：terms-check 无二次命中；build --check OK；_selftest_calib_core 模式覆盖由 19 补到 21（含漏同步的 pbz）。\n# 2026-10-31 明日方舟 × 韵律源点（Arcaea）联动 reaction（DREAM COLLAB!，266 cue，英原声+谷翻，--ak）：二次校准沉淀 韵律源点/音弧/红(Kou)/缇缇/梨诺/凯尔希·思衡托/归溟幽灵鲨/重启锚点/定向寻访/Operation Dawnseeker/Operation Basepoint/Operation Blade/Operation Pyrite/All hail Savior!/ManiFesto:/冲破穹顶；官方依据 Arcaea 2026-02-13 中文名、PRTS/萌娘百科/塞壬唱片；ENTITIES +32、AK_TERMS +30、AK_CONTEXT +39；build --check/terms-check/kb-lint/selftest 通过。\n# 2026-10-30 r2 官方名复核（同片源，8126 cue）：以 3.5 官方区域/角色名为准，逐句核查名词与漏译，改 58 cue。\n#   纠正 r1 误判：Huashu Academy=华胥院（非胡氏塾）、Sky works=天工部（非天工坊）、Hanami/Honami City=穗波市（非韩美市）、Ashinohara=苇原（ASR 拆成 Ash in ohara，误译「阿什」）、Eastern Xuan Peaks=玄幽东岳、Western Fang Peaks=方擎西峰、Miko of Flaming Sakura=灼樱巫女；另修 Scar=伤痕、Warden=巡守、玄方之地→玄方地界。\n#   规则：BILINGUAL_TERMS 收 华胥院 三长键 + 玄方之地；CONTEXT_MAP 收 天工部/苇原/穗波市/方擎西峰/玄幽东岳/灼樱巫女/巡守/玄方城(Shang fang Hold)/伤痕 九条英文锚定。\n#   自检：terms-check 0 新增；build --check OK；6 片回归 5 片逐字节一致、本片仅 28 行目标变化；verify OK、length 0。\n# 2026-10-30 鸣潮 3.5 主线 reaction：《WuWa 3.5 Story Reaction | Yangyang is so sweet!》（8126 cue，英语原声+谷翻，CRLF 无 BOM，bi）。\n#   逐条通读 16 段全量复核（含一轮成品通检），成品中文改动 6896 cue；verify 时间轴/参考行 0 差异。\n#   沉淀：CONTEXT_MAP 收 Midnight Rangers→月见夜→夜归（跨游戏回滚）、Yang yang/Yap Yap→杨阳/杨洋/杨莹/杨宇→秧秧、Sui Sui→隋岁/隋河→穗穗、Lucilla→陆·赫斯·伊拉回滚、Huashu→胡阿什星炬学院回滚；BILINGUAL_TERMS 收 胡阿什/胡阿克斯/胡灰乌学院→胡氏塾。\n#   自检：terms-check 无新增；build --check OK；6 片回归仅本片目标行变化；verify OK、length 0 超限。\n# 2026-10-30 韩语直播二次校准（r2）：同片源，r1→r2 改 238 cue，累计 829；官方名纠正 小红帽/红莲：暗影/阿妮斯/砂金/流萤/符玄/白露/杰帕德/灵砂/缇宝/万敌/遐蝶/风堇/大黑塔/桃金娘/北部玄驹。\n#   脚本新增：ENTITIES +44（ko，跨游戏官方名与高频术语）、KO_CONTEXT +89；ENTITIES 816、KO_CONTEXT 1182；섭종(?!사) 防寺庙误伤。\n#   自检：build --check OK；selftest PASS 241/0；verify 0 差异；length 0；终版复跑 --ko 0。\nn# 2026-10-30 韩语直播校准：《샘웨 다시보기 26.10.28 이환 1.5 공식방송 & 서브컬쳐 서포터 수명 통계내기》（8194 cue，韩语原声+谷翻，CRLF 无 BOM，--ko）。\n#   官方依据：异环 App Store 简介/17173/ali213 1.5 通稿/百度百科「鉴定师」/ntegame（海特洛市、克莱门学院、鉴定师、异象、异能、曳尔沐、EXE、娜娜莉、方斯、优雅的腐败者）。\n#   术语层 254 cue + 关键句 405 cue（612 cue 改动）：异环 1.5 官方前瞻段逐句精修；补 砂金/藿藿/阮·梅/花火/耀嘉音/柚叶/露西/北部玄驹/符玄/白露/流萤/缇宝 等跨游戏角色名。\n#   脚本新增：ENTITIES 追加 24 个 ko 实体（异环/跨游戏），全部韩语行锚定；KO_CONTEXT 1017→1090。\n#   自检：build --check OK；calib_core selftest PASS 241/0；verify 0 差异；length 0 超限；终版复跑 --ko 0 改动。\n# 2026-10-30 三校（沿用 10-28 成品）：《INSANE LORE DROPS?!?!!!! Transcendo REACTION | Wuthering Waves》（737 cue，英语原声+谷翻，bi）。\n#   以 10-28 三轮成品 r3 为基线全量复核 737 cue，套用 10-30 新沉淀并修 ASR 误听；成品 717 处中文改动。\n#   修复：Somnoire 系 5 处→心之集域（#496/502/516/518/712）、Tacetite→黑石（#256）、Shorty Bear 的蝴蝶→守岸人的蝴蝶（#400）。\n#   沉淀：CONTEXT_MAP 收 Shorty Bear→小熊→守岸人、斜晶石/斜斜晶石→黑石（长键先行）。\n#   自检：terms-check 无新增；core selftest 241/0；build --check OK；本片基线 117→119 仅新增两处目标行。\n# 2026-10-30 二校 + 新增 --pbz：《[Hellwalker] Phantom Blade Zero!!! pt2》（3761 cue，英语原声+谷翻，CRLF 无 BOM，--pbz）。\n#   官方依据：《影之刃零》官方中文（灵游坊）；魂/左殇/魔渊/虚空/圣母娘娘；甄子丹饰魔渊；醉剑为官方武器名。\n#   二校：逐句复核 3761 cue，修正 27 处；Wooa=武侠（5 处，原 bi 表误映射鸣潮）、posture/stagger→架势（3 处）、漏译 restoring Destiny、Nikki→《妮姬》、drink the house→喝光全场、sever→斩断、Aya→阿雅。\n#   脚本新增：--pbz 独立模式（PBZ_TERMS + PBZ_CONTEXT + PBZ_MISSING_CHECK）；ENTITIES 补影之刃零/魂/左殇/地狱行者/杀气/架势/血肉雕刻师/血肉莉莉/魔渊/甄子丹/彼岸花/天命/组织/香囊/回声/影守卫。\n#   自检：terms-check 0；build --check OK；bi 回归 0 差异；verify OK、length 0 超限。\n# 2026-10-30 二校 + 术语沉淀：《Jadealy REACTS … TRANSCENDO》（674 cue，英语原声+谷翻，detect=bi）。\n#   官方依据：《鸣潮》世界观 PV「超验 TRANSCENDO」官中台词（守岸人「一切改变的开始」）、官方译名对照（心之集域=Somnoire / 黑石=Tacetite / 陆·赫斯 LUUK HERSSEN）。\n#   文字修复：官方台词回写 4 处、过译收紧 2 处、官方全名补 4 处；名词漏校 0、漏译 0；verify OK、length 0 超限。\n#   脚本修复：Somnoire/Somnir→心之集域（原误作索诺拉）、Cartilla→卡提希娅（原误作坎特蕾拉）、学习库裸键 管家/管理者→州监 否决并改 Intendant 锚定。\n#   脚本新增：Tacetite→黑石、White Tower→纯白之塔、overseer→会监、tet marks→声痕、tacet discourse→残象、赞妮 ASR 变体；ENTITIES 补 黑石/纯白之塔/会监、心之集域 en 补 Somnoire。\n#   自检：terms-check 0；core selftest 全过；build --check OK；4 片回归仅目标行变化。\n# 2026-10-28 二校 + 术语沉淀：《INSANE LORE DROPS?!?!!!! Transcendo REACTION | Wuthering Waves》（737 cue，CRLF 无 BOM，英语原声+谷翻，detect=bi）。\n#   官方依据：《鸣潮》3.8 世界观 PV「超验 TRANSCENDO」官中台词；瑝珑岁主「角」/梦州「心月狐」/泰缇斯系统/索诺拉/黎那汐塔/无归的谬误。\n#   修复：裸键「塔塞特」把 tacet mark 咬成「残象标记」，改为「塔塞特标记→声痕」（本片 #73；全库仅 1 个片源受影响，回归只差该 cue）。\n#   沉淀：BILINGUAL_TERMS 收 索姆诺尔→索诺拉、岸守者/守岸人者→守岸人、巴拉纳夫拉/巴拉诺尔瓦/贝拉纳弗拉→蛇菰、克里斯托福罗→克里斯托弗、克罗诺迪安/theodians/cronodian→鸣式、Slayer 3/Solaris 3→索拉里斯-3、Hangla→瑝珑；CONTEXT_MAP 收 定论→鸣式、洛娃→弗洛洛、雷纳→黎那汐塔、泰图斯→泰缇斯（参考行锚定）。\n#   自检：terms-check 0；build --check OK；core selftest FAIL 0；本片回归仅 #73 变化；verify OK、length 0 超限。\n# 2026-10-28 二次校准 + 术语沉淀：《[명조] 퍼니싱X명조 연관성 … 세계관 PV TRANSCENDO 같이보기》（129 cue，韩语原声+谷翻，CRLF 无 BOM，--ko）。\n#   官方依据：《鸣潮》世界观 PV「超验 TRANSCENDO」（官方微博 2026-10-24，副标题「闭环重启，潮声再循」）＋ 阿布拉克萨斯/守岸人/漂泊者/观测者/时间修正。\n#   修复：KO_CONTEXT 裸键「별자리→星座→心」误伤「용의 별자리（龙之星座）」，改负向断言 + 专用前置规则。\n#   新增：KO_TERMS 阿布拉萨斯/阿布拉萨→阿布拉克萨斯、假祖梅→假铃芽；KO_CONTEXT 관측자→观测者、파수인→守卫、투입시간→投入时间、공식에서→官方那里、아부한테→问阿布、영화제→电影节。\n#   自检：本片 --ko 基线 6→17 cue；terms-check 0；verify OK；length 0 超限。\n# 2026-10-28 二校 + 术语沉淀（字幕校准_TRANSCENDO_JA）：《[鳴潮] 同時視聴 … 世界観PV TRANSCENDO》（1483 cue，日语原声+谷翻，--ja）。\n#   官方依据：锁暝 PV《契阔》官方台词/角色档案；世界观 PV《超验TRANSCENDO》；利维亚坦=黎那汐塔海之鸣式；纯白之塔=鸣式；蛇菰=残星会女会监；九契/谛天鉴/禁锁十契。\n#   沉淀：JA_TERMS 收 利维亚塔→利维亚坦、名長/名长/明长/七永→鸣潮、利纳西塔/利纳希塔/莉纳西塔→黎那汐塔、索拉里斯星舞台→索拉逐星舞台、阿布拉克苏斯/哈布拉克斯→阿布拉克萨斯、燕雅→秧秧、尤诺奇→尤诺、寄婚→契阔、白根子千燕→白猫酱、贝壳硬币→贝币；\n#   JA_CONTEXT 收 黒ゲ→库洛游戏、センク→战区、PV→光伏、ネオユニオン→新联邦、残像→残象、フラクトシレス→残星会、白い塔→纯白之塔、アールト→秋水、ショキーパー→守岸人、ひょうはくしゃ→漂泊者、共鳴者→共鸣腔。\n#   自检：terms-check 0；build --check OK；verify OK；length 不新增超宽。\n# 2026-10-28 二校 + 术语沉淀：《ALL BANGERS | Solaris Starry Stage Season 2 — Wuthering Waves Fan Creation Special Program REACTION》（774 cue，CRLF 无 BOM，英语原声+谷翻，detect=bi）。\n#   官方依据：B站官方节目 BV1DzpG6CEEH 节目单、官方角色名（漂泊者/露帕/千咲/赞妮/尤诺/珂莱塔/洛瑟菈/达妮娅/莫宁/绯雪/奥古斯塔/布兰特/椿/隧者）、\n#   《罗伊冰原的小小救世主》原作梗概（爱弥斯/雪绒海豹/渐湖）+ 视频抽帧目视（Startorch Kindergarten、Battle of The Mascot、罗伊冰原片尾 credit）。\n#   二校修正 10 处：#225 一个视频、#284 保留曲名 Camellia、#304 所有同人、#314 Dango 句、#348 做白日梦、#569 精简的短片、\n#   #572 摄像（Caravan=Cameraman）、#626 FUS!ON《Torch》（Fusion tour=Torch）、#667 就是那一个、#706 星炬幼儿园（官方名）。\n#   沉淀：BILINGUAL_TERMS 收 9 键（皇家霜地的救世主/超级环球师/卢瓦法/游侠踢/流浪者队/Lufa/Loofa/Loofa\'s/Super Looper）；\n#   CONTEXT_MAP 收 23 条参考行锚定（Solar Stage→索拉逐星舞台、Becoming taboo→渐成禁忌、Savior from Royal Frostland→罗伊冰原、\n#   the new world live tour→「致予新世界」巡演、Looping June→Loop in June、Looper/Loofa/Lupo/Lupus world→露帕、Carlotta→珂莱塔、\n#   Brent→布兰特、Daniela the teacher→达妮娅（窄锚）、Mori→莫宁、Camellia→椿、Strider→隧者、Yuno→优诺、Rovers→漂泊者、Denia Kindergarten→星炬幼儿园）。\n#   自检：terms-check 0；kb-lint 无新增；build --check OK；core selftest PASS；源片 dry-run 符合预期；成品 --bi 幂等仅剩 seal 2 处已知误报。\n# 2026-10-25 r3 精校（同一 OST 世界杯片源，6199 cue，wwoc）：\n#   官方名：Ether Gazer/Aether Gazer→深空之眼、Red Hood→小红帽、Archeland→阿彻兰、\n#   Persona→女神异闻录、Billie Eilish→比莉·艾利什、Adele→阿黛尔、Blue Rose→BLUE ROSE、\n#   少女山→少女前线、Sdorica/Sudorica→万象物语、Everool→永恒灵魂、Hez→Heize。\n#   沉淀：WWOC_TERMS 收安全英文长键；WWOC_CONTEXT 收 Persona/Adele/Hez/Red Hood/少女山。\n#   自检：terms-check 0；core selftest PASS；build --check OK；r3 成品 --wwoc 幂等。\n# 2026-10-25 二校 + 术语沉淀：《반타쿠 버튜버의 서브컬쳐 게임 OST 월드컵 128강!!》（6199 cue，\n#   CRLF 无 BOM，韩语原声 + 谷翻，detect=bi）；新增 --wwoc 的 WWOC_CONTEXT 语境槽。\n#   官方中文依据（2026-10-25 检索）：重返未来：1999/鸣潮/边狱公司/原神/赛马娘/NIKKE/蔚蓝档案；\n#   官方名本地化：Alice Fiction→漂眇群像、Silver and Blood→银与血、Lost Sword→失落之剑、\n#   Eversoul→永恒灵魂、World Flipper→弹射世界、Starseed: Asnia Trigger→星链计划：未来少女、\n#   Red: Pride of Eden→红色：伊甸园的骄傲、Persona 5: The Phantom X→女神异闻录：夜幕魅影、\n#   La vaguelette→轻涟、Before Dawn→拂晓之前、Crusaders Quest→克鲁赛德战记。\n#   二校修正 25 处：#5598 赛马娘、#1505 克鲁赛德战记、#3021 夜幕魅影、#4989 轻涟、\n#   #85/#6035 红色：伊甸园的骄傲、#1794/#1795/#3569-3571 星链计划：未来少女、\n#   #2447/#2498/#2499 银与血、#1491/#1526/#1527 漂眇群像、#4770 弹射世界、#6149 失落之剑、\n#   #804 永恒灵魂、#2404/#2551/#2571/#3178/#4134 英文漏译。\n#   沉淀：WWOC_TERMS 收官方英文名/安全中文错形；新建 WWOC_CONTEXT（十字军/家具/反向/\n#   德州/点图片/Star Seed/Red 等短词或通用词全部参考行锚定，禁止裸键）。\n#   自检：core selftest / terms-check / kb-lint / 构建 --check / --wwoc 真片 dry-run。\n# 2026-10-25 二校 + 术语沉淀：《THESE ARKNIGHTS CN 7.5 ANNIVERSARY OPERATORS ARE UNREAL》（776 cue，\n#   CRLF 无 BOM，英语原声 + 谷歌翻译，detect=bi；kukkikaze 的 CN 7.5 周年感谢庆典 reaction）。\n#   官方中文依据（2026-10-24 检索）：塔露拉/冻河/国度/奥尔佳/镜匠/行铃；将雪投火、\n#   卫戍协议「规程·序列I」、危机合约#6「弹雨作战」、沉沦者的黑流树海·内容拓展II、梦城堡、墨菲斯。\n#   二校修正：184 将雪投火、185/186 行铃/镜匠、205/206 ExtPV 断句、325 单位、361 UI、\n#   447 沉沦者的黑流树海、555 梦城堡、719 新内容。\n#   沉淀：AK_TERMS 收 动合/动核/冻和/冻核→冻河、塔罗拉/优斯塔露拉→塔露拉、\n#   中间寻访/中间干员/中间市场/中间甄选→中坚…、修度伤害→灼燃损伤；\n#   AK_CONTEXT 收 Texas out→缄默德克萨斯、CNY banner→国服卡池、global race/range→全图…、\n#   annihilation→剿灭、Stronghold→据点、ending five→第五结局、foul beast→污秽兽；\n#   ⚠ 移除裸键 XP/RA/CC（EXP/SSHELLEOPERATE/GUCCIGUCCI 拆词误伤），改为参考行 \\bXP\\b/\\bRA\\b/\\bcc\\b 锚定。\n#   ENTITIES 补 6 名新干员 + 6 个活动/系统名。\n#   自检：py_compile OK；terms-check AK_TERMS/AK_CONTEXT 无二次命中；本片 --ak dry-run 无拆词；core selftest 全过。\n# 2026-10-25 二校 + 术语沉淀：《4.0 Characters LEAKED | New Federation Teased | Biggest Lore Drop In Wuwa History!》（474 cue，\n#   CRLF 无 BOM，英语原声 + 谷歌翻译，detect=bi；Gacha Smack 反应 4.0 新联邦剧情预告）。\n#   官方中文依据：新联邦、星炬学院、洛瑟菈（Lucilla）、陆·赫斯（Luuk Herssen）、莫宁（Mornye）、\n#   爱弥斯（Aemeath）、伊冯（Yvonne）、阿布拉克萨斯（Abraxas）、泰缇斯系统、无归的谬误、\n#   索诺拉（Sonoro Sphere）、角（Jue）、残星会（Fractsidus）、守岸人、漂泊者、声痕。\n#   r3 修正：Ichor→神血（Ichor）（无官方中文，保留原词+意译）、BOSS→首领、\n#   Fate/stay night→命运之夜、Re:Zero→Re:从零开始的异世界生活/帕克、#352 mother→车（画面确认）；\n#   Overthrown 无官方中文，保留英文。\n#   沉淀：BILINGUAL_TERMS 收 茶系统/茶叶系统/Tea system、Luke Herson/卢克·赫尔森、Ivonne/Ivon、\n#   Fraidus/Fraid/Fractus/弗拉杜斯、Sonaro/Sonoro 球体；CONTEXT_MAP 收 Sonoro/Fallacy/tacit/Jer/Jouer/2A/\n#   Mour/Mou/Abrais/A brais/Arais/A Braxis/Amth/Amoth/Ameth/New Federation/Academy/Shorekeeper/Shortke/Chang Lee；\n#   ENTITIES 新增 新联邦/星炬学院/索诺拉/无归的谬误/阿布拉克萨斯/莉莉/长离/伊冯，补 陆·赫斯/莫宁/角/\n#   守岸人/残星会/爱弥斯；Ichor/Overthrown 仅登记知识不替换。\n#   ⚠ 低置信：Ichor、Overthrown、Chang Lee→长离、Ameth→爱弥斯（按胸口心形核心）、mother ASR 不明。\n#   自检：py_compile OK；terms-check BILINGUAL_TERMS 无二次命中；kb-lint 通过；构建 --check OK；\n#   原始源回归与成品 verify/length 见 _calib_tmp 报告。\n# 2026-10-24 二校 + 术语沉淀：《Time for PEAK ... To The New World Concert》（3541 cue，\n#   CRLF 无 BOM，英语原声 + 谷歌翻译，detect=bi；Yena 首次观看《鸣潮》「致予新世界」演唱会）。\n#   官方中文依据（2026-10-24 检索）：RUNNING FOR YOUR LIFE=《无所遁藏》（露帕主题曲，Grabbitz）；\n#   Unwritten in the Stars=《若能触及群星》（莫宁角色曲）；Mourn/Mor=莫宁 Mornye；\n#   Chiaona/Chiaakona/Chakona=Ciaccona=夏空；Light=《L!!!!ght》（西格莉卡）；\n#   Dawnbreaker 官方连写、Deadline Disco=《极限迪斯科》、Waking of a World 无官方中文名。\n#   r2 修正 28 处：为你的/为我的生命奔跑→无所遁藏、Unwritten→若能触及群星、\n#   Mourn→莫宁、Chiaona→夏空、Light→L!!!!ght、Dawn Breaker→Dawnbreaker、\n#   Deadline Disco→极限迪斯科、世界觉醒→Waking of a World、远航星→远航星的告别。\n#   沉淀：BILINGUAL_TERMS 收上述书名号/专名安全键（不做通用词裸键）；\n#   CONTEXT_MAP 用参考行 \x08Mourn\x08 锚定《Mourn》/哀悼歌/Mor 的歌→莫宁；\n#   _MUSIC_WW 补《拉海洛之心》《小小奇迹》《远航星的告别》；\n#   ENTITIES 夏空 variants 补 Chiaona/Chiaakona/Chakona，莫宁 variants 补 Mourn。\n#   ⚠ 低置信保留原文：Chillan、Gia、Nami Pon、QB、Hiroy（#3483 纯拉丁跨 cue 残片）、\n#   To the Name the Smarter、Salvation、God Games、Cruel Games。\n#   自检：py_compile OK；terms-check BILINGUAL_TERMS 无二次命中（CONTEXT_MAP 仅 9 处既有提示）；\n#   原始源 dry-run 107 处，新增规则命中《世界觉醒》/Mourn/Chiaona/Chiaakona/Dawn Breaker 等预期 cue。\n# 2026-10-24 二校 + 术语沉淀：《I went to the Wuthering Waves concert alone》（578 cue，\n#   CRLF 无 BOM，英语原声 + 谷歌翻译，detect=bi；zKodla 的新加坡《致予新世界》音乐会 vlog）。\n#   官方中文依据（2026-10-24 检索）：巡演官方名《致予新世界》（To the New World），\n#   新加坡站 2026-09-26 Esplanade Theatre=滨海艺术中心剧院；安可 Encore、露帕 Lupa、\n#   百胜站 Bras Basah（新加坡地铁环线 CC2）。\n#   二校修正：#535 西班牙戏剧领域->滨海艺术中心剧院；#510 通往新的->致予新（跨 cue 拼成官方巡演名）；\n#   #247/248 去我家看->在我家见到什么样的人；#282 直接去->径直走向我；\n#   #329/330 感觉不到/结束->感受不到/尽头；#425 Connor 我帮你洗鞋->Kai 我看你的直播\n#   （同场景 #392 "Hey, Ka, I watch your streams" 的 ASR 推断）。\n#   沉淀：BILINGUAL_TERMS 收 Weathering Waves/Wave、浇水波浪、水浪经历、安科尔、Ankor、Anoro、\n#   卢帕、Zikatla、铜巴萨站、西班牙戏剧领域；CONTEXT_MAP 收参考行 Ankor/Anoro/Anchor 锚定\n#   锚点/锚->安可、Bras Basah/brass basa 铜巴萨站->百胜站。裸键「水浪/锚点/锚」不入扁平表。\n#   ⚠ 低置信保留原文：#63（ASR 乱码 gini）、#96 Daniel、#492 Shower roast、#522 asteroid、\n#   #525 willies、#575 Sin（官方 3.7 角色展示名为「心」，但此处指代无法确证）。\n# 2026-10-24 二校 + 术语沉淀：《TINY BUT MIGHTY｜Suoming Wuthering Waves Resonator & Combat\n#   Showcase REACTION》（165 cue，英语原声 + 谷歌翻译，bi）。官方依据：TapTap《鸣潮》共鸣者\n#   「锁暝」PV | 契阔 CV 表（2026-10-20：锁暝/蛇菰/九契）、3.7 版本说明、百度百科「锁暝」。\n#   核心修正：Balanar/Belenor=Balanophora=蛇菰（非「巴拉纳福」）；PV 中文名「契阔」；\n#   官方台词「此道，孤身难行，所以......且再陪我多走一程吧。」；She\'s killed sensible→她杀过岁主。\n#   沉淀：BILINGUAL_TERMS 收 Balanar/Belenor/Balanophora/巴拉纳尔/贝勒诺尔/斯瓦米总监/斯瓦米州监，\n#   并修正 Bal an oph ora→蛇菰；CONTEXT_MAP 收暖化/沈/循环中断/崩溃六倍/金属遮阳篷/督导挥棒/\n#   孤独的胜利/按比例/缓解/她杀了理智的人/明白了，游戏；ENTITIES 新增「蛇菰」bi 实体。\n#   ⚠ 低置信保留原文：#23 Ruuba（无官方名）、#81 盲眼守望者（直译）、#87 shut up/show up、\n#   #69-72 strong enough 断句（官方中文未公开）。\n# 2026-10-24 二校：《Jadealy Thinks These Suoming Trailers Deserve a Separate Quest》\n#   （293 cue，英语原声 + 谷歌翻译，bi）。官方依据：TapTap「锁暝」PV｜契阔 CV 表、\n#   3.7 版本说明、萌娘百科「残星会」、官方 PV 台词「此道，孤身难行，所以……且再陪我多走一程吧。」\n#   二校修正（r1 212 处 → r2 214 处）：#50/#55/#127 巴拉纳福→**蛇菰**\n#   （An offer/an aphora/Offer a crawl = Balanophora 的 ASR 形，非 Balanafor）；\n#   #213/214、#241/242 按官方 PV 台词统一为「且再陪我／多走一程吧」。\n#   沉淀：CONTEXT_MAP 收 An offer/an aphora/Offer a crawl→蛇菰、Fraxus overseer→残星会会监、\n#   the evil Yasma→恶瘴、Metal canopy full unleash→铁伞如盖、Seal evil reign/rain→封印邪恶的统治；\n#   BILINGUAL_TERMS 收弗拉克萨斯→残星会、在登登锁暝方面/意图锁暝→州监锁暝；\n#   ENTITIES 蛇菰 variants 补 an aphora。\n#   ⚠ 低置信保留：Montiny（未确证 Mortefi/莫特斐）、Thundering peace（无官中）、\n#   Keep swimming（无官方台词）、comrad（ASR 不可辨）、#119 >> A（纯标记行）。\n# 2026-10-23 校准模块优化（语言定位 + subfix 加固）：\n#   · process/verify/extract/compare/subfix 改为按字符集识别中文行/参考行，\n#     兼容「英文在上、中文在下」的双语片源；此前固定取首文本行，会把英文\n#     参考行当成中文内容改写（实测 raRR0DIU65s #303）。\n#   · --endo 只改中文行，不再污染英文参考行；AI 参考行保护回归测试同步更新。\n#   · subfix 拒绝空 new 与纯标记行覆盖，新增缺失 cue 检测与 --strict 门禁；\n#     输出覆盖源文件时自动写 .bak 备份。\n# 2026-10-22 二次校准 + 脚本订正：《Gacha Games Have A Villain Problem》（1261 cue，\n#   CRLF 无 BOM，英语原声 + 谷歌翻译，detect=bi）。\n#   二校漏校/错名订正（官方中文依据，2026-10-22 检索）：\n#   · Lee Heng / Lee = 《边狱公司》第八章角色 **雷横**（非「李恒/李」；原片 ASR 拆写）。\n#   · Axia 不是角色名：#858 "He had Axia and your sinners" = "had it out with you and\n#     your sinners"；#898 "Ricardo and Axia" 结合前文 Ahab 语境判为 **Ahab/亚哈**。\n#   · 官方名：路易·圭亚贝伦（Louis Guiabern，ASR Luis Guayabero）、来古士（Lygus，\n#     ASR Logos）、翁法罗斯（Amphoreus，ASR Am Farious/Amforius）、博识尊（Nous）、\n#     冥火大公（Duke Inferno）、幻胧（Phantylia，ASR Fontaine/Fontainlia）、亚哈、\n#     里卡多、黄泉（Acheron，谷翻「阿刻隆」）。\n#   脚本订正（本片基线 report 暴露的误伤）：\n#   · 裸键 Knights->明日方舟 误伤 Batman: Arkham Knights（#61）→ 加负向后顾。\n#   · conduct->指挥 误伤 conducted an online survey（#238）→ survey/research 语境回滚。\n#   · Angel->安吉尔 误伤频道名 50/50 Angel（#66）→ 参考行 50/50 Angel 回滚。\n#   · 项目 canonical「边狱巴士」订正为官方名 **《边狱公司》**，ENTITIES/ENDFIELD_BI_TERMS 同步。\n#   沉淀：ENTITIES 新增 边狱公司/雷横/亚哈/里卡多/来古士/翁法罗斯/博识尊/冥火大公/幻胧/\n#     黄泉/路易·圭亚贝伦/金属脸/修尔克/丹邦/菲奥伦/莱恩/莫纳德/机神兵；BILINGUAL_TERMS\n#     收 方丹利亚/公爵的舞会地狱/绝对的身体/掠夺者领主/阿姆·法瑞厄斯/阿刻隆 等本片错形。\n#   ⚠ 低置信保留原文：Mirth（#1086 按语境推为 worth，已改「值了」，存疑）、\n#     Magica Bell（#87 无法确证）、Mayasabau（#237 论文作者）、we\'re big / simple time /\n#     love band / evil something swim（源英文 ASR 乱码）。\n# 2026-10-22 二校 + 术语沉淀：《MUSICIAN DISCOVERS Wuthering Waves\' INSANE OST!》\n#   （490 cue，CRLF 无 BOM，英语原声 + 谷歌翻译，detect=bi；首校 296 条整行重写、\n#   净 295 处；二校 2 处专名订正）。\n#   官方中文依据（2026-10-22 检索：B站鸣潮先约电台 / 萌娘百科 / Genius / 百度百科）：\n#   · Against the Tide = 《逆潮》（EP2.4 卡提希娅角色曲；Forts 演唱，\n#     Obadiah Brown-Beach 词曲/编曲/吉他，Hexany Audio 混音母带）。\n#   · Ode to Hsin and Moon = 《心月辞·长相望》（EP3.7 心/心月狐；苏诗丁演唱，\n#     金大洲制作/作曲；英文版 Endless Yearning）。\n#   · One More Wish = 《愿》（EP3.3 绯雪；Miku Nakamura 曲，雷雨心中文演唱）。\n#   · Eisodus = 《定玄》（3.5 玄方区域主题曲；黄霄雲演唱，杨秉音作曲，申名利作词）。\n#   二校订正：#113「奥巴代亚·布朗」→ Obadiah Brown-Beach（官方 credit 全名）；\n#     #156「Persona音乐」→《女神异闻录》音乐（首校把谷翻已正确的译名回退成英文，已恢复）。\n#   沉淀：BILINGUAL_TERMS/REACT_TERMS 收 Obadiah 变体与 Persona音乐 组合键；\n#     ENTITIES 登记「心月辞·长相望」「Forts」「Obadiah Brown-Beach」；_MUSIC_WW 补「定玄（Eisodus）」。\n#   ⚠ 低置信保留原文：Koshka（疑为上传频道名）、Gosha（疑为人名）、Route/Two（观众名）、\n#     Lyn/Jamie（艺人名）——公开资料无法确证，按戒律不动。\n#   学习库：否决 `bi|融合 -> 热熔`（通用词裸键；本片 #355「genre incorporations」被误改，\n#     该规则原始样本「modern fusion」本身更像音乐流派融合而非鸣潮热熔）；\n#     备份见工作目录 subtitle_learned_kb.backup-20261022.json。\n# 2026-10-21 术语沉淀：《Our Proxy can\'t be this CUTE! | Arknights: Endfield Operator\n#   Story: Si》（59 cue，CRLF 无 BOM，中英双语；Serenade 译制，走 --endobi）。\n#   新增 1.6「丹青渡」术语：缘缘庄（Eso/Enishi/Manor）、明山秀水、水墨画（非水木茂漫画）、\n#   阿咬（Bitey/shoe umbrella）、巨兽代理人（Proxy）、管理员（Endmin/caretaker）、\n#   干员档案、爆竹、附赠；ENTITIES 登记祀/缘缘庄/阿咬/巨兽代理人。\n#   术语层命中 15 处；跨 cue 断句（Meizan/Su-chan/第二个找工作的人）与整句误译留逐 cue。\n# 2026-10-21 二次校准 + 术语沉淀：《【字幕】Picking BEST Gacha of 2026 Was NOT Easy....en-谷歌翻译.srt》\n#   （1782 cue，CRLF 无 BOM，中英双语；Fobm4ster 年度抽卡评选，走默认 bi）。\n#   首次全量逐 cue 重写 1740 处（谷翻跨 cue 断句 + 英文专名直译）；二校 18 处（见下）。\n#   关键订正（官方中文依据，2026-10-21 检索）：\n#   · NTE = Neverness to Everness = **《无限大》**（Hotta Studio），不是《异环》；\n#     **Ananta = 《异环》**（网易 Naked Rain）。旧 Entity 把 NTE 登记成《异环》，本次修正，\n#     并修复 REACT_TERMS 中 "Ananta->无限大" 的反向错误。\n#   · Imyth/伊米斯 = **爱弥斯**（鸣潮 3.1 五星，2026-02-06 实装）。\n#   · Nod Cry = **挪德卡莱**（原神 Nod-Krai，谷翻「诺德哭吧/点头哭泣」）。\n#   · Thurnodian/Threnodian = **鸣式**（谷翻音译「瑟诺迪人」）。\n#   · 其他补录：Where Winds Meet=燕云十六声、Path to Nowhere=无期迷途、Trickcal=嘟嘟脸恶作剧、\n#     Horizon Walker=地平线行者、Neural Cloud X=云图计划X、Varsapura=雨雾之都、\n#     Mongil: Star Dive=魔御：STAR DIVE、What in Hell is Bad?=地狱有什么不好。\n#   · 级联修复：裸键「呼啸波->鸣潮」会把「呼啸波浪」咬成「鸣潮浪」，补 4 字长键。\n#   沉淀位置：ENTITIES 追加 12 个 Entity（modes=("bi",)），REACT_TERMS 修正 2 键；\n#   终稿 verify OK、length OK（最宽 25.5/32）、幂等复跑 0 改动。\n#   ⚠ 低置信保留原文（无可靠官方中文/无法确证）：Dive、Memento Star、Stellazzura、\n#     Rose Gauntlet、Sigret、Shinku、Chasing Collider Rider、Chasing Light Rider、\n#     Anima、Meressi、Morpheus、Sword Staff、常晓、穆羽、Renova、Dumdoro、Sticks/Six。\n# 2026-10-21 二次校准 + 术语沉淀：《【字幕】Are Arknights & Endfield On The Rise？\n#   .en-谷歌翻译.srt》（473 cue，CRLF 无 BOM，中英双语；kukkikaze 社区讨论片，走 --endobi）。\n#   首次全量逐 cue 重写 462 处（谷翻跨 cue 断句），二校 6 处（#61 Reddit 子版→Reddit、\n#   #66 去重复"开始玩"、#207-208 语序、#333 情绪高涨→动力大增、#451 至少→最起码）。\n#   官方中文依据（2026-10-21 检索）：卫戍协议(Stronghold Protocol)/生息演算(Reclamation\n#   Algorithm)/集成战略(Integrated Strategies)/危机合约(Contingency Contract，2026-06-19\n#   在终末地 1.3 后半段上线)/武陵(1.4「向渊行」新地区)/阿莱克琉斯(1.4 BOSS·千夫长)/鹰角网络。\n#   沉淀 ENDFIELD_BI_TERMS 15 键 + ENDFIELD_BI_CONTEXT 5 条（chibi/word of mouth/Star Rail/\n#   gacha/Reclamation Algorithm 锚定）；术语基线 16→27 处，成品幂等复跑 0 改动；\n#   verify OK、length OK（最宽 23/32）。\n#   ⚠ 待裁决保留原文：NFE(#1/#20/#58，上下文与终末地同指)、KOB(#400)、Thing Rang(#131)、\n#     Dual Channel(#207)——公开资料均无法确证，按低置信戒律不动。\n# 2026-10-20 二次校准（3.7 后日谈《璇心如月寄尘情》reaction，2073 cue）：\n#   官方中文新 NPC=璇情（修正旧沉淀「玄方清/玄方庆」）；补 Swan Ching->璇情 回滚、\n#   玄方守望者/墟心/心 vs 心月狐 等英文锚定规则；详见两表末尾 2026-10-20 注释块。\n# 2026-10-14 二次校准 + 脚本升级：《【字幕】All You Should Know in Arknights Next Update!\n#   .en-谷歌翻译.srt》（132 cue，CRLF 无 BOM，谷翻「中文2行+英文2行」，detect=bi，走 --ak）。\n#   ① process 的 ak 分支改造：旧实现只改每 cue 首中文行、ctx 锚点只取末行英文 →\n#     本片约六成错形落在**第二中文行**（#4 出生、#11 旗帜、#12 卡尔·塞·阿尔特、#30 穆穆、\n#     #87 名次、#101 屏风、#102 旧水井、#103 黄色石头、#110 Sankta爷爷 等）整片漏校；\n#     佐证词落在英文首行时 ctx 失效（#54 potential、#55 specter alter、#72 tiles、\n#     #75 stun counter、#101 tap the screen）。现按"含汉字=中文行"逐行校准**全部**中文行，\n#     锚点=该 cue 全部英文行拼接后统一空白规整——ASR 行尾空格会把跨行词\n#     "gavial alter" 变成双空格致正则漏命中（本片 #56 加维尔 漏校即此因）。英文行一律不动。\n#   ② 官方名二轮回改 + 补录（依据：鹰角官网 2026-05-01 版本公告 ak.hypergryph.com/news/9692、\n#     7周年官网页、2026 夏日嘉年华公告 news/8571、中坚甄选预告 news/0867，及百度百科\n#     珊比/维伊/裂响/信仰搅拌机/伺夜/紫野遥 词条交叉确认）：\n#     "凯尔希异格"→官方全名 **凯尔希·思衡托**（首位医疗·守望者）；穆穆→**缪尔赛思**\n#     （旧目标"缪缪"是昵称非官方，回改）；新增裸键 维伊(Viy)/裂响(克拉克伯恩=Crackborne)/\n#     **珊比**(Thumphy=Thumpy，2026夏活六星本源铁卫，即 #48"下个池要抽"的对象)/\n#     GALLUS²(Gallus)/提丰(泰丰)/归溟幽灵鲨(幽灵祭坛)/缄默德克萨斯(德州祭坛)/\n#     信仰搅拌机(Sankta爷爷=官方英文名 Sankta Miksaparato)/守望者(守望人=Watcher)。\n#   ③ AK_CONTEXT 修笔误 + 新增锚定：\x08benablers?\x08→\x08enablers?\x08（原写法命中不了 "enabler"）；\n#     施法者→术师(caster)/治疗师→**疗养师**(therapist，官方医疗子职业，非"疗愈师")/\n#     红色令牌→采购凭证/证书商店→凭证交易所/kernel→**中坚甄选**(Kernel Locating 官方英文名)/\n#     标准池→标准寻访/life stream→直播(ASR 断词 livestream)/阻力→法术抗性(GALLUS² 天赋)/\n#     明星→一星/限量版与限制→限定/名次→放置/重新部署→再部署/元素伤害→元素损伤/\n#     腐蚀→侵蚀/原始防御者→本源铁卫/战术先锋→战术家/CN服务器→国服/标准的6星→常驻六星/\n#     总共登录→累计登录/医护人员→医疗干员/这些阶段·章节阶段·赛段→关卡。\n#     Savage bride→暴行「又一年秋季」（忒斯特收藏系列官方服饰名，白裙婚礼场景即"新娘"梗出处）。\n#   终稿 101 处中文行改动；verify OK（时间轴/参考行/序号/CRLF/BOM 零变化）；align-audit OK；\n#     逐行 diff 非中文行被改=0；两次独立运行输出逐字节一致（幂等）；bi 模式回归\n#     （gacha_disappointed 28 处）不受影响。\n#   ⚠ 留观待裁决：#47 "enabler" 社区多译"上debuff的辅助/触发器"，暂保留"启动器"；\n#     #130 遥（Haruka，本名紫野遥）官方代号即"遥"，首版正确无需改。\n# 2026-10-14 新增任务：《【字幕】I\'m Disappointed But Not Suprised, This Is Gacha.en-谷歌翻译.srt》\n#   （523 cue，CRLF 无 BOM，中英双语，detect=bi）——蛮啾《蓝色星原：旅谣》(Azur Promilia)\n#   英文版延期杂谈。关键考证：ASR 把 Azur Promilia 误听成 "Azure Striker"（谷翻"蔚蓝突击者"），\n#   官方帖开头 "Dear Starborn" 被连读成 "Diya Starborn"；Starborn=玩家称谓"星临者"；\n#   Manjuu=蛮啾（谷翻"万寿"）；#429 "within waves"=Wuthering Waves 断词（鸣潮）；\n#   抽卡术语 clairvoyance=千里眼（谷翻通灵/预知混出）、banner=卡池（旗帜/横幅）、\n#   subs=字幕（潜艇）、meta 保留英文（元能力/元玩家）。\n#   ⚠ 歧义戒律：本片 "Azur Lane" 参考行既可能是本体碧蓝航线（#152/#172/#192/#479），\n#   也可能是 Azur Promilia 误听（#60/#64/#108），规则无法区分——只走本片侧车，绝不入表。\n#   沉淀 9 个 Entity（蓝色星原/星临者/蛮啾/明日方舟：终末地/千里眼/卡池/meta/字幕/鸣潮补 ctx）。\n#   二次校准（逐句复查名词漏校/漏译）：新增 CONTEXT_MAP 窄锚定 6 条（character 追求品格/那个性格→\n#   角色、multiple tests 检查→测试、simultaneous release 释放→发布、poor showing 这场比赛→这次展示、\n#   discus- discussions 口吃残片清理）+ 侧车 5 条（#197 I→我/#247 启动版→上线待遇/#333 跨cue\n#   "那个/性格"断句兜底/#364 bad 漏译/#416 stagger releases 漏译），终稿 35 cue 净改动，verify OK。\n# 2026-10-12 二次校准（v1.22）：对同片按官方中文/韩服官方资料逐句复查，补\n#   시몰려와/심월여의/형방지계/어저와/어저신가요/직전과의/해형살례 7 裸键 +\n#   세 명 系 8 条锚定（#5279"三个人"正常义明确排除不收）+ 30 条 subfix 侧车\n#   （跨行断句/ASR 幻觉碎片：박근형→내부、중국 병원→중군 병영、우암→우함 等）。\n#   ⚠ 级联残留教训：해형살례의 → [해형살→해영살] → 해영살례의（례의 悬空），\n#   长键 해형살례 必须先于 해형살 命中；修表重跑主校准会覆盖此前 subfix 侧车\n#   改动，定稿流程必须 主校准→侧车→verify 一气呵成。\n# 2026-10-12 新增 2.3b KO_ASR 层（纯韩语片源，--ko 自动启用）：《【명조】4장 4막\n#   『몽주의 궤적』ㅣWuthering Waves.ko.srt》（韩国主播 5 小时直播 ASR，5326 cue，\n#   每 cue 单行韩语）——首轮 430 处，verify OK。\n#   重要官方修正：쇄명（锁暝，쇄=锁\'鎖\'）/금쇄십계/계주/제천감/진현사기/천라 호영/\n#   몽추천라/화정/악장/더 액시온 等，详见 2.3b 表头注释。\n\n# 2026-10-13 新增任务：《【字幕】Wuthering Waves Exploration Quests and Tales!-谷歌翻译.srt》\n#   （4349 cue，CRLF 无 BOM，中英双语，detect=bi）。三轮治理后终稿 100 处净改动，\n#   verify/align-audit OK。三轮治理内容：\n#   ① 首轮 295 处暴露 6 条学习库坏规则，全部 rejected：\'真的\'->\'其实\'（191 处误改，\n#     true 语境"这是真的"被咬成"这是其实"）、\'游泳\'->\'锁暝\'（swim 真游泳）、\n#     \'这种情况\'->\'这最后\'、\'海岸守护者\'->\'海岸人\'、\'海罗伊\'->\'海洛\'、\'空间集体\'->\'空联合\'\n#     （后三条保持静态表目标）。另废 \'月狐哨兵希恩\'->\'月狐心月狐\'（KB 版，静态表\n#     \'月狐岁主希恩\'->\'岁主心月狐\' 正确）。\n#   ② 同步层治理：applied.json/baseline.json 里的 CONTEXT_MAP[bi] \x08psycho\x08 心理->疯子\n#     条目（2026-09-13 system）在本片 #3563 "psychoanalyze"=心理分析 被误改"疯子分析"；\n#     disabled_keys 三元组对 CONTEXT_MAP 四元键（含 rx）匹配失效（脚本已知局限），\n#     从 baseline.json 直接删除该条目；静态表 psycho CONTEXT 规则同时注释废除并记录。\n#   ③ 侧车 11 条（side_wuwa_explore.tsv）：#152 米达妮娅->米德娜回滚（Midna 是塞尔达\n#     黄昏公主角色，勿套鸣潮达妮娅）；#297 杨秧秧光玲->秧秧阳光玲（\'阳阳\'键级联咬\n#     "阳光"，待裁决形）；#1535/#2590/#2703 月狐罪/月狐罪恶/沈月狐 ctx 级联\n#     （\'月狐\'+\'罪/罪恶\'/\'沈\'多 ctx 短键互咬出"心月狐心月狐"，组合长键 ctx 已入\n#     3.7 心月狐实体但投影顺序仍在短键后，根治需 ctx 全局长键优先，本轮侧车兜底）；\n#     #1857 疏忽的Aster->重制版（rem aster ASR 断词，\'REM\'->\'疏忽\' 3.7 键误咬）；\n#     #2295/#2307 ->岁主共鸣者（Sentinel Res on ator 断词；本片 Sentin els 语境是\n#     Sentinel 非 celestial，3.7 片 \'Sentin els\'->\'天民\' 键勿盲套）；#2598 心月狐->\n#     罪回滚（该行 sin 是普通名词非角色指代）；#2788 雷斯->共鸣者；#3214 库洛后空格。\n#   ④ 补键：BILINGUAL \'重振器\'->\'共鸣者\'（谷翻 resonator 错形）、\'金习\'->\'今汐\'；\n#     心月狐实体 ctx 增组合长键（Sin+Moon Fox->月狐罪/月狐罪恶、Shen+Moon Fox->沈月狐）。\n#   ⚠ 级联教训（同 2026-10-12 韩语片 해형살례 教训一致）：ctx 短键（月狐/罪/沈）+\n#     组合长键共存时，投影顺序不受 ctx 列表顺序控制，长键可能咬短键产物或被短键\n#     抢先——多 ctx 短键交集的词必须侧车整行覆盖兜底，或 ctx 引擎升级全局长键优先。\n#   留观/不确定（未收键，待用户裁决）：#297 "阳光玲"（Sh uang ling 音译，角色名未考）；\n#     #590 "换尿布"（change Yuki 机翻，句级误译按戒律不改）；#1556 梦枢天罗（Simulacrum\n#     无 Nexus 是否同词）；#1976 Fraxinus->残星会（3.7 键沿用，Fraxinus≠Fractsidus 音近）；\n#     #2303 "岁主事务"（Ministry of Sentinel Affairs 跨行断句，与 #2302 谛天鉴并存）；\n#     #2763 川青（Chuan Qing 官方名未考）；#3880/#3889/#3890 演/合作社/合作教育\n#     （play/co-op 机翻，句级不动）。\n#\n\n本文件是工作区全部历史校准脚本的统一沉淀（双语 calib_rules、韩语\ncalib_input_ko_out、终末地 calibrate_srt 已全部并入；\n2026-10-12 新增 WUWA CONCERT WATCHPARTY（演唱会观看派对反应片，3731 cue，bi 模式）：\n  《【字幕】🔴LIVE! TIME TO JAM!!! WUWA CONCERT WATCHPARTY REACTION｜Wuthering Waves\n  .en-谷歌翻译.srt》。首轮术语校准 152 处 + subfix 2 处；二次校准（官方中文逐句\n  复查）再补 21 处 + subfix 12 cue；三轮终检（全稿 zh 行残留扫描终检清零）再补\n  Encore->安可 键 + 侧车 4 条（#2440 安可是经纪人、#553/554 Star Rail 错拆修复+\n  "Fon"推断=白厄 Phainon（ASR 音近，畅销角色语境，待用户裁决）、#3531 歌名\n  《Close to Close》->《Close to You》MT 复制错误），合计 185 处内容改动，\n  verify/align-audit OK，终检（Encore/Star的方/Close to Close/畅销书/伺夜/热熔了/\n  满全部爱/天星声 等全部清零）。\n  首轮沉淀：10 个 BILINGUAL 裸/长键（拉伊鲁瓦/拉·伊鲁瓦->拉海洛、塞普蒂蒙特->七丘、\n  丹尼尔->达妮娅、吴阿->鸣潮、银林->吟霖、共振器->共鸣者、露巴->露帕、\n  耐候波浪->鸣潮、Flova->弗洛瓦）+ CONTEXT (asterit,"天星石","星声") +\n  Entity 星声 variants 补"天星石"（长键防"天星声"畸形）+ EXCLUDE_CONTEXT\n  3 条负例（⑧融合->热熔 combine 语境、⑨满的->全部"满满的爱"子串、⑩莱昂->伺夜\n  里昂×艾达联动语境）。#3184 Deny=达妮娅 为英文常用词，只走本片侧车不入裸键。\n  二次校准沉淀：12 个 BILINGUAL 键（Shorekeeper->守岸人、Ith/Immoth->爱弥斯、\n  Kultcharo/Kolaro/Kcharo/Karo->卡卡罗、Mangzo->梦州、PGR->战双帕弥什、Wooa/VUA->\n  鸣潮、Zenless->绝区零、Ginsi->今汐、Dingron->景燃、Jiyan->忌炎）+ Gian/Chizzy\n  目标由 Jiyan 统一改官方中文忌炎（applied.json/baseline.json 权威条目同步修正）+\n  CONTEXT (figure,"Changi","长离" 手办语境锚定) + 侧车 12 条（#641 PGR 误译"研究生"、\n  #638 Kuro 误译"黑"、#334 Gingi 误译"姜吉"、#609 中文"卡罗"、#996/1000 ADA、\n  #1007 Ada、#1542 Wool、#2471 Prosec=世界计划、#2772/2773/3102 Selen Pizza 拼写\n  统一）。⚠ applied.json 运行时覆盖静态表：改 BILINGUAL 值时须同步改\n  data/calib_sync_remote/baseline.json 同键条目，否则 _sync_maybe_auto 会回滚。\n  留观（指代不明未收键）：#1139 Woola、#920 Star Ro、#831 Yishwan、#310 Mor、\n  #448 Shikica、#2440 Encore、#773 Enfield(神话兽/终末地歧义)、#69 SAR。\n2026-08-29 再并入 srt_calibrator.py / fix_srt.py / fix_all.py / fix_simple.py\n的通用术语表与 ERROR 行翻译表，以及 7 月 WW 演唱会脚本的通用专名），\n其它脚本已删除，勿再另建平行脚本，新对照直接追加进本文件各表。\n2026-08-29 起删除逐句台词改写（原 OVERRIDES / ENDFIELD_OVERRIDES / ERROR 行翻译），台词文案保留原始机翻，本脚本只做名词级校准。\n2026-09-01 算法优化（输出与原实现逐字节一致）：术语表预编译为 长键序+键字符集（行级预筛、\n命中统计与替换单遍完成）、CONTEXT_MAP 正则预编译。\n\nSRT 结构：序号 / 时间轴 / 中文行(被改) / 参考行(默认不改)。逐行原位替换，\n严格保留 序号、时间轴、空行、换行(CRLF/LF) 与 BOM 一字不变；\n参考行只有在显式加 --fix-en 时才会被修正。\n\n术语沉淀（按用户规则，每次校准后把新发现的 错误->正确 对照追加进下表）：\n  BILINGUAL_TERMS     中英双语片源专名/译名统一（鸣潮等，出现即改）\n  CONTEXT_MAP         仅当参考行命中英文正则时才替换（仅双语模式）\n  EXCLUDE_CONTEXT     负向排除：BILINGUAL_TERMS 高歧义词被替换后，参考行命中\n                      英文正则（如 thank you 语境）则回滚（仅双语模式，2026-09-08）\n  WORD_MAP            常见机翻错词（误译普通词）\n  AK_TERMS/AK_CONTEXT 明日方舟本体（双语片源）：AK_TERMS 无条件专名 + AK_CONTEXT\n                      英文参考行佐证的"普通中文词义错位"（2026-10-06 新增）\n  KO_TERMS            韩语原声片源（鸣潮）术语统一\n  JA_TERMS/JA_CONTEXT 日语原声片源（鸣潮）术语统一 + 日语参考行上下文佐证\n  ENDFIELD_TERMS      终末地片源术语统一\n  EN_LINE_TERM_FIXES      英文/参考行 ASR 错词修正（仅 --fix-en 时应用）\n  EN_ASR_SPLIT_FIXES      英文参考行 ASR「断词/粘连」修正（2026-09-28 新增）：\n                          锚定匹配前自动规整参考行（CONTEXT 佐证不再被断词打断），\n                          --fix-en 时同时修正英文输出行；另配 scan-split 子命令扫描候选\n  ENTITIES                对象级知识层（2026-09-11 起新对照一律以 Entity 追加于此，\n                          注册时自动投影进上述扁平表；见文件第 6 节）\n注意各片源术语按模式分开应用，勿混（同一个中文词在不同片源里含义可能不同；\n终末地术语也不能套到鸣潮片源）。\n\nERROR 占位行回填（谷翻批量失败的高频场景；2026-09-10 3.6 日语反应片 492/663 条即此例）：\n  ① 先统计首文本列 == "ERROR" 的 cue 占比；占比高即整体重译回填，勿只做术语替换；\n  ② 按参考行（日语/韩语）分 6~8 批人工重译 -> 写 side_*.tsv（num<TAB>中文）。\n     注：Write 工具写出的 side_*.tsv 带 BOM，读取必须 encoding="utf-8-sig"，\n     否则首个 cue 号变成 "\ufeff2" 会被误判为缺失。\n  ③ 生成 fix.tsv：num<TAB>ERROR<TAB>中文（old 用 "ERROR" 比空串更稳：等价整行覆盖，\n     且只命中占位行）；真实机翻行的错译修正另表 num<TAB>old<TAB>new，两表可 cat 合并。\n  ④ `subfix` 一次性回填 -> `verify`。真实机翻行的系统性误译（图片=え、一个=あ、\n     は=牙齿、这是正确的=そうだな、マジ=真的 等）已沉淀进 JA_CONTEXT（日语正则锚定），\n     戒律：这类"普通中文词"绝不可作为裸键进术语表，只能靠参考行正则锚定。\n\n用法（双入口：术语校准 / 流水线子命令）：\n\nA. 术语校准（REPLACE 入口，唯一通用校准脚本，可复用）:\n  python subtitle_calib_merged.py <input.srt> [--out out.srt] [--report diff.md]\n       [--ja|--jpe|--pgrja|--akja|--ko|--wwoc|--ak|--akko|--zho|--endo|--endobi|--endoko|--pgr|--pgren|--react|--zel|--hsr|--pkm|--limbus|--ffrs] [--fix-en]\n\n  默认模式（中英/双语）：BILINGUAL_TERMS + CONTEXT_MAP + WORD_MAP 统一中文行。\n  --ko     韩语原声模式：KO_TERMS 统一中文行术语（OVERRIDES 已删除）。\n  --ja     日语原声模式：JA_TERMS 统一无歧义词，JA_CONTEXT 仅在日语参考行佐证时改歧义词（如 ハロー=你好而非"晕"）。\n           （不带文件时用内置 KO_INFO 一键重跑）\n  --jpe    日语原声·终末地模式：JA_ENDFIELD_TERMS 统一中文行（阿达希尔/佩丽卡/聂菲斯/庄方宜/\n           终末地/武陵/巨兽心脏/星门 等），JA_ENDFIELD_CONTEXT 依日语行佐证。2026-09-10 沉淀。\n  --pgrja  日语原声·战双模式（2026-11-03 新增）：JA_PGR_TERMS 统一中文行的无意义音译串（战双帕弥什/帕尼耶、约会大作战/Data Live、时崎狂三/克鲁米·托卡基、刻刻帝/扎夫基、梦魇/シェディム・シェリム、梦主/ドミナ・多米娜、造梦机械/ドリームメーカー、涅缇娅/纳蒂亚、海伦汀/帕伦汀、卡列尼娜/卡维尼娜、构造体/构建体…），\n           JA_PGR_CONTEXT 依**日语参考行**佐证正常中文词类错形（图层→莱亚、赤潮→红潮、皮肤→涂装、空中庭园→空中花园、瓦妮莎→凡妮莎、艾德琳→阿德莱德、梦的讲述者→告梦人、尤米→Koyomi）——这些错形本身是好词，裸键必误伤，只能锚定。\n           这类片**中文是原文、日语是日服译本**（主播照官方剧情稿念），参考行是日语，故**不接 --fix-en**、也不进 info 内置片源。\n  --akja   日语原声·明日方舟模式（2026-11-03 新增）：术语 = AK_TERMS ∪ AK_JA_TERMS（合并后单次编译，\n           长键降序单遍扫描），只改首中文行；AK_JA_CONTEXT 依**日语参考行**佐证正常中文词类错形\n           （天灾→斯卡蒂、标志→逻各斯、喇叭→号角、小苏打→重装、团聚→整合运动、流星→陨星、\n           坐标→搭配、医生→博士、模块→模组…）。**日服汉字形锚点**是它的独有能力：本片 61 条\n           「纯汉字日语参考行」（陽光騎士/四四章/塚地/上級エリート）在 --ak 下 ref_pos 为空、\n           ctx 全程不跑，只有本模式能吃得到。日语原声的方舟片一律用 --akja，不要用 --ak\n           （那条锚点是英文正则）；也**不进 info 内置片源**。\n  --endo   终末地模式：ENDFIELD_TERMS 统一全部文本行（ENDFIELD_OVERRIDES 已删除）。\n  --endobi 终末地·中英双语模式（2026-10-07 新增）：ENDFIELD_BI_TERMS 只统一每个 cue 的\n           **首中文行**，英文参考行一字不动。中英双语终末地片源用这个，不要用 --endo\n           （后者会改全部文本行、误伤英文参考行）。\n           2026-10-20 起另接 ENDFIELD_BI_CONTEXT（英文参考行佐证），通用中文词类错形\n           （枯萎→侵蚀、主管→监督、以太→超域、觉醒→苏醒、蚁人→管理员、崩溃→猛击…）\n           改由该表锚定，不再走裸键——裸键「崩溃/坠毁/坠机→猛击」曾误伤日常语义，已撤。\n  --endoko 终末地·韩语原声模式（2026-10-10 新增）：ENDFIELD_KO_TERMS 只统一每个 cue 的\n           **首中文行**，韩语参考行一字不动。韩国主播直播摘要/熟肉（韩语原声 + 谷翻中文）\n           用这个；键是「谷翻韩译中」的中文错形（穆龙->武陵、Jegangho->帝江号、\n           蒂弗洛斯->提弗洛斯、Keogo->刻俄柏 等），与英文 ASR 表严格隔离。\n  --ak     明日方舟本体模式：AK_TERMS 统一首中文行术语 + AK_CONTEXT（英文参考行佐证\n           的"普通中文词义错位"，2026-10-06 新增）。（不带文件时用内置 AK_INFO 一键重跑）\n  --zho    中文行专属模式：ZH_ONLY_TERMS 只改每个 cue 首中文行的英文噪音\n           （仅首中文行，绝不动英文/参考行）。（不带文件时用内置 ZHO_INFO 一键重跑）\n  --pgr    战双帕弥什模式：PGR_OVERRIDES_SRC 侧车逐 cue 整行覆盖（序号<TAB>校准后中文）。\n           覆盖后不再叠加术语表（校准中文即终稿）。（不带文件时用内置 PGR_INFO 一键重跑）\n  --pgren  战双帕弥什·英文原声模式（中英双语片源：中文机翻 + 英文参考行）：PGR_EN_TERMS\n           统一首中文行专名/术语（惩罚灰乌鸦->战双帕弥什、Kumi->狂三、Adelite->阿德莱德、\n           编码->涂装 等），英文参考行一字不动。（第 3.3 节，2026-09-11）\n  --zel    塞尔达传说模式（2026-09-14 新增）：ZELDA_TERMS 统一首中文行专名/官方译名\n           （暮光公主->黄昏公主、风之杖->风之律动、海拉尔->海拉鲁、近藤浩二->近藤浩治 等），\n           英文参考行一字不动。表与其它片源严格隔离，勿混用；系统性机翻误译（通用中文词）\n           不入裸键，走逐 cue 侧车整行覆盖。（第 5.x 节，检索依据见该表注释）\n  --hsr    崩坏：星穹铁道模式（2026-10-20 新增）：HSR_TERMS 统一首中文行专名/官方译名\n           （地狱公爵->绝灭大君·焚风、卡斯特鲁斯->遐蝶、赫特->黑塔、敦恒->丹恒、景流->镜流、\n           菲南->白厄、黑色四叶草->黑色五叶草、发散者->令使 等）+ HSR_CONTEXT 用英文参考行\n           佐证歧义词（Galaxy Ranger->巡海游侠、Aaron->黄泉、rapper->乱破、Eon/Aon->星神、\n           Mara->魔阴…）。表与其它片源严格隔离：**勿用 --bi 跑崩铁片**（实测会把「骑士们」\n           改成「明日方舟们」、把「罪孽」改成「心月狐孽」，13 处里大半是误伤）。\n           （第 3.1f/3.1g 节，官方译名检索依据见该表注释）\n  --pkm    宝可梦片源模式（2026-10-21 新增）：POKEMON_TERMS 统一首中文行城镇/作品名\n           （可可镇/角草镇->鹿子镇、空草镇->唐草镇、索努市->三曜市、卡斯特拉城->飞云市、\n           霍德莫市->帆巴市、西鲁市->双龙市、加贡镇/鹿目镇->笼目镇、索纳米镇->海边镇 等）\n           + POKEMON_CONTEXT 用英文参考行锚定歧义词（Black City->黑色市、White Forest->\n           白色森林、Ryan City->雷文市、Kawa Town->金轮镇、walking base->行进贝斯线…）。\n           表与其它片源严格隔离；「瑞安市/石浦市/川镇/黑人/白人/黑城」等正常中文词绝不进裸键。\n           （第 3.1h/3.1i 节，官方城镇名依据见该表注释）\n  --limbus 边狱巴士模式（2026-10-26 新增）：LIMBUS_TERMS 统一首中文行游戏/频道专名，\n           并配合 ENTITIES 落官方中文（雷横/亚哈/里卡多/博识尊 等）；LIMBUS_CONTEXT\n           用英文参考行锚定 Boss/Canto/乐理术语（boss one→第1个Boss 等）。\n           游戏名保留「边狱巴士」，组织名「边狱公司」；表与其它片源严格隔离。\n  --ffrs   最终幻想：共鸣模式（2026-10-28 新增）：FFRS_TERMS 统一首中文行专名/作品名\n           （《最终幻想：共鸣》《最终幻想：勇气启示录》《皇牌空战》《影之刃零》等），\n           FFRS_CONTEXT 用英文参考行锚定 Visions→幻兵、Stagger→破防 等歧义词。\n           表与其它片源严格隔离。\n  --fix-en 英文/参考行修正：对 cue 内中文行以外的文本行应用 EN_LINE_TERM_FIXES\n           （仅双语模式；默认参考行一字不动）。\n  不传 --out 则只做"术语命中统计"，不改写文件。\n\nB. 流水线子命令（原各项目分散脚本 extract_cues/split_segs/merge_rebuild/verify/\n   gen_compare/scan_names/merge_compare 的统一入口，2026-08-31 并入）:\n  python subtitle_calib_merged.py extract  <src.srt> <cues.tsv>            # 抽 cue 表 num/中文/英文\n  python subtitle_calib_merged.py split    <cues.tsv> <outprefix> --n 6    # 切分段（用于并行校准）\n  python subtitle_calib_merged.py detect-mode <src.srt>                    # 片源自动识别：打印 DETECT=<模式>\n  python subtitle_calib_merged.py pair     <seg_X.tsv> <纯文本.txt> [--out calib_X.tsv]\n        # 把「每行一个 cue 的纯文本译文」按 seg 的序号配对成 calib 表（2026-10-01 新增）。\n        # ⚠ Agent 级逐段校准**不要手写 序号<TAB>译文**：手写序号会整体漂移\n        #   （鸣潮 3.7 日语片实测错位 185 行）。只写纯文本 -> pair -> merge 才是正解，\n        #   序号完全由脚本保证；行数不一致直接报错，不产出错表。\n  python subtitle_calib_merged.py merge    <src.srt> <表|目录> --out out.srt\n        [--compare 对照.tsv] [--side 覆盖.tsv] [--letters ABCDEF]          # 回填校准段重建 SRT\n  python subtitle_calib_merged.py verify   <src.srt> <out.srt>             # 校验结构零改动\n  python subtitle_calib_merged.py align-audit <src.srt> <out.srt>          # 对齐体检：查 cue 串位/\n        [--window 5] [--ratio 1.45] [--strict] [--quiet]                   #   接缝叠字/起首标点\n        # Agent 级逐段校准（extract→split→人工改→merge）最容易犯「cue 串位」：\n        # 某段整体偏移 / 两 cue 内容互换 / 相邻重复。这类错误 verify 查不出来\n        # （序号/时间轴/参考行都没动），但中文与英文对不上。\n        # A 类判据是启发式（有意跨 cue 重排会误报），故默认只提示不判失败；\n        # 加 --strict 则 A 类存在时退出码 1，可当流水线门禁。\n  python subtitle_calib_merged.py compare  <src.srt> <out.srt> <对照.tsv>   # 生成 错误vs正确 对照\n  python subtitle_calib_merged.py scan     <cues.tsv> [--min 2]            # 扫描待校准高频英文词\n  python subtitle_calib_merged.py scan-split <a.srt> [b.srt ...] [--min 1] # 扫描英文/参考行\n        # 里的疑似 ASR 断词（"reson ator"/"Water ing lace"），列出候选供补 EN_ASR_SPLIT_FIXES（只读）\n  python subtitle_calib_merged.py missing  <英文参考.srt> <中文.srt> [--mode endo] [--file 映射.tsv]\n        # 漏译体检（只读）：英文 cue 命中术语而中文 cue 无对应中文词 → 报"机翻整词吞掉"的疑似漏译；\n        #   --mode endo 用内置战斗片表（nature→自然 / butterfly→蝴蝶 …），--file 追加自定义\n        #   （每行 英文正则<TAB>中文词1|词2）。有疑似退出码 1，可当二次校准门禁。\n  python subtitle_calib_merged.py subfix   <src.srt> <fix.tsv> --out out.srt\n        [--compare 对照.tsv] [--side 覆盖.tsv] [--single]                  # 逐 cue 子串修正（见下）\n        # --single：纯中文行片（每 cue 仅 1 行中文、无参考行）也修正唯一文本行；\n        #   默认只处理「中文行+参考行」双语 cue，单文本行整块跳过（防误改参考行）。\n  python subtitle_calib_merged.py terms-check [表名...]                     # 术语表二次命中隐患自查\n  python subtitle_calib_merged.py flow     <src.srt> [--out out.srt] [--fix-style]\n        # 口播风格 + 跨 cue 连贯体检（2026-10-01 新增）：① 中文行行首悬挂标点\n        #   ② 书面腔 ③ 行首悬挂连词（人工并入上一 cue 或改写成自足句）。默认只体检。\n        #   （机翻把日语句中顿号/句号搬到行首）；② 内容行超宽（>32 汉字当量）；\n        #   ③ 书面腔命中（STYLE_MAP：因此/然而/并且/是否/无法/依然/必须/尚未…）；\n        #   ④ 整行=语气填充词（FILLER_MAP：语言/示例/I/以及/因此/然而）；\n        #   ⑤ 行首悬挂连词（LEAD_CONJ：然而/但是/所以/以及…）——整行=连词最刺眼，\n        #      以及"行首连词但上一 cue 已收句"（接不上）。⑤ 只体检不自动改：\n        #      要么并入上一 cue，要么把该 cue 重写成自足短语（须人工 / 走 pair）。\n        #   不带 --out 只体检（有问题退出码 1）；带 --out 输出成品，默认只清行首\n        #   悬挂标点，加 --fix-style 才套 STYLE_MAP+FILLER_MAP。只动标点/虚词，不碰术语。\n  python subtitle_calib_merged.py stabilize <src.srt> [--out out.srt] [--report r.md]\n        [--drop] [--merge] [--split] [--no-drop] [--no-merge] [--no-split]\n        # SRT cue 级稳定化（2026-10-12 新增，对标 FineSub ASR 稳定化层，库在\n        # src/calib_stabilize.py，查漏报告见 finesub_stabilize_gap_analysis.md）：\n        #   丢弃候选＝套话语速幽灵（整段=套话且 >20 字/秒）+ 复读幻觉（tandem ≥4 轮 ≥32 单位）；\n        #   合并候选＝相邻续句（硬门槛 20 字/4 秒，绝对门槛 36 字/7 秒，filler 三明治 3/16/4）；\n        #   拆分候选＝超墙 cue（36 字/8 秒）按标点分级切分、时间按加权字数比例分配。\n        # ⚠ 这是校准**之前**的结构层：会重排序号、重算时间轴，verify 不再适用；\n        #   不带 --out 只出报告（退出码 1＝有候选）；带 --out 才应用显式开启的操作。\n        #   英文套话/复读超 7 次/纯填充短行/语言切换噪音只观测不自动丢（FineSub 口径）。\n  python subtitle_calib_merged.py audit <校准后.srt> [--mode bi] [--out 报告.md]  # 名词漏校三扫\n  python subtitle_calib_merged.py kb-export [--json] [--out 路径]           # 导出对象级知识库（MD/JSON，投喂用）\n  python subtitle_calib_merged.py kb-lookup <词>                            # 按任意形态反查实体全部知识\n  python subtitle_calib_merged.py kb-lint                                   # 对象级体检（跨实体冲突/级联/冗余）\n\nC. 学习系统（规则引擎 + 从人工修正中学习，自我迭代闭环，2026-09-11）:\n  python subtitle_calib_merged.py learn <原始.srt> <人工校准.srt> [--mode bi] [--kb 库.json]\n        # 投喂配对：difflib 挖 错形->正形 候选，记录频次/证据cue/参考行词元/反例。\n        # count>=2 且无反例 -> confirmed，之后校准该模式时自动注入生效；\n        # confirmed 后出现反例 -> 自动降级并生成上下文佐证正则建议。\n  python subtitle_calib_merged.py learned-show [--mode bi] [--kb 库.json]   # 查看候选/状态/建议\n  python subtitle_calib_merged.py learned-promote [--kb 库.json]            # confirmed 导出 Entity 桩代码，\n        # 人工审阅后粘贴进第 6 节 ENTITIES = 学习成果固化为对象级知识\n  python subtitle_calib_merged.py learned-reject <错形> [--mode bi]         # 人工否决候选（永不应用）\n  运行时：校准入口加 --kb 库.json 显式加载；cwd 存在 subtitle_learned_kb.json 时自动加载。\n        # terms-check：检测“短键会命中另一条目替换结果”的二次替换隐患（长键降序 str.replace\n        #   的固有陷阱，2026-09-10 终末地 ja_auto 项目沉淀：达希尔->阿阿达希尔、末地->终终末地）。\n        # subfix：fix.tsv 每行 num<TAB>old<TAB>new；old 为空串=整行覆盖（ERROR 补译）。\n        #   等价于原先各项目手写的 fix.py，今后逐条精修统一用本子命令，勿再另建 fix.py。\n\nD. 增量同步通道（v1.12.1 起：本脚本只保留用户侧两个动作，管理动作全部\n   移交给独立程序 kb_admin.py，本脚本不再包含任何管理员命令）:\n  多用户知识收敛为「哑更新库 = 权威基线 + 各人收件箱」：客户端只读基线、\n  只写自己的收件箱，本地确定性合并（baseline ∪ 全部增量，ts+id 全局序）：\n  python subtitle_calib_merged.py kb-sync             # 更新：拉取 + 合并 + 三道门 + 应用（校准入口自动执行；幂等）\n  python subtitle_calib_merged.py kb-push [--learned 库] [--file 增量.jsonl]\n                                                      # 上传增量（learn 收尾、learned-reject 自动调用）\n  回滚：VT_SYNC_MODE=legacy 整体停用增量；VT_NO_SYNC=1 强制关闭；\n        config.disabled_keys 条目级禁用。增量数据全链路仅 json.load，禁止 eval/exec。\n  更新库位置：VT_SYNC_ROOT（缺省 data/calib_sync_remote/）；本机状态 data/calib_sync/。\n# 2026-11-23 《명조》4.0「永明的烬焰」新地区 PV/新角色实机 韩语反应片（951 cue，53m39s）二次校准 + 4.0 韩语通路沉淀
#   （韩语 ASR + 微软翻译双语，中文在上/韩语参考行在下，UTF-8 无 BOM、CRLF、末尾单 CRLF，--wuwa40pv）：
#   基准＝11-23 一校 …ko-人工精校.srt（951 cue / 4754 行，898 条相对机翻改写）；二校分三段（1–300/301–600/601–951）
#     逐句复核，净改 25 条中文行，终稿 …ko-人工精校_v2.srt。
#   核心判例：#856-857「나도 릴리도 쉬어가는 버전」＝「我和莉莉都能休息的版本」，一校丢主语「莉莉」（漏译修复）；
#     #237 채찍＝鞭子技→「技能」非「武器」；#91 관주＝关节（原「细节」）；#95/#98「真材实料/真货」；#99「没人抽」；
#     #318 무난하게＝中规中矩；#377「几乎一样吧，区别就在这儿」；#439 치열＝牙齿排列；#643 서부 판타지＝西部奇幻；
#     #200「喜欢的人还挺多」；#243 语序重组；#949「Discord 怎么在闹钟里开着」。
#   官方依据：4.0 专题（永明的烬焰/新联邦/旧联邦遗址/七角色 安娜·爱普利·格尔黛·露希尔·砂·艾娅·塞谬塞）、
#     PV 台词「这次……你又会带来怎样的改变呢？」（#54-55/#136-137）、系统词 声痕/守岸人/残星会/隧铠/黎那汐塔。
#   沉淀：ko.py +8 条 KO_TERMS 专名错形（成恩怡/新联盟/第九联邦/柑橘类食物/帕巴戈/帕苏印度/K-Tex/K-TEX）+
#     WW40PV_CONTEXT 约 50 条韩语锚定（守卫/花店/载具 等普通词一律不裸键）+ KO_MISSING_CHECK +4 条体检；
#     modes.py +WW40PV_INFO/OVERRIDES_SRC + 注册表 wuwa-40pv/_NO_SIMPLE_FLAG/_MODE_ALIASES/_RERUN/三张投影表；
#     侧车 data/calib_sidecars/ww40pv_newfed_pv_ko_zh.tsv（951 条终稿）。
#   门禁：verify（机翻源 vs v2）cue 951/951、idx/tc/ko/cn_lines/bodylen 五维 0 差异；BOM 0、CRLF 4754、bareLF 0、末尾单 CRLF。
# 2026-11-23 《명조》4.0 新角色介绍日V反应（363 cue，23m23s，韩语 ASR + 微软翻译双语，中文在上/韩语参考行在下，CRLF 无 BOM）：
#   二校分三段（1–120/121–240/241–363）逐句复核，净改 6 条中文行（44/248/282/291/359/362）；终稿 …ko-微软翻译_calibrated_v2.srt。
#   本片实测机翻错形：清由酱/埃波利尔/勒谢勒/戈迪娅/露西亚/Neo Union/Neo Unigon/Neo Uni/金色奔跑者/金牌跑者/卡利古雷/Sky/圣经/Waki/分形体/用淀粉/鸢尾/嘿，小子/Simusis先生/这种共感/凯扬/肯尼姆/戈尔尼姆/卡罗瓦。
#   沉淀：KO_TERMS +4 键（埃波利尔/勒谢勒/清由酱/卡利古雷）；WW40PV_CONTEXT +33 条韩语锚定；KO_MISSING_CHECK +10 条体检；根单体重建 CHECK OK；机翻源复跑错形残留 0、解除共鸣 3/3；selftest PASS 605 / FAIL 0。
# 2026-12-04 全新作品冷启动（工具箱级：字幕库零先验的作品也能「识别→侦察→入库→复用」）：
#   判断（纯本地，155 cue <1s）：
#     python subtitle_calib_merged.py coldstart <src.srt> [--mode bi] [--top 40] [--min-count 1]
#            [--out 表.tsv] [--json-out 表.json]
#     三层信号＝专名覆盖率（ENTITIES.en/aliases + 英文字段表 + 中文官名 2-6gram 命中）、
#       多译漂移（不同 token 共享同一稀有中文落点，如 Grom Blue/Gran Blue→碧蓝幻想）、
#       形态异常（中文行残留拉丁词 / ASR 断词残形 By th os→Bythos、Ex ust ie→Exustie）。
#     输出 newgame_score 0-100：auto>=60 进 AI 侦察；ai>=30 建议看表；ignore<30 不入库。只读。
#   入库（AI 术语卡 -> 学习库候选，origin=coldstart）：
#     python subtitle_calib_merged.py terms-ingest <术语卡.json> [--mode bi] [--kb 库.json]
#            [--slug 作品slug] [--force] [--dry-run] [--snippet 片段.py]
#     单文件 count=1 仅 candidate；第二部同作品片源或 --force 才 confirmed；
#     目标已是既有 canonical 走 learn 快路径；撞既有官名/同错形多译一律 conflict、不覆盖。
#   样本（2026-12-03 库洛新作《不完全燃烧》首曝 reaction，155 cue）：
#     coldstart score=100 auto；命中 Burn/Blaze、Bythos、Exustie、Agnes、Kuro、Grom Blue；
#     terms-ingest 15 张卡片 → 8 条 confirmed（目标均为既有 canonical）、1 条 conflict。
#   BNB 一键重跑：python subtitle_calib_merged.py --bnb（内置片源＋侧车 155 条中英两行式）。
'''# 2026-11-15 同片 r4 收敛验证（零改动轮）：verify（机翻源 vs 成品）timestamp/reference/marker diffs 全 0、length 超限 0（最宽 22.0）、--ssv 幂等 0、missing_scan 0 实际漏译、terms-check 0 隐患、异常字符扫描 0（引号配对/行首标点/全角混入/连续标点）、随机 30 条抽样逐字比对全对位 ⇒ 定稿收敛，SSV 表零增补。终稿口径：一校 996 + 二校 8 + 三校 13（相对机翻源 996 条中文行重写）；发布素材（10 段时间轴/10 tag/标题）见原片目录《Star Savior 校准报告.md》§9-§10。
# 2026-11-19 《Arcaea x Arknights Motion Amiya Partner Play｜All Songs Pure Memory (？)》二次校准 + 歌词向侧车模式（--arcakamiya）
#   （271 cue，28m33s，英语 ASR + 微软翻译双语，中文在上/英文参考行在下，CRLF 无 BOM）：
#   一校 221 条中文行重写；二校以官方中文逐句复核，v1→v2 净改 32 条（6/7/13/20/23/26/27/28/50/63/65/68/78/79/92/93/94/105/106/126/127/142/143/151/152/156/157/166/167/184/185/244）。
#   结构 271 cue / 1355 行 / CRLF 1354 / 无 BOM；序号·时间轴·英文行·空行 0 差异（相对机翻源 221 行差异全落中文层）；
#   标签守恒 [音乐]97 / >>28 / [唱歌]4 / [歌唱与音乐]1；覆盖台账 221 改 + 50 维持 = 271。
#   官方依据：PRTS《Radiant》《Renegade》《Miss You》《Speed of Light》《ALIVE》中文歌词；
#   《Somniomancer [null set]》网易云官方译词；《……已至。》纯音乐、Operation Spectrum 战斗曲不臆造歌词。
#   核心判例：I know you noticed→我早就知道/从一开始就察觉到了（原「看透你」）；Cannibate=gonna bait→设下诱饵（原「蚕食」）；
#   No stalemate→锁定胜局 你大限已到（原「我的僵局」）；might all come true→都会成真（原「失控」）；
#   Would you be looking for me too→你们是不是也在寻觅我呢（原「也会来找我吗」）；9 马力→9 HP。
#   沉淀：arcak.py +2 歌词向 ctx（HP/Heat；**不新增** Cannibate→蚕食 错键）；modes.py +ARCAK_AMIYA_INFO/OVERRIDES_SRC；
#   cli +--arcakamiya（mode=arcak + 271 条侧车）；engine arcak 分支支持 bi_override（命中即整行覆盖、不叠加术语表）；
#   features/calibrate CALIB_MODE_FLAGS 同步；侧车 data/calib_sidecars/arcak_amiya_motion_zh.tsv。
#   门禁：--arcakamiya 对源复跑与 v2 逐字节一致（SHA256 BD97EA01A5FFA3C7EB2332AD15CEB0E6B4398DC473235216B177E03B073D2FEC，221 处改动）。
#   边界：58 处 ASR「Heat」碎片仍按原行直译「热」，不臆造歌词；本片专用模式不改 --arcak 既有行为。
# 2026-11-26 《🏆 Rating Every Punishing Gray Raven Ultimate PT 2｜PGR Reaction》二次校准 + PGR 英配通路补丁
#   （249 cue，英语原声 + 谷翻中文，CRLF 无 BOM，--pgr-en）：
#   ① 修正旧沉淀错挂：Karanina Eulgan 原→卡列尼娜·烬燃，实为 Karenina: Effulgence=卡列尼娜·烬航（烬燃是 Ember 的机体名）。
#   ② 新增角色变体：Galentine/加伦汀→海伦汀；Karina Efaljens/Effalgence/Efalgens/卡列尼娜·埃法尔延斯/埃法尔根斯→卡列尼娜·烬航。
#   ③ 新增机体名：Arete→极锋、Aeternion→不落日、Lacrimosa→安魂、Effulgence→烬航、Anabasis→破渊、Dirge→亡歌、Fortunaster→祈星、Inverse Crown→逆冕。
#   ④ 语境锚定：flower-eye/花眼→飞轮（海伦汀飞轮大）、Master of Fortune/财富大师→莱亚·祈星、Locksmith/锁匠→火枪（#170 与 #171 revolutionary war 同段，判 flintlock 误听）。
#   ⑤ 中文变体：诺克萨斯之刃/诺克萨斯火焰→Noxius Blaze（原视频作者，ASR 误作 Noxus Blade/Blaze）、斯普林菲尔德→春田步枪、逆转之冠→逆冕、Cinnadoll→收官（口播 sendoff）。
#   门禁：与 src 重建 CHECK OK（1112 Entity / hard 0）；r2 复跑 12 处名词自动命中；r4 成品复跑幂等 0 改动；249 cue 时间轴/英文行/空行 0 差异。成品 …en-谷歌翻译.calib.r4.srt。
# 2026-12-04 《명일방주 OST 보컬곡 월드컵 64강 2부》（푸르다，3992 cue，4 小时）韩语原声二次校准回灌
#   （ko_zh 版式：序号/时间轴/韩语 ASR/中文 四行块，CRLF 无 BOM，--ark64v2）：
#   一校全片逐句重译（3427 条中文行改写）；二校以国服官中为依据逐句复核全片，
#     净改 83 行（#2259 艾雅拉→艾雅法拉等），并清掉术语替换留下的「塑心/佩佩/梓兰/塔露拉」前后空格 26 处。
#   官方依据：国服官中角色名与活动名（凯尔希·思衡托、乌尔比安、纯烬艾雅法拉、鸿雪、塑心、梓兰、
#     佩佩、迷迭香、多萝西、临光、翎羽、斯卡蒂、曼特拉；危机合约 #3《利刃行动》/#8《寻昼行动》/#9《铅封行动》）、
#     曲名以官方英文原名保留（Till the Lands Become an Orange / Under the P / Stultifera Navis 等）。
#   核心判例：대지（大地）被 ASR 听成 돼지（猪）→ 曲名「直到大地变成一颗橙子」回正（#2290–2292）；
#     올삐삐/울비비/울삐삐＝乌尔比安（粉丝昵称，原译「乌尔维维」）；파들로＝艾雅法拉；
#     던시커/Dun Seeker＝#8 寻昼行动；블레이드/Two Blade＝#3 利刃行动；리드 씰/Lead Seal＝#9 铅封行动；
#     3첸＝第三个陈（非「三陈」）；Plume/Skadi/Dorothy/Nearl/Rosmontis/Mantra＝翎羽/斯卡蒂/多萝西/临光/迷迭香/曼特拉；
#     Milli＝Mili（Latin 短键会把 Million 咬成 Milon，故不入全局表，只留侧车）、Ukawuri＝OKAWARI、普尔达＝Puruda（主播名，不音译）。
#   回灌：AK_KO_TERMS 追加 11 条（乌尔维维/艾雅拉/Plume/Skadi/Dorothy/Nearl/Rosmontis/Ukawuri/
#     Dun Seeker/Lead Seal/Two Blade）；新片源 AK64V2_INFO + AK64V2_OVERRIDES_SRC；
#     新模式 ak-ko-zh（ko_zh 版式 + override:ko/override_nocjk）+ _RERUN["ark64v2"]（--ark64v2 一键重跑）；
#     侧车 data/calib_sidecars/ak64v2_ost_worldcup2_ko_zh.tsv（3992 条逐 cue 终稿，含 >> 前缀）。
#   门禁：3992 cue；序号/时间轴/韩语行 逐块 0 差异；CRLF 19959 / 双 CRLF 3991 / 无 BOM；空中文 0；
#     语气标签一致率 100%；--ark64v2 复跑与终稿逐字节一致。
# 2026-12-10 《First Time Hearing Arknights - Cristina Vee "Can Not Wait For"｜OST Reaction》二次校准回灌
#   （bi 版式 87 cue，中文在上、英文 ASR 在下，CRLF 无 BOM，--akcnw）：
#   一校与谷歌机翻逐字节相同；二校分 A1-30/B31-60/C61-87 逐句复核，44 条中文行 + 12 条英文参考行改写。
#   官方依据：曲名《拒绝等待》（PRTS 音律联觉 2021 节目 24；塞壬唱片 EP 曲序 1，Cristina Vee 演唱、
#     Obadiah Brown-Beach 制作）；终末地厂牌铁痕电台（Metal Scar Radio）；Papa Roach=蟑螂老爹。
#   关键判例：Christina V→Cristina Vee、Obadia Brown Beach→Obadiah Brown-Beach、Scar Radio→铁痕电台、
#     Siren.→塞壬唱片、Cannot Wait For→《拒绝等待》（CanNot Wait For）、獾→Badger、循环：边境归位 #17、
#     潜行者：切尔诺贝利的阴影加书名号；英文行清理 OG Arch→OG Ark、Christina V.、Didn't like it. 重复等。
#   版式：源 #5/#7/#9 中文槽为纯拉丁+中文标点，按项目「中文在上」归位，并给 verify 加 zh1_no_han 窄豁免。
#   回灌：BILINGUAL_TERMS 新增曲名/厂牌/人名组；misc.EN_LINE_TERM_FIXES 新增 17 条英文行修正；
#     CONTEXT_MAP badger→Badger；_MUSIC_AK + 拒绝等待；AK_CNW_INFO/AK_CNW_OVERRIDES_SRC/_RERUN["akcnw"]；
#     侧车 data/calib_sidecars/ak_cnw_87_override.tsv（87 条，#5/#7/#9/#69 两行式）。
#   门禁：87 cue；timestamp 0、marker 0、CRLF/BOM 保持；content(zh) 44、reference 14（--allow-ref）；
#     长度超限 0、最宽 23.0；monolith 2,697,800 B / 26,117 行 / sha256 d0855013…；
#     --akcnw 复跑 SHA256 D4162360… 与人工终稿逐字节一致。
