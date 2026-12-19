# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 13 / 14：声纹并行流 + 角色绑定（与 ASR 共享同一份 16k PCM）。

与旧链 `filter_srt` 的差别：旧链走完 ASR 后**再把整段媒体二次解码**成 PCM 提声纹；
新链在节点 2 解出的 16k 单声道 PCM 上直接同时喂给转写流与声纹流，互不等待，
在节点 15 按 `chunkId` 汇合（每个 chunk 出一条 `{speakerId, simScore, cluster}`，
该块的字幕行继承同一归属）。

算法全部复用 `features.voiceprint.speaker_voiceprint`：
- `cluster_cues`：两遍聚类 + 歧义拒分 + 近重复簇合并；
- `score_clusters`：簇内成员音频拼接后提一个向量，与模板（可多模板）取最大余弦；
- `resolve_thresholds`：显式 > selection.json 全局覆盖 > 模板 calib > 出厂 0.55/0.45。

角色绑定（`speakerId`）：
- 相似度 ≥ threshold → `"host"`（主播/目标声纹）；
- 相似度 < low → `"other:<簇号>"`（其它说话人簇）；
- 落在 [low, threshold) 存疑区或无法提向量 → `"uncertain:<簇号>"` / `"unknown"`。
precision / recall 的保留/待复核语义在 TS 侧按 `simScore` 重算（`refilterFromJsonl`）。
"""
from __future__ import annotations

import math
from types import SimpleNamespace

from features.transcribe.agent import prefilter as prefilter_mod

MIN_CUE_SEC = 0.2


def _norm_score(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if f != f or math.isinf(f):
        return None
    return round(max(-1.0, min(1.0, f)), 4)


def run_voiceprint_stream(pcm, chunks, templates, *, encoder=None,
                          threshold=None, low=None, sample_rate=16000):
    """在整段 16k PCM 上跑声纹并行流。

    返回 `{"chunks": {chunkId: {speakerId, simScore, cluster, template}},
          "threshold", "low", "thresholdSource", "degraded"}`。
    `templates` 可为模板名列表 / 模板 dict 列表 / 单个模板；空则返回空映射并
    标 degraded=`no-voiceprint-templates`。
    """
    from features.voiceprint import speaker_voiceprint as vp  # noqa: PLC0415
    out = {"chunks": {}, "threshold": None, "low": None,
           "thresholdSource": None, "degraded": None}
    tpls_raw = templates
    if not tpls_raw:
        out["degraded"] = "no-voiceprint-templates"
        return out
    try:
        tpl_list = vp._as_template_list(tpls_raw)
    except Exception as exc:  # noqa: BLE001 - 模板缺失/损坏都按降级处理
        out["degraded"] = "voiceprint-template-error: %s" % str(exc)[:120]
        return out
    if not tpl_list:
        out["degraded"] = "no-voiceprint-templates"
        return out
    try:
        thr, lo, src = vp.resolve_thresholds(
            tpls_raw, override={"threshold": threshold, "low": low})
    except Exception as exc:  # noqa: BLE001
        out["degraded"] = "voiceprint-threshold-error: %s" % str(exc)[:120]
        return out
    out.update({"threshold": round(float(thr), 4), "low": round(float(lo), 4),
                "thresholdSource": src})

    eligible = []
    for ch in chunks or []:
        meta = ch.get("prefilter") or {}
        if meta and meta.get("kind") not in (None, "speech"):
            continue
        if float(ch.get("durationSec") or 0.0) < MIN_CUE_SEC:
            continue
        eligible.append(ch)
    if not eligible:
        return out

    try:
        enc = encoder or vp.VoiceprintEncoder()
    except Exception as exc:  # noqa: BLE001 - 模型缺失 → 降级，不影响转写
        out["degraded"] = "voiceprint-encoder-unavailable: %s" % str(exc)[:120]
        return out

    objs = [SimpleNamespace(start=int(c["startMs"]), end=int(c["endMs"]), speaker="")
            for c in eligible]
    try:
        labels, _sizes = vp.cluster_cues(pcm, objs, encoder=enc, sample_rate=sample_rate)
        scores = vp.score_clusters(pcm, objs, labels, tpl_list, encoder=enc,
                                   sample_rate=sample_rate)
    except Exception as exc:  # noqa: BLE001
        out["degraded"] = "voiceprint-stream-error: %s" % str(exc)[:120]
        return out

    mapping = {}
    for ch, lab in zip(eligible, labels):
        lab = int(lab)
        if lab < 0:
            mapping[ch["chunkId"]] = {"speakerId": "unknown", "simScore": None,
                                      "cluster": None, "template": None}
            continue
        info = scores.get(str(lab)) or {}
        sc = _norm_score(info.get("score"))
        cluster = "c%d" % lab
        if sc is None:
            sid = "uncertain:%s" % cluster
        elif sc >= float(thr):
            sid = "host"
        elif sc < float(lo):
            sid = "other:%s" % cluster
        else:
            sid = "uncertain:%s" % cluster
        mapping[ch["chunkId"]] = {"speakerId": sid, "simScore": sc, "cluster": cluster,
                                  "template": info.get("best") or None}
    out["chunks"] = mapping
    return out


def attach_voiceprint(chunk_result, vp_entry):
    """把 chunk 级声纹归属写进该块每条 segment（聚合后由 tracks 继承到行）。"""
    if not chunk_result or not vp_entry:
        return chunk_result
    res = dict(chunk_result)
    res["voiceprint"] = dict(vp_entry)
    return res