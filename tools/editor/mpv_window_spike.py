# -*- coding: utf-8 -*-
# @version 4.22.5

"""P6-5 隔离 spike：裸 Win32 顶层窗嵌入 libmpv，区分三层问题（非生产，不进 build/tsconfig）。

分层假设：
  L1 解码/帧内容：mpv ``screenshot-to-file`` 落盘帧内应有彩条（证明解码管线正常）。
  L2 窗口表面：PrintWindow / BitBlt 抓到的 mpv 窗内应有彩条（证明表面被绘制）。
  L3 系统合成：BitBlt 整屏区域内应有彩条（证明桌面合成可见）。

若 L1 有彩条而 L2/L3 为 0 → 问题在窗口表面/嵌入可见性，不在解码；
若三层都有彩条 → Electron 宿主侧的兄弟窗 z-order / 遮挡才是差异点。
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
import threading
import time

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32

SRCCOPY = 0x00CC0020
PW_RENDERFULLCONTENT = 0x00000002
WM_QUIT = 0x0012
WM_DESTROY = 0x0002

BARS = {
    "red": (255, 0, 0),
    "green": (0, 255, 0),
    "blue": (0, 0, 255),
    "yellow": (255, 255, 0),
    "cyan": (0, 255, 255),
    "magenta": (255, 0, 255),
}

WNDPROC_CB = ctypes.WINFUNCTYPE(
    ctypes.c_longlong, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]


def declare_dpi_awareness() -> str:
    try:
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return "per-monitor-v2"
    except (AttributeError, OSError):
        pass
    try:
        if ctypes.windll.shcore.SetProcessDpiAwareness(2) == 0:
            return "system-per-monitor"
    except (AttributeError, OSError):
        pass
    try:
        if user32.SetProcessDPIAware():
            return "legacy-dpi-aware"
    except (AttributeError, OSError):
        pass
    return "unavailable"


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("style", wt.UINT),
                ("lpfnWndProc", WNDPROC_CB),
                ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
                ("hInstance", wt.HINSTANCE), ("hIcon", wt.HICON),
                ("hCursor", ctypes.c_void_p), ("hbrBackground", wt.HBRUSH),
                ("lpszMenuName", wt.LPCWSTR), ("lpszClassName", wt.LPCWSTR),
                ("hIconSm", wt.HICON)]


def _analyze(img, tol=15, step=2):
    px = img.load()
    w, h = img.size
    per = {k: 0 for k in BARS}
    xs, ys = [], []
    for yy in range(0, h, step):
        for xx in range(0, w, step):
            r, g, b = px[xx, yy]
            for name, (br, bg, bb) in BARS.items():
                if abs(r - br) <= tol and abs(g - bg) <= tol and abs(b - bb) <= tol:
                    per[name] += 1
                    xs.append(xx)
                    ys.append(yy)
                    break
    bbox = None
    if xs:
        bbox = {"x": min(xs), "y": min(ys),
                "w": max(xs) - min(xs) + 1, "h": max(ys) - min(ys) + 1}
    return {"barPx": sum(per.values()), "perColor": per, "barBBox": bbox,
            "size": {"w": w, "h": h}}


def _grab(hwnd, x, y, w, h, path, print_window=False):
    hdc = user32.GetDC(None)
    mem = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    old = gdi32.SelectObject(mem, bmp)
    if print_window:
        ok = bool(user32.PrintWindow(wt.HWND(hwnd), mem, PW_RENDERFULLCONTENT))
    else:
        ok = bool(gdi32.BitBlt(mem, 0, 0, w, h, hdc, x, y, SRCCOPY))
    gdi32.SelectObject(mem, old)
    # GDI+ 落盘
    gdiplus = ctypes.windll.gdiplus
    token = wt.DWORD(0)

    class GdiplusStartupInput(ctypes.Structure):
        _fields_ = [("GdiplusVersion", ctypes.c_uint32),
                    ("DebugEventCallback", ctypes.c_void_p),
                    ("SuppressBackgroundThread", ctypes.c_int),
                    ("SuppressExternalCodecs", ctypes.c_int)]

    gdiplus.GdiplusStartup(ctypes.byref(token),
                           ctypes.byref(GdiplusStartupInput(1, None, 0, 0)), None)
    img = ctypes.c_void_p()
    saved = False
    try:
        if gdiplus.GdipCreateBitmapFromHBITMAP(ctypes.c_void_p(bmp), None,
                                               ctypes.byref(img)) == 0:
            import uuid
            clsid = (ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID(
                "{557CF406-1A04-11D3-9A73-0000F81EF32E}").bytes_le)
            saved = gdiplus.GdipSaveImageToFile(
                img, ctypes.c_wchar_p(path), clsid, None) == 0
            gdiplus.GdipDisposeImage(img)
    finally:
        gdiplus.GdiplusShutdown(token)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(None, hdc)
    return {"path": path, "captured": bool(ok), "saved": saved,
            "x": x, "y": y, "w": w, "h": h}


def _rect(hwnd):
    rc = wt.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rc))
    return {"x": rc.left, "y": rc.top, "w": rc.right - rc.left,
            "h": rc.bottom - rc.top}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--media", required=True)
    ap.add_argument("--mpv-dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--shots-dir", required=True)
    ap.add_argument("--wait", type=float, default=2.5)
    ap.add_argument("--hold", type=float, default=0.0,
                    help="取证完成后保持窗口存活 N 秒，供外部桌面捕获")
    args = ap.parse_args(argv)

    dpi = declare_dpi_awareness()
    os.makedirs(args.shots_dir, exist_ok=True)

    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                    "..", "..", "..", "视频工具箱", "src"))
    # 直接复用生产 loader（仅诊断引用，不改生产代码）
    prod_src = r"D:\Agent Work\软件开发\视频工具箱\src"
    if prod_src not in sys.path:
        sys.path.insert(0, prod_src)
    from features._mpv_loader import load_mpv  # noqa: E402

    holder: dict = {}
    created = threading.Event()

    def wnd_proc(hwnd, msg, wp, lp):
        return user32.DefWindowProcW(hwnd, msg, wp, lp)

    cb = WNDPROC_CB(wnd_proc)

    def pump():
        hInst = kernel32.GetModuleHandleW(None)
        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = cb
        wc.hInstance = hInst
        wc.lpszClassName = "MpvSpikeHost"
        user32.RegisterClassExW(ctypes.byref(wc))
        hwnd = user32.CreateWindowExW(
            0, "MpvSpikeHost", "mpv-spike",
            0x10000000 | 0x00C00000,  # WS_VISIBLE | WS_OVERLAPPEDWINDOW
            100, 100, 1296, 362, None, None, hInst, None)
        # 二级嵌套：复刻 Electron daemon 结构（顶层 → wrapper 子窗 → mpv 孙窗）。
        WS_CHILD = 0x40000000
        wrapper = user32.CreateWindowExW(
            0, "MpvSpikeHost", "mpv-spike-wrapper",
            WS_CHILD | 0x10000000, 0, 0, 1296, 362, hwnd, None, hInst, None)
        holder["hwnd"] = hwnd
        holder["wrapper"] = wrapper
        created.set()
        msg = wt.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

    t = threading.Thread(target=pump, daemon=True)
    t.start()
    created.wait(5.0)
    hwnd = holder["hwnd"]

    report: dict = {"dpiAwareness": dpi, "media": args.media}

    mod, err = load_mpv(args.mpv_dir)
    if mod is None:
        report["fatal"] = err
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
        user32.PostMessageW(hwnd, WM_QUIT, 0, 0)
        return 1

    wrapper = holder["wrapper"]
    player = mod.MPV(wid=str(wrapper), input_default_bindings=False,
                     input_vo_keyboard=False, keep_open="yes", sub_auto="no",
                     sid="no")
    player.loadfile(args.media)
    player.pause = False
    time.sleep(args.wait)

    def prop(name):
        try:
            return getattr(player, name)
        except Exception as exc:  # noqa: BLE001
            return {"error": f"{type(exc).__name__}: {exc}"}

    report["props"] = {
        "currentVo": prop("current-vo"),
        "voConfigured": prop("vo-configured"),
        "hwdec": prop("hwdec"),
        "width": prop("width"),
        "height": prop("height"),
        "dwidth": prop("dwidth"),
        "dheight": prop("dheight"),
        "pause": prop("pause"),
        "timePos": prop("time-pos"),
        "containerFps": prop("container-fps"),
    }

    # L1：解码帧落盘
    frame_path = os.path.join(args.shots_dir, "mpv_spike_decoded_frame.png")
    l1: dict = {"shot": frame_path}
    try:
        player.command("screenshot-to-file", frame_path, "video")
        time.sleep(0.5)
        from PIL import Image  # type: ignore
        l1["analysis"] = _analyze(Image.open(frame_path).convert("RGB"))
    except Exception as exc:  # noqa: BLE001
        l1["error"] = f"{type(exc).__name__}: {exc}"
    report["layerDecoded"] = l1

    rc = _rect(hwnd)
    report["hostRect"] = rc

    # 枚举子窗
    children = []

    def enum_child(child, _lp):
        c = _rect(child)
        buf = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(child, buf, 256)
        children.append({"hwnd": int(child), "className": buf.value,
                         "rectScreen": c,
                         "visible": bool(user32.IsWindowVisible(child))})
        return True

    user32.EnumChildWindows.argtypes = [wt.HWND, ctypes.WINFUNCTYPE(
        wt.BOOL, wt.HWND, wt.LPARAM), wt.LPARAM]
    user32.EnumChildWindows(hwnd, ctypes.WINFUNCTYPE(
        wt.BOOL, wt.HWND, wt.LPARAM)(enum_child), 0)
    report["children"] = children

    def pw_target(name, target, r):
        path = os.path.join(args.shots_dir, f"mpv_spike_{name}_print.png")
        shot = _grab(target, 0, 0, r["w"], r["h"], path, print_window=True)
        try:
            from PIL import Image  # type: ignore
            shot["analysis"] = _analyze(Image.open(path).convert("RGB"))
        except Exception as exc:  # noqa: BLE001
            shot["error"] = f"{type(exc).__name__}: {exc}"
        return shot

    # L2：PrintWindow 逐级抓（host / wrapper / mpv 孙窗），定位表面画在哪一层。
    report["layerPrintWindow"] = {
        "host": pw_target("host", hwnd, rc),
        "wrapper": pw_target("wrapper", wrapper, _rect(wrapper)),
    }
    for idx, c in enumerate(children):
        report["layerPrintWindow"][f"child{idx}"] = pw_target(
            f"child{idx}", c["hwnd"], c["rectScreen"])

    # L3：BitBlt 整屏对应区域（先置顶，避免被其他窗口遮挡造成假阴性）。
    user32.SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0001 | 0x0002)  # TOPMOST|NOMOVE|NOSIZE
    time.sleep(0.3)
    rc = _rect(hwnd)
    blit_path = os.path.join(args.shots_dir, "mpv_spike_host_bitblt.png")
    blit = _grab(hwnd, rc["x"], rc["y"], rc["w"], rc["h"], blit_path)
    try:
        from PIL import Image  # type: ignore
        blit["analysis"] = _analyze(Image.open(blit_path).convert("RGB"))
    except Exception as exc:  # noqa: BLE001
        blit["error"] = f"{type(exc).__name__}: {exc}"
    report["layerBitBlt"] = blit
    user32.SetWindowPos(hwnd, -2, 0, 0, 0, 0, 0x0001 | 0x0002)  # NOTOPMOST

    if args.hold > 0:
        report["heldForSec"] = args.hold
        user32.SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0001 | 0x0002)  # TOPMOST
        user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        time.sleep(args.hold)

    try:
        player.terminate()
    except Exception:  # noqa: BLE001
        pass
    user32.PostMessageW(hwnd, WM_QUIT, 0, 0)
    t.join(timeout=2.0)

    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    pw_summary = {k: v.get("analysis", {}).get("barPx")
                  for k, v in report["layerPrintWindow"].items()}
    print(json.dumps({"ok": True, "out": args.out,
                      "l1": l1.get("analysis", {}).get("barPx"),
                      "pw": pw_summary,
                      "blit": blit.get("analysis", {}).get("barPx")},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
