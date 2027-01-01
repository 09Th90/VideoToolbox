# -*- coding: utf-8 -*-
"""校准库/知识库词条检索域：学习库、SQLite 词条源、术语表、歌词与 kb_lookup / calib_kb_promote 工具。"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from calib_tools.common import REPO_ROOT, TOOLS_ROOT, tool_error, tool_result

try:
    import calib_kb_sqlite as kb_sqlite
except Exception:  # noqa: BLE001 - 模块缺失时 SQLite 源视为空，JSON 源仍可查
    kb_sqlite = None
try:
    import calib_library as kb_lib
except Exception:  # noqa: BLE001 - 路径模块缺失时退回旧单库逻辑
    kb_lib = None
try:
    import calib_sidecar_store as sstore
except Exception:  # noqa: BLE001 - 侧车库模块可选
    sstore = None
try:
    import calib_engine_adapter as engine_adapter
except Exception:  # noqa: BLE001 - 适配器缺失时仅用本地映射
    engine_adapter = None

TOOL_NAMES = frozenset({"kb_lookup", "calib_kb_promote"})


def _require_adapter() -> Any:
    if engine_adapter is None or not engine_adapter.available():
        detail = engine_adapter.status()["error"] if engine_adapter else "calib_engine_adapter 模块缺失"
        raise RuntimeError(f"权威引擎不可用：{detail}")
    return engine_adapter


def _default_learned_kb_path() -> str:
    """统一学习库缺省路径：VT_CALIB_KB / VT_LEARNED_KB 的第一项 > VT_DATA_ROOT/subtitle_learned_kb.json。

    VT_DATA_ROOT 语义与主仓引擎一致 =「程序根」（其下才是 data/ 与根级 subtitle_learned_kb.json）。
    """
    for env_name in ("VT_CALIB_KB", "VT_LEARNED_KB"):
        value = str(os.environ.get(env_name) or "").strip()
        if value:
            first = value.split(os.pathsep)[0].strip()
            if first:
                return first
    root = str(os.environ.get("VT_DATA_ROOT") or "").strip()
    if root:
        return str(Path(root) / "subtitle_learned_kb.json")
    return ""


def _storage_db_path(json_path: Path) -> Path | None:
    """读取最简 JSON 的 storage.candidatesDb（相对 JSON 所在目录解析），无则 None。"""
    payload = _kb_payload(json_path)
    if not isinstance(payload, dict):
        return None
    storage = payload.get("storage")
    if not isinstance(storage, dict):
        return None
    rel = str(storage.get("candidatesDb") or "").strip()
    if not rel:
        return None
    p = Path(rel)
    if not p.is_absolute():
        p = json_path.parent / p
    return p


def _mcp_repo_root() -> Path | None:
    for env_name in ("VT_DATA_ROOT", "VT_PYTHON_ROOT"):
        value = str(os.environ.get(env_name) or "").strip()
        if value:
            return Path(value)
    kb_json = _default_learned_kb_path()
    if kb_json:
        return Path(kb_json).parent
    return None


def _kb_library_root() -> Path | None:
    env = str(os.environ.get("VT_KB_ROOT") or "").strip()
    if env:
        return Path(env)
    if kb_lib is None:
        return None
    try:
        return kb_lib.library_root(_mcp_repo_root())
    except Exception:  # noqa: BLE001
        return None


def _default_learned_kb_db(mode: str = "bi") -> str:
    """SQLite 词条库缺省路径：VT_CALIB_KB_DB > kb/calib/<mode scope>/calib.sqlite > JSON storage.candidatesDb。"""
    env = str(os.environ.get("VT_CALIB_KB_DB") or "").strip()
    if env:
        first = env.split(os.pathsep)[0].strip()
        if first:
            return first
    if kb_lib is not None:
        root = _mcp_repo_root()
        try:
            scope = kb_lib.scope_for_mode(mode or "bi")
            return str(kb_lib.calib_db_for_scope(scope, root))
        except Exception:  # noqa: BLE001
            pass
    kb_json = _default_learned_kb_path()
    if kb_json:
        storage_db = _storage_db_path(Path(kb_json))
        if storage_db is not None:
            return str(storage_db)
    root_path = _mcp_repo_root()
    if root_path is not None:
        return str(root_path / "data" / "calib_kb.sqlite")
    return ""


def _kb_db_files() -> list[Path]:
    """所有存在的 SQLite 词条库（kb/calib/**/calib.sqlite 多 scope 源）。"""
    found: list[Path] = []
    env = str(os.environ.get("VT_CALIB_KB_DB") or "").strip()
    if env:
        for part in env.split(os.pathsep):
            if part and Path(part).is_file():
                found.append(Path(part))
    if kb_lib is not None:
        try:
            found.extend(kb_lib.discover_calib_dbs(_mcp_repo_root()))
        except Exception:  # noqa: BLE001
            pass
    kb_json = _default_learned_kb_path()
    if kb_json:
        storage_db = _storage_db_path(Path(kb_json))
        if storage_db is not None and storage_db.is_file():
            found.append(storage_db)
    for root_env in ("VT_DATA_ROOT", "VT_PYTHON_ROOT"):
        root = str(os.environ.get(root_env) or "").strip()
        if root:
            candidate = Path(root) / "data" / "calib_kb.sqlite"
            if candidate.is_file():
                found.append(candidate)
    unique: list[Path] = []
    seen = set()
    for item in found:
        key = os.path.normcase(str(item.resolve()))
        if key not in seen:
            seen.add(key)
            unique.append(item)
    return unique


def _kb_files() -> list[Path]:
    """JSON 学习库来源；若 JSON 声明 candidatesBackend=sqlite 且对应 DB 存在（最简壳文件），跳过。"""
    found: list[Path] = []
    for env_name in ("VT_CALIB_KB", "VT_LEARNED_KB"):
        value = os.environ.get(env_name)
        if value:
            for part in str(value).split(os.pathsep):
                if part and Path(part).is_file():
                    found.append(Path(part))
    data_root = os.environ.get("VT_DATA_ROOT")
    if data_root:
        for rel in ("subtitle_learned_kb.json", os.path.join("data", "calib_sync_kb_base.json")):
            candidate = Path(data_root) / rel
            if candidate.is_file():
                found.append(candidate)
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
    kept: list[Path] = []
    for item in unique:
        payload = _kb_payload(item)
        if isinstance(payload, dict):
            storage = payload.get("storage")
            backend = str(storage.get("candidatesBackend") or "").lower() if isinstance(storage, dict) else ""
            if backend == "sqlite":
                db = _storage_db_path(item)
                if db is None:
                    env_db = str(os.environ.get("VT_CALIB_KB_DB") or "").strip().split(os.pathsep)[0].strip()
                    db = Path(env_db) if env_db else None
                if db is not None and db.is_file():
                    # 词条已迁 SQLite 的最简 JSON（candidates == {}）：不作为 JSON 词条源，避免空壳干扰来源
                    continue
        kept.append(item)
    return kept


_KB_CACHE: dict[str, tuple[Any, list[dict[str, Any]]]] = {}
_KB_PAYLOAD_CACHE: dict[str, tuple[float, Any]] = {}


def _kb_payload(path: Path) -> Any | None:
    """按 mtime 缓存 KB 原文；kb_lookup/热规则共用，避免每词重读。"""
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


def _sqlite_entries(path: Path) -> list[dict[str, Any]]:
    """SQLite 词条源：按 (db mtime_ns,size, wal mtime_ns,size) 缓存；只读连接（URI mode=ro）。"""
    try:
        st = path.stat()
        stamp: tuple[int, ...] = (st.st_mtime_ns, st.st_size)
        wal = Path(str(path) + "-wal")
        if wal.is_file():
            wst = wal.stat()
            stamp += (wst.st_mtime_ns, wst.st_size)
        else:
            stamp += (0, 0)
    except OSError:
        return []
    key = str(path)
    cached = _KB_CACHE.get(key)
    if cached and cached[0] == stamp:
        return cached[1]
    entries: list[dict[str, Any]] = []
    if kb_sqlite is not None:
        try:
            records = kb_sqlite.export_candidates(path)
            entries = [dict(rec) for rec in records.values() if isinstance(rec, dict)]
        except Exception:  # noqa: BLE001 - 损坏/占用时降级为空源
            entries = []
    _KB_CACHE[key] = (stamp, entries)
    return entries


def _load_candidate_sources() -> list[tuple[Path, bool]]:
    """词条来源：SQLite（优先，tie-break 先到先得）在前，其余 JSON 学习库（calib_sync_kb_base.json 等）在后。"""
    sources: list[tuple[Path, bool]] = [(p, True) for p in _kb_db_files()]
    sources.extend((p, False) for p in _kb_files())
    return sources


def _entries_for_source(path: Path, is_sqlite: bool) -> list[dict[str, Any]]:
    return _sqlite_entries(path) if is_sqlite else _kb_entries(path)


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


def _scope_for_mode_arg(mode: str) -> str:
    raw = str(mode or "").strip()
    if not raw or kb_lib is None:
        return ""
    try:
        return kb_lib.scope_for_mode(raw)
    except Exception:  # noqa: BLE001
        return ""


def _db_belongs_to_scope(path: Path, scope: str) -> bool:
    if not scope or kb_lib is None:
        return True
    try:
        return kb_lib.scope_of_calib_db(path, _mcp_repo_root()) == scope
    except Exception:  # noqa: BLE001
        return True


def _search_learned_entries(
    q: str,
    mode_key: str,
    limit: int,
    scope_key: str = "",
    *,
    all_scopes: bool = False,
) -> tuple[list[dict[str, Any]], list[Path]]:
    sources = _load_candidate_sources()
    paths = [path for path, _is_db in sources]
    picked: dict[tuple[str, str], tuple[tuple[int, int, int], dict[str, Any]]] = {}
    for path, is_db in sources:
        in_scope_db = bool(is_db and (all_scopes or (scope_key and _db_belongs_to_scope(path, scope_key))))
        if scope_key and is_db and not in_scope_db:
            continue
        for entry in _entries_for_source(path, is_db):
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
            if not in_scope_db and modes and mode_key and mode_key not in modes:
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
    scope_key = _scope_for_mode_arg(mode)
    for path, is_db in _load_candidate_sources():
        in_scope_db = bool(scope_key and is_db and _db_belongs_to_scope(path, scope_key))
        if scope_key and is_db and not in_scope_db:
            continue
        entries = _entries_for_source(path, is_db)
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
            if not in_scope_db and entry_modes and mode_key and mode_key not in entry_modes:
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
    candidates.append(TOOLS_ROOT / "data" / "entities" / "wiki_lyrics.json")
    candidates.append(REPO_ROOT / "engine" / "data" / "entities" / "wiki_lyrics.json")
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


def kb_lookup(
    query: str,
    mode: str,
    limit: int,
    queries: list[str] | None = None,
    *,
    scope: str = "",
    sidecar: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """本地学习库精确查词；可选 scope（或 "all"）跨 scope 查词条，可选 sidecar 查侧车终稿行。"""
    mode_key = _norm_mode_key(mode)
    scope_arg = str(scope or "").strip()
    scope_error = ""
    all_scopes = scope_arg.lower() == "all"
    if scope_arg and not all_scopes and kb_lib is not None:
        try:
            scope_key = kb_lib.normalize_scope(scope_arg)
        except Exception as exc:  # noqa: BLE001
            scope_key = _scope_for_mode_arg(mode)
            scope_error = str(exc)
    else:
        scope_key = "" if all_scopes else _scope_for_mode_arg(mode)
    lim = max(1, min(int(limit or 10), 50))
    matches, paths = _search_learned_entries(str(query or ""), mode_key, lim, scope_key, all_scopes=all_scopes)
    payload: dict[str, Any] = {
        "source": str(paths[0]) if paths else None,
        "query": query,
        "mode": mode,
        "matches": matches,
    }
    if scope_arg:
        payload["scope"] = "all" if all_scopes else scope_key
    if scope_error:
        payload["scopeError"] = scope_error
    if not paths:
        payload["note"] = "未找到知识库文件"
    batch_queries = [str(q).strip() for q in (queries or []) if str(q).strip()][:120]
    if batch_queries:
        payload["batchResults"] = [
            {"query": q, "matches": _search_learned_entries(q, mode_key, lim, scope_key, all_scopes=all_scopes)[0]}
            for q in batch_queries
        ]
    if isinstance(sidecar, dict):
        s_limit = max(1, min(int(sidecar.get("limit") or 20), 50))
        s_file = str(sidecar.get("file") or "").strip()
        s_cues = sidecar.get("cueIndexes") if isinstance(sidecar.get("cueIndexes"), list) else None
        s_text = str(sidecar.get("text") or "").strip()
        if not s_text and not s_file and not s_cues:
            s_text = str(query or "").strip()
        if sstore is not None:
            try:
                payload["sidecarMatches"] = sstore.search_sidecars(
                    s_text,
                    scope=(scope_key if (scope_arg and not all_scopes) else None),
                    file=s_file or None,
                    cue_indexes=s_cues,
                    limit=s_limit,
                    root=_mcp_repo_root(),
                )
            except Exception as exc:  # noqa: BLE001
                payload["sidecarMatches"] = []
                payload["sidecarError"] = str(exc)[:200]
        else:
            payload["sidecarMatches"] = []
            payload["sidecarError"] = "侧车库模块 calib_sidecar_store 不可用"
    return payload




def handle_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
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
        payload = kb_lookup(
            query_arg, mode_arg, limit_arg, queries=queries_list or None,
            scope=str(arguments.get("scope") or ""),
            sidecar=arguments.get("sidecar") if isinstance(arguments.get("sidecar"), dict) else None,
        )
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

    if name == "calib_kb_promote":
        kb_arg = str(arguments.get("kbPath") or "").strip()
        entries_arg = list(arguments.get("entries") or [])
        min_conf = float(arguments.get("minConfidence") or 0.85)
        if kb_arg.lower().endswith(".json"):
            adapter = _require_adapter()
            result = adapter.promote_candidates(kb_arg, entries_arg, min_confidence=min_conf)
            return tool_result(result)
        if kb_arg:
            if kb_sqlite is not None:
                result = kb_sqlite.promote_candidates(kb_arg, entries_arg, min_confidence=min_conf)
            elif engine_adapter is not None and hasattr(engine_adapter, "promote_candidates_sqlite"):
                result = engine_adapter.promote_candidates_sqlite(kb_arg, entries_arg, min_confidence=min_conf)
            else:
                return tool_error("SQLite 词条库写入模块不可用（缺少 calib_kb_sqlite / calib_engine_adapter）")
            return tool_result(result)
        # 无 kbPath：按 entry.mode 路由到 kb/calib/<scope>/calib.sqlite（默认 scope DB 可新建）
        if kb_sqlite is not None and hasattr(kb_sqlite, "promote_entries"):
            result = kb_sqlite.promote_entries(entries_arg, root=_mcp_repo_root(), min_confidence=min_conf)
            return tool_result(result)
        db_path = _default_learned_kb_db()
        if not db_path:
            return tool_error("未提供 kbPath，且未配置 SQLite 校准库（VT_KB_ROOT / storage.candidatesDb / VT_DATA_ROOT）")
        if engine_adapter is not None and hasattr(engine_adapter, "promote_candidates_sqlite"):
            result = engine_adapter.promote_candidates_sqlite(db_path, entries_arg, min_confidence=min_conf)
        elif kb_sqlite is not None:
            result = kb_sqlite.promote_candidates(db_path, entries_arg, min_confidence=min_conf)
        else:
            return tool_error("SQLite 词条库写入模块不可用（缺少 calib_kb_sqlite / calib_engine_adapter）")
        return tool_result(result)
    return None
