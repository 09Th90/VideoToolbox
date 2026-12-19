# -*- coding: utf-8 -*-
# @version 4.26.1
"""节点 10：三语（en / ja / ko，及中文）仲裁 SOP —— 确定性裁决口径。

输入同一时间窗内两个候选片段（A=主引擎，B=辅引擎），输出裁决动作：

    {"action": "keep" | "replace" | "drop", "winner": "A" | "B" | None,
     "reason": "<code>", "text": "<最终文本>"}

裁决顺序（越靠前越硬）：
1. **幻觉**：A 带 hallucination 标记而 B 没有 → replace；两者都幻觉 → drop；
2. **一致**：按语种规整（en 忽略大小写/标点/空白；CJK 去标点空白）后相同 → keep(A)
   （A 的标点更完整时保留 A；完全相同则 A）；
3. **热词命中**：命中热词更多的候选胜（三语通用，hotword 是硬事实）；
4. **语种 SOP**：
   - en：句子更完整（以句末标点结尾）者胜 → 无缩水（不全大写）→ 置信度高者 →
     consensus 下 B 需领先 `margin` 才替换，否则 A；
   - zh / ja：信息量更大（有效字符多）者胜（不丢汉字/假名），差距 ≤1 字看置信度；
   - ko：长度差 ≤3 音节时看置信度，否则更完整（更长）者胜；
5. 仍平手 → keep(A)（保持主引擎基线，避免无依据抖动）。

`topology="consensus"` 时第 4 步 B 需领先置信度 `margin`（默认 0.08）才允许替换；
`topology="cascade"` 下按上述规则直接裁决。
"""
from __future__ import annotations

from features.transcribe.agent import hotwords as hotwords_mod

SENTENCE_END = ("。", "！", "？", "!", "?", ".", "…")
_PUNCT = " \t\r\n,.;:!?，。、；：！？…\"'“”‘’()（）[]【】-—"


def _norm_common(text):
    out = []
    for ch in str(text or ""):
        if ch in _PUNCT:
            continue
        out.append(ch.lower() if "A" <= ch <= "Z" else ch)
    return "".join(out)


def _info_len(text):
    return len(_norm_common(text))


def _conf(seg):
    try:
        v = seg.get("confidence")
        return float(v) if v is not None else 0.0
    except (TypeError, ValueError, AttributeError):
        return 0.0


def _has_flag(seg, flag):
    return flag in (seg.get("flags") or []) if isinstance(seg, dict) else False


def _text(seg):
    return str((seg or {}).get("text") or "").strip() if isinstance(seg, dict) else ""


def _ends_sentence(text):
    t = str(text or "").rstrip()
    return bool(t) and t.endswith(SENTENCE_END)


def _shouting(text):
    letters = [c for c in str(text or "") if c.isalpha()]
    if len(letters) < 6:
        return False
    upper = sum(1 for c in letters if c.isupper())
    return upper / float(len(letters)) > 0.7


def arbitrate_span(lang, seg_a, seg_b, *, terms=(), topology="cascade", margin=0.08):
    """裁决一个分歧 span。seg_a / seg_b 为 `{text, confidence, flags}` 或 None。"""
    a_text = _text(seg_a)
    b_text = _text(seg_b)
    lang = str(lang or "en").lower()[:2]
    if not b_text:
        if not a_text:
            return {"action": "drop", "winner": None, "reason": "both_empty", "text": ""}
        if _has_flag(seg_a, "hallucination"):
            return {"action": "drop", "winner": None, "reason": "hal_a_only", "text": ""}
        return {"action": "keep", "winner": "A", "reason": "no_candidate_b", "text": a_text}
    if not a_text:
        if _has_flag(seg_b, "hallucination"):
            return {"action": "drop", "winner": None, "reason": "hal_b_only", "text": ""}
        return {"action": "replace", "winner": "B", "reason": "a_empty", "text": b_text}

    a_hal = _has_flag(seg_a, "hallucination")
    b_hal = _has_flag(seg_b, "hallucination")
    if a_hal and b_hal:
        return {"action": "drop", "winner": None, "reason": "both_hallucination", "text": ""}
    if a_hal and not b_hal:
        return {"action": "replace", "winner": "B", "reason": "a_hallucination", "text": b_text}
    if b_hal and not a_hal:
        return {"action": "keep", "winner": "A", "reason": "b_hallucination", "text": a_text}

    na, nb = _norm_common(a_text), _norm_common(b_text)
    if na == nb:
        # 规整后一致：保留句读更完整的那个（平手保 A）
        if _ends_sentence(b_text) and not _ends_sentence(a_text):
            return {"action": "replace", "winner": "B", "reason": "agree_more_punct", "text": b_text}
        return {"action": "keep", "winner": "A", "reason": "agree", "text": a_text}

    ca, cb = _conf(seg_a), _conf(seg_b)
    hits_a = len(hotwords_mod.find_terms(a_text, terms))
    hits_b = len(hotwords_mod.find_terms(b_text, terms))
    if hits_a != hits_b:
        if hits_b > hits_a:
            return {"action": "replace", "winner": "B", "reason": "hotword", "text": b_text}
        return {"action": "keep", "winner": "A", "reason": "hotword", "text": a_text}

    if lang == "en":
        a_end, b_end = _ends_sentence(a_text), _ends_sentence(b_text)
        if a_end != b_end:
            win_b = b_end
            return ({"action": "replace", "winner": "B", "reason": "en_completeness", "text": b_text}
                    if win_b else
                    {"action": "keep", "winner": "A", "reason": "en_completeness", "text": a_text})
        a_sh, b_sh = _shouting(a_text), _shouting(b_text)
        if a_sh != b_sh:
            return ({"action": "keep", "winner": "A", "reason": "en_casing", "text": a_text}
                    if b_sh else
                    {"action": "replace", "winner": "B", "reason": "en_casing", "text": b_text})
        if cb >= ca + (margin if topology == "consensus" else 0.0) and cb > ca:
            return {"action": "replace", "winner": "B", "reason": "en_confidence", "text": b_text}
        return {"action": "keep", "winner": "A", "reason": "en_prefer_a", "text": a_text}

    if lang == "ko":
        la, lb = _info_len(a_text), _info_len(b_text)
        if abs(la - lb) > 3:
            if lb > la:
                return {"action": "replace", "winner": "B", "reason": "ko_completeness", "text": b_text}
            return {"action": "keep", "winner": "A", "reason": "ko_completeness", "text": a_text}
        need = margin if topology == "consensus" else 0.0
        if cb > ca + need:
            return {"action": "replace", "winner": "B", "reason": "ko_confidence", "text": b_text}
        return {"action": "keep", "winner": "A", "reason": "ko_prefer_a", "text": a_text}

    # zh / ja（以及未识别的 CJK 语种）：信息量优先，差 ≤1 字看置信度
    la, lb = _info_len(a_text), _info_len(b_text)
    if lb >= la + 2:
        return {"action": "replace", "winner": "B", "reason": "cjk_info", "text": b_text}
    if la >= lb + 2:
        return {"action": "keep", "winner": "A", "reason": "cjk_info", "text": a_text}
    need = margin if topology == "consensus" else 0.0
    if cb > ca + need:
        return {"action": "replace", "winner": "B", "reason": "cjk_confidence", "text": b_text}
    return {"action": "keep", "winner": "A", "reason": "cjk_prefer_a", "text": a_text}