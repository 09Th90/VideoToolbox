# -*- coding: utf-8 -*-
# @version 4.22.5

"""协议边界探针：缺 requestId / 版本 / 额外参数 / 非对象 JSON。"""
import json, os, queue, subprocess, tempfile, threading, time, uuid

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
ENTRY = os.path.join(PYROOT, "src", "features", "_pipeline_daemon.py")
ROOT = tempfile.mkdtemp(prefix="vt-proto-probe-")
os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)


class D:
    def __init__(self):
        argv = [PY, ENTRY, "--data-root", ROOT, "--fake-stages"]
        env = dict(os.environ, VT_DATA_ROOT=ROOT, PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
        self.p = subprocess.Popen(argv, cwd=PYROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", bufsize=1,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.q = queue.Queue(); self.frames = []; self.res = {}; self.ready = None
        threading.Thread(target=self._read, daemon=True).start(); threading.Thread(target=self._err, daemon=True).start()
        self.err = []

    def _read(self):
        for line in self.p.stdout:
            self.q.put(line.rstrip())

    def _err(self):
        for line in self.p.stderr:
            self.err.append(line.rstrip())

    def pump(self, seconds=0.2):
        end = time.time() + seconds
        while time.time() < end or not self.q.empty():
            try:
                line = self.q.get(timeout=0.03)
            except queue.Empty:
                if time.time() >= end:
                    break
                continue
            if not line.strip():
                continue
            o = json.loads(line); self.frames.append(o)
            if o.get("event") == "ready": self.ready = o
            if o.get("requestId"): self.res[o["requestId"]] = o

    def wait_ready(self, timeout=20):
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.1)
            if self.ready:
                return
        raise RuntimeError("not ready")

    def send(self, obj):
        self.p.stdin.write(json.dumps(obj, ensure_ascii=False) + "\n"); self.p.stdin.flush()

    def req(self, op, params=None, version="1.0.0"):
        rid = "p" + uuid.uuid4().hex[:10]
        self.send({"version": version, "requestId": rid, "op": op, "params": params or {}})
        end = time.time() + 10
        while time.time() < end:
            self.pump(0.03)
            if rid in self.res:
                return self.res.pop(rid)
        raise RuntimeError("timeout " + op)

    def quit(self):
        try:
            self.req("pipeline.quit")
            self.p.wait(timeout=10)
        except Exception:
            self.p.kill()


d = D(); d.wait_ready()
# 缺 requestId
d.send({"version": "1.0.0", "op": "pipeline.status", "params": {}})
d.pump(0.5)
null_resp = [f for f in d.frames if f.get("op") == "pipeline.status" and f.get("requestId") is None]
print("MISSING_REQUEST_ID", json.dumps(null_resp[-1] if null_resp else None, ensure_ascii=False))
print("BOGUS_VERSION", json.dumps(d.req("pipeline.status", version="9.9.9"), ensure_ascii=False)[:300])
print("EXTRA_PARAMS", json.dumps(d.req("pipeline.status", {"unexpected": 1}), ensure_ascii=False)[:300])
print("PARAMS_ARRAY", json.dumps(d.req("pipeline.status", []), ensure_ascii=False)[:300])
d.send([])
time.sleep(1.5)
code = d.p.poll()
print("NON_OBJECT", json.dumps({"exit": code, "crash": os.path.isfile(os.path.join(ROOT, "pipeline_daemon.crash.json")),
                                 "lock": os.path.isfile(os.path.join(ROOT, "pipeline_daemon.lock")),
                                 "stderr": d.err[-3:]}, ensure_ascii=False))
