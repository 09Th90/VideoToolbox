# -*- coding: utf-8 -*-
"""离线语音识别 Agent 主编排（节点 1 → 19，产物 JSONL + 账单 + 字幕）。

    [1] 导入与运行策略（strategy / 热词库 / 预算 / 降级清单）
      → [2] 解复用 16k 单声道 PCM + 静音边界流式切片（audio.split_chunks）
      → [3] 0-Token 声学预筛（prefilter）
      → [4] 哈希账本 + 异步有界队列微批调度（ledger / scheduler）
            ├─ [5] 句级 LID（lid）      ├─ [6] 热词（hotwords）
            ├─ [7] Model A 主引擎        ├─ [8] 双模分歧判定（disagree）
            └─ [9] Model B 辅引擎        → [10] 三语仲裁 SOP（sop）
      → [11] 文本仲裁稀疏补丁（arbiter）  → [12] 多信号智能断句（splitter）
      → [13] 声纹并行流（与 ASR 同 PCM）  → [14] 角色绑定（voiceprint_stream）
      → [15] 轨道归类聚合（tracks）       → [16] 声纹策略（TS refilterFromJsonl 重算）
      → [18] 声纹质量门禁/多原型 EMA（独立入口 prototype_update）
      → [19] 导出 subtitle.agent.jsonl + bill.json + result.json + SRT

产物落盘（`<base>/data/asr_agent/runs/<runId>/`）：

    checkpoint.json          续传状态（同 sourceHash 重跑：已完成块直接读回；按窗口节流落盘）
    chunks/<chunkId>.json    每块 ChunkResult（含 patches）
    result.json              运行清单（RunManifest）
    subtitle.agent.jsonl     字幕行（SubtitleRow 一行一条）
    bill.json                账单（按引擎 / 按节点）
    <out_path>               字幕（与旧链同格式：SRT/ASS/TXT，由调用方指定）
"""
from __future__ import annotations

import collections
import os
import threading
import time

from features.transcribe import asr_tuning
from features.transcribe.agent import adapters as adapters_mod
from features.transcribe.agent import arbiter as arbiter_mod
from features.transcribe.agent import audio as audio_mod
from features.transcribe.agent import contracts
from features.transcribe.agent import disagree as disagree_mod
from features.transcribe.agent import hotwords as hotwords_mod
from features.transcribe.agent import ledger as ledger_mod
from features.transcribe.agent import lid as lid_mod
from features.transcribe.agent import paths as agent_paths
from features.transcribe.agent import prefilter as prefilter_mod
from features.transcribe.agent import scheduler as scheduler_mod
from features.transcribe.agent import splitter as splitter_mod
from features.transcribe.agent import tracks as tracks_mod
from features.transcribe.agent import voiceprint_stream as vp_stream_mod

# 声纹并行流等待上限：按音频时长放宽（长视频的声纹流可能远超固定 180s）。
VP_WAIT_MIN_SEC = 180.0
VP_WAIT_RATIO = 0.25
VP_WAIT_MAX_SEC = 1800.0

# checkpoint 节流：每 N 块或距上次落盘 ≥ T 秒才重写一次完整快照（chunks/<id>.json 仍每块即写）。
CHECKPOINT_FLUSH_EVERY = 10
CHECKPOINT_FLUSH_INTERVAL_SEC = 2.0


def _voiceprint_join_timeout(total_sec):
    """声纹线程 join 等待上限：min(MAX, max(MIN, 音频时长 × RATIO))。"""
    try:
        dur = float(total_sec or 0.0)
    except (TypeError, ValueError):
        dur = 0.0
    if dur <= 0.0:
        return VP_WAIT_MIN_SEC
    return min(VP_WAIT_MAX_SEC, max(VP_WAIT_MIN_SEC, dur * VP_WAIT_RATIO))


def _noop_log(_msg):
    return None


def _safe_id(text):
    s = "".join(c if (c.isalnum() or c in "-_") else "_" for c in str(text or ""))
    return s.strip("_")[:60] or "audio"


def _chunk_lang(res, forced=None):
    if forced:
        return str(forced).lower()[:2]
    lp = (res or {}).get("langProbs") or {}
    if lp:
        try:
            return str(max(lp.items(), key=lambda kv: float(kv[1]))[0]).lower()[:2]
        except (TypeError, ValueError):
            pass
    votes = collections.Counter()
    for seg in (res or {}).get("segments") or []:
        txt = str(seg.get("text") or "")
        if not txt.strip():
            continue
        info = lid_mod.detect_lang(txt, default=None)
        if info.get("lang"):
            votes[info["lang"]] += max(1, len(txt))
    return votes.most_common(1)[0][0] if votes else "en"


def _overall_language(rows, forced=None):
    if forced:
        return forced
    votes = collections.Counter()
    for r in rows:
        votes[str(r.get("lang") or "en")] += max(1, len(str(r.get("text") or "")))
    return votes.most_common(1)[0][0] if votes else None


def _write_subtitle(rows, out_path):
    from engine_asr_data import ASRData, ASRDataSeg  # noqa: PLC0415
    segs = [ASRDataSeg(text=r["text"], start_time=int(r["startMs"]),
                       end_time=int(r["endMs"])) for r in rows if str(r["text"]).strip()]
    data = ASRData(segs)
    if not data.segments:
        raise RuntimeError("转录结果为空：没有任何可上屏的字幕行")
    d = os.path.dirname(os.path.abspath(out_path))
    if d:
        os.makedirs(d, exist_ok=True)
    data.save(out_path)
    return out_path


def _resolve_adapters(strategy, config, adapters, ffmpeg, *,
                      language=None, local_prompt="", cloud_prompt=""):
    """返回 (local, cloud, model_b, prefer, degraded_notes)。"""
    notes = []
    prefer = "local"
    if adapters is not None:
        local = adapters.get("local")
        cloud = adapters.get("cloud")
        model_b = adapters.get("modelB")
        prefer = adapters.get("prefer") or ("cloud" if (local is None and cloud is not None) else "local")
        return local, cloud, model_b, prefer, notes
    local = None
    cloud = None
    if config is not None:
        model = getattr(config, "transcribe_model", None)
        model_value = getattr(model, "value", model)
        base_url = getattr(config, "whisper_api_base", "") or ""
        api_key = getattr(config, "whisper_api_key", "") or ""
        # 云端适配器：配置齐备就构造（作为 B / 溢出 / 回退通道）
        if base_url and api_key:
            cloud = adapters_mod.CloudAdapter(
                base_url=base_url, api_key=api_key,
                model=getattr(config, "whisper_api_model", "") or "whisper-1",
                protocol=getattr(config, "asr_protocol", None),
                language=language, prompt=cloud_prompt)
        # 本地适配器：配置了本地模型且权重目录可解析才构造
        try:
            from features.transcribe import asr_local_paths  # noqa: PLC0415
            mp = getattr(getattr(config, "faster_whisper_model", None), "value",
                         getattr(config, "faster_whisper_model", "")) or "base"
            md = getattr(config, "faster_whisper_model_dir", "") or ""
            asr_local_paths.resolve_model_dir(mp, md)
            dev = getattr(getattr(config, "faster_whisper_device", None), "value",
                          getattr(config, "faster_whisper_device", "cuda")) or "cuda"
            local = adapters_mod.LocalAdapter(
                model_path=mp, model_dir=md, device=dev, ffmpeg=ffmpeg,
                language=language, prompt=local_prompt,
                vad_filter=bool(getattr(config, "faster_whisper_vad_filter", True)),
                vad_threshold=getattr(config, "faster_whisper_vad_threshold",
                                      asr_tuning.DEFAULT_VAD_THRESHOLD))
        except Exception:  # noqa: BLE001 - 本机没装本地模型 → 无本地通道
            local = None
        if model_value == "whisper_api":
            prefer = "cloud" if cloud is not None else "local"
            if cloud is None:
                notes.append("cloud-primary-unavailable")
        else:
            prefer = "local" if local is not None else ("cloud" if cloud is not None else "local")
            if local is None:
                notes.append("local-primary-unavailable")
    mb_cfg = strategy.get("modelB") or {}
    mb_engine = mb_cfg.get("engine")
    if mb_cfg:
        if mb_engine == "local":
            model_b = local
        elif mb_engine == "cloud":
            model_b = cloud
        else:
            model_b = cloud if prefer == "local" else local
    else:
        model_b = cloud if prefer == "local" else local
    return local, cloud, model_b, prefer, notes


def run_agent_transcribe(src, out_path, *, strategy, config=None, log=None,
                         ffmpeg=None, adapters=None, encoder=None, cache=None,
                         ledger_path=None, run_id=None):
    """执行一次离线 ASR Agent 转录；返回结果摘要 dict（含 runId/jsonl/bill 路径）。"""
    log = log or _noop_log
    t_start = time.monotonic()
    strategy = contracts.resolve_strategy(strategy, work_id=None)
    work_id = strategy.get("workId") or os.path.splitext(os.path.basename(src))[0]
    strategy["workId"] = work_id
    forced_lang = lid_mod.normalize_lang(strategy.get("language"))

    log("[agent] 解码音频…")
    pcm = audio_mod.decode_pcm(src, ffmpeg=ffmpeg)
    total_sec = audio_mod.pcm_duration(pcm)
    source_hash = audio_mod.pcm_hash(pcm)
    if not run_id:
        run_id = "%s-%s" % (_safe_id(work_id), source_hash[:10])
    rdir = agent_paths.run_dir(run_id)
    os.makedirs(os.path.join(rdir, "chunks"), exist_ok=True)
    created_at = contracts.utc_now()

    chunks = audio_mod.split_chunks(pcm)
    prefilter_mod.prefilter_chunks(chunks)
    log("[agent] %s：%.1fs / %d 块（预筛：%s）" % (
        work_id, total_sec, len(chunks),
        ", ".join("%s=%d" % (k, sum(1 for c in chunks if c["prefilter"]["kind"] == k))
                  for k in prefilter_mod.KINDS)))

    hw = hotwords_mod.resolve_hotwords(work_id, strategy.get("hotwords"))
    base_prompt = ""
    if config is not None:
        base_prompt = (getattr(config, "whisper_api_prompt", "") or
                       getattr(config, "faster_whisper_prompt", "") or "")
    hw_prompt = hotwords_mod.build_initial_prompt(hw)
    if forced_lang == "ja" and not str(base_prompt or "").strip():
        # 仅日语且未配置提示词时补日文句读提示；其它语种保持原拼接行为
        prompt = asr_tuning.resolve_japanese_prompt("", hw_prompt)
    else:
        prompt = " ".join(p for p in (base_prompt.strip(), hw_prompt.strip()) if p)

    local, cloud, model_b, prefer, degraded_notes = _resolve_adapters(
        strategy, config, adapters, ffmpeg, language=forced_lang,
        local_prompt=prompt, cloud_prompt=prompt)
    degraded = set(degraded_notes)
    if cloud is None and prefer == "local":
        degraded.add("cloud-unavailable")
    if local is None:
        degraded.add("local-unavailable")

    # ---------- checkpoint 续传 ----------
    ck = ledger_mod.load_checkpoint(rdir)
    resume = ck.get("sourceHash") == source_hash and isinstance(ck.get("done"), list)
    checkpoint_results = {}
    if resume:
        for cid in ck.get("done") or []:
            rec = ledger_mod.load_chunk_result(rdir, cid)
            if rec and rec.get("hash") == next((c["hash"] for c in chunks if c["chunkId"] == cid), None):
                checkpoint_results[cid] = rec
        created_at = ck.get("createdAt") or created_at
    state = {
        "schemaVersion": 1, "runId": run_id, "source": src, "workId": work_id,
        "sourceHash": source_hash, "status": "running", "strategy": strategy,
        "chunkIds": [c["chunkId"] for c in chunks],
        "done": sorted(checkpoint_results.keys()), "createdAt": created_at,
    }
    ledger_mod.save_checkpoint(rdir, state)
    ck_lock = threading.Lock()
    ck_flush = {"pending": 0, "last": time.monotonic()}

    def _save_checkpoint_locked():
        """拷贝快照并原子落盘；调用方必须已持有 ck_lock（避免并发抢 .tmp.<pid>）。"""
        snapshot = dict(state)
        snapshot["done"] = list(state["done"])
        ledger_mod.save_checkpoint(rdir, snapshot)
        ck_flush["pending"] = 0
        ck_flush["last"] = time.monotonic()

    def _on_chunk_saved(chunk, rec):
        ledger_mod.save_chunk_result(rdir, chunk["chunkId"], rec)
        with ck_lock:
            if chunk["chunkId"] not in state["done"]:
                state["done"].append(chunk["chunkId"])
                ck_flush["pending"] += 1
            if (ck_flush["pending"] >= CHECKPOINT_FLUSH_EVERY
                    or (time.monotonic() - ck_flush["last"]) >= CHECKPOINT_FLUSH_INTERVAL_SEC):
                _save_checkpoint_locked()

    ledger = ledger_mod.Ledger(run_id, cache=cache, path=ledger_path)

    # ---------- 声纹并行流（与转写同时跑，共享同一份 PCM） ----------
    vp_cfg = strategy.get("voiceprint") or None
    vp_default = {"chunks": {}, "degraded": None, "threshold": None, "low": None,
                  "thresholdSource": None}
    vp_result = dict(vp_default)
    vp_thread = None
    vp_lock = threading.Lock()
    vp_box = {"done": False, "result": None, "error": None}
    if vp_cfg and vp_cfg.get("templates"):
        def _vp_work():
            r, err = None, None
            try:
                r = vp_stream_mod.run_voiceprint_stream(
                    pcm, chunks, vp_cfg.get("templates"), encoder=encoder,
                    threshold=vp_cfg.get("threshold"), low=vp_cfg.get("low"))
            except Exception as exc:  # noqa: BLE001
                err = "voiceprint-error: %s" % str(exc)[:140]
            with vp_lock:
                vp_box["result"] = r
                vp_box["error"] = err
                vp_box["done"] = True
        vp_thread = threading.Thread(target=_vp_work, daemon=True)
        vp_thread.start()

    # ---------- 调度 Model A ----------
    sch = scheduler_mod.Scheduler(
        local=local, cloud=cloud, ledger=ledger, budget=strategy["budget"],
        prompt=prompt, language=forced_lang, on_chunk_saved=_on_chunk_saved,
        prefer=prefer)
    sched = sch.run(chunks, checkpoint_results=checkpoint_results)
    if vp_thread is not None:
        vp_wait = _voiceprint_join_timeout(total_sec)
        vp_thread.join(timeout=vp_wait)
        with vp_lock:
            vp_done = bool(vp_box["done"])
            vp_snap = vp_box["result"] if vp_done else None
            vp_err = vp_box["error"] if vp_done else None
        if not vp_done:
            # 以结果箱 done 为准（不依赖 is_alive：避免 join 返回与检查之间线程刚结束的竞态）
            log("[agent] 声纹并行流等待超时（上限 %.0fs / 音频 %.0fs / 仍存活=%s），按降级跳过声纹归属"
                % (vp_wait, total_sec, vp_thread.is_alive()))
            vp_result = dict(vp_default, degraded="timeout")
            degraded.add("voiceprint:timeout")
        else:
            if vp_snap:
                vp_result.update(vp_snap)
            if vp_err:
                vp_result["degraded"] = vp_err
            if vp_result.get("degraded"):
                degraded.add("voiceprint:" + str(vp_result["degraded"]).split(":")[0])
    results = sched["results"]
    stats = sched["stats"]
    degraded.update(sched.get("degraded") or [])
    if sched["failed"]:
        degraded.add("chunks-failed:%d" % len(sched["failed"]))
    if not results:
        detail = "; ".join("%s: %s" % (k, v) for k, v in list(sched["failed"].items())[:3])
        raise RuntimeError("转录结果为空（%s）" % (detail or "所有分块被预筛跳过"))
    if sched["failed"] and len(results) == 0:
        raise RuntimeError("所有分块转录失败：%s" % list(sched["failed"].values())[0])

    vp_map = vp_result.get("chunks") or {}
    max_arb = int(strategy["budget"].get("maxArbitratePerChunk", 1))
    topology = strategy.get("topology") or "cascade"

    by_engine = {
        "local": {"chunks": 0, "seconds": 0.0, "latencyMs": 0, "cachedChunks": 0},
        "cloud": {"chunks": 0, "seconds": 0.0, "latencyMs": 0, "cachedChunks": 0},
        "modelB": {"calls": 0, "seconds": 0.0, "engine": getattr(model_b, "engine_fp", None)},
    }
    arbitrated_sec = 0.0
    spans_total, chunks_needing_b = 0, 0
    patch_counts = {"replace": 0, "drop": 0, "keep": 0, "skipped": 0}
    hotword_hits = 0
    chunk_outputs = []
    for ch in chunks:
        cid = ch["chunkId"]
        res = results.get(cid)
        if not res:
            continue
        c_lang = _chunk_lang(res, forced_lang)
        vp_entry = vp_map.get(cid)
        speakers = [vp_entry.get("speakerId")] if vp_entry else []
        track = tracks_mod.classify_chunk_track(
            ch, res.get("segments"), speaker_ids=speakers, lang=c_lang)
        spans = disagree_mod.detect_spans(
            res, lang=c_lang, track=track,
            chunk_duration_ms=int(float(ch.get("durationSec") or 0.0) * 1000))
        spans_total += len(spans["spans"])
        if spans["needs_b"]:
            chunks_needing_b += 1
        if spans["needs_b"] and model_b is not None and max_arb > 0:
            res_b = None
            try:
                res_b = model_b.transcribe_chunk(ch, prompt=prompt, language=forced_lang)
                by_engine["modelB"]["calls"] += 1
                by_engine["modelB"]["seconds"] += float(ch.get("durationSec") or 0.0)
                arbitrated_sec += float(ch.get("durationSec") or 0.0)
            except Exception as exc:  # noqa: BLE001 - B 失败不阻断主链
                degraded.add("modelB-failed")
                log("[agent] %s Model B 失败（保主引擎结果）：%s" % (cid, str(exc)[:120]))
            res = arbiter_mod.arbitrate_chunk(
                res, res_b, topology=topology, terms=hw.get("terms") or [],
                max_spans=max_arb, lang=c_lang, track=track,
                chunk_duration_ms=int(float(ch.get("durationSec") or 0.0) * 1000),
                engine_b=getattr(model_b, "engine_fp", None), spans=spans)
            results[cid] = res
            try:
                ledger_mod.save_chunk_result(rdir, cid, res)
            except Exception:  # noqa: BLE001
                pass
        elif spans["needs_b"] and model_b is None:
            degraded.add("modelB-unavailable")
        for p in res.get("patches") or []:
            act = p.get("action")
            if act in patch_counts:
                patch_counts[act] += 1
        rows = splitter_mod.split_segments(
            res.get("segments") or [], lang=c_lang, offset_ms=int(ch["startMs"]))
        for r in rows:
            nt, hits = hotwords_mod.apply_post_rules(r["text"], hw)
            if hits:
                r["text"] = nt
                hotword_hits += len(hits)
                r["flags"] = sorted(set(list(r.get("flags") or []) + ["hotword"]))
        tracks_mod.apply_chunk_attrs(rows, track, vp_entry)
        for r in rows:
            r["engine"] = res.get("engine") or "local"
            r["chunkId"] = cid
        chunk_outputs.append({"chunkId": cid, "index": ch["index"], "engine": res.get("engine"),
                              "track": track, "rows": rows})

    rows = tracks_mod.aggregate_chunks(chunk_outputs)
    if not rows:
        raise RuntimeError("转录结果为空：模型未产出任何文本（可检查音频是否有语音）")
    for r in rows:
        contracts.validate_subtitle_row(r)

    # ---------- 产物落盘 ----------
    jsonl_path = os.path.join(rdir, "subtitle.agent.jsonl")
    contracts.write_jsonl_atomic(jsonl_path, rows)
    _write_subtitle(rows, out_path)

    for rec in results.values():
        eng = rec.get("engine")
        if eng in ("local", "cloud"):
            by_engine[eng]["chunks"] += 1
            if rec.get("fromCache"):
                by_engine[eng]["cachedChunks"] += 1
                by_engine[eng]["seconds"] += 0.0
            else:
                by_engine[eng]["seconds"] += float(
                    next((c.get("durationSec") or 0.0 for c in chunks if c["chunkId"] == rec["chunkId"]), 0.0))
            by_engine[eng]["latencyMs"] += int(rec.get("latencyMs") or 0)

    overall_lang = _overall_language(rows, forced_lang)
    speech_chunks = sum(1 for c in chunks if prefilter_mod.should_transcribe(c["prefilter"]))
    totals = {
        "chunks": int(speech_chunks),
        "cloudChunks": int(stats.get("cloudChunks") or 0),
        "localChunks": int(stats.get("localChunks") or 0),
        "cachedChunks": int(stats.get("cachedChunks") or 0),
        "skippedChunks": int(stats.get("skippedChunks") or 0),
        "cloudRatio": float(stats.get("cloudRatio") or 0.0),
        "billableSeconds": float(stats.get("billableSeconds") or 0.0),
        "arbitratedSeconds": round(arbitrated_sec, 2),
        "degraded": len(degraded),
    }
    bill = {
        "schemaVersion": contracts.SCHEMA_VERSION,
        "runId": run_id,
        "totals": totals,
        "byEngine": by_engine,
        "byNode": {
            "2": {"chunks": len(chunks), "seconds": round(total_sec, 2)},
            "3": {k: sum(1 for c in chunks if c["prefilter"]["kind"] == k)
                  for k in prefilter_mod.KINDS},
            "5": {"languages": dict(collections.Counter(r.get("lang") or "unknown" for r in rows))},
            "6": {"terms": len(hw.get("terms") or []), "promptInjected": bool(hw_prompt),
                  "postHits": hotword_hits},
            "8": {"spans": spans_total, "chunksNeedingB": chunks_needing_b},
            "10": {"arbitratedSeconds": round(arbitrated_sec, 2), **patch_counts},
            "13": {"enabled": bool(vp_cfg), "templates": len(vp_cfg.get("templates") or []) if vp_cfg else 0,
                   "degraded": vp_result.get("degraded"),
                   "threshold": vp_result.get("threshold"), "low": vp_result.get("low"),
                   "thresholdSource": vp_result.get("thresholdSource")},
            "15": tracks_mod.track_summary(rows),
            "19": {"rows": len(rows), "jsonl": jsonl_path},
        },
    }
    bill_path = os.path.join(rdir, "bill.json")
    contracts.write_json_atomic(bill_path, bill)

    manifest = {
        "schemaVersion": contracts.SCHEMA_VERSION,
        "runId": run_id, "source": src, "workId": work_id, "sourceHash": source_hash,
        "status": "done" if not sched["failed"] else "partial",
        "strategy": strategy, "degraded": sorted(degraded),
        "chunks": len(chunks), "rows": len(rows), "durationSec": round(total_sec, 2),
        "language": overall_lang,
        "files": {"jsonl": jsonl_path, "bill": bill_path, "srt": out_path},
        "createdAt": created_at, "updatedAt": contracts.utc_now(),
    }
    result_path = os.path.join(rdir, "result.json")
    contracts.write_json_atomic(result_path, manifest)

    state["status"] = manifest["status"]
    state["rows"] = len(rows)
    with ck_lock:
        _save_checkpoint_locked()

    elapsed = time.monotonic() - t_start
    log("[agent] 完成：%d 行 / %d 块（%.1fs），降级=%s" % (
        len(rows), len(chunks), elapsed, ",".join(sorted(degraded)) or "无"))
    return {
        "ok": True, "source": src, "output": out_path, "language": overall_lang,
        "runId": run_id, "jsonl": jsonl_path, "bill": bill_path, "result": result_path,
        "degraded": sorted(degraded), "rows": len(rows), "count": len(rows),
        "elapsedSec": round(elapsed, 2),
    }