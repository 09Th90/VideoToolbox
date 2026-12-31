# -*- coding: utf-8 -*-
"""校准主引擎 process()

源：subtitle_calib_merged.py L11610-L11977 @ 97d7d463（2026-10-24 冻结快照）
"""
import io
import os
import json
import re
import shutil
import sys
import unicodedata
from .asr import _ref_for_match
from .data.arcak import ARCAK_TERMS
from .data.ark import AK_JA_TERMS, AK_KO_TERMS, AK_TERMS, PGR_EN_TERMS, WWOC_TERMS
from .data.bilingual import BILINGUAL_TERMS, FFRS_TERMS, WORD_MAP
from .data.endfield import ENDFIELD_BI_TERMS, ENDFIELD_KO_TERMS, ENDFIELD_TERMS
from .data.ja import JA_ENDFIELD_TERMS, JA_PGR_TERMS, JA_TERMS, RETIRED_JA_KEYS
from .data.ko import KO_ASR_TERMS, KO_TERMS, RETIRED_KO_KEYS
from .data.limbus import LIMBUS_TERMS
from .data.misc import EN_LINE_TERM_FIXES, FF14_TERMS, HSR_TERMS, POKEMON_TERMS, REACT_TERMS, ZELDA_TERMS, ZH_ONLY_TERMS
from .data.pbz import PBZ_TERMS
from .data.ssv import SSV_TERMS
from .data.tga import TGA_TERMS
from .data.wwm import WWM_TERMS
from .data.gfl2 import GFL2_TERMS
from .learn import _learned_terms_for_mode
from .data.modes import MODE_REGISTRY, WWSHOWCASE_TERMS, normalize_mode
from .modes import DETECT_MIN_HITS, detect_mode_score, endfield_auto_markers
from .replace import _compile_map, _ctx_replace, _replace_report
from .acindex import ModeIndex, replace_serial_ac
from .mention import build_maps, cue_scope, term_apply, ctx_apply, exclude_rollback
from .state import (
    TABLES,
    _CTX_COMPILED_BY_TABLE,
    _CONTEXT_COMPILED, _KO_ASR_CONTEXT_COMPILED,
)
from .text import _KO_HANGUL, _decode_any, split_cue_layout

# 开发版观测接缝（2026-11-24）：features.calibrate.telemetry 在会话开始时安装钩子，
#   默认 None＝零行为改动（零漂移纪律）。monolith 拍平后为顶层全局，外部工作流
#   不设钩子→天然关闭。签名：hook(kind, event, payload_dict)，只读旁路不得抛异常。
TRACE_HOOK = None



def _load_override_tsv(path):
    """读取 序号<TAB>校准后中文 侧车覆盖表 -> {str: text}。行分隔可为 TAB/全角空格。

    P2-5 侧车签名：文件可带一行注释头（非数字开头，本解析器天然跳过）：
        #SIDECAR cues=251 first=1 last=251
    头里声明的是**该侧车自身**的条数/首末序号。解析后若与实得条目不符（截断、
    拷了别片侧车的头、手改漏更），说明侧车本身损坏 → 整份拒用并告警，绝不静默
    用半份终稿去覆盖全片。无头的老侧车照旧读（兼容 2026-11-24 之前的 13 份）。
    """
    over = {}
    if not os.path.exists(path):
        return over
    declared = None
    for ln in _decode_any(open(path, "rb").read()).splitlines():
        ln = ln.strip("\ufeff").rstrip("\r")
        if ln.lstrip().startswith("#"):
            m = re.search(r"\bcues=(\d+)\s+first=(\d+)\s+last=(\d+)", ln)
            if m:
                declared = tuple(int(x) for x in m.groups())
            continue
        m = re.match(r"(\d+)", ln)
        if not m:
            continue
        txt = ln[m.end():].lstrip("\t \u3000\u3000").strip()
        if txt:
            # 2026-11-29：侧车值支持字面 "\n" 转义（纯英文补译块需把原首行并进覆盖值，
            #   如 "啊。啊。\nA." 写入后展开为「中文行 + 保留的原英文行」，实现补译不增行）。
            #   中文终稿不含反斜杠转义；旧侧车（ww38tell_great_story 等）未注册，不受影响。
            txt = txt.replace("\\n", "\n")
            over[m.group(1)] = txt
    if declared is not None and over:
        parsed = _sidecar_signature(over)
        if tuple(parsed) != tuple(declared):
            print(f"⚠ 侧车签名不符，已拒用 {path}：声明 cues/first/last="
                  f"{declared}，实得 {tuple(parsed)}")
            return {}
    return over


def _sidecar_signature(over):
    """侧车签名 = (条数, 首序号, 末序号)；空表 → (0, 0, 0)。"""
    if not over:
        return (0, 0, 0)
    nums = [int(k) for k in over if str(k).isdigit()]
    return (len(nums), min(nums), max(nums))


def _srt_signature(lines):
    """片源签名 = (cue 条数, 首序号, 末序号)，判据与主循环的 cue 切分一致。"""
    nums, i, n = [], 0, len(lines)
    while i < n:
        s = lines[i].strip()
        if s.isdigit() and (i == 0 or lines[i - 1].strip() == "") \
                and i + 1 < n and "-->" in lines[i + 1]:
            nums.append(int(s))
            i += 2
            continue
        i += 1
    if not nums:
        return (0, 0, 0)
    return (len(nums), min(nums), max(nums))


def _sidecar_fits(sig, src_sig):
    """侧车能否套用本片：首末序号必须落在片源序号范围内、条数不超过片源 cue 数。

    侧车允许是**部分覆盖**（如 ww38 / ww38j / ww40ja 只收需要改的 cue 子集），
    所以不要求条数等于片源 cue 数；但范围越界＝显然配错片（另一片的序号区间），
    一律跳过并告警，避免静默错覆盖（P2-5 2026-11-24）。
    """
    if not sig or not sig[0]:
        return True
    if not src_sig or not src_sig[0]:
        return True
    _n, first, last = sig
    _sn, sfirst, slast = src_sig
    return first >= sfirst and last <= slast and _n <= _sn



def _restore_override_prefix(old, new):
    """侧车整行覆盖时保留原行的 >> 前缀形态（'>> ' / '>>' / 无前缀）。

    2026-11-19 鸣潮 3.8 终章片（--wuwa38h）：481 条旁白带 >>，侧车不必重复写前缀，
    由被覆盖行的原形态决定补法；若侧车自带前缀先剥离，避免生成 '>> >> xxx'。
    """
    if new.startswith(">> "):
        new = new[3:]
    elif new.startswith(">>"):
        new = new[2:]
    if old.startswith(">> "):
        return ">> " + new
    if old.startswith(">>"):
        return ">>" + new
    return new


def _resolve_terms(mode):
    """按注册表解析模式术语表。ak-ja=AK_TERMS∪AK_JA_TERMS 合并表、pgr=空表为特例；
    未知模式落 BILINGUAL_TERMS（与原 else 分支一致）。表对象取自 state.TABLES。"""
    spec = MODE_REGISTRY.get(mode)
    tname = spec["terms"] if spec else "BILINGUAL_TERMS"
    if tname == "__AKJA_MERGE__":
        # 合并而非链式跑两遍：两遍会让第一遍产出被第二遍短键二次命中；
        # 合并成一张表后由 _compile_map 键长降序单遍扫描兜住（同名键以 AK_JA_TERMS 为准）。
        merged = dict(AK_TERMS)
        merged.update(AK_JA_TERMS)
        return merged
    if tname == "__WWSHOWCASE_MERGE__":
        # 2026-11-29 鸣潮全角色战斗演示片：bi 全量专名表 + 本片增量错形表（同名键同值，
        #   增量表只含本片专用错形，绝不并入 BILINGUAL_TERMS 影响其它片源）。
        merged = dict(BILINGUAL_TERMS)
        merged.update(WWSHOWCASE_TERMS)
        return merged
    if tname == "__EMPTY__":
        return {}
    if not tname:
        return BILINGUAL_TERMS
    return TABLES[tname]


# 版式分发（P2-1，2026-11-24）：集合/开关全部由 data/modes.MODE_REGISTRY 的
#   layout + layers 派生，引擎不再持有任何硬编码模式名单（原先 4 个集合已删）。
#   新增一个片源模式 = 注册表加一条（layout/layers/markers/sidecar 四字段），引擎自动走对路径。
_SPECIAL_MODES = {m for m, e in MODE_REGISTRY.items() if e["layout"] != "first_zh"}
_FIRST_ZH_MODES = {m for m, e in MODE_REGISTRY.items() if e["layout"] == "first_zh"}
_FIRST_ZH_EXCLUDE = {m for m, e in MODE_REGISTRY.items()
                     if e["layout"] == "first_zh" and "exclude" in e["layers"]}
_FIRST_ZH_OVERRIDE = {m for m, e in MODE_REGISTRY.items()
                      if e["layout"] == "first_zh" and "override:bi" in e["layers"]}
_LAYOUT_BY_MODE = {m: e["layout"] for m, e in MODE_REGISTRY.items()}
_LAYERS_BY_MODE = {m: frozenset(e["layers"]) for m, e in MODE_REGISTRY.items()}
_DEFAULT_LAYOUT = MODE_REGISTRY["bi"]["layout"]
_DEFAULT_LAYERS = frozenset(MODE_REGISTRY["bi"]["layers"])


def _layout_of(mode):
    """(layout, layers)：注册表派生；未知模式按 bi 版式兜底（与原 else 分支一致）。"""
    return (_LAYOUT_BY_MODE.get(mode, _DEFAULT_LAYOUT),
            _LAYERS_BY_MODE.get(mode, _DEFAULT_LAYERS))


def _override_slot(layers):
    """侧车覆盖槽：'bi' / 'ko' / 'pgr' / None（layers 里唯一的 override:* token）。"""
    for x in layers:
        if x.startswith("override:"):
            return x.split(":", 1)[1]
    return None


# 语境表名 → 预编译缓存（由 state._CTX_COMPILE_SPEC 派生，取代原先手工字典：
#   手写表漏登记一个表名就会静默返回 []，语境层整片失效且无告警）。
_COMPILED_BY_CTX = _CTX_COMPILED_BY_TABLE


def _first_zh_ctx(mode):
    """首中文行模式的语境缓存（注册表 ctx 字段查表；None/无槽 → 空表，即纯术语替换）。"""
    return _COMPILED_BY_CTX.get(MODE_REGISTRY[mode]["ctx"]) or []


#: 证据包收集器（P2-6 2026-11-24）：process(evidence_path=…) 时指向一个 list，
#: 逐条记录 [(wrong, right, 来源, ctx命中)]；None＝零开销（不收集、不分配）。
_EVIDENCE = None


def _span(prev, cur):
    """最小差异区间 (旧片段, 新片段)：先削公共前缀、再削公共后缀（O(n)，无 difflib 开销）。"""
    p = 0
    n, m = len(prev), len(cur)
    while p < n and p < m and prev[p] == cur[p]:
        p += 1
    s = 0
    while s < n - p and s < m - p and prev[n - 1 - s] == cur[m - 1 - s]:
        s += 1
    return prev[p:n - s], cur[p:m - s]


def _evidence_add(num, old, new, ref, spans):
    """把 (num, 每层差异) 追加进当前证据包；spans=[(label, 层后文本, ctx命中)]。"""
    rec = _EVIDENCE
    if rec is None:
        return
    prev = old
    for label, cur, ctx_hit in spans:
        if cur == prev:
            continue
        w, r = _span(prev, cur)
        if w or r:
            rec.append({"num": str(num), "wrong": w, "right": r,
                        "src": label, "ctx": bool(ctx_hit), "ref": ref})
        prev = cur


def _row(rows, num, old, new, ref, src="term", ctx=False, record=True):
    """记一条改动词（报告行 + 证据包）：src=规则来源标签，ctx=该行是否命中语境规则。

    record=False 用于已逐层归因（_evidence_add）的分支，避免同一改动记两遍。
    """
    rows.append((num, old, new, ref))
    rec = _EVIDENCE
    if rec is not None and record:
        w, r = _span(old, new)
        if w or r:
            rec.append({"num": str(num), "wrong": w, "right": r,
                        "src": src, "ctx": bool(ctx), "ref": ref})


def _calib_first_zh(old, ref_m, ctx_compiled, term_idx, hits,
                    num, ref, out, zh_idx, rows,
                    ref_idx=None, text_count=0,
                    exclude=False, bi_override=None, bi_override_preserve=False,
                    R=None, skip=None):
    """规则「首中文行」版式：术语替换 + 语境锚定（ref_m）+ 可选 EXCLUDE 回滚 + 可选侧车覆盖。

    统一 react/hsr/ff14/pkm/limbus/ffrs/pbz/ssv/tga26/wwoc/pgr-en/zel/wuwa-ja/endo-ja/pgr-ja/
    ak-ja/ak-ko/wwm/gfl2/zho/endo-bi/endo-ko 等模式（仅 ctx 缓存与 exclude/override 旗标不同）。
    侧车命中即整行覆盖（不叠加术语表）；否则术语+ctx，exclude 模式再按参考行回滚高歧义词。
    M3-4：R/skip 为对象级 scoping（默认 None=完全现状）；启用时 ctx 按对象集 scope、EXCLUDE 预跳过。
    2026-12-07：与 bilingual 版式对齐，侧车值允许「中文\\n参考行」两行式；仅当本 cue 恰有
    1 中文行 + 1 参考行时生效（首行覆盖中文、次行覆盖参考行），用于把英文 ASR 残形与中文终稿
    一并钉死，复跑逐字节一致。
    """
    new_ref = None
    if bi_override and str(num) in bi_override:
        new = bi_override[str(num)]
        if "\n" in new and text_count == 2:
            _p = new.split("\n")
            if len(_p) == 2:
                new, new_ref = _p[0], _p[1]
        if bi_override_preserve:
            new = _restore_override_prefix(old, new)
        src, ctx_hit, steps = "override:bi", False, None
    else:
        t1 = term_apply(old, term_idx, hits, skip or frozenset())
        t2, _used, _blk = ctx_apply(t1, ctx_compiled, ref_m, R, skip or frozenset())
        t3 = exclude_rollback(t2, old, ref_m, hits, skip) if exclude else t2
        new = t3
        src, ctx_hit, steps = "term", _used > 0, [
            ("term", t1, False), ("ctx", t2, _used > 0), ("exclude", t3, False)]
    if new != old:
        if steps is not None:
            _evidence_add(num, old, new, ref, steps)
        _row(rows, num, old, new, ref, src, ctx_hit, record=(steps is None))
        out[zh_idx] = new
    if new_ref is not None and ref_idx is not None and out[ref_idx] != new_ref:
        _row(rows, num, out[ref_idx], new_ref, ref, "fix_en")
        out[ref_idx] = new_ref


def process(path, out_path=None, report_path=None, mode="bi",
            fix_en=False, pgr_override=None, learned_kb=None, bi_override=None,
            bi_override_preserve=False, ko_override=None, ko_override_preserve=False,
            zh_first=False, evidence_path=None):
    """对 SRT 校准。返回 (改动行rows, 术语命中hits)。
      zh_first=True 强制「首文本行=中文、其余=参考行」，供版式已知的双语片源
                  跳过语言探测（2026-11-21 全短片片：英文参考行 "Jan。" 含全角句号，
                  被 _split_cue_text 的纯拉丁中文行兜底误判成中文，导致侧车写错行）。
      mode="bi"   双语模式：BILINGUAL_TERMS + CONTEXT_MAP + WORD_MAP 改首中文行。
      mode="wuwa-ko"  韩语模式：KO_TERMS 统一中文行术语。
      mode="wuwa-40ko" 韩语原声·鸣潮 4.0 新联邦 PV：KO_TERMS + WW40KO_CONTEXT，
                  命中侧车时整行覆盖（侧车已是终稿，含 >> 前缀）。
      mode="wuwa-40ign" 韩语原声·鸣潮 4.0 IGN 实机演示：KO_TERMS + WW40IGN_CONTEXT，
                  与 wuwa-40ko 同构；侧车 162 条为终稿，命中即整行覆盖。
      mode="wuwa-ja"  日语模式：JA_TERMS + JA_CONTEXT（日语参考行佐证）统一中文行术语。
      mode="endo" 终末地模式：ENDFIELD_TERMS 统一全部文本行。
      mode="ak"   明日方舟本体模式：AK_TERMS + AK_CONTEXT（英文参考行佐证）统一**全部**中文行。
                  2026-10-14 起：谷翻片「中文2行+英文2行」结构下逐行校准全部含汉字行，
                  ctx 锚点=该 cue 全部英文行拼接（规整空白）；不含汉字的文本行一律不动。
      mode="endo-ja"  日语原声·终末地：JA_ENDFIELD_TERMS + JA_ENDFIELD_CONTEXT（日语行佐证）。
      mode="pgr-ja" 日语原声·战双（联动朗读直播片）：JA_PGR_TERMS + JA_PGR_CONTEXT。
                  这类片**中文是原文、日语是日服译本**，参考行是日语所以不进 fix_en 允许集。
      mode="ak-ja" 日语原声·明日方舟：terms = AK_TERMS ∪ AK_JA_TERMS（合并后单次编译、
                  长键降序单遍扫描），只改首中文行，AK_JA_CONTEXT 用**日语参考行**佐证。
                  2026-11-03 新增（奈渡ナオト《明日方舟》首播 3856 cue / 每 cue 恰 2 行）。
                  与 --ak 的分工：AK_TERMS 只收会在**英语原声片**出现的错形；日语向错形
                  （音译串/同音汉字误听/旧字体直搬）进 AK_JA_TERMS；正常中文词的官方名
                  （天灾->斯卡蒂、标志->逻各斯、喇叭->号角、团聚->整合运动…）一律只做
                  语境锚定，绝不进任何裸键表。
      mode="zho"  中文行专属模式：ZH_ONLY_TERMS 只改首中文行英文噪音（不动英文/参考行）。
      fix_en=True   双语版式模式（bi / ff14）下用 EN_ASR_SPLIT_FIXES + EN_LINE_TERM_FIXES
                    修正英文/参考行（默认不动）。2026-11-01 起 --ff14 也可搭配 --fix-en。
    参考行锚定（CONTEXT/EXCLUDE）一律先经 _ref_for_match 规整（ASR 断词容错），
    但默认输出的参考行保持原样，只有 fix_en=True 才写回。
    """
    # 2026-11-22 子键化：入口统一归一（旧键 akja/ja/jpe/… 与别名 → 新「游戏-细类」子键；
    #   registry 键原样返回，未知键原样透传由下方 else 兜底 bi）。下游所有分支只比较新键。
    _raw_mode = mode
    global _EVIDENCE
    _EVIDENCE = [] if evidence_path else None
    mode = normalize_mode(mode)
    terms = _resolve_terms(mode)
    # P2-1 图层驱动：版式 + 图层 + 侧车槽一次性判定，后续分支只读这三个局部量，
    #   不再按模式名逐个比较（新增模式只需注册表一条）。
    _layout, _layers = _layout_of(mode)
    _ov_slot = _override_slot(_layers)
    _ov = {"bi": bi_override, "ko": ko_override, "pgr": pgr_override}.get(_ov_slot)
    if TRACE_HOOK:
        TRACE_HOOK("direction", "mode_resolved",
                   {"raw_mode": _raw_mode, "mode": mode, "terms": len(terms),
                    "fix_en": fix_en, "zh_first": zh_first,
                    "bi_override": len(bi_override or {}),
                    "ko_override": len(ko_override or {}),
                    "pgr_override": len(pgr_override or {})})
    # 学习系统注入：confirmed 规则并入本模式术语表（与既有键冲突时跳过并告警）
    if learned_kb:
        lt = _learned_terms_for_mode(learned_kb, mode)
        if lt:
            terms = dict(terms)
            skipped = 0
            for w, r in lt.items():
                if w in terms and terms[w] != r:
                    skipped += 1
                    continue
                terms.setdefault(w, r)
            if skipped:
                print(f"⚠ {skipped} 条学习规则与既有术语表目标冲突，已跳过"
                      f"（learned-show 查看，人工裁决）")
            if TRACE_HOOK:
                TRACE_HOOK("direction", "learned_injected",
                           {"mode": mode, "injected": len(lt) - skipped,
                            "skipped": skipped})
    # 2026-10-06 危险裸键闸门：RETIRED_KO_KEYS 无论来自静态表、learned_kb 还是
    #   applied.json 注入，一律在编译前剔除（保证"信信→辛夷"等已下线键绝不误伤）。
    if mode in ("wuwa-ko", "wuwa-40ko", "wuwa-40ign", "wuwa-40pv") and any(k in terms for k in RETIRED_KO_KEYS):
        _n0 = len(terms)
        terms = {k: v for k, v in terms.items() if k not in RETIRED_KO_KEYS}
        if TRACE_HOOK:
            TRACE_HOOK("direction", "retired_gate",
                       {"mode": mode, "removed": _n0 - len(terms)})
    # 2026-10-14 日语同款闸门：'笛卡尔' 会在运行期被 applied.json 复活，必须一并剔除，
    #   否则它抢跑 Entity("卡提希娅") 的 ctx（笛卡尔西亚 -> 卡提希娅西亚）。
    if mode == "wuwa-ja" and any(k in terms for k in RETIRED_JA_KEYS):
        _n0 = len(terms)
        terms = {k: v for k, v in terms.items() if k not in RETIRED_JA_KEYS}
        if TRACE_HOOK:
            TRACE_HOOK("direction", "retired_gate",
                       {"mode": mode, "removed": _n0 - len(terms)})
    # 术语表经 ModeIndex 组装 AC 自动机（term_idx，见下），逐行替换走 replace_serial_ac 预筛串行。
    word_pairs, word_chars = _compile_map(WORD_MAP)
    enfix_pairs, enfix_chars = _compile_map(EN_LINE_TERM_FIXES)

    raw = open(path, "rb").read()
    crlf = b"\r\n" in raw
    bom = raw.startswith(b"\xef\xbb\xbf")
    norm = _decode_any(raw).replace("\r\n", "\n").replace("\r", "\n")
    lines = norm.split("\n")
    if TRACE_HOOK:
        TRACE_HOOK("data", "srt_read", {"path": path, "bytes": len(raw),
                                        "crlf": crlf, "bom": bom,
                                        "lines": len(lines)})
    out = list(lines)

    # 侧车签名校验（P2-5 2026-11-24）：侧车的首末序号必须落在本片 cue 序号区间内、
    #   条数不得超过本片 cue 数。侧车可以是部分覆盖（ww38/ww38j/ww40ja 只收需改
    #   cue 子集），故不强制条数相等；但范围越界＝显然配错片（另一片的序号区间），
    #   静默错覆盖比不覆盖更糟 → 告警并跳过该侧车。
    if bi_override or ko_override or pgr_override:
        _src_sig = _srt_signature(lines)

        def _vet(_ov, _label):
            """签名越界则返回 True（该侧车应跳过），并打印告警。"""
            if not _ov:
                return False
            _sig = _sidecar_signature(_ov)
            if _sidecar_fits(_sig, _src_sig):
                return False
            print("⚠ 侧车签名越界（%s）：侧车 cues/first/last=%s，片源=%s → 跳过该侧车"
                  % (_label, _sig, _src_sig))
            if TRACE_HOOK:
                TRACE_HOOK("data", "sidecar_skipped",
                           {"slot": _label, "sidecar": _sig, "source": _src_sig})
            return True

        if _vet(bi_override, "bi"):
            bi_override = None
        if _vet(ko_override, "ko"):
            ko_override = None
        if _vet(pgr_override, "pgr"):
            pgr_override = None
    # 片源自适应（2026-10-07）：bi 版式自动识别终末地双语片源并并入其术语表。
    #   不加这段，流水线/GUI 默认（都不传片源模式）对本类片源一处不改。
    #   P2-1：开关改由注册表图层 auto_terms 驱动（目前只有 bi 声明）。
    if "auto_terms" in _layers and os.environ.get("VT_NO_AUTO_TERMS", "") != "1":
        _mk = endfield_auto_markers(lines)
        # P2-5：与 detect_source_mode 同一张 markers 打分表，不再各写一套 ≥2 判据。
        _top = detect_mode_score(lines)
        _hit_top = bool(_top) and _top[0][1] == "endo-bi" \
            and _top[0][0] >= DETECT_MIN_HITS
        if _hit_top:
            _merged = dict(terms)
            for _w, _r in ENDFIELD_BI_TERMS.items():
                _merged.setdefault(_w, _r)
            terms = _merged
        # 2026-12-02：原先无论命中与否都打印「已并入」，会让人工核验误判（本片 0 命中仍报并入）。
        if _hit_top:
            print("片源自适应：检测到终末地双语片源（特征词 %d 个：%s）→ 已并入 ENDFIELD_BI_TERMS"
                  % (len(_mk), "、".join(_mk[:6])))
        else:
            print("片源自适应：未命中终末地特征词（%d 个），保持当前术语表" % len(_mk))
        if TRACE_HOOK:
            TRACE_HOOK("direction", "auto_terms",
                       {"markers": len(_mk), "merged": len(ENDFIELD_BI_TERMS)})

    # M2 对象索引：AC 预筛串行等价替换（replace_serial_ac 与 _replace_report 逐字节+hits 等价，
    #   级联回退保零漂移）。term_idx 用最终 terms（含学习注入/retired 闸门/片源自适应）。
    term_idx = ModeIndex(mode, terms)
    # M3-4 对象级 mention 索引（ref en/ja/ko+aliases / zh 合法形∪错形）；scoping 仅多目标 ref 触发。
    mention_maps = build_maps(mode)
    if TRACE_HOOK:
        TRACE_HOOK("direction", "index_built",
                   {"mode": mode, "terms": len(terms),
                    "mention_maps": bool(mention_maps)})
    hits, rows = {}, []
    i, n = 0, len(lines)
    while i < n:
        s = lines[i].strip()
        if s.isdigit() and (i == 0 or lines[i - 1].strip() == ""):
            j = i + 1
            if j < n and "-->" in lines[j]:
                kk = j + 1
                while kk < n and lines[kk].strip() != "":
                    kk += 1
                if kk - 1 >= j + 1:            # 存在文本行
                    num = int(s)
                    # 2026-10-23：按语言定位中文行/参考行，兼容「英文在上、中文在下」
                    # 的双语片源。此前固定取首文本行，会把英文参考行当中文改。
                    text_tis = list(range(j + 1, kk))
                    if _layout == "ref_first" and len(text_tis) >= 2:
                        # 2026-12-06 日语原声片（参考行在上、中文行在下）：
                        #   显式按位置取末文本行为中文行，避免纯汉字日语行（无假名）
                        #   被字符集判成中文行，侧车覆盖写错行。
                        zh_pos, ref_pos = [len(text_tis) - 1], list(range(len(text_tis) - 1))
                    elif zh_first and len(text_tis) >= 2:
                        zh_pos, ref_pos = [0], list(range(1, len(text_tis)))
                    else:
                        zh_pos, ref_pos = split_cue_layout([lines[ti] for ti in text_tis])
                    zh_idx = text_tis[zh_pos[0]] if zh_pos else j + 1
                    ref = lines[text_tis[ref_pos[-1]]] if ref_pos else lines[kk - 1]
                    if _layout != "endo_zh" and kk - 1 == j + 1:
                        # 单文本行 cue：该行即参考行（无独立中文行）。
                        # 例外（2026-10-12）：--ko 纯韩语片源（韩国主播直播 ASR，每 cue
                        # 单行韩语）——该行含谚文即应用 KO_ASR 层（韩语错形→官方韩语），
                        # 否则整块跳过，防止把术语替换误写到参考/英文行上。
                        only = lines[j + 1]
                        if ("override_single" in _layers and _ov_slot == "bi"
                                and _ov and str(num) in _ov):
                            # 2026-12-26：单文本行 cue 的侧车覆盖（ak-cc5 #876 原行仅「うん。」，
                            #   终稿补译成中文「嗯。」仍保持三行结构）。仅显式声明
                            #   override_single 的模式启用，不影响其它模式的单行跳过口径。
                            new = _ov[str(num)]
                            if "\n" in new:
                                new = new.split("\n", 1)[0]
                            if bi_override_preserve:
                                new = _restore_override_prefix(only, new)
                            if new != only:
                                _row(rows, num, only, new, only, "override:bi")
                                out[j + 1] = new
                            i = kk
                            continue
                        if _layout == "ko_zh" and _KO_HANGUL.search(only):
                            # 2026-12-08：单文本行 cue 的侧车覆盖（3.8 利亚姆段 #199 原缺中文行＝漏译，
                            #   源块只有「序号/时间轴/韩语」三行）。侧车值为终稿全文；含 "\n" 时
                            #   首段写中文、次段保留原参考行，实现「补译不丢原文」的结构补齐。
                            if (_ov_slot == "ko" and ko_override
                                    and str(num) in ko_override):
                                new = ko_override[str(num)]
                                if new != only:
                                    _row(rows, num, only, new, only, "override:ko")
                                    out[j + 1] = new
                                i = kk
                                continue
                            if "_ko_asr_pairs" not in dir():
                                _ko_asr_pairs, _ko_asr_chars = _compile_map(KO_ASR_TERMS)
                            new = _replace_report(only, _ko_asr_pairs, _ko_asr_chars, hits)
                            for crx, wrong, right in _KO_ASR_CONTEXT_COMPILED:
                                if wrong in new and crx.search(new):
                                    new = _ctx_replace(new, wrong, right)
                            if new != only:
                                _row(rows, num, only, new, only, "ko_asr")
                                out[j + 1] = new
                        i = kk
                        continue
                    if not zh_pos:
                        # 多文本行且无法识别中文行（全拉丁/全参考行）：绝不写参考行。
                        # 例外：声明了 override_nocjk 图层的模式（bi/--wuwa40ja/4.0 韩语三条）
                        #   对侧车显式指定的 cue 允许整行覆盖——
                        #   4.0 韩语片 #8/#241 原行是拉丁残片（Subde / Dream），
                        #   4.0 日语片 #487/#1012/#1065/#1074 原行是纯拉丁/纯数字（无 CJK，
                        #   识别不出中文行），人工终稿已改成中文，若不特判会被这里整块跳过。
                        if "override_nocjk" in _layers and _ov:
                            preserve = (bi_override_preserve if mode == "bi"
                                        else ko_override_preserve)
                            if str(num) in _ov:
                                # 2026-11-25：ko_zh 韩语片的中文行在下（本片倒置 0 例），
                                #   覆盖点一律取末文本行；否则纯拉丁残片（Ppongi/Ana/Ys、
                                #   纯数字 160/18/10）会被写到上方原文行，造成行序错乱。
                                _target = text_tis[-1] if _layout == "ko_zh" else zh_idx
                                old0 = lines[_target]
                                new = _ov[str(num)]
                                _new_ref = None
                                if "\n" in new and len(text_tis) == 2:
                                    _p = new.split("\n")
                                    if len(_p) == 2:
                                        new, _new_ref = _p[0], _p[1]
                                if preserve:
                                    new = _restore_override_prefix(old0, new)
                                if new != old0:
                                    _row(rows, num, old0, new, ref, "override:nocjk")
                                    out[_target] = new
                                if _new_ref is not None:
                                    _ri = [t for t in text_tis if t != _target][0]
                                    if out[_ri] != _new_ref:
                                        _row(rows, num, out[_ri], _new_ref, ref, "fix_en")
                                        out[_ri] = _new_ref
                        i = kk
                        continue
                    old = lines[zh_idx]
                    if fix_en and "fix_en" in _layers:  # --fix-en：修正英文/参考行术语（双语版式模式）
                        for ti in [text_tis[p] for p in ref_pos]:
                            eold = out[ti]
                            e1 = _ref_for_match(eold)     # 先修 ASR 断词/粘连，再修术语
                            enew = _replace_report(e1, enfix_pairs, enfix_chars, hits)
                            if enew != eold:
                                _row(rows, num, eold, enew, eold, "fix_en")
                                out[ti] = enew
                        if ref_pos:               # 上下文匹配/ERROR 翻译改用修正后参考行
                            ref = " ".join(out[text_tis[p]] for p in ref_pos)
                    # 锚定匹配用参考行（断词/误听容错）：输出仍用 ref，结构零改动
                    ref_m = _ref_for_match(ref)
                    if _layout == "sidecar" and pgr_override and str(num) in pgr_override:
                        # PGR 模式：侧车整行覆盖（校准后中文已是终稿，不再叠加术语表）
                        new = pgr_override[str(num)]
                        if new != old:
                            _row(rows, num, old, new, ref, "override:pgr")
                            out[zh_idx] = new
                    elif _layout in ("first_zh", "ref_first"):
                        # 规则「首中文行」/「末中文行」版式统一路径（ctx/exclude/override 由注册表图层驱动）
                        # M3-4：对象级 scoping（仅多目标 ref 触发；单目标 R=None=完全现状）
                        _R, _skip = cue_scope(mention_maps, old, ref_m)
                        _ref_idx = None
                        if len(text_tis) == 2:
                            _ref_idx = [t for t in text_tis if t != zh_idx][0]
                        _calib_first_zh(old, ref_m, _first_zh_ctx(mode), term_idx,
                                        hits, num, ref, out, zh_idx, rows,
                                        ref_idx=_ref_idx, text_count=len(text_tis),
                                        exclude="exclude" in _layers,
                                        bi_override=_ov if _ov_slot == "bi" else None,
                                        bi_override_preserve=bi_override_preserve,
                                        R=_R, skip=_skip)
                    elif _layout == "ko_zh":       # 韩语原声·鸣潮：KO_TERMS + 本模式语境表 校准**全部中文行**
                        # 2026-10-06 修复（梦州 4장4막 二次校准定位的根因）：谷翻反应片每 cue
                        #   常见「中文 2 行 + 谚文 2 行」结构。旧实现只改首文本行、锚点只取末行
                        #   谚文 → ①第二中文行整片漏校（该批 112 处残留 111 处在第二行）；
                        #   ②ctx 锚点落在非末行谚文时失效（방랑자/수호신/혈령/만상 等 355 处漏校）。
                        #   现按“含谚文=参考行”划分：中文区全部行过术语表+ctx；锚点与中文行
                        #   **逐行配对**（zh_i↔kr_i，谷翻分句顺序一致；行数不齐时回退为整 cue
                        #   谚文拼接），从根上避免 성격/캐릭터 混在一个 cue 时的跨句误伤
                        #   （v1 报告回滚点 cue 497）。谚文参考行仍一字不动（结构零改动不变）。
                        zh_tis = ([text_tis[0]] if zh_first and len(text_tis) >= 2
                                  else [ti for ti in range(j + 1, kk) if not _KO_HANGUL.search(lines[ti])])
                        kr_tis = (list(text_tis[1:]) if zh_first and len(text_tis) >= 2
                                  else [ti for ti in range(j + 1, kk) if _KO_HANGUL.search(lines[ti])])
                        if not zh_tis and kr_tis:
                            # 纯韩语片源（2026-10-12 新增）：每 cue 全部文本行都含谚文
                            # （韩国主播直播 ASR 等），旧表键全是中文错形无法命中。
                            # 4.0 韩语片 #154 原行两行都是「얜」，人工终稿把首行改成
                            # 「她」；侧车命中时先整行覆盖首行，再走 KO_ASR/continue。
                            if (_ov_slot == "ko" and ko_override
                                    and str(num) in ko_override):
                                # 2026-11-25：多行 cue 的中文行在下（本片韩上中下 8804/8934、
                                #   倒置 0 例），覆盖点取末文本行；单行 cue 仍为该行。
                                _t0 = text_tis[-1]
                                old0 = lines[_t0]
                                new = ko_override[str(num)]
                                if ko_override_preserve:
                                    new = _restore_override_prefix(old0, new)
                                if new != old0:
                                    _row(rows, num, old0, new, ref, "override:ko")
                                    out[_t0] = new
                                i = kk
                                continue
                            # 对韩语行应用 KO_ASR_TERMS(韩语错形→官方韩语) + KO_ASR_CONTEXT
                            # （锚定对象 = 行自身）。双语片源 zh_tis 非空，不进本分支。
                            if "_ko_asr_pairs" not in dir():
                                _ko_asr_pairs, _ko_asr_chars = _compile_map(KO_ASR_TERMS)
                            for ti in kr_tis:
                                lold = lines[ti]
                                new = _replace_report(lold, _ko_asr_pairs, _ko_asr_chars, hits)
                                for crx, wrong, right in _KO_ASR_CONTEXT_COMPILED:
                                    if wrong in new and crx.search(new):
                                        new = _ctx_replace(new, wrong, right)
                                if new != lold:
                                    _row(rows, num, lold, new, ref, "ko_asr")
                                    out[ti] = new
                            i = kk
                            continue
                        kr_all = " ".join(_ref_for_match(lines[ti]) for ti in kr_tis)
                        # P2-1：语境表由注册表 ctx 字段查缓存（wuwa-ko→KO_CONTEXT、
                        #   4.0 三条→WW40*_CONTEXT），不再在此按模式名硬编码选表。
                        ctx_compiled = _first_zh_ctx(mode)
                        for zi, ti in enumerate(zh_tis):
                            if len(zh_tis) == len(kr_tis):
                                anchor = _ref_for_match(lines[kr_tis[zi]])   # 逐行配对佐证
                            else:
                                anchor = kr_all                              # 行数不齐回退拼接
                            lold = lines[ti]
                            _steps, _src, _ctx_hit = None, "term", False
                            # 2026-12-08：覆盖点补「本 cue 唯一中文行」判据。原只按 ti==text_tis[-1]
                            #   （末文本行）取，仅在「韩上中下」版式成立；3.8 利亚姆段片源为
                            #   **中上韩下**（202/202 例），末文本行恒为谚文、永不等于 ti →
                            #   侧车 202 条全不生效、整片退化成术语表替换。单中文行时行号唯一，
                            #   取哪一行都无歧义；多中文行仍按末行（原行为零变化）。
                            if (_ov_slot == "ko" and ko_override
                                    and (ti == text_tis[-1] or len(zh_tis) == 1)
                                    and str(num) in ko_override):
                                # 4.0 侧车：命中即整行覆盖，不叠加术语表（终稿可能刻意保留
                                #   拉丁名/口语重复/断句）；侧车已是终稿，含原行 >> 前缀。
                                new = ko_override[str(num)]
                                if ko_override_preserve:
                                    new = _restore_override_prefix(lold, new)
                                _src = "override:ko"
                            else:
                                # M3-4：对象级 scoping（仅多目标 ref 触发；单目标=完全现状）
                                _R, _skip = cue_scope(mention_maps, lold, anchor)
                                _t1 = term_apply(lold, term_idx, hits, _skip or frozenset())
                                _t2, _u, _b = ctx_apply(_t1, ctx_compiled, anchor, _R, _skip or frozenset())
                                # ko 负向排除（방송 直播/广播、수호시 守护城/神市、별자리 心/星座
                                #   等歧义词按韩文参考行回滚）；scoping 启用时 EXCLUDE 预跳过（mention 级）。
                                new = exclude_rollback(_t2, lold, anchor, hits, _skip)
                                _steps = [("term", _t1, False), ("ctx", _t2, _u > 0),
                                          ("exclude", new, False)]
                                _ctx_hit = _u > 0
                            if new != lold:
                                if _steps is not None:
                                    _evidence_add(num, lold, new, ref, _steps)
                                _row(rows, num, lold, new, ref, _src, _ctx_hit, record=(_steps is None))
                                out[ti] = new
                    elif _layout == "ak_zh":   # 明日方舟式：改**全部**中文行，锚点=全部英文行拼接
                        # 2026-11-24 P2-1：ak 与 ak-arcaea 同版式（改全部中文行 + 锚点=全部英文行
                        #   拼接 + 消费 EXCLUDE 回滚），差异只在术语表/语境表（注册表 terms/ctx）
                        #   与侧车槽，故合并为一条表驱动分支；两段历史注释保留如下。
                        #
                        # 【ak】2026-10-14 改造（《All You Should Know in Arknights Next Update!》
                        #   逐句复查定位根因）：谷翻片每 cue 常见「中文 2 行 + 英文 2 行」。旧实现
                        #   只改首中文行、锚点只取末行英文 → ①第二中文行整片漏校（本片约六成改动
                        #   落在第二行：#4 出生、#11 旗帜、#12 卡尔·塞·阿尔特、#30 缪缪、#87 名次、
                        #   #101 屏风、#102 旧水井、#103 黄色石头、#110 Sankta爷爷 等）；②佐证词
                        #   在英文首行时 ctx 失效（#54 potential、#55 specter alter、#72 tiles、
                        #   #75 stun counter、#101 tap the screen）。现按「含汉字=中文行」划分：
                        #   中文行全部过术语表+ctx；锚点=全部英文行拼接后规整空白（ASR 行尾空格
                        #   会把 "gavial alter" 变双空格，跨行佐证正则漏命中——本片 #56 加维尔即
                        #   此因）。英文/参考行一律不动，结构零改动原则不变。
                        # 【ak-arcaea】2026-11-18 新增，与 --ak 同构，但走独立表：AK_TERMS 里的
                        #   Arcaea→韵律源点 / Radiant→《Radiant》与本片「Arcaea 侧保留英文」口径
                        #   冲突，不能合并。侧车槽 override:bi（--arcakamiya 歌词向短片）命中即用
                        #   终稿，不叠加术语表，保证侧车与人工成品逐字节一致。
                        ak_zh = [text_tis[p] for p in zh_pos]
                        ak_en = [text_tis[p] for p in ref_pos]
                        if ak_zh and ak_en:
                            ak_anchor = re.sub(
                                r"\s+", " ",
                                _ref_for_match(" ".join(lines[_ti] for _ti in ak_en)))
                            ak_ctx = _first_zh_ctx(mode)
                            for _ti in ak_zh:
                                lold = lines[_ti]
                                _steps, _src, _ctx_hit = None, "term", False
                                if (_ov_slot == "bi" and bi_override
                                        and str(num) in bi_override and _ti == zh_idx):
                                    new = bi_override[str(num)]
                                    _src = "override:bi"
                                else:
                                    # M3-4：对象级 scoping（仅多目标 ref 触发；单目标=完全现状）
                                    _R, _skip = cue_scope(mention_maps, lold, ak_anchor)
                                    _t1 = term_apply(lold, term_idx, hits, _skip or frozenset())
                                    _t2, _u, _b = ctx_apply(_t1, ak_ctx, ak_anchor, _R,
                                                            _skip or frozenset())
                                    # 负向排除回滚（ak：EP17 实测岁主/英白拉多串档；arcaea 同构）；
                                    #   scoping 启用时预跳过。
                                    new = exclude_rollback(_t2, lold, ak_anchor, hits, _skip)
                                    _steps = [("term", _t1, False), ("ctx", _t2, _u > 0),
                                              ("exclude", new, False)]
                                    _ctx_hit = _u > 0
                                if new != lold:
                                    if _steps is not None:
                                        _evidence_add(num, lold, new, ref, _steps)
                                    _row(rows, num, lold, new, ref, _src, _ctx_hit, record=(_steps is None))
                                    out[_ti] = new
                        elif ak_zh:             # 无参考行的纯中文 cue：退回首中文行口径
                            new = replace_serial_ac(old, term_idx, hits)
                            if new != old:
                                _row(rows, num, old, new, ref, "term")
                                out[zh_idx] = new
                    elif _layout == "endo_zh":       # 终末地模式：ENDFIELD_TERMS 统一全部中文行
                        # 2026-10-23：改为只改中文行；单语终末地片源等价于原“全部文本行”，
                        # 双语片源不会再误改英文参考行（应改用 --mode endo-bi）。
                        for ti in [text_tis[p] for p in zh_pos]:
                            lold = lines[ti]
                            new = replace_serial_ac(lold, term_idx, hits)
                            if new != lold:
                                _row(rows, num, lold, new, ref, "term")
                                out[ti] = new
                    else:                      # 双语版式（bilingual）：统一每个 cue 的首中文行
                        if _ov_slot == "bi" and bi_override and str(num) in bi_override:
                            # 逐 cue 侧车整行覆盖（高歧义、规则无法精确处理的一次性 cue，
                            # 如 cue255/2389）：直接用终稿，不叠加术语表，零跨片风险
                            new = bi_override[str(num)]
                            # 2026-12-04：侧车值允许 "中文\n参考行" 两行式（TSV 内写字面 \n），
                            #   仅当本 cue 恰有 1 中文行 + 1 参考行时生效：首行覆盖中文、
                            #   次行覆盖参考行。用途=参考行 ASR 断词/专名残形需与终稿逐字节一致
                            #   （BNB 侧车 155 条即此式）；纯英文补译块（无参考行）仍走原口径。
                            _new_ref = None
                            if "\n" in new and len(text_tis) == 2:
                                _p = new.split("\n")
                                if len(_p) == 2:
                                    new, _new_ref = _p[0], _p[1]
                            if bi_override_preserve:
                                new = _restore_override_prefix(old, new)
                            if new != old:
                                _row(rows, num, old, new, ref, "override:bi")
                                out[zh_idx] = new
                            if _new_ref is not None:
                                _ri = [t for t in text_tis if t != zh_idx][0]
                                if out[_ri] != _new_ref:
                                    _row(rows, num, lines[_ri], _new_ref, ref, "fix_en")
                                    out[_ri] = _new_ref
                        else:
                            # M3-4：对象级 scoping（仅多目标 ref 触发；单目标=完全现状）
                            _R, _skip = cue_scope(mention_maps, old, ref_m)
                            _t1 = term_apply(old, term_idx, hits, _skip or frozenset())
                            # P2-1：语境表取注册表 ctx（bi/4.0reveal→CONTEXT_MAP）；ctx=None
                            #   的模式（fix-en）与未知模式沿用原 CONTEXT_MAP 口径，保零漂移。
                            _bctx = (_first_zh_ctx(mode)
                                     if MODE_REGISTRY.get(mode, {}).get("ctx")
                                     else _CONTEXT_COMPILED)
                            _t2, _u, _b = ctx_apply(_t1, _bctx, ref_m, _R, _skip or frozenset())
                            # 负向排除（EXCLUDE_CONTEXT）：高歧义词替换后参考行命中排除正则则回滚；
                            #   scoping 启用时 EXCLUDE 预跳过（mention 级，消除整行倒回误伤）。
                            new = exclude_rollback(_t2, old, ref_m, hits, _skip)
                            _t3 = new
                            new = _replace_report(new, word_pairs, word_chars, {})  # WORD_MAP 命中不计入统计
                            if new != old:
                                _evidence_add(num, old, new, ref, [
                                    ("term", _t1, False), ("ctx", _t2, _u > 0),
                                    ("exclude", _t3, False), ("word_map", new, False)])
                                _row(rows, num, old, new, ref, "term", _u > 0, record=False)
                                out[zh_idx] = new
                i = kk
                continue
        i += 1

    if out_path:
        body = "\n".join(out)
        if crlf:
            body = body.replace("\n", "\r\n")
        data = ("\ufeff" if bom else "") + body
        with open(out_path, "w", encoding="utf-8", newline="") as f:
            f.write(data)
        if TRACE_HOOK:
            TRACE_HOOK("data", "srt_write",
                       {"path": out_path, "bytes": len(data),
                        "changes": len(rows)})

    if report_path:
        with open(report_path, "w", encoding="utf-8") as f:
            f.write("# 字幕校准对照报告\n\n序号 | 原文中文(机翻) | 校准后中文 | 参考行\n")
            f.write("--- | --- | --- | ---\n")
            for num, old, new, ref in rows:
                f.write(f"`{num}` | {old} | **{new}** | {ref}\n")
        if TRACE_HOOK:
            TRACE_HOOK("data", "report_write",
                       {"path": report_path, "rows": len(rows)})

    # 证据包（P2-6 2026-11-24）：逐条 (wrong, right, 来源, ctx命中) 落 JSON 侧车，
    #   供 AI 校准代理在 base/prompt/validate 阶段读到「基线到底改了哪条规则」，
    #   破「resume 后 hot==0 无据可用」的死锁。只写不读，不影响 SRT 字节。
    if evidence_path:
        _payload = {
            "mode": mode,
            "raw_mode": _raw_mode,
            "source": os.path.basename(path),
            "source_sig": list(_srt_signature(lines)),
            "changes": len(rows),
            "applied": list(_EVIDENCE or []),
        }
        with open(evidence_path, "w", encoding="utf-8") as f:
            json.dump(_payload, f, ensure_ascii=False, indent=1)
        if TRACE_HOOK:
            TRACE_HOOK("data", "evidence_write",
                       {"path": evidence_path, "applied": len(_EVIDENCE or [])})
    _EVIDENCE = None

    if TRACE_HOOK:
        TRACE_HOOK("workflow", "process_end",
                   {"changes": len(rows), "hit_keys": len(hits),
                    "hits_sample": [str(k) for k in list(hits)[:30]]})
    return rows, hits

