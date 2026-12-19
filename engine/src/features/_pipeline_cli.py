# -*- coding: utf-8 -*-
# @version 4.24.0
"""pipeline-service CLI 壳：注册 ``agent_cli.py pipeline-service``（Round8 B-1）。

照 ``_library_cli.py`` / ``_editor_cli.py`` 薄壳模板：本模块 **不 import**
``_pipeline_daemon`` 的实现（避免在 agent_cli 启动阶段提前导入）；handler 内
延迟导入，daemon 长循环接管 stdin/stdout。
"""
from __future__ import annotations

import os
import sys

# 允许 `python src/features/_pipeline_cli.py` 直接作为服务进程启动。
_SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features._cli import common  # noqa: E402


def cmd_pipeline_service(args) -> int:
    from features._pipeline_daemon import main as daemon_main  # noqa: PLC0415
    argv = []
    dr = getattr(args, "data_root", "") or ""
    if dr:
        argv += ["--data-root", dr]
    sf = getattr(args, "state_file", "") or ""
    if sf:
        argv += ["--state-file", sf]
    if getattr(args, "fake_stages", False):
        argv.append("--fake-stages")
    if getattr(args, "allow_prod_state", False):
        argv.append("--allow-prod-state")
    log = getattr(args, "log", "") or ""
    if log:
        argv += ["--log", log]
    return daemon_main(argv)


def setup_pipeline_service(sub) -> None:
    s = sub.add_parser("pipeline-service", parents=[common],
                       help="流水线常驻 daemon：stdin/stdout JSON 行协议，"
                            "9 个 op（pipeline.start/status/addLink/retry/clear/"
                            "scan/setAuto/setWorkers/quit）")
    s.add_argument("--state-file", default="",
                   help="状态文件路径覆盖（默认与 Qt 同源 data/pipeline_state.json）")
    s.add_argument("--fake-stages", action="store_true",
                   help="本地假执行体替换 8 阶段（测试隔离；禁用于生产状态）")
    s.add_argument("--allow-prod-state", action="store_true",
                   help="豁免 fake-stages × 生产状态拒绝（产品不带）")
    s.add_argument("--log", default="", help="诊断日志路径")
    s.set_defaults(fn=cmd_pipeline_service)


# ============================================================
# pipeline-run：一次性跑完整流水线（无需 daemon、无需外部客户端）
# ============================================================
#: 阶段中文名（与 pipeline.STAGE_LABELS 同源，缺失时回落 key）
_STAGE_CN = {
    "download": "下载", "merge": "合并", "transcribe": "转录",
    "translate": "翻译", "calib1": "脚本校准", "calib2": "AI 二次校准",
    "publish": "发布素材", "package": "打包",
}


def cmd_pipeline_run(args) -> int:
    """清空历史 → 添加链接 → 驱动全部阶段 → 等完成，全程用程序自身的调度器。

    为什么需要这个子命令：``download`` 只做下载、``pipeline-service`` 是常驻
    daemon（要外部客户端发 JSON 才能动）。要「一条命令跑完整条链」且不写
    任何程序外脚本，只能由程序自己提供这个入口。

    与 daemon 的关系：两者都会写同一份 state，**不可并行**。本命令启动时用
    daemon 同款 ``_Lock`` 抢占单实例锁，占用中直接退出（码 2），提示先退应用。
    """
    import time

    from features._cli import _engine, _say

    # 行缓冲：重定向到文件/管道时 print 默认块缓冲（4~8KB），长跑任务会长时间
    # 看不到任何输出，无法判断是「慢」还是「卡住」。
    for _stream in (sys.stdout, sys.stderr):
        try:
            _stream.reconfigure(line_buffering=True)
        except Exception:  # noqa: BLE001
            pass

    engine = _engine()

    # 2026-12-09：任何日志输出都算推进。AI 校准等长阶段枚举长时间不变，
    # 但块提交 / Host 事件持续产生日志；只按枚举+下载进度判停滞会把
    # 健康的长校准在 3600s 误杀。
    progress_box = {"ts": time.time()}

    def say(msg):
        progress_box["ts"] = time.time()
        _say(args, msg)

    url = (args.url or "").strip()
    if not url.lower().startswith(("http://", "https://")):
        say("[错误] 请提供有效的 http(s) 视频链接")
        return 1

    # ---------- 1) 预检（只打印布尔/名称，绝不打印密钥） ----------
    say("[1/5] 预检运行环境 …")
    try:
        ytdlp = engine.ensure_ytdlp()
    except Exception as e:  # noqa: BLE001
        say("[错误] yt-dlp 不可用：%s" % e)
        return 1
    try:
        ffmpeg, _probe = engine.ensure_ffmpeg()
    except Exception as e:  # noqa: BLE001
        say("[错误] ffmpeg 不可用：%s" % e)
        return 1
    dest_root = engine.get_saved_download_dir()
    try:
        os.makedirs(dest_root, exist_ok=True)
    except OSError as e:
        say("[错误] 下载目录不可写：%s（%s）" % (dest_root, e))
        return 1

    try:
        from core.download.cookies import cookie_browser  # noqa: PLC0415
        browser = cookie_browser()
    except Exception:  # noqa: BLE001
        browser = "?"
    try:
        ai_on = bool(engine.ai_mod().is_enabled())
    except Exception:  # noqa: BLE001
        ai_on = False

    say("      yt-dlp  : %s" % os.path.basename(ytdlp or "?"))
    say("      ffmpeg  : %s" % os.path.basename(ffmpeg or "?"))
    say("      下载目录: %s" % dest_root)
    say("      Cookie  : 浏览器登录态 %s" % browser)
    say("      AI 校准 : %s" % ("已启用" if ai_on else "未启用（calib2 会被标记为跳过）"))

    if getattr(args, "dry_run", False):
        say("[完成] 预检通过（--dry-run，不执行）")
        return 0

    # ---------- 2) 单实例锁（与 daemon 同源，防止两边同时写 state） ----------
    from features._pipeline_daemon import LOCK_NAME, _Lock  # noqa: PLC0415

    lock = _Lock(os.path.join(engine.DATA_ROOT, LOCK_NAME),
                 lambda m: say("      " + str(m)))
    verdict = lock.acquire()
    if verdict == "conflict":
        say("[错误] 流水线正被另一个实例占用（桌面应用或另一个 CLI）。")
        say("       请先完全退出桌面应用，再重试本命令。")
        return 2
    say("[2/5] 已取得流水线独占锁（%s）" % verdict)

    pipe = None
    jid = ""
    code = 0
    try:
        from features.library import media_registry  # noqa: PLC0415
        from features.pipeline import pipeline as P  # noqa: PLC0415

        reg = media_registry.MediaRegistry(use_watcher=False)
        pipe = P.Pipeline(reg, state_path=(args.state_file or None), log=say)
        pipe.auto = True          # 只改内存；不写 config.json
        reg.add_listener(pipe.on_files_changed)
        reg.start()

        # ---------- 3) 清空历史 + 入队 ----------
        keep = bool(getattr(args, "keep_history", False))
        if not keep:
            now, deferred = pipe.clear_jobs()
            say("[3/5] 已清空历史任务 %d 个%s"
                % (now, "（%d 个执行中，跑完即移除）" % deferred if deferred else ""))
        else:
            say("[3/5] 保留历史任务（--keep-history）")

        # 2026-12-09：--keep-history 且同链接任务已完成下载 → 从失败阶段
        # 续跑（retry 只复活 failed/skipped 阶段）。不能走 add_link：它会
        # 重置已有任务的全部阶段，导致已下好的视频被重新下载。
        jid, message = "", ""
        if keep:
            import hashlib
            candidate = "link_" + hashlib.md5(url.encode("utf-8")).hexdigest()[:10]
            existing = pipe.jobs.get(candidate)
            if existing is not None and existing.state(P.STAGE_DOWNLOAD) == P.DONE:
                jid = candidate
                pipe.retry(jid)
                # 已有翻译产物立即写回视频文件夹（用户要求：校准前文件夹
                # 里必须能看到翻译）；后续阶段完成时还会各自刷新。
                P._write_back_deliver_srt(existing, P.Ctx(pipe, existing),
                                          reason="续跑写回")
                message = "从失败阶段续跑（已完成阶段保留）"
        if not jid:
            jid, message = pipe.add_link(url)
            if not jid:
                say("[错误] 添加任务失败：%s" % (message or "链接无效"))
                return 1
            if "已在队列" in (message or ""):
                # 兜底：历史任务未被清掉且卡在队列里 → retry 会撤销取消标志并重新评估
                pipe.retry(jid)
        say("      任务 %s：%s" % (jid, message))

        # ---------- 4) 驱动（等价 daemon 的 tick；evaluate 交给唯一 eval 线程） ----------
        say("[4/5] 开始执行（Ctrl+C 可中断）…")
        started = time.time()
        last_sig = None
        last_change = time.time()
        last_pct = -5
        last_pct_seen = -1.0
        stall_base = max(30, int(getattr(args, "stall_timeout", 300) or 300))
        total_limit = max(60, int(getattr(args, "timeout", 14400) or 14400))

        while True:
            pipe.manual_evaluate()
            jobs = {j.get("id"): j for j in pipe.job_list()}
            jd = jobs.get(jid)
            if jd is None:
                say("[错误] 任务已从流水线消失（可能被清空或移除）")
                code = 1
                break

            chain = list(jd.get("chain") or [])
            stages = jd.get("stages") or {}
            states = [(k, (stages.get(k) or {}).get("state") or "") for k in chain]
            sig = tuple(states)
            if sig != last_sig:
                last_sig = sig
                last_change = time.time()
                say("      [阶段] " + "  ".join(
                    "%s=%s" % (_STAGE_CN.get(k, k), v) for k, v in states))

            # 下载进度也算「有进展」：整个下载阶段只有 progress 在动，阶段枚举要等
            # 下载彻底结束才变。只看枚举会把正常下载误判成卡死（实测 300s 误杀）。
            try:
                pct_now = float(jd.get("progress") or 0.0)
            except (TypeError, ValueError):
                pct_now = 0.0
            if abs(pct_now - last_pct_seen) >= 0.5:
                last_pct_seen = pct_now
                last_change = time.time()

            pct = int(round(pct_now))
            if abs(pct - last_pct) >= 2:
                last_pct = pct
                if 0 < pct < 100:
                    say("      [下载] %d%%" % pct)

            bad = [(k, (stages.get(k) or {}).get("error") or "") for k, v in states
                   if v == "failed"]
            if bad:
                say("[失败] " + "；".join(
                    "%s: %s" % (_STAGE_CN.get(k, k), str(e)[:160]) for k, e in bad))
                code = 1
                break

            stopped = [(k, (stages.get(k) or {}).get("error") or "") for k, v in states
                       if v == "cancelled"]
            if stopped:
                say("[取消] 任务已被取消：%s（退出码 5）" % "；".join(
                    "%s: %s" % (_STAGE_CN.get(k, k), str(e)[:160]) for k, e in stopped))
                code = 5
                break

            if states and all(v in ("done", "skipped") for _k, v in states):
                skipped = [k for k, v in states if v == "skipped"]
                say("[完成] 全阶段结束" + (
                    "；跳过：%s" % "、".join(_STAGE_CN.get(k, k) for k in skipped)
                    if skipped else ""))
                code = 4 if skipped else 0
                break

            now = time.time()
            if now - started > total_limit:
                say("[超时] 已超过总时长 %d 秒，停止等待" % total_limit)
                code = 3
                break
            # 停滞阈值按阶段区分：只有下载阶段有实时进度（frag N/M）可依；
            # 转录/翻译/AI 校准都是「一个长步骤跑完才变状态」，用同一个短阈值
            # 会把正常工作误判成卡死（实测转录刚开始 300s 就被杀掉）。
            running_key = next((k for k, v in states if v == "running"), "")
            stall_limit = stall_base if running_key == "download" else max(stall_base, 3600)
            if now - max(last_change, progress_box["ts"]) > stall_limit:
                say("[停滞] %s 阶段 %d 秒无任何推进，判定卡住"
                    % (_STAGE_CN.get(running_key, running_key or "等待"), stall_limit))
                code = 1
                break
            time.sleep(1.0)

    except KeyboardInterrupt:
        say("[中断] 收到 Ctrl+C，正在停止任务 …")
        try:
            if pipe is not None and jid:
                pipe.cancel(jid)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(1.0)
        code = 130
    finally:
        try:
            if pipe is not None:
                pipe.close()       # 内部强制 _save()，桌面应用重启后可看到终态
        except Exception:  # noqa: BLE001
            pass
        try:
            lock.release()
        except Exception:  # noqa: BLE001
            pass

    # ---------- 5) 终态报告 ----------
    if pipe is not None and jid:
        try:
            jd = next((j for j in pipe.job_list() if j.get("id") == jid), None) or {}
            say("[5/5] 任务状态：%s" % (jd.get("status") or "?"))
            video = str(jd.get("video") or "")
            if video and os.path.isfile(video):
                say("      成品：%s（%.1f MB）"
                    % (video, os.path.getsize(video) / 1048576.0))
            folder = str(jd.get("dir") or "")
            if folder and os.path.isdir(folder):
                say("      目录：%s" % folder)
                for name in sorted(os.listdir(folder)):
                    say("        - %s" % name)
        except Exception:  # noqa: BLE001
            pass
    return code


def setup_pipeline_run(sub) -> None:
    s = sub.add_parser("pipeline-run", parents=[common],
                       help="一次性跑完整流水线（下载→转录→翻译→校准→打包，无需 daemon）")
    s.add_argument("url", help="视频链接（YouTube/B站等 yt-dlp 支持的站点）")
    s.add_argument("--state-file", default="",
                   help="状态文件路径覆盖（默认与桌面应用同源 data/pipeline_state.json）")
    s.add_argument("--timeout", type=int, default=14400,
                   help="总超时秒数（默认 14400 = 4 小时，全阶段含 AI 校准）")
    s.add_argument("--stall-timeout", type=int, default=300,
                   help="停滞判定秒数基准（下载阶段生效；其它阶段自动放宽到 ≥3600）")
    s.add_argument("--keep-history", action="store_true",
                   help="保留历史任务（默认先清空过往任务进度）")
    s.add_argument("--dry-run", action="store_true",
                   help="只做环境预检，不执行")
    s.set_defaults(fn=cmd_pipeline_run)


__all__ = ["cmd_pipeline_service", "setup_pipeline_service",
           "cmd_pipeline_run", "setup_pipeline_run"]


if __name__ == "__main__":
    raise SystemExit(cmd_pipeline_service(None))
