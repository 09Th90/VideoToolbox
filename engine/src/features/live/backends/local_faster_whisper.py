# -*- coding: utf-8 -*-
# @version 4.25.0
"""本地 faster-whisper 后端：CrispASR 不可分发 / 未安装时的离线兜底。

设计边界
--------
- **只复用** ``features.transcribe.engine_asr_local.FasterWhisperASR``：它是产品
  批量转录已在用的内置 faster-whisper 直连，模型在 ``tools/asr_model``，完全离线。
- **不重写 ASR / 不伪造译文**：faster-whisper 只出原文，译文走既有 Edge 翻译；
  翻译失败时 ``Cue`` 带 ``degraded=True``，主行显示原文，不静默丢弃。
- 每段实时音频转成 16k/mono/s16le WAV 后交给 ASR；模型进程内缓存，首段加载，
  后续段复用。GPU 不可用时由 ``FasterWhisperASR`` 自身降级 CPU / int8。
"""
from __future__ import annotations

import importlib.util
import os

from ..audio import Segment, to_wav
from ..config import LiveConfig
from ..cue import Cue
from ..edge import EdgeTranslator
from .base import SubtitleBackend


class FasterWhisperBackend(SubtitleBackend):
    """本地离线兜底：faster-whisper 原文 + Edge 译文（可失败）。"""

    name = "local-faster-whisper"

    def __init__(self, cfg: LiveConfig):
        self.cfg = cfg
        self.model_name = str(cfg.get("backend", "local_model", "large-v3")
                              or "large-v3").strip()
        self.explicit_dir = str(cfg.get("backend", "local_model_dir", "")
                                or "").strip()
        self.translator = EdgeTranslator(cfg)
        self.calls = 0
        self.cues = 0
        self.errors = 0
        self.last_error = ""
        self._model_dir = ""
        self._package = importlib.util.find_spec("faster_whisper") is not None
        if self._package:
            try:
                from features.transcribe.asr_local_paths import resolve_model_dir
                self._model_dir = resolve_model_dir(
                    self.model_name, self.explicit_dir)
            except Exception as e:  # noqa: BLE001 - 缺模型时留给 configured 表达
                self._model_dir = ""
                self.last_error = "%s: %s" % (type(e).__name__, e)

    @property
    def configured(self) -> bool:
        return bool(self._package and self._model_dir)

    def produce(self, seg: Segment) -> list[Cue]:
        if not self.configured:
            raise RuntimeError(
                "本地 faster-whisper 未就绪：%s" % (self.last_error or
                "缺少 faster_whisper 包或 tools/asr_model 权重"))
        try:
            from features.transcribe.engine_asr_local import FasterWhisperASR
            wav = to_wav(seg.pcm, 16000)
            asr = FasterWhisperASR(
                audio_input=wav,
                whisper_model=self.model_name,
                model_dir=self._model_dir,
                language="",          # 自动识别，兼容中/英混说
                device="cuda",        # 无 GPU / cuBLAS 时内部降级 CPU/int8
                vad_filter=False,     # 实时段已由上游 VAD 切好，勿二次丢弃
                use_cache=False,
            )
            data = asr.run()
            text = " ".join(
                str(getattr(item, "text", "") or "").strip()
                for item in getattr(data, "segments", [])
                if str(getattr(item, "text", "") or "").strip()
            ).strip()
            if not text:
                self.calls += 1
                return []
            translated = ""
            if self.translator.enabled:
                translated = self.translator.translate(text)
            cue = Cue.from_cloud(
                text, translated, seq=seg.seq, t0_ms=seg.t0_ms,
                duration_ms=seg.duration_ms, backend=self.name)
            self.calls += 1
            self.cues += 1
            return [cue]
        except Exception as e:  # noqa: BLE001
            self.errors += 1
            self.last_error = "%s: %s" % (type(e).__name__, str(e)[:300])
            raise

    def stats(self) -> dict:
        return {
            "name": self.name,
            "configured": self.configured,
            "model": self.model_name,
            "model_dir": self._model_dir,
            "package": self._package,
            "calls": self.calls,
            "cues": self.cues,
            "errors": self.errors,
            "last_error": self.last_error or None,
            "engine_started": False,
            "engine_running": False,
            "start_error": None,
            "translator": self.translator.stats(),
        }
