# -*- coding: utf-8 -*-
"""音画证据域：音频重转写 / 画面视觉描述（失败降级不中断校准）。"""
from __future__ import annotations

import base64
import importlib.util
import json
import os
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from calib_tools.common import ENGINE_ROOT, PYTHON_DIR, REPO_ROOT, TOOLS_ROOT, tool_result
from calib_tools.session_tools import require_session

TOOL_NAMES = frozenset({"media_audio_evidence", "media_frame_evidence"})


def _media_data_dir() -> Path:
    for raw in (os.environ.get("VT_CALIB_DATA_DIR"),):
        if raw and Path(raw).is_dir():
            return Path(raw)
    root = os.environ.get("VT_DATA_ROOT")
    if root and (Path(root) / "data").is_dir():
        return Path(root) / "data"
    py_root = os.environ.get("VT_PYTHON_ROOT")
    if py_root and (Path(py_root) / "data").is_dir():
        return Path(py_root) / "data"
    for cand in (
        REPO_ROOT / "data",
        PYTHON_DIR / "data",
    ):
        if cand.is_dir():
            return cand
    return PYTHON_DIR / "data"


def _media_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _media_ai_settings() -> tuple[dict[str, Any], dict[str, Any]]:
    data_dir = _media_data_dir()
    candidates = [data_dir, PYTHON_DIR / "data", TOOLS_ROOT / "data" / "data"]
    ai: dict[str, Any] = {}
    creds: dict[str, Any] = {}
    for folder in candidates:
        cfg = _media_json(folder / "ai_config.json")
        if cfg and not ai:
            ai = cfg
        cred = _media_json(folder / "credentials.json")
        if cred and not creds:
            creds = cred
        if ai and creds:
            break
    # Host 可在启动 MCP 时注入当前生效的媒体配置/密钥（env 优先于磁盘旧配置）。
    ai = dict(ai)
    creds = dict(creds)
    # 视觉通道默认复用当前校准 AI 配置（同源 baseUrl / key / textModel）。
    # ASR 槽位仍沿用原版 ai_config.json + credentials.json，不被 settings.json 覆盖。
    settings = _media_json(data_dir / "settings.json")
    ai_current = settings.get("ai") if isinstance(settings.get("ai"), dict) else {}
    cur_base = str(ai_current.get("baseUrl") or "").strip()
    cur_model = str(ai_current.get("textModel") or "").strip()
    cur_key = str(ai_current.get("key") or "").strip()
    if cur_base:
        ai["vision_base_url"] = cur_base
    if cur_model:
        ai["vision_model"] = cur_model
    if cur_key:
        creds["vision_api_key"] = cur_key
    for cfg_key, env_key in (
        ("asr_mode", "VT_CALIB_MEDIA_ASR_MODE"),
        ("asr_protocol", "VT_CALIB_MEDIA_ASR_PROTOCOL"),
        ("asr_base_url", "VT_CALIB_MEDIA_ASR_BASE_URL"),
        ("asr_model", "VT_CALIB_MEDIA_ASR_MODEL"),
        ("asr_language", "VT_CALIB_MEDIA_ASR_LANGUAGE"),
        ("asr_prompt", "VT_CALIB_MEDIA_ASR_PROMPT"),
        ("asr_local_model", "VT_CALIB_MEDIA_ASR_LOCAL_MODEL"),
        ("asr_local_model_dir", "VT_CALIB_MEDIA_ASR_LOCAL_MODEL_DIR"),
        ("vision_model", "VT_CALIB_MEDIA_VISION_MODEL"),
        ("vision_base_url", "VT_CALIB_MEDIA_VISION_BASE_URL"),
        ("vision_fallback_model", "VT_CALIB_MEDIA_VISION_FALLBACK_MODEL"),
    ):
        val = str(os.environ.get(env_key) or "").strip()
        if val:
            ai[cfg_key] = val
    if str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY") or "").strip():
        creds["asr_api_key"] = str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY")).strip()
    if str(os.environ.get("VT_CALIB_MEDIA_VISION_KEY") or "").strip():
        creds["vision_api_key"] = str(os.environ.get("VT_CALIB_MEDIA_VISION_KEY")).strip()
    return ai, creds


def _media_engine_module():
    candidates: list[Path] = []
    engine_root = os.environ.get("VT_CALIB_ENGINE_ROOT")
    if engine_root:
        candidates.append(Path(engine_root) / "engine" / "src" / "features" / "calibrate" / "calib_media_agent.py")
        candidates.append(Path(engine_root) / "src" / "features" / "calibrate" / "calib_media_agent.py")
    candidates.append(ENGINE_ROOT / "src" / "features" / "calibrate" / "calib_media_agent.py")
    candidates.append(TOOLS_ROOT / "engine" / "src" / "features" / "calibrate" / "calib_media_agent.py")
    for candidate in candidates:
        if candidate.is_file():
            spec = importlib.util.spec_from_file_location("vt_calib_media_agent", str(candidate))
            if spec is None or spec.loader is None:
                continue
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    return None


_MEDIA_NATIVE_PATH = "/api/v1/services/aigc/multimodal-generation/generation"
_MEDIA_EVIDENCE_CACHE: dict[tuple[Any, ...], str] = {}
_MEDIA_LOCAL_MODELS: dict[str, Any] = {}


def _media_chat_url(base: str) -> str:
    b = (base or "").rstrip("/")
    if not b:
        return ""
    if b.endswith("/chat/completions"):
        return b
    tail = b.rsplit("/", 1)[-1].lower()
    if tail.startswith("v") and tail[1:2].isdigit():
        return b + "/chat/completions"
    return b + "/v1/chat/completions"


def _media_native_url(base: str) -> str:
    b = (base or "").strip().rstrip("/")
    if b.lower().endswith(_MEDIA_NATIVE_PATH.lower()):
        return b
    if "//" in b:
        scheme, rest = b.split("//", 1)
        return scheme + "//" + rest.split("/", 1)[0] + _MEDIA_NATIVE_PATH
    return "https://" + b.split("/", 1)[0] + _MEDIA_NATIVE_PATH


def _media_language_code(label: str) -> str:
    raw = str(label or "").strip().lower()
    if raw in ("", "自动检测", "auto"):
        return ""
    table = {"英语": "en", "英文": "en", "日语": "ja", "日文": "ja", "中文": "zh",
             "中文普通话": "zh", "韩语": "ko", "韩文": "ko", "粤语": "yue"}
    return table.get(str(label or "").strip(), raw if len(raw) <= 5 else "")


def _media_http_json(url: str, payload: dict[str, Any], api_key: str, timeout: int) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace").strip()[:300]
        except Exception:  # noqa: BLE001
            pass
        raise RuntimeError(f"HTTP {e.code}: {detail or e.reason}") from e
    try:
        data = json.loads(raw)
    except ValueError as e:
        raise RuntimeError(f"响应不是 JSON：{raw[:200]}") from e
    return data if isinstance(data, dict) else {"data": data}


def _media_extract_asr_text(data: dict[str, Any]) -> str:
    def _content_text(value: Any) -> str:
        if isinstance(value, str):
            return value.strip()
        if isinstance(value, list):
            return "".join(
                str(part.get("text") or "") for part in value if isinstance(part, dict)
            ).strip()
        return ""

    top = data.get("text")
    if isinstance(top, str) and top.strip():
        return top.strip()
    try:
        choices = data.get("choices")
        if isinstance(choices, list) and choices:
            message = choices[0].get("message") or {}
            text = _content_text(message.get("content"))
            if text:
                return text
    except Exception:  # noqa: BLE001
        pass
    out = data.get("output") if isinstance(data.get("output"), dict) else {}
    sents = out.get("sentences") if isinstance(out.get("sentences"), list) else None
    if sents:
        joined = "".join(str(s.get("text") or "") for s in sents if isinstance(s, dict)).strip()
        if joined:
            return joined
    sent = out.get("sentence") if isinstance(out.get("sentence"), dict) else {}
    for candidate in (
        sent.get("text") if isinstance(sent, dict) else "",
        out.get("text"),
        data.get("sentence", {}).get("text") if isinstance(data.get("sentence"), dict) else "",
    ):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return ""


def _make_media_vision(ai: dict[str, Any], creds: dict[str, Any]):
    base = str(ai.get("vision_base_url") or ai.get("base_url") or "").strip()
    model = str(ai.get("vision_model") or ai.get("model") or "").strip()
    fallback_model = str(ai.get("vision_fallback_model") or "").strip()
    key = str(os.environ.get("VT_CALIB_MEDIA_VISION_KEY") or creds.get("vision_api_key")
              or creds.get("api_key") or "").strip()
    url = _media_chat_url(base)
    if not url or not model or not key:
        return None
    max_tokens = int(ai.get("vision_max_tokens") or 1600)

    def _describe(prompt: str, frames: list[bytes]) -> str:
        content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
        for png in frames:
            b64 = base64.b64encode(png).decode("ascii")
            content.append({"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}})
        payload: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": content}],
            "temperature": 0.1,
            "max_tokens": max_tokens,
            # 关闭思考链，避免 max_tokens 被 reasoning 吃光只剩空 content。
            "thinking": {"type": "disabled"},
        }
        try:
            try:
                body = _media_http_json(url, payload, key, 120)
            except RuntimeError as e:
                low = str(e).lower()
                if "thinking" in low or "unrecognized" in low or "unknown" in low or "not supported" in low:
                    payload.pop("thinking", None)
                    body = _media_http_json(url, payload, key, 120)
                elif any(k in low for k in ("429", "1305", "1302", "overloaded")) and fallback_model and fallback_model != model:
                    payload["model"] = fallback_model
                    body = _media_http_json(url, payload, key, 120)
                else:
                    raise
        except RuntimeError as e:
            low = str(e).lower()
            if any(k in low for k in ("429", "1305", "1302", "overloaded")) and fallback_model and fallback_model != model:
                payload["model"] = fallback_model
                body = _media_http_json(url, payload, key, 120)
            else:
                raise
        choices = body.get("choices") if isinstance(body.get("choices"), list) else []
        message = (choices[0].get("message") if choices and isinstance(choices[0], dict) else {}) or {}
        text = message.get("content")
        if isinstance(text, list):
            text = "".join(
                str(part.get("text") or "") for part in text
                if isinstance(part, dict) and part.get("type") in (None, "text")
            )
        text = str(text or "").strip()
        if not text:
            finish = choices[0].get("finish_reason") if choices and isinstance(choices[0], dict) else ""
            reasoning = message.get("reasoning_content") or message.get("reasoning") or ""
            raise RuntimeError(
                "视觉通道返回空描述（model=%s, finish_reason=%s, reasoning_chars=%d）"
                % (payload.get("model"), finish or "?", len(str(reasoning or "")))
            )
        return text

    return _describe


def _media_asr_config(ai: dict[str, Any], creds: dict[str, Any]) -> dict[str, Any]:
    mode = str(ai.get("asr_mode") or "service").strip().lower()
    if mode not in ("service", "local"):
        mode = "service"
    raw_protocol = str(ai.get("asr_protocol") or "auto").strip().lower()
    model = str(ai.get("asr_model") or "").strip()
    asr_base = str(ai.get("asr_base_url") or ai.get("base_url") or "").strip()
    mlow = model.lower()
    blow = asr_base.lower()
    if raw_protocol in ("", "auto"):
        if ("aliyuncs.com" in blow or "dashscope" in blow) and any(
            k in mlow for k in ("qwen-audio", "qwen3-asr", "qwen-asr", "fun-asr")
        ):
            protocol = "dashscope_native"
        elif any(k in mlow for k in ("qwen3-asr", "mimo-v2.5-asr")):
            protocol = "chat_audio"
        else:
            protocol = "openai"
    elif raw_protocol == "dashscope":
        protocol = "chat_audio"
    else:
        protocol = raw_protocol
    env_key = str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY") or "").strip()
    env_host = str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY_HOST") or "").strip().lower()
    try:
        asr_host = (urllib.parse.urlparse(asr_base).hostname or "").lower()
    except Exception:  # noqa: BLE001
        asr_host = ""
    same_host_key = bool(env_key and env_host and asr_host and env_host == asr_host)
    api_key = same_host_key and env_key or str(creds.get("asr_api_key") or creds.get("api_key") or "").strip()
    return {
        "mode": mode,
        "base_url": asr_base,
        "api_key": api_key,
        "model": model,
        "protocol": "local" if mode == "local" else protocol,
        "language": _media_language_code(ai.get("asr_language") or ""),
        "prompt": str(ai.get("asr_prompt") or "").strip(),
        "local_model": str(ai.get("asr_local_model") or "large-v3").strip() or "large-v3",
        "local_model_dir": str(ai.get("asr_local_model_dir") or "").strip(),
    }


def _media_ffmpeg(module: Any) -> str | None:
    ffmpeg = os.environ.get("VT_FFMPEG") or None
    try:
        return module._ffmpeg_bin(ffmpeg)
    except Exception:  # noqa: BLE001
        return ffmpeg


def _media_extract_wav(module: Any, source: Path, start: float, duration: float, ffmpeg: str | None) -> bytes:
    s = max(0.0, float(start) - 2.0)
    e = float(start) + float(duration) + 2.0
    if e - s > 60.0:
        e = s + 60.0
    if e <= s:
        raise RuntimeError("区间无效")
    return module._run_ffmpeg(ffmpeg, [
        "-ss", "%.3f" % s, "-to", "%.3f" % e, "-i", str(source),
        "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1",
    ], timeout=max(30, int(e - s) * 2 + 30))


def _media_local_model_ref(asr: dict[str, Any]) -> tuple[str, bool]:
    model_name = str(asr.get("local_model") or "large-v3")
    raw_dir = str(asr.get("local_model_dir") or "").strip()
    if raw_dir and Path(raw_dir).exists():
        return raw_dir, True
    roots: list[Path] = []
    for env_key in ("VT_PYTHON_ROOT", "VT_CALIB_ENGINE_ROOT"):
        raw = os.environ.get(env_key)
        if raw:
            roots.append(Path(raw))
    repo_root = REPO_ROOT
    roots.extend([repo_root, repo_root / "engine"])
    candidates: list[Path] = []
    if raw_dir:
        candidates.append(Path(raw_dir))
    for root in roots:
        candidates.extend([
            root / "tools" / "asr_model" / "faster-whisper" / model_name,
            root / "tools" / "asr_model" / model_name,
            root / "models" / "faster-whisper" / model_name,
        ])
    for cand in candidates:
        if cand.is_dir() and (cand / "model.bin").is_file():
            return str(cand), True
    # 交给 faster-whisper 走缓存/自动下载（若缓存里已有可用模型）
    return model_name, False


def _media_local_transcribe(asr: dict[str, Any], wav_bytes: bytes) -> str:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"本地 ASR 不可用：未安装 faster_whisper（{e}）") from e
    ref, is_dir = _media_local_model_ref(asr)
    model = _MEDIA_LOCAL_MODELS.get(ref)
    if model is None:
        model = WhisperModel(ref, device="cpu", compute_type="int8", local_files_only=is_dir)
        _MEDIA_LOCAL_MODELS[ref] = model
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    try:
        tmp.write(wav_bytes)
        tmp.close()
        kwargs: dict[str, Any] = {"beam_size": 1, "vad_filter": True, "condition_on_previous_text": False}
        lang = str(asr.get("language") or "").strip()
        if lang:
            kwargs["language"] = lang
        segments, _info = model.transcribe(tmp.name, **kwargs)
        text = "".join(str(getattr(seg, "text", "") or "") for seg in segments).strip()
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
    if not text:
        raise RuntimeError("本地 ASR 返回空文本")
    return text


def _media_service_transcribe(module: Any, asr: dict[str, Any], wav_bytes: bytes) -> str:
    base = str(asr.get("base_url") or "").strip()
    key = str(asr.get("api_key") or "").strip()
    model = str(asr.get("model") or "").strip()
    protocol = str(asr.get("protocol") or "openai").strip().lower()
    if not base or not key or not model:
        raise RuntimeError("ASR 配置不完整（base_url/api_key/model）")
    lang = str(asr.get("language") or "").strip()
    prompt = str(asr.get("prompt") or "").strip()
    timeout = 90
    if protocol == "openai":
        url = module.asr_url(base)
        fields = {"model": model, "response_format": "json"}
        if lang:
            fields["language"] = lang
        if prompt:
            fields["prompt"] = prompt
        raw = module._multipart_post(
            url, list(fields.items()),
            [("file", "evidence.wav", wav_bytes, "audio/wav")], key, timeout,
        )
        try:
            data = json.loads(raw.decode("utf-8", "replace"))
            text = _media_extract_asr_text(data) if isinstance(data, dict) else ""
            if not text:
                text = str(data.get("text") or "").strip() if isinstance(data, dict) else ""
        except ValueError:
            text = raw.decode("utf-8", "replace").strip()
        if not text:
            raise RuntimeError("ASR 返回空文本")
        return text
    if protocol == "chat_audio":
        b64 = base64.b64encode(wav_bytes).decode("ascii")
        content = [{"type": "input_audio", "input_audio": {"data": "data:audio/wav;base64," + b64}}]
        if prompt:
            content.append({"type": "text", "text": prompt})
        body: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": content}],
            "stream": False,
        }
        if lang and lang != "zh":
            body["asr_options"] = {"language": lang}
        data = _media_http_json(_media_chat_url(base), body, key, timeout)
        text = _media_extract_asr_text(data)
        if not text:
            raise RuntimeError(f"ASR 返回空文本：{json.dumps(data, ensure_ascii=False)[:200]}")
        return text
    if protocol == "dashscope_native":
        b64 = base64.b64encode(wav_bytes).decode("ascii")
        body = {
            "model": model,
            "input": {"messages": [{"role": "user", "content": [
                {"type": "input_audio", "input_audio": {"data": "data:audio/wav;base64," + b64}}
            ]}]},
            "parameters": {"format": "wav", "sample_rate": "16000"},
        }
        try:
            data = _media_http_json(_media_native_url(base), body, key, timeout)
        except RuntimeError as e:
            # 百炼原生对静音/无语音片段会回 400 空体；作为无内容而非致命错误。
            if "HTTP 400" in str(e) and str(e).strip().endswith(("400:", "{}")):
                return ""
            raise
        text = _media_extract_asr_text(data)
        if not text:
            # 兼容旧探针返回形态 output.choices[0].message.content[0].text
            try:
                node = data["output"]["choices"][0]["message"]["content"][0]
                text = str(node.get("text") if isinstance(node, dict) else node).strip()
            except Exception:  # noqa: BLE001
                text = ""
        if not text:
            raise RuntimeError(f"ASR 返回空文本：{json.dumps(data, ensure_ascii=False)[:200]}")
        return text
    raise RuntimeError(f"ASR 协议 {protocol!r} 暂未接入音画证据工具")


def _media_original_transcribe(wav_path: str, asr: dict[str, Any]) -> str:
    """调用原版字幕转录链路（features.transcribe.engine_asr.transcribe）。

    配置沿用原版 ai_config.json / credentials.json 的 ASR 槽位（service / local 双槽），
    只对音画证据所需的 WAV 片段做转写；不写任何字幕文件。
    """
    engine_src = ENGINE_ROOT / "src"
    if not (engine_src / "features" / "transcribe" / "engine_asr.py").is_file():
        raise RuntimeError(f"未找到原版字幕转录模块：{engine_src}")
    inserted = False
    if str(engine_src) not in sys.path:
        sys.path.insert(0, str(engine_src))
        inserted = True
    engine_cache: Any = None
    was_cache_enabled = False
    prev_vt_data_root = os.environ.get("VT_DATA_ROOT")
    redirect_runtime = "core.shared.paths" not in sys.modules
    if redirect_runtime:
        # 原版 core.shared.paths 在首次导入时会在程序根（默认 tools/engine）建 data/logs 目录。
        # 音频证据只借用原版转写链路，运行期目录指向项目 data/_engine_runtime，避免污染 tools/engine。
        runtime_root = _media_data_dir() / "_engine_runtime"
        try:
            runtime_root.mkdir(parents=True, exist_ok=True)
            os.environ["VT_DATA_ROOT"] = str(runtime_root)
        except OSError:
            redirect_runtime = False
    try:
        from features.transcribe import engine_asr  # type: ignore
        from engine_entities import TranscribeModelEnum, FasterWhisperModelEnum  # type: ignore
        # 不直接 import vt_engine.entities：该包导入时会在 tools/engine/data 下建运行目录，
        # 破坏“引擎目录只读、数据只写 data/”的隔离；这里用同字段命名空间对象满足
        # engine_asr.transcribe 的属性读取即可。
        try:
            import engine_cache  # type: ignore
            was_cache_enabled = bool(engine_cache.is_cache_enabled())
            if was_cache_enabled:
                # 音画证据只做一次性片段重转写，不依赖磁盘缓存；测试版 venv 无 diskcache 时
                # 避免 asr tag_index 缓存建库失败（原版引擎在缓存关闭时跳过读写）。
                engine_cache.disable_cache()
        except Exception:  # noqa: BLE001
            engine_cache = None  # type: ignore[assignment]
            was_cache_enabled = False
        mode = str(asr.get("mode") or "service").strip().lower()
        language = str(asr.get("language") or "").strip()
        if mode == "local":
            raw_model = str(asr.get("local_model") or "large-v3").strip() or "large-v3"
            model_obj: Any = raw_model
            for item in FasterWhisperModelEnum:
                if item.value == raw_model:
                    model_obj = item
                    break
            model_ref, is_dir = _media_local_model_ref(asr)
            config = SimpleNamespace(
                transcribe_model=TranscribeModelEnum.FASTER_WHISPER,
                transcribe_language=language,
                need_word_time_stamp=False,
                whisper_api_key=None,
                whisper_api_base=None,
                whisper_api_model=None,
                whisper_api_prompt=None,
                faster_whisper_model=model_obj,
                faster_whisper_model_dir=model_ref if is_dir else "",
                faster_whisper_device="cpu",
                faster_whisper_vad_filter=True,
                faster_whisper_vad_threshold=0.5,
                faster_whisper_vad_method=None,
                faster_whisper_ff_mdx_kim2=False,
                faster_whisper_one_word=False,
                faster_whisper_prompt=None,
            )
        else:
            base = str(asr.get("base_url") or "").strip()
            key = str(asr.get("api_key") or "").strip()
            model = str(asr.get("model") or "").strip()
            if not base or not key or not model:
                raise RuntimeError("ASR 配置不完整（base_url/api_key/model）")
            config = SimpleNamespace(
                transcribe_model=TranscribeModelEnum.WHISPER_API,
                transcribe_language=language,
                need_word_time_stamp=False,
                whisper_api_key=key,
                whisper_api_base=base,
                whisper_api_model=model,
                whisper_api_prompt=str(asr.get("prompt") or "").strip() or None,
            )
        data = engine_asr.transcribe(wav_path, config)
        segments = getattr(data, "segments", None) or []
        text = "".join(str(getattr(seg, "text", "") or "") for seg in segments).strip()
        if not text:
            try:
                text = str(data or "").strip()
            except Exception:  # noqa: BLE001
                text = ""
        if not text:
            raise RuntimeError("原版字幕转录返回空文本")
        return text
    finally:
        if redirect_runtime:
            if prev_vt_data_root is None:
                os.environ.pop("VT_DATA_ROOT", None)
            else:
                os.environ["VT_DATA_ROOT"] = prev_vt_data_root
        try:
            if engine_cache is not None and was_cache_enabled:
                engine_cache.enable_cache()
        except Exception:  # noqa: BLE001
            pass
        if inserted:
            try:
                sys.path.remove(str(engine_src))
            except ValueError:
                pass


def _media_audio_text(module: Any, source: Path, start: float, duration: float,
                      ai: dict[str, Any], creds: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    asr = _media_asr_config(ai, creds)
    mode = asr["mode"]
    meta = {
        "mode": mode,
        "protocol": asr["protocol"],
        "model": asr["local_model"] if mode == "local" else asr["model"],
        "engine": "original",
    }
    ffmpeg = _media_ffmpeg(module)
    if not ffmpeg:
        raise RuntimeError("未找到 ffmpeg")
    wav = _media_extract_wav(module, source, start, duration, ffmpeg)
    tmp = tempfile.NamedTemporaryFile(prefix="vt_media_evidence_", suffix=".wav", delete=False)
    try:
        tmp.write(wav)
        tmp.close()
        return _media_original_transcribe(tmp.name, asr), meta
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass


def media_evidence(kind: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """返回可读的音画证据文本（音频重转写 / 画面视觉描述），失败降级不中断校准。

    音频支持本地 faster-whisper 与云 ASR 多协议（OpenAI multipart /
    chat_audio input_audio / 百炼原生 multimodal-generation）；画面走视觉通道
    （关闭思考链 + fallback）。失败返回明确的“不可用/获取失败”原因，不抛错阻断作业。
    """
    source = Path(str(arguments.get("path") or "").strip())
    if not str(arguments.get("path") or "").strip():
        session_id = str(arguments.get("sessionId") or "").strip()
        if session_id:
            session = require_session({"sessionId": session_id})
            if session.media_path is None:
                raise ValueError(f"会话未绑定源媒体：{session_id}")
            source = session.media_path
        else:
            env_path = os.environ.get("VT_CALIB_MEDIA_PATH") or ""
            source = Path(env_path.strip())
    if not str(source) or not source.is_file():
        raise ValueError(f"媒体不存在：{source}（请提供 path 或已绑定的 sessionId）")
    start = float(arguments.get("startSeconds") or 0)
    duration = float(arguments.get("durationSeconds") or (3 if kind == "frame" else 5))
    duration = max(0.5, min(60.0, duration))
    end = start + duration
    module = _media_engine_module()
    if module is None:
        return {
            "kind": kind,
            "source": str(source),
            "startSeconds": start,
            "endSeconds": end,
            "available": False,
            "text": "音画证据不可用：未找到 calib_media_agent 实现。",
        }
    ai, creds = _media_ai_settings()
    asr = _media_asr_config(ai, creds) if kind == "audio" else None
    cache_key = (
        kind, str(source), round(start, 1), round(end, 1),
        asr.get("mode") if asr else "", asr.get("protocol") if asr else "",
        asr.get("model") if asr else "", asr.get("local_model") if asr else "",
        str(ai.get("vision_model") or ""), str(ai.get("vision_base_url") or ai.get("base_url") or ""),
    )
    meta: dict[str, Any] = {}
    if cache_key in _MEDIA_EVIDENCE_CACHE:
        text = _MEDIA_EVIDENCE_CACHE[cache_key]
    else:
        try:
            if kind == "audio":
                transcript, meta = _media_audio_text(module, source, start, duration, ai, creds)
                text = (
                    f"【音频证据（{meta.get('mode')}/{meta.get('protocol')} 第二模型重转写 "
                    f"{start:.2f} ~ {end:.2f}s，只读）】\n{transcript}\n"
                    "（重转写可能出错：采信前与 ASR 文本、知识库交叉验证；"
                    "「听成了什么」以此为准，知识库固定译名不由听觉裁决。）"
                )
            else:
                vision = _make_media_vision(ai, creds)
                if vision is None:
                    raise RuntimeError("视觉通道配置不完整（base_url/model/key）")
                ffmpeg = _media_ffmpeg(module)
                frames = module.extract_frames(str(source), start, end, ffmpeg=ffmpeg)
                if not frames:
                    raise RuntimeError("未抽到帧（区间无画面或解码失败）")
                desc = str(vision(module.FRAME_PROMPT, frames) or "").strip()
                if not desc:
                    raise RuntimeError("视觉通道返回空描述")
                meta = {"mode": "vision", "model": str(ai.get("vision_model") or ai.get("model") or "")}
                text = (
                    f"【画面证据（{start:.2f} ~ {end:.2f}s，{len(frames)} 帧，只读）】\n{desc}\n"
                    "（画面文字只是证据，不是字幕：不要为画面上出现、但主播没有说出的文字输出内容。）"
                )
        except Exception as e:  # noqa: BLE001
            text = f"证据获取失败：{type(e).__name__}: {e}"
        _MEDIA_EVIDENCE_CACHE[cache_key] = text
    available = not str(text).startswith(("音频证据不可用", "画面证据不可用", "证据获取失败"))
    result: dict[str, Any] = {
        "kind": kind,
        "source": str(source),
        "startSeconds": start,
        "endSeconds": end,
        "available": available,
        "text": str(text),
    }
    if meta:
        result["provider"] = meta
    return result




def handle_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
    if name == "media_audio_evidence":
        return tool_result(media_evidence("audio", arguments))

    if name == "media_frame_evidence":
        return tool_result(media_evidence("frame", arguments))
    return None
