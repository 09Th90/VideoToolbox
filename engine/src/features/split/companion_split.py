# -*- coding: utf-8 -*-
"""视频切片附带文件同步切分（字幕 / 弹幕）。

与 TS 原生实现 `apps/desktop/src/main/services/split-companions.ts` 同口径：
视频按时间点或时长拆成多段时，同目录下与源视频同名的附带文件也按同一份段表切分：
  · 字幕：`.srt`（双语 / 单语不限，文本行原样保留）；
  · 弹幕：序号式弹幕 JSON（{"1": {start_time, end_time, …}, …}，毫秒，如
    `_弹幕.live_chat.zh.json`）与标准化弹幕 JSONL（每行 {t_ms, t, …}）。
每段删掉窗口 [start, end) 之外的内容，时间轴整体前移到段首 00:00:00，序号从 1
重新连续编号；跨段边界的条目保留并把起止点截到段边界（贴边裁剪）。编码
（UTF-8 / 带 BOM / UTF-16LE·BE）、换行符（CRLF / LF）、缩进与末尾换行沿用源文件。

纯标准库，不 import Qt / ffmpeg。
"""
from __future__ import annotations

import json
import math
import os
import re

__all__ = [
    "CompanionFormatError", "hhmmss", "parse_srt_document",
    "slice_srt_document", "slice_srt_text", "parse_danmaku_json_document",
    "slice_danmaku_json_document", "parse_danmaku_jsonl_document",
    "slice_danmaku_jsonl_document", "list_companion_candidates",
    "load_companion_sources", "slice_source_for_window",
    "slice_companions_for_segment",
]


class CompanionFormatError(ValueError):
    """附带文件解析 / 格式不合法（用户可见中文原因）。"""


_BOM_UTF8 = b"\xef\xbb\xbf"
_BOM_UTF16_LE = b"\xff\xfe"
_BOM_UTF16_BE = b"\xfe\xff"

_SUPPORTED_EXTS = (".srt", ".json", ".jsonl", ".ndjson")
_UNSUPPORTED_EXTS = (".ass", ".ssa", ".vtt", ".lrc", ".smi")


# ============================================================
# 编码：UTF-8（可带 BOM）/ UTF-16LE / UTF-16BE
# ============================================================
def _decode_text(data):
    if data[:3] == _BOM_UTF8:
        try:
            return data[3:].decode("utf-8"), "utf8"
        except UnicodeDecodeError:
            raise CompanionFormatError("不是有效的 UTF-8 文本")
    if data[:2] == _BOM_UTF16_LE:
        try:
            return data[2:].decode("utf-16-le"), "utf16le"
        except UnicodeDecodeError:
            raise CompanionFormatError("不是有效的 UTF-16LE 文本")
    if data[:2] == _BOM_UTF16_BE:
        try:
            return data[2:].decode("utf-16-be"), "utf16be"
        except UnicodeDecodeError:
            raise CompanionFormatError("不是有效的 UTF-16BE 文本")
    try:
        return data.decode("utf-8"), None
    except UnicodeDecodeError:
        raise CompanionFormatError("不是有效的 UTF-8 / UTF-16 文本")


def _encode_text(text, bom):
    if bom == "utf16le":
        return _BOM_UTF16_LE + text.encode("utf-16-le")
    if bom == "utf16be":
        return _BOM_UTF16_BE + text.encode("utf-16-be")
    body = text.encode("utf-8")
    return (_BOM_UTF8 + body) if bom == "utf8" else body


# ============================================================
# SRT
# ============================================================
_SRT_TIMING_RE = re.compile(
    r"^(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*"
    r"(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})(.*)$"
)


def _fmt_srt(ms, ms_sep=","):
    value = max(0, int(round(ms)))
    h, rem = divmod(value, 3600000)
    m, rem = divmod(rem, 60000)
    s, x = divmod(rem, 1000)
    return "%02d:%02d:%02d%s%03d" % (h, m, s, ms_sep, x)


def _timing_to_ms(h, m, s, frac):
    return (int(h) * 3600 + int(m) * 60 + int(s)) * 1000 + int(frac.ljust(3, "0"))


def parse_srt_document(text):
    """解析 SRT 文档（容忍 CRLF / LF / CR、`.``,` 毫秒分隔与时间轴后缀）。"""
    raw = text[1:] if text.startswith("\ufeff") else text
    eol = "\r\n" if "\r\n" in raw else "\n"
    normalized = raw.replace("\r\n", "\n").replace("\r", "\n")
    trailing = len(normalized) - len(normalized.rstrip("\n"))
    lines = normalized.split("\n")
    cues = []
    i = 0
    while i < len(lines):
        while i < len(lines) and not lines[i].strip():
            i += 1
        if i >= len(lines):
            break
        block = []
        while i < len(lines) and lines[i].strip():
            block.append(lines[i])
            i += 1
        order = len(cues) + 1
        if len(block) < 3 or not re.match(r"^\s*\d+\s*$", block[0]):
            raise CompanionFormatError("SRT 结构无法解析（第 %d 条）" % order)
        match = _SRT_TIMING_RE.match(block[1].rstrip())
        if not match:
            raise CompanionFormatError("SRT 第 %d 条时间轴无法解析" % order)
        g = match.groups()
        start_ms = _timing_to_ms(g[0], g[1], g[2], g[3])
        end_ms = _timing_to_ms(g[4], g[5], g[6], g[7])
        if end_ms < start_ms:
            raise CompanionFormatError("SRT 第 %d 条时间轴倒置" % order)
        ms_sep = "." if re.search(r"\d\.\d", block[1]) else ","
        cues.append({"start_ms": start_ms, "end_ms": end_ms,
                     "lines": block[2:], "suffix": g[8], "ms_sep": ms_sep})
    if not cues:
        raise CompanionFormatError("SRT 内容为空")
    return {"cues": cues, "eol": eol, "trailing_newlines": trailing}


def slice_srt_document(doc, start_ms, end_ms):
    """按窗口 [start_ms, end_ms) 裁剪 SRT 文档：删段外、跨边界贴边截断、序号重排。"""
    parts = []
    kept = dropped = clamped = 0
    for cue in doc["cues"]:
        if cue["end_ms"] <= start_ms or cue["start_ms"] >= end_ms:
            dropped += 1
            continue
        new_start = max(cue["start_ms"], start_ms) - start_ms
        new_end = min(cue["end_ms"], end_ms) - start_ms
        if new_end <= new_start:
            dropped += 1
            continue
        if cue["start_ms"] < start_ms or cue["end_ms"] > end_ms:
            clamped += 1
        kept += 1
        parts.append("\n".join(
            [str(kept), "%s --> %s%s" % (_fmt_srt(new_start, cue["ms_sep"]),
                                         _fmt_srt(new_end, cue["ms_sep"]), cue["suffix"])]
            + list(cue["lines"])))
    if kept == 0:
        return {"text": "", "kept": 0, "dropped": dropped, "clamped": 0}
    base = "\n\n".join(parts)
    if doc["eol"] == "\r\n":
        base = base.replace("\n", "\r\n")
    return {"text": base + doc["eol"] * doc["trailing_newlines"],
            "kept": kept, "dropped": dropped, "clamped": clamped}


def slice_srt_text(text, start_ms, end_ms):
    return slice_srt_document(parse_srt_document(text), start_ms, end_ms)


# ============================================================
# 弹幕：序号式 JSON（{序号: {start_time, end_time, …}}，毫秒）
# ============================================================
def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) \
        and math.isfinite(value)


def parse_danmaku_json_document(text):
    """解析序号式弹幕 JSON；格式不符时抛 CompanionFormatError。"""
    raw = text[1:] if text.startswith("\ufeff") else text
    eol = "\r\n" if "\r\n" in raw else "\n"
    try:
        parsed = json.loads(raw)
    except Exception:  # noqa: BLE001
        raise CompanionFormatError(
            "不是序号式弹幕 JSON（需要 {序号: {start_time, end_time, …}} 毫秒格式）")
    if not isinstance(parsed, dict):
        raise CompanionFormatError("不是序号式弹幕 JSON（顶层应为 {序号: {…}} 对象）")
    if not parsed:
        raise CompanionFormatError("序号式弹幕 JSON 内容为空")
    entries = []
    for value in parsed.values():
        if not isinstance(value, dict):
            raise CompanionFormatError("不是序号式弹幕 JSON（条目应为对象）")
        start = value.get("start_time")
        if not _is_number(start) or start < 0:
            raise CompanionFormatError("不是序号式弹幕 JSON（条目缺少毫秒级 start_time）")
        if "end_time" in value and not _is_number(value.get("end_time")):
            raise CompanionFormatError("序号式弹幕 JSON 的 end_time 不是数字")
        entries.append(value)
    m = re.search(r"\r?\n([ \t]+)\"", raw)
    indent = m.group(1) if m else "  "
    trailing_newline = raw.endswith("\n")
    return {"entries": entries, "eol": eol, "indent": indent,
            "trailing_newline": trailing_newline}


def slice_danmaku_json_document(doc, start_ms, end_ms):
    """按窗口 [start_ms, end_ms) 裁剪序号式弹幕 JSON：删段外、贴边截断、序号重排。"""
    out = {}
    kept = dropped = clamped = 0
    for value in doc["entries"]:
        start = value["start_time"]
        raw_end = value["end_time"] if _is_number(value.get("end_time")) else start
        end = max(start, raw_end)
        point_like = end == start
        hit = (start_ms <= start < end_ms) if point_like \
            else (end > start_ms and start < end_ms)
        if not hit:
            dropped += 1
            continue
        new_start = max(start, start_ms) - start_ms
        new_end = max(new_start, min(end, end_ms) - start_ms)
        if not point_like and new_end <= new_start:
            dropped += 1
            continue
        if start < start_ms or end > end_ms:
            clamped += 1
        kept += 1
        item = dict(value)
        item["start_time"] = new_start
        item["end_time"] = new_end
        out[str(kept)] = item
    if kept == 0:
        return {"text": "", "kept": 0, "dropped": dropped, "clamped": 0}
    body = json.dumps(out, ensure_ascii=False, indent=doc["indent"])
    if doc["eol"] == "\r\n":
        body = body.replace("\n", "\r\n")
    if doc["trailing_newline"]:
        body += doc["eol"]
    return {"text": body, "kept": kept, "dropped": dropped, "clamped": clamped}


def slice_danmaku_json_text(text, start_ms, end_ms):
    return slice_danmaku_json_document(
        parse_danmaku_json_document(text), start_ms, end_ms)


# ============================================================
# 弹幕：标准化 JSONL（每行 {t_ms, t, …}）
# ============================================================
def hhmmss(ms):
    """毫秒 → HH:MM:SS.mmm（与 normalize_chat.hhmmss 同口径）。"""
    total, x = divmod(int(ms), 1000)
    m_total, s = divmod(total, 60)
    h, m = divmod(m_total, 60)
    return "%02d:%02d:%02d.%03d" % (h, m, s, x)


def parse_danmaku_jsonl_document(text):
    raw = text[1:] if text.startswith("\ufeff") else text
    eol = "\r\n" if "\r\n" in raw else "\n"
    trailing_newline = raw.endswith("\n")
    rows = []
    for line in raw.replace("\r\n", "\n").split("\n"):
        stripped = line.strip()
        if not stripped:
            continue
        try:
            obj = json.loads(stripped)
        except Exception:  # noqa: BLE001
            raise CompanionFormatError("不是标准化弹幕 JSONL（每行应为带 t_ms 的 JSON 对象）")
        if not isinstance(obj, dict) or not _is_number(obj.get("t_ms")):
            raise CompanionFormatError("不是标准化弹幕 JSONL（行缺少数字 t_ms）")
        rows.append(obj)
    if not rows:
        raise CompanionFormatError("标准化弹幕 JSONL 内容为空")
    return {"rows": rows, "eol": eol, "trailing_newline": trailing_newline}


def slice_danmaku_jsonl_document(doc, start_ms, end_ms):
    out_lines = []
    kept = dropped = 0
    for row in doc["rows"]:
        t = row["t_ms"]
        if t < start_ms or t >= end_ms:
            dropped += 1
            continue
        new_t = t - start_ms
        item = dict(row)
        item["t_ms"] = new_t
        if isinstance(row.get("t"), str):
            item["t"] = hhmmss(new_t)
        out_lines.append(json.dumps(item, ensure_ascii=False, separators=(",", ":")))
        kept += 1
    if kept == 0:
        return {"text": "", "kept": 0, "dropped": dropped, "clamped": 0}
    text = doc["eol"].join(out_lines)
    if doc["trailing_newline"]:
        text += doc["eol"]
    return {"text": text, "kept": kept, "dropped": dropped, "clamped": 0}


def slice_danmaku_jsonl_text(text, start_ms, end_ms):
    return slice_danmaku_jsonl_document(
        parse_danmaku_jsonl_document(text), start_ms, end_ms)


# ============================================================
# 发现同目录同名附带文件
# ============================================================
def _generated_part_re(stem):
    return re.compile(r"^%s_part\d{2,}_\d{2,}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}"
                      % re.escape(stem))


def list_companion_candidates(src):
    """列出候选附带文件名（已按文件名排序，排除本工具已产出的分段文件）。"""
    directory = os.path.dirname(src)
    stem = os.path.splitext(os.path.basename(src))[0]
    generated = _generated_part_re(stem)
    try:
        names = os.listdir(directory)
    except OSError:
        return []
    out = []
    for name in names:
        if not name.startswith(stem) or len(name) <= len(stem):
            continue
        full = os.path.join(directory, name)
        if not os.path.isfile(full):
            continue
        ext = os.path.splitext(name)[1].lower()
        if ext not in _SUPPORTED_EXTS and ext not in _UNSUPPORTED_EXTS:
            continue
        if generated.match(name):
            continue
        out.append(name)
    out.sort()
    return out


def _build_source(src, file_path):
    stem = os.path.splitext(os.path.basename(src))[0]
    name = os.path.basename(file_path)
    remainder = name[len(stem):]
    ext = os.path.splitext(name)[1].lower()
    if ext in _UNSUPPORTED_EXTS:
        return None, ("dim", "[附带] 跳过 %s：暂不支持该格式（仅支持 .srt 字幕与弹幕 JSON / JSONL）" % name)
    try:
        with open(file_path, "rb") as f:
            data = f.read()
        text, bom = _decode_text(data)
    except CompanionFormatError as e:
        return None, ("dim", "[附带] 跳过 %s：%s" % (name, e))
    except OSError as e:
        return None, ("dim", "[附带] 跳过 %s：%s" % (name, e))
    try:
        if ext == ".srt":
            doc = parse_srt_document(text)
            kind, fmt = "subtitle", "srt"
        elif ext == ".json":
            doc = parse_danmaku_json_document(text)
            kind, fmt = "danmaku", "danmaku-json"
        else:
            doc = parse_danmaku_jsonl_document(text)
            kind, fmt = "danmaku", "danmaku-jsonl"
    except CompanionFormatError as e:
        return None, ("dim", "[附带] 跳过 %s：%s" % (name, e))
    source = {"path": file_path, "name": name, "remainder": remainder,
              "kind": kind, "format": fmt, "bom": bom, "doc": doc}
    return source, None


def load_companion_sources(src):
    """读取并校验同目录同名附带文件；不支持的格式写入 notes（dim）。"""
    src = os.path.abspath(src)
    directory = os.path.dirname(src)
    sources, notes = [], []
    for name in list_companion_candidates(src):
        source, note = _build_source(src, os.path.join(directory, name))
        if note is not None:
            notes.append(note)
        if source is not None:
            sources.append(source)
    return {"sources": sources, "notes": notes}


def slice_source_for_window(source, start_ms, end_ms):
    """按段窗口切分单个附带源（纯内存，不落盘）。"""
    fmt = source["format"]
    if fmt == "srt":
        return slice_srt_document(source["doc"], start_ms, end_ms)
    if fmt == "danmaku-json":
        return slice_danmaku_json_document(source["doc"], start_ms, end_ms)
    return slice_danmaku_jsonl_document(source["doc"], start_ms, end_ms)


def _unique(path):
    if not os.path.exists(path):
        return path
    stem, ext = os.path.splitext(path)
    i = 2
    while os.path.exists("%s_%d%s" % (stem, i, ext)):
        i += 1
    return "%s_%d%s" % (stem, i, ext)


def slice_companions_for_segment(sources, index, start, end, part_base, out_dir):
    """为一段已产出的视频切分全部附带文件并写入 out_dir。

    start / end 为秒（与切分方案同口径）；输出名 = 视频段文件名去扩展名 +
    原附带文件名去掉视频主名后的余部。返回 (files, notes)：
      files: [{index, kind, source, path, kept, dropped, clamped, size}, …]
      notes: [(level, text), …]
    """
    files, notes = [], []
    start_ms = int(round(float(start) * 1000))
    end_ms = int(round(float(end) * 1000))
    if end_ms <= start_ms:
        return files, notes
    for source in sources:
        try:
            window = slice_source_for_window(source, start_ms, end_ms)
            if window["kept"] == 0:
                notes.append(("dim", "[附带] 第 %d 段：%s 无内容落入本段，未产出"
                              % (index, source["name"])))
                continue
            target = _unique(os.path.join(
                out_dir, "%s%s" % (part_base, source["remainder"])))
            buffer = _encode_text(window["text"], source["bom"])
            with open(target, "wb") as f:
                f.write(buffer)
            files.append({
                "index": int(index),
                "kind": source["kind"],
                "source": source["path"],
                "path": target,
                "kept": int(window["kept"]),
                "dropped": int(window["dropped"]),
                "clamped": int(window["clamped"]),
                "size": len(buffer),
            })
        except Exception as e:  # noqa: BLE001
            notes.append(("warn", "[附带] 第 %d 段：%s 切分失败：%s"
                          % (index, source["name"], e)))
    return files, notes
