# -*- coding: utf-8 -*-
# @version 4.22.5

"""retry 语义探针：两个 failed 阶段重置数量 vs retried 字段。"""
import json, os, queue, subprocess, sys, tempfile, threading, time, uuid

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
ENTRY = os.path.join(PYROOT, "src", "features", "_pipeline_daemon.py")
ROOT = tempfile.mkdtemp(prefix="vt-retry-probe-")
DATA = os.path.join(ROOT, "data")
os.makedirs(DATA, exist_ok=True)


class D:
    def __init__(self):
        argv = [PY, ENTRY, "--data-root", ROOT, "--state-file", os.path.join(DATA, "pipeline_state.json")]
        env = dict(os.environ, VT_DATA_ROOT=ROOT, PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
        self.p = subprocess.Popen(argv, cwd=PYROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", bufsize=1,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.q = queue.Queue(); self.res = {}; self.ready = None
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._err, daemon=True).start()
        self.err = []

    def _read(self):
        for line in self.p.stdout:
            self.q.put(line.rstrip("\n"))

    def _err(self):
        for line in self.p.stderr:
            self.err.append(line.rstrip("\n"))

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
            o = json.loads(line)
            if o.get("event") == "ready":
                self.ready = o
            if o.get("requestId"):
                self.res[o["requestId"]] = o

    def wait_ready(self, timeout=20):
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.1)
            if self.ready:
                return
        raise RuntimeError("not ready: %s" % self.err[-5:])

    def req(self, op, params=None):
        rid = "r" + uuid.uuid4().hex[:10]
        self.p.stdin.write(json.dumps({"version": "1.0.0", "requestId": rid, "op": op, "params": params or {}}, ensure_ascii=False) + "\n")
        self.p.stdin.flush()
        end = time.time() + 10
        while time.time() < end:
            self.pump(0.03)
            if rid in self.res:
                return self.res.pop(rid)
        raise RuntimeError("timeout " + op)

    def quit(self):
        try:
            self.req("pipeline.quit")
        except Exception:
            pass
        try:
            self.p.wait(timeout=10)
        except Exception:
            self.p.kill()


video = os.path.join(ROOT, "downloads", "Retry Video", "Retry Video.mp4")
os.makedirs(os.path.dirname(video), exist_ok=True)
open(video, "wb").write(b"\0" * 1024)
job = {
    "id": "Retry Video/Retry Video", "name": "Retry Video", "dir": os.path.dirname(video), "video": video,
    "kind": "watch", "url": "", "created": time.time(), "bootstrap": True,
    "chain": ["download", "merge", "translate", "calib1", "calib2", "publish", "package"],
    "stages": {k: {"state": "waiting", "error": "", "reason": "", "out": "", "ts": 0} for k in
               ["download", "merge", "translate", "calib1", "calib2", "publish", "package"]},
}
job["stages"]["download"] = {"state": "done", "error": "", "reason": "", "out": video, "ts": 1}
job["stages"]["merge"] = {"state": "failed", "error": "merge boom", "reason": "", "out": "", "ts": 1}
job["stages"]["translate"] = {"state": "failed", "error": "translate boom", "reason": "", "out": "", "ts": 1}
state = {"version": 1, "saved": time.time(), "auto": False, "ai_calib": True, "workers": 2, "dismissed": {}, "jobs": {job["id"]: job}}
open(os.path.join(DATA, "pipeline_state.json"), "w", encoding="utf-8").write(json.dumps(state, ensure_ascii=False, indent=2))
open(os.path.join(DATA, "config.json"), "w", encoding="utf-8").write(json.dumps({"pipeline_auto": False, "pipeline_workers": 2}))

d = D(); d.wait_ready()
before = d.req("pipeline.status")["result"]["jobs"][0]
print("BEFORE", json.dumps({s["key"]: s["state"] for s in before["stages"]}, ensure_ascii=False))
r = d.req("pipeline.retry", {"jobId": job["id"]})
print("RETRY_ALL", json.dumps({"envelope_ok": r.get("ok"), "result": r.get("result"), "error": r.get("error")}, ensure_ascii=False))
after = d.req("pipeline.status")["result"]["jobs"][0]
print("AFTER", json.dumps({s["key"]: s["state"] for s in after["stages"]}, ensure_ascii=False))
r2 = d.req("pipeline.retry", {"jobId": job["id"], "stage": "calib2"})
print("RETRY_WAITING_STAGE", json.dumps({"envelope_ok": r2.get("ok"), "result": r2.get("result"), "error": r2.get("error")}, ensure_ascii=False))
r3 = d.req("pipeline.retry", {"jobId": "no_such_job"})
print("RETRY_UNKNOWN", json.dumps({"envelope_ok": r3.get("ok"), "error": r3.get("error")}, ensure_ascii=False))
d.quit()
