# -*- coding: utf-8 -*-
"""Hermes 模式执行回归：宿主 mode、layout-aware 解析、侧车预填与侧车优先。"""
from __future__ import annotations

import copy
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PY_DIR = ROOT / "tools" / "python"
ENGINE_SRC = ROOT / "engine" / "src"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))
if str(ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(ENGINE_SRC))

import calib_mcp_server as mcp  # noqa: E402
import calib_engine_adapter as adapter  # noqa: E402
from calib_core.data import modes as M  # noqa: E402


def _call(name: str, args: dict):
    res = mcp.call_tool(name, args)
    data = res.get("structuredContent", {}).get("data", {})
    return data, bool(res.get("isError"))


class HermesModeExecutionTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-hermes-mode-")
        self.root = Path(self.tmp.name)
        self._env_saved = {
            k: os.environ.get(k)
            for k in ("VT_CALIB_ACTIVE_JOB_FILE", "VT_CALIB_HERMES_MODE_EXEC", "VT_KB_ROOT", "VT_DATA_ROOT", "VT_PYTHON_ROOT")
        }
        os.environ.pop("VT_CALIB_ACTIVE_JOB_FILE", None)
        os.environ.pop("VT_CALIB_HERMES_MODE_EXEC", None)
        os.environ["VT_KB_ROOT"] = str(self.root / "kb_empty")
        os.environ["VT_DATA_ROOT"] = str(self.root)
        self._orig_bnb = copy.deepcopy(M.MODE_REGISTRY["bnb-ja"])

    def tearDown(self) -> None:
        mcp.SESSIONS.clear()
        M.MODE_REGISTRY["bnb-ja"] = self._orig_bnb
        for key, value in self._env_saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def _write_ref_first_srt(self) -> Path:
        src = self.root / "ref_first.srt"
        src.write_text(
            "1\n00:00:01,000 --> 00:00:02,000\n日本語の参考行\n原译一\n\n"
            "2\n00:00:03,000 --> 00:00:04,000\nもう一つの参考行\n原译二\n",
            encoding="utf-8",
        )
        return src

    def _patch_sidecar(self, header_cues: int = 2, first: int = 1, last: int = 2) -> Path:
        sidecar = self.root / "sidecar_override.tsv"
        sidecar.write_text(
            f"#SIDECAR cues={header_cues} first={first} last={last}\n"
            "1\t终稿一\n2\t终稿二\n",
            encoding="utf-8",
        )
        M.MODE_REGISTRY["bnb-ja"]["sidecar"] = str(sidecar)
        return sidecar

    def test_layout_and_sidecar_prefill_priority(self) -> None:
        src = self._write_ref_first_srt()
        self._patch_sidecar()
        work = self.root / "work1"
        data, err = _call("calib_session_open", {
            "sourcePath": str(src), "mode": "bnb-ja", "workDir": str(work),
            "engine": "delegate", "style": "term", "round": 1,
        })
        self.assertFalse(err, data)
        self.assertEqual(data.get("modeSource"), "argument")
        side = data.get("sidecar") or {}
        self.assertEqual(side.get("applied"), 2, data)
        sid = data["sessionId"]

        full, err2 = _call("calib_full_cues", {"sessionId": sid})
        self.assertFalse(err2, full)
        self.assertEqual(full["cues"][0]["lines"], ["日本語の参考行", "终稿一"], full)
        self.assertEqual(full["cues"][1]["lines"], ["もう一つの参考行", "终稿二"], full)

        # 侧车优先：模型对锁定 cue 提交不同文本，落账仍是侧车终稿
        plan, errp = _call("calib_plan", {"sessionId": sid, "maxCues": 10, "maxChars": 1000})
        self.assertFalse(errp, plan)
        chunk = plan["chunks"][0]
        ctx, errc = _call("calib_chunk_context", {"sessionId": sid, "chunkId": chunk["chunkId"]})
        self.assertFalse(errc, ctx)
        commit, errcm = _call("calib_commit_chunk", {
            "sessionId": sid,
            "chunkId": chunk["chunkId"],
            "idempotencyKey": "k-sidecar-1",
            "validationToken": ctx["validationToken"],
            "mode": "merge",
            "changes": [{"cueIndex": 1, "text": "日本語の参考行\n模型想改的中文"}],
        })
        self.assertFalse(errcm, commit)
        self.assertEqual(commit.get("sidecarPriority"), 1, commit)

        out = self.root / "out.srt"
        fin, errf = _call("calib_finalize", {"sessionId": sid, "outPath": str(out)})
        self.assertFalse(errf, fin)
        text = out.read_text(encoding="utf-8-sig")
        self.assertIn("日本語の参考行\n终稿一", text)
        self.assertIn("もう一つの参考行\n终稿二", text)
        self.assertNotIn("模型想改的中文", text)
        ver, errv = _call("calib_verify", {"sessionId": sid, "outputPath": str(out)})
        self.assertFalse(errv, ver)
        self.assertTrue(ver.get("ok"), ver)

    def test_sidecar_signature_mismatch_skipped(self) -> None:
        src = self._write_ref_first_srt()
        self._patch_sidecar(header_cues=2, first=10, last=11)
        # 头声明与实得不一致会被 _load_override_tsv 直接拒用；构造无头越界侧车
        (self.root / "sidecar_override.tsv").write_text("10\tX\n11\tY\n", encoding="utf-8")
        data, err = _call("calib_session_open", {
            "sourcePath": str(src), "mode": "bnb-ja", "workDir": str(self.root / "work2"),
            "engine": "delegate", "style": "term", "round": 1,
        })
        self.assertFalse(err, data)
        side = data.get("sidecar") or {}
        self.assertEqual(side.get("applied"), 0, data)
        self.assertEqual(side.get("skippedReason"), "signature-mismatch", data)
        sid = data["sessionId"]
        full, _ = _call("calib_full_cues", {"sessionId": sid})
        self.assertEqual(full["cues"][0]["lines"], ["日本語の参考行", "原译一"], full)

    def test_host_job_mode_wins_over_argument(self) -> None:
        src = self._write_ref_first_srt()
        self._patch_sidecar()
        ctx_file = self.root / "active_job.json"
        ctx_file.write_text(json.dumps({
            "jobId": "j1", "mode": "bnb-ja", "sourcePath": str(src), "workDir": str(self.root / "work3"),
        }, ensure_ascii=False), encoding="utf-8")
        os.environ["VT_CALIB_ACTIVE_JOB_FILE"] = str(ctx_file)
        data, err = _call("calib_session_open", {
            "sourcePath": str(src), "mode": "bi", "workDir": str(self.root / "work3"),
            "engine": "delegate", "style": "term", "round": 1,
        })
        self.assertFalse(err, data)
        self.assertEqual(data.get("modeSource"), "host", data)
        self.assertEqual(data.get("effectiveMode"), "bnb-ja", data)
        self.assertEqual((data.get("modeConflict") or {}).get("requested"), "bi", data)
        self.assertEqual((data.get("sidecar") or {}).get("applied"), 2, data)

    def test_mode_exec_switch_off_restores_legacy_behavior(self) -> None:
        src = self._write_ref_first_srt()
        self._patch_sidecar()
        os.environ["VT_CALIB_HERMES_MODE_EXEC"] = "0"
        data, err = _call("calib_session_open", {
            "sourcePath": str(src), "mode": "bnb-ja", "workDir": str(self.root / "work4"),
            "engine": "delegate", "style": "term", "round": 1,
        })
        self.assertFalse(err, data)
        self.assertNotIn("sidecar", data)
        sid = data["sessionId"]
        full, _ = _call("calib_full_cues", {"sessionId": sid})
        self.assertEqual(full["cues"][0]["lines"], ["日本語の参考行", "原译一"], full)


if __name__ == "__main__":
    unittest.main()
