# -*- coding: utf-8 -*-
# @version 3.4.0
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


__all__ = ["cmd_pipeline_service", "setup_pipeline_service"]


if __name__ == "__main__":
    raise SystemExit(cmd_pipeline_service(None))
