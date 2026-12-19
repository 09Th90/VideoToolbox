# -*- coding: utf-8 -*-
# @version 4.26.0
"""弹幕功能清单：YouTube 直播聊天 → ASS → 透明弹幕层 / 烧录成片。"""
from features._registry import CliCommand, FeatureSpec

FEATURE = FeatureSpec(
    id="danmaku",
    title="弹幕视频",
    summary="YouTube live_chat 下载 → 标准化 → 60fps 弹幕视频（HEVC alpha 或烧录）",
    backend="features.danmaku.service",
    requires=("ffmpeg", "ffprobe", "ytdlp", "network"),
    services={
        "probe": "features.danmaku.service:probe",
        "download": "features.danmaku.service:download",
        "normalize": "features.danmaku.service:normalize",
        "submit": "features.danmaku.service:submit",
        "status": "features.danmaku.service:status",
        "cancel": "features.danmaku.service:cancel",
        "resume": "features.danmaku.service:resume",
        "bench": "features.danmaku.service:bench",
        "render": "features.danmaku.service:render",
        "export": "features.danmaku.service:export",
    },
    cli=(CliCommand(
        name="danmaku",
        help="YouTube 直播聊天 → 弹幕层（HEVC alpha）/ 烧录成片",
        setup="features.danmaku.cli:setup_danmaku"),),
    order=60,
)