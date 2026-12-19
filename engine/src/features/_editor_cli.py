# -*- coding: utf-8 -*-
# @version 4.24.0
"""editor-service CLI 壳：注册 ``agent_cli.py editor-service``（Round7/I5 P1）。

照 ``_media_cli.py`` 薄壳模板：本模块 **不 import** ``_editor_service`` 的
实现（避免在 agent_cli 启动阶段提前导入引擎/打出 banner）；handler 内延迟
导入，stdout 由服务 main（_service_kit 骨架）接管。
"""
from __future__ import annotations

import os
import sys

# 允许 `python src/features/_editor_cli.py` 直接作为服务进程启动。
_SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features._cli import common  # noqa: E402


def cmd_editor_service(args) -> int:
    from features._editor_service import main  # noqa: PLC0415
    return main()


def setup_editor_service(sub) -> None:
    s = sub.add_parser("editor-service", parents=[common],
                       help="无 Qt 字幕编辑服务：stdin 一个 JSON，stdout 一个"
                            " JSON（editor.load/editor.save/editor.transform/"
                            "editor.waveform）")
    s.add_argument("--stdin", action="store_true", default=True,
                   help="从 stdin 读取请求（默认行为；保留显式旗标）")
    s.set_defaults(fn=cmd_editor_service)


__all__ = ["cmd_editor_service", "setup_editor_service"]


if __name__ == "__main__":
    raise SystemExit(cmd_editor_service(None))
