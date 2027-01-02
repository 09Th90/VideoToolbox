# -*- coding: utf-8 -*-
"""内核作业槽位回归：必须先释放 _job_mutex / 清空 active_job，再回作业终态包。

背景（2027-01-02 实测）：一校作业结束回包时仍持有 _job_mutex，流水线紧接着
启动二校，内核主循环收到 run_job 后 acquire(blocking=False) 失败并返回
「已有校准作业正在运行」，二校被误判为失败。本测试锁定回包时序。

运行：
    tools/python/python.exe -B -m unittest tests.test_kernel_host_job_slot -v
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BRIDGE_DIR = ROOT / "bridge"
if str(BRIDGE_DIR) not in sys.path:
    sys.path.insert(0, str(BRIDGE_DIR))

import kernel_host  # noqa: E402


class _FakeStore:
    def __init__(self, events):
        self.events = events

    def close(self):
        self.events.append("store.close")


class _FakeAgent:
    events = []
    fail_with = ""

    def __init__(self, **kwargs):
        self.session_id = "s-test"
        self.valid_tool_names = set()
        self.max_iterations = 1

    def _build_system_prompt(self, _=None):
        return "prompt"

    def run_conversation(self, **_kwargs):
        if self.fail_with:
            raise RuntimeError(self.fail_with)
        return {
            "final_response": "done",
            "completed": True,
            "failed": False,
            "session_id": "s-test",
            "tokens": {"input": 1, "output": 2},
        }

    def close(self):
        self.events.append("agent.close")


def _make_bridge(observed, events):
    bridge = object.__new__(kernel_host.KernelBridge)
    bridge.hermes_home = Path(tempfile.gettempdir())
    bridge._job_mutex = threading.Lock()
    bridge._job_mutex.acquire()
    bridge.active_job = None
    bridge.shutdown_requested = threading.Event()
    bridge.init_cfg = {
        "ai": {"baseUrl": "http://example.invalid/v1", "textModel": "m-test", "key": "sk-test-12345678"},
        "calib": {"webEnabled": True, "reasoningEffort": "low"},
        "hermes": {"backgroundReview": False},
    }
    bridge.redactor = types.SimpleNamespace(add_secret=lambda _key: None, scrub_text=lambda s: s)
    bridge.log_stderr = lambda _text: None
    bridge.emit_event = lambda *_a, **_k: None
    bridge._write_active_job = lambda _params, _merged: None
    bridge._clear_active_job = lambda: events.append("active_job.clear")
    bridge._cluster_plan = lambda _cfg: (False, [], "")
    bridge._memory_and_skill_stats = lambda: {}
    bridge._kb_library_root = lambda: Path(tempfile.gettempdir())

    def fake_reply(req_id, ok, **extra):
        observed.append({
            "id": req_id,
            "ok": ok,
            "lockedAtReply": bridge._job_mutex.locked(),
            "activeAtReply": bridge.active_job,
            "extra": extra,
        })
        events.append("reply")

    bridge.reply = fake_reply
    return bridge


class KernelHostJobSlotTest(unittest.TestCase):
    def setUp(self):
        self._old_run_agent = sys.modules.get("run_agent")
        self._old_persistence = sys.modules.get("persistence_assembly")
        run_agent = types.ModuleType("run_agent")
        run_agent.AIAgent = _FakeAgent
        sys.modules["run_agent"] = run_agent
        persistence = types.ModuleType("persistence_assembly")
        persistence.profile_scope = lambda **_kw: None
        persistence.open_persistence = lambda *_a, **_kw: _FakeStore(_FakeAgent.events)
        sys.modules["persistence_assembly"] = persistence
        _FakeAgent.fail_with = ""

    def tearDown(self):
        if self._old_run_agent is not None:
            sys.modules["run_agent"] = self._old_run_agent
        else:
            sys.modules.pop("run_agent", None)
        if self._old_persistence is not None:
            sys.modules["persistence_assembly"] = self._old_persistence
        else:
            sys.modules.pop("persistence_assembly", None)

    def _run_job(self, tmpdir):
        observed = []
        events = []
        bridge = _make_bridge(observed, events)
        rec = {
            "job_id": "job-ok",
            "req_id": 7,
            "done": False,
            "cancel_event": threading.Event(),
            "agent": None,
        }
        bridge.active_job = rec
        params = {
            "jobId": "job-ok",
            "prompt": "hi",
            "sourcePath": str(Path(tmpdir) / "src.srt"),
            "mode": "bi",
            "workDir": str(tmpdir),
            "outPath": str(Path(tmpdir) / "out.srt"),
            "sessionId": "s-test",
        }
        bridge._job_thread_main(rec, params)
        return bridge, rec, observed, events

    def test_success_reply_is_sent_after_job_slot_released(self):
        with tempfile.TemporaryDirectory(prefix="vt-kernel-slot-") as tmpdir:
            bridge, rec, observed, events = self._run_job(tmpdir)
        self.assertEqual(len(observed), 1)
        item = observed[0]
        self.assertEqual(item["id"], 7)
        self.assertTrue(item["ok"])
        # 关键不变量：回包时锁已释放、active_job 已清空、rec 已标记 done
        self.assertFalse(item["lockedAtReply"])
        self.assertIsNone(item["activeAtReply"])
        self.assertTrue(rec["done"])
        self.assertFalse(bridge._job_mutex.locked())
        self.assertIsNone(bridge.active_job)
        self.assertLess(events.index("active_job.clear"), events.index("reply"))

    def test_exception_reply_is_also_sent_after_job_slot_released(self):
        _FakeAgent.fail_with = "boom"
        with tempfile.TemporaryDirectory(prefix="vt-kernel-slot-") as tmpdir:
            bridge, rec, observed, _events = self._run_job(tmpdir)
        self.assertEqual(len(observed), 1)
        item = observed[0]
        self.assertFalse(item["ok"])
        self.assertIn("RuntimeError: boom", item["extra"]["error"])
        self.assertFalse(item["lockedAtReply"])
        self.assertIsNone(item["activeAtReply"])
        self.assertTrue(rec["done"])
        self.assertFalse(bridge._job_mutex.locked())
        self.assertIsNone(bridge.active_job)


if __name__ == "__main__":
    unittest.main()
