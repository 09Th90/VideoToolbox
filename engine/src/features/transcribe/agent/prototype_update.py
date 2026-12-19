# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 18：声纹质量门禁 + 多原型 EMA（版本化 revision 快照）。

- **质量门禁**：每个候选片段先过 `speaker_voiceprint.assess_material`（素材体检：
  背景音能量占比 / 最长人声连续段 / 频谱形态 / 逐窗得分分布 / 人声 vs 背景对照）。
  verdict=clean → pass；caution → warn（接受但记录告警）；risky → reject（拒绝入模）；
  片段短于 `min_duration_sec`（默认 3s）直接拒绝。
- **多原型**：保留最近 `max_prototypes`（默认 5）个通过门禁的片段指纹
  （`prototypes` 字段，L2 归一化向量 + 时间戳）；顶层 `embedding`（主向量）按
  EMA 更新：`e' = normalize((1-α)·e + α·p)`，α 默认 0.15（保守，避免一次素材把
  模板拽偏）。
- **版本化**：每次更新 `revision = 旧值 + 1`，并把完整快照写到模板目录
  `history/<name>.rev<N>.json`；`persist=True` 时再经 `save_template` 落盘
  （加键不换锁：旧字段 name/dim/created/embedding/calib 语义不变）。
"""
from __future__ import annotations

import os

import numpy as np

from features.transcribe.agent.contracts import SCHEMA_VERSION, utc_now, write_json_atomic

DEFAULT_ALPHA = 0.15
MAX_PROTOTYPES = 5
MIN_DURATION_SEC = 3.0


def _l2(vec):
    a = np.asarray(vec, dtype=np.float32).reshape(-1)
    n = float(np.linalg.norm(a))
    if n < 1e-9:
        return a
    return a / n


def _r6(vec):
    return [round(float(v), 6) for v in np.asarray(vec, dtype=np.float32).reshape(-1)]


def ema_update(existing, sample, alpha=DEFAULT_ALPHA):
    """归一化向量的 EMA：normalize((1-α)·existing + α·sample)。"""
    a = float(alpha)
    if not (0.0 < a <= 1.0):
        raise ValueError("alpha 必须在 (0, 1] 内")
    e, s = _l2(existing), _l2(sample)
    if e.size != s.size:
        raise ValueError("向量维度不一致：%d vs %d" % (e.size, s.size))
    return _l2((1.0 - a) * e + a * s)


def assess_candidate(pcm, template, *, encoder=None, sample_rate=16000):
    """调用 `assess_material` 做门禁；返回 {gate: pass|warn|reject, verdict, warnings}。"""
    from features.voiceprint import speaker_voiceprint as vp  # noqa: PLC0415
    try:
        m = vp.assess_material(pcm, template, encoder=encoder, sample_rate=sample_rate)
    except Exception as exc:  # noqa: BLE001 - 体检失败按拒绝处理（宁可不更新）
        return {"gate": "reject", "verdict": "risky",
                "warnings": ["体检失败：%s" % str(exc)[:160]], "infos": []}
    verdict = str(m.get("verdict") or "risky")
    gate = "pass" if verdict == "clean" else ("warn" if verdict == "caution" else "reject")
    return {"gate": gate, "verdict": verdict,
            "warnings": list(m.get("warnings") or []),
            "infos": list(m.get("infos") or [])}


def _safe_name(name):
    return "".join(c for c in str(name) if c not in '\\/:*?"<>|').strip() or "主播"


def snapshot_path(history_dir, name, revision):
    return os.path.join(history_dir, "%s.rev%d.json" % (_safe_name(name), int(revision)))


def update_prototype(template, clips, *, encoder=None, alpha=DEFAULT_ALPHA,
                     sample_rate=16000, min_duration_sec=MIN_DURATION_SEC,
                     gate_fn=None, max_prototypes=MAX_PROTOTYPES,
                     history_dir=None, persist=False, revision=None):
    """用一组候选片段更新声纹模板（门禁 → 多原型 → EMA → revision 快照）。

    `template`: 模板名（经 speaker_voiceprint.load_template 读回）或模板 dict。
    返回 JSON 安全的结果 dict：{ok, revision, accepted, rejected, embedding,
    prototypes, gates, history, persisted}。
    """
    from features.voiceprint import speaker_voiceprint as vp  # noqa: PLC0415
    tpl_name, tpl = None, None
    if isinstance(template, str):
        tpl_name = template
        tpl = vp.load_template(template)
    elif isinstance(template, dict):
        tpl = dict(template)
        tpl_name = str(tpl.get("name") or "主播")
    else:
        raise ValueError("template 必须是模板名或模板 dict")
    if tpl.get("embedding") is None:
        raise ValueError("模板缺少 embedding")
    cur_emb = _l2(tpl["embedding"])
    cur_rev = int(tpl.get("revision") or 0)
    next_rev = int(revision) if revision is not None else cur_rev + 1
    enc = encoder
    gate_impl = gate_fn or assess_candidate
    gates, accepted_vecs = [], []
    for i, clip in enumerate(clips or []):
        a = np.asarray(clip, dtype=np.float32).reshape(-1)
        dur = float(a.size) / float(sample_rate)
        if dur < float(min_duration_sec):
            gates.append({"index": i, "durationSec": round(dur, 2), "accepted": False,
                          "gate": "reject", "reason": "too_short", "warnings": []})
            continue
        res = gate_impl(a, tpl, encoder=enc)
        gate = str(res.get("gate") or "reject")
        ok = gate in ("pass", "warn")
        rec = {"index": i, "durationSec": round(dur, 2), "accepted": ok, "gate": gate,
               "reason": None, "warnings": list(res.get("warnings") or [])}
        gates.append(rec)
        if not ok:
            continue
        try:
            if enc is None:
                enc = vp.VoiceprintEncoder()
            vec = _l2(enc.embed(a, sample_rate))
        except Exception as exc:  # noqa: BLE001 - 提向量失败 = 该片段不入模
            rec["accepted"] = False
            rec["gate"] = "reject"
            rec["reason"] = "embed_failed: %s" % str(exc)[:120]
            continue
        if int(vec.size) != int(cur_emb.size):
            rec["accepted"] = False
            rec["gate"] = "reject"
            rec["reason"] = "dim_mismatch: %d vs %d" % (vec.size, cur_emb.size)
            continue
        accepted_vecs.append(vec)
    if not accepted_vecs:
        return {"ok": False, "reason": "no_candidate_passed_gate", "revision": cur_rev,
                "accepted": 0, "rejected": len(gates), "embedding": _r6(cur_emb),
                "prototypes": list(tpl.get("prototypes") or []), "gates": gates,
                "history": None, "persisted": False}
    centroid = _l2(np.mean(np.stack(accepted_vecs, axis=0), axis=0))
    new_emb = ema_update(cur_emb, centroid, alpha)
    prototypes = [dict(p) for p in (tpl.get("prototypes") or []) if isinstance(p, dict)]
    prototypes.append({"embedding": _r6(centroid), "addedAt": utc_now(),
                       "n": len(accepted_vecs), "revision": next_rev})
    if len(prototypes) > int(max_prototypes):
        prototypes = prototypes[-int(max_prototypes):]
    snap = {
        "schemaVersion": SCHEMA_VERSION, "name": tpl_name, "revision": next_rev,
        "embedding": _r6(new_emb), "prototypes": prototypes, "alpha": float(alpha),
        "createdAt": utc_now(),
    }
    hdir = history_dir or os.path.join(
        os.path.dirname(tpl.get("path") or vp.template_path(tpl_name)), "history")
    hist = snapshot_path(hdir, tpl_name, next_rev)
    write_json_atomic(hist, snap)
    persisted = False
    if persist and tpl_name:
        vp.save_template(tpl_name, new_emb, revision=next_rev, prototypes=prototypes,
                         emaAlpha=float(alpha), updatedAt=utc_now())
        persisted = True
    return {"ok": True, "reason": None, "revision": next_rev,
            "accepted": len(accepted_vecs), "rejected": len(gates) - len(accepted_vecs),
            "embedding": snap["embedding"], "prototypes": prototypes, "gates": gates,
            "history": hist, "persisted": persisted}