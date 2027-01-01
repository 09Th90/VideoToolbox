# -*- coding: utf-8 -*-
"""vt_calib_kb 双库只读提示/预取提供者单测（校准库 + 知识库；无写工具）。

运行（在主仓程序根，使用内置内核运行时）：
  .runtime\\hermes-venv\\Scripts\\python.exe tools\\tests\\test_vt_calib_kb_provider.py
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "vendor" / "hermes-agent"
PLUGIN = ROOT / "hermes-preset" / "vt-calib" / "plugins" / "vt_calib_kb" / "__init__.py"
REAL_KB = ROOT / "subtitle_learned_kb.json"
REAL_DB = ROOT / "kb" / "calib" / "wuthering-waves" / "calib.sqlite"
REAL_WIKI = ROOT / "kb" / "wiki"

if str(VENDOR) not in sys.path:
    sys.path.insert(0, str(VENDOR))


def _load_plugin():
    spec = importlib.util.spec_from_file_location("vt_calib_kb_plugin_under_test", str(PLUGIN))
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


PLUGIN_MOD = _load_plugin()


class ProviderTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.mkdtemp(prefix="vtkb-test-")
        self.tmp = Path(self._tmp)
        self.kb = self.tmp / "subtitle_learned_kb.json"
        shutil.copyfile(REAL_KB, self.kb)
        self.orig = json.loads(self.kb.read_text(encoding="utf-8"))
        self.kb_root = self.tmp / "kb"
        self.db = self.kb_root / "calib" / "wuthering-waves" / "calib.sqlite"
        self.db.parent.mkdir(parents=True, exist_ok=True)
        src = sqlite3.connect(REAL_DB.resolve().as_uri() + "?mode=ro", uri=True)
        dst = sqlite3.connect(str(self.db))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        self.wiki_dir = self.kb_root / "wiki" / "project" / "hermes-calib" / "项目笔记"
        self.wiki_dir.mkdir(parents=True, exist_ok=True)
        self.wiki_md = self.wiki_dir / "环境与工具笔记.md"
        self.wiki_md.write_text(
            "---\n"
            'title: "环境与工具笔记"\n'
            'scope: "project/hermes-calib"\n'
            'category: "项目笔记"\n'
            'aliases: ["项目笔记"]\n'
            'tags: ["环境", "工具"]\n'
            'summary: "项目环境约定、工具怪癖与作业流水线"\n'
            'source_type: "manual"\n'
            "---\n\n"
            "1. 程序根目录（内置内核 vendor\\hermes-agent 与运行时 .runtime）是 vt_calib 字幕校准工程：校准库在 kb\\calib\\<scope>\\calib.sqlite，知识库在 kb\\wiki\\<scope>\\。\n"
            "2. 大工具输出会落盘，读超长 JSON 要分页。\n",
            encoding="utf-8",
        )
        self._old_env = {k: os.environ.get(k) for k in ("VT_CALIB_KB_PATH", "VT_CALIB_KB", "VT_CALIB_KB_DB", "VT_KB_ROOT")}
        os.environ["VT_CALIB_KB_PATH"] = str(self.kb)
        os.environ.pop("VT_CALIB_KB", None)
        os.environ.pop("VT_CALIB_KB_DB", None)
        os.environ["VT_KB_ROOT"] = str(self.kb_root)
        self.provider = PLUGIN_MOD.VtCalibKBProvider()
        self.provider.initialize("sess-test", hermes_home=str(self.tmp / "data" / "hermes-home"))

    def tearDown(self) -> None:
        for key, old in self._old_env.items():
            if old is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old
        shutil.rmtree(self._tmp, ignore_errors=True)

    def db_rows(self) -> list[sqlite3.Row]:
        conn = sqlite3.connect(self.db.resolve().as_uri() + "?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        try:
            return conn.execute("SELECT candidate_key, wrong, right, status, count FROM candidates").fetchall()
        finally:
            conn.close()

    def db_counts(self) -> tuple[int, int]:
        rows = self.db_rows()
        return len(rows), sum(1 for r in rows if r["status"] == "confirmed")


class TestProviderContract(ProviderTestBase):
    def test_identity_and_availability(self):
        self.assertEqual(self.provider.name, "vt_calib_kb")
        self.assertTrue(self.provider.is_available())
        backups = {Path(p).resolve() for p in self.provider.backup_paths()}
        self.assertIn(self.kb.resolve(), backups)
        self.assertIn(self.db.resolve(), backups)
        self.assertIn(self.wiki_md.resolve(), backups)
        self.assertEqual(len(backups), 3)

    def test_unavailable_when_everything_missing(self):
        missing = self.tmp / "empty-dir"
        missing.mkdir()
        os.environ["VT_CALIB_KB_PATH"] = str(missing / "nope.json")
        os.environ["VT_KB_ROOT"] = str(missing / "kb")
        p = PLUGIN_MOD.VtCalibKBProvider()
        p.initialize("s", hermes_home=str(missing / "data" / "hermes-home"))
        self.assertFalse(p.is_available())
        self.assertIn("kb", p.unavailable_reason())
        block = p.system_prompt_block()
        self.assertIn("CALIB LIBRARY MEMORY", block)
        self.assertIn("（空）", block)

    def test_system_prompt_block(self):
        total, confirmed = self.db_counts()
        self.assertGreater(total, 0)
        block = self.provider.system_prompt_block()
        self.assertIn("CALIB LIBRARY MEMORY", block)
        self.assertIn("## 项目笔记", block)
        self.assertIn("程序根目录（内置内核 vendor\\hermes-agent 与运行时 .runtime）是 vt_calib 字幕校准工程", block)
        self.assertIn("## 校准库概览", block)
        self.assertIn("wuthering-waves", block)
        self.assertIn(str(total), block)
        self.assertIn(str(confirmed), block)
        self.assertIn("SQLite", block)
        self.assertIn(str(self.db.resolve()), block)
        self.assertIn("## 知识库概览", block)
        self.assertIn("project/hermes-calib", block)
        self.assertIn("1 篇", block)
        self.assertIn("wiki_search", block)
        self.assertIn("wiki_upsert", block)
        self.assertIn("kb_lookup", block)
        self.assertNotIn("## user", block)

    def test_tool_schemas_empty_and_handle_call_rejects(self):
        self.assertEqual(self.provider.get_tool_schemas(), [])
        r = json.loads(self.provider.handle_tool_call("calib_memory", {"action": "add", "content": "x"}))
        self.assertFalse(r["success"])
        self.assertIn("未知工具", r["error"])
        r2 = json.loads(self.provider.handle_tool_call("anything_else", {}))
        self.assertFalse(r2["success"])
        self.assertIn("wiki_upsert", r2["error"])

    def test_path_resolution_from_hermes_home_without_env(self):
        os.environ.pop("VT_KB_ROOT", None)
        os.environ.pop("VT_CALIB_KB_PATH", None)
        # <repo>/data/hermes-home → <repo>/kb；临时目录里构造同样布局
        root2 = self.tmp / "repo2"
        shutil.copytree(self.kb_root, root2 / "kb")
        shutil.copyfile(self.kb, root2 / "subtitle_learned_kb.json")
        p = PLUGIN_MOD.VtCalibKBProvider()
        p.initialize("s-home", hermes_home=str(root2 / "data" / "hermes-home"))
        self.assertTrue(p.is_available())
        block = p.system_prompt_block()
        self.assertIn("程序根目录（内置内核 vendor\\hermes-agent 与运行时 .runtime）", block)
        self.assertIn(str((root2 / "kb" / "calib" / "wuthering-waves" / "calib.sqlite").resolve()), block)


class TestReadOnlyAndFiles(ProviderTestBase):
    def test_root_json_and_db_never_modified(self):
        before_json = hashlib.sha256(self.kb.read_bytes()).hexdigest()
        before_db = hashlib.sha256(self.db.read_bytes()).hexdigest()
        before_wiki = hashlib.sha256(self.wiki_md.read_bytes()).hexdigest()
        self.provider.system_prompt_block()
        self.provider.prefetch("这里写成了某个错形吗", session_id="s")
        self.provider.get_tool_schemas()
        self.assertEqual(hashlib.sha256(self.kb.read_bytes()).hexdigest(), before_json)
        self.assertEqual(hashlib.sha256(self.db.read_bytes()).hexdigest(), before_db)
        self.assertEqual(hashlib.sha256(self.wiki_md.read_bytes()).hexdigest(), before_wiki)
        self.assertNotIn("memory", self.orig)
        self.assertLess(len(self.kb.read_bytes()), 8192)

    def test_legacy_memory_files_not_created_and_real_absent(self):
        mem_dir = self.tmp / "data" / "hermes-home" / "memories"
        self.provider.system_prompt_block()
        self.provider.prefetch("测试查询文本足够长了", session_id="s")
        self.assertFalse((mem_dir / "MEMORY.md").exists())
        self.assertFalse((mem_dir / "USER.md").exists())
        self.assertFalse((ROOT / "data" / "hermes-home" / "memories" / "MEMORY.md").exists())

    def test_parallel_reads_stable(self):
        errors: list[str] = []
        before_counts = self.db_counts()

        def worker(idx: int) -> None:
            try:
                p = PLUGIN_MOD.VtCalibKBProvider()
                p.initialize(f"s-{idx}", hermes_home=str(self.tmp / "data" / "hermes-home"))
                for _ in range(5):
                    block = p.system_prompt_block()
                    if "CALIB LIBRARY MEMORY" not in block:
                        errors.append("missing marker")
                    p.prefetch("环境与工具笔记 的说明", session_id="s")
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{type(exc).__name__}: {exc}")

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertEqual(self.db_counts(), before_counts)


class TestPrefetch(ProviderTestBase):
    def test_prefetch_confirmed_hit(self):
        # Use a self-contained sentinel row in this test's private DB copy so the
        # assertion is independent of repository KB size or count ranking.
        conn = sqlite3.connect(self.db)
        try:
            conn.execute(
                "INSERT OR REPLACE INTO candidates(candidate_key, wrong, wrong_norm, right, right_norm, mode, status, count, updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                ("bi|Zzx校测专用错形", "Zzx校测专用错形", "zzx校测专用错形", "Zzx校测官方正形", "zzx校测官方正形", "bi", "confirmed", 99, "2027-01-01T00:00:00+08:00"),
            )
            conn.commit()
        finally:
            conn.close()
        wrong, right = "Zzx校测专用错形", "Zzx校测官方正形"
        query = f"字幕里这句写成了「{wrong}」，请校对一下"
        recall = self.provider.prefetch(query, session_id="sess-test")
        self.assertIn("CALIB LIBRARY RECALL", recall)
        self.assertIn(wrong, recall)
        self.assertIn(right, recall)
        st = self.provider.recall_status()
        self.assertIsNotNone(st)
        self.assertIn("校准库", st.provider_label)
        self.assertGreaterEqual(st.count, 1)

    def test_prefetch_wiki_title_or_alias_hit(self):
        recall = self.provider.prefetch("开工前先看看 环境与工具笔记 里的约定", session_id="sess-test")
        self.assertIn("WIKI RECALL", recall)
        self.assertIn("环境与工具笔记", recall)
        self.assertIn("project/hermes-calib/项目笔记/环境与工具笔记", recall)
        self.assertIn("项目环境约定", recall)
        st = self.provider.recall_status()
        self.assertIsNotNone(st)
        self.assertGreaterEqual(st.count, 1)

    def test_prefetch_miss_short_and_slash_commands(self):
        self.assertEqual(self.provider.prefetch("hello world", session_id="s"), "")
        self.assertIsNone(self.provider.recall_status())
        self.assertEqual(self.provider.prefetch("/help 环境与工具笔记", session_id="s"), "")
        self.assertIsNone(self.provider.recall_status())
        self.assertEqual(self.provider.prefetch("完全无关的一句长查询文本", session_id="s"), "")
        self.assertIsNone(self.provider.recall_status())

    def test_prefetch_ignores_candidate_entries(self):
        rows = self.db_rows()
        cand = next((r for r in rows if r["status"] != "confirmed" and len(str(r["wrong"] or "")) >= 3), None)
        if not cand:
            self.skipTest("无 candidate 词条例")
        query = f"这里出现 {cand['wrong']} 这个词"
        recall = self.provider.prefetch(query, session_id="s")
        self.assertNotIn(f"「{cand['wrong']}」→「{cand['right']}」", recall)
        self.assertNotIn("CALIB LIBRARY RECALL", recall)

    def test_legacy_json_candidates_are_not_used(self):
        legacy_dir = self.tmp / "legacy_only"
        legacy_dir.mkdir()
        legacy = legacy_dir / "legacy_kb.json"
        legacy.write_text(json.dumps({
            "version": 1,
            "candidates": {
                "bi|旧格式错形": {"wrong": "旧格式错形", "right": "旧格式官方名", "mode": "bi", "count": 5, "status": "confirmed"}
            },
        }, ensure_ascii=False, indent=1), encoding="utf-8")
        os.environ["VT_CALIB_KB_PATH"] = str(legacy)
        os.environ["VT_KB_ROOT"] = str(legacy_dir / "no-kb")
        p = PLUGIN_MOD.VtCalibKBProvider()
        p.initialize("s-legacy", hermes_home=str(legacy_dir / "data" / "hermes-home"))
        recall = p.prefetch("这句字幕写成了旧格式错形请校对", session_id="s")
        self.assertNotIn("旧格式官方名", recall)
        block = p.system_prompt_block()
        self.assertIn("暂无校准库 scope", block)
        self.assertIn("暂无知识库页面", block)


if __name__ == "__main__":
    unittest.main(verbosity=2)
