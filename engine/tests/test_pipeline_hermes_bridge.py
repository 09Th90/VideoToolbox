# -*- coding: utf-8 -*-
"""流水线内置 Hermes 校准桥与双向调用帧回归测试。

覆盖：
* ``_pipeline_daemon.MainCallBridge``：pipeline:call 发帧 / callResp 唤醒 /
  error 归一化 / 超时 / 取消 / 关闭唤醒 / 非阻塞 send；
* ``pipeline._run_hermes_calib_round``：桥不可用报错、busy 等待重试、参数
  映射（R1/R2）、运行中块进度同步、done 返回、failed/cancelled/未知状态、
  取消事件触发与 finally 清理；
* daemon ``_map_job``：优先暴露内置 Hermes 的 planTotal/committed。

运行：
    tools\\python\\python.exe -B -m unittest tests.test_pipeline_hermes_bridge -v
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

os.environ["VT_DATA_ROOT"] = tempfile.mkdtemp(prefix="vt_hermes_bridge_test_")

from features import _pipeline_daemon as daemon_mod  # noqa: E402
from features.pipeline import pipeline  # noqa: E402

MainCallBridge = daemon_mod.MainCallBridge


class MainCallBridgeTest(unittest.TestCase):
    def test_call_emits_frame_and_resolves_ok(self):
        frames = []
        logs = []
        bridge = MainCallBridge(frames.append, logs.append)
        box = {}

        def worker():
            box["resp"] = bridge.call("calib.round.status", {"jobId": "h1"}, timeout=3.0)

        thread = threading.Thread(target=worker)
        thread.start()
        deadline = time.monotonic() + 2.0
        while not frames and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(len(frames), 1)
        frame = frames[0]
        self.assertEqual(frame["type"], "pipeline:call")
        self.assertEqual(frame["method"], "calib.round.status")
        self.assertEqual(frame["params"], {"jobId": "h1"})
        self.assertTrue(frame["id"])
        bridge.resolve_call({"type": "pipeline:callResp", "id": frame["id"],
                             "ok": True, "result": {"state": "running"}})
        thread.join(2.0)
        self.assertFalse(thread.is_alive())
        self.assertEqual(box["resp"], {"ok": True, "result": {"state": "running"}})

    def test_error_response_is_normalized(self):
        frames = []
        bridge = MainCallBridge(frames.append)
        box = {}

        def worker():
            box["resp"] = bridge.call("calib.round.start", {}, timeout=3.0)

        thread = threading.Thread(target=worker)
        thread.start()
        deadline = time.monotonic() + 2.0
        while not frames and time.monotonic() < deadline:
            time.sleep(0.01)
        bridge.resolve_call({"type": "pipeline:callResp", "id": frames[0]["id"],
                             "ok": False, "error": {"code": "busy", "message": "忙"}})
        thread.join(2.0)
        self.assertEqual(box["resp"], {"ok": False, "error": {"code": "busy", "message": "忙"}})

    def test_timeout_returns_structured_error(self):
        frames = []
        bridge = MainCallBridge(frames.append)
        started = time.monotonic()
        resp = bridge.call("calib.round.status", {}, timeout=0.05)
        self.assertLess(time.monotonic() - started, 2.0)
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["error"]["code"], "timeout")
        self.assertEqual(len(frames), 1)

    def test_cancel_event_pre_set_returns_cancelled_without_emitting(self):
        frames = []
        bridge = MainCallBridge(frames.append)
        cancel = threading.Event()
        cancel.set()
        resp = bridge.call("calib.round.start", {}, timeout=1.0, cancel_event=cancel)
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["error"]["code"], "cancelled")
        self.assertEqual(frames, [])

    def test_close_wakes_pending_waiter(self):
        frames = []
        bridge = MainCallBridge(frames.append)
        box = {}

        def worker():
            box["resp"] = bridge.call("calib.round.start", {}, timeout=10.0)

        thread = threading.Thread(target=worker)
        thread.start()
        deadline = time.monotonic() + 2.0
        while not frames and time.monotonic() < deadline:
            time.sleep(0.01)
        bridge.close("关闭")
        thread.join(2.0)
        self.assertFalse(thread.is_alive())
        self.assertFalse(box["resp"]["ok"])
        self.assertEqual(box["resp"]["error"]["code"], "closed")
        self.assertIn("关闭", box["resp"]["error"]["message"])

    def test_send_is_non_blocking_and_unknown_resp_ignored(self):
        frames = []
        bridge = MainCallBridge(frames.append)
        call_id = bridge.send("calib.round.cancel", {"jobId": "h1"})
        self.assertTrue(call_id)
        self.assertEqual(frames[0]["type"], "pipeline:call")
        self.assertEqual(frames[0]["method"], "calib.round.cancel")
        # 无等待项时收到响应直接忽略，不抛异常
        bridge.resolve_call({"type": "pipeline:callResp", "id": call_id, "ok": True, "result": {}})


class FakeBridge:
    def __init__(self, handler):
        self.handler = handler
        self.calls = []
        self.sent = []

    def call(self, method, params=None, timeout=10.0, cancel_event=None):
        self.calls.append((method, dict(params or {}), timeout))
        return self.handler(method, dict(params or {}), len(self.calls))

    def send(self, method, params=None):
        self.sent.append((method, dict(params or {})))
        return "sent-1"


class HermesCalibRoundTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="vt-hermes-round-")
        self.dir = self.tmp.name
        self.src = os.path.join(self.dir, "source.srt")
        with open(self.src, "w", encoding="utf-8") as fh:
            fh.write("1\n00:00:00,000 --> 00:00:01,000\nHello\n")
        self.out = os.path.join(self.dir, "demo.calib.srt")
        with open(self.out, "w", encoding="utf-8") as fh:
            fh.write("1\n00:00:00,000 --> 00:00:01,000\n你好\n")
        self.logs = []

    def tearDown(self):
        self.tmp.cleanup()

    def _job(self):
        job = pipeline.Job("j1", "demo", self.dir, kind="subtitle", source_path=self.src)
        job.calib_mode = "DETECT=bi"
        return job

    def _ctx(self, bridge):
        return SimpleNamespace(
            pipeline=SimpleNamespace(calib_bridge=bridge),
            cancel=threading.Event(),
            log=self.logs.append,
            work_dir=lambda _job: self.dir,
        )

    def test_missing_bridge_raises_clear_error(self):
        job = self._job()
        ctx = self._ctx(None)
        with self.assertRaises(RuntimeError) as cm:
            pipeline._run_hermes_calib_round(job, ctx, self.src, "R1", self.out)
        self.assertIn("桌面应用内置 Hermes", str(cm.exception))

    def test_busy_retry_and_status_progress_then_done(self):
        def handler(method, params, _n):
            if method == "calib.round.start":
                if not getattr(handler, "started", False):
                    handler.started = True
                    return {"ok": False, "error": {"code": "busy", "message": "内核正忙"}}
                return {"ok": True, "result": {"jobId": "hermes-9", "outPath": self.out}}
            if method == "calib.round.status":
                seq = getattr(handler, "status_n", 0) + 1
                handler.status_n = seq
                if seq == 1:
                    return {"ok": True, "result": {"jobId": "hermes-9", "state": "running",
                                                    "planTotal": 5, "committed": 2}}
                return {"ok": True, "result": {"jobId": "hermes-9", "state": "done",
                                                "planTotal": 5, "committed": 5,
                                                "outPath": self.out}}
            raise AssertionError("unexpected call " + method)

        bridge = FakeBridge(handler)
        job = self._job()
        seen_progress = []

        orig_call = bridge.call

        def spy(method, params=None, timeout=10.0, cancel_event=None):
            if method == "calib.round.status":
                seen_progress.append((job.active_calib_chunks, job.active_calib_commits,
                                      job.active_lineage_id))
            return orig_call(method, params, timeout=timeout, cancel_event=cancel_event)

        bridge.call = spy
        ctx = self._ctx(bridge)
        # 缩短 busy 等待，避免测试白等 1 秒仍保持真实逻辑
        with mock.patch.object(pipeline, "_sleep_cancelable", side_effect=lambda _ev, _s: False):
            result = pipeline._run_hermes_calib_round(job, ctx, self.src, "R1", self.out)
        self.assertEqual(os.path.abspath(result), os.path.abspath(self.out))
        start_calls = [c for c in bridge.calls if c[0] == "calib.round.start"]
        self.assertEqual(len(start_calls), 2)
        params = start_calls[1][1]
        self.assertEqual(params["sourcePath"], os.path.abspath(self.src))
        self.assertEqual(params["rootPath"], os.path.abspath(self.src))
        self.assertEqual(params["mode"], "bi")
        self.assertEqual(params["outPath"], os.path.abspath(self.out))
        self.assertEqual(params["pass"], 1)
        self.assertEqual(params["round"], "R1")
        self.assertEqual(params["jobId"], "j1")
        self.assertEqual(params["jobName"], "demo")
        # 第一次状态查询返回后已同步进度；第二次查询前快照为 2/5
        self.assertEqual(seen_progress[0], (0, 0, "hermes-9"))
        self.assertEqual(seen_progress[1], (5, 2, "hermes-9"))
        # finally：作业清空、进度归零
        self.assertEqual(job.active_lineage_id, "")
        self.assertEqual(job.active_calib_chunks, 0)
        self.assertEqual(job.active_calib_commits, 0)
        self.assertEqual(job.calib_mode, "bi")
        text = "\n".join(self.logs)
        self.assertIn("内核正忙", text)
        self.assertEqual(text.count("内核正忙"), 1)
        self.assertIn("已提交校准作业 hermes-9", text)
        # done 不再发 cancel
        self.assertFalse(any(c[0] == "calib.round.cancel" for c in bridge.calls))

    def test_r2_pass_and_detect_mode(self):
        def handler(method, params, _n):
            if method == "calib.round.start":
                return {"ok": True, "result": {"jobId": "hermes-r2", "outPath": self.out}}
            return {"ok": True, "result": {"jobId": "hermes-r2", "state": "done",
                                            "planTotal": 1, "committed": 1, "outPath": self.out}}

        bridge = FakeBridge(handler)
        job = self._job()
        job.calib_mode = ""
        ctx = self._ctx(bridge)
        with mock.patch.object(pipeline, "_detect_calib_mode", return_value="pgr-en") as detect:
            result = pipeline._run_hermes_calib_round(job, ctx, self.src, "R2", self.out)
        detect.assert_called_once_with(self.src)
        self.assertEqual(job.calib_mode, "pgr-en")
        self.assertEqual(os.path.abspath(result), os.path.abspath(self.out))
        start = [c for c in bridge.calls if c[0] == "calib.round.start"][0][1]
        self.assertEqual(start["pass"], 2)
        self.assertEqual(start["round"], "R2")
        self.assertEqual(start["mode"], "pgr-en")
        self.assertIn("二校", "\n".join(self.logs))

    def test_failed_status_raises_and_clears_state(self):
        def handler(method, params, _n):
            if method == "calib.round.start":
                return {"ok": True, "result": {"jobId": "hermes-f", "outPath": self.out}}
            return {"ok": True, "result": {"jobId": "hermes-f", "state": "failed",
                                            "error": "模型限流"}}

        bridge = FakeBridge(handler)
        job = self._job()
        ctx = self._ctx(bridge)
        with self.assertRaises(RuntimeError) as cm:
            pipeline._run_hermes_calib_round(job, ctx, self.src, "R1", self.out)
        self.assertIn("内置 Hermes 校准失败：模型限流", str(cm.exception))
        self.assertEqual(job.active_lineage_id, "")
        self.assertFalse(any(c[0] == "calib.round.cancel" for c in bridge.calls))

    def test_status_cancelled_variants(self):
        for error, expected in (("", "用户已取消"), ("已取消", "用户已取消"),
                                ("内核被重启", "内置 Hermes 校准被取消：内核被重启")):
            with self.subTest(error=error):
                def handler(method, params, _n, error=error):
                    if method == "calib.round.start":
                        return {"ok": True, "result": {"jobId": "hermes-c"}}
                    return {"ok": True, "result": {"jobId": "hermes-c", "state": "cancelled",
                                                    "error": error}}

                bridge = FakeBridge(handler)
                job = self._job()
                ctx = self._ctx(bridge)
                with self.assertRaises(RuntimeError) as cm:
                    pipeline._run_hermes_calib_round(job, ctx, self.src, "R1", self.out)
                self.assertEqual(str(cm.exception), expected)
                self.assertEqual(job.active_lineage_id, "")

    def test_cancel_event_during_run_requests_cancel_in_finally(self):
        cancel = threading.Event()

        def handler(method, params, n):
            if method == "calib.round.start":
                return {"ok": True, "result": {"jobId": "hermes-x"}}
            cancel.set()
            return {"ok": True, "result": {"jobId": "hermes-x", "state": "running"}}

        bridge = FakeBridge(handler)
        job = self._job()
        ctx = self._ctx(bridge)
        ctx.cancel = cancel
        with self.assertRaises(RuntimeError) as cm:
            pipeline._run_hermes_calib_round(job, ctx, self.src, "R1", self.out)
        self.assertEqual(str(cm.exception), "用户已取消")
        cancel_calls = [c for c in bridge.calls if c[0] == "calib.round.cancel"]
        self.assertEqual(len(cancel_calls), 1)
        self.assertEqual(cancel_calls[0][1], {"jobId": "hermes-x"})
        self.assertEqual(job.active_lineage_id, "")

    def test_start_failure_message(self):
        bridge = FakeBridge(lambda method, params, n: {
            "ok": False, "error": {"code": "invalid-mode", "message": "未知片源模式"}})
        job = self._job()
        ctx = self._ctx(bridge)
        with self.assertRaises(RuntimeError) as cm:
            pipeline._run_hermes_calib_round(job, ctx, self.src, "R1", self.out)
        self.assertIn("内置 Hermes 校准启动失败：未知片源模式", str(cm.exception))
        self.assertEqual(job.active_lineage_id, "")

    def test_bridge_notify_cancel_is_non_blocking_send(self):
        bridge = FakeBridge(lambda *_a: {"ok": True, "result": {}})
        fake_pipe = SimpleNamespace(
            calib_bridge=bridge, _log=lambda *_a: None)
        job = self._job()
        job.active_lineage_id = "hermes-q"
        pipeline.Pipeline._notify_calib_cancel(fake_pipe, job)
        self.assertEqual(bridge.sent, [("calib.round.cancel", {"jobId": "hermes-q"})])
        self.assertEqual(bridge.calls, [])


class DaemonHermesProgressTest(unittest.TestCase):
    def test_map_job_prefers_live_hermes_progress(self):
        live = SimpleNamespace(progress=0.0, active_calib_chunks=7, active_calib_commits=3)
        d = SimpleNamespace(
            pipe_mod=pipeline,
            pipe=SimpleNamespace(get_job=lambda jid: live if jid == "j1" else None),
            _chunk_stats=lambda _lineage: {"chunkDone": 0, "chunkTotal": 0,
                                           "cueDone": 0, "cueTotal": 0},
        )
        mapped = daemon_mod.PipelineDaemon._map_job(d, {
            "id": "j1", "name": "demo", "kind": "subtitle", "chain": [],
            "stages": {}, "active_lineage_id": "hermes-1",
        })
        self.assertEqual(mapped["chunkTotal"], 7)
        self.assertEqual(mapped["chunkDone"], 3)

    def test_map_job_falls_back_when_no_live_plan(self):
        live = SimpleNamespace(progress=0.0, active_calib_chunks=0, active_calib_commits=0)
        d = SimpleNamespace(
            pipe_mod=pipeline,
            pipe=SimpleNamespace(get_job=lambda _jid: live),
            _chunk_stats=lambda _lineage: {"chunkDone": 4, "chunkTotal": 9,
                                           "cueDone": 10, "cueTotal": 20},
        )
        mapped = daemon_mod.PipelineDaemon._map_job(d, {
            "id": "j1", "name": "demo", "kind": "subtitle", "chain": [],
            "stages": {}, "active_lineage_id": "old-lineage",
        })
        self.assertEqual(mapped["chunkTotal"], 9)
        self.assertEqual(mapped["chunkDone"], 4)


if __name__ == "__main__":
    unittest.main()
