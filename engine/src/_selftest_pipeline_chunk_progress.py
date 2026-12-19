#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# @version 4.24.0
"""校准块进度统计自检（零网络、零 Qt、零真实校准）。

覆盖 ``PipelineDaemon._chunk_progress``：
  · PLAN 22 块 + 22 条 COMMIT → (22, 22)；
  · PLAN 22 块 + 仅 19 条 COMMIT → (19, 22)（用户实测的「19/22」场景）；
  · 只有 PLAN → (0, total)；
  · 没有 PLAN → (0, 0)；
  · COMMIT 的 chunkId 重复出现只计一次（重试/补跑不虚增）；
  · chunk.skipped 不计入完成数；
  · 损坏行 / 空行跳过，不抛异常；
  · 多轮次（R1/R2）取 mtime 最新的一份；
  · 缓存命中后不重新解析（改 mtime 才失效）；
  · 血缘不存在 / 空血缘 → (0, 0)。

运行：
  PYTHONIOENCODING=utf-8 PYTHONPATH=src VT_NO_SYNC=1 \
    python src/_selftest_pipeline_chunk_progress.py
"""
import json
import os
import sys
import tempfile
import types

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("VT_NO_PIPELINE", "1")
os.environ.setdefault("VT_NO_SYNC", "1")

from features import _pipeline_daemon as daemon_mod  # noqa: E402

FAILS = []


def say(text=""):
    print(text, flush=True)


def check(name, ok, detail=""):
    say(("  PASS  " if ok else "  FAIL  ") + name + ("" if ok else "  -> %r" % (detail,)))
    if not ok:
        FAILS.append(name)


def plan_event(total):
    return {"type": "step.finished", "state": "PLAN",
            "data": {"chunks": [{"chunkId": "chunk-%03d" % (i + 1)}
                                for i in range(total)]}}


def commit_event(index):
    return {"type": "step.finished", "state": "COMMIT",
            "chunkId": "chunk-%03d" % index, "data": {}}


def write_events(path, events, junk=()):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for event in events:
            f.write(json.dumps(event, ensure_ascii=False) + "\n")
        for line in junk:
            f.write(line + "\n")


def make_daemon(data_dir):
    fake_engine = types.SimpleNamespace(DATA_DIR=data_dir)
    return types.SimpleNamespace(engine=fake_engine, _chunk_cache={})


def main():
    root = tempfile.mkdtemp(prefix="vt-chunk-progress-")
    fn = daemon_mod.PipelineDaemon._chunk_progress
    lineage_root = os.path.join(root, "pipeline_work", "lineage")

    # 1) 全部完成
    write_events(os.path.join(lineage_root, "aa-full", "R1", "run.events.jsonl"),
                 [plan_event(22)] + [commit_event(i) for i in range(1, 23)])
    d = make_daemon(root)
    check("22 块全 COMMIT → (22, 22)", fn(d, "aa-full") == (22, 22), fn(d, "aa-full"))

    # 2) 19/22（用户实测场景）
    write_events(os.path.join(lineage_root, "bb-partial", "R1", "run.events.jsonl"),
                 [plan_event(22)] + [commit_event(i) for i in range(1, 20)])
    d = make_daemon(root)
    check("19 块 COMMIT → (19, 22)", fn(d, "bb-partial") == (19, 22), fn(d, "bb-partial"))

    # 3) 只有 PLAN
    write_events(os.path.join(lineage_root, "cc-plan-only", "R1", "run.events.jsonl"),
                 [plan_event(44)])
    d = make_daemon(root)
    check("只有 PLAN → (0, 44)", fn(d, "cc-plan-only") == (0, 44), fn(d, "cc-plan-only"))

    # 4) 没有 PLAN
    write_events(os.path.join(lineage_root, "dd-no-plan", "R1", "run.events.jsonl"),
                 [commit_event(1), commit_event(2)])
    d = make_daemon(root)
    check("无 PLAN → (0, 0)", fn(d, "dd-no-plan") == (0, 0), fn(d, "dd-no-plan"))

    # 5) 重复 COMMIT 不虚增
    events = [plan_event(3)]
    events += [commit_event(1), commit_event(1), commit_event(1), commit_event(2)]
    write_events(os.path.join(lineage_root, "ee-dup", "R1", "run.events.jsonl"), events)
    d = make_daemon(root)
    check("重复 COMMIT 去重 → (2, 3)", fn(d, "ee-dup") == (2, 3), fn(d, "ee-dup"))

    # 6) chunk.skipped 不计完成
    events = [plan_event(4), commit_event(1),
              {"type": "chunk.skipped", "chunkId": "chunk-002",
               "data": {"reason": "empty"}},
              {"type": "state.entered", "state": "COMMIT", "chunkId": "chunk-003"}]
    write_events(os.path.join(lineage_root, "ff-skipped", "R1", "run.events.jsonl"), events)
    d = make_daemon(root)
    check("chunk.skipped 不计完成 → (1, 4)", fn(d, "ff-skipped") == (1, 4),
          fn(d, "ff-skipped"))

    # 7) 损坏行 / 空行 / 非对象行
    events = [plan_event(2), commit_event(1)]
    write_events(os.path.join(lineage_root, "gg-junk", "R1", "run.events.jsonl"),
                 events, junk=("{not json", "", "[1,2,3]", '{"type":"step.finished"}'))
    d = make_daemon(root)
    check("损坏行跳过 → (1, 2)", fn(d, "gg-junk") == (1, 2), fn(d, "gg-junk"))

    # 8) 多轮次取最新（R2 覆盖 R1）
    write_events(os.path.join(lineage_root, "hh-rounds", "R1", "run.events.jsonl"),
                 [plan_event(22)] + [commit_event(i) for i in range(1, 23)])
    r2 = os.path.join(lineage_root, "hh-rounds", "R2", "run.events.jsonl")
    write_events(r2, [plan_event(44), commit_event(1)])
    os.utime(r2, (os.path.getmtime(r2) + 10, os.path.getmtime(r2) + 10))
    d = make_daemon(root)
    check("多轮次取 mtime 最新 → (1, 44)", fn(d, "hh-rounds") == (1, 44),
          fn(d, "hh-rounds"))

    # 9) 缓存命中：同 mtime/size 不重解析（用等长垃圾覆盖并复原 mtime 验证）
    d = make_daemon(root)
    first = fn(d, "hh-rounds")
    stat = os.stat(r2)
    with open(r2, "w", encoding="utf-8") as f:
        f.write("x" * stat.st_size)          # 等长垃圾：若重解析必然得 (0, 0)
    os.utime(r2, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    cached = fn(d, "hh-rounds")
    check("缓存命中不重读文件", cached == first == (1, 44), (first, cached))

    # 10) mtime 变化后缓存失效
    write_events(r2, [plan_event(44), commit_event(1), commit_event(2)])
    os.utime(r2, (os.path.getmtime(r2) + 20, os.path.getmtime(r2) + 20))
    d2 = make_daemon(root)
    check("mtime 变化后重新统计 → (2, 44)", fn(d2, "hh-rounds") == (2, 44),
          fn(d2, "hh-rounds"))

    # 11) 血缘不存在 / 空
    d = make_daemon(root)
    check("血缘不存在 → (0, 0)", fn(d, "zz-missing") == (0, 0), fn(d, "zz-missing"))
    check("空血缘 → (0, 0)", fn(d, "") == (0, 0), fn(d, ""))
    check("None 血缘 → (0, 0)", fn(d, None) == (0, 0), fn(d, None))

    # 12) 目录不可读不抛异常
    check("lineage 根缺失 → (0, 0)",
          fn(make_daemon(os.path.join(root, "no-such-dir")), "aa-full") == (0, 0))

    say("")
    if FAILS:
        say("FAILED: %d 项" % len(FAILS))
        return 1
    say("ALL PASS")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        import shutil
        for name in os.listdir(tempfile.gettempdir()):
            if name.startswith("vt-chunk-progress-"):
                shutil.rmtree(os.path.join(tempfile.gettempdir(), name),
                              ignore_errors=True)
