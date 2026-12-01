#!/usr/bin/env python3
"""VT Calibration MCP Server（P0 最小骨架）。

只实现 MCP stdio 的握手、工具列表与一个 `calib_ping` 工具，用于验证：
Host -> spawn Python -> initialize / tools/list / tools/call 全链路可用。

协议：newline-delimited JSON-RPC 2.0（MCP stdio 传输）。
stdout 只输出协议消息；日志一律 stderr。

P3 会在此文件接入真实校准能力（session/plan/validate/commit/finalize），
复用 `视频工具箱/src` 的确定性字幕引擎，不在这里重写字幕语义。
"""

from __future__ import annotations

import json
import platform
import sys
from typing import Any

SERVER_NAME = "vt-calib-mcp"
SERVER_VERSION = "0.1.0"
PROTOCOL_VERSION = "2025-06-18"

TOOLS: list[dict[str, Any]] = [
    {
        "name": "calib_ping",
        "description": "健康检查：返回 Python 引擎版本与 pong。",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    }
]


def log(text: str) -> None:
    sys.stderr.write(f"[{SERVER_NAME}] {text}\n")
    sys.stderr.flush()


def send(message: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def result(message_id: Any, value: Any) -> None:
    send({"jsonrpc": "2.0", "id": message_id, "result": value})


def error(message_id: Any, code: int, message: str) -> None:
    send({"jsonrpc": "2.0", "id": message_id, "error": {"code": code, "message": message}})


def call_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    if name != "calib_ping":
        return {
            "content": [{"type": "text", "text": f"未知工具：{name}"}],
            "isError": True,
        }
    payload = {
        "pong": True,
        "engine": "python",
        "python": platform.python_version(),
        "server": SERVER_VERSION,
    }
    return {
        "content": [{"type": "text", "text": "pong"}],
        "structuredContent": {"ok": True, "data": payload},
        "isError": False,
    }


def handle(message: dict[str, Any]) -> None:
    method = message.get("method")
    message_id = message.get("id")
    params = message.get("params") or {}

    if method == "initialize":
        result(
            message_id,
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        )
        return

    if method in ("notifications/initialized", "notifications/cancelled"):
        return

    if method == "ping":
        result(message_id, {})
        return

    if method == "tools/list":
        result(message_id, {"tools": TOOLS})
        return

    if method == "tools/call":
        name = str(params.get("name") or "")
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            error(message_id, -32602, "arguments 必须是对象")
            return
        result(message_id, call_tool(name, arguments))
        return

    if message_id is not None:
        error(message_id, -32601, f"未知方法：{method}")


def main() -> int:
    log(f"started pid={__import__('os').getpid()} python={platform.python_version()}")
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError as exc:
            log(f"非法 JSON：{exc}")
            continue
        if not isinstance(message, dict):
            continue
        try:
            handle(message)
        except Exception as exc:  # noqa: BLE001 - 诊断服务，任何异常都如实回错
            message_id = message.get("id")
            if message_id is not None:
                error(message_id, -32603, f"内部错误：{exc}")
            log(f"处理失败：{exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
