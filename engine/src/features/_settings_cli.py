# -*- coding: utf-8 -*-
# @version 4.26.0
"""settings 子命令参数壳（无 Qt）。业务在 ``features/_settings_service.py``。

契约（与 contracts/settings-service.schema.json 同源）::

    agent_cli.py settings get --json
    agent_cli.py settings patch --stdin --json
    agent_cli.py settings test --target ai|asr --stdin --json

* 补丁/草稿一律从 stdin 读 UTF-8 JSON，密钥不进入 argv；
* 服务层惰性 import，确保 ``--data-root`` 已先写入 VT_DATA_ROOT；
* 任何异常都转成 ``{ok:false,error:{code,message}}``，message 已脱敏。
"""
from __future__ import annotations

import json
import sys

from features._cli import _emit, common


def _read_stdin_json() -> dict:
    raw = sys.stdin.buffer.read()
    text = raw.decode("utf-8-sig") if raw else ""
    if not text.strip():
        raise ValueError("stdin 为空：需要 UTF-8 JSON")
    try:
        value = json.loads(text)
    except ValueError as e:
        raise ValueError("stdin 不是合法 JSON：%s" % e)
    if not isinstance(value, dict):
        raise ValueError("stdin 顶层必须是 JSON 对象")
    return value


def _fail_envelope(args, command: str, exc) -> int:
    from features._settings_service import SettingsError, _redact  # noqa: PLC0415
    if isinstance(exc, SettingsError):
        err = exc.as_error()
    else:
        err = {"code": "internal_error", "message": _redact(str(exc) or type(exc).__name__)}
    return _emit(args, {"ok": False, "command": command, "error": err})


def cmd_settings_get(args) -> int:
    from features import _settings_service as svc  # noqa: PLC0415
    try:
        return _emit(args, svc.get_settings())
    except Exception as e:  # noqa: BLE001
        return _fail_envelope(args, "get", e)


def cmd_settings_patch(args) -> int:
    from features import _settings_service as svc  # noqa: PLC0415
    try:
        try:
            payload = _read_stdin_json()
        except ValueError as e:
            raise svc.SettingsError("invalid_request", str(e))
        return _emit(args, svc.patch_settings(payload))
    except Exception as e:  # noqa: BLE001
        return _fail_envelope(args, "patch", e)


def cmd_settings_test(args) -> int:
    from features import _settings_service as svc  # noqa: PLC0415
    try:
        try:
            payload = _read_stdin_json()
        except ValueError as e:
            raise svc.SettingsError("invalid_request", str(e))
        return _emit(args, svc.test_target(args.target, payload))
    except Exception as e:  # noqa: BLE001
        return _fail_envelope(args, "test", e)


def setup_settings(sub) -> None:
    """注册 settings 三个子命令（统一 CLI 入口内，不新增功能包）。"""
    p = sub.add_parser("settings",
                       help="设置服务：AI/ASR/下载目录/数据根（只读密钥状态）")
    sp = p.add_subparsers(dest="settings_cmd", required=True, metavar="<动作>")

    g = sp.add_parser("get", parents=[common],
                      help="读取配置与能力状态（密钥只返回 configured 布尔）")
    g.set_defaults(fn=cmd_settings_get)

    patch = sp.add_parser("patch", parents=[common],
                          help="应用补丁（stdin 读 JSON；空 secret=保留，clearSecret=清除）")
    patch.add_argument("--stdin", action="store_true", required=True,
                       help="从 stdin 读取 UTF-8 JSON 补丁（密钥不进 argv）")
    patch.set_defaults(fn=cmd_settings_patch)

    test = sp.add_parser("test", parents=[common],
                         help="测试显式草稿（不落盘；真实连通会发一次请求，测试用 mock/fake）")
    test.add_argument("--target", choices=("ai", "asr"), required=True,
                      help="测试目标：ai 或 asr")
    test.add_argument("--stdin", action="store_true", required=True,
                      help="从 stdin 读取 UTF-8 JSON 草稿（密钥不进 argv）")
    test.set_defaults(fn=cmd_settings_test)
