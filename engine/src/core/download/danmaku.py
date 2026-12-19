# -*- coding: utf-8 -*-
# @version 4.26.0
"""弹幕 JSON（YouTube 直播聊天回放）拉取（core/download 内部模块）。

与字幕同口径：视频下载成功后按需补拉，失败 / 无弹幕不阻断视频。
关键约束：
- 只拉 ``live_chat`` 轨（``--sub-langs live_chat``），不碰字幕轨；
- 优先复用本次提取的 info json（``--load-info-json``），避免二次提取撞风控；
- 落盘命名统一 ``<视频名>_弹幕.live_chat.json``（与 ``<视频名>_<语言>.srt`` 对齐）；
- 以「目录里新增 ``*.live_chat.json``」判定成功：yt-dlp 对没有聊天回放的视频
  退出码仍是 0，只看 rc 会误判为已下载。
"""
from __future__ import annotations

import os
from collections.abc import Callable

from core.download.subtitles import video_stem
from core.download.util import format_size
from core.download.ytdlp_util import output_template, ytdlp_cookie_args

#: 弹幕 JSON 固定后缀（YouTube live_chat 字幕轨的落盘扩展名）。
DANMAKU_SUFFIX = ".live_chat.json"
#: yt-dlp 的直播聊天字幕轨语言码。
DANMAKU_LANG = "live_chat"
#: 落盘文件名里「视频名」与后缀之间的标记。
DANMAKU_TAG = "_弹幕"


def _log(log, message: str, level: str = "dim") -> None:
    if log:
        try:
            log(message, level)
        except Exception:
            pass


def danmaku_snapshot(folder: str, before=None):
    """目录里 ``*.live_chat.json`` 的 {路径: (mtime_ns, 大小)} 快照；有 before 时返回新增/改写项。"""
    now = {}
    try:
        names = os.listdir(folder)
    except OSError:
        return {} if before is None else []
    for name in names:
        if not name.lower().endswith(DANMAKU_SUFFIX):
            continue
        path = os.path.join(folder, name)
        try:
            st = os.stat(path)
        except OSError:
            continue
        now[path] = (st.st_mtime_ns, st.st_size)
    if before is None:
        return now
    return sorted(p for p, sig in now.items() if before.get(p) != sig)


def rename_downloaded_danmaku(folder: str, paths, title: str = "") -> list[str]:
    """把本轮落盘的 ``*.live_chat.json`` 收口成 ``<视频名>_弹幕.live_chat.json``。

    目标已存在时不覆盖（保留原名，避免吞掉用户已有产物），与字幕改名同口径。
    """
    stem = video_stem(folder, title)
    out = []
    for path in paths:
        target = os.path.join(folder, "%s%s%s" % (stem, DANMAKU_TAG, DANMAKU_SUFFIX))
        if os.path.normcase(os.path.abspath(path)) == os.path.normcase(os.path.abspath(target)):
            out.append(path)
            continue
        if os.path.exists(target):
            out.append(path)
            continue
        try:
            os.replace(path, target)
            out.append(target)
        except OSError:
            out.append(path)
    return out


def fetch_danmaku(
    *,
    ytdlp: str,
    url: str,
    folder: str,
    info_json_path: str = "",
    title: str = "",
    proxy_args=(),
    run_once: Callable,
    run_retry: Callable,
    log=None,
    cancel=None,
) -> list[str]:
    """下载直播聊天弹幕 JSON；失败 / 无弹幕不抛异常，返回本轮新增的 .live_chat.json 路径。"""
    if cancel is not None and cancel.is_set():
        return []
    proxy_args = tuple(proxy_args or ())
    cookie_args = tuple(ytdlp_cookie_args(log=lambda m: _log(log, m)) or ())
    base_opts = ["--skip-download", "--newline", "--no-playlist",
                 "--ignore-no-formats-error",
                 "--socket-timeout", "15", "--retries", "3",
                 "--write-subs", "--sub-langs", DANMAKU_LANG,
                 "--sub-format", "json3/srv3/best", "--no-part",
                 *proxy_args, *cookie_args, "-o", output_template(folder)]
    before = danmaku_snapshot(folder)

    def _fresh():
        return danmaku_snapshot(folder, before)

    ok = False
    if info_json_path and os.path.isfile(info_json_path):
        _log(log, "[弹幕] 拉取直播聊天回放（live_chat）…")
        rc, _lines = run_once([ytdlp, "--load-info-json", info_json_path, *base_opts])
        if rc == 0 and _fresh():
            ok = True
        elif cancel is not None and cancel.is_set():
            return []
    if not ok and (cancel is None or not cancel.is_set()):
        rc, _lines = run_once([ytdlp, *base_opts, url])
        if rc == 0 and _fresh():
            ok = True
        elif cancel is not None and cancel.is_set():
            return []
        elif not _fresh():
            rc, _lines = run_retry([ytdlp, *base_opts, url])
            ok = bool(_fresh())

    fresh = _fresh()
    if not fresh:
        _log(log, "[弹幕] 该视频没有直播聊天回放，未下载弹幕 JSON", "dim")
        return []
    fresh = rename_downloaded_danmaku(folder, fresh, title)
    for path in fresh:
        try:
            size = format_size(os.path.getsize(path))
        except OSError:
            size = ""
        _log(log, "[弹幕] 已下载弹幕 JSON：%s（%s）" % (os.path.basename(path), size), "ok")
    return fresh


__all__ = [
    "DANMAKU_SUFFIX", "DANMAKU_LANG",
    "danmaku_snapshot", "rename_downloaded_danmaku", "fetch_danmaku",
]