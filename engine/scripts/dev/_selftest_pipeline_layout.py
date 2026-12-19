# -*- coding: utf-8 -*-
# @version 4.25.0

"""交付字幕「译文在上」重排自检（2026-12-09）：不联网、不碰真实目录。

覆盖本次修复：
  · 块状双语 cue ``[en, en, zh, zh]`` 必须整体翻成 ``[zh, zh, en, en]``；
  · 交替式 ``[en, zh, en, zh]`` 仍按对翻转；
  · 已是译文在上 / 单语 / 结构识别不了的 cue 一律原样返回；
  · ``_to_translate_on_top`` 保持序号、时间轴、每 cue 文本行集合不变，且幂等。

用法：engine\\tools\\python\\python.exe engine\\scripts\\dev\\_selftest_pipeline_layout.py
结果写入 <engine>/_selftest_pipeline_layout_result.txt；失败时退出码 1。
"""
from __future__ import annotations

import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))      # engine/
SRC = os.path.join(ROOT, "src")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

import features.pipeline.pipeline as pl            # noqa: E402

RESULT_PATH = os.path.join(ROOT, "_selftest_pipeline_layout_result.txt")
LINES: list[str] = []
FAILS: list[str] = []

EN1 = "Before anyone outside China"
EN2 = "has even touched the game,"
ZH1 = "在中国以外的任何人"
ZH2 = "还没接触这款游戏之前，"
EN = "Game studios almost never do this."
ZH = "游戏工作室几乎从不这样做。"


def check(name: str, ok: bool, detail: str = "") -> None:
    LINES.append(("PASS" if ok else "FAIL") + " " + name + (("  " + detail) if detail and not ok else ""))
    if not ok:
        FAILS.append(name)


def eq(name: str, got, want) -> None:
    check(name, got == want, "got=%r want=%r" % (got, want))


def parse(text: str):
    out = []
    for block in re.split(r"\n\s*\n", text.strip()):
        lines = [line for line in block.split("\n") if line.strip()]
        if len(lines) >= 3:
            out.append((lines[0], lines[1], lines[2:]))
    return out


def main() -> int:
    # 1) 块状：2 行原文 + 2 行译文
    eq("block 2+2 → 译文块在前", pl._zh_first_body([EN1, EN2, ZH1, ZH2]), [ZH1, ZH2, EN1, EN2])
    # 2) 1+1
    eq("block 1+1 → 译文在前", pl._zh_first_body([EN, ZH]), [ZH, EN])
    # 3) 已译文在上：不动
    eq("already zh-top 不动", pl._zh_first_body([ZH, EN]), [ZH, EN])
    eq("already zh-top block 不动", pl._zh_first_body([ZH1, ZH2, EN1, EN2]), [ZH1, ZH2, EN1, EN2])
    # 4) 单语：不动
    eq("mono en 不动", pl._zh_first_body([EN1, EN2]), [EN1, EN2])
    eq("mono zh 不动", pl._zh_first_body([ZH1, ZH2]), [ZH1, ZH2])
    eq("空 cue 不动", pl._zh_first_body([]), [])
    # 5) 非对称块：1 行译文 + 3 行原文 / 2 行译文 + 1 行原文
    eq("block 3en+1zh", pl._zh_first_body([EN1, EN2, EN, ZH]), [ZH, EN1, EN2, EN])
    eq("block 1en+2zh", pl._zh_first_body([EN, ZH1, ZH2]), [ZH1, ZH2, EN])
    # 6) 交替式
    eq("alternating 4 翻转", pl._zh_first_body([EN1, ZH1, EN2, ZH2]), [ZH1, EN1, ZH2, EN2])
    # 7) 结构含混：不动
    eq("ambiguous en/zh/en 不动", pl._zh_first_body([EN1, ZH1, EN2]), [EN1, ZH1, EN2])
    eq("original 行含汉字 不动", pl._zh_first_body(["库洛的游戏 " + EN1, ZH1]), ["库洛的游戏 " + EN1, ZH1])

    # 8) 整文件：序号 / 时间轴 / 文本行集合不变，全部中文在前
    src = (
        "1\n00:00:00,000 --> 00:00:02,460\n%s\n%s\n\n"
        "2\n00:00:02,460 --> 00:00:05,420\n%s\n%s\n%s\n%s\n\n"
        "3\n00:00:05,420 --> 00:00:08,000\n%s\n" % (EN, ZH, EN1, EN2, ZH1, ZH2, EN1)
    )
    out = pl._to_translate_on_top(src)
    before, after = parse(src), parse(out)
    check("cue 数保持", len(before) == len(after) == 3)
    check(
        "序号/时间轴保持",
        [(a[0], a[1]) for a in before] == [(b[0], b[1]) for b in after],
    )
    check(
        "每 cue 文本行集合保持",
        all(sorted(a[2]) == sorted(b[2]) for a, b in zip(before, after)),
    )
    check("cue1 中文在前", after[0][2][0] == ZH)
    check("cue2 中文块在前", after[1][2][:2] == [ZH1, ZH2])
    check("单语 cue 原样", after[2][2] == [EN1])
    check("幂等", pl._to_translate_on_top(out) == out)

    total = len(LINES)
    LINES.append("")
    LINES.append("%d/%d PASS" % (total - len(FAILS), total))
    with open(RESULT_PATH, "w", encoding="utf-8") as fh:
        fh.write("\n".join(LINES) + "\n")
    print("\n".join(LINES))
    return 1 if FAILS else 0


if __name__ == "__main__":
    raise SystemExit(main())
