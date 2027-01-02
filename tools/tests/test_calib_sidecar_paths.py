# -*- coding: utf-8 -*-
"""侧车路径解析回归：向上收集候选目录、按目标文件命中、VT_CALIB_SIDECAR_DIR 优先。"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE_SRC = ROOT / "engine" / "src"
if str(ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(ENGINE_SRC))

from calib_core.data import modes as M  # noqa: E402


class SidecarPathTest(unittest.TestCase):
    def test_all_declared_sidecars_resolve_except_known_pgr(self):
        missing = []
        for key, entry in M.MODE_REGISTRY.items():
            path = entry.get("sidecar")
            if not path:
                continue
            if key == "pgr":
                # 已知缺口：pgr_overrides.tsv 历史上不存在，不伪造文件
                continue
            if not os.path.isfile(path):
                missing.append((key, path))
        self.assertEqual(missing, [])

    def test_root_data_sidecars_are_hit(self):
        for key in ("wuwa-40ko", "wuwa-showcase", "ak-lowlight", "wuwa-40sp", "wuwa-40anna"):
            path = M.MODE_REGISTRY[key]["sidecar"]
            self.assertTrue(os.path.isfile(path), (key, path))
            self.assertEqual(Path(path).resolve().parent, (ROOT / "data" / "calib_sidecars").resolve(), (key, path))

    def test_pgr_sidecar_still_missing(self):
        self.assertFalse(os.path.isfile(M.MODE_REGISTRY["pgr"]["sidecar"]))

    def test_env_dir_has_priority_when_file_exists(self):
        with tempfile.TemporaryDirectory(prefix="vt-sidecar-dir-") as td:
            f = Path(td) / "ww40ko_newfed_pv_zh.tsv"
            f.write_text("# test\n", encoding="utf-8")
            got = M._calib_sidecar_local_path("ww40ko_newfed_pv_zh.tsv", env_dir=td)
            self.assertEqual(Path(got).resolve(), f.resolve())

    def test_env_dir_without_file_falls_back_to_repo_sidecars(self):
        with tempfile.TemporaryDirectory(prefix="vt-sidecar-empty-") as td:
            got = M._calib_sidecar_local_path("ww40ko_newfed_pv_zh.tsv", env_dir=td)
            self.assertEqual(Path(got).resolve().parent, (ROOT / "data" / "calib_sidecars").resolve())

    def test_catalog_meta_covers_registry(self):
        try:
            from calib_core.data import mode_catalog as mc  # noqa: PLC0415
        except Exception as exc:  # noqa: BLE001
            self.fail(f"mode_catalog 导入失败：{exc}")
        keys = [item["key"] for item in mc.MODE_CATALOG]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(set(keys), set(M.MODE_REGISTRY))
        ui = [item for item in mc.MODE_CATALOG if item.get("ui", True)]
        self.assertEqual(len(ui), 64)
        self.assertNotIn("fix-en", [item["key"] for item in ui])
        for item in mc.MODE_CATALOG:
            self.assertTrue(item.get("game"))
            self.assertTrue(item.get("game_label"))
            self.assertTrue(item.get("game_version"))
            self.assertTrue(item.get("version_label"))
            self.assertTrue(item.get("label"))

    def test_zelda_wiki_ready(self):
        sys.path.insert(0, str(ROOT / "tools" / "python"))
        import calib_wiki as wiki  # noqa: PLC0415
        lst = wiki.list_pages(str(ROOT), scope="zelda")
        self.assertGreaterEqual(int(lst.get("total") or 0), 3, lst)
        for kw in ("林克", "海拉鲁"):
            res = wiki.search_pages(kw, str(ROOT), mode="zel", limit=5)
            self.assertGreaterEqual(int(res.get("total") or 0), 1, (kw, res))

    def test_ui_mode_ts_matches_engine_generator(self):
        import subprocess  # noqa: PLC0415
        script = ROOT / "tools" / "calib" / "export-calib-modes.py"
        proc = subprocess.run([sys.executable, str(script), "--check"], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main()
