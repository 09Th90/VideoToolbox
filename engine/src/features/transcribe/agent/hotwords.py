# -*- coding: utf-8 -*-
# @version 4.26.0
"""节点 6：热词注入（作品级热词库 + 运行级覆盖 + 提示词/后处理两条腿）。

热词库：`<data>/hotwords/<workId>.json`，支持两种写法：

    ["鸣潮", "战双帕弥什"]                       # 纯词表
    {"terms": ["鸣潮"], "weight": 1.0,          # 对象写法
     "aliases": {"鸣潮": ["明潮", "鸣朝"]},        # 常见误写 → 规范词
     "replacements": {"明潮": "鸣潮"}}            # 直接替换表

三条腿：
1. **提示词注入**：`build_initial_prompt` 把热词拼成 initial_prompt，传给
   Model A / Model B 的 `transcribe`（本地 `initial_prompt`，云端 `prompt` 字段）；
2. **后处理纠偏**：`apply_post_rules` 按 aliases / replacements 把已知误写改回规范词；
3. **命中统计**：`find_terms` 供账单与仲裁 SOP（三语仲裁优先保留命中热词更多的候选）。
"""
from __future__ import annotations

import json
import os

from features.transcribe.agent import paths as agent_paths

MAX_PROMPT_TERMS = 40


def _norm_list(v):
    if isinstance(v, dict):
        return [str(k).strip() for k in v if str(k).strip()]
    if not isinstance(v, (list, tuple)):
        return []
    out = []
    for x in v:
        s = str(x or "").strip()
        if s and s not in out:
            out.append(s)
    return out


def _norm_pairs(v):
    out = []
    if isinstance(v, dict):
        for k, val in v.items():
            a, b = str(k or "").strip(), str(val or "").strip()
            if a and b and a != b:
                out.append({"from": a, "to": b})
    elif isinstance(v, (list, tuple)):
        for item in v:
            if isinstance(item, dict):
                a = str(item.get("from") or item.get("wrong") or "").strip()
                b = str(item.get("to") or item.get("right") or "").strip()
                if a and b and a != b:
                    out.append({"from": a, "to": b})
    return out


def normalize_hotwords(obj):
    """任意合法写法 → 标准结构 {terms, weight, replacements}（非法返回空结构）。"""
    base = {"terms": [], "weight": 1.0, "replacements": []}
    if isinstance(obj, (list, tuple)):
        base["terms"] = _norm_list(obj)
        return base
    if not isinstance(obj, dict):
        return base
    base["terms"] = _norm_list(obj.get("terms"))
    try:
        w = float(obj.get("weight", 1.0))
        if 0.1 <= w <= 3.0:
            base["weight"] = w
    except (TypeError, ValueError):
        pass
    pairs = _norm_pairs(obj.get("replacements"))
    aliases = obj.get("aliases")
    if isinstance(aliases, dict):
        for canonical, variants in aliases.items():
            c = str(canonical or "").strip()
            for v in _norm_list(variants):
                if c and v != c:
                    pairs.append({"from": v, "to": c})
    seen = set()
    uniq = []
    for p in pairs:
        key = (p["from"], p["to"])
        if key not in seen:
            seen.add(key)
            uniq.append(p)
    base["replacements"] = uniq
    # aliases 里的规范词自动进词表
    for p in uniq:
        if p["to"] not in base["terms"] and len(base["terms"]) < 200:
            base["terms"].append(p["to"])
    return base


def load_hotwords(work_id):
    """读作品热词库 `<data>/hotwords/<workId>.json`；缺失/损坏返回空结构。"""
    p = agent_paths.hotwords_path(work_id)
    try:
        with open(p, encoding="utf-8") as fh:
            obj = json.load(fh)
    except (OSError, ValueError):
        return normalize_hotwords(None)
    return normalize_hotwords(obj)


def merge_hotwords(file_cfg, override):
    """文件热词库 + strategy.hotwords 覆盖（词表并集，weight 覆盖优先）。"""
    base = normalize_hotwords(file_cfg)
    if not override:
        return base
    o = normalize_hotwords(override)
    terms = list(base["terms"])
    for t in o["terms"]:
        if t not in terms:
            terms.append(t)
    pairs = list(base["replacements"])
    seen = {(p["from"], p["to"]) for p in pairs}
    for p in o["replacements"]:
        if (p["from"], p["to"]) not in seen:
            seen.add((p["from"], p["to"]))
            pairs.append(p)
    weight = o["weight"] if override.get("weight") is not None else base["weight"]
    return {"terms": terms[:200], "weight": float(weight), "replacements": pairs}


def resolve_hotwords(work_id, override=None):
    return merge_hotwords(load_hotwords(work_id), override)


def build_initial_prompt(hw, max_terms=MAX_PROMPT_TERMS):
    """把热词拼成 initial_prompt；无热词返回 ""（不改变原 prompt 行为）。"""
    terms = (hw or {}).get("terms") or []
    if not terms:
        return ""
    picked = list(terms[:max(1, int(max_terms))])
    weight = float((hw or {}).get("weight") or 1.0)
    body = "、".join(picked)
    if weight >= 1.5:
        return "以下专有名词必须按原样准确转写：" + body + "。"
    return "专有名词：" + body + "。"


def apply_post_rules(text, hw):
    """按 replacements 把已知误写改成规范词；返回 (新文本, 命中列表)。"""
    s = str(text or "")
    hits = []
    if not s:
        return s, hits
    # 长词优先，避免「明潮汐」先被「明潮」改坏
    pairs = sorted((hw or {}).get("replacements") or [],
                   key=lambda p: (-len(p["from"]), p["from"]))
    for p in pairs:
        if p["from"] in s:
            s = s.replace(p["from"], p["to"])
            hits.append({"from": p["from"], "to": p["to"]})
    return s, hits


def find_terms(text, terms):
    """返回文本中命中的热词（保持词表顺序）。"""
    s = str(text or "")
    return [t for t in (terms or []) if t and t in s]