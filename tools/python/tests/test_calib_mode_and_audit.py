"""回归测试：DETECT= 模式键污染、kb_lookup 精确匹配/批量预扫与 anchor_gap 漏校审计。

全部使用临时目录与临时 KB 环境变量，不触碰仓库真实 learned KB、不触碰在线 workDir。
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parents[1]
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import calib_engine_adapter as adapter  # noqa: E402
import calib_mcp_server as mcp  # noqa: E402


def _call(name: str, args: dict) -> tuple[dict, bool]:
    res = mcp.call_tool(name, args)
    data = res.get("structuredContent", {}).get("data", {})
    return data, bool(res.get("isError"))


def _bilingual_srt(rows: list[tuple[str, str]]) -> str:
    blocks = []
    for i, (zh, ref) in enumerate(rows, 1):
        blocks.append(f"{i}\n00:00:{i:02d},000 --> 00:00:{i:02d},800\n{zh}\n{ref}")
    return "\n\n".join(blocks) + "\n"


class TestModeAndEntityLookup(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-mode-kb-test-")
        self.root = Path(self.tmp.name)
        self._env_saved = {
            k: os.environ.get(k)
            for k in ("VT_CALIB_KB", "VT_LEARNED_KB", "VT_CALIB_KB_DB", "VT_KB_ROOT", "VT_DATA_ROOT", "VT_PYTHON_ROOT", "VT_CALIB_DATA_DIR")
        }
        self.kb1 = self.root / "kb1.json"
        self.kb2 = self.root / "kb2.json"
        empty_root = self.root / "empty_root"
        empty_data = self.root / "empty_data"
        empty_root.mkdir()
        empty_data.mkdir()
        # 隔离仓库真实 SQLite 校准库与知识库：单测只用临时 JSON KB
        os.environ.pop("VT_CALIB_KB_DB", None)
        os.environ.pop("VT_KB_ROOT", None)
        os.environ.pop("VT_DATA_ROOT", None)
        os.environ["VT_CALIB_KB"] = str(self.kb1)
        os.environ["VT_LEARNED_KB"] = str(self.kb2)
        os.environ["VT_PYTHON_ROOT"] = str(empty_root)
        os.environ["VT_CALIB_DATA_DIR"] = str(empty_data)
        self._write_kb(self.kb1, [])
        self._write_kb(self.kb2, [])

    def tearDown(self) -> None:
        mcp.SESSIONS.clear()
        for key, value in self._env_saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    @staticmethod
    def _write_kb(path: Path, entries: list[dict]) -> None:
        path.write_text(json.dumps({"entries": entries}, ensure_ascii=False), encoding="utf-8")

    def test_mode_key_normalization(self) -> None:
        cases = {
            "DETECT=bi": "bi",
            "DETECT=ak": "ak",
            "DETECT=pgr-en": "pgr-en",
            "--mode ak-ja": "ak-ja",
            "--bi": "bi",
            "mode wuwa-bi": "bi",
            "wuwa-bi": "bi",
            "wuwa40ko": "wuwa-40ko",
            "arknights": "ak",
            "pgren": "pgr-en",
            "": "bi",
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(adapter.mode_key_of(raw), expected)

    def test_kb_mode_scope_restored_for_dirty_mode(self) -> None:
        adapter.engine()
        from calib_core.kb import kb_mode_scope  # noqa: PLC0415

        clean = kb_mode_scope("bi")
        dirty = kb_mode_scope(adapter.mode_key_of("DETECT=bi"))
        self.assertEqual(len(dirty["ctx"]), len(clean["ctx"]))
        self.assertGreater(len(dirty["ctx"]), 1700)
        self.assertEqual(len(dirty["terms"]), len(clean["terms"]))
        self.assertTrue(dirty["layers"])

    def test_kb_lookup_and_glossary_exact_mode_and_fields(self) -> None:
        self._write_kb(self.kb1, [
            {"wrong": "枯萎的波浪", "right": "鸣潮", "mode": "bi", "status": "confirmed", "count": 3},
            {"wrong": "ARK某错形", "right": "ARK官中", "mode": "ak-ja", "status": "confirmed", "count": 5},
            # 来源文件名里含 Wuthering Waves，但 wrong/right 与查询无关：
            {"wrong": "爱过", "right": "太喜欢", "mode": "bi", "status": "confirmed", "count": 3,
             "files": {"How is Lily's Theme (Wuthering Waves).zh.srt": {"n": 1}}},
        ])
        # kb2 放一个精确命中，验证不会在 kb1 非空时提前 return 丢掉后续文件更精确的结果。
        self._write_kb(self.kb2, [
            {"wrong": "Wuthering Waves", "right": "鸣潮", "mode": "bi", "status": "confirmed", "count": 10},
        ])
        mcp._KB_CACHE.clear()
        mcp._KB_PAYLOAD_CACHE.clear()

        gloss_dirty = mcp.kb_glossary(["枯萎的波浪"], "DETECT=bi")
        self.assertTrue(any(t["wrong"] == "枯萎的波浪" for t in gloss_dirty["terms"]), gloss_dirty)
        # ak 不得子串误吃 ak-ja
        gloss_ak = mcp.kb_glossary(["ARK某错形"], "ak")
        self.assertFalse(any(t["wrong"] == "ARK某错形" for t in gloss_ak["terms"]), gloss_ak)

        unrelated = mcp.kb_lookup("完全不存在的查询词xyz", "DETECT=bi", 5)
        self.assertEqual(unrelated["matches"], [], unrelated)
        # mode 字段里有 bi 也不能让无关 entry 命中（旧 bug: or mode in text）
        by_mode_only = mcp.kb_lookup("不存在的词", "bi", 5)
        self.assertEqual(by_mode_only["matches"], [], by_mode_only)

        w = mcp.kb_lookup("Wuthering Waves", "DETECT=bi", 5)
        self.assertTrue(any(m.get("wrong") == "Wuthering Waves" and m.get("right") == "鸣潮" for m in w["matches"]), w)
        self.assertFalse(any(m.get("wrong") == "爱过" for m in w["matches"]), w)

    def test_entity_matches_exact_fields_and_no_substring_trap(self) -> None:
        data, err = _call("kb_lookup", {"query": "Wuthering Waves", "mode": "DETECT=bi", "limit": 5})
        self.assertFalse(err, data)
        em = data.get("entityMatches") or []
        canons = [e.get("canonical") for e in em]
        self.assertIn("鸣潮", canons, data)
        self.assertNotIn("燕云十六声", canons, em)
        wuwa = next(e for e in em if e.get("canonical") == "鸣潮")
        self.assertEqual(wuwa.get("en"), "Wuthering Waves")

        # Ru 不能子串命中 Rustbound（权威实体结果里不应出现 Rustbound）
        ru, _ = _call("kb_lookup", {"query": "Ru", "mode": "bi", "limit": 20})
        ru_canons = [e.get("canonical") for e in (ru.get("entityMatches") or [])]
        self.assertNotIn("Rustbound", ru_canons, ru_canons)

        corey, _ = _call("kb_lookup", {"query": "科里", "mode": "bi", "limit": 5})
        corey_em = [e for e in (corey.get("entityMatches") or []) if e.get("canonical") == "Corey"]
        self.assertTrue(corey_em, corey)
        self.assertIn("科里", corey_em[0].get("variants") or [])

        # 纯中文机翻错形变体必须精确命中「鸣潮」
        for wrong in ("咆哮波浪", "咆哮之波"):
            hit, err2 = _call("kb_lookup", {"query": wrong, "mode": "DETECT=bi", "limit": 5})
            self.assertFalse(err2, hit)
            canons2 = [e.get("canonical") for e in (hit.get("entityMatches") or [])]
            self.assertIn("鸣潮", canons2, f"{wrong} 未命中鸣潮：{hit}")

    def test_kb_lookup_batch_and_refs_prescan(self) -> None:
        refs = [
            {"cueIndex": 2, "ref": "a certain Wuthering Waves character. In"},
            {"cueIndex": 19, "ref": "through Wuthering Waves, so if there's"},
        ]
        data, err = _call("kb_lookup", {
            "query": "Wuthering Waves",
            "queries": ["Wuthering Waves", "咆哮波浪", "科里"],
            "refs": refs,
            "prescanLimit": 80,
            "mode": "DETECT=bi",
            "limit": 5,
        })
        self.assertFalse(err, data)
        batch = data.get("batchResults") or []
        self.assertEqual(len(batch), 3, data)
        for idx in (0, 1):
            self.assertTrue(any(e.get("canonical") == "鸣潮" for e in (batch[idx].get("entityMatches") or [])), batch[idx])
        prescan = data.get("prescanMatches") or []
        wuwa = [p for p in prescan if p.get("canonical") == "鸣潮"]
        self.assertTrue(wuwa, f"prescan 未命中鸣潮：{len(prescan)} 项")
        self.assertEqual(sorted(wuwa[0].get("cueIndexes") or []), [2, 19])

    def test_old_dirty_mode_session_reopen_has_no_session_mismatch(self) -> None:
        src = self.root / "dirty.srt"
        work = self.root / "work_dirty"
        src.write_text(_bilingual_srt([
            ("某个《咆哮波浪》角色。在", "a certain Wuthering Waves character. In"),
            ("我们回今州吧", "Let us return to Jinzhou"),
        ]), encoding="utf-8")
        args = {
            "sourcePath": str(src), "mode": "DETECT=bi", "workDir": str(work),
            "engine": "delegate", "style": "term", "round": 1,
        }
        first, err = _call("calib_session_open", args)
        self.assertFalse(err, first)
        self.assertEqual(first["mode"], "DETECT=bi")
        self.assertTrue(first.get("rulesStats"), first)
        mcp.SESSIONS.clear()  # 模拟进程重启后的内存清空（账本仍在临时磁盘上）

        second, err2 = _call("calib_session_open", args)
        self.assertFalse(err2, second)  # 若账本 mode 身份被改动会在这里报 SESSION_MISMATCH
        self.assertEqual(second["mode"], "DETECT=bi")
        planned, perr = _call("calib_plan", {"sessionId": second["sessionId"], "maxCues": 5, "maxChars": 5000, "reuse": True})
        self.assertFalse(perr, planned)
        chunk_id = planned["chunks"][0]["chunkId"]
        ctx, cerr = _call("calib_chunk_context", {"sessionId": second["sessionId"], "chunkId": chunk_id})
        self.assertFalse(cerr, ctx)
        self.assertTrue(ctx.get("validationToken"))

    def test_audit_anchor_gap_pure_and_via_mcp(self) -> None:
        rows = [
            ("某个《咆哮波浪》角色。在", "a certain Wuthering Waves character. In"),
            ("《咆哮波浪》，所以如果有的话", "through Wuthering Waves, so if there's"),
            ("今州的鸣潮日常", "Jinzhou daily in Wuthering Waves"),  # 已有鸣潮 → 不报
            ("为你准备的《Silent Heartbeat》。", "A Silent Heartbeat for You"),
            ("哦，Rustbound。", "oh Rustbound"),
            ("反正要听。我是Corey。", "I'm Corey."),
        ]
        src = self.root / "audit.srt"
        src.write_text(_bilingual_srt(rows), encoding="utf-8")
        parsed = adapter.parse(src)
        cues = parsed["cues"]
        f_dirty = adapter.audit_anchor_gap(cues, {}, "DETECT=bi")
        f_clean = adapter.audit_anchor_gap(cues, {}, "bi")
        self.assertEqual(f_dirty, f_clean)
        nums = {f["nums"][0] for f in f_dirty}
        self.assertEqual(nums, {1, 2}, f_dirty)
        details = "\n".join(f["detail"] for f in f_dirty)
        self.assertIn("鸣潮", details)
        self.assertNotIn("Silent Street", details)
        self.assertTrue(all(f["kind"] == "term_missed" for f in f_dirty))

        opened, err = _call("calib_session_open", {
            "sourcePath": str(src), "mode": "DETECT=bi", "workDir": str(self.root / "work_audit"),
            "engine": "delegate", "style": "term", "round": 2,
        })
        self.assertFalse(err, opened)
        audit, aerr = _call("calib_audit", {"sessionId": opened["sessionId"], "checks": ["anchor_gap"]})
        self.assertFalse(aerr, audit)
        anums = {n for f in audit.get("findings", []) for n in f.get("nums", [])}
        self.assertEqual(anums, {1, 2}, audit)


class TestWebQueryAndRelevance(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        adapter.engine()
        import calib_web_agent as wa  # noqa: PLC0415
        cls.wa = wa

    def test_clean_query_preserves_subject_alias(self) -> None:
        wa = self.wa
        self.assertEqual(wa._clean_query("鸣潮 Wuthering Waves 官方中文"), ("鸣潮", "Wuthering Waves"))
        self.assertEqual(wa._clean_query("Wuthering Waves 官方 中文名 维基"), ("鸣潮", "Wuthering Waves"))
        self.assertEqual(wa._clean_query("鸣潮 咆哮波浪 官方中文"), ("鸣潮", "咆哮波浪"))
        self.assertEqual(wa._clean_query("明日方舟 崔林特尔梅之金 官方中文"), ("明日方舟", "崔林特尔梅之金"))

    def test_relevance_latin_word_boundary(self) -> None:
        wa = self.wa
        self.assertFalse(wa._is_relevant("Ru", "Rustbound wiki", "Rustbound"))
        self.assertTrue(wa._is_relevant("Wuthering Waves", "Wuthering Waves - 维基", "鸣潮"))
        self.assertTrue(wa._is_relevant("Rustbound", "Rustbound", "Rustbound 是曲名"))
        self.assertTrue(wa._is_relevant("今州", "今州 - 维基", "今州（Jinzhou）是城邦"))

    def test_web_search_accepts_max_results_alias(self) -> None:
        from unittest import mock  # noqa: PLC0415

        rows = [{"title": f"r{i}", "url": "https://example.com", "tier": "wiki", "snippet": "x", "exact": False} for i in range(6)]
        fake_tools = {"search_structured": lambda q: rows}
        with mock.patch.object(adapter, "web_tools", return_value=fake_tools):
            data, err = _call("web_search", {"query": "Wuthering Waves", "maxResults": 3})
        self.assertFalse(err, data)
        self.assertEqual(len(data.get("results") or []), 3)


if __name__ == "__main__":
    unittest.main()
