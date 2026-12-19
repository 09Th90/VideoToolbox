#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# @version 4.26.0
"""实时声纹过滤自检（零模型、零网络、零 Qt）。

覆盖：
  · strict / balanced / recall 三策略；
  · balanced 下短 review 丢弃、长 review 保留；
  · 未选目标声纹时 prepare 拒绝；
  · 统计计数（seen / kept / dropped / review_kept）；
  · LiveService._handle 在 interim、非目标段不调用 router.produce。

运行（需要允许启动 Python 时）：
  PYTHONIOENCODING=utf-8 PYTHONPATH=src VT_NO_SYNC=1 \
    tools/python/python.exe src/_selftest_live_voiceprint.py
"""
import os
import sys
import threading

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("VT_NO_PIPELINE", "1")
os.environ.setdefault("VT_NO_SYNC", "1")
os.environ.setdefault("VT_NO_VP_SYNC", "1")

import numpy as np  # noqa: E402

from features.live.audio import Segment  # noqa: E402
from features.live.service import LiveService  # noqa: E402
from features.live.voiceprint_filter import (  # noqa: E402
    LiveVoiceprintError, LiveVoiceprintFilter)

PCM = np.zeros(16000, dtype="<i2").tobytes()
FAILS = []


def say(message):
    print(message)


def check(name, cond, extra=""):
    suffix = (" -> " + str(extra)) if extra else ""
    say("  [%s] %s%s" % ("PASS" if cond else "FAIL", name, suffix))
    if not cond:
        FAILS.append(name)


class FakeEncoder:
    """返回一个二维单位向量，使与模板 [1, 0] 的点积等于 score。"""

    def __init__(self, score):
        self.score = float(score)

    def embed(self, samples, sample_rate=16000):
        x = max(-1.0, min(1.0, self.score))
        y = max(0.0, 1.0 - x * x) ** 0.5
        return np.asarray([x, y], dtype=np.float32)


def make_filter(policy="balanced", review_min_s=0.8):
    vp = LiveVoiceprintFilter({
        "enabled": True,
        "name": "target",
        "review_policy": policy,
        "min_speech_ms": 400,
        "review_min_s": review_min_s,
        "skip_interim": True,
        "on_error": "drop",
    })
    vp._ready = True
    vp._np = np
    vp._templates = [("target", {}, np.asarray([1.0, 0.0], dtype=np.float32))]
    vp._threshold = 0.55
    vp._low = 0.45
    vp._lock = threading.Lock()
    vp._stats_lock = threading.Lock()
    vp._reset_counters()
    return vp


def accept(vp, score, duration_s=1.0):
    vp._encoder = FakeEncoder(score)
    return vp.accept(PCM, duration_s)


def main():
    say("== 实时声纹过滤自检 ==")

    # 1. 三策略
    vp = make_filter("balanced")
    check("balanced：高分保留", accept(vp, 0.62)[0])
    check("balanced：长 review 保留", accept(vp, 0.50, 1.0)[0])
    check("balanced：短 review 丢弃", not accept(vp, 0.50, 0.5)[0])
    check("balanced：低分丢弃", not accept(vp, 0.40)[0])

    vp = make_filter("strict")
    check("strict：review 丢弃", not accept(vp, 0.50, 1.0)[0])

    vp = make_filter("recall")
    check("recall：review 保留", accept(vp, 0.50, 0.5)[0])

    # 2. 统计
    vp = make_filter("balanced")
    accept(vp, 0.62)
    accept(vp, 0.20)
    accept(vp, 0.50, 0.5)
    st = vp.stats()
    check("统计 seen=3", st["seen"] == 3, st)
    check("统计 kept=1", st["kept"] == 1, st)
    check("统计 dropped=2", st["dropped"] == 2, st)
    check("统计 errors=0", st["errors"] == 0, st)

    # 3. 前置校验：启用但未选目标
    vp = LiveVoiceprintFilter({"enabled": True, "name": ""})
    try:
        vp.prepare()
        check("未选目标 prepare 抛错", False)
    except LiveVoiceprintError as e:
        check("未选目标 prepare 抛错", "目标声纹" in str(e), str(e))

    # 4. 服务层：interim / 非目标不进入 ASR
    class FakeRouter:
        def __init__(self):
            self.calls = 0

        def produce(self, seg):
            self.calls += 1
            return []

    def make_service(vp):
        svc = object.__new__(LiveService)
        svc._stopping = threading.Event()
        svc.voiceprint = vp
        svc.router = FakeRouter()
        svc.last_error = ""
        svc._emit = lambda cues: None
        svc._push = lambda *args, **kwargs: None
        return svc

    vp = make_filter("balanced")
    vp._encoder = FakeEncoder(0.90)
    svc = make_service(vp)
    LiveService._handle(svc, Segment(seq=1, pcm=PCM, t0_ms=0,
                                     created=0.0, interim=True))
    check("interim 直接跳过", svc.router.calls == 0, svc.router.calls)

    vp = make_filter("balanced")
    vp._encoder = FakeEncoder(0.20)
    svc = make_service(vp)
    LiveService._handle(svc, Segment(seq=2, pcm=PCM, t0_ms=0,
                                     created=0.0, interim=False))
    check("非目标终版不调用 router", svc.router.calls == 0, svc.router.calls)

    vp = make_filter("balanced")
    vp._encoder = FakeEncoder(0.90)
    svc = make_service(vp)
    LiveService._handle(svc, Segment(seq=3, pcm=PCM, t0_ms=0,
                                     created=0.0, interim=False))
    check("目标终版调用 router", svc.router.calls == 1, svc.router.calls)

    say("")
    if FAILS:
        say("FAILED: %d 项" % len(FAILS))
        return 1
    say("ALL PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
