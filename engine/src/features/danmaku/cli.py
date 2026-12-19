# -*- coding: utf-8 -*-
# @version 4.25.0
"""danmaku 子命令参数壳。业务在 features._api.commands.danmaku。"""
from __future__ import annotations

from features._api import dispatch
from features._cli import _emit, _say, common

#: 任务化动作（submit/status/cancel/resume）走 --job，不碰渲染参数
_JOB_ACTIONS = ("status", "cancel", "resume")


def cmd_danmaku(args) -> int:
    action = args.action
    fmt = args.format
    if action == "burn":
        action, fmt = "render", "burn"

    duration = args.duration
    if duration is None:
        # 提交任务默认全片；同步 render 保持原来的 300s 试片习惯
        duration = 0.0 if action in ("submit", "export") else 300.0

    params = {
        "action": action,
        "job": args.job,
        "url": args.url,
        "input": args.input,
        "outdir": args.outdir,
        "proxy": args.proxy,
        "cookies_from_browser": args.cookies,
        "duration": duration,
        "start": args.start,
        "fps": args.fps,
        "width": args.width,
        "height": args.height,
        "format": fmt,
        "crf": args.crf,
        "preset": args.preset,
        "workers": args.workers,
        "nice": args.nice,
        "no_affinity": args.no_affinity,
        "affinity": args.affinity,
        "low_cpu": not args.fast,
        "tag": args.tag,
        "target_size_gb": args.target_size_gb,
        "allow_over_budget": args.allow_over_budget,
        "source_video": args.source_video,
        "burn_encoder": args.burn_encoder,
        "burn_bitrate": args.burn_bitrate,
        "burn_multipass": args.burn_multipass,
        "burn_10bit": args.burn_10bit,
        "preview_seconds": args.preview_seconds,
        "dry_run": args.dry_run,
        "seconds": args.seconds,
        "modes": args.modes,
        "limit": args.limit,
    }
    return _emit(args, dispatch("danmaku", params, log=lambda m: _say(args, m)))


def setup_danmaku(sub) -> None:
    s = sub.add_parser("danmaku", parents=[common],
                       help="YouTube 直播聊天 → 弹幕层（HEVC alpha）/ 烧录成片")
    s.add_argument("--action", required=True,
                   choices=("probe", "download", "normalize", "render", "burn",
                            "export", "submit", "status", "cancel", "resume", "bench"),
                   help="probe=体检；download=抓直播聊天；normalize=标准化；"
                        "submit=提交任务（后台跑，推荐）；status=查进度；"
                        "cancel=取消；resume=续跑；bench=300s 性能基线；"
                        "render=同步渲染；burn=直接烧进源视频；export=下载+标准化+渲染")
    s.add_argument("--job", default="", help="任务号（status/cancel/resume）")
    s.add_argument("--url", default="", help="视频/直播地址（download/export）")
    s.add_argument("--input", default="", help="标准化 JSONL 或 .live_chat.json")
    s.add_argument("--outdir", default="", help="输出目录（默认输入同目录）")
    s.add_argument("--proxy", default="", help="yt-dlp 代理，如 http://127.0.0.1:7890")
    s.add_argument("--cookies", default="", help="cookie 来源浏览器，如 edge/chrome")
    s.add_argument("--duration", type=float, default=None,
                   help="渲染时长（秒）；0=按 JSON 时长全片（submit 默认 0）")
    s.add_argument("--start", default="auto", help="起始秒；auto=最密集窗口")
    s.add_argument("--fps", type=int, default=60)
    s.add_argument("--width", type=int, default=1920)
    s.add_argument("--height", type=int, default=1080)
    s.add_argument("--format", default="hevc", choices=("hevc", "burn", "none"),
                   help="hevc=透明弹幕层(MOV)；burn=烧到源视频")
    s.add_argument("--crf", type=int, default=0)
    s.add_argument("--preset", default="", help="x265 preset，默认 ultrafast")
    s.add_argument("--workers", default="auto",
                   help="并行分段数；auto=按 CPU 拓扑自动（默认）")
    s.add_argument("--nice", default="below", choices=("idle", "below", "normal"),
                   help="进程优先级（默认 below，别抢前台）")
    s.add_argument("--affinity", dest="affinity", action="store_true",
                   help="强制开启 P/E 核亲和性绑定（默认关；绑核实测吞吐 -61%%，"
                        "只有想让出机器给前台时才用）")
    s.add_argument("--no-affinity", dest="no_affinity", action="store_true",
                   help="显式关闭亲和性（与默认一致，保留旧脚本兼容）")
    s.add_argument("--low-cpu", dest="low_cpu", action="store_true",
                   help="（兼容旧参数）低占用模式现为默认：限制 ffmpeg 线程，"
                        "整机 CPU 压到 60%% 以内。要跑满算力用 --fast")
    s.add_argument("--fast", dest="fast", action="store_true",
                   help="性能优先：不限制 ffmpeg 线程，吞吐约 216fps（300s 片 83s），"
                        "但整机 CPU 会到 90%%，适合挂机通宵渲全片")
    s.add_argument("--tag", default="", help="输出文件名标签")
    s.add_argument("--target-size-gb", dest="target_size_gb", type=float, default=0.0,
                   help="按 5h 折算的体积上限")
    s.add_argument("--allow-over-budget", dest="allow_over_budget", action="store_true",
                   help="允许超过 target-size-gb")
    s.add_argument("--source-video", dest="source_video", default="",
                   help="burn 模式的源视频")
    s.add_argument("--burn-encoder", dest="burn_encoder", default="auto",
                   choices=("auto", "libx264", "nvenc", "hevc_nvenc"),
                   help="burn 编码器；auto=有 NVENC 就用（无 alpha）")
    s.add_argument("--burn-bitrate", dest="burn_bitrate", type=int, default=0,
                   help="burn 目标视频码率(kbps)；0=纯 CQ 自由码率，>0 走 VBR 目标码率"
                        "（复杂段自动多拿码率）")
    s.add_argument("--burn-multipass", dest="burn_multipass", action="store_true",
                   help="NVENC fullres 预分析，码率分配更准，速度 -20%%")
    s.add_argument("--burn-10bit", dest="burn_10bit", action="store_true",
                   help="HEVC Main10（p010le）输出，暗部渐变更干净")
    s.add_argument("--preview-seconds", dest="preview_seconds", type=float, default=0.0)
    s.add_argument("--dry-run", dest="dry_run", action="store_true",
                   help="只生成 ASS/统计，不编码")
    s.add_argument("--seconds", type=float, default=300.0,
                   help="bench 用：固定段时长（秒），默认 300")
    s.add_argument("--modes", default="hevc,burn",
                   help="bench 用：逗号分隔的模式，hevc / burn / hevc1（单进程）")
    s.add_argument("--limit", type=int, default=10, help="status 不带 --job 时列几条")
    s.set_defaults(fn=cmd_danmaku)