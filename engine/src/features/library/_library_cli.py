# -*- coding: utf-8 -*-
# @version 4.26.1
"""library-service CLI 壳：注册 ``agent_cli.py library-service``（Round8 A-1）。

照 ``_editor_cli.py`` / ``_media_cli.py`` 薄壳模板：本模块 **不 import**
``_library_service`` 的实现（避免在 agent_cli 启动阶段提前导入）；handler 内
延迟导入，stdout 由服务 main（_service_kit 骨架）接管。
"""
from __future__ import annotations

import os
import sys

# 允许 `python src/features/library/_library_cli.py` 直接作为服务进程启动。
# 本壳在 src/features/library/ 下，需上溯三层到 src（其余 _*_cli.py 在
# src/features/ 下，上溯两层）。
_SRC = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features._cli import common  # noqa: E402


def cmd_library_service(args) -> int:
    from features.library._library_service import main  # noqa: PLC0415
    return main()


def setup_library_service(sub) -> None:
    s = sub.add_parser("library-service", parents=[common],
                       help="无 Qt 视频库服务：stdin 一个 JSON，stdout 一个 JSON"
                            "（library.scan / library.thumbs）")
    s.add_argument("--stdin", action="store_true", default=True,
                   help="从 stdin 读取请求（默认行为；保留显式旗标）")
    s.set_defaults(fn=cmd_library_service)


__all__ = ["cmd_library_service", "setup_library_service"]


if __name__ == "__main__":
    raise SystemExit(cmd_library_service(None))
