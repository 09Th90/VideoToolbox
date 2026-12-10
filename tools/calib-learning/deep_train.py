#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# @version 4.22.5

"""灵感叶子字幕语料 → 学习库深度训练。

目标
----
1. 用 B 站 UP「灵感叶子」（mid 240079）的鸣潮熟肉/AI 字幕做语料，挖掘
   「ASR 错形 → 官方名」的高置信修正，写入 subtitle_learned_kb.json。
2. 对存量 confirmed 条目做语料复核：把「整句改写 / 常用词裸键 / 人工字幕
   也在用」的高风险规则隔离为 rejected（保留全部证据，可一键回滚）。
3. 所有入库条目必须同时过：官方名锚定、多文件证据、AI 轨占比、常用词
   zipf 门槛、canonical 撞名审查、DENY/BLOCKLIST 审查、上下文人工复核。

用法
----
    python tools/calib-learning/deep_train.py --dry-run
    python tools/calib-learning/deep_train.py --apply --report
    python tools/calib-learning/deep_train.py --verify
    python tools/calib-learning/deep_train.py --restore

依赖：pypinyin、wordfreq（分析环境 .tools/qt-venv 已安装）；运行时只读
标准库 + calib_core。VT_PYTHON_ROOT 可指向 Python 引擎根目录
（默认 ../视频工具箱）。
"""
from __future__ import annotations

import argparse
import collections
import csv
import datetime
import io
import json
import os
import re
import shutil
import sys
import zipfile
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
VT_ROOT = Path(os.environ.get("VT_PYTHON_ROOT", str(PROJECT_ROOT.parent / "视频工具箱")))
sys.path.insert(0, str(VT_ROOT / "src"))

from calib_core.data.entities import ENTITIES  # noqa: E402
from calib_core.learn import (  # noqa: E402
    KB_INJECT_BLOCKLIST,
    LEARN_AUTOCONFIRM_DENY,
    _canonical_collision,
    _learn_extended,
    _learned_terms_for_mode,
    _load_learned_kb,
    _save_learned_kb,
)

try:
    from pypinyin import Style, lazy_pinyin
except Exception:  # pragma: no cover - 运行时不需要
    lazy_pinyin = None
    Style = None
try:
    from wordfreq import zipf_frequency
except Exception:  # pragma: no cover
    def zipf_frequency(_w, _lang="zh"):
        return 0.0

TRAIN_ID = "corpus-deep-train:20261203"
TODAY = "2026-12-03"
DEFAULT_CORPUS = Path(r"D:\Agent Work\日常编程\灵感叶子_全站字幕.zip")
DEFAULT_KB = PROJECT_ROOT / "subtitle_learned_kb.json"
DEFAULT_REPORT_DIR = PROJECT_ROOT / "docs" / "round16"
BACKUP = PROJECT_ROOT / f"subtitle_learned_kb.before-deep-train.{TODAY}.json"

# 仅用于把「词形级」和「整句级」分开；与 learn._learn_is_term_like 同口径。
PUNCT = re.compile(r"[\s。，、！？；：…—\-·,.!?;:'\"()（）\[\]【】《》「」『』]")
FUNC = set("你我他她它你们的是在了有会能要把被让给对从到和与而但就都也很太更最不没着过吗呢吧啊说这那什么怎样")

# ---------------------------------------------------------------------------
# 人工裁决表：只列最终决定；统计与门槛由脚本重算，避免手抄数字。
# tier A = 全部门槛通过；tier B = 官方实体锚定 + 多文件证据，放宽「官方形
# 语料频次/占比」两项（新术语在语料里官方形可能反而少）。
# ---------------------------------------------------------------------------
CANDIDATES = [
    ("艾米斯", "爱弥斯", "A", "角色名；19 次全部在 AI 轨，12 个文件"),
    ("艾米丝", "爱弥斯", "A", "角色名；16 次全部在 AI 轨，8 个文件"),
    ("爱米斯", "爱弥斯", "A", "角色名；3 次全部在 AI 轨，3 个文件"),
    ("爱米丝", "爱弥斯", "B", "角色名；2 次/2 个文件，上下文均为爱弥斯"),
    ("丽娜西塔", "黎那汐塔", "B", "地名；2 次/2 个文件，上下文均为黎那汐塔"),
    ("弗洛罗", "弗洛洛", "A", "角色名；18 次全部在 AI 轨，3 个文件"),
    ("阳阳", "秧秧", "A", "角色名；6 次全部在 AI 轨，4 个文件"),
    ("拉海罗", "拉海洛", "A", "地名；5 次全部在 AI 轨，5 个文件"),
    ("离纳西塔", "黎那汐塔", "A", "地名；3 次全部在 AI 轨，2 个文件"),
    ("碎主", "岁主", "A", "设定名；11 次全部在 AI 轨，3 个文件"),
    ("达尼亚", "达妮娅", "B", "角色名；16 次全部在 AI 轨，4 个文件；zipf 3.27 略超 A 线"),
    ("杨杨", "秧秧", "B", "角色名；21 次全部在 AI 轨，6 个文件；zipf 3.29 略超 A 线"),
    ("卢西尔", "露希尔", "B", "角色名；4 次全部在 AI 轨，3 个文件；官方形语料占比低"),
    ("守安人", "守岸人", "B", "角色名；2 次/2 个文件，上下文明确"),
    ("碎门", "隧门", "B", "设定名；16 次/16 个文件，官方形在语料里仅 38 次/4 文件"),
    ("残相", "残象", "B", "设定名；2 次/2 个文件，上下文明确"),
]

# 复核后明确不入库：人工中文轨也在用，属于合法异译而非 ASR 错形。
REVIEWED_OUT = [
    ("卡提西亚", "卡提希娅", "人工 zh 轨出现 2 次、AI 轨 1 次；实体表已在 wuwa-ko 模式收 卡提西亚，bi 模式不强行统一"),
    ("梦舟", "梦州", "4 次中 seq 88 是「梦舟」字面义（dream boat），3 次才明确指梦州；全局替换会误伤"),
    ("孟州", "梦州", "河南真实地名，语料 10 次中 1 次在人工轨；全局替换会误伤现实地名"),
    ("孟周", "梦州", "地名义 3 次成立，但静态 bi 术语表已有 孟周→孟舟（人名 Meng Zhou，#1951/3205），全局替换会把人物名改成地名"),
    ("手按人", "守岸人", "仅 1 个文件 2 次，未过「≥2 文件」门槛"),
    ("名士", "鸣式", "常用词（zipf 3.07），历史/人物语境会误伤"),
    ("今夕", "今汐", "仅 1 次，且「今夕是何年」是常见诗句，无法区分角色名"),
    ("丽丽", "莉莉", "仅 1 个文件（64 次），「丽丽」是常见昵称"),
    ("心之极欲", "心之集域", "仅 1 个文件 6 次，未过「≥2 文件」门槛"),
    ("新月湖", "心月狐", "仅 1 个文件 6 次，且「新月湖」可作真实地名"),
    ("格木", "格姆", "仅 1 个文件 5 次，未过「≥2 文件」门槛"),
    ("清霄", "清宵", "2 个文件各 1 次；「清霄真人」是道教称谓，语义冲突"),
    ("青霄", "清宵", "2 个文件各 1 次；与「申鹤」同现，疑似另一作品角色"),
    ("非血", "绯雪", "误报：原文是「并非血缘关系」"),
    ("歉小", "千咲", "误报：原文是「抱歉小朋友/小姑娘」"),
    ("领养", "凌阳", "误报：原文是「领养鹦鹉/领养家庭」"),
    ("母与", "木禺", "误报：原文是「字母与钢笔」"),
    ("飞雪", "绯雪", "3 次中 seq 323 是「飞雪滑翔板」字面义，仅 2 次指「飞雪小姐」；二义，不收"),
    ("玉者", "御者", "4 次中「玉者城中」像地名，其余 3 次才像御者；二义，不收"),
]

# 存量库隔离：人工复核过的「即使 zipf/编辑距没拦住，也必须隔离」清单。
MANUAL_HIGH_RISK = {
    # 常用词 / 现实专名 / 作品名
    "守望者", "仲裁者", "仲裁员", "漫游者", "幻界", "蜂群", "休斯", "由纪",
    "芒果", "木偶", "同步者", "车间", "福克斯", "Nvidia", "阿拉斯加",
    "战争部", "卡米尔", "神灵", "AK", "心照不宣", "哨兵部", "哨兵谐振器",
    "哨兵希恩", "阿内斯", "Rena",
    # 短语/句子级改写
    "证明如何", "制造新", "主角类型", "作为借口", "使强硬", "使用仲裁者",
    "末日已经来", "直至解职", "试图成为像", "至尊青煞可召唤无数",
    "舒欣看起来像一个", "舒欣看起来像一", "模拟器连接", "山房控股",
    "百丽宫青沙", "清沙典范", "天鹅典范", "力量蔓延", "荷鲁斯说你好",
    "真正的幸福少女", "从阴影中发起攻击", "警官蜂拥而至", "枯萎之波",
    "呼啸波涛", "策略不和谐", "地界法师", "游泳管理员", "天鹅芳",
    "ingjo", "珍多",
}

# 第二轮深挖：0 命中 / 跨模式 / 单次人名。判据与证据见报告 §二次审计。
SECOND_PASS_QUARANTINE = {
    # 跨模式 / 跨作品：right 不在 bi 实体表，或只属于 wuwa-ko / wuwa-ja
    "善静": "cross-mode(right=璇情,wuwa-ko)",
    "阿莎拉": "cross-mode(right=苇原,no-bi-entity)",
    "艾比艾比": "cross-mode(right=阿布阿布,no-entity)",
    "汽车傀": "cross-mode(sentence-fragment)",
    "自动傀": "cross-mode(sentence-fragment)",
    "艾克索尔": "cross-mode(right=隧者,wuwa-ja)",
    "根钦": "cross-game(right=原神)",
    # 0 语料命中、2 字、且不在 ENTITIES.variants
    "银琳": "unverified-short-key",
    "迪娜": "unverified-short-key",
    "穆耶": "unverified-short-key",
    "单芳": "unverified-short-key",
    "贤芳": "unverified-short-key",
    "蒙朱": "unverified-short-key",
    "蒙乔": "unverified-short-key",
    "蒙戈": "unverified-short-key",
    "蒙珠": "unverified-short-key",
    "青煞": "unverified-short-key",
    "瓦阿": "unverified-short-key",
    "武阿": "unverified-short-key",
    "兰贾": "unverified-short-key",
    # 仅 1 次命中，上下文是人名「苏欣好辣」
    "苏欣": "single-hit-person-name",
}


# ---------------------------------------------------------------------------
# 语料
# ---------------------------------------------------------------------------
def termlike(s: str) -> bool:
    return bool(s) and 2 <= len(s) <= 12 and not PUNCT.search(s)


def clean_text(t: str) -> str:
    t = re.sub(r"\{[^}]*\}", "", t)
    t = re.sub(r"<[^>]+>", "", t)
    return t


def parse_srt(text: str):
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    cues = []
    for block in re.split(r"\n\s*\n", text):
        lines = [l for l in block.split("\n") if l.strip() != ""]
        ti = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if ti is None:
            continue
        cues.append((lines[0].strip(), lines[ti].strip(),
                     clean_text(" / ".join(lines[ti + 1:]).strip())))
    return cues


def load_corpus(zip_path: Path):
    z = zipfile.ZipFile(zip_path)
    index = {}
    for name in z.namelist():
        if not name.endswith("_索引.csv"):
            continue
        reader = csv.DictReader(io.StringIO(z.read(name).decode("utf-8-sig")))
        for row in reader:
            try:
                seq = int(row["序号"])
            except Exception:
                continue
            index[seq] = dict(bvid=row.get("BV号", ""), title=row.get("标题", ""),
                              date=row.get("发布日期", ""), lang=row.get("字幕语言", ""),
                              url=row.get("原始链接", ""))
        break
    files = []
    for name in z.namelist():
        if not name.endswith(".srt"):
            continue
        m = re.match(r"(\d{4})_", os.path.basename(os.path.dirname(name)))
        if not m:
            continue
        seq = int(m.group(1))
        lang = os.path.basename(name).rsplit(".", 2)[-2]
        cues = parse_srt(z.read(name).decode("utf-8-sig", "ignore"))
        meta = index.get(seq, {})
        files.append(dict(seq=seq, lang=lang, folder=os.path.basename(os.path.dirname(name)),
                          name=os.path.basename(name), cues=cues,
                          text="\n".join(c[2] for c in cues),
                          date=meta.get("date", ""), bvid=meta.get("bvid", ""),
                          url=meta.get("url", "")))
    return files, index


def edit_distance(a: str, b: str) -> int:
    if len(a) > len(b):
        a, b = b, a
    prev = list(range(len(a) + 1))
    for i, cb in enumerate(b, 1):
        cur = [i]
        for j, ca in enumerate(a, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def phonetic(w: str, r: str) -> bool:
    if lazy_pinyin is None:
        return False
    pw = lazy_pinyin(w, style=Style.NORMAL)
    pr = lazy_pinyin(r, style=Style.NORMAL)
    if pw == pr:
        return True
    return edit_distance("".join(pw), "".join(pr)) <= 1


def canonical_maps():
    bi = [e for e in ENTITIES if "bi" in e.modes]
    canon = {e.canonical for e in bi if termlike(e.canonical)}
    all_terms = {e.canonical for e in ENTITIES if termlike(e.canonical)}
    variants = collections.defaultdict(set)
    for e in bi:
        if termlike(e.canonical):
            for v in e.variants:
                if termlike(v):
                    variants[v].add(e.canonical)
    return canon, all_terms, variants


# ---------------------------------------------------------------------------
# 新条目
# ---------------------------------------------------------------------------
def build_new_entries(files, index, canon, all_terms):
    entries = {}
    for wrong, right, tier, note in CANDIDATES:
        hits = []
        for f in files:
            for num, ts, txt in f["cues"]:
                pos = txt.find(wrong)
                while pos != -1:
                    hits.append(dict(seq=f["seq"], lang=f["lang"], num=num, ts=ts,
                                     left=txt[max(0, pos - 12):pos],
                                     right=txt[pos + len(wrong):pos + len(wrong) + 12],
                                     text=txt))
                    pos = txt.find(wrong, pos + len(wrong))
        if not hits:
            raise SystemExit(f"候选 {wrong!r} 在语料中无命中")
        fmap = collections.OrderedDict()
        for h in hits:
            key = f"灵感叶子:{h['seq']}:{h['lang']}"
            if key not in fmap:
                fmap[key] = dict(n=0, alt=0, first="", last="",
                                 seq=h["seq"], lang=h["lang"])
            fmap[key]["n"] += 1
        for key, item in fmap.items():
            item["first"] = index.get(item["seq"], {}).get("date", "")
            item["last"] = item["first"]
        occ = len(hits)
        zh = sum(1 for h in hits if h["lang"] == "zh")
        ai = sum(1 for h in hits if h["lang"] == "ai-zh")
        off = sum(f["text"].count(right) for f in files)
        off_files = sum(1 for f in files if right in f["text"])
        dates = sorted({index.get(h["seq"], {}).get("date", "") for h in hits
                        if index.get(h["seq"], {}).get("date")})
        entry = dict(
            wrong=wrong, right=right, mode="bi", count=len(fmap), uncorrected=0,
            status="confirmed", cues=[h["num"] for h in hits[:20]],
            samples=[], ref_tokens={}, unc_ref_tokens={},
            first=(dates[0] if dates else ""), last=(dates[-1] if dates else ""),
            alts={}, files=fmap, unc_files={}, sync=False,
            origin=TRAIN_ID, confidence="high",
            evidence=dict(
                corpus="灵感叶子_全站字幕.zip", occurrences=occ, zh_hits=zh, ai_hits=ai,
                file_count=len(fmap), official_occurrences=off, official_files=off_files,
                zipf=round(zipf_frequency(wrong, "zh"), 3),
                ratio=round(off / occ, 2) if occ else None,
                dates=(dates[0] if dates else "", dates[-1] if dates else ""),
                tier=tier, note=note,
                samples=[dict(seq=h["seq"], lang=h["lang"], cue=h["num"],
                              left=h["left"], text=h["text"][:160], right=h["right"])
                         for h in hits[:5]],
            ),
        )
        checks = dict(
            right_canon=right in canon,
            wrong_not_canon=wrong not in all_terms,
            termlike=termlike(wrong) and termlike(right),
            extended_exact=_learn_extended(entry) == (wrong, right),
            no_collision=_canonical_collision(right, canon) is None,
            not_deny=wrong not in LEARN_AUTOCONFIRM_DENY,
            not_blocklist=f"bi|{wrong}" not in KB_INJECT_BLOCKLIST,
            count_ge2=len(fmap) >= 2,
            occ_ge2=occ >= 2,
            zh_le1=zh <= 1,
            ai_ratio=(ai / occ) >= 0.8,
            official_ge20=off >= 20,
            zipf_le33=zipf_frequency(wrong, "zh") <= 3.3,
            len_ok=2 <= len(wrong) <= 12,
        )
        if tier == "A":
            checks.update(official_files_ge5=off_files >= 5,
                          occ_ge3=occ >= 3,
                          ratio_ge20=(off / occ) >= 20 if occ else False,
                          zipf_le32=zipf_frequency(wrong, "zh") <= 3.2)
        entry["evidence"]["checks"] = checks
        failed = [k for k, v in checks.items() if not v]
        if failed:
            raise SystemExit(f"候选 {wrong!r}->{right!r} 未过门槛: {failed}")
        entries[f"bi|{wrong}"] = entry
    return entries


# ---------------------------------------------------------------------------
# 存量库审计
# ---------------------------------------------------------------------------
def audit_existing(kb, files, canon, all_terms):
    zh_text = "\n".join(f["text"] for f in files if f["lang"] == "zh")
    rows = []
    for key, c in kb["candidates"].items():
        if c.get("status") != "confirmed" or c.get("conflict"):
            continue
        w, r = c.get("wrong", ""), c.get("right", "")
        if not w or not r:
            continue
        zh = zh_text.count(w)
        zf = zipf_frequency(w, "zh")
        reasons = []
        if not termlike(w) or not termlike(r):
            reasons.append("non-term-span")
        if zh >= 2:
            reasons.append(f"human-zh={zh}")
        if w in MANUAL_HIGH_RISK:
            reasons.append("manual-high-risk")
        if w in SECOND_PASS_QUARANTINE:
            reasons.append(SECOND_PASS_QUARANTINE[w])
        if r in canon and zf >= 3.5 and not phonetic(w, r) and edit_distance(w, r) > 2:
            reasons.append(f"common-word-semantic(zipf={zf:.1f},ed={edit_distance(w, r)})")
        if r not in canon and any(ch in FUNC for ch in w):
            reasons.append("freeform-sentence")
        if r not in canon and len(w) >= 6 and edit_distance(w, r) > 6:
            reasons.append(f"freeform-long(ed={edit_distance(w, r)})")
        rows.append(dict(key=key, wrong=w, right=r, zh=zh, zipf=round(zf, 2),
                         reasons=reasons))
    return rows


# ---------------------------------------------------------------------------
# 应用 / 回滚
# ---------------------------------------------------------------------------
def apply(kb_path: Path, corpus_path: Path) -> dict:
    files, index = load_corpus(corpus_path)
    canon, all_terms, _ = canonical_maps()
    kb = json.loads(kb_path.read_text(encoding="utf-8"))
    before = collections.Counter(c.get("status") for c in kb["candidates"].values())
    try:
        before_active = len(_learned_terms_for_mode(str(kb_path), "bi"))
    except Exception:
        before_active = 0
    new_entries = build_new_entries(files, index, canon, all_terms)
    audit = audit_existing(kb, files, canon, all_terms)
    quarantine = [x for x in audit if x["reasons"]]

    if BACKUP.exists():
        print(f"备份已存在，保留原备份：{BACKUP}")
    else:
        shutil.copy2(kb_path, BACKUP)
        print(f"已备份：{BACKUP}")

    added = skipped = 0
    for key, entry in new_entries.items():
        old = kb["candidates"].get(key)
        if old is not None:
            if old.get("right") == entry["right"] and old.get("status") == "confirmed":
                skipped += 1
                continue
            raise SystemExit(f"键冲突：{key} 已存在且 right/status 不同，拒绝覆盖")
        kb["candidates"][key] = entry
        added += 1

    locked = 0
    for x in quarantine:
        c = kb["candidates"][x["key"]]
        if c.get("status") != "confirmed":
            continue
        c["previous_status"] = "confirmed"
        c["status"] = "rejected"
        c["quarantined"] = True
        c["quarantine_reason"] = x["reasons"]
        c["quarantined_at"] = TODAY
        c["quarantined_by"] = TRAIN_ID
        locked += 1

    after = collections.Counter(c.get("status") for c in kb["candidates"].values())
    by_reason = collections.Counter()
    total_quarantined = 0
    for c in kb["candidates"].values():
        if c.get("quarantined_by") != TRAIN_ID:
            continue
        total_quarantined += 1
        for reason in c.get("quarantine_reason") or []:
            by_reason[reason.split("=")[0].split("(")[0]] += 1

    kb["deep_train_20261203"] = dict(
        applied_at=TODAY,
        corpus=dict(path=str(corpus_path), files=len(files),
                    zh_files=sum(1 for f in files if f["lang"] == "zh"),
                    ai_zh_files=sum(1 for f in files if f["lang"] == "ai-zh"),
                    chars=sum(len(f["text"]) for f in files),
                    bytes=sum(len(f["text"].encode("utf-8")) for f in files),
                    unique_hanzi=len({ch for f in files for ch in f["text"]
                                      if "\u4e00" <= ch <= "\u9fff"})),
        new_entries=[k for k in new_entries],
        added=len(new_entries), skipped=skipped, quarantined=total_quarantined,
        quarantine_by_reason=dict(by_reason),
        restore=f"python tools/calib-learning/deep_train.py --restore",
        before_active=before_active,
        before=dict(before), after=dict(after),
    )
    _save_learned_kb(kb, str(kb_path))
    print(f"新增 {added} 条（跳过 {skipped}），隔离 {locked} 条；"
          f"confirmed {before.get('confirmed', 0)} -> {after.get('confirmed', 0)}")
    return kb["deep_train_20261203"]


def restore(kb_path: Path) -> None:
    kb = json.loads(kb_path.read_text(encoding="utf-8"))
    n = 0
    for c in kb["candidates"].values():
        if c.get("quarantined_by") != TRAIN_ID:
            continue
        c["status"] = c.pop("previous_status", "confirmed")
        for k in ("quarantined", "quarantine_reason", "quarantined_at", "quarantined_by"):
            c.pop(k, None)
        n += 1
    meta = kb.get("deep_train_20261203")
    if isinstance(meta, dict):
        meta["restored_at"] = TODAY
        meta["restored_count"] = n
    _save_learned_kb(kb, str(kb_path))
    print(f"已回滚 {n} 条隔离条目")


# ---------------------------------------------------------------------------
# 报告
# ---------------------------------------------------------------------------
def fmt_pct(a: int, b: int) -> str:
    return f"{a / b * 100:.1f}%" if b else "-"


def write_report(kb_path: Path, corpus_path: Path, report_dir: Path) -> Path:
    files, index = load_corpus(corpus_path)
    canon, all_terms, _ = canonical_maps()
    kb = json.loads(kb_path.read_text(encoding="utf-8"))
    meta = kb.get("deep_train_20261203", {})
    new_entries = {k: kb["candidates"][k] for k in meta.get("new_entries", [])
                   if k in kb["candidates"]}
    audit = audit_existing(kb, files, canon, all_terms)
    # 已隔离条目也纳入审计展示（audit_existing 只看 confirmed，这里手工补齐）
    quarantined = [c for c in kb["candidates"].values()
                   if c.get("quarantined_by") == TRAIN_ID]
    reason_counter = collections.Counter()
    for c in quarantined:
        for r in c.get("quarantine_reason") or []:
            reason_counter[r.split("=")[0].split("(")[0]] += 1

    status = collections.Counter(c.get("status") for c in kb["candidates"].values())
    active = _learned_terms_for_mode(str(kb_path), "bi")
    lines = []
    add = lines.append
    add("# 灵感叶子字幕语料 → 学习库深度训练")
    add("")
    add(f"- 训练日期：{TODAY}")
    add(f"- 语料：`{corpus_path}`")
    add(f"- 学习库：`{kb_path}`")
    add(f"- 训练批次：`{TRAIN_ID}`")
    add("")
    add("## 结论")
    add("")
    add(f"1. 语料共 **{len(files)}** 个中文 SRT（人工 `zh` {sum(1 for f in files if f['lang'] == 'zh')} 个、"
        f"B 站 AI `ai-zh` {sum(1 for f in files if f['lang'] == 'ai-zh')} 个），"
        f"**{sum(len(f['text']) for f in files):,}** 字符。")
    add(f"2. 新增 **{len(new_entries)}** 条高置信修正（Tier A {sum(1 for c in new_entries.values() if c['evidence'].get('tier') == 'A')} 条、"
        f"Tier B {sum(1 for c in new_entries.values() if c['evidence'].get('tier') == 'B')} 条），"
        "全部为「AI 轨错形 → 官方实体名」且 `mode=bi`（只在鸣潮校准生效），"
        "过 canonical / DENY / BLOCKLIST / 多文件证据门槛。")
    second_batch = [c for c in quarantined if c.get("wrong") in SECOND_PASS_QUARANTINE]
    first_batch_n = len(quarantined) - len(second_batch)
    add(f"3. 存量 confirmed **{meta.get('before', {}).get('confirmed', 0)}** 条中，"
        f"隔离 **{len(quarantined)}** 条高风险规则"
        f"（第一批 {first_batch_n} 条：整句改写/常用词裸键/人工字幕也在用；"
        f"第二批 {len(second_batch)} 条：0 命中短键/跨模式/单次人名），"
        f"保留 **{meta.get('before', {}).get('confirmed', 0) - len(quarantined)}** 条原有 confirmed；"
        f"加新增后合计 **{status.get('confirmed', 0)}** 条，运行时实际注入 **{len(active)}** 条。"
        f"隔离条目保留全部证据，可一键回滚。")
    add(f"4. 运行时真正注入 `bi` 模式的词条：训练前 **{meta.get('before_active', '—')}** → 训练后 **{len(active)}**。")
    add("")
    add("## 语料与口径")
    add("")
    add("| 项目 | 数值 |")
    add("|---|---|")
    add(f"| 中文 SRT | {len(files)}（zh {sum(1 for f in files if f['lang'] == 'zh')} / ai-zh {sum(1 for f in files if f['lang'] == 'ai-zh')}） |")
    add(f"| 总字符 | {sum(len(f['text']) for f in files):,}（UTF-8 约 {sum(len(f['text'].encode('utf-8')) for f in files):,} 字节） |")
    add(f"| 唯一汉字 | {len({ch for f in files for ch in f['text'] if chr(0x4e00) <= ch <= chr(0x9fff)}):,} |")
    add(f"| 索引投稿 | {len(index)} |")
    add("")
    add("语料特征：`zh` 是人工翻译轨（术语基本正确，用作「干净侧」反证）；"
        "`ai-zh` 是 B 站 AI 听写（同音错字的主要来源）。两者时间轴常是片段 vs 全长，"
        "因此不采用“整篇跨语言对齐”作为唯一证据，而以**同音/删字变体 + 官方实体锚定 + 多文件计数**为主。")
    add("")
    add("## 入库门槛")
    add("")
    add("每条候选必须同时满足：")
    add("")
    add("1. `right` 是 ENTITIES 中 `bi` 模式的官方 canonical；`wrong` 不是任何 canonical。")
    add("2. `wrong` 与 `right` 同长同音（逐字拼音类）或删一字变体；不接受语义改写。")
    add("3. 变体出现 ≥2 个不同源文件（Tier A 还要求 ≥3 次）。")
    add("4. 人工 `zh` 轨出现 ≤1 次；`ai-zh` 占比 ≥80%。")
    add("5. `wrong` 的 zipf ≤3.3（Tier A ≤3.2），不是常用词。")
    add("6. 官方形在语料中 ≥20 次；Tier A 还要求 ≥5 个文件、官方/变体 ≥20:1。")
    add("7. `_learn_extended` 应用形态必须等于原始 `wrong/right`（`samples=[]`，禁止上下文扩展）。")
    add("8. 过 `_canonical_collision`、`LEARN_AUTOCONFIRM_DENY`、`KB_INJECT_BLOCKLIST`。")
    add("9. 逐条回看语料上下文，确认是专名而非普通词/诗句/固定搭配。")
    add("")
    add("## 新增条目")
    add("")
    add("| # | 错形 | 官方名 | 次数 | 文件 | zh/ai | 官方形次数 | zipf | Tier |")
    add("|---|---|---|---|---|---|---|---|---|")
    for i, (k, c) in enumerate(sorted(new_entries.items(),
                                      key=lambda kv: (-kv[1]["evidence"]["occurrences"], kv[0])), 1):
        e = c["evidence"]
        add(f"| {i} | `{c['wrong']}` | `{c['right']}` | {e['occurrences']} | {e['file_count']} | "
            f"{e['zh_hits']}/{e['ai_hits']} | {e['official_occurrences']} | {e['zipf']:.2f} | {e.get('tier', '')} |")
    add("")
    add("证据样例（每条取前 3 条上下文）：")
    add("")
    for k, c in sorted(new_entries.items(), key=lambda kv: kv[0]):
        add(f"- `{c['wrong']}` → `{c['right']}`")
        for s in c["evidence"]["samples"][:3]:
            add(f"  - seq {s['seq']} / {s['lang']} / cue {s['cue']}：…{s['left']}**{c['wrong']}**{s['right']}…")
    add("")
    add("## 新增条目全量复核")
    add("")
    add(f"{len(new_entries)} 条在语料中共 **{sum(c['evidence']['occurrences'] for c in new_entries.values())}** 处命中，"
        "逐条打印全部上下文复核，未发现字面义、诗句或跨作品用法：")
    add("")
    add("- `碎门` 16 处全部是「放逐/帮助/绑住到碎门后」同一段剧情，无「碎门而入」的字面用法。")
    add("- `碎主` 11 处中 10 处明确指「岁主」；第 1 处英文轨为 \"Not the politicians\"，同段「将军们不能 / 政客们不能碎主 / 也不能」仍指向岁主。")
    add("- `杨杨` 21 处、`阳阳` 6 处全部指秧秧（故事线/模型/角色/「我是杨杨 欢迎回来罗弗」）。")
    add("- `残相` 2 处均为「敌人是残相」「那些残相」，指残象。")
    add("- `守安人` 2 处：一处「是守安人啊」，一处「给维也纳守安人带乌龟盾C4」的联机配队语境，均指守岸人。")
    add("- 其余 3 字及以上条目（爱弥斯/弗洛洛/达妮娅/拉海洛/露希尔/黎那汐塔）全部为专名上下文。")
    add("")
    add(f"结论：{len(new_entries)} 条维持 confirmed，二次审计未撤下任何一条。")
    add("")
    add("## 复核未入库")
    add("")
    add("| 错形 | 目标 | 不入库原因 |")
    add("|---|---|---|")
    for w, r, why in REVIEWED_OUT:
        add(f"| `{w}` | `{r}` | {why} |")
    add("")
    add("## 存量库风险审计")
    add("")
    add(f"训练前 confirmed {meta.get('before', {}).get('confirmed', 0)} 条；"
        f"隔离 {len(quarantined)} 条（第一批 {first_batch_n} 条：整句/常用词/人工在用；"
        f"第二批 {len(second_batch)} 条：0 命中短键/跨模式/单次人名），"
        f"保留 {meta.get('before', {}).get('confirmed', 0) - len(quarantined)} 条原有 confirmed"
        f"（加新增后 {status.get('confirmed', 0)} 条，运行时实际注入 {len(active)} 条）。隔离原因可重叠：")
    add("")
    add("| 原因 | 条数 |")
    add("|---|---|")
    for reason, n in reason_counter.most_common():
        add(f"| `{reason}` | {n} |")
    add("")
    add("高风险样例（按人工 zh 轨命中数排序）：")
    add("")
    add("| 错形 | 目标 | zh 命中 | zipf | 隔离原因 |")
    add("|---|---|---|---|---|")
    def zh_hit_count(c):
        for r in (c.get("quarantine_reason") or []):
            if r.startswith("human-zh="):
                try:
                    return int(r.split("=", 1)[1])
                except ValueError:
                    return 0
        return 0

    top = sorted(quarantined, key=lambda c: (-zh_hit_count(c), c.get("wrong", "")))[:30]
    for c in top:
        zh_hit = next((r.split('=')[1] for r in (c.get('quarantine_reason') or []) if r.startswith('human-zh')), '0')
        add(f"| `{c.get('wrong')}` | `{c.get('right')}` | {zh_hit} | {zipf_frequency(c.get('wrong', ''), 'zh'):.1f} | "
            f"{', '.join(c.get('quarantine_reason') or [])} |")
    add("")
    add("说明：隔离不是删除。条目的 `wrong/right/count/files/evidence` 全部保留，"
        "只是 `status` 改为 `rejected`，运行时不再注入；同步通道 `_sync_apply_learned_batch` "
        "对本地 `rejected` 直接跳过，因此不会被远端回写重新确认。")
    if second_batch:
        add("")
        add("### 第二批（0 命中 / 跨模式 / 单次人名）")
        add("")
        add("| 错形 | 目标 | 隔离原因 |")
        add("|---|---|---|")
        for c in sorted(second_batch, key=lambda x: x.get("wrong", "")):
            add(f"| `{c.get('wrong')}` | `{c.get('right')}` | "
                f"{', '.join(c.get('quarantine_reason') or [])} |")
    add("")
    add("## 变更前后")
    add("")
    add("| 指标 | 训练前 | 训练后 |")
    add("|---|---|---|")
    add(f"| confirmed | {meta.get('before', {}).get('confirmed', 0)} | {status.get('confirmed', 0)} |")
    add(f"| candidate | {meta.get('before', {}).get('candidate', 0)} | {status.get('candidate', 0)} |")
    add(f"| rejected | {meta.get('before', {}).get('rejected', 0)} | {status.get('rejected', 0)} |")
    add(f"| 运行时 bi 注入词条 | {meta.get('before_active', '—')} | {len(active)} |")
    add("")
    add("## 复现与回滚")
    add("")
    add("```powershell")
    add("# 只读预演（不写库）")
    add("python tools/calib-learning/deep_train.py --dry-run")
    add("# 应用 + 生成报告")
    add("python tools/calib-learning/deep_train.py --apply --report")
    add("# 校验运行时注入")
    add("python tools/calib-learning/deep_train.py --verify")
    add(f"# 只撤销隔离（保留 {len(new_entries)} 条新增，恢复被隔离条目为 confirmed）")
    add("python tools/calib-learning/deep_train.py --restore")
    add("# 完全回到训练前：用备份覆盖（先停校准任务）")
    add("Copy-Item subtitle_learned_kb.before-deep-train.2026-12-03.json subtitle_learned_kb.json")
    add("```")
    add("")
    add("## 局限")
    add("")
    add("1. 语料是鸣潮反应/熟肉视频，领域集中在鸣潮 2.x–3.x；对其它作品/通用文本的覆盖有限，"
        "因此所有条目都要求官方实体锚定，不做跨领域泛化。")
    add("2. 人工 `zh` 轨与 `ai-zh` 轨同一视频同时存在的样本极少（仅 3 个源 ID），"
        "无法做整篇「AI 原文 vs 人工校准」配对；本报告用人工轨做**干净侧反证**，而非逐句对齐。")
    add("3. 存量库的 321 条 confirmed 全部是 `sync:remote` 远端导入，缺本地文件证据；"
        "本次只做「有语料证据的隔离」，不删除任何条目，也不调用 `learned-reject` 导出墓碑。")
    add("4. Tier B 放宽了「官方形语料频次/占比」两项，理由是官方实体已锚定且变体有多文件证据；"
        "若后续发现误伤，用 `--restore` 回滚后单条复核。")
    add(f"5. `--apply` 重跑时条目已存在，`meta.before` 会被当前状态覆盖、`skipped` 变为 {len(new_entries)}；"
        "复现请先 `--dry-run`，训练前基线以本报告/备份为准。")
    add("6. 5 条 2 字短键（`杨杨`/`阳阳`/`碎门`/`碎主`/`残相`）虽已全量复核语料，"
        "但 2 字键天然有碰撞风险；新片若出现字面义/同名主播，按单条撤下或 `--restore` 回滚。")
    add("")
    report_dir.mkdir(parents=True, exist_ok=True)
    md = report_dir / "learning-deep-train.md"
    md.write_text("\n".join(lines) + "\n", encoding="utf-8")

    summary = dict(
        train_id=TRAIN_ID, date=TODAY, corpus=meta.get("corpus"),
        before=meta.get("before"), after=meta.get("after"),
        added=len(new_entries), quarantined=len(quarantined),
        quarantine_by_reason=dict(reason_counter),
        new_entries=[dict(key=k, wrong=c["wrong"], right=c["right"],
                          tier=c["evidence"].get("tier"),
                          occurrences=c["evidence"]["occurrences"],
                          files=c["evidence"]["file_count"],
                          zh=c["evidence"]["zh_hits"], ai=c["evidence"]["ai_hits"],
                          official=c["evidence"]["official_occurrences"],
                          zipf=c["evidence"]["zipf"])
                      for k, c in sorted(new_entries.items())],
        quarantine=[dict(key=c.get("wrong"), right=c.get("right"),
                         reasons=c.get("quarantine_reason"))
                    for c in quarantined],
        active_bi_terms=len(active),
    )
    js = report_dir / "learning-deep-train.json"
    js.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    return md


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------
def verify(kb_path: Path) -> None:
    kb = json.loads(kb_path.read_text(encoding="utf-8"))
    status = collections.Counter(c.get("status") for c in kb["candidates"].values())
    print("status:", dict(status))
    meta = kb.get("deep_train_20261203", {})
    for key in meta.get("new_entries", []):
        c = kb["candidates"].get(key)
        if not c:
            raise SystemExit(f"缺少新条目 {key}")
        if c.get("status") != "confirmed":
            raise SystemExit(f"新条目未 confirmed：{key}")
        if _learn_extended(c) != (c["wrong"], c["right"]):
            raise SystemExit(f"新条目应用形态被扩展：{key}")
    active = _learned_terms_for_mode(str(kb_path), "bi")
    print(f"bi 注入词条：{len(active)}")
    for key in meta.get("new_entries", [])[:5]:
        c = kb["candidates"][key]
        print(f"  {c['wrong']} -> {active.get(c['wrong'], '(missing)')}")
    print("OK")


# ---------------------------------------------------------------------------
def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", type=Path, default=DEFAULT_CORPUS)
    ap.add_argument("--kb", type=Path, default=DEFAULT_KB)
    ap.add_argument("--report-dir", type=Path, default=DEFAULT_REPORT_DIR)
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--restore", action="store_true")
    ap.add_argument("--verify", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--show-keep", action="store_true")
    args = ap.parse_args()

    if not args.kb.exists():
        raise SystemExit(f"学习库不存在：{args.kb}")
    if args.restore:
        restore(args.kb)
        return
    if args.verify:
        verify(args.kb)
        return

    files, index = load_corpus(args.corpus)
    canon, all_terms, _ = canonical_maps()
    kb = json.loads(args.kb.read_text(encoding="utf-8"))
    new_entries = build_new_entries(files, index, canon, all_terms)
    audit = audit_existing(kb, files, canon, all_terms)
    quarantine = [x for x in audit if x["reasons"]]
    keep = [x for x in audit if not x["reasons"]]

    print(f"语料：{len(files)} 个 SRT，{sum(len(f['text']) for f in files):,} 字符")
    print(f"新增候选：{len(new_entries)}；存量 confirmed：{len(audit)}；"
          f"拟隔离：{len(quarantine)}；保留：{len(keep)}")
    for x in quarantine[:15]:
        print(f"  Q {x['wrong']!r}->{x['right']!r} zh={x['zh']} zipf={x['zipf']} | {x['reasons']}")
    if args.show_keep:
        print("\n--- KEEP ---")
        for x in sorted(keep, key=lambda y: (-y["zh"], -y["zipf"])):
            print(f"  K {x['wrong']!r}->{x['right']!r} zh={x['zh']} zipf={x['zipf']}")

    if args.dry_run and not args.apply:
        print("\n[dry-run] 未写入。")
        return
    if args.apply:
        apply(args.kb, args.corpus)
    if args.report:
        md = write_report(args.kb, args.corpus, args.report_dir)
        print(f"报告：{md}")


if __name__ == "__main__":
    main()
