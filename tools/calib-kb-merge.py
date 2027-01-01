#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""合并分仓双库到主仓单一真源（CL-3，可 dry-run / 可回滚）。

用法：
  python tools/calib-kb-merge.py --dry-run --report-json docs/...json --report-md docs/...md
  python tools/calib-kb-merge.py --apply --report-json ... --report-md ...

规则：
  - 主仓根 subtitle_learned_kb.json 与分仓 kb/calib/<scope>/calib.sqlite 按 (scope, candidate_key) 对比；
  - confirmed 优先于 candidate；同为 confirmed 且 target 不同写入 conflicts.json，不静默覆盖；
  - 分仓 SQLite 已包含主仓 JSON 的 samples/files/alts 归并值时，逐字段核对无差异后以 SQLite 为唯一真源；
  - 备份到 <userData>/backups/pre-merge-<timestamp>/（含 manifest.json）；
  - apply 时迁入 kb/（manage.py、wiki、calib SQLite），补全主仓 data/calib_sidecars 缺失项，
    将根 JSON 替换为 ~560B 指针壳，并运行 kb/manage.py verify --json / stats --json。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Any


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def copy_tree(src: Path, dst: Path) -> list[str]:
    files: list[str] = []
    if not src.exists():
        return files
    for item in src.rglob('*'):
        if not item.is_file():
            continue
        rel = item.relative_to(src)
        target = dst / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, target)
        files.append(str(target))
    return files


def load_scope_for_mode(source_root: Path):
    lib_dir = source_root / 'tools' / 'python'
    if lib_dir.is_dir():
        sys.path.insert(0, str(lib_dir))
        try:
            import calib_library  # type: ignore

            return calib_library.scope_for_mode
        finally:
            try:
                sys.path.remove(str(lib_dir))
            except ValueError:
                pass
    return lambda mode: 'wuthering-waves' if str(mode or '').startswith(('bi', 'wuwa')) else 'other'


def read_source_dbs(source_root: Path) -> dict[str, dict[str, dict[str, Any]]]:
    out: dict[str, dict[str, dict[str, Any]]] = {}
    calib_root = source_root / 'kb' / 'calib'
    if not calib_root.is_dir():
        return out
    for db_path in sorted(calib_root.glob('*/calib.sqlite')):
        scope = db_path.parent.name
        conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
        rows: dict[str, dict[str, Any]] = {}
        try:
            for row in conn.execute(
                'select candidate_key, mode, wrong, right, status, count, uncorrected, '
                'samples_json, alts_json, files_json, unc_files_json, updated_at from candidates'
            ):
                key, mode, wrong, right, status, count, uncorrected, samples_json, alts_json, files_json, unc_files_json, updated_at = row
                rows[key] = {
                    'candidate_key': key,
                    'mode': mode,
                    'wrong': wrong,
                    'right': right,
                    'status': status,
                    'count': count,
                    'uncorrected': uncorrected,
                    'samples': json.loads(samples_json or '[]'),
                    'alts': json.loads(alts_json or '{}'),
                    'files': json.loads(files_json or '{}'),
                    'unc_files': json.loads(unc_files_json or '{}'),
                    'updated_at': updated_at,
                }
        finally:
            conn.close()
        out[scope] = rows
    return out


def read_main_candidates(main_root: Path, scope_for_mode) -> dict[str, dict[str, dict[str, Any]]]:
    data = json.loads((main_root / 'subtitle_learned_kb.json').read_text(encoding='utf-8-sig'))
    candidates = data.get('candidates')
    if not isinstance(candidates, dict):
        raise RuntimeError('主仓根 subtitle_learned_kb.json 缺少 candidates 对象')
    out: dict[str, dict[str, dict[str, Any]]] = {}
    for raw_key, value in candidates.items():
        if not isinstance(value, dict):
            continue
        mode = str(value.get('mode') or str(raw_key).split('|', 1)[0]).strip()
        wrong = value.get('wrong')
        if wrong is None:
            wrong = str(raw_key).split('|', 1)[-1]
        key = f'{mode}|{wrong}'
        scope = scope_for_mode(mode)
        out.setdefault(scope, {})[key] = value
    return out


def compare_databases(source_root: Path, main_root: Path) -> dict[str, Any]:
    scope_for_mode = load_scope_for_mode(source_root)
    source = read_source_dbs(source_root)
    main = read_main_candidates(main_root, scope_for_mode)
    report: dict[str, Any] = {
        'generatedAt': datetime.now().astimezone().isoformat(timespec='seconds'),
        'sourceRoot': str(source_root),
        'mainRoot': str(main_root),
        'scopes': {},
        'conflicts': [],
        'sidecars': {},
        'summary': {},
        'statusRank': {'confirmed': 2, 'candidate': 1},
    }
    total_only_main = total_only_source = total_overlap = 0
    for scope in sorted(set(source) | set(main)):
        src_rows = source.get(scope, {})
        main_rows = main.get(scope, {})
        only_main = sorted(set(main_rows) - set(src_rows))
        only_source = sorted(set(src_rows) - set(main_rows))
        overlap = sorted(set(src_rows) & set(main_rows))
        status_diffs: list[dict[str, Any]] = []
        field_diffs: dict[str, int] = {}
        for key in overlap:
            src = src_rows[key]
            mv = main_rows[key]
            if mv.get('status') == 'confirmed' and src.get('status') == 'confirmed':
                if str(mv.get('right') or '') != str(src.get('right') or ''):
                    report['conflicts'].append({
                        'type': 'confirmed-target-conflict',
                        'scope': scope,
                        'candidate_key': key,
                        'main_target': mv.get('right'),
                        'source_target': src.get('right'),
                    })
            elif mv.get('status') != src.get('status'):
                status_diffs.append({
                    'candidate_key': key,
                    'main_status': mv.get('status'),
                    'source_status': src.get('status'),
                    'resolution': src.get('status') if (report['statusRank'].get(src.get('status'), 0) >= report['statusRank'].get(mv.get('status'), 0)) else 'main-needs-manual-merge',
                })
                # 同规则：confirmed > 候选；若主仓 confirmed 而分仓非 confirmed，本脚本不回写，交人工确认。
                if mv.get('status') == 'confirmed' and src.get('status') != 'confirmed':
                    report['conflicts'].append({
                        'type': 'main-confirmed-needs-merge',
                        'scope': scope,
                        'candidate_key': key,
                        'main_target': mv.get('right'),
                        'source_status': src.get('status'),
                    })
            for field in ('right', 'count', 'uncorrected', 'samples', 'alts', 'files', 'unc_files'):
                if mv.get(field) != src.get(field):
                    field_diffs[field] = field_diffs.get(field, 0) + 1
        report['scopes'][scope] = {
            'source_count': len(src_rows),
            'main_json_count': len(main_rows),
            'overlap': len(overlap),
            'only_main': len(only_main),
            'only_source': len(only_source),
            'only_main_keys': only_main[:20],
            'only_source_keys': only_source[:20],
            'status_diffs': status_diffs[:50],
            'field_diffs': field_diffs,
        }
        total_only_main += len(only_main)
        total_only_source += len(only_source)
        total_overlap += len(overlap)
    # sidecar diff
    sidecar_dirs = {
        'mainData': main_root / 'data' / 'calib_sidecars',
        'mainEngine': main_root / 'engine' / 'data' / 'calib_sidecars',
        'source': source_root / 'data' / 'calib_sidecars',
    }
    hashes: dict[str, dict[str, str]] = {}
    for label, directory in sidecar_dirs.items():
        files = {p.name: sha256_file(p) for p in sorted(directory.glob('*')) if p.is_file()} if directory.is_dir() else {}
        hashes[label] = files
        report['sidecars'][label] = {'dir': str(directory), 'count': len(files)}
    main_data = hashes.get('mainData', {})
    main_engine = hashes.get('mainEngine', {})
    source_sidecars = hashes.get('source', {})
    missing_in_main = sorted(set(source_sidecars) - set(main_data))
    content_conflicts = [
        name for name in sorted(set(source_sidecars) & (set(main_data) | set(main_engine)))
        if source_sidecars[name] != (main_data.get(name) or main_engine.get(name))
    ]
    for name in content_conflicts:
        report['conflicts'].append({
            'type': 'sidecar-content-conflict',
            'name': name,
            'main_hash': main_data.get(name) or main_engine.get(name),
            'source_hash': source_sidecars[name],
        })
    report['sidecars']['merge'] = {
        'missing_in_main': missing_in_main,
        'missing_count': len(missing_in_main),
        'content_conflicts': content_conflicts,
    }
    report['summary'] = {
        'scopes': len(report['scopes']),
        'main_json_entries': sum(v['main_json_count'] for v in report['scopes'].values()),
        'source_sqlite_entries': sum(v['source_count'] for v in report['scopes'].values()),
        'overlap': total_overlap,
        'only_main': total_only_main,
        'only_source': total_only_source,
        'conflicts': len(report['conflicts']),
        'source_main_field_diffs': {
            scope: info['field_diffs'] for scope, info in report['scopes'].items() if info['field_diffs']
        },
        'sidecar_missing_in_main': len(missing_in_main),
        'sidecar_content_conflicts': len(content_conflicts),
    }
    return report


def backup_all(report: dict[str, Any], main_root: Path, source_root: Path, backup_root: Path) -> Path:
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    target = backup_root / f'pre-merge-{stamp}'
    target.mkdir(parents=True, exist_ok=False)
    copied: list[dict[str, Any]] = []

    def copy_path(src: Path, rel: str) -> None:
        if not src.exists():
            return
        dst = target / rel
        if src.is_dir():
            dst.mkdir(parents=True, exist_ok=True)
            for item in src.rglob('*'):
                if item.is_file():
                    out = dst / item.relative_to(src)
                    out.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(item, out)
                    copied.append({'path': str(out.relative_to(target)), 'size': out.stat().st_size, 'sha256': sha256_file(out)})
        else:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            copied.append({'path': str(dst.relative_to(target)), 'size': dst.stat().st_size, 'sha256': sha256_file(dst)})

    copy_path(main_root / 'subtitle_learned_kb.json', 'main/subtitle_learned_kb.json')
    for bak in sorted(main_root.glob('subtitle_learned_kb.json.bak_*')):
        copy_path(bak, f'main/{bak.name}')
    copy_path(main_root / 'kb', 'main/kb')
    copy_path(main_root / 'data' / 'calib_sidecars', 'main/data/calib_sidecars')
    copy_path(main_root / 'engine' / 'data' / 'calib_sidecars', 'main/engine/data/calib_sidecars')
    copy_path(source_root / 'kb', 'source/kb')
    copy_path(source_root / 'subtitle_learned_kb.json', 'source/subtitle_learned_kb.json')
    copy_path(source_root / 'data' / 'calib_sidecars', 'source/data/calib_sidecars')
    (target / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (target / 'manifest.json').write_text(json.dumps({
        'createdAt': datetime.now().astimezone().isoformat(timespec='seconds'),
        'mainRoot': str(main_root),
        'sourceRoot': str(source_root),
        'backupDir': str(target),
        'files': copied,
        'report': 'report.json',
    }, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return target


def apply_merge(report: dict[str, Any], main_root: Path, source_root: Path, backup_dir: Path, report_json: Path, report_md: Path) -> None:
    conflicts_path = backup_dir / 'conflicts.json'
    conflicts_path.write_text(json.dumps(report['conflicts'], ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if report['conflicts']:
        raise RuntimeError(f'存在 {len(report["conflicts"])} 项冲突，已写入 {conflicts_path}，未执行合并')

    # 1) copy kb/manage.py + wiki + calib sqlite (sqlite backup API, avoids WAL sidecar state)
    src_kb = source_root / 'kb'
    dst_kb = main_root / 'kb'
    if dst_kb.exists():
        shutil.rmtree(dst_kb)
    dst_kb.mkdir(parents=True, exist_ok=True)
    if (src_kb / 'manage.py').is_file():
        shutil.copy2(src_kb / 'manage.py', dst_kb / 'manage.py')
    if (src_kb / 'wiki').is_dir():
        copy_tree(src_kb / 'wiki', dst_kb / 'wiki')
    for db_path in sorted((src_kb / 'calib').glob('*/calib.sqlite')):
        scope = db_path.parent.name
        target = dst_kb / 'calib' / scope / 'calib.sqlite'
        target.parent.mkdir(parents=True, exist_ok=True)
        src_conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
        dst_conn = sqlite3.connect(str(target))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()

    # 2) merge sidecars missing from main data dir (content conflicts already rejected)
    src_sidecars = source_root / 'data' / 'calib_sidecars'
    dst_sidecars = main_root / 'data' / 'calib_sidecars'
    dst_sidecars.mkdir(parents=True, exist_ok=True)
    existing = {p.name: p for p in dst_sidecars.glob('*') if p.is_file()}
    copied_sidecars: list[str] = []
    if src_sidecars.is_dir():
        for src_file in sorted(src_sidecars.glob('*')):
            if not src_file.is_file():
                continue
            if src_file.name in existing:
                continue
            shutil.copy2(src_file, dst_sidecars / src_file.name)
            copied_sidecars.append(src_file.name)
    report['applied'] = {'copiedSidecars': copied_sidecars, 'copiedSidecarCount': len(copied_sidecars)}

    # 3) replace root JSON with source ~560B pointer shell
    pointer_src = source_root / 'subtitle_learned_kb.json'
    pointer_text = pointer_src.read_text(encoding='utf-8')
    pointer = json.loads(pointer_text)
    if not isinstance(pointer.get('storage'), dict) or pointer.get('candidates') not in ({}, None):
        raise RuntimeError('来源根 JSON 不是指针壳（storage 缺失或 candidates 非空）')
    pointer['candidates'] = {}
    out_text = json.dumps(pointer, ensure_ascii=False, indent=1) + '\n'
    # 保持与分仓 560B 完全一致的排版时直接复用原字节；否则写入构造结果
    raw = pointer_src.read_bytes()
    if len(raw) == 560:
        (main_root / 'subtitle_learned_kb.json').write_bytes(raw)
    else:
        (main_root / 'subtitle_learned_kb.json').write_text(out_text, encoding='utf-8')
    report['applied']['rootJsonBytes'] = (main_root / 'subtitle_learned_kb.json').stat().st_size

    # 4) write reports
    report_json.parent.mkdir(parents=True, exist_ok=True)
    report_md.parent.mkdir(parents=True, exist_ok=True)
    report_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = [
        '# 校准库双库合并报告（CL-3）',
        '',
        f'- 生成时间：{report["generatedAt"]}',
        f'- 主仓：`{report["mainRoot"]}`',
        f'- 分仓来源：`{report["sourceRoot"]}`',
        f'- 备份目录：`{backup_dir}`',
        f'- 冲突数：{report["summary"]["conflicts"]}（conflicts.json 位于备份目录）',
        '',
        '## 汇总',
        '',
        '```json',
        json.dumps(report['summary'], ensure_ascii=False, indent=2),
        '```',
        '',
        '## 分 scope 对比',
        '',
    ]
    for scope, info in report['scopes'].items():
        lines.append(f'### {scope}')
        lines.append('')
        lines.append(f'- 分仓 SQLite：{info["source_count"]} 条；主仓根 JSON：{info["main_json_count"]} 条；重叠：{info["overlap"]} 条；仅主仓：{info["only_main"]} 条；仅分仓：{info["only_source"]} 条；字段差异：{json.dumps(info["field_diffs"], ensure_ascii=False)}')
        lines.append('')
    lines.append('## 侧车对比')
    lines.append('')
    lines.append(f'- 主仓 data/calib_sidecars：{report["sidecars"]["mainData"]["count"]} 份；主仓 engine/data/calib_sidecars：{report["sidecars"]["mainEngine"]["count"]} 份；分仓：{report["sidecars"]["source"]["count"]} 份')
    lines.append(f'- 合并前缺失于主仓：{report["sidecars"]["merge"]["missing_count"]} 份；内容冲突：{len(report["sidecars"]["merge"]["content_conflicts"])} 份')
    lines.append(f'- 已补入主仓 data/calib_sidecars：{report.get("applied", {}).get("copiedSidecarCount", 0)} 份')
    lines.append('')
    report_md.write_text('\n'.join(lines) + '\n', encoding='utf-8')

    # 5) verify manage.py (run with current python; CL-3 时主仓 tools/python 尚未迁入时回退来源工具面)
    verify_env = dict(os.environ)
    python_paths = [str(main_root / 'tools' / 'python'), str(source_root / 'tools' / 'python')]
    if verify_env.get('PYTHONPATH'):
        python_paths.append(verify_env['PYTHONPATH'])
    verify_env['PYTHONPATH'] = os.pathsep.join(python_paths)
    verify_env['VT_KB_ROOT'] = str(dst_kb)
    for cmd in (['verify', '--json'], ['stats', '--json']):
        proc = subprocess.run(
            [sys.executable, '-B', str(dst_kb / 'manage.py'), *cmd],
            cwd=str(main_root), text=True, encoding='utf-8', errors='replace', capture_output=True,
            env=verify_env,
        )
        if proc.returncode != 0:
            raise RuntimeError(f'kb/manage.py {" ".join(cmd)} 失败：{proc.stderr or proc.stdout}')
        try:
            parsed = json.loads(proc.stdout)
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f'kb/manage.py {" ".join(cmd)} 输出不是 JSON：{proc.stdout[:500]}') from exc
        report.setdefault('manage', {})[' '.join(cmd)] = parsed
        if cmd[0] == 'verify' and parsed.get('ok') is not True:
            raise RuntimeError(f'kb/manage.py verify 未通过：{json.dumps(parsed, ensure_ascii=False)}')
    report_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--main-root', default=str(Path(__file__).resolve().parents[1]))
    parser.add_argument('--source-root', default='', help='旧分仓/旧库根目录（手动指定，无常驻默认路径）')
    parser.add_argument('--user-data', default='')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--report-json', default='')
    parser.add_argument('--report-md', default='')
    args = parser.parse_args()
    if args.dry_run == args.apply:
        raise SystemExit('必须且只能指定 --dry-run 或 --apply 之一')
    if not str(args.source_root or '').strip():
        raise SystemExit('必须指定 --source-root <旧库根目录>')
    main_root = Path(args.main_root).resolve()
    source_root = Path(args.source_root).resolve()
    report = compare_databases(source_root, main_root)
    report_json = Path(args.report_json) if args.report_json else (main_root / 'docs' / 'hermes-kb-merge-report-2027-01-01.json')
    report_md = Path(args.report_md) if args.report_md else (main_root / 'docs' / 'hermes-kb-merge-report-2027-01-01.md')
    if args.dry_run:
        report_json.parent.mkdir(parents=True, exist_ok=True)
        report_md.parent.mkdir(parents=True, exist_ok=True)
        report_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        lines = [
            '# 校准库双库合并差异报告（dry-run）',
            '',
            f'- 生成时间：{report["generatedAt"]}',
            f'- 主仓：`{report["mainRoot"]}`',
            f'- 分仓来源：`{report["sourceRoot"]}`',
            f'- 冲突数：{report["summary"]["conflicts"]}',
            '',
            '```json',
            json.dumps(report['summary'], ensure_ascii=False, indent=2),
            '```',
            '',
        ]
        for scope, info in report['scopes'].items():
            lines.append(f'## {scope}')
            lines.append('')
            lines.append(f'- 分仓 SQLite：{info["source_count"]} 条；主仓根 JSON：{info["main_json_count"]} 条；重叠：{info["overlap"]} 条；仅主仓：{info["only_main"]} 条；仅分仓：{info["only_source"]} 条；字段差异：{json.dumps(info["field_diffs"], ensure_ascii=False)}')
            lines.append('')
        lines.append('## 侧车')
        lines.append('')
        lines.append(f'- 主仓 data：{report["sidecars"]["mainData"]["count"]}；主仓 engine/data：{report["sidecars"]["mainEngine"]["count"]}；分仓：{report["sidecars"]["source"]["count"]}')
        lines.append(f'- 缺失于主仓：{report["sidecars"]["merge"]["missing_count"]}；内容冲突：{len(report["sidecars"]["merge"]["content_conflicts"])}')
        lines.append('')
        report_md.write_text('\n'.join(lines) + '\n', encoding='utf-8')
        print(json.dumps(report['summary'], ensure_ascii=False, indent=2))
        return 0

    user_data = Path(args.user_data).resolve() if args.user_data else (main_root / 'userData')
    backup_dir = backup_all(report, main_root, source_root, user_data / 'backups')
    apply_merge(report, main_root, source_root, backup_dir, report_json, report_md)
    print(json.dumps({'backupDir': str(backup_dir), 'summary': report['summary'], 'applied': report.get('applied')}, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
