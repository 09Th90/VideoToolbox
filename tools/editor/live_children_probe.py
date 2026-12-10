# -*- coding: utf-8 -*-
# @version 4.22.5

"""P6-5 整机 live 复核 · 子窗口枚举探针（独立可复跑，非生产；不进 build/tsconfig）。

与 u07_probe.py 同源 Win32 口径，但只做一件事：枚举宿主顶层窗的直接 / 嵌套子窗口，
回读各自物理 rect（屏幕坐标 + 换算到宿主客户区坐标）、可见性、所属 PID / 类名，
供 Electron 编排脚本比对 mpv 子窗是否落在内容区矩形内。

DPI 口径：进程在任何取 rect 之前声明 Per-Monitor V2 感知（shcore → legacy 回退），
``GetWindowRect`` 读回的是物理像素；未声明感知时系统会把坐标虚拟化到 DIP，
与 ``round(CSS×dpr)`` 物理期望比对会得到半尺寸假阴性（P6-5 复核 B 项）。

用法::

    python live_children_probe.py --hwnd <dec> --out <json>
        [--expected-rect <json>] [--expected-screen-rect <json>]

输出 JSON：dpiAwareness、host rect、children[]（hwnd/pid/class/title/rectScreen/
rectInHost/visible）、expected 比对（客户区相对 + 屏幕坐标两套，逐分量 diff）。
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import sys

user32 = ctypes.windll.user32

WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)


class RECT(ctypes.Structure):
    _fields_ = [("left", wt.LONG), ("top", wt.LONG),
                ("right", wt.LONG), ("bottom", wt.LONG)]


user32.GetWindowRect.restype = wt.BOOL
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(RECT)]
user32.GetWindowThreadProcessId.restype = wt.DWORD
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
user32.IsWindow.restype = wt.BOOL
user32.IsWindow.argtypes = [wt.HWND]
user32.GetParent.restype = wt.HWND
user32.GetParent.argtypes = [wt.HWND]
user32.IsWindowVisible.restype = wt.BOOL
user32.IsWindowVisible.argtypes = [wt.HWND]


def declare_dpi_awareness() -> str:
    """必须在创建任何窗口 / 取任何 rect 之前声明（u07_probe 同口径）。"""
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


def _rect_of(hwnd) -> dict | None:
    rc = RECT()
    if not user32.GetWindowRect(wt.HWND(hwnd), ctypes.byref(rc)):
        return None
    return {"x": rc.left, "y": rc.top,
            "w": rc.right - rc.left, "h": rc.bottom - rc.top}


def _enum_children(parent) -> list[int]:
    out: list[int] = []

    def _cb(hwnd, _lparam):
        out.append(int(hwnd))
        return True

    user32.EnumChildWindows(wt.HWND(parent), WNDENUMPROC(_cb), 0)
    return out


def _pid_of(hwnd) -> int:
    pid = wt.DWORD(0)
    user32.GetWindowThreadProcessId(wt.HWND(hwnd), ctypes.byref(pid))
    return pid.value


def _text(hwnd, getter) -> str:
    buf = ctypes.create_unicode_buffer(256)
    getter(wt.HWND(hwnd), buf, 256)
    return buf.value


def _diff(actual: dict | None, expected: dict | None) -> dict | None:
    if not actual or not expected:
        return None
    return {k: actual[k] - expected[k] for k in ("x", "y", "w", "h")}


GW_HWNDFIRST = 0
GW_HWNDLAST = 1
GW_HWNDNEXT = 2
GW_HWNDPREV = 3

user32.GetWindow.restype = wt.HWND
user32.GetWindow.argtypes = [wt.HWND, wt.UINT]


def _siblings_top_down(parent) -> list[int]:
    """直接子窗真实 Z 序（GW_HWNDFIRST 起 GW_HWNDNEXT），topmost 在前。"""
    out: list[int] = []
    h = user32.GetWindow(wt.HWND(parent), GW_HWNDFIRST)
    while h:
        out.append(int(h))
        h = user32.GetWindow(wt.HWND(h), GW_HWNDNEXT)
    return out


def _all_zero(diff: dict | None) -> bool | None:
    if not diff:
        return None
    return all(v == 0 for v in diff.values())


def _within_1px(diff: dict | None) -> bool | None:
    if not diff:
        return None
    return all(abs(v) <= 1 for v in diff.values())


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="P6-5 live child-window enumeration probe")
    ap.add_argument("--hwnd", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--expected-rect", default="",
                    help="客户区相对物理期望 {x,y,w,h}（round(CSS×dpr)）")
    ap.add_argument("--expected-screen-rect", default="",
                    help="屏幕坐标物理期望 {x,y,w,h}（host 屏幕原点 + 客户区偏移）")
    args = ap.parse_args(argv)

    dpi_mode = declare_dpi_awareness()

    host = int(args.hwnd, 0)
    host_rc = _rect_of(host)
    siblings_top_down = _siblings_top_down(host)
    rank = {hwnd: i for i, hwnd in enumerate(siblings_top_down)}
    # 按父窗分组的兄弟 Z 序（topmost=0）：用于比对 Chromium 表面窗与 mpv 兄弟窗相对层级。
    parent_rank: dict[int, dict[int, int]] = {}
    children_raw: list[dict] = []
    for hwnd in _enum_children(host):
        rc = _rect_of(hwnd)
        in_host = None
        if rc and host_rc:
            in_host = {"x": rc["x"] - host_rc["x"], "y": rc["y"] - host_rc["y"],
                       "w": rc["w"], "h": rc["h"]}
        cls = _text(hwnd, user32.GetClassNameW)
        title = _text(hwnd, user32.GetWindowTextW)
        parent_hwnd = int(user32.GetParent(wt.HWND(hwnd)))
        children_raw.append({
            "hwnd": hwnd, "pid": _pid_of(hwnd), "className": cls, "title": title,
            "parentHwnd": parent_hwnd, "rectScreen": rc, "rectInHost": in_host,
            "visible": bool(user32.IsWindowVisible(wt.HWND(hwnd))),
            "isWindow": bool(user32.IsWindow(wt.HWND(hwnd))),
        })
    parents = {c["parentHwnd"] for c in children_raw}
    for p in parents:
        sibs = _siblings_top_down(p)
        parent_rank[p] = {h: i for i, h in enumerate(sibs)}
    children: list[dict] = []
    for c in children_raw:
        c["zSiblingRank"] = parent_rank.get(c["parentHwnd"], {}).get(c["hwnd"])
        c["zSiblingTotal"] = len(parent_rank.get(c["parentHwnd"], {}))
        children.append(c)

    expected = json.loads(args.expected_rect) if args.expected_rect else None
    expected_screen = (json.loads(args.expected_screen_rect)
                       if args.expected_screen_rect else None)
    checks = []
    for child in children:
        diff_host = _diff(child["rectInHost"], expected)
        diff_screen = _diff(child["rectScreen"], expected_screen)
        checks.append({
            "hwnd": child["hwnd"],
            "className": child["className"],
            "equalSize": (child["rectInHost"] and expected and
                          child["rectInHost"]["w"] == expected["w"] and
                          child["rectInHost"]["h"] == expected["h"]),
            "positionWithin1Px": _within_1px(diff_host),
            "diffHost": diff_host,
            "diffScreen": diff_screen,
            "screenExactZero": _all_zero(diff_screen),
            "screenWithin1Px": _within_1px(diff_screen),
        })

    result = {
        "command": "children",
        "dpiAwareness": dpi_mode,
        "hostHwnd": host,
        "hostRect": host_rc,
        "expectedRect": expected,
        "expectedScreenRect": expected_screen,
        "childCount": len(children),
        "zOrderTopDown": siblings_top_down,
        "children": children,
        "checks": checks,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    print(json.dumps({"ok": True, "out": args.out,
                      "dpiAwareness": dpi_mode,
                      "childCount": len(children),
                      "screenExactZero": [c["screenExactZero"] for c in checks]},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
