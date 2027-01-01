# -*- coding: utf-8 -*-
"""vt_calib_kb —— Hermes-Agent 双库只读提示 / 预取提供者（无写工具）。

后端库在 ``kb/``（环境变量 ``VT_KB_ROOT`` 由 kernel_host 注入；缺省 <仓库根>/kb）：
  - 校准库 ``kb/calib/<scope>/calib.sqlite``：错形 → 正形配对（count/status/samples…），
    由 MCP 工具 ``kb_lookup`` 查询、``calib_kb_promote`` 写入；
  - 知识库 ``kb/wiki/<scope>/…/*.md``（Markdown + front matter，每 scope 一个可重建
    ``wiki.sqlite`` 搜索索引）：内置小 wiki，由 MCP 工具
    ``wiki_search/wiki_get/wiki_upsert/wiki_list`` 读写。
根 ``subtitle_learned_kb.json`` 只保留 ``storage`` 指针与 ``training_*`` 元数据。

对外契约（agent.memory_provider.MemoryProvider）：
  - system_prompt_block()：项目笔记 + 校准库概览 + 知识库概览（标识行 ``CALIB LIBRARY MEMORY``）
  - prefetch(query)：本轮文本命中 confirmed 词条（``CALIB LIBRARY RECALL``）与
    知识库页标题/别名/标签（``WIKI RECALL``）的只读参考
  - get_tool_schemas() 返回 ``[]``；handle_tool_call() 仅返回未知工具错误（旧 ``calib_memory`` 已取消）
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any

from agent.memory_provider import MemoryProvider, RecallStatus

PROMPT_MARKER = "CALIB LIBRARY MEMORY"
PROJECT_SCOPE = "project/hermes-calib"
PROJECT_NOTES_BUDGET = 2200
_RECALL_LIMIT = 12
_WIKI_RECALL_LIMIT = 3
_RECALL_MIN_QUERY = 4


# ---------------------------------------------------------------------------
# 路径与只读解析（stdlib-only，不依赖 tools/python 在 sys.path 上）
# ---------------------------------------------------------------------------

def _find_repo_root(hermes_home: Any = None, start: Path | None = None) -> Path:
    bases: list[Path] = []
    for key in ("VT_CALIB_KB_PATH", "VT_CALIB_KB"):
        raw = (os.environ.get(key) or "").strip().strip('"')
        if raw:
            p = Path(raw).expanduser()
            bases.append(p.parent if p.suffix.lower() == ".json" else p)
    if hermes_home:
        home = Path(str(hermes_home)).expanduser().resolve()
        bases.extend([home.parent.parent, home.parent, home])
    here = start or Path(__file__).resolve()
    bases.extend(list(here.parents))
    for base in bases:
        try:
            b = base.resolve()
        except OSError:
            continue
        if (b / "subtitle_learned_kb.json").is_file() or (b / "kb").is_dir():
            return b
    return Path(__file__).resolve().parents[3]


def _resolve_root_json(hermes_home: Any = None) -> Path:
    for key in ("VT_CALIB_KB_PATH", "VT_CALIB_KB"):
        raw = (os.environ.get(key) or "").strip().strip('"')
        if raw:
            return Path(raw).expanduser().resolve()
    return _find_repo_root(hermes_home) / "subtitle_learned_kb.json"


def _resolve_library_root(hermes_home: Any = None, kb_root_override: str | None = None) -> Path:
    env = (os.environ.get("VT_KB_ROOT") or "").strip().strip('"')
    if env:
        return Path(env).expanduser().resolve()
    repo = _find_repo_root(hermes_home)
    try:
        data = json.loads((repo / "subtitle_learned_kb.json").read_text(encoding="utf-8"))
        storage = data.get("storage") if isinstance(data, dict) else None
        rel = str(storage.get("libraryRoot") or "").strip() if isinstance(storage, dict) else ""
        if rel:
            p = Path(rel)
            return (p if p.is_absolute() else repo / p).resolve()
    except Exception:
        pass
    return (repo / "kb").resolve()


def _norm(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip().casefold()


def _parse_scalar(raw: str) -> Any:
    raw = raw.strip()
    if not raw:
        return ""
    if raw.startswith("[") or raw.startswith("{") or raw.startswith('"'):
        try:
            return json.loads(raw)
        except Exception:
            pass
    if raw.startswith("'") and raw.endswith("'") and len(raw) >= 2:
        return raw[1:-1].replace("''", "'")
    return raw


def _as_list(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(v).strip() for v in value if str(v).strip()]
    text = str(value or "").strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return [str(v).strip() for v in parsed if str(v).strip()]
        except Exception:
            pass
    return [part.strip() for part in text.split(",") if part.strip()]


def _parse_page_markdown(text: str) -> tuple[dict[str, Any], str]:
    meta: dict[str, Any] = {}
    body = text
    if text.lstrip("\ufeff").startswith("---"):
        raw = text.lstrip("\ufeff")
        lines = raw.splitlines()
        end = None
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                end = i
                break
        if end is not None:
            for line in lines[1:end]:
                if ":" not in line:
                    continue
                key, _, value = line.partition(":")
                meta[key.strip()] = _parse_scalar(value)
            body = "\n".join(lines[end + 1:]).strip()
    return meta, body


# ---------------------------------------------------------------------------
# Provider
# ---------------------------------------------------------------------------

class VtCalibKBProvider(MemoryProvider):
    """双库只读提供者：提示/预取项目笔记、校准库概览与知识库命中。"""

    def __init__(self) -> None:
        self._kb_path: Path | None = None
        self._lib_root: Path | None = None
        self._lock = threading.RLock()
        self._last_recall: RecallStatus | None = None
        self._session_id: str = ""

    # -- identity -----------------------------------------------------------

    @property
    def name(self) -> str:
        return "vt_calib_kb"

    def is_available(self) -> bool:
        try:
            p = self._kb_path or _resolve_root_json(None)
            if p.is_file():
                with open(p, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return True
            return self._library_root().is_dir()
        except Exception:
            return False

    def unavailable_reason(self) -> str:
        return "未找到校准库/知识库根目录 kb/（VT_KB_ROOT 或 <仓库根>/kb）与 subtitle_learned_kb.json"

    def initialize(self, session_id: str, **kwargs) -> None:
        self._session_id = str(session_id or "")
        hermes_home = kwargs.get("hermes_home")
        self._kb_path = _resolve_root_json(hermes_home)
        self._lib_root = _resolve_library_root(hermes_home)

    def _library_root(self) -> Path:
        if self._lib_root is None:
            self._lib_root = _resolve_library_root(None)
        return self._lib_root

    # -- 校准库（只读） -------------------------------------------------------

    @staticmethod
    def _open_db_readonly(db_path: Path) -> sqlite3.Connection:
        try:
            conn = sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2.0)
            conn.execute("PRAGMA query_only=ON")
            return conn
        except sqlite3.Error:
            conn = sqlite3.connect(str(db_path), timeout=2.0)
            conn.execute("PRAGMA query_only=ON")
            return conn

    def _calib_dbs(self) -> list[Path]:
        calib_root = self._library_root() / "calib"
        if not calib_root.is_dir():
            return []
        return sorted(p for p in calib_root.glob("*/calib.sqlite") if p.is_file())

    def _db_stats(self, db_path: Path) -> dict[str, int] | None:
        try:
            conn = self._open_db_readonly(db_path)
            try:
                total = conn.execute("SELECT COUNT(*) FROM candidates").fetchone()[0]
                confirmed = conn.execute("SELECT COUNT(*) FROM candidates WHERE status='confirmed'").fetchone()[0]
                return {"candidates": int(total), "confirmed": int(confirmed)}
            finally:
                conn.close()
        except Exception:
            return None

    def _db_confirmed_rows(self, db_path: Path) -> list[tuple[str, str, int]]:
        try:
            conn = self._open_db_readonly(db_path)
            try:
                rows = conn.execute(
                    "SELECT wrong, right, count FROM candidates "
                    "WHERE status='confirmed' AND length(wrong)>=2 AND wrong<>right"
                ).fetchall()
            finally:
                conn.close()
        except Exception:
            return []
        out: list[tuple[str, str, int]] = []
        for wrong, right, count in rows:
            try:
                n = int(count or 0)
            except (TypeError, ValueError):
                n = 0
            out.append((str(wrong or ""), str(right or ""), n))
        return out

    # -- 知识库（只读 Markdown 扫描） ----------------------------------------

    def _wiki_root(self) -> Path:
        return self._library_root() / "wiki"

    def _wiki_pages(self, scope_filter: str | None = None) -> list[dict[str, Any]]:
        wiki_root = self._wiki_root()
        if not wiki_root.is_dir():
            return []
        pages: list[dict[str, Any]] = []
        for md in sorted(wiki_root.rglob("*.md")):
            try:
                rel = md.relative_to(wiki_root).parts
            except ValueError:
                continue
            if len(rel) < 2:
                continue
            scope = "/".join(rel[:2]) if rel[0] == "project" and len(rel) >= 3 else rel[0]
            if scope_filter and scope != scope_filter:
                continue
            try:
                text = md.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            meta, body = _parse_page_markdown(text)
            rel_no_ext = "/".join(rel)[:-3] if rel[-1].lower().endswith(".md") else "/".join(rel)
            title = str(meta.get("title") or md.stem).strip()
            pages.append({
                "pageId": f"{scope}/{rel_no_ext}".replace("//", "/"),
                "scope": scope,
                "title": title,
                "aliases": _as_list(meta.get("aliases")),
                "tags": _as_list(meta.get("tags")),
                "summary": str(meta.get("summary") or "").strip(),
                "source_type": str(meta.get("source_type") or "manual").strip() or "manual",
                "updated_at": str(meta.get("updated_at") or "").strip(),
                "body": body,
                "path": str(md),
            })
        return pages

    def _project_notes(self, budget: int = PROJECT_NOTES_BUDGET) -> tuple[str, int]:
        pages = [p for p in self._wiki_pages(PROJECT_SCOPE)]
        pages.sort(key=lambda p: p["pageId"])
        chunks: list[str] = []
        used = 0
        total_chars = 0
        for page in pages:
            body = str(page.get("body") or "").strip()
            total_chars += len(body)
            block = f"### {page['title']}\n\n{body}"
            if used + len(block) > budget:
                remain = max(0, budget - used)
                if remain > 0:
                    chunks.append(block[:remain].rstrip())
                break
            chunks.append(block)
            used += len(block) + 2
        return "\n\n".join(chunks), total_chars

    # -- system prompt ------------------------------------------------------

    def system_prompt_block(self) -> str:
        lines: list[str] = [
            f"# {PROMPT_MARKER}（校准库 + 知识库双库只读提示）",
            "",
            "## 项目笔记（知识库 project/hermes-calib）",
        ]
        try:
            notes, _chars = self._project_notes()
            lines.append(notes if notes.strip() else "（空）")
        except Exception as exc:  # 库不可读时不阻断会话
            lines.append(f"（项目笔记当前不可读：{exc}）")
        lines.append("")
        lines.append("## 校准库概览（错形 → 官方名配对；用 kb_lookup 查词、calib_kb_promote 入库）")
        dbs = self._calib_dbs()
        if not dbs:
            lines.append("- （暂无校准库 scope）")
        for db in dbs:
            scope = db.parent.name
            stats = self._db_stats(db)
            if stats is not None:
                lines.append(f"- {scope}：{db}（SQLite；词条 {stats['candidates']} 条，confirmed {stats['confirmed']} 条）")
            else:
                lines.append(f"- {scope}：{db}（SQLite；当前不可读）")
        lines.append("")
        lines.append("## 知识库概览（内置小 wiki：游戏/项目知识页；用 wiki_search/wiki_get/wiki_upsert/wiki_list）")
        try:
            pages = self._wiki_pages()
        except Exception:
            pages = []
        if not pages:
            lines.append("- （暂无知识库页面）")
        else:
            by_scope: dict[str, list[dict[str, Any]]] = {}
            for page in pages:
                by_scope.setdefault(page["scope"], []).append(page)
            for scope in sorted(by_scope):
                rows = by_scope[scope]
                chars = sum(len(str(r.get("body") or "")) for r in rows)
                lines.append(f"- {scope}：{len(rows)} 篇 / 约 {chars} 字")
        lines.append(
            "- 工具：`wiki_search` 搜摘要、`wiki_get` 取全文/详情、`wiki_upsert` 写入知识页"
            "（模型写入默认 sourceType=model，采集自 wiki 时带 sourceUrl/sourceUrls）、`wiki_list` 看目录；"
            "校准库用 `kb_lookup`（查错形→正形）与 `calib_kb_promote`（入校准库）。"
        )
        return "\n".join(lines)

    # -- recall -------------------------------------------------------------

    def prefetch(self, query: str, *, session_id: str = "") -> str:
        self._last_recall = None
        text = str(query or "").strip()
        if len(text) < _RECALL_MIN_QUERY or text.startswith("/"):
            return ""
        sections: list[str] = []
        recall_count = 0
        # 1) 校准库 confirmed 词条：本轮文本包含错形
        hits: list[tuple[int, int, str, str, str, int]] = []
        seen_db_wrong: set[tuple[str, str]] = set()
        for db in self._calib_dbs():
            for raw_wrong, raw_right, count in self._db_confirmed_rows(db):
                wrong = raw_wrong.strip()
                right = raw_right.strip()
                if len(wrong) < 2 or not right or wrong == right:
                    continue
                if wrong not in text:
                    continue
                key = (wrong, right)
                if key in seen_db_wrong:
                    continue
                seen_db_wrong.add(key)
                hits.append((-count, -len(wrong), wrong, right, "confirmed", count))
        if hits:
            hits.sort()
            picked: list[tuple[str, str, str, int]] = []
            seen: set[tuple[str, str]] = set()
            for _, _, wrong, right, status, count in hits:
                key = (wrong, right)
                if key in seen:
                    continue
                seen.add(key)
                picked.append((wrong, right, status, count))
                if len(picked) >= _RECALL_LIMIT:
                    break
            if picked:
                recall_count += len(picked)
                lines = ["CALIB LIBRARY RECALL（本轮文本命中校准库词条，仅供参考；错形 → 官方名）"]
                for wrong, right, status, count in picked:
                    lines.append(f"- 「{wrong}」→「{right}」（{status}，历史命中 {count} 次）")
                lines.append("（更多上下文可调用 kb_lookup 按 mode 查对应 scope 校准库。）")
                sections.append("\n".join(lines))
        # 2) 知识库页：标题/别名/标签字面命中本轮文本
        try:
            pages = self._wiki_pages()
        except Exception:
            pages = []
        q_low = text.lower()
        wiki_hits: list[tuple[int, str, dict[str, Any]]] = []
        for page in pages:
            terms = [page["title"], *page["aliases"], *page["tags"]]
            best = 0
            for term in terms:
                tn = term.strip().lower()
                if len(tn) >= 2 and tn in q_low:
                    best = max(best, len(tn))
            if best > 0:
                wiki_hits.append((best, page["title"], page))
        if wiki_hits:
            wiki_hits.sort(key=lambda item: (-item[0], item[1]))
            selected = wiki_hits[:_WIKI_RECALL_LIMIT]
            recall_count += len(selected)
            lines = ["WIKI RECALL（本轮文本命中知识库页标题/别名/标签，仅供参考；细节用 wiki_get 取全文）"]
            for _score, _title, page in selected:
                summary = page["summary"] or re.sub(r"\s+", " ", page["body"])[:160]
                lines.append(f"- [{page['pageId']}] {page['title']}：{summary[:200]}")
            sections.append("\n".join(lines))
        if not sections:
            return ""
        self._last_recall = RecallStatus(provider_label="校准库/知识库", count=recall_count)
        return "\n\n".join(sections)

    def recall_status(self) -> RecallStatus | None:
        return self._last_recall

    # -- tool surface（无写工具；旧 calib_memory 已取消） ----------------------

    def get_tool_schemas(self) -> list[dict[str, Any]]:
        return []

    def handle_tool_call(self, tool_name: str, args: dict[str, Any], **kwargs) -> str:
        return json.dumps(
            {"success": False, "error": f"未知工具：{tool_name}（vt_calib_kb 不提供记忆写工具；校准库用 kb_lookup/calib_kb_promote，知识库用 wiki_search/wiki_get/wiki_upsert/wiki_list）"},
            ensure_ascii=False,
        )

    # -- misc ---------------------------------------------------------------

    def backup_paths(self) -> list[str]:
        paths: list[str] = []
        try:
            root_json = self._kb_path or _resolve_root_json(None)
            if root_json.is_file():
                paths.append(str(root_json))
            for db in self._calib_dbs():
                paths.append(str(db))
            wiki_root = self._wiki_root()
            if wiki_root.is_dir():
                paths.extend(str(p) for p in sorted(wiki_root.rglob("*.md")))
        except Exception:
            pass
        return paths

    def sync_turn(self, user_content: str, assistant_content: str, *, session_id: str = "", messages=None, turn_author=None) -> None:
        return None

    def shutdown(self) -> None:
        return None


def register(ctx) -> None:  # Hermes 用户插件目录加载时优先走 register(ctx)
    ctx.register_memory_provider(VtCalibKBProvider())
