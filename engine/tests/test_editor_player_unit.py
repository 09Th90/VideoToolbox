# -*- coding: utf-8 -*-
"""字幕编辑修复回归单测（纯离线、无 Win32 窗口、无外网、数据根全隔离）。

运行：
    tools\\python\\python.exe -m unittest tests.test_editor_player_unit -v
"""
from __future__ import annotations

import json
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
from core.download import deps  # noqa: E402
from features import _player_daemon as pd  # noqa: E402

EMITTER = types.SimpleNamespace(
    log=lambda msg, level="dim": None,
    progress=lambda *a, **k: None,
)


def cue(ms_start, ms_end, text, spk=""):
    return core.Cue(ms_start, ms_end, text, spk)


def transform(cues, action):
    return esvc._op_editor_transform(
        {"cues": cues, "action": esvc._validate_action(action)},
        EMITTER, time.monotonic() + 30,
    )


class TransformInvariantTests(unittest.TestCase):
    def test_set_boundary_sorts_and_indexmap_tracks_identity(self):
        cues = [cue(1000, 5000, "A"), cue(3000, 8000, "B"), cue(2000, 2600, "C")]
        res = transform(cues, {"type": "set-boundary", "index": 2, "which": "start", "ms": 400})
        self.assertEqual([c["startMs"] for c in res["cues"]], [400, 1000, 3000])
        self.assertEqual(len(res["indexMap"]), 3)
        for old_idx, item in enumerate(cues):
            mapped = res["indexMap"][old_idx]
            self.assertEqual(res["cues"][mapped]["text"], item.text)

    def test_shift_reorder_indexmap_prevents_wrong_delete(self):
        cues = [cue(1000, 2000, "A"), cue(3000, 4000, "B"), cue(5000, 6000, "C")]
        res = transform(cues, {"type": "shift", "indices": [0], "deltaMs": 3500})
        texts_after = [c["text"] for c in res["cues"]]
        self.assertEqual(texts_after, ["B", "A", "C"])
        new_idx_of_a = res["indexMap"][0]
        self.assertEqual(res["cues"][new_idx_of_a]["text"], "A")
        dto_cues = res["cues"]
        engine_cues = [core.Cue(c["startMs"], c["endMs"], c["text"], c["speaker"]) for c in dto_cues]
        res2 = transform(engine_cues, {"type": "delete", "indices": [new_idx_of_a]})
        self.assertEqual([c["text"] for c in res2["cues"]], ["B", "C"])
        self.assertEqual(res2["indexMap"], [0, -1, 1])

    def test_merge_indexmap_maps_all_merged_sources(self):
        cues = [cue(1000, 1500, "A"), cue(2000, 2500, "B"), cue(3000, 4000, "C")]
        res = transform(cues, {"type": "merge", "indices": [0, 2], "sep": " "})
        self.assertEqual(len(res["cues"]), 2)
        merged_pos = res["extra"]["index"]
        self.assertEqual(res["cues"][merged_pos]["text"], "A C")
        self.assertEqual(res["indexMap"][0], merged_pos)
        self.assertEqual(res["indexMap"][2], merged_pos)

    def test_fix_overlaps_reports_remaining_honestly(self):
        cues = [cue(0, 5000, "A"), cue(30, 6000, "B")]
        res = transform(cues, {"type": "fix-overlaps", "gapMs": 1})
        self.assertFalse(res["changed"])
        self.assertEqual(res["extra"]["remaining"], 2)
        self.assertEqual([(c["startMs"], c["endMs"]) for c in res["cues"]], [(0, 5000), (30, 6000)])
        res2 = transform([cue(1000, 4000, "A"), cue(3800, 8000, "B")],
                         {"type": "fix-overlaps", "gapMs": 1})
        self.assertTrue(res2["changed"])
        self.assertEqual(res2["label"], "修复重叠")
        self.assertEqual(res2["extra"]["remaining"], 0)
        self.assertEqual(res2["cues"][0]["endMs"], 3799)

    def test_stats_overlaps_counts_all_participants_and_zero_threshold(self):
        st = core.stats([cue(0, 60000, "a"), cue(2000, 3000, "b"), cue(4000, 5000, "c"), cue(10000, 10020, "d")])
        self.assertEqual(st["overlaps"], 4)
        self.assertEqual(st["zero"], 1)


class LoadSaveContractTests(unittest.TestCase):
    def setUp(self):
        if not os.path.isdir(tempfile.gettempdir()):
            tempfile.tempdir = None
        self.tmp = tempfile.mkdtemp(prefix="vt_edit_fix_")
        self.patcher = mock.patch.object(esvc, "_resolve_data_root", return_value=self.tmp)
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _load(self, path, kind=None):
        p = esvc._validate_load({"file": path, "kind": kind})
        return esvc._op_editor_load(p, EMITTER, time.monotonic() + 30)

    def _expect_load_err(self, path, kind=None, code="load-failed"):
        with self.assertRaises(esvc.ServiceError) as ctx:
            self._load(path, kind)
        self.assertEqual(ctx.exception.code, code)

    def test_binary_and_non_subtitle_files_fail_loudly(self):
        png = os.path.join(self.tmp, "shot.png")
        open(png, "wb").write(b"\x89PNG\r\n\x1a\n" + b"\x00" * 128)
        self._expect_load_err(png)
        fake_mp4 = os.path.join(self.tmp, "fake.mp4")
        open(fake_mp4, "wb").write(b"\x00\x00\x00\x18ftypmp42" + b"\x01" * 16000)
        self._expect_load_err(fake_mp4)
        txt = os.path.join(self.tmp, "notes.txt")
        open(txt, "w", encoding="utf-8").write("hello\nworld\njust text\n")
        self._expect_load_err(txt)

    def test_kind_filter_and_empty_srt_and_meta_keys(self):
        j = os.path.join(self.tmp, "chat.json")
        open(j, "w", encoding="utf-8").write("[]")
        self._expect_load_err(j, kind="subtitle")
        srt = os.path.join(self.tmp, "empty.srt")
        open(srt, "w", encoding="utf-8").write("")
        self._expect_load_err(srt, kind="danmaku")
        res = self._load(srt, kind="subtitle")
        self.assertEqual(res["kind"], "subtitle")
        self.assertEqual(res["cues"], [])
        self.assertEqual(set(res["meta"].keys()),
                         {"encoding", "newline", "hasBom", "path", "skippedLines"})

    def test_per_track_style_sidecar_does_not_touch_global(self):
        s1 = os.path.join(self.tmp, "ep1.srt")
        s2 = os.path.join(self.tmp, "ep2.srt")
        srt_text = "1\r\n00:00:01,000 --> 00:00:02,000\r\n你好\r\n"
        open(s1, "w", encoding="utf-8", newline="").write(srt_text)
        open(s2, "w", encoding="utf-8", newline="").write(srt_text)
        custom = dict(core.ASS_DEFAULT_STYLE)
        custom["size"] = 58
        save_res = esvc._op_editor_save(
            esvc._validate_save({
                "file": s1, "cues": [dict(startMs=1000, endMs=2000, text="你好", speaker="")],
                "meta": {"newline": "\r\n", "hasBom": False}, "mode": "save",
                "style": custom, "persistStyle": False, "persistStyleFor": s1,
            }),
            EMITTER, time.monotonic() + 30,
        )
        self.assertEqual(save_res["encoding"], "utf-8")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "data", "subtitle_style.json")))
        self.assertTrue(os.path.exists(esvc._style_sidecar_path(s1)))
        self.assertEqual(self._load(s1)["style"]["size"], 58)
        self.assertNotEqual(self._load(s2)["style"]["size"], 58)

    def test_speaker_prefix_symmetry_and_danmaku_no_pollution(self):
        doc = core.SubtitleDoc(cues=[cue(0, 1000, "你好", "说话人2"), cue(1000, 2000, "666", "弹幕")],
                              newline="\r\n", has_bom=False)
        data = doc.to_bytes().decode("utf-8")
        self.assertIn("[说话人2] 你好", data)
        self.assertNotIn("[弹幕]", data)