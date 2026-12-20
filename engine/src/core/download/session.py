# -*- coding: utf-8 -*-

"""统一下载会话装配（下载页 download-run 与流水线链接任务的单源）。

2026-12-08 下载链路修复：此前流水线适配器手工拼 JobHooks/DownloadJob，
漏了 cancel/register、代理节点锁（lock_proxy）、原语言字幕策略与探测结果
注入，造成「下载页能下、流水线干等/失败」。现把装配收敛到本函数，两侧同调，
parity 由 tests/test_download_session.py 锁定。

依赖规则：本模块属 core/download，只依赖 shared 与 download 域内模块；
detect_language / normalize_srt 由调用方注入（编排层组装，见 core/__init__.py）。
"""
from __future__ import annotations

import json

from core.download.job import DownloadJob, JobHooks, StreamingRunner
from core.download.subtitles import original_sub_lang
from core.download.util import make_cover_1280x720, write_info_txt
from core.download.ytdlp_util import fetch_info_json


def build_download_session(
    url, *,
    folder="", dest_root="",
    raw_info="", meta=None,
    format_id="", max_height=0, quality_label="",
    with_subs=False, sub_langs=None,
    with_danmaku=False,
    cancel=None, pause=None, register=None,
    log=None, progress=None, progress_meta=None,
    on_ready=None,
    detect_language=None, normalize_srt=None,
    lock_proxy=True, require_video=True,
    ytdlp="", ffmpeg="", proxy_args=None, prefer_hls=None,
    runner=None,
):
    """返回 (DownloadJob, JobHooks)，与下载页 download-run 完全同口径。

    · sub_langs=None → 原语言策略（original_sub_lang(meta)，只拉单语）；
      显式传字符串则原样使用。
    · cancel/register 全链贯通：提取、下载 runner、封面生成皆可取消/登记。
    · lock_proxy 默认 True：直链绑定签发时出口 IP，中途换节点必 403。
    · raw_info/meta 命中时下载阶段零二次提取（--load-info-json 复用）。
    · log 签名 (message, level="dim")；progress(pct)；on_ready(folder, title, meta)。
    """
    if meta is None and raw_info:
        try:
            meta = json.loads(raw_info) or {}
        except ValueError:
            meta = {}
    meta = meta if isinstance(meta, dict) else {}

    def _log(message, level="dim"):
        if log is not None:
            try:
                log(message, level)
            except Exception:  # noqa: BLE001
                pass

    def _progress(pct):
        if progress is not None:
            try:
                progress(float(pct))
            except Exception:  # noqa: BLE001
                pass

    def _progress_meta(info):
        if progress_meta is not None:
            try:
                progress_meta(dict(info))
            except Exception:  # noqa: BLE001
                pass

    def _extract(ytdlp_, url_):
        return fetch_info_json(ytdlp_, url_, log=lambda m: _log(m),
                               cancel=cancel, register=register)

    hooks = JobHooks(
        run=runner if runner is not None else StreamingRunner(
            lambda line: _log(str(line)), cancel=cancel, pause=pause,
            on_progress=_progress, on_progress_meta=progress_meta and _progress_meta),
        cancel=cancel,
        pause=pause,
        log=_log,
        progress=_progress,
        register=register if register is not None else (lambda _p: None),
        extract=_extract,
        detect_language=detect_language,
        make_cover=lambda ff, fld: make_cover_1280x720(
            ff, fld, cancel=cancel, register=register),
        write_info=write_info_txt,
        normalize_srt=normalize_srt,
        on_ready=on_ready,
    )
    spec = DownloadJob(
        url=url, folder=folder, dest_root=dest_root,
        meta=meta, raw_info=raw_info,
        format_id=format_id, max_height=int(max_height or 0),
        quality_label=quality_label,
        with_subs=bool(with_subs),
        sub_langs=(original_sub_lang(meta) if sub_langs is None else sub_langs),
        with_danmaku=bool(with_danmaku),
        ytdlp=ytdlp, ffmpeg=ffmpeg, proxy_args=proxy_args,
        prefer_hls=prefer_hls,
        lock_proxy=bool(lock_proxy), require_video=bool(require_video),
    )
    return spec, hooks


__all__ = ["build_download_session"]