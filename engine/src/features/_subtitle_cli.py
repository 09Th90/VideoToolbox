# -*- coding: utf-8 -*-
# @version 4.25.0
"""subtitle-service CLP 壳：注册 ``agent_cli.py subtitle-service``。

本模块 **不 import** ``_subtitle_service`` 的实现（避免在 agent_cli 启动阶段
提前导入引擎/打出 banner）；handler 内延迟导入，stdout 由服务 main 接管。
"""
from __future__ import annotations

import os
import sys

# 允许 `python src/features/_subtitle_cli.py` 直接作为服务进程启动。
_SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features._cli import common  # noqa: E402


def cmd_subtitle_service(args) -> int:
    from features._subtitle_service import main  # noqa: PLC0415
    return main()


def setup_subtitle_service(sub) -> None:
    s = sub.add_parser("subtitle-service", parents=[common],
                       help="无 Qt 字幕服务：stdin 一个 JSON，stdout 一个 JSON（五类操作）")
    s.add_argument("--stdin", action="store_true", default=True,
                   help="从 stdin 读取请求（默认行为；保留显式旗标）")
    s.set_defaults(fn=cmd_subtitle_service)


__all__ = ["cmd_subtitle_service", "setup_subtitle_service"]


if __name__ == "__main__":
    raise SystemExit(cmd_subtitle_service(None))
