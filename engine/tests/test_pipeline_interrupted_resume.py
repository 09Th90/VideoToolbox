# -*- coding: utf-8 -*-
"""Host 重启导致校准轮被标 interrupted 时，_run_agent_round 自动「继续上次」的单测。

运行（在 engine/ 目录下）：
    tools\\python\\python.exe -m unittest tests.test_pipeline_interrupted_resume -v

覆盖：
1. status 返回 interrupted / HOST_RESTART → 自动 lineage_resume，不空转到 deadline；
   同一中断轮只请求一次，随后 done 正常返回 outPath。
2. 连续 4 个不同的中断轮（每次续跑后又崩）→ 超过 3 次上限抛明确 RuntimeError。
3. lineage_resume 抛异常（未知谱系等）→ 退回重新登记谱系并继续。
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

# 先把数据根锁定到临时目录，避免导入 pipeline 时触碰真实 data/。
os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_interrupted_resume_test_")

from features.pipeline import pipeline  # noqa: E402


def _rounds(run_id: str, status: str, blocker: str | None = None) -> list[dict]:
    item: dict = {"round": "R1", "status": status, "runId": run_id}
    if blocker:
        item["blockerCode"] = blocker
    return [item]


class FakeHost:
    def __init__(self, statuses: list[dict], resume_error: Exception | None = None):
        self.statuses = list(statuses)
        self.resume_error = resume_error
        self.calls: list[tuple] = []
        self.lineage_seq = 0

    def lineage_start(self, params: dict) -> dict:
        self.calls.append(("lineage_start", params.get("round")))
        self.lineage_seq += 1
        return {"lineageId": "lineage-%d" % self.lineage_seq}

    def lineage_status(self, lineage_id: str, work_root: str | None = None) -> dict:
        self.calls.append(("lineage_status", lineage_id))
        if len(self.statuses) > 1:
            return self.statuses.pop(0)
        return self.statuses[0]

    def lineage_resume(self, lineage_id: str, params: dict | None = None, work_root: str | None = None) -> dict:
        self.calls.append(("lineage_resume", lineage_id))
        if self.resume_error is not None:
            raise self.resume_error
        return {"lineageId": lineage_id}

    def lineage_cancel(self, lineage_id: str) -> dict:
        self.calls.append(("lineage_cancel", lineage_id))
        return {"lineageId": lineage_id}

    def count(self, name: str) -> int:
        return sum(1 for call in self.calls if call[0] == name)


def _make_ctx(host: FakeHost, logs: list[str]) -> SimpleNamespace:
    return SimpleNamespace(
        pipeline=SimpleNamespace(agent_host=lambda: host),
        log=logs.append,
        cancel=threading.Event(),
    )


class InterruptedResumeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vt_interrupted_src_")
        self.src = os.path.join(self.tmp, "source.srt")
        with open(self.src, "w", encoding="utf-8") as fh:
            fh.write("1\n00:00:01,000 --> 00:00:03,000\nHello.\n你好\n\n2\n00:00:04,000 --> 00:00:06,000\nBye.\n再见\n")
        self.out = os.path.join(self.tmp, "source.calib.srt")
        self.job = SimpleNamespace(calib_mode="TEST", active_lineage_id="", _retry_skipped=False)

    def _run(self, host: FakeHost, logs: list[str]) -> str:
        ctx = _make_ctx(host, logs)
        with mock.patch.object(pipeline, "load_proposer", return_value={"kind": "marker"}), \
                mock.patch.object(pipeline.time, "sleep", return_value=None):
            return pipeline._run_agent_round(self.job, ctx, self.src, "R1", self.out)

    def test_interrupted_auto_resumes_then_done(self):
        logs: list[str] = []
        host = FakeHost([
            {"rounds": _rounds("run-1", "interrupted", "HOST_RESTART")},
            {"rounds": _rounds("run-1", "interrupted", "HOST_RESTART")},
            {"rounds": _rounds("run-2", "done")},
        ])
        out = self._run(host, logs)
        self.assertEqual(out, self.out)
        self.assertEqual(host.count("lineage_resume"), 1)
        self.assertEqual(host.count("lineage_start"), 1)
        # 无异常结束时 finally 会清空 active_lineage_id，这里用 status 调用记录确认续跑同一谱系。
        self.assertIn(("lineage_status", "lineage-1"), host.calls)
        self.assertTrue(any("自动继续上次（第 1 次）" in line for line in logs), logs)

    def test_repeated_interrupts_stop_after_three_resumes(self):
        logs: list[str] = []
        host = FakeHost([
            {"rounds": _rounds("run-1", "interrupted", "HOST_RESTART")},
            {"rounds": _rounds("run-2", "interrupted", "HOST_RESTART")},
            {"rounds": _rounds("run-3", "interrupted", "HOST_RESTART")},
            {"rounds": _rounds("run-4", "interrupted", "HOST_RESTART")},
        ])
        with self.assertRaises(RuntimeError) as ctx:
            self._run(host, logs)
        self.assertIn("连续中断", str(ctx.exception))
        self.assertEqual(host.count("lineage_resume"), 3)

    def test_resume_failure_falls_back_to_reregister(self):
        logs: list[str] = []
        host = FakeHost(
            [
                {"rounds": _rounds("run-1", "interrupted", "HOST_RESTART")},
                {"rounds": _rounds("run-2", "done")},
            ],
            resume_error=RuntimeError("未知谱系：eae38da3090da131"),
        )
        out = self._run(host, logs)
        self.assertEqual(out, self.out)
        self.assertEqual(host.count("lineage_resume"), 1)
        self.assertEqual(host.count("lineage_start"), 2)
        self.assertEqual(host.lineage_seq, 2)
        self.assertIn(("lineage_status", "lineage-2"), host.calls)
        self.assertTrue(any("谱系无法恢复" in line for line in logs), logs)
        self.assertTrue(any("重新登记谱系" in line for line in logs), logs)


if __name__ == "__main__":
    unittest.main()