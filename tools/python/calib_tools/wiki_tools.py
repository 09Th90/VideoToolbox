# -*- coding: utf-8 -*-
"""知识库 Wiki 工具域：wiki_search / wiki_get / wiki_upsert / wiki_list。"""
from __future__ import annotations

from typing import Any

from calib_tools.common import tool_error, tool_result
from calib_tools import kb_tools

try:
    import calib_wiki as kb_wiki
except Exception:  # noqa: BLE001 - 知识库模块缺失时 wiki_* 工具返回明确错误
    kb_wiki = None

TOOL_NAMES = frozenset({"wiki_search", "wiki_get", "wiki_upsert", "wiki_list"})


def handle_tool(name: str, arguments: dict[str, Any]) -> dict[str, Any] | None:
    if name in ("wiki_search", "wiki_get", "wiki_upsert", "wiki_list"):
        if kb_wiki is None:
            return tool_error("知识库模块不可用（缺少 calib_wiki.py）")
        wiki_root = kb_tools._mcp_repo_root()
        try:
            if name == "wiki_search":
                result = kb_wiki.search_pages(
                    str(arguments.get("query") or ""),
                    wiki_root,
                    mode=str(arguments.get("mode") or "") or None,
                    scope=str(arguments.get("scope") or "") or None,
                    category=str(arguments.get("category") or "") or None,
                    limit=int(arguments.get("limit") or 5),
                )
                return tool_result(result)
            if name == "wiki_get":
                page_id = str(arguments.get("pageId") or "").strip()
                title = str(arguments.get("title") or "").strip()
                if not page_id and not title:
                    return tool_error("wiki_get 需要 pageId 或 title")
                page = kb_wiki.get_page(
                    wiki_root,
                    page_id=page_id or None,
                    title=title or None,
                    mode=str(arguments.get("mode") or "") or None,
                    scope=str(arguments.get("scope") or "") or None,
                )
                if page is None:
                    return tool_result({
                        "found": False,
                        "pageId": page_id or None,
                        "title": title or None,
                        "note": "知识库中未找到匹配页面；可先用 wiki_search/wiki_list 查看已有页面",
                    })
                out = dict(page)
                out.pop("content_hash", None)
                out.update({
                    "sourceType": page.get("source_type") or "manual",
                    "sourceUrls": page.get("source_urls") or [],
                    "createdAt": page.get("created_at") or "",
                    "updatedAt": page.get("updated_at") or "",
                    "found": True,
                })
                return tool_result(out)
            if name == "wiki_upsert":
                title = str(arguments.get("title") or "").strip()
                content = str(arguments.get("content") or "")
                if not title or not content.strip():
                    return tool_error("wiki_upsert 需要 title 和非空 content")
                result = kb_wiki.upsert_page(
                    wiki_root,
                    title=title,
                    content=content,
                    scope=str(arguments.get("scope") or "") or None,
                    mode=str(arguments.get("mode") or "") or None,
                    category=str(arguments.get("category") or "") or None,
                    summary=arguments.get("summary"),
                    aliases=arguments.get("aliases"),
                    tags=arguments.get("tags"),
                    source_urls=arguments.get("sourceUrls"),
                    source_url=arguments.get("sourceUrl"),
                    page_id=str(arguments.get("pageId") or "") or None,
                    replace=bool(arguments.get("replace")),
                    source_type="model",
                )
                return tool_result(result)
            if name == "wiki_list":
                result = kb_wiki.list_pages(
                    wiki_root,
                    mode=str(arguments.get("mode") or "") or None,
                    scope=str(arguments.get("scope") or "") or None,
                    category=str(arguments.get("category") or "") or None,
                    limit=int(arguments.get("limit") or 50),
                )
                return tool_result(result)
        except Exception as exc:  # noqa: BLE001 - WikiError/WikiLockError/参数错误统一转 tool_error
            return tool_error(f"{name} 失败：{exc}")
    return None
