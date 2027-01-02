# -*- coding: utf-8 -*-
"""_pipeline_daemon —— 流水线常驻子进程（Round8 B-1 · I6）。

ADR：``docs/round8/pipeline-adr.md``；契约：``contracts/pipeline-service.schema.json``。
由 TS 主进程（B-2 supervisor，本包不接线）或测试直接
``python src/features/_pipeline_daemon.py`` 拉起；stdio JSON 行协议，仿
``_player_daemon.py`` 的常驻结构。

职责边界（B-1 / B-2 切分，ADR D3）
------------------------------------
* **B-1 负责**：冷启动恢复幂等（复用 ``Pipeline._load`` 既有 RUNNING→READY 语义）、
  单实例锁、``quit`` 落盘收口、确定性退出码 + 崩溃标记文件。
* **崩溃重启 ≤3 次的重启预算归 B-2 的 TS supervisor**：本进程**不自行重启**，
  只在崩溃时写崩溃标记文件并以非零退出码退出，供 supervisor 计数。

17 个 op（点分名对齐 schema）
------------------------------

``pipeline.start / status / addLink / addInput / addText / retry / cancel /
clear / scan / setAuto / setWorkers / setAsrWorkers / setCalibWorkers /
setDownloadWorkers / setPublishWorkers / setOutputWorkers / quit``。
**不提供** ``setAiCalib``（ADR D6：ai_calib 页面只读）。

生产状态保护（ADR D10，最高硬约束）
-----------------------------------
* ``--data-root`` / ``--state-file`` 显式覆盖；测试一律指 ``%TEMP%`` 临时数据根。
* ``--fake-stages`` 与生产 ``STATE_FILE`` 同时出现 → 直接拒绝启动并报错退出
  （``refuse: fake-stages on production state``，非零退出码 3）；仅显式
  ``--allow-prod-state`` 豁免（产品启动参数永远不带）。
* daemon 不 import ``features.pipeline.page``（避开 QtWidgets/QtGui/QtSvg，
  实测 Qt 模块数见 ADR D11）；不建 QApplication、不起 Qt 事件循环。
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import subprocess
import sys
import threading
import time
import traceback
from datetime import datetime, timezone

# 2026-12-09：本进程的 stdin 是 Electron 的 IPC 管道。任何未显式指定 stdin 的
# 子进程都会继承它——实测 python.exe / yt-dlp.exe 会在解释器启动阶段卡死
# （CPU≈0、0 字节输出、线程停在 EventPair，直到外层 180s 超时）。这里统一把
# 「未指定」的 stdin 置为 DEVNULL；显式 stdin=PIPE 的（agent-host 的 stdio
# 协议、subprocess.run(input=...)）保持原样。
if os.name == "nt" and not getattr(subprocess, "_vt_no_stdin_guard", False):
    _VT_Popen = subprocess.Popen

    class _NoStdinPopen(_VT_Popen):  # noqa: N801 - 透明替换
        def __init__(self, *args, **kwargs):
            kwargs.setdefault("stdin", subprocess.DEVNULL)
            super().__init__(*args, **kwargs)

    _NoStdinPopen.__name__ = "Popen"
    subprocess.Popen = _NoStdinPopen
    subprocess._vt_no_stdin_guard = True

# ---------------------------------------------------------------
# 路径：脚本方式运行（含 python -I 隔离）时让 features.* 可导入。
# ---------------------------------------------------------------
_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.dirname(_HERE)
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features import _service_kit as kit  # noqa: E402  (纯标准库骨架)
from features.pipeline import calib_progress as _calib_progress  # noqa: E402  (纯标准库)

ServiceError = kit.ServiceError

#: 协议版本（锁文件 / 信封 version 同源）
PROTOCOL_VERSION = "1.0.0"
SERVICE_SCOPE = "pipeline"
#: 评估周期（裁决 V-1：1000ms）
TICK_SECONDS = 1.0
LOCK_NAME = "pipeline_daemon.lock"
CRASH_NAME = "pipeline_daemon.crash.json"

#: 确定性退出码（供 B-2 supervisor 计数判定）
EXIT_OK = 0
EXIT_CRASH = 1
EXIT_ALREADY_RUNNING = 2
EXIT_REFUSE_PROD_STATE = 3

OPS = (
    "pipeline.start",
    "pipeline.status",
    "pipeline.addLink",
    "pipeline.addInput",
    "pipeline.addText",
    "pipeline.retry",
    "pipeline.cancel",
    "pipeline.clear",
    "pipeline.scan",
    "pipeline.setAuto",
    "pipeline.setWorkers",
    "pipeline.setAsrWorkers",
    "pipeline.setCalibWorkers",
    "pipeline.setDownloadWorkers",
    "pipeline.setPublishWorkers",
    "pipeline.setOutputWorkers",
    "pipeline.quit",
)

#: 错误码 retryable 口径：仅 timeout 可重试；其余不可重试。
ServiceError.RETRYABLE = {"timeout"}


def _iso_ts() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _norm(path: str) -> str:
    try:
        return os.path.normcase(os.path.abspath(path))
    except OSError:
        return os.path.normcase(str(path))


_APP_ROOT = os.path.dirname(_SRC)


def _production_state_file() -> str:
    """独立于 VT_DATA_ROOT 解析真实生产状态文件。

    开发态引擎位于 <TS 仓>/engine，生产数据根是 TS 仓根；打包态引擎位于
    <安装根>/resources/python-engine，生产数据根是安装根。测试注入的
    VT_DATA_ROOT 不能改变这个保护基准，否则 fake-stages 会绕过拒绝逻辑。
    """
    root = _APP_ROOT
    name = os.path.basename(root).lower()
    if name == "engine":
        candidate = os.path.dirname(root)
        if os.path.isfile(os.path.join(candidate, "package.json")):
            root = candidate
    elif name == "python-engine":
        candidate = os.path.dirname(os.path.dirname(root))
        if os.path.isdir(os.path.join(candidate, "resources")):
            root = candidate
    pointer = os.path.join(root, "data_dir.txt")
    try:
        if os.path.isfile(pointer):
            with open(pointer, encoding="utf-8-sig") as f:
                v = f.read().strip().strip('"')
            if v:
                root = os.path.abspath(v)
    except OSError:
        pass
    return os.path.join(root, "data", "pipeline_state.json")


# ===============================================================
# 单实例锁（pid 存活 + 进程身份双校验；陈旧锁回收并写日志）
# ===============================================================
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
kernel32.OpenProcess.restype = wt.HANDLE
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
ERROR_INVALID_PARAMETER = 87
_STILL_ACTIVE = 259


def _pid_alive(pid: int) -> bool:
    """Windows：OpenProcess 成功**且进程仍在运行**才算活着。

    2026-12-09 修复两类误判（任一都会把死锁判成「占用」，桌面应用 /
    pipeline-run CLI 永远抢不到锁，退出码 2）：
    * 僵尸进程：daemon 被强杀后，杀进程的一方若仍握着进程句柄，PID
      不会立即释放——OpenProcess 照样成功，但进程其实已退出。必须
      GetExitCodeProcess 查 STILL_ACTIVE(259)，拿到真实退出码即已死。
    * 错误码捕获：ctypes.windll 不保存 Win32 错误，ctypes.GetLastError()
      拿到的是陈旧值（实测 6），`!=87` 恒真 → 死 PID 恒判活。必须
      WinDLL(use_last_error=True) + ctypes.get_last_error()。
    """
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ctypes.get_last_error() != ERROR_INVALID_PARAMETER
    try:
        code = wt.DWORD()
        if kernel32.GetExitCodeProcess(h, ctypes.byref(code)):
            return code.value == _STILL_ACTIVE
        return True   # 查不到退出码（权限不足等）→ 保守判活
    finally:
        kernel32.CloseHandle(h)


def _pid_exe_name(pid: int):
    """返回进程镜像文件名（小写）；查不到返回 None。"""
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
    """``<data-root>\\pipeline_daemon.lock``：pid + 启动时间 + 协议版本。

    陈旧判据（ADR D2）：pid 不存在，或 pid 存在但进程镜像不属于本 daemon
    （非当前 python 解释器）→ 回收并重占，写日志；身份无法确认时保守保留，
    绝不无脑删除别人的锁。
    """

    def __init__(self, path: str, log):
        self.path = path
        self._log = log
        self._held = False

    def acquire(self) -> str:
        """返回占用结论：``held`` / ``conflict`` / ``stale-reclaimed``。"""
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
                    # pid 存活且镜像为 python：保守判定为另一实例，不删锁。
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
# daemon 主体
# ===============================================================
def _calib_chunk_stats(engine, cache, lineage_id: str) -> dict:
    """校准块进度详情（账本 head 优先，旧任务回退事件流；见 calib_progress.py）。

    模块级函数：自检/单测用 ``SimpleNamespace(engine=..., _chunk_cache={})`` 替身
    直接调用 ``_chunk_progress`` 时不需要替身具备其它方法。
    """
    if not lineage_id or engine is None:
        return _calib_progress.empty_progress()
    try:
        base = os.path.join(engine.DATA_DIR, "pipeline_work",
                            "lineage", str(lineage_id))
        round_dir = _calib_progress.find_latest_round_dir(base)
        if not round_dir:
            return _calib_progress.empty_progress()
        return _calib_progress.read_progress(round_dir, cache=cache)
    except Exception:  # noqa: BLE001
        return _calib_progress.empty_progress()


class MainCallBridge:
    """daemon → Electron 主进程的校准调用桥（stdio 双向帧）。

    在既有 daemon stdout 事件流上追加 ``{"type":"pipeline:call",...}``，
    主进程执行主进程内置 Hermes 校准桥后以 ``{"type":"pipeline:callResp",...}``
    回写 stdin。worker 线程通过 ``call()`` 同步等待；主 stdin 循环收到响应后
    调用 ``resolve_call()`` 唤醒。``call()`` 永远返回归一化信封不抛异常：

        {"ok": True, "result": {...}}
        {"ok": False, "error": {"code": "...", "message": "..."}}

    ``send()`` 用于主线程（取消/清理）非阻塞发帧：不登记等待表，响应按未知
    调用 id 忽略。
    """

    def __init__(self, emit, log=None):
        self._emit = emit
        self._log = log or (lambda *_a, **_k: None)
        self._lock = threading.Lock()
        self._pending = {}
        self._seq = 0
        self._closed = False

    @staticmethod
    def _fail(code, message):
        return {"ok": False, "error": {"code": str(code), "message": str(message)}}

    def _next_id(self):
        with self._lock:
            self._seq += 1
            return "calib-%s-%s" % (os.getpid(), self._seq)

    def send(self, method, params=None):
        """非阻塞发送调用帧；返回调用 id（失败返回空串）。"""
        call_id = self._next_id()
        with self._lock:
            closed = self._closed
        if closed:
            return ""
        try:
            self._emit({"type": "pipeline:call", "id": call_id,
                        "method": str(method), "params": dict(params or {})})
            return call_id
        except Exception as exc:  # noqa: BLE001
            self._log("pipeline:call send failed: %s" % exc)
            return ""

    def call(self, method, params=None, timeout=10.0, cancel_event=None):
        if cancel_event is not None and cancel_event.is_set():
            return self._fail("cancelled", "用户已取消")
        with self._lock:
            if self._closed:
                return self._fail("closed", "流水线进程正在关闭，无法调用内置 Hermes 校准")
            self._seq += 1
            call_id = "calib-%s-%s" % (os.getpid(), self._seq)
            entry = {"event": threading.Event(), "resp": None}
            self._pending[call_id] = entry
        try:
            try:
                self._emit({"type": "pipeline:call", "id": call_id,
                            "method": str(method), "params": dict(params or {})})
            except Exception as exc:  # noqa: BLE001
                return self._fail("internal", "发送校准调用失败：%s" % exc)
            try:
                timeout_s = max(0.1, float(timeout)) if timeout is not None else 60.0
            except (TypeError, ValueError):
                timeout_s = 10.0
            deadline = time.monotonic() + timeout_s
            while True:
                if cancel_event is not None and cancel_event.is_set():
                    return self._fail("cancelled", "用户已取消")
                remain = deadline - time.monotonic()
                if remain <= 0:
                    return self._fail("timeout", "校准调用超时：%s" % method)
                wait_s = min(remain, 0.2) if cancel_event is not None else remain
                if entry["event"].wait(wait_s):
                    resp = entry["resp"] or {}
                    break
        finally:
            with self._lock:
                self._pending.pop(call_id, None)
        if resp.get("ok"):
            result = resp.get("result")
            return {"ok": True, "result": result if isinstance(result, dict) else {}}
        err = resp.get("error") if isinstance(resp.get("error"), dict) else {}
        return self._fail(err.get("code") or "internal", err.get("message") or "校准调用失败")

    def resolve_call(self, frame):
        """主 stdin 循环收到 pipeline:callResp 后唤醒对应等待线程。"""
        call_id = str((frame or {}).get("id") or "")
        if not call_id:
            return
        with self._lock:
            entry = self._pending.get(call_id)
        if entry is None:
            return
        entry["resp"] = frame
        entry["event"].set()

    def close(self, message="流水线进程正在关闭"):
        """daemon 退出/崩溃收口：唤醒所有等待线程返回 closed，避免线程挂死。"""
        with self._lock:
            self._closed = True
            entries = list(self._pending.values())
            self._pending.clear()
        for entry in entries:
            entry["resp"] = {"ok": False, "error": {"code": "closed", "message": str(message)}}
            entry["event"].set()


class PipelineDaemon:
    def __init__(self, args):
        self.args = args
        self.out_lock = threading.Lock()
        self.stop_flag = threading.Event()
        self._seq = 0
        self._logf = None
        if args.log:
            self._logf = open(args.log, "a", encoding="utf-8", buffering=1)
        self._lock = None
        self.pipe = None
        self.registry = None
        self._last_snap = None
        # 双向校准调用桥（worker 线程 → 主进程内置 Hermes；响应由 stdin 主循环分发）。
        self._bridge = MainCallBridge(self._emit, self._log)
        # 块级进度缓存：work_dir -> (文件签名, 进度 dict)；见 features/pipeline/calib_progress.py
        self._chunk_cache = {}
        # 序列化 _push_diff（tick 线程 / pipeline 事件线程 / 主线程都会触发）
        self._push_lock = threading.Lock()
        # 日志触发的进度差分节流（monotonic 秒）
        self._last_progress_check = 0.0
        root = (os.environ.get("VT_DATA_ROOT") or "").strip() or _APP_ROOT
        self._crash_path = os.path.join(os.path.abspath(root), CRASH_NAME)
        self._started = time.perf_counter()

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

    def _emit_log(self, message: str, level: str = "info"):
        with self.out_lock:
            self._seq += 1
            seq = self._seq
        self._emit({"type": "pipeline:log", "seq": seq, "ts": _iso_ts(),
                    "scope": SERVICE_SCOPE,
                    "level": level if level in ("dim", "info", "ok", "warn", "err") else "info",
                    "message": str(message)[:4000]})

    # ---------- 引擎装配（env 就位后才 import） ----------
    def _bootstrap(self):
        import video_toolbox as engine  # noqa: PLC0415
        from features.library import media_registry  # noqa: PLC0415
        from features.pipeline import pipeline as pipe_mod  # noqa: PLC0415

        self.engine = engine
        self.pipe_mod = pipe_mod

        # 有效状态文件：--state-file > 生产 STATE_FILE（与 Qt 同源）。
        prod_state = _production_state_file()
        self.prod_state = prod_state
        state_file = (self.args.state_file or "").strip() or os.path.join(engine.DATA_DIR, "pipeline_state.json")
        self.state_file = os.path.abspath(state_file)

        # 防误开闸：fake-stages × 生产状态共存 → 拒绝启动。
        if self.args.fake_stages and not self.args.allow_prod_state:
            if _norm(self.state_file) == _norm(prod_state):
                raise ServiceError(
                    "refuse-prod-state",
                    "refuse: fake-stages on production state",
                    detail="状态文件指向生产 pipeline_state.json；测试必须使用 --data-root / --state-file 指向临时目录。",
                    status="failed", retryable=False)

        # 锁文件随数据根（VT_DATA_ROOT 解析后的程序根）。
        lock_dir = engine.DATA_ROOT
        self._lock = _Lock(os.path.join(lock_dir, LOCK_NAME), self._log)
        verdict = self._lock.acquire()
        if verdict == "conflict":
            raise ServiceError(
                "already-running",
                "另一个 pipeline daemon 实例正在运行（单实例冲突）。",
                status="failed", retryable=False)

        self._crash_path = os.path.join(lock_dir, CRASH_NAME)
        # 干净启动：清除上一次崩溃残留的标记文件。
        try:
            if os.path.isfile(self._crash_path):
                os.remove(self._crash_path)
        except OSError:
            pass

        reg = media_registry.MediaRegistry(use_watcher=False)
        self.registry = reg
        self.pipe = pipe_mod.Pipeline(
            reg, state_path=self.state_file,
            session_id=str(getattr(self.args, "session_id", "") or ""))
        # 校准阶段经此桥反向调用主进程内置 HermesRunner（独立 CLI 无桥会明确报错）。
        self.pipe.calib_bridge = self._bridge
        self.pipe.add_listener(self._on_pipe_event)
        # 启动恢复说明（_load 在 listener 挂上之前产生）：回放进 daemon 日志
        for _note in getattr(self.pipe, "boot_notes", []):
            self._log(str(_note))
        reg.add_listener(self.pipe.on_files_changed)
        reg.start()

        if self.args.fake_stages:
            self._install_fake_stages()

    def _install_fake_stages(self):
        """把 8 个阶段执行体替换为本地假实现：不联网、不调下游真实执行体。

        VT_FAKE_STAGE_DELAY（秒，仅 fake 模式生效）：让假阶段慢执行，供
        取消/并发类测试观察 running 态；期间响应 ctx.cancel。
        """
        import os as _os  # noqa: PLC0415
        try:
            delay = float(os.environ.get("VT_FAKE_STAGE_DELAY") or 0)
        except ValueError:
            delay = 0.0

        def fake_run(job, ctx, key):
            if delay > 0:
                end = time.time() + delay
                while time.time() < end:
                    ev = getattr(ctx, "cancel", None)
                    if ev is not None and ev.is_set():
                        raise RuntimeError("用户已取消")
                    time.sleep(0.1)
            work = ctx.work_dir(job)
            out = _os.path.join(work, f"{key}.fake")
            try:
                with open(out, "w", encoding="utf-8") as f:
                    f.write(f"fake stage {key} for {job.id}\n")
            except OSError:
                out = ""
            return out

        for sd in self.pipe_mod.STAGES:
            key = sd.key
            sd.run = lambda job, ctx, _k=key: fake_run(job, ctx, _k)

    # ---------- 状态快照 / 差分 ----------
    def _chunk_stats(self, lineage_id: str) -> dict:
        """校准块进度详情（账本 head 优先，旧任务回退事件流；见 calib_progress.py）。

        返回 ``{source, chunkDone, chunkTotal, cueDone, cueTotal, ...}``；任何异常
        都退化为全 0，绝不影响状态快照本身。
        """
        return _calib_chunk_stats(getattr(self, "engine", None),
                                  getattr(self, "_chunk_cache", None), lineage_id)

    def _chunk_progress(self, lineage_id: str):
        """返回 (chunkDone, chunkTotal)；兼容旧调用方与自检脚本。"""
        stats = _calib_chunk_stats(getattr(self, "engine", None),
                                   getattr(self, "_chunk_cache", None), lineage_id)
        return (int(stats.get("chunkDone") or 0), int(stats.get("chunkTotal") or 0))

    def _map_job(self, jd: dict) -> dict:
        stages = []
        for key in jd.get("chain") or []:
            st = (jd.get("stages") or {}).get(key) or {}
            stages.append({
                "key": key,
                "label": self.pipe_mod.STAGE_LABELS.get(key, key),
                "state": st.get("state", "waiting"),
                "error": str(st.get("error") or ""),
                "reason": str(st.get("reason") or ""),
                "out": str(st.get("out") or ""),
            })
        progress = float(getattr(self.pipe.get_job(jd.get("id") or ""),
                                 "progress", 0.0) or 0.0)
        # 校准链的块级进度：新内置 Hermes 作业读运行态 planTotal/committed；
        # 旧任务/未规划时回退账本 head 统计的已提交块数 / 总块数。
        chunk_stats = self._chunk_stats(str(jd.get("active_lineage_id") or ""))
        live_job = self.pipe.get_job(jd.get("id") or "")
        if live_job is not None:
            hermes_total = int(getattr(live_job, "active_calib_chunks", 0) or 0)
            hermes_done = int(getattr(live_job, "active_calib_commits", 0) or 0)
            if hermes_total > 0:
                chunk_stats = dict(chunk_stats)
                chunk_stats["chunkTotal"] = hermes_total
                chunk_stats["chunkDone"] = hermes_done
        # 2026-12-08：与 Qt status_text 同口径（job_status 单源），修复
        # 「任一 done 即整条 done」把下载失败/等待显示成已完成的问题。
        status, status_text = self.pipe_mod.job_status(
            jd.get("chain") or [], jd.get("stages") or {},
            jd.get("kind") or "watch", jd.get("video") or "",
            bool(jd.get("bootstrap")), progress)
        return {
            "id": jd.get("id") or "",
            "name": jd.get("name") or "",
            "kind": jd.get("kind") or "watch",
            "status": status,
            "statusText": status_text,
            "video": str(jd.get("video") or ""),
            "dir": str(jd.get("dir") or ""),
            "url": str(jd.get("url") or ""),
            "sourcePath": str(jd.get("source_path") or ""),
            "sourceRoot": str(jd.get("source_root") or ""),
            "skipPackage": bool(jd.get("skip_package")),
            "progress": progress,
            "chunkDone": int(chunk_stats.get("chunkDone") or 0),
            "chunkTotal": int(chunk_stats.get("chunkTotal") or 0),
            "cueDone": int(chunk_stats.get("cueDone") or 0),
            "cueTotal": int(chunk_stats.get("cueTotal") or 0),
            "stages": stages,
        }

    def _download_dir(self) -> str:
        try:
            return str(self.pipe_mod.engine.get_saved_download_dir() or "")
        except Exception:  # noqa: BLE001
            return ""

    def _snapshot(self) -> dict:
        jobs = [self._map_job(j) for j in self.pipe.job_list()]
        return {
            "auto": bool(self.pipe.auto),
            "workers": int(self.pipe.max_workers),
            "asrWorkers": int(self.pipe.max_asr_workers),
            "calibWorkers": int(self.pipe.max_calib_workers),
            "downloadWorkers": int(self.pipe.max_download_workers),
            "publishWorkers": int(self.pipe.max_publish_workers),
            "outputWorkers": int(self.pipe.max_output_workers),
            "running": sorted(self.pipe._running),
            "jobs": jobs,
            "downloadDir": self._download_dir(),
        }

    def _push_diff(self):
        # tick 线程 / pipeline 事件线程 / 主线程都会调用：串行化读取并更新 _last_snap + 发送，避免交错差分丢字段
        with self._push_lock:
            self._push_diff_locked()

    def _push_diff_locked(self):
        snap = self._snapshot()
        last = self._last_snap
        changed: dict = {}
        removed: list = []
        if last is None:
            changed = {"auto": snap["auto"], "workers": snap["workers"],
                       "asrWorkers": snap["asrWorkers"],
                       "calibWorkers": snap["calibWorkers"],
                       "downloadWorkers": snap["downloadWorkers"],
                       "publishWorkers": snap["publishWorkers"],
                       "outputWorkers": snap["outputWorkers"],
                       "running": snap["running"], "jobs": snap["jobs"],
                       "downloadDir": snap["downloadDir"]}
        else:
            if snap["auto"] != last["auto"]:
                changed["auto"] = snap["auto"]
            if snap["workers"] != last["workers"]:
                changed["workers"] = snap["workers"]
            if snap["asrWorkers"] != last.get("asrWorkers"):
                changed["asrWorkers"] = snap["asrWorkers"]
            if snap["calibWorkers"] != last.get("calibWorkers"):
                changed["calibWorkers"] = snap["calibWorkers"]
            if snap["downloadWorkers"] != last.get("downloadWorkers"):
                changed["downloadWorkers"] = snap["downloadWorkers"]
            if snap["publishWorkers"] != last.get("publishWorkers"):
                changed["publishWorkers"] = snap["publishWorkers"]
            if snap["outputWorkers"] != last.get("outputWorkers"):
                changed["outputWorkers"] = snap["outputWorkers"]
            if snap["running"] != last["running"]:
                changed["running"] = snap["running"]
            if snap["downloadDir"] != last.get("downloadDir"):
                changed["downloadDir"] = snap["downloadDir"]
            last_ids = {j["id"] for j in last["jobs"]}
            cur_ids = {j["id"] for j in snap["jobs"]}
            removed = sorted(last_ids - cur_ids)
            last_by_id = {j["id"]: j for j in last["jobs"]}
            changed_jobs = [j for j in snap["jobs"]
                            if j["id"] not in last_by_id
                            or last_by_id[j["id"]] != j]
            if changed_jobs:
                changed["jobs"] = changed_jobs
        self._last_snap = snap
        if not changed and not removed:
            return
        with self.out_lock:
            self._seq += 1
            seq = self._seq
        self._emit({"type": "pipeline:state", "seq": seq, "ts": _iso_ts(),
                    "changed": changed, "removed": removed})

    def _active_progress_signature(self) -> dict:
        """在跑校准任务的块进度签名：{jobId: (done, total, cueDone, cueTotal)}。"""
        out: dict = {}
        try:
            jobs = self.pipe.job_list()
        except Exception:  # noqa: BLE001
            return out
        for jd in jobs:
            lid = str(jd.get("active_lineage_id") or "")
            if not lid:
                continue
            st = self._chunk_stats(lid)
            out[str(jd.get("id") or "")] = (
                int(st.get("chunkDone") or 0), int(st.get("chunkTotal") or 0),
                int(st.get("cueDone") or 0), int(st.get("cueTotal") or 0))
        return out

    def _push_progress_if_changed(self):
        """校准块进度有变化就立刻推差分。

        校准进行中账本/事件文件在写，但 pipeline 不会发 jobs 事件；不主动推的话
        任务卡进度会停在页面打开那一刻（2026-12-22 实测：日志已到 chunk-013，
        卡片仍停在 18/37）。tick 线程每秒兜底 + 流水线日志到达时节流触发，
        与日志文案同源（calib_progress.read_progress）保证一致。
        """
        if self._last_snap is None:
            return
        sig = self._active_progress_signature()
        if not sig:
            return
        last_by_id = {str(j.get("id") or ""): j for j in (self._last_snap.get("jobs") or [])}
        for jid, vals in sig.items():
            job = last_by_id.get(jid)
            if job is None:
                self._push_diff()
                return
            cur = (int(job.get("chunkDone") or 0), int(job.get("chunkTotal") or 0),
                   int(job.get("cueDone") or 0), int(job.get("cueTotal") or 0))
            if cur != vals:
                self._push_diff()
                return

    # ---------- pipeline 事件回调 ----------
    def _on_pipe_event(self, payload: dict):
        if not isinstance(payload, dict):
            return
        kind = payload.get("type")
        if kind == "log":
            self._emit_log(str(payload.get("text") or ""), "info")
            # 校准日志（提交/回滚/继续上次）到达时，顺手把块进度差分推给 UI
            now = time.monotonic()
            if now - self._last_progress_check >= 0.25:
                self._last_progress_check = now
                try:
                    self._push_progress_if_changed()
                except Exception:  # noqa: BLE001  进度推送异常不打断调度
                    pass
            return
        if kind in ("jobs", "auto", "workers"):
            try:
                self._push_diff()
            except Exception:  # noqa: BLE001  事件推送异常不打断调度
                pass

    # ---------- op 分发 ----------
    def _read_params(self, o: dict) -> dict:
        params = o.get("params")
        if params is None:
            return {}
        if not isinstance(params, dict):
            raise ServiceError("invalid-request", "params 必须是 JSON 对象。")
        return params

    def _run_op(self, op: str, params: dict) -> dict:
        if op == "pipeline.start":
            ignite = kit._read_bool(params, "igniteExisting", False)
            self.pipe.ignite_existing = bool(ignite)
            self.pipe.manual_evaluate()
            return {"auto": self.pipe.auto, "workers": self.pipe.max_workers,
                    "jobsCount": len(self.pipe.job_list())}
        if op == "pipeline.status":
            return self._snapshot()
        if op == "pipeline.addLink":
            url = kit._read_str(params, "url", "")
            if not url.lower().startswith(("http://", "https://")):
                raise ServiceError("invalid-url", "请填入有效的 http(s) 链接。")
            jid, message = self.pipe.add_link(url)
            if not jid:
                raise ServiceError("invalid-url", message or "链接无效。")
            existing = "已在队列" in message
            return {"jobId": jid, "message": message, "existing": existing}
        if op == "pipeline.addInput":
            paths = params.get("paths")
            if (not isinstance(paths, list) or not paths
                    or any(not isinstance(p, str) or not p.strip() for p in paths)):
                raise ServiceError("invalid-request", "paths 必须是非空字符串数组。")
            job_ids, message = self.pipe.add_inputs(paths)
            if not job_ids:
                raise ServiceError("invalid-request", message or "没有可加入的输入。")
            return {"jobIds": job_ids, "message": message}
        if op == "pipeline.addText":
            text = kit._read_str(params, "text", "")
            if not text.strip():
                raise ServiceError("invalid-request", "text 不能为空。")
            job_ids, message = self.pipe.add_text(text)
            if not job_ids:
                raise ServiceError("invalid-request", message or "没有有效链接。")
            return {"jobIds": job_ids, "message": message}
        if op == "pipeline.retry":
            jid = kit._read_str(params, "jobId", "")
            stage = params.get("stage")
            if stage is not None and not isinstance(stage, str):
                raise ServiceError("invalid-request", "stage 必须是字符串或 null。")
            if self.pipe.get_job(jid) is None:
                raise ServiceError("job-not-found", "任务不存在：%s" % jid)
            ok = self.pipe.retry(jid, stage or None)
            return {"ok": bool(ok), "retried": 1 if ok else 0}
        if op == "pipeline.cancel":
            jid = kit._read_str(params, "jobId", "")
            if self.pipe.get_job(jid) is None:
                raise ServiceError("job-not-found", "任务不存在：%s" % jid)
            return self.pipe.cancel(jid)
        if op == "pipeline.clear":
            now, deferred = self.pipe.clear_jobs()
            return {"now": now, "deferred": deferred}
        if op == "pipeline.scan":
            try:
                self.registry.refresh()
            except Exception:  # noqa: BLE001
                pass
            self.pipe.manual_evaluate()
            return {"jobsCount": len(self.pipe.job_list())}
        if op == "pipeline.setAuto":
            flag = kit._read_bool(params, "flag", False)
            self.pipe.set_auto(flag)
            return {"auto": self.pipe.auto}
        if op == "pipeline.setWorkers":
            n = params.get("workers")
            if isinstance(n, bool) or not isinstance(n, int):
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            if n < 1 or n > 8:
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            n = self.pipe.set_workers(n)
            return {"workers": n}
        if op == "pipeline.setAsrWorkers":
            n = params.get("workers")
            if isinstance(n, bool) or not isinstance(n, int):
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            if n < 1 or n > 8:
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            n = self.pipe.set_asr_workers(n)
            return {"workers": n}
        if op == "pipeline.setCalibWorkers":
            n = params.get("workers")
            if isinstance(n, bool) or not isinstance(n, int):
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            if n < 1 or n > 8:
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            n = self.pipe.set_calib_workers(n)
            return {"workers": n}
        if op == "pipeline.setDownloadWorkers":
            n = params.get("workers")
            if isinstance(n, bool) or not isinstance(n, int):
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            if n < 1 or n > 8:
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            n = self.pipe.set_download_workers(n)
            return {"workers": n}
        if op == "pipeline.setPublishWorkers":
            n = params.get("workers")
            if isinstance(n, bool) or not isinstance(n, int):
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            if n < 1 or n > 8:
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            n = self.pipe.set_publish_workers(n)
            return {"workers": n}
        if op == "pipeline.setOutputWorkers":
            n = params.get("workers")
            if isinstance(n, bool) or not isinstance(n, int):
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            if n < 1 or n > 8:
                raise ServiceError("workers-out-of-range", "workers 必须是 1–8 的整数。")
            n = self.pipe.set_output_workers(n)
            return {"workers": n}
        if op == "pipeline.quit":
            return {"saved": True}
        raise ServiceError("invalid-request", "未知 op：%s" % op)

    # ---------- 响应信封 ----------
    def _success(self, rid: str, op: str, result: dict) -> dict:
        # 每次 op 响应带回全量 status（裁决 D9）；status op 的 result 本身即快照。
        result = dict(result)
        if op != "pipeline.status":
            result["status"] = self._snapshot()
        return {"version": PROTOCOL_VERSION, "requestId": rid, "op": op,
                "ok": True, "status": "ok", "error": None, "result": result}

    def _failure(self, rid: str, op: str, err: ServiceError) -> dict:
        error = {"code": err.code, "message": err.message,
                 "detail": err.detail, "retryable": bool(err.retryable)}
        return {"version": PROTOCOL_VERSION, "requestId": rid, "op": op,
                "ok": False, "status": err.status, "error": error, "result": None}

    # ---------- tick 线程 ----------
    def _tick_loop(self):
        next_tick = time.monotonic()
        while not self.stop_flag.is_set():
            now = time.monotonic()
            if now < next_tick:
                if self.stop_flag.wait(next_tick - now):
                    break
                continue
            next_tick = time.monotonic() + TICK_SECONDS
            try:
                self.registry.refresh()
                self.pipe.manual_evaluate()
            except Exception:  # noqa: BLE001
                pass
            try:
                # 兜底：校准账本/事件文件推进不会触发 pipeline 事件，这里每秒比对并推差分
                self._push_progress_if_changed()
            except Exception:  # noqa: BLE001
                pass

    # ---------- 主循环 ----------
    def run(self) -> int:
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")

        self._bootstrap()

        startup_ms = round((time.perf_counter() - self._started) * 1000, 2)
        self._log("bootstrap ok, startupMs=%s, state=%s" % (startup_ms, self.state_file))
        self._emit({"event": "ready", "pid": os.getpid(),
                    "protocol": PROTOCOL_VERSION, "startupMs": startup_ms,
                    "stateFile": self.state_file,
                    "fakeStages": bool(self.args.fake_stages)})

        threading.Thread(target=self._tick_loop, name="pipeline-tick",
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
                    self._emit({"event": "resp", "requestId": None, "op": None,
                                "ok": False, "error": {"code": "invalid-request",
                                                       "message": "bad json: %s" % e},
                                "result": None})
                    continue
                rid = o.get("requestId") or None
                op = o.get("op") or ""
                # daemon 主动发起的 pipeline:call 的主进程响应：只唤醒等待线程，不当 op 处理。
                if o.get("type") == "pipeline:callResp":
                    self._bridge.resolve_call(o)
                    continue
                try:
                    if op not in OPS:
                        raise ServiceError("invalid-request", "未知 op：%s" % op)
                    params = self._read_params(o)
                    result = self._run_op(op, params)
                    if op == "pipeline.quit":
                        self._emit(self._success(rid, op, result))
                        quit_requested = True
                        break
                    self._emit(self._success(rid, op, result))
                except ServiceError as e:
                    self._emit(self._failure(rid, op, e))
                except KeyboardInterrupt:
                    raise
                except BaseException as e:  # noqa: BLE001
                    err = ServiceError("internal", "服务内部异常：%s" % e)
                    self._emit(self._failure(rid, op, err))
                    raise
        except KeyboardInterrupt:
            pass

        self._shutdown(clean=quit_requested)
        return EXIT_OK if quit_requested else EXIT_CRASH

    # ---------- 收口 ----------
    def _shutdown(self, clean: bool):
        self.stop_flag.set()
        try:
            self._bridge.close("流水线进程正在关闭")
        except Exception:  # noqa: BLE001
            pass
        try:
            if self.pipe is not None:
                self.pipe.close()      # 内部强制 _save() 落盘
        except Exception:  # noqa: BLE001
            pass
        if self._lock is not None:
            self._lock.release()
        self._emit({"event": "bye", "clean": bool(clean)})
        if self._logf:
            try:
                self._logf.close()
            except Exception:  # noqa: BLE001
                pass
            self._logf = None

    def _close_log_safe(self):
        if self._logf:
            try:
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
        description="pipeline daemon (Round8 B-1, JSON lines over stdio)")
    ap.add_argument("--data-root", default="",
                    help="数据根目录（导入引擎前落 VT_DATA_ROOT；测试必须指向临时目录）")
    ap.add_argument("--state-file", default="",
                    help="状态文件路径覆盖（默认与 Qt 同源 data/pipeline_state.json）")
    ap.add_argument("--session-id", default="",
                    help="应用会话标识：与状态文件里的 session 不同则视为新会话，未完成任务不自动点火")
    ap.add_argument("--fake-stages", action="store_true",
                    help="用本地假执行体替换 8 阶段（测试隔离；禁止用于生产状态）")
    ap.add_argument("--allow-prod-state", action="store_true",
                    help="豁免 fake-stages × 生产状态的拒绝（产品启动参数永远不带）")
    ap.add_argument("--log", default="", help="诊断日志路径（stdout 帧回写）")
    return ap.parse_args(argv)


def main(argv=None) -> int:
    args = _parse_args(argv)

    # --data-root 必须在 import 引擎/路径模块之前落 VT_DATA_ROOT。
    dr = (args.data_root or "").strip().strip('"')
    if dr:
        os.environ["VT_DATA_ROOT"] = os.path.abspath(dr)

    daemon = PipelineDaemon(args)
    try:
        return daemon.run()
    except ServiceError as e:
        # 启动期拒绝（already-running / refuse-prod-state）：stderr 一行，非零退出。
        sys.stderr.write("%s: %s\n" % (e.code, e.message))
        if e.detail:
            sys.stderr.write("%s\n" % e.detail)
        daemon._log("startup refused: %s %s" % (e.code, e.message))
        daemon._close_log_safe()
        return EXIT_ALREADY_RUNNING if e.code == "already-running" else EXIT_REFUSE_PROD_STATE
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
