# -*- coding: utf-8 -*-
# @version 4.26.1
"""player daemon 端到端测试（Round7/I5 P4，无 Electron 依赖）。

运行：
    tools\\python\\python.exe -m unittest tests.test_player_daemon -v

编排（对照 data/tmp/spike/spike_dryrun.py 的无 Electron 路线）：
* 子窗口宿主 = 测试进程自建的**裸 Win32 顶层窗口**（专用线程创建 + 常驻消息泵，
  跨进程 CreateWindowExW 要求父窗口持续泵消息——spike 首轮 dry-run 挂死教训）；
* daemon = 子进程 ``python src/features/_player_daemon.py --parent-hwnd <probe>``
  经 stdin/stdout JSON 行协议驱动（协议与 Electron 解耦，spike_dryrun 已证）；
* 媒体 = lavfi 本地生成（testsrc2 + sine），零外网。

覆盖验收点（任务书 + ADR-0003 §10.3 冻结协议）：
* ready 帧（child/parent/pid/getParentOk）+ get 属性别名 MpvPlayer 语义
  （fps 缺省 25 / duration_ms=0 / position_ms=0 / video_aspect=0）；
* hr-seek 精度（absolute+exact，7 目标 × 2 轮，误差 ms 数值上报）；
* 逐帧步进 frame-step/back-step ×10 = 精确 1/30fps（33.333ms/帧）；
* 倍速 2.0x / 0.5x 墙钟采样；格式矩阵 mp4/mkv/HEVC(libx265)/内嵌 ASS 轨 mkv；
* rect 几何同步（SetWindowPos 生效回读）；pos 事件 40ms 节流（ADR 冻结值）；
* quit / stdin EOF 两条收口路径（resp+bye+exit 0）+ 致命错误 bye+exit 1；
* 坏输入（badjson / 未知 op）不炸进程；
* 引擎零改动（frozen 文件 sha256 前后一致）+ 学习库零写入（KB 指纹一致）；
* 进程收口：所有 daemon 子进程 0 残留（含 atexit 强杀兜底）。
"""
from __future__ import annotations

import atexit
import collections
import ctypes
import ctypes.wintypes as wt
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, "..", "视频工具箱-TypeScript"))
DAEMON = os.path.join(SRC, "features", "_player_daemon.py")
MPV_DIR = os.path.join(ROOT, "tools", "mpv")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg.exe")
FFPROBE = os.path.join(ROOT, "tools", "ffprobe.exe")
PY = sys.executable

# 测试隔离：与既有测试同款环境（daemon 本身不碰学习库，此处只做指纹核实）。
TEST_ROOT = tempfile.mkdtemp(prefix="vt_player_test_")
os.environ.setdefault("VT_DATA_ROOT", TEST_ROOT)
os.environ["VT_NO_SYNC"] = "1"
os.environ["VT_NO_CALIB_SYNC"] = "1"

LOG_DIR = os.path.join(TS_PROJECT, "docs", "round7", "logs")
if not os.path.isdir(LOG_DIR):  # TS 工程缺席时落临时目录，测试照跑
    LOG_DIR = os.path.join(TEST_ROOT, "logs")
    os.makedirs(LOG_DIR, exist_ok=True)
LOG_FRAMES = os.path.join(LOG_DIR, "p4-daemon-frames.log")
with open(LOG_FRAMES, "w", encoding="utf-8"):
    pass  # 本轮日志从头记

if SRC not in sys.path:
    sys.path.insert(0, SRC)

#: 禁改清单（P4 前后指纹核实 = 引擎零改动证据）
ENGINE_FILES = [
    os.path.join(SRC, "subtitle_editor_core.py"),
    os.path.join(SRC, "features", "subtitle_edit", "subtitle_editor_media.py"),
    os.path.join(SRC, "features", "_media_service.py"),
    os.path.join(SRC, "agent_cli.py"),
]
#: 生产学习库（默认数据根=程序根）；测试只读它做指纹，绝不写入。
REAL_KB = os.path.join(ROOT, "subtitle_learned_kb.json")


def _fingerprint(path):
    st = os.stat(path)
    with open(path, "rb") as fh:
        digest = hashlib.sha256(fh.read()).hexdigest()
    return {"sha256": digest, "size": st.st_size, "mtime_ns": st.st_mtime_ns}


KB_BEFORE = _fingerprint(REAL_KB) if os.path.isfile(REAL_KB) else None
ENGINE_BEFORE = {p: _fingerprint(p) for p in ENGINE_FILES if os.path.isfile(p)}


# ===============================================================
# 媒体生成（lavfi 本地造，spike 同配方）
# ===============================================================
MEDIA_DIR = os.path.join(TEST_ROOT, "media")
MEDIA = {}
_MEDIA_READY = False


def _ffmpeg(args, timeout=180):
    r = subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error"] + args,
                       capture_output=True, cwd=TEST_ROOT)
    if r.returncode != 0:
        raise RuntimeError("ffmpeg %s failed: %s"
                           % (args[-1], r.stderr.decode("utf-8", "replace")[-600:]))


def _have_encoder(name):
    r = subprocess.run([FFMPEG, "-hide_banner", "-encoders"], capture_output=True)
    return name.encode() in r.stdout


def ensure_media():
    global _MEDIA_READY
    if _MEDIA_READY:
        return
    os.makedirs(MEDIA_DIR, exist_ok=True)
    base = ["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=10",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=10"]
    common = ["-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]
    mp4 = os.path.join(MEDIA_DIR, "gen.mp4")
    _ffmpeg(base + ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28"]
            + common + [mp4])
    mkv = os.path.join(MEDIA_DIR, "gen.mkv")
    _ffmpeg(base + ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28"]
            + common + [mkv])
    MEDIA["mp4"] = mp4
    MEDIA["mkv"] = mkv
    if _have_encoder("libx265"):
        hevc = os.path.join(MEDIA_DIR, "gen_hevc.mkv")
        _ffmpeg(base + ["-c:v", "libx265", "-preset", "ultrafast", "-crf", "30"]
                + common + [hevc])
        MEDIA["hevc"] = hevc
    ass = os.path.join(MEDIA_DIR, "gen.ass")
    with open(ass, "w", encoding="utf-8") as fh:
        fh.write(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\n"
            "WrapStyle: 0\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
            "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
            "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
            "Alignment, MarginL, MarginR, MarginV, Encoding\n"
            "Style: Def,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,"
            "0,0,0,0,100,100,0,0,1,2,0,2,40,40,40,1\n\n"
            "[Events]\n"
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, "
            "Effect, Text\n"
            "Dialogue: 0,0:00:02.00,0:00:04.00,Def,,0,0,0,,daemon P4 test line\n")
    sub = os.path.join(MEDIA_DIR, "gen_sub.mkv")
    _ffmpeg(["-i", mp4, "-i", ass, "-map", "0:v", "-map", "0:a", "-map", "1:0",
             "-c:v", "copy", "-c:a", "copy", "-c:s", "ass", sub])
    MEDIA["sub"] = sub
    _MEDIA_READY = True


def ffprobe_streams(path):
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries",
                        "stream=index,codec_name", "-of", "json", path],
                       capture_output=True)
    return json.loads(r.stdout.decode("utf-8", "replace")).get("streams", [])


# ===============================================================
# 裸 Win32 探针窗口（daemon 的父窗口；自带常驻消息泵）
# ===============================================================
user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
gdi32 = ctypes.windll.gdi32
WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_longlong, wt.HWND, wt.UINT,
                             wt.WPARAM, wt.LPARAM)
_PROBE_WNDPROC = WNDPROC(user32.DefWindowProcW)  # 直通默认窗口过程（dry-run 同款）
user32.DefWindowProcW.restype = ctypes.c_longlong
user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.CreateWindowExW.restype = wt.HWND
user32.CreateWindowExW.argtypes = [wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
                                   ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                   ctypes.c_int, wt.HWND, ctypes.c_void_p,
                                   wt.HINSTANCE, ctypes.c_void_p]
user32.RegisterClassExW.restype = wt.ATOM
user32.RegisterClassExW.argtypes = [ctypes.c_void_p]
user32.GetMessageW.restype = ctypes.c_longlong
user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
user32.PostMessageW.restype = wt.BOOL
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.PostThreadMessageW.restype = wt.BOOL
user32.PostThreadMessageW.argtypes = [wt.DWORD, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
gdi32.GetStockObject.restype = ctypes.c_void_p
kernel32.GetModuleHandleW.restype = wt.HINSTANCE
kernel32.GetModuleHandleW.argtypes = [wt.LPCWSTR]
kernel32.GetCurrentThreadId.restype = wt.DWORD


class _WNDCLASSEXW(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("style", wt.UINT), ("lpfnWndProc", WNDPROC),
                ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
                ("hInstance", wt.HINSTANCE), ("hIcon", wt.HICON),
                ("hCursor", ctypes.c_void_p), ("hbrBackground", wt.HBRUSH),
                ("lpszMenuName", wt.LPCWSTR), ("lpszClassName", wt.LPCWSTR),
                ("hIconSm", wt.HICON)]


user32.RegisterClassExW.argtypes = [ctypes.POINTER(_WNDCLASSEXW)]


class _Probe:
    """测试用裸 Win32 顶层窗口：创建线程常驻泵消息，close 时销毁退出。"""

    def __init__(self):
        self.hwnd = 0
        self.err = ""
        self._tid = 0
        self._ready = threading.Event()
        self._thread = threading.Thread(target=self._run, name="probe-pump",
                                        daemon=True)
        self._thread.start()
        if not self._ready.wait(5.0):
            raise RuntimeError("probe window create timeout")
        if self.err:
            raise RuntimeError(self.err)

    def _run(self):
        try:
            hinst = kernel32.GetModuleHandleW(None)
            cls = _WNDCLASSEXW()
            cls.cbSize = ctypes.sizeof(_WNDCLASSEXW)
            cls.lpfnWndProc = _PROBE_WNDPROC
            cls.hInstance = hinst
            cls.hbrBackground = gdi32.GetStockObject(4)  # BLACK_BRUSH
            cls.lpszClassName = "VTPlayerTestProbe"
            user32.RegisterClassExW(ctypes.byref(cls))
            self.hwnd = user32.CreateWindowExW(
                0, cls.lpszClassName, "vt player test probe", 0x00CF0000,
                80, 80, 800, 500, None, None, hinst, None)
            if not self.hwnd:
                self.err = "CreateWindowExW failed: %d" % ctypes.GetLastError()
                self._ready.set()
                return
            self._tid = kernel32.GetCurrentThreadId()
            user32.ShowWindow(wt.HWND(self.hwnd), 5)  # SW_SHOW
        except Exception as e:  # noqa: BLE001
            self.err = "%s: %s" % (type(e).__name__, e)
            self._ready.set()
            return
        self._ready.set()
        msg = wt.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

    def close(self):
        if self.hwnd:
            user32.PostMessageW(wt.HWND(self.hwnd), 0x0010, 0, 0)  # WM_CLOSE
        if self._tid:
            user32.PostThreadMessageW(self._tid, 0x0012, 0, 0)  # WM_QUIT
        self._thread.join(timeout=2.0)


# ===============================================================
# daemon 子进程 harness
# ===============================================================
class _DaemonProc:
    registry = []          # 全部 spawn 过的 daemon（收口核查 + atexit 兜底）

    def __init__(self, probe_hwnd, extra=(), log_path=None):
        argv = [PY, DAEMON, "--parent-hwnd", str(probe_hwnd),
                "--mpv-dir", MPV_DIR] + list(extra)
        if log_path:
            argv += ["--log", log_path]
        self.p = subprocess.Popen(argv, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, cwd=ROOT)
        self.frames = []                      # [(t, obj)] 全量 stdout 帧
        self._cond = threading.Condition()
        self._stderr_tail = collections.deque(maxlen=40)
        self._req = 0
        threading.Thread(target=self._read_stdout, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()
        _DaemonProc.registry.append(self)

    # ---------- 读取 ----------
    def _read_stdout(self):
        try:
            for raw in self.p.stdout:
                try:
                    obj = json.loads(raw.decode("utf-8"))
                except Exception:  # noqa: BLE001
                    continue
                with self._cond:
                    self.frames.append((time.monotonic(), obj))
                    self._cond.notify_all()
        except Exception:  # noqa: BLE001
            pass

    def _read_stderr(self):
        try:
            for raw in self.p.stderr:
                self._stderr_tail.append(raw.decode("utf-8", "replace").strip())
        except Exception:  # noqa: BLE001
            pass

    def stderr_text(self):
        return " | ".join(list(self._stderr_tail)[-8:])

    # ---------- 发送 / 等待 ----------
    def send(self, obj):
        line = json.dumps(obj, ensure_ascii=False) + "\n"
        try:
            self.p.stdin.write(line.encode("utf-8"))
            self.p.stdin.flush()
        except OSError as e:
            raise AssertionError("send fail: %s; stderr=%s"
                                 % (e, self.stderr_text()))

    def send_raw(self, line):
        try:
            self.p.stdin.write((line + "\n").encode("utf-8"))
            self.p.stdin.flush()
        except OSError as e:
            raise AssertionError("send_raw fail: %s; stderr=%s"
                                 % (e, self.stderr_text()))

    def rpc(self, op, timeout=10.0, **fields):
        self._req += 1
        rid = self._req
        obj = {"id": rid, "op": op}
        obj.update(fields)
        with self._cond:
            mark = len(self.frames)
        self.send(obj)
        deadline = time.monotonic() + timeout
        with self._cond:
            while True:
                for _, f in self.frames[mark:]:
                    if f.get("event") == "resp" and f.get("req") == rid:
                        return f
                remain = deadline - time.monotonic()
                if remain <= 0:
                    raise AssertionError("rpc %r id=%s timeout; stderr=%s"
                                         % (op, rid, self.stderr_text()))
                self._cond.wait(remain)

    def wait_event(self, name, timeout=15.0, pred=None, since=0):
        """等事件帧，返回 (下一扫描下标, 时刻, 帧)。"""
        deadline = time.monotonic() + timeout
        with self._cond:
            i = since
            while True:
                while i < len(self.frames):
                    _, f = self.frames[i]
                    if f.get("event") == name and (pred is None or pred(f)):
                        return i + 1, time.monotonic(), f
                    i += 1
                remain = deadline - time.monotonic()
                if remain <= 0:
                    raise AssertionError("event %r timeout; stderr=%s"
                                         % (name, self.stderr_text()))
                self._cond.wait(min(remain, 0.1))

    def frame_mark(self):
        with self._cond:
            return len(self.frames)

    def frames_since(self, mark, name):
        with self._cond:
            return [(t, f) for t, f in self.frames[mark:]
                    if f.get("event") == name]

    # ---------- 收口 ----------
    def alive(self):
        return self.p.poll() is None

    def close(self, force=False):
        rc = self.p.poll()
        if rc is None:
            try:
                self.p.stdin.close()
            except Exception:  # noqa: BLE001
                pass
            try:
                self.p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                force = True
            if force and self.p.poll() is None:
                self.p.kill()
                self.p.wait(timeout=5)
        for stream in (self.p.stdin, self.p.stdout, self.p.stderr):
            try:
                stream.close()
            except Exception:  # noqa: BLE001
                pass
        if self in _DaemonProc.registry:
            _DaemonProc.registry.remove(self)
        return self.p.returncode


@atexit.register
def _kill_leftovers():
    """兜底：任何路径退出都强杀残留 daemon，保证 0 残留进程。"""
    for d in list(_DaemonProc.registry):
        try:
            if d.p.poll() is None:
                d.p.stdin.close()
                d.p.wait(timeout=5)
        except Exception:  # noqa: BLE001
            pass
        if d.p.poll() is None:
            try:
                d.p.kill()
            except Exception:  # noqa: BLE001
                pass
        _DaemonProc.registry.remove(d) if d in _DaemonProc.registry else None


# ===============================================================
# 主测试类（单 daemon 常驻，用例按字母序推进；quit 收口放最后）
# ===============================================================
RESULTS = {}  # 报告数字：seek 误差 / 节流间隔等，打印进测试输出


class PlayerDaemonTest(unittest.TestCase):
    proc = None
    probe = None

    @classmethod
    def setUpClass(cls):
        ensure_media()
        cls.probe = _Probe()
        cls.proc = _DaemonProc(cls.probe.hwnd, log_path=LOG_FRAMES)
        _, _, ready = cls.proc.wait_event("ready", timeout=20)
        cls.ready = ready

    @classmethod
    def tearDownClass(cls):
        for d in list(_DaemonProc.registry):
            rc = d.close()
            if rc is None:
                raise AssertionError("daemon did not exit (residual process)")
        if cls.probe:
            cls.probe.close()

    def _wait_duration(self, since=None):
        if since is None:
            since = self.proc.frame_mark()
        return self.proc.wait_event("duration", timeout=15,
                                    pred=lambda f: f.get("ms", 0) > 0,
                                    since=since)[2]

    # ---------- 1. ready + 属性别名 ----------
    def test_a_ready_and_get_aliases(self):
        r = self.ready
        self.assertGreater(r["child"], 0)
        self.assertEqual(r["parent"], self.probe.hwnd)
        self.assertTrue(r["getParentOk"])
        self.assertEqual(r["pid"], self.proc.p.pid)
        # MpvPlayer 属性语义：无媒体时 fps 缺省 25 / 其余 0
        cases = {"duration_ms": 0, "position_ms": 0,
                 "fps": 25.0, "video_aspect": 0.0}
        for name, want in cases.items():
            resp = self.proc.rpc("get", name=name)
            self.assertTrue(resp["ok"], msg=name)
            self.assertEqual(resp["result"]["value"], want, msg=name)
        # set/get 原生属性往返
        self.proc.rpc("set", name="speed", value=1.25)
        resp = self.proc.rpc("get", name="speed")
        self.assertAlmostEqual(resp["result"]["value"], 1.25, places=3)
        self.proc.rpc("set", name="speed", value=1.0)

    # ---------- 2. 加载 + duration/fps 事件 ----------
    def test_b_load_duration_fps(self):
        mark = self.proc.frame_mark()
        resp = self.proc.rpc("load", file=MEDIA["mp4"])
        self.assertTrue(resp["ok"])
        self.assertEqual(resp["result"]["file"], MEDIA["mp4"])
        dur = self._wait_duration(mark)
        self.assertAlmostEqual(dur["ms"], 10000, delta=300)
        _, _, fps = self.proc.wait_event("fps", timeout=5,
                                         pred=lambda f: f.get("fps", 0) > 0,
                                         since=mark)
        self.assertAlmostEqual(fps["fps"], 30.0, delta=0.5)
        resp = self.proc.rpc("get", name="duration_ms")
        self.assertAlmostEqual(resp["result"]["value"], 10000, delta=300)
        # load 默认不自动播（MpvPlayer.load 语义：pause→loadfile）
        time.sleep(0.5)
        resp = self.proc.rpc("get", name="position_ms")
        self.assertLessEqual(resp["result"]["value"], 200)

    # ---------- 3. hr-seek 精度（打轴核心） ----------
    def test_c_seek_precision(self):
        self.proc.rpc("pause", on=True)
        targets = [999, 1234, 2345, 3456, 5000, 6789, 8765]
        errs = []
        for rnd in range(2):   # spike 同款：7 目标 × 2 轮（确定性验证）
            for t in targets:
                self.proc.rpc("seek", ms=t, exact=True)
                time.sleep(0.35)  # spike 同款 settle
                got = self.proc.rpc("get", name="position_ms")["result"]["value"]
                errs.append(got - t)
        abs_errs = [abs(e) for e in errs]
        max_err = max(abs_errs)
        mean_err = sum(abs_errs) / len(abs_errs)
        RESULTS["seek_abs_err_ms"] = {"max": max_err, "mean": round(mean_err, 2),
                                      "samples": errs}
        print("  [P4] hr-seek abs err: mean=%.2fms max=%dms samples=%s"
              % (mean_err, max_err, errs))
        self.assertLessEqual(max_err, 40)   # ≤1 帧（30fps=33.3ms）+ 容差
        self.assertLessEqual(mean_err, 15)

    # ---------- 4. 逐帧步进 = 精确 1/fps ----------
    def test_d_frame_step(self):
        self.proc.rpc("pause", on=True)
        self.proc.rpc("seek", ms=5000)
        time.sleep(0.4)
        p0 = self.proc.rpc("get", name="position_ms")["result"]["value"]
        for _ in range(10):
            self.proc.rpc("step", n=1)
            time.sleep(0.1)
        p1 = self.proc.rpc("get", name="position_ms")["result"]["value"]
        for _ in range(10):
            self.proc.rpc("step", n=-1)
            time.sleep(0.1)
        p2 = self.proc.rpc("get", name="position_ms")["result"]["value"]
        fwd, back = p1 - p0, p1 - p2
        step_ms = 1000.0 / 30.0   # testsrc2 r=30
        RESULTS["frame_step_ms"] = {"fwd10": fwd, "back10": back,
                                    "per_step": fwd / 10.0}
        print("  [P4] frame-step: +10=%sms -10=%sms (期望 333.3ms)"
              % (round(fwd, 1), round(back, 1)))
        self.assertAlmostEqual(fwd, step_ms * 10, delta=6)
        self.assertAlmostEqual(back, step_ms * 10, delta=6)

    # ---------- 5. 倍速（墙钟采样） ----------
    def test_e_speed(self):
        self.proc.rpc("speed", rate=1.0)
        self.proc.rpc("seek", ms=1000)
        time.sleep(0.4)
        mark = self.proc.frame_mark()
        self.proc.rpc("play")
        _, _, st = self.proc.wait_event("state", timeout=3,
                                        pred=lambda f: f.get("pause") is False,
                                        since=mark)
        self.assertFalse(st["pause"])
        for rate, expect_delta in ((2.0, 4000), (0.5, 1000)):
            self.proc.rpc("seek", ms=1000)
            self.proc.rpc("speed", rate=rate)
            time.sleep(0.4)
            p0 = self.proc.rpc("get", name="position_ms")["result"]["value"]
            t0 = time.monotonic()
            time.sleep(2.0)
            p1 = self.proc.rpc("get", name="position_ms")["result"]["value"]
            wall = time.monotonic() - t0
            measured = (p1 - p0) / wall / 1000.0
            RESULTS["speed_x%s" % rate] = round(measured, 4)
            print("  [P4] speed %.1fx measured=%.4f" % (rate, measured))
            self.assertAlmostEqual(measured, rate, delta=0.18)
            self.assertAlmostEqual(p1 - p0, expect_delta, delta=expect_delta * 0.18)
        self.proc.rpc("pause", on=True)
        self.proc.rpc("speed", rate=1.0)

    # ---------- 6. 格式矩阵（mp4/mkv/HEVC/内嵌 ASS mkv） ----------
    def test_f_format_matrix(self):
        names = ["mp4", "mkv", "hevc", "sub"]
        for name in names:
            path = MEDIA.get(name)
            if path is None:
                self.skipTest("libx265 encoder unavailable")
            streams = ffprobe_streams(path)
            codecs = [s.get("codec_name") for s in streams]
            if name == "hevc":
                self.assertIn("hevc", codecs)
            if name == "sub":
                self.assertIn("ass", codecs)
            mark = self.proc.frame_mark()
            resp = self.proc.rpc("load", file=path)
            self.assertTrue(resp["ok"], msg=name)
            dur = self._wait_duration(mark)
            self.assertAlmostEqual(dur["ms"], 10000, delta=400, msg=name)
            self.proc.rpc("seek", ms=5000)
            time.sleep(0.4)
            got = self.proc.rpc("get", name="position_ms")["result"]["value"]
            self.assertAlmostEqual(got, 5000, delta=40, msg=name)
            fps = self.proc.rpc("get", name="fps")["result"]["value"]
            self.assertAlmostEqual(fps, 30.0, delta=0.5, msg=name)
            RESULTS["format_%s" % name] = {"codecs": codecs,
                                           "duration_ms": dur["ms"],
                                           "seek5000_ms": got}
            print("  [P4] format %-5s codecs=%s ok" % (name, codecs))

    # ---------- 7. rect 几何同步（SetWindowPos 生效回读） ----------
    def test_g_rect(self):
        r1 = self.proc.rpc("rect", x=40, y=30, w=640, h=360, dpr=1.0)
        self.assertTrue(r1["ok"])
        rect1 = r1["result"]["child_rect"]
        self.assertEqual(rect1["w"], 640)
        self.assertEqual(rect1["h"], 360)
        r2 = self.proc.rpc("rect", x=100, y=60, w=800, h=450, dpr=1.0)
        rect2 = r2["result"]["child_rect"]
        self.assertEqual(rect2["w"], 800)
        self.assertEqual(rect2["h"], 450)
        self.assertEqual(rect2["x"] - rect1["x"], 60)
        self.assertEqual(rect2["y"] - rect1["y"], 30)
        RESULTS["rect"] = {"first": rect1, "second": rect2}
        print("  [P4] rect sync ok: %s -> %s" % (rect1, rect2))

    # ---------- 8. pos 事件 40ms 节流（ADR 冻结值） ----------
    def test_h_pos_throttle(self):
        self.proc.rpc("seek", ms=3000)
        self.proc.rpc("play")
        mark = self.proc.frame_mark()
        time.sleep(2.2)
        self.proc.rpc("pause", on=True)
        poses = self.proc.frames_since(mark, "pos")
        times = [t for t, _ in poses]
        deltas = [b - a for a, b in zip(times, times[1:])]
        RESULTS["pos_throttle"] = {"count_2s": len(poses),
                                   "min_gap_ms": round(min(deltas) * 1000, 1),
                                   "max_gap_ms": round(max(deltas) * 1000, 1)}
        print("  [P4] pos events in 2.2s=%d min_gap=%.1fms max_gap=%.1fms"
              % (len(poses), min(deltas) * 1000, max(deltas) * 1000))
        self.assertGreaterEqual(len(poses), 20)      # ≈25/s
        for d in deltas:                             # 节流下限：40ms 周期
            self.assertGreaterEqual(d, 0.030)
        self.assertLess(max(deltas), 0.5)

    # ---------- 9. 坏输入不炸进程 ----------
    def test_i_bad_input(self):
        mark = self.proc.frame_mark()
        self.proc.send_raw("{not json")
        _, _, resp = self.proc.wait_event("resp", timeout=3, since=mark)
        self.assertFalse(resp["ok"])
        self.assertIn("badjson", resp["err"])
        mark = self.proc.frame_mark()
        resp = self.proc.rpc("no_such_op")
        self.assertFalse(resp["ok"])
        self.assertIn("unknown op", resp["err"])
        resp = self.proc.rpc("get", name="speed")   # 存活核查
        self.assertTrue(resp["ok"])
        self.assertAlmostEqual(resp["result"]["value"], 1.0, places=3)

    # ---------- 10. quit 收口（最后执行：会结束常驻 daemon） ----------
    def test_z_quit_cleanup(self):
        mark = self.proc.frame_mark()
        resp = self.proc.rpc("quit")
        self.assertTrue(resp["ok"])
        self.proc.wait_event("bye", timeout=10, since=mark)
        rc = self.proc.p.wait(timeout=10)
        self.assertEqual(rc, 0)
        self.assertFalse(self.proc.alive())
        print("  [P4] quit -> resp+bye, exit=%s, frames log=%s" % (rc, LOG_FRAMES))


class PlayerDaemonEofTest(unittest.TestCase):
    """stdin EOF 与 quit 等价的第二条收口路径。"""

    def test_eof_shutdown(self):
        ensure_media()
        probe = _Probe()
        try:
            proc = _DaemonProc(probe.hwnd)
            try:
                proc.wait_event("ready", timeout=20)
                proc.rpc("load", file=MEDIA["mp4"])
                proc.wait_event("duration", timeout=15,
                                pred=lambda f: f.get("ms", 0) > 0)
                proc.p.stdin.close()   # EOF
                proc.wait_event("bye", timeout=10)
                rc = proc.p.wait(timeout=10)
                self.assertEqual(rc, 0)
            finally:
                proc.close()
        finally:
            probe.close()
        print("  [P4] EOF -> bye, exit=0")


class PlayerDaemonFatalTest(unittest.TestCase):
    """致命错误兜底：无效父 HWND → stderr NDJSON + bye(fatal) + exit 1。"""

    def test_invalid_parent(self):
        proc = _DaemonProc(0xFFFFFF00)   # 无效 HWND
        try:
            proc.wait_event("bye", timeout=15,
                            pred=lambda f: bool(f.get("fatal")))
            rc = proc.p.wait(timeout=10)
            self.assertEqual(rc, 1)
            self.assertIn("fatal", proc.stderr_text())
        finally:
            proc.close(force=True)
        print("  [P4] fatal path -> bye{fatal}, exit=1")


class EngineAndKbIsolationTest(unittest.TestCase):
    """引擎零改动 + 学习库零写入（前后指纹一致）。"""

    def test_fingerprints_unchanged(self):
        for path, before in ENGINE_BEFORE.items():
            self.assertEqual(_fingerprint(path), before, msg=path)
        if KB_BEFORE is not None:
            self.assertEqual(_fingerprint(REAL_KB), KB_BEFORE, msg=REAL_KB)
        print("  [P4] engine files + learned KB fingerprints unchanged")


if __name__ == "__main__":
    unittest.main()
