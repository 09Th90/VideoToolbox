# -*- coding: utf-8 -*-
# @version 4.22.5

"""流水线现状深度探针（临时数据根，绝不写生产）。"""
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid

PYROOT = r"D:\Agent Work\软件开发\视频工具箱"
PY = os.path.join(PYROOT, "tools", "python", "python.exe")
ENTRY = os.path.join(PYROOT, "src", "features", "_pipeline_daemon.py")
PROD_STATE = os.path.join(PYROOT, "data", "pipeline_state.json")
WORK = tempfile.mkdtemp(prefix="vt-pipe-probe-")
OUT = os.path.join(WORK, "report.json")
RESULTS = {"workRoot": WORK, "cases": {}}


def rec(case, key, value):
    RESULTS["cases"].setdefault(case, {})[key] = value
    print("[%s] %s = %s" % (case, key, json.dumps(value, ensure_ascii=False)[:600]))


class Daemon:
    def __init__(self, root, state_file=None, fake=True, extra_args=None, allow_prod=False):
        self.root = root
        os.makedirs(os.path.join(root, "data"), exist_ok=True)
        argv = [PY, ENTRY, "--data-root", root]
        if state_file:
            argv += ["--state-file", state_file]
        if fake:
            argv.append("--fake-stages")
        if allow_prod:
            argv.append("--allow-prod-state")
        argv += list(extra_args or [])
        env = dict(os.environ)
        env.update({
            "VT_DATA_ROOT": root,
            "PYTHONUTF8": "1",
            "PYTHONIOENCODING": "utf-8",
            "PYTHONUNBUFFERED": "1",
        })
        self.argv = argv
        self.p = subprocess.Popen(
            argv, cwd=PYROOT, env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace", bufsize=1,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.lines = queue.Queue()
        self.events = []
        self.responses = {}
        self.stderr = []
        self._alive = True
        threading.Thread(target=self._reader, daemon=True).start()
        threading.Thread(target=self._err_reader, daemon=True).start()
        self.ready_frame = None

    def _reader(self):
        for line in self.p.stdout:
            self.lines.put(line.rstrip("\n"))
        self._alive = False

    def _err_reader(self):
        for line in self.p.stderr:
            self.stderr.append(line.rstrip("\n"))

    def pump(self, seconds=0.2):
        end = time.time() + seconds
        while time.time() < end or not self.lines.empty():
            try:
                line = self.lines.get(timeout=0.05)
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
            self.pump(0.1)
            if self.ready_frame is not None:
                return self.ready_frame
            if self.p.poll() is not None:
                raise RuntimeError("daemon exited before ready: %s stderr=%s" % (self.p.returncode, self.stderr[-10:]))
        raise RuntimeError("ready timeout; stderr=%s" % self.stderr[-10:])

    def send_raw(self, text):
        self.p.stdin.write(text + "\n")
        self.p.stdin.flush()

    def req(self, op, params=None, version="1.0.0", rid=None, timeout=20, raw_version=False):
        rid = rid or ("probe-" + uuid.uuid4().hex[:10])
        frame = {"version": version, "requestId": rid, "op": op, "params": params if params is not None else {}}
        if raw_version:
            frame = {"version": version, "op": op, "params": params if params is not None else {}}
        self.send_raw(json.dumps(frame, ensure_ascii=False))
        end = time.time() + timeout
        while time.time() < end:
            self.pump(0.05)
            if rid in self.responses:
                return self.responses.pop(rid)
            if self.p.poll() is not None:
                raise RuntimeError("daemon exited during %s code=%s stderr=%s" % (op, self.p.returncode, self.stderr[-10:]))
        raise RuntimeError("timeout waiting %s" % op)

    def wait(self, timeout=15):
        try:
            return self.p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            return None

    def kill(self):
        if self.p.poll() is None:
            subprocess.run(["taskkill", "/PID", str(self.p.pid), "/T", "/F"],
                           capture_output=True, windowsHide=True)

    def close(self):
        self.kill()


def status_jobs(resp):
    return (resp.get("result") or {}).get("jobs") or []


def stage_map(job):
    return {s["key"]: s["state"] for s in job.get("stages") or []}


# ============================================================
# A. 9 op + 协议边界
# ============================================================
def case_a():
    root = os.path.join(WORK, "a")
    d = Daemon(root)
    ready = d.wait_ready()
    rec("A", "ready", {k: ready.get(k) for k in ("protocol", "startupMs", "fakeStages", "stateFile")})
    st = d.req("pipeline.status")
    rec("A", "initial", {"ok": st["ok"], "auto": st["result"]["auto"], "workers": st["result"]["workers"], "jobs": len(st["result"]["jobs"])})

    rec("A", "addLink_invalid_ftp", d.req("pipeline.addLink", {"url": "ftp://x/y"}))
    rec("A", "addLink_empty", d.req("pipeline.addLink", {"url": ""}))
    rec("A", "addLink_missing", d.req("pipeline.addLink", {}))

    url = "https://example.com/probe-" + uuid.uuid4().hex[:6]
    add = d.req("pipeline.addLink", {"url": url})
    jid = add["result"]["jobId"]
    rec("A", "addLink_ok", {"ok": add["ok"], "jobId": jid, "existing": add["result"]["existing"], "statusJobs": len(add["result"]["status"]["jobs"])})
    dup = d.req("pipeline.addLink", {"url": url})
    rec("A", "addLink_dup", {"existing": dup["result"]["existing"], "sameId": dup["result"]["jobId"] == jid, "message": dup["result"]["message"]})

    job = status_jobs(d.req("pipeline.status"))[0]
    rec("A", "link_job_shape", {"kind": job["kind"], "chain": [s["key"] for s in job["stages"]], "labels": [s["label"] for s in job["stages"]], "status": job["status"], "url": job["url"][:40]})

    # setAuto 差分
    before_events = len([e for e in d.events if e.get("type") == "pipeline:state"])
    auto_off = d.req("pipeline.setAuto", {"flag": False})
    d.pump(0.3)
    diff_events = [e for e in d.events if e.get("type") == "pipeline:state"][before_events:]
    rec("A", "setAuto_off", {"ok": auto_off["ok"], "auto": auto_off["result"]["auto"],
                             "diffKeys": [sorted(e.get("changed", {}).keys()) for e in diff_events]})
    rec("A", "setAuto_missing_flag", {"ok": d.req("pipeline.setAuto", {}).get("ok")})
    d.req("pipeline.setAuto", {"flag": True})

    for val in (0, 9, 3.5, "4", None):
        r = d.req("pipeline.setWorkers", {"workers": val})
        rec("A", "setWorkers_%r" % (val,), {"ok": r["ok"], "code": (r.get("error") or {}).get("code")})
    w = d.req("pipeline.setWorkers", {"workers": 2})
    rec("A", "setWorkers_2", {"ok": w["ok"], "workers": w["result"]["workers"]})

    rec("A", "retry_unknown_job", d.req("pipeline.retry", {"jobId": "link_nope"}))
    rec("A", "retry_waiting_stage", d.req("pipeline.retry", {"jobId": jid, "stage": "calib2"}))
    rec("A", "retry_unknown_stage", d.req("pipeline.retry", {"jobId": jid, "stage": "nope"}))
    rt = d.req("pipeline.retry", {"jobId": jid})
    rec("A", "retry_all_waiting", {"ok": rt["ok"], "result": rt["result"]})

    # 等假链跑完
    final = None
    end = time.time() + 40
    while time.time() < end:
        time.sleep(0.5)
        r = d.req("pipeline.status")
        jobs = status_jobs(r)
        if jobs:
            final = jobs[0]
            if final["status"] in ("done", "failed", "skipped"):
                break
    rec("A", "fake_chain_final", {"status": final["status"] if final else None,
                                  "stages": stage_map(final) if final else None,
                                  "progress": final.get("progress") if final else None})

    # 事件序列检查
    state_events = [e for e in d.events if e.get("type") == "pipeline:state"]
    seqs = [e.get("seq") for e in state_events]
    rec("A", "state_events", {"count": len(state_events), "seqStrict": all(b > a for a, b in zip(seqs, seqs[1:])),
                              "hasFirstFull": bool(state_events and state_events[0].get("changed", {}).get("jobs")),
                              "removedEver": sorted({x for e in state_events for x in e.get("removed", [])})})

    # 空闲 2.5s 无心跳
    n0 = len([e for e in d.events if e.get("type") == "pipeline:state"])
    d.pump(2.5)
    n1 = len([e for e in d.events if e.get("type") == "pipeline:state"])
    rec("A", "idle_no_heartbeat", {"delta": n1 - n0})

    # 清空
    cl = d.req("pipeline.clear")
    rec("A", "clear", {"ok": cl["ok"], "result": cl["result"], "jobsAfter": len(status_jobs(cl))})
    d.pump(0.5)
    removed = [x for e in d.events if e.get("type") == "pipeline:state" for x in e.get("removed", [])]
    rec("A", "clear_removed_event", {"removedHasJob": jid in removed})

    rec("A", "scan_empty", {"ok": d.req("pipeline.scan")["ok"], "jobs": d.req("pipeline.scan")["result"]["jobsCount"]})
    rec("A", "start_empty", {"ok": d.req("pipeline.start")["ok"], "jobs": d.req("pipeline.start")["result"]["jobsCount"]})

    # 协议边界
    rec("A", "bad_op", {"ok": d.req("pipeline.nope").get("ok"), "code": (d.req("pipeline.nope").get("error") or {}).get("code")})
    r = d.req("pipeline.status", {"unexpected": 1})
    rec("A", "extra_params_accepted", {"ok": r["ok"]})
    r = d.req("pipeline.status", version="9.9.9")
    rec("A", "bogus_version_accepted", {"ok": r["ok"]})
    rec("A", "missing_requestId", d.req("pipeline.status", raw_version=True))
    r = d.req("pipeline.status", params=[])
    rec("A", "params_array", {"ok": r.get("ok"), "code": (r.get("error") or {}).get("code")})

    # 非对象 JSON 行（预期: 进程崩溃）
    before = d.p.returncode
    try:
        d.send_raw("[]")
        time.sleep(1.5)
        code = d.p.poll()
        rec("A", "non_object_json", {"exitCode": code, "stderrTail": d.stderr[-3:],
                                     "crashMarker": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json"))})
    except Exception as e:
        rec("A", "non_object_json", {"sendError": str(e)})
    d.close()

    # 重启 → quit 干净退出
    d2 = Daemon(root)
    d2.wait_ready()
    q = d2.req("pipeline.quit")
    code = d2.wait(15)
    rec("A", "quit", {"ok": q["ok"], "result": q["result"], "exitCode": code,
                      "lockExists": os.path.isfile(os.path.join(root, "pipeline_daemon.lock")),
                      "crashExists": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json")),
                      "bye": [e for e in d2.events if e.get("event") == "bye"]})


# ============================================================
# B. 生产状态副本映射
# ============================================================
def case_b():
    root = os.path.join(WORK, "b")
    os.makedirs(os.path.join(root, "data"), exist_ok=True)
    cfg = {"pipeline_auto": False, "pipeline_workers": 3, "pipeline_ai_calib": True}
    with open(os.path.join(root, "data", "config.json"), "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False)
    state_copy = os.path.join(root, "prod-copy.json")
    with open(PROD_STATE, "r", encoding="utf-8") as f:
        data = json.load(f)
    # 防跑：全部改 bootstrap，RUNNING/READY 降为 WAITING；auto false
    for j in data.get("jobs", {}).values():
        j["bootstrap"] = True
        for st in (j.get("stages") or {}).values():
            if st.get("state") in ("running", "ready"):
                st["state"] = "waiting"
    with open(state_copy, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    d = Daemon(root, state_file=state_copy)
    ready = d.wait_ready()
    r = d.req("pipeline.status")
    jobs = status_jobs(r)
    from collections import Counter
    statuses = Counter(j["status"] for j in jobs)
    kinds = Counter(j["kind"] for j in jobs)
    bad_status = [j["status"] for j in jobs if j["status"] not in
                  ("waiting", "ready", "running", "done", "failed", "skipped")]
    bad_stage = [(j["id"], s["key"], s["state"]) for j in jobs for s in j["stages"]
                 if s["key"] not in ("download", "merge", "transcribe", "translate", "calib1", "calib2", "publish", "package")
                 or s["state"] not in ("waiting", "ready", "running", "done", "failed", "skipped")]
    missing_stage = [j["id"] for j in jobs if not j["stages"]]
    rec("B", "ready", {"jobs": len(jobs), "auto": r["result"]["auto"], "workers": r["result"]["workers"],
                       "statusCount": dict(statuses), "kindCount": dict(kinds),
                       "badStatus": bad_status[:5], "badStage": bad_stage[:5], "missingStages": missing_stage[:5]})
    # 对照：中文原生状态 vs 契约状态
    pairs = []
    for jid, jd in data["jobs"].items():
        mapped = next((x for x in jobs if x["id"] == jid), None)
        if mapped:
            pairs.append({"native": jd.get("status"), "mapped": mapped["status"],
                          "chainStages": {s["key"]: s["state"] for s in mapped["stages"]}})
    mismatch = [p for p in pairs if (("已完成" in p["native"]) != (p["mapped"] == "done"))]
    rec("B", "native_vs_mapped_sample", pairs[:6])
    rec("B", "suspicious_mapping", mismatch[:8])
    rec("B", "mismatchCount", len(mismatch))
    q = d.req("pipeline.quit")
    d.wait(10)


# ============================================================
# C. 恢复/锁/损坏
# ============================================================
def write_state(path, job):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = {"version": 1, "saved": time.time(), "auto": True, "ai_calib": True,
            "workers": 3, "dismissed": {}, "jobs": {job["id"]: job}}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)


def case_c():
    # C1 损坏状态
    root = os.path.join(WORK, "c1")
    os.makedirs(os.path.join(root, "data"), exist_ok=True)
    sp = os.path.join(root, "data", "pipeline_state.json")
    with open(sp, "w", encoding="utf-8") as f:
        f.write("{ this is not json")
    d = Daemon(root)
    d.wait_ready()
    r = d.req("pipeline.status")
    rec("C1", "corrupt_state", {"jobs": len(status_jobs(r)), "brokenExists": os.path.isfile(sp + ".broken"),
                                "stateExists": os.path.isfile(sp)})
    d.req("pipeline.quit"); d.wait(10)

    # C2 陈旧锁（死 pid）
    root = os.path.join(WORK, "c2")
    os.makedirs(root, exist_ok=True)
    lp = os.path.join(root, "pipeline_daemon.lock")
    with open(lp, "w", encoding="utf-8") as f:
        json.dump({"pid": 999999, "protocol": "1.0.0", "startedAt": "x"}, f)
    d = Daemon(root)
    d.wait_ready()
    with open(lp, encoding="utf-8") as f:
        newlock = json.load(f)
    rec("C2", "stale_lock", {"newPid": newlock.get("pid"), "oldPidReplaced": newlock.get("pid") != 999999})
    d.req("pipeline.quit"); d.wait(10)
    rec("C2", "lock_released", {"exists": os.path.isfile(lp)})

    # C3 外部存活进程锁（pwsh）
    root = os.path.join(WORK, "c3")
    os.makedirs(root, exist_ok=True)
    lp = os.path.join(root, "pipeline_daemon.lock")
    with open(lp, "w", encoding="utf-8") as f:
        json.dump({"pid": os.getppid(), "protocol": "1.0.0", "startedAt": "x"}, f)
    d = Daemon(root)
    d.wait_ready()
    with open(lp, encoding="utf-8") as f:
        newlock = json.load(f)
    rec("C3", "foreign_live_lock", {"reclaimed": newlock.get("pid") != os.getppid(), "newPid": newlock.get("pid")})
    d.req("pipeline.quit"); d.wait(10)

    # C4 运行中崩溃 → 重启
    root = os.path.join(WORK, "c4")
    d = Daemon(root)
    d.wait_ready()
    add = d.req("pipeline.addLink", {"url": "https://example.com/crash"})
    jid = add["result"]["jobId"]
    d.kill()
    code = d.wait(10)
    rec("C4", "hard_kill", {"exitCode": code, "crashMarker": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json")),
                            "lockExists": os.path.isfile(os.path.join(root, "pipeline_daemon.lock"))})
    d2 = Daemon(root)
    d2.wait_ready()
    status = d2.req("pipeline.status")
    jobs = status_jobs(status)
    rec("C4", "restart_after_kill", {"jobs": len(jobs), "jobStatus": jobs[0]["status"] if jobs else None,
                                     "running": status["result"]["running"]})
    d2.req("pipeline.quit"); d2.wait(10)

    # C5 stdin EOF 非 quit
    root = os.path.join(WORK, "c5")
    d = Daemon(root)
    d.wait_ready()
    d.p.stdin.close()
    code = d.wait(10)
    rec("C5", "stdin_eof", {"exitCode": code, "crashMarker": os.path.isfile(os.path.join(root, "pipeline_daemon.crash.json")),
                            "byeClean": [e.get("clean") for e in d.events if e.get("event") == "bye"]})
    d.close()

    # C6 预置 RUNNING → 重启恢复
    root = os.path.join(WORK, "c6")
    data_root = os.path.join(root, "data")
    video = os.path.join(root, "fixture.mp4")
    os.makedirs(os.path.dirname(video), exist_ok=True)
    with open(video, "wb") as f:
        f.write(b"\x00" * 64)
    job = {"id": "watch_recover", "name": "recover", "dir": root, "video": video,
           "kind": "watch", "url": "", "chain": ["download", "merge", "translate", "calib1", "calib2", "publish", "package"],
           "created": time.time(), "bootstrap": True,
           "stages": {k: {"state": "waiting", "error": "", "reason": "", "out": "", "ts": 0} for k in
                      ["download", "merge", "translate", "calib1", "calib2", "publish", "package"]}}
    job["stages"]["download"] = {"state": "done", "error": "", "reason": "", "out": video, "ts": 1}
    job["stages"]["merge"] = {"state": "running", "error": "", "reason": "", "out": "", "ts": 1}
    write_state(os.path.join(data_root, "pipeline_state.json"), job)
    d = Daemon(root)
    d.wait_ready()
    r = d.req("pipeline.status")
    j = status_jobs(r)[0]
    rec("C6", "running_recovery", {"jobStatus": j["status"], "stages": stage_map(j), "running": r["result"]["running"]})
    # igniteExisting 点火
    st = d.req("pipeline.start", {"igniteExisting": True})
    time.sleep(1.5)
    r2 = d.req("pipeline.status")
    j2 = status_jobs(r2)[0]
    rec("C6", "ignite_existing", {"startJobs": st["result"]["jobsCount"], "jobStatus": j2["status"], "stages": stage_map(j2)})
    d.req("pipeline.quit"); d.wait(10)


# ============================================================
# D. 并发槽 + clear deferred
# ============================================================
def case_d():
    root = os.path.join(WORK, "d")
    d = Daemon(root)
    d.wait_ready()
    d.req("pipeline.setWorkers", {"workers": 1})
    ids = []
    for i in range(8):
        r = d.req("pipeline.addLink", {"url": "https://example.com/conc-%d-%s" % (i, uuid.uuid4().hex[:4])})
        ids.append(r["result"]["jobId"])
    max_running = 0
    saw_deferred = None
    end = time.time() + 45
    while time.time() < end:
        r = d.req("pipeline.status")
        max_running = max(max_running, len(r["result"]["running"]))
        if saw_deferred is None and r["result"]["running"] and len(status_jobs(r)) >= 4:
            cl = d.req("pipeline.clear")
            saw_deferred = cl["result"]
            break
        time.sleep(0.1)
    rec("D", "workers1_max_running", max_running)
    rec("D", "clear_deferred", saw_deferred)
    d.pump(1.0)
    r = d.req("pipeline.status")
    rec("D", "after_clear", {"jobs": len(status_jobs(r)), "running": r["result"]["running"]})
    time.sleep(2)
    r = d.req("pipeline.status")
    rec("D", "after_deferred_settle", {"jobs": len(status_jobs(r)), "running": r["result"]["running"]})

    # 放大并发 4，跑 10 条，测全链完成与最大并发
    d.req("pipeline.setWorkers", {"workers": 4})
    for i in range(10):
        d.req("pipeline.addLink", {"url": "https://example.com/conc2-%d-%s" % (i, uuid.uuid4().hex[:4])})
    max_running = 0
    end = time.time() + 90
    last = None
    while time.time() < end:
        r = d.req("pipeline.status")
        max_running = max(max_running, len(r["result"]["running"]))
        jobs = status_jobs(r)
        last = jobs
        if jobs and all(j["status"] in ("done", "failed", "skipped") for j in jobs):
            break
        time.sleep(0.2)
    from collections import Counter
    rec("D", "workers4_run", {"maxRunning": max_running, "jobs": len(last or []),
                              "statusCount": dict(Counter(j["status"] for j in (last or []))),
                              "anyRunning": bool(r["result"]["running"])})
    d.req("pipeline.quit"); d.wait(10)


for fn in (case_a, case_b, case_c, case_d):
    name = fn.__name__
    try:
        fn()
    except Exception as e:
        import traceback
        rec(name, "EXCEPTION", {"error": repr(e), "trace": traceback.format_exc()[-1500:]})

with open(OUT, "w", encoding="utf-8") as f:
    json.dump(RESULTS, f, ensure_ascii=False, indent=2)
print("\nREPORT:", OUT)
