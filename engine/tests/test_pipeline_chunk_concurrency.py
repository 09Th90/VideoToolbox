# -*- coding: utf-8 -*-
# @version 4.24.0
"""块级并发度 env 钳制单测（无 Qt / 无真实 LLM / 无真实校准）。

运行：
    tools\\python\\python.exe -m unittest tests.test_pipeline_chunk_concurrency -v

覆盖修复 A 的 Python 侧接线（pipeline._resolve_chunk_concurrency）：
非法值回退 3、上下限钳制 1/4，与 agent-host service.ts 的 Math.min(4, …) 同口径。
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

# 先把数据根锁定到临时目录，避免导入 pipeline 时触碰真实 data/。
os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_chunk_conc_test_")

from features.pipeline import pipeline  # noqa: E402


class ResolveChunkConcurrencyTest(unittest.TestCase):
    def test_default_and_valid(self):
        for raw, expected in [("3", 3), ("1", 1), ("2", 2), ("4", 4)]:
            with self.subTest(raw=raw):
                self.assertEqual(pipeline._resolve_chunk_concurrency(raw), expected)

    def test_upper_clamp_to_4(self):
        for raw in ["5", "9", "100", "4.9"]:
            with self.subTest(raw=raw):
                # "4.9" 非法 → 回退 3；其余整数上限钳到 4。
                expected = 3 if raw == "4.9" else 4
                self.assertEqual(pipeline._resolve_chunk_concurrency(raw), expected)

    def test_lower_clamp_to_1(self):
        for raw in ["0", "-1", "-5"]:
            with self.subTest(raw=raw):
                self.assertEqual(pipeline._resolve_chunk_concurrency(raw), 1)

    def test_invalid_fallback_to_3(self):
        for raw in ["abc", "", "3.5", " ", None, "1e3"]:
            with self.subTest(raw=raw):
                self.assertEqual(pipeline._resolve_chunk_concurrency(raw), 3)

    def test_whitespace_int_accepted(self):
        self.assertEqual(pipeline._resolve_chunk_concurrency(" 3 "), 3)

    def test_env_integration_matches_call_site(self):
        # 复现 _run_agent_round 的取值表达式：os.environ.get(KEY, "3") → 钳制。
        with mock.patch.dict(os.environ, {"VT_CALIB_CHUNK_CONCURRENCY": "9"}):
            raw = os.environ.get("VT_CALIB_CHUNK_CONCURRENCY", "3")
            self.assertEqual(pipeline._resolve_chunk_concurrency(raw), 4)
        with mock.patch.dict(os.environ, {"VT_CALIB_CHUNK_CONCURRENCY": "1"}):
            raw = os.environ.get("VT_CALIB_CHUNK_CONCURRENCY", "3")
            self.assertEqual(pipeline._resolve_chunk_concurrency(raw), 1)
        with mock.patch.dict(os.environ, {"VT_CALIB_CHUNK_CONCURRENCY": "bad"}):
            raw = os.environ.get("VT_CALIB_CHUNK_CONCURRENCY", "3")
            self.assertEqual(pipeline._resolve_chunk_concurrency(raw), 3)

    def test_env_unset_defaults_to_3(self):
        env = {k: v for k, v in os.environ.items() if k != "VT_CALIB_CHUNK_CONCURRENCY"}
        with mock.patch.dict(os.environ, env, clear=True):
            raw = os.environ.get("VT_CALIB_CHUNK_CONCURRENCY", "3")
            self.assertEqual(pipeline._resolve_chunk_concurrency(raw), 3)


if __name__ == "__main__":
    unittest.main()