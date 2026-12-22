# -*- coding: utf-8 -*-
"""字幕拉取/补拉/归一化（core/download 内部模块）。

关键约束：
- 只拉调用方指定的语言（媒体服务传视频原语言），不默认多语言；
- 落盘命名统一 `<视频名>_<语言>.srt`（如 `xxx_ja.srt`），不再用
  `字幕.ja.srt` / `xxx.ja.srt` 这类点号或通用名；
- YouTube timedtext 429 时先退避换 client，再走只读镜像兜底；
- 镜像兜底必须优先选 **原始音轨字幕**，不能选 `tlang=xx` 的机器翻译轨。
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections.abc import Callable

from core.download.urls import ytdlp_sub_langs
from core.download.ytdlp_util import output_template, ytdlp_cookie_args

DEFAULT_SUB_LANGS = "en,zh,ja,zh-Hans,zh-Hant,ko,es,fr,de"
_FAILURE_MARKER = "_字幕获取失败.txt"
_SUB_RETRY_SLEEPS = (5, 15, 30)
_SUB_RETRY_CLIENTS = ("android", "ios")
_BAD_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|]')
_SUB_LANG_TAIL = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$")
_VIDEO_EXTS = (".mp4", ".mkv", ".webm")


def subtitle_file_stem(title: str, folder: str) -> str:
    """字幕文件名的「视频名」：优先标题，缺省用文件夹名；清掉 Windows 非法字符。

    文件夹名本身已经是 sanitize 过的标题（下载时创建），标题缺失时用它兜底
    能保证「视频名_语言」里的视频名与用户看到的文件夹一致。
    """
    stem = str(title or "").strip() or os.path.basename(os.path.abspath(folder))
    stem = _BAD_FILENAME_CHARS.sub("_", stem)
    stem = re.sub(r"\s+", " ", stem).strip().rstrip(". ")
    return (stem or "video")[:150]


def video_stem(folder: str, title: str = "") -> str:
    """「视频名」：优先目录里最大的视频文件 stem，其次标题 / 文件夹名。

    下载阶段字幕总在视频之后落盘，目录里必有成品视频；用它当字幕前缀，
    用户看到的「视频名」和视频文件名严格一致。
    """
    best = None
    try:
        for name in os.listdir(folder):
            path = os.path.join(folder, name)
            if not name.lower().endswith(_VIDEO_EXTS) or not os.path.isfile(path):
                continue
            try:
                size = os.path.getsize(path)
            except OSError:
                continue
            if best is None or size > best[0]:
                best = (size, name)
    except OSError:
        pass
    if best:
        return os.path.splitext(best[1])[0]
    return subtitle_file_stem(title, folder)


def subtitle_lang_of(path: str, stem: str = "") -> str:
    """从字幕路径推断语言码：`标题.ja.srt` / `字幕.ko.srt` / `标题_ja.srt`。

    双语/多段产物（`标题.ja.zh.srt`）倒数第二段也是语言码，直接返回空串，
    避免把翻译稿误当原始字幕改名。
    """
    base = os.path.splitext(os.path.basename(path))[0]
    if stem and base.startswith(stem + "_"):
        tail = base[len(stem) + 1:]
        if _SUB_LANG_TAIL.match(tail):
            return tail
        if "." in tail:
            return ""
    if base.startswith("字幕."):
        tail = base[len("字幕."):]
        if _SUB_LANG_TAIL.match(tail):
            return tail
    if "." in base:
        head, tail = base.rsplit(".", 1)
        if not _SUB_LANG_TAIL.match(tail):
            return ""
        prev = head.rsplit(".", 1)[-1] if "." in head else ""
        if prev and _SUB_LANG_TAIL.match(prev):
            return ""
        return tail
    return ""


def rename_downloaded_subtitles(folder: str, paths, title: str = "") -> list[str]:
    """把本轮下载的 `.srt` 统一成 `<视频名>_<语言>.srt`，返回改完的路径列表。

    yt-dlp 字幕默认是 `<模板名>.<语言>.srt`（如 `标题.ja.srt`），镜像兜底
    旧版是 `字幕.<语言>.srt`；这里统一收口成点号换下划线。目标已存在时
    不覆盖：保留原名，避免吞掉用户已有产物。
    """
    stem = video_stem(folder, title)
    out = []
    for path in paths:
        lang = subtitle_lang_of(path, stem)
        if not lang:
            out.append(path)
            continue
        target = os.path.join(folder, "%s_%s.srt" % (stem, lang))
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


def srt_snapshot(folder: str, before=None):
    """目录里 .srt 的 {路径: (mtime_ns, 大小)} 快照；before 非空时返回新增/改写项。"""
    now = {}
    try:
        names = os.listdir(folder)
    except OSError:
        return {} if before is None else []
    for name in names:
        if not name.lower().endswith(".srt"):
            continue
        path = os.path.join(folder, name)
        try:
            st = os.stat(path)
        except OSError:
            continue
        # 0 字节 .srt 是 yt-dlp 失败时留下的空壳（转换/限流），不算字幕：
        # 统计成「已下载」会让流水线误判已有字幕，跳过转录后整条字幕链空转。
        if st.st_size <= 0:
            continue
        now[path] = (st.st_mtime_ns, st.st_size)
    if before is None:
        return now
    return sorted(p for p, sig in now.items() if before.get(p) != sig)


def _drop_zero_byte_srts(folder: str) -> int:
    """清掉目录里的 0 字节 .srt 空壳（yt-dlp 转换/限流失败时留下）。"""
    removed = 0
    try:
        names = os.listdir(folder)
    except OSError:
        return 0
    for name in names:
        if not name.lower().endswith(".srt"):
            continue
        path = os.path.join(folder, name)
        try:
            if os.path.isfile(path) and os.path.getsize(path) == 0:
                os.remove(path)
                removed += 1
        except OSError:
            continue
    return removed


def _log(log, message: str, level: str = "dim") -> None:
    if log:
        try:
            log(message, level)
        except Exception:
            pass


def _is_rate_limited(lines) -> bool:
    text = "\n".join(str(x) for x in (lines or []))
    return "429" in text or "Too Many Requests" in text


def _no_requested_subs(lines) -> bool:
    """yt-dlp 对「没有请求语言的字幕轨」只打一行 info，退出码仍是 0。"""
    text = "\n".join(str(x) for x in (lines or [])).lower()
    return "no subtitles for the requested language" in text


def _clear_failure_marker(folder: str) -> None:
    try:
        os.remove(os.path.join(folder, _FAILURE_MARKER))
    except OSError:
        pass


def _write_failure_marker(folder: str, reason: str, hint: str = "") -> None:
    try:
        with open(os.path.join(folder, _FAILURE_MARKER), "w", encoding="utf-8") as fh:
            fh.write("字幕获取失败：%s\n" % reason)
            fh.write((hint or "视频、封面、信息文件不受影响；可更换代理节点或稍后重试。")
                     + "\n")
    except OSError:
        pass


def _proxy_url(proxy_args) -> str:
    args = tuple(proxy_args or ())
    for i, item in enumerate(args):
        if item == "--proxy" and i + 1 < len(args):
            return str(args[i + 1])
        if str(item).startswith("--proxy="):
            return str(item).split("=", 1)[1]
    return ""


def _jina_get(url: str, proxy_args, timeout=90) -> str:
    proxy = _proxy_url(proxy_args)
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(
        "https://r.jina.ai/" + url,
        headers={"User-Agent": "Mozilla/5.0", "X-Return-Format": "text"},
    )
    raw = opener.open(req, timeout=timeout).read().decode("utf-8-sig", "replace")
    # 某些 Jina 节点即使指定 text 也会加 Reader 头；切掉，避免把标题写进 SRT。
    if raw.lstrip().startswith("Title:") and "Markdown Content:" in raw:
        raw = raw.split("Markdown Content:", 1)[1].lstrip()
    return raw


def _vtt_to_srt(raw: str, path: str) -> bool:
    """极简 VTT → SRT：只处理时间轴行和文本，保留每段内容。"""
    try:
        lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        blocks = []
        current = []
        for line in lines:
            if line.strip() == "":
                if current:
                    blocks.append(current)
                    current = []
            elif line.strip() != "WEBVTT":
                current.append(line)
        if current:
            blocks.append(current)
        out = []
        index = 1
        for block in blocks:
            body = [ln for ln in block if "-->" not in ln and not re.fullmatch(r"\d+", ln.strip())]
            tl = next((ln for ln in block if "-->" in ln), "")
            if not tl or not body:
                continue
            tl = tl.replace(".", ",", 1) if "," not in tl.split("-->")[0] else tl
            out.append("%d\n%s\n%s\n" % (index, tl.strip(), "\n".join(body).strip()))
            index += 1
        if not out:
            return False
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(out))
        return True
    except Exception:
        return False


def _ttml_to_srt(raw: str, path: str) -> bool:
    """TTML → SRT（只在没有官方 srt/vtt 时兜底）。"""
    try:
        root = ET.fromstring(raw.encode("utf-8"))
    except Exception:
        return False
    ns = {"tt": "http://www.w3.org/ns/ttml"}
    cues = []
    for p in root.findall(".//tt:p", ns):
        begin = p.get("begin") or ""
        end = p.get("end") or ""
        if not begin or not end:
            continue
        text = "".join(p.itertext()).strip()
        if not text:
            continue

        def _ms(value):
            m = re.match(r"(?:(\d+):)?(\d+):([\d.]+)$", value.strip())
            if not m:
                return None
            h = int(m.group(1) or 0)
            return int((h * 3600 + int(m.group(2)) * 60 + float(m.group(3))) * 1000)

        start, stop = _ms(begin), _ms(end)
        if start is None or stop is None or stop <= start:
            continue
        cues.append((start, stop, text))
    if not cues:
        return False

    def fmt(ms):
        h, rem = divmod(int(ms), 3600_000)
        m, rem = divmod(rem, 60_000)
        s, ms = divmod(rem, 1000)
        return "%02d:%02d:%02d,%03d" % (h, m, s, ms)

    with open(path, "w", encoding="utf-8") as fh:
        for i, (start, stop, text) in enumerate(cues, 1):
            fh.write("%d\n%s --> %s\n%s\n\n" % (i, fmt(start), fmt(stop), text))
    return True


def _caption_key(url: str) -> dict:
    try:
        query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        return {k: (v[0] if v else "") for k, v in query.items()}
    except Exception:
        return {}


def _rank_caption(url: str, lang: str, uploaded: bool) -> tuple:
    """越小越优先：原始音轨 > 上传字幕 > 翻译轨；srt > vtt > json3 > ttml。"""
    q = _caption_key(url)
    same_lang = q.get("lang", "") == lang
    has_tlang = bool(q.get("tlang"))
    original = same_lang and not has_tlang
    translated = q.get("tlang") == lang and not same_lang
    if uploaded and original:
        group = 0
    elif original:
        group = 1
    elif translated:
        group = 3
    else:
        group = 2
    fmt = q.get("fmt", "")
    fmt_rank = {"srt": 0, "vtt": 1, "json3": 2, "ttml": 3}.get(fmt, 4)
    return (group, fmt_rank)


def _pick_captions(meta: dict, lang: str) -> list[dict]:
    """从 yt-dlp 的 subtitles / automatic_captions 中选原始语言候选。"""
    uploaded = [u for u in (meta.get("subtitles", {}).get(lang) or []) if isinstance(u, dict)]
    auto = [u for u in (meta.get("automatic_captions", {}).get(lang) or []) if isinstance(u, dict)]
    merged = uploaded + auto
    valid = [u for u in merged if u.get("url")]
    # 先按是否原始轨/格式排序；同组保留全部格式供逐个尝试。
    valid.sort(key=lambda u: _rank_caption(str(u.get("url")), lang, u in uploaded))
    return valid


def _drop_empty_cues(path: str) -> int:
    """删掉没有正文的 SRT 块并重排序号；返回删除条数。"""
    try:
        raw = open(path, "rb").read()
        text = raw.decode("utf-8-sig", "replace").replace("\r\n", "\n").replace("\r", "\n")
        blocks = [b for b in re.split(r"\n\s*\n", text.strip()) if b.strip()]
        kept = []
        dropped = 0
        for block in blocks:
            lines = block.split("\n")
            tl = next((ln for ln in lines if "-->" in ln), "")
            body = [ln for ln in lines
                    if ln.strip() and not ln.strip().isdigit() and "-->" not in ln]
            if not tl or not body:
                dropped += 1
                continue
            kept.append((tl.strip(), "\n".join(body).strip()))
        if not dropped:
            return 0
        with open(path, "w", encoding="utf-8") as fh:
            for i, (tl, body) in enumerate(kept, 1):
                fh.write("%d\n%s\n%s\n\n" % (i, tl, body))
        return dropped
    except Exception:
        return 0


def _jina_fallback(*, ytdlp: str, url: str, folder: str, langs: str,
                   title: str = "", proxy_args, cookie_args, run_once, log, cancel,
                   normalize=None, status=None, info_meta=None) -> list[str]:
    """429 后走只读镜像；只取原始音轨，绝不优先机器翻译轨。

    info_meta：本次下载已提取的 info dict。429 只发生在 timedtext 下载
    环节，字幕地址本身已在 info 里——直接复用，免再次提取撞 bot 验证
    （2026-12-09：重提实测触发 Sign in to confirm，兜底整条被废）。
    """
    if "youtube.com" not in url and "youtu.be" not in url:
        return []
    if cancel is not None and cancel.is_set():
        return []
    meta = None
    if isinstance(info_meta, dict) and (info_meta.get("automatic_captions")
                                        or info_meta.get("subtitles")):
        meta = info_meta
        _log(log, "[字幕] yt-dlp 被限流，镜像兜底复用已提取的字幕地址（免重提撞风控）",
             "err")
    else:
        meta_path = os.path.join(folder, ".subs_auto.json")
        uploaded_path = os.path.join(folder, ".subs_uploaded.json")
        for stale in (meta_path, uploaded_path):
            try:
                os.remove(stale)
            except OSError:
                pass
        cmd = [ytdlp, "--skip-download", "--no-playlist", "--socket-timeout", "15",
               *tuple(proxy_args or ()), *tuple(cookie_args or ()),
               "--print-to-file", "%(automatic_captions)j", meta_path,
               "--print-to-file", "%(subtitles)j", uploaded_path, url]
        _log(log, "[字幕] yt-dlp 被限流，尝试通过只读镜像兜底拉取", "err")
        try:
            rc, _lines = run_once(cmd)
        except Exception as e:  # noqa: BLE001
            _log(log, "[字幕] 镜像兜底取字幕地址失败：%s" % e, "err")
            return []
        if rc != 0:
            _log(log, "[字幕] 镜像兜底取字幕地址失败（yt-dlp rc=%s）" % rc, "err")
            return []

        def _load_map(path):
            try:
                with open(path, encoding="utf-8-sig") as fh:
                    data = json.load(fh)
                return data if isinstance(data, dict) else {}
            except (OSError, ValueError):
                return {}

        meta = {
            "automatic_captions": _load_map(meta_path),
            "subtitles": _load_map(uploaded_path),
        }
        for stale in (meta_path, uploaded_path):
            try:
                os.remove(stale)
            except OSError:
                pass

    made = []
    stem = video_stem(folder, title)
    for raw_lang in [x.strip() for x in str(langs or "").split(",") if x.strip()]:
        lang = raw_lang
        candidates = _pick_captions(meta, lang)
        if not candidates:
            _log(log, "[字幕] 镜像没有找到 %s 的字幕候选" % lang, "err")
            continue
        picked = False
        for candidate in candidates:
            if cancel is not None and cancel.is_set():
                return made
            caption_url = str(candidate.get("url") or "")
            if not caption_url:
                continue
            q = _caption_key(caption_url)
            hint = ""
            if q.get("tlang") and q.get("tlang") == lang and q.get("lang") != lang:
                hint = "（注意：这是 YouTube 机器翻译轨，不是原声轨）"
            try:
                raw = _jina_get(caption_url, proxy_args)
            except Exception as e:  # noqa: BLE001
                _log(log, "[字幕] 镜像抓取 %s 失败：%s" % (lang, e), "err")
                continue
            path = os.path.join(folder, "%s_%s.srt" % (stem, lang))
            ok = False
            if raw.lstrip().upper().startswith("WEBVTT"):
                ok = _vtt_to_srt(raw, path)
            elif raw.lstrip().startswith("<"):
                ok = _ttml_to_srt(raw, path)
            elif "-->" in raw:
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(raw.strip() + "\n")
                ok = True
            if ok:
                made.append(path)
                picked = True
                if hint:
                    _log(log, "[字幕] %s 只找到机器翻译轨%s" % (lang, hint), "err")
                else:
                    _log(log, "[字幕] 镜像已取到 %s 原始字幕" % lang, "ok")
                break
        if not picked:
            _log(log, "[字幕] 镜像候选 %s 全部解析失败" % lang, "err")
    if status is not None:
        status["candidates"] = bool(made)
    return made


def original_sub_lang(meta) -> str:
    """视频原语言 → 实际存在的字幕轨语言码（只返回单值）。

    YouTube 的 info.language 常带地区后缀（en-US / zh-CN / pt-BR），而字幕轨
    键名是 en / zh-Hans / pt 这类；把 en-US 直接交给 --sub-langs 会一条都
    匹配不到，yt-dlp 却仍返回 0（2026-12 实测 "There are no subtitles for the
    requested languages"），下载任务看似成功但没有任何字幕落盘。

    2026-12-08 从 features/_media_service.py 移入 core/download，供下载页与
    流水线经 session.build_download_session 共用同一策略。
    """
    lang = str((meta or {}).get("language") or "").strip()
    if not re.fullmatch(r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*", lang):
        return "en"
    base = lang.split("-", 1)[0].lower()
    keys = set()
    for field in ("subtitles", "automatic_captions"):
        block = (meta or {}).get(field)
        if isinstance(block, dict):
            keys.update(k for k in block.keys() if isinstance(k, str))
    if lang in keys:
        return lang
    lowered = {k.lower(): k for k in keys}
    if lang.lower() in lowered:
        return lowered[lang.lower()]
    if base in keys:
        return base
    same = sorted(k for k in keys
                  if k.split("-", 1)[0].lower() == base
                  and not k.lower().endswith("-orig"))
    if not same:
        same = sorted(k for k in keys if k.split("-", 1)[0].lower() == base)
    return same[0] if same else base


def fetch_subtitles(
    *,
    ytdlp: str,
    url: str,
    folder: str,
    info_json_path: str = "",
    title: str = "",
    sub_langs: str = "",
    proxy_args=(),
    run_once: Callable,
    run_retry: Callable,
    detect_language: Callable[[str], str] | None = None,
    normalize: Callable[[str], bool] | None = None,
    log=None,
    cancel=None,
) -> list[str]:
    """下载字幕；失败/无字幕不抛异常，返回本轮新增的 .srt 路径。"""
    if cancel is not None and cancel.is_set():
        return []
    requested_langs = (sub_langs or "").strip()
    langs = requested_langs or DEFAULT_SUB_LANGS
    # 调用方明确给了语言（媒体服务按视频原语言传）时，只拉这一种；
    # 不能再“没取到就补拉多语言列表”，否则一个视频会落 8 份字幕。
    if not requested_langs and title and detect_language is not None:
        try:
            code = detect_language(title) or ""
        except Exception:
            code = ""
        if code:
            guessed = ytdlp_sub_langs(code)
            if guessed:
                langs = guessed
                _log(log, "[字幕] AI 识别标题语言为 %s，按标题语言拉取字幕（%s）"
                     % (code, guessed))
        else:
            _log(log, "[字幕] AI 语言识别不可用，按多语言列表拉取字幕")

    proxy_args = tuple(proxy_args or ())
    cookie_args = tuple(ytdlp_cookie_args(log=lambda m: _log(log, m)) or ())
    base_opts = ["--skip-download", "--newline", "--no-playlist",
                 "--ignore-no-formats-error",
                 "--socket-timeout", "15", "--retries", "3",
                 "--write-subs", "--write-auto-subs", "--sub-langs", langs,
                 "--sub-format", "srt/best", "--convert-subs", "srt",
                 *proxy_args, *cookie_args, "-o", output_template(folder)]

    before = srt_snapshot(folder)
    last_reason = {"text": ""}

    def _remember(lines) -> None:
        if _is_rate_limited(lines):
            last_reason["text"] = "HTTP 429（YouTube 字幕接口限流）"
        elif last_reason["text"].startswith("HTTP 429"):
            # 2026-12-09：429 已确诊后，不得被后续「没有请求语言的字幕轨」
            # 覆盖——那多是风控连带表象（bot 验证 / 提取失败时 yt-dlp 也打
            # 这行）。覆盖会让外层 429 退避换 client 与镜像兜底全部被跳过，
            # 并写下错误的「没有字幕轨」标记（实测 en 自动字幕明明存在）。
            return
        elif _no_requested_subs(lines):
            last_reason["text"] = "该视频没有 %s 字幕轨" % langs
        elif lines:
            last_reason["text"] = str(lines[-1])[:300]

    def _ok(lines) -> bool:
        """rc=0 只代表命令没报错；以「是否真有 .srt 落盘」判定成功。

        yt-dlp 对「没有请求语言的字幕轨」只打一行 info 就退出 0，旧实现据此
        当成功，导致不补拉、不写失败标记（2026-12 en-US 事故）。
        """
        if _no_requested_subs(lines):
            _remember(lines)
            return False
        return bool(srt_snapshot(folder, before))

    def one(language_list: str, client: str = "") -> bool:
        opts = list(base_opts)
        try:
            opts[opts.index("--sub-langs") + 1] = language_list
        except (ValueError, IndexError):
            opts += ["--sub-langs", language_list]
        if client:
            opts += ["--extractor-args", "youtube:player_client=%s" % client]
        if cancel is not None and cancel.is_set():
            return False
        if info_json_path and os.path.isfile(info_json_path) and not client:
            rc, lines = run_once([ytdlp, "--load-info-json", info_json_path, *opts])
            if rc == 0:
                return _ok(lines)
            _remember(lines)
            if _is_rate_limited(lines):
                # 429 交给外层统一退避 + 换 client 重提。这里不能再同参数
                # 重提：旧 info 里的 timedtext URL 必然再 429，且重提可能撞
                # bot 验证，产出「没有字幕轨」的误导输出（2026-12-09 实测）。
                return False
            elif cancel is not None and cancel.is_set():
                return False
            else:
                rc, lines = run_retry([ytdlp, *opts, url])
                if rc == 0:
                    return _ok(lines)
                _remember(lines)
                return False
        if cancel is not None and cancel.is_set():
            return False
        rc, lines = run_once([ytdlp, *opts, url])
        if rc == 0:
            return _ok(lines)
        _remember(lines)
        if _is_rate_limited(lines):
            # 429 由外层统一退避，避免这里再叠 4 次重试。
            return False
        if cancel is not None and cancel.is_set():
            return False
        rc, lines = run_retry([ytdlp, *opts, url])
        if rc == 0:
            return _ok(lines)
        _remember(lines)
        return False

    ok = one(langs)
    if not ok and last_reason["text"].startswith("HTTP 429"):
        for idx, delay in enumerate(_SUB_RETRY_SLEEPS):
            if cancel is not None and cancel.is_set():
                return []
            client = _SUB_RETRY_CLIENTS[idx % len(_SUB_RETRY_CLIENTS)]
            _log(log, "[字幕] 字幕接口 429 限流，%d 秒后换 %s 客户端重试（%d/%d）"
                 % (delay, client, idx + 1, len(_SUB_RETRY_SLEEPS)), "err")
            for _ in range(delay):
                if cancel is not None and cancel.is_set():
                    return []
                time.sleep(1)
            if one(langs, client):
                ok = True
                break
    fallback_status = {"candidates": False}
    if not ok and last_reason["text"].startswith("HTTP 429"):
        info_meta = None
        if info_json_path and os.path.isfile(info_json_path):
            try:
                with open(info_json_path, encoding="utf-8-sig") as fh:
                    info_meta = json.load(fh)
            except (OSError, ValueError):
                info_meta = None
        _jina_fallback(
            ytdlp=ytdlp, url=url, folder=folder, langs=langs, title=title,
            proxy_args=proxy_args, cookie_args=cookie_args,
            run_once=run_once, log=log, cancel=cancel,
            normalize=normalize, status=fallback_status, info_meta=info_meta,
        )
    fresh = srt_snapshot(folder, before)
    # 没取到且不是限流：先退到主语言码再试一次（en-US → en），
    # 只试一次、只试一个码，不会重新落成多语言包。
    if (not fresh and not last_reason["text"].startswith("HTTP 429")
            and (cancel is None or not cancel.is_set())):
        tried = [x.strip() for x in str(langs or "").split(",") if x.strip()]
        base = tried[0].split("-", 1)[0] if tried else ""
        if base and base not in tried:
            _log(log, "[字幕] %s 没有可用字幕轨，改用主语言码 %s 再试一次"
                 % (langs, base))
            one(base)
            fresh = srt_snapshot(folder, before)
    if (not fresh and not requested_langs
            and not last_reason["text"].startswith("HTTP 429")
            and langs != DEFAULT_SUB_LANGS
            and (cancel is None or not cancel.is_set())):
        _log(log, "[字幕] 首轮没取到字幕，改用多语言列表补拉一次")
        one(DEFAULT_SUB_LANGS)
        fresh = srt_snapshot(folder, before)

    # 统一命名：`<视频名>_<语言>.srt`（yt-dlp 默认落成 `标题.ja.srt`，镜像兜底是 `字幕.ja.srt`）。
    fresh = rename_downloaded_subtitles(folder, fresh, title)

    fixed = 0
    emptied = 0
    for path in fresh:
        if normalize is None:
            continue
        try:
            if normalize(path):
                fixed += 1
        except Exception as e:  # noqa: BLE001
            _log(log, "[字幕] 整理 %s 失败：%s" % (os.path.basename(path), e), "err")
        emptied += _drop_empty_cues(path)
    if fresh:
        _clear_failure_marker(folder)
        extra = "，其中 %d 份做了去重叠整理" % fixed if fixed else ""
        _log(log, "[字幕] 已下载 %d 份字幕（.srt）%s，已存入该视频文件夹"
             % (len(fresh), extra), "ok")
    else:
        if last_reason["text"].startswith("HTTP 429"):
            _write_failure_marker(folder, last_reason["text"])
            _log(log, "[字幕] 字幕未下载：YouTube 对当前代理 IP 返回 429（字幕接口限流）。"
                      "视频/封面/信息文件不受影响；建议更换代理节点或稍后重试。"
                      "已在视频文件夹写入 %s。" % _FAILURE_MARKER, "err")
        elif before:
            # 文件夹里原本就有字幕（重跑/用户自备），没新增不算失败。
            _log(log, "[字幕] 视频文件夹已有字幕文件，本次没有新增；不写失败标记。",
                 "dim")
        else:
            reason = last_reason["text"] or "该视频没有可用的字幕轨"
            _write_failure_marker(
                folder, reason,
                hint="视频、封面、信息文件不受影响；该视频没有可下载的字幕。")
            _log(log, "[字幕] 字幕未下载：%s。已在视频文件夹写入 %s。"
                 % (reason, _FAILURE_MARKER), "err")
    shells = _drop_zero_byte_srts(folder)
    if shells:
        _log(log, "[字幕] 已清理 %d 个 0 字节空字幕文件（下载失败留下的空壳）"
             % shells, "dim")
    return fresh


__all__ = ["DEFAULT_SUB_LANGS", "srt_snapshot", "fetch_subtitles",
           "rename_downloaded_subtitles", "subtitle_lang_of", "video_stem"]
