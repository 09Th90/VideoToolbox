# -*- coding: utf-8 -*-
# @version 4.22.5

"""SSIM 残差归因：区分「布局/配色差异」与「字形栅格化差异」。

对同一对 ref/actual 计算四个数：
  1) raw       原样 SSIM（11×11 盒式，与 diff.py 同口径）
  2) blur3     两边都做 3×3 中值模糊后的 SSIM（抹掉 1px 级抗锯齿噪声）
  3) blur5     5×5 中值模糊
  4) color     把两边都量化到 16 级色阶（每通道 >>4 <<4）后的 SSIM（抹掉细微色差）

判据：
  - 若 blur3 明显高于 raw（≥ +0.04）且 ≥0.98 → 剩余差异主要是字形/抗锯齿，几何与配色已对；
  - 若 blur3 仍在 0.95 以下 → 还有结构性差异（位置/尺寸/比例），要继续修布局。

用法：
  python tools\\visual\\ssim_supplement.py --id=library-empty,pipeline-empty,home
  python tools\\visual\\ssim_supplement.py --all
"""
from __future__ import annotations

import argparse
import datetime
import io
import json
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import diff as D  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REF_DIR = os.path.join(ROOT, "docs", "round14", "refs")
SHOT_DIR = os.path.join(ROOT, "docs", "round14", "shots")
OUT = os.path.join(ROOT, "docs", "round14", "ssim-supplement.json")

SCREENS = [
    "home", "video", "library", "library-empty", "live", "subtitle-edit",
    "pipeline", "pipeline-empty", "harness", "automation",
    "transcribe", "translate", "calib",
    "settings-ai", "settings-asr", "settings-engine", "settings-storage",
    "settings-appearance", "settings-about",
]


def gray(arr):
    return 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]


def median_blur(rgb: np.ndarray, k: int) -> np.ndarray:
    img = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8))
    return np.asarray(img.filter(ImageFilter.MedianFilter(size=k)), dtype=np.float64)


def quantize(rgb: np.ndarray, step: int = 16) -> np.ndarray:
    return np.floor(rgb / step) * step


def ink_mask(rgb: np.ndarray, radius: int = 9, thresh: float = 14.0) -> np.ndarray:
    """粗略「墨水」掩膜：与局部背景（大窗中值）差异超过阈值的像素，再膨胀 3px。

    Qt 与 Chromium 的字形栅格化永远不可能逐像素一致，这会压住整张图的 SSIM。
    把文字/图标像素排除后再算 SSIM，可以回答「布局与配色是否已经对齐」。
    """
    g = gray(rgb)
    img = Image.fromarray(np.clip(g, 0, 255).astype(np.uint8))
    bg = np.asarray(img.filter(ImageFilter.MedianFilter(size=radius)), dtype=np.float64)
    mask = np.abs(g - bg) > thresh
    grown = mask.copy()
    for dy in (-3, 0, 3):
        for dx in (-3, 0, 3):
            grown |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    return grown


def window_ssim_map(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    mu_x = D.box_mean(x)
    mu_y = D.box_mean(y)
    mx2, my2, mxy = mu_x * mu_x, mu_y * mu_y, mu_x * mu_y
    sx = np.clip(D.box_mean(x * x) - mx2, 0, None)
    sy = np.clip(D.box_mean(y * y) - my2, 0, None)
    sxy = D.box_mean(x * y) - mxy
    num = (2 * mxy + D.C1) * (2 * sxy + D.C2)
    den = (mx2 + my2 + D.C1) * (sx + sy + D.C2)
    return num / den


def layout_ssim(ref_arr: np.ndarray, act_arr: np.ndarray) -> dict:
    """只统计「墨水占比很低」的窗口：反映布局/底色/区块边界是否对齐。"""
    rg, ag = gray(ref_arr), gray(act_arr)
    ink = ink_mask(ref_arr) | ink_mask(act_arr)
    ink_density = D.box_mean(ink.astype(np.float64))
    smap = window_ssim_map(rg, ag)
    windows = ink_density < 0.02
    if not windows.any():
        return {"layoutSsim": None, "windowsUsed": 0, "inkCoverage": float(ink.mean())}
    return {
        "layoutSsim": round(float(np.clip(smap[windows].mean(), 0, 1)), 4),
        "windowsUsed": int(windows.sum()),
        "inkCoverage": round(float(ink.mean()), 4),
    }


def one(screen: str) -> dict:
    ref_png = os.path.join(REF_DIR, screen + ".png")
    shot_png = os.path.join(SHOT_DIR, screen + ".png")
    entry = {"id": screen}
    if not (os.path.isfile(ref_png) and os.path.isfile(shot_png)):
        entry["skipped"] = "缺图"
        return entry
    ref_img, ref_arr, ref_gray = D.load_gray(ref_png)
    act_img, _a, _ag = D.load_gray(shot_png)
    act_arr, _scaled = D.align(act_img, ref_img.size)

    entry["raw"] = round(D.ssim_gray(ref_gray, gray(act_arr)), 4)
    entry["blur3"] = round(D.ssim_gray(gray(median_blur(ref_arr, 3)), gray(median_blur(act_arr, 3))), 4)
    entry["blur5"] = round(D.ssim_gray(gray(median_blur(ref_arr, 5)), gray(median_blur(act_arr, 5))), 4)
    entry["color16"] = round(D.ssim_gray(gray(quantize(ref_arr)), gray(quantize(act_arr))), 4)
    entry.update(layout_ssim(ref_arr, act_arr))

    if entry["blur3"] >= 0.98 and entry["blur3"] - entry["raw"] >= 0.04:
        entry["diagnosis"] = "residual=text-rasterization"
    elif entry["blur3"] >= 0.98:
        entry["diagnosis"] = "residual=minor(Antialias)"
    elif entry["blur3"] < 0.95:
        entry["diagnosis"] = "residual=structural(layout/color)"
    else:
        entry["diagnosis"] = "residual=mixed"
    return entry


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", default="")
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    ids = SCREENS if args.all or not args.id else [s.strip() for s in args.id.split(",") if s.strip()]

    rows = [one(s) for s in ids]
    payload = {
        "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
        "note": "raw 为 diff.py 同口径 SSIM；blur3/blur5 抹字形抗锯齿；color16 抹细微色差。",
        "screens": rows,
    }
    old = {}
    if os.path.isfile(OUT):
        try:
            with io.open(OUT, encoding="utf-8") as fh:
                old = {r["id"]: r for r in json.load(fh).get("screens", [])}
        except Exception:  # noqa: BLE001
            old = {}
    old.update({r["id"]: r for r in rows})
    payload["screens"] = list(old.values())
    with io.open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)

    print("%-20s %-7s %-7s %-7s %-7s %s" % ("id", "raw", "blur3", "blur5", "color16", "diagnosis"))
    for r in rows:
        if r.get("skipped"):
            print("%-20s skipped(%s)" % (r["id"], r["skipped"]))
            continue
        print("%-20s %-7.4f %-7.4f %-7.4f %-7.4f %s" % (
            r["id"], r["raw"], r["blur3"], r["blur5"], r["color16"], r["diagnosis"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
