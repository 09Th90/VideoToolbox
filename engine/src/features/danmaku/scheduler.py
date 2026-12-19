# -*- coding: utf-8 -*-
# @version 4.25.0
"""弹幕渲染的资源调度：拓扑探测 → workers / 线程 / 亲和性 / 优先级 / 编码器。

设计口径（都来自实测，不靠拍脑袋）：
* libass 单流约 400 fps，x265 alpha 是 CPU 瓶颈；笔记本上超过 6 路并行收益为负
  （8/10 路实测更慢，撞功耗墙），所以默认封顶 6。
* alpha 只能 libx265；NVENC 接受 yuva420p 但丢 alpha，所以 hevc 模式永不路由 GPU。
* 亲和性给每个 worker 2 个 P 核线程 + 1 个 E 核，是 24 核机器上 6 路并行的折中。
"""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
from ctypes import wintypes

IS_WIN = os.name == "nt"


# ------------------------------------------------------------------ 拓扑
def _windows_core_entries() -> list:
    """[(affinity_mask, efficiency_class)]；失败返回 []。

    走 GetLogicalProcessorInformationEx(RelationProcessorCore)，EfficiencyClass
    越大性能越高（Intel 混合架构：P=1，E=0）。
    """
    if not IS_WIN:
        return []
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        fn = kernel32.GetLogicalProcessorInformationEx
        fn.argtypes = [wintypes.DWORD, ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD)]
        fn.restype = wintypes.BOOL
        length = wintypes.DWORD(0)
        fn(0, None, ctypes.byref(length))
        if length.value <= 0:
            return []
        buf = ctypes.create_string_buffer(length.value)
        if not fn(0, buf, ctypes.byref(length)):
            return []
        out = []
        offset = 0
        raw = bytes(buf[:length.value])
        while offset + 8 <= len(raw):
            relationship = int.from_bytes(raw[offset:offset + 4], "little")
            size = int.from_bytes(raw[offset + 4:offset + 8], "little")
            if size <= 8:
                break
            if relationship == 0:  # RelationProcessorCore
                payload = raw[offset + 8: offset + size]
                eff = payload[1] if len(payload) > 1 else 0
                group_count = int.from_bytes(payload[22:24], "little") if len(payload) >= 24 else 1
                pos = 24
                for _ in range(max(1, group_count)):
                    if pos + 8 > len(payload):
                        break
                    mask = int.from_bytes(payload[pos:pos + 8], "little")
                    out.append((mask, eff))
                    pos += 16  # GROUP_AFFINITY: Mask(8)+Group(2)+Reserved(6)
            offset += size
        return out
    except Exception:  # noqa: BLE001
        return []


def topology() -> dict:
    """返回 {"physical":n,"p_threads":[…],"e_threads":[…],"logical":n,"source":…}。"""
    logical = os.cpu_count() or 8
    entries = _windows_core_entries()
    if entries:
        classes = sorted({eff for _m, eff in entries})
        p_class = classes[-1] if len(classes) > 1 else classes[0]
        p_threads, e_threads = [], []
        for mask, eff in entries:
            bits = [i for i in range(64) if mask >> i & 1]
            (p_threads if eff == p_class else e_threads).extend(bits)
        if p_threads:
            return {"physical": len(entries), "logical": logical,
                    "p_threads": sorted(p_threads), "e_threads": sorted(e_threads),
                    "source": "GetLogicalProcessorInformationEx"}
    # 回落：假设前一半逻辑核是带超线程的 P 核
    phys = max(1, logical // 2)
    return {"physical": phys, "logical": logical,
            "p_threads": list(range(0, min(logical, phys * 2))),
            "e_threads": list(range(phys * 2, logical)),
            "source": "fallback"}


# ------------------------------------------------------------------ 决策
def clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, value))


def plan(workers=None, format_name: str = "hevc", burn_encoder: str = "auto",
         affinity: bool = False, nice: str = "below", low_cpu: bool = False) -> dict:
    """给一次渲染任务定参数。workers=None/0 表示自动。

    ``affinity`` 默认 **关**：A/B 实测在同一台机器上绑核把 6 路吞吐从
    216.7 fps 打到 84 fps（-61%），因为 ffmpeg 单进程本来就吃 20 个逻辑核，
    硬绑 3 核等于自断算力。需要「后台不打扰」时再用 ``--affinity`` 打开。
    """
    topo = topology()
    phys = topo["physical"]
    # 默认 8 路：实测 8 路 × 3 线程 = 24 线程，ffmpeg 实际吃 18-19 核
    # （56-59% CPU），300s 片 100s（184.6 fps），是「CPU ≤60% + 1h ≤20min」
    # 唯一能同时压住两头的配置。6 路只有 144 fps、9 路开始抢核。
    default_workers = clamp(phys // 3, 2, 8)
    n = int(workers) if workers else default_workers
    n = clamp(n, 1, 12)

    pools = clamp(topo["logical"] // max(1, n), 2, 8)
    masks = []
    p_pool = topo["p_threads"]
    e_pool = topo["e_threads"]
    # 单进程不绑核（绑了反而把 32 线程的机器压到 3 核），多进程才做隔离
    if affinity and n > 1 and p_pool:
        for i in range(n):
            # 每个 worker：一个 P 核的两个线程（同核超线程）+ 一个 E 核线程
            base = (i * 2) % len(p_pool)
            mask = 1 << p_pool[base]
            if len(p_pool) > 1:
                mask |= 1 << p_pool[(base + 1) % len(p_pool)]
            if e_pool:
                mask |= 1 << e_pool[i % len(e_pool)]
            masks.append(mask)

    # 两种工作模式，实测都记在 docs/danmaku-backend-2026-12-14.md：
    # - 性能优先（low_cpu=False，对应 CLI 的 --fast）：threads=0，不限制 ffmpeg
    #   线程，让它按核数开满。6 路 191–217 fps、1h 片 17.4 min，整机 CPU 90%+。
    # - 低占用（low_cpu=True，CLI 默认）：每进程只给 N 个线程（1 滤镜 + N-1 WPP，
    #   且 frame-threads=1），把 CPU 压进 60%；8 路 193 fps、1h 片 18.6 min。
    #   两者物理上不可兼得：单进程 8 线程已经吃满 x265 的并行度（17 线程反而
    #   更慢），多进程要再快只能加线程，CPU 随即越过 60%。
    if low_cpu:
        threads = 8 if n <= 1 else max(3, pools - 1)
        if masks:
            threads = min(threads, max(3, bin(masks[0]).count("1")))
    else:
        threads = 0

    enc = (burn_encoder or "auto").lower()
    if format_name == "burn":
        if enc in ("auto", "nvenc", "hevc_nvenc") and has_encoder("hevc_nvenc"):
            encoder = "hevc_nvenc"
        else:
            encoder = "libx264"
    else:
        encoder = "libx265"  # alpha 只有 CPU 路径

    return {
        "workers": n,
        "pools": pools,
        "threads": threads,
        "affinity": masks,
        "affinity_enabled": bool(masks),
        "priority": nice if nice in ("idle", "below", "normal") else "below",
        "encoder": encoder,
        "topology": topo,
    }


_ENC_CACHE: dict = {}


def has_encoder(name: str) -> bool:
    if name in _ENC_CACHE:
        return _ENC_CACHE[name]
    ok = False
    try:
        from features.danmaku.service import tool  # 惰性，避免循环
    except Exception:  # noqa: BLE001
        tool = None
    try:
        exe = tool("ffmpeg") if tool else "ffmpeg"
        proc = subprocess.run([exe, "-hide_banner", "-encoders"],
                              capture_output=True, timeout=20,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        text = (proc.stdout or b"").decode("utf-8", "replace")
        ok = name in text
    except Exception:  # noqa: BLE001
        ok = False
    _ENC_CACHE[name] = ok
    return ok


# ------------------------------------------------------------------ 施加
_PRIO = {"idle": 0x40, "below": 0x4000, "normal": 0x20}  # IDLE/BELOW_NORMAL/NORMAL


def _kernel32():
    """带原型的 kernel32：不声明 argtypes 的话 64 位句柄会被截断。"""
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = ctypes.c_void_p
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.SetProcessAffinityMask.restype = wintypes.BOOL
    kernel32.SetProcessAffinityMask.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
    kernel32.SetPriorityClass.restype = wintypes.BOOL
    kernel32.SetPriorityClass.argtypes = [ctypes.c_void_p, wintypes.DWORD]
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    return kernel32


def apply_affinity(pid: int, mask: int) -> bool:
    if not IS_WIN or not mask:
        return False
    try:
        kernel32 = _kernel32()
        handle = kernel32.OpenProcess(0x1F0FFF, False, int(pid))
        if not handle:
            return False
        try:
            return bool(kernel32.SetProcessAffinityMask(handle, ctypes.c_size_t(mask)))
        finally:
            kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001
        return False


def apply_priority(pid: int, level: str) -> bool:
    if not IS_WIN:
        return False
    try:
        kernel32 = _kernel32()
        handle = kernel32.OpenProcess(0x1F0FFF, False, int(pid))
        if not handle:
            return False
        try:
            return bool(kernel32.SetPriorityClass(handle, _PRIO.get(level, 0x4000)))
        finally:
            kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001
        return False


def describe(planned: dict) -> str:
    topo = planned.get("topology") or {}
    return ("workers=%d pools=%d affinity=%s prio=%s encoder=%s topo=%s(P%d/E%d)"
            % (planned["workers"], planned["pools"],
               "on" if planned["affinity_enabled"] else "off",
               planned["priority"], planned["encoder"],
               topo.get("source", "?"),
               len(topo.get("p_threads") or []), len(topo.get("e_threads") or [])))