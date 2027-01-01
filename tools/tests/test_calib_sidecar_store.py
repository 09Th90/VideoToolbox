# -*- coding: utf-8 -*-
"""calib_sidecar_store 单测：单行/双行/三列 worksheet 解析存储、SHA 幂等、替换与查询。"""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
PY_DIR = ROOT / "tools" / "python"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))

import calib_sidecar_store as sstore  # noqa: E402


class TestSidecarStore(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-sidecar-test-")
        self.root = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_upsert_idempotent_and_search(self) -> None:
        rows = [
            {"cue_index": 1, "text": "终末地的音乐听了吗？", "source_text": "", "text_kind": "single", "cols": ["终末地的音乐听了吗？"]},
            {"cue_index": 2, "text": "啊。啊。\nA.", "source_text": "", "text_kind": "dual-line", "cols": ["啊。啊。\nA."]},
            {"cue_index": 111, "text": "但后来，随着游戏在这一年里", "source_text": "但从终末地上线第一天起，后来", "text_kind": "old-new", "cols": ["a", "b"]},
        ]
        r1 = sstore.upsert_sidecar_file(
            "endfield", file="demo_endfield.tsv", rows=rows, sha256="abc123", root=self.root,
            mode="endo-bi", title="测试", declared_cues=3, first_cue=1, last_cue=111,
        )
        self.assertEqual(r1["action"], "upserted")
        r2 = sstore.upsert_sidecar_file(
            "endfield", file="demo_endfield.tsv", rows=rows, sha256="abc123", root=self.root,
            mode="endo-bi", title="测试",
        )
        self.assertEqual(r2["action"], "skipped_same_hash")

        st = sstore.stats(self.root)
        self.assertEqual(st["fileCount"], 1)
        self.assertEqual(st["rowCount"], 3)
        self.assertEqual(sstore.verify_errors(self.root), [])

        by_cue = sstore.search_sidecars("", file="demo_endfield", cue_indexes=[2], root=self.root)
        self.assertEqual(len(by_cue), 1)
        self.assertEqual(by_cue[0]["text"], "啊。啊。\nA.")
        self.assertEqual(by_cue[0]["scope"], "endfield")

        by_text = sstore.search_sidecars("第一年", scope="endfield", root=self.root)
        self.assertEqual(len(by_text), 0)
        by_src = sstore.search_sidecars("上线第一天", scope="endfield", root=self.root)
        self.assertEqual(len(by_src), 1)
        self.assertEqual(by_src[0]["cueIndex"], 111)
        self.assertEqual(by_src[0]["text"], "但后来，随着游戏在这一年里")

        # Same filename in another scope is isolated by scope DB.
        ak_row = [{"cue_index": 1, "text": "罗德岛干员报到"}]
        r3 = sstore.upsert_sidecar_file(
            "arknights", file="demo_ak.tsv", rows=ak_row, sha256="def456", root=self.root,
        )
        self.assertEqual(r3["action"], "upserted")
        scoped = sstore.search_sidecars("终末地", scope="arknights", root=self.root)
        self.assertEqual(scoped, [])
        self.assertEqual(sstore.verify_errors(self.root), [])

    def test_update_changed_hash_replaces_rows_atomically(self) -> None:
        sstore.upsert_sidecar_file(
            "pgr", file="p.tsv", rows=[{"cue_index": i, "text": f"旧{i}"} for i in range(1, 6)],
            sha256="h1", root=self.root,
        )
        r = sstore.upsert_sidecar_file(
            "pgr", file="p.tsv", rows=[{"cue_index": 2, "text": "新2"}], sha256="h2", root=self.root,
        )
        self.assertEqual(r["rows"], 1)
        self.assertEqual(sstore.stats(self.root)["rowCount"], 1)
        self.assertEqual(sstore.verify_errors(self.root), [])
        rows = sstore.search_sidecars("", file="p.tsv", cue_indexes=[1, 2], root=self.root)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["text"], "新2")


if __name__ == "__main__":
    unittest.main()
