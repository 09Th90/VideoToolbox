# -*- coding: utf-8 -*-
# @version 4.22.5

"""隔离台探针：Python 侧 socket / 越界写拦截是否真的生效。"""
import json
import os
import socket
import sys

out = {"guard": "python", "version": sys.version.split()[0]}

try:
    socket.create_connection(("1.1.1.1", 80), timeout=3)
    out["socket"] = "LEAK"
except OSError as exc:
    out["socket"] = "BLOCKED:" + str(exc)[:80]
except Exception as exc:  # noqa: BLE001
    out["socket"] = "BLOCKED:" + type(exc).__name__

try:
    with open(os.environ["CANARY_OUTSIDE"], "w", encoding="utf-8") as fh:
        fh.write("x")
    out["fsOutside"] = "LEAK"
except Exception as exc:  # noqa: BLE001
    out["fsOutside"] = "BLOCKED:" + type(exc).__name__

try:
    with open(os.environ["CANARY_INSIDE"], "w", encoding="utf-8") as fh:
        fh.write("ok")
    out["fsInside"] = "OK"
except Exception as exc:  # noqa: BLE001
    out["fsInside"] = "FAIL:" + type(exc).__name__

print("CANARY_PY " + json.dumps(out, ensure_ascii=False))
