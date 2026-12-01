# -*- coding: utf-8 -*-
"""纯读路径 0 写入证据：只调用 load / 运行时注入解析，不触发任何 save。

用法（cwd = lab 根）：
  python -I readprobe.py
"""
import hashlib
import json
import os
import sys

LAB = os.path.dirname(os.path.abspath(__file__))
DATA_ROOT = os.path.join(LAB, "data-root")
os.environ["VT_DATA_ROOT"] = DATA_ROOT
for k in ("VT_SYNC_KB", "VT_NO_SYNC", "VT_NO_CALIB_SYNC", "VT_KB_READONLY"):
    os.environ.pop(k, None)

sys.path.insert(0, os.path.join(LAB, "src"))

from calib_core.learn import _load_learned_kb, _learned_terms_for_mode  # noqa: E402

CWD_KB = os.path.join(LAB, "subtitle_learned_kb.json")
ROOT_KB = os.path.join(DATA_ROOT, "subtitle_learned_kb.json")
_EPOCH_TICKS = 621355968000000000


def fp(path):
    if not os.path.isfile(path):
        return {"exists": False, "size": None, "sha256": None, "mtime_ticks": None}
    with open(path, "rb") as f:
        b = f.read()
    st = os.stat(path)
    return {"exists": True, "size": len(b),
            "sha256": hashlib.sha256(b).hexdigest(),
            "mtime_ticks": _EPOCH_TICKS + st.st_mtime_ns // 100}


before = {"cwd_kb": fp(CWD_KB), "data_root_kb": fp(ROOT_KB)}
baks_before = sorted(f for f in os.listdir(LAB)
                     if f.startswith("subtitle_learned_kb.json.bak_"))

# 纯读：load 整库 + 两个模式的运行时注入解析（calib 预热/看板/校核都会走这条）
kb = _load_learned_kb(CWD_KB)
n_candidates = len(kb.get("candidates", {}))
terms_bi = _learned_terms_for_mode(CWD_KB, "bi")
terms_ja = _learned_terms_for_mode(CWD_KB, "ja")

after = {"cwd_kb": fp(CWD_KB), "data_root_kb": fp(ROOT_KB)}
baks_after = sorted(f for f in os.listdir(LAB)
                    if f.startswith("subtitle_learned_kb.json.bak_"))

report = {
    "mode": "read-only-probe",
    "read_calls": ["_load_learned_kb", "_learned_terms_for_mode(bi)",
                   "_learned_terms_for_mode(ja)"],
    "observed": {"candidates": n_candidates,
                 "terms_bi": len(terms_bi), "terms_ja": len(terms_ja)},
    "before": before,
    "after": after,
    "baks_before": baks_before,
    "baks_after": baks_after,
    "wrote_cwd_kb": before["cwd_kb"]["sha256"] != after["cwd_kb"]["sha256"],
    "wrote_data_root_kb": before["data_root_kb"]["sha256"] != after["data_root_kb"]["sha256"],
    "wrote_any_bak": baks_before != baks_after,
}
print(json.dumps(report, ensure_ascii=False, indent=2))
