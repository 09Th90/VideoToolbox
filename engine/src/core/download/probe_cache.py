# -*- coding: utf-8 -*-
# @version 4.25.0

"""URL 探测结果缓存（下载页 download-probe 与流水线链接任务共享）。

download-probe 成功后写入 raw_info；TTL 内同 URL 的流水线链接任务进入下载
阶段时直接复用，跳过二次提取（二次提取会再撞站点风控 / 代理半开连接，
2026-12-08 用户日志实测：下载页 7s 探测成功、流水线 180s×4 提取超时）。

跨进程：进程内记忆 + 磁盘（DATA_DIR/probe_cache，VT_DATA_ROOT 可隔离）。
复用失效零风险：job 层 --load-info-json 失败本就有回退重新提取链兜底。
"""
from __future__ import annotations

import hashlib
import json
import os
import time

from core.shared.paths import DATA_DIR

TTL_SECONDS = 600.0
_CACHE_DIR = os.path.join(DATA_DIR, "probe_cache")
_MEM: dict = {}


def _key(url: str) -> str:
    return hashlib.sha1(str(url or "").strip().encode("utf-8")).hexdigest()


def put(url, raw) -> None:
    """探测成功后调用；写记忆 + 磁盘，顺带_best effort_ 清理过期条目。"""
    url = str(url or "").strip()
    if not url or not raw:
        return
    now = time.time()
    _MEM[_key(url)] = (raw, now)
    try:
        os.makedirs(_CACHE_DIR, exist_ok=True)
        path = os.path.join(_CACHE_DIR, _key(url) + ".json")
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"url": url, "ts": now, "raw": raw}, f, ensure_ascii=False)
        os.replace(tmp, path)
        for name in os.listdir(_CACHE_DIR):
            if not name.endswith(".json"):
                continue
            p = os.path.join(_CACHE_DIR, name)
            try:
                if now - os.path.getmtime(p) > TTL_SECONDS:
                    os.remove(p)
            except OSError:
                pass
    except OSError:
        pass


def take(url) -> str:
    """TTL 内命中返回 raw_info，否则空串（调用方走正常提取）。"""
    url = str(url or "").strip()
    if not url:
        return ""
    k = _key(url)
    hit = _MEM.get(k)
    if hit and time.time() - hit[1] <= TTL_SECONDS:
        return hit[0]
    try:
        with open(os.path.join(_CACHE_DIR, k + ".json"), encoding="utf-8") as f:
            data = json.load(f)
        ts = float(data.get("ts") or 0)
        if (str(data.get("url") or "").strip() == url
                and time.time() - ts <= TTL_SECONDS):
            raw = str(data.get("raw") or "")
            if raw:
                _MEM[k] = (raw, ts)
                return raw
    except (OSError, ValueError, TypeError):
        pass
    return ""


__all__ = ["TTL_SECONDS", "put", "take"]