# -*- coding: utf-8 -*-
# @version 4.26.0
"""弹幕功能运行时（ass_builder / renderer / normalize_chat）。

这三份脚本从 data/danmaku_test 收编进引擎，保持独立可执行：
renderer 以子进程方式运行，避免把 ffmpeg 流程塞进引擎主进程。
"""