# -*- coding: utf-8 -*-
"""service-kit —— 一次一进程服务壳的共享骨架（Round7/I5 P1）。

从 ``features/_media_service.py`` **提取副本**（引擎零改动红线下的服务壳复用），
供 ``_editor_service``（Round6 ADR-0003 字幕编辑服务）使用。副本来源行号：

===========================  =====================================
内容                          _media_service.py 行号
===========================  =====================================
ServiceError                 L64-87
_StdoutCapture               L92-133
_Emitter                     L139-225
_Heartbeat                   L228-251
_invalid/_obj/_reject_*/…    L257-337（_read_int_null/_read_url 未带入）
_peek_request                L358-369（参数化：ServiceSpec）
validate_request             L506-519（参数化：ServiceSpec）
_sanitize_urls / _brief      L546-571
_deadline_check              L583-586
_success / _failure          L1313-1341（_partial 未带入：编辑 op 无 partial）
_read_stdin                  L1356-1375
_write_response              L1378-1400
main                         L1403-1474（骨架参数化：ServiceSpec）
===========================  =====================================

与源文件的**全部差异**（均为 ADR 指定或参数化所需，逐字部分保持一致）：

1. ``ServiceError.RETRYABLE`` 可配：类属性缺省 ``{"timeout"}``，宿主服务
   按自身契约覆盖（编辑服务 = timeout/save-failed/waveform-failed）。
2. ``_Emitter`` scope **参数化**：源文件接受 scope 形参却硬编码
   ``self.scope = "download"``；本副本按传入值生效（编辑服务 scope="edit"）。
3. ``ServiceSpec``：op 集 / 校验器 / 执行器 / 心跳节奏 / 固定超时全部由宿主
   注入（源文件用模块级常量）；编辑契约 params 不携带 timeoutMs（ADR D12），
   超时由 ``ServiceSpec.timeouts`` 按 op 给出（秒；0 = 无 deadline）。
4. ``_partial`` 信封未提取：编辑 op 无 partial（变换要么全成要么报错回滚）。
5. 心跳线程名 ``svc-heartbeat``（源为 ``media-heartbeat``）。
6. 心跳间隔缺省 15s（源 15/10 双档 → spec.heartbeat_seconds + op_heartbeats）。
7. 无 ``canceled`` 状态：编辑契约 status 仅 failed|timeout（ADR-0003 §4），
   ``ServiceError`` 的 status 白名单与 ``KeyboardInterrupt`` 兜底相应收窄
   （源文件 canceled → 本副本 internal「操作被中断。」）。
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
from datetime import datetime

MAX_RESPONSE_BYTES = 32 * 1024 * 1024
MAX_REQUEST_BYTES = 32 * 1024 * 1024

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_URL_RE = re.compile(r"https?://[^\s\"'<>\\]+", re.IGNORECASE)


class ServiceError(Exception):
    """可预期的服务错误：code 进契约，message/detail 已脱敏。

    ``RETRYABLE`` 是类属性，宿主服务可整体覆盖（编辑服务在导入期设置为
    ``{"timeout", "save-failed", "waveform-failed"}``，对应契约 examples 的
    retryable 口径）；单个错误仍可用 ``retryable=`` 显式覆盖。
    """

    RETRYABLE = {"timeout"}

    def __init__(self, code: str, message: str, detail=None, *,
                 status: str = "failed", partial_output: bool = False,
                 retryable=None):
        self.code = code
        self.message = str(message or code)
        self.detail = None if detail is None else str(detail)
        if status not in ("failed", "timeout"):
            status = "timeout" if self.code == "timeout" else "failed"
        self.status = status
        self.partial_output = bool(partial_output)
        self.retryable = (self.code in self.RETRYABLE) if retryable is None \
            else bool(retryable)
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
# 事件/日志（scope 由宿主注入，编辑服务恒为 "edit"，ADR-0003 D11）
# ============================================================
class _Emitter:
    """stderr NDJSON 事件器；seq 全局递增，message 一律脱敏。"""

    def __init__(self, request_id: str, scope: str, stream=None,
                 extra_secrets=()):
        self.request_id = request_id
        self.scope = scope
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
        # 契约口径：stderr 日志禁止完整 URL 查询串（R5 F3）。
        text = _sanitize_urls(text)
        if not str(text).strip():
            text = "（日志已省略）"
        event = {
            "type": "log",
            "requestId": self.request_id,
            "seq": self._next(),
            "ts": self._ts(),
            "level": level if level in ("dim", "info", "ok", "warn", "err") else "info",
            "scope": self.scope,
            "message": str(text)[:4000],
        }
        self._write(event)

    def progress(self, label, current, total, *, speed=None, eta=None, stage=None):
        current = max(0, int(current))
        total = max(1, int(total))
        pct = max(0, min(100, int(round(current * 100.0 / total))))
        event = {
            "type": "progress",
            "requestId": self.request_id,
            "seq": self._next(),
            "ts": self._ts(),
            "scope": self.scope,
            "label": str(label or "进度")[:200],
            "current": current,
            "total": total,
            "pct": pct,
        }
        # 可选遥测字段：旧消费方可忽略；解析不到就不写，不臆造。
        if speed is not None:
            try:
                value = float(speed)
            except (TypeError, ValueError):
                value = -1.0
            if value >= 0 and value == value:
                event["speed"] = round(value, 1)
        if eta is not None:
            try:
                eta_value = int(round(float(eta)))
            except (TypeError, ValueError):
                eta_value = -1
            if eta_value >= 0:
                event["eta"] = eta_value
        if stage:
            event["stage"] = str(stage)[:40]
        self._write(event)


class _Heartbeat:
    """独立心跳线程：interval 秒一条 dim log（不伪造 pct）。"""

    def __init__(self, emitter: _Emitter, interval: float = 15.0):
        self.emitter = emitter
        self.interval = max(0.05, float(interval))
        self._stop = threading.Event()
        self._thread = None
        self._started = time.monotonic()

    def start(self):
        self._thread = threading.Thread(target=self._loop, daemon=True,
                                        name="svc-heartbeat")
        self._thread.start()

    def _loop(self):
        while not self._stop.wait(self.interval):
            alive = int(time.monotonic() - self._started)
            self.emitter.log("[心跳] 处理中（已运行 %ds）" % alive, "dim")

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


def _read_request_id(obj, key):
    val = _read_str(obj, key, None)
    if not REQUEST_ID_RE.match(val or ""):
        _invalid("不符合 ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", key)
    return val


def _peek_request(payload, spec):
    """在完整校验前先取 requestId/op，用于错误信封与日志作用域。"""
    request_id = "unknown"
    op = spec.default_op
    if isinstance(payload, dict):
        rid = payload.get("requestId")
        if isinstance(rid, str) and REQUEST_ID_RE.match(rid):
            request_id = rid
        raw_op = payload.get("op")
        if isinstance(raw_op, str) and raw_op in spec.ops:
            op = raw_op
    return request_id, op


def validate_request(payload, spec):
    payload = _obj(payload, "request")
    _reject_unknown(payload, ("version", "requestId", "op", "params"))
    if payload.get("version") != spec.version:
        _invalid("version 必须为 %s" % spec.version, "version")
    rid = payload.get("requestId")
    if not isinstance(rid, str) or not REQUEST_ID_RE.match(rid):
        _invalid("requestId 不符合 ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$",
                 "requestId")
    op = payload.get("op")
    if op not in spec.ops:
        _invalid("op 必须是以下之一：%s" % ", ".join(spec.ops), "op")
    params = spec.validators[op](payload.get("params"))
    return rid, op, params


# ============================================================
# 小工具
# ============================================================
def _sanitize_urls(text):
    """URL 脱敏（R5 F3 口径）：error.detail / log message 中的 http(s) URL 去掉
    query 与 fragment，只保留 scheme+host+path；密钥脱敏仍由 emitter.redact 负责。"""
    s = str(text or "")
    if "?" not in s and "#" not in s:
        return s

    def _strip(match):
        url = match.group(0)
        cut = len(url)
        for sep in ("?", "#"):
            idx = url.find(sep)
            if idx != -1 and idx < cut:
                cut = idx
        return url[:cut]

    return _URL_RE.sub(_strip, s)


def _brief(text, limit=200):
    """取多行错误的最后一行做 detail（避免整段刷屏）；URL 去掉 query/fragment。"""
    lines = [ln.strip() for ln in str(text or "").splitlines() if ln.strip()]
    return _sanitize_urls(lines[-1] if lines else str(text or ""))[:limit]


def _deadline_check(deadline, partial_output=False):
    if deadline is not None and time.monotonic() > deadline:
        raise ServiceError("timeout", "操作超过 timeoutMs 上限，已终止。",
                           status="timeout", partial_output=bool(partial_output))


# ============================================================
# 信封
# ============================================================
def _success(request_id, op, result):
    return {"version": "1.0.0", "requestId": request_id, "op": op,
            "ok": True, "status": "ok", "error": None, "result": result}


def _failure(request_id, op, err: ServiceError, emitter=None):
    message = emitter.redact(err.message) if emitter else err.message
    detail = (emitter.redact(err.detail) if emitter and err.detail
              else err.detail)
    # 契约口径：信封 message / detail 禁含完整 URL 查询串（密钥已由 redact 处理）。
    message = _sanitize_urls(message)
    detail = _sanitize_urls(detail) if detail else detail
    error = {"code": err.code, "message": str(message or err.code),
             "detail": detail, "retryable": bool(err.retryable)}
    if err.partial_output:
        error["partialOutput"] = True
    return {"version": "1.0.0", "requestId": request_id, "op": op,
            "ok": False, "status": err.status, "error": error, "result": None}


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
        op = payload.get("op", "unknown")
        payload = _failure(rid, op, ServiceError("internal",
                                                 "响应序列化失败：%s" % e))
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    raw = data.encode("utf-8")
    if len(raw) > MAX_RESPONSE_BYTES:
        rid = payload.get("requestId", "unknown")
        op = payload.get("op", "unknown")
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


class ServiceSpec:
    """服务装配参数：一次一进程骨架的宿主注入点。

    * ``ops`` / ``default_op``：op 集合与 ``_peek_request`` 兜底 op。
    * ``validators``：op -> params 规范化函数（抛 ServiceError 即进错误信封）。
    * ``runners``：op -> 执行函数 ``(params, emitter, deadline) -> result``。
    * ``timeouts``：op -> 固定超时**秒**（编辑契约 params 不携带 timeoutMs，
      ADR-0003 D12；0 或缺省 = 无 deadline）。
    * ``heartbeat_seconds`` / ``op_heartbeats``：心跳节奏（编辑恒 15s）。
    """

    def __init__(self, *, version, scope, ops, default_op, validators, runners,
                 heartbeat_seconds, op_heartbeats=None, timeouts=None):
        self.version = version
        self.scope = scope
        self.ops = tuple(ops)
        self.default_op = default_op
        self.validators = dict(validators)
        self.runners = dict(runners)
        self.heartbeat_seconds = float(heartbeat_seconds)
        self.op_heartbeats = dict(op_heartbeats or {})
        self.timeouts = dict(timeouts or {})


def _dispatch(request_id, op, params, emitter, deadline, spec):
    runner = spec.runners[op]
    return _success(request_id, op, runner(params, emitter, deadline))


def main(spec, argv=None):
    """执行一次服务请求；返回进程退出码（0=ok，1=failed/timeout）。"""
    out_stream = sys.stdout
    err_stream = sys.stderr
    original_stdin = sys.stdin
    cap_out = _StdoutCapture()
    cap_err = _StdoutCapture()
    sys.stdout = cap_out
    sys.stderr = cap_err
    response = None
    request_id, op = "unknown", spec.default_op
    emitter = None
    heartbeat = None
    try:
        payload = _read_stdin()
        request_id, op = _peek_request(payload, spec)
        emitter = _Emitter(request_id, spec.scope, stream=err_stream)
        cap_out.attach(lambda line: emitter.log(line, "dim"))
        cap_err.attach(lambda line: emitter.log(line, "dim"))
        try:
            rid, real_op, params = validate_request(payload, spec)
        except ServiceError:
            raise
        request_id, op = rid, real_op
        if emitter.request_id != request_id:
            emitter = _Emitter(request_id, spec.scope, stream=err_stream)
            cap_out.attach(lambda line: emitter.log(line, "dim"))
            cap_err.attach(lambda line: emitter.log(line, "dim"))
        timeout_s = float(spec.timeouts.get(op) or 0)
        deadline = (time.monotonic() + timeout_s) if timeout_s > 0 else None
        heartbeat = _Heartbeat(
            emitter,
            spec.op_heartbeats.get(op, spec.heartbeat_seconds))
        heartbeat.start()
        response = _dispatch(request_id, op, params, emitter, deadline, spec)
    except ServiceError as e:
        if emitter is None:
            emitter = _Emitter(request_id, spec.scope, stream=err_stream)
            cap_out.attach(lambda line: emitter.log(line, "dim"))
            cap_err.attach(lambda line: emitter.log(line, "dim"))
        emitter.log(e.message, "err" if e.status != "timeout" else "warn")
        response = _failure(request_id, op, e, emitter)
    except KeyboardInterrupt:
        if emitter is None:
            emitter = _Emitter(request_id, spec.scope, stream=err_stream)
        e = ServiceError("internal", "操作被中断。")
        response = _failure(request_id, op, e, emitter)
    except BaseException as e:  # noqa: BLE001 —— 绝不让 stdout 空着退出
        if emitter is None:
            emitter = _Emitter(request_id, spec.scope, stream=err_stream)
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
    "ServiceError",
    "ServiceSpec",
    "validate_request",
    "main",
]
