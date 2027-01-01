"""Tests for v1.2 full-context MCP tools (calib_full_cues + calib_plan ranges)."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parents[1]
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import calib_mcp_server as mcp  # noqa: E402


def _call(name: str, args: dict) -> tuple[dict, bool]:
    res = mcp.call_tool(name, args)
    data = res.get("structuredContent", {}).get("data", {})
    return data, bool(res.get("isError"))


class TestCalibFullContext(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-fullctx-test-")
        self.root = Path(self.tmp.name)
        self.src = self.root / "sample.srt"
        self.work = self.root / "work"
        self.work.mkdir()
        blocks = [
            f"{i}\n00:00:{i:02d},000 --> 00:00:{i:02d},800\nLine {i}\n原文{i}"
            for i in range(1, 7)
        ]
        self.src.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")
        opened, is_err = _call("calib_session_open", {
            "sourcePath": str(self.src),
            "mode": "test",
            "workDir": str(self.work),
            "engine": "legacy",
            "style": "rewrite",
            "round": 1,
        })
        self.assertFalse(is_err, opened)
        self.sid = opened["sessionId"]

    def tearDown(self) -> None:
        mcp.SESSIONS.clear()
        self.tmp.cleanup()

    def test_full_cues_returns_all_cues(self) -> None:
        res, is_err = _call("calib_full_cues", {"sessionId": self.sid})
        self.assertFalse(is_err, res)
        self.assertEqual(res["cueCount"], 6)
        self.assertEqual(res["cues"][0]["cueIndex"], 1)
        self.assertEqual(res["cues"][-1]["cueIndex"], 6)
        self.assertEqual(res["cues"][0]["lines"], ["Line 1", "原文1"])

    def test_plan_accepts_valid_ai_ranges_and_persists(self) -> None:
        res, is_err = _call("calib_plan", {
            "sessionId": self.sid,
            "ranges": [
                {"startIndex": 1, "endIndex": 2, "title": "开场", "summary": "引入"},
                {"startIndex": 3, "endIndex": 6, "title": "正文", "summary": "展开"},
            ],
        })
        self.assertFalse(is_err, res)
        self.assertEqual(res["source"], "ai")
        self.assertEqual(res["count"], 2)
        self.assertEqual(res["chunks"][0]["title"], "开场")
        self.assertEqual(res["chunks"][0]["cueCount"], 2)
        self.assertEqual(res["chunks"][1]["cueCount"], 4)

        # Re-calling with reuse=True must return the exact persisted AI plan
        reused, is_err = _call("calib_plan", {"sessionId": self.sid, "reuse": True})
        self.assertFalse(is_err, reused)
        self.assertTrue(reused["reused"])
        self.assertEqual(reused["planHash"], res["planHash"])
        self.assertEqual(reused["count"], 2)

    def test_plan_rejects_gap_overlap_and_short_coverage(self) -> None:
        _, err_gap = _call("calib_plan", {
            "sessionId": self.sid,
            "ranges": [
                {"startIndex": 1, "endIndex": 2},
                {"startIndex": 4, "endIndex": 6},
            ],
        })
        self.assertTrue(err_gap)

        _, err_overlap = _call("calib_plan", {
            "sessionId": self.sid,
            "ranges": [
                {"startIndex": 1, "endIndex": 3},
                {"startIndex": 3, "endIndex": 6},
            ],
        })
        self.assertTrue(err_overlap)

        _, err_short = _call("calib_plan", {
            "sessionId": self.sid,
            "ranges": [
                {"startIndex": 1, "endIndex": 4},
            ],
        })
        self.assertTrue(err_short)


if __name__ == "__main__":
    unittest.main()
