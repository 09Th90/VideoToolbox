#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Sidecar cue-override archive store (kb/sidecars/<scope>.sqlite).

Sidecars are ``cue 序号 -> 整行终稿`` tables, NOT term ``wrong -> right`` pairs.
Keeping them out of ``candidates`` avoids whole-sentence substring false hits in
``kb_lookup`` / ``kb_glossary``. They remain queryable on demand as read-only
reference lines.

Stdlib only.
"""
from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Iterable

import calib_library as lib

_SCHEMA_VERSION = 1
_DDL = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sidecar_files (
    file          TEXT PRIMARY KEY,
    scope         TEXT NOT NULL,
    mode          TEXT NOT NULL DEFAULT '',
    title         TEXT NOT NULL DEFAULT '',
    declared_cues INTEGER,
    first_cue     INTEGER,
    last_cue      INTEGER,
    row_count     INTEGER NOT NULL DEFAULT 0,
    sha256        TEXT NOT NULL DEFAULT '',
    source_name   TEXT NOT NULL DEFAULT '',
    note          TEXT NOT NULL DEFAULT '',
    imported_at   TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sidecar_rows (
    file        TEXT NOT NULL,
    cue_index   INTEGER NOT NULL,
    text        TEXT NOT NULL,
    source_text TEXT NOT NULL DEFAULT '',
    text_kind   TEXT NOT NULL DEFAULT 'single',
    cols_json   TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (file, cue_index)
);
CREATE INDEX IF NOT EXISTS idx_sidecar_files_scope ON sidecar_files(scope);
CREATE INDEX IF NOT EXISTS idx_sidecar_rows_cue ON sidecar_rows(file, cue_index);
"""


def sidecar_root(root: str | os.PathLike[str] | None = None, *, create: bool = False) -> Path:
    path = lib.library_root(root) / "sidecars"
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def scope_db_path(scope: str, root: str | os.PathLike[str] | None = None) -> Path:
    return sidecar_root(root) / f"{lib.normalize_scope(scope)}.sqlite"


def discover_sidecar_dbs(root: str | os.PathLike[str] | None = None) -> list[Path]:
    base = sidecar_root(root)
    if not base.is_dir():
        return []
    return sorted(p for p in base.glob("*.sqlite") if p.is_file())


def scope_of_db(db_path: str | os.PathLike[str]) -> str:
    return Path(db_path).stem


def connect(db_path: str | os.PathLike[str], *, readonly: bool = False, timeout: float = 10.0) -> sqlite3.Connection:
    path = Path(db_path)
    if readonly:
        uri = path.resolve().as_uri() + "?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=timeout)
        conn.execute("PRAGMA query_only=ON")
        conn.execute(f"PRAGMA busy_timeout={int(timeout * 1000)}")
        conn.row_factory = sqlite3.Row
        return conn
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=timeout)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(f"PRAGMA busy_timeout={int(timeout * 1000)}")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(_DDL)
    conn.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES('schema_version', ?)",
        (str(_SCHEMA_VERSION),),
    )
    conn.commit()


def _refresh_meta(conn: sqlite3.Connection, scope: str, now_iso: str) -> None:
    fc = conn.execute("SELECT COUNT(*) FROM sidecar_files").fetchone()[0]
    rc = conn.execute("SELECT COUNT(*) FROM sidecar_rows").fetchone()[0]
    for k, v in (
        ("scope", scope),
        ("file_count", str(fc)),
        ("row_count", str(rc)),
        ("updated_at", now_iso),
    ):
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (k, v))


def upsert_sidecar_file(
    scope: str,
    *,
    file: str,
    rows: Iterable[dict[str, Any]],
    sha256: str,
    root: str | os.PathLike[str] | None = None,
    mode: str = "",
    title: str = "",
    declared_cues: int | None = None,
    first_cue: int | None = None,
    last_cue: int | None = None,
    source_name: str = "",
    note: str = "",
) -> dict[str, Any]:
    """Idempotently store one sidecar file (keyed by ``file``)."""
    import datetime as dt

    scope_norm = lib.normalize_scope(scope)
    file_name = str(file).strip()
    row_list = list(rows)
    db_path = scope_db_path(scope_norm, root)
    conn = connect(db_path, timeout=10.0)
    try:
        init_schema(conn)
        prev = conn.execute("SELECT sha256, row_count FROM sidecar_files WHERE file=?", (file_name,)).fetchone()
        if prev is not None and prev["sha256"] == sha256 and int(prev["row_count"]) == len(row_list):
            return {"ok": True, "action": "skipped_same_hash", "file": file_name, "scope": scope_norm, "rows": len(row_list)}
        now_iso = dt.datetime.now().astimezone().isoformat(timespec="seconds")
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM sidecar_rows WHERE file=?", (file_name,))
        conn.executemany(
            "INSERT INTO sidecar_rows(file, cue_index, text, source_text, text_kind, cols_json) VALUES(?,?,?,?,?,?)",
            [
                (
                    file_name,
                    int(r["cue_index"]),
                    str(r.get("text") or ""),
                    str(r.get("source_text") or ""),
                    str(r.get("text_kind") or "single"),
                    json.dumps(r.get("cols") or [], ensure_ascii=False),
                )
                for r in row_list
            ],
        )
        conn.execute(
            "INSERT OR REPLACE INTO sidecar_files"
            "(file, scope, mode, title, declared_cues, first_cue, last_cue, row_count, sha256, source_name, note, imported_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                file_name, scope_norm, str(mode or ""), str(title or ""),
                declared_cues, first_cue, last_cue, len(row_list), str(sha256 or ""),
                str(source_name or ""), str(note or ""), now_iso,
            ),
        )
        _refresh_meta(conn, scope_norm, now_iso)
        conn.commit()
        return {"ok": True, "action": "upserted", "file": file_name, "scope": scope_norm, "rows": len(row_list)}
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        conn.close()


def search_sidecars(
    query: str = "",
    *,
    scope: str | None = None,
    file: str | None = None,
    cue_indexes: Iterable[int] | None = None,
    limit: int = 20,
    root: str | os.PathLike[str] | None = None,
) -> list[dict[str, Any]]:
    lim = max(1, min(int(limit or 20), 50))
    cue_list = sorted({int(c) for c in (cue_indexes or []) if str(c).strip().lstrip("-").isdigit()})
    if len(cue_list) > 500:
        cue_list = cue_list[:500]
    scopes: list[str] = []
    if scope:
        scopes = [lib.normalize_scope(scope)]
    else:
        scopes = [scope_of_db(p) for p in discover_sidecar_dbs(root)]
    out: list[dict[str, Any]] = []
    q = str(query or "").strip()
    f = str(file or "").strip()
    for sc in scopes:
        db_path = scope_db_path(sc, root)
        if not db_path.is_file():
            continue
        conn = connect(db_path, readonly=True)
        try:
            where: list[str] = []
            params: list[Any] = []
            if f:
                if f in (r["file"] for r in conn.execute("SELECT file FROM sidecar_files")):
                    where.append("r.file = ?")
                    params.append(f)
                else:
                    where.append("LOWER(r.file) LIKE LOWER(?)")
                    params.append(f"%{f}%")
            if cue_list:
                where.append(f"r.cue_index IN ({','.join('?' for _ in cue_list)})")
                params.extend(cue_list)
            if q:
                where.append("(instr(r.text, ?) > 0 OR instr(r.source_text, ?) > 0)")
                params.extend([q, q])
            sql = (
                "SELECT r.file, r.cue_index, r.text, r.source_text, r.text_kind,"
                " f.mode, f.title FROM sidecar_rows r"
                " JOIN sidecar_files f ON f.file = r.file"
            )
            if where:
                sql += " WHERE " + " AND ".join(where)
            sql += " ORDER BY r.file, r.cue_index LIMIT ?"
            params.append(lim - len(out))
            if params[-1] <= 0:
                break
            for row in conn.execute(sql, params):
                out.append({
                    "scope": sc,
                    "file": row["file"],
                    "mode": row["mode"],
                    "title": row["title"],
                    "cueIndex": int(row["cue_index"]),
                    "text": row["text"],
                    "sourceText": row["source_text"],
                    "textKind": row["text_kind"],
                })
            if len(out) >= lim:
                break
        finally:
            conn.close()
    return out[:lim]


def list_sidecar_files(
    *, scope: str | None = None, limit: int = 200, root: str | os.PathLike[str] | None = None
) -> list[dict[str, Any]]:
    scopes = [lib.normalize_scope(scope)] if scope else [scope_of_db(p) for p in discover_sidecar_dbs(root)]
    out: list[dict[str, Any]] = []
    for sc in scopes:
        db_path = scope_db_path(sc, root)
        if not db_path.is_file():
            continue
        conn = connect(db_path, readonly=True)
        try:
            for row in conn.execute("SELECT * FROM sidecar_files ORDER BY file LIMIT ?", (max(1, min(int(limit), 1000)),)):
                d = dict(row)
                out.append(d)
                if len(out) >= limit:
                    return out
        finally:
            conn.close()
    return out


def stats(root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    per_scope: list[dict[str, Any]] = []
    total_files = total_rows = total_bytes = 0
    for p in discover_sidecar_dbs(root):
        sc = scope_of_db(p)
        conn = connect(p, readonly=True)
        try:
            fc = int(conn.execute("SELECT COUNT(*) FROM sidecar_files").fetchone()[0])
            rc = int(conn.execute("SELECT COUNT(*) FROM sidecar_rows").fetchone()[0])
        finally:
            conn.close()
        b = p.stat().st_size if p.is_file() else 0
        per_scope.append({"scope": sc, "name": lib.display_name(sc), "files": fc, "rows": rc, "dbBytes": b})
        total_files += fc
        total_rows += rc
        total_bytes += b
    return {"root": str(sidecar_root(root)), "scopes": per_scope, "fileCount": total_files, "rowCount": total_rows, "dbBytes": total_bytes}


def verify_errors(root: str | os.PathLike[str] | None = None) -> list[str]:
    errors: list[str] = []
    for p in discover_sidecar_dbs(root):
        sc = scope_of_db(p)
        conn = connect(p, readonly=True)
        try:
            integrity = str(conn.execute("PRAGMA integrity_check").fetchone()[0]).lower()
            if integrity != "ok":
                errors.append(f"侧车 {sc}.sqlite integrity_check={integrity}")
            meta = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM meta")}
            fc = int(conn.execute("SELECT COUNT(*) FROM sidecar_files").fetchone()[0])
            rc = int(conn.execute("SELECT COUNT(*) FROM sidecar_rows").fetchone()[0])
            if int(meta.get("file_count", -1)) != fc or int(meta.get("row_count", -1)) != rc:
                errors.append(f"侧车 {sc}.sqlite meta 计数不一致：meta={meta.get('file_count')}/{meta.get('row_count')} 实际={fc}/{rc}")
            orphan = int(conn.execute("SELECT COUNT(*) FROM sidecar_rows r LEFT JOIN sidecar_files f ON f.file=r.file WHERE f.file IS NULL").fetchone()[0])
            if orphan:
                errors.append(f"侧车 {sc}.sqlite 存在 {orphan} 行无对应文件元数据")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"侧车 {sc}.sqlite 读取失败：{exc}")
        finally:
            conn.close()
    return errors
