# -*- coding: utf-8 -*-
# @version 4.26.1
"""《边狱公司×明日方舟》联动解析片术语/语境表（--limbus-ak，2026-12-12 二校沉淀）

片源：D:\\原片\\The Perfect Collab Between Limbus Company and Arknights\\
      The Perfect Collab Between Limbus Company and Arknights_en.zh.srt
（1585 cue，中文在上、英文 ASR 在下，CRLF 无 BOM）

二校口径：
- 以《明日方舟》官方简中与《边狱公司》零协/社区官中为准；
- 只改中文文本行，序号/时间轴/英文参考行/空行/CRLF/BOM 一律不动；
- 整片 1585 条逐句复核，终稿逐 cue 落在
  data/calib_sidecars/limbus_ak_collab_1585_override.tsv，命中即整行覆盖；
- 本表只收「一校/机翻可确定的错形」，正常中文词一律走英文锚定语境表，
  禁止把「海军」「原石」「特蕾莎」等裸键无条件全局替换。
"""

# 一校/机翻错形 -> 官方简中。只收本片已证实的错形；正常中文词不放裸键。
LIMBUS_AK_TERMS = {
    # 游戏名 / 组织名
    "林布斯公司": "边狱公司",
    "林布斯": "边狱公司",
    "月球计划": "边狱公司",
    "方舟骑士": "明日方舟",
    # 明日方舟核心设定
    "奥利根": "源石",
    "萨尔卡兹": "萨卡兹",
    "特雷西娅": "特蕾西娅",
    "阿米亚": "阿米娅",
    "凯尔西": "凯尔希",
    "普瑞赛丝": "普瑞赛斯",
    "普瑞塞斯": "普瑞赛斯",
    "伊什玛拉": "伊莎玛拉",
    "沙玛拉": "伊莎玛拉",
    "马利图斯": "玛利图斯",
    "斯科蒂": "斯卡蒂",
    "梅尔索": "默尔索",
    # 凯尔希 / Mon3tr 设定
    "双子循环": "双生循环",
    "阿玛滕": "AMA-10",
    "Ama 10": "AMA-10",
    # 海嗣 / 天体
    "天界生灵": "天体",
}

# (英文参考行正则, 中文错形, 正确形)
# 只用于「英文锚点明确、中文确为错形」的句子；正常中文词不得裸替换。
LIMBUS_AK_CONTEXT = [
    # Seaborn：一校把 Seaborn 误作「海军 / 海生」
    (r"\bSeaborn\b", "海军", "海嗣"),
    (r"\bSeaborn\b", "海生", "海嗣"),
    # Originium
    (r"\bOriginium\b", "原石", "源石"),
    (r"\bOriginium\b", "奥利根", "源石"),
    # We Many
    (r"\bWe Many\b", "小人", "大群"),
    (r"\bWe Many\b", "we many", "大群"),
    # Firstborn
    (r"\bFirstborn\b", "长子", "初生"),
    # Priestess：作人名时不是「女祭司」
    (r"\bPriestess\b", "女祭司", "普瑞赛斯"),
    # Theresis / Theresa：ASR 常把两个名字混成「特蕾莎」
    (r"\bTheresis\b", "特蕾莎", "特雷西斯"),
    (r"\bTheresis\b", "特雷莎", "特雷西斯"),
    (r"\bTheresa\b", "特蕾莎", "特蕾西娅"),
    (r"\bTheresa\b", "特雷莎", "特蕾西娅"),
    # Mon3tr：不是「怪物」
    (r"\bMon3tr\b", "怪物", "Mon3tr"),
    # Ama-10：一校音译成「阿玛滕 / Almaten」
    (r"\bAma-?10\b", "阿玛滕", "AMA-10"),
    (r"\bAma-?10\b", "Almaten", "AMA-10"),
    # 游戏名
    (r"\bLimbus Company\b", "林布斯", "边狱公司"),
    (r"\bLimbus Company\b", "月球计划", "边狱公司"),
    (r"\bArknights\b", "方舟骑士", "明日方舟"),
    # 角色名
    (r"\bKal'tsit\b", "凯尔西", "凯尔希"),
    (r"\bAmiya\b", "阿米亚", "阿米娅"),
    (r"\bIshar-mla\b|\bSharmala\b", "沙玛拉", "伊莎玛拉"),
    (r"\bIshar-mla\b|\bSharmala\b", "伊什玛拉", "伊莎玛拉"),
    (r"\bMartus\b", "马利图斯", "玛利图斯"),
    (r"\bIrene\b", "艾琳", "艾丽妮"),
    (r"\bIrene\b", "伊莲", "艾丽妮"),
    (r"\bQueequeg\b", "奎奎格", "魁魁格"),
    (r"\bAhab\b", "阿哈布", "亚哈"),
    (r"\bDegenbrecher\b", "德根布雷彻", "锏"),
    # 作品名
    (r"\bEndwalker\b", "终末行者", "晓月之终途"),
    (r"\bElpis\b", "埃尔皮斯", "厄尔庇斯"),
]
