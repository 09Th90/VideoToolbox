# -*- coding: utf-8 -*-
# @version 4.26.1
"""status / info 只读服务契约测试（无 Qt / 无写入 / 无真实网络）。

运行：
    tools\\python\\python.exe -m unittest tests.test_status_info_contract -v

覆盖：
* status 真实 CLI：19 个功能、feature_probe 的 find_spec 口径、无 --ping；
* info 真实 CLI：字幕 142 cue / 数值时长、媒体音轨时长与编码、失败信封；
* 成功与失败样例都过 contracts/status-info.schema.json；
* 子进程断言 PySide6 / vt_app 未进入 sys.modules；
* 真实配置文件 mtime 前后不变；socket.create_connection 被 mock 拦截。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, "..", "视频工具箱-TypeScript"))
SCHEMA_PATH = (os.environ.get("VT_STATUS_INFO_SCHEMA")
               or os.path.join(TS_PROJECT, "contracts", "status-info.schema.json"))
ROUND3 = os.path.join(TS_PROJECT, "docs", "round3")
FIXTURE = os.path.join(TS_PROJECT, "tools", "fixtures", "fixture_bi.srt")
SYSTEM_WAV = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"),
                          "Media", "Windows Navigation Start.wav")
PY = sys.executable
CLI = os.path.join(SRC, "agent_cli.py")

if SRC not in sys.path:
    sys.path.insert(0, SRC)

#: 契约错误信封与所有字段都不得出现的凭据片段。
FORBIDDEN = ("api_key", "asr_api_key", "Authorization", "Bearer ", "sk-")


def _env() -> dict:
    """子进程环境：UTF-8；剔除测试进程可能设置的 VT_DATA_ROOT，读真实只读配置。"""
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env.pop("VT_DATA_ROOT", None)
    return env


def run_cli(args, timeout=120):
    """跑一次真实 CLI，返回 (exit_code, JSON 信封, CompletedProcess)。"""
    proc = subprocess.run(
        [PY, CLI, *args], cwd=ROOT, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=timeout, env=_env())
    payload = json.loads(proc.stdout) if proc.stdout.strip() else None
    return proc.returncode, payload, proc


def run_py_json(code: str, args=()):
    """在独立 Python 进程里跑一段探测代码，要求 stdout 是单个 JSON 对象。"""
    proc = subprocess.run(
        [PY, "-c", code, *args], cwd=ROOT, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=120, env=_env())
    if proc.returncode != 0:
        raise AssertionError("Python 探测失败：\n" + proc.stderr)
    return json.loads(proc.stdout)


class ContractTestCase(unittest.TestCase):
    """加载 JSON Schema；缺 jsonschema 或契约文件时明确 skip。"""

    @classmethod
    def setUpClass(cls):
        try:
            import jsonschema  # noqa: PLC0415
        except ImportError:
            raise unittest.SkipTest("未安装 jsonschema，跳过契约 schema 校验")
        if not os.path.isfile(SCHEMA_PATH):
            raise unittest.SkipTest("契约文件不存在：%s" % SCHEMA_PATH)
        with open(SCHEMA_PATH, encoding="utf-8") as f:
            schema = json.load(f)
        jsonschema.Draft202012Validator.check_schema(schema)
        cls.validator = jsonschema.Draft202012Validator(schema)

    def assert_schema(self, payload):
        errors = sorted(self.validator.iter_errors(payload),
                        key=lambda e: list(e.absolute_path))
        if errors:
            detail = "\n".join("- %s: %s" % (list(e.absolute_path), e.message)
                               for e in errors)
            self.fail("JSON Schema 校验失败：\n" + detail)

    def assert_no_secrets(self, payload):
        text = json.dumps(payload, ensure_ascii=False)
        for needle in FORBIDDEN:
            self.assertNotIn(needle, text)


class StatusContractTest(ContractTestCase):
    def test_status_success_and_19_feature_semantics(self):
        code, payload, proc = run_cli(["status", "--json"])
        self.assertEqual(code, 0, proc.stderr)
        self.assert_schema(payload)
        self.assertIs(payload["ok"], True)
        self.assertEqual(payload["version"], "1.0.0")

        feats = payload["features"]
        self.assertIsInstance(feats, list)
        self.assertEqual(len(feats), 19)
        ids = [f["id"] for f in feats]
        self.assertEqual(len(set(ids)), 19)
        self.assertIn("status", ids)
        self.assertIn("info", ids)

        probe = payload["feature_probe"]
        self.assertEqual(probe["method"], "find_spec")
        self.assertEqual(probe["scope"], "module_presence")
        self.assertIs(probe["end_to_end"], False)
        self.assertEqual(probe["count"], 19)
        self.assertEqual(probe["available"], 19)
        self.assertEqual(probe["methods"],
                         {"find_spec": 16, "manifest": 2,
                          "check": 1, "unavailable": 0})
        self.assertEqual(sum(probe["methods"].values()), probe["count"])
        self.assertIn("不代表功能已端到端", probe["note"])

        # status:get 不得追加 --ping；没有 ping 字段就不会发起真实 AI 请求。
        self.assertNotIn("ping", payload["ai"])
        self.assert_no_secrets(payload)

    def test_status_error_envelope_matches_schema(self):
        from features._api import dispatch  # noqa: PLC0415
        with mock.patch("features._api.commands.status._engine",
                        side_effect=RuntimeError("boom")):
            result = dispatch("status", {})
        self.assertIs(result["ok"], False)
        self.assertIn("boom", result["error"])
        self.assert_schema(result)
        self.assert_no_secrets(result)

    def test_schema_rejects_ping_payload(self):
        """--ping 输出不属于 status:get 契约；带 ai.ping 必须被 schema 拒绝。"""
        code, payload, proc = run_cli(["status", "--json"])
        self.assertEqual(code, 0, proc.stderr)
        payload = json.loads(json.dumps(payload))  # 深拷贝，避免改动原对象
        payload["ai"]["ping"] = {"ok": True, "detail": "would be a real network call"}
        errors = list(self.validator.iter_errors(payload))
        self.assertTrue(errors, "带 ai.ping 的 status 输出必须被契约拒绝")

    def test_status_does_not_import_qt(self):
        code = (
            "import json,sys;"
            "sys.path.insert(0,'src');"
            "from features._api.commands.status import run;"
            "r=run({}, lambda m: None);"
            "print(json.dumps({'ok':r.get('ok'),"
            "'qt':[m for m in ('PySide6','vt_app') if m in sys.modules]}))"
        )
        result = run_py_json(code)
        self.assertIs(result["ok"], True)
        self.assertEqual(result["qt"], [])

    def test_status_does_not_open_socket(self):
        import socket  # noqa: PLC0415
        from features._api.commands.status import run  # noqa: PLC0415
        with mock.patch.object(socket, "create_connection",
                               side_effect=AssertionError("network blocked")):
            result = run({}, lambda m: None)
        self.assertIs(result["ok"], True)
        self.assertEqual(len(result["features"]), 19)


class InfoContractTest(ContractTestCase):
    def test_subtitle_fixture_has_142_cues_and_numeric_duration(self):
        if not os.path.isfile(FIXTURE):
            self.skipTest("夹具不存在：%s" % FIXTURE)
        code, payload, proc = run_cli(["info", FIXTURE, "--json"])
        self.assertEqual(code, 0, proc.stderr)
        self.assert_schema(payload)
        self.assertIs(payload["ok"], True)
        self.assertEqual(payload["kind"], "subtitle")
        self.assertEqual(payload["format"], "srt")
        self.assertEqual(payload["n_cues"], 142)
        self.assertEqual(payload["n_translated"], 0)
        self.assertEqual(payload["duration_sec"], 59.5)
        self.assertEqual(payload["time_span"],
                         "00:00:00.000 → 00:00:59.500")
        self.assertTrue(os.path.isabs(payload["file"]))
        self.assert_no_secrets(payload)

    def test_media_audio_has_duration_size_and_codec(self):
        if not os.path.isfile(SYSTEM_WAV):
            self.skipTest("系统 WAV 不存在：%s" % SYSTEM_WAV)
        code, payload, proc = run_cli(["info", SYSTEM_WAV, "--json"])
        self.assertEqual(code, 0, proc.stderr)
        self.assert_schema(payload)
        self.assertIs(payload["ok"], True)
        self.assertEqual(payload["kind"], "audio")
        self.assertGreater(payload["duration_sec"], 0)
        self.assertGreater(payload["size_bytes"], 0)
        self.assertEqual(payload["format"], "wav")
        self.assertIsNone(payload["video"])
        self.assertTrue(payload["audio"]["codec"])
        self.assertEqual(payload["n_streams"], 1)
        self.assert_no_secrets(payload)

    def test_missing_file_returns_structured_error(self):
        missing = os.path.join(tempfile.gettempdir(),
                               "vt_round3_missing_%s.srt" % os.getpid())
        self.assertFalse(os.path.exists(missing))
        code, payload, proc = run_cli(["info", missing, "--json"])
        self.assertEqual(code, 1)
        self.assert_schema(payload)
        self.assertIs(payload["ok"], False)
        self.assertIn("文件不存在", payload["error"])
        self.assert_no_secrets(payload)

    def test_info_does_not_import_qt(self):
        if not os.path.isfile(FIXTURE):
            self.skipTest("夹具不存在：%s" % FIXTURE)
        code = (
            "import json,sys;"
            "sys.path.insert(0,'src');"
            "from features._api.commands.info import run;"
            "r=run({'file': sys.argv[1]}, lambda m: None);"
            "print(json.dumps({'ok':r.get('ok'),"
            "'qt':[m for m in ('PySide6','vt_app') if m in sys.modules]}))"
        )
        result = run_py_json(code, [FIXTURE])
        self.assertIs(result["ok"], True)
        self.assertEqual(result["qt"], [])

    def test_info_does_not_open_socket(self):
        if not os.path.isfile(FIXTURE):
            self.skipTest("夹具不存在：%s" % FIXTURE)
        import socket  # noqa: PLC0415
        from features._api.commands.info import run  # noqa: PLC0415
        with mock.patch.object(socket, "create_connection",
                               side_effect=AssertionError("network blocked")):
            result = run({"file": FIXTURE}, lambda m: None)
        self.assertIs(result["ok"], True)
        self.assertEqual(result["n_cues"], 142)


class ReadOnlyAndSamplesTest(ContractTestCase):
    def test_real_config_files_are_not_written(self):
        targets = [
            os.path.join(ROOT, "data", "ai_config.json"),
            os.path.join(ROOT, "data", "credentials.json"),
            os.path.join(ROOT, "data", "config.json"),
        ]
        before = {p: os.stat(p).st_mtime_ns for p in targets
                  if os.path.isfile(p)}
        if not before:
            self.skipTest("真实配置文件不存在，无法做 mtime 对照")
        run_cli(["status", "--json"])
        if os.path.isfile(FIXTURE):
            run_cli(["info", FIXTURE, "--json"])
        after = {p: os.stat(p).st_mtime_ns for p in targets
                 if os.path.isfile(p)}
        self.assertEqual(before, after)

    def test_documented_samples_match_schema(self):
        samples = {
            "status-success.json": "status",
            "info-subtitle-success.json": "subtitle",
            "info-media-success.json": "media",
            "info-error.json": "error",
        }
        loaded = {}
        for name in samples:
            path = os.path.join(ROUND3, name)
            self.assertTrue(os.path.isfile(path), "缺少真实样例：%s" % path)
            with open(path, encoding="utf-8") as f:
                payload = json.load(f)
            self.assert_schema(payload)
            self.assert_no_secrets(payload)
            loaded[name] = payload

        status = loaded["status-success.json"]
        self.assertIs(status["ok"], True)
        self.assertEqual(len(status["features"]), 19)
        self.assertEqual(status["feature_probe"]["method"], "find_spec")
        self.assertIs(status["feature_probe"]["end_to_end"], False)
        self.assertEqual(status["feature_probe"]["available"], 19)

        subtitle = loaded["info-subtitle-success.json"]
        self.assertEqual(subtitle["kind"], "subtitle")
        self.assertEqual(subtitle["n_cues"], 142)
        self.assertEqual(subtitle["duration_sec"], 59.5)

        media = loaded["info-media-success.json"]
        self.assertIn(media["kind"], ("audio", "video"))
        self.assertGreater(media["duration_sec"], 0)

        error = loaded["info-error.json"]
        self.assertIs(error["ok"], False)
        self.assertIn("文件不存在", error["error"])


if __name__ == "__main__":
    unittest.main()
