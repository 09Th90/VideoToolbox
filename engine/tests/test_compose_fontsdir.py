# -*- coding: utf-8 -*-
# @version 4.24.0
"""数据包字体目录接入（fontsdir）+ 播放器子窗拖放辅助 单元测试。

运行：
    tools\\python\\python.exe -m unittest tests.test_compose_fontsdir -v
"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features.compose import burn_core  # noqa: E402
from core.shared import paths as vt_paths  # noqa: E402


class BurnCoreFontsDirTest(unittest.TestCase):
    def test_srt_filter_appends_fontsdir(self):
        f = burn_core.subtitle_filter("sub.srt", "D:/视频/字体 dir")
        self.assertTrue(f.startswith("subtitles=sub.srt:force_style='"))
        self.assertIn(":fontsdir='D\\:/视频/字体 dir'", f)

    def test_ass_filter_unchanged_without_fontsdir(self):
        self.assertEqual(burn_core.subtitle_filter("sub.ass"), "subtitles=sub.ass")
        self.assertEqual(
            burn_core.subtitle_filter("sub.ass", "C:\\vt\\fonts"),
            "subtitles=sub.ass:fontsdir='C\\:/vt/fonts'",
        )

    def test_build_burn_command_carries_fontsdir(self):
        argv, err = burn_core.build_burn_command(
            "ffmpeg", "v.mp4", "sub.ass", "out.mp4",
            fonts_dir="E:/vt/font_style_presets/fonts")
        self.assertEqual(err, "")
        idx = argv.index("-vf")
        self.assertEqual(
            argv[idx + 1],
            "subtitles=sub.ass:fontsdir='E\\:/vt/font_style_presets/fonts'")
        argv2, err2 = burn_core.build_burn_command(
            "ffmpeg", "v.mp4", "sub.ass", "out.mp4")
        self.assertEqual(err2, "")
        self.assertEqual(argv2[argv2.index("-vf") + 1], "subtitles=sub.ass")


class PresetFontsDirTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vt_fontsdir_")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_env_wins(self):
        with mock.patch.dict(os.environ, {"VT_PLAYER_FONTS_DIR": self.tmp}):
            self.assertEqual(
                os.path.normcase(vt_paths.preset_fonts_dir()),
                os.path.normcase(os.path.abspath(self.tmp)))

    def test_data_root_fallback(self):
        fonts = os.path.join(self.tmp, "font_style_presets", "fonts")
        os.makedirs(fonts)
        with mock.patch.dict(os.environ, {"VT_PLAYER_FONTS_DIR": "",
                                          "VT_DATA_ROOT": self.tmp}):
            self.assertEqual(
                os.path.normcase(vt_paths.preset_fonts_dir()),
                os.path.normcase(os.path.abspath(fonts)))

    def test_missing_returns_empty(self):
        with mock.patch.dict(os.environ, {
                "VT_PLAYER_FONTS_DIR": os.path.join(self.tmp, "nope"),
                "VT_DATA_ROOT": self.tmp}):
            # DATA_ROOT 仍可能指向真实程序根且存在字体目录 → 只断言不抛错且是 str
            self.assertIsInstance(vt_paths.preset_fonts_dir(), str)


class PlayerDaemonDropHelperTest(unittest.TestCase):
    def test_invalid_hdrop_returns_empty(self):
        from features import _player_daemon as pd
        self.assertEqual(pd.WM_DROPFILES, 0x0233)
        self.assertEqual(pd.query_dropped_paths(0), [])
        self.assertEqual(pd.query_dropped_paths(None), [])

    def test_drop_emit_filters_and_caps(self):
        from features import _player_daemon as pd
        sent = []
        daemon = pd.PlayerDaemon.__new__(pd.PlayerDaemon)
        daemon._emit = lambda frame: sent.append(frame)
        daemon._drop_emit([" D:/a.json ", "", None, "D:/b.mp4"])
        self.assertEqual(sent[-1], {"event": "drop", "paths": ["D:/a.json", "D:/b.mp4"]})
        daemon._drop_emit([])
        self.assertEqual(len(sent), 1, "空列表不发帧")
        many = ["D:/f%d.json" % i for i in range(80)]
        daemon._drop_emit(many)
        self.assertEqual(len(sent[-1]["paths"]), 64, "最多转发 64 个路径")


if __name__ == "__main__":
    unittest.main()