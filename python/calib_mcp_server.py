#!/usr/bin/env python3
"""VT Calibration MCP Server（P3）。

在 P0 的 stdio JSON-RPC 骨架上接入校准工作流工具：
session / plan / context / validate / commit / finalize / verify +
kb_lookup / web_search / web_fetch / media evidence。

设计约束：
- 不重写字幕校准规则；本服务负责“会话、分块、校验、提交、合并、不变量”，
  术语/改写由上层 Agent 提议，确定性校验在这里执行；
- 不修改时间轴；英文参考行（含拉丁字母且无 CJK 的行）默认禁止改动；
- 所有状态变更串行；commit 需要 validation_token，重复提交幂等；
- stdout 只输出协议；日志一律 stderr。
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import platform
import re
import socket
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SERVER_NAME = "vt-calib-mcp"
SERVER_VERSION = "0.3.0"
PROTOCOL_VERSION = "2025-06-18"

CJK_RE = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")
LATIN_RE = re.compile(r"[A-Za-z]")
TIMING_RE = re.compile(r"^\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}")
PRIVATE_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "::1"}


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


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def is_english_line(line: str) -> bool:
    text = line.strip()
    if not text or CJK_RE.search(text):
        return False
    latin = len(LATIN_RE.findall(text))
    alpha = sum(1 for char in text if char.isalpha())
    return latin > 0 and alpha > 0 and latin / alpha >= 0.8


@dataclass
class Cue:
    index: int
    timing: str
    text_lines: list[str]


@dataclass
class Session:
    session_id: str
    mode: str
    source_path: Path
    work_dir: Path
    cues: list[Cue]
    source_text: str
    eol: str
    source_hash: str
    committed: dict[int, str] = field(default_factory=dict)
    chunks: list[dict[str, Any]] = field(default_factory=list)
    revision: int = 0
    idempotency: dict[str, dict[str, Any]] = field(default_factory=dict)


SESSIONS: dict[str, Session] = {}


def parse_srt(text: str) -> tuple[list[Cue], str]:
    eol = "\r\n" if "\r\n" in text else "\n"
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    cues: list[Cue] = []
    for block in re.split(r"\n\s*\n", normalized):
        lines = block.split("\n")
        if len(lines) < 2:
            continue
        timing_index = next((i for i, line in enumerate(lines) if TIMING_RE.match(line.strip())), None)
        if timing_index is None:
            continue
        try:
            index = int(lines[timing_index - 1].strip())
        except (ValueError, IndexError):
            index = len(cues) + 1
        cues.append(Cue(index=index, timing=lines[timing_index].strip(), text_lines=lines[timing_index + 1 :]))
    return cues, eol


def render_srt(session: Session) -> str:
    blocks: list[str] = []
    for cue in session.cues:
        lines = session.committed.get(cue.index, None)
        text_lines = lines.split("\n") if isinstance(lines, str) else cue.text_lines
        blocks.append("\n".join([str(cue.index), cue.timing, *text_lines]))
    return (session.eol + session.eol).join(blocks) + session.eol


def require_session(arguments: dict[str, Any]) -> Session:
    session_id = str(arguments.get("sessionId") or "")
    session = SESSIONS.get(session_id)
    if not session:
        raise KeyError(f"未知 session：{session_id}")
    return session


def chunk_of(session: Session, chunk_id: str) -> dict[str, Any]:
    for chunk in session.chunks:
        if chunk["chunkId"] == chunk_id:
            return chunk
    raise KeyError(f"未知 chunk：{chunk_id}")


def build_chunks(session: Session, max_cues: int, max_chars: int) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    current: list[Cue] = []
    chars = 0
    for cue in session.cues:
        size = sum(len(line) for line in cue.text_lines)
        if current and (len(current) >= max_cues or chars + size > max_chars):
            chunks.append(make_chunk(session, current))
            current = []
            chars = 0
        current.append(cue)
        chars += size
    if current:
        chunks.append(make_chunk(session, current))
    for index, chunk in enumerate(chunks, 1):
        chunk["chunkId"] = f"chunk-{index:03d}"
    return chunks


def make_chunk(session: Session, cues: list[Cue]) -> dict[str, Any]:
    first, last = cues[0], cues[-1]
    payload = "\n".join(f"{cue.index}\t{cue.timing}\t{'|'.join(cue.text_lines)}" for cue in cues)
    return {
        "chunkId": "pending",
        "startIndex": first.index,
        "endIndex": last.index,
        "cueCount": len(cues),
        "textHash": sha256_text(payload),
        "cueKeys": [f"{session.session_id}:{cue.index}:{sha256_text('|'.join(cue.text_lines))[:12]}" for cue in cues],
    }


def validation_token(session: Session, chunk: dict[str, Any]) -> str:
    return sha256_text(f"{session.source_hash}:{session.mode}:{chunk['chunkId']}:{chunk['textHash']}")[:32]


def validate_changes(session: Session, chunk: dict[str, Any], changes: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[str]]:
    errors: list[str] = []
    normalized: list[dict[str, Any]] = []
    by_index = {cue.index: cue for cue in session.cues}
    allowed = {cue.index for cue in session.cues if chunk["startIndex"] <= cue.index <= chunk["endIndex"]}
    seen: set[int] = set()
    for change in changes:
        try:
            index = int(change.get("cueIndex"))
            text = str(change.get("text") or "")
        except (TypeError, ValueError):
            errors.append("change 需要整数 cueIndex 与字符串 text")
            continue
        if index in seen:
            errors.append(f"cue {index} 重复提交")
            continue
        seen.add(index)
        cue = by_index.get(index)
        if cue is None:
            errors.append(f"cue {index} 不存在")
            continue
        if index not in allowed:
            errors.append(f"cue {index} 不属于 {chunk['chunkId']}")
            continue
        if not text.strip():
            errors.append(f"cue {index} 文本为空")
            continue
        if "\r" in text:
            errors.append(f"cue {index} 不允许 CR")
            continue
        source_lines = cue.text_lines
        new_lines = text.split("\n")
        if len(new_lines) != len(source_lines):
            errors.append(f"cue {index} 行数变化：{len(source_lines)} → {len(new_lines)}")
            continue
        for line_index, (source_line, new_line) in enumerate(zip(source_lines, new_lines)):
            if is_english_line(source_line) and source_line.strip() != new_line.strip():
                errors.append(f"cue {index} 第 {line_index + 1} 行为英文参考行，禁止改动")
        normalized.append({"cueIndex": index, "text": text})
    return normalized, errors


def tool_result(data: Any, text: str | None = None, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": text if text is not None else json.dumps(data, ensure_ascii=False)}],
        "structuredContent": {"ok": not is_error, "data": data},
        "isError": is_error,
    }


def tool_error(message: str) -> dict[str, Any]:
    return tool_result({"error": message}, message, True)


def check_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("只允许 http/https")
    host = (parsed.hostname or "").lower()
    if not host or host in PRIVATE_HOSTS:
        raise ValueError("禁止访问本机/空主机")
    try:
        addresses = socket.getaddrinfo(host, None)
    except OSError as exc:
        raise ValueError(f"DNS 解析失败：{exc}") from exc
    for address in addresses:
        ip = ipaddress.ip_address(address[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise ValueError(f"禁止访问内网地址：{ip}")
    return url


def web_fetch(url: str, max_bytes: int = 2_000_000) -> dict[str, Any]:
    check_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": "vt-calib-mcp/0.3"})
    with urllib.request.urlopen(request, timeout=15) as response:  # noqa: S310 - 已做协议/SSRF 校验
        raw = response.read(max_bytes + 1)
        if len(raw) > max_bytes:
            raise ValueError(f"响应超过 {max_bytes} bytes")
        charset = response.headers.get_content_charset() or "utf-8"
        text = raw.decode(charset, errors="replace")
        return {"url": url, "status": response.status, "bytes": len(raw), "text": text}


def ensure_output_path(path: Path, session: "Session") -> Path:
    """输出/校验路径只能落在源文件目录或会话工作目录，阻止任意路径写入。"""
    target = path.resolve()
    roots = [session.source_path.resolve().parent, session.work_dir.resolve()]
    for root in roots:
        try:
            target.relative_to(root)
            return target
        except ValueError:
            continue
    raise ValueError(f"路径越界：{path}")


def kb_lookup(query: str, mode: str, limit: int) -> dict[str, Any]:
    candidates = []
    for env_name in ("VT_CALIB_KB", "VT_LEARNED_KB"):
        value = os.environ.get(env_name)
        if value and Path(value).exists():
            candidates.append(Path(value))
    root = os.environ.get("VT_PYTHON_ROOT")
    if root:
        candidates.append(Path(root) / "subtitle_learned_kb.json")
    for path in candidates:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        entries = payload.get("entries") if isinstance(payload, dict) else payload
        matches = []
        if isinstance(entries, list):
            for entry in entries:
                text = json.dumps(entry, ensure_ascii=False)
                if query.lower() in text.lower() or (mode and mode in text):
                    matches.append(entry)
        return {"source": str(path), "query": query, "mode": mode, "matches": matches[:limit]}
    return {"source": None, "query": query, "mode": mode, "matches": [], "note": "未找到知识库文件"}


def media_evidence(kind: str, arguments: dict[str, Any]) -> dict[str, Any]:
    ffmpeg = os.environ.get("VT_FFMPEG") or "ffmpeg"
    source = Path(str(arguments.get("path") or ""))
    if not source.exists():
        raise ValueError(f"媒体不存在：{source}")
    start = float(arguments.get("startSeconds") or 0)
    out_dir = Path(tempfile.mkdtemp(prefix=f"vt-{kind}-"))
    if kind == "audio":
        out = out_dir / "audio.wav"
        cmd = [ffmpeg, "-y", "-ss", str(start), "-t", str(float(arguments.get("durationSeconds") or 5)), "-i", str(source), "-vn", "-ac", "1", "-ar", "16000", str(out)]
    else:
        out = out_dir / "frame.png"
        cmd = [ffmpeg, "-y", "-ss", str(start), "-i", str(source), "-frames:v", "1", str(out)]
    completed = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=False)
    if completed.returncode != 0 or not out.exists():
        raise RuntimeError(f"ffmpeg 失败：{completed.stderr[-500:]}")
    return {"kind": kind, "path": str(out), "source": str(source), "startSeconds": start}


TOOLS: list[dict[str, Any]] = [
    {
        "name": "calib_ping",
        "description": "健康检查：返回 Python 引擎版本与 pong。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "calib_session_open",
        "description": "打开一个校准会话：读取 SRT、记录模式与工作目录。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sourcePath": {"type": "string"},
                "mode": {"type": "string"},
                "workDir": {"type": "string"},
                "chunkSize": {"type": "integer"},
            },
            "required": ["sourcePath", "mode"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_session_close",
        "description": "关闭会话并释放状态。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_plan",
        "description": "按 cue 数与字符数分块，返回块计划与 text_hash。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "maxCues": {"type": "integer"},
                "maxChars": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_chunk_context",
        "description": "取指定块的上下文包：原文、术语、validation_token。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "chunkId": {"type": "string"}},
            "required": ["sessionId", "chunkId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_validate_change",
        "description": "校验块级改动：范围、行数、英文行不变、token。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "chunkId": {"type": "string"},
                "validationToken": {"type": "string"},
                "changes": {"type": "array"},
            },
            "required": ["sessionId", "chunkId", "validationToken", "changes"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_validate_rewrite",
        "description": "校验单条改写：行数与英文参考行不变。",
        "inputSchema": {
            "type": "object",
            "properties": {"original": {"type": "string"}, "rewritten": {"type": "string"}},
            "required": ["original", "rewritten"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_commit_chunk",
        "description": "提交块改动；text_hash 与 idempotencyKey 保证串行与幂等。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "chunkId": {"type": "string"},
                "validationToken": {"type": "string"},
                "changes": {"type": "array"},
                "idempotencyKey": {"type": "string"},
            },
            "required": ["sessionId", "chunkId", "validationToken", "changes", "idempotencyKey"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_finalize",
        "description": "合并全部已提交改动，写出最终 SRT。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "outPath": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_verify",
        "description": "校验最终 SRT：cue 数、时间轴、英文行与源文件一致。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "outputPath": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kb_lookup",
        "description": "查询本地知识库；未配置时返回空结果，不伪造。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "mode": {"type": "string"}, "limit": {"type": "integer"}},
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "web_search",
        "description": "联网搜索（需 VT_WEB_SEARCH_URL）；未配置时明确返回 not_configured。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}},
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "web_fetch",
        "description": "抓取 http(s) 页面；拒绝本机/内网地址，限制 2MB。",
        "inputSchema": {
            "type": "object",
            "properties": {"url": {"type": "string"}},
            "required": ["url"],
            "additionalProperties": False,
        },
    },
    {
        "name": "media_audio_evidence",
        "description": "用 ffmpeg 抽取指定时间段的音频证据。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "startSeconds": {"type": "number"},
                "durationSeconds": {"type": "number"},
            },
            "required": ["path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "media_frame_evidence",
        "description": "用 ffmpeg 抽取指定时间点的画面证据。",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string"}, "startSeconds": {"type": "number"}},
            "required": ["path"],
            "additionalProperties": False,
        },
    },
]


def call_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    try:
        if name == "calib_ping":
            return tool_result({"pong": True, "engine": "python", "python": platform.python_version(), "server": SERVER_VERSION})

        if name == "calib_session_open":
            source = Path(str(arguments["sourcePath"]))
            if not source.exists():
                raise ValueError(f"源文件不存在：{source}")
            text = source.read_text(encoding="utf-8-sig")
            cues, eol = parse_srt(text)
            if not cues:
                raise ValueError("SRT 未解析出 cue")
            session_id = f"s-{uuid.uuid4().hex[:12]}"
            work_dir = Path(str(arguments.get("workDir") or tempfile.mkdtemp(prefix="vt-calib-")))
            work_dir.mkdir(parents=True, exist_ok=True)
            session = Session(
                session_id=session_id,
                mode=str(arguments["mode"]),
                source_path=source,
                work_dir=work_dir,
                cues=cues,
                source_text=text,
                eol=eol,
                source_hash=sha256_text(text),
            )
            SESSIONS[session_id] = session
            return tool_result({"sessionId": session_id, "mode": session.mode, "cueCount": len(cues), "sourceHash": session.source_hash, "workDir": str(work_dir)})

        if name == "calib_session_close":
            session = require_session(arguments)
            SESSIONS.pop(session.session_id, None)
            return tool_result({"closed": True, "sessionId": session.session_id})

        if name == "calib_plan":
            session = require_session(arguments)
            session.chunks = build_chunks(session, int(arguments.get("maxCues") or 40), int(arguments.get("maxChars") or 6000))
            return tool_result({"sessionId": session.session_id, "chunks": session.chunks, "count": len(session.chunks)})

        if name == "calib_chunk_context":
            session = require_session(arguments)
            chunk = chunk_of(session, str(arguments["chunkId"]))
            cues = [
                {"cueIndex": cue.index, "timing": cue.timing, "lines": session.committed.get(cue.index, "\n".join(cue.text_lines)).split("\n")}
                for cue in session.cues
                if chunk["startIndex"] <= cue.index <= chunk["endIndex"]
            ]
            return tool_result({
                "sessionId": session.session_id,
                "chunkId": chunk["chunkId"],
                "mode": session.mode,
                "cues": cues,
                "glossary": [],
                "validationToken": validation_token(session, chunk),
            })

        if name == "calib_validate_change":
            session = require_session(arguments)
            chunk = chunk_of(session, str(arguments["chunkId"]))
            token = str(arguments.get("validationToken") or "")
            if token != validation_token(session, chunk):
                return tool_result({"ok": False, "errors": ["STALE_CONTEXT"]}, "STALE_CONTEXT", False)
            changes = arguments.get("changes") or []
            if not isinstance(changes, list):
                raise ValueError("changes 必须是数组")
            normalized, errors = validate_changes(session, chunk, changes)
            return tool_result({"ok": not errors, "errors": errors, "changes": normalized})

        if name == "calib_validate_rewrite":
            original = str(arguments.get("original") or "")
            rewritten = str(arguments.get("rewritten") or "")
            source_lines = original.split("\n")
            new_lines = rewritten.split("\n")
            errors = []
            if len(source_lines) != len(new_lines):
                errors.append(f"行数变化：{len(source_lines)} → {len(new_lines)}")
            for index, (source_line, new_line) in enumerate(zip(source_lines, new_lines)):
                if is_english_line(source_line) and source_line.strip() != new_line.strip():
                    errors.append(f"第 {index + 1} 行为英文参考行，禁止改动")
            return tool_result({"ok": not errors, "errors": errors})

        if name == "calib_commit_chunk":
            session = require_session(arguments)
            chunk = chunk_of(session, str(arguments["chunkId"]))
            idem = str(arguments["idempotencyKey"])
            if idem in session.idempotency:
                return tool_result({**session.idempotency[idem], "idempotent": True})
            token = str(arguments.get("validationToken") or "")
            if token != validation_token(session, chunk):
                return tool_result({"ok": False, "errors": ["STALE_CONTEXT"]}, "STALE_CONTEXT", False)
            changes = arguments.get("changes") or []
            normalized, errors = validate_changes(session, chunk, changes)
            if errors:
                return tool_result({"ok": False, "errors": errors}, "；".join(errors), True)
            for change in normalized:
                session.committed[int(change["cueIndex"])] = change["text"]
            session.revision += 1
            payload = {"ok": True, "sessionId": session.session_id, "chunkId": chunk["chunkId"], "committed": len(normalized), "revision": session.revision}
            session.idempotency[idem] = payload
            return tool_result(payload)

        if name == "calib_finalize":
            session = require_session(arguments)
            out = ensure_output_path(Path(str(arguments.get("outPath") or (session.work_dir / f"{session.source_path.stem}.calib.srt"))), session)
            out.parent.mkdir(parents=True, exist_ok=True)
            text = render_srt(session)
            out.write_text(text, encoding="utf-8", newline="")
            return tool_result({"outputPath": str(out), "sha256": sha256_text(text), "cueCount": len(session.cues), "changedCues": len(session.committed)})

        if name == "calib_verify":
            session = require_session(arguments)
            out = ensure_output_path(Path(str(arguments.get("outputPath") or (session.work_dir / f"{session.source_path.stem}.calib.srt"))), session)
            if not out.exists():
                raise ValueError(f"输出不存在：{out}")
            out_text = out.read_text(encoding="utf-8-sig")
            out_cues, _ = parse_srt(out_text)
            errors = []
            if len(out_cues) != len(session.cues):
                errors.append(f"cue 数不一致：{len(session.cues)} → {len(out_cues)}")
            for source_cue, out_cue in zip(session.cues, out_cues):
                if source_cue.timing != out_cue.timing:
                    errors.append(f"cue {source_cue.index} 时间轴变化")
                for line_index, (source_line, out_line) in enumerate(zip(source_cue.text_lines, out_cue.text_lines)):
                    if is_english_line(source_line) and source_line.strip() != out_line.strip():
                        errors.append(f"cue {source_cue.index} 第 {line_index + 1} 行英文被改动")
            return tool_result({"ok": not errors, "errors": errors, "outputPath": str(out), "sha256": sha256_text(out_text)})

        if name == "kb_lookup":
            return tool_result(kb_lookup(str(arguments["query"]), str(arguments.get("mode") or ""), int(arguments.get("limit") or 10)))

        if name == "web_search":
            endpoint = os.environ.get("VT_WEB_SEARCH_URL")
            if not endpoint:
                return tool_result({"query": arguments["query"], "results": [], "configured": False, "note": "VT_WEB_SEARCH_URL 未配置"})
            url = f"{endpoint}?q={urllib.parse.quote(str(arguments['query']))}&limit={int(arguments.get('limit') or 5)}"
            payload = web_fetch(url)
            return tool_result({"query": arguments["query"], "raw": payload["text"][:20000], "configured": True})

        if name == "web_fetch":
            return tool_result(web_fetch(str(arguments["url"])))

        if name == "media_audio_evidence":
            return tool_result(media_evidence("audio", arguments))

        if name == "media_frame_evidence":
            return tool_result(media_evidence("frame", arguments))

        return tool_error(f"未知工具：{name}")
    except KeyError as exc:
        return tool_error(str(exc))
    except Exception as exc:  # noqa: BLE001
        return tool_error(f"{type(exc).__name__}: {exc}")


def handle(message: dict[str, Any]) -> None:
    method = message.get("method")
    message_id = message.get("id")
    params = message.get("params") or {}

    if method == "initialize":
        result(message_id, {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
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
    log(f"started pid={os.getpid()} python={platform.python_version()} tools={len(TOOLS)}")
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
        except Exception as exc:  # noqa: BLE001
            message_id = message.get("id")
            if message_id is not None:
                error(message_id, -32603, f"内部错误：{exc}")
            log(f"处理失败：{exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
