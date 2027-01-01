# -*- coding: utf-8 -*-
"""新增能力单测：decision_ask 降级、同源视觉覆盖、会话绑定 mediaPath。"""
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "python"))
import calib_mcp_server as m  # noqa: E402


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def test_tool_surface() -> None:
    names = [t["name"] for t in m.TOOLS]
    assert len(names) == 31, len(names)
    assert "decision_ask" in names
    for name in ("media_audio_evidence", "media_frame_evidence"):
        schema = next(t["inputSchema"] for t in m.TOOLS if t["name"] == name)
        assert "required" not in schema or "path" not in (schema.get("required") or [])
        assert "sessionId" in schema["properties"]


def test_decision_unavailable_is_graceful() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="vt_decision_test_"))
    old = m._media_data_dir
    os.environ.pop("VT_DECISION_CACHE_DIR", None)
    try:
        _write_json(tmp / "settings.json", {
            "ai": {
                "enabled": True,
                "baseUrl": "https://unsupported.example.invalid/v1",
                "textModel": "glm-4.6v",
                "key": "sk-dummy-decision-key",
            }
        })
        m._media_data_dir = lambda: tmp  # type: ignore[assignment]
        res = m._decision_ask({
            "context": "原文：Hello；候选：你好 / 您好",
            "question": "哪条译文更符合角色语境？",
            "type": "choice",
            "options": [{"label": "你好", "description": "日常"}, {"label": "您好", "description": "正式"}],
        })
        assert res["available"] is False
        assert res["readOnly"] is True
        assert res["reason"]
        assert "决策参考不可用" in res["text"]
        assert "sk-dummy-decision-key" not in json.dumps(res, ensure_ascii=False)
    finally:
        m._media_data_dir = old  # type: ignore[assignment]
        shutil.rmtree(tmp, ignore_errors=True)


def test_media_vision_follows_current_ai_settings() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="vt_media_settings_test_"))
    old = m._media_data_dir
    env_keys = [
        "VT_CALIB_MEDIA_ASR_MODE", "VT_CALIB_MEDIA_ASR_PROTOCOL", "VT_CALIB_MEDIA_ASR_BASE_URL",
        "VT_CALIB_MEDIA_ASR_MODEL", "VT_CALIB_MEDIA_ASR_LANGUAGE", "VT_CALIB_MEDIA_ASR_PROMPT",
        "VT_CALIB_MEDIA_ASR_LOCAL_MODEL", "VT_CALIB_MEDIA_ASR_LOCAL_MODEL_DIR", "VT_CALIB_MEDIA_ASR_KEY",
        "VT_CALIB_MEDIA_ASR_KEY_HOST", "VT_CALIB_MEDIA_VISION_MODEL", "VT_CALIB_MEDIA_VISION_BASE_URL",
        "VT_CALIB_MEDIA_VISION_FALLBACK_MODEL", "VT_CALIB_MEDIA_VISION_KEY",
    ]
    saved_env = {k: os.environ.pop(k, None) for k in env_keys}
    try:
        _write_json(tmp / "ai_config.json", {
            "asr_mode": "service",
            "asr_base_url": "https://asr.example.invalid/v1",
            "asr_model": "asr-model-x",
            "asr_protocol": "auto",
            "asr_language": "自动检测",
            "asr_prompt": "",
            "asr_local_model": "large-v3",
            "vision_model": "old-vision-model",
            "vision_base_url": "https://old-vision.example.invalid/v1",
        })
        _write_json(tmp / "credentials.json", {
            "api_key": "sk-old-global",
            "asr_api_key": "sk-asr-old",
            "vision_api_key": "sk-vision-old",
        })
        _write_json(tmp / "settings.json", {
            "ai": {
                "enabled": True,
                "baseUrl": "https://current.example.invalid/v1",
                "textModel": "calib-main-model",
                "key": "sk-current-ai",
            }
        })
        m._media_data_dir = lambda: tmp  # type: ignore[assignment]
        ai, creds = m._media_ai_settings()
        assert ai.get("vision_model") == "calib-main-model"
        assert ai.get("vision_base_url") == "https://current.example.invalid/v1"
        assert creds.get("vision_api_key") == "sk-current-ai"
        # ASR 槽位仍来自原版 ai_config / credentials，不被 settings.json 覆盖
        assert ai.get("asr_base_url") == "https://asr.example.invalid/v1"
        assert ai.get("asr_model") == "asr-model-x"
        assert creds.get("asr_api_key") == "sk-asr-old"
        asr = m._media_asr_config(ai, creds)
        assert asr["base_url"] == "https://asr.example.invalid/v1"
        assert asr["model"] == "asr-model-x"
        assert asr["api_key"] == "sk-asr-old"
    finally:
        m._media_data_dir = old  # type: ignore[assignment]
        for k, v in saved_env.items():
            if v is not None:
                os.environ[k] = v
            else:
                os.environ.pop(k, None)
        shutil.rmtree(tmp, ignore_errors=True)


def test_cluster_plan_and_config_render() -> None:
    sys.path.insert(0, str(ROOT / "bridge"))
    from kernel_host import KernelBridge  # type: ignore
    cfg = {
        "ai": {"baseUrl": "https://example.invalid/v1", "key": "sk-probe-secret", "textModel": "main-model"},
        "calib": {"clusterEnabled": True, "clusterModels": ["ref-a", "ref-b", "ref-a", "main-model"]},
        "hermes": {"backgroundReview": False},
    }
    enabled, models, main = KernelBridge._cluster_plan(cfg)
    assert enabled is True
    assert models == ["ref-a", "ref-b"], models
    assert main == "main-model"
    tmp = Path(tempfile.mkdtemp(prefix="vt_cluster_cfg_test_"))
    try:
        bridge = KernelBridge.__new__(KernelBridge)
        bridge.root_dir = ROOT
        bridge.preset_dir = ROOT / "hermes-preset" / "vt-calib"
        bridge.hermes_home = tmp
        path = bridge._render_config(cfg)
        text = path.read_text(encoding="utf-8")
        assert "sk-probe-secret" not in text
        assert "calib-cluster" in text
        assert "VT_CLUSTER_API_KEY" not in text
        assert "key_env" not in text
        assert "ref-a" in text and "ref-b" in text
        assert '"model": "main-model"' in text
        off_cfg = {**cfg, "calib": {"clusterEnabled": False, "clusterModels": ["ref-a"]}}
        path2 = bridge._render_config(off_cfg)
        text2 = path2.read_text(encoding="utf-8")
        assert "calib-cluster" not in text2
        assert "sk-probe-secret" not in text2
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_cluster_runtime_memory_key() -> None:
    import subprocess

    bridge_dir = str(ROOT / "bridge")
    vendor_dir = str(Path(os.environ.get("VT_HERMES_VENDOR_DIR") or r"G:\hermes-agent"))
    inserted_bridge = bridge_dir not in sys.path
    inserted_vendor = vendor_dir not in sys.path
    if inserted_bridge:
        sys.path.insert(0, bridge_dir)
    if inserted_vendor:
        sys.path.insert(0, vendor_dir)
    old_dwb = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        import cluster_runtime as cr  # type: ignore

        cr.uninstall_resolver()
        cr.activate_cluster_key("")
        assert cr.install_resolver() is True
        captured = []

        def fake_resolve(**kwargs):
            captured.append(kwargs)
            return {
                "base_url": "https://example.invalid/v1",
                "api_key": kwargs.get("explicit_api_key") or "",
                "api_mode": "chat_completions",
            }

        old_original = cr._original_resolve
        cr._original_resolve = fake_resolve
        try:
            from hermes_cli import runtime_provider as rp  # type: ignore

            os.environ.pop("VT_CLUSTER_API_KEY", None)
            cache_err = cr.activate_cluster_key("sk-cluster-memory-secret")
            assert cache_err is None or isinstance(cache_err, str)
            try:
                rt = rp.resolve_runtime_provider(requested="custom:calib-cluster", target_model="ref-a")
                assert rt["api_key"] == "sk-cluster-memory-secret"
                assert captured[-1]["explicit_api_key"] == "sk-cluster-memory-secret"
                assert "VT_CLUSTER_API_KEY" not in os.environ
                child_check = subprocess.check_output(
                    [sys.executable, "-c", "import os; print('VT_CLUSTER_API_KEY' in os.environ)"],
                    text=True,
                )
                assert child_check.strip() == "False"
                # 非集群 provider 不注入集群密钥
                rp.resolve_runtime_provider(requested="openai", target_model="gpt-x")
                assert captured[-1]["explicit_api_key"] is None
                # 调用方显式传入 key 时优先保留
                rp.resolve_runtime_provider(requested="custom:calib-cluster", explicit_api_key="sk-explicit")
                assert captured[-1]["explicit_api_key"] == "sk-explicit"
            finally:
                cr.deactivate_cluster_key()
            assert not cr.has_active_cluster_key()
            assert cr.current_cluster_key_for("custom:calib-cluster") == ""
            rp.resolve_runtime_provider(requested="custom:calib-cluster", target_model="ref-a")
            assert captured[-1]["explicit_api_key"] is None
            assert "VT_CLUSTER_API_KEY" not in os.environ
        finally:
            cr._original_resolve = old_original
            cr.uninstall_resolver()
    finally:
        sys.dont_write_bytecode = old_dwb
        if inserted_vendor and vendor_dir in sys.path:
            sys.path.remove(vendor_dir)
        if inserted_bridge and bridge_dir in sys.path:
            sys.path.remove(bridge_dir)


def test_session_binds_media_path() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="vt_media_session_test_"))
    try:
        srt = tmp / "sample.srt"
        srt.write_text("1\n00:00:00,000 --> 00:00:01,500\n你好\nHello\n", encoding="utf-8")
        media = tmp / "sample.mp4"
        media.write_bytes(b"not-a-real-video")
        res = m.call_tool("calib_session_open", {
            "sourcePath": str(srt),
            "mode": "endo-bi",
            "workDir": str(tmp),
            "style": "smart",
            "engine": "delegate",
            "mediaPath": str(media),
        })
        assert res["isError"] is False, res
        data = res["structuredContent"]["data"]
        sid = data["sessionId"]
        assert data.get("mediaPath") == str(media)
        assert m.SESSIONS[sid].media_path == media
        # 传 sessionId 时媒体路径解析到会话绑定的源媒体；不存在的媒体给出明确错误而非异常栈
        res2 = m.call_tool("media_audio_evidence", {"sessionId": sid, "startSeconds": 0, "durationSeconds": 1})
        assert res2["structuredContent"]["ok"] is True or res2["isError"] is True
        if res2["isError"]:
            text = json.dumps(res2, ensure_ascii=False)
            assert "会话未绑定源媒体" not in text
    finally:
        m.SESSIONS.clear()
        shutil.rmtree(tmp, ignore_errors=True)


def test_decision_runtime_config_reads_slots() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="vt_decision_cfg_test_"))
    try:
        _write_json(tmp / "ai_config.json", {
            "decision_enabled": True,
            "decision_mode": "shadow",
            "decision_model": "decision-model",
            "decision_base_url": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
            "decision_timeout": 12,
        })
        _write_json(tmp / "credentials.json", {
            "asr_api_key": "sk-doc-asr-key",
            "api_key": "sk-doc-global-key",
        })
        _write_json(tmp / "settings.json", {
            "ai": {
                "enabled": True,
                "baseUrl": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                "textModel": "deepseek-v4.1-flash-1017",
                "key": "sk-settings-ai-key",
            }
        })
        cfg = m._decision_runtime_config(tmp)
        assert cfg["decision_enabled"] is True
        assert cfg["decision_mode"] == "shadow"
        assert cfg["decision_model"] == "decision-model"
        assert cfg["decision_base_url"].endswith("/compatible-mode/v1")
        assert cfg["decision_timeout"] == 12
        assert cfg["api_key"] == "sk-doc-asr-key"
        # credentials.json 缺失对应凭据时回退当前 settings.json 的 AI 密钥
        _write_json(tmp / "credentials.json", {})
        cfg2 = m._decision_runtime_config(tmp)
        assert cfg2["api_key"] == "sk-settings-ai-key"
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    test_tool_surface()
    test_decision_unavailable_is_graceful()
    test_media_vision_follows_current_ai_settings()
    test_cluster_plan_and_config_render()
    test_cluster_runtime_memory_key()
    test_session_binds_media_path()
    test_decision_runtime_config_reads_slots()
    print("OK: calib extensions tests passed")
