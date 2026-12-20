"""ASR 数据模型收口（复用自研接缝模块 ``engine_asr_data``）。

``ASRData`` / ``ASRDataSeg`` 的字段与导出方法（``to_srt`` / ``to_vtt`` /
``to_ass`` / ``save`` / ``optimize_timing`` …）是字幕链路的公共数据契约，
已在主程序接线并经逐字段交叉验证，本包直接复用，不再复制第二份实现。
"""

from __future__ import annotations

import os

from vt_engine._bootstrap import SRC_DIR  # noqa: F401

from engine_asr_data import ASRData, ASRDataSeg, handle_long_path  # noqa: E402

__all__ = [
    "ASRData",
    "ASRDataSeg",
    "handle_long_path",
    "asr_data_to_vtt",
    "save_vtt",
]


# ----------------------------------------------------------------#
# WebVTT 导出（委托统一 ASRData.to_vtt）
# ----------------------------------------------------------------#
#: 统一实现位于 ``engine_asr_data.ASRData.to_vtt``：与 ``to_srt`` 共用时间
#: 换算与 layout 排布，仅前置 ``WEBVTT`` 头并把时间戳逗号换成点号。这里保留
#: 旧的便捷函数签名，内部委托以免两套实现分叉。


def asr_data_to_vtt(asr_data: ASRData) -> str:
    """ASRData → WebVTT 文本（无样式、纯字幕块）。"""
    return asr_data.to_vtt()


def save_vtt(asr_data: ASRData, save_path: str) -> str:
    """写 WebVTT 文件并返回文本。"""
    path = handle_long_path(save_path)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    return asr_data.to_vtt(save_path=path)