# -*- coding: utf-8 -*-
# @version 4.22.5

"""决策模式纯函数的 oracle：从 settings_page.py 里按 AST 抽出函数定义再执行。

为什么要抽源码而不是直接 import：该模块顶层 import PySide6，而校验环境没有 Qt。
被抽出的三个函数与常量不依赖 Qt，因此「抽取 + exec」得到的仍是 Python 原实现，
不是重写副本。
"""
import ast
import json
import os
import sys

SRC = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..", "..", "..", "..", "视频工具箱", "src", "vt_app", "settings_page.py"
)
SRC = os.path.normpath(SRC)

WANTED_FUNCS = {"decision_mode_index", "decision_collect_mode", "decision_enabled_of"}
WANTED_NAMES = {"DECISION_MODE_KEYS"}


def extract(path):
    with open(path, "r", encoding="utf-8") as handle:
        tree = ast.parse(handle.read(), filename=path)
    nodes = []
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in WANTED_NAMES:
                    nodes.append(node)
        elif isinstance(node, ast.FunctionDef) and node.name in WANTED_FUNCS:
            nodes.append(node)
    module = ast.Module(body=nodes, type_ignores=[])
    ast.fix_missing_locations(module)
    namespace = {}
    exec(compile(module, path, "exec"), namespace)  # noqa: S102 —— 只执行白名单节点
    return namespace


def main():
    ns = extract(SRC)
    mode_index = ns["decision_mode_index"]
    collect = ns["decision_collect_mode"]
    enabled_of = ns["decision_enabled_of"]

    index_cases = ["shadow", "assist", "auto", "off", "SHADOW", " shadow ", "", None, "weird"]
    collect_cases = [
        [False, 0], [False, 2], [True, 0], [True, 1], [True, 2], [True, 5], [True, -1]
    ]
    enabled_cases = [
        {"decision_enabled": True, "decision_mode": "off"},
        {"decision_enabled": False, "decision_mode": "auto"},
        {"decision_mode": "off"},
        {"decision_mode": "OFF"},
        {"decision_mode": "shadow"},
        {},
        None,
    ]

    out = {
        "source": "src/vt_app/settings_page.py",
        "modeIndex": {repr(v): mode_index(v) for v in index_cases},
        "collect": [
            {"enabled": bool(en), "index": idx, "mode": collect(en, idx)} for en, idx in collect_cases
        ],
        "enabledOf": [
            {"cfg": cfg, "enabled": enabled_of(cfg)} for cfg in enabled_cases
        ],
    }
    json.dump(out, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
