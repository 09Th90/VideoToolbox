# -*- coding: utf-8 -*-

"""把 YouTube live_chat JSONL 拍平成统一弹幕条目。

输入：yt-dlp --write-subs --sub-langs live_chat 产出的 .live_chat.json
输出：每行一个 {t_ms, t, author, text, kind, amount} 的 JSONL
"""
import json
import re
import sys
from collections import Counter


KIND = {
    "liveChatTextMessageRenderer": "chat",
    "liveChatPaidMessageRenderer": "superchat",
    "liveChatMembershipItemRenderer": "membership",
    "liveChatSponsorshipsGiftPurchaseAnnouncementRenderer": "gift",
    "giftMessageViewModel": "gift",
    "liveChatViewerEngagementMessageRenderer": "system",
    "liveChatModeChangeMessageRenderer": "mode",
    "liveChatPlaceholderItemRenderer": "placeholder",
}


def runs_text(message):
    if not isinstance(message, dict):
        return ""
    if isinstance(message.get("simpleText"), str):
        return message["simpleText"]
    parts = []
    for r in message.get("runs") or []:
        if not isinstance(r, dict):
            continue
        if isinstance(r.get("text"), str):
            parts.append(r["text"])
        emoji = r.get("emoji") or {}
        if isinstance(emoji, dict) and emoji.get("shortcuts"):
            parts.append(str(emoji["shortcuts"][0]))
    return "".join(parts)


def hhmmss(ms):
    if ms is None:
        return ""
    s, ms = divmod(int(ms), 1000)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return "%02d:%02d:%02d.%03d" % (h, m, s, ms)


def _rows_from_live_chat(obj, counts):
    """一条 replayChatItemAction（yt-dlp live_chat JSONL 行）→ 标准化行列表。"""
    rows = []
    replay = obj.get("replayChatItemAction") or {}
    try:
        offset = int(float(replay.get("videoOffsetTimeMsec")))
    except Exception:
        offset = None
    for action in replay.get("actions") or []:
        add = action.get("addChatItemAction") if isinstance(action, dict) else None
        if not isinstance(add, dict):
            continue
        item = add.get("item") or {}
        if not isinstance(item, dict) or not item:
            continue
        renderer, payload = next(iter(item.items()))
        kind = KIND.get(renderer, "other")
        counts[kind] += 1
        if not isinstance(payload, dict):
            continue
        text = runs_text(payload.get("message"))
        author = (payload.get("authorName") or {}).get("simpleText") or ""
        amount = ""
        if isinstance(payload.get("purchaseAmountText"), dict):
            amount = payload["purchaseAmountText"].get("simpleText") or ""
        if not text and kind == "gift":
            text = "gift"
        rows.append({
            "t_ms": offset,
            "t": hhmmss(offset),
            "author": author,
            "text": text,
            "kind": kind,
            "amount": amount,
        })
    return rows


def _json_start_ms(obj):
    """从字幕式 JSON 条目取起点毫秒：start_time/startMs/start_ms（毫秒）或 start_sec 等（秒）。"""
    for key in ("start_time", "startMs", "start_ms", "t_ms"):
        if key in obj and not isinstance(obj[key], bool):
            v = obj[key]
            if isinstance(v, (int, float)) and v >= 0:
                return int(v)
            if isinstance(v, str):
                s = v.strip().replace("：", ":").replace("，", ",").replace("。", ".")
                if re.fullmatch(r"\d+(?:\.\d+)?", s):
                    return max(0, int(float(s)))
                m = re.match(r"^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$", s)
                if m:
                    h, mi, se = int(m.group(1) or 0), int(m.group(2)), int(m.group(3))
                    ms = int((m.group(4) or "").ljust(3, "0")[:3]) if m.group(4) else 0
                    return ((h * 60 + mi) * 60 + se) * 1000 + ms
    for key in ("start_sec", "startSec"):
        v = obj.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0:
            return int(round(float(v) * 1000))
    return None


def _cue_text(obj):
    """字幕/翻译产物条目取显示文本：优先译文，其次 text，最后原文。"""
    for key in ("translated_subtitle", "translated", "translation", "text",
                "original_subtitle", "source", "content", "original"):
        v = obj.get(key)
        if isinstance(v, str) and v.strip():
            return v
    return ""


def _rows_from_obj(obj, counts):
    """整份 JSON 文档里的一个对象/条目 → 标准化行列表。"""
    if isinstance(obj, list):
        out = []
        for it in obj:
            out.extend(_rows_from_obj(it, counts))
        return out
    if not isinstance(obj, dict):
        return []
    if "replayChatItemAction" in obj:
        return _rows_from_live_chat(obj, counts)
    if isinstance(obj.get("cues"), list):
        return _rows_from_obj(obj["cues"], counts)
    if isinstance(obj.get("segments"), list):
        return _rows_from_obj(obj["segments"], counts)
    if "text" in obj or "t_ms" in obj:
        t_ms = obj.get("t_ms")
        if isinstance(t_ms, bool) or not isinstance(t_ms, (int, float)):
            t_ms = None
        else:
            t_ms = int(t_ms)
        kind = str(obj.get("kind") or "chat")
        counts[kind] += 1
        return [{
            "t_ms": t_ms,
            "t": obj.get("t") or hhmmss(t_ms),
            "author": str(obj.get("author") or ""),
            "text": str(obj.get("text") or ""),
            "kind": kind,
            "amount": str(obj.get("amount") or ""),
        }]
    # 字幕翻译产物：{"1": {"start_time": 73673, "original_subtitle": "...",
    #                       "translated_subtitle": "..."}, ...}
    if any(k in obj for k in ("start_time", "startMs", "start_ms", "start_sec", "startSec")):
        t_ms = _json_start_ms(obj)
        text = _cue_text(obj)
        if t_ms is None and not text:
            return []
        kind = str(obj.get("kind") or "chat")
        counts[kind] += 1
        return [{
            "t_ms": t_ms,
            "t": hhmmss(t_ms),
            "author": str(obj.get("author") or ""),
            "text": text,
            "kind": kind,
            "amount": str(obj.get("amount") or ""),
        }]
    return []


def parse_rows(src):
    """读 .live_chat.json / *.normalized.jsonl / 翻译产物 *.live_chat.zh.json → 标准化行列表。

    支持：YouTube 原始 replay 行、已标准化 JSONL（每行含 t_ms/text）、以及
    整份 JSON 文档（dict 序号→字幕条目、cues/segments 列表等，可跨多行格式化）。
    翻译产物优先取 translated_subtitle 作为上屏文本，缺失时回退原文。
    返回按 t_ms 升序排好的行列表（t_ms 缺失的排最后）。
    """
    rows = []
    counts = Counter()
    with open(src, "r", encoding="utf-8", errors="replace") as f:
        raw_text = f.read()
    stripped = raw_text.lstrip("\ufeff").strip()
    # 先按整份 JSON 尝试：翻译产物/格式化 JSON 是多行单文档，逐行 json.loads 读不到。
    if stripped[:1] in ("{", "["):
        try:
            doc = json.loads(stripped)
        except Exception:
            doc = None
        if doc is not None:
            if isinstance(doc, dict) and not any(
                k in doc for k in ("replayChatItemAction", "text", "t_ms", "cues", "segments",
                                   "start_time", "startMs", "start_ms", "start_sec", "startSec")
            ):
                # 顶层是 {"1": {...}, "2": {...}} 的序号字典：按数字顺序遍历值
                def _k(k):
                    try:
                        return (0, int(k))
                    except (TypeError, ValueError):
                        return (1, str(k))
                for key in sorted(doc.keys(), key=_k):
                    rows.extend(_rows_from_obj(doc[key], counts))
            else:
                rows.extend(_rows_from_obj(doc, counts))
            if rows:
                rows.sort(key=lambda r: (r["t_ms"] is None, r["t_ms"] or 0))
                return rows
    # 退回逐行 JSONL / NDJSON
    for raw in raw_text.splitlines():
        raw = raw.strip()
        if not raw:
            continue
        try:
            obj = json.loads(raw)
        except Exception:
            continue
        rows.extend(_rows_from_obj(obj, counts))
    rows.sort(key=lambda r: (r["t_ms"] is None, r["t_ms"] or 0))
    return rows


def main(src, dst):
    rows = parse_rows(src)
    with open(dst, "w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
    counts = Counter(r.get("kind", "other") for r in rows)
    print("items:", len(rows), "counts:", dict(counts))
    print("first 5:")
    for r in rows[:5]:
        print(r)
    print("last 3:")
    for r in rows[-3:]:
        print(r)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
