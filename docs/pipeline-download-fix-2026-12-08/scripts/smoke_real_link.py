# -*- coding: utf-8 -*-
# @version 4.22.5

"""真实链路 smoke（2026-12-08 下载链路修复）。

全部落临时数据根，不写生产 data/。三步：
1. 下载页路径：media-service download-probe 真网探测用户链接，计时；
2. 流水线路径：同进程直调 _download_link_run_job（daemon 下载阶段同代码），
   命中 probe 缓存应跳过重新提取，真实下载原片到临时目录；
3. 断代理注入：--proxy 指向死端口，fetch_info_json 应快速失败（秒级），
   不再 180s 干等。

运行：tools\\python\\python.exe docs\\...\\scripts\\smoke_real_link.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time

ROOT = r"D:\Agent Work\软件开发\视频工具箱"
TS_ROOT = r"D:\Agent Work\软件开发\视频工具箱-TypeScript"
SRC = os.path.join(ROOT, "src")
PY = os.path.join(ROOT, "tools", "python", "python.exe")
MEDIA_CLI = os.path.join(SRC, "features", "_media_cli.py")
URL = "https://www.youtube.com/watch?v=41FRKVJ_Xtk"

TEMP_ROOT = tempfile.mkdtemp(prefix="vt-smoke-")
DATA_ROOT = os.path.join(TEMP_ROOT, "data-root")
DOWNLOAD_DIR = os.path.join(TEMP_ROOT, "download")
os.makedirs(os.path.join(DATA_ROOT, "data"), exist_ok=True)
os.makedirs(DOWNLOAD_DIR, exist_ok=True)
# 下载目录沿用用户配置（D:\原片），不做隔离；仅数据根/状态落临时目录。
os.environ["VT_DATA_ROOT"] = DATA_ROOT
os.environ["VT_NO_SYNC"] = "1"
os.environ["VT_NO_CALIB_SYNC"] = "1"
sys.path.insert(0, SRC)

OUT = {"url": URL, "tempRoot": TEMP_ROOT, "startedAt": time.strftime("%Y-%m-%dT%H:%M:%S")}


def step_probe():
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    req = {"version": "1.0.0", "requestId": "smoke-probe", "op": "download-probe",
           "params": {"url": URL, "timeoutMs": 120000}}
    t0 = time.time()
    r = subprocess.run([PY, MEDIA_CLI], input=json.dumps(req).encode("utf-8"),
                       capture_output=True, env=env, cwd=DATA_ROOT, timeout=180)
    elapsed = time.time() - t0
    envl = json.loads(r.stdout.decode("utf-8"))
    ok = bool(envl.get("ok"))
    formats = (envl.get("result") or {}).get("formats") or []
    OUT["probe"] = {"ok": ok, "elapsedSec": round(elapsed, 1),
                    "title": (envl.get("result") or {}).get("title"),
                    "tiers": len(formats),
                    "error": (envl.get("error") or {}).get("message")}
    print("[probe] ok=%s %.1fs tiers=%d" % (ok, elapsed, len(formats)), flush=True)
    return ok


def step_pipeline():
    from features.library.media_registry import MediaRegistry
    from features.pipeline import pipeline as pipe_mod
    reg = MediaRegistry(dirs=[DOWNLOAD_DIR], use_watcher=False)
    pipe = pipe_mod.Pipeline(reg, auto=False,
                             state_path=os.path.join(DATA_ROOT, "data", "pipeline_state.json"))
    jid, msg = pipe.add_link(URL)
    job = pipe.get_job(jid)
    ctx = pipe_mod.Ctx(pipe, job)
    logs = []
    orig_log = ctx.log
    ctx.log = lambda m: (logs.append(m), orig_log(m))
    t0 = time.time()
    err = None
    folder = None
    try:
        folder = pipe_mod._download_link_run_job(job, ctx)
    except Exception as e:  # noqa: BLE001
        err = str(e)
    elapsed = time.time() - t0
    video = job.video if job and os.path.isfile(job.video or "") else ""
    reused = any("复用下载页探测结果" in m for m in logs)
    OUT["pipeline"] = {"ok": err is None and bool(video), "elapsedSec": round(elapsed, 1),
                       "reusedProbe": reused, "video": video,
                       "videoBytes": os.path.getsize(video) if video else 0,
                       "folder": folder, "error": err,
                       "logTail": logs[-25:]}
    print("[pipeline] ok=%s %.1fs reused=%s video=%s" % (
        OUT["pipeline"]["ok"], elapsed, reused, bool(video)), flush=True)
    return OUT["pipeline"]["ok"]


def step_fault_injection():
    from core.download import ytdlp_util
    logs = []
    t0 = time.time()
    with_dead = ["--proxy", "http://127.0.0.1:9"]
    orig = ytdlp_util.ytdlp_proxy_args
    ytdlp_util.ytdlp_proxy_args = lambda *a, **k: with_dead
    try:
        raw = ytdlp_util.fetch_info_json(os.path.join(ROOT, "tools", "yt-dlp.exe"),
                                         URL, attempts=2, log=logs.append)
    finally:
        ytdlp_util.ytdlp_proxy_args = orig
    elapsed = time.time() - t0
    timed_out = any("提取超时" in m for m in logs)
    OUT["fault"] = {"elapsedSec": round(elapsed, 1), "rawIsNull": raw is None,
                    "had180sTimeout": timed_out, "log": logs}
    print("[fault] %.1fs rawNull=%s had180sTimeout=%s" % (elapsed, raw is None, timed_out),
          flush=True)
    # 死端口=立即 ECONNREFUSED，应秒级失败且无 180s 干等
    return raw is None and not timed_out and elapsed < 60


def main():
    results = {}
    results["probe"] = step_probe()
    results["pipeline"] = step_pipeline()
    results["fault"] = step_fault_injection()
    OUT["finishedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    OUT["pass"] = all(results.values())
    ev_dir = os.path.join(TS_ROOT, "docs", "pipeline-download-fix-2026-12-08", "evidence")
    os.makedirs(ev_dir, exist_ok=True)
    with open(os.path.join(ev_dir, "smoke-real-link.json"), "w", encoding="utf-8") as f:
        json.dump(OUT, f, ensure_ascii=False, indent=2)
    print("SMOKE_PASS=%s" % OUT["pass"], flush=True)
    return 0 if OUT["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())