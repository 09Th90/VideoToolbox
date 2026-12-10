# -*- coding: utf-8 -*-
# @version 4.22.5

"""补充探针：scan 发现、start 点火、慢链并发/延迟清空。全部临时数据根。"""
import json, os, queue, shutil, subprocess, sys, tempfile, threading, time, uuid

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
ENTRY = os.path.join(PYROOT, "src", "features", "_pipeline_daemon.py")
WORK = tempfile.mkdtemp(prefix="vt-pipe-probe5-")
OUT = os.path.join(WORK, "report.json")
R = {"workRoot": WORK, "cases": {}}


def rec(case, key, value):
    R["cases"].setdefault(case, {})[key] = value
    print("[%s] %s = %s" % (case, key, json.dumps(value, ensure_ascii=False)[:700]))


class D:
    def __init__(self, root, entry=None, slow=False, state_file=None):
        self.root = root
        os.makedirs(os.path.join(root, "data"), exist_ok=True)
        argv = [PY, entry or ENTRY, "--data-root", root]
        if state_file:
            argv += ["--state-file", state_file]
        argv += ["--fake-stages"]
        env = dict(os.environ, VT_DATA_ROOT=root, PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
        self.p = subprocess.Popen(argv, cwd=PYROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", bufsize=1,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.q = queue.Queue(); self.err = []; self.frames = []; self.res = {}; self.ready = None
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._err, daemon=True).start()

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
            try:
                o = json.loads(line)
            except Exception:
                self.frames.append({"raw": line}); continue
            self.frames.append(o)
            if o.get("event") == "ready":
                self.ready = o
            rid = o.get("requestId")
            if rid:
                self.res[rid] = o

    def wait_ready(self, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.1)
            if self.ready:
                return self.ready
            if self.p.poll() is not None:
                raise RuntimeError("exit before ready %s %s" % (self.p.returncode, self.err[-8:]))
        raise RuntimeError("ready timeout")

    def req(self, op, params=None, version="1.0.0", timeout=15):
        rid = "p" + uuid.uuid4().hex[:10]
        self.p.stdin.write(json.dumps({"version": version, "requestId": rid, "op": op, "params": params if params is not None else {}}, ensure_ascii=False) + "\n")
        self.p.stdin.flush()
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.03)
            if rid in self.res:
                return self.res.pop(rid)
            if self.p.poll() is not None:
                raise RuntimeError("exit during %s code=%s" % (op, self.p.returncode))
        raise RuntimeError("timeout %s" % op)

    def send_raw(self, text):
        self.p.stdin.write(text + "\n"); self.p.stdin.flush()

    def wait(self, timeout=10):
        try:
            return self.p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            return None

    def kill(self):
        if self.p.poll() is None:
            subprocess.run(["taskkill", "/PID", str(self.p.pid), "/T", "/F"], capture_output=True,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def jobs(r):
    return (r.get("result") or {}).get("jobs") or []


def wait_status(d, pred, timeout=15, interval=0.03):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = d.req("pipeline.status")
        if pred(last):
            return last
        time.sleep(interval)
    return last


def case_scan_start():
    root = os.path.join(WORK, "scan")
    dl = os.path.join(root, "downloads")
    vdir = os.path.join(dl, "Probe Video")
    os.makedirs(vdir, exist_ok=True)
    vid = os.path.join(vdir, "Probe Video.mp4")
    with open(vid, "wb") as f:
        f.write(b"\x00" * 2048)
    os.makedirs(os.path.join(root, "data"), exist_ok=True)
    with open(os.path.join(root, "data", "config.json"), "w", encoding="utf-8") as f:
        json.dump({"pipeline_auto": False, "pipeline_workers": 3, "pipeline_ai_calib": True, "download_dir": dl}, f)
    d = D(root); d.wait_ready()
    st0 = d.req("pipeline.status")
    rec("SCAN", "before", {"jobs": len(jobs(st0)), "auto": st0["result"]["auto"]})
    scan = d.req("pipeline.scan")
    st1 = wait_status(d, lambda r: len(jobs(r)) >= 1, 5)
    rec("SCAN", "after", {"scan": scan.get("result"), "jobs": len(jobs(st1)), "sample": [(j["name"], j["status"], [s["state"] for s in j["stages"]]) for j in jobs(st1)[:2]]})
    j0 = jobs(st1)[0] if jobs(st1) else None
    if j0:
        rec("SCAN", "job_zero", {"id": j0["id"], "status": j0["status"], "video": j0.get("video"), "dir": j0.get("dir")})
    # start with auto false / ignite false -> should not run
    start = d.req("pipeline.start", {"igniteExisting": False})
    time.sleep(0.4)
    st2 = d.req("pipeline.status")
    rec("SCAN", "start_auto_off", {"result": start.get("result"), "jobs": len(jobs(st2)), "running": st2["result"]["running"]})
    # set auto true + start -> run
    d.req("pipeline.setAuto", {"flag": True})
    start2 = d.req("pipeline.start", {"igniteExisting": True})
    fin = wait_status(d, lambda r: bool(jobs(r)) and all(j["status"] in ("done", "failed", "skipped") for j in jobs(r)), 20)
    rec("SCAN", "start_auto_on", {"result": start2.get("result"), "status": [(j["status"], j.get("progress")) for j in jobs(fin)]})
    cl = d.req("pipeline.clear")
    rec("SCAN", "clear", {"result": cl.get("result"), "jobsAfter": len(jobs(cl))})
    d.req("pipeline.quit"); d.wait(10)


def case_bootstrap_ignite():
    root = os.path.join(WORK, "ignite")
    dl = os.path.join(root, "downloads")
    vdir = os.path.join(dl, "Existing")
    os.makedirs(vdir, exist_ok=True)
    vid = os.path.join(vdir, "Existing.mp4")
    with open(vid, "wb") as f:
        f.write(b"\x00" * 2048)
    os.makedirs(os.path.join(root, "data"), exist_ok=True)
    with open(os.path.join(root, "data", "config.json"), "w", encoding="utf-8") as f:
        json.dump({"pipeline_auto": True, "pipeline_workers": 2, "download_dir": dl}, f)
    d = D(root); d.wait_ready()
    st = wait_status(d, lambda r: len(jobs(r)) >= 1, 5)
    time.sleep(0.4)
    j = jobs(d.req("pipeline.status"))[0]
    rec("IGNITE", "bootstrap_before", {"status": j["status"], "stages": {s["key"]: s["state"] for s in j["stages"]}})
    st2 = d.req("pipeline.start", {"igniteExisting": True})
    fin = wait_status(d, lambda r: all(x["status"] in ("done", "failed", "skipped") for x in jobs(r)), 20)
    rec("IGNITE", "after", {"start": st2.get("result"), "status": [(x["status"], x.get("progress")) for x in jobs(fin)]})
    d.req("pipeline.quit"); d.wait(10)


def case_slow_concurrency():
    root = os.path.join(WORK, "slow")
    os.makedirs(os.path.join(root, "data"), exist_ok=True)
    with open(os.path.join(root, "data", "config.json"), "w", encoding="utf-8") as f:
        json.dump({"pipeline_auto": True, "pipeline_workers": 1}, f)
    slow = os.path.join(WORK, "slow_daemon.py")
    with open(slow, "w", encoding="utf-8") as f:
        f.write('''import sys, time\nsys.path.insert(0, r"%s")\nimport features._pipeline_daemon as d\n_orig=d.PipelineDaemon._install_fake_stages\ndef _slow(self):\n    _orig(self)\n    for sd in self.pipe_mod.STAGES:\n        fast=sd.run\n        def run(job, ctx, _f=fast):\n            time.sleep(0.6)\n            return _f(job, ctx)\n        sd.run=run\nd.PipelineDaemon._install_fake_stages=_slow\nsys.exit(d.main(sys.argv[1:]))\n''' % os.path.join(PYROOT, "src"))
    d = D(root, entry=slow); d.wait_ready()
    d.req("pipeline.setWorkers", {"workers": 1})
    for i in range(8):
        d.req("pipeline.addLink", {"url": "https://example.com/slow-%d-%s" % (i, uuid.uuid4().hex[:4])})
    maxrun = 0; clear_res = None
    end = time.time() + 30
    while time.time() < end:
        r = d.req("pipeline.status")
        maxrun = max(maxrun, len(r["result"]["running"]))
        if clear_res is None and len(r["result"]["running"]) >= 1 and len(jobs(r)) >= 4:
            clear_res = d.req("pipeline.clear")["result"]
            break
        time.sleep(0.03)
    rec("SLOW", "workers1", {"maxRunning": maxrun, "clear": clear_res, "jobsAtClear": len(jobs(r))})
    time.sleep(3)
    after = d.req("pipeline.status")
    rec("SLOW", "after_clear", {"jobs": len(jobs(after)), "running": after["result"]["running"]})
    # workers=4
    d.req("pipeline.setWorkers", {"workers": 4})
    for i in range(8):
        d.req("pipeline.addLink", {"url": "https://example.com/slow2-%d-%s" % (i, uuid.uuid4().hex[:4])})
    maxrun2 = 0; end = time.time() + 40
    while time.time() < end:
        r = d.req("pipeline.status")
        maxrun2 = max(maxrun2, len(r["result"]["running"]))
        if jobs(r) and all(j["status"] in ("done", "failed", "skipped") for j in jobs(r)):
            break
        time.sleep(0.03)
    rec("SLOW", "workers4", {"maxRunning": maxrun2, "jobs": len(jobs(r)), "statusCount": {}})
    d.req("pipeline.quit"); d.wait(10)


for fn in (case_scan_start, case_bootstrap_ignite, case_slow_concurrency):
    try:
        fn()
    except Exception as e:
        import traceback
        rec(fn.__name__, "EXCEPTION", {"error": repr(e), "trace": traceback.format_exc()[-1200:]})

with open(OUT, "w", encoding="utf-8") as f:
    json.dump(R, f, ensure_ascii=False, indent=2)
print("REPORT", OUT)
