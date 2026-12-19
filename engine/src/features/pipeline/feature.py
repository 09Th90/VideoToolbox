# -*- coding: utf-8 -*-
# @version 4.25.0
"""pipeline 功能清单。STAGES 声明表自带 optional 降级位，缺功能时阶段自动跳过。"""
from features._registry import CliCommand, FeatureSpec, GuiSpec

FEATURE = FeatureSpec(
    id="pipeline",
    title="流水线",
    summary="目录感知一条龙：download→merge→transcribe→translate→calib1→calib2→package",
    backend="features.pipeline.pipeline",
    requires=("ffmpeg", "ytdlp", "asr", "network"),
    services={"build_page": "features.pipeline.page:build_page"},
    # 2026-12-09：补一次性全链入口。原有 download 只下载、pipeline-service 是
    # 常驻 daemon（需外部客户端发 JSON），「一条命令跑完整条链」缺入口。
    cli=(CliCommand(
        name="pipeline-run",
        help="一次性跑完整流水线（下载→转录→翻译→校准→打包，无需 daemon）",
        setup="features._pipeline_cli:setup_pipeline_run"),),
    gui=GuiSpec(nav="流水线", builder="features.pipeline.page:build_page",
                position="top", order=60, object_name="PipelinePage",
                icon="SYNC", attr="pipeline_page", messages=("pipe_",)),
    order=60,
)