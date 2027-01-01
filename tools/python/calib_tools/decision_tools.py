# -*- coding: utf-8 -*-
"""decision-model 只读决策参考域：配置槽位解析、可用性检查与 decision_ask 降级。"""
from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
from typing import Any

from calib_tools.common import TOOLS_ROOT, log, redact_secret, tool_result
from calib_tools import media_evidence_tools as media

TOOL_NAMES = frozenset({"decision_ask"})


def _decision_module():
    """按路径加载原版 decision_client.py（缺失/加载失败返回 None）。"""
    path = TOOLS_ROOT / "decision_client.py"
    if not path.is_file():
        return None
    spec = importlib.util.spec_from_file_location("vt_calib_decision_client", str(path))
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _decision_runtime_config(data_dir: Path) -> dict[str, Any]:
    """按 data/ai_config.json 的 decision_* 槽位组装只读决策配置。

    端点取 decision_base_url（缺失回退当前 settings.json 的 AI 接口）；
    密钥按说明文档优先取 credentials.json 的 asr_api_key，缺失时回退
    当前 settings.json 的 AI 密钥。
    """
    settings = media._media_json(data_dir / "settings.json")
    ai_now = settings.get("ai") if isinstance(settings.get("ai"), dict) else {}
    ai_cfg = media._media_json(data_dir / "ai_config.json")
    creds = media._media_json(data_dir / "credentials.json")
    base = str(ai_now.get("baseUrl") or "").strip()
    own_base = str(ai_cfg.get("decision_base_url") or "").strip()
    # 按 decision-model 说明文档优先读取 credentials.json 的 Token Plan 凭据，
    # 缺失时回退当前 settings.json 的 AI 密钥。
    key = ""
    for name in ("decision_api_key", "asr_api_key", "api_key"):
        candidate = str(creds.get(name) or "").strip()
        if candidate:
            key = candidate
            break
    if not key:
        key = str(ai_now.get("key") or "").strip()
    cfg: dict[str, Any] = {
        "enabled": bool(ai_now.get("enabled", True)),
        "base_url": base or own_base,
        "api_key": key,
        "decision_enabled": ai_cfg.get("decision_enabled", True),
        "decision_mode": str(ai_cfg.get("decision_mode") or "shadow").strip().lower(),
        "decision_model": str(ai_cfg.get("decision_model") or "").strip() or "decision-model",
        "decision_base_url": own_base or base,
        "decision_timeout": ai_cfg.get("decision_timeout", 12),
    }
    for optional in ("decision_key_region", "decision_require_own_key"):
        if optional in ai_cfg and ai_cfg.get(optional) is not None:
            cfg[optional] = ai_cfg.get(optional)
    return cfg


def _decision_ask(arguments: dict[str, Any]) -> dict[str, Any]:
    """只读决策参考：复用当前 settings.json 的 AI 接口与密钥调用 decision-model。

    仅提供结构化建议，不改字幕、不发任何写请求；端点/密钥/权限不满足或调用失败时
    返回 available=false 与原因，不抛错阻断校准主流程。
    """
    def _unavailable(reason: str, detail: str = "", status: dict[str, Any] | None = None,
                     *, category: str = "") -> dict[str, Any]:
        payload: dict[str, Any] = {
            "available": False,
            "readOnly": True,
            "reason": reason,
            "detail": detail,
            "text": f"决策参考不可用：{detail or reason}",
        }
        if category:
            payload["category"] = category
        if status:
            payload["status"] = status
        return payload

    try:
        import importlib as _importlib  # noqa: F401
        mod = _decision_module()
        if mod is None:
            return _unavailable("decision_module_missing", "缺少 decision_client.py")
        data_dir = media._media_data_dir()
        cfg = _decision_runtime_config(data_dir)
        if not str(os.environ.get("VT_DECISION_CACHE_DIR") or "").strip():
            os.environ["VT_DECISION_CACHE_DIR"] = str(data_dir / "cache" / "decision")
        availability = mod.availability(cfg)
        if not availability.get("active"):
            reason = str(availability.get("reason") or "inactive")
            detail = str(availability.get("detail") or reason)
            return _unavailable(reason, detail, availability)

        context = arguments.get("context")
        if isinstance(context, str):
            context = context.strip()
            if not context:
                raise ValueError("context 不能为空")
            state: Any = {"context": context}
        elif isinstance(context, (dict, list)) and context:
            state = context
        else:
            raise ValueError("context 必须是非空字符串或非空对象/数组")
        question_text = str(arguments.get("question") or "").strip()
        if not question_text:
            raise ValueError("question 不能为空")
        qtype = str(arguments.get("type") or "choice").strip().lower()
        raw_options = arguments.get("options")
        if isinstance(raw_options, str):
            raw_options = [raw_options]
        options = raw_options if isinstance(raw_options, list) else []
        raw_criteria = arguments.get("criteria")
        qobj: dict[str, Any]
        if qtype == "choice":
            criteria: dict[str, str] = {}
            if isinstance(raw_criteria, dict):
                for key, value in raw_criteria.items():
                    if isinstance(key, str) and key.strip() and isinstance(value, str):
                        criteria[key.strip()] = value
            if not criteria:
                for item in options:
                    if isinstance(item, str) and item.strip():
                        criteria[item.strip()] = item.strip()
                    elif isinstance(item, dict):
                        label = str(item.get("label") or "").strip()
                        desc = str(item.get("description") or label).strip()
                        if label:
                            criteria[label] = desc or label
            if len(criteria) < 2:
                raise ValueError("choice 需要至少 2 个选项（options 或 criteria）")
            qobj = {"type": "choice", "instructions": question_text, "criteria": criteria}
        elif qtype == "score":
            criteria_list: list[str] = []
            if isinstance(raw_criteria, list):
                criteria_list = [str(x).strip() for x in raw_criteria if str(x).strip()]
            if not criteria_list:
                for item in options:
                    if isinstance(item, str) and item.strip():
                        criteria_list.append(item.strip())
                    elif isinstance(item, dict):
                        text = str(item.get("description") or item.get("label") or "").strip()
                        if text:
                            criteria_list.append(text)
            if len(criteria_list) < 2:
                raise ValueError("score 需要至少 2 个等级描述（options 或 criteria）")
            qobj = {"type": "score", "instructions": question_text, "criteria": criteria_list}
        elif qtype == "noul":
            qobj = {"type": "noul", "instructions": question_text}
            if isinstance(raw_criteria, dict) and raw_criteria:
                qobj["criteria"] = raw_criteria
        else:
            raise ValueError("type 必须是 choice / noul / score")

        client = mod.DecisionClient(cfg)
        envelope = client.decide(state, {"decision": qobj})
        answer = (envelope.get("answers") or {}).get("decision")
        return {
            "available": True,
            "readOnly": True,
            "model": str(envelope.get("model") or cfg["decision_model"]),
            "requestId": str(envelope.get("request_id") or ""),
            "cached": bool(envelope.get("cached")),
            "credentialSource": str(getattr(client, "credential_source", "") or ""),
            "answer": answer,
            "answers": envelope.get("answers") or {},
            "usage": envelope.get("usage") or {},
            "latencyMs": envelope.get("latency_ms"),
            "text": "决策参考（只读建议，是否采纳由你决定）："
                    + json.dumps(answer if answer is not None else envelope.get("answers"), ensure_ascii=False),
        }
    except Exception as exc:  # noqa: BLE001 - 决策仅参考，任何失败都降级返回
        category = str(getattr(exc, "category", "") or "")
        reason = "decision_error"
        if type(exc).__name__ == "DecisionUnavailable":
            reason = str(exc) or "inactive"
        detail = redact_secret(f"{type(exc).__name__}: {exc}")
        log(f"decision_ask 降级：{detail}")
        return _unavailable(reason, detail, category=category)




def handle_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
    if name == "decision_ask":
        return tool_result(_decision_ask(arguments))
    return None
