# -*- coding: utf-8 -*-
# @version 4.22.5

"""Round14 Qt 基线抓取器（离屏）。

只读源仓 ``D:\\Agent Work\\软件开发\\视频工具箱``，所有运行期产物落在目标仓
``.cache/round14/``；基线截图与控件树清单输出到 ``docs/round14/refs/``。

用法（在目标仓根目录）::

    .tools\\qt-venv\\Scripts\\python.exe -B tools\\visual\\capture_qt.py
    .tools\\qt-venv\\Scripts\\python.exe -B tools\\visual\\capture_qt.py --only library

设计要点
--------
* 离屏平台 ``offscreen`` + 缩放比 1 + 软件 OpenGL，避免 DPI / GPU 污染像素。
* 数据根 ``VT_DATA_ROOT`` 指向隔离缓存；``APPDATA`` / ``LOCALAPPDATA`` 同样重定向。
* 用真实导航对象 ``MainWindow.switchTo(page)`` 切页，不做坐标点击。
* 惰性外壳 ``_LazyPageShell.ensure()`` 构造真身；失败时记录占位页，不伪造截图。
* 控件树只下钻 3 层，避免 JSON 爆炸。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import traceback

# --------------------------------------------------------------------------- #
# 路径常量
# --------------------------------------------------------------------------- #
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = r"D:\Agent Work\软件开发\视频工具箱\src"
OUT_DIR = os.path.join(REPO_ROOT, "docs", "round14", "refs")
CACHE_DIR = os.path.join(REPO_ROOT, ".cache", "round14")
DATA_DIR = os.path.join(CACHE_DIR, "qtdata")
SAMPLE_DIR = os.path.join(DATA_DIR, "samples")
EMPTY_DIR = os.path.join(DATA_DIR, "empty_dir")
MANIFEST_PATH = os.path.join(REPO_ROOT, "docs", "round14", "capture-manifest.json")

WIN_W, WIN_H = 1180, 729
MAX_DEPTH = 3


# --------------------------------------------------------------------------- #
# 环境隔离（必须在导入应用 / PySide6 之前）
# --------------------------------------------------------------------------- #
def bootstrap_env():
    os.environ["QT_QPA_PLATFORM"] = "offscreen"
    os.environ["QT_SCALE_FACTOR"] = "1"
    os.environ["QT_OPENGL"] = "software"
    # 离屏平台默认字体库为空（families=0），中文全变方块；显式指向系统字体目录
    os.environ.setdefault("QT_QPA_FONTDIR", r"C:\Windows\Fonts")
    os.environ["VT_DATA_ROOT"] = DATA_DIR
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    # 关闭启动期网络 / 调度 / 更新检查（打桩只在本脚本，不改源仓）
    os.environ["VT_NO_SPLASH"] = "1"
    os.environ["VT_NO_SCHED"] = "1"
    os.environ["VT_NO_UPDATE_CHECK"] = "1"
    os.environ["VT_GUI_SELFTEST"] = "1"
    for sub in ("data", "logs", "appdata", "localappdata", "tmp"):
        os.makedirs(os.path.join(DATA_DIR, sub), exist_ok=True)
    os.environ["APPDATA"] = os.path.join(DATA_DIR, "appdata")
    os.environ["LOCALAPPDATA"] = os.path.join(DATA_DIR, "localappdata")
    sys.path.insert(0, SRC)
    sys.dont_write_bytecode = True


# --------------------------------------------------------------------------- #
# 样本数据：3 个 2 秒小视频 + 空目录
# --------------------------------------------------------------------------- #
def _find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    cand = os.path.join(SRC, "..", "tools", "ffmpeg.exe")
    if os.path.isfile(cand):
        return cand
    return None


def ensure_samples():
    os.makedirs(SAMPLE_DIR, exist_ok=True)
    os.makedirs(EMPTY_DIR, exist_ok=True)
    ff = _find_ffmpeg()
    colors = ["0x3A7CA5", "0x6A994E", "0xBC4749"]
    if ff is None:
        return {"ffmpeg": None, "samples": []}
    made = []
    for i, color in enumerate(colors, start=1):
        out = os.path.join(SAMPLE_DIR, f"sample_{i}.mp4")
        if not os.path.isfile(out):
            cmd = [
                ff, "-y",
                "-f", "lavfi", "-i", f"color=c={color}:s=320x240:r=15:d=2",
                "-f", "lavfi", "-i", f"sine=frequency={300 + i * 60}:duration=2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest", "-movflags", "+faststart", out,
            ]
            try:
                subprocess.run(cmd, capture_output=True, timeout=60, check=True)
            except Exception:
                # 回退 mpeg4，保证文件存在即可（视频库只按扩展名 + ffprobe 时长）
                cmd[cmd.index("libx264")] = "mpeg4"
                subprocess.run(cmd, capture_output=True, timeout=60, check=True)
        if os.path.isfile(out):
            made.append(out)
    return {"ffmpeg": ff, "samples": made}


# --------------------------------------------------------------------------- #
# 控件树抽取
# --------------------------------------------------------------------------- #
def _color_hex(c):
    try:
        if c is not None and c.isValid():
            return c.name()
    except Exception:
        pass
    return None


def _font_info(w):
    f = w.font()
    weight = None
    weight_name = None
    try:
        weight = int(f.weight())
        weight_name = f.weight().name if hasattr(f.weight(), "name") else None
    except Exception:
        pass
    return {
        "pointSize": f.pointSizeF() if f.pointSizeF() > 0 else None,
        "pixelSize": f.pixelSize() if f.pixelSize() > 0 else None,
        "weight": weight,
        "weightName": weight_name,
        "family": f.family(),
    }


def _text_of(w):
    for attr in ("text", "currentText", "title"):
        fn = getattr(w, attr, None)
        if callable(fn):
            try:
                v = fn()
                if isinstance(v, str) and v:
                    return v
            except Exception:
                pass
    return ""


def _geom_relative(w, win):
    g = w.geometry()
    try:
        pt = w.mapTo(win, w.rect().topLeft())
        return {"x": pt.x(), "y": pt.y(), "w": g.width(), "h": g.height()}
    except Exception:
        return {"x": g.x(), "y": g.y(), "w": g.width(), "h": g.height()}


def dump_tree(root, win, max_depth=MAX_DEPTH):
    """全量扁平遍历所有后代控件（带 depth 标记）；另返回 3 层以内的容器层级。"""
    from PySide6.QtCore import Qt
    from PySide6.QtWidgets import QWidget
    from PySide6.QtGui import QPalette

    records = []
    hierarchy = []

    def _record(w, depth):
        try:
            pal = w.palette()
            fg = _color_hex(pal.color(QPalette.ColorRole.WindowText))
            bg = _color_hex(pal.color(QPalette.ColorRole.Window))
            return {
                "depth": depth,
                "class": type(w).__name__,
                "objectName": w.objectName(),
                "text": _text_of(w),
                "geometry": _geom_relative(w, win),
                "font": _font_info(w),
                "fg": fg,
                "bg": bg,
                "enabled": bool(w.isEnabled()),
                "visible": bool(not w.isHidden()),
            }
        except Exception as e:
            return {
                "depth": depth, "class": type(w).__name__,
                "objectName": getattr(w, "objectName", lambda: "?")(),
                "text": "", "geometry": None, "font": None,
                "fg": None, "bg": None, "enabled": None, "visible": None,
                "error": str(e),
            }

    def walk(w, depth):
        if w is None:
            return
        rec = _record(w, depth)
        records.append(rec)
        if depth < max_depth:
            hierarchy.append(rec)
        try:
            children = w.findChildren(
                QWidget, options=Qt.FindChildOption.FindDirectChildrenOnly)
        except Exception:
            children = []
        for ch in children:
            walk(ch, depth + 1)

    walk(root, 0)
    return records, hierarchy


# --------------------------------------------------------------------------- #
# 页面解析 / 准备回调
# --------------------------------------------------------------------------- #
def _real(page):
    from vt_app.lazy_shell import _LazyPageShell
    if isinstance(page, _LazyPageShell):
        return page.ensure()
    return page


def pump(app, rounds=6, delay=0.12):
    for _ in range(rounds):
        app.processEvents()
        time.sleep(delay)
        app.processEvents()


def _drain_queue(win, prefix):
    """丢弃队列里指定前缀的遗留消息（避免 auto_load 的空目录扫描晚到覆盖样本）。"""
    leftover = []
    while not win.q.empty():
        msg = win.q.get()
        if not (isinstance(msg, tuple) and str(msg[0]).startswith(prefix)):
            leftover.append(msg)
    for msg in leftover:
        win.q.put(msg)


def prep_home(win, real, ctx):
    try:
        real.ensure_task_creation()
    except Exception:
        pass


def _ensure_engine(win, real):
    eng = getattr(real, "_engine_home", None) or getattr(real, "_engine", None)
    if eng is None:
        try:
            real._build_now("正在准备字幕引擎界面 …")
        except Exception:
            pass
        pump(QAPP, 16, 0.12)
        eng = getattr(real, "_engine_home", None) or getattr(real, "_engine", None)
    return eng


def _prep_engine_tab(attr, obj_name):
    def _(win, real, ctx):
        eng = _ensure_engine(win, real)
        ctx["engine"] = eng
        if eng is None:
            return
        target = getattr(eng, attr, None) if attr else getattr(real, "calib_page", None)
        if target is not None:
            try:
                eng.stackedWidget.setCurrentWidget(target)
                eng.pivot.setCurrentItem(obj_name)
            except Exception:
                pass
        pump(QAPP, 4, 0.1)
    return _


def _prep_settings(key):
    def _(win, real, ctx):
        real.show_detail(key)
        ctx["tree_root"] = real._detail_pages.get(key)
        pump(QAPP, 6, 0.12)
    return _


def _prep_library_data(win, real, ctx):
    import video_toolbox as engine
    _drain_queue(win, "lib_")
    real.dir_edit.setText(SAMPLE_DIR)
    real._busy = False
    folder = engine.clean_path(SAMPLE_DIR)
    # 同步跑扫描 worker，避开 auto_load 后台线程的时序竞争
    real._scan_worker(folder)
    pump(QAPP, 3, 0.1)
    for _ in range(10):
        pump(QAPP, 1, 0.1)
        if real.cards:
            break
    ctx["sampleCount"] = len(real.cards)


def _prep_library_empty(win, real, ctx):
    import video_toolbox as engine
    _drain_queue(win, "lib_")
    real.dir_edit.setText(EMPTY_DIR)
    real._busy = False
    real._scan_worker(engine.clean_path(EMPTY_DIR))
    pump(QAPP, 4, 0.1)
    ctx["sampleCount"] = len(real.cards)


def _pipeline_jobs():
    import features.pipeline.pipeline as pl
    chain = [s.key for s in pl.STAGES]
    done, running, waiting, failed = pl.DONE, pl.RUNNING, pl.WAITING, pl.FAILED

    def mk(jid, name, status, states):
        stages = {k: {"state": waiting, "error": "", "reason": "", "out": "", "ts": 0.0}
                  for k in chain}
        for k, st in states.items():
            stages[k] = {"state": st, "error": "", "reason": "", "out": "", "ts": 0.0}
        return {"id": jid, "name": name, "status": status, "chain": chain,
                "stages": stages, "bootstrap": False}

    return [
        mk("job-1", "鸣潮3.8_第四章先行映像.mp4", "转录中 · 2/7 阶段完成",
           {chain[0]: done, chain[1]: done, chain[2]: running}),
        mk("job-2", "ark_剧情合集_01.mp4", "等待合并音画",
           {chain[0]: done}),
        mk("job-3", "gfl2_作战记录.mp4", "下载失败：网络中断",
           {chain[0]: failed}),
    ]


def _prep_pipeline_data(win, real, ctx):
    ctx["jobs"] = _pipeline_jobs()
    real._rebuild(ctx["jobs"])
    pump(QAPP, 3, 0.1)
    ctx["jobCount"] = len(real.cards)


def _post_pipeline_data(win, real, ctx):
    # 延迟 attach / bus jobs 消息会用空列表清空注入任务；脚本内打桩屏蔽这些刷新路径，再注入。
    if ctx.get("jobs"):
        real.attach = lambda *a, **k: None
        real._refresh = lambda *a, **k: None
        real.on_state = lambda *a, **k: None
        real._rebuild(ctx["jobs"])
        pump(QAPP, 3, 0.1)
        try:
            real.list_box.update()
        except Exception:
            pass
    ctx["jobCount"] = len(real.cards)


def _prep_pipeline_empty(win, real, ctx):
    real._refresh = lambda *a, **k: None
    real.on_state = lambda *a, **k: None
    real._rebuild([])
    pump(QAPP, 4, 0.1)
    ctx["jobCount"] = len(real.cards)


# --------------------------------------------------------------------------- #
# 屏幕规格（id 冻结；extra=True 表示空/数据态变体，不计入 17 屏主清单）
# --------------------------------------------------------------------------- #
def build_specs():
    return [
        {"id": "home", "title": "首页", "attr": "home_page",
         "navPath": "导航 · 首页", "prepare": prep_home},
        {"id": "video", "title": "视频处理", "attr": "download_page",
         "navPath": "导航 · 视频处理（默认「视频下载」分段）"},
        {"id": "library", "title": "视频库（有数据）", "attr": "library_page",
         "navPath": "导航 · 视频库", "prepare": _prep_library_data, "extra": True},
        {"id": "library-empty", "title": "视频库（空态）", "attr": "library_page",
         "navPath": "导航 · 视频库 · 空目录", "prepare": _prep_library_empty,
         "extra": True},
        {"id": "live", "title": "实时字幕", "attr": "live_page",
         "navPath": "导航 · 实时字幕"},
        {"id": "subtitle-edit", "title": "字幕编辑", "attr": "subtitle_edit_page",
         "navPath": "导航 · 字幕编辑"},
        {"id": "pipeline", "title": "流水线（有数据）", "attr": "pipeline_page",
         "navPath": "导航 · 流水线", "prepare": _prep_pipeline_data,
         "post": _post_pipeline_data, "extra": True},
        {"id": "pipeline-empty", "title": "流水线（空态）", "attr": "pipeline_page",
         "navPath": "导航 · 流水线 · 空任务", "prepare": _prep_pipeline_empty,
         "extra": True},
        {"id": "harness", "title": "AI 托管", "attr": "harness_page",
         "navPath": "导航 · AI 托管（底部导航）"},
        {"id": "automation", "title": "自动化", "attr": "auto_page",
         "navPath": "导航 · 自动化（底部导航）"},
        {"id": "transcribe", "title": "语音转录", "attr": "subtitle_page",
         "navPath": "导航 · 字幕处理 · 语音转录",
         "prepare": _prep_engine_tab("transcription_interface", "TranscriptionInterface")},
        {"id": "translate", "title": "字幕翻译", "attr": "subtitle_page",
         "navPath": "导航 · 字幕处理 · 字幕翻译",
         "prepare": _prep_engine_tab("subtitle_optimization_interface", "SubtitleInterface")},
        {"id": "calib", "title": "字幕校准", "attr": "subtitle_page",
         "navPath": "导航 · 字幕处理 · 字幕校准",
         "prepare": _prep_engine_tab(None, "CalibrationInterface")},
        {"id": "settings-ai", "title": "全局 AI", "attr": "settings_page",
         "navPath": "设置 · 全局 AI", "prepare": _prep_settings("ai")},
        {"id": "settings-asr", "title": "ASR 语音识别", "attr": "settings_page",
         "navPath": "设置 · ASR 语音识别", "prepare": _prep_settings("asr")},
        {"id": "settings-engine", "title": "字幕引擎与校准", "attr": "settings_page",
         "navPath": "设置 · 字幕引擎与校准", "prepare": _prep_settings("subtitle")},
        {"id": "settings-storage", "title": "下载与存储", "attr": "settings_page",
         "navPath": "设置 · 下载与存储", "prepare": _prep_settings("download")},
        {"id": "settings-appearance", "title": "界面与外观", "attr": "settings_page",
         "navPath": "设置 · 界面与外观", "prepare": _prep_settings("appearance")},
        {"id": "settings-about", "title": "更新与关于", "attr": "settings_page",
         "navPath": "设置 · 更新与关于", "prepare": _prep_settings("maintenance")},
    ]


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
QAPP = None
WIN = None


def main():
    global QAPP, WIN
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="", help="只抓指定 id（逗号分隔）")
    ap.add_argument("--report", action="store_true", help="仅据已有清单重建报告")
    args = ap.parse_args()

    bootstrap_env()
    os.makedirs(OUT_DIR, exist_ok=True)

    only = {x.strip() for x in args.only.split(",") if x.strip()}

    import video_toolbox as engine  # noqa: E402
    engine.prepare_runtime_env()

    from PySide6.QtWidgets import QApplication  # noqa: E402
    from PySide6.QtGui import QFont  # noqa: E402
    from vt_app.scheduler import _SCHED, _StartupScheduler  # noqa: E402
    from vt_app.main_window import MainWindow  # noqa: E402
    from vt_fluent import applyAppStyleSheet  # noqa: E402
    import ui_theme  # noqa: E402

    QAPP = QApplication(sys.argv)
    _SCHED["inst"] = _StartupScheduler(QAPP)
    applyAppStyleSheet(QAPP)
    ui_theme.apply_startup_theme(QAPP)
    QAPP.setFont(QFont("Microsoft YaHei UI", 9))

    samples = ensure_samples()

    WIN = MainWindow([])
    WIN.resize(WIN_W, WIN_H)
    # 离屏屏幕仅 800x800：一旦 show()，窗口会被可用屏几何钳到 880x736。
    # 隐藏状态下 resize 可保持 1180x729，QWidget.grab() 仍离屏渲染整树。
    pump(QAPP, 8, 0.12)

    specs = build_specs()
    manifest = []
    for spec in specs:
        if only and spec["id"] not in only:
            continue
        entry = capture_screen(spec, engine, samples)
        manifest.append(entry)
        print(f"[{entry['captured'] and 'OK' or 'FAIL'}] {spec['id']:<20} "
              f"{entry.get('size', {})} controls={entry.get('controlCount')} "
              f"{entry['elapsedSec']:.2f}s")

    with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
        json.dump({"window": {"w": WIN_W, "h": WIN_H},
                   "samples": samples, "screens": manifest},
                  f, ensure_ascii=False, indent=2)
    print(f"\nmanifest -> {MANIFEST_PATH}")


def capture_screen(spec, engine, samples):
    t0 = time.perf_counter()
    entry = {
        "id": spec["id"], "title": spec["title"], "navPath": spec["navPath"],
        "png": f"refs/{spec['id']}.png",
        "treeJson": f"refs/{spec['id']}.json",
        "size": None, "captured": False, "source": "widget-grab",
        "controlCount": 0, "elapsedSec": 0.0, "extra": spec.get("extra", False),
        "error": None, "notes": "",
    }
    try:
        shell = getattr(WIN, spec["attr"], None)
        if shell is None:
            raise RuntimeError(f"主窗口无属性 {spec['attr']}")
        real = _real(shell)
        ctx = {}
        if spec.get("prepare"):
            spec["prepare"](WIN, real, ctx)
        WIN.switchTo(shell)
        WIN.resize(WIN_W, WIN_H)
        pump(QAPP, 8, 0.12)
        if spec.get("post"):
            spec["post"](WIN, real, ctx)
            pump(QAPP, 2, 0.1)

        root = ctx.get("tree_root", real)
        # 截图：整窗 grab（offscreen 无窗口边框，客户区即整窗）
        pm = WIN.grab()
        png_path = os.path.join(OUT_DIR, f"{spec['id']}.png")
        pm.save(png_path)
        w, h = pm.width(), pm.height()
        entry["size"] = {"w": w, "h": h}

        controls, hierarchy = dump_tree(root, WIN)
        entry["controlCount"] = len(controls)
        entry["captured"] = True
        if ctx.get("sampleCount") is not None:
            entry["notes"] = f"样本卡片数={ctx['sampleCount']}"
        if ctx.get("jobCount") is not None:
            entry["notes"] = f"任务卡片数={ctx['jobCount']}"

        tree = {
            "id": spec["id"], "title": spec["title"],
            "navPath": spec["navPath"], "captured": True,
            "window": {"w": WIN_W, "h": WIN_H},
            "size": {"w": w, "h": h},
            "root": {"class": type(root).__name__,
                     "objectName": root.objectName()},
            "controlCount": len(controls),
            "hierarchyDepth": MAX_DEPTH,
            "colorNote": "fg/bg 取自 palette 的 WindowText/Window 角色；透明背景控件的 bg "
                         "可能返回 #000000，实际底色以所属卡片令牌为准（见 design-tokens.json）。",
            "hierarchy": hierarchy,
            "controls": controls,
        }
        with open(os.path.join(OUT_DIR, f"{spec['id']}.json"),
                  "w", encoding="utf-8") as f:
            json.dump(tree, f, ensure_ascii=False, indent=2)
    except Exception as e:
        entry["error"] = f"{type(e).__name__}: {e}"
        entry["notes"] = traceback.format_exc(limit=3)
    entry["elapsedSec"] = round(time.perf_counter() - t0, 3)
    return entry


if __name__ == "__main__":
    main()
