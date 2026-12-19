# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 3：0-Token 声学预筛（silence / bgm / overlap / speech）。

判据直接复用声纹模块的 `spectral_frame_features`（谱平坦度 + 4k–8k 高频衰减
+ 帧电平），与声纹素材体检/人声门控同一套口径，不引入新模型依赖：

- 人声帧：flat < 0.08 且 hf < -8dB 且 db > max(max-45dB, -75dB)；
- 宽频帧（音乐/游戏音/噪声）：非静音且（flat ≥ 0.04 或 hf ≥ -12dB）且不满足人声帧；
- 静音帧：db ≤ 电平门限；
- overlap_ratio ≥ 0.5 → overlap（人声与背景音全程叠着，送云端只会白花钱）；
- speech_ratio < 0.12：bgm_ratio ≥ 0.2 → bgm，否则 silence；
- 其余 → speech（正常送 ASR）。

预筛只决定「这一块要不要花钱送 ASR」，不参与任何文本判定；返回结构可落
checkpoint，`kind` 取值固定 `speech / bgm / overlap / silence`。
"""
from __future__ import annotations

import numpy as np

FRAME_SEC = 0.2
SPEECH_FLAT_MAX = 0.08
SPEECH_HF_MAX_DB = -8.0
HEADROOM_DB = 45.0
ABS_SILENCE_DB = -75.0
OVERLAP_FLAT_MIN = 0.04
OVERLAP_HF_MIN_DB = -12.0
SPEECH_RATIO_MIN = 0.12
BGM_RATIO_MIN = 0.2
OVERLAP_RATIO_MIN = 0.5

KINDS = ("speech", "bgm", "overlap", "silence")


def _features(pcm, sample_rate=16000, frame_sec=FRAME_SEC):
    from features.voiceprint import speaker_voiceprint as vp  # noqa: PLC0415
    return vp.spectral_frame_features(
        np.asarray(pcm, dtype=np.float32).reshape(-1), frame_sec, sample_rate)


def classify_chunk(pcm, sample_rate=16000, frame_sec=FRAME_SEC):
    """对单个 chunk 的 16k PCM 做帧分类并汇总结论（纯函数、确定性）。"""
    a = np.asarray(pcm, dtype=np.float32).reshape(-1)
    dur = float(a.size) / float(sample_rate) if sample_rate else 0.0
    empty = {
        "kind": "silence", "durationSec": round(dur, 3),
        "speechRatio": 0.0, "bgmRatio": 0.0, "overlapRatio": 0.0,
        "silenceRatio": 1.0, "frames": 0,
    }
    if a.size == 0:
        return empty
    flat, hf, db = _features(a, sample_rate, frame_sec)
    n = int(flat.size)
    if n == 0:
        return empty
    floor = max(float(db.max()) - HEADROOM_DB, ABS_SILENCE_DB)
    voiced = (flat < SPEECH_FLAT_MAX) & (hf < SPEECH_HF_MAX_DB) & (db > floor)
    silent = db <= floor
    broadband = (~silent) & (~voiced) & ((flat >= OVERLAP_FLAT_MIN) | (hf >= OVERLAP_HF_MIN_DB))
    speech_ratio = float(voiced.sum()) / n
    bgm_ratio = float(broadband.sum()) / n
    silence_ratio = float(silent.sum()) / n
    overlap_ratio = min(speech_ratio, bgm_ratio) / max(speech_ratio, bgm_ratio) \
        if max(speech_ratio, bgm_ratio) > 0 else 0.0
    if overlap_ratio >= OVERLAP_RATIO_MIN:
        kind = "overlap"
    elif speech_ratio < SPEECH_RATIO_MIN:
        kind = "bgm" if bgm_ratio >= BGM_RATIO_MIN else "silence"
    else:
        kind = "speech"
    return {
        "kind": kind,
        "durationSec": round(dur, 3),
        "speechRatio": round(speech_ratio, 4),
        "bgmRatio": round(bgm_ratio, 4),
        "overlapRatio": round(overlap_ratio, 4),
        "silenceRatio": round(silence_ratio, 4),
        "frames": n,
    }


def should_transcribe(meta):
    """仅 speech 块进入 ASR 调度（其余 0 Token 跳过）。"""
    return bool(meta) and meta.get("kind") == "speech"


def prefilter_chunks(chunks, sample_rate=16000):
    """给每个 chunk 附 `prefilter` 元数据；返回 [(chunk, meta), ...]。"""
    out = []
    for ch in chunks:
        meta = classify_chunk(ch["pcm"], sample_rate=sample_rate)
        ch["prefilter"] = meta
        out.append((ch, meta))
    return out