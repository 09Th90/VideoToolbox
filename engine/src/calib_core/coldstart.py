# -*- coding: utf-8 -*-
# @version 4.26.0
"""全新作品冷启动：片源侦察（coldstart）与术语卡入库（terms-ingest）

定位：字幕库从未出现过的作品（新游首曝、陌生 IP reaction），不靠人工逐条猜，
先用**纯本地三层信号**给出「这是不是一部新作品」的量化判断，再由 AI 只对 OOV
词做一次带证据的种子侦察，最后把卡片写进学习库候选，走既有状态机转正。

三层信号（全部只读，不改字幕）：
  1. 词表覆盖率：参考行专名 token 是否命中知识库（ENTITIES.en/aliases + 英文字段表）；
  2. 多译漂移：不同 token 落到同一个中文 2-4gram（Grom Blue / Gran Blue → 碧蓝），
     是机翻瞎译的最强信号；
  3. 形态异常：中文行残留拉丁词（该译未译 / 拼音串）。

输出 newgame_score 0-100 与三档动作：
  auto    >= 60  建议直接进 AI 种子侦察
  ai      >= 30  建议侦察（可先看表）
  ignore  <  30  普通口语片，不入库

terms-ingest 只写候选（origin=coldstart），单文件 count=1 一律 candidate；
第二部同作品片源或 --force 才 confirmed，与 learn 的状态机同规，可回滚。
"""
import json
import os
import re

from .learn import (LEARNED_KB_DEFAULT, _canonical_collision, _learn_canonicals,
                    _learn_update_status, _load_learned_kb, _save_learned_kb)
from .state import TABLES
from .text import _decode_any

CJK = re.compile(r"[\u4e00-\u9fff]")
KANA = re.compile(r"[\u30a0-\u30ffー]{3,}")
HANGUL = re.compile(r"[\uac00-\ud7af]{2,}")
LATIN_WORD = re.compile(r"[A-Za-z][A-Za-z'’\-]*")
# 专名候选：连续首字母大写的词，允许中间夹 of/the/and/nor/in/to/de 等虚词
PROPER = re.compile(
    r"\b[A-Z][A-Za-z0-9'’\-]{1,}"
    r"(?:\s+(?:[A-Z][A-Za-z0-9'’\-]{1,}|of|the|and|nor|in|to|de|vs)){0,4}\b")
# 断词残形：首段 2-3 字母大写 + 1-2 段小写碎片（By th os / Ex ust ie / Ag nes）
SPLIT_NAME = re.compile(
    r"\b([A-Z][a-zA-Z]{1,2})\s+([a-z]{2,4})(?:\s+([a-z]{2,4}))?\b")

STOP = {
    "the", "a", "an", "and", "but", "or", "so", "if", "of", "to", "in", "on",
    "for", "with", "at", "by", "from", "as", "is", "are", "was", "were", "be",
    "been", "being", "it", "its", "this", "that", "these", "those", "i", "i'm",
    "i've", "i'll", "you", "you're", "we", "we're", "they", "they're", "he",
    "she", "his", "her", "my", "me", "our", "your", "not", "no", "yes", "oh",
    "okay", "ok", "yeah", "like", "just", "really", "very", "what", "when",
    "where", "who", "how", "why", "all", "some", "any", "one", "two", "three",
    "four", "five", "here", "there", "then", "than", "now", "also", "about",
    "into", "over", "up", "out", "off", "get", "got", "have", "has", "had",
    "do", "does", "did", "can", "could", "would", "should", "will", "gonna",
    "want", "wanna", "know", "think", "look", "looks", "see", "say", "said",
    "hold", "wow", "whoa", "damn", "guy", "guys", "man", "god", "yeah", "yep",
    "hey", "hi", "hello", "thanks", "thank", "please", "sorry", "right", "well",
    "amazing", "awesome", "cool", "sick", "crazy", "insane", "literally",
    "basically", "anyway", "whatever", "whose", "december", "january",
}

# 通用游戏缩写：不算专名，避免虚增 OOV
GENERIC = {"mmo", "rpg", "fps", "dlc", "npc", "pvp", "pve", "ui", "cg", "pv",
           "ip", "ai", "gpu", "pc", "ps5", "xbox", "tv", "ok"}

# 断词残形过滤：这些小写碎片是常用词，拼接结果不是专名
COMMON_EN = {
    "my", "gosh", "god", "they", "just", "as", "well", "in", "it", "is", "are",
    "was", "be", "to", "of", "and", "or", "the", "a", "an", "that", "this",
    "these", "those", "i", "you", "we", "he", "she", "his", "her", "our",
    "your", "not", "no", "so", "if", "but", "for", "with", "at", "by", "from",
    "on", "up", "out", "off", "over", "into", "than", "then", "there", "here",
    "what", "when", "where", "who", "how", "why", "all", "some", "any", "one",
    "two", "like", "love", "know", "think", "look", "see", "say", "said",
    "get", "got", "have", "has", "had", "do", "does", "did", "can", "could",
    "would", "should", "will", "want", "gonna", "yeah", "oh", "wow", "damn",
    "guys", "man", "very", "really", "also", "about", "more", "most", "much",
    "many", "good", "great", "cool", "sick", "wait", "let", "make", "made",
    "going", "gonna", "come", "came", "back", "down", "now", "new", "old",
}

# 中文口水词：不做专名落点
ZH_STOP = {
    "我们", "你们", "他们", "她们", "这个", "那个", "这些", "那些", "就是",
    "什么", "真的", "可以", "因为", "所以", "但是", "不是", "一个", "现在",
    "感觉", "时候", "这样", "那样", "知道", "觉得", "喜欢", "游戏", "有点",
    "非常", "已经", "还是", "然后", "如果", "应该", "可能", "看到", "这里",
    "那里", "东西", "地方", "一样", "这种", "那种", "而且", "不过", "其实",
}

# 中文行里允许保留的拉丁词（官方英文名/缩写），不算「该译未译」
LATIN_OK = {"mmo", "pgr", "fma", "ffxiv", "ff14", "relink", "gacha", "pv", "cg",
            "ui", "boss", "dps", "tank", "healer", "support", "mvp", "ip", "ai"}


def _cues(path):
    """读片源 -> [(num, zh, ref)]；版式判定复用 srt._cue_zh_ref。"""
    from .srt import _cue_zh_ref
    raw = open(path, "rb").read()
    lines = _decode_any(raw).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out, i, n = [], 0, len(lines)
    while i < n:
        s = lines[i].strip()
        if s.isdigit() and (i == 0 or lines[i - 1].strip() == ""):
            j = i + 1
            if j < n and "-->" in lines[j]:
                kk = j + 1
                while kk < n and lines[kk].strip() != "":
                    kk += 1
                texts = lines[j + 1:kk]
                if texts:
                    zi, ri = _cue_zh_ref(texts)
                    out.append((int(s),
                                "\n".join(texts[x] for x in zi),
                                "\n".join(texts[x] for x in ri)))
                i = kk
                continue
        i += 1
    return out


def _kb_latin(extra_terms=None):
    """知识库拉丁词面：实体英文名/别名 + 英文字段表的目标值（+ 已确认的自学词）。"""
    from .data.entities import ENTITIES
    kb = set()
    for e in ENTITIES:
        for field in (e.en,):
            if not field:
                continue
            for part in re.split(r"\s*/\s*", field):
                part = part.strip()
                if part and LATIN_WORD.search(part):
                    kb.add(part.lower())
        for a in (e.aliases or ()):
            if LATIN_WORD.search(a):
                kb.add(a.lower())
    for name in ("EN_LINE_TERM_FIXES", "EN_ASR_SPLIT_FIXES"):
        for k, v in (TABLES.get(name) or {}).items():
            for part in (k, v):
                part = (part or "").strip()
                if part and LATIN_WORD.search(part):
                    kb.add(part.lower())
    for t in (extra_terms or ()):
        t = (t or "").strip()
        if t and LATIN_WORD.search(t):
            kb.add(t.lower())
    return kb


def _split_names(ref):
    """ASR 断词残形：By th os Blast / Ex ust ie / Ag nes → Bythos/Exustie/Agnes。

    只做提示，不进 token 统计（还原形态无法保证，交 AI 用上下文核）。
    """
    out = []
    for m in SPLIT_NAME.finditer(ref or ""):
        parts = [p for p in m.groups() if p]
        if not parts or len(parts) < 2:
            continue
        joined = "".join(parts)
        if len(joined) < 5 or len(joined) > 12:
            continue
        if joined.lower() in STOP or joined.lower() in GENERIC:
            continue
        if any(p.lower() in COMMON_EN for p in parts[1:]):
            continue
        out.append((joined, " ".join(parts)))
    return out


def _tokens(ref):
    """从参考行抽专名 token（拉丁专名 / 片假名 / 韩文）。"""
    toks = []
    for m in PROPER.finditer(ref or ""):
        t = re.sub(r"\s+", " ", m.group(0)).strip()
        words = t.split(" ")
        while words and words[0].lower() in STOP:
            words.pop(0)
        while words and words[-1].lower() in STOP:
            words.pop()
        if not words:
            continue
        t = " ".join(words)
        if len(t) < 3:
            continue
        if t.lower() in GENERIC:
            continue
        if len(words) == 1 and t.islower():
            continue
        before = (ref or "")[:m.start()]
        mid = bool(before.strip()) and before.rstrip()[-1:] not in ".!?"
        toks.append((t, mid))
    toks += [(k, True) for k in KANA.findall(ref or "")]
    toks += [(k, True) for k in HANGUL.findall(ref or "")]
    return toks


def _zh_grams(text, lo=2, hi=4):
    """中文 2-4gram（去标点），用于找同一专名的中文落点。"""
    s = re.sub(r"[^\u4e00-\u9fff]", "", text or "")
    out = []
    for n in range(lo, hi + 1):
        for i in range(0, max(0, len(s) - n + 1)):
            out.append(s[i:i + n])
    return out


def _covered(token, kb, kb_words=None):
    t = token.lower()
    if t in kb or (kb_words and t in kb_words):
        return True
    words = t.split(" ")
    for i in range(len(words)):
        for j in range(i + 2, min(len(words), i + 4) + 1):
            if " ".join(words[i:j]) in kb:
                return True
    return False


def _zh_covered(zhs, canon):
    """中文侧是否已出现任一既有官名（2-6gram 查表）：已知作品的强信号。"""
    for zh in zhs:
        s = re.sub(r"[^\u4e00-\u9fff]", "", zh or "")
        for n in range(2, 7):
            for i in range(0, len(s) - n + 1):
                if s[i:i + n] in canon:
                    return True
    return False


def scan(src, mode="bi", min_count=1, top=40, kb_path=None):
    """核心侦察：返回 {src, cues, tokens[], score, action, ...}。"""
    cues = _cues(src)
    _extra = []
    if kb_path:
        # 已确认的自学词也算「库里有」：第二部同作品片源入库后，覆盖率应随之上升
        for _c in (_load_learned_kb(kb_path).get("candidates") or {}).values():
            if _c.get("status") == "confirmed":
                _extra += [_c.get("wrong"), _c.get("right")]
    kb = _kb_latin(_extra)
    kb_words = {w for e in kb for w in re.findall(r"[a-z][a-z'’\-]{1,}", e)}
    canon = _learn_canonicals()
    stat = {}
    for num, zh, ref in cues:
        for tok, mid in _tokens(ref):
            if " " not in tok and not mid:
                continue          # 句首单词（Let/Which/Anyway）不是专名证据
            d = stat.setdefault(tok, {"count": 0, "cues": [], "zh": [], "mid": False})
            d["count"] += 1
            d["mid"] = d["mid"] or mid
            if num not in d["cues"]:
                d["cues"].append(num)
            d["zh"].append(zh)

    splits = {}
    for num, zh, ref in cues:
        for joined, raw in _split_names(ref):
            d = splits.setdefault(joined, {"count": 0, "cues": [], "raw": raw})
            d["count"] += 1
            if num not in d["cues"]:
                d["cues"].append(num)

    # 全局中文 gram 文档频率（cue 级）：用来区分「稀有落点」与「口水词」
    df = {}
    for _, zh, _ in cues:
        for g in set(_zh_grams(zh)):
            df[g] = df.get(g, 0) + 1

    # 每个 token 的稀有中文落点（df<=3、长度>=3、非口水词）
    for tok, d in stat.items():
        grams = {}
        for zh in d["zh"]:
            for g in set(_zh_grams(zh)):
                grams[g] = grams.get(g, 0) + 1
        rare = {g for g in grams if len(g) >= 3 and df.get(g, 0) <= 3
                and g not in ZH_STOP}
        d["rare_grams"] = rare
        d["sig"] = max(rare, key=len) if rare else ""
        d["variants"] = sorted(rare, key=lambda g: (-len(g), g))[:3]
        d["kb"] = "covered" if (_covered(tok, kb, kb_words)
                                or _zh_covered(d["zh"], canon)) else "oov"

    # 多译漂移：不同 token 共享同一个稀有中文落点（互不为子串；落点>=4字防噪）
    drift, shared_map = {}, {}
    toks_all = list(stat)
    for i in range(len(toks_all)):
        a = toks_all[i]
        for b in toks_all[i + 1:]:
            if a.lower() in b.lower() or b.lower() in a.lower():
                continue
            shared = {g for g in (stat[a]["rare_grams"] & stat[b]["rare_grams"])
                      if len(g) >= 4}
            if shared:
                drift.setdefault(a, []).append(b)
                drift.setdefault(b, []).append(a)
                shared_map.setdefault(a, set()).update(shared)
                shared_map.setdefault(b, set()).update(shared)
    # zh_variants 只展示「与他词共享的落点」：单 token 乱猜的三字窗没有信息量
    for tok, d in stat.items():
        d["variants"] = sorted(shared_map.get(tok, ()), key=lambda g: (-len(g), g))[:3]

    # 形态异常：中文行残留拉丁词（排除官方英文名/缩写）
    bad_zh = 0
    for _, zh, _ in cues:
        for w in LATIN_WORD.findall(zh or ""):
            if w.lower() not in LATIN_OK:
                bad_zh += 1
                break

    toks = [{"token": t, **v} for t, v in stat.items() if v["count"] >= min_count]
    _known = {t["token"] for t in toks}
    for joined, d in splits.items():
        if joined in _known:
            continue
        toks.append({"token": joined, "count": d["count"], "cues": d["cues"],
                     "zh": [], "sig": "", "variants": [], "kb": "oov",
                     "hint": "断词残形(ASR)"})
    toks.sort(key=lambda x: (x["kb"] == "covered", -x["count"], x["token"]))
    oov = [t for t in toks if t["kb"] == "oov"]
    covered = [t for t in toks if t["kb"] == "covered"]
    cov = (len(covered) / len(toks)) if toks else 1.0

    score = 0
    if len(toks) >= 8:
        if cov < 0.35:
            score += 45
        elif cov < 0.55:
            score += 32
        elif cov < 0.75:
            score += 18
    if len(oov) >= 12:
        score += 25
    elif len(oov) >= 6:
        score += 18
    elif len(oov) >= 3:
        score += 10
    if len(drift) >= 2:
        score += 15
    elif drift:
        score += 8
    if len(splits) >= 6:
        score += 10
    elif len(splits) >= 3:
        score += 5
    ratio = bad_zh / max(1, len(cues))
    if ratio >= 0.20:
        score += 15
    elif ratio >= 0.08:
        score += 8
    score = min(100, score)
    action = "auto" if score >= 60 else ("ai" if score >= 30 else "ignore")

    for t in toks[:top]:
        if "hint" not in t:
            t["hint"] = _hint(t)

    return {"src": src, "mode": mode, "cues": len(cues), "tokens_total": len(toks),
            "coverage": round(cov, 3), "oov": len(oov), "drift": len(drift),
            "zh_latin": bad_zh, "newgame_score": score, "action": action,
            "rows": toks, "drift_pairs": {k: v for k, v in list(drift.items())[:20]},
            "split_hits": [{"token": k, **v} for k, v in
                           sorted(splits.items(), key=lambda kv: -kv[1]["count"])[:20]]}


def _hint(t):
    tok = t["token"]
    if tok.isupper() and 2 <= len(tok) <= 6:
        return "缩写"
    if KANA.search(tok):
        return "片假名"
    if HANGUL.search(tok):
        return "韩文"
    if t.get("sig") and re.search(r"《", tok):
        return "作品名"
    if " " in tok:
        return "疑似作品名/组织"
    if t["kb"] == "oov" and t.get("sig"):
        return "疑似人名/专名"
    return "待定"


def _write_tsv(rows, path):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("token\tcount\tcues\tzh_variants\tkb_status\thint\n")
        for t in rows:
            f.write("{}\t{}\t{}\t{}\t{}\t{}\n".format(
                t["token"], t["count"], ",".join(str(c) for c in t["cues"][:8]),
                "/".join(t.get("variants") or []), t["kb"], t.get("hint", "")))


def _cmd_coldstart(src, mode="bi", top=40, out=None, json_out=None,
                   min_count=1, kb_path=None):
    """coldstart 子命令：只读侦察，不改字幕。"""
    res = scan(src, mode=mode, min_count=min_count, top=top, kb_path=kb_path)
    print("片源: {}（{} cue）".format(res["src"], res["cues"]))
    print("专名 token: {}（已覆盖 {} / 未覆盖 {}，覆盖率 {:.0%}）".format(
        res["tokens_total"], res["tokens_total"] - res["oov"], res["oov"], res["coverage"]))
    print("多译漂移 token: {}；中文行拉丁残留: {} 行".format(res["drift"], res["zh_latin"]))
    print("newgame_score: {} → 动作: {}".format(res["newgame_score"], res["action"]))
    if res["action"] == "auto":
        print("  建议：直接进 AI 种子侦察（calib_ai_agent 步骤 1c）")
    elif res["action"] == "ai":
        print("  建议：先看下表，再跑种子侦察")
    else:
        print("  建议：普通口语片，不入库")
    if res["drift_pairs"]:
        print("漂移示例:", "; ".join("{} ≈ {}".format(k, "/".join(v[:2]))
                                    for k, v in list(res["drift_pairs"].items())[:5]))
    if res["split_hits"]:
        print("断词残形（ASR 把专名切碎）: " + ", ".join(
            "{}←{}".format(s["token"], s["raw"]) for s in res["split_hits"][:8]))
    rows = res["rows"][:top]
    if rows:
        print("\ntoken\tcount\tkb\tzh_variants\thint")
        for t in rows:
            print("{}\t{}\t{}\t{}\t{}".format(
                t["token"], t["count"], t["kb"],
                "/".join(t.get("variants") or []), t.get("hint", "")))
    if out:
        _write_tsv(rows, out)
        print("\n已写入对照表:", out)
    if json_out:
        payload = {k: v for k, v in res.items() if k not in ("rows", "drift_pairs")}
        payload["rows"] = [{k: v for k, v in t.items() if k != "rare_grams"}
                           for t in rows]
        with open(json_out, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
        print("已写入 JSON:", json_out)
    return 0


# =============================================================
# terms-ingest：AI 术语卡 -> 学习库候选
# =============================================================
def _load_cards(path):
    obj = json.loads(_decode_any(open(path, "rb").read()))
    if isinstance(obj, list):
        return {"terms": obj}
    if isinstance(obj, dict) and isinstance(obj.get("terms"), list):
        return obj
    raise SystemExit("术语卡格式错误：需 {terms:[{src,zh,...}]} 或数组")


def ingest(cards_path, kb_path=LEARNED_KB_DEFAULT, mode="bi", slug=None,
           force=False, dry_run=False):
    """把术语卡写入学习库候选；返回 (added, updated, confirmed, conflicted)。"""
    import datetime
    card = _load_cards(cards_path)
    slug = slug or card.get("slug") or "coldstart"
    title = card.get("title") or slug
    today = datetime.date.today().isoformat()
    kb = _load_learned_kb(kb_path)
    cands = kb.setdefault("candidates", {})
    canon = _learn_canonicals()
    added = updated = confirmed = conflicted = 0

    for term in card["terms"]:
        src = (term.get("src") or "").strip()
        zh = (term.get("zh") or "").strip()
        if not src or not zh:
            continue
        key = "{}|{}".format(mode, src)
        c = cands.get(key)
        if c is None:
            c = {"wrong": src, "right": zh, "mode": mode,
                 "count": 0, "uncorrected": 0, "status": "candidate",
                 "cues": [], "samples": [], "ref_tokens": {},
                 "unc_ref_tokens": {}, "first": today, "last": today,
                 "alts": {}, "files": {}, "unc_files": {}}
            cands[key] = c
            added += 1
        else:
            updated += 1
        c.setdefault("evidence", [])
        for u in [term.get("source_url")] + list(term.get("evidence") or []):
            if u and u not in c["evidence"]:
                c["evidence"].append(u)
        c["origin"] = "coldstart"
        c["category"] = term.get("category") or c.get("category") or ""
        c["confidence"] = term.get("confidence") or c.get("confidence") or ""
        c["title"] = title
        c.setdefault("files", {})
        fe = c["files"].get(slug)
        if fe is None:
            fe = c["files"][slug] = {"n": 0, "alt": 0, "first": today, "last": today}
            c["count"] = len(c["files"])   # 文件数即 count（同 learn 语义）
        fe["last"] = today
        if c["right"] != zh:
            c["alts"][zh] = c["alts"].get(zh, 0) + 1
            c["conflict"] = True
            c["conflict_reason"] = "same-src-different-target"
            conflicted += 1
        hit = None if zh in canon else _canonical_collision(zh, canon)
        if hit:
            c["conflict"] = True
            c["conflict_reason"] = "target-collides-canonical:" + hit
            conflicted += 1
        _learn_update_status(c, canon, force=force)
        if c["status"] == "confirmed":
            confirmed += 1

    if not dry_run:
        _save_learned_kb(kb, kb_path)
    return added, updated, confirmed, conflicted, kb


def _cmd_terms_ingest(cards_path, kb_path=LEARNED_KB_DEFAULT, mode="bi",
                      slug=None, force=False, dry_run=False, snippet_out=None):
    """terms-ingest 子命令：读术语卡 -> 候选 -> 打印/落 BILINGUAL_TERMS 片段。"""
    added, updated, confirmed, conflicted, kb = ingest(
        cards_path, kb_path=kb_path, mode=mode, slug=slug,
        force=force, dry_run=dry_run)
    print("术语卡: {}（mode={}）".format(cards_path, mode))
    print("新增 {} 条 / 更新 {} 条 / 已确认 {} 条 / 冲突 {} 条".format(
        added, updated, confirmed, conflicted))
    if dry_run:
        print("（--dry-run：未写入学习库）")
        return 0
    print("学习库:", kb_path)
    if snippet_out:
        lines = []
        for key, c in sorted(kb["candidates"].items()):
            if c.get("origin") == "coldstart" and c.get("status") == "confirmed":
                lines.append('    "{}": "{}",  # {}'.format(
                    c["wrong"], c["right"], c.get("title") or ""))
        with open(snippet_out, "w", encoding="utf-8", newline="\n") as f:
            f.write("# 由 terms-ingest 生成：confirmed 冷启动术语（拷入 BILINGUAL_TERMS）\n")
            f.write("\n".join(lines) + ("\n" if lines else ""))
        print("BILINGUAL_TERMS 片段:", snippet_out, "（{} 条）".format(len(lines)))
    return 0

