#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Migrate unified calibration library candidates into SQLite (`data/calib_kb.sqlite`).

Subcommands:
  analyze       read-only health check of subtitle_learned_kb.json
  apply         backup -> build DB (WAL) -> verify -> atomic swap -> slim JSON -> manifest/report
  stats         print SQLite stats (JSON)
  export-json   materialize a legacy-format JSON copy from the SQLite DB
  restore       roll back: restore backup JSON + pre-migration manifest, delete DB

Only the standard library is used. All paths default to this repository.
"""
from __future__ import annotations

import argparse
import collections
import copy
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
PY_TOOLS = ROOT / "tools" / "python"
if str(PY_TOOLS) not in sys.path:
    sys.path.insert(0, str(PY_TOOLS))

import calib_kb_sqlite as kb  # noqa: E402

DEFAULT_KB = ROOT / "subtitle_learned_kb.json"
DEFAULT_DB = ROOT / "data" / "calib_kb.sqlite"
DEFAULT_BACKUP = ROOT / "data" / "test-artifacts" / "kb-pre-sqlite-backup.json"
DEFAULT_MANIFEST = ROOT / "tools" / "library-manifest.json"
DEFAULT_MANIFEST_BACKUP = ROOT / "data" / "test-artifacts" / "library-manifest-pre-sqlite.json"
DEFAULT_REPORT = ROOT / "data" / "test-artifacts" / "kb-sqlite-migration-report.md"
DEFAULT_BASE_KB = ROOT / "data" / "calib_sync_kb_base.json"


def rel(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return str(path)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "wb") as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


# ---------------------------------------------------------------------------
# analyze
# ---------------------------------------------------------------------------

def analyze_payload(data: dict[str, Any]) -> dict[str, Any]:
    cands = data.get("candidates") if isinstance(data.get("candidates"), dict) else {}
    fields: collections.Counter = collections.Counter()
    variants: collections.Counter = collections.Counter()
    statuses: collections.Counter = collections.Counter()
    modes: collections.Counter = collections.Counter()
    decisions: collections.Counter = collections.Counter()
    has_training = 0
    nonempty_alts = 0
    for rec in cands.values():
        if not isinstance(rec, dict):
            continue
        fields.update(rec.keys())
        variants[tuple(rec.keys())] += 1
        statuses[str(rec.get("status") or "")] += 1
        modes[str(rec.get("mode") or "")] += 1
        if isinstance(rec.get("training"), dict):
            has_training += 1
            decisions[str(rec["training"].get("decision") or "")] += 1
        if rec.get("alts"):
            nonempty_alts += 1

    plan = kb.plan_import(cands)
    # Cross-source overlap info (base JSON is a read-only secondary source for MCP).
    base_info: dict[str, Any] = {"exists": False}
    if DEFAULT_BASE_KB.is_file():
        try:
            base = read_json(DEFAULT_BASE_KB)
            bc = base.get("candidates") if isinstance(base.get("candidates"), dict) else {}
            base_keys = set(bc.keys())
            base_norm = {
                (str(v.get("mode") or ""), kb.normalize_text(v.get("wrong")), kb.normalize_text(v.get("right")))
                for v in bc.values() if isinstance(v, dict)
            }
            root_norm = {
                (str(v.get("mode") or ""), kb.normalize_text(v.get("wrong")), kb.normalize_text(v.get("right")))
                for v in cands.values() if isinstance(v, dict)
            }
            base_info = {
                "exists": True,
                "path": rel(DEFAULT_BASE_KB),
                "candidates": len(bc),
                "overlapByKey": len(base_keys & set(cands.keys())),
                "overlapByNorm": len(base_norm & root_norm),
            }
        except Exception as exc:  # noqa: BLE001
            base_info = {"exists": True, "error": str(exc)}
    return {
        "candidates": len(cands),
        "candidatesFingerprint": kb.compute_fingerprint(cands),
        "statuses": dict(statuses),
        "modes": dict(modes),
        "fields": dict(fields),
        "fieldOrderVariants": len(variants),
        "hasTraining": has_training,
        "trainingDecisions": dict(decisions),
        "nonemptyAlts": nonempty_alts,
        "dedupe": {
            "rule1": plan["rule1"],
            "rule2": plan["rule2"],
            "rule3Folded": plan["rule3_folded"],
            "rule3Replaced": plan["rule3_replaced"],
            "afterCandidates": len(plan["rows"]),
            "merges": plan["merges"],
            "conflicts": plan["conflicts"],
        },
        "baseKb": base_info,
    }


def cmd_analyze(args: argparse.Namespace) -> int:
    kb_path = Path(args.kb or DEFAULT_KB)
    data = read_json(kb_path)
    info = analyze_payload(data)
    if args.out:
        atomic_write_text(Path(args.out), json.dumps(info, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(info, ensure_ascii=False, indent=1))
    return 0


# ---------------------------------------------------------------------------
# apply
# ---------------------------------------------------------------------------

def find_blocking_processes() -> list[str]:
    """Return running app/worker processes that could hold the knowledge base."""
    if os.name != "nt":
        return []
    script = (
        "Get-CimInstance Win32_Process | Where-Object { "
        "($_.Name -eq 'electron.exe' -and $_.CommandLine -match 'hermes-calib-test') -or "
        "($_.Name -eq 'python.exe' -and $_.CommandLine -match 'kernel_host\\.py|calib_mcp_server\\.py') "
        "} | ForEach-Object { \"$($_.ProcessId) $($_.Name)\" }"
    )
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", script],
            capture_output=True, text=True, timeout=30, encoding="utf-8", errors="replace",
        )
    except Exception:  # noqa: BLE001
        return []
    lines = [ln.strip() for ln in (proc.stdout or "").splitlines() if ln.strip()]
    return lines


def build_report(ctx: dict[str, Any]) -> str:
    info = ctx["analysis"]
    plan = ctx["plan"]
    lines: list[str] = []
    lines.append("# 校准词条库迁移报告：candidates → SQLite")
    lines.append("")
    lines.append(f"- 迁移时间：{ctx['migrated_at']}")
    lines.append(f"- 源文件：`{rel(ctx['kb_path'])}`（{ctx['source_bytes']:,} bytes，sha256 `{ctx['source_sha256']}`）")
    lines.append(f"- 目标库：`{rel(ctx['db_path'])}`（{ctx['db_bytes']:,} bytes，schemaVersion {kb.SCHEMA_VERSION}，WAL）")
    lines.append(f"- 迁移后根 JSON：`{rel(ctx['kb_path'])}`（{ctx['slim_bytes']:,} bytes）")
    lines.append(f"- 备份：`{ctx['backup_rel']}`（sha256 `{ctx['backup_sha256']}`）；迁移前 manifest：`{ctx['manifest_backup_rel']}`")
    lines.append("")
    lines.append("## 1. 体检结果")
    lines.append("")
    lines.append(f"- 源词条数：{info['candidates']}；状态分布：{json.dumps(info['statuses'], ensure_ascii=False)}；模式分布：{json.dumps(info['modes'], ensure_ascii=False)}")
    lines.append(f"- 源词条指纹（与 manifest 旧 baseline 同算法）：`{info['candidatesFingerprint']}`")
    lines.append(f"- 字段种类（{len(info['fields'])} 个）：`{', '.join(sorted(info['fields'].keys()))}`；字段顺序变体：{info['fieldOrderVariants']} 种（以 `present_json` 保留）")
    lines.append(f"- training 记录：{info['hasTraining']} 条，decision 分布：{json.dumps(info['trainingDecisions'], ensure_ascii=False)}；非空 alts：{info['nonemptyAlts']} 条")
    base = info.get("baseKb") or {}
    if base.get("exists"):
        lines.append(f"- 对照 `{base.get('path')}`：{base.get('candidates')} 条，与根库按 key 重叠 {base.get('overlapByKey')} 条、按 (mode,wrong_norm,right_norm) 重叠 {base.get('overlapByNorm')} 条（该文件保持只读，运行期由 MCP 与 SQLite 合并查询）")
    lines.append("")
    lines.append("## 2. 去重合并结果（四类规则）")
    lines.append("")
    lines.append(f"- 规则①（同 candidate_key 幂等合并）：{plan['rule1']} 组")
    lines.append(f"- 规则②（mode + wrong_norm + right_norm 相同、key 不同 → 合并为规范拼写）：{plan['rule2']} 组，涉及 {len(plan['merges'])} 组明细")
    lines.append(f"- 规则③（同 mode + wrong_norm、不同 right → 主译名优先，其余入 alts）：折叠 {plan['rule3_folded']} 组，替换 {plan['rule3_replaced']} 组")
    lines.append(f"- 源 {info['candidates']} 条 → 迁移后 **{ctx['stats']['candidates']} 条**（confirmed {ctx['stats']['confirmed']}）")
    lines.append("")
    if plan["merges"]:
        lines.append("### 规则② 合并明细")
        lines.append("")
        lines.append("| 保留 key | 原 key | wrong | right | status | count | cues | first/last |")
        lines.append("| --- | --- | --- | --- | --- | --- | --- | --- |")
        for m in plan["merges"]:
            wrongs = " / ".join(repr(x) for x in m.get("wrong", []))
            rights = " / ".join(repr(x) for x in m.get("right", []))
            statuses = " / ".join(str(x) for x in m.get("status", []))
            counts = " / ".join(str(x) for x in m.get("count", []))
            cues = " / ".join(str(x) for x in m.get("cues", []))
            fl = " / ".join(f"{x[0]}~{x[1]}" for x in m.get("first_last", []))
            lines.append(f"| `{m['kept']}` | {' + '.join('`%s`' % x for x in m['from'])} | {wrongs} | {rights} | {statuses} | {counts} | {cues} | {fl} |")
        lines.append("")
        for key in [m["kept"] for m in plan["merges"]]:
            rec = ctx["rows"][key]
            lines.append(f"合并后 `{key}`：{json.dumps({k: rec.get(k) for k in ('wrong','right','mode','status','count','uncorrected','cues','first','last','sync','files','conflict','conflict_reason','needs_review','status_before_training') if k in rec}, ensure_ascii=False)}")
        lines.append("")
    if plan["conflicts"]:
        lines.append("### 规则③ 冲突明细")
        lines.append("")
        for c in plan["conflicts"]:
            lines.append(f"- {c['kind']}：保留 `{c['kept']}`，折叠 {c['folded']}，译名 {c['rights']}")
        lines.append("")
    else:
        lines.append("规则③ 冲突组：0（无同错形多译名冲突）。")
        lines.append("")
    lines.append("## 3. 校验")
    lines.append("")
    for item in ctx["checks"]:
        lines.append(f"- {item}")
    lines.append("")
    lines.append("## 4. 表结构与索引")
    lines.append("")
    lines.append("- 表：`meta(key, value)`、`candidates(candidate_key PK, mode, wrong, wrong_norm, right, right_norm, status, count, uncorrected, first_seen, last_seen, sync_flag, status_before_training, training_decision, training_version, promote_confidence, cues_json, samples_json, alts_json, files_json, unc_files_json, ref_tokens_json, unc_ref_tokens_json, training_json, extra_json, present_json, imported_at, updated_at)`")
    lines.append("- 索引：`idx_cand_mode_status(mode,status)`、`idx_cand_wrong_norm`、`idx_cand_right_norm`、`idx_cand_status`、`idx_cand_decision`、`idx_cand_mode_wrong(mode,wrong_norm)`、`idx_cand_mode_wrong_right(mode,wrong_norm,right_norm)`")
    lines.append("- 日志模式：WAL；`synchronous=NORMAL`；`busy_timeout=5000`；写事务 `BEGIN IMMEDIATE`")
    lines.append("")
    lines.append("## 5. 回退")
    lines.append("")
    lines.append("```powershell")
    lines.append(f"python tools\\migrate-kb-to-sqlite.py restore")
    lines.append("```")
    lines.append("")
    lines.append("- 恢复 `subtitle_learned_kb.json` 原文（备份 sha256 核对一致）、恢复 `tools/library-manifest.json` 迁移前备份、删除 `data/calib_kb.sqlite` 及其 `-wal`/`-shm`。")
    lines.append("")
    return "\n".join(lines) + "\n"


def cmd_apply(args: argparse.Namespace) -> int:
    kb_path = Path(args.kb or DEFAULT_KB)
    db_path = Path(args.db or DEFAULT_DB)
    backup_path = Path(args.backup or DEFAULT_BACKUP)
    manifest_path = Path(args.manifest or DEFAULT_MANIFEST)
    manifest_backup = Path(args.manifest_backup or DEFAULT_MANIFEST_BACKUP)
    report_path = Path(args.report or DEFAULT_REPORT)

    if not args.skip_process_check:
        blockers = find_blocking_processes()
        if blockers:
            print("ABORT: 检测到正在运行的 hermes-calib-test 应用/内核进程，请先关闭：\n  " + "\n  ".join(blockers), file=sys.stderr)
            return 2
    if not kb_path.is_file():
        print(f"ABORT: 找不到源文件 {kb_path}", file=sys.stderr)
        return 2
    if db_path.exists() and not args.force:
        print(f"ABORT: {db_path} 已存在（使用 --force 覆盖）", file=sys.stderr)
        return 2

    source_bytes = kb_path.read_bytes()
    source_sha = sha256_bytes(source_bytes)
    data = json.loads(source_bytes.decode("utf-8"))
    cands = data.get("candidates")
    if not isinstance(cands, dict):
        print("ABORT: 源文件 candidates 不是对象，可能已迁移", file=sys.stderr)
        return 2
    analysis = analyze_payload(data)
    plan = kb.plan_import(cands)
    rows: dict[str, dict[str, Any]] = plan["rows"]

    # 1) backup JSON + manifest
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    if backup_path.exists() and not args.force:
        if sha256_file(backup_path) != source_sha:
            print(f"ABORT: 已存在不同的备份 {backup_path}（使用 --force 覆盖）", file=sys.stderr)
            return 2
        print(f"[backup] 复用已有备份 {rel(backup_path)}")
    else:
        atomic_write_bytes(backup_path, source_bytes)
        print(f"[backup] {rel(backup_path)} sha256={source_sha}")
    if backup_path.read_bytes() != source_bytes:
        print("ABORT: 备份校验失败", file=sys.stderr)
        return 2

    manifest_bytes = manifest_path.read_bytes()
    manifest_backup.parent.mkdir(parents=True, exist_ok=True)
    if manifest_backup.exists() and not args.force:
        if manifest_backup.read_bytes() != manifest_bytes:
            print(f"ABORT: 已存在不同的 manifest 备份 {manifest_backup}（使用 --force 覆盖）", file=sys.stderr)
            return 2
    else:
        atomic_write_bytes(manifest_backup, manifest_bytes)
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    old_baseline = copy.deepcopy((manifest.get("learnedKb") or {}).get("baseline") or {})

    checks: list[str] = []
    # 2) build temp DB
    tmp_db = db_path.with_name(db_path.name + ".tmp")
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(tmp_db) + suffix)
        if p.exists():
            p.unlink()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = kb.connect(tmp_db)
    try:
        kb.init_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        for key, rec in rows.items():
            kb._write_row(conn, key, rec)
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)", (str(kb.SCHEMA_VERSION),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('migrated_from', ?)", (rel(kb_path),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('migrated_at', ?)", (kb.now_iso(),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('source_candidates', ?)", (str(len(cands)),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('merge_rule1', ?)", (str(plan["rule1"]),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('merge_rule2', ?)", (str(plan["rule2"]),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('merge_rule3_folded', ?)", (str(plan["rule3_folded"]),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('merge_rule3_replaced', ?)", (str(plan["rule3_replaced"]),))
        kb.refresh_meta(conn, source_sha256=source_sha)
        conn.commit()
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        if str(integrity).lower() != "ok":
            raise RuntimeError(f"integrity_check failed: {integrity}")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        roundtrip = kb._export_conn(conn)
    finally:
        conn.close()
    if roundtrip != rows:
        # find first diff for diagnostics
        diff_keys = [k for k in rows if roundtrip.get(k) != rows[k]][:5]
        print(f"ABORT: DB 回读与计划不一致，示例 keys={diff_keys}", file=sys.stderr)
        return 3
    checks.append(f"`PRAGMA integrity_check` = ok；**导出回读 == 导入计划**（{len(rows)} 行逐对象深相等）")
    if old_baseline.get("candidatesFingerprint") and analysis["candidatesFingerprint"] == old_baseline["candidatesFingerprint"]:
        checks.append(f"源 JSON 指纹与 manifest 旧 baseline 一致（`{old_baseline['candidatesFingerprint']}`，证明指纹算法等价）")
    elif old_baseline.get("candidatesFingerprint"):
        checks.append(f"⚠ 源 JSON 指纹 `{analysis['candidatesFingerprint']}` ≠ 旧 manifest baseline `{old_baseline['candidatesFingerprint']}`")
    # Manifest baseline check: 1533 -> 1532 due to rule2 merge
    if len(cands) - len(rows) != (plan["rule2"] + plan["rule3_folded"] + plan["rule3_replaced"]):
        print("ABORT: 行数差与合并计数不一致", file=sys.stderr)
        return 3
    checks.append(f"行数对账：源 {len(cands)} − 合并 {len(cands) - len(rows)} = {len(rows)}（规则②{plan['rule2']} + 规则③{plan['rule3_folded'] + plan['rule3_replaced']}）")

    # 3) swap temp DB into place
    for suffix in ("-wal", "-shm"):
        p = Path(str(db_path) + suffix)
        if p.exists():
            p.unlink()
    if db_path.exists():
        db_path.unlink()
    os.replace(tmp_db, db_path)
    stats = kb.get_stats(db_path)
    if stats["candidates"] != len(rows) or stats["confirmed"] != sum(1 for r in rows.values() if r.get("status") == "confirmed"):
        print("ABORT: 替换后 DB 统计异常", file=sys.stderr)
        return 3
    checks.append(f"`data/calib_kb.sqlite` 落盘：{stats['candidates']} 条 / confirmed {stats['confirmed']}，指纹 `{stats['fingerprint']}`")

    # 4) slim root JSON
    new_kb: dict[str, Any] = {}
    new_kb["version"] = data.get("version", 1)
    storage = {
        "candidatesBackend": "sqlite",
        "candidatesDb": rel(db_path),
        "schemaVersion": kb.SCHEMA_VERSION,
    }
    new_kb["storage"] = storage
    new_kb["candidates"] = {}
    for k, v in data.items():
        if k in ("version", "candidates", "storage"):
            continue
        if k == "training_policy" and isinstance(v, dict):
            tp = copy.deepcopy(v)
            tp["source"] = storage["candidatesDb"]
            new_kb[k] = tp
        else:
            new_kb[k] = v
    slim_text = json.dumps(new_kb, ensure_ascii=False, indent=1)
    slim_bytes_n = len(slim_text.encode("utf-8"))
    if slim_bytes_n >= 8192:
        print(f"ABORT: 瘦身 JSON 过大（{slim_bytes_n} bytes）", file=sys.stderr)
        return 3
    if new_kb.get("memory") != data.get("memory"):
        print("ABORT: memory 分区在瘦身后不一致", file=sys.stderr)
        return 3
    checks.append(f"瘦身 JSON 仅含 `version/storage/candidates({{}})/training_* /memory`：{slim_bytes_n:,} bytes（< 8192），`memory` 与源深相等（env {len((new_kb.get('memory') or {}).get('entries', {}).get('env', []))} 条 / user {len((new_kb.get('memory') or {}).get('entries', {}).get('user', []))} 条）")
    atomic_write_text(kb_path, slim_text)
    reread_kb = json.loads(kb_path.read_text(encoding="utf-8"))
    if reread_kb.get("memory") != data.get("memory") or reread_kb.get("candidates") != {}:
        print("ABORT: 瘦身 JSON 回读校验失败", file=sys.stderr)
        return 3
    checks.append("瘦身 JSON 回读校验通过（memory 深相等、candidates == {}、storage.candidatesBackend == sqlite）")

    # 5) update manifest
    lk = manifest.setdefault("learnedKb", {})
    if "sourceBaseline" not in lk:
        lk["sourceBaseline"] = old_baseline
    lk["storage"] = storage
    lk["baseline"] = {
        "candidates": stats["candidates"],
        "confirmed": stats["confirmed"],
        "candidatesFingerprint": stats["fingerprint"],
    }
    lk["candidateDb"] = {
        "path": rel(db_path),
        "schemaVersion": kb.SCHEMA_VERSION,
        "candidates": stats["candidates"],
        "confirmed": stats["confirmed"],
        "candidatesFingerprint": stats["fingerprint"],
        "bytes": stats["dbBytes"],
    }
    lk["migration"] = {
        "at": kb.now_iso(),
        "backup": rel(backup_path),
        "backupSha256": source_sha,
        "manifestBackup": rel(manifest_backup),
        "sourceCandidates": len(cands),
        "afterCandidates": stats["candidates"],
        "rule1": plan["rule1"],
        "rule2": plan["rule2"],
        "rule3Folded": plan["rule3_folded"],
        "rule3Replaced": plan["rule3_replaced"],
    }
    atomic_write_text(manifest_path, json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    checks.append(f"`tools/library-manifest.json` 更新：`learnedKb.storage` / `baseline`({stats['candidates']}/{stats['confirmed']}/{stats['fingerprint'][:12]}…) / `candidateDb` / `migration`，保留 `sourceBaseline` 旧值")
    checks.append(f"`data/calib_sync_kb_base.json` 未改动（sha256 `{sha256_file(DEFAULT_BASE_KB) if DEFAULT_BASE_KB.is_file() else 'n/a'}`）")

    # 6) report
    ctx = {
        "migrated_at": kb.now_iso(),
        "kb_path": kb_path,
        "db_path": db_path,
        "source_bytes": len(source_bytes),
        "source_sha256": source_sha,
        "db_bytes": db_path.stat().st_size,
        "slim_bytes": slim_bytes_n,
        "backup_rel": rel(backup_path),
        "backup_sha256": sha256_file(backup_path),
        "manifest_backup_rel": rel(manifest_backup),
        "analysis": analysis,
        "plan": plan,
        "rows": rows,
        "stats": stats,
        "checks": checks,
    }
    atomic_write_text(report_path, build_report(ctx))
    print(json.dumps({
        "ok": True,
        "db": rel(db_path),
        "candidates": stats["candidates"],
        "confirmed": stats["confirmed"],
        "fingerprint": stats["fingerprint"],
        "slimJsonBytes": slim_bytes_n,
        "dbBytes": stats["dbBytes"],
        "backup": rel(backup_path),
        "report": rel(report_path),
    }, ensure_ascii=False, indent=1))
    return 0


# ---------------------------------------------------------------------------
# restore / stats / export-json
# ---------------------------------------------------------------------------

def cmd_restore(args: argparse.Namespace) -> int:
    kb_path = Path(args.kb or DEFAULT_KB)
    db_path = Path(args.db or DEFAULT_DB)
    backup_path = Path(args.backup or DEFAULT_BACKUP)
    manifest_path = Path(args.manifest or DEFAULT_MANIFEST)
    manifest_backup = Path(args.manifest_backup or DEFAULT_MANIFEST_BACKUP)
    if not backup_path.is_file():
        print(f"ABORT: 找不到备份 {backup_path}", file=sys.stderr)
        return 2
    atomic_write_bytes(kb_path, backup_path.read_bytes())
    removed = []
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(db_path) + suffix)
        if p.exists():
            p.unlink()
            removed.append(rel(p))
    if manifest_backup.is_file():
        atomic_write_bytes(manifest_path, manifest_backup.read_bytes())
    data = read_json(kb_path)
    cands = data.get("candidates") if isinstance(data.get("candidates"), dict) else {}
    print(json.dumps({
        "ok": True,
        "restoredKb": rel(kb_path),
        "candidates": len(cands),
        "fingerprint": kb.compute_fingerprint(cands),
        "removed": removed,
        "restoredManifest": rel(manifest_path) if manifest_backup.is_file() else None,
    }, ensure_ascii=False, indent=1))
    return 0


def cmd_stats(args: argparse.Namespace) -> int:
    db_path = Path(args.db or DEFAULT_DB)
    stats = kb.get_stats(db_path)
    if args.json:
        print(json.dumps(stats, ensure_ascii=False))
    else:
        print(json.dumps(stats, ensure_ascii=False, indent=1))
    return 0


def cmd_export_json(args: argparse.Namespace) -> int:
    db_path = Path(args.db or DEFAULT_DB)
    cands = kb.export_candidates(db_path)
    payload = {"version": 1, "candidates": cands, "training_version": "", "trained_at": "", "training_policy": {}, "memory": {"version": 1, "entries": {"env": [], "user": []}}}
    text = json.dumps(payload, ensure_ascii=False, indent=1)
    if args.out == "-":
        sys.stdout.write(text)
    else:
        atomic_write_text(Path(args.out), text)
        print(f"exported {len(cands)} candidates -> {args.out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Migrate calibration candidates JSON -> SQLite")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("analyze")
    p.add_argument("--kb", default="")
    p.add_argument("--out", default="")
    p.set_defaults(func=cmd_analyze)

    p = sub.add_parser("apply")
    p.add_argument("--kb", default="")
    p.add_argument("--db", default="")
    p.add_argument("--backup", default="")
    p.add_argument("--manifest", default="")
    p.add_argument("--manifest-backup", default="")
    p.add_argument("--report", default="")
    p.add_argument("--force", action="store_true")
    p.add_argument("--skip-process-check", action="store_true")
    p.set_defaults(func=cmd_apply)

    p = sub.add_parser("stats")
    p.add_argument("--db", default="")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_stats)

    p = sub.add_parser("export-json")
    p.add_argument("--db", default="")
    p.add_argument("--out", default="-")
    p.set_defaults(func=cmd_export_json)

    p = sub.add_parser("restore")
    p.add_argument("--kb", default="")
    p.add_argument("--db", default="")
    p.add_argument("--backup", default="")
    p.add_argument("--manifest", default="")
    p.add_argument("--manifest-backup", default="")
    p.set_defaults(func=cmd_restore)

    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
