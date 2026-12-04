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
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SERVER_NAME = "vt-calib-mcp"
SERVER_VERSION = "0.4.0"
PROTOCOL_VERSION = "2025-06-18"

# v3 W4：权威引擎薄适配（懒导入；不可用时 delegate 会话显式失败，不静默降级）。
try:
    import calib_engine_adapter as engine_adapter
except Exception:  # noqa: BLE001 - 适配器缺失时 legacy 会话仍可用
    engine_adapter = None

CJK_RE = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")
LATIN_RE = re.compile(r"[A-Za-z]")
TIMING_RE = re.compile(r"^\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}")
PRIVATE_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "::1"}


def _scrub_text(text: str) -> str:
    """把落单代理字符换成 U+FFFD；合法代理对原样保留。

    Windows 下 stdin/stdout 若按非 UTF-8 码页解码，中文提示词会产生孤立代理字符，
    后续 `str.encode('utf-8')` 会抛 surrogates not allowed，整个作业被误判为失败。
    """
    if not text:
        return text
    try:
        text.encode("utf-8")
        return text
    except UnicodeEncodeError:
        return text.encode("utf-8", "surrogatepass").decode("utf-8", "replace")


def _force_utf8_stdio() -> None:
    """协议与桥接都以 UTF-8 为准，不跟随系统 ANSI 码页。"""
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001 - 非 TextIOWrapper 场景保持原样
            pass


def log(text: str) -> None:
    sys.stderr.write(f"[{SERVER_NAME}] {_scrub_text(text)}\n")
    sys.stderr.flush()


def send(message: dict[str, Any]) -> None:
    sys.stdout.write(_scrub_text(json.dumps(message, ensure_ascii=False)) + "\n")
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
    # v3 W4：权威引擎委托状态（engine_mode='delegate' 时填充）。
    engine_mode: str = "legacy"
    style: str = "term"
    round_no: int = 1
    lineage_id: str = ""
    resume_from: str = ""
    prev_changes: list[dict[str, Any]] = field(default_factory=list)
    e_lines: list[str] = field(default_factory=list)
    e_cues: list[Any] = field(default_factory=list)
    e_crlf: bool = False
    e_bom: bool = False
    rules_state: dict[str, Any] = field(default_factory=dict)
    # v3 W7：SUMMARY 只读会话——commit 硬拒，字幕零改动。
    read_only: bool = False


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
        if session.engine_mode == "delegate":
            errors.extend(delegate_validate(session, cue, text))
        normalized.append({"cueIndex": index, "text": text})
    return normalized, errors


def tool_result(data: Any, text: str | None = None, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": text if text is not None else json.dumps(data, ensure_ascii=False)}],
        "structuredContent": {"ok": not is_error, "data": data},
        "isError": is_error,
    }


# ============================ v3 W4：权威引擎委托 ============================


def require_adapter() -> Any:
    if engine_adapter is None or not engine_adapter.available():
        detail = engine_adapter.status()["error"] if engine_adapter else "calib_engine_adapter 模块缺失"
        raise RuntimeError(f"权威引擎不可用：{detail}")
    return engine_adapter


def engine_cue_of(session: Session, index: int) -> Any:
    for cue in session.e_cues:
        if str(cue.num) == str(index):
            return cue
    return None


def zh_text_of(engine_cue: Any, full_text: str) -> str:
    """整条文本 → 引擎中文行文本（按引擎行位置提取；布局以引擎为准）。"""
    lines = full_text.split("\n")
    return "\n".join(lines[idx - engine_cue.start] for idx in engine_cue.zh_indices if 0 <= idx - engine_cue.start < len(lines))


def delegate_validate(session: Session, cue: Cue, text: str) -> list[str]:
    """引擎证据校验（term→validate_change / rewrite→validate_rewrite）+ 布局约定。

    smart（权威引擎 calibrate 语义）：本 cue 中文行命中错形 ⇒ term；
    hot==0 且双语带参考行 ⇒ 改派 rewrite；否则 term。
    """
    adapter = require_adapter()
    e_cue = engine_cue_of(session, cue.index)
    if e_cue is None:
        return [f"cue {cue.index} 引擎布局缺失"]
    if not e_cue.zh_indices:
        return [f"cue {cue.index} 无中文行（单行/纯参考），引擎约定不覆盖"]
    state = session.rules_state
    old_zh = "\n".join(e_cue.zh_lines or [])
    new_zh = zh_text_of(e_cue, text)
    style = session.style
    if style == "smart":
        hits = [w for w, c in state.get("rules", []) if w in old_zh and w != c]
        style = "term" if hits else ("rewrite" if (e_cue.ref_line or "") else "term")
    if style == "rewrite":
        # 知识库里「错形 → 官方名」的右侧就是有据可查的官方写法；
        # rewrite 校验必须带上，否则 Noxius Blaze 这类官方英文名会被当成「私自塞英文」拒绝。
        evidence = [{"right": c} for _, c in state.get("rules", []) if c]
        verdict = adapter.validate_rewrite(
            old_zh, new_zh, state.get("rules", []), state.get("excludes", []),
            state.get("canonicals", set()), ref_line=e_cue.ref_line or "", evidence=evidence
        )
    else:
        verdict = adapter.validate_change(
            old_zh, new_zh, state.get("rules", []), state.get("excludes", []),
            state.get("canonicals", set()), ref_line=e_cue.ref_line or ""
        )
    if not verdict["ok"]:
        return [f"cue {cue.index} 引擎校验拒绝：{verdict['reason']}"]
    return []


def tool_error(message: str) -> dict[str, Any]:
    return tool_result({"error": message}, message, True)


def check_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("只允许 http/https")
    host = (parsed.hostname or "").lower()
    if not host or host in PRIVATE_HOSTS:
        raise ValueError("禁止访问本机/空主机")
    # v3 W8.3：域白名单（VT_WEB_FETCH_ALLOW，逗号分隔；后缀匹配）。未配置时不额外限制公网域。
    allow = [item.strip().lower() for item in os.environ.get("VT_WEB_FETCH_ALLOW", "").split(",") if item.strip()]
    if allow and not any(host == domain or host.endswith("." + domain) for domain in allow):
        raise ValueError(f"域不在白名单：{host}")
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


def _kb_files() -> list[Path]:
    found: list[Path] = []
    for env_name in ("VT_CALIB_KB", "VT_LEARNED_KB"):
        value = os.environ.get(env_name)
        if value:
            for part in str(value).split(os.pathsep):
                if part and Path(part).is_file():
                    found.append(Path(part))
    root = os.environ.get("VT_PYTHON_ROOT")
    if root:
        for rel in ("subtitle_learned_kb.json", os.path.join("data", "calib_sync_kb_base.json")):
            candidate = Path(root) / rel
            if candidate.is_file():
                found.append(candidate)
    data_dir = os.environ.get("VT_CALIB_DATA_DIR")
    if data_dir:
        for rel in ("subtitle_learned_kb.json", "calib_sync_kb_base.json"):
            candidate = Path(data_dir) / rel
            if candidate.is_file():
                found.append(candidate)
    unique: list[Path] = []
    for item in found:
        if item not in unique:
            unique.append(item)
    return unique


_KB_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}


def _kb_entries(path: Path) -> list[dict[str, Any]]:
    try:
        stamp = path.stat().st_mtime
    except OSError:
        return []
    cached = _KB_CACHE.get(str(path))
    if cached and cached[0] == stamp:
        return cached[1]
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    raw: Any = payload
    if isinstance(payload, dict):
        raw = payload.get("candidates") or payload.get("entries") or []
    entries: list[dict[str, Any]] = []
    if isinstance(raw, dict):
        raw = list(raw.values())
    if isinstance(raw, list):
        for entry in raw:
            if isinstance(entry, dict) and (entry.get("wrong") or entry.get("from")):
                entries.append(entry)
    _KB_CACHE[str(path)] = (stamp, entries)
    return entries


def kb_glossary(lines: list[str], mode: str, limit: int = 40) -> dict[str, Any]:
    """把校准库里命中的「错形 → 官方名」热规则挑给块上下文（legacy 会话也生效）。"""
    hay = "\n".join(lines)
    if not hay.strip():
        return {"terms": [], "source": None, "total": 0, "hits": 0}
    picked: dict[str, dict[str, Any]] = {}
    source: str | None = None
    total = 0
    for path in _kb_files():
        entries = _kb_entries(path)
        if entries:
            total = max(total, len(entries))
            source = source or str(path)
        for entry in entries:
            wrong = str(entry.get("wrong") or entry.get("from") or "").strip()
            right = str(entry.get("right") or entry.get("to") or entry.get("canonical") or "").strip()
            if len(wrong) < 2 or not right or wrong == right:
                continue
            # 两个字的通用词（如「主题→动机」）跨片套用风险太大：只收长片段或高置信高频条目。
            count = int(entry.get("count") or 0)
            if len(wrong) < 4 and not (count >= 3 and entry.get("sync")):
                continue
            if any(ch in wrong for ch in "，。！？；：、…") and len(wrong) < 6:
                continue
            status = str(entry.get("status") or "confirmed").lower()
            if status in ("pending", "rejected", "candidate"):
                continue
            entry_modes = entry.get("mode")
            if entry_modes and mode and mode not in str(entry_modes):
                continue
            if wrong not in hay:
                continue
            current = picked.get(wrong)
            if current is None or int(entry.get("count") or 0) > int(current.get("count") or 0):
                picked[wrong] = {"wrong": wrong, "right": right, "count": int(entry.get("count") or 1)}
    terms = sorted(picked.values(), key=lambda item: (-len(item["wrong"]), -item["count"]))[:limit]
    return {"terms": terms, "source": source, "total": total, "hits": len(terms)}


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
        elif isinstance(payload, dict) and isinstance(payload.get("candidates"), dict):
            # 学习库正文：{"candidates": {"mode|错形": {wrong,right,status,count}}}
            for key, entry in payload["candidates"].items():
                if not isinstance(entry, dict):
                    continue
                text = json.dumps(entry, ensure_ascii=False)
                if query.lower() in text.lower() or query.lower() in str(key).lower():
                    matches.append(entry)
        if matches:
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
        "description": "打开一个校准会话：读取 SRT、记录模式与工作目录。engine='delegate' 时委托权威引擎（规则/校验/重建），style 决定证据校验口径，round/resumeFrom/prevChanges 支持多轮。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sourcePath": {"type": "string"},
                "mode": {"type": "string"},
                "workDir": {"type": "string"},
                "chunkSize": {"type": "integer"},
                "engine": {"type": "string", "enum": ["legacy", "delegate"]},
                "style": {"type": "string", "enum": ["term", "rewrite", "smart"]},
                "round": {"type": "integer"},
                "resumeFrom": {"type": "string"},
                "prevChanges": {"type": "array"},
                "lineageId": {"type": "string"},
                "readOnly": {"type": "boolean"},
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
    {
        "name": "calib_consistency",
        "description": "全片跨 cue 一致性终检（书名号断裂/相邻边界重复/同源异译），报告-only，不改产物。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_audit",
        "description": "二校全片残留审计：terms=仍含已知错形且未出现官方名的 cue；omission=疑似漏译（空/无中文/与英文相同/英文长中文过短/ERROR 标记）。只报告，不改产物。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "checks": {"type": "array", "items": {"type": "string", "enum": ["terms", "omission"]}},
                "limit": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_meta",
        "description": "片源档案（SUMMARY）：action='prompt' 返回权威提示词（标题≤30字/正好10标签/official_terms/script_suggestions）；action='finalize' 把模型 JSON 做确定性解析与 tag 佐证过滤。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "action": {"type": "string", "enum": ["prompt", "finalize"]},
                "raw": {"type": "string"},
                "origTitle": {"type": "string"},
                "roundNo": {"type": "integer"},
                "contextTokens": {"type": "integer"},
            },
            "required": ["sessionId", "action"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_kb_candidates",
        "description": "从已采纳改动提取「疑似新错形→官方名」学习候选（只产出、不自动入库）。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "verifiedEvidence": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_kb_promote",
        "description": "显式 promote：把高置信学习候选固化进权威学习库（置信门槛+去重+原子写入+失败回滚）。不自动调用。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kbPath": {"type": "string"},
                "entries": {"type": "array", "items": {"type": "object"}},
                "minConfidence": {"type": "number"},
            },
            "required": ["kbPath", "entries"],
            "additionalProperties": False,
        },
    },
    {
        "name": "srt_context",
        "description": "只读查看指定 cue 及相邻 cue 的当前文本（含已提交改动），用于跨 cue 一致性判断。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "cueIndex": {"type": "integer"}, "window": {"type": "integer"}},
            "required": ["sessionId", "cueIndex"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_check_candidate",
        "description": "干跑证据校验：检查一条候选改动能否通过权威引擎闸门（不提交、不改会话）。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "cueIndex": {"type": "integer"}, "text": {"type": "string"}},
            "required": ["sessionId", "cueIndex", "text"],
            "additionalProperties": False,
        },
    },
]


def call_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    try:
        if name == "calib_ping":
            payload = {"pong": True, "engine": "python", "python": platform.python_version(), "server": SERVER_VERSION}
            if engine_adapter is not None:
                payload["authorityEngine"] = engine_adapter.status()
            return tool_result(payload)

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
            engine_mode = str(arguments.get("engine") or "legacy").strip().lower()
            # 没选样式时按 smart：先按校准库热规则定名词，再对双语行做逐句改写；
            # 这样「术语库为空」不会退化成整块几乎不动的空校准。
            style = str(arguments.get("style") or "smart").strip().lower()
            if style not in ("term", "rewrite", "smart"):
                style = "smart"
            resume_from = str(arguments.get("resumeFrom") or "").strip()
            session = Session(
                session_id=session_id,
                mode=str(arguments["mode"]),
                source_path=source,
                work_dir=work_dir,
                cues=cues,
                source_text=text,
                eol=eol,
                source_hash=sha256_text(text),
                engine_mode=engine_mode,
                style=style,
                round_no=max(1, int(arguments.get("round") or 1)),
                lineage_id=str(arguments.get("lineageId") or ""),
                resume_from=resume_from,
                prev_changes=list(arguments.get("prevChanges") or []),
                read_only=bool(arguments.get("readOnly")) or max(1, int(arguments.get("round") or 1)) >= 3,
            )
            if engine_mode == "delegate":
                adapter = require_adapter()
                # 起点语义（权威引擎 calibrate 的 resume_from）：二校从一校产物起步，
                # 绝不从原始源重跑基线。不变量仍以原始源为基准。
                base = Path(resume_from) if resume_from else source
                if not base.exists():
                    raise ValueError(f"resumeFrom 起点不存在：{base}")
                parsed = adapter.parse(base)
                session.e_lines = parsed["lines"]
                session.e_cues = parsed["cues"]
                session.e_crlf = parsed["crlf"]
                session.e_bom = parsed["bom"]
                if resume_from:
                    base_text = base.read_text(encoding="utf-8-sig")
                    base_cues, base_eol = parse_srt(base_text)
                    if base_cues:
                        session.cues = base_cues
                        session.eol = base_eol
                session.rules_state = adapter.build_rules(session.mode)
            SESSIONS[session_id] = session
            payload: dict[str, Any] = {
                "sessionId": session_id, "mode": session.mode, "cueCount": len(session.cues),
                "sourceHash": session.source_hash, "workDir": str(work_dir),
                "engine": engine_mode, "style": session.style, "round": session.round_no,
            }
            if engine_mode == "delegate":
                payload["rulesStats"] = session.rules_state.get("stats", {})
                payload["resumeFrom"] = resume_from or None
            return tool_result(payload)

        if name == "calib_session_close":
            session = require_session(arguments)
            SESSIONS.pop(session.session_id, None)
            return tool_result({"closed": True, "sessionId": session.session_id})

        if name == "calib_plan":
            session = require_session(arguments)
            max_cues = int(arguments.get("maxCues") or 40)
            max_chars = int(arguments.get("maxChars") or 6000)
            if session.engine_mode == "delegate":
                adapter = require_adapter()
                by_num = {str(cue.index): cue for cue in session.cues}
                groups = adapter.plan(session.e_cues, max_cues, max_chars)
                chunks = []
                for group in groups:
                    cues = [by_num[num] for num in group if num in by_num]
                    if cues:
                        chunks.append(make_chunk(session, cues))
                session.chunks = chunks
            else:
                session.chunks = build_chunks(session, max_cues, max_chars)
            for index, chunk in enumerate(session.chunks, 1):
                chunk["chunkId"] = f"chunk-{index:03d}"
            return tool_result({"sessionId": session.session_id, "chunks": session.chunks, "count": len(session.chunks)})

        if name == "calib_chunk_context":
            session = require_session(arguments)
            chunk = chunk_of(session, str(arguments["chunkId"]))
            cues = [
                {"cueIndex": cue.index, "timing": cue.timing, "lines": session.committed.get(cue.index, "\n".join(cue.text_lines)).split("\n")}
                for cue in session.cues
                if chunk["startIndex"] <= cue.index <= chunk["endIndex"]
            ]
            payload: dict[str, Any] = {
                "sessionId": session.session_id,
                "chunkId": chunk["chunkId"],
                "mode": session.mode,
                "cues": cues,
                "glossary": [],
                "kb": {},
                "validationToken": validation_token(session, chunk),
                "engine": session.engine_mode,
            }
            if session.engine_mode == "delegate":
                adapter = require_adapter()
                state = session.rules_state
                e_chunk = [c for c in session.e_cues if chunk["startIndex"] <= int(c.num) <= chunk["endIndex"]]
                selected = adapter.chunk_rules(state.get("rules", []), state.get("canonicals", set()), adapter.cue_tuples(e_chunk))
                payload["glossary"] = selected["glossary"]
                payload["rulesText"] = selected["rulesText"]
                payload["rulesHot"] = selected["hot"]
                payload["rulesStats"] = state.get("stats", {})
                payload["style"] = session.style
                if session.style == "smart":
                    has_ref = any((c.ref_line or "") for c in e_chunk)
                    payload["styleEffective"] = "term" if selected["hot"] > 0 else ("rewrite" if has_ref else "term")
                payload["round"] = session.round_no
                payload["lineageId"] = session.lineage_id or None
                payload["prevChanges"] = [
                    p for p in session.prev_changes
                    if chunk["startIndex"] <= int(p.get("cueIndex") or -1) <= chunk["endIndex"]
                ]
            else:
                # legacy 会话也要吃校准库：按块内正文命中「错形 → 官方名」热规则。
                kb = kb_glossary([line for cue in cues for line in cue["lines"]], session.mode)
                payload["glossary"] = [f'{term["wrong"]} → {term["right"]}' for term in kb["terms"]]
                payload["kb"] = {"source": kb["source"], "total": kb["total"], "hits": kb["hits"]}
                payload["style"] = session.style
                payload["round"] = session.round_no
            return tool_result(payload)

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
            session_id = str(arguments.get("sessionId") or "")
            if session_id and session_id in SESSIONS:
                session = SESSIONS[session_id]
                if session.engine_mode == "delegate" and not errors:
                    adapter = require_adapter()
                    state = session.rules_state
                    verdict = adapter.validate_rewrite(
                        original, rewritten, state.get("rules", []), state.get("excludes", []),
                        state.get("canonicals", set()),
                        evidence=[{"right": c} for _, c in state.get("rules", []) if c]
                    )
                    if not verdict["ok"]:
                        errors.append(f"引擎校验拒绝：{verdict['reason']}")
            return tool_result({"ok": not errors, "errors": errors})

        if name == "calib_commit_chunk":
            session = require_session(arguments)
            if session.read_only:
                return tool_error("只读会话（SUMMARY）禁止 commit：字幕零改动")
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
            if session.engine_mode == "delegate":
                adapter = require_adapter()
                mapping = adapter.zh_mapping(session.e_cues, session.committed)
                text = adapter.rebuild(session.e_lines, session.e_cues, mapping, session.e_crlf, session.e_bom)
            else:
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
            if session.engine_mode == "delegate":
                adapter = require_adapter()
                raw = out.read_bytes()
                if raw.startswith(b"\xef\xbb\xbf") != session.e_bom:
                    errors.append("BOM 与源不一致")
                if (b"\r\n" in raw) != session.e_crlf:
                    errors.append("CRLF 与源不一致")
                out_parsed = adapter.parse(out)
                # 逐字节铁律：中文行以外的所有行必须与起点完全一致。
                src_lines = session.e_lines
                out_lines = out_parsed["lines"]
                if len(src_lines) != len(out_lines):
                    errors.append(f"总行数不一致：{len(src_lines)} → {len(out_lines)}")
                else:
                    zh_positions = {idx for cue in session.e_cues for idx in cue.zh_indices}
                    for idx, (a, b) in enumerate(zip(src_lines, out_lines)):
                        if idx not in zh_positions and a != b:
                            errors.append(f"第 {idx + 1} 行非中文行被改动")
                            break
            return tool_result({"ok": not errors, "errors": errors, "outputPath": str(out), "sha256": sha256_text(out_text)})

        if name == "kb_lookup":
            payload = kb_lookup(str(arguments["query"]), str(arguments.get("mode") or ""), int(arguments.get("limit") or 10))
            # v3 W4：权威引擎对象级实体补充检索（canonical/variants 命中），与学习库并集。
            if engine_adapter is not None and engine_adapter.available():
                try:
                    query = str(arguments["query"]).lower()
                    mode_key = engine_adapter.mode_key_of(str(arguments.get("mode") or ""))
                    hits = []
                    for entity in engine_adapter.entities(mode_key):
                        canonical = str(entity.get("canonical") or "")
                        variants = [str(v) for v in (entity.get("variants") or [])]
                        if query and (query in canonical.lower() or any(query in v.lower() for v in variants)):
                            hits.append({"canonical": canonical, "variants": variants[:8], "modes": entity.get("modes") or [], "source": "authoritative-kb"})
                    if hits:
                        payload["entityMatches"] = hits[: int(arguments.get("limit") or 10)]
                except Exception as exc:  # noqa: BLE001 - 实体检索失败不影响学习库结果
                    payload["entityError"] = str(exc)[:200]
            return tool_result(payload)

        if name == "web_search":
            endpoint = os.environ.get("VT_WEB_SEARCH_URL")
            if endpoint:
                url = f"{endpoint}?q={urllib.parse.quote(str(arguments['query']))}&limit={int(arguments.get('limit') or 5)}"
                payload = web_fetch(url)
                return tool_result({"query": arguments["query"], "raw": payload["text"][:20000], "configured": True})
            # v3 W4：委托权威引擎 calib_web_agent（BWIKI/官方站检索链，免配置）。
            if engine_adapter is not None and engine_adapter.available():
                tools = engine_adapter.web_tools()
                if tools is not None:
                    structured = tools["search_structured"](str(arguments["query"]))
                    results = structured[: int(arguments.get("limit") or 5)]
                    return tool_result({"query": arguments["query"], "results": results, "configured": True, "source": "calib_web_agent"})
            return tool_result({"query": arguments["query"], "results": [], "configured": False, "note": "VT_WEB_SEARCH_URL 未配置且权威引擎检索不可用"})

        if name == "web_fetch":
            return tool_result(web_fetch(str(arguments["url"])))

        if name == "media_audio_evidence":
            return tool_result(media_evidence("audio", arguments))

        if name == "media_frame_evidence":
            return tool_result(media_evidence("frame", arguments))

        if name == "calib_consistency":
            session = require_session(arguments)
            if session.engine_mode != "delegate":
                return tool_error("calib_consistency 需要 delegate 会话（engine='delegate'）")
            adapter = require_adapter()
            mapping = adapter.zh_mapping(session.e_cues, session.committed)
            findings = adapter.consistency(session.e_cues, mapping)
            return tool_result({"sessionId": session.session_id, "findings": findings, "count": len(findings)})

        if name == "calib_audit":
            session = require_session(arguments)
            if session.engine_mode != "delegate":
                return tool_error("calib_audit 需要 delegate 会话（engine='delegate'）")
            adapter = require_adapter()
            checks = arguments.get("checks") or ["terms", "omission"]
            limit = max(1, min(int(arguments.get("limit") or 200), 500))
            findings: list[dict[str, Any]] = []
            if "terms" in checks:
                findings.extend(adapter.audit_terms(session.e_cues, session.committed, session.rules_state))
            if "omission" in checks:
                findings.extend(adapter.audit_omission(session.e_cues, session.committed))
            return tool_result({
                "sessionId": session.session_id,
                "findings": findings[:limit],
                "count": len(findings),
                "checks": checks,
            })

        if name == "calib_meta":
            session = require_session(arguments)
            if session.engine_mode != "delegate":
                return tool_error("calib_meta 需要 delegate 会话（engine='delegate'）")
            adapter = require_adapter()
            action = str(arguments.get("action") or "prompt")
            orig_title = str(arguments.get("origTitle") or "")
            round_no = int(arguments.get("roundNo") or session.round_no)
            if action == "prompt":
                sample = adapter.meta_sample(session.e_cues, int(arguments.get("contextTokens") or 1000000))
                sample_text = "\n".join(f"{n}\t{zh}\t{en}" for n, zh, en in sample)
                accepted = [
                    (str(num), "\n".join(cue.text_lines), session.committed.get(int(num), ""))
                    for cue in session.cues
                    if int(cue.index) in session.committed
                    for num in [cue.index]
                ]
                prompt = adapter.meta_prompt(
                    session.mode, str(session.source_path), sample_text, accepted,
                    round_no=round_no, tag_count=10, orig_title=orig_title
                )
                return tool_result({"sessionId": session.session_id, "action": "prompt", "prompt": prompt, "sampleCount": len(sample)})
            if action == "finalize":
                raw = str(arguments.get("raw") or "")
                meta = adapter.meta_finalize(raw, session.e_cues, orig_title=orig_title, tag_count=10)
                return tool_result({"sessionId": session.session_id, "action": "finalize", "meta": meta})
            return tool_error(f"未知 calib_meta action：{action}")

        if name == "calib_kb_candidates":
            session = require_session(arguments)
            if session.engine_mode != "delegate":
                return tool_error("calib_kb_candidates 需要 delegate 会话（engine='delegate'）")
            adapter = require_adapter()
            candidates = adapter.kb_candidates(
                session.e_cues, session.committed,
                session.rules_state.get("canonicals", set()),
                verified_evidence=str(arguments.get("verifiedEvidence") or ""),
            )
            return tool_result({"sessionId": session.session_id, "candidates": candidates, "count": len(candidates), "note": "候选只产出，不自动入库"})

        if name == "calib_kb_promote":
            adapter = require_adapter()
            result = adapter.promote_candidates(
                str(arguments["kbPath"]),
                list(arguments.get("entries") or []),
                min_confidence=float(arguments.get("minConfidence") or 0.85),
            )
            return tool_result(result)

        if name == "srt_context":
            session = require_session(arguments)
            index = int(arguments["cueIndex"])
            window = max(0, min(10, int(arguments.get("window") or 2)))
            cues = [
                {"cueIndex": cue.index, "timing": cue.timing,
                 "lines": session.committed.get(cue.index, "\n".join(cue.text_lines)).split("\n")}
                for cue in session.cues
                if abs(cue.index - index) <= window
            ]
            if not any(c["cueIndex"] == index for c in cues):
                return tool_error(f"cue {index} 不存在")
            return tool_result({"sessionId": session.session_id, "cueIndex": index, "window": window, "cues": cues})

        if name == "calib_check_candidate":
            session = require_session(arguments)
            if session.engine_mode != "delegate":
                return tool_error("calib_check_candidate 需要 delegate 会话（engine='delegate'）")
            index = int(arguments["cueIndex"])
            cue = next((c for c in session.cues if c.index == index), None)
            if cue is None:
                return tool_error(f"cue {index} 不存在")
            text = str(arguments["text"])
            source_lines = "\n".join(cue.text_lines).split("\n")
            new_lines = text.split("\n")
            errors: list[str] = []
            if len(source_lines) != len(new_lines):
                errors.append(f"行数变化：{len(source_lines)} → {len(new_lines)}")
            for line_index, (source_line, new_line) in enumerate(zip(source_lines, new_lines)):
                if is_english_line(source_line) and source_line.strip() != new_line.strip():
                    errors.append(f"第 {line_index + 1} 行为英文参考行，禁止改动")
            if not errors:
                errors.extend(delegate_validate(session, cue, text))
            return tool_result({"sessionId": session.session_id, "cueIndex": index, "ok": not errors, "errors": errors, "dryRun": True})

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


def _read_json_file(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
        return value if isinstance(value, dict) else {}
    except Exception:  # noqa: BLE001 - 配置缺失按未配置处理
        return {}


def _redact_secret(text: str) -> str:
    return re.sub(r"sk-[A-Za-z0-9_-]{8,}", "sk-***", text or "")


def _load_llm_config(data_dir: str) -> dict[str, Any]:
    """读取 Python 设置服务的唯一配置源；密钥只留在本进程内。"""
    base = Path(data_dir) if data_dir else None
    ai = _read_json_file(base / "ai_config.json") if base else {}
    credentials = _read_json_file(base / "credentials.json") if base else {}
    enabled = ai.get("enabled")
    if enabled is False:
        raise RuntimeError("AI 已在设置中关闭，CalibAgent 需要启用 AI 才能执行")
    base_url = os.environ.get("VT_CALIB_LLM_BASE_URL") or str(ai.get("base_url") or ai.get("vision_base_url") or "").strip()
    model = os.environ.get("VT_CALIB_LLM_MODEL") or str(ai.get("model") or ai.get("vision_model") or "").strip()
    api_key = (
        os.environ.get("VT_CALIB_LLM_API_KEY")
        or str(credentials.get("api_key") or credentials.get("secret") or ai.get("api_key") or "").strip()
    )
    if not base_url:
        raise RuntimeError("未找到 AI 接口地址：请在设置页填写并保存 AI 配置")
    if not model:
        raise RuntimeError("未找到 AI 模型：请在设置页选择文本模型")
    if not api_key:
        raise RuntimeError("未找到 AI API Key：请在设置页填写并保存")
    return {"base_url": base_url.rstrip("/"), "model": model, "api_key": api_key, "config": ai}


def _chat_endpoint(base_url: str) -> str:
    if base_url.endswith("/chat/completions"):
        return base_url
    return base_url + "/chat/completions"


def _llm_chat(argv: list[str]) -> int:
    data_dir = ""
    for index, arg in enumerate(argv):
        if arg == "--data-dir" and index + 1 < len(argv):
            data_dir = argv[index + 1]
    try:
        request = json.load(sys.stdin)
        if not isinstance(request, dict):
            raise RuntimeError("stdin 必须是 JSON 对象")
        messages = request.get("messages")
        if not isinstance(messages, list) or not messages:
            raise RuntimeError("messages 不能为空")
        # 提示词里若混入孤立代理字符，后面 body.encode('utf-8') 会直接抛
        # surrogates not allowed 并让整个作业失败；这里先按替换字符清洗。
        messages = [
            {
                "role": str(item.get("role") or "user"),
                "content": _scrub_text(str(item.get("content") or "")),
            }
            if isinstance(item, dict)
            else item
            for item in messages
        ]
        config = _load_llm_config(data_dir)
        max_tokens = int(request.get("maxTokens") or config["config"].get("calib_max_tokens") or 8192)
        max_tokens = max(512, min(32768, max_tokens))
        temperature = float(request.get("temperature", 0.2))
        temperature = max(0.0, min(1.0, temperature))
        timeout_ms = int(os.environ.get("VT_CALIB_LLM_TIMEOUT_MS") or 180000)
        timeout_s = max(30.0, min(300.0, timeout_ms / 1000.0))
        conf = config["config"] if isinstance(config.get("config"), dict) else {}
        env_thinking = os.environ.get("VT_CALIB_LLM_THINKING")
        thinking = request.get("thinking")
        if thinking is None and env_thinking is not None:
            thinking = env_thinking.strip().lower() not in ("0", "false", "off", "no")
        if thinking is None:
            thinking = bool(conf.get("calib_thinking", False))
        thinking = bool(thinking)
        effort = str(
            os.environ.get("VT_CALIB_LLM_EFFORT") or request.get("effort") or conf.get("calib_reasoning_effort") or ""
        ).strip().lower()
        # 接口只认 low/medium/high；xhigh/max 归到 high，空值不传。
        if effort not in ("low", "medium", "high"):
            effort = "high" if effort in ("xhigh", "max") else ""
        base_body: dict[str, Any] = {
            "model": config["model"],
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
        }
        body_obj = dict(base_body)
        if thinking:
            # 兼容模式（DashScope 系）用 enable_thinking；仍不支持时下一次请求去掉它重试。
            body_obj["enable_thinking"] = True
            if effort in ("low", "medium", "high"):
                body_obj["reasoning_effort"] = effort
        body = json.dumps(body_obj, ensure_ascii=False).encode("utf-8")
        def post(raw_body: bytes) -> dict[str, Any]:
            req = urllib.request.Request(
                _chat_endpoint(config["base_url"]),
                data=raw_body,
                method="POST",
                headers={
                    "Content-Type": "application/json; charset=utf-8",
                    "Authorization": "Bearer " + config["api_key"],
                },
            )
            with urllib.request.urlopen(req, timeout=timeout_s) as response:  # noqa: S310 - 用户配置的 AI 端点
                return json.loads(response.read().decode("utf-8"))

        try:
            payload = post(body)
        except urllib.error.HTTPError as exc:
            detail = _redact_secret(exc.read().decode("utf-8", "replace"))[:300]
            # 端点不认思考参数时退回普通请求，不让一个可选开关把整个作业打死。
            if thinking and exc.code in (400, 422):
                payload = post(json.dumps(base_body, ensure_ascii=False).encode("utf-8"))
                thinking = False
            else:
                raise RuntimeError(f"LLM HTTP {exc.code}：{detail}") from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(f"LLM 连接失败：{exc.reason}") from exc
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            raise RuntimeError("LLM 接口报错：" + _redact_secret(str(payload["error"].get("message") or ""))[:300])
        choices = payload.get("choices") if isinstance(payload, dict) else None
        choice = choices[0] if isinstance(choices, list) and choices else {}
        message = choice.get("message") if isinstance(choice, dict) else {}
        content = str((message or {}).get("content") or "").strip()
        reasoning_text = str((message or {}).get("reasoning_content") or "").strip()
        if not content:
            finish = choice.get("finish_reason") if isinstance(choice, dict) else "unknown"
            raise RuntimeError(f"LLM 返回空内容（finish_reason={finish}，reasoning_chars={len(reasoning_text)}）")
        # 回包带上真正使用的模型、用量与思考链：主进程据此打日志，避免「日志报的模型」和「实际调的模型」两张皮。
        usage = payload.get("usage") if isinstance(payload, dict) else None
        send(
            {
                "ok": True,
                "content": content,
                "model": config["model"],
                "thinking": thinking,
                "reasoning": _scrub_text(reasoning_text),
                "usage": usage if isinstance(usage, dict) else None,
            }
        )
        return 0
    except Exception as exc:  # noqa: BLE001 - 统一回结构化错误，不泄漏密钥
        send({"ok": False, "error": _redact_secret(str(exc))})
        return 1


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
    _force_utf8_stdio()
    if "--llm-chat" in sys.argv:
        raise SystemExit(_llm_chat(sys.argv[1:]))
    raise SystemExit(main())
