# -*- coding: utf-8 -*-
# @version 4.26.0
"""体积预算与回退：拿已完成段的平均码率外推全片，超了就升 CRF 重跑。

口径与 renderer 的 ``--target-size-gb`` 完全一致：**按 5 小时成片折算**。
5h 片子的码率与 300s 测试片不同，所以预算永远按 FIVE_HOURS 外推。

回退策略（G4）：
* 每完成一段算一次「已完成段平均码率 × 5h」，超过 target 的 102%（留噪声余量）
  且重试次数 < 3 → ``crf += 2``，**作废已完成段**整片重跑。
  为什么不只重跑未完成段：混 CRF 拼出来的片子既没法定预算（各段码率不一），
  也难解释最终体积；整片重跑在 6 路并行下只多花十分钟，换的是可复现。
* 3 次仍超 → 交给 worker 判失败（如实报「超预算」，不悄悄交付）。
"""
from __future__ import annotations

FIVE_HOURS = 5 * 3600
MAX_ATTEMPTS = 3
CRF_STEP = 2
CRF_CEILING = 40
TOLERANCE = 0.02


def done_segments(job: dict) -> list:
    return [s for s in job.get("segments") or [] if s.get("done")]


def finished_seconds(job: dict) -> float:
    return sum(float(s.get("duration_s") or 0) for s in done_segments(job))


def finished_bytes(job: dict) -> int:
    return sum(int(s.get("bytes") or 0) for s in done_segments(job))


def rate(job: dict) -> float:
    """已完成段的平均码率（字节/秒）。"""
    seconds = finished_seconds(job)
    if seconds <= 0:
        return 0.0
    return finished_bytes(job) / seconds


def project(job: dict) -> dict:
    """按 5h 折算的预测体积。"""
    bytes_per_second = rate(job)
    projected = bytes_per_second * FIVE_HOURS
    return {
        "rate_mbps": round(bytes_per_second * 8 / 1e6, 3),
        "seconds_done": round(finished_seconds(job), 1),
        "bytes_done": finished_bytes(job),
        "projected_5h_bytes": int(projected),
        "projected_5h_gb": round(projected / 1024 ** 3, 3),
    }


def evaluate(job: dict) -> dict:
    """当前是否超预算、还能不能升 CRF。"""
    target = float((job.get("spec") or {}).get("target_size_gb") or 0)
    allow = bool((job.get("spec") or {}).get("allow_over_budget"))
    attempts = int(job.get("budget_attempts") or 0)
    info = project(job)
    over = bool(target > 0 and not allow
                and info["projected_5h_gb"] > target * (1 + TOLERANCE))
    can = over and attempts < MAX_ATTEMPTS and int(job.get("crf") or 28) < CRF_CEILING
    info.update({
        "target_gb": target or None,
        "attempts": attempts,
        "over": over,
        "can_escalate": can,
        "action": "escalate" if can else ("give_up" if over else "ok"),
    })
    return info


def escalate(job: dict) -> dict:
    """升 CRF、作废旧段；返回本次决策（写日志用）。"""
    from features.danmaku import jobs as jobs_mod  # noqa: PLC0415

    old = int(job.get("crf") or 28)
    job["budget_attempts"] = int(job.get("budget_attempts") or 0) + 1
    job["crf"] = min(CRF_CEILING, old + CRF_STEP)
    jobs_mod.clear_segments(job)
    return {"from_crf": old, "to_crf": job["crf"],
            "attempt": job["budget_attempts"]}


def final_check(path, target_gb: float, duration: float) -> dict:
    """成片体积（按 5h 折算）与是否达标——口径与 renderer 的 check_budget 同源。"""
    import os  # noqa: PLC0415

    size = os.path.getsize(path) if path and os.path.exists(path) else 0
    seconds = float(duration or 0)
    projected = size * (FIVE_HOURS / seconds) if seconds > 0 else 0
    gb = projected / 1024 ** 3
    target = float(target_gb or 0)
    return {"bytes": size, "mb": round(size / 1024 / 1024, 2),
            "projected_5h_gb": round(gb, 3), "target_gb": target or None,
            "ok": bool(not target or gb <= target * (1 + TOLERANCE))}