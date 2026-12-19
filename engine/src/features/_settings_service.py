# -*- coding: utf-8 -*-
# @version 4.25.0
"""settings 服务层（无 Qt · JSON 契约 v1 · 供 Electron 主进程与 agent_cli 调用）。

设计边界
--------
* **不 import** PySide6 / vt_app / 任何页面；只依赖标准库与 ``core.shared.*``。
* **不复制** AI/ASR/下载目录/数据根的读写实现：
  - AI/ASR 读写 → ``core.shared.ai.ai_load_config`` / ``ai_save_config``；
  - 下载目录   → ``core.shared.config.get_saved_download_dir`` /
    ``set_saved_download_dir``；
  - 数据根     → ``core.shared.env.data_root_info`` / ``set_data_root``。
* 真实密钥只以 ``secretConfigured`` 布尔出现；异常/日志文本统一过
  :func:`_redact`，不把凭据写进 JSON 信封。
* ``---data-root`` 必须在 import ``core.shared.paths`` 之前生效，因此本模块
  顶层不 import 任何 core 模块，全部在函数内惰性导入。

对外三个动作
------------
get_settings()                  → settings get
patch_settings(patch)           → settings patch（stdin 补丁）
test_target(target, draft)      → settings test（显式草稿，不落盘）
"""
from __future__ import annotations

import os
import sys

SERVICE_NAME = "settings"
SERVICE_VERSION = "1.0.0"

#: 服务层对外字段 → Python 配置键（唯一映射，避免另建一套命名）
AI_TO_PY = {
    "enabled": "enabled",
    "baseUrl": "base_url",
    "textModel": "model",
    "visionModel": "vision_model",
}
ASR_TO_PY = {
    "mode": "asr_mode",
    "baseUrl": "asr_base_url",
    "model": "asr_model",
    "prompt": "asr_prompt",
    "protocol": "asr_protocol",
    "language": "asr_language",
    "diarize": "asr_diarize",
    "separate": "asr_separate",
    "localModel": "asr_local_model",
    "localModelDir": "asr_local_model_dir",
}
#: AI 校准六旋钮 → Python 配置键。**只复用 ai_config 这一份存储**，不另建
#: config.calib 第二配置源；旧 TS config.calib 仅作一次性迁移源。
CALIB_TO_PY = {
    "chunkCues": "calib_chunk_cues",
    "maxChars": "calib_max_chars",
    "style": "calib_style",
    "thinking": "calib_thinking",
    "webEnabled": "calib_web_enabled",
    "reasoningEffort": "calib_reasoning_effort",
}
AI_PATCH_FIELDS = tuple(AI_TO_PY) + ("secret", "clearSecret")
ASR_PATCH_FIELDS = tuple(ASR_TO_PY) + ("secret", "clearSecret")
CALIB_PATCH_FIELDS = tuple(CALIB_TO_PY)
DIRS_PATCH_FIELDS = ("download",)
DATA_ROOT_PATCH_FIELDS = ("path", "migrate", "reset")
TOP_PATCH_FIELDS = ("ai", "asr", "calib", "dirs", "dataRoot")

CALIB_STYLES = ("", "auto", "term", "term-locked", "rewrite")
CALIB_EFFORTS = ("low", "medium", "high", "xhigh", "max")


class SettingsError(Exception):
    """可预期的调用错误（code 进 JSON，message 已脱敏）。"""

    def __init__(self, code: str, message: str, field: str = ""):
        self.code = code
        self.message = message
        self.field = field
        super().__init__(message)

    def as_error(self) -> dict:
        out = {"code": self.code, "message": _redact(self.message)}
        if self.field:
            out["field"] = self.field
        return out


# ============================================================
# 惰性依赖（顺序敏感：core.shared.paths 一旦 import 就固化数据根）
# ============================================================
def _ai_api():
    from core.shared import ai  # noqa: PLC0415 —— 数据根就位后再导入
    return ai


def _cfg_api():
    from core.shared import config  # noqa: PLC0415
    return config


def _env_api():
    from core.shared import env  # noqa: PLC0415
    return env


def _paths_api():
    from core.shared import paths  # noqa: PLC0415
    return paths


def _ai_mod():
    return _ai_api().ai_mod()


def _cred_store():
    """取 ai_client 内部那一个 credential_store 实例（不另建第二份存储）。"""
    cred = getattr(_ai_mod(), "_cred", None)
    if cred is None:
        raise SettingsError("unavailable", "凭据存储不可用（ai_client 未加载）")
    return cred


def _known_secrets():
    """脱敏用：收集当前凭据值，只在内存里用于替换，绝不返回。"""
    values = []
    try:
        cred = _cred_store()
        for name in getattr(cred, "SECRET_FIELDS", ()):
            val = cred.get(name, "")
            if isinstance(val, str) and val:
                values.append(val)
    except Exception:  # noqa: BLE001 —— 脱敏失败不能反过来打断业务
        pass
    return values


#: 精确替换的最小长度。更短的密钥一旦命中，不再逐字符替换，避免把普通
#: 文案拆成一堆 ``***``（如密钥 ``"x"`` 会把 textModel 拆碎）。
_MIN_EXACT_REDACT = 6
#: 短密钥命中时的整条降级文案。候选会逐一验证不含任何密钥值，防止
#: 通用文案本身又拼进了短密钥（例如密钥恰好是「凭据」「详情」）。
_REDACTED_TEXT = "操作失败：详情涉及敏感凭据，已整条省略"


def _redact(text, extra=(), known=None) -> str:
    """把已知密钥替换成 ``***``；不读取/输出密钥原文。

    ``extra`` 用于还没落盘的草稿密钥（测试/写入失败路径），避免异常文本回显。
    ``known`` 允许调用方传入一次性缓存的密钥列表（字幕服务长任务高频写日志，
    避免每行都读一遍凭据库）；None 时按凭据库现读。
    >= 6 字符的密钥做精确替换；1–5 字符的密钥只要命中，整条文本降级为
    通用文案——短密钥逐字符替换容易把正常文字改成乱码，且碎片仍可能残留。
    """
    out = str(text or "")
    if known is None:
        values = [v for v in _known_secrets() if isinstance(v, str) and v]
    else:
        values = [v for v in known if isinstance(v, str) and v]
    values.extend(str(v) for v in (extra or ()) if isinstance(v, str) and v)
    short_hit = False
    for val in values:
        if len(val) >= _MIN_EXACT_REDACT:
            if val in out:
                out = out.replace(val, "***")
        elif val in out:
            short_hit = True
    if not short_hit:
        return out
    # 空串是最保守的兜底：任何非空密钥都不可能是它的子串。
    for candidate in (_REDACTED_TEXT, "***", ""):
        if all(val not in candidate for val in values):
            return candidate
    return ""


# ============================================================
# 校验小工具
# ============================================================
def _as_obj(value, field: str) -> dict:
    if not isinstance(value, dict):
        raise SettingsError("invalid_value", "%s 必须是 JSON 对象" % field, field)
    return value


def _reject_unknown(obj: dict, allowed, prefix: str) -> None:
    extra = [k for k in obj if k not in allowed]
    if extra:
        raise SettingsError("unknown_field",
                            "不支持的字段：%s" % "、".join(prefix + k for k in extra),
                            prefix + extra[0])


def _read_bool(obj: dict, key: str, prefix: str, default=None):
    if key not in obj:
        return default
    val = obj[key]
    if not isinstance(val, bool):
        raise SettingsError("invalid_value", "%s%s 必须是布尔值" % (prefix, key),
                            prefix + key)
    return val


def _read_str(obj: dict, key: str, prefix: str, *, required=False,
              allow_empty=True):
    if key not in obj:
        return None
    val = obj[key]
    if not isinstance(val, str):
        raise SettingsError("invalid_value", "%s%s 必须是字符串" % (prefix, key),
                            prefix + key)
    val = val.strip()
    if required and not val:
        raise SettingsError("invalid_value", "%s%s 不能为空" % (prefix, key),
                            prefix + key)
    if not allow_empty and not val:
        raise SettingsError("invalid_value", "%s%s 不能为空" % (prefix, key),
                            prefix + key)
    return val


def _secret_action(part: dict, prefix: str):
    """解析 secret/clearSecret：返回 (动作, 新值或 None)。

    动作：``kept`` / ``updated`` / ``cleared``。
    空 secret = 保留原密钥；显式清除只认独立 clearSecret。
    """
    action = "kept"
    value = None
    if "secret" in part:
        raw = part["secret"]
        if not isinstance(raw, str):
            raise SettingsError("invalid_value", "%ssecret 必须是字符串" % prefix,
                                prefix + "secret")
        if raw:
            action, value = "updated", raw
    clear = _read_bool(part, "clearSecret", prefix, False)
    if clear:
        if action == "updated":
            raise SettingsError("secret_conflict",
                                "%s.secret 与 %s.clearSecret 不能同时生效"
                                % (prefix[:-1], prefix[:-1]), prefix + "secret")
        action, value = "cleared", ""
    return action, value


# ============================================================
# 归一化：服务字段 → Python 配置键
# ============================================================
def _normalize_ai(part, saved_cfg=None):
    part = _as_obj(part, "ai")
    _reject_unknown(part, AI_PATCH_FIELDS, "ai.")
    updates, changed = {}, []
    for field, pykey in AI_TO_PY.items():
        if field not in part:
            continue
        if field == "enabled":
            val = _read_bool(part, field, "ai.")
        else:
            val = _read_str(part, field, "ai.", required=True)
        updates[pykey] = val
        changed.append("ai." + field)
    action, secret = _secret_action(part, "ai.")
    if action == "updated":
        updates["api_key"] = secret
    elif action == "cleared":
        updates["api_key"] = ""
    return updates, action, changed


def _normalize_asr(part, saved_cfg):
    part = _as_obj(part, "asr")
    _reject_unknown(part, ASR_PATCH_FIELDS, "asr.")
    updates, changed = {}, []
    for field, pykey in ASR_TO_PY.items():
        if field not in part:
            continue
        if field in ("diarize", "separate"):
            val = _read_bool(part, field, "asr.")
        else:
            val = _read_str(part, field, "asr.", required=False)
        updates[pykey] = val
        changed.append("asr." + field)

    final_mode = str(updates.get("asr_mode", saved_cfg.get("asr_mode") or "service")).lower()
    if "asr_mode" in updates and final_mode not in ("service", "local"):
        raise SettingsError("invalid_value", "asr.mode 只能是 service 或 local",
                            "asr.mode")
    if "asr_protocol" in updates:
        allowed = _asr_protocols()
        if allowed and updates["asr_protocol"] not in allowed:
            raise SettingsError("invalid_value",
                                "asr.protocol 不在支持列表：%s"
                                % "、".join(allowed), "asr.protocol")
    if final_mode == "service":
        base = updates.get("asr_base_url", saved_cfg.get("asr_base_url") or "")
        model = updates.get("asr_model", saved_cfg.get("asr_model") or "")
        if "asr_base_url" in updates and not base:
            raise SettingsError("invalid_value", "service 模式必须填写 asr.baseUrl",
                                "asr.baseUrl")
        if "asr_model" in updates and not model:
            raise SettingsError("invalid_value", "service 模式必须填写 asr.model",
                                "asr.model")
    else:
        model = updates.get("asr_local_model", saved_cfg.get("asr_local_model") or "")
        model_dir = updates.get("asr_local_model_dir",
                                saved_cfg.get("asr_local_model_dir") or "")
        if not model and not model_dir:
            raise SettingsError("invalid_value",
                                "local 模式必须填写 asr.localModel 或 asr.localModelDir",
                                "asr.localModel")

    action, secret = _secret_action(part, "asr.")
    if action == "updated":
        updates["asr_api_key"] = secret
    elif action == "cleared":
        updates["asr_api_key"] = ""
    return updates, action, changed


def _asr_protocols():
    """ASR 协议白名单的唯一真源在 ai_client；取不到就不做枚举校验。"""
    try:
        return tuple(getattr(_ai_mod(), "ASR_PROTOCOLS", ()) or ())
    except Exception:  # noqa: BLE001
        return ()


def _read_int(obj: dict, key: str, prefix: str, *, minimum=None, maximum=None):
    """读整数字段。bool 是 int 子类，必须显式排除，避免 True 被当成 1 落盘。"""
    if key not in obj:
        return None
    val = obj[key]
    if isinstance(val, bool) or not isinstance(val, int):
        raise SettingsError("invalid_value", "%s%s 必须是整数" % (prefix, key),
                            prefix + key)
    if minimum is not None and val < minimum:
        raise SettingsError("invalid_value",
                            "%s%s 不得小于 %d" % (prefix, key, minimum),
                            prefix + key)
    if maximum is not None and val > maximum:
        raise SettingsError("invalid_value",
                            "%s%s 不得大于 %d" % (prefix, key, maximum),
                            prefix + key)
    return val


def _normalize_calib(part):
    """AI 校准六旋钮补丁：严格 6 字段、无密钥、不建第二配置源。"""
    part = _as_obj(part, "calib")
    _reject_unknown(part, CALIB_PATCH_FIELDS, "calib.")
    if not part:
        raise SettingsError("invalid_request",
                            "calib 补丁为空：至少提供一个字段", "calib")
    updates, changed = {}, []
    if "chunkCues" in part:
        updates["calib_chunk_cues"] = _read_int(
            part, "chunkCues", "calib.", minimum=20, maximum=1000)
        changed.append("calib.chunkCues")
    if "maxChars" in part:
        updates["calib_max_chars"] = _read_int(
            part, "maxChars", "calib.", minimum=1000, maximum=200000)
        changed.append("calib.maxChars")
    if "style" in part:
        style = part["style"]
        if not isinstance(style, str) or style not in CALIB_STYLES:
            raise SettingsError("invalid_value",
                                "calib.style 只能是 %s" % "、".join(repr(x) for x in CALIB_STYLES),
                                "calib.style")
        updates["calib_style"] = style
        changed.append("calib.style")
    if "thinking" in part:
        updates["calib_thinking"] = _read_bool(part, "thinking", "calib.")
        changed.append("calib.thinking")
    if "webEnabled" in part:
        updates["calib_web_enabled"] = _read_bool(part, "webEnabled", "calib.")
        changed.append("calib.webEnabled")
    if "reasoningEffort" in part:
        effort = part["reasoningEffort"]
        if not isinstance(effort, str) or effort not in CALIB_EFFORTS:
            raise SettingsError("invalid_value",
                                "calib.reasoningEffort 只能是 low/medium/high/xhigh/max",
                                "calib.reasoningEffort")
        updates["calib_reasoning_effort"] = effort
        changed.append("calib.reasoningEffort")
    return updates, changed


def _normalize_dirs(part):
    part = _as_obj(part, "dirs")
    _reject_unknown(part, DIRS_PATCH_FIELDS, "dirs.")
    updates, changed = {}, []
    if "download" in part:
        val = _read_str(part, "download", "dirs.", required=True)
        if not os.path.isabs(val):
            raise SettingsError("invalid_value", "dirs.download 必须是绝对路径",
                                "dirs.download")
        updates["download_dir"] = val
        changed.append("dirs.download")
    return updates, changed


def _normalize_data_root(part):
    part = _as_obj(part, "dataRoot")
    _reject_unknown(part, DATA_ROOT_PATCH_FIELDS, "dataRoot.")
    migrate = _read_bool(part, "migrate", "dataRoot.", False)
    reset = _read_bool(part, "reset", "dataRoot.", False)
    path = _read_str(part, "path", "dataRoot.", required=False)
    if reset and path:
        raise SettingsError("invalid_value",
                            "dataRoot.reset 与 dataRoot.path 不能同时使用",
                            "dataRoot.path")
    if not reset and not path:
        raise SettingsError("invalid_value",
                            "dataRoot 需要 path（绝对路径）或 reset=true",
                            "dataRoot.path")
    if path and not os.path.isabs(path):
        raise SettingsError("invalid_value", "dataRoot.path 必须是绝对路径",
                            "dataRoot.path")
    target = _paths_api().APP_DIR if reset else path
    return {"target": target, "migrate": bool(migrate), "reset": bool(reset)}


# ============================================================
# 只读视图
# ============================================================
def _data_root_view():
    """数据根只读视图；显式区分 current / pending / restartRequired。"""
    env_mod = _env_api()
    paths = _paths_api()
    root, is_default, _source = env_mod.data_root_info()
    current = os.path.abspath(root)
    pending = ""
    pointer_target = ""
    try:
        pointer = getattr(paths, "DATA_ROOT_POINTER", "")
        if pointer and os.path.isfile(pointer):
            with open(pointer, encoding="utf-8-sig") as f:
                pointer_target = f.read().strip().strip('"')
            pointer_target = os.path.abspath(pointer_target) if pointer_target else ""
    except OSError:
        pointer_target = ""
    if pointer_target and pointer_target != current:
        pending = pointer_target
    if pointer_target:
        source = "用户自定义（data_dir.txt）"
    elif is_default:
        source = "默认（程序目录）"
    else:
        source = "环境变量 VT_DATA_ROOT"
    writable = bool(os.access(current, os.W_OK))
    return {
        "current": current,
        "pending": pending,
        "isDefault": bool(is_default),
        "source": source,
        "apply": "restart",
        "restartRequired": bool(pending),
        "writable": writable,
    }


def _ai_view(cfg):
    enabled = bool(cfg.get("enabled", True))
    base_url = str(cfg.get("base_url") or "").strip()
    model = str(cfg.get("model") or "").strip()
    vision_model = str(cfg.get("vision_model") or "").strip()
    secret_configured = bool(str(cfg.get("api_key") or "").strip())
    configured = bool(enabled and base_url and model and secret_configured)
    return {
        "enabled": enabled,
        "baseUrl": base_url,
        "textModel": model,
        "visionModel": vision_model,
        "secretConfigured": secret_configured,
        "configured": configured,
    }


def _asr_view(cfg):
    try:
        ac = _ai_mod().asr_config(cfg)
    except Exception:  # noqa: BLE001 —— ai_client 不可用时退化为直读，不阻断 get
        ac = {}
    mode = str(ac.get("mode") or cfg.get("asr_mode") or "service").strip().lower()
    if mode not in ("service", "local"):
        mode = "service"
    base_url = str(ac.get("base_url") or cfg.get("asr_base_url") or "").strip()
    model = str(ac.get("model") or cfg.get("asr_model") or "").strip()
    local_model = str(ac.get("local_model") or cfg.get("asr_local_model") or "").strip()
    local_dir = str(ac.get("local_model_dir")
                    or cfg.get("asr_local_model_dir") or "").strip()
    secret_configured = bool(str(ac.get("api_key")
                                 or cfg.get("asr_api_key") or "").strip())
    ready = bool((local_model or local_dir) if mode == "local"
                 else (base_url and secret_configured))
    configured = bool(ready and (mode != "service" or model))
    return {
        "mode": mode,
        "baseUrl": base_url,
        "model": model,
        "prompt": str(ac.get("prompt") or cfg.get("asr_prompt") or "").strip(),
        "protocol": ((str(ac.get("protocol") or "auto").strip().lower()
                      if ac else "auto") or "auto"),
        "language": str(ac.get("language_label")
                        or cfg.get("asr_language") or "").strip(),
        "diarize": bool(ac.get("diarize", cfg.get("asr_diarize", False))),
        "separate": bool(ac.get("separate", cfg.get("asr_separate", False))),
        "localModel": local_model,
        "localModelDir": local_dir,
        "secretConfigured": secret_configured,
        "ready": ready,
        "configured": configured,
    }


def _calib_view(cfg):
    """AI 校准设置只读视图（六字段，全部来自 ai_config）。"""
    chunk = cfg.get("calib_chunk_cues", 400)
    chars = cfg.get("calib_max_chars", 60000)
    try:
        chunk = int(chunk)
    except (TypeError, ValueError):
        chunk = 400
    try:
        chars = int(chars)
    except (TypeError, ValueError):
        chars = 60000
    # 响应必须满足 settings-service.schema.json 的 CalibSettings 范围；
    # 旧配置里的越界值按边界钳制，避免设置契约被历史数据破坏。
    chunk = max(20, min(1000, chunk))
    chars = max(1000, min(200000, chars))
    style = str(cfg.get("calib_style") or "")
    effort = str(cfg.get("calib_reasoning_effort") or "high").strip().lower()
    # 迁移文档的旧中文 effort 别名（只读兼容；新写入仍只接受英文枚举）。
    effort = {"低": "low", "中": "medium", "高": "high",
              "极高": "xhigh", "极致": "max"}.get(effort, effort)
    if style not in CALIB_STYLES:
        style = ""
    if effort not in CALIB_EFFORTS:
        effort = "high"
    return {
        "chunkCues": chunk,
        "maxChars": chars,
        "style": style,
        "thinking": bool(cfg.get("calib_thinking", True)),
        "webEnabled": bool(cfg.get("calib_web_enabled", True)),
        "reasoningEffort": effort,
    }


def _dirs_view():
    cfg_mod = _cfg_api()
    paths = _paths_api()
    raw = str(cfg_mod.load_config().get("download_dir") or "").strip()
    effective = cfg_mod.get_saved_download_dir()
    return {
        "download": effective,
        "downloadConfigured": bool(raw),
        "downloadDefault": paths.DEFAULT_DOWNLOAD_DIR,
        "downloadExists": bool(os.path.isdir(effective)),
        "downloadWritable": bool(os.access(effective, os.W_OK)),
    }


def _snapshot():
    cfg = _ai_api().ai_load_config()
    ai = _ai_view(cfg)
    asr = _asr_view(cfg)
    calib = _calib_view(cfg)
    dirs = _dirs_view()
    root = _data_root_view()
    settings = {"ai": ai, "asr": asr, "dirs": dirs, "calib": calib,
                "dataRoot": root}
    capabilities = {
        "ai": {"configured": ai["configured"], "enabled": ai["enabled"]},
        "asr": {"configured": asr["configured"], "ready": asr["ready"]},
        "downloadDir": {"exists": dirs["downloadExists"],
                        "writable": dirs["downloadWritable"]},
        "dataRoot": {"writable": root["writable"]},
    }
    return settings, capabilities


def _service_meta():
    return {"name": SERVICE_NAME, "version": SERVICE_VERSION,
            "python": sys.executable}


# ============================================================
# 对外动作
# ============================================================
def get_settings() -> dict:
    """读取配置 + 能力状态；密钥只返回 configured 布尔。"""
    settings, capabilities = _snapshot()
    return {
        "ok": True,
        "command": "get",
        "service": _service_meta(),
        "settings": settings,
        "capabilities": capabilities,
    }


def patch_settings(patch: dict) -> dict:
    """应用补丁。所有字段先整体校验，再按 AI/ASR → 目录 → 数据根顺序写入。"""
    patch = _as_obj(patch, "$")
    _reject_unknown(patch, TOP_PATCH_FIELDS, "")
    if not patch:
        raise SettingsError("invalid_request", "补丁为空：至少提供一个段")
    cfg = _ai_api().ai_load_config()

    ai_updates, ai_action, ai_changed = ({}, "kept", [])
    asr_updates, asr_action, asr_changed = ({}, "kept", [])
    calib_updates, calib_changed = ({}, [])
    dirs_updates, dirs_changed = ({}, [])
    root_op = None

    if "ai" in patch:
        ai_updates, ai_action, ai_changed = _normalize_ai(patch["ai"], cfg)
    if "asr" in patch:
        asr_updates, asr_action, asr_changed = _normalize_asr(patch["asr"], cfg)
    if "calib" in patch:
        calib_updates, calib_changed = _normalize_calib(patch["calib"])
    if "dirs" in patch:
        dirs_updates, dirs_changed = _normalize_dirs(patch["dirs"])
    if "dataRoot" in patch:
        root_op = _normalize_data_root(patch["dataRoot"])

    # 汇集所有配置键，一次 ai_save_config 落盘（保持上游原子/凭据/引擎同步语义）
    updates = {}
    updates.update(ai_updates)
    updates.update(asr_updates)
    updates.update(calib_updates)
    secret_actions = {}
    if "ai" in patch:
        secret_actions["ai"] = ai_action
    if "asr" in patch:
        secret_actions["asr"] = asr_action

    if updates:
        try:
            _ai_api().ai_save_config(updates)
        except Exception as e:  # noqa: BLE001
            # from None：原始异常可能带密钥原文，抑制异常链避免 traceback 回显。
            raise SettingsError("io_error", _redact(
                "写入 AI/ASR 配置失败：%s" % e,
                (updates.get("api_key"), updates.get("asr_api_key")))) from None
        # 显式清除必须在保存之后再删凭据：ai_save_config 的 load_config 仍可能
        # 从旧版 ai_config.json 迁移明文密钥，提前删会被它搬回 credentials.json。
        for action, field in ((ai_action, "api_key"), (asr_action, "asr_api_key")):
            if action != "cleared":
                continue
            try:
                current = _cred_store().get(field, "")
            except Exception:  # noqa: BLE001 —— 取不到旧值时仍按已知凭据脱敏
                current = ""
            try:
                _cred_store().delete(field)
            except Exception as e:  # noqa: BLE001
                raise SettingsError("io_error", _redact(
                    "清除密钥失败（%s）：%s" % (field, e), (current,))) from None

    changed = list(ai_changed) + list(asr_changed) + list(calib_changed)
    if dirs_updates:
        try:
            _cfg_api().set_saved_download_dir(dirs_updates["download_dir"])
        except Exception as e:  # noqa: BLE001
            raise SettingsError("io_error", _redact("写入下载目录失败：%s" % e)) from None
        changed.extend(dirs_changed)

    root_detail = ""
    root_restart = False
    if root_op is not None:
        before = os.path.abspath(_data_root_view()["current"])
        ok, detail = _env_api().set_data_root(root_op["target"],
                                              migrate=root_op["migrate"])
        if not ok:
            raise SettingsError("io_error", _redact("切换数据根失败：%s" % detail)) from None
        root_detail = detail
        root_restart = os.path.abspath(root_op["target"]) != before
        if root_restart:
            changed.append("dataRoot.path")

    settings, capabilities = _snapshot()
    restart_required = bool(root_restart or settings["dataRoot"]["restartRequired"])
    result = {
        "ok": True,
        "command": "patch",
        "changed": changed,
        "restartRequired": restart_required,
        "settings": settings,
        "capabilities": capabilities,
    }
    if secret_actions:
        result["secretActions"] = secret_actions
    if root_op is not None:
        result["dataRootOperation"] = {
            "path": os.path.abspath(root_op["target"]),
            "reset": root_op["reset"],
            "migrate": root_op["migrate"],
            "detail": _redact(root_detail),
        }
    return result


def _ai_client_factory(cfg):
    """AI 草稿探针的客户端工厂（测试可替换；不落盘）。"""
    return _ai_mod().AIClient(cfg)


def _probe_ai(cfg: dict):
    """草稿测试：不调用 ai_test_connection（它会给草稿走一遍 ai_save_config）。"""
    cfg, notes = _ai_api().ai_match_settings(cfg)
    if not str(cfg.get("base_url") or "").strip():
        return False, "全局 AI 未配置接口地址"
    if not str(cfg.get("api_key") or "").strip():
        return False, "全局 AI 未配置密钥"
    if not str(cfg.get("model") or "").strip():
        return False, "全局 AI 未配置文本模型"
    client = _ai_client_factory(cfg)
    reply = client.chat_text("收到请只回复两个字：正常", max_tokens=512)
    tip = ("；设置自动匹配：" + "；".join(notes)) if notes else ""
    return True, "%s（全局 AI，模型 %s%s）" % (
        reply or "(空回复)", getattr(client, "model", cfg.get("model")), tip)


def _asr_tester(cfg: dict):
    """ASR 草稿测试入口（测试可替换；上游 ai_test_asr 本身不落盘）。"""
    return _ai_api().ai_test_asr(cfg)


def test_target(target: str, draft: dict) -> dict:
    """测试显式草稿：只构造探针，不写配置。"""
    if target not in ("ai", "asr"):
        raise SettingsError("invalid_value", "target 只能是 ai 或 asr", "target")
    draft = _as_obj(draft, "$")
    _reject_unknown(draft, (target,), "")
    if target not in draft:
        raise SettingsError("invalid_value", "stdin 缺少 %s 草稿" % target, target)
    saved = _ai_api().ai_load_config()

    if target == "ai":
        updates, secret_action, fields = _normalize_ai(draft["ai"], saved)
    else:
        updates, secret_action, fields = _normalize_asr(draft["asr"], saved)

    effective = dict(saved)
    effective.update(updates)
    try:
        if target == "ai":
            passed, detail = _probe_ai(effective)
        else:
            passed, detail = _asr_tester(effective)
    except Exception as e:  # noqa: BLE001 —— 测试失败是结果，不是命令失败
        passed, detail = False, "测试异常：%s" % e

    if secret_action == "updated":
        secret_state = "provided"
    elif secret_action == "cleared":
        secret_state = "cleared"
    elif bool(str(effective.get("api_key" if target == "ai" else "asr_api_key") or "")):
        secret_state = "kept"
    else:
        secret_state = "none"
    return {
        "ok": True,
        "command": "test",
        "target": target,
        "passed": bool(passed),
        "detail": _redact(detail, (updates.get("api_key"), updates.get("asr_api_key"))),
        "secret": secret_state,
        "fields": fields,
        "restartRequired": False,
    }


__all__ = [
    "SERVICE_NAME",
    "SERVICE_VERSION",
    "SettingsError",
    "get_settings",
    "patch_settings",
    "test_target",
]
