# -*- coding: utf-8 -*-
# @version 4.22.5

"""第二支探针：协议边界 / 崩溃恢复 / 并发与 deferred clear（测试侧慢速 fake）。"""
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
import uuid

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
ENTRY = os.path.join(PYROOT, "src", "features", "_pipeline_daemon.py")
WORK = tempfile.mkdtemp(prefix="vt-pipe-probe2-")
OUT = os.path.join(WORK, "report.json")
RESULTS = {"workRoot": WORK, "cases": {}}

# 测试侧慢速 fake 包装器（不改产品代码）：每个阶段 sleep 0.6s。
WRAPPER = os.path.join(WORK, "slow_daemon.py")
with open(WRAPPER, "w", encoding="utf-8") as f:
    f.write(r'''
import sys, time
sys.path.insert(0, r"%s\src")
import features._pipeline_daemon as d

_orig = d.PipelineDaemon._install_fake_stages
def _slow(self):
    _orig(self)
    for sd in self.pipe_mod.STAGES:
        fast = sd.run
        def run(job, ctx, _f=fast):
            time.sleep(0.6)
            return _f(job, ctx)
        sd.run = run
d.PipelineDaemon._install_fake_stages = _slow
sys.exit(d.main(sys.argv[1:]))
''' % PYROOT)


def rec(case, key, value):
    RESULTS["cases"].setdefault(case, {})[key] = value
    print("[%s] %s = %s" % (case, key, json.dumps(value, ensure_ascii=False)[:800]))


class Daemon:
    def __init__(self, root, state_file=None, fake=True, slow=False):
        self.root = root
        os.makedirs(os.path.join(root, "data"), exist_ok=True)
        script = WRAPPER if slow else ENTRY
        argv = [PY, script, "--data-root", root]
        if state_file:
            argv += ["--state-file", state_file]
        if fake:
            argv.append("--fake-stages")
        env = dict(os.environ)
        env.update({"VT_DATA_ROOT": root, "PYTHONUTF8": "1",
                    "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"})
        self.p = subprocess.Popen(argv, cwd=PYROOT, env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, encoding="utf-8",
                                  errors="replace", bufsize=1,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.lines = queue.Queue()
        self.events = []
        self.responses = {}
        self.stderr = []
        self.ready_frame = None
        threading.Thread(target=self._reader, daemon=True).start()
        threading.Thread(target=self._err_reader, daemon=True).start()

    def _reader(self):
        for line in self.p.stdout:
            self.lines.put(line.rstrip("\n"))

    def _err_reader(self):
        for line in self.p.stderr:
            self.stderr.append(line.rstrip("\n"))

    def pump(self, seconds=0.1):
        end = time.time() + seconds
        while time.time() < end or not self.lines.empty():
            try:
                line = self.lines.get(timeout=0.03)
            except queue.Empty:
                if time.time() >= end:
                    break
                continue
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
            except Exception:
                self.events.append({"type": "raw", "line": line})
                continue
            self.events.append(obj)
            if obj.get("event") == "ready":
                self.ready_frame = obj
            elif "requestId" in obj:
                self.responses[obj.get("requestId")] = obj

    def wait_ready(self, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.05)
            if self.ready_frame:
                return self.ready_frame
            if self.p.poll() is not None:
                raise RuntimeError("exit before ready %s %s" % (self.p.returncode, self.stderr[-5:]))
        raise RuntimeError("ready timeout")

    def req(self, op, params=None, rid=None, timeout=20):
        rid = rid or ("p2-" + uuid.uuid4().hex[:10])
        self.p.stdin.write(json.dumps({"version": "1.0.0", "requestId": rid, "op": op,
                                       "params": params or {}}, ensure_ascii=False) + "\n")
        self.p.stdin.flush()
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.03)
            if rid in self.responses:
                return self.responses.pop(rid)
            if self.p.poll() is not None:
                raise RuntimeError("exit during %s %s %s" % (op, self.p.returncode, self.stderr[-5:]))
        raise RuntimeError("timeout " + op)

    def wait(self, t=15):
        try:
            return self.p.wait(timeout=t)
        except subprocess.TimeoutExpired:
            return None

    def kill(self):
        if self.p.poll() is None:
            subprocess.run(["taskkill", "/PID", str(self.p.pid), "/T", "/F"],
                           capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def jobs_of(resp):
    return (resp.get("result") or {}).get("jobs") or []


def stages_of(job):
    return {s["key"]: s["state"] for s in job.get("stages") or []}


# A2. 缺 requestId / 非对象 JSON
def case_a2():
    root = os.path.join(WORK, "a2")
    d = Daemon(root)
    d.wait_ready()
    d.p.stdin.write(json.dumps({"version": "1.0.0", "op": "pipeline.status", "params": {}}) + "\n")
    d.p.stdin.flush()
    d.pump(0.8)
    resp = [e for e in d.events if "requestId" in e]
    rec("A2", "missing_requestId", {"responses": [{"requestId": e.get("requestId"), "ok": e.get("ok")} for e in resp]})
    d.p.stdin.write("[]\n"); d.p.stdin.flush()
    time.sleep(1.5)
    code = d.p.poll()
    rec("A2", "non_object_json", {"exitCode": code, "stderrTail": d.stderr[-4:],
                                  "crashMarker": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json"))})
    d.kill()
    d2 = Daemon(root)
    d2.wait_ready()
    rec("A2", "restart_after_crash", {"ok": d2.req("pipeline.status")["ok"]})
    d2.req("pipeline.quit"); d2.wait(10)


# C4-C6. 崩溃 / EOF / RUNNING 恢复 / igniteExisting
def write_state(path, job, auto=True):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "saved": time.time(), "auto": auto, "ai_calib": True,
                   "workers": 3, "dismissed": {}, "jobs": {job["id"]: job}}, f, ensure_ascii=False)


def case_c():
    root = os.path.join(WORK, "c4")
    d = Daemon(root, slow=True)
    d.wait_ready()
    add = d.req("pipeline.addLink", {"url": "https://example.com/crash"})
    jid = add["result"]["jobId"]
    # 等 running
    running_seen = None
    end = time.time() + 10
    while time.time() < end:
        r = d.req("pipeline.status")
        if r["result"]["running"]:
            running_seen = r["result"]
            break
        time.sleep(0.1)
    rec("C4", "running_snapshot", {"running": running_seen["running"] if running_seen else None,
                                   "jobStatus": jobs_of(r)[0]["status"] if jobs_of(r) else None})
    d.kill()
    code = d.wait(10)
    rec("C4", "hard_kill", {"exitCode": code,
                            "crashMarker": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json")),
                            "lockExists": os.path.isfile(os.path.join(root, "pipeline_daemon.lock"))})
    d2 = Daemon(root, slow=True)
    d2.wait_ready()
    st = d2.req("pipeline.status")
    rec("C4", "restart_after_kill", {"jobs": len(jobs_of(st)),
                                     "jobStatus": jobs_of(st)[0]["status"] if jobs_of(st) else None,
                                     "stages": stages_of(jobs_of(st)[0]) if jobs_of(st) else None,
                                     "running": st["result"]["running"]})
    d2.req("pipeline.quit"); d2.wait(10)

    root = os.path.join(WORK, "c5")
    d = Daemon(root)
    d.wait_ready()
    d.p.stdin.close()
    code = d.wait(10)
    rec("C5", "stdin_eof", {"exitCode": code,
                            "crashMarker": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json")),
                            "byeClean": [e.get("clean") for e in d.events if e.get("event") == "bye"]})
    d.kill()

    root = os.path.join(WORK, "c6")
    droot = os.path.join(root, "data")
    video = os.path.join(root, "fixture.mp4")
    os.makedirs(os.path.dirname(video), exist_ok=True)
    with open(video, "wb") as f:
        f.write(b"\x00" * 64)
    chain = ["download", "merge", "translate", "calib1", "calib2", "publish", "package"]
    stages = {k: {"state": "waiting", "error": "", "reason": "", "out": "", "ts": 0} for k in chain}
    stages["download"] = {"state": "done", "error": "", "reason": "", "out": video, "ts": 1}
    stages["merge"] = {"state": "running", "error": "", "reason": "", "out": "", "ts": 1}
    job = {"id": "watch_recover", "name": "recover", "dir": root, "video": video,
           "kind": "watch", "url": "", "chain": chain, "created": time.time(),
           "bootstrap": True, "stages": stages}
    write_state(os.path.join(droot, "pipeline_state.json"), job)
    d = Daemon(root, slow=True)
    d.wait_ready()
    r = d.req("pipeline.status")
    j = jobs_of(r)[0]
    rec("C6", "running_recovery", {"jobStatus": j["status"], "stages": stages_of(j),
                                   "running": r["result"]["running"]})
    st = d.req("pipeline.start", {"igniteExisting": True})
    time.sleep(1.2)
    r2 = d.req("pipeline.status")
    j2 = jobs_of(r2)[0]
    rec("C6", "ignite_existing", {"jobsCount": st["result"]["jobsCount"],
                                  "jobStatus": j2["status"], "stages": stages_of(j2),
                                  "running": r2["result"]["running"]})
    # 再起一个 watch 任务看 ignite_existing 是否粘住（通过 scan 不便；直接读 daemon 内部不可）
    d.req("pipeline.quit"); d.wait(10)


# D. 并发 / clear deferred / 运行中 quit
def case_d():
    root = os.path.join(WORK, "d")
    d = Daemon(root, slow=True)
    d.wait_ready()
    d.req("pipeline.setWorkers", {"workers": 1})
    for i in range(8):
        d.req("pipeline.addLink", {"url": "https://example.com/slow-%d-%s" % (i, uuid.uuid4().hex[:4])})
    max_running = 0
    clear_result = None
    quit_result = None
    end = time.time() + 30
    while time.time() < end:
        r = d.req("pipeline.status")
        max_running = max(max_running, len(r["result"]["running"]))
        jobs = jobs_of(r)
        if clear_result is None and len(r["result"]["running"]) > 0 and len(jobs) >= 4:
            clear_result = d.req("pipeline.clear")["result"]
            rec("D", "clear_while_running", clear_result)
            continue
        if clear_result is not None and quit_result is None:
            # clear 后稍等，再测运行中 quit
            time.sleep(1.0)
            q = d.req("pipeline.quit")
            quit_result = {"resp": q, "exit": d.wait(10),
                           "lock": os.path.isfile(os.path.join(root, "pipeline_daemon.lock"))}
            break
        time.sleep(0.15)
    rec("D", "workers1_max_running", max_running)
    rec("D", "quit_while_running", quit_result)
    # 清空后的状态文件：在跑阶段是否以 running 落盘
    sp = os.path.join(root, "data", "pipeline_state.json")
    if os.path.isfile(sp):
        with open(sp, encoding="utf-8") as f:
            saved = json.load(f)
        running_stages = []
        for jid, jd in saved.get("jobs", {}).items():
            for k, st in (jd.get("stages") or {}).items():
                if st.get("state") == "running":
                    running_stages.append((jid, k))
        rec("D", "state_after_quit", {"jobs": len(saved.get("jobs", {})),
                                      "runningStages": running_stages[:5],
                                      "saved": bool(saved.get("saved"))})

    # 重启后清空是否完成、running 是否归零
    d2 = Daemon(root, slow=True)
    d2.wait_ready()
    r = d2.req("pipeline.status")
    rec("D", "restart_after_quit", {"jobs": len(jobs_of(r)), "running": r["result"]["running"]})
    d2.req("pipeline.quit"); d2.wait(10)


for fn in (case_a2, case_c, case_d):
    try:
        fn()
    except Exception as e:
        import traceback
        rec(fn.__name__, "EXCEPTION", {"error": repr(e), "trace": traceback.format_exc()[-1600:]})

with open(OUT, "w", encoding="utf-8") as f:
    json.dump(RESULTS, f, ensure_ascii=False, indent=2)
print("\nREPORT:", OUT)
