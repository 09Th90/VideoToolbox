# -*- coding: utf-8 -*-
"""subtitle-service —— 无 Qt 字幕服务（R4-00a 契约 / 五类操作）。

协议（contracts/subtitle-service.schema.json）
--------------------------------------------
* **stdin** 读一个 UTF-8 JSON 请求；进程只处理一次，处理后退出。
* **stdout** 恰好一个响应 JSON（含 success / partial / failed / timeout）。
* **stderr** 全部为 NDJSON：``log`` 事件、``progress`` 事件、30 秒独立心跳。
* 任何引擎导入 banner / ``print`` 都在导入前被 :class:`_StdoutCapture` 接管，
  转成 stderr 的 ``log`` 事件，绝不允许污染 stdout。

设计边界
--------
* 不 import PySide6 / vt_app / GUI 页面；只复用现有引擎：
  ``calib_core.engine.process``、``features._api.commands.{translate,transcribe,
  compose}``、``core.calibrate.ai.calib_ai_run``。
* 机械校准的 ``changes = len(rows)``（fixture 权威 108），不用 CLI 的 111。
* ``statsOnly`` 不建目录、不写 out/report、不写学习库。
* 翻译 ``segments`` 直接来自 ``ASRData.segments``，禁止让适配层拆双语 SRT。
* DeepL 草稿密钥只经 stdin 进入内存；所有日志/错误/响应统一过短密钥安全脱敏。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime

SERVICE_VERSION = "1.0.0"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024
MAX_REQUEST_BYTES = 32 * 1024 * 1024
HEARTBEAT_SECONDS = 30

OPS = ("calibrate", "calibrate-ai", "translate", "transcribe", "compose")
SCOPES = OPS
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
OUTPUT_POLICIES = ("unique", "overwrite", "fail-if-exists")
TRANSLATE_ENGINES = ("bing", "google", "deeplx", "deepl")
STYLES = ("auto", "term", "rewrite", "term-locked")


class ServiceError(Exception):
    """可预期的服务错误：code 进契约，message/detail 已脱敏。"""

    #: 哪些错误允许重试（超时/引擎临时故障）。
    RETRYABLE = {"timeout"}

    def __init__(self, code: str, message: str, detail=None, *,
                 status: str = "failed", partial_output: bool = False,
                 retryable=None):
        self.code = code
        self.message = str(message or code)
        self.detail = None if detail is None else str(detail)
        if status not in ("failed", "timeout", "canceled"):
            status = ("timeout" if self.code == "timeout" else
                      "canceled" if self.code == "canceled" else "failed")
        self.status = status
        self.partial_output = bool(partial_output)
        self.retryable = (self.code in self.RETRYABLE) if retryable is None else bool(retryable)
        super().__init__(self.message)


# ============================================================
# stdout 接管：任何引擎导入 banner/print 都转 stderr 事件
# ============================================================
class _StdoutCapture:
    """替换 ``sys.stdout``：按行缓存；attach 后逐行转给 emitter。"""

    encoding = "utf-8"
    errors = "replace"

    def __init__(self):
        self._buffer = ""
        self._lines = []
        self._sink = None

    def write(self, text):
        if not text:
            return 0
        self._buffer += str(text)
        while "\n" in self._buffer:
            line, self._buffer = self._buffer.split("\n", 1)
            self._push(line)
        return len(str(text))

    def _push(self, line):
        line = line.rstrip("\r")
        if not line.strip():
            return
        if self._sink is None:
            self._lines.append(line)
        else:
            self._sink(line)

    def flush(self):
        if self._buffer:
            line, self._buffer = self._buffer, ""
            self._push(line)

    def attach(self, sink):
        self._sink = sink
        buffered, self._lines = self._lines, []
        for line in buffered:
            sink(line)

    def isatty(self):
        return False


# ============================================================
# 事件/日志
# ============================================================
class _Emitter:
    """stderr NDJSON 事件器；seq 全局递增，message 一律脱敏。"""

    def __init__(self, request_id: str, scope: str, stream=None,
                 extra_secrets=()):
        self.request_id = request_id
        self.scope = scope if scope in SCOPES else None
        self._stream = stream or sys.stderr
        self._seq = 0
        self._lock = threading.Lock()
        self._extra = [s for s in extra_secrets if isinstance(s, str) and s]
        self._known = None

    def add_secret(self, value):
        if isinstance(value, str) and value:
            self._extra.append(value)
            self._known = None

    def _secrets(self):
        if self._known is None:
            # 先放草稿密钥，防止加载凭据模块时它自己打印的 banner 在
            # 递归 redact 过程中漏过脱敏；随后再补上磁盘凭据。
            self._known = list(self._extra)
            try:
                from features import _settings_service as _ss  # noqa: PLC0415
                known = list(_ss._known_secrets())
            except Exception:  # noqa: BLE001 —— 脱敏失败不能打断业务
                known = []
            known.extend(self._extra)
            self._known = known
        return self._known

    def redact(self, text):
        try:
            from features import _settings_service as _ss  # noqa: PLC0415
            return _ss._redact(text, known=self._secrets())
        except Exception:  # noqa: BLE001
            return "操作失败：详情涉及敏感凭据，已整条省略"

    def _next(self):
        with self._lock:
            self._seq += 1
            return self._seq

    def _write(self, event):
        try:
            self._stream.write(json.dumps(event, ensure_ascii=False,
                                          separators=(",", ":")) + "\n")
            self._stream.flush()
        except Exception:  # noqa: BLE001
            pass

    @staticmethod
    def _ts():
        return datetime.now().astimezone().isoformat(timespec="seconds")

    def log(self, message, level="info"):
        text = self.redact(message)
        if not str(text).strip():
            text = "（日志已省略）"
        event = {
            "type": "log",
            "requestId": self.request_id,
            "seq": self._next(),
            "ts": self._ts(),
            "level": level if level in ("dim", "info", "ok", "warn", "err", "think") else "info",
            "message": str(text)[:4000],
        }
        if self.scope:
            event["scope"] = self.scope
        self._write(event)

    def progress(self, label, current, total):
        current = max(0, int(current))
        total = max(1, int(total))
        pct = max(0, min(100, int(round(current * 100.0 / total))))
        event = {
            "type": "progress",
            "requestId": self.request_id,
            "seq": self._next(),
            "ts": self._ts(),
            "scope": self.scope or "calibrate",
            "label": str(label or "进度"),
            "current": current,
            "total": total,
            "pct": pct,
        }
        self._write(event)


class _Heartbeat:
    """独立心跳线程：每 30s 一条 log（不伪造 pct）。"""

    def __init__(self, emitter: _Emitter):
        self.emitter = emitter
        self._stop = threading.Event()
        self._thread = None
        self._started = time.monotonic()

    def start(self):
        self._thread = threading.Thread(target=self._loop, daemon=True,
                                        name="subtitle-heartbeat")
        self._thread.start()

    def _loop(self):
        while not self._stop.wait(HEARTBEAT_SECONDS):
            alive = int(time.monotonic() - self._started)
            self.emitter.log("心跳：处理中（已运行 %ds）" % alive, "dim")

    def stop(self):
        self._stop.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=0.2)


# ============================================================
# 校验小工具
# ============================================================
def _invalid(message, field=""):
    raise ServiceError("invalid-request", message if not field else "%s：%s" % (field, message))


def _obj(value, field):
    if not isinstance(value, dict):
        _invalid("必须是 JSON 对象", field)
    return value


def _reject_unknown(obj: dict, allowed, prefix=""):
    extra = [k for k in obj if k not in allowed]
    if extra:
        _invalid("不支持的字段：%s" % "、".join(prefix + str(k) for k in extra))


def _read_bool(obj, key, default=False):
    if key not in obj:
        return default
    val = obj[key]
    if not isinstance(val, bool):
        _invalid("必须是布尔值", key)
    return val


def _read_int(obj, key, default=None, minimum=None, maximum=None):
    if key not in obj:
        return default
    val = obj[key]
    if isinstance(val, bool) or not isinstance(val, int):
        _invalid("必须是整数", key)
    if minimum is not None and val < minimum:
        _invalid("不得小于 %d" % minimum, key)
    if maximum is not None and val > maximum:
        _invalid("不得大于 %d" % maximum, key)
    return val


def _read_clamped_int(obj, key, default, minimum, maximum):
    """读取整数并夹取到 [minimum, maximum]；非整数（含 bool）仍判非法。"""
    if key not in obj or obj[key] is None:
        return default
    val = obj[key]
    if isinstance(val, bool) or not isinstance(val, int):
        _invalid("必须是整数", key)
    return max(minimum, min(maximum, val))


def _read_str(obj, key, default=None, *, nullable=False, allow_empty=False):
    if key not in obj:
        return default
    val = obj[key]
    if val is None and nullable:
        return None
    if not isinstance(val, str):
        _invalid("必须是字符串", key)
    if not allow_empty and not val.strip():
        _invalid("不能为空", key)
    return val.strip()


def _read_path(obj, key, *, required=False, nullable=True):
    if key not in obj:
        if required:
            _invalid("缺少必填路径", key)
        return None
    val = obj[key]
    if val is None and nullable:
        return None
    if not isinstance(val, str) or not val.strip():
        _invalid("必须是绝对路径", key)
    val = val.strip()
    if not os.path.isabs(val):
        _invalid("必须是绝对路径", key)
    return os.path.abspath(val)


def _read_policy(obj, default="unique"):
    policy = _read_str(obj, "outputPolicy", default, allow_empty=False)
    if policy not in OUTPUT_POLICIES:
        _invalid("outputPolicy 只能是 unique/overwrite/fail-if-exists", "outputPolicy")
    return policy


def _read_timeout(obj):
    return _read_int(obj, "timeoutMs", 0, minimum=0, maximum=86400000)


def _peek_request(payload):
    """在完整校验前先取 requestId/op，用于错误信封与日志作用域。"""
    request_id = "unknown"
    op = "calibrate"
    if isinstance(payload, dict):
        rid = payload.get("requestId")
        if isinstance(rid, str) and REQUEST_ID_RE.match(rid):
            request_id = rid
        raw_op = payload.get("op")
        if isinstance(raw_op, str) and raw_op in OPS:
            op = raw_op
    return request_id, op


def _normalize_mode(raw):
    from calib_core.data.modes import MODE_REGISTRY, normalize_mode  # noqa: PLC0415
    mode_input = str(raw or "").strip()
    if not mode_input:
        _invalid("mode 不能为空", "mode")
    mode_key = normalize_mode(mode_input)
    if mode_key not in MODE_REGISTRY:
        _invalid("未知校准模式：%r（不得静默回退 bi）" % mode_input, "mode")
    return mode_input, mode_key


def _validate_calibrate(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("src", "mode", "fixEn", "statsOnly", "out",
                           "outputPolicy", "report", "timeoutMs"))
    src = _read_path(part, "src", required=True, nullable=False)
    mode_input, mode_key = _normalize_mode(part.get("mode"))
    fix_en = _read_bool(part, "fixEn", False)
    stats_only = _read_bool(part, "statsOnly", False)
    out = _read_path(part, "out")
    report_given = "report" in part
    report = _read_path(part, "report")
    if stats_only:
        if out is not None:
            _invalid("statsOnly=true 时 out 必须为 null 或省略", "out")
        if report is not None:
            _invalid("statsOnly=true 时 report 必须为 null 或省略", "report")
    return {
        "src": src, "mode_input": mode_input, "mode_key": mode_key,
        "fix_en": fix_en, "stats_only": stats_only, "out": out,
        "output_policy": _read_policy(part), "report": report,
        "report_given": report_given, "timeout_ms": _read_timeout(part),
    }


def _validate_calibrate_ai(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("src", "mode", "round", "outputPolicy", "out",
                           "report", "fixEn", "resumeFrom", "style",
                           "prevChanges", "title", "mediaPath",
                           "taskInstruction", "timeoutMs"))
    src = _read_path(part, "src", required=True, nullable=False)
    mode_input, mode_key = _normalize_mode(part.get("mode"))
    if "round" not in part:
        _invalid("round 必填（1=首轮；>1=续校）", "round")
    round_no = _read_int(part, "round", 1, minimum=1)
    out = _read_path(part, "out")
    resume_from = _read_path(part, "resumeFrom")
    policy = _read_policy(part)
    fix_en = _read_bool(part, "fixEn", False)
    style = _read_str(part, "style", None, nullable=True)
    if style is not None and style not in STYLES:
        _invalid("style 只能是 auto/term/rewrite/term-locked", "style")
    report_given = "report" in part
    report = _read_path(part, "report")
    title = _read_str(part, "title", None, nullable=True, allow_empty=True)
    media_path = _read_path(part, "mediaPath")
    task_instruction = _read_str(part, "taskInstruction", None,
                                 nullable=True, allow_empty=True)
    prev_changes = part.get("prevChanges", [])
    if not isinstance(prev_changes, list):
        _invalid("prevChanges 必须是数组", "prevChanges")
    normalized_prev = []
    for i, item in enumerate(prev_changes):
        item = _obj(item, "prevChanges[%d]" % i)
        _reject_unknown(item, ("no", "old", "new"), "prevChanges[%d]." % i)
        no = _read_int(item, "no", None, minimum=1)
        if no is None:
            _invalid("prevChanges[%d].no 必填" % i, "prevChanges")
        old = _read_str(item, "old", None, nullable=False, allow_empty=True)
        new = _read_str(item, "new", None, nullable=False, allow_empty=True)
        normalized_prev.append({"no": no, "old": old or "", "new": new or ""})

    if round_no > 1:
        if resume_from is None:
            _invalid("round>1 必须提供 resumeFrom（上一轮产物绝对路径）", "resumeFrom")
        if out is None:
            _invalid("round>1 必须显式提供 out（避免 .calib.calib.srt）", "out")
        if policy != "overwrite":
            _invalid("round>1 的 outputPolicy 固定 overwrite", "outputPolicy")
    else:
        if resume_from is not None:
            _invalid("round=1 不允许 resumeFrom", "resumeFrom")
        if "outputPolicy" not in part:
            _invalid("round=1 必须显式提供 outputPolicy=unique", "outputPolicy")
        if policy != "unique":
            _invalid("round=1 的 outputPolicy 固定 unique", "outputPolicy")
    return {
        "src": src, "mode_input": mode_input, "mode_key": mode_key,
        "round": round_no, "out": out, "output_policy": policy,
        "report": report, "report_given": report_given, "fix_en": fix_en,
        "resume_from": resume_from, "style": style,
        "prev_changes": normalized_prev, "title": title,
        "media_path": media_path, "task_instruction": task_instruction,
        "timeout_ms": _read_timeout(part),
    }


def _validate_translate(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("src", "engine", "out", "outputPolicy", "target",
                           "threads", "batch", "deeplPro", "deeplxEndpoint",
                           "secret", "timeoutMs", "rpm", "maxRetries"))
    src = _read_path(part, "src", required=True, nullable=False)
    engine = _read_str(part, "engine", None, nullable=False)
    if engine not in TRANSLATE_ENGINES:
        _invalid("engine 只能是 bing/google/deeplx/deepl", "engine")
    out = _read_path(part, "out")
    target = _read_str(part, "target", "简体中文", allow_empty=False)
    threads = _read_int(part, "threads", 4, minimum=1, maximum=16)
    batch = _read_int(part, "batch", 20, minimum=1, maximum=100)
    # 内部限流/重试预算：队列传入静态切槽后的 RPM；越界夹取而不是拒绝。
    rpm = _read_clamped_int(part, "rpm", 60, 1, 600)
    max_retries = _read_clamped_int(part, "maxRetries", 2, 0, 5)
    deepl_pro = _read_bool(part, "deeplPro", False)
    # ADR §7.1：translate 显式 out 走旧 TS 的 overwrite 语义；未显式给 out
    # 时保持 unique，避免默认文件名撞车。
    policy = _read_policy(part, default=("overwrite" if out is not None
                                         else "unique"))
    endpoint = _read_str(part, "deeplxEndpoint", None, nullable=True,
                         allow_empty=True)
    if endpoint:
        if not re.match(r"^https?://", endpoint, re.I):
            _invalid("deeplxEndpoint 必须是 http(s) URL", "deeplxEndpoint")
    secret = part.get("secret")
    deepl_key = ""
    if secret is not None:
        secret = _obj(secret, "secret")
        _reject_unknown(secret, ("deeplKey",), "secret.")
        deepl_key = _read_str(secret, "deeplKey", None, nullable=False)
        if not deepl_key:
            _invalid("secret.deeplKey 不能为空", "secret.deeplKey")
    if engine == "deepl" and not deepl_key:
        raise ServiceError("secret-missing",
                           "DeepL 缺少草稿密钥（只允许经 stdin 的 secret.deeplKey）")
    return {
        "src": src, "engine": engine, "out": out,
        "output_policy": policy, "target": target,
        "threads": threads, "batch": batch, "deepl_pro": deepl_pro,
        "deeplx_endpoint": endpoint or None, "deepl_key": deepl_key,
        "rpm": rpm, "max_retries": max_retries,
        "timeout_ms": _read_timeout(part),
    }


def _validate_transcribe(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("files", "language", "outputPolicy", "timeoutMs",
                           "strategy", "format"))
    files = part.get("files")
    if not isinstance(files, list) or not files:
        _invalid("files 必须是非空数组", "files")
    normalized = []
    for i, item in enumerate(files):
        item = _obj(item, "files[%d]" % i)
        _reject_unknown(item, ("src", "out"), "files[%d]." % i)
        normalized.append({
            "src": _read_path(item, "src", required=True, nullable=False),
            "out": _read_path(item, "out"),
        })
    language = _read_str(part, "language", None, nullable=True, allow_empty=True)
    fmt = part.get("format")
    if fmt is None or fmt == "":
        fmt = "srt"
    if not isinstance(fmt, str) or fmt not in ("srt", "vtt"):
        _invalid("format 只能是 srt 或 vtt", "format")
    strategy = part.get("strategy")
    if strategy is not None:
        from features.transcribe.agent import contracts as agent_contracts  # noqa: PLC0415
        try:
            strategy = agent_contracts.validate_strategy(strategy)
        except agent_contracts.StrategyError as e:
            _invalid(str(e), "strategy")
    return {
        "files": normalized, "language": language or None,
        "format": fmt,
        "strategy": strategy,
        "output_policy": _read_policy(part), "timeout_ms": _read_timeout(part),
    }


def _validate_compose(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("video", "sub", "audio", "mode", "out",
                           "outputPolicy", "timeoutMs",
                           # 硬烧的压缩配方（仅 mode=burn / 带音轨硬烧生效）
                           "encoder", "crf", "preset", "bitrate", "tenBit"))
    video = _read_path(part, "video", required=True, nullable=False)
    sub = _read_path(part, "sub", required=True, nullable=False)
    audio = _read_path(part, "audio")
    mode = _read_str(part, "mode", None, nullable=False)
    if mode not in ("soft", "burn", "mkv"):
        _invalid("mode 只能是 soft/burn/mkv", "mode")
    out = _read_path(part, "out")
    if out is not None:
        ext = os.path.splitext(out)[1].lower()
        if ext not in (".mp4", ".mkv"):
            raise ServiceError("invalid-output", "输出容器只支持 .mp4 / .mkv。")
        if mode == "mkv" and ext != ".mkv":
            raise ServiceError("invalid-output", "mode=mkv 时输出必须是 .mkv。")

    from features.compose import burn_core  # noqa: PLC0415 —— 纯函数，无 Qt
    burn, burn_err = burn_core.normalize_profile({
        "encoder": part.get("encoder"),
        "crf": part.get("crf"),
        "preset": part.get("preset"),
        "bitrate": part.get("bitrate"),
        "tenBit": part.get("tenBit"),
    } if any(part.get(k) is not None
             for k in ("encoder", "crf", "preset", "bitrate", "tenBit")) else None)
    if burn_err:
        _invalid(burn_err, "burn")

    return {
        "video": video, "sub": sub, "audio": audio, "mode": mode,
        "out": out, "output_policy": _read_policy(part),
        "timeout_ms": _read_timeout(part), "burn": burn,
    }


_VALIDATORS = {
    "calibrate": _validate_calibrate,
    "calibrate-ai": _validate_calibrate_ai,
    "translate": _validate_translate,
    "transcribe": _validate_transcribe,
    "compose": _validate_compose,
}


def validate_request(payload):
    payload = _obj(payload, "request")
    _reject_unknown(payload, ("version", "requestId", "op", "params"))
    if payload.get("version") != SERVICE_VERSION:
        _invalid("version 必须为 %s" % SERVICE_VERSION, "version")
    rid = payload.get("requestId")
    if not isinstance(rid, str) or not REQUEST_ID_RE.match(rid):
        _invalid("requestId 不符合 ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
                 "requestId")
    op = payload.get("op")
    if op not in OPS:
        _invalid("op 不在五类操作：%s" % ", ".join(OPS), "op")
    params = payload.get("params")
    normalized = _VALIDATORS[op](params)
    return rid, op, normalized


# ============================================================
# 输出路径 / 临时目录
# ============================================================
def _check_src(src, label="字幕"):
    if not os.path.exists(src):
        raise ServiceError("not-found", "%s文件不存在：%s" % (label, src))
    if not os.path.isfile(src):
        raise ServiceError("unreadable", "%s不是普通文件：%s" % (label, src))
    if not os.access(src, os.R_OK):
        raise ServiceError("unreadable", "%s不可读：%s" % (label, src))


def _has_cue(path):
    """源文件是否至少有 1 条 cue。

    SRT / VTT 时间行含 ``-->``，沿用字节嗅探；ASS / SSA 走 ``Dialogue:`` 行、
    JSON（含 YouTube ``.live_chat.json``）整段没有箭头，必须和翻译命令同口径走
    ``ASRData.from_subtitle_file`` 解析，不能把这类合法字幕误判成「没有任何 cue」。
    """
    ext = os.path.splitext(path)[1].lower()
    if ext in (".ass", ".ssa", ".json"):
        try:
            from engine_asr_data import ASRData  # noqa: PLC0415
            data = ASRData.from_subtitle_file(path)
            return bool(getattr(data, "segments", None))
        except Exception:  # noqa: BLE001
            return False
    try:
        with open(path, "rb") as f:
            head = f.read(min(1024 * 1024, os.path.getsize(path)))
        return b"-->" in head
    except OSError:
        return False


def _ensure_parent(path):
    parent = os.path.dirname(os.path.abspath(path)) or "."
    try:
        os.makedirs(parent, exist_ok=True)
    except OSError as e:
        raise ServiceError("output-conflict", "无法创建输出目录：%s" % e)
    if not os.access(parent, os.W_OK):
        raise ServiceError("output-conflict", "输出目录不可写：%s" % parent)


def _resolve_output(path, policy):
    if policy == "overwrite":
        return path
    if policy == "fail-if-exists" and os.path.exists(path):
        raise ServiceError("output-exists", "输出文件已存在：%s" % path)
    if policy == "unique" and os.path.exists(path):
        stem, ext = os.path.splitext(path)
        for i in range(2, 10000):
            candidate = "%s(%d)%s" % (stem, i, ext)
            if not os.path.exists(candidate):
                return candidate
        raise ServiceError("output-exists", "无法为输出文件生成唯一名称：%s" % path)
    return path


def _same(a, b):
    return bool(a and b and os.path.normcase(os.path.abspath(a))
                == os.path.normcase(os.path.abspath(b)))


def _temp_dir(final_path, prefix):
    parent = os.path.dirname(os.path.abspath(final_path)) or "."
    try:
        return tempfile.mkdtemp(prefix=prefix, dir=parent)
    except OSError as e:
        raise ServiceError("output-conflict", "无法创建临时目录：%s" % e)


def _move(src, dst):
    try:
        os.replace(src, dst)
    except OSError as e:
        raise ServiceError("output-conflict", "写出最终文件失败：%s" % e)


def _valid_output(path):
    return bool(path and os.path.isfile(path)
                and os.path.getsize(path) > 0)


# ============================================================
# 机械校准
# ============================================================
def _learned_kb():
    """用户学习库绝对路径：<数据根>/subtitle_learned_kb.json（存在才返回）。

    数据根口径与引擎一致：VT_DATA_ROOT > data_dir.txt > 程序根。
    学习库必须按数据根定位，**不得跟随进程 cwd**：测试 harness 以 Python
    程序根为 cwd 启动本服务，若仍用相对路径就会读到用户真实学习库并触发
    书签写入/kb-sync。VT_DATA_ROOT 的语义是程序根（其下才是 data\\）。
    生产行为保持：默认数据根=程序根时仍加载用户库；测试用临时
    VT_DATA_ROOT 时只可能读到临时根下的库，绝不触碰真实库。
    """
    try:
        from calib_core.learn import LEARNED_KB_DEFAULT  # noqa: PLC0415
        name = os.path.basename(LEARNED_KB_DEFAULT) or "subtitle_learned_kb.json"
        root = (os.environ.get("VT_DATA_ROOT") or "").strip().strip('"')
        if root:
            root = os.path.abspath(root)
        else:
            # 本文件在 src/features/ 下，上三级即程序根。
            root = os.path.dirname(os.path.dirname(
                os.path.dirname(os.path.abspath(__file__))))
            pointer = os.path.join(root, "data_dir.txt")
            try:
                if os.path.isfile(pointer):
                    with open(pointer, encoding="utf-8-sig") as f:
                        value = f.read().strip().strip('"')
                    if value:
                        root = (value if os.path.isabs(value)
                                else os.path.join(root, value))
                        root = os.path.abspath(root)
            except OSError:
                pass
        path = os.path.join(root, name)
        return path if os.path.isfile(path) else None
    except Exception:  # noqa: BLE001
        return None


def _run_process(src, out_path, report_path, mode_key, fix_en):
    from calib_core.engine import process  # noqa: PLC0415
    return process(src, out_path, report_path, mode=mode_key,
                   fix_en=bool(fix_en), learned_kb=_learned_kb())


def _rows_payload(rows):
    out = []
    for row in rows or []:
        no, old, new, ref = 0, "", "", ""
        try:
            no = int(row[0])
            old = "" if row[1] is None else str(row[1])
            new = "" if row[2] is None else str(row[2])
            ref = "" if len(row) < 4 or row[3] is None else str(row[3])
        except (IndexError, TypeError, ValueError):
            pass
        out.append({"no": max(1, no), "old": old, "new": new, "ref": ref})
    return out


def _hits_payload(hits):
    out = {}
    for key, value in dict(hits or {}).items():
        try:
            count = int(value)
        except (TypeError, ValueError):
            count = 0
        skey = str(key)
        out[skey] = out.get(skey, 0) + max(0, count)
    return out


def _deadline_check(deadline, partial_output=False):
    if deadline is not None and time.monotonic() > deadline:
        raise ServiceError("timeout", "操作超过 timeoutMs 上限，已终止。",
                           status="timeout",
                           partial_output=bool(partial_output))


def _op_calibrate(p, emitter, _secrets, deadline):
    t0 = time.monotonic()
    src = p["src"]
    _check_src(src)
    if not _has_cue(src):
        raise ServiceError("parse-error", "字幕没有任何 cue：%s" % src)
    mode_key = p["mode_key"]
    emitter.log("开始机械校准：%s（modeInput=%s → modeKey=%s）"
                % (src, p["mode_input"], mode_key))

    if p["stats_only"]:
        try:
            rows, hits = _run_process(src, None, None, mode_key, p["fix_en"])
        except Exception as e:  # noqa: BLE001
            if isinstance(e, (UnicodeDecodeError, ValueError)):
                raise ServiceError("parse-error", "字幕解析失败：%s" % e)
            raise ServiceError("engine-error", "机械校准失败：%s" % e)
        _deadline_check(deadline)
        payload = _rows_payload(rows)
        emitter.log("statsOnly 完成：%d 条改动（未写任何文件）" % len(payload), "ok")
        return {
            "modeInput": p["mode_input"], "modeKey": mode_key,
            "statsOnly": True, "output": None, "report": None,
            "changes": len(payload), "hits": _hits_payload(hits),
            "rows": payload, "seconds": round(time.monotonic() - t0, 3),
        }

    if p["out"] is not None:
        final_out = p["out"]
    else:
        final_out = os.path.join(
            os.path.dirname(src),
            os.path.splitext(os.path.basename(src))[0] + ".calib.srt")
    if _same(final_out, src):
        raise ServiceError("output-conflict", "输出文件不能覆盖输入字幕：%s" % final_out)
    _ensure_parent(final_out)
    final_out = _resolve_output(final_out, p["output_policy"])

    if not p["report_given"]:
        final_report = os.path.splitext(final_out)[0] + ".md"
    else:
        final_report = p["report"]
    if final_report is not None:
        if _same(final_report, src) or _same(final_report, final_out):
            raise ServiceError("output-conflict", "报告路径不能覆盖输入或输出字幕：%s"
                               % final_report)
        _ensure_parent(final_report)

    tempdir = _temp_dir(final_out, ".vt_calib_")
    try:
        temp_out = os.path.join(tempdir, os.path.basename(final_out))
        temp_report = (os.path.join(tempdir, os.path.basename(final_report))
                       if final_report else None)
        rows, hits = _run_process(src, temp_out, temp_report, mode_key, p["fix_en"])
        _deadline_check(deadline, _valid_output(temp_out))
        if not _valid_output(temp_out):
            raise ServiceError("engine-error", "机械校准未产出有效字幕文件。")
        if final_report and not os.path.isfile(temp_report):
            raise ServiceError("engine-error", "机械校准未产出报告文件。",
                               partial_output=True)
        _move(temp_out, final_out)
        if final_report:
            _move(temp_report, final_report)
    except ServiceError:
        raise
    except Exception as e:  # noqa: BLE001
        partial = _valid_output(temp_out)
        if isinstance(e, (UnicodeDecodeError, ValueError)):
            raise ServiceError("parse-error", "字幕解析失败：%s" % e)
        raise ServiceError("engine-error", "机械校准失败：%s" % e,
                           partial_output=partial)
    finally:
        shutil.rmtree(tempdir, ignore_errors=True)

    payload = _rows_payload(rows)
    emitter.log("机械校准完成：%d 条改动，报告=%s"
                % (len(payload), final_report or "无"), "ok")
    return {
        "modeInput": p["mode_input"], "modeKey": mode_key, "statsOnly": False,
        "output": final_out, "report": final_report,
        "changes": len(payload), "hits": _hits_payload(hits),
        "rows": payload, "seconds": round(time.monotonic() - t0, 3),
    }


# ============================================================
# AI 复校
# ============================================================
def _ai_config_check():
    from core.shared.ai import ai_load_config  # noqa: PLC0415
    cfg = ai_load_config()
    if not bool(cfg.get("enabled", True)):
        raise ServiceError("ai-not-configured", "AI 已在设置中停用。")
    if not str(cfg.get("base_url") or "").strip():
        raise ServiceError("ai-not-configured", "AI 未配置接口地址。")
    if not str(cfg.get("model") or "").strip():
        raise ServiceError("ai-not-configured", "AI 未配置文本模型。")
    if not str(cfg.get("api_key") or "").strip():
        raise ServiceError("ai-not-configured", "AI 未配置密钥。")
    return cfg


def _mode_flag(mode_key):
    from calib_core.data.modes import _MODE_FLAGS  # noqa: PLC0415
    if mode_key in _MODE_FLAGS.values():
        return "--" + mode_key
    if mode_key == "bi":
        return "--mode bi"       # 显式锁定 bi，避免 AI 侧自动探测改模式
    return "--mode " + mode_key


def _op_calibrate_ai(p, emitter, _secrets, deadline):
    t0 = time.monotonic()
    src = p["src"]
    _check_src(src)
    _ai_config_check()
    mode_key = p["mode_key"]
    round_no = p["round"]

    if p["out"] is not None:
        final_out = p["out"]
    else:
        final_out = os.path.join(
            os.path.dirname(src),
            os.path.splitext(os.path.basename(src))[0] + ".calib.srt")
    if _same(final_out, src) and round_no == 1:
        raise ServiceError("output-conflict", "输出文件不能覆盖输入字幕：%s" % final_out)
    _ensure_parent(final_out)
    final_out = _resolve_output(final_out, p["output_policy"])

    if not p["report_given"]:
        final_report = os.path.splitext(final_out)[0] + ".md"
    else:
        final_report = p["report"]
    if final_report is not None:
        if _same(final_report, src) or _same(final_report, final_out):
            raise ServiceError("output-conflict", "报告路径不能覆盖输入或输出字幕：%s"
                               % final_report)
        _ensure_parent(final_report)

    resume_from = p["resume_from"]
    if resume_from is not None:
        _check_src(resume_from, "上一轮产物")

    tempdir = _temp_dir(final_out, ".vt_calib_ai_")
    try:
        temp_out = os.path.join(tempdir, os.path.basename(final_out))
        temp_report = (os.path.join(tempdir, os.path.basename(final_report))
                       if final_report else os.path.join(tempdir, "report.sink.md"))
        resume_arg = resume_from
        if resume_from is not None and (_same(resume_from, final_out)
                                        or _same(resume_from, src)):
            resume_arg = os.path.join(tempdir, "resume.srt")
            shutil.copyfile(resume_from, resume_arg)

        emitter.log("开始 AI 校准：%s（modeKey=%s，第 %d 轮）"
                    % (src, mode_key, round_no))
        from core.calibrate.ai import calib_ai_run  # noqa: PLC0415
        res = calib_ai_run(
            src, out=temp_out, report=temp_report, mode_flag=_mode_flag(mode_key),
            fix_en=p["fix_en"], log=emitter.log, round_no=round_no,
            workdir=tempdir, style=p["style"],
            resume_from=resume_arg, prev_changes=p["prev_changes"],
            title=p["title"], media_path=p["media_path"],
            task_instruction=p["task_instruction"])
        _deadline_check(deadline, _valid_output(temp_out))
        if not res.get("ok"):
            partial = _valid_output(temp_out) or bool(
                final_report and os.path.isfile(temp_report))
            raise ServiceError(
                "engine-error", "AI 校准失败：%s" % (res.get("error") or "未知错误"),
                partial_output=partial)
        if not _valid_output(temp_out):
            raise ServiceError("engine-error", "AI 校准未产出有效字幕文件。",
                               partial_output=os.path.isfile(temp_out))
        if final_report and not os.path.isfile(temp_report):
            raise ServiceError("engine-error", "AI 校准未产出报告文件。")
        _move(temp_out, final_out)
        if final_report:
            _move(temp_report, final_report)
    except ServiceError as e:
        # 已写出的临时产物虽会被清理，但错误信封仍要提示 partialOutput，
        # 让调用方知道不能把这次失败当成“完全没产出”。
        if not e.partial_output and (
                _valid_output(temp_out) or
                (final_report and os.path.isfile(temp_report))):
            e.partial_output = True
        raise
    except Exception as e:  # noqa: BLE001
        partial = _valid_output(temp_out) or bool(
            final_report and os.path.isfile(temp_report))
        raise ServiceError("engine-error", "AI 校准失败：%s" % e,
                           partial_output=partial)
    finally:
        shutil.rmtree(tempdir, ignore_errors=True)

    accepted = []
    for item in res.get("accepted") or []:
        try:
            accepted.append({"no": int(item[0]), "old": str(item[1] or ""),
                             "new": str(item[2] or ""),
                             "why": str(item[3] or ""),
                             "soft": bool(item[4])})
        except (IndexError, TypeError, ValueError):
            continue
    rejected_items = []
    for item in res.get("rejected_items") or []:
        try:
            rejected_items.append({"no": int(item[0]), "new": str(item[1] or ""),
                                   "reason": str(item[2] or "")})
        except (IndexError, TypeError, ValueError):
            continue
    seconds = res.get("seconds")
    if not isinstance(seconds, (int, float)) or isinstance(seconds, bool):
        seconds = time.monotonic() - t0
    resumed = res.get("resumed_from") or resume_from
    emitter.log("AI 校准完成：脚本 %s 处 + AI %s 处，拒绝 %s 处"
                % (res.get("script_changes", 0), res.get("ai_changes", 0),
                   res.get("rejected", 0)), "ok")
    return {
        "modeInput": p["mode_input"], "modeKey": mode_key,
        "output": final_out, "report": final_report, "round": round_no,
        "scriptChanges": max(0, int(res.get("script_changes") or 0)),
        "aiChanges": max(0, int(res.get("ai_changes") or 0)),
        "rejected": max(0, int(res.get("rejected") or 0)),
        "accepted": accepted, "rejectedItems": rejected_items,
        "seconds": max(0.0, round(float(seconds), 3)),
        "resumedFrom": resumed,
        "suggestRewrite": bool(res.get("suggest_rewrite", False)),
        "style": str(res.get("style")) if res.get("style") else None,
        "widthOver": max(0, int(res.get("width_over") or 0)),
    }


# ============================================================
# 翻译
# ============================================================
def _target_suffix(target):
    return {"简体中文": "zh-Hans", "繁体中文": "zh-Hant", "英语": "en",
            "日语": "ja", "韩语": "ko", "日本語": "ja"}.get(target, target)


def _op_translate(p, emitter, secrets, deadline):
    t0 = time.monotonic()
    src = p["src"]
    if p["deepl_key"]:
        emitter.add_secret(p["deepl_key"])
    _check_src(src)
    if not _has_cue(src):
        raise ServiceError("parse-error", "字幕没有任何 cue：%s" % src)

    if p["out"] is not None:
        final_out = p["out"]
    else:
        final_out = os.path.join(
            os.path.dirname(src),
            os.path.splitext(os.path.basename(src))[0]
            + "." + _target_suffix(p["target"]) + ".srt")
    if _same(final_out, src):
        raise ServiceError("output-conflict", "输出文件不能覆盖输入字幕：%s" % final_out)
    _ensure_parent(final_out)
    final_out = _resolve_output(final_out, p["output_policy"])

    tempdir = _temp_dir(final_out, ".vt_translate_")
    try:
        temp_out = os.path.join(tempdir, os.path.basename(final_out))
        from features._api.commands import translate as translate_cmd  # noqa: PLC0415
        res = translate_cmd.run({
            "file": src, "to": p["target"], "engine": p["engine"],
            "threads": p["threads"], "batch": p["batch"], "out": temp_out,
            "deepl_pro": p["deepl_pro"], "deeplx_endpoint": p["deeplx_endpoint"],
            "api_key": p["deepl_key"],
            "rpm": p["rpm"], "max_retries": p["max_retries"],
        }, emitter.log)
        if not _valid_output(temp_out):
            raise ServiceError(res.get("code") or "engine-error",
                               res.get("error") or "翻译未产出字幕文件。")
        segments = res.get("segments") or []
        total = len(segments)
        errors = sum(1 for item in segments
                     if isinstance(item, dict) and item.get("translated") is None)
        failed_chunks = int(res.get("failedChunks")
                            or res.get("n_failed_chunks") or 0)
        if total <= 0:
            raise ServiceError("parse-error", "翻译结果没有 cue。",
                               partial_output=_valid_output(temp_out))
        _move(temp_out, final_out)
        _deadline_check(deadline, os.path.isfile(final_out))
    except ServiceError:
        raise
    except Exception as e:  # noqa: BLE001
        raise ServiceError("engine-error", "翻译失败：%s" % e,
                           partial_output=_valid_output(temp_out))
    finally:
        shutil.rmtree(tempdir, ignore_errors=True)

    emitter.log("翻译完成：%d 条 cue，未译出 %d 条（%d 块失败）"
                % (total, errors, failed_chunks), "ok" if errors == 0 else "warn")
    result = {
        "output": final_out, "target": str(res.get("target") or p["target"]),
        "engine": str(res.get("engine") or p["engine"]),
        "total": total, "errors": errors, "failedChunks": failed_chunks,
        "segments": segments,
    }
    return result, ("ok" if errors == 0 else "partial")


# ============================================================
# 转录
# ============================================================
def _count_cues(path):
    try:
        from engine_asr_data import ASRData  # noqa: PLC0415
        return len(list(getattr(ASRData.from_subtitle_file(path), "segments", [])
                        or []))
    except Exception:  # noqa: BLE001
        try:
            with open(path, encoding="utf-8-sig", errors="replace") as f:
                return sum(1 for line in f if "-->" in line)
        except OSError:
            return None


def _validate_language(value):
    if not value:
        return None
    from features._api.commands.transcribe import _lang_code  # noqa: PLC0415
    if _lang_code(value) is None:
        raise ServiceError("invalid-request",
                           "无法识别的语言：%r（可用 ISO 码或引擎标签）" % value)
    return value


def _op_transcribe(p, emitter, _secrets, deadline):
    t0 = time.monotonic()
    language = _validate_language(p["language"])
    total = len(p["files"])
    jobs, failed, active = [], 0, None

    def finish_job(i, job):
        nonlocal failed
        failed += 1
        jobs.append(job)
        emitter.log("转录失败（%d/%d）：%s" % (i, total, job["error"]), "err")
        emitter.progress("转录", i, total)

    for i, item in enumerate(p["files"], 1):
        src = item["src"]
        name = os.path.basename(src) or src
        job = {"name": name, "source": src, "output": None, "count": None,
               "language": None, "durationSec": None, "error": None}
        if not os.path.isfile(src):
            job["error"] = emitter.redact("文件不存在：%s" % src)
            finish_job(i, job)
            continue

        tempdir = None
        res = None
        try:
            if item["out"] is not None:
                final_out = item["out"]
            else:
                ext = ".vtt" if p.get("format") == "vtt" else ".srt"
                final_out = os.path.join(
                    os.path.dirname(src),
                    os.path.splitext(os.path.basename(src))[0] + ext)
            if _same(final_out, src):
                raise ServiceError("output-conflict",
                                   "输出文件不能覆盖源文件：%s" % src)
            _ensure_parent(final_out)
            final_out = _resolve_output(final_out, p["output_policy"])
            tempdir = _temp_dir(final_out, ".vt_transcribe_")
            temp_out = os.path.join(tempdir, os.path.basename(final_out))
            from features._api.commands import transcribe as transcribe_cmd  # noqa: PLC0415
            run_params = {"file": src, "lang": language or "", "out": temp_out}
            if p.get("strategy"):
                run_params["strategy"] = p["strategy"]
            res = transcribe_cmd.run(run_params, emitter.log)
            if res.get("code") == "settings-not-ready":
                raise ServiceError("settings-not-ready", res.get("error") or
                                   "ASR 配置未就绪")
            if not res.get("ok"):
                raise ServiceError(res.get("code") or "engine-error",
                                   res.get("error") or "转录失败")
            if not _valid_output(temp_out):
                raise ServiceError("engine-error", "转录未产出有效字幕文件。")
            _move(temp_out, final_out)
            _deadline_check(deadline, os.path.isfile(final_out))
        except ServiceError as e:
            # 超时与整批配置未就绪必须升级为服务级失败；其余按单文件失败
            # 记入 job.error，保证一个坏文件不抹掉其它已成功的产物。
            if e.status == "timeout" or e.code == "settings-not-ready":
                raise
            job["error"] = emitter.redact(e.message)
        except Exception as e:  # noqa: BLE001
            job["error"] = emitter.redact("转录失败：%s" % e)
        finally:
            if tempdir:
                shutil.rmtree(tempdir, ignore_errors=True)

        if job["error"]:
            finish_job(i, job)
            continue

        job["output"] = final_out
        job["count"] = _count_cues(final_out)
        job["language"] = res.get("language")
        if isinstance(res.get("agent"), dict):
            agent_info = dict(res["agent"])
            # 临时目录里的字幕会搬到 final_out；agent 产物在 run 目录，路径同步写回
            job["agent"] = agent_info
        active = {"name": name, "source": src, "output": final_out}
        jobs.append(job)
        emitter.log("转录完成（%d/%d）：%s" % (i, total, final_out), "ok")
        emitter.progress("转录", i, total)

    if failed == 0 and not jobs:
        raise ServiceError("invalid-request", "files 不能为空")
    result = {"total": total, "failed": failed, "jobs": jobs, "active": active}
    return result, ("ok" if failed == 0 else "partial")


# ============================================================
# 合成
# ============================================================
def _op_compose(p, emitter, _secrets, deadline):
    from features._api.commands import compose as compose_cmd  # noqa: PLC0415
    video, sub, mode = p["video"], p["sub"], p["mode"]
    _check_src(video, "视频")
    _check_src(sub, "字幕")
    if p["audio"]:
        _check_src(p["audio"], "音轨")
    if p["out"] is not None:
        final_out = p["out"]
    else:
        from features._api.runtime import _agent_out_dir  # noqa: PLC0415
        ext = ".mkv" if mode == "mkv" else ".mp4"
        final_out = os.path.join(
            _agent_out_dir(),
            os.path.splitext(os.path.basename(video))[0] + ".composed" + ext)
    for label, path in (("原视频", video), ("字幕", sub), ("音轨", p["audio"])):
        if _same(final_out, path):
            raise ServiceError("output-conflict", "输出文件不能覆盖%s：%s"
                               % (label, final_out))
    _ensure_parent(final_out)
    final_out = _resolve_output(final_out, p["output_policy"])

    tempdir = _temp_dir(final_out, ".vt_compose_")
    temp_out = os.path.join(tempdir, os.path.basename(final_out))
    try:
        res = compose_cmd.run({"video": video, "sub": sub,
                               "audio": p["audio"] or "", "mode": mode,
                               "burn": p.get("burn"),
                               "out": temp_out}, emitter.log)
        if res.get("ok"):
            if not _valid_output(temp_out):
                raise ServiceError("engine-error", "合成未产出有效输出文件。")
            _move(temp_out, final_out)
            _deadline_check(deadline, os.path.isfile(final_out))
            container = ("mkv" if final_out.lower().endswith(".mkv")
                         else "mp4")
            mode_out = "merge" if p["audio"] else mode
            emitter.log("合成完成：%s（%s）" % (final_out, mode_out), "ok")
            return {"output": final_out, "video": video, "subtitle": sub,
                    "audio": p["audio"], "mode": mode_out,
                    "container": container}

        partial = bool(res.get("partial_output"))
        if os.path.isfile(temp_out):
            partial = True
            try:
                os.remove(temp_out)
            except OSError:
                pass
        raise ServiceError(res.get("code") or "engine-error",
                           res.get("error") or "字幕合成失败。",
                           partial_output=partial)
    except ServiceError:
        raise
    except Exception as e:  # noqa: BLE001
        partial = bool(os.path.isfile(temp_out))
        raise ServiceError("engine-error", "字幕合成失败：%s" % e,
                           partial_output=partial)
    finally:
        shutil.rmtree(tempdir, ignore_errors=True)


_OP_RUNNERS = {
    "calibrate": _op_calibrate,
    "calibrate-ai": _op_calibrate_ai,
    "translate": _op_translate,
    "transcribe": _op_transcribe,
    "compose": _op_compose,
}


# ============================================================
# 信封
# ============================================================
def _success(request_id, op, result):
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": True, "status": "ok", "error": None, "result": result}


def _partial(request_id, op, result, message):
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": False, "status": "partial",
            "error": {"code": "partial", "message": message, "detail": None,
                      "retryable": False}, "result": result}


def _failure(request_id, op, err: ServiceError, emitter=None):
    message = emitter.redact(err.message) if emitter else err.message
    detail = (emitter.redact(err.detail) if emitter and err.detail
              else err.detail)
    error = {"code": err.code, "message": str(message or err.code),
             "detail": detail, "retryable": bool(err.retryable)}
    if err.partial_output:
        error["partialOutput"] = True
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": False, "status": err.status, "error": error, "result": None}


def _dispatch(request_id, op, params, emitter, deadline):
    runner = _OP_RUNNERS[op]
    out = runner(params, emitter, None, deadline)
    if isinstance(out, tuple):
        result, status = out
        if status == "partial":
            if op == "translate":
                msg = "%d 条 cue 未译出，文件已写出（原文在上、译文在下）。" \
                      % int(result.get("errors") or 0)
            else:
                msg = "%d 个文件失败，成功产物已写出。" \
                      % int(result.get("failed") or 0)
            return _partial(request_id, op, result, msg)
        return _success(request_id, op, result)
    return _success(request_id, op, out)


# ============================================================
# stdin / stdout 主流程
# ============================================================
def _read_stdin():
    stream = getattr(sys.stdin, "buffer", sys.stdin)
    raw = stream.read()
    if isinstance(raw, str):
        raw = raw.encode("utf-8")
    if len(raw) > MAX_REQUEST_BYTES:
        raise ServiceError("invalid-request", "请求 JSON 超过 32 MiB 上限。")
    try:
        text = raw.decode("utf-8-sig") if raw else ""
    except UnicodeDecodeError as e:
        raise ServiceError("invalid-request", "stdin 不是 UTF-8 文本：%s" % e)
    if not text.strip():
        raise ServiceError("invalid-request", "stdin 为空：需要一个 UTF-8 JSON 请求。")
    try:
        payload = json.loads(text)
    except ValueError as e:
        raise ServiceError("invalid-request", "stdin 不是合法 JSON：%s" % e)
    if not isinstance(payload, dict):
        raise ServiceError("invalid-request", "stdin 顶层必须是 JSON 对象。")
    return payload


def _write_response(payload, stream):
    try:
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    except Exception as e:  # noqa: BLE001 —— 不可序列化时退回 internal
        rid = payload.get("requestId", "unknown")
        op = payload.get("op", "calibrate")
        payload = _failure(rid, op, ServiceError("internal",
                                                 "响应序列化失败：%s" % e))
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    raw = data.encode("utf-8")
    if len(raw) > MAX_RESPONSE_BYTES:
        rid = payload.get("requestId", "unknown")
        op = payload.get("op", "calibrate")
        payload = _failure(rid, op, ServiceError(
            "response-too-large", "响应超过 32 MiB 上限，未写出结果。"))
        raw = json.dumps(payload, ensure_ascii=False,
                         separators=(",", ":")).encode("utf-8")
    try:
        stream.write(raw.decode("utf-8") + "\n")
        stream.flush()
    except Exception:  # noqa: BLE001 —— stdout 断了只能放弃
        pass
    return payload


def main(argv=None):
    """执行一次服务请求；返回进程退出码（0=ok，1=partial/failed）。"""
    out_stream = sys.stdout
    err_stream = sys.stderr
    original_stdin = sys.stdin
    cap_out = _StdoutCapture()
    cap_err = _StdoutCapture()
    sys.stdout = cap_out
    sys.stderr = cap_err
    response = None
    request_id, op = "unknown", "calibrate"
    emitter = None
    heartbeat = None
    try:
        payload = _read_stdin()
        request_id, op = _peek_request(payload)
        emitter = _Emitter(request_id, op, stream=err_stream)
        cap_out.attach(lambda line: emitter.log(line, "dim"))
        cap_err.attach(lambda line: emitter.log(line, "dim"))
        try:
            rid, real_op, params = validate_request(payload)
        except ServiceError:
            raise
        request_id, op = rid, real_op
        if emitter.request_id != request_id or emitter.scope != op:
            emitter = _Emitter(request_id, op, stream=err_stream)
            cap_out.attach(lambda line: emitter.log(line, "dim"))
            cap_err.attach(lambda line: emitter.log(line, "dim"))
        timeout_ms = int(params.get("timeout_ms") or 0)
        deadline = (time.monotonic() + timeout_ms / 1000.0) if timeout_ms else None
        heartbeat = _Heartbeat(emitter)
        heartbeat.start()
        response = _dispatch(request_id, op, params, emitter, deadline)
    except ServiceError as e:
        if emitter is None:
            emitter = _Emitter(request_id, op, stream=err_stream)
            cap_out.attach(lambda line: emitter.log(line, "dim"))
            cap_err.attach(lambda line: emitter.log(line, "dim"))
        emitter.log(e.message, "err" if e.status != "timeout" else "warn")
        response = _failure(request_id, op, e, emitter)
    except KeyboardInterrupt:
        if emitter is None:
            emitter = _Emitter(request_id, op, stream=err_stream)
        e = ServiceError("canceled", "操作已取消。", status="canceled")
        response = _failure(request_id, op, e, emitter)
    except BaseException as e:  # noqa: BLE001 —— 绝不让 stdout 空着退出
        if emitter is None:
            emitter = _Emitter(request_id, op, stream=err_stream)
            cap_out.attach(lambda line: emitter.log(line, "dim"))
            cap_err.attach(lambda line: emitter.log(line, "dim"))
        err = ServiceError("internal", "服务内部异常：%s" % e)
        emitter.log(err.message, "err")
        response = _failure(request_id, op, err, emitter)
    finally:
        if heartbeat is not None:
            heartbeat.stop()
        try:
            cap_out.flush()
            cap_err.flush()
        except Exception:  # noqa: BLE001
            pass
        sys.stdout = out_stream
        sys.stderr = err_stream
        sys.stdin = original_stdin
        if response is None:
            response = _failure(request_id, op,
                                ServiceError("internal", "服务未产生响应。"))
        response = _write_response(response, out_stream)
    return 0 if response.get("ok") else 1


__all__ = [
    "SERVICE_VERSION",
    "ServiceError",
    "validate_request",
    "main",
]
