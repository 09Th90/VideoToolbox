# -*- coding: utf-8 -*-
# @version 4.26.0
"""library-service —— 无 Qt 视频库服务（Round8 A-1，两类操作）。

协议（contracts/library-service.schema.json，docs/round8/library-adr.md）
----------------------------------------------------------------------
* **stdin** 读一个 UTF-8 JSON 请求；进程只处理一次，处理后退出。
* **stdout** 恰好一个响应 JSON（ok / failed / timeout）。
* **stderr** 全部为 NDJSON：``log`` / ``progress`` 事件，scope 恒为 "library"。
* scan 阶段**不发**进度事件（裁决 3：不给不确定态伪造 pct）；progress 只由
  thumbs 按已处理/总数发真实 current/total/pct。

设计边界（引擎零改动 / 不联网 / 学习库零接触）
--------------------------------------------
* 本服务**不 import** ``features.library.page``：该模块模块级拉入 PySide6
  （实测见 A-1 报告 import 链证据）。扫描/命名/抽帧口径逐字对齐 ``page.py``，
  同口径薄封装落在本模块。
* 工具解析**只查本地**：bundled ``tools/ffmpeg.exe`` / ``tools/ffprobe.exe``
  或系统 PATH；**绝不调用** ``ensure_ffmpeg``（缺失会联网拉 170MB zip，违反
  本包不联网硬边界）。缺失分别按 tool-missing / 单项 ok:false 处理。
* 不读写 subtitle_learned_kb.json，不碰 calib_core。

与 Qt 源的逐字对照（src/features/library/page.py）
--------------------------------------------------
* 扩展名表：``page.py:26,28`` → ``features._media.VIDEO_EXTS``（28 项）。
* 目录跳过：``page.py:172-173`` 点目录 + ``thumb_cache``。
* 排序：``page.py:177`` basename 小写。
* name 口径：``page.py:184-185`` 根目录 basename / 子目录相对路径。
* 时长：``media.py:31-54`` ffprobe 参数逐字一致；差异=本服务补 15s 硬超时
  （裁决 V-4，env ``VT_LIB_DURATION_TIMEOUT`` 可覆盖），超时记 0.0 并 log。
* 命名：``page.py:33-45`` ``thumb_cache_name`` 逐字移植。
* 抽帧：``page.py:205,215-221`` seek 5s（时长≥12s）失败回退 0s，
  ``scale=260:-2``，120s 超时，无 ``-q:v``。
* 缓存命中：``page.py:203`` 仅 ``isfile`` 存在判定，不校验大小/解码。
"""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess

from features import _service_kit as kit
from features._media import VIDEO_EXTS
from core.shared.paths import THUMB_CACHE_DIR, FFMPEG_PATH, FFPROBE_PATH
from core.shared.proc import run_process
from core.shared.textio import decode_bytes_any

SERVICE_VERSION = "1.0.0"

#: 两类操作（ADR D1；通道名 library:scan / library:thumbs 在 TS 侧映射）
OPS = ("library.scan", "library.thumbs")
DEFAULT_OP = "library.scan"
#: stderr 事件 scope（复用 subtitle:log/progress 平面，scope 增 library）
LIBRARY_SCOPE = "library"
#: 心跳节奏（与 editor 服务同档 15s）
HEARTBEAT_SECONDS = 15
#: 固定超时（秒；scan 300s 兜底，thumbs 交单项 120s 超时）
OP_TIMEOUTS_SECONDS = {
    "library.scan": 300,
    "library.thumbs": 0,
}

#: 时长探测硬超时（秒；裁决 V-4：默认 15，env 可覆盖；超时记 0.0 并发 log）
DURATION_TIMEOUT_SEC = float(os.environ.get("VT_LIB_DURATION_TIMEOUT", "15") or 15)
#: 缩略图抽帧超时（对齐 page.py:221 的 120s）
THUMB_TIMEOUT_SEC = 120
#: 缩略图宽（page.py:30 THUMB_W=260；高 -2 按比例取偶）
THUMB_W = 260

#: 契约错误码 retryable 口径：仅 timeout 可重试；工具缺失/扫描失败/单项失败不可重试。
kit.ServiceError.RETRYABLE = {"timeout"}
ServiceError = kit.ServiceError

LIB_EXTS = set(VIDEO_EXTS)


# ============================================================
# 本地工具解析（只读本地，不联网；不调 ensure_ffmpeg）
# ============================================================
def _resolve_tools():
    """返回 (ffmpeg, ffprobe)；缺项为 None。bundled 优先，其次系统 PATH。

    ``VT_LIB_FFMPEG`` / ``VT_LIB_FFPROBE`` 仅作测试注入缝：指向不存在路径时
    等价于工具缺失（tool-missing / 单项 ok:false），生产不设置这两个变量。
    """
    env_ff = os.environ.get("VT_LIB_FFMPEG", "").strip()
    env_fp = os.environ.get("VT_LIB_FFPROBE", "").strip()
    ffmpeg = env_ff or (FFMPEG_PATH if os.path.isfile(FFMPEG_PATH)
                        else shutil.which("ffmpeg"))
    ffprobe = env_fp or (FFPROBE_PATH if os.path.isfile(FFPROBE_PATH)
                         else shutil.which("ffprobe"))
    if ffmpeg and not os.path.isfile(ffmpeg):
        ffmpeg = None
    if ffprobe and not os.path.isfile(ffprobe):
        ffprobe = None
    return ffmpeg, ffprobe


# ============================================================
# 缩略图命名（page.py:33-45 逐字移植；parity 双路对照见测试）
# ============================================================
def thumb_cache_name(path):
    """净化文件名 + 完整路径哈希 + 修改时间戳（含目录，防串图）；固定 .jpg。"""
    stem = os.path.splitext(os.path.basename(path))[0]
    try:
        stamp = int(os.path.getmtime(path))
    except OSError:
        stamp = 0
    digest = hashlib.md5(os.path.abspath(path).encode("utf-8", "replace")).hexdigest()[:8]
    return re.sub(r"[^\w.-]", "_", stem)[:60] + "__" + digest + "__" + str(stamp) + ".jpg"


# ============================================================
# 时长探测（ffprobe 参数逐字对齐 media.py:32-37；补 15s 硬超时）
# ============================================================
def _probe_duration(path, ffprobe, emitter):
    """返回秒数（失败/超时/缺工具 → 0.0，不抛错）。"""
    if not ffprobe:
        return 0.0
    try:
        os.stat(path)
    except OSError:
        return 0.0
    cmd = [
        ffprobe, "-v", "error",
        "-show_entries", "format=duration",
        "-of", "csv=p=0",
        path,
    ]
    try:
        result = run_process(cmd, capture_output=True, check=True,
                             timeout=DURATION_TIMEOUT_SEC)
        dur = float(decode_bytes_any(result.stdout).strip() or 0.0)
    except subprocess.TimeoutExpired:
        emitter.log("时长探测超时（%ss）：%s"
                    % (int(DURATION_TIMEOUT_SEC), kit._brief(path)), "warn")
        return 0.0
    except Exception:  # noqa: BLE001 —— 探测失败口径同 Qt：0.0
        return 0.0
    return max(0.0, round(dur, 3))


# ============================================================
# library.scan
# ============================================================
def _op_scan(params, emitter, deadline):
    folder = params["folder"]
    if not os.path.isdir(folder):
        raise ServiceError("dir-not-found",
                           "视频库文件夹不存在，请先选择一个有效文件夹。")
    _ffmpeg, ffprobe = _resolve_tools()
    if not ffprobe:
        raise ServiceError("tool-missing",
                           "缺少 ffprobe，无法读取时长；服务不联网下载工具。",
                           retryable=False)

    paths = []
    try:
        for root, dirs, files in os.walk(folder):
            dirs[:] = [d for d in dirs
                       if not d.startswith(".") and d != "thumb_cache"]
            for n in files:
                if os.path.splitext(n)[1].lower() in LIB_EXTS:
                    paths.append(os.path.join(root, n))
    except Exception as e:  # noqa: BLE001
        raise ServiceError("scan-error", "扫描失败：%s" % kit._brief(str(e)))

    paths.sort(key=lambda p: os.path.basename(p).lower())
    videos = []
    for p in paths:
        try:
            size = os.path.getsize(p)
        except OSError:
            size = 0
        rel = os.path.relpath(p, folder)
        name = rel if os.path.dirname(rel) else os.path.basename(p)
        thumb = os.path.join(THUMB_CACHE_DIR, thumb_cache_name(p))
        videos.append({
            "path": os.path.abspath(p),
            "name": name,
            "size": int(size),
            "durationSec": _probe_duration(p, ffprobe, emitter),
            "thumbPath": thumb,
            "thumbExists": os.path.isfile(thumb),
        })
    return {
        "videos": videos,
        "count": len(videos),
        "totalBytes": sum(v["size"] for v in videos),
    }


# ============================================================
# library.thumbs
# ============================================================
def _extract_frame(ffmpeg, video, thumb, seek):
    """page.py:215-223 逐字对齐；返回是否抽帧成功。"""
    cmd = [ffmpeg, "-y"]
    if seek:
        cmd += ["-ss", str(seek)]
    cmd += ["-i", video, "-frames:v", "1",
            "-vf", "scale=%d:-2" % THUMB_W, thumb]
    try:
        return run_process(cmd, capture_output=True,
                           timeout=THUMB_TIMEOUT_SEC).returncode == 0
    except Exception:  # noqa: BLE001
        return False


def _op_thumbs(params, emitter, deadline):
    paths = params["paths"]
    ffmpeg, ffprobe = _resolve_tools()
    os.makedirs(THUMB_CACHE_DIR, exist_ok=True)
    items = []
    total = len(paths)
    for idx, p in enumerate(paths, start=1):
        thumb = os.path.join(THUMB_CACHE_DIR, thumb_cache_name(p))
        if os.path.isfile(thumb):
            # 缓存命中：存在即跳过（page.py:203），不重复抽帧。
            items.append({"path": p, "thumbPath": thumb, "ok": True, "error": None})
        elif not ffmpeg:
            items.append({
                "path": p, "thumbPath": thumb, "ok": False,
                "error": "ffmpeg 不可用：未找到本地 ffmpeg，服务不联网下载。",
            })
        else:
            dur = _probe_duration(p, ffprobe, emitter) if ffprobe else 0.0
            seek = 5 if dur >= 12 else 0
            ok = _extract_frame(ffmpeg, p, thumb, seek)
            if not ok and seek:
                ok = _extract_frame(ffmpeg, p, thumb, 0)
            if ok and os.path.isfile(thumb):
                items.append({"path": p, "thumbPath": thumb, "ok": True, "error": None})
            else:
                items.append({
                    "path": p, "thumbPath": thumb, "ok": False,
                    "error": "缩略图生成失败。",
                })
        emitter.progress("缩略图 %d/%d" % (idx, total), idx, total)
    return {"items": items}


# ============================================================
# 参数校验
# ============================================================
def _validate_scan(part):
    part = kit._obj(part, "params")
    kit._reject_unknown(part, ("folder",))
    return {"folder": kit._read_path(part, "folder", required=True, nullable=False)}


def _validate_thumbs(part):
    part = kit._obj(part, "params")
    kit._reject_unknown(part, ("paths",))
    raw = part.get("paths")
    if not isinstance(raw, list) or not raw:
        kit._invalid("paths 必须是非空数组", "paths")
    paths = []
    for i, value in enumerate(raw):
        if not isinstance(value, str) or not value.strip():
            kit._invalid("paths[%d] 必须是字符串路径" % i, "paths")
        value = value.strip()
        if not os.path.isabs(value):
            kit._invalid("paths[%d] 必须是绝对路径" % i, "paths")
        paths.append(os.path.abspath(value))
    return {"paths": paths}


# ============================================================
# 装配
# ============================================================
_SPEC = kit.ServiceSpec(
    version=SERVICE_VERSION,
    scope=LIBRARY_SCOPE,
    ops=OPS,
    default_op=DEFAULT_OP,
    validators={
        "library.scan": _validate_scan,
        "library.thumbs": _validate_thumbs,
    },
    runners={
        "library.scan": _op_scan,
        "library.thumbs": _op_thumbs,
    },
    heartbeat_seconds=HEARTBEAT_SECONDS,
    timeouts=OP_TIMEOUTS_SECONDS,
)


def main(argv=None):
    """执行一次服务请求；返回进程退出码（0=ok，1=failed/timeout）。"""
    return kit.main(_SPEC, argv)


__all__ = [
    "SERVICE_VERSION",
    "OPS",
    "ServiceError",
    "thumb_cache_name",
    "validate_request",
    "main",
]

# 供测试直接复用骨架校验（validate_request(payload, spec)）
validate_request = kit.validate_request
