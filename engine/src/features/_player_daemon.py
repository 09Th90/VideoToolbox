# -*- coding: utf-8 -*-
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
import tempfile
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
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
SWP_HIDEWINDOW = 0x0080
HWND_TOP = 0
WM_CLOSE = 0x0010
WM_QUIT = 0x0012
WM_MOUSEACTIVATE = 0x0021
WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONDOWN = 0x0204
WM_RBUTTONUP = 0x0205
WM_MOUSEWHEEL = 0x020A
WM_MOUSEHWHEEL = 0x020E
WM_SETCURSOR = 0x0020
WM_NCHITTEST = 0x0084
WM_DROPFILES = 0x0233
MA_NOACTIVATE = 3
HTCLIENT = 1
HTTRANSPARENT = -1

#: 需要转发给父窗的鼠标消息。
#:
#: 为什么不能只靠 HTTRANSPARENT：它的文档语义限定「同线程」——子窗由本 daemon
#: 进程创建、父窗在 Electron 进程，Windows 不会把消息继续派发下去。实测
#: `ChildWindowFromPointEx(CWP_SKIPTRANSPARENT)` 照样命中子窗，也就是点击被
#: mpv 整块吞掉，宿主 DOM 收不到 pointerdown（后果：点视频区没反应、双击不
#: 播放、焦点回不到页面）。这里手工把命中坐标换算到父窗客户区再 PostMessage，
#: Chromium 照常合成 mousedown / click / dblclick。
#: WM_MOUSEMOVE 故意不转发：hover 收益小，而每帧一条 PostMessage 的代价是实的。
_FORWARD_MOUSE = (
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK,
    WM_RBUTTONDOWN, WM_RBUTTONUP,
    WM_MOUSEWHEEL, WM_MOUSEHWHEEL,
)

#: 子窗鼠标 → 指针事件名（daemon 上报给主进程，由 Electron 注入渲染层）。
_POINTER_KIND = {
    WM_LBUTTONDOWN: "down",
    WM_LBUTTONUP: "up",
    WM_LBUTTONDBLCLK: "dblclick",
    WM_RBUTTONDOWN: "rdown",
    WM_RBUTTONUP: "rup",
    WM_MOUSEWHEEL: "wheel",
    WM_MOUSEHWHEEL: "hwheel",
}

#: 调试鼠标消息名映射（仅 --debug-mouse / VT_DAEMON_MOUSE_LOG=1 时写 sidecar）。
_MOUSE_MSG_NAMES = {
    WM_MOUSEACTIVATE: "WM_MOUSEACTIVATE",
    WM_NCHITTEST: "WM_NCHITTEST",
    WM_LBUTTONDOWN: "WM_LBUTTONDOWN",
    WM_LBUTTONUP: "WM_LBUTTONUP",
    WM_LBUTTONDBLCLK: "WM_LBUTTONDBLCLK",
    WM_RBUTTONDOWN: "WM_RBUTTONDOWN",
    WM_RBUTTONUP: "WM_RBUTTONUP",
    WM_MOUSEWHEEL: "WM_MOUSEWHEEL",
    WM_MOUSEHWHEEL: "WM_MOUSEHWHEEL",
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
shell32 = ctypes.windll.shell32

# 子窗原生拖放：mpv 子窗（WS_CHILD，daemon 进程创建）盖在视频区上，资源管理器
# 拖文件进视频区时系统把拖放交给子窗；Chromium DOM 收不到 drop（跨进程无穿透）。
# DragAcceptFiles + WM_DROPFILES 把落点路径读出来，经 drop 事件帧交给主进程 →
# 渲染层，和页面 DOM 拖入走同一套导入逻辑。
shell32.DragAcceptFiles.restype = None
shell32.DragAcceptFiles.argtypes = [wt.HWND, wt.BOOL]
shell32.DragQueryFileW.restype = wt.UINT
shell32.DragQueryFileW.argtypes = [ctypes.c_void_p, wt.UINT, wt.LPWSTR, wt.UINT]
shell32.DragFinish.restype = None
shell32.DragFinish.argtypes = [ctypes.c_void_p]


def query_dropped_paths(hdrop, max_files=64):
    """从 HDROP 句柄读出拖入的文件路径（DragQueryFileW；UTF-16，支持中文路径）。"""
    paths = []
    try:
        count = int(shell32.DragQueryFileW(hdrop, 0xFFFFFFFF, None, 0))
    except Exception:  # noqa: BLE001
        return paths
    if count <= 0:
        return paths
    for i in range(min(count, int(max_files))):
        try:
            need = int(shell32.DragQueryFileW(hdrop, i, None, 0))
            if not need:
                continue
            buf = ctypes.create_unicode_buffer(need + 1)
            got = int(shell32.DragQueryFileW(hdrop, i, buf, need + 1))
            if got and buf.value:
                paths.append(buf.value)
        except Exception:  # noqa: BLE001  单条失败不拖垮其余文件
            continue
    return paths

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
user32.GetWindowLongW.restype = ctypes.c_long
user32.GetWindowLongW.argtypes = [wt.HWND, ctypes.c_int]
user32.IsWindow.restype = wt.BOOL
user32.IsWindow.argtypes = [wt.HWND]
user32.PostMessageW.restype = wt.BOOL
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.PostThreadMessageW.restype = wt.BOOL
user32.PostThreadMessageW.argtypes = [wt.DWORD, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.GetWindowRect.restype = wt.BOOL
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
user32.GetClientRect.restype = wt.BOOL
user32.GetClientRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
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


user32.MapWindowPoints.restype = ctypes.c_int
user32.MapWindowPoints.argtypes = [wt.HWND, wt.HWND, ctypes.POINTER(wt.POINT), wt.UINT]
user32.PostMessageW.restype = wt.BOOL
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]


def _parent_client_point(child, parent, msg, lparam):
    """子窗收到的鼠标消息 → 父窗客户区坐标（物理像素）。

    * 滚轮类消息的 lparam 是**屏幕坐标**（相对桌面），从 HWND_DESKTOP 换算；
    * 其余消息的 lparam 是子窗客户区坐标，`MapWindowPoints` 一次换算。
    """
    pt = wt.POINT(ctypes.c_short(lparam & 0xFFFF).value,
                  ctypes.c_short((lparam >> 16) & 0xFFFF).value)
    source = wt.HWND(0) if msg in (WM_MOUSEWHEEL, WM_MOUSEHWHEEL) else wt.HWND(child)
    try:
        # 返回 0 也可能是「只移动了一个点且没触发镜像」；坐标仍然可用，继续用。
        user32.MapWindowPoints(source, wt.HWND(parent), ctypes.byref(pt), 1)
    except Exception:  # noqa: BLE001  换算失败就用原始坐标，点击位置略偏好过整块丢事件
        pass
    return pt.x, pt.y


def _forward_mouse_to_parent(child, parent, msg, wparam, lparam):
    """把子窗收到的鼠标消息换算成父窗客户区坐标后异步投递（Win32 兜底通道）。

    主链路已改为 daemon 上报指针事件、由 Electron 注入渲染层；这条路只在对端
    没给 `on_pointer` 回调时兜底（例如老调用方直接建窗做实验）。

    * 滚轮类消息的 lparam 是屏幕坐标，同样先换算到父窗客户区；
    * 用 PostMessage 而不是 SendMessage：避免在子窗的窗口过程里同步重入
      父窗（Chromium）的窗口过程造成死锁。
    """
    try:
        x, y = _parent_client_point(child, parent, msg, lparam)
        packed = ((y & 0xFFFF) << 16) | (x & 0xFFFF)
        user32.PostMessageW(wt.HWND(parent), msg, wparam, packed)
    except Exception:  # noqa: BLE001  转发是增强路径，失败不影响播放
        pass


def make_child_window(parent_hwnd, x, y, w, h, black_bg=False,
                      mouse_log="", click_through=False, on_pointer=None,
                      on_drop=None):
    """在父窗口（可为跨进程的 Electron 顶层 HWND）下建原生子窗口。

    * 父窗口必须持续泵消息（跨进程 CreateWindowExW 的硬前提，spike 首轮
      dry-run 不泵消息直接挂死）；
    * ``WM_MOUSEACTIVATE → MA_NOACTIVATE``：点击视频区不抢键盘焦点（ADR §10.3）；
    * ``click_through=True``：``WM_NCHITTEST → HTTRANSPARENT``，并把鼠标消息交给
      ``on_pointer(kind, x, y, wparam)`` 上报（`x/y` 已换算到父窗客户区物理像素）。
      这是**主链路**：子窗由本 daemon 进程创建，永远盖在 Chromium 之上，跨进程的
      HTTRANSPARENT 不被系统尊重（实测 ``ChildWindowFromPointEx`` 仍命中子窗），
      所以点击必须由这里捕获、由 Electron ``sendInputEvent`` 注回渲染层。
      ``on_pointer`` 缺省时退回 ``_forward_mouse_to_parent`` 的 Win32 PostMessage；
      False 时走 DefWindowProc 默认 HTCLIENT，鼠标被子窗捕获（补丁前行为）；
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
        if click_through and m in _FORWARD_MOUSE and parent_hwnd:
            if on_pointer is not None:
                try:
                    px, py = _parent_client_point(h, parent_hwnd, m, lp)
                    on_pointer(_POINTER_KIND.get(m, ""), px, py, wp)
                except Exception:  # noqa: BLE001  上报失败不能卡住窗口过程
                    pass
            else:
                _forward_mouse_to_parent(h, parent_hwnd, m, wp, lp)
            return 0
        if m == WM_MOUSEACTIVATE:
            return MA_NOACTIVATE
        if m == WM_NCHITTEST and click_through:
            return HTTRANSPARENT
        if m == WM_DROPFILES and wp:
            # 先取路径再 DragFinish（HDROP 用完必须释放，否则资源管理器句柄泄漏）。
            try:
                paths = query_dropped_paths(wp)
                if paths and on_drop is not None:
                    on_drop(paths)
            except Exception:  # noqa: BLE001  拖放是增强通道，失败不能卡窗口过程
                pass
            finally:
                try:
                    shell32.DragFinish(wp)
                except Exception:  # noqa: BLE001
                    pass
            return 0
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
    if on_drop is not None:
        try:
            shell32.DragAcceptFiles(wt.HWND(hwnd), True)
        except Exception:  # noqa: BLE001
            pass
    return hwnd


def move_child_window(hwnd, x, y, w, h):
    """子窗口几何同步（TS 侧已按 CSS×dpr 折成物理像素），并顺手置顶。

    置顶是必须的：Chromium 的合成窗（Intermediate D3D Window）与 daemon 容器
    是同一个父窗下的同级子窗，容器一旦排到它下面，mpv 的画面就被宿主 UI 整块
    盖住，表现正是「有声音、时间轴在走、画面全黑」。
    早期这里带着 SWP_NOZORDER——按 Win32 语义它会忽略 hWndInsertAfter，等于
    从来没置顶过，是本轮黑屏的直接原因。

    w/h ≤ 0 视为「没有视频区」：直接隐藏。子窗永远在 Chromium 之上，CSS 的
    不透明遮罩挡不住它，可见性只能由窗口自己收口。
    """
    if int(w) <= 0 or int(h) <= 0:
        # 隐藏与定位走同一条 SetWindowPos：ShowWindow 对别的线程创建的窗口是
        # 异步投递，紧跟着的 IsWindowVisible 会读到旧值，直接用 SWP_HIDEWINDOW。
        user32.SetWindowPos(wt.HWND(hwnd), wt.HWND(HWND_TOP), 0, 0, 0, 0,
                            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
                            | SWP_HIDEWINDOW)
        return
    user32.SetWindowPos(wt.HWND(hwnd), wt.HWND(HWND_TOP),
                        int(x), int(y), int(w), int(h),
                        SWP_NOACTIVATE | SWP_SHOWWINDOW)


def keep_child_on_top(hwnd):
    """把容器钉在同级最上（可见时）。返回是否发起了置顶。

    不用 ``GetWindow(GW_HWNDPREV)`` 做前置探测：跨进程子窗口的 Z 序查询在本机
    实测不可靠（容器被压到底时仍返回 0），探测一旦失灵守护就形同虚设。
    同尺寸重设（SWP_NOSIZE | SWP_NOMOVE）不触发重绘，代价远低于一次整块黑屏。
    """
    if not hwnd:
        return False
    # 用 WS_VISIBLE 位而不是 IsWindowVisible：只关心自己是否被隐藏，
    # 不掺父窗状态。隐藏态（没有视频区）不参与 Z 序。
    if not (user32.GetWindowLongW(wt.HWND(hwnd), -16) & WS_VISIBLE):
        return False
    user32.SetWindowPos(wt.HWND(hwnd), wt.HWND(HWND_TOP), 0, 0, 0, 0,
                        SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE)
    return True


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
ZORDER_GUARD_S = 0.5          # 容器 Z 序守护节流（Chromium 重排合成窗后自愈）
MIN_VISIBLE_PX = 2            # 小于此值视为 spawn 兜底尺寸（TS 侧 --width/--height 1）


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

        # 最近一次 rect 帧带来的 dpr：指针事件要报物理像素 + dpr，主进程用它折成 CSS。
        self.dpr = 1.0

        self.player = None
        self._media_gen = 0    # load/close 代际计数：poller 见到代际变化先推清零帧
        self._loaded_file = None
        self._seen_gen = 0
        self._sub_added = None  # 已挂载的预览 ASS 路径（loadfile 会清轨，记账必须跟着清）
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

    def _pointer_emit(self, kind, x, y, wparam):
        """子窗鼠标 → `pointer` 事件帧（父窗客户区物理像素 + 当前 dpr）。

        主进程收到后调 `webContents.sendInputEvent` 注回渲染层，DOM 才会收到
        pointerdown/click。窗口线程直接调，`_emit` 自己加锁。
        """
        if not kind:
            return
        delta = 0
        if kind in ("wheel", "hwheel"):
            # 滚轮的高位字是带符号的滚动量（120 的整数倍）。
            delta = ctypes.c_short((int(wparam) >> 16) & 0xFFFF).value
        try:
            self._emit({"event": "pointer", "kind": kind,
                        "x": int(x), "y": int(y),
                        "dpr": float(self.dpr or 1.0), "delta": int(delta)})
        except Exception:  # noqa: BLE001  输入通道故障不能拖垮播放
            pass

    def _drop_emit(self, paths):
        """子窗原生拖放（WM_DROPFILES）→ `drop` 事件帧（文件路径列表）。

        窗口线程直接调，`_emit` 自己加锁；渲染层按扩展名分发（视频 / 字幕 / 弹幕 JSON）。
        """
        clean = []
        for item in paths or []:
            text = str(item or "").strip()
            if text:
                clean.append(text)
            if len(clean) >= 64:
                break
        if not clean:
            return
        try:
            self._emit({"event": "drop", "paths": clean})
        except Exception:  # noqa: BLE001  拖放通道故障不能拖垮播放
            pass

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
                    mouse_log=self.mouse_log, click_through=self.click_through,
                    on_pointer=self._pointer_emit,
                    on_drop=self._drop_emit)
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
        # 创建即隐藏：首条 rect 决定几何与可见性，避免 1×1 小点/铺满整窗两种极端。
        user32.SetWindowPos(wt.HWND(self.child), wt.HWND(HWND_TOP), 0, 0, 0, 0,
                            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_HIDEWINDOW)
        return ""

    def _build_player(self):
        """MPV 参数照 ADR §10.3 / MpvPlayer.attach 逐字（log_handler=None）。"""
        mod, err = load_mpv(self.mpv_dir)
        if mod is None:
            return err
        kw = dict(
            wid=str(self.child),
            # 首帧延迟的主要来源是纯软解：1080p HEVC 软解要先解出首帧才 present，
            # 长片源冷启动实测 1~3 s，期间宿主 host 是黑底，观感就是「打开一片黑」。
            # auto-safe 让 mpv 自选平台硬解（Windows → d3d11va），已知有问题的驱动
            # 会被 mpv 自动跳过，比 auto 更稳。
            hwdec="auto-safe",
            # 大文件预览性能与内存封顶：限制解复用缓存与预读窗口，避免 4K 长片拖爆内存或寻址抖动。
            cache="yes",
            demuxer_max_bytes="64MiB",
            demuxer_max_back_bytes="32MiB",
            demuxer_readahead_secs=5,
            framedrop="vo",
            hr_seek="yes",
            hr_seek_framedrop="yes",
            vd_lavc_threads=0,
            sws_fast="yes",
            input_default_bindings=False,
            input_vo_keyboard=False,
            keep_open="yes",
            sub_auto="no",
            sid="no",
            log_handler=None,   # mpv 日志不进 stdout 事件通道（ADR §10.3）
        )
        if self.vo:
            kw["vo"] = self.vo
        # 数据包附带字体：让 libass 在预设库 fonts 目录里找 Fontname。
        # 主进程通过 launch.env 注入 VT_PLAYER_FONTS_DIR（目录不存在不传）。
        fonts_dir = (os.environ.get("VT_PLAYER_FONTS_DIR") or "").strip()
        if fonts_dir and os.path.isdir(fonts_dir):
            kw["sub_fonts_dir"] = fonts_dir
        try:
            self.player = mod.MPV(**kw)
        except Exception as e:  # noqa: BLE001
            return "创建 MPV 实例失败：%s" % e
        # 弹幕横向滚动预览平滑化（仅作用于预览渲染，不改变源视频或导出视频帧率）。
        # 逐项容错设置，避免旧版 libmpv 构建因单个未知属性导致播放器无法启动。
        for opt, val in (
            ("sub-ass-hinting", "none"),          # 关闭像素吸附，减少水平移动抖动/拖拽感
            ("blend-subtitles", "no"),            # 字幕/弹幕独立按窗口分辨率渲染
            ("video-sync", "display-resample"),   # 对齐显示器刷新率（60/90/120Hz+）
            ("interpolation", True),              # 消除低帧率源下滚动弹幕的跳帧感
            ("tscale", "oversample"),             # 轻量清晰的时间插值核
        ):
            try:
                self.player.command("set", opt, val)
            except Exception:  # noqa: BLE001
                pass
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
                "fps": None, "aspect": None, "loaded": None}
        tick = POS_INTERVAL_MS / 1000.0
        next_tick = time.monotonic()
        z_last = 0.0
        meta_last = 0.0
        meta_interval = 1.0  # 静态元数据（时长/帧率/宽高比）仅在切换或低频巡检时读取，降低大文件锁竞争
        while not self.stop_flag.is_set():
            now = time.monotonic()
            if now < next_tick:
                if self.stop_flag.wait(next_tick - now):
                    break
                continue
            next_tick = time.monotonic() + tick   # 门控先行：本拍间隔必然 ≥40ms
            # Z 序守护：Chromium 重排合成窗会把容器压下去，被压住就没有画面。
            if now - z_last >= ZORDER_GUARD_S:
                z_last = now
                try:
                    keep_child_on_top(self.child)
                except Exception:  # noqa: BLE001
                    pass
            # load/close 会代际复位：新媒体的第一轮 tick 先推一组清零帧，
            # 之后再按变化推真实值（同文件重载 duration 不变也有确定帧序）。
            with self.mpv_lock:
                cur_gen = self._media_gen
                target_file = self._loaded_file
                gen_changed = cur_gen != self._seen_gen
                if gen_changed:
                    self._seen_gen = cur_gen
            if gen_changed:
                last["dur"], last["fps"], last["aspect"] = 0, 0.0, 0.0
                last["loaded"] = None
                meta_last = 0.0
                self._emit({"event": "duration", "ms": 0, "gen": cur_gen})
                self._emit({"event": "fps", "fps": 0.0, "gen": cur_gen})
                self._emit({"event": "aspect", "aspect": 0.0, "gen": cur_gen})
            try:
                cur_path = self._prop("path")
                matched = bool(target_file) and bool(cur_path) and (
                    os.path.normcase(os.path.abspath(str(cur_path)))
                    == os.path.normcase(os.path.abspath(str(target_file)))
                )
                tp = self._prop("time_pos") if matched else None
                pz = self._prop("pause", False)
            except Exception:
                continue
            loaded = bool(matched and tp is not None)
            ms = int(round(float(tp) * 1000)) if loaded else -1
            pause = bool(pz)
            if pause != last["pause"]:
                last["pause"] = pause
                self._emit({"event": "state", "pause": pause, "gen": cur_gen})
            if ms != last["ms"] or loaded != last["loaded"] or pause != last["pause"] or gen_changed:
                last["ms"] = ms
                last["loaded"] = loaded
                self._emit({"event": "pos", "ms": ms, "pause": pause, "gen": cur_gen, "loaded": loaded})
            need_meta = (
                gen_changed
                or not last["dur"]
                or not last["fps"]
                or not last["aspect"]
                or (now - meta_last >= meta_interval)
            )
            if need_meta:
                meta_last = now
                try:
                    dur = self._prop("duration")
                    cfps = self._prop("container_fps")
                    aspect = self._video_aspect_locked()
                except Exception:  # noqa: BLE001
                    continue
                dms = int(round(float(dur) * 1000)) if (dur and target_file and matched) else 0
                if dms != last["dur"]:
                    last["dur"] = dms
                    self._emit({"event": "duration", "ms": dms, "gen": cur_gen})
                fps = round(float(cfps), 4) if cfps and matched else 0.0
                if fps != last["fps"]:
                    last["fps"] = fps
                    self._emit({"event": "fps", "fps": fps, "gen": cur_gen})
                asp = round(float(aspect), 4) if matched else 0.0
                if asp != last["aspect"]:
                    last["aspect"] = asp
                    self._emit({"event": "aspect", "aspect": asp, "gen": cur_gen})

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

    # ---------- 兜底几何 ----------
    def _ensure_visible_size(self):
        """``load`` 时的尺寸收口：尺寸还是 spawn 兜底值就隐藏，等 ``rect`` 归位。

        TS 侧 spawn 传 ``--width 1 --height 1``，正常靠首条 ``rect`` 定位。
        早期这里会「按父窗客户区铺满」当兜底，但子窗口永远绘制在 Chromium 之上，
        铺满的结果是 mpv 画面盖住侧边栏与属性面板；改成隐藏后由 rect 决定可见性，
        宿主 UI 不会再被视频区顶掉。
        """
        if not self.child:
            return None
        rc = window_rect(self.child)
        if not rc:
            return None
        if rc["w"] > MIN_VISIBLE_PX and rc["h"] > MIN_VISIBLE_PX:
            return None
        user32.SetWindowPos(wt.HWND(self.child), wt.HWND(HWND_TOP), 0, 0, 0, 0,
                            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_HIDEWINDOW)
        self._log("child 仍是兜底尺寸 %dx%d，已隐藏并等待 rect" % (rc["w"], rc["h"]))
        return {"hidden": {"w": rc["w"], "h": rc["h"]}}

    # ---------- 预览字幕（libass 直接画在画面上） ----------
    def _sub_preview_path(self):
        """预览 ASS 的落地路径：系统临时目录，绝不动用户文件。"""
        sub_dir = os.path.join(tempfile.gettempdir(), "vt_sub_preview_%d" % os.getpid())
        return os.path.join(sub_dir, "preview.ass")

    def _op_sub(self, o):
        """把 cues + style（或多轨 tracks）渲成 ASS 挂到 mpv；空 = 摘轨。

        字幕为什么必须由 mpv 画：视频是 libmpv 自己的 WS_CHILD 原生子窗，
        它和 Chromium 的合成平面同父同级，永远盖住那块像素——DOM 层再漂亮
        也叠不上去。所以预览走 sub-add，渲染用 `render_ass` / `render_ass_tracks`
        （导出 / 烧录同一份实现），预览即所得，双语两行也按 `\\N` 正常断行。

        载荷兼容两种形态：
        * 多轨（新）：{"tracks": [{"cues": [...], "style": {...}, "kind": ...}, ...]}，
          每条轨道独立渲染成自己的 ASS Style，弹幕 / 字幕 / 多条字幕轨互不串样式；
        * 单轨（旧）：{"cues": [...], "style": {...}}，等价于一条轨道，行为不变。

        两段式沿用 Qt 版 `set_subtitles`：首次 `sub-add <path> select`，之后
        只覆盖文件内容 + `sub-reload`——反复 add 会堆出一串字幕轨各自渲染。
        """
        if not self.player:
            raise ValueError("sub requires player")

        import subtitle_editor_core as _core  # noqa: PLC0415（引擎模块，延迟导入免得拖慢启动）

        def _to_cues(raw):
            out = []
            for c in raw or []:
                out.append(_core.Cue(int(c["startMs"]), int(c["endMs"]),
                                     str(c.get("text") or ""),
                                     str(c.get("speaker") or "")))
            return out

        tracks = []
        raw_tracks = o.get("tracks")
        if isinstance(raw_tracks, list):
            for tr in raw_tracks:
                if not isinstance(tr, dict):
                    continue
                tcues = _to_cues(tr.get("cues"))
                if not tcues:
                    continue
                tracks.append({"cues": tcues, "style": tr.get("style") or None,
                               "kind": tr.get("kind")})
        if not tracks:
            legacy = _to_cues(o.get("cues"))
            if legacy:
                tracks = [{"cues": legacy, "style": o.get("style") or None}]

        n_cues = sum(len(tr["cues"]) for tr in tracks)
        if not n_cues:
            with self.mpv_lock:
                if self._sub_added:
                    try:
                        self.player.command("sub-remove")
                    except Exception:  # noqa: BLE001
                        pass
                    self._sub_added = None
            return {"cleared": True, "nCues": 0}

        try:
            ass, dm_stats = _core.render_ass_tracks_ex(tracks, (1920, 1080))
        except Exception as e:
            return {"attached": False, "nCues": n_cues, "err": str(e)}

        path = self._sub_preview_path()
        with self.mpv_lock:
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = path + ".part"
                with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(ass)
                os.replace(tmp, path)
                if self._sub_added:
                    self.player.command("sub-reload")
                else:
                    self.player.command("sub-add", path, "select")
                    self.player.command("set", "sub-visibility", True)
                    self._sub_added = path
            except Exception as e:
                return {"attached": False, "nCues": n_cues, "err": str(e)}
        return {"attached": True, "nCues": n_cues, "bytes": len(ass), "delayedCount": int(dm_stats.get("delayed", 0))}

    # ---------- 命令分发 ----------
    def _op(self, o):
        """执行单个 op，返回 result（异常抛给外层转 resp err）。"""
        op = o.get("op") or o.get("cmd") or ""
        if op == "load":
            file = o.get("file") or o.get("path")
            if not file:
                raise ValueError("load requires file")
            fallback = self._ensure_visible_size()
            # MpvPlayer.load 语义：先 pause 再 loadfile（默认不自动播）。
            # 代际计数让 poller 在新媒体首 tick 先推 duration/fps/aspect 清零帧。
            with self.mpv_lock:
                self.player.pause = True
                self._media_gen += 1
                self._loaded_file = os.path.abspath(str(file))
                self.player.command("loadfile", file)
                self._sub_added = None
                cur_gen = self._media_gen
            return {"file": file, "gen": cur_gen, "size_fallback": fallback}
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
                self._media_gen += 1
                self._loaded_file = None
                self.player.command("stop")
                self._sub_added = None
                cur_gen = self._media_gen
            return {"gen": cur_gen}
        if op == "sub":
            return self._op_sub(o)
        if op == "rect":
            if not self.child:
                raise ValueError("rect requires child window")
            x, y, w, h = int(o["x"]), int(o["y"]), int(o["w"]), int(o["h"])
            try:
                dpr = float(o.get("dpr") or 1.0)
            except (TypeError, ValueError):
                dpr = 1.0
            if dpr > 0:
                # 指针上报要用最新 dpr 折回 CSS 像素，这里顺手记账。
                self.dpr = dpr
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
