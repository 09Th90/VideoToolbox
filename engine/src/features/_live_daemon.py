# -*- coding: utf-8 -*-
# @version 4.24.0
"""_live_daemon —— 实时字幕常驻子进程（Round9 C-1 · I7 D-2）。

ADR：``docs/round9/live-adr.md``（D-2 段 + 裁决修正 R-1/R-8）；
契约：``contracts/live-service.schema.json``。

由 TS 主进程 supervisor 或测试直接 ``python src/features/_live_daemon.py``
拉起；stdio NDJSON（行分隔 JSON、显式 UTF-8）。三类帧：

* 请求 ``{requestId, op, params}``；
* 响应 ``{requestId, ok:true, result}`` 或 ``{requestId, ok:false,
  error:{code,message,detail,retryable}}``；
* 事件 ``{seq, type, payload}``，type ∈ started/cues/error/drop/config/
  source_switched/stopped（R-1：``stopped`` 为源码实有事件）。

职责边界（D-2 / D-7 切分）
-------------------------
* **本壳负责**：进程托管、信封映射、requestId 关联、事件 seq、单实例锁、
  启动期 prod 配置拒绝、测试旗标校验、假 ASR 夹具装配。
* **不重写** ``features/live/**``：VAD / 分段 / 路由 / sinks / 音源工厂 /
  校准适配全部复用 ``LiveService`` 既有实现。
* 崩溃重启 ≤3 次的重启预算归 TS supervisor；本进程不自行重启，崩溃时写
  崩溃标记文件并以非零退出码退出。

测试旗标（产品 argv 永不含）
---------------------------
* ``--fake-asr`` + ``--fixture-wav`` 必须成对出现：不加载引擎、不开 socket，
  用 wav 夹具按 ``audio.frame_ms`` 切框，走既有 VAD/分段/写出链路；转写文本
  为确定性占位文案，但 Cue 构造与 sinks 链路不绕过。
* 测试旗标 × 生产配置路径共存且未显式 ``--allow-prod-config`` → 拒绝启动
  （口径对齐 pipeline daemon ``refuse-prod-state``）。
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import queue
import sys
import threading
import time
import traceback
from datetime import datetime, timezone

# ---------------------------------------------------------------
# 路径：脚本方式运行（含 python -I 隔离）时让 features.* 可导入。
# ---------------------------------------------------------------
_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.dirname(_HERE)
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features import _service_kit as kit  # noqa: E402  (纯标准库骨架)

ServiceError = kit.ServiceError

#: 协议版本（锁文件 / 握手帧 version 同源）
PROTOCOL_VERSION = "1.0.0"
SERVICE_SCOPE = "live"
LOCK_NAME = "live_daemon.lock"
CRASH_NAME = "live_daemon.crash.json"

#: 确定性退出码（供 supervisor 计数判定；对齐 pipeline daemon）
EXIT_OK = 0
EXIT_CRASH = 1
EXIT_ALREADY_RUNNING = 2
EXIT_REFUSE_PROD = 3

OPS = (
    "live.start",
    "live.stop",
    "live.status",
    "live.config.get",
    "live.config.set",
    "live.switchSource",
    "live.deps.install",
    "live.quit",
)

SOURCE_KINDS = ("loopback", "mic", "wav")

#: 错误码 retryable 口径：仅 timeout 可重试；其余不可重试。
ServiceError.RETRYABLE = {"timeout"}

_APP_ROOT = os.path.dirname(_SRC)


def _iso_ts() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _norm(path: str) -> str:
    try:
        return os.path.normcase(os.path.abspath(path))
    except OSError:
        return os.path.normcase(str(path))


def _production_config_path() -> str:
    """独立于 VT_DATA_ROOT 解析真实生产 live_config.json（config.py 同口径）。"""
    root = _APP_ROOT
    pointer = os.path.join(_APP_ROOT, "data_dir.txt")
    try:
        if os.path.isfile(pointer):
            with open(pointer, encoding="utf-8-sig") as f:
                v = f.read().strip().strip('"')
            if v:
                root = os.path.abspath(v)
    except OSError:
        pass
    return os.path.join(root, "data", "live_config.json")


# ===============================================================
# 单实例锁（pid 存活 + 进程身份双校验；陈旧锁回收并写日志）
# 骨架照抄 _pipeline_daemon.py（D-2：沿用既有 daemon 范式）。
# ===============================================================
kernel32 = ctypes.windll.kernel32
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
ERROR_INVALID_PARAMETER = 87


def _pid_alive(pid: int) -> bool:
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if h:
        kernel32.CloseHandle(h)
        return True
    return ctypes.GetLastError() != ERROR_INVALID_PARAMETER


def _pid_exe_name(pid: int):
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return None
    try:
        size = wt.DWORD(260)
        buf = ctypes.create_unicode_buffer(260)
        ok = kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size))
        if not ok:
            return None
        return os.path.basename(buf.value).lower()
    finally:
        kernel32.CloseHandle(h)


class _Lock:
    """``<data-root>\\live_daemon.lock``：pid + 启动时间 + 协议版本。"""

    def __init__(self, path: str, log):
        self.path = path
        self._log = log
        self._held = False

    def acquire(self) -> str:
        old_pid = 0
        if os.path.isfile(self.path):
            try:
                with open(self.path, "r", encoding="utf-8") as f:
                    old = json.loads(f.read() or "{}")
            except Exception:  # noqa: BLE001  锁损坏：按陈旧回收
                old = {}
            old_pid = int(old.get("pid") or 0)
            if old_pid and _pid_alive(old_pid):
                old_exe = _pid_exe_name(old_pid)
                cur_exe = os.path.basename(sys.executable).lower()
                if old_exe is not None and old_exe != cur_exe:
                    self._log(f"陈旧锁回收：pid {old_pid} 镜像 {old_exe} 非本 daemon 解释器")
                else:
                    return "conflict"
            else:
                self._log(f"陈旧锁回收：pid {old_pid} 已不存在")
            try:
                os.remove(self.path)
            except OSError:
                pass
        payload = {
            "pid": os.getpid(),
            "startedAt": _iso_ts(),
            "protocol": PROTOCOL_VERSION,
            "script": os.path.abspath(__file__),
            "exe": sys.executable,
        }
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        self._held = True
        return "stale-reclaimed" if old_pid else "held"

    def release(self):
        if not self._held:
            return
        self._held = False
        try:
            if os.path.isfile(self.path):
                with open(self.path, "r", encoding="utf-8") as f:
                    cur = json.loads(f.read() or "{}")
                if int(cur.get("pid") or 0) == os.getpid():
                    os.remove(self.path)
        except OSError:
            pass


# ===============================================================
# 假 ASR 后端（仅 --fake-asr 测试模式装配；不联网、不起引擎）
# ===============================================================
class _FakeAsrBackend:
    """确定性占位后端：复用 Cue 构造与 sinks，转写文本为固定占位文案。

    同时顶替 ``local`` 与 ``cloud`` 装配位：interim 走云端分支语义，终版走
    本地分支语义；``backend`` 标记为 ``local``（schema 枚举内）。
    """

    name = "local-index-echo"

    def __init__(self):
        self.calls = 0
        self.cues = 0
        self.errors = 0
        self.empty_segments = 0
        self.last_error = None
        self.last_latency_s = 0.0

    @property
    def configured(self) -> bool:
        return True

    # -- local 位 -------------------------------------------------
    def produce(self, seg) -> list:
        from features.live.cue import Cue  # noqa: PLC0415

        self.calls += 1
        if getattr(seg, "interim", False):
            cue = Cue.from_cloud(
                f"fixture interim {seg.seq}", "",
                seq=seg.seq, t0_ms=seg.t0_ms,
                duration_ms=seg.duration_ms,
                backend="local", interim=True)
            self.cues += 1
            return [cue]
        cue = Cue(
            seq=seg.seq,
            main=f"夹具译文第{seg.seq}段",
            sub=f"fixture transcript segment {seg.seq}",
            backend="local", degraded=False, fallback_from=None,
            interim=False, t0_ms=seg.t0_ms,
            duration_ms=seg.duration_ms)
        self.cues += 1
        return [cue]

    def stats(self) -> dict:
        return {
            "name": self.name,
            "configured": True,
            "calls": self.calls,
            "cues": self.cues,
            "errors": self.errors,
            "engine_started": False,
            "engine_running": False,
            "start_error": None,
            # cloud 位字段（schema CloudStats 要求）
            "model": "fixture-placeholder",
            "protocol": "fake",
            "url": "",
            "empty_segments": self.empty_segments,
            "last_error": self.last_error,
            "last_latency_s": self.last_latency_s,
            "translator": "fake",
        }


# ===============================================================
# daemon 主体
# ===============================================================
class LiveDaemon:
    def __init__(self, args):
        self.args = args
        self.out_lock = threading.Lock()
        self.stop_flag = threading.Event()
        self._seq = 0
        self._logf = None
        if args.log:
            self._logf = open(args.log, "a", encoding="utf-8", buffering=1)
        self._lock = None
        self.service = None
        self.ui_queue: queue.Queue | None = None
        self._last_snap = None
        root = (os.environ.get("VT_DATA_ROOT") or "").strip() or _APP_ROOT
        self._crash_path = os.path.join(os.path.abspath(root), CRASH_NAME)
        self._started = time.perf_counter()
        self._stop_reason = "stop"
        self.qt_modules: list[str] = []

    # ---------- 输出通道 ----------
    def _log(self, line: str):
        if self._logf:
            self._logf.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), line))

    def _emit(self, obj: dict):
        line = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        with self.out_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        self._log("PY> " + line)

    def _next_seq(self) -> int:
        with self.out_lock:
            self._seq += 1
            return self._seq

    def _emit_event(self, kind: str, payload: dict):
        self._emit({"seq": self._next_seq(), "type": kind, "payload": payload})

    # ---------- 引擎装配（env 就位后才 import） ----------
    def _bootstrap(self):
        # 实时 daemon 没有 Qt；声纹模块解析 tools/data 时不要为了拿常量把
        # 整个 GUI 引擎（video_toolbox）导入进来。离线 Qt 进程不设此旗标。
        os.environ.setdefault("VT_SKIP_VIDEO_TOOLBOX", "1")
        from features.live.config import LiveConfig  # noqa: PLC0415
        from features.live.service import LiveService  # noqa: PLC0415

        # 配置文件：--live-config > VT_DATA_ROOT/data/live_config.json。
        prod_cfg = _production_config_path()
        if self.args.live_config:
            cfg_path = os.path.abspath(self.args.live_config)
        else:
            cfg_path = os.path.join(
                os.path.abspath(
                    (os.environ.get("VT_DATA_ROOT") or "").strip() or _APP_ROOT),
                "data", "live_config.json")
        self.prod_cfg = prod_cfg
        self.cfg_path = cfg_path

        # 防误开闸：测试旗标 × 生产配置共存 → 拒绝启动（对齐 refuse-prod-state）。
        test_mode = bool(self.args.fake_asr or self.args.fixture_wav)
        if test_mode and not self.args.allow_prod_config:
            if _norm(cfg_path) == _norm(prod_cfg):
                raise ServiceError(
                    "refuse-prod-config",
                    "refuse: test flags on production live_config.json",
                    detail="测试旗标（--fake-asr/--fixture-wav）指向生产配置；"
                           "测试必须使用 --data-root / --live-config 指向临时目录。",
                    status="failed", retryable=False)

        cfg = LiveConfig.load(cfg_path if self.args.live_config else None)

        # 零写入护栏：配置文件落在生产 data 且未豁免时，热更新只进内存不落盘。
        if _norm(str(cfg.file_path)) == _norm(prod_cfg) \
                and not self.args.allow_prod_config:
            cfg.save = lambda path=None: None  # type: ignore[method-assign]

        ui_queue: queue.Queue = queue.Queue(maxsize=512)
        self.ui_queue = ui_queue
        service = LiveService(cfg=cfg, ui_queue=ui_queue)
        self.service = service

        # 假 ASR 装配：替换 local/cloud 与路由双后端；不起引擎、不开 socket。
        if self.args.fake_asr:
            self._install_fake_asr(cfg)

        # 锁文件随数据根（VT_DATA_ROOT 解析后的程序根）。
        lock_dir = os.path.abspath(
            (os.environ.get("VT_DATA_ROOT") or "").strip() or _APP_ROOT)
        self._lock = _Lock(os.path.join(lock_dir, LOCK_NAME), self._log)
        verdict = self._lock.acquire()
        if verdict == "conflict":
            raise ServiceError(
                "already-running",
                "另一个 live daemon 实例正在运行（单实例冲突）。",
                status="failed", retryable=False)

        self._crash_path = os.path.join(lock_dir, CRASH_NAME)
        try:
            if os.path.isfile(self._crash_path):
                os.remove(self._crash_path)
        except OSError:
            pass

        # 无 Qt 断言（D-2 验收点：冷启动不 import PySide6/PyQt6/shiboken6）。
        self.qt_modules = [m for m in sys.modules
                           if m.split(".")[0] in ("PySide6", "PyQt6", "shiboken6")]

    def _install_fake_asr(self, cfg):
        fake = _FakeAsrBackend()
        svc = self.service
        svc.local = fake
        svc.cloud = fake
        svc.router.local = fake
        svc.router.cloud = fake
        # 路由初始置 CLOUD：interim 快照走云端分支语义（假后端同体承接）。
        svc.router._state = "CLOUD"  # noqa: SLF001  壳层装配位，不改 live 源码
        svc.router._no_probe = False
        # 夹具 wav 写入源配置；离线回归（realtime=False，loop=False）。
        fixture = os.path.abspath(self.args.fixture_wav)
        cfg.hot_update({
            "source.type": "wav",
            "source.wav": fixture,
            "source.realtime": False,
            "source.loop": False,
        })

    # ---------- 状态快照（映射到 schema LiveStatus/LiveStats） ----------
    def _status(self) -> dict:
        st = self.service.stats()
        router = dict(st.get("router") or {})
        # schema RouterStats.events 为整数；源码为事件列表，取长度。
        events = router.get("events")
        router["events"] = len(events) if isinstance(events, list) else int(events or 0)
        # schema RouterStats.backend 枚举 cloud/local/fallback/null；源码给的是
        # 后端实现名（如 local-index-echo），按路由状态归一到枚举。
        _state = router.get("state")
        router["backend"] = {"CLOUD": "cloud", "LOCAL": "local",
                             "PROBING": None}.get(_state)

        source = dict(st.get("source") or {})
        if "name" not in source:
            source = {"name": ""}

        srt_path = str(st.get("srt") or "")
        records = 0
        sink_records: list[dict] = []
        for sink in getattr(self.service.sinks, "sinks", []):
            s_stats = sink.stats() if hasattr(sink, "stats") else {}
            name = str(s_stats.get("name") or getattr(sink, "name", ""))
            rec = int(s_stats.get("cues", s_stats.get("records", 0)) or 0)
            sink_records.append({"name": name, "records": rec})
            if name == "srt":
                records = rec

        calib = dict(st.get("calib") or {})
        # schema CalibStats.normalized 为整数；源码 last_mode 是字符串模式名。
        try:
            calib["normalized"] = int(calib.get("normalized") or 0)
        except (TypeError, ValueError):
            calib["normalized"] = 0

        stats = {
            "running": bool(st.get("running")),
            "router": router,
            "bus": st.get("bus") or {},
            "source": source,
            "vad": st.get("vad") or {},
            "local": st.get("local") or {},
            "cloud": st.get("cloud") or {},
            "calib": calib,
            "voiceprint": st.get("voiceprint") or {},
            "sinks": {"sinks": sink_records},
            "srt": {"path": srt_path, "records": records},
            "asr_configured": bool(st.get("asr_configured")),
            "local_configured": bool(st.get("local_configured")),
            "segments_produced": int(st.get("segments_produced") or 0),
            "uptime_s": float(st.get("uptime_s") or 0.0),
            "last_error": st.get("last_error") or None,
        }
        return {
            "running": bool(self.service.is_running),
            "state": self.service.router.state,
            "stats": stats,
            "srt_path": srt_path,
            "deps": self.service.deps_status(),
        }

    def _config_snapshot(self) -> dict:
        return self.service.cfg.snapshot(redacted=False)

    # ---------- service 事件回调（ui_queue → 事件帧） ----------
    def _bridge_loop(self):
        while not self.stop_flag.is_set():
            try:
                msg = self.ui_queue.get(timeout=0.2)
            except queue.Empty:
                continue
            try:
                self._handle_service_msg(msg)
            except Exception:  # noqa: BLE001  事件推送异常不打断调度
                pass

    def _handle_service_msg(self, msg: dict):
        if not isinstance(msg, dict):
            return
        kind = msg.get("type")
        if kind == "started":
            cfg = self.service.cfg
            self._emit_event("started", {
                "source": cfg.get("source", "type", "loopback"),
                "device": str(cfg.get("source", "device", "") or ""),
            })
        elif kind == "cues":
            self._emit_event("cues", {
                "cues": msg.get("cues") or [],
                "newest": int(msg.get("newest") or 0),
            })
        elif kind == "error":
            self._emit_event("error", {
                "message": str(msg.get("message") or ""),
                "lastError": self.service.last_error or None,
            })
        elif kind == "drop":
            reason, seq = self._parse_drop(str(msg.get("message") or ""))
            self._emit_event("drop", {
                "message": str(msg.get("message") or ""),
                "reason": reason,
                "seq": seq,
            })
        elif kind == "config":
            # config 事件的 applied/rejected 由 config.set op 响应口径发出；
            # 这里只转发日志性消息，不重复推结构化载荷。
            return
        elif kind == "source_switched":
            cfg = self.service.cfg
            self._emit_event("source_switched", {
                "source": cfg.get("source", "type", "loopback"),
                "device": str(cfg.get("source", "device", "") or ""),
            })
        elif kind == "stopped":
            reason = "capture-error" if self.service.last_error else self._stop_reason
            self._emit_event("stopped", {"reason": reason})

    @staticmethod
    def _parse_drop(message: str) -> tuple[str, int]:
        # 源码文案：``<reason> seq=<n>``（service.py:318）。
        try:
            head, _, tail = message.partition(" seq=")
            reason = head.strip()
            if reason not in ("oldest", "stale"):
                reason = "oldest"
            return reason, int(tail.strip())
        except (ValueError, AttributeError):
            return "oldest", 0

    # ---------- 参数校验 ----------
    @staticmethod
    def _read_params(o: dict) -> dict:
        params = o.get("params")
        if params is None:
            return {}
        if not isinstance(params, dict):
            raise ServiceError("invalid-request", "params 必须是 JSON 对象。")
        return params

    @staticmethod
    def _read_str(params: dict, key: str, default: str = "") -> str:
        val = params.get(key, default)
        if val is None:
            return default
        if not isinstance(val, str):
            raise ServiceError("invalid-request", f"{key} 必须是字符串。")
        return val

    def _map_source_error(self, e: Exception) -> ServiceError:
        text = f"{e!r}"
        if isinstance(e, FileNotFoundError):
            return ServiceError("wav-not-found", "WAV 夹具不存在。",
                                detail=text, retryable=False)
        if isinstance(e, ValueError):
            return ServiceError("invalid-source", "音源参数无效。",
                                detail=text, retryable=False)
        if isinstance(e, (ImportError, ModuleNotFoundError, RuntimeError)):
            return ServiceError("asr-unavailable",
                                "采集后端不可用（依赖缺失或无可用设备），麦克风 / 内录不可用。",
                                detail=text, retryable=False)
        return ServiceError("engine-error", "音源装配失败。",
                            detail=text, retryable=False)

    # ---------- op 分发 ----------
    def _run_op(self, op: str, params: dict) -> dict:
        if op == "live.start":
            return self._op_start(params)
        if op == "live.stop":
            return self._op_stop(params)
        if op == "live.status":
            return self._status()
        if op == "live.config.get":
            return {"config": self._config_snapshot()}
        if op == "live.config.set":
            return self._op_config_set(params)
        if op == "live.switchSource":
            return self._op_switch_source(params)
        if op == "live.deps.install":
            return self._op_deps_install(params)
        if op == "live.quit":
            return {"saved": True}
        raise ServiceError("invalid-request", "未知 op：%s" % op)

    def _op_deps_install(self, params: dict) -> dict:
        """首跑补装：capture / local_asr / all；进度走 deps_progress 事件。"""
        component = str(params.get("component") or "all").strip().lower()
        if component not in ("capture", "local_asr", "all"):
            raise ServiceError("invalid-request",
                               "component 只能是 capture / local_asr / all。")
        if self.service is not None and self.service.is_running:
            raise ServiceError("engine-error",
                               "请先停止实时字幕，再补装组件。",
                               retryable=False)

        from core.download.deps import (  # noqa: PLC0415
            ensure_crispasr, ensure_soundcard)

        def progress(payload):
            data = dict(payload) if isinstance(payload, dict) else {
                "message": str(payload)}
            data.setdefault("component",
                            component if component != "all" else "capture")
            self._emit_event("deps_progress", data)

        if component in ("capture", "all"):
            ok, msg = ensure_soundcard(progress=progress, log=self._log)
            if not ok:
                raise ServiceError("engine-error", "系统内录组件补装失败。",
                                   detail=msg, retryable=True)

        if component in ("local_asr", "all"):
            ok, msg = ensure_crispasr(progress=progress, log=self._log)
            deps = self.service.deps_status()
            if not ok:
                if deps["local_asr"]["ok"]:
                    raise ServiceError(
                        "asr-unavailable",
                        "Index-Echo 补装失败，已使用 faster-whisper 本地兜底。",
                        detail=msg, retryable=True)
                raise ServiceError("asr-unavailable", "本地 ASR 补装失败。",
                                   detail=msg, retryable=True)

        backend = None
        if component in ("local_asr", "all"):
            try:
                backend = self.service.reload_local()
            except Exception as e:  # noqa: BLE001
                self._log("warn", "本地后端热切换失败：%r" % (e,))

        return {"ok": True, "component": component,
                "backend": backend,
                "deps": self.service.deps_status()}

    @staticmethod
    def _validate_wav_head(path: str) -> None:
        """启动前预检 WAV 口径（16k/mono/s16le）；与 WavSource._check 同口径。

        音源构造期不打开文件，非法采样率原本要到采集线程首帧才爆；壳层预检
        把非法格式前置为同步错误帧，便于 supervisor 判定回滚。
        """
        import wave  # noqa: PLC0415
        try:
            with wave.open(path, "rb") as w:
                ok = (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (16000, 1, 2)
                detail = (f"{w.getframerate()}Hz/{w.getnchannels()}ch/"
                          f"{w.getsampwidth() * 8}bit: {path}")
        except FileNotFoundError:
            raise
        except Exception as e:  # noqa: BLE001
            raise ServiceError("invalid-source", "非法 WAV 文件。",
                               detail=f"{path}: {e!r}", retryable=False) from e
        if not ok:
            raise ServiceError("invalid-source",
                               "WAV 必须是 16kHz/mono/s16le。",
                               detail=detail, retryable=False)

    def _op_start(self, params: dict) -> dict:
        source = self._read_str(params, "source", "")
        device = self._read_str(params, "device", "")
        wav = self._read_str(params, "wav", "")

        if source and source not in SOURCE_KINDS:
            raise ServiceError("invalid-source",
                               "source 必须是 loopback / mic / wav。",
                               detail=f"source={source!r}", retryable=False)

        # R-8：wav 便利形 —— 先热更新 source.wav 再启动；不新增服务方法。
        if wav:
            if not os.path.isabs(wav):
                raise ServiceError("invalid-request", "wav 必须是绝对路径。")
            if not os.path.isfile(wav):
                raise ServiceError("wav-not-found", "WAV 文件不存在。",
                                   detail=wav, retryable=False)
            self._validate_wav_head(wav)
            self.service.apply_hot_update({"source.wav": wav})
            if not source:
                source = "wav"
        if not source:
            source = self.service.cfg.get("source", "type", "loopback")

        try:
            self.service.start(source or None, device or None)
        except ServiceError:
            raise
        except Exception as e:  # noqa: BLE001  源码已回滚到停止态；错误交回信封
            from features.live.voiceprint_filter import (  # noqa: PLC0415
                LiveVoiceprintError)
            if isinstance(e, LiveVoiceprintError):
                raise ServiceError(
                    "voiceprint-unavailable", str(e),
                    detail="实时声纹过滤前置条件不满足；未进入运行态。",
                    retryable=False) from e
            raise self._map_source_error(e)
        return {"running": bool(self.service.is_running), "status": self._status()}

    def _op_stop(self, params: dict) -> dict:
        # 任务口径：drain 缺省 True（仅 params.drain === false 时立即停止）。
        drain = params.get("drain", True)
        if not isinstance(drain, bool):
            raise ServiceError("invalid-request", "drain 必须是布尔值。")
        self._stop_reason = "stop"
        self.service.stop(drain=drain)
        return {"running": bool(self.service.is_running), "status": self._status()}

    def _op_config_set(self, params: dict) -> dict:
        patch = params.get("patch")
        if not isinstance(patch, dict):
            raise ServiceError("invalid-request", "patch 必须是 JSON 对象。")
        applied, rejected = self.service.apply_hot_update(patch)
        applied_keys = list(applied.keys())
        self._emit_event("config", {"applied": applied_keys, "rejected": list(rejected)})
        return {"applied": applied_keys, "rejected": list(rejected),
                "status": self._status()}

    def _op_switch_source(self, params: dict) -> dict:
        source = self._read_str(params, "source", "")
        device = self._read_str(params, "device", "")
        if source not in SOURCE_KINDS:
            raise ServiceError("invalid-source",
                               "source 必须是 loopback / mic / wav。",
                               detail=f"source={source!r}", retryable=False)
        try:
            self.service.switch_source(source, device)
        except ServiceError:
            raise
        except Exception as e:  # noqa: BLE001
            raise self._map_source_error(e)
        return {"status": self._status()}

    # ---------- 响应信封（严格对齐 schema：无 version/op/status 额外字段） ----------
    def _success(self, rid, result: dict) -> dict:
        return {"requestId": rid, "ok": True, "result": result}

    def _failure(self, rid, err: ServiceError) -> dict:
        error = {"code": err.code, "message": err.message,
                 "detail": err.detail, "retryable": bool(err.retryable)}
        return {"requestId": rid, "ok": False, "error": error}

    # ---------- 主循环 ----------
    def run(self) -> int:
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")

        self._bootstrap()

        startup_ms = round((time.perf_counter() - self._started) * 1000, 2)
        self._log("bootstrap ok, startupMs=%s, config=%s" % (startup_ms, self.cfg_path))
        self._emit({"event": "ready", "pid": os.getpid(),
                    "protocol": PROTOCOL_VERSION, "startupMs": startup_ms,
                    "configPath": self.cfg_path,
                    "fakeAsr": bool(self.args.fake_asr),
                    "qtModules": self.qt_modules})

        threading.Thread(target=self._bridge_loop, name="live-bridge",
                         daemon=True).start()

        quit_requested = False
        eof = False
        try:
            for line in sys.stdin:
                line = line.strip()
                if not line:
                    continue
                try:
                    o = json.loads(line)
                except Exception as e:  # noqa: BLE001
                    self._emit(self._failure(
                        None, ServiceError("invalid-request",
                                           "bad json: %s" % e)))
                    continue
                if not isinstance(o, dict):
                    self._emit(self._failure(
                        None, ServiceError("invalid-request", "请求必须是 JSON 对象。")))
                    continue
                rid = o.get("requestId")
                op = o.get("op") or ""
                try:
                    if op not in OPS:
                        raise ServiceError("invalid-request", "未知 op：%s" % op)
                    params = self._read_params(o)
                    result = self._run_op(op, params)
                    if op == "live.quit":
                        self._emit(self._success(rid, result))
                        quit_requested = True
                        break
                    self._emit(self._success(rid, result))
                except ServiceError as e:
                    self._emit(self._failure(rid, e))
                except KeyboardInterrupt:
                    raise
                except BaseException as e:  # noqa: BLE001  单帧异常只回错误帧，不杀 daemon
                    err = ServiceError("internal", "服务内部异常：%s" % e)
                    self._emit(self._failure(rid, err))
                    self._log("op %s 未捕获异常: %s" % (op, traceback.format_exc()))
        except KeyboardInterrupt:
            pass
        else:
            eof = True  # stdin 自然关闭（supervisor 关管道）：按正常收口处理

        clean = quit_requested or eof
        self._shutdown(clean=clean)
        return EXIT_OK if clean else EXIT_CRASH

    # ---------- 收口 ----------
    def _shutdown(self, clean: bool):
        self.stop_flag.set()
        try:
            if self.service is not None:
                self._stop_reason = "stop"
                self.service.stop(drain=True)
        except Exception:  # noqa: BLE001
            pass
        if self._lock is not None:
            self._lock.release()
        self._emit({"event": "bye", "clean": bool(clean)})
        if self._logf:
            try:
                self._logf.flush()
                self._logf.close()
            except Exception:  # noqa: BLE001
                pass
            self._logf = None

    def _close_log_safe(self):
        if self._logf:
            try:
                self._logf.flush()
                self._logf.close()
            except Exception:  # noqa: BLE001
                pass
            self._logf = None

    def _write_crash(self, err: BaseException):
        try:
            os.makedirs(os.path.dirname(self._crash_path), exist_ok=True)
            with open(self._crash_path, "w", encoding="utf-8") as f:
                json.dump({"pid": os.getpid(), "ts": _iso_ts(),
                           "type": type(err).__name__,
                           "message": str(err)[:1000],
                           "trace": traceback.format_exc()[-2000:]},
                          f, ensure_ascii=False, indent=2)
        except OSError:
            pass


def _parse_args(argv):
    ap = argparse.ArgumentParser(
        description="live daemon (Round9 C-1, JSON lines over stdio)")
    ap.add_argument("--data-root", default="",
                    help="数据根目录（导入引擎前落 VT_DATA_ROOT；测试必须指向临时目录）")
    ap.add_argument("--live-config", default="",
                    help="显式 live_config.json 路径覆盖")
    ap.add_argument("--fake-asr", action="store_true",
                    help="假 ASR 夹具模式（测试隔离；禁止用于生产配置）")
    ap.add_argument("--fixture-wav", default="",
                    help="夹具 WAV 绝对路径（与 --fake-asr 成对出现）")
    ap.add_argument("--allow-prod-config", action="store_true",
                    help="豁免测试旗标 × 生产配置的拒绝（产品启动参数永远不带）")
    ap.add_argument("--log", default="", help="诊断日志路径（stdout 帧回写）")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    args = _parse_args(argv)

    # --data-root 必须在 import 引擎/路径模块之前落 VT_DATA_ROOT。
    dr = (args.data_root or "").strip().strip('"')
    if dr:
        os.environ["VT_DATA_ROOT"] = os.path.abspath(dr)

    # 测试旗标成对校验（产品 argv 永不含这两个开关）。
    if bool(args.fake_asr) != bool(args.fixture_wav):
        sys.stderr.write(
            "invalid-request: --fake-asr 与 --fixture-wav 必须成对出现。\n")
        return EXIT_REFUSE_PROD
    if args.fake_asr and args.fixture_wav:
        if not os.path.isabs(args.fixture_wav):
            sys.stderr.write("invalid-request: --fixture-wav 必须是绝对路径。\n")
            return EXIT_REFUSE_PROD
        if not os.path.isfile(args.fixture_wav):
            sys.stderr.write("wav-not-found: 夹具 WAV 不存在：%s\n" % args.fixture_wav)
            return EXIT_REFUSE_PROD

    daemon = LiveDaemon(args)
    try:
        return daemon.run()
    except ServiceError as e:
        # 启动期拒绝（already-running / refuse-prod-config）：stderr 一行，非零退出。
        sys.stderr.write("%s: %s\n" % (e.code, e.message))
        if e.detail:
            sys.stderr.write("%s\n" % e.detail)
        daemon._log("startup refused: %s %s" % (e.code, e.message))
        daemon._close_log_safe()
        return EXIT_ALREADY_RUNNING if e.code == "already-running" else EXIT_REFUSE_PROD
    except BaseException as e:  # noqa: BLE001  致命兜底：崩溃标记 + 非零退出
        try:
            daemon._write_crash(e)
        except Exception:  # noqa: BLE001
            pass
        daemon._log("fatal: %s: %s" % (type(e).__name__, e))
        daemon._close_log_safe()
        return EXIT_CRASH


if __name__ == "__main__":
    sys.exit(main())
