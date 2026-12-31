# -*- coding: utf-8 -*-
"""弹幕导入解析测试（YouTube live_chat / 标准化 JSONL / 翻译产物 zh.json）。

运行：
    tools\\python\\python.exe -m unittest tests.test_danmaku_import -v
"""
import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features.danmaku.runtime import normalize_chat as nc  # noqa: E402
from features import _editor_service as esvc  # noqa: E402


class DanmakuImportTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="vt_danmaku_import_")
        self.work = self._tmp.name

    def tearDown(self):
        self._tmp.cleanup()

    def _write(self, name, text):
        path = os.path.join(self.work, name)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        return path

    def test_translated_live_chat_zh_json_pretty(self):
        """翻译产物 *.live_chat.zh.json（多行格式化 dict）可导入，优先取译文。"""
        payload = {
            "1": {
                "start_time": 73673,
                "end_time": 76673,
                "original_subtitle": "안녕하세요",
                "translated_subtitle": "你好",
            },
            "2": {
                "start_time": 77812,
                "end_time": 80812,
                "original_subtitle": "어흐",
                "translated_subtitle": "",
            },
        }
        path = self._write("chat.live_chat.zh.json",
                           json.dumps(payload, ensure_ascii=False, indent=2))
        rows = nc.parse_rows(path)
        self.assertEqual([r["t_ms"] for r in rows], [73673, 77812])
        self.assertEqual([r["text"] for r in rows], ["你好", "어흐"])
        self.assertEqual([r["kind"] for r in rows], ["chat", "chat"])

        cues, skipped = esvc._danmaku_cues(path)
        self.assertEqual(skipped, 0)
        self.assertEqual(len(cues), 2)
        self.assertEqual((cues[0].start, cues[0].end, cues[0].text), (73673, 77673, "你好"))
        self.assertEqual(cues[1].text, "어흐")

    def test_live_chat_jsonl_still_parses(self):
        """原始 YouTube replay 行（JSONL）仍按原逻辑解析。"""
        entry = {"replayChatItemAction": {"videoOffsetTimeMsec": "1000", "actions": [
            {"addChatItemAction": {"item": {"liveChatTextMessageRenderer": {
                "message": {"runs": [{"text": "안녕"}]}}}}}]}}
        path = self._write("chat.live_chat.json", json.dumps(entry, ensure_ascii=False) + "\n")
        rows = nc.parse_rows(path)
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["t_ms"], rows[0]["text"], rows[0]["kind"]), (1000, "안녕", "chat"))

    def test_normalized_jsonl_still_parses(self):
        """标准化 JSONL（每行 t_ms/text）仍按原逻辑解析，并忽略坏行。"""
        text = (
            json.dumps({"t_ms": 500, "text": "弹幕一", "kind": "chat"}, ensure_ascii=False) + "\n"
            "not json\n"
            + json.dumps({"t_ms": 2000, "text": "弹幕二"}, ensure_ascii=False) + "\n"
        )
        path = self._write("chat.normalized.jsonl", text)
        rows = nc.parse_rows(path)
        self.assertEqual([(r["t_ms"], r["text"]) for r in rows], [(500, "弹幕一"), (2000, "弹幕二")])


if __name__ == "__main__":
    unittest.main()
