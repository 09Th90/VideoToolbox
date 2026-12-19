# -*- coding: utf-8 -*-
# @version 4.26.0
"""离线 ASR Agent 的落盘路径（全部在数据根 `<base>/data` 下）。

目录布局（与声纹 `data/voiceprint` 同级，均取 `core.shared.paths.DATA_DIR`）：

    <data>/asr_agent/
        runs/<runId>/
            checkpoint.json
            chunks/<chunkId>.json
            result.json
            subtitle.agent.jsonl
            bill.json
        ledger.jsonl
    <data>/hotwords/<workId>.json
    <data>/asr_agent.json          # 可选：{"engine": "agent" | "legacy", ...}；缺省 agent

`VT_DATA_ROOT` 环境变量优先（与 core.shared.paths 同一口径），测试用临时
数据根时在 import 之后改 env 也能即时生效——所以这里不缓存模块级常量。
"""
from __future__ import annotations

import os
import shutil

from features.transcribe.agent.contracts import DEFAULT_ENGINE, ENGINES


def data_root():
    """数据根：VT_DATA_ROOT > core.shared.paths.DATA_ROOT（动态读取 env）。"""
    env = (os.environ.get("VT_DATA_ROOT") or "").strip().strip('"')
    if env:
        return os.path.abspath(env)
    try:
        from core.shared import paths as _p  # noqa: PLC0415
        return _p.DATA_ROOT
    except Exception:  # noqa: BLE001
        return os.path.abspath(os.getcwd())


def data_dir():
    return os.path.join(data_root(), "data")


def agent_dir():
    return os.path.join(data_dir(), "asr_agent")


def runs_dir():
    return os.path.join(agent_dir(), "runs")


def run_dir(run_id):
    return os.path.join(runs_dir(), str(run_id))


def ledger_path():
    return os.path.join(agent_dir(), "ledger.jsonl")


def config_path():
    return os.path.join(data_dir(), "asr_agent.json")


def hotwords_dir():
    return os.path.join(data_dir(), "hotwords")


def hotwords_path(work_id):
    safe = "".join(c for c in str(work_id or "") if c not in '\\/:*?"<>|').strip()
    if not safe:
        safe = "default"
    return os.path.join(hotwords_dir(), safe + ".json")


def voiceprint_dir():
    return os.path.join(data_dir(), "voiceprint")


def resolve_ffmpeg(explicit=None, engine_ffmpeg=None):
    """定位 ffmpeg：显式 > VT_FFMPEG / FFMPEG_PATH > 调用方给的引擎路径 > 内置 > PATH。"""
    for cand in (explicit, os.environ.get("VT_FFMPEG"), os.environ.get("FFMPEG_PATH"),
                 engine_ffmpeg):
        if cand and os.path.isfile(str(cand)):
            return os.path.abspath(str(cand))
    try:
        from core.shared import paths as _p  # noqa: PLC0415
        if _p.FFMPEG_PATH and os.path.isfile(_p.FFMPEG_PATH):
            return _p.FFMPEG_PATH
    except Exception:  # noqa: BLE001
        pass
    # 本文件在 engine/src/features/transcribe/agent/paths.py：向上 5 级是 engine/
    here = os.path.abspath(__file__)
    for _ in range(5):
        here = os.path.dirname(here)
    bundled = os.path.join(here, "tools", "ffmpeg.exe")
    if os.path.isfile(bundled):
        return bundled
    return shutil.which("ffmpeg") or "ffmpeg"


def load_config():
    """读 <data>/asr_agent.json；不存在/坏 JSON 一律返回 {}（不抛出）。"""
    import json  # noqa: PLC0415
    try:
        with open(config_path(), encoding="utf-8") as fh:
            obj = json.load(fh)
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def default_engine():
    """默认转录引擎：env VT_ASR_AGENT_ENGINE > asr_agent.json engine > 代码默认。

    完整验收（P4）后代码默认 = agent（新链路即默认链路）；旧链 legacy 只作内部
    回退：显式 strategy.engine=legacy、环境变量或 asr_agent.json 里把 engine 改回 legacy。
    """
    env = (os.environ.get("VT_ASR_AGENT_ENGINE") or "").strip().lower()
    if env in ENGINES:
        return env
    cfg = load_config()
    val = str(cfg.get("engine") or "").strip().lower()
    if val in ENGINES:
        return val
    return DEFAULT_ENGINE