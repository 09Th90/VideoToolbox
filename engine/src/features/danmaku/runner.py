# -*- coding: utf-8 -*-
# @version 4.26.1
"""渲染子进程管理：起进程、读进度、收尾段、取消杀整棵树。

设计口径：
* 进度来自 renderer 的 ``--progress json``（每 30 帧一行），本模块聚合成
  「整片进度」——已完工段帧数 + 在跑段的最新帧数 / 总帧数。
* 每 2s 落一条进度事件（job.json + progress.jsonl），status 随时可读。
* 取消必须杀**进程树**：worker → renderer → ffmpeg 三层，只杀 renderer
  会把 ffmpeg 留成孤儿继续吃满 CPU（实测过）。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

IS_WIN = os.name == "nt"
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if IS_WIN else 0

HERE = Path(__file__).resolve().parent
RUNTIME = HERE / "runtime"
RENDERER = RUNTIME / "renderer.py"
PY = sys.executable or "python"


class Cancelled(RuntimeError):
    """用户取消（不是失败）。"""


class RenderError(RuntimeError):
    """渲染/拼接失败，message 带日志尾巴。"""


class BudgetEscalated(RuntimeError):
    """预算超限，主动收尾等 worker 升 CRF 重跑（不是失败）。"""


# ------------------------------------------------------------------ 日志
class RenderLog:
    """render.log 的线程安全写入口（6 个段并发写同一个文件）。"""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def write(self, line: str) -> None:
        with self._lock:
            with self.path.open("a", encoding="utf-8", errors="replace") as fh:
                fh.write(line.rstrip() + "\n")


# ------------------------------------------------------------------ 进程
def popen(cmd: list, cwd: str | None = None) -> subprocess.Popen:
    return subprocess.Popen(
        cmd, cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", bufsize=1,
        creationflags=_NO_WINDOW,
    )


def kill_tree(pid: int, log: RenderLog | None = None) -> bool:
    """整棵进程树强杀。Windows 走 taskkill /T /F，其余走进程组。"""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if IS_WIN:
        try:
            proc = subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],
                                  capture_output=True, timeout=15,
                                  creationflags=_NO_WINDOW)
            ok = proc.returncode == 0
        except Exception:  # noqa: BLE001
            ok = False
        if not ok:
            try:
                subprocess.run(["powershell", "-NoProfile", "-Command",
                                "Stop-Process -Id %d -Force" % pid],
                               capture_output=True, timeout=15,
                               creationflags=_NO_WINDOW)
                ok = True
            except Exception:  # noqa: BLE001
                ok = False
    else:
        import signal  # noqa: PLC0415
        try:
            os.killpg(os.getpgid(pid), signal.SIGKILL)
            ok = True
        except OSError:
            try:
                os.kill(pid, signal.SIGKILL)
                ok = True
            except OSError:
                ok = False
    if log:
        log.write("[runner] kill tree pid=%s ok=%s" % (pid, ok))
    return ok


def apply_limits(pid: int, planned: dict, slot: int = 0) -> dict:
    """给刚起来的 renderer 施加亲和性 / 优先级（子进程 ffmpeg 继承）。"""
    from features.danmaku import scheduler  # noqa: PLC0415 —— 避免循环

    masks = planned.get("affinity") or []
    mask = masks[slot % len(masks)] if masks and planned.get("affinity_enabled") else 0
    applied = {"affinity": False, "priority": False, "mask": mask}
    if mask:
        applied["affinity"] = scheduler.apply_affinity(pid, mask)
    level = planned.get("priority") or "below"
    if level and level != "normal":
        applied["priority"] = scheduler.apply_priority(pid, level)
    return applied


class SegmentProc:
    """一个分段渲染子进程：读 stdout、抓进度、留日志尾巴。"""

    def __init__(self, seg: dict, cmd: list, log: RenderLog, cwd: str | None = None):
        self.seg = seg
        self.cmd = cmd
        self.log = log
        self.cwd = cwd
        self.proc: subprocess.Popen | None = None
        self.frame = 0
        self.fps = 0.0
        self.tail: list = []
        self.started_at = 0.0
        self.finished_at = 0.0
        self._thread: threading.Thread | None = None
        self._done = threading.Event()

    # -- 生命周期 --------------------------------------------------
    def start(self) -> "SegmentProc":
        self.started_at = time.time()
        self.proc = popen(self.cmd, self.cwd)
        self.log.write("[runner] seg%02d start pid=%s: %s"
                       % (self.seg["i"], self.proc.pid, " ".join(self.cmd[1:])))
        self._thread = threading.Thread(target=self._pump, daemon=True)
        self._thread.start()
        return self

    def _pump(self) -> None:
        stream = self.proc.stdout if self.proc else None
        if stream is None:
            self._done.set()
            return
        try:
            for raw in stream:
                line = raw.rstrip()
                if not line:
                    continue
                self.log.write("[seg%02d] %s" % (self.seg["i"], line))
                self.tail.append(line)
                if len(self.tail) > 60:
                    self.tail.pop(0)
                if line.startswith("{"):
                    try:
                        payload = json.loads(line)
                    except ValueError:
                        continue
                    if payload.get("type") == "progress":
                        self.frame = int(payload.get("frame") or self.frame)
                        self.fps = float(payload.get("fps") or self.fps)
        except Exception:  # noqa: BLE001 —— 管道被强杀时读线程报错属正常
            pass
        finally:
            try:
                stream.close()
            except Exception:  # noqa: BLE001
                pass
            self._done.set()

    def poll(self):
        return self.proc.poll() if self.proc else None

    def finished(self) -> bool:
        return self.poll() is not None and self._done.wait(0.01)

    def wait(self, timeout: float | None = None):
        if self.proc:
            return self.proc.wait(timeout=timeout)
        return None

    def kill(self) -> None:
        if self.proc and self.proc.poll() is None:
            kill_tree(self.proc.pid, self.log)
            try:
                self.proc.wait(timeout=5)
            except Exception:  # noqa: BLE001
                pass

    def tail_text(self, lines: int = 12) -> str:
        return "\n".join(self.tail[-lines:])


# ------------------------------------------------------------------ 进度
def _emit(job: dict, frame: int, total: int, speed: float, seg_index: int,
          seg_total: int, on_progress=None) -> dict:
    remaining = max(0, total - frame)
    eta = round(remaining / speed, 1) if speed > 0.05 else None
    progress = {
        "pct": round(100.0 * frame / total, 2) if total else 0.0,
        "frame": int(frame),
        "total": int(total),
        "fps": round(speed, 1),
        "eta_s": eta,
        "seg": int(seg_index),
        "seg_total": int(seg_total),
        "updated_at": round(time.time(), 3),
    }
    job["progress"] = progress
    from features.danmaku import jobs as jobs_mod  # noqa: PLC0415
    jobs_mod.save(job)
    jobs_mod.append_progress(job, progress)
    if on_progress:
        try:
            on_progress(progress)
        except Exception:  # noqa: BLE001
            pass
    return progress


def run_segments(job: dict, pending: list, planned: dict, cmd_for,
                 cancel_check=None, on_progress=None, interval: float = 2.0,
                 poll: float = 0.4, budget_check=None) -> dict:
    """并发跑未完成分段，直到队列空或出错/取消。

    budget_check(job) 返回 True 时提前收尾（抛 BudgetEscalated）——预算已经
    注定超标就没必要把整轮跑完，省下的时间够升 CRF 重跑一轮。
    返回 {"frames":已完工帧,"elapsed":秒}；出错抛 RenderError，取消抛 Cancelled。
    """
    from features.danmaku import jobs as jobs_mod  # noqa: PLC0415

    workers = max(1, int(planned.get("workers") or 1))
    total_frames = int(job.get("frames_total") or 0)
    done_frames = sum(int(s["frames"]) for s in job["segments"] if s.get("done"))
    seg_total = len(job["segments"])
    log = RenderLog(job["log"])
    queue = list(pending)
    active: dict = {}
    slot = 0
    started = time.time()
    last_emit = 0.0

    if total_frames <= 0:
        total_frames = max(1, done_frames)

    while queue or active:
        if cancel_check and cancel_check():
            for proc in active.values():
                proc.kill()
            raise Cancelled("用户取消")

        while queue and len(active) < workers:
            seg = queue.pop(0)
            proc = SegmentProc(seg, cmd_for(seg), log, cwd=str(RENDERER.parent))
            proc.start()
            applied = apply_limits(proc.proc.pid, planned, slot)
            log.write("[runner] seg%02d limits %s" % (seg["i"], applied))
            active[seg["i"]] = proc
            slot += 1
            # 记子在册：worker 被单杀（不是整棵树）时，resume 靠这份名单收尸
            job.setdefault("children", []).append(proc.proc.pid)
            jobs_mod.save(job)

        for index, proc in list(active.items()):
            code = proc.poll()
            if code is None:
                continue
            proc.finished_at = time.time()
            elapsed = proc.finished_at - proc.started_at
            if code != 0:
                for other in active.values():
                    if other is not proc:
                        other.kill()
                raise RenderError("分段 %02d 渲染失败（exit=%s）\n%s"
                                  % (index, code, proc.tail_text()))
            files = sorted(Path(job["resolved"]["segments_dir"]).glob(
                "*.seg%02d.*" % index))
            produced = [p for p in files
                        if p.suffix.lower() in (".mov", ".mp4", ".webm")
                        and p.stat().st_size > 0]
            if not produced:
                for other in active.values():
                    if other is not proc:
                        other.kill()
                raise RenderError("分段 %02d 没有产出文件\n%s"
                                  % (index, proc.tail_text()))
            seg = job["segments"][index]
            jobs_mod.mark_segment(job, seg, produced[-1], elapsed)
            log.write("[runner] seg%02d done %.1f MB in %.1fs"
                      % (index, seg["bytes"] / 1024 / 1024, elapsed))
            done_frames += int(seg["frames"])
            active.pop(index, None)
            try:
                job["children"].remove(proc.proc.pid)
            except (KeyError, ValueError):
                pass
            jobs_mod.save(job)
            if budget_check and budget_check(job):
                for other in active.values():
                    other.kill()
                raise BudgetEscalated("预算超限，提前收尾（已完 %d/%d 段）"
                                      % (len([s for s in job["segments"] if s.get("done")]),
                                         len(job["segments"])))

        now = time.time()
        if now - last_emit >= interval:
            live = sum(int(p.frame) for p in active.values())
            frame = min(total_frames, done_frames + live)
            speed = frame / max(0.5, now - started) if frame else 0.0
            cur = min(active) if active else (job["segments"][-1]["i"] if not queue else 0)
            _emit(job, frame, total_frames, speed, cur, seg_total, on_progress)
            last_emit = now

        time.sleep(poll)

    elapsed = round(time.time() - started, 1)
    _emit(job, total_frames, total_frames, total_frames / max(0.5, elapsed),
          seg_total - 1, seg_total, on_progress)
    return {"frames": done_frames, "elapsed": elapsed}


# ------------------------------------------------------------------ 拼接
def concat(job: dict, parts: list, out: Path) -> dict:
    """调用 renderer 的拼接模式（裸流字节拼接，保 alpha），读回结果 JSON。"""
    resolved = job["resolved"]
    cmd = [PY, str(RENDERER), "--concat-only",
           "--concat-parts", ";".join(str(p) for p in parts),
           "--concat-out", str(out),
           "--format", resolved.get("format") or "hevc",
           "--outdir", str(out.parent),
           "--fps", str(resolved.get("fps") or 60),
           "--duration", "%.6f" % float(resolved.get("duration") or 0),
           "--target-size-gb", str(float(job["spec"].get("target_size_gb") or 0)),
           "--ffmpeg", str(resolved.get("ffmpeg") or ""),
           "--ffprobe", str(resolved.get("ffprobe") or "")]
    if job["spec"].get("allow_over_budget"):
        cmd.append("--allow-over-budget")

    log = RenderLog(job["log"])
    log.write("[runner] concat: " + " ".join(cmd[1:]))
    proc = popen(cmd, cwd=str(RENDERER.parent))
    payload = {}
    tail = []
    for raw in proc.stdout or []:
        line = raw.rstrip()
        if not line:
            continue
        log.write("[concat] " + line)
        tail.append(line)
        if len(tail) > 40:
            tail.pop(0)
        if line.startswith("{"):
            try:
                data = json.loads(line)
            except ValueError:
                continue
            if data.get("type") == "result":
                payload = data
    code = proc.wait()
    if code != 0:
        raise RenderError("拼接失败（exit=%s）\n%s" % (code, "\n".join(tail[-12:])))
    return payload