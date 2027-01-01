#!/usr/bin/env python3

"""VT Calibration MCP Server（P3）。

在 P0 的 stdio JSON-RPC 骨架上接入校准工作流工具：
session / plan / context / validate / commit / finalize / verify +
kb_lookup / web_search / web_fetch / wiki_* / media evidence / decision_ask。

实现已按领域拆入 tools/python/calib_tools/：
- session_tools.py：会话、分块、校验、修订账本与定稿输出；
- kb_tools.py：学习库 / SQLite 词条 / 术语表 / 歌词；
- wiki_tools.py：知识库 wiki_* 工具；
- media_evidence_tools.py：音画证据；
- decision_tools.py：decision-model 只读决策参考；
- common.py：公共路径、日志、结果构造与脱敏。
本文件保留 31 个工具的 schema、统一 dispatch、stdio 协议与 --llm-chat 入口。
"""

from __future__ import annotations

import ipaddress
import json
import os
import platform
import re
import socket
import sys
import types
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

# MCP 子进程运行期不写字节码缓存（避免 tools/engine 与 tools/python 被 __pycache__ 污染）
sys.dont_write_bytecode = True

SERVER_NAME = "vt-calib-mcp"
SERVER_VERSION = "0.4.0"
PROTOCOL_VERSION = "2025-06-18"
PRIVATE_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "::1"}

# v3 W4：权威引擎薄适配（懒导入；不可用时 delegate 会话显式失败，不静默降级）。
try:
    import calib_engine_adapter as engine_adapter
except Exception:  # noqa: BLE001 - 适配器缺失时 legacy 会话仍可用
    engine_adapter = None

from calib_tools.common import (  # noqa: E402
    log,
    read_json_file as _read_json_file,
    redact_secret as _redact_secret,
    scrub_text as _scrub_text,
    sha256_text,
    tool_error,
    tool_result,
)
from calib_tools import (  # noqa: E402
    decision_tools,
    kb_tools,
    media_evidence_tools,
    session_tools,
    wiki_tools,
)

# 兼容旧导入面：旧测试/脚本直接 import calib_mcp_server 并访问这些符号。
from calib_tools.session_tools import (  # noqa: E402,F401
    CJK_RE,
    LATIN_RE,
    TIMING_RE,
    ZH_PUNCT_RE,
    Cue,
    Session,
    SESSIONS,
    build_chunks,
    chunk_cue_indices,
    chunk_of,
    classify_engine_reason,
    delegate_validate,
    engine_cue_of,
    ensure_output_path,
    is_english_line,
    make_chunk,
    materialize_srt_text,
    parse_srt,
    render_srt,
    render_srt_from_map,
    require_adapter,
    require_session,
    validate_changes,
    validation_token,
    zh_text_of,
    _pipeline_work_roots,
)
from calib_tools.kb_tools import (  # noqa: E402,F401
    _KB_CACHE,
    _KB_PAYLOAD_CACHE,
    _clean_mode_local,
    _db_belongs_to_scope,
    _default_learned_kb_db,
    _default_learned_kb_path,
    _entity_match_fields,
    _entity_matches,
    _entry_mode_set,
    _kb_db_files,
    _kb_entries,
    _kb_files,
    _kb_library_root,
    _kb_payload,
    _learned_match_score,
    _load_candidate_sources,
    _mcp_repo_root,
    _norm_mode_key,
    _prescan_refs,
    _scope_for_mode_arg,
    _search_learned_entries,
    _sqlite_entries,
    kb_glossary,
    kb_lookup,
    lyrics_lookup,
)
from calib_tools.media_evidence_tools import (  # noqa: E402,F401
    _MEDIA_EVIDENCE_CACHE,
    _make_media_vision,
    _media_ai_settings,
    _media_asr_config,
    _media_data_dir,
    _media_engine_module,
    _media_json,
    media_evidence,
)
from calib_tools.decision_tools import _decision_ask, _decision_runtime_config  # noqa: E402,F401
from calib_tools.wiki_tools import kb_wiki  # noqa: E402,F401

_ledger_mod = session_tools.ledger_mod
_kb_sqlite = kb_tools.kb_sqlite
_kb_lib = kb_tools.kb_lib


class _CompatModule(types.ModuleType):
    """把旧测试对 calib_mcp_server 的媒体配置 monkeypatch 转发到领域模块。"""

    _MEDIA_FORWARD = frozenset({"_media_data_dir", "_media_json", "_media_ai_settings", "_media_asr_config"})

    def __setattr__(self, name: str, value: Any) -> None:
        if name in self._MEDIA_FORWARD:
            setattr(media_evidence_tools, name, value)
        super().__setattr__(name, value)


sys.modules[__name__].__class__ = _CompatModule


def _force_utf8_stdio() -> None:
    """协议与桥接都以 UTF-8 为准，不跟随系统 ANSI 码页。"""
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001 - 非 TextIOWrapper 场景保持原样
            pass


def send(message: dict[str, Any]) -> None:
    sys.stdout.write(_scrub_text(json.dumps(message, ensure_ascii=False)) + "\n")
    sys.stdout.flush()


def result(message_id: Any, value: Any) -> None:
    send({"jsonrpc": "2.0", "id": message_id, "result": value})


def error(message_id: Any, code: int, message: str) -> None:
    send({"jsonrpc": "2.0", "id": message_id, "error": {"code": code, "message": message}})


def check_url(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("只允许 http/https")
    host = (parsed.hostname or "").lower()
    if not host or host in PRIVATE_HOSTS:
        raise ValueError("禁止访问本机/空主机")
    # v3 W8.3：域白名单（VT_WEB_FETCH_ALLOW，逗号分隔；后缀匹配）。未配置时不额外限制公网域。
    allow = [item.strip().lower() for item in os.environ.get("VT_WEB_FETCH_ALLOW", "").split(",") if item.strip()]
    if allow and not any(host == domain or host.endswith("." + domain) for domain in allow):
        raise ValueError(f"域不在白名单：{host}")
    try:
        addresses = socket.getaddrinfo(host, None)
    except OSError as exc:
        raise ValueError(f"DNS 解析失败：{exc}") from exc
    for address in addresses:
        ip = ipaddress.ip_address(address[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise ValueError(f"禁止访问内网地址：{ip}")
    return url


def web_fetch(url: str, max_bytes: int = 2_000_000) -> dict[str, Any]:
    check_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": "vt-calib-mcp/0.3"})
    with urllib.request.urlopen(request, timeout=15) as response:  # noqa: S310 - 已做协议/SSRF 校验
        raw = response.read(max_bytes + 1)
        if len(raw) > max_bytes:
            raise ValueError(f"响应超过 {max_bytes} bytes")
        charset = response.headers.get_content_charset() or "utf-8"
        text = raw.decode(charset, errors="replace")
        return {"url": url, "status": response.status, "bytes": len(raw), "text": text}


TOOLS: list[dict[str, Any]] = [
    {
        "name": "calib_ping",
        "description": "健康检查：返回 Python 引擎版本与 pong。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "calib_session_open",
        "description": "打开一个校准会话：读取 SRT、记录模式与工作目录。engine='delegate' 时委托权威引擎（规则/校验/重建），style 决定证据校验口径，round/resumeFrom/prevChanges 支持多轮。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sourcePath": {"type": "string"},
                "mode": {"type": "string"},
                "workDir": {"type": "string"},
                "chunkSize": {"type": "integer"},
                "engine": {"type": "string", "enum": ["legacy", "delegate"]},
                "style": {"type": "string", "enum": ["term", "rewrite", "smart"]},
                "round": {"type": "integer"},
                "resumeFrom": {"type": "string"},
                "prevChanges": {"type": "array"},
                "lineageId": {"type": "string"},
                "readOnly": {"type": "boolean"},
                "runId": {"type": "string"},
                "mediaPath": {"type": "string"},
            },
            "required": ["sourcePath", "mode"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_session_close",
        "description": "关闭会话并释放状态。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_plan",
        "description": "按 cue 数与字符数分块，返回块计划与 text_hash。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "maxCues": {"type": "integer"},
                "maxChars": {"type": "integer"},
                "reuse": {"type": "boolean"},
                "ranges": {
                    "type": "array",
                    "description": "AI 自主分块范围（可选）：提供时按此注册，校验全覆盖 1..N 后持久化。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "startIndex": {"type": "integer"},
                            "endIndex": {"type": "integer"},
                            "title": {"type": "string"},
                            "summary": {"type": "string"},
                        },
                        "required": ["startIndex", "endIndex"],
                    },
                },
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_full_cues",
        "description": "只读返回会话全量 cues（用于全文投喂与 AI 自主分块）。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_chunk_context",
        "description": "取指定块的上下文包：原文、术语、validation_token。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "chunkId": {"type": "string"}},
            "required": ["sessionId", "chunkId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_validate_change",
        "description": "检查块级改动的结构完整性（范围、行数、英文行、CR 等）并返回语义/术语参考建议（advisories）；语义建议不阻断模型决策。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "chunkId": {"type": "string"},
                "validationToken": {"type": "string"},
                "changes": {"type": "array"},
                "acceptedOverrides": {
                    "type": "array",
                    "description": "兼容字段，可省略：语义检查只返回 advisories 建议，不再需要裁断豁免。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "cueIndex": {"type": "integer"},
                            "code": {"type": "string"},
                            "justification": {"type": "string"},
                            "evidence": {"type": "string"},
                        },
                        "required": ["cueIndex", "code", "justification", "evidence"],
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["sessionId", "chunkId", "validationToken", "changes"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_validate_rewrite",
        "description": "检查单条改写的结构完整性（行数与英文参考行不变），语义意见仅作 advisories 参考。",
        "inputSchema": {
            "type": "object",
            "properties": {"original": {"type": "string"}, "rewritten": {"type": "string"}},
            "required": ["original", "rewritten"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_commit_chunk",
        "description": "提交块改动；仅拦截结构完整性错误，语义/术语意见作为 advisories 返回，不阻断模型决策。text_hash 与 idempotencyKey 保证串行与幂等。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "chunkId": {"type": "string"},
                "validationToken": {"type": "string"},
                "changes": {"type": "array"},
                "idempotencyKey": {"type": "string"},
                "mode": {"type": "string", "enum": ["merge", "replaceChunk", "patch"]},
                "expectedStateToken": {"type": "string"},
                "baseRevision": {"type": "integer"},
                "reason": {"type": "string"},
                "runId": {"type": "string"},
                "acceptedOverrides": {
                    "type": "array",
                    "description": "兼容字段，可省略：语义检查只返回 advisories 建议，不再需要裁断豁免。",
                    "items": {
                        "type": "object",
                        "properties": {
                            "cueIndex": {"type": "integer"},
                            "code": {"type": "string"},
                            "justification": {"type": "string"},
                            "evidence": {"type": "string"},
                        },
                        "required": ["cueIndex", "code", "justification", "evidence"],
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["sessionId", "chunkId", "validationToken", "changes", "idempotencyKey"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_finalize",
        "description": "合并全部已提交改动，写出最终 SRT。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "outPath": {"type": "string"},
                "revision": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_rollback",
        "description": "追加式回滚：支持 chunk / range / revision / source，先 dryRun 预览 conflicts 与 previewHash，再执行。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "scope": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": ["chunk", "range", "revision", "source"]},
                        "chunkId": {"type": "string"},
                        "startCue": {"type": "integer"},
                        "endCue": {"type": "integer"},
                        "targetRev": {"type": "integer"},
                    },
                    "required": ["kind"],
                },
                "strategy": {"type": "string", "enum": ["safe", "force"]},
                "resumeAfter": {"type": "boolean"},
                "dryRun": {"type": "boolean"},
                "previewHash": {"type": "string"},
                "reason": {"type": "string"},
                "runId": {"type": "string"},
            },
            "required": ["sessionId", "scope"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_revision_log",
        "description": "列出修订账本事务历史（rev / txId / kind / chunkId / writeCount / reason / at）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "limit": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_materialize",
        "description": "按指定 revision（省略为 head）折叠输出完整 SRT 文本与 sha256，不修改工作状态。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "revision": {"type": "integer"},
                "outPath": {"type": "string"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_verify",
        "description": "校验最终 SRT：cue 数、时间轴、英文行与源文件一致。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "outputPath": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kb_lookup",
        "description": "查询校准库（kb/calib/**/calib.sqlite 错形→正形词条，按 mode 或可选 scope 查对应 scope 库，scope='all' 跨全部 scope，并合并 calib_sync_kb_base.json；含权威实体 en/aliases 与参考行确定性预扫）；可选 sidecar 参数按侧车文件名/cue 序号/文本查询历史整行终稿参考（kb/sidecars/<scope>.sqlite）。查游戏知识请用 wiki_search/wiki_get。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "mode": {"type": "string"},
                "scope": {"type": "string"},
                "limit": {"type": "integer"},
                "queries": {"type": "array", "items": {"type": "string"}, "maxItems": 120},
                "refs": {
                    "type": "array",
                    "maxItems": 2000,
                    "items": {
                        "type": "object",
                        "properties": {"cueIndex": {"type": "integer"}, "ref": {"type": "string"}},
                        "required": ["ref"],
                    },
                },
                "prescanLimit": {"type": "integer"},
                "sidecar": {
                    "type": "object",
                    "properties": {
                        "file": {"type": "string"},
                        "cueIndexes": {"type": "array", "items": {"type": "integer"}, "maxItems": 500},
                        "text": {"type": "string"},
                        "limit": {"type": "integer"},
                    },
                    "additionalProperties": False,
                },
            },
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "wiki_search",
        "description": "搜索内置知识库（小 wiki：游戏/项目知识页，Markdown 源 + 索引）。返回命中页摘要与 pageId；细节再用 wiki_get 取全文。mode/scope 省略时搜全部 scope；给 mode 只搜对应游戏 scope。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "mode": {"type": "string"},
                "scope": {"type": "string"},
                "category": {"type": "string"},
                "limit": {"type": "integer"},
            },
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "wiki_get",
        "description": "读取知识库单页全文（标题、别名、标签、summary、正文、来源 URL、更新时间）。用 pageId 精确取，或 title 按标题/别名查；可给 mode/scope 限定范围。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pageId": {"type": "string"},
                "title": {"type": "string"},
                "mode": {"type": "string"},
                "scope": {"type": "string"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "wiki_upsert",
        "description": "写入知识库页面（立即生效，标来源 sourceType=model 默认）。同 scope 内同标题/别名命中已有页时默认把 content 追加到正文末尾（带 updated 注释分隔），replace=true 才整页替换；aliases/tags/sourceUrls 取并集。新建需 title+content+mode 或 scope；采集自 wiki 的知识用 sourceUrl/sourceUrls 记录来源。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "content": {"type": "string"},
                "mode": {"type": "string"},
                "scope": {"type": "string"},
                "category": {"type": "string"},
                "summary": {"type": "string"},
                "aliases": {"type": "array", "items": {"type": "string"}},
                "tags": {"type": "array", "items": {"type": "string"}},
                "sourceUrl": {"type": "string"},
                "sourceUrls": {"type": "array", "items": {"type": "string"}},
                "pageId": {"type": "string"},
                "replace": {"type": "boolean"},
            },
            "required": ["title", "content"],
            "additionalProperties": False,
        },
    },
    {
        "name": "wiki_list",
        "description": "列出知识库页面（pageId/标题/分类/summary/来源/更新时间），可按 mode/scope/category 过滤，用于了解已有知识页再决定 wiki_get 或 wiki_upsert。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "mode": {"type": "string"},
                "scope": {"type": "string"},
                "category": {"type": "string"},
                "limit": {"type": "integer"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "web_search",
        "description": "联网搜索（需 VT_WEB_SEARCH_URL）；未配置时明确返回 not_configured。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}, "maxResults": {"type": "integer"}},
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "web_fetch",
        "description": "抓取 http(s) 页面；拒绝本机/内网地址，限制 2MB。",
        "inputSchema": {
            "type": "object",
            "properties": {"url": {"type": "string"}},
            "required": ["url"],
            "additionalProperties": False,
        },
    },
    {
        "name": "media_audio_evidence",
        "description": "抽取指定时间段的音频并调用原版字幕转录链路重转写，返回可读的只读音频证据文本。path 可省略：默认使用会话绑定的源媒体（传 sessionId）或 VT_CALIB_MEDIA_PATH；失败时明确返回不可用原因。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "sessionId": {"type": "string"},
                "startSeconds": {"type": "number"},
                "durationSeconds": {"type": "number"},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "media_frame_evidence",
        "description": "抽取指定时间点的画面并调用当前 AI 同源视觉通道描述画面文字/界面/场景，返回可读的只读画面证据文本。path 可省略：默认使用会话绑定的源媒体（传 sessionId）或 VT_CALIB_MEDIA_PATH；失败时明确返回不可用原因。",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string"}, "sessionId": {"type": "string"}, "startSeconds": {"type": "number"}},
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_consistency",
        "description": "全片跨 cue 一致性终检（书名号断裂/相邻边界重复/同源异译），报告-only，不改产物。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_audit",
        "description": "二校全片残留审计：terms=仍含已知错形且未出现官方名的 cue；omission=疑似漏译（空/无中文/与英文相同/英文长中文过短/ERROR 标记）；anchor_gap=参考行命中本模式实体完整英文锚点而中文行缺对应官方名。只报告，不改产物。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "checks": {"type": "array", "items": {"type": "string", "enum": ["terms", "omission", "anchor_gap"]}},
                "limit": {"type": "integer"},
            },
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_meta",
        "description": "片源档案（SUMMARY）：action='prompt' 返回权威提示词（标题≤30字/正好10标签/official_terms/script_suggestions）；action='finalize' 把模型 JSON 做确定性解析与 tag 佐证过滤。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "sessionId": {"type": "string"},
                "action": {"type": "string", "enum": ["prompt", "finalize"]},
                "raw": {"type": "string"},
                "origTitle": {"type": "string"},
                "roundNo": {"type": "integer"},
                "contextTokens": {"type": "integer"},
            },
            "required": ["sessionId", "action"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_kb_candidates",
        "description": "从已采纳改动提取「疑似新错形→官方名」学习候选（只产出、不自动入库）。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "verifiedEvidence": {"type": "string"}},
            "required": ["sessionId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_kb_promote",
        "description": "显式 promote：把高置信学习候选固化进校准库（错形→正形；置信门槛+去重+事务提交+失败回滚）。无 kbPath 时按 entry.mode 路由写入 kb/calib/<scope>/calib.sqlite（新 scope 首次写入自动建库）；kbPath 可显式指定 .sqlite/.db 或旧格式 .json。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "kbPath": {"type": "string"},
                "entries": {"type": "array", "items": {"type": "object"}},
                "minConfidence": {"type": "number"},
            },
            "required": ["entries"],
            "additionalProperties": False,
        },
    },
    {
        "name": "srt_context",
        "description": "只读查看指定 cue 及相邻 cue 的当前文本（含已提交改动），用于跨 cue 一致性判断。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "cueIndex": {"type": "integer"}, "window": {"type": "integer"}},
            "required": ["sessionId", "cueIndex"],
            "additionalProperties": False,
        },
    },
    {
        "name": "calib_check_candidate",
        "description": "只读检查一条候选改动：返回结构错误与改进建议（advisories），不拦截模型决策、不提交不改会话。需 delegate 会话。",
        "inputSchema": {
            "type": "object",
            "properties": {"sessionId": {"type": "string"}, "cueIndex": {"type": "integer"}, "text": {"type": "string"}},
            "required": ["sessionId", "cueIndex", "text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "decision_ask",
        "description": "只读决策参考：调用 decision-model（System One）对单个判断给出结构化建议（choice/noul/score），只提供复核或仲裁参考，不改字幕，是否采纳由你决定。端点或权限不满足时返回 available=false 与原因，不抛错。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "context": {"type": "string", "description": "判断所需的事实、证据或候选文本"},
                "question": {"type": "string", "description": "要判断的问题"},
                "type": {"type": "string", "enum": ["choice", "noul", "score"], "description": "问题类型，默认 choice"},
                "options": {
                    "type": "array",
                    "description": "choice 为选项对象数组（label/description）；score 为等级描述对象数组；noul 可省略",
                    "items": {
                        "type": "object",
                        "properties": {"label": {"type": "string"}, "description": {"type": "string"}},
                        "required": ["label"],
                    },
                },
            },
            "required": ["context", "question"],
            "additionalProperties": False,
        },
    },
]




def call_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    try:
        if name == "calib_ping":
            payload = {"pong": True, "engine": "python", "python": platform.python_version(), "server": SERVER_VERSION}
            if engine_adapter is not None:
                payload["authorityEngine"] = engine_adapter.status()
            return tool_result(payload)
        _DOMAIN_TOOLS = (
            (session_tools, session_tools.TOOL_NAMES),
            (kb_tools, kb_tools.TOOL_NAMES),
            (wiki_tools, wiki_tools.TOOL_NAMES),
            (media_evidence_tools, media_evidence_tools.TOOL_NAMES),
            (decision_tools, decision_tools.TOOL_NAMES),
        )
        for _mod, _names in _DOMAIN_TOOLS:
            if name in _names:
                _res = _mod.handle_tool(name, arguments)
                return _res if _res is not None else tool_error(f"未知工具：{name}")
        if name == "web_search":
            endpoint = os.environ.get("VT_WEB_SEARCH_URL")
            lim = max(1, min(int(arguments.get("limit") or arguments.get("maxResults") or 5), 20))
            if endpoint:
                url = f"{endpoint}?q={urllib.parse.quote(str(arguments['query']))}&limit={lim}"
                payload = web_fetch(url)
                return tool_result({"query": arguments["query"], "raw": payload["text"][:20000], "configured": True})
            # v3 W4：委托权威引擎 calib_web_agent（BWIKI/官方站检索链，免配置）。
            if engine_adapter is not None and engine_adapter.available():
                tools = engine_adapter.web_tools()
                if tools is not None:
                    structured = tools["search_structured"](str(arguments["query"]))
                    results = structured[:lim]
                    return tool_result({"query": arguments["query"], "results": results, "configured": True, "source": "calib_web_agent"})
            return tool_result({"query": arguments["query"], "results": [], "configured": False, "note": "VT_WEB_SEARCH_URL 未配置且权威引擎检索不可用"})

        if name == "web_fetch":
            return tool_result(web_fetch(str(arguments["url"])))
        return tool_error(f"未知工具：{name}")
    except KeyError as exc:
        return tool_error(str(exc))
    except Exception as exc:  # noqa: BLE001
        return tool_error(f"{type(exc).__name__}: {exc}")


def handle(message: dict[str, Any]) -> None:
    method = message.get("method")
    message_id = message.get("id")
    params = message.get("params") or {}

    if method == "initialize":
        result(message_id, {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
        return
    if method in ("notifications/initialized", "notifications/cancelled"):
        return
    if method == "ping":
        result(message_id, {})
        return
    if method == "tools/list":
        result(message_id, {"tools": TOOLS})
        return
    if method == "tools/call":
        name = str(params.get("name") or "")
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            error(message_id, -32602, "arguments 必须是对象")
            return
        result(message_id, call_tool(name, arguments))
        return
    if message_id is not None:
        error(message_id, -32601, f"未知方法：{method}")


def _load_llm_config(data_dir: str) -> dict[str, Any]:
    """读取 Python 设置服务的唯一配置源；密钥只留在本进程内。"""
    base = Path(data_dir) if data_dir else None
    ai = _read_json_file(base / "ai_config.json") if base else {}
    credentials = _read_json_file(base / "credentials.json") if base else {}
    enabled = ai.get("enabled")
    if enabled is False:
        raise RuntimeError("AI 已在设置中关闭，CalibAgent 需要启用 AI 才能执行")
    base_url = os.environ.get("VT_CALIB_LLM_BASE_URL") or str(ai.get("base_url") or ai.get("vision_base_url") or "").strip()
    model = os.environ.get("VT_CALIB_LLM_MODEL") or str(ai.get("model") or ai.get("vision_model") or "").strip()
    api_key = (
        os.environ.get("VT_CALIB_LLM_API_KEY")
        or str(credentials.get("api_key") or credentials.get("secret") or ai.get("api_key") or "").strip()
    )
    if not base_url:
        raise RuntimeError("未找到 AI 接口地址：请在设置页填写并保存 AI 配置")
    if not model:
        raise RuntimeError("未找到 AI 模型：请在设置页选择文本模型")
    if not api_key:
        raise RuntimeError("未找到 AI API Key：请在设置页填写并保存")
    return {"base_url": base_url.rstrip("/"), "model": model, "api_key": api_key, "config": ai}


def _chat_endpoint(base_url: str) -> str:
    if base_url.endswith("/chat/completions"):
        return base_url
    return base_url + "/chat/completions"


def _llm_chat(argv: list[str]) -> int:
    data_dir = ""
    for index, arg in enumerate(argv):
        if arg == "--data-dir" and index + 1 < len(argv):
            data_dir = argv[index + 1]
    try:
        request = json.load(sys.stdin)
        if not isinstance(request, dict):
            raise RuntimeError("stdin 必须是 JSON 对象")
        messages = request.get("messages")
        if not isinstance(messages, list) or not messages:
            raise RuntimeError("messages 不能为空")
        # 提示词里若混入孤立代理字符，后面 body.encode('utf-8') 会直接抛
        # surrogates not allowed 并让整个作业失败；这里先按替换字符清洗。
        messages = [
            {
                "role": str(item.get("role") or "user"),
                "content": _scrub_text(str(item.get("content") or "")),
            }
            if isinstance(item, dict)
            else item
            for item in messages
        ]
        config = _load_llm_config(data_dir)
        max_tokens = int(request.get("maxTokens") or config["config"].get("calib_max_tokens") or 8192)
        # 自动匹配的是模型官方最大输出（deepseek-v4.1-flash 393216 等），硬上限放宽到 1M。
        max_tokens = max(512, min(1048576, max_tokens))
        temperature = float(request.get("temperature", 0.2))
        temperature = max(0.0, min(1.0, temperature))
        timeout_ms = int(os.environ.get("VT_CALIB_LLM_TIMEOUT_MS") or 180000)
        timeout_s = max(30.0, min(300.0, timeout_ms / 1000.0))
        conf = config["config"] if isinstance(config.get("config"), dict) else {}
        env_thinking = os.environ.get("VT_CALIB_LLM_THINKING")
        thinking = request.get("thinking")
        if thinking is None and env_thinking is not None:
            thinking = env_thinking.strip().lower() not in ("0", "false", "off", "no")
        if thinking is None:
            thinking = bool(conf.get("calib_thinking", False))
        thinking = bool(thinking)
        effort = str(
            os.environ.get("VT_CALIB_LLM_EFFORT") or request.get("effort") or conf.get("calib_reasoning_effort") or ""
        ).strip().lower()
        # 官方文档可落地的五档；空值不发，旧值不再把所有高档位压成 high。
        if effort not in ("low", "medium", "high", "xhigh", "max"):
            effort = ""
        body_obj: dict[str, Any] = {
            "model": config["model"],
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if thinking:
            # 兼容模式（DashScope 系）用 enable_thinking；仍不支持时按报错字段单独降级重试。
            body_obj["enable_thinking"] = True
            if effort:
                body_obj["reasoning_effort"] = effort
        def post(raw_body: bytes) -> dict[str, Any]:
            req = urllib.request.Request(
                _chat_endpoint(config["base_url"]),
                data=raw_body,
                method="POST",
                headers={
                    "Content-Type": "application/json; charset=utf-8",
                    "Authorization": "Bearer " + config["api_key"],
                },
            )
            with urllib.request.urlopen(req, timeout=timeout_s) as response:  # noqa: S310 - 用户配置的 AI 端点
                return json.loads(response.read().decode("utf-8"))

        while True:
            body = json.dumps(body_obj, ensure_ascii=False).encode("utf-8")
            try:
                payload = post(body)
                break
            except urllib.error.HTTPError as exc:
                detail = _redact_secret(exc.read().decode("utf-8", "replace"))[:300]
                # 端点不认思考参数时按报错点名字段单独降级：先丢 reasoning_effort/ enable_thinking
                # 中不支持的字段，另一项仍保留；绝不能因为一个可选参数把整个思考模式打死。
                if thinking and exc.code in (400, 422):
                    low = detail.lower()
                    changed = False
                    if "reasoning_effort" in low and "reasoning_effort" in body_obj:
                        body_obj.pop("reasoning_effort", None)
                        changed = True
                    elif "enable_thinking" in low and "enable_thinking" in body_obj:
                        body_obj.pop("enable_thinking", None)
                        changed = True
                    elif "enable_thinking" in body_obj or "reasoning_effort" in body_obj:
                        body_obj.pop("enable_thinking", None)
                        body_obj.pop("reasoning_effort", None)
                        changed = True
                    if changed:
                        thinking = "enable_thinking" in body_obj
                        continue
                # 个别网关只接受比模型上限更小的 max_tokens：报错里提到 token 就减半重试。
                if exc.code in (400, 413, 422) and "token" in detail.lower() and max_tokens > 1024:
                    max_tokens = max(1024, max_tokens // 2)
                    body_obj["max_tokens"] = max_tokens
                    continue
                raise RuntimeError(f"LLM HTTP {exc.code}：{detail}") from exc
            except urllib.error.URLError as exc:
                raise RuntimeError(f"LLM 连接失败：{exc.reason}") from exc
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            raise RuntimeError("LLM 接口报错：" + _redact_secret(str(payload["error"].get("message") or ""))[:300])
        choices = payload.get("choices") if isinstance(payload, dict) else None
        choice = choices[0] if isinstance(choices, list) and choices else {}
        message = choice.get("message") if isinstance(choice, dict) else {}
        content = str((message or {}).get("content") or "").strip()
        reasoning_text = str((message or {}).get("reasoning_content") or "").strip()
        if not content:
            finish = choice.get("finish_reason") if isinstance(choice, dict) else "unknown"
            raise RuntimeError(f"LLM 返回空内容（finish_reason={finish}，reasoning_chars={len(reasoning_text)}）")
        # 回包带上真正使用的模型、用量与思考链：主进程据此打日志，避免「日志报的模型」和「实际调的模型」两张皮。
        usage = payload.get("usage") if isinstance(payload, dict) else None
        send(
            {
                "ok": True,
                "content": content,
                "model": config["model"],
                "thinking": thinking,
                "reasoning": _scrub_text(reasoning_text),
                "usage": usage if isinstance(usage, dict) else None,
            }
        )
        return 0
    except Exception as exc:  # noqa: BLE001 - 统一回结构化错误，不泄漏密钥
        send({"ok": False, "error": _redact_secret(str(exc))})
        return 1


def main() -> int:
    log(f"started pid={os.getpid()} python={platform.python_version()} tools={len(TOOLS)}")
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError as exc:
            log(f"非法 JSON：{exc}")
            continue
        if not isinstance(message, dict):
            continue
        try:
            handle(message)
        except Exception as exc:  # noqa: BLE001
            message_id = message.get("id")
            if message_id is not None:
                error(message_id, -32603, f"内部错误：{exc}")
            log(f"处理失败：{exc}")
    return 0


if __name__ == "__main__":
    _force_utf8_stdio()
    if "--llm-chat" in sys.argv:
        raise SystemExit(_llm_chat(sys.argv[1:]))
    raise SystemExit(main())
