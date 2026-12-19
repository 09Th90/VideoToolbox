# -*- coding: utf-8 -*-
# @version 4.24.0

"""流水线调度状态机自检（2026-12-09）：不联网、不碰真实下载目录、不需要 GUI。

覆盖本轮修复的 5 个确定性缺陷 + 不变量：
  1. 清空/取消后重新添加同链接 → 不带残留取消标志，能正常点火
  2. 已入队未开跑时取消 → 真出队并标 CANCELLED（不再返回 cancelled=false）
  3. 失败任务重启 → 诊断给出失败阶段，不再谎报「无就绪阶段」
  4. 全 DONE 任务重启 → 不打印误导性诊断
  5. download DONE / transcribe 在跑时重加 → 拒绝重排（同 job 单飞）
另含：cancelled 状态迁移、job_status 文案、_save/_emit_jobs 指纹去抖、
_reconcile_running 自愈（首次复位 / 二次判失败）。

用法：engine\\tools\\python\\python.exe engine\\scripts\\dev\\_selftest_pipeline_sched.py
结果写入 <engine>/_selftest_pipeline_sched_result.txt；失败时退出码 1。
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))      # engine/
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

import features.pipeline.pipeline as pl            # noqa: E402

RESULT_PATH = os.path.join(ROOT, "_selftest_pipeline_sched_result.txt")
LINES = []
FAILS = []
URL = "https://youtu.be/AAAAAAAAAAA"


class FakeRegistry:
    """只满足 Pipeline 对 registry 的最小接口：无目录、无监听。"""

    def __init__(self, dirs=None):
        self.dirs = list(dirs or [])

    def refresh(self):
        pass

    def add_listener(self, _cb):
        pass

    def start(self):
        pass


def check(name, cond, detail=""):
    ok = bool(cond)
    LINES.append(("PASS" if ok else "FAIL") + " | " + name +
                 ((" | " + str(detail)) if detail else ""))
    if not ok:
        FAILS.append(name)
    return ok


def note(text):
    LINES.append("     · " + str(text))


def new_pipe(root, state_name="st.json", auto=False, logs=None):
    p = pl.Pipeline(FakeRegistry(), auto=auto, ai_calib=False, workers=2,
                    state_path=os.path.join(root, state_name),
                    log=(logs.append if logs is not None else None))
    # 所有用例同步驱动，避免后台评估线程与断言竞态
    p._schedule_evaluate = lambda: None
    return p


def state_of(p, jid, key):
    return p.jobs[jid].stages[key]["state"]


def add_job(p):
    jid, _msg = p.add_link(URL)
    return jid


# ---------------------------- 用例 ----------------------------
def case_add_after_clear_cancel(root):
    """清空（运行中）→ 取消 → 重新添加：新任务不得带取消标志。"""
    logs = []
    p = new_pipe(root, "a.json", auto=True, logs=logs)
    p._pump = lambda: None                      # 只看排队，不真跑线程
    jid = add_job(p)
    # 模拟「运行中」：当前阶段占用槽位
    p.jobs[jid].stages["download"]["state"] = pl.RUNNING
    p._running.add((jid, "download"))
    p._queue = [(jid, "download")]
    p.clear_jobs()                              # 打 _drop_after_run，任务留在表里
    res = p.cancel(jid)                         # 取消运行中的
    check("清空后取消返回 cancelled=true", res.get("cancelled") is True, res)
    # 旧阶段收尾（线程 finally 走 _release_stage）
    p._release_stage(jid, "download", p.jobs.get(jid))
    check("旧阶段收尾后任务被摘除", jid not in p.jobs)
    check("旧阶段收尾后取消标志已清", jid not in p._cancel_events)
    check("旧阶段收尾后进程表已清", jid not in p._job_procs)
    # 重新添加同链接
    jid2, msg = p.add_link(URL)
    check("重新添加返回同一 jid", jid2 == jid, msg)
    check("重新添加后无取消标志", jid2 not in p._cancel_events)
    p.evaluate()
    check("重新添加后能正常入队",
          (jid2, "download") in p._queue,
          "queue=%s" % (p._queue,))
    check("重新添加后 download=ready", state_of(p, jid2, "download") == pl.READY,
          state_of(p, jid2, "download"))


def case_cancel_queued(root):
    """已入队未开跑：cancel 必须真出队并标 CANCELLED。"""
    p = new_pipe(root, "b.json", auto=True)
    p._pump = lambda: None
    jid = add_job(p)
    p.evaluate()
    check("前置：已入队", (jid, "download") in p._queue, p._queue)
    res = p.cancel(jid)
    check("排队中取消返回 cancelled=true", res.get("cancelled") is True, res)
    check("排队项已出队", all(it[0] != jid for it in p._queue), p._queue)
    check("阶段标为 cancelled", state_of(p, jid, "download") == pl.CANCELLED,
          state_of(p, jid, "download"))
    check("排队中取消不产生取消标志", jid not in p._cancel_events)


def case_cancel_running(root):
    """运行中：置标志 + 杀进程树；阶段由执行体收尾成 CANCELLED。"""
    p = new_pipe(root, "c.json", auto=True)
    jid = add_job(p)
    p.jobs[jid].stages["download"]["state"] = pl.RUNNING
    p._running.add((jid, "download"))
    proc = object()
    p._job_procs[jid] = proc
    killed = []
    orig_kill = pl.kill_process_tree
    pl.kill_process_tree = lambda x: killed.append(x)
    try:
        res = p.cancel(jid)
    finally:
        pl.kill_process_tree = orig_kill
    check("运行中取消返回 cancelled=true", res.get("cancelled") is True, res)
    check("运行中取消置了取消标志",
          jid in p._cancel_events and p._cancel_events[jid].is_set())
    check("运行中取消杀了进程树", killed == [proc], killed)


def case_cancel_idle(root):
    p = new_pipe(root, "d.json", auto=False)
    jid = add_job(p)
    res = p.cancel(jid)
    check("空闲任务取消返回 cancelled=false",
          res.get("cancelled") is False and res.get("ok") is True, res)


def case_readd_while_running(root):
    """download DONE、transcribe 在跑时重加同链接：必须拒绝且不改状态。"""
    p = new_pipe(root, "e.json", auto=True)
    jid = add_job(p)
    st = p.jobs[jid].stages
    st["download"]["state"] = pl.DONE
    st["download"]["out"] = os.path.join(root, "fake.mp4")
    st["transcribe"]["state"] = pl.RUNNING
    p._running.add((jid, "transcribe"))
    jid2, msg = p.add_link(URL)
    check("运行中重加返回同一 jid", jid2 == jid)
    check("运行中重加被拒绝", "正在执行" in (msg or ""), msg)
    check("运行中重加不重置 download", st["download"]["state"] == pl.DONE,
          st["download"]["state"])
    check("运行中重加不重置 transcribe", st["transcribe"]["state"] == pl.RUNNING,
          st["transcribe"]["state"])


def case_pump_single_flight(root):
    """同一 job 已有阶段在跑：队列里的重复阶段必须丢弃，不得并行。"""
    logs = []
    p = new_pipe(root, "f.json", auto=True, logs=logs)
    jid = add_job(p)
    gate = threading.Event()
    t = threading.Thread(target=gate.wait, daemon=True)
    t.start()
    p._workers[(jid, "transcribe")] = t
    p._running.add((jid, "transcribe"))
    p.jobs[jid].stages["transcribe"]["state"] = pl.RUNNING
    p.jobs[jid].stages["download"]["state"] = pl.READY
    p._queue = [(jid, "download"), (jid, "transcribe")]
    p._pump()
    check("单飞：队列被清空", p._queue == [], p._queue)
    check("单飞：未启动第二个阶段", (jid, "download") not in p._running, p._running)
    check("单飞：日志说明忽略重复入队",
          any("忽略重复入队" in line for line in logs), logs[-2:])
    gate.set()
    t.join(1.0)


def case_clear_running_cleanup(root):
    """清空运行中的任务：阶段收尾后 job / 取消标志 / 进程表全部清干净。"""
    p = new_pipe(root, "g.json", auto=True)
    jid = add_job(p)
    p.jobs[jid].stages["download"]["state"] = pl.RUNNING
    p._running.add((jid, "download"))
    p._cancel_events[jid] = threading.Event()
    p._job_procs[jid] = object()
    now, deferred = p.clear_jobs()
    check("清空：运行中任务被延后", (now, deferred) == (0, 1), (now, deferred))
    check("清空：任务仍在表里等收尾", jid in p.jobs)
    p._release_stage(jid, "download", p.jobs.get(jid))
    check("清空收尾：job 已移除", jid not in p.jobs)
    check("清空收尾：取消标志已移除", jid not in p._cancel_events)
    check("清空收尾：进程表已移除", jid not in p._job_procs)


def case_retry_cancelled(root):
    p = new_pipe(root, "h.json", auto=False)
    jid = add_job(p)
    p.jobs[jid].stages["download"]["state"] = pl.CANCELLED
    p.jobs[jid].stages["download"]["error"] = "用户已取消"
    p._cancel_events[jid] = threading.Event()
    p._cancel_events[jid].set()
    ok = p.retry(jid)
    check("retry 取消任务返回 True", ok is True)
    check("retry 后阶段复位 WAITING",
          state_of(p, jid, "download") == pl.WAITING,
          state_of(p, jid, "download"))
    check("retry 后取消标志被摘除", jid not in p._cancel_events)
    check("retry 后 error 清空", p.jobs[jid].stages["download"]["error"] == "")


def case_retry_refuse_running(root):
    p = new_pipe(root, "i.json", auto=False)
    jid = add_job(p)
    p.jobs[jid].stages["download"]["state"] = pl.RUNNING
    p._running.add((jid, "download"))
    ok = p.retry(jid)
    check("运行中整链 retry 被拒绝", ok is False)
    check("运行中整链 retry 不改状态",
          state_of(p, jid, "download") == pl.RUNNING)


def case_reconcile(root):
    p = new_pipe(root, "j.json", auto=False)
    jid = add_job(p)
    p.jobs[jid].stages["download"]["state"] = pl.RUNNING
    n = p._reconcile_running()
    check("自愈：首次复位 1 个", n == 1, n)
    check("自愈：首次复位为 READY",
          state_of(p, jid, "download") == pl.READY,
          state_of(p, jid, "download"))
    check("自愈：recover 计数=1",
          p.jobs[jid].stages["download"].get("recover") == 1,
          p.jobs[jid].stages["download"].get("recover"))
    p.jobs[jid].stages["download"]["state"] = pl.RUNNING
    n2 = p._reconcile_running()
    check("自愈：第二次不再复位", n2 == 0, n2)
    check("自愈：第二次判 FAILED",
          state_of(p, jid, "download") == pl.FAILED,
          state_of(p, jid, "download"))


def case_diag_messages(root):
    """失败 → 说失败阶段；全 DONE → 不说话；cancelled → 说已取消。"""
    logs = []
    p = new_pipe(root, "k.json", auto=False, logs=logs)
    jid = add_job(p)
    p.jobs[jid].stages["download"].update(state=pl.FAILED, error="HTTP 403")
    p.evaluate()
    text = "\n".join(logs)
    check("失败任务诊断指出失败阶段", "停在失败阶段「下载」" in text, text[-200:])
    check("失败任务不再谎报无就绪阶段", "无就绪阶段" not in text)

    logs.clear()
    for k in p.jobs[jid].chain:
        p.jobs[jid].stages[k]["state"] = pl.DONE
        p.jobs[jid].stages[k]["out"] = ""
    p.evaluate()
    check("全 DONE 任务不打印诊断",
          not any("[诊断]" in line for line in logs), logs)
    check("全 DONE 任务状态为已完成",
          pl.job_status(p.jobs[jid].chain, p.jobs[jid].stages, "link", "x.mp4")[0]
          == "done")

    logs.clear()
    p.jobs[jid].stages["download"]["state"] = pl.CANCELLED
    p.evaluate()
    check("取消任务诊断说已取消",
          any("已取消" in line for line in logs), logs)


def case_status_and_migration(root):
    chain = ["download", "transcribe", "translate"]
    stages = {"download": {"state": pl.CANCELLED, "error": "用户已取消"},
              "transcribe": {"state": pl.WAITING},
              "translate": {"state": pl.WAITING}}
    status, text = pl.job_status(chain, stages, "link", "")
    check("job_status 返回 cancelled", status == "cancelled", status)
    check("cancelled 文案不写「失败」",
          text.startswith("已取消：") and "失败" not in text, text)

    # v2 状态文件迁移：failed + 用户已取消 → cancelled
    p = new_pipe(root, "m.json", auto=False)
    jid = add_job(p)
    p.jobs[jid].stages["download"]["state"] = pl.FAILED
    p.jobs[jid].stages["download"]["error"] = "用户已取消"
    p._save()
    path = p.state_path
    with open(path, "r", encoding="utf-8") as f:
        raw = json.load(f)
    raw["version"] = 2
    with open(path, "w", encoding="utf-8") as f:
        json.dump(raw, f, ensure_ascii=False)
    p2 = new_pipe(root, "m.json", auto=False)
    check("v2→v3：取消迁移为 cancelled",
          p2.jobs[jid].stages["download"]["state"] == pl.CANCELLED,
          p2.jobs[jid].stages["download"]["state"])

    # 状态里 RUNNING（上次没收尾）→ 重启复位 READY
    p2.jobs[jid].stages["download"]["state"] = pl.RUNNING
    p2._save()
    p3 = new_pipe(root, "m.json", auto=False)
    check("重启恢复：RUNNING→READY",
          p3.jobs[jid].stages["download"]["state"] == pl.READY,
          p3.jobs[jid].stages["download"]["state"])
    check("重启恢复：写启动说明",
          any("上次未收尾" in n for n in p3.boot_notes), p3.boot_notes)


def case_save_emit_dedupe(root):
    """内容没变：_save 不重写文件、_emit_jobs 不重复推送。"""
    p = new_pipe(root, "n.json", auto=False)
    add_job(p)
    p._save()
    with open(p.state_path, "rb") as f:
        blob1 = f.read()
    time.sleep(0.02)
    p._save()
    with open(p.state_path, "rb") as f:
        blob2 = f.read()
    check("_save 指纹去抖：内容相同不重写", blob1 == blob2)

    emitted = []
    p._emit = lambda payload: emitted.append(payload)
    p._last_emit_sig = None          # 模拟新监听者：允许推一次首帧
    p._emit_jobs()
    p._emit_jobs()
    check("_emit_jobs 指纹去抖：相同快照只推一次", len(emitted) == 1, len(emitted))
    p.jobs[list(p.jobs)[0]].name = "改名"
    p._emit_jobs()
    check("_emit_jobs 内容变化后恢复推送", len(emitted) == 2, len(emitted))


def main():
    root = tempfile.mkdtemp(prefix="vt_pipe_sched_")
    # 隔离中间产物目录，避免复用真实工作目录
    pl.WORK_ROOT = os.path.join(tempfile.gettempdir(), "vt_pipe_sched_work")
    shutil.rmtree(pl.WORK_ROOT, ignore_errors=True)
    try:
        for case in (case_add_after_clear_cancel, case_cancel_queued,
                     case_cancel_running, case_cancel_idle,
                     case_readd_while_running, case_pump_single_flight,
                     case_clear_running_cleanup, case_retry_cancelled,
                     case_retry_refuse_running, case_reconcile,
                     case_diag_messages, case_status_and_migration,
                     case_save_emit_dedupe):
            sub = os.path.join(root, case.__name__)
            os.makedirs(sub, exist_ok=True)
            try:
                case(sub)
            except Exception as e:  # noqa: BLE001
                import traceback
                check(case.__name__ + " 未抛异常", False,
                      "%s: %s" % (type(e).__name__, e))
                note(traceback.format_exc())
    finally:
        shutil.rmtree(root, ignore_errors=True)

    total = len([x for x in LINES if x.startswith(("PASS", "FAIL"))])
    passed = total - len(FAILS)
    summary = "结果：%d/%d PASS%s" % (
        passed, total, "" if not FAILS else "，失败：%s" % "、".join(FAILS))
    LINES.append(summary)
    text = "\n".join(LINES) + "\n"
    with open(RESULT_PATH, "w", encoding="utf-8") as f:
        f.write(text)
    print(text)
    return 0 if not FAILS else 1


if __name__ == "__main__":
    raise SystemExit(main())
