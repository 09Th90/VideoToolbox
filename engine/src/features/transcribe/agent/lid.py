# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 5：句级语种识别（LID）——确定性 Unicode 脚本计数，0 Token、无模型。

Whisper 的块级 language 只是一次贪心采样（块内混语句子会被整块带偏），
而断句上限（每行字符数/语速）与三语仲裁 SOP 都需要**句级**判定。这里用
Unicode 脚本占比做判定，跨平台、无随机性、可单测：

- 假名（平/片）占比 ≥ 5% → ja（日文汉字一并计入 ja 份额）；
- 谚文占比 ≥ 15% → ko；
- 汉字占比 ≥ 15% → zh；
- 拉丁字母占比 ≥ 15% → en；
- 都不足 → 取占比最大的脚本对应语种；全无字母 → default。

`mixed=True`：第一大与第二大语种份额都 ≥ `MIXED_MIN_SHARE`（15%）——
双模分流（节点 8）据此把语种混杂句送 Model B 复核。
"""
from __future__ import annotations

MIXED_MIN_SHARE = 0.15
KANA_MIN_SHARE = 0.05
SCRIPT_MIN_SHARE = 0.15

_SCRIPT_LANG = {"latin": "en", "han": "zh", "kana": "ja", "hangul": "ko"}


def _script_of(ch):
    o = ord(ch)
    if ("A" <= ch <= "Z") or ("a" <= ch <= "z"):
        return "latin"
    if 0x3040 <= o <= 0x309F or 0x30A0 <= o <= 0x30FF or 0x31F0 <= o <= 0x31FF \
            or 0xFF66 <= o <= 0xFF9F:
        return "kana"
    if 0xAC00 <= o <= 0xD7AF or 0x1100 <= o <= 0x11FF or 0x3130 <= o <= 0x318F:
        return "hangul"
    if (0x4E00 <= o <= 0x9FFF) or (0x3400 <= o <= 0x4DBF) or (0x20000 <= o <= 0x2A6DF) \
            or (0xF900 <= o <= 0xFAFF):
        return "han"
    # 全角拉丁字母按拉丁处理
    if 0xFF21 <= o <= 0xFF3A or 0xFF41 <= o <= 0xFF5A:
        return "latin"
    return None


def script_counts(text):
    """统计一段文本的脚本字符数 {latin, han, kana, hangul}（不含标点/数字）。"""
    counts = {"latin": 0, "han": 0, "kana": 0, "hangul": 0}
    for ch in str(text or ""):
        s = _script_of(ch)
        if s:
            counts[s] += 1
    return counts


def detect_lang(text, default="en"):
    """句级语种判定 → `{lang, mixed, probs, counts}`（probs 按 en/zh/ja/ko 归一）。"""
    counts = script_counts(text)
    total = sum(counts.values())
    if total == 0:
        return {"lang": default, "mixed": False, "probs": {}, "counts": counts}
    latin = counts["latin"] / total
    han = counts["han"] / total
    kana = counts["kana"] / total
    hangul = counts["hangul"] / total
    ja_share = kana + (han if kana >= KANA_MIN_SHARE else 0.0)
    zh_share = 0.0 if kana >= KANA_MIN_SHARE else han
    shares = {"en": latin, "zh": zh_share, "ja": ja_share, "ko": hangul}
    lang = default
    if kana >= KANA_MIN_SHARE:
        lang = "ja"
    elif hangul >= SCRIPT_MIN_SHARE:
        lang = "ko"
    elif han >= SCRIPT_MIN_SHARE and han >= latin:
        lang = "zh"
    elif latin >= SCRIPT_MIN_SHARE:
        lang = "en"
    else:
        # 都不足阈值：取份额最大者
        lang = max(shares.items(), key=lambda kv: kv[1])[0]
    ranked = sorted(shares.values(), reverse=True)
    mixed = len(ranked) >= 2 and ranked[1] >= MIXED_MIN_SHARE and ranked[0] >= MIXED_MIN_SHARE
    probs = {k: round(v, 4) for k, v in shares.items() if v > 0}
    return {"lang": lang, "mixed": bool(mixed), "probs": probs, "counts": counts}


def normalize_lang(code):
    """把外部语言参数归一为 en/zh/ja/ko/None。"""
    c = str(code or "").strip().lower()
    if not c or c in ("auto", "自动检测"):
        return None
    alias = {
        "zh": "zh", "zh-cn": "zh", "zh-tw": "zh", "zh-hans": "zh", "zh-hant": "zh",
        "cn": "zh", "chinese": "zh", "中文": "zh", "汉语": "zh",
        "en": "en", "en-us": "en", "en-gb": "en", "english": "en", "英语": "en", "英文": "en",
        "ja": "ja", "jp": "ja", "ja-jp": "ja", "japanese": "ja", "日语": "ja", "日本語": "ja",
        "ko": "ko", "kr": "ko", "ko-kr": "ko", "korean": "ko", "韩语": "ko", "한국어": "ko",
    }
    if c in alias:
        return alias[c]
    base = c.split("-")[0].split("_")[0]
    return alias.get(base, c if len(base) == 2 else None)