# -*- coding: utf-8 -*-

"""把标准化弹幕 JSONL 生成 ASS 动态弹幕。

用法：
  python build_danmaku_ass.py input.jsonl output.ass [--start 0] [--end 60]

特性：
- 1920x1080 / PlayRes 1080p；
- 滚动弹幕固定速度、18 条轨道、追尾/占位判定；
- SuperChat 顶部固定 6 秒，单独占顶部 2 条轨道；
- 文本做 ASS 注入转义、emoji 短码清理、超长截断；
- 文本宽度用 Pillow 实测（找不到字体时退化为字符宽度估算）。
"""
from __future__ import annotations

import argparse
import html
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter

PLAY_W = 1920
PLAY_H = 1080
FONT_SIZE = 32
LANE_H = 46
SCROLL_TOP = 112          # 顶部给 SuperChat 留 2 条轨道
BOTTOM_RESERVED = 120     # 底部给对白字幕留空间
LANES = max(1, (PLAY_H - BOTTOM_RESERVED - SCROLL_TOP) // LANE_H)
SPEED = 240.0             # px/s（60fps=整4px/帧，30fps=整8px/帧，兼顾可读停留时间与防跳动）
GAP = 36.0                # 同轨前后弹幕最小间距
MAX_TEXT_WIDTH = 1280.0   # 单条弹幕最大显示宽度，避免长条横跨全屏拖拽
MAX_DELAY = 3.0           # 峰值时允许的最大延迟（秒），超过则丢弃
SUPER_TOP = 16
SUPER_LANE_H = 58

EMOJI_RE = re.compile(r":[A-Za-z0-9_+\-]+:")
BIDI_RE = re.compile(r"[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]")
SPACE_RE = re.compile(r"\s+")


def clean_text(text: str, preserve_newlines: bool = False) -> str:
    text = html.unescape(text or "")
    text = EMOJI_RE.sub("", text)
    text = BIDI_RE.sub("", text)
    text = text.replace("\\", "／").replace("{", "｛").replace("}", "｝")
    if preserve_newlines:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        parts = [SPACE_RE.sub(" ", ln).strip() for ln in text.split("\n")]
        parts = [ln for ln in parts if ln]
        return "\\N".join(parts)
    text = SPACE_RE.sub(" ", text).strip()
    return text


def hhmmss(seconds: float) -> str:
    if seconds < 0:
        seconds = 0
    cs = int(round(seconds * 100))
    s, cs = divmod(cs, 100)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return "%d:%02d:%02d.%02d" % (h, m, s, cs)


class Measurer:
    def __init__(self) -> None:
        self.font = None
        self.path = ""
        candidates = [
            r"C:\Windows\Fonts\msyh.ttc",
            r"C:\Windows\Fonts\msyhbd.ttc",
            r"C:\Windows\Fonts\simhei.ttf",
            r"C:\Windows\Fonts\arial.ttf",
        ]
        try:
            from PIL import ImageFont  # type: ignore
        except Exception:
            return
        for path in candidates:
            if os.path.isfile(path):
                try:
                    self.font = ImageFont.truetype(path, FONT_SIZE, index=0)
                    self.path = path
                    return
                except Exception:
                    continue

    def width(self, text: str) -> float:
        if not text:
            return 0.0
        if self.font is not None:
            try:
                return float(self.font.getlength(text))
            except Exception:
                pass
        total = 0.0
        for ch in text:
            if ch == " ":
                total += FONT_SIZE * 0.30
            elif unicodedata.east_asian_width(ch) in ("W", "F"):
                total += FONT_SIZE * 1.00
            elif ch.isupper():
                total += FONT_SIZE * 0.62
            else:
                total += FONT_SIZE * 0.50
        return total


def fit_width(text: str, max_width: float, measurer: Measurer) -> str:
    if measurer.width(text) <= max_width:
        return text
    lo, hi = 0, len(text)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if measurer.width(text[:mid] + "…") <= max_width:
            lo = mid
        else:
            hi = mid - 1
    return text[:lo].rstrip() + "…"


def load_items(path: str, start: float, end: float | None):
    items = []
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except Exception:
                continue
            if r.get("kind") not in ("chat", "superchat"):
                continue
            try:
                t = int(r.get("t_ms")) / 1000.0
            except Exception:
                continue
            if t < start or (end is not None and t > end):
                continue
            items.append((t, r))
    items.sort(key=lambda x: x[0])
    return items


def build_ass(items, out_path: str, start: float, end: float | None, title: str,
              no_author: bool = False, single_color: bool = False) -> Counter:
    measurer = Measurer()
    lane_free = [0.0] * LANES
    super_free = [0.0] * 2
    events = []
    stats = Counter()
    stats["lanes"] = LANES

    for t0, r in items:
        kind = r.get("kind")
        author = clean_text(str(r.get("author") or ""))
        text = clean_text(str(r.get("text") or ""))
        if not text:
            stats["skip_empty"] += 1
            continue
        if no_author:
            author = ""
        if len(author) > 24:
            author = author[:23] + "…"
        if author.startswith("@"):
            author = author[1:]
        prefix = (author + " ") if author else ""
        visible = prefix + text
        max_w = 1500.0 if kind == "superchat" else MAX_TEXT_WIDTH
        visible = fit_width(visible, max_w, measurer)
        # 截断可能把作者也吃掉；重新按“前缀 + 正文”拆分只为显示
        if prefix and visible.startswith(prefix):
            body = visible[len(prefix):]
        else:
            body = visible
            prefix = ""
        width = measurer.width(visible)

        if kind == "superchat":
            lane = 0 if super_free[0] <= super_free[1] else 1
            st = max(t0, super_free[lane])
            if st - t0 > MAX_DELAY:
                stats["skip_delay"] += 1
                continue
            dur = 6.0
            y = SUPER_TOP + lane * SUPER_LANE_H
            super_free[lane] = st + dur + 0.4
            txt = "{\\an8\\pos(960,%d)}" % y
            if prefix and not single_color:
                txt += "{\\c&H6A6A6A&}%s{\\c&H00D7FF&}%s" % (prefix, body)
            else:
                txt += prefix + body
            events.append((st, st + dur, "SuperChat", txt))
            stats["superchat"] += 1
            continue

        # 选最早空闲的轨道；若延迟不超过阈值就用它
        lane = min(range(LANES), key=lambda i: lane_free[i])
        st = max(t0, lane_free[lane])
        if st - t0 > MAX_DELAY:
            stats["skip_delay"] += 1
            continue
        dur = (PLAY_W + width) / SPEED
        lane_free[lane] = st + (width + GAP) / SPEED
        y = SCROLL_TOP + lane * LANE_H
        txt = "{\\an7\\blur0.4\\move(%d,%d,%d,%d)}" % (
            PLAY_W, y, int(-width), y)
        if prefix and not single_color:
            txt += "{\\c&H9A9A9A&}%s{\\c&HFFFFFF&}%s" % (prefix, body)
        else:
            txt += prefix + body
        events.append((st, st + dur, "Danmaku", txt))
        stats["danmaku"] += 1

    events.sort(key=lambda e: (e[0], 0 if e[2] == "SuperChat" else 1))

    header = """[Script Info]
; Generated by 视频工具箱 · danmaku test
Title: %s
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
PlayResX: %d
PlayResY: %d
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Danmaku,Microsoft YaHei,%d,&H26FFFFFF,&H26FFFFFF,&H20101010,&H00000000,0,0,0,0,100,100,0,0,1,2.0,1.0,7,0,0,0,1
Style: SuperChat,Microsoft YaHei,%d,&H1A00D7FF,&H1A00D7FF,&H20101010,&H00000000,0,0,0,0,100,100,0,0,1,2.2,1.0,8,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
""" % (title, PLAY_W, PLAY_H, FONT_SIZE, FONT_SIZE + 4)

    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(header)
        for st, et, style, text in events:
            f.write("Dialogue: 0,%s,%s,%s,,0,0,0,,%s\n" % (
                hhmmss(st), hhmmss(et), style, text))

    stats["events"] = len(events)
    stats["first_s"] = events[0][0] if events else 0
    stats["last_s"] = events[-1][1] if events else 0
    return stats


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=None)
    ap.add_argument("--title", default="YouTube live chat")
    ap.add_argument("--no-author", action="store_true", help="不显示作者名，只显示正文")
    ap.add_argument("--single-color", action="store_true", help="整行单色，不使用中途换色标签")
    args = ap.parse_args()
    items = load_items(args.input, args.start, args.end)
    stats = build_ass(items, args.output, args.start, args.end, args.title,
                      no_author=args.no_author, single_color=args.single_color)
    print("input_items:", len(items))
    print("stats:", dict(stats))
    print("font:", "Pillow" if Measurer().font is not None else "fallback")
    print("output:", args.output, os.path.getsize(args.output), "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
