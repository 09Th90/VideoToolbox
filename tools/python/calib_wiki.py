#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Knowledge library (small built-in wiki) store.

Pages are Markdown files with a small JSON-friendly YAML front matter::

    kb/wiki/<scope>/<category>/<slug>.md
    kb/wiki/<scope>/wiki.sqlite        # derived search index, rebuildable

The Markdown file is the source of truth; the per-scope SQLite index only
caches metadata/content hashes for fast lookup and can always be rebuilt with
``kb/manage.py reindex``. Writes take a cross-process lock, atomically replace
the Markdown file and rebuild the scope index in one go.

Stdlib only.
"""
from __future__ import annotations

import contextlib
import copy
import datetime as _dt
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Iterable, Optional

import calib_library as lib

INDEX_SCHEMA_VERSION = 1
DEFAULT_CATEGORY = "其他"
DEFAULT_PROJECT_SCOPE = "project/hermes-calib"
CATEGORIES = ("角色", "地点", "组织", "术语", "剧情", "版本", "机制", "项目笔记", "其他")
_LOCK_TIMEOUT = 15.0
_FRONT_ORDER = (
    "title", "scope", "category", "aliases", "tags", "summary",
    "source_type", "source_urls", "contributors", "created_at", "updated_at", "migrated_from",
)

_INDEX_DDL = """
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
    page_id         TEXT PRIMARY KEY,
    scope           TEXT NOT NULL,
    category        TEXT NOT NULL,
    title           TEXT NOT NULL,
    title_norm      TEXT NOT NULL,
    slug            TEXT NOT NULL,
    rel_path        TEXT NOT NULL,
    aliases_json    TEXT NOT NULL DEFAULT '[]',
    tags_json       TEXT NOT NULL DEFAULT '[]',
    summary         TEXT NOT NULL DEFAULT '',
    content_chars   INTEGER NOT NULL DEFAULT 0,
    source_type     TEXT NOT NULL DEFAULT 'manual',
    source_urls_json TEXT NOT NULL DEFAULT '[]',
    contributors_json TEXT NOT NULL DEFAULT '[]',
    created_at      TEXT,
    updated_at      TEXT,
    content_hash    TEXT NOT NULL DEFAULT '',
    migrated_from   TEXT
);
CREATE INDEX IF NOT EXISTS idx_wiki_pages_scope_category ON pages(scope, category);
CREATE INDEX IF NOT EXISTS idx_wiki_pages_title_norm ON pages(title_norm);
"""


class WikiError(RuntimeError):
    pass


class WikiLockError(WikiError):
    pass


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def now_iso() -> str:
    return _dt.datetime.now().astimezone().isoformat(timespec="seconds")


def _norm(value: Any) -> str:
    return str(value or "").strip().lower()


def _json_list(value: Any, *, split_commas: bool = False) -> list[str]:
    if value is None:
        return []
    if isinstance(value, (list, tuple, set)):
        out = [str(x).strip() for x in value if str(x).strip()]
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        if split_commas:
            out = [p.strip() for p in re.split(r"[,，]", text) if p.strip()]
        elif text.startswith("[") and text.endswith("]"):
            out = [str(x).strip() for x in _parse_value(text) if str(x).strip()] if isinstance(_parse_value(text), list) else []
        else:
            out = [text]
    else:
        out = [str(value).strip()]
    seen: set[str] = set()
    uniq: list[str] = []
    for item in out:
        key = item.lower()
        if key not in seen:
            seen.add(key)
            uniq.append(item)
    return uniq


def _union(a: Iterable[str], b: Iterable[str]) -> list[str]:
    return _json_list(list(a) + list(b))


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _loads(text: Any, default: Any) -> Any:
    try:
        return json.loads(text) if text else copy.deepcopy(default)
    except (TypeError, ValueError):
        return copy.deepcopy(default)


def sanitize_slug(title: str) -> str:
    raw = str(title or "").strip()
    raw = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", raw)
    raw = re.sub(r"\s+", " ", raw).strip(" .")
    if not raw:
        raw = "untitled"
    if raw.upper() in {"CON", "PRN", "AUX", "NUL", "COM1", "LPT1"}:
        raw = "_" + raw
    if len(raw) > 60:
        raw = raw[:60].rstrip(" .")
    return raw or "untitled"


def normalize_source_type(value: Any, default: str = "manual") -> str:
    text = str(value or "").strip().lower()
    if text in ("manual", "model"):
        return text
    return default


# ---------------------------------------------------------------------------
# cross-process scope lock (process RLock + msvcrt/fcntl file lock)
# ---------------------------------------------------------------------------

_PROC_LOCKS: dict[str, threading.RLock] = {}
_PROC_GUARD = threading.Lock()


def _proc_lock_for(path: Path) -> threading.RLock:
    key = str(path.resolve()).lower()
    with _PROC_GUARD:
        lock = _PROC_LOCKS.get(key)
        if lock is None:
            lock = threading.RLock()
            _PROC_LOCKS[key] = lock
        return lock


@contextlib.contextmanager
def scope_lock(scope_dir: Path, timeout: float = _LOCK_TIMEOUT):
    with _proc_lock_for(scope_dir):
        digest = hashlib.sha1(str(scope_dir.resolve()).lower().encode("utf-8")).hexdigest()[:12]
        lock_path = Path(tempfile.gettempdir()) / f"vt_calib_wiki_{digest}.lock"
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        fh = None
        locked = False
        try:
            fh = open(lock_path, "a+b")
            try:
                if os.name == "nt":
                    import msvcrt

                    # 不在锁内读取被锁字节（Windows 读已锁区域会抛 PermissionError）；
                    # 仅当文件为空时补 1 字节，随后 seek(0) 重试加锁直到超时。
                    fh.seek(0, os.SEEK_END)
                    if fh.tell() == 0:
                        fh.write(b"0")
                        fh.flush()
                    fh.seek(0)
                    deadline = time.time() + float(timeout)
                    while True:
                        try:
                            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                            locked = True
                            break
                        except OSError:
                            if time.time() > deadline:
                                break
                            time.sleep(0.05)
                else:
                    import fcntl

                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
                    locked = True
            except Exception:
                locked = False
            yield locked
        finally:
            if fh is not None:
                try:
                    if locked:
                        if os.name == "nt":
                            import msvcrt

                            fh.seek(0)
                            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                        else:
                            import fcntl

                            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
                except Exception:
                    pass
                try:
                    fh.close()
                except Exception:
                    pass


# ---------------------------------------------------------------------------
# front matter parse / render
# ---------------------------------------------------------------------------

def _parse_value(raw: str) -> Any:
    text = raw.strip()
    if not text:
        return ""
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        pass
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ("'", '"'):
        return text[1:-1]
    if text.lower() in ("true", "false"):
        return text.lower() == "true"
    # 手写 YAML 行内列表：[甲, 乙]（非严格 JSON 引号）
    if len(text) >= 2 and text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        if not inner:
            return []
        return [str(_parse_value(part)).strip() for part in inner.split(",") if part.strip()]
    return text


def parse_page_text(text: str) -> tuple[dict[str, Any], str]:
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    meta: dict[str, Any] = {}
    body = raw
    if raw.startswith("---\n"):
        lines = raw.split("\n")
        end = None
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                end = i
                break
        if end is not None:
            cur_key: str | None = None
            cur_list: list[str] | None = None
            for line in lines[1:end]:
                if not line.strip() or line.lstrip().startswith("#"):
                    continue
                if line.lstrip().startswith("- ") and cur_key is not None:
                    if cur_list is None:
                        cur_list = []
                    cur_list.append(str(_parse_value(line.lstrip()[2:])).strip())
                    meta[cur_key] = cur_list
                    continue
                if ":" not in line:
                    continue
                key, value = line.split(":", 1)
                key = key.strip()
                cur_key = key
                cur_list = None
                text_val = value.strip()
                if text_val == "":
                    cur_list = []
                    meta[key] = cur_list
                else:
                    meta[key] = _parse_value(text_val)
            body = "\n".join(lines[end + 1:]).strip("\n")
    return meta, body


def _front_scalar(value: Any) -> str:
    if isinstance(value, (list, tuple, dict)):
        return _dumps(list(value) if not isinstance(value, dict) else value)
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    return json.dumps(str(value), ensure_ascii=False)


def render_page_text(page: dict[str, Any]) -> str:
    lines = ["---"]
    for key in _FRONT_ORDER:
        if key not in page:
            continue
        value = page.get(key)
        if key in ("summary", "migrated_from") and not str(value or "").strip():
            continue
        if key in ("aliases", "tags", "source_urls", "contributors") and not value:
            lines.append(f"{key}: []")
            continue
        if key == "contributors" and value == ["manual"]:
            lines.append(f"{key}: {_front_scalar(value)}")
            continue
        lines.append(f"{key}: {_front_scalar(value)}")
    lines.append("---")
    body = str(page.get("content") or "").replace("\r\n", "\n").strip()
    return "\n".join(lines) + "\n\n" + body + "\n"


def _page_from_file(path: Path, scope_dir: Path, scope: str) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8", errors="replace")
    meta, body = parse_page_text(text)
    rel = path.relative_to(scope_dir).as_posix()
    rel_no_ext = rel[:-3] if rel.lower().endswith(".md") else rel
    parts = rel_no_ext.split("/")
    folder = lib.normalize_category(parts[0], DEFAULT_CATEGORY) if len(parts) >= 2 else ""
    slug = parts[-1]
    category = lib.normalize_category(meta.get("category"), "") if len(parts) < 2 else folder
    if not category:
        category = DEFAULT_CATEGORY
    title = str(meta.get("title") or "").strip() or slug
    return {
        "pageId": f"{scope}/{rel_no_ext}",
        "scope": scope,
        "category": category,
        "slug": slug,
        "title": title,
        "aliases": _json_list(meta.get("aliases"), split_commas=False),
        "tags": _json_list(meta.get("tags"), split_commas=False),
        "summary": str(meta.get("summary") or "").strip(),
        "source_type": normalize_source_type(meta.get("source_type"), "manual"),
        "source_urls": _json_list(meta.get("source_urls"), split_commas=False),
        "contributors": _json_list(meta.get("contributors"), split_commas=False),
        "created_at": str(meta.get("created_at") or "").strip(),
        "updated_at": str(meta.get("updated_at") or "").strip(),
        "migrated_from": str(meta.get("migrated_from") or "").strip(),
        "content": body,
        "path": str(path),
        "rel_path": rel,
        "content_hash": hashlib.sha256(body.encode("utf-8")).hexdigest(),
    }


def _scope_dir(scope: str, root: str | os.PathLike[str] | None = None, *, create: bool = False) -> Path:
    return lib.wiki_scope_dir(scope, root, create=create)


def _md_files(scope_dir: Path) -> list[Path]:
    if not scope_dir.is_dir():
        return []
    return sorted((p for p in scope_dir.rglob("*.md") if p.is_file()), key=lambda p: p.relative_to(scope_dir).as_posix())


def scan_pages(scope: str, root: str | os.PathLike[str] | None = None) -> list[dict[str, Any]]:
    scope_dir = _scope_dir(scope, root)
    out: list[dict[str, Any]] = []
    for path in _md_files(scope_dir):
        try:
            out.append(_page_from_file(path, scope_dir, scope))
        except Exception:  # noqa: BLE001 - unreadable page skipped, not fatal
            continue
    return out


def _source_stamp(scope_dir: Path) -> str:
    items: list[list[Any]] = []
    for path in _md_files(scope_dir):
        try:
            st = path.stat()
            items.append([path.relative_to(scope_dir).as_posix(), st.st_mtime_ns, st.st_size])
        except OSError:
            continue
    return hashlib.sha256(json.dumps(items, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# SQLite index
# ---------------------------------------------------------------------------

def _index_rows(scope: str, root: str | os.PathLike[str] | None = None) -> list[dict[str, Any]]:
    path = lib.wiki_index_path(scope, root)
    if not path.is_file():
        return []
    conn = sqlite3.connect(str(path), timeout=5.0)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT * FROM pages").fetchall()
    except sqlite3.Error:
        rows = []
    finally:
        conn.close()
    return [dict(r) for r in rows]


def _index_meta(scope: str, root: str | os.PathLike[str] | None = None) -> dict[str, str]:
    path = lib.wiki_index_path(scope, root)
    if not path.is_file():
        return {}
    conn = sqlite3.connect(str(path), timeout=5.0)
    try:
        rows = conn.execute("SELECT key, value FROM meta").fetchall()
    except sqlite3.Error:
        rows = []
    finally:
        conn.close()
    return {str(k): str(v) for k, v in rows}


def _rebuild_index_unlocked(scope: str, root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    scope_dir = _scope_dir(scope, root, create=True)
    index_path = lib.wiki_index_path(scope, root)
    pages = scan_pages(scope, root)
    stamp = _source_stamp(scope_dir)
    conn = sqlite3.connect(str(index_path), timeout=5.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA busy_timeout=5000")
        conn.executescript(_INDEX_DDL)
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM pages")
        for page in pages:
            conn.execute(
                "INSERT INTO pages(page_id, scope, category, title, title_norm, slug, rel_path, aliases_json, tags_json,"
                " summary, content_chars, source_type, source_urls_json, contributors_json, created_at, updated_at,"
                " content_hash, migrated_from) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    page["pageId"], page["scope"], page["category"], page["title"], _norm(page["title"]),
                    page["slug"], page["rel_path"], _dumps(page["aliases"]), _dumps(page["tags"]),
                    page["summary"], len(page["content"]), page["source_type"], _dumps(page["source_urls"]),
                    _dumps(page["contributors"]), page["created_at"], page["updated_at"], page["content_hash"],
                    page.get("migrated_from") or "",
                ),
            )
        meta = {
            "schema_version": str(INDEX_SCHEMA_VERSION),
            "scope": scope,
            "source_stamp": stamp,
            "built_at": now_iso(),
            "page_count": str(len(pages)),
        }
        for k, v in meta.items():
            conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (k, v))
        conn.commit()
    finally:
        conn.close()
    return {"scope": scope, "pages": len(pages), "index": str(index_path), "stamp": stamp}


def rebuild_index(scope: str, root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    scope = lib.normalize_scope(scope)
    scope_dir = _scope_dir(scope, root, create=True)
    with scope_lock(scope_dir) as locked:
        if not locked:
            raise WikiLockError("无法获取知识库索引写锁（等待超时），请稍后重试")
        return _rebuild_index_unlocked(scope, root)


def ensure_index(scope: str, root: str | os.PathLike[str] | None = None, *, force: bool = False) -> bool:
    scope = lib.normalize_scope(scope)
    scope_dir = _scope_dir(scope, root)
    if not scope_dir.is_dir():
        return False
    if not force:
        meta = _index_meta(scope, root)
        if meta.get("source_stamp") == _source_stamp(scope_dir):
            return True
    try:
        with scope_lock(scope_dir, timeout=5.0) as locked:
            if not locked:
                return False
            if not force:
                meta = _index_meta(scope, root)
                if meta.get("source_stamp") == _source_stamp(scope_dir):
                    return True
            _rebuild_index_unlocked(scope, root)
            return True
    except Exception:
        return False


def _rows_with_content(scope: str, root: str | os.PathLike[str] | None = None) -> list[dict[str, Any]]:
    scope_dir = _scope_dir(scope, root)
    ok = ensure_index(scope, root)
    if ok:
        rows = _index_rows(scope, root)
        if rows or not _md_files(scope_dir):
            out: list[dict[str, Any]] = []
            for row in rows:
                page = {
                    "pageId": row["page_id"], "scope": row["scope"], "category": row["category"],
                    "slug": row["slug"], "title": row["title"],
                    "aliases": _loads(row.get("aliases_json"), []),
                    "tags": _loads(row.get("tags_json"), []),
                    "summary": row.get("summary") or "",
                    "source_type": row.get("source_type") or "manual",
                    "source_urls": _loads(row.get("source_urls_json"), []),
                    "contributors": _loads(row.get("contributors_json"), []),
                    "created_at": row.get("created_at") or "", "updated_at": row.get("updated_at") or "",
                    "migrated_from": row.get("migrated_from") or "",
                    "rel_path": row["rel_path"], "content": "", "content_hash": row.get("content_hash") or "",
                }
                fpath = scope_dir / row["rel_path"]
                if fpath.is_file():
                    try:
                        _meta, body = parse_page_text(fpath.read_text(encoding="utf-8", errors="replace"))
                        page["content"] = body
                    except Exception:  # noqa: BLE001
                        pass
                out.append(page)
            return out
    return scan_pages(scope, root)


# ---------------------------------------------------------------------------
# search / get / list
# ---------------------------------------------------------------------------

def _snippet(page: dict[str, Any], tokens: list[str], max_chars: int = 160) -> str:
    summary = str(page.get("summary") or "").strip()
    if summary:
        return summary[:max_chars]
    content = re.sub(r"\s+", " ", str(page.get("content") or "")).strip()
    low = content.lower()
    pos = -1
    for tok in tokens:
        idx = low.find(tok)
        if idx >= 0 and (pos < 0 or idx < pos):
            pos = idx
    if pos < 0:
        return content[:max_chars]
    start = max(0, pos - 40)
    return ("…" if start > 0 else "") + content[start:start + max_chars]


def _score_page(page: dict[str, Any], tokens: list[str], qn: str) -> int:
    title = _norm(page.get("title"))
    aliases = [_norm(a) for a in page.get("aliases") or [] if _norm(a)]
    tags = [_norm(t) for t in page.get("tags") or [] if _norm(t)]
    summary = _norm(page.get("summary"))
    content = _norm(page.get("content"))
    score = 0
    if qn and qn == title:
        score += 300
    elif qn and qn in title:
        score += 160
    for tok in tokens:
        if tok in title:
            score += 100
        if any(tok == a for a in aliases):
            score += 90
        elif any(tok in a for a in aliases):
            score += 60
        if any(tok == t for t in tags):
            score += 45
        elif any(tok in t for t in tags):
            score += 30
        if tok in summary:
            score += 25
        if tok in content:
            score += 8
    return score


def search_pages(
    query: str,
    root: str | os.PathLike[str] | None = None,
    *,
    mode: str | None = None,
    scope: str | None = None,
    category: str | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    qn = _norm(query)
    tokens = [t for t in re.split(r"\s+", qn) if t]
    if scope:
        scopes = [lib.normalize_scope(scope)]
    elif mode is not None and str(mode).strip():
        scopes = [lib.scope_for_mode(mode)]
    else:
        scopes = lib.discover_wiki_scopes(root)
    lim = max(1, min(int(limit or 5), 50))
    cat_filter = str(category or "").strip()
    matched: list[dict[str, Any]] = []
    for sc in scopes:
        for page in _rows_with_content(sc, root):
            if cat_filter and page.get("category") != cat_filter:
                continue
            score = _score_page(page, tokens, qn) if (qn or tokens) else 1
            if score <= 0:
                continue
            matched.append({
                "pageId": page["pageId"],
                "scope": page["scope"],
                "category": page["category"],
                "title": page["title"],
                "summary": str(page.get("summary") or "")[:240],
                "snippet": _snippet(page, tokens),
                "sourceType": page.get("source_type") or "manual",
                "sourceUrls": page.get("source_urls") or [],
                "updatedAt": page.get("updated_at") or "",
                "score": score,
            })
    matched.sort(key=lambda m: (-int(m["score"]), -len(str(m["updatedAt"])), str(m["title"])))
    return {"matches": matched[:lim], "total": len(matched), "queries": [query], "scopes": scopes}


def match_pages_for_text(
    text: str,
    root: str | os.PathLike[str] | None = None,
    *,
    mode: str | None = None,
    scopes: list[str] | None = None,
    limit: int = 3,
    max_summary: int = 280,
) -> list[dict[str, Any]]:
    """Find pages whose title/aliases/tags literally occur in ``text``."""
    hay = str(text or "").lower()
    if not hay.strip():
        return []
    if scopes is not None:
        targets = [lib.normalize_scope(s) for s in scopes]
    elif mode is not None and str(mode).strip():
        targets = [lib.scope_for_mode(mode)]
    else:
        targets = lib.discover_wiki_scopes(root)
    hits: list[tuple[int, str, dict[str, Any]]] = []
    for sc in targets:
        for page in _rows_with_content(sc, root):
            terms: list[str] = [str(page.get("title") or "")]
            terms.extend(str(a) for a in page.get("aliases") or [])
            terms.extend(str(t) for t in page.get("tags") or [])
            best = 0
            for term in terms:
                tn = term.strip().lower()
                if len(tn) >= 2 and tn in hay:
                    best = max(best, len(tn))
            if best <= 0:
                continue
            summary = str(page.get("summary") or "").strip() or _snippet(page, [], max_summary)
            hits.append((best, str(page.get("updated_at") or ""), {
                "pageId": page["pageId"],
                "scope": sc,
                "title": page["title"],
                "category": page["category"],
                "summary": summary[:max_summary],
                "sourceType": page.get("source_type") or "manual",
                "sourceUrls": page.get("source_urls") or [],
                "updatedAt": page.get("updated_at") or "",
                "matchedTermLength": best,
            }))
    hits.sort(key=lambda item: (-item[0], item[1], item[2]["title"]))
    return [h[2] for h in hits[: max(1, int(limit or 3))]]


def list_pages(
    root: str | os.PathLike[str] | None = None,
    *,
    mode: str | None = None,
    scope: str | None = None,
    category: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    if scope:
        scopes = [lib.normalize_scope(scope)]
    elif mode is not None and str(mode).strip():
        scopes = [lib.scope_for_mode(mode)]
    else:
        scopes = lib.discover_wiki_scopes(root)
    cat_filter = str(category or "").strip()
    rows: list[dict[str, Any]] = []
    for sc in scopes:
        for page in _rows_with_content(sc, root):
            if cat_filter and page.get("category") != cat_filter:
                continue
            rows.append({
                "pageId": page["pageId"],
                "scope": page["scope"],
                "category": page["category"],
                "title": page["title"],
                "summary": str(page.get("summary") or "")[:200],
                "sourceType": page.get("source_type") or "manual",
                "updatedAt": page.get("updated_at") or "",
            })
    rows.sort(key=lambda r: (-len(str(r["updatedAt"])), str(r["pageId"])))
    lim = max(1, min(int(limit or 50), 500))
    return {"pages": rows[:lim], "total": len(rows), "scopes": scopes}


def _resolve_page_path(scope: str, page_id: str, root: str | os.PathLike[str] | None = None) -> tuple[Path, str]:
    scope = lib.normalize_scope(scope)
    pid = str(page_id or "").strip().replace("\\", "/").strip("/")
    if not pid.startswith(scope + "/"):
        raise WikiError(f"pageId 不属于 scope {scope}：{page_id}")
    rel = pid[len(scope) + 1:]
    parts = rel.split("/")
    if not rel or any(p in ("", ".", "..") for p in parts) or "\x00" in rel:
        raise WikiError(f"非法 pageId：{page_id}")
    scope_dir = _scope_dir(scope, root)
    path = scope_dir.joinpath(*parts[:-1], parts[-1] + ".md")
    try:
        path.resolve().relative_to(scope_dir.resolve())
    except ValueError as exc:
        raise WikiError(f"pageId 越界：{page_id}") from exc
    return path, f"{scope}/{rel}"


def get_page(
    root: str | os.PathLike[str] | None = None,
    *,
    page_id: str | None = None,
    title: str | None = None,
    mode: str | None = None,
    scope: str | None = None,
) -> dict[str, Any] | None:
    if page_id:
        pid = str(page_id).strip().replace("\\", "/").strip("/")
        parts = pid.split("/")
        sc = "/".join(parts[:2]) if parts[0] == "project" else parts[0]
        try:
            sc = lib.normalize_scope(sc)
            path, norm_pid = _resolve_page_path(sc, pid, root)
        except Exception:
            return None
        if not path.is_file():
            return None
        page = _page_from_file(path, _scope_dir(sc, root), sc)
        page["pageId"] = norm_pid
        return page
    if scope:
        scopes = [lib.normalize_scope(scope)]
    elif mode is not None and str(mode).strip():
        scopes = [lib.scope_for_mode(mode)]
    else:
        scopes = lib.discover_wiki_scopes(root)
    target = _norm(title)
    if not target:
        return None
    for sc in scopes:
        pages = scan_pages(sc, root)
        for page in pages:
            if _norm(page["title"]) == target:
                return page
        for page in pages:
            if target in [_norm(a) for a in page.get("aliases") or []]:
                return page
    return None


# ---------------------------------------------------------------------------
# upsert / delete (Markdown source of truth + index rebuild)
# ---------------------------------------------------------------------------

def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, path)
    finally:
        try:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
        except OSError:
            pass


def upsert_page(
    root: str | os.PathLike[str] | None = None,
    *,
    title: str,
    content: str,
    scope: str | None = None,
    mode: str | None = None,
    category: str | None = None,
    summary: str | None = None,
    aliases: Any = None,
    tags: Any = None,
    source_urls: Any = None,
    source_url: str | None = None,
    page_id: str | None = None,
    replace: bool = False,
    source_type: str = "model",
    migrated_from: str | None = None,
    contributors: Any = None,
) -> dict[str, Any]:
    scope_resolved = None
    if scope:
        scope_resolved = lib.normalize_scope(scope)
    elif mode is not None and str(mode).strip():
        scope_resolved = lib.scope_for_mode(mode)
    elif page_id:
        parts = str(page_id).strip().replace("\\", "/").strip("/").split("/")
        if parts and parts[0] == "project" and len(parts) >= 2:
            scope_resolved = lib.normalize_scope("/".join(parts[:2]))
        elif parts:
            scope_resolved = lib.normalize_scope(parts[0])
    if not scope_resolved:
        raise WikiError("必须提供 scope 或 mode")
    scope = scope_resolved
    stype = normalize_source_type(source_type, "model")
    title = str(title or "").strip()
    content = str(content or "").replace("\r\n", "\n").strip()
    new_aliases = _json_list(aliases, split_commas=True)
    new_tags = _json_list(tags, split_commas=True)
    urls = _json_list(source_urls, split_commas=False)
    if source_url and str(source_url).strip():
        urls = _union(urls, [str(source_url).strip()])
    extra_contrib = _json_list(contributors, split_commas=True)
    scope_dir = _scope_dir(scope, root, create=True)
    with scope_lock(scope_dir) as locked:
        if not locked:
            raise WikiLockError("无法获取知识库写锁（等待超时），本次未写入，请稍后重试")
        existing: dict[str, Any] | None = None
        existing_path: Path | None = None
        if page_id:
            existing_path, norm_pid = _resolve_page_path(scope, page_id, root)
            if existing_path.is_file():
                existing = _page_from_file(existing_path, scope_dir, scope)
                existing["pageId"] = norm_pid
        else:
            if not title:
                raise WikiError("新建页面必须提供 title")
            pages = scan_pages(scope, root)
            target = _norm(title)
            for page in pages:
                if _norm(page["title"]) == target:
                    existing = page
                    break
            if existing is None:
                for page in pages:
                    if target in [_norm(a) for a in page.get("aliases") or []]:
                        existing = page
                        break
            if existing is not None:
                existing_path = Path(existing["path"])
            else:
                cat = lib.normalize_category(category, "项目笔记" if scope.startswith("project/") else DEFAULT_CATEGORY)
                slug = sanitize_slug(title)
                candidate = scope_dir / cat / f"{slug}.md"
                n = 2
                while candidate.exists():
                    candidate = scope_dir / cat / f"{slug}-{n}.md"
                    n += 1
                existing_path = candidate
        now = now_iso()
        if existing is not None and existing_path is not None:
            page = dict(existing)
            old_type = normalize_source_type(page.get("source_type"), "manual")
            contribs = _union(page.get("contributors") or [old_type], extra_contrib + [stype])
            if "manual" in contribs:
                final_type = "manual"
            else:
                final_type = stype if stype == "model" else old_type
            if content:
                if replace:
                    merged_content = content
                elif str(page.get("content") or "").strip():
                    merged_content = str(page["content"]).strip() + f"\n\n<!-- updated {now[:10]} -->\n\n" + content
                else:
                    merged_content = content
            else:
                merged_content = str(page.get("content") or "")
            if title and _norm(title) != _norm(page.get("title")) and title not in (page.get("aliases") or []):
                page["aliases"] = _union(page.get("aliases") or [], [title])
            page.update({
                "aliases": _union(page.get("aliases") or [], new_aliases),
                "tags": _union(page.get("tags") or [], new_tags),
                "summary": str(summary).strip() if summary is not None and str(summary).strip() else page.get("summary") or "",
                "source_type": final_type,
                "source_urls": _union(page.get("source_urls") or [], urls),
                "contributors": contribs,
                "updated_at": now,
                "content": merged_content,
                "migrated_from": page.get("migrated_from") or (migrated_from or ""),
            })
            action = "updated"
        else:
            if not title:
                raise WikiError("新建页面必须提供 title")
            if not content:
                raise WikiError("新建页面必须提供 content")
            if existing_path is None:
                raise WikiError("无法解析页面路径")
            rel = existing_path.relative_to(scope_dir).as_posix()
            rel_no_ext = rel[:-3]
            parts = rel_no_ext.split("/")
            cat = parts[0] if len(parts) >= 2 else lib.normalize_category(category, DEFAULT_CATEGORY)
            slug = parts[-1]
            page = {
                "pageId": f"{scope}/{rel_no_ext}",
                "scope": scope,
                "category": cat,
                "slug": slug,
                "title": title,
                "aliases": new_aliases,
                "tags": new_tags,
                "summary": str(summary or "").strip(),
                "source_type": stype,
                "source_urls": urls,
                "contributors": _union([stype], extra_contrib),
                "created_at": now,
                "updated_at": now,
                "migrated_from": str(migrated_from or ""),
                "content": content,
            }
            action = "created"
        _atomic_write(existing_path, render_page_text(page))
        rebuild = _rebuild_index_unlocked(scope, root)
        return {
            "ok": True,
            "action": action,
            "pageId": page["pageId"],
            "scope": scope,
            "category": page["category"],
            "title": page["title"],
            "path": str(existing_path),
            "sourceType": page["source_type"],
            "updatedAt": page["updated_at"],
            "indexed": True,
            "indexPages": rebuild["pages"],
        }


def delete_page(
    root: str | os.PathLike[str] | None = None,
    *,
    page_id: str | None = None,
    title: str | None = None,
    mode: str | None = None,
    scope: str | None = None,
) -> dict[str, Any]:
    page = get_page(root, page_id=page_id, title=title, mode=mode, scope=scope)
    if page is None:
        return {"ok": False, "error": "页面不存在", "pageId": page_id or title or ""}
    sc = page["scope"]
    scope_dir = _scope_dir(sc, root)
    with scope_lock(scope_dir) as locked:
        if not locked:
            raise WikiLockError("无法获取知识库写锁（等待超时），本次未删除")
        path = Path(page["path"])
        if path.is_file():
            path.unlink()
        parent = path.parent
        if parent != scope_dir and parent.is_dir():
            try:
                if not any(parent.iterdir()):
                    parent.rmdir()
            except OSError:
                pass
        rebuild = _rebuild_index_unlocked(sc, root)
        return {"ok": True, "action": "deleted", "pageId": page["pageId"], "path": str(path), "indexPages": rebuild["pages"]}


# ---------------------------------------------------------------------------
# stats / project notes / verification
# ---------------------------------------------------------------------------

def page_stats(root: str | os.PathLike[str] | None = None, *, scope: str | None = None) -> dict[str, Any]:
    scopes = [lib.normalize_scope(scope)] if scope else lib.discover_wiki_scopes(root)
    per: dict[str, dict[str, int]] = {}
    total_pages = 0
    total_chars = 0
    for sc in scopes:
        pages = scan_pages(sc, root)
        chars = sum(len(p.get("content") or "") for p in pages)
        per[sc] = {"pages": len(pages), "chars": chars}
        total_pages += len(pages)
        total_chars += chars
    return {"pages": total_pages, "chars": total_chars, "scopes": per}


def project_notes(
    root: str | os.PathLike[str] | None = None,
    *,
    scope: str = DEFAULT_PROJECT_SCOPE,
    max_chars: int = 2200,
) -> dict[str, Any]:
    pages = scan_pages(scope, root)
    pages.sort(key=lambda p: p["pageId"])
    chunks: list[str] = []
    used = 0
    truncated = False
    for page in pages:
        text = f"### {page['title']}\n\n{str(page.get('content') or '').strip()}"
        if used + len(text) > max_chars:
            remain = max(0, max_chars - used)
            if remain > 0:
                chunks.append(text[:remain].rstrip())
            truncated = True
            break
        chunks.append(text)
        used += len(text) + 2
    return {
        "scope": scope,
        "pages": len(pages),
        "chars": sum(len(p.get("content") or "") for p in pages),
        "text": "\n\n".join(chunks),
        "truncated": truncated,
    }


def first_page_line(root: str | os.PathLike[str] | None = None, *, scope: str = DEFAULT_PROJECT_SCOPE) -> str:
    pages = scan_pages(scope, root)
    pages.sort(key=lambda p: p["pageId"])
    for page in pages:
        for line in str(page.get("content") or "").splitlines():
            if line.strip():
                return line.strip()
    return ""


def verify_scope_index(scope: str, root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    scope = lib.normalize_scope(scope)
    scope_dir = _scope_dir(scope, root)
    errors: list[str] = []
    pages = scan_pages(scope, root)
    expected = {p["pageId"]: p["content_hash"] for p in pages}
    index_path = lib.wiki_index_path(scope, root)
    if not index_path.is_file():
        errors.append("索引缺失 wiki.sqlite")
        return {"scope": scope, "ok": False, "pages": len(pages), "errors": errors}
    meta = _index_meta(scope, root)
    if meta.get("source_stamp") != _source_stamp(scope_dir):
        errors.append("索引已过期（source_stamp 不一致）")
    rows = _index_rows(scope, root)
    got = {r["page_id"]: r.get("content_hash") or "" for r in rows}
    if set(got) != set(expected):
        errors.append(f"索引页集合与 Markdown 不一致：index={len(got)} md={len(expected)}")
    for pid, h in expected.items():
        if pid in got and got[pid] != h:
            errors.append(f"页面内容哈希不一致：{pid}")
    return {"scope": scope, "ok": not errors, "pages": len(pages), "errors": errors}
