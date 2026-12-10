# -*- coding: utf-8 -*-
# @version 4.22.5

"""把 refs/<id>.json 的可见控件压成「行表」，用于逐行复刻几何。

用法：
    python tools\\visual\\ref_rows.py --id=settings-storage
    python tools\\visual\\ref_rows.py --id=settings-storage,settings-about --md

输出：docs/round14/rows/<id>.json（默认）+ 控制台摘要
    {
      id, page:{x,y,w,h}, cards:[{x,y,w,h}],
      rows:[{y, top, bottom, items:[{class,text,x,y,w,h,right,kind}]}],
      grid:{labelX, rightEdge, colWidths}
    }

kind 归类：label / button / input / combo / spin / check / other
口径：只用 `visible !== false` 的控件；隐藏 QStackedWidget 子页整棵剔除（按 depth 父级传播）。
"""
from __future__ import annotations

import argparse
import io
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REF_DIR = os.path.join(ROOT, "docs", "round14", "refs")
OUT_DIR = os.path.join(ROOT, "docs", "round14", "rows")

CONTAINERS = {"SubscriptionInterface", "SubtitleInterface", "TranscriptionInterface"}


def kind_of(cls: str) -> str:
    c = cls.lower()
    if "pushbutton" in c or c.endswith("button") or c == "toolbutton":
        return "button"
    if c in ("lineedit", "qlineedit", "plaintextedit", "textedit"):
        return "input"
    if c in ("combobox", "qcombobox"):
        return "combo"
    if "spinbox" in c or c in ("doublespinbox",):
        return "spin"
    if c in ("checkbox", "qcheckbox", "switchbutton"):
        return "check"
    if "label" in c:
        return "label"
    return "other"


def visible_controls(tree: list[dict]) -> list[dict]:
    """按 depth 栈传播 visible=false：隐藏接口根下的后代即使带真实几何也剔除。"""
    stack: list[tuple[int, bool, str]] = []
    out = []
    for c in tree:
        depth = c.get("depth", 0)
        while stack and stack[-1][0] >= depth:
            stack.pop()
        parent_hidden = stack[-1][1] if stack else False
        self_visible = c.get("visible", True) is not False
        hidden = parent_hidden or not self_visible
        cls = c.get("class") or ""
        stack.append((depth, hidden, cls))
        if hidden:
            continue
        out.append(c)
    return out


def build(screen: str) -> dict:
    path = os.path.join(REF_DIR, screen + ".json")
    with io.open(path, encoding="utf-8") as fh:
        tree = json.load(fh)
    ctrls = visible_controls(tree.get("controls") or [])

    page = next((c for c in ctrls if c.get("class", "").endswith("Page") and c["geometry"]["w"] > 900), None)
    cards = [
        c for c in ctrls
        if not (c.get("text") or "").strip()
        and c["geometry"]["w"] >= 600
        and 60 <= c["geometry"]["h"] <= 800
        and c["geometry"]["x"] >= 200
    ]

    items = []
    for c in ctrls:
        text = (c.get("text") or "").strip()
        g = c["geometry"]
        if g["w"] <= 0 or g["h"] <= 0:
            continue
        if c in cards:
            continue
        if not text and kind_of(c.get("class", "")) in ("label", "other"):
            continue
        items.append({
            "class": c.get("class"),
            "objectName": c.get("objectName"),
            "text": text[:60],
            "x": g["x"], "y": g["y"], "w": g["w"], "h": g["h"],
            "right": g["x"] + g["w"],
            "kind": kind_of(c.get("class", "")),
            "font": c.get("font") or {},
            "fg": c.get("fg"),
            "bg": c.get("bg"),
        })

    items.sort(key=lambda i: (i["y"], i["x"]))
    rows: list[dict] = []
    for it in items:
        center = it["y"] + it["h"] / 2
        placed = False
        for row in rows:
            if row["top"] - 4 <= center <= row["bottom"] + 4:
                row["items"].append(it)
                row["top"] = min(row["top"], it["y"])
                row["bottom"] = max(row["bottom"], it["y"] + it["h"])
                placed = True
                break
        if not placed:
            rows.append({"y": it["y"], "top": it["y"], "bottom": it["y"] + it["h"], "items": [it]})
    for row in rows:
        row["items"].sort(key=lambda i: i["x"])
        row["rightEdge"] = max(i["right"] for i in row["items"])
        row["y"] = row["top"]

    labels = [i["x"] for row in rows for i in row["items"] if i["kind"] == "label" and i["x"] < 400]
    grid = {
        "labelX": min(labels) if labels else None,
        "rightEdge": max((row["rightEdge"] for row in rows), default=None),
        "pageBox": page["geometry"] if page else None,
        "cardBoxes": [c["geometry"] for c in cards],
    }
    return {"id": screen, "page": page["geometry"] if page else None, "cards": [c["geometry"] for c in cards],
            "grid": grid, "rows": rows}


def to_md(data: dict) -> str:
    lines = ["# %s 行表（源：refs/%s.json）" % (data["id"], data["id"]), ""]
    lines.append("页面 %s；卡片 %s" % (data["page"], data["cards"]))
    lines.append("")
    lines.append("| y | 控件 | 文案 | x | w | h | 右边界 |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")
    for row in data["rows"]:
        for i in row["items"]:
            lines.append("| %d | %s | %s | %d | %d | %d | %d |" % (
                i["y"], i["kind"], (i["text"] or "—").replace("|", "\\|")[:28], i["x"], i["w"], i["h"], i["right"]))
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", required=True)
    ap.add_argument("--md", action="store_true", help="同时写 Markdown")
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)
    for screen in [s.strip() for s in args.id.split(",") if s.strip()]:
        data = build(screen)
        out = os.path.join(OUT_DIR, screen + ".json")
        with io.open(out, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
        if args.md:
            with io.open(os.path.join(OUT_DIR, screen + ".md"), "w", encoding="utf-8", newline="\n") as fh:
                fh.write(to_md(data))
        print("%-20s rows=%2d  page=%s  labelX=%s rightEdge=%s" % (
            screen, len(data["rows"]), data["page"], data["grid"]["labelX"], data["grid"]["rightEdge"]))
        for row in data["rows"][:40]:
            cells = "  ".join("%s:%s@%d,w%d" % (i["kind"], (i["text"] or "·")[:10], i["x"], i["w"]) for i in row["items"])
            print("  y=%3d  %s" % (row["y"], cells))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
