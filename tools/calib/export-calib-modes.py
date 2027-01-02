#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从引擎 MODE_REGISTRY + mode_catalog.py 生成 apps/desktop/src/shared/calib-modes.ts。

用法：
    python tools/calib/export-calib-modes.py            # 写入生成文件
    python tools/calib/export-calib-modes.py --check    # 只校验是否一致（不一致退出 1）

真源：
  · engine/src/calib_core/data/modes.py       MODE_REGISTRY / _NO_SIMPLE_FLAG
  · engine/src/calib_core/data/mode_catalog.py 展示元数据（game / game_version / label）
不再手工维护 UI 模式快照。
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE_SRC = ROOT / "engine" / "src"
if str(ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(ENGINE_SRC))

from calib_core.data import modes as M  # noqa: E402
from calib_core.data import mode_catalog as MC  # noqa: E402

TARGET = ROOT / "apps" / "desktop" / "src" / "shared" / "calib-modes.ts"
_FALLBACK_NAMES = {"hsr": "崩坏：星穹铁道", "pgr": "战双帕弥什", "zel": "塞尔达传说"}


def flag_of(key: str) -> str:
    if key == "bi":
        return ""
    if "--" + key in M._MODE_FLAGS:
        return "--" + key
    return "--mode " + key


def js(s: object) -> str:
    return "'" + str(s).replace("\\", "\\\\").replace("'", "\\'") + "'"


def build() -> str:
    reg = M.MODE_REGISTRY
    catalog = [item for item in MC.MODE_CATALOG if item.get("ui", True)]
    keys = [item["key"] for item in catalog]
    if len(keys) != len(set(keys)):
        raise SystemExit("MODE_CATALOG key 重复")
    if set(keys) != set(reg) - {"fix-en"}:
        raise SystemExit(
            "MODE_CATALOG 与 MODE_REGISTRY 不一致：缺 %s / 多 %s"
            % (sorted(set(reg) - {"fix-en"} - set(keys)), sorted(set(keys) - set(reg)))
        )
    lines = [
        "",
        "/**",
        " * 校准页「片源模式」展示目录 —— 由 tools/calib/export-calib-modes.py 自动生成，禁止手改。",
        " *",
        " * 真源：engine/src/calib_core/data/modes.py 的 MODE_REGISTRY",
        " *       + engine/src/calib_core/data/mode_catalog.py 的游戏/版本元数据。",
        " * 共 %d 项可选模式（fix-en 由页面独立开关承担，不入下拉）；" % len(catalog),
        " * 顺序按「通用/跨作品 → 各游戏 → 版本 → 同版本注册表声明序」。",
        " */",
        "import type { CalibModeInfo } from './contracts/subtitle'",
        "",
        "export const CALIB_MODES: readonly CalibModeInfo[] = Object.freeze([",
    ]
    last_group = None
    for item in catalog:
        key = item["key"]
        group = "%s · %s" % (item["game_label"], item["version_label"])
        if group != last_group:
            lines.append("  // ---------------- %s ----------------" % group)
            last_group = group
        name = reg[key].get("name") or _FALLBACK_NAMES.get(key) or item["label"]
        lines.append("  {")
        lines.append("    key: %s," % js(key))
        lines.append("    flag: %s," % js(flag_of(key)))
        lines.append("    name: %s," % js(name))
        lines.append("    label: %s," % js(item["label"]))
        lines.append("    game: %s," % js(item["game"]))
        lines.append("    gameLabel: %s," % js(item["game_label"]))
        lines.append("    gameVersion: %s," % js(item["game_version"]))
        lines.append("    versionLabel: %s," % js(item["version_label"]))
        lines.append("  },")
    lines.append("])")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--out", default=str(TARGET))
    args = ap.parse_args()
    text = build()
    out = Path(args.out)
    if args.check:
        actual = out.read_text(encoding="utf-8") if out.is_file() else ""
        if actual.replace("\r\n", "\n") == text.replace("\r\n", "\n"):
            print("CHECK OK：%s 与引擎 MODE_REGISTRY 一致" % out)
            return 0
        print("CHECK FAIL：%s 与引擎生成结果不一致" % out)
        return 1
    out.write_text(text, encoding="utf-8")
    print("写入 %s（%d 字节）" % (out, len(text.encode("utf-8"))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
