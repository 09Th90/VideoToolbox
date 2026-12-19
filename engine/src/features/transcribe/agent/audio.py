# -*- coding: utf-8 -*-
# @version 4.26.1
"""节点 2：解复用 → 16k 单声道 PCM → 静音边界流式切片（纯确定性，0 Token）。

为什么切片而不是整片送云端
--------------------------
- 整片 1 小时视频一次性上传/转写：云端超时、失败要整片重来、无法双模并行；
- 按 3–25 秒切片后：每个 chunk 可独立缓存（按 16k PCM 的 sha1）、可独立
  预筛（静音/纯 BGM 直接 0 Token 跳过）、可独立调度到本地/云端、失败只重试
  该块、声纹流与转写流共享同一份 PCM 互不二次解码。

切片口径（与文档一致）
----------------------
- 目标时长 min 3s / max 25s；优先切在 ≥400ms 的静音谷中央；
  找不到静音谷时硬切在 25s；
- 末尾不足 3s 的尾部并入前一块（最多超出 3s），避免产出大量碎块；
- `hash` = 该块 16k 单声道 PCM（s16le）的 sha1 十六进制——同一段音频在
  不同容器/码率下解出的 PCM 相同则 hash 相同，缓存可跨文件命中。
"""
from __future__ import annotations

import hashlib
import io
import os
import subprocess
import wave

import numpy as np

SAMPLE_RATE = 16000
MIN_CHUNK_SEC = 3.0
MAX_CHUNK_SEC = 25.0
SILENCE_GAP_MS = 400
FRAME_MS = 20
SILENCE_HEADROOM_DB = 38.0
SILENCE_ABS_DB = -55.0


class AudioDecodeError(RuntimeError):
    """ffmpeg 解码失败 / 无音频流。"""


def decode_pcm(src, ffmpeg=None, sample_rate=SAMPLE_RATE):
    """用 ffmpeg 把任意媒体解成 16k 单声道 float32 PCM（-1..1）。"""
    if ffmpeg is None:
        from features.transcribe.agent import paths as agent_paths  # noqa: PLC0415
        ffmpeg = agent_paths.resolve_ffmpeg()
    cmd = [
        str(ffmpeg), "-v", "error", "-nostdin", "-i", str(src),
        "-vn", "-sn", "-dn", "-ac", "1", "-ar", str(int(sample_rate)),
        "-f", "s16le", "-acodec", "pcm_s16le", "-",
    ]
    try:
        proc = subprocess.run(
            cmd, capture_output=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except OSError as e:
        raise AudioDecodeError("ffmpeg 启动失败：%s" % e) from e
    if proc.returncode != 0:
        tail = (proc.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-4:]
        raise AudioDecodeError("音频解码失败：%s" % (" | ".join(tail) or "ffmpeg error"))
    raw = proc.stdout or b""
    if len(raw) < 2:
        raise AudioDecodeError("音频解码结果为空（没有音频流？）")
    use = (len(raw) // 2) * 2
    return (np.frombuffer(raw[:use], dtype="<i2").astype(np.float32) / 32768.0)


def pcm_duration(pcm, sample_rate=SAMPLE_RATE):
    return float(len(pcm)) / float(sample_rate) if len(pcm) else 0.0


def pcm_to_s16le_bytes(samples):
    a = np.asarray(samples, dtype=np.float32)
    if a.size == 0:
        return b""
    return (np.clip(a, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def pcm_hash(samples):
    """16k 单声道 PCM（s16le）的 sha1 十六进制（40 位小写）。"""
    return hashlib.sha1(pcm_to_s16le_bytes(samples)).hexdigest()


def pcm_to_wav_bytes(samples, sample_rate=SAMPLE_RATE):
    """转成 16-bit 单声道 WAV 字节（云端 multipart 上传用）。"""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm_to_s16le_bytes(samples))
    return buf.getvalue()


def _frame_db(pcm, frame_len):
    n = len(pcm) // frame_len
    if n <= 0:
        return np.zeros(0, dtype=np.float64)
    fr = np.asarray(pcm[:n * frame_len], dtype=np.float32).reshape(n, frame_len)
    rms = np.sqrt(np.maximum((fr.astype(np.float64) ** 2).mean(axis=1), 1e-20))
    return 20.0 * np.log10(rms)


def _quiet_runs(quiet, min_frames):
    """布尔数组中连续 True 且长度 ≥ min_frames 的区间 [(a, b), ...]。"""
    runs = []
    n = len(quiet)
    i = 0
    while i < n:
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < n and quiet[j]:
            j += 1
        if j - i >= min_frames:
            runs.append((i, j))
        i = j
    return runs


def split_chunks(pcm, sample_rate=SAMPLE_RATE, min_sec=MIN_CHUNK_SEC,
                 max_sec=MAX_CHUNK_SEC, silence_ms=SILENCE_GAP_MS,
                 frame_ms=FRAME_MS):
    """把 PCM 切成 `[{chunkId, index, startSample, endSample, startMs, endMs,
    durationSec, hash, pcm}]`（pcm 是原数组的零拷贝视图）。"""
    a = np.asarray(pcm, dtype=np.float32).reshape(-1)
    n = int(a.size)
    if n == 0:
        return []
    frame_len = max(1, int(sample_rate * frame_ms / 1000))
    min_samples = int(round(min_sec * sample_rate))
    max_samples = int(round(max_sec * sample_rate))
    gap_frames = max(1, int(round(silence_ms / float(frame_ms))))

    spans = []
    if n <= max_samples:
        spans.append((0, n))
    else:
        db = _frame_db(a, frame_len)
        if db.size:
            thr = max(float(db.max()) - SILENCE_HEADROOM_DB, SILENCE_ABS_DB)
            quiet_runs = _quiet_runs(db < thr, gap_frames)
        else:
            quiet_runs = []
        cur = 0
        while n - cur > max_samples:
            lo = cur + min_samples            # 最早可切点
            hi = cur + max_samples            # 最晚可切点
            cut = None
            for (rf0, rf1) in quiet_runs:
                gs, ge = rf0 * frame_len, rf1 * frame_len
                if ge <= lo or gs >= hi:
                    continue
                mid = (max(gs, lo) + min(ge, hi)) // 2
                cut = mid
            if cut is None or cut <= cur:
                cut = hi
            spans.append((cur, cut))
            cur = cut
        tail = n - cur
        if tail > 0:
            if spans and tail < min_samples and (n - spans[-1][0]) <= max_samples + min_samples:
                spans[-1] = (spans[-1][0], n)
            else:
                spans.append((cur, n))
    chunks = []
    for idx, (s, e) in enumerate(spans):
        view = a[s:e]
        chunks.append({
            "chunkId": "c%04d" % idx,
            "index": idx,
            "startSample": int(s),
            "endSample": int(e),
            "startMs": int(round(s * 1000.0 / sample_rate)),
            "endMs": int(round(e * 1000.0 / sample_rate)),
            "durationSec": round(float(e - s) / float(sample_rate), 3),
            "hash": pcm_hash(view),
            "pcm": view,
        })
    return chunks


def probe_duration(src, ffprobe=None):
    """可选：ffprobe 读取媒体时长（秒）；失败返回 None（不阻断主流程）。"""
    if not ffprobe:
        env = os.environ.get("VT_FFPROBE")
        if env and os.path.isfile(env):
            ffprobe = env
        else:
            from features.transcribe.agent import paths as agent_paths  # noqa: PLC0415
            cand = os.path.join(os.path.dirname(agent_paths.resolve_ffmpeg()), "ffprobe.exe")
            ffprobe = cand if os.path.isfile(cand) else None
    if not ffprobe:
        return None
    try:
        proc = subprocess.run(
            [str(ffprobe), "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", str(src)],
            capture_output=True, text=True, timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if proc.returncode == 0 and proc.stdout.strip():
            return float(proc.stdout.strip())
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None