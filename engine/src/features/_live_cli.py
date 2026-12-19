# -*- coding: utf-8 -*-
# @version 4.24.0
"""live-service CLI 壳：注册 ``agent_cli.py live-service``（Round9 C-1）。

照 ``_pipeline_cli.py`` 薄壳模板：本模块 **不 import** ``_live_daemon``
的实现（避免在 agent_cli 启动阶段提前导入）；handler 内延迟导入，daemon
长循环接管 stdin/stdout。
"""
from __future__ import annotations

import os
import sys

# 允许 `python src/features/_live_cli.py` 直接作为服务进程启动。
_SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from features._cli import common  # noqa: E402


def cmd_live_service(args) -> int:
    from features._live_daemon import main as daemon_main  # noqa: PLC0415
    argv = []
    dr = getattr(args, "data_root", "") or ""
    if dr:
        argv += ["--data-root", dr]
    lc = getattr(args, "live_config", "") or ""
    if lc:
        argv += ["--live-config", lc]
    if getattr(args, "fake_asr", False):
        argv.append("--fake-asr")
    fw = getattr(args, "fixture_wav", "") or ""
    if fw:
        argv += ["--fixture-wav", fw]
    if getattr(args, "allow_prod_config", False):
        argv.append("--allow-prod-config")
    log = getattr(args, "log", "") or ""
    if log:
        argv += ["--log", log]
    return daemon_main(argv)


def setup_live_service(sub) -> None:
    s = sub.add_parser("live-service", parents=[common],
                       help="实时字幕常驻 daemon：stdin/stdout JSON 行协议，"
                            "7 个 op（live.start/stop/status/config.get/"
                            "config.set/switchSource/quit）")
    s.add_argument("--live-config", default="",
                   help="显式 live_config.json 路径覆盖")
    s.add_argument("--fake-asr", action="store_true",
                   help="假 ASR 夹具模式（测试隔离；禁用于生产配置）")
    s.add_argument("--fixture-wav", default="",
                   help="夹具 WAV 绝对路径（与 --fake-asr 成对出现）")
    s.add_argument("--allow-prod-config", action="store_true",
                   help="豁免测试旗标 × 生产配置拒绝（产品不带）")
    s.add_argument("--log", default="", help="诊断日志路径")
    s.set_defaults(fn=cmd_live_service)


__all__ = ["cmd_live_service", "setup_live_service"]


if __name__ == "__main__":
    raise SystemExit(cmd_live_service(None))
