# -*- coding: utf-8 -*-
# @version 4.22.5

"""复现：Windows 上已退出 PID 被 _pid_alive 误判存活，残留锁返回 conflict。"""
import ctypes
import json
import os
import subprocess
import sys
import tempfile
import time

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
sys.path.insert(0, os.path.join(PYROOT, "src"))
import features._pipeline_daemon as daemon  # noqa: E402

rows = []
for _ in range(12):
    proc = subprocess.Popen([PY, "-c", "pass"])
    pid = proc.pid
    proc.wait()
    time.sleep(0.05)
    rows.append({
        "pid": pid,
        "alive": daemon._pid_alive(pid),
        "exe": daemon._pid_exe_name(pid),
        "lastError": ctypes.GetLastError(),
    })

root = tempfile.mkdtemp(prefix="vt-lock-probe-")
os.makedirs(os.path.join(root, "data"), exist_ok=True)
pid = rows[-1]["pid"]
lock_path = os.path.join(root, "data", "pipeline_daemon.lock")
with open(lock_path, "w", encoding="utf-8") as f:
    json.dump({"pid": pid, "protocol": "1.0.0", "startedAt": "x"}, f)
lock = daemon._Lock(lock_path, lambda _m: None)
verdict = lock.acquire()

print(json.dumps({
    "deadPidChecks": rows,
    "lockProbe": {
        "pid": pid,
        "verdict": verdict,
        "alive": daemon._pid_alive(pid),
        "exe": daemon._pid_exe_name(pid),
    },
}, ensure_ascii=False, indent=2))
