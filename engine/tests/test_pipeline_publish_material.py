# -*- coding: utf-8 -*-
"""流水线「发布素材」阶段改用引擎 publish_material 的回归测试。

运行：
    tools\\python\\python.exe -B -m unittest tests.test_pipeline_publish_material -v
"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_publish_material_test_")

from features.pipeline import pipeline  # noqa: E402


def _read_text(path):
    with open(path, encoding="utf-8-sig") as fh:
        return fh.read()


class PublishStageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-pub-stage-")
        self.dir = self.tmp.name
        self.work = os.path.join(self.dir, "work")
        os.makedirs(self.work)
        self.video_dir = os.path.join(self.dir, "video")
        os.makedirs(self.video_dir)
        self.src = os.path.join(self.work, "demo.calib.srt")
        with open(self.src, "w", encoding="utf-8") as fh:
            fh.write("1\n00:00:00,000 --> 00:00:02,000\n你好\n")
        self.logs = []

    def tearDown(self):
        self.tmp.cleanup()

    def _job(self):
        job = pipeline.Job("j1", "demo", self.video_dir, kind="subtitle")
        job.stage_out = lambda key: self.src if key in (pipeline.STAGE_CALIB1, pipeline.STAGE_CALIB2) else ""
        job.final_video = lambda: ""
        return job

    def _ctx(self):
        return SimpleNamespace(
            ai_enabled=lambda: True,
            work_dir=lambda _job: self.work,
            log=self.logs.append,
        )

    def test_publish_stage_calls_generate_material_and_writes_code_tags(self):
        out_dir = os.path.join(self.work, "demo_素材")

        def fake_generate(srt, video=None, out=None, log=None):
            os.makedirs(out, exist_ok=True)
            with open(os.path.join(out, "投稿信息.txt"), "w", encoding="utf-8") as fh:
                fh.write("中文标题：测试标题\n")
            return {
                "ok": True,
                "folder": os.path.realpath(out),
                "title": "测试标题",
                "tags": ["鸣潮", " reaction ", "", "剧情"],
                "chapters": [{"start": 0, "title": "开场"},
                             {"start": 65.4, "title": "第二段"}],
                "desc": "简介",
            }

        job = self._job()
        ctx = self._ctx()
        with mock.patch.object(pipeline._publish_material, "generate_material",
                               side_effect=fake_generate) as gen:
            folder = pipeline._stage_publish_run(job, ctx)
        gen.assert_called_once()
        kwargs = gen.call_args.kwargs
        self.assertEqual(kwargs["srt"], self.src)
        self.assertIsNone(kwargs["video"])
        self.assertEqual(os.path.realpath(folder), os.path.realpath(out_dir))
        code = _read_text(os.path.join(out_dir, "code.txt"))
        self.assertIn("00:00:00 开场", code)
        self.assertIn("00:01:05 第二段", code)
        tags = _read_text(os.path.join(out_dir, "tags.txt")).splitlines()
        self.assertEqual(tags, ["鸣潮", "reaction", "剧情"])
        # 素材写回原片目录
        back = os.path.join(self.video_dir, "demo_素材")
        self.assertTrue(os.path.isfile(os.path.join(back, "code.txt")))
        self.assertTrue(os.path.isfile(os.path.join(back, "tags.txt")))
        self.assertTrue(os.path.isfile(os.path.join(back, "投稿信息.txt")))
        # 二次调用命中复用，不再请求 AI
        with mock.patch.object(pipeline._publish_material, "generate_material",
                               side_effect=AssertionError("should reuse")) as gen2:
            again = pipeline._stage_publish_run(job, ctx)
        self.assertEqual(os.path.realpath(again), os.path.realpath(folder))
        gen2.assert_not_called()

    def test_publish_stage_propagates_generate_failure(self):
        job = self._job()
        ctx = self._ctx()
        with mock.patch.object(pipeline._publish_material, "generate_material",
                               return_value={"ok": False, "error": "AI 调用失败：限流"}):
            with self.assertRaises(RuntimeError) as cm:
                pipeline._stage_publish_run(job, ctx)
        self.assertIn("发布素材生成失败：AI 调用失败：限流", str(cm.exception))
        # 失败不写复用标记：下次重试仍会重新生成
        self.assertFalse(os.path.isfile(os.path.join(self.work, "demo_素材", "投稿信息.txt")))

    def test_publish_stage_skips_when_ai_disabled(self):
        job = self._job()
        ctx = self._ctx()
        ctx.ai_enabled = lambda: False
        with self.assertRaises(pipeline.SkipStage) as cm:
            pipeline._stage_publish_run(job, ctx)
        self.assertEqual(cm.exception.no_content, False)

    def test_write_publish_code_tags_rounding(self):
        out = os.path.join(self.dir, "manual")
        pipeline._write_publish_code_tags(out, {
            "tags": ["a", "b"],
            "chapters": [{"start": 59.6, "title": " minute"}, {"start": 3600, "title": "hour"}],
        })
        code = _read_text(os.path.join(out, "code.txt")).splitlines()
        self.assertEqual(code, ["00:01:00 minute", "01:00:00 hour"])


if __name__ == "__main__":
    unittest.main()
