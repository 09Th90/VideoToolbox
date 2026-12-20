# -*- coding: utf-8 -*-
"""共享重试退避纯函数（ASR 调度器与翻译分块重试共用）。

规则：
1. 异常带 ``Retry-After``（``exc.retry_after`` / ``exc.headers`` /
   ``exc.response.headers``，支持秒数与 HTTP-date）时优先使用，封顶 60s；
2. 否则 ``base * 2^(attempt-1)`` 封顶 ``max_sec``，再乘 50%–100% 抖动；
3. 默认 base=1s、max=8s，attempt 从 1 开始。
"""
from __future__ import annotations

import math
import random
import time

__all__ = [
    "DEFAULT_RETRY_BASE_SEC",
    "DEFAULT_RETRY_MAX_SEC",
    "RETRY_AFTER_MAX_SEC",
    "retry_after_seconds",
    "retry_delay_seconds",
]

DEFAULT_RETRY_BASE_SEC = 1.0
DEFAULT_RETRY_MAX_SEC = 8.0
RETRY_AFTER_MAX_SEC = 60.0


def retry_after_seconds(exc):
    """从异常里尽量读出服务端 Retry-After（秒）；没有/非法返回 None。

    依次看 ``exc.retry_after``、``exc.headers``、``exc.response.headers``；
    支持纯秒数与 HTTP-date 两种写法，结果非负有限数。
    """
    if exc is None:
        return None
    raw = getattr(exc, "retry_after", None)
    if raw is None:
        headers = getattr(exc, "headers", None)
        if headers is None:
            headers = getattr(getattr(exc, "response", None), "headers", None)
        if headers is not None:
            try:
                raw = headers.get("Retry-After")
            except Exception:  # noqa: BLE001
                raw = None
    if raw is None:
        return None
    try:
        sec = float(str(raw).strip())
    except (TypeError, ValueError):
        try:
            from email.utils import parsedate_to_datetime  # noqa: PLC0415
            sec = parsedate_to_datetime(str(raw)).timestamp() - time.time()
        except Exception:  # noqa: BLE001
            return None
    if not math.isfinite(sec):
        return None
    return max(0.0, float(sec))


def retry_delay_seconds(attempt, exc=None, *, base_sec=DEFAULT_RETRY_BASE_SEC,
                        max_sec=DEFAULT_RETRY_MAX_SEC, rand_fn=None):
    """计算第 ``attempt``（从 1 起）次重试前的等待秒数。"""
    retry_after = retry_after_seconds(exc)
    if retry_after is not None:
        return min(max(0.0, float(retry_after)), RETRY_AFTER_MAX_SEC)
    base = max(0.0, float(base_sec))
    ceiling_max = max(base, float(max_sec))
    ceiling = ceiling_max
    if base > 0:
        ceiling = min(ceiling_max, base * (2 ** max(0, int(attempt) - 1)))
    rand = rand_fn or random.random
    jitter = float(rand())
    return ceiling * (0.5 + 0.5 * jitter)