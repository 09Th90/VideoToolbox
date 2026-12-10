# -*- coding: utf-8 -*-
# @version 4.22.5

"""P6-5 透明回归双位置差分探针（独立可复跑，非生产；不进 build/tsconfig）。

用途：编辑页 `.ed-page` 根层让出底色后，校验「洞外窗口区域等效不透明」。
把 Electron 顶层窗先后放到桌面两个不同背景位置 A/B，对窗口区域各做一次
DPI-aware BitBlt，逐像素比对：

* 若窗口内容完全不透明，两张位图应逐像素一致（diff = 0），与背后壁纸无关；
* 若存在透明缝隙，缝隙处透出的壁纸在 A/B 不同 → diff 像素 > 0。

子命令::

    python transparent_diff.py snap --rect <json> --out <png>
    python transparent_diff.py diff --a <png> --b <png> --out <json>
        [--hole <json>] [--tol-px 2] [--tol-bar 15] [--step 4]

``--hole`` 为窗口相对物理矩形（CSS px × dpr）；洞内部像素不计入洞外差分，
并在 A 图洞内统计六色彩条像素（live 正样本复核）。
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
import time

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

SM_CXSCREEN = 0
SM_CYSCREEN = 1
SRCCOPY = 0x00CC0020

BARS = {
    "red": (255, 0, 0),
    "green": (0, 255, 0),
    "blue": (0, 0, 255),
    "yellow": (255, 255, 0),
    "cyan": (0, 255, 255),
    "magenta": (255, 0, 255),
}

user32.GetWindowRect.restype = wt.BOOL
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
gdi32.CreateCompatibleDC.restype = wt.HDC
gdi32.CreateCompatibleDC.argtypes = [wt.HDC]
gdi32.CreateCompatibleBitmap.restype = wt.HBITMAP
gdi32.CreateCompatibleBitmap.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int]
gdi32.SelectObject.restype = wt.HGDIOBJ
gdi32.SelectObject.argtypes = [wt.HDC, wt.HGDIOBJ]
gdi32.DeleteObject.restype = wt.BOOL
gdi32.DeleteObject.argtypes = [wt.HGDIOBJ]
gdi32.DeleteDC.restype = wt.BOOL
gdi32.DeleteDC.argtypes = [wt.HDC]
gdi32.BitBlt.restype = wt.BOOL
gdi32.BitBlt.argtypes = [wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                         ctypes.c_int, wt.HDC, ctypes.c_int, ctypes.c_int,
                         wt.DWORD]


def declare_dpi_awareness() -> str:
    try:
        ctx = ctypes.c_void_p(-4)
        if user32.SetProcessDpiAwarenessContext(ctx):
            return "per-monitor-v2"
    except (AttributeError, OSError):
        pass
    try:
        shcore = ctypes.windll.shcore
        if shcore.SetProcessDpiAwareness(2) == 0:
            return "system-per-monitor"
    except (AttributeError, OSError):
        pass
    try:
        if user32.SetProcessDPIAware():
            return "legacy-dpi-aware"
    except (AttributeError, OSError):
        pass
    return "unavailable"


def _gdiplus_save_hbitmap(hbitmap: wt.HBITMAP, path: str) -> bool:
    gdiplus = ctypes.windll.gdiplus
    gdiplus.GdipCreateBitmapFromHBITMAP.restype = ctypes.c_int
    gdiplus.GdipCreateBitmapFromHBITMAP.argtypes = [
        ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    token = wt.DWORD(0)

    class GdiplusStartupInput(ctypes.Structure):
        _fields_ = [("GdiplusVersion", ctypes.c_uint32),
                    ("DebugEventCallback", ctypes.c_void_p),
                    ("SuppressBackgroundThread", ctypes.c_int),
                    ("SuppressExternalCodecs", ctypes.c_int)]

    si = GdiplusStartupInput(1, None, 0, 0)
    if gdiplus.GdiplusStartup(ctypes.byref(token), ctypes.byref(si), None) != 0:
        return False
    ok = False
    image = ctypes.c_void_p()
    try:
        if gdiplus.GdipCreateBitmapFromHBITMAP(
                ctypes.c_void_p(hbitmap), None, ctypes.byref(image)) == 0:
            import uuid
            clsid = (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID(
                "{557CF406-1A04-11D3-9A73-0000F81EF32E}").bytes_le)
            if gdiplus.GdipSaveImageToFile(
                    image, ctypes.c_wchar_p(path), clsid, None) == 0:
                ok = True
            gdiplus.GdipDisposeImage(image)
    finally:
        gdiplus.GdiplusShutdown(token)
    return ok


def snap_region(x: int, y: int, w: int, h: int, path: str) -> dict:
    sw = user32.GetSystemMetrics(SM_CXSCREEN)
    sh = user32.GetSystemMetrics(SM_CYSCREEN)
    x = max(0, min(x, sw - 1))
    y = max(0, min(y, sh - 1))
    w = max(1, min(w, sw - x))
    h = max(1, min(h, sh - y))
    hdc = user32.GetDC(None)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    old = gdi32.SelectObject(mem, bmp)
    ok = bool(gdi32.BitBlt(mem, 0, 0, w, h, hdc, x, y, SRCCOPY))
    saved = _gdiplus_save_hbitmap(bmp, path)
    gdi32.SelectObject(mem, old)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(None, hdc)
    return {"path": path, "x": x, "y": y, "w": w, "h": h,
            "captured": bool(ok), "saved": bool(saved)}


def _in_rect(px: int, py: int, rect: dict | None) -> bool:
    if not rect:
        return False
    return (rect["x"] <= px <= rect["x"] + rect["w"] - 1 and
            rect["y"] <= py <= rect["y"] + rect["h"] - 1)


def diff_images(a_path: str, b_path: str, hole: dict | None,
                tol_px: int, tol_bar: int, step: int) -> dict:
    from PIL import Image  # type: ignore
    img_a = Image.open(a_path).convert("RGB")
    img_b = Image.open(b_path).convert("RGB")
    if img_a.size != img_b.size:
        return {"error": f"size mismatch: {img_a.size} vs {img_b.size}"}
    pa = img_a.load()
    pb = img_b.load()
    w, h = img_a.size
    diff_total = 0
    diff_outside_hole = 0
    diff_inside_hole = 0
    bar_inside_hole = 0
    bar_per_color = {k: 0 for k in BARS}
    bar_bbox: list[int] = []
    for yy in range(0, h, step):
        for xx in range(0, w, step):
            ra, ga, ba = pa[xx, yy]
            rb, gb, bb = pb[xx, yy]
            diff = max(abs(ra - rb), abs(ga - gb), abs(ba - bb))
            in_hole = _in_rect(xx, yy, hole)
            if diff > tol_px:
                diff_total += 1
                if in_hole:
                    diff_inside_hole += 1
                else:
                    diff_outside_hole += 1
            if in_hole:
                for name, (br, bg, bbv) in BARS.items():
                    if (abs(ra - br) <= tol_bar and abs(ga - bg) <= tol_bar and
                            abs(ba - bbv) <= tol_bar):
                        bar_inside_hole += 1
                        bar_per_color[name] += 1
                        bar_bbox += [xx, yy]
                        break
    bbox = None
    if bar_bbox:
        xs = bar_bbox[0::2]
        ys = bar_bbox[1::2]
        bbox = {"x": min(xs), "y": min(ys),
                "w": max(xs) - min(xs) + 1, "h": max(ys) - min(ys) + 1}
    return {
        "imageSize": {"w": w, "h": h},
        "step": step,
        "tolPx": tol_px,
        "tolBar": tol_bar,
        "hole": hole,
        "diffTotal": diff_total,
        "diffOutsideHole": diff_outside_hole,
        "diffInsideHole": diff_inside_hole,
        "barPxInsideHole": bar_inside_hole,
        "barCountsPerColor": bar_per_color,
        "barBBox": bbox,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="P6-5 transparent dual-position diff")
    sub = ap.add_subparsers(dest="command", required=True)

    p_snap = sub.add_parser("snap")
    p_snap.add_argument("--rect", required=True)
    p_snap.add_argument("--out", required=True)
    p_snap.add_argument("--cursor-x", type=int, default=None)
    p_snap.add_argument("--cursor-y", type=int, default=None)

    p_diff = sub.add_parser("diff")
    p_diff.add_argument("--a", required=True)
    p_diff.add_argument("--b", required=True)
    p_diff.add_argument("--out", required=True)
    p_diff.add_argument("--hole", default="")
    p_diff.add_argument("--tol-px", type=int, default=2)
    p_diff.add_argument("--tol-bar", type=int, default=15)
    p_diff.add_argument("--step", type=int, default=4)

    args = ap.parse_args(argv)
    dpi_mode = declare_dpi_awareness()
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)

    if args.command == "snap":
        rect = json.loads(args.rect)
        if args.cursor_x is not None and args.cursor_y is not None:
            user32.SetCursorPos(args.cursor_x, args.cursor_y)
            time.sleep(0.15)
        shot = snap_region(rect["x"], rect["y"], rect["w"], rect["h"], args.out)
        result = {"command": "snap", "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
                  "dpiAwareness": dpi_mode, "shot": shot}
        with open(args.out + ".json", "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, indent=2)
        print(json.dumps({"ok": True, "out": args.out, **shot},
                         ensure_ascii=False))
        return 0

    hole = json.loads(args.hole) if args.hole else None
    analysis: dict = {"error": "PIL unavailable"}
    try:
        analysis = diff_images(args.a, args.b, hole, args.tol_px,
                               args.tol_bar, args.step)
    except Exception as exc:  # noqa: BLE001
        analysis = {"error": f"{type(exc).__name__}: {exc}"}
    result = {"command": "diff", "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
              "dpiAwareness": dpi_mode, "imageA": args.a, "imageB": args.b,
              "analysis": analysis}
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"ok": True, "out": args.out, **analysis},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
