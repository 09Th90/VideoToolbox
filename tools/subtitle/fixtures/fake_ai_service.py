# -*- coding: utf-8 -*-
# @version 4.22.5

"""测试专用 AI 边界替身：只替换 core.calibrate.ai.calib_ai_run，其余走真实 _subtitle_service。"""
import os
import sys


ROOT = os.environ["VT_PYTHON_ROOT"]
sys.path.insert(0, os.path.join(ROOT, "src"))

import core.calibrate.ai as ai_mod  # noqa: E402


def fake_calib_ai_run(src, out=None, report=None, mode_flag=None, fix_en=False,
                      log=None, round_no=1, workdir=None, style=None,
                      resume_from=None, prev_changes=None, title=None,
                      media_path=None, task_instruction=None):
    mode = (os.environ.get("VT_FAKE_AI_MODE") or "ok").strip().lower()
    marker = (os.environ.get("VT_FAKE_AI_MARK") or "FAKE").strip()
    with open(resume_from or src, "rb") as f:
        data = f.read()
    if b"Hello world" in data:
        data = data.replace(b"Hello world", b"Hello world " + marker.encode("utf-8"), 1)
    else:
        data = data.rstrip(b"\r\n") + b"\n" + marker.encode("utf-8") + b"\n"
    with open(out, "wb") as f:
        f.write(data)
    if report:
        with open(report, "w", encoding="utf-8", newline="\n") as f:
            f.write("# fake AI report\n")
    if mode == "fail":
        return {"ok": False, "error": "fake AI failure", "accepted": [],
                "rejected_items": [], "script_changes": 0, "ai_changes": 0,
                "rejected": 0, "seconds": 0.1}
    return {"ok": True, "accepted": [], "rejected_items": [],
            "script_changes": 0, "ai_changes": 1, "rejected": 0,
            "seconds": 0.2, "style": style, "suggest_rewrite": False,
            "width_over": 0}


ai_mod.calib_ai_run = fake_calib_ai_run

from features import _subtitle_service  # noqa: E402

raise SystemExit(_subtitle_service.main())
