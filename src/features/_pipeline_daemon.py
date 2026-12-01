# -*- coding: utf-8 -*-
# @version 3.4.0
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

9 个 op（点分名对齐 schema）
-----------------------------
``pipeline.start / status / addLink / retry / clear / scan / setAuto /
setWorkers / quit``。**不提供** ``setAiCalib``（ADR D6：ai_calib 页面只读）。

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
    "pipeline.retry",
    "pipeline.clear",
    "pipeline.scan",
    "pipeline.setAuto",
    "pipeline.setWorkers",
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
    """独立于 VT_DATA_ROOT 解析真实生产状态文件（paths.py 同口径：指针 > 程序根）。"""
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
    return os.path.join(root, "data", "pipeline_state.json")


# ===============================================================
# 单实例锁（pid 存活 + 进程身份双校验；陈旧锁回收并写日志）
# ===============================================================
kernel32 = ctypes.windll.kernel32
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
ERROR_INVALID_PARAMETER = 87


def _pid_alive(pid: int) -> bool:
    """Windows：OpenProcess 句柄成功即认为进程存在。"""
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if h:
        kernel32.CloseHandle(h)
        return True
    return ctypes.GetLastError() != ERROR_INVALID_PARAMETER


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
            reg, state_path=self.state_file)
        self.pipe.add_listener(self._on_pipe_event)
        reg.add_listener(self.pipe.on_files_changed)
        reg.start()

        if self.args.fake_stages:
            self._install_fake_stages()

    def _install_fake_stages(self):
        """把 8 个阶段执行体替换为本地假实现：不联网、不调下游真实执行体。"""
        import os as _os  # noqa: PLC0415

        def fake_run(job, ctx, key):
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
        return {
            "id": jd.get("id") or "",
            "name": jd.get("name") or "",
            "kind": jd.get("kind") or "watch",
            "status": self._job_status(stages),
            "video": str(jd.get("video") or ""),
            "dir": str(jd.get("dir") or ""),
            "url": str(jd.get("url") or ""),
            "progress": float(getattr(self.pipe.get_job(jd.get("id") or ""),
                                      "progress", 0.0) or 0.0),
            "stages": stages,
        }

    @staticmethod
    def _job_status(stages: list) -> str:
        order = ["running", "failed", "ready", "done", "skipped", "waiting"]
        states = {s["state"] for s in stages}
        for rank in order:
            if rank in states:
                return rank
        return "waiting"

    def _snapshot(self) -> dict:
        jobs = [self._map_job(j) for j in self.pipe.job_list()]
        return {
            "auto": bool(self.pipe.auto),
            "workers": int(self.pipe.max_workers),
            "running": sorted(self.pipe._running),
            "jobs": jobs,
        }

    def _push_diff(self):
        snap = self._snapshot()
        last = self._last_snap
        changed: dict = {}
        removed: list = []
        if last is None:
            changed = {"auto": snap["auto"], "workers": snap["workers"],
                       "running": snap["running"], "jobs": snap["jobs"]}
        else:
            if snap["auto"] != last["auto"]:
                changed["auto"] = snap["auto"]
            if snap["workers"] != last["workers"]:
                changed["workers"] = snap["workers"]
            if snap["running"] != last["running"]:
                changed["running"] = snap["running"]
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

    # ---------- pipeline 事件回调 ----------
    def _on_pipe_event(self, payload: dict):
        if not isinstance(payload, dict):
            return
        kind = payload.get("type")
        if kind == "log":
            self._emit_log(str(payload.get("text") or ""), "info")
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
        if op == "pipeline.retry":
            jid = kit._read_str(params, "jobId", "")
            stage = params.get("stage")
            if stage is not None and not isinstance(stage, str):
                raise ServiceError("invalid-request", "stage 必须是字符串或 null。")
            if self.pipe.get_job(jid) is None:
                raise ServiceError("job-not-found", "任务不存在：%s" % jid)
            ok = self.pipe.retry(jid, stage or None)
            return {"ok": bool(ok), "retried": 1 if ok else 0}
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
