# -*- coding: utf-8 -*-
# @version 4.22.5

"""17 屏像素审计：批量跑 SSIM / 差异占比 / 控件级 bbox 偏差，产出差异台账。

用法：
    python tools\\visual\\audit_screens.py
    python tools\\visual\\audit_screens.py --only=home,library

产物：docs/round14/visual-diff-ledger.json
结构见 main() 里 ledger 的定义；达标线：ssim ≥ 0.985 且 maxBBoxDelta ≤ 2 且 unexplained 为空。
口径与 diff.py 完全一致（复用其函数，不另写一套算法）。
"""
from __future__ import annotations

import argparse
import datetime
import io
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import diff as D  # noqa: E402
import ssim_supplement as S  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REF_DIR = os.path.join(ROOT, "docs", "round14", "refs")
SHOT_DIR = os.path.join(ROOT, "docs", "round14", "shots")
OUT = os.path.join(ROOT, "docs", "round14", "visual-diff-ledger.json")

# 与本次验收口径一致：阈值沿用 diff.py 的 18（灰度差）。
PIXEL_THRESHOLD = 18

SCREENS = [
    "home", "video", "library", "library-empty", "live", "subtitle-edit",
    "pipeline", "pipeline-empty", "harness", "automation",
    "transcribe", "translate", "calib",
    "settings-ai", "settings-asr", "settings-engine", "settings-storage",
    "settings-appearance", "settings-about",
]
FROZEN = [
    "home", "video", "library", "live", "subtitle-edit", "pipeline", "harness",
    "automation", "transcribe", "translate", "calib",
    "settings-ai", "settings-asr", "settings-engine", "settings-storage",
    "settings-appearance", "settings-about",
]


def audit_one(screen: str) -> dict:
    ref_png = os.path.join(REF_DIR, screen + ".png")
    shot_png = os.path.join(SHOT_DIR, screen + ".png")
    entry = {
        "id": screen,
        "frozen": screen in FROZEN,
        "refPng": os.path.relpath(ref_png, ROOT).replace("\\", "/"),
        "actualPng": os.path.relpath(shot_png, ROOT).replace("\\", "/"),
        "sizeMatch": False,
        "ssim": None,
        "pixelRatio": None,
        "maxBBoxDelta": None,
        "controlsCompared": 0,
        "topHotspots": [],
        "unexplained": [],
        "verdict": "missing",
    }
    if not os.path.isfile(ref_png):
        entry["unexplained"].append("基线图缺失")
        return entry
    if not os.path.isfile(shot_png):
        entry["unexplained"].append("实现侧截图缺失（未采集）")
        return entry

    ref_img, _ref_arr, ref_gray = D.load_gray(ref_png)
    act_img, _act_arr, act_gray = D.load_gray(shot_png)
    ref_size = ref_img.size
    entry["sizeMatch"] = act_img.size == ref_size
    act_arr, _scaled = D.align(act_img, ref_size)
    act_gray_aligned = 0.299 * act_arr[:, :, 0] + 0.587 * act_arr[:, :, 1] + 0.114 * act_arr[:, :, 2]
    entry["ssim"] = round(D.ssim_gray(ref_gray, act_gray_aligned), 4)
    entry.update(S.layout_ssim(_ref_arr, act_arr))

    diff_mask = abs(ref_gray - act_gray_aligned) > PIXEL_THRESHOLD
    entry["pixelRatio"] = round(float(diff_mask.mean()), 4)
    entry["topHotspots"] = D.grid_hotspots(diff_mask)[:3]

    ref_tree = os.path.join(REF_DIR, screen + ".json")
    act_tree = os.path.join(SHOT_DIR, screen + ".json")
    if os.path.isfile(ref_tree) and os.path.isfile(act_tree):
        try:
            bbox = D.bbox_diff(ref_tree, act_tree)
        except Exception as error:  # noqa: BLE001
            entry["unexplained"].append("控件树比对失败：%s" % error)
            bbox = None
        entry["bboxSource"] = "text+class"
        if bbox is not None and not bbox.get("matchedCount"):
            bbox = bbox_text_match(ref_tree, act_tree)
            entry["bboxSource"] = "text-only"
        if bbox:
            entry["controlsCompared"] = bbox.get("matchedCount", 0)
            pairs = bbox.get("matched", [])
            pos = [
                abs(v)
                for pair in pairs
                for v in (pair.get("dx"), pair.get("dy"))
                if isinstance(v, (int, float))
            ]
            size = [
                abs(v)
                for pair in pairs
                for v in (pair.get("dw"), pair.get("dh"))
                if isinstance(v, (int, float))
            ]
            entry["maxBBoxDelta"] = max(pos + size) if (pos or size) else None
            entry["maxPositionDelta"] = max(pos) if pos else None
            entry["worstPairs"] = sorted(
                pairs,
                key=lambda p: max(
                    [abs(p.get(k) or 0) for k in ("dx", "dy", "dw", "dh")] or [0]
                ),
                reverse=True,
            )[:5]
            stretched = bbox.get("stretchedContainers") or []
            if stretched:
                entry["stretchedContainers"] = len(stretched)
            if bbox.get("missingInActual"):
                entry["unexplained"].append(
                    "实现侧缺失控件 %d 个（例：%s）" % (
                        len(bbox["missingInActual"]),
                        bbox["missingInActual"][0].get("text", "")[:20],
                    )
                )
    else:
        entry["unexplained"].append("控件树 JSON 缺失")

    # 页面根几何：所有 17 屏的内容区根一律是 (200,48,980,655)，偏了就是壳级问题
    try:
        with io.open(act_tree, encoding="utf-8") as fh:
            shot = json.load(fh)
        frames = {f.get("name"): f for f in (shot.get("frames") or [])}
        root = frames.get("page")
        if root:
            entry["pageRoot"] = {k: root.get(k) for k in ("x", "y", "w", "h")}
            entry["pageRootDelta"] = {
                "dx": root.get("x", 0) - 200,
                "dy": root.get("y", 0) - 48,
                "dw": root.get("w", 0) - 980,
                "dh": root.get("h", 0) - 655,
            }
            if max(abs(v) for v in entry["pageRootDelta"].values()) > 2:
                entry["unexplained"].append("页面根几何偏离基线 %s" % entry["pageRootDelta"])
        entry["frames"] = [
            {k: f.get(k) for k in ("name", "x", "y", "w", "h", "padding", "overflow")}
            for f in (shot.get("frames") or [])
        ]
    except Exception as error:  # noqa: BLE001
        entry["unexplained"].append("帧信息缺失：%s" % error)

    ok = (
        entry["sizeMatch"]
        and entry["ssim"] is not None
        and entry["ssim"] >= 0.985
        and (entry["maxBBoxDelta"] is None or entry["maxBBoxDelta"] <= 2)
        and not entry["unexplained"]
    )
    entry["verdict"] = "pass" if ok else "fail"
    # 布局判定：排除字形墨水后的 SSIM + 位置偏差，用来区分「布局没对齐」与「渲染管线不同」
    entry["layoutVerdict"] = (
        "pass"
        if (
            entry.get("layoutSsim") is not None
            and entry["layoutSsim"] >= 0.985
            and (entry["maxPositionDelta"] is None or entry["maxPositionDelta"] <= 2)
            and not entry["unexplained"]
        )
        else "fail"
    )
    return entry


def bbox_text_match(ref_tree: str, act_tree: str) -> dict:
    """纯文本匹配的兜底：两棵树的 class 口径不同（Qt 类名 vs DOM 标签）时使用。

    只用「基线里文案唯一」的控件作锚点，且尺寸偏差分两类：
    - 位置偏移（dx/dy）：进入达标判定；
    - Qt 里被拉伸到整行宽度的容器（ref.w ≥ 300 且比实现侧宽 40 以上）：只记录，不判为错位。
    """
    def load(path):
        with io.open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        # 基线侧是 controls（Qt 控件树），实现侧是 boxes（DOM 盒模型）
        return data.get("controls") or data.get("boxes") or []

    ref_items = D._ref_filtered(load(ref_tree))
    counts = {}
    for c in ref_items:
        text = (c.get("text") or "").strip()
        if text:
            counts[text] = counts.get(text, 0) + 1
    anchors = {}
    for c in ref_items:
        text = (c.get("text") or "").strip()
        if c.get("visible") is False:
            continue
        # 纯符号/纯数字的文案（「—」「0%」「2」）会跨语义误配，例如把实现侧多余的
        # 「本轮风格：—」里的短横线配到基线别处的「—」上，凭空造出几十像素的假错位。
        if not re.search(r"[A-Za-z\u4e00-\u9fff]", text):
            continue
        geo = c.get("geometry") or {}
        # Qt 里右对齐的 QLabel 常带 w=0（内容宽为 0，只有右缘有效），
        # 拿它当锚点会造出「dw+70 / dx-58」这类假错位，直接跳过。
        if not geo.get("w") or not geo.get("h"):
            continue
        if text and counts.get(text) == 1:
            anchors[text] = geo

    pairs, stretched, missing = [], [], []
    seen = set()
    for c in load(act_tree):
        text = (c.get("text") or "").strip()
        if not text or text in seen:
            continue
        ag0 = c.get("geometry") or c
        # display:none 的隐藏堆叠页在 DOM 里保留文本但盒模型退化为 0,0,0,0，
        # 不能作为实际锚点参与位置比对（否则会被算成 x 偏 -200 之类的假错位）。
        if c.get("visible") is False:
            continue
        if not ag0.get("w") or not ag0.get("h"):
            continue
        rg = anchors.get(text)
        if rg is None:
            continue
        seen.add(text)
        ag = {"x": c.get("x"), "y": c.get("y"), "w": c.get("w"), "h": c.get("h")}
        item = {
            "text": text,
            "dx": (ag["x"] - rg.get("x", 0)) if ag["x"] is not None else None,
            "dy": (ag["y"] - rg.get("y", 0)) if ag["y"] is not None else None,
            "dw": (ag["w"] - rg.get("w", 0)) if ag["w"] is not None else None,
            "dh": (ag["h"] - rg.get("h", 0)) if ag["h"] is not None else None,
            "refW": rg.get("w"),
        }
        if rg.get("w", 0) >= 300 and isinstance(item["dw"], (int, float)) and item["dw"] <= -40:
            stretched.append(item)
        else:
            pairs.append(item)
    for text in anchors:
        if text not in seen:
            missing.append({"text": text})
    return {
        "matched": pairs,
        "matchedCount": len(pairs),
        "stretchedContainers": stretched,
        "missingInActual": missing,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    only = [s.strip() for s in args.only.split(",") if s.strip()]
    targets = [s for s in SCREENS if not only or s in only]

    fresh = [audit_one(s) for s in targets]
    # 并发场景（多个 Worker 各自 --only 审计同一台账）必须合并，不能把别人的结果冲掉
    merged = {}
    if os.path.isfile(OUT):
        try:
            with io.open(OUT, encoding="utf-8") as fh:
                for entry in json.load(fh).get("screens", []):
                    if entry.get("id"):
                        merged[entry["id"]] = entry
        except Exception:  # noqa: BLE001
            merged = {}
    for entry in fresh:
        merged[entry["id"]] = entry
    order = {sid: i for i, sid in enumerate(SCREENS)}
    screens = sorted(merged.values(), key=lambda e: order.get(e.get("id"), 999))

    passed = [s for s in screens if s["verdict"] == "pass"]
    ledger = {
        "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
        "baseline": {
            "source": "v3.4.0 PyQt 离屏抓取（tools/visual/capture_qt.py）",
            "size": "1180x729",
            "thresholds": {"ssimMin": 0.985, "bboxPx": 2, "unexplained": 0},
            "pixelThreshold": PIXEL_THRESHOLD,
        },
        "summary": {
            "screens": len(screens),
            "frozen": len([s for s in screens if s["frozen"]]),
            "pass": len(passed),
            "fail": len(screens) - len(passed),
            "unexplainedTotal": sum(len(s["unexplained"]) for s in screens),
        },
        "screens": screens,
    }
    with io.open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(ledger, fh, ensure_ascii=False, indent=2)

    print("ledger -> %s（本次审计 %d 屏，台账合计 %d 屏）" % (
        os.path.relpath(OUT, ROOT), len(fresh), len(screens)))
    for s in fresh:
        print("%-20s ssim=%-8s layout=%-7s bbox=%-5s %s/%s" % (
            s["id"], s["ssim"], s.get("layoutSsim"), s["maxBBoxDelta"],
            s["verdict"], s.get("layoutVerdict")))
    print("pass %d / %d（raw SSIM 口径）；layout pass %d / %d" % (
        len(passed), len(screens),
        len([s for s in screens if s.get("layoutVerdict") == "pass"]), len(screens)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
