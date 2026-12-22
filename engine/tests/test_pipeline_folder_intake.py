# -*- coding: utf-8 -*-
"""文件夹递归接管单测（无 Qt / 无真实下载 / 无真实校准）。

运行（工作目录 engine/）：
    tools\\python\\python.exe -m unittest tests.test_pipeline_folder_intake -v

覆盖：
* 素材文件夹里的“视频信息.txt”（投稿信息 + 原简介里的频道/社交链接）不再被
  当成链接清单，不产生任何 kind="link" 任务，日志提示“跳过非链接文本”；
* 文件夹里整份都是裸链接的 .txt 仍然正常导入为链接任务；
* 显式选择 .txt 文件（add_input 单文件）行为不变：普通文本提示没有链接，
  纯链接清单照常建任务。
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

# 先把数据根锁定到临时目录，避免导入 pipeline 时触碰真实 data/。
os.environ.setdefault("VT_DATA_ROOT", tempfile.mkdtemp(prefix="vt_intake_test_"))

import video_toolbox as engine  # noqa: E402
from features.library import media_registry as mreg  # noqa: E402
from features.pipeline import pipeline as pl  # noqa: E402

BASE = "《엔드필드》 귀여움주의： 케르 이벤트 스토리 「내 소원은 벌꿀 와플」🍓2026.12.18 금"

SRT_KO = ("1\n00:00:00,000 --> 00:00:02,000\n안녕하세요\n\n"
          "2\n00:00:02,000 --> 00:00:04,000\n감사합니다\n\n")
SRT_ZH = ("1\n00:00:00,000 --> 00:00:02,000\n你好\n\n"
          "2\n00:00:02,000 --> 00:00:04,000\n谢谢\n\n")

VIDEO_INFO_TXT = """标题：{base}

源地址：
https://www.youtube.com/watch?v=SgKQwXG1xpI

来源：https://www.youtube.com/@미니보기

博主：Minimallow's Library

原简介：
-------------------------------------------------------------------------

⋆ youtube
https://www.youtube.com/@미니멜로

⋆ full
https://www.youtube.com/@미니보기

⋆ instagram
https://www.instagram.com/latteminy

⋆ chzzk
https://chzzk.id/mini

⋆ x
https://x.com/luyminy

⋆ cafe
https://cafe.naver.com/minimallow

⋆email
scon@scon.app

-------------------------------------------------------------------------

thank you, always

#minimallow #불사조 #미니멜로 #리액션

下载画质：1080p
下载时间：2026-12-21 20:44:46
""".format(base=BASE)

LINK_LIST_TXT = ("# 待下载链接\n"
                 "https://www.youtube.com/watch?v=aaaaaaaaaaa\n"
                 "\n"
                 "https://youtu.be/bbbbbbbbbbb\n")


def _write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


class FolderIntakeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vt_intake_")
        self.media_dir = os.path.join(self.tmp, "media")
        os.makedirs(self.media_dir, exist_ok=True)
        self.logs = []
        reg = mreg.MediaRegistry(dirs=[self.media_dir], poll_interval=0.3,
                                 use_watcher=False, settle_seconds=0.2)
        self.pipe = pl.Pipeline(
            reg, auto=False, ai_calib=False, workers=1,
            state_path=os.path.join(self.tmp, "pipeline_state.json"),
            log=self.logs.append, ignite_existing=False)

    def tearDown(self):
        try:
            self.pipe.close()
        except Exception:  # noqa: BLE001
            pass

    def _links(self):
        return [j for j in self.pipe.jobs.values() if j.kind == "link"]

    def test_metadata_txt_in_folder_is_skipped(self):
        """复刻本次素材目录：视频信息.txt 的原简介链接不再变成链接任务。"""
        folder = os.path.join(self.media_dir, BASE)
        _write(os.path.join(folder, BASE + ".mp4"), "fake mp4 bytes")
        _write(os.path.join(folder, BASE + ".srt"), SRT_KO)
        _write(os.path.join(folder, BASE + ".zh.srt"), SRT_ZH)
        _write(os.path.join(folder, "视频信息.txt"), VIDEO_INFO_TXT)
        with open(os.path.join(folder, "封面.jpg"), "wb") as fh:
            fh.write(b"\xff\xd8\xff\xd9")

        ids, message = self.pipe.add_inputs([folder])

        self.assertEqual(self._links(), [], "不应产生任何链接任务")
        self.assertTrue(ids, "本地字幕文件应正常入队")
        self.assertTrue(all(j.kind in ("video", "audio", "subtitle")
                            for j in self.pipe.jobs.values()))
        self.assertTrue(any(j.kind == "subtitle" for j in self.pipe.jobs.values()))
        self.assertEqual(len([j for j in self.pipe.jobs.values()
                              if j.kind == "subtitle" and j.name.endswith(".zh")]), 1)
        self.assertNotIn("未能加入", message)
        self.assertTrue(any("跳过非链接文本：视频信息.txt" in m for m in self.logs),
                        self.logs)
        self.assertFalse(any("[流水线] 新任务：http" in m for m in self.logs),
                         self.logs)

    def test_pure_link_list_txt_in_folder_still_imports(self):
        """整份都是裸链接的 txt 仍按链接清单导入。"""
        folder = os.path.join(self.media_dir, "links")
        _write(os.path.join(folder, "links.txt"), LINK_LIST_TXT)

        ids, message = self.pipe.add_inputs([folder])

        links = self._links()
        self.assertEqual(len(links), 2, message)
        self.assertEqual(sorted(j.url for j in links),
                         ["https://www.youtube.com/watch?v=aaaaaaaaaaa",
                          "https://youtu.be/bbbbbbbbbbb"])
        self.assertEqual(len(ids), 2)

    def test_explicit_txt_input_behaviour_unchanged(self):
        """显式选择单个 txt：行为保持原样（逐行取裸链接），不受文件夹过滤影响。"""
        # 纯普通文本（没有任何裸链接行）→ 提示没有有效链接
        plain_txt = os.path.join(self.tmp, "说明.txt")
        _write(plain_txt, "标题：测试\n来源：https://www.youtube.com/@x\n说明文字\n")
        ids, message = self.pipe.add_input(plain_txt)
        self.assertEqual(ids, [])
        self.assertEqual(message, "没有找到有效的 http(s) 视频链接")
        self.assertEqual(self._links(), [])

        # 纯链接清单 → 照常建任务
        list_txt = os.path.join(self.tmp, "links.txt")
        _write(list_txt, LINK_LIST_TXT)
        ids, message = self.pipe.add_input(list_txt)
        self.assertEqual(len(ids), 2, message)
        self.assertEqual(len(self._links()), 2)

        # 视频信息.txt 显式选择：仍旧按裸链接行导入（7 条），与修复前一致
        info_txt = os.path.join(self.tmp, "视频信息.txt")
        _write(info_txt, VIDEO_INFO_TXT)
        ids, message = self.pipe.add_input(info_txt)
        self.assertEqual(len(ids), 7, message)
        self.assertEqual(len(self._links()), 9)


class LinkListHelperTest(unittest.TestCase):
    def test_bare_link_line(self):
        self.assertTrue(pl._is_bare_link_line("https://youtu.be/abc"))
        self.assertTrue(pl._is_bare_link_line("http://example.com/watch?v=1"))
        self.assertFalse(pl._is_bare_link_line("来源：https://www.youtube.com/@x"))
        self.assertFalse(pl._is_bare_link_line("⋆ https://x.com/y"))
        self.assertFalse(pl._is_bare_link_line("https://x.com/y 说明文字"))

    def test_looks_like_link_list(self):
        self.assertTrue(pl._looks_like_link_list(LINK_LIST_TXT))
        self.assertFalse(pl._looks_like_link_list(VIDEO_INFO_TXT))
        self.assertFalse(pl._looks_like_link_list(""))
        self.assertFalse(pl._looks_like_link_list("# 只有注释\n\n"))


if __name__ == "__main__":
    unittest.main()