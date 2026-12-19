# -*- coding: utf-8 -*-
# @version 4.26.0
"""界面美化：主题感知的全局视觉体系 + 每个导航板块自定义背景图。

两块能力，配置都持久化在 `data/ui_custom.json`（engine.DATA_DIR 下），
全部改动立即生效、重启保持：

1) 全局视觉体系（所有页面统一换新，**主题感知**）：
   · build_app_qss()  → 全局 QSS：输入框/菜单/工具提示/滚动条/进度条，
     深色主题用深色规范（#2B2E33 底、#3A3E45 边），浅色主题用浅灰底浅边；
   · 输入类控件成套补齐  → 数字框的上下箭头、下拉框的箭头、复选框的方框
     都换成与主题同色的小图形（QPainter 现场生成 PNG，见 _input_icon），
     不再露出系统原生的老式三角箭头/方框；
   · dialog_palette() / dialog_qss() → 顶层对话框（颜色选择框等）的兜底
     主题：这类框由 Qt 自己构造，会从父窗口继承 palette，「字幕编辑」页
     是深色控制台风格，浅色主题下就会整块发暗（用户截图反馈）；
   · UICard           → 统一卡片皮肤：圆角 10、1px 描边、hover 提亮，
     深色下 #26292E 实底、浅色下白色实底（card() 与视频库缩略图卡共用）；
   · 主题色可配置     → ACCENT_PRESETS 预设色板，点一下 setThemeColor
     全局生效并持久化（输入框聚焦/滑杆/QSS 同步取当前主题色）；
   · 主题三档持久化   → 深色/浅色/跟随系统记进配置，切换时**立即**重应用
     全局 QSS + 通知已注册控件（on_theme_change / connect_theme）重启保持；
     「跟随系统」档在系统深浅切换时也会自动跟随（qconfig.themeChanged）。

2) 每个板块自定义背景图（v1.13.x 已有，本次增强）：
   六个导航页（视频处理/视频库/字幕处理/字幕编辑/流水线/设置）可各自铺一张
   背景图，另有「全局背景」兜底；新增「背景模糊」开关（预模糊缓存，
   不拖累重绘），遮罩为主题感知的竖向渐变：深色主题压暗（黑色）、
   浅色主题雾白提亮（白色）——两档下前景文字都可读。
   另提供**卡片不透明度**（v1.14.x）：与是否设置背景图无关，0 为卡片
   全透明（直接透出背景图/实底），100 为完全不透明——六页卡片共用同一
   底色 alpha，观感一致。

实现方式（刻意选最保守的一种）：
  · 对页面 QWidget 做**实例级 paintEvent 覆盖**——先调原 QWidget.paintEvent
    保留既有底色/样式，再按 cover 模式画背景图，最后叠主题遮罩。
  · **未设置背景图时什么都不画**：与改造前逐像素一致，不影响自检基线。
  · 子控件内容层不动：输入框/列表/表格保持实底，卡片底色由
    section_dim 统一控制；背景图透出时仍保留文字可读性。
  · 不写注册表、不碰其它配置文件；损坏/缺失的配置一律回退默认。

线程约定：全部接口只能在**主线程**调用（QWidget 绘制本就要求如此）。

已知边界：
  · 背景只铺**内容区**（导航条/标题栏保持 Mica 原样）；
  · 「字幕处理」页内嵌引擎界面自带部分不透明容器，背景能透出的范围以
    容器透明度为准；
  · 「字幕编辑」页的视频画面是 mpv 原生子窗口，始终不透明，属于预期；
  · 波形时间轴/字幕表/媒体控制条保持「深色控制台」风格（与剪映等一致），
    不随浅色主题翻转——浅色页面里深色时间轴是专业剪辑软件的常态。
"""

import json
import os

from PySide6.QtCore import QEvent, QObject, QPointF, QRectF, Qt
from PySide6.QtGui import (QColor, QLinearGradient, QPainter, QPalette, QPen,
                           QPolygonF, QPixmap)
from PySide6.QtWidgets import (QApplication, QGraphicsBlurEffect, QGraphicsScene,
                             QWidget)

import video_toolbox as engine

#: 配置文件名（落在 engine.DATA_DIR，与 subtitle_style.json 同级）
CONFIG_FILE = "ui_custom.json"

#: 板块定义：(配置键, 显示名)。键与 MainWindow.page_by_key() 一致。
PAGE_DEFS = [
    ("download", "视频处理"),
    ("library", "视频库"),
    ("subtitle", "字幕处理"),
    ("edit", "字幕编辑"),
    ("pipeline", "流水线"),
    ("settings", "设置"),
]

#: 全部合法配置键（含 global 兜底键）
_ALL_KEYS = tuple([k for k, _ in PAGE_DEFS] + ["global"])

#: 默认暗化比例（%）。背景图上叠一层暗色遮罩，0=原图直出，100=完全盖住背景图。
DEFAULT_DIM = 55
#: 暗化上限（%）——允许用户完全盖住背景图
DIM_MAX = 100

#: 卡片底色不透明度（%）。0=卡片全透明（透出背景图），100=完全不透明。
#: 注意这是「不透明度」而不是反过来的「透明度」：0 必须真的是透明。
#: 默认 50 保留卡片应有的表面感；显式保存 0 的用户仍会得到全透明。
DEFAULT_SECTION_DIM = 50
#: 卡片底色不透明度上限（%）
SECTION_DIM_MAX = 100

#: 背景模糊半径（px，固定档；开关式而非连续可调，避免每次重绘都算模糊）
BLUR_RADIUS = 24

# ---------------------------------------------------------------------- #
# 设计 token（深色 = 原「UI 美化设计」深色规范；浅色 = 同构的浅色规范）
# ---------------------------------------------------------------------- #
#: 默认主题色（设计稿确认的亮绿；旧品牌绿 #2F8D63 保留在预设里可一键切回）
DEFAULT_ACCENT = "#45C877"
#: 主题色预设（设置页「界面」卡片里点选；首项为默认，第二项为旧品牌绿）
ACCENT_PRESETS = ["#45C877", "#2F8D63", "#3B82F6", "#06B6D4",
                  "#8B5CF6", "#EC4899", "#F59E0B", "#EF4444"]

#: 深色设计 token。键集与 TOKENS_LIGHT 完全一致（新增键两表同步加）：
#:   card*          UICard 三态底色 / 描边
#:   input_bg*      输入类控件（QLineEdit/QTextEdit/QSpinBox）底色
#:                  ⚠️ 浅色档是**浅灰**而非纯白：卡片本身就是白的，纯白输入框
#:                  在白卡上只剩一圈极淡的描边，看上去像"没画完的空白条"
#:                  （用户截图反馈）。聚焦时转白 + 主题色描边，形成反馈。
#:   border*        通用描边 / hover 描边（QSS + 滚动条）
#:   text / text_dim / check_text   文字 / 弱文字 / 复选框文字
#:   menu_bg / menu_item_sel        菜单与工具提示底 / 菜单选中项底
#:   page_base      背景图下先铺的实底（RGB 元组）
#:   shade          背景遮罩色（RGB 元组）：深色=黑（压暗），浅色=白（雾化）
#:   log_bg / log_text / log_dim    日志控制台底 / 正文 / 时间戳等弱字
TOKENS_DARK = {
    "bg": "#14171A",
    "nav": "#1A1D21",
    "card": "#202328",
    "card_hover": "#262A30",
    "card_pressed": "#1B1E22",
    "card_border": "#31353B",
    "card_border_hover": "#40464E",
    "input_bg": "#1A1D21",
    "input_bg_focus": "#23272C",
    "input_disabled_bg": "#202328",
    "border": "#31353B",
    "border_hover": "#40464E",
    "text": "#E7E9EC",
    "text_dim": "#9BA0A8",
    "check_text": "#C9CDD3",
    "menu_bg": "#202328",
    "menu_item_sel": "#2D3238",
    "page_base": (20, 23, 26),
    "shade": (8, 10, 12),
    "log_bg": "#14171A",
    "log_text": "#D6D9DD",
    "log_dim": "#858B93",
}

#: 浅色设计 token（与深色同构：白卡片浅描边、白输入框、白雾遮罩）。
TOKENS_LIGHT = {
    "bg": "#F2F4F6",
    "nav": "#FBFCFD",
    "card": "#FFFFFF",
    "card_hover": "#F7F9FA",
    "card_pressed": "#EFF2F4",
    "card_border": "#E2E6EA",
    "card_border_hover": "#C7CDD4",
    "input_bg": "#F6F8FA",
    "input_bg_focus": "#FFFFFF",
    "input_disabled_bg": "#F1F3F5",
    "border": "#E2E6EA",
    "border_hover": "#C4CAD2",
    "text": "#1F2329",
    "text_dim": "#697077",
    "check_text": "#3F444B",
    "menu_bg": "#FFFFFF",
    "menu_item_sel": "#EDF0F4",
    "page_base": (242, 244, 246),
    "shade": (255, 255, 255),
    "log_bg": "#F4F6F8",
    "log_text": "#33383E",
    "log_dim": "#82898F",
}

#: v3 共用尺寸：只在页面/卡片层使用，不强行覆盖第三方引擎内部布局。
UI_METRICS = {
    "page_margin_x": 22,
    "page_margin_top": 16,
    "page_margin_bottom": 14,
    "card_pad_x": 14,
    "card_pad_top": 12,
    "card_pad_bottom": 14,
    "card_gap": 10,
    "card_radius": 10,
    "control_radius": 6,
    "button_height": 30,
    "input_height": 30,
    "log_height": 150,
}

#: 合法主题档
_THEME_MODES = ("dark", "light", "auto")

# 运行期状态
#: 已注册的页面 {key: QWidget}（paintEvent 已被覆盖的页面）
_REG = {}
#: 轻注册页面 {id: QWidget}——只参与 refresh 重绘，不挂背景/遮罩。
#: 用于 _REG 之外的页面（首页/自动化页/AI 托管页）：它们的 UICard 是
#: 绘制时现取 token 的，切主题后若不 update 就停在旧色，要等 hover/点击
#: 才换（2026-10-20 复现：用户反馈「切主题后点一下颜色才统一」）。
_REPAINT_ONLY = {}
#: QPixmap 缓存 {path: (mtime, QPixmap)}——避免每次重绘都读盘
_PIX_CACHE = {}
#: 模糊图缓存 {(path, mtime): QPixmap}
_BLUR_CACHE = {}
#: 首帧后需补模糊重绘的页面（2026-10-20：首帧先画原图 + 暗化遮罩，
#: 模糊图在下一轮事件循环算好再重绘——背景有遮罩，过渡不可感）。
_BLUR_DEFERRED = set()
#: 小图形（箭头/勾）缓存 {(kind, color, size): QSS 用的 url 片段}
_ICON_CACHE = {}
#: 内存中的配置副本（懒加载；写穿到磁盘）
_CFG = None
#: 主题变化回调列表（connect_theme 注册，weakref 保证不拖住控件）
_THEME_HOOKS = []


# ---------------------------------------------------------------------- #
# 配置读写
# ---------------------------------------------------------------------- #
def _config_path():
    """ui_custom.json 的绝对路径（数据根目录下）。"""
    try:
        return os.path.join(engine.DATA_DIR, CONFIG_FILE)
    except Exception:
        return os.path.join("data", CONFIG_FILE)


def _default_cfg():
    """默认配置结构（accent/theme/blur/mica 为 v2 新增键，旧文件缺省即默认）。"""
    return {"version": 2, "dim": DEFAULT_DIM, "blur": False,
            "accent": DEFAULT_ACCENT, "theme": "dark", "mica": True,
            "section_dim": DEFAULT_SECTION_DIM,
            "backgrounds": {k: "" for k in _ALL_KEYS}}


def _load_cfg():
    """读配置；损坏/缺失一律回退默认结构（绝不抛异常拖垮启动）。"""
    global _CFG
    if _CFG is not None:
        return _CFG
    cfg = _default_cfg()
    try:
        # utf-8-sig：兼容记事本/PowerShell 写出的带 BOM 文件
        with open(_config_path(), encoding="utf-8-sig") as f:
            raw = json.load(f)
        if isinstance(raw, dict):
            dim = raw.get("dim", DEFAULT_DIM)
            if isinstance(dim, int) and 0 <= dim <= DIM_MAX:
                cfg["dim"] = dim
            blur = raw.get("blur")
            if isinstance(blur, bool):
                cfg["blur"] = blur
            mica = raw.get("mica")
            if isinstance(mica, bool):
                cfg["mica"] = mica
            sdim = raw.get("section_dim")
            if isinstance(sdim, int) and 0 <= sdim <= SECTION_DIM_MAX:
                cfg["section_dim"] = sdim
            accent = raw.get("accent")
            if isinstance(accent, str) and QColor(accent).isValid():
                cfg["accent"] = accent.strip()
            theme = raw.get("theme")
            if theme in _THEME_MODES:
                cfg["theme"] = theme
            bgs = raw.get("backgrounds")
            if isinstance(bgs, dict):
                for k in _ALL_KEYS:
                    v = bgs.get(k)
                    if isinstance(v, str):
                        cfg["backgrounds"][k] = v.strip()
    except Exception:
        pass
    _CFG = cfg
    return _CFG


def _save_cfg():
    """写穿配置到磁盘；失败只吞掉（下次修改会再试，不影响界面）。"""
    try:
        with open(_config_path(), "w", encoding="utf-8") as f:
            json.dump(_load_cfg(), f, ensure_ascii=False, indent=2)
    except Exception:
        pass


# ---------------------------------------------------------------------- #
# 背景图（板块级）
# ---------------------------------------------------------------------- #
def get_dim():
    """当前背景暗化比例（0-100 的整数百分比）。0=原图直出。"""
    return int(_load_cfg()["dim"])


def set_dim(value):
    """设置背景暗化比例（0-100），立即重绘全部已注册页面并持久化。"""
    value = max(0, min(DIM_MAX, int(value)))
    _load_cfg()["dim"] = value
    _save_cfg()
    refresh()


def get_blur():
    """背景模糊开关（bool）。"""
    return bool(_load_cfg()["blur"])


def set_blur(on):
    """开/关背景模糊，立即重绘全部已注册页面并持久化。"""
    _load_cfg()["blur"] = bool(on)
    _save_cfg()
    refresh()


def get_section_dim():
    """卡片底色不透明度（0-100 的整数百分比）。

    与 dim（背景遮罩）不同：这个值**与是否设置背景图无关**，作用在
    每个卡片（UICard）底色的 alpha 上——0 = 卡片全透明，100 = 实色。
    是让六页视觉风格一致的统一层。
    """
    return int(_load_cfg()["section_dim"])


def set_section_dim(value):
    """设置卡片底色不透明度（0-100），立即重绘并持久化。

    0 必须是真正的全透明：早期实现把该值当成"透明度"反向换算，
    导致 0 反而变成纯色不透明，用户实测反馈已纠正。
    """
    value = max(0, min(SECTION_DIM_MAX, int(value)))
    _load_cfg()["section_dim"] = value
    _save_cfg()
    refresh(deep=True)


def section_dim_card_fill(state="card"):
    """所有卡片**统一**的底色：token 三态 + 卡片不透明度。

    无论是否开启遮罩，UICard 与 qfluentwidgets 原生卡片都从这里取色，
    保证任何滑条位置下两者完全同色同透明度。
    sdim=0 → 全透明（透出背景图）；
    sdim=100 → 完全不透明 token 色；
    state ∈ card / card_hover / card_pressed。
    """
    sdim = get_section_dim()
    c = QColor(tokens()[state])
    c.setAlpha(max(0, min(255, int(round(sdim / 100.0 * 255)))))
    return c


def get_bg(key):
    """某板块单独设置的背景图路径；未设置返回 ''。"""
    return _load_cfg()["backgrounds"].get(key, "")


def get_effective_bg(key):
    """板块实际生效的背景：优先单独设置，否则用全局背景。"""
    path = get_bg(key)
    return path if path else get_bg("global")


def has_any_bg():
    """是否已有任一板块（或全局）设置了背景图。

    暗化/模糊只影响背景图，一张背景都没有时调它们不会有任何可见变化。
    """
    return any(get_effective_bg(k) for k in _ALL_KEYS)


def set_bg(key, path):
    """设置板块（或 global）背景图；空路径等价于清除。立即生效并持久化。"""
    if key not in _ALL_KEYS:
        return
    _load_cfg()["backgrounds"][key] = (path or "").strip()
    _save_cfg()
    refresh()


def clear_bg(key):
    """清除板块（或 global）背景图。立即生效并持久化。"""
    set_bg(key, "")


# ---------------------------------------------------------------------- #
# 主题色 / 主题档
# ---------------------------------------------------------------------- #
def get_accent():
    """当前主题色（#RRGGBB）。"""
    return _load_cfg()["accent"]


def _apply_app_qss(app):
    """应用全局 QSS；内容没变就跳过（2026-10-20 性能优化）。

    app.setStyleSheet() 是应用级整份替换——任何一次调用都会让 Qt 全应用
    失效样式缓存并重刷控件树。同值调用（重复设同一份 QSS）纯属浪费，
    先与 app.styleSheet() 比对再决定是否真设。
    """
    if app is None:
        return
    try:
        qss = build_app_qss()
        if qss != app.styleSheet():
            app.setStyleSheet(qss)
    except Exception:
        pass


#: 参与「主题色逐控件覆盖」的普通 Qt 控件类（惰性导入）。
#: vt_fluent 自绘控件不在此列——它们的 accent 经 ThemeColor 七档派生 +
#: styleSheetManager 的 lazy 链路生效（见 vt_fluent/_theme.py）。
_PLAIN_ACCENT_CLASSES = None


def _plain_accent_classes():
    global _PLAIN_ACCENT_CLASSES
    if _PLAIN_ACCENT_CLASSES is None:
        from PySide6.QtWidgets import (QComboBox, QDoubleSpinBox, QLineEdit,
                                       QPlainTextEdit, QProgressBar,
                                       QSpinBox, QTextEdit)
        _PLAIN_ACCENT_CLASSES = (QLineEdit, QTextEdit, QPlainTextEdit,
                                 QSpinBox, QDoubleSpinBox, QComboBox,
                                 QProgressBar)
    return _PLAIN_ACCENT_CLASSES


#: build_app_qss + app.qss 的规则按「选择器里出现的类名」索引（缓存）。
_PLAIN_RULE_INDEX = {}
#: 逐控件最终表缓存：键 = (类名, objectName, accent, 深浅, groups)。
_PLAIN_QT_CACHE = {}


def _split_rules_simple(text):
    """QSS 文本 → [(selector, block)]（去注释；本库 QSS 无嵌套块）。"""
    import re
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    rules, pos, n = [], 0, len(text)
    while pos < n:
        b = text.find("{", pos)
        if b < 0:
            break
        c = text.find("}", b)
        if c < 0:
            break
        sel = text[pos:b].strip()
        if sel:
            rules.append((sel, text[b + 1:c]))
        pos = c + 1
    return rules


def _selector_classes(sel):
    import re
    return {t for t in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", sel)
            if t[:1].isupper()}


def _plain_rule_index():
    """把「普通 Qt 控件的全局 QSS」按类名索引（build_app_qss + app.qss）。

    2026-10-20：app 级样式表一旦内容变化，Qt 会对**全部**控件重刷
    （实测单发 3~13s 且与内容大小无关），所以主题切换不能再碰 app 级表。
    这里把两份全局表的规则按「选择器里出现过的类名」拆开，交给逐控件
    小表机制（_PlainAccentFilter / refresh_plain_accent）分发。
    """
    key = (get_accent(), is_dark(),
           os.environ.get("VT_UI_QSS_GROUPS", "").strip())
    hit = _PLAIN_RULE_INDEX.get(key)
    if hit is not None:
        return hit
    texts = [build_app_qss()]
    try:
        from vt_fluent._theme import _QSS_DIR
        app_qss = os.path.join(_QSS_DIR, "app.qss")
        if os.path.isfile(app_qss):
            with open(app_qss, encoding="utf-8") as f:
                texts.append(f.read())
        else:
            engine._append_log("startup.log",
                               "[W] QSS 文件缺失: %s" % app_qss, dedup=False)
    except Exception as e:
        try:
            engine._append_log("startup.log",
                               "[W] QSS 读取失败: %s" % e, dedup=False)
        except Exception:
            pass
    index = {}
    for text in texts:
        for sel, block in _split_rules_simple(text):
            for cls in _selector_classes(sel):
                index.setdefault(cls, []).append("%s {%s}" % (sel, block))
    _PLAIN_RULE_INDEX[key] = index
    return index


def plain_accent_qss(widget):
    """普通 Qt 控件的完整样式表（原 app 级全局 QSS 的逐控件化）。

    组成 = 全局表里与该控件类系相关的规则（build_app_qss + app.qss）
         + 合并 QSS 的类系切片（**放最后**：同特异性下后者胜，保住
           「fluent 规则优先于 plain 全局规则」的既有裁决顺序）。

    返回 None = 不适用（已由 vt_fluent 管理 / 无相关规则）。
    """
    try:
        from vt_fluent import styleSheetManager as _ssm
        if widget in _ssm.widgets:
            return None                      # 自绘控件：走 fluent lazy 链
    except Exception:
        pass
    from PySide6.QtWidgets import QWidget as _QW
    if not isinstance(widget, _QW):
        return None
    cls_names = tuple(c.__name__ for c in type(widget).__mro__)
    objname = widget.objectName() or ""
    ck = (cls_names, objname, get_accent(), is_dark(),
          os.environ.get("VT_UI_QSS_GROUPS", "").strip())
    hit = _PLAIN_QT_CACHE.get(ck)
    if hit is not None:
        return hit or None
    index = _plain_rule_index()
    plain = []
    for cls in cls_names:
        plain.extend(index.get(cls, ()))
    try:
        from vt_fluent import FluentStyleSheet
        from vt_fluent._theme import sliced_qss
        merged = sliced_qss(FluentStyleSheet.LABEL, widget)
    except Exception:
        merged = ""
    parts = []
    if plain:
        parts.append("\n".join(plain))
    if merged:
        parts.append(merged)
    raw = "\n".join(parts)
    if not raw:
        _PLAIN_QT_CACHE[ck] = ""
        return None
    # ⚠ 必须走 renderQss：app.qss / 合并切片的规则里是 --Token /
    # --ThemeColorXxx / --FontFamilies 模板占位符，直接 setStyleSheet 会
    # 让 Qt 拿到无效值（2026-10-20 视觉回归根因）。build_app_qss 部分
    # 已是真值，safe_substitute 对其无操作。
    try:
        from vt_fluent._theme import renderQss as _render
        out = _render(raw)
    except Exception:
        out = raw
    _PLAIN_QT_CACHE[ck] = out
    return out or None


def _set_plain_accent(widget, qss):
    """给控件装主题色小表（同值跳过；只接管空白或自己设过的表）。"""
    prev = widget.property("vt-accent-qss")
    if prev is not None:
        if qss == prev:
            return False
        widget.setProperty("vt-accent-qss", qss)
        widget.setStyleSheet(qss)
        return True
    if widget.styleSheet():
        return False                  # 有别人设的表，不碰
    widget.setProperty("vt-accent-qss", qss)
    widget.setStyleSheet(qss)
    return True


def refresh_plain_accent(app=None, root=None):
    """把主题色覆盖表同步到普通 Qt 控件（accent / 主题档变更后调用）。

    ``root`` 非空时只遍历该控件子树（含 root 自身）——引擎工作台并入主树后
    用它做局部刷新，避免每次全应用扫描。缺省仍是 ``app.allWidgets()``，
    向后兼容既有调用点。

    小表逐控件设置（含不可见控件——隐藏控件 setStyleSheet 不触发绘制），
    实测全量一遍 ~30ms；对比 app.setStyleSheet 全局重刷 ~355ms。
    新控件由 _PlainAccentFilter 在 Polish（首绘前）时兜底。

    ⚠ 「~30ms」是 QSS 渲染缓存**已热**时。首次冷缓存（引擎界面刚并入主树）
      实测 ≈1.8s——那条路径必须走下面的 :func:`refresh_plain_accent_sliced`。
    """
    app = app or QApplication.instance()
    if app is None:
        return 0
    if root is not None:
        try:
            widgets = [root] + root.findChildren(QWidget)
        except (RuntimeError, AttributeError):
            return 0
    else:
        widgets = app.allWidgets()
    n = 0
    for w in widgets:
        try:
            qss = plain_accent_qss(w)
            if qss and _set_plain_accent(w, qss):
                n += 1
        except Exception:
            continue                   # C++ 对象已删等，跳过
    return n


#: 分片刷新进度（见 refresh_plain_accent_sliced）。挂模块级而非控件上——
#: 主题色刷新是全局行为，同一时刻只应有一轮扫描在跑。
_ACCENT_SLICE = {"widgets": None, "i": 0}


def refresh_plain_accent_sliced(root=None, chunk=200):
    """分片版全量刷新：每轮最多处理 ``chunk`` 个控件。

    返回 ``True`` = 扫完了；``False`` = 还有剩余，**调用方下一轮再来**。
    设计给启动调度器用（``_defer`` 的任务体返回 False 会被保留重试）。

    为什么需要（2026-10-21）：引擎界面并入主树后首次全量刷新实测 ≈1.8s
    （`plain_accent_qss` 的 renderQss 缓存是冷的）。一次性扫完就是一次 1.8s
    的主线程冻结——正是用户说的「刚进入卡死」。分片后每轮 ≈30ms，配合调度器
    「用户一动鼠标就暂停」，这段预热彻底从体感里消失。
    """
    app = QApplication.instance()
    if app is None:
        return True
    st = _ACCENT_SLICE
    if st["widgets"] is None:
        try:
            st["widgets"] = ([root] + root.findChildren(QWidget)
                             if root is not None else list(app.allWidgets()))
        except (RuntimeError, AttributeError):
            st["widgets"] = []
        st["i"] = 0
    ws = st["widgets"]
    end = min(len(ws), st["i"] + max(1, int(chunk)))
    for w in ws[st["i"]:end]:
        try:
            qss = plain_accent_qss(w)
            if qss:
                _set_plain_accent(w, qss)
        except Exception:
            continue                   # C++ 对象已删等，跳过
    st["i"] = end
    if end >= len(ws):
        st["widgets"] = None
        st["i"] = 0
        return True
    return False


#: 钩子类级预筛（2026-10-20）：type -> 是否可能与 plain/合并规则相交。
#: Polish 事件每个控件都会来一次（构造期实测 3.3 万次），先做一次 O(1)
#: 类名判定，绝大多数无关控件直接放行。
_FILTER_CLASS_RELEVANT = {}


def _qss_index_merged():
    """合并 QSS 的全部类名（按当前主题取一次）。"""
    from vt_fluent import FluentStyleSheet, qconfig as _qc
    from vt_fluent._theme import _qss_index
    _parsed, all_classes = _qss_index(FluentStyleSheet.LABEL, _qc.theme)
    return _parsed, all_classes


def _filter_relevant(obj):
    cls = type(obj)
    hit = _FILTER_CLASS_RELEVANT.get(cls)
    if hit is not None:
        return hit
    try:
        names = {c.__name__ for c in cls.__mro__}
        idx = _plain_rule_index()
        _parsed, merged_names = _qss_index_merged()
        hit = bool(names & (set(idx) | set(merged_names)))
    except Exception:
        hit = True
    _FILTER_CLASS_RELEVANT[cls] = hit
    return hit


class _PlainAccentFilter(QObject):
    """新普通 Qt 控件 Polish 时补主题色小表（app 级全局事件过滤器，单例）。

    QEvent.Polish 在控件**首绘之前**派发——此刻补表，第一帧即新主题色。
    已装过的同值小表不会重复设置（_set_plain_accent 同值跳过）。
    """

    def eventFilter(self, obj, e):
        if e.type() == QEvent.Type.Polish and isinstance(obj, QWidget):
            # 注：曾试过类级预筛（_filter_relevant），实测构造期 33k 次调用
            # 累计 0.51s，净亏——绝大多数 Polish 都落在目标类上，预筛本身
            # 反而成了额外开销。保持直接调用（2026-10-20 实测结论）。
            try:
                qss = plain_accent_qss(obj)
                if qss:
                    _set_plain_accent(obj, qss)
            except Exception:
                pass
        return False


def install_plain_accent_hook(app):
    """挂全局 Polish 钩子 + 首轮逐控件同步（幂等，启动时调一次）。"""
    if os.environ.get("VT_UI_PLAIN_QT_OFF"):
        return                          # 对照/排障：完全不装逐控件机制
    if app is None or getattr(app, "_vt_plain_accent_hook", False):
        return
    try:
        app.installEventFilter(_PlainAccentFilter(app))
        app._vt_plain_accent_hook = True
        refresh_plain_accent(app)
    except Exception:
        pass


def set_accent(hexcolor):
    """设置主题色：立即 setThemeColor + 重应用全局 QSS + 持久化。"""
    c = QColor(str(hexcolor).strip())
    if not c.isValid():
        return
    hexcolor = c.name().upper()
    if hexcolor == get_accent().upper():
        return                      # 同色：免整条重刷链（连点同一色板）
    _load_cfg()["accent"] = hexcolor
    _save_cfg()
    try:
        from vt_fluent import setThemeColor
        # lazy=True：只同步重刷「当前可见」控件的样式表；不可见页的控件打
        # dirty-qss 脏标记，等切到该页首次 paint 时由 DirtyStyleSheetWatcher
        # 补齐（事件过滤器先于绘制执行，不会出现旧样式帧）。稳态注册面
        # 几百个控件里大部分在压栈页里——全量重刷实测 ~800ms/次，lazy 后
        # ~5ms（见 scripts/dev/_bench_theme.py 实测）。
        setThemeColor(QColor(hexcolor), lazy=True)
    except Exception:
        pass
    try:
        if os.environ.get("VT_UI_PLAIN_QT_FULL"):
            _apply_app_qss(QApplication.instance())   # 逃生：旧的全量行为
        else:
            refresh_plain_accent(QApplication.instance())
    except Exception:
        pass
    refresh()


def get_theme_mode():
    """主题档（'dark' / 'light' / 'auto'）。"""
    return _load_cfg()["theme"]


def is_dark():
    """当前是否深色外观。

    dark/light 档直接判断；auto 档问 qfluentwidgets（setTheme(AUTO) 后
    它内部已把系统深浅解析进 qconfig.theme），解析不了再探系统、最终回退深色。
    """
    mode = get_theme_mode()
    if mode == "dark":
        return True
    if mode == "light":
        return False
    try:
        from vt_fluent import isDarkTheme
        return bool(isDarkTheme())
    except Exception:
        pass
    try:
        from vt_fluent import isDarkThemeMode
        return bool(isDarkThemeMode())
    except Exception:
        return True


def tokens():
    """当前主题的设计 token（dict；深浅两套键集一致，见 TOKENS_DARK 注释）。"""
    return TOKENS_DARK if is_dark() else TOKENS_LIGHT


def connect_theme(widget, fn):
    """注册控件级主题变化回调：主题档/系统深浅切换时调 `fn(widget)`。

    用 weakref 挂住控件——控件析构后回调自动失效并从列表里清掉，
    不会拖住页面无法回收。回调里通常重新 setStyleSheet + update。
    """
    import weakref
    ref = weakref.ref(widget)

    def _hook():
        w = ref()
        if w is None:
            _drop_hook(_hook)
            return
        try:
            fn(w)
        except RuntimeError:
            # C++ 对象已删（Python 包装还在的窗口期）
            _drop_hook(_hook)
        except Exception:
            pass

    _THEME_HOOKS.append(_hook)


def _drop_hook(hook):
    try:
        _THEME_HOOKS.remove(hook)
    except ValueError:
        pass


def _fire_theme_hooks():
    """依次调用主题回调；单个失败不影响其他控件。"""
    for hook in list(_THEME_HOOKS):
        try:
            hook()
        except Exception:
            pass


def set_theme_mode(mode):
    """设置并持久化主题档；**立即**重应用全局 QSS + 通知控件 + 深度重绘。

    旧实现只 setTheme + 刷新页面背景——导航条/标题栏切了浅色，卡片、
    输入框、背景遮罩还停在深色 token 上，就是「浅色页面里一半深一半浅」
    的根源。现在切档后重生成 QSS（UICard/遮罩走 paintEvent 自然取新色）。

    2026-10-20：setTheme 走 lazy=True——全量重刷在真实界面（注册面
    ~2233 控件）实测 43s（=「切主题直接卡死」），lazy 只同步当前可见
    控件、不可见页打 dirty-qss 由 DirtyStyleSheetWatcher 首绘前补齐，
    切档降到亚秒级。
    """
    if mode not in _THEME_MODES:
        return
    _load_cfg()["theme"] = mode
    _save_cfg()
    try:
        from vt_fluent import setTheme
        setTheme(qtheme(), lazy=True)
    except Exception:
        pass
    try:
        if os.environ.get("VT_UI_PLAIN_QT_FULL"):
            _apply_app_qss(QApplication.instance())   # 逃生：旧的全量行为
        else:
            # 2026-10-20：不再重设 app 级全局 QSS——一次 app.setStyleSheet
            # 会全应用 re-polish（实测 3~13s，与内容大小无关）。全局规则已
            # 逐控件化（plain_accent_qss），这里只做逐控件同步。
            refresh_plain_accent(QApplication.instance())
    except Exception:
        pass
    _fire_theme_hooks()
    refresh(deep=True)


def qtheme():
    """配置里的主题档 → qfluentwidgets.Theme 枚举。"""
    from vt_fluent import Theme
    return {"dark": Theme.DARK, "light": Theme.LIGHT,
            "auto": Theme.AUTO}.get(get_theme_mode(), Theme.DARK)


def get_mica():
    """云母特效开关（bool）。仅持久化状态；窗口效果由主窗口应用。"""
    return bool(_load_cfg()["mica"])


def set_mica(on):
    """持久化云母特效开关（窗口效果由设置页立即应用到主窗口）。"""
    _load_cfg()["mica"] = bool(on)
    _save_cfg()


def apply_startup_theme(app):
    """main() 里一次性应用：主题档 + 主题色 + 全局 QSS。

    「跟随系统」档：qfluentwidgets 的 setTheme(AUTO) 自身会监听系统深浅，
    这里再挂 qconfig.themeChanged——系统深浅翻转时重应用全局 QSS、通知
    已注册控件并深度重绘（否则只有 fluent 组件跟着变，我们的 QSS/卡片
    停在旧外观上）。信号挂接失败只影响 auto 跟随，不影响启动。
    """
    import time as _t
    _t0 = _t.perf_counter()

    def _note(tag):
        try:
            engine._append_log("startup.log", f"theme[{tag}] {_t.perf_counter()-_t0:.2f}s", dedup=False)
        except Exception:
            pass

    from vt_fluent import setTheme, setThemeColor
    setTheme(qtheme())
    _note("setTheme")
    setThemeColor(QColor(get_accent()))
    _note("setThemeColor")
    install_plain_accent_hook(app)
    _note("accent_hook")
    try:
        from vt_fluent import qconfig

        def _on_theme_changed(*_):
            try:
                refresh_plain_accent(app)
            except Exception:
                pass
            _fire_theme_hooks()
            refresh(deep=True)

        qconfig.themeChanged.connect(_on_theme_changed)
    except Exception:
        pass
    if os.environ.get("VT_NO_UI_QSS"):
        return
    # ⚠ 必须在这里同步设置（2026-10-20 实测反证：延后到首帧之后时树已建满，
    # 一次全应用 re-polish 要 8.7s；apply_startup_theme 在 MainWindow 之前
    # 调用，此刻树是空的，代价≈0）。
    try:
        _apply_app_qss(app)
        _note("apply_app_qss")
    except Exception:
        pass


# ---------------------------------------------------------------------- #
# 小图形资源（QSS 的 image 只吃文件路径，所以现场画一枚 PNG 落盘）
# ---------------------------------------------------------------------- #
def _tint(color, alpha):
    """十六进制色 → `rgba(r, g, b, a)` 字符串（QSS 里做半透明 tint）。"""
    c = QColor(color)
    if not c.isValid():
        c = QColor(DEFAULT_ACCENT)
    return "rgba(%d, %d, %d, %.2f)" % (c.red(), c.green(), c.blue(), alpha)


def _icon_path(kind, color, size=10):
    """生成/复用一枚小图形 PNG，返回 QSS 可用的 `url("...")` 片段。

    `kind`：up（上箭头）/ down（下箭头）/ check（对勾）。
    颜色写进文件名——切主题时颜色变、取到的就是另一个文件，不会出现
    "旧主题的箭头被 QPixmap 缓存住"这种问题。

    没有 QApplication（纯逻辑单测）时返回 "none"：既省去无谓落盘，也避免
    在 app 之前构造 QPixmap 直接 abort（本仓踩过：QPixmap 必须在 app 之后）。
    """
    key = (kind, str(color), int(size))
    if key in _ICON_CACHE:
        return _ICON_CACHE[key]
    if QApplication.instance() is None:
        return "none"
    url = "none"
    try:
        d = os.path.join(engine.DATA_DIR, "ui_assets")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "%s_%s_%d.png" % (
            kind, str(color).lstrip("#").lower(), int(size)))
        if not os.path.exists(path):
            pm = QPixmap(int(size), int(size))
            pm.fill(Qt.transparent)
            p = QPainter(pm)
            # ⚠ 本 try 的 except 会吞异常，故 end() 必须自己兜底：PySide6 下
            # 下面任一句出错若跳过 end()，QPainter 析构时仍处 Active 会直接
            # **abort 进程**（0xC0000409，Python 的 try/except 救不回来）。
            # 实测触发路径：drawPolyline 可变参数是 PyQt5 语法，PySide6 抛
            # TypeError ⇒ 启动在 build_app_qss 处整个崩掉。
            try:
                p.setRenderHint(QPainter.Antialiasing, True)
                pen = QPen(QColor(color), 1.4)
                pen.setCapStyle(Qt.RoundCap)
                pen.setJoinStyle(Qt.RoundJoin)
                p.setPen(pen)
                s = float(size)
                if kind == "up":
                    pts = (QPointF(s * 0.22, s * 0.64),
                           QPointF(s * 0.50, s * 0.34),
                           QPointF(s * 0.78, s * 0.64))
                elif kind == "down":
                    pts = (QPointF(s * 0.22, s * 0.36),
                           QPointF(s * 0.50, s * 0.66),
                           QPointF(s * 0.78, s * 0.36))
                else:                       # check
                    pts = (QPointF(s * 0.22, s * 0.52),
                           QPointF(s * 0.42, s * 0.72),
                           QPointF(s * 0.78, s * 0.26))
                # PySide6 的 QPainter.drawPolyline 只收**一个**图形对象
                # （QPolygonF/QPainterPath），不再像 PyQt5 那样收可变个
                # QPointF。传点序列给 QPolygonF 即可，语义完全等价。
                p.drawPolyline(QPolygonF(list(pts)))
            finally:
                p.end()
            pm.save(path, "PNG")
        url = '"%s"' % path.replace("\\", "/")
    except Exception:
        url = "none"
    _ICON_CACHE[key] = url
    return url


# ---------------------------------------------------------------------- #
# 全局 QSS
# ---------------------------------------------------------------------- #
#: build_app_qss 结果缓存（键 = (accent, 深浅, VT_UI_QSS_GROUPS)；
#: 切档/改色之外字符串不变，重复构建纯属浪费——2026-10-20 性能优化）。
_APP_QSS_CACHE = {}


def build_app_qss():
    """全局 QSS：按当前主题 token 生成（深色深底浅字，浅色白底深字）。

    只样式化**普通 Qt 控件**；qfluentwidgets 自绘组件（按钮/下拉/开关等）
    跟随 setThemeColor，不在这里硬管。应用级样式表会被控件自身样式表
    覆盖，内嵌字幕引擎界面自带完整样式，不受影响。

    排查开关：`VT_UI_QSS_GROUPS=input,menu,misc,scroll`（逗号分隔）只启用
    指定规则组——用于定位样式表与内嵌引擎界面的相性问题。
    规则组：line / textedit / spin / combo / check / menu / misc / scroll。
    """
    accent = get_accent()
    only = os.environ.get("VT_UI_QSS_GROUPS", "").strip()
    _ck = (accent, is_dark(), only)
    hit = _APP_QSS_CACHE.get(_ck)
    if hit is not None:
        return hit
    t = tokens()
    allow = ({s.strip() for s in only.split(",") if s.strip()}
             if only else {"line", "textedit", "spin", "combo", "check",
                           "menu", "misc", "scroll"})
    parts = []
    # ⚠️ 注意：不给 QLineEdit/QTextEdit 配 selection-background-color 等选区色
    # 不是因为崩溃——「字幕处理」页退出阶段偶发 native 段错误（rc≈139，
    # 约 1/3 概率）经 13 次有/无 QSS 对照确认是**既有的引擎内嵌界面退出
    # 时序问题**，与样式表无关（VT_NO_UI_QSS=1 也复现）。选区色省略只是
    # 顺带收敛样式面；选区高亮交给 qfluentwidgets 主题默认值。
    if "line" in allow:
        parts.append(f"""
QLineEdit {{
    background: {t['input_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 6px; padding: 3px 8px;
    min-height: 20px;
}}
QLineEdit:focus {{
    background: {t['input_bg_focus']}; border: 1px solid {accent};
}}
QLineEdit:disabled {{
    background: {t['input_disabled_bg']}; color: {t['text_dim']};
}}
""")
    if "textedit" in allow:
        parts.append(f"""
QTextEdit, QPlainTextEdit {{
    background: {t['input_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 6px; padding: 3px 8px;
}}
QTextEdit:focus, QPlainTextEdit:focus {{
    background: {t['input_bg_focus']}; border: 1px solid {accent};
}}
QTextEdit:disabled, QPlainTextEdit:disabled {{
    background: {t['input_disabled_bg']}; color: {t['text_dim']};
}}
""")
    if "spin" in allow:
        up = _icon_path("up", t["text_dim"])
        down = _icon_path("down", t["text_dim"])
        parts.append(f"""
QSpinBox, QDoubleSpinBox {{
    background: {t['input_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 6px;
    padding: 1px 18px 1px 7px; min-height: 20px;
}}
QSpinBox:focus, QDoubleSpinBox:focus {{
    background: {t['input_bg_focus']}; border: 1px solid {accent};
}}
QSpinBox:disabled, QDoubleSpinBox:disabled {{
    background: {t['input_disabled_bg']}; color: {t['text_dim']};
}}
QSpinBox::up-button, QDoubleSpinBox::up-button {{
    subcontrol-origin: border; subcontrol-position: top right;
    width: 16px; height: 11px; border: none; background: transparent;
    border-top-right-radius: 6px; margin: 1px 1px 0 0;
}}
QSpinBox::down-button, QDoubleSpinBox::down-button {{
    subcontrol-origin: border; subcontrol-position: bottom right;
    width: 16px; height: 11px; border: none; background: transparent;
    border-bottom-right-radius: 6px; margin: 0 1px 1px 0;
}}
QSpinBox::up-button:hover, QDoubleSpinBox::up-button:hover,
QSpinBox::down-button:hover, QDoubleSpinBox::down-button:hover {{
    background: {_tint(accent, 0.18)};
}}
QSpinBox::up-button:pressed, QDoubleSpinBox::up-button:pressed,
QSpinBox::down-button:pressed, QDoubleSpinBox::down-button:pressed {{
    background: {_tint(accent, 0.34)};
}}
QSpinBox::up-arrow, QDoubleSpinBox::up-arrow {{
    image: url({up}); width: 10px; height: 10px;
}}
QSpinBox::down-arrow, QDoubleSpinBox::down-arrow {{
    image: url({down}); width: 10px; height: 10px;
}}
""")
    if "combo" in allow:
        caret = _icon_path("down", t["text_dim"])
        parts.append(f"""
QComboBox, QFontComboBox {{
    background: {t['input_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 6px;
    padding: 1px 22px 1px 8px; min-height: 20px;
}}
QComboBox:hover, QFontComboBox:hover {{
    border: 1px solid {t['border_hover']};
}}
QComboBox:focus, QFontComboBox:focus {{
    background: {t['input_bg_focus']}; border: 1px solid {accent};
}}
QComboBox:disabled, QFontComboBox:disabled {{
    background: {t['input_disabled_bg']}; color: {t['text_dim']};
}}
QComboBox::drop-down, QFontComboBox::drop-down {{
    subcontrol-origin: border; subcontrol-position: top right;
    width: 22px; border: none; background: transparent;
    border-top-right-radius: 6px; border-bottom-right-radius: 6px;
}}
QComboBox::drop-down:hover, QFontComboBox::drop-down:hover {{
    background: {_tint(accent, 0.18)};
}}
QComboBox::down-arrow, QFontComboBox::down-arrow {{
    image: url({caret}); width: 10px; height: 10px;
}}
QComboBox QAbstractItemView, QFontComboBox QAbstractItemView {{
    background: {t['menu_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 8px; padding: 4px;
    outline: 0; selection-background-color: {_tint(accent, 0.22)};
    selection-color: {t['text']};
}}
QComboBox QAbstractItemView::item, QFontComboBox QAbstractItemView::item {{
    min-height: 24px; padding: 1px 6px; border-radius: 6px;
}}
""")
    if "check" in allow:
        tick = _icon_path("check", "#FFFFFF")
        parts.append(f"""
QCheckBox, QRadioButton {{ color: {t['check_text']}; spacing: 6px; }}
QCheckBox::indicator {{
    width: 15px; height: 15px; border: 1px solid {t['border_hover']};
    border-radius: 4px; background: {t['input_bg']};
}}
QCheckBox::indicator:hover {{ border: 1px solid {accent}; }}
QCheckBox::indicator:checked {{
    background: {accent}; border: 1px solid {accent}; image: url({tick});
}}
QCheckBox::indicator:disabled {{
    background: {t['input_disabled_bg']}; border: 1px solid {t['border']};
}}
QRadioButton::indicator {{
    width: 15px; height: 15px; border: 1px solid {t['border_hover']};
    border-radius: 8px; background: {t['input_bg']};
}}
QRadioButton::indicator:checked {{
    border: 4px solid {accent}; background: {t['input_bg']};
}}
""")
    if "menu" in allow:
        parts.append(f"""
QMenu {{
    background: {t['menu_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 8px; padding: 4px;
}}
QMenu::item {{ padding: 5px 24px; border-radius: 6px; }}
QMenu::item:selected {{ background: {t['menu_item_sel']}; }}
QMenu::separator {{ height: 1px; background: {t['border']}; margin: 4px 8px; }}
QToolTip {{
    background: {t['menu_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; padding: 3px 8px;
}}
""")
    if "misc" in allow:
        parts.append(f"""
QProgressBar {{
    background: {t['input_bg']}; border: none; border-radius: 4px;
    color: {t['text']}; text-align: center;
}}
QProgressBar::chunk {{ background: {accent}; border-radius: 4px; }}
""")
    if "scroll" in allow:
        parts.append(f"""
QScrollBar:vertical {{ background: transparent; width: 8px; margin: 2px; }}
QScrollBar::handle:vertical {{
    background: {t['border']}; border-radius: 2px; min-height: 32px;
}}
QScrollBar::handle:vertical:hover {{ background: {t['border_hover']}; }}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical {{ height: 0; }}
QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical {{
    background: transparent;
}}
QScrollBar:horizontal {{ background: transparent; height: 8px; margin: 2px; }}
QScrollBar::handle:horizontal {{
    background: {t['border']}; border-radius: 2px; min-width: 32px;
}}
QScrollBar::handle:horizontal:hover {{ background: {t['border_hover']}; }}
QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal {{ width: 0; }}
QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal {{
    background: transparent;
}}
""")
    out = "".join(parts)
    _APP_QSS_CACHE[_ck] = out
    return out


# ---------------------------------------------------------------------- #
# 顶层对话框（颜色选择框等）兜底主题
# ---------------------------------------------------------------------- #
def dialog_palette():
    """按当前主题造一份 QPalette，给 Qt 自建的顶层对话框兜底。

    为什么需要：`QColorDialog.getColor(...)` 这类框由 Qt 自己构造，外观完全
    取 palette，而 palette 是**从父窗口继承**的。「字幕编辑」页是深色控制台
    风格（波形/字幕表不随浅色翻转），浅色主题下弹出的颜色框就整块发暗，
    与白色属性面板并排像两个软件（用户截图反馈）。
    """
    t = tokens()
    accent = get_accent()
    pal = QPalette()
    pal.setColor(QPalette.Window, QColor(t["card"]))
    pal.setColor(QPalette.WindowText, QColor(t["text"]))
    pal.setColor(QPalette.Base, QColor(t["input_bg"]))
    pal.setColor(QPalette.AlternateBase, QColor(t["log_bg"]))
    pal.setColor(QPalette.Text, QColor(t["text"]))
    pal.setColor(QPalette.Button, QColor(t["input_bg"]))
    pal.setColor(QPalette.ButtonText, QColor(t["text"]))
    pal.setColor(QPalette.Highlight, QColor(accent))
    pal.setColor(QPalette.HighlightedText, QColor("#FFFFFF"))
    pal.setColor(QPalette.ToolTipBase, QColor(t["menu_bg"]))
    pal.setColor(QPalette.ToolTipText, QColor(t["text"]))
    pal.setColor(QPalette.Disabled, QPalette.Text, QColor(t["text_dim"]))
    pal.setColor(QPalette.Disabled, QPalette.ButtonText, QColor(t["text_dim"]))
    return pal


def dialog_qss():
    """顶层对话框的样式表：与页面同 token（配色、圆角、主按钮）。

    ⚠️ 这里**不重复**写 QLineEdit / QSpinBox：全局 QSS 已经把它们（含上下
    箭头、下拉箭头）管起来了；对话框样式表里再写一遍会把全局那套子控件规则
    挡掉，箭头会退回系统原生的老式三角。
    """
    t = tokens()
    accent = get_accent()
    return f"""
/* ⚠️ 底色必须由 QSS 钉死：主窗口（Mica FluentWindow）的 palette.Window 是黑的，
   顶层对话框在建窗时会把那套 palette 继承过去——只靠 setPalette 会被打回来
   （见 subtitle_editor.ThemedColorDialog 的注释）。 */
QDialog, QColorDialog {{ background-color: {t['card']}; color: {t['text']}; }}
QDialog QLabel {{ color: {t['text']}; background: transparent; }}
QDialog QPushButton {{
    background: {t['input_bg']}; color: {t['text']};
    border: 1px solid {t['border']}; border-radius: 6px;
    padding: 3px 14px; min-width: 60px; min-height: 20px;
}}
QDialog QPushButton:hover {{
    background: {t['card_hover']}; border: 1px solid {t['border_hover']};
}}
QScrollArea, QAbstractScrollArea {{ background: {t['card']}; border: none; }}
"""


def primary_button_qss():
    """主题色主按钮皮肤（实底白字）：给「确定」这类主操作打标。

    ⚠️ 必须**直接设在按钮自己身上**：这些按钮是对话框的子控件，而对话框又挂在
    属性面板下——面板自己的样式表里有一条不带前缀的 `QPushButton` 规则，实测
    它会把对话框样式表里的 `:default` 覆盖掉（OK 按钮仍是灰底）。
    """
    accent = get_accent()
    return f"""
QPushButton {{
    background: {accent}; color: #FFFFFF;
    border: 1px solid {accent}; border-radius: 6px;
    padding: 3px 14px; min-width: 60px;
}}
QPushButton:hover {{ background: {_tint(accent, 0.86)}; }}
QPushButton:pressed {{ background: {_tint(accent, 0.72)}; }}
"""


# ---------------------------------------------------------------------- #
# 统一卡片皮肤
# ---------------------------------------------------------------------- #
def _make_uiclass():
    """构造 UICard：CardWidget 子类（工厂函数，避免模块顶层散落子类细节）。

    默认 CardWidget 只画上下两段弧线高光、圆角 5、底色是半透明白叠深底
    （纯深底上还行，铺了背景图后显得发灰）。按设计稿换成：token 底色
    + 全周 1px 描边 + hover 提亮、按压压暗，圆角 10。三态底色与描边
    **每次绘制时按当前主题 token 取**——深色下 #26292E 系，浅色下白色系，
    切主题即换肤，不用重建卡片。底色 alpha 由 set_section_dim 统一控制。
    """
    from vt_fluent import CardWidget

    class UICard(CardWidget):
        """统一卡片皮肤（所有页面的 card() 与视频库缩略图卡共用）。"""

        def __init__(self, parent=None):
            super().__init__(parent)
            self.setBorderRadius(10)

        def _normalBackgroundColor(self):
            return QColor(tokens()["card"])

        def _hoverBackgroundColor(self):
            return QColor(tokens()["card_hover"])

        def _pressedBackgroundColor(self):
            return QColor(tokens()["card_pressed"])

        def _fill_color(self):
            """三态底色：与原生卡片共用 section_dim_card_fill（同源统一）。"""
            state = ("card_pressed" if self.isPressed else
                     "card_hover" if self.isHover else "card")
            return section_dim_card_fill(state)

        def paintEvent(self, e):
            # ⚠️ 不用父类缓存的 self.backgroundColor：CardWidget 只在鼠标
            # enter/leave/press/release 时重算它，切主题后 update() 重绘
            # 拿到的还是旧主题的缓存色（实测切深色后卡片停在白色）。
            # 三态色在这里按当前主题现取，重绘即换肤。
            t = tokens()
            fill = self._fill_color()
            painter = QPainter(self)
            painter.setRenderHints(QPainter.Antialiasing)
            painter.setBrush(fill)
            painter.setPen(QColor(t["card_border_hover"]) if self.isHover
                           else QColor(t["card_border"]))
            painter.drawRoundedRect(self.rect().adjusted(1, 1, -1, -1),
                                    self.borderRadius, self.borderRadius)

    return UICard


UICard = _make_uiclass()


# ---------------------------------------------------------------------- #
# 绘制
# ---------------------------------------------------------------------- #
def _pixmap_for(path):
    """按路径取 QPixmap（带 mtime 缓存）；文件失效返回 None。"""
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        _PIX_CACHE.pop(path, None)
        return None
    hit = _PIX_CACHE.get(path)
    if hit is not None and hit[0] == mtime:
        return hit[1]
    pm = QPixmap(path)
    if pm.isNull():
        _PIX_CACHE.pop(path, None)
        return None
    _PIX_CACHE[path] = (mtime, pm)
    return pm


def _blurred_pixmap(path, pm):
    """预模糊（QGraphicsBlurEffect 渲染一次、按 (路径, mtime) 缓存）。

    2026-10-20：降采样模糊——背景图之上还有暗化/渐变遮罩，1/4 分辨率
    模糊视觉无损但渲染快一个数量级（实测 2560×1440 截图全分辨率模糊
    单张就要数秒，是首帧 26s 的主要构成之一）。绘制端 cover 缩放会
    放大回原尺寸（painter 已开 SmoothPixmapTransform）。
    """
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return pm
    hit = _BLUR_CACHE.get((path, mtime))
    if hit is not None:
        return hit
    try:
        if os.environ.get("VT_UI_BLUR_FULL"):
            small = pm                    # 对照：全分辨率模糊（旧行为）
        else:
            sw = max(1, pm.width() // 4)
            sh = max(1, pm.height() // 4)
            small = pm.scaled(sw, sh, Qt.IgnoreAspectRatio,
                              Qt.SmoothTransformation)
        out = QPixmap(small.size())
        out.fill(Qt.transparent)
        scene = QGraphicsScene()
        item = scene.addPixmap(small)
        eff = QGraphicsBlurEffect()
        eff.setBlurRadius(BLUR_RADIUS if os.environ.get("VT_UI_BLUR_FULL")
                          else max(2, BLUR_RADIUS // 4))
        eff.setBlurHints(QGraphicsBlurEffect.QualityHint)
        item.setGraphicsEffect(eff)
        p = QPainter(out)
        scene.render(p)
        p.end()
    except Exception:
        return pm
    _BLUR_CACHE[(path, mtime)] = out
    return out


def _draw_cover(painter, w, h, pm):
    """cover 模式铺图：等比放大到完全盖住区域，居中裁边。"""
    iw, ih = pm.width(), pm.height()
    if iw <= 0 or ih <= 0:
        return
    scale = max(w / float(iw), h / float(ih))
    dw, dh = iw * scale, ih * scale
    painter.drawPixmap(QRectF((w - dw) / 2.0, (h - dh) / 2.0, dw, dh),
                       pm, QRectF(0, 0, iw, ih))


def _defer_blur(page, path, pm):
    """把背景模糊延后到下一轮事件循环，算完请求重绘（2026-10-20 启动优化）。"""
    try:
        pid = id(page)
        if pid in _BLUR_DEFERRED:
            return
        _BLUR_DEFERRED.add(pid)

        def _do():
            try:
                _blurred_pixmap(path, pm)
            finally:
                _BLUR_DEFERRED.discard(pid)
                try:
                    page.update()
                except RuntimeError:
                    pass

        from PySide6.QtCore import QTimer as _QT
        _QT.singleShot(0, _do)
    except Exception:
        pass


def _paint_background(page, key):
    """在页面自身上画背景实底 + 背景图。

    · **卡片不透明度**（v1.14.x）：画在**每个卡片（UICard）自身的底色 alpha**
      上（见 UICard.paintEvent），不在页面这一层画——页面层只在有背景图时
      铺一层 page_base 实底，保证半透明卡片透出的是统一底色而不是 Mica/桌面；
      无背景图时保留页面底色/Mica。
    · **背景图**：仅当该板块（或全局）设置了生效背景图时铺图；背景遮罩是
      主题感知的竖向渐变：深色主题用黑色压暗（顶部最重，保标题），浅色主题
      用白色雾化提亮——同一张背景图在两档主题下都能衬住前景文字。
    """
    path = get_effective_bg(key)
    pm = _pixmap_for(path) if path else None
    # 无背景图：什么都不画，保留页面自身底色/Mica；卡片 alpha 直接叠在
    # 页面底色上，不需要额外实底（不影响自检基线）
    if pm is None:
        return
    w, h = page.width(), page.height()
    if w <= 0 or h <= 0:
        return
    t = tokens()
    p = QPainter(page)
    try:
        p.setRenderHint(QPainter.SmoothPixmapTransform, True)
        # 统一实底：背景图若是带透明的 PNG（半透明卡片透出的底色要统一），
        # 先铺一层 page_base，避免透出 Mica/桌面
        p.fillRect(0, 0, w, h, QColor(*t["page_base"]))
        if pm is not None:
            if get_blur():
                try:
                    _mt = os.path.getmtime(path)
                except OSError:
                    _mt = None
                cached = _BLUR_CACHE.get((path, _mt)) if _mt is not None else None
                if cached is not None:
                    pm = cached
                else:
                    _defer_blur(page, path, pm)   # 首帧不等模糊
            _draw_cover(p, w, h, pm)
            dim = get_dim()
            alpha = int(round(dim / 100.0 * 255))
            if alpha > 0:
                # 竖向渐变遮罩：顶部最重（标题区文字可读性）、中段收敛、
                # 底部略回收一点让画面主体露出来
                sr, sg, sb = t["shade"]
                grad = QLinearGradient(0, 0, 0, h)
                bottom = alpha if alpha >= 255 else max(0, alpha - 15)
                grad.setColorAt(0.0, QColor(sr, sg, sb, min(255, alpha + 50)))
                grad.setColorAt(0.35, QColor(sr, sg, sb, alpha))
                grad.setColorAt(1.0, QColor(sr, sg, sb, bottom))
                p.fillRect(0, 0, w, h, grad)
            # 背景图页再压一层可读性底：强度跟随背景遮罩，0% 必须完全不加，
            # 50% 起封顶（保持原有 50% 配置下的观感，不突然变通透）。
            veil = min(1.0, max(0.0, dim / 50.0))
            if veil > 0:
                if is_dark():
                    veil_color = QColor(14, 17, 20, int(round(150 * veil)))
                else:
                    veil_color = QColor(247, 249, 250, int(round(180 * veil)))
                p.fillRect(0, 0, w, h, veil_color)
    finally:
        p.end()


def install_page_background(page, key):
    """给页面挂背景绘制能力（实例级 paintEvent 覆盖，可重复调用）。

    原理：PySide6 的虚方法派发会先查实例字典，`page.paintEvent = fn` 即可
    覆盖而不必派生子类——对已构造完成的页面零侵入。原 QWidget.paintEvent
    仍会先执行，保留既有底色行为。
    """
    if page is None or key not in _ALL_KEYS:
        return
    _REG[key] = page

    def _paint_event(ev, _page=page, _key=key):
        try:
            QWidget.paintEvent(_page, ev)
        except Exception:
            pass
        try:
            _paint_background(_page, _key)
        except Exception:
            pass

    page.paintEvent = _paint_event


def register_repaint(page):
    """轻注册页面：切主题 refresh 时重绘它，但不挂背景/遮罩（产品面不扩大）。

    用于 _REG（六导航页，install_for_window）之外的页面：首页、自动化页
    （_LazyPageShell 惰性构造，install_for_window 时还是 None）、AI 托管页
    （条件挂载）。这些页里的 UICard 三态底色是 paintEvent 现取 token 的，
    漏 update 就停在旧档。
    """
    if page is not None:
        _REPAINT_ONLY[id(page)] = page


def install_for_window(window):
    """一次性给六个导航页挂上背景能力（MainWindow 构造尾部调用一次）。"""
    pairs = [
        ("download", getattr(window, "download_page", None)),
        ("library", getattr(window, "library_page", None)),
        ("subtitle", getattr(window, "subtitle_page", None)),
        ("edit", getattr(window, "subtitle_edit_page", None)),
        ("pipeline", getattr(window, "pipeline_page", None)),
        ("settings", getattr(window, "settings_page", None)),
    ]
    for key, page in pairs:
        install_page_background(page, key)
    # _REG 之外的页面轻注册（此刻可能还是 None 的惰性页，由 refresh 的
    # allWidgets 兜底扫描覆盖；这里能取到的先显式登记）。
    register_repaint(getattr(window, "home_page", None))
    register_repaint(getattr(window, "harness_page", None))
    register_repaint(getattr(window, "auto_page", None))
    refresh()


def refresh(deep=False):
    """配置变化后重绘全部已注册页面（主线程调用）。

    deep=True（主题切换时）：连子控件一起 update——父控件 update() 只重绘
    自身，UICard 的三态色又是绘制时按 token 现取的，不深度刷的话切主题后
    卡片要等 hover 才换色。背景/遮罩类变化只动页面自身，浅刷就够。
    """
    for page in list(_REG.values()):
        try:
            page.update()
        except Exception:
            pass
        if deep:
            for child in page.findChildren(QWidget):
                try:
                    child.update()
                except Exception:
                    pass
    # 轻注册页（_REG 之外的首页/自动化/AI 托管）同样重刷
    for page in list(_REPAINT_ONLY.values()):
        try:
            page.update()
        except Exception:
            pass
        if deep:
            for child in page.findChildren(QWidget):
                try:
                    child.update()
                except Exception:
                    pass
    if deep:
        # 兜底：任何未被显式注册的页面里漏网的 UICard（未来新页忘了注册、
        # 或 _LazyPageShell 惰性构造晚于 install_for_window），按实例扫一遍
        # 全窗口。isinstance 判定几千个控件约 1ms，切档是低频操作，可接受。
        try:
            from PySide6.QtWidgets import QApplication as _QApp
            app = _QApp.instance()
            if app is not None:
                for w in app.allWidgets():
                    if isinstance(w, UICard):
                        try:
                            w.update()
                        except Exception:
                            pass
        except Exception:
            pass


# ---------------------------------------------------------------------- #
# qfluentwidgets 原生卡片跟随卡片不透明度（引擎面板 SettingCard 系等）
# ---------------------------------------------------------------------- #
def install_card_alpha_patch():
    """让 qfluentwidgets 原生卡片也跟随卡片不透明度（模块导入时执行一次）。

    引擎面板（字幕翻译/字幕合成等 tab）的行卡用的是 qfluentwidgets 1.x
    原生组件，不走 UICard，卡片不透明度对它们原本无效（用户实测反馈"调整
    没有生效"）。两类绘制路径分别处理：

    · SettingCard(QFrame) 及全部子卡（SwitchSettingCard/RangeSettingCard…）：
      paintEvent 里**硬编码** QColor(255,255,255,170/13)——类级替换
      paintEvent，底色改走 section_dim_card_fill()（同源统一）；
    · CardWidget 系（SimpleCardWidget 及 videocaptioner SimpleSettingCard）：
      底色经 BackgroundAnimationWidget 动画取 _normalBackgroundColor()/
      _hoverBackgroundColor()/_pressedBackgroundColor()——在**定义处**
      类级 wrap，动画目标色 alpha 缩放（子类未覆写 normal 的自动继承）。

    ⚠️ 基线对齐（用户二轮反馈"样式还是不统一"）：原生卡片材质基线
    （浅色白 170）与 UICard（纯白 token）起点不同，即便同比例缩放，
    遮罩开启后透明度也对不上（sdim=30 时 UICard α=179 vs 原生 α=119）。
    所以任何遮罩值都**直接同源取色**——section_dim_card_fill() 给出与
    UICard 完全一致的 token 底色 + 统一 alpha + token 描边。

    ⚠️ 只 patch qfluentwidgets 定义处类，不 import videocaptioner（其导入
    有副作用，须走 vc_lazy_cache_patch 的时序约束）。
    """
    # 1) SettingCard（qfluentwidgets 1.x：QFrame + 硬编码底色）
    try:
        from vt_fluent import SettingCard as _QFWSettingCard
        from vt_fluent import isDarkTheme as _is_dark

        if not getattr(_QFWSettingCard.paintEvent, "_vt_alpha_patched", False):
            def _setting_card_paint(self, e, _dark=_is_dark):
                # ⚠️ 不再保留"原材质"分支（用户三轮实测：归零时原生卡白170
                # 与 UICard 纯白也不一样）——任何遮罩值都与 UICard 同源：
                # token 底色 + 统一 alpha + token 描边
                painter = QPainter(self)
                painter.setRenderHints(QPainter.Antialiasing)
                painter.setBrush(section_dim_card_fill("card"))
                painter.setPen(QColor(tokens()["card_border"]))
                painter.drawRoundedRect(self.rect().adjusted(1, 1, -1, -1),
                                        6, 6)
            _setting_card_paint._vt_alpha_patched = True
            _QFWSettingCard.paintEvent = _setting_card_paint
    except Exception:
        pass

    # 2) CardWidget 系（动画取色）：沿**每个覆写处** wrap——SimpleCardWidget
    #    覆写了三态取色（MRO 不再经过 CardWidget 的版本），漏掉就无效。
    #    三态分别对齐 UICard 对应 token（card / card_hover / card_pressed）。
    try:
        from vt_fluent import (
            CardWidget as _QFWCardWidget, SimpleCardWidget as _QFWSimpleCard,
            ElevatedCardWidget as _QFWElevatedCard)
        for _cls in (_QFWCardWidget, _QFWSimpleCard, _QFWElevatedCard):
            for _name, _state in (
                    ("_normalBackgroundColor", "card"),
                    ("_hoverBackgroundColor", "card_hover"),
                    ("_pressedBackgroundColor", "card_pressed")):
                _orig = _cls.__dict__.get(_name)
                if _orig is None or getattr(_orig, "_vt_alpha_patched", False):
                    continue

                def _make_nbc(_orig, _state):
                    def _nbc(self, _state=_state):
                        return section_dim_card_fill(_state)
                    _nbc._vt_alpha_patched = True
                    return _nbc

                setattr(_cls, _name, _make_nbc(_orig, _state))
    except Exception:
        pass


# ---------------------------------------------------------------------- #
# qfluentwidgets 遮罩对话框（MaskDialogBase 系）顶层化补丁
# ---------------------------------------------------------------------- #
def install_mask_dialog_topmodal_patch():
    """把 qfluentwidgets 的「遮罩对话框」从退化的子控件提升为真·顶层窗口。

    受影响组件（全部继承 `MaskDialogBase`）：`MessageBoxBase` 及其全部子类
    （字幕引擎的 SubtitleSettingDialog/LanguageSettingDialog/PromptDialog/
    TranscriptionSettingDialog/DonateDialog/各 Download 进度框…）、`MessageBox`、
    `MessageDialog`、`ColorDialog`、`FolderListDialog`。

    根因（探针 _workspace/probes/_probe_vc_dialog*.py 实测）：`MaskDialogBase`
    构造时传了 parent，于是退化成**普通子控件**——`isWindow()==False`、
    `WS_CHILD==True`、`button.window()` 就是主窗口。而本工程把字幕引擎
    （videocaptioner 工作台）与 mpv 内嵌进主窗口后，那些面板被提升成了十几个
    `Qt5152QWindowIcon` **原生子窗口**。Windows 上原生子窗口在输入命中测试里
    永远压在同级 Qt 自绘控件之上，于是用户看到的就是「对话框画出来了、盖在最
    上层，但开关点不动、关闭点了没反应、Esc/回车全无反应、也退不出去」——
    遮罩看着正常纯属它自己也在同一块子控件层里，跟原生子窗口抢不到焦点。

    这与本项目 `ConfirmDialog`（v1.13.7）当初绕开 `qfluentwidgets.MessageBox`
    的定论是同一个坑，只是这次要修的是引擎自带、无法替换成 ConfirmDialog 的
    那批对话框。解法也一致：**提升为真·顶层无边框窗口**，几何铺满宿主窗口的
    全局矩形。顶层窗口由系统独立管理，不参与主窗口内部的层级之争，鼠标/键盘
    都稳（探针 _probe_vc_dialog11 验证：提升后开关可切换、关闭可点、焦点落进
    对话框）。

    模态语义保持不变：`exec_()` 打开的（如 SubtitleSettingDialog）由 Qt 自己
    置为模态；`.show()` 打开的下载进度框仍是非模态——本补丁**不强制**
    ApplicationModal，避免把进度框变成阻塞主窗口的模态框。

    幂等：只 patch qfluentwidgets 定义处的 `MaskDialogBase`，不 import
    videocaptioner（其导入有副作用，须走既有预热时序）。
    """
    try:
        from vt_fluent import MaskDialogBase as _MDB
    except Exception:
        return
    if getattr(_MDB, "_vt_topmodal_patched", False):
        return

    from PySide6.QtCore import QEvent as _QE

    _o_init = _MDB.__init__
    _o_show = _MDB.showEvent
    _o_filter = _MDB.eventFilter

    def _vt_fit(self):
        """把顶层对话框几何对齐宿主窗口的全局矩形（含跨屏移动）。"""
        host = getattr(self, "_vt_host", None)
        if host is None:
            return
        try:
            tl = host.mapToGlobal(host.rect().topLeft())
            self.setGeometry(tl.x(), tl.y(), host.width(), host.height())
        except Exception:
            pass

    def _ni(self, parent=None):
        _o_init(self, parent)
        # parent 可能是 None（ColorDialog 等）；也可能是页面控件而非窗口
        # （MessageBox(title, text, self) 传的是页面）——统一取其 window()
        # 作宿主，让对话框铺满整个顶层窗口，与原生遮罩行为一致。
        try:
            self._vt_host = parent.window() if parent is not None else None
        except Exception:
            self._vt_host = parent
        # ⚠️ 必须显式给 Qt.Dialog：只 FramelessWindowHint 会丢掉窗口类型，
        #    退化成被系统当普通弹层（本项目 ConfirmDialog 同此约束）。
        #    **不 setParent(None)**：保留 Qt 父级 → 成为宿主的 owned/transient
        #    顶层窗口，Z 序自动压在宿主之上、宿主最小化时一起藏；
        #    WS_CHILD 只是 Qt 的 transient 记账，不影响顶层渲染
        #    （与已验证的 ConfirmDialog 模式一致）。
        self.setWindowFlags(Qt.Dialog | Qt.FramelessWindowHint
                            | Qt.NoDropShadowWindowHint)
        self.setAttribute(Qt.WA_TranslucentBackground, True)
        # 基类把事件过滤器装在了 self.window()（提升前=宿主）上，负责宿主
        # Resize→对话框 resize；但宿主 Move 它不管。这里补装到宿主上，
        # 宿主移动/缩放/最大化时对话框重新贴合。
        if self._vt_host is not None and self._vt_host is not self:
            try:
                self._vt_host.installEventFilter(self)
            except Exception:
                pass

    def _ns(self, e):
        from PySide6.QtCore import QTimer as _QT
        _vt_fit(self)
        _o_show(self, e)
        # ⚠ 首次 show 时 Qt 会按 sizeHint（≈885×547）布置平台窗口，这次布置
        #   可能晚于 showEvent 到来，把上面那次 setGeometry 覆盖掉 —— 对话框
        #   偶发「不铺满宿主」（探针实测同一流程两次结果不同）。事件循环转起
        #   后再补贴一次；对话框若已销毁，RuntimeError 由 _vt_fit 兜住。
        try:
            _QT.singleShot(0, lambda: _vt_fit(self))
        except Exception:
            pass
        # 顶层窗口需主动置顶抢焦点，否则可能被宿主其它原生子窗口压住
        try:
            self.raise_()
            self.activateWindow()
        except Exception:
            pass

    def _nf(self, obj, e):
        host = getattr(self, "_vt_host", None)
        if host is not None and obj is host and e.type() in (
                _QE.Move, _QE.Resize, _QE.Show, _QE.WindowStateChange):
            _vt_fit(self)
        return _o_filter(self, obj, e)

    _MDB.__init__ = _ni
    _MDB.showEvent = _ns
    _MDB.eventFilter = _nf
    _MDB._vt_topmodal_patched = True


install_card_alpha_patch()
install_mask_dialog_topmodal_patch()
