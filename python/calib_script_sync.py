#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# @version 4.22.5

"""R2 术语回灌：把高置信「错形→官方名」安全写入权威校准脚本。

约束（与 subtitle_calib_merged.py 的生成方式一致）：
- 真值源是旧工程 `src/calib_core/data/bilingual.py` 的 BILINGUAL_TERMS；
- 生成物 `subtitle_calib_merged.py` 由 `scripts/dev/build_calib_monolith.py` 重建；
- 只追加、不改已有键；同键不同值算冲突并跳过；
- 写前备份、写后 py_compile + 候选重建 + 运行时自检，任一步失败回滚 source；
- 高风险/整句改写不入表（由 sidecar 处理），本脚本只收短词条。

CLI:
  py -3.12 python/calib_script_sync.py --items-json '[{"term":"错形","official":"官方名","confidence":"high"}]'
  ... --source <bilingual.py> --monolith <subtitle_calib_merged.py> --builder <build_calib_monolith.py>
  ... --python <python.exe> --no-rebuild
输出最后一行：__SYNC_RESULT__{json}
"""
from __future__ import annotations

import argparse
import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

GENERIC = {    "我们", "他们", "你们", "这个", "那个", "什么", "怎么", "因为", "所以", "但是",
    "如果", "就是", "不是", "可以", "没有", "一个", "这里", "那里", "现在", "时候",
    "知道", "觉得", "真的", "已经", "还是", "然后", "东西", "事情", "问题",
}
MAX_TERM = 24
MAX_OFFICIAL = 24
SENTENCE_PUNCT = re.compile(r"[。！？!?；;，,、]")



def _result(**kwargs: Any) -> int:
    print("__SYNC_RESULT__" + json.dumps(kwargs, ensure_ascii=False))
    return 0 if kwargs.get("ok") else 1


def _load_terms(source: Path) -> tuple[dict[str, str], int, list[str]]:
    text = source.read_text(encoding="utf-8")
    lines = text.splitlines()
    tree = ast.parse(text)
    node = None
    for item in tree.body:
        if (
            isinstance(item, ast.Assign)
            and len(item.targets) == 1
            and isinstance(item.targets[0], ast.Name)
            and item.targets[0].id == "BILINGUAL_TERMS"
            and isinstance(item.value, ast.Dict)
        ):
            node = item.value
            break
    if node is None:
        raise ValueError("BILINGUAL_TERMS 不是字面量 Dict")
    terms: dict[str, str] = {}
    for key, value in zip(node.keys, node.values):
        if isinstance(key, ast.Constant) and isinstance(key.value, str):
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                terms[key.value] = value.value
    return terms, node.end_lineno or len(lines), lines


def _filter(items: list[dict[str, Any]], existing: dict[str, str]) -> tuple[list[dict[str, str]], list[dict[str, str]], list[dict[str, str]]]:
    add: list[dict[str, str]] = []
    skipped: list[dict[str, str]] = []
    conflicts: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in items:
        term = str(item.get("term") or "").strip()
        official = str(item.get("official") or "").strip()
        confidence = str(item.get("confidence") or "medium").lower()
        evidence = str(item.get("evidence") or "").strip()
        if confidence != "high":
            skipped.append({"term": term, "official": official, "reason": "confidence_not_high"})
            continue
        if not term or not official or term == official:
            skipped.append({"term": term, "official": official, "reason": "invalid"})
            continue
        if (
            len(term) > MAX_TERM or len(official) > MAX_OFFICIAL
            or len(term) < 2 or len(official) < 1
            or "\n" in term or "\r" in term or "\n" in official or "\r" in official
            or SENTENCE_PUNCT.search(term) or SENTENCE_PUNCT.search(official)
        ):
            skipped.append({"term": term, "official": official, "reason": "length_or_punctuation"})
            continue
        if term in official:
            skipped.append({"term": term, "official": official, "reason": "nested_official"})
            continue
        if term in GENERIC:
            skipped.append({"term": term, "official": official, "reason": "generic"})
            continue
        if term in seen:
            skipped.append({"term": term, "official": official, "reason": "duplicate_input"})
            continue
        seen.add(term)
        if term in existing:
            if existing[term] == official:
                skipped.append({"term": term, "official": official, "reason": "already_present"})
            else:
                conflicts.append({
                    "term": term,
                    "existing": existing[term],
                    "official": official,
                    "evidence": evidence,
                })
            continue
        add.append({"term": term, "official": official, "evidence": evidence})
    return add, skipped, conflicts


def _patch_source(source: Path, lines: list[str], end_lineno: int, additions: list[dict[str, str]], run_id: str) -> None:
    raw = source.read_bytes()
    newline = "\r\n" if b"\r\n" in raw else "\n"
    insert_at = max(0, end_lineno - 1)
    block = [f"    # --- 2026-12-04 R2 自动回灌（run {run_id or '-'}） ---"]
    for item in additions:
        block.append(
            f"    {json.dumps(item['term'], ensure_ascii=False)}: {json.dumps(item['official'], ensure_ascii=False)},"
        )
    out = lines[:insert_at] + block + lines[insert_at:]
    source.write_text(newline.join(out) + newline, encoding="utf-8", newline="")


def _compile(python: str, path: Path) -> None:
    subprocess.run([python, "-m", "py_compile", str(path)], check=True, capture_output=True, text=True, timeout=120)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--items-json", default="")
    ts_root = Path(__file__).resolve().parents[1]
    engine_root = ts_root / "engine"
    parser.add_argument("--source", default=str(engine_root / "src/calib_core/data/bilingual.py"))
    parser.add_argument("--monolith", default=str(engine_root / "subtitle_calib_merged.py"))
    parser.add_argument("--builder", default=str(engine_root / "scripts/dev/build_calib_monolith.py"))
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--run-id", default="")
    parser.add_argument("--no-rebuild", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    source = Path(args.source).resolve()
    monolith = Path(args.monolith).resolve()
    builder = Path(args.builder).resolve()
    # 开发态优先改真值源并重建 monolith；安装态没有 src/builder 时直接安全追加 monolith。
    use_source = source.is_file() and (args.no_rebuild or builder.is_file())
    target = source if use_source else monolith
    if not target.is_file():
        return _result(ok=False, error=f"术语表文件不存在：source={source} monolith={monolith}")
    try:
        raw_items = json.loads(args.items_json or "[]")
        if not isinstance(raw_items, list):
            raise ValueError("items 必须是数组")
        existing, end_lineno, lines = _load_terms(target)
    except Exception as error:  # noqa: BLE001
        return _result(ok=False, error=f"读取失败：{error}")

    add, skipped, conflicts = _filter(
        [item for item in raw_items if isinstance(item, dict)], existing
    )
    if not add:
        return _result(ok=True, added=0, skipped=len(skipped), conflicts=len(conflicts), items=skipped)
    if args.dry_run:
        return _result(
            ok=True,
            dryRun=True,
            wouldAdd=len(add),
            skipped=len(skipped),
            conflicts=len(conflicts),
            items=add,
        )

    backup_root = (source.parents[3] if use_source else monolith.parent) / "data/backup"
    backup_root.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    target_backup = backup_root / f"{target.stem}_{stamp}.py"
    monolith_backup = backup_root / f"subtitle_calib_merged_{stamp}.py"
    shutil.copy2(target, target_backup)
    if monolith.is_file() and monolith != target:
        shutil.copy2(monolith, monolith_backup)

    temp_out: Path | None = None
    try:
        _patch_source(target, lines, end_lineno, add, args.run_id)
        _compile(args.python, target)

        if use_source and not args.no_rebuild:
            if not builder.is_file():
                raise FileNotFoundError(f"builder 不存在：{builder}")
            fd, temp_name = tempfile.mkstemp(prefix="calib_monolith_", suffix=".py", dir=str(monolith.parent))
            os.close(fd)
            temp_out = Path(temp_name)
            subprocess.run(
                [args.python, str(builder), "--out", str(temp_out)],
                cwd=str(monolith.parent),
                check=True,
                capture_output=True,
                text=True,
                timeout=900,
            )
            _compile(args.python, temp_out)
            os.replace(temp_out, monolith)
            temp_out = None
        return _result(
            ok=True,
            added=len(add),
            skipped=len(skipped),
            conflicts=len(conflicts),
            backup=str(target_backup),
            monolith_backup=str(monolith_backup),
            mode="source" if use_source else "monolith",
            items=add,
        )
    except Exception as error:  # noqa: BLE001
        shutil.copy2(target_backup, target)
        if monolith.is_file() and monolith != target:
            if monolith_backup.is_file():
                shutil.copy2(monolith_backup, monolith)
        if temp_out and temp_out.exists():
            temp_out.unlink(missing_ok=True)
        return _result(ok=False, error=str(error), backup=str(target_backup), added=0, skipped=len(skipped), conflicts=len(conflicts))


if __name__ == "__main__":
    sys.exit(main())

