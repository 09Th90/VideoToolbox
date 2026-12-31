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

import base64
import hashlib
import importlib.util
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

# v1.3：追加式 cue 级修订账本（唯一权威状态 + 回滚 + 原子输出）。
import calib_ledger as ledger_mod

CJK_RE = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")
LATIN_RE = re.compile(r"[A-Za-z]")
# 中文/全角标点：纯拉丁中文行（如「Wooling。」「Exorder。」）靠它识别，与权威引擎
# calib_core.text._split_cue_text 的中文标点兜底口径一致；不含全角空格/字母/数字。
ZH_PUNCT_RE = re.compile(r"[\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]")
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
    if not text or CJK_RE.search(text) or ZH_PUNCT_RE.search(text):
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
    # v1.3：修订账本与基线 hash。
    ledger: Any = None
    base_hash: str = ""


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


def render_srt_from_map(session: Session, committed_map: dict[int, str]) -> str:
    blocks: list[str] = []
    for cue in session.cues:
        lines = committed_map.get(cue.index, None)
        text_lines = lines.split("\n") if isinstance(lines, str) else cue.text_lines
        blocks.append("\n".join([str(cue.index), cue.timing, *text_lines]))
    return (session.eol + session.eol).join(blocks) + session.eol


def render_srt(session: Session) -> str:
    return render_srt_from_map(session, session.committed)


def chunk_cue_indices(session: Session, chunk: dict[str, Any]) -> list[int]:
    start_i, end_i = int(chunk["startIndex"]), int(chunk["endIndex"])
    return [cue.index for cue in session.cues if start_i <= cue.index <= end_i]


def materialize_srt_text(session: Session, committed_map: dict[int, str]) -> str:
    if session.engine_mode == "delegate":
        adapter = require_adapter()
        mapping = adapter.zh_mapping(session.e_cues, committed_map)
        return adapter.rebuild(session.e_lines, session.e_cues, mapping, session.e_crlf, session.e_bom)
    return render_srt_from_map(session, committed_map)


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


MAX_OVERRIDES_PER_CHUNK = 3

SOFT_VIOLATION_CODES = {
    "canonical_lost",
    "latin_added",
    "length_growth",
    "line_width",
    "exclude_conflict",
    "residual_wrong_form",
}

_ENGINE_REASON_MAP = (
    ("改坏了官方名", "canonical_lost", "soft"),
    ("新增了原文没有的拉丁词", "latin_added", "soft"),
    ("改写后长度", "length_growth", "soft"),
    ("改写后行宽", "line_width", "soft"),
    ("命中负向排除", "exclude_conflict", "soft"),
    ("残留错形未替换", "residual_wrong_form", "soft"),
)


def _violation(code: str, message: str, severity: str = "hard", cue_index: int | None = None) -> dict[str, Any]:
    blocking = severity == "hard"
    return {
        "cueIndex": cue_index,
        "code": code,
        "severity": severity,
        "blocking": blocking,
        "message": message,
        "overridden": False,
    }


def classify_engine_reason(reason: str) -> tuple[str, str]:
    """引擎参考意见 → (code, severity)。所有引擎语义意见均为非阻断建议（soft）。"""
    text = (reason or "").strip()
    for prefix, code, _severity in _ENGINE_REASON_MAP:
        if text.startswith(prefix):
            return code, "soft"
    return "engine_suggestion", "soft"


def _normalize_overrides(
    items: list[dict[str, Any]] | None,
) -> tuple[dict[tuple[int, str], dict[str, str]], list[dict[str, Any]]]:
    """模型裁断证明：只接受 soft code、必须带理由与证据、单块最多 3 条。"""
    accepted: dict[tuple[int, str], dict[str, str]] = {}
    problems: list[dict[str, Any]] = []
    if not items:
        return accepted, problems
    if len(items) > MAX_OVERRIDES_PER_CHUNK:
        problems.append(
            _violation(
                "too_many_overrides",
                f"单块最多接受 {MAX_OVERRIDES_PER_CHUNK} 条模型裁断，收到 {len(items)} 条",
            )
        )
        return accepted, problems
    for item in items:
        try:
            cue_index = int(item.get("cueIndex"))
            code = str(item.get("code") or "").strip()
        except (TypeError, ValueError, AttributeError):
            problems.append(_violation("invalid_override", "裁断项需要整数 cueIndex 与 code"))
            continue
        justification = str(item.get("justification") or "").strip()
        evidence = str(item.get("evidence") or "").strip()
        if not justification or not evidence:
            problems.append(_violation("invalid_override", f"cue {cue_index} 的 {code} 裁断缺少理由或证据", "hard", cue_index))
            continue
        if code not in SOFT_VIOLATION_CODES:
            problems.append(_violation("invalid_override", f"cue {cue_index} 的 {code} 不允许模型裁断", "hard", cue_index))
            continue
        accepted[(cue_index, code)] = {"justification": justification, "evidence": evidence}
    return accepted, problems


def validate_changes(
    session: Session,
    chunk: dict[str, Any],
    changes: list[dict[str, Any]],
    accepted_overrides: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """返回 (结构化改动, 检查项)。只有结构性/文件完整性检查会 blocking；语义检查仅作建议。"""
    _ = accepted_overrides  # 兼容旧调用参数；不再需要模型为语义建议申领 override
    violations: list[dict[str, Any]] = []
    normalized: list[dict[str, Any]] = []
    by_index = {cue.index: cue for cue in session.cues}
    allowed = {cue.index for cue in session.cues if chunk["startIndex"] <= cue.index <= chunk["endIndex"]}
    seen: set[int] = set()
    for change in changes:
        try:
            index = int(change.get("cueIndex"))
            text = str(change.get("text") or "")
        except (TypeError, ValueError):
            violations.append(_violation("invalid_change", "change 需要整数 cueIndex 与字符串 text"))
            continue
        if index in seen:
            violations.append(_violation("duplicate_cue", f"cue {index} 重复提交", "hard", index))
            continue
        seen.add(index)
        cue = by_index.get(index)
        if cue is None:
            violations.append(_violation("unknown_cue", f"cue {index} 不存在", "hard", index))
            continue
        if index not in allowed:
            violations.append(_violation("cue_out_of_chunk", f"cue {index} 不属于 {chunk['chunkId']}", "hard", index))
            continue
        if not text.strip():
            violations.append(_violation("empty_text", f"cue {index} 文本为空", "hard", index))
            continue
        if "\r" in text:
            violations.append(_violation("carriage_return", f"cue {index} 不允许 CR", "hard", index))
            continue
        source_lines = cue.text_lines
        new_lines = text.split("\n")
        if len(new_lines) != len(source_lines):
            violations.append(
                _violation(
                    "line_count_changed",
                    f"cue {index} 行数变化：{len(source_lines)} → {len(new_lines)}",
                    "hard",
                    index,
                )
            )
            continue
        for line_index, (source_line, new_line) in enumerate(zip(source_lines, new_lines)):
            if is_english_line(source_line) and source_line.strip() != new_line.strip():
                violations.append(
                    _violation(
                        "english_line_changed",
                        f"cue {index} 第 {line_index + 1} 行为英文参考行，参考行需保持不变",
                        "hard",
                        index,
                    )
                )
        if session.engine_mode == "delegate":
            for code, severity, message in delegate_validate(session, cue, text):
                violations.append(_violation(code, message, severity, index))
        normalized.append({"cueIndex": index, "text": text})

    return normalized, violations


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


def delegate_validate(session: Session, cue: Cue, text: str) -> list[tuple[str, str, str]]:
    """引擎参考检查（term→validate_change / rewrite→validate_rewrite）+ 布局约定。

    smart（权威引擎 calibrate 语义）：本 cue 中文行命中错形 ⇒ term；
    hot==0 且双语带参考行 ⇒ 改派 rewrite；否则 term。
    返回 (code, severity, message)：引擎语义意见统一为 soft 建议，不阻断模型选择；
    布局缺失/无中文行属于文件结构边界，仍为 hard。
    """
    adapter = require_adapter()
    e_cue = engine_cue_of(session, cue.index)
    if e_cue is None:
        return [("engine_layout_missing", "hard", f"cue {cue.index} 引擎布局缺失")]
    if not e_cue.zh_indices:
        return [("engine_no_chinese", "hard", f"cue {cue.index} 无中文行（单行/纯参考），不覆盖")]
    state = session.rules_state
    old_zh = "\n".join(e_cue.zh_lines or [])
    new_zh = zh_text_of(e_cue, text)
    style = session.style
    if style == "smart":
        hits = [w for w, c in state.get("rules", []) if w in old_zh and w != c]
        style = "term" if hits else ("rewrite" if (e_cue.ref_line or "") else "term")
    if style == "rewrite":
        # 知识库里「错形 → 参考写法」的右侧作为参考证据传入，减少误报。
        evidence = [{"right": c} for _, c in state.get("rules", []) if c]
        # 源字幕英文参考行里本来就有的拉丁词，不算「新增」。
        if e_cue.ref_line:
            evidence.append({"right": e_cue.ref_line})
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
        code, severity = classify_engine_reason(str(verdict.get("reason") or ""))
        return [(code, severity, f"cue {cue.index} 参考建议：{verdict['reason']}")]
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


def _pipeline_work_roots() -> list[Path]:
    """应用流水线的任务工作区（VT_DATA_ROOT/data/pipeline_work 等）。

    流水线阶段（一校/二校）会把最终产物写到 ``<DATA_DIR>/pipeline_work/<job>/``，
    它与会话 workDir（lineage 轮次目录）不同；这里放行应用自己的流水线工作区，
    避免 ``calib_finalize`` 被 ``ensure_output_path`` 误判为路径越界。
    """
    data_root = str(os.environ.get("VT_DATA_ROOT") or "").strip()
    if not data_root:
        return []
    base = Path(data_root)
    candidates = [base / "data" / "pipeline_work", base / "pipeline_work"]
    roots: list[Path] = []
    for item in candidates:
        try:
            resolved = item.resolve()
        except OSError:
            continue
        if resolved.is_dir() and resolved not in roots:
            roots.append(resolved)
    return roots


def ensure_output_path(path: Path, session: "Session") -> Path:
    """输出/校验路径只能落在源文件目录、会话工作目录或应用流水线工作区，阻止任意路径写入。"""
    target = path.resolve()
    roots = [session.source_path.resolve().parent, session.work_dir.resolve()]
    roots.extend(_pipeline_work_roots())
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
_KB_PAYLOAD_CACHE: dict[str, tuple[float, Any]] = {}


def _kb_payload(path: Path) -> Any | None:
    """按 mtime 缓存 KB 原文；kb_lookup/热规则共用，避免每词重读 480KB。"""
    try:
        stamp = path.stat().st_mtime
    except OSError:
        return None
    cached = _KB_PAYLOAD_CACHE.get(str(path))
    if cached and cached[0] == stamp:
        return cached[1]
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    _KB_PAYLOAD_CACHE[str(path)] = (stamp, payload)
    return payload


def _kb_entries(path: Path) -> list[dict[str, Any]]:
    try:
        stamp = path.stat().st_mtime
    except OSError:
        return []
    cached = _KB_CACHE.get(str(path))
    if cached and cached[0] == stamp:
        return cached[1]
    payload = _kb_payload(path)
    if payload is None:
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


def _clean_mode_local(mode: str) -> str:
    raw = str(mode or "").strip()
    for _ in range(4):
        prev = raw
        raw = re.sub(r"^(?:DETECT=|MODE=)+", "", raw, flags=re.I).strip()
        if raw.startswith("--"):
            rest = raw[2:].strip()
            if rest.lower().startswith(("mode ", "mode=")):
                rest = re.sub(r"^mode[\s=]+", "", rest, flags=re.I).strip()
            raw = rest
        elif raw.lower().startswith(("mode ", "mode=")):
            raw = re.sub(r"^mode[\s=]+", "", raw, flags=re.I).strip()
        if raw == prev:
            break
    return raw


def _norm_mode_key(mode: str) -> str:
    """仅用于 KB 作用域匹配：把 'DETECT=bi' 等归一为 MODE_REGISTRY 键；不改会话身份字段。"""
    raw = _clean_mode_local(mode)
    if not raw:
        return ""
    if engine_adapter is not None and engine_adapter.available():
        try:
            return str(engine_adapter.mode_key_of(raw))
        except Exception:  # noqa: BLE001
            pass
    low = raw.lower()
    return {
        "wuwa-bi": "bi", "wuwa": "bi", "ww": "bi", "arknights": "ak",
        "pgren": "pgr-en", "akja": "ak-ja", "endobi": "endo-bi",
    }.get(low, low)


def _entry_mode_set(entry_modes: Any) -> set[str]:
    if entry_modes is None:
        return set()
    values: list[str] = []
    if isinstance(entry_modes, str):
        text = entry_modes.strip()
        if not text:
            return set()
        if text.startswith("["):
            try:
                parsed = json.loads(text)
                if isinstance(parsed, list):
                    values = [str(v) for v in parsed]
            except json.JSONDecodeError:
                pass
        if not values:
            values = re.findall(r"[A-Za-z0-9_-]+", text)
    elif isinstance(entry_modes, (list, tuple, set)):
        values = [str(v) for v in entry_modes]
    return {key for key in (_norm_mode_key(v) for v in values) if key}


def _learned_match_score(q: str, wrong: str, right: str) -> int:
    """2=精确, 1=次层词/子串, 0=不命中。只搜 wrong/right 字段，绝不对整条 JSON 元数据搜。"""
    q = str(q or "").strip()
    ql = q.casefold()
    if not ql:
        return 0
    wl, rl = wrong.strip().casefold(), right.strip().casefold()
    if ql in (wl, rl):
        return 2
    if len(q) < 2:
        return 0
    if re.search(r"[\u3400-\u9fff]", q):
        return 1 if any(ql in f.casefold() for f in (wrong, right) if f) else 0
    rx = re.compile(r"(?<![A-Za-z0-9])" + re.escape(q) + r"(?![A-Za-z0-9])", re.I)
    return 1 if any(rx.search(f) for f in (wrong, right) if f) else 0


def _search_learned_entries(q: str, mode_key: str, limit: int) -> tuple[list[dict[str, Any]], list[Path]]:
    paths = _kb_files()
    picked: dict[tuple[str, str], tuple[tuple[int, int, int], dict[str, Any]]] = {}
    for path in paths:
        for entry in _kb_entries(path):
            if not isinstance(entry, dict):
                continue
            wrong = str(entry.get("wrong") or entry.get("from") or "").strip()
            right = str(entry.get("right") or entry.get("to") or entry.get("canonical") or "").strip()
            if not wrong and not right:
                continue
            status = str(entry.get("status") or "confirmed").lower()
            if status in ("pending", "rejected"):
                continue
            modes = _entry_mode_set(entry.get("mode"))
            if modes and mode_key and mode_key not in modes:
                continue
            score = _learned_match_score(q, wrong, right)
            if score <= 0:
                continue
            rank = (score, 1 if status == "candidate" else 0, int(entry.get("count") or 0))
            dedupe_key = (wrong, right)
            prev = picked.get(dedupe_key)
            if prev is None or rank > prev[0]:
                picked[dedupe_key] = (rank, entry)
    ranked = sorted(picked.values(), key=lambda item: (-item[0][0], -item[0][1], -item[0][2]))
    return [entry for _rank, entry in ranked[:limit]], paths


def _entity_match_fields(entity: dict[str, Any]) -> dict[str, Any]:
    canonical = str(entity.get("canonical") or "").strip()
    en_raw = str(entity.get("en") or "").strip()
    en_parts = [p.strip() for p in re.split(r"[/,;]", en_raw) if p.strip()]
    return {
        "canonical": canonical,
        "en": en_raw,
        "en_parts": en_parts,
        "ja": str(entity.get("ja") or "").strip(),
        "ko": str(entity.get("ko") or "").strip(),
        "aliases": [str(v).strip() for v in (entity.get("aliases") or []) if str(v).strip()],
        "variants": [str(v).strip() for v in (entity.get("variants") or []) if str(v).strip()],
    }


def _entity_matches(query: str, limit: int, ents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """权威实体精确匹配（canonical/en/ja/ko/aliases/variants 归一相等），禁用子串（Ru 不撞 Rustbound）。"""
    q = str(query or "").strip()
    ql = q.casefold()
    if not ql or not ents:
        return []
    hits: list[tuple[tuple[int, str], dict[str, Any]]] = []
    for entity in ents:
        if not isinstance(entity, dict):
            continue
        fields = _entity_match_fields(entity)
        exact_values = [
            fields["canonical"], fields["en"], fields["ja"], fields["ko"],
            *fields["en_parts"], *fields["aliases"], *fields["variants"],
        ]
        if not any(v and v.casefold() == ql for v in exact_values):
            continue
        canonical = fields["canonical"]
        item = {
            "canonical": canonical,
            "en": fields["en"],
            "ja": fields["ja"],
            "ko": fields["ko"],
            "aliases": fields["aliases"],
            "category": entity.get("category") or "",
            "parent": entity.get("parent") or "",
            "variants": fields["variants"],
            "modes": entity.get("modes") or [],
            "note": entity.get("note") or "",
            "source": "authoritative-kb",
            "matchKind": "exact",
        }
        hits.append(((0 if canonical.casefold() == ql else 1, canonical), item))
    hits.sort(key=lambda pair: pair[0])
    return [item for _rank, item in hits[: max(1, int(limit or 10))]]


_PRESCAN_ALT_CACHE: dict[str, tuple[Any, dict[str, list[str]]]] = {}
_PRESCAN_STOP = {"the", "and", "for", "you", "your", "with", "this", "that", "from", "into", "have", "will", "game", "music"}


def _prescan_alt_table(mode_key: str, ents: list[dict[str, Any]]) -> tuple[Any, dict[str, list[str]]]:
    if mode_key in _PRESCAN_ALT_CACHE:
        return _PRESCAN_ALT_CACHE[mode_key]
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for entity in ents:
        if not isinstance(entity, dict):
            continue
        canon = str(entity.get("canonical") or "").strip()
        if not canon:
            continue
        fields = _entity_match_fields(entity)
        candidates: list[str] = []
        if fields["en"]:
            candidates.append(fields["en"])
        candidates.extend(fields["en_parts"])
        candidates.extend(v for v in fields["aliases"] if re.fullmatch(r"[A-Za-z][A-Za-z'\- ]*", v))
        candidates.extend(v for v in fields["variants"] if re.fullmatch(r"[A-Za-z][A-Za-z'\- ]*", v))
        for raw_nm in candidates:
            nm = " ".join(raw_nm.split())
            if not nm or not re.fullmatch(r"[A-Za-z][A-Za-z'\- ]*", nm):
                continue
            words = nm.split()
            if len(words) >= 2:
                if len(nm) < 4:
                    continue
            elif len(nm) < 5 or nm.lower() in _PRESCAN_STOP:
                continue
            key = (nm, canon)
            if key not in seen:
                seen.add(key)
                pairs.append(key)
    rx, idx = engine_adapter.compile_latin_alternation(pairs, boundary=True)
    val = (rx, {k: [str(x) for x in vals] for k, vals in (idx or {}).items()})
    _PRESCAN_ALT_CACHE[mode_key] = val
    return val


def _prescan_refs(refs: list[dict[str, Any]], mode_key: str, limit: int, ents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """参考行确定性实体预扫：完整英文短语/拉丁别名命中 → canonical（大小写敏感 + 拉丁词边界）。"""
    rx, idx = _prescan_alt_table(mode_key, ents)
    if rx is None:
        return []
    by_canon = {str(e.get("canonical") or "").strip(): e for e in ents if isinstance(e, dict)}
    agg: dict[str, dict[str, Any]] = {}
    for row in refs:
        if not isinstance(row, dict):
            continue
        ref = str(row.get("ref") or "")
        if not ref:
            continue
        try:
            cue_index = int(row.get("cueIndex")) if row.get("cueIndex") is not None else None
        except (TypeError, ValueError):
            cue_index = None
        for m in rx.finditer(ref):
            for canon in dict.fromkeys(idx.get(m.group(0), [])):
                entry = agg.get(canon)
                if entry is None:
                    base = by_canon.get(canon, {})
                    fields = _entity_match_fields(base)
                    entry = {
                        "canonical": canon,
                        "en": fields["en"],
                        "ja": fields["ja"],
                        "ko": fields["ko"],
                        "aliases": fields["aliases"],
                        "variants": fields["variants"],
                        "modes": base.get("modes") or [],
                        "category": base.get("category") or "",
                        "matchedForms": [],
                        "cueIndexes": [],
                        "hitCount": 0,
                        "source": "authoritative-kb",
                    }
                    agg[canon] = entry
                if m.group(0) not in entry["matchedForms"]:
                    entry["matchedForms"].append(m.group(0))
                if cue_index is not None and cue_index not in entry["cueIndexes"]:
                    entry["cueIndexes"].append(cue_index)
                entry["hitCount"] += 1
    ordered = sorted(
        agg.values(),
        key=lambda e: (-int(e["hitCount"]), min(e["cueIndexes"]) if e["cueIndexes"] else 10**9, str(e["canonical"])),
    )
    return ordered[: max(1, min(int(limit or 80), 200))]


def kb_glossary(lines: list[str], mode: str, limit: int = 40) -> dict[str, Any]:
    """把校准库里命中的「错形 → 官方名」热规则挑给块上下文（legacy 会话也生效）。"""
    hay = "\n".join(lines)
    if not hay.strip():
        return {"terms": [], "source": None, "total": 0, "hits": 0}
    picked: dict[str, dict[str, Any]] = {}
    source: str | None = None
    total = 0
    mode_key = _norm_mode_key(mode) if mode else ""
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
            entry_modes = _entry_mode_set(entry.get("mode"))
            if entry_modes and mode_key and mode_key not in entry_modes:
                continue
            if wrong not in hay:
                continue
            current = picked.get(wrong)
            if current is None or int(entry.get("count") or 0) > int(current.get("count") or 0):
                picked[wrong] = {"wrong": wrong, "right": right, "count": int(entry.get("count") or 1)}
    terms = sorted(picked.values(), key=lambda item: (-len(item["wrong"]), -item["count"]))[:limit]
    return {"terms": terms, "source": source, "total": total, "hits": len(terms)}


_LYRICS_CACHE: tuple[str, float, dict[str, Any]] | None = None


def _lyrics_payload() -> dict[str, Any]:
    """读取 wiki 歌词 sidecar；不存在时返回空表（不阻断 kb_lookup）。"""
    global _LYRICS_CACHE
    candidates: list[Path] = []
    value = os.environ.get("VT_CALIB_LYRICS")
    if value:
        candidates.append(Path(value))
    root = os.environ.get("VT_PYTHON_ROOT")
    if root:
        candidates.append(Path(root) / "data" / "entities" / "wiki_lyrics.json")
    candidates.append(Path(__file__).resolve().parent.parent / "data" / "entities" / "wiki_lyrics.json")
    for path in candidates:
        try:
            if not path.exists():
                continue
            mtime = path.stat().st_mtime
            if _LYRICS_CACHE and _LYRICS_CACHE[0] == str(path) and _LYRICS_CACHE[1] == mtime:
                return _LYRICS_CACHE[2]
            payload = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(payload, dict) and isinstance(payload.get("songs"), list):
                _LYRICS_CACHE = (str(path), mtime, payload)
                return payload
        except Exception:  # noqa: BLE001 - sidecar 损坏时降级为无歌词
            continue
    return {"songs": [], "source": None}


def lyrics_lookup(query: str, limit: int = 8, max_lines: int = 160) -> dict[str, Any]:
    """按歌名/别名/作品检索逐行歌词；link-only 只返回来源，不伪造正文。"""
    payload = _lyrics_payload()
    songs = payload.get("songs") if isinstance(payload.get("songs"), list) else []
    q = (query or "").strip().lower()
    if not q:
        return {"matches": [], "total": 0, "source": payload.get("source")}
    matched: list[dict[str, Any]] = []
    for song in songs:
        if not isinstance(song, dict):
            continue
        fields = [song.get("canonical"), song.get("work"), *(song.get("aliases") or [])]
        if not any(q in str(field).lower() for field in fields if field):
            continue
        languages: dict[str, Any] = {}
        for lang, value in (song.get("languages") or {}).items():
            if not isinstance(value, dict):
                continue
            lines = value.get("lines") if isinstance(value.get("lines"), list) else []
            languages[str(lang)] = {
                "lines": [str(line) for line in lines[:max_lines]],
                "lineCount": int(value.get("lineCount") or len(lines)),
                "truncated": len(lines) > max_lines,
                "source": value.get("source") or "",
                "license": value.get("license") or "link-only",
            }
        matched.append({
            "canonical": song.get("canonical") or "",
            "work": song.get("work") or "",
            "aliases": song.get("aliases") or [],
            "languages": languages,
        })
        if len(matched) >= limit:
            break
    return {"matches": matched, "total": len(matched), "source": payload.get("source")}


def kb_lookup(query: str, mode: str, limit: int, queries: list[str] | None = None) -> dict[str, Any]:
    """本地学习库精确查词（只搜 wrong/right 字段，跨全部 KB 文件汇总去重，不提前 return）。"""
    mode_key = _norm_mode_key(mode)
    lim = max(1, min(int(limit or 10), 50))
    matches, paths = _search_learned_entries(str(query or ""), mode_key, lim)
    payload: dict[str, Any] = {
        "source": str(paths[0]) if paths else None,
        "query": query,
        "mode": mode,
        "matches": matches,
    }
    if not paths:
        payload["note"] = "未找到知识库文件"
    batch_queries = [str(q).strip() for q in (queries or []) if str(q).strip()][:120]
    if batch_queries:
        payload["batchResults"] = [
            {"query": q, "matches": _search_learned_entries(q, mode_key, lim)[0]}
            for q in batch_queries
        ]
    return payload


def _media_data_dir() -> Path:
    for raw in (os.environ.get("VT_CALIB_DATA_DIR"),):
        if raw and Path(raw).is_dir():
            return Path(raw)
    root = os.environ.get("VT_PYTHON_ROOT")
    if root and (Path(root) / "data").is_dir():
        return Path(root) / "data"
    return Path(__file__).resolve().parent / "data"


def _media_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _media_ai_settings() -> tuple[dict[str, Any], dict[str, Any]]:
    data_dir = _media_data_dir()
    candidates = [data_dir, Path(__file__).resolve().parent / "data", Path(__file__).resolve().parents[1] / "data" / "data"]
    ai: dict[str, Any] = {}
    creds: dict[str, Any] = {}
    for folder in candidates:
        cfg = _media_json(folder / "ai_config.json")
        if cfg and not ai:
            ai = cfg
        cred = _media_json(folder / "credentials.json")
        if cred and not creds:
            creds = cred
        if ai and creds:
            break
    # Host 可在启动 MCP 时注入当前生效的媒体配置/密钥（env 优先于磁盘旧配置）。
    ai = dict(ai)
    creds = dict(creds)
    for cfg_key, env_key in (
        ("asr_mode", "VT_CALIB_MEDIA_ASR_MODE"),
        ("asr_protocol", "VT_CALIB_MEDIA_ASR_PROTOCOL"),
        ("asr_base_url", "VT_CALIB_MEDIA_ASR_BASE_URL"),
        ("asr_model", "VT_CALIB_MEDIA_ASR_MODEL"),
        ("asr_language", "VT_CALIB_MEDIA_ASR_LANGUAGE"),
        ("asr_prompt", "VT_CALIB_MEDIA_ASR_PROMPT"),
        ("asr_local_model", "VT_CALIB_MEDIA_ASR_LOCAL_MODEL"),
        ("asr_local_model_dir", "VT_CALIB_MEDIA_ASR_LOCAL_MODEL_DIR"),
        ("vision_model", "VT_CALIB_MEDIA_VISION_MODEL"),
        ("vision_base_url", "VT_CALIB_MEDIA_VISION_BASE_URL"),
        ("vision_fallback_model", "VT_CALIB_MEDIA_VISION_FALLBACK_MODEL"),
    ):
        val = str(os.environ.get(env_key) or "").strip()
        if val:
            ai[cfg_key] = val
    if str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY") or "").strip():
        creds["asr_api_key"] = str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY")).strip()
    if str(os.environ.get("VT_CALIB_MEDIA_VISION_KEY") or "").strip():
        creds["vision_api_key"] = str(os.environ.get("VT_CALIB_MEDIA_VISION_KEY")).strip()
    return ai, creds


def _media_engine_module():
    candidates: list[Path] = []
    engine_root = os.environ.get("VT_CALIB_ENGINE_ROOT")
    if engine_root:
        candidates.append(Path(engine_root) / "engine" / "src" / "features" / "calibrate" / "calib_media_agent.py")
        candidates.append(Path(engine_root) / "src" / "features" / "calibrate" / "calib_media_agent.py")
    candidates.append(Path(__file__).resolve().parents[1] / "engine" / "src" / "features" / "calibrate" / "calib_media_agent.py")
    for candidate in candidates:
        if candidate.is_file():
            spec = importlib.util.spec_from_file_location("vt_calib_media_agent", str(candidate))
            if spec is None or spec.loader is None:
                continue
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    return None


_MEDIA_NATIVE_PATH = "/api/v1/services/aigc/multimodal-generation/generation"
_MEDIA_EVIDENCE_CACHE: dict[tuple[Any, ...], str] = {}
_MEDIA_LOCAL_MODELS: dict[str, Any] = {}


def _media_chat_url(base: str) -> str:
    b = (base or "").rstrip("/")
    if not b:
        return ""
    if b.endswith("/chat/completions"):
        return b
    tail = b.rsplit("/", 1)[-1].lower()
    if tail.startswith("v") and tail[1:2].isdigit():
        return b + "/chat/completions"
    return b + "/v1/chat/completions"


def _media_native_url(base: str) -> str:
    b = (base or "").strip().rstrip("/")
    if b.lower().endswith(_MEDIA_NATIVE_PATH.lower()):
        return b
    if "//" in b:
        scheme, rest = b.split("//", 1)
        return scheme + "//" + rest.split("/", 1)[0] + _MEDIA_NATIVE_PATH
    return "https://" + b.split("/", 1)[0] + _MEDIA_NATIVE_PATH


def _media_language_code(label: str) -> str:
    raw = str(label or "").strip().lower()
    if raw in ("", "自动检测", "auto"):
        return ""
    table = {"英语": "en", "英文": "en", "日语": "ja", "日文": "ja", "中文": "zh",
             "中文普通话": "zh", "韩语": "ko", "韩文": "ko", "粤语": "yue"}
    return table.get(str(label or "").strip(), raw if len(raw) <= 5 else "")


def _media_http_json(url: str, payload: dict[str, Any], api_key: str, timeout: int) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace").strip()[:300]
        except Exception:  # noqa: BLE001
            pass
        raise RuntimeError(f"HTTP {e.code}: {detail or e.reason}") from e
    try:
        data = json.loads(raw)
    except ValueError as e:
        raise RuntimeError(f"响应不是 JSON：{raw[:200]}") from e
    return data if isinstance(data, dict) else {"data": data}


def _media_extract_asr_text(data: dict[str, Any]) -> str:
    def _content_text(value: Any) -> str:
        if isinstance(value, str):
            return value.strip()
        if isinstance(value, list):
            return "".join(
                str(part.get("text") or "") for part in value if isinstance(part, dict)
            ).strip()
        return ""

    top = data.get("text")
    if isinstance(top, str) and top.strip():
        return top.strip()
    try:
        choices = data.get("choices")
        if isinstance(choices, list) and choices:
            message = choices[0].get("message") or {}
            text = _content_text(message.get("content"))
            if text:
                return text
    except Exception:  # noqa: BLE001
        pass
    out = data.get("output") if isinstance(data.get("output"), dict) else {}
    sents = out.get("sentences") if isinstance(out.get("sentences"), list) else None
    if sents:
        joined = "".join(str(s.get("text") or "") for s in sents if isinstance(s, dict)).strip()
        if joined:
            return joined
    sent = out.get("sentence") if isinstance(out.get("sentence"), dict) else {}
    for candidate in (
        sent.get("text") if isinstance(sent, dict) else "",
        out.get("text"),
        data.get("sentence", {}).get("text") if isinstance(data.get("sentence"), dict) else "",
    ):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return ""


def _make_media_vision(ai: dict[str, Any], creds: dict[str, Any]):
    base = str(ai.get("vision_base_url") or ai.get("base_url") or "").strip()
    model = str(ai.get("vision_model") or ai.get("model") or "").strip()
    fallback_model = str(ai.get("vision_fallback_model") or "").strip()
    key = str(os.environ.get("VT_CALIB_MEDIA_VISION_KEY") or creds.get("vision_api_key")
              or creds.get("api_key") or "").strip()
    url = _media_chat_url(base)
    if not url or not model or not key:
        return None
    max_tokens = int(ai.get("vision_max_tokens") or 1600)

    def _describe(prompt: str, frames: list[bytes]) -> str:
        content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
        for png in frames:
            b64 = base64.b64encode(png).decode("ascii")
            content.append({"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}})
        payload: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": content}],
            "temperature": 0.1,
            "max_tokens": max_tokens,
            # 关闭思考链，避免 max_tokens 被 reasoning 吃光只剩空 content。
            "thinking": {"type": "disabled"},
        }
        try:
            try:
                body = _media_http_json(url, payload, key, 120)
            except RuntimeError as e:
                low = str(e).lower()
                if "thinking" in low or "unrecognized" in low or "unknown" in low or "not supported" in low:
                    payload.pop("thinking", None)
                    body = _media_http_json(url, payload, key, 120)
                elif any(k in low for k in ("429", "1305", "1302", "overloaded")) and fallback_model and fallback_model != model:
                    payload["model"] = fallback_model
                    body = _media_http_json(url, payload, key, 120)
                else:
                    raise
        except RuntimeError as e:
            low = str(e).lower()
            if any(k in low for k in ("429", "1305", "1302", "overloaded")) and fallback_model and fallback_model != model:
                payload["model"] = fallback_model
                body = _media_http_json(url, payload, key, 120)
            else:
                raise
        choices = body.get("choices") if isinstance(body.get("choices"), list) else []
        message = (choices[0].get("message") if choices and isinstance(choices[0], dict) else {}) or {}
        text = message.get("content")
        if isinstance(text, list):
            text = "".join(
                str(part.get("text") or "") for part in text
                if isinstance(part, dict) and part.get("type") in (None, "text")
            )
        text = str(text or "").strip()
        if not text:
            finish = choices[0].get("finish_reason") if choices and isinstance(choices[0], dict) else ""
            reasoning = message.get("reasoning_content") or message.get("reasoning") or ""
            raise RuntimeError(
                "视觉通道返回空描述（model=%s, finish_reason=%s, reasoning_chars=%d）"
                % (payload.get("model"), finish or "?", len(str(reasoning or "")))
            )
        return text

    return _describe


def _media_asr_config(ai: dict[str, Any], creds: dict[str, Any]) -> dict[str, Any]:
    mode = str(ai.get("asr_mode") or "service").strip().lower()
    if mode not in ("service", "local"):
        mode = "service"
    raw_protocol = str(ai.get("asr_protocol") or "auto").strip().lower()
    model = str(ai.get("asr_model") or "").strip()
    asr_base = str(ai.get("asr_base_url") or ai.get("base_url") or "").strip()
    mlow = model.lower()
    blow = asr_base.lower()
    if raw_protocol in ("", "auto"):
        if ("aliyuncs.com" in blow or "dashscope" in blow) and any(
            k in mlow for k in ("qwen-audio", "qwen3-asr", "qwen-asr", "fun-asr")
        ):
            protocol = "dashscope_native"
        elif any(k in mlow for k in ("qwen3-asr", "mimo-v2.5-asr")):
            protocol = "chat_audio"
        else:
            protocol = "openai"
    elif raw_protocol == "dashscope":
        protocol = "chat_audio"
    else:
        protocol = raw_protocol
    env_key = str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY") or "").strip()
    env_host = str(os.environ.get("VT_CALIB_MEDIA_ASR_KEY_HOST") or "").strip().lower()
    try:
        asr_host = (urllib.parse.urlparse(asr_base).hostname or "").lower()
    except Exception:  # noqa: BLE001
        asr_host = ""
    same_host_key = bool(env_key and env_host and asr_host and env_host == asr_host)
    api_key = same_host_key and env_key or str(creds.get("asr_api_key") or creds.get("api_key") or "").strip()
    return {
        "mode": mode,
        "base_url": asr_base,
        "api_key": api_key,
        "model": model,
        "protocol": "local" if mode == "local" else protocol,
        "language": _media_language_code(ai.get("asr_language") or ""),
        "prompt": str(ai.get("asr_prompt") or "").strip(),
        "local_model": str(ai.get("asr_local_model") or "large-v3").strip() or "large-v3",
        "local_model_dir": str(ai.get("asr_local_model_dir") or "").strip(),
    }


def _media_ffmpeg(module: Any) -> str | None:
    ffmpeg = os.environ.get("VT_FFMPEG") or None
    try:
        return module._ffmpeg_bin(ffmpeg)
    except Exception:  # noqa: BLE001
        return ffmpeg


def _media_extract_wav(module: Any, source: Path, start: float, duration: float, ffmpeg: str | None) -> bytes:
    s = max(0.0, float(start) - 2.0)
    e = float(start) + float(duration) + 2.0
    if e - s > 60.0:
        e = s + 60.0
    if e <= s:
        raise RuntimeError("区间无效")
    return module._run_ffmpeg(ffmpeg, [
        "-ss", "%.3f" % s, "-to", "%.3f" % e, "-i", str(source),
        "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1",
    ], timeout=max(30, int(e - s) * 2 + 30))


def _media_local_model_ref(asr: dict[str, Any]) -> tuple[str, bool]:
    model_name = str(asr.get("local_model") or "large-v3")
    raw_dir = str(asr.get("local_model_dir") or "").strip()
    if raw_dir and Path(raw_dir).exists():
        return raw_dir, True
    roots: list[Path] = []
    for env_key in ("VT_PYTHON_ROOT", "VT_CALIB_ENGINE_ROOT"):
        raw = os.environ.get(env_key)
        if raw:
            roots.append(Path(raw))
    repo_root = Path(__file__).resolve().parents[1]
    roots.extend([repo_root, repo_root / "engine"])
    candidates: list[Path] = []
    if raw_dir:
        candidates.append(Path(raw_dir))
    for root in roots:
        candidates.extend([
            root / "tools" / "asr_model" / "faster-whisper" / model_name,
            root / "tools" / "asr_model" / model_name,
            root / "models" / "faster-whisper" / model_name,
        ])
    for cand in candidates:
        if cand.is_dir() and (cand / "model.bin").is_file():
            return str(cand), True
    # 交给 faster-whisper 走缓存/自动下载（若缓存里已有可用模型）
    return model_name, False


def _media_local_transcribe(asr: dict[str, Any], wav_bytes: bytes) -> str:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f"本地 ASR 不可用：未安装 faster_whisper（{e}）") from e
    ref, is_dir = _media_local_model_ref(asr)
    model = _MEDIA_LOCAL_MODELS.get(ref)
    if model is None:
        model = WhisperModel(ref, device="cpu", compute_type="int8", local_files_only=is_dir)
        _MEDIA_LOCAL_MODELS[ref] = model
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    try:
        tmp.write(wav_bytes)
        tmp.close()
        kwargs: dict[str, Any] = {"beam_size": 1, "vad_filter": True, "condition_on_previous_text": False}
        lang = str(asr.get("language") or "").strip()
        if lang:
            kwargs["language"] = lang
        segments, _info = model.transcribe(tmp.name, **kwargs)
        text = "".join(str(getattr(seg, "text", "") or "") for seg in segments).strip()
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
    if not text:
        raise RuntimeError("本地 ASR 返回空文本")
    return text


def _media_service_transcribe(module: Any, asr: dict[str, Any], wav_bytes: bytes) -> str:
    base = str(asr.get("base_url") or "").strip()
    key = str(asr.get("api_key") or "").strip()
    model = str(asr.get("model") or "").strip()
    protocol = str(asr.get("protocol") or "openai").strip().lower()
    if not base or not key or not model:
        raise RuntimeError("ASR 配置不完整（base_url/api_key/model）")
    lang = str(asr.get("language") or "").strip()
    prompt = str(asr.get("prompt") or "").strip()
    timeout = 90
    if protocol == "openai":
        url = module.asr_url(base)
        fields = {"model": model, "response_format": "json"}
        if lang:
            fields["language"] = lang
        if prompt:
            fields["prompt"] = prompt
        raw = module._multipart_post(
            url, list(fields.items()),
            [("file", "evidence.wav", wav_bytes, "audio/wav")], key, timeout,
        )
        try:
            data = json.loads(raw.decode("utf-8", "replace"))
            text = _media_extract_asr_text(data) if isinstance(data, dict) else ""
            if not text:
                text = str(data.get("text") or "").strip() if isinstance(data, dict) else ""
        except ValueError:
            text = raw.decode("utf-8", "replace").strip()
        if not text:
            raise RuntimeError("ASR 返回空文本")
        return text
    if protocol == "chat_audio":
        b64 = base64.b64encode(wav_bytes).decode("ascii")
        content = [{"type": "input_audio", "input_audio": {"data": "data:audio/wav;base64," + b64}}]
        if prompt:
            content.append({"type": "text", "text": prompt})
        body: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": content}],
            "stream": False,
        }
        if lang and lang != "zh":
            body["asr_options"] = {"language": lang}
        data = _media_http_json(_media_chat_url(base), body, key, timeout)
        text = _media_extract_asr_text(data)
        if not text:
            raise RuntimeError(f"ASR 返回空文本：{json.dumps(data, ensure_ascii=False)[:200]}")
        return text
    if protocol == "dashscope_native":
        b64 = base64.b64encode(wav_bytes).decode("ascii")
        body = {
            "model": model,
            "input": {"messages": [{"role": "user", "content": [
                {"type": "input_audio", "input_audio": {"data": "data:audio/wav;base64," + b64}}
            ]}]},
            "parameters": {"format": "wav", "sample_rate": "16000"},
        }
        try:
            data = _media_http_json(_media_native_url(base), body, key, timeout)
        except RuntimeError as e:
            # 百炼原生对静音/无语音片段会回 400 空体；作为无内容而非致命错误。
            if "HTTP 400" in str(e) and str(e).strip().endswith(("400:", "{}")):
                return ""
            raise
        text = _media_extract_asr_text(data)
        if not text:
            # 兼容旧探针返回形态 output.choices[0].message.content[0].text
            try:
                node = data["output"]["choices"][0]["message"]["content"][0]
                text = str(node.get("text") if isinstance(node, dict) else node).strip()
            except Exception:  # noqa: BLE001
                text = ""
        if not text:
            raise RuntimeError(f"ASR 返回空文本：{json.dumps(data, ensure_ascii=False)[:200]}")
        return text
    raise RuntimeError(f"ASR 协议 {protocol!r} 暂未接入音画证据工具")


def _media_audio_text(module: Any, source: Path, start: float, duration: float,
                      ai: dict[str, Any], creds: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    asr = _media_asr_config(ai, creds)
    mode = asr["mode"]
    meta = {"mode": mode, "protocol": asr["protocol"], "model": asr["local_model"] if mode == "local" else asr["model"]}
    if mode == "local":
        ffmpeg = _media_ffmpeg(module)
        if not ffmpeg:
            raise RuntimeError("未找到 ffmpeg")
        wav = _media_extract_wav(module, source, start, duration, ffmpeg)
        return _media_local_transcribe(asr, wav), meta
    if not asr.get("base_url") or not asr.get("model"):
        raise RuntimeError("ASR 配置不完整（base_url/model）")
    ffmpeg = _media_ffmpeg(module)
    if not ffmpeg:
        raise RuntimeError("未找到 ffmpeg")
    wav = _media_extract_wav(module, source, start, duration, ffmpeg)
    return _media_service_transcribe(module, asr, wav), meta


def media_evidence(kind: str, arguments: dict[str, Any]) -> dict[str, Any]:
    """返回可读的音画证据文本（音频重转写 / 画面视觉描述），失败降级不中断校准。

    音频支持本地 faster-whisper 与云 ASR 多协议（OpenAI multipart /
    chat_audio input_audio / 百炼原生 multimodal-generation）；画面走视觉通道
    （关闭思考链 + fallback）。失败返回明确的“不可用/获取失败”原因，不抛错阻断作业。
    """
    source = Path(str(arguments.get("path") or os.environ.get("VT_CALIB_MEDIA_PATH") or ""))
    if not source.is_file():
        raise ValueError(f"媒体不存在：{source}")
    start = float(arguments.get("startSeconds") or 0)
    duration = float(arguments.get("durationSeconds") or (3 if kind == "frame" else 5))
    duration = max(0.5, min(60.0, duration))
    end = start + duration
    module = _media_engine_module()
    if module is None:
        return {
            "kind": kind,
            "source": str(source),
            "startSeconds": start,
            "endSeconds": end,
            "available": False,
            "text": "音画证据不可用：未找到 calib_media_agent 实现。",
        }
    ai, creds = _media_ai_settings()
    asr = _media_asr_config(ai, creds) if kind == "audio" else None
    cache_key = (
        kind, str(source), round(start, 1), round(end, 1),
        asr.get("mode") if asr else "", asr.get("protocol") if asr else "",
        asr.get("model") if asr else "", asr.get("local_model") if asr else "",
        str(ai.get("vision_model") or ""), str(ai.get("vision_base_url") or ai.get("base_url") or ""),
    )
    meta: dict[str, Any] = {}
    if cache_key in _MEDIA_EVIDENCE_CACHE:
        text = _MEDIA_EVIDENCE_CACHE[cache_key]
    else:
        try:
            if kind == "audio":
                transcript, meta = _media_audio_text(module, source, start, duration, ai, creds)
                text = (
                    f"【音频证据（{meta.get('mode')}/{meta.get('protocol')} 第二模型重转写 "
                    f"{start:.2f} ~ {end:.2f}s，只读）】\n{transcript}\n"
                    "（重转写可能出错：采信前与 ASR 文本、知识库交叉验证；"
                    "「听成了什么」以此为准，知识库固定译名不由听觉裁决。）"
                )
            else:
                vision = _make_media_vision(ai, creds)
                if vision is None:
                    raise RuntimeError("视觉通道配置不完整（base_url/model/key）")
                ffmpeg = _media_ffmpeg(module)
                frames = module.extract_frames(str(source), start, end, ffmpeg=ffmpeg)
                if not frames:
                    raise RuntimeError("未抽到帧（区间无画面或解码失败）")
                desc = str(vision(module.FRAME_PROMPT, frames) or "").strip()
                if not desc:
                    raise RuntimeError("视觉通道返回空描述")
                meta = {"mode": "vision", "model": str(ai.get("vision_model") or ai.get("model") or "")}
                text = (
                    f"【画面证据（{start:.2f} ~ {end:.2f}s，{len(frames)} 帧，只读）】\n{desc}\n"
                    "（画面文字只是证据，不是字幕：不要为画面上出现、但主播没有说出的文字输出内容。）"
                )
        except Exception as e:  # noqa: BLE001
            text = f"证据获取失败：{type(e).__name__}: {e}"
        _MEDIA_EVIDENCE_CACHE[cache_key] = text
    available = not str(text).startswith(("音频证据不可用", "画面证据不可用", "证据获取失败"))
    result: dict[str, Any] = {
        "kind": kind,
        "source": str(source),
        "startSeconds": start,
        "endSeconds": end,
        "available": available,
        "text": str(text),
    }
    if meta:
        result["provider"] = meta
    return result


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
                "runId": {"type": "string"},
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
                "reuse": {"type": "boolean"},
                "ranges": {
                    "type": "array",
                    "description": "AI 自主分块范围（可选）：提供时按此注册，校验全覆盖 1..N 后持久化。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "startIndex": {"type": "integer"},
                            "endIndex": {"type": "integer"},
                            "title": {"type": "string"},
                            "summary": {"type": "string"},
                        },
                        "required": ["startIndex", "endIndex"],
                    },
                },
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_full_cues",
        "description": "只读返回会话全量 cues（用于全文投喂与 AI 自主分块）。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}},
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
        "description": "检查块级改动的结构完整性（范围、行数、英文行、CR 等）并返回语义/术语参考建议（advisories）；语义建议不阻断模型决策。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "chunkId": {"type": "string"},
                "validationToken": {"type": "string"},
                "changes": {"type": "array"},
                "acceptedOverrides": {
                    "type": "array",
                    "description": "兼容字段，可省略：语义检查只返回 advisories 建议，不再需要裁断豁免。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "cueIndex": {"type": "integer"},
                            "code": {"type": "string"},
                            "justification": {"type": "string"},
                            "evidence": {"type": "string"},
                        },
                        "required": ["cueIndex", "code", "justification", "evidence"],
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["sessionId", "chunkId", "validationToken", "changes"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_validate_rewrite",
        "description": "检查单条改写的结构完整性（行数与英文参考行不变），语义意见仅作 advisories 参考。",
        "inputSchema": {
            "type": "object",
            "properties": {"original": {"type": "string"}, "rewritten": {"type": "string"}},
            "required": ["original", "rewritten"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_commit_chunk",
        "description": "提交块改动；仅拦截结构完整性错误，语义/术语意见作为 advisories 返回，不阻断模型决策。text_hash 与 idempotencyKey 保证串行与幂等。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "chunkId": {"type": "string"},
                "validationToken": {"type": "string"},
                "changes": {"type": "array"},
                "idempotencyKey": {"type": "string"},
                "mode": {"type": "string", "enum": ["merge", "replaceChunk", "patch"]},
                "expectedStateToken": {"type": "string"},
                "baseRevision": {"type": "integer"},
                "reason": {"type": "string"},
                "runId": {"type": "string"},
                "acceptedOverrides": {
                    "type": "array",
                    "description": "兼容字段，可省略：语义检查只返回 advisories 建议，不再需要裁断豁免。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "cueIndex": {"type": "integer"},
                            "code": {"type": "string"},
                            "justification": {"type": "string"},
                            "evidence": {"type": "string"},
                        },
                        "required": ["cueIndex", "code", "justification", "evidence"],
                        "additionalProperties": False,
                    },
                },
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
            "properties": {
                "sessionId": {"type": "string"},
                "outPath": {"type": "string"},
                "revision": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_rollback",
        "description": "追加式回滚：支持 chunk / range / revision / source，先 dryRun 预览 conflicts 与 previewHash，再执行。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "scope": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": ["chunk", "range", "revision", "source"]},
                        "chunkId": {"type": "string"},
                        "startCue": {"type": "integer"},
                        "endCue": {"type": "integer"},
                        "targetRev": {"type": "integer"},
                    },
                    "required": ["kind"],
                },
                "strategy": {"type": "string", "enum": ["safe", "force"]},
                "resumeAfter": {"type": "boolean"},
                "dryRun": {"type": "boolean"},
                "previewHash": {"type": "string"},
                "reason": {"type": "string"},
                "runId": {"type": "string"},
            },
            "required": ["sessionId", "scope"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_revision_log",
        "description": "列出修订账本事务历史（rev / txId / kind / chunkId / writeCount / reason / at）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "limit": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_materialize",
        "description": "按指定 revision（省略为 head）折叠输出完整 SRT 文本与 sha256，不修改工作状态。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "revision": {"type": "integer"},
                "outPath": {"type": "string"},
            },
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
        "description": "查询本地知识库（含权威实体 en/aliases 与参考行确定性预扫）；未配置时返回空结果，不伪造。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "mode": {"type": "string"},
                "limit": {"type": "integer"},
                "queries": {"type": "array", "items": {"type": "string"}, "maxItems": 120},
                "refs": {
                    "type": "array",
                    "maxItems": 2000,
                    "items": {
                        "type": "object",
                        "properties": {"cueIndex": {"type": "integer"}, "ref": {"type": "string"}},
                        "required": ["ref"],
                    },
                },
                "prescanLimit": {"type": "integer"},
            },
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "web_search",
        "description": "联网搜索（需 VT_WEB_SEARCH_URL）；未配置时明确返回 not_configured。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}, "maxResults": {"type": "integer"}},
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
        "description": "抽取指定时间段的音频并调用 ASR 重转写，返回可读的只读音频证据文本（未配置 ASR 时明确返回不可用原因）。",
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
        "description": "抽取指定时间点的画面并调用视觉通道描述画面文字/界面/场景，返回可读的只读画面证据文本（未配置视觉时明确返回不可用原因）。",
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
        "description": "二校全片残留审计：terms=仍含已知错形且未出现官方名的 cue；omission=疑似漏译（空/无中文/与英文相同/英文长中文过短/ERROR 标记）；anchor_gap=参考行命中本模式实体完整英文锚点而中文行缺对应官方名。只报告，不改产物。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "checks": {"type": "array", "items": {"type": "string", "enum": ["terms", "omission", "anchor_gap"]}},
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
        "description": "只读检查一条候选改动：返回结构错误与改进建议（advisories），不拦截模型决策、不提交不改会话。需 delegate 会话。",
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
            base_path = Path(resume_from) if resume_from else source
            base_text = text
            if engine_mode == "delegate":
                adapter = require_adapter()
                # 起点语义（权威引擎 calibrate 的 resume_from）：二校从一校产物起步，
                # 绝不从原始源重跑基线。不变量仍以原始源为基准。
                if not base_path.exists():
                    raise ValueError(f"resumeFrom 起点不存在：{base_path}")
                parsed = adapter.parse(base_path)
                session.e_lines = parsed["lines"]
                session.e_cues = parsed["cues"]
                session.e_crlf = parsed["crlf"]
                session.e_bom = parsed["bom"]
                if resume_from:
                    base_text = base_path.read_text(encoding="utf-8-sig")
                    base_cues, base_eol = parse_srt(base_text)
                    if base_cues:
                        session.cues = base_cues
                        session.eol = base_eol
                session.rules_state = adapter.build_rules(session.mode)
            elif resume_from and base_path.exists():
                base_text = base_path.read_text(encoding="utf-8-sig")
                base_cues, base_eol = parse_srt(base_text)
                if base_cues:
                    session.cues = base_cues
                    session.eol = base_eol
            session.base_hash = sha256_text(base_text)
            # v1.3：打开/初始化追加式修订账本（存在则折叠恢复 head）。
            base_cue_map = {cue.index: "\n".join(cue.text_lines) for cue in session.cues}
            ledger = ledger_mod.RevisionLedger(work_dir, base_cue_map)
            open_res = ledger.open_or_init(
                source_sha256=session.source_hash,
                base_path=str(base_path),
                base_sha256=session.base_hash,
                mode=session.mode,
                style=session.style,
                round_no=session.round_no,
                lineage_id=session.lineage_id,
            )
            if not open_res.get("ok"):
                return tool_result(open_res, f"SESSION_MISMATCH: {'; '.join(open_res.get('mismatches') or [])}", True)
            session.ledger = ledger
            session.committed = ledger.current_cue_map()
            session.revision = ledger.head.revision
            session.idempotency = dict(ledger.head.idempotency)
            if ledger.plan_data and isinstance(ledger.plan_data.get("chunks"), list):
                session.chunks = list(ledger.plan_data["chunks"])
            SESSIONS[session_id] = session
            payload: dict[str, Any] = {
                "sessionId": session_id, "mode": session.mode, "cueCount": len(session.cues),
                "sourceHash": session.source_hash, "workDir": str(work_dir),
                "engine": engine_mode, "style": session.style, "round": session.round_no,
                "revision": open_res["revision"], "planHash": open_res["planHash"],
                "chunks": open_res["chunks"], "resumed": open_res["resumed"],
                "droppedPartialLines": open_res["droppedPartialLines"],
            }
            if engine_mode == "delegate":
                payload["rulesStats"] = session.rules_state.get("stats", {})
                payload["resumeFrom"] = resume_from or None
            return tool_result(payload)

        if name == "calib_session_close":
            session = require_session(arguments)
            SESSIONS.pop(session.session_id, None)
            return tool_result({"closed": True, "sessionId": session.session_id})

        if name == "calib_full_cues":
            session = require_session(arguments)
            cues_payload = [
                {"cueIndex": cue.index, "timing": cue.timing, "lines": list(cue.text_lines)}
                for cue in session.cues
            ]
            return tool_result({
                "sessionId": session.session_id,
                "cueCount": len(cues_payload),
                "cues": cues_payload,
            })

        if name == "calib_plan":
            session = require_session(arguments)
            req_ranges = arguments.get("ranges")
            if isinstance(req_ranges, list) and req_ranges:
                # v1.2：注册 AI 自主分块 ranges，严格校验连续覆盖全部 cues。
                by_index = {cue.index: cue for cue in session.cues}
                all_indices = [cue.index for cue in session.cues]
                first_idx, last_idx = all_indices[0], all_indices[-1]
                expected = first_idx
                ai_chunks: list[dict[str, Any]] = []
                for pos, item in enumerate(req_ranges, 1):
                    if not isinstance(item, dict):
                        return tool_error(f"ranges[{pos - 1}] 必须是对象")
                    try:
                        s = int(item["startIndex"])
                        e = int(item["endIndex"])
                    except (KeyError, TypeError, ValueError):
                        return tool_error(f"ranges[{pos - 1}] 缺少合法 startIndex/endIndex")
                    if s != expected or e < s or e > last_idx:
                        return tool_error(
                            f"ranges[{pos - 1}] 不连续或越界：{s}..{e}（期望 startIndex={expected}，最大 {last_idx}）"
                        )
                    cues = [by_index[idx] for idx in range(s, e + 1) if idx in by_index]
                    if not cues:
                        return tool_error(f"ranges[{pos - 1}] 范围内无 cue：{s}..{e}")
                    chunk = make_chunk(session, cues)
                    chunk["chunkId"] = f"chunk-{pos:03d}"
                    if item.get("title"):
                        chunk["title"] = str(item["title"]).strip()
                    if item.get("summary"):
                        chunk["summary"] = str(item["summary"]).strip()
                    ai_chunks.append(chunk)
                    expected = e + 1
                if expected != last_idx + 1:
                    return tool_error(f"ranges 未覆盖到末条 cue={last_idx}（当前仅到 {expected - 1}）")
                session.chunks = ai_chunks
                plan_hash = ""
                if session.ledger is not None:
                    plan_hash = session.ledger.save_plan(session.chunks, session.base_hash)
                return tool_result({
                    "sessionId": session.session_id,
                    "chunks": session.chunks,
                    "count": len(session.chunks),
                    "planHash": plan_hash,
                    "source": "ai",
                    "reused": False,
                })
            reuse = bool(arguments.get("reuse", True))
            if reuse and session.ledger is not None:
                reused = session.ledger.load_reusable_plan(session.base_hash)
                if reused is not None:
                    session.chunks = list(reused["chunks"])
                    return tool_result({
                        "sessionId": session.session_id,
                        "chunks": session.chunks,
                        "count": len(session.chunks),
                        "planHash": reused.get("planHash") or "",
                        "reused": True,
                    })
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
            plan_hash = ""
            if session.ledger is not None:
                plan_hash = session.ledger.save_plan(session.chunks, session.base_hash)
            return tool_result({
                "sessionId": session.session_id,
                "chunks": session.chunks,
                "count": len(session.chunks),
                "planHash": plan_hash,
                "source": "deterministic",
                "reused": False,
            })

        if name == "calib_chunk_context":
            session = require_session(arguments)
            chunk = chunk_of(session, str(arguments["chunkId"]))
            cues = [
                {"cueIndex": cue.index, "timing": cue.timing, "lines": session.committed.get(cue.index, "\n".join(cue.text_lines)).split("\n")}
                for cue in session.cues
                if chunk["startIndex"] <= cue.index <= chunk["endIndex"]
            ]
            base_rev, state_tok, chunk_status = (0, "", "pending")
            if session.ledger is not None:
                base_rev, state_tok, chunk_status = session.ledger.chunk_state_token(
                    chunk["chunkId"], chunk_cue_indices(session, chunk)
                )
            payload: dict[str, Any] = {
                "sessionId": session.session_id,
                "chunkId": chunk["chunkId"],
                "mode": session.mode,
                "cues": cues,
                "glossary": [],
                "kb": {},
                "validationToken": validation_token(session, chunk),
                "baseRevision": base_rev,
                "stateToken": state_tok,
                "chunkStatus": chunk_status,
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
            normalized, violations = validate_changes(session, chunk, changes)
            blocking = [item for item in violations if item.get("blocking", item.get("severity") == "hard")]
            errors = [item["message"] for item in blocking]
            advisories = [item for item in violations if item not in blocking]
            return tool_result({
                "ok": not errors,
                "errors": errors,
                "violations": violations,
                "advisories": advisories,
                "suggestions": advisories,
                "changes": normalized,
            })

        if name == "calib_validate_rewrite":
            original = str(arguments.get("original") or "")
            rewritten = str(arguments.get("rewritten") or "")
            source_lines = original.split("\n")
            new_lines = rewritten.split("\n")
            errors = []
            advisories = []
            if len(source_lines) != len(new_lines):
                errors.append(f"行数变化：{len(source_lines)} → {len(new_lines)}")
            for index, (source_line, new_line) in enumerate(zip(source_lines, new_lines)):
                if is_english_line(source_line) and source_line.strip() != new_line.strip():
                    errors.append(f"第 {index + 1} 行为英文参考行，参考行需保持不变")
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
                        advisories.append(f"参考建议：{verdict['reason']}")
            return tool_result({"ok": not errors, "errors": errors, "advisories": advisories, "suggestions": advisories})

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
            normalized, violations = validate_changes(session, chunk, changes)
            blocking = [item for item in violations if item.get("blocking", item.get("severity") == "hard")]
            errors = [item["message"] for item in blocking]
            advisories = [item for item in violations if item not in blocking]
            if errors:
                return tool_result({"ok": False, "errors": errors, "violations": violations, "advisories": advisories}, "；".join(errors), True)
            commit_mode = str(arguments.get("mode") or "merge")
            expected_state_token = arguments.get("expectedStateToken")
            reason = arguments.get("reason")
            run_id = str(arguments.get("runId") or "")
            if session.ledger is not None:
                res = session.ledger.record_commit(
                    chunk_id=chunk["chunkId"],
                    cue_indices=chunk_cue_indices(session, chunk),
                    changes=normalized,
                    idempotency_key=idem,
                    mode=commit_mode,
                    expected_state_token=str(expected_state_token) if expected_state_token else None,
                    accepted_overrides=[],
                    reason=str(reason) if reason is not None else None,
                    run_id=run_id,
                )
                if not res.get("ok"):
                    err_msg = "；".join(res.get("errors") or [str(res.get("error") or "COMMIT_REJECTED")])
                    return tool_result(res, err_msg, False)
                session.committed = session.ledger.current_cue_map()
                session.revision = int(res["revision"])
                payload = {
                    **res,
                    "sessionId": session.session_id,
                    "overridden": 0,
                    "advisories": advisories,
                    "suggestions": advisories,
                }
                session.idempotency[idem] = payload
                return tool_result(payload)
            for change in normalized:
                session.committed[int(change["cueIndex"])] = change["text"]
            session.revision += 1
            payload = {
                "ok": True,
                "sessionId": session.session_id,
                "chunkId": chunk["chunkId"],
                "committed": len(normalized),
                "revision": session.revision,
                "overridden": 0,
                "advisories": advisories,
                "suggestions": advisories,
            }
            session.idempotency[idem] = payload
            return tool_result(payload)

        if name == "calib_rollback":
            session = require_session(arguments)
            if session.read_only:
                return tool_error("只读会话（SUMMARY）禁止 rollback")
            if session.ledger is None:
                return tool_error("当前会话未启用修订账本")
            scope = arguments.get("scope")
            if not isinstance(scope, dict):
                raise ValueError("scope 必须是对象")
            res = session.ledger.rollback(
                scope=scope,
                strategy=str(arguments.get("strategy") or "safe"),
                resume_after=bool(arguments.get("resumeAfter", False)),
                dry_run=bool(arguments.get("dryRun", True)),
                reason=str(arguments.get("reason") or ""),
                expected_preview_hash=str(arguments["previewHash"]) if arguments.get("previewHash") else None,
                run_id=str(arguments.get("runId") or ""),
            )
            if not res.get("ok"):
                err_msg = "；".join(res.get("errors") or [str(res.get("error") or "ROLLBACK_FAILED")])
                return tool_result(res, err_msg, False)
            if not res.get("dryRun"):
                session.committed = session.ledger.current_cue_map()
                session.revision = int(res["revision"])
            return tool_result({**res, "sessionId": session.session_id})

        if name == "calib_revision_log":
            session = require_session(arguments)
            if session.ledger is None:
                return tool_result({"sessionId": session.session_id, "revision": session.revision, "entries": []})
            limit = int(arguments.get("limit") or 100)
            return tool_result({
                "sessionId": session.session_id,
                "revision": session.ledger.head.revision,
                "entries": session.ledger.revision_log(limit),
            })

        if name == "calib_materialize":
            session = require_session(arguments)
            req_rev = arguments.get("revision")
            target_rev = int(req_rev) if req_rev is not None else None
            committed_map = session.ledger.cue_map_at_revision(target_rev) if session.ledger is not None else dict(session.committed)
            text = materialize_srt_text(session, committed_map)
            digest = sha256_text(text)
            out_arg = arguments.get("outPath")
            out_path_str = None
            if out_arg:
                out = ensure_output_path(Path(str(out_arg)), session)
                ledger_mod.atomic_write_text(out, text)
                out_path_str = str(out)
            return tool_result({
                "sessionId": session.session_id,
                "revision": target_rev if target_rev is not None else session.revision,
                "sha256": digest,
                "changedCues": len(committed_map),
                "outputPath": out_path_str,
                "text": text if out_path_str is None else None,
            })

        if name == "calib_finalize":
            session = require_session(arguments)
            out = ensure_output_path(Path(str(arguments.get("outPath") or (session.work_dir / f"{session.source_path.stem}.calib.srt"))), session)
            req_rev = arguments.get("revision")
            target_rev = int(req_rev) if req_rev is not None else None
            committed_map = session.ledger.cue_map_at_revision(target_rev) if session.ledger is not None else session.committed
            text = materialize_srt_text(session, committed_map)
            if session.ledger is not None:
                ledger_mod.backup_history_output(out, session.ledger.history_dir, session.revision)
            ledger_mod.atomic_write_text(out, text)
            return tool_result({
                "outputPath": str(out),
                "sha256": sha256_text(text),
                "cueCount": len(session.cues),
                "changedCues": len(committed_map),
                "revision": target_rev if target_rev is not None else session.revision,
            })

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
            query_arg = str(arguments["query"])
            mode_arg = str(arguments.get("mode") or "")
            limit_arg = max(1, min(int(arguments.get("limit") or 10), 50))
            queries_raw = arguments.get("queries")
            queries_list = (
                [str(q).strip() for q in queries_raw if str(q).strip()][:120]
                if isinstance(queries_raw, list)
                else []
            )
            payload = kb_lookup(query_arg, mode_arg, limit_arg, queries=queries_list or None)
            # 权威引擎对象级实体（进程内 _mode_export_entities）精确检索 + 参考行确定性预扫。
            if engine_adapter is not None and engine_adapter.available():
                try:
                    mode_key = engine_adapter.mode_key_of(mode_arg)
                    ents = engine_adapter.mode_entities(mode_key)
                    hits = _entity_matches(query_arg, limit_arg, ents)
                    if hits:
                        payload["entityMatches"] = hits
                    if queries_list:
                        for row in payload.get("batchResults") or []:
                            if isinstance(row, dict):
                                row["entityMatches"] = _entity_matches(str(row.get("query") or ""), limit_arg, ents)
                    refs_raw = arguments.get("refs")
                    if isinstance(refs_raw, list):
                        refs_list = [r for r in refs_raw if isinstance(r, dict)][:2000]
                        prescan_limit = max(1, min(int(arguments.get("prescanLimit") or 80), 200))
                        payload["prescanMatches"] = _prescan_refs(refs_list, mode_key, prescan_limit, ents)
                except Exception as exc:  # noqa: BLE001 - 实体检索失败不影响学习库结果
                    payload["entityError"] = str(exc)[:200]
            payload["lyrics"] = lyrics_lookup(query_arg, int(arguments.get("limit") or 8))
            return tool_result(payload)

        if name == "web_search":
            endpoint = os.environ.get("VT_WEB_SEARCH_URL")
            lim = max(1, min(int(arguments.get("limit") or arguments.get("maxResults") or 5), 20))
            if endpoint:
                url = f"{endpoint}?q={urllib.parse.quote(str(arguments['query']))}&limit={lim}"
                payload = web_fetch(url)
                return tool_result({"query": arguments["query"], "raw": payload["text"][:20000], "configured": True})
            # v3 W4：委托权威引擎 calib_web_agent（BWIKI/官方站检索链，免配置）。
            if engine_adapter is not None and engine_adapter.available():
                tools = engine_adapter.web_tools()
                if tools is not None:
                    structured = tools["search_structured"](str(arguments["query"]))
                    results = structured[:lim]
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
            checks = arguments.get("checks") or ["terms", "omission", "anchor_gap"]
            limit = max(1, min(int(arguments.get("limit") or 200), 500))
            findings: list[dict[str, Any]] = []
            if "terms" in checks:
                findings.extend(adapter.audit_terms(session.e_cues, session.committed, session.rules_state))
            if "omission" in checks:
                findings.extend(adapter.audit_omission(session.e_cues, session.committed))
            if "anchor_gap" in checks:
                findings.extend(adapter.audit_anchor_gap(session.e_cues, session.committed, session.mode))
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
            advisories: list[str] = []
            if len(source_lines) != len(new_lines):
                errors.append(f"行数变化：{len(source_lines)} → {len(new_lines)}")
            for line_index, (source_line, new_line) in enumerate(zip(source_lines, new_lines)):
                if is_english_line(source_line) and source_line.strip() != new_line.strip():
                    errors.append(f"第 {line_index + 1} 行为英文参考行，参考行需保持不变")
            if not errors:
                for _code, severity, message in delegate_validate(session, cue, text):
                    if severity == "hard":
                        errors.append(message)
                    else:
                        advisories.append(message)
            return tool_result({
                "sessionId": session.session_id,
                "cueIndex": index,
                "ok": not errors,
                "errors": errors,
                "advisories": advisories,
                "suggestions": advisories,
                "dryRun": True,
            })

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
        # 自动匹配的是模型官方最大输出（deepseek-v4.1-flash 393216 等），硬上限放宽到 1M。
        max_tokens = max(512, min(1048576, max_tokens))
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
        # 官方文档可落地的五档；空值不发，旧值不再把所有高档位压成 high。
        if effort not in ("low", "medium", "high", "xhigh", "max"):
            effort = ""
        body_obj: dict[str, Any] = {
            "model": config["model"],
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if thinking:
            # 兼容模式（DashScope 系）用 enable_thinking；仍不支持时按报错字段单独降级重试。
            body_obj["enable_thinking"] = True
            if effort:
                body_obj["reasoning_effort"] = effort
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

        while True:
            body = json.dumps(body_obj, ensure_ascii=False).encode("utf-8")
            try:
                payload = post(body)
                break
            except urllib.error.HTTPError as exc:
                detail = _redact_secret(exc.read().decode("utf-8", "replace"))[:300]
                # 端点不认思考参数时按报错点名字段单独降级：先丢 reasoning_effort/ enable_thinking
                # 中不支持的字段，另一项仍保留；绝不能因为一个可选参数把整个思考模式打死。
                if thinking and exc.code in (400, 422):
                    low = detail.lower()
                    changed = False
                    if "reasoning_effort" in low and "reasoning_effort" in body_obj:
                        body_obj.pop("reasoning_effort", None)
                        changed = True
                    elif "enable_thinking" in low and "enable_thinking" in body_obj:
                        body_obj.pop("enable_thinking", None)
                        changed = True
                    elif "enable_thinking" in body_obj or "reasoning_effort" in body_obj:
                        body_obj.pop("enable_thinking", None)
                        body_obj.pop("reasoning_effort", None)
                        changed = True
                    if changed:
                        thinking = "enable_thinking" in body_obj
                        continue
                # 个别网关只接受比模型上限更小的 max_tokens：报错里提到 token 就减半重试。
                if exc.code in (400, 413, 422) and "token" in detail.lower() and max_tokens > 1024:
                    max_tokens = max(1024, max_tokens // 2)
                    body_obj["max_tokens"] = max_tokens
                    continue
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
