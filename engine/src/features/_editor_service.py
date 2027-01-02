# -*- coding: utf-8 -*-
"""editor-service —— 无 Qt 字幕编辑服务（Round6 契约 / ADR-0003，四类操作）。

协议（contracts/editor-service.schema.json，ADR-0003 §4）
--------------------------------------------------------
* **stdin** 读一个 UTF-8 JSON 请求；进程只处理一次，处理后退出。
* **stdout** 恰好一个响应 JSON（ok / failed / timeout；编辑 op 无 partial）。
* **stderr** 全部为 NDJSON：``log`` / ``progress`` 事件，scope 恒为 "edit"。
* 任何引擎导入 banner / ``print`` 都在导入前被 :class:`_StdoutCapture` 接管
  （_service_kit.main 骨架），转成 stderr 的 ``log`` 事件，绝不污染 stdout。

设计边界（ADR-0003 §2，引擎零改动）
----------------------------------
* 不新写第二套编辑引擎：四类 op 全部经权威引擎 ``subtitle_editor_core``——
  - ``editor.load``      → ``SubtitleDoc.load_file``（宽松解析 + speaker 剥前缀）
  - ``editor.save``      → ``SubtitleDoc.to_bytes``（字节不变式：UTF-8±BOM /
    原 newline / ``HH:MM:SS,mmm`` / ``[说话人N]`` 前缀拼回）；export-ass 走
    ``render_ass``（恒 PlayRes 1920x1080、UTF-8+LF）；export-srt + split 走
    ``split_by_speaker``（``-说话人N`` / ``-无归属`` 分轨）
  - ``editor.transform`` → 12 种 action 判别联合逐一映射引擎原语
    （shift/shift-all/set-boundary/split/merge/delete/insert/fix-overlaps/
    clamp-zero/renumber/stats/render-ass）；变换在**入参深拷贝**上进行，
    要么全成要么报错回滚（错误信封 result 恒 null）。
  - ``editor.waveform``  → ``features/_waveform``（subtitle_editor_media 提取
    副本，ffmpeg 管道 200pps，磁盘缓存 ``<数据根>/data/waveform_cache/``，
    空闲 180s + 硬 600s 双看门狗）
* 非错误口径（ADR-0003 §4 冻结）：空选中/无重叠/无零长条等「无可操作」→
  transform 成功 ``changed:false`` + 提示文案入 label（``nothing-to-do``
  不是错误码）；波形无音轨 → 成功 ``hasAudio:false, peaks:[]``（``no-audio``
  不是错误码）。
* 样式持久化（D8）：``<数据根>/data/subtitle_style.json`` 原子读写，
  不进 settings schema。
* 超时（D12）：load/save/transform 固定 30s，waveform 无 deadline（双看门狗
  在 op 内）；params 不携带 timeoutMs。心跳 15s。
* 学习库零接触：本服务不读写 subtitle_learned_kb.json。
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import shutil
import subprocess
import time

from features import _service_kit as kit

SERVICE_VERSION = "1.0.0"

#: 四类操作（ADR-0003 D3）
OPS = ("editor.load", "editor.save", "editor.transform", "editor.waveform")
DEFAULT_OP = "editor.load"
#: stderr 事件 scope（ADR-0003 D11：编辑事件复用 subtitle:log/progress）
EDITOR_SCOPE = "edit"
#: 心跳节奏（D12：心跳 15s）
HEARTBEAT_SECONDS = 15
#: 固定超时（秒；D12：load/save/transform 30s，waveform 交给双看门狗）
OP_TIMEOUTS_SECONDS = {
    "editor.load": 30,
    "editor.save": 30,
    "editor.transform": 30,
    "editor.waveform": 0,
}
#: 波形空闲看门狗（D9：idle 180s 无进度即终止；硬 600s 在 _waveform.extract_peaks）
WAVEFORM_IDLE_SECONDS = 180

#: 契约错误码 retryable 口径（ADR-0003 §4 + schema examples）：
#: timeout / save-failed / waveform-failed 可重试；load-failed /
#: boundary-too-short / invalid-* / not-found / internal 不可重试。
kit.ServiceError.RETRYABLE = {"timeout", "save-failed", "waveform-failed"}
ServiceError = kit.ServiceError

_SPLIT_INVALID_FN = re.compile(r'[\\/:*?"<>|\r\n]+')
_STYLE_COLOR_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")
_STYLE_BOOL_KEYS = ("bold", "italic", "underline", "strikeout")
_STYLE_NUM_KEYS = ("size", "outline", "shadow", "margin_v", "margin_l",
                   "margin_r", "scale_x", "scale_y", "spacing")


# ============================================================
# 数据根 / 样式（D8）
# ============================================================
def _resolve_data_root():
    from features._api.runtime import _data_root  # noqa: PLC0415
    return _data_root()


def _style_path():
    return os.path.join(_resolve_data_root(), "data", "subtitle_style.json")


def _style_sidecar_path(file_path):
    """按轨样式侧车路径：<数据根>/data/subtitle_styles/<sha256(规范路径)>.json。"""
    norm = os.path.normcase(os.path.normpath(os.path.abspath(str(file_path))))
    digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()
    return os.path.join(_resolve_data_root(), "data", "subtitle_styles",
                        digest + ".json")


def _write_style_json_atomic(path, payload):
    """原子写样式 JSON（tmp + os.replace），失败抛 save-failed。"""
    tmp = path + ".tmp"
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except OSError as e:
        raise ServiceError("save-failed", "写入字幕样式失败：%s" % kit._brief(str(e)))


def _load_style():
    """读 subtitle_style.json（缺文件 / 坏 JSON → 引擎缺省样式，21 键恒全）。"""
    import subtitle_editor_core as _core  # noqa: PLC0415 —— 引擎惰性导入
    st = dict(_core.ASS_DEFAULT_STYLE)
    try:
        with open(_style_path(), encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:  # noqa: BLE001
        return st
    if isinstance(data, dict):
        for k in _core.ASS_DEFAULT_STYLE:
            v = data.get(k)
            if v is not None:
                st[k] = v
    return st


def _persist_style(style):
    """原子写 subtitle_style.json（D8：tmp + os.replace）。"""
    import subtitle_editor_core as _core  # noqa: PLC0415
    payload = {k: style.get(k, _core.ASS_DEFAULT_STYLE[k])
               for k in _core.ASS_DEFAULT_STYLE}
    path = _style_path()
    tmp = path + ".tmp"
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except OSError as e:
        raise ServiceError("save-failed", "写入字幕样式失败：%s" % kit._brief(str(e)))


def _persist_track_style(style, file_path):
    """保存某一条轨道的样式到它自己的侧车文件（不改全局默认样式）。"""
    import subtitle_editor_core as _core  # noqa: PLC0415
    src = style if isinstance(style, dict) and style else _load_style()
    payload = {k: src.get(k, _core.ASS_DEFAULT_STYLE[k])
               for k in _core.ASS_DEFAULT_STYLE}
    _write_style_json_atomic(_style_sidecar_path(file_path), payload)


def _load_track_style_sidecar(file_path):
    """读取该文件专属样式侧车；不存在或损坏时返回 None（由调用方走默认样式）。"""
    import subtitle_editor_core as _core  # noqa: PLC0415
    try:
        with open(_style_sidecar_path(file_path), encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(data, dict):
        return None
    st = dict(_core.ASS_DEFAULT_STYLE)
    for k in _core.ASS_DEFAULT_STYLE:
        v = data.get(k)
        if v is not None:
            st[k] = v
    return st


# ============================================================
# DTO <-> 引擎 Cue
# ============================================================
def _cues_from_dto(raw, field="cues"):
    """EditorCue[] -> [Cue]（结构非法一律 invalid-cues）。

    * startMs/endMs：int >= 0；**允许零长 / 倒挂**（引擎
      ``Cue.duration=max(0,end-start)`` 容忍，``clamp-zero`` 原语专修）。
    * speaker：空串=无归属；null 归一 ""。
    * text：内部换行归一 LF（防 ``\\r\\n`` 混入把 to_bytes 撑成 ``\\r\\r\\n``）。
    """
    import subtitle_editor_core as _core  # noqa: PLC0415
    if not isinstance(raw, list):
        raise ServiceError("invalid-cues", "cues 必须是数组。")
    out = []
    for i, item in enumerate(raw):
        fld = "%s[%d]" % (field, i)
        if not isinstance(item, dict):
            raise ServiceError("invalid-cues", "%s 必须是 JSON 对象。" % fld)
        extra = [k for k in item
                 if k not in ("startMs", "endMs", "text", "speaker")]
        if extra:
            raise ServiceError("invalid-cues", "%s 不支持的字段：%s。"
                               % (fld, "、".join(extra)))
        missing = [k for k in ("startMs", "endMs", "text") if k not in item]
        if missing:
            raise ServiceError("invalid-cues", "%s 缺少必填字段：%s。"
                               % (fld, "、".join(missing)))
        start, end, text = item["startMs"], item["endMs"], item["text"]
        for name, v in (("startMs", start), ("endMs", end)):
            if isinstance(v, bool) or not isinstance(v, int) or v < 0:
                raise ServiceError("invalid-cues",
                                   "%s.%s 必须是 >=0 的整数。" % (fld, name))
        if not isinstance(text, str):
            raise ServiceError("invalid-cues", "%s.text 必须是字符串。" % fld)
        speaker = item.get("speaker")
        if speaker is None:
            speaker = ""
        if not isinstance(speaker, str):
            raise ServiceError("invalid-cues",
                               "%s.speaker 必须是字符串或 null。" % fld)
        body = str(text).replace("\r\n", "\n").replace("\r", "\n")
        out.append(_core.Cue(start, end, body, speaker))
    return out


def _cues_to_dto(cues):
    """[Cue] -> EditorCue[]（speaker 恒显式输出，空串=无归属）。"""
    return [{"startMs": int(c.start), "endMs": int(c.end),
             "text": str(getattr(c, "text", "") or ""),
             "speaker": str(getattr(c, "speaker", "") or "")}
            for c in cues]


def _stats_to_dto(st):
    """引擎 stats() -> EditorStats（count→nCues / chars→totalChars / zero→tooShort）。"""
    return {"nCues": int(st.get("count", 0)),
            "totalChars": int(st.get("chars", 0)),
            "overlaps": int(st.get("overlaps", 0)),
            "tooShort": int(st.get("zero", 0))}


def _cue_tuples(cues):
    return [(c.start, c.end, c.text, c.speaker) for c in cues]


# ============================================================
# params 校验（validate_request 由 kit 骨架调用）
# ============================================================
def _validate_load(part):
    part = kit._obj(part, "params")
    kit._reject_unknown(part, ("file", "kind"))
    kind = part.get("kind")
    if kind is not None and kind not in ("subtitle", "danmaku"):
        kit._invalid("kind 只能是 subtitle/danmaku", "kind")
    return {"file": kit._read_path(part, "file", required=True, nullable=False),
            "kind": kind}


def _validate_save_meta(raw):
    meta = kit._obj(raw, "meta")
    kit._reject_unknown(meta, ("newline", "hasBom"))
    newline = meta.get("newline")
    if newline not in ("\r\n", "\n"):
        kit._invalid('newline 只能是 "\\r\\n" 或 "\\n"', "meta.newline")
    has_bom = kit._read_bool(meta, "hasBom", None) \
        if "hasBom" in meta else None
    if has_bom is None:
        kit._invalid("缺少必填字段", "meta.hasBom")
    return {"newline": newline, "has_bom": bool(has_bom)}


def _validate_save(part):
    part = kit._obj(part, "params")
    kit._reject_unknown(part, ("file", "cues", "meta", "mode", "speakerMode",
                               "style", "persistStyle", "persistStyleFor", "tracks"))
    file_path = kit._read_path(part, "file", required=True, nullable=False)
    cues = _cues_from_dto(part.get("cues"))
    meta = _validate_save_meta(part.get("meta"))
    mode = part.get("mode")
    if mode not in ("save", "export-srt", "export-ass"):
        kit._invalid("mode 只能是 save/export-srt/export-ass", "mode")
    speaker_mode = part.get("speakerMode", "merged")
    if speaker_mode not in ("merged", "split"):
        kit._invalid("speakerMode 只能是 merged/split", "speakerMode")
    style = None
    if "style" in part:
        style = _validate_style(part["style"])
    tracks = None
    if "tracks" in part and part["tracks"] is not None:
        raw_tracks = part["tracks"]
        if not isinstance(raw_tracks, list):
            kit._invalid("tracks 必须是数组", "tracks")
        tracks = []
        for i, item in enumerate(raw_tracks):
            fld = "tracks[%d]" % i
            tr = kit._obj(item, fld)
            extra = [k for k in tr if k not in ("cues", "style", "kind")]
            if extra:
                kit._invalid("不支持的字段：%s" % "、".join(extra), fld)
            tcues = _cues_from_dto(tr.get("cues"), field=fld + ".cues")
            tstyle = None
            if tr.get("style") is not None:
                tstyle = _validate_style(tr["style"], fld + ".style")
            kind = tr.get("kind")
            if kind is not None and kind not in ("subtitle", "danmaku"):
                kit._invalid("kind 只能是 subtitle/danmaku", fld + ".kind")
            tracks.append({"cues": tcues, "style": tstyle, "kind": kind})
    persist = kit._read_bool(part, "persistStyle", False)
    persist_style_for = part.get("persistStyleFor")
    if persist_style_for is not None:
        if not isinstance(persist_style_for, str) or not persist_style_for.strip():
            kit._invalid("必须是非空路径字符串", "persistStyleFor")
        persist_style_for = persist_style_for.strip()
    return {"file": file_path, "cues": cues, "meta": meta, "mode": mode,
            "speaker_mode": speaker_mode, "style": style,
            "persist_style": persist, "persist_style_for": persist_style_for,
            "tracks": tracks}


def _validate_style(raw, field="style"):
    """AssStyle 21 键逐字校验（required 全 + additionalProperties:false）。"""
    import subtitle_editor_core as _core  # noqa: PLC0415
    st = kit._obj(raw, field)
    extra = [k for k in st if k not in _core.ASS_DEFAULT_STYLE]
    if extra:
        raise ServiceError("invalid-request", "%s 不支持的字段：%s"
                           % (field, "、".join(extra)))
    missing = [k for k in _core.ASS_DEFAULT_STYLE if k not in st]
    if missing:
        raise ServiceError("invalid-request", "%s 缺少必填字段：%s"
                           % (field, "、".join(missing)))
    if not isinstance(st["font"], str) or not st["font"].strip():
        raise ServiceError("invalid-request", "%s.font 必须是非空字符串" % field)
    for k in ("color", "outline_color", "back_color"):
        v = st[k]
        if not isinstance(v, str):
            raise ServiceError("invalid-request", "%s.%s 必须是字符串" % (field, k))
        # 颜色必须可换算成 ASS：支持 #RGB / #RRGGBB / #RRGGBBAA，非法值不能静默
        # 通过（否则 _ass_color 会回落成白色，预览与导出对不上）。
        if not _STYLE_COLOR_RE.match(v.strip()):
            raise ServiceError("invalid-request",
                               "%s.%s 必须是 #RRGGBB（可用 #RGB / #RRGGBBAA）：%r"
                               % (field, k, v))
    for k in _STYLE_BOOL_KEYS:
        if not isinstance(st[k], bool):
            raise ServiceError("invalid-request", "%s.%s 必须是布尔值" % (field, k))
    for k in _STYLE_NUM_KEYS:
        v = st[k]
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise ServiceError("invalid-request", "%s.%s 必须是数字" % (field, k))
    align = st["alignment"]
    if isinstance(align, bool) or not isinstance(align, int) \
            or not 1 <= align <= 9:
        raise ServiceError("invalid-request", "%s.alignment 必须是 1-9 的整数" % field)
    bs = st["border_style"]
    if isinstance(bs, bool) or not isinstance(bs, int) or bs not in (1, 3):
        raise ServiceError("invalid-request", "%s.border_style 只能是 1 或 3" % field)
    for k in ("pos_x", "pos_y"):
        v = st[k]
        if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float))):
            raise ServiceError("invalid-request", "%s.%s 必须是数字或 null" % (field, k))
    return dict(st)


def _read_indices(obj, key="indices", min_items=1):
    val = obj.get(key)
    if not isinstance(val, list) or len(val) < min_items:
        kit._invalid("必须是数组且至少 %d 项" % min_items, "action." + key)
    out = []
    for i, v in enumerate(val):
        if isinstance(v, bool) or not isinstance(v, int) or v < 0:
            kit._invalid("必须是 >=0 的整数下标", "%s[%d]" % (key, i))
        out.append(v)
    return out


def _req_int(obj, key, minimum=None, maximum=None):
    if key not in obj:
        kit._invalid("缺少必填字段", "action." + key)
    return kit._read_int(obj, key, None, minimum=minimum, maximum=maximum)


def _validate_action(raw):
    """action 判别联合（12 种）规范化；未知 type → invalid-request。"""
    act = kit._obj(raw, "action")
    t = act.get("type")
    if t == "shift":
        kit._reject_unknown(act, ("type", "indices", "deltaMs", "keepOrder"))
        return {"type": t, "indices": _read_indices(act),
                "delta_ms": _req_int(act, "deltaMs"),
                "keep_order": kit._read_bool(act, "keepOrder", True)}
    if t == "shift-all":
        kit._reject_unknown(act, ("type", "deltaMs"))
        return {"type": t, "delta_ms": _req_int(act, "deltaMs")}
    if t == "set-boundary":
        kit._reject_unknown(act, ("type", "index", "which", "ms"))
        which = act.get("which")
        if which not in ("start", "end"):
            kit._invalid('which 只能是 "start" 或 "end"', "action.which")
        return {"type": t, "index": _req_int(act, "index", minimum=0),
                "which": which, "ms": _req_int(act, "ms", minimum=0)}
    if t == "split":
        kit._reject_unknown(act, ("type", "index", "atMs", "minDurMs"))
        return {"type": t, "index": _req_int(act, "index", minimum=0),
                "at_ms": _req_int(act, "atMs", minimum=0),
                "min_dur": kit._read_int(act, "minDurMs", 40, minimum=1)}
    if t == "merge":
        kit._reject_unknown(act, ("type", "indices", "sep"))
        # sep 缺省 " "（引擎 merge_cues 缺省）；不 strip——空格分隔符是合法显式值
        sep = act.get("sep", " ")
        if not isinstance(sep, str):
            kit._invalid("必须是字符串", "action.sep")
        return {"type": t, "indices": _read_indices(act, min_items=2),
                "sep": sep}
    if t == "delete":
        kit._reject_unknown(act, ("type", "indices"))
        return {"type": t, "indices": _read_indices(act)}
    if t == "insert":
        kit._reject_unknown(act, ("type", "atMs", "durationMs", "text"))
        text = act.get("text", "")
        if text is None:
            text = ""
        if not isinstance(text, str):
            kit._invalid("必须是字符串", "action.text")
        return {"type": t, "at_ms": _req_int(act, "atMs", minimum=0),
                "duration_ms": kit._read_int(act, "durationMs", 1500, minimum=1),
                "text": text.replace("\r\n", "\n").replace("\r", "\n")}
    if t == "fix-overlaps":
        kit._reject_unknown(act, ("type", "gapMs"))
        return {"type": t,
                "gap_ms": kit._read_int(act, "gapMs", 1, minimum=0)}
    if t == "clamp-zero":
        kit._reject_unknown(act, ("type",))
        return {"type": t}
    if t == "renumber":
        kit._reject_unknown(act, ("type",))
        return {"type": t}
    if t == "stats":
        kit._reject_unknown(act, ("type",))
        return {"type": t}
    if t == "render-ass":
        kit._reject_unknown(act, ("type", "style", "playRes"))
        play_res = act.get("playRes", [1920, 1080])
        if (not isinstance(play_res, list) or len(play_res) != 2
                or any(isinstance(v, bool) or not isinstance(v, int) or v <= 0
                       for v in play_res)):
            kit._invalid("必须是 [宽, 高] 两个正整数", "action.playRes")
        return {"type": t, "style": _validate_style(act.get("style"),
                                                   "action.style"),
                "play_res": [int(play_res[0]), int(play_res[1])]}
    raise ServiceError("invalid-request", "请求参数不合法：action 类型未知。")


def _validate_transform(part):
    part = kit._obj(part, "params")
    kit._reject_unknown(part, ("cues", "action"))
    cues = _cues_from_dto(part.get("cues"))
    action = _validate_action(part.get("action"))
    return {"cues": cues, "action": action}


def _validate_waveform(part):
    part = kit._obj(part, "params")
    kit._reject_unknown(part, ("file", "peaksPerSec"))
    return {"file": kit._read_path(part, "file", required=True, nullable=False),
            "peaks_per_sec": kit._read_int(part, "peaksPerSec", 200,
                                           minimum=1, maximum=2000)}


# ============================================================
# save 小工具
# ============================================================
def _write_with_bak(path, data, emitter):
    """写出字节流；.bak 首次覆盖（目标存在且无同名 .bak 才留，D7）。

    返回是否新建了 .bak。写出失败 → save-failed（retryable）。
    """
    bak_created = False
    if os.path.isfile(path):
        bak = path + ".bak"
        if not os.path.exists(bak):
            try:
                shutil.copyfile(path, bak)
                bak_created = True
                emitter.log("已备份原文件：%s" % os.path.basename(bak), "dim")
            except OSError as e:
                raise ServiceError("save-failed", "备份原文件失败：%s"
                                   % kit._brief(str(e)))
    parent = os.path.dirname(os.path.abspath(path)) or "."
    if not os.path.isdir(parent):
        raise ServiceError("save-failed", "目标目录不存在：%s" % parent)
    try:
        with open(path, "wb") as fh:
            fh.write(data)
    except OSError as e:
        raise ServiceError("save-failed", "写出字幕文件失败：%s"
                           % kit._brief(str(e)))
    return bak_created


def _split_targets(path):
    """export-srt + split 的落点：file 为基路径（已存在目录时视为输出目录）。

    返回 (输出目录, 基名)：基路径 ``D:\\素材\\ep01_split`` →
    ``("D:\\素材", "ep01_split")``；目录 ``D:\\素材\\ep01_split`` →
    ``("D:\\素材\\ep01_split", "ep01_split")``。分轨文件名 = ``<基名>-说话人N``
    / ``<基名>-无归属``。
    """
    norm = os.path.normpath(path)
    if os.path.isdir(norm):
        return norm, os.path.basename(norm)
    parent = os.path.dirname(norm) or "."
    stem = os.path.splitext(os.path.basename(norm))[0] or "subtitles"
    return parent, stem


def _track_suffix(spk):
    """说话人标签 → 分轨文件名后缀（``-说话人N`` / ``-无归属``，D7）。"""
    label = str(spk or "").strip() or "无归属"
    return "-" + _SPLIT_INVALID_FN.sub("_", label)


# ============================================================
# 弹幕 JSON（YouTube live_chat / 标准化 JSONL）→ Cue
# ============================================================
#: 单条弹幕导入为字幕条时的默认显示时长（毫秒）。
DANMAKU_HOLD_MS = 4000
#: 解析成功但不进字幕的「非聊天」类型（系统提示 / 占位符等）。
_DANMAKU_SKIP_KINDS = ("system", "mode", "placeholder", "other")


def _is_danmaku_path(path):
    """按扩展名判定是否走弹幕导入：.live_chat.json / .normalized.jsonl / .json / .jsonl。"""
    low = str(path or "").lower()
    return low.endswith((".json", ".jsonl"))


def _danmaku_cues(path):
    """弹幕 JSON → [Cue]。返回 (cues, skipped)。

    每条聊天消息一条字幕：start=t_ms，end=t_ms+DANMAKU_HOLD_MS（允许重叠，
    弹幕本身就是并发上屏）；正文折叠空白成单行；SuperChat 前缀金额。
    非聊天类型（system/mode/placeholder/other）、无时间戳、空正文计入 skipped。
    """
    import subtitle_editor_core as _core  # noqa: PLC0415
    try:
        from features.danmaku.runtime import normalize_chat as _nc  # noqa: PLC0415
    except Exception as e:  # noqa: BLE001
        raise ServiceError("load-failed", "弹幕解析器不可用：%s" % kit._brief(str(e)))
    try:
        rows = _nc.parse_rows(path)
    except OSError as e:
        raise ServiceError("load-failed", "读取弹幕文件失败：%s" % kit._brief(str(e)))
    except Exception as e:  # noqa: BLE001
        raise ServiceError("load-failed", "解析弹幕文件失败：%s" % kit._brief(str(e)))
    if not rows:
        raise ServiceError("load-failed",
                           "未在 JSON 中找到弹幕条目（支持 YouTube live_chat、翻译产物 *.live_chat.zh.json 与标准化 JSONL）。")
    cues = []
    skipped = 0
    for row in rows:
        t = row.get("t_ms")
        kind = str(row.get("kind") or "chat").strip().lower()
        # 保留显式换行（例如双语弹幕的「上原下中」两行排版）；
        # 若单行内是「原文 | 中文」形式，也自动拆为两行。
        raw_lines = str(row.get("text") or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
        clean_lines = [" ".join(ln.split()) for ln in raw_lines]
        clean_lines = [ln for ln in clean_lines if ln]
        if len(clean_lines) == 1:
            m_bi = re.match(r"^(.*?)\s*[|｜]\s*(.+)$", clean_lines[0])
            if m_bi:
                left, right = m_bi.group(1).strip(), m_bi.group(2).strip()
                if left and right and re.search(r"[\u4e00-\u9fff]", right):
                    clean_lines = [left, right]
        text = "\n".join(clean_lines)
        if isinstance(t, bool) or not isinstance(t, (int, float)) or t < 0:
            skipped += 1
            continue
        if kind in _DANMAKU_SKIP_KINDS or not text:
            skipped += 1
            continue
        if kind == "gift" and text == "gift":
            skipped += 1
            continue
        amount = str(row.get("amount") or "").strip()
        if kind == "superchat" and amount:
            text = "[SuperChat %s] %s" % (amount, text)
            speaker = "SuperChat"
            hold_ms = 6000
        else:
            speaker = "弹幕"
            hold_ms = DANMAKU_HOLD_MS
        start = int(t)
        cues.append(_core.Cue(start, start + hold_ms, text, speaker))
    if not cues:
        raise ServiceError("load-failed", "弹幕文件中没有可导入的聊天消息。")
    return cues, skipped


#: 非字幕扩展名黑名单：即便调用方绕过文件对话框指定，服务层同样拒绝。
_FORBIDDEN_SUBTITLE_EXTS = frozenset({
    ".mp4", ".mkv", ".avi", ".mov", ".webm", ".flv", ".wmv", ".m4v", ".ts", ".m2ts",
    ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tif", ".tiff",
    ".zip", ".rar", ".7z", ".gz", ".tar", ".exe", ".dll", ".pdf", ".doc", ".docx",
    ".xls", ".xlsx", ".ppt", ".pptx",
})


_BINARY_MAGIC_PREFIXES = (
    b"\x89PNG", b"\xff\xd8\xff", b"GIF87a", b"GIF89a", b"PK\x03\x04",
    b"Rar!", b"7z\xbc\xaf\x27\x1c", b"%PDF-", b"MZ", b"\x7fELF",
    b"RIFF", b"\x1a\x45\xdf\xa3",
)


def _looks_like_binary_bytes(data):
    """判定原始字节是否为已知二进制/媒体容器（UTF-16 BOM 文本除外）。"""
    if not data:
        return False
    head = bytes(data[:4096])
    for magic in _BINARY_MAGIC_PREFIXES:
        if head.startswith(magic):
            return True
    if head[4:8] == b"ftyp":
        return True
    is_utf16 = head[:2] in (b"\xff\xfe", b"\xfe\xff") or head[:4] in (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")
    if not is_utf16 and b"\x00" in head:
        return True
    return False


_ASS_STYLE_DEF_RE = re.compile(r"^\s*Style:\s*(.+)$", re.MULTILINE)
_ASS_OVERRIDE_RE = re.compile(r"\{[^}]*\\[a-zA-Z0-9]+[^}]*\}")


def _ass_style_warnings(raw_text):
    """检测 ASS 多组 Style 或行内覆盖标签，返回如实提示文案。"""
    warnings = []
    style_defs = {m.group(1).strip() for m in _ASS_STYLE_DEF_RE.finditer(raw_text)}
    if len(style_defs) > 1:
        warnings.append(
            "该 ASS 含 %d 组不同 Style 样式；编辑器按当前面板样式渲染与导出，"
            "不会改动原文件，请导出为新文件保留原件。" % len(style_defs)
        )
    hits = 0
    for line in raw_text.splitlines():
        if line.startswith("Dialogue:") and _ASS_OVERRIDE_RE.search(line):
            hits += 1
            if hits >= 5:
                break
    if hits > 0:
        warnings.append("该 ASS 正文含行内覆盖标签（如 \\b/\\pos），编辑导出后将按面板统一渲染。")
    return warnings


# ============================================================
# editor.load（ADR-0003 §5.1）
# ============================================================
def _op_editor_load(p, emitter, deadline):
    import subtitle_editor_core as _core  # noqa: PLC0415
    path = p["file"]
    kind = p.get("kind")
    kit._deadline_check(deadline)
    if not os.path.exists(path):
        raise ServiceError("not-found", "字幕文件不存在：%s" % path)
    is_dm = _is_danmaku_path(path)
    if kind == "subtitle" and is_dm:
        raise ServiceError("load-failed", "所选文件是弹幕 JSON，请使用「导入弹幕」入口。")
    if kind == "danmaku" and not is_dm:
        raise ServiceError("load-failed", "弹幕导入需要 JSON / JSONL 文件。")
    if not is_dm and os.path.splitext(path)[1].lower() in _FORBIDDEN_SUBTITLE_EXTS:
        raise ServiceError(
            "load-failed",
            "不支持作为字幕打开的文件类型（%s），请选择 SRT 或 ASS/SSA 字幕文件。"
            % os.path.splitext(path)[1].lower(),
        )
    doc = _core.SubtitleDoc()
    if is_dm:
        # 弹幕 JSON（.live_chat.json / 标准化 .jsonl）→ 字幕条：只读不写，
        # 保存仍走编辑器（SRT/ASS）由用户另选目标。
        cues, skipped = _danmaku_cues(path)
        doc.cues = cues
        doc.newline = "\n"
        doc.has_bom = False
        doc.src_encoding = "utf-8"
        doc.path = path
        if skipped:
            emitter.log("跳过 %d 条非聊天弹幕（系统消息 / 无时间戳 / 空正文）" % skipped, "dim")
        emitter.log("导入弹幕 %d 条" % len(cues), "ok")
        # 弹幕轨独立样式：默认字号沿用旧版 36 的观感；之后在弹幕轨上调整字号 /
        # 颜色等只影响这条弹幕轨（render_ass_tracks 按轨独立 Style 渲染）。
        dm_style = _load_style()
        try:
            dm_style["size"] = min(int(dm_style.get("size", 32) or 32), 36)
        except (TypeError, ValueError):
            dm_style["size"] = 36
        return {
            "kind": "danmaku",
            "cues": _cues_to_dto(doc.cues),
            "meta": {
                "encoding": "utf-8",
                "newline": "\n",
                "hasBom": False,
                "path": path,
                "skippedLines": int(skipped),
            },
            "style": dm_style,
            "stats": _stats_to_dto(_core.stats(doc.cues)),
        }
    try:
        with open(path, "rb") as fh:
            raw_bytes = fh.read()
    except OSError as e:
        raise ServiceError("load-failed", "读取字幕文件失败：%s" % kit._brief(str(e)))
    if _looks_like_binary_bytes(raw_bytes):
        raise ServiceError("load-failed", "所选文件是二进制/媒体文件，不是 SRT 或 ASS 文本字幕。")
    try:
        n_cues, skipped = doc.load_bytes(raw_bytes, path)
    except Exception as e:  # noqa: BLE001
        raise ServiceError("load-failed", "解析字幕文件失败：%s" % kit._brief(str(e)))
    if n_cues == 0 and skipped > 0:
        raise ServiceError(
            "load-failed",
            "未能解析出任何字幕条目（跳过 %d 行非时间轴内容），请确认文件为有效的 SRT 或 ASS/SSA 字幕。"
            % int(skipped),
        )
    if skipped:
        emitter.log("跳过 %d 行无法解析的条目" % skipped, "warn")
    emitter.log("载入 %d 条字幕" % n_cues, "ok")
    # 样式优先级：本文件保存过的侧车样式 > ASS 文件内嵌样式 / 全局默认样式。
    raw_text = _core.decode_any(raw_bytes)
    style = _load_style()
    warnings = _ass_style_warnings(raw_text) if _core._looks_like_ass(raw_text) else []
    sidecar_style = _load_track_style_sidecar(os.path.abspath(path))
    if sidecar_style is not None:
        style = sidecar_style
    else:
        try:
            if _core._looks_like_ass(raw_text):
                parsed = _core.parse_ass_style(raw_text)
                if parsed:
                    merged = dict(_core.ASS_DEFAULT_STYLE)
                    merged.update(parsed)
                    style = merged
        except Exception as e:  # noqa: BLE001
            emitter.log("读取 ASS 样式失败，沿用默认样式：%s" % kit._brief(str(e)), "dim")
    result = {
        "kind": "subtitle",
        "cues": _cues_to_dto(doc.cues),
        "meta": {
            "encoding": str(doc.src_encoding or "utf-8"),
            "newline": doc.newline if doc.newline in ("\r\n", "\n") else "\n",
            "hasBom": bool(doc.has_bom),
            "path": path,
            "skippedLines": int(skipped),
        },
        "style": style,
        "stats": _stats_to_dto(_core.stats(doc.cues)),
    }
    if warnings:
        result["warnings"] = warnings
    return result


# ============================================================
# editor.save（ADR-0003 §5.2 / D7 / D8）
# ============================================================
def _op_editor_save(p, emitter, deadline):
    import subtitle_editor_core as _core  # noqa: PLC0415
    mode = p["mode"]
    kit._deadline_check(deadline)
    files = []
    bak_created = False

    ass_stats = None
    if mode == "export-ass":
        # 恒 UTF-8+LF、无 BOM；render_ass_tracks_ex 弹性泳道 + 顺延不丢弃，返回统计。
        style = p["style"] or _load_style()
        lanes = p.get("tracks")
        if lanes:
            text, ass_stats = _core.render_ass_tracks_ex(
                [{"cues": tr["cues"], "style": tr["style"] or style,
                  "kind": tr["kind"]} for tr in lanes], (1920, 1080))
            n_out = sum(1 for tr in lanes for c in tr["cues"]
                        if str(getattr(c, "text", "") or "").strip())
            track_note = "，%d 轨" % len(lanes)
        else:
            text, ass_stats = _core.render_ass_tracks_ex(
                [{"cues": p["cues"], "style": style}], (1920, 1080))
            n_out = sum(1 for c in p["cues"]
                        if str(getattr(c, "text", "") or "").strip())
            track_note = ""
        data = text.encode("utf-8")
        data = text.encode("utf-8")
        bak_created = _write_with_bak(p["file"], data, emitter)
        files.append({"path": p["file"], "bytes": len(data), "nCues": n_out})
        emitter.log("导出 ASS：%s（%d 条%s）" % (os.path.basename(p["file"]),
                                              n_out, track_note), "ok")
    elif mode == "export-srt" and p["speaker_mode"] == "split":
        # 分轨多文件：split_by_speaker 顺序 = 首次出场顺序，无归属轨恒最后
        out_dir, stem = _split_targets(p["file"])
        if not os.path.isdir(out_dir):
            raise ServiceError("save-failed", "目标目录不存在：%s" % out_dir)
        groups = _core.split_by_speaker(p["cues"])
        for spk, group in groups:
            out_path = os.path.join(
                out_dir, "%s%s.srt" % (stem, _track_suffix(spk)))
            doc = _core.SubtitleDoc(cues=list(group),
                                    newline=p["meta"]["newline"],
                                    has_bom=p["meta"]["has_bom"],
                                    path=out_path)
            data = doc.to_bytes()
            bak = _write_with_bak(out_path, data, emitter)
            bak_created = bak_created or bak
            files.append({"path": out_path, "bytes": len(data),
                          "nCues": len(group)})
            emitter.log("分轨导出：%s（%d 条，%s）"
                        % (os.path.basename(out_path), len(group),
                           spk or "无归属"), "dim")
    else:
        # save / export-srt(merged)：SubtitleDoc.to_bytes 字节不变式口径
        doc = _core.SubtitleDoc(cues=list(p["cues"]),
                                newline=p["meta"]["newline"],
                                has_bom=p["meta"]["has_bom"],
                                path=p["file"])
        data = doc.to_bytes()
        bak_created = _write_with_bak(p["file"], data, emitter)
        files.append({"path": p["file"], "bytes": len(data),
                      "nCues": len(p["cues"])})
        emitter.log("写出 %s（%d 条）" % (os.path.basename(p["file"]),
                                        len(p["cues"])), "ok")

    if p["persist_style"]:
        _persist_style(p["style"] or _load_style())
        emitter.log("字幕样式已保存", "dim")
    if mode == "save" and p.get("persist_style_for"):
        _persist_track_style(p["style"], p["persist_style_for"])
        emitter.log("字幕样式已保存到该轨配置（不影响全局默认）", "dim")
    if mode == "export-ass":
        out_encoding = "utf-8"
    else:
        out_encoding = "utf-8-sig" if p["meta"]["has_bom"] else "utf-8"
    result = {"files": files, "bakCreated": bak_created, "encoding": out_encoding}
    if ass_stats is not None:
        result["assStats"] = ass_stats
    return result


# ============================================================
# editor.transform（ADR-0003 §5.3：12 种 action，映射引擎原语）
# ============================================================
def _op_editor_transform(p, emitter, deadline):
    import subtitle_editor_core as _core  # noqa: PLC0415
    kit._deadline_check(deadline)
    # 入参 deepcopy 回滚：shift_cues / fix_overlaps 等原语是部分改（原地），
    # 变换在深拷贝副本上进行——报错即整体丢弃，绝不泄漏半成品（无 partial）。
    cues = copy.deepcopy(p["cues"])
    before_objs = list(cues)
    merged_indices = None
    before = _cue_tuples(cues)
    action = p["action"]
    t = action["type"]
    label = ""
    extra = None

    if t == "shift":
        delta = _core.shift_cues(cues, action["indices"], action["delta_ms"],
                                 action["keep_order"])
        changed = delta != 0
        label = "平移" if changed else "没有可平移的条目"
    elif t == "shift-all":
        delta = _core.shift_all(cues, action["delta_ms"])
        changed = delta != 0
        label = "整体平移" if changed else "没有可平移的条目"
    elif t == "set-boundary":
        index = action["index"]
        if not (0 <= index < len(cues)):
            raise ServiceError("invalid-request",
                               "set-boundary 下标越界：%d（共 %d 条）"
                               % (index, len(cues)))
        cue = cues[index]
        # 冻结裁决（ADR-0003 §5.3）：压短低于引擎 MIN_DURATION_MS=40 报
        # boundary-too-short——引擎 set_boundary 本身是钳制语义，服务前置收紧。
        if action["which"] == "start":
            if cue.end - action["ms"] < _core.MIN_DURATION_MS:
                raise ServiceError(
                    "boundary-too-short",
                    "改起点会把条目压短到 %dms 以下（当前终点 %dms）。"
                    % (_core.MIN_DURATION_MS, cue.end))
            _core.set_boundary(cues, index, "start", action["ms"])
            label = "改起点"
        else:
            if action["ms"] - cue.start < _core.MIN_DURATION_MS:
                raise ServiceError(
                    "boundary-too-short",
                    "改终点会把条目压短到 %dms 以下（当前起点 %dms）。"
                    % (_core.MIN_DURATION_MS, cue.start))
            _core.set_boundary(cues, index, "end", action["ms"])
            label = "改终点"
        changed = _cue_tuples(cues) != before
    elif t == "split":
        index = action["index"]
        if not (0 <= index < len(cues)):
            raise ServiceError("invalid-request",
                               "split 下标越界：%d（共 %d 条）"
                               % (index, len(cues)))
        if not _core.split_cue(cues, index, action["at_ms"],
                               action["min_dur"]):
            raise ServiceError("boundary-too-short",
                               "切分位置太靠近边界（每条至少保留 %dms）。"
                               % action["min_dur"])
        changed = True
        label = "切分"
    elif t == "merge":
        idxs = sorted({i for i in action["indices"] if 0 <= i < len(cues)})
        if len(idxs) < 2:
            changed = False
            label = "没有可合并的条目"
        else:
            new_idx = _core.merge_cues(cues, action["indices"], action["sep"])
            merged_indices = set(idxs)
            changed = True
            label = "合并"
            extra = {"index": int(new_idx)}
    elif t == "delete":
        n = _core.delete_cues(cues, action["indices"])
        changed = n > 0
        label = "删除" if changed else "没有可删除的条目"
    elif t == "insert":
        pos = _core.insert_cue(cues, action["at_ms"], action["duration_ms"],
                               action["text"])
        changed = True
        label = "插入"
        extra = {"index": int(pos)}
    elif t == "fix-overlaps":
        before_ov = _core.stats(cues)["overlaps"]
        fixed = _core.fix_overlaps(cues, action["gap_ms"])
        after_ov = _core.stats(cues)["overlaps"]
        changed = after_ov < before_ov
        if before_ov == 0:
            label = "没有需要修复的重叠"
            extra = None
        elif after_ov == 0 and changed:
            label = "修复重叠"
            extra = {"fixed": int(fixed), "remaining": 0}
        elif changed:
            label = "修复部分重叠（剩 %d 处）" % after_ov
            extra = {"fixed": int(fixed), "remaining": int(after_ov)}
        else:
            label = "无法自动消除重叠（剩 %d 处，请手动错开）" % after_ov
            extra = {"fixed": int(fixed), "remaining": int(after_ov)}
    elif t == "clamp-zero":
        fixed = _core.clamp_zero_length(cues)
        changed = fixed > 0
        if changed:
            label = "清理零时长"
            extra = {"fixed": int(fixed)}
        else:
            label = "没有零时长的条目"
    elif t == "renumber":
        n = _core.renumber(cues)
        changed = _cue_tuples(cues) != before
        label = "重新编号"
        extra = {"fixed": int(n)}
    elif t == "stats":
        changed = False
        label = "统计"
        extra = {"stats": _stats_to_dto(_core.stats(cues))}
    elif t == "render-ass":
        text = _core.render_ass(cues, action["style"],
                                tuple(action["play_res"]))
        changed = False
        label = "渲染 ASS"
        extra = {"ass": text}
    else:  # 校验层已拦，兜底
        raise ServiceError("invalid-request", "请求参数不合法：action 类型未知。")

    pos_of_id = {}
    for i, item in enumerate(cues):
        pos_of_id[id(item)] = i
    index_map = []
    for old_idx, obj in enumerate(before_objs):
        if merged_indices is not None and old_idx in merged_indices and isinstance(extra, dict) and "index" in extra:
            index_map.append(int(extra["index"]))
        else:
            index_map.append(int(pos_of_id.get(id(obj), -1)))
    result = {"cues": _cues_to_dto(cues), "changed": bool(changed),
              "label": label, "indexMap": index_map}
    if extra is not None:
        result["extra"] = extra
    return result


# ============================================================
# editor.waveform（ADR-0003 §5.4 / D9）
# ============================================================
def _media_has_audio(path, ffprobe):
    """ffprobe 探测音频轨；探测失败按 waveform-failed（不误报「无音轨」）。"""
    try:
        r = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "a",
             "-show_entries", "stream=index", "-of", "csv=p=0", path],
            capture_output=True, timeout=30)
    except Exception as e:  # noqa: BLE001
        raise ServiceError("waveform-failed", "探测音频轨失败：%s"
                           % kit._brief(str(e)))
    if r.returncode != 0:
        raise ServiceError("waveform-failed",
                           "探测音频轨失败：ffprobe 退出码 %d。" % r.returncode)
    return bool(r.stdout.strip())


def _op_editor_waveform(p, emitter, deadline):
    from features._waveform import WaveformCache, _ffprobe_of  # noqa: PLC0415
    from core.download.deps import ensure_ffmpeg  # noqa: PLC0415

    path = p["file"]
    pps = p["peaks_per_sec"]
    kit._deadline_check(deadline)
    if not os.path.isfile(path):
        raise ServiceError("not-found", "媒体文件不存在：%s" % path)
    try:
        ffmpeg_path, _ffprobe_path = ensure_ffmpeg(allow_download=False)
    except Exception as e:  # noqa: BLE001
        raise ServiceError("waveform-failed", "ffmpeg 不可用：%s"
                           % kit._brief(str(e)))

    # 空闲看门狗（180s 无进度即终止；硬 600s 由 _waveform.extract_peaks 自带）
    idle = {"until": time.monotonic() + WAVEFORM_IDLE_SECONDS}

    def _on_progress(pct):
        idle["until"] = time.monotonic() + WAVEFORM_IDLE_SECONDS
        value = max(0, min(100, int(pct or 0)))
        emitter.progress("波形提取 %d%%" % value, value, 100)

    def _should_stop():
        return time.monotonic() > idle["until"]

    emitter.log("提取波形（%d pps）" % pps, "dim")
    # 缓存目录 = <数据根>/data/waveform_cache（ADR-0003 D9）
    cache = WaveformCache(os.path.join(_resolve_data_root(), "data"),
                          ffmpeg_path, peaks_per_sec=pps)
    peaks, duration = cache.get_or_build(path, on_progress=_on_progress,
                                         should_stop=_should_stop)
    if time.monotonic() > idle["until"]:
        raise ServiceError("timeout",
                           "波形提取超过空闲看门狗（%ds 无进度），已终止。"
                           % WAVEFORM_IDLE_SECONDS, status="timeout")
    if peaks:
        return {"peaks": [int(v) for v in peaks],
                "durationSec": max(0.0, round(float(duration or 0.0), 3)),
                "hasAudio": True,
                "sampleCount": len(peaks)}
    # 空峰值：区分「无音轨」成功口径（D9 冻结：no-audio 不是错误码）与真失败
    if not _media_has_audio(path, _ffprobe_of(ffmpeg_path)):
        emitter.log("该媒体没有音频轨", "dim")
        return {"peaks": [], "durationSec": 0, "hasAudio": False,
                "sampleCount": 0}
    raise ServiceError("waveform-failed", "波形提取失败：媒体含音频轨但未产出峰值。")


# ============================================================
# 装配
# ============================================================
_SPEC = kit.ServiceSpec(
    version=SERVICE_VERSION,
    scope=EDITOR_SCOPE,
    ops=OPS,
    default_op=DEFAULT_OP,
    validators={
        "editor.load": _validate_load,
        "editor.save": _validate_save,
        "editor.transform": _validate_transform,
        "editor.waveform": _validate_waveform,
    },
    runners={
        "editor.load": _op_editor_load,
        "editor.save": _op_editor_save,
        "editor.transform": _op_editor_transform,
        "editor.waveform": _op_editor_waveform,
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
    "validate_request",
    "main",
]

# 供测试直接复用骨架校验（validate_request(payload, spec)）
validate_request = kit.validate_request
