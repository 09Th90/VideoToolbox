# -*- coding: utf-8 -*-
"""calib_tools 公共路径、协议日志与工具结果构造。"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

SERVER_NAME = "vt-calib-mcp"

# 路径基准与原 calib_mcp_server.py 保持一致（tools/python 目录为模块根）
PYTHON_DIR = Path(__file__).resolve().parents[1]
TOOLS_ROOT = PYTHON_DIR.parent
REPO_ROOT = TOOLS_ROOT.parent
# 主仓权威引擎位于仓库根 engine/（分仓曾位于 tools/engine/）
ENGINE_ROOT = REPO_ROOT / "engine"


def scrub_text(text: str) -> str:
    """把落单代理字符换成 U+FFFD；合法代理对原样保留。"""
    if not text:
        return text
    try:
        text.encode("utf-8")
        return text
    except UnicodeEncodeError:
        return text.encode("utf-8", "surrogatepass").decode("utf-8", "replace")


def log(text: str) -> None:
    sys.stderr.write(f"[{SERVER_NAME}] {scrub_text(text)}\n")
    sys.stderr.flush()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def tool_result(data: Any, text: str | None = None, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": text if text is not None else json.dumps(data, ensure_ascii=False)}],
        "structuredContent": {"ok": not is_error, "data": data},
        "isError": is_error,
    }


def tool_error(message: str) -> dict[str, Any]:
    return tool_result({"error": message}, message, True)


def redact_secret(text: str) -> str:
    return re.sub(r"sk-[A-Za-z0-9_-]{8,}", "sk-***", text or "")


def read_json_file(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
        return value if isinstance(value, dict) else {}
    except Exception:  # noqa: BLE001 - 配置缺失按未配置处理
        return {}
