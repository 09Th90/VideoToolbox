# @version 4.24.0
"""片源识别：标题 / 文件名 / 台词三通道，替代「只靠片内特征词」。

问题实证（2026-10-19 终末地 Si 片源）：

    文件名：Our Proxy can't be this CUTE! | Arknights: Endfield Operator Story: Si
    标题  ：同上
    台词  ：59 条里没有一个 ENDFIELD 特征词
    -> endfield_auto_markers() 返回 []  -> 片源按纯 bi 处理
    -> ENDFIELD_BI_TERMS 整表（570 条，含「操作员 -> 干员」）一条都没加载
    -> 产物 0 改动

片源身份在**标题里是显式的**，只是以前没人看。本模块把三条通道的置信度分开给，
调用方可以自己决定阈值（默认：标题/文件名命中即采信，台词只作佐证）。
"""
from __future__ import annotations

import os
import re
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from calib_core.data.modes import normalize_mode

#: 作品 -> (模式, 标题/文件名关键词, 台词特征词)
#: 顺序敏感：终末地必须排在明日方舟之前（标题里两者会同时出现）。
#: 2026-11-22 变体键降级：mode 值改「游戏-细类」新子键（终末地双语、战双日/英、
#:   方舟日语 按 P1 重命名映射同步改新键），相对顺序不变；infer_mode 出口另经
#:   normalize_mode 兜底。
WORK_RULES: Tuple[Tuple[str, str, Tuple[str, ...], Tuple[str, ...]], ...] = (
    # 2026-10-26 新增：边狱巴士（Limbus Company）音乐 reaction
    ("边狱巴士", "limbus",
     ("limbus company", "limbus", "边狱巴士", "边狱公司"),
     ("limbus", "边狱巴士", "边狱公司")),
    ("终末地", "endo-bi",
     ("endfield", "终末地", "arknights: endfield", "arknights： endfield"),
     ("endfield", "终末地", "终末地工业")),
    ("鸣潮", "bi",
     ("wuthering waves", "wuwa", "鸣潮"),
     ("wuthering", "鸣潮", "resonator", "tacet")),
    # 2026-11-03 新增：战双帕弥什**日语原声**片（联动剧情朗读直播）。
    #   ⚠ 必须排在下面那条 ("战双帕弥什","pgr-en") **之前**：WORK_RULES 是顺序敏感的，
    #   两条都命中时取先出现的那条 ⇒ 无日语标记的战双片仍落 pgr-en（英语原声通道），
    #   有片假名/日服写法的才走 --mode pgr-ja。台词特征词一律用**假名/日服汉字形**，
    #   英语原声片的参考行是拉丁字母，不会误命中。
    ("战双帕弥什·日语原声", "pgr-ja",
     ("パニグレ", "デート・ア・ライブ", "読むよ", "pngr"),
     ("シェディム", "シェリム", "ドミナ", "レイヤ", "空中庭園", "コラボストーリー")),
    ("战双帕弥什", "pgr-en",
     ("punishing gray raven", "战双", "pgr"),
     ("punishing", "战双", "construct")),
    # 2026-11-03 新增：明日方舟**日语原声**片（奈渡ナオト 首播 reaction）。
    #   ⚠ 必须排在下面那条 ("明日方舟","ak") **之前**：本表顺序敏感，两条都能命中时取先出现的
    #   ⇒ 无假名的方舟片（英语原声 reaction）仍走 ak，有片假名/日服写法的才走 --mode ak-ja。
    #   标题词用片假名写法（日服标题「アークナイツ」），台词特征词一律假名形，
    #   英语原声片的参考行是拉丁字母 ⇒ 不会误命中（与 pgr-ja 同判据）。
    ("明日方舟·日语原声", "ak-ja",
     ("アークナイツ", "アクナイ", "arknights 日本語", "アークナイツ配信"),
     ("ドクター", "オペレーター", "ケルシー", "オリジニウム", "アビサル", "アークナイツ")),
    ("明日方舟", "ak",
     ("arknights", "明日方舟"),
     ("rhodes island", "arknights", "originium", "operator")),
    ("塞尔达传说", "zel",
     ("zelda", "塞尔达"),
     ("zelda", "hyrule", "link")),
)


def _norm(s: str) -> str:
    """归一：小写、全角冒号转半角、压缩空白。"""
    if not s:
        return ""
    s = s.replace("：", ":").replace("｜", "|").lower()
    return re.sub(r"\s+", " ", s).strip()


def _hit(text: str, needles: Sequence[str]) -> List[str]:
    t = _norm(text)
    return [n for n in needles if _norm(n) and _norm(n) in t]


def _line_blob(lines: Optional[Iterable[str]], limit: int = 400) -> str:
    """台词池：只取前 limit 行，够判定特征词即可。"""
    if not lines:
        return ""
    out = []
    for i, ln in enumerate(lines):
        if i >= limit:
            break
        out.append(str(ln))
    return "\n".join(out)


def infer_mode(title: str = "", filename: str = "", lines: Optional[Iterable[str]] = None,
               default: str = "bi") -> dict:
    """推断片源模式。

    返回::

        {
          "mode": "endo-bi",
          "confidence": "high" | "medium" | "low",
          "reasons": ["标题命中 endfield", ...],
          "work": "终末地",
          "scores": {"终末地": {"title": 1, "filename": 1, "lines": 0}, ...}
        }

    置信度口径：
      high   标题或文件名命中（片源身份是显式写出来的）
      medium 台词特征词 >= 2（沿用主脚本 endfield_auto_markers 的判据）
      low    只有零散台词命中，或全部落空 -> 返回 default
    """
    title = title or ""
    filename = os.path.basename(filename or "") if filename else ""
    blob = _line_blob(lines)

    scores: Dict[str, dict] = {}
    for work, mode, title_needles, line_needles in WORK_RULES:
        mode = normalize_mode(mode)       # 2026-11-22 变体键降级：出口归一新键（兜底）
        t_hits = _hit(title, title_needles)
        f_hits = _hit(filename, title_needles)
        l_hits = _hit(blob, line_needles)
        scores[work] = {
            "title": len(t_hits), "filename": len(f_hits), "lines": len(l_hits),
            "mode": mode,
            "evidence": (t_hits + f_hits + l_hits)[:4],
        }

    # 1) 标题/文件名命中：按规则表顺序（终末地在明日方舟之前）取第一个
    for work, _mode, _tn, _ln in WORK_RULES:
        sc = scores[work]
        if sc["title"] or sc["filename"]:
            where = "标题" if sc["title"] else "文件名"
            return {
                "mode": sc["mode"], "confidence": "high", "work": work,
                "reasons": [f"{where}命中 {', '.join(sc['evidence'])}"],
                "scores": scores,
            }

    # 2) 台词特征词 >= 2
    for work, _mode, _tn, _ln in WORK_RULES:
        sc = scores[work]
        if sc["lines"] >= 2:
            return {
                "mode": sc["mode"], "confidence": "medium", "work": work,
                "reasons": [f"台词特征词 {sc['lines']} 个：{', '.join(sc['evidence'])}"],
                "scores": scores,
            }

    # 3) 兜底
    best = max(scores.items(), key=lambda kv: kv[1]["lines"])
    return {
        "mode": default, "confidence": "low", "work": "",
        "reasons": [f"标题/文件名无作品关键词，台词特征词不足（最高 {best[0]} {best[1]['lines']} 个）"],
        "scores": scores,
    }


def read_srt_lines(path: str) -> List[str]:
    raw = open(path, "rb").read()
    text = raw.decode("utf-8-sig", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
