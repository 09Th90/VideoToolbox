# -*- coding: utf-8 -*-
"""硬字幕烧录的编码配方（纯函数：只拼 argv，不执行、不读文件、无 Qt）。

为什么要单独抽出来
------------------
弹幕线的 ``features/danmaku/runtime/renderer.py::encode_burn`` 已经把「低码率、
清晰度尽量保留」这件事调过一轮（NVENC 的 ``-tune hq`` + 双 AQ + lookahead 32、
VBR 目标码率配 ``-qmax`` 质量底线、capped CRF、HEVC Main10）。但字幕编辑页
点「导出视频 → 硬字幕」走的是另一条链（``features/_api/commands/compose.py``），
那里原来写死 ``libx264 -crf 18 -preset fast``——crf 18 是 x264 的「视觉近似
无损」档，对已经压过的源再编一遍必然膨胀，1080p 实测普遍是源的 2~4 倍。

两条链本质上做的是同一件事（把字画进画面再逐帧重编码），参数就该同源。
所以把拼装逻辑收到这里，由 compose 直接调用；``encode_burn`` 的弹幕专用部分
（fps 补帧、``ass`` 滤镜、alpha、seek 分段）不搬过来，那边保持原样。

默认配方为什么选 H.264 而不是 HEVC/NVENC
----------------------------------------
导出物是给用户直接播放的 mp4。HEVC 在 Windows 上要装「HEVC 视频扩展」，否则
系统播放器与资源管理器缩略图都打不开；NVENC 还要求机器有对应独显。默认必须
选「谁的机器都能播」的那一档，所以默认 ``libx264``；``encoder`` 参数留给调用方，
想走独显/HEVC 时显式传 ``nvenc`` / ``hevc_nvenc`` / ``libx265``。
"""
from __future__ import annotations

#: 允许的编码器。``nvenc`` 与 ``hevc_nvenc`` 等价（都走 HEVC 硬编，
#: 与 renderer.encode_burn 的既有命名保持一致）。
ENCODERS = ("libx264", "libx265", "nvenc", "hevc_nvenc", "h264_nvenc")

#: x264 / x265 的 preset 白名单；NVENC 另有 p1–p7，单独校验。
_PRESETS = ("ultrafast", "superfast", "veryfast", "faster", "fast",
            "medium", "slow", "slower", "veryslow", "placebo")
_NV_PRESETS = ("p1", "p2", "p3", "p4", "p5", "p6", "p7")

#: 默认压缩配方。
#:
#: crf 22 + preset medium 是「体积与观感」的平衡点：1080p30 常见内容落在
#: 1.2~2.5 Mbps，文字边缘（烧进去的字幕就是高频细节）不会糊成锯齿；往下到
#: crf 24 时小字号中文开始出现边缘振铃。
BURN_PROFILE = {
    "encoder": "libx264",
    "crf": 22,
    "preset": "medium",
    "bitrate": 0,
    "ten_bit": False,
}


def normalize_profile(raw=None):
    """把外部传入的配方归一化成合法值；非法值直接报错，不静默回退。

    返回 ``(profile, error)``。刻意不做「猜一个」：编码参数错了会白跑几十分钟，
    与其容错不如让调用方立刻看到问题。
    """
    raw = raw or {}
    if not isinstance(raw, dict):
        return None, "编码参数必须是对象"

    encoder = str(raw.get("encoder") or BURN_PROFILE["encoder"]).strip().lower()
    if encoder == "hevc_nvenc":
        encoder = "nvenc"
    if encoder not in ENCODERS:
        return None, "encoder 只能是 %s（收到 %r）" % ("/".join(ENCODERS), encoder)

    try:
        crf = int(raw.get("crf", BURN_PROFILE["crf"]))
    except (TypeError, ValueError):
        return None, "crf 必须是整数"
    if not 0 <= crf <= 51:
        return None, "crf 必须在 0~51 之间（收到 %d）" % crf

    preset = str(raw.get("preset") or BURN_PROFILE["preset"]).strip().lower()
    if encoder in ("nvenc", "h264_nvenc"):
        if preset not in _NV_PRESETS:
            # NVENC 只认 p1–p7；把 x264 的档位名统一落到 p5（medium）。
            preset = "p5"
    elif preset not in _PRESETS:
        return None, "preset 只能是 %s（收到 %r）" % ("/".join(_PRESETS), preset)

    try:
        bitrate = int(raw.get("bitrate", BURN_PROFILE["bitrate"]) or 0)
    except (TypeError, ValueError):
        return None, "bitrate 必须是整数（kbps，0 表示不限）"
    if not 0 <= bitrate <= 200000:
        return None, "bitrate 必须在 0~200000 kbps 之间（收到 %d）" % bitrate

    ten_bit = bool(raw.get("tenBit", raw.get("ten_bit", BURN_PROFILE["ten_bit"])))
    if ten_bit and encoder in ("libx264", "h264_nvenc"):
        return None, "10bit 只支持 libx265 / nvenc（H.264 编码器为 8bit）"

    return {
        "encoder": encoder,
        "crf": crf,
        "preset": preset,
        "bitrate": bitrate,
        "ten_bit": ten_bit,
    }, ""


#: SRT 没有样式，libass 会用默认字号（16，按 PlayResY=288 计）渲染——1080p 上
#: 比编辑页预览（PlayResY=1080、size 46）小一半不止，看着像「字幕没生效」。
#: 这里按 `subtitle_editor_core.ASS_DEFAULT_STYLE` 折算到 PlayResY=288：
#: 46/1080*288≈12、margin_v 40→11、outline 2→1、margin 10→3。ASS 输入不动。
SRT_FORCE_STYLE = ("Fontname=Microsoft YaHei,Fontsize=12,"
                   "PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,"
                   "BorderStyle=1,Outline=1,Shadow=0,"
                   "Alignment=2,MarginL=3,MarginR=3,MarginV=11")


def _escape_filter_path(value):
    """ffmpeg 滤镜路径转义：正斜杠 + 冒号 ``\\:`` + 单引号 ``\\'``。"""
    return str(value or "").replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def subtitle_filter(sub_name, fonts_dir=""):
    """字幕滤镜参数：SRT 补默认样式，ASS 原样（自带 Style 不能被覆盖）。

    ``fonts_dir``（数据包字体目录）非空时追加 ``fontsdir='...'``，libass 才能
    在数据包目录里找到 ASS Style 引用的字体（Fontname）。
    """
    name = str(sub_name)
    if name.lower().endswith(".srt"):
        base = "subtitles=%s:force_style='%s'" % (name, SRT_FORCE_STYLE)
    else:
        base = "subtitles=%s" % name
    if fonts_dir:
        return "%s:fontsdir='%s'" % (base, _escape_filter_path(fonts_dir))
    return base


def build_burn_command(ffmpeg, video, sub_name, out, profile=None, fonts_dir=""):
    """拼硬烧 argv。

    ``sub_name`` 必须是**相对文件名**（如 ``sub.srt``），配合执行时的 ``cwd``
    使用——Windows 上把 ``C:/…`` 塞进 ``subtitles=`` 滤镜会因盘符里的冒号被当成
    选项分隔符而失败（见 compose.py 顶部记录）。用相对名则完全绕开转义。

    返回 ``(argv, error)``；error 非空时不要启动进程。
    """
    profile = dict(BURN_PROFILE, **(profile or {}))
    encoder = profile["encoder"]
    crf = int(profile["crf"])
    preset = profile["preset"]
    bitrate = int(profile["bitrate"])
    ten_bit = bool(profile["ten_bit"])

    # subtitles 滤镜能同时吃 SRT 与 ASS（内部都是 libass），比 ass 滤镜稳。
    argv = [str(ffmpeg), "-y", "-hide_banner", "-nostdin",
            "-progress", "pipe:1", "-nostats",
            "-hwaccel", "auto", "-i", str(video),
            "-vf", subtitle_filter(sub_name, fonts_dir), "-map", "0:v:0", "-map", "0:a?"]

    if encoder in ("nvenc", "h264_nvenc"):
        nv_codec = "h264_nvenc" if encoder == "h264_nvenc" else "hevc_nvenc"
        multipass = "fullres" if preset in ("p4", "p5", "p6", "p7") else "qres"
        argv += ["-c:v", nv_codec, "-preset", preset,
                 "-tune", "hq", "-spatial-aq", "1", "-temporal-aq", "1",
                 "-aq-strength", "8", "-rc-lookahead", "32",
                 "-b_ref_mode", "middle", "-multipass", multipass]
        if encoder == "nvenc":
            argv += ["-tag:v", "hvc1"]
        else:
            argv += ["-profile:v", "high"]
        if bitrate > 0:
            argv += ["-rc", "vbr", "-b:v", "%dk" % bitrate,
                     "-maxrate", "%dk" % (bitrate * 2),
                     "-bufsize", "%dk" % (bitrate * 3), "-qmax", "34"]
        else:
            argv += ["-rc", "vbr", "-cq", str(crf), "-b:v", "0"]
    elif encoder == "libx265":
        argv += ["-c:v", "libx265", "-preset", preset, "-crf", str(crf),
                 "-tag:v", "hvc1",
                 "-x265-params", "log-level=error:aq-mode=3:no-sao=1:deblock=-1,-1"]
        if bitrate > 0:
            argv += ["-maxrate", "%dk" % bitrate,
                     "-bufsize", "%dk" % (bitrate * 2)]
    else:
        argv += ["-c:v", "libx264", "-preset", preset, "-crf", str(crf),
                 "-threads", "0", "-profile:v", "high",
                 "-x264-params", "aq-mode=3:aq-strength=1.0:deblock=-1,-1:psy-rd=1.0,0.15"]
        if bitrate > 0:
            argv += ["-maxrate", "%dk" % bitrate,
                     "-bufsize", "%dk" % (bitrate * 2)]

    if encoder == "nvenc":
        argv += ["-profile:v", "main10"] if ten_bit else []
        pix_fmt = "p010le" if ten_bit else "yuv420p"
    elif encoder == "libx265" and ten_bit:
        pix_fmt = "yuv420p10le"
    else:
        pix_fmt = "yuv420p"

    argv += ["-pix_fmt", pix_fmt, "-c:a", "copy"]
    # movflags 是 mp4/mov 复用器的私有选项，给 mkv 会报「未使用」告警，按容器分支。
    if str(out).lower().endswith(".mp4"):
        argv += ["-movflags", "+faststart"]
    argv += [str(out)]
    return argv, ""


def describe(profile):
    """一行配方摘要，写进日志方便回溯「这条成片是什么参数出来的」。"""
    p = dict(BURN_PROFILE, **(profile or {}))
    bits = ["%s" % p["encoder"]]
    if p["encoder"] == "nvenc":
        bits.append("preset=%s" % p["preset"])
        bits.append("cq=%d" % p["crf"] if not p["bitrate"]
                    else "vbr=%dkbps(qmax34)" % p["bitrate"])
    else:
        bits.append("preset=%s" % p["preset"])
        bits.append("crf=%d" % p["crf"] if not p["bitrate"]
                    else "crf=%d/maxrate=%dk" % (p["crf"], p["bitrate"]))
    if p["ten_bit"]:
        bits.append("10bit")
    return " ".join(bits)