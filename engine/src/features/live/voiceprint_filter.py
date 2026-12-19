# -*- coding: utf-8 -*-
# @version 4.24.0
"""实时字幕声纹过滤：只让目标声纹的整句进入 ASR / 字幕链路。

设计口径（2026-12-11）
----------------------
* **只过滤字幕**：本模块只判断一段 VAD PCM 像不像目标模板，不修改音频、
  不做源分离，也不负责回放路由。
* **复用离线声纹库**：模板、阈值、CAM++ 编码器全部来自
  ``features.voiceprint.speaker_voiceprint``；这里不重写 fbank / 模型口径。
* **启动前置失败**：启用后名称、模板、模型任一缺失都抛
  :class:`LiveVoiceprintError`，由 service / daemon 变成可见错误；绝不静默
  放行所有人。
* **惰性依赖**：模块顶层不 import numpy / onnxruntime / speaker_voiceprint，
  避免 live daemon 冷启动被声纹重依赖拖慢；只有 ``prepare()`` 才加载。

线程模型：``accept()`` 会被多个云端 worker 并发调用；CAM++ 会话与统计各自
加锁。单段推理是 CPU 同步操作，正常情况下应在几十毫秒内完成。
"""
from __future__ import annotations

import os
import sys
import threading
import time


class LiveVoiceprintError(RuntimeError):
    """实时声纹前置条件不满足（名称 / 模板 / 模型 / 阈值）。"""


def _as_bool(value, default: bool = False) -> bool:
    """配置文件里可能手写成 "false" / 0；不要把非空字符串当成 True。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return default


class LiveVoiceprintFilter:
    """实时 VAD 片段的声纹判定器。

    配置键（``live_config.json`` 的 ``voiceprint`` 段）：
      enabled / name / review_policy / min_speech_ms / review_min_s /
      skip_interim / on_error。
    """

    def __init__(self, cfg: dict | None = None):
        cfg = dict(cfg or {})
        self.enabled = _as_bool(cfg.get("enabled", False), False)
        self.name = str(cfg.get("name") or "").strip()
        self.review_policy = str(cfg.get("review_policy") or "balanced").lower()
        if self.review_policy not in ("strict", "balanced", "recall"):
            self.review_policy = "balanced"
        try:
            self.min_speech_ms = max(0, int(cfg.get("min_speech_ms") or 400))
        except (TypeError, ValueError):
            self.min_speech_ms = 400
        try:
            self.review_min_s = max(0.0, float(cfg.get("review_min_s") or 0.8))
        except (TypeError, ValueError):
            self.review_min_s = 0.8
        self.skip_interim = _as_bool(cfg.get("skip_interim", True), True)
        self.on_error = str(cfg.get("on_error") or "drop").lower()
        if self.on_error not in ("drop", "pass"):
            self.on_error = "drop"

        self._ready = False
        self._encoder = None
        self._np = None
        self._templates: list[tuple[str, object, object]] = []
        self._threshold = 0.0
        self._low = 0.0
        self._source = ""
        self._model_present = False
        self._last_error = ""
        self._lock = threading.Lock()          # encoder 串行
        self._stats_lock = threading.Lock()    # 计数器 / last_*
        self._reset_counters()

    # ------------------------------------------------------------------ 前置
    def prepare(self) -> None:
        """校验配置并加载模板 / 模型；失败抛 :class:`LiveVoiceprintError`。

        幂等：已 ready 直接返回。只有 ``enabled`` 为真时才加载重依赖；
        关闭声纹的启动路径与改造前完全一致。
        """
        if not self.enabled:
            return
        if self._ready:
            return
        if not self.name:
            raise LiveVoiceprintError(
                "声纹过滤已启用，但没有选择目标声纹；请先在实时页选择模板，"
                "或到「语音转录 → 主播声纹」录入目标角色的声音。")

        try:
            import numpy as np  # noqa: PLC0415
        except Exception as e:  # noqa: BLE001
            raise LiveVoiceprintError(
                "声纹依赖 numpy 不可用：%s；请检查引擎 Python 环境。" % e) from e

        try:
            # 非 Qt 进程（实时 daemon / 自检）不要为了拿 TOOLS_DIR 常量把
            # GUI 引擎 video_toolbox 导入进来；Qt 进程保持原有解析口径。
            if not any(m in sys.modules for m in
                       ("PySide6", "PyQt6", "PySide2", "PyQt5")):
                os.environ.setdefault("VT_SKIP_VIDEO_TOOLBOX", "1")
            from features.voiceprint import speaker_voiceprint as sv  # noqa: PLC0415
        except Exception as e:  # noqa: BLE001
            raise LiveVoiceprintError(
                "声纹引擎加载失败：%s；请检查 features.voiceprint 依赖。" % e) from e

        self._np = np
        self._model_present = bool(sv.model_present())
        if not self._model_present:
            raise LiveVoiceprintError(
                "声纹模型缺失：%s\n"
                "请到「语音转录 → 主播声纹」点「下载模型」，或执行 "
                "tools/download_open_source_deps.py --only speaker-model。"
                % getattr(sv, "MODEL_PATH", "tools/asr_model/…onnx"))

        names = [n.strip() for n in self.name.split(",") if n.strip()]
        if not names:
            raise LiveVoiceprintError(
                "声纹过滤已启用，但目标声纹名称为空；请重新选择模板。")
        templates: list[tuple[str, object, object]] = []
        template_objs = []
        for name in names:
            try:
                tpl = sv.load_template(name)
            except Exception as e:  # noqa: BLE001
                raise LiveVoiceprintError(
                    "目标声纹模板不存在或不可读：%s（%s）。请先在「语音转录 → "
                    "主播声纹」录入并检查模板。" % (name, e)) from e
            if not isinstance(tpl, dict):
                raise LiveVoiceprintError(
                    "目标声纹模板格式非法：%s；请重新录入该声纹。" % name)
            try:
                vec = np.asarray(tpl.get("embedding") or [], dtype=np.float32)
            except (TypeError, ValueError) as e:
                raise LiveVoiceprintError(
                    "目标声纹模板向量无法解析：%s（%s）；请重新录入该声纹。"
                    % (name, e)) from e
            if vec.size == 0:
                raise LiveVoiceprintError(
                    "目标声纹模板内容为空：%s；请重新录入该声纹。" % name)
            if vec.ndim != 1:
                raise LiveVoiceprintError(
                    "目标声纹模板维度非法：%s；请重新录入该声纹。" % name)
            if not bool(np.isfinite(vec).all()):
                raise LiveVoiceprintError(
                    "目标声纹模板含非法数值（NaN/Inf）：%s；请重新录入。" % name)
            norm = float(np.linalg.norm(vec))
            if norm <= 1e-9:
                raise LiveVoiceprintError(
                    "目标声纹模板向量非法（模长为 0）：%s；请重新录入。" % name)
            templates.append((name, tpl, vec / norm))
            template_objs.append(tpl)

        try:
            threshold, low, source = sv.resolve_thresholds(template_objs)
        except Exception as e:  # noqa: BLE001
            raise LiveVoiceprintError(
                "声纹阈值解析失败：%s；请检查模板 calib 或 selection.json "
                "的 threshold_override。" % e) from e

        try:
            encoder = sv.VoiceprintEncoder()
            # 提前建 ONNX 会话，避免第一段字幕才暴露 onnxruntime / 模型损坏。
            warmup = getattr(encoder, "warmup", None)
            if callable(warmup):
                warmup()
        except Exception as e:  # noqa: BLE001
            raise LiveVoiceprintError(
                "声纹编码器初始化失败：%s；请确认 onnxruntime 与模型文件完整。" % e
            ) from e

        self._templates = templates
        self._encoder = encoder
        self._threshold = float(threshold)
        self._low = float(low)
        self._source = str(source or "")
        self._last_error = ""
        self._ready = True

    # ------------------------------------------------------------------ 判定
    def accept(self, pcm: bytes, duration_s: float) -> tuple[bool, dict]:
        """判断一段 PCM 是否保留。

        Returns:
            (keep, info)；info 含 score / state / threshold / duration_s。
        """
        if not self.enabled:
            return True, {"state": "disabled"}
        started = time.perf_counter()
        score = None
        state = "review"
        error = ""

        if not self._ready or self._encoder is None:
            error = "声纹过滤器尚未准备完成"
            state = "keep" if self.on_error == "pass" else "drop"
        elif int(round(float(duration_s) * 1000)) < self.min_speech_ms \
                or len(pcm) < 3200:
            # 太短：不做不可靠的嵌入，按 review 交给策略（balanced 默认丢）。
            state = "review"
        else:
            try:
                np = self._np
                x = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype="<i2")
                x = x.astype(np.float32) / 32768.0
                with self._lock:
                    vec = self._encoder.embed(x, sample_rate=16000)
                score = max(float(np.dot(vec, tv))
                            for _name, _tpl, tv in self._templates)
                if not np.isfinite(score):
                    raise ValueError("声纹相似度为 NaN/Inf")
                if score >= self._threshold:
                    state = "keep"
                elif score < self._low:
                    state = "drop"
                else:
                    state = "review"
            except Exception as e:  # noqa: BLE001
                error = "%s: %s" % (type(e).__name__, e)
                state = "keep" if self.on_error == "pass" else "drop"

        keep = self._apply_policy(state, float(duration_s))
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        with self._stats_lock:
            self._seen += 1
            if keep:
                self._kept += 1
                if state == "review":
                    self._review_kept += 1
            else:
                self._dropped += 1
            if error:
                self._errors += 1
                self._last_error = error[:300]
            self._last_score = score
            self._last_state = state
            self._last_ms = elapsed_ms

        return keep, {
            "score": score,
            "state": state,
            "keep": keep,
            "threshold": self._threshold,
            "low": self._low,
            "duration_s": float(duration_s),
            "elapsed_ms": elapsed_ms,
            "error": error,
        }

    def _apply_policy(self, state: str, duration_s: float) -> bool:
        if state == "keep":
            return True
        if state == "drop":
            return False
        if self.review_policy == "recall":
            return True
        if self.review_policy == "strict":
            return False
        # balanced：边界分数只有足够长的片段才保留，短语气词宁可漏。
        return float(duration_s) >= self.review_min_s

    # ------------------------------------------------------------------ 统计
    def _reset_counters(self) -> None:
        self._seen = 0
        self._kept = 0
        self._dropped = 0
        self._review_kept = 0
        self._errors = 0
        self._last_score = None
        self._last_state = ""
        self._last_ms = 0.0
        self._last_error = ""

    def reset_stats(self) -> None:
        with self._stats_lock:
            self._reset_counters()

    def stats(self) -> dict:
        with self._stats_lock:
            return {
                "enabled": self.enabled,
                "name": self.name,
                "ready": self._ready,
                "model_present": bool(self._model_present),
                "threshold": self._threshold or None,
                "low": self._low or None,
                "source": self._source,
                "policy": self.review_policy,
                "skip_interim": self.skip_interim,
                "on_error": self.on_error,
                "seen": self._seen,
                "kept": self._kept,
                "dropped": self._dropped,
                "review_kept": self._review_kept,
                "errors": self._errors,
                "last_score": self._last_score,
                "last_state": self._last_state,
                "last_ms": round(self._last_ms, 2),
                "last_error": self._last_error or None,
            }
