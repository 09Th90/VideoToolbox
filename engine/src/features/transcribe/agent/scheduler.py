# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 4：异步有界队列 + 微批调度（本地池 / 云端池互不阻塞）。

调度规则（与文档一致）：
1. **0-Token 预筛先行**：silence / bgm / overlap 块直接跳过（账本记 skipped）；
2. **哈希缓存命中先返**：`asr_agent:v1:chunk:<hash>:<engine_fp>` 命中 → 账本记
   hit，不出网、不推理；`checkpoint_results` 里同 hash 的已完成块同理；
3. **云占比预算**：`budget.maxCloudRatio`（默认 0.3）限制走云端的块数
   （按最长块优先分给云端：长块本地最慢、最容易超时/爆内存）；只有云端适配器
   时全走云端并记 degraded=`local-unavailable`；只有本地时全走本地；
4. **独立并发池**：本地池 `localConcurrency`（默认 1，faster-whisper 单实例
   占满算力）、云端池 `cloudConcurrency`（默认 2）；两个 BoundedSemaphore 互不
   阻塞，总线程数 = local + cloud；
5. **溢出/回退**：
   - 本地块失败（OOM / GPU / CUDA 等）→ 若云端可用则溢出到云端（degraded=
     `local-overflow-cloud`），否则记失败；
   - 云端块失败：限流/超时按 `maxCloudRetries` 重试云端（等待优先用响应头
     Retry-After，否则带抖动的指数退避 1s→2s→4s，封顶 retry_max_sec）；仍失败或
     鉴权类错误 → 有本地则回退本地（degraded=`cloud-fallback-local`），否则记失败；
6. **账本**：每块命中/未命中/跳过/错误各记一行；成功的 ChunkResult 写缓存与
   `chunks/<chunkId>.json`（由 `on_chunk_saved` 回调交给 orchestrator）。
"""
from __future__ import annotations

import math
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

from features.transcribe.agent import adapters as adapters_mod
from features.transcribe.agent import prefilter as prefilter_mod
from features.transcribe.agent.ledger import chunk_cache_key
from features.transcribe.agent.contracts import DEFAULT_BUDGET

DEFAULT_RETRY_BASE_SEC = 1.0
DEFAULT_RETRY_MAX_SEC = 8.0
RETRY_AFTER_MAX_SEC = 60.0


class Scheduler:
    def __init__(self, *, local=None, cloud=None, ledger=None, budget=None,
                 prompt="", language=None, on_chunk_saved=None, sleep_fn=None,
                 prefer="local", retry_base_sec=DEFAULT_RETRY_BASE_SEC,
                 retry_max_sec=DEFAULT_RETRY_MAX_SEC, rand_fn=None):
        self.local = local
        self.cloud = cloud
        self.ledger = ledger
        self.prefer = "cloud" if str(prefer).lower() == "cloud" else "local"
        self.budget = dict(DEFAULT_BUDGET)
        self.budget.update(budget or {})
        self.prompt = prompt or ""
        self.language = language or None
        self.on_chunk_saved = on_chunk_saved
        self._sleep = sleep_fn or time.sleep
        self._retry_base_sec = max(0.0, float(retry_base_sec))
        self._retry_max_sec = max(self._retry_base_sec, float(retry_max_sec))
        self._rand = rand_fn or random.random
        self._lock = threading.Lock()
        self._local_sem = threading.BoundedSemaphore(int(self.budget["localConcurrency"]))
        self._cloud_sem = threading.BoundedSemaphore(int(self.budget["cloudConcurrency"]))

    def _retry_delay(self, attempt, exc):
        """限流/超时后的等待秒数：优先 Retry-After，否则带抖动的指数退避。"""
        retry_after = adapters_mod.retry_after_seconds(exc)
        if retry_after is not None:
            return min(max(0.0, float(retry_after)), RETRY_AFTER_MAX_SEC)
        ceiling = self._retry_max_sec
        if self._retry_base_sec > 0:
            ceiling = min(self._retry_max_sec,
                          self._retry_base_sec * (2 ** max(0, attempt - 1)))
        return ceiling * (0.5 + 0.5 * float(self._rand()))

    # ---------- 单次调用 ----------
    def _invoke(self, adapter, chunk):
        t0 = time.monotonic()
        rec = adapter.transcribe_chunk(chunk, prompt=self.prompt, language=self.language)
        return rec, int((time.monotonic() - t0) * 1000)

    def _try_local_then_cloud(self, chunk, degraded):
        """本地主路径；本地失败且云端可用 → 溢出云端。返回 (rec|None, error|None)。"""
        if self.local is not None:
            try:
                with self._local_sem:
                    rec, ms = self._invoke(self.local, chunk)
                return rec, None, ms
            except Exception as exc:  # noqa: BLE001
                kind = adapters_mod.classify_error(exc)
                with self._lock:
                    if self.ledger:
                        self.ledger.record_error(
                            chunk, chunk_cache_key(chunk["hash"], self.local.engine_fp),
                            self.local.engine, "%s: %s" % (kind, str(exc)[:180]))
                if self.cloud is None:
                    return None, exc, 0
                with self._lock:
                    degraded.add("local-overflow-cloud")
                return self._try_cloud(chunk, degraded, allow_local=False)
        if self.cloud is not None:
            return self._try_cloud(chunk, degraded, allow_local=False)
        return None, RuntimeError("没有可用的 ASR 适配器"), 0

    def _try_cloud(self, chunk, degraded, allow_local=True):
        """云端路径：限流/超时重试 → 仍失败且允许则回退本地。返回 (rec|None, err|None, ms)。"""
        retries = int(self.budget.get("maxCloudRetries", 1))
        attempt = 0
        last_exc = None
        last_kind = "other"
        while self.cloud is not None and attempt <= retries:
            attempt += 1
            try:
                with self._cloud_sem:
                    rec, ms = self._invoke(self.cloud, chunk)
                return rec, None, ms
            except Exception as exc:  # noqa: BLE001
                last_exc, last_kind = exc, adapters_mod.classify_error(exc)
                with self._lock:
                    if self.ledger:
                        self.ledger.record_error(
                            chunk, chunk_cache_key(chunk["hash"], self.cloud.engine_fp),
                            self.cloud.engine,
                            "%s: %s" % (last_kind, str(exc)[:180]))
                if last_kind in ("rate_limit", "timeout") and attempt <= retries:
                    self._sleep(self._retry_delay(attempt, exc))
                    continue
                break
        if allow_local and self.local is not None:
            with self._lock:
                degraded.add("cloud-fallback-local")
            try:
                with self._local_sem:
                    rec, ms = self._invoke(self.local, chunk)
                return rec, None, ms
            except Exception as exc:  # noqa: BLE001
                return None, exc, 0
        return None, last_exc or RuntimeError("云端转写失败"), 0

    def _run_task(self, chunk, route, degraded):
        """线程任务入口：按路由调用，成功则写缓存/账本并回调落盘。"""
        if self.prefer == "cloud":
            # 设置页选的是云端 ASR：云端为主路径，失败（含鉴权/限流重试耗尽）回退本地
            rec, err, ms = self._try_cloud(chunk, degraded, allow_local=True)
        elif route == "cloud":
            rec, err, ms = self._try_cloud(chunk, degraded, allow_local=True)
        else:
            rec, err, ms = self._try_local_then_cloud(chunk, degraded)
        if rec is None:
            return None, err
        adapter = self.cloud if rec.get("engine") == "cloud" else self.local
        key = chunk_cache_key(chunk["hash"], adapter.engine_fp if adapter else rec.get("engine"))
        with self._lock:
            if self.ledger:
                self.ledger.put(key, rec)
                self.ledger.record_miss(chunk, key, rec.get("engine"), ms)
        if self.on_chunk_saved:
            try:
                self.on_chunk_saved(chunk, rec)
            except Exception:  # noqa: BLE001 - 落盘失败不影响本次结果返回
                pass
        return rec, None

    # ---------- 主入口 ----------
    def run(self, chunks, checkpoint_results=None):
        checkpoint_results = checkpoint_results or {}
        results, skipped, failed, routes = {}, [], {}, {}
        degraded = set()
        cached = 0
        stats = {"chunks": 0, "localChunks": 0, "cloudChunks": 0, "cachedChunks": 0,
                 "skippedChunks": 0, "billableSeconds": 0.0}
        tasks = []
        for ch in chunks:
            meta = ch.get("prefilter")
            if meta is None:
                meta = prefilter_mod.classify_chunk(ch["pcm"])
                ch["prefilter"] = meta
            if not prefilter_mod.should_transcribe(meta):
                skipped.append(ch["chunkId"])
                routes[ch["chunkId"]] = "skipped"
                stats["skippedChunks"] += 1
                if self.ledger:
                    self.ledger.record_skipped(ch, meta.get("kind"))
                continue
            stats["chunks"] += 1
            prev = checkpoint_results.get(ch["chunkId"])
            if isinstance(prev, dict) and prev.get("hash") == ch["hash"]:
                rec = dict(prev)
                rec["fromCache"] = True
                results[ch["chunkId"]] = rec
                routes[ch["chunkId"]] = "cache"
                cached += 1
                if self.ledger:
                    adapter = self.local if rec.get("engine") == "local" else self.cloud
                    fp = adapter.engine_fp if adapter else rec.get("engine")
                    self.ledger.record_hit(ch, chunk_cache_key(ch["hash"], fp), rec.get("engine"))
                continue
            tasks.append(ch)

        if not tasks:
            stats["cachedChunks"] = cached
            return {"results": results, "skipped": skipped, "failed": failed,
                    "routes": routes, "degraded": sorted(degraded), "stats": stats}

        if self.local is None and self.cloud is None:
            raise RuntimeError("没有可用的 ASR 适配器（本地与云端都未配置）")
        if self.local is None:
            degraded.add("local-unavailable")
        if self.cloud is None and float(self.budget.get("maxCloudRatio", 0)) > 0:
            degraded.add("cloud-unavailable")

        # 云占比预算：按（时长降序，序号升序）挑最长的块走云
        ordered = sorted(tasks, key=lambda c: (-float(c.get("durationSec") or 0.0), c["index"]))
        n = len(ordered)
        if self.prefer == "cloud" and self.cloud is not None:
            allowed_cloud = n
        elif self.local is not None and self.cloud is not None:
            allowed_cloud = int(math.floor(float(self.budget.get("maxCloudRatio", 0.3)) * n + 1e-9))
        elif self.cloud is not None:
            allowed_cloud = n
        else:
            allowed_cloud = 0
        cloud_ids = {c["chunkId"] for c in ordered[:allowed_cloud]} if allowed_cloud > 0 else set()

        # 缓存命中先返（按各自路由适配器的 fingerprint）
        pending = []
        for ch in ordered:
            route = "cloud" if ch["chunkId"] in cloud_ids else "local"
            adapter = self.cloud if route == "cloud" else self.local
            key = chunk_cache_key(ch["hash"], adapter.engine_fp)
            hit = self.ledger.get(key) if self.ledger else None
            if isinstance(hit, dict) and hit.get("hash") == ch["hash"]:
                rec = dict(hit)
                rec["fromCache"] = True
                results[ch["chunkId"]] = rec
                routes[ch["chunkId"]] = "cache"
                cached += 1
                if self.ledger:
                    self.ledger.record_hit(ch, key, rec.get("engine"))
                if self.on_chunk_saved:
                    try:
                        self.on_chunk_saved(ch, rec)
                    except Exception:  # noqa: BLE001
                        pass
                continue
            pending.append((ch, route))

        total_workers = max(1, int(self.budget["localConcurrency"]) + int(self.budget["cloudConcurrency"]))
        with ThreadPoolExecutor(max_workers=min(total_workers, max(1, len(pending)))) as ex:
            futs = {ex.submit(self._run_task, ch, route, degraded): (ch, route)
                    for ch, route in pending}
            for fut in as_completed(futs):
                ch, route = futs[fut]
                try:
                    rec, err = fut.result()
                except Exception as exc:  # noqa: BLE001
                    rec, err = None, exc
                if rec is None:
                    failed[ch["chunkId"]] = str(err or "转写失败")
                    routes[ch["chunkId"]] = "failed"
                    continue
                results[ch["chunkId"]] = rec
                routes[ch["chunkId"]] = rec.get("engine") or route
                if rec.get("engine") == "cloud":
                    stats["cloudChunks"] += 1
                    stats["billableSeconds"] += float(ch.get("durationSec") or 0.0)
                else:
                    stats["localChunks"] += 1

        stats["cachedChunks"] = cached
        stats["cloudRatio"] = round(
            stats["cloudChunks"] / float(max(1, stats["cloudChunks"] + stats["localChunks"])), 4)
        stats["billableSeconds"] = round(stats["billableSeconds"], 2)
        return {"results": results, "skipped": skipped, "failed": failed,
                "routes": routes, "degraded": sorted(degraded), "stats": stats}