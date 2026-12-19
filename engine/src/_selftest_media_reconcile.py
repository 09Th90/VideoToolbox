#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# @version 4.25.0
"""下载任务僵尸状态对账自检（零网络、零 yt-dlp、零 Qt）。

覆盖：
  · running + PID 已退出 → 改写 orphaned / pid-gone；
  · running + PID 存活且心跳新鲜 → 保持不动；
  · running + PID 存活但 updatedAt 超时 → 改写 orphaned / heartbeat-stale；
  · running + 缺 pid 字段 → 改写 orphaned / pid-gone；
  · completed / failed 等终态 → 一律不动；
  · job.json 缺失或损坏 → 跳过，不抛异常；
  · 幂等：二次对账不再改动已 orphaned 的记录；
  · 产物隔离：对账只动 job.json，目录内其它文件字节不变。

运行：
  PYTHONIOENCODING=utf-8 PYTHONPATH=src VT_NO_SYNC=1 \
    python src/_selftest_media_reconcile.py
"""
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("VT_NO_PIPELINE", "1")
os.environ.setdefault("VT_NO_SYNC", "1")

from features import _media_service as svc  # noqa: E402

FAILS = []


def say(text=""):
    print(text, flush=True)


def check(name, ok, detail=""):
    say(("  PASS  " if ok else "  FAIL  ") + name + ("" if ok else "  -> %r" % (detail,)))
    if not ok:
        FAILS.append(name)


def dead_pid():
    """起一个立即退出的子进程，返回其已失效的 PID。"""
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    return proc.pid


def write_job(root, name, payload):
    job_dir = os.path.join(root, name)
    os.makedirs(job_dir, exist_ok=True)
    with open(os.path.join(job_dir, "job.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    return job_dir


def read_job(root, name):
    with open(os.path.join(root, name, "job.json"), encoding="utf-8") as f:
        return json.load(f)


def main():
    root = tempfile.mkdtemp(prefix="vt-media-reconcile-")
    original = svc._media_jobs_root
    svc._media_jobs_root = lambda: root
    try:
        alive = os.getpid()
        gone = dead_pid()
        stale = (datetime.now().astimezone()
                 - timedelta(seconds=svc.JOB_STALE_SECONDS + 60)).isoformat(
                     timespec="seconds")
        fresh = svc._now_iso()

        write_job(root, "a-dead-pid", {
            "jobId": "dl-1", "pid": gone, "state": "running",
            "updatedAt": fresh})
        write_job(root, "b-alive-fresh", {
            "jobId": "dl-2", "pid": alive, "state": "running",
            "updatedAt": fresh})
        write_job(root, "c-alive-stale", {
            "jobId": "dl-3", "pid": alive, "state": "running",
            "updatedAt": stale})
        write_job(root, "d-no-pid", {
            "jobId": "dl-4", "state": "running", "updatedAt": fresh})
        write_job(root, "e-completed", {
            "jobId": "dl-5", "pid": gone, "state": "completed",
            "updatedAt": fresh})
        write_job(root, "f-failed", {
            "jobId": "dl-6", "pid": gone, "state": "failed",
            "updatedAt": fresh})
        write_job(root, "g-cancelled", {
            "jobId": "dl-7", "pid": gone, "state": "cancelled",
            "updatedAt": fresh})
        os.makedirs(os.path.join(root, "h-broken"), exist_ok=True)
        with open(os.path.join(root, "h-broken", "job.json"), "w",
                  encoding="utf-8") as f:
            f.write("{not json")
        os.makedirs(os.path.join(root, "i-no-file"), exist_ok=True)
        # 产物隔离基准：任务目录里放一个 payload 文件，对账后必须字节不变
        payload_path = os.path.join(root, "a-dead-pid", "video.mp4")
        with open(payload_path, "wb") as f:
            f.write(b"\x00\x01\x02PAYLOAD")

        say("[1] 首轮对账")
        fixed = svc._reconcile_stale_jobs()
        check("回收数量 = 3（死 PID / 心跳超时 / 缺 pid）", fixed == 3, fixed)

        job = read_job(root, "a-dead-pid")
        check("死 PID → orphaned", job.get("state") == "orphaned", job.get("state"))
        check("死 PID 记 pid-gone", job.get("orphanReason") == "pid-gone",
              job.get("orphanReason"))
        check("死 PID 补 endedAt", bool(job.get("endedAt")), job.get("endedAt"))

        job = read_job(root, "b-alive-fresh")
        check("活 PID + 心跳新鲜 → 保持 running", job.get("state") == "running",
              job.get("state"))
        check("活 PID 不写 orphanReason", "orphanReason" not in job,
              job.get("orphanReason"))

        job = read_job(root, "c-alive-stale")
        check("活 PID + 心跳超时 → orphaned",
              job.get("state") == "orphaned", job.get("state"))
        check("心跳超时记 heartbeat-stale",
              job.get("orphanReason") == "heartbeat-stale",
              job.get("orphanReason"))

        job = read_job(root, "d-no-pid")
        check("缺 pid → orphaned", job.get("state") == "orphaned",
              job.get("state"))

        for name, want in (("e-completed", "completed"),
                           ("f-failed", "failed"),
                           ("g-cancelled", "cancelled")):
            job = read_job(root, name)
            check("%s 终态不动" % want, job.get("state") == want, job.get("state"))
            check("%s 不写 endedAt" % want, "endedAt" not in job,
                  job.get("endedAt"))

        with open(payload_path, "rb") as f:
            check("产物文件字节不变", f.read() == b"\x00\x01\x02PAYLOAD")

        say("[2] 幂等：二次对账")
        again = svc._reconcile_stale_jobs()
        check("二次回收数量 = 0", again == 0, again)
        job = read_job(root, "a-dead-pid")
        check("二次不改已 orphaned 记录", job.get("state") == "orphaned",
              job.get("state"))

        say("[3] PID 存活判定")
        check("当前进程判存活", svc._pid_alive(os.getpid()) is True)
        check("已退出进程判死亡", svc._pid_alive(gone) is False)
        check("pid=0 判死亡", svc._pid_alive(0) is False)
        check("pid=None 判死亡", svc._pid_alive(None) is False)
        check("pid 非法字符串判死亡", svc._pid_alive("abc") is False)

        say("[4] 目录不可用时不抛异常")
        svc._media_jobs_root = lambda: os.path.join(root, "not-exists-xyz")
        check("缺失根目录返回 0", svc._reconcile_stale_jobs() == 0)

        say("")
        if FAILS:
            say("FAILED: %d 项" % len(FAILS))
            return 1
        say("ALL PASS")
        return 0
    finally:
        svc._media_jobs_root = original
        import shutil
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
