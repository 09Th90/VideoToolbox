#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Dual-library management script (calibration library + knowledge wiki).

Lives inside the library folder::

    kb/
      calib/<scope>/calib.sqlite
      wiki/<scope>/<category>/<title>.md + wiki.sqlite
      manage.py

Run from anywhere::

    python kb/manage.py stats
    python kb/manage.py verify
    python kb/manage.py reindex
    python kb/manage.py wiki-upsert --scope wuthering-waves --title 守岸人 --content "..."
    python kb/manage.py wiki-search --query 守岸人
    python kb/manage.py migrate --from-legacy
    python kb/manage.py restore --from data/test-artifacts/pre-kb-split --yes

Stdlib only; imports shared modules from ``tools/python``.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

_REPO = Path(__file__).resolve().parents[1]
_TOOLS_PY = _REPO / "tools" / "python"
if str(_TOOLS_PY) not in sys.path:
    sys.path.insert(0, str(_TOOLS_PY))

import calib_kb_sqlite as kb_sqlite  # noqa: E402
import calib_library as lib  # noqa: E402
import calib_sidecar_store as sstore  # noqa: E402
import calib_wiki as wiki  # noqa: E402


def _root(args: argparse.Namespace) -> Path | None:
    raw = str(getattr(args, "root", "") or "").strip()
    return Path(raw).resolve() if raw else None


def _out(data: Any, as_json: bool = True) -> None:
    if as_json:
        print(json.dumps(data, ensure_ascii=False, indent=2))
    else:
        print(data)


def _aggregate_calib(root: Path | None) -> dict[str, Any]:
    dbs = lib.discover_calib_dbs(root)
    merged: dict[str, dict[str, Any]] = {}
    per_scope: list[dict[str, Any]] = []
    total_bytes = 0
    by_status: dict[str, int] = {}
    duplicates = 0
    for db_path in dbs:
        scope = lib.scope_of_calib_db(db_path, root)
        records = kb_sqlite.export_candidates(db_path)
        for k, rec in records.items():
            if k in merged:
                duplicates += 1
            merged[k] = rec
        st = kb_sqlite.get_stats(db_path)
        total_bytes += int(st.get("dbBytes") or 0)
        per_scope.append({
            "scope": scope,
            "name": lib.display_name(scope),
            "db": str(db_path),
            "candidates": int(st.get("candidates") or 0),
            "confirmed": int(st.get("confirmed") or 0),
            "fingerprint": st.get("fingerprint") or "",
            "dbBytes": int(st.get("dbBytes") or 0),
        })
    for rec in merged.values():
        status = str(rec.get("status") or "candidate")
        by_status[status] = by_status.get(status, 0) + 1
    return {
        "exists": bool(dbs),
        "dbs": [str(p) for p in dbs],
        "scopes": per_scope,
        "candidates": len(merged),
        "confirmed": by_status.get("confirmed", 0),
        "byStatus": by_status,
        "fingerprint": kb_sqlite.compute_fingerprint(merged),
        "dbBytes": total_bytes,
        "duplicatesAcrossScopes": duplicates,
    }


def _stats_payload(root: Path | None) -> dict[str, Any]:
    calib = _aggregate_calib(root)
    wiki_stats = wiki.page_stats(root)
    return {
        "libraryRoot": str(lib.library_root(root)),
        "calib": calib,
        "wiki": wiki_stats,
        "sidecars": sstore.stats(root),
        "scopes": lib.all_scopes(root),
    }


# ---------------------------------------------------------------------------
# commands
# ---------------------------------------------------------------------------

def cmd_init(args: argparse.Namespace) -> int:
    root = _root(args)
    lib.calib_root(root).mkdir(parents=True, exist_ok=True)
    lib.wiki_root(root).mkdir(parents=True, exist_ok=True)
    _out({"ok": True, "libraryRoot": str(lib.library_root(root))})
    return 0


def cmd_scopes(args: argparse.Namespace) -> int:
    root = _root(args)
    table = [{"modePrefix": k, "scope": s, "name": n} for k, s, n in lib.mode_scope_table()]
    _out({"scopes": lib.all_scopes(root), "modeTable": table})
    return 0


def cmd_stats(args: argparse.Namespace) -> int:
    root = _root(args)
    payload = _stats_payload(root)
    if args.json:
        _out(payload)
    else:
        c = payload["calib"]
        w = payload["wiki"]
        print(f"library={payload['libraryRoot']}")
        print(f"calib: candidates={c['candidates']} confirmed={c['confirmed']} fingerprint={c['fingerprint']} dbs={len(c['dbs'])}")
        for row in c["scopes"]:
            print(f"  - {row['scope']}（{row['name']}）: {row['candidates']} / confirmed {row['confirmed']} ({row['db']})")
        print(f"wiki: pages={w['pages']} chars={w['chars']}")
        for sc, info in w["scopes"].items():
            print(f"  - {sc}: {info['pages']} 篇 / {info['chars']} 字")
        s = payload.get("sidecars") or {}
        if s.get("fileCount"):
            print(f"sidecars: files={s['fileCount']} rows={s['rowCount']} dbs={len(s['scopes'])}")
            for row in s["scopes"]:
                print(f"  - {row['scope']}（{row['name']}）: {row['files']} 份 / {row['rows']} 行")
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    root = _root(args)
    errors: list[str] = []
    checks: list[str] = []
    base = lib.repo_root(root)
    root_json = lib.root_json_path(root)
    if not root_json.is_file():
        errors.append("根 subtitle_learned_kb.json 不存在")
        data: dict[str, Any] = {}
    else:
        try:
            data = json.loads(root_json.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            errors.append(f"根 JSON 无法解析：{exc}")
            data = {}
    storage = data.get("storage") if isinstance(data.get("storage"), dict) else {}
    if "memory" in data:
        errors.append("根 JSON 仍含 memory 分区（应已取消并迁入知识库项目页）")
    else:
        checks.append("根 JSON 无 memory 分区")
    if data.get("candidates") != {}:
        errors.append("根 JSON candidates 应为 {}")
    else:
        checks.append("根 JSON candidates == {}")
    if storage.get("candidatesBackend") != "sqlite":
        errors.append("storage.candidatesBackend 应为 sqlite")
    if storage.get("libraryRoot") != "kb":
        errors.append("storage.libraryRoot 应为 kb")
    if storage.get("wikiRoot") != "kb/wiki":
        errors.append("storage.wikiRoot 应为 kb/wiki")
    if not Path(str(storage.get("candidatesDb") or "")).name == "calib.sqlite":
        errors.append("storage.candidatesDb 应指向 kb/calib/<scope>/calib.sqlite")
    if not (lib.library_root(root) / "manage.py").is_file():
        errors.append("kb/manage.py 不存在")
    else:
        checks.append("kb/manage.py 存在")
    # 校准库
    dbs = lib.discover_calib_dbs(root)
    if not dbs:
        errors.append("kb/calib 下没有 calib.sqlite")
    for db_path in dbs:
        scope = lib.scope_of_calib_db(db_path, root)
        try:
            conn = kb_sqlite.connect(db_path, readonly=True)
            try:
                integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
                if str(integrity).lower() != "ok":
                    errors.append(f"{scope} integrity_check={integrity}")
                count_row = conn.execute("SELECT COUNT(*) AS n FROM candidates").fetchone()
                conf_row = conn.execute("SELECT COUNT(*) AS n FROM candidates WHERE status='confirmed'").fetchone()
                checks.append(f"{scope} calib.sqlite: {int(count_row['n'])} 条 / confirmed {int(conf_row['n'])}")
            finally:
                conn.close()
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{scope} calib.sqlite 读取失败：{exc}")
    # 侧车归档库
    sst = sstore.stats(root)
    errors.extend(sstore.verify_errors(root))
    if sst["fileCount"]:
        checks.append(f"侧车归档库: {len(sst['scopes'])} 个 SQLite / {sst['fileCount']} 份侧车 / {sst['rowCount']} 行")
    # 知识库
    for sc in lib.discover_wiki_scopes(root):
        res = wiki.verify_scope_index(sc, root)
        if not res["ok"]:
            errors.extend(f"{sc}: {e}" for e in res["errors"])
        else:
            checks.append(f"{sc} wiki.sqlite 索引与 Markdown 一致（{res['pages']} 篇）")
    proj = wiki.project_notes(root)
    if proj["pages"] <= 0:
        errors.append("项目笔记页缺失（project/hermes-calib 至少 1 页）")
    result = {"ok": not errors, "errors": errors, "checks": checks, "calibDbs": len(dbs), "wikiScopes": len(lib.discover_wiki_scopes(root))}
    if args.json:
        _out(result)
    else:
        for line in checks:
            print("OK  " + line)
        for line in errors:
            print("ERR " + line)
        print("VERIFY " + ("OK" if result["ok"] else "FAILED"))
    return 0 if result["ok"] else 1


def cmd_reindex(args: argparse.Namespace) -> int:
    root = _root(args)
    scopes = [args.scope] if args.scope else lib.discover_wiki_scopes(root)
    out = []
    for sc in scopes:
        out.append(wiki.rebuild_index(sc, root))
    _out({"ok": True, "reindexed": out})
    return 0


def _hash_tree(base: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for p in sorted(base.rglob("*")):
        if p.is_file() and p.suffix not in (".wal", ".shm"):
            out[p.relative_to(base).as_posix()] = kb_sqlite.hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def cmd_backup(args: argparse.Namespace) -> int:
    root = _root(args)
    base = lib.repo_root(root)
    if not args.out:
        raise SystemExit("backup 需要 --out DIR")
    dest = Path(args.out).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    root_json = lib.root_json_path(root)
    if root_json.is_file():
        shutil.copy2(root_json, dest / "subtitle_learned_kb.json")
    manifest = base / "tools" / "library-manifest.json"
    if manifest.is_file():
        shutil.copy2(manifest, dest / "library-manifest.json")
    kb_dir = lib.library_root(root)
    if kb_dir.is_dir():
        target = dest / "kb"
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(kb_dir, target, ignore=shutil.ignore_patterns("*.sqlite-wal", "*.sqlite-shm"))
    hashes = {
        "subtitle_learned_kb.json": kb_sqlite.hashlib.sha256((dest / "subtitle_learned_kb.json").read_bytes()).hexdigest() if (dest / "subtitle_learned_kb.json").is_file() else "",
        "library-manifest.json": kb_sqlite.hashlib.sha256((dest / "library-manifest.json").read_bytes()).hexdigest() if (dest / "library-manifest.json").is_file() else "",
        "kb": _hash_tree(dest / "kb") if (dest / "kb").is_dir() else {},
    }
    (dest / "dual-backup-manifest.json").write_text(
        json.dumps({"format": "dual-library-v1", "createdAt": kb_sqlite.now_iso(), "sha256": hashes}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    _out({"ok": True, "format": "dual-library-v1", "out": str(dest)})
    return 0


def cmd_restore(args: argparse.Namespace) -> int:
    root = _root(args)
    base = lib.repo_root(root)
    if not args.from_dir:
        raise SystemExit("restore 需要 --from DIR")
    src = Path(args.from_dir).resolve()
    if not args.yes:
        print("restore 会用备份覆盖 kb/、根 subtitle_learned_kb.json 与 tools/library-manifest.json（或恢复 pre-kb-split 旧单库）；确认请加 --yes")
        return 2
    # New dual-library backup format (mutually inverse with cmd_backup above).
    if (src / "kb").is_dir():
        meta_p = src / "dual-backup-manifest.json"
        if meta_p.is_file():
            meta = json.loads(meta_p.read_text(encoding="utf-8"))
            exp_hashes = (meta.get("sha256") or {}).get("kb") or {}
            cur_hashes = _hash_tree(src / "kb")
            for rel, h in exp_hashes.items():
                if cur_hashes.get(rel) != h:
                    raise SystemExit(f"备份完整性校验失败：kb/{rel} sha256 不符")
        kb_dir = lib.library_root(root)
        kb_dir.parent.mkdir(parents=True, exist_ok=True)
        staging = kb_dir.parent / f".kb-restore-{os.getpid()}"
        old_dir = kb_dir.parent / f".kb-old-{os.getpid()}"
        if staging.exists():
            shutil.rmtree(staging)
        shutil.copytree(src / "kb", staging, ignore=shutil.ignore_patterns("*.sqlite-wal", "*.sqlite-shm"))
        if kb_dir.exists():
            if old_dir.exists():
                shutil.rmtree(old_dir)
            os.replace(str(kb_dir), str(old_dir))
        os.replace(str(staging), str(kb_dir))
        if old_dir.exists():
            shutil.rmtree(old_dir, ignore_errors=True)
        if (src / "subtitle_learned_kb.json").is_file():
            shutil.copy2(src / "subtitle_learned_kb.json", lib.root_json_path(root))
        if (src / "library-manifest.json").is_file():
            m_dst = base / "tools" / "library-manifest.json"
            m_dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src / "library-manifest.json", m_dst)
        _out({"ok": True, "format": "dual-library-v1", "restoredFrom": str(src), "kb": str(kb_dir)})
        return 0

    # Legacy pre-kb-split backup format
    kb_json = src / "subtitle_learned_kb.json"
    kb_db = src / "calib_kb.sqlite"
    manifest = src / "library-manifest.json"
    if not kb_json.is_file() or not kb_db.is_file():
        raise SystemExit(f"备份目录缺少 kb/ 或 subtitle_learned_kb.json + calib_kb.sqlite：{src}")
    shutil.copy2(kb_json, lib.root_json_path(root))
    data_dir = base / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    for name in ("calib_kb.sqlite", "calib_kb.sqlite-wal", "calib_kb.sqlite-shm"):
        s = src / name
        d = data_dir / name
        if s.is_file():
            shutil.copy2(s, d)
        elif d.exists():
            d.unlink()
    if manifest.is_file():
        (base / "tools").mkdir(parents=True, exist_ok=True)
        shutil.copy2(manifest, base / "tools" / "library-manifest.json")
    kb_dir = lib.library_root(root)
    if kb_dir.exists():
        shutil.rmtree(kb_dir)
    _out({"ok": True, "format": "legacy-pre-split", "restoredFrom": str(src)})
    return 0


def cmd_migrate(args: argparse.Namespace) -> int:
    root = _root(args) or lib.repo_root(None)
    base = lib.repo_root(root)
    pre = base / "data" / "test-artifacts" / "pre-kb-split"
    pre.mkdir(parents=True, exist_ok=True)
    root_json_path = lib.root_json_path(root)
    old_root_text = root_json_path.read_text(encoding="utf-8")
    root_data = json.loads(old_root_text)
    old_db = base / "data" / "calib_kb.sqlite"
    if not old_db.is_file():
        raise SystemExit(f"旧库不存在：{old_db}")
    # 1) 备份（不覆盖已有备份）
    for name, src in (("subtitle_learned_kb.json", root_json_path), ("calib_kb.sqlite", old_db),
                      ("calib_kb.sqlite-wal", Path(str(old_db) + "-wal")), ("calib_kb.sqlite-shm", Path(str(old_db) + "-shm")),
                      ("library-manifest.json", base / "tools" / "library-manifest.json")):
        dst = pre / name
        if src.is_file() and not dst.exists():
            shutil.copy2(src, dst)
    kb_dir = lib.library_root(root)
    if (kb_dir / "calib").exists() and any((kb_dir / "calib").rglob("calib.sqlite")) and not args.force:
        raise SystemExit(f"目标库已存在：{kb_dir}/calib，若确认重迁请加 --force")
    # 2) 读旧数据
    old_records = kb_sqlite.export_candidates(old_db)
    old_fp = kb_sqlite.compute_fingerprint(old_records)
    old_confirmed = sum(1 for r in old_records.values() if str(r.get("status") or "") == "confirmed")
    old_stats = kb_sqlite.get_stats(old_db)
    groups: dict[str, dict[str, dict[str, Any]]] = {}
    for key, rec in old_records.items():
        scope = lib.scope_for_mode(rec.get("mode") or "bi")
        groups.setdefault(scope, {})[key] = rec
    # 3) 按 scope 建库导入
    imported: dict[str, dict[str, Any]] = {}
    per_scope: list[dict[str, Any]] = []
    for scope, records in sorted(groups.items()):
        db_path = lib.calib_db_for_scope(scope, root)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        if args.force and db_path.exists():
            for suffix in ("", "-wal", "-shm"):
                p = Path(str(db_path) + suffix)
                if p.exists():
                    p.unlink()
        conn = kb_sqlite.connect(db_path, timeout=5.0)
        try:
            kb_sqlite.init_schema(conn)
            conn.execute("BEGIN IMMEDIATE")
            for key, rec in records.items():
                kb_sqlite.upsert_candidate(conn, key, rec)
            kb_sqlite.refresh_meta(conn)
            conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('scope', ?)", (scope,))
            conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('scope_name', ?)", (lib.display_name(scope),))
            conn.commit()
            integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
            cnt = int(conn.execute("SELECT COUNT(*) AS n FROM candidates").fetchone()["n"])
            conf = int(conn.execute("SELECT COUNT(*) AS n FROM candidates WHERE status='confirmed'").fetchone()["n"])
        finally:
            conn.close()
        if str(integrity).lower() != "ok":
            raise SystemExit(f"{scope} integrity_check={integrity}")
        if cnt != len(records):
            raise SystemExit(f"{scope} 行数不一致：{cnt} != {len(records)}")
        scope_records = kb_sqlite.export_candidates(db_path)
        imported.update(scope_records)
        per_scope.append({"scope": scope, "name": lib.display_name(scope), "db": str(db_path), "candidates": cnt, "confirmed": conf,
                          "fingerprint": kb_sqlite.compute_fingerprint(scope_records), "dbBytes": db_path.stat().st_size})
    # 4) 深等校验
    if imported != old_records:
        raise SystemExit("迁移后合并导出与旧库不深等，已中止（备份保留）")
    new_fp = kb_sqlite.compute_fingerprint(imported)
    new_confirmed = sum(1 for r in imported.values() if str(r.get("status") or "") == "confirmed")
    if new_fp != old_fp or new_confirmed != old_confirmed:
        raise SystemExit(f"迁移后指纹/confirmed 不一致：{new_fp} / {new_confirmed} vs {old_fp} / {old_confirmed}")
    # 5) memory -> 项目 wiki 页
    memory = root_data.get("memory") if isinstance(root_data.get("memory"), dict) else {}
    entries = memory.get("entries") if isinstance(memory.get("entries"), dict) else {}
    env_notes = [str(x) for x in entries.get("env") or [] if isinstance(x, str) and str(x).strip()]
    user_notes = [str(x) for x in entries.get("user") or [] if isinstance(x, str) and str(x).strip()]
    wiki_pages_created: list[dict[str, Any]] = []
    if env_notes:
        body_lines = [""]
        for i, note in enumerate(env_notes, 1):
            lines = note.strip().splitlines()
            body_lines.append(f"{i}. {lines[0]}")
            for extra in lines[1:]:
                body_lines.append(f"   {extra}")
        body = "\n".join(body_lines).strip() + "\n"
        res = wiki.upsert_page(
            root, title="环境与工具笔记", content=body, scope=wiki.DEFAULT_PROJECT_SCOPE,
            category="项目笔记", summary="hermes-calib 项目的环境约定、工具怪癖与作业流水线说明（由原 memory.entries.env 迁入）",
            aliases=[], tags=["项目笔记", "环境"], source_type="manual",
            migrated_from="subtitle_learned_kb.json#memory.entries.env", replace=True,
        )
        wiki_pages_created.append(res)
    if user_notes:
        body = "\n".join(f"- {n.strip()}" for n in user_notes) + "\n"
        res = wiki.upsert_page(
            root, title="用户画像", content=body, scope=wiki.DEFAULT_PROJECT_SCOPE,
            category="项目笔记", summary="用户画像与长期偏好（由原 memory.entries.user 迁入）",
            aliases=[], tags=["项目笔记", "用户"], source_type="manual",
            migrated_from="subtitle_learned_kb.json#memory.entries.user", replace=True,
        )
        wiki_pages_created.append(res)
    # 6) 重写根 JSON（无 memory；storage 指向 kb）
    default_rel = f"kb/calib/{lib.scope_for_mode('bi')}/calib.sqlite"
    new_data = {k: v for k, v in root_data.items() if k != "memory"}
    new_data["storage"] = {
        "candidatesBackend": "sqlite",
        "libraryRoot": "kb",
        "calibRoot": "kb/calib",
        "candidatesDb": default_rel,
        "wikiRoot": "kb/wiki",
        "schemaVersion": 1,
    }
    tp = new_data.get("training_policy")
    if isinstance(tp, dict):
        tp["source"] = default_rel
    ordered = {}
    for key in ("version", "storage", "candidates", "training_version", "trained_at", "training_policy"):
        if key in new_data:
            ordered[key] = new_data[key]
    for key, val in new_data.items():
        if key not in ordered:
            ordered[key] = val
    root_json_path.write_text(json.dumps(ordered, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    # 7) 归档旧库（移出运行目录）
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(old_db) + suffix)
        if p.exists():
            p.unlink()
    # 8) 报告
    report_path = base / "data" / "test-artifacts" / "kb-split-report.md"
    old_sha = kb_sqlite.hashlib.sha256((pre / "subtitle_learned_kb.json").read_bytes()).hexdigest() if (pre / "subtitle_learned_kb.json").is_file() else ""
    db_sha = kb_sqlite.hashlib.sha256((pre / "calib_kb.sqlite").read_bytes()).hexdigest() if (pre / "calib_kb.sqlite").is_file() else ""
    lines = [
        "# 双库拆分迁移报告：校准库 + 知识库（小 wiki）",
        "",
        f"- 迁移时间：{kb_sqlite.now_iso()}",
        f"- 库根：`{kb_dir}`（`calib/`、`wiki/`、`manage.py`）",
        f"- 校准库：每 scope 一个 SQLite（WAL）；当前 {len(per_scope)} 个 scope 库，合并 {len(imported)} 条 / confirmed {new_confirmed}",
        f"- 合并指纹：`{new_fp}`（迁移前 `{old_fp}`，一致：{new_fp == old_fp}）",
        f"- 旧根 JSON 备份：`data/test-artifacts/pre-kb-split/subtitle_learned_kb.json`（sha256 `{old_sha}`）",
        f"- 旧 SQLite 备份：`data/test-artifacts/pre-kb-split/calib_kb.sqlite`（sha256 `{db_sha}`）",
        f"- 根 JSON 已去除 `memory` 分区与旧 storage 指针，当前 {root_json_path.stat().st_size} bytes；`candidates: {{}}` 保留兼容",
        "",
        "## 1. 校准库拆分",
        "",
        "| scope | 名称 | 库文件 | 条数 | confirmed | 指纹 | 大小 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for row in per_scope:
        lines.append(f"| `{row['scope']}` | {row['name']} | `{Path(row['db']).relative_to(base).as_posix()}` | {row['candidates']} | {row['confirmed']} | `{row['fingerprint']}` | {row['dbBytes']} |")
    lines += [
        "",
        f"- 旧库（{old_stats.get('candidates')} 条 / confirmed {old_stats.get('confirmed')}，指纹 `{old_fp}`）按 mode→scope 拆分；合并导出与旧库逐对象深等：通过",
        f"- 迁移前模式分布：{json.dumps({k: sum(1 for r in old_records.values() if (r.get('mode') or '') == k) for k in sorted({str(r.get('mode') or '') for r in old_records.values()})}, ensure_ascii=False)}",
        "- 每个 scope 库：`PRAGMA integrity_check=ok`、`meta` 刷新（scope/scope_name/candidate_count/confirmed_count/candidates_fingerprint）",
        "- 旧运行库 `data/calib_kb.sqlite` 已移出（备份保留在 pre-kb-split/）",
        "",
        "## 2. 知识库与记忆迁移",
        "",
        "- 目录：`kb/wiki/<scope>/<分类>/<标题>.md`（Markdown 源文件）+ `kb/wiki/<scope>/wiki.sqlite`（派生搜索索引）",
        f"- 项目页迁移：原 `memory.entries.env` {len(env_notes)} 条 → `kb/wiki/project/hermes-calib/项目笔记/环境与工具笔记.md`；`memory.entries.user` {len(user_notes)} 条" + ("（空，未建页）" if not user_notes else " → `用户画像.md`）"),
    ]
    for item in wiki_pages_created:
        lines.append(f"  - `{item['pageId']}`（{item['action']}，sourceType={item['sourceType']}，indexPages={item['indexPages']}）")
    lines += [
        "",
        "## 3. 迁移后根 JSON（无 memory）",
        "",
        "```json",
        json.dumps(ordered, ensure_ascii=False, indent=1),
        "```",
        "",
        "## 4. 回退",
        "",
        "```powershell",
        "python kb\\manage.py restore --from data\\test-artifacts\\pre-kb-split --yes",
        "```",
        "",
        "- 恢复根 `subtitle_learned_kb.json`、`data/calib_kb.sqlite`（含 wal/shm）、`tools/library-manifest.json`，删除 `kb/`；代码用 `data/test-artifacts/kb-split-code-backup/` 覆盖回。",
        "",
    ]
    report_path.write_text("\n".join(lines), encoding="utf-8")
    _out({
        "ok": True, "libraryRoot": str(kb_dir), "oldCandidates": len(old_records), "oldConfirmed": old_confirmed,
        "oldFingerprint": old_fp, "newCandidates": len(imported), "newConfirmed": new_confirmed, "newFingerprint": new_fp,
        "scopes": per_scope, "wikiPages": wiki_pages_created, "rootJsonBytes": root_json_path.stat().st_size,
        "report": str(report_path),
    })
    return 0


# ---------------------------------------------------------------------------
# wiki commands
# ---------------------------------------------------------------------------

def cmd_wiki_list(args: argparse.Namespace) -> int:
    _out(wiki.list_pages(_root(args), mode=args.mode or None, scope=args.scope or None, category=args.category or None, limit=args.limit))
    return 0


def cmd_wiki_search(args: argparse.Namespace) -> int:
    _out(wiki.search_pages(args.query, _root(args), mode=args.mode or None, scope=args.scope or None, category=args.category or None, limit=args.limit))
    return 0


def cmd_wiki_get(args: argparse.Namespace) -> int:
    page = wiki.get_page(_root(args), page_id=args.page_id or None, title=args.title or None, mode=args.mode or None, scope=args.scope or None)
    if page is None:
        _out({"ok": False, "error": "页面不存在"})
        return 1
    _out({"ok": True, **page})
    return 0


def cmd_wiki_upsert(args: argparse.Namespace) -> int:
    content = args.content or ""
    if args.content_file:
        content = Path(args.content_file).read_text(encoding="utf-8")
    res = wiki.upsert_page(
        _root(args), title=args.title, content=content, scope=args.scope or None, mode=args.mode or None,
        category=args.category or None, summary=args.summary, aliases=args.aliases, tags=args.tags,
        source_url=args.source_url, source_urls=args.source_urls, page_id=args.page_id or None,
        replace=bool(args.replace), source_type="manual",
    )
    _out(res)
    return 0


def cmd_wiki_delete(args: argparse.Namespace) -> int:
    res = wiki.delete_page(_root(args), page_id=args.page_id or None, title=args.title or None, mode=args.mode or None, scope=args.scope or None)
    _out(res)
    return 0 if res.get("ok") else 1


def cmd_wiki_import(args: argparse.Namespace) -> int:
    root = _root(args)
    src = Path(args.dir).resolve()
    if not src.is_dir():
        raise SystemExit(f"目录不存在：{src}")
    imported = []
    for path in sorted(src.rglob("*.md")):
        text = path.read_text(encoding="utf-8", errors="replace")
        meta, body = wiki.parse_page_text(text)
        rel = path.relative_to(src).as_posix()
        parts = rel.split("/")
        scope = args.scope or str(meta.get("scope") or "").strip()
        if not scope:
            if parts and parts[0] == "project" and len(parts) >= 3:
                scope = "project/" + parts[1]
                parts = parts[2:]
            elif parts:
                scope = parts[0]
                parts = parts[1:]
        if not scope:
            imported.append({"path": str(path), "ok": False, "error": "无法确定 scope"})
            continue
        category = str(meta.get("category") or "").strip() or (parts[0] if len(parts) >= 2 else "其他")
        title = str(meta.get("title") or path.stem).strip()
        try:
            res = wiki.upsert_page(
                root, title=title, content=body, scope=scope, category=category,
                summary=str(meta.get("summary") or ""), aliases=meta.get("aliases"), tags=meta.get("tags"),
                source_urls=meta.get("source_urls"), source_type=wiki.normalize_source_type(meta.get("source_type"), "manual"),
                replace=True,
            )
            imported.append(res)
        except Exception as exc:  # noqa: BLE001
            imported.append({"path": str(path), "ok": False, "error": str(exc)})
    _out({"ok": all(x.get("ok", True) for x in imported), "imported": imported})
    return 0


def cmd_wiki_export(args: argparse.Namespace) -> int:
    root = _root(args)
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    count = 0
    for sc in lib.discover_wiki_scopes(root):
        scope_dir = lib.wiki_scope_dir(sc, root)
        for path in sorted(scope_dir.rglob("*.md")):
            rel = path.relative_to(lib.wiki_root(root))
            dst = out_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, dst)
            count += 1
    _out({"ok": True, "exported": count, "out": str(out_dir)})
    return 0


def cmd_sidecars(args: argparse.Namespace) -> int:
    root = _root(args)
    files = sstore.list_sidecar_files(scope=args.scope or None, limit=args.limit, root=root)
    _out({"stats": sstore.stats(root), "files": files})
    return 0


def cmd_sidecar_search(args: argparse.Namespace) -> int:
    root = _root(args)
    cues: list[int] = []
    for part in str(args.cues or "").replace("，", ",").split(","):
        p = part.strip()
        if p.lstrip("-").isdigit():
            cues.append(int(p))
    rows = sstore.search_sidecars(
        args.query or "", scope=args.scope or None, file=args.file or None,
        cue_indexes=cues or None, limit=args.limit, root=root,
    )
    _out({"count": len(rows), "matches": rows})
    return 0


def cmd_calib_export(args: argparse.Namespace) -> int:
    root = _root(args)
    records: dict[str, dict[str, Any]] = {}
    dbs = lib.discover_calib_dbs(root)
    if args.scope:
        db = lib.calib_db_for_scope(args.scope, root)
        dbs = [db] if db.is_file() else []
    for db in dbs:
        records.update(kb_sqlite.export_candidates(db))
    text = json.dumps({"version": 1, "candidates": records}, ensure_ascii=False, indent=1)
    if args.out and args.out != "-":
        Path(args.out).write_text(text, encoding="utf-8")
        _out({"ok": True, "exported": len(records), "out": args.out})
    else:
        print(text)
    return 0


def _add_root(p: argparse.ArgumentParser) -> None:
    p.add_argument("--root", default="", help="仓库根（默认自动取 manage.py 所在库的上一级）")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="校准库 + 知识库管理脚本")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init", help="创建 kb/calib 与 kb/wiki 目录"); _add_root(p); p.set_defaults(func=cmd_init)
    p = sub.add_parser("scopes", help="列出 scope 与 mode 映射"); _add_root(p); p.set_defaults(func=cmd_scopes)
    p = sub.add_parser("stats", help="双库统计"); _add_root(p); p.add_argument("--json", action="store_true"); p.set_defaults(func=cmd_stats)
    p = sub.add_parser("verify", help="校验双库与根 JSON"); _add_root(p); p.add_argument("--json", action="store_true"); p.set_defaults(func=cmd_verify)
    p = sub.add_parser("reindex", help="重建知识库索引"); _add_root(p); p.add_argument("--scope", default=""); p.set_defaults(func=cmd_reindex)
    p = sub.add_parser("backup", help="备份根 JSON + kb/ + manifest"); _add_root(p); p.add_argument("--out", required=True); p.set_defaults(func=cmd_backup)
    p = sub.add_parser("restore", help="从备份恢复双库 kb/（或 pre-kb-split 旧单库）"); _add_root(p); p.add_argument("--from", dest="from_dir", required=True); p.add_argument("--yes", action="store_true"); p.set_defaults(func=cmd_restore)
    p = sub.add_parser("sidecars", help="侧车归档库统计与文件列表"); _add_root(p); p.add_argument("--scope", default=""); p.add_argument("--limit", type=int, default=100); p.set_defaults(func=cmd_sidecars)
    p = sub.add_parser("sidecar-search", help="查询侧车整行终稿参考"); _add_root(p); p.add_argument("--query", default=""); p.add_argument("--scope", default=""); p.add_argument("--file", default=""); p.add_argument("--cues", default=""); p.add_argument("--limit", type=int, default=20); p.set_defaults(func=cmd_sidecar_search)
    p = sub.add_parser("migrate", help="一次性迁移：旧单库+memory JSON → kb 双库"); _add_root(p); p.add_argument("--from-legacy", action="store_true", required=True); p.add_argument("--force", action="store_true"); p.set_defaults(func=cmd_migrate)

    p = sub.add_parser("wiki-list", help="列出知识库页面"); _add_root(p); p.add_argument("--mode", default=""); p.add_argument("--scope", default=""); p.add_argument("--category", default=""); p.add_argument("--limit", type=int, default=50); p.set_defaults(func=cmd_wiki_list)
    p = sub.add_parser("wiki-search", help="搜索知识库"); _add_root(p); p.add_argument("--query", required=True); p.add_argument("--mode", default=""); p.add_argument("--scope", default=""); p.add_argument("--category", default=""); p.add_argument("--limit", type=int, default=5); p.set_defaults(func=cmd_wiki_search)
    p = sub.add_parser("wiki-get", help="读取知识库页面"); _add_root(p); p.add_argument("--page-id", default=""); p.add_argument("--title", default=""); p.add_argument("--mode", default=""); p.add_argument("--scope", default=""); p.set_defaults(func=cmd_wiki_get)
    p = sub.add_parser("wiki-upsert", help="新建/更新知识库页面（sourceType=manual）"); _add_root(p)
    p.add_argument("--scope", default=""); p.add_argument("--mode", default=""); p.add_argument("--page-id", default=""); p.add_argument("--title", default="")
    p.add_argument("--content", default=""); p.add_argument("--content-file", default=""); p.add_argument("--category", default=""); p.add_argument("--summary", default="")
    p.add_argument("--aliases", default=""); p.add_argument("--tags", default=""); p.add_argument("--source-url", default=""); p.add_argument("--source-urls", default="")
    p.add_argument("--replace", action="store_true"); p.set_defaults(func=cmd_wiki_upsert)
    p = sub.add_parser("wiki-delete", help="删除知识库页面"); _add_root(p); p.add_argument("--page-id", default=""); p.add_argument("--title", default=""); p.add_argument("--mode", default=""); p.add_argument("--scope", default=""); p.set_defaults(func=cmd_wiki_delete)
    p = sub.add_parser("wiki-import", help="从 Markdown 目录导入页面"); _add_root(p); p.add_argument("--dir", required=True); p.add_argument("--scope", default=""); p.set_defaults(func=cmd_wiki_import)
    p = sub.add_parser("wiki-export", help="导出全部 Markdown 页面"); _add_root(p); p.add_argument("--out", required=True); p.set_defaults(func=cmd_wiki_export)
    p = sub.add_parser("calib-export", help="导出校准库为旧 JSON 形状（可指定 scope）"); _add_root(p); p.add_argument("--scope", default=""); p.add_argument("--out", default="-"); p.set_defaults(func=cmd_calib_export)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if getattr(args, "root", ""):
        # --root 显式给出时以它为准，不让外部 VT_KB_ROOT 干扰批处理/测试
        os.environ.pop("VT_KB_ROOT", None)
    try:
        return int(args.func(args) or 0)
    except wiki.WikiLockError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 1
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
