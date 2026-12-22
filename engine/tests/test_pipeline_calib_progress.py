# -*- coding: utf-8 -*-
"""校准块进度（账本优先 / 事件兜底）回归测试（2026-12-22）。

覆盖三层：
* ``features/pipeline/calib_progress.py``：账本 head 口径、rollback/skip、
  旧事件不污染、缓存失效；
* daemon ``_chunk_progress/_chunk_stats/_map_job/_push_progress_if_changed``；
* ``_CalibEventTailer``：seed/新提交/resume.replay 的日志计数与账本一致。

回归背景（2026-12-22 实测截图）：账本真实 committed=13，事件并集把旧 run 已作废
的 chunk-014..017/020/021 也算进来 → 任务卡 18/37（49%）、日志 19/37（51%），
且 chunk-010..013 连续 5 行都打印同一个「19/37 块，51%」。

运行：
    tools\\python\\python.exe -m unittest tests.test_pipeline_calib_progress -v
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import types
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_progress_test_")

from features.pipeline import calib_progress as cp  # noqa: E402
from features.pipeline import pipeline  # noqa: E402
from features import _pipeline_daemon as daemon_mod  # noqa: E402


def _chunk_ids(n: int) -> list[str]:
    return ["chunk-%03d" % i for i in range(1, n + 1)]


def _write_plan(round_dir: str, n: int, cue_counts: list[int] | None = None) -> None:
    rev_dir = os.path.join(round_dir, "revisions")
    os.makedirs(rev_dir, exist_ok=True)
    ids = _chunk_ids(n)
    cues = cue_counts or [10] * n
    payload = {
        "planHash": "sha256:test-plan",
        "chunks": [
            {"chunkId": cid, "cueCount": cues[i], "startIndex": i * 10 + 1, "endIndex": i * 10 + 10}
            for i, cid in enumerate(ids)
        ],
    }
    with open(os.path.join(rev_dir, "plan.json"), "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)


def _append_ledger(round_dir: str, tx: dict) -> None:
    rev_dir = os.path.join(round_dir, "revisions")
    os.makedirs(rev_dir, exist_ok=True)
    with open(os.path.join(rev_dir, "ledger.jsonl"), "a", encoding="utf-8") as fh:
        fh.write(json.dumps(tx, ensure_ascii=False) + "\n")


def _commit_tx(rev: int, cid: str, kind: str = "commit") -> dict:
    return {"rev": rev, "kind": kind, "chunkId": cid, "at": "2026-12-22T05:26:14.000Z"}


def _write_events(round_dir: str, events: list[dict]) -> None:
    os.makedirs(round_dir, exist_ok=True)
    with open(os.path.join(round_dir, "run.events.jsonl"), "w", encoding="utf-8") as fh:
        for event in events:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")


def _append_events(round_dir: str, events: list[dict]) -> None:
    with open(os.path.join(round_dir, "run.events.jsonl"), "a", encoding="utf-8") as fh:
        for event in events:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")


def _plan_event(chunks: list[dict]) -> dict:
    return {"type": "step.finished", "state": "PLAN", "data": {"chunks": chunks}}


def _commit_event(cid: str) -> dict:
    return {"type": "step.finished", "state": "COMMIT", "chunkId": cid, "data": {}}


class CalibProgressLedgerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vt_prog_ledger_")
        self.round_dir = os.path.join(self.tmp, "lineage", "lid1", "R1")

    def test_ledger_head_is_authoritative_over_stale_events(self):
        # 37 块，cueCount 全部 10（cueTotal=370）；账本只提交了 001..013
        _write_plan(self.round_dir, 37)
        for i, cid in enumerate(_chunk_ids(13), start=1):
            _append_ledger(self.round_dir, _commit_tx(i, cid))
        # 旧 run 的事件残留：PLAN 37 块 + 提交过 001..008 / 010..017 / 020 / 021（并集 18 个）
        stale_ids = _chunk_ids(8) + _chunk_ids(17)[9:] + ["chunk-020", "chunk-021"]
        chunks = [{"chunkId": cid, "cueCount": 10} for cid in _chunk_ids(37)]
        events = [_plan_event(chunks)] + [_commit_event(cid) for cid in stale_ids]
        _write_events(self.round_dir, events)

        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["source"], "ledger")
        self.assertEqual(prog["chunkDone"], 13)
        self.assertEqual(prog["chunkTotal"], 37)
        self.assertEqual(prog["cueDone"], 130)
        self.assertEqual(prog["cueTotal"], 370)
        self.assertEqual(prog["revision"], 13)
        self.assertEqual(prog["doneIds"], _chunk_ids(13))
        self.assertEqual(len(prog["planIds"]), 37)

    def test_rollback_removes_chunks_from_done(self):
        _write_plan(self.round_dir, 4, [10, 20, 30, 40])
        for rev, cid in enumerate(_chunk_ids(3), start=1):
            _append_ledger(self.round_dir, _commit_tx(rev, cid))
        _append_ledger(self.round_dir, {"rev": 4, "kind": "rollback", "chunkId": "chunk-002",
                                        "affectedChunks": ["chunk-002"], "staleChunks": [],
                                        "resumeAfter": True})
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["doneIds"], ["chunk-001", "chunk-003"])
        self.assertEqual(prog["chunkDone"], 2)
        self.assertEqual(prog["cueDone"], 40)
        self.assertEqual(prog["cueTotal"], 100)
        self.assertEqual(prog["revision"], 4)

    def test_stale_chunks_marked_by_rollback_leave_done(self):
        _write_plan(self.round_dir, 3)
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-001"))
        _append_ledger(self.round_dir, _commit_tx(2, "chunk-002"))
        _append_ledger(self.round_dir, {"rev": 3, "kind": "rollback", "chunkId": "chunk-001",
                                        "affectedChunks": ["chunk-001"], "staleChunks": ["chunk-002"],
                                        "resumeAfter": False})
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["chunkDone"], 0)
        self.assertEqual(prog["doneIds"], [])

    def test_replace_repair_skip_kinds(self):
        _write_plan(self.round_dir, 4)
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-001"))
        _append_ledger(self.round_dir, _commit_tx(2, "chunk-002", kind="replaceChunk"))
        _append_ledger(self.round_dir, _commit_tx(3, "chunk-003", kind="repair"))
        _append_ledger(self.round_dir, {"rev": 4, "kind": "skip", "chunkId": "chunk-004"})
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["chunkDone"], 3)
        self.assertEqual(prog["chunkSkipped"], 1)
        self.assertEqual(prog["doneIds"], ["chunk-001", "chunk-002", "chunk-003"])

    def test_plan_without_ledger_is_zero_done(self):
        _write_plan(self.round_dir, 6)
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["source"], "ledger")
        self.assertEqual(prog["chunkDone"], 0)
        self.assertEqual(prog["chunkTotal"], 6)

    def test_revisions_without_plan_is_planning_state(self):
        rev_dir = os.path.join(self.round_dir, "revisions")
        os.makedirs(rev_dir, exist_ok=True)
        with open(os.path.join(rev_dir, "session.json"), "w", encoding="utf-8") as fh:
            json.dump({"sessionId": "s-1"}, fh)
        # 事件里有旧 PLAN + COMMIT 也不能拿来充数（账本模式但尚未出计划）
        _write_events(self.round_dir, [
            _plan_event([{"chunkId": "chunk-001", "cueCount": 5}]),
            _commit_event("chunk-001"),
        ])
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["source"], "ledger")
        self.assertEqual(prog["chunkDone"], 0)
        self.assertEqual(prog["chunkTotal"], 0)

    def test_partial_trailing_ledger_line_tolerated(self):
        _write_plan(self.round_dir, 5)
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-001"))
        with open(os.path.join(self.round_dir, "revisions", "ledger.jsonl"), "a", encoding="utf-8") as fh:
            fh.write('{"rev": 2, "kind": "commit", "chunkId": "chunk-00')   # 崩溃残留半行
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["chunkDone"], 1)

    def test_cache_invalidates_when_ledger_changes(self):
        _write_plan(self.round_dir, 3)
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-001"))
        cache: dict = {}
        first = cp.read_progress(self.round_dir, cache=cache)
        self.assertEqual(first["chunkDone"], 1)
        # 同签名命中缓存
        self.assertIs(cp.read_progress(self.round_dir, cache=cache), first)
        # 追加提交后签名变化 → 重新解析
        _append_ledger(self.round_dir, _commit_tx(2, "chunk-002"))
        second = cp.read_progress(self.round_dir, cache=cache)
        self.assertEqual(second["chunkDone"], 2)
        self.assertIsNot(first, second)


class CalibProgressFallbackTest(unittest.TestCase):
    """没有 revisions/ 的旧目录仍按事件流统计（保持向后兼容）。"""

    def setUp(self):
        self.round_dir = tempfile.mkdtemp(prefix="vt_prog_events_")

    def test_events_fallback_counts(self):
        chunks = [{"chunkId": cid, "cueCount": 10} for cid in _chunk_ids(4)]
        _write_events(self.round_dir, [
            _plan_event(chunks),
            _commit_event("chunk-001"),
            _commit_event("chunk-001"),
            _commit_event("chunk-002"),
            {"type": "chunk.skipped", "chunkId": "chunk-003", "data": {"reason": "x"}},
        ])
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["source"], "events")
        self.assertEqual(prog["chunkDone"], 2)
        self.assertEqual(prog["chunkTotal"], 4)
        self.assertEqual(prog["cueDone"], 20)
        self.assertEqual(prog["cueTotal"], 40)
        self.assertEqual(prog["chunkSkipped"], 1)

    def test_events_rollback_discards_affected(self):
        chunks = [{"chunkId": cid, "cueCount": 10} for cid in _chunk_ids(3)]
        _write_events(self.round_dir, [
            _plan_event(chunks),
            _commit_event("chunk-001"),
            _commit_event("chunk-002"),
            {"type": "rollback.finished", "chunkId": "chunk-002",
             "data": {"affectedChunks": ["chunk-002"], "revertedCues": 3}},
        ])
        prog = cp.read_progress(self.round_dir)
        self.assertEqual(prog["chunkDone"], 1)
        self.assertEqual(prog["doneIds"], ["chunk-001"])

    def test_latest_round_dir_picked_by_mtime(self):
        lineage = os.path.join(self.round_dir, "lineage", "lid")
        r1 = os.path.join(lineage, "R1")
        r2 = os.path.join(lineage, "R2")
        _write_events(r1, [_plan_event([{"chunkId": "a"}, {"chunkId": "b"}]), _commit_event("a")])
        _write_events(r2, [_plan_event([{"chunkId": "x"}]), _commit_event("x")])
        os.utime(os.path.join(r2, "run.events.jsonl"),
                 (os.path.getmtime(os.path.join(r2, "run.events.jsonl")) + 10,
                  os.path.getmtime(os.path.join(r2, "run.events.jsonl")) + 10))
        picked = cp.find_latest_round_dir(lineage)
        self.assertEqual(os.path.basename(picked), "R2")
        self.assertEqual(cp.read_progress(picked)["chunkDone"], 1)


class DaemonLedgerProgressTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="vt_prog_daemon_")
        self.lineage_id = "eae38da3090da131"
        self.lineage_dir = os.path.join(self.root, "pipeline_work", "lineage", self.lineage_id)
        self.round_dir = os.path.join(self.lineage_dir, "R1")
        _write_plan(self.round_dir, 37, [40] * 37)
        for rev, cid in enumerate(_chunk_ids(13), start=1):
            _append_ledger(self.round_dir, _commit_tx(rev, cid))
        # 旧事件污染源：多提交 5 个作废块
        stale = _chunk_ids(13) + ["chunk-014", "chunk-015", "chunk-016", "chunk-017", "chunk-020", "chunk-021"]
        chunks = [{"chunkId": cid, "cueCount": 40} for cid in _chunk_ids(37)]
        _write_events(self.round_dir, [_plan_event(chunks)] + [_commit_event(cid) for cid in stale])

    def _fake_daemon(self):
        d = daemon_mod.PipelineDaemon.__new__(daemon_mod.PipelineDaemon)
        d.engine = types.SimpleNamespace(DATA_DIR=self.root)
        d._chunk_cache = {}
        return d

    def test_chunk_progress_uses_ledger(self):
        d = self._fake_daemon()
        self.assertEqual(daemon_mod.PipelineDaemon._chunk_progress(d, self.lineage_id), (13, 37))
        stats = daemon_mod.PipelineDaemon._chunk_stats(d, self.lineage_id)
        self.assertEqual((stats["chunkDone"], stats["chunkTotal"]), (13, 37))
        self.assertEqual((stats["cueDone"], stats["cueTotal"]), (520, 1480))
        self.assertEqual(stats["source"], "ledger")

    def test_chunk_progress_works_on_bare_namespace_stub(self):
        """兼容 engine/src/_selftest_pipeline_chunk_progress.py 的 SimpleNamespace 替身。"""
        stub = types.SimpleNamespace(engine=types.SimpleNamespace(DATA_DIR=self.root), _chunk_cache={})
        self.assertEqual(daemon_mod.PipelineDaemon._chunk_progress(stub, self.lineage_id), (13, 37))

    def test_missing_lineage_is_zero(self):
        d = self._fake_daemon()
        self.assertEqual(daemon_mod.PipelineDaemon._chunk_progress(d, "nope"), (0, 0))
        self.assertEqual(daemon_mod.PipelineDaemon._chunk_progress(d, ""), (0, 0))
        self.assertEqual(daemon_mod.PipelineDaemon._chunk_progress(d, None), (0, 0))

    def test_map_job_exposes_cue_fields(self):
        d = self._fake_daemon()
        d.pipe_mod = pipeline
        d.pipe = types.SimpleNamespace(get_job=lambda _jid: None)
        job = {
            "id": "j1", "name": "视频", "kind": "video", "chain": ["calib1"],
            "stages": {"calib1": {"state": "running"}},
            "active_lineage_id": self.lineage_id, "bootstrap": False,
        }
        mapped = daemon_mod.PipelineDaemon._map_job(d, job)
        self.assertEqual(mapped["chunkDone"], 13)
        self.assertEqual(mapped["chunkTotal"], 37)
        self.assertEqual(mapped["cueDone"], 520)
        self.assertEqual(mapped["cueTotal"], 1480)
        self.assertEqual(mapped["status"], "running")

    def test_push_progress_if_changed(self):
        pushes: list[int] = []
        d = self._fake_daemon()
        d.pipe = types.SimpleNamespace(job_list=lambda: [
            {"id": "j1", "active_lineage_id": self.lineage_id}])
        d._last_snap = {"jobs": [{"id": "j1", "chunkDone": 13, "chunkTotal": 37,
                                  "cueDone": 520, "cueTotal": 1480}]}
        d._push_diff = lambda: pushes.append(1)
        # 进度没变：不推差分
        daemon_mod.PipelineDaemon._push_progress_if_changed(d)
        self.assertEqual(pushes, [])
        # 账本多提交一块 → 推一次
        _append_ledger(self.round_dir, _commit_tx(14, "chunk-014"))
        daemon_mod.PipelineDaemon._push_progress_if_changed(d)
        self.assertEqual(pushes, [1])
        # 已与快照一致后不再重复推
        d._last_snap = {"jobs": [{"id": "j1", "chunkDone": 14, "chunkTotal": 37,
                                  "cueDone": 560, "cueTotal": 1480}]}
        daemon_mod.PipelineDaemon._push_progress_if_changed(d)
        self.assertEqual(pushes, [1])


class TailerLedgerTest(unittest.TestCase):
    def setUp(self):
        self.round_dir = tempfile.mkdtemp(prefix="vt_prog_tailer_")
        self.events = os.path.join(self.round_dir, "run.events.jsonl")
        self.logs: list[str] = []
        self.chunks = [{"chunkId": cid, "cueCount": 10} for cid in _chunk_ids(4)]

    def _tailer(self):
        return pipeline._CalibEventTailer(self.events, self.logs.append, "一校",
                                          work_dir=self.round_dir)

    def _commit(self, rev: int, cid: str):
        _append_ledger(self.round_dir, _commit_tx(rev, cid))
        _append_events(self.round_dir, [_commit_event(cid)])

    def test_seed_ignores_stale_commits_and_new_commits_increment_from_ledger(self):
        _write_plan(self.round_dir, 4, [10, 20, 30, 40])
        for rev, cid in enumerate(_chunk_ids(2), start=1):
            _append_ledger(self.round_dir, _commit_tx(rev, cid))
        # 事件里却残留了 4 块全部 COMMIT 的旧记录（旧 run / 账本重建前）
        _write_events(self.round_dir, [_plan_event(self.chunks)] + [_commit_event(cid) for cid in _chunk_ids(4)])

        tailer = self._tailer()
        tailer.poll()       # 首次 attach：静默播种
        self.assertEqual(self.logs, [])
        self.assertTrue(tailer.ledger_mode)
        self.assertEqual(tailer.done, {"chunk-001", "chunk-002"})
        self.assertEqual(tailer.total, 4)

        # 新提交 chunk-003：日志从账本的 2 块起步 +1 → 3/4（cue 加权 60%），不是旧事件的 4/4
        self._commit(3, "chunk-003")
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] 提交 chunk-003（3/4 块，60%）"])

        # 再提交 chunk-004 → 4/4（100%）
        self._commit(4, "chunk-004")
        tailer.poll()
        self.assertEqual(self.logs[-1], "[一校] 提交 chunk-004（4/4 块，100%）")

    def test_concurrent_batch_logs_increment_per_event(self):
        """一批里同时读到多个 COMMIT：每行分子要递增，不能卡在同一个数。"""
        _write_plan(self.round_dir, 6, [10] * 6)
        _append_ledger(self.round_dir, _commit_tx(8, "chunk-001"))
        _write_events(self.round_dir, [_plan_event([{"chunkId": c, "cueCount": 10} for c in _chunk_ids(6)])])
        tailer = self._tailer()
        tailer.poll()
        self.assertEqual(tailer.done, {"chunk-001"})
        # 账本一次写进 009..013（模拟并发提交落盘），事件也一次追加一批
        for rev, cid in enumerate(_chunk_ids(6)[1:], start=9):
            _append_ledger(self.round_dir, _commit_tx(rev, cid))
        _append_events(self.round_dir, [_commit_event(cid) for cid in _chunk_ids(6)[1:]])
        tailer.poll()
        self.assertEqual(self.logs, [
            "[一校] 提交 chunk-002（2/6 块，33%）",
            "[一校] 提交 chunk-003（3/6 块，50%）",
            "[一校] 提交 chunk-004（4/6 块，67%）",
            "[一校] 提交 chunk-005（5/6 块，83%）",
            "[一校] 提交 chunk-006（6/6 块，100%）",
        ])

    def test_resume_replay_syncs_ledger(self):
        _write_plan(self.round_dir, 4, [10, 20, 30, 40])
        _write_events(self.round_dir, [_plan_event(self.chunks)])
        tailer = self._tailer()
        tailer.poll()
        self.assertEqual(tailer.done, set())
        # 续跑：账本已有 chunk-001，事件只回放 resume.replay（不重发 COMMIT）
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-001"))
        _append_events(self.round_dir, [
            {"type": "step.finished", "state": "OPEN", "data": {"resumed": True, "revision": 1}},
            {"type": "resume.replay", "chunkId": "chunk-001", "data": {"fromLedger": True, "rev": 1}},
        ])
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] 继续上次：已完成 1/4 块（10%）"])
        self.assertEqual(tailer.done, {"chunk-001"})
        # 后续新提交从 1 块继续计数
        self._commit(2, "chunk-002")
        tailer.poll()
        self.assertEqual(self.logs[-1], "[一校] 提交 chunk-002（2/4 块，30%）")

    def test_ledger_reset_on_new_open_clears_done(self):
        _write_plan(self.round_dir, 3, [10, 10, 10])
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-001"))
        _write_events(self.round_dir, [_plan_event([{"chunkId": c, "cueCount": 10} for c in _chunk_ids(3)])])
        tailer = self._tailer()
        tailer.poll()
        self.assertEqual(tailer.done, {"chunk-001"})
        # 账本被重建（清空重写）后重新提交 chunk-002：OPEN(resumed=false) → 新账本
        with open(os.path.join(self.round_dir, "revisions", "ledger.jsonl"), "w", encoding="utf-8") as fh:
            fh.write("")
        _append_ledger(self.round_dir, _commit_tx(1, "chunk-002"))
        _append_events(self.round_dir, [
            {"type": "step.finished", "state": "OPEN", "data": {"resumed": False, "revision": 0}},
            _commit_event("chunk-002"),
        ])
        tailer.poll()
        self.assertEqual(tailer.done, {"chunk-002"})
        self.assertEqual(self.logs[-1], "[一校] 提交 chunk-002（1/3 块，33%）")

    def test_without_revisions_falls_back_to_events(self):
        _write_events(self.round_dir, [_plan_event(self.chunks), _commit_event("chunk-001")])
        tailer = self._tailer()
        tailer.poll()
        self.assertFalse(tailer.ledger_mode)
        self.assertEqual(tailer.done, {"chunk-001"})
        _append_events(self.round_dir, [_commit_event("chunk-002")])
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] 提交 chunk-002（2/4 块，50%）"])


if __name__ == "__main__":
    unittest.main()