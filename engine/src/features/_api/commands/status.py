# -*- coding: utf-8 -*-
# @version 4.26.0
"""status 命令编排（原 features/status/cli.py cmd_status，行为不变）。"""
from __future__ import annotations

import os
import shutil
import sys

from features._api.runtime import API_VERSION, APP_ROOT, _engine


def run(params: dict, log) -> dict:
    engine = _engine()
    tools = engine.TOOLS_DIR
    tools_list = sorted(os.listdir(tools)) if os.path.isdir(tools) else []

    def _has(name):
        return name if os.path.isfile(os.path.join(tools, name)) else ""

    ai = engine.ai_load_config()
    asr = {}
    try:
        asr = engine.ai_mod().asr_config(ai)
    except Exception as e:  # noqa: BLE001
        asr = {"error": str(e)[:120]}

    result = {
        "ok": True,
        "version": API_VERSION,
        "app_root": APP_ROOT,
        "data_root": engine.DATA_ROOT,
        "data_dir": engine.DATA_DIR,
        "python": sys.executable,
        "tools_dir": tools,
        "ffmpeg": _has("ffmpeg.exe") or shutil.which("ffmpeg") or "缺失（首次用时自动下载）",
        "ffprobe": _has("ffprobe.exe") or shutil.which("ffprobe") or "缺失",
        "yt_dlp": _has("yt-dlp.exe") or "缺失（首次用时自动下载）",
        "deno": _has("deno.exe") or "缺失（YouTube 提取需要）",
        "tools_files": tools_list[:20],
        "ai": {
            "configured": bool((ai.get("base_url") or "").strip()
                               and (ai.get("api_key") or "").strip()
                               and (ai.get("model") or "").strip()),
            "base_url": (ai.get("base_url") or "").strip(),
            "model": (ai.get("model") or "").strip(),
            "vision_model": (ai.get("vision_model") or "").strip(),
            "asr": {"mode": asr.get("mode"),
                    "base_url": asr.get("base_url"),
                    "model": asr.get("model"),
                    "ready": bool(asr.get("base_url") and asr.get("api_key"))
                    if asr.get("mode") != "local"
                    else bool(asr.get("local_model") or asr.get("local_model_dir"))},
        },
    }
    # 可选：实测 LLM 连通（会花一次真实请求）
    if params.get("ping", False):
        try:
            ok, detail = engine.ai_test_connection()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, str(e)[:200]
        result["ai"]["ping"] = {"ok": ok, "detail": detail}
        if not ok:
            result["ok"] = False

    # 功能可用性总览（注册表探针：find_spec 级、零副作用；只增字段）
    # feature_probe 只描述探针口径，不改变 19 个功能的计数，也不代表端到端验收。
    try:
        from features import registry  # noqa: PLC0415
        reg = registry()
        feats = []
        methods = {"find_spec": 0, "manifest": 0, "check": 0, "unavailable": 0}
        for st in reg.statuses():
            spec = getattr(st, "spec", None)
            if st.state == "ok":
                ok, detail = reg.probe(st.id)
                if spec is not None and getattr(spec, "check", ""):
                    methods["check"] += 1
                elif spec is not None and getattr(spec, "backend", ""):
                    methods["find_spec"] += 1
                else:
                    methods["manifest"] += 1
            else:
                ok, detail = False, st.reason
                methods["unavailable"] += 1
            feats.append({"id": st.id, "title": st.title,
                          "available": bool(ok), "detail": detail})
        result["features"] = feats
        result["feature_probe"] = {
            "method": "find_spec",
            "scope": "module_presence",
            "end_to_end": False,
            "count": len(feats),
            "available": sum(1 for f in feats if f["available"]),
            "methods": methods,
            "note": ("available=true 仅表示后端模块可定位（默认 find_spec；"
                     "status/info 为清单级功能；mcp 为轻量 SDK 探针），"
                     "不代表功能已端到端运行或验收。"),
        }
    except Exception as e:  # noqa: BLE001
        reason = str(e)[:120]
        result["features"] = {"error": reason}
        result["feature_probe"] = {
            "method": "find_spec",
            "scope": "module_presence",
            "end_to_end": False,
            "count": 0,
            "available": 0,
            "methods": {"find_spec": 0, "manifest": 0,
                        "check": 0, "unavailable": 0},
            "note": "功能清单发现失败；available 不可作为功能状态。",
            "error": reason,
        }
    return result