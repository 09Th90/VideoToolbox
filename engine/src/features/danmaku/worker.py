# -*- coding: utf-8 -*-
# @version 4.24.0
"""任务执行器：一个 job 一个进程（CLI 提交后立刻返回，本进程在后台跑）。

流程：调度决策 → 并发跑未完成分段（帧对齐）→ 体积预算回退 → 裸流拼接 →
alpha 抽检 → 落 outputs 与终态。进程被强杀也能靠 job.json + 段 done 标记续跑。

用法（由 service.submit 内部拉起，不给人手敲）：
    python features/danmaku/worker.py --job dm-20261214-181530-1a2b
"""
from __future__ import annotations

import argparse
import os
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[1]
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from features.danmaku import budget, jobs, runner, scheduler  # noqa: E402

# 低于这个时长就不拿 [0,255] 硬判 alpha：短片段里弹幕可能整段都没入场。
ALPHA_CHECK_MIN_S = 60


# ------------------------------------------------------------------ 命令拼装
def segment_cmd(job: dict, seg: dict, planned: dict) -> list:
    """一段 renderer 命令行。每段单进程（--workers 1），并行交给本模块的池。"""
    resolved = job["resolved"]
    fmt = resolved.get("format") or "hevc"
    start = float(resolved.get("start_s") or 0) + float(seg["start_s"])
    cmd = [
        runner.PY, str(runner.RENDERER), str(resolved["input"]),
        "--outdir", str(resolved["segments_dir"]),
        "--duration", "%.6f" % float(seg["duration_s"]),
        "--start", "%.6f" % start,
        "--fps", str(resolved.get("fps") or 60),
        "--width", str(resolved.get("width") or 1920),
        "--height", str(resolved.get("height") or 1080),
        "--format", fmt,
        "--workers", "1",
        "--crf", str(job.get("crf") or 28),
        "--preset", str(resolved.get("preset") or "ultrafast"),
        "--threads", str(planned.get("threads") or 0),
        "--tag", "seg%02d" % int(seg["i"]),
        "--preview-seconds", "0",
        "--skip-verify-alpha",
        "--stats-suffix", ".seg%02d" % int(seg["i"]),
        "--progress", "json",
        "--seg-index", str(int(seg["i"])),
        "--segments-dir", str(resolved["segments_dir"]),
    ]
    if resolved.get("ffmpeg"):
        cmd += ["--ffmpeg", str(resolved["ffmpeg"])]
    if resolved.get("ffprobe"):
        cmd += ["--ffprobe", str(resolved["ffprobe"])]
    if fmt == "burn":
        # scheduler 已经把 auto 解析成具体编码器（hevc_nvenc / libx264），
        # renderer 的 --burn-encoder 只认枚举值，auto 必须在这里换掉。
        burn_enc = str(resolved.get("burn_encoder") or "auto")
        if burn_enc == "auto":
            burn_enc = str(planned.get("encoder") or "hevc_nvenc")
        cmd += ["--source-video", str(resolved["source_video"] or ""),
                "--burn-encoder", burn_enc]
        if int(resolved.get("burn_bitrate") or 0) > 0:
            cmd += ["--burn-bitrate", str(int(resolved["burn_bitrate"]))]
        if resolved.get("burn_multipass"):
            cmd += ["--burn-multipass"]
        if resolved.get("burn_10bit"):
            cmd += ["--burn-10bit"]
    return cmd


def final_path(job: dict) -> Path:
    resolved = job["resolved"]
    fmt = resolved.get("format") or "hevc"
    ext = {"hevc": "alpha.hevc.mov", "vp9": "alpha.webm", "webm": "alpha.webm",
           "prores": "alpha.mov", "mov": "alpha.mov", "burn": "burn.mp4"}[fmt]
    tag = resolved.get("tag") or "%ds%dfps" % (int(resolved["duration"]),
                                               int(resolved.get("fps") or 60))
    stem = Path(resolved["input"]).stem
    return Path(resolved["outdir"]) / ("%s.%s.%s" % (stem, tag, ext))


# ------------------------------------------------------------------ 主流程
def execute(job: dict) -> dict:
    resolved = job["resolved"]
    spec = job["spec"]

    planned = scheduler.plan(
        workers=resolved.get("workers"),
        format_name=resolved.get("format") or "hevc",
        burn_encoder=resolved.get("burn_encoder") or "auto",
        affinity=bool(spec.get("affinity")) and not bool(spec.get("no_affinity")),
        nice=str(spec.get("nice") or "below"),
        low_cpu=bool(spec.get("low_cpu")),
    )
    job["plan"] = planned
    jobs.save(job)
    jobs.clear_unfinished(job)
    jobs.log_line(job, "plan: " + scheduler.describe(planned))
    jobs.log_line(job, "resolved: %s" % resolved)

    mode = "单遍" if (resolved.get("format") == "burn"
                     or len(job["segments"]) == 1) else "分段并发"
    total_seconds = max(1.0, float(resolved.get("duration") or 1))

    def should_stop(candidate: dict) -> bool:
        """预算注定超标就提前收尾：至少跑完 10%（且 ≥30s）才下判断，避开噪声。"""
        if budget.finished_seconds(candidate) < max(30.0, total_seconds * 0.10):
            return False
        return bool(budget.evaluate(candidate).get("can_escalate"))

    while True:
        pending = [s for s in job["segments"] if not s.get("done")]
        jobs.log_line(job, "render: %s，待跑 %d/%d 段，crf=%s"
                      % (mode, len(pending), len(job["segments"]), job.get("crf")))
        if pending:
            try:
                runner.run_segments(
                    job, pending, planned,
                    cmd_for=lambda seg: segment_cmd(job, seg, planned),
                    cancel_check=lambda: jobs.cancel_requested(job["id"]),
                    budget_check=should_stop,
                )
            except runner.BudgetEscalated as exc:
                jobs.log_line(job, "budget: %s" % exc)
        decision = budget.evaluate(job)
        jobs.log_line(job, "budget: %s" % decision)
        if not decision.get("can_escalate"):
            break
        moved = budget.escalate(job)
        jobs.log_line(job, "budget: 超预算 → crf %s→%s（第 %d 次重跑）"
                      % (moved["from_crf"], moved["to_crf"], moved["attempt"]))

    job["stage"] = "concat"
    jobs.save(job)
    parts = sorted((s for s in job["segments"] if s.get("done")),
                   key=lambda s: s["i"])
    if not parts:
        raise runner.RenderError("没有可拼接的分段")
    out = final_path(job)
    out.parent.mkdir(parents=True, exist_ok=True)
    payload = runner.concat(job, [s.get("file") for s in parts], out)

    job["stage"] = "verify"
    jobs.save(job)
    path = Path(payload.get("path") or out)
    check = budget.final_check(path, spec.get("target_size_gb") or 0,
                               float(resolved.get("duration") or 0))
    alpha = payload.get("alpha_extrema")
    outputs = [{
        "key": resolved.get("format") or "hevc",
        "path": str(path),
        "mb": payload.get("mb") or round(path.stat().st_size / 1024 / 1024, 2),
        "seconds": round(float(resolved.get("duration") or 0), 1),
        "projected_5h_gb": check["projected_5h_gb"],
        "target_gb": check["target_gb"],
        "alpha_extrema": alpha,
        "crf": job.get("crf"),
        "budget_attempts": job.get("budget_attempts") or 0,
        "stats": payload.get("stats") or "",
    }]

    if alpha and alpha != [0, 255] and (resolved.get("format") or "hevc") == "hevc":
        # 片段太短时「弹幕还没入场」是正常画面（实测 5 s/段 抽出来是 [0,1]），
        # 拿 [0,255] 硬判会把调试用的小任务判死，这里按时长放宽。
        if float(resolved.get("duration") or 0) >= ALPHA_CHECK_MIN_S:
            jobs.mark_failed(job, "alpha 抽检异常：%s（应为 [0,255]）" % alpha)
            job["outputs"] = outputs
            jobs.save(job, index=True)
            return {"ok": False, "error": job["error"], "outputs": outputs}
        jobs.log_line(job, "alpha 抽检跳过：片段 %.0fs < %ds，实测 %s"
                      % (float(resolved.get("duration") or 0), ALPHA_CHECK_MIN_S, alpha))

    if not check["ok"]:
        job["outputs"] = outputs
        jobs.save(job, index=True)
        raise runner.RenderError(
            "超预算：按 5h 折算 %.2f GB > %.2f GB（已升 CRF %d 次）"
            % (check["projected_5h_gb"], float(spec.get("target_size_gb") or 0),
               job.get("budget_attempts") or 0))

    jobs.mark_done(job, outputs)
    jobs.log_line(job, "done: %s（%.1f MB, alpha=%s）"
                  % (path, outputs[0]["mb"], alpha))
    return {"ok": True, "job": job["id"], "outputs": outputs}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="弹幕任务执行器")
    parser.add_argument("--job", required=True, help="任务号")
    args = parser.parse_args(argv)

    try:
        job = jobs.load(args.job)
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if job.get("status") == "done":
        print("任务已完成，不重复执行：%s" % args.job, file=sys.stderr)
        return 0

    jobs.clear_cancel(args.job)
    job = jobs.mark_running(job, os.getpid())
    started = time.time()
    try:
        result = execute(job)
        return 0 if result.get("ok") else 1
    except runner.Cancelled:
        jobs.mark_canceled(job)
        jobs.log_line(job, "canceled: 用户取消（%.1fs）" % (time.time() - started))
        return 3
    except runner.RenderError as exc:
        jobs.mark_failed(job, str(exc))
        jobs.log_line(job, "failed: %s" % exc)
        return 1
    except Exception as exc:  # noqa: BLE001 —— 兜底：任何异常都要落终态
        detail = "".join(traceback.format_exception_only(type(exc), exc)).strip()
        jobs.mark_failed(job, detail)
        jobs.log_line(job, "failed: %s\n%s" % (detail, traceback.format_exc()))
        return 1


if __name__ == "__main__":
    sys.exit(main())