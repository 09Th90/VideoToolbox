# -*- coding: utf-8 -*-
# @version 4.26.1

"""下载字幕收口测试：无字幕轨不得算成功 / 主语言码兜底 / 失败标记。

运行：
    tools\\python\\python.exe -m unittest tests.test_download_subtitles -v

全程无网络、无真实 yt-dlp：run_once / run_retry 全部用假实现，
cookie 解析也打桩，避免触发游客 cookie 刷新。
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from core.download import subtitles as subs  # noqa: E402

NO_SUBS_LINE = "[info] There are no subtitles for the requested languages"


def _write_srt(folder: str, name: str, text: str = "hello") -> None:
    with open(os.path.join(folder, name), "w", encoding="utf-8") as fh:
        fh.write("1\n00:00:00,000 --> 00:00:01,000\n%s\n" % text)


class FetchSubtitlesNoSilentSuccessTest(unittest.TestCase):
    """2026-12 en-US 事故回归：rc=0 + 零文件不得当成功。"""

    def _fetch(self, folder: str, sub_langs: str, run_once, title: str = "Demo"):
        with mock.patch.object(subs, "ytdlp_cookie_args", return_value=[]):
            return subs.fetch_subtitles(
                ytdlp="yt-dlp",
                url="https://www.youtube.com/watch?v=test",
                folder=folder,
                title=title,
                sub_langs=sub_langs,
                run_once=run_once,
                run_retry=run_once,
                log=lambda *a, **k: None,
            )

    def test_no_requested_track_writes_failure_marker(self):
        calls = []

        def run_once(cmd):
            calls.append(cmd[cmd.index("--sub-langs") + 1])
            return 0, [NO_SUBS_LINE]

        with tempfile.TemporaryDirectory() as folder:
            made = self._fetch(folder, "en-US", run_once)
            self.assertEqual(made, [])
            # 先试 en-US，再退主语言码 en；仅此两轮，不落多语言包。
            self.assertEqual(calls, ["en-US", "en"])
            marker = os.path.join(folder, subs._FAILURE_MARKER)
            self.assertTrue(os.path.isfile(marker), "无字幕轨必须写失败标记")
            with open(marker, encoding="utf-8") as fh:
                text = fh.read()
            self.assertIn("en-US", text)
            self.assertIn("字幕获取失败", text)

    def test_region_tag_falls_back_to_base_language(self):
        seen = []

        def run_once(cmd):
            langs = cmd[cmd.index("--sub-langs") + 1]
            seen.append(langs)
            if langs == "en":
                _write_srt(folder, "Demo.en.srt")
                return 0, []
            return 0, [NO_SUBS_LINE]

        with tempfile.TemporaryDirectory() as folder:
            made = self._fetch(folder, "en-US", run_once)
            self.assertEqual(seen, ["en-US", "en"])
            self.assertEqual([os.path.basename(p) for p in made], ["Demo_en.srt"])
            self.assertTrue(os.path.isfile(os.path.join(folder, "Demo_en.srt")))
            self.assertFalse(
                os.path.exists(os.path.join(folder, subs._FAILURE_MARKER)))

    def test_existing_srt_is_not_marked_failed(self):
        def run_once(cmd):
            return 0, [NO_SUBS_LINE]

        with tempfile.TemporaryDirectory() as folder:
            _write_srt(folder, "Demo.en.srt")
            made = self._fetch(folder, "en", run_once)
            self.assertEqual(made, [])
            self.assertFalse(
                os.path.exists(os.path.join(folder, subs._FAILURE_MARKER)))

    def test_rate_limited_writes_429_marker(self):
        rate_limited = ("[download] Unable to download video subtitles: "
                        "HTTP Error 429: Too Many Requests")

        def run_once(cmd):
            return 1, ["ERROR: " + rate_limited]

        # 跳过真实退避睡眠与 Jina 网络兜底，只验文案与标记。
        with mock.patch.object(subs, "_SUB_RETRY_SLEEPS", ()), \
                mock.patch.object(subs, "_jina_fallback", lambda **kw: None):
            with tempfile.TemporaryDirectory() as folder:
                made = self._fetch(folder, "en", run_once)
                self.assertEqual(made, [])
                marker = os.path.join(folder, subs._FAILURE_MARKER)
                self.assertTrue(os.path.isfile(marker))
                with open(marker, encoding="utf-8") as fh:
                    text = fh.read()
                self.assertIn("429", text)
                self.assertIn("代理", text)


class NoRequestedSubsDetectTest(unittest.TestCase):
    def test_detects_ytdlp_info_line(self):
        self.assertTrue(subs._no_requested_subs([NO_SUBS_LINE]))
        self.assertTrue(subs._no_requested_subs(
            ["[youtube] x: Downloading webpage", NO_SUBS_LINE]))

    def test_ignores_other_lines(self):
        self.assertFalse(subs._no_requested_subs([]))
        self.assertFalse(subs._no_requested_subs(["[download] 100%"]))


if __name__ == "__main__":
    unittest.main()
