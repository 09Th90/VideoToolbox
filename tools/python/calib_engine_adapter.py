#!/usr/bin/env python3

"""v3 W4：权威引擎薄适配器。

发现并懒导入旧工程（视频工具箱）的 calib_ai_agent，把确定性领域逻辑
（分块 / 规则 / 证据校验 / 跨 cue 一致性 / 重建 / 片源档案 / 学习候选）
委托给权威实现。MCP 壳只保留会话 / 分块登记 / 提交 / 幂等 / 不变量。

发现顺序：
1. VT_CALIB_ENGINE_ROOT —— 显式指定引擎根（指定但无效时**硬失败**，不静默回退）；
2. VT_PYTHON_ROOT —— v2 既有约定；
3. 仓库内引擎 —— <TS 仓>/engine；
4. 相邻目录 —— 旧版 TS 仓同级 `视频工具箱`（仅迁移期兜底）；
5. VT_CALIB_ENGINE_SNAPSHOT —— 打包快照目录（app.asar.unpacked 布局）。

纪律：
- 引擎不可用时 available=False + error 可操作提示；调用方（MCP）以工具错误呈现，
  绝不静默降级成第二套实现；
- 一进程内实体/规则按模式缓存；不写任何知识库（候选只产出、不入库）；
- 所有函数纯确定性（零 LLM）；LLM 部分由 Host 网关侧子代理承担。
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

_ENGINE: Any = None
_ENGINE_ERROR: str = ""
_ENGINE_ROOT: Path | None = None
_ENTITIES_CACHE: dict[str, list[dict[str, Any]]] = {}


def _candidate_roots() -> list[tuple[str, Path]]:
    roots: list[tuple[str, Path]] = []
    explicit = (os.environ.get("VT_CALIB_ENGINE_ROOT") or "").strip()
    if explicit:
        roots.append(("VT_CALIB_ENGINE_ROOT", Path(explicit)))
    pyroot = (os.environ.get("VT_PYTHON_ROOT") or "").strip()
    if pyroot:
        roots.append(("VT_PYTHON_ROOT", Path(pyroot)))
    # 本文件在 <repo>/tools/python/ 下：parents[2]=主仓根，权威引擎在 <repo>/engine。
    repo_root = Path(__file__).resolve().parents[2]
    roots.append(("repo-engine", repo_root / "engine"))
    # 兼容分仓旧布局 <repo>/tools/engine。
    tools_engine = Path(__file__).resolve().parents[1] / "engine"
    if tools_engine != repo_root / "engine":
        roots.append(("repo-tools-engine", tools_engine))
    # 迁移期兜底：旧工程「视频工具箱」与 TS 仓同级。
    sibling = Path(__file__).resolve().parents[2] / "视频工具箱"
    roots.append(("sibling", sibling))
    snapshot = (os.environ.get("VT_CALIB_ENGINE_SNAPSHOT") or "").strip()
    if snapshot:
        roots.append(("VT_CALIB_ENGINE_SNAPSHOT", Path(snapshot)))
    return roots


def _load() -> Any:
    global _ENGINE, _ENGINE_ERROR, _ENGINE_ROOT
    if _ENGINE is not None or _ENGINE_ERROR:
        return _ENGINE
    explicit = (os.environ.get("VT_CALIB_ENGINE_ROOT") or "").strip()
    for source, root in _candidate_roots():
        engine_dir = root / "src" / "features" / "calibrate"
        module_file = engine_dir / "calib_ai_agent.py"
        if not module_file.is_file():
            if explicit and source == "VT_CALIB_ENGINE_ROOT":
                _ENGINE_ERROR = f"VT_CALIB_ENGINE_ROOT 指定的引擎不存在：{module_file}"
                return None
            continue
        try:
            for path in (str(engine_dir), str(root / "src")):
                if path not in sys.path:
                    sys.path.insert(0, path)
            import calib_ai_agent as engine  # noqa: PLC0415 - 懒导入，发现失败不拖垮 MCP 壳

            _ENGINE = engine
            _ENGINE_ROOT = root
            return _ENGINE
        except Exception as exc:  # noqa: BLE001
            _ENGINE_ERROR = f"引擎导入失败（{module_file}）：{type(exc).__name__}: {exc}"
            return None
    _ENGINE_ERROR = (
        "未找到权威校准引擎（calib_ai_agent.py）。请设置 VT_CALIB_ENGINE_ROOT "
        "指向引擎根目录，或确保 VT_PYTHON_ROOT / <TS 仓>/engine / 打包快照可用。"
    )
    return None


def available() -> bool:
    return _load() is not None


def status() -> dict[str, Any]:
    _load()
    return {
        "available": _ENGINE is not None,
        "root": str(_ENGINE_ROOT) if _ENGINE_ROOT else None,
        "error": _ENGINE_ERROR or None,
    }


def engine() -> Any:
    eng = _load()
    if eng is None:
        raise RuntimeError(_ENGINE_ERROR or "权威引擎不可用")
    return eng


_MODE_WRAPPER_RE = re.compile(r"^(?:DETECT=|MODE=)+", re.I)
_MODE_SIMPLE_FLAGS = {
    "ak": "--ak", "endo": "--endo", "zho": "--zho", "pgr": "--pgr",
    "limbus": "--limbus", "pbz": "--pbz", "wwoc": "--wwoc", "react": "--react",
    "fix-en": "--fix-en",
}


def clean_mode_text(mode: str) -> str:
    """剥离壳层包装（DETECT= / MODE= 前缀、--mode、前导 --），不做注册表判定。

    兼容历史 bug 产出的 'DETECT=bi'、'mode wuwa-bi'、'--mode ak-ja' 等字符串。
    注意：只用于知识库作用域/查询入口；会话身份 session.mode 由调用方保持原值。
    """
    raw = str(mode or "").strip()
    for _ in range(4):
        prev = raw
        raw = _MODE_WRAPPER_RE.sub("", raw).strip()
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


def normalize_kb_mode(mode: str, default: str = "bi") -> str:
    """把壳模式字符串归一为 MODE_REGISTRY 可用的 KB 模式键（wuwa-bi 等别名归 bi）。"""
    raw = clean_mode_text(mode)
    if not raw:
        return default
    low = raw.lower()
    if low in ("wuwa-bi", "wuwa", "ww"):
        return "bi"
    engine()  # 确保 engine/src 已加入 sys.path
    from calib_core.data.modes import MODE_REGISTRY, normalize_mode  # noqa: PLC0415

    if raw in MODE_REGISTRY:
        return raw
    if low in MODE_REGISTRY:
        return low
    mapped = normalize_mode(low) or normalize_mode(raw)
    if str(mapped or "").lower() in ("wuwa-bi", "wuwa", "ww"):
        return "bi"
    return str(mapped or default)


def mode_key_of(mode: str) -> str:
    """壳模式字符串 → 干净引擎/KB 模式键（不拼 '--mode'，避免切出 'mode xxx'）。"""
    return normalize_kb_mode(mode, default="bi")


def mode_flag_of(mode: str) -> str:
    if not clean_mode_text(mode):
        return ""
    key = mode_key_of(mode)
    return _MODE_SIMPLE_FLAGS.get(key, f"--mode {key}")


def parse(path: str | Path) -> dict[str, Any]:
    """引擎 parse_srt：保留原始行数组 / CRLF / BOM / 中文行与参考行布局。"""
    lines, cues, crlf, bom = engine().parse_srt(str(path))
    return {"lines": lines, "cues": cues, "crlf": crlf, "bom": bom}


_HANGUL_RE = re.compile(r"[\uac00-\ud7a3\u3130-\u318f]")
_MODE_EXEC_ENV = "VT_CALIB_HERMES_MODE_EXEC"


def mode_exec_enabled() -> bool:
    """Hermes 是否执行宿主 mode / 版式 / 侧车（默认开，=0 回退旧行为）。"""
    return str(os.environ.get(_MODE_EXEC_ENV, "1")).strip() not in ("0", "false", "False", "off", "OFF")


def mode_layout(mode: str) -> str:
    """取归一模式键对应的注册表版式；未知模式按 first_zh 兜底。"""
    engine()
    from calib_core.data.modes import MODE_REGISTRY  # noqa: PLC0415
    key = mode_key_of(mode)
    return str((MODE_REGISTRY.get(key) or {}).get("layout") or "first_zh")


def _layout_positions(texts: list[str], layout: str) -> tuple[list[int], list[int]]:
    """按注册表版式拆 cue 文本行的 (中文行/目标行下标, 参考行下标)。"""
    n = len(texts)
    if n <= 0:
        return [], []
    if layout == "ref_first":
        if n >= 2:
            return [n - 1], list(range(n - 1))
        return [], [0]
    if layout == "ko_zh":
        if n == 1:
            # 引擎口径：单文本行 cue 不进入 ko_zh 中文行编辑（侧车单行特判在 apply_mode_sidecar 处理）
            return [], [0]
        # 引擎 ko_zh 分支：含谚文=参考行，其余=中文行
        zh = [i for i, t in enumerate(texts) if not _HANGUL_RE.search(t)]
        ref = [i for i in range(n) if i not in zh]
        return zh, ref
    if layout == "endo_zh":
        # 终末地单语/双语：中文行全部为目标行（单行中文也参与）。
        zh, ref = engine()._split_text_lines(texts)
        return list(zh), list(ref)
    if n == 1:
        # 其余版式沿用引擎口径：单文本行 cue 视为无独立中文行。
        return [], [0]
    zh, ref = engine()._split_text_lines(texts)
    return list(zh), list(ref)


def _rewrite_cue_positions(cue: Any, lines: list[str], layout: str) -> None:
    texts = lines[cue.start:cue.end]
    zh_pos, ref_pos = _layout_positions(texts, layout)
    cue.zh_indices = [cue.start + i for i in zh_pos]
    cue.ref_indices = [cue.start + i for i in ref_pos]
    cue.zh_lines = [texts[i] for i in zh_pos]
    cue.ref_lines = [texts[i] for i in ref_pos]
    cue.ref_line = " ".join(cue.ref_lines)


def parse_for_mode(path: str | Path, mode: str | None = None) -> dict[str, Any]:
    """按注册表版式解析：返回 lines/cues/crlf/bom，每 cue 的 zh_indices/ref_indices 与引擎一致。"""
    parsed = parse(path)
    layout = mode_layout(mode or "bi")
    if layout != "first_zh":
        for cue in parsed["cues"]:
            _rewrite_cue_positions(cue, parsed["lines"], layout)
    return parsed


def mode_sidecar(mode: str) -> dict[str, Any]:
    """读取模式注册表的默认侧车（含路径与行数）；不校验片源签名。"""
    engine()
    from calib_core import engine as core_eng  # noqa: PLC0415
    from calib_core.data.modes import MODE_REGISTRY  # noqa: PLC0415
    key = mode_key_of(mode)
    entry = MODE_REGISTRY.get(key) or {}
    path = entry.get("sidecar")
    if not path:
        return {"modeKey": key, "path": None, "rows": {}, "skippedReason": "no-sidecar"}
    if not os.path.isfile(path):
        return {"modeKey": key, "path": path, "rows": {}, "skippedReason": "missing-file"}
    rows = core_eng._load_override_tsv(path)
    if not rows:
        return {"modeKey": key, "path": path, "rows": {}, "skippedReason": "empty-sidecar"}
    return {"modeKey": key, "path": path, "rows": rows, "skippedReason": None}


def apply_mode_sidecar(parsed: dict[str, Any], mode: str) -> dict[str, Any]:
    """把模式默认侧车按注册表版式套到解析结果上（侧车命中即终稿）。

    返回：
      locked       {cue序号(int): 应用侧车后的整条 cue 全文（多行用 \\n）}
      allowed      被侧车改动的引擎 lines 下标集合（verify 允许变化的行）
      sidecar      {modeKey,path,rows,applied,skippedReason}
    """
    out: dict[str, Any] = {"locked": {}, "allowed": set(),
                           "sidecar": {"modeKey": mode_key_of(mode), "path": None, "rows": 0,
                                       "applied": 0, "skippedReason": None}}
    if not mode_exec_enabled():
        out["sidecar"]["skippedReason"] = "mode-exec-disabled"
        return out
    engine()
    from calib_core import engine as core_eng  # noqa: PLC0415
    key = mode_key_of(mode)
    from calib_core.data.modes import MODE_REGISTRY  # noqa: PLC0415
    entry = MODE_REGISTRY.get(key) or {}
    side = mode_sidecar(key)
    out["sidecar"].update({
        "modeKey": key,
        "path": side.get("path"),
        "rows": len(side.get("rows") or {}),
        "skippedReason": side.get("skippedReason"),
    })
    rows = side.get("rows") or {}
    if not rows:
        return out
    lines = parsed["lines"]
    src_sig = core_eng._srt_signature(lines)
    sig = core_eng._sidecar_signature(rows)
    if not core_eng._sidecar_fits(sig, src_sig):
        out["sidecar"]["skippedReason"] = "signature-mismatch"
        out["sidecar"].update({"sourceSignature": list(src_sig), "sidecarSignature": list(sig)})
        return out

    layout = str(entry.get("layout") or "first_zh")
    layers = set(entry.get("layers") or ())
    fixed = list(lines)
    touched_cues: dict[int, set[int]] = {}
    applied_cues: set[int] = set()
    for cue in parsed["cues"]:
        num_raw = str(cue.num)
        if num_raw not in rows:
            continue
        try:
            num = int(num_raw)
        except ValueError:
            continue
        texts = lines[cue.start:cue.end]
        if not texts:
            continue
        zh_pos, ref_pos = _layout_positions(texts, layout)
        target_rel: int | None = None
        allow_nocjk = "override_nocjk" in layers
        if layout == "ko_zh":
            if len(texts) == 1:
                if allow_nocjk and _HANGUL_RE.search(texts[0]):
                    target_rel = 0
            elif zh_pos:
                # 引擎 ko_zh：单中文行直接命中；多中文行只命中末文本行（若末行为中文则=最后一个中文行）
                target_rel = zh_pos[-1]
        elif layout in ("first_zh", "ref_first", "bilingual", "sidecar"):
            if zh_pos:
                target_rel = zh_pos[0]
            elif allow_nocjk:
                target_rel = len(texts) - 1 if layout == "ko_zh" else (0 if texts else None)
            elif len(texts) == 1 and "override_single" in layers:
                target_rel = 0
        elif layout == "ak_zh":
            if zh_pos and ref_pos:
                target_rel = zh_pos[0]
            elif len(texts) == 1 and "override_single" in layers:
                target_rel = 0
        elif layout == "endo_zh":
            # 引擎 endo_zh 分支没有侧车覆盖槽；不应用
            continue
        if target_rel is None:
            continue
        val = str(rows[num_raw])
        new_ref = None
        if "\n" in val and len(texts) == 2:
            parts = val.split("\n")
            if len(parts) == 2:
                val, new_ref = parts[0], parts[1]
        target_abs = cue.start + target_rel
        if val != fixed[target_abs]:
            fixed[target_abs] = val
            out["allowed"].add(target_abs)
            touched_cues.setdefault(num, set()).add(target_abs)
        if new_ref is not None and ref_pos:
            # 两行式侧车（中文\n参考行）：参考行也写入终稿；verify 允许该行变化。
            ref_rel = ref_pos[-1] if layout not in ("ko_zh",) else (ref_pos[0] if ref_pos else None)
            if ref_rel is not None:
                ref_abs = cue.start + ref_rel
                if fixed[ref_abs] != new_ref:
                    fixed[ref_abs] = new_ref
                    out["allowed"].add(ref_abs)
                    touched_cues.setdefault(num, set()).add(ref_abs)
        # 侧车命中即锁定该 cue（即使文本恰好相同也锁定）
        cue_lines = fixed[cue.start:cue.end]
        out["locked"][num] = "\n".join(cue_lines)
        applied_cues.add(num)
    out["applied"] = len(applied_cues)
    out["sidecar"]["applied"] = len(applied_cues)
    out["lines"] = fixed
    return out


def cue_tuples(cues: list[Any]) -> list[tuple[str, str, str]]:
    """引擎 Cue → (num, zh, ref) 三元组（plan/rules/meta 的输入形状）。"""
    return [(c.num, "\n".join(c.zh_lines or []), c.ref_line or "") for c in cues]


def spans_of(cues: list[Any]) -> dict[str, tuple[int, int]]:
    eng = engine()
    spans: dict[str, tuple[int, int]] = {}
    for cue in cues:
        parsed = eng._parse_span(cue.time_line)
        if parsed:
            spans[cue.num] = parsed
    return spans


def plan(cues: list[Any], max_cues: int, max_chars: int) -> list[list[str]]:
    """句子边界感知分块；返回每块的 cue 序号列表（顺序不变、恰好覆盖一次）。"""
    eng = engine()
    tuples = cue_tuples(cues)
    chunks = eng.plan_chunks(tuples, max_cues, max_chars, sentence_aware=True, spans=spans_of(cues))
    return [[num for num, _zh, _ref in chunk] for chunk in chunks]


def script_path() -> Path | None:
    root = _ENGINE_ROOT
    if root is None:
        return None
    script = root / "subtitle_calib_merged.py"
    return script if script.is_file() else None


_MODE_ENTITIES_CACHE: dict[str, list[dict[str, Any]]] = {}


def mode_entities(mode_key: str) -> list[dict[str, Any]]:
    """进程内 _mode_export_entities（与 kb-export --json 同源同排序），按归一模式键缓存。

    不走子进程 + 临时目录，也不依赖 script_path()（避免 _ENGINE_ROOT 未初始化把 [] 永久缓存）。
    """
    key = normalize_kb_mode(mode_key, default="bi")
    if key in _MODE_ENTITIES_CACHE:
        return _MODE_ENTITIES_CACHE[key]
    engine()
    from calib_core.kb import _mode_export_entities  # noqa: PLC0415

    try:
        raw = _mode_export_entities(key)
        result = sorted(
            (e for e in raw if isinstance(e, dict)),
            key=lambda e: (-len(e.get("variants") or []), str(e.get("canonical") or "")),
        )
    except Exception:  # noqa: BLE001 - KB 载入失败按空实体处理，调用方显式降级
        result = []
    _MODE_ENTITIES_CACHE[key] = result
    _ENTITIES_CACHE[key] = result
    return result


def entities(mode_key: str) -> list[dict[str, Any]]:
    """载入对象级实体（进程内缓存；与 kb-export 同源同序）。"""
    return mode_entities(mode_key)


def compile_latin_alternation(pairs: list[tuple[str, Any]], boundary: bool = True) -> tuple[Any, dict[str, list[Any]]]:
    """复用 calib_core.kb._audit_build_alt 构建长键优先的拉丁词边界交替正则（大小写敏感）。"""
    engine()
    from calib_core.kb import _audit_build_alt  # noqa: PLC0415

    return _audit_build_alt(pairs, boundary=boundary)


def _proper_name(value: Any) -> bool:
    """官方名过滤：KB 里混进过「less of the」「less」这类句子碎片，
    它们会被 rewrite 的 canonical 保护误判成「改坏官方名」（如 Zenless → 绝区零）。
    官方名至少要有大写开头的拉丁词或含中文；全小写的普通词一律不算。
    """
    text = str(value or "").strip()
    if not text:
        return False
    if any("\u3400" <= ch <= "\u9fff" for ch in text):
        return True
    words = re.findall(r"[A-Za-z][A-Za-z'’\-]*", text)
    return any(word[:1].isupper() for word in words)


def build_rules(mode: str, work: str = "", extra_entities: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    eng = engine()
    key = mode_key_of(mode)
    ents = entities(key)
    rules, excludes, canonicals, stats = eng.build_rules(
        ents, key, work=work, include_names=False, extra_entities=extra_entities or []
    )
    if isinstance(canonicals, (set, list, tuple)):
        canonicals = {c for c in canonicals if _proper_name(c)}
    return {"rules": rules, "excludes": excludes, "canonicals": canonicals, "stats": stats, "modeKey": key}


def chunk_rules(rules: list[tuple[str, str]], canonicals: Any, chunk_tuples: list[tuple[str, str, str]]) -> dict[str, Any]:
    eng = engine()
    text, hot = eng.select_rules_for_chunk(rules, chunk_tuples)
    if not text:
        text = eng.fallback_rules_text(canonicals)
    return {"rulesText": text, "hot": hot, "glossary": [line for line in text.split("\n") if "→" in line]}


def validate_change(old: str, new: str, rules: Any, excludes: Any, canonicals: Any,
                    ref_line: str = "", verified_evidence: str = "", evidence: Any = None) -> dict[str, Any]:
    ok, why, suspect = engine().validate_change(
        old, new, rules, excludes, canonicals,
        ref_line=ref_line, verified_evidence=verified_evidence, evidence=evidence
    )
    return {"ok": bool(ok), "reason": why, "suspectNewWrong": bool(suspect)}


def validate_rewrite(old: str, new: str, rules: Any, excludes: Any, canonicals: Any,
                     ref_line: str = "", verified_evidence: str = "", evidence: Any = None) -> dict[str, Any]:
    ok, why, review = engine().validate_rewrite(
        old, new, rules, excludes, canonicals,
        ref_line=ref_line, verified_evidence=verified_evidence, evidence=evidence
    )
    return {"ok": bool(ok), "reason": why, "needsReview": bool(review)}


def consistency(cues: list[Any], mapping: dict[str, str]) -> list[dict[str, Any]]:
    return engine()._cross_cue_consistency(cues, mapping)


def rebuild(lines: list[str], cues: list[Any], mapping: dict[str, str], crlf: bool, bom: bool) -> str:
    return engine().rebuild_srt(lines, cues, mapping, crlf, bom)


def zh_mapping(cues: list[Any], committed: dict[int, str]) -> dict[str, str]:
    """壳 committed（整条文本）→ 引擎 mapping（仅中文行）。按引擎行位置提取。"""
    mapping: dict[str, str] = {}
    for cue in cues:
        text = committed.get(int(cue.num))
        if text is None or not cue.zh_indices:
            continue
        new_lines = text.split("\n")
        zh_new = [new_lines[idx - cue.start] for idx in cue.zh_indices if 0 <= idx - cue.start < len(new_lines)]
        if len(zh_new) == len(cue.zh_indices):
            mapping[cue.num] = "\n".join(zh_new)
    return mapping


def meta_sample(cues: list[Any], context_tokens: int = 1000000) -> list[tuple[str, str, str]]:
    eng = engine()
    return eng._sample_cues(cue_tuples(cues), *eng.meta_sample_budget(context_tokens))


def meta_prompt(mode: str, src: str, sample_text: str, accepted: list[Any],
                round_no: int = 1, tag_count: int = 10, orig_title: str = "") -> str:
    eng = engine()
    return eng._meta_prompt(mode_flag_of(mode), src, sample_text, accepted, round_no, tag_count, orig_title=orig_title)


def meta_finalize(raw: str, cues: list[Any], orig_title: str = "", tag_count: int = 10) -> dict[str, Any]:
    """build_meta 的确定性尾段：解析模型 JSON → tag 佐证过滤/分层补足 → 档案对象。"""
    eng = engine()
    obj = eng._parse_meta_json(raw)
    tuples = cue_tuples(cues)
    hay_zh = " ".join(zh for _n, zh, _e in tuples)
    hay_en = " ".join((en or "") for _n, _zh, en in tuples).lower()
    if orig_title:
        hay_zh = (hay_zh + " " + str(orig_title)).strip()
        hay_en = (hay_en + " " + str(orig_title).lower()).strip()
    tags = eng._build_tags(
        [str(t) for t in (obj.get("tags") or []) if str(t).strip()],
        hay_zh, hay_en, tag_count, None
    )
    title = str(obj.get("title") or "").strip()
    if not title and orig_title:
        title = str(orig_title)
    return {
        "title": title,
        "tags": tags,
        "orig_title": str(orig_title or ""),
        "official_terms": [x for x in (obj.get("official_terms") or []) if isinstance(x, dict)][:60],
        "script_suggestions": [x for x in (obj.get("script_suggestions") or []) if isinstance(x, dict)][:60],
        "parsed": bool(obj),
    }


_CJK_RE = re.compile(r"[\u3400-\u9fff]")
_GENERIC_TERMS = {
    "我们", "他们", "你们", "这个", "那个", "什么", "怎么", "因为", "所以", "但是",
    "如果", "就是", "不是", "可以", "没有", "一个", "这里", "那里", "现在", "时候",
    "知道", "觉得", "真的", "已经", "还是", "然后", "东西", "事情", "问题",
}


def _cue_zh_text(cue: Any, committed: dict[int, str]) -> str:
    """当前 cue 的中文行文本（已提交优先，未提交回退源文）。"""
    text = committed.get(int(cue.num))
    if text is None:
        return "\n".join(cue.zh_lines or [])
    lines = text.split("\n")
    return "\n".join(
        lines[idx - cue.start] for idx in cue.zh_indices
        if 0 <= idx - cue.start < len(lines)
    )


def audit_terms(cues: list[Any], committed: dict[int, str], rules_state: dict[str, Any]) -> list[dict[str, Any]]:
    """全片确定性别名残留扫描：仍含已知错形且未出现官方名的 cue。

    只报高置信规则：wrong>=2 字、非泛词、right 属于 canonical（或 wrong>=3）。
    """
    rules = rules_state.get("rules") or []
    canon = {str(c) for c in (rules_state.get("canonicals") or set()) if len(str(c)) >= 2}
    findings: list[dict[str, Any]] = []
    seen: set[tuple[int, str]] = set()
    for cue in cues:
        text = _cue_zh_text(cue, committed)
        if not text:
            continue
        for pair in rules:
            if not isinstance(pair, (tuple, list)) or len(pair) < 2:
                continue
            wrong, right = str(pair[0] or ""), str(pair[1] or "")
            if len(wrong) < 2 or not right or wrong == right or wrong in _GENERIC_TERMS:
                continue
            if right not in canon and len(wrong) < 3:
                continue
            if wrong not in text or right in text:
                continue
            key = (int(cue.num), wrong)
            if key in seen:
                continue
            seen.add(key)
            findings.append({
                "kind": "term_missed",
                "nums": [int(cue.num)],
                "detail": f"残留错形「{wrong}」→「{right}」",
            })
    return findings


def audit_omission(cues: list[Any], committed: dict[int, str]) -> list[dict[str, Any]]:
    """启发式疑似漏译：空中文/无 CJK/与英文行相同/英文长而中文过短/ERROR 标记。"""
    findings: list[dict[str, Any]] = []
    for cue in cues:
        zh = _cue_zh_text(cue, committed)
        ref = str(cue.ref_line or "").strip()
        cjk = len(_CJK_RE.findall(zh))
        reason = ""
        if not zh.strip():
            reason = "中文行为空"
        elif re.search(r"(ERROR|未翻译|待翻译|TODO)", zh, re.I):
            reason = "含未翻译标记"
        elif ref and zh.strip().lower() == ref.lower():
            reason = "中文与英文参考行相同"
        elif ref and len(ref.split()) >= 4 and cjk < 4:
            reason = f"英文 {len(ref.split())} 词而中文仅 {cjk} 个汉字"
        if not reason:
            continue
            findings.append({
                "kind": "omission_suspect",
                "nums": [int(cue.num)],
                "detail": f"疑似漏译（{reason}）：{zh.strip()[:60] or '（空）'} / EN: {ref[:80]}",
            })
    return findings


_ANCHOR_GAP_CACHE: dict[str, tuple[Any, dict[str, list[str]]]] = {}


def _anchor_gap_table(mode_key: str) -> tuple[Any, dict[str, list[str]]]:
    """本模式生效实体的完整英文短语锚点表（CJK 官方名专用；不拆 ctx 单词碎片）。"""
    if mode_key in _ANCHOR_GAP_CACHE:
        return _ANCHOR_GAP_CACHE[mode_key]
    from calib_core.kb import _AUDIT_STOP  # noqa: PLC0415

    stop_lower = {str(s).lower() for s in _AUDIT_STOP}
    pairs: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for e in mode_entities(mode_key):
        canon = str(e.get("canonical") or "").strip()
        if not canon or not re.search(r"[\u3400-\u9fff]", canon):
            # 拉丁官方名（如 Corey / Silent Street 807）在中文行保留拉丁合法，不报缺口
            continue
        raw_en = str(e.get("en") or "")
        for part in re.split(r"[/,;]", raw_en):
            nm = " ".join(part.strip().split())
            if not nm or not re.fullmatch(r"[A-Za-z][A-Za-z'\- ]*", nm):
                continue
            words = nm.split()
            if len(words) >= 2:
                if len(nm) < 5:
                    continue
            elif len(nm) < 6 or nm.lower() in stop_lower:
                continue
            key = (nm, canon)
            if key not in seen:
                seen.add(key)
                pairs.append(key)
    rx, idx = compile_latin_alternation(pairs, boundary=True)
    norm_idx = {k: [str(x) for x in vals] for k, vals in (idx or {}).items()}
    val = (rx, norm_idx)
    _ANCHOR_GAP_CACHE[mode_key] = val
    return val


def audit_anchor_gap(cues: list[Any], committed: dict[int, str], mode: str) -> list[dict[str, Any]]:
    """参考行命中本模式实体完整英文锚点、但中文行未出现对应官方名的漏校候选。

    - 大小写敏感 + 拉丁词边界：'midnight' 不撞 'Midnight'，'Ru' 不撞 'Rustbound'；
    - 同一锚点关联多个候选官方名时，任一已在中文行出现即放过；
    - 每 cue 按锚点长度优先最多报 2 项；kind 复用 term_missed 供 runner 现有修补链消费。
    """
    mode_key = mode_key_of(mode)
    try:
        rx, idx = _anchor_gap_table(mode_key)
    except Exception:  # noqa: BLE001 - 引擎/calib_core 不可用时降级为空，不阻断终审
        return []
    if rx is None:
        return []
    findings: list[dict[str, Any]] = []
    for cue in cues:
        ref = str(getattr(cue, "ref_line", "") or "")
        if not ref:
            continue
        zh = _cue_zh_text(cue, committed)
        if not zh.strip():
            continue
        hits: dict[str, str] = {}
        for m in rx.finditer(ref):
            lit = m.group(0)
            cans = list(dict.fromkeys(idx.get(lit, [])))
            if not cans or any(c in zh for c in cans):
                continue
            for canon in cans:
                hits.setdefault(canon, lit)
        ordered = sorted(hits.items(), key=lambda kv: (-len(kv[1]), kv[0]))[:2]
        for canon, lit in ordered:
            findings.append({
                "kind": "term_missed",
                "nums": [int(cue.num)],
                "detail": f"参考行锚点「{lit}」未在中文行出现对应官方名「{canon}」（漏校候选）｜中文：{zh.strip()[:50]}",
                "anchor": lit,
                "official": canon,
            })
    return findings


def kb_candidates(cues: list[Any], committed: dict[int, str], canonicals: Any,
                  verified_evidence: str = "") -> list[dict[str, Any]]:
    """从已采纳改动提取「疑似新错形 → 官方名」候选（只产出，不入库）。

    与 validate_change 的「疑似新错形」同一判据：差异片段落在 canonicals
    或 A 级证据里 literally 出现。高置信候选交给 W8 学习闭环人工/频次门槛。
    """
    eng = engine()
    canon = {str(c) for c in (canonicals or set()) if len(str(c)) >= 2}
    candidates: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for cue in cues:
        text = committed.get(int(cue.num))
        if text is None or not cue.zh_indices:
            continue
        old = "\n".join(cue.zh_lines or [])
        new_lines = text.split("\n")
        new = "\n".join(new_lines[idx - cue.start] for idx in cue.zh_indices if 0 <= idx - cue.start < len(new_lines))
        if not new or new == old:
            continue
        olds, news = eng._diff_segments(old, new)
        for old_seg, new_seg in zip(olds, news):
            if not old_seg or not new_seg or old_seg == new_seg:
                continue
            hit_canon = [c for c in canon if c in new_seg]
            ev_hit = eng._verified_hit(old_seg, new_seg, verified_evidence) if verified_evidence else ""
            if not hit_canon and not ev_hit:
                continue
            key = (old_seg, new_seg)
            if key in seen:
                continue
            seen.add(key)
            candidates.append({
                "term": old_seg,
                "official": new_seg,
                "cue": cue.num,
                "source": "session",
                "confidence": "high" if hit_canon else "medium",
                "evidence": "、".join(hit_canon[:3]) or (ev_hit[:40] if ev_hit else ""),
            })
    return candidates[:200]


def promote_candidates(kb_path: str, entries: list[Any], min_confidence: float = 0.85) -> dict[str, Any]:
    """v3 W8.1：显式 promote 才入权威学习库（引擎 _promote_session_canonicals 语义）。

    - 置信门槛：confidence < min_confidence 拒（high=0.9 过、medium=0.6 拒）；
    - 去重：同 mode|official 已 confirmed 跳过；空词/自映射拒；
    - 原子写入：tmp + os.replace；任一步失败回滚旧内容（旧库仍可用）；
    - 只改 candidates[key].status='confirmed' 与计数/日期，不碰其它键。
    纯确定性、零 LLM；不依赖权威引擎实体（学习库即 v3 权威 fallback 源）。
    """
    import datetime
    import io

    path = Path(str(kb_path or ""))
    if not path.is_file():
        return {"state": "skip", "reason": f"学习库不存在：{path}", "promoted": [], "skipped": []}
    try:
        old_text = io.open(path, encoding="utf-8").read()
        payload = json.loads(old_text)
    except (OSError, json.JSONDecodeError) as exc:
        return {"state": "skip", "reason": f"学习库不可读：{exc}", "promoted": [], "skipped": []}
    if not isinstance(payload, dict) or not isinstance(payload.get("candidates"), dict):
        return {"state": "skip", "reason": "学习库缺少 candidates 分区", "promoted": [], "skipped": []}
    candidates = payload["candidates"]
    today = datetime.date.today().isoformat()
    promoted: list[str] = []
    skipped: list[dict[str, str]] = []
    seen: set[str] = set()
    for entry in entries or []:
        if not isinstance(entry, dict):
            continue
        term = str(entry.get("term") or "").strip()
        official = str(entry.get("official") or "").strip()
        mode = str(entry.get("mode") or "bi").strip() or "bi"
        raw_conf = entry.get("confidence")
        if isinstance(raw_conf, bool):
            confidence = 0.0
        elif isinstance(raw_conf, (int, float)):
            confidence = float(raw_conf)
        else:
            conf_label = str(raw_conf or "").strip().lower()
            confidence = {"high": 0.9, "medium": 0.6, "low": 0.3}.get(conf_label, 0.0)
            if conf_label not in ("high", "medium", "low"):
                try:
                    confidence = float(conf_label)
                except ValueError:
                    confidence = 0.0
        key = f"{mode}|{term}"
        if not term or not official or term == official:
            skipped.append({"key": key, "reason": "空词或自映射"})
            continue
        if confidence < min_confidence:
            skipped.append({"key": key, "reason": f"置信 {confidence} < {min_confidence}"})
            continue
        dedupe = f"{mode}|{official}"
        if dedupe in seen:
            skipped.append({"key": key, "reason": "本批重复 official"})
            continue
        seen.add(dedupe)
        record = candidates.get(key)
        if isinstance(record, dict) and record.get("status") == "confirmed":
            skipped.append({"key": key, "reason": "已 confirmed"})
            continue
        if isinstance(record, dict):
            record["status"] = "confirmed"
            record["right"] = official
            record["count"] = int(record.get("count") or 0) + 1
            record["last"] = today
            record["sync"] = True
            record["promote_confidence"] = confidence
        else:
            candidates[key] = {
                "wrong": term,
                "right": official,
                "mode": mode,
                "count": 1,
                "uncorrected": 0,
                "status": "confirmed",
                "cues": [int(entry.get("cue") or 0)],
                "samples": [],
                "ref_tokens": {},
                "unc_ref_tokens": {},
                "first": today,
                "last": today,
                "alts": {},
                "sync": True,
                "promote_confidence": confidence,
            }
        promoted.append(key)
    if not promoted:
        return {"state": "skip", "reason": "无可入库条目", "promoted": [], "skipped": skipped}
    tmp = path.with_suffix(path.suffix + ".tmp")
    try:
        io.open(tmp, "w", encoding="utf-8").write(json.dumps(payload, ensure_ascii=False, indent=1))
        os.replace(tmp, path)
    except OSError as exc:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        return {"state": "rollback", "reason": f"写入失败已回滚：{exc}", "promoted": [], "skipped": skipped}
    return {"state": "ok", "promoted": promoted, "skipped": skipped}


def promote_candidates_sqlite(db_path: str, entries: list[Any], min_confidence: float = 0.85) -> dict[str, Any]:
    """SQLite 版显式 promote：语义与 promote_candidates 一致，写入指定 scope 的 calib.sqlite。

    - 置信门槛 / 空词自映射 / 本批重复 official / 已 confirmed 跳过，规则同 JSON 版；
    - 单事务 BEGIN IMMEDIATE 批量写入，任一失败整体回滚；
    - 同步刷新 meta（candidate_count / confirmed_count / candidates_fingerprint）。
    """
    try:
        import calib_kb_sqlite as kb_sqlite  # 同目录模块；MCP 进程 sys.path 已含 tools/python
    except Exception as exc:  # noqa: BLE001
        return {"state": "skip", "reason": f"SQLite 词条库模块不可用：{exc}", "promoted": [], "skipped": []}
    return kb_sqlite.promote_candidates(db_path, entries, min_confidence=min_confidence)


_WEB_TOOLS_CACHE: dict[str, dict[str, Any]] = {}


def web_tools(work: str = "") -> dict[str, Any] | None:
    """calib_web_agent.make_tools()：search / fetch / search_structured。失败返回 None。"""
    cached = _WEB_TOOLS_CACHE.get(work)
    if cached is not None:
        return cached
    try:
        eng = engine()
        root = _ENGINE_ROOT
        if root is None:
            return None
        sys_path_entry = str(root / "src" / "features" / "calibrate")
        if sys_path_entry not in sys.path:
            sys.path.insert(0, sys_path_entry)
        import calib_web_agent  # noqa: PLC0415

        tools = calib_web_agent.make_tools(proxy=None, log=None, timeout=12, work=work)
        if tools is not None:
            _WEB_TOOLS_CACHE[work] = tools
        return tools
    except Exception:  # noqa: BLE001 - 联网证据不可用时明确降级，不阻断校准
        return None