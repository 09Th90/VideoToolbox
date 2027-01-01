#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Backfill historical calibration/wiki assets into the multi-scope dual library.

Default is a read-only dry-run that writes only the report files::

    python tools/kb/backfill_history_kb.py --dry-run
    python tools/kb/backfill_history_kb.py --apply

Stdlib only. Never modifies or deletes source snapshots/TSVs.
"""
from __future__ import annotations

import argparse
import ast
import collections
import copy
import glob
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import zipfile
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[2]
PY_DIR = ROOT / "tools" / "python"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))

import calib_kb_sqlite as kb  # noqa: E402
import calib_library as lib  # noqa: E402
import calib_sidecar_store as sstore  # noqa: E402
import calib_wiki as wiki  # noqa: E402

# 可选：若本地 data/test-artifacts/pre-kb-split 存有历史快照则一并核对（仓库相对路径，缺失自动跳过）
DEFAULT_SUBREPO_PRE = ROOT / "data" / "test-artifacts" / "pre-kb-split"
CN_NUM = "零一二三四五六七八九十"

# 24 static ``*_TERMS`` tables -> (target scope, representative mode).
TERM_TABLE_TARGETS: dict[str, tuple[str, str]] = {
    "BILINGUAL_TERMS": ("wuthering-waves", "bi"),
    "JA_TERMS": ("wuthering-waves", "wuwa-ja"),
    "KO_TERMS": ("wuthering-waves", "wuwa-ko"),
    "KO_ASR_TERMS": ("wuthering-waves", "wuwa-ko"),
    "WWSHOWCASE_TERMS": ("wuthering-waves", "wuwa-showcase"),
    "WWOC_TERMS": ("multi-game-ost", "wwoc"),
    "WWM_TERMS": ("where-winds-meet", "wwm"),
    "AK_TERMS": ("arknights", "ak"),
    "AK_KO_TERMS": ("arknights", "ak-ko"),
    "AK_JA_TERMS": ("arknights", "ak-ja"),
    "ARCAK_TERMS": ("arknights", "ak-arcaea"),
    "ENDFIELD_TERMS": ("endfield", "endo"),
    "ENDFIELD_BI_TERMS": ("endfield", "endo-bi"),
    "ENDFIELD_KO_TERMS": ("endfield", "endo-ko"),
    "JA_ENDFIELD_TERMS": ("endfield", "endo-ja"),
    "PGR_EN_TERMS": ("pgr", "pgr-en"),
    "PGR7_TERMS": ("pgr", "pgr-7th"),
    "JA_PGR_TERMS": ("pgr", "pgr-ja"),
    "LIMBUS_TERMS": ("limbus-company", "limbus"),
    "LIMBUS_AK_TERMS": ("limbus-company", "limbus-ak"),
    "GFL2_TERMS": ("girls-frontline-2", "gfl2"),
    "REVERSE1999_TERMS": ("reverse-1999", "reverse1999"),
    "SILVER_PALACE_KO_TERMS": ("silver-palace", "silver-palace-ko"),
    "MORIMENS_TERMS": ("morimens", "morimens"),
    "FFRS_TERMS": ("ff14-rs", "ffrs"),
    "FF14_TERMS": ("ff14", "ff14"),
    "HSR_TERMS": ("honkai-star-rail", "hsr"),
    "POKEMON_TERMS": ("pokemon", "pkm"),
    "ZELDA_TERMS": ("zelda", "zel"),
    "PBZ_TERMS": ("pbz", "pbz"),
    "SSV_TERMS": ("ssv", "ssv"),
    "TGA_TERMS": ("tga-awards", "tga26"),
    "ZH_ONLY_TERMS": ("zh-only", "zho"),
    "REACT_TERMS": ("react", "react"),
    "GACHA_F2P_TERMS": ("gacha-mix", "gacha-f2p"),
    "TOO_MANY_GACHA_TERMS": ("gacha-mix", "too-many-gacha"),
}

# Explicit scope for cross-game / non-obvious sidecars; remaining files fall back
# to game prefix rules below. Every file's scope is computed deterministically.
SIDECAR_SCOPE_OVERRIDES: dict[str, str] = {
    "gachasame_3590_bi_override.tsv": "gacha-mix",
    "tga2026_5805_override.tsv": "tga-awards",
    "wwm_wherewindsmeet_bi_override.tsv": "where-winds-meet",
    "kda_villain_218_override.tsv": "league-of-legends",
    "limbus_ak_collab_1585_override.tsv": "limbus-company",
}


def cn_num(n: int) -> str:
    if n <= 10:
        return "十" if n == 10 else CN_NUM[n]
    if n < 20:
        return "十" + CN_NUM[n - 10]
    if n < 100:
        return CN_NUM[n // 10] + "十" + (CN_NUM[n % 10] if n % 10 else "")
    return str(n)


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def read_json(p: Path) -> Any:
    return json.loads(p.read_text(encoding="utf-8-sig"))


# ---------------------------------------------------------------------------
# AST literal helpers for engine data files
# ---------------------------------------------------------------------------

def _subst_names(node: ast.AST, consts: dict[str, Any]) -> ast.AST:
    class _Sub(ast.NodeTransformer):
        def visit_Name(self, n: ast.Name) -> ast.AST:  # noqa: N802
            if n.id in consts:
                return ast.copy_location(ast.Constant(value=consts[n.id]), n)
            return ast.copy_location(ast.Constant(value=None), n)
    return ast.fix_missing_locations(_Sub().visit(node))


def _literal(node: ast.AST, consts: dict[str, Any] | None = None) -> Any:
    try:
        return ast.literal_eval(node)
    except Exception:
        pass
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("frozenset", "set"):
        out: list[Any] = []
        for arg in node.args:
            v = _literal(arg, consts)
            if isinstance(v, (list, tuple, set)):
                out.extend(v)
        return set(out)
    if node is not None and consts is not None:
        sub = _subst_names(node, consts)
        try:
            return ast.literal_eval(sub)
        except Exception:
            pass
    raise ValueError(f"unsupported literal: {ast.dump(node)[:80]}")


def load_modes_ast(repo: Path) -> dict[str, Any]:
    src = (repo / "engine" / "src" / "calib_core" / "data" / "modes.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    consts: dict[str, Any] = {}
    for n in tree.body:
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name) and (t.id.endswith("_OVERRIDES_SRC") or t.id.endswith("_INFO")):
                    try:
                        consts[t.id] = _literal(n.value, consts)
                    except Exception:
                        seg = ast.get_source_segment(src, n.value) or ""
                        m = re.search(r"([A-Za-z0-9_.\-]+\.tsv)", seg)
                        if m:
                            consts[t.id] = m.group(1)
    out: dict[str, Any] = {"consts": consts, "src": src, "tree": tree}
    for name in ("MODE_REGISTRY", "_RERUN"):
        out[name] = {}
        for n in tree.body:
            if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in n.targets):
                out[name] = _literal(n.value, consts)
                break
    # Fallback: any remaining *_OVERRIDES_SRC non-literal expressions (e.g. joined Path).
    for n in tree.body:
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name) and t.id.endswith("_OVERRIDES_SRC") and t.id not in consts:
                    seg = ast.get_source_segment(src, n.value) or ""
                    m = re.search(r"([A-Za-z0-9_.\-]+\.tsv)", seg)
                    if m:
                        consts[t.id] = m.group(1)
    return out


def sidecar_mode_map(modes_info: dict[str, Any]) -> dict[str, dict[str, str]]:
    mr = modes_info["MODE_REGISTRY"]
    rr = modes_info["_RERUN"]
    out: dict[str, dict[str, str]] = {}
    for mk, spec in mr.items():
        sc = spec.get("sidecar")
        if sc:
            b = os.path.basename(str(sc)).lower()
            out.setdefault(b, {"mode": mk, "title": str(spec.get("name") or mk), "sourceName": ""})
    for rk, e in rr.items():
        ov = e.get("overrides")
        if not ov:
            continue
        b = os.path.basename(str(ov)).lower()
        info = e.get("info") if isinstance(e.get("info"), dict) else {}
        src_name = os.path.basename(str(info.get("src") or ""))
        if b in out:
            if src_name and not out[b]["sourceName"]:
                out[b]["sourceName"] = src_name
        else:
            out[b] = {"mode": str(e.get("mode") or "bi"), "title": str(rk), "sourceName": src_name}
    return out


def sidecar_scope_for(filename: str) -> str:
    low = filename.lower()
    if low in SIDECAR_SCOPE_OVERRIDES:
        return SIDECAR_SCOPE_OVERRIDES[low]
    if low.startswith(("ak", "arcak", "limbus_ak", "wlfmster_arknights")):
        return "arknights"
    if low.startswith(("endfield", "endo", "alleikhreos_endfield")):
        return "endfield"
    if low.startswith("pgr"):
        return "pgr"
    if low.startswith("bnb"):
        return "bnb"
    if low.startswith("gacha"):
        return "gacha-mix"
    if low.startswith(("wwm",)):
        return "where-winds-meet"
    if low.startswith(("ww", "wuwa")):
        return "wuthering-waves"
    if low.startswith("morimens"):
        return "morimens"
    if low.startswith("reverse1999"):
        return "reverse-1999"
    if low.startswith("silver"):
        return "silver-palace"
    return "other"


def parse_sidecar(path: Path) -> dict[str, Any]:
    text = path.read_bytes().decode("utf-8-sig", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    declared = None
    rows: list[dict[str, Any]] = []
    for ln in text.split("\n"):
        s = ln.strip("\ufeff")
        if not s.strip() or s.lstrip().startswith("#"):
            m = re.search(r"\bcues=(\d+)\s+first=(\d+)\s+last=(\d+)", s)
            if m and declared is None:
                declared = tuple(int(x) for x in m.groups())
            continue
        m = re.match(r"^\s*(\d+)[\t \u3000]+(.*)$", s)
        if not m:
            continue
        cue = int(m.group(1))
        rest = m.group(2)
        cols = rest.split("\t")
        if len(cols) >= 3:
            # old -> new worksheet row (e.g. endfield_endgame_cc2_20261116.tsv)
            source_text = cols[1].replace("\\n", "\n")
            val = cols[-1].replace("\\n", "\n")
            kind = "old-new"
        else:
            source_text = ""
            val = rest.replace("\\n", "\n")
            kind = "dual-line" if "\n" in val else "single"
        rows.append({"cue_index": cue, "text": val, "source_text": source_text, "text_kind": kind, "cols": cols})
    if not rows:
        sig = (0, 0, 0)
    else:
        nums = [r["cue_index"] for r in rows]
        sig = (len(rows), min(nums), max(nums))
    sig_ok = True if declared is None else tuple(declared) == tuple(sig)
    return {
        "declared": list(declared) if declared else [sig[0], sig[1], sig[2]],
        "signatureMatches": sig_ok,
        "rowCount": len(rows),
        "rows": rows,
        "sha256": sha256_file(path),
        "headerLines": [ln for ln in text.split("\n")[:6] if ln.startswith("#")][:4],
    }


# ---------------------------------------------------------------------------
# Term filtering & record building
# ---------------------------------------------------------------------------

def load_block_and_retired(repo: Path) -> tuple[set[str], set[str]]:
    block: set[str] = set()
    retired: set[str] = set()
    learn_p = repo / "engine" / "src" / "calib_core" / "learn.py"
    if learn_p.is_file():
        for n in ast.parse(learn_p.read_text(encoding="utf-8")).body:
            if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "KB_INJECT_BLOCKLIST" for t in n.targets):
                block = {str(x) for x in _literal(n.value)}
    for fn, var in (("ja.py", "RETIRED_JA_KEYS"), ("ko.py", "RETIRED_KO_KEYS")):
        p = repo / "engine" / "src" / "calib_core" / "data" / fn
        if p.is_file():
            for n in ast.parse(p.read_text(encoding="utf-8")).body:
                if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == var for t in n.targets):
                    retired.update(str(x) for x in _literal(n.value))
    return block, retired


def term_skip_reason(wrong: str, right: str, mode: str, block: set[str], retired: set[str]) -> str:
    w, r = str(wrong or "").strip(), str(right or "").strip()
    if not w or not r or w == r:
        return "empty_or_self"
    if f"{mode}|{w}" in block or f"{mode}|{wrong}" in block:
        return "inject_blocklist"
    if w in retired:
        return "retired_key"
    if len(w) < 2:
        return "too_short_lt2"
    if len(w) > 30:
        return "too_long_gt30"
    return ""


def base_record(raw: dict[str, Any], *, mode: str, wrong: str, right: str, status: str, source: str) -> dict[str, Any]:
    def _num(k: str, default: int = 0) -> int:
        v = raw.get(k)
        try:
            return int(v)
        except Exception:
            return default

    rec: dict[str, Any] = {
        "wrong": wrong.strip(),
        "right": right.strip(),
        "mode": mode,
        "count": _num("count", 1),
        "uncorrected": _num("uncorrected", 0),
        "status": status,
        "imported_from": [source],
    }
    if isinstance(raw.get("cues"), list) and raw["cues"]:
        rec["cues"] = [int(c) for c in raw["cues"] if isinstance(c, (int, float))][:200]
    if isinstance(raw.get("samples"), list) and raw["samples"]:
        rec["samples"] = [s for s in raw["samples"] if isinstance(s, str)][:40]
    for k in ("files", "unc_files", "ref_tokens", "unc_ref_tokens"):
        if isinstance(raw.get(k), dict):
            rec[k] = copy.deepcopy(raw[k])
    for k in ("first", "last", "training", "status_before_training"):
        if raw.get(k) is not None:
            rec[k] = copy.deepcopy(raw[k])
    if isinstance(raw.get("training"), dict) and isinstance(raw.get("training"), dict) and raw["training"].get("decision"):
        # Legacy decision metadata must not silently auto-approve bare rules in engine.
        pass
    extra_note = raw.get("conflict_reason") or raw.get("ctx_regex")
    if extra_note:
        rec["legacyNote"] = str(extra_note)[:300]
    return rec


def _merge_rec(a: dict[str, Any], b: dict[str, Any]) -> dict[str, Any]:
    out = kb.merge_same_identity(a, b)
    ia = a.get("imported_from") if isinstance(a.get("imported_from"), list) else []
    ib = b.get("imported_from") if isinstance(b.get("imported_from"), list) else []
    out["imported_from"] = sorted({str(x) for x in list(ia) + list(ib)})
    # Never auto-inject bare rules into legacy script engine from bulk backfill.
    if isinstance(out.get("training"), dict):
        tr = dict(out["training"])
        if tr.get("decision") == "approved_variant" and out["status"] != "confirmed":
            tr.pop("decision", None)
            out["training"] = tr
    return out


# ---------------------------------------------------------------------------
# Historical term sources
# ---------------------------------------------------------------------------

def _collect_json_candidates(
    out: list[tuple[str, dict[str, Any], str]],
    excluded: list[dict[str, Any]],
    data: Any,
    *,
    source: str,
    scope_override: str | None = None,
    scope_resolver: Any = None,
) -> tuple[int, int]:
    """Returns (accepted_rows, skipped_rows)."""
    cands = data.get("candidates") if isinstance(data, dict) else None
    if not isinstance(cands, dict):
        return (0, 0)
    acc = 0
    skp = 0
    for key, raw in sorted(cands.items(), key=lambda kv: str(kv[0])):
        if not isinstance(raw, dict):
            skp += 1
            continue
        wrong = str(raw.get("wrong") or (str(key).split("|", 1)[1] if "|" in str(key) else ""))
        right = str(raw.get("right") or "")
        mode = str(raw.get("mode") or (str(key).split("|", 1)[0] if "|" in str(key) else "bi")) or "bi"
        st = str(raw.get("status") or "candidate").lower()
        if st in ("rejected", "pending"):
            excluded.append({"source": source, "key": str(key), "wrong": wrong, "right": right, "mode": mode, "status": st, "count": raw.get("count")})
            skp += 1
            continue
        w, r = wrong.strip(), right.strip()
        if not w or not r or w == r:
            skp += 1
            continue
        if scope_override:
            scope = scope_override
        elif scope_resolver is not None:
            scope = scope_resolver(mode, raw)
        else:
            scope = lib.scope_for_mode(mode)
        rec_status = st if st in ("confirmed", "candidate") else "candidate"
        rec = base_record(raw, mode=mode, wrong=w, right=r, status=rec_status, source=source)
        out.append((scope, rec, source))
        acc += 1
    return acc, skp


def _collect_sync_ops(
    out: list[tuple[str, dict[str, Any], str]],
    repo: Path,
    block: set[str],
    retired: set[str],
) -> dict[str, int]:
    ops: dict[tuple[str, str], dict[str, Any]] = {}
    files = [repo / "data" / "calib_sync" / "applied.json"]
    files.extend(Path(p) for p in glob.glob(str(repo / "data" / "calib_sync" / "local_log" / "**" / "*.jsonl"), recursive=True))
    files.extend(Path(p) for p in glob.glob(str(repo / "data" / "calib_sync_remote" / "inbox" / "**" / "*.jsonl"), recursive=True))
    raw_ops = 0
    for p in files:
        if not p.is_file():
            continue
        entries: list[dict[str, Any]] = []
        if p.name == "applied.json":
            try:
                payload = read_json(p)
                raw_entries = payload.get("entries") if isinstance(payload, dict) else []
                entries = list(raw_entries.values()) if isinstance(raw_entries, dict) else [x for x in (raw_entries or []) if isinstance(x, dict)]
            except Exception:
                entries = []
        else:
            for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
                if line.strip():
                    try:
                        r = json.loads(line)
                        if isinstance(r, dict):
                            entries.append(r)
                    except Exception:
                        pass
        for e in entries:
            if e.get("table") != "LEARNED_CANDIDATE" or e.get("op") != "upsert":
                continue
            raw_ops += 1
            mode = str(e.get("mode") or "bi")
            k = str(e.get("key") or "")
            ts = str(e.get("ts") or "")
            ident = (mode, k)
            if ident not in ops or ts >= str(ops[ident].get("ts") or ""):
                ops[ident] = e
    skipped = 0
    added = 0
    for (mode, k), e in sorted(ops.items()):
        ev = e.get("evidence") if isinstance(e.get("evidence"), dict) else {}
        st = str(ev.get("kb_status") or "candidate")
        if st == "rejected":
            skipped += 1
            continue
        w, r = k.strip(), str(e.get("value") or "").strip()
        if term_skip_reason(w, r, mode, block, retired):
            skipped += 1
            continue
        rec_status = "confirmed" if st == "confirmed" else "candidate"
        rec = base_record({"count": ev.get("count") or 1, "cues": ev.get("cues") or []}, mode=mode, wrong=w, right=r, status=rec_status, source="sync:applied-and-logs")
        scope = lib.scope_for_mode(mode)
        out.append((scope, rec, "sync:applied-and-logs"))
        added += 1
    return {"files": len(files), "rawOps": raw_ops, "uniqueOps": len(ops), "accepted": added, "skipped": skipped}


def _collect_engine_terms(
    repo: Path,
    out: list[tuple[str, dict[str, Any], str]],
    pretrain_sidecar_only: dict[str, list[dict[str, Any]]],
    block: set[str],
    retired: set[str],
) -> dict[str, Any]:
    data_dir = repo / "engine" / "src" / "calib_core" / "data"
    stats: dict[str, Any] = {}
    for p in sorted(data_dir.glob("*.py")):
        if p.name == "__init__.py" or p.name == "modes.py":
            continue
        src = p.read_text(encoding="utf-8")
        for n in ast.parse(src).body:
            if not isinstance(n, ast.Assign):
                continue
            for tg in n.targets:
                if not isinstance(tg, ast.Name):
                    continue
                nm = tg.id
                if nm.endswith("_TERMS"):
                    if nm not in TERM_TABLE_TARGETS:
                        continue
                    try:
                        table = _literal(n.value)
                    except Exception:
                        continue
                    if not isinstance(table, dict):
                        continue
                    scope, mode = TERM_TABLE_TARGETS[nm]
                    reason_counts = collections.Counter()
                    accepted = 0
                    src_id = f"engine-terms:{nm}"
                    for w_raw, r_raw in table.items():
                        w, r = str(w_raw or "").strip(), str(r_raw or "").strip()
                        why = term_skip_reason(w, r, mode, block, retired)
                        if why:
                            reason_counts[why] += 1
                            continue
                        rec = base_record({"count": 1}, mode=mode, wrong=w, right=r, status="candidate", source=src_id)
                        rec["sourceTable"] = nm
                        out.append((scope, rec, src_id))
                        accepted += 1
                    stats[nm] = {"scope": scope, "mode": mode, "tableSize": len(table), "accepted": accepted, "filtered": dict(reason_counts)}
                elif p.name == "entities_pretrain_20261220.py" or p.name.startswith("entities"):
                    pass
        # entities dict literals with official + wrong_candidates
        tree = ast.parse(src)
        pre_entities: list[dict[str, Any]] = []

        def _walk(node: ast.AST) -> None:
            if isinstance(node, ast.Dict):
                keys = [k.value for k in node.keys if isinstance(k, ast.Constant)]
                if "official" in keys and "wrong_candidates" in keys:
                    try:
                        v = _literal(node)
                        if isinstance(v, dict):
                            pre_entities.append(v)
                    except Exception:
                        return
                    return
            for ch in ast.iter_child_nodes(node):
                _walk(ch)

        _walk(tree)
        for ent in pre_entities:
            official = str(ent.get("official") or "").strip()
            work = str(ent.get("work") or "")
            risk = str(ent.get("risk") or "context_only")
            note = str(ent.get("note") or "")
            scope = _work_to_scope(work)
            if risk == "sidecar_only":
                pretrain_sidecar_only.setdefault(scope, []).append({
                    "official": official, "work": work, "risk": risk,
                    "wrongCandidates": [str(x) for x in (ent.get("wrong_candidates") or [])],
                    "note": note, "src": p.name,
                })
                continue
            mode = _work_to_mode(work, scope)
            for w0 in ent.get("wrong_candidates") or []:
                w = str(w0 or "").strip()
                why = term_skip_reason(w, official, mode, block, retired)
                if why:
                    continue
                rec = base_record({"count": 1}, mode=mode, wrong=w, right=official, status="candidate", source=f"entities-pretrain:{risk}")
                rec["sourceRisk"] = risk
                rec["workNote"] = note[:240]
                out.append((scope, rec, f"entities-pretrain:{risk}"))
    return stats


def _work_to_scope(work: str) -> str:
    w = str(work or "")
    for kw, sc in (
        ("终末地", "endfield"), ("鸣潮", "wuthering-waves"), ("明日方舟", "arknights"),
        ("战双", "pgr"), ("白银", "silver-palace"), ("不完全燃烧", "bnb"),
        ("1999", "reverse-1999"), ("忘却", "morimens"), ("燕云", "where-winds-meet"),
        ("星穹", "honkai-star-rail"), ("少女前线", "girls-frontline-2"), ("边狱", "limbus-company"),
    ):
        if kw in w:
            return sc
    return "other"


def _work_to_mode(work: str, scope: str) -> str:
    default_modes = {
        "wuthering-waves": "bi", "endfield": "endo-bi", "arknights": "ak",
        "pgr": "pgr-en", "silver-palace": "silver-palace-ko", "bnb": "bnb",
        "reverse-1999": "reverse1999", "morimens": "morimens",
    }
    return default_modes.get(scope, scope)


def _collect_refs_tsv(repo: Path, out: list[tuple[str, dict[str, Any], str]]) -> dict[str, int]:
    p = repo / "data" / "refs" / "ww40_main_ko_part1_terms.tsv"
    n = skipped = 0
    if p.is_file():
        for ln in p.read_text(encoding="utf-8-sig").splitlines():
            s = ln.strip("\ufeff")
            if not s or s.startswith("#"):
                continue
            parts = s.split("\t")
            if len(parts) < 2 or parts[0] == "ko":
                continue
            ko, zh = parts[0].strip(), parts[1].strip()
            if len(ko) < 2 or not zh or ko == zh:
                skipped += 1
                continue
            rec = base_record({"count": 1}, mode="wuwa-ko", wrong=ko, right=zh, status="confirmed", source="refs:ww40-main-ko-official")
            rec["categoryLabel"] = parts[2].strip() if len(parts) > 2 else ""
            rec["officialNote"] = parts[3].strip() if len(parts) > 3 else ""
            rec["officialUrls"] = [
                "https://mc.yakitahome.com/",
                "https://mc.kurogames.com/main/news/detail/6045",
            ]
            out.append(("wuthering-waves", rec, "refs:ww40-main-ko-official"))
            n += 1
    return {"accepted": n, "skipped": skipped}


def _collect_kb_view_variants(
    repo: Path,
    out: list[tuple[str, dict[str, Any], str]],
    block: set[str],
    retired: set[str],
) -> dict[str, int]:
    """Add incremental entity variants from engine _kb_view not already in _TERMS."""
    engine_src = repo / "engine" / "src"
    added_sys = False
    try:
        if str(engine_src) not in sys.path:
            sys.path.insert(0, str(engine_src))
            added_sys = True
        from calib_core.kb import _kb_view  # type: ignore

        view = _kb_view()
    except Exception as exc:  # noqa: BLE001
        return {"error": str(exc), "accepted": 0, "entities": 0}
    finally:
        if added_sys and str(engine_src) in sys.path:
            sys.path.remove(str(engine_src))
    accepted = 0
    for canonical, ent in sorted(view.items(), key=lambda kv: str(kv[0])):
        canonical = str(canonical or "").strip()
        if not canonical or len(canonical) > 30:
            continue
        note_l = str(ent.get("note") or "").lower()
        if "sidecar_only" in note_l or "禁裸键" in note_l:
            continue
        modes = [str(m) for m in (ent.get("modes") or [])]
        non_generic = [m for m in modes if m not in ("bi", "gachasame", "fix-en", "react") and not m.startswith("wuwa-40")]
        mode = non_generic[0] if non_generic else (modes[0] if modes else "bi")
        scope = _entity_scope(ent, mode)
        for w0 in ent.get("variants") or []:
            w = str(w0 or "").strip()
            if term_skip_reason(w, canonical, mode, block, retired):
                continue
            rec = base_record({"count": 1}, mode=mode, wrong=w, right=canonical, status="candidate", source="engine-kb-view")
            cat = str(ent.get("category") or "")
            if cat:
                rec["categoryLabel"] = cat
            out.append((scope, rec, "engine-kb-view"))
            accepted += 1
    return {"entities": len(view), "accepted": accepted}


def _entity_scope(ent: dict[str, Any], mode: str) -> str:
    cat = str(ent.get("category") or "")
    for kw, sc in (
        ("终末地", "endfield"), ("鸣潮", "wuthering-waves"), ("明日方舟", "arknights"),
        ("战双", "pgr"), ("星穹铁道", "honkai-star-rail"), ("少女前线", "girls-frontline-2"),
        ("边狱", "limbus-company"), ("白银", "silver-palace"), ("忘却", "morimens"),
        ("1999", "reverse-1999"), ("燕云", "where-winds-meet"), ("不完全燃烧", "bnb"),
    ):
        if kw in cat:
            return sc
    modes = {str(m) for m in (ent.get("modes") or [])}
    # Strong, mode-exclusive signals only. Shared pools (bi/gachasame/bnb-ja/fix-en)
    # must not fan the same shared entity out into unrelated game scopes.
    if modes & {"ak", "ak-ja", "ak-ko"} or (any(m.startswith("ak-") for m in modes) and "bi" not in modes):
        return "arknights"
    if any(m.startswith("endo") for m in modes) and "bi" not in modes:
        return "endfield"
    if any(m.startswith("pgr") for m in modes) and "bi" not in modes:
        return "pgr"
    for prefix, sc in (
        ("morimens", "morimens"), ("reverse", "reverse-1999"), ("silver", "silver-palace"),
        ("gfl2", "girls-frontline-2"), ("ff14", "ff14"), ("hsr", "honkai-star-rail"),
        ("pkm", "pokemon"), ("zel", "zelda"), ("pbz", "pbz"), ("ssv", "ssv"),
        ("tga", "tga-awards"), ("wwm", "where-winds-meet"),
    ):
        if any(m == prefix or m.startswith(prefix + "-") for m in modes) and "bi" not in modes:
            return sc
    if "limbus" in modes:
        return "limbus-company"
    if "bi" in modes or "gachasame" in modes or "fix-en" in modes or any(m.startswith("wuwa") for m in modes):
        return "wuthering-waves"
    sc = lib.scope_for_mode(mode)
    return "wuthering-waves" if sc in ("fix", "other") else sc


# ---------------------------------------------------------------------------
# Merging & DB persistence (deterministic, idempotent)
# ---------------------------------------------------------------------------

def group_scope_items(items: list[tuple[str, dict[str, Any], str]]) -> tuple[dict[str, list[dict[str, Any]]], dict[str, Any]]:
    per_scope_raw: dict[str, dict[tuple[str, str, str], dict[str, Any]]] = collections.defaultdict(dict)
    conflicts_pre: list[dict[str, Any]] = []
    for scope, rec, source in items:
        mode = str(rec["mode"])
        w, r = str(rec["wrong"]), str(rec["right"])
        idkey = (mode, kb.normalize_text(w), kb.normalize_text(r))
        bucket = per_scope_raw[scope]
        if idkey in bucket:
            bucket[idkey] = _merge_rec(bucket[idkey], rec)
        else:
            bucket[idkey] = copy.deepcopy(rec)
    result: dict[str, list[dict[str, Any]]] = {}
    for scope, bucket in sorted(per_scope_raw.items()):
        plan = kb.plan_import({f"{r['mode']}|{r['wrong']}|{r['right']}": r for r in bucket.values()})
        rows = []
        for rec in plan["rows"].values():
            rows.append(rec)
        for c in plan.get("conflicts") or []:
            conflicts_pre.append({"scope": scope, **c})
        result[scope] = sorted(rows, key=lambda r: (r["mode"], kb.normalize_text(r["wrong"]), r["right"]))
    return result, {"prePlanConflicts": len(conflicts_pre), "prePlanConflictSample": conflicts_pre[:40]}


def _rec_with_present(rec: dict[str, Any]) -> str:
    return json.dumps(rec, ensure_ascii=False, sort_keys=True, default=str)


def _write_preserve_imported(conn: sqlite3.Connection, key: str, rec: dict[str, Any]) -> None:
    row = conn.execute("SELECT imported_at FROM candidates WHERE candidate_key=?", (key,)).fetchone()
    kb._write_row(conn, key, rec, imported_at=(row[0] if row else None))


# ---------------------------------------------------------------------------
# Wiki page builders (pure data -> list of page specs, idempotent upsert)
# ---------------------------------------------------------------------------

def build_wiki_specs(
    repo: Path,
    scope_stats: dict[str, dict[str, Any]],
    sidecar_files: list[dict[str, Any]],
    pretrain_sidecar_only: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    specs: list[dict[str, Any]] = []
    max_chars = 9500
    # 1. Official entity pages from engine _kb_view
    try:
        engine_src = repo / "engine" / "src"
        added_sys = str(engine_src) not in sys.path
        if added_sys:
            sys.path.insert(0, str(engine_src))
        from calib_core.kb import _kb_view  # type: ignore

        view = _kb_view()
        if added_sys and str(engine_src) in sys.path:
            sys.path.remove(str(engine_src))
    except Exception:
        view = {}
    grouped: dict[tuple[str, str], list[str]] = collections.defaultdict(list)
    for canonical, ent in sorted(view.items(), key=lambda kv: str(kv[0])):
        canonical = str(canonical or "").strip()
        if not canonical:
            continue
        modes = [str(m) for m in (ent.get("modes") or [])]
        non_generic = [m for m in modes if m not in ("bi", "gachasame", "fix-en", "react")]
        mode = non_generic[0] if non_generic else (modes[0] if modes else "bi")
        scope = _entity_scope(ent, mode)
        cat_full = str(ent.get("category") or "其它词条")
        group = cat_full.split("/")[0] if cat_full else "其它词条"
        parts = [f"- **{canonical}**"]
        langs = []
        if ent.get("en"):
            langs.append(f"英：{ent['en']}")
        if ent.get("ja"):
            langs.append(f"日：{ent['ja']}")
        if ent.get("ko"):
            langs.append(f"韩：{ent['ko']}")
        if langs:
            parts.append("（" + "｜".join(langs) + "）")
        aliases = [str(a) for a in (ent.get("aliases") or []) if a]
        if aliases:
            parts.append(f"｜别名：{'、'.join(aliases[:6])}")
        if ent.get("parent"):
            parts.append(f"｜上位：{ent['parent']}")
        line = "".join(parts)
        note = str(ent.get("note") or "").strip()
        if note:
            line += f" —— {note[:180]}"
        grouped[(scope, group)].append(line)

    for (scope, group), lines in sorted(grouped.items()):
        pages_lines: list[list[str]] = []
        cur: list[str] = []
        cur_chars = 0
        for ln in lines:
            if cur and cur_chars + len(ln) + 1 > max_chars:
                pages_lines.append(cur)
                cur, cur_chars = [], 0
            cur.append(ln)
            cur_chars += len(ln) + 1
        if cur:
            pages_lines.append(cur)
        for idx, chunk in enumerate(pages_lines, 1):
            suffix = f"（{cn_num(idx)}）" if len(pages_lines) > 1 else ""
            title = f"{lib.display_name(scope)} {group} 官方词条{suffix}"
            content = (
                f"本页整理自校准引擎内置官方实体库（engine/src/calib_core/data/entities*.py 投影），"
                f"scope=`{scope}`，分类={group}。仅作名词官方写法与多语言对照参考，最终用词由模型结合片源语境判断。\n\n"
                + "\n".join(chunk)
                + "\n"
            )
            specs.append({
                "scope": scope, "title": title, "category": lib.normalize_category(group, "其它"),
                "summary": f"{lib.display_name(scope)} {group} 官方词条对照（{len(chunk)} 条）",
                "tags": [lib.display_name(scope), group, "官方词条"],
                "content": content, "migrated_from": "engine:calib_core._kb_view",
            })

    # 2. Sidecar index pages per scope
    sc_by_scope: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for f in sidecar_files:
        sc_by_scope[f["scope"]].append(f)
    for scope, files in sorted(sc_by_scope.items()):
        chunks: list[list[dict[str, Any]]] = []
        cur: list[dict[str, Any]] = []
        cur_chars = 0
        for f in sorted(files, key=lambda x: x["file"]):
            llen = 220
            if cur and cur_chars + llen > max_chars:
                chunks.append(cur)
                cur, cur_chars = [], 0
            cur.append(f)
            cur_chars += llen
        if cur:
            chunks.append(cur)
        for idx, chunk in enumerate(chunks, 1):
            suffix = f"（{cn_num(idx)}）" if len(chunks) > 1 else ""
            title = f"{lib.display_name(scope)} 历史终稿侧车索引{suffix}"
            lines = [
                f"本 scope（`{scope}`）归档的历史人工终稿侧车（存于 kb/sidecars/{scope}.sqlite，原文件在 data/calib_sidecars/）。",
                "可用 `kb_lookup` 的可选参数 `sidecar`（如 `{\"file\": \"文件名\", \"cueIndexes\": [1,2], \"limit\": 20}`）按文件与 cue 序号精确取回整行终稿作为参考。",
                "",
            ]
            for f in chunk:
                lines.append(
                    f"- `{f['file']}`（mode={f.get('mode') or '-'}）：{f['rowCount']} 条，首末 {f['declared'][1]}~{f['declared'][2]}，"
                    f"sha256={f['sha256'][:16]}…；片源 {f.get('sourceName') or '未标注'}"
                )
            specs.append({
                "scope": scope, "title": title, "category": lib.normalize_category("资料索引", "其它"),
                "summary": f"{lib.display_name(scope)} 历史侧车文件索引（{len(files)} 份中的 {len(chunk)} 份）",
                "tags": [lib.display_name(scope), "侧车索引", "历史终稿"],
                "content": "\n".join(lines) + "\n", "migrated_from": "data/calib_sidecars",
            })

    # 3. sidecar_only risk reference pages
    for scope, items in sorted(pretrain_sidecar_only.items()):
        if not items:
            continue
        lines = [
            "以下词条来自预训练实体表 `entities_pretrain_20261220.py`，原表标注 risk=`sidecar_only`（高歧义通用词/短词，原片逐 cue 人工处理，严禁入全局裸替换键）。",
            "本页只作特定作品语境下的核对参考，不是自动替换规则。",
            "",
        ]
        for it in sorted(items, key=lambda x: x["official"]):
            lines.append(
                f"- 作品「{it['work']}」官方「{it['official']}」：候选错形 {json.dumps(it['wrongCandidates'], ensure_ascii=False)}"
                + (f"（{it['note']}）" if it.get("note") else "")
            )
        title = f"{lib.display_name(scope)} 高风险语境限定词参考（禁裸键）"
        specs.append({
            "scope": scope, "title": title, "category": lib.normalize_category("语境参考", "其它"),
            "summary": f"{lib.display_name(scope)} sidecar_only 风险词条说明（{len(items)} 项）",
            "tags": [lib.display_name(scope), "语境参考", "sidecar_only"],
            "content": "\n".join(lines) + "\n", "migrated_from": "entities_pretrain_20261220.py#sidecar_only",
        })

    # 4. Project overview page
    overview_lines = [
        "本页说明历史校准资产补齐后的双库结构与各 scope 规模（由历史数据补齐脚本生成）。",
        "",
        "## 结构",
        "- 校准库词条：`kb/calib/<scope>/calib.sqlite`（`candidates` 表，错形→正形，`kb_lookup` 按 `mode` 或可选参数 `scope` 检索）。",
        "- 侧车终稿：`kb/sidecars/<scope>.sqlite`（`sidecar_files` + `sidecar_rows` 表，按侧车文件名与 cue 序号存整行终稿，可用 `kb_lookup` 的 `sidecar` 参数精确查询；原 TSV 保留在 `data/calib_sidecars/`）。",
        "- 知识库：`kb/wiki/<scope>/<分类>/<标题>.md` + 每 scope `wiki.sqlite` 搜索索引（`wiki_search` / `wiki_get` 检索）。",
        "- rejected/pending 与 sidecar_only 词条未激活进 `candidates`：rejected/pending 原件保留于原快照/zip 及备份清单，sidecar_only 以说明页形式收入知识库。",
        "",
        "## 本次补齐统计",
        "| scope | 名称 | 校准词条 | confirmed | candidate | 侧车文件 | 侧车行数 |",
        "|---|---|---:|---:|---:|---:|---:|",
    ]
    for sc in sorted(scope_stats):
        st = scope_stats[sc]
        sfiles = sc_by_scope.get(sc, [])
        overview_lines.append(
            f"| `{sc}` | {lib.display_name(sc)} | {st['final']} | {st['confirmed']} | {st['candidate']} | {len(sfiles)} | {sum(f['rowCount'] for f in sfiles)} |"
        )
    specs.append({
        "scope": "project/hermes-calib", "title": "历史校准资产迁移总览", "category": "项目笔记",
        "summary": "各 scope 校准库词条、侧车终稿库与知识库分卷的结构和规模总览",
        "tags": ["项目笔记", "历史资产", "双库"], "content": "\n".join(overview_lines) + "\n",
        "migrated_from": "tools/kb/backfill_history_kb.py",
    })
    return specs


def apply_wiki_specs(repo: Path, specs: list[dict[str, Any]]) -> dict[str, Any]:
    root_arg = str(repo)
    created = updated = unchanged = 0
    for spec in specs:
        existing = wiki.get_page(root_arg, title=spec["title"], scope=spec["scope"])
        if (
            existing is not None
            and str(existing.get("content") or "").strip() == spec["content"].strip()
            and str(existing.get("summary") or "") == spec["summary"]
        ):
            unchanged += 1
            continue
        res = wiki.upsert_page(
            root_arg, title=spec["title"], content=spec["content"], scope=spec["scope"],
            category=spec["category"], summary=spec["summary"], tags=spec["tags"],
            source_type="manual", migrated_from=spec["migrated_from"], replace=True,
        )
        if res.get("action") == "created":
            created += 1
        else:
            updated += 1
    return {"total": len(specs), "created": created, "updated": updated, "unchanged": unchanged}


# ---------------------------------------------------------------------------
# Full inventory
# ---------------------------------------------------------------------------

def inventory(repo: Path, *, include_subrepo: bool = True) -> dict[str, Any]:
    block, retired = load_block_and_retired(repo)
    modes_info = load_modes_ast(repo)
    sc_modes = sidecar_mode_map(modes_info)

    # 1. Sidecars
    sidecar_dir = repo / "data" / "calib_sidecars"
    sidecars: list[dict[str, Any]] = []
    for p in sorted(sidecar_dir.glob("*.tsv")):
        info = parse_sidecar(p)
        b = p.name.lower()
        mm = sc_modes.get(b, {})
        scope = sidecar_scope_for(p.name)
        # Prefer specific game mode over generic 'bi' from legacy _RERUN
        mode = mm.get("mode") or lib.scope_for_mode(scope)
        if scope == "wuthering-waves" and mode == "bi" and mm.get("mode") == "bi":
            pass
        sidecars.append({
            "file": p.name, "scope": scope, "mode": mode, "title": mm.get("title") or p.stem,
            "sourceName": mm.get("sourceName") or "",
            "declared": info["declared"], "signatureMatches": info["signatureMatches"],
            "rowCount": info["rowCount"], "sha256": info["sha256"],
            "headerLines": info["headerLines"], "rows": info["rows"], "path": p,
        })
    # Cross-check zip / manifest sidecars (report only; never overwrite local TSVs)
    manifest_p = repo / "tools" / "library-manifest.json"
    manifest_hashes = read_json(manifest_p).get("sidecars", {}) if manifest_p.is_file() else {}
    sha_mismatches_manifest = []
    for s in sidecars:
        mh = (manifest_hashes.get(s["file"]) or {}).get("sha256")
        if mh and mh != s["sha256"]:
            sha_mismatches_manifest.append({"file": s["file"], "local": s["sha256"], "manifest": mh})

    zip_missing_sidecars = []
    zip_cands: dict[str, Any] = {}
    zip_path = repo / "视频工具箱-校准库-v4.26.1.zip"
    if zip_path.is_file():
        with zipfile.ZipFile(zip_path) as zf:
            local_names = {p.name.lower() for p in sidecar_dir.glob("*.tsv")}
            for name in zf.namelist():
                base = os.path.basename(name)
                if base.endswith(".tsv") and base.lower() not in local_names:
                    zip_missing_sidecars.append(base)
                if name.endswith("subtitle_learned_kb.json"):
                    zip_cands = json.loads(zf.read(name).decode("utf-8-sig"))

    # 2. Term sources
    raw_items: list[tuple[str, dict[str, Any], str]] = []
    excluded: list[dict[str, Any]] = []
    sources_report: dict[str, Any] = {}

    # Existing DB baseline
    existing_total = 0
    for p in lib.discover_calib_dbs(repo):
        existing_total += len(kb.export_candidates(p))
    sources_report["existingSqliteRows"] = existing_total

    # pre-merge snapshots + root legacy JSON files
    snap_dir = repo / "userData" / "backups" / "pre-merge-20270101-105435" / "main"
    snap_files = []
    if snap_dir.is_dir():
        snap_files = sorted(p for p in snap_dir.glob("subtitle_learned_kb.json*") if p.is_file())
    for p in snap_files:
        d = read_json(p)
        acc, skp = _collect_json_candidates(raw_items, excluded, d, source=f"snapshot:{p.name}")
        sources_report[p.name] = {"sha256": sha256_file(p), "candidatesInJson": len(d.get("candidates") or {}), "accepted": acc, "excludedOrInvalid": skp}

    # Base sync JSON
    base_json = repo / "data" / "calib_sync_kb_base.json"
    if base_json.is_file():
        d = read_json(base_json)
        acc, skp = _collect_json_candidates(raw_items, excluded, d, source="base:calib_sync_kb_base.json")
        sources_report["calib_sync_kb_base.json"] = {"sha256": sha256_file(base_json), "candidatesInJson": len(d.get("candidates") or {}), "accepted": acc, "excludedOrInvalid": skp}

    # Zip JSON
    if zip_cands:
        acc, skp = _collect_json_candidates(raw_items, excluded, zip_cands, source="zip:v4.26.1-subtitle_learned_kb.json")
        sources_report["zipSubtitleLearnedKb"] = {"candidatesInJson": len(zip_cands.get("candidates") or {}), "accepted": acc, "excludedOrInvalid": skp}

    # Sync ops
    sources_report["syncOps"] = _collect_sync_ops(raw_items, repo, block, retired)

    # Subrepo pre-kb-split diff check
    if include_subrepo and DEFAULT_SUBREPO_PRE.is_dir():
        sub_stats = {}
        for fname in ("subtitle_learned_kb.json", "kb-pre-sqlite-backup.json"):
            p = DEFAULT_SUBREPO_PRE / fname
            if p.is_file():
                d = read_json(p)
                acc, skp = _collect_json_candidates(raw_items, excluded, d, source=f"subrepo-pre:{fname}")
                sub_stats[fname] = {"candidatesInJson": len(d.get("candidates") or {}), "accepted": acc, "excludedOrInvalid": skp}
        sqlite_p = DEFAULT_SUBREPO_PRE / "calib_kb.sqlite"
        if sqlite_p.is_file():
            recs = kb.export_candidates(sqlite_p)
            d = {"candidates": recs}
            acc, skp = _collect_json_candidates(raw_items, excluded, d, source="subrepo-pre:calib_kb.sqlite")
            sub_stats["calib_kb.sqlite"] = {"candidatesInJson": len(recs), "accepted": acc, "excludedOrInvalid": skp}
        sources_report["subrepoPreSplit"] = sub_stats

    # Official refs TSV
    sources_report["officialRefsTsv"] = _collect_refs_tsv(repo, raw_items)

    # Engine term tables + pretrain entities
    pretrain_sidecar_only: dict[str, list[dict[str, Any]]] = {}
    term_stats = _collect_engine_terms(repo, raw_items, pretrain_sidecar_only, block, retired)
    sources_report["engineTermTables"] = term_stats

    # KB view incremental variants
    sources_report["engineKbViewVariants"] = _collect_kb_view_variants(repo, raw_items, block, retired)

    # Group by scope and plan deterministic merge
    scoped_planned, plan_summary = group_scope_items(raw_items)
    scope_stats: dict[str, dict[str, Any]] = {}
    db_conflicts_all: list[dict[str, Any]] = []
    all_scopes = sorted(set(scoped_planned) | set(lib.discover_calib_scopes(repo)))
    for scope in all_scopes:
        planned = scoped_planned.get(scope, [])
        db_path = lib.calib_db_for_scope(scope, repo)
        st = upsert_rows_in_scope_dry(db_path, scope, planned)
        st["plannedInput"] = len(planned)
        scope_stats[scope] = st
        db_conflicts_all.extend(st.get("_conflicts", []))

    # Precompute wiki specs from simulated scope stats
    sidecars_meta = [{k: v for k, v in s.items() if k not in ("rows", "path")} for s in sidecars]
    wiki_specs = build_wiki_specs(repo, scope_stats, sidecars_meta, pretrain_sidecar_only)
    wiki_scope_counts: dict[str, int] = collections.Counter(sp["scope"] for sp in wiki_specs)
    wiki_chars_total = sum(len(sp["content"]) for sp in wiki_specs)

    report = {
        "sources": sources_report,
        "excludedSummary": dict(collections.Counter(e["status"] for e in excluded)),
        "excludedSamples": excluded[:40],
        "excludedTotal": len(excluded),
        "prePlan": plan_summary,
        "scopePlanned": {k: {kk: vv for kk, vv in v.items() if kk != "_conflicts"} for k, v in scope_stats.items()},
        "dbConflictsSummary": {
            "count": len(db_conflicts_all),
            "sample": db_conflicts_all[:60],
            "allItems": db_conflicts_all,
        },
        "sidecars": {
            "fileCount": len(sidecars),
            "rowCount": sum(s["rowCount"] for s in sidecars),
            "byScope": _sidecar_by_scope(sidecars_meta),
            "signatureMismatchFiles": [s["file"] for s in sidecars if not s["signatureMatches"]],
            "shaMismatchWithManifest": sha_mismatches_manifest,
            "missingInLocalFromZip": zip_missing_sidecars,
            "files": sidecars_meta,
        },
        "wikiPlanned": {"pages": len(wiki_specs), "chars": wiki_chars_total, "pagesByScope": dict(wiki_scope_counts)},
        "pretrainSidecarOnlyCount": sum(len(v) for v in pretrain_sidecar_only.values()),
    }
    return {
        "report": report,
        "scopedPlanned": scoped_planned,
        "sidecars": sidecars,
        "wikiSpecs": wiki_specs,
        "excluded": excluded,
        "dbConflicts": db_conflicts_all,
        "pretrainSidecarOnly": pretrain_sidecar_only,
    }


def upsert_rows_in_scope_dry(db_path: Path, scope: str, planned: list[dict[str, Any]]) -> dict[str, Any]:
    return _apply_or_simulate_scope(db_path, scope, planned, apply=False)


def upsert_rows_in_scope_real(db_path: Path, scope: str, planned: list[dict[str, Any]]) -> dict[str, Any]:
    return _apply_or_simulate_scope(db_path, scope, planned, apply=True)


def _apply_or_simulate_scope(db_path: Path, scope: str, planned: list[dict[str, Any]], *, apply: bool) -> dict[str, Any]:
    existing: dict[str, dict[str, Any]] = {}
    if db_path.is_file():
        existing = kb.export_candidates(db_path)
    by_norm: dict[tuple[str, str], list[tuple[str, dict[str, Any]]]] = collections.defaultdict(list)
    for k, r in existing.items():
        by_norm[(str(r.get("mode") or ""), kb.normalize_text(str(r.get("wrong") or "")))].append((k, r))

    result_rows: dict[str, dict[str, Any]] = copy.deepcopy(existing)
    changed_keys: dict[str, dict[str, Any]] = {}
    new_keys = 0
    db_conflicts: list[dict[str, Any]] = []

    new_by_norm: dict[tuple[str, str], list[str]] = collections.defaultdict(list)

    def _mark(key: str, val: dict[str, Any]) -> None:
        if key not in existing and key not in result_rows:
            new_by_norm[(str(val.get("mode") or ""), kb.normalize_text(str(val.get("wrong") or "")))].append(key)
        result_rows[key] = val
        if key not in existing or _rec_with_present(existing[key]) != _rec_with_present(val):
            changed_keys[key] = val
        else:
            changed_keys.pop(key, None)

    for rec in planned:
        rec = copy.deepcopy(rec)
        w, r, mode = str(rec["wrong"]), str(rec["right"]), str(rec["mode"])
        wn, rn = kb.normalize_text(w), kb.normalize_text(r)
        key = f"{mode}|{w}"
        group = [(k, result_rows[k]) for k, _r in by_norm.get((mode, wn), []) if k in result_rows]
        extra_keys = new_by_norm.get((mode, wn), [])
        group.extend((k, result_rows[k]) for k in extra_keys if k in result_rows)

        exact = result_rows.get(key)
        if exact is not None and kb.normalize_text(str(exact.get("right") or "")) == rn:
            merged = _merge_rec(exact, rec)
            merged["mode"], merged["wrong"], merged["right"] = mode, w, r
            _mark(key, merged)
            continue
        same = [it for it in group if kb.normalize_text(str(it[1].get("right") or "")) == rn]
        if same:
            target_key, prev = same[0]
            merged = _merge_rec(prev, rec)
            merged["mode"] = mode
            _mark(target_key, merged)
            continue
        if group:
            winner_key, winner_base = max(group, key=lambda it: kb.record_priority(it[0], it[1]))
            winner_rec = copy.deepcopy(winner_base)
            alts = dict(winner_base.get("alts") or {})
            if r and kb.normalize_text(r) != kb.normalize_text(str(winner_base.get("right") or "")):
                alts[r] = max(int(alts.get(r) or 0), int(rec.get("count") or 1))
            merged = _merge_rec(winner_base, rec)
            for kk, vv in winner_rec.items():
                if kk not in ("alts", "imported_from"):
                    merged[kk] = copy.deepcopy(vv)
            merged["alts"] = dict(sorted(alts.items()))
            merged["imported_from"] = sorted({str(x) for x in list(winner_base.get("imported_from") or []) + list(rec.get("imported_from") or [])})
            _mark(winner_key, merged)
            db_conflicts.append({
                "scope": scope, "mode": mode, "wrong": w,
                "keptRight": winner_base.get("right"), "otherRight": r,
                "keptStatus": winner_base.get("status"), "incomingStatus": rec.get("status"),
            })
            continue
        result_rows[key] = rec
        by_norm[(mode, wn)].append((key, rec))
        new_by_norm[(mode, wn)].append(key)
        changed_keys[key] = rec
        new_keys += 1

    new_total = sum(1 for k in changed_keys if k not in existing)
    touched_total = sum(1 for k in changed_keys if k in existing)

    if apply and (not db_path.is_file() or changed_keys):
        db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = kb.connect(db_path, timeout=10.0)
        try:
            kb.init_schema(conn)
            conn.execute("BEGIN IMMEDIATE")
            for k, rec in sorted(changed_keys.items()):
                _write_preserve_imported(conn, k, rec)
            kb.refresh_meta(conn)
            conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:
                pass
            raise
        finally:
            conn.close()

    final_statuses = collections.Counter(str(r.get("status") or "candidate") for r in result_rows.values())
    return {
        "existing": len(existing),
        "final": len(result_rows),
        "netNewKeys": new_total,
        "existingRowsUpdated": touched_total,
        "insertedThisPlanned": new_total,
        "confirmed": final_statuses.get("confirmed", 0),
        "candidate": final_statuses.get("candidate", 0),
        "otherStatus": sum(v for k, v in final_statuses.items() if k not in ("confirmed", "candidate")),
        "dbConflictsCount": len(db_conflicts),
        "_conflicts": db_conflicts,
    }


def _sidecar_by_scope(meta: list[dict[str, Any]]) -> list[dict[str, Any]]:
    agg: dict[str, dict[str, int]] = collections.defaultdict(lambda: {"files": 0, "rows": 0})
    for m in meta:
        agg[m["scope"]]["files"] += 1
        agg[m["scope"]]["rows"] += int(m["rowCount"])
    return [{"scope": sc, "name": lib.display_name(sc), **agg[sc]} for sc in sorted(agg)]


def render_dry_md(report: dict[str, Any]) -> str:
    lines = [
        "# 历史校准数据补齐·试算差异报告（dry-run，未改库）",
        "",
        f"- 校准词条库现有 scope 行合计：{report['sources']['existingSqliteRows']}",
        f"- 计划涉及校准 scope 数：{len(report['scopePlanned'])}（其中含非零库新建的以 netNewKeys>0 为准）",
        f"- 侧车：{report['sidecars']['fileCount']} 份 / {report['sidecars']['rowCount']} 行；签名不符 {len(report['sidecars']['signatureMismatchFiles'])} 份；与 manifest sha256 不符 {len(report['sidecars']['shaMismatchWithManifest'])} 份；zip 中有而本地缺失 {len(report['sidecars']['missingInLocalFromZip'])} 份。",
        f"- 被隔离的 rejected/pending 历史候选：{report['excludedTotal']} 条（{json.dumps(report['excludedSummary'], ensure_ascii=False)}）。",
        f"- sidecar_only 高风险词（只写知识库说明页，不进词条表）：{report['pretrainSidecarOnlyCount']} 组。",
        f"- 同 (scope, mode, 错形) 不同正形数据库冲突（保留高优先级目标并记入 alts，绝不覆盖原 confirmed）：{report['dbConflictsSummary']['count']} 条。",
        f"- 计划生成/更新知识库页：{report['wikiPlanned']['pages']} 页（约 {report['wikiPlanned']['chars']} 字）。",
        "",
        "## 各 scope 试算结果",
        "",
        "| scope | 名称 | 现有 | 本次净新增 key | 更新已有行 | 落库后合计 | confirmed | candidate | db 冲突 |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for sc, st in sorted(report["scopePlanned"].items()):
        lines.append(
            f"| `{sc}` | {lib.display_name(sc)} | {st['existing']} | {st['netNewKeys']} | {st['existingRowsUpdated']} | {st['final']} | {st['confirmed']} | {st['candidate']} | {st['dbConflictsCount']} |"
        )
    lines += ["", "## 侧车分布", "", "| scope | 文件数 | 行数 |", "|---|---:|---:|"]
    for row in report["sidecars"]["byScope"]:
        lines.append(f"| `{row['scope']}`（{row['name']}） | {row['files']} | {row['rows']} |")
    lines += [
        "",
        "## 数据来源核对",
        "",
        "```json",
        json.dumps({k: v for k, v in report["sources"].items() if k != "engineTermTables"}, ensure_ascii=False, indent=2),
        "```",
        "",
        "## 引擎 `_TERMS` 表过滤明细",
        "",
        "| 表 | scope | 表大小 | 接纳 | 过滤 |",
        "|---|---|---:|---:|---|",
    ]
    for nm, st in report["sources"]["engineTermTables"].items():
        lines.append(f"| `{nm}` | `{st['scope']}` | {st['tableSize']} | {st['accepted']} | `{json.dumps(st['filtered'], ensure_ascii=False)}` |")
    lines.append("")
    return "\n".join(lines)


def apply_backfill(
    repo: Path,
    inv: dict[str, Any],
    *,
    excluded_archive_dir: Path | None = None,
) -> dict[str, Any]:
    sidecars = inv["sidecars"]
    # 1. Sidecar DBs
    sidecar_results = []
    for s in sidecars:
        res = sstore.upsert_sidecar_file(
            s["scope"], file=s["file"], rows=s["rows"], sha256=s["sha256"], root=repo,
            mode=s["mode"], title=s["title"],
            declared_cues=int(s["declared"][0]), first_cue=int(s["declared"][1]), last_cue=int(s["declared"][2]),
            source_name=s["sourceName"], note="; ".join(s["headerLines"][:2]),
        )
        sidecar_results.append(res)

    # 2. Calibration scope DBs
    scope_stats: dict[str, dict[str, Any]] = {}
    for scope, planned in sorted(inv["scopedPlanned"].items()):
        db_path = lib.calib_db_for_scope(scope, repo)
        st = upsert_rows_in_scope_real(db_path, scope, planned)
        st.pop("_conflicts", None)
        scope_stats[scope] = st

    # 3. Wiki pages (with updated scope stats)
    sc_meta = [{k: v for k, v in s.items() if k not in ("rows", "path")} for s in sidecars]
    wiki_specs = build_wiki_specs(repo, scope_stats, sc_meta, inv["pretrainSidecarOnly"])
    wiki_res = apply_wiki_specs(repo, wiki_specs)

    if excluded_archive_dir is not None:
        excluded_archive_dir.mkdir(parents=True, exist_ok=True)
        (excluded_archive_dir / "excluded-rejected-pending.json").write_text(
            json.dumps({"count": len(inv["excluded"]), "items": inv["excluded"]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        (excluded_archive_dir / "db-conflicts.json").write_text(
            json.dumps({"count": len(inv["dbConflicts"]), "items": inv["dbConflicts"]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    # 4. Update library-manifest.json metadata (keep sourceBaseline & migration intact)
    manifest_path = repo / "tools" / "library-manifest.json"
    if manifest_path.is_file():
        manifest = read_json(manifest_path)
        lk = manifest.setdefault("learnedKb", {})
        scopes_info = []
        total_c = total_conf = total_bytes = 0
        for p in lib.discover_calib_dbs(repo):
            sc = lib.scope_of_calib_db(p, repo)
            st = kb.get_stats(p)
            scopes_info.append({"scope": sc, "rel": p.relative_to(repo).as_posix(), "candidates": st["candidates"], "confirmed": st["confirmed"], "fingerprint": st["fingerprint"], "bytes": st["dbBytes"]})
            total_c += int(st["candidates"])
            total_conf += int(st["confirmed"])
            total_bytes += int(st["dbBytes"])
        merged = kb.aggregate_export(repo)
        lk["candidateDb"] = {
            "path": "kb/calib/**/calib.sqlite",
            "scopes": [{k: s[k] for k in ("scope", "rel")} for s in scopes_info],
            "perScope": scopes_info,
            "schemaVersion": 1,
            "candidates": len(merged),
            "confirmed": sum(1 for r in merged.values() if r.get("status") == "confirmed"),
            "candidatesFingerprint": kb.compute_fingerprint(merged),
            "bytes": total_bytes,
        }
        wst = wiki.page_stats(repo)
        lk["wiki"] = {"root": "kb/wiki", "pages": wst["pages"], "chars": wst["chars"], "scopes": sorted(wst["scopes"].keys())}
        lk["historyBackfill"] = {
            "at": kb.now_iso(),
            "script": "tools/kb/backfill_history_kb.py",
            "report": "docs/kb-history-backfill-2027-01-01.md",
        }
        manifest.setdefault("stats", {})["sidecarCount"] = len(list((repo / "data" / "calib_sidecars").glob("*.tsv")))
        manifest["stats"]["calibScopeCount"] = len(scopes_info)
        manifest["stats"]["sidecarSqliteCount"] = len(sstore.discover_sidecar_dbs(repo))
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return {
        "sidecarUpserted": sum(1 for r in sidecar_results if r["action"] == "upserted"),
        "sidecarSkippedSameHash": sum(1 for r in sidecar_results if r["action"] == "skipped_same_hash"),
        "scopeStats": scope_stats,
        "wiki": wiki_res,
        "sidecarDbStats": sstore.stats(repo),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", default=str(ROOT), help="主仓根目录")
    ap.add_argument("--dry-run", action="store_true", help="只读试算（默认）")
    ap.add_argument("--apply", action="store_true", help="正式写库并写知识库分卷")
    ap.add_argument("--no-subrepo", action="store_true", help="不读取分仓 pre-kb-split 历史备份")
    ap.add_argument("--out-dir", default="", help="试算报告输出目录（默认 <root>/docs）")
    ap.add_argument("--archive-dir", default="", help="rejected/pending 与冲突清单归档目录")
    args = ap.parse_args(argv)

    repo = Path(args.root).resolve()
    # 显式指定 root 时清理外部 VT_KB_ROOT 干扰，保证写入目标仓库内 kb/
    os.environ.pop("VT_KB_ROOT", None)
    out_dir = Path(args.out_dir).resolve() if args.out_dir else repo / "docs"
    out_dir.mkdir(parents=True, exist_ok=True)

    inv = inventory(repo, include_subrepo=not args.no_subrepo)
    (out_dir / "kb-history-backfill-plan-report.json").write_text(
        json.dumps(inv["report"], ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (out_dir / "kb-history-backfill-plan-report.md").write_text(render_dry_md(inv["report"]), encoding="utf-8")
    print(json.dumps({
        "mode": "apply" if args.apply else "dry-run",
        "planReport": str(out_dir / "kb-history-backfill-plan-report.md"),
        "scopePlannedCount": len(inv["report"]["scopePlanned"]),
        "netNewKeysTotal": sum(st["netNewKeys"] for st in inv["report"]["scopePlanned"].values()),
        "sidecars": inv["report"]["sidecars"]["fileCount"],
        "sidecarRows": inv["report"]["sidecars"]["rowCount"],
        "wikiPagesPlanned": inv["report"]["wikiPlanned"]["pages"],
        "dbConflicts": inv["report"]["dbConflictsSummary"]["count"],
        "excluded": inv["report"]["excludedTotal"],
    }, ensure_ascii=False))

    if args.apply:
        archive_dir = Path(args.archive_dir).resolve() if args.archive_dir else repo / "userData" / "backups" / f"history-backfill-archive-{kb.now_iso().replace(':', '-')}"
        apply_res = apply_backfill(repo, inv, excluded_archive_dir=archive_dir)
        print(json.dumps({"applyResult": apply_res}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
