# -*- coding: utf-8 -*-
# @version 4.26.0
"""弹幕任务的状态机与持久化（data/danmaku/jobs*）。

目录口径（数据根 = VT_DATA_ROOT，CLI 在 import 引擎前注入，通常就是仓库根）：

    data/danmaku/jobs.json                     任务索引（摘要，一把读完）
    data/danmaku/jobs/<job_id>/job.json        任务真身（状态/参数/分段/进度）
    data/danmaku/jobs/<job_id>/progress.jsonl  每 2s 一条进度事件
    data/danmaku/jobs/<job_id>/render.log      渲染子进程日志
    data/danmaku/jobs/<job_id>/segments/       分段产物 + <seg>.done 标记
    data/danmaku/jobs/<job_id>/cancel          取消旗标（存在即取消）

状态机：queued → running → done / failed / canceled。
进程意外消失（关机、被任务管理器杀掉）由 ``reconcile()`` 标成 interrupted，
``--action resume`` 跳过带 done 标记的分段接着跑。

写盘一律「临时文件 + os.replace」，避免 job.json 写一半被读到。
"""
from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path

#: 全部状态
STATES = ("queued", "running", "done", "failed", "canceled", "interrupted")
#: 终态（不会再自己动）
TERMINAL = ("done", "failed", "canceled")
#: 还能 resume 的状态
RESUMABLE = ("interrupted", "failed", "canceled")

_ENGINE = Path(__file__).resolve().parents[3]      # engine/


# ------------------------------------------------------------------ 路径
def data_root() -> Path:
    """数据根：VT_DATA_ROOT 优先，否则仓库根（engine/ 的上一级）。"""
    env = (os.environ.get("VT_DATA_ROOT") or "").strip().strip('"')
    if env:
        return Path(env)
    return _ENGINE.parent


def danmaku_dir() -> Path:
    return data_root() / "data" / "danmaku"


def jobs_root() -> Path:
    return danmaku_dir() / "jobs"


def index_path() -> Path:
    return danmaku_dir() / "jobs.json"


def job_dir(job_id: str) -> Path:
    return jobs_root() / str(job_id)


def job_path(job_id: str) -> Path:
    return job_dir(job_id) / "job.json"


def segments_dir(job_id: str) -> Path:
    return job_dir(job_id) / "segments"


def cancel_path(job_id: str) -> Path:
    return job_dir(job_id) / "cancel"


def new_id() -> str:
    """可排序、可读的任务号：dm-20261214-181530-1a2b。"""
    return "dm-%s-%s" % (time.strftime("%Y%m%d-%H%M%S"), uuid.uuid4().hex[:4])


def _now() -> float:
    return round(time.time(), 3)


# ------------------------------------------------------------------ 读写
def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                   encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 —— 索引坏了不该拦住任务查询
        return default


def save(job: dict, index: bool = False) -> dict:
    """落 job.json；index=True 时顺带刷新 jobs.json 摘要。"""
    job["updated_at"] = _now()
    _write_json(job_path(job["id"]), job)
    if index:
        _touch_index(job)
    return job


def load(job_id: str) -> dict:
    payload = _read_json(job_path(job_id))
    if not isinstance(payload, dict):
        raise FileNotFoundError("任务不存在：%s" % job_id)
    return payload


def exists(job_id: str) -> bool:
    return job_path(job_id).is_file()


def summary(job: dict) -> dict:
    """索引/列表用的摘要（不含分段明细，省得索引膨胀）。"""
    prog = job.get("progress") or {}
    return {
        "id": job.get("id"),
        "status": job.get("status"),
        "created_at": job.get("created_at"),
        "finished_at": job.get("finished_at"),
        "format": (job.get("resolved") or {}).get("format"),
        "duration_s": (job.get("resolved") or {}).get("duration"),
        "pct": prog.get("pct"),
        "fps": prog.get("fps"),
        "eta_s": prog.get("eta_s"),
        "error": job.get("error") or "",
    }


def _touch_index(job: dict) -> None:
    path = index_path()
    items = []
    if path.is_file():
        raw = _read_json(path, {}) or {}
        items = raw.get("jobs") if isinstance(raw, dict) else raw
        if not isinstance(items, list):
            items = []
    items = [it for it in items if isinstance(it, dict) and it.get("id") != job["id"]]
    items.insert(0, summary(job))
    _write_json(path, {"version": 1, "jobs": items[:200]})


def list_jobs(limit: int = 20) -> list:
    """扫目录出任务列表（索引只是缓存，目录才是真源）。新→旧。"""
    root = jobs_root()
    found = []
    if root.is_dir():
        for child in root.iterdir():
            payload = _read_json(child / "job.json")
            if isinstance(payload, dict):
                found.append(summary(payload))
    found.sort(key=lambda s: s.get("created_at") or 0, reverse=True)
    return found[:max(1, int(limit))]


# ------------------------------------------------------------------ 进程
def _pid_start(pid: int):
    try:
        import psutil  # noqa: PLC0415 —— 可选依赖
        return round(psutil.Process(pid).create_time(), 3)
    except Exception:  # noqa: BLE001
        return None


def pid_alive(pid: int, started_at=None) -> bool:
    """pid 是否还活着；给了 started_at 就顺带防 pid 复用。"""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        import psutil  # noqa: PLC0415
        if not psutil.pid_exists(pid):
            return False
        proc = psutil.Process(pid)
        if not proc.is_running() or proc.status() == "zombie":
            return False
        if started_at:
            try:
                if abs(proc.create_time() - float(started_at)) > 2.0:
                    return False
            except Exception:  # noqa: BLE001
                pass
        return True
    except Exception:  # noqa: BLE001
        pass
    if os.name == "nt":
        import ctypes  # noqa: PLC0415
        from ctypes import wintypes  # noqa: PLC0415
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(0x1000, False, pid)  # QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return code.value == 259  # STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


# ------------------------------------------------------------------ 生命周期
def build_segments(duration: float, fps: int, workers: int, single_pass: bool = False) -> list:
    """按整数帧切段（帧对齐），拼起来时长不漂。

    每段 ``frames`` 帧、``duration_s = frames / fps``；最后一段吃掉余数，
    保证 sum(frames) == round(duration * fps)。
    """
    total = max(1, int(round(float(duration) * int(fps))))
    # 段数给到 workers 的 2 倍：固定段长时弹幕密度差异会让最慢的段拖住整轮
    # （实测 8 段里 seg01 比 seg07 多 5 s，整片 wall 被它拽长）。段切细一半后
    # 跑两轮，负载自动摊平，代价只是每段多一次启动（并行摊掉）。
    # 例外：burn 是对源视频单遍重编码（渲染层没有 -ss 跳段），必须整片一段跑。
    n = 1 if single_pass else max(1, min(int(workers) * 2, total))
    base, rem = divmod(total, n)
    segments = []
    cursor = 0
    for i in range(n):
        frames = base + (1 if i < rem else 0)
        if frames <= 0:
            continue
        segments.append({
            "i": i,
            "start_s": round(cursor / float(fps), 6),
            "duration_s": round(frames / float(fps), 6),
            "frames": frames,
            "done": False,
            "bytes": 0,
            "elapsed_s": 0.0,
            "file": "",
        })
        cursor += frames
    return segments


def create(spec: dict, resolved: dict, plan: dict, job_id: str = "") -> dict:
    """建任务：先落盘再返回，进程死了也有据可查。

    job_id 由调用方给（分段目录在解析参数时就按它算好了），不给才新生成。
    """
    job_id = job_id or new_id()
    job_dir(job_id).mkdir(parents=True, exist_ok=True)
    segments_dir(job_id).mkdir(parents=True, exist_ok=True)
    segments = (resolved or {}).get("segments") or []
    frames_total = sum(int(s["frames"]) for s in segments)
    job = {
        "id": job_id,
        "version": 1,
        "status": "queued",
        "created_at": _now(),
        "started_at": None,
        "finished_at": None,
        "pid": 0,
        "pid_started_at": None,
        "stage": "queued",
        "spec": dict(spec or {}),
        "resolved": dict(resolved or {}),
        "plan": dict(plan or {}),
        "crf": int((resolved or {}).get("crf") or 28),
        "budget_attempts": 0,
        "frames_total": frames_total,
        "segments": segments,
        "progress": {"pct": 0.0, "frame": 0, "total": frames_total, "fps": 0.0,
                     "eta_s": None, "seg": 0, "seg_total": len(segments)},
        "outputs": [],
        "error": "",
        "log": str(job_dir(job_id) / "render.log"),
    }
    return save(job, index=True)


def mark_running(job: dict, pid: int) -> dict:
    job["status"] = "running"
    job["stage"] = "render"
    job["pid"] = int(pid)
    job["pid_started_at"] = _pid_start(int(pid))
    job["started_at"] = job.get("started_at") or _now()
    job["error"] = ""
    return save(job, index=True)


def mark_done(job: dict, outputs: list) -> dict:
    job["status"] = "done"
    job["stage"] = "done"
    job["finished_at"] = _now()
    job["outputs"] = outputs or []
    job["pid"] = 0
    job["progress"] = dict(job.get("progress") or {}, pct=100.0, eta_s=0.0,
                           updated_at=_now())
    return save(job, index=True)


def mark_failed(job: dict, error: str) -> dict:
    job["status"] = "failed"
    job["stage"] = "failed"
    job["finished_at"] = _now()
    job["error"] = str(error or "未知错误")[:2000]
    job["pid"] = 0
    return save(job, index=True)


def mark_canceled(job: dict) -> dict:
    job["status"] = "canceled"
    job["stage"] = "canceled"
    job["finished_at"] = _now()
    job["pid"] = 0
    return save(job, index=True)


def mark_interrupted(job: dict, reason: str = "进程已退出（未落终态）") -> dict:
    job["status"] = "interrupted"
    job["stage"] = "interrupted"
    job["error"] = reason
    job["pid"] = 0
    return save(job, index=True)


def reconcile() -> dict:
    """启动/查询时对账：running 但 pid 没了 → interrupted。"""
    changed = {}
    root = jobs_root()
    if not root.is_dir():
        return changed
    for child in root.iterdir():
        payload = _read_json(child / "job.json")
        if not isinstance(payload, dict):
            continue
        if payload.get("status") != "running":
            continue
        if pid_alive(payload.get("pid") or 0, payload.get("pid_started_at")):
            continue
        mark_interrupted(payload)
        changed[payload["id"]] = "interrupted"
    return changed


# ------------------------------------------------------------------ 取消
def request_cancel(job_id: str) -> None:
    path = cancel_path(job_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(str(_now()), encoding="utf-8")


def cancel_requested(job_id: str) -> bool:
    return cancel_path(job_id).is_file()


def clear_cancel(job_id: str) -> None:
    try:
        cancel_path(job_id).unlink()
    except OSError:
        pass


# ------------------------------------------------------------------ 进度 / 分段
def progress_path(job: dict) -> Path:
    return job_dir(job["id"]) / "progress.jsonl"


def append_progress(job: dict, progress: dict) -> None:
    """追加一条进度事件（每 2s 一条，status --follow 可直接 tail）。"""
    line = json.dumps({"ts": _now(), "job": job["id"], **progress},
                      ensure_ascii=False)
    with progress_path(job).open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def log_line(job: dict, message: str) -> None:
    """任务级日志（与 renderer 的 stdout 一起落 render.log）。"""
    path = Path(job.get("log") or (job_dir(job["id"]) / "render.log"))
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", errors="replace") as fh:
        fh.write("%s %s\n" % (time.strftime("%H:%M:%S"), message))


def seg_marker(job: dict, index: int) -> Path:
    return segments_dir(job["id"]) / ("seg%02d.done" % int(index))


def mark_segment(job: dict, segment: dict, path: Path, elapsed: float) -> None:
    """分段完成：写 done 标记（JSON 里带字节数，预算回退要用）。"""
    segment["done"] = True
    segment["bytes"] = int(path.stat().st_size) if path.is_file() else 0
    segment["elapsed_s"] = round(float(elapsed), 2)
    segment["file"] = str(path)
    _write_json(seg_marker(job, segment["i"]), {
        "i": segment["i"], "file": segment["file"], "bytes": segment["bytes"],
        "elapsed_s": segment["elapsed_s"], "frames": segment["frames"],
    })
    save(job)


def clear_segments(job: dict) -> None:
    """预算回退：旧 CRF 的产物全部作废（混 CRF 拼出来的片子没法定预算）。"""
    for segment in job.get("segments") or []:
        segment["done"] = False
        segment["bytes"] = 0
        segment["elapsed_s"] = 0.0
        segment["file"] = ""
    folder = segments_dir(job["id"])
    if folder.is_dir():
        for child in folder.iterdir():
            try:
                if child.is_dir():
                    continue
                child.unlink()
            except OSError:
                pass
    save(job)


def clear_unfinished(job: dict) -> None:
    """删掉没落 done 标记的分段产物（崩在半路留下的半截文件不能拿来拼）。"""
    folder = segments_dir(job["id"])
    for segment in job.get("segments") or []:
        if segment.get("done"):
            continue
        segment["file"] = ""
        segment["bytes"] = 0
        if not folder.is_dir():
            continue
        for child in folder.glob("*.seg%02d.*" % int(segment["i"])):
            try:
                child.unlink()
            except OSError:
                pass
    save(job)


def outputs_bytes(job: dict) -> int:
    return sum(int(s.get("bytes") or 0) for s in job.get("segments") or []
               if s.get("done"))