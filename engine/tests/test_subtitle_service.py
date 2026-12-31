# -*- coding: utf-8 -*-
"""subtitle-service 契约/行为测试（无 Qt、无外部网络、无真实供应商请求）。

运行：
    tools\\python\\python.exe -m unittest tests.test_subtitle_service -v

覆盖验收点：
* 五类操作成功 / partial / 失败信封 + schema 校验；
* 机械校准 fixture `changes = len(rows) = 108`，statsOnly 零文件写入；
* DeepL 官方（表单 auth_key / 多 text / free-pro）与 DeepLx 自定义 endpoint
  本地 mock；全程只打 127.0.0.1，不出网；
* Windows 临时短媒体 soft / burn / mkv 真实成功，mkv+.mp4 在引擎前拒绝；
* 转录失败（抽取后异常）无 .tmpaudio.m4a 残留、源文件不删、stdout 无 banner；
* 草稿密钥短至 1–5 字符也不出现在日志/响应。
"""
from __future__ import annotations

import io
import json
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, ".."))
SCHEMA_PATH = os.path.join(TS_PROJECT, "contracts", "subtitle-service.schema.json")
FIXTURE = os.path.join(TS_PROJECT, "tools", "fixtures", "fixture_bi.srt")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg.exe")
PY = sys.executable

TEST_ROOT = tempfile.mkdtemp(prefix="vt_subtitle_test_")
os.environ["VT_DATA_ROOT"] = TEST_ROOT
# 学习库隔离：测试期间禁止 kb-sync，任何真实用户学习库都不得被同步链改写。
os.environ["VT_NO_SYNC"] = "1"
os.environ["VT_NO_CALIB_SYNC"] = "1"
#: 生产用户学习库（默认数据根=程序根）；隔离负例只读它做指纹，不写入。
REAL_KB = os.path.join(ROOT, "subtitle_learned_kb.json")

if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features import _subtitle_service as svc  # noqa: E402


def _load_schema():
    if not os.path.isfile(SCHEMA_PATH):
        return None
    with open(SCHEMA_PATH, encoding="utf-8") as f:
        return json.load(f)


SCHEMA = _load_schema()
try:
    import jsonschema  # noqa: F401
except Exception:  # noqa: BLE001
    jsonschema = None
    JsonschemaValidator = None
else:
    JsonschemaValidator = jsonschema.Draft202012Validator


def _service_env(data_root):
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    env["VT_DATA_ROOT"] = data_root
    env["VT_NO_SYNC"] = "1"
    env["VT_NO_CALIB_SYNC"] = "1"
    return env


def _run_service(request, data_root, cwd=None):
    return subprocess.run(
        [PY, os.path.join(SRC, "features", "_subtitle_cli.py")],
        cwd=cwd or data_root,
        env=_service_env(data_root),
        input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
        capture_output=True)


def _validate(obj):
    if jsonschema is None or SCHEMA is None:
        return []
    errs = sorted(JsonschemaValidator(SCHEMA).iter_errors(obj),
                  key=lambda e: list(e.path))
    return [f"{list(e.path)}: {e.message}" for e in errs]


def _validate_event(obj):
    if jsonschema is None or SCHEMA is None:
        return []
    sch = {"$ref": "#/$defs/" + ("LogEvent" if obj.get("type") == "log"
                                  else "ProgressEvent"),
           "$defs": SCHEMA["$defs"]}
    return [f"{list(e.path)}: {e.message}"
            for e in JsonschemaValidator(sch).iter_errors(obj)]


def _make_media(dirpath):
    """0.8 秒 160x120 H.264+AAC 短片；生成失败返回 None。"""
    if not os.path.isfile(FFMPEG):
        return None
    video = os.path.join(dirpath, "clip.mp4")
    p = subprocess.run(
        [FFMPEG, "-y", "-f", "lavfi", "-i", "color=c=blue:s=160x120:r=24:d=0.8",
         "-f", "lavfi", "-i", "sine=frequency=440:duration=0.8",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
         "-shortest", video],
        capture_output=True)
    if p.returncode != 0 or not os.path.isfile(video):
        return None
    return video


def _write_srt(path, lines):
    with open(path, "w", encoding="utf-8") as f:
        for i, text in enumerate(lines, 1):
            f.write("%d\n00:00:00,%03d --> 00:00:01,%03d\n%s\n\n"
                    % (i, i * 100, i * 100 + 500, text))


class DeepLxMock:
    """本地 DeepLx 协议 mock：dict {"text": [...]} → {"translations": [...]}."""

    def __init__(self, fail_marker=None):
        self.fail_marker = fail_marker
        self.calls = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                texts = body.get("text") if isinstance(body, dict) else []
                if not isinstance(texts, list):
                    texts = [texts]
                outer.calls.append(list(texts))
                if outer.fail_marker and any(outer.fail_marker in t for t in texts):
                    # 条数不匹配 → 引擎标 ERROR，而不是整块 raise
                    out = ["x"]
                else:
                    out = ["译:" + str(t) for t in texts]
                payload = {"translations": out}
                data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       daemon=True)
        self.thread.start()

    @property
    def endpoint(self):
        return "http://127.0.0.1:%d/translate" % self.port

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class SchemaCase(unittest.TestCase):
    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT
        try:
            from core.shared import ai as _shared_ai
            _shared_ai._AI_MOD = None  # 重新按本测试的数据根加载 ai_client
        except Exception:  # noqa: BLE001
            pass
        self.data_root = os.path.join(TEST_ROOT, "data")
        shutil.rmtree(self.data_root, ignore_errors=True)
        os.makedirs(self.data_root, exist_ok=True)
        self.work = tempfile.mkdtemp(prefix="vt_svc_work_", dir=TEST_ROOT)
        if SCHEMA is None or jsonschema is None:
            self.skipTest("jsonschema / 契约 schema 不可用")

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def assert_envelope(self, response):
        errs = _validate(response)
        self.assertFalse(errs, "响应不符合契约：%s" % errs[:4])

    def assert_service(self, request):
        p = _run_service(request, self.data_root)
        lines = [l for l in p.stdout.decode("utf-8").splitlines() if l.strip()]
        self.assertEqual(len(lines), 1, "stdout 必须恰好一个 JSON：%r" % p.stdout[:300])
        response = json.loads(lines[0])
        self.assert_envelope(response)
        stderr = [l for l in p.stderr.decode("utf-8").splitlines() if l.strip()]
        for line in stderr:
            event = json.loads(line)
            errs = _validate_event(event)
            self.assertFalse(errs, "stderr 非契约 NDJSON：%s / %s" % (line[:200], errs))
        return p, response, stderr


class CalibrateTest(SchemaCase):
    def test_fixture_changes_108_and_stats_only_zero_writes(self):
        fixture_dir = os.path.dirname(FIXTURE)
        before = {n: os.stat(os.path.join(fixture_dir, n)).st_mtime_ns
                  for n in os.listdir(fixture_dir)}
        _, response, stderr = self.assert_service({
            "version": "1.0.0", "requestId": "calib-stats",
            "op": "calibrate",
            "params": {"src": FIXTURE, "mode": "bi", "statsOnly": True}})
        self.assertTrue(response["ok"])
        self.assertEqual(response["status"], "ok")
        self.assertEqual(response["result"]["changes"], 108)
        self.assertEqual(len(response["result"]["rows"]), 108)
        self.assertIsNone(response["result"]["output"])
        self.assertIsNone(response["result"]["report"])
        after = {n: os.stat(os.path.join(fixture_dir, n)).st_mtime_ns
                 for n in os.listdir(fixture_dir)}
        self.assertEqual(before, after, "statsOnly 不得在源目录写任何文件")
        self.assertEqual(set(after) - set(before), set())
        # banner 只能出现在 stderr 的 log 事件里
        self.assertTrue(any("片源自适应" in json.loads(l).get("message", "")
                            for l in stderr if json.loads(l).get("type") == "log"))

    def test_success_writes_out_and_report(self):
        out = os.path.join(self.work, "out.srt")
        report = os.path.join(self.work, "out.md")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "calib-ok", "op": "calibrate",
            "params": {"src": FIXTURE, "mode": "bi", "out": out,
                       "report": report, "outputPolicy": "overwrite"}})
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["output"], out)
        self.assertEqual(response["result"]["changes"], 108)
        self.assertTrue(os.path.getsize(out) > 0)
        self.assertTrue(os.path.getsize(report) > 0)

    def test_failure_envelope_missing_src(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "calib-miss", "op": "calibrate",
            "params": {"src": os.path.join(self.work, "nope.srt"),
                       "mode": "bi", "statsOnly": True}})
        self.assertFalse(response["ok"])
        self.assertEqual(response["status"], "failed")
        self.assertEqual(response["error"]["code"], "not-found")

    def test_unknown_mode_is_invalid_not_silent_bi(self):
        src = os.path.join(self.work, "a.srt")
        _write_srt(src, ["Hello"])
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "calib-mode", "op": "calibrate",
            "params": {"src": src, "mode": "no-such-mode", "statsOnly": True}})
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assertIn("未知校准模式", response["error"]["message"])


class CalibrateAiTest(SchemaCase):
    def test_round_and_policy_required(self):
        src = os.path.join(self.work, "a.srt")
        _write_srt(src, ["Hello"])
        for params in (
            {"src": src, "mode": "bi", "outputPolicy": "unique"},
            {"src": src, "mode": "bi", "round": 1},
            {"src": src, "mode": "bi", "round": 2,
             "out": os.path.join(self.work, "two.srt")},
        ):
            with self.subTest(params=params):
                with self.assertRaises(svc.ServiceError) as ctx:
                    svc.validate_request({
                        "version": "1.0.0", "requestId": "ai-shape",
                        "op": "calibrate-ai", "params": params})
                self.assertEqual(ctx.exception.code, "invalid-request")

    def test_ai_not_configured(self):
        src = os.path.join(self.work, "a.srt")
        _write_srt(src, ["Hello"])
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "ai-nocfg",
            "op": "calibrate-ai",
            "params": {"src": src, "mode": "bi", "round": 1,
                       "outputPolicy": "unique"}})
        self.assertEqual(response["error"]["code"], "ai-not-configured")

    def test_ai_failure_with_partial_output_is_marked(self):
        src = os.path.join(self.work, "a.srt")
        _write_srt(src, ["Hello"])
        out = os.path.join(self.work, "ai-fail.srt")

        def fake_ai(src_, out=None, report=None, **kwargs):
            with open(out, "w", encoding="utf-8") as f:
                f.write("1\n00:00:00,000 --> 00:00:01,000\nHalf\n")
            return {"ok": False, "error": "agent stopped"}

        request = {"version": "1.0.0", "requestId": "ai-half",
                   "op": "calibrate-ai",
                   "params": {"src": src, "mode": "bi", "round": 1,
                              "out": out, "outputPolicy": "unique",
                              "report": None}}
        rid, op, params = svc.validate_request(request)
        emitter = svc._Emitter(rid, op, stream=io.StringIO())
        with mock.patch.object(svc, "_ai_config_check", return_value={}), \
                mock.patch("core.calibrate.ai.calib_ai_run",
                           side_effect=fake_ai):
            try:
                svc._dispatch(rid, op, params, emitter, None)
            except svc.ServiceError as e:
                response = svc._failure(rid, op, e, emitter)
        self.assert_envelope(response)
        self.assertEqual(response["error"]["code"], "engine-error")
        self.assertTrue(response["error"].get("partialOutput"))
        self.assertFalse(os.path.exists(out), "失败半成品必须清理")

    def test_success_with_mock_agent(self):
        src = os.path.join(self.work, "a.srt")
        _write_srt(src, ["Hello"])
        out = os.path.join(self.work, "ai.srt")
        report = os.path.join(self.work, "ai.md")

        def fake_ai(src_, out=None, report=None, **kwargs):
            with open(out, "w", encoding="utf-8") as f:
                f.write("1\n00:00:00,000 --> 00:00:01,000\nHello\n")
            with open(report, "w", encoding="utf-8") as f:
                f.write("# fake report\n")
            return {"ok": True, "accepted": [(1, "Hello", "Hello!", "why", False)],
                    "rejected_items": [(2, "bad", "not allowed")],
                    "script_changes": 1, "ai_changes": 1, "rejected": 1,
                    "seconds": 0.01, "style": "term", "width_over": 0,
                    "suggest_rewrite": False}

        request = {"version": "1.0.0", "requestId": "ai-ok",
                   "op": "calibrate-ai",
                   "params": {"src": src, "mode": "bi", "round": 1,
                              "out": out, "report": report,
                              "outputPolicy": "unique", "style": "term"}}
        rid, op, params = svc.validate_request(request)
        emitter = svc._Emitter(rid, op, stream=io.StringIO())
        with mock.patch.object(svc, "_ai_config_check", return_value={}), \
                mock.patch("core.calibrate.ai.calib_ai_run",
                           side_effect=fake_ai):
            response = svc._dispatch(rid, op, params, emitter, None)
        self.assert_envelope(response)
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["scriptChanges"], 1)
        self.assertEqual(response["result"]["accepted"][0]["why"], "why")
        self.assertTrue(os.path.getsize(out) > 0)
        self.assertTrue(os.path.getsize(report) > 0)


class TranslateTest(SchemaCase):
    def _src(self, lines):
        src = os.path.join(self.work, "in.srt")
        _write_srt(src, lines)
        return src

    def test_deeplx_local_mock_success(self):
        mock_srv = DeepLxMock()
        try:
            src = self._src(["Hello", "World"])
            out = os.path.join(self.work, "out.srt")
            _, response, _ = self.assert_service({
                "version": "1.0.0", "requestId": "tr-deeplx-ok",
                "op": "translate",
                "params": {"src": src, "engine": "deeplx", "target": "简体中文",
                           "deeplxEndpoint": mock_srv.endpoint, "out": out,
                           "outputPolicy": "overwrite", "batch": 2}})
            self.assertTrue(response["ok"])
            self.assertEqual(response["result"]["total"], 2)
            self.assertEqual(response["result"]["errors"], 0)
            self.assertEqual(len(response["result"]["segments"]), 2)
            self.assertEqual(response["result"]["segments"][0]["translated"],
                             "译:Hello")
            self.assertTrue(os.path.getsize(out) > 0)
            # 探测 1 次 + 1 块，全部打 127.0.0.1
            self.assertEqual(mock_srv.calls, [["ok"], ["Hello", "World"]])
        finally:
            mock_srv.close()

    def test_deeplx_local_mock_partial_keeps_original_no_error_text(self):
        mock_srv = DeepLxMock(fail_marker="FAIL")
        try:
            src = self._src(["Hello", "FAIL"])
            out = os.path.join(self.work, "partial.srt")
            _, response, _ = self.assert_service({
                "version": "1.0.0", "requestId": "tr-deeplx-partial",
                "op": "translate",
                "params": {"src": src, "engine": "deeplx", "target": "简体中文",
                           "deeplxEndpoint": mock_srv.endpoint, "out": out,
                           "outputPolicy": "overwrite", "batch": 2}})
            self.assertEqual(response["status"], "partial")
            self.assertEqual(response["result"]["errors"], 2)
            for seg in response["result"]["segments"]:
                self.assertIsNone(seg["translated"])
            with open(out, encoding="utf-8-sig") as f:
                body = f.read()
            self.assertNotIn("ERROR", body)
            self.assertIn("Hello", body)
        finally:
            mock_srv.close()

    def test_live_chat_json_translate_passes_cue_preflight(self):
        """YouTube .live_chat.json 没有 ``-->``，不能被“无 cue”预检误杀。"""
        mock_srv = DeepLxMock()
        try:
            src = os.path.join(self.work, "chat.live_chat.json")
            entries = [
                {"replayChatItemAction": {"videoOffsetTimeMsec": "1000", "actions": [
                    {"addChatItemAction": {"item": {"liveChatTextMessageRenderer": {
                        "message": {"runs": [{"text": "안녕하세요"}]}}}}}]}},
                {"replayChatItemAction": {"videoOffsetTimeMsec": "2500", "actions": [
                    {"addChatItemAction": {"item": {"liveChatPaidMessageRenderer": {
                        "message": {"runs": [{"text": "고마워요"}]},
                        "purchaseAmountText": {"simpleText": "$5.00"}}}}}]}},
            ]
            with open(src, "w", encoding="utf-8") as f:
                for entry in entries:
                    f.write(json.dumps(entry, ensure_ascii=False) + "\n")
            out = os.path.join(self.work, "chat.live_chat.zh.json")
            _, response, _ = self.assert_service({
                "version": "1.0.0", "requestId": "tr-livechat-json",
                "op": "translate",
                "params": {"src": src, "engine": "deeplx", "target": "简体中文",
                           "deeplxEndpoint": mock_srv.endpoint, "out": out,
                           "outputPolicy": "overwrite", "batch": 2}})
            self.assertTrue(response["ok"], response.get("error"))
            self.assertEqual(response["result"]["total"], 2)
            segs = response["result"]["segments"]
            self.assertEqual(segs[0]["source"], "안녕하세요")
            self.assertEqual(segs[0]["translated"], "译:안녕하세요")
            self.assertEqual(segs[1]["source"], "[$5.00] 고마워요")
            with open(out, encoding="utf-8") as f:
                data = json.load(f)
            self.assertEqual(len(data), 2)
            self.assertEqual(data["1"]["original_subtitle"], "안녕하세요")
            self.assertEqual(data["1"]["translated_subtitle"], "译:안녕하세요")
        finally:
            mock_srv.close()

    def test_ass_ssa_have_cue_without_arrow(self):
        src = os.path.join(self.work, "in.ass")
        with open(src, "w", encoding="utf-8") as f:
            f.write("[Script Info]\nScriptType: v4.00+\n\n[Events]\n"
                    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                    "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,你好\n")
        self.assertTrue(svc._has_cue(src))
        empty = os.path.join(self.work, "empty.json")
        with open(empty, "w", encoding="utf-8") as f:
            f.write("{}")
        self.assertFalse(svc._has_cue(empty))

    def test_deepl_official_form_pro_and_multi_text(self):
        from features.translate.engine_translate import DeepLTranslator

        calls = []

        class Resp:
            status_code = 200

            def json(self):
                return {"translations": [{"text": "译%d" % i}
                                         for i in range(len(calls[-1][1]) - 2)]}

        def fake_post(url, data=None, headers=None, timeout=None):
            texts = [v for k, v in data if k == "text"]
            calls.append((url, data, headers, texts))
            return Resp()

        for pro, endpoint in ((False, DeepLTranslator.FREE_ENDPOINT),
                              (True, DeepLTranslator.PRO_ENDPOINT)):
            t = DeepLTranslator(api_key="sk-test-123", deepl_pro=pro,
                                target_language="简体中文", batch_num=3)
            with mock.patch.object(t.session, "post", side_effect=fake_post):
                items = [SimpleNamespace(original_text="line%d" % i,
                                         translated_text="") for i in range(3)]
                t._translate_chunk(items)
            url, data, headers, texts = calls[-1]
            self.assertEqual(url, endpoint)
            self.assertEqual(data[0], ("auth_key", "sk-test-123"))
            self.assertEqual(data[1], ("target_lang", "ZH-HANS"))
            self.assertEqual([k for k, _ in data if k == "text"],
                             ["text", "text", "text"])
            self.assertEqual(texts, ["line0", "line1", "line2"])
            self.assertNotIn("Content-Type", headers)  # requests 自动表单编码
        # 缺 Key 不联网
        self.assertEqual(DeepLTranslator(api_key="").probe(),
                         (False, "未提供 DeepL 密钥"))

    def test_deepl_probe_error_never_echoes_key(self):
        from features.translate.engine_translate import DeepLTranslator
        t = DeepLTranslator(api_key="abc", target_language="简体中文")

        class Broken:
            status_code = 500

        with mock.patch.object(t.session, "post", return_value=Broken()):
            ok, why = t.probe()
        self.assertFalse(ok)
        self.assertNotIn("abc", why)
        self.assertIn("HTTP 500", why)

    def test_deepl_service_secret_missing(self):
        src = self._src(["Hello"])
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "tr-deepl-nokey",
            "op": "translate",
            "params": {"src": src, "engine": "deepl", "target": "简体中文",
                       "out": os.path.join(self.work, "x.srt"),
                       "outputPolicy": "overwrite"}})
        self.assertEqual(response["error"]["code"], "secret-missing")
        self.assertIn("secret.deeplKey", response["error"]["message"])

    def test_deepl_adapter_passes_draft_key_only_in_memory(self):
        from features._api.commands import translate as tc
        src = self._src(["Hello"])
        out = os.path.join(self.work, "deepl.srt")
        captured = {}

        class FakeTranslator:
            def __init__(self, **kwargs):
                captured.update(kwargs)

            def probe(self):
                return True, "HTTP 200"

            def translate(self, chunk):
                for item in chunk:
                    item.translated_text = "译:" + item.original_text
                return chunk

        def fake_make(kind, **kwargs):
            captured["kind"] = kind
            return FakeTranslator(**kwargs)

        with mock.patch("features.translate.engine_translate.make_translator",
                        side_effect=fake_make):
            result = tc.run({"file": src, "to": "简体中文", "engine": "deepl",
                             "api_key": "abc", "deepl_pro": True,
                             "out": out}, lambda m: None)
        self.assertTrue(result["ok"])
        self.assertEqual(captured["api_key"], "abc")
        self.assertIs(captured["deepl_pro"], True)
        self.assertEqual(captured["kind"], "deepl")
        with open(out, encoding="utf-8-sig") as f:
            self.assertNotIn("ERROR", f.read())

    def test_service_secret_never_in_log_or_response(self):
        emitter = svc._Emitter("secret-test", "translate", stream=io.StringIO(),
                               extra_secrets=("abc",))
        emitter.log("key=abc")
        body = emitter._stream.getvalue()
        self.assertIn("敏感凭据", body)
        self.assertNotIn("key=abc", body)
        resp = svc._failure("secret-test", "translate",
                            svc.ServiceError("engine-error", "bad abc"),
                            emitter)
        self.assertNotIn("abc", json.dumps(resp, ensure_ascii=False))


class TranscribeTest(SchemaCase):
    def test_partial_missing_file(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "tr-missing", "op": "transcribe",
            "params": {"files": [{"src": os.path.join(self.work, "none.mp4"),
                                  "out": None}]}})
        self.assertEqual(response["status"], "partial")
        self.assertEqual(response["result"]["failed"], 1)
        self.assertIsNone(response["result"]["jobs"][0]["output"])

    def test_one_bad_file_does_not_discard_other_success(self):
        from features._api.commands import transcribe as tc
        a = os.path.join(self.work, "a.mp4")
        b = os.path.join(self.work, "b.mp4")
        for p in (a, b):
            with open(p, "wb") as f:
                f.write(b"x")
        out_a = os.path.join(self.work, "a.srt")
        out_b = os.path.join(self.work, "b.srt")

        def fake_run(payload, log):
            if payload["file"] == a:
                _write_srt(payload["out"], ["A"])
                return {"ok": True, "language": "ja"}
            return {"ok": False, "code": "engine-error", "error": "bad file"}

        request = {"version": "1.0.0", "requestId": "tr-mixed",
                   "op": "transcribe",
                   "params": {"files": [{"src": a, "out": out_a},
                                        {"src": b, "out": out_b}],
                              "outputPolicy": "overwrite"}}
        rid, op, params = svc.validate_request(request)
        emitter = svc._Emitter(rid, op, stream=io.StringIO())
        with mock.patch.object(tc, "run", side_effect=fake_run):
            response = svc._dispatch(rid, op, params, emitter, None)
        self.assert_envelope(response)
        self.assertEqual(response["status"], "partial")
        self.assertEqual(response["result"]["failed"], 1)
        self.assertIsNone(response["result"]["jobs"][0]["error"])
        self.assertEqual(response["result"]["jobs"][1]["error"], "bad file")
        self.assertEqual(response["result"]["active"]["output"], out_a)
        self.assertTrue(os.path.isfile(out_a))
        self.assertFalse(os.path.exists(out_b))

    def test_success_with_engine_mock(self):
        src = os.path.join(self.work, "clip.mp4")
        _write_srt(src, ["placeholder"])  # 只要求存在，真实转录被 mock
        out = os.path.join(self.work, "trans.srt")

        def fake_run(params, log):
            with open(params["out"], "w", encoding="utf-8") as f:
                f.write("1\n00:00:00,000 --> 00:00:01,000\nこんにちは\n")
            return {"ok": True, "source": src, "output": params["out"],
                    "language": "ja"}

        request = {"version": "1.0.0", "requestId": "tr-ok",
                   "op": "transcribe",
                   "params": {"files": [{"src": src, "out": out}],
                              "language": "ja", "outputPolicy": "overwrite"}}
        rid, op, params = svc.validate_request(request)
        emitter = svc._Emitter(rid, op, stream=io.StringIO())
        with mock.patch("features._api.commands.transcribe.run",
                        side_effect=fake_run):
            response = svc._dispatch(rid, op, params, emitter, None)
        self.assert_envelope(response)
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["jobs"][0]["count"], 1)
        self.assertEqual(response["result"]["jobs"][0]["language"], "ja")
        self.assertTrue(os.path.getsize(out) > 0)

    def test_tmpaudio_cleanup_on_transcribe_failure(self):
        from features._api.commands import transcribe as tc
        video = _make_media(self.work)
        if not video:
            self.skipTest("ffmpeg 短片生成失败")
        out = os.path.join(self.work, "fail.srt")
        seen = []

        fake_engine = SimpleNamespace(
            prepare_runtime_env=lambda: None,
            apply_asr_to_engine=lambda: (True, ""),
            ensure_ffmpeg=lambda: (FFMPEG, None))

        class FakeAsr:
            @staticmethod
            def set_ffmpeg(path):
                pass

            @staticmethod
            def transcribe(audio_path, config, callback=None):
                seen.append(audio_path)
                raise RuntimeError("boom")

        config = SimpleNamespace(transcribe_language="", transcribe_model="fake")
        task = SimpleNamespace(transcribe_config=config)
        with mock.patch.object(tc, "_engine", return_value=fake_engine), \
                mock.patch.object(tc, "_mod", return_value=FakeAsr), \
                mock.patch("engine_task_factory.TaskFactory.create_transcribe_task",
                           return_value=task):
            result = tc.run({"file": video, "lang": "ja", "out": out},
                            lambda m: None)
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "engine-error")
        self.assertEqual(len(seen), 1)
        self.assertIn(".tmpaudio.m4a", seen[0])
        self.assertFalse(os.path.exists(seen[0]), "失败后不得残留 tmpaudio")
        self.assertTrue(os.path.isfile(video), "源文件绝不能删除")
        self.assertFalse(os.path.exists(out))

    def test_legacy_overrides_are_logged_ignored(self):
        from features._api.commands import transcribe as tc
        logs = []
        tc._log_ignored({"file": "a.mp4", "mode": "whisper",
                         "model": "large", "language": "ja"}, logs.append)
        self.assertTrue(logs)
        self.assertIn("override-ignored", logs[0])
        self.assertIn("mode", logs[0])
        self.assertIn("model", logs[0])
        self.assertNotIn("whisper", logs[0])
        self.assertNotIn("large", logs[0])

    def test_format_validation_defaults_srt_and_accepts_vtt(self):
        base = {"version": "1.0.0", "requestId": "tr-fmt", "op": "transcribe",
                "params": {"files": [{"src": os.path.join(self.work, "a.mp4"),
                                      "out": None}]}}
        _, _, params = svc.validate_request(base)
        self.assertEqual(params["format"], "srt")
        base["params"]["format"] = "vtt"
        _, _, params = svc.validate_request(base)
        self.assertEqual(params["format"], "vtt")
        base["params"]["format"] = "ass"
        with self.assertRaises(svc.ServiceError) as ctx:
            svc.validate_request(base)
        self.assertEqual(ctx.exception.code, "invalid-request")

    def test_vtt_output_extension_and_roundtrip(self):
        from engine_asr_data import ASRData
        src = os.path.join(self.work, "clip-vtt.mp4")
        _write_srt(src, ["placeholder"])  # 只要求源文件存在，真实转录被 mock
        written = []

        def fake_run(params, log):
            written.append(params["out"])
            with open(params["out"], "w", encoding="utf-8") as f:
                f.write("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nこんにちは, world\n")
            return {"ok": True, "source": src, "output": params["out"],
                    "language": "ja"}

        request = {"version": "1.0.0", "requestId": "tr-vtt",
                   "op": "transcribe",
                   "params": {"files": [{"src": src, "out": None}],
                              "language": "ja", "format": "vtt",
                              "outputPolicy": "overwrite"}}
        rid, op, params = svc.validate_request(request)
        emitter = svc._Emitter(rid, op, stream=io.StringIO())
        with mock.patch("features._api.commands.transcribe.run",
                        side_effect=fake_run):
            response = svc._dispatch(rid, op, params, emitter, None)
        self.assert_envelope(response)
        self.assertTrue(response["ok"])
        out = response["result"]["jobs"][0]["output"]
        self.assertTrue(out.endswith(".vtt"), out)
        self.assertEqual(response["result"]["jobs"][0]["count"], 1)
        # 传给引擎的临时输出也必须是 .vtt，避免按 .srt 规则写错格式
        self.assertTrue(written and written[0].endswith(".vtt"), written)
        with open(out, encoding="utf-8") as f:
            content = f.read()
        self.assertTrue(content.startswith("WEBVTT\n\n"))
        self.assertIn("00:00:00.000 --> 00:00:01.000", content)
        self.assertIn("こんにちは, world", content)
        back = ASRData.from_subtitle_file(out)
        self.assertEqual(len(back.segments), 1)
        self.assertEqual(back.segments[0].transcript, "こんにちは, world")
        self.assertEqual(back.segments[0].start_time, 0)
        self.assertEqual(back.segments[0].end_time, 1000)


class ComposeTest(SchemaCase):
    def setUp(self):
        super().setUp()
        self.video = _make_media(self.work)
        if not self.video:
            self.skipTest("ffmpeg 短片生成失败")
        # 中文 + 空格子目录/文件名，专门压 Windows 滤镜路径
        subdir = os.path.join(self.work, "字幕 目录")
        os.makedirs(subdir, exist_ok=True)
        self.sub = os.path.join(subdir, "字幕 文件.srt")
        _write_srt(self.sub, ["Hello compose"])

    def test_soft_burn_mkv_real_success(self):
        for mode, ext in (("soft", "mp4"), ("burn", "mp4"), ("mkv", "mkv")):
            with self.subTest(mode=mode):
                out = os.path.join(self.work, "字幕 目录", "成品 %s.%s" % (mode, ext))
                _, response, _ = self.assert_service({
                    "version": "1.0.0", "requestId": "compose-" + mode,
                    "op": "compose",
                    "params": {"video": self.video, "sub": self.sub,
                               "mode": mode, "out": out,
                               "outputPolicy": "overwrite"}})
                self.assertTrue(response["ok"], response)
                self.assertEqual(response["result"]["mode"], mode)
                self.assertEqual(response["result"]["container"], ext)
                self.assertTrue(os.path.getsize(out) > 0)

    def test_mkv_with_mp4_is_rejected_before_engine(self):
        out = os.path.join(self.work, "bad.mp4")
        _, response, stderr = self.assert_service({
            "version": "1.0.0", "requestId": "compose-bad", "op": "compose",
            "params": {"video": self.video, "sub": self.sub, "mode": "mkv",
                       "out": out, "outputPolicy": "overwrite"}})
        self.assertEqual(response["error"]["code"], "invalid-output")
        self.assertFalse(os.path.exists(out))
        self.assertFalse(any("合成完成" in json.loads(l).get("message", "")
                             for l in stderr))

    def test_failure_partial_output_is_cleaned_and_marked(self):
        from features._api.commands import compose as cc
        out = os.path.join(self.work, "half.mp4")
        with open(out, "wb") as f:
            f.write(b"keep-existing")
        request = {"version": "1.0.0", "requestId": "compose-half",
                   "op": "compose",
                   "params": {"video": self.video, "sub": self.sub,
                              "mode": "soft", "out": out,
                              "outputPolicy": "overwrite"}}
        rid, op, params = svc.validate_request(request)
        emitter = svc._Emitter(rid, op, stream=io.StringIO())
        partial_path = {}

        def fake_run(payload, log):
            partial_path["p"] = payload["out"]
            with open(payload["out"], "wb") as f:
                f.write(b"half")
            return {"ok": False, "code": "engine-error",
                    "error": "boom", "partial_output": True}

        with mock.patch.object(cc, "run", side_effect=fake_run):
            try:
                svc._dispatch(rid, op, params, emitter, None)
            except svc.ServiceError as e:
                response = svc._failure(rid, op, e, emitter)
        self.assert_envelope(response)
        self.assertFalse(response["ok"])
        self.assertTrue(response["error"].get("partialOutput"))
        self.assertFalse(os.path.exists(partial_path["p"]), "半成品必须清理")
        with open(out, "rb") as f:
            self.assertEqual(f.read(), b"keep-existing", "失败不得毁掉既有输出")


class ProtocolTest(SchemaCase):
    def test_timeout_envelope_matches_schema(self):
        em = svc._Emitter("timeout-1", "compose", stream=io.StringIO())
        resp = svc._failure(
            "timeout-1", "compose",
            svc.ServiceError("timeout", "超时", status="timeout",
                             partial_output=True), em)
        self.assertEqual(resp["status"], "timeout")
        self.assertTrue(resp["error"]["partialOutput"])
        self.assert_envelope(resp)

    def test_invalid_request_still_one_json(self):
        p = subprocess.run(
            [PY, os.path.join(SRC, "features", "_subtitle_cli.py")],
            cwd=self.work, env=_service_env(self.data_root),
            input=b'{"version":"0.0.0","requestId":"bad-1","op":"calibrate","params":{}}',
            capture_output=True)
        lines = [l for l in p.stdout.decode().splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        response = json.loads(lines[0])
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assert_envelope(response)

    def test_extra_field_is_rejected(self):
        src = os.path.join(self.work, "a.srt")
        _write_srt(src, ["Hello"])
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "extra", "op": "calibrate",
            "params": {"src": src, "mode": "bi", "statsOnly": True,
                       "legacyMode": "x"}})
        self.assertEqual(response["error"]["code"], "invalid-request")


class LearnedKbIsolationTest(unittest.TestCase):
    """学习库隔离：按数据根解析（不随 cwd），测试期间真实库零写入。"""

    @staticmethod
    def _mkdtemp(prefix):
        # tempfile.tempdir 已被 core.shared.paths 指到 TEST_ROOT/data/tmp，
        # 而 SchemaCase 会反复清理 data 目录；显式 dir=TEST_ROOT 避免路径消失。
        return tempfile.mkdtemp(prefix=prefix, dir=TEST_ROOT)

    @staticmethod
    def _fingerprint(path):
        if not os.path.isfile(path):
            return None
        digest = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(chunk)
        st = os.stat(path)
        return (st.st_mtime_ns, st.st_size, digest.hexdigest())

    def test_uses_vt_data_root_not_cwd(self):
        """cwd 里没有库、VT_DATA_ROOT 里有库 → 读数据根，不读 cwd。"""
        old = os.getcwd()
        cwd_dir = self._mkdtemp("vt_kb_cwd_")
        root = self._mkdtemp("vt_kb_root_")
        kb = os.path.join(root, "subtitle_learned_kb.json")
        with open(kb, "w", encoding="utf-8") as f:
            f.write('{"meta": {"test": true}}')
        try:
            os.chdir(cwd_dir)
            with mock.patch.dict(os.environ, {"VT_DATA_ROOT": root}, clear=False):
                self.assertEqual(svc._learned_kb(), kb)
        finally:
            os.chdir(old)
            shutil.rmtree(cwd_dir, ignore_errors=True)
            shutil.rmtree(root, ignore_errors=True)

    def test_missing_data_root_kb_returns_none(self):
        root = self._mkdtemp("vt_kb_empty_")
        try:
            with mock.patch.dict(os.environ, {"VT_DATA_ROOT": root}, clear=False):
                self.assertIsNone(svc._learned_kb())
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_default_data_root_still_finds_user_library(self):
        """生产口径回归：未设 VT_DATA_ROOT 时仍加载 <程序根>/学习库。"""
        if not os.path.isfile(REAL_KB):
            self.skipTest("本机没有真实用户学习库，跳过生产回归")
        old = os.getcwd()
        cwd_dir = self._mkdtemp("vt_kb_prod_cwd_")
        try:
            os.chdir(cwd_dir)
            with mock.patch.dict(os.environ, {"VT_DATA_ROOT": ""}, clear=False):
                self.assertEqual(svc._learned_kb(), os.path.abspath(REAL_KB))
        finally:
            os.chdir(old)
            shutil.rmtree(cwd_dir, ignore_errors=True)

    def test_service_run_leaves_real_kb_untouched(self):
        """负例：以程序根为 cwd 跑真实服务，真实库 mtime/SHA256 前后一致。"""
        before = self._fingerprint(REAL_KB)
        if before is None:
            self.skipTest("本机没有真实用户学习库，跳过零写入负例")
        data_root = self._mkdtemp("vt_kb_isolated_")
        try:
            request = {
                "version": "1.0.0", "requestId": "kb-isolation",
                "op": "calibrate",
                "params": {"src": FIXTURE, "mode": "bi", "statsOnly": True},
            }
            p = subprocess.run(
                [PY, os.path.join(SRC, "features", "_subtitle_cli.py")],
                cwd=ROOT, env=_service_env(data_root),
                input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
                capture_output=True, timeout=180)
            self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "replace")[-600:])
            response = json.loads(p.stdout.decode("utf-8"))
            self.assertTrue(response["ok"])
            self.assertEqual(response["result"]["changes"], 108)
        finally:
            shutil.rmtree(data_root, ignore_errors=True)
        after = self._fingerprint(REAL_KB)
        self.assertEqual(before[0], after[0], "真实学习库 mtime 被改写")
        self.assertEqual(before[1], after[1], "真实学习库大小被改写")
        self.assertEqual(before[2], after[2], "真实学习库 SHA256 被改写")


class EmitterTest(unittest.TestCase):
    def test_short_secret_degrades_whole_message(self):
        body = io.StringIO()
        em = svc._Emitter("r", "translate", stream=body, extra_secrets=("abc",))
        em.log("secret abc here")
        event = json.loads(body.getvalue().splitlines()[0])
        self.assertNotIn("abc", event["message"])
        self.assertIn("敏感凭据", event["message"])

    def test_heartbeat_is_a_real_thread_log(self):
        body = io.StringIO()
        em = svc._Emitter("r", "calibrate", stream=body)
        old = svc.HEARTBEAT_SECONDS
        svc.HEARTBEAT_SECONDS = 0.05
        try:
            hb = svc._Heartbeat(em)
            hb.start()
            threading.Event().wait(0.16)
            hb.stop()
        finally:
            svc.HEARTBEAT_SECONDS = old
        events = [json.loads(l) for l in body.getvalue().splitlines() if l.strip()]
        self.assertGreaterEqual(len(events), 2)
        self.assertTrue(all(e["type"] == "log" and "心跳" in e["message"]
                            for e in events))


if __name__ == "__main__":
    unittest.main()
