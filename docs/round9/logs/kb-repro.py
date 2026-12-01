# -*- coding: utf-8 -*-
"""KB 写入事故最小复现（影子工程，绝不触达真工程）。

用法（cwd 必须是 lab 根）：
  python -I repro.py accident  VT_DATA_ROOT 指向临时根，未设任何同步禁用/只读
  python -I repro.py gate      VT_NO_SYNC=1
  python -I repro.py caliboff  VT_NO_CALIB_SYNC=1
  python -I repro.py readonly  VT_KB_READONLY=1
  python -I repro.py probe     只打印解析路径，不触发写入
"""
import hashlib
import json
import os
import sys

LAB = os.path.dirname(os.path.abspath(__file__))
DATA_ROOT = os.path.join(LAB, "data-root")
MODE = sys.argv[1] if len(sys.argv) > 1 else "probe"

os.environ["VT_DATA_ROOT"] = DATA_ROOT
for k in ("VT_SYNC_KB", "VT_NO_SYNC", "VT_NO_CALIB_SYNC", "VT_KB_READONLY"):
    os.environ.pop(k, None)
if MODE == "gate":
    os.environ["VT_NO_SYNC"] = "1"
elif MODE == "caliboff":
    os.environ["VT_NO_CALIB_SYNC"] = "1"
elif MODE == "readonly":
    os.environ["VT_KB_READONLY"] = "1"

sys.path.insert(0, os.path.join(LAB, "src"))

from calib_core import sync  # noqa: E402

CWD_KB = os.path.join(LAB, "subtitle_learned_kb.json")
ROOT_KB = os.path.join(DATA_ROOT, "subtitle_learned_kb.json")

# .NET DateTime.UtcNow.Ticks 口径（与 harness 指纹一致）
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

changed = None
error = None
if MODE != "probe":
    entry = {"id": "repro-probe", "author": "repro",
             "ts": "2026-11-30T00:00:00+08:00", "op": "upsert",
             "table": "LEARNED_CANDIDATE", "mode": "bi",
             "key": "REPRO探针错形", "value": "REPRO探针正形",
             "evidence": {"count": 1, "cues": [1], "kb_status": "candidate"}}
    try:
        changed = sync._sync_apply_learned_batch(
            [("bi", "REPRO探针错形", "REPRO探针正形", entry)])
    except Exception as exc:  # noqa: BLE001
        error = repr(exc)

after = {"cwd_kb": fp(CWD_KB), "data_root_kb": fp(ROOT_KB)}
baks_after = sorted(f for f in os.listdir(LAB)
                    if f.startswith("subtitle_learned_kb.json.bak_"))

old_rule = (os.environ.get("VT_SYNC_KB") or "").strip() or sync.LEARNED_KB_DEFAULT
new_rule = sync._learned_kb_path() if hasattr(sync, "_learned_kb_path") else None

report = {
    "mode": MODE,
    "env": {k: os.environ.get(k) for k in
            ("VT_DATA_ROOT", "VT_SYNC_KB", "VT_NO_SYNC",
             "VT_NO_CALIB_SYNC", "VT_KB_READONLY")},
    "resolved_kb_path_old_rule": old_rule,
    "resolved_kb_path_new_rule": new_rule,
    "changed": changed,
    "error": error,
    "before": before,
    "after": after,
    "baks_before": baks_before,
    "baks_after": baks_after,
    "wrote_cwd_kb": before["cwd_kb"]["sha256"] != after["cwd_kb"]["sha256"],
    "wrote_data_root_kb": before["data_root_kb"]["sha256"] != after["data_root_kb"]["sha256"],
}
print(json.dumps(report, ensure_ascii=False, indent=2))
