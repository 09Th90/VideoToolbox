# -*- coding: utf-8 -*-
# @version 4.22.5

"""P6-5 屏幕级 live 画面取证（独立可复跑，非生产；不进 build/tsconfig）。

``capturePage`` 抓不到 Electron 里的原生 mpv 子窗（U-07 已知限制），本探针用两条
系统级路径取证，并分别回传彩条定量结果：

* **BitBlt 整屏**（屏幕 DC，DPI-aware）：``p6_live_<tag>_screen_full.png``；
  host 物理 rect 外扩 1px 裁剪：``p6_live_<tag>_screen_video_crop.png``。
* **PrintWindow(PW_RENDERFULLCONTENT)** 直抓子窗：``p6_live_<tag>_child_print.png``。
  用途：区分「GDI BitBlt 读不到 D3D11 flip-model 表面」与「子窗被遮挡 / 黑屏」——
  若 PrintWindow 内能读到彩条而 BitBlt 整屏读不到，边界即捕获方式限制，非产品缺陷。

彩条：纯红 / 绿 / 蓝 / 黄 / 青 / 洋红，容差 15，步长 4。矩形均为屏幕坐标物理像素
（DPI-aware 进程口径，与 BitBlt 截图 1:1）。

用法::

    python live_screen_shot.py --tag <name> --shots-dir <dir> --out <json>
        --host-rect <json> [--child-rect <json>] [--child-hwnd <dec>]
        [--tol 15] [--step 4]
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
PW_CLIENTONLY = 0x00000001
PW_RENDERFULLCONTENT = 0x00000002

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
user32.PrintWindow.restype = wt.BOOL
user32.PrintWindow.argtypes = [wt.HWND, wt.HDC, wt.UINT]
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


def _gdiplus_save_hbitmap(hbitmap, path: str) -> bool:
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


def _blit_into(mem: wt.HDC, hbitmap: wt.HBITMAP, x: int, y: int,
               w: int, h: int, src_dc: wt.HDC, src_x: int, src_y: int,
               print_window: int | None = None) -> bool:
    if print_window is not None:
        return bool(user32.PrintWindow(wt.HWND(print_window), mem,
                                       PW_RENDERFULLCONTENT))
    return bool(gdi32.BitBlt(mem, 0, 0, w, h, src_dc, src_x, src_y, SRCCOPY))


def capture_region(x: int, y: int, w: int, h: int, path: str,
                   src_dc=None, print_window: int | None = None) -> dict:
    sw = user32.GetSystemMetrics(SM_CXSCREEN)
    sh = user32.GetSystemMetrics(SM_CYSCREEN)
    if print_window is None:
        x = max(0, min(x, sw - 1))
        y = max(0, min(y, sh - 1))
        w = max(1, min(w, sw - x))
        h = max(1, min(h, sh - y))
    hdc = src_dc if src_dc is not None else user32.GetDC(None)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    old = gdi32.SelectObject(mem, bmp)
    ok = _blit_into(mem, bmp, x, y, w, h, hdc, x, y, print_window)
    saved = _gdiplus_save_hbitmap(bmp, path)
    gdi32.SelectObject(mem, old)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    if src_dc is None:
        user32.ReleaseDC(None, hdc)
    return {"path": path, "x": x, "y": y, "w": w, "h": h,
            "captured": bool(ok), "saved": bool(saved)}


def _window_rect(hwnd: int) -> dict | None:
    rc = wt.RECT()
    if not user32.GetWindowRect(wt.HWND(hwnd), ctypes.byref(rc)):
        return None
    return {"x": rc.left, "y": rc.top,
            "w": rc.right - rc.left, "h": rc.bottom - rc.top}


def _in_rect(px: int, py: int, rect: dict | None) -> bool:
    if not rect:
        return False
    return (rect["x"] <= px <= rect["x"] + rect["w"] - 1 and
            rect["y"] <= py <= rect["y"] + rect["h"] - 1)


def _edge_error(bbox: dict | None, rect: dict | None) -> dict | None:
    if not bbox or not rect:
        return None
    diff = {
        "left": bbox["x"] - rect["x"],
        "top": bbox["y"] - rect["y"],
        "right": (bbox["x"] + bbox["w"]) - (rect["x"] + rect["w"]),
        "bottom": (bbox["y"] + bbox["h"]) - (rect["y"] + rect["h"]),
    }
    return {"diff": diff, "maxAbsPx": max(abs(v) for v in diff.values())}


def analyze_image(img, host: dict | None, child: dict | None,
                  tol: int, step: int, window: dict | None = None) -> dict:
    px = img.load()
    w, h = img.size
    xs: list[int] = []
    ys: list[int] = []
    per_color = {k: 0 for k in BARS}
    inside_host = 0
    outside_host = 0
    inside_child = 0
    outside_child = 0
    # 窗口裁剪口径：BitBlt 整屏会拍到屏上其他应用窗口，区外彩条需区分
    # 「本窗内 host 外」（产品溢出/接缝透出，必须为 0）与「本窗外」（其他应用，不计）。
    win_out_host = 0
    outside_window = 0
    for yy in range(0, h, step):
        for xx in range(0, w, step):
            r, g, b = px[xx, yy]
            hit = None
            for name, (br, bg, bb) in BARS.items():
                if (abs(r - br) <= tol and abs(g - bg) <= tol and
                        abs(b - bb) <= tol):
                    hit = name
                    break
            if not hit:
                continue
            per_color[hit] += 1
            xs.append(xx)
            ys.append(yy)
            if _in_rect(xx, yy, host):
                inside_host += 1
            else:
                outside_host += 1
            if child:
                if _in_rect(xx, yy, child):
                    inside_child += 1
                else:
                    outside_child += 1
            if window:
                if _in_rect(xx, yy, window):
                    if not _in_rect(xx, yy, host):
                        win_out_host += 1
                else:
                    outside_window += 1

    bbox = None
    if xs:
        bbox = {"x": min(xs), "y": min(ys),
                "w": max(xs) - min(xs) + 1, "h": max(ys) - min(ys) + 1}

    return {
        "imageSize": {"w": w, "h": h},
        "step": step,
        "tol": tol,
        "barBBox": bbox,
        "barPxInsideHost": inside_host,
        "barPxOutsideHost": outside_host,
        "barPxInsideChild": inside_child if child else None,
        "barPxOutsideChild": outside_child if child else None,
        "barPxInWindowOutsideHost": win_out_host if window else None,
        "barPxOutsideWindow": outside_window if window else None,
        "barCountsPerColor": per_color,
        "edgeErrorHost": _edge_error(bbox, host),
        "edgeErrorChild": _edge_error(bbox, child),
    }


def analyze_file(path: str, host: dict | None, child: dict | None,
                 tol: int, step: int, window: dict | None = None) -> dict:
    from PIL import Image  # type: ignore
    img = Image.open(path).convert("RGB")
    return analyze_image(img, host, child, tol, step, window)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="P6-5 screen-level mpv evidence capture")
    ap.add_argument("--tag", required=True)
    ap.add_argument("--shots-dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--host-rect", required=True)
    ap.add_argument("--child-rect", default="")
    ap.add_argument("--window-rect", default="",
                    help="Electron 顶层窗物理 rect；区外彩条按本窗裁剪归类")
    ap.add_argument("--child-hwnd", default="")
    ap.add_argument("--mpv-hwnd", default="",
                    help="内层 mpv 窗句柄；PrintWindow 优先抓它（wrapper 不递归 D3D 孙窗）")
    ap.add_argument("--host-hwnd", default="",
                    help="Electron 顶层窗句柄；PrintWindow 直抓整窗（与屏幕 z-order 无关）")
    ap.add_argument("--host-rect-client", default="",
                    help="host 在顶层窗客户区相对的物理矩形（expectedHostPhysical）")
    ap.add_argument("--image", default="",
                    help="跳过截图，直接分析既有 PNG（如 desktopCapturer 缩略图）")
    ap.add_argument("--tol", type=int, default=15)
    ap.add_argument("--step", type=int, default=4)
    args = ap.parse_args(argv)

    dpi_mode = declare_dpi_awareness()
    host = json.loads(args.host_rect)
    child = json.loads(args.child_rect) if args.child_rect else None
    window = json.loads(args.window_rect) if args.window_rect else None
    child_hwnd = int(args.child_hwnd, 0) if args.child_hwnd else 0
    mpv_hwnd = int(args.mpv_hwnd, 0) if args.mpv_hwnd else 0
    host_hwnd = int(args.host_hwnd, 0) if args.host_hwnd else 0
    host_client = (json.loads(args.host_rect_client)
                   if args.host_rect_client else None)
    pw_hwnd = mpv_hwnd or child_hwnd

    os.makedirs(args.shots_dir, exist_ok=True)

    # 模式二：分析既有图片（desktopCapturer WinRT 缩略图），不做任何屏幕抓取。
    if args.image:
        desktop: dict = {"error": "PIL unavailable"}
        try:
            desktop = analyze_file(args.image, host, child, args.tol, args.step, window)
        except Exception as exc:  # noqa: BLE001
            desktop = {"error": f"{type(exc).__name__}: {exc}"}
        result = {
            "command": "screen-shot",
            "mode": "analyze-image",
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "dpiAwareness": dpi_mode,
            "hostPhysical": host,
            "childPhysical": child,
            "sourceImage": args.image,
            "desktopCapture": desktop,
        }
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, indent=2)
        inside = desktop.get("barPxInsideHost")
        outside = desktop.get("barPxOutsideHost")
        print(json.dumps({"ok": True, "out": args.out, "source": "image",
                          "insideHost": inside, "outsideHost": outside},
                         ensure_ascii=False))
        return 0

    full_path = os.path.join(args.shots_dir, f"p6_live_{args.tag}_screen_full.png")
    margin = 1
    crop_rect = {"x": host["x"] - margin, "y": host["y"] - margin,
                 "w": host["w"] + margin * 2, "h": host["h"] + margin * 2}
    crop_path = os.path.join(args.shots_dir, f"p6_live_{args.tag}_screen_video_crop.png")

    sw = user32.GetSystemMetrics(SM_CXSCREEN)
    sh = user32.GetSystemMetrics(SM_CYSCREEN)
    full = capture_region(0, 0, sw, sh, full_path)
    crop = capture_region(crop_rect["x"], crop_rect["y"],
                          crop_rect["w"], crop_rect["h"], crop_path)

    bitblt: dict = {"error": "PIL unavailable"}
    try:
        bitblt = analyze_file(full_path, host, child, args.tol, args.step, window)
    except Exception as exc:  # noqa: BLE001
        bitblt = {"error": f"{type(exc).__name__}: {exc}"}

    # 裁剪图复核：host 矩形在裁剪图内的局部坐标 = margin 偏移；彩条占比供人眼复核。
    crop_analysis: dict = {"error": "PIL unavailable"}
    try:
        from PIL import Image  # type: ignore
        local_host = {"x": margin, "y": margin, "w": host["w"], "h": host["h"]}
        crop_analysis = analyze_file(crop_path, local_host, None,
                                     args.tol, args.step)
        cw = crop_rect["w"] // args.step
        ch = crop_rect["h"] // args.step
        sampled = max(1, cw * ch)
        inside = crop_analysis.get("barPxInsideHost", 0) or 0
        crop_analysis["barRatioInsideHost"] = round(inside / sampled, 4)
    except Exception as exc:  # noqa: BLE001
        crop_analysis = {"error": f"{type(exc).__name__}: {exc}"}

    # PrintWindow 直抓子窗（诊断 flip-model 表面是否可被窗口级捕获）。
    # 优先抓内层 mpv 窗；wrapper 不递归 D3D 孙窗，抓 wrapper 会得到黑底。
    printwin: dict | None = None
    if pw_hwnd and child:
        pw_path = os.path.join(args.shots_dir,
                               f"p6_live_{args.tag}_child_print.png")
        pw = capture_region(0, 0, child["w"], child["h"], pw_path,
                            print_window=pw_hwnd)
        try:
            pw_analysis = analyze_file(
                pw_path, {"x": 0, "y": 0, "w": child["w"], "h": child["h"]},
                None, args.tol, args.step)
        except Exception as exc:  # noqa: BLE001
            pw_analysis = {"error": f"{type(exc).__name__}: {exc}"}
        printwin = {"shot": pw, "analysis": pw_analysis,
                    "targetHwnd": pw_hwnd,
                    "target": "mpv-inner" if mpv_hwnd else "wrapper"}

    # 顶层窗 PrintWindow（z-order 无关）：整窗位图内按客户区相对 host 矩形分析，
    # 避免桌面其他窗口置顶遮挡导致的屏幕级假阴性。
    host_print: dict | None = None
    if host_hwnd:
        host_rc = _window_rect(host_hwnd)
        hw = host_rc["w"] if host_rc else window["w"] if window else host["w"]
        hh = host_rc["h"] if host_rc else window["h"] if window else host["h"]
        hp_path = os.path.join(args.shots_dir, f"p6_live_{args.tag}_host_print.png")
        hp = capture_region(0, 0, hw, hh, hp_path, print_window=host_hwnd)
        try:
            hp_analysis = analyze_file(hp_path, host_client, None,
                                       args.tol, args.step)
        except Exception as exc:  # noqa: BLE001
            hp_analysis = {"error": f"{type(exc).__name__}: {exc}"}
        host_print = {"shot": hp, "analysis": hp_analysis, "targetHwnd": host_hwnd}

    result = {
        "command": "screen-shot",
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "dpiAwareness": dpi_mode,
        "hostPhysical": host,
        "childPhysical": child,
        "windowPhysical": window,
        "childHwnd": child_hwnd or None,
        "mpvHwnd": mpv_hwnd or None,
        "fullShot": full,
        "cropShot": crop,
        "bitBlt": bitblt,
        "cropAnalysis": crop_analysis,
        "printWindow": printwin,
        "hostPrintWindow": host_print,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    inside = bitblt.get("barPxInsideHost") if isinstance(bitblt, dict) else None
    outside = bitblt.get("barPxOutsideHost") if isinstance(bitblt, dict) else None
    pw_bars = None
    if printwin and isinstance(printwin.get("analysis"), dict):
        pw_bars = sum(printwin["analysis"].get("barCountsPerColor", {}).values())
    print(json.dumps({"ok": True, "out": args.out,
                      "dpiAwareness": dpi_mode,
                      "bitBltInsideHost": inside,
                      "bitBltOutsideHost": outside,
                      "printWindowBars": pw_bars},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
