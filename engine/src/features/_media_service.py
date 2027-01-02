# -*- coding: utf-8 -*-
"""media-service —— 无 Qt 媒体服务（Round5 契约 / 五类操作）。

协议（contracts/media-service.schema.json，ADR-0002 §4）
--------------------------------------------------------
* **stdin** 读一个 UTF-8 JSON 请求；进程只处理一次，处理后退出。
* **stdout** 恰好一个响应 JSON（ok / partial / failed / timeout / canceled）。
* **stderr** 全部为 NDJSON：``log`` / ``progress`` 事件，scope 恒为 "download"。
* 任何引擎导入 banner / ``print`` 都在导入前被 :class:`_StdoutCapture` 接管，
  转成 stderr 的 ``log`` 事件，绝不允许污染 stdout。

设计边界（ADR-0002 §2/§5，引擎零改动）
--------------------------------------
* 不新写第二套媒体引擎：
  - ``download-probe`` → ``core.download.ytdlp_util.fetch_info_json + parse_qualities``
  - ``download-run``   → ``core.download.job.run_download_job``（自组装
    DownloadJob + JobHooks，固定 job 路径，不吃 VT_DL_ORCH 开关）
  - ``merge-run``      → ``core.download.media.merge_pair``（auto=scan_media+
    smart_pair，manual=probe_audio_codec 实测 + 首败 H.264 重编码重试一次）
  - ``split-run``      → ``features.split.video_split.probe_media/plan_split/
    split_video``（与 GUI/CLI 同源）
* 取消不是 daemon：``download-run`` 在 ``<数据根>/data/media_jobs/
  <sha256(jobId)[:24]>/`` 写 job.json（state=running，每 5s 刷 updatedAt），
  守护线程每 500ms 轮询 cancel.request → 触发 cancel Event（引擎内部杀
  进程树并按 ``_cleanup_cancelled`` 清理临时文件）；``download-cancel`` 只
  写取消请求并等待终态，幂等、不删成品。
* 学习库零接触：本服务不读写 subtitle_learned_kb.json。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import threading
import time
from datetime import datetime

SERVICE_VERSION = "1.0.0"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024
MAX_REQUEST_BYTES = 32 * 1024 * 1024
HEARTBEAT_SECONDS = 15          # download-run / merge-run / split-run
PROBE_HEARTBEAT_SECONDS = 10    # download-probe（ADR §4.6）
JOB_UPDATE_SECONDS = 5          # job.json updatedAt 刷新周期
CANCEL_POLL_SECONDS = 0.5       # cancel.request 轮询周期

OPS = ("download-probe", "download-run", "download-cancel",
       "download-pause", "download-resume",
       "merge-run", "split-run")
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
URL_RE = re.compile(r"^https?://", re.I)

TERMINAL_JOB_STATES = ("completed", "failed", "cancelled")
ASS_MODES = ("burn", "mkv", "ignore")
AUDIO_TYPES = ("auto", "m4a", "weba")
SPLIT_MODES = ("copy", "auto", "encode")
SPLIT_VERIFIES = ("quick", "full")
_LOG_LEVELS = ("dim", "info", "ok", "warn", "err")
_IGNORED_SUB_EXTS = ("vtt", "sub", "smi", "lrc")
_VIDEO_EXTS = (".mp4", ".mkv", ".webm")


class ServiceError(Exception):
    """可预期的服务错误：code 进契约，message/detail 已脱敏。

    默认可重试集合按 ADR §4.4：timeout / probe-failed / download-failed
    （download-failed 视原因，调用方可显式覆盖 retryable）。
    """

    RETRYABLE = {"timeout", "probe-failed", "download-failed"}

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
# 事件/日志（scope 恒为 "download"，ADR D11）
# ============================================================
class _Emitter:
    """stderr NDJSON 事件器；seq 全局递增，message 一律脱敏。"""

    def __init__(self, request_id: str, scope: str = "download", stream=None,
                 extra_secrets=()):
        self.request_id = request_id
        self.scope = "download"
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
        # ADR §4.4：stderr 日志同样禁止完整 URL 查询串（引擎下载/探测行会带 URL）。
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
        # 可选遥测：旧消费方可忽略；解析不到不写，不臆造。
        if speed is not None:
            try:
                speed_value = float(speed)
            except (TypeError, ValueError):
                speed_value = -1.0
            if speed_value >= 0 and speed_value == speed_value:
                event["speed"] = round(speed_value, 1)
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

    def __init__(self, emitter: _Emitter, interval: float = HEARTBEAT_SECONDS):
        self.emitter = emitter
        self.interval = max(0.05, float(interval))
        self._stop = threading.Event()
        self._thread = None
        self._started = time.monotonic()

    def start(self):
        self._thread = threading.Thread(target=self._loop, daemon=True,
                                        name="media-heartbeat")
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


def _read_int_null(obj, key, minimum=None, maximum=None):
    """可空整数：缺省 → None；null → None；整数 → 校验范围。"""
    if key not in obj:
        return None
    val = obj[key]
    if val is None:
        return None
    if isinstance(val, bool) or not isinstance(val, int):
        _invalid("必须是整数或 null", key)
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


def _read_url(obj, key):
    val = _read_str(obj, key, None)
    if not URL_RE.match(val or ""):
        _invalid("必须是 http(s) URL", key)
    return val


def _read_request_id(obj, key):
    val = _read_str(obj, key, None)
    if not REQUEST_ID_RE.match(val or ""):
        _invalid("不符合 ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", key)
    return val


def _read_timeout(obj, default=0):
    return _read_int(obj, "timeoutMs", default, minimum=0, maximum=86400000)


def _peek_request(payload):
    """在完整校验前先取 requestId/op，用于错误信封与日志作用域。"""
    request_id = "unknown"
    op = "download-probe"
    if isinstance(payload, dict):
        rid = payload.get("requestId")
        if isinstance(rid, str) and REQUEST_ID_RE.match(rid):
            request_id = rid
        raw_op = payload.get("op")
        if isinstance(raw_op, str) and raw_op in OPS:
            op = raw_op
    return request_id, op


def _validate_probe(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("url", "timeoutMs"))
    return {
        "url": _read_url(part, "url"),
        "timeout_ms": _read_timeout(part, 120000),
    }


def _original_sub_lang(meta) -> str:
    """单值原语言字幕策略；实现已移入 core/download/subtitles（单源）。"""
    from core.download.subtitles import original_sub_lang  # noqa: PLC0415
    return original_sub_lang(meta)


def _validate_download_run(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("jobId", "url", "formatId", "height", "dir",
                           "withSubs", "withDanmaku", "timeoutMs"))
    return {
        "job_id": _read_request_id(part, "jobId"),
        "url": _read_url(part, "url"),
        "format_id": _read_str(part, "formatId", None, nullable=True),
        "height": _read_int_null(part, "height", minimum=360, maximum=4320),
        "dir": _read_path(part, "dir"),
        "with_subs": _read_bool(part, "withSubs", False),
        "with_danmaku": _read_bool(part, "withDanmaku", False),
        "timeout_ms": _read_timeout(part, 0),
    }


def _validate_cancel(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("jobId", "waitMs", "timeoutMs"))
    return {
        "job_id": _read_request_id(part, "jobId"),
        "wait_ms": _read_int(part, "waitMs", 5000, minimum=0, maximum=30000),
        "timeout_ms": _read_timeout(part, 30000),
    }


def _validate_download_control(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("jobId", "waitMs", "timeoutMs"))
    return {
        "job_id": _read_request_id(part, "jobId"),
        "wait_ms": _read_int(part, "waitMs", 10000, minimum=0, maximum=30000),
        "timeout_ms": _read_timeout(part, 30000),
    }


def _validate_merge_pair(item, idx):
    item = _obj(item, "pairs[%d]" % idx)
    _reject_unknown(item, ("video", "audio", "subtitle", "subtitleType",
                           "audioType"))
    video = _read_path(item, "video", required=True, nullable=False)
    audio = _read_path(item, "audio", required=True, nullable=False)
    sub = _read_path(item, "subtitle")
    sub_type = item.get("subtitleType") if "subtitleType" in item else None
    if sub_type is not None and sub_type not in ("srt", "ass"):
        _invalid("subtitleType 只能是 srt/ass", "pairs[%d].subtitleType" % idx)
    if sub is None and sub_type is not None:
        _invalid("subtitle 为 null 时 subtitleType 必须为 null",
                 "pairs[%d].subtitleType" % idx)
    if sub is not None and sub_type is None:
        _invalid("subtitle 非空时 subtitleType 必填（srt/ass）",
                 "pairs[%d].subtitleType" % idx)
    audio_type = _read_str(item, "audioType", "auto")
    if audio_type not in AUDIO_TYPES:
        _invalid("audioType 只能是 auto/m4a/weba", "pairs[%d].audioType" % idx)
    return {"video": video, "audio": audio, "subtitle": sub,
            "subtitle_type": sub_type, "audio_type": audio_type}


def _validate_merge(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("mode", "inputDir", "pairs", "selection", "outDir",
                           "assMode", "force", "timeoutMs"))
    mode = _read_str(part, "mode", None)
    if mode not in ("auto", "manual"):
        _invalid("mode 只能是 auto/manual", "mode")
    input_dir = _read_path(part, "inputDir")
    pairs_raw = part.get("pairs", [])
    if not isinstance(pairs_raw, list):
        _invalid("必须是数组", "pairs")
    pairs = [_validate_merge_pair(x, i) for i, x in enumerate(pairs_raw)]
    selection_raw = part.get("selection", [])
    if not isinstance(selection_raw, list):
        _invalid("必须是数组", "selection")
    selection = []
    for i, s in enumerate(selection_raw):
        if not isinstance(s, str) or not s.strip() or not os.path.isabs(s.strip()):
            _invalid("必须是绝对路径", "selection[%d]" % i)
        selection.append(os.path.abspath(s.strip()))
    out_dir = _read_path(part, "outDir")
    ass_mode = _read_str(part, "assMode", "burn")
    if ass_mode not in ASS_MODES:
        _invalid("assMode 只能是 burn/mkv/ignore", "assMode")
    force = _read_bool(part, "force", False)
    if mode == "auto":
        if input_dir is None:
            _invalid("mode=auto 时 inputDir 必填", "inputDir")
        if pairs:
            _invalid("mode=auto 时 pairs 必须为空（配对由服务扫描）", "pairs")
    else:
        if input_dir is not None:
            _invalid("mode=manual 时 inputDir 必须为 null", "inputDir")
        if not pairs:
            _invalid("mode=manual 时 pairs 至少 1 项", "pairs")
        if selection:
            _invalid("mode=manual 时 selection 必须为空", "selection")
        if force:
            _invalid("mode=manual 时 force 必须为 false", "force")
    return {
        "mode": mode, "input_dir": input_dir, "pairs": pairs,
        "selection": selection, "out_dir": out_dir, "ass_mode": ass_mode,
        "force": force, "timeout_ms": _read_timeout(part, 0),
    }


def _validate_split(part):
    part = _obj(part, "params")
    _reject_unknown(part, ("file", "points", "durations", "mode", "verify",
                           "out", "withCompanions", "timeoutMs", "jobId"))
    file_path = _read_path(part, "file", required=True, nullable=False)
    points = _read_str(part, "points", None, nullable=True)
    durations = _read_str(part, "durations", None, nullable=True)
    if bool(points) == bool(durations):
        _invalid("points 与 durations 必须二选一（恰好一个非空）", "points")
    mode = _read_str(part, "mode", "auto")
    if mode not in SPLIT_MODES:
        _invalid("mode 只能是 copy/auto/encode", "mode")
    verify = _read_str(part, "verify", "quick")
    if verify not in SPLIT_VERIFIES:
        _invalid("verify 只能是 quick/full", "verify")
    job_id = _read_str(part, "jobId", None, nullable=True)
    if job_id is not None and len(job_id) > 128:
        _invalid("jobId 过长（上限 128 字符）", "jobId")
    return {
        "file": file_path, "points": points, "durations": durations,
        "mode": mode, "verify": verify, "out": _read_path(part, "out"),
        "with_companions": _read_bool(part, "withCompanions", True),
        "timeout_ms": _read_timeout(part, 0), "job_id": job_id or None,
    }


_VALIDATORS = {
    "download-probe": _validate_probe,
    "download-run": _validate_download_run,
    "download-cancel": _validate_cancel,
    "download-pause": _validate_download_control,
    "download-resume": _validate_download_control,
    "merge-run": _validate_merge,
    "split-run": _validate_split,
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
    params = _VALIDATORS[op](payload.get("params"))
    return rid, op, params


# ============================================================
# 小工具
# ============================================================
def _resolve_data_root():
    from features._api.runtime import _data_root  # noqa: PLC0415
    return _data_root()


def _now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _to_float(value):
    try:
        if value is None:
            return None
        num = float(value)
        if num != num or num < 0:  # NaN / 负数不进契约
            return None
        return round(num, 3)
    except (TypeError, ValueError):
        return None


_URL_RE = re.compile(r"https?://[^\s\"'<>\\]+", re.IGNORECASE)


def _sanitize_urls(text):
    """URL 脱敏（ADR §4.4）：error.detail / log message 中的 http(s) URL 去掉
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


def _dir_nonempty(path):
    if not path or not os.path.isdir(path):
        return False
    try:
        return bool(os.listdir(path))
    except OSError:
        return False


def _deadline_check(deadline, partial_output=False):
    if deadline is not None and time.monotonic() > deadline:
        raise ServiceError("timeout", "操作超过 timeoutMs 上限，已终止。",
                           status="timeout", partial_output=bool(partial_output))


def _media_jobs_root():
    return os.path.join(_resolve_data_root(), "data", "media_jobs")


def _job_dir(job_id):
    digest = hashlib.sha256(str(job_id).encode("utf-8")).hexdigest()[:24]
    return os.path.join(_media_jobs_root(), digest)


def _write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    try:
        os.replace(tmp, path)
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass


def _touch_job_json(job_dir, updates):
    """读-改-写 job.json：只覆盖 updates 里的键（state 由终态写保护）。"""
    path = os.path.join(job_dir, "job.json")
    data = {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            data = {}
    except Exception:  # noqa: BLE001
        data = {}
    data.update(updates)
    data["updatedAt"] = _now_iso()
    try:
        _write_json(path, data)
    except OSError:
        pass


def _read_job_state(job_dir):
    try:
        with open(os.path.join(job_dir, "job.json"), encoding="utf-8") as f:
            data = json.load(f)
        return str(data.get("state") or "")
    except Exception:  # noqa: BLE001
        return ""


# ============================================================
# 僵尸任务对账
# ============================================================
#: 进程已退出但 job.json 仍停在 running 时改写的状态。
ORPHANED_JOB_STATE = "orphaned"
#: updatedAt 超过该秒数未刷新即视为心跳停止（心跳周期 5s，留 36 倍余量）。
JOB_STALE_SECONDS = 180


def _pid_alive(pid):
    """判断 PID 是否仍存活。

    Windows 上不能用 ``os.kill(pid, 0)``：Python 在 Windows 把任何非
    CTRL_C_EVENT/CTRL_BREAK_EVENT 的信号都走 TerminateProcess，对存活的
    下载进程等于直接发终止请求。必须走 OpenProcess + GetExitCodeProcess。
    """
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes  # noqa: PLC0415
        from ctypes import wintypes  # noqa: PLC0415

        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            handle = kernel32.OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION, False, wintypes.DWORD(pid))
        except Exception:  # noqa: BLE001 —— 拿不到内核 API 时按存活处理，绝不误改
            return True
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return code.value == STILL_ACTIVE
        finally:
            try:
                kernel32.CloseHandle(handle)
            except Exception:  # noqa: BLE001
                pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True          # 存在但无权限查询
    except OSError:
        return False
    return True


def _job_age_seconds(updated_at):
    """updatedAt 距现在的秒数；解析失败返回 None（不据此判死）。"""
    try:
        dt = datetime.fromisoformat(str(updated_at))
    except (TypeError, ValueError):
        return None
    if dt.tzinfo is None:
        dt = dt.astimezone()
    return max(0.0, (datetime.now().astimezone() - dt).total_seconds())


def _reconcile_stale_jobs():
    """把「state=running 但写它的进程已退出」的 job.json 改写成 orphaned。

    进程被强杀（任务管理器结束、控制台 Ctrl+C、崩溃）时没有机会回写终态，
    job.json 会永久停在 running，界面据此显示「下载中」而实际早已停止。
    判定用两条独立证据，任一成立即回收：

    1. 记录的 pid 已不存在（主判据）；
    2. updatedAt 超过 JOB_STALE_SECONDS 未刷新（兜底 PID 复用导致主判据失效）。

    只改状态并补 endedAt，不动任何产物文件；单个任务失败不影响其余任务。
    """
    root = _media_jobs_root()
    try:
        names = os.listdir(root)
    except OSError:
        return 0
    fixed = 0
    for name in names:
        path = os.path.join(root, name, "job.json")
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except Exception:  # noqa: BLE001 —— 缺失 / 半文件一律跳过
            continue
        if not isinstance(data, dict):
            continue
        if str(data.get("state") or "") != "running":
            continue
        reason = ""
        if not _pid_alive(data.get("pid")):
            reason = "pid-gone"
        else:
            age = _job_age_seconds(data.get("updatedAt"))
            if age is not None and age > JOB_STALE_SECONDS:
                reason = "heartbeat-stale"
        if not reason:
            continue
        data["state"] = ORPHANED_JOB_STATE
        data["endedAt"] = _now_iso()
        data["orphanReason"] = reason
        try:
            _write_json(path, data)
            fixed += 1
        except OSError:
            pass
    return fixed


def _format_option(raw):
    def _int(v):
        try:
            return None if v is None else int(v)
        except (TypeError, ValueError):
            return None

    def _num(v):
        try:
            return None if v is None else float(v)
        except (TypeError, ValueError):
            return None

    def _str(v):
        return str(v) if v not in (None, "") else None

    return {
        "formatId": str(raw.get("format_id") or ""),
        "height": int(raw.get("height") or 0),
        "fps": _num(raw.get("fps")),
        "filesize": _int(raw.get("filesize")),
        "filesizeApprox": _int(raw.get("filesize_approx")),
        "ext": _str(raw.get("ext")),
        "vcodec": _str(raw.get("vcodec")),
        "acodec": _str(raw.get("acodec")),
    }


# ============================================================
# download-probe
# ============================================================
def _op_download_probe(p, emitter, deadline):
    from core.download.deps import ensure_ytdlp  # noqa: PLC0415
    from core.download import probe_cache  # noqa: PLC0415
    from core.download.ytdlp_util import (  # noqa: PLC0415
        fetch_info_json, parse_qualities)

    try:
        ytdlp = ensure_ytdlp()
    except Exception as e:  # noqa: BLE001
        raise ServiceError("engine-unavailable", "下载器不可用：%s" % _brief(str(e)))

    cancel_event = threading.Event()

    def _watch():
        if deadline is None:
            return
        while not cancel_event.is_set():
            if time.monotonic() > deadline:
                cancel_event.set()
                return
            time.sleep(0.25)

    watchdog = threading.Thread(target=_watch, daemon=True,
                                name="probe-watchdog")
    watchdog.start()
    emitter.log("开始画质探测", "dim")
    try:
        raw = fetch_info_json(ytdlp, p["url"], log=emitter.log,
                              cancel=cancel_event)
    except Exception as e:  # noqa: BLE001
        raise ServiceError("probe-failed", "画质探测失败：%s" % _brief(str(e)),
                           retryable=True)
    if not raw:
        if cancel_event.is_set():
            raise ServiceError("timeout", "画质探测超过 timeoutMs 上限，已终止。",
                               status="timeout")
        raise ServiceError("probe-failed",
                           "画质探测失败，无法读取视频信息（网络/风控）。",
                           retryable=True)
    try:
        meta = json.loads(raw)
        qualities = parse_qualities(raw)
    except (ValueError, TypeError, KeyError) as e:  # noqa: BLE001
        raise ServiceError("probe-failed", "画质探测返回的数据无法解析：%s"
                           % _brief(str(e)), retryable=True)
    # 2026-12-08：探测结果入共享缓存，TTL 内流水线同链接直接复用，免二次提取。
    probe_cache.put(p["url"], raw)
    if not isinstance(meta, dict):
        meta = {}
    formats = [_format_option(q) for q in qualities
               if isinstance(q, dict) and q.get("format_id")]
    _deadline_check(deadline)
    if not formats:
        raise ServiceError("no-quality", "该链接没有 >=720p 的可选画质。",
                           retryable=False)
    title = str(meta.get("title") or "").strip() or "video"
    emitter.log("探测完成：%d 档 >=720p" % len(formats), "ok")
    return {
        "title": title,
        "durationSec": _to_float(meta.get("duration")),
        "webpageUrl": str(meta.get("webpage_url") or "") or None,
        "formats": formats,
        "recommendedFormatId": formats[0]["formatId"],
    }


# ============================================================
# download-run
# ============================================================
def _op_download_run(p, emitter, deadline):
    from core.download.deps import ensure_ytdlp  # noqa: PLC0415
    from core.download.job import (  # noqa: PLC0415
        _cleanup_cancelled_artifacts, run_download_job)
    from core.download.session import build_download_session  # noqa: PLC0415
    from core.download.util import (  # noqa: PLC0415
        sanitize_folder_name, unique_folder)
    from core.download.ytdlp_util import fetch_info_json  # noqa: PLC0415
    from core.pipeline.srt_rolling import normalize_rolling_srt  # noqa: PLC0415
    from core.shared.ai import ai_detect_language  # noqa: PLC0415
    from core.shared.config import get_saved_download_dir  # noqa: PLC0415
    from core.shared.proc import kill_process_tree  # noqa: PLC0415

    job_id = p["job_id"]
    parent = p["dir"] or get_saved_download_dir()
    try:
        os.makedirs(parent, exist_ok=True)
    except OSError as e:
        raise ServiceError("invalid-output", "无法创建下载父目录：%s" % e)
    if not os.path.isdir(parent):
        raise ServiceError("invalid-output", "下载父目录不可用：%s" % parent)

    job_dir = _job_dir(job_id)
    try:
        os.makedirs(job_dir, exist_ok=True)
    except OSError as e:
        raise ServiceError("internal", "无法创建任务目录：%s" % e)

    cancel_event = threading.Event()
    pause_event = threading.Event()
    stopper = threading.Event()
    stop_reason = {}
    proc_ref = {"proc": None}
    folder_holder = {"folder": None}
    terminal_state = {}

    def register(proc):
        proc_ref["proc"] = proc

    # 同一 jobId 可能被重试复用任务目录：清掉上一轮残留的控制文件，
    # 否则旧的 cancel.request 会让新任务启动即被取消。
    for stale_name in ("cancel.request", "pause.request", "resume.request"):
        try:
            os.remove(os.path.join(job_dir, stale_name))
        except OSError:
            pass

    _touch_job_json(job_dir, {
        "version": SERVICE_VERSION, "jobId": job_id,
        "requestId": emitter.request_id, "pid": os.getpid(),
        "state": "running", "startedAt": _now_iso(), "dir": parent,
    })

    def _set_terminal(state):
        terminal_state["state"] = state
        _touch_job_json(job_dir, {"state": state})

    def _updater():
        while not stopper.wait(JOB_UPDATE_SECONDS):
            if _read_job_state(job_dir) in TERMINAL_JOB_STATES:
                return
            _touch_job_json(job_dir, {"updatedAt": _now_iso()})

    def _poller():
        cancel_path = os.path.join(job_dir, "cancel.request")
        pause_path = os.path.join(job_dir, "pause.request")
        while not stopper.wait(0.25):
            if os.path.isfile(cancel_path):
                stop_reason["kind"] = "canceled"
                pause_event.clear()
                cancel_event.set()
                kill_process_tree(proc_ref["proc"])
                return
            if os.path.isfile(pause_path) and not pause_event.is_set():
                # 下载阶段暂停：杀掉当前 yt-dlp 进程树并保留 .part；
                # 若此时正在提取信息，等提取返回后会在下载开始前停住。
                pause_event.set()
                kill_process_tree(proc_ref["proc"])

    def _watchdog():
        if deadline is None:
            return
        while not stopper.wait(0.5):
            if time.monotonic() > deadline:
                stop_reason["kind"] = "timeout"
                cancel_event.set()
                kill_process_tree(proc_ref["proc"])
                return

    threads = [
        threading.Thread(target=_updater, daemon=True, name="media-job-updater"),
        threading.Thread(target=_poller, daemon=True, name="media-cancel-poller"),
        threading.Thread(target=_watchdog, daemon=True, name="media-watchdog"),
    ]
    for t in threads:
        t.start()

    try:
        try:
            ytdlp = ensure_ytdlp()
        except Exception as e:  # noqa: BLE001
            _set_terminal("failed")
            raise ServiceError("engine-unavailable", "下载器不可用：%s"
                               % _brief(str(e)))

        emitter.log("[1/3] 提取视频信息 …")
        try:
            raw = fetch_info_json(ytdlp, p["url"], log=emitter.log,
                                  cancel=cancel_event, register=register)
        except Exception as e:  # noqa: BLE001
            if stop_reason.get("kind") == "timeout":
                _set_terminal("failed")
                raise ServiceError("timeout", "下载超过 timeoutMs 上限，已终止。",
                                   status="timeout")
            _set_terminal("failed")
            raise ServiceError("download-failed", "提取视频信息失败：%s"
                               % _brief(str(e)))
        if not raw:
            kind = stop_reason.get("kind")
            if kind == "timeout":
                _set_terminal("failed")
                raise ServiceError("timeout", "下载超过 timeoutMs 上限，已终止。",
                                   status="timeout")
            if kind == "canceled":
                _set_terminal("cancelled")
                raise ServiceError("canceled", "用户已取消下载，未完成文件已清理。",
                                   status="canceled")
            _set_terminal("failed")
            raise ServiceError("download-failed",
                               "提取视频信息失败（网络/风控），详见日志。")

        try:
            meta = json.loads(raw)
        except ValueError:
            meta = {}
        if not isinstance(meta, dict):
            meta = {}
        title = str(meta.get("title") or "").strip() or "video"
        duration = _to_float(meta.get("duration"))
        formats = [f for f in (meta.get("formats") or []) if isinstance(f, dict)]
        fmt_id = p["format_id"]
        if fmt_id and not any(str(f.get("format_id") or "") == fmt_id
                              for f in formats):
            _set_terminal("failed")
            raise ServiceError("format-not-found",
                               "请求的画质编号 %s 在本次提取中不存在。" % fmt_id)

        folder = unique_folder(parent, sanitize_folder_name(title, "video"))
        folder_holder["folder"] = folder
        _touch_job_json(job_dir, {"dir": folder})

        def log_hook(message, level="dim"):
            emitter.log(str(message), level if level in _LOG_LEVELS else "info")

        telemetry = {"speed": None, "eta": None}

        def progress_hook(pct):
            value = max(0, min(100, int(pct or 0)))
            emitter.progress("下载 %d%%" % value, value, 100,
                             speed=telemetry.get("speed"),
                             eta=telemetry.get("eta"), stage="download")

        def progress_meta_hook(info):
            if "speed" in info:
                telemetry["speed"] = info["speed"]
            if "eta" in info:
                telemetry["eta"] = info["eta"]
            if "pct" in info:
                progress_hook(info["pct"])

        def wait_paused() -> str:
            """暂停态等待循环：轮询 resume/cancel/deadline；返回 resume/cancel/timeout。"""
            emitter.log("[暂停] 下载已暂停，分片已保留；等待恢复或取消。", "info")
            while True:
                if os.path.isfile(os.path.join(job_dir, "cancel.request")):
                    return "cancel"
                if os.path.isfile(os.path.join(job_dir, "resume.request")):
                    return "resume"
                if deadline is not None and time.monotonic() > deadline:
                    return "timeout"
                stopper.wait(0.2)

        resumed = False
        while True:
            # 每轮（首次 / 恢复）清掉暂停标志与上一轮控制文件；Task 的终态
            # cancel.request 由 poller 消费，不在这里清。
            pause_event.clear()
            for control_name in ("pause.request", "resume.request"):
                try:
                    os.remove(os.path.join(job_dir, control_name))
                except OSError:
                    pass
            telemetry["speed"] = None
            telemetry["eta"] = None
            # 2026-12-08 单源：与流水线链接任务共用同一会话装配（cancel/register、
            # lock_proxy、原语言字幕、raw_info 复用全对齐）。字幕只拉视频原语言，
            # 不再一次落 8 种；info.language 缺失时英文单语兜底。
            spec, hooks = build_download_session(
                p["url"], folder=folder, meta=meta, raw_info=raw,
                max_height=int(p["height"] or 0),
                with_subs=bool(p["with_subs"]),
                with_danmaku=bool(p["with_danmaku"]),
                cancel=cancel_event, pause=pause_event, register=register,
                log=log_hook, progress=progress_hook,
                progress_meta=progress_meta_hook,
                detect_language=ai_detect_language,
                normalize_srt=normalize_rolling_srt,
                lock_proxy=True, require_video=True,
            )
            if resumed:
                emitter.log("[2/3] 继续下载：%s" % title)
            else:
                emitter.log("[2/3] 开始下载：%s" % title)
            result = run_download_job(spec, hooks)

            if stop_reason.get("kind") == "timeout":
                _set_terminal("failed")
                raise ServiceError("timeout", "下载超过 timeoutMs 上限，已终止。",
                                   status="timeout",
                                   partial_output=_dir_nonempty(result.folder
                                                                or folder))
            if result.cancelled or (not result.ok and cancel_event.is_set()):
                _set_terminal("cancelled")
                raise ServiceError("canceled", "用户已取消下载，未完成文件已清理。",
                                   status="canceled",
                                   partial_output=_dir_nonempty(result.folder
                                                                or folder))
            if result.paused or (pause_event.is_set() and not result.ok):
                pause_event.clear()
                _touch_job_json(job_dir, {"state": "paused"})
                outcome = wait_paused()
                if outcome == "resume":
                    try:
                        os.remove(os.path.join(job_dir, "pause.request"))
                    except OSError:
                        pass
                    try:
                        os.remove(os.path.join(job_dir, "resume.request"))
                    except OSError:
                        pass
                    _touch_job_json(job_dir, {"state": "running"})
                    resumed = True
                    continue
                if outcome == "cancel":
                    _set_terminal("cancelled")
                    target_folder = result.folder or folder
                    _cleanup_cancelled_artifacts(target_folder, log_hook)
                    raise ServiceError("canceled", "用户已取消下载，未完成文件已清理。",
                                       status="canceled",
                                       partial_output=_dir_nonempty(target_folder))
                _set_terminal("failed")
                raise ServiceError("timeout", "下载超过 timeoutMs 上限，已终止。",
                                   status="timeout",
                                   partial_output=_dir_nonempty(result.folder
                                                                or folder))
            if not result.ok:
                _set_terminal("failed")
                raise ServiceError("download-failed", "视频下载失败。",
                                   detail=_brief(result.error) if result.error else None,
                                   partial_output=_dir_nonempty(result.folder
                                                                or folder))
            _set_terminal("completed")

            folder_out = result.folder or folder
            try:
                files = [n for n in os.listdir(folder_out)
                         if os.path.isfile(os.path.join(folder_out, n))]
            except OSError:
                files = []
            video = result.video or ""
            if not video:
                videos = [os.path.join(folder_out, n) for n in files
                          if n.lower().endswith(_VIDEO_EXTS)]
                video = videos[0] if videos else ""
            if not video:
                _set_terminal("failed")
                raise ServiceError("download-failed", "下载完成但未找到视频文件。",
                                   partial_output=bool(files))
            emitter.log("[3/3] 下载完成", "ok")
            return {
                "jobId": job_id,
                "title": result.title or title,
                "durationSec": duration,
                "dir": folder_out,
                "video": video,
                "nFiles": max(1, len(files)),
            }
    finally:
        stopper.set()
        for t in threads:
            t.join(timeout=1.0)
        if terminal_state.get("state"):
            # 线程停干净后重写终态，压掉 updater 可能的最后一次 running 触碰。
            _touch_job_json(job_dir, {"state": terminal_state["state"]})


# ============================================================
# download-cancel
# ============================================================
def _op_download_cancel(p, emitter, deadline):
    job_id = p["job_id"]
    job_dir = _job_dir(job_id)
    if not os.path.isdir(job_dir):
        emitter.log("取消目标不存在（幂等返回 not-running）：%s" % job_dir, "dim")
        return {"jobId": job_id, "accepted": False, "state": "not-running"}
    state = _read_job_state(job_dir)
    if state in TERMINAL_JOB_STATES:
        emitter.log("任务已是终态 %s，重复取消不生效" % state, "dim")
        return {"jobId": job_id, "accepted": False, "state": state}

    emitter.log("写入取消请求：%s" % job_dir, "dim")
    try:
        _write_json(os.path.join(job_dir, "cancel.request"),
                    {"requestedAt": _now_iso(),
                     "requestId": emitter.request_id})
    except OSError as e:
        raise ServiceError("internal", "写入取消请求失败：%s" % e)

    accepted = True    # 请求到达时任务处于非终态
    end = time.monotonic() + p["wait_ms"] / 1000.0
    while True:
        state = _read_job_state(job_dir)
        if state in TERMINAL_JOB_STATES:
            return {"jobId": job_id, "accepted": accepted, "state": state}
        now = time.monotonic()
        if now >= end or (deadline is not None and now > deadline):
            return {"jobId": job_id, "accepted": accepted,
                    "state": "cancelling"}
        time.sleep(0.25)


# ============================================================
# download-pause / download-resume（跨进程控制文件）
# ============================================================
def _op_download_control(p, emitter, deadline, action):
    job_id = p["job_id"]
    job_dir = _job_dir(job_id)
    if not os.path.isdir(job_dir):
        emitter.log("控制目标不存在（幂等返回 not-running）：%s" % job_dir, "dim")
        return {"jobId": job_id, "accepted": False, "state": "not-running"}
    state = _read_job_state(job_dir)
    if state in TERMINAL_JOB_STATES:
        emitter.log("任务已是终态 %s，%s 请求不生效" % (state, action), "dim")
        return {"jobId": job_id, "accepted": False, "state": state}
    target_states = ("paused",) if action == "pause" else ("running",)
    if state in target_states:
        return {"jobId": job_id, "accepted": True, "state": state}

    request_name = "pause.request" if action == "pause" else "resume.request"
    emitter.log("写入%s请求：%s" % ("暂停" if action == "pause" else "恢复", job_dir), "dim")
    try:
        _write_json(os.path.join(job_dir, request_name),
                    {"requestedAt": _now_iso(), "requestId": emitter.request_id})
    except OSError as e:
        raise ServiceError("internal", "写入控制请求失败：%s" % e)

    wait_state = "pausing" if action == "pause" else "resuming"
    end = time.monotonic() + p["wait_ms"] / 1000.0
    while True:
        state = _read_job_state(job_dir)
        if state in target_states or state in TERMINAL_JOB_STATES:
            return {"jobId": job_id, "accepted": True, "state": state}
        now = time.monotonic()
        if now >= end or (deadline is not None and now > deadline):
            return {"jobId": job_id, "accepted": True, "state": wait_state}
        time.sleep(0.2)


# ============================================================
# merge-run
# ============================================================
def _resolve_sub(path, sub_type, ass_mode, base, warnings):
    """把请求里的字幕归一成 merge_pair 认得的 (路径, 类型)。

    与 GUI ``features/merge/page.py:_resolve_sub`` 同口径：SSA 归一 ASS；
    vtt/sub/smi/lrc 视为无字幕并记 warning；ASS + ignore 直接丢弃
    （否则 merge_pair 走 else 分支恒 False，白跑一次重试）。
    """
    if not path:
        return None, None
    ext = os.path.splitext(path)[1].lstrip(".").lower()
    if ext == "ssa":
        ext = "ass"
    if ext not in ("srt", "ass"):
        warnings.append("%s: 字幕 %s 格式不受支持，已忽略（仅支持 srt/ass）"
                        % (base, os.path.basename(path)))
        return None, None
    if ext == "ass" and ass_mode == "ignore":
        warnings.append("%s: ASS 字幕已按 assMode=ignore 丢弃" % base)
        return None, None
    return path, ext


def _merge_item(mp4, audio, sub, st, output, ok, mode, duration, size, error):
    return {
        "video": mp4, "audio": audio,
        "subtitle": sub, "subtitleType": st,
        "output": output, "ok": bool(ok), "mode": mode,
        "durationSec": duration, "size": size, "error": error,
    }


def _unique_merge_out(out_dir, base):
    """``<base>_merged.mp4``；冲突 ``_1``、``_2``…（与 GUI 同口径，从 1 起）。"""
    out_path = os.path.join(out_dir, base + "_merged.mp4")
    counter, orig = 1, out_path
    while os.path.exists(out_path):
        stem, ext = os.path.splitext(orig)
        out_path = "%s_%d%s" % (stem, counter, ext)
        counter += 1
    return out_path


def _op_merge_run(p, emitter, deadline):
    from core.download.deps import ensure_ffmpeg  # noqa: PLC0415
    from core.download.media import (  # noqa: PLC0415
        get_base_name, get_duration, merge_pair, probe_audio_codec,
        scan_media, smart_pair)

    try:
        ffmpeg_path, ffprobe_path = ensure_ffmpeg()
    except Exception as e:  # noqa: BLE001
        raise ServiceError("engine-unavailable", "ffmpeg 不可用：%s"
                           % _brief(str(e)))
    mode = p["mode"]
    warnings = []

    if mode == "auto":
        input_dir = p["input_dir"]
        if not os.path.isdir(input_dir):
            raise ServiceError("not-found", "输入目录不存在：%s" % input_dir)
        emitter.log("扫描目录：%s" % input_dir, "dim")
        videos, m4as, webas, srts, asss = scan_media(input_dir)
        if not videos:
            raise ServiceError("merge-failed", "目录中没有可合并的视频文件。")
        if not m4as and not webas:
            raise ServiceError("merge-failed",
                               "目录中没有 m4a/weba 音频文件，无法配对。")
        # smart_pair 返回 (pairs, rem_mp4, rem_m4a, rem_weba)；配对行是
        # (video, audio, audioType, matchType, diff, sub, subType) 七元组。
        pairs, _rem_mp4, _rem_m4a, _rem_weba = smart_pair(
            videos, m4as, webas, srts, asss, ffprobe_path)
        selection = {os.path.normcase(s) for s in p["selection"]}
        if selection:
            to_merge = [r for r in pairs
                        if os.path.normcase(r[0]) in selection]
            if not to_merge:
                raise ServiceError("merge-failed", "选中的视频没有可合并的配对。")
        elif p["force"]:
            to_merge = list(pairs)
        else:
            to_merge = [r for r in pairs if r[3] in ("perfect", "duration")]
        if not to_merge:
            raise ServiceError("merge-failed",
                               "没有符合条件的音视频配对（可尝试 force=true）。")
        out_dir = p["out_dir"] or os.path.join(input_dir, "合成结果")
    else:
        to_merge = []
        first_video = None
        for pr in p["pairs"]:
            base = get_base_name(pr["video"])
            audio_type = pr["audio_type"]
            if audio_type == "auto":
                codec = probe_audio_codec(pr["audio"], ffprobe_path)
                audio_type = "m4a" if codec == "aac" else "weba"
                emitter.log("%s: 音频实测编码 %s → %s"
                            % (base, codec or "未知",
                               "直接封装" if audio_type == "m4a"
                               else "转 AAC 192k"), "dim")
            sub, sub_type = _resolve_sub(pr["subtitle"], pr["subtitle_type"],
                                         p["ass_mode"], base, warnings)
            to_merge.append((pr["video"], pr["audio"], audio_type,
                             "manual", 0.0, sub, sub_type))
            if first_video is None:
                first_video = pr["video"]
        out_dir = p["out_dir"] or os.path.dirname(os.path.abspath(first_video))

    try:
        os.makedirs(out_dir, exist_ok=True)
    except OSError as e:
        raise ServiceError("output-conflict", "无法创建输出目录：%s" % e)

    items, ok_n, fail_n, first_error = [], 0, 0, None
    total = len(to_merge)
    for idx, row in enumerate(to_merge, 1):
        mp4, audio, audio_type, _mt, _diff, sub, st = row
        base = get_base_name(mp4) or ("item%d" % idx)
        _deadline_check(deadline, ok_n > 0)

        missing = None
        if not os.path.isfile(mp4):
            missing = "视频文件不存在"
        elif not os.path.isfile(audio):
            missing = "音频文件不存在"
        if missing:
            fail_n += 1
            err = "%s：%s" % (missing, mp4 if missing.startswith("视频") else audio)
            first_error = first_error or "ffmpeg 合并失败"
            items.append(_merge_item(mp4, audio, sub, st, None, False,
                                     "none", None, None, missing))
            emitter.log("[%d/%d] %s：%s" % (idx, total, base, missing), "err")
            emitter.progress("合并", idx, total)
            continue

        emitter.log("[%d/%d] %s" % (idx, total, base))
        out_path = _unique_merge_out(out_dir, base)
        if audio_type == "weba":
            warnings.append("%s: weba → AAC 192k" % base)
        if st == "ass" and p["ass_mode"] == "ignore":
            sub, st = None, None

        retried = False
        err = None
        try:
            ok, final_out = merge_pair(mp4, audio, audio_type, sub, st,
                                       out_path, ffmpeg_path, p["ass_mode"])
            if not ok and mode == "manual":
                # 手动路径独有：首次 copy 失败 → H.264 重编码重试一次
                # （与 GUI _manual_merge_worker 一致；自动模式不重试）。
                emitter.log("[信息] 首次封装失败，改用 H.264 重编码重试…", "dim")
                retried = True
                ok, final_out = merge_pair(mp4, audio, audio_type, sub, st,
                                           out_path, ffmpeg_path,
                                           p["ass_mode"], reencode_video=True)
        except Exception as e:  # noqa: BLE001
            ok, final_out = False, None
            err = "ffmpeg 合并异常：%s" % _brief(str(e))

        if ok and final_out and os.path.isfile(final_out) \
                and os.path.getsize(final_out) > 0:
            if sub and st == "ass" and p["ass_mode"] == "burn":
                mode_used = "burn"
            elif sub and st == "ass" and p["ass_mode"] == "mkv":
                mode_used = "mkv"
            elif retried:
                mode_used = "reencode"
            else:
                mode_used = "copy"
            ok_n += 1
            size = os.path.getsize(final_out)
            dur = get_duration(final_out, ffprobe_path)
            dur_s = round(dur, 3) if dur and dur > 0 else None
            src_dur = get_duration(mp4, ffprobe_path)
            # ADR D8：merge_pair 统一加 -shortest，字幕流短于正片会把产物
            # 截短；服务回传产物实际时长，偏差 >3s 追加中文 warning。
            if dur_s is not None and src_dur and src_dur - dur > 3.0:
                warnings.append(
                    "%s: 产物时长 %.2fs 比源 %.2fs 短 %.2fs"
                    "（-shortest 截短，常见于字幕流短于正片）"
                    % (base, dur, src_dur, src_dur - dur))
            items.append(_merge_item(mp4, audio, sub, st, final_out, True,
                                     mode_used, dur_s, size, None))
            emitter.log("     [OK] %.1f MB" % (size / 1048576), "ok")
        else:
            fail_n += 1
            err = err or ("ffmpeg 合并失败" +
                          ("（copy 与 H.264 重编码均失败）" if retried else ""))
            first_error = first_error or err
            items.append(_merge_item(mp4, audio, sub, st, None, False,
                                     "none", None, None, err))
            emitter.log("     [X] 失败", "err")
        emitter.progress("合并", idx, total)

    warnings = list(dict.fromkeys(warnings))
    result = {"mode": mode, "outDir": out_dir, "okCount": ok_n,
              "failCount": fail_n, "items": items, "warnings": warnings}
    if ok_n == 0:
        raise ServiceError("merge-failed", "全部配对均合并失败。",
                           detail=first_error)
    if fail_n:
        return (result, "partial",
                "%d/%d 对合并失败，已产出的文件保留。" % (fail_n, total),
                first_error)
    emitter.log("合并完成：成功 %d / 失败 %d" % (ok_n, fail_n), "ok")
    return result


# ============================================================
# split-run
# ============================================================
def _op_split_run(p, emitter, deadline):
    import features.split.video_split as vsp  # noqa: PLC0415
    from core.download.deps import ensure_ffmpeg  # noqa: PLC0415

    src = p["file"]
    if not os.path.isfile(src):
        raise ServiceError("not-found", "源视频不存在：%s" % src)
    try:
        ffmpeg_path, ffprobe_path = ensure_ffmpeg()
    except Exception as e:  # noqa: BLE001
        raise ServiceError("engine-unavailable", "ffmpeg 不可用：%s"
                           % _brief(str(e)))
    _deadline_check(deadline)

    # 取消通道：与下载共用 data/media_jobs/<digest>/cancel.request 控制文件。
    # download-cancel 只负责写文件，split 侧由守护线程轮询并触发 cancel Event。
    job_id = p.get("job_id")
    job_dir = _job_dir(job_id) if job_id else None
    cancel = threading.Event()
    stop_poll = threading.Event()
    poller = None
    terminal_state = "failed"
    if job_dir is not None:
        try:
            os.makedirs(job_dir, exist_ok=True)
            stale = os.path.join(job_dir, "cancel.request")
            if os.path.isfile(stale):
                os.remove(stale)
        except OSError:
            pass
        _touch_job_json(job_dir, {"kind": "split", "state": "running"})

        def _poll_cancel():
            path = os.path.join(job_dir, "cancel.request")
            while not stop_poll.is_set():
                if os.path.isfile(path):
                    cancel.set()
                    return
                stop_poll.wait(CANCEL_POLL_SECONDS)
        poller = threading.Thread(target=_poll_cancel, daemon=True)
        poller.start()

    try:
        spec = p["points"] or p["durations"]
        kind = "points" if p["points"] else "durations"
        try:
            info = vsp.probe_media(ffprobe_path, src)
            plan = vsp.plan_split(info["duration"], spec, kind)
        except vsp.SplitError as e:  # noqa: BLE001
            msg = str(e)
            if "探测失败" in msg or "没有视频流" in msg:
                _deadline_check(deadline)
                raise ServiceError("unreadable", msg)
            raise ServiceError("invalid-request", msg)

        if cancel.is_set():
            raise ServiceError("canceled", "切片已取消。", status="canceled")

        stem = os.path.splitext(os.path.basename(src))[0]
        out_dir = p["out"] or os.path.join(os.path.dirname(src),
                                           stem + "_split")

        def _evt(kind_, payload=None):
            if kind_ == "log" and payload is not None:
                if isinstance(payload, tuple):
                    msg = payload[0]
                    level = payload[1] if len(payload) > 1 \
                        and payload[1] in _LOG_LEVELS else "info"
                else:
                    msg, level = str(payload), "info"
                emitter.log(str(msg), level)
            elif kind_ == "progress" and payload is not None:
                try:
                    pct = max(0, min(100, int(round(float(payload)))))
                except (TypeError, ValueError):
                    return
                emitter.progress("切片 %d%%" % pct, pct, 100)

        emitter.log("片长 %s，%d 段，模式 %s"
                    % (vsp.hms(info["duration"]), len(plan["segments"]),
                       p["mode"]))
        for w in plan.get("warnings") or []:
            emitter.log("[方案] " + str(w), "dim")
        try:
            result = vsp.split_video(src, plan["segments"], out_dir, mode=p["mode"],
                                     ffmpeg=ffmpeg_path, ffprobe=ffprobe_path,
                                     on_event=_evt, cancel=cancel,
                                     verify_full=(p["verify"] == "full"),
                                     with_companions=p.get("with_companions", True))
        except Exception as e:  # noqa: BLE001
            raise ServiceError("engine-error", "切片失败：%s" % _brief(str(e)))

        outputs = []
        for o in result.get("outputs") or []:
            outputs.append({
                "index": int(o["index"]),
                "path": o["path"],
                "mode": o["mode"] if o["mode"] in ("copy", "encode") else "copy",
                "seconds": round(float(o.get("seconds") or 0), 3),
                "size": int(o.get("size") or 0),
                "verified": True,
            })
        failed = []
        for f in result.get("failed") or []:
            failed.append({
                "index": int(f["index"]),
                "start": round(float(f.get("start") or 0), 3),
                "end": round(float(f.get("end") or 0), 3),
                "error": str(f.get("error") or "切片失败"),
            })
        companions = []
        for c in result.get("companions") or []:
            companions.append({
                "index": int(c.get("index") or 0),
                "kind": c.get("kind") if c.get("kind") in ("subtitle", "danmaku") else "subtitle",
                "source": str(c.get("source") or ""),
                "path": str(c.get("path") or ""),
                "kept": int(c.get("kept") or 0),
                "dropped": int(c.get("dropped") or 0),
                "clamped": int(c.get("clamped") or 0),
                "size": int(c.get("size") or 0),
            })
        warnings = [str(w) for w in result.get("warnings") or []]
        planned = len(plan["segments"])

        result_dto = {
            "source": src, "outDir": out_dir, "plannedSegments": planned,
            "segments": len(outputs), "outputs": outputs, "warnings": warnings,
            "failed": failed, "companions": companions,
        }
        if result.get("canceled") or cancel.is_set():
            terminal_state = "cancelled"
            detail = ("已保留 %d 段已完成切片" % len(outputs)) if outputs else None
            return (result_dto, "canceled", "切片已取消。", detail)
        if failed and not outputs:
            raise ServiceError("split-failed", "全部切片均未产出可播放文件。",
                               detail=_brief(failed[0]["error"]))
        if failed:
            terminal_state = "failed"
            return (result_dto, "partial",
                    "%d/%d 段未能产出可播放文件。" % (len(failed), planned),
                    _brief(failed[0]["error"]))
        terminal_state = "completed"
        return result_dto
    except ServiceError as e:
        if e.status == "canceled":
            terminal_state = "cancelled"
        raise
    finally:
        stop_poll.set()
        if poller is not None:
            poller.join(timeout=1.0)
        if job_dir is not None:
            _touch_job_json(job_dir, {"state": terminal_state})


_OP_RUNNERS = {
    "download-probe": _op_download_probe,
    "download-run": _op_download_run,
    "download-cancel": _op_download_cancel,
    "download-pause": lambda p, e, d: _op_download_control(p, e, d, "pause"),
    "download-resume": lambda p, e, d: _op_download_control(p, e, d, "resume"),
    "merge-run": _op_merge_run,
    "split-run": _op_split_run,
}


# ============================================================
# 信封
# ============================================================
def _success(request_id, op, result):
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": True, "status": "ok", "error": None, "result": result}


def _partial(request_id, op, result, message, detail=None):
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": False, "status": "partial",
            "error": {"code": "partial",
                      "message": _sanitize_urls(message),
                      "detail": _sanitize_urls(detail) if detail else detail,
                      "retryable": False,
                      "partialOutput": True},
            "result": result}


def _canceled(request_id, op, result, message, detail=None):
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": False, "status": "canceled",
            "error": {"code": "canceled",
                      "message": _sanitize_urls(message),
                      "detail": _sanitize_urls(detail) if detail else detail,
                      "retryable": False},
            "result": result}


def _failure(request_id, op, err: ServiceError, emitter=None):
    message = emitter.redact(err.message) if emitter else err.message
    detail = (emitter.redact(err.detail) if emitter and err.detail
              else err.detail)
    # ADR §4.4：信封 message / detail 禁含完整 URL 查询串（密钥已由 redact 处理）。
    message = _sanitize_urls(message)
    detail = _sanitize_urls(detail) if detail else detail
    error = {"code": err.code, "message": str(message or err.code),
             "detail": detail, "retryable": bool(err.retryable)}
    if err.partial_output:
        error["partialOutput"] = True
    return {"version": SERVICE_VERSION, "requestId": request_id, "op": op,
            "ok": False, "status": err.status, "error": error, "result": None}


def _dispatch(request_id, op, params, emitter, deadline):
    runner = _OP_RUNNERS[op]
    out = runner(params, emitter, deadline)
    if isinstance(out, tuple) and len(out) == 4:
        result, _status, message, detail = out
        if _status == "canceled":
            return _canceled(request_id, op, result, message, detail)
        return _partial(request_id, op, result, message, detail)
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
        op = payload.get("op", "download-probe")
        payload = _failure(rid, op, ServiceError("internal",
                                                 "响应序列化失败：%s" % e))
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    raw = data.encode("utf-8")
    if len(raw) > MAX_RESPONSE_BYTES:
        rid = payload.get("requestId", "unknown")
        op = payload.get("op", "download-probe")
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
    request_id, op = "unknown", "download-probe"
    emitter = None
    heartbeat = None
    try:
        payload = _read_stdin()
        # 启动对账放在最前：即使本次请求因参数非法被拒，也要回收上次进程被
        # 强杀后残留的 running 记录（否则一条坏请求就能让僵尸记录永久留存）。
        try:
            reclaimed = _reconcile_stale_jobs()
        except Exception:  # noqa: BLE001 —— 对账失败绝不阻断主流程
            reclaimed = 0
        request_id, op = _peek_request(payload)
        emitter = _Emitter(request_id, op, stream=err_stream)
        cap_out.attach(lambda line: emitter.log(line, "dim"))
        cap_err.attach(lambda line: emitter.log(line, "dim"))
        try:
            rid, real_op, params = validate_request(payload)
        except ServiceError:
            raise
        request_id, op = rid, real_op
        if emitter.request_id != request_id:
            emitter = _Emitter(request_id, op, stream=err_stream)
            cap_out.attach(lambda line: emitter.log(line, "dim"))
            cap_err.attach(lambda line: emitter.log(line, "dim"))
        timeout_ms = int(params.get("timeout_ms") or 0)
        deadline = (time.monotonic() + timeout_ms / 1000.0) if timeout_ms else None
        heartbeat = _Heartbeat(
            emitter,
            PROBE_HEARTBEAT_SECONDS if op == "download-probe"
            else HEARTBEAT_SECONDS)
        heartbeat.start()
        if reclaimed:
            emitter.log("已回收 %d 个中断的任务记录（state=running 但进程已退出）。"
                        % reclaimed, "warn")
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
