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

    def test_publish_stage_passes_bridge_chat_and_uses_current_settings_channel(self):
        class FakeBridge:
            def __init__(self):
                self.calls = []

            def call(self, method, params, timeout=None, cancel_event=None):
                self.calls.append((method, params, timeout))
                if method == "ai.chat":
                    return {"ok": True, "result": {"content": '{"title":"桥接标题"}'}}
                return {"ok": False, "error": {"code": "unexpected", "message": method}}

        bridge = FakeBridge()
        job = self._job()
        ctx = self._ctx()
        ctx.pipeline = SimpleNamespace(calib_bridge=bridge)
        ctx.cancel = None
        out_dir = os.path.join(self.work, "demo_素材")
        seen = {}

        def fake_generate(srt, video=None, out=None, log=None, chat=None):
            seen["chat"] = chat
            content = chat("生成发布素材", system="系统提示", max_tokens=1234)
            seen["content"] = content
            os.makedirs(out, exist_ok=True)
            with open(os.path.join(out, "投稿信息.txt"), "w", encoding="utf-8") as fh:
                fh.write("中文标题：桥接标题\n")
            return {
                "ok": True,
                "folder": os.path.realpath(out),
                "title": "桥接标题",
                "tags": ["鸣潮"],
                "chapters": [{"start": 0, "title": "开场"}],
            }

        with mock.patch.object(pipeline._publish_material, "generate_material",
                               side_effect=fake_generate) as gen:
            folder = pipeline._stage_publish_run(job, ctx)
        self.assertIsNotNone(seen["chat"])
        self.assertEqual(seen["content"], '{"title":"桥接标题"}')
        self.assertEqual(os.path.realpath(folder), os.path.realpath(out_dir))
        ai_calls = [c for c in bridge.calls if c[0] == "ai.chat"]
        self.assertEqual(len(ai_calls), 1)
        _method, params, timeout = ai_calls[0]
        self.assertEqual(params["prompt"], "生成发布素材")
        self.assertEqual(params["system"], "系统提示")
        self.assertEqual(params["maxTokens"], 1234)
        self.assertEqual(timeout, 330.0)
        self.assertEqual(gen.call_args.kwargs["chat"].__name__, "_chat")

    def test_publish_bridge_chat_surfaces_401_and_does_not_fallback_to_legacy_ai(self):
        class ErrorBridge:
            def call(self, method, params, timeout=None, cancel_event=None):
                return {
                    "ok": False,
                    "error": {
                        "code": "ai-call-failed",
                        "message": "HTTP 401: 令牌已过期或验证不正确",
                    },
                }

        job = self._job()
        ctx = self._ctx()
        ctx.pipeline = SimpleNamespace(calib_bridge=ErrorBridge())
        ctx.cancel = None

        def fake_generate(srt, video=None, out=None, log=None, chat=None):
            try:
                chat("生成发布素材")
            except Exception as exc:  # noqa: BLE001
                return {"ok": False, "error": f"AI 调用失败：{exc}"}
            return {"ok": True, "folder": out, "title": "x", "tags": [], "chapters": []}

        with mock.patch.object(pipeline._publish_material, "generate_material",
                               side_effect=fake_generate), \
                mock.patch("core.calibrate.ai.calib_ai_chat",
                           side_effect=AssertionError("不得回退旧配置")), \
                mock.patch.object(pipeline._publish_material, "calib_ai_chat",
                                  create=True, side_effect=AssertionError("不得回退旧配置")):
            with self.assertRaises(RuntimeError) as cm:
                pipeline._stage_publish_run(job, ctx)
        self.assertIn("发布素材生成失败：AI 调用失败：HTTP 401", str(cm.exception))
        self.assertFalse(os.path.isfile(os.path.join(self.work, "demo_素材", "投稿信息.txt")))

    def test_publish_stage_skips_when_ai_disabled(self):
        job = self._job()
        ctx = self._ctx()
        ctx.ai_enabled = lambda: False
        with self.assertRaises(pipeline.SkipStage) as cm:
            pipeline._stage_publish_run(job, ctx)
        self.assertEqual(cm.exception.no_content, False)

    def test_context_ai_enabled_queries_bridge_status(self):
        class StatusBridge:
            def __init__(self, enabled):
                self.enabled = enabled
                self.methods = []

            def call(self, method, params, timeout=None, cancel_event=None):
                self.methods.append(method)
                if method == "ai.status":
                    return {"ok": True, "result": {"enabled": self.enabled}}
                return {"ok": False, "error": {"code": "unexpected", "message": method}}

        ctx = pipeline.Ctx.__new__(pipeline.Ctx)
        ctx.cancel = None
        ctx.pipeline = SimpleNamespace(ai_calib=True, calib_bridge=StatusBridge(False))
        self.assertFalse(pipeline.Ctx.ai_enabled(ctx))
        self.assertEqual(ctx.pipeline.calib_bridge.methods, ["ai.status"])
        ctx.pipeline.calib_bridge = StatusBridge(True)
        self.assertTrue(pipeline.Ctx.ai_enabled(ctx))
        ctx.pipeline.ai_calib = False
        self.assertFalse(pipeline.Ctx.ai_enabled(ctx))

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
