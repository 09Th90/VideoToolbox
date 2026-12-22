"""Tests for v1.2/v1.3 _CalibEventTailer (cue-weighted progress, PLAN source, cache, rollback)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parents[1]
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from src.features.pipeline.pipeline import _CalibEventTailer  # noqa: E402


class TestPipelineProgressV2(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-tailer-v2-")
        self.events = Path(self.tmp.name) / "run.events.jsonl"
        self.logs: list[str] = []

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _append(self, event: dict) -> None:
        with self.events.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")

    def test_cue_weighted_plan_cache_and_rollback_logs(self) -> None:
        self.events.write_text("", encoding="utf-8")
        tailer = _CalibEventTailer(str(self.events), self.logs.append, "一校")
        tailer.poll()  # seed empty

        self._append({"type": "state.entered", "state": "PLAN"})
        self._append({
            "type": "step.finished",
            "state": "PLAN",
            "data": {
                "source": "ai",
                "generation": 1,
                "prefixTokens": 312480,
                "chunks": [
                    {"chunkId": "chunk-001", "cueCount": 20},
                    {"chunkId": "chunk-002", "cueCount": 80},
                ],
            },
        })
        self._append({"type": "plan.cache", "data": {"action": "warm"}})
        self._append({"type": "step.finished", "state": "COMMIT", "chunkId": "chunk-001"})
        tailer.poll()

        self.assertTrue(any("正在规划分块" in line for line in self.logs))
        self.assertTrue(any("AI 分块完成：2 块（prefix 312480 tokens）" in line for line in self.logs))
        self.assertTrue(any("[缓存] 预热前缀缓存" in line for line in self.logs))
        # Cue-weighted: 20 / 100 = 20%, not 1/2 = 50%
        self.assertTrue(any("提交 chunk-001（1/2 块，20%）" in line for line in self.logs), self.logs)

        # Rollback decrements done back to 0/2, 0%
        self._append({
            "type": "rollback.finished",
            "chunkId": "chunk-001",
            "data": {"affectedChunks": ["chunk-001"], "revertedCues": 5},
        })
        tailer.poll()
        self.assertTrue(any("[回滚] chunk-001 还原 5 条 cue（当前 0/2 块，0%）" in line for line in self.logs), self.logs)

    def test_generation_reset_filters_stale_commits(self) -> None:
        self.events.write_text("", encoding="utf-8")
        tailer = _CalibEventTailer(str(self.events), self.logs.append, "一校")
        tailer.poll()

        self._append({
            "type": "step.finished",
            "state": "PLAN",
            "data": {
                "generation": 1,
                "chunks": [
                    {"chunkId": "chunk-001", "cueCount": 50},
                    {"chunkId": "chunk-old", "cueCount": 50},
                ],
            },
        })
        self._append({"type": "step.finished", "state": "COMMIT", "chunkId": "chunk-old"})
        tailer.poll()
        self.assertEqual(len(tailer.done), 1)

        # Generation 2 replaces chunk-old with chunk-002
        self._append({
            "type": "step.finished",
            "state": "PLAN",
            "data": {
                "generation": 2,
                "chunks": [
                    {"chunkId": "chunk-001", "cueCount": 50},
                    {"chunkId": "chunk-002", "cueCount": 50},
                ],
            },
        })
        # Stale commit for chunk-old must be ignored
        self._append({"type": "step.finished", "state": "COMMIT", "chunkId": "chunk-old"})
        tailer.poll()
        self.assertEqual(tailer.done, set())
        self.assertEqual(tailer.total, 2)


if __name__ == "__main__":
    unittest.main()
