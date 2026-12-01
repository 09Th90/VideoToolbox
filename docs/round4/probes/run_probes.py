# -*- coding: utf-8 -*-
"""R4 契约冻结用临时探测脚本（只写临时目录，不触网、不写真实配置）。

用法：
  D:\\Agent Work\\软件开发\\视频工具箱\\tools\\python\\python.exe \
    docs/round4/probes/run_probes.py
  结果默认写入同目录 probe-results.json；可用 VT_PROBE_OUT 指定。

探测内容：
  1. 13 个旧 CalibMode 的 normalize_mode 结果；
  2. 机械校准：真实 calib_core 的 rows/hits/report 行数 vs agent_cli 信封 changes；
  3. stats-only：真实引擎无输出运行，及 CLI 信封缺口；
  4. compose：soft / burn / mkv 真实本地 ffmpeg，mkv 错扩展名的行为；
  5. translate：真实命令编排 + 注入离线 fake 翻译器（不触网），验证双语布局/部分失败；
  6. transcribe：缺失文件与 ASR 未配置前置失败（不启动模型）；
  7. AI 校准只做签名/代码事实记录，绝不执行。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

APP = Path(os.environ.get("VT_PROBE_APP_ROOT", r"D:\Agent Work\软件开发\视频工具箱"))
TS = Path(os.environ.get("VT_PROBE_TS_ROOT", r"D:\Agent Work\软件开发\视频工具箱-TypeScript"))
PYTHON = Path(os.environ.get("VT_PROBE_PYTHON", str(APP / "tools" / "python" / "python.exe")))
FFMPEG = os.environ.get("VT_PROBE_FFMPEG") or shutil.which("ffmpeg") or r"D:\ffmpeg\bin\ffmpeg.exe"
SRC = APP / "src"
FIXTURE = TS / "tools" / "fixtures" / "fixture_bi.srt"
# 输出走文件，避免 calib_core 导入时 stdout 打印“片源自适应”污染 JSON。
OUT_JSON = Path(os.environ.get("VT_PROBE_OUT", str(Path(__file__).with_name("probe-results.json"))))

TMP = Path(tempfile.mkdtemp(prefix="vt-r4-probe-"))
DATA_ROOT = TMP / "data-root"
os.environ["VT_DATA_ROOT"] = str(DATA_ROOT)
os.environ["VT_NO_CALIB_SYNC"] = "1"
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
os.environ["PYTHONPATH"] = str(SRC)
sys.path.insert(0, str(SRC))
os.chdir(TMP)

BASE_ENV = os.environ.copy()
BASE_ENV["VT_DATA_ROOT"] = str(DATA_ROOT)
BASE_ENV["VT_NO_CALIB_SYNC"] = "1"
BASE_ENV["PYTHONDONTWRITEBYTECODE"] = "1"
BASE_ENV["PYTHONPATH"] = str(SRC)

RESULT: dict = {
    "probeStart": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
    "appRoot": str(APP),
    "tempDir": str(TMP),
    "notes": [
        "所有产物只落在 tempDir；VT_DATA_ROOT 指向 tempDir/data-root。",
        "translate 使用离线 fake 翻译器，未访问 Bing/Google/DeepLx/DeepL。",
        "transcribe 只测前置失败，未启动 ASR 模型；AI 校准未执行。"
    ]
}


def run_cmd(argv, timeout=60):
    proc = subprocess.run(
        argv,
        cwd=str(TMP),
        env=BASE_ENV,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    return {
        "argv": [str(a) for a in argv],
        "returncode": proc.returncode,
        "stdout": proc.stdout,
        "stderr": proc.stderr,
    }


def read_json_stdout(record):
    text = (record.get("stdout") or "").strip()
    if not text:
        return None
    # agent_cli 的 --json 只允许 stdout 一个 JSON；仍做一次最后一行兜底。
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def count_report_rows(report_path: Path):
    if not report_path.is_file():
        return None
    lines = report_path.read_text(encoding="utf-8").splitlines()
    data_rows = [line for line in lines if line.startswith("`")]
    return {"lineCount": len(lines), "dataRows": len(data_rows), "firstFour": lines[:4]}


def probe_modes():
    from calib_core.data.modes import normalize_mode

    old_keys = ["bi", "ja", "jpe", "ko", "ak", "akko", "endo", "zho", "pgr", "pgren", "wwoc", "react", "zel"]
    RESULT["modeMapping"] = {key: normalize_mode(key) for key in old_keys}


def probe_calibrate():
    from calib_core.engine import process

    src = TMP / "fixture_bi.srt"
    shutil.copyfile(FIXTURE, src)
    out = TMP / "fixture_bi.calib.srt"
    report = TMP / "fixture_bi.calib.md"
    rows, hits = process(str(src), str(out), str(report), mode="bi")
    report_info = count_report_rows(report)

    # 真实 agent_cli 信封：用于确认 changes 与 rows 的差值。
    cli_out = TMP / "fixture_bi.cli.calib.srt"
    cli_report = TMP / "fixture_bi.cli.calib.md"
    cli = run_cmd([
        str(PYTHON), str(SRC / "agent_cli.py"), "calibrate", str(src),
        "--out", str(cli_out), "--report", str(cli_report), "--json"
    ], timeout=60)
    envelope = read_json_stdout(cli)

    # stats-only：真实引擎不写 out/report，但 rows/hits 仍可得。
    stats_only = TMP / "stats-only-should-not-exist.srt"
    stats_report = TMP / "stats-only-should-not-exist.md"
    stats_rows, stats_hits = process(str(src), None, None, mode="bi")
    stats_cli = run_cmd([
        str(PYTHON), str(SRC / "agent_cli.py"), "calibrate", str(src), "--json"
    ], timeout=60)
    stats_envelope = read_json_stdout(stats_cli)

    RESULT["calibrate"] = {
        "directRows": len(rows),
        "directHits": hits,
        "report": report_info,
        "outputExists": out.is_file(),
        "outputChanged": out.read_bytes() != src.read_bytes(),
        "cliReturncode": cli["returncode"],
        "cliEnvelope": envelope,
        "cliReport": count_report_rows(cli_report),
        "cliChangesDeltaVsRows": (
            envelope.get("changes") - len(rows)
            if isinstance(envelope, dict) and isinstance(envelope.get("changes"), int)
            else None
        ),
        "statsOnlyRows": len(stats_rows),
        "statsOnlyHits": stats_hits,
        "statsOnlyFilesExist": {
            "out": stats_only.exists(),
            "report": stats_report.exists(),
        },
        "statsOnlyCliReturncode": stats_cli["returncode"],
        "statsOnlyCliEnvelope": stats_envelope,
        "statsOnlyCliStderrTail": (stats_cli["stderr"] or "").splitlines()[-4:],
    }


def make_video_and_srt():
    video = TMP / "clip.mp4"
    srt = TMP / "clip.srt"
    srt.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n"
        "2\n00:00:01,000 --> 00:00:02,000\n第二句\n",
        encoding="utf-8",
    )
    ff = run_cmd([
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=black:s=320x240:r=24:d=2",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
        str(video)
    ], timeout=60)
    if ff["returncode"] != 0 or not video.is_file():
        raise RuntimeError("ffmpeg 生成测试视频失败：" + (ff["stderr"] or "")[-500:])
    return video, srt


def probe_streams(path: Path):
    ffprobe = str(Path(FFMPEG).with_name("ffprobe.exe")) if Path(FFMPEG).name.lower().startswith("ffmpeg") else "ffprobe"
    rec = run_cmd([
        ffprobe, "-hide_banner", "-loglevel", "error",
        "-show_entries", "stream=index,codec_name,codec_type", "-of", "json", str(path)
    ], timeout=30)
    parsed = read_json_stdout(rec)
    return {"returncode": rec["returncode"], "streams": (parsed or {}).get("streams"), "stderr": rec["stderr"][-300:]}


def compose_one(video: Path, srt: Path, mode: str, out: Path):
    rec = run_cmd([
        str(PYTHON), str(SRC / "agent_cli.py"), "compose",
        str(video), str(srt), "--mode", mode, "--out", str(out), "--json"
    ], timeout=120)
    env = read_json_stdout(rec)
    return {
        "returncode": rec["returncode"],
        "envelope": env,
        "outputExists": out.is_file(),
        "outputSize": out.stat().st_size if out.is_file() else None,
        "streams": probe_streams(out) if out.is_file() else None,
        "stderrTail": (rec["stderr"] or "").splitlines()[-6:],
    }


def probe_compose():
    video, srt = make_video_and_srt()
    RESULT["compose"] = {
        "soft": compose_one(video, srt, "soft", TMP / "soft.mp4"),
        "burn": compose_one(video, srt, "burn", TMP / "burn.mp4"),
        "mkv": compose_one(video, srt, "mkv", TMP / "good.mkv"),
        "mkvWrongExt": compose_one(video, srt, "mkv", TMP / "wrong.mp4"),
    }
    default = run_cmd([
        str(PYTHON), str(SRC / "agent_cli.py"), "compose",
        str(video), str(srt), "--mode", "soft", "--json"
    ], timeout=120)
    RESULT["compose"]["default"] = {
        "returncode": default["returncode"],
        "envelope": read_json_stdout(default),
        "stderrTail": (default["stderr"] or "").splitlines()[-4:],
    }


def probe_translate():
    from engine_asr_data import ASRData
    import features._api.commands.translate as tr
    import features.translate.engine_translate as et

    class FakeTranslator:
        def __init__(self, fail_index=None, **kwargs):
            self.fail_index = fail_index

        def probe(self):
            return True, "fake-offline"

        def translate(self, items):
            for item in items:
                if self.fail_index is not None and item.index == self.fail_index:
                    raise RuntimeError("fake translate failure")
                item.translated_text = "译:" + (item.original_text or "")

    src = TMP / "translate_3.srt"
    src.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n"
        "2\n00:00:01,000 --> 00:00:02,000\n第二句\n\n"
        "3\n00:00:02,000 --> 00:00:03,000\n第三句\n",
        encoding="utf-8",
    )
    logs: list[str] = []

    def run(fail_index, out_name):
        et.make_translator = lambda *a, **k: FakeTranslator(fail_index=fail_index)
        out = TMP / out_name
        response = tr.run({
            "file": str(src), "out": str(out), "to": "zh-Hans",
            "engine": "bing", "threads": 1, "batch": 1
        }, log=lambda m: logs.append(str(m)))
        text = out.read_text(encoding="utf-8") if out.is_file() else ""
        return {
            "response": response,
            "outputExists": out.is_file(),
            "outputText": text,
            "lineCount": len(text.splitlines()),
            "cues": [
                {"no": i + 1, "startMs": s.start_time, "endMs": s.end_time,
                 "source": s.text, "translated": s.translated_text}
                for i, s in enumerate(ASRData.from_subtitle_file(str(out)).segments)
            ] if out.is_file() else [],
            "logs": logs[-8:],
        }

    RESULT["translate"] = {
        "normal": run(None, "translate_ok.srt"),
        "partialFailCue2": run(1, "translate_partial.srt"),
        "note": "FakeTranslator 注入在进程内；真实命令编排、真实 ASRData.save，未触网。",
    }


def probe_transcribe():
    import features._api.commands.transcribe as tb

    missing = TMP / "missing.mp4"
    logs: list[str] = []
    missing_result = tb.run({"file": str(missing)}, log=lambda m: logs.append(str(m)))

    # 不跑有效音频：当前 Python 在未配置 ASR 时可能落到 Whisper API 默认分支，
    # 存在真实触网风险，违反本次“不执行真实 ASR/网络”的约束。只保留缺失文件前置失败。
    RESULT["transcribe"] = {
        "missing": {"returncode": None, "response": missing_result, "logs": logs[-4:]},
        "unconfiguredAsr": {
            "executed": False,
            "reason": "未配置 ASR 的有效音频分支可能触发 Whisper API 默认端点，按约束不执行。",
            "staticGate": "engine_asr_data.apply_asr_to_engine() 失败即返回“ASR 配置未就绪”。",
            "note": "设置归属与覆盖白名单以契约和代码阅读为准，不用真实探测补证。",
        },
        "note": "缺失文件在引擎启动前失败；未启动 ASR 模型，未触网。",
    }


def probe_ai_static():
    import inspect
    import features.calibrate.calib_ai_agent as ai

    sig = inspect.signature(ai.calibrate)
    RESULT["calibrateAi"] = {
        "executed": False,
        "reason": "禁止真实 AI/网络调用；只读签名与源码事实。",
        "params": list(sig.parameters.keys()),
        "hasResumeFrom": "resume_from" in sig.parameters,
        "hasPrevChanges": "prev_changes" in sig.parameters,
        "sourceFacts": {
            "defaultOut": "src 同名 .calib.srt（out=None 时）",
            "defaultReport": "out 同名 .ai.md（report=None 时）",
            "resumeBehavior": "resume_from 存在时跳过脚本基线，以上轮文件为 base；若缺失则从 src 重跑基线。",
            "resultKeys": ["ok", "out", "report", "script_changes", "ai_changes", "rejected", "round", "error", "accepted", "rejected_items", "seconds", "resumed_from"]
        }
    }


def main():
    failures = []
    for name, fn in [
        ("mode", probe_modes),
        ("calibrate", probe_calibrate),
        ("compose", probe_compose),
        ("translate", probe_translate),
        ("transcribe", probe_transcribe),
        ("calibrateAi", probe_ai_static),
    ]:
        try:
            fn()
        except Exception as exc:  # noqa: BLE001
            failures.append({"probe": name, "error": type(exc).__name__ + ": " + str(exc)})
            RESULT.setdefault("failures", []).append(failures[-1])

    RESULT["probeEnd"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    RESULT["tempDirStillExists"] = TMP.exists()
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(RESULT, ensure_ascii=False, indent=2), encoding="utf-8")
    print("PROBE_JSON=" + str(OUT_JSON))
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
