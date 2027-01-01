"""持久 HERMES_HOME 播种：首次（或 force_preset）复制 SOUL / 技能，并同步只读插件副本。"""
from __future__ import annotations

import re
import shutil
import time
from pathlib import Path

_BLOCK_RE = re.compile(
    r"<!-- vt-calib-kb-params:start -->.*?<!-- vt-calib-kb-params:end -->",
    re.S,
)


def sync_managed_skill_block(src_file: Path, dst_file: Path) -> bool:
    """Upsert only the managed parameter-description block into an evolved SKILL.md.

    Text outside the managed markers (including model skill-review edits) is kept
    verbatim. Returns True when dst was modified.
    """
    if not src_file.is_file() or not dst_file.is_file():
        return False
    src_text = src_file.read_text(encoding="utf-8")
    m = _BLOCK_RE.search(src_text)
    if not m:
        return False
    block = m.group(0)
    dst_text = dst_file.read_text(encoding="utf-8")
    if _BLOCK_RE.search(dst_text):
        new_text = _BLOCK_RE.sub(lambda _m: block, dst_text, count=1)
    else:
        sep = "" if dst_text.endswith("\n") else "\n"
        new_text = dst_text + sep + "\n" + block + "\n"
    if new_text == dst_text:
        return False
    dst_file.write_text(new_text, encoding="utf-8")
    return True


def seed_persistent_home(hermes_home: Path, preset_dir: Path, force_preset: bool = False) -> bool:
    """首次（或 force_preset）播种 SOUL 与技能；非首次绝不覆盖已沉淀的改动。"""
    marker = hermes_home / '.vt_seeded'
    first_seed = not marker.exists() or force_preset
    hermes_home.mkdir(parents=True, exist_ok=True)

    soul_src = preset_dir / 'SOUL.md'
    soul_dst = hermes_home / 'SOUL.md'
    if first_seed or not soul_dst.exists():
        if not soul_src.is_file():
            raise RuntimeError(f'缺少预设 SOUL.md：{soul_src}')
        shutil.copyfile(soul_src, soul_dst)

    skill_src_dir = preset_dir / 'skills' / 'calib-subtitle'
    skill_dst_dir = hermes_home / 'skills' / 'calib-subtitle'
    if first_seed or not (skill_dst_dir / 'SKILL.md').exists():
        if not (skill_src_dir / 'SKILL.md').is_file():
            raise RuntimeError(f'缺少预设技能：{skill_src_dir}')
        skill_dst_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(skill_src_dir / 'SKILL.md', skill_dst_dir / 'SKILL.md')
    else:
        sync_managed_skill_block(skill_src_dir / 'SKILL.md', skill_dst_dir / 'SKILL.md')

    # 双库只读提示提供者插件（校准库 + 知识库）：预设副本是权威版本，内容有差异即同步覆盖（不属于模型可沉淀文件）
    plugin_src_dir = preset_dir / 'plugins' / 'vt_calib_kb'
    plugin_dst_dir = hermes_home / 'plugins' / 'vt_calib_kb'
    if plugin_src_dir.is_dir():
        for src_file in sorted(plugin_src_dir.rglob('*')):
            if not src_file.is_file():
                continue
            if '__pycache__' in src_file.parts or src_file.name.endswith('.pyc'):
                continue
            rel_parts = src_file.relative_to(plugin_src_dir)
            dst_file = plugin_dst_dir / rel_parts
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            src_bytes = src_file.read_bytes()
            if not dst_file.exists() or dst_file.read_bytes() != src_bytes:
                dst_file.write_bytes(src_bytes)

    if first_seed:
        marker.write_text(time.strftime('%Y-%m-%dT%H:%M:%S%z'), encoding='utf-8')
    return first_seed
