# -*- coding: utf-8 -*-
"""_player_daemon 离线行为单测（FakePlayer 不弹窗口）与弹幕零丢弃/波形禁下载测试。"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

import subtitle_editor_core as core  # noqa: E402
from features import _editor_service as esvc  # noqa: E402
from features import _player_daemon as pd  # noqa: E402

EMITTER = types.SimpleNamespace(log=lambda *a, **k: None, progress=lambda *a, **k: None)


class _FakePlayer:
    def __init__(self, path=None, pos=1.0):
        self.path = path
        self.time_pos = pos
        self.pause = True
        self.duration = 30.0
        self.container_fps = 24.0
        self.video_params = {"w": 1280, "h": 720, "aspect": 16 / 9}
        self.osd_dimensions = None
        self.commands = []

    def command(self, cmd, *args):
        self.commands.append((cmd,) + args)


def make_daemon(loaded_file, player, gen=1):
    d = object.__new__(pd.PlayerDaemon)
    d.mpv_lock = threading.RLock()
    d._media_gen = gen
    d._seen_gen = gen
    d._loaded_file = loaded_file
    d._sub_added = None
    d.stop_flag = threading.Event()
    d.child = 0
    d.player = player
    d.events = []
    d.events_lock = threading.Lock()

    def emit(ev):
        with d.events_lock:
            d.events.append(ev)
    d._emit = emit
    return d


class PollerGenLoadedTests(unittest.TestCase):
    def test_old_video_position_not_marked_loaded_for_new_target(self):
        target = os.path.abspath("new_target.mp4")
        old = os.path.abspath("old_video.mp4")
        fp = _FakePlayer(path=old, pos=5.0)
        d = make_daemon(target, fp, gen=1)
        d._seen_gen = 0
        with mock.patch.object(pd, "keep_child_on_top", lambda *a: None):
            t = threading.Thread(target=d._poller, daemon=True)
            t.start()
            try:
                time.sleep(0.18)
                with d.events_lock:
                    early = list(d.events)
                self.assertTrue(any(e.get("event") == "pos" and e["ms"] == -1 and e["loaded"] is False for e in early))
                self.assertFalse(any(e.get("event") == "pos" and e.get("loaded") is True for e in early))
                fp.path = target
                fp.time_pos = 0.123
                time.sleep(0.16)
            finally:
                d.stop_flag.set()
                t.join(timeout=2)
        self.assertFalse(t.is_alive())
        with d.events_lock:
            all_ev = list(d.events)
        self.assertTrue(any(e.get("event") == "pos" and e.get("loaded") is True and e["gen"] == 1 for e in all_ev))
        self.assertTrue(any(e.get("event") == "duration" and e["ms"] == 0 for e in all_ev))

    def test_sub_preview_pid_isolated_and_soft_failure(self):
        d = make_daemon(None, _FakePlayer(), gen=1)
        self.assertIn("vt_sub_preview_%d" % os.getpid(), d._sub_preview_path())
        tmp = tempfile.mkdtemp(prefix="vt_sub_off_")
        try:
            with mock.patch("tempfile.gettempdir", return_value=tmp):
                prev = d._sub_preview_path()
                ok = d._op_sub({"tracks": [{"cues": [{"startMs": 0, "endMs": 1000, "text": "hi"}], "style": None, "kind": "subtitle"}]})
                self.assertTrue(ok["attached"], ok)
                self.assertIn("delayedCount", ok)
                self.assertTrue(os.path.isfile(prev))
                with mock.patch("builtins.open", side_effect=OSError("disk full")):
                    bad = d._op_sub({"tracks": [{"cues": [{"startMs": 0, "endMs": 1000, "text": "hi"}], "style": None}]})
                self.assertFalse(bad["attached"])
                self.assertIn("disk full", bad["err"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class DanmakuAndWaveformTests(unittest.TestCase):
    def test_elastic_danmaku_renders_all_60_cues(self):
        cues = [core.Cue(1000, 12000, "超长测试弹幕文本" * 6 + str(i), "弹幕") for i in range(60)]
        ass, st = core.render_ass_tracks_ex(
            [{"cues": cues, "kind": "danmaku", "style": dict(core.ASS_DEFAULT_STYLE)}], (1920, 1080)
        )
        self.assertEqual((st["rendered"], st["total"]), (60, 60))
        self.assertEqual(ass.count("Dialogue:"), 60)
        tmp = tempfile.mkdtemp(prefix="vt_ass_out_")
        try:
            out = os.path.join(tmp, "out.ass")
            sres = esvc._op_editor_save(
                esvc._validate_save({
                    "file": out,
                    "cues": [{"startMs": c.start, "endMs": c.end, "text": c.text, "speaker": c.speaker} for c in cues],
                    "style": dict(core.ASS_DEFAULT_STYLE),
                    "mode": "export-ass", "meta": {"newline": "\r\n", "hasBom": False},
                }),
                EMITTER, time.monotonic() + 30,
            )
            self.assertEqual(sres["assStats"]["rendered"], 60)
            self.assertEqual(sres["assStats"]["total"], 60)
            raw = open(out, encoding="utf-8").read()
            self.assertEqual(raw.count("Dialogue:"), 60)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_waveform_ensure_disallows_download(self):
        with mock.patch("os.path.isfile", return_value=True):
            with mock.patch("core.download.deps.ensure_ffmpeg",
                            side_effect=RuntimeError("offline mode: download disabled")) as m_ff:
                with self.assertRaises(esvc.ServiceError) as ctx:
                    esvc._op_editor_waveform(
                        {"file": "any.mp4", "peaks_per_sec": 100}, EMITTER, time.monotonic() + 30
                    )
        self.assertEqual(ctx.exception.code, "waveform-failed")
        self.assertTrue(m_ff.called)
        self.assertIs(m_ff.call_args.kwargs.get("allow_download"), False)

    def test_mpv_loader_missing_dll_user_friendly_message(self):
        from features import _mpv_loader as ml
        with mock.patch.dict(os.environ, {"VT_DEV": ""}):
            with mock.patch.object(ml.os.path, "isfile", return_value=False):
                fn, err = ml.load_mpv(os.path.join(os.sep, "nonexistent_mpv_dir_xyz"))
        self.assertIsNone(fn)
        self.assertIn("重新安装", err)
        self.assertNotIn("download_open_source_deps", err)

