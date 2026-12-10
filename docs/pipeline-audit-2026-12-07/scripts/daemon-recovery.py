# -*- coding: utf-8 -*-
# @version 4.22.5

"""第三支探针：崩溃残留锁绕过后的恢复语义 / EOF / RUNNING 恢复 / igniteExisting。"""
import json, os, queue, subprocess, sys, tempfile, threading, time, uuid

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
ENTRY = os.path.join(PYROOT, "src", "features", "_pipeline_daemon.py")
WORK = tempfile.mkdtemp(prefix="vt-pipe-probe3-")
OUT = os.path.join(WORK, "report.json")
R = {"workRoot": WORK, "cases": {}}
WRAPPER = os.path.join(WORK, "slow.py")
open(WRAPPER, "w", encoding="utf-8").write(r'''
import sys, time
sys.path.insert(0, r"%s\src")
import features._pipeline_daemon as d
_orig = d.PipelineDaemon._install_fake_stages
def _slow(self):
    _orig(self)
    for sd in self.pipe_mod.STAGES:
        fast = sd.run
        def run(job, ctx, _f=fast):
            time.sleep(0.5)
            return _f(job, ctx)
        sd.run = run
d.PipelineDaemon._install_fake_stages = _slow
sys.exit(d.main(sys.argv[1:]))
''' % PYROOT)


def rec(c, k, v):
    R["cases"].setdefault(c, {})[k] = v
    print("[%s] %s = %s" % (c, k, json.dumps(v, ensure_ascii=False)[:900]))


class D:
    def __init__(self, root, state=None, slow=False):
        self.root = root
        os.makedirs(os.path.join(root, "data"), exist_ok=True)
        argv = [PY, WRAPPER if slow else ENTRY, "--data-root", root]
        if state:
            argv += ["--state-file", state]
        argv.append("--fake-stages")
        env = dict(os.environ); env.update({"VT_DATA_ROOT": root, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"})
        self.p = subprocess.Popen(argv, cwd=PYROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                                  bufsize=1, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.q = queue.Queue(); self.events = []; self.resp = {}; self.err = []; self.ready = None
        threading.Thread(target=self._rd, daemon=True).start()
        threading.Thread(target=self._er, daemon=True).start()

    def _rd(self):
        for l in self.p.stdout:
            self.q.put(l.rstrip("\n"))

    def _er(self):
        for l in self.p.stderr:
            self.err.append(l.rstrip("\n"))

    def pump(self, s=0.1):
        end = time.time() + s
        while time.time() < end or not self.q.empty():
            try:
                l = self.q.get(timeout=0.03)
            except queue.Empty:
                if time.time() >= end: break
                continue
            if not l.strip(): continue
            try: o = json.loads(l)
            except Exception: self.events.append({"raw": l}); continue
            self.events.append(o)
            if o.get("event") == "ready": self.ready = o
            elif "requestId" in o: self.resp[o["requestId"]] = o

    def wait_ready(self, t=30):
        end = time.time() + t
        while time.time() < end:
            self.pump(0.05)
            if self.ready: return self.ready
            if self.p.poll() is not None: raise RuntimeError("exit %s %s" % (self.p.returncode, self.err[-4:]))
        raise RuntimeError("ready timeout")

    def req(self, op, params=None, t=20):
        rid = "p3-" + uuid.uuid4().hex[:10]
        self.p.stdin.write(json.dumps({"version": "1.0.0", "requestId": rid, "op": op, "params": params or {}}, ensure_ascii=False) + "\n")
        self.p.stdin.flush()
        end = time.time() + t
        while time.time() < end:
            self.pump(0.03)
            if rid in self.resp: return self.resp.pop(rid)
            if self.p.poll() is not None: raise RuntimeError("exit %s %s" % (self.p.returncode, self.err[-4:]))
        raise RuntimeError("timeout " + op)

    def wait(self, t=10):
        try: return self.p.wait(timeout=t)
        except subprocess.TimeoutExpired: return None

    def kill(self):
        if self.p.poll() is None:
            subprocess.run(["taskkill", "/PID", str(self.p.pid), "/T", "/F"], capture_output=True,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def jobs(r): return (r.get("result") or {}).get("jobs") or []
def stg(j): return {s["key"]: s["state"] for s in j.get("stages") or []}


# C4b: 崩溃 → 手工移除残留锁 → 重启恢复
def c4b():
    root = os.path.join(WORK, "c4b")
    d = D(root, slow=True); d.wait_ready()
    d.req("pipeline.addLink", {"url": "https://example.com/recover-crash"})
    for _ in range(60):
        r = d.req("pipeline.status")
        if r["result"]["running"]: break
        time.sleep(0.1)
    rec("C4b", "before_kill", {"running": r["result"]["running"], "jobStatus": jobs(r)[0]["status"], "stages": stg(jobs(r)[0])})
    d.kill(); code = d.wait(10)
    lock = os.path.join(root, "pipeline_daemon.lock")
    lock_data = json.load(open(lock, encoding="utf-8")) if os.path.isfile(lock) else None
    crash = os.path.join(root, "pipeline_daemon.crash.json")
    rec("C4b", "after_kill", {"exit": code, "lock": lock_data, "crashMarker": os.path.isfile(crash),
                              "crashBody": json.load(open(crash, encoding="utf-8")) if os.path.isfile(crash) else None})
    # 模拟修复后的陈旧锁回收：删掉残留锁
    if os.path.isfile(lock): os.remove(lock)
    d2 = D(root, slow=True); d2.wait_ready()
    r = d2.req("pipeline.status")
    j = jobs(r)[0]
    rec("C4b", "restart_recovery", {"jobStatus": j["status"], "stages": stg(j), "running": r["result"]["running"]})
    st = d2.req("pipeline.start", {"igniteExisting": True})
    time.sleep(2.0)
    r2 = d2.req("pipeline.status")
    j2 = jobs(r2)[0]
    rec("C4b", "resume_after_ignite", {"jobsCount": st["result"]["jobsCount"], "jobStatus": j2["status"],
                                       "stages": stg(j2), "running": r2["result"]["running"]})
    d2.req("pipeline.quit"); d2.wait(10)


# C5b: stdin EOF
def c5b():
    root = os.path.join(WORK, "c5b")
    d = D(root); d.wait_ready()
    d.p.stdin.close(); code = d.wait(10)
    lock = os.path.join(root, "pipeline_daemon.lock")
    rec("C5b", "eof", {"exit": code, "lock": os.path.isfile(lock),
                       "crash": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json")),
                       "bye": [e.get("clean") for e in d.events if e.get("event") == "bye"]})
    d.kill()
    if os.path.isfile(lock):
        old = json.load(open(lock, encoding="utf-8"))["pid"]
        d2 = D(root)
        try:
            d2.wait_ready()
            rec("C5b", "restart_without_lock_cleanup", {"started": True})
            d2.req("pipeline.quit"); d2.wait(10)
        except Exception as e:
            rec("C5b", "restart_without_lock_cleanup", {"started": False, "error": str(e), "oldPid": old})
            d2.kill()


# C6b: 预置 RUNNING 恢复 + igniteExisting
def c6b():
    root = os.path.join(WORK, "c6b")
    droot = os.path.join(root, "data")
    video = os.path.join(root, "fixture.mp4")
    os.makedirs(os.path.dirname(video), exist_ok=True)
    open(video, "wb").write(b"\0" * 64)
    chain = ["download", "merge", "translate", "calib1", "calib2", "publish", "package"]
    stages = {k: {"state": "waiting", "error": "", "reason": "", "out": "", "ts": 0} for k in chain}
    stages["download"] = {"state": "done", "error": "", "reason": "", "out": video, "ts": 1}
    stages["merge"] = {"state": "running", "error": "", "reason": "", "out": "", "ts": 1}
    job = {"id": "watch_recover", "name": "recover", "dir": root, "video": video, "kind": "watch",
           "url": "", "chain": chain, "created": time.time(), "bootstrap": True, "stages": stages}
    sp = os.path.join(droot, "pipeline_state.json")
    os.makedirs(droot, exist_ok=True)
    json.dump({"version": 1, "saved": time.time(), "auto": True, "ai_calib": True, "workers": 3,
               "dismissed": {}, "jobs": {job["id"]: job}}, open(sp, "w", encoding="utf-8"), ensure_ascii=False)
    d = D(root, slow=True); d.wait_ready()
    r = d.req("pipeline.status"); j = jobs(r)[0]
    rec("C6b", "load_recovery", {"jobStatus": j["status"], "stages": stg(j), "running": r["result"]["running"]})
    st = d.req("pipeline.start", {"igniteExisting": True})
    time.sleep(1.5)
    r2 = d.req("pipeline.status"); j2 = jobs(r2)[0]
    rec("C6b", "ignite", {"jobsCount": st["result"]["jobsCount"], "jobStatus": j2["status"],
                         "stages": stg(j2), "running": r2["result"]["running"]})
    d.req("pipeline.quit"); d.wait(10)


# A2b: 非对象 JSON 崩溃体 + 崩溃标记清理
def a2b():
    root = os.path.join(WORK, "a2b")
    d = D(root); d.wait_ready()
    d.p.stdin.write("[]\n"); d.p.stdin.flush(); time.sleep(1.2)
    code = d.p.poll()
    crash = os.path.join(root, "pipeline_daemon.crash.json")
    body = json.load(open(crash, encoding="utf-8")) if os.path.isfile(crash) else None
    rec("A2b", "crash", {"exit": code, "body": body})
    d.kill()
    lock = os.path.join(root, "pipeline_daemon.lock")
    if os.path.isfile(lock): os.remove(lock)
    d2 = D(root); d2.wait_ready()
    rec("A2b", "clean_start", {"crashMarkerAfterStart": os.path.isfile(crash)})
    d2.req("pipeline.quit"); d2.wait(10)


for fn in (c4b, c5b, c6b, a2b):
    try:
        fn()
    except Exception as e:
        import traceback
        rec(fn.__name__, "EXCEPTION", {"error": repr(e), "trace": traceback.format_exc()[-1500:]})

json.dump(R, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("\nREPORT:", OUT)
