# -*- coding: utf-8 -*-
# @version 4.22.5

"""U-07 系统级 Win32 探针（独立可复跑，非生产；不进 build/tsconfig）。

子命令（全部 ctypes 直调 user32/gdi32/kernel32，免 pywin32；PIL 仅用于可选像素分析）：

* ``probe``：Electron + 真 daemon 起好之后由主进程拉起。
  - 进程 DPI 感知声明（PER_MONITOR_V2 → shcore → legacy 逐级回退）；
  - ``SendInput`` 系统级左键点击视频区中心 + 系统级 Space（``--no-input`` 时跳过）；
  - ``GetForegroundWindow`` + ``GetWindowThreadProcessId`` 判定前台是否仍是 Electron；
  - ``GetWindowRect`` / ``MapWindowPoints`` / ``ClientToScreen`` 读宿主与子窗口物理 rect；
  - 屏幕 DC ``BitBlt`` 截图（视频区 + 接缝特写），GDI+ 编码 PNG；
  - 接缝像素分析：四边缘实测-期望偏差 + 边缘内外 1px 条带颜色（PIL，缺失则记 null）；
  - 进程表快照（electron / python / pythonw 计数与 PID）。

* ``closed-check``：daemon quit 之后拉起。``IsWindow`` 确认子窗口销毁；
  daemon PID 存活；python / pythonw 残留计数。

* ``snapshot``：仅进程表快照（跑前 / 跑后收口用）。

输出：``--out`` 指定的 UTF-8 JSON（机器可读，供 u07-probe.js 合并进 verdict.json）。

用法（主进程编排；第三方复跑命令见 docs/round7/p6-u07-report.md）::

    python u07_probe.py probe --hwnd <dec> --child-hwnd <dec> \
        --electron-pid <dec> --daemon-pid <dec> --phase dpr1 \
        --shots-dir <dir> --out <json> --expected-rect <json> \
        [--no-input] [--suffix transparent|opaque] [--host-state transparent|opaque]

    python u07_probe.py closed-check --child-hwnd <dec> --daemon-pid <dec> --out <json>
    python u07_probe.py snapshot --out <json>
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
kernel32 = ctypes.windll.kernel32

# ------------------------------------------------------------------
# Win32 常量
# ------------------------------------------------------------------
INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
KEYEVENTF_KEYUP = 0x0002
VK_SPACE = 0x20
TH32CS_SNAPPROCESS = 0x00000002
SM_CXSCREEN = 0
SM_CYSCREEN = 1
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
SRCCOPY = 0x00CC0020


# ------------------------------------------------------------------
# 结构体
# ------------------------------------------------------------------
class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wt.LONG), ("dy", wt.LONG), ("mouseData", wt.DWORD),
                ("dwFlags", wt.DWORD), ("time", wt.DWORD),
                ("dwExtraInfo", ctypes.c_void_p)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wt.WORD), ("wScan", wt.WORD), ("dwFlags", wt.DWORD),
                ("time", wt.DWORD), ("dwExtraInfo", ctypes.c_void_p)]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wt.DWORD), ("u", _INPUTUNION)]


class POINT(ctypes.Structure):
    _fields_ = [("x", wt.LONG), ("y", wt.LONG)]


class RECT(ctypes.Structure):
    _fields_ = [("left", wt.LONG), ("top", wt.LONG),
                ("right", wt.LONG), ("bottom", wt.LONG)]


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [("dwSize", wt.DWORD), ("cntUsage", wt.DWORD),
                ("th32ProcessID", wt.DWORD),
                ("th32DefaultHeapID", ctypes.POINTER(wt.ULONG)),
                ("th32ModuleID", wt.DWORD), ("cntThreads", wt.DWORD),
                ("th32ParentProcessID", wt.DWORD), ("pcPriClassBase", wt.LONG),
                ("dwFlags", wt.DWORD), ("szExeFile", wt.WCHAR * 260)]


# ------------------------------------------------------------------
# 原型声明（64 位 HWND/HANDLE 必须显式 argtypes）
# ------------------------------------------------------------------
user32.GetWindowRect.restype = wt.BOOL
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(RECT)]
user32.MapWindowPoints.restype = ctypes.c_int
user32.MapWindowPoints.argtypes = [wt.HWND, wt.HWND,
                                   ctypes.POINTER(POINT), ctypes.c_uint]
user32.ClientToScreen.restype = wt.BOOL
user32.ClientToScreen.argtypes = [wt.HWND, ctypes.POINTER(POINT)]
user32.GetForegroundWindow.restype = wt.HWND
user32.GetForegroundWindow.argtypes = []
user32.SetForegroundWindow.restype = wt.BOOL
user32.SetForegroundWindow.argtypes = [wt.HWND]
user32.BringWindowToTop.restype = wt.BOOL
user32.BringWindowToTop.argtypes = [wt.HWND]
user32.SetWindowPos.restype = wt.BOOL
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int,
                                ctypes.c_int, ctypes.c_int, wt.UINT]
user32.ShowWindow.restype = wt.BOOL
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
kernel32.GetCurrentThreadId.restype = wt.DWORD
kernel32.GetCurrentThreadId.argtypes = []
kernel32.GetLastError.restype = wt.DWORD
kernel32.GetLastError.argtypes = []
user32.GetWindowThreadProcessId.restype = wt.DWORD
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
user32.GetWindowTextW.restype = ctypes.c_int
user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.GetClassNameW.restype = ctypes.c_int
user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
user32.IsWindow.restype = wt.BOOL
user32.IsWindow.argtypes = [wt.HWND]
user32.SetCursorPos.restype = wt.BOOL
user32.SetCursorPos.argtypes = [wt.LONG, wt.LONG]
user32.SendInput.restype = wt.UINT
user32.SendInput.argtypes = [wt.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
user32.GetDpiForWindow.restype = wt.UINT
user32.GetDpiForWindow.argtypes = [wt.HWND]
user32.GetDpiForSystem.restype = wt.UINT
user32.GetDpiForSystem.argtypes = []
user32.IsWindowVisible.restype = wt.BOOL
user32.IsWindowVisible.argtypes = [wt.HWND]
user32.GetWindowLongPtrW.restype = ctypes.c_void_p
user32.GetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int]
user32.EnumWindows.restype = wt.BOOL
user32.EnumWindows.argtypes = [ctypes.c_void_p, wt.LPARAM]
user32.GetDC.restype = wt.HDC
user32.GetDC.argtypes = [wt.HWND]
user32.ReleaseDC.restype = ctypes.c_int
user32.ReleaseDC.argtypes = [wt.HWND, wt.HDC]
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
kernel32.CreateToolhelp32Snapshot.restype = wt.HANDLE
kernel32.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
kernel32.Process32FirstW.restype = wt.BOOL
kernel32.Process32FirstW.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.restype = wt.BOOL
kernel32.Process32NextW.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.CloseHandle.restype = wt.BOOL
kernel32.CloseHandle.argtypes = [wt.HANDLE]
kernel32.OpenProcess.restype = wt.HANDLE
kernel32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
kernel32.WaitForSingleObject.restype = wt.DWORD
kernel32.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]


# ------------------------------------------------------------------
# DPI 感知（必须在创建任何窗口 / 取任何 rect 之前声明）
# ------------------------------------------------------------------
def declare_dpi_awareness() -> str:
    try:
        ctx = ctypes.c_void_p(-4)  # PER_MONITOR_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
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


# ------------------------------------------------------------------
# 进程表快照
# ------------------------------------------------------------------
def snapshot_processes() -> dict:
    counts: dict[str, int] = {}
    pids: dict[str, list[int]] = {}
    own = os.getpid()
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == wt.HANDLE(-1).value:
        return {"error": "CreateToolhelp32Snapshot failed",
                "counts": {}, "pids": {}}
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            name = entry.szExeFile.lower()
            if entry.th32ProcessID != own:  # 排除探针自身，避免把自己计成残留
                counts[name] = counts.get(name, 0) + 1
                pids.setdefault(name, []).append(entry.th32ProcessID)
            ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snap)
    watch = ("electron.exe", "python.exe", "pythonw.exe")
    return {
        "counts": {w: counts.get(w, 0) for w in watch},
        "pids": {w: pids.get(w, []) for w in watch},
        "total": sum(counts.values()),
    }


def pid_alive(pid: int) -> bool | None:
    if not pid:
        return None
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return False
    try:
        return kernel32.WaitForSingleObject(h, 0) != 0x00000102  # WAIT_TIMEOUT
    finally:
        kernel32.CloseHandle(h)


# ------------------------------------------------------------------
# 窗口几何
# ------------------------------------------------------------------
def _rect_of(hwnd) -> dict | None:
    rc = RECT()
    if not hwnd or not user32.GetWindowRect(wt.HWND(hwnd), ctypes.byref(rc)):
        return None
    return {"x": rc.left, "y": rc.top,
            "w": rc.right - rc.left, "h": rc.bottom - rc.top}


def _points(hwnd_from, hwnd_to) -> dict | None:
    """MapWindowPoints：两点 (左上, 右下) 映射到目标窗口坐标系。"""
    if not hwnd_from:
        return None
    rc = _rect_of(hwnd_from)
    if rc is None:
        return None
    pts = (POINT * 2)(POINT(rc["x"], rc["y"]),
                      POINT(rc["x"] + rc["w"], rc["y"] + rc["h"]))
    user32.MapWindowPoints(wt.HWND(hwnd_from), wt.HWND(hwnd_to), pts, 2)
    return {"x": pts[0].x, "y": pts[0].y,
            "w": pts[1].x - pts[0].x, "h": pts[1].y - pts[0].y}


def _exstyle(hwnd) -> dict:
    GWL_EXSTYLE = -20
    WS_EX_TOPMOST = 0x00000008
    WS_EX_TRANSPARENT = 0x00000020
    WS_EX_LAYERED = 0x00080000
    WS_EX_TOOLWINDOW = 0x00000080
    WS_EX_APPWINDOW = 0x00040000
    raw = user32.GetWindowLongPtrW(wt.HWND(hwnd), GWL_EXSTYLE)
    val = ctypes.cast(raw, ctypes.c_void_p).value or 0
    return {"raw": hex(val),
            "topmost": bool(val & WS_EX_TOPMOST),
            "transparent": bool(val & WS_EX_TRANSPARENT),
            "layered": bool(val & WS_EX_LAYERED),
            "toolWindow": bool(val & WS_EX_TOOLWINDOW),
            "appWindow": bool(val & WS_EX_APPWINDOW)}


def window_stack(target_hwnd) -> dict:
    """EnumWindows 按 Z-order（最上在前）枚举可见顶层窗，定位目标窗排位。"""
    rows: list[dict] = []
    WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

    def _cb(hwnd, _lparam):
        if not user32.IsWindowVisible(wt.HWND(hwnd)):
            return True
        rc = _rect_of(hwnd)
        if not rc or (rc["w"] <= 0 or rc["h"] <= 0):
            return True
        pid = wt.DWORD(0)
        user32.GetWindowThreadProcessId(wt.HWND(hwnd), ctypes.byref(pid))
        title = ctypes.create_unicode_buffer(256)
        cls = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(wt.HWND(hwnd), title, 256)
        user32.GetClassNameW(wt.HWND(hwnd), cls, 256)
        rows.append({"hwnd": int(hwnd), "pid": pid.value, "title": title.value,
                     "className": cls.value, "rect": rc,
                     "topmost": _exstyle(hwnd)["topmost"]})
        return True

    user32.EnumWindows(WNDENUMPROC(_cb), 0)
    target_idx = next((i for i, r in enumerate(rows)
                       if r["hwnd"] == int(target_hwnd)), -1)
    return {"order": "topmost-first", "count": len(rows),
            "targetIndex": target_idx, "windows": rows}


def geom(host_hwnd, child_hwnd) -> dict:
    host_screen = _rect_of(host_hwnd)
    child_window = _rect_of(child_hwnd)
    # 主口径：同一调用方感知空间下，GetWindowRect 差值即父客户区坐标
    # （daemon 进程未声明 DPI 感知，跨感知 MapWindowPoints 会被系统缩放放大，
    #  仅作诊断保留，不参与相等判定）。
    child_in_host = None
    if host_screen and child_window:
        child_in_host = {
            "x": child_window["x"] - host_screen["x"],
            "y": child_window["y"] - host_screen["y"],
            "w": child_window["w"], "h": child_window["h"],
        }
    origin = POINT(0, 0)
    user32.ClientToScreen(wt.HWND(host_hwnd), ctypes.byref(origin))
    return {
        "hostWindowRect": host_screen,
        "hostClientOriginScreen": {"x": origin.x, "y": origin.y},
        "childWindowRect": child_window,
        "childScreenRectMapped": _points(child_hwnd, None),
        "childInHostClientMapped": _points(child_hwnd, host_hwnd),
        "childInHostClient": child_in_host,
        "childIsWindow": bool(user32.IsWindow(wt.HWND(child_hwnd))),
        "hostVisible": bool(user32.IsWindowVisible(wt.HWND(host_hwnd))),
        "childVisible": bool(user32.IsWindowVisible(wt.HWND(child_hwnd))),
        "hostExStyle": _exstyle(host_hwnd),
        "childExStyle": _exstyle(child_hwnd),
        "dpiHost": user32.GetDpiForWindow(wt.HWND(host_hwnd)),
        "dpiSystem": user32.GetDpiForSystem(),
    }


def foreground_info() -> dict:
    h = user32.GetForegroundWindow()
    if not h:
        return {"hwnd": 0, "pid": 0, "tid": 0, "title": "", "className": ""}
    pid = wt.DWORD(0)
    tid = user32.GetWindowThreadProcessId(wt.HWND(h), ctypes.byref(pid))
    title = ctypes.create_unicode_buffer(256)
    cls = ctypes.create_unicode_buffer(256)
    user32.GetWindowTextW(wt.HWND(h), title, 256)
    user32.GetClassNameW(wt.HWND(h), cls, 256)
    return {"hwnd": int(h), "pid": pid.value, "tid": tid,
            "title": title.value, "className": cls.value}


def force_foreground(hwnd) -> dict:
    """把目标窗拉到前台：AttachThreadInput + topmost + SetForegroundWindow。
    不再合成 ALT 击键（会与系统快捷键串扰、误开开始菜单，污染键盘归属证据）。"""
    SWP_NOMOVE = 0x0002
    SWP_NOSIZE = 0x0001
    HWND_TOP = 0
    HWND_TOPMOST = -1
    HWND_NOTOPMOST = -2
    SW_RESTORE = 9
    u = user32
    cur_tid = kernel32.GetCurrentThreadId()
    fg = u.GetForegroundWindow()
    fg_tid = u.GetWindowThreadProcessId(fg, None)
    own_tid = u.GetWindowThreadProcessId(wt.HWND(hwnd), None)
    u.AttachThreadInput.argtypes = [wt.DWORD, wt.DWORD, wt.BOOL]
    u.AttachThreadInput.restype = wt.BOOL
    attached_fg = bool(u.AttachThreadInput(fg_tid, cur_tid, True)) if fg_tid else False
    attached_own = bool(u.AttachThreadInput(own_tid, cur_tid, True)) if own_tid else False
    err_sf = 0
    try:
        u.ShowWindow(wt.HWND(hwnd), SW_RESTORE)
        u.SetWindowPos(wt.HWND(hwnd), wt.HWND(HWND_TOPMOST), 0, 0, 0, 0,
                       SWP_NOMOVE | SWP_NOSIZE)
        u.BringWindowToTop(wt.HWND(hwnd))
        if not u.SetForegroundWindow(wt.HWND(hwnd)):
            err_sf = kernel32.GetLastError()
    except OSError:
        err_sf = kernel32.GetLastError()
    if attached_own:
        u.AttachThreadInput(own_tid, cur_tid, False)
    if attached_fg:
        u.AttachThreadInput(fg_tid, cur_tid, False)
    time.sleep(0.3)
    info = foreground_info()
    info["attachFgThread"] = attached_fg
    info["attachOwnThread"] = attached_own
    info["setForegroundLastError"] = err_sf
    return info


# ------------------------------------------------------------------
# 系统级输入（SendInput，非 sendInputEvent）
# ------------------------------------------------------------------
def send_left_click(x: int, y: int) -> dict:
    user32.SetCursorPos(int(x), int(y))
    time.sleep(0.15)
    down = INPUT(INPUT_MOUSE, _INPUTUNION(
        mi=MOUSEINPUT(0, 0, 0, MOUSEEVENTF_LEFTDOWN, 0, None)))
    up = INPUT(INPUT_MOUSE, _INPUTUNION(
        mi=MOUSEINPUT(0, 0, 0, MOUSEEVENTF_LEFTUP, 0, None)))
    n1 = user32.SendInput(1, ctypes.byref(down), ctypes.sizeof(INPUT))
    n2 = user32.SendInput(1, ctypes.byref(up), ctypes.sizeof(INPUT))
    time.sleep(0.4)
    return {"x": int(x), "y": int(y), "downInjected": int(n1),
            "upInjected": int(n2), "method": "SendInput"}


def send_key(vk: int) -> dict:
    down = INPUT(INPUT_KEYBOARD, _INPUTUNION(
        ki=KEYBDINPUT(vk, 0, 0, 0, None)))
    up = INPUT(INPUT_KEYBOARD, _INPUTUNION(
        ki=KEYBDINPUT(vk, 0, KEYEVENTF_KEYUP, 0, None)))
    n1 = user32.SendInput(1, ctypes.byref(down), ctypes.sizeof(INPUT))
    n2 = user32.SendInput(1, ctypes.byref(up), ctypes.sizeof(INPUT))
    time.sleep(0.3)
    return {"vk": vk, "downInjected": int(n1), "upInjected": int(n2),
            "method": "SendInput"}


# ------------------------------------------------------------------
# 截图（屏幕 DC BitBlt + GDI+ PNG，免 PIL 编码）
# ------------------------------------------------------------------
def _gdiplus_save_hbitmap(hbitmap, path: str, w: int, h: int) -> bool:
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
        if gdiplus.GdipCreateBitmapFromHBITMAP(ctypes.c_void_p(hbitmap), None,
                                               ctypes.byref(image)) == 0:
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


def screen_crop(x: int, y: int, w: int, h: int, path: str) -> dict:
    sw = user32.GetSystemMetrics(SM_CXSCREEN)
    sh = user32.GetSystemMetrics(SM_CYSCREEN)
    x = max(0, min(x, sw - 1))
    y = max(0, min(y, sh - 1))
    w = max(1, min(w, sw - x))
    h = max(1, min(h, sh - y))
    hdc_screen = user32.GetDC(None)
    mem = gdi32.CreateCompatibleDC(hdc_screen)
    bmp = gdi32.CreateCompatibleBitmap(hdc_screen, w, h)
    old = gdi32.SelectObject(mem, bmp)
    gdi32.BitBlt(mem, 0, 0, w, h, hdc_screen, x, y, SRCCOPY)
    ok = _gdiplus_save_hbitmap(bmp, path, w, h)
    gdi32.SelectObject(mem, old)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(None, hdc_screen)
    return {"path": path, "x": x, "y": y, "w": w, "h": h, "saved": bool(ok)}


# ------------------------------------------------------------------
# 接缝像素分析（PIL；只采我们自己窗口矩形邻域，不混入桌面/游戏背景）
# ------------------------------------------------------------------
def _strip_mean(img, px, x0, y0, x1, y1):
    cw, ch = img.size
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(cw, x1), min(ch, y1)
    if x1 <= x0 or y1 <= y0:
        return None
    rs = gs = bs = n = 0
    for yy in range(y0, y1):
        for xx in range(x0, x1):
            r, g, b = px[xx, yy]
            rs += r; gs += g; bs += b; n += 1
    if not n:
        return None
    return {"r": round(rs / n), "g": round(gs / n),
            "b": round(bs / n), "n": n}


def _dist(a, b):
    if not a or not b:
        return None
    return round(((a["r"] - b["r"]) ** 2 + (a["g"] - b["g"]) ** 2 +
                  (a["b"] - b["b"]) ** 2) ** 0.5, 1)


def seam_pixel_analysis(host_screen: dict, child_screen: dict,
                        expected_screen: dict, host_state: str,
                        full_path: str, zoom_path: str) -> dict:
    """窗内接缝测量：四向外/内 1px 条带均值、距离、同族判定 + 20× 放大特写。

    条带只在宿主窗矩形与子窗矩形邻域内取样；边界外 1px 仍属我们自己的
    页面区域，不混入桌面/游戏背景。同族阈值 RGB 欧氏距离 ≤ 60。
    """
    result: dict = {"edgeGapPx": None, "edges": None, "pil": False,
                    "zoomPath": zoom_path}
    if not child_screen or not expected_screen:
        return result
    result["edgeGapPx"] = {
        "top": child_screen["y"] - expected_screen["y"],
        "left": child_screen["x"] - expected_screen["x"],
        "right": (child_screen["x"] + child_screen["w"]) -
                 (expected_screen["x"] + expected_screen["w"]),
        "bottom": (child_screen["y"] + child_screen["h"]) -
                  (expected_screen["y"] + expected_screen["h"]),
    }
    try:
        from PIL import Image  # type: ignore
        result["pil"] = True
        img = Image.open(full_path).convert("RGB")
        px = img.load()
        cx, cy, cw, ch = (child_screen["x"], child_screen["y"],
                          child_screen["w"], child_screen["h"])
        host_rc = host_screen or {}
        hx, hy = host_rc.get("x", 0), host_rc.get("y", 0)
        hw, hh = host_rc.get("w", 0), host_rc.get("h", 0)
        span = min(60, cw)
        span_v = min(60, ch)

        def clip_y(y):
            return max(hy, min(hy + hh - 1, y)) if hh else y

        def clip_x(x):
            return max(hx, min(hx + hw - 1, x)) if hw else x

        edges: dict[str, dict] = {}
        # 内侧参考条跳过 2px 红框（DOM 标记边框），取 3px 深处画面像素。
        edges["top"] = {
            "outside": _strip_mean(img, px, cx, clip_y(cy - 1),
                                   cx + span, clip_y(cy)),
            "inside": _strip_mean(img, px, cx, cy + 3, cx + span, cy + 4),
        }
        edges["bottom"] = {
            "inside": _strip_mean(img, px, cx, cy + ch - 4,
                                  cx + span, cy + ch - 3),
            "outside": _strip_mean(img, px, cx, clip_y(cy + ch),
                                   cx + span, clip_y(cy + ch) + 1),
        }
        edges["left"] = {
            "outside": _strip_mean(img, px, clip_x(cx - 1), cy,
                                   clip_x(cx), cy + span_v),
            "inside": _strip_mean(img, px, cx + 3, cy, cx + 4, cy + span_v),
        }
        edges["right"] = {
            "inside": _strip_mean(img, px, cx + cw - 4, cy,
                                  cx + cw - 3, cy + span_v),
            "outside": _strip_mean(img, px, clip_x(cx + cw), cy,
                                   clip_x(cx + cw) + 1, cy + span_v),
        }
        max_dev = 0.0
        for name, e in edges.items():
            d = _dist(e["outside"], e["inside"])
            e["distance"] = d
            e["sameFamily"] = (d is not None and d <= 60)
            if d is not None:
                max_dev = max(max_dev, d)
        result["edges"] = edges
        result["maxEdgeDistance"] = round(max_dev, 1)

        zx, zy = max(hx, cx - 10), max(hy, cy - 10)
        zw, zh = min(90, img.size[0] - zx), min(40, img.size[1] - zy)
        if zw > 1 and zh > 1:
            band = img.crop((zx, zy, zx + zw, zy + zh))
            band = band.resize((zw * 20, zh * 20), Image.NEAREST)
            band.save(zoom_path)
            result["zoomSaved"] = True
            result["zoomSource"] = {"x": zx, "y": zy, "w": zw, "h": zh,
                                    "scale": 20}
    except Exception as exc:  # noqa: BLE001
        result["pil"] = False
        result["error"] = f"{type(exc).__name__}: {exc}"
    return result


# ------------------------------------------------------------------
# 子命令：probe
# ------------------------------------------------------------------
def cmd_probe(args) -> int:
    dpi_mode = declare_dpi_awareness()
    host = int(args.hwnd, 0)
    child = int(args.child_hwnd, 0)
    electron_pid = int(args.electron_pid, 0)
    expected = json.loads(args.expected_rect) if args.expected_rect else None
    suffix = f"_{args.suffix}" if args.suffix else ""
    prefix = args.tag or args.phase

    before = snapshot_processes()
    fg_before = foreground_info()
    g0 = geom(host, child)

    click = None
    control_click = None
    space = None
    fg_after_click = None
    fg_after_control = None
    fg_after_key = None
    fg_after_force = None
    if not args.no_input:
        fg_after_force = force_foreground(host)
        # 点击口径：childWindowRect（GetWindowRect 屏幕坐标，与全屏 BitBlt 截图
        # 1:1 对齐，已用截图像素核验）；MapWindowPoints 跨感知结果仅作诊断。
        cr = g0["childWindowRect"]
        if cr and cr["w"] > 0:
            cx = cr["x"] + cr["w"] // 2
            cy = cr["y"] + cr["h"] // 2
            click = send_left_click(cx, cy)
            click["clickBasis"] = "childWindowRect"
            click["rect"] = cr
        else:
            click = {"error": "child window rect unavailable", "method": "SendInput"}
        fg_after_click = foreground_info()
        # 对照点击：侧栏中部（宿主客户区左侧 110px、纵向 350px），非子窗覆盖区。
        hr = g0["hostWindowRect"]
        if hr:
            sx = hr["x"] + 110
            sy = hr["y"] + 350
            control_click = send_left_click(sx, sy)
            control_click["clickBasis"] = "sidebar-control"
            control_click["rect"] = hr
        fg_after_control = foreground_info()
        space = send_key(VK_SPACE)
        fg_after_key = foreground_info()

    g1 = geom(host, child)
    stack = window_stack(host)

    shots: dict[str, dict] = {}
    full_path = os.path.join(
        args.shots_dir, f"p6_u07_{prefix}{suffix}_full.png")
    sw = user32.GetSystemMetrics(SM_CXSCREEN)
    sh = user32.GetSystemMetrics(SM_CYSCREEN)
    shots["full"] = screen_crop(0, 0, sw, sh, full_path)
    # 裁剪口径：childWindowRect 屏幕坐标（与全屏截图 1:1，已像素核验）
    cr = g1["childWindowRect"] or g0["childWindowRect"]
    seam = None
    click_pixel = None
    if cr and cr["w"] > 0:
        margin = 24
        video_path = os.path.join(
            args.shots_dir, f"p6_u07_{prefix}{suffix}_video.png")
        shots["video"] = screen_crop(
            cr["x"] - margin, cr["y"] - margin,
            cr["w"] + margin * 2, cr["h"] + margin * 2, video_path)
        zoom_path = os.path.join(
            args.shots_dir, f"p6_u07_{prefix}{suffix}_seam_zoom.png")
        # 点击点像素核验：中心像素 RGB，确认落在 mpv 画面（彩条）而非背景。
        try:
            from PIL import Image  # type: ignore
            img = Image.open(full_path).convert("RGB")
            px = img.load()
            pcx = cr["x"] + cr["w"] // 2
            pcy = cr["y"] + cr["h"] // 2
            r, g, b = px[pcx, pcy]
            click_pixel = {"x": pcx, "y": pcy, "r": r, "g": g, "b": b,
                           "colorful": (max(r, g, b) - min(r, g, b)) > 25}
        except Exception as exc:  # noqa: BLE001
            click_pixel = {"error": f"{type(exc).__name__}: {exc}"}

    geom_check = None
    expected_screen = None
    if expected and g1["childInHostClient"]:
        actual = g1["childInHostClient"]
        geom_check = {
            "expected": expected,
            "actual": actual,
            "equal": (actual["x"] == expected["x"] and actual["y"] == expected["y"]
                      and actual["w"] == expected["w"] and actual["h"] == expected["h"]),
            "diff": {k: actual[k] - expected[k] for k in ("x", "y", "w", "h")},
        }
        host_rc = g1["hostWindowRect"]
        expected_screen = {"x": host_rc["x"] + expected["x"],
                           "y": host_rc["y"] + expected["y"],
                           "w": expected["w"], "h": expected["h"]}
        # 落屏断言：子窗右下不得超出物理屏边界（探针 per-monitor-v2，SM 为物理像素）。
        if cr:
            on_screen = (cr["x"] >= 0 and cr["y"] >= 0 and
                         cr["x"] + cr["w"] <= sw and cr["y"] + cr["h"] <= sh)
            geom_check["onScreen"] = bool(on_screen)
            geom_check["screenBounds"] = {"w": sw, "h": sh}
            geom_check["childScreenRect"] = cr
        if cr:
            seam = seam_pixel_analysis(g1["hostWindowRect"], cr,
                                       expected_screen, args.host_state,
                                       full_path, zoom_path)

    result = {
        "command": "probe",
        "phase": args.phase,
        "hostState": args.host_state,
        "suffix": args.suffix,
        "noInput": bool(args.no_input),
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "dpiAwareness": dpi_mode,
        "hostHwnd": host,
        "childHwnd": child,
        "electronPid": electron_pid,
        "processBefore": before,
        "foregroundBefore": fg_before,
        "foregroundAfterForce": fg_after_force,
        "geomBefore": g0,
        "click": click,
        "controlClick": control_click,
        "foregroundAfterClick": fg_after_click,
        "foregroundAfterControl": fg_after_control,
        "foregroundMatchesElectron": (
            fg_after_click["pid"] == electron_pid if fg_after_click else None),
        "spaceKey": space,
        "foregroundAfterKey": fg_after_key,
        "geomAfter": g1,
        "windowStack": stack,
        "clickPixel": click_pixel,
        "geomCheck": geom_check,
        "expectedScreenRect": expected_screen,
        "seam": seam,
        "shots": shots,
        "media": args.media or None,
        "evidenceKind": "system-level SendInput (user32.SendInput); "
                         "DOM event log collected separately by Electron main",
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(json.dumps({"ok": True, "out": args.out,
                      "fgMatch": result["foregroundMatchesElectron"],
                      "geomEqual": geom_check and geom_check["equal"]},
                     ensure_ascii=False))
    return 0


# ------------------------------------------------------------------
# 子命令：closed-check / snapshot
# ------------------------------------------------------------------
def cmd_closed_check(args) -> int:
    declare_dpi_awareness()
    child = int(args.child_hwnd, 0)
    daemon_pid = int(args.daemon_pid, 0) if args.daemon_pid else 0
    after = snapshot_processes()
    result = {
        "command": "closed-check",
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "childHwnd": child,
        "childIsWindow": bool(user32.IsWindow(wt.HWND(child))),
        "daemonPid": daemon_pid,
        "daemonAlive": pid_alive(daemon_pid),
        "processAfter": after,
        "residualPython": after["counts"].get("python.exe", 0)
        + after["counts"].get("pythonw.exe", 0),
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(json.dumps({"ok": True, "out": args.out,
                      "childDestroyed": not result["childIsWindow"],
                      "residualPython": result["residualPython"]},
                     ensure_ascii=False))
    return 0


def cmd_snapshot(args) -> int:
    declare_dpi_awareness()
    result = {"command": "snapshot",
              "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
              "processes": snapshot_processes()}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(json.dumps({"ok": True, "out": args.out}, ensure_ascii=False))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="U-07 system-level Win32 probe")
    sub = ap.add_subparsers(dest="command", required=True)

    p1 = sub.add_parser("probe")
    p1.add_argument("--hwnd", required=True)
    p1.add_argument("--child-hwnd", required=True)
    p1.add_argument("--electron-pid", required=True)
    p1.add_argument("--daemon-pid", default="0")
    p1.add_argument("--phase", default="dpr1")
    p1.add_argument("--tag", default="")
    p1.add_argument("--shots-dir", required=True)
    p1.add_argument("--out", required=True)
    p1.add_argument("--expected-rect", default="")
    p1.add_argument("--media", default="")
    p1.add_argument("--no-input", action="store_true")
    p1.add_argument("--suffix", default="")
    p1.add_argument("--host-state", default="transparent")
    p1.set_defaults(func=cmd_probe)

    p2 = sub.add_parser("closed-check")
    p2.add_argument("--child-hwnd", required=True)
    p2.add_argument("--daemon-pid", default="0")
    p2.add_argument("--out", required=True)
    p2.set_defaults(func=cmd_closed_check)

    p3 = sub.add_parser("snapshot")
    p3.add_argument("--out", required=True)
    p3.set_defaults(func=cmd_snapshot)

    args = ap.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
