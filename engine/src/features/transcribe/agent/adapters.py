# -*- coding: utf-8 -*-
"""节点 7 / 9：Model A 主引擎与 Model B 辅引擎适配器。

统一接口（调度器只认它）：

    adapter.engine          -> "local" | "cloud"
    adapter.engine_fp       -> 缓存指纹（不含密钥），如 "local:large-v3" / "cloud:whisper-1@api.x.com"
    adapter.model_name      -> 模型名
    adapter.transcribe_chunk(chunk, prompt="", language=None) -> ChunkResult dict

- 本地适配器：faster-whisper `WhisperModel.transcribe(np.float32 16k PCM)`，直接吃
  内存里的 chunk PCM，**不落临时文件、不二次解码**；
- 云端适配器：OpenAI 兼容协议走 `post_transcription`（WAV multipart），其他
  协议（百炼原生 / Chat 音频 / Azure / Deepgram…）走既有 `WhisperAPI._run()`；
- 两个适配器都**不写缓存**（缓存/账本由 `ledger.Ledger` 统一管），异常不吞，
  由调度器按 `classify_error` 决定溢出/回退/重试。
"""
from __future__ import annotations

import math
import os
import threading
import time
from urllib.parse import urlparse

from features.transcribe import asr_tuning
from features.transcribe.agent import audio as audio_mod
from features.transcribe.agent.contracts import SCHEMA_VERSION, StrategyError, validate_chunk_result

MUSIC_PREFIXES = ("【", "[", "(", "（")
HALLUCINATION_KEYWORDS = (
    "请不吝点赞 订阅 转发",
    "打赏支持明镜",
)
LOW_LOGPROB = -1.0
HIGH_NO_SPEECH = 0.6
MIN_WORD_CONFIDENCE = 0.45


def classify_error(exc):
    """把异常归成调度器可决策的类别：oom / rate_limit / timeout / auth / other。"""
    if isinstance(exc, MemoryError):
        return "oom"
    text = ("%s %s" % (type(exc).__name__, exc)).lower()
    if any(k in text for k in ("http 429", "429", "rate limit", "too many requests", "限流")):
        return "rate_limit"
    if any(k in text for k in ("timeout", "timed out", "超时", "timed out")):
        return "timeout"
    if any(k in text for k in ("out of memory", "oom", "mkl_malloc", "cannot allocate",
                               "cuda", "cublas", "cudnn", "cudart", "nvrtc", "gpu", "device")):
        return "oom"
    if any(k in text for k in ("401", "403", "unauthorized", "invalid api key", "api key")):
        return "auth"
    return "other"


def retry_after_seconds(exc):
    """从异常里尽量读出服务端 Retry-After（秒）；没有/非法返回 None。

    实现已抽到 :mod:`core.shared.retry_backoff`，这里保留同名入口兼容旧调用与测试。
    """
    from core.shared.retry_backoff import retry_after_seconds as _shared_retry_after
    return _shared_retry_after(exc)


def _ms_from_sec(v, default=0):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    if f != f:  # NaN
        return default
    return max(0, int(round(f * 1000.0)))


def _seg_flags(text, avg_logprob=None, no_speech_prob=None, confidence=None):
    flags = []
    t = str(text or "").strip()
    if t.startswith(MUSIC_PREFIXES) or any(k in t for k in HALLUCINATION_KEYWORDS):
        flags.append("hallucination")
    low = False
    if avg_logprob is not None and avg_logprob < LOW_LOGPROB:
        low = True
    if no_speech_prob is not None and no_speech_prob > HIGH_NO_SPEECH:
        low = True
    if confidence is not None and confidence < MIN_WORD_CONFIDENCE:
        low = True
    if low:
        flags.append("low_confidence")
    return flags


def _confidence_from(avg_logprob, no_speech_prob, words):
    probs = [w.get("confidence") for w in (words or []) if w.get("confidence") is not None]
    if probs:
        return max(0.0, min(1.0, sum(probs) / float(len(probs))))
    if avg_logprob is not None:
        try:
            return max(0.0, min(1.0, math.exp(float(avg_logprob))))
        except (OverflowError, ValueError):
            return 0.0
    if no_speech_prob is not None:
        return max(0.0, min(1.0, 1.0 - float(no_speech_prob)))
    return None


def make_segment(start_ms, end_ms, text, words=None, avg_logprob=None,
                 no_speech_prob=None, lang=None):
    text = str(text or "").strip()
    s = max(0, int(start_ms))
    e = max(int(end_ms), s)
    words = list(words or [])
    conf = _confidence_from(avg_logprob, no_speech_prob, words)
    seg = {
        "startMs": s, "endMs": e, "text": text,
        "words": words,
        "confidence": round(conf, 4) if conf is not None else None,
        "avgLogprob": round(float(avg_logprob), 4) if avg_logprob is not None else None,
        "noSpeechProb": round(float(no_speech_prob), 4) if no_speech_prob is not None else None,
        "flags": _seg_flags(text, avg_logprob, no_speech_prob, conf),
    }
    if lang:
        seg["lang"] = lang
    return seg


def normalize_response(resp, chunk_duration_ms=0, default_lang=None):
    """云端响应（whisper verbose_json / 协议归一 dict）→ (segments, lang_probs)。"""
    segments = []
    lang_probs = {}
    if not isinstance(resp, dict):
        return segments, lang_probs
    for key in ("language", "detected_language"):
        if isinstance(resp.get(key), str) and resp.get("language_probability") is not None:
            try:
                lang_probs[resp[key][:2].lower()] = float(resp["language_probability"])
            except (TypeError, ValueError):
                pass
    for seg in (resp.get("segments") or []):
        if not isinstance(seg, dict):
            continue
        s = _ms_from_sec(seg.get("start"), 0)
        e = _ms_from_sec(seg.get("end"), s)
        text = str(seg.get("text") or "").strip()
        if not text:
            continue
        words = []
        for w in (seg.get("words") or []):
            if not isinstance(w, dict):
                continue
            wt = str(w.get("word", w.get("text", "")) or "").strip()
            if not wt:
                continue
            ws = _ms_from_sec(w.get("start"), s)
            we = max(ws, _ms_from_sec(w.get("end"), ws))
            conf = w.get("probability", w.get("confidence"))
            try:
                conf = float(conf) if conf is not None else None
            except (TypeError, ValueError):
                conf = None
            words.append({"text": wt, "startMs": ws, "endMs": we, "confidence": conf})
        avg_lp = seg.get("avg_logprob")
        nsp = seg.get("no_speech_prob")
        try:
            avg_lp = float(avg_lp) if avg_lp is not None else None
        except (TypeError, ValueError):
            avg_lp = None
        try:
            nsp = float(nsp) if nsp is not None else None
        except (TypeError, ValueError):
            nsp = None
        segments.append(make_segment(s, e, text, words, avg_lp, nsp,
                                     default_lang if not lang_probs else None))
    if not segments and resp.get("words"):
        # 顶层只有 words：按 600ms 停顿聚成句
        cur, cur_start, cur_end = [], None, None
        for w in resp["words"]:
            if not isinstance(w, dict):
                continue
            wt = str(w.get("word", w.get("text", "")) or "").strip()
            if not wt:
                continue
            ws = _ms_from_sec(w.get("start"), 0)
            we = max(ws, _ms_from_sec(w.get("end"), ws))
            if cur and ws - cur_end >= 600:
                segments.append(make_segment(cur_start, cur_end, "".join(cur)))
                cur = []
            if not cur:
                cur_start = ws
            cur.append(wt)
            cur_end = we
        if cur:
            segments.append(make_segment(cur_start, cur_end, "".join(cur)))
    if not segments and str(resp.get("text") or "").strip():
        segments.append(make_segment(0, max(1, int(chunk_duration_ms or 1)),
                                     str(resp["text"]).strip(),
                                     lang=default_lang))
    return segments, lang_probs


def build_chunk_result(chunk, engine, model, segments, lang_probs=None,
                       latency_ms=0, patches=None, from_cache=False, degraded=None):
    rec = {
        "schemaVersion": SCHEMA_VERSION,
        "chunkId": chunk["chunkId"],
        "hash": chunk["hash"],
        "engine": str(engine),
        "model": str(model or ""),
        "langProbs": dict(lang_probs or {}),
        "segments": list(segments or []),
        "patches": list(patches or []),
        "fromCache": bool(from_cache),
        "latencyMs": int(max(0, latency_ms)),
    }
    if degraded:
        rec["degraded"] = str(degraded)
    try:
        validate_chunk_result(rec)
    except StrategyError:
        raise
    return rec


# =========================================================
# 本地适配器（faster-whisper）
# =========================================================
class LocalAdapter:
    engine = "local"

    def __init__(self, *, model_path="", model_dir="", device="cuda",
                 ffmpeg=None, chunk_loader=None, language=None, prompt="",
                 vad_filter=True, vad_threshold=None):
        self.model_path = str(model_path or "")
        self.model_dir = str(model_dir or "")
        self.device = str(device or "cuda")
        self.ffmpeg = ffmpeg
        self.language = language
        self.prompt = str(prompt or "")
        self.vad_filter = bool(vad_filter)
        try:
            self.vad_threshold = (float(vad_threshold)
                                  if vad_threshold is not None
                                  else asr_tuning.DEFAULT_VAD_THRESHOLD)
        except (TypeError, ValueError):
            self.vad_threshold = asr_tuning.DEFAULT_VAD_THRESHOLD
        self.model_name = os.path.basename(self.model_path.replace("\\", "/").rstrip("/")) \
            or "faster-whisper"
        self._model = None
        self._device_used = None
        self._lock = threading.Lock()
        self._chunk_loader = chunk_loader

    @property
    def engine_fp(self):
        base = "local:%s" % (self.model_name or "default")
        if asr_tuning.is_japanese(self.language):
            # 仅日语特调追加指纹，其它语种缓存键保持原样
            return "%s@%s" % (base, asr_tuning.japanese_cache_salt(self.prompt))
        return base

    def _resolve(self):
        from features.transcribe import asr_local_paths  # noqa: PLC0415
        return asr_local_paths.resolve_model_dir(self.model_path, self.model_dir)

    def _ensure_model(self, force_cpu=False):
        with self._lock:
            if self._model is not None and not force_cpu:
                return self._model
            from features.transcribe.engine_asr_local import load_local_model  # noqa: PLC0415
            mdir = self._resolve()
            model, dev, compute = load_local_model(
                mdir, "cpu" if force_cpu else self.device)
            self._model = model
            self._device_used = dev
            self.model_name = os.path.basename(os.path.abspath(mdir)) or self.model_name
            return model

    def transcribe_chunk(self, chunk, prompt="", language=None, model=None):
        from features.transcribe.engine_asr_local import (  # noqa: PLC0415
            HALLUCINATION_KEYWORDS as _HK, _MUSIC_PREFIXES, _is_gpu_error,
            mark_gpu_unusable,
        )
        t0 = time.monotonic()
        model_obj = self._ensure_model()
        lang_arg = language if language is not None else self.language
        explicit_prompt = str(prompt or "").strip() or str(self.prompt or "").strip()
        ja_mode = asr_tuning.is_japanese(lang_arg)
        if ja_mode:
            # 日语特调路径：仅 language=ja 时启用，不影响其它语种
            kwargs = asr_tuning.japanese_decode_kwargs(
                prompt=explicit_prompt,
                vad_filter=self.vad_filter,
                vad_threshold=self.vad_threshold,
                word_timestamps=True,
            )
        else:
            kwargs = {
                "language": (str(language).strip() or None) if language else None,
                "beam_size": 5,
                "word_timestamps": True,
                "vad_filter": False,
            }
            if prompt:
                kwargs["initial_prompt"] = str(prompt)

        def _call(m):
            try:
                return list(m.transcribe(chunk["pcm"], **kwargs)[0]), kwargs
            except ValueError as exc:
                if kwargs.get("language") and "language" in str(exc).lower():
                    kwargs["language"] = None
                    if ja_mode and not explicit_prompt:
                        # 默认日语提示随语言一起撤回，避免给英文专用模型塞日文提示
                        kwargs.pop("initial_prompt", None)
                    return list(m.transcribe(chunk["pcm"], **kwargs)[0]), kwargs
                raise

        try:
            raw_segments, kwargs = _call(model_obj)
        except Exception as exc:  # noqa: BLE001 - cuBLAS 在推理时才炸
            if self._device_used != "cuda" or not _is_gpu_error(exc):
                raise
            mark_gpu_unusable("%s: %s" % (type(exc).__name__, str(exc)[:200]))
            model_obj = self._ensure_model(force_cpu=True)
            raw_segments, kwargs = _call(model_obj)

        segments = []
        for seg in raw_segments:
            text = str(getattr(seg, "text", "") or "").strip()
            if not text:
                continue
            s = int(round(float(getattr(seg, "start", 0.0) or 0.0) * 1000))
            e = int(round(float(getattr(seg, "end", 0.0) or getattr(seg, "start", 0.0) or 0.0) * 1000))
            words = []
            for w in (getattr(seg, "words", None) or []):
                wt = str(getattr(w, "word", "") or "").strip()
                if not wt:
                    continue
                ws = int(round(float(getattr(w, "start", s / 1000.0) or 0.0) * 1000))
                we = int(round(float(getattr(w, "end", ws / 1000.0) or ws / 1000.0) * 1000))
                prob = getattr(w, "probability", None)
                words.append({"text": wt, "startMs": max(0, ws), "endMs": max(0, max(ws, we)),
                              "confidence": float(prob) if prob is not None else None})
            avg_lp = getattr(seg, "avg_logprob", None)
            nsp = getattr(seg, "no_speech_prob", None)
            flags = []
            if text.startswith(_MUSIC_PREFIXES) or any(k in text for k in _HK):
                flags.append("hallucination")
            conf = _confidence_from(avg_lp, nsp, words)
            if (avg_lp is not None and float(avg_lp) < LOW_LOGPROB) or \
                    (nsp is not None and float(nsp) > HIGH_NO_SPEECH) or \
                    (conf is not None and conf < MIN_WORD_CONFIDENCE):
                flags.append("low_confidence")
            segments.append(make_segment(s, e, text, words, avg_lp, nsp))
            segments[-1]["flags"] = flags
        latency = int((time.monotonic() - t0) * 1000)
        return build_chunk_result(chunk, self.engine, self.model_name, segments,
                                  lang_probs={}, latency_ms=latency)


# =========================================================
# 云端适配器（OpenAI 兼容 / 既有协议族）
# =========================================================
class CloudAdapter:
    engine = "cloud"

    def __init__(self, *, base_url="", api_key="", model="whisper-1", protocol=None,
                 timeout=180, language=None, prompt=""):
        self.base_url = str(base_url or "").strip().rstrip("/")
        self.api_key = str(api_key or "").strip()
        self.model_name = str(model or "whisper-1")
        self.protocol = protocol or None
        self.timeout = int(timeout or 180)
        self.language = language
        self.prompt = str(prompt or "")

    @property
    def engine_fp(self):
        host = urlparse(self.base_url).netloc or "local"
        base = "cloud:%s@%s" % (self.model_name, host)
        if asr_tuning.is_japanese(self.language):
            # 仅日语特调追加指纹，其它语种缓存键保持原样
            return "%s@%s" % (base, asr_tuning.japanese_cache_salt(self.prompt))
        return base

    def _proto(self):
        from features.transcribe.engine_asr import _service_protocol  # noqa: PLC0415
        if self.protocol and self.protocol != "auto":
            return str(self.protocol)
        proto, _note = _service_protocol(self.base_url, self.model_name)
        return proto

    def transcribe_chunk(self, chunk, prompt="", language=None, model=None):
        from features.transcribe.engine_asr import WhisperAPI, _normalize_base_url  # noqa: PLC0415
        from features.transcribe.engine_asr_http import post_transcription  # noqa: PLC0415
        t0 = time.monotonic()
        if not self.base_url or not self.api_key:
            raise RuntimeError("ASR 云端配置不完整（缺少 base_url 或 api_key）")
        lang_arg = language if language is not None else self.language
        if asr_tuning.is_japanese(lang_arg):
            lang = "ja"
            prompt_text = (str(prompt or "").strip() or str(self.prompt or "").strip()
                           or asr_tuning.JA_DEFAULT_PROMPT)
        else:
            lang = str(language or "").strip()
            prompt_text = prompt or ""
        model_name = str(model or self.model_name)
        proto = self._proto()
        wav = audio_mod.pcm_to_wav_bytes(chunk["pcm"])
        if proto == "openai":
            resp = post_transcription(
                base_url=_normalize_base_url(self.base_url), api_key=self.api_key,
                model=model_name, audio_bytes=wav, prompt=prompt_text,
                language=lang, need_word_time_stamp=True, timeout=self.timeout,
                filename="audio.wav", mime="audio/wav")
        else:
            api = WhisperAPI(
                audio_input=wav, whisper_model=model_name,
                need_word_time_stamp=True, language=lang, prompt=prompt_text,
                base_url=self.base_url, api_key=self.api_key, use_cache=False)
            api.request_timeout = self.timeout
            resp = api._run()
        duration_ms = int(float(chunk.get("durationSec") or 0.0) * 1000)
        segments, lang_probs = normalize_response(resp, duration_ms, default_lang=lang or None)
        latency = int((time.monotonic() - t0) * 1000)
        return build_chunk_result(chunk, self.engine, model_name, segments,
                                  lang_probs=lang_probs, latency_ms=latency)


def make_adapter_from_config(config, *, model_override=None, prompt="",
                             extra=None):
    """按引擎 TranscribeConfig → 适配器（Model A）；无可用配置返回 None。

    返回 `(adapter | None, reason | None)`：
    - 本地（FASTER_WHISPER）：始终可构造（真正加载失败会在首次调用暴露）；
    - 云端（WHISPER_API）：缺 base_url / api_key 时返回 (None, "cloud-config-missing")。
    """
    if config is None:
        return None, "no-asr-config"
    model = getattr(config, "transcribe_model", None)
    model_value = getattr(model, "value", model)
    lang = getattr(config, "transcribe_language", "") or ""
    if model_value == "faster_whisper":
        if model_override and str(model_override) not in ("", "local", "same"):
            # 显式指定其它本地模型名/目录时优先
            mp, md = str(model_override), ""
        else:
            mp = getattr(getattr(config, "faster_whisper_model", None), "value",
                         getattr(config, "faster_whisper_model", "")) or ""
            md = getattr(config, "faster_whisper_model_dir", "") or ""
        dev = getattr(getattr(config, "faster_whisper_device", None), "value",
                      getattr(config, "faster_whisper_device", "cuda")) or "cuda"
        base_prompt = str(prompt or "").strip() or str(
            getattr(config, "faster_whisper_prompt", "") or "").strip()
        return LocalAdapter(
            model_path=mp, model_dir=md, device=dev, ffmpeg=(extra or {}).get("ffmpeg"),
            language=lang, prompt=base_prompt,
            vad_filter=bool(getattr(config, "faster_whisper_vad_filter", True)),
            vad_threshold=getattr(config, "faster_whisper_vad_threshold",
                                  asr_tuning.DEFAULT_VAD_THRESHOLD)), None
    base_url = getattr(config, "whisper_api_base", "") or ""
    api_key = getattr(config, "whisper_api_key", "") or ""
    if not base_url or not api_key:
        return None, "cloud-config-missing"
    mdl = model_override or getattr(config, "whisper_api_model", "") or "whisper-1"
    base_prompt = str(prompt or "").strip() or str(
        getattr(config, "whisper_api_prompt", "") or "").strip()
    return CloudAdapter(base_url=base_url, api_key=api_key, model=mdl,
                        protocol=getattr(config, "asr_protocol", None),
                        language=lang, prompt=base_prompt), None