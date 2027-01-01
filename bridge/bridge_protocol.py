"""NDJSON 帧编解码与密钥脱敏（自写桥接组件，与 Hermes 原版源码解耦）。"""
from __future__ import annotations

import codecs
import json
import os
import threading
from typing import Any, Iterator


class Redactor:
    """对跨进程回传/落盘的文本做密钥脱敏。"""

    def __init__(self) -> None:
        self._secrets: list[str] = []
        self._lock = threading.Lock()

    def add_secret(self, value: Any) -> None:
        s = str(value or '').strip()
        if len(s) < 8:
            return
        with self._lock:
            if s not in self._secrets:
                self._secrets.append(s)
                self._secrets.sort(key=len, reverse=True)

    def scrub_text(self, text: str) -> str:
        if not text:
            return text
        with self._lock:
            secrets = list(self._secrets)
        out = text
        for s in secrets:
            if s in out:
                out = out.replace(s, '***REDACTED***')
            js = json.dumps(s, ensure_ascii=False)[1:-1]
            if js != s and js in out:
                out = out.replace(js, '***REDACTED***')
        return out

    def scrub(self, obj: Any) -> Any:
        if isinstance(obj, str):
            return self.scrub_text(obj)
        if isinstance(obj, dict):
            return {k: self.scrub(v) for k, v in obj.items()}
        if isinstance(obj, (list, tuple)):
            return [self.scrub(x) for x in obj]
        return obj


class NdjsonDecoder:
    """增量 UTF-8 NDJSON 解码器：可正确处理跨 chunk 断行与多字节字符截断。"""

    def __init__(self) -> None:
        self._decoder = codecs.getincrementaldecoder('utf-8')(errors='replace')
        self._buf = ''

    def feed(self, chunk: bytes) -> list[dict[str, Any]]:
        if not chunk:
            return []
        self._buf += self._decoder.decode(chunk)
        out: list[dict[str, Any]] = []
        while '\n' in self._buf:
            line, self._buf = self._buf.split('\n', 1)
            line = line.strip()
            if not line:
                continue
            val = json.loads(line)
            if isinstance(val, dict):
                out.append(val)
        return out

    def flush(self) -> list[dict[str, Any]]:
        self._buf += self._decoder.decode(b'', final=True)
        tail = self._buf.strip()
        self._buf = ''
        if not tail:
            return []
        val = json.loads(tail)
        return [val] if isinstance(val, dict) else []


class FdFrameWriter:
    """在专用 fd（Windows 上为 Node stdio[3]）上写 NDJSON，写操作加锁防多线程串行交错。"""

    def __init__(self, fd: int, redactor: Redactor) -> None:
        self.fd = fd
        self.redactor = redactor
        self._lock = threading.Lock()

    def send(self, obj: dict[str, Any]) -> None:
        payload = self.redactor.scrub(obj)
        data = (json.dumps(payload, ensure_ascii=False) + '\n').encode('utf-8', errors='replace')
        with self._lock:
            view = memoryview(data)
            while view:
                n = os.write(self.fd, view)
                view = view[n:]


def iter_frames(fd: int) -> Iterator[dict[str, Any]]:
    dec = NdjsonDecoder()
    while True:
        chunk = os.read(fd, 65536)
        if not chunk:
            for item in dec.flush():
                yield item
            return
        for item in dec.feed(chunk):
            yield item
