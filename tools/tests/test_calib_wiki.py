# -*- coding: utf-8 -*-
"""calib_wiki 单测（stdlib-only；不依赖 PyYAML）。

覆盖：front matter 往返、slug 清洗/冲突、upsert 新建/追加/replace/别名合并/来源字段/contributors、
search（CJK/别名/标签/摘要权重）、get/list/delete、索引重建与 stale 检测、scope 校验防穿越、
手工新建 .md 后 reindex 收录、2 子进程并发写不同页均保留且索引含 2 页。

运行：
  G:\\hermes-calib-test\\.runtime\\hermes-venv\\Scripts\\python.exe tools\\tests\\test_calib_wiki.py
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"

ROOT = Path(__file__).resolve().parents[2]
PY_DIR = ROOT / "tools" / "python"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))

import calib_library as lib  # noqa: E402
import calib_wiki as wiki  # noqa: E402


class WikiTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="vt-wiki-test-"))
        (self.root / "kb" / "wiki").mkdir(parents=True, exist_ok=True)
        (self.root / "subtitle_learned_kb.json").write_text(
            json.dumps({"version": 1, "storage": {"libraryRoot": "kb", "wikiRoot": "kb/wiki"}, "candidates": {}}, ensure_ascii=False),
            encoding="utf-8",
        )
        os.environ.pop("VT_KB_ROOT", None)

    def tearDown(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)

    def add(self, title: str, content: str, **kw) -> dict:
        kw.setdefault("mode", "bi") if not kw.get("scope") else None
        return wiki.upsert_page(self.root, title=title, content=content, **kw)


class TestFrontMatterAndSlug(WikiTestBase):
    def test_front_matter_roundtrip_lists_and_quotes(self):
        page = {
            "title": '守岸人 "档案": 测试', "scope": "wuthering-waves", "category": "角色",
            "aliases": ["Shorekeeper", "守岸"], "tags": ["角色", "共鸣者"],
            "summary": "一句话: 说明", "source_type": "manual",
            "source_urls": ["https://example.test/wiki?a=1&b=2"], "contributors": ["manual", "model"],
            "created_at": "2026-12-31T00:00:00+08:00", "updated_at": "2026-12-31T01:02:03+08:00",
            "content": "第一段\n\n- 列表项 1\n- 列表项 2",
        }
        text = wiki.render_page_text(page)
        meta, body = wiki.parse_page_text(text)
        self.assertEqual(meta["title"], page["title"])
        self.assertEqual(meta["aliases"], page["aliases"])
        self.assertEqual(meta["tags"], page["tags"])
        self.assertEqual(meta["source_urls"], page["source_urls"])
        self.assertEqual(meta["contributors"], page["contributors"])
        self.assertEqual(meta["summary"], page["summary"])
        self.assertEqual(body, page["content"])
        # 手写 YAML 风格（非 JSON 引号）也能解析
        meta2, body2 = wiki.parse_page_text("---\ntitle: 手写页\naliases: [甲, 乙]\ntags:\n  - 标签一\n---\n正文\n")
        self.assertEqual(meta2["title"], "手写页")
        self.assertEqual(body2, "正文")

    def test_sanitize_slug_illegal_chars_and_reserved_names(self):
        self.assertEqual(wiki.sanitize_slug('a/b\\c:d*e?f"g<h>i|j'), "a b c d e f g h i j")
        self.assertEqual(wiki.sanitize_slug("  ..  "), "untitled")
        self.assertEqual(wiki.sanitize_slug("CON"), "_CON")
        self.assertEqual(len(wiki.sanitize_slug("长" * 100)), 60)
        self.assertTrue(wiki.sanitize_slug("守岸人 档案").startswith("守岸人"))

    def test_slug_collision_gets_numeric_suffix(self):
        # 同标题会被 upsert 识别为已有页；不同标题但清洗后同 slug 才会加后缀
        self.add("A:B", "内容一", mode="bi", source_type="model")
        res = self.add("A?B", "内容二", mode="bi", source_type="model")
        self.assertEqual(res["action"], "created")
        self.assertTrue(res["path"].endswith("A B-2.md"), res["path"])
        pages = wiki.list_pages(self.root, mode="bi")["pages"]
        self.assertEqual(len(pages), 2)


class TestUpsertSemantics(WikiTestBase):
    def test_create_then_append_preserves_manual_and_unions_fields(self):
        r1 = self.add(
            "守岸人", "手写正文 v1", mode="bi", category="角色", summary="手写摘要",
            aliases=["Shorekeeper"], tags=["角色"], source_urls=["https://manual.test/a"],
            source_type="manual",
        )
        self.assertEqual(r1["action"], "created")
        self.assertEqual(r1["sourceType"], "manual")
        self.assertTrue(r1["indexed"])
        path = Path(r1["path"])
        self.assertTrue(path.is_file())
        self.assertIn("守岸人.md", path.name)

        r2 = wiki.upsert_page(
            self.root, title="守岸人", content="模型补充的一条设定", mode="bi",
            aliases=["守岸"], tags=["共鸣者"], source_url="https://wiki.test/shorekeeper",
            source_type="model", summary="新摘要",
        )
        self.assertEqual(r2["action"], "updated")
        self.assertEqual(r2["sourceType"], "manual")  # 已有 manual 页被模型追加：保留 manual
        page = wiki.get_page(self.root, page_id=r2["pageId"])
        self.assertIsNotNone(page)
        self.assertIn("手写正文 v1", page["content"])
        self.assertIn("<!-- updated ", page["content"])
        self.assertIn("模型补充的一条设定", page["content"])
        self.assertTrue(page["content"].index("手写正文 v1") < page["content"].index("模型补充的一条设定"))
        self.assertEqual(set(page["aliases"]), {"Shorekeeper", "守岸"})
        self.assertEqual(set(page["tags"]), {"角色", "共鸣者"})
        self.assertEqual(page["source_urls"], ["https://manual.test/a", "https://wiki.test/shorekeeper"])
        self.assertEqual(page["contributors"], ["manual", "model"])
        self.assertEqual(page["summary"], "新摘要")
        self.assertEqual(page["created_at"], r1["updatedAt"])
        self.assertEqual(page["source_type"], "manual")

    def test_replace_true_overwrites_content_and_keeps_manual(self):
        r1 = self.add("术语页", "旧正文", mode="endo-bi", source_type="manual")
        r2 = wiki.upsert_page(
            self.root, title="术语页", content="全新正文", mode="endo-bi",
            source_type="model", replace=True,
        )
        self.assertEqual(r2["action"], "updated")
        page = wiki.get_page(self.root, page_id=r2["pageId"])
        self.assertEqual(page["content"], "全新正文")
        self.assertNotIn("旧正文", page["content"])
        self.assertEqual(page["source_type"], "manual")

    def test_model_created_page_source_type_and_model_append_stays_model(self):
        r1 = self.add("简介", "模型首写", mode="ak-ja", source_type="model", source_url="https://wiki.test/ark")
        self.assertEqual(r1["sourceType"], "model")
        page = wiki.get_page(self.root, page_id=r1["pageId"])
        self.assertEqual(page["source_type"], "model")
        self.assertEqual(page["source_urls"], ["https://wiki.test/ark"])
        self.assertEqual(page["contributors"], ["model"])
        r2 = self.add("简介", "模型再写", mode="ak-ja", source_type="model")
        page2 = wiki.get_page(self.root, page_id=r2["pageId"])
        self.assertEqual(page2["source_type"], "model")
        self.assertEqual(page2["contributors"], ["model"])
        self.assertIn("模型首写", page2["content"])
        self.assertIn("模型再写", page2["content"])

    def test_upsert_by_alias_updates_same_page(self):
        r1 = self.add("阿漂", "其一", mode="bi", aliases=["漂泊者"], source_type="manual")
        r2 = self.add("漂泊者", "其二", mode="bi", source_type="model")
        self.assertEqual(r2["action"], "updated")
        self.assertEqual(r2["pageId"], r1["pageId"])
        self.assertEqual(wiki.list_pages(self.root, mode="bi")["total"], 1)

    def test_create_requires_content_and_scope_validation(self):
        with self.assertRaises(wiki.WikiError):
            wiki.upsert_page(self.root, title="空页", content="   ", mode="bi")
        with self.assertRaises(wiki.WikiError):
            wiki.upsert_page(self.root, title="无范围", content="x")
        with self.assertRaises(ValueError):
            wiki.upsert_page(self.root, title="穿越", content="x", scope="../evil")
        with self.assertRaises(ValueError):
            wiki.upsert_page(self.root, title="穿越", content="x", scope="Bad Scope")


class TestSearchGetListDelete(WikiTestBase):
    def setUp(self) -> None:
        super().setUp()
        self.add(
            "守岸人", "黑海岸的共鸣者，武器是音感仪。", mode="bi", category="角色",
            summary="守岸人角色简介", aliases=["Shorekeeper"], tags=["黑海岸"], source_type="manual",
        )
        self.add(
            "声骸系统", "声骸可以装备在角色身上提供属性。", mode="bi", category="机制",
            summary="声骸与装备", tags=["装备", "系统"], source_type="model",
        )
        self.add("终末地协议", "终末地工业的协议内容。", mode="endo-bi", category="世界观", tags=["协议"], source_type="manual")

    def test_search_cjk_title_alias_tag_summary_and_weight(self):
        r = wiki.search_pages("守岸人", self.root, mode="bi")
        self.assertGreaterEqual(r["total"], 1)
        top = r["matches"][0]
        self.assertEqual(top["title"], "守岸人")
        self.assertEqual(top["category"], "角色")
        self.assertEqual(top["sourceType"], "manual")
        self.assertIn("summary", top)
        # 别名命中
        r_alias = wiki.search_pages("Shorekeeper", self.root, mode="bi")
        self.assertEqual(r_alias["matches"][0]["title"], "守岸人")
        # 标签命中
        r_tag = wiki.search_pages("黑海岸", self.root, mode="bi")
        self.assertEqual(r_tag["matches"][0]["title"], "守岸人")
        # 摘要命中权重高于正文命中（同 query "声骸" 同时命中标题/摘要）
        r_sum = wiki.search_pages("声骸", self.root, mode="bi")
        self.assertEqual(r_sum["matches"][0]["title"], "声骸系统")
        # 标题命中排在正文命中前
        r_body = wiki.search_pages("共鸣者", self.root, mode="bi")
        self.assertEqual(r_body["matches"][0]["title"], "守岸人")
        # mode 限定 scope：endo-bi 搜不到鸣潮页
        r_endo = wiki.search_pages("守岸人", self.root, mode="endo-bi")
        self.assertEqual(r_endo["total"], 0)
        r_endo2 = wiki.search_pages("协议", self.root, mode="endo-bi")
        self.assertEqual(r_endo2["matches"][0]["title"], "终末地协议")
        # 跨 scope 全搜
        r_all = wiki.search_pages("协议", self.root)
        self.assertEqual(r_all["matches"][0]["title"], "终末地协议")

    def test_get_by_page_id_title_and_missing(self):
        page = wiki.get_page(self.root, title="守岸人", mode="bi")
        self.assertEqual(page["pageId"], "wuthering-waves/角色/守岸人")
        by_alias = wiki.get_page(self.root, title="Shorekeeper", mode="bi")
        self.assertEqual(by_alias["pageId"], page["pageId"])
        by_id = wiki.get_page(self.root, page_id=page["pageId"])
        self.assertEqual(by_id["title"], "守岸人")
        self.assertIsNone(wiki.get_page(self.root, title="不存在", mode="bi"))
        self.assertIsNone(wiki.get_page(self.root, page_id="wuthering-waves/../../evil"))

    def test_list_filters_and_delete(self):
        all_pages = wiki.list_pages(self.root)
        self.assertEqual(all_pages["total"], 3)
        self.assertEqual(len(all_pages["pages"]), 3)
        bi = wiki.list_pages(self.root, mode="bi")
        self.assertEqual(bi["total"], 2)
        mech = wiki.list_pages(self.root, mode="bi", category="机制")
        self.assertEqual(mech["total"], 1)
        self.assertEqual(mech["pages"][0]["title"], "声骸系统")
        page = wiki.get_page(self.root, title="声骸系统", mode="bi")
        d = wiki.delete_page(self.root, page_id=page["pageId"])
        self.assertTrue(d["ok"])
        self.assertEqual(d["indexPages"], 1)
        self.assertIsNone(wiki.get_page(self.root, page_id=page["pageId"]))
        self.assertFalse(Path(page["path"]).exists())
        d2 = wiki.delete_page(self.root, page_id=page["pageId"])
        self.assertFalse(d2["ok"])
        self.assertEqual(wiki.list_pages(self.root, mode="bi")["total"], 1)


class TestIndexMaintenanceAndSafety(WikiTestBase):
    def test_manual_markdown_then_stale_then_reindex(self):
        r = self.add("索引页", "初始正文", mode="bi", summary="初始摘要", source_type="manual")
        self.assertTrue(wiki.verify_scope_index("wuthering-waves", self.root)["ok"])
        # 手工新建一个 .md（不走 upsert）
        scope_dir = lib.wiki_scope_dir("wuthering-waves", self.root)
        manual = scope_dir / "角色" / "手写词条.md"
        manual.parent.mkdir(parents=True, exist_ok=True)
        manual.write_text(
            "---\ntitle: 手写词条\ncategory: 角色\naliases: [手写别名]\ntags: [手写]\n"
            "source_type: manual\nsource_urls: [https://manual.test/x]\n---\n\n手写正文内容\n",
            encoding="utf-8",
        )
        v = wiki.verify_scope_index("wuthering-waves", self.root)
        self.assertFalse(v["ok"])
        self.assertTrue(any("过期" in e or "不一致" in e or "缺失" in e for e in v["errors"]), v)
        rebuilt = wiki.rebuild_index("wuthering-waves", self.root)
        self.assertEqual(rebuilt["pages"], 2)
        self.assertTrue(wiki.verify_scope_index("wuthering-waves", self.root)["ok"])
        found = wiki.get_page(self.root, title="手写别名", mode="bi")
        self.assertEqual(found["title"], "手写词条")
        self.assertEqual(found["source_urls"], ["https://manual.test/x"])
        # 搜索会按需自动 ensure_index（新增第二篇手工页后无需手动 reindex）
        manual2 = scope_dir / "机制" / "自动索引.md"
        manual2.parent.mkdir(parents=True, exist_ok=True)
        manual2.write_text("---\ntitle: 自动索引\n---\n\n自动重建命中内容\n", encoding="utf-8")
        res = wiki.search_pages("自动重建", self.root, mode="bi")
        self.assertEqual(res["matches"][0]["title"], "自动索引")
        self.assertEqual(len(wiki.list_pages(self.root, mode="bi")["pages"]), 3)

    def test_index_meta_and_sqlite_schema(self):
        self.add("元数据页", "正文", mode="bi", source_type="model")
        idx = lib.wiki_index_path("wuthering-waves", self.root)
        self.assertTrue(idx.is_file())
        conn = sqlite3.connect(str(idx))
        try:
            meta = {k: v for k, v in conn.execute("SELECT key, value FROM meta").fetchall()}
            rows = conn.execute("SELECT page_id, title, content_hash, source_type FROM pages").fetchall()
            journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(meta["schema_version"], "1")
        self.assertEqual(meta["scope"], "wuthering-waves")
        self.assertEqual(meta["page_count"], "1")
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][1], "元数据页")
        self.assertEqual(rows[0][3], "model")
        self.assertEqual(str(journal).lower(), "wal")

    def test_traversal_page_id_rejected(self):
        self.add("正常页", "正文", mode="bi")
        for bad in ("wuthering-waves/../evil", "wuthering-waves/../../x", "other/角色/正常页"):
            with self.assertRaises(wiki.WikiError):
                wiki._resolve_page_path("wuthering-waves", bad, self.root)
        with self.assertRaises(ValueError):
            wiki.list_pages(self.root, scope="../../etc")
        self.assertTrue(wiki.delete_page(self.root, page_id="wuthering-waves/../../evil")["ok"] is False)

    def test_match_pages_for_text_title_alias_tag_and_limit(self):
        self.add("守岸人", "正文", mode="bi", aliases=["Shorekeeper"], tags=["黑海岸"], summary="守岸人摘要")
        self.add("声骸系统", "正文", mode="bi", tags=["声骸", "装备"], summary="声骸摘要")
        self.add("折枝", "正文", mode="bi", summary="折枝摘要")
        hits = wiki.match_pages_for_text("今天抽到了 Shorekeeper，声骸也毕业了", self.root, mode="bi", limit=2)
        self.assertEqual(len(hits), 2)
        titles = {h["title"] for h in hits}
        self.assertEqual(titles, {"守岸人", "声骸系统"})
        self.assertTrue(all("summary" in h and "pageId" in h for h in hits))
        self.assertEqual(wiki.match_pages_for_text("没有命中任何页", self.root, mode="bi"), [])
        self.assertEqual(wiki.match_pages_for_text("守岸人", self.root, mode="endo-bi"), [])

    def test_project_notes_budget_and_first_line(self):
        self.add("页A", "第一行内容" + "甲" * 300, scope="project/hermes-calib", category="项目笔记", source_type="manual")
        self.add("页B", "乙" * 1200, scope="project/hermes-calib", category="项目笔记", source_type="manual")
        self.add("页C", "丙" * 1500, scope="project/hermes-calib", category="项目笔记", source_type="manual")
        notes = wiki.project_notes(self.root, max_chars=500)
        self.assertTrue(notes["truncated"])
        self.assertLessEqual(len(notes["text"]), 520)
        self.assertEqual(notes["pages"], 3)
        self.assertEqual(wiki.first_page_line(self.root), "第一行内容" + "甲" * 300)

    def test_no_pyyaml_dependency(self):
        src = (PY_DIR / "calib_wiki.py").read_text(encoding="utf-8")
        self.assertNotIn("import yaml", src)
        self.assertNotIn("from yaml", src)
        self.assertIn("json", src)

    def test_two_processes_concurrent_writes_both_pages_retained(self):
        worker = self.root / "wiki_worker.py"
        worker.write_text(
            "import sys\n"
            f"sys.path.insert(0, {str(PY_DIR)!r})\n"
            "sys.dont_write_bytecode = True\n"
            "import calib_wiki as wiki\n"
            "root, tag = sys.argv[1], sys.argv[2]\n"
            "wiki.upsert_page(root, title=f'并发页-{tag}', content=f'{tag} 的内容', mode='bi', source_type='model')\n"
            "print('OK', tag)\n",
            encoding="utf-8",
        )
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"}
        procs = [
            subprocess.Popen([sys.executable, str(worker), str(self.root), tag], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
            for tag in ("A", "B")
        ]
        outs = [p.communicate(timeout=120) for p in procs]
        for p, (out, err) in zip(procs, outs):
            self.assertEqual(p.returncode, 0, msg=f"stderr={err[:800]}")
            self.assertIn("OK", out)
        listing = wiki.list_pages(self.root, mode="bi")
        titles = {p["title"] for p in listing["pages"]}
        self.assertEqual(titles, {"并发页-A", "并发页-B"})
        self.assertEqual(listing["total"], 2)
        self.assertTrue(wiki.verify_scope_index("wuthering-waves", self.root)["ok"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
