# -*- coding: utf-8 -*-
"""日语 ASR 专用调优参数（仅 language 为日语时启用，其它语种保持原行为）。

集中管理日语判定、日语默认提示词、faster-whisper 日语解码参数与缓存指纹盐，
避免 agent/adapters.py 与旧链 engine_asr_local.py 各自漂移。

默认值按 faster-whisper 1.1.1 的 ``WhisperModel.transcribe`` 契约选定：

* ``beam_size=5`` / ``best_of=5``：贪心解码在日语同音词、短促反应句上容易选错；
* ``temperature`` 回退列表：低置信片段自动升温重试，减少无限重复；
* ``condition_on_previous_text=False``：每块独立转写，避免前块误识污染后块；
* ``vad_filter=True`` + 350ms 静音阈 / 120ms 前后补边：切掉块首尾静音与 BGM
  尾巴，降低静音段幻觉；
* ``compression_ratio_threshold=2.4`` / ``log_prob_threshold=-1.0`` /
  ``no_speech_threshold=0.6``：与 faster-whisper 默认回退判据一致，显式写出；
* 日语默认提示词：给日文句读提示，防止模型把日语写回中文汉字或省掉标点
  （仅在用户未配置提示词时生效）。
"""
from __future__ import annotations

import hashlib
import re

#: 日语解码配置版本。参数/默认提示词调整后递增，仅日语旧转录缓存失效。
JA_DECODE_VERSION = "1"

JA_BEAM_SIZE = 5
JA_BEST_OF = 5
JA_TEMPERATURE_FALLBACK = (0.0, 0.2, 0.4, 0.6, 0.8, 1.0)
JA_COMPRESSION_RATIO_THRESHOLD = 2.4
JA_LOG_PROB_THRESHOLD = -1.0
JA_NO_SPEECH_THRESHOLD = 0.6
JA_HALLUCINATION_SILENCE_THRESHOLD = 2.0

JA_VAD_MIN_SPEECH_MS = 200
JA_VAD_MIN_SILENCE_MS = 350
JA_VAD_SPEECH_PAD_MS = 120
DEFAULT_VAD_THRESHOLD = 0.5

JA_DEFAULT_PROMPT = (
    "これは日本語の音声です。句読点を適切に入れ、固有名詞も含めて"
    "聞こえた日本語をそのまま正確に書き起こしてください。"
)

#: 百炼原生 ASR 上下文增强每轮 text 上限（官方文档：400 字符，超出从末尾截断）。
#: 反过来保留尾部：热词/专有词表拼在提示词末尾，不能被服务端截掉。
JA_CLOUD_CONTEXT_MAX_CHARS = 400


def japanese_cloud_context(prompt=""):
    """日语云端原生接口的上下文文本（保留末尾热词，按官方上限截断）。"""
    text = str(prompt or "").strip()
    if not text:
        return ""
    return text[-JA_CLOUD_CONTEXT_MAX_CHARS:]

_JA_TOKENS = ("ja", "jp", "ja-jp", "ja_jp", "jpn", "japanese",
              "日语", "日文", "日本語")


def is_japanese(language):
    """语言参数是否为日语（支持 ISO 码与界面标签）；其它语种一律返回 False。"""
    raw = str(getattr(language, "value", language) or "").strip()
    if not raw:
        return False
    low = raw.lower()
    if low in _JA_TOKENS:
        return True
    # “日本語（Japanese）”等带括号后缀的界面标签
    base = re.split(r"[（(]", raw, 1)[0].strip().lower()
    if base in _JA_TOKENS:
        return True
    return low.startswith("ja-") or low.startswith("ja_")


def resolve_japanese_prompt(prompt="", hotwords_prompt=""):
    """日语初始提示词：用户提示词/热词优先，未配置时用日文默认提示。"""
    base = str(prompt or "").strip() or JA_DEFAULT_PROMPT
    hw = str(hotwords_prompt or "").strip()
    return " ".join(p for p in (base, hw) if p)


def japanese_decode_kwargs(*, prompt="", vad_filter=True, vad_threshold=None,
                           word_timestamps=True):
    """仅日语使用的 faster-whisper 解码参数。"""
    kwargs = {
        "language": "ja",
        "task": "transcribe",
        "beam_size": JA_BEAM_SIZE,
        "best_of": JA_BEST_OF,
        "temperature": JA_TEMPERATURE_FALLBACK,
        "condition_on_previous_text": False,
        "compression_ratio_threshold": JA_COMPRESSION_RATIO_THRESHOLD,
        "log_prob_threshold": JA_LOG_PROB_THRESHOLD,
        "no_speech_threshold": JA_NO_SPEECH_THRESHOLD,
        "word_timestamps": bool(word_timestamps),
        "vad_filter": bool(vad_filter),
    }
    prompt_text = str(prompt or "").strip() or JA_DEFAULT_PROMPT
    if prompt_text:
        kwargs["initial_prompt"] = prompt_text
    if vad_filter:
        vp = {
            "threshold": DEFAULT_VAD_THRESHOLD,
            "min_speech_duration_ms": JA_VAD_MIN_SPEECH_MS,
            "min_silence_duration_ms": JA_VAD_MIN_SILENCE_MS,
            "speech_pad_ms": JA_VAD_SPEECH_PAD_MS,
        }
        if vad_threshold is not None:
            try:
                vp["threshold"] = float(vad_threshold)
            except (TypeError, ValueError):
                pass
        kwargs["vad_parameters"] = vp
    if word_timestamps:
        kwargs["hallucination_silence_threshold"] = JA_HALLUCINATION_SILENCE_THRESHOLD
    return kwargs


def japanese_cache_salt(prompt="", hotwords_prompt=""):
    """日语缓存指纹盐：版本 + 日语（提示词不落明文）。其它语种不调用。"""
    effective = resolve_japanese_prompt(prompt, hotwords_prompt)
    digest = hashlib.sha1(effective.encode("utf-8")).hexdigest()[:10]
    return "ja-v%s-%s" % (JA_DECODE_VERSION, digest)
