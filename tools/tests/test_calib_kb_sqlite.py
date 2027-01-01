# -*- coding: utf-8 -*-
"""calib_kb_sqlite / migrate-kb-to-sqlite 单测。

覆盖：
  - 4 类去重规则（同 key 幂等、规范化合并、同错形多译名冲突、跨源 files 不重复累加）
  - record_to_row / record_from_row 往返（含未知字段、字段顺序、可选字段缺省）
  - plan_import 与 SQLite 导入导出一致
  - 合成仓库迁移端到端（apply → 校验 → 瘦身 JSON → manifest → report → restore）
  - promote_candidates（置信门槛 / 去重 / 事务 / meta 刷新 / 已 confirmed 跳过）
  - 2 子进程 × 30 次并发写（WAL + BEGIN IMMEDIATE + busy_timeout）
  - 指纹算法与迁移前 manifest 基线（JS 计算）逐字节一致

运行：
  G:\\hermes-calib-test\\.runtime\\hermes-venv\\Scripts\\python.exe tools\\tests\\test_calib_kb_sqlite.py
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"

ROOT = Path(__file__).resolve().parents[2]
PY_DIR = ROOT / "tools" / "python"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))

import calib_kb_sqlite as kb  # noqa: E402
import calib_engine_adapter as adapter  # noqa: E402

MIGRATE = ROOT / "tools" / "migrate-kb-to-sqlite.py"
OLD_FINGERPRINT = "db1c8e6a72b3c8e3f0ab411959c7e95a43b0f92cc8b6f215053cf094e92e20c2"


def _rec(wrong: str, right: str, mode: str = "bi", **extra) -> dict:
    base = {
        "wrong": wrong,
        "right": right,
        "mode": mode,
        "count": 1,
        "uncorrected": 0,
        "status": "candidate",
        "cues": [],
        "samples": [],
        "ref_tokens": {},
        "unc_ref_tokens": {},
        "first": "2026-12-01",
        "last": "2026-12-01",
        "alts": {},
        "files": {},
        "unc_files": {},
    }
    base.update(extra)
    return base


class DbTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="vt-kb-sqlite-test-"))
        self.db = self.tmp / "calib_kb.sqlite"
        conn = kb.connect(self.db)
        kb.init_schema(conn)
        conn.close()

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def upsert(self, key: str, rec: dict) -> dict:
        conn = kb.connect(self.db)
        try:
            conn.execute("BEGIN IMMEDIATE")
            res = kb.upsert_candidate(conn, key, rec)
            kb.refresh_meta(conn)
            conn.commit()
            return res
        finally:
            conn.close()


class TestRowRoundTrip(DbTestBase):
    def test_roundtrip_preserves_fields_order_and_extras(self):
        record = _rec(
            "Fraidus", "残星会", status="confirmed", count=2, sync=True,
            cues=[10153, 878], first="2026-12-02", last="2026-12-25",
            training={"version": "asr-deep-20261207", "decision": "approved_variant", "target": "残星会"},
            conflict=True, conflict_reason="already-in-builtin-table", needs_review=True,
            ctx_regex="", confidence="high", evidence=["https://example.test"],
            promote_confidence=0.93,
        )
        del record["unc_files"]  # optional missing field must stay absent
        self.upsert("bi|Fraidus", record)
        got = kb.export_candidates(self.db)["bi|Fraidus"]
        self.assertEqual(got, record)
        self.assertEqual(list(got.keys()), list(record.keys()))

    def test_unknown_fields_go_to_extra_json(self):
        rec = _rec("错形A", "官方A", future_field={"nested": [1, 2]})
        self.upsert("bi|错形A", rec)
        conn = kb.connect(self.db, readonly=True)
        try:
            row = conn.execute("SELECT extra_json, wrong_norm, right_norm FROM candidates").fetchone()
        finally:
            conn.close()
        self.assertEqual(json.loads(row["extra_json"]), {"future_field": {"nested": [1, 2]}})
        self.assertEqual(row["wrong_norm"], "错形a")
        self.assertEqual(kb.export_candidates(self.db)["bi|错形A"], rec)

    def test_indexes_exist(self):
        conn = kb.connect(self.db, readonly=True)
        try:
            names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()}
            journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
        finally:
            conn.close()
        for idx in ("idx_cand_mode_status", "idx_cand_wrong_norm", "idx_cand_right_norm", "idx_cand_status", "idx_cand_decision"):
            self.assertIn(idx, names)
        self.assertEqual(str(journal).lower(), "wal")


class TestDedupeRules(DbTestBase):
    def test_rule1_same_key_idempotent_merge(self):
        self.upsert("bi|错形1", _rec("错形1", "官方1", count=2, cues=[5, 3], sync=False, files={"a.srt": {"n": 2, "alt": 0, "first": "2026-12-01", "last": "2026-12-02"}}))
        self.upsert("bi|错形1", _rec("错形1", "官方1", count=2, cues=[3, 9], status="confirmed", sync=True, files={"a.srt": {"n": 2, "alt": 0, "first": "2026-12-01", "last": "2026-12-03"}}))
        rec = kb.export_candidates(self.db)["bi|错形1"]
        self.assertEqual(kb.count_stats(self.db), {"candidates": 1, "confirmed": 1})
        self.assertEqual(rec["count"], 2)  # max，不叠加
        self.assertEqual(rec["cues"], [3, 5, 9])
        self.assertTrue(rec["sync"])
        self.assertEqual(rec["status"], "confirmed")
        self.assertEqual(rec["files"]["a.srt"]["last"], "2026-12-03")

    def test_rule2_normalized_merge_prefers_clean_spelling(self):
        self.upsert("bi| Fraidus ", _rec(" Fraidus ", " 残星会 ", status="confirmed", count=2, cues=[10153, 878], first="2026-12-02", last="2026-12-07",
                                          training={"version": "v", "decision": "quarantined_no_canonical"}))
        res = self.upsert("bi|Fraidus", _rec("Fraidus", "残星会", status="candidate", count=2, cues=[2822, 6286], first="2026-12-02", last="2026-12-25",
                                              conflict=True, conflict_reason="already-in-builtin-table"))
        self.assertEqual(res["action"], "merged_norm")
        self.assertEqual(res["key"], "bi|Fraidus")
        rows = kb.export_candidates(self.db)
        self.assertEqual(list(rows.keys()), ["bi|Fraidus"])
        rec = rows["bi|Fraidus"]
        self.assertEqual(rec["wrong"], "Fraidus")
        self.assertEqual(rec["right"], "残星会")
        self.assertEqual(rec["status"], "confirmed")
        self.assertEqual(rec["count"], 2)
        self.assertEqual(rec["cues"], [878, 2822, 6286, 10153])
        self.assertEqual(rec["first"], "2026-12-02")  # 两条中最早
        self.assertEqual(rec["last"], "2026-12-25")
        self.assertTrue(rec.get("conflict"))
        self.assertEqual(rec.get("training", {}).get("decision"), "quarantined_no_canonical")

    def test_rule3_same_wrong_different_right_folds_into_alts(self):
        self.upsert("bi|错形X", _rec("错形X", "官方主", status="confirmed", count=3, last="2026-12-10"))
        res = self.upsert("bi|错形X2", _rec("错形X", "另一译名", status="candidate", count=5, last="2026-12-20"))
        # incoming 优先级低（candidate < confirmed）→ 折叠进主行 alts，不新增行
        self.assertEqual(res["action"], "conflict_folded")
        rows = kb.export_candidates(self.db)
        self.assertEqual(len(rows), 1)
        rec = rows["bi|错形X"]
        self.assertEqual(rec["right"], "官方主")
        self.assertEqual(rec["alts"].get("另一译名"), 5)

    def test_rule3_higher_priority_incoming_becomes_primary(self):
        self.upsert("bi|错形Y", _rec("错形Y", "弱译名", status="candidate", count=1, last="2026-12-01"))
        res = self.upsert("bi|错形Y", _rec("错形Y", "强译名", status="confirmed", count=4, last="2026-12-02"))
        # 同 key 先走规则 1 合并：保留原 right，不切主译名（同 candidate_key 视为同一候选）
        self.assertEqual(res["action"], "merged")
        self.assertEqual(kb.export_candidates(self.db)["bi|错形Y"]["right"], "弱译名")
        # 不同 key 但同 wrong_norm、不同 right，且新行优先级更高 → 替换主行并把旧译名折叠进 alts
        self.upsert("bi|错形Z", _rec("错形Z", "弱译名", status="candidate", count=1, last="2026-12-01"))
        res2 = self.upsert("bi| 错形Z ", _rec(" 错形Z ", "强译名", status="confirmed", count=4, last="2026-12-02"))
        self.assertEqual(res2["action"], "conflict_primary")
        rows = kb.export_candidates(self.db)
        self.assertEqual(len(rows), 2)  # 错形X 那条 + 错形Z 主行
        z = rows[res2["key"]]
        self.assertEqual(z["right"], "强译名")
        self.assertEqual(z["alts"].get("弱译名"), 1)

    def test_rule4_cross_source_files_not_double_counted(self):
        f1 = {"sync:remote": {"n": 2, "alt": 0, "first": "2026-12-01", "last": "2026-12-02"}}
        f2 = {"sync:remote": {"n": 2, "alt": 0, "first": "2026-12-01", "last": "2026-12-02"}, "local.srt": {"n": 1, "alt": 0, "first": "2026-12-03", "last": "2026-12-03"}}
        self.upsert("bi|错形F", _rec("错形F", "官方F", count=2, files=f1, sync=True))
        self.upsert("bi|错形F", _rec("错形F", "官方F", count=2, files=f2, sync=True))
        rec = kb.export_candidates(self.db)["bi|错形F"]
        self.assertEqual(rec["count"], 2)
        self.assertEqual(rec["files"]["sync:remote"]["n"], 2)
        self.assertEqual(rec["files"]["local.srt"]["n"], 1)
        self.assertEqual(len(rec["files"]), 2)


class TestPlanImportAndFingerprint(unittest.TestCase):
    def test_plan_import_dedupes_and_counts(self):
        cands = {
            "bi| A ": _rec(" A ", " 甲 ", status="confirmed", count=2, cues=[10, 2]),
            "bi|A": _rec("A", "甲", status="candidate", count=2, cues=[7]),
            "bi|B": _rec("B", "乙", status="confirmed", count=3),
            "bi|B2": _rec("B", "丙", status="candidate", count=9),
            "bi|C": _rec("C", "丁", count=1),
        }
        plan = kb.plan_import(cands)
        self.assertEqual(plan["rule2"], 1)
        self.assertEqual(plan["rule3_folded"], 1)
        self.assertEqual(len(plan["rows"]), 3)
        self.assertEqual(plan["rows"]["bi|A"]["cues"], [2, 7, 10])
        self.assertEqual(plan["rows"]["bi|B"]["right"], "乙")
        self.assertEqual(plan["rows"]["bi|B"]["alts"], {"丙": 9})
        self.assertEqual(len(plan["conflicts"]), 1)

    def test_fingerprint_matches_pre_migration_js_baseline(self):
        manifest = json.loads((ROOT / "tools" / "library-manifest.json").read_text(encoding="utf-8"))
        lk = manifest["learnedKb"]
        backup = ROOT / lk["migration"]["backup"]
        if not backup.is_file():
            self.skipTest("迁移备份不存在（不阻断单测）")
        backup_data = json.loads(backup.read_text(encoding="utf-8"))
        self.assertEqual(kb.compute_fingerprint(backup_data["candidates"]), OLD_FINGERPRINT)
        self.assertEqual(lk["sourceBaseline"]["candidatesFingerprint"], OLD_FINGERPRINT)
        self.assertEqual(lk["sourceBaseline"]["candidates"], 1533)

    def test_fingerprint_algorithm_known_vector(self):
        recs = {"b|2": {"wrong": "w2", "right": "r2", "mode": "b"}, "a|1": {"wrong": "w1", "right": "r1", "mode": "a"}}
        items = [["a|1", "w1", "r1", "a"], ["b|2", "w2", "r2", "b"]]
        expected = hashlib.sha256(json.dumps(items, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        self.assertEqual(kb.compute_fingerprint(recs), expected)


class TestPromote(DbTestBase):
    def test_promote_rules_and_meta_refresh(self):
        self.upsert("bi|已有候选", _rec("已有候选", "旧名", status="candidate", count=2))
        before = kb.get_stats(self.db)
        res = kb.promote_candidates(self.db, [
            {"term": "新词", "official": "新官方", "mode": "bi", "confidence": "high", "cue": 12},
            {"term": "已有候选", "official": "新官方名", "mode": "bi", "confidence": 0.9},
            {"term": "新词", "official": "新官方", "mode": "bi", "confidence": 0.9},  # 本批重复 official
            {"term": "低置信", "official": "某官方", "mode": "bi", "confidence": "medium"},
            {"term": "自映射", "official": "自映射", "mode": "bi", "confidence": 0.9},
            {"term": "", "official": "x", "mode": "bi", "confidence": 0.9},
        ], min_confidence=0.85)
        self.assertEqual(res["state"], "ok")
        self.assertEqual(res["promoted"], ["bi|新词", "bi|已有候选"])
        reasons = {s["key"]: s["reason"] for s in res["skipped"]}
        self.assertIn("本批重复 official", reasons["bi|新词"])
        self.assertIn("置信", reasons["bi|低置信"])
        self.assertIn("空词或自映射", reasons["bi|自映射"])
        rows = kb.export_candidates(self.db)
        new = rows["bi|新词"]
        self.assertEqual(new["status"], "confirmed")
        self.assertEqual(new["right"], "新官方")
        self.assertEqual(new["cues"], [12])
        self.assertTrue(new["sync"])
        self.assertEqual(new["promote_confidence"], 0.9)
        upd = rows["bi|已有候选"]
        self.assertEqual(upd["status"], "confirmed")
        self.assertEqual(upd["right"], "新官方名")
        self.assertEqual(upd["count"], 3)
        self.assertEqual(upd["last"], kb.today_str())
        after = kb.get_stats(self.db)
        self.assertEqual(after["candidates"], before["candidates"] + 1)
        self.assertEqual(after["confirmed"], before["confirmed"] + 2)
        self.assertEqual(after["meta"]["candidates_fingerprint"], after["fingerprint"])
        self.assertEqual(after["meta"]["candidate_count"], str(after["candidates"]))
        # 再推已 confirmed → skip
        res2 = kb.promote_candidates(self.db, [{"term": "新词", "official": "新官方", "mode": "bi", "confidence": 0.9}])
        self.assertEqual(res2["state"], "skip")
        self.assertIn("已 confirmed", {s["reason"] for s in res2["skipped"]})

    def test_promote_missing_db_and_adapter_wrapper(self):
        missing = self.tmp / "nope.sqlite"
        self.assertEqual(kb.promote_candidates(missing, [{"term": "a", "official": "b", "confidence": 1}])["state"], "skip")
        res = adapter.promote_candidates_sqlite(str(self.db), [{"term": "包装词", "official": "包装官方", "mode": "bi", "confidence": "high"}])
        self.assertEqual(res["state"], "ok")
        self.assertIn("bi|包装词", kb.export_candidates(self.db))

    def test_promote_rollback_on_error(self):
        before = kb.stats_for_conn(kb.connect(self.db, readonly=True), str(self.db))
        # 构造一条会触发写入异常的数据：files_json 里塞不可序列化对象（json.dumps 抛 TypeError）
        bad = {
            "term": "会失败", "official": "失败官方", "mode": "bi", "confidence": 0.9,
        }
        # 通过 monkeypatch 写行触发异常，验证整体回滚
        orig = kb._write_row
        calls = {"n": 0}

        def flaky(conn, key, record, **kw):
            calls["n"] += 1
            if calls["n"] >= 2:
                raise RuntimeError("boom")
            return orig(conn, key, record, **kw)

        kb._write_row = flaky
        try:
            res = kb.promote_candidates(self.db, [
                {"term": "第一词", "official": "第一官方", "mode": "bi", "confidence": 0.9},
                {"term": "第二词", "official": "第二官方", "mode": "bi", "confidence": 0.9},
            ])
        finally:
            kb._write_row = orig
        self.assertEqual(res["state"], "rollback")
        conn = kb.connect(self.db, readonly=True)
        try:
            after = kb.stats_for_conn(conn, str(self.db))
        finally:
            conn.close()
        self.assertEqual(after["candidates"], before["candidates"])
        self.assertNotIn("bi|第一词", kb.export_candidates(self.db))


class TestConcurrency(DbTestBase):
    def test_two_processes_30_writes_each(self):
        worker = self.tmp / "worker.py"
        worker.write_text(
            "import sys, time\n"
            f"sys.path.insert(0, {str(PY_DIR)!r})\n"
            "import calib_kb_sqlite as kb\n"
            "db, tag, n = sys.argv[1], sys.argv[2], int(sys.argv[3])\n"
            "conn = kb.connect(db, timeout=5.0)\n"
            "for i in range(n):\n"
            "    for attempt in range(200):\n"
            "        try:\n"
            "            conn.execute('BEGIN IMMEDIATE')\n"
            "            kb.upsert_candidate(conn, f'bi|{tag}-{i}', {'wrong': f'{tag}-{i}', 'right': '官方结果', 'mode': 'bi', 'count': 1, 'uncorrected': 0, 'status': 'confirmed', 'cues': [i], 'samples': [], 'ref_tokens': {}, 'unc_ref_tokens': {}, 'first': '2026-12-31', 'last': '2026-12-31', 'alts': {}, 'files': {}, 'unc_files': {}})\n"
            "            conn.commit()\n"
            "            break\n"
            "        except Exception as exc:\n"
            "            conn.rollback()\n"
            "            if attempt >= 199: raise\n"
            "            time.sleep(0.01)\n"
            "conn.close()\n"
            "print('OK', tag)\n",
            encoding="utf-8",
        )
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"}
        procs = [
            subprocess.Popen([sys.executable, str(worker), str(self.db), tag, "30"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
            for tag in ("A", "B")
        ]
        outs = [p.communicate(timeout=120) for p in procs]
        for p, (out, err) in zip(procs, outs):
            self.assertEqual(p.returncode, 0, msg=f"stderr={err[:800]}")
            self.assertIn("OK", out)
        rows = kb.export_candidates(self.db)
        self.assertEqual(len(rows), 60)
        for tag in ("A", "B"):
            for i in range(30):
                self.assertIn(f"bi|{tag}-{i}", rows)
        conn = kb.connect(self.db, readonly=True)
        try:
            self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        finally:
            conn.close()


class TestSyntheticMigration(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="vt-kb-migrate-test-"))
        self.kb = self.tmp / "subtitle_learned_kb.json"
        self.db = self.tmp / "data" / "calib_kb.sqlite"
        self.backup = self.tmp / "data" / "test-artifacts" / "kb-pre-sqlite-backup.json"
        self.manifest = self.tmp / "tools" / "library-manifest.json"
        self.manifest_backup = self.tmp / "data" / "test-artifacts" / "library-manifest-pre-sqlite.json"
        self.report = self.tmp / "data" / "test-artifacts" / "kb-sqlite-migration-report.md"
        payload = {
            "version": 1,
            "candidates": {
                "bi|阿": _rec("阿", "甲", status="confirmed", count=2, cues=[3, 1]),
                "bi| 阿 ": _rec(" 阿 ", " 甲 ", status="candidate", count=2, cues=[2]),
                "bi|乙": _rec("乙", "乙官方", status="confirmed", count=1, categories="x"),
                "bi|丙": _rec("丙", "丙官方", status="candidate", count=1),
            },
            "training_version": "tv-1",
            "trained_at": "2026-12-07T00:00:00+08:00",
            "training_policy": {"version": "tv-1", "rule": "r", "source": "subtitle_learned_kb.json"},
            "memory": {"version": 1, "entries": {"env": ["笔记一"], "user": []}, "migratedFrom": "data/hermes-home/memories"},
        }
        self.kb.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        self.manifest.parent.mkdir(parents=True, exist_ok=True)
        self.manifest.write_text(json.dumps({"schemaVersion": 1, "learnedKb": {"baseline": {"candidates": 4, "confirmed": 2, "candidatesFingerprint": "old"}}}, indent=2), encoding="utf-8")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, *args: str) -> subprocess.CompletedProcess:
        env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
        return subprocess.run([sys.executable, str(MIGRATE), *args], capture_output=True, text=True, timeout=120, env=env)

    def test_apply_export_and_restore(self):
        original_kb = self.kb.read_bytes()
        original_manifest = self.manifest.read_bytes()
        r = self._run(
            "apply", "--kb", str(self.kb), "--db", str(self.db), "--backup", str(self.backup),
            "--manifest", str(self.manifest), "--manifest-backup", str(self.manifest_backup),
            "--report", str(self.report), "--skip-process-check",
        )
        self.assertEqual(r.returncode, 0, msg=f"stderr={r.stderr}\nstdout={r.stdout}")
        out = json.loads(r.stdout[r.stdout.index("{"):])
        self.assertTrue(out["ok"])
        self.assertEqual(out["candidates"], 3)
        self.assertTrue(self.db.is_file())
        self.assertEqual(self.backup.read_bytes(), original_kb)
        # slim json
        slim = json.loads(self.kb.read_text(encoding="utf-8"))
        self.assertEqual(slim["storage"]["candidatesBackend"], "sqlite")
        self.assertEqual(slim["candidates"], {})
        self.assertEqual(slim["memory"]["entries"]["env"], ["笔记一"])
        self.assertEqual(slim["training_policy"]["source"], slim["storage"]["candidatesDb"])
        self.assertTrue(slim["training_policy"]["source"].endswith("calib_kb.sqlite"))
        self.assertLess(len(self.kb.read_bytes()), 8192)
        # manifest
        mf = json.loads(self.manifest.read_text(encoding="utf-8"))
        lk = mf["learnedKb"]
        self.assertEqual(lk["baseline"]["candidates"], 3)
        self.assertEqual(lk["baseline"]["confirmed"], 2)
        self.assertEqual(lk["sourceBaseline"]["candidates"], 4)
        self.assertEqual(lk["migration"]["rule2"], 1)
        self.assertEqual(lk["storage"]["candidatesBackend"], "sqlite")
        self.assertIn("规则② 合并明细", self.report.read_text(encoding="utf-8"))
        # export-json produces legacy-shaped candidates
        exp = self.tmp / "exported.json"
        r2 = self._run("export-json", "--db", str(self.db), "--out", str(exp))
        self.assertEqual(r2.returncode, 0, msg=r2.stderr)
        exported = json.loads(exp.read_text(encoding="utf-8"))
        self.assertEqual(set(exported["candidates"].keys()), {"bi|阿", "bi|乙", "bi|丙"})
        self.assertEqual(exported["candidates"]["bi|阿"]["status"], "confirmed")
        self.assertEqual(exported["candidates"]["bi|阿"]["cues"], [1, 2, 3])
        # restore
        r3 = self._run(
            "restore", "--kb", str(self.kb), "--db", str(self.db), "--backup", str(self.backup),
            "--manifest", str(self.manifest), "--manifest-backup", str(self.manifest_backup),
        )
        self.assertEqual(r3.returncode, 0, msg=r3.stderr)
        self.assertEqual(self.kb.read_bytes(), original_kb)
        self.assertEqual(self.manifest.read_bytes(), original_manifest)
        self.assertFalse(self.db.exists())
        self.assertFalse(Path(str(self.db) + "-wal").exists())

    def test_apply_aborts_when_db_exists_without_force(self):
        first = self._run(
            "apply", "--kb", str(self.kb), "--db", str(self.db), "--backup", str(self.backup),
            "--manifest", str(self.manifest), "--manifest-backup", str(self.manifest_backup),
            "--report", str(self.report), "--skip-process-check",
        )
        self.assertEqual(first.returncode, 0, msg=first.stderr)
        second = self._run(
            "apply", "--kb", str(self.kb), "--db", str(self.db), "--backup", str(self.backup),
            "--manifest", str(self.manifest), "--manifest-backup", str(self.manifest_backup),
            "--report", str(self.report), "--skip-process-check",
        )
        self.assertNotEqual(second.returncode, 0)
        self.assertIn("已存在", second.stderr)


class TestMultiScopeRouting(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="vt-kb-scope-test-"))
        (self.tmp / "kb" / "calib").mkdir(parents=True)
        (self.tmp / "subtitle_learned_kb.json").write_text(json.dumps({
            "version": 1,
            "storage": {"libraryRoot": "kb", "calibRoot": "kb/calib", "wikiRoot": "kb/wiki", "candidatesBackend": "sqlite"},
            "candidates": {},
        }, ensure_ascii=False), encoding="utf-8")

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _seed(self, scope: str, key: str, rec: dict) -> Path:
        db = self.tmp / "kb" / "calib" / scope / "calib.sqlite"
        db.parent.mkdir(parents=True, exist_ok=True)
        conn = kb.connect(db)
        kb.init_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        kb.upsert_candidate(conn, key, rec)
        kb.refresh_meta(conn)
        conn.commit()
        conn.close()
        return db

    def test_aggregate_export_stats_and_fingerprint(self):
        self._seed("wuthering-waves", "bi|错形一", _rec("错形一", "官方一", mode="bi", status="confirmed"))
        self._seed("wuthering-waves", "wuwa-bi|错形二", _rec("错形二", "官方二", mode="wuwa-bi"))
        self._seed("endfield", "endo-bi|错形三", _rec("错形三", "官方三", mode="endo-bi", status="confirmed"))
        exported = kb.aggregate_export(self.tmp)
        self.assertEqual(set(exported), {"bi|错形一", "wuwa-bi|错形二", "endo-bi|错形三"})
        stats = kb.aggregate_stats(self.tmp)
        self.assertTrue(stats["exists"])
        self.assertEqual(stats["candidates"], 3)
        self.assertEqual(stats["confirmed"], 2)
        self.assertEqual(stats["duplicatesAcrossScopes"], 0)
        self.assertEqual(len(stats["scopes"]), 2)
        self.assertEqual([s["scope"] for s in stats["scopes"]], ["endfield", "wuthering-waves"])
        self.assertEqual(stats["fingerprint"], kb.compute_fingerprint(exported))
        # CLI --root aggregate JSON
        import io
        from contextlib import redirect_stdout
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = kb.main(["stats", "--json", "--root", str(self.tmp)])
        self.assertEqual(rc, 0)
        cli = json.loads(buf.getvalue())
        self.assertEqual((cli["candidates"], cli["confirmed"]), (3, 2))

    def test_promote_entries_routes_by_mode_and_creates_new_scope_db(self):
        self._seed("wuthering-waves", "bi|旧的", _rec("旧的", "旧官方", mode="bi"))
        res = kb.promote_entries([
            {"term": "鸣潮新词", "official": "鸣潮官方", "mode": "wuwa-bi", "confidence": 0.9},
            {"term": "终末地新词", "official": "终末地官方", "mode": "endo-bi", "confidence": "high"},
        ], root=self.tmp)
        self.assertEqual(res["state"], "ok")
        self.assertEqual(set(res["promoted"]), {"wuwa-bi|鸣潮新词", "endo-bi|终末地新词"})
        self.assertTrue((self.tmp / "kb" / "calib" / "endfield" / "calib.sqlite").is_file())
        endo = kb.export_candidates(self.tmp / "kb" / "calib" / "endfield" / "calib.sqlite")
        self.assertEqual(endo["endo-bi|终末地新词"]["status"], "confirmed")
        wuwa = kb.export_candidates(self.tmp / "kb" / "calib" / "wuthering-waves" / "calib.sqlite")
        self.assertIn("wuwa-bi|鸣潮新词", wuwa)
        self.assertIn("bi|旧的", wuwa)
        self.assertNotIn("wuwa-bi|鸣潮新词", endo)

    def test_promote_entries_explicit_db_stays_single_and_missing_stays_skip(self):
        missing = self.tmp / "nope.sqlite"
        self.assertEqual(kb.promote_candidates(missing, [{"term": "a", "official": "b", "confidence": 1}])["state"], "skip")
        self.assertFalse(missing.exists())
        db = self.tmp / "explicit.sqlite"
        conn = kb.connect(db)
        kb.init_schema(conn)
        conn.close()
        res = kb.promote_entries(
            [{"term": "显式词", "official": "显式官方", "mode": "endo-bi", "confidence": 0.9}],
            root=self.tmp, explicit_db=str(db),
        )
        self.assertEqual(res["state"], "ok")
        self.assertIn("endo-bi|显式词", kb.export_candidates(db))
        self.assertFalse((self.tmp / "kb" / "calib" / "endfield" / "calib.sqlite").exists())


class TestScopeMapping(unittest.TestCase):
    def test_mode_to_scope_and_persistence_roundtrip(self):
        import calib_library as lib
        self.assertEqual(lib.scope_for_mode("bi"), "wuthering-waves")
        self.assertEqual(lib.scope_for_mode("wuwa-bi"), "wuthering-waves")
        self.assertEqual(lib.scope_for_mode("endo-bi"), "endfield")
        self.assertEqual(lib.scope_for_mode("ak-ja"), "arknights")
        self.assertEqual(lib.scope_for_mode("pgr-en"), "pgr")
        self.assertEqual(lib.scope_for_mode("ffrs"), "ff14-rs")
        self.assertEqual(lib.scope_for_mode("ff14"), "ff14")
        self.assertEqual(lib.scope_for_mode("project/hermes-calib"), "project/hermes-calib")
        self.assertEqual(lib.scope_for_mode("brand-new-mode"), "brand")
        with self.assertRaises(ValueError):
            lib.normalize_scope("../evil")
        with self.assertRaises(ValueError):
            lib.normalize_scope("Bad Scope")
        self.assertEqual(lib.normalize_category("../evil", "其他"), "evil")
        self.assertEqual(lib.normalize_category("角色:档案", "其他"), "角色档案")
        # mode → db path uses scope folder even before directory exists
        p = lib.calib_db_for_mode("endo-bi", Path(tempfile.gettempdir()) / "vt-fake-root")
        self.assertEqual(p.parent.name, "endfield")
        self.assertEqual(p.name, "calib.sqlite")


if __name__ == "__main__":
    unittest.main(verbosity=2)
