# -*- coding: utf-8 -*-
# @version 4.24.0
"""弹幕后端门面：YouTube live_chat → 标准化 JSONL → 弹幕任务（透明层 / 烧录）。

能力对应动作：
* ``download``  yt-dlp 只下直播聊天（--write-subs --sub-langs live_chat）
* ``normalize`` 把 .live_chat.json 拍平成 {t_ms,t,author,text,kind,amount}
* ``submit``    建任务并拉起后台执行器，立刻返回任务号（推荐入口）
* ``status``    查任务（--job 省略时列最近任务）
* ``cancel``    取消（杀整棵进程树，5s 内确认全退）
* ``resume``    续跑（跳过带 done 标记的分段）
* ``bench``     300s 固定段性能基线，写 bench_history.jsonl
* ``render``    同步跑单次渲染（旧入口，调试用）
* ``export``    下载 + 标准化 + 同步渲染

渲染始终以子进程执行（runtime/renderer.py），进度靠 runner 解析结构化行；
本模块只做参数解析、任务编组与信封输出，不碰编码细节。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from features.danmaku import jobs, scheduler

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[1]
RUNTIME = HERE / "runtime"
RENDERER = RUNTIME / "renderer.py"
WORKER = HERE / "worker.py"
PY = sys.executable or "python"

#: 5 小时体积预算（与 renderer 的 --target-size-gb 口径一致）
DEFAULT_TARGET_GB = 2.5
#: bench 固定段：01:58:20 起的 300s 密集段
BENCH_START = 7100.0
BENCH_SECONDS = 300.0

VIDEO_EXT = (".mp4", ".mkv", ".webm", ".mov", ".flv", ".ts", ".m4v")


# ------------------------------------------------------------------ 工具
def _engine_root() -> Path:
    """engine/ 根目录（本文件在 engine/src/features/danmaku/）。"""
    return HERE.parents[2]


def tool(name: str) -> str:
    """优先项目自带 engine/tools/<name>，再回落 PATH。"""
    exe = name + (".exe" if os.name == "nt" else "")
    local = _engine_root() / "tools" / exe
    if local.is_file():
        return str(local)
    return name


def shutil_which(cmd: str) -> str:
    import shutil
    return shutil.which(cmd) or ""


def _no_window():
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _tool_version(path: str, name: str) -> str:
    try:
        flag = "--version" if name == "yt-dlp" else "-version"
        proc = subprocess.run([path, flag], capture_output=True, timeout=15,
                              creationflags=_no_window())
        lines = (proc.stdout or b"").decode("utf-8", "replace").splitlines()
        return lines[0] if lines else ""
    except Exception:  # noqa: BLE001
        return ""


def _has_x265_alpha() -> bool:
    try:
        proc = subprocess.run([tool("ffmpeg"), "-hide_banner", "-encoders"],
                              capture_output=True, timeout=20,
                              creationflags=_no_window())
        return "libx265" in (proc.stdout or b"").decode("utf-8", "replace")
    except Exception:  # noqa: BLE001
        return False


def probe() -> dict:
    """工具与能力快照；不做重活，供 status/前端健康检查。"""
    out = {"ok": True, "python": PY, "renderer": str(RENDERER)}
    for name in ("ffmpeg", "ffprobe", "yt-dlp"):
        path = tool(name)
        ok = os.path.isfile(path) or bool(shutil_which(path))
        out[name] = {"path": path, "ok": ok,
                     "version": _tool_version(path, name) if ok else ""}
    out["hevc_alpha"] = _has_x265_alpha()
    try:
        plan = scheduler.plan()
        out["scheduler"] = {"summary": scheduler.describe(plan),
                            "topology": plan["topology"]}
    except Exception as exc:  # noqa: BLE001
        out["scheduler"] = {"error": str(exc)}
    try:
        jobs.reconcile()
        out["jobs"] = {"recent": jobs.list_jobs(3)}
    except Exception as exc:  # noqa: BLE001
        out["jobs"] = {"error": str(exc)}
    return out


# ------------------------------------------------------------------ 下载
def download(url: str, outdir: str = "", proxy: str = "",
             cookies_from_browser: str = "") -> dict:
    """只抓直播聊天，不下载视频本体。返回产出文件与大小。"""
    if not url.strip():
        return {"ok": False, "error": "缺少 url"}
    out = Path(outdir or (jobs.data_root() / "data" / "danmaku")).resolve()
    out.mkdir(parents=True, exist_ok=True)
    template = str(out / "%(id)s.%(ext)s")
    cmd = [tool("yt-dlp"), "--skip-download", "--write-subs",
           "--sub-langs", "live_chat", "--sub-format", "json3/srv3/best",
           "--no-part", "-o", template, url]
    if proxy:
        cmd += ["--proxy", proxy]
    if cookies_from_browser:
        cmd += ["--cookies-from-browser", cookies_from_browser]
    started = time.time()
    proc = subprocess.run(cmd, capture_output=True, timeout=1800,
                          creationflags=_no_window())
    tail = (proc.stdout or b"")[-2000:].decode("utf-8", "replace")
    if proc.returncode != 0:
        return {"ok": False, "error": "yt-dlp 失败：%s"
                % (proc.stderr or b"")[-500:].decode("utf-8", "replace"),
                "stdout_tail": tail}
    files = sorted(out.glob("*.live_chat.json"), key=lambda p: p.stat().st_mtime)
    if not files:
        return {"ok": False, "error": "未产出 .live_chat.json（该视频可能没有聊天回放）",
                "outdir": str(out)}
    raw = files[-1]
    return {"ok": True, "file": str(raw), "bytes": raw.stat().st_size,
            "outdir": str(out), "elapsed_s": round(time.time() - started, 1)}


# ------------------------------------------------------------------ 标准化
def normalize(src: str, dst: str = "") -> dict:
    """live_chat JSONL → 统一弹幕 JSONL。返回条目统计。"""
    path = Path(src)
    if not path.is_file():
        return {"ok": False, "error": "文件不存在：%s" % src}
    target = Path(dst) if dst else path.with_suffix("").with_suffix(".normalized.jsonl")
    if path.name.endswith(".normalized.jsonl"):
        return {"ok": True, "file": str(path), "skipped": "已经是标准化文件"}
    sys.path.insert(0, str(RUNTIME))
    try:
        import importlib
        mod = importlib.import_module("normalize_chat")
    finally:
        if str(RUNTIME) in sys.path:
            sys.path.remove(str(RUNTIME))
    mod.main(str(path), str(target))
    kinds: dict = {}
    count = 0
    first = last = None
    with target.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except Exception:  # noqa: BLE001
                continue
            count += 1
            kind = row.get("kind", "other")
            kinds[kind] = kinds.get(kind, 0) + 1
            t = row.get("t_ms")
            if isinstance(t, (int, float)):
                first = t if first is None else min(first, t)
                last = t if last is None else max(last, t)
    return {"ok": True, "file": str(target), "count": count, "kinds": kinds,
            "span_ms": [first, last], "bytes": target.stat().st_size}


# ------------------------------------------------------------------ 输入解析
def _default_input() -> str:
    """没显式给输入时，取数据目录里最新的弹幕 JSON（原生或标准化）。"""
    roots = [jobs.data_root() / "data" / "danmaku",
             _engine_root().parent / "data" / "danmaku_test"]
    best = None
    for folder in roots:
        if not folder.is_dir():
            continue
        for pattern in ("*.normalized.jsonl", "*.live_chat.json"):
            for path in folder.glob(pattern):
                if best is None or path.stat().st_mtime > best.stat().st_mtime:
                    best = path
    return str(best) if best else ""


def _resolve_input(spec: dict) -> str:
    """输入可以是标准化 JSONL，也可以直接甩原始 .live_chat.json（自动标准化）。"""
    src = spec.get("input") or spec.get("file") or _default_input()
    if not src:
        raise ValueError("缺少 input，且数据目录里没有弹幕 JSON")
    path = Path(src)
    if not path.is_file():
        raise ValueError("文件不存在：%s" % src)
    if path.name.endswith(".normalized.jsonl"):
        return str(path)
    if path.suffix.lower() == ".json":
        dst = path.with_suffix("").with_suffix(".normalized.jsonl")
        got = normalize(str(path), str(dst))
        if not got.get("ok"):
            raise ValueError(got.get("error") or "标准化失败")
        return got["file"]
    raise ValueError("只认 .live_chat.json 或 *.normalized.jsonl：%s" % path.name)


def _find_source_video(input_path: str, outdir: str = "") -> str:
    """burn 未指定源视频时，按视频 id 在输入目录/输出目录里找同名视频。"""
    src = Path(input_path)
    vid = src.name.split(".")[0]
    dirs = [Path(outdir)] if outdir else []
    dirs += [src.parent, jobs.data_root() / "data" / "danmaku"]
    for folder in dirs:
        try:
            if not folder.is_dir():
                continue
        except OSError:
            continue
        hits = [p for p in folder.glob(vid + ".*")
                if p.suffix.lower() in VIDEO_EXT
                and ".alpha." not in p.name and ".normalized." not in p.name
                and ".burn." not in p.name]
        if hits:
            return str(sorted(hits, key=lambda p: p.stat().st_mtime)[-1])
    return ""


def _json_duration(path: str) -> float:
    """标准化 JSONL 的时间跨度（秒），给 --duration 0 用。"""
    last = 0.0
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
                t = float(row.get("t_ms") or 0) / 1000.0
            except Exception:  # noqa: BLE001
                continue
            if t > last:
                last = t
    return round(last, 3)


def _busiest_start(path: str, duration: float) -> float:
    """最密集窗口起点（与 renderer 的 auto 同口径），给 --start auto 用。"""
    import bisect

    times = []
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                row = json.loads(line)
            except Exception:  # noqa: BLE001
                continue
            if row.get("kind") not in ("chat", "superchat"):
                continue
            try:
                times.append(float(row.get("t_ms") or 0) / 1000.0)
            except (TypeError, ValueError):
                continue
    times.sort()
    if not times:
        return 0.0
    best_start, best_count = times[0], 0
    for i, t in enumerate(times):
        j = bisect.bisect_left(times, t + duration, i)
        if j - i > best_count:
            best_start, best_count = t, j - i
    return round(best_start, 3)


def build_render_args(spec: dict) -> list:
    """把任务参数翻成 renderer 命令行（同步 render 用，便于前端与 MCP 复用）。"""
    src = _resolve_input(spec)
    outdir = spec.get("outdir") or str(Path(src).parent)
    fmt = (spec.get("format") or "hevc").lower()
    if fmt not in ("hevc", "burn", "none"):
        raise ValueError("format 仅支持 hevc / burn / none")
    source_video = spec.get("source_video") or ""
    if fmt == "burn" and not source_video:
        source_video = _find_source_video(src, outdir)
        if not source_video:
            raise ValueError("burn 需要 source_video（未在输入目录找到同名视频）")
    args = [PY, str(RENDERER), str(src), "--outdir", outdir,
            "--duration", str(float(spec.get("duration") or 300)),
            "--fps", str(int(spec.get("fps") or 60)),
            "--format", fmt,
            "--workers", str(_parse_workers(spec.get("workers")) or 1),
            "--preview-seconds", str(float(spec.get("preview_seconds")
                                           if spec.get("preview_seconds") is not None else 0))]
    if spec.get("start") not in (None, "", "auto"):
        args += ["--start", str(spec.get("start"))]
    if spec.get("crf"):
        args += ["--crf", str(int(spec["crf"]))]
    if spec.get("preset"):
        args += ["--preset", str(spec["preset"])]
    if spec.get("tag"):
        args += ["--tag", str(spec["tag"])]
    target = spec.get("target_size_gb")
    if target:
        args += ["--target-size-gb", str(float(target))]
    if spec.get("allow_over_budget"):
        args += ["--allow-over-budget"]
    if source_video:
        args += ["--source-video", str(source_video)]
    if spec.get("burn_encoder") and str(spec["burn_encoder"]) != "auto":
        args += ["--burn-encoder", str(spec["burn_encoder"])]
    if spec.get("ffmpeg"):
        args += ["--ffmpeg", str(spec["ffmpeg"])]
    if spec.get("ffprobe"):
        args += ["--ffprobe", str(spec["ffprobe"])]
    if spec.get("dry_run"):
        args += ["--dry-run"]
    return args


def render(spec: dict, log=None) -> dict:
    """同步跑一次渲染（旧入口）。日志逐行回调，最后返回 stats 与产物路径。"""
    log = log or (lambda _m: None)
    try:
        args = build_render_args(spec)
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    log("danmaku: " + " ".join(args[1:]))
    started = time.time()
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding="utf-8", errors="replace",
                            creationflags=_no_window())
    tail: list = []
    for line in proc.stdout or []:
        line = line.rstrip()
        if not line:
            continue
        tail.append(line)
        if len(tail) > 200:
            tail.pop(0)
        log(line)
    proc.wait()
    elapsed = round(time.time() - started, 1)
    if proc.returncode != 0:
        return {"ok": False, "error": "渲染失败", "tail": tail[-20:],
                "elapsed_s": elapsed}
    outdir = Path(spec.get("outdir") or Path(args[2]).parent)
    stats = sorted(outdir.glob("*.stats*.json"), key=lambda p: p.stat().st_mtime)
    payload = {}
    if stats:
        try:
            payload = json.loads(stats[-1].read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            payload = {}
    renders = payload.get("render") or {}
    outputs = [{"key": k, "path": v.get("path"), "mb": v.get("mb"),
                "elapsed_s": v.get("elapsed_s"),
                "alpha": v.get("alpha_extrema")}
               for k, v in renders.items()]
    return {"ok": True, "elapsed_s": elapsed, "outputs": outputs,
            "stats": str(stats[-1]) if stats else "", "tail": tail[-8:]}


def export(spec: dict, log=None) -> dict:
    """一键：给 url 就下载 + 标准化，给 input 就直接渲染。"""
    log = log or (lambda _m: None)
    src = spec.get("input")
    if not src:
        got = download(spec.get("url", ""), spec.get("outdir", ""),
                       spec.get("proxy", ""), spec.get("cookies_from_browser", ""))
        if not got.get("ok"):
            return got
        log("下载完成：%s" % got["file"])
        src = got["file"]
    if spec.get("normalize", True) and str(src).endswith(".live_chat.json"):
        norm = normalize(src, spec.get("normalized") or "")
        if not norm.get("ok"):
            return norm
        log("标准化完成：%d 条" % norm["count"])
        src = norm["file"]
    job = dict(spec)
    job["input"] = src
    return render(job, log)


# ------------------------------------------------------------------ 任务
def _parse_workers(value) -> int:
    if value in (None, "", "auto", "0", 0):
        return 0
    try:
        return max(1, int(value))
    except (TypeError, ValueError):
        return 0


def _preset_for(fmt: str, preset: str, burn_encoder: str) -> str:
    if preset:
        return str(preset)
    if fmt == "burn":
        return "p5" if burn_encoder in ("nvenc", "hevc_nvenc") else "veryfast"
    return "ultrafast"


def _spawn_worker(job_id: str) -> int:
    """拉起后台执行器（与 CLI 进程解耦），返回 pid。"""
    cmd = [PY, str(WORKER), "--job", job_id]
    kwargs = {
        "cwd": str(_engine_root()),
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kwargs["creationflags"] = (getattr(subprocess, "CREATE_NO_WINDOW", 0)
                                  | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    else:
        kwargs["start_new_session"] = True
    proc = subprocess.Popen(cmd, **kwargs)
    return proc.pid


def _resolve_common(spec: dict) -> dict:
    """把 submit 的参数收敛成一份可落盘的 resolved（分段在 submit 里建）。"""
    src = _resolve_input(spec)
    fmt = (spec.get("format") or "hevc").lower()
    if fmt not in ("hevc", "vp9", "webm", "prores", "mov", "burn"):
        raise ValueError("format 仅支持 hevc / vp9 / webm / prores / burn")

    fps = int(spec.get("fps") or 60)
    duration = float(spec.get("duration") if spec.get("duration") is not None else 0)
    if duration <= 0:
        duration = _json_duration(src)
    if duration <= 0:
        raise ValueError("无法确定时长：请给 --duration，或确认 JSONL 里有 t_ms")
    fps = max(1, min(120, fps))

    outdir = str(Path(spec.get("outdir") or Path(src).parent).resolve())
    burn_encoder = spec.get("burn_encoder") or "auto"
    source_video = spec.get("source_video") or ""
    workers = _parse_workers(spec.get("workers"))

    if fmt == "burn":
        if not source_video:
            source_video = _find_source_video(src, outdir)
        if not source_video:
            raise ValueError("burn 需要 source_video（未在输入目录找到同名视频）")
        workers = 1          # 烧录带音频，分段会拆坏音轨
        start_s = 0.0        # burn 的 ASS 与源视频同一时间轴起点
        crf = int(spec.get("crf") or 23)
    else:
        workers = workers or 0
        start_val = spec.get("start")
        if start_val in (None, "", "auto"):
            if spec.get("start") == "auto":
                start_s = _busiest_start(src, duration)
            else:
                start_s = 0.0
        else:
            start_s = float(start_val)
        crf = int(spec.get("crf") or (40 if fmt in ("vp9", "webm") else 28))

    plan = scheduler.plan(workers=workers, format_name=fmt,
                          burn_encoder=burn_encoder,
                          # 默认不绑核（A/B 实测绑核 -61% 吞吐）；要「后台不打扰」
                          # 时显式 affinity=true，no_affinity 保留为强制关闭。
                          affinity=bool(spec.get("affinity"))
                          and not bool(spec.get("no_affinity")),
                          nice=str(spec.get("nice") or "below"),
                          low_cpu=bool(spec.get("low_cpu")))

    job_id = jobs.new_id()
    seg_dir = jobs.segments_dir(job_id)
    seg_dir.mkdir(parents=True, exist_ok=True)
    segments = jobs.build_segments(duration, fps, plan["workers"],
                                   single_pass=(fmt == "burn"))

    return {
        "job_id": job_id,
        "resolved": {
            "input": src,
            "source_video": source_video,
            "outdir": outdir,
            "format": fmt,
            "duration": round(duration, 6),
            "fps": fps,
            "width": int(spec.get("width") or 1920),
            "height": int(spec.get("height") or 1080),
            "crf": crf,
            "preset": _preset_for(fmt, spec.get("preset") or "", burn_encoder),
            "tag": str(spec.get("tag") or ""),
            "start_s": round(start_s, 6),
            "workers": plan["workers"],
            "burn_encoder": burn_encoder,
            "burn_bitrate": int(spec.get("burn_bitrate") or 0),
            "burn_multipass": bool(spec.get("burn_multipass")),
            "burn_10bit": bool(spec.get("burn_10bit")),
            "segments_dir": str(seg_dir),
            "ffmpeg": tool("ffmpeg"),
            "ffprobe": tool("ffprobe"),
            "segments": segments,
        },
        "plan": plan,
    }


def submit(spec: dict, log=None) -> dict:
    """建任务 + 拉起后台执行器，立刻返回任务号。"""
    log = log or (lambda _m: None)
    try:
        resolved_common = _resolve_common(spec)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    job = jobs.create(spec, resolved_common["resolved"], resolved_common["plan"],
                      job_id=resolved_common["job_id"])
    job_dir = jobs.job_dir(job["id"])
    jobs.log_line(job, "submit: %s" % {k: v for k, v in resolved_common["resolved"].items()
                                       if k != "segments"})
    try:
        pid = _spawn_worker(job["id"])
    except Exception as exc:  # noqa: BLE001
        jobs.mark_failed(job, "执行器拉不起来：%s" % exc)
        return {"ok": False, "error": "执行器拉不起来：%s" % exc, "job": job["id"]}

    log("job %s 已提交（pid=%s，%d 段 × %s；%s）"
        % (job["id"], pid, len(job["segments"]), job["resolved"]["format"],
           scheduler.describe(job["plan"])))
    return {
        "ok": True,
        "job": job["id"],
        "status": job["status"],
        "pid": pid,
        "job_dir": str(job_dir),
        "format": job["resolved"]["format"],
        "duration_s": job["resolved"]["duration"],
        "segments": len(job["segments"]),
        "workers": job["plan"]["workers"],
        "encoder": job["plan"]["encoder"],
        "plan": scheduler.describe(job["plan"]),
        "crf": job["crf"],
        "progress": job["progress"],
        "outputs": [],
    }


def _kill_leftovers(job: dict) -> list:
    """把上一轮残留的渲染子进程收掉（worker 被单杀时 ffmpeg 会变孤儿）。"""
    from features.danmaku import runner  # noqa: PLC0415

    killed = []
    for pid in job.get("children") or []:
        try:
            pid = int(pid)
        except (TypeError, ValueError):
            continue
        if jobs.pid_alive(pid):
            runner.kill_tree(pid)
            killed.append(pid)
    job["children"] = []
    return killed


def _reconcile_one(job: dict) -> dict:
    if job.get("status") == "running" and not jobs.pid_alive(
            job.get("pid") or 0, job.get("pid_started_at")):
        jobs.mark_interrupted(job)
    return job


def status(job_id: str = "", limit: int = 10) -> dict:
    """查任务；不给 job 就列最近任务。"""
    if not job_id:
        jobs.reconcile()
        return {"ok": True, "jobs": jobs.list_jobs(limit)}
    if not jobs.exists(job_id):
        return {"ok": False, "error": "任务不存在：%s" % job_id, "jobs": jobs.list_jobs(5)}
    job = _reconcile_one(jobs.load(job_id))
    done = [s for s in job["segments"] if s.get("done")]
    return {
        "ok": True,
        "job": job["id"],
        "status": job["status"],
        "stage": job.get("stage"),
        "progress": job.get("progress") or {},
        "segments": {"done": len(done), "total": len(job["segments"]),
                     "bytes": sum(int(s.get("bytes") or 0) for s in done)},
        "crf": job.get("crf"),
        "budget_attempts": job.get("budget_attempts") or 0,
        "duration_s": (job.get("resolved") or {}).get("duration"),
        "format": (job.get("resolved") or {}).get("format"),
        "plan": job.get("plan"),
        "outputs": job.get("outputs") or [],
        "error": job.get("error") or "",
        "log": job.get("log") or "",
        "job_dir": str(jobs.job_dir(job["id"])),
        "created_at": job.get("created_at"),
        "finished_at": job.get("finished_at"),
    }


def cancel(job_id: str) -> dict:
    """取消任务：先递旗标再杀整棵树，5s 内确认进程消失。"""
    if not job_id:
        return {"ok": False, "error": "缺少 --job"}
    if not jobs.exists(job_id):
        return {"ok": False, "error": "任务不存在：%s" % job_id}
    job = _reconcile_one(jobs.load(job_id))
    if job.get("status") in ("done",):
        return {"ok": True, "job": job_id, "status": job["status"],
                "note": "任务已完成，无需取消"}

    started = time.time()
    jobs.request_cancel(job_id)
    pid = int(job.get("pid") or 0)
    killed = False
    if jobs.pid_alive(pid, job.get("pid_started_at")):
        from features.danmaku import runner  # noqa: PLC0415
        killed = runner.kill_tree(pid)
    leftovers = _kill_leftovers(job)
    # 等进程真的消失（最多 5s，G1 硬指标）
    while time.time() - started < 5.0:
        if not jobs.pid_alive(pid, job.get("pid_started_at")):
            break
        time.sleep(0.1)
    alive = jobs.pid_alive(pid, job.get("pid_started_at"))
    if alive:
        # 兜底再补一刀（子进程可能刚 fork 出来）
        from features.danmaku import runner  # noqa: PLC0415
        runner.kill_tree(pid)
        time.sleep(0.3)
        alive = jobs.pid_alive(pid, job.get("pid_started_at"))

    job = jobs.load(job_id)
    if job.get("status") not in jobs.TERMINAL:
        jobs.mark_canceled(job)
    jobs.log_line(job, "cancel: killed=%s alive_after=%s 用时 %.2fs"
                  % (killed, alive, time.time() - started))
    return {"ok": True, "job": job_id, "status": jobs.load(job_id)["status"],
            "killed": killed, "alive_after": alive, "leftovers": leftovers,
            "elapsed_s": round(time.time() - started, 2)}


def resume(job_id: str) -> dict:
    """续跑：保留已完成的段，重新拉起执行器。"""
    if not job_id:
        return {"ok": False, "error": "缺少 --job"}
    if not jobs.exists(job_id):
        return {"ok": False, "error": "任务不存在：%s" % job_id}
    job = _reconcile_one(jobs.load(job_id))
    if job.get("status") == "done":
        return {"ok": True, "job": job_id, "status": "done", "note": "已完成"}
    if job.get("status") == "running":
        return {"ok": True, "job": job_id, "status": "running", "note": "仍在运行"}
    if job.get("status") not in jobs.RESUMABLE:
        return {"ok": False, "error": "状态 %s 不支持续跑" % job.get("status")}

    jobs.clear_cancel(job_id)
    leftovers = _kill_leftovers(job)
    job["status"] = "queued"
    job["stage"] = "queued"
    job["error"] = ""
    job["pid"] = 0
    done = len([s for s in job["segments"] if s.get("done")])
    jobs.save(job, index=True)
    try:
        pid = _spawn_worker(job_id)
    except Exception as exc:  # noqa: BLE001
        jobs.mark_failed(job, "执行器拉不起来：%s" % exc)
        return {"ok": False, "error": "执行器拉不起来：%s" % exc, "job": job_id}
    return {"ok": True, "job": job_id, "status": "queued", "pid": pid,
            "resume_from": done, "segments": len(job["segments"]),
            "leftovers": leftovers}


# ------------------------------------------------------------------ 基准
def _gpu_metrics() -> dict:
    try:
        proc = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,utilization.gpu,utilization.encoder",
             "--format=csv,noheader,nounits"],
            capture_output=True, timeout=10,
            creationflags=_no_window())
        line = (proc.stdout or b"").decode("utf-8", "replace").strip().splitlines()
        if not line:
            return {}
        parts = [p.strip() for p in line[0].split(",")]
        return {"gpu": parts[0], "gpu_pct": float(parts[1]),
                "encoder_pct": float(parts[2])}
    except Exception:  # noqa: BLE001
        return {}


class _Sampler(threading.Thread):
    """采 CPU/GPU：1s 一次，跑完算平均。"""

    def __init__(self):
        super().__init__(daemon=True)
        self.stop_flag = threading.Event()
        self.cpu: list = []
        self.gpu: list = []
        self.enc: list = []
        self.gpu_name = ""

    def run(self) -> None:
        try:
            import psutil  # noqa: PLC0415
            psutil.cpu_percent(interval=None)
        except Exception:  # noqa: BLE001
            psutil = None
        while not self.stop_flag.is_set():
            if psutil:
                self.cpu.append(psutil.cpu_percent(interval=None))
            gpu = _gpu_metrics()
            if gpu:
                self.gpu_name = gpu.get("gpu") or self.gpu_name
                self.gpu.append(gpu.get("gpu_pct") or 0)
                self.enc.append(gpu.get("encoder_pct") or 0)
            self.stop_flag.wait(1.0)

    def finish(self) -> dict:
        self.stop_flag.set()
        self.join(timeout=3)

        def avg(values):
            return round(sum(values) / len(values), 1) if values else None

        return {"cpu_avg_pct": avg(self.cpu), "gpu_avg_pct": avg(self.gpu),
                "encoder_avg_pct": avg(self.enc), "gpu": self.gpu_name,
                "samples": len(self.cpu)}


def _bench_once(mode: str, seconds: float, start: float, workers,
                outdir: Path, source_video: str = "", log=None,
                affinity: bool = False) -> dict:
    """跑一遍基准：走真实任务链路（submit → 轮询 → 取产物），采样 CPU/GPU。"""
    log = log or (lambda _m: None)
    fmt = "burn" if mode.startswith("burn") else mode.rstrip("0123456789")
    # hevc1 = 单进程基线（--workers 1），用来算并行加速比
    workers_override = 1 if mode[-1:].isdigit() else workers
    spec = {
        "input": _resolve_input({}),
        "outdir": str(outdir),
        "duration": float(seconds),
        "start": float(start),
        "fps": 60,
        "format": fmt,
        "crf": 28,
        "workers": workers_override if workers_override is not None else "auto",
        "tag": "bench%d" % int(seconds),
        "target_size_gb": 0,
        "affinity": bool(affinity),
    }
    if fmt == "burn":
        spec["burn_encoder"] = "nvenc"
        if source_video:
            spec["source_video"] = source_video

    submitted = submit(spec)
    if not submitted.get("ok"):
        return {"ok": False, "format": fmt, "error": submitted.get("error"),
                "skipped": submitted.get("error") if fmt == "burn" else None}

    sampler = _Sampler()
    sampler.start()
    started = time.time()
    state: dict = {}
    while True:
        state = status(submitted["job"])
        if state.get("status") in ("done", "failed", "canceled"):
            break
        if time.time() - started > 3600:
            cancel(submitted["job"])
            state = status(submitted["job"])
            break
        time.sleep(2)
    wall = round(time.time() - started, 2)
    load = sampler.finish()

    outputs = state.get("outputs") or []
    frames = int(round(float(seconds) * 60))
    ok = state.get("status") == "done" and bool(outputs)
    result = {
        "ok": ok,
        "format": fmt,
        "job": submitted.get("job"),
        "workers": submitted.get("workers"),
        "encoder": submitted.get("encoder"),
        "crf": submitted.get("crf"),
        "wall_s": wall,
        "fps": round(frames / wall, 1) if wall else None,
        "cpu_avg_pct": load["cpu_avg_pct"],
        "gpu_avg_pct": load["gpu_avg_pct"],
        "encoder_avg_pct": load["encoder_avg_pct"],
        "gpu": load["gpu"],
        "samples": load["samples"],
        "budget_attempts": state.get("budget_attempts"),
    }
    if outputs:
        first = outputs[0]
        result.update({
            "mb": first.get("mb"),
            "projected_5h_mb": round(float(first.get("projected_5h_gb") or 0)
                                     * 1024, 1),
            "alpha_extrema": first.get("alpha_extrema"),
            "output": first.get("path"),
        })
    else:
        result["error"] = state.get("error") or "无产物"
    log("bench %s：wall=%.1fs fps=%s MB=%s CPU=%s%% GPU=%s%% ENC=%s%%"
        % (mode, wall, result.get("fps"), result.get("mb"),
           result.get("cpu_avg_pct"), result.get("gpu_avg_pct"),
           result.get("encoder_avg_pct")))
    return result


def bench(seconds: float = BENCH_SECONDS, start: float = BENCH_START,
          modes: tuple = ("hevc", "burn"), workers=None,
          source_video: str = "", outdir: str = "", log=None,
          affinity: bool = False) -> dict:
    """固定段性能基线：两种模式各跑一遍，追加 bench_history.jsonl。"""
    log = log or (lambda _m: None)
    out = Path(outdir or (jobs.danmaku_dir() / "bench")).resolve()
    out.mkdir(parents=True, exist_ok=True)
    src = _resolve_input({})
    if not source_video and "burn" in " ".join(modes):
        source_video = _find_source_video(src, str(out))

    results = []
    for mode in modes:
        result = _bench_once(mode, float(seconds), float(start), workers, out,
                             source_video, log, affinity=affinity)
        result["mode"] = mode
        result["ts"] = time.strftime("%Y-%m-%d %H:%M:%S")
        result["topology"] = scheduler.topology()
        result["topology"].pop("p_threads", None)
        result["topology"].pop("e_threads", None)
        results.append(result)

    history = jobs.danmaku_dir() / "bench_history.jsonl"
    history.parent.mkdir(parents=True, exist_ok=True)
    with history.open("a", encoding="utf-8") as fh:
        for result in results:
            fh.write(json.dumps(result, ensure_ascii=False) + "\n")
    return {"ok": all(r.get("ok") for r in results), "seconds": seconds,
            "start": start, "results": results, "history": str(history)}