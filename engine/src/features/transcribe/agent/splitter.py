# -*- coding: utf-8 -*-
# @version 4.26.1
"""节点 12：多信号智能断句（词级时间戳 + 停顿 + 标点 + 语种字符/语速上限）。

输入是 ASR 的 segments（带 words 词级时间戳）；输出是**可直接上屏的一行行
字幕**（不依赖任何 LLM 的 `<br>` 断句，确定性、可复现、0 Token）。

断句信号：
1. 停顿：相邻词间隔 ≥ `PAUSE_SPLIT_MS`（350ms）；
2. 标点：行尾句读（.?!。？！…,，;；:：）；
3. 语种上限（字符数 / 每秒字符数，按句级 LID 语种取值）：
   en 42/17，zh 16/9，ja 16/9，ko 18/10；
4. 禁断规则：
   - en：行尾不落冠词/介词/连词（the/a/of/to/and/in/on/for/with/is/are/was/were…），
     行首不接标点；
   - ja：行首不接助词（は/が/を/に/で/と/も/の/へ/や/ね/よ/か/から/まで/より）；
   - ko：行首不接助词/词尾（은/는/이/가/을/를/에/와/과/도/로/만/의/에서）；
   - 任何语种：行首不接句末标点（。，、？！.,!?;:）。
超上限仍无法断开时硬切（连续超长无标点长句），标 `overlong` 标记。
"""
from __future__ import annotations

from features.transcribe.agent import lid as lid_mod

PAUSE_SPLIT_MS = 350

LIMITS = {
    "en": {"max_chars": 42, "max_cps": 17.0},
    "zh": {"max_chars": 16, "max_cps": 9.0},
    "ja": {"max_chars": 16, "max_cps": 9.0},
    "ko": {"max_chars": 18, "max_cps": 10.0},
}
DEFAULT_LIMIT = LIMITS["en"]

#: 行尾不宜悬空的英文功能词（冠词/介词/连词/系动词）。
EN_BAD_END = {
    "the", "a", "an", "of", "to", "and", "or", "but", "in", "on", "at", "for",
    "with", "from", "by", "as", "is", "are", "was", "were", "be", "been", "am",
    "that", "this", "these", "those", "my", "your", "our", "their", "his", "her",
    "its", "i", "we", "you", "they", "he", "she", "it", "will", "would", "can",
    "could", "should", "have", "has", "had", "not", "no", "so", "if", "than",
}
#: 行首不宜出现的日文助词。
JA_BAD_START = ("は", "が", "を", "に", "で", "と", "も", "の", "へ", "や", "ね", "よ",
                "か", "から", "まで", "より", "って", "ば", "たら", "なら", "です", "ます")
#: 行首不宜出现的韩文助词/词尾。
KO_BAD_START = ("은", "는", "이", "가", "을", "를", "에", "에서", "와", "과", "도", "로",
                "으로", "만", "까지", "부터", "의", "께서", "요", "다")
#: 行首不宜出现的标点。
BAD_START_PUNCT = set("。，、？！.,!?;:：；）)」』】]…ー～~")
#: 句读（行尾出现即视为软切点）。
SENTENCE_PUNCT = set("。！？!?…")
CLAUSE_PUNCT = set("，,；;：:、")
SOFT_PUNCT = SENTENCE_PUNCT | CLAUSE_PUNCT | set(".")


def _limit_for(lang):
    return LIMITS.get(str(lang or "en").lower()[:2], DEFAULT_LIMIT)


def _visible_len(text):
    return len("".join(str(text or "").split()))


def _join_tokens(tokens, lang):
    out = ""
    latin = lang not in ("zh", "ja")
    for t in tokens:
        raw = str(t.get("text") or "")
        if not out:
            out = raw.lstrip() if not latin else raw
            continue
        if latin and not out.endswith(" ") and not raw.startswith(" "):
            out += " "
        out += raw
    return out.strip()


def _bad_break(tokens, cut_idx, lang):
    """在 tokens[cut_idx-1] 与 tokens[cut_idx] 之间断开是否违反禁断规则。"""
    if cut_idx <= 0 or cut_idx >= len(tokens):
        return False
    prev_t = str(tokens[cut_idx - 1].get("text") or "").strip()
    next_t = str(tokens[cut_idx].get("text") or "").strip()
    if not next_t:
        return False
    if next_t[0] in BAD_START_PUNCT:
        return True
    if lang == "en":
        last_word = prev_t.lower().strip(".,!?;:\"'()[]")
        return last_word in EN_BAD_END
    if lang == "ja":
        return any(next_t.startswith(p) for p in JA_BAD_START)
    if lang == "ko":
        return any(next_t.startswith(p) for p in KO_BAD_START)
    return False


def _split_by_words(seg, lang, offset_ms, limit, base_flags):
    words = [w for w in (seg.get("words") or []) if str(w.get("text") or "").strip()]
    if not words:
        return None
    max_chars = int(limit["max_chars"])
    max_cps = float(limit["max_cps"])
    lines = []
    cur = []
    cur_chars = 0
    cur_start = None
    cur_prev_end = None

    def _flush(end_ms, flag=None):
        nonlocal cur, cur_chars, cur_start, cur_prev_end
        if not cur:
            return
        text = _join_tokens(cur, lang)
        if text:
            s = cur_start if cur_start is not None else int(cur[0].get("startMs") or 0)
            e = max(int(end_ms or 0), int(s) + 1)
            flags = list(base_flags)
            if _visible_len(text) > max_chars:
                flags.append("overlong")
            if flag:
                flags.append(flag)
            lines.append({"startMs": int(s) + offset_ms, "endMs": int(e) + offset_ms,
                          "text": text, "lang": lang, "flags": sorted(set(flags))})
        cur = []
        cur_chars = 0
        cur_start = None
        cur_prev_end = None

    n = len(words)
    for i, w in enumerate(words):
        wt = str(w.get("text") or "")
        ws = int(w.get("startMs") or 0)
        we = int(w.get("endMs") if w.get("endMs") is not None else ws)
        if cur and cur_prev_end is not None:
            gap = ws - cur_prev_end
            dur_sec = max(0.05, (cur_prev_end - cur_start) / 1000.0) if cur_start is not None else 0.05
            cps = cur_chars / dur_sec
            prev_text = str(cur[-1].get("text") or "").strip()
            ends_punct = bool(prev_text) and prev_text[-1] in SOFT_PUNCT
            pause = gap >= PAUSE_SPLIT_MS
            over_chars = cur_chars >= max_chars
            over_cps = cps >= max_cps and cur_chars >= 4
            want_cut = over_chars or (
                (pause or ends_punct or (cur_chars >= 6 and over_cps)) and cur_chars >= 3)
            if want_cut:
                hard = over_chars
                blocked = _bad_break(cur + [w], len(cur), lang)
                if hard or not blocked or cur_chars >= int(max_chars * 1.25):
                    _flush(cur_prev_end)
        if not cur:
            cur_start = ws
            cur = [w]
            cur_chars = _visible_len(wt)
            cur_prev_end = we
        else:
            cur.append(w)
            cur_chars += _visible_len(wt)
            cur_prev_end = max(cur_prev_end or 0, we)
        # 连续超长无标点（达到 1.5× 上限）强制断开，防一条字幕撑爆
        if cur_chars >= int(max_chars * 1.5) and len(cur) > 1:
            _flush(cur_prev_end, "forced")
    _flush(cur_prev_end)
    return lines


def _split_plain_text(seg, lang, offset_ms, limit, base_flags):
    """无词级时间戳的兜底：按句读切分后按字符比例分摊时间。"""
    text = str(seg.get("text") or "").strip()
    start = int(seg.get("startMs") or 0)
    end = int(seg.get("endMs") if seg.get("endMs") is not None else start)
    if not text:
        return []
    max_chars = int(limit["max_chars"])
    pieces, buf = [], ""
    for ch in text:
        buf += ch
        if ch in SENTENCE_PUNCT:
            pieces.append(buf.strip())
            buf = ""
    if buf.strip():
        pieces.append(buf.strip())
    lines = []
    total_chars = max(1, sum(_visible_len(p) for p in pieces))
    cursor = start
    span = max(1, end - start)
    for piece in pieces:
        if _visible_len(piece) <= max_chars:
            chunks = [piece]
        else:
            chunks = [piece[i:i + max_chars] for i in range(0, len(piece), max_chars)]
        for ch in chunks:
            if not ch.strip():
                continue
            share = span * (_visible_len(ch) / float(total_chars))
            e = min(end, max(cursor + 1, cursor + int(round(share))))
            flags = list(base_flags)
            if _visible_len(ch) > max_chars:
                flags.append("overlong")
            lines.append({"startMs": cursor + offset_ms, "endMs": e + offset_ms,
                          "text": ch.strip(), "lang": lang, "flags": sorted(set(flags))})
            cursor = e
    return lines


def split_segments(segments, lang="en", offset_ms=0, default_lang=None):
    """把一个 chunk 的 ASR segments 切成字幕行列表（毫秒为 chunk 相对 + offset_ms）。"""
    limit = _limit_for(lang)
    out = []
    for seg in segments or []:
        seg_lang = str(seg.get("lang") or lang or default_lang or "en")
        base_flags = list(seg.get("flags") or [])
        lines = _split_by_words(seg, seg_lang, offset_ms, limit, base_flags)
        if lines is None:
            lines = _split_plain_text(seg, seg_lang, offset_ms, limit, base_flags)
        for ln in lines:
            info = lid_mod.detect_lang(ln["text"], default=seg_lang)
            ln["lang"] = info["lang"] or seg_lang
            if info["mixed"]:
                ln["flags"] = sorted(set(list(ln["flags"]) + ["mixed"]))
            if ln["endMs"] <= ln["startMs"]:
                ln["endMs"] = ln["startMs"] + 200
            out.append(ln)
    out.sort(key=lambda r: (r["startMs"], r["endMs"]))
    return out