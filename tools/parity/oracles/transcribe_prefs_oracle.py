#!/usr/bin/env python
# @version 4.22.5

"""从 Python v3.4.0 源码抽取转录页偏好常量，供差分门禁做 golden。

只读源码、不导入任何 UI 模块（PySide6 在无显示环境不可用）：
  - 语言标签：`src/vt_engine_ui/transcription_interface.py` 里 `ASR_LANG_LABELS` 元组
  - 输出格式：`src/engine_entities.py` 里 `TranscribeOutputFormatEnum` 的成员顺序与取值
  - 引擎档位：`src/vt_engine_ui/_seams.py` 的 `TM_DISPLAY_LOCAL` / `TM_DISPLAY_CLOUD`

用法：python tools/parity/oracles/transcribe_prefs_oracle.py <py_src_dir>
输出：JSON {languages: [...], formats: [...], engineModes: [{value,label}]}
"""
from __future__ import annotations

import ast
import json
import sys
from pathlib import Path


def parse(path: Path) -> ast.Module:
    return ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def find_class(tree: ast.Module, name: str) -> ast.ClassDef:
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == name:
            return node
    raise SystemExit(f"找不到类 {name}")


def main() -> int:
    src = Path(sys.argv[1]).resolve()
    ui = parse(src / "vt_engine_ui" / "transcription_interface.py")
    entities = parse(src / "vt_engine" / "entities.py")
    seams = parse(src / "vt_engine_ui" / "_seams.py")

    languages: list[str] | None = None
    for node in ast.walk(ui):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "ASR_LANG_LABELS":
                    languages = list(ast.literal_eval(node.value))
    if languages is None:
        raise SystemExit("ASR_LANG_LABELS 未找到")

    formats: list[str] = []
    cls = find_class(entities, "TranscribeOutputFormatEnum")
    for stmt in cls.body:
        if isinstance(stmt, ast.Assign) and isinstance(stmt.value, ast.Constant):
            formats.append(str(stmt.value.value))

    display: dict[str, str] = {}
    for node in seams.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in (
                    "TM_DISPLAY_LOCAL",
                    "TM_DISPLAY_CLOUD",
                ):
                    display[target.id] = str(node.value.value)

    payload = {
        "languages": languages,
        "formats": formats,
        "engineModes": [
            {"value": "local", "label": display.get("TM_DISPLAY_LOCAL", "")},
            {"value": "service", "label": display.get("TM_DISPLAY_CLOUD", "")},
        ],
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
