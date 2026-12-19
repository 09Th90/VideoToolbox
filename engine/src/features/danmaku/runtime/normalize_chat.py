# -*- coding: utf-8 -*-
# @version 4.26.0

"""把 YouTube live_chat JSONL 拍平成统一弹幕条目。

输入：yt-dlp --write-subs --sub-langs live_chat 产出的 .live_chat.json
输出：每行一个 {t_ms, t, author, text, kind, amount} 的 JSONL
"""
import json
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


def parse_rows(src):
    """读 .live_chat.json（原始 replay 行）或 *.normalized.jsonl（已标准化行）→ 标准化行列表。

    两种输入都按行 JSON 解析；已标准化行（含 t_ms / text）原样收编，混合文件也可读。
    返回按 t_ms 升序排好的行列表（t_ms 缺失的排最后）。
    """
    rows = []
    counts = Counter()
    with open(src, "r", encoding="utf-8", errors="replace") as f:
        for raw in f:
            raw = raw.strip()
            if not raw:
                continue
            try:
                obj = json.loads(raw)
            except Exception:
                continue
            if not isinstance(obj, dict):
                continue
            if "replayChatItemAction" in obj:
                rows.extend(_rows_from_live_chat(obj, counts))
            elif "text" in obj or "t_ms" in obj:
                t_ms = obj.get("t_ms")
                if isinstance(t_ms, bool) or not isinstance(t_ms, (int, float)):
                    t_ms = None
                else:
                    t_ms = int(t_ms)
                kind = str(obj.get("kind") or "chat")
                counts[kind] += 1
                rows.append({
                    "t_ms": t_ms,
                    "t": obj.get("t") or hhmmss(t_ms),
                    "author": str(obj.get("author") or ""),
                    "text": str(obj.get("text") or ""),
                    "kind": kind,
                    "amount": str(obj.get("amount") or ""),
                })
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
