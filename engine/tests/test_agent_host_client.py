# -*- coding: utf-8 -*-
"""上下文窗口自动解析单测（load_proposer / resolve_context_tokens）。

运行：
    tools\\python\\python.exe -m unittest tests.test_agent_host_client -v

口径（与 apps/desktop/src/shared/ai-model-caps.ts + calib-ai-config.ts 同步）：
手动 ai.contextTokens > 旧配置 calib_context_tokens > 端点发现快照（同模型 source=endpoint）
> 模型兜底表（deepseek-v4.1 1M 等）> 128000。
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features.pipeline import agent_host_client  # noqa: E402


class ResolveContextTokensTest(unittest.TestCase):
    def test_fallback_table_matches_model_max(self):
        cases = {
            "deepseek-v4.1-flash-1214": 1_000_000,
            "deepseek-v4-pro": 1_000_000,
            "deepseek-chat": 128_000,
            "glm-5.4": 1_048_576,
            "glm-5.3": 1_048_576,
            "glm-4.7": 200_000,
            "qwen3.8-max": 1_000_000,
            "qwen4-max": 1_000_000,
            "qwen-max": 128_000,
            "unknown-model": 128_000,
        }
        for model, expected in cases.items():
            with self.subTest(model=model):
                self.assertEqual(agent_host_client.resolve_context_tokens({}, model), expected)

    def test_manual_override_wins(self):
        settings = {"ai": {"contextTokens": 512000}}
        self.assertEqual(
            agent_host_client.resolve_context_tokens(settings, "deepseek-v4.1-flash-1214"), 512000
        )

    def test_endpoint_snapshot_same_model_wins_over_table(self):
        settings = {
            "ai": {
                "contextTokens": 0,
                "discovered": {
                    "model": "deepseek-v4.1-flash-1214",
                    "contextTokens": 512000,
                    "source": "endpoint",
                },
            }
        }
        self.assertEqual(
            agent_host_client.resolve_context_tokens(settings, "deepseek-v4.1-flash-1214"), 512000
        )

    def test_endpoint_snapshot_other_model_ignored(self):
        settings = {
            "ai": {
                "contextTokens": 0,
                "discovered": {
                    "model": "deepseek-v4.1-flash-1017",
                    "contextTokens": 512000,
                    "source": "endpoint",
                },
            }
        }
        self.assertEqual(
            agent_host_client.resolve_context_tokens(settings, "deepseek-v4.1-flash-1214"), 1_000_000
        )

    def test_fallback_snapshot_not_pinned(self):
        settings = {
            "ai": {
                "contextTokens": 0,
                "discovered": {
                    "model": "deepseek-v4.1-flash-1214",
                    "contextTokens": 128000,
                    "source": "fallback",
                },
            }
        }
        self.assertEqual(
            agent_host_client.resolve_context_tokens(settings, "deepseek-v4.1-flash-1214"), 1_000_000
        )

    def test_legacy_calib_context_tokens_kept(self):
        settings = {"ai": {}, "calib_context_tokens": 1000000, "model": "deepseek-v4.1-flash-1214"}
        self.assertEqual(
            agent_host_client.resolve_context_tokens(settings, "deepseek-v4.1-flash-1214"), 1000000
        )


class ResolveMaxOutputTokensTest(unittest.TestCase):
    def test_fallback_table_matches_model_max_output(self):
        cases = {
            "deepseek-v4.1-flash-1214": 393_216,
            "deepseek-v4-pro": 393_216,
            "deepseek-chat": 32_768,
            "glm-5.4": 131_072,
            "glm-4.7": 32_768,
            "qwen4-max": 262_144,
            "qwen3.8-flash": 131_072,
            "qwen3.7-max": 65_536,
            "qwen-max": 32_768,
            "unknown-model": 16_384,
        }
        for model, expected in cases.items():
            with self.subTest(model=model):
                self.assertEqual(agent_host_client.resolve_max_output_tokens({}, model), expected)

    def test_manual_override_wins(self):
        config = {"calibAdvanced": {"maxTokens": 65536}}
        self.assertEqual(
            agent_host_client.resolve_max_output_tokens({}, "deepseek-v4.1-flash-1214", config), 65536
        )

    def test_zero_means_auto(self):
        config = {"calibAdvanced": {"maxTokens": 0}}
        self.assertEqual(
            agent_host_client.resolve_max_output_tokens({}, "deepseek-v4.1-flash-1214", config), 393_216
        )

    def test_endpoint_snapshot_same_model_wins_over_table(self):
        settings = {
            "ai": {
                "discovered": {
                    "model": "deepseek-v4.1-flash-1214",
                    "source": "endpoint",
                    "models": [{"id": "deepseek-v4.1-flash-1214", "maxOutputTokens": 262144}],
                }
            }
        }
        self.assertEqual(
            agent_host_client.resolve_max_output_tokens(settings, "deepseek-v4.1-flash-1214"), 262144
        )

    def test_fallback_snapshot_ignored(self):
        settings = {
            "ai": {
                "discovered": {
                    "model": "deepseek-v4.1-flash-1214",
                    "source": "fallback",
                    "models": [{"id": "deepseek-v4.1-flash-1214", "maxOutputTokens": 65536}],
                }
            }
        }
        self.assertEqual(
            agent_host_client.resolve_max_output_tokens(settings, "deepseek-v4.1-flash-1214"), 393_216
        )


class LoadProposerContextTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="vt-agent-host-client-")
        os.makedirs(os.path.join(self.root, "userData"))
        self.addCleanup(shutil.rmtree, self.root, True)

    def _write_settings(self, payload):
        path = os.path.join(self.root, "userData", "settings.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)

    def test_load_proposer_reads_settings_and_auto_resolves(self):
        self._write_settings(
            {
                "version": 1,
                "ai": {
                    "baseUrl": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                    "textModel": "deepseek-v4.1-flash-1214",
                    "secret": "sk-test",
                    "contextTokens": 0,
                    "discovered": {
                        "model": "deepseek-v4.1-flash-1017",
                        "contextTokens": 128000,
                        "source": "fallback",
                    },
                },
            }
        )
        with mock.patch.dict(os.environ, {"VT_CALIB_PROPOSER_KIND": "agent"}, clear=False):
            proposer = agent_host_client.load_proposer(self.root)
        self.assertEqual(proposer["kind"], "agent")
        self.assertEqual(proposer["contextTokens"], 1_000_000)
        self.assertEqual(proposer["ai"]["roles"]["proposer"]["model"], "deepseek-v4.1-flash-1214")
        self.assertEqual(proposer["ai"]["roles"]["proposer"]["maxTokens"], 393_216)

    def test_load_proposer_manual_output_cap(self):
        self._write_settings(
            {
                "version": 1,
                "ai": {
                    "baseUrl": "https://example.com/v1",
                    "textModel": "deepseek-v4.1-flash-1214",
                    "secret": "sk-test",
                },
            }
        )
        with open(os.path.join(self.root, "userData", "config.json"), "w", encoding="utf-8") as handle:
            json.dump({"calibAdvanced": {"maxTokens": 65536}}, handle)
        with mock.patch.dict(os.environ, {"VT_CALIB_PROPOSER_KIND": "agent"}, clear=False):
            proposer = agent_host_client.load_proposer(self.root)
        self.assertEqual(proposer["ai"]["roles"]["proposer"]["maxTokens"], 65536)

    def test_load_proposer_manual_override(self):
        self._write_settings(
            {
                "version": 1,
                "ai": {
                    "baseUrl": "https://example.com/v1",
                    "textModel": "deepseek-v4.1-flash-1214",
                    "secret": "sk-test",
                    "contextTokens": 640000,
                },
            }
        )
        with mock.patch.dict(os.environ, {"VT_CALIB_PROPOSER_KIND": "agent"}, clear=False):
            proposer = agent_host_client.load_proposer(self.root)
        self.assertEqual(proposer["contextTokens"], 640000)


if __name__ == "__main__":
    unittest.main()