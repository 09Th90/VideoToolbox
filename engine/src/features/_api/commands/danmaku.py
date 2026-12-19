# -*- coding: utf-8 -*-
# @version 4.24.0
"""danmaku 命令编排（CLI / MCP 共用）。"""
from __future__ import annotations

from features._api.errors import fail


def run(params: dict, log) -> dict:
    action = (params.get("action") or "").strip().lower()
    from features.danmaku import service  # noqa: PLC0415 —— 惰性

    if action == "probe":
        return service.probe()
    if action == "download":
        return service.download(params.get("url", ""), params.get("outdir", ""),
                                params.get("proxy", ""),
                                params.get("cookies_from_browser", ""))
    if action == "normalize":
        return service.normalize(params.get("input", "") or params.get("url", ""), "")
    if action == "submit":
        return service.submit(params, log)
    if action == "status":
        return service.status(params.get("job", "") or "",
                              int(params.get("limit") or 10))
    if action == "cancel":
        return service.cancel(params.get("job", "") or "")
    if action == "resume":
        return service.resume(params.get("job", "") or "")
    if action == "render":
        return service.render(params, log)
    if action == "export":
        return service.export(params, log)
    if action == "bench":
        modes = tuple(m.strip() for m in str(params.get("modes") or "hevc,burn").split(",")
                      if m.strip())
        return service.bench(seconds=float(params.get("seconds") or 300),
                             start=service.BENCH_START, modes=modes,
                             workers=params.get("workers") or None,
                             affinity=bool(params.get("affinity")),
                             source_video=params.get("source_video", ""),
                             outdir=params.get("outdir", ""), log=log)
    return fail("未知 action：%s（probe/download/normalize/submit/status/cancel/"
                "resume/bench/render/export）" % action)