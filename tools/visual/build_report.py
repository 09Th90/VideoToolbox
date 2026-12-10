# -*- coding: utf-8 -*-
# @version 4.22.5

"""Round14 报告生成器：读 capture-manifest.json，产出
``docs/round14/visual-gaps.json`` 与 ``docs/round14/refs/INDEX.md``。

只依赖标准库；不写源仓。
"""
import json
import os
import sys
import datetime

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MANIFEST = os.path.join(REPO_ROOT, "docs", "round14", "capture-manifest.json")
GAPS = os.path.join(REPO_ROOT, "docs", "round14", "visual-gaps.json")
INDEX = os.path.join(REPO_ROOT, "docs", "round14", "refs", "INDEX.md")

#: 冻结的 17 屏：id → 中文名。顺序即 Worker 对图顺序。
FROZEN = [
    ("home", "首页"),
    ("video", "视频处理"),
    ("library", "视频库"),
    ("live", "实时字幕"),
    ("subtitle-edit", "字幕编辑"),
    ("pipeline", "流水线"),
    ("harness", "AI 托管"),
    ("automation", "自动化"),
    ("transcribe", "语音转录"),
    ("translate", "字幕翻译"),
    ("calib", "字幕校准"),
    ("settings-ai", "全局 AI"),
    ("settings-asr", "ASR 语音识别"),
    ("settings-engine", "字幕引擎与校准"),
    ("settings-storage", "下载与存储"),
    ("settings-appearance", "界面与外观"),
    ("settings-about", "更新与关于"),
]

#: 逐屏备注（离屏 / 打桩 / 样本说明）
NOTES = {
    "home": "首页任务创建框直载 TaskCreationInterface；占位文案不参与对照。",
    "video": "默认「视频下载」分段；同页另有「音画合并 / 视频切片」分段未单独出图。",
    "library": "数据态：临时样本目录 3 个 2 秒样片；空态见 library-empty。",
    "live": "「设备枚举失败」为离屏无音频采集设备的真实状态，非渲染缺陷。",
    "subtitle-edit": "未打开视频/字幕，预览区与波形为空态。",
    "pipeline": "数据态：3 条脚本内打桩任务（仅本脚本注入，未写源仓）；空态见 pipeline-empty。",
    "harness": "状态「检测中 …」为离屏未连后端的真实状态。",
    "automation": "预览区无抓帧；窗口下拉项来自隔离缓存目录。",
    "transcribe": "字幕处理工作台内部分段；首段构建引擎约 18s，后续分段复用同一 HomeInterface。",
    "translate": "字幕处理工作台内部分段「字幕翻译」。",
    "calib": "字幕处理工作台内部分段「字幕校准」。",
    "settings-ai": "设置页二级页「全局 AI」。",
    "settings-asr": "设置页二级页「ASR 语音识别」。",
    "settings-engine": "设置页二级页「字幕引擎与校准」；引擎设置按需惰性构建。",
    "settings-storage": "设置页二级页「下载与存储」；路径已重定向到隔离缓存目录。",
    "settings-appearance": "设置页二级页「界面与外观」。",
    "settings-about": "设置页二级页「更新与关于」；版本 v3.4.0。",
}

RUNTIME = {
    "interpreter": "tools/python/python.exe（源仓内嵌 Python 3.12.10，只读调用）",
    "pyside6": "6.12.0（内嵌运行时自带）",
    "platform": "offscreen；QT_SCALE_FACTOR=1；QT_OPENGL=software",
    "dataIsolation": "VT_DATA_ROOT / APPDATA / LOCALAPPDATA 均重定向到 .cache/round14/qtdata",
    "note": "引擎后端 videocaptioner 与原生依赖（ctranslate2/onnxruntime 等）仅存在于内嵌运行时，"
            "故基线抓取使用源仓自带内嵌解释器；未向系统 Python 或源仓安装/写入任何内容。",
}


def load_manifest():
    with open(MANIFEST, encoding="utf-8") as f:
        return json.load(f)


def build_gaps(manifest):
    by_id = {s["id"]: s for s in manifest["screens"]}
    screens, unavailable, variants = [], [], []
    for fid, title in FROZEN:
        s = by_id.get(fid)
        if s is None or not s.get("captured"):
            unavailable.append({
                "id": fid, "title": title,
                "reason": (s or {}).get("error", "清单中无该屏记录"),
                "fallback": "以源码常量与控件树 JSON 为替代证据；未生成占位截图。",
            })
            screens.append({
                "id": fid, "title": title,
                "refPng": None, "refSize": None, "captured": False,
                "source": "source-constants", "gaps": [],
                "notes": NOTES.get(fid, ""),
            })
            continue
        screens.append({
            "id": fid, "title": title,
            "refPng": s["png"], "refSize": s["size"],
            "captured": True, "source": "widget-grab",
            "controlCount": s["controlCount"],
            "gaps": [],
            "notes": NOTES.get(fid, s.get("notes", "")),
        })
    for s in manifest["screens"]:
        if s.get("extra"):
            variants.append({
                "id": s["id"], "title": s["title"],
                "refPng": s["png"], "refSize": s["size"],
                "captured": bool(s.get("captured")),
                "controlCount": s["controlCount"],
                "notes": s.get("notes", ""),
            })
    return {
        "baseline": {
            "version": "3.4.0",
            "window": manifest["window"],
            "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
            "runtime": RUNTIME,
            "pixelBasis": "widget.grab() 整窗离屏截图；控件树来自真实导航对象切页后的遍历",
        },
        "screens": screens,
        "variants": variants,
        "unavailable": unavailable,
    }


def build_index(manifest, gaps):
    by_id = {s["id"]: s for s in manifest["screens"]}
    lines = []
    lines.append("# Round14 Qt 基线截图索引（v3.4.0）")
    lines.append("")
    lines.append("所有截图由 `tools/visual/capture_qt.py` 离屏 `widget.grab()` 真实抓取；"
                 "控件树见同名 `.json`。窗口客户区 1180 × 729。")
    lines.append("")
    lines.append("| id | 中文名 | 实际导航路径 | 截图尺寸 | 控件数 | 来源 | 备注 |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")
    for fid, title in FROZEN:
        s = by_id.get(fid)
        if s and s.get("captured"):
            size = f"{s['size']['w']}×{s['size']['h']}"
            ctrls = s["controlCount"]
            src = "widget-grab"
            note = NOTES.get(fid, s.get("notes", ""))
            nav = s.get("navPath", "")
        else:
            size, ctrls, src, nav, note = "—", 0, "source-constants", "—", \
                (NOTES.get(fid, "") + " 未抓到，见 visual-gaps.json")
        lines.append(f"| `{fid}` | {title} | {nav} | {size} | {ctrls} | {src} | {note} |")
    lines.append("")
    if gaps["variants"]:
        lines.append("## 空态 / 数据态变体")
        lines.append("")
        lines.append("| id | 中文名 | 截图尺寸 | 控件数 | 备注 |")
        lines.append("| --- | --- | --- | --- | --- |")
        for v in gaps["variants"]:
            size = f"{v['refSize']['w']}×{v['refSize']['h']}" if v["refSize"] else "—"
            lines.append(f"| `{v['id']}` | {v['title']} | {size} | {v['controlCount']} | {v['notes']} |")
        lines.append("")

    # 抓取命令与逐屏耗时
    lines.append("## 抓取命令与耗时")
    lines.append("")
    lines.append("```powershell")
    lines.append('Set-Location "D:\\Agent Work\\软件开发\\视频工具箱-TypeScript"')
    lines.append('$env:PYTHONDONTWRITEBYTECODE="1"')
    lines.append('& "D:\\Agent Work\\软件开发\\视频工具箱\\tools\\python\\python.exe" -B '
                 '"tools\\visual\\capture_qt.py"')
    lines.append("```")
    lines.append("")
    lines.append("| id | 耗时(s) | 截图 |")
    lines.append("| --- | --- | --- |")
    for s in manifest["screens"]:
        lines.append(f"| `{s['id']}` | {s['elapsedSec']} | `{s['png']}` |")
    lines.append("")
    lines.append("## 运行时与隔离")
    lines.append("")
    for k, v in RUNTIME.items():
        lines.append(f"- **{k}**：{v}")
    lines.append("")
    return "\n".join(lines)


def main():
    manifest = load_manifest()
    gaps = build_gaps(manifest)
    os.makedirs(os.path.dirname(GAPS), exist_ok=True)
    with open(GAPS, "w", encoding="utf-8") as f:
        json.dump(gaps, f, ensure_ascii=False, indent=2)
    with open(INDEX, "w", encoding="utf-8") as f:
        f.write(build_index(manifest, gaps))
    print(f"gaps  -> {GAPS}")
    print(f"index -> {INDEX}")
    print(f"frozen={len(FROZEN)} captured={sum(1 for s in gaps['screens'] if s['captured'])} "
          f"variants={len(gaps['variants'])} unavailable={len(gaps['unavailable'])}")


if __name__ == "__main__":
    main()
