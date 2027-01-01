#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SQLite candidates store for the unified calibration library.

`subtitle_learned_kb.json` keeps only memory + metadata pointers; the bulk
candidates (1533+ rows) live in `data/calib_kb.sqlite` (WAL journal, per-write
transactions). This module is the single implementation shared by the MCP
server, the engine adapter, the kernel host, the migration script and the
Node verification scripts (through the `stats` CLI).

Only the Python standard library is used (`sqlite3`).

Record model
------------
Each candidate record is the same JSON object shape that used to live under
`subtitle_learned_kb.json["candidates"][key]`:
    wrong, right, mode, count, uncorrected, status, cues, samples,
    ref_tokens, unc_ref_tokens, first, last, alts, sync, files, unc_files,
    status_before_training, training, promote_confidence + extra fields
    (ctx_regex, conflict, conflict_reason, needs_review, demoted, evidence,
    origin, category, confidence, title, ...).

Core columns exist for indexing/aggregation; JSON columns keep arrays/dicts;
`extra_json` holds any field without a dedicated column; `present_json` keeps
the original top-level key order and presence so `record_from_row()` returns
an object equal to the original record (round-trip safe).
"""
from __future__ import annotations

import argparse
import copy
import datetime as _dt
import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any, Iterable, Optional

import calib_library as lib

SCHEMA_VERSION = 1
DEFAULT_DB_REL = "data/calib_kb.sqlite"

# Fields with a dedicated column.
KNOWN_FIELDS = {
    "wrong", "right", "mode", "count", "uncorrected", "status",
    "first", "last", "sync", "status_before_training", "training",
    "promote_confidence",
    "cues", "samples", "alts", "files", "unc_files", "ref_tokens", "unc_ref_tokens",
}
_JSON_FIELDS = {
    "cues": ("cues_json", []),
    "samples": ("samples_json", []),
    "alts": ("alts_json", {}),
    "files": ("files_json", {}),
    "unc_files": ("unc_files_json", {}),
    "ref_tokens": ("ref_tokens_json", {}),
    "unc_ref_tokens": ("unc_ref_tokens_json", {}),
}
_STATUS_RANK = {"rejected": 0, "pending": 1, "candidate": 2, "confirmed": 3}

_DDL = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidates (
    candidate_key          TEXT PRIMARY KEY,
    mode                   TEXT NOT NULL DEFAULT '',
    wrong                  TEXT NOT NULL DEFAULT '',
    wrong_norm             TEXT NOT NULL DEFAULT '',
    right                  TEXT NOT NULL DEFAULT '',
    right_norm             TEXT NOT NULL DEFAULT '',
    status                 TEXT NOT NULL DEFAULT 'candidate',
    count                  INTEGER NOT NULL DEFAULT 0,
    uncorrected            INTEGER NOT NULL DEFAULT 0,
    first_seen             TEXT,
    last_seen              TEXT,
    sync_flag              INTEGER NOT NULL DEFAULT 0,
    status_before_training TEXT,
    training_decision      TEXT,
    training_version       TEXT,
    promote_confidence     REAL,
    cues_json              TEXT NOT NULL DEFAULT '[]',
    samples_json           TEXT NOT NULL DEFAULT '[]',
    alts_json              TEXT NOT NULL DEFAULT '{}',
    files_json             TEXT NOT NULL DEFAULT '{}',
    unc_files_json         TEXT NOT NULL DEFAULT '{}',
    ref_tokens_json        TEXT NOT NULL DEFAULT '{}',
    unc_ref_tokens_json    TEXT NOT NULL DEFAULT '{}',
    training_json          TEXT,
    extra_json             TEXT NOT NULL DEFAULT '{}',
    present_json           TEXT NOT NULL DEFAULT '[]',
    imported_at            TEXT,
    updated_at             TEXT
);
CREATE INDEX IF NOT EXISTS idx_cand_mode_status ON candidates(mode, status);
CREATE INDEX IF NOT EXISTS idx_cand_wrong_norm  ON candidates(wrong_norm);
CREATE INDEX IF NOT EXISTS idx_cand_right_norm  ON candidates(right_norm);
CREATE INDEX IF NOT EXISTS idx_cand_status      ON candidates(status);
CREATE INDEX IF NOT EXISTS idx_cand_decision    ON candidates(training_decision);
CREATE INDEX IF NOT EXISTS idx_cand_mode_wrong  ON candidates(mode, wrong_norm);
CREATE INDEX IF NOT EXISTS idx_cand_mode_wrong_right ON candidates(mode, wrong_norm, right_norm);
"""

_COLUMNS = (
    "candidate_key", "mode", "wrong", "wrong_norm", "right", "right_norm",
    "status", "count", "uncorrected", "first_seen", "last_seen", "sync_flag",
    "status_before_training", "training_decision", "training_version",
    "promote_confidence", "cues_json", "samples_json", "alts_json",
    "files_json", "unc_files_json", "ref_tokens_json", "unc_ref_tokens_json",
    "training_json", "extra_json", "present_json", "imported_at", "updated_at",
)


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------

def now_iso() -> str:
    return _dt.datetime.now().astimezone().isoformat(timespec="seconds")


def today_str() -> str:
    return _dt.date.today().isoformat()


def normalize_text(value: Any) -> str:
    return str(value or "").strip().lower()


def _int(value: Any, default: int = 0) -> int:
    try:
        if isinstance(value, bool):
            return int(value)
        return int(value)
    except (TypeError, ValueError):
        return default


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _loads(text: Any, default: Any) -> Any:
    if text is None or text == "":
        return copy.deepcopy(default)
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return copy.deepcopy(default)


def status_rank(status: Any) -> int:
    return _STATUS_RANK.get(str(status or "").strip().lower(), 0)


def record_decision(record: dict[str, Any]) -> str:
    tr = record.get("training")
    if isinstance(tr, dict):
        return str(tr.get("decision") or "")
    return ""


def parse_confidence(raw: Any) -> float:
    """Accept numeric confidence or labels high=0.9 / medium=0.6 / low=0.3 (kb_candidates uses labels)."""
    if isinstance(raw, bool):
        return 0.0
    if isinstance(raw, (int, float)):
        return float(raw)
    text = str(raw or "").strip().lower()
    if text in ("high", "高"):
        return 0.9
    if text in ("medium", "中"):
        return 0.6
    if text in ("low", "低"):
        return 0.3
    try:
        return float(text)
    except ValueError:
        return 0.0


def record_priority(key: str, record: dict[str, Any]) -> tuple:
    """Higher wins: confirmed > approved_variant > count > last_seen > key."""
    return (
        status_rank(record.get("status")),
        1 if record_decision(record) == "approved_variant" else 0,
        _int(record.get("count")),
        str(record.get("last") or ""),
        str(key or ""),
    )


# ---------------------------------------------------------------------------
# connection / schema
# ---------------------------------------------------------------------------

def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(_DDL)
    conn.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)",
        (str(SCHEMA_VERSION),),
    )
    conn.commit()


def connect(db_path: str | os.PathLike[str], *, readonly: bool = False, timeout: float = 5.0) -> sqlite3.Connection:
    """Open the candidates DB. Writable connections enable WAL + busy timeout."""
    path = Path(db_path)
    if readonly:
        conn = None
        uri = path.resolve().as_uri() + "?mode=ro"
        try:
            conn = sqlite3.connect(uri, uri=True, timeout=timeout)
            conn.execute("PRAGMA query_only=ON")
        except sqlite3.Error:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
            conn = sqlite3.connect(str(path), timeout=timeout)
            conn.execute("PRAGMA query_only=ON")
        conn.row_factory = sqlite3.Row
        return conn
    conn = sqlite3.connect(str(path), timeout=timeout)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def table_exists(conn: sqlite3.Connection) -> bool:
    row = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='candidates'"
    ).fetchone()
    return row is not None


# ---------------------------------------------------------------------------
# row <-> record
# ---------------------------------------------------------------------------

def record_to_row(key: str, record: dict[str, Any], *, imported_at: Optional[str] = None) -> dict[str, Any]:
    rec = record if isinstance(record, dict) else {}
    mode = str(rec.get("mode") or (key.split("|", 1)[0] if "|" in key else ""))
    wrong = str(rec.get("wrong") or "")
    right = str(rec.get("right") or "")
    training = rec.get("training") if isinstance(rec.get("training"), dict) else None
    extra = {k: v for k, v in rec.items() if k not in KNOWN_FIELDS}
    present = list(rec.keys())
    if not present:
        present = ["wrong", "right", "mode", "count", "uncorrected", "status"]
    stamp = now_iso()
    row: dict[str, Any] = {
        "candidate_key": str(key),
        "mode": mode,
        "wrong": wrong,
        "wrong_norm": normalize_text(wrong),
        "right": right,
        "right_norm": normalize_text(right),
        "status": str(rec.get("status") or "candidate"),
        "count": _int(rec.get("count")),
        "uncorrected": _int(rec.get("uncorrected")),
        "first_seen": rec.get("first") if isinstance(rec.get("first"), str) else None,
        "last_seen": rec.get("last") if isinstance(rec.get("last"), str) else None,
        "sync_flag": 1 if rec.get("sync") else 0,
        "status_before_training": rec.get("status_before_training") if isinstance(rec.get("status_before_training"), str) else None,
        "training_decision": str(training.get("decision")) if training and training.get("decision") is not None else None,
        "training_version": str(training.get("version")) if training and training.get("version") is not None else None,
        "promote_confidence": float(rec["promote_confidence"]) if isinstance(rec.get("promote_confidence"), (int, float)) and not isinstance(rec.get("promote_confidence"), bool) else None,
        "training_json": _dumps(training) if training is not None else None,
        "extra_json": _dumps(extra),
        "present_json": _dumps(present),
        "imported_at": imported_at or stamp,
        "updated_at": stamp,
    }
    for field, (col, default) in _JSON_FIELDS.items():
        if field in rec:
            row[col] = _dumps(rec.get(field) if rec.get(field) is not None else default)
        else:
            row[col] = _dumps(default)
    return row


def record_from_row(row: Any) -> dict[str, Any]:
    if isinstance(row, sqlite3.Row):
        r = {k: row[k] for k in row.keys()}
    else:
        r = dict(row)
    extra = _loads(r.get("extra_json"), {})
    if not isinstance(extra, dict):
        extra = {}
    training = _loads(r.get("training_json"), None) if r.get("training_json") else None
    vals: dict[str, Any] = {
        "wrong": r.get("wrong") or "",
        "right": r.get("right") or "",
        "mode": r.get("mode") or "",
        "count": _int(r.get("count")),
        "uncorrected": _int(r.get("uncorrected")),
        "status": r.get("status") or "candidate",
        "cues": _loads(r.get("cues_json"), []),
        "samples": _loads(r.get("samples_json"), []),
        "alts": _loads(r.get("alts_json"), {}),
        "files": _loads(r.get("files_json"), {}),
        "unc_files": _loads(r.get("unc_files_json"), {}),
        "ref_tokens": _loads(r.get("ref_tokens_json"), {}),
        "unc_ref_tokens": _loads(r.get("unc_ref_tokens_json"), {}),
        "first": r.get("first_seen"),
        "last": r.get("last_seen"),
        "sync": bool(r.get("sync_flag")),
        "status_before_training": r.get("status_before_training"),
        "training": training,
        "promote_confidence": r.get("promote_confidence"),
    }
    present = _loads(r.get("present_json"), [])
    out: dict[str, Any] = {}
    if isinstance(present, list) and present:
        for k in present:
            if k in vals:
                v = vals[k]
                if k in ("first", "last", "status_before_training") and v is None:
                    continue
                if k == "promote_confidence" and v is None:
                    continue
                if k == "training" and v is None:
                    continue
                out[k] = v
            elif k in extra:
                out[k] = extra[k]
        # Include extra keys that somehow were not listed in present_json.
        for k, v in extra.items():
            if k not in out and k not in present:
                out[k] = v
    else:
        for k, v in vals.items():
            if v is not None and not (k == "status_before_training" and v is None):
                out[k] = v
        for k, v in extra.items():
            out.setdefault(k, v)
    # Keep candidate_key-derived mode consistent if the record lacks mode.
    if "mode" not in out and r.get("candidate_key"):
        out["mode"] = str(r["candidate_key"]).split("|", 1)[0]
    return out


# ---------------------------------------------------------------------------
# merge rules
# ---------------------------------------------------------------------------

def _merge_list_union(a: Any, b: Any) -> list:
    out: list = []
    seen: set = set()
    for seq in (a if isinstance(a, list) else [], b if isinstance(b, list) else []):
        for item in seq:
            sig = _dumps(item)
            if sig in seen:
                continue
            seen.add(sig)
            out.append(copy.deepcopy(item))
    return out


def _merge_cues(a: Any, b: Any) -> list[int]:
    vals: set[int] = set()
    for seq in (a if isinstance(a, list) else [], b if isinstance(b, list) else []):
        for item in seq:
            if isinstance(item, bool):
                continue
            if isinstance(item, int):
                vals.add(item)
            elif isinstance(item, str) and item.strip().lstrip("-").isdigit():
                vals.add(int(item.strip()))
    return sorted(vals)


def _merge_counts_max(a: Any, b: Any) -> dict:
    out: dict = {}
    for src in (a if isinstance(a, dict) else {}, b if isinstance(b, dict) else {}):
        for k, v in src.items():
            if k not in out:
                out[k] = copy.deepcopy(v)
            elif isinstance(out[k], (int, float)) and not isinstance(out[k], bool) and isinstance(v, (int, float)) and not isinstance(v, bool):
                out[k] = max(out[k], v)
            # otherwise keep first-seen value deterministically
    return out


def _merge_files(a: Any, b: Any) -> dict:
    out: dict = {}
    fa = a if isinstance(a, dict) else {}
    fb = b if isinstance(b, dict) else {}
    for src in list(fa.keys()) + [k for k in fb.keys() if k not in fa]:
        va = fa.get(src)
        vb = fb.get(src)
        if isinstance(va, dict) and isinstance(vb, dict):
            merged = copy.deepcopy(va)
            merged["n"] = max(_int(va.get("n")), _int(vb.get("n")))
            merged["alt"] = max(_int(va.get("alt")), _int(vb.get("alt")))
            firsts = [x for x in (va.get("first"), vb.get("first")) if isinstance(x, str) and x]
            lasts = [x for x in (va.get("last"), vb.get("last")) if isinstance(x, str) and x]
            if firsts:
                merged["first"] = min(firsts)
            if lasts:
                merged["last"] = max(lasts)
            out[src] = merged
        elif isinstance(va, dict):
            out[src] = copy.deepcopy(va)
        elif isinstance(vb, dict):
            out[src] = copy.deepcopy(vb)
    return out


def _merge_extra(existing: dict[str, Any], incoming: dict[str, Any]) -> None:
    for k, v in incoming.items():
        if k not in existing:
            existing[k] = copy.deepcopy(v)


def merge_same_identity(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    """Merge two records that map to the same logical candidate (rule 1/2).

    `a` is the primary (its spelling and key order win; callers may override
    display spelling first). Counts are merged idempotently with max() so
    re-importing the same source never doubles them.
    """
    out = copy.deepcopy(a)
    for fld in ("count", "uncorrected"):
        out[fld] = max(_int(a.get(fld)), _int(b.get(fld)))
    if status_rank(b.get("status")) > status_rank(a.get("status")):
        out["status"] = b.get("status")
    firsts = [x for x in (a.get("first"), b.get("first")) if isinstance(x, str) and x]
    lasts = [x for x in (a.get("last"), b.get("last")) if isinstance(x, str) and x]
    if firsts:
        out["first"] = min(firsts)
    if lasts:
        out["last"] = max(lasts)
    if a.get("sync") or b.get("sync"):
        out["sync"] = True
    if "cues" in a or "cues" in b:
        out["cues"] = _merge_cues(a.get("cues"), b.get("cues"))
    if "samples" in a or "samples" in b:
        out["samples"] = _merge_list_union(a.get("samples"), b.get("samples"))
    for fld in ("ref_tokens", "unc_ref_tokens", "alts"):
        if fld in a or fld in b:
            out[fld] = _merge_counts_max(a.get(fld), b.get(fld))
    for fld in ("files", "unc_files"):
        if fld in a or fld in b:
            out[fld] = _merge_files(a.get(fld), b.get(fld))
    if not out.get("status_before_training") and b.get("status_before_training"):
        out["status_before_training"] = b["status_before_training"]
    if "training" not in out and "training" in b:
        out["training"] = copy.deepcopy(b["training"])
    pa, pb = a.get("promote_confidence"), b.get("promote_confidence")
    if isinstance(pa, (int, float)) or isinstance(pb, (int, float)):
        nums = [x for x in (pa, pb) if isinstance(x, (int, float)) and not isinstance(x, bool)]
        if nums:
            out["promote_confidence"] = max(nums)
    # Preserve extra/unknown fields from either side.
    for k, v in b.items():
        if k not in out:
            out[k] = copy.deepcopy(v)
    return out


def _display_score(key: str, record: dict[str, Any]) -> tuple:
    w = str(record.get("wrong") or "")
    r = str(record.get("right") or "")
    return (
        1 if w == w.strip() else 0,
        1 if r == r.strip() else 0,
        1 if w == normalize_text(w) else 0,  # lower-case spelling preferred
        status_rank(record.get("status")),
        1 if record_decision(record) == "approved_variant" else 0,
        _int(record.get("count")),
        str(record.get("last") or ""),
        -len(str(key or "")),
    )


def choose_display(rows: list[tuple[str, dict[str, Any]]]) -> tuple[str, dict[str, Any]]:
    """Pick the most canonical spelling among equivalent rows (rule 2)."""
    best = rows[0]
    best_score = _display_score(best[0], best[1])
    for item in rows[1:]:
        sc = _display_score(item[0], item[1])
        if sc > best_score:
            best, best_score = item, sc
    return best


def _demote_into_alts(primary: dict[str, Any], loser: dict[str, Any]) -> None:
    alts = primary.get("alts")
    if not isinstance(alts, dict):
        alts = {}
    right = str(loser.get("right") or "")
    n = max(1, _int(loser.get("count")))
    if right and right != str(primary.get("right") or ""):
        alts[right] = _int(alts.get(right)) + n
    primary["alts"] = alts


# ---------------------------------------------------------------------------
# in-memory planning (migration + tests)
# ---------------------------------------------------------------------------

def plan_import(candidates: dict[str, Any]) -> dict[str, Any]:
    """Apply the 4 dedupe rules to a candidates mapping in memory.

    Returns {"rows": dict[key, record], "merges": [...], "conflicts": [...],
             "rule1": n, "rule2": n, "rule3_folded": n, "rule3_replaced": n}
    """
    rows: dict[str, dict[str, Any]] = {}
    by_norm: dict[tuple[str, str, str], str] = {}
    by_wrong: dict[tuple[str, str], list[str]] = {}
    merges: list[dict[str, Any]] = []
    conflicts: list[dict[str, Any]] = []
    rule1 = rule2 = rule3_folded = rule3_replaced = 0

    for key, raw in (candidates or {}).items():
        key = str(key)
        rec = copy.deepcopy(raw) if isinstance(raw, dict) else {}
        mode = str(rec.get("mode") or (key.split("|", 1)[0] if "|" in key else ""))
        wrong = str(rec.get("wrong") or (key.split("|", 1)[1] if "|" in key else ""))
        right = str(rec.get("right") or "")
        wn, rn = normalize_text(wrong), normalize_text(right)
        rec.setdefault("mode", mode)
        rec.setdefault("wrong", wrong)
        rec.setdefault("right", right)

        # Rule 1: identical candidate_key -> idempotent merge.
        if key in rows:
            existing = rows[key]
            merged = merge_same_identity(existing, rec)
            rows[key] = merged
            rule1 += 1
            merges.append({"rule": 1, "kept": key, "from": [key], "reason": "same candidate_key"})
            continue

        # Rule 2: same mode + wrong_norm + right_norm -> merge into canonical key.
        nkey = (mode, wn, rn)
        if nkey in by_norm:
            target = by_norm[nkey]
            existing = rows[target]
            display_key, display_rec = choose_display([(target, existing), (key, rec)])
            other = rec if display_key == target else existing
            primary_rec = existing if display_key == target else rec
            merged = merge_same_identity(primary_rec, other)
            merged["wrong"] = str(display_rec.get("wrong") or "")
            merged["right"] = str(display_rec.get("right") or "")
            merged["mode"] = mode
            if display_key != target:
                del rows[target]
                by_wrong[(mode, wn)] = [display_key if x == target else x for x in by_wrong.get((mode, wn), [target])]
            rows[display_key] = merged
            by_norm[nkey] = display_key
            rule2 += 1
            merges.append({
                "rule": 2,
                "kept": display_key,
                "from": [target, key],
                "wrong": [existing.get("wrong"), rec.get("wrong")],
                "right": [existing.get("right"), rec.get("right")],
                "status": [existing.get("status"), rec.get("status")],
                "cues": [existing.get("cues"), rec.get("cues")],
                "count": [existing.get("count"), rec.get("count")],
                "first_last": [[existing.get("first"), existing.get("last")], [rec.get("first"), rec.get("last")]],
            })
            continue

        # Rule 3: same mode + wrong_norm, different right -> pick primary, fold loser into alts.
        wkey = (mode, wn)
        same_wrong = [k for k in by_wrong.get(wkey, []) if k in rows]
        if same_wrong:
            contenders = [(k, rows[k]) for k in same_wrong] + [(key, rec)]
            winner_key, winner_rec = max(contenders, key=lambda it: record_priority(it[0], it[1]))
            losers = [(k, r) for k, r in contenders if k != winner_key]
            winner_rec = copy.deepcopy(winner_rec)
            for lk, lr in losers:
                _demote_into_alts(winner_rec, lr)
                old_norm = (str(lr.get("mode") or mode), normalize_text(lr.get("wrong")), normalize_text(lr.get("right")))
                by_norm.pop(old_norm, None)
                if lk != key:
                    rows.pop(lk, None)
                    by_wrong[wkey] = [x for x in by_wrong.get(wkey, []) if x != lk]
            rows[winner_key] = winner_rec
            by_norm[(mode, wn, normalize_text(winner_rec.get("right")))] = winner_key
            if winner_key != key:
                rule3_folded += 1
                conflicts.append({"kind": "folded", "kept": winner_key, "folded": [k for k, _ in losers], "wrong": wrong, "rights": [winner_rec.get("right")] + [r.get("right") for _, r in losers]})
            else:
                rule3_replaced += 1
                conflicts.append({"kind": "replaced", "kept": winner_key, "folded": [k for k, _ in losers], "wrong": wrong, "rights": [winner_rec.get("right")] + [r.get("right") for _, r in losers]})
            if winner_key not in by_wrong.setdefault(wkey, []):
                by_wrong[wkey].append(winner_key)
            continue

        # New logical row.
        rows[key] = rec
        by_norm[nkey] = key
        by_wrong.setdefault(wkey, []).append(key)

    return {
        "rows": rows,
        "merges": merges,
        "conflicts": conflicts,
        "rule1": rule1,
        "rule2": rule2,
        "rule3_folded": rule3_folded,
        "rule3_replaced": rule3_replaced,
    }


# ---------------------------------------------------------------------------
# runtime upsert (used by tests and future writers)
# ---------------------------------------------------------------------------

def _write_row(conn: sqlite3.Connection, key: str, record: dict[str, Any], *, imported_at: Optional[str] = None) -> None:
    row = record_to_row(key, record, imported_at=imported_at)
    placeholders = ",".join("?" for _ in _COLUMNS)
    sql = f"INSERT OR REPLACE INTO candidates ({','.join(_COLUMNS)}) VALUES ({placeholders})"
    conn.execute(sql, tuple(row[c] for c in _COLUMNS))


def _get_row(conn: sqlite3.Connection, key: str) -> Optional[sqlite3.Row]:
    return conn.execute("SELECT * FROM candidates WHERE candidate_key=?", (str(key),)).fetchone()


def upsert_candidate(conn: sqlite3.Connection, key: str, record: dict[str, Any], *, source: Optional[str] = None) -> dict[str, Any]:
    """Insert or merge one candidate inside the caller's transaction.

    Implements rule 1 (same key), rule 2 (same normalized identity, canonical
    key kept) and rule 3 (same wrong_norm, different right -> primary by
    priority, losers folded into alts). `source` is informational only.
    Does NOT commit; caller controls the transaction.
    """
    key = str(key)
    rec = copy.deepcopy(record) if isinstance(record, dict) else {}
    mode = str(rec.get("mode") or (key.split("|", 1)[0] if "|" in key else ""))
    wrong = str(rec.get("wrong") or "")
    right = str(rec.get("right") or "")
    wn, rn = normalize_text(wrong), normalize_text(right)

    existing = _get_row(conn, key)
    if existing is not None:
        prev = record_from_row(existing)
        merged = merge_same_identity(prev, rec)
        _write_row(conn, key, merged, imported_at=existing["imported_at"])
        return {"action": "merged", "key": key}

    same = conn.execute(
        "SELECT * FROM candidates WHERE mode=? AND wrong_norm=? AND right_norm=? ORDER BY rowid LIMIT 1",
        (mode, wn, rn),
    ).fetchone()
    if same is not None:
        prev = record_from_row(same)
        prev_key = same["candidate_key"]
        display_key, display_rec = choose_display([(prev_key, prev), (key, rec)])
        primary = display_rec
        other = prev if display_key == key else rec
        merged = merge_same_identity(primary, other)
        merged["wrong"] = str(display_rec.get("wrong") or merged.get("wrong") or "")
        merged["right"] = str(display_rec.get("right") or merged.get("right") or "")
        merged["mode"] = mode
        if display_key != prev_key:
            conn.execute("DELETE FROM candidates WHERE candidate_key=?", (prev_key,))
            _write_row(conn, display_key, merged)
        else:
            _write_row(conn, prev_key, merged, imported_at=same["imported_at"])
        return {"action": "merged_norm", "key": display_key, "mergedFrom": prev_key}

    conflicting = conn.execute(
        "SELECT * FROM candidates WHERE mode=? AND wrong_norm=? ORDER BY rowid",
        (mode, wn),
    ).fetchall()
    if conflicting:
        contenders = [(r["candidate_key"], record_from_row(r)) for r in conflicting] + [(key, rec)]
        winner_key, winner_rec = max(contenders, key=lambda it: record_priority(it[0], it[1]))
        winner_rec = copy.deepcopy(winner_rec)
        losers = [(k, r) for k, r in contenders if k != winner_key]
        for lk, lr in losers:
            _demote_into_alts(winner_rec, lr)
            if lk != key:
                conn.execute("DELETE FROM candidates WHERE candidate_key=?", (lk,))
        _write_row(conn, winner_key, winner_rec)
        return {"action": "conflict_primary" if winner_key == key else "conflict_folded", "key": winner_key, "folded": [k for k, _ in losers]}

    _write_row(conn, key, rec)
    return {"action": "inserted", "key": key}


# ---------------------------------------------------------------------------
# export / stats / fingerprint
# ---------------------------------------------------------------------------

def _export_conn(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for row in conn.execute("SELECT * FROM candidates ORDER BY rowid").fetchall():
        out[str(row["candidate_key"])] = record_from_row(row)
    return out


def export_candidates(db_path: str | os.PathLike[str]) -> dict[str, dict[str, Any]]:
    path = Path(db_path)
    if not path.is_file():
        return {}
    conn = connect(path, readonly=True)
    try:
        if not table_exists(conn):
            return {}
        return _export_conn(conn)
    finally:
        conn.close()


def compute_fingerprint(records: dict[str, dict[str, Any]]) -> str:
    """Same algorithm as tools/verify-toolbox-library.mjs.

    Object.entries(candidates).map(([k,v]) => [k, v.wrong, v.right, v.mode]),
    sorted by key, JSON.stringify (no spaces), sha256.
    """
    items = [
        [str(k), rec.get("wrong"), rec.get("right"), rec.get("mode")]
        for k, rec in sorted(records.items(), key=lambda kv: str(kv[0]))
    ]
    blob = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _meta_dict(conn: sqlite3.Connection) -> dict[str, str]:
    try:
        if not table_exists(conn):
            return {}
        return {str(r["key"]): str(r["value"]) for r in conn.execute("SELECT key, value FROM meta").fetchall()}
    except sqlite3.Error:
        return {}


def stats_for_conn(conn: sqlite3.Connection, db_path: Optional[str] = None) -> dict[str, Any]:
    records = _export_conn(conn) if table_exists(conn) else {}
    by_status: dict[str, int] = {}
    for rec in records.values():
        st = str(rec.get("status") or "candidate")
        by_status[st] = by_status.get(st, 0) + 1
    meta = _meta_dict(conn)
    out: dict[str, Any] = {
        "exists": True,
        "db": str(db_path) if db_path else "",
        "dbBytes": Path(db_path).stat().st_size if db_path and Path(db_path).is_file() else 0,
        "schemaVersion": _int(meta.get("schema_version"), SCHEMA_VERSION),
        "candidates": len(records),
        "confirmed": by_status.get("confirmed", 0),
        "byStatus": by_status,
        "fingerprint": compute_fingerprint(records),
        "meta": meta,
    }
    return out


def get_stats(db_path: str | os.PathLike[str]) -> dict[str, Any]:
    path = Path(db_path)
    if not path.is_file():
        return {
            "exists": False, "db": str(path), "dbBytes": 0, "schemaVersion": SCHEMA_VERSION,
            "candidates": 0, "confirmed": 0, "byStatus": {}, "fingerprint": "", "meta": {},
        }
    try:
        conn = connect(path, readonly=True)
        try:
            return stats_for_conn(conn, str(path))
        finally:
            conn.close()
    except sqlite3.Error as exc:
        return {
            "exists": True, "db": str(path), "dbBytes": path.stat().st_size,
            "schemaVersion": SCHEMA_VERSION, "candidates": 0, "confirmed": 0,
            "byStatus": {}, "fingerprint": "", "meta": {}, "error": str(exc),
        }


def refresh_meta(conn: sqlite3.Connection, *, source_sha256: Optional[str] = None) -> dict[str, Any]:
    """Recompute count/confirmed/fingerprint meta inside the current txn."""
    records = _export_conn(conn)
    confirmed = sum(1 for r in records.values() if str(r.get("status") or "") == "confirmed")
    meta = {
        "schema_version": str(SCHEMA_VERSION),
        "candidate_count": str(len(records)),
        "confirmed_count": str(confirmed),
        "candidates_fingerprint": compute_fingerprint(records),
        "updated_at": now_iso(),
    }
    if source_sha256:
        meta["source_sha256"] = source_sha256
    for k, v in meta.items():
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (k, v))
    return {"candidates": len(records), "confirmed": confirmed, "fingerprint": meta["candidates_fingerprint"]}


def count_stats(db_path: str | os.PathLike[str]) -> Optional[dict[str, int]]:
    """Fast COUNT-only stats for the kernel host (no full export)."""
    path = Path(db_path)
    if not path.is_file():
        return None
    try:
        conn = connect(path, readonly=True)
        try:
            if not table_exists(conn):
                return None
            total = _int(conn.execute("SELECT COUNT(*) AS n FROM candidates").fetchone()["n"])
            conf = _int(conn.execute("SELECT COUNT(*) AS n FROM candidates WHERE status='confirmed'").fetchone()["n"])
            return {"candidates": total, "confirmed": conf}
        finally:
            conn.close()
    except sqlite3.Error:
        return None


# ---------------------------------------------------------------------------
# runtime promote (calib_kb_promote -> SQLite)
# ---------------------------------------------------------------------------

def promote_candidates(
    db_path: str | os.PathLike[str],
    entries: Iterable[dict[str, Any]],
    min_confidence: float = 0.85,
    *,
    create: bool = False,
) -> dict[str, Any]:
    """Mirror of calib_engine_adapter.promote_candidates, writing to SQLite.

    Same rules as the JSON version: confidence gate (high=0.9 passes,
    medium=0.6 rejected by default), empty/self mapping rejected, per-batch
    duplicate official skipped, already-confirmed skipped; only touches the
    matched candidates[key] row; whole batch in one BEGIN IMMEDIATE txn with
    rollback on any failure. ``create=True`` lets a new game scope DB be
    created on first promote.
    """
    path = Path(str(db_path or ""))
    if not path.is_file():
        if not create:
            return {"state": "skip", "reason": f"SQLite 学习库不存在：{path}", "promoted": [], "skipped": []}
        path.parent.mkdir(parents=True, exist_ok=True)
    promoted: list[str] = []
    skipped: list[dict[str, Any]] = []
    seen: set[str] = set()
    today = today_str()
    conn = None
    try:
        conn = connect(path, timeout=5.0)
        init_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        for entry in entries or []:
            if not isinstance(entry, dict):
                continue
            term = str(entry.get("term") or "").strip()
            official = str(entry.get("official") or "").strip()
            mode = str(entry.get("mode") or "bi").strip() or "bi"
            confidence = parse_confidence(entry.get("confidence"))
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
            row = _get_row(conn, key)
            if row is not None and str(row["status"] or "") == "confirmed":
                skipped.append({"key": key, "reason": "已 confirmed"})
                continue
            if row is not None:
                rec = record_from_row(row)
                rec["status"] = "confirmed"
                rec["right"] = official
                rec["count"] = _int(rec.get("count")) + 1
                rec["last"] = today
                rec["sync"] = True
                rec["promote_confidence"] = confidence
                _write_row(conn, key, rec, imported_at=row["imported_at"])
            else:
                rec = {
                    "wrong": term, "right": official, "mode": mode,
                    "count": 1, "uncorrected": 0, "status": "confirmed",
                    "cues": [int(entry.get("cue") or 0)], "samples": [],
                    "ref_tokens": {}, "unc_ref_tokens": {},
                    "first": today, "last": today, "alts": {}, "sync": True,
                    "promote_confidence": confidence,
                }
                _write_row(conn, key, rec)
            promoted.append(key)
        if not promoted:
            conn.rollback()
            return {"state": "skip", "reason": "无可入库条目", "promoted": [], "skipped": skipped}
        refresh_meta(conn)
        conn.commit()
        return {"state": "ok", "promoted": promoted, "skipped": skipped}
    except Exception as exc:  # noqa: BLE001 - mirror adapter rollback contract
        if conn is not None:
            try:
                conn.rollback()
            except Exception:
                pass
        return {"state": "rollback", "reason": f"写入失败已回滚：{exc}", "promoted": [], "skipped": skipped}
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# multi-scope aggregation (kb/calib/<scope>/calib.sqlite)
# ---------------------------------------------------------------------------

def aggregate_export(root: str | os.PathLike[str] | None = None) -> dict[str, dict[str, Any]]:
    """Merge every scope DB under kb/calib into one key->record mapping."""
    merged: dict[str, dict[str, Any]] = {}
    for db_path in lib.discover_calib_dbs(root):
        merged.update(export_candidates(db_path))
    return merged


def aggregate_stats(root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    """Aggregate stats across all scope DBs (fingerprint over merged records)."""
    merged: dict[str, dict[str, Any]] = {}
    per_scope: list[dict[str, Any]] = []
    total_bytes = 0
    duplicates = 0
    for db_path in lib.discover_calib_dbs(root):
        scope = lib.scope_of_calib_db(db_path, root)
        records = export_candidates(db_path)
        for key in records:
            if key in merged:
                duplicates += 1
        merged.update(records)
        st = get_stats(db_path)
        total_bytes += int(st.get("dbBytes") or 0)
        per_scope.append({
            "scope": scope,
            "name": lib.display_name(scope),
            "db": str(db_path),
            "candidates": int(st.get("candidates") or 0),
            "confirmed": int(st.get("confirmed") or 0),
            "fingerprint": st.get("fingerprint") or "",
            "dbBytes": int(st.get("dbBytes") or 0),
            "schemaVersion": st.get("schemaVersion"),
        })
    by_status: dict[str, int] = {}
    for rec in merged.values():
        status = str(rec.get("status") or "candidate")
        by_status[status] = by_status.get(status, 0) + 1
    return {
        "exists": bool(per_scope),
        "dbs": [row["db"] for row in per_scope],
        "scopes": per_scope,
        "candidates": len(merged),
        "confirmed": by_status.get("confirmed", 0),
        "byStatus": by_status,
        "fingerprint": compute_fingerprint(merged),
        "dbBytes": total_bytes,
        "duplicatesAcrossScopes": duplicates,
    }


def promote_entries(
    entries: Iterable[dict[str, Any]],
    *,
    root: str | os.PathLike[str] | None = None,
    explicit_db: str = "",
    min_confidence: float = 0.85,
) -> dict[str, Any]:
    """Route promote entries to the scope DB of each entry.mode (or one explicit DB)."""
    items = [e for e in (entries or []) if isinstance(e, dict)]
    if explicit_db:
        return promote_candidates(explicit_db, items, min_confidence)
    groups: dict[str, list[dict[str, Any]]] = {}
    for entry in items:
        mode = str(entry.get("mode") or "bi").strip() or "bi"
        scope = lib.scope_for_mode(mode)
        groups.setdefault(scope, []).append(entry)
    if not groups:
        return {"state": "skip", "reason": "无可入库条目", "promoted": [], "skipped": []}
    if len(groups) == 1:
        scope, group = next(iter(groups.items()))
        db_path = lib.calib_db_for_scope(scope, root)
        res = promote_candidates(db_path, group, min_confidence, create=True)
        res["scope"] = scope
        res["db"] = str(db_path)
        return res
    promoted: list[str] = []
    skipped: list[dict[str, Any]] = []
    per_scope: list[dict[str, Any]] = []
    rolled_back = False
    any_ok = False
    for scope, group in sorted(groups.items()):
        db_path = lib.calib_db_for_scope(scope, root)
        res = promote_candidates(db_path, group, min_confidence, create=True)
        per_scope.append({"scope": scope, "db": str(db_path), "state": res.get("state"), "promoted": res.get("promoted") or [], "skipped": res.get("skipped") or [], "reason": res.get("reason")})
        promoted.extend(res.get("promoted") or [])
        skipped.extend(res.get("skipped") or [])
        if res.get("state") == "rollback":
            rolled_back = True
        elif res.get("state") == "ok":
            any_ok = True
    if rolled_back:
        return {"state": "rollback", "reason": "部分 scope 写入失败已回滚", "promoted": [], "skipped": skipped, "perScope": per_scope}
    if not any_ok:
        return {"state": "skip", "reason": "无可入库条目", "promoted": [], "skipped": skipped, "perScope": per_scope}
    return {"state": "ok", "promoted": promoted, "skipped": skipped, "perScope": per_scope}


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def default_db_path() -> Path:
    env = (os.environ.get("VT_CALIB_KB_DB") or "").strip()
    if env:
        return Path(env)
    scope_db = lib.calib_db_for_mode("bi")
    if scope_db.is_file():
        return scope_db
    root = lib.repo_root(None)
    legacy = root / "data" / "calib_kb.sqlite"
    if legacy.is_file():
        return legacy
    return scope_db


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="calib_kb.sqlite helper CLI")
    sub = parser.add_subparsers(dest="cmd")
    p_stats = sub.add_parser("stats", help="print candidates stats (JSON)")
    p_stats.add_argument("--db", default="", help="path to calib_kb.sqlite")
    p_stats.add_argument("--root", default="", help="repo root: aggregate stats across kb/calib/**")
    p_stats.add_argument("--json", action="store_true", help="JSON output")
    p_stats.add_argument("--counts-only", action="store_true", help="fast COUNT-only stats")
    p_exp = sub.add_parser("export-json", help="export candidates as legacy learned-kb JSON")
    p_exp.add_argument("--db", default="", help="path to calib_kb.sqlite")
    p_exp.add_argument("--root", default="", help="repo root: merge all scope DBs")
    p_exp.add_argument("--out", default="-", help="output JSON path, or - for stdout")
    args = parser.parse_args(argv)
    if getattr(args, "root", ""):
        if args.cmd == "stats":
            data = aggregate_stats(args.root)
            if not args.counts_only and not args.json:
                print(f"root={args.root} scopes={len(data['scopes'])} candidates={data['candidates']} confirmed={data['confirmed']} fingerprint={data['fingerprint']}")
                return 0
            if args.counts_only:
                data = {"candidates": data["candidates"], "confirmed": data["confirmed"]}
            print(json.dumps(data, ensure_ascii=False))
            return 0
        if args.cmd == "export-json":
            payload = {"version": 1, "candidates": aggregate_export(args.root)}
            text = json.dumps(payload, ensure_ascii=False, indent=1)
            if args.out == "-":
                sys.stdout.write(text)
            else:
                Path(args.out).write_text(text, encoding="utf-8")
                print(f"exported {len(payload['candidates'])} candidates -> {args.out}")
            return 0
    db = Path(args.db) if getattr(args, "db", "") else default_db_path()
    if args.cmd == "stats":
        if args.counts_only:
            data = count_stats(db) or {"candidates": 0, "confirmed": 0}
        else:
            data = get_stats(db)
        if args.json:
            print(json.dumps(data, ensure_ascii=False))
        else:
            print(f"db={data.get('db')} candidates={data.get('candidates')} confirmed={data.get('confirmed')} fingerprint={data.get('fingerprint')}")
        return 0
    if args.cmd == "export-json":
        payload = {"version": 1, "candidates": export_candidates(db)}
        text = json.dumps(payload, ensure_ascii=False, indent=1)
        if args.out == "-":
            sys.stdout.write(text)
        else:
            Path(args.out).write_text(text, encoding="utf-8")
            print(f"exported {len(payload['candidates'])} candidates -> {args.out}")
        return 0
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
