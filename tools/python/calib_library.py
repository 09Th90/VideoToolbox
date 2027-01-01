#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Dual-library layout and scope resolution.

Library root (default ``<repo>/kb``; override ``VT_KB_ROOT``)::

    kb/
      calib/<scope>/calib.sqlite     校准库（每 scope 一个 SQLite，WAL）
      wiki/<scope>/wiki.sqlite       知识库派生索引 + <分类>/<标题>.md 页面
      manage.py                      唯一管理脚本

A scope is either a game slug (``wuthering-waves``, ``endfield`` ...) or a
project scope (``project/hermes-calib``). ``scope_for_mode()`` maps subtitle
calibration modes (``bi``, ``wuwa-ko``, ``endo-bi`` ...) to game scopes.

Stdlib only. Imported by calib_kb_sqlite / calib_wiki / MCP server / plugin /
kernel_host / kb/manage.py.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Iterable, Optional

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LIBRARY_REL = "kb"
DEFAULT_ROOT_JSON_REL = "subtitle_learned_kb.json"

SCOPE_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
PROJECT_SCOPE_RE = re.compile(r"^project/[a-z0-9][a-z0-9-]{0,40}$")
CATEGORY_RE = re.compile(r"^[0-9A-Za-z\u3400-\u9fff][0-9A-Za-z\u3400-\u9fff_\- ]{0,30}$")

# Ordered: longer / more specific prefixes first. Match is exact or "<key>-..."
_SCOPE_RULES: tuple[tuple[str, str], ...] = (
    ("wuwa", "wuthering-waves"),
    ("bi", "wuthering-waves"),
    ("endo", "endfield"),
    ("gachasame", "arknights"),
    ("ak", "arknights"),
    ("pgr", "pgr"),
    ("reverse1999", "reverse-1999"),
    ("silver-palace", "silver-palace"),
    ("ffrs", "ff14-rs"),
    ("ff14", "ff14"),
    ("gfl2", "girls-frontline-2"),
    ("hsr", "honkai-star-rail"),
    ("limbus", "limbus-company"),
    ("pbz", "pbz"),
    ("pkm", "pokemon"),
    ("morimens", "morimens"),
    ("zel", "zelda"),
    ("zho", "zh-only"),
    ("wwm", "where-winds-meet"),
    ("wwoc", "multi-game-ost"),
    ("gacha-f2p", "gacha-mix"),
    ("too-many-gacha", "gacha-mix"),
    ("tga26", "tga-awards"),
    ("tga", "tga-awards"),
    ("bnb", "bnb"),
    ("react", "react"),
    ("zzz", "zenless-zone-zero"),
    ("zenless", "zenless-zone-zero"),
    ("kda", "league-of-legends"),
    ("lol", "league-of-legends"),
)

SCOPE_NAMES: dict[str, str] = {
    "wuthering-waves": "鸣潮",
    "endfield": "明日方舟：终末地",
    "arknights": "明日方舟",
    "pgr": "战双帕弥什",
    "reverse-1999": "重返未来：1999",
    "silver-palace": "白银之城",
    "ff14": "最终幻想14",
    "ff14-rs": "最终幻想：共鸣（FFRS）",
    "girls-frontline-2": "少女前线2",
    "honkai-star-rail": "崩坏：星穹铁道",
    "limbus-company": "边狱公司",
    "pokemon": "宝可梦",
    "zelda": "塞尔达传说",
    "morimens": "忘却前夜",
    "where-winds-meet": "燕云十六声",
    "multi-game-ost": "综合手游OST",
    "gacha-mix": "抽卡游戏综合话题",
    "tga-awards": "TGA 游戏大奖",
    "bnb": "不完全燃烧（Burn Nor Blaze）",
    "pbz": "影之刃零",
    "ssv": "星之救援者",
    "zenless-zone-zero": "绝区零",
    "league-of-legends": "英雄联盟",
    "react": "音乐点评",
    "zh-only": "中文行专属",
    "project/hermes-calib": "hermes-calib 项目",
    "other": "其他",
}


def repo_root(root: str | os.PathLike[str] | None = None) -> Path:
    return Path(root).resolve() if root else REPO_ROOT


def root_json_path(root: str | os.PathLike[str] | None = None) -> Path:
    return repo_root(root) / DEFAULT_ROOT_JSON_REL


def read_root_json(root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    path = root_json_path(root)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - missing/corrupt shell is handled by callers
        return {}
    return data if isinstance(data, dict) else {}


def library_root(root: str | os.PathLike[str] | None = None, *, create: bool = False) -> Path:
    base = repo_root(root)
    env = (os.environ.get("VT_KB_ROOT") or "").strip()
    if env:
        path = Path(env)
        if not path.is_absolute():
            path = base / path
    else:
        data = read_root_json(base)
        storage = data.get("storage") if isinstance(data.get("storage"), dict) else {}
        rel = str(storage.get("libraryRoot") or DEFAULT_LIBRARY_REL).strip() or DEFAULT_LIBRARY_REL
        path = Path(rel)
        if not path.is_absolute():
            path = base / path
    path = path.resolve()
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def calib_root(root: str | os.PathLike[str] | None = None) -> Path:
    return library_root(root) / "calib"


def wiki_root(root: str | os.PathLike[str] | None = None) -> Path:
    return library_root(root) / "wiki"


def normalize_scope(scope: str) -> str:
    raw = str(scope or "").strip().replace("\\", "/").lower()
    raw = re.sub(r"/+", "/", raw).strip("/")
    if PROJECT_SCOPE_RE.match(raw) or SCOPE_SLUG_RE.match(raw):
        return raw
    raise ValueError(f"非法 scope：{scope!r}（仅允许小写拼音/ASCII slug 或 project/<name>）")


def normalize_category(category: Any, default: str = "其他") -> str:
    raw = str(category or "").strip().replace("\\", "/").split("/")[-1].strip()
    raw = re.sub(r'[<>:"|?*\x00-\x1f]', "", raw).strip(" .")
    if not raw or not CATEGORY_RE.match(raw):
        return default
    return raw


def _slugify_unknown(prefix: str) -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", prefix.strip().lower()).strip("-")
    if not slug or not SCOPE_SLUG_RE.match(slug):
        return "other"
    return slug


def scope_for_mode(mode: Any) -> str:
    """Map a subtitle calibration mode to a library scope slug."""
    raw = str(mode or "").strip().lower()
    if not raw:
        return "other"
    if raw.startswith("project/"):
        try:
            return normalize_scope(raw)
        except ValueError:
            return "other"
    for key, slug in _SCOPE_RULES:
        if raw == key or raw.startswith(key + "-"):
            return slug
    prefix = raw.split("-", 1)[0].split("_", 1)[0]
    return _slugify_unknown(prefix)


def display_name(scope: str) -> str:
    key = str(scope or "").strip().lower()
    return SCOPE_NAMES.get(key, key)


def calib_db_for_scope(scope: str, root: str | os.PathLike[str] | None = None) -> Path:
    return calib_root(root) / normalize_scope(scope) / "calib.sqlite"


def calib_db_for_mode(mode: Any, root: str | os.PathLike[str] | None = None) -> Path:
    return calib_db_for_scope(scope_for_mode(mode), root)


def discover_calib_dbs(root: str | os.PathLike[str] | None = None) -> list[Path]:
    base = calib_root(root)
    if not base.is_dir():
        return []
    out: list[Path] = []
    for path in sorted(base.rglob("calib.sqlite")):
        if path.is_file():
            out.append(path)
    return out


def scope_of_calib_db(db_path: str | os.PathLike[str], root: str | os.PathLike[str] | None = None) -> str:
    base = calib_root(root).resolve()
    path = Path(db_path).resolve()
    try:
        rel = path.parent.relative_to(base)
    except ValueError:
        return path.parent.name
    return rel.as_posix()


def discover_calib_scopes(root: str | os.PathLike[str] | None = None) -> list[str]:
    return [scope_of_calib_db(p, root) for p in discover_calib_dbs(root)]


def wiki_scope_dir(scope: str, root: str | os.PathLike[str] | None = None, *, create: bool = False) -> Path:
    path = wiki_root(root) / normalize_scope(scope)
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def wiki_index_path(scope: str, root: str | os.PathLike[str] | None = None) -> Path:
    return wiki_scope_dir(scope, root) / "wiki.sqlite"


def _scope_from_wiki_rel(rel: str) -> str:
    parts = rel.split("/")
    if parts and parts[0] == "project":
        return "/".join(parts[:2]) if len(parts) >= 2 else "project"
    return parts[0] if parts else ""


def discover_wiki_scopes(root: str | os.PathLike[str] | None = None) -> list[str]:
    base = wiki_root(root)
    if not base.is_dir():
        return []
    scopes: set[str] = set()
    for path in base.rglob("*.md"):
        if not path.is_file():
            continue
        rel = path.relative_to(base).as_posix()
        scope = _scope_from_wiki_rel(rel)
        if scope:
            scopes.add(scope)
    return sorted(scopes)


def all_scopes(root: str | os.PathLike[str] | None = None) -> dict[str, Any]:
    calib = discover_calib_scopes(root)
    wiki = discover_wiki_scopes(root)
    names = sorted(set(calib) | set(wiki) | {"project/hermes-calib", "wuthering-waves", "endfield", "arknights", "pgr"})
    return {
        "root": str(library_root(root)),
        "calib": calib,
        "wiki": wiki,
        "scopes": [
            {"scope": scope, "name": display_name(scope), "hasCalib": scope in calib, "hasWiki": scope in wiki}
            for scope in names
        ],
    }


def mode_scope_table() -> list[tuple[str, str, str]]:
    return [(key, slug, display_name(slug)) for key, slug in _SCOPE_RULES]
