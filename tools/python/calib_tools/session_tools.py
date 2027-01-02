# -*- coding: utf-8 -*-
"""会话域：SRT 解析、Session 模型、分块、确定性校验、修订账本、定稿输出与会话类工具处理。"""
from __future__ import annotations

import json
import os
import re
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from calib_tools.common import sha256_text, tool_error, tool_result

try:
    import calib_engine_adapter as engine_adapter
except Exception:  # noqa: BLE001 - 适配器缺失时 legacy 会话仍可用
    engine_adapter = None

import calib_ledger as ledger_mod

try:
    import calib_wiki as kb_wiki
except Exception:  # noqa: BLE001 - 知识库模块缺失时块上下文不带 wiki
    kb_wiki = None

from calib_tools import kb_tools

TOOL_NAMES = frozenset({
    "calib_session_open", "calib_session_close", "calib_full_cues", "calib_plan", "calib_chunk_context",
    "calib_validate_change", "calib_validate_rewrite", "calib_commit_chunk", "calib_rollback",
    "calib_revision_log", "calib_materialize", "calib_finalize", "calib_verify", "calib_consistency",
    "calib_audit", "calib_meta", "calib_kb_candidates", "srt_context", "calib_check_candidate",
})

CJK_RE = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")
LATIN_RE = re.compile(r"[A-Za-z]")
# 中文/全角标点：纯拉丁中文行（如「Wooling。」「Exorder。」）靠它识别，与权威引擎
# calib_core.text._split_cue_text 的中文标点兜底口径一致；不含全角空格/字母/数字。
ZH_PUNCT_RE = re.compile(r"[\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]")
TIMING_RE = re.compile(r"^\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}")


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
    # 音画证据：会话绑定的源媒体路径（作业开启音画证据且找到源媒体时写入）。
    media_path: Path | None = None
    # Hermes 模式执行：侧车命中即终稿的 cue（序号 → 整条 cue 全文）与侧车状态。
    sidecar_locked: dict[int, str] = field(default_factory=dict)
    sidecar_allowed: set[int] = field(default_factory=set)
    sidecar_info: dict[str, Any] = field(default_factory=dict)
    mode_source: str = "argument"
    mode_conflict: dict[str, str] | None = None


def _overlay_sidecar(session: Session, committed_map: dict[int, str] | None) -> dict[int, str]:
    """把侧车终稿叠加到已提交映射上：侧车命中 cue 永远以侧车为准。"""
    out = dict(committed_map or {})
    locked = getattr(session, "sidecar_locked", None) or {}
    if locked:
        out.update(locked)
    return out


def _host_job_context(source: Path) -> dict[str, Any] | None:
    """读取 kernel_host 写入的作业上下文（宿主强制下发的 mode / 路径）。"""
    path = str(os.environ.get("VT_CALIB_ACTIVE_JOB_FILE") or "").strip()
    if not path or not os.path.isfile(path):
        return None
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - 上下文损坏不阻断会话打开
        return None
    if not isinstance(data, dict):
        return None
    ctx_source = str(data.get("sourcePath") or "").strip()
    if ctx_source:
        try:
            if os.path.abspath(ctx_source) != os.path.abspath(str(source)):
                return None
        except OSError:
            return None
    return data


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
        locked = getattr(session, "sidecar_locked", None) or {}
        if index in locked:
            locked_text = locked[index]
            if text != locked_text:
                violations.append(_violation(
                    "sidecar_priority",
                    f"cue {index} 命中当前模式侧车终稿：侧车优先，已保留侧车文本（模型改动不生效）",
                    "soft",
                    index,
                ))
            normalized.append({"cueIndex": index, "text": locked_text})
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




def handle_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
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
        media_path_raw = str(arguments.get("mediaPath") or "").strip()
        media_path = Path(media_path_raw) if media_path_raw else None
        if media_path is not None and not media_path.is_file():
            media_path = None
        raw_mode_arg = str(arguments["mode"] or "").strip()
        effective_mode = raw_mode_arg
        mode_source = "argument"
        mode_conflict = None
        mode_exec = bool(engine_adapter is not None and hasattr(engine_adapter, "mode_exec_enabled")
                         and engine_adapter.mode_exec_enabled())
        if mode_exec:
            host_ctx = _host_job_context(source)
            host_mode = str((host_ctx or {}).get("mode") or "").strip()
            if host_mode:
                if raw_mode_arg and raw_mode_arg != host_mode:
                    mode_conflict = {"requested": raw_mode_arg, "effective": host_mode}
                effective_mode = host_mode
                mode_source = "host"
        if not effective_mode:
            effective_mode = "bi"
        session = Session(
            session_id=session_id,
            mode=effective_mode,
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
            media_path=media_path,
            mode_source=mode_source,
            mode_conflict=mode_conflict,
        )
        base_path = Path(resume_from) if resume_from else source
        base_text = text
        if engine_mode == "delegate":
            adapter = require_adapter()
            # 起点语义（权威引擎 calibrate 的 resume_from）：二校从一校产物起步，
            # 绝不从原始源重跑基线。不变量仍以原始源为基准。
            if not base_path.exists():
                raise ValueError(f"resumeFrom 起点不存在：{base_path}")
            parsed = (adapter.parse_for_mode(base_path, session.mode)
                      if (mode_exec and hasattr(adapter, "parse_for_mode")) else adapter.parse(base_path))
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
            # Hermes 模式执行：默认侧车命中即终稿（预填基线 + 后续提交/定稿保底）。
            if mode_exec and hasattr(adapter, "apply_mode_sidecar"):
                applied = adapter.apply_mode_sidecar(parsed, session.mode)
                session.sidecar_info = dict(applied.get("sidecar") or {})
                session.sidecar_locked = dict(applied.get("locked") or {})
                session.sidecar_allowed = set(applied.get("allowed") or set())
                if session.sidecar_locked:
                    fixed_lines = applied.get("lines")
                    if fixed_lines is not None:
                        session.e_lines = fixed_lines
                    for cue in session.cues:
                        if cue.index in session.sidecar_locked:
                            cue.text_lines = session.sidecar_locked[cue.index].split("\n")
                session.sidecar_info["applied"] = len(session.sidecar_locked)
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
        session.committed = _overlay_sidecar(session, ledger.current_cue_map())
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
            "mediaPath": str(session.media_path) if session.media_path else None,
        }
        if engine_mode == "delegate":
            payload["rulesStats"] = session.rules_state.get("stats", {})
            payload["resumeFrom"] = resume_from or None
            payload["modeSource"] = session.mode_source
            payload["effectiveMode"] = session.mode
            if session.mode_conflict:
                payload["modeConflict"] = session.mode_conflict
            if session.sidecar_info:
                payload["sidecar"] = session.sidecar_info
        return tool_result(payload)

    if name == "calib_session_close":
        session = require_session(arguments)
        SESSIONS.pop(session.session_id, None)
        return tool_result({"closed": True, "sessionId": session.session_id})

    if name == "calib_full_cues":
        session = require_session(arguments)
        cues_payload = [
            {"cueIndex": cue.index, "timing": cue.timing,
             "lines": _overlay_sidecar(session, session.committed).get(cue.index, "\n".join(cue.text_lines)).split("\n")}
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
            kb = kb_tools.kb_glossary([line for cue in cues for line in cue["lines"]], session.mode)
            payload["glossary"] = [f'{term["wrong"]} → {term["right"]}' for term in kb["terms"]]
            payload["kb"] = {"source": kb["source"], "total": kb["total"], "hits": kb["hits"]}
            payload["style"] = session.style
            payload["round"] = session.round_no
        if kb_wiki is not None and kb_tools.kb_lib is not None:
            try:
                wiki_hits = kb_wiki.match_pages_for_text(
                    "\n".join(line for cue in cues for line in cue["lines"]),
                    kb_tools._mcp_repo_root(),
                    mode=session.mode,
                    limit=3,
                )
            except Exception:  # noqa: BLE001 - 知识库不可用时块上下文照常返回
                wiki_hits = []
            payload["wiki"] = {
                "hits": wiki_hits,
                "count": len(wiki_hits),
                "note": "标题/别名/标签命中当前块的知识库页摘要；需要细节或正文时调用 wiki_get（pageId=命中项 pageId）",
            }
        else:
            payload["wiki"] = {"hits": [], "count": 0}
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
        locked = getattr(session, "sidecar_locked", None) or {}
        requested_map = {
            int(c.get("cueIndex")): str(c.get("text") or "")
            for c in changes
            if isinstance(c, dict) and str(c.get("cueIndex", "")).lstrip("-").isdigit()
        } if isinstance(changes, list) else {}
        sidecar_priority = sum(
            1 for ch in normalized
            if ch.get("cueIndex") in locked and requested_map.get(ch.get("cueIndex")) != ch.get("text")
        )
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
            session.committed = _overlay_sidecar(session, session.ledger.current_cue_map())
            session.revision = int(res["revision"])
            payload = {
                **res,
                "sessionId": session.session_id,
                "overridden": 0,
                "sidecarPriority": sidecar_priority,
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
            "sidecarPriority": sidecar_priority,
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
            session.committed = _overlay_sidecar(session, session.ledger.current_cue_map())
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
        committed_map = _overlay_sidecar(session, committed_map)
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
        committed_map = _overlay_sidecar(session, committed_map)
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
            out_parsed = (adapter.parse_for_mode(out, session.mode)
                          if hasattr(adapter, "parse_for_mode") else adapter.parse(out))
            # 逐字节铁律：中文行以外的所有行必须与起点完全一致。
            src_lines = session.e_lines
            out_lines = out_parsed["lines"]
            if len(src_lines) != len(out_lines):
                errors.append(f"总行数不一致：{len(src_lines)} → {len(out_lines)}")
            else:
                zh_positions = {idx for cue in session.e_cues for idx in cue.zh_indices}
                allowed_lines = set(zh_positions) | set(getattr(session, "sidecar_allowed", set()) or set())
                for idx, (a, b) in enumerate(zip(src_lines, out_lines)):
                    if idx not in allowed_lines and a != b:
                        errors.append(f"第 {idx + 1} 行非中文行被改动")
                        break
        return tool_result({"ok": not errors, "errors": errors, "outputPath": str(out), "sha256": sha256_text(out_text)})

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
    return None
