# -*- coding: utf-8 -*-

"""把标准化 YouTube live_chat JSONL 渲染成指定时长/帧率的弹幕测试视频。

当前口径：
- 默认 1920x1080、60fps、纯正文、单色、右->左滚动；
- 默认 HEVC alpha（MOV），5 小时预算 <2.5GB；
- 可选 VP9 alpha（WebM）、ProRes 4444（MOV）、烧录 H.264、黑底预览。

用法（在 data\\danmaku_test 下）：
  python build_danmaku_video.py
  python build_danmaku_video.py --duration 60 --format hevc --crf 28
  python build_danmaku_video.py --duration 300 --format vp9 --crf 40
  python build_danmaku_video.py --duration 60 --format hevc --target-size-gb 2.5
  python build_danmaku_video.py --duration 300 --format prores
  python build_danmaku_video.py --duration 300 --format burn --source-video clip.mp4
  python build_danmaku_video.py --duration 300 --format vp9 --dry-run

依赖：
- 同目录 build_danmaku_ass.py（复用轨道分配/文本测量/ASS 生成）；
- engine/tools/ffmpeg.exe、ffprobe.exe；
- 建议用 .tools/qt-venv/Scripts/python.exe（带 Pillow，文本宽度和 alpha 校验更准）。
"""
from __future__ import annotations

import argparse
import bisect
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ass_builder as core  # noqa: E402

FIVE_HOURS = 5 * 3600

#: 结构化进度开关（--progress json 打开后由 run_encode 消费）
PROGRESS = {"enabled": False, "seg": -1, "every": 30}


def find_tool(name: str, explicit: str | None = None) -> Path:
    if explicit:
        p = Path(explicit)
        if p.is_file():
            return p
        raise SystemExit(f"找不到 {name}: {explicit}")
    # 优先用项目自带工具，避免 PATH 里的旧 FFmpeg 缺少 libx265 alpha 支持。
    # 本文件位于 engine/src/features/danmaku/runtime/，engine/tools 在四级之上。
    for base in (HERE.parents[3] if len(HERE.parents) > 3 else None,
                 HERE.parents[2] if len(HERE.parents) > 2 else None):
        if base is None:
            continue
        local = base / "tools" / (name + ".exe")
        if local.is_file():
            return local
    for parent in HERE.parents:
        cand = parent / "engine" / "tools" / (name + ".exe")
        if cand.is_file():
            return cand
    found = shutil.which(name)
    if found:
        return Path(found)
    raise SystemExit(f"找不到 {name}，请用 --ffmpeg/--ffprobe 指定")


def format_seconds(seconds: float) -> str:
    s = max(0.0, float(seconds))
    h, rem = divmod(int(s), 3600)
    m, sec = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{sec:02d}"


def busiest_window(items, duration: float) -> tuple[float, int]:
    """在 items[(t, row)] 里找事件数最多的 duration 秒窗口。"""
    times = [t for t, _ in items]
    if not times:
        return 0.0, 0
    best_start, best_count = times[0], 0
    for i, t in enumerate(times):
        j = bisect.bisect_left(times, t + duration, i)
        count = j - i
        if count > best_count:
            best_start, best_count = t, count
    return best_start, best_count


def run(cmd: list[str], cwd: Path | None = None) -> tuple[float, str]:
    started = time.time()
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    _pin_child(proc.pid)
    out, _ = proc.communicate()
    elapsed = time.time() - started
    if proc.returncode != 0:
        tail = "\n".join((out or "").splitlines()[-18:])
        raise SystemExit(f"命令失败 ({proc.returncode}):\n{' '.join(cmd)}\n{tail}")
    return elapsed, out or ""


def _pin_child(pid: int) -> None:
    """把 ffmpeg 子进程钉到本进程的亲和性/优先级上。

    实测 Windows 下子进程**不会**继承父进程的 SetProcessAffinityMask（ffmpeg 仍
    看到全部 32 个逻辑核），所以必须每起一个 ffmpeg 就自己钉一次，否则 P/E 核
    隔离形同虚设（6 路 × 4~5 核 = 全机 90%+）。
    """
    if os.name != "nt":
        return
    try:
        import ctypes  # noqa: PLC0415
        from ctypes import wintypes  # noqa: PLC0415

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        # 必须声明原型：GetCurrentProcess 返回伪句柄 -1，不声明会被截成 0xFFFFFFFF
        kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.GetProcessAffinityMask.restype = wintypes.BOOL
        kernel32.GetProcessAffinityMask.argtypes = [
            ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t),
            ctypes.POINTER(ctypes.c_size_t)]
        kernel32.SetProcessAffinityMask.restype = wintypes.BOOL
        kernel32.SetProcessAffinityMask.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
        kernel32.GetPriorityClass.restype = wintypes.DWORD
        kernel32.GetPriorityClass.argtypes = [ctypes.c_void_p]
        kernel32.SetPriorityClass.restype = wintypes.BOOL
        kernel32.SetPriorityClass.argtypes = [ctypes.c_void_p, wintypes.DWORD]
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]

        proc_mask = ctypes.c_size_t()
        sys_mask = ctypes.c_size_t()
        if not kernel32.GetProcessAffinityMask(kernel32.GetCurrentProcess(),
                                               ctypes.byref(proc_mask),
                                               ctypes.byref(sys_mask)):
            return
        prio = kernel32.GetPriorityClass(kernel32.GetCurrentProcess())
        handle = kernel32.OpenProcess(0x1F0FFF, False, int(pid))
        if not handle:
            return
        try:
            if proc_mask.value and proc_mask.value != sys_mask.value:
                ok = kernel32.SetProcessAffinityMask(handle, proc_mask.value)
                if os.environ.get("DANMAKU_PIN_DEBUG"):
                    print(f"[pin] pid={pid} mask={proc_mask.value} ok={bool(ok)}",
                          file=sys.stderr, flush=True)
            if prio:
                kernel32.SetPriorityClass(handle, prio)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001 —— 钉不上不影响出片
        pass


def run_encode(cmd: list[str], cwd: Path | None, total_frames: int) -> tuple[float, str]:
    """编码专用执行器：--progress json 时把 ffmpeg -progress 翻成结构化行。

    每 30 帧打一行 ``{"type":"progress","frame":n,"total":N,"fps":x,"seg":i}``
    到 stdout，供 features/danmaku/runner.py 聚合；旧文本日志一行不动。
    """
    if not PROGRESS["enabled"]:
        return run(cmd, cwd)

    cmd = [cmd[0], "-hide_banner", "-loglevel", "error",
           "-progress", "pipe:1", "-nostats"] + list(cmd[1:])
    started = time.time()
    proc = subprocess.Popen(
        cmd, cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", errors="replace", bufsize=1,
    )
    _pin_child(proc.pid)
    err: deque = deque(maxlen=40)

    def _drain() -> None:
        try:
            for line in proc.stderr or []:
                line = line.rstrip()
                if line:
                    err.append(line)
        except Exception:  # noqa: BLE001 —— 子进程被强杀时读管道报错属正常
            pass

    Thread = threading.Thread(target=_drain, daemon=True)
    Thread.start()

    frame = 0
    fps = 0.0
    emitted = 0
    stdout_tail: deque = deque(maxlen=20)
    for raw in proc.stdout or []:
        line = raw.strip()
        if not line:
            continue
        stdout_tail.append(line)
        key, _, value = line.partition("=")
        if key == "frame":
            try:
                frame = int(float(value))
            except ValueError:
                pass
        elif key == "fps":
            try:
                fps = float(value)
            except ValueError:
                pass
        elif key == "progress":
            if frame - emitted >= PROGRESS["every"] or value == "end":
                emitted = frame
                print(json.dumps({"type": "progress", "frame": frame,
                                  "total": int(total_frames), "fps": round(fps, 2),
                                  "seg": PROGRESS["seg"]}, ensure_ascii=False),
                      flush=True)
    proc.wait()
    Thread.join(timeout=2)
    returncode = proc.returncode
    elapsed = time.time() - started
    if returncode != 0:
        tail = "\n".join(list(err)[-14:] or list(stdout_tail)[-14:])
        raise SystemExit(f"命令失败 ({returncode}):\n{' '.join(cmd)}\n{tail}")
    return elapsed, "\n".join(err)


def probe(ffprobe: Path, path: Path) -> dict:
    cmd = [
        str(ffprobe), "-v", "error",
        "-select_streams", "v:0",
        "-show_entries",
        "stream=codec_name,codec_tag_string,width,height,r_frame_rate,avg_frame_rate,"
        "pix_fmt,nb_frames,duration:stream_tags=alpha_mode:format=duration,size,bit_rate",
        "-of", "default=nw=1",
        str(path),
    ]
    _, out = run(cmd)
    info = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            k = k.strip()
            if k.startswith("TAG:"):
                k = k[4:]
            info[k] = v.strip()
    return info


def verify_alpha(ffmpeg: Path, video: Path, at: float = 5.0,
                 vp9: bool = False) -> dict:
    """抽一帧，用 Pillow 检查 alpha extrema；没有 Pillow 时返回 unverified。"""
    with tempfile.TemporaryDirectory(prefix="danmaku_alpha_") as td:
        png = Path(td) / "frame.png"
        cmd = [str(ffmpeg), "-y", "-v", "error"]
        if vp9:
            cmd += ["-c:v", "libvpx-vp9"]
        cmd += [
            "-ss", str(at), "-i", str(video),
            "-frames:v", "1", "-vf", "format=rgba",
            "-f", "image2", str(png),
        ]
        run(cmd)
        try:
            from PIL import Image
        except Exception:
            return {"alpha_extrema": None, "alpha_note": "Pillow unavailable"}
        im = Image.open(png)
        if im.mode != "RGBA":
            return {"alpha_extrema": None, "alpha_note": f"mode={im.mode}"}
        return {"alpha_extrema": list(im.getchannel("A").getextrema())}


def encode_alpha_webm(ffmpeg: Path, ass: Path, out: Path, width: int, height: int,
                      duration: float, fps: int, crf: int, cpu_used: int,
                      threads: int) -> tuple[float, str]:
    # 关键：format=rgba 必须放在 lavfi 源里，先得到 alpha=0 的透明画布；
    # 放到 -vf 链里会把 alpha 重新变成 255，输出就成了不透明黑底。
    vf = f"ass={ass.name}:alpha=1"
    cmd = [
        str(ffmpeg), "-y",
        "-f", "lavfi",
        "-i", f"color=c=black@0.0:s={width}x{height}:d={duration:g}:r={fps},format=rgba",
        "-vf", vf,
        "-c:v", "libvpx-vp9",
        "-pix_fmt", "yuva420p",
        "-b:v", "0",
        "-crf", str(crf),
        "-auto-alt-ref", "0",
        "-row-mt", "1",
        "-tile-columns", "2",
        "-cpu-used", str(cpu_used),
        "-threads", str(threads),
        "-an",
        str(out),
    ]
    return run_encode(cmd, ass.parent, int(round(duration * fps)))


def encode_alpha_hevc(ffmpeg: Path, ass: Path, out: Path, width: int, height: int,
                      duration: float, fps: int, crf: int, preset: str,
                      threads: int = 0) -> tuple[float, str]:
    # libx265 的 yuva420p 会写 alpha 辅助层；ffprobe 显示 yuv420p 是正常现象，
    # 必须用 alphaextract 或抽 PNG 验证 alpha extrema。
    vf = f"ass={ass.name}:alpha=1"
    x265_params = "log-level=error"
    cmd = [
        str(ffmpeg), "-y",
        "-f", "lavfi",
        "-i", f"color=c=black@0.0:s={width}x{height}:d={duration:g}:r={fps},format=rgba",
        "-vf", vf,
    ]
    if threads and threads > 0:
        # 「核预算」要真的限住线程数，否则 ffmpeg 按核数做帧级并行、起 N 个 x265
        # 实例，20 个实例挤在 3 个核上互相抢，绑核反而比不绑慢一倍。
        # 口径：1 个滤镜线程（libass 单线程）+ (threads-1) 个 x265 WPP 线程。
        # 「核预算」要真的限住线程数。ffmpeg 的 -threads 只在 >1 时才转给
        # x265 的 frameNumThreads，写 1 等于没写，x265 会按核数开满——实测
        # 单个 ffmpeg 进程 59 线程、吃 5.3 个核。这里显式给 frame-threads=1，
        # 配上 pools=N-1，进程内就是「1 个滤镜线程 + N-1 个 WPP 线程」。
        x265_params += f":pools={max(1, threads - 1)}:frame-threads=1"
        cmd += ["-threads", "1", "-filter_threads", "1"]
    cmd += [
        "-c:v", "libx265",
        "-pix_fmt", "yuva420p",
        "-tag:v", "hvc1",
        "-crf", str(crf),
        "-preset", preset,
        "-x265-params", x265_params,
        "-movflags", "+faststart",
        "-an",
        str(out),
    ]
    return run_encode(cmd, ass.parent, int(round(duration * fps)))


def encode_alpha_mov(ffmpeg: Path, ass: Path, out: Path, width: int, height: int,
                     duration: float, fps: int) -> tuple[float, str]:
    vf = f"ass={ass.name}:alpha=1"
    cmd = [
        str(ffmpeg), "-y",
        "-f", "lavfi",
        "-i", f"color=c=black@0.0:s={width}x{height}:d={duration:g}:r={fps},format=rgba",
        "-vf", vf,
        "-c:v", "prores_ks",
        "-profile:v", "4444",
        "-pix_fmt", "yuva444p10le",
        "-alpha_bits", "16",
        "-movflags", "+faststart",
        "-an",
        str(out),
    ]
    return run_encode(cmd, ass.parent, int(round(duration * fps)))


def encode_burn(ffmpeg: Path, ass: Path, source: Path, out: Path,
                duration: float, crf: int, preset: str,
                encoder: str = "libx264", fps: int = 60,
                bitrate: int = 0, multipass: bool = False,
                ten_bit: bool = False, seek: float = 0.0) -> tuple[float, str]:
    """把 ASS 烧进源视频。

    seek > 0 时从该秒数切入（ASS 事件已按同一 start 归零，两边时间轴对齐）。
    bitrate > 0 时从「自由 CQ」切到「VBR 目标码率 + CQ 质量下限」：码率由 -b:v
    主导，cq 只兜质量地板，复杂段能自动多拿码率；bitrate == 0 保持旧行为。
    multipass 开 NVENC 的 fullres 预分析（速度 -20% 左右，码率分配更准）。
    ten_bit 走 HEVC Main10（p010le），同码率带间过渡更干净。
    """
    # 关键：ASS 弹幕的滚动是 \move 动画，由 libass 按「每一帧」重新算位置。
    # 源是 30 fps 时，弹幕一秒只更新 30 次，快速滚动看起来一跳一跳（掉帧感）。
    # 在 ass 前插 fps=<目标>，先把源补帧到目标帧率再逐帧渲染弹幕，滚动才连续。
    vf = (f"fps={int(fps)},ass={ass.name}:alpha=1"
          if fps and fps > 0 else f"ass={ass.name}:alpha=1")
    cmd = [str(ffmpeg), "-y"]
    if seek and seek > 0:
        cmd += ["-ss", "%.6f" % float(seek)]
    cmd += [
        "-i", str(source),
        "-t", str(duration),
        "-vf", vf,
    ]
    if encoder in ("nvenc", "hevc_nvenc"):
        # 独显编码：编码引擎满载，但整卡占用率读数受 3D 空转摊薄（见实测 20-30%）。
        # NVENC 只认 p1–p7，x264 的 ultrafast/veryfast 传进来会直接报错，
        # 这里把非 pN 值统一落到 p5（medium，文字边缘比 p1 干净得多）。
        nv_preset = (preset or "").strip().lower()
        if nv_preset not in ("p1", "p2", "p3", "p4", "p5", "p6", "p7"):
            nv_preset = "p5"
        cmd += ["-c:v", "hevc_nvenc", "-preset", nv_preset,
                # tune hq 关掉 NVENC 默认的速度优先启发式；双 AQ 把码率往暗部、
                # 渐变、文字边缘倾斜；lookahead 32 帧减少场景切换处的糊块。
                "-tune", "hq", "-spatial-aq", "1", "-temporal-aq", "0",
                "-aq-strength", "6",
                "-rc-lookahead", "32", "-b_ref_mode", "middle",
                "-tag:v", "hvc1"]
        if bitrate and bitrate > 0:
            # 关键：不能同时给 -cq。-cq 的语义是「质量模式，忽略码率」，实测
            # 给了 cq 后 -b:v 完全失效（目标 2.1M，实际跑 4.0M 顶到 maxrate）。
            # 只留 VBR 三件套，码率才真正被 b:v 主导；qmax 兜一个质量底线，
            # 避免简单段被压到 QP40 以上糊掉渐变。
            cmd += ["-rc", "vbr", "-b:v", f"{int(bitrate)}k",
                    "-maxrate", f"{int(bitrate) * 2}k",
                    "-bufsize", f"{int(bitrate) * 3}k",
                    "-qmax", "34"]
        else:
            cmd += ["-rc", "vbr", "-cq", str(crf), "-b:v", "0"]
        if multipass:
            cmd += ["-multipass", "fullres"]
    else:
        cmd += ["-c:v", "libx264", "-preset", preset or "medium",
                "-crf", str(crf), "-threads", "0",
                "-profile:v", "high",
                "-x264-params", "aq-mode=3:aq-strength=1.0:deblock=-1,-1:psy-rd=1.0,0.15"]
    pix_fmt = "p010le" if (ten_bit and encoder in ("nvenc", "hevc_nvenc")) else "yuv420p"
    if ten_bit and encoder in ("nvenc", "hevc_nvenc"):
        cmd += ["-profile:v", "main10"]
    cmd += [
        "-pix_fmt", pix_fmt,
        "-map", "0:v:0", "-map", "0:a?",
        "-c:a", "copy",
        str(out),
    ]
    return run_encode(cmd, ass.parent, int(round(duration * fps)))


def encode_preview(ffmpeg: Path, ass: Path, out: Path, width: int, height: int,
                   seconds: float, fps: int) -> tuple[float, str]:
    # 黑底 H.264，纯给普通播放器/聊天窗口快速看运动，不是透明母版。
    cmd = [
        str(ffmpeg), "-y",
        "-f", "lavfi",
        "-i", f"color=c=black:s={width}x{height}:d={seconds:g}:r={fps}",
        "-vf", f"ass={ass.name}",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-pix_fmt", "yuv420p",
        "-an",
        str(out),
    ]
    return run_encode(cmd, ass.parent, int(round(seconds * fps)))


def concat_copy(ffmpeg: Path, parts: list[Path], out: Path, workdir: Path,
                hevc_alpha: bool = False, fps: int = 0) -> tuple[float, str]:
    """无损拼接同一编码参数的片段。

    HEVC alpha 不能走 concat demuxer -c copy：MOV 重新封装时会把 alpha 辅助层丢掉，
    实测拼完 alpha=(0,0)（连文字都没了）。改成先逐段转 AnnexB 裸流、按字节拼接，
    再整体重封装为 MOV，这样 alpha 层能保留（已验证多段拼接 alpha=(0,255)）。

    裸流没有时间戳，重封装时必须用 ``-r`` 显式给帧率，否则尾帧会因 PTS 四舍五入
    撞在一起被丢掉（实测 60s/6 段：不给 -r 少 5 帧，给了少 2 帧）。
    """
    if not hevc_alpha:
        listfile = workdir / "concat_list.txt"
        lines = []
        for p in parts:
            safe = str(p).replace("'", "'\\''")
            lines.append(f"file '{safe}'")
        listfile.write_text("\n".join(lines) + "\n", encoding="utf-8")
        cmd = [
            str(ffmpeg), "-y", "-v", "warning",
            "-f", "concat", "-safe", "0",
            "-i", str(listfile),
            "-c", "copy",
            "-movflags", "+faststart",
            str(out),
        ]
        return run(cmd)

    raws: list[Path] = []
    try:
        for i, p in enumerate(parts):
            raw = workdir / f"_concat_{i:02d}.hevc"
            run([str(ffmpeg), "-y", "-v", "error", "-i", str(p),
                 "-c:v", "copy", "-f", "hevc", str(raw)])
            raws.append(raw)
        joined = workdir / "_concat_all.hevc"
        with joined.open("wb") as fh:
            for raw in raws:
                with raw.open("rb") as src:
                    shutil.copyfileobj(src, fh, 8 * 1024 * 1024)
        cmd = [
            str(ffmpeg), "-y", "-v", "error",
            "-f", "hevc",
        ]
        if fps:
            cmd += ["-r", str(int(fps))]
        cmd += [
            "-i", str(joined),
            "-c:v", "copy",
            "-tag:v", "hvc1",
            "-movflags", "+faststart",
            "-an",
            str(out),
        ]
        result = run(cmd)
    finally:
        for raw in raws:
            raw.unlink(missing_ok=True)
        (workdir / "_concat_all.hevc").unlink(missing_ok=True)
    return result


def add_render(stats: dict, key: str, path: Path, elapsed: float, info: dict,
               duration: float, fps: int, target_gb: float,
               alpha: dict | None = None) -> None:
    size = path.stat().st_size
    projected = size * (FIVE_HOURS / duration) if duration else None
    entry = {
        "path": str(path),
        "bytes": size,
        "mb": round(size / 1024 / 1024, 2),
        "elapsed_s": round(elapsed, 2),
        "encode_fps": round(int(round(duration * fps)) / elapsed, 2) if elapsed else None,
        "projected_5h_mb": round(projected / 1024 / 1024, 2) if projected else None,
        "target_size_gb": target_gb or None,
        **info,
    }
    if alpha:
        entry.update(alpha)
    stats.setdefault("render", {})[key] = entry


def check_budget(path: Path, duration: float, target_gb: float, allow: bool,
                 label: str) -> None:
    if target_gb <= 0:
        return
    projected = path.stat().st_size * (FIVE_HOURS / duration)
    if projected > target_gb * 1024 ** 3 and not allow:
        raise SystemExit(
            f"{label} 按 5h 折算 {projected / 1024 ** 3:.2f} GB，超过 "
            f"{target_gb:g} GB；提高 --crf 或加 --allow-over-budget"
        )


def do_concat(ffmpeg: Path, ffprobe: Path, args) -> int:
    """只拼接：把分段按字节拼成成片（HEVC alpha 走裸流拼接），并出 stats。

    给 job runner 复用——拼接逻辑只此一份，避免第二处实现把 alpha 拼丢。
    """
    parts = [Path(p) for p in (args.concat_parts or "").split(";") if p.strip()]
    if not parts:
        raise SystemExit("--concat-only 需要 --concat-parts（分号分隔）")
    missing = [str(p) for p in parts if not p.is_file() or p.stat().st_size == 0]
    if missing:
        raise SystemExit("分段缺失或为空：%s" % missing[:3])
    if not args.concat_out:
        raise SystemExit("--concat-only 需要 --concat-out")
    fmt = args.format
    out = Path(args.concat_out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    workdir = Path(args.segments_dir).resolve() if args.segments_dir else out.parent
    workdir.mkdir(parents=True, exist_ok=True)

    print(f"concat      : {len(parts)} parts -> {out.name}", flush=True)
    elapsed, _ = concat_copy(ffmpeg, parts, out, workdir,
                             hevc_alpha=(fmt == "hevc"), fps=args.fps)
    info = probe(ffprobe, out)
    alpha = {} if args.skip_verify_alpha else verify_alpha(
        ffmpeg, out, vp9=fmt in ("vp9", "webm"))
    size = out.stat().st_size
    stats = {
        "format": fmt,
        "duration": args.duration,
        "fps": args.fps,
        "parts": [str(p) for p in parts],
        "concat_elapsed_s": round(elapsed, 2),
        "render": {fmt: {
            "path": str(out), "bytes": size,
            "mb": round(size / 1024 / 1024, 2),
            "elapsed_s": round(elapsed, 2),
            "projected_5h_mb": (round(size * (FIVE_HOURS / args.duration) / 1024 / 1024, 2)
                                if args.duration else None),
            **info, **alpha,
        }},
    }
    stats_path = out.with_name(out.stem + ".stats.json")
    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2),
                          encoding="utf-8")
    print(json.dumps({"type": "result", "path": str(out),
                      "mb": round(size / 1024 / 1024, 2),
                      "alpha_extrema": alpha.get("alpha_extrema"),
                      "duration": info.get("duration"),
                      "stats": str(stats_path)}, ensure_ascii=False), flush=True)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="YouTube live_chat -> 指定时长/帧率弹幕视频")
    ap.add_argument("input", nargs="?", default=str(HERE / "G85iV1m7APo.live_chat.normalized.jsonl"))
    ap.add_argument("--outdir", default=str(HERE))
    ap.add_argument("--duration", type=float, default=300.0, help="测试时长（秒），默认 300")
    ap.add_argument("--fps", type=int, default=60, help="输出帧率，默认 60")
    ap.add_argument("--start", default="auto", help="起始秒；默认 auto=全片最密集窗口")
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--tag", default="", help="输出文件标签，默认自动按时长/帧率")
    ap.add_argument("--format", choices=["hevc", "vp9", "webm", "prores", "mov", "both", "burn", "preview", "none"],
                    default="hevc", help="默认 hevc；webm/vp9=VP9 alpha；prores/mov=ProRes 4444")
    ap.add_argument("--crf", type=int, default=None, help="默认 hevc=28, vp9=40")
    ap.add_argument("--preset", default="medium", help="x265/libx264 preset，默认 medium")
    ap.add_argument("--cpu-used", type=int, default=5, help="VP9 cpu-used，越大越快")
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--workers", type=int, default=1,
                    help="并行分段进程数；>1 时自动分段编码并无损拼接（默认 1）")
    ap.add_argument("--target-size-gb", type=float, default=0.0, help="5h 折算体积上限；0=不检查")
    ap.add_argument("--allow-over-budget", action="store_true", help="允许超过 target-size-gb")
    ap.add_argument("--preview-seconds", type=float, default=10.0, help="黑底预览时长；0=不出")
    ap.add_argument("--preview-width", type=int, default=1280)
    ap.add_argument("--preview-height", type=int, default=720)
    ap.add_argument("--with-author", action="store_true", help="显示作者名（灰色前缀）")
    ap.add_argument("--source-video", default=None, help="burn 路径的源视频")
    ap.add_argument("--burn-encoder", default="libx264",
                    choices=("libx264", "nvenc", "hevc_nvenc"),
                    help="burn 路径的视频编码器；nvenc=独显编码（无 alpha）")
    ap.add_argument("--burn-bitrate", type=int, default=0,
                    help="burn 目标视频码率(kbps)；0=纯 CQ 自由码率，>0 走 VBR 目标码率")
    ap.add_argument("--burn-multipass", action="store_true",
                    help="NVENC fullres 预分析，码率分配更准（速度 -20%%）")
    ap.add_argument("--burn-10bit", dest="burn_10bit", action="store_true",
                    help="HEVC Main10（p010le）输出，带间过渡更干净")
    ap.add_argument("--stats-suffix", default="", help="统计文件后缀，避免 dry-run 覆盖正式统计")
    ap.add_argument("--skip-verify-alpha", action="store_true", help="跳过抽帧 alpha 检查")
    ap.add_argument("--dry-run", action="store_true", help="只生成 ASS/统计，不编码视频")
    ap.add_argument("--segments-dir", default=None,
                    help="分段产物与拼接临时目录（默认 outdir）")
    ap.add_argument("--progress", choices=("none", "json"), default="none",
                    help="json=每 30 帧打一行结构化进度（供 job runner 解析）")
    ap.add_argument("--seg-index", type=int, default=-1, help="分段号，仅透传进进度行")
    ap.add_argument("--concat-only", action="store_true",
                    help="只拼接已有分段（裸流字节拼接，保 alpha）")
    ap.add_argument("--concat-parts", default="", help="分号分隔的分段文件列表")
    ap.add_argument("--concat-out", default="", help="拼接后的成片路径")
    ap.add_argument("--ffmpeg", default=None)
    ap.add_argument("--ffprobe", default=None)
    args = ap.parse_args()

    PROGRESS["enabled"] = args.progress == "json"
    PROGRESS["seg"] = args.seg_index

    ffmpeg = find_tool("ffmpeg", args.ffmpeg)
    ffprobe = find_tool("ffprobe", args.ffprobe)

    if args.concat_only:
        return do_concat(ffmpeg, ffprobe, args)

    input_path = Path(args.input).resolve()
    if not input_path.is_file():
        raise SystemExit(f"输入不存在: {input_path}")
    outdir = Path(args.outdir).resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    parts_dir = Path(args.segments_dir).resolve() if args.segments_dir else outdir
    parts_dir.mkdir(parents=True, exist_ok=True)

    all_items = core.load_items(str(input_path), 0.0, None)
    if not all_items:
        raise SystemExit("没有 chat/superchat 条目")

    if str(args.start).lower() == "auto":
        start, peak_count = busiest_window(all_items, args.duration)
        start_source = "auto-peak"
    else:
        start = float(args.start)
        peak_count = sum(1 for t, _ in all_items if start <= t < start + args.duration)
        start_source = "manual"

    end = start + args.duration
    items = [(t - start, r) for t, r in all_items if start <= t < end]
    tag = args.tag or f"{int(args.duration)}s{args.fps}fps"
    stem = input_path.stem

    if args.dry_run and not args.stats_suffix:
        args.stats_suffix = ".dryrun"
    stats_path = outdir / f"{stem}.{tag}.stats{args.stats_suffix}.json"
    ass_path = outdir / f"{stem}.{tag}.ass"
    hevc_path = outdir / f"{stem}.{tag}.alpha.hevc.mov"
    webm_path = outdir / f"{stem}.{tag}.alpha.webm"
    mov_path = outdir / f"{stem}.{tag}.alpha.mov"
    burn_path = outdir / f"{stem}.{tag}.burn.mp4"
    preview_seconds = min(args.preview_seconds, args.duration) if args.preview_seconds > 0 else 0.0
    preview_path = (outdir / f"{stem}.{tag}.preview{int(preview_seconds)}s.mp4"
                    if preview_seconds > 0 else None)

    print(f"input       : {input_path}")
    print(f"window      : {format_seconds(start)} - {format_seconds(end)} "
          f"({args.duration:g}s, {start_source}, {peak_count} events)")
    print(f"fps/size    : {args.fps} fps, {args.width}x{args.height}")

    stats = core.build_ass(
        items,
        str(ass_path),
        0.0,
        args.duration,
        f"danmaku {args.duration:g}s test @ {args.fps}fps",
        no_author=not args.with_author,
        single_color=not args.with_author,
    )
    stats = dict(stats)
    stats.update({
        "window_start": round(start, 3),
        "window_end": round(end, 3),
        "window_source": start_source,
        "peak_count": peak_count,
        "duration": args.duration,
        "fps": args.fps,
        "width": args.width,
        "height": args.height,
        "ass_bytes": ass_path.stat().st_size,
        "font": "Pillow" if core.Measurer().font is not None else "fallback",
        "ass": str(ass_path),
        "target_size_gb": args.target_size_gb or None,
    })
    print(f"ASS         : {ass_path} ({stats['ass_bytes']} bytes)")
    print(f"events      : {stats.get('events', 0)} "
          f"(scroll={stats.get('danmaku', 0)}, superchat={stats.get('superchat', 0)}, "
          f"skip_delay={stats.get('skip_delay', 0)}, skip_empty={stats.get('skip_empty', 0)})")

    if args.dry_run:
        stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"dry-run     : {stats_path}")
        return 0

    crf = args.crf
    if crf is None:
        crf = 40 if args.format in ("vp9", "webm") else 28

    # 并行分段：libass 渲染基本单线程，多进程能把 24 核吃满，比单进程 x265 快数倍。
    if args.workers > 1 and args.format in ("hevc", "vp9", "webm", "prores", "mov"):
        workers = max(2, min(args.workers, 12))
        chunk = args.duration / workers
        ext = {"hevc": "alpha.hevc.mov", "prores": "alpha.mov", "mov": "alpha.mov",
               "vp9": "alpha.webm", "webm": "alpha.webm"}[args.format]
        final_path = outdir / f"{stem}.{tag}.{ext}"
        part_paths: list[Path] = []
        procs = []
        print(f"parallel    : {workers} workers x {chunk:.0f}s", flush=True)
        total_cores = os.cpu_count() or 8
        child_threads = 0 if args.threads <= 0 else max(2, min(args.threads, total_cores // workers))
        print(f"threads     : {child_threads} per worker", flush=True)
        for i in range(workers):
            seg_start = start + i * chunk
            seg_dur = min(chunk, end - seg_start)
            if seg_dur <= 1.0:
                continue
            seg_tag = f"{tag}.seg{i:02d}"
            seg_out = parts_dir / f"{stem}.{seg_tag}.{ext}"
            part_paths.append(seg_out)
            cmd = [
                sys.executable, str(Path(__file__).resolve()),
                str(input_path), "--outdir", str(parts_dir),
                "--duration", f"{seg_dur:.3f}",
                "--start", f"{seg_start:.3f}",
                "--fps", str(args.fps),
                "--width", str(args.width), "--height", str(args.height),
                "--tag", seg_tag,
                "--format", args.format,
                "--crf", str(crf),
                "--preset", args.preset,
                "--cpu-used", str(args.cpu_used),
                "--threads", str(child_threads),
                "--preview-seconds", "0",
                "--workers", "1",
                "--progress", "none",
                "--skip-verify-alpha",
                "--stats-suffix", f".seg{i:02d}",
            ]
            procs.append(subprocess.Popen(
                cmd, cwd=str(parts_dir),
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace",
            ))
        failed = []
        for i, p in enumerate(procs):
            out, _ = p.communicate()
            if p.returncode != 0:
                failed.append((i, "\n".join((out or "").splitlines()[-12:])))
        if failed:
            for i, tail in failed:
                print(f"segment {i} failed:\n{tail}")
            raise SystemExit("并行分段编码失败")

        missing = [p for p in part_paths if not p.is_file() or p.stat().st_size == 0]
        if missing:
            raise SystemExit(f"分段文件缺失: {missing[:3]}")

        print("concat      : segments -> final ...", flush=True)
        elapsed, _ = concat_copy(ffmpeg, part_paths, final_path, parts_dir,
                                 hevc_alpha=args.format == "hevc", fps=args.fps)
        info = probe(ffprobe, final_path)
        alpha = {} if args.skip_verify_alpha else verify_alpha(
            ffmpeg, final_path, vp9=args.format in ("vp9", "webm"))
        add_render(stats, args.format if args.format != "webm" else "webm", final_path,
                   elapsed, info, args.duration, args.fps, args.target_size_gb, alpha)
        check_budget(final_path, args.duration, args.target_size_gb,
                     args.allow_over_budget, args.format.upper())
        stats["segments"] = {
            "count": len(part_paths),
            "seconds_each": round(chunk, 2),
            "files": [str(p) for p in part_paths],
            "concat_elapsed_s": round(elapsed, 2),
        }
        print(f"final       : {final_path} ({final_path.stat().st_size / 1024 / 1024:.1f} MB, "
              f"alpha={alpha.get('alpha_extrema')}, "
              f"size={info.get('size')}, duration={info.get('duration')})")
        stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"stats       : {stats_path}")
        return 0

    if args.format in ("hevc",):
        print(f"encode      : HEVC alpha CRF{crf} ...", flush=True)
        elapsed, _ = encode_alpha_hevc(
            ffmpeg, ass_path, hevc_path, args.width, args.height,
            args.duration, args.fps, crf, args.preset, args.threads,
        )
        info = probe(ffprobe, hevc_path)
        alpha = {} if args.skip_verify_alpha else verify_alpha(ffmpeg, hevc_path, vp9=False)
        add_render(stats, "hevc", hevc_path, elapsed, info, args.duration,
                   args.fps, args.target_size_gb, alpha)
        check_budget(hevc_path, args.duration, args.target_size_gb,
                     args.allow_over_budget, "HEVC")
        print(f"hevc        : {hevc_path} ({hevc_path.stat().st_size / 1024 / 1024:.1f} MB, "
              f"{elapsed:.1f}s, alpha={alpha.get('alpha_extrema')})")

    if args.format in ("vp9", "webm", "both"):
        print(f"encode      : VP9 alpha CRF{crf} ...", flush=True)
        elapsed, _ = encode_alpha_webm(
            ffmpeg, ass_path, webm_path, args.width, args.height,
            args.duration, args.fps, crf, args.cpu_used, args.threads,
        )
        info = probe(ffprobe, webm_path)
        alpha = {} if args.skip_verify_alpha else verify_alpha(ffmpeg, webm_path, vp9=True)
        add_render(stats, "webm", webm_path, elapsed, info, args.duration,
                   args.fps, args.target_size_gb, alpha)
        check_budget(webm_path, args.duration, args.target_size_gb,
                     args.allow_over_budget, "VP9")
        print(f"webm        : {webm_path} ({webm_path.stat().st_size / 1024 / 1024:.1f} MB, "
              f"{elapsed:.1f}s, alpha_mode={info.get('alpha_mode')}, alpha={alpha.get('alpha_extrema')})")

    if args.format in ("prores", "mov", "both"):
        print("encode      : ProRes 4444 alpha ...", flush=True)
        elapsed, _ = encode_alpha_mov(
            ffmpeg, ass_path, mov_path, args.width, args.height,
            args.duration, args.fps,
        )
        info = probe(ffprobe, mov_path)
        alpha = {} if args.skip_verify_alpha else verify_alpha(ffmpeg, mov_path, vp9=False)
        add_render(stats, "mov", mov_path, elapsed, info, args.duration,
                   args.fps, args.target_size_gb, alpha)
        check_budget(mov_path, args.duration, args.target_size_gb,
                     args.allow_over_budget, "ProRes")
        print(f"mov         : {mov_path} ({mov_path.stat().st_size / 1024 / 1024:.1f} MB, "
              f"{elapsed:.1f}s, alpha={alpha.get('alpha_extrema')})")

    if args.format == "burn":
        if not args.source_video:
            raise SystemExit("--format burn 需要 --source-video")
        source = Path(args.source_video).resolve()
        if not source.is_file():
            raise SystemExit(f"源视频不存在: {source}")
        print(f"encode      : burn {args.burn_encoder} CRF{crf} ...", flush=True)
        elapsed, _ = encode_burn(ffmpeg, ass_path, source, burn_path,
                                 args.duration, crf, args.preset,
                                 args.burn_encoder, fps=args.fps,
                                 bitrate=args.burn_bitrate,
                                 multipass=args.burn_multipass,
                                 ten_bit=args.burn_10bit,
                                 seek=start)
        info = probe(ffprobe, burn_path)
        add_render(stats, "burn", burn_path, elapsed, info, args.duration,
                   args.fps, args.target_size_gb)
        check_budget(burn_path, args.duration, args.target_size_gb,
                     args.allow_over_budget, "burn")
        print(f"burn        : {burn_path} ({burn_path.stat().st_size / 1024 / 1024:.1f} MB, "
              f"{elapsed:.1f}s)")

    if preview_seconds > 0 and preview_path is not None and args.format != "none":
        print(f"encode      : preview H.264 {preview_seconds:g}s ...", flush=True)
        elapsed, _ = encode_preview(
            ffmpeg, ass_path, preview_path, args.preview_width, args.preview_height,
            preview_seconds, args.fps,
        )
        info = probe(ffprobe, preview_path)
        add_render(stats, "preview", preview_path, elapsed, info, preview_seconds,
                   args.fps, 0.0)
        print(f"preview     : {preview_path} ({preview_path.stat().st_size / 1024 / 1024:.1f} MB, "
              f"{elapsed:.1f}s)")

    stats_path.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"stats       : {stats_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
