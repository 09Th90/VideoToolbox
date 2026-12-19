# -*- coding: utf-8 -*-
# @version 4.26.1
"""calibrate 命令编排（原 features/calibrate/cli.py 透传核心，行为不变）。

优先同进程直连 calib_core.cli.main_argv；VT_CALIB_SUBPROCESS=1 或导入失败
回退根脚本 subprocess。**stdout 隔离（redirect_stdout）属入口边界**，由
CLI handler / api_worker 负责，本层不重定向（人读模式下 calib_core 的 print
就是最终用户输出）。退出码原样保留于信封 exit_code。
"""
from __future__ import annotations

import os
import subprocess
import sys

from features._api.errors import fail
from features._api.runtime import APP_ROOT

#: 根目录校准统一脚本（透传回退目标；路径锚定文件，不可移动）
CALIB_SCRIPT = os.path.join(APP_ROOT, "subtitle_calib_merged.py")

#: 历史兼容再导出（agent_cli.__all__ 冻结）；**参数唯一真源是 _api/spec.py**
#: （本 tuple 仅 18 项且含非模式旗标，已过期，不作 schema 依据）。
#: 2026-11-22 P3d 子键化同步：12 个变体键的顶层简单旗标已随 P1 移除，旧条目
#: （--ja/--jpe/--pgrja/--ko/--akko/--akja/--endobi/--arcak）改写为「--mode <子键>」
#: 两 token 等价形态；顶层旗标与一键旗标名不变。
CALIB_MODE_FLAGS = ("--mode wuwa-ja", "--mode endo-ja", "--mode pgr-ja",
                    "--mode wuwa-ko", "--wwoc", "--ak", "--mode ak-ko",
                    "--mode ak-ja",                             # 2026-11-03 新增：日语原声·明日方舟
                    "--zho", "--endo", "--mode endo-bi", "--fix-en", "--limbus",
                    "--ffrs", "--pbz", "--ssv", "--mode ak-arcaea",
                    "--arcakamiya")                            # 2026-11-19 新增：歌词向全曲纯享侧车


def passthrough_run(sub: str | None, input_list: list, extra: list, log) -> dict:
    """透传执行核心：返回 {ok, script, exit_code}（或前置失败 {ok:False,error}）。"""
    argv = ([sub] if sub else []) + list(input_list) + list(extra)

    if os.environ.get("VT_CALIB_SUBPROCESS") != "1":
        # 入口位于 <根>/src，sys.path[0] 天然可见 calib_core；
        # 被 import 为 src.agent_cli 时补一次路径，仍失败则回退旧通路。
        src_dir = os.path.join(APP_ROOT, "src")
        if src_dir not in sys.path:
            sys.path.insert(0, src_dir)
        try:
            from calib_core.cli import main_argv as _calib_main  # noqa: PLC0415
        except ImportError as e:
            log("[信息] calib_core 不可用（%s），回退单文件 subprocess" % e)
        else:
            log("[信息] " + " ".join(argv))

            def _invoke():
                try:
                    rc = _calib_main(argv)
                except SystemExit as ex:      # 子命令按惯例 sys.exit(rc)
                    rc = ex.code
                return 0 if rc is None else (rc if isinstance(rc, int) else 1)

            rc = _invoke()
            return {"ok": rc == 0,
                    "script": "calib_core.cli.main_argv",
                    "exit_code": rc}

    # —— 回退：原 subprocess 通路（单文件仍随包分发）——
    if not os.path.isfile(CALIB_SCRIPT):
        return fail("校准脚本不存在：%s" % CALIB_SCRIPT)
    cmd = [sys.executable, CALIB_SCRIPT]
    if sub:
        cmd.append(sub)
    cmd.extend(list(input_list) + list(extra))
    log("[信息] %s" % " ".join(os.path.relpath(a, APP_ROOT)
                              if os.path.isabs(a) and a.startswith(APP_ROOT)
                              else a for a in cmd[1:]))
    proc = subprocess.run(cmd, cwd=APP_ROOT)
    return {"ok": proc.returncode == 0,
            "script": os.path.relpath(CALIB_SCRIPT, APP_ROOT),
            "exit_code": proc.returncode}


def _has_rerun_flag(extra: list) -> bool:
    """extra 中是否含一键重跑旗标（--wuwa40anim / --wuwa40reveal …）。

    calib_core.cli 对这类旗标自带内置片源装配（_RERUN 表的 info.src/dst），
    空 input 是合法调用形态；导入失败时按无旗标处理，保持旧报错。
    """
    try:
        from calib_core.data.modes import _RERUN  # noqa: PLC0415
    except ImportError:
        return False
    return any(a.startswith("--") and a[2:] in _RERUN for a in extra)


def run(params: dict, log) -> dict:
    """术语/规则校准：input + 其余旗标原样透传（参数表与 calib_core 完全同源）。"""
    input_list = params.get("input") or []
    extra = params.get("extra") or []
    if not input_list and not _has_rerun_flag(extra):
        return fail("缺少输入字幕（用法：calibrate <input.srt> [--out F] "
                    "[--report F] [--mode <子键>|--ak|--endo|…]）")
    # 开发版观测（2026-11-24）：机械校准会话包裹；未启用时 no-op，信封不变。
    from features.calibrate import telemetry as _tel  # noqa: PLC0415
    _mode_hint = None
    _it = iter(extra)
    for _a in _it:
        if _a == "--mode":
            _mode_hint = next(_it, None)
    _tel.start_session("calibrate", input=input_list[0] if input_list else "", extra=extra,
                       mode=_mode_hint,
                       transport="subprocess"
                       if os.environ.get("VT_CALIB_SUBPROCESS") == "1"
                       else "inprocess")
    try:
        payload = passthrough_run(None, input_list, extra, log)
        if "exit_code" in payload:
            _enrich(extra, payload)
        _tel.end_session(ok=payload.get("ok"), exit_code=payload.get("exit_code"),
                         changes=payload.get("changes"),
                         mode_name=payload.get("mode_name"))
        return payload
    except Exception as e:
        _tel.end_session(ok=False, error=str(e)[:2000])
        raise


def _enrich(extra: list, payload: dict) -> None:
    """只增字段（P1 信封增强，旧字段不动）：mode_name + changes（report TSV 数据行）。"""
    from features._api.spec import CALIBRATE_MODE_FLAGS  # noqa: PLC0415
    flag_mode = {m.flag: m.mode for m in CALIBRATE_MODE_FLAGS}
    mode = None
    it = iter(extra)
    for a in it:
        if a in flag_mode:
            mode = flag_mode[a]
        elif a == "--mode":
            mode = next(it, None)
    if mode:
        payload["mode_name"] = mode
    report = None
    it = iter(extra)
    for a in it:
        if a == "--report":
            report = next(it, None)
    if report and os.path.isfile(report):
        try:
            with open(report, encoding="utf-8") as f:
                # 报告为「注释/空行/表头/分隔线 + 数据行」，只数数据行；
                # 旧实现 len-1 在 0 改动时把表头块算成 3，信封虚报。
                rows = [ln for ln in f.read().splitlines()
                        if ln.strip() and not ln.startswith("#")
                        and not ln.startswith("---") and not ln.startswith("序号")]
            payload["changes"] = len(rows)
        except OSError:
            pass