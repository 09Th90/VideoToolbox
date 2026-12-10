# @version 4.22.5

"""从 Python 源码里抽出 ASR 协议下拉的（键, 标签）表，供差分门禁对比。

跑的是 Python 仓库里的真实常量（AST 读取字面量），不是重写副本。
用法：python settings_protocol_oracle.py <python-src-root>
输出：{"keys": [...], "labels": [...]}
"""
from __future__ import annotations

import ast
import json
import sys
from pathlib import Path


def find_class_constants(path: Path, names: set[str]) -> dict[str, object]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: dict[str, object] = {}
    for node in ast.walk(tree):
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name) or target.id not in names:
            continue
        try:
            found[target.id] = ast.literal_eval(node.value)
        except (ValueError, SyntaxError):
            continue
    return found


def main() -> int:
    src_root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    page = src_root / "vt_app" / "settings_page.py"
    if not page.exists():
        print(f"找不到 {page}", file=sys.stderr)
        return 2
    consts = find_class_constants(page, {"ASR_PROTO_KEYS", "ASR_PROTO_LABELS"})
    keys = consts.get("ASR_PROTO_KEYS")
    labels = consts.get("ASR_PROTO_LABELS")
    if not isinstance(keys, tuple) or not isinstance(labels, tuple):
        print("AST 未取到 ASR_PROTO_KEYS / ASR_PROTO_LABELS 元组", file=sys.stderr)
        return 2
    if len(keys) != len(labels):
        print(f"Python 自身键/标签数量不一致：{len(keys)} vs {len(labels)}", file=sys.stderr)
        return 2
    print(json.dumps({"keys": list(keys), "labels": list(labels)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
