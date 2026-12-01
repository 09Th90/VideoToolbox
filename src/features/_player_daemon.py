# -*- coding: utf-8 -*-
# @version 3.4.0
"""_player_daemon —— 常驻 libmpv 播放子进程（Round7/I5 Phase 3 · P4）。

ADR-0003 §10（播放器冻结协议）的 Python 侧实现。由 TS 主进程直接
``python src/features/_player_daemon.py`` 拉起；**不进 agent_cli 注册表**
（P1 独占注册面）。本模块是唯一偏离「一次一进程」信封的常驻 daemon
（理由：播放有状态，ADR §10.3）。

架构（spike S1 胜出路径产品化，原型 ``data/tmp/spike/spike_s1_player.py``）::

    父进程（Electron 顶层 HWND / 测试用裸 Win32 窗口）
      └─ 本进程：ctypes CreateWindowExW 建 WS_CHILD 子窗口
           └─ 子窗口与消息泵同线程（跨进程 CreateWindowExW 要求父持续泵消息）
      └─ libmpv wid=子窗口 渲染
    控制：stdin/stdout JSON 行协议（显式 UTF-8，cp936 会炸中文路径）

协议（request / resp / event 三类帧，ADR §10.3/§10.5 字段表冻结）
---------------------------------------------------------------
* 请求（stdin 每行一个 JSON）::

    {"id":N,"op":"load","file":...}      # 加载并停帧（MpvPlayer.load 语义：pause→loadfile）
    {"id":N,"op":"play"}                 # pause=False
    {"id":N,"op":"pause","on":true}      # on 缺省 true；on:false 等价 play
    {"id":N,"op":"seek","ms":N,"exact":true}   # absolute+exact（hr-seek，打轴必需）
    {"id":N,"op":"step","n":1|-1}        # frame-step / frame-back-step ×|n|
    {"id":N,"op":"speed","rate":2.0}     # 倍速
    {"id":N,"op":"close"}                # stop（MpvPlayer.close_media 语义）
    {"id":N,"op":"rect","x":..,"y":..,"w":..,"h":..,"dpr":..}
                                         # 子窗口几何；**物理像素由 TS 侧算好传入**
                                         #（CSS×dpr），daemon 只做 SetWindowPos
    {"id":N,"op":"get","name":...}       # 别名 duration_ms/position_ms/fps/video_aspect
                                         # 走 MpvPlayer 同款语义；其余为 mpv 原生属性
    {"id":N,"op":"set","name":..,"value":..}
    {"id":N,"op":"cmd","args":[...]}     # mpv 原生命令直通
    {"id":N,"op":"quit"}
  兼容 spike 对端：键 ``cmd`` 等价 ``op``；``load`` 亦收 ``path``；``speed`` 亦收 ``v``。

* 响应（stdout 每行一个 JSON）::

    {"event":"resp","req":id,"ok":bool,"op":..,"result":..}   # 出错另有 "err"

* 事件（stdout）::

    ready  {child,parent,pid,getParentOk}   # 窗口 + MPV 均就绪后发（TS 以此放行首个 load）
    pos    {ms,pause}      # **40ms 节流**（ADR 冻结值；spike 是 100ms）；无媒体 ms=-1
    duration {ms}          # 变化才推；close 后推 0
    state  {pause}         # 变化才推
    fps    {fps}           # container-fps 变化才推；不可用 0.0
    aspect {aspect}        # video-params→osd-dimensions 三级回退（MpvPlayer.video_aspect）；变化才推
    bye                    # 收口完成（quit / stdin EOF / 致命错误都会发）

致命错误：stderr NDJSON（``{"fatal":...}``）+ stdout ``bye`` 后退出码 1；
mpv 日志 ``log_handler=None`` 不进 stdout 事件通道（ADR §10.3）。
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

# ---------------------------------------------------------------
# 路径：让 `from features._mpv_loader import load_mpv` 在以脚本方式
# 运行（含 python -I 隔离模式）时成立。
# ---------------------------------------------------------------
_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.dirname(_HERE)
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features._mpv_loader import load_mpv  # noqa: E402

# ===============================================================
# 0. Win32：64 位 HWND 必须全套显式 argtypes（spike 踩坑 L64-82）
# ===============================================================
WS_CHILD = 0x40000000
WS_VISIBLE = 0x10000000
WS_CLIPSIBLINGS = 0x04000000
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
HWND_TOP = 0
WM_CLOSE = 0x0010
WM_QUIT = 0x0012
WM_MOUSEACTIVATE = 0x0021
WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_SETCURSOR = 0x0020
WM_NCHITTEST = 0x0084
MA_NOACTIVATE = 3
HTCLIENT = 1
HTTRANSPARENT = -1

#: 调试鼠标消息名映射（仅 --debug-mouse / VT_DAEMON_MOUSE_LOG=1 时写 sidecar）。
_MOUSE_MSG_NAMES = {
    WM_MOUSEACTIVATE: "WM_MOUSEACTIVATE",
    WM_NCHITTEST: "WM_NCHITTEST",
    WM_LBUTTONDOWN: "WM_LBUTTONDOWN",
    WM_LBUTTONUP: "WM_LBUTTONUP",
    WM_MOUSEMOVE: "WM_MOUSEMOVE",
    WM_SETCURSOR: "WM_SETCURSOR",
}

_mouse_log_lock = threading.Lock()


def _mouse_emit(path, msg_name, x, y, wparam):
    """把一条鼠标消息追加到 sidecar JSONL（门控外绝不打开文件）。"""
    if not path:
        return
    try:
        with _mouse_log_lock:
            with open(path, "a", encoding="utf-8", buffering=1) as f:
                f.write(json.dumps(
                    {"t": round(time.time(), 4), "msg": msg_name,
                     "x": int(x), "y": int(y), "wparam": int(wparam)},
                    ensure_ascii=False) + "\n")
    except Exception:  # noqa: BLE001  诊断通道不影响播放主链路
        pass

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.windll.kernel32

WNDPROC_CB = ctypes.WINFUNCTYPE(
    ctypes.c_longlong, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
user32.DefWindowProcW.restype = ctypes.c_longlong
user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.CreateWindowExW.restype = wt.HWND
user32.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                                   ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                   ctypes.c_int, wt.HWND, wt.HMENU,
                                   wt.HINSTANCE, ctypes.c_void_p]
user32.RegisterClassExW.restype = wt.ATOM
user32.GetClassInfoExW.restype = wt.BOOL
gdi32.GetStockObject.restype = ctypes.c_void_p
user32.SetWindowPos.restype = wt.BOOL
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int,
                                ctypes.c_int, ctypes.c_int, wt.UINT]
user32.DestroyWindow.restype = wt.BOOL
user32.DestroyWindow.argtypes = [wt.HWND]
user32.GetMessageW.restype = ctypes.c_longlong
user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
user32.GetParent.restype = wt.HWND
user32.GetParent.argtypes = [wt.HWND]
user32.IsWindow.restype = wt.BOOL
user32.IsWindow.argtypes = [wt.HWND]
user32.PostMessageW.restype = wt.BOOL
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.PostThreadMessageW.restype = wt.BOOL
user32.PostThreadMessageW.argtypes = [wt.DWORD, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.GetWindowRect.restype = wt.BOOL
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
kernel32.GetModuleHandleW.restype = wt.HINSTANCE
kernel32.GetModuleHandleW.argtypes = [wt.LPCWSTR]
kernel32.GetCurrentThreadId.restype = wt.DWORD


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("style", wt.UINT),
                ("lpfnWndProc", WNDPROC_CB),
                ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
                ("hInstance", wt.HINSTANCE), ("hIcon", wt.HICON),
                ("hCursor", ctypes.c_void_p), ("hbrBackground", wt.HBRUSH),
                ("lpszMenuName", wt.LPCWSTR), ("lpszClassName", wt.LPCWSTR),
                ("hIconSm", wt.HICON)]


user32.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
user32.GetClassInfoExW.argtypes = [wt.HINSTANCE, wt.LPCWSTR,
                                   ctypes.POINTER(WNDCLASSEXW)]

_wndproc_ref = None  # 防 GC（spike L95：回调被回收 → 访问违例）


def make_child_window(parent_hwnd, x, y, w, h, black_bg=False,
                      mouse_log="", click_through=False):
    """在父窗口（可为跨进程的 Electron 顶层 HWND）下建原生子窗口。

    * 父窗口必须持续泵消息（跨进程 CreateWindowExW 的硬前提，spike 首轮
      dry-run 不泵消息直接挂死）；
    * ``WM_MOUSEACTIVATE → MA_NOACTIVATE``：点击视频区不抢键盘焦点（ADR §10.3）；
    * ``click_through=True``：``WM_NCHITTEST → HTTRANSPARENT``，命中测试穿透到
      父窗（DOM 可收到 pointerdown）；False 时走 DefWindowProc 默认 HTCLIENT，
      鼠标被子窗捕获（补丁前行为，供 U-07 对照取证）；
    * ``mouse_log`` 非空时把鼠标消息逐条写 sidecar JSONL（仅调试，门控默认关）；
    * 背景刷：GetStockObject(5)=NULL_BRUSH 不擦背景（默认），4=BLACK_BRUSH。
    """
    global _wndproc_ref
    hinst = kernel32.GetModuleHandleW(None)
    brush = gdi32.GetStockObject(4 if black_bg else 5)

    def _child_wndproc(h, m, wp, lp):
        if mouse_log and m in _MOUSE_MSG_NAMES:
            mx = ctypes.c_short(lp & 0xFFFF).value
            my = ctypes.c_short((lp >> 16) & 0xFFFF).value
            _mouse_emit(mouse_log, _MOUSE_MSG_NAMES[m], mx, my, wp)
        if m == WM_MOUSEACTIVATE:
            return MA_NOACTIVATE
        if m == WM_NCHITTEST and click_through:
            return HTTRANSPARENT
        return user32.DefWindowProcW(h, m, wp, lp)

    _wndproc_ref = WNDPROC_CB(_child_wndproc)
    cls = WNDCLASSEXW()
    cls.cbSize = ctypes.sizeof(WNDCLASSEXW)
    cls.style = 0
    cls.lpfnWndProc = _wndproc_ref
    cls.hInstance = hinst
    cls.hbrBackground = brush
    cls.lpszClassName = "VTPlayerDaemonChild"
    atom = user32.RegisterClassExW(ctypes.byref(cls))
    if not atom:
        # 已注册过（同进程重建）也能继续
        if user32.GetClassInfoExW(hinst, cls.lpszClassName, ctypes.byref(cls)) == 0:
            raise OSError("RegisterClassExW failed: %d" % ctypes.GetLastError())
    hwnd = user32.CreateWindowExW(
        0, cls.lpszClassName, "vt-player-daemon-child",
        WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        int(x), int(y), int(w), int(h),
        wt.HWND(parent_hwnd), None, hinst, None)
    if not hwnd:
        raise OSError("CreateWindowExW failed: %d" % ctypes.GetLastError())
    return hwnd


def move_child_window(hwnd, x, y, w, h):
    """子窗口几何同步（TS 侧已按 CSS×dpr 折成物理像素）。"""
    user32.SetWindowPos(wt.HWND(hwnd), wt.HWND(HWND_TOP),
                        int(x), int(y), int(w), int(h),
                        SWP_NOZORDER | SWP_NOACTIVATE)


def window_rect(hwnd):
    """GetWindowRect 快照（resp 回带，供对端校验几何生效）。"""
    rc = wt.RECT()
    if not user32.GetWindowRect(wt.HWND(hwnd), ctypes.byref(rc)):
        return None
    return {"x": int(rc.left), "y": int(rc.top),
            "w": int(rc.right - rc.left), "h": int(rc.bottom - rc.top)}


def message_pump():
    """子窗口所属线程的常驻消息泵（GetMessageW 返回 0 即 WM_QUIT 退出）。"""
    msg = wt.MSG()
    while True:
        r = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
        if r <= 0:
            break
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))


# ===============================================================
# 1. daemon 主体
# ===============================================================
POS_INTERVAL_MS = 40          # ADR §10.3 冻结值（spike 是 100ms，本轮收紧）


class PlayerDaemon:
    """libmpv 宿主：子窗口 + 消息泵线程 + stdin JSON 行循环。"""

    def __init__(self, args):
        self.parent_hwnd = args.parent_hwnd
        self.mpv_dir = args.mpv_dir
        self.width = args.width
        self.height = args.height
        self.vo = args.vo
        self.child = 0
        self.win_thread = None
        self.win_thread_id = 0

        # 调试鼠标日志（默认关；CLI --debug-mouse / env VT_DAEMON_MOUSE_LOG=1）。
        mouse_on = bool(getattr(args, "debug_mouse", False) or
                        os.environ.get("VT_DAEMON_MOUSE_LOG") == "1")
        self.mouse_log = (getattr(args, "mouse_log", "") or
                          os.environ.get("VT_DAEMON_MOUSE_LOG_FILE", "")) if mouse_on else ""
        if self.mouse_log:
            try:
                open(self.mouse_log, "a", encoding="utf-8").close()
            except Exception:  # noqa: BLE001
                pass
        # 命中穿透：产品默认开（HTTRANSPARENT）；--no-click-through 或
        # VT_DAEMON_CLICK_THROUGH=0 还原补丁前 HTCLIENT 行为（对照取证用）。
        force_off = bool(getattr(args, "no_click_through", False) or
                         os.environ.get("VT_DAEMON_CLICK_THROUGH") == "0")
        self.click_through = not force_off

        self.out_lock = threading.Lock()
        self.err_lock = threading.Lock()
        self.mpv_lock = threading.Lock()      # mpv 属性/命令访问统一持锁（spike L252）
        self.stop_flag = threading.Event()

        self.player = None
        self._media_gen = 0    # load/close 代际计数：poller 见到代际变化先推清零帧
        self._seen_gen = 0
        self._logf = None
        if args.log:
            self._logf = open(args.log, "a", encoding="utf-8", buffering=1)
            self._log("=== daemon pid=%d start parent=%s ==="
                      % (os.getpid(), args.parent_hwnd))

    # ---------- 输出通道 ----------
    def _log(self, line):
        if self._logf:
            self._logf.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), line))

    def _emit(self, obj):
        line = json.dumps(obj, ensure_ascii=False)
        with self.out_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        self._log("PY> " + line)

    def _err_ndjson(self, obj):
        """诊断帧只走 stderr，绝不污染 stdout 事件通道。"""
        line = json.dumps(obj, ensure_ascii=False)
        with self.err_lock:
            sys.stderr.write(line + "\n")
            sys.stderr.flush()
        self._log("ER> " + line)

    def fatal(self, msg, code=1):
        """致命错误兜底：stderr NDJSON + bye + 非零退出（任务书 §崩溃兜底）。"""
        self._err_ndjson({"fatal": msg})
        try:
            self._emit({"event": "bye", "fatal": msg})
        except Exception:  # noqa: BLE001
            pass
        self._close_log()
        return code

    def _close_log(self):
        if self._logf:
            try:
                self._logf.close()
            except Exception:  # noqa: BLE001
                pass
            self._logf = None

    # ---------- 生命周期 ----------
    def _setup_window(self):
        """子窗口与其消息泵同线程（spike L206-218）；创建完成即由该线程常驻泵。"""
        holder = {}
        created = threading.Event()

        def _window_thread():
            try:
                holder["hwnd"] = make_child_window(
                    self.parent_hwnd, 0, 0, self.width, self.height,
                    mouse_log=self.mouse_log, click_through=self.click_through)
            except Exception as e:  # noqa: BLE001
                holder["err"] = "%s: %s" % (type(e).__name__, e)
                created.set()
                return
            holder["tid"] = kernel32.GetCurrentThreadId()
            created.set()
            message_pump()

        self.win_thread = threading.Thread(target=_window_thread,
                                           name="window-pump", daemon=True)
        self.win_thread.start()
        if not created.wait(5.0):
            return "window create timeout (parent not pumping messages?)"
        if "err" in holder:
            return holder["err"]
        self.child = holder["hwnd"]
        self.win_thread_id = holder.get("tid", 0)
        return ""

    def _build_player(self):
        """MPV 参数照 ADR §10.3 / MpvPlayer.attach 逐字（log_handler=None）。"""
        mod, err = load_mpv(self.mpv_dir)
        if mod is None:
            return err
        kw = dict(
            wid=str(self.child),
            input_default_bindings=False,
            input_vo_keyboard=False,
            hr_seek="yes",
            keep_open="yes",
            sub_auto="no",
            sid="no",
            log_handler=None,   # mpv 日志不进 stdout 事件通道（ADR §10.3）
        )
        if self.vo:
            kw["vo"] = self.vo
        try:
            self.player = mod.MPV(**kw)
        except Exception as e:  # noqa: BLE001
            return "创建 MPV 实例失败：%s" % e
        # osc 是 mpv 内置 Lua 脚本开关，no-Lua 构建里不存在该选项
        #（MpvPlayer L332 同款容错）。
        try:
            self.player.osc = False
        except Exception:  # noqa: BLE001
            pass
        return ""

    # ---------- 状态轮询（事件推送，40ms 节流） ----------
    def _prop(self, name, default=None):
        """属性读取容错：无媒体时 mpv 属性不可用会抛 MpvError → 取缺省。"""
        try:
            with self.mpv_lock:
                return getattr(self.player, name)
        except Exception:  # noqa: BLE001
            return default

    def _video_aspect_locked(self):
        """MpvPlayer.video_aspect 三级回退（video-params→w/h→osd-dimensions）。"""
        try:
            vp = self.player.video_params
            if vp:
                a = vp.get("aspect")
                if a:
                    return float(a)
                vw, vh = vp.get("w") or 0, vp.get("h") or 0
                if vw and vh:
                    return float(vw) / float(vh)
        except Exception:  # noqa: BLE001
            pass
        try:
            d = self.player.osd_dimensions
            if d and d.get("w") and d.get("h"):
                return float(d["w"]) / float(d["h"])
        except Exception:  # noqa: BLE001
            pass
        return 0.0

    def _poller(self):
        """状态轮询线程：pos 40ms 节流（逐拍门控：每次 tick 从实际时刻再排
        40ms——Windows 定时器粒度会让单次 wait 超时到点误差 ±16ms，固定
        相位调度会让迟到 tick 把下一拍压缩到 ~31ms，实测确有发生）；
        duration/state/fps/aspect 变化才推。"""
        last = {"ms": None, "pause": None, "dur": None,
                "fps": None, "aspect": None}
        tick = POS_INTERVAL_MS / 1000.0
        next_tick = time.monotonic()
        while not self.stop_flag.is_set():
            now = time.monotonic()
            if now < next_tick:
                if self.stop_flag.wait(next_tick - now):
                    break
                continue
            next_tick = time.monotonic() + tick   # 门控先行：本拍间隔必然 ≥40ms
            try:
                tp = self._prop("time_pos")
                pz = self._prop("pause", False)
                dur = self._prop("duration")
                cfps = self._prop("container_fps")
                aspect = self._video_aspect_locked()
            except Exception:  # noqa: BLE001
                continue
            # load/close 会代际复位：新媒体的第一轮 tick 先推一组清零帧，
            # 之后再按变化推真实值（同文件重载 duration 不变也有确定帧序）。
            with self.mpv_lock:
                gen_changed = self._media_gen != self._seen_gen
                if gen_changed:
                    self._seen_gen = self._media_gen
            if gen_changed:
                last["dur"], last["fps"], last["aspect"] = 0, 0.0, 0.0
                self._emit({"event": "duration", "ms": 0})
                self._emit({"event": "fps", "fps": 0.0})
                self._emit({"event": "aspect", "aspect": 0.0})
            ms = int(round(float(tp) * 1000)) if tp is not None else -1
            pause = bool(pz)
            if pause != last["pause"]:
                last["pause"] = pause
                self._emit({"event": "state", "pause": pause})
            if ms != last["ms"] or pause != last["pause"]:
                last["ms"] = ms
                self._emit({"event": "pos", "ms": ms, "pause": pause})
            dms = int(round(float(dur) * 1000)) if dur else 0
            if dms != last["dur"]:
                last["dur"] = dms
                self._emit({"event": "duration", "ms": dms})
            fps = round(float(cfps), 4) if cfps else 0.0
            if fps != last["fps"]:
                last["fps"] = fps
                self._emit({"event": "fps", "fps": fps})
            asp = round(float(aspect), 4)
            if asp != last["aspect"]:
                last["aspect"] = asp
                self._emit({"event": "aspect", "aspect": asp})

    # ---------- get 属性别名（MpvPlayer 同款语义） ----------
    def _get_value(self, name):
        if name == "duration_ms":
            d = self._prop("duration")
            return int(round(float(d) * 1000)) if d else 0
        if name == "position_ms":
            tp = self._prop("time_pos")
            return max(0, int(round(float(tp) * 1000))) if tp is not None else 0
        if name == "fps":
            v = self._prop("container_fps")
            return float(v) if v else 25.0
        if name == "video_aspect":
            with self.mpv_lock:
                return self._video_aspect_locked()
        with self.mpv_lock:
            return getattr(self.player, name)

    # ---------- 命令分发 ----------
    def _op(self, o):
        """执行单个 op，返回 result（异常抛给外层转 resp err）。"""
        op = o.get("op") or o.get("cmd") or ""
        if op == "load":
            file = o.get("file") or o.get("path")
            if not file:
                raise ValueError("load requires file")
            # MpvPlayer.load 语义：先 pause 再 loadfile（默认不自动播）。
            # 代际计数让 poller 在新媒体首 tick 先推 duration/fps/aspect 清零帧。
            with self.mpv_lock:
                self.player.pause = True
                self.player.command("loadfile", file)
                self._media_gen += 1
            return {"file": file}
        if op == "play":
            with self.mpv_lock:
                self.player.pause = False
            return {"pause": False}
        if op == "pause":
            on = bool(o.get("on", True))
            with self.mpv_lock:
                self.player.pause = on
            return {"pause": on}
        if op == "seek":
            ms = max(0, int(o["ms"]))
            exact = bool(o.get("exact", True))
            # MpvPlayer.seek_ms：hr-seek 走 absolute+exact
            with self.mpv_lock:
                self.player.command("seek", ms / 1000.0,
                                    "absolute+exact" if exact else "absolute")
            return {"ms": ms, "exact": exact}
        if op == "step":
            n = int(o.get("n", 1))
            cmd = "frame-step" if n > 0 else "frame-back-step"
            with self.mpv_lock:
                for _ in range(abs(n)):
                    self.player.command(cmd)   # MpvPlayer.step_frame：出错即止
            return {"n": n}
        if op == "speed":
            v = float(o.get("rate", o.get("v")))
            with self.mpv_lock:
                self.player.speed = v
            return {"rate": v}
        if op == "close":
            with self.mpv_lock:
                self.player.command("stop")    # MpvPlayer.close_media
                self._media_gen += 1
            return {}
        if op == "rect":
            if not self.child:
                raise ValueError("rect requires child window")
            x, y, w, h = int(o["x"]), int(o["y"]), int(o["w"]), int(o["h"])
            move_child_window(self.child, x, y, w, h)
            return {"applied": {"x": x, "y": y, "w": w, "h": h},
                    "child_rect": window_rect(self.child),
                    "dpr": o.get("dpr")}
        if op == "get":
            name = o["name"]
            return {"name": name, "value": self._get_value(name)}
        if op == "set":
            with self.mpv_lock:
                setattr(self.player, o["name"], o["value"])
            return {"name": o["name"], "value": o["value"]}
        if op == "cmd":
            args = o["args"]
            with self.mpv_lock:
                self.player.command(*args)
            return {"args": args}
        if op == "quit":
            return {"quit": True}
        raise ValueError("unknown op %r" % op)

    # ---------- 主循环 ----------
    def run(self):
        # stdin/stdout 显式 UTF-8：-I 模式下默认跟 locale（本机 cp936），
        # 中文路径会被解码成代理对（\udcaf），load/路径全部炸（spike L166-169）。
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")

        err = self._setup_window()
        if err:
            return self.fatal(err)
        err = self._build_player()
        if err:
            return self.fatal(err)

        parent_ok = int(user32.GetParent(wt.HWND(self.child)) or 0) == self.parent_hwnd
        self._emit({"event": "ready", "child": int(self.child),
                    "parent": int(self.parent_hwnd), "pid": os.getpid(),
                    "getParentOk": parent_ok,
                    "clickThrough": self.click_through,
                    "mouseLog": self.mouse_log})

        threading.Thread(target=self._poller, name="pos-ticker",
                         daemon=True).start()

        quit_requested = False
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    o = json.loads(line)
                except Exception as e:  # noqa: BLE001
                    self._emit({"event": "resp", "req": None, "ok": False,
                                "err": "badjson %s" % e})
                    continue
                req = o.get("id")
                op = o.get("op") or o.get("cmd") or ""
                if op == "quit":
                    # quit 先回 resp（带窗口收口证据），再走统一收口。
                    self._emit({"event": "resp", "req": req, "ok": True,
                                "op": "quit", "result": {"quit": True}})
                    quit_requested = True
                    break
                try:
                    result = self._op(o)
                    self._emit({"event": "resp", "req": req, "ok": True,
                                "op": op, "result": result})
                except Exception as e:  # noqa: BLE001
                    msg = "%s: %s" % (type(e).__name__, e)
                    self._err_ndjson({"err": msg, "op": op, "req": req})
                    self._emit({"event": "resp", "req": req, "ok": False,
                                "op": op, "err": msg})
        except KeyboardInterrupt:
            pass

        self._shutdown()
        self._close_log()
        return 0

    # ---------- 收口（Qt 教训：不 terminate 临时目录删不掉） ----------
    def _shutdown(self):
        self.stop_flag.set()
        try:
            with self.mpv_lock:
                self.player.terminate()
        except Exception:  # noqa: BLE001
            pass
        if self.child:
            # DestroyWindow 只能由创建线程调用：PostMessage(WM_CLOSE) 让消息泵
            # 线程经 DefWindowProc 自己销毁（spike 的跨线程 DestroyWindow 实际
            # 会 ACCESS_DENIED，产品化修正）。
            user32.PostMessageW(wt.HWND(self.child), WM_CLOSE, 0, 0)
            time.sleep(0.15)
            self._log("window closed=%s"
                      % (not bool(user32.IsWindow(wt.HWND(self.child)))))
        if self.win_thread_id:
            user32.PostThreadMessageW(self.win_thread_id, WM_QUIT, 0, 0)
        if self.win_thread and self.win_thread.is_alive():
            self.win_thread.join(timeout=1.0)
        self._emit({"event": "bye"})


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="libmpv player daemon (ADR-0003 §10, JSON lines over stdio)")
    ap.add_argument("--parent-hwnd", required=True, type=lambda s: int(s, 0),
                    help="宿主顶层 HWND（Electron 或测试裸 Win32 窗口）")
    ap.add_argument("--mpv-dir", required=True,
                    help="libmpv-2.dll 与 mpv.py 所在目录")
    ap.add_argument("--width", type=int, default=800)
    ap.add_argument("--height", type=int, default=450)
    ap.add_argument("--vo", default="", help="强制 mpv vo（调试用）")
    ap.add_argument("--log", default="", help="诊断日志（stdout 帧回写）")
    ap.add_argument("--debug-mouse", action="store_true",
                    help="记录鼠标命中消息到 --mouse-log（调试，默认关）")
    ap.add_argument("--mouse-log", default="",
                    help="鼠标消息 sidecar JSONL 路径（配合 --debug-mouse）")
    ap.add_argument("--click-through", action="store_true",
                    help="WM_NCHITTEST→HTTRANSPARENT 命中穿透（产品默认开）")
    ap.add_argument("--no-click-through", action="store_true",
                    help="还原补丁前 HTCLIENT 行为（U-07 对照取证用）")
    args = ap.parse_args(argv)
    daemon = PlayerDaemon(args)
    try:
        return daemon.run()
    except SystemExit:
        raise
    except BaseException as e:  # noqa: BLE001  致命兜底：bye + 非零退出
        return daemon.fatal("%s: %s" % (type(e).__name__, e))


if __name__ == "__main__":
    sys.exit(main())
