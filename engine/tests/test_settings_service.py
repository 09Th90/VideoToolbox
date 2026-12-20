# -*- coding: utf-8 -*-
"""settings 服务契约测试（无 Qt / 无真实网络 / 无真实数据迁移）。

运行：
    tools\\python\\python.exe -m unittest tests.test_settings_service -v

隔离原则：
* 进程级 VT_DATA_ROOT 指向系统临时目录，所有配置/凭据/引擎镜像只落临时目录；
* dataRoot 用例把 data_dir.txt 指针、APP_DIR、DATA_ROOT 全部改写到临时目录；
* AI/ASR 测试用 fake client/tester，不触发真实网络请求；
* CLI 端到端用例用独立临时数据根启动子进程。
"""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import traceback
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, ".."))
if SRC not in sys.path:
    sys.path.insert(0, SRC)

TEST_ROOT = tempfile.mkdtemp(prefix="vt_settings_test_")
os.environ["VT_DATA_ROOT"] = TEST_ROOT

# 先把共享路径/配置模块锁定到本测试的数据根：unittest discover 会按文件名
# 依次导入测试模块，若等别的模块先导入它们，DATA_ROOT 就被固定到别处。
from core.shared import config as _shared_config  # noqa: E402,F401
from core.shared import paths as _shared_paths  # noqa: E402,F401
from features import _settings_service as svc  # noqa: E402

PY = sys.executable
SECRET_A = "sk-selftest-SECRET-aaa-123456"
SECRET_B = "sk-selftest-SECRET-bbb-654321"


def _force_rmtree(path: str) -> None:
    """删临时数据目录；凭据文件是只读属性，先恢复写位。"""
    if not os.path.isdir(path):
        return
    for base, _dirs, files in os.walk(path):
        for name in files:
            try:
                os.chmod(os.path.join(base, name), stat.S_IWRITE | stat.S_IREAD)
            except OSError:
                pass
    shutil.rmtree(path, ignore_errors=True)


def _dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False)


class ServiceTestCase(unittest.TestCase):
    def setUp(self):
        self._old_data_root = os.environ.get("VT_DATA_ROOT")
        os.environ["VT_DATA_ROOT"] = TEST_ROOT
        try:
            from core.shared import ai as _shared_ai
            _shared_ai._AI_MOD = None  # 重新按当前数据根加载 ai_client
        except Exception:  # noqa: BLE001
            pass
        self.data_dir = os.path.join(TEST_ROOT, "data")
        _force_rmtree(self.data_dir)
        os.makedirs(self.data_dir, exist_ok=True)

    def tearDown(self):
        if self._old_data_root is None:
            os.environ.pop("VT_DATA_ROOT", None)
        else:
            os.environ["VT_DATA_ROOT"] = self._old_data_root

    def seed_secret(self, value: str, field: str = "api_key") -> None:
        svc._cred_store().set(field, value)

    def assert_no_secret(self, payload, *secrets: str) -> None:
        text = _dump(payload)
        for secret in secrets:
            self.assertNotIn(secret, text)


class GetAndPatchTest(ServiceTestCase):
    def test_get_never_returns_secret(self):
        self.seed_secret(SECRET_A)
        result = svc.get_settings()
        self.assertTrue(result["ok"])
        self.assertTrue(result["settings"]["ai"]["secretConfigured"])
        self.assert_no_secret(result, SECRET_A)
        self.assertNotIn('"api_key"', _dump(result))
        self.assertNotIn('"asr_api_key"', _dump(result))

    def test_patch_secret_keep_update_clear(self):
        self.seed_secret(SECRET_A)

        # 空 secret（甚至不写 secret）= 保留原密钥
        r1 = svc.patch_settings({"ai": {"textModel": "glm-keep-test"}})
        self.assertEqual(r1["secretActions"]["ai"], "kept")
        self.assertEqual(svc._cred_store().get("api_key"), SECRET_A)
        self.assert_no_secret(r1, SECRET_A)

        # 非空 secret = 更新；ai_config.json 仍不得出现明文
        r2 = svc.patch_settings({"ai": {"secret": SECRET_B}})
        self.assertEqual(r2["secretActions"]["ai"], "updated")
        self.assertEqual(svc._cred_store().get("api_key"), SECRET_B)
        with open(os.path.join(self.data_dir, "ai_config.json"), encoding="utf-8") as f:
            self.assertNotIn(SECRET_B, f.read())
        self.assert_no_secret(r2, SECRET_A, SECRET_B)

        # clearSecret = 显式清除
        r3 = svc.patch_settings({"ai": {"clearSecret": True}})
        self.assertEqual(r3["secretActions"]["ai"], "cleared")
        self.assertEqual(svc._cred_store().get("api_key"), "")
        self.assertFalse(r3["settings"]["ai"]["secretConfigured"])

    def test_empty_secret_keeps_when_new_fields_are_patched(self):
        self.seed_secret(SECRET_A)
        r = svc.patch_settings({"ai": {"secret": "", "baseUrl": "https://open.bigmodel.cn/api/paas/v4"}})
        self.assertEqual(r["secretActions"]["ai"], "kept")
        self.assertEqual(svc._cred_store().get("api_key"), SECRET_A)

    def test_patch_rejects_unknown_and_conflicting_fields(self):
        from features._settings_service import SettingsError

        with self.assertRaises(SettingsError) as ctx:
            svc.patch_settings({"ai": {"nope": 1}})
        self.assertEqual(ctx.exception.code, "unknown_field")
        with self.assertRaises(SettingsError) as ctx:
            svc.patch_settings({"ai": {"secret": "x", "clearSecret": True}})
        self.assertEqual(ctx.exception.code, "secret_conflict")
        with self.assertRaises(SettingsError) as ctx:
            svc.patch_settings({"asr": {"protocol": "OpenAI Whisper 兼容"}})
        self.assertEqual(ctx.exception.code, "invalid_value")

    def test_asr_secret_keep_update_clear(self):
        self.seed_secret(SECRET_A, "asr_api_key")

        r1 = svc.patch_settings({"asr": {"prompt": "keep-key"}})
        self.assertEqual(r1["secretActions"]["asr"], "kept")
        self.assertEqual(svc._cred_store().get("asr_api_key"), SECRET_A)

        r2 = svc.patch_settings({"asr": {"secret": SECRET_B}})
        self.assertEqual(r2["secretActions"]["asr"], "updated")
        self.assertEqual(svc._cred_store().get("asr_api_key"), SECRET_B)
        with open(os.path.join(self.data_dir, "ai_config.json"), encoding="utf-8") as f:
            self.assertNotIn(SECRET_B, f.read())
        self.assert_no_secret(r2, SECRET_A, SECRET_B)

        r3 = svc.patch_settings({"asr": {"clearSecret": True}})
        self.assertEqual(r3["secretActions"]["asr"], "cleared")
        self.assertEqual(svc._cred_store().get("asr_api_key"), "")
        self.assertFalse(r3["settings"]["asr"]["secretConfigured"])

    def test_dirs_patch_uses_atomic_config_and_backup(self):
        dl_a = os.path.join(TEST_ROOT, "downloads_a")
        dl_b = os.path.join(TEST_ROOT, "downloads_b")
        r1 = svc.patch_settings({"dirs": {"download": dl_a}})
        self.assertIn("dirs.download", r1["changed"])
        self.assertEqual(r1["settings"]["dirs"]["download"], os.path.abspath(dl_a))

        r2 = svc.patch_settings({"dirs": {"download": dl_b}})
        self.assertEqual(r2["settings"]["dirs"]["download"], os.path.abspath(dl_b))
        cfg_path = os.path.join(self.data_dir, "config.json")
        bak_path = cfg_path + ".bak"
        self.assertTrue(os.path.isfile(cfg_path))
        self.assertTrue(os.path.isfile(bak_path), "第二次写入必须保留上一份可用副本")
        with open(bak_path, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["download_dir"], os.path.abspath(dl_a))


class _FailingAiModule:
    """最小 AI 模块替身：读配置成功，写配置时把草稿密钥拼进异常原文。"""

    def __init__(self, secret: str):
        self.secret = secret

    def ai_load_config(self):
        return {}

    def ai_save_config(self, updates):
        raise RuntimeError("save failed key=%s" % updates.get("api_key"))


class ShortSecretRedactionTest(ServiceTestCase):
    """1–5 字符合成密钥：异常 / stdout / stderr / 返回值都不得回显。"""

    # 用不会与 JSON 键名 / 命令名（command、patch、message…）撞车的值，
    # 1–5 字符各一条；否则单字符密钥会把结构文案误判成泄漏。
    SHORT_SECRETS = ("z", "zz", "zzz", "zzzz", "zzzzz")

    def test_patch_save_failure_never_echoes_short_secret(self):
        for secret in self.SHORT_SECRETS:
            fake = _FailingAiModule(secret)
            out, err = io.StringIO(), io.StringIO()
            with mock.patch.object(svc, "_ai_api", return_value=fake):
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    with self.assertRaises(svc.SettingsError) as ctx:
                        svc.patch_settings({"ai": {"secret": secret}})
            error = ctx.exception.as_error()
            self.assertEqual(error["code"], "io_error")
            self.assertEqual(error["message"], svc._REDACTED_TEXT)
            self.assertTrue(ctx.exception.__suppress_context__)
            self.assert_no_secret({
                "exception": str(ctx.exception),
                "traceback": "".join(traceback.format_exception(ctx.exception)),
                "error": error,
                "stdout": out.getvalue(),
                "stderr": err.getvalue(),
            }, secret)

    def test_long_secret_still_uses_exact_placeholder(self):
        fake = _FailingAiModule(SECRET_A)
        with mock.patch.object(svc, "_ai_api", return_value=fake):
            with self.assertRaises(svc.SettingsError) as ctx:
                svc.patch_settings({"ai": {"secret": SECRET_A}})
        error = ctx.exception.as_error()
        self.assertEqual(error["code"], "io_error")
        self.assertNotIn(SECRET_A, error["message"])
        self.assertIn("***", error["message"])

    def test_six_char_boundary_uses_exact_replace(self):
        self.assertEqual(svc._redact("boom abcdef", ("abcdef",)), "boom ***")

    def test_test_target_detail_never_echoes_short_draft_secret(self):
        def boom(cfg):
            raise RuntimeError("probe rejected key=%s" % cfg.get("api_key"))

        for secret in self.SHORT_SECRETS:
            with mock.patch.object(svc, "_ai_client_factory", side_effect=boom):
                r = svc.test_target("ai", {"ai": {
                    "baseUrl": "https://fake.local/v1",
                    "textModel": "fake-model",
                    "secret": secret,
                }})
            self.assertFalse(r["passed"])
            self.assertEqual(r["detail"], svc._REDACTED_TEXT)
            self.assert_no_secret(r, secret)

    def test_asr_test_detail_never_echoes_short_draft_secret(self):
        def tester(cfg):
            raise RuntimeError("asr rejected key=%s" % cfg.get("asr_api_key"))

        for secret in self.SHORT_SECRETS:
            with mock.patch.object(svc, "_asr_tester", side_effect=tester):
                r = svc.test_target("asr", {"asr": {
                    "mode": "local",
                    "localModel": "large-v3",
                    "secret": secret,
                }})
            self.assertFalse(r["passed"])
            self.assertEqual(r["detail"], svc._REDACTED_TEXT)
            self.assert_no_secret(r, secret)

    def test_cli_fail_envelope_redacts_short_secret_on_stdout_and_stderr(self):
        from features import _settings_cli as cli

        for secret in self.SHORT_SECRETS:
            self.seed_secret(secret)
            args = argparse.Namespace(as_json=True)
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = cli._fail_envelope(args, "patch", RuntimeError("boom key=%s" % secret))
            self.assertEqual(code, 1)
            self.assertEqual(err.getvalue(), "")
            self.assertIn(svc._REDACTED_TEXT, out.getvalue())
            self.assert_no_secret({"stdout": out.getvalue(), "stderr": err.getvalue()}, secret)

    def test_generic_fallback_never_contains_the_secret_itself(self):
        # 通用文案本身也可能拼进短密钥（如「凭据」「详情」），必须换到安全候选。
        for secret in ("操作", "详情", "凭据", "失败", "省略", "***"):
            self.assertNotIn(secret, svc._redact("boom %s" % secret, (secret,)))

    def test_short_common_letter_degrades_whole_message(self):
        # 单字符密钥不做逐字符替换，整条降级，避免把 textModel 拆成乱码。
        self.assertEqual(svc._redact("textModel error", ("e",)), svc._REDACTED_TEXT)


class DataRootTest(ServiceTestCase):
    def setUp(self):
        super().setUp()
        from core.shared import env, paths

        self._env = env
        self._paths = paths
        self._orig = {}
        self.temp_app = os.path.join(TEST_ROOT, "app_default")
        os.makedirs(self.temp_app, exist_ok=True)
        self.pointer = os.path.join(TEST_ROOT, "data_dir_test.txt")
        if os.path.exists(self.pointer):
            os.remove(self.pointer)
        self.src_root = os.path.join(TEST_ROOT, "migrate_src")
        os.makedirs(os.path.join(self.src_root, "data"), exist_ok=True)
        with open(os.path.join(self.src_root, "data", "sentinel.txt"), "w", encoding="utf-8") as f:
            f.write("keep")

        for mod, attr, value in (
            (paths, "APP_DIR", self.temp_app),
            (paths, "DATA_ROOT_POINTER", self.pointer),
            (env, "APP_DIR", self.temp_app),
            (env, "DATA_ROOT_POINTER", self.pointer),
            (env, "DATA_ROOT", self.src_root),
        ):
            self._orig[(id(mod), attr)] = (mod, attr, getattr(mod, attr))
            setattr(mod, attr, value)

    def tearDown(self):
        for mod, attr, value in self._orig.values():
            setattr(mod, attr, value)
        if os.path.exists(self.pointer):
            os.remove(self.pointer)

    def test_patch_default_migrate_false_only_writes_pointer(self):
        target = os.path.join(TEST_ROOT, "new_root_default")
        r = svc.patch_settings({"dataRoot": {"path": target}})
        self.assertTrue(r["ok"])
        self.assertTrue(r["restartRequired"])
        self.assertFalse(r["dataRootOperation"]["migrate"])
        self.assertEqual(r["settings"]["dataRoot"]["pending"], os.path.abspath(target))
        with open(self.pointer, encoding="utf-8") as f:
            self.assertEqual(f.read().strip(), os.path.abspath(target))
        # migrate 默认 false：源 data/logs 不得被搬走
        self.assertTrue(os.path.isfile(os.path.join(self.src_root, "data", "sentinel.txt")))
        self.assertFalse(os.path.exists(os.path.join(target, "data", "sentinel.txt")))
        self.assertTrue(os.path.abspath(target).startswith(os.path.abspath(TEST_ROOT)))

    def test_patch_migrate_true_moves_only_into_temp(self):
        target = os.path.join(TEST_ROOT, "new_root_migrate")
        r = svc.patch_settings({"dataRoot": {"path": target, "migrate": True}})
        self.assertTrue(r["dataRootOperation"]["migrate"])
        self.assertTrue(os.path.isfile(os.path.join(target, "data", "sentinel.txt")))
        self.assertFalse(os.path.isfile(os.path.join(self.src_root, "data", "sentinel.txt")))
        self.assertTrue(os.path.abspath(target).startswith(os.path.abspath(TEST_ROOT)))

    def test_patch_reset_removes_pointer_and_marks_restart(self):
        target = os.path.join(TEST_ROOT, "new_root_reset")
        svc.patch_settings({"dataRoot": {"path": target}})
        self.assertTrue(os.path.isfile(self.pointer))
        r = svc.patch_settings({"dataRoot": {"reset": True}})
        self.assertTrue(r["restartRequired"])
        self.assertFalse(os.path.exists(self.pointer))
        self.assertIn("dataRoot.path", r["changed"])

    def test_patch_rejects_path_with_reset_true_before_writing_pointer(self):
        target = os.path.join(TEST_ROOT, "conflict_root")
        with self.assertRaises(svc.SettingsError) as ctx:
            svc.patch_settings({"dataRoot": {"path": target, "reset": True}})
        self.assertEqual(ctx.exception.code, "invalid_value")
        self.assertEqual(ctx.exception.field, "dataRoot.path")
        self.assertFalse(os.path.exists(self.pointer), "互斥失败不得先写指针再报错")
        self.assertFalse(os.path.exists(target))

    def test_patch_rejects_reset_false_without_path(self):
        with self.assertRaises(svc.SettingsError) as ctx:
            svc.patch_settings({"dataRoot": {"reset": False}})
        self.assertEqual(ctx.exception.code, "invalid_value")
        self.assertFalse(os.path.exists(self.pointer))

    def test_patch_path_with_reset_false_is_still_legal(self):
        target = os.path.join(TEST_ROOT, "reset_false_root")
        r = svc.patch_settings({"dataRoot": {"path": target, "reset": False}})
        self.assertTrue(r["ok"])
        self.assertFalse(r["dataRootOperation"]["reset"])
        self.assertEqual(r["settings"]["dataRoot"]["pending"], os.path.abspath(target))
        with open(self.pointer, encoding="utf-8") as f:
            self.assertEqual(f.read().strip(), os.path.abspath(target))


class FakeClient:
    def __init__(self, cfg):
        self.cfg = dict(cfg)
        self.model = cfg.get("model")

    def chat_text(self, prompt, max_tokens=0):
        return "正常"


class TestCommandTest(ServiceTestCase):
    def test_ai_draft_uses_saved_secret_without_network(self):
        self.seed_secret(SECRET_A)
        captured = {}

        def factory(cfg):
            captured.update(cfg)
            return FakeClient(cfg)

        with mock.patch.object(svc, "_ai_client_factory", side_effect=factory):
            r = svc.test_target("ai", {"ai": {"baseUrl": "https://fake.local/v1",
                                              "textModel": "fake-model",
                                              "secret": ""}})
        self.assertTrue(r["passed"])
        self.assertEqual(r["secret"], "kept")
        self.assertEqual(captured.get("api_key"), SECRET_A)
        self.assertEqual(captured.get("model"), "fake-model")
        self.assert_no_secret(r, SECRET_A)

    def test_ai_draft_secret_update_and_clear_state(self):
        self.seed_secret(SECRET_A)
        with mock.patch.object(svc, "_ai_client_factory", side_effect=lambda cfg: FakeClient(cfg)):
            r = svc.test_target("ai", {"ai": {"secret": SECRET_B}})
        self.assertEqual(r["secret"], "provided")
        self.assert_no_secret(r, SECRET_A, SECRET_B)

        with mock.patch.object(svc, "_ai_client_factory", side_effect=lambda cfg: FakeClient(cfg)):
            r2 = svc.test_target("ai", {"ai": {"clearSecret": True}})
        self.assertEqual(r2["secret"], "cleared")
        self.assertFalse(r2["passed"])  # 无密钥时探针应快速失败，不联网

    def test_asr_draft_uses_fake_tester(self):
        self.seed_secret(SECRET_A, "asr_api_key")
        captured = {}

        def tester(cfg):
            captured.update(cfg)
            return True, "fake-asr-ok"

        with mock.patch.object(svc, "_asr_tester", side_effect=tester):
            r = svc.test_target("asr", {"asr": {"mode": "local", "localModel": "large-v3"}})
        self.assertTrue(r["passed"])
        self.assertEqual(r["secret"], "kept")
        self.assertEqual(captured.get("asr_mode"), "local")
        self.assertEqual(captured.get("asr_api_key"), SECRET_A)
        self.assert_no_secret(r, SECRET_A)


class CalibSettingsTest(ServiceTestCase):
    """calib 六旋钮：复用 ai_config，不建第二配置源。"""

    FIELDS = ("chunkCues", "maxChars", "style", "thinking",
              "webEnabled", "reasoningEffort")

    def test_get_defaults(self):
        result = svc.get_settings()
        self.assertTrue(result["ok"])
        calib = result["settings"]["calib"]
        self.assertEqual(set(calib), set(self.FIELDS))
        self.assertEqual(calib["chunkCues"], 400)
        self.assertEqual(calib["maxChars"], 60000)
        self.assertEqual(calib["style"], "")
        self.assertIs(calib["thinking"], True)
        self.assertIs(calib["webEnabled"], True)
        self.assertEqual(calib["reasoningEffort"], "high")

    def test_patch_all_six_and_persist_in_ai_config(self):
        result = svc.patch_settings({"calib": {
            "chunkCues": 500, "maxChars": 80000, "style": "rewrite",
            "thinking": False, "webEnabled": False,
            "reasoningEffort": "max"}})
        self.assertTrue(result["ok"])
        calib = result["settings"]["calib"]
        self.assertEqual(calib["chunkCues"], 500)
        self.assertEqual(calib["maxChars"], 80000)
        self.assertEqual(calib["style"], "rewrite")
        self.assertIs(calib["thinking"], False)
        self.assertIs(calib["webEnabled"], False)
        self.assertEqual(calib["reasoningEffort"], "max")
        self.assertEqual(result["changed"], ["calib.chunkCues",
                                             "calib.maxChars",
                                             "calib.style",
                                             "calib.thinking",
                                             "calib.webEnabled",
                                             "calib.reasoningEffort"])
        # 真源仍是 data/ai_config.json，没有第二份 calib 配置
        cfg_path = os.path.join(self.data_dir, "ai_config.json")
        self.assertTrue(os.path.isfile(cfg_path))
        with open(cfg_path, encoding="utf-8-sig") as f:
            cfg = json.load(f)
        self.assertEqual(cfg["calib_chunk_cues"], 500)
        self.assertEqual(cfg["calib_max_chars"], 80000)
        extra = [n for n in os.listdir(self.data_dir)
                 if "calib" in n.lower() and n.endswith(".json")]
        self.assertEqual(extra, [])

    def test_patch_preserves_ai_and_secret(self):
        self.seed_secret(SECRET_A)
        r1 = svc.patch_settings({"ai": {"textModel": "glm-4.7-flash"}})
        baseline = r1["settings"]["ai"]["textModel"]
        result = svc.patch_settings({"calib": {"chunkCues": 120}})
        self.assertTrue(result["ok"])
        self.assertTrue(result["settings"]["ai"]["secretConfigured"])
        self.assert_no_secret(result, SECRET_A)
        self.assertEqual(result["settings"]["ai"]["textModel"], baseline)

    def test_rejects_unknown_empty_and_out_of_range(self):
        bad = [
            ({"calib": {}}, "invalid_request"),
            ({"calib": {"foo": 1}}, "unknown_field"),
            ({"calib": {"chunkCues": 19}}, "invalid_value"),
            ({"calib": {"chunkCues": 1001}}, "invalid_value"),
            ({"calib": {"chunkCues": True}}, "invalid_value"),
            ({"calib": {"maxChars": 999}}, "invalid_value"),
            ({"calib": {"maxChars": 200001}}, "invalid_value"),
            ({"calib": {"style": "bad"}}, "invalid_value"),
            ({"calib": {"reasoningEffort": "ultra"}}, "invalid_value"),
            ({"calib": {"thinking": 1}}, "invalid_value"),
        ]
        for patch, code in bad:
            with self.subTest(patch=patch):
                with self.assertRaises(svc.SettingsError) as ctx:
                    svc.patch_settings(patch)
                self.assertEqual(ctx.exception.code, code)

    def test_style_aliases_are_legal(self):
        for style in ("", "auto", "term", "term-locked", "rewrite"):
            with self.subTest(style=style):
                result = svc.patch_settings({"calib": {"style": style}})
                self.assertTrue(result["ok"])
                self.assertEqual(result["settings"]["calib"]["style"], style)


class CliTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="vt_settings_cli_", dir=TEST_ROOT)

    def tearDown(self):
        _force_rmtree(self.root)

    def run_cli(self, args, payload=None, data_root=None, timeout=180):
        env = os.environ.copy()
        env["VT_DATA_ROOT"] = data_root or self.root
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUTF8"] = "1"
        body = None
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False)
        return subprocess.run(
            [PY, os.path.join(SRC, "agent_cli.py"), *args],
            cwd=ROOT, env=env, input=body, capture_output=True, text=True,
            encoding="utf-8", timeout=timeout,
        )

    def seed_secret(self, value, data_root=None):
        root = data_root or self.root
        data = os.path.join(root, "data")
        os.makedirs(data, exist_ok=True)
        with open(os.path.join(data, "credentials.json"), "w", encoding="utf-8") as f:
            json.dump({"version": 1, "updated_at": "", "api_key": value}, f)

    def test_cli_get_has_no_secret_and_no_qt(self):
        self.seed_secret(SECRET_A)
        proc = self.run_cli(["settings", "get", "--json"])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertNotIn(SECRET_A, proc.stdout)
        out = json.loads(proc.stdout)
        self.assertTrue(out["ok"])
        self.assertTrue(out["settings"]["ai"]["secretConfigured"])

        # 独立进程确认无 Qt：只调用服务层，不 import 任何页面/壳层
        code = (
            "import sys, json; sys.path.insert(0, %r);"
            "from features import _settings_service as s;"
            "r = s.get_settings();"
            "qt = ('PySide6' in sys.modules) or any(m == 'vt_app' or m.startswith('vt_app.') for m in sys.modules);"
            "print(json.dumps({'ok': r['ok'], 'qt': qt}, ensure_ascii=False))"
            % SRC
        )
        env = os.environ.copy()
        env["VT_DATA_ROOT"] = self.root
        env["PYTHONIOENCODING"] = "utf-8"
        probe = subprocess.run([PY, "-c", code], cwd=ROOT, env=env,
                               capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(probe.returncode, 0, probe.stderr)
        info = json.loads(probe.stdout.strip().splitlines()[-1])
        self.assertTrue(info["ok"])
        self.assertFalse(info["qt"], "服务层不得 import PySide6/vt_app")

    def test_cli_patch_and_clear_secret_via_stdin(self):
        proc = self.run_cli(["settings", "patch", "--stdin", "--json"],
                            payload={"ai": {"textModel": "glm-cli-test", "secret": SECRET_B}})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertNotIn(SECRET_B, proc.stdout)
        out = json.loads(proc.stdout)
        self.assertEqual(out["secretActions"]["ai"], "updated")
        with open(os.path.join(self.root, "data", "ai_config.json"), encoding="utf-8") as f:
            self.assertNotIn(SECRET_B, f.read())
        with open(os.path.join(self.root, "data", "credentials.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["api_key"], SECRET_B)

        proc2 = self.run_cli(["settings", "patch", "--stdin", "--json"],
                             payload={"ai": {"clearSecret": True}})
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        out2 = json.loads(proc2.stdout)
        self.assertFalse(out2["settings"]["ai"]["secretConfigured"])

    def test_cli_test_target_fails_fast_without_network(self):
        proc = self.run_cli(["settings", "test", "--target", "asr", "--stdin", "--json"],
                            payload={"asr": {"baseUrl": "https://example.invalid/v1",
                                             "model": "fake"}})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        out = json.loads(proc.stdout)
        self.assertTrue(out["ok"])
        self.assertFalse(out["passed"])
        self.assertIn("密钥", out["detail"])

        proc2 = self.run_cli(["settings", "test", "--target", "ai", "--stdin", "--json"],
                             payload={"ai": {"textModel": "fake"}})
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        out2 = json.loads(proc2.stdout)
        self.assertFalse(out2["passed"])
        self.assertIn("未配置密钥", out2["detail"])

    def test_cli_error_envelope_matches_schema(self):
        try:
            import jsonschema
        except ImportError:
            self.skipTest("未安装 jsonschema")
        schema_path = os.path.join(TS_PROJECT, "contracts", "settings-service.schema.json")
        with open(schema_path, encoding="utf-8") as f:
            schema = json.load(f)
        proc = self.run_cli(["settings", "patch", "--stdin", "--json"],
                            payload={"ai": {"nope": 1}})
        self.assertEqual(proc.returncode, 1, proc.stderr)
        out = json.loads(proc.stdout)
        self.assertFalse(out["ok"])
        self.assertEqual(out["error"]["code"], "unknown_field")
        jsonschema.Draft202012Validator(schema).validate(out)

    def test_cli_does_not_touch_ts_config_json(self):
        ts_config = os.path.join(TS_PROJECT, "config.local.json")
        before = None
        if os.path.isfile(ts_config):
            with open(ts_config, "rb") as f:
                before = f.read()
        proc = self.run_cli(["settings", "patch", "--stdin", "--json"],
                            payload={"ai": {"secret": SECRET_B}, "dirs": {"download": self.root}})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        if before is None:
            self.assertFalse(os.path.exists(ts_config), "不得新建 TS 侧 config.json")
        else:
            with open(ts_config, "rb") as f:
                self.assertEqual(f.read(), before, "不得改写 TS 侧 config.json")


class ContractSchemaTest(ServiceTestCase):
    """响应与 stdin 请求都按目标工程 contracts/settings-service.schema.json 校验。"""

    @classmethod
    def setUpClass(cls):
        try:
            import jsonschema  # noqa: F401
        except ImportError:
            raise unittest.SkipTest("未安装 jsonschema，跳过契约校验")
        schema_path = os.path.join(TS_PROJECT, "contracts", "settings-service.schema.json")
        with open(schema_path, encoding="utf-8") as f:
            cls.schema = json.load(f)

    def validate(self, instance):
        import jsonschema
        jsonschema.Draft202012Validator(self.schema).validate(instance)

    def patch_validator(self):
        import jsonschema
        base = {k: v for k, v in self.schema.items() if k != "oneOf"}
        return jsonschema.Draft202012Validator(dict(base, **{"$ref": "#/$defs/PatchRequest"}))

    def test_get_response_matches_schema(self):
        self.seed_secret(SECRET_A)
        self.validate(svc.get_settings())

    def test_patch_and_test_responses_match_schema(self):
        self.seed_secret(SECRET_A)
        r = svc.patch_settings({"ai": {"textModel": "glm-schema", "secret": SECRET_B},
                                "dirs": {"download": os.path.join(TEST_ROOT, "schema_dl")}})
        self.validate(r)
        with mock.patch.object(svc, "_ai_client_factory", side_effect=lambda cfg: FakeClient(cfg)):
            t = svc.test_target("ai", {"ai": {"baseUrl": "https://fake.local/v1",
                                              "textModel": "fake-model"}})
        self.validate(t)

    def test_patch_and_test_requests_match_schema(self):
        import jsonschema
        patch_req = {
            "ai": {"enabled": True, "baseUrl": "https://x.local/v1", "textModel": "m",
                   "visionModel": "v", "secret": "", "clearSecret": False},
            "asr": {"mode": "service", "protocol": "openai", "diarize": False,
                    "separate": True, "localModel": "large-v3"},
            "dirs": {"download": "C:\\downloads"},
            "dataRoot": {"path": "C:\\vt-data", "migrate": False},
        }
        jsonschema.Draft202012Validator(
            {k: v for k, v in self.schema.items() if k != "oneOf"}
            | {"$ref": "#/$defs/PatchRequest"}
        ).validate(patch_req)
        test_req = {"asr": {"mode": "local", "localModel": "large-v3", "secret": ""}}
        jsonschema.Draft202012Validator(
            {k: v for k, v in self.schema.items() if k != "oneOf"}
            | {"$ref": "#/$defs/TestRequest"}
        ).validate(test_req)
        # 同一字段段内 secret 非空 + clearSecret=true 必须被契约拒绝
        bad = {"ai": {"secret": "x", "clearSecret": True}}
        with self.assertRaises(jsonschema.ValidationError):
            jsonschema.Draft202012Validator(
                {k: v for k, v in self.schema.items() if k != "oneOf"}
                | {"$ref": "#/$defs/PatchRequest"}
            ).validate(bad)

    def test_data_root_patch_mutual_exclusion(self):
        import jsonschema

        data_root = self.schema["$defs"]["DataRootPatch"]
        self.assertIn("oneOf", data_root, "DataRootPatch 必须用 oneOf 做互斥")
        self.assertNotIn("anyOf", data_root)

        validator = self.patch_validator()
        legal = (
            {"dataRoot": {"path": "C:\\vt-data"}},
            {"dataRoot": {"path": "C:\\vt-data", "migrate": True}},
            {"dataRoot": {"path": "C:\\vt-data", "reset": False}},
            {"dataRoot": {"reset": True}},
            {"dataRoot": {"reset": True, "migrate": False}},
        )
        for payload in legal:
            validator.validate(payload)

        illegal = (
            {"dataRoot": {"path": "C:\\vt-data", "reset": True}},
            {"dataRoot": {"reset": False}},
            {"dataRoot": {"migrate": True}},
        )
        for payload in illegal:
            with self.assertRaises(jsonschema.ValidationError):
                validator.validate(payload)


class FeatureManifestContractTest(unittest.TestCase):
    """settings 积木清单按目标工程 contracts/feature.schema.json 校验。"""

    def test_settings_manifest_matches_feature_schema(self):
        try:
            import jsonschema
        except ImportError:
            self.skipTest("未安装 jsonschema")

        manifest_path = os.path.join(TS_PROJECT, "apps", "desktop", "src", "renderer",
                                     "src", "features", "settings", "feature.json")
        schema_path = os.path.join(TS_PROJECT, "contracts", "feature.schema.json")
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)
        with open(schema_path, encoding="utf-8") as f:
            schema = json.load(f)

        jsonschema.Draft202012Validator(schema).validate(manifest)

        services = manifest.get("services")
        self.assertIsInstance(services, list)
        self.assertEqual(len(services), 7)
        for item in services:
            self.assertIsInstance(item, dict, "services 的每一项按现有 schema 是对象声明")
            self.assertTrue(item.get("id"))
            self.assertTrue(item.get("channel"))
        self.assertEqual(
            sorted(item["id"] for item in services),
            sorted(["settings.get", "settings.patch", "settings.test",
                    "settings.pickDirectory", "ai.discover", "dialog.pickMedia",
                    "appearance.image"]),
        )
        self.assertEqual(
            sorted(item["channel"] for item in services),
            sorted(["settings:get", "settings:patch", "settings:test",
                    "settings:pickDirectory", "ai:discover", "dialog:pickMedia",
                    "appearance:image"]),
        )


class RegressionTest(unittest.TestCase):
    """status / info 不回归（独立临时数据根）。"""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="vt_settings_reg_", dir=TEST_ROOT)

    def tearDown(self):
        _force_rmtree(self.root)

    def run_cli(self, args, timeout=240):
        env = os.environ.copy()
        env["VT_DATA_ROOT"] = self.root
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUTF8"] = "1"
        return subprocess.run([PY, os.path.join(SRC, "agent_cli.py"), *args],
                              cwd=ROOT, env=env, capture_output=True, text=True,
                              encoding="utf-8", timeout=timeout)

    def test_status_lists_20_features(self):
        proc = self.run_cli(["status", "--json"])
        self.assertEqual(proc.returncode, 0, proc.stderr[-4000:])
        out = json.loads(proc.stdout)
        self.assertTrue(out["ok"])
        self.assertEqual(len(out.get("features") or []), 20)
        self.assertIn("ai", out)
        self.assertIn("data_root", out)

    def test_info_still_reads_subtitle(self):
        fixture = os.path.join(TS_PROJECT, "tools", "fixtures", "fixture_bi.srt")
        self.assertTrue(os.path.isfile(fixture), fixture)
        proc = self.run_cli(["info", fixture, "--json"])
        self.assertEqual(proc.returncode, 0, proc.stderr[-4000:])
        out = json.loads(proc.stdout)
        self.assertTrue(out["ok"])
        self.assertEqual(out["kind"], "subtitle")
        self.assertEqual(out["n_cues"], 142)


if __name__ == "__main__":
    unittest.main(verbosity=2)
