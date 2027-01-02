# -*- coding: utf-8 -*-
"""mpv-loader —— libmpv 延迟加载（Round7/I5 P1 提取副本，无 Qt 依赖）。

从 ``features/subtitle_edit/subtitle_editor_media.py`` L28-73 **提取副本**
（``_MPV_MODULE`` / ``_MPV_ERROR`` 两个模块级全局 + ``load_mpv`` 全函数），
供后续播放器 daemon（ADR-0003 §10）使用；本模块**不拖 PySide6**。

副本来源行号
------------
* ``_MPV_MODULE`` / ``_MPV_ERROR``：subtitle_editor_media.py L28-29
* ``load_mpv``：subtitle_editor_media.py L32-73

与源文件逐字一致（仅去掉 Qt 模块级 import 上下文、docstring 标注副本来源）；
``subtitle_editor_media.py`` 一字未改。
"""
import os
import sys

# =============================================================
# 0. libmpv 延迟加载（失败不炸主程序，只在编辑页给出可读提示）
# =============================================================
_MPV_MODULE = None
_MPV_ERROR = ""


def load_mpv(mpv_dir):
    """导入 python-mpv。返回 (module, error)；失败时 module 为 None。

    必须做两件事，缺一不可：

      ① `mpv_dir` 加进 **PATH**：python-mpv 是先 `ctypes.util.find_library
         ('libmpv-2.dll')` 去 **PATH** 里找 dll（不是找自己所在目录），
         找不到才退化成「定位 mpv.py 同目录」。
      ② `mpv_dir` 插进 **sys.path**：文件级兜底。当绑定没随 exe 打包时，
         `import mpv` 会命中 `tools/mpv/mpv.py`，而它 `__file__` 同目录
         正好躺着 libmpv-2.dll，python-mpv 的第二重查找也能成立。

    v1.13.0 修的就是这里：此前只做了 ①，且 python-mpv 绑定既没装进运行时
    也没写进 spec 的 hiddenimports，于是打包后点「打开视频」直接
    `ModuleNotFoundError: No module named 'mpv'`。
    """
    global _MPV_MODULE, _MPV_ERROR
    if _MPV_MODULE is not None:
        return _MPV_MODULE, ""
    dll = os.path.join(mpv_dir, "libmpv-2.dll")
    if not os.path.isfile(dll):
        user_msg = "播放器组件缺失（libmpv-2.dll），请重新安装完整版本的视频工具箱以恢复播放。"
        if os.environ.get("VT_DEV") == "1":
            user_msg += "（开发者排查：运行 python tools\\download_open_source_deps.py --only mpv 补齐到 %s）" % dll
        _MPV_ERROR = user_msg
        return None, _MPV_ERROR
    # ① PATH —— 给 ctypes.util.find_library 用
    cur = os.environ.get("PATH", "")
    if os.path.normcase(mpv_dir) not in os.path.normcase(cur):
        os.environ["PATH"] = mpv_dir + os.pathsep + cur
    # ② sys.path —— 给 import 用（tools/mpv/mpv.py 文件级兜底）
    if mpv_dir not in sys.path:
        sys.path.insert(0, mpv_dir)
    try:
        import mpv as _mod
    except Exception as e:
        _MPV_ERROR = "播放器组件加载失败（%s）。请检查安装目录是否完整或杀毒软件是否隔离了组件。" % e
        if os.environ.get("VT_DEV") == "1":
            _MPV_ERROR += "（开发者排查：确认 %s 下存在 mpv.py 绑定且 DLL 未损坏）" % mpv_dir
        return None, _MPV_ERROR
    _MPV_MODULE = _mod
    _MPV_ERROR = ""
    return _MPV_MODULE, ""
