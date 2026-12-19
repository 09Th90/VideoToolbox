# -*- coding: utf-8 -*-
# @version 4.26.1
"""compose 命令编排（原 features/compose/cli.py cmd_compose，行为不变）。

soft 走 subtitle_compose_core（纯函数、无 Qt）；burn 拼 ffmpeg ASS 硬烧；
带独立音轨走引擎 merge_pair。

Windows 硬烧修复（2026-11-27）
-----------------------------
``-vf subtitles='C:/…'`` 在 Windows 上会被 ffmpeg 滤镜解析器把 ``:`` 当成
选项分隔符，盘符转义（``C\\:/``）在实测中仍随引号/反斜杠组合失败。这里改为
**安全相对路径**：把字幕复制到临时目录的 ASCII 文件名 ``sub.<ext>``，以该
临时目录为 cwd 运行 ffmpeg，滤镜参数只写 ``subtitles=sub.<ext>``，彻底绕开
盘符、中文路径与引号转义。
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile

from features._api.errors import fail
from features._api.runtime import _agent_out_dir, _engine


def _default_out(video, mode):
    ext = ".mkv" if mode == "mkv" else ".mp4"
    return os.path.join(_agent_out_dir(),
                        os.path.splitext(os.path.basename(video))[0]
                        + ".composed" + ext)


def _cleanup_partial(out):
    """失败后清理半成品；返回是否确实存在过（供 error.partialOutput）。"""
    existed = bool(out and os.path.isfile(out))
    if existed:
        try:
            os.remove(out)
        except OSError:
            pass
    return existed


def _burn_argv(ffmpeg_path, video, sub, out, workdir, profile=None):
    """构造硬烧 argv：字幕用临时目录内的安全相对文件名。

    编码参数不再写死在这里——交给 ``features.compose.burn_core``（与弹幕线
    ``encode_burn`` 同一套「低码率、保清晰」的配方）。旧行为 ``libx264 -crf 18
    -preset fast`` 对已压过的源会膨胀 2~4 倍，已废弃。
    """
    import features.compose.burn_core as burn_core  # noqa: PLC0415 —— 纯函数，无 Qt

    ext = os.path.splitext(sub)[1].lower() or ".srt"
    safe_name = "sub" + ext
    shutil.copyfile(sub, os.path.join(workdir, safe_name))
    norm, err = burn_core.normalize_profile(profile)
    if err:
        raise ValueError(err)
    try:
        from core.shared.paths import preset_fonts_dir  # noqa: PLC0415 —— 延迟导入避免模块级耦合
        fonts_dir = preset_fonts_dir()
    except Exception:  # noqa: BLE001 —— 字体目录解析失败不阻断烧录
        fonts_dir = ""
    argv, err = burn_core.build_burn_command(
        ffmpeg_path, video, safe_name, out, norm, fonts_dir=fonts_dir)
    if err:
        raise ValueError(err)
    return argv, norm


def run(params: dict, log) -> dict:
    mode = params.get("mode", "soft")
    video = os.path.abspath(params.get("video", ""))
    sub = os.path.abspath(params.get("sub", ""))
    for label, p in (("视频", video), ("字幕", sub)):
        if not os.path.isfile(p):
            return fail("%s文件不存在：%s" % (label, p), code="not-found")
    audio = os.path.abspath(params["audio"]) if params.get("audio") else ""
    if audio and not os.path.isfile(audio):
        return fail("音轨文件不存在：%s" % audio, code="not-found")

    out = os.path.abspath(params["out"]) if params.get("out") else _default_out(video, mode)
    # mkv 预检必须在 ffmpeg 之前（CLI 与 subtitle-service 同一口径）。
    if mode == "mkv" and not out.lower().endswith(".mkv"):
        return fail("mode=mkv 时输出必须是 .mkv。", code="invalid-output")
    if os.path.abspath(out) == video:
        return fail("输出文件不能就是原视频本身", code="output-conflict")
    if os.path.abspath(out) == sub:
        return fail("输出文件不能就是字幕本身", code="output-conflict")
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)

    engine = _engine()
    ffmpeg_path, _ = engine.ensure_ffmpeg()
    ext = os.path.splitext(sub)[1].lower()

    # —— 带独立音轨（下载产物合并场景）→ 引擎 merge_pair ——
    if audio:
        atype = "m4a" if audio.lower().endswith(".m4a") else "weba"
        sub_type = "srt" if ext == ".srt" else "ass"
        log("[信息] 走引擎 merge_pair（%s 音轨 + %s 字幕，%s）"
            % (atype, sub_type, "硬烧" if (sub_type == "ass" and
                                           mode != "mkv") else "封装"))
        if mode == "burn":
            # merge_pair 自带一套固定编码参数（libx264 crf18/fast），与这里新接的
            # 压缩配方不同源；带独立音轨的硬烧属于下载合并场景，暂不动它，只把
            # 差异写进日志，免得以后对着体积对不上账。
            log("[提示] 带独立音轨的硬烧仍用 merge_pair 的固定参数（crf18/fast），"
                "不套用压缩配方", "warn")
        try:
            engine.merge_pair(video, audio, atype, sub, sub_type, out,
                              ffmpeg_path,
                              ass_mode="burn" if mode == "burn" else
                              ("mkv" if out.lower().endswith(".mkv") else "burn"))
        except Exception as e:  # noqa: BLE001
            partial = _cleanup_partial(out)
            return fail("合成失败：%s" % e, code="engine-error",
                        partial_output=partial)
        if not os.path.isfile(out):
            return fail("合成失败（merge_pair 未产出文件），详见上方输出",
                        code="engine-error", partial_output=False)
        return {"ok": True, "video": video, "subtitle": sub,
                "audio": audio, "output": out, "mode": "merge",
                "container": "mkv" if out.lower().endswith(".mkv") else "mp4"}

    # —— 无独立音轨：soft（封装软字幕，不重编码）/ burn（ASS 硬烧，重编码）——
    workdir = None
    cwd = None
    try:
        if mode == "burn":
            workdir = tempfile.mkdtemp(prefix="vt_burn_")
            try:
                argv, profile = _burn_argv(ffmpeg_path, video, sub, out, workdir,
                                           params.get("burn"))
            except ValueError as e:
                return fail("编码参数非法：%s" % e, code="invalid-request")
            cwd = workdir
            import features.compose.burn_core as burn_core  # noqa: PLC0415
            log("[信息] 硬烧录字幕（视频重编码 %s；字幕走安全相对路径）…"
                % burn_core.describe(profile))
        else:
            import features.compose.subtitle_compose_core as subtitle_compose_core  # noqa: PLC0415 —— 纯函数，无 Qt
            argv, err = subtitle_compose_core.build_command(ffmpeg_path, video, sub, out)
            if err:
                return fail(err, code="invalid-output")
            log("[信息] 软字幕封装（音视频 copy，不重编码）…")
        try:
            proc = subprocess.run(
                argv, capture_output=True, cwd=cwd,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except Exception as e:  # noqa: BLE001 —— 启动失败也要清理半成品
            partial = _cleanup_partial(out)
            return fail("ffmpeg 启动失败：%s" % e, code="engine-error",
                        partial_output=partial)
        if proc.returncode != 0 or not os.path.isfile(out):
            tail = proc.stderr.decode("utf-8", "replace").strip().splitlines()[-6:]
            partial = _cleanup_partial(out)
            return fail("ffmpeg 退出码 %s：\n%s" % (proc.returncode, "\n".join(tail)),
                        code="engine-error", partial_output=partial)
        return {"ok": True, "video": video, "subtitle": sub,
                "output": out, "mode": mode,
                "container": "mkv" if out.lower().endswith(".mkv") else "mp4"}
    except Exception as e:  # noqa: BLE001 —— 包括字幕复制到 burn 临时目录失败
        partial = _cleanup_partial(out)
        return fail("合成失败：%s" % e, code="engine-error",
                    partial_output=partial)
    finally:
        if workdir:
            shutil.rmtree(workdir, ignore_errors=True)
