# -*- coding: utf-8 -*-
# @version 4.22.5

"""library 原生迁移的 Python oracle（只读源仓实现，差分基准）。

运行约定（由 library-parity.mjs 注入）：
- cwd = 源仓 ``src``；``VT_DATA_ROOT`` 指到目标仓 .cache 临时数据根，
  ``THUMB_CACHE_DIR`` 随之落到该临时根，绝不写源仓 data/；
- ``VT_PARITY_FIXTURE`` 为两侧共享的同构临时媒体目录绝对路径。

本脚本直接调用源仓 `_library_service._op_scan` 与 `thumb_cache_name`，
不重写口径；输出 JSON 供 compare.mjs 与 TS actual 逐项比对。
"""
import json
import os
import sys

# cwd 由门禁脚本设为源仓 src；补一次 sys.path 兜底，确保 features / core 包可解析。
sys.path.insert(0, os.getcwd())

from features.library import _library_service as svc  # noqa: E402

FIXTURE = os.environ["VT_PARITY_FIXTURE"]


class _FakeEmitter:
    """静默事件收集器：scan 只在时长超时时 log，差分素材不触发。"""

    def log(self, message, level="info"):
        pass

    def progress(self, label, current, total):
        pass


def _thumb_samples():
    """≥8 个命名样本：中文 / 空格 / 括号 / 超长名 / 连字符 / 点 / 下划线 / 大写扩展名。"""
    names = [
        os.path.join(FIXTURE, "a 视频(1).mp4"),
        os.path.join(FIXTURE, "B 片段.MKV"),
        os.path.join(FIXTURE, "中文 名称.avi"),
        os.path.join(FIXTURE, "子目录", "c 镜头.mov"),
        os.path.join(FIXTURE, "超长文件名测试_这是一个非常长的视频文件名用来验证截取六十字符上限_结尾.webm"),
        os.path.join(FIXTURE, "dash-dot.name.mkv"),
        os.path.join(FIXTURE, "under_score_01.avi"),
        os.path.join(FIXTURE, "空格 与 括号 (副本).mp4"),
        os.path.join(FIXTURE, "emoji 配乐★.flv"),
    ]
    return [{"file": os.path.abspath(p), "name": svc.thumb_cache_name(p)} for p in names]


def main():
    emitter = _FakeEmitter()
    scan = svc._op_scan({"folder": FIXTURE}, emitter, None)

    videos = []
    for v in scan["videos"]:
        videos.append({
            "path": v["path"],
            "name": v["name"],
            "size": v["size"],
            "durationSec": v["durationSec"],
            "thumbPath": v["thumbPath"],
            "thumbFile": os.path.basename(v["thumbPath"]),
            "thumbExists": v["thumbExists"],
        })

    out = {
        "scan": {"videos": videos, "count": scan["count"], "totalBytes": scan["totalBytes"]},
        "thumbNames": _thumb_samples(),
    }
    json.dump(out, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
