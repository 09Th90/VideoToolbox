# -*- coding: utf-8 -*-
# @version 4.26.0
"""transcribe 命令编排（原 features/transcribe/cli.py cmd_transcribe，行为不变）。

调用顺序冻结：prepare_runtime_env → ASR 协议补丁 → apply_asr_to_engine →
抽音频 → TaskFactory → engine_asr.transcribe → save → tmp_audio 清理。

2026-11-27 修复
---------------
* 临时音频改在 ``finally`` 清理：抽取失败、转录异常、保存失败、语言非法等
  所有路径都不留 ``.tmpaudio.m4a``；源文件是音频时 **绝不删除源文件**。
* 只允许 ``language`` 作为 per-run 覆盖；旧 IPC 的 mode/model/baseUrl/key/
  prompt/protocol/smartSplit/wordTimestamps/localModel/localModelDir 一律
  记 ``override-ignored`` 后忽略（不读值、不进日志）。
"""
from __future__ import annotations

import os
import subprocess

from features._api.errors import fail
from features._api.runtime import _agent_out_dir, _engine, _mod

#: 旧 IPC 允许出现、但 Python 服务不接受的 per-run 覆盖键（只记键名）。
LEGACY_OVERRIDE_KEYS = (
    "mode", "model", "baseUrl", "base_url", "key", "api_key", "prompt",
    "protocol", "smartSplit", "smart_split", "wordTimestamps",
    "word_timestamps", "localModel", "local_model", "localModelDir",
    "local_model_dir",
)


def _remove_tmp_audio(path, src):
    """只清理本函数创建的临时音频；源文件永不删除。"""
    if not path or os.path.abspath(path) == os.path.abspath(src):
        return
    try:
        os.remove(path)
    except OSError:
        pass


def _log_ignored(params, log):
    """旧覆盖键只记键名后忽略；未知键同样不静默改变行为。"""
    allowed = {"file", "lang", "language", "out", "legacy_overrides", "strategy"}
    names = [str(k) for k in params if k not in allowed]
    extra = params.get("legacy_overrides") or []
    if isinstance(extra, (list, tuple)):
        names.extend(str(k) for k in extra)
    if names:
        log("[信息] override-ignored: %s（只允许 language 覆盖）"
            % ", ".join(sorted(set(names))))


#: 已登记、只记 override-ignored 的旧键（保留清单便于诊断与测试）。
TENACITY_KEYS = ("file", "lang", "language", "out",
                 "legacy_overrides", "strategy") + LEGACY_OVERRIDE_KEYS


def run(params: dict, log) -> dict:
    engine = _engine()
    src = os.path.abspath(params.get("file", ""))
    if not os.path.isfile(src):
        return fail("文件不存在：%s" % src, code="not-found")
    _log_ignored(params, log)

    # 运行策略：显式 strategy > data/asr_agent.json > 代码默认（完整验收后缺省 agent，
    # legacy 仅作内部回退）。
    # 必须在引擎配置检查之前校验：非法 strategy 是 invalid-request，与 ASR 是否
    # 配置无关（也不该因为 settings-not-ready 掩盖请求本身的错误）。
    from features.transcribe.agent import contracts as agent_contracts  # noqa: PLC0415
    raw_strategy = params.get("strategy") if isinstance(params.get("strategy"), dict) else None
    try:
        strategy = agent_contracts.resolve_strategy(
            raw_strategy, work_id=os.path.splitext(os.path.basename(src))[0])
    except agent_contracts.StrategyError as e:
        return fail("strategy 非法：%s" % e, code="invalid-request")

    # 引擎路径/配置重定向必须早于 videocaptioner 读盘：否则 cfg 会读
    # AppData 默认 settings，转录模型回落成 BIJIAN（与设置页不一致）。
    try:
        engine.prepare_runtime_env()
    except Exception:  # noqa: BLE001 - 环境准备失败仍按原报错暴露
        pass

    # ① 同步「设置」页 ASR 配置进引擎 settings（与 GUI「保存并应用」同款）
    # ASR 协议分发补丁（2026-10-20 起不在 prepare_runtime_env 里装）
    try:
        from core.asr.patches import vc_asr_protocol_patch
        vc_asr_protocol_patch()
    except Exception:  # noqa: BLE001
        pass
    ok, detail = engine.apply_asr_to_engine()
    if not ok:
        return fail("ASR 配置未就绪：%s（请先在「设置 → ASR 语音识别」配置）" % detail,
                    code="settings-not-ready")

    # ② 视频先抽音频（engine_asr 只吃 flac/m4a/mp3/wav）
    ffmpeg_path, _ = engine.ensure_ffmpeg()
    ext = os.path.splitext(src)[1].lower().lstrip(".")
    out_dir = os.path.abspath(params["out"]) if params.get("out") else _agent_out_dir()
    out_suffix = os.path.splitext(out_dir)[1].lower()
    out_path = out_dir if out_suffix in (".srt", ".ass", ".txt") else \
        os.path.join(out_dir, os.path.splitext(os.path.basename(src))[0] + ".srt")

    tmp_audio = None
    try:
        # ③.5 新链路（engine=agent）：20 节点离线 ASR Agent，自己解码切片落 JSONL+账单
        if strategy["engine"] == "agent":
            from engine_task_factory import TaskFactory  # noqa: PLC0415
            from features.transcribe.agent import lid as agent_lid  # noqa: PLC0415
            from features.transcribe.agent import orchestrator as agent_orch  # noqa: PLC0415
            # 配置以引擎 settings 为底（模型/云端凭据由 orchestrator 的适配器解析）
            task = TaskFactory.create_transcribe_task(src, need_next_task=False)
            config = task.transcribe_config
            lang_override = params.get("lang") or params.get("language")
            if lang_override:
                code = _lang_code(lang_override)
                if code is None:
                    return fail("无法识别的语言：%r（可用 ISO 码或引擎标签，"
                                "如 ja / en / zh / 日本語 / 英语）" % lang_override,
                                code="invalid-request")
                config.transcribe_language = code
                log("[信息] language 覆盖：%s（引擎代码：%s）"
                    % (lang_override, code or "自动检测"))
            # 强制语种：strategy.language（主进程透传）优先，其次 CLI --lang / language 覆盖
            forced = (agent_lid.normalize_lang(strategy.get("language"))
                      or agent_lid.normalize_lang(config.transcribe_language))
            if forced:
                strategy = dict(strategy, language=forced)
                config.transcribe_language = forced
            log("[信息] ASR 引擎：agent（topology=%s / workId=%s / lang=%s）"
                % (strategy.get("topology"), strategy.get("workId"), forced or "auto"))
            try:
                res = agent_orch.run_agent_transcribe(
                    src, out_path, strategy=strategy, config=config, log=log,
                    ffmpeg=ffmpeg_path)
            except Exception as e:  # noqa: BLE001
                return fail("转录失败：%s" % e, code="engine-error")
            return {"ok": True, "source": src, "output": out_path,
                    "language": res.get("language") or config.transcribe_language or "自动检测",
                    "agent": {"runId": res.get("runId"), "jsonl": res.get("jsonl"),
                              "bill": res.get("bill"), "result": res.get("result"),
                              "degraded": res.get("degraded") or []}}

        if ext in ("flac", "m4a", "mp3", "wav"):
            audio_path = src
        else:
            tmp_audio = os.path.splitext(out_path)[0] + ".tmpaudio.m4a"
            audio_path = tmp_audio
            log("[1/3] 抽取音频 → %s" % audio_path)
            proc = subprocess.run(
                [ffmpeg_path, "-y", "-nostdin", "-i", src, "-vn",
                 "-c:a", "aac", "-b:a", "192k", audio_path],
                capture_output=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if proc.returncode != 0 or not os.path.isfile(audio_path):
                tail = proc.stderr.decode("utf-8", "replace").strip().splitlines()[-6:]
                return fail("抽取音频失败：\n" + "\n".join(tail),
                            code="engine-error")

        # ③ 构造转录配置：以引擎 settings 为底，--lang 可覆盖
        from engine_task_factory import TaskFactory  # noqa: PLC0415
        task = TaskFactory.create_transcribe_task(src, need_next_task=False)
        config = task.transcribe_config
        lang_override = params.get("lang") or params.get("language")
        if lang_override:
            code = _lang_code(lang_override)
            if code is None:
                return fail("无法识别的语言：%r（可用 ISO 码或引擎标签，"
                            "如 ja / en / zh / 日本語 / 英语）" % lang_override,
                            code="invalid-request")
            config.transcribe_language = code
            log("[信息] language 覆盖：%s（引擎代码：%s）"
                % (lang_override, code or "自动检测"))

        # ④ 转录
        engine_asr = _mod("features.transcribe.engine_asr")
        engine_asr.set_ffmpeg(ffmpeg_path)
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        log("[2/3] 开始转录（模型：%s）…" % config.transcribe_model)

        def _cb(pct, msg):
            log("[%3d%%] %s" % (pct, msg))

        try:
            asr_data = engine_asr.transcribe(audio_path, config, callback=_cb)
        except Exception as e:  # noqa: BLE001
            return fail("转录失败：%s" % e, code="engine-error")
        if not list(getattr(asr_data, "segments", []) or []):
            return fail("转录结果为空（可能整段静音被 VAD 过滤）",
                        code="engine-error")
        try:
            asr_data.save(out_path)
        except Exception as e:  # noqa: BLE001
            try:
                if os.path.isfile(out_path):
                    os.remove(out_path)      # 保存失败不留半成品
            except OSError:
                pass
            return fail("字幕保存失败：%s" % e, code="engine-error")
        log("[3/3] 转录完成")
        return {"ok": True, "source": src, "output": out_path,
                "language": config.transcribe_language or "自动检测"}
    finally:
        _remove_tmp_audio(tmp_audio, src)


def _lang_code(v: str):
    """语言参数 → 引擎识别语言的 ISO 码（也接受引擎标签）。"""
    from engine_entities import LANGUAGES  # noqa: PLC0415
    v = (v or "").strip()
    if not v or v in ("auto", "自动检测"):
        return ""
    if v in LANGUAGES.values():      # 已是 ISO 码
        return v
    if v.lower() in ("zh-hans", "zh-hant"):
        return "zh"                  # Whisper 只认 zh
    if v in LANGUAGES:               # 引擎标签
        return LANGUAGES[v]
    alias = {"zh": "zh", "zt": "zh", "jp": "ja", "kr": "ko",
             "zh-cn": "zh", "zh-tw": "zh", "zh-hk": "zh",
             "zh-hans": "zh", "zh-hant": "zh"}
    return alias.get(v.lower())
