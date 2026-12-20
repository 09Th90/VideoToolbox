# -*- coding: utf-8 -*-
"""线程安全的请求节流器（严格间隔、容量 1、不突发）。

``RequestPacer(rpm)`` 保证任意两次 ``wait()`` 返回时刻之间至少相隔
``60 / rpm`` 秒；多线程共享同一实例时聚合请求速率不超过 ``rpm``。
时钟与睡眠函数可注入，单测用假时钟验证严格间隔而不真正等待。
"""
from __future__ import annotations

import threading
import time

__all__ = ["RequestPacer"]


class RequestPacer:
    def __init__(self, rpm=60, *, clock=None, sleep_fn=None):
        try:
            rate = int(rpm)
        except (TypeError, ValueError):
            rate = 60
        self.rpm = max(1, rate)
        self.interval = 60.0 / float(self.rpm)
        self._clock = clock or time.monotonic
        self._sleep = sleep_fn or time.sleep
        self._lock = threading.Lock()
        self._next = None

    def wait(self):
        """阻塞直到获得一个请求槽位；返回本次放行的时刻（单调时钟秒）。"""
        with self._lock:
            now = float(self._clock())
            if self._next is not None and now < self._next:
                while now < self._next:
                    self._sleep(self._next - now)
                    now = float(self._clock())
            self._next = now + self.interval
            return now