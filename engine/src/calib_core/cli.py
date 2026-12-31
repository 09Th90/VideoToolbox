# -*- coding: utf-8 -*-
"""CLI 参数解析与子命令分发

源：subtitle_calib_merged.py L13295-L13650 @ 97d7d463（2026-10-24 冻结快照）
"""
import io
import os
import re
import shutil
import sys
import unicodedata
from ._doc import USAGE_DOC
from .data.modes import AK_CC5_INFO, AK_CC5_OVERRIDES_SRC, AK_INFO, AK_KO_INFO, AKTHIRTEEN_INFO, AKTHIRTEEN_OVERRIDES_SRC, AK_VTUBER_INFO, AK_VTUBER_OVERRIDES_SRC, AK_VTUBER1_INFO, AK_VTUBER1_OVERRIDES_SRC, ARCAK_AMIYA_INFO, ARCAK_AMIYA_OVERRIDES_SRC, ENDO_INFO, GACHA_SAME_INFO, GACHA_SAME_OVERRIDES_SRC, KO_INFO, MODE_REGISTRY, PGR_INFO, PGR_OVERRIDES_SRC, WWOC_INFO, WW38_INFO, WW38_OVERRIDES_SRC, WW38B_INFO, WW38B_OVERRIDES_SRC, WW38H_INFO, WW38H_OVERRIDES_SRC, WW38_J_INFO, WW38_J_OVERRIDES_SRC, WW40_INFO, WW40_OVERRIDES_SRC, WW40IGN_INFO, WW40IGN_OVERRIDES_SRC, WW40JA_INFO, WW40JA_OVERRIDES_SRC, WW40KO_INFO, WW40KO_OVERRIDES_SRC, WW40MAIN2_INFO, WW40MAIN2_OVERRIDES_SRC, WW40REVEAL_INFO, WW40REVEAL_OVERRIDES_SRC, WW40SP_INFO, WW40SP_OVERRIDES_SRC, WW40ANNA_INFO, WW40ANNA_OVERRIDES_SRC, WW40HEART_INFO, WW40HEART_OVERRIDES_SRC, WW40CHANGES_INFO, WW40CHANGES_OVERRIDES_SRC, WW40HERE_INFO, WW40HERE_OVERRIDES_SRC, WW40YEHAW_INFO, WW40YEHAW_OVERRIDES_SRC, WW40CRIED_INFO, WW40CRIED_OVERRIDES_SRC, WUWAIGN_INFO, WUWAIGN_OVERRIDES_SRC, WUSOL_INFO, WUSOL_OVERRIDES_SRC, WUWAALL_INFO, WUWAALL_OVERRIDES_SRC, ZHO_INFO, _MODE_FLAGS, _RERUN, normalize_mode
from .engine import _load_override_tsv, process
from .coldstart import _cmd_coldstart, _cmd_terms_ingest
from .format import _cmd_flow, _cmd_length, _cmd_rewrap, _cmd_stabilize
from .inspect import _cmd_align_audit, _cmd_compare, _cmd_lint, _cmd_missing, _cmd_scan, _cmd_scan_split, _cmd_subfix, _cmd_terms_check, _cmd_verify
from .kb import _cmd_audit, _cmd_kb_export, _cmd_kb_lint, _cmd_kb_lookup
from .learn import LEARNED_KB_DEFAULT, _cmd_learn, _cmd_learned_promote, _cmd_learned_reject, _cmd_learned_show, _learned_terms_for_mode
from .modes import detect_source_mode
from .srt import _cmd_extract, _cmd_merge, _cmd_pair, _cmd_split
from .sync import _cmd_kb_push, _cmd_kb_sync, _sync_inject_all, _sync_maybe_auto



def _relax_stdio_errors():
    """把 stdout/stderr 的编码错误策略降为 replace（只降 errors，不改 encoding）。

    2026-11-10：cp936 控制台/管道下，print 到非 GBK 字符（⚠/✓/☄/谚文）会抛
    UnicodeEncodeError 直接崩掉入口。只降错误策略是刻意的：GBK 消费方仍按原
    编码读中文，不可表示字符退化为 '?'；换成 utf-8 会让继承 stdout 的
    agent_cli.py:720 等消费方整段乱码。
    """
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name, None)
        reconf = getattr(stream, "reconfigure", None)
        if stream is None or not callable(reconf):
            continue                      # pythonw(None) / redirect_stdout(StringIO)
        try:
            reconf(errors="replace")
        except (TypeError, ValueError, OSError):
            pass



def main_argv(argv=None):
    """argv=None 时读 sys.argv[1:]；调用方可显式注入参数列表。

    显式注入用于 CLI/GUI 同进程直连（不修改全局 sys.argv，避免污染其它线程）。
    无参调用保持原有命令行行为；子命令仍按惯例抛 SystemExit，由调用方决定退出码。
    """
    _relax_stdio_errors()
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and not argv[0].startswith("-"):
        sub = argv[0]
        if sub in ("extract", "split", "pair", "merge", "verify", "compare", "scan", "lint",
                   "scan-split", "scansplit", "missing", "subfix", "terms-check", "termscheck",
                   "terms", "length", "flow", "align-audit", "alignaudit", "rewrap",
                   "stabilize",
                   "kb-export", "kb-lookup", "kb-lint",
                   "learn", "learned-show", "learned-promote", "learned-reject",
                   "kb-sync", "kb-push", "detect-mode", "detectmode",
                   "coldstart", "terms-ingest", "termsingest",
                   "audit"):
            # length 用退出码当门禁（超限 1），其余子命令返回 None -> 0
            sys.exit(_dispatch_subcommand(sub, argv[1:]) or 0)

    src = None
    out_path = report_path = evidence_path = None
    mode = "bi"
    fix_en = False
    learned_kb = None
    bi_override_path = None
    rerun_active = set()    # 命中的一键重跑旗标键（_RERUN）；多旗标可同时命中

    if argv and not argv[0].startswith("-"):
        src = argv[0]
    args = argv[1:] if (argv and not argv[0].startswith("-")) else argv
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--out" and i + 1 < len(args):
            out_path = args[i + 1]; i += 2
        elif a == "--report" and i + 1 < len(args):
            report_path = args[i + 1]; i += 2
        elif a == "--evidence" and i + 1 < len(args):
            # P2-6：逐条应用证据 JSON 侧车（供 AI 校准代理读基线改动词来源）
            evidence_path = args[i + 1]; i += 2
        elif a.startswith("--") and a[2:] in _RERUN:
            # 一键重跑旗标（_RERUN 表驱动）：收集命中键 + 设 mode（argv 最后旗标赢）
            # 2026-12-07：提到 _MODE_FLAGS 之前——新模式 reverse1999 同时是 --mode 别名，
            #   若先命中 _MODE_FLAGS 只设 mode、不进 rerun_active，缺省侧车不会被装配。
            rerun_active.add(a[2:]); mode = _RERUN[a[2:]]["mode"]; i += 1
        elif a in _MODE_FLAGS:
            mode = _MODE_FLAGS[a]; i += 1
        elif a == "--fix-en":
            fix_en = True; i += 1
        elif a == "--kb" and i + 1 < len(args):
            learned_kb = args[i + 1]; i += 2
        elif a == "--bi-override" and i + 1 < len(args):
            bi_override_path = args[i + 1]; i += 2
        elif a == "--mode" and i + 1 < len(args):
            # 2026-11-22 子键化：normalize_mode 归一（旧键 akja/ja/jpe/… 与别名集 → 新
            #   「游戏-细类」子键，子键 ak-ja 等在 registry 原样返回），未知值落 bi（保旧行为）。
            _mv = normalize_mode(args[i + 1].lower())
            mode = _mv if _mv in MODE_REGISTRY else "bi"
            i += 2
        else:
            i += 1
    mode = normalize_mode(mode)   # 旗标/_RERUN 路径的 mode 已是注册表新键；幂等归一兜底

    info = {"wuwa-ko": KO_INFO, "ak": AK_INFO, "endo": ENDO_INFO, "pgr": PGR_INFO, "zho": ZHO_INFO, "wwoc": WWOC_INFO, "ak-ko": AK_KO_INFO}.get(mode)
    for _rk, _re in _RERUN.items():        # 声明序=装配序
        if _rk in rerun_active:
            info = _re["info"]             # info 最后命中赢
            if bi_override_path is None:
                bi_override_path = _re["overrides"]   # 缺省侧车第一命中赢（显式 --bi-override 已优先）
    if any(_RERUN[k].get("fix_en") for k in rerun_active):
        fix_en = True                      # 2026-12-10：_RERUN 可声明 fix_en（akcnw 英文参考行归一）
    if src is None and info:
        src = info["src"]                       # 一键重跑内置片源
        if out_path is None:
            out_path = info["dst"]
    if src is None:
        print(USAGE_DOC)
        return

    # 学习库：--kb 指定；未指定时若 cwd 存在默认库则自动加载（confirmed 规则自动生效）
    if learned_kb is None and os.path.exists(LEARNED_KB_DEFAULT):
        learned_kb = LEARNED_KB_DEFAULT
    pgr_override = _load_override_tsv(PGR_OVERRIDES_SRC) if mode == "pgr" else None
    # bi 逐 cue 侧车：环境变量 VT_BI_OVERRIDE 指向 TSV（序号<TAB>终稿整行），仅对列出的 cue 生效
    bi_override = None
    _bi_ov_src = (bi_override_path or os.environ.get("VT_BI_OVERRIDE", "")).strip()
    if _bi_ov_src:
        bi_override = _load_override_tsv(_bi_ov_src)
    _sync_maybe_auto()          # v1.11.0：校准入口自动拉取+应用增量（幂等，失败静默降级）
    _sync_inject_all()          # 兜底：applied.json 生效条目注入本地表
    rows, hits = process(src, out_path, report_path, mode=mode,
                         fix_en=fix_en, pgr_override=pgr_override,
                         learned_kb=learned_kb, bi_override=bi_override,
                         bi_override_preserve=any(_RERUN[k].get("preserve") for k in rerun_active),
                         ko_override=bi_override if any(_RERUN[k].get("ko") for k in rerun_active) else None,
                         ko_override_preserve=False,
                         zh_first=any(_RERUN[k].get("zh_first") for k in rerun_active),
                         evidence_path=evidence_path)
    names = {"bi": "中英双语 (BILINGUAL_TERMS + CONTEXT_MAP + WORD_MAP)" + (
                 " + 《拒绝等待》侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "akcnw" in rerun_active else
                 " + 莉莉主题曲侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "lilyep" in rerun_active else
                 " + 莉莉 EP《Lily Grace》侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "lilygrace" in rerun_active else
                 " + 明日方舟《午夜钟敲十三下》反应侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "akthirteen" in rerun_active else
                 " + 3.8 主题曲侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "bqt" in rerun_active else
                 " + 公测PV侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "wuwaftw" in rerun_active else
                 " + BNB 291 侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "bnb2" in rerun_active else
                 " + BNB 侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "bnb" in rerun_active else
                 " + 3.8 完整片侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "wuwa38b" in rerun_active else
                 " + 3.8 Gigguk 全片侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "wuwa38g" in rerun_active else
                 " + 3.8 Streamers 侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "wuwa38s" in rerun_active else
                 " + 3.8 侧车 {} 条".format(len(bi_override) if bi_override else 0) if ("wuwa38" in rerun_active or "wuwa38j" in rerun_active) else
                 " + 3.8 终章侧车 {} 条（保留 >>）".format(len(bi_override) if bi_override else 0) if "wuwa38h" in rerun_active else
                 " + 4.0 侧车 {} 条".format(len(bi_override) if bi_override else 0) if "wuwa40" in rerun_active else
                 " + 第二索拉侧车 {} 条".format(len(bi_override) if bi_override else 0) if "wuwasol" in rerun_active else
                 " + 全短片侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "wuwaall" in rerun_active else
                 " + 狼之主侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0) if "wlfmster" in rerun_active else ""),
             "wuwa-ko": "鸣潮-韩语 (KO_TERMS)",
             "wuwa-38ly": "鸣潮-3.8利亚姆韩语 (KO_TERMS + WUWA38LY_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40ko": "鸣潮-4.0韩语 (KO_TERMS + WW40KO_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40ign": "鸣潮-4.0IGN (KO_TERMS + WW40IGN_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40pv": "鸣潮-4.0新地区PV (KO_TERMS + WW40PV_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40main2": "鸣潮-4.0主线第2部分韩语 (KO_TERMS + WW40MAIN2_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40reveal": "鸣潮-4.0新联邦实机 (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40anim": "鸣潮-4.0IGN实机reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40vs": "鸣潮-4.0对原神论战 (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40sp": "鸣潮-4.0前瞻通讯 (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40anna": "鸣潮-4.0安娜直播reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40heart": "鸣潮-4.0沙多里斯主题曲reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-ign": "鸣潮-IGN专访reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40changes": "鸣潮-4.0ChangesEverything reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40here": "鸣潮-4.0HERE WE GO reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40yehaw": "鸣潮-4.0YEE-HAW reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-40cried": "鸣潮-4.0主线第2部分reaction (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-showcase": "鸣潮-全角色战斗演示 (BILINGUAL_TERMS ∪ WWSHOWCASE_TERMS + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "wuwa-ja": "鸣潮-日语 (JA_TERMS + JA_CONTEXT)" + (
                 " + 4.0 先行映像侧车 {} 条（整行覆盖）".format(len(bi_override) if bi_override else 0)
                 if "wuwa40ja" in rerun_active else ""),
             "endo-ja": "终末地-日语 (JA_ENDFIELD_TERMS + JA_ENDFIELD_CONTEXT)",
             # 2026-11-03 新增。故意**不进 info 字典**：本模式没有内置片源，
             #   进了 info 会出现「无片源文件也能一键重跑」的假入口。
             "pgr-ja": "战双-日语 (JA_PGR_TERMS + JA_PGR_CONTEXT)",
             "wwoc": "综合手游OST世界杯 (WWOC_TERMS)",
             "ak": "明日方舟本体 (AK_TERMS + AK_CONTEXT)",
             # 2026-12-18 kukkikaze《The Story of Meeting Lowlight, The Face of Arknights》（525 条终稿侧车）。
             "ak-lowlight": "明日方舟-海猫见面记 (AK_TERMS + AK_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-24 《Vtuber first impressions of Arknights character designs and making a tier list》（2716 条终稿侧车）。
             "ak-vtuber": "明日方舟-VTuber看设计排梯度 (AK_TERMS + AK_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-26 《Vtuber first impressions…》首期（2559 条终稿侧车）。
             "ak-vtuber1": "明日方舟-VTuber看设计排梯度(首期) (AK_TERMS + AK_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-26 明日方舟 危机合约 #5「涤墨作战」620分 韩语实况（891 条终稿侧车）。
             "ak-cc5": "明日方舟-危机合约#5实况 (AK_TERMS + AK_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-26 《I Thought All Gacha Games Were the Same... I Was Wrong》二校（3590 条终稿侧车）。
             "gachasame": "抽卡游戏都一样？二校 (BILINGUAL_TERMS + CONTEXT_MAP + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "ak-ko": "明日方舟-韩语 (AK_KO_TERMS + AK_KO_CONTEXT)",
             # 2026-12-04 新增：OST 人声曲世界杯 64강 2부（ko_zh 版式 + 逐 cue 侧车整行覆盖）
             "ak-ko-zh": "明日方舟-韩语歌词 (AK_KO_TERMS + AK_KO_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-11-03 新增。与 pgr-ja 同规：**不进 info 字典**（无内置片源，
             #   进了会出现「无片源文件也能一键重跑」的假入口）。
             "ak-ja": "明日方舟-日语 (AK_TERMS ∪ AK_JA_TERMS + AK_JA_CONTEXT)",
             "zho": "中文行专属 (ZH_ONLY_TERMS)",
             "endo": "终末地 (ENDFIELD_TERMS)",
             "endo-bi": "终末地-双语 (ENDFIELD_BI_TERMS)",
             # 2026-12-06 新增：终末地「英上中下」倒序双语 + 66 条终稿侧车（--endo17）
             "endo-bi-en": "终末地-英上双语 (ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-07 新增：终末地 1.4 Lady Si / Alleikhreos Boss Themes reaction（480 cue）
             "endo-si": "终末地-祀与阿莱克琉斯 (ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-08 新增：《More Developers Should Learn From Endfield》英文评述片（296 cue）
             "endo-moredev": "终末地-开发者应向终末地学习 (ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-26 新增：终末地 2.0 前瞻问答 reaction《A Bigger, Unfiltered Pre-2.0 Q&A Discussion》（1985 cue）
             "endo-qa": "终末地-2.0前瞻问答 (ENDFIELD_BI_TERMS + ENDFIELD_BI_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             "endo-ko": "终末地-韩语 (ENDFIELD_KO_TERMS)",
             "pgr": "战双帕弥什 (PGR 侧车整行覆盖, {} 条)".format(len(pgr_override) if pgr_override else 0),
             "pgr-en": "战双-英文 (PGR_EN_TERMS + PGR_EN_CONTEXT)",
             "react": "音乐/演唱点评 (REACT_TERMS)",
             "zel": "塞尔达传说 (ZELDA_TERMS)",
             "hsr": "崩坏：星穹铁道 (HSR_TERMS + HSR_CONTEXT)",
             "limbus": "边狱巴士 (LIMBUS_TERMS + LIMBUS_CONTEXT)",
             "ffrs": "最终幻想：共鸣 (FFRS_TERMS + FFRS_CONTEXT)",
             "pbz": "影之刃零 (PBZ_TERMS + PBZ_CONTEXT)",
             "pkm": "宝可梦城镇主题 (POKEMON_TERMS + POKEMON_CONTEXT)",
             "ff14": "最终幻想14 (FF14_TERMS + FF14_CONTEXT)",
             # 2026-11-15 新增。与 pgr-ja 同规：**不进 info 字典**（无内置片源）。
             "ssv": "星之救援者 (SSV_TERMS + SSV_CONTEXT)",
             # 2026-11-18 新增。与 pgr-ja 同规：**不进 info 字典**（无内置片源）。
             "ak-arcaea": "明日方舟-Arcaea (ARCAK_TERMS + ARCAK_CONTEXT)",
             # 2026-11-18 新增。与 pgr-ja 同规：**不进 info 字典**（无内置片源）。
             "tga26": "TGA 2026 游戏大奖 (TGA_TERMS + TGA_CONTEXT)",
             # 2026-11-21 新增：燕云十六声滹沱实机片。与 pgr-ja 同规：**不进 info 字典**（无内置片源）。
             "wwm": "燕云十六声 (WWM_TERMS + WWM_CONTEXT)",
             # 2026-11-21 新增：少前2二周年反应片。与 pgr-ja 同规：**不进 info 字典**（无内置片源）。
             "gfl2": "少女前线2：追放 (GFL2_TERMS + GFL2_CONTEXT)",
             # 2026-12-06 新增：不完全燃烧日语 reaction 完整片（参考行在上、中文行在下）。
             "bnb-ja": "不完全燃烧-日语 (BILINGUAL_TERMS + CONTEXT_MAP)",
             # 2026-12-06 新增：同片重切片 1300 cue 版（中文在上、日语在下，同一套术语口径）。
             "bnb-ja2": "不完全燃烧-日语1300 (BILINGUAL_TERMS + CONTEXT_MAP)",
             # 2026-12-07 新增：重返未来：1999 音乐会「众声漫游夜」韩语反应片（1099 条终稿侧车）。
             "reverse1999": "重返未来：1999-音乐会 (REVERSE1999_TERMS + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-16 新增：《白银之城》第一章「焚尽灰姑娘」1편 韩中双语 reaction（10,056 条终稿侧车）。
             "silver-palace-ko": "白银之城-韩语 (SILVER_PALACE_KO_TERMS + SILVER_PALACE_KO_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-06 忘却前夜 841 cue 英文测评片（中文上/英文下，841 条终稿侧车）。
             "morimens": "忘却前夜 (MORIMENS_TERMS + MORIMENS_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-07 《Too Many Gacha Games》英文评述片（中文上/英文下，362 条终稿侧车）。
             "too-many-gacha": "抽卡游戏泛滥 (TOO_MANY_GACHA_TERMS + TOO_MANY_GACHA_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-12 《Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!》（857 条终稿侧车）。
             "gacha-f2p": "2026 热门抽卡 F2P 友好度排行 (GACHA_F2P_TERMS + GACHA_F2P_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-12 《The Perfect Collab Between Limbus Company and Arknights》（1585 条终稿侧车）。
             "limbus-ak": "边狱公司×明日方舟联动 (LIMBUS_AK_TERMS + LIMBUS_AK_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0),
             # 2026-12-08 《PGR 7th Anniversary Lore Recap》战双七周年剧情回顾（中文上/英文下，410 条终稿侧车）。
             "pgr-7th": "战双-七周年剧情回顾 (PGR7_TERMS + PGR7_CONTEXT + 侧车 {} 条)".format(
                 len(bi_override) if bi_override else 0)}
    extra = (" + 英文行修正(--fix-en)" if fix_en else "")
    if "endoechoes" in rerun_active:
        names["endo-ko"] += " + 终末回响侧车 {} 条（整行覆盖）".format(
            len(bi_override) if bi_override else 0)
    if "arcakamiya" in rerun_active:
        names["ak-arcaea"] += " + 阿米娅 Partner Play 侧车 {} 条".format(
            len(bi_override) if bi_override else 0)
    if "bnbja" in rerun_active:
        names["bnb-ja"] += " + 不完全燃烧侧车 {} 条（整行覆盖）".format(
            len(bi_override) if bi_override else 0)
    if "bnbja2" in rerun_active:
        names["bnb-ja2"] += " + 不完全燃烧1300侧车 {} 条（整行覆盖）".format(
            len(bi_override) if bi_override else 0)
    print("模式:", names[mode] + extra)
    if learned_kb:
        n_conf = len(_learned_terms_for_mode(learned_kb, mode))
        print(f"学习库: {learned_kb}（本模式 confirmed 规则 {n_conf} 条已注入）")
    print("存在术语表错误形式的块:", hits if hits else "无（已统一）")
    if out_path:
        print(f"已写入：{out_path}（{len(rows)} 处文本改动，序号/时间轴/空行/换行/BOM 保持原样）")
    if report_path:
        print(f"报告：{report_path}（{len(rows)} 处文本改动）")



def _dispatch_subcommand(sub, args):
    """解析流式子命令参数并执行。"""
    pos = [a for a in args if not a.startswith("-")]
    opts = {}
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--n" and i + 1 < len(args):
            opts["n"] = int(args[i + 1]); i += 2
        elif a == "--min" and i + 1 < len(args):
            opts["min"] = int(args[i + 1]); i += 2
        elif a == "--fix":
            opts["fix"] = True; i += 1
        elif a == "--quiet":
            opts["quiet"] = True; i += 1
        elif a == "--strict":
            opts["strict"] = True; i += 1
        elif a == "--allow-marker-drop":
            opts["allow_marker_drop"] = True; i += 1
        elif a == "--allow-ref":
            opts["allow_ref"] = True; i += 1
        elif a == "--window" and i + 1 < len(args):
            opts["window"] = int(args[i + 1]); i += 2
        elif a == "--ratio" and i + 1 < len(args):
            opts["ratio"] = float(args[i + 1]); i += 2
        elif a == "--min-ratio" and i + 1 < len(args):
            opts["min_ratio"] = float(args[i + 1]); i += 2
        elif a == "--all":
            opts["all"] = True; i += 1
        elif a == "--fix-style":
            opts["fix-style"] = True; i += 1
        elif a == "--single":
            opts["single"] = True; i += 1
        elif a in ("--drop", "--merge", "--split"):
            opts[a[2:]] = True; i += 1
        elif a in ("--no-drop", "--no-merge", "--no-split"):
            opts[a[5:]] = False; i += 1
        elif a in ("--out", "--compare", "--side", "--letters", "--file", "--width",
                   "--report") and i + 1 < len(args):
            opts[a[2:]] = args[i + 1]; i += 2
        elif a == "--json":
            opts["json"] = True; i += 1
        elif a == "--loose":
            opts["loose"] = True; i += 1
        elif a == "--entities":
            opts["entities"] = True; i += 1
        elif a == "--force":
            # 2026-11-24 learn 单片高置信确认的显式豁免（默认仍要求 count>=2）
            opts["force"] = True; i += 1
        elif a in ("--kb", "--mode", "--learned") and i + 1 < len(args):
            opts[a[2:]] = args[i + 1]; i += 2
        elif a in ("--top", "--min-count") and i + 1 < len(args):
            opts[a[2:].replace("-", "_")] = int(args[i + 1]); i += 2
        elif a in ("--slug", "--snippet", "--json-out") and i + 1 < len(args):
            opts[a[2:].replace("-", "_")] = args[i + 1]; i += 2
        elif a == "--dry-run":
            opts["dry_run"] = True; i += 1
        else:
            i += 1
    if sub == "extract":
        if len(pos) < 2:
            print("用法: extract <src.srt> <cues.tsv>"); return
        _cmd_extract(pos[0], pos[1])
    elif sub in ("detect-mode", "detectmode"):
        if not pos:
            print("用法: detect-mode <src.srt>"); return
        print("DETECT=" + detect_source_mode(pos[0]))
    elif sub == "split":
        if len(pos) < 2:
            print("用法: split <cues.tsv> <outprefix> --n <N>"); return
        _cmd_split(pos[0], pos[1], opts.get("n", 6))
    elif sub == "pair":
        if len(pos) < 2:
            print("用法: pair <seg_X.tsv> <纯文本.txt> [--out calib_X.tsv]"); return
        return _cmd_pair(pos[0], pos[1], opts.get("out"))
    elif sub == "merge":
        if len(pos) < 2 or "out" not in opts:
            print("用法: merge <src.srt> <校准表|目录> --out out.srt [--compare tsv] [--side tsv] [--fix]"); return
        _cmd_merge(pos[0], pos[1], opts["out"], opts.get("compare"), opts.get("side"), opts.get("fix", False))
    elif sub in ("align-audit", "alignaudit"):
        if len(pos) < 2:
            print("用法: align-audit <src.srt> <out.srt> [--window 5] [--ratio 1.45] [--quiet]"); return
        return _cmd_align_audit(pos[0], pos[1], opts.get("window", 5),
                                opts.get("ratio", 1.45), opts.get("min_ratio", 0.45),
                                opts.get("quiet", False), opts.get("strict", False))
    elif sub == "verify":
        if len(pos) < 2:
            print("用法: verify <src.srt> <out.srt> [--allow-marker-drop] [--allow-ref]")
            print("      --allow-ref：豁免参考行归一（--fix-en / 侧车两行式造成的英文行清洗），"
                  "默认仍严格拦截")
            return
        _cmd_verify(pos[0], pos[1], bool(opts.get("allow_marker_drop")),
                    bool(opts.get("allow_ref")))
    elif sub == "compare":
        if len(pos) < 3:
            print("用法: compare <src.srt> <out.srt> <对照.tsv>"); return
        _cmd_compare(pos[0], pos[1], pos[2])
    elif sub == "scan":
        if not pos:
            print("用法: scan <cues.tsv> [--min 2]"); return
        _cmd_scan(pos[0], opts.get("min", 2))
    elif sub in ("scan-split", "scansplit"):
        if not pos:
            print("用法: scan-split <a.srt> [b.srt ...] [--min 1]"); return
        return _cmd_scan_split(pos, opts.get("min", 1))
    elif sub == "missing":
        if len(pos) < 2:
            print("用法: missing <英文参考.srt> <中文.srt> [--mode endo|wuwa] [--file 映射.tsv] [--window 1] [--quiet]")
            print("      漏译体检：英文 cue 有术语而中文 cue 无对应词 → 报疑似漏译（只读，命中退出码 1）")
            print("      --mode wuwa：鸣潮专名表（守岸人/鸣式/残象/残星会/岁主/阿布/新联邦）")
            print("      --window 1：邻接 cue 已译即不算漏译（战斗词跨 cue 断行时用，避免误报）")
            return
        return _cmd_missing(pos[0], pos[1], opts.get("mode"), opts.get("file"),
                            bool(opts.get("quiet")), int(opts.get("window", 0)))
    elif sub == "lint":
        if len(pos) < 2:
            print("用法: lint <cues.tsv> <calib目录|calib_*.tsv>"); return
        _cmd_lint(pos[0], pos[1])
    elif sub == "rewrap":
        if not pos:
            print("用法: rewrap <src.srt> [--out out.srt] [--width 32] [--report md]"); return
        return _cmd_rewrap(pos[0], opts.get("out"), opts.get("width"), opts.get("report"))
    elif sub == "subfix":
        if len(pos) < 2 or "out" not in opts:
            print("用法: subfix <src.srt> <fix.tsv> --out out.srt [--compare tsv] [--side tsv] [--single] [--strict]"); return
        return _cmd_subfix(pos[0], pos[1], opts["out"], opts.get("compare"), opts.get("side"),
                           single=bool(opts.get("single")), strict=bool(opts.get("strict")))
    elif sub == "length":
        if not pos:
            print("用法: length <a.srt> [b.srt ...] [--all]"); return 0
        return _cmd_length(pos, show_all=bool(opts.get("all")))
    elif sub == "flow":
        if not pos:
            print("用法: flow <src.srt> [--out out.srt] [--fix-style]"); return 0
        return _cmd_flow(pos[0], opts.get("out"), bool(opts.get("fix-style")))
    elif sub == "stabilize":
        if not pos:
            print("用法: stabilize <src.srt> [--out out.srt] [--report r.md] "
                  "[--drop] [--merge] [--split] [--no-drop] [--no-merge] [--no-split]")
            print("      SRT cue 级稳定化（对标 FineSub ASR 稳定化层）。不带 --out 只出"
                  "报告（退出码 1＝有候选）；带 --out 才应用显式开启的操作。")
            return 0
        return _cmd_stabilize(pos[0], opts.get("out"), opts.get("report"),
                              bool(opts.get("drop", True)),
                              bool(opts.get("merge", True)),
                              bool(opts.get("split", True)))
    elif sub in ("terms-check", "termscheck", "terms"):
        _cmd_terms_check(pos)
    elif sub == "audit":
        if not pos:
            print("用法: audit <校准后.srt> [--mode bi] [--out 报告.md] [--json] [--loose] [--window N]")
            print("      名词漏校三扫：拉丁残留 / 知识库错形残留 / 同词族一致性。")
            print("      --window N：扫2/3 判「官方名是否已译」时向前后各看 N 条（默认0＝严格逐 cue），")
            print("                 用于消除 ASR 把专名跨 cue 切断造成的误报。")
            print("      退出码 1＝有候选（可当门禁），0＝干净。")
            return 1
        return _cmd_audit(pos[0], normalize_mode(opts.get("mode", "bi")), opts.get("out"),
                          bool(opts.get("json")), loose=bool(opts.get("loose")),
                          window=int(opts.get("window", 0)))

    elif sub == "coldstart":
        if not pos:
            print("用法: coldstart <src.srt> [--mode bi] [--top 40] [--min-count 2] "
                  "[--out 表.tsv] [--json-out 表.json]")
            print("      全新作品侦察：专名覆盖率/多译漂移/中文行拉丁残留 → newgame_score")
            print("      auto>=60 进 AI 种子侦察；ai>=30 建议看表；ignore<30 不入库。只读。")
            return 0
        return _cmd_coldstart(pos[0], mode=normalize_mode(opts.get("mode", "bi")),
                              top=int(opts.get("top", 40)),
                              out=opts.get("out"),
                              json_out=opts.get("json_out"),
                              min_count=int(opts.get("min_count", 1)),
                              kb_path=opts.get("kb"))
    elif sub in ("terms-ingest", "termsingest"):
        if not pos:
            print("用法: terms-ingest <术语卡.json> [--mode bi] [--kb 学习库.json] "
                  "[--slug 作品slug] [--force] [--dry-run] [--snippet 片段.py]")
            print("      AI 种子侦察卡片 → 学习库候选（origin=coldstart）；单文件 count=1 仅 candidate，")
            print("      第二部同作品片源或 --force 才 confirmed。--snippet 输出 BILINGUAL_TERMS 片段。")
            return 0
        return _cmd_terms_ingest(pos[0], kb_path=opts.get("kb", LEARNED_KB_DEFAULT),
                                 mode=normalize_mode(opts.get("mode", "bi")),
                                 slug=opts.get("slug"), force=bool(opts.get("force")),
                                 dry_run=bool(opts.get("dry_run")),
                                 snippet_out=opts.get("snippet"))
    elif sub == "kb-export":
        # --mode：导出该模式的执行口径对象视图（P2-3；AI 校准走这一路）
        _cmd_kb_export(opts.get("out"), as_json=bool(opts.get("json")),
                       mode=opts.get("mode", "") or "")
    elif sub == "kb-lookup":
        if not pos:
            print("用法: kb-lookup <词>"); return
        _cmd_kb_lookup(pos[0])
    elif sub == "kb-lint":
        _cmd_kb_lint()
    elif sub == "learn":
        if len(pos) < 2:
            print("用法: learn <原始.srt> <人工校准.srt> [--mode bi] [--kb 学习库.json] [--force]"); return
        # 2026-11-22 子键化：--mode 经 normalize_mode 归一（旧键 akja/ja/… 仍可解析，
        #   落新键入库；normalize_mode 对 None 安全，learned-* 未传 --mode 时保持 None）。
        # 2026-11-24 --force：单片也允许 confirmed（right 属既有 canonical 时无需 --force）。
        _lm = normalize_mode(opts.get("mode", "bi"))
        _cmd_learn(pos[0], pos[1], opts.get("kb", LEARNED_KB_DEFAULT),
                   mode=_lm, force=bool(opts.get("force")))
    elif sub == "learned-show":
        _cmd_learned_show(opts.get("kb", LEARNED_KB_DEFAULT),
                          mode=normalize_mode(opts.get("mode")))
    elif sub == "learned-promote":
        _cmd_learned_promote(opts.get("kb", LEARNED_KB_DEFAULT),
                             mode=normalize_mode(opts.get("mode")),
                             entities=bool(opts.get("entities", True)))
    elif sub == "learned-reject":
        if not pos:
            print("用法: learned-reject <错形> [--mode bi] [--kb 学习库.json]"); return
        _cmd_learned_reject(pos[0], opts.get("kb", LEARNED_KB_DEFAULT),
                            mode=normalize_mode(opts.get("mode")))
    elif sub == "kb-sync":
        _cmd_kb_sync()
    elif sub == "kb-push":
        _cmd_kb_push(learned=opts.get("learned") or opts.get("kb"),
                     file=opts.get("file"))

