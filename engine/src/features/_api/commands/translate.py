# -*- coding: utf-8 -*-
"""translate 命令编排（原 features/translate/cli.py cmd_translate，行为不变）。

新增能力（v4.26.1）：
- 请求级 RPM 节流：``RequestPacer`` 注入翻译器，Bing / Google / DeepLx / DeepL
  的每次实际 HTTP 请求（含 Google 拆组与逐条回退）都按 ``60000/rpm`` ms 严格间隔；
- 分块重试：chunk 失败（429/5xx/超时/连接错误，或仍有译文为 ERROR）按共享
  退避函数等待后仅重试仍失败的条目，次数上限 ``maxRetries``（默认 2，0 关闭）。
  已成功译文不重复请求/覆盖；最终仍失败的条目不伪装成功。
"""
from __future__ import annotations

import os
import random
import time

from core.shared.request_pacer import RequestPacer
from core.shared.retry_backoff import retry_delay_seconds
from features._api.errors import fail
from features._api.runtime import _agent_out_dir


def _clamp_int(value, default, minimum, maximum):
    try:
        if isinstance(value, bool) or value is None:
            return default
        num = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, num))


def _needs_translation(item):
    zh = (getattr(item, "translated_text", "") or "").strip()
    return not zh or zh == "ERROR"


def _mark_items_error(items):
    for item in items:
        try:
            item.translated_text = "ERROR"
        except Exception:  # noqa: BLE001
            pass


def _is_retryable_failure(exc):
    """异常是否可重试；``exc is None`` 表示执行器未抛异常但译文仍为 ERROR。"""
    if exc is None:
        return True
    status = getattr(exc, "status_code", None)
    if status is None:
        status = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status, int):
        return status == 429 or 500 <= status <= 599
    try:
        import requests  # noqa: PLC0415
        if isinstance(exc, (requests.exceptions.Timeout,
                            requests.exceptions.ConnectionError)):
            return True
    except Exception:  # noqa: BLE001
        pass
    name = type(exc).__name__.lower()
    if "timeout" in name or "connection" in name:
        return True
    text = str(exc).lower()
    return any(key in text for key in (
        "429", "rate limit", "too many requests", "限流", "timeout",
        "timed out", "超时", "connection", "econn", "network", "http 5",
    ))


def translate_chunk_with_retry(translator, chunk, max_retries, log,
                               sleep_fn=None, rand_fn=None):
    """翻译一个 chunk；失败可重试时只重试仍失败的条目。返回是否全部成功。"""
    sleep = sleep_fn or time.sleep
    rand = rand_fn or random.random
    retries = 0
    while True:
        pending = [item for item in chunk if _needs_translation(item)]
        if not pending:
            return True
        exc = None
        try:
            runner = getattr(translator, "_translate_chunk", None)
            if callable(runner):
                runner(pending)
            else:
                translator.translate(pending)
        except Exception as e:  # noqa: BLE001
            exc = e
            _mark_items_error(pending)
        still_bad = [item for item in pending if _needs_translation(item)]
        if not still_bad:
            return True
        if not _is_retryable_failure(exc):
            return False
        if retries >= max_retries:
            return False
        retries += 1
        delay = retry_delay_seconds(retries, exc, rand_fn=rand)
        log("[重试] 第 %d/%d 次，%.2fs 后重试（剩余 %d 条失败）"
            % (retries, max_retries, delay, len(still_bad)))
        sleep(delay)


def run(params: dict, log, *, translator=None, rpm=None, max_retries=None,
        sleep_fn=None, rand_fn=None) -> dict:
    # 翻译两补丁（路由钉死 + 去 AI）：CLI 路径不经 GUI 预热，这里显式装一次
    # （幂等；2026-10-20 起不再在 prepare_runtime_env 里装）。
    try:
        from core.translate.route_patch import ensure_translate_patches
        ensure_translate_patches()
    except Exception:  # noqa: BLE001
        pass
    from engine_asr_data import ASRData      # noqa: PLC0415
    from features.translate.engine_translate import make_translator  # noqa: PLC0415
    src = os.path.abspath(params.get("file", ""))
    if not os.path.isfile(src):
        return fail("文件不存在：%s" % src, code="not-found")
    try:
        data = ASRData.from_subtitle_file(src)
    except Exception as e:  # noqa: BLE001
        return fail("字幕解析失败：%s" % e, code="parse-error")
    segs = list(getattr(data, "segments", []) or [])
    if not segs:
        return fail("字幕没有任何 cue", code="parse-error")

    target = _lang_label(params.get("to", "zh-Hans"))
    if target is None:
        return fail("无法识别的目标语言：%r" % params.get("to"),
                    code="invalid-request")
    raw_engine = str(params.get("engine", "bing") or "bing").strip()
    engine_name = {"微软翻译": "bing", "谷歌翻译": "google",
                   "DeepLx 翻译": "deeplx", "DeepL 翻译": "deepl",
                   "DeepL": "deepl"}.get(raw_engine, raw_engine.lower())
    if engine_name == "deepl" and not str(params.get("api_key") or ""):
        return fail("DeepL 缺少草稿密钥（只允许经 stdin 的 secret.deeplKey）",
                    code="secret-missing")
    threads = max(1, _clamp_int(params.get("threads", 4), 4, 1, 16))
    batch = max(1, _clamp_int(params.get("batch", 20), 20, 1, 100))
    rate = _clamp_int(rpm if rpm is not None else params.get("rpm", 60),
                      60, 1, 600)
    retries = _clamp_int(
        max_retries if max_retries is not None
        else params.get("maxRetries", params.get("max_retries", 2)),
        2, 0, 5)
    if translator is None:
        try:
            translator = make_translator(
                engine_name, thread_num=threads, batch_num=batch,
                target_language=target,
                endpoint=params.get("deeplx_endpoint") or None,
                api_key=params.get("api_key") or None,
                deepl_pro=bool(params.get("deepl_pro", False)),
                pacer=RequestPacer(rate))
        except KeyError as e:
            return fail(str(e), code="engine-unavailable")
    if params.get("probe", True):
        ok, why = translator.probe()
        if not ok:
            return fail("翻译端点不可用（%s）：%s" % (engine_name, why),
                        code="engine-error")

    out_dir = os.path.abspath(params["out"]) if params.get("out") else _agent_out_dir()
    out_path = out_dir if out_dir.lower().endswith((".srt", ".ass", ".vtt", ".json", ".txt")) else \
        os.path.join(out_dir, os.path.splitext(os.path.basename(src))[0] + ".zh.srt")
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)

    # 引擎 chunk 协议是 SubtitleProcessData(original_text/translated_text)，
    # 而 ASRData 段的原文字段叫 text——包一层适配，译后回写 seg.translated_text，
    # save() 按 ORIGINAL_ON_TOP（原文在上、译文在下）出双语字幕。
    from videocaptioner.core.entities import SubtitleProcessData  # noqa: PLC0415
    items = [SubtitleProcessData(index=i, original_text=(s.text or ""))
             for i, s in enumerate(segs)]

    from concurrent.futures import ThreadPoolExecutor, as_completed  # noqa: PLC0415
    chunks = [items[i:i + batch] for i in range(0, len(items), batch)]
    log("[信息] %d 条 cue → %d 块（%s → %s，%d 线程，rpm=%d，maxRetries=%d）"
        % (len(segs), len(chunks), engine_name, target, threads, rate, retries))
    failed = 0
    total_retries = 0
    with ThreadPoolExecutor(max_workers=threads) as pool:
        futs = {
            pool.submit(translate_chunk_with_retry, translator, c, retries,
                        log, sleep_fn=sleep_fn, rand_fn=rand_fn): c
            for c in chunks
        }
        for i, fut in enumerate(as_completed(futs), 1):
            try:
                ok = bool(fut.result())
            except Exception:  # noqa: BLE001
                ok = False
            if not ok:
                failed += 1
            log("[%d/%d] 块完成" % (i, len(chunks)))
    segments = []
    n_bad = 0
    for i, (seg, item) in enumerate(zip(segs, items), 1):
        zh = (item.translated_text or "").strip()
        translated = None
        if zh and zh != "ERROR":
            seg.translated_text = zh
            translated = zh
        else:
            n_bad += 1                     # 失败条目不写译文（保留纯原文）
            # 源文件若已是双语，旧译文不能被当作本轮结果回落进产物。
            try:
                seg.translated_text = ""
            except Exception:  # noqa: BLE001
                pass
        segments.append({
            "no": i,
            "startMs": int(getattr(seg, "start_time", 0) or 0),
            "endMs": int(getattr(seg, "end_time", 0) or 0),
            "source": seg.text or "",
            "translated": translated,
        })
    try:
        data.save(out_path)
    except Exception as e:  # noqa: BLE001
        return fail("字幕写出失败：%s" % e, code="engine-error")
    return {"ok": n_bad == 0, "source": src,
            "output": out_path, "target": target,
            "engine": engine_name,
            "n_cues": len(segs),
            "n_failed_chunks": failed,
            "n_failed_lines": n_bad,
            "total": len(segs), "errors": n_bad, "failedChunks": failed,
            "segments": segments}


def _lang_label(v: str):
    """目标语言三套口径都收：引擎标签（中文/英语…）、翻译器标签（简体中文…）、
    ISO 码（zh-Hans/zh/en/ja…）。无法识别返回 None（由调用方报错）。"""
    from engine_entities import LANGUAGES  # noqa: PLC0415
    v = (v or "").strip()
    if not v:
        return "简体中文"
    if v in LANGUAGES or v in LANGUAGES.values():
        return v
    try:
        import features.translate.engine_translate as et  # noqa: PLC0415
        probes = getattr(et, "TRANSLATOR_PROBES", {}) or {}
    except Exception:  # noqa: BLE001
        probes = {}
    for cls in probes.values():
        lm = getattr(cls, "lang_map", {}) or {}
        if v in lm or v in lm.values():
            return v
    #: ISO 简码 → 翻译器标签（端点代码由翻译器自己的 lang_map 解析）
    iso = {"zh": "简体中文", "zh-cn": "简体中文", "zh-hans": "简体中文",
           "zh-tw": "繁体中文", "zh-hant": "繁体中文", "zt": "繁体中文",
           "en": "英语", "ja": "日本語", "jp": "日本語", "ko": "韩语", "kr": "韩语",
           "yue": "粤语", "fr": "法语", "de": "德语", "es": "西班牙语",
           "ru": "俄语", "pt": "葡萄牙语", "tr": "土耳其语"}
    return iso.get(v.lower())