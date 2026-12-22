# -*- coding: utf-8 -*-
"""校准事件 tailer 单测（无 Qt / 无真实 LLM / 无真实校准）。

运行：
    tools\\python\\python.exe -m unittest tests.test_pipeline_calib_event_tailer -v

覆盖 _CalibEventTailer：
* 首次 attach 静默播种已有事件的 done/total，只为后续新事件打日志；
* chunk.propose.finished / step.finished COMMIT / chunk.skipped 转成一行流水线日志；
* 半行（还在写入）等到下次读完再解析；坏行跳过；
* 文件被重写（新 run，size 变小）时清零重新计数。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

# 先把数据根锁定到临时目录，避免导入 pipeline 时触碰真实 data/。
os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_tailer_test_")

from features.pipeline import pipeline  # noqa: E402


def _line(event):
    return json.dumps(event, ensure_ascii=False) + "\n"


class CalibEventTailerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vt_events_")
        self.path = os.path.join(self.tmp, "run.events.jsonl")
        self.logs = []

    def _append(self, text):
        with open(self.path, "a", encoding="utf-8") as fh:
            fh.write(text)

    def _tailer(self):
        return pipeline._CalibEventTailer(self.path, self.logs.append, "一校")

    def test_seed_is_silent_and_progress_continues(self):
        # 已有历史：PLAN（3 块）+ 1 块已 COMMIT
        self._append(_line({"type": "step.finished", "state": "PLAN",
                            "data": {"chunks": [{"chunkId": "chunk-001"},
                                                {"chunkId": "chunk-002"},
                                                {"chunkId": "chunk-003"}]}}))
        self._append(_line({"type": "step.finished", "state": "COMMIT", "chunkId": "chunk-001", "data": {}}))
        tailer = self._tailer()
        tailer.poll()
        self.assertEqual(self.logs, [], "首次 attach 只播种，不补打历史日志")

        # 新事件：第 2 块提交 → 进度 2/3（67%）
        self._append(_line({"type": "step.finished", "state": "COMMIT", "chunkId": "chunk-002", "data": {}}))
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] 提交 chunk-002（2/3 块，67%）"])
        self.assertEqual(tailer.total, 3)

    def test_propose_finished_ok_and_fail(self):
        self._append(_line({"type": "step.finished", "state": "PLAN",
                            "data": {"chunks": [{"chunkId": "chunk-001"}, {"chunkId": "chunk-002"}]}}))
        tailer = self._tailer()
        tailer.poll()
        self._append(_line({"type": "chunk.propose.finished", "chunkId": "chunk-001",
                            "data": {"ok": True, "changes": 30}}))
        self._append(_line({"type": "chunk.propose.finished", "chunkId": "chunk-002",
                            "data": {"ok": False, "error": "子代理超时（480000ms）"}}))
        tailer.poll()
        self.assertEqual(self.logs, [
            "[一校] chunk-001 提议完成（改动 30 处）",
            "[一校] chunk-002 提议失败：子代理超时（480000ms）",
        ])

    def test_skipped_chunk_logged(self):
        self._append(_line({"type": "step.finished", "state": "PLAN", "data": {"chunks": [{"chunkId": "c1"}]}}))
        tailer = self._tailer()
        tailer.poll()
        self._append(_line({"type": "chunk.skipped", "chunkId": "c1",
                            "data": {"reason": "子代理超时（480000ms）"}}))
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] c1 跳过（保持原文）：子代理超时（480000ms）"])

    def test_partial_line_and_bad_line(self):
        self._append(_line({"type": "step.finished", "state": "PLAN", "data": {"chunks": [{"chunkId": "c1"}]}}))
        tailer = self._tailer()
        tailer.poll()
        raw = _line({"type": "chunk.propose.finished", "chunkId": "c1", "data": {"ok": True, "changes": 2}})
        # 先写半行 + 一行坏 JSON
        self._append("{这不是JSON}\n" + raw[:20])
        tailer.poll()
        self.assertEqual(self.logs, [], "半行不能提前解析")
        # 写完后半行 → 触发一条日志
        self._append(raw[20:])
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] c1 提议完成（改动 2 处）"])

    def test_rewritten_file_resets_counters(self):
        self._append(_line({"type": "step.finished", "state": "PLAN", "data": {"chunks": [{"chunkId": "c1"}, {"chunkId": "c2"}]}}))
        self._append(_line({"type": "step.finished", "state": "COMMIT", "chunkId": "c1", "data": {}}))
        tailer = self._tailer()
        tailer.poll()
        # 新 run 覆盖同一文件：旧内容瘦身，重新从 0 读并上报
        with open(self.path, "w", encoding="utf-8") as fh:
            fh.write(_line({"type": "step.finished", "state": "PLAN", "data": {"chunks": [{"chunkId": "n1"}]}}))
            fh.write(_line({"type": "step.finished", "state": "COMMIT", "chunkId": "n1", "data": {}}))
        tailer.poll()
        self.assertEqual(self.logs, ["[一校] 提交 n1（1/1 块，100%）"])

    def test_disabled_on_internal_error(self):
        tailer = self._tailer()

        def boom():
            raise RuntimeError("disk gone")

        tailer._poll = boom
        tailer.poll()  # 不抛
        self.assertTrue(tailer.disabled)
        tailer.poll()  # 已停用，安全返回


if __name__ == "__main__":
    unittest.main()