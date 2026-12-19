# -*- coding: utf-8 -*-
# @version 4.26.1
"""节点 11：文本仲裁稀疏补丁——只改有分歧的句子，其余句子原样保留。

输入：chunk（带 chunkId/hash）、主引擎结果 res_a、分歧检测结果（可现算）、
辅引擎结果 res_b、预算 `max_spans`（= strategy.budget.maxArbitratePerChunk）。
输出：新 ChunkResult 副本（不原地改 res_a），`patches` 记录每一处改动：

    {"index": 3, "startMs": 1200, "endMs": 3400, "action": "replace"|"drop",
     "winner": "A"|"B"|None, "reason": "<sop reason>", "from": "...", "to": "...",
     "engineB": "cloud:whisper-1@host"}

预算之外的 span 不送 B（记一条 `action="skipped", reason="budget"`），
所以一次仲裁的 B 调用次数/改写条数严格 ≤ `max_spans`（默认 1）。
B 结果缺失或时间对不上时保 A（`action="keep"`），绝不凭空造文本。
"""
from __future__ import annotations

import copy

from features.transcribe.agent import disagree as disagree_mod
from features.transcribe.agent import sop as sop_mod

HALLU_FLAGS = ("hallucination", "low_confidence", "mixed")


def _overlap_ms(a, b):
    return max(0, min(int(a.get("endMs") or 0), int(b.get("endMs") or 0))
               - max(int(a.get("startMs") or 0), int(b.get("startMs") or 0)))


def _pick_b_segment(seg_a, segs_b):
    """在 B 的 segments 里找与 A 句子重叠最多的那个（同区间对应同一句话）。"""
    best, best_ov = None, 0
    for sb in segs_b or []:
        ov = _overlap_ms(seg_a, sb)
        if ov > best_ov:
            best, best_ov = sb, ov
    if best is None:
        return None
    dur = max(1, int(seg_a.get("endMs") or 0) - int(seg_a.get("startMs") or 0))
    if best_ov / float(dur) < 0.25:
        return None
    return best


def _chunk_lang(res_a, lang=None):
    if lang:
        return str(lang).lower()[:2]
    lp = (res_a or {}).get("langProbs") or {}
    if lp:
        top = max(lp.items(), key=lambda kv: kv[1])
        return str(top[0]).lower()[:2]
    return "en"


def arbitrate_chunk(res_a, res_b, *, topology="cascade", terms=(), max_spans=1,
                    lang=None, track=None, chunk_duration_ms=0, engine_b=None,
                    spans=None):
    """产出带稀疏补丁的新 ChunkResult；res_a 不被修改。"""
    out = copy.deepcopy(res_a)
    patches = list(out.get("patches") or [])
    if spans is None:
        spans = disagree_mod.detect_spans(
            res_a, lang=lang, track=track, chunk_duration_ms=chunk_duration_ms)
    if not spans.get("needs_b"):
        out["patches"] = patches
        return out
    budget = max(0, int(max_spans if max_spans is not None else 1))
    segs_a = list(res_a.get("segments") or [])
    segs_b = list((res_b or {}).get("segments") or [])
    chunk_lang = _chunk_lang(res_a, lang)
    edits = []      # (index, new_seg | None, patch)
    for rank, sp in enumerate(spans["spans"]):
        idx = sp.get("index")
        if rank >= budget:
            patches.append({"index": idx, "startMs": sp.get("startMs", 0),
                            "endMs": sp.get("endMs", 0), "action": "skipped",
                            "winner": None, "reason": "budget", "from": None, "to": None,
                            "engineB": engine_b})
            continue
        if idx is None and sp.get("reason") == "plot":
            # 整块剧情复核：不逐句改写（稀疏原则），仅在 B 存在时记录一次调用
            patches.append({"index": None, "startMs": sp.get("startMs", 0),
                            "endMs": sp.get("endMs", 0), "action": "keep",
                            "winner": "A", "reason": "plot_review_a_kept", "from": None,
                            "to": None, "engineB": engine_b})
            continue
        if not (0 <= int(idx) < len(segs_a)):
            continue
        seg_a = segs_a[int(idx)]
        seg_b = _pick_b_segment(seg_a, segs_b)
        if seg_b is None:
            edits.append((int(idx), None, {
                "index": int(idx), "startMs": seg_a.get("startMs", 0),
                "endMs": seg_a.get("endMs", 0), "action": "keep", "winner": "A",
                "reason": "b_no_overlap", "from": seg_a.get("text"), "to": None,
                "engineB": engine_b}))
            continue
        seg_lang = str(seg_a.get("lang") or chunk_lang)
        if sp.get("reason") == "mixed":
            seg_lang = str(seg_b.get("lang") or seg_a.get("lang") or chunk_lang)
        if not seg_lang:
            seg_lang = chunk_lang
        decision = sop_mod.arbitrate_span(
            seg_lang, seg_a, seg_b, terms=terms, topology=topology)
        base_patch = {"index": int(idx), "startMs": seg_a.get("startMs", 0),
                      "endMs": seg_a.get("endMs", 0), "action": decision["action"],
                      "winner": decision["winner"], "reason": decision["reason"],
                      "from": seg_a.get("text"), "to": decision["text"] or None,
                      "engineB": engine_b}
        if decision["action"] == "replace":
            new_seg = copy.deepcopy(seg_a)
            new_seg["text"] = decision["text"]
            new_seg["words"] = []
            if seg_b.get("confidence") is not None:
                new_seg["confidence"] = seg_b.get("confidence")
            new_seg["avgLogprob"] = seg_b.get("avgLogprob")
            new_seg["noSpeechProb"] = seg_b.get("noSpeechProb")
            new_flags = [f for f in (seg_a.get("flags") or []) if f not in HALLU_FLAGS]
            for f in (seg_b.get("flags") or []):
                if f in ("low_confidence", "mixed") and f not in new_flags:
                    new_flags.append(f)
            new_flags.append("patched")
            new_seg["flags"] = sorted(set(new_flags))
            new_seg["lang"] = seg_b.get("lang") or seg_a.get("lang")
            edits.append((int(idx), new_seg, base_patch))
        elif decision["action"] == "drop":
            edits.append((int(idx), "DROP", base_patch))
        else:
            edits.append((int(idx), None, base_patch))

    # 从后往前应用，避免删除句子导致下标漂移
    new_segs = list(segs_a)
    for idx, new_seg, patch in sorted(edits, key=lambda e: -e[0]):
        if new_seg == "DROP":
            if 0 <= idx < len(new_segs):
                new_segs.pop(idx)
        elif new_seg is not None:
            new_segs[idx] = new_seg
    patches.extend(patch for _i, _n, patch in edits)
    out["segments"] = new_segs
    out["patches"] = patches
    return out