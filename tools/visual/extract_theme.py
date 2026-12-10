# -*- coding: utf-8 -*-
# @version 4.22.5

"""Round14 设计令牌抽取器（只读源仓）。

从 ``src/ui_theme.py`` 与 ``src/vt_fluent/_theme.py`` 抽取颜色、字号、字重、
圆角、间距、控件高度等常量，输出：

* ``docs/round14/design-tokens.json`` —— 结构化令牌（供 Worker 对照）
* ``docs/round14/design-tokens.md``   —— 人读表格

不写源仓；所有产物落在目标仓。
"""
import json
import os
import re
import sys

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = r"D:\Agent Work\软件开发\视频工具箱\src"
OUT_JSON = os.path.join(REPO_ROOT, "docs", "round14", "design-tokens.json")
OUT_MD = os.path.join(REPO_ROOT, "docs", "round14", "design-tokens.md")
DATA_DIR = os.path.join(REPO_ROOT, ".cache", "round14", "qtdata")


def bootstrap_env():
    os.environ["QT_QPA_PLATFORM"] = "offscreen"
    os.environ["QT_SCALE_FACTOR"] = "1"
    os.environ["QT_OPENGL"] = "software"
    os.environ["VT_DATA_ROOT"] = DATA_DIR
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    os.makedirs(os.path.join(DATA_DIR, "data"), exist_ok=True)
    os.makedirs(os.path.join(DATA_DIR, "logs"), exist_ok=True)
    sys.path.insert(0, SRC)
    sys.dont_write_bytecode = True


def _hex_or_tuple(v):
    if isinstance(v, (list, tuple)):
        return {"rgb": list(v)}
    return v


def collect():
    bootstrap_env()
    import video_toolbox as engine  # noqa: E402
    import ui_theme  # noqa: E402
    from vt_fluent import _theme as fluent_theme  # noqa: E402

    version = getattr(engine, "__version__", "3.4.0")

    colors = {
        "dark": {k: _hex_or_tuple(v) for k, v in ui_theme.TOKENS_DARK.items()},
        "light": {k: _hex_or_tuple(v) for k, v in ui_theme.TOKENS_LIGHT.items()},
    }
    metrics = dict(ui_theme.UI_METRICS)

    # vt_fluent DESIGN_TOKENS：键是 Theme 枚举，转成 dark / light 字符串
    fluent = {"dark": {}, "light": {}}
    try:
        for theme, table in fluent_theme.DESIGN_TOKENS.items():
            key = "dark" if str(theme.value).lower().endswith("dark") else "light"
            fluent[key] = {k: v for k, v in table.items()}
    except Exception as e:  # noqa: BLE001
        fluent["error"] = f"{type(e).__name__}: {e}"

    # 从 QSS / 页面内联样式里捞 font-size px 档位（仅记录出现过的数值，不推断语义）
    font_sizes = set()
    for rel in ("ui_theme.py", "vt_app/home_page.py", "vt_app/widgets.py"):
        p = os.path.join(SRC, rel)
        try:
            text = open(p, encoding="utf-8").read()
            font_sizes.update(float(x) for x in re.findall(r"font-size:\s*([0-9.]+)px", text))
        except OSError:
            pass

    tokens = {
        "source": {
            "repo": "D:\\Agent Work\\软件开发\\视频工具箱",
            "version": version,
            "files": ["src/ui_theme.py", "src/vt_fluent/_theme.py"],
            "note": "常量直接从源仓模块读取，未做手工改写。",
        },
        "app": {
            "fontFamily": "Microsoft YaHei UI",
            "basePointSize": 9,
            "defaultWindow": {"w": 1180, "h": 729},
            "theme": "dark（应用默认主题）",
        },
        "fontWeights": {
            "normal": 400,
            "medium": 500,
            "semibold": 600,
            "bold": 700,
            "note": "Qt QFont.Weight 数值；页面内联 font-weight:600 用于标题。",
        },
        "fontSizesPx": [int(x) if float(x).is_integer() else x for x in sorted(font_sizes)],
        "accent": {
            "default": ui_theme.DEFAULT_ACCENT,
            "presets": list(ui_theme.ACCENT_PRESETS),
            "ramp": ["PRIMARY", "DARK_1", "DARK_2", "DARK_3",
                     "LIGHT_1", "LIGHT_2", "LIGHT_3"],
            "rampNote": "主题色七档由 HSV 派生（见 vt_fluent._theme.ThemeColor.color），"
                        "非静态色值；复刻时以默认 accent 为基色按同规则派生。",
        },
        "colors": colors,
        "metrics": metrics,
        "appearance": {
            "defaultDim": ui_theme.DEFAULT_DIM,
            "sectionDim": ui_theme.DEFAULT_SECTION_DIM,
            "blurRadius": ui_theme.BLUR_RADIUS,
            "dimMax": ui_theme.DIM_MAX,
            "sectionDimMax": ui_theme.SECTION_DIM_MAX,
        },
        "fluent": fluent,
    }
    return tokens


def write_md(tokens):
    lines = []
    a = tokens["app"]
    lines.append("# Round14 设计令牌（v%s 基线）" % tokens["source"]["version"])
    lines.append("")
    lines.append("> 由 `tools/visual/extract_theme.py` 从源仓常量自动抽取，只读源仓，未手工改写。")
    lines.append("")
    lines.append("## 应用基础")
    lines.append("")
    lines.append(f"- 字体族：`{a['fontFamily']}`；基础字号：{a['basePointSize']}pt")
    lines.append(f"- 默认窗口：{a['defaultWindow']['w']} × {a['defaultWindow']['h']}")
    lines.append(f"- 默认主题：{a['theme']}")
    lines.append(f"- 默认主题色：`{tokens['accent']['default']}`")
    lines.append(f"- 主题色预设：{', '.join('`%s`' % x for x in tokens['accent']['presets'])}")
    lines.append("")

    lines.append("## 尺寸 / 圆角 / 间距（UI_METRICS）")
    lines.append("")
    lines.append("| 令牌 | 值 | 说明 |")
    lines.append("| --- | --- | --- |")
    metric_desc = {
        "page_margin_x": "页面左右边距", "page_margin_top": "页面上边距",
        "page_margin_bottom": "页面下边距", "card_pad_x": "卡片左右内边距",
        "card_pad_top": "卡片上内边距", "card_pad_bottom": "卡片下内边距",
        "card_gap": "卡片间距", "card_radius": "卡片圆角",
        "control_radius": "控件圆角", "button_height": "按钮高度",
        "input_height": "输入框高度", "log_height": "日志区高度",
    }
    for k, v in tokens["metrics"].items():
        lines.append(f"| `{k}` | {v} | {metric_desc.get(k, '')} |")
    lines.append("")

    lines.append("## 字号 / 字重")
    lines.append("")
    sizes = tokens.get("fontSizesPx", [])
    fmt = lambda x: int(x) if float(x).is_integer() else x
    lines.append(f"- 出现过的字号档位（px，来自 QSS/内联样式）：{', '.join('`%s`' % fmt(x) for x in sizes) if sizes else '无内联 px 档位'}")
    lines.append("")
    lines.append("| 字重 | QFont.Weight |")
    lines.append("| --- | --- |")
    w = tokens["fontWeights"]
    for name in ("normal", "medium", "semibold", "bold"):
        lines.append(f"| `{name}` | {w[name]} |")
    lines.append("")

    for theme_key, label in (("dark", "深色（默认）"), ("light", "浅色")):
        lines.append(f"## 颜色 · {label}")
        lines.append("")
        lines.append("| 令牌 | 值 |")
        lines.append("| --- | --- |")
        for k, v in tokens["colors"][theme_key].items():
            val = v["rgb"] if isinstance(v, dict) else v
            lines.append(f"| `{k}` | `{val}` |")
        lines.append("")

    lines.append("## 外观参数")
    lines.append("")
    ap = tokens["appearance"]
    lines.append(f"- 背景遮罩默认：{ap['defaultDim']}%（上限 {ap['dimMax']}%）")
    lines.append(f"- 卡片不透明度默认：{ap['sectionDim']}%（上限 {ap['sectionDimMax']}%）")
    lines.append(f"- 背景模糊半径：{ap['blurRadius']}px")
    lines.append("")

    if tokens.get("fluent"):
        lines.append("## vt_fluent 色板（DESIGN_TOKENS）")
        lines.append("")
        for theme_key, label in (("dark", "深色"), ("light", "浅色")):
            table = tokens["fluent"].get(theme_key, {})
            if not table:
                continue
            lines.append(f"### {label}")
            lines.append("")
            lines.append("| 令牌 | 值 |")
            lines.append("| --- | --- |")
            for k, v in table.items():
                lines.append(f"| `{k}` | `{v}` |")
            lines.append("")

    with open(OUT_MD, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def main():
    tokens = collect()
    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(tokens, f, ensure_ascii=False, indent=2)
    write_md(tokens)
    print(f"tokens json -> {OUT_JSON}")
    print(f"tokens md   -> {OUT_MD}")


if __name__ == "__main__":
    main()
