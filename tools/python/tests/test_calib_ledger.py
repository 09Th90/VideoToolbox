"""Tests for v1.3 append-only cue-level revision ledger (calib_ledger.py + calib_mcp_server.py)."""

from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parents[1]
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import calib_ledger  # noqa: E402
import calib_mcp_server as mcp  # noqa: E402


def _make_srt(cues: list[tuple[int, str, str]]) -> str:
    blocks = [f"{idx}\n{timing}\n{text}" for idx, timing, text in cues]
    return "\n\n".join(blocks) + "\n"


def _call(name: str, args: dict) -> tuple[dict, bool]:
    res = mcp.call_tool(name, args)
    data = res.get("structuredContent", {}).get("data", {})
    return data, bool(res.get("isError"))


class TestCalibLedger(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-ledger-test-")
        self.root = Path(self.tmp.name)
        self.src = self.root / "sample.srt"
        self.work = self.root / "work"
        self.work.mkdir()
        cues = [
            (i, f"00:00:{i:02d},000 --> 00:00:{i:02d},500", f"原文第{i}句")
            for i in range(1, 10)
        ]
        self.src_text = _make_srt(cues)
        self.src.write_text(self.src_text, encoding="utf-8")

    def tearDown(self) -> None:
        mcp.SESSIONS.clear()
        self.tmp.cleanup()

    def _open_and_plan(self, max_cues: int = 2) -> tuple[dict, dict]:
        opened, is_err = _call("calib_session_open", {
            "sourcePath": str(self.src),
            "mode": "test",
            "workDir": str(self.work),
            "engine": "legacy",
            "style": "term",
            "round": 1,
        })
        self.assertFalse(is_err, opened)
        planned, is_err = _call("calib_plan", {
            "sessionId": opened["sessionId"],
            "maxCues": max_cues,
            "maxChars": 5000,
            "reuse": True,
        })
        self.assertFalse(is_err, planned)
        return opened, planned

    def test_empty_merge_is_noop_and_preserves_edits(self) -> None:
        opened, _ = self._open_and_plan(max_cues=2)
        sid = opened["sessionId"]
        ctx, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": "chunk-001"})
        c1, is_err = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "expectedStateToken": ctx["stateToken"],
            "changes": [{"cueIndex": 1, "text": "译文1"}],
            "idempotencyKey": "k1",
        })
        self.assertFalse(is_err, c1)
        self.assertEqual(c1["committed"], 1)

        # Empty merge commit must be a no-op and preserve cue 1
        c2, is_err = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "expectedStateToken": c1["stateToken"],
            "changes": [],
            "idempotencyKey": "k2",
            "mode": "merge",
        })
        self.assertFalse(is_err, c2)
        self.assertTrue(c2.get("noop"))
        self.assertEqual(c2["committed"], 0)
        mat, _ = _call("calib_materialize", {"sessionId": sid})
        self.assertIn("译文1", mat["text"])

        # Non-empty merge commit against already-committed chunk must be rejected
        c3, is_err = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "expectedStateToken": c2["stateToken"],
            "changes": [{"cueIndex": 1, "text": "覆写1"}],
            "idempotencyKey": "k3",
            "mode": "merge",
        })
        self.assertFalse(c3["ok"])
        self.assertEqual(c3["error"], "CHUNK_ALREADY_COMMITTED")

    def test_patch_mode_updates_only_targeted_cues(self) -> None:
        opened, _ = self._open_and_plan(max_cues=2)
        sid = opened["sessionId"]
        ctx, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": "chunk-001"})
        c1, is_err = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "changes": [
                {"cueIndex": 1, "text": "译文1"},
                {"cueIndex": 2, "text": "译文2"},
            ],
            "idempotencyKey": "p1",
        })
        self.assertFalse(is_err, c1)
        self.assertEqual(c1["committed"], 2)

        # mode=patch must update cue 2 without reverting cue 1 (unlike replaceChunk).
        p2, is_err = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "changes": [{"cueIndex": 2, "text": "一致性修补2"}],
            "idempotencyKey": "p2",
            "mode": "patch",
            "reason": "consistency-repair",
        })
        self.assertFalse(is_err, p2)
        self.assertTrue(p2["ok"])
        self.assertEqual(p2["committed"], 1)
        mat, _ = _call("calib_materialize", {"sessionId": sid})
        self.assertIn("译文1", mat["text"])
        self.assertIn("一致性修补2", mat["text"])

    def test_stale_context_on_mismatched_state_token(self) -> None:
        opened, _ = self._open_and_plan(max_cues=2)
        sid = opened["sessionId"]
        ctx, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": "chunk-001"})
        res, _ = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "expectedStateToken": "deadbeef00000000",
            "changes": [{"cueIndex": 1, "text": "新译文1"}],
            "idempotencyKey": "k-stale",
        })
        self.assertFalse(res["ok"])
        self.assertEqual(res["error"], "STALE_CONTEXT")
        self.assertIn("stateToken", res)

    def test_safe_rollback_leaves_later_chunks_untouched_and_supports_rework(self) -> None:
        opened, _ = self._open_and_plan(max_cues=2)
        sid = opened["sessionId"]

        # Commit chunk-001 (cues 1-2), chunk-002 (cues 3-4), chunk-003 (cues 5-6)
        for idx, cid, text in (
            (1, "chunk-001", "一译"),
            (3, "chunk-002", "三译"),
            (5, "chunk-003", "五译"),
        ):
            ctx, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": cid})
            c, is_err = _call("calib_commit_chunk", {
                "sessionId": sid,
                "chunkId": cid,
                "validationToken": ctx["validationToken"],
                "expectedStateToken": ctx["stateToken"],
                "changes": [{"cueIndex": idx, "text": text}],
                "idempotencyKey": f"k-{cid}",
            })
            self.assertFalse(is_err, c)

        # Dry-run rollback chunk-001
        t0 = time.perf_counter()
        prev, is_err = _call("calib_rollback", {
            "sessionId": sid,
            "scope": {"kind": "chunk", "chunkId": "chunk-001"},
            "strategy": "safe",
            "dryRun": True,
            "reason": "术语误译",
        })
        self.assertFalse(is_err, prev)
        self.assertTrue(prev["dryRun"])
        self.assertEqual(prev["revertedCues"], 1)
        self.assertEqual(prev["conflicts"], [])
        self.assertEqual(prev["affectedChunks"], ["chunk-001"])

        # Execute rollback with resumeAfter=True
        rb, is_err = _call("calib_rollback", {
            "sessionId": sid,
            "scope": {"kind": "chunk", "chunkId": "chunk-001"},
            "strategy": "safe",
            "dryRun": False,
            "resumeAfter": True,
            "previewHash": prev["previewHash"],
            "reason": "术语误译",
        })
        elapsed = time.perf_counter() - t0
        self.assertFalse(is_err, rb)
        self.assertLess(elapsed, 0.5)
        self.assertEqual(rb["revertedCues"], 1)

        mat, _ = _call("calib_materialize", {"sessionId": sid})
        self.assertIn("原文第1句", mat["text"])
        self.assertIn("三译", mat["text"])
        self.assertIn("五译", mat["text"])

        # Historical rev=3 still has 一译 without modifying head
        mat_old, _ = _call("calib_materialize", {"sessionId": sid, "revision": 3})
        self.assertIn("一译", mat_old["text"])
        mat_head, _ = _call("calib_materialize", {"sessionId": sid})
        self.assertIn("原文第1句", mat_head["text"])

        # Re-commit chunk-001 via replaceChunk
        ctx1, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": "chunk-001"})
        self.assertEqual(ctx1["chunkStatus"], "pending")
        re_c, is_err = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx1["validationToken"],
            "expectedStateToken": ctx1["stateToken"],
            "mode": "replaceChunk",
            "changes": [{"cueIndex": 1, "text": "一译修正"}],
            "idempotencyKey": "k-chunk-001-v2",
        })
        self.assertFalse(is_err, re_c)
        mat2, _ = _call("calib_materialize", {"sessionId": sid})
        self.assertIn("一译修正", mat2["text"])
        self.assertIn("三译", mat2["text"])
        self.assertIn("五译", mat2["text"])

    def test_crash_recovery_drops_partial_line_and_session_mismatch(self) -> None:
        opened, planned = self._open_and_plan(max_cues=2)
        sid = opened["sessionId"]
        ctx, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": "chunk-001"})
        _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "expectedStateToken": ctx["stateToken"],
            "changes": [{"cueIndex": 1, "text": "存活改动"}],
            "idempotencyKey": "k-survive",
        })
        _call("calib_session_close", {"sessionId": sid})

        # Simulate kill -9 leaving a truncated trailing JSON line
        ledger_path = self.work / "revisions" / "ledger.jsonl"
        with ledger_path.open("a", encoding="utf-8") as fh:
            fh.write('{"schema":1,"rev":2,"txId":"tx-half')

        reopened, is_err = _call("calib_session_open", {
            "sourcePath": str(self.src),
            "mode": "test",
            "workDir": str(self.work),
            "engine": "legacy",
            "style": "term",
            "round": 1,
        })
        self.assertFalse(is_err, reopened)
        self.assertTrue(reopened["resumed"])
        self.assertEqual(reopened["revision"], 1)
        self.assertEqual(reopened["droppedPartialLines"], 1)
        self.assertEqual(reopened["chunks"]["chunk-001"]["status"], "committed")
        self.assertEqual(reopened["chunks"]["chunk-002"]["status"], "pending")

        # Plan reuse
        replanned, is_err = _call("calib_plan", {"sessionId": reopened["sessionId"], "reuse": True})
        self.assertFalse(is_err, replanned)
        self.assertTrue(replanned["reused"])
        self.assertEqual(replanned["planHash"], planned["planHash"])

        # Mismatched mode must fail with SESSION_MISMATCH
        bad, is_err = _call("calib_session_open", {
            "sourcePath": str(self.src),
            "mode": "different-mode",
            "workDir": str(self.work),
            "engine": "legacy",
            "style": "term",
            "round": 1,
        })
        self.assertTrue(is_err)
        self.assertEqual(bad["error"], "SESSION_MISMATCH")

    def test_atomic_finalize_creates_history_backup(self) -> None:
        opened, _ = self._open_and_plan(max_cues=2)
        sid = opened["sessionId"]
        out_path = self.work / "out.srt"
        f1, is_err = _call("calib_finalize", {"sessionId": sid, "outPath": str(out_path)})
        self.assertFalse(is_err, f1)
        self.assertTrue(out_path.exists())

        ctx, _ = _call("calib_chunk_context", {"sessionId": sid, "chunkId": "chunk-001"})
        _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": "chunk-001",
            "validationToken": ctx["validationToken"],
            "changes": [{"cueIndex": 1, "text": "更新1"}],
            "idempotencyKey": "k-fin",
        })
        f2, is_err = _call("calib_finalize", {"sessionId": sid, "outPath": str(out_path)})
        self.assertFalse(is_err, f2)
        snaps = list((self.work / "revisions" / "history").glob("output-*.srt"))
        self.assertGreaterEqual(len(snaps), 1)
        self.assertIn("更新1", out_path.read_text(encoding="utf-8"))

    def test_safe_vs_force_rollback_conflict(self) -> None:
        base_cues = {i: f"原文{i}" for i in range(1, 5)}
        ledger = calib_ledger.RevisionLedger(self.work, base_cues)
        ledger.open_or_init(
            source_sha256="src", base_path="src.srt", base_sha256="src",
            mode="test", style="term", round_no=1,
        )
        ledger.save_plan([
            {"chunkId": "chunk-001", "startIndex": 1, "endIndex": 2, "cueCount": 2, "textHash": "h1"},
            {"chunkId": "chunk-002", "startIndex": 3, "endIndex": 4, "cueCount": 2, "textHash": "h2"},
        ], "src")
        ledger.record_commit(
            chunk_id="chunk-001", cue_indices=[1, 2],
            changes=[{"cueIndex": 2, "text": "块1改"}],
            idempotency_key="a",
        )
        # Simulate chunk-002 overlapping cue 2 (e.g. repair/overlap)
        ledger.record_commit(
            chunk_id="chunk-002", cue_indices=[2, 3, 4],
            changes=[{"cueIndex": 2, "text": "块2改"}],
            idempotency_key="b",
        )
        prev = ledger.rollback(scope={"kind": "chunk", "chunkId": "chunk-001"}, strategy="safe", dry_run=True)
        self.assertEqual(len(prev["conflicts"]), 1)
        self.assertEqual(prev["conflicts"][0]["cueIndex"], 2)
        self.assertEqual(prev["staleChunks"], ["chunk-002"])

        rb_safe = ledger.rollback(scope={"kind": "chunk", "chunkId": "chunk-001"}, strategy="safe", dry_run=False)
        self.assertEqual(rb_safe["revertedCues"], 0)
        self.assertEqual(ledger.current_cue_text(2), "块2改")
        self.assertEqual(ledger.head.chunk_status["chunk-002"], "stale")

        rb_force = ledger.rollback(scope={"kind": "chunk", "chunkId": "chunk-001"}, strategy="force", dry_run=False)
        self.assertEqual(rb_force["revertedCues"], 1)
        self.assertEqual(ledger.current_cue_text(2), "原文2")

    def test_10k_cue_fold_performance(self) -> None:
        base_cues = {i: f"line-{i}" for i in range(1, 10001)}
        txs = [
            {
                "schema": 1,
                "rev": k,
                "txId": f"tx-{k:06d}-abcd",
                "kind": "commit",
                "chunkId": f"chunk-{k:03d}",
                "before": [[k * 10, f"line-{k * 10}"]],
                "after": [[k * 10, f"edited-{k * 10}"]],
                "writeSet": [k * 10],
            }
            for k in range(1, 101)
        ]
        t0 = time.perf_counter()
        folded = calib_ledger._fold_transactions(base_cues, txs)
        elapsed_ms = (time.perf_counter() - t0) * 1000
        self.assertEqual(folded.revision, 100)
        self.assertEqual(folded.cue_texts[500], "edited-500")
        self.assertLess(elapsed_ms, 100.0)


if __name__ == "__main__":
    unittest.main()
