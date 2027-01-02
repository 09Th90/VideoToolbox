# -*- coding: utf-8 -*-
"""companion_split 单测：附带字幕 / 弹幕切分（不依赖 jsonschema / ffmpeg）。"""
import json
import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

from features.split import companion_split as csp  # noqa: E402


class CompanionPureTest(unittest.TestCase):
    def test_srt_slice_shift_clamp_and_renumber(self):
        src = ("1\r\n00:00:00,500 --> 00:00:01,000\r\n一\r\n\r\n"
               "2\r\n00:00:01,500 --> 00:00:03,500\r\n跨切点\r\ncross\r\n\r\n"
               "3\r\n00:00:04,000 --> 00:00:05,000\r\n右边界外\r\n\r\n"
               "4\r\n00:00:05,200 --> 00:00:06,000\r\n后\r\n")
        r = csp.slice_srt_text(src, 2000, 4000)
        self.assertEqual((r["kept"], r["dropped"], r["clamped"]), (1, 3, 1))
        self.assertEqual(r["text"], "1\r\n00:00:00,000 --> 00:00:01,500\r\n跨切点\r\ncross\r\n")

    def test_srt_keeps_dot_ms_lf_suffix_and_no_trailing_newline(self):
        src = "1\n00:00:01.000 --> 00:00:02.500 align:start position:0%\nA"
        self.assertEqual(csp.slice_srt_text(src, 0, 10000)["text"], src)

    def test_srt_full_window_is_identity(self):
        src = ("1\r\n00:04:30,320 --> 00:04:31,240\r\n我们走吧。\r\nLet's go.\r\n\r\n"
               "2\r\n00:04:31,920 --> 00:04:33,560\r\n好。\r\nOkay.\r\n")
        self.assertEqual(csp.slice_srt_text(src, 0, 600000)["text"], src)

    def test_srt_malformed_raises(self):
        with self.assertRaises(csp.CompanionFormatError):
            csp.parse_srt_document("不是 SRT")
        with self.assertRaises(csp.CompanionFormatError):
            csp.parse_srt_document("1\r\n00:00:02,000 --> 00:00:01,000\r\n倒置\r\n")

    def test_danmaku_json_slice_and_format_fidelity(self):
        obj = {
            "1": {"start_time": 5000000, "end_time": 5003000,
                  "original_subtitle": "早", "translated_subtitle": "早"},
            "2": {"start_time": 5248000, "end_time": 5252000,
                  "original_subtitle": "压线", "translated_subtitle": "压线"},
            "3": {"start_time": 5370535, "end_time": 5373535,
                  "original_subtitle": "after", "translated_subtitle": "之后", "author": "u"},
        }
        src = json.dumps(obj, ensure_ascii=False, indent=2).replace("\n", "\r\n")
        self.assertEqual(csp.slice_danmaku_json_text(src, 0, 9000000)["text"], src)
        r = csp.slice_danmaku_json_text(src, 5250000, 9000000)
        self.assertEqual((r["kept"], r["dropped"], r["clamped"]), (2, 1, 1))
        out = json.loads(r["text"])
        self.assertEqual(list(out.keys()), ["1", "2"])
        self.assertEqual((out["1"]["start_time"], out["1"]["end_time"]), (0, 2000))
        self.assertEqual((out["2"]["start_time"], out["2"]["end_time"]), (120535, 123535))
        self.assertTrue(r["text"].startswith('{\r\n  "1": {'))
        self.assertFalse(r["text"].endswith("\n"))

    def test_danmaku_json_rejects_raw_and_invalid(self):
        with self.assertRaises(csp.CompanionFormatError):
            csp.parse_danmaku_json_document('{"a":1}\n{"b":2}\n')
        with self.assertRaises(csp.CompanionFormatError):
            csp.parse_danmaku_json_document("[]")
        with self.assertRaises(csp.CompanionFormatError):
            csp.parse_danmaku_json_document('{"1": {"foo": 1}}')

    def test_danmaku_jsonl_slice(self):
        rows = [{"t_ms": 500, "t": "00:00:00.500", "text": "早"},
                {"t_ms": 1500, "t": "00:00:01.500", "text": "中"},
                {"t_ms": 2500, "t": "00:00:02.500", "text": "尾"}]
        src = "\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n"
        r = csp.slice_danmaku_jsonl_text(src, 1000, 2500)
        self.assertEqual((r["kept"], r["dropped"]), (1, 2))
        self.assertEqual(r["text"], '{"t_ms":500,"t":"00:00:00.500","text":"中"}\n')
        self.assertEqual(csp.hhmmss(3723004), "01:02:03.004")


class CompanionFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vt_csp_")
        self.src = os.path.join(self.tmp, "ep.mp4")
        with open(self.src, "wb") as f:
            f.write(b"0" * 16)
        srt = ("1\r\n00:00:00,500 --> 00:00:01,500\r\n一\r\none\r\n\r\n"
               "2\r\n00:00:01,600 --> 00:00:03,400\r\n跨段\r\nacross\r\n\r\n"
               "3\r\n00:00:03,500 --> 00:00:04,000\r\n尾\r\ntail\r\n")
        with open(os.path.join(self.tmp, "ep_en.zh_calibrated.srt"), "wb") as f:
            f.write(b"\xef\xbb\xbf" + srt.encode("utf-8"))
        obj = {
            "1": {"start_time": 500, "end_time": 1500, "translated_subtitle": "一"},
            "2": {"start_time": 1600, "end_time": 3400, "translated_subtitle": "跨段"},
            "3": {"start_time": 3500, "end_time": 4000, "translated_subtitle": "尾"},
        }
        with open(os.path.join(self.tmp, "ep_弹幕.live_chat.zh.json"), "w",
                  encoding="utf-8", newline="") as f:
            f.write(json.dumps(obj, ensure_ascii=False, indent=2).replace("\n", "\r\n"))
        with open(os.path.join(self.tmp, "ep_弹幕.live_chat.normalized.jsonl"), "w",
                  encoding="utf-8", newline="\n") as f:
            f.write('{"t_ms":500,"t":"00:00:00.500","text":"一"}\n'
                    '{"t_ms":2500,"t":"00:00:02.500","text":"跨"}\n')
        # 原始直播记录（跳过）、不支持的 ASS、已产出分段（排除）、无关文件
        with open(os.path.join(self.tmp, "ep_弹幕.live_chat.json"), "w", encoding="utf-8") as f:
            f.write('{"a":1}\n{"b":2}\n')
        with open(os.path.join(self.tmp, "ep_en.ass"), "w", encoding="utf-8") as f:
            f.write("[Script Info]\n")
        with open(os.path.join(self.tmp, "ep_part01_00-00-00-00-00-02_en.zh_calibrated.srt"), "w",
                  encoding="utf-8") as f:
            f.write(srt)
        with open(os.path.join(self.tmp, "ep_note.txt"), "w", encoding="utf-8") as f:
            f.write("hello")
        self.out = os.path.join(self.tmp, "out")
        os.makedirs(self.out)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_discovery(self):
        self.assertEqual(csp.list_companion_candidates(self.src), [
            "ep_en.ass", "ep_en.zh_calibrated.srt", "ep_弹幕.live_chat.json",
            "ep_弹幕.live_chat.normalized.jsonl", "ep_弹幕.live_chat.zh.json",
        ])
        loaded = csp.load_companion_sources(self.src)
        self.assertEqual([(s["name"], s["format"]) for s in loaded["sources"]], [
            ("ep_en.zh_calibrated.srt", "srt"),
            ("ep_弹幕.live_chat.normalized.jsonl", "danmaku-jsonl"),
            ("ep_弹幕.live_chat.zh.json", "danmaku-json"),
        ])
        self.assertEqual(len(loaded["notes"]), 2)
        self.assertTrue(all(level == "dim" for level, _ in loaded["notes"]))

    def test_slice_segments_and_bom(self):
        loaded = csp.load_companion_sources(self.src)
        files, notes = csp.slice_companions_for_segment(
            loaded["sources"], 1, 0, 2, "ep_part01_00-00-00-00-00-02", self.out)
        self.assertEqual(notes, [])
        self.assertEqual(
            [(os.path.basename(f["path"]), f["kind"], f["kept"], f["dropped"], f["clamped"]) for f in files],
            [("ep_part01_00-00-00-00-00-02_en.zh_calibrated.srt", "subtitle", 2, 1, 1),
             ("ep_part01_00-00-00-00-00-02_弹幕.live_chat.normalized.jsonl", "danmaku", 1, 1, 0),
             ("ep_part01_00-00-00-00-00-02_弹幕.live_chat.zh.json", "danmaku", 2, 1, 1)])
        with open(files[0]["path"], "rb") as f:
            raw = f.read()
        self.assertEqual(raw[:3], b"\xef\xbb\xbf")
        text = raw[3:].decode("utf-8")
        self.assertTrue(text.startswith(
            "1\r\n00:00:00,500 --> 00:00:01,500\r\n一\r\none\r\n\r\n"
            "2\r\n00:00:01,600 --> 00:00:02,000\r\n跨段\r\nacross\r\n"))
        with open(files[1]["path"], encoding="utf-8") as f:
            self.assertEqual(f.read(), '{"t_ms":500,"t":"00:00:00.500","text":"一"}\n')
        # 第二段同 part_base → _2 后缀不覆盖
        files2, _ = csp.slice_companions_for_segment(
            loaded["sources"], 2, 2, 4, "ep_part01_00-00-00-00-00-02", self.out)
        self.assertEqual(os.path.basename(files2[0]["path"]),
                         "ep_part01_00-00-00-00-00-02_en.zh_calibrated_2.srt")
        self.assertEqual(os.path.basename(files2[2]["path"]),
                         "ep_part01_00-00-00-00-00-02_弹幕.live_chat.zh_2.json")

    def test_empty_segment_skips_output(self):
        loaded = csp.load_companion_sources(self.src)
        files, notes = csp.slice_companions_for_segment(
            loaded["sources"], 3, 100, 200, "ep_part03", self.out)
        self.assertEqual(files, [])
        self.assertEqual(len(notes), 3)
        self.assertTrue(all(level == "dim" for level, _ in notes))
        self.assertEqual(os.listdir(self.out), [])


if __name__ == "__main__":
    unittest.main()
