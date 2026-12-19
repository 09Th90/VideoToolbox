# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 15：轨道归类聚合（PLOT / COMMENTARY / MIXED）与行级汇总。

轨道判定（规则版，确定性；后续可替换为分类模型而不改接口）：

| 条件                                           | 轨道        |
|------------------------------------------------|-------------|
| 块内出现 ≥2 个说话人簇 / overlap_ratio ≥ 0.3    | PLOT（剧情）|
| 语速 < 2 字/秒 且 人声占比 < 0.45               | PLOT（对白）|
| 语速 ≥ 4 字/秒（CJK）或 ≥ 8（拉丁）且 人声占比 ≥ 0.6 | COMMENTARY（口播）|
| 其余                                            | MIXED       |

聚合顺序：按 chunk 原始序号 → 块内行按 (startMs, endMs) 排序 → 全局连续编号 id=1..N。
每行继承块的 `track` 与块级声纹归属（`speakerId / simScore / cluster`）。
"""
from __future__ import annotations

import re

TRACKS = ("PLOT", "COMMENTARY", "MIXED")
_LATIN_RE = re.compile(r"[A-Za-z]")


def _visible_len(text):
    return len("".join(str(text or "").split()))


def _cps(text, duration_sec):
    if duration_sec <= 0:
        return 0.0
    return _visible_len(text) / float(duration_sec)


def _is_latin(text):
    letters = [c for c in str(text or "") if c.isalpha()]
    if not letters:
        return False
    latin = sum(1 for c in letters if _LATIN_RE.match(c))
    return latin / float(len(letters)) >= 0.6


def classify_chunk_track(chunk, segments, speaker_ids=None, lang=None):
    """判定一个 chunk 的轨道类型（PLOT / COMMENTARY / MIXED）。"""
    segs = [s for s in (segments or []) if str(s.get("text") or "").strip()]
    text = "".join(str(s.get("text") or "") for s in segs)
    dur = float((chunk or {}).get("durationSec") or 0.0)
    meta = (chunk or {}).get("prefilter") or {}
    speech_ratio = float(meta.get("speechRatio") or 0.0)
    overlap_ratio = float(meta.get("overlapRatio") or 0.0)
    speakers = {s for s in (speaker_ids or []) if s and not str(s).startswith("unknown")}
    if len(speakers) >= 2:
        return "PLOT"
    if overlap_ratio >= 0.3:
        return "PLOT"
    cps = _cps(text, dur)
    latin = _is_latin(text) or str(lang or "").lower()[:2] == "en"
    dense_thr = 8.0 if latin else 4.0
    if cps >= dense_thr and speech_ratio >= 0.6:
        return "COMMENTARY"
    if cps < 2.0 and speech_ratio < 0.45:
        return "PLOT"
    return "MIXED"


def apply_chunk_attrs(rows, track, vp_entry=None):
    """给一个 chunk 切出的字幕行写入 track 与声纹归属（原地修改并返回）。"""
    for r in rows:
        r["track"] = track
        if vp_entry:
            r["speakerId"] = vp_entry.get("speakerId")
            r["simScore"] = vp_entry.get("simScore")
            r["cluster"] = vp_entry.get("cluster")
        else:
            r.setdefault("speakerId", None)
            r.setdefault("simScore", None)
            r.setdefault("cluster", None)
    return rows


def aggregate_chunks(chunk_outputs):
    """chunk_outputs: [{chunkId, index, startMs, track, voiceprint, rows: [...]}]。

    返回全局排序并编号的字幕行列表（每行含 schemaVersion / id / startMs / endMs /
    text / lang / chunkId / engine / track / speakerId / simScore / cluster / flags）。
    """
    flat = []
    for co in sorted(chunk_outputs, key=lambda c: int(c.get("index") or 0)):
        rows = sorted(co.get("rows") or [], key=lambda r: (int(r["startMs"]), int(r["endMs"])))
        for r in rows:
            row = {
                "schemaVersion": 1,
                "id": 0,
                "startMs": int(r["startMs"]),
                "endMs": int(max(r["endMs"], r["startMs"] + 1)),
                "text": str(r["text"]).strip(),
                "lang": r.get("lang"),
                "chunkId": co["chunkId"],
                "engine": r.get("engine") or co.get("engine") or "local",
                "track": r.get("track") or co.get("track") or "MIXED",
                "speakerId": r.get("speakerId"),
                "simScore": r.get("simScore"),
                "cluster": r.get("cluster"),
                "flags": sorted(set(r.get("flags") or [])),
            }
            flat.append(row)
    flat.sort(key=lambda r: (r["startMs"], r["endMs"]))
    for i, row in enumerate(flat, 1):
        row["id"] = i
    return flat


def track_summary(rows):
    """统计各轨道行数，写进 bill.byNode['15']。"""
    out = {t: 0 for t in TRACKS}
    for r in rows:
        t = r.get("track") or "MIXED"
        if t in out:
            out[t] += 1
    return out