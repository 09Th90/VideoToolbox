# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 8：双模分流——分歧判定（只把有分歧的 span 送 Model B，不整块重跑）。

触发 Model B 的信号（任一命中即把该句/块列为分歧 span）：
1. `hallucination`：命中幻觉套话或音乐标记（静音/纯音乐段凭空吐词）；
2. `low_confidence`：avg_logprob / no_speech_prob / 词置信度低于阈值；
3. `mixed`：句级 LID 混杂（两种脚本份额都 ≥15%）或句语种与块主语言不一致；
4. `PLOT`：剧情轨（多说话人/高重叠/低密度，见 tracks.py）整块送辅引擎复核。

span 按严重度排序（hallucination > low_confidence > mixed > plot），
仲裁器在 `maxArbitratePerChunk` 预算内只处理最靠前的若干条。
"""
from __future__ import annotations

from features.transcribe.agent import lid as lid_mod

SEVERITY = {"hallucination": 0, "low_confidence": 1, "mixed": 2, "plot": 3}


def detect_spans(res_a, *, lang=None, track=None, chunk_duration_ms=0):
    """扫描主引擎块结果 → `{needs_b, spans: [{index,startMs,endMs,reason,text}], reasons}`。"""
    spans = []
    segs = (res_a or {}).get("segments") or []
    chunk_lang = (lang or "").lower()[:2] or None
    for i, seg in enumerate(segs):
        flags = set(seg.get("flags") or [])
        text = str(seg.get("text") or "")
        st, en = int(seg.get("startMs") or 0), int(seg.get("endMs") or 0)
        reason = None
        if "hallucination" in flags:
            reason = "hallucination"
        elif "low_confidence" in flags:
            reason = "low_confidence"
        else:
            info = lid_mod.detect_lang(text, default=chunk_lang or "en")
            mismatch = bool(chunk_lang and info.get("lang") and info["lang"] != chunk_lang
                            and (info.get("probs") or {}).get(info["lang"], 0.0) >= 0.5)
            if "mixed" in flags or info.get("mixed") or mismatch:
                reason = "mixed"
        if reason:
            spans.append({"index": i, "startMs": st, "endMs": en, "reason": reason,
                          "text": text[:160]})
    if track == "PLOT" and not spans and segs:
        st = int(segs[0].get("startMs") or 0)
        en = int(segs[-1].get("endMs") or chunk_duration_ms or 0)
        spans.append({"index": None, "startMs": st, "endMs": en, "reason": "plot",
                      "text": ""})
    spans.sort(key=lambda s: (SEVERITY.get(s["reason"], 9),
                              -1 if s["index"] is None else s["index"]))
    reasons = sorted(set(s["reason"] for s in spans))
    return {"needs_b": bool(spans), "spans": spans, "reasons": reasons}