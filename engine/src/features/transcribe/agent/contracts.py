# -*- coding: utf-8 -*-
# @version 4.26.0
"""离线 ASR Agent 数据契约（SCHEMA_VERSION=1）。

与仓库根 `contracts/asr-agent.v1.schema.json` 一一对应；与
`contracts/subtitle-service.schema.json` 的 TranscribeParams.strategy 内联对象
保持一致。任何字段不合法都必须抛 `StrategyError`（ValueError 子类），由上层
`_subtitle_service._validate_transcribe` 转成 invalid-request。

铁律：
- 校验只做**白名单**：不认识的新键一律报错，避免拼错的字段被静默忽略。
- 解析（resolve_strategy）只补默认值，不改写大小写以外的任何用户输入。
- 产物一律 UTF-8（无 BOM）原子写：先写同目录临时文件再 os.replace，断电不留半截。
"""
from __future__ import annotations

import json
import os
import re
import time

SCHEMA_VERSION = 1

#: 默认引擎：完整验收（P4）后缺省走新链路 agent；旧链只留显式 strategy.engine=legacy /
#: 环境变量 VT_ASR_AGENT_ENGINE=legacy 作内部回退（不进 UI）。
DEFAULT_ENGINE = "agent"

ENGINES = ("legacy", "agent")
TOPOLOGIES = ("cascade", "consensus", "single")

DEFAULT_BUDGET = {
    "maxCloudRatio": 0.3,
    "maxArbitratePerChunk": 1,
    "localConcurrency": 1,
    "cloudConcurrency": 2,
    "maxCloudRetries": 1,
}

_STRATEGY_KEYS = {"engine", "topology", "workId", "language", "budget",
                  "hotwords", "modelB", "voiceprint"}
_BUDGET_KEYS = set(DEFAULT_BUDGET)
_HOTWORD_KEYS = {"terms", "weight"}
_MODELB_KEYS = {"engine", "model"}
_VOICEPRINT_KEYS = {"templates", "mode", "threshold", "low"}

_CHUNK_ID_RE = re.compile(r"^c[0-9]{4,}$")
_HEX40_RE = re.compile(r"^[0-9a-f]{40}$")


class StrategyError(ValueError):
    """strategy / 契约字段非法。上层映射为 invalid-request。"""


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _check_bool_free_obj(obj, allowed, where):
    if not isinstance(obj, dict):
        raise StrategyError("%s 必须是对象" % where)
    extra = sorted(set(obj) - set(allowed))
    if extra:
        raise StrategyError("%s 含未知字段：%s" % (where, ", ".join(extra)))


def validate_strategy(raw):
    """校验 strategy 原始对象；不合法抛 StrategyError。None / {} 合法（全默认）。"""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise StrategyError("strategy 必须是对象或 null")
    _check_bool_free_obj(raw, _STRATEGY_KEYS, "strategy")
    out = {}
    if "engine" in raw and raw["engine"] is not None:
        eng = str(raw["engine"]).strip().lower()
        if eng not in ENGINES:
            raise StrategyError("strategy.engine 只能是 legacy / agent，收到 %r"
                                % (raw["engine"],))
        out["engine"] = eng
    if "topology" in raw and raw["topology"] is not None:
        topo = str(raw["topology"]).strip().lower()
        if topo not in TOPOLOGIES:
            raise StrategyError("strategy.topology 只能是 cascade / consensus / single，收到 %r"
                                % (raw["topology"],))
        out["topology"] = topo
    if "workId" in raw and raw["workId"] is not None:
        if not isinstance(raw["workId"], str):
            raise StrategyError("strategy.workId 必须是字符串或 null")
        if len(raw["workId"]) > 200:
            raise StrategyError("strategy.workId 过长（≤200）")
        out["workId"] = raw["workId"].strip() or None
    if "language" in raw and raw["language"] is not None:
        if not isinstance(raw["language"], str):
            raise StrategyError("strategy.language 必须是字符串或 null")
        out["language"] = raw["language"].strip() or None
    if "budget" in raw and raw["budget"] is not None:
        b = raw["budget"]
        _check_bool_free_obj(b, _BUDGET_KEYS, "strategy.budget")
        merged = {}
        if "maxCloudRatio" in b:
            v = b["maxCloudRatio"]
            if not _is_num(v) or not (0.0 <= float(v) <= 1.0):
                raise StrategyError("strategy.budget.maxCloudRatio 须在 0–1 之间")
            merged["maxCloudRatio"] = float(v)
        if "maxArbitratePerChunk" in b:
            v = b["maxArbitratePerChunk"]
            if not _is_int(v) or not (0 <= v <= 5):
                raise StrategyError("strategy.budget.maxArbitratePerChunk 须为 0–5 的整数")
            merged["maxArbitratePerChunk"] = int(v)
        if "localConcurrency" in b:
            v = b["localConcurrency"]
            if not _is_int(v) or not (1 <= v <= 8):
                raise StrategyError("strategy.budget.localConcurrency 须为 1–8 的整数")
            merged["localConcurrency"] = int(v)
        if "cloudConcurrency" in b:
            v = b["cloudConcurrency"]
            if not _is_int(v) or not (1 <= v <= 16):
                raise StrategyError("strategy.budget.cloudConcurrency 须为 1–16 的整数")
            merged["cloudConcurrency"] = int(v)
        if "maxCloudRetries" in b:
            v = b["maxCloudRetries"]
            if not _is_int(v) or not (0 <= v <= 5):
                raise StrategyError("strategy.budget.maxCloudRetries 须为 0–5 的整数")
            merged["maxCloudRetries"] = int(v)
        out["budget"] = merged
    if "hotwords" in raw and raw["hotwords"] is not None:
        h = raw["hotwords"]
        _check_bool_free_obj(h, _HOTWORD_KEYS, "strategy.hotwords")
        if "terms" in h and h["terms"] is not None:
            terms = h["terms"]
            if not isinstance(terms, list) or len(terms) > 200:
                raise StrategyError("strategy.hotwords.terms 须为 ≤200 项的数组")
            clean = []
            for t in terms:
                if not isinstance(t, str) or not t.strip():
                    raise StrategyError("strategy.hotwords.terms 只接受非空字符串")
                clean.append(t.strip())
            h = dict(h, terms=clean)
        if "weight" in h and h["weight"] is not None:
            w = h["weight"]
            if not _is_num(w) or not (0.1 <= float(w) <= 3.0):
                raise StrategyError("strategy.hotwords.weight 须在 0.1–3.0 之间")
            h = dict(h, weight=float(w))
        out["hotwords"] = h
    if "modelB" in raw and raw["modelB"] is not None:
        m = raw["modelB"]
        _check_bool_free_obj(m, _MODELB_KEYS, "strategy.modelB")
        if "engine" in m and m["engine"] is not None:
            if m["engine"] not in ("local", "cloud"):
                raise StrategyError("strategy.modelB.engine 只能是 local / cloud")
        if "model" in m and m["model"] is not None and not isinstance(m["model"], str):
            raise StrategyError("strategy.modelB.model 必须是字符串或 null")
        out["modelB"] = m
    if "voiceprint" in raw and raw["voiceprint"] is not None:
        v = raw["voiceprint"]
        _check_bool_free_obj(v, _VOICEPRINT_KEYS, "strategy.voiceprint")
        tpls = v.get("templates")
        if not isinstance(tpls, list) or not tpls:
            raise StrategyError("strategy.voiceprint.templates 须为非空数组")
        if any((not isinstance(t, str) or not t.strip()) for t in tpls):
            raise StrategyError("strategy.voiceprint.templates 只接受非空字符串")
        mode = v.get("mode", "precision")
        if mode not in ("precision", "recall"):
            raise StrategyError("strategy.voiceprint.mode 只能是 precision / recall")
        thr, low = v.get("threshold"), v.get("low")
        for name, val in (("threshold", thr), ("low", low)):
            if val is not None and (not _is_num(val) or not (0.0 <= float(val) <= 1.0)):
                raise StrategyError("strategy.voiceprint.%s 须在 0–1 之间" % name)
        if thr is not None and low is not None and float(low) > float(thr):
            raise StrategyError("strategy.voiceprint.low 不能大于 threshold")
        out["voiceprint"] = {
            "templates": [t.strip() for t in tpls],
            "mode": mode,
            "threshold": float(thr) if thr is not None else None,
            "low": float(low) if low is not None else None,
        }
    return out


def resolve_strategy(raw=None, *, work_id=None, default_engine=None):
    """校验并补全默认值，返回可直接落盘/传下游的完整 strategy 字典。"""
    clean = validate_strategy(raw)
    engine = clean.get("engine")
    if not engine:
        if default_engine:
            engine = str(default_engine).strip().lower()
            if engine not in ENGINES:
                raise StrategyError("default_engine 非法：%r" % (default_engine,))
        else:
            from features.transcribe.agent import paths as agent_paths  # noqa: PLC0415
            engine = agent_paths.default_engine()
    budget = dict(DEFAULT_BUDGET)
    budget.update(clean.get("budget") or {})
    wid = clean.get("workId") or work_id
    return {
        "engine": engine,
        "topology": clean.get("topology") or "cascade",
        "workId": wid,
        "language": clean.get("language") or None,
        "budget": budget,
        "hotwords": clean.get("hotwords") or None,
        "modelB": clean.get("modelB") or None,
        "voiceprint": clean.get("voiceprint") or None,
    }


def validate_chunk_result(rec):
    """轻量校验 ChunkResult（测试与落盘前使用）。不合法抛 StrategyError。"""
    if not isinstance(rec, dict):
        raise StrategyError("ChunkResult 必须是对象")
    if rec.get("schemaVersion") != SCHEMA_VERSION:
        raise StrategyError("ChunkResult.schemaVersion 必须为 %d" % SCHEMA_VERSION)
    if not isinstance(rec.get("chunkId"), str) or not _CHUNK_ID_RE.match(rec["chunkId"]):
        raise StrategyError("ChunkResult.chunkId 非法：%r" % (rec.get("chunkId"),))
    if not isinstance(rec.get("hash"), str) or not _HEX40_RE.match(rec["hash"]):
        raise StrategyError("ChunkResult.hash 必须是 40 位 sha1 小写十六进制")
    if not isinstance(rec.get("segments"), list):
        raise StrategyError("ChunkResult.segments 必须是数组")
    for seg in rec["segments"]:
        if not isinstance(seg, dict):
            raise StrategyError("ChunkResult.segments[] 必须是对象")
        for k in ("startMs", "endMs"):
            if not _is_int(seg.get(k)) or seg.get(k) < 0:
                raise StrategyError("ChunkResult.segments[].%s 必须是非负整数" % k)
        if not isinstance(seg.get("text"), str):
            raise StrategyError("ChunkResult.segments[].text 必须是字符串")
    return True


def validate_subtitle_row(row):
    if not isinstance(row, dict):
        raise StrategyError("SubtitleRow 必须是对象")
    if row.get("schemaVersion") != SCHEMA_VERSION:
        raise StrategyError("SubtitleRow.schemaVersion 必须为 %d" % SCHEMA_VERSION)
    if not _is_int(row.get("id")) or row["id"] < 1:
        raise StrategyError("SubtitleRow.id 必须是 ≥1 的整数")
    for k in ("startMs", "endMs"):
        if not _is_int(row.get(k)) or row.get(k) < 0:
            raise StrategyError("SubtitleRow.%s 必须是非负整数" % k)
    if not isinstance(row.get("text"), str) or not row["text"].strip():
        raise StrategyError("SubtitleRow.text 必须是非空字符串")
    if not isinstance(row.get("chunkId"), str) or not _CHUNK_ID_RE.match(row["chunkId"]):
        raise StrategyError("SubtitleRow.chunkId 非法：%r" % (row.get("chunkId"),))
    return True


def utc_now():
    """ISO-8601 UTC 时间戳（秒精度），例如 2026-12-19T08:30:00Z。"""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def write_json_atomic(path, obj):
    """UTF-8 无 BOM 原子写 JSON（浮点 NaN/Infinity 不落盘，转成 null）。"""
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    tmp = path + ".tmp.%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1, allow_nan=False)
        fh.write("\n")
    os.replace(tmp, path)
    return path


def write_jsonl_atomic(path, rows):
    """UTF-8 无 BOM 原子写 JSONL（每行一个 JSON 对象，末尾带换行）。"""
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    tmp = path + ".tmp.%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False, allow_nan=False))
            fh.write("\n")
    os.replace(tmp, path)
    return path


def read_jsonl(path):
    rows = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows