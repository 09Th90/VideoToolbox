# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 20 + 4：哈希账本、chunk 级结果缓存与 checkpoint 续传。

缓存键（行为契约，与旧链 `WhisperAPI:{crc32}-...` 完全隔离）：

    asr_agent:v1:chunk:<sha1(16k PCM)>:<engine_fp>

- `engine_fp` 由适配器给出（如 `local:large-v3` / `cloud:whisper-1@host`），
  不含任何密钥；
- 只缓存**成功**的 ChunkResult；失败不写缓存；
- 账本 `ledger.jsonl` 每次命中/未命中/预筛跳过/错误追加一行，只增不改；
- `chunks/<chunkId>.json` 每块完成即落盘；`checkpoint.json` 由调用方按节流窗口
  （每 N 块 / 每 T 秒，见 orchestrator 的 CHECKPOINT_FLUSH_*）重写完整快照。进程
  中断后同一 runId 可续跑：已记入 `done` 的块直接读回、不再计费；崩溃最多重跑
  最近未落盘的少量块，且这些块通常能命中缓存/账本。
"""
from __future__ import annotations

import json
import os
import threading
import time

from features.transcribe.agent import paths as agent_paths
from features.transcribe.agent.contracts import utc_now, write_json_atomic

CACHE_KEY_PREFIX = "asr_agent:v1:chunk:"
DEFAULT_EXPIRE_SEC = 86400 * 2

_CACHE_HUB = None


def set_cache_hub(hub):
    """测试/宿主注入缓存工厂（具有 .get('asr') 返回 get/set 缓存对象）。"""
    global _CACHE_HUB
    _CACHE_HUB = hub
    return hub


def default_cache():
    """`CacheHub(<data_root>/cache).get('asr')`——不进旧链缓存键空间。"""
    global _CACHE_HUB
    if _CACHE_HUB is None:
        from engine_cache import CacheHub  # noqa: PLC0415
        _CACHE_HUB = CacheHub(os.path.join(agent_paths.data_root(), "cache"))
    return _CACHE_HUB.get("asr")


def chunk_cache_key(hash_hex, engine_fp):
    return "%s%s:%s" % (CACHE_KEY_PREFIX, str(hash_hex), str(engine_fp))


class Ledger:
    """一次运行一个 Ledger 实例；线程安全只依赖「追加一行」的原子性（POSIX/Win 小写入）。"""

    def __init__(self, run_id, cache=None, path=None, expire_sec=DEFAULT_EXPIRE_SEC,
                 clock=None):
        self.run_id = str(run_id)
        self._cache = cache
        self.path = path or agent_paths.ledger_path()
        self.expire_sec = int(expire_sec)
        self._clock = clock or time.time
        self._lock = threading.Lock()
        self.counts = {"hit": 0, "miss": 0, "skipped": 0, "error": 0}

    # ---------- 结果缓存 ----------
    def _c(self):
        if self._cache is None:
            self._cache = default_cache()
        return self._cache

    def get(self, key):
        try:
            c = self._c()
            try:
                return c.get(key, None)          # dict / diskcache：位置参数
            except TypeError:
                return c.get(key, default=None)  # 自定义缓存：关键字参数
        except Exception:  # noqa: BLE001 - 缓存层坏了不阻断主流程（按未命中处理）
            return None

    def put(self, key, value):
        try:
            try:
                self._c().set(key, value, expire=self.expire_sec)
            except TypeError:
                self._c().set(key, value)
        except Exception:  # noqa: BLE001
            try:
                self._c()[key] = value
            except Exception:  # noqa: BLE001
                pass

    # ---------- 账本 ----------
    def append(self, entry):
        row = dict(entry)
        row.setdefault("ts", utc_now())
        row.setdefault("runId", self.run_id)
        status = row.get("status") or "miss"
        with self._lock:
            if status in self.counts:
                self.counts[status] += 1
            d = os.path.dirname(os.path.abspath(self.path))
            os.makedirs(d, exist_ok=True)
            with open(self.path, "a", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(row, ensure_ascii=False))
                fh.write("\n")
        return row

    def record_hit(self, chunk, key, engine=None):
        return self.append({
            "chunkId": chunk["chunkId"], "hash": chunk["hash"], "cacheKey": key,
            "status": "hit", "engine": engine, "seconds": chunk.get("durationSec"),
            "latencyMs": 0, "detail": None,
        })

    def record_miss(self, chunk, key, engine=None, latency_ms=None, detail=None):
        return self.append({
            "chunkId": chunk["chunkId"], "hash": chunk["hash"], "cacheKey": key,
            "status": "miss", "engine": engine, "seconds": chunk.get("durationSec"),
            "latencyMs": latency_ms, "detail": detail,
        })

    def record_skipped(self, chunk, reason=None):
        return self.append({
            "chunkId": chunk["chunkId"], "hash": chunk["hash"], "cacheKey": None,
            "status": "skipped", "engine": None, "seconds": chunk.get("durationSec"),
            "latencyMs": 0, "detail": reason,
        })

    def record_error(self, chunk, key=None, engine=None, detail=None):
        return self.append({
            "chunkId": chunk["chunkId"], "hash": chunk["hash"], "cacheKey": key,
            "status": "error", "engine": engine, "seconds": chunk.get("durationSec"),
            "latencyMs": None, "detail": detail,
        })


# ---------- checkpoint / chunk 落盘 ----------
def checkpoint_path(run_dir):
    return os.path.join(run_dir, "checkpoint.json")


def load_checkpoint(run_dir):
    p = checkpoint_path(run_dir)
    try:
        with open(p, encoding="utf-8") as fh:
            obj = json.load(fh)
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def save_checkpoint(run_dir, state):
    state = dict(state)
    state["updatedAt"] = utc_now()
    return write_json_atomic(checkpoint_path(run_dir), state)


def chunk_result_path(run_dir, chunk_id):
    return os.path.join(run_dir, "chunks", "%s.json" % chunk_id)


def load_chunk_result(run_dir, chunk_id):
    p = chunk_result_path(run_dir, chunk_id)
    try:
        with open(p, encoding="utf-8") as fh:
            obj = json.load(fh)
        return obj if isinstance(obj, dict) else None
    except (OSError, ValueError):
        return None


def save_chunk_result(run_dir, chunk_id, rec):
    return write_json_atomic(chunk_result_path(run_dir, chunk_id), rec)