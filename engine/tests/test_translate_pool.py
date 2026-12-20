# -*- coding: utf-8 -*-
"""翻译并发池配套自检：共享退避、RequestPacer、翻译器请求点限速、分块重试与预算校验。

运行（在 engine 目录）：
    tools\\python\\python.exe -m unittest tests.test_translate_pool -v

全程无外部网络：HTTP 全部由假 session / 假响应替代，时钟与睡眠可注入。
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, "..", "视频工具箱-TypeScript"))
if SRC not in sys.path:
    sys.path.insert(0, SRC)

TEST_ROOT = tempfile.mkdtemp(prefix="vt_translate_pool_test_")
os.environ.setdefault("VT_DATA_ROOT", TEST_ROOT)
os.environ.setdefault("VT_NO_SYNC", "1")

from core.shared.request_pacer import RequestPacer  # noqa: E402
from core.shared.retry_backoff import retry_delay_seconds, retry_after_seconds  # noqa: E402
from features.translate import engine_translate as et  # noqa: E402
from features._api.commands import translate as tr  # noqa: E402
from features import _subtitle_service as svc  # noqa: E402


class FakeClock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def clock(self):
        return self.now

    def sleep(self, dt):
        self.sleeps.append(dt)
        self.now += dt


class FakePacer:
    def __init__(self):
        self.waits = 0

    def wait(self):
        self.waits += 1
        return 0.0


class FakeResponse:
    def __init__(self, status=200, data=None, text=""):
        self.status_code = status
        self._data = data
        self.text = text
        self.headers = {}

    def json(self):
        return self._data

    def raise_for_status(self):
        if self.status_code >= 400:
            import requests
            raise requests.HTTPError("HTTP %s" % self.status_code, response=self)


class FakeSession:
    def __init__(self, post_responses=None, get_responses=None):
        self.posts = []
        self.gets = []
        self._post = list(post_responses or [])
        self._get = list(get_responses or [])

    def post(self, url, **kwargs):
        self.posts.append((url, kwargs))
        return self._post.pop(0) if self._post else FakeResponse(500, text="no response")

    def get(self, url, **kwargs):
        self.gets.append((url, kwargs))
        return self._get.pop(0) if self._get else FakeResponse(500, text="no response")


class FakeHTTPError(Exception):
    def __init__(self, status=429, headers=None, message="http error"):
        super().__init__(message)
        self.status_code = status
        self.headers = headers or {}


def make_item(index, text):
    from videocaptioner.core.entities import SubtitleProcessData
    return SubtitleProcessData(index=index, original_text=text)


class RetryBackoffTest(unittest.TestCase):
    def test_retry_after_first_and_cap(self):
        self.assertEqual(retry_after_seconds(FakeHTTPError(headers={"Retry-After": "7"})), 7.0)
        delay = retry_delay_seconds(1, FakeHTTPError(headers={"Retry-After": "999"}), rand_fn=lambda: 1.0)
        self.assertEqual(delay, 60.0)
        self.assertIsNone(retry_after_seconds(FakeHTTPError(headers={"Retry-After": "bad"})))

    def test_exponential_with_jitter_and_cap(self):
        self.assertAlmostEqual(retry_delay_seconds(1, None, rand_fn=lambda: 0.0), 0.5)
        self.assertAlmostEqual(retry_delay_seconds(1, None, rand_fn=lambda: 1.0), 1.0)
        self.assertAlmostEqual(retry_delay_seconds(2, None, rand_fn=lambda: 1.0), 2.0)
        self.assertAlmostEqual(retry_delay_seconds(3, None, rand_fn=lambda: 0.0), 2.0)
        self.assertAlmostEqual(retry_delay_seconds(10, None, rand_fn=lambda: 1.0), 8.0)
        self.assertAlmostEqual(retry_delay_seconds(10, None, rand_fn=lambda: 0.0), 4.0)


class RequestPacerTest(unittest.TestCase):
    def test_strict_interval_capacity_one(self):
        fake = FakeClock()
        pacer = RequestPacer(30, clock=fake.clock, sleep_fn=fake.sleep)
        times = [pacer.wait() for _ in range(5)]
        self.assertEqual(times, [0.0, 2.0, 4.0, 6.0, 8.0])
        self.assertEqual(fake.sleeps, [2.0, 2.0, 2.0, 2.0])

    def test_aggregate_rpm_bound_with_fake_clock(self):
        fake = FakeClock()
        pacer = RequestPacer(30, clock=fake.clock, sleep_fn=fake.sleep)
        stamp_lock = threading.Lock()
        stamps = []

        def worker():
            for _ in range(4):
                t = pacer.wait()
                with stamp_lock:
                    stamps.append(t)

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        stamps.sort()
        self.assertEqual(len(stamps), 20)
        for a, b in zip(stamps, stamps[1:]):
            self.assertGreaterEqual(b - a, 2.0 - 1e-9)
        # 任意 60s 滑动窗口内请求数不超过 RPM（30）
        for i, start in enumerate(stamps):
            in_window = sum(1 for t in stamps[i:] if t < start + 60.0)
            self.assertLessEqual(in_window, 30)


class TranslatorPacingTest(unittest.TestCase):
    def test_bing_deeplx_deepl_each_request_paced(self):
        # Bing
        pacer = FakePacer()
        bing = et.make_translator("bing", target_language="简体中文", pacer=pacer)
        bing.session = FakeSession(post_responses=[
            FakeResponse(200, [{"translations": [{"text": "你好"}]}]),
            FakeResponse(200, [{"translations": [{"text": "你好"}]}]),
        ])
        chunk = [make_item(0, "hello")]
        bing._translate_chunk(chunk)
        self.assertEqual(chunk[0].translated_text, "你好")
        self.assertEqual(pacer.waits, 1)
        self.assertEqual(len(bing.session.posts), 1)

        # DeepLx
        pacer = FakePacer()
        dlx = et.make_translator("deeplx", target_language="简体中文",
                                 endpoint="http://127.0.0.1:1/translate", pacer=pacer)
        dlx.session = FakeSession(post_responses=[FakeResponse(200, {"translations": ["你好"]})])
        chunk = [make_item(0, "hello")]
        dlx._translate_chunk(chunk)
        self.assertEqual(chunk[0].translated_text, "你好")
        self.assertEqual(pacer.waits, 1)

        # DeepL
        pacer = FakePacer()
        deepl = et.make_translator("deepl", target_language="简体中文", api_key="k", pacer=pacer)
        deepl.session = FakeSession(post_responses=[
            FakeResponse(200, {"translations": [{"text": "你好"}]})
        ])
        chunk = [make_item(0, "hello")]
        deepl._translate_chunk(chunk)
        self.assertEqual(chunk[0].translated_text, "你好")
        self.assertEqual(pacer.waits, 1)

    def test_google_split_fallback_paces_every_http_request(self):
        pacer = FakePacer()
        google = et.make_translator("google", target_language="简体中文", pacer=pacer)
        session = FakeSession(get_responses=[
            FakeResponse(400, text="too long"),   # 批量 2 条 → 400，拆成两组逐条
            FakeResponse(200, [["你好"]]),
            FakeResponse(200, [["世界"]]),
        ])
        google.session = session
        google._client().throttle = lambda: None
        chunk = [make_item(0, "hello"), make_item(1, "world")]
        google._translate_chunk(chunk)
        self.assertEqual([c.translated_text for c in chunk], ["你好", "世界"])
        self.assertEqual(len(session.gets), 3)
        self.assertEqual(pacer.waits, 3, "批量 + 两次逐条回退共 3 次 HTTP 请求都应经过 pacer")

    def test_google_429_retry_also_paced(self):
        pacer = FakePacer()
        google = et.make_translator("google", target_language="简体中文", pacer=pacer)
        session = FakeSession(get_responses=[
            FakeResponse(429, text="rate limited"),
            FakeResponse(200, [["你好"]]),
        ])
        google.session = session
        google._client().throttle = lambda: None
        from unittest import mock
        with mock.patch("core.translate.gtx_batch.time.sleep", return_value=None):
            got = google._client().translate_texts(["hello"])
        self.assertEqual(got, ["你好"])
        self.assertEqual(pacer.waits, 2)


class ChunkRetryTest(unittest.TestCase):
    def test_retry_after_429_then_success(self):
        sleeps = []
        logs = []

        class Translator:
            def __init__(self):
                self.calls = 0

            def _translate_chunk(self, chunk):
                self.calls += 1
                if self.calls == 1:
                    raise FakeHTTPError(429, headers={"Retry-After": "5"})
                for item in chunk:
                    item.translated_text = "译" + item.original_text

        t = Translator()
        chunk = [make_item(0, "a")]
        ok = tr.translate_chunk_with_retry(
            t, chunk, 2, logs.append,
            sleep_fn=sleeps.append, rand_fn=lambda: 1.0)
        self.assertTrue(ok)
        self.assertEqual(t.calls, 2)
        self.assertEqual(sleeps, [5.0])
        self.assertEqual(chunk[0].translated_text, "译a")
        self.assertTrue(any("[重试]" in line for line in logs))

    def test_partial_success_only_retries_failed_items(self):
        sleeps = []
        seen = []

        class Translator:
            def _translate_chunk(self, chunk):
                seen.append([item.original_text for item in chunk])
                for item in chunk:
                    if item.original_text == "a":
                        item.translated_text = "译a"
                    else:
                        item.translated_text = "ERROR"

        chunk = [make_item(0, "a"), make_item(1, "b")]
        ok = tr.translate_chunk_with_retry(
            Translator(), chunk, 2, lambda _line: None,
            sleep_fn=sleeps.append, rand_fn=lambda: 1.0)
        self.assertFalse(ok, "b 始终 ERROR 时最终仍失败")
        self.assertEqual(seen, [["a", "b"], ["b"], ["b"]], "已成功条目不得重复请求")
        self.assertEqual(chunk[0].translated_text, "译a")
        self.assertEqual(chunk[1].translated_text, "ERROR")
        self.assertEqual(len(sleeps), 2)
        self.assertTrue(all(0.5 <= s <= 8.0 for s in sleeps))

    def test_consecutive_failures_stop_at_max_attempts(self):
        sleeps = []

        class Translator:
            def __init__(self):
                self.calls = 0

            def _translate_chunk(self, chunk):
                self.calls += 1
                raise FakeHTTPError(503, message="server error")

        t = Translator()
        chunk = [make_item(0, "a"), make_item(1, "b")]
        ok = tr.translate_chunk_with_retry(
            t, chunk, 2, lambda _line: None,
            sleep_fn=sleeps.append, rand_fn=lambda: 1.0)
        self.assertFalse(ok)
        self.assertEqual(t.calls, 3, "1 次首跑 + 2 次重试后停手")
        self.assertEqual(sleeps, [1.0, 2.0])
        self.assertEqual([c.translated_text for c in chunk], ["ERROR", "ERROR"])

    def test_non_retryable_400_does_not_retry(self):
        sleeps = []

        class Translator:
            def __init__(self):
                self.calls = 0

            def _translate_chunk(self, chunk):
                self.calls += 1
                raise FakeHTTPError(400, message="bad request")

        t = Translator()
        chunk = [make_item(0, "a")]
        ok = tr.translate_chunk_with_retry(
            t, chunk, 3, lambda _line: None,
            sleep_fn=sleeps.append, rand_fn=lambda: 1.0)
        self.assertFalse(ok)
        self.assertEqual(t.calls, 1)
        self.assertEqual(sleeps, [])

    def test_run_end_to_end_does_not_fake_failed_blocks(self):
        srt = os.path.join(TEST_ROOT, "in.srt")
        out = os.path.join(TEST_ROOT, "out.srt")
        with open(srt, "w", encoding="utf-8") as f:
            f.write("1\n00:00:00,000 --> 00:00:01,000\nHello\n\n"
                    "2\n00:00:01,000 --> 00:00:02,000\nWorld\n\n")
        sleeps = []
        logs = []

        class FlakyTranslator:
            def __init__(self):
                self.calls = 0

            def probe(self):
                return True, "ok"

            def _translate_chunk(self, chunk):
                self.calls += 1
                if self.calls == 1:
                    raise FakeHTTPError(500, message="temporary")
                for item in chunk:
                    item.translated_text = "译" + item.original_text

        result = tr.run({
            "file": srt, "to": "简体中文", "engine": "bing", "out": out,
            "threads": 1, "batch": 20, "rpm": 60, "maxRetries": 1,
            "probe": False,
        }, logs.append, translator=FlakyTranslator(),
            sleep_fn=sleeps.append, rand_fn=lambda: 1.0)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["errors"], 0)
        self.assertEqual(result["failedChunks"], 0)
        self.assertEqual(len(sleeps), 1)
        with open(out, encoding="utf-8") as f:
            body = f.read()
        self.assertIn("译Hello", body)
        self.assertIn("译World", body)

        class AlwaysFailTranslator:
            def probe(self):
                return True, "ok"

            def _translate_chunk(self, chunk):
                raise FakeHTTPError(500, message="still down")

        out2 = os.path.join(TEST_ROOT, "out2.srt")
        sleeps2 = []
        logs2 = []
        result2 = tr.run({
            "file": srt, "to": "简体中文", "engine": "bing", "out": out2,
            "threads": 1, "batch": 20, "maxRetries": 2, "probe": False,
        }, logs2.append, translator=AlwaysFailTranslator(),
            sleep_fn=sleeps2.append, rand_fn=lambda: 1.0)
        self.assertFalse(result2["ok"])
        self.assertEqual(result2["errors"], 2)
        self.assertEqual(result2["failedChunks"], 1)
        self.assertEqual(len(sleeps2), 2)
        self.assertTrue(all(item["translated"] is None for item in result2["segments"]))
        with open(out2, encoding="utf-8") as f:
            body2 = f.read()
        self.assertNotIn("ERROR", body2, "失败条目不写 ERROR 标记冒充译文")
        self.assertNotIn("译", body2, "失败块不得写入伪成功译文")


class BudgetValidationTest(unittest.TestCase):
    def test_rpm_and_max_retries_clamped(self):
        srt = os.path.join(TEST_ROOT, "budget.srt")
        out = os.path.join(TEST_ROOT, "budget.out.srt")
        with open(srt, "w", encoding="utf-8") as f:
            f.write("1\n00:00:00,000 --> 00:00:01,000\nHello\n")
        low = svc._validate_translate({
            "src": srt, "engine": "bing", "out": out,
            "outputPolicy": "overwrite", "rpm": 0, "maxRetries": -5,
        })
        self.assertEqual(low["rpm"], 1)
        self.assertEqual(low["max_retries"], 0)
        high = svc._validate_translate({
            "src": srt, "engine": "bing", "out": out,
            "outputPolicy": "overwrite", "rpm": 9999, "maxRetries": 99,
        })
        self.assertEqual(high["rpm"], 600)
        self.assertEqual(high["max_retries"], 5)
        default = svc._validate_translate({
            "src": srt, "engine": "bing", "out": out,
            "outputPolicy": "overwrite",
        })
        self.assertEqual(default["rpm"], 60)
        self.assertEqual(default["max_retries"], 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)