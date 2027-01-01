# -*- coding: utf-8 -*-
"""历史数据补齐脚本、kb_lookup 扩展、manage backup/restore 与技能受管块单测。"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
PY_DIR = ROOT / "tools" / "python"
KB_DIR = ROOT / "tools" / "kb"
BRIDGE_DIR = ROOT / "bridge"
for p in (str(PY_DIR), str(KB_DIR), str(BRIDGE_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import backfill_history_kb as bfill  # noqa: E402
import calib_kb_sqlite as kb  # noqa: E402
import preset_seed  # noqa: E402


def _write_shell(root: Path) -> None:
    shell = {
        "version": 1,
        "storage": {
            "candidatesBackend": "sqlite", "libraryRoot": "kb", "calibRoot": "kb/calib",
            "candidatesDb": "kb/calib/wuthering-waves/calib.sqlite", "wikiRoot": "kb/wiki", "schemaVersion": 1,
        },
        "candidates": {},
    }
    (root / "subtitle_learned_kb.json").write_text(json.dumps(shell, ensure_ascii=False, indent=1), encoding="utf-8")


def _mk_db(path: Path, records: dict[str, dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = kb.connect(path)
    try:
        kb.init_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        for k, r in records.items():
            kb._write_row(conn, k, r)
        kb.refresh_meta(conn)
        conn.commit()
    finally:
        conn.close()


def _rec(w: str, r: str, mode: str = "bi", status: str = "confirmed") -> dict:
    return {"wrong": w, "right": r, "mode": mode, "count": 2, "uncorrected": 0, "status": status, "cues": [1], "samples": []}


class TestBackfillMergeAndFilters(unittest.TestCase):
    def test_filters_blocklist_retired_short_long_self_rejected(self) -> None:
        block = {"bi|挑衅"}
        retired = {"笛卡尔", "信信"}
        self.assertEqual(bfill.term_skip_reason("挑衅", "正确", "bi", block, retired), "inject_blocklist")
        self.assertEqual(bfill.term_skip_reason("笛卡尔", "正名", "bi", block, retired), "retired_key")
        self.assertEqual(bfill.term_skip_reason("甲", "乙", "bi", block, retired), "too_short_lt2")
        self.assertEqual(bfill.term_skip_reason("同词", "同词", "bi", block, retired), "empty_or_self")
        self.assertEqual(bfill.term_skip_reason("长" * 31, "短名", "bi", block, retired), "too_long_gt30")
        self.assertEqual(bfill.term_skip_reason("南汽", "南契", "bi", block, retired), "")

        items: list = []
        excluded: list = []
        data = {"candidates": {
            "bi|旧被否决": _rec("旧被否决", "错误对", "bi", "rejected"),
            "bi|候选": _rec("候选", "参考对", "bi", "candidate"),
        }}
        bfill._collect_json_candidates(items, excluded, data, source="test")
        self.assertEqual(len(items), 1)
        self.assertEqual(len(excluded), 1)
        self.assertEqual(excluded[0]["status"], "rejected")
        self.assertEqual(items[0][1]["status"], "candidate")

    def test_db_upsert_idempotent_and_confirmed_protected(self) -> None:
        with tempfile.TemporaryDirectory(prefix="vt-bfill-merge-") as td:
            db = Path(td) / "kb" / "calib" / "arknights" / "calib.sqlite"
            _mk_db(db, {"ak|专名甲": _rec("专名甲", "官方甲", "ak", "confirmed")})
            planned = [
                {**_rec("专名甲", "错误乙", "ak", "candidate"), "imported_from": ["src1"]},
                {**_rec("专名丙", "官方丙", "ak", "candidate"), "imported_from": ["src1"]},
            ]
            st1 = bfill.upsert_rows_in_scope_real(db, "arknights", planned)
            self.assertEqual(st1["netNewKeys"], 1)
            after1 = kb.export_candidates(db)
            self.assertEqual(after1["ak|专名甲"]["right"], "官方甲")
            self.assertEqual(after1["ak|专名甲"]["status"], "confirmed")
            self.assertIn("错误乙", after1["ak|专名甲"]["alts"])
            mt1 = db.stat().st_mtime_ns

            st2 = bfill.upsert_rows_in_scope_real(db, "arknights", planned)
            self.assertEqual(st2["netNewKeys"], 0)
            self.assertEqual(st2["existingRowsUpdated"], 0)
            self.assertEqual(db.stat().st_mtime_ns, mt1)
            self.assertEqual(kb.export_candidates(db), after1)


class TestManageBackupRestoreRoundtrip(unittest.TestCase):
    def test_backup_mutate_restore_verify(self) -> None:
        with tempfile.TemporaryDirectory(prefix="vt-manage-rt-") as td:
            root = Path(td)
            _write_shell(root)
            (root / "tools").mkdir()
            (root / "tools" / "library-manifest.json").write_text("{}", encoding="utf-8")
            (root / "kb").mkdir(exist_ok=True)
            (root / "kb" / "manage.py").write_text("# placeholder\n", encoding="utf-8")
            import calib_wiki as _wiki

            _wiki.upsert_page(root, title="环境与工具笔记", content="测试项目笔记", scope="project/hermes-calib")
            db = root / "kb" / "calib" / "wuthering-waves" / "calib.sqlite"
            _mk_db(db, {"bi|原词": _rec("原词", "原正形")})
            manage_py = ROOT / "kb" / "manage.py"
            pyexe = sys.executable

            def run(args: list[str], as_json: bool = False) -> dict:
                cmd = [pyexe, "-B", str(manage_py), *args, "--root", str(root)] + (["--json"] if as_json else [])
                cp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)
                return json.loads(cp.stdout) if as_json else {"raw": cp.stdout}

            bdir = root / "userData" / "backups" / "b1"
            run(["backup", "--out", str(bdir)])
            # Mutate db + sidecars after backup
            _mk_db(db, {"bi|新改动": _rec("新改动", "新正形")})
            from calib_sidecar_store import upsert_sidecar_file

            upsert_sidecar_file("wuthering-waves", file="s.tsv", rows=[{"cue_index": 1, "text": "测试"}], sha256="h", root=root)
            run(["restore", "--from", str(bdir), "--yes"])
            after = kb.export_candidates(db)
            self.assertEqual(list(after.keys()), ["bi|原词"])
            v = run(["verify"], as_json=True)
            self.assertTrue(v["ok"], v)


class TestKbLookupScopeAndSidecarParams(unittest.TestCase):
    def test_scope_and_sidecar_via_subprocess(self) -> None:
        with tempfile.TemporaryDirectory(prefix="vt-kblookup-") as td:
            root = Path(td)
            _write_shell(root)
            _mk_db(root / "kb" / "calib" / "wuthering-waves" / "calib.sqlite", {
                "bi|特色词": _rec("特色词", "鸣潮正形", "bi", "candidate"),
            })
            _mk_db(root / "kb" / "calib" / "arknights" / "calib.sqlite", {
                "ak|特色词": _rec("特色词", "方舟正形", "ak", "candidate"),
            })
            from calib_sidecar_store import upsert_sidecar_file

            upsert_sidecar_file(
                "arknights", file="ak_sample.tsv", rows=[
                    {"cue_index": 10, "text": "这是第10句整行终稿"},
                    {"cue_index": 11, "text": "这是第11句整行终稿"},
                ], sha256="s1", root=root, mode="ak",
            )
            code = (
                "import json; from calib_tools.kb_tools import kb_lookup; "
                "a=kb_lookup('特色词','bi',10); "
                "b=kb_lookup('特色词','bi',10,scope='arknights'); "
                "c=kb_lookup('特色词','bi',10,scope='all'); "
                "d=kb_lookup('特色词','bi',10,sidecar={'file':'ak_sample.tsv','cueIndexes':[11],'limit':5}); "
                "print('@@JSON@@'+json.dumps({'a':a,'b':b,'c':c,'d':d},ensure_ascii=False))"
            )
            env = dict(os.environ, VT_DATA_ROOT=str(root), VT_KB_ROOT=str(root / "kb"), PYTHONDONTWRITEBYTECODE="1")
            cp = subprocess.run([sys.executable, "-B", "-c", code], cwd=str(PY_DIR), env=env, capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(cp.returncode, 0, cp.stderr)
            line = [ln for ln in cp.stdout.splitlines() if ln.startswith("@@JSON@@")][-1]
            res = json.loads(line[len("@@JSON@@"):])
            self.assertIn("鸣潮正形", [m["right"] for m in res["a"]["matches"]])
            self.assertNotIn("方舟正形", [m["right"] for m in res["a"]["matches"]])
            self.assertIn("方舟正形", [m["right"] for m in res["b"]["matches"]])
            self.assertNotIn("sidecarMatches", res["a"])
            crights = {m["right"] for m in res["c"]["matches"]}
            self.assertTrue({"鸣潮正形", "方舟正形"} <= crights)
            sm = res["d"]["sidecarMatches"]
            self.assertEqual(len(sm), 1)
            self.assertEqual(sm[0]["cueIndex"], 11)
            self.assertEqual(sm[0]["text"], "这是第11句整行终稿")
            # Default matches never contain the sidecar whole lines.
            self.assertNotIn("这是第11句整行终稿", [m["right"] for m in res["d"]["matches"]])


class TestPresetSeedManagedBlock(unittest.TestCase):
    def test_model_edits_preserved_outside_markers(self) -> None:
        with tempfile.TemporaryDirectory(prefix="vt-pseed-") as td:
            base = Path(td)
            preset = base / "preset"
            dst_home = base / "home"
            skill_rel = Path("skills") / "calib-subtitle" / "SKILL.md"
            (preset / skill_rel).parent.mkdir(parents=True)
            (preset / "SOUL.md").write_text("soul", encoding="utf-8")
            (preset / skill_rel).write_text(
                "header\n<!-- vt-calib-kb-params:start -->\nV1\n<!-- vt-calib-kb-params:end -->\nfooter\n",
                encoding="utf-8",
            )
            preset_seed.seed_persistent_home(dst_home, preset)
            dst_skill = dst_home / skill_rel
            edited = dst_skill.read_text(encoding="utf-8").replace("footer", "模型自沉淀经验段落")
            dst_skill.write_text(edited, encoding="utf-8")
            # Update only managed block in preset
            (preset / skill_rel).write_text(
                "header\n<!-- vt-calib-kb-params:start -->\nV2\n<!-- vt-calib-kb-params:end -->\nfooter\n",
                encoding="utf-8",
            )
            preset_seed.seed_persistent_home(dst_home, preset)
            text = dst_skill.read_text(encoding="utf-8")
            self.assertIn("V2", text)
            self.assertNotIn("V1", text)
            self.assertIn("模型自沉淀经验段落", text)
            self.assertIn("header", text)
            self.assertFalse(preset_seed.sync_managed_skill_block(preset / skill_rel, dst_skill))


if __name__ == "__main__":
    unittest.main()
