# -*- coding: utf-8 -*-
"""AI 校准 Agent —— Agent 级字幕术语校准（v1.11.0；v1.16.0 并发与提示词优化）。

定位
====
用户开启「AI 校准」后点「开始校准」，等价于向一个 Agent 下达这样的要求：

    基于脚本 subtitle_calib_merged，校准字幕，不允许改变时间轴和格式，
    仅调整文字内容，如果一次无法读取完整，就自行拆分，最后合并。

本模块就是那个 Agent 的实现：它**不依赖 GUI**，只依赖标准库 + 注入的
LLM 对话回调，因此可被界面、命令行、自检脚本共用。

Agent 的工具与闭环（每一步都进日志）
====================================
  1. 起点            —— 默认先跑术语脚本基线（机械部分零成本且必定正确）；
                        长片源第二轮可用 `resume_from` 直接以上轮产物为起点。
  1b. 参考行保护      —— 基线/上轮产物到手后，按 cue 序号把每条参考行强制还原成
                        原始 src 的样子：`--endo` 等「统一全部文本行」模式会连英文
                        参考行一起替换，若不纠正，第 8 步 verify 的「英文行 0 改动」
                        断言必失败、整轮白跑（2026-09-18 终末地反应片实操沉淀）。
  2. 抽取 cue 表      —— `extract`：SRT → 「序号 / 中文行 / 英文行」，剥离全部结构信息。
  3. 载入知识库       —— `kb-export --json`：对象级实体 → 「错形 → 官方名」+ 负向排除。
  4. 自主分块         —— 按 cue 条数与字符预算切块，并**回退到句子边界**（上一条参考行
                        以句末标点收尾，或与下一条的时间间隙 ≥0.8s），避免把跨 cue 的
                        长句劈到两块；同时按「中文行命中 → 参考行命中 → 其余」挑规则。
  5. 逐块 LLM 判定    —— 条目按三列 `序号<TAB>中文行<TAB>参考行` 投喂（双语片源的
                        参考行是最强判据，2026-09-14 起默认携带）；输出严格 JSON。
                        显式给 workdir 时每块落盘，中断后可断点续跑。
  6. 证据校验         —— 两种风格：
                          · `term`（默认）只接受能被知识库解释的名词级替换；
                          · `rewrite`（2026-09-14 新增）允许整句重写中文行，但逐条
                            断言「没有破坏什么」：行数一致、`[标记]` 与 `>>` 保留、
                            错形必换、已有官方名不被改坏、行宽 ≤32 汉字当量、
                            长度不膨胀、不新增原文没有的拉丁词。
  7. 合并回填         —— 按 cue 边界重建 SRT：只替换中文行，序号 / 时间轴 /
                        英文行 / 换行 / BOM 一字不动。
  8. 独立校验         —— 脚本 `verify`（cue 数/序号/时间轴/英文行/CRLF/BOM）做第三方
                        断言；随后 `length` 做行宽体检（超限记入报告，`strict_width=True`
                        时直接判失败）。不通过即判失败。

「再次校准」= round_no+1：用 `resume_from` 指向上轮产物作为起点（不从原始源重跑，
否则已采纳的改动会丢），并把上轮采纳明细作为 `prev_changes` 注入提示词（不得回退）。

调用契约
========
    calibrate(src, out=..., report=..., mode_flag="--mode wuwa-ko", log=..., chat=...)

    log(msg, level="dim")                 # 日志回调（GUI 投递到消息队列）
    chat(prompt, system=None, max_tokens=8192) -> str   # LLM 文本回调

返回 dict：ok / out / report / script_changes / ai_changes / rejected / round / error

v1.16.0 优化
============
  · concurrency      逐块 LLM 调用受控并发（默认 1＝串行，行为与旧版一致）；
  · 块级规则裁剪      select_rules_for_chunk：只喂本块命中的 hot/warm 规则，
                     提示词 token 显著下降（校验仍用全量规则，正确性不变）；
  · JSON 抢救内置     _repair_json 不再依赖可选第三方库 json_repair；
  · 重试带反馈        invalid/truncated 重问时把失败原因与整改要求写进提示词；
  · ckpt 转义修复     断点续跑读取与 _esc 对称（旧版含反斜杠的文本会还原错）。

v1.16.1 新增
============
  · think_rounds      每块「思考 → 联网查证 → 再思考」往返轮数上限。
                      **0＝关闭（不限）**，内部 HARD_MAX_THINK_ROUNDS=32 兜底
                      防死循环；旧行为等价于 1。注意：日志里的 [x/8] 是流水线
                      8 个步骤的进度，**不是**本项限制。
  · cluster           Agent 集群（多智能体协作，**默认关闭**）：
                        calibrate 角色＝提议 Agent（多成员按块轮转分担）
                        review    角色＝评审 Agent（独立端点/模型复核）
                      评审**全票放行才采纳**；被驳回则把理由回喂提议方整改
                      （最多 cluster["rounds"] 轮），用尽仍被驳回的丢弃并写报告。
                      通信是结构化 JSON 消息（提议 → 驳回单），可校验可复现；
                      评审调用异常/回复不可解析一律按**放行**降级（评审只加严，
                      不能卡死主流程）。统计见 result["cluster"]。
  · chat_for_member   上层注入的「集群成员 → chat 回调」工厂（各成员走自己的
                      base_url/api_key/model）；agent 自身不读配置。

v1.20.0 新增（音画证据）
========================
  · media             calib_media_agent.make_tools() 产物（audio_evidence /
                      frame_evidence）。传入后模型可请求源媒体的音画证据：
                      按 cue 时间轴裁音频重转写（「第二模型听到了什么」）/
                      同区间抽帧视觉描述，佐证疑似误听与丢弃候选。与 web
                      可同时开启——证据分两个提示词块回填，互不混用。
                      证据规则见 MEDIA_TOOL_NOTE（只读、可推翻「听成了什么」
                      但不动知识库译名、画面文字不是字幕、冲突不静默取舍）。
                       None=无音画证据，行为与旧版完全一致。

v1.21.0 新增（结构化检索 + 查证证据入采纳闸门，2026-11-24）
============================================================
  · search_structured  calib_web_agent.make_tools() 新增结构化检索键：
                      list[{title,url,tier,snippet,exact}]，tier 为统一英文键
                      official/wiki/encyclopedia/community/other；原 search/fetch
                      的签名与输出逐字不变。
  · verified_evidence  会话级「A 级来源证据」：run_tools 执行 web_search 后，
                      只把 tier∈{official,wiki} 命中的标题+摘要并入
                      result["verified_evidence"]（community/other 不入）。
                      validate_change / validate_rewrite 增同名关键字参：
                      新写片段（≥2 字、原文没有、覆盖 diff 新写区间）literally
                      出现在证据里 ⇒ 与 canonicals 同一放行口（跨度/行宽/拉丁等
                      硬约束不变）。默认空串 ⇒ 与旧版逐字等价。
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed

SCRIPT_NAME = "subtitle_calib_merged.py"

#: 界面片源模式参数 → 知识库里的模式键（与脚本 ENTITIES 的 modes 取值一致）。
#: P3b 子键化（2026-11-22）：子键（ak-ja/endo-bi/wuwa-ja/…，含「-」）无顶层
#: 简单旗标，统一走「--mode <子键>」两 token 通道；顶层模式（--ak/--endo/
#: --pgr/--zho/…）保留简单旗标。键（旗标形态）与值（模式键）同步重命名。
MODE_KEY = {
    "": "bi", "--mode wuwa-ja": "wuwa-ja", "--mode endo-ja": "endo-ja",
    "--mode wuwa-ko": "wuwa-ko", "--ak": "ak", "--mode ak-ko": "ak-ko",
    "--endo": "endo", "--zho": "zho", "--pgr": "pgr",
    "--mode pgr-en": "pgr-en", "--wwoc": "wwoc", "--react": "react",
    "--mode endo-bi": "endo-bi", "--mode endo-ko": "endo-ko",
    "--limbus": "limbus", "--pbz": "pbz", "--mode pgr-ja": "pgr-ja",
    "--mode ak-ja": "ak-ja",                             # 2026-11-03 新增：明日方舟-日语
    "--mode ak-arcaea": "ak-arcaea",                     # 2026-11-18 新增：明日方舟-Arcaea
    # 一键重跑旗标（_RERUN 表驱动，flag 名不变、mode 值随 P1 子键化同步）：
    #   走一键链才装配内置片源+侧车，GUI 不以「--mode wuwa-40ko」裸设这两个模式。
    "--wuwa40ko": "wuwa-40ko", "--wuwa40ign": "wuwa-40ign",
    "--wuwa40pv": "wuwa-40pv",                           # 2026-11-23 新增：4.0 新地区PV/新角色实机
    "--wuwa40reveal": "wuwa-40reveal",                    # 2026-11-24 新增：4.0 新联邦实机 reaction
}
MODE_NAME = {
    "": "中英双语", "--mode wuwa-ja": "鸣潮-日语", "--mode endo-ja": "终末地-日语",
    "--mode wuwa-ko": "鸣潮-韩语", "--ak": "明日方舟", "--mode ak-ko": "明日方舟-韩语",
    "--endo": "终末地", "--zho": "中文行专属", "--pgr": "战双帕弥什",
    "--mode pgr-en": "战双-英文", "--wwoc": "综合手游OST", "--react": "音乐点评",
    "--mode endo-bi": "终末地-双语", "--mode endo-ko": "终末地-韩语",
    "--limbus": "边狱巴士", "--pbz": "影之刃零", "--mode pgr-ja": "战双-日语",
    "--mode ak-ja": "明日方舟-日语", "--mode ak-arcaea": "明日方舟-Arcaea",
    "--wuwa40ko": "鸣潮-4.0韩语", "--wuwa40ign": "鸣潮-4.0IGN",
    "--wuwa40pv": "鸣潮-4.0新地区PV",
    "--wuwa40reveal": "鸣潮-4.0新联邦实机",
}


#: cli 同源的模式键归一（P1 落地：calib_core.data.modes.normalize_mode）。
#: 导入失败（如独立分发场景）降级为 None，消费侧按原样透传。
try:
    from calib_core.data.modes import normalize_mode as _normalize_mode
except Exception:                                    # noqa: BLE001
    _normalize_mode = None

#: 版式判定唯一实现（P2-6：与 extract/引擎同一函数）。导入失败降级为本地判据。
try:
    from calib_core.text import split_cue_layout as _core_split_cue_layout
except Exception:                                    # noqa: BLE001
    _core_split_cue_layout = None


def _mode_key_of(mode_flag: str) -> str:
    """旗标形态 → 知识库模式键（MODE_KEY 查表；未知旗标兜底）。

    兜底取旗标本体（而非「bi」）并经 cli 同源 normalize_mode 归一：旧形态
    旗标与 detect-mode 旧输出键都能归一成新「游戏-细类」子键；registry
    未知键原样返回（消费面自行决策是否落 bi）。
    """
    key = MODE_KEY.get(mode_flag)
    if key is not None:
        return key
    if not mode_flag:
        return "bi"
    raw = mode_flag[2:] if mode_flag.startswith("--") else mode_flag
    return _normalize_mode(raw) if _normalize_mode is not None else raw

#: 知识库规则展开时的字符上限（喂给模型的精简子集；校验仍用全量规则）
RULE_TEXT_BUDGET = 14000
#: 单条例外：过短的错形（如单字母）容易误替换，直接不进规则
MIN_WRONG_LEN = 2

# ============================ 对象级优化（2026-10-19 部署） ============================
# 三个接入点，全部带降级（包缺失 / 导入失败 / 单点异常 -> 退回原行为）：
#   A 作品隔离   —— 终末地片源不再吃到「Mizuki -> 水月」这类跨作品专名
#   B 外文名降级 —— en/ja/ko 不再进「错形」列表（只作锚点，防止「水木茂 -> 水月茂」）
#   C tag 佐证   —— 原始标题并入佐证池（作品名只出现在标题的片子不再被判幻觉）
# 一键回退：环境变量 VT_CALIB_OPT=0
OPT_ENABLED = os.environ.get("VT_CALIB_OPT", "1") not in ("0", "false", "False")

try:
    from calib_entity.opt import kb_scope as _opt_scope
    from calib_entity.opt import source_guard as _opt_guard
except Exception:                                    # noqa: BLE001
    _opt_scope = None
    _opt_guard = None

#: 参与跨作品隔离的 category 前缀（只隔离专名类；术语类不隔离）
_OPT_STRICT_PREFIX = ("角色", "干员", "构造体", "共鸣者", "地名", "地区",
                      "势力", "组织", "人物", "地点", "阵营")


def _opt_is_strict(category: str) -> bool:
    c = category or ""
    return any(c.startswith(p) or ("/" + p) in c for p in _OPT_STRICT_PREFIX)


def _opt_work_of(category: str) -> str:
    if _opt_scope is None:
        return ""
    try:
        return _opt_scope.work_of(category)
    except Exception:                                # noqa: BLE001
        return ""


def _opt_infer_work(src: str = "", title: str = "") -> str:
    """从文件名/标题推断作品；只有置信度 high 才采信（避免误隔离）。"""
    if not OPT_ENABLED or _opt_guard is None:
        return ""
    try:
        rep = _opt_guard.infer_mode(title=title or "", filename=src or "")
        return rep["work"] if rep.get("confidence") == "high" else ""
    except Exception:                                # noqa: BLE001
        return ""


def _app_dir():
    """程序根目录：打包后 = exe 所在目录，源码模式向上找 AGENTS.md 标记。

    2026-11-15 模块独立文件夹：真身可能在 src/features/calibrate/ 等任意深度，
    旧「固定上两级」失效（≤6 级标记查找，找不到回落旧算法）。
    """
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    d = os.path.dirname(os.path.abspath(__file__))
    for _ in range(6):
        if os.path.isfile(os.path.join(d, "AGENTS.md")):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _is_self_exe(path):
    """path 是否就是本程序自身。打包后 sys.executable 指向 exe 自己，一旦被
    当成「Python 解释器」去 Popen，Windows 会拉起一个全新的主程序实例
    （表现为退出后反复重启），因此这里必须排除。"""
    if not path or not getattr(sys, "frozen", False):
        return False
    try:
        return (os.path.normcase(os.path.abspath(path)) ==
                os.path.normcase(os.path.abspath(sys.executable)))
    except Exception:  # noqa: BLE001
        return False


def resolve_python():
    """解析可用的 Python 解释器：tools\\python 内嵌运行时 → 系统 python。

    找不到返回 ""（调用方据此给出明确错误），**绝不回退到自身 exe**。
    """
    embedded = os.path.join(_app_dir(), "tools", "python", "python.exe")
    if os.path.isfile(embedded):
        return embedded
    if not getattr(sys, "frozen", False) and not _is_self_exe(sys.executable):
        return sys.executable
    found = shutil.which("python") or ""
    return "" if _is_self_exe(found) else found


# ============================ 长时双语片源特化（2026-09-14）============================
# 起因：人工校准《Music Composer Reacts - Alleikhreos Boss Theme》(英语原声 + 谷翻,
# 468 cue) 时确认了两条硬事实，据此改造本 Agent：
#   ① 双语片源的**英文参考行是最强判据**——人工流程就是「对着参考行重写中文行」；
#      而旧实现 build_user_prompt 只把「序号 / 中文行」喂给模型，白白丢掉参考行。
#   ② 机翻片（尤其 reaction/直播切片）的痛点不是术语而是**跨 cue 断句**：一句英文
#      被切成 2~4 条中文，术语表修不了。旧 validate_change 明确拒绝改写 ⇒ 这类片源
#      Agent 完全无能为力，只能人工逐条重写。故新增整句重写风格。
# 长片源（2000+ cue / 双语）另有三处特化：句子边界切块、按片源命中选择规则、
# 行宽门禁（复用脚本 length 的同一判据），以及显式 workdir 下的断点续跑。

#: 校准风格：term＝只做名词级术语替换（旧默认）；rewrite＝允许整句重写中文行
CALIB_STYLES = ("term", "rewrite")
STYLE_NAME = {"term": "术语级（只替换名词）", "rewrite": "整句重写（理顺机翻）"}

#: 是否把参考行一并喂给模型（双语/多语片源建议 True；比原文长不了多少，
#: 却能把它从「盲替换」变成「有据改写」。None = 由片源模式决定）
INCLUDE_REF_MODES = ("", "--mode wuwa-ja", "--mode endo-ja", "--mode pgr-ja",
                     "--mode wuwa-ko", "--ak", "--mode ak-ko", "--endo",
                     "--mode pgr-en", "--wwoc", "--react", "--mode endo-bi",
                     "--mode endo-ko", "--limbus", "--pbz",
                     # 2026-11-03 新增：漏这一项时 ak-ja 走 AI 校准**不会把日语参考行喂给模型**，
                     #   有据改写退化成盲替换（本片最强判据直接丢掉），且不会报任何错。
                     "--mode ak-ja",
                     # 2026-11-24 补全：以下 5 个模式同样是「有参考行」的双语片源，
                     #   旧表漏项 ⇒ AI 校准全程盲替换（参考行列被 with_ref=False 丢弃），
                     #   且没有任何报错。旗标形态与 MODE_KEY 的键一致（4.0 系走一键旗标，
                     #   ak-arcaea 走子键通道）。
                     "--wuwa40ko", "--wuwa40ign", "--wuwa40pv", "--wuwa40reveal",
                     "--mode ak-arcaea")

#: 参考行互斥语义保持（P3b）：上表的旗标形态换算成模式键集合，供 detect-mode
#: 归一路径按键判成员（顶层/子键旗标形态不同，键集合才是稳定判据）。
_REF_MODE_KEYS = frozenset(MODE_KEY[f] for f in INCLUDE_REF_MODES if f in MODE_KEY)

#: 单行显示宽度上限（汉字当量；与 subtitle_calib_merged 的 MAX_LINE_ZH 同判据：
#: 东亚 W/F/A 宽字符计 1.0、半角计 0.5，故「32 汉字」等价于「64 英文字符」）
MAX_LINE_WIDTH = 32.0
#: 重写允许的最大膨胀比与最短保护（防止模型把一行写成三段）
REWRITE_GROWTH = 1.8
REWRITE_MIN_LEN = 24
#: rewrite 风格分块收紧（2026-11-25 修复整片单块超时回归）：整句重写输出量约为
#: 输入 2 倍，term 的 400 条/60000 字预算会让 249 条双语片塞进 1 块 → 模型 300s
#: 无响应超时空转。rewrite 单独用更小预算，保证每块输出可在超时窗内吐完。
REWRITE_CHUNK_CUES = 60
REWRITE_CHUNK_CHARS = 16000
#: 句末标点（用于句子边界切块：参考行以它结尾 ⇒ 这里是天然断点）
_SENT_TAIL = ".!?…。！？：；"
_SENT_TAIL_SOFT = "\"')）】」’”"
#: 相邻 cue 时间间隙 ≥ 该毫秒数视作断点（说话人换气/换句）
_SENT_GAP_MS = 800

#: v1.16.1：每块「思考 → 联网查证 → 再思考」往返轮数的**内部安全上限**。
#: 配置 `calib_think_rounds`=0（关闭＝不限）时用它兜底，防模型无限往返烧额度。
HARD_MAX_THINK_ROUNDS = 32
#: v2（2026-11-18）：单块回填给模型的证据总量上限（字符）。工具轮最多 32 轮，
#: 不设上限时 evidence 会滚成数万字符，推高上下文成本并稀释关键证据。
MAX_EVIDENCE_CHARS = 8000
#: 音画证据预算（音频重转写/抽帧描述通常比网页摘要长）
MAX_MEDIA_EVIDENCE_CHARS = 6000


def _clip_evidence(text: str, limit: int = MAX_EVIDENCE_CHARS) -> str:
    """证据超预算时保留最近片段（近期轮次通常更接近结论）。"""
    text = text or ""
    if len(text) <= limit:
        return text
    return "（较早证据已省略）\n" + text[-limit:]
#: v1.16.1：集群协作里评审成员对「驳回」的判定阈值（多数票制）。
CLUSTER_REVIEW_SYSTEM = (
    "你是字幕校准流程里的**独立评审智能体**，与提出改动的校准智能体互为制衡。\n"
    "你会收到：本块字幕原文（序号 / 中文行 / 英文参考行）与另一智能体提交的改动提案。\n"
    "你的职责是**独立复核**，只放行有依据、且不改变原意、不新增信息的改动：\n"
    "· 有据：术语/专名/官方译名纠正，或明显的机翻错形纠正；\n"
    "· 无害：不改动时间轴与格式（你只审文字），不把通顺的原句改差，不臆造新信息；\n"
    "· 宁可驳回，不可放行无据改动；拿不准就驳回。\n"
    "严格只输出 JSON：{\"reject\":[{\"num\":\"12\",\"reason\":\"一句话理由\"}]}；\n"
    "全部通过时输出 {\"reject\":[]}。不要输出任何解释或 markdown 围栏。")

#: 中文行里允许出现的拉丁串（原文自带的不受此表约束；此表只用于放宽"新增拉丁"）
LATIN_ALLOW = {
    "BGM", "OST", "PV", "EP", "AI", "OK", "Boss", "boss", "Drop", "drop",
    "Mix", "mix", "Live", "live", "Vocal", "vocal", "Dubstep", "dubstep",
    "Crywolf", "YMIR", "Somniomancer", "Endmin", "Endman",
}


class CalibCancelled(Exception):
    """用户取消（关闭页面 / 再次点击校准）。"""


# ============================ 基础文本 IO ============================
_BOMS = ((b"\xef\xbb\xbf", "utf-8-sig"), (b"\xff\xfe\x00\x00", "utf-32"),
         (b"\x00\x00\xfe\xff", "utf-32"), (b"\xff\xfe", "utf-16"),
         (b"\xfe\xff", "utf-16"))


def _decode_any(raw: bytes) -> str:
    """兼容 UTF-8 / GBK / Big5 / UTF-16 的解码（与脚本同一策略）。"""
    for bom, enc in _BOMS:
        if raw.startswith(bom):
            try:
                return raw.decode(enc, errors="replace")
            except (UnicodeDecodeError, LookupError):
                break
    for enc in ("utf-8", "gb18030", "big5", "shift_jis", "latin-1"):
        try:
            return raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return raw.decode("utf-8", errors="replace")


def _read_text(path: str) -> str:
    with open(path, "rb") as f:
        return _decode_any(f.read())


def _write_text(path: str, text: str) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(text)


# ============================ SRT 解析 / 回填 ============================
_KANA = re.compile(r"[\u3040-\u30ff]")
_HANGUL = re.compile(r"[\uac00-\ud7a3\u3130-\u318f]")
_ZH_PUNCT = re.compile(r"[，。！？；：、“”‘’（）《》【】…—]")


def _split_text_lines(texts):
    """按语言把 cue 文本行拆成 (中文下标, 参考下标)，与行序无关。

    2026-10-23：AI 校准原先把「末行=参考、其余=中文」，英文在上的双语片源
    会把英文当中文送去改写、把中文当参考行保护。这里按字符集识别，兼容
    中文在上/英文在上两种版式；纯拉丁中文行用中文标点兜底。

    P2-6（2026-11-24）：判据统一委托 calib_core.text.split_cue_layout（与 extract /
    引擎同一实现）；不可导入时用下方本地等价判据兜底。
    """
    if _core_split_cue_layout is not None:
        return _core_split_cue_layout(texts)
    zh, ref = [], []
    for i, text in enumerate(texts):
        if _HANGUL.search(text) or _KANA.search(text):
            ref.append(i)
        elif re.search(r"[\u4e00-\u9fff]", text):
            zh.append(i)
        else:
            ref.append(i)
    if not zh:
        punct = [i for i, text in enumerate(texts) if _ZH_PUNCT.search(text)]
        if len(punct) == 1:
            zh = punct
            ref = [i for i in range(len(texts)) if i not in zh]
    return zh, ref


class Cue:
    """一条字幕：序号、时间轴行、文本行区间（含参考行）、中文行区间。"""

    __slots__ = ("num", "time_line", "zh_lines", "ref_line", "start", "end",
                 "ref_lines", "zh_indices", "ref_indices")

    def __init__(self, num, time_line, zh_lines, ref_line, start, end,
                 ref_lines=None, zh_indices=None, ref_indices=None):
        self.num = num              # 序号（字符串，原样保留）
        self.time_line = time_line  # 时间轴行（原样，绝不改写）
        self.zh_lines = zh_lines    # 中文行列表（可能多行；单文本行 cue 为空）
        self.ref_line = ref_line    # 参考行（通常英文；原样保留）
        self.start = start          # 文本区间首行索引
        self.end = end              # 文本区间末行索引 + 1（exclusive）
        self.ref_lines = ref_lines if ref_lines is not None else ([ref_line] if ref_line else [])
        self.zh_indices = zh_indices or []
        self.ref_indices = ref_indices or []


def parse_srt(path: str):
    """解析 SRT，返回 (lines, cues, crlf, bom)。

    只做结构识别，不改动任何字符；中文行/参考行按字符集识别，兼容中文在上
    与英文在上两种双语版式（单文本行 cue 仍视为无中文行，不覆盖）。
    """
    raw = open(path, "rb").read()
    crlf = b"\r\n" in raw
    bom = raw.startswith(b"\xef\xbb\xbf")
    norm = _decode_any(raw).replace("\r\n", "\n").replace("\r", "\n")
    lines = norm.split("\n")
    cues = []
    i, n = 0, len(lines)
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
                    if len(texts) == 1:
                        # 保持旧约定：单文本行 cue 视为无中文行，不覆盖
                        zh_pos, ref_pos = [], [0]
                    else:
                        zh_pos, ref_pos = _split_text_lines(texts)
                        if not zh_pos:
                            # 全参考行（纯英文等）：不猜中文，整块原样保留
                            zh_pos, ref_pos = [], list(range(len(texts)))
                    zh_lines = [texts[t] for t in zh_pos]
                    ref_lines = [texts[t] for t in ref_pos]
                    zh_indices = [j + 1 + t for t in zh_pos]
                    ref_indices = [j + 1 + t for t in ref_pos]
                    first = min(zh_indices + ref_indices)
                    last = max(zh_indices + ref_indices) + 1
                    cues.append(Cue(s, lines[j], zh_lines, " ".join(ref_lines),
                                    first, last, ref_lines, zh_indices, ref_indices))
                    i = kk
                    continue
        i += 1
    return lines, cues, crlf, bom


def rebuild_srt(lines, cues, mapping: dict, crlf: bool, bom: bool) -> str:
    """按 cue 边界重建 SRT：只替换中文行，其余一字不动。

    mapping: {序号: 新中文文本}（文本内的换行用真实 "\\n"，行数须与原文一致，
    由调用方校验）。多行中文 cue 无校准文本时原样保留——重建式回填不会像
    「切片替换」那样让后续 cue 串位。
    """
    out_lines, prev = [], 0
    for cue in cues:
        out_lines.extend(lines[prev:cue.start])
        new = mapping.get(cue.num)
        new_lines = new.split("\n") if new is not None else []
        if cue.zh_indices and new is not None and len(new_lines) == len(cue.zh_indices):
            # 按原行位置回填中文行，参考行保持原位（兼容英文在上/中文在上）
            zh_map = dict(zip(cue.zh_indices, new_lines))
            for idx in range(cue.start, cue.end):
                out_lines.append(zh_map.get(idx, lines[idx]))
        else:
            out_lines.extend(lines[cue.start:cue.end])
        prev = cue.end
    out_lines.extend(lines[prev:])
    body = "\n".join(out_lines)
    if crlf:
        body = body.replace("\n", "\r\n")
    return ("\ufeff" if bom else "") + body


def _protect_ref_lines(src_path: str, base_path: str) -> int:
    """基线后参考行保护：把 base 里每条 cue 的参考行强制还原为 src 的原样。

    2026-09-18《NIKKE Player Reacts to Typhoeus》沉淀；2026-10-23 起脚本
    `--endo` 已改为按语言只改中文行，不再污染英文参考行。本函数仍作为
    基线/上轮产物的兜底：按 cue 序号与参考行下标逐一还原，机械保证
    「参考行永不改写」这条契约，不依赖脚本模式的行为。对本就只改中文行的
    模式（bi/term 等）是 no-op（参考行本就一致，restored=0）。中文行 /
    时间轴 / 序号 / 换行 / BOM 一律不动。

    返回被还原的参考行数。
    """
    _sl, src_cues, _sc, _sb = parse_srt(src_path)
    _bl, base_cues, base_crlf, base_bom = parse_srt(base_path)
    src_ref = {c.num: c.ref_lines for c in src_cues}   # cue 编号可能不连续，按序号索引
    out = list(_bl)
    restored = 0
    for c in base_cues:
        want_lines = src_ref.get(c.num)
        if not want_lines or len(want_lines) != len(c.ref_indices):
            continue
        for pos, ref_idx in enumerate(c.ref_indices):
            want = want_lines[pos]
            if 0 <= ref_idx < len(out) and out[ref_idx] != want:
                out[ref_idx] = want
                restored += 1
    if restored:
        body = "\n".join(out)
        if base_crlf:
            body = body.replace("\n", "\r\n")
        _write_text(base_path, ("\ufeff" if base_bom else "") + body)
    return restored


# ============================ 跨 cue 一致性（2026-11-24 P1）============================
#: 跨 cue 检查只报告不自动改内容（自动挪内容易损伤，第三方亦人工裁决）。
_CROSS_BOOK_OPEN = "《「『（"
_CROSS_BOOK_CLOSE = "》」』）"


def _cross_cue_consistency(srt_cues, mapping):
    """全片跨 cue 一致性扫描（纯字符串、零 LLM、报告-only）。

    逐 cue 校验只看单条，跨 cue 问题（书名号断裂/相邻重复/同源异译）结构性漏掉。
    本 pass 用合并后的最终中文行 + 参考行做三检，返回 findings 列表供报告呈现：
      1. book_split  书名号/引号跨 cue 断裂（前条未闭合《、后条多出》）；
      2. boundary_dup 相邻 cue 边界词重复（前条尾 == 后条头，2-4 字）；
      3. same_src_diff 同一参考行（归一后）对应不同中文译法（同源异译）。
    不修改任何产物；高精度优先，宁缺毋滥。
    """
    finals = []
    for c in srt_cues:
        zh = mapping.get(c.num)
        if zh is None:
            zh = "\n".join(c.zh_lines or [])
        finals.append((c.num, zh.replace("\n", ""), (c.ref_line or "")))
    findings = []
    # 1. 书名号跨 cue 断裂
    for i in range(len(finals) - 1):
        n1, z1, _ = finals[i]
        n2, z2, _ = finals[i + 1]
        if not z1 or not z2:
            continue
        if (z1.count("《") > z1.count("》") and z2.count("》") > z2.count("《")):
            findings.append({"kind": "book_split", "nums": [n1, n2],
                             "detail": f"#{n1} 未闭合《 与 #{n2} 多出》 疑跨 cue 断裂"})
    # 2. 相邻边界重复（前条尾 2-4 字 == 后条头）
    for i in range(len(finals) - 1):
        n1, z1, _ = finals[i]
        n2, z2, _ = finals[i + 1]
        if len(z1) < 2 or len(z2) < 2:
            continue
        for k in (4, 3, 2):
            if len(z1) >= k and len(z2) >= k and z1[-k:] == z2[:k]:
                seg = z1[-k:]
                if re.search(r"[一-鿿]", seg):
                    findings.append({"kind": "boundary_dup", "nums": [n1, n2],
                                     "detail": f"#{n1}/#{n2} 边界重复「{seg}」"})
                break
    # 3. 同源异译（参考行归一后相同、中文不同）
    def _norm_ref(r):
        r = re.sub(r"\[[^\]]*\]|>>", "", r.lower())
        return re.sub(r"[^a-z0-9一-鿿]+", "", r)
    by_ref = {}
    for n, z, r in finals:
        key = _norm_ref(r)
        if len(key) < 6 or not z:
            continue
        by_ref.setdefault(key, []).append((n, z))
    for key, items in by_ref.items():
        zhs = {z for _n, z in items}
        if len(items) >= 2 and len(zhs) >= 2:
            findings.append({"kind": "same_src_diff",
                             "nums": [n for n, _z in items][:6],
                             "detail": "同参考行异译：" + " / ".join(list(zhs)[:3])})
    return findings


# ============================ 知识库 → 规则 ============================
def build_rules(entities, mode_key: str, work: str = "",
                include_names: bool = False, extra_entities=None):
    """把对象级实体展开为 (错形 → 官方名) 规则与负向排除规则。

    extra_entities（P2-4 2026-11-24）：会话级回灌的实体（`session_canonicals.jsonl`
    里查证确认的新词，按 kb-export 实体同构构造），与知识库实体**并集**参与规则
    与官方名集合——单片新词不必等 count≥2 慢渗，当轮即可在提示词/闸门里生效。
    
    返回 (rules, excludes, canonicals, stats)：
      rules      [(wrong, canonical)]，按 wrong 长度降序（长优先，避免短错形
                 先替换把长错形切碎）；
      excludes   [(wrong, 正则字符串)]  命中参考行时回滚（脚本 exclude 语义）；
      canonicals 全部官方名集合（宽松校验用）；
      stats      {"dropped_work": 跨作品拦下的实体数,
                  "names_dropped": 未进错形表的外文名条数}

    2026-10-19 两处行为修正：
      · ``work`` 非空时按作品隔离专名类实体（角色/地名/势力…）：终末地片源
        不再把明日方舟的「Mizuki -> 水月」喂给模型；术语类不隔离（同 IP 通名通用）。
      · ``include_names`` 默认 False：``en/ja/ko`` 是**官方外文名**，不是错形。
        把它们塞进错形表会让模型把中文行里的正常译名替换掉
        （实测：``Mizuki -> 水月`` 导致「水木茂」被改成「水月茂」）。
    """
    picked = [e for e in entities if mode_key in (e.get("modes") or [])]
    picked_n = len(picked)
    # 模式键在知识库里没有对应实体（如战双走侧车表）时退化为全量，
    # 保证规则不为空；变体本身多为跨模式通用的机翻错形。
    # 2026-11-24：这是**降级**不是正常路径——调用方必须显式告警（注明 mode 与
    # 实体数）。旧版静默退全量，用户完全看不出「本模式知识库为空、规则是别家的」。
    fallback_all = picked_n < 10
    if fallback_all:
        picked = list(entities)

    stats = {"dropped_work": 0, "names_dropped": 0,
             "mode_key": mode_key, "picked": picked_n,
             "fallback_all": fallback_all, "work_fallback": False}
    if work and _opt_scope is not None:
        kept = []
        for e in picked:
            cat = e.get("category") or ""
            ew = _opt_work_of(cat)
            if ew and ew != work and _opt_is_strict(cat):
                stats["dropped_work"] += 1
                continue
            kept.append(e)
        if len(kept) >= 10:            # 过滤后太小说明 work 判错，放弃隔离
            picked = kept
        else:
            stats["dropped_work"] = 0
            stats["work_fallback"] = True

    rules, excludes, canonicals = {}, {}, set()
    _extra = [e for e in (extra_entities or []) if e and e.get("canonical")]
    if _extra:
        # 会话级新词只对本片当前模式生效；与知识库实体同一展开路径（变体→规则）。
        picked = list(picked) + _extra
        stats["session_extra"] = len(_extra)
    for e in picked:
        canon = str(e.get("canonical") or "").strip()
        if not canon:
            continue
        canonicals.add(canon)
        wrongs = list(e.get("variants") or [])
        wrongs += [w for _rx, w in (e.get("ctx") or [])]
        if include_names:
            for alt in (e.get("en"), e.get("ja"), e.get("ko")):
                alt = str(alt or "").strip()
                if alt:
                    wrongs.append(alt)
        else:
            stats["names_dropped"] += sum(
                1 for alt in (e.get("en"), e.get("ja"), e.get("ko"))
                if str(alt or "").strip())
        for w in wrongs:
            w = str(w or "").strip()
            if not w or w == canon or len(w) < MIN_WRONG_LEN:
                continue
            rules.setdefault(w, canon)
        # exclude 有两种来源格式：脚本 kb-export 用 dict
        # {"variant","ref_regex"}，calib_entity 导出用「正则字符串」列表。
        for item in (e.get("exclude") or []):
            if isinstance(item, dict):
                w = str(item.get("variant") or "").strip()
                rx = str(item.get("ref_regex") or "")
            elif isinstance(item, (list, tuple)) and len(item) == 2:
                w, rx = str(item[0] or "").strip(), str(item[1] or "")
            else:
                w, rx = "", str(item or "")
            if w:
                excludes.setdefault(w, rx)
    items = sorted(rules.items(), key=lambda kv: (-len(kv[0]), kv[0]))
    return items, sorted(excludes.items(), key=lambda kv: -len(kv[0])), canonicals, stats


def select_rules(rules, cues, budget: int = RULE_TEXT_BUDGET):
    """按片源命中度挑选要喂给模型的规则（长片源规则可达数千条，必须挑）。

    优先级：① 错形出现在**中文行** → 必进（正是要改的）；
            ② 错形出现在**参考行** → 必进（双语片源的英文判据：这段在讲这个实体，
               让模型能把听到的英文名对上官方中文，而不是盲替换）；
            ③ 其余按原序（长键优先）补足预算。
    返回 (文本, 命中中文行的条数, 总条数)。
    """
    zh_text = "\n".join(zh for _n, zh, _e in cues)
    ref_text = "\n".join(en for _n, _zh, en in cues)
    hot, warm, rest = [], [], []
    for wrong, canon in rules:
        if wrong in zh_text:
            hot.append((wrong, canon))
        elif wrong in ref_text:
            warm.append((wrong, canon))
        else:
            rest.append((wrong, canon))
    out, used = [], 0
    for wrong, canon in hot + warm + rest:
        line = f"{wrong} → {canon}"
        if used + len(line) + 1 > budget:
            break
        out.append(line)
        used += len(line) + 1
    return "\n".join(out), len(hot), len(out)


def select_rules_for_chunk(rules, chunk, budget: int = RULE_TEXT_BUDGET):
    """块级规则裁剪（v1.16.0）：只挑「本块」命中的 hot/warm 规则。

    `select_rules` 是全片一次性筛选：长片源规则文本可达预算上限（14000 字符），
    而单个块通常只涉及少数实体，把全片规则喂给每一块是纯浪费。这里对每块单独
    裁剪：本块中文行命中的错形必进（hot），本块参考行命中的次之（warm）。
    正确性说明：证据校验（validate_change / validate_rewrite）仍用全量规则，
    裁剪只影响提示词规模，不影响改动是否被采纳；块内裁剪结果为空时提示词
    显示（空），模型自然输出 []（块内本就没有知识库可解释的错形）。
    返回 (文本, 命中本块中文行的条数)。
    """
    zh_text = "\n".join(zh for _n, zh, _e in chunk)
    ref_text = "\n".join(en for _n, _zh, en in chunk)
    hot, warm = [], []
    for wrong, canon in rules:
        if wrong in zh_text:
            hot.append((wrong, canon))
        elif wrong in ref_text:
            warm.append((wrong, canon))
    out, used = [], 0
    for wrong, canon in hot + warm:
        line = f"{wrong} → {canon}"
        if used + len(line) + 1 > budget:
            break
        out.append(line)
        used += len(line) + 1
    return "\n".join(out), len(hot)


def rule_text(rules, cues_text: str, budget: int = RULE_TEXT_BUDGET) -> str:
    """（兼容旧接口）按文本命中挑选规则片段。新代码请用 `select_rules`。"""
    return select_rules(rules, [("0", cues_text, "")], budget)[0]


def fallback_rules_text(canonicals, verified_evidence: str = "",
                        budget: int = RULE_TEXT_BUDGET) -> str:
    """本块没有任何规则命中时的兜底规则文本（2026-11-24）。

    缺陷场景（断点续跑 / 再次校准）：上一轮已把错形改干净 ⇒ 本片 hot=0，
    `select_rules_for_chunk` 对每块返回空串，term 模型收到「术语知识库（空）」，
    除了「不动」无事可做——resume 之后整轮空转，还看不出原因。

    修复：注入**合法目标名清单**（canonicals 全集，按预算截断），告诉模型
    「哪些名字是知识库认可的」，并简单提示会话 A 级证据的存在。这不放水——
    证据校验仍用全量规则与 canonicals，提示词只影响模型想不想得起来该改什么。
    """
    names = sorted({str(c).strip() for c in (canonicals or []) if str(c).strip()},
                   key=lambda s: (-len(s), s))
    out = ["（本块未命中任何错形。以下为知识库官方名清单，仅作合法目标名参考；"
           "错形未知，不得为凑改动硬套。）"]
    buf, used = [], 0
    for n in names:
        if used + len(n) + 1 > budget:
            break
        buf.append(n)
        used += len(n) + 1
    if buf:
        out.append("、".join(buf))
    if verified_evidence:
        out.append(f"（本会话已收集官方/维基来源证据 {len(verified_evidence)} 字："
                   "查证到的新官方名同样可作为有据目标名。）")
    return "\n".join(out)


# ============================ 长片源特化：行宽 / 句子边界 ============================
def char_width(ch: str) -> float:
    """东亚宽字符（W/F/A）计 1.0，其余（半角）计 0.5 —— 与校准脚本同判据。"""
    return 1.0 if unicodedata.east_asian_width(ch) in ("W", "F", "A") else 0.5


def line_width(text: str) -> float:
    """整行显示宽度（以汉字为单位）。"""
    return sum(char_width(c) for c in text)


def _parse_span(time_line: str):
    """把 "00:00:01,000 --> 00:00:02,000" 解析为 (start_ms, end_ms)；失败返回 None。"""
    m = re.search(r"(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)",
                  time_line or "")
    if not m:
        return None
    g = [int(x) for x in m.groups()]
    return ((g[0] * 3600 + g[1] * 60 + g[2]) * 1000 + g[3],
            (g[4] * 3600 + g[5] * 60 + g[6]) * 1000 + g[7])


def _is_sentence_end(ref_line: str) -> bool:
    """参考行是否以一个完整句子收尾（句末标点，允许再跟闭合引号/括号）。"""
    s = (ref_line or "").strip()
    while s and s[-1] in _SENT_TAIL_SOFT:
        s = s[:-1].rstrip()
    return bool(s) and s[-1] in _SENT_TAIL


def _best_cut(cur, spans, backtrack: int = 4) -> int:
    """挑一个「句子边界」作为切点，返回下一块的首条下标（≥1）。

    首选「整块就是完整句子」——块末条的参考行以句末标点收尾时直接不切（cut=len）；
    否则向前回退最多 `backtrack` 条，找最后一个句末标点 / 时间间隙位置。
    """
    if cur and _is_sentence_end(cur[-1][2]):
        return len(cur)
    lo = max(1, len(cur) - backtrack)
    for idx in range(len(cur) - 1, lo - 1, -1):
        prev, nxt = cur[idx - 1], cur[idx]
        if _is_sentence_end(prev[2]):
            return idx
        if spans:
            a, b = spans.get(prev[0]), spans.get(nxt[0])
            if a and b and b[0] - a[1] >= _SENT_GAP_MS:
                return idx
    return len(cur)


def plan_chunks(cues, max_cues: int, max_chars: int, sentence_aware: bool = True,
                spans=None):
    """长片源切块：在条数/字符预算内切，并尽量回退到句子边界。

    为什么不能用纯贪心：双语片源里一句英文常跨 2~4 条 cue，机械切块会把同一句
    劈到两块，模型看不到后半句 ⇒ 中文只会被改得更碎。回退判据两条（取最靠后者）：
    ① 上一条的参考行以句末标点收尾；② 与下一条的时间间隙 ≥ _SENT_GAP_MS。
    保证每块至少 1 条、所有 cue 恰好覆盖一次、顺序不变。
    """
    if not sentence_aware:
        return _split_chunks(cues, max_cues, max_chars)
    size = lambda c: len(c[1]) + len(c[0]) + 4          # noqa: E731
    chunks, cur, chars = [], [], 0
    for cue in cues:
        ln = size(cue)
        if cur and (len(cur) >= max_cues or chars + ln > max_chars):
            cut = _best_cut(cur, spans)
            chunks.append(cur[:cut])
            cur = cur[cut:]
            chars = sum(size(c) for c in cur)
        cur.append(cue)
        chars += ln
    if cur:
        chunks.append(cur)
    return chunks


# ============================ 子进程：调用校准脚本 ============================
def run_script(python: str, script: str, args, log, cancel=None) -> tuple:
    """同步调用 subtitle_calib_merged.py 的某个子命令，返回 (rc, 输出文本)。"""
    cmd = [python, script] + [str(a) for a in args]
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    try:
        proc = subprocess.run(cmd, cwd=os.path.dirname(script), env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, encoding="utf-8", errors="replace",
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return proc.returncode, (proc.stdout or "").strip()
    except OSError as e:
        return 1, f"脚本调用失败: {e}"


# ============================ LLM 交互 ============================
SYSTEM_PROMPT = (
    "你是字幕术语校准助手。只做名词级术语校准，严格遵守：\n"
    "1) 只允许把「错形」替换成知识库里的官方名，禁止改写句子、增删语气词、"
    "调整标点、合并或拆分条目、翻译任何内容；\n"
    "2) 没有把握或未在知识库出现的，一律不要动；\n"
    "3) 条目里的第三列是原片语言的参考行，**只读**：禁止把它写进中文行、"
    "禁止翻译它、禁止用它的措辞替换已有中文；\n"
    "4) 中文行里的 [方括号标记]（如 [音乐]、[笑声]）与行首的 >> 说话人标记必须原样保留；\n"
    "5) 只输出严格 JSON 数组，元素形如 "
    '{"num":"12","new_zh":"替换后的完整中文行","reason":"错形 → 官方名"}；\n'
    "6) 没有任何改动时输出 []；不要输出解释、不要用 markdown 代码围栏。"
)

#: 整句重写风格（rewrite）：面向「机翻腔 / 跨 cue 断句」片源（如英语原声 + 谷翻的
#: reaction 片）。允许改写句子，但仍由代码侧守住硬契约（行数、标记、行宽、术语）。
REWRITE_SYSTEM_PROMPT = (
    "你是字幕校准助手，任务是把机翻（谷歌翻译等）的中文行改写成通顺、准确的中文。\n"
    "严格遵守：\n"
    "1) 只输出「中文行」的新文本；序号、时间轴、参考行一律不碰；\n"
    "2) 必须保留原行里所有 [方括号标记] 与行首的 >> 说话人标记（位置可微调，不得删除）；\n"
    "3) 术语一律用知识库里的官方名；中文行里出现「错形」必须替换成官方名，"
    "宁可不改也不能留着错形；\n"
    "4) 改写要点：理顺机翻的语序与断句，修掉代词/主宾颠倒、把被直译的虚词去掉；"
    "原句若跨越相邻条目，本轮只改自己这条，但要保证与相邻条目拼起来读得通；\n"
    "5) 单行长度控制在 32 个汉字当量以内（英文按半角计 0.5），宁可精简不要啰嗦；\n"
    "6) 不得新增原文没有的信息；不得把参考行里的专名音译进中文（知识库给了官方名的除外）；\n"
    "7) 只输出严格 JSON 数组，元素形如 "
    '{"num":"12","new_zh":"改写后的完整中文行","reason":"简述依据（如：语序理顺 / 错形→官方名）"}；\n'
    "8) 不需要改动的条目不要出现在结果里；全部无需改动时输出 []。"
)
STYLE_SYSTEM = {"term": SYSTEM_PROMPT, "rewrite": REWRITE_SYSTEM_PROMPT}

#: 联网查证工具说明（web 可用时追加到系统提示词尾部，2026-09-20）
WEB_TOOL_NOTE = (
    "【联网查证】遇到知识库里没有的疑似错形、或对官方名没有把握时，"
    "**先只输出一个工具请求 JSON 数组**（不是改动数组），元素形如 "
    '{"tool":"web_search","query":"鸣潮 卡提希娅 官方名称"} 或 '
    '{"tool":"web_fetch","url":"https://…"}；每次最多 2 个请求，只准查术语/专名'
    "（禁止查整句台词或上传字幕原文）；收到【联网查证结果】后必须直接输出最终"
    "改动 JSON 数组，不得再请求工具；查证不到就维持不改。\n"
)

#: 音画证据工具说明（media 可用时追加到系统提示词尾部，2026-10-12）。
#: 与联网查证同构：先只输出工具请求数组，证据回填后直接给结论。
#: 证据规则源自 FineSub fragment_corr_role_audio / evidence_pack_usage。
MEDIA_TOOL_NOTE = (
    "【音画证据】对疑似误听（专名/同音词/口误）或丢弃候选没有把握时，可请求"
    "源媒体的音画证据（只读）：\n"
    '  {"tool":"audio_evidence","start":123.4,"end":126.8,"num":"42"} —— '
    "从源媒体裁该区间音频重转写，回填「第二模型听到了什么」；\n"
    '  {"tool":"frame_evidence","start":123.4,"end":126.8,"num":"42"} —— '
    "同区间抽帧回填画面文字/界面描述。\n"
    "start/end 为该 cue 时间轴的**秒数**（可省略 num）；每次最多 2 个请求；"
    "收到【音画证据】后必须直接输出最终改动 JSON 数组，不得再请求工具。\n"
    "证据规则：① 证据只读且可能出错，采信前与 ASR 文本、知识库交叉验证；"
    "②「听成了什么」以音频证据为准（可推翻前置结论），但知识库沉淀的固定译名"
    "与设定不由听觉裁决；③ 画面文字只是证据，不是字幕——不要为画面上出现、"
    "但未说出的文字输出内容；④ 证据与知识库冲突时不静默取舍，把冲突写进 "
    "reason；⑤ 取证据失败就维持不改。\n"
)


def style_system_prompt(style: str, web: bool = False, media: bool = False) -> str:
    """按风格取系统提示词；web/media=True 时追加对应的工具说明。"""
    sys_txt = STYLE_SYSTEM.get(style, SYSTEM_PROMPT)
    if web:
        sys_txt += WEB_TOOL_NOTE
    if media:
        sys_txt += MEDIA_TOOL_NOTE
    return sys_txt


_RE_TOOL_JSON = re.compile(r"\[\s*\{.*?\}\s*\]", re.S)


def parse_tool_requests(raw: str):
    """从模型回复里识别「工具请求」；不是工具请求则返回 []。

    判定：能解析成 JSON 数组，且**所有**元素都带 tool 字段（混在改动数组里的
    tool 元素不算——那由 parse_changes 当非法条目拒绝，防止模型把两条通道搅浑）。
    """
    if not raw or '"tool"' not in raw:
        return []
    s = raw.strip()
    if "```" in s:
        for seg in [x.strip() for x in s.split("```")]:
            if seg.startswith("json"):
                seg = seg[4:].strip()
            if seg.startswith("["):
                s = seg
                break
    start = s.find("[")
    if start < 0:
        return []
    m = _RE_TOOL_JSON.search(s, start)
    if not m:
        return []
    try:
        data = json.loads(m.group(0))
    except ValueError:
        return []
    if not isinstance(data, list) or not data:
        return []
    reqs = []
    for item in data:
        if not isinstance(item, dict) or not str(item.get("tool") or "").strip():
            return []
        req = {"tool": str(item.get("tool")).strip().lower(),
               "query": str(item.get("query") or "").strip(),
               "url": str(item.get("url") or "").strip()}
        # 音画证据工具（2026-10-12）：区间秒数 + 可选 cue 序号，原样透传
        for k in ("start", "end"):
            try:
                req[k] = float(item.get(k))
            except (TypeError, ValueError):
                req[k] = None
        req["num"] = str(item.get("num") or "").strip()
        reqs.append(req)
    # v2（2026-11-18）：这里不再截断到 2 —— 由调用方 `_ask_block` 截断并
    # 明确告知模型「其余未执行」，避免模型以为所有请求都已回填。
    return reqs[:8]


#: 音画证据工具名（run_tools 分发用）
MEDIA_TOOLS = ("audio_evidence", "frame_evidence")

#: 会话级「A 级来源证据」累积上限（字符）。只收 official/wiki 命中的
#: 标题+摘要——A 级来源里 literally 出现的名字，才允许作为名词级改动的依据。
MAX_VERIFIED_EVIDENCE_CHARS = 20000
VERIFIED_TIERS = ("official", "wiki")
_VERIFIED_LOCK = threading.Lock()


def _absorb_verified(web, query, stats):
    """把一次联网检索的 A 级命中并入会话证据（stats["verified_evidence"]）。

    仅 tier ∈ {official, wiki} 的标题+摘要入证据；community/other 一律丢弃
    （社区帖与聚合页不能作为官方名的采纳依据）。要求 web 提供
    `search_structured`；旧版 make_tools（只有 search/fetch）时静默跳过，
    行为与旧版完全一致。幂等：已在证据里的片段不重复追加。
    """
    if not isinstance(stats, dict) or not isinstance(web, dict):
        return
    fn = web.get("search_structured")
    if not callable(fn):
        return
    try:
        hits = fn(query) or []
    except Exception:  # noqa: BLE001 — 收集失败不影响工具回填主链路
        return
    bits = []
    for h in hits:
        if not isinstance(h, dict):
            continue
        if str(h.get("tier") or "") not in VERIFIED_TIERS:
            continue
        title = str(h.get("title") or "").strip()
        snippet = str(h.get("snippet") or "").strip()
        piece = "\n".join(x for x in (title, snippet) if x).strip()
        if piece:
            bits.append(piece)
    if not bits:
        return
    with _VERIFIED_LOCK:
        cur = str(stats.get("verified_evidence") or "")
        add = "\n".join(b for b in bits if b not in cur)
        if not add:
            return
        merged = (cur + "\n" + add).strip() if cur else add
        stats["verified_evidence"] = merged[-MAX_VERIFIED_EVIDENCE_CHARS:]


def run_tools(reqs, web, media=None, stats=None):
    """执行工具请求列表，返回回填文本（每条结果一节）。

    web 为 make_tools() 产物（search/fetch/search_structured）；media 为
    calib_media_agent.make_tools() 产物（audio_evidence/frame_evidence）。
    两类工具可混合出现在同一轮（每次总计仍限 2 个请求）。
    stats（可选，通常是 result）：web_search 执行后把 A 级来源命中并入
    stats["verified_evidence"]，供后续 validate_change/validate_rewrite
    作为「官方名 literally 见于官方/维基来源」的采纳依据；不传则纯回填。
    """
    parts = []
    for r in reqs:
        tool = r.get("tool") or ""
        try:
            if tool in ("web_search", "search") and web and web.get("search"):
                out = web["search"](r.get("query"))
                _absorb_verified(web, r.get("query"), stats)
            elif tool in ("web_fetch", "fetch") and web and web.get("fetch"):
                out = web["fetch"](r.get("url"))
            elif tool in MEDIA_TOOLS and media and media.get(tool):
                out = media[tool](r.get("start"), r.get("end"))
            else:
                avail = ["web_search/web_fetch"] if web else []
                if media:
                    avail.append("audio_evidence/frame_evidence")
                out = ("未知工具 %r，当前可用工具仅 %s。"
                       % (tool, "、".join(avail) or "（无）"))
        except Exception as e:  # noqa: BLE001
            out = f"工具执行异常：{type(e).__name__}: {e}"
        try:
            from features.calibrate import telemetry as _tel
            _tel.emit("ai", "tool_call", tool=tool, request=r, result=str(out))
        except Exception:
            pass
        parts.append(str(out))
    return "\n\n".join(parts)


def _esc(text: str) -> str:
    """条目内的真实换行转成字面 \\n（单行传输），反斜杠先转义避免歧义。"""
    return (text or "").replace("\\", "\\\\").replace("\t", " ").replace("\n", "\\n")


def _unesc(text: str) -> str:
    """`_esc` 的逆变换（v1.16.0）：字面 \\n → 真实换行；\\\\ → \\。

    旧版断点续跑读取只做 `.replace("\\\\n", "\\n")`，与 `_esc` 的双重转义不对称：
    含真实反斜杠的文本（如 `C:\\path`）落盘后还原成 `C:\\\\path`，导致二次校准时
    参考行对不上、防回退比对失真。这里用单遍扫描同时还原两类转义，顺序天然安全。
    """
    s = text or ""
    out, i, n = [], 0, len(s)
    while i < n:
        if s[i] == "\\" and i + 1 < n:
            c = s[i + 1]
            if c == "n":
                out.append("\n")
                i += 2
                continue
            if c == "\\":
                out.append("\\")
                i += 2
                continue
        out.append(s[i])
        i += 1
    return "".join(out)


def _baseline_evidence_diff(src_path: str, base_path: str):
    """src→base 的逐 cue 差异 = 「基线/上轮已改项」证据（P2-6 resume 场景兜底）。

    引擎证据文件（--evidence）只在跑脚本基线时产生；resume_from / 二轮场景没有
    该文件，用这份 diff 顶上——模型照样能看到「这些行已经被机械层改过」，
    不再因 hot==0 把整块当漏校重提或无从下手。
    """
    try:
        _l1, scues, _a, _b = parse_srt(src_path)
        _l2, bcues, _c, _d = parse_srt(base_path)
    except Exception:                    # noqa: BLE001 解析失败不影响主流程
        return []
    bmap = {c.num: c for c in bcues}
    out = []
    for c in scues:
        d = bmap.get(c.num)
        if d is None:
            continue
        old = "\n".join(c.zh_lines)
        new = "\n".join(d.zh_lines)
        if old == new or not (old and new):
            continue
        olds, news = _diff_segments(old, new)
        out.append({"num": str(c.num), "wrong": "".join(olds), "right": "".join(news),
                    "src": "baseline", "ctx": False, "ref": c.ref_line})
    return out


def evidence_text_for_chunk(base_evidence, chunk, limit: int = 80) -> str:
    """把引擎证据包里属于本块的条目渲染成提示词片段（P2-6）。

    形如 `#12 恩德菲尔德→Endfield（term）`；ctx 命中的标 `[ctx]`。超长截断，
    避免长片源把提示词撑爆——证据是佐证，不是逐条对齐的全文。
    """
    nums = {str(c[0]) for c in chunk}
    rows = [e for e in (base_evidence or []) if str(e.get("num")) in nums]
    out = []
    for e in rows[:limit]:
        tag = str(e.get("src") or "term") + ("/ctx" if e.get("ctx") else "")
        out.append(f"#{e.get('num')} {e.get('wrong')}→{e.get('right')}（{tag}）")
    if len(rows) > limit:
        out.append(f"…… 本块另有 {len(rows) - limit} 条基线改动（略）")
    return "\n".join(out)


def build_user_prompt(mode_flag: str, rules_text: str, chunk, round_no: int,
                      style: str = "term", with_ref: bool = True,
                      prev_text: str = "", scope_text: str = "",
                      feedback: str = "", evidence: str = "",
                      media_evidence: str = "", base_evidence: str = "") -> str:
    """组装单块请求：知识库片段 + 待校准条目 + 本轮约束。

    条目固定三列 `序号<TAB>中文行<TAB>参考行`（参考行可为空）：双语片源的参考行是
    最强判据，长片源上「给不给参考行」直接决定模型能不能对齐专名（2026-09-14 起默认给）。
    round_no>1 时额外注入上一轮已确认改动，防止模型在二次校准里把改对的名字改回去。
    v1.16.0：invalid/truncated 重问时经 `feedback` 注入上次失败的具体原因与
    整改要求——模型看到具体错误比笼统的「再试一次」命中率高得多。
    """
    cols = (lambda num, zh, en: f"{num}\t{_esc(zh)}\t{_esc(en)}") if with_ref \
        else (lambda num, zh, _en: f"{num}\t{_esc(zh)}")
    body = "\n".join(cols(num, zh, en) for num, zh, en in chunk)
    header = f"【片源模式】{MODE_NAME.get(mode_flag, mode_flag or '中英双语')}"
    if style == "rewrite":
        header += "｜【校准风格】整句重写（可理顺语序，但硬契约不变）"
    extra = ""
    if scope_text:
        extra += scope_text + "\n"
    if feedback:
        extra += "【上一次回复的问题（必须整改）】\n" + feedback + "\n\n"
    if round_no > 1:
        extra += ("这是第 %d 轮复查：上一轮的结果已经写回，请只挑出仍然残留的问题；"
                  "下面列出上一轮已确认的改动，**不得回退**。\n" % round_no)
    if prev_text:
        extra += "【上一轮已确认改动（只读，不得回退）】\n" + prev_text + "\n\n"
    if base_evidence:
        # P2-6：引擎逐条证据（基线到底按哪条规则改的）。模型据此知道「这些错形
        # 已经被机械层修好」，不必再提同一改动、也不会把这些行当成漏校。
        extra += ("【基线已改动证据（引擎逐条记录，只读；这些错形已修好，禁止回退，"
                  "也无需重复提出）】\n" + base_evidence + "\n\n")
    guide = ("请输出需要修改的条目 JSON 数组（保持 \\n 转义与原文一致；"
             "new_zh 必须是完整的整条中文行）。" if style == "term" else
             "请输出需要改写的条目 JSON 数组（new_zh 是改写后的完整整条中文行，"
             "保持 \\n 转义与原文行数一致）。")
    return (header + "\n" + extra
            + "【术语知识库（错形 → 官方名）】\n" + (rules_text or "（空）") + "\n\n"
            + ("【待校准条目（每行三列：序号<TAB>中文行<TAB>参考行(原片语言，只读)）】\n"
               if with_ref else
               "【待校准条目（每行：序号<TAB>中文行；\\n 表示该条内的换行）】\n")
            + body + "\n\n" + guide
            + (("\n\n【联网查证结果（你上一轮工具请求的回填，只读证据）】\n"
                + evidence) if evidence else "")
            + (("\n\n【音画证据（你上一轮工具请求的回填，只读证据）】\n"
                + media_evidence) if media_evidence else ""))


def parse_changes(raw: str):
    """从模型回复里解析改动列表；返回 (changes, status)。

    status 三态，区分「正常无改动」与「真的没拿到数据」：
      "ok"＝拿到完整 JSON 数组（空数组 []＝这块无需改动，正常）；
      "truncated"＝数组未闭合，疑似被 max_tokens 截断；
      "invalid"＝空回复或 JSON 损坏，无法采信。
    """
    if not raw:
        return [], "invalid"
    s = raw.strip()
    if "```" in s:                      # 容忍代码围栏
        segs = [x.strip() for x in s.split("```")]
        for seg in segs:
            if seg.startswith("json"):
                seg = seg[4:].strip()
            if seg.startswith("["):
                s = seg
                break
    start = s.find("[")
    if start < 0:
        return [], "invalid"   # 连 "[" 都没有：拒绝语/错误页，不是截断
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "[":
            depth += 1
        elif s[i] == "]":
            depth -= 1
            if depth == 0:
                try:
                    data = json.loads(s[start:i + 1])
                except ValueError:
                    fixed = _repair_json(s[start:])
                    if not fixed:
                        return [], "invalid"
                    return fixed, "ok"
                return (data if isinstance(data, list) else []), "ok"
    repaired = _repair_json(s[start:])
    if repaired:
        return repaired, "ok"   # 尾部半条被丢弃，完整部分照常采纳
    return [], "truncated"


def _parse_rejects(raw: str):
    """解析评审智能体的 {"reject":[...]} 回复 → {序号: 理由}。

    解析不出（空回复 / 格式不合 / 异常）时返回 None，调用方按"本次评审放行"降级——
    评审是**加严**手段，不能因为评审方抽风就把主流程卡死。
    """
    if not raw:
        return None
    s = raw.strip()
    if "```" in s:
        for seg in (x.strip() for x in s.split("```")):
            if seg.startswith("json"):
                seg = seg[4:].strip()
            if seg.startswith("{"):
                s = seg
                break
    st = s.find("{")
    if st < 0:
        return None
    depth = 0
    for i in range(st, len(s)):
        if s[i] == "{":
            depth += 1
        elif s[i] == "}":
            depth -= 1
            if depth == 0:
                try:
                    obj = json.loads(s[st:i + 1])
                except ValueError:
                    return None
                if not isinstance(obj, dict):
                    return None
                out = {}
                for it in (obj.get("reject") or []):
                    if isinstance(it, dict):
                        n = str(it.get("num") or it.get("index") or "").strip()
                        if n:
                            out[n] = str(it.get("reason") or "评审驳回")[:80]
                return out
    return None


def build_review_prompt(chunk, changes):
    """组装评审智能体的用户提示：本块原文 + 待评审的改动提案（只读）。"""
    old_map = {num: zh for num, zh, _e in chunk}
    lines = ["【本块字幕原文】（序号 / 中文行 / 英文参考行）"]
    for num, zh, en in chunk:
        lines.append(f"{num}\t{zh}" + (f"\t{en}" if en else ""))
    lines.append("")
    lines.append("【待评审的改动提案】（序号 / 原中文 / => / 提议中文）")
    for item in changes:
        # v1.16.5 修复：模型可能返回非对象元素（parse_changes 不做类型过滤，
        # _merge_changes 处有 isinstance 兜底）；集群评审路径此处同样兜底，
        # 否则直接 .get 会抛 AttributeError 打断整轮评审。
        if not isinstance(item, dict):
            continue
        num = str(item.get("num") or item.get("index") or "").strip()
        new = str(item.get("new_zh") or item.get("text") or "").replace(
            chr(92) + "n", "\n")
        lines.append(f"{num}\t{old_map.get(num, '')}\t=>\t{new}")
    lines.append("")
    lines.append('只输出 JSON：{"reject":[{"num":"...","reason":"..."}]}；'
                 '全部通过输出 {"reject":[]}。')
    return "\n".join(lines)


def _repair_json(bad: str):
    """内置 JSON 抢救器（v1.16.0）：对未闭合/半坏的数组尽力修复，修不出返回 []。

    旧版依赖可选第三方库 json_repair，未安装时截断数组的完整前半段会被整体
    丢弃、再花一整轮拆块重问。这里内置等价的核心策略，零依赖：
      1) 逐条抢救：扫描顶层对象的配对（正确处理字符串内的引号/转义/嵌套），
         每拿到一个完整对象就解析入列；尾部残缺记录直接丢弃——
         宁可少改不可错改（对标 Harness：错误反馈也是接口的一部分）；
      2) 单条解析失败再做轻度修补（单引号、未转义的真实换行、尾逗号）。
    """
    if not bad:
        return []
    s = bad.strip()
    if s.startswith("["):
        s = s[1:].lstrip()

    def _loads_obj(t: str):
        t = t.strip().rstrip(",").strip()
        if not t:
            return None
        for cand in (t, t.replace("'", '"'),
                     t.replace("\r", "").replace("\n", "\\n")):
            try:
                v = json.loads(cand)
            except ValueError:
                continue
            if isinstance(v, dict):
                return v
        return None

    out, depth, start = [], 0, -1
    in_str = esc = False
    for i, ch in enumerate(s):
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            if depth == 0:
                start = i
            depth += 1
        elif ch in "}]":
            if depth:
                depth -= 1
                if depth == 0 and start >= 0:
                    v = _loads_obj(s[start:i + 1])
                    if v is not None:
                        out.append(v)
                    start = -1
    return out


# ============================ 改动校验（证据链） ============================
def _longest_match_replace(text: str, hits):
    """按键长降序、互不重叠的单遍最长匹配替换（ModeIndex.replace_longest 语义）。

    与 `calib_core.acindex.Automaton.replace_longest` / `ModeIndex.replace_longest`
    同判据：从左到右扫描，每个位置取**最长**命中键，替换后跳过该区间，插入的
    目标名不再参与后续匹配。`calib_core.replace.apply_map` 的按键长降序串行
    `str.replace` 在「目标名里含有另一个键」时会产生二次替换（`_check_term_hazards`
    记录的叠字隐患），本函数按单遍语义天然规避。

    返回 (新文本, 采纳的 (wrong, canon) 列表)。
    """
    pairs = sorted({(str(w), str(c)) for w, c in (hits or [])
                    if w and c and w != c},
                   key=lambda kv: (-len(kv[0]), kv[0]))
    if not pairs:
        return text, []
    out, used, i, n = [], [], 0, len(text)
    while i < n:
        hit = None
        for w, c in pairs:          # 已按键长降序：首个 startswith 命中即最长
            if text.startswith(w, i):
                hit = (w, c)
                break
        if hit:
            out.append(hit[1])
            used.append(hit)
            i += len(hit[0])
        else:
            out.append(text[i])
            i += 1
    return "".join(out), used


def _candidates(old: str, hits, limit: int = 60):
    """「把错形换成官方名」的**唯一确定性**结果集合（2026-11-24 重写）。

    旧版用栈穷举替换顺序（短键先行 / 长键先行都试），候选集里混进了
    「短错形先替换、剩下的字再拼回去」的伪结果——实测
    `validate_change("西吉兰机甲", "西格莉卡兰机甲")` 被判 True（污染入口：
    模型把「西吉兰」换成「西格莉卡」后残留「兰机甲」，拼出知识库里不存在的名字）。

    修复：只接受**最长匹配、互不重叠**的单遍结果（与 apply_map/ModeIndex 一致），
    候选集恒为 {old, 唯一结果}；短键先行 / 级联结果一律不进候选，由调用方的
    diff 分支按「名词级 + 官方名」重新裁决。

    `limit` 仅为兼容旧调用签名保留（唯一候选天然 ≤2 个）。
    """
    new, _used = _longest_match_replace(old, hits)
    if new == old:
        return {old}
    return {old, new}


def _diff_segments(old: str, new: str):
    """返回 (替换掉的片段列表, 新写入的片段列表)。"""
    import difflib
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    olds, news = [], []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag in ("replace", "delete"):
            olds.append(old[i1:i2])
        if tag in ("replace", "insert"):
            news.append(new[j1:j2])
    return olds, news


def validate_change(old: str, new: str, rules, excludes, canonicals,
                    ref_line: str = "", verified_evidence: str = "",
                    evidence=None) -> tuple:
    """校验一处改动是否合法，返回 (是否接受, 依据说明, 是否疑似新错形)。

    判定顺序：
      1) 结构：空文本、行数变化 → 直接拒绝（保证「格式一字不动」）；
      2) 命中负向排除（替换后参考行命中正则）→ 拒绝；
      3) 知识库规则可完全解释 → 接受（依据：xx → 官方名）；
      4) 否则看差异片段：新写片段必须落在官方名上（知识库 canonicals **或**
         本会话 A 级来源证据 verified_evidence 里 literally 出现）、且被替换
         片段足够短（名词级）→ 接受并标记「疑似新错形，建议 learn 沉淀」；
      5) 其余一律拒绝。

    verified_evidence（2026-11-24）：本会话联网查证中 official/wiki 级来源
    命中的「标题+摘要」拼接文本。默认空串 ⇒ 判定与旧版逐字等价。
    evidence（2026-11-24 P2-6）：本 cue 的引擎基线证据（[{wrong,right,src,ctx}]）。
    基线已把某错形换成某官方形时，模型在改写/润色中沿用该对替换属于**已知证据**，
    不再按「无知识库依据」挡回（resume 后 hot==0 的死锁即由此打破）。
    """
    if not new.strip():
        return False, "校准后为空", False
    if new.count("\n") != old.count("\n"):
        return False, "行数与原文不符（会改动格式）", False
    if new == old:
        return False, "与原文相同", False
    # 规则命中（长错形优先）
    hits = [(w, c) for w, c in rules if w in old and w != c]
    if hits:
        cands = _candidates(old, hits, limit=60)
        if new in cands:
            used = [f"{w} → {c}" for w, c in hits if w not in new and c in new]
            detail = "；".join(dict.fromkeys(used)) or "按知识库规则替换"
            for w, rx in excludes:
                # 只有该错形确实被替换掉（w 已不在新文本里）才构成「违反负向排除」。
                # 原文保留「抽卡游戏」这类合法写法必须放行，否则写抽卡被拒、写别的又被判
                # 改坏官方名，模型无路可走（2026-12-05 job-1796456205090-2 chunk-001 死锁）。
                if w in old and w not in new and rx:
                    try:
                        if re.search(rx, ref_line or ""):
                            return False, f"命中负向排除（{w} /{rx}/）", False
                    except re.error:
                        pass
            return True, detail, False
    olds, news = _diff_segments(old, new)
    if not news:
        return False, "无可识别改动", False
    if any(len(x) > 16 for x in olds):
        return False, "改动跨度过大（非名词级）", False
    joined = "".join(news)
    if len(joined) > 40:
        return False, "新增文本过多（疑似改写）", False
    hit_canon = [c for c in canonicals if len(c) >= 2 and c in joined]
    # A 级证据佐证：新写文本里「新引入且 ≥2 字」的片段 literally 出现在
    # 官方/维基来源文本里（与 canonicals 同一放行口、同一跨度约束）。
    ev_hit = _verified_hit(old, new, verified_evidence)
    if (hit_canon or ev_hit) and all(len(x) <= 12 for x in olds):
        if hit_canon:
            why = "疑似新错形 → " + "、".join(hit_canon[:3])
            if ev_hit:
                why += f"；官方来源佐证「{ev_hit[:30]}」"
        else:
            why = f"官方来源佐证「{ev_hit[:40]}」"
        return True, why + "（建议 learn 沉淀）", True
    if evidence and news:
        # 基线证据放行：新文本里含基线已确认的官方形，且被替换片段仍在原文里
        # （模型是在基线之上做句子级整合，不是在无依据地造新名）。
        for e in evidence:
            w, r = str(e.get("wrong") or ""), str(e.get("right") or "")
            if r and w and r in new and w in old and w not in new:
                why = f"基线已改项佐证（{w}→{r}，来源 {e.get('src') or 'baseline'}）"
                return True, why, False
    return False, "无知识库依据且未落在官方名上", False


#: A 级证据 2-gram 索引缓存（会话证据只在工具轮更新，逐条改动复用）
_VERIFIED_GRAMS_CACHE = {"ev": None, "grams": frozenset()}


def _verified_grams(ev: str):
    """证据文本的 2-gram 集合（≤20KB，逐条校验时复用，避免重复扫描）。"""
    if _VERIFIED_GRAMS_CACHE["ev"] == ev:
        return _VERIFIED_GRAMS_CACHE["grams"]
    grams = frozenset(ev[k:k + 2] for k in range(len(ev) - 1))
    _VERIFIED_GRAMS_CACHE.update({"ev": ev, "grams": grams})
    return grams


#: 佐证覆盖率下限（2026-11-24 收尾硬化 B）：所有佐证片段合计须覆盖 diff 新写区间
#: 的**严格大于**此比例。取 0.6 的含义：「余烬燃起→永明的烈焰燃起」里只有公共
#: 前缀「永明的」被佐证（3/5）正好挡下（半佐证前缀放行未佐证全名），而
#: 「卡提希娅很强！」这种名字全佐证 + 1 个标点（2/3）、或一行两个官方名各自被
#: 佐证（并集 3/3）照常放行。过严会退回 0 采纳，故只卡「主体未被佐证」。
_VERIFIED_COVER_MIN = 0.6


def _verified_hit(old: str, new: str, verified_evidence: str) -> str:
    """new 中「新引入且 literally 见于 A 级证据」的最长片段（无则返回 ""）。

    四条同时成立才算命中：
      1) 片段 ≥2 字（单字在证据里出现概率太高，不能当专名依据）；
      2) 片段**不在原文里**（只重复原文的片段不是「查证到的新名」）；
      3) 片段与 diff 的新写区间有交集（防止证据里的公共前缀「永明的」被
         拿来放行「永明的烈焰」这类未佐证改写）；
      4) 覆盖率守卫（2026-11-24 B）：所有命中片段的并集须覆盖新写区间
         **严格大于** `_VERIFIED_COVER_MIN` 的字符——只佐证到一个公共前缀、
         新写的名字主体没被佐证时，不算「查证到的官方名」。
    为什么不用 diff 的新写片段直接查证据：模型输出的是整行新文本，diff 会把
    官方名切成「焰」这类 1 字碎片（与「烬」同位置匹配），按碎片判证据会导致
    「查到了官方名却永远放不过闸门」——正是本次要修的缺陷。
    命中区间一定以某个 2-gram 开头，先按 2-gram 快速筛起点，再向后扩到最长
    （上限 40 字，官方名长度量级），复杂度对字幕行可忽略。
    """
    ev = verified_evidence or ""
    if not ev or not new:
        return ""
    import difflib
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    changed = set()
    for tag, _i1, _i2, j1, j2 in sm.get_opcodes():
        if tag in ("replace", "insert"):
            changed.update(range(j1, j2))
    if not changed:
        return ""
    grams = _verified_grams(ev)
    best = ""
    covered = set()                # 被佐证片段覆盖到的新写字符（可多段并集）
    n = len(new)
    for i in range(n - 1):
        if new[i:i + 2] not in grams:
            continue
        j = i + 2
        while j < n and j - i < 40 and new[i:j + 1] in ev:
            j += 1
        sub = new[i:j]
        if sub in old:
            continue
        hit = changed.intersection(range(i, j))
        if not hit:
            continue
        covered |= hit
        if len(sub) > len(best):
            best = sub
    if not best or len(covered) <= _VERIFIED_COVER_MIN * len(changed):
        return ""
    return best


# ---- 整句重写模式的证据校验（2026-09-14 新增）----
_RE_LATIN_WORD = re.compile(r"[A-Za-z][A-Za-z0-9'’\-]*")
_RE_TAG_ANY = re.compile(r"\[[^\[\]]{0,24}\]")
_RE_LEAD_GT = re.compile(r"^\s*>>+\s*")

#: 官方名被更长规则错形整段覆盖时的保护：不再误判「改坏了官方名」。
def _rewrite_lost_canonicals(old: str, new: str, rules, canonicals) -> list:
    """返回重写后真正被改坏的官方名列表。

    原判定 `c in old and c not in new` 会把「官方名恰好是另一个专名的子串」
    误判成改坏：例如 pgr 的规则「斯普林菲尔德 → 春田步枪」是合法替换，
    但官方名集合里另有「菲尔德」，替换后 `c in new` 为假即被拒。
    因此逐个检查 `old` 中 `c` 的出现：若某次出现完整落在一条**已生效规则**
    （`w in old`、`w not in new`、右形 `r in new`）的错形区间内，这次出现
    属于正常术语替换；只有存在未被规则合法覆盖的出现，才算改坏官方名。
    """
    lost = []
    applied = [(w, r) for w, r in rules
               if w and r and w != r and len(w) > 1 and w in old and w not in new and r in new]
    for c in canonicals:
        if len(c) < 2 or c not in old or c in new:
            continue
        start = 0
        broken = False
        while True:
            idx = old.find(c, start)
            if idx < 0:
                break
            end = idx + len(c)
            covered = False
            for w, _r in applied:
                wstart = 0
                while True:
                    wi = old.find(w, wstart)
                    if wi < 0:
                        break
                    if wi <= idx and wi + len(w) >= end:
                        covered = True
                        break
                    wstart = wi + 1
                if covered:
                    break
            if not covered:
                broken = True
                break
            start = idx + 1
        if broken:
            lost.append(c)
    return lost


def validate_rewrite(old: str, new: str, rules, excludes, canonicals,
                     ref_line: str = "", width_limit: float = MAX_LINE_WIDTH,
                     verified_evidence: str = "", evidence=None):
    """整句重写（rewrite）模式的证据校验：允许改写，但硬契约一条都不能破。

    与 `validate_change`（名词级）的区别：不再要求「改动能被知识库完全解释」
    （机翻腔的语序调整本来就没有对应规则），改为逐条断言「没有破坏什么」：
      1) 结构：空文本 / 行数变化 / 与原文相同 → 拒绝；
      2) 行首 `>>` 与所有 `[方括号标记]` 必须在（位置可微调，不得少）；
      3) 原文命中的错形不得残留在结果里（必须换成官方名）；
      4) 原文已有的官方名（长度 ≥2）不得被改坏；
      5) 行宽 ≤ `width_limit` 汉字当量（超了就是写太长，直接拒）；
      6) 长度膨胀 ≤ REWRITE_GROWTH 且受 REWRITE_MIN_LEN 保护（防注水）；
      7) 新增的拉丁串只允许是知识库里的官方英文名（防塞英文 / 私自音译）；
         2026-11-24 起，本会话 A 级来源证据里出现过的英文串同样放行
         （官方英文名 literally 见于官方/维基来源）；
      8) 命中负向排除 → 回滚。
    verified_evidence 默认空串 ⇒ 判定与旧版逐字等价。
    返回 (是否接受, 依据说明, 是否提示人工复核)。
    """
    if not new.strip():
        return False, "改写后为空", False
    if new.count("\n") != old.count("\n"):
        return False, "行数与原文不符（会改动格式）", False
    if new == old:
        return False, "与原文相同", False

    for tag in _RE_TAG_ANY.findall(old):            # 2) 标记保护
        if tag not in new:
            return False, f"丢失标记 {tag}", False
    if _RE_LEAD_GT.match(old) and not _RE_LEAD_GT.match(new):
        return False, "丢失行首 >> 说话人标记", False

    hits = [(w, c) for w, c in rules if w in old and w != c]
    kept = [f"{w} → {c}" for w, c in hits if w in new and c not in new]
    if kept:                                        # 3) 错形不得残留
        return False, "残留错形未替换（" + "、".join(kept[:3]) + "）", False

    lost = _rewrite_lost_canonicals(old, new, rules, canonicals)
    if lost:                                        # 4) 已有官方名不得改坏
        return False, "改坏了官方名（" + "、".join(lost[:3]) + "）", False

    w = max((line_width(x) for x in new.split("\n")), default=0.0)
    if w > width_limit:                             # 5) 行宽
        return False, f"改写后行宽 {w:.1f} 超过 {width_limit:.0f} 汉字当量", False

    if len(new) > max(REWRITE_MIN_LEN, int(len(old) * REWRITE_GROWTH)):
        return False, f"改写后长度 {len(new)} 相对原文 {len(old)} 膨胀过大", False

    allow = set(LATIN_ALLOW) | {c for c in canonicals if _RE_LATIN_WORD.fullmatch(c or "")}
    if verified_evidence:
        # 官方/维基来源里出现过的英文串＝有据可查的官方英文名，放行
        allow |= set(_RE_LATIN_WORD.findall(verified_evidence))
    if evidence:
        # P2-6：基线已把某错形改成含拉丁的官方名（如 Endfield）→ 该拉丁串有据可查，
        # 模型在改写中沿用它不是「私自塞英文」。
        for e in evidence:
            allow |= set(_RE_LATIN_WORD.findall(str(e.get("right") or "")))
    known = set(_RE_LATIN_WORD.findall(old)) | {c for c in canonicals if c in old}
    for tok in dict.fromkeys(_RE_LATIN_WORD.findall(new)):   # 7) 不得新增拉丁
        if tok in known or tok in allow:
            continue
        return False, f"新增了原文没有的拉丁词 {tok!r}", False

    for w0, rx in excludes:                          # 8) 负向排除
        # 只有错形真的被换掉（w0 不在 new）才算违反；原文保留「抽卡游戏」是合法写法。
        # 否则保留被拒、换掉又被第 4 条判「改坏官方名」，整块无解
        # （2026-12-05 job-1796456205090-2 chunk-001）。
        if w0 in old and w0 not in new and rx:
            try:
                if re.search(rx, ref_line or ""):
                    return False, f"命中负向排除（{w0} /{rx}/）", False
            except re.error:
                pass

    used = [f"{w2} → {c2}" for w2, c2 in hits if c2 in new]
    why = "整句重写"
    if used:
        why += "（" + "；".join(list(dict.fromkeys(used))[:3]) + "）"
    return True, f"{why}｜行宽 {w:.1f}", False


def build_reject_feedback(items, style: str = "term") -> str:
    """把「本块被拒改动」组装成整改反馈（2026-11-24 拒绝整改回路）。

    items = [(num, old, new, why), ...]。反馈必须给出三样东西，模型才有机会
    改对：具体条目（序号 + 原文/提议对照）、具体原因、可执行的整改要求。
    与 invalid/truncated 重问的 feedback 走同一条 build_user_prompt 通道，
    不会与轮次/证据块冲突。
    """
    lines = ["以下改动未通过证据校验，被拒绝："]
    for num, old, new, why in list(items)[:20]:
        lines.append(f"- 序号 {num}：{why}")
        if old or new:
            lines.append(f"  原中文：{old[:80]}｜你的提议：{new[:80]}")
    if style == "term":
        lines.append("整改要求：只保留能被知识库官方名**完整形式**解释的名词级替换；"
                     "错形未命中知识库时，改用知识库里的官方名（可对照术语库/官方名清单），"
                     "或该条不要改动；禁止整句改写、禁止增删内容与标点。")
    else:
        lines.append("整改要求：术语一律使用知识库官方名（完整形式）；"
                     "没有据可查的条目不要输出；不得丢失 [标记] 与 >> 说话人标记，"
                     "不得超出行宽，不得新增原文没有的信息。")
    return "\n".join(lines)


# ---- 开发版观测旁路（2026-11-24）：裁决/影子/轮末事件 ----
# 纪律：返回值逐字不变、emit 永不抛异常、telemetry 未启用时 no-op（零漂移）。

def _tel_round_end(result):
    try:
        from features.calibrate import telemetry as _tel
        _tel.emit("ai", "round_end",
                  **{k: result.get(k) for k in
                     ("ok", "error", "script_changes", "ai_changes", "rejected",
                      "round", "seconds", "chunks", "rules_injected", "tool_calls",
                      "adopt_changes", "width_over")})
    except Exception:
        pass


def _tel_emit_shadow(kind, summary):
    try:
        from features.calibrate import telemetry as _tel
        _tel.emit("ai", "shadow_review", shadow=kind,
                  **{k: v for k, v in (summary or {}).items() if k != "items"})
    except Exception:
        pass


def _traced_validator(fn):
    """包装证据校验器：旁路发射逐条裁决（accepted/rejected + 依据）。"""
    def _wrap(old, new, rules, excludes, canonicals, ref_line="", *args, **kw):
        ok, why, flag = fn(old, new, rules, excludes, canonicals, ref_line, *args, **kw)
        try:
            from features.calibrate import telemetry as _tel
            _tel.emit("ai", "verdict", validator=fn.__name__, old=old, new=new,
                      accepted=ok, reason=why, flag=flag)
        except Exception:
            pass
        return ok, why, flag
    _wrap.__name__ = fn.__name__
    _wrap.__doc__ = fn.__doc__
    return _wrap


validate_change = _traced_validator(validate_change)
validate_rewrite = _traced_validator(validate_rewrite)


# ============================ 主流程 ============================
def _log_do(log, msg, level="dim"):
    try:
        log(msg, level)
    except TypeError:
        log(msg)

#: 端点限流错误分类与可操作提示（2026-10-15 实测 Moonshot kimi-k2.6：
#: 组织级 TPD 1,500,000 已满 + max RPM: 3 ⇒ 每块必 429、重问后按无改动跳过，
#: 整轮白跑 30 分钟才中止，且报错文案指向「端点与模型不匹配」，完全指错方向）。
_QUOTA_TPD = ("tpd", "token per day", "tokens per day", "每日", "日额度")
_QUOTA_RPM = ("rpm", "requests per minute", "每分钟请求", "分钟级限流")
_QUOTA_ANY = ("rate limit", "rate_limit", "quota", "insufficient",
               "exceeded", "额度", "限流", "余额", "balance")

#: 最近一次端点异常文本（块调用失败处写入，主流程据此分诊限流）。
_LAST_ENDPOINT_ERROR = [""]


def _quota_error_kind(msg):
    """把异常文本归到端点限流类别：tpd / rpm / quota / ''（''＝非限流）。"""
    s = (msg or "").lower()
    if not s:
        return ""
    if "429" not in s and "rate limit" not in s and not any(
            k in s for k in _QUOTA_ANY):
        return ""
    if any(k in s for k in _QUOTA_TPD):
        return "tpd"
    if any(k in s for k in _QUOTA_RPM):
        return "rpm"
    return "quota"


def _quota_hint(kind, msg=""):
    """端点限流的可操作处置文案（按类别分诊，必给一个动作）。"""
    tail = ("；原始报错：" + msg[:200]) if msg else ""
    if kind == "tpd":
        return ("端点**每日 token 额度（TPD）已用尽**" + tail +
                "。处置：① 等额度按天重置后重跑（实测同一账号 30 分钟内不恢复）；"
                "② 或换端点/密钥（设置页 → 全局 AI → 自动匹配 + 测试接口）；"
                "③ 额度紧张时把「AI 校准」并发路数降到 1、单次最大输出调小。"
                "⚠ 小请求（<1k token）可能仍能通，**别拿它当接口正常的判据**，"
                "要用 ≥6k token 的探针试。")
    if kind == "rpm":
        return ("端点**每分钟请求数（RPM）已打满**" + tail +
                "。处置：把「AI 校准」的并发路数降到 1 并放慢重试节奏，"
                "或换端点/密钥；受影响的块会按无改动跳过，可「再次校准」补跑。")
    return ("端点疑似**限流/额度不足**" + tail +
            "。处置：设置页 → 全局 AI → 自动匹配 + 测试接口，确认密钥类型与端点"
            "匹配（火山 Token Plan 的 Key 只能配 /api/plan/v3 地址，按量 Key "
            "才配 /api/v3）；仍不通就换端点。")


def _adopt_official_terms(src: str, out: str, items, python: str, script: str,
                          log, cancel) -> list:
    """把片源档案第四节的「官方中文核对」落到产物上（2026-10-19）。

    背景：报告一直能给出「操作员 -> 干员（把握：高）」，但只写进 markdown，
    从不改产物——识别与执行两条通道断裂。这里补上最后一步。

    采纳条件（**全部**满足，否则跳过）：
      · 把握 = 高；
      · 目标是中文（英文目标如 `Eso` 不落盘）；
      · 错形 2~8 字（长句改写不属于名词级校准）；
      · 错形确实出现在产物里。

    应用后立刻重跑脚本 verify；不通过则整批回滚，产物回到调用前状态。
    """
    try:
        from calib_entity.opt import adopt as _adopt
    except Exception:                                # noqa: BLE001
        return []
    try:
        body = open(out, "rb").read().decode("utf-8-sig", errors="replace")
    except OSError:
        return []

    cand, skipped = [], 0
    for it in (items or []):
        if not isinstance(it, dict):
            continue
        term = str(it.get("term") or "").strip()
        official = str(it.get("official") or "").strip()
        conf = str(it.get("confidence") or "").strip()
        ok = (conf in ("高", "high", "HIGH")
              and term and official and term != official
              and re.search(r"[\u4e00-\u9fff]", official)
              and 2 <= len(term) <= 8
              and term in body)
        if not ok:
            skipped += 1
            continue
        cand.append((term, official))

    if not cand:
        if skipped:
            _log_do(log, f"  · 官方核对：{skipped} 条不满足采纳条件"
                         f"（把握/中文目标/长度/片中未出现）")
        return []

    seen, pairs = set(), []
    for t, o in sorted(cand, key=lambda x: -len(x[0])):     # 长键优先
        if t not in seen:
            seen.add(t)
            pairs.append((t, o))

    backup = out + ".preopt"
    try:
        shutil.copy2(out, backup)
        res = _adopt.apply_srt(out, pairs, out_path=out)
        rc, text = run_script(python, script, ["verify", src, out], log, cancel)
        if rc != 0 or "VERIFY OK" not in text:
            shutil.move(backup, out)
            _log_do(log, "  ✗ 官方核对采纳后 verify 未通过，已回滚", "err")
            return []
        os.remove(backup)
        _log_do(log, f"  ✓ 官方核对采纳 {res['changed']} 处（规则 {len(pairs)} 条）", "ok")
        return [{"term": t, "official": o} for t, o in pairs]
    except CalibCancelled:
        if os.path.exists(backup):
            shutil.move(backup, out)
        raise
    except Exception as e:                           # noqa: BLE001
        if os.path.exists(backup):
            shutil.move(backup, out)
        _log_do(log, f"  ⚠ 官方核对采纳失败已回滚：{e}", "err")
        return []


def _append_adopt_section(report: str, adopted: list) -> None:
    """在报告末尾追加「已采纳」明细（可追溯：哪几条真正改了产物）。"""
    if not report or not adopted:
        return
    try:
        with open(report, "a", encoding="utf-8", newline="") as f:
            f.write("\n## 七、已采纳的官方核对（本轮已改产物）\n\n")
            f.write("| 错形 | 官方名 |\n| --- | --- |\n")
            for it in adopted:
                f.write(f"| {it.get('term','')} | {it.get('official','')} |\n")
            f.write("\n> 仅采纳「把握=高 + 中文目标 + 2~8 字 + 片中确实出现」的条目，"
                    "应用后已重跑 verify（结构未变）。\n")
    except OSError:
        pass


def _mention_rows_from_out(out: str):
    """从最终校准产物离线重建 mention 审核的 rows（AI 链没有引擎式改动行流）。

    rows 元素 = (num, 最终中文行, 最终中文行, 参考行)：collect_records 只用
    old(zh)/ref 做配对分类，new 仅入档。这里按「残留问题视角」取最终产物逐 cue
    重建——报告的是校准后仍存在的问题（漏译/残留错形），不被基线已修项干扰。
    单文本行 cue 与纯参考行 cue（zh_lines 为空）按管线既有约定视为无中文行，
    跳过（避免对英文行逐词报 unresolved）。参考行取自 out，基线参考行保护已
    机械保证其与 src 一致。
    """
    rows = []
    try:
        _lines, out_cues, _crlf, _bom = parse_srt(out)
    except Exception:                                # noqa: BLE001
        return rows
    for c in out_cues:
        zh = "\n".join(c.zh_lines or [])
        if not zh.strip():
            continue
        rows.append((c.num, zh, zh, c.ref_line or ""))
    return rows


def _annotate_mention_candidates(summary, records) -> None:
    """把记录的候选对象（T）按 cue 号并入 summary.items（报告表格/侧车需要）。"""
    by_num = {}
    for r in records or []:
        by_num.setdefault(str(r.get("num")), r)
    for it in summary.get("items") or []:
        r = by_num.get(str(it.get("num")))
        if r is not None:
            it["candidates"] = list(r.get("T") or [])


def _write_mention_sidecar(out: str, report: str, summary: dict,
                           mode_key: str) -> str:
    """写独立侧车 *.mention_review.json（与 report 同目录，summary+items）。

    供 calib_entity cli 的 review 子命令离线消费；写盘失败只放弃侧车，
    不影响校准结果与报告。返回侧车路径（失败返回 ""）。
    """
    try:
        sidecar = os.path.splitext(out)[0] + ".mention_review.json"
        payload = {"schema_version": summary.get("schema_version") or "",
                   "evidence_schema": summary.get("evidence_schema") or "",
                   "mode": mode_key, "out": out, "report": report,
                   "summary": summary, "items": summary.get("items") or []}
        with open(sidecar, "w", encoding="utf-8", newline="\n") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
        return sidecar
    except OSError:
        return ""


def _mention_shadow_review(result, decision_client, out, mode_key, report,
                           log=None) -> None:
    """Jev 对象级 mention 影子审核挂载（shadow-only，绝不回写校准产物）。

    与 apply_shadow 同款纪律：client 为 None/未激活时零请求零开销——连离线
    重建都不做，只落一份未激活 summary，也不写侧车。激活时：
    rows = _mention_rows_from_out(out) → collect_records(rows, mode_key) →
    apply_mention_shadow(records, decision_client, log=log) →
    result["mention_decision"] = summary；候选并入 items 后写侧车
    <out去扩展名>.mention_review.json。任何异常整链降级（summary 记 reason），
    绝不让影子审核影响校准结果。
    """
    try:
        from features.calibrate.calib_mention_decision import SCHEMA_VERSION as _MSV
    except Exception:                                # noqa: BLE001
        _MSV = ""
    stub = {"schema_version": _MSV, "active": False, "mode": "off",
            "reason": "not_configured", "records_total": 0, "selected": 0,
            "evaluated": 0, "jev_evaluated": 0, "requests": 0, "truncated": 0,
            "gated": 0, "gate_reasons": {}, "kinds": {}, "routes": {},
            "items": [], "errors": []}
    result["mention_decision"] = stub
    if decision_client is None or not getattr(decision_client, "active", False):
        _tel_emit_shadow("mention", stub)
        return
    try:
        from features.calibrate.calib_mention_decision import (
            collect_records, apply_mention_shadow)
        rows = _mention_rows_from_out(out)
        records = collect_records(rows, mode_key)
        summary = apply_mention_shadow(records, decision_client, log=log)
        _annotate_mention_candidates(summary, records)
        result["mention_decision"] = summary
        sidecar = _write_mention_sidecar(out, report, summary, mode_key)
        if sidecar:
            summary["sidecar"] = sidecar
        _tel_emit_shadow("mention", summary)
    except Exception as e:                           # noqa: BLE001
        stub["reason"] = ("mention_shadow_failed: %s: %s"
                          % (type(e).__name__, str(e)[:160]))
        _log_do(log, f"  ⚠ Jev mention 影子审核异常（不影响校准结果）：{e}", "err")
        _tel_emit_shadow("mention", stub)


def _triage_shadow_preview(result, decision_client, pending, rules, base,
                           mode_key, round_no, log=None) -> None:
    """Jev 生成前分诊影子挂载（WP4 shadow-only；off/未激活时零开销零行为变化）。

    分诊只在 client 激活（decision_mode=shadow 且端点可用）时执行：对 pending
    块离线收集 triage 记录（复用 mention 决策的 _classify_cue 预分类）→
    apply_triage_shadow（本地确定性闸门 + Jev 四问）→ result["triage"]。

    铁律（用户裁决：默认全影子）：绝不改动 pending / 绝不跳过任何生成式调用；
    只记 would_skip / would_save 供评估。机械基线 / 参考行保护 / verify 与
    本函数无关，始终全量执行。任何异常整链降级（stub 记 reason）。
    """
    log = log or (lambda m, level="dim": None)   # 与 calibrate 主流程同款兜底
    stub = {"schema_version": "vt.calibrate.triage.v1", "active": False,
            "mode": "off", "reason": "not_configured", "business":
            "pre_calibration_triage", "blocks_total": 0, "selected": 0,
            "evaluated": 0, "jev_evaluated": 0, "requests": 0, "truncated": 0,
            "gated": 0, "gate_reasons": {}, "issue_kinds": {},
            "would_skip": 0, "would_skip_cues": 0, "would_save": 0,
            "needs_web": 0, "routes": {}, "items": [], "errors": []}
    result["triage"] = stub
    if decision_client is None or not getattr(decision_client, "active", False):
        _tel_emit_shadow("triage", stub)
        return
    try:
        from features.calibrate.calib_triage_decision import (
            apply_triage_shadow, collect_triage_records)
        # 机械基线在本块的改动数：从基线产物（或起点文件）离线 parse 而来
        script_map = {}
        try:
            _lines, base_cues, _crlf, _bom = parse_srt(base)
            script_map = {c.num: "\n".join(c.zh_lines or []) for c in base_cues}
        except Exception:                        # noqa: BLE001 缺基线按 0 计
            script_map = {}
        pending_chunks = [(idx, chunk) for idx, chunk in pending]
        records = collect_triage_records(pending_chunks, rules, mode=mode_key,
                                         round_no=round_no,
                                         script_changes_map=script_map)
        summary = apply_triage_shadow(decision_client, records,
                                      round_no=round_no, log=log)
        result["triage"] = summary
        _tel_emit_shadow("triage", summary)
    except Exception as e:                       # noqa: BLE001
        stub["reason"] = ("triage_shadow_failed: %s: %s"
                          % (type(e).__name__, str(e)[:160]))
        _log_do(log, f"  ⚠ Jev 分诊影子异常（不影响校准链路）：{e}", "err")
        _tel_emit_shadow("triage", stub)


def _hash_file(path: str) -> str:
    """SHA256（不动点门禁用，读原始字节避免编码差异）。"""
    try:
        with open(path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest().upper()
    except OSError:
        return ""


def _srt_changed_cues(a: str, b: str) -> int:
    """两份 SRT 之间中文行不同的 cue 数（不动点门禁差异量）。"""
    try:
        ca, cb = parse_srt(a)[1], parse_srt(b)[1]
    except Exception:                            # noqa: BLE001
        return 0
    da = {c.num: "\n".join(c.zh_lines) for c in ca}
    db = {c.num: "\n".join(c.zh_lines) for c in cb}
    return sum(1 for k in da if da.get(k) != db.get(k))


def _promote_session_canonicals(entries, python: str, script: str, log, cancel=None):
    """P2-4b：把当轮查证确认的高置信新词固化进真源（可选、可回滚）。

    设计取舍：自动改写真源 ENTITIES 风险高，故默认关闭（VT_SESSION_PROMOTE=1 才跑），
    但「识别 → 执行 → 固化」必须有一条当轮能跑通的路径，因此做成原子流程：
    真源写入 → py_compile → 重建 monolith → CHECK OK；任一步失败立即回滚真源
    并把 monolith 重建回旧版（旧版仍可用，字幕结果不受影响）。
    """
    if os.environ.get("VT_SESSION_PROMOTE") != "1":
        return {"state": "disabled"}
    root = os.getcwd()
    src_path = os.path.join(root, "src", "calib_core", "data", "entities_part2.py")
    build_py = os.path.join(root, "scripts", "dev", "build_calib_monolith.py")
    mono_path = os.path.join(root, "subtitle_calib_merged.py")
    if not (os.path.isfile(src_path) and os.path.isfile(build_py)):
        return {"state": "skip", "reason": "真源或构建脚本缺失"}
    keep = [e for e in entries if float(e.get("confidence") or 0) >= 0.85]
    if not keep:
        return {"state": "skip", "reason": "无 A 级高置信条目"}
    try:
        old_text = io.open(src_path, encoding="utf-8").read()
    except OSError as e:
        return {"state": "skip", "reason": f"真源不可读：{e}"}
    known = set(re.findall(r'Entity\(\s*"([^"]+)"', old_text))
    rows, seen = [], []
    for e in keep:
        official = (e.get("official") or "").strip()
        term = (e.get("term") or "").strip()
        if not official or not term or official in known or official in seen:
            continue
        seen.append(official)
        _mode = (e.get("mode") or "").strip() or "bi"
        rows.append('    Entity("%s", modes=("%s",), variants=("%s",),\n'
                    '           category="会话级回灌",\n'
                    '           note="A 级来源查证确认（%s，cue %s）；'
                    '当轮会话回灌固化。"),'
                    % (official.replace('"', "'"), _mode.replace('"', "'"),
                       term.replace('"', "'"), e.get("source") or "",
                       e.get("cue") or ""))
    if not rows:
        return {"state": "skip", "reason": "条目已存在于真源"}
    idx = old_text.rstrip().rfind("]")
    if idx < 0:
        return {"state": "skip", "reason": "真源尾部结构异常"}
    new_text = old_text[:idx] + "\n".join(rows) + "\n" + old_text[idx:]
    try:
        io.open(src_path, "w", encoding="utf-8").write(new_text)
    except OSError as e:
        return {"state": "skip", "reason": f"真源不可写：{e}"}

    def _rollback(reason):
        try:
            io.open(src_path, "w", encoding="utf-8").write(old_text)
        except OSError:
            pass
        run_script(python, build_py, ["--out", mono_path, "--check"], log, cancel)
        return {"state": "reverted", "reason": reason}

    rc, text = _run_pyfile(python, ["-m", "py_compile", src_path], log, cancel)
    if rc != 0:
        return _rollback("真源 py_compile 失败：" + (text or "").strip()[:200])
    rc, text = run_script(python, build_py, ["--out", mono_path, "--check"], log, cancel)
    if rc != 0 or "CHECK OK" not in (text or ""):
        _tail = ((text or "").strip().splitlines() or ["（无输出）"])[-1]
        return _rollback("重建/CHECK 未通过：" + _tail)
    _log_do(log, f"  · 已固化 {len(seen)} 条进 entities_part2：{'、'.join(seen)}", "dim")
    return {"state": "promoted", "n": len(seen), "officials": seen}


def _run_pyfile(python: str, args, log=None, cancel=None):
    """跑一次 python（不注入字幕脚本），返回 (rc, out)。"""
    try:
        cp = subprocess.run([python] + list(args), capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=300)
        return cp.returncode, (cp.stdout or "") + (cp.stderr or "")
    except Exception as e:                       # noqa: BLE001
        return 1, str(e)


def calibrate(src: str, out: str = None, report: str = None, mode_flag: str = "",
              fix_en: bool = False, script: str = None, python: str = None,
              log=None, chat=None, chunk_cues: int = 120, max_chars: int = 6000,
              max_tokens: int = 8192, baseline: bool = True, round_no: int = 1,
              workdir: str = None, cancel=None, style: str = None,
              resume_from: str = None, prev_changes=None, include_ref=None,
              sentence_aware: bool = True, strict_width: bool = False,
              checkpoint: bool = True,
              thinking: bool = True,
              concurrency: int = 1,
              learn_kb: str = None,
              web=None,
              media=None,
              context_tokens: int = 1000000,
              preflight: bool = False,
              think_rounds: int = 0,
              chat_for_member=None,
              cluster=None,
              orig_title: str = None,
              decision_client=None,
              task_instruction: str = None) -> dict:
    """Agent 级 AI 校准主流程（详见模块 docstring）。

    baseline=True 时先跑术语脚本得到基线（推荐：机械部分零成本且必定正确）；
    round_no>1 表示「再次校准」，提示词会要求只挑残留问题，并注入 prev_changes
    防止把上轮已改对的再改回去；长片源第二轮务必用 resume_from 指向上轮产物，
    否则从原始源重跑基线会丢掉上一轮已采纳的改动。

    style="term"      只做名词级术语替换（旧行为，默认）
    style="rewrite"   允许整句重写中文行（机翻腔 / 跨 cue 断句片源专用）
    style=None（默认）智能风格：从 term 起步；若规则筛选后 rules_hot==0 且片源
                      为双语带参考行（include_ref），自动改派 rewrite 并写日志
                      （term 下模型确实无事可做）。**显式传 style="term" 即锁定
                      术语级**：不强制覆盖，但 hot==0 时给出强提示并置
                      result["suggest_rewrite"]=True。
    resume_from       起点文件（优先于脚本基线）
    prev_changes      [(num, old, new), ...] 上轮已确认改动，注入提示词禁止回退
    include_ref       None=按片源模式自动决定；是否把参考行一并喂给模型
    sentence_aware    分块时回退到句子边界（长双语片源建议 True）
    strict_width      行宽超限即判失败（默认只报告、不阻断）
    checkpoint        显式 workdir 下每块落盘进度，支持断点续跑
    thinking          v1.14.2：把模型思考链（推理模型返回的 reasoning_content）
                      实时打进校准日志（level="think"）；chat 回调不支持时自动忽略
    concurrency       v1.16.0：逐块 LLM 调用的并发路数（默认 1＝串行，行为与
                      旧版一致）。只并发「取回模型提议」这一步，证据校验与
                      合并仍在主线程按块序串行执行，结果与 ckpt 落盘顺序确定
    learn_kb          v1.15.1：学习库路径，交给收尾的 learn 沉淀用；
                      None = 脚本默认（cwd 下的 subtitle_learned_kb.json）。
                      **自检必须显式传临时库**，否则测试数据会写进真实知识库。
    context_tokens    v1.15.4：可用**上下文预算**（默认 1M token）。片源档案按
    preflight         v1.16.2：跑之前先用一个小请求探端点。**只拦限流类失败**
                      （TPD/RPM/额度），其余异常照旧逐块重试——省掉「每块都 429、
                      跑半小时整轮白费」。默认 False（保持既有自测行为），
                      calib_ai_run 显式传 True。
                      它的 1/4 折算采样上限 ⇒ 默认等于全量投喂字幕；输出额度
                      （max_tokens）默认 65536，端点不接受时会自动减半重试。
    web               2026-09-20：calib_web_agent.make_tools() 产物（含
                      search/fetch 两个函数）。传入后模型可先发起「工具请求」
                      联网查证官方名，证据回填再下结论。
                      None=纯离线，行为与旧版完全一致。
    media             2026-10-12：calib_media_agent.make_tools() 产物（含
                      audio_evidence/frame_evidence 两个函数）。传入后模型
                      可请求源媒体的音画证据（裁音频重转写 / 抽帧视觉描述），
                      佐证疑似误听与丢弃候选；与 web 可同时开启（证据分块回填）。
                      None=无音画证据，行为与旧版完全一致。
    think_rounds      v1.16.1：每块「思考 → 联网查证 → 再思考」往返轮数上限。
                      0 = 关闭（不限，内部以 HARD_MAX_THINK_ROUNDS=32 兜底防死循环）；
                      >0 = 硬上限（旧行为等价于 1）。
    chat_for_member   v1.16.1：集群成员 → chat 回调的工厂。集群开启时，提议/评审
                      成员各走自己的端点/密钥/模型（由上层注入，agent 不碰配置）。
    cluster           v1.16.1：Agent 集群（多智能体协作，默认 None＝关闭）。
                      {"enabled": bool, "members": [{name, base_url, api_key,
                       model, role}], "rounds": int}；role="calibrate" 提议、
                      "review" 评审。开启后：
                        · 多个提议成员按块轮转（idx % n）分担任务；
                        · 评审成员独立复核每块提案，**全部放行才采纳**；
                        · 被驳回时把理由回喂提议方整改，最多 rounds 轮。
    orig_title        v1.16.1：原始视频标题——片源档案据此**改写新标题**（提示词
                      要求「参考它、不要照抄」），并作为报告里的「原始标题」行。
                      None＝自动探测（字幕同目录 `视频信息.txt` 的「标题:」→
                      同目录视频文件名 → 字幕文件名）。
    """
    t0 = time.time()
    log = log or (lambda m, level="dim": None)
    _LAST_ENDPOINT_ERROR[0] = ""
    if chat is None:
        raise ValueError("calibrate 需要注入 chat(prompt, system, max_tokens) 回调")
    # 2026-11-24：style=None 是「智能风格」哨兵（默认），显式传字符串＝用户
    # 锁定配置——自动改派 rewrite 只作用于前者（见「规则筛选」之后的路由）。
    # "term-locked"（设置页三档「锁定术语级」）= 显式 term 的别名：绝不自动改派。
    _style_explicit = style is not None
    if style == "term-locked":
        style = "term"
    if style not in CALIB_STYLES:
        style = "term"
    script = script or os.path.join(_app_dir(), SCRIPT_NAME)
    if not os.path.isfile(script):
        return {"ok": False, "error": f"校准脚本缺失：{script}"}
    if not python or _is_self_exe(python):              # 兜底：内嵌运行时 → 系统 python
        python = resolve_python()
    if not python:
        return {"ok": False, "error": "未找到可用的 Python 运行时"
                                      "（AI 校准需要 tools\\python 或系统已安装 python）"}

    def _tick():
        if cancel is not None and cancel():
            raise CalibCancelled()

    def _think(txt):
        """模型思考链 → 校准日志：首行带 [思考] 前缀，余行缩进续排。"""
        for i, ln in enumerate(str(txt).splitlines()):
            _log_do(log, ("[思考] " if i == 0 else "        ") + ln, "think")

    tmp = workdir or tempfile.mkdtemp(prefix="vt_calib_ai_")
    os.makedirs(tmp, exist_ok=True)
    stem = os.path.splitext(out or src)[0]
    if out is None:
        out = os.path.splitext(src)[0] + ".calib.srt"
    report = report or (os.path.splitext(out)[0] + ".ai.md")
    result = {"ok": False, "out": out, "report": report, "script_changes": 0,
              "ai_changes": 0, "rejected": 0, "round": round_no, "error": "",
              "accepted": [], "rejected_items": [], "seconds": 0.0,
              "style": style, "width_over": 0, "width_widest": ("", ""),
              "cross_cue": [],
              "style_auto_rewrite": False, "style_hint": "",
              "style_explicit": _style_explicit,
              "manual_check": [], "resumed_from": "", "chunks": 0,
              "rules_injected": 0, "rules_hot": 0, "suggest_rewrite": False,
              "rules_fallback_all": False,
              "meta": {}, "learn": {},
              "tool_calls": 0, "web_enabled": bool(web),
              "verified_evidence": "", "verified_evidence_chars": 0,
              "media_enabled": bool(media),
              "concurrency": max(1, int(concurrency or 1)),
              "think_rounds": int(think_rounds or 0),
              "cluster": {},
              "orig_title": ""}
    try:
        from features.calibrate import telemetry as _tel
        _tel.emit("ai", "round_start", src=src, out=out, mode_flag=mode_flag,
                  round=round_no, style=style, resume_from=resume_from,
                  chunk_cues=chunk_cues, concurrency=concurrency,
                  web=bool(web), media=bool(media), cluster=bool(cluster),
                  think_rounds=think_rounds)
    except Exception:
        pass
    # ---------- 0. 端点预检（v1.16.2）----------
    # 只查「限流/额度」这一类：跑起来才知道的问题，跑之前用一个小请求先探一下，
    # 省掉「每块都 429、跑 30 分钟后整轮白费」。其它失败（思考链耗尽、偶发抽风）
    # 不拦截——那正是逐块重问/二分要兜的情况。
    if preflight:
        try:
            chat("回复两个字：正常", max_tokens=1024)
        except Exception as _e:  # noqa: BLE001
            _k = _quota_error_kind(str(_e))
            if _k:
                _LAST_ENDPOINT_ERROR[0] = str(_e)[:300]
                _hint = _quota_hint(_k, str(_e))
                _log_do(log, "✗ 端点预检：探测请求被限流，本轮在写盘前中止", "err")
                _log_do(log, "  · " + _hint, "err")
                result["error"] = _hint
                result["preflight"] = _k
                return result
            _log_do(log, "  · 端点预检未通过（非限流类，按逐块重试继续）："
                         + str(_e)[:120], "dim")
        else:
            _log_do(log, "  · 端点预检通过", "dim")
    # 原始标题（v1.16.1）：显式传入优先，否则自动探测（不联网、失败给空串）
    try:
        result["orig_title"] = (str(orig_title).strip() if orig_title
                                else read_original_title(src))
    except Exception:  # noqa: BLE001
        result["orig_title"] = ""
    try:
        # 片源自适应（2026-10-07）：未显式指定片源模式时按内容自动识别。
        #   起因：终末地专名只挂在 endo / endobi 两张表上，默认 bi 模式下
        #   终末地一处都不会被替换（表现为「终末地没有被正确翻译」）。
        if not mode_flag:
            _rc, _txt = run_script(python, script, ["detect-mode", src], log, cancel)
            _det = ""
            for _ln in (_txt or "").splitlines():
                if _ln.strip().startswith("DETECT="):
                    _det = _ln.strip().split("=", 1)[1].strip()
            if _det and _det != "bi":
                # P3b 子键化（2026-11-22）：detect-mode 输出的模式键经 cli 同源
                # normalize_mode 归一成新子键（P1 已落地，旧输出 endobi → endo-bi）；
                # 子键（含「-」）无顶层简单旗标，统一走 --mode 通道，顶层键仍用简单旗标。
                _nd = _normalize_mode(_det) if _normalize_mode is not None else _det
                mode_flag = ("--mode " + _nd) if "-" in _nd else ("--" + _nd)
                _log_do(log, f"片源自适应：检测到片源模式 {_nd} → 自动启用 {mode_flag}", "ok")
        # ---------- 1. 起点：上一轮结果（可选）或术语脚本基线 ----------
        base = src
        base_ev = ""          # P2-6：引擎证据包路径（仅脚本基线分支产出）
        if resume_from and os.path.isfile(resume_from):
            base = resume_from
            result["resumed_from"] = resume_from
            _log_do(log, "[1/8] 以上一轮结果为新起点（跳过脚本基线）："
                         f"{os.path.basename(resume_from)}", "ok")
        elif baseline:
            _tick()
            _log_do(log, f"[1/8] 术语脚本基线（{'第 %d 轮' % round_no if round_no > 1 else '机械校准'}）…")
            base = os.path.join(tmp, "base.srt")
            base_md = os.path.join(tmp, "base.md")
            base_ev = os.path.join(tmp, "base.evidence.json")   # P2-6 证据包
            args = [src, "--out", base, "--report", base_md, "--evidence", base_ev]
            if mode_flag:
                # P3b：子键旗标是「--mode <子键>」两 token，按空白拆开透传。
                args.extend(mode_flag.split())
            if fix_en:
                args.append("--fix-en")
            rc, text = run_script(python, script, args, log, cancel)
            for line in text.splitlines():
                if line.strip():
                    _log_do(log, "  · " + line.strip())
            if rc != 0 or not os.path.isfile(base):
                result["error"] = f"术语脚本基线失败（退出码 {rc}）"
                return result
            m = re.search(r"（(\d+) 处文本改动", text)
            result["script_changes"] = int(m.group(1)) if m else 0
            _log_do(log, f"  → 脚本基线完成：{result['script_changes']} 处改动", "ok")

        # 参考行不变量：无论 base 来自脚本基线还是上轮产物，参考行必须等于原始源。
        # --endo 等「统一全部文本行」模式会连英文参考行一起替换，在此机械纠正。
        _protect = _protect_ref_lines(src, base)
        if _protect:
            _log_do(log, f"  → 参考行保护：还原 {_protect} 条被基线误改的参考行", "ok")

        # ---------- 1b. 基线逐条证据（P2-6 2026-11-24）----------
        # 引擎写 evidence JSON（每条改动带 wrong/right/来源/ctx 命中）；resume 或
        # 引擎未产出时用 src→base diff 兜底。这份证据让 AI 看到「基线到底改了
        # 哪条规则」，同时给 validate_change 提供「已改项」放行依据。
        base_evidence = []
        if base_ev and os.path.isfile(base_ev):
            try:
                base_evidence = (json.loads(_read_text(base_ev)) or {}).get("applied") or []
            except Exception:              # noqa: BLE001 证据坏了不阻塞校准
                base_evidence = []
        if not base_evidence and os.path.normpath(base) != os.path.normpath(src):
            base_evidence = _baseline_evidence_diff(src, base)
        result["base_evidence"] = base_evidence
        if base_evidence:
            _srcs = {}
            for _e in base_evidence:
                _srcs[str(_e.get("src") or "?")] = _srcs.get(str(_e.get("src") or "?"), 0) + 1
            _log_do(log, f"  → 基线逐条证据 {len(base_evidence)} 条（来源 "
                         f"{'、'.join(f'{k}×{v}' for k, v in sorted(_srcs.items()))}）", "ok")

        # ---------- 2. 抽取 cue 表 ----------
        _tick()
        _log_do(log, "[2/8] 抽取 cue 表（剥离时间轴/序号结构）…")
        cues_tsv = os.path.join(tmp, "cues.tsv")
        rc, text = run_script(python, script, ["extract", base, cues_tsv],
                              log, cancel)
        if rc != 0 or not os.path.isfile(cues_tsv):
            result["error"] = "抽取 cue 表失败"
            return result
        cues = []
        for ln in _read_text(cues_tsv).splitlines()[1:]:
            if not ln.strip():
                continue
            parts = ln.split("\t")
            if len(parts) < 2:
                continue
            zh = parts[1].replace("\\n", "\n")
            en = parts[2] if len(parts) > 2 else ""
            cues.append((parts[0].strip(), zh, en))
        if not cues:
            result["error"] = "cue 表为空（字幕可能没有可校准的中文行）"
            return result
        _log_do(log, f"  → 共 {len(cues)} 条 cue", "ok")

        # ---------- 3b. 会话级回灌（P2-4 2026-11-24）----------
        # 缺陷：单片查证确认的新词原先要等 learn 的 count>=2 慢渗，当轮完全不生效，
        #   识别（AI 查证）→执行（引擎注入）→固化（真源）三层断链。
        # 现在：本片被闸门采纳且带证据（疑似新错形/A 级来源/基线已改项）的改动，
        #   当轮写入 session_canonicals.jsonl（term/official/mode/source/confidence），
        #   并就地并入 rules 与 canonicals（提示词与闸门立即取并集，不重跑 build_rules）。
        _session_canonicals = []          # [(term, official, source, confidence, cue)]
        _session_path = os.path.join(tmp, "session_canonicals.jsonl")

        def _session_entities():
            """会话级新词 → 与 kb-export 实体同构的条目（供 build_rules 并集）。"""
            return [{"canonical": o, "variants": [t], "modes": [mode_key],
                     "en": "", "ja": "", "ko": "", "category": "", "ctx": [],
                     "exclude": [], "note": "会话级回灌（本片查证确认）"}
                    for (t, o, _s, _c, _n) in _session_canonicals]

        def _session_absorb(num, old, new, why):
            """把一条「有证据的新词改动」写进会话回灌流并按需并入规则。

            两类来源：
              · term 风格：闸门给的依据里直接带「疑似新错形 / 官方来源佐证 / 基线已改项」；
              · rewrite 风格（整句重写）：依据只有「整句重写｜…」，此时要求新写片段
                本身落在官方名集合上（canonical 佐证）才回灌，避免把自由改写当词表。
            """
            olds, news = _diff_segments(old, new)
            term, official = "".join(olds).strip(), "".join(news).strip()
            _could_be_term = (term and official and term != official
                              and len(term) <= 16 and len(official) <= 40)
            _ev = any(k in why for k in ("疑似新错形", "官方来源佐证", "基线已改项"))
            _canon_in = next((c for c in canonicals if len(c) >= 2 and c in official), "")
            _rw = ("整句重写" in why and _could_be_term and _canon_in)
            if not (_ev or _rw):
                return
            if not _could_be_term:
                return
            src_tag = ("A-verified" if "官方来源佐证" in why
                       else "baseline" if "基线已改项" in why else "canonical")
            conf = 0.9 if src_tag == "A-verified" else 0.75
            if any((t, o) == (term, official) for (t, o, _s, _c, _n) in _session_canonicals):
                return
            _session_canonicals.append((term, official, src_tag, conf, str(num)))
            try:
                with io.open(_session_path, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"term": term, "official": official,
                                        "mode": mode_key, "source": src_tag,
                                        "confidence": conf, "cue": str(num)},
                                       ensure_ascii=False) + "\n")
            except OSError:
                pass
            # 就地并集：后续块的提示词与闸门立刻看到这条新词（不必重跑 build_rules）
            if (term, official) not in rules:
                rules.append((term, official))
                rules.sort(key=lambda kv: (-len(kv[0]), kv[0]))
            canonicals.add(official)
            _log_do(log, f"  → 会话回灌 +{term}→{official}（{src_tag}"
                         f"，cue {num}，当轮生效）", "ok")

        # ---------- 3. 载入知识库 ----------
        _tick()
        mode_key = _mode_key_of(mode_flag)
        _log_do(log, f"[3/8] 载入对象级术语知识库（模式 {mode_key}）…")
        kb_json = os.path.join(tmp, "kb.json")
        rc, text = run_script(python, script,
                              ["kb-export", "--json", "--mode", mode_key, "--out", kb_json],
                              log, cancel)
        entities = []
        if rc == 0 and os.path.isfile(kb_json):
            try:
                entities = json.loads(_read_text(kb_json))
            except ValueError:
                entities = []
        rules, excludes, canonicals, _rstats = build_rules(
            entities, mode_key,
            work=_opt_infer_work(src),
            include_names=not OPT_ENABLED,
            extra_entities=_session_entities())
        _log_do(log, f"  → 实体 {len(entities)} 个 → 规则 {len(rules)} 条，"
                     f"官方名 {len(canonicals)} 个，排除 {len(excludes)} 条", "ok")
        # 2026-11-24：退全量不再静默——这是「本模式没有专属实体、规则来自别家」
        # 的降级信号，不告警时用户会把跨模式误替换当成 AI 校准的正常表现。
        result["rules_fallback_all"] = bool(_rstats.get("fallback_all"))
        if result["rules_fallback_all"]:
            _log_do(log, f"  ⚠ 模式 {mode_key} 在知识库仅 {_rstats.get('picked', 0)} 个实体"
                         f"（<10），已退化为全量 {len(entities)} 个实体的规则："
                         f"可能混入其它模式的错形，本片命中率不可靠，请核对知识库 modes",
                    "err")
        elif _rstats.get("work_fallback"):
            _log_do(log, f"  ⚠ 作品隔离后规则不足 10 条，已放弃 isolation（mode {mode_key}）",
                    "err")
        if OPT_ENABLED and (_rstats.get("dropped_work") or _rstats.get("names_dropped")):
            _log_do(log, f"  · 对象级优化：作品隔离拦下 {_rstats['dropped_work']} 个跨作品专名实体；"
                         f"{_rstats['names_dropped']} 条外文名降级为锚点（不进错形表）", "ok")

        # ---------- 4. 自主分块（长片源回退句子边界）+ 规则筛选 ----------
        _tick()
        spans = {}
        try:                       # 时间间隙是「句子边界」的第二个判据
            for c in parse_srt(base)[1]:
                sp = _parse_span(c.time_line)
                if sp:
                    spans[c.num] = sp
        except Exception:          # noqa: BLE001 时间轴解析失败不影响主流程
            spans = {}
        chunks = plan_chunks(cues, chunk_cues, max_chars,
                             sentence_aware=sentence_aware, spans=spans or None)
        result["chunks"] = len(chunks)
        _log_do(log, f"[4/8] 分块完成：{len(chunks)} 块"
                     f"（每块 ≤{chunk_cues} 条 / ≤{max_chars} 字符；"
                     f"{'句子边界对齐' if sentence_aware else '纯贪心'}）")
        _all_txt, hot_n, rule_n = select_rules(rules, cues)
        result["rules_injected"], result["rules_hot"] = rule_n, hot_n
        _log_do(log, f"  → 知识库片段全片命中 {rule_n} 条"
                     f"（其中 {hot_n} 条命中本片中文行）；逐块只注入该块命中的"
                     f"规则（v1.16.0 块级裁剪），校验仍用全量 {len(rules)} 条")
        if include_ref is None:
            # P3b：旗标形态（--ak vs --mode ak-ja）与模式键双判——detect 归一
            # 路径产出的旗标形态可能与 INCLUDE_REF_MODES 书写形态不一致。
            include_ref = (mode_flag in INCLUDE_REF_MODES
                           or _mode_key_of(mode_flag) in _REF_MODE_KEYS)
        # ---------- 4b. 机翻腔自动改派 rewrite（2026-11-24）----------
        # 缺陷：term 的系统提示词明令「禁止改写句子」，而机翻腔双语片（尤其
        # resume/再次校准后 hot==0）在 term 下模型根本提不出可采纳的改动；
        # 旧版要等整轮跑完、凑够 ≥6 条被挡回的重写提议才「建议改派」，逃生门
        # 自锁成了默认结果。修复：规则筛选后立刻按片源特征路由——
        #   style=None（智能默认）+ hot==0 + 双语带参考行 ⇒ 本轮直接用 rewrite；
        #   显式 style="term"（用户锁定配置）不强制覆盖，但给出强提示。
        if style == "term" and include_ref and result["rules_hot"] == 0:
            if not _style_explicit:
                style = "rewrite"
                result["style"] = style
                result["style_auto_rewrite"] = True
                _log_do(log, "  → 规则命中 0 条且片源为双语带参考行：term 风格无事可做，"
                             "自动改派 rewrite（整句重写，仍受标记/行宽/术语硬契约约束）",
                        "ok")
            else:
                result["style_hint"] = "term_locked_hot0"
                result["suggest_rewrite"] = True
                _log_do(log, "  ⚠ 规则命中 0 条且片源为双语带参考行，但 style=term 是显式配置："
                             "不强制改派；term 下模型几乎无法产出可采纳改动，"
                             "强烈建议改用 rewrite 风格重跑", "err")
        # rewrite 分块收紧（2026-11-25）：分块在路由之前按 term 预算（400/60000）已成型，
        # 改派 rewrite 后整片可能仍是 1 巨块 → 输出超时。这里按最终 style 重切。
        if style == "rewrite":
            _rw_cues = min(chunk_cues, REWRITE_CHUNK_CUES)
            _rw_chars = min(max_chars, REWRITE_CHUNK_CHARS)
            if _rw_cues < chunk_cues or _rw_chars < max_chars:
                chunks = plan_chunks(cues, _rw_cues, _rw_chars,
                                     sentence_aware=sentence_aware, spans=spans or None)
                result["chunks"] = len(chunks)
                _log_do(log, f"  → rewrite 收紧分块：{len(chunks)} 块"
                             f"（每块 ≤{_rw_cues} 条 / ≤{_rw_chars} 字符，防整片单块输出超时）",
                        "ok")
        _log_do(log, f"  → 携带参考行：{'是' if include_ref else '否'}"
                     f"；风格 {STYLE_NAME.get(style, style)}"
                     + (f"；注入上轮已确认改动 {len(prev_changes)} 条（禁止回退）"
                        if prev_changes else ""))

        # 块级规则文本（2026-11-24）：本块 hot/warm 全空时注入官方名全集——
        # resume 后 hot==0 的片源否则每块都是「术语知识库（空）」，模型无事可做。
        def _chunk_rules_text(chunk):
            txt, _hot = select_rules_for_chunk(rules, chunk)
            if txt:
                return txt
            return fallback_rules_text(canonicals,
                                       result.get("verified_evidence") or "")

        # ---------- 5~6. 逐块调用 + 证据校验（长片源带断点续跑）----------
        accepted, rejected = {}, []
        _ckpt_tag = hashlib.sha256(
            f"{os.path.normcase(os.path.abspath(src))}|r{round_no}".encode("utf-8", "ignore")
        ).hexdigest()[:12]
        ckpt_path = (os.path.join(workdir, f"ckpt.{_ckpt_tag}.tsv")
                     if (workdir and checkpoint) else None)
        done_path = (os.path.join(workdir, f"ckpt.{_ckpt_tag}.done")
                     if (workdir and checkpoint) else None)
        done_blocks = set()
        if done_path and os.path.isfile(done_path):
            done_blocks = {ln.strip() for ln in _read_text(done_path).splitlines()
                           if ln.strip().isdigit()}
        if ckpt_path and os.path.isfile(ckpt_path):
            try:
                for ln in _read_text(ckpt_path).splitlines():
                    p = ln.split("\t")
                    if len(p) >= 4 and p[0].strip().isdigit():
                        accepted[p[0].strip()] = _unesc(p[3])
                _log_do(log, f"  ⟲ 断点续跑：载入既有进度 {len(done_blocks)} 块 / "
                             f"{len(accepted)} 条改动（{os.path.basename(ckpt_path)}）",
                        "ok")
            except Exception:      # noqa: BLE001 进度文件损坏就重跑
                accepted = {}
                done_blocks = set()
        prev_text = ""
        if prev_changes:
            prev_text = "\n".join(
                "%s\t%s\t%s" % (n, _esc(o), _esc(x))
                for n, o, x in list(prev_changes)[:200])
        n_chunks = len(chunks)
        failed_blocks = 0          # 经重试仍无可信结果的块数（停止判定用）
        traj_path = os.path.join(tmp, "trajectory.log")

        def _traj(line):
            """逐轮轨迹（可观测性）：每块开始/结束带时间戳落盘，中断可回溯。"""
            if not checkpoint:
                return
            try:
                with io.open(traj_path, "a", encoding="utf-8") as f:
                    f.write(f"[{time.strftime('%H:%M:%S')}] {line}\n")
            except OSError:
                pass

        # 收集待处理块（断点续跑 / 上轮已完成的直接跳过）
        pending = []
        for idx, chunk in enumerate(chunks, 1):
            first, last = chunk[0][0], chunk[-1][0]
            if accepted and all(c[0] in accepted for c in chunk):
                _log_do(log, f"[5/8] 第 {idx}/{n_chunks} 块（{first}–{last}）"
                             f"已在上轮完成，跳过")
                continue
            if str(idx) in done_blocks:
                _log_do(log, f"[5/8] 第 {idx}/{n_chunks} 块（{first}–{last}）"
                             f"已处理过，跳过（断点续跑）")
                continue
            pending.append((idx, chunk))

        all_zh = {num: zh for num, zh, _e in cues}      # ckpt 全量列修复：
        all_ref = {num: en for num, _zh, en in cues}    # 旧版只按当前块回填
        # zh/ref 列，断点续跑载入的旧条目会被写成空列，二次续跑后对不上。

        # ---------- 5a. Jev 生成前分诊影子（WP4；decision_mode off/shadow 下
        # 零行为变化：只记 would_skip/would_save，绝不改动 pending、绝不跳过
        # 生成式；pending 全量送下方生成式循环）----------
        _triage_shadow_preview(result, decision_client, pending, rules, base,
                               mode_key, round_no, log)

        # ---------- 5b. R0 采纳项影子复核状态（WP4；只记录，绝不拦截 accepted）。
        # decision_mode off / client 未激活时 _r0_state["on"]=False，纯零开销。
        result["decision_review"] = {"active": False, "mode": "off",
                                     "reason": "not_configured",
                                     "reviewed": 0, "routes": {},
                                     "gate_reasons": {}, "items": [],
                                     "errors": []}
        _r0_state = {"on": bool(decision_client is not None
                                and getattr(decision_client, "active", False)),
                     "registry": None}

        def _r0_shadow_review(num, old, new, why, soft):
            """插入点 B：R0 影子复核（validate 通过后、accepted 写入前调用）。

            只记录 review_change 的本地闸门复核结果到 report；questionable/
            manual_review 仅提示，绝不撤销/拦截 accepted（R1/R2 才拦截）。
            任何异常停用影子并记错误，采纳流程不受影响。
            """
            if not _r0_state["on"]:
                return
            rev = result["decision_review"]
            try:
                from features.calibrate.calib_decision import review_change
                if _r0_state["registry"] is None:
                    from features.calibrate.calib_evidence import _load_registry
                    _r0_state["registry"], _src = _load_registry()
                rec = review_change(old, new, why, soft, _r0_state["registry"])
                rec["num"] = num
                rev["active"] = True
                rev["mode"] = "shadow"
                rev["reviewed"] += 1
                r = str(rec.get("route") or "")
                rev["routes"][r] = rev["routes"].get(r, 0) + 1
                if rec.get("gate"):
                    g = str(rec["gate"])
                    rev["gate_reasons"][g] = rev["gate_reasons"].get(g, 0) + 1
                if len(rev["items"]) < 32:
                    rev["items"].append(rec)
            except Exception as e:               # noqa: BLE001 — 影子失败不影响采纳
                _r0_state["on"] = False          # 一次异常即停用（报告注明）
                rev["reason"] = "r0_disabled_after_error"
                rev["errors"].append({"num": num, "error": "%s: %s"
                                      % (type(e).__name__, str(e)[:120])})

        def _merge_changes(chunk, changes):
            """证据校验 + 合并（主线程串行执行，顺序确定；v1.16.0 自逐块循环拆出）。

            2026-11-24：返回**本块被拒明细** [(num, old, new, why), ...]，供调用方
            发起「拒绝整改回路」（普通 validate 拒绝回喂模型整改一次）。全局
            rejected 仍照旧累计，报告与计数口径不变。
            """
            old_map = {num: zh for num, zh, _e in chunk}
            ref_map = {num: en for num, _zh, en in chunk}
            local_rej = []
            # 会话级 A 级证据快照：本轮已查证的官方/维基来源文本（可空）
            _ve = str(result.get("verified_evidence") or "")
            # P2-6：按序号索引基线证据（本块相关的那几条），给校验闸门当放行依据
            _ev_by_num = {}
            for _e in (result.get("base_evidence") or []):
                _ev_by_num.setdefault(str(_e.get("num")), []).append(_e)
            for item in changes:
                if not isinstance(item, dict):
                    rejected.append(("?", str(item)[:40], "返回元素不是对象"))
                    local_rej.append(("?", "", str(item)[:40], "返回元素不是对象"))
                    continue
                num = str(item.get("num") or item.get("index") or "").strip()
                # 模型按约定用字面 \n 表示条内换行，这里还原为真实换行
                new = str(item.get("new_zh") or item.get("text") or "").strip()
                new = new.replace(chr(92) + "n", "\n")
                if num not in old_map:
                    rejected.append((num or "?", new, "序号不在本块内"))
                    local_rej.append((num or "?", "", new, "序号不在本块内"))
                    continue
                old = old_map[num]
                if num in accepted:            # 同一 cue 已收过，后到覆盖
                    old = accepted[num]
                if style == "term":
                    ok, why, soft = validate_change(old, new, rules, excludes,
                                                    canonicals, ref_map.get(num, ""),
                                                    verified_evidence=_ve,
                                                    evidence=_ev_by_num.get(num))
                else:
                    ok, why, soft = validate_rewrite(old, new, rules, excludes,
                                                     canonicals, ref_map.get(num, ""),
                                                     verified_evidence=_ve,
                                                     evidence=_ev_by_num.get(num))
                if ok:
                    # R0 影子复核（WP4 插入点 B）：只记录，绝不拦截 accepted
                    _r0_shadow_review(num, old_map[num], new, why, soft)
                    accepted[num] = new
                    result["accepted"].append((num, old_map[num], new, why, soft))
                    # P2-4：带证据的新词当轮回灌（term/official/mode/source/confidence）
                    _session_absorb(num, old_map[num], new, why)
                else:
                    rejected.append((num, new, why))
                    local_rej.append((num, old, new, why))
            return local_rej

        def _save_ckpt(idx):
            """断点落盘（主线程）：zh/ref 用全量映射，避免续跑旧条目写空列。"""
            if not ckpt_path:
                return
            try:
                _write_text(ckpt_path, "num\tzh\tref\tnew\n" + "".join(
                    "%s\t%s\t%s\t%s\n" % (n, _esc(all_zh.get(n, "")),
                                          _esc(all_ref.get(n, "")), _esc(v))
                    for n, v in sorted(accepted.items(),
                                       key=lambda kv: int(kv[0])
                                       if kv[0].isdigit() else 0)))
                done_blocks.add(str(idx))
                _write_text(done_path,
                            "\n".join(sorted(done_blocks, key=int)) + "\n")
            except Exception:          # noqa: BLE001 进度写盘失败不影响主流程
                pass

        # ---------- Agent 集群（多智能体协作，v1.16.1；默认关闭） ----------
        # 通信协议是**结构化消息**而非自由对话：提议 Agent 出 JSON 改动 →
        # 评审 Agent 出 JSON 驳回单 → 驳回理由回喂提议方整改，全部落日志/报告。
        cl = dict(cluster or {})
        cl_on = bool(cl.get("enabled"))
        cl_members = [m for m in (cl.get("members") or []) if isinstance(m, dict)] if cl_on else []
        cl_cal = [m for m in cl_members if m.get("role") == "calibrate"] if cl_on else []
        cl_rev = [m for m in cl_members if m.get("role") == "review"] if cl_on else []
        cl_rounds = max(1, min(5, int(cl.get("rounds") or 1)))
        _cl_lock = threading.Lock()
        result["cluster"] = {"enabled": cl_on, "calibrate": len(cl_cal),
                             "review": len(cl_rev), "rounds": cl_rounds,
                             "reviewed": 0, "rejected": 0, "revised": 0}
        if cl_on:
            _log_do(log, f"  → Agent 集群开启：提议 {len(cl_cal)} / 评审 {len(cl_rev)}"
                         f"，协作轮数 {cl_rounds}"
                         + ("（无评审成员＝仅多提议成员轮转分块）" if not cl_rev else ""),
                    "ok")
            if not cl_cal and not cl_rev:
                _log_do(log, "  ⚠ 集群已开启但未配置任何成员，按单智能体继续", "err")

        def _chat_of(member):
            """集群成员的 chat 回调（未注入工厂/工厂失败 → 回落全局通道）。"""
            if member is not None and callable(chat_for_member):
                try:
                    return chat_for_member(member)
                except Exception as e:  # noqa: BLE001
                    _log_do(log, f"  ⚠ 集群成员「{member.get('name')}」通道构造失败，"
                                 f"回落全局通道：{str(e)[:80]}", "err")
            return chat

        def _ask_one_reviewer(m, prompt_txt):
            """调用单个评审智能体并返回 (成员名, 解析后的驳回 dict 或 None)。"""
            _tick()
            name = m.get("name") or "review"
            try:
                raw = _chat_of(m)(prompt_txt,
                                  CLUSTER_REVIEW_SYSTEM,
                                  max_tokens=min(max_tokens, 8192))
            except Exception as e:  # noqa: BLE001
                _log_do(log, f"  ⚠ 评审智能体「{name}」调用失败，"
                             f"本次按放行处理：{str(e)[:80]}", "err")
                return name, None
            got = _parse_rejects(raw)
            if got is None:
                _log_do(log, f"  ⚠ 评审智能体「{name}」回复无法解析，"
                             f"本次按放行处理", "err")
                return name, None
            return name, got

        def _cluster_review(idx, chunk, changes, propose_chat, rules_txt_i, scope):
            """提议 → 多评审成员并发投票 → 驳回则回喂整改（最多 cl_rounds 轮）。

            返回 (最终改动列表, [(序号, 驳回理由), ...])；评审调用异常一律按放行降级
            （评审是加严手段，不能因评审方抽风卡死主流程）。
            """
            rej_log, bad = [], {}
            for rnd in range(1, cl_rounds + 1):
                votes = {}
                review_prompt = build_review_prompt(chunk, changes)
                if len(cl_rev) <= 1:
                    rev_results = [_ask_one_reviewer(m, review_prompt) for m in cl_rev]
                else:
                    with ThreadPoolExecutor(max_workers=len(cl_rev)) as rev_pool:
                        rev_results = list(rev_pool.map(
                            lambda m: _ask_one_reviewer(m, review_prompt), cl_rev))
                for name, got in rev_results:
                    if not got:
                        continue
                    for n, why in got.items():
                        votes.setdefault(n, []).append(f"{name}: {why}")
                nums = {str(c.get("num") or c.get("index") or "").strip()
                        for c in changes if isinstance(c, dict)}
                bad = {n: v for n, v in votes.items() if n in nums}
                if not bad:
                    _log_do(log, f"  ✓ 第 {idx} 块经 {len(cl_rev)} 个评审智能体复核通过"
                                 f"（{len(changes)} 处改动）", "ok")
                    with _cl_lock:
                        result["cluster"]["reviewed"] += len(changes)
                    return changes, rej_log
                if rnd >= cl_rounds:
                    break
                fb = ("上一轮提案被独立评审智能体驳回，请逐条整改后重新给出**完整**的"
                      "改动数组（不要只给差异）：\n"
                      + "\n".join(f"- 序号 {n}：{'；'.join(v)}" for n, v in bad.items()))
                _log_do(log, f"  ↻ 第 {idx} 块 {len(bad)} 处被评审驳回，回喂提议智能体"
                             f"整改（第 {rnd + 1}/{cl_rounds} 轮）", "err")
                with _cl_lock:
                    result["cluster"]["revised"] += 1
                new_changes, _f = _ask_block(
                    propose_chat, mode_flag, rules_txt_i, chunk, round_no,
                    max_tokens, log, _tick, style=style, with_ref=include_ref,
                    prev_text=prev_text, scope_text=scope,
                    think=(_think if thinking else None), feedback=fb,
                    web=web, media=media, stats=result,
                    think_rounds=think_rounds)
                if not new_changes:
                    break
                changes = new_changes
            kept = [c for c in changes if isinstance(c, dict)
                    and str(c.get("num") or c.get("index") or "").strip() not in bad]
            for n, v in bad.items():
                rej_log.append((n, "集群评审驳回：" + "；".join(v)[:100]))
            with _cl_lock:
                result["cluster"]["reviewed"] += len(kept)
                result["cluster"]["rejected"] += len(bad)
            _log_do(log, f"  ⚠ 第 {idx} 块 {len(bad)} 处改动被评审驳回并丢弃"
                         f"（保留 {len(kept)} 处，协作轮数已用尽）", "err")
            return kept, rej_log

        def _run_block(job):
            """取回一个块的模型提议（并发时在工作线程执行；校验合并不在这里）。

            规则文本按块级裁剪（select_rules_for_chunk）；`_ask_block` 内部
            二分拆块时沿用父块的规则文本（是子块的超集，正确性无损）。
            集群开启时：提议成员按块轮转（idx % n），评审成员复核后返回驳回明细。
            """
            idx, chunk = job
            _tick()                    # 取消检查（线程内）：调用接口前先看一眼
            first, last = chunk[0][0], chunk[-1][0]
            member = cl_cal[(idx - 1) % len(cl_cal)] if cl_cal else None
            chat_fn = _chat_of(member)
            if member is not None:
                _log_do(log, f"  · 第 {idx} 块由提议智能体「{member.get('name')}」处理")
            rules_txt_i = _chunk_rules_text(chunk)
            scope = (f"【本块范围】全长 {len(cues)} 条中的第 {idx}/{n_chunks} 块"
                     f"（序号 {first}–{last}）；只处理本块条目。")
            # 自定义校准指令（2026-11-25）：整轮恒定，前置进 scope_text 通道
            # （已全链透传至 build_user_prompt 的 extra），无需改 _ask_block 签名。
            if task_instruction:
                scope = "【本轮校准任务指令】\n" + str(task_instruction).strip() + "\n\n" + scope
            changes, block_fail = _ask_block(chat_fn, mode_flag, rules_txt_i, chunk,
                                             round_no, max_tokens, log, _tick,
                                             style=style, with_ref=include_ref,
                                             prev_text=prev_text, scope_text=scope,
                                             think=(_think if thinking else None),
                                             web=web, media=media, stats=result,
                                             think_rounds=think_rounds,
                                             base_evidence=evidence_text_for_chunk(
                                                 result.get("base_evidence"), chunk))
            rej_log = []
            if cl_rev and changes:
                changes, rej_log = _cluster_review(idx, chunk, changes, chat_fn,
                                                   rules_txt_i, scope)
            return idx, chunk, changes, block_fail, rej_log

        conc = result["concurrency"]
        if conc > 1:
            _log_do(log, f"  → 滑动窗口并发调用：{conc} 路（动态补位，校验合并按块序串行）", "ok")
        def _iter_block_results():
            if conc <= 1:
                for job in pending:
                    _tick()
                    idx, chunk = job
                    first, last = chunk[0][0], chunk[-1][0]
                    _log_do(log, f"[5/8] 第 {idx}/{n_chunks} 块（{len(chunk)} 条，{first}–{last}）…")
                    _traj(f"block {idx}/{n_chunks} cues={first}-{last} start")
                    yield _run_block(job)
                return
            # 滑动窗口：谁先完成谁释放槽位，避免固定批次的木桶等待；按块序缓存并提交。
            next_pos = 0
            buffered = {}
            ordered_idxs = [j[0] for j in pending]
            with ThreadPoolExecutor(max_workers=conc) as pool:
                in_flight = {}
                cursor = 0
                while cursor < len(pending) and len(in_flight) < conc:
                    _tick()
                    job = pending[cursor]
                    idx, chunk = job
                    first, last = chunk[0][0], chunk[-1][0]
                    _log_do(log, f"[5/8] 第 {idx}/{n_chunks} 块（{len(chunk)} 条，{first}–{last}）…")
                    _traj(f"block {idx}/{n_chunks} cues={first}-{last} start")
                    in_flight[pool.submit(_run_block, job)] = idx
                    cursor += 1
                while in_flight:
                    done = next(as_completed(list(in_flight.keys())))
                    in_flight.pop(done)
                    res = done.result()
                    buffered[res[0]] = res
                    while cursor < len(pending) and len(in_flight) < conc:
                        _tick()
                        job = pending[cursor]
                        idx, chunk = job
                        first, last = chunk[0][0], chunk[-1][0]
                        _log_do(log, f"[5/8] 第 {idx}/{n_chunks} 块（{len(chunk)} 条，{first}–{last}）…")
                        _traj(f"block {idx}/{n_chunks} cues={first}-{last} start")
                        in_flight[pool.submit(_run_block, job)] = idx
                        cursor += 1
                    while next_pos < len(ordered_idxs) and ordered_idxs[next_pos] in buffered:
                        yield buffered.pop(ordered_idxs[next_pos])
                        next_pos += 1
        if True:
            for idx, chunk, changes, block_fail, cl_rej in _iter_block_results():
                first, last = chunk[0][0], chunk[-1][0]
                if block_fail:
                    failed_blocks += 1
                _traj(f"block {idx}/{n_chunks} cues={first}-{last} done "
                      f"changes={len(changes)}{' FAILED' if block_fail else ''}")
                block_rej = _merge_changes(chunk, changes)
                # ---------- 拒绝整改回路（2026-11-24，限 1 次/块）----------
                # 普通 validate 拒绝旧版只 append 到 rejected 就丢弃；对比
                # invalid/truncated 有 feedback 重问、集群评审有驳回整改，这里
                # 同样把「被拒条目 + 原因 + 整改要求」回喂模型一次，让「改了但
                # 依据不对」有第二次改对的机会。证据快照（verified_evidence）与
                # ckpt 均不受影响：整改结果在 _save_ckpt 之前按同一通道合并。
                if block_rej:
                    member_r = cl_cal[(idx - 1) % len(cl_cal)] if cl_cal else None
                    _tick()
                    _log_do(log, f"  ↻ 第 {idx} 块 {len(block_rej)} 处改动未通过校验，"
                                 f"回喂模型整改一次（附被拒条目与原因）", "err")
                    _r_changes, _r_fail = _ask_block(
                        _chat_of(member_r), mode_flag, _chunk_rules_text(chunk),
                        chunk, round_no, max_tokens, log, _tick,
                        style=style, with_ref=include_ref, prev_text=prev_text,
                        scope_text=(f"【本块范围】全长 {len(cues)} 条中的第 "
                                    f"{idx}/{n_chunks} 块（序号 {first}–{last}）；"
                                    "只处理本块条目。"),
                        think=(_think if thinking else None),
                        feedback=build_reject_feedback(block_rej, style),
                        web=web, media=media, stats=result,
                        think_rounds=think_rounds)
                    if _r_changes:
                        _merge_changes(chunk, _r_changes)
                for num, why in (cl_rej or ()):     # 集群评审驳回（写进同一份报告）
                    rejected.append((num, "", why))
                _save_ckpt(idx)        # 每块落盘：长片源中断后可续跑
                _log_do(log, f"  → 累计采纳 {len(accepted)} 处，拒绝 {len(rejected)} 处",
                        "ok" if accepted else "dim")
                # 连续两块被端点限流 ⇒ 剩余块注定同样失败，立刻收手
                # （2026-10-15 实测：不早停会白烧 30 分钟额度才到既有中止条件）
                if failed_blocks >= 2 and _quota_error_kind(_LAST_ENDPOINT_ERROR[0]):
                    _k = _quota_error_kind(_LAST_ENDPOINT_ERROR[0])
                    _hint = _quota_hint(_k, _LAST_ENDPOINT_ERROR[0])
                    _log_do(log, "  ✗ 连续两块被端点限流，本轮中止（避免白烧额度）", "err")
                    _log_do(log, "  · " + _hint, "err")
                    result["error"] = _hint
                    result["quota_aborted"] = True
                    return result

        # ---------- 停止条件（异常分支）：多数块拿不到可信结果 → 本轮不可信 ----------
        # Harness 设计要点：不能等模型「自报完成」就照常产出；接口持续故障时，
        # 宁可整轮失败让用户检查接口后重跑，也不写一份静默漏改的产物。
        # 2026-10-01 v2：报错必须给出**一个动作**。实践中这一支绝大多数是
        # 「设置里的端点与模型/Key 不匹配」（火山 Token Plan 地址配按量模型，
        # 或反过来），而不是真的网络故障——所以先指向设置页的「自动匹配」。
        if failed_blocks and (failed_blocks == n_chunks
 or (failed_blocks >= 3 and failed_blocks * 3 >= n_chunks)):
            _k0 = _quota_error_kind(_LAST_ENDPOINT_ERROR[0])
            _qh = (("【端点限流】" + _quota_hint(_k0, _LAST_ENDPOINT_ERROR[0])
                    + "\n\n") if _k0 else "")
            result["error"] = (_qh +
                f"AI 接口持续异常：{failed_blocks}/{n_chunks} 块经重试仍未取得有效结果，"
                f"本轮校准不可信，已在合并写盘前中止（未生成输出）。"
                f"处置：打开「设置 → 全局 AI」点一次「自动匹配」（程序会按接口地址"
                f"纠正模型与预算），再点「测试接口」确认连通后重跑；"
                f"若仍不通，检查密钥类型与额度（火山 Token Plan 的 Key 只能配 "
                f"/api/plan/v3 地址，按量 Key 才配 /api/v3）。"
                f"上面每块的具体报错已列出，可按其原文定位。")
            _log_do(log, "  ✗ " + result["error"], "err")
            return result
        if failed_blocks:
            _log_do(log, f"  ⚠ {failed_blocks}/{n_chunks} 块因接口异常按无改动跳过"
                         f"（未达中止阈值，可「再次校准」补跑）", "err")

        result["ai_changes"] = len(accepted)
        result["rejected"] = len(rejected)
        result["rejected_items"] = rejected
        # 「机器判不准、值得人工看一眼」的拒绝项（长片源收尾复核用）
        _soft_keys = ("跨度", "新增文本", "无知识库依据", "行宽", "膨胀",
                      "残留错形", "拉丁", "改坏")
        result["manual_check"] = [r for r in rejected
                                  if any(k in r[2] for k in _soft_keys)][:80]

        # 风格改派建议（2026-09-18 实操沉淀）：term 风格下，若模型反复提出
        # 整句重写却被名词级校验大面积挡回（跨度过大/新增文本），说明本片是机翻腔
        # （如谷翻反应片），术语级校准改不动。当轮就提醒改用 rewrite 风格再跑一轮，
        # 而不是让用户翻报告才发现 ai_changes ≈ 0。
        # 2026-11-24：保留 4b 阶段「显式 term + hot==0」提前给出的强提示，
        # 不要把 suggest_rewrite 无条件打回 False。
        _early_suggest = bool(result.get("suggest_rewrite"))
        result["suggest_rewrite"] = _early_suggest
        if style == "term" and rejected:
            _rw_keys = ("跨度", "新增文本", "无知识库依据")
            _rw_n = sum(1 for r in rejected if any(k in r[2] for k in _rw_keys))
            if _rw_n >= 6 and _rw_n >= len(accepted):
                result["suggest_rewrite"] = True
                _log_do(log, f"  ⚠ 本片疑为机翻腔：{_rw_n} 条整句重写提议被名词级校验挡回"
                             f"（仅采纳 {len(accepted)} 处）。建议改用 rewrite 风格（整句重写）"
                             f"重跑一轮，或人工确认后逐条覆盖。", "err")

        # ---------- 7. 合并回填 ----------
        _tick()
        _log_do(log, "[7/8] 合并回填（只替换中文行，结构一字不动）…")
        lines, srt_cues, crlf, bom = parse_srt(base)
        mapping = {}
        skipped = 0
        for cue in srt_cues:
            if cue.num in accepted and cue.zh_lines:
                new = accepted[cue.num]
                if new.count("\n") != len(cue.zh_lines) - 1:
                    skipped += 1
                    continue
                mapping[cue.num] = new
        body = rebuild_srt(lines, srt_cues, mapping, crlf, bom)
        _write_text(out, body)
        if skipped:
            _log_do(log, f"  · {skipped} 条因行数不一致被回滚（保持原样）", "err")
        # 校准表存档（便于人工复盘 / learn 沉淀）
        tsv = os.path.join(tmp, "calib_AI.tsv")
        _write_text(tsv, "num\tnew_zh\n" + "".join(
            f"{k}\t{v}\n" for k, v in sorted(mapping.items(), key=lambda kv: int(kv[0])
                                             if kv[0].isdigit() else 0)))
        _log_do(log, f"  → 已写入 {out}（采纳 {len(mapping)} 处）", "ok")

        # ---------- 8. 独立校验 ----------
        _tick()
        _log_do(log, "[8/8] 独立校验（脚本 verify：序号/时间轴/英文行/换行/BOM）…")
        rc, text = run_script(python, script, ["verify", src, out], log, cancel)
        for line in text.splitlines():
            if line.strip():
                _log_do(log, "  · " + line.strip())
        if rc != 0 or "VERIFY OK" not in text:
            result["error"] = "校验未通过：时间轴/序号/格式可能被改动，已中止"
            _log_do(log, "  ✗ 校验未通过，输出文件仅供排查", "err")
            return result
        _log_do(log, "  ✓ 校验通过：仅中文行变化", "ok")

        # ---------- 8b. 行宽体检（脚本 length，与排版线同一判据）----------
        # verify 只断言「结构未变」，不查行宽；整句重写最容易把中文行写长，
        # 故长片源收尾必须再过一道（脚本侧 length 超限退出码 1，与这里判据一致）。
        _tick()
        rc, text = run_script(python, script, ["length", out], log, cancel)
        m = re.search(r"内容行超限 (\d+) 处", text)
        result["width_over"] = int(m.group(1)) if m else 0
        m2 = re.search(r"最宽内容行 ([\d.]+): (.*)", text)
        if m2:
            result["width_widest"] = (m2.group(1), m2.group(2))
        if result["width_over"]:
            _log_do(log, f"  ⚠ 行宽超限 {result['width_over']} 处"
                         f"（>{MAX_LINE_WIDTH:.0f} 汉字当量），已记入报告", "err")
            if strict_width:
                result["error"] = f"行宽体检未通过：{result['width_over']} 处超限"
                return result
        else:
            _log_do(log, f"  ✓ 行宽体检通过（最宽 {result['width_widest'][0] or '—'} / "
                         f"{MAX_LINE_WIDTH:.0f} 汉字当量）", "ok")

        # ---------- 8c. 跨 cue 一致性扫描（2026-11-24 P1，报告-only）----------
        # 逐 cue 闸门看不到跨 cue 问题；这里纯字符串全片扫书名号断裂/相邻重复/
        # 同源异译，只记入报告供人工/下轮 rewrite 处理，不自动改产物。
        try:
            result["cross_cue"] = _cross_cue_consistency(srt_cues, mapping)
            if result["cross_cue"]:
                _log_do(log, f"  ⚠ 跨 cue 一致性候选 {len(result['cross_cue'])} 处"
                             "（书名号断裂/相邻重复/同源异译，已记入报告，未自动改）", "err")
        except Exception as e:                           # noqa: BLE001
            result["cross_cue"] = []
            _log_do(log, f"  ⚠ 跨 cue 扫描异常（不影响校准）：{e}", "err")

        # ---------- 8d. audit 交付门禁（2026-11-24 P1）----------
        # 逐 cue 闸门 + 跨 cue 扫描之后，再用 audit 三扫收口：高置信错形残留
        # （参考行已佐证）机械补校 wrong→official 并重验；无锚点判 inconclusive。
        try:
            _rc_a, _txt_a = run_script(python, script,
                                       ["audit", out, "--mode", mode_key, "--json"],
                                       log, cancel)
            _aud = json.loads(_txt_a) if _txt_a.strip().startswith("{") else {}
            _s2hi = _aud.get("variant_residue_high") or []
            _anchors = int(_aud.get("anchors") or 0)
            result["audit_gate"] = {
                "anchors": _anchors, "s2_hi": len(_s2hi),
                "s1": len(_aud.get("latin_residue") or []),
                "s3": len(_aud.get("family_gap") or [])}
            if _anchors == 0:
                _log_do(log, "  ⚠ audit 无参考行锚点，三扫仅供参考（inconclusive）", "err")
            if _s2hi:
                _al, _ac, _acrlf, _abom = parse_srt(out)
                _amap = {}
                for _rec in _s2hi:
                    _n = str(_rec.get("num"))
                    _w, _c = _rec.get("wrong"), _rec.get("official")
                    if not _w or not _c:
                        continue
                    _cur = _amap.get(_n)
                    if _cur is None:
                        _cue = next((c for c in _ac if c.num == _n), None)
                        _cur = "\n".join(_cue.zh_lines) if _cue and _cue.zh_lines else ""
                    if _w in _cur:
                        _amap[_n] = _cur.replace(_w, _c)
                if _amap:
                    _abody = rebuild_srt(_al, _ac, _amap, _acrlf, _abom)
                    _write_text(out, _abody)
                    _rc_v, _txt_v = run_script(python, script, ["verify", src, out], log, cancel)
                    if _rc_v == 0 and "VERIFY OK" in _txt_v:
                        result["audit_fixes"] = len(_amap)
                        _log_do(log, f"  ✓ audit 门禁机械补校 {len(_amap)} 处高置信残留（重验通过）", "ok")
                    else:
                        _write_text(out, body)        # 回滚到补校前
                        _log_do(log, "  ✗ audit 补校后重验未过，已回滚", "err")
        except Exception as e:                           # noqa: BLE001
            _log_do(log, f"  ⚠ audit 门禁异常（不影响校准）：{e}", "err")

        # ---------- 9. 片源档案与学习沉淀（v1.15.1）----------
        # 「再次校准」除校准字幕外还要给出：官方中文核对 / 脚本沉淀建议 /
        # 10 个 tag / 中文标题。这些都是**附加产出**：取消或失败都不能让
        # 已经校验通过的字幕白跑，故一律吞掉异常、只记日志。
        try:
            _tick()
            # v1.15.4：这里**不能**再把 max_tokens 压到 4096 —— 推理模型
            # （deepseek-flash / reasoner 等）会先吐思考链，4096 常被思考吃光、
            # 正文为空（finish_reason=length），片源档案整段落空（报告里
            # 「四、官方中文核对」「五、脚本沉淀建议」全显示「无」，
            # 用户完全看不出是失败还是真没有）。实测同片源：4096 必失败；
            # 8192 正常产出标题 / 10 个 tag / 官方中文 / 脚本建议四段。
            result["meta"] = build_meta(chat, mode_flag, src, cues,
                                        result["accepted"], log, round_no,
                                        max_tokens=max_tokens,
                                        think=_think if thinking else None,
                                        context_tokens=context_tokens,
                                        orig_title=result.get("orig_title") or "",
                                        web=web)
        except CalibCancelled:
            _log_do(log, "  片源档案已取消（字幕结果不受影响）", "err")
        except Exception as e:  # noqa: BLE001
            _log_do(log, f"  ⚠ 片源档案异常（不影响校准结果）：{e}", "err")
        # ---------- 9b. 官方核对采纳（对象级优化，2026-10-19）----------
        # 放在「片源档案」之后、学习沉淀之前：报告已产出高把握条目，这里落盘；
        # 应用后立即重跑 verify，不通过整批回滚。失败不影响已校验通过的校准结果。
        if OPT_ENABLED and isinstance(result.get("meta"), dict):
            try:
                _adopted = _adopt_official_terms(
                    src, out, result["meta"].get("official_terms") or [],
                    python, script, log, cancel)
                if _adopted:
                    result["meta"]["_adopted"] = _adopted
                    result["adopt_changes"] = len(_adopted)
            except CalibCancelled:
                raise
            except Exception as e:                   # noqa: BLE001
                _log_do(log, f"  ⚠ 官方核对采纳异常（不影响校准结果）：{e}", "err")

        # ---------- 8c. 不动点门禁（P2-4c 2026-11-24；收尾硬化 A 修订判据）----------
        # 判据：机械层 = 「引擎 + 参考行保护」这个投影 P 在 base 上是否已收敛，即
        # P(base) == base（交付物再过一次引擎必须一字不改）。三点口径（2026-11-24）：
        #   ① 只在 base 真的经过机械层（脚本基线 / resume 产物）时才有意义；baseline=False
        #      且无 resume 时 base 就是原始源，没有机械层可验 → 跳过（None）。旧版对这种
        #      情况也复跑并比对，原始源当然会被引擎改 ⇒ 必然误报 fixed_point=False。
        #   ② 复跑输出同样过一遍参考行保护（与 base 的处理口径一致），否则 --endo 类
        #      「统一全部文本行」的模式会把保护性还原的参考行再改回去，也是误报。
        #   ③ 单跑不相等时最多再补 2 跑看是否收敛到稳定态，用于区分「渐进精修」与
        #      「振荡」——只做诊断，门禁结论仍以单跑幂等为准。
        # 根因侧（收尾硬化 A）：引擎此前对自身产物不幂等的唯一已知源是「错形 ⊂ 官方名」
        # 的规则（超频→超频演算→超频演算演算…），已在 replace._apply_pair 修掉，
        # 353 例幂等矩阵 0 非幂等。本门禁从此只负责兜底告警。
        _tick()
        _has_mech = (os.path.normpath(base) != os.path.normpath(src))
        result["fixed_point"] = None
        if _has_mech:
            _fp_out = os.path.join(tmp, "fixedpoint.srt")
            _tail = (mode_flag.split() if mode_flag else []) + (["--fix-en"] if fix_en else [])
            rc, text = run_script(python, script, [base, "--out", _fp_out] + _tail, log, cancel)
            if rc == 0 and os.path.isfile(_fp_out):
                _protect_ref_lines(src, _fp_out)
                _h1 = _hash_file(base)
                _h2 = _hash_file(_fp_out)
                result["fixed_point_sha"] = _h1
                if _h1 == _h2:
                    result["fixed_point"] = True
                    result["fixed_point_passes"] = 1
                    _log_do(log, f"  ✓ 不动点成立：引擎在 base 上零改动（SHA256 {_h1[:16]}…）", "ok")
                else:
                    _n1 = _srt_changed_cues(base, _fp_out)
                    result["fixed_point"] = False
                    _cur, _prev, _passes, _conv = _fp_out, _h2, 1, False
                    for _i in range(2):
                        _nxt = os.path.join(tmp, "fixedpoint%d.srt" % (_i + 2))
                        rc2, _t2 = run_script(python, script, [_cur, "--out", _nxt] + _tail,
                                              log, cancel)
                        if rc2 != 0 or not os.path.isfile(_nxt):
                            break
                        _protect_ref_lines(src, _nxt)
                        _hn = _hash_file(_nxt)
                        _passes += 1
                        if _hn == _prev:
                            _conv = True
                            break
                        _cur, _prev = _nxt, _hn
                    result["fixed_point_passes"] = _passes
                    result["fixed_point_converges"] = _conv
                    result["fixed_point_break"] = _n1
                    if _conv:
                        _log_do(log, f"  ⚠ 不动点未成立：引擎在 base 上仍会改 {_n1} 处，但 "
                                     f"{_passes} 跑后收敛到稳定态（渐进精修，非振荡）——"
                                     "交付物再过引擎会变化，建议以稳定态复跑后交付", "err")
                    else:
                        _log_do(log, f"  ✗ 不动点未成立且 {_passes} 跑仍不收敛：引擎在 base 上改 "
                                     f"{_n1} 处且持续变化（振荡规则），交付前必须排查", "err")
            else:
                _log_do(log, "  ⚠ 不动点门禁跳过（引擎复跑失败）", "err")
        else:
            result["fixed_point_skipped"] = "no-mechanical-layer"
            _log_do(log, "  · 不动点门禁跳过：base 为原始源（未跑脚本基线），无机械层可验", "dim")

        # ---------- 8e. 会话级回灌固化（P2-4b）----------
        result["session_canonicals"] = [
            {"term": t, "official": o, "mode": mode_key,
             "source": s, "confidence": c, "cue": n}
            for (t, o, s, c, n) in _session_canonicals]
        if result["session_canonicals"]:
            _log_do(log, f"  → 会话回灌 {len(result['session_canonicals'])} 条已落 "
                         f"{os.path.basename(_session_path)}（当轮已生效）", "ok")
            _promote = _promote_session_canonicals(
                result["session_canonicals"], python, script, log, cancel)
            result["session_promote"] = _promote
            if _promote.get("state") == "promoted":
                _log_do(log, f"  ✓ 高置信条目已固化进真源并重建 CHECK OK"
                             f"（{_promote.get('n')} 条）", "ok")
            elif _promote.get("state") == "reverted":
                _log_do(log, "  ⚠ 固化失败已自动回滚真源（字幕结果不受影响）", "err")
            elif _promote.get("state") == "disabled":
                _log_do(log, "  · 固化未启用（设 VT_SESSION_PROMOTE=1 可当轮写入真源+重建）",
                        "dim")

        if result["accepted"] or result["script_changes"]:
            try:
                _tick()
                result["learn"] = run_learn(python, script, src, out, mode_flag,
                                            log, cancel, kb=learn_kb)
            except CalibCancelled:
                _log_do(log, "  学习沉淀已取消（字幕结果不受影响）", "err")
            except Exception as e:  # noqa: BLE001
                _log_do(log, f"  ⚠ 学习沉淀异常：{e}", "err")

        # Jev 只复核已通过机械校验的 accepted；绝不回写 accepted 或字幕产物。
        from features.calibrate.calib_decision import apply_shadow
        apply_shadow(result, decision_client, log=log)
        _tel_emit_shadow("decision", result.get("decision") or {})

        # Jev 对象级 mention 影子审核（第二条影子链，纪律同上：绝不回写产物）。
        _mention_shadow_review(result, decision_client, out, mode_key,
                               report, log)

        # 报告
        _write_report(report, src, out, mode_flag, round_no, result, rules)
        _append_adopt_section(report, (result.get("meta") or {}).get("_adopted") or [])
        result["verified_evidence_chars"] = len(result.get("verified_evidence") or "")
        if result["verified_evidence_chars"]:
            _log_do(log, f"  · 本轮 A 级来源证据 {result['verified_evidence_chars']} 字"
                         "（official/wiki 命中，可用于放行查证到的官方名）", "dim")
        result["ok"] = True
        result["seconds"] = round(time.time() - t0, 1)
        _log_do(log, f"AI 校准完成（第 {round_no} 轮）：脚本 {result['script_changes']} 处"
                     f" + AI {result['ai_changes']} 处，拒绝 {result['rejected']} 处，"
                     f"耗时 {result['seconds']}s", "ok")
        _log_do(log, f"报告：{report}")
        _tel_round_end(result)
        return result
    except CalibCancelled:
        result["error"] = "已取消"
        _log_do(log, "已取消 AI 校准", "err")
        _tel_round_end(result)
        return result
    except Exception as e:  # noqa: BLE001
        result["error"] = f"{type(e).__name__}: {e}"
        _log_do(log, f"AI 校准异常：{result['error']}", "err")
        _tel_round_end(result)
        return result
    finally:
        if workdir is None:
            try:                                  # 清理临时目录（保留产物）
                import shutil
                shutil.rmtree(tmp, ignore_errors=True)
            except Exception:  # noqa: BLE001
                pass


def _split_chunks(cues, max_cues: int, max_chars: int):
    """按 cue 条数与字符预算切块（两项任一超限即切）。"""
    chunks, cur, chars = [], [], 0
    for cue in cues:
        ln = len(cue[1]) + len(cue[0]) + 4
        if cur and (len(cur) >= max_cues or chars + ln > max_chars):
            chunks.append(cur)
            cur, chars = [], 0
        cur.append(cue)
        chars += ln
    if cur:
        chunks.append(cur)
    return chunks


def _is_content_inspection(msg) -> bool:
    """端点内容审核拦截（2026-11-25）：百炼 data_inspection_failed / inappropriate
    content 等。这是**永久性内容拒绝**，不是瞬时抽风——盲目重问同一内容只会再被拒、
    再撞 300s 超时空转。命中后应二分隔离（小块更易过审）或跳过，绝不原块重问。"""
    m = (msg or "").lower()
    return ("data_inspection_failed" in m or "inappropriate content" in m
            or "content inspection" in m or "内容审核" in m or "data_inspection" in m)


def _is_timeout(msg) -> bool:
    """请求超时（2026-11-25）：300s 无响应。多条块超时多半是块太大/输出太多，
    重问同块只会再超时；二分隔离比原地重问更省时间。"""
    m = (msg or "").lower()
    return ("超时" in m or "timeout" in m or "timed out" in m or "没收到任何数据" in m)


def _ask_block(chat, mode_flag, rules_txt, chunk, round_no, max_tokens, log, tick,
               style="term", with_ref=True, prev_text="", scope_text="",
               attempt=0, think=None, feedback="", web=None, media=None,
               tool_round=0, evidence="", media_evidence="", stats=None,
               think_rounds=0, base_evidence=""):
    """请模型判定一个块的改动，返回 (changes, hard_fail)。

    联网查证（2026-09-20）：web 传入 calib_web_agent.make_tools() 产物后，
    模型可先输出「工具请求」；本函数执行工具、把【联网查证结果】拼回用户
    提示词再问一次。往返轮数由 `think_rounds` 控制（v1.16.1）：0 = 关闭（不限，
    内部以 HARD_MAX_THINK_ROUNDS 兜底防死循环），>0 = 硬上限；旧行为等价于 1。
    工具轮不计入失败重试逻辑——工具回复解析不出改动时按正常流程继续走重试分支。

    音画证据（2026-10-12）：media 传入 calib_media_agent.make_tools() 产物后，
    模型可请求 audio_evidence / frame_evidence；证据进独立的
    【音画证据】回填块（与联网结果分开，模型不会把两者混用）。

    失败处理策略（2026-09-15 对标 DeepSeek Harness 的异常分支 / 资源上限同步优化）：
      · ok        拿到完整数组（含 []＝无需改动）→ 直接采纳，绝不再误拆；
      · invalid   空响应 / 解析不出：先**原块重问一次**（多为偶发抽风，成本最低、
                  命中最高）；重问仍坏 → 该块按「无改动」跳过并记失败，
                  **不再无谓二分**——旧版会把一次接口抖动放大成 log2(N) 层拆块、
                  把积分烧在注定失败的调用上；
      · truncated 数组未闭合：第一反应改为**加倍 max_tokens 重问一次**（截断多半
                  只是输出预算不够），仍截断才二分拆块（保留「读不完→拆分→合并」
                  的自主能力）；单条仍截断则跳过该条。
    hard_fail = 本块（含全部拆出的子块）都没拿到可信结果，供上层做停止判定。
    v1.16.0：重问时经 `feedback` 把上次失败原因与整改要求写进提示词
    （build_user_prompt 组装），而不是干巴巴地重发同一份请求。
    """
    system = style_system_prompt(style, web=bool(web), media=bool(media))
    raw = ""
    err = ""
    prompt = build_user_prompt(mode_flag, rules_txt, chunk, round_no,
                               style=style, with_ref=with_ref,
                               prev_text=prev_text, scope_text=scope_text,
                               feedback=feedback, evidence=evidence,
                               media_evidence=media_evidence,
                               base_evidence=base_evidence)
    # 心跳：非流式请求在模型吐完之前**没有任何输出**，一块 400 条正常也要
    # 一分多钟。以前这里一声不响，用户只能判断成"卡死"（2026-10-05 实测：
    # 一块因超时重试拖到 7 分 39 秒）。这里先说明"已发出、在等"，超时重试
    # 由 ai_client 经事件回调逐条打进同一份日志。
    if attempt == 0 and tool_round == 0:
        _log_do(log, "  → 已发出请求，等待模型返回…（单次请求超时会自动重试，"
                     "重试次数与已等待秒数会在下方逐条显示）", "dim")
    try:
        if think is not None:
            # v1.14.2：把模型思考链经 think(text) 上报到校准日志；回调方
            # （如自检的 fake_chat）不认识 on_reasoning 时抛 TypeError →
            # 退回普通调用，行为与旧版一致。
            try:
                raw = chat(prompt, system, max_tokens=max_tokens,
                           on_reasoning=think)
            except TypeError:
                raw = chat(prompt, system, max_tokens=max_tokens)
        else:
            raw = chat(prompt, system, max_tokens=max_tokens)
    except Exception as e:  # noqa: BLE001
        err = str(e)[:120]
        _LAST_ENDPOINT_ERROR[0] = str(e)[:300]
        _log_do(log, f"  ! 该块调用失败：{err}", "err")
    # ---- 内容审核拦截：永久拒绝，二分隔离而非盲目重问（2026-11-25 修复超时空转）----
    # 旧版把 400 data_inspection_failed 当「无效 JSON」原块重问 → 再被拒 → 撞 300s
    # 超时 ×3 重试空转。内容审核是永久拒绝，重问同内容徒劳；拆小块隔离更易过审。
    if not raw and _is_content_inspection(err):
        if len(chunk) > 1:
            tick()
            half = max(1, len(chunk) // 2)
            _log_do(log, f"  ! 内容审核拦截，拆为 {half}+{len(chunk) - half} 隔离重试"
                         "（小块更易过审，不盲目重问同内容）", "err")
            a, fa = _ask_block(chat, mode_flag, rules_txt, chunk[:half], round_no,
                               max_tokens, log, tick, style, with_ref, prev_text,
                               scope_text, 0, think, web=web, media=media,
                               evidence=evidence, media_evidence=media_evidence,
                               stats=stats, think_rounds=think_rounds,
                               base_evidence=base_evidence)
            b, fb = _ask_block(chat, mode_flag, rules_txt, chunk[half:], round_no,
                               max_tokens, log, tick, style, with_ref, prev_text,
                               scope_text, 0, think, web=web, media=media,
                               evidence=evidence, media_evidence=media_evidence,
                               stats=stats, think_rounds=think_rounds,
                               base_evidence=base_evidence)
            return a + b, (fa and fb)
        _log_do(log, "  ✗ 单条内容审核拦截，无法再拆，跳过该条", "err")
        return [], True
    # ---- 工具环：模型请求工具 → 执行 → 证据回填再问 ----
    # 两类工具（联网查证 / 音画证据）可混合出现在同一轮；web 与 media 各自
    # 处理自己名下的请求，证据合并回填。轮数上限（v1.16.1）：think_rounds>0
    # 用配置值；0＝关闭（不限）用内部安全上限兜底。
    _tr_cap = (think_rounds if (think_rounds and think_rounds > 0)
               else HARD_MAX_THINK_ROUNDS)
    if (web or media) and tool_round < _tr_cap:
        all_reqs = parse_tool_requests(raw)
        reqs = all_reqs[:2]          # 单轮上限 2 个（v2：超出部分明确告知模型）
        dropped = len(all_reqs) - len(reqs)
        if reqs:
            kinds = "、".join(dict.fromkeys(
                (r.get("tool") or "?") for r in reqs))
            _log_do(log, f"  ⌕ 模型发起工具请求（{kinds}，{len(reqs)} 个请求，"
                         f"第 {tool_round + 1}/{_tr_cap} 轮）…")
            if dropped:
                _log_do(log, f"  · 本次共 {len(all_reqs)} 个请求，"
                             f"单轮只执行前 2 个，已忽略 {dropped} 个")
            if stats is not None:
                stats["tool_calls"] = stats.get("tool_calls", 0) + len(reqs)
            # 证据按通道分派回填位：联网结果进 evidence、音画结果进
            # media_evidence（两个提示词块分开，模型不会把网页摘要当成
            # 音频证据用）。按工具名分组执行，避免按分隔符拆分结果。
            web_kinds = ("web_search", "search", "web_fetch", "fetch")
            web_part = media_part = ""
            if web:
                sub = [r for r in reqs if (r.get("tool") or "") in web_kinds]
                if sub:
                    # stats 透传：web_search 的 A 级命中同时并入会话证据
                    # （stats["verified_evidence"]），供后续证据校验放行官方名。
                    web_part = run_tools(sub, web, stats=stats)
            if media:
                sub = [r for r in reqs if (r.get("tool") or "") not in web_kinds]
                if sub:
                    media_part = run_tools(sub, None, media=media)
            if dropped:
                note = (f"\n（注：本轮你请求了 {len(all_reqs)} 个工具，"
                        f"单轮上限 2 个，其余 {dropped} 个未执行；"
                        "请基于已回填证据下结论，不要重复请求。）")
                web_part = (web_part or "") + note
            return _ask_block(chat, mode_flag, rules_txt, chunk, round_no,
                              max_tokens, log, tick, style, with_ref, prev_text,
                              scope_text, attempt, think, "",
                              web=web, media=media,
                              tool_round=tool_round + 1,
                              evidence=(_clip_evidence(evidence + "\n\n" + web_part)
                                        if web_part else evidence),
                              media_evidence=(_clip_evidence(
                                  media_evidence + "\n\n" + media_part,
                                  MAX_MEDIA_EVIDENCE_CHARS)
                                  if media_part else media_evidence),
                              stats=stats, think_rounds=think_rounds,
                              base_evidence=base_evidence)
    changes, status = parse_changes(raw)
    if status == "ok":
        return changes, False

    if attempt == 0:
        # 超时多条块：二分隔离而非原地重问（2026-11-25）。重问同一超时块只会再撞
        # 300s×3 重试空转；拆小块降低单块输出量，更可能在超时窗内吐完。
        if status == "invalid" and _is_timeout(err) and len(chunk) > 1:
            tick()
            half = max(1, len(chunk) // 2)
            _log_do(log, f"  ! 请求超时，拆为 {half}+{len(chunk) - half} 隔离重试"
                         "（不重问同一超时块）", "err")
            a, fa = _ask_block(chat, mode_flag, rules_txt, chunk[:half], round_no,
                               max_tokens, log, tick, style, with_ref, prev_text,
                               scope_text, 0, think, web=web, media=media,
                               evidence=evidence, media_evidence=media_evidence,
                               stats=stats, think_rounds=think_rounds,
                               base_evidence=base_evidence)
            b, fb = _ask_block(chat, mode_flag, rules_txt, chunk[half:], round_no,
                               max_tokens, log, tick, style, with_ref, prev_text,
                               scope_text, 0, think, web=web, media=media,
                               evidence=evidence, media_evidence=media_evidence,
                               stats=stats, think_rounds=think_rounds,
                               base_evidence=base_evidence)
            return a + b, (fa and fb)
        # 第一次失败先原地重问（truncated 时已自动加倍输出预算；invalid 用原预算）；
        # v1.16.0：附上失败原因与整改要求——反馈也是接口的一部分。
        tick()
        if status == "truncated":
            feedback = ("上一次回复因输出过长被截断。整改要求：reason 一句话即可；"
                        "无需改动的条目一律不要输出；只输出需要修改的条目；"
                        "严格保持 JSON 数组完整闭合。")
            _log_do(log, f"  ! 返回被截断，原地重问一次（{len(chunk)} 条，"
                         f"输出预算加倍，已附整改要求）", "err")
        else:
            feedback = ("上一次回复未取得有效 JSON 数组"
                        + (f"（{err}）" if err else "")
                        + "。整改要求：只输出严格 JSON 数组本身——不要任何解释、"
                          "不要 markdown 代码围栏；元素形如 "
                          '{"num":"12","new_zh":"...","reason":"..."}；'
                          "无需改动时输出 []。")
            _log_do(log, f"  ! 未取到有效 JSON，原地重问一次（{len(chunk)} 条，"
                         f"已附整改要求）", "err")
        return _ask_block(chat, mode_flag, rules_txt, chunk, round_no,
                          # 截断重问加倍输出预算：上限 1M（v1.16.1 随设置页「输出」
                          # 档位提到 1M）；且**绝不低于**用户配置值——否则用户配
                          # 1M 时会被这里的旧 512K 硬顶反向打回，越配越小。
                          max(max_tokens, min(max_tokens * 2, 1048576))
                          if status == "truncated" else max_tokens,
                          log, tick, style, with_ref, prev_text, scope_text, 1,
                          think, feedback, web=web, media=media,
                          evidence=evidence, media_evidence=media_evidence,
                          stats=stats, think_rounds=think_rounds,
                              base_evidence=base_evidence)

    if status == "invalid":
        _log_do(log, "  ✗ 重问后仍未取得有效结果，该块按无改动跳过"
                     + (f"（{err}）" if err else ""), "err")
        return [], True
    if len(chunk) <= 1:
        _log_do(log, "  ! 单条加倍后仍被截断，跳过该条", "err")
        return [], True
    tick()
    half = max(1, len(chunk) // 2)
    _log_do(log, f"  ! 重问仍被截断，拆为 {half}+{len(chunk) - half} 分块重试", "err")
    a, fa = _ask_block(chat, mode_flag, rules_txt, chunk[:half], round_no,
                       max_tokens, log, tick, style, with_ref, prev_text,
                       scope_text, 0, think, web=web, media=media,
                       evidence=evidence, media_evidence=media_evidence,
                       stats=stats, think_rounds=think_rounds,
                              base_evidence=base_evidence)
    b, fb = _ask_block(chat, mode_flag, rules_txt, chunk[half:], round_no,
                       max_tokens, log, tick, style, with_ref, prev_text,
                       scope_text, 0, think, web=web, media=media,
                       evidence=evidence, media_evidence=media_evidence,
                       stats=stats, think_rounds=think_rounds,
                              base_evidence=base_evidence)
    return a + b, (fa and fb)


# ---- 原始标题提取（v1.16.1）------------------------------------------------
# 用户要求（2026-09-28）：校准完成后要「**参考原始的标题**，生成新的标题」，
# 且 tag 必须来自字幕内容。原始标题优先取下载阶段随视频落盘的 `视频信息.txt`
# （v1.17.1 起该文件是三段式 源地址/来源/原简介，没有「标题:」行，这里自然
# 落空），再退回同目录的视频文件名（下载文件夹即标题），最后才是字幕文件名。
# 纯本地、不联网、不抛异常。
_VIDEO_EXTS_FOR_TITLE = (".mp4", ".mkv", ".flv", ".webm", ".mov", ".avi",
                         ".m4v", ".ts", ".mp3", ".m4a", ".wav", ".flac")


def _title_from_info_txt(path: str) -> str:
    """从 视频信息.txt 取「标题:」行的值（容忍全角冒号与前后空白）。"""
    try:
        txt = _read_text(path)
    except Exception:  # noqa: BLE001
        return ""
    for ln in txt.splitlines():
        m = re.match(r"\s*标题\s*[:：]\s*(.+?)\s*$", ln)
        if m:
            t = m.group(1).strip()
            if t and t != "（未知标题）":
                return t
    return ""


def _clean_sub_name(path: str) -> str:
    """字幕文件名 → 勉强可用的标题（剥掉【字幕】前缀与机翻/校准后缀）。"""
    s = os.path.splitext(os.path.basename(path))[0]
    s = re.sub(r"^【字幕】", "", s)
    s = re.sub(r"[.\-](?:en|ja|ko|zh)\b.*$", "", s)
    s = re.sub(r"[.\-](?:谷歌翻译|微软翻译|已校准|calib|ai|口播优化版|自然化|润色版|r\d+).*$",
               "", s)
    return s.strip() or os.path.splitext(os.path.basename(path))[0]


def read_original_title(src: str) -> str:
    """尽力取片源的「原始标题」（片源档案据此改写新标题）。

    顺序：字幕同目录/上级目录 `*信息.txt` 的「标题:」→ 同目录视频文件名 →
    字幕文件名（去噪）。取不到返回 ""。纯本地、不联网。
    """
    try:
        d = os.path.dirname(os.path.abspath(src))
    except Exception:  # noqa: BLE001
        return ""
    for base in (d, os.path.dirname(d), os.path.dirname(os.path.dirname(d))):
        if not base or not os.path.isdir(base):
            continue
        try:
            names = sorted(os.listdir(base))
        except OSError:
            continue
        for fn in names:                       # ① 视频信息.txt 的「标题:」
            if fn.endswith("信息.txt"):
                t = _title_from_info_txt(os.path.join(base, fn))
                if t:
                    return t
        for fn in names:                       # ② 同目录视频/音频文件名
            if os.path.splitext(fn)[1].lower() in _VIDEO_EXTS_FOR_TITLE:
                return os.path.splitext(fn)[0]
    return _clean_sub_name(src)                # ③ 字幕文件名（去噪）


# ============================ 第 9 步：片源档案（v1.15.1）============================
# 用户要求（2026-09-19）：「再次校准」除校准字幕外，还要
#   ① 检索官方中文  ② 基于改动优化脚本  ③ 总结 10 个 tag  ④ 给出合适的中文标题。
# 其中 ② 由脚本现成的 `learn` 子命令机械承担（有频次门槛，安全）；
# ①③④ 由一次 LLM 调用产出。全部写进**同一份**校准报告（多轮复写，不堆文件）。
#: tag 个数（用户指定）
META_TAG_COUNT = 10
#: 投喂模型的字幕采样上限（**未给上下文预算时的默认值**；v1.15.4 起按
#: `context_tokens` 放大——默认 1M token 预算下基本等于全量投喂）
META_SAMPLE_CUES = 150
META_SAMPLE_CHARS = 12000
#: 单 token 约合字符数（中英混排的保守估计），用于把上下文 token 预算
#: 换算成「可喂入的字幕字符数」。
CHARS_PER_TOKEN = 2.0
#: 单次输出额度的硬上限（防呆）。用户要求「按模型最大值」，这里给足空间；
#: 端点不接受时程序会按错误类型自动减半重试。
MAX_OUT_TOKENS = 1000000


def meta_sample_budget(context_tokens):
    """把「上下文 token 预算」换算成片源档案的采样上限。

    只动用预算的 1/4（其余留给提示词骨架、规则文本与输出），默认 1M token
    ⇒ 上限 25 万条 cue / 50 万字符，对任何正常片源都等于**全量投喂**。
    """
    n = int(context_tokens or 0)
    if n <= 0:
        return META_SAMPLE_CUES, META_SAMPLE_CHARS
    return (max(META_SAMPLE_CUES, n // 4),
            max(META_SAMPLE_CHARS, int(n * CHARS_PER_TOKEN / 4)))


def _budget_error_kind(msg):
    """调用失败是否与输出额度有关：'exhausted'（额度被思考链吃光，需更大）/
    'too_big'（端点不接受这么大的值，需更小）/ ''（与额度无关）。"""
    m = str(msg or "").lower()
    if ("思考" in m or "finish_reason=length" in m or "截断" in m
            or "truncat" in m):
        return "exhausted"
    if "max_tokens" in m or "max tokens" in m:
        return "too_big"
    if "too large" in m or "exceeds" in m or "范围" in m or "超出" in m:
        return "too_big"
    return ""

META_SYSTEM = (
    "你是资深的中日英游戏文案与直播视频本地化专家，熟悉鸣潮、明日方舟、"
    "明日方舟：终末地、战双帕弥什等作品的官方简体中文译名与社区常用叫法。"
    "只输出一个 JSON 对象，不要任何解释，不要代码块围栏。"
)


def _sample_cues(cues, max_n: int = META_SAMPLE_CUES,
                 max_chars: int = META_SAMPLE_CHARS):
    """均匀采样 cue：首尾必取，保证模型既看到开场也看到收尾。"""
    if len(cues) <= max_n:
        picked = list(cues)
    else:
        step = len(cues) / float(max_n)
        picked = [cues[min(int(i * step), len(cues) - 1)] for i in range(max_n)]
    out, used = [], 0
    for n, zh, en in picked:
        ln = len(zh) + len(en) + 8
        if used + ln > max_chars:
            break
        used += ln
        out.append((n, zh, en))
    return out


def _meta_prompt(mode_flag, src, sample_text, accepted, round_no, tag_count,
                 orig_title=""):
    """片源档案的提示词。orig_title＝原始视频标题（改写新标题的参考基准）。"""
    accepted_text = "\n".join(
        f"- {str(o)[:40]} → {str(n)[:40]}" for _num, o, n, *_ in accepted[:80]
    ) or "（本轮无改动）"
    mode_key = _mode_key_of(mode_flag)
    orig_block = (f"【原始标题（**参考基准**，可改写，不要照抄）】\n{orig_title}\n\n"
                  if orig_title else
                  "【原始标题】\n（未取到——请完全依据下方字幕内容起标题）\n\n")
    return f"""下面是某视频字幕（已机翻 / 已校准）的内容采样，每行三列：
序号<TAB>中文行<TAB>原声参考行。

片源文件：{os.path.basename(src)}
片源模式：{MODE_NAME.get(mode_flag, mode_flag or '中英双语')}（模式键 {mode_key}）
本轮轮次：第 {round_no} 轮

{orig_block}【字幕采样】
{sample_text}

【本轮已采纳的改动】
{accepted_text}

【要做的四件事】
1. title —— **参考上面的【原始标题】改写出一条新的简体中文标题**（不是照抄）：
   保留原始标题里的核心信息（作品名 / 人物 / 主题 / 立场），但改写成更贴合
   **本片实际内容**、更符合 B 站二游区习惯的中文标题；原始标题是外语时译写，
   已是中文时也要润色，**不得原样返回**。
   ⚠ **结构硬要求（据 B 站四游戏最近三版本 16636 条高播放视频实测）**：
     标题**必须含「作品名」**，并尽量带上**当期版本号 / 版本名**或**当期主要角色名**
     ——实测这是播放量最高频的三种结构：
     · 作品名 + 版本号（如「鸣潮 3.6」「终末地 1.4」）
     · 作品名 + 版本名（如「明日方舟 月行水上」「终末地 雪凇幽梦」）
     · 作品名 + 角色名（如「鸣潮 清宵」「终末地 提弗洛斯」）
     版本 / 角色在字幕里确实没出现时才省略。
   ≤30 字；不要书名号；不要“震惊/必看”这类营销词；作品专名用官方写法。
   句式按本片类型选：
   · 观点 / 杂谈向 → 「引号钩子 + 拆解/聊聊/为什么」
     （例：“抽卡游戏只是没有灵魂的复制品？”一位二游玩家的冷静拆解）；
   · 反应 / 直播向 → 「版本名 / 角色名 + 观点钩子」
     （例：鸣潮 3.6 新角色清宵，韩国主播的第一反应）；
   · 攻略 / 教程向 → 「作品名 + 版本名 + 关卡/玩法 + 摆完挂机/简单好抄」
     （例：鸣潮 3.6 潮汐任务全流程，摆完挂机简单好抄）。
   钩子必须来自视频本身的论点，不得夸大。
2. tags —— 正好 {tag_count} 个**简体中文标签**；每个 2~8 字；互不重复；不要带 # 号。
   ⚠ **tag 只能来自【字幕采样】里真实出现的内容**（讨论到的作品 / 版本 / 角色 /
     体裁 / 公司 / 主题），不得凭空联想、不得用没出现的作品凑数。
   ⚠ 选词与排序**严格按以下优先级**——高优先级优先占名额，但**四类都要有**，
     建议配比 **作品名 5 : 版本·角色 2 : 内容/类型 2 : 公司/作者 1**（{tag_count} 个时按此缩放）；
     **输出顺序必须按优先级从高到低排列**：先作品名、再版本/角色、再内容/类型、最后公司/作者。
   ① 游戏专有名词（最高，占多数名额）——视频里**实际讨论到**的游戏 / IP，用官方名或社区通用简称，
      如 原神 / 鸣潮 / 崩坏星穹铁道 / 绝区零 / 明日方舟 / 战双帕弥什 / 终末地 /
      无限大 / 源初之结 / 二重螺旋 / 幻塔 / 崩坏3 / 旷野之息 / 艾尔登法环；
      只取片中真正出现的作品，按讨论权重排序，**严禁用没出现的作品凑数**。
   ①b 当期版本名 / 当期角色名（次高，**务必给足 2 个名额**）——
      据 B 站四游戏最近三版本 16636 条高播放视频实测：「版本名 + 当期新角色」类标签的
      富集度（Lift）普遍在 4~9 之间（鸣潮 3.7 部分超 15、战双「远信回响」达 48），
      是**当期流量核心**，价值远高于泛体裁词。
      版本名举例：蜃云灯影 / 镜锁妄世 / 月行水上 / 雪凇幽梦 / 寻遗散记 / 远信回响 / 歧海循光；
      角色名举例：清宵 / 心月狐 / 菲比 / 景燃 / 秧秧 / 提弗洛斯 / 李织烟 / 诀 / 结城理 / 阿德莱德。
      同样**只取字幕里真正出现的**，角色名一律用官方简体中文写法。
   ② 视频内容 / 类型（再次之）——B 站二游区**实测高频**体裁 / 主题词（按覆盖率排序）：
      二次元 / 游戏杂谈 / 搞笑 / 剧情 / 教程攻略 / 二游 / 动作游戏 / 手机游戏 /
      抽卡 / 氪金 / 游戏设计 / 游戏推荐 / 游戏鉴赏家 / 游戏测评 / 游戏吐槽 / 手游情报。
   ③ 作品相关的公司 / 作者（最低，1 个即可，只在①没占满时补位）——
      如 米哈游 / 库洛游戏 / 鹰角网络 / 腾讯 / 网易。
   ⚠ 严禁编造词：每个 tag 必须是 B 站投稿时真实可打的词。
     不要造“抄袭争议”“借鉴与致敬”这类书面短语（B 站真实 tag 是“抄袭”“游戏设计”）；
     不要加与视频无关的角色名/作品名凑数（幻觉词一律禁止）。
3. official_terms —— 从采样里挑出**疑似非官方译名 / 机翻误译**的专有名词，
   给出该作品**公认的官方简体中文**写法。
   ⚠ 严禁编造：有把握的 confidence 填 "high"；拿不准的填 "low"，
   并在 note 里说明为什么拿不准——宁可少列，也不要虚构官方译名。
4. script_suggestions —— 其中值得沉淀进校准脚本术语表的条目，给出
   wrong（错形）/ right（官方名）/ mode（片源模式键）/ evidence（依据，如 cue 序号）。
   mode 拿不准就填 "{mode_key}"。

【输出格式：严格 JSON，直接以 {{ 开头】
{{"title": "…", "tags": ["…"], "official_terms": [{{"term": "…", "official": "…", "confidence": "high", "note": "…"}}], "script_suggestions": [{{"wrong": "…", "right": "…", "mode": "bi", "evidence": "…"}}]}}
"""


def _parse_meta_json(raw: str) -> dict:
    """从模型回复里抠出片源档案对象（容忍代码围栏与前后废话）。"""
    if not raw:
        return {}
    s = raw.strip()
    if "```" in s:
        for seg in s.split("```"):
            seg = seg.strip()
            if seg.startswith("json"):
                seg = seg[4:].strip()
            if seg.startswith("{"):
                s = seg
                break
    a, b = s.find("{"), s.rfind("}")
    if a < 0 or b <= a:
        return {}
    for cand in (s[a:b + 1], s[a:b + 1].replace("'", '"')):
        try:
            v = json.loads(cand)
        except ValueError:
            continue
        if isinstance(v, dict):
            return v
    return {}


# ---- tag 三级优先级（用户 2026-09-21 指定）----
# ① 游戏专有名词（作品，主体）＞ ② 视频内容/类型 ＞ ③ 公司/作者。
# 后处理 _build_tags 用这三张表做：分层重排 + 佐证过滤（防幻觉作品名）+ 补足。
#: ① 作品专名 → 佐证别名（字幕里出现任一即算「有据」；表序≈重要度，核心二游在前）
_TAG_WORK_ALIASES = {
    "原神": ["原神", "genshin"],
    "鸣潮": ["鸣潮", "wuthering waves", "wuthering", "wuwa"],
    "崩坏星穹铁道": ["崩坏星穹铁道", "星穹铁道", "崩铁", "star rail", "honkai star rail"],
    "绝区零": ["绝区零", "zenless zone zero", "zenless", "zzz"],
    "明日方舟": ["明日方舟", "arknights", "ark nights"],
    "战双帕弥什": ["战双帕弥什", "punishing gray raven", "punishing", "gray raven", "pgr"],
    "终末地": ["终末地", "明日方舟终末地", "endfield"],
    "边狱巴士": ["边狱巴士", "边狱公司", "limbus company", "limbus", "边狱"],
    "无限大": ["无限大", "ananta", "project mugen", "mugen"],
    "源初之结": ["源初之结", "noticefall", "nodusfall"],
    "二重螺旋": ["二重螺旋", "duet night abyss", "duet night"],
    "幻塔": ["幻塔", "tower of fantasy"],
    "崩坏3": ["崩坏3", "崩坏三", "honkai impact"],
    "碧蓝航线": ["碧蓝航线", "azur lane"],
    "重返未来1999": ["重返未来1999", "重返未来", "reverse 1999"],
    "尘白禁区": ["尘白禁区", "snowbreak"],
    "异环": ["异环", "neverness to everness"],
    "蓝色星原": ["蓝色星原"],
    "旷野之息": ["旷野之息", "塞尔达", "breath of the wild", "zelda", "botw"],
    "艾尔登法环": ["艾尔登法环", "elden ring"],
    "怪物猎人": ["怪物猎人", "monster hunter"],
    "碧蓝幻想": ["碧蓝幻想", "granblue fantasy", "granblue"],
    "彩虹六号": ["彩虹六号", "彩虹六号：围攻", "rainbow six siege", "rainbow six"],
    "寂静岭": ["寂静岭", "silent hill"],
    "装甲核心": ["装甲核心", "armored core"],
    "我的世界": ["我的世界", "minecraft"],
    "王者荣耀": ["王者荣耀", "honor of kings"],
    "Warframe": ["warframe", "星际战甲"],
    "电锯人": ["电锯人", "chainsaw man"],
    "无职转生": ["无职转生", "mushoku tensei"],
    "葬送的芙莉莲": ["芙莉莲", "葬送的芙莉莲", "frieren"],
    "黑色四叶草": ["黑色四叶草", "黑色五叶草", "black clover"],
}
#: 上表里**不是游戏**的动漫/影视 IP。
#: 用户规则是「优先以**游戏**专有名词为依据」，所以补足名额时跳过这些；
#: 但若模型主动给出（说明它判断与本片论点相关，如"抄动漫 IP"的例证），仍保留。
_TAG_NON_GAME_IP = {"电锯人", "无职转生", "葬送的芙莉莲", "黑色四叶草"}
#: B 站 tag 更认官方中文名的作品：标准名 → 佐证时也算别名
_TAG_OFFICIAL_RENAME = {"Warframe": "星际战甲"}
#: ③ 公司/作者 → 佐证别名
_TAG_COMPANY_ALIASES = {
    "米哈游": ["米哈游", "mihoyo", "hoyo", "hoyoverse"],
    "库洛游戏": ["库洛游戏", "库洛", "kuro games", "kuro"],
    "鹰角网络": ["鹰角网络", "鹰角", "hypergryph"],
    "腾讯": ["腾讯", "tencent"],
    "网易": ["网易", "netease"],
    "Everything Fantasy": ["everything fantasy", "everythingfantasy", "cory"],
    "Project Moon": ["project moon", "projectmoon", "月亮计划", "月计"],
    "Studio EIM": ["studio eim", "eim"],
}
#: ② B 站二游区高频体裁/主题词（v1.17.1：按 16636 条实测标签覆盖率重排；用于补足，无需佐证）
_TAG_GENRE_ORDER = [
    # 2026-10-26：音乐 reaction/OST 分析片常用体裁前置
    "游戏音乐", "音乐分析", "Reaction",
    "二次元", "游戏杂谈", "搞笑", "剧情", "教程攻略", "二游", "动作游戏",
    "手机游戏", "抽卡", "氪金", "游戏设计", "游戏推荐", "游戏鉴赏家",
    "游戏测评", "游戏吐槽", "手游情报", "抄袭",
]
#: ② 可接受的体裁/内容类型词全集（命中即 tier2，免佐证——这类词不指向具体作品）
_TAG_GENRE_OK = set(_TAG_GENRE_ORDER) | {
    "作曲家",
    "杂谈", "锐评", "吐槽", "盘点", "考据", "游戏实况", "游戏解说",
    "实况解说", "单机游戏", "网络游戏", "手游", "游戏", "RPG",
    "开放世界", "卡牌游戏", "塔防", "策略游戏", "独立游戏",
    "游戏开发", "游戏制作", "游戏策划", "游戏资讯", "游戏试玩", "整点电子榨菜",
    # v1.17.1 新增：实测高频，但属「有则留、无则不硬塞」——不进补足序
    "可爱", "必剪创作", "二创", "整活", "切片", "攻略", "教程",
    "实机", "前瞻", "联动", "游戏攻略",
}
#: 体裁词归一化：模型常写成书面短语，B 站真实 tag 更短
_TAG_GENRE_ALIAS = {
    "抽卡游戏": "抽卡", "扭蛋游戏": "抽卡", "gacha": "抽卡", "Gacha": "抽卡",
    "抄袭争议": "抄袭", "游戏抄袭": "抄袭", "借鉴与致敬": "抄袭",
    "二次元游戏": "二次元", "二游杂谈": "游戏杂谈", "手游杂谈": "游戏杂谈",
    "游戏评价": "游戏测评", "游戏评测": "游戏测评", "游戏吐槽向": "游戏吐槽",
    "游戏鉴赏": "游戏鉴赏家", "氪金抽卡": "氪金",
}
_ZH_RE = re.compile(r"[\u4e00-\u9fff]")


def _tag_norm(t):
    """规范化单个 tag：去 # / 书名号 / 引号 / 首尾空白，再做体裁词归一化。

    ⚠ `#` 与括号都要**双向** strip：模型常写成 `#原神#`、`《鸣潮》`，
      只 lstrip 会留下 `原神#` 这类残形，佐证时查不到 → 被误判幻觉剔除。
    """
    n = str(t).strip().strip("#").strip()
    n = n.strip("《》「」【】\"'“”").strip("#").strip()
    return _TAG_GENRE_ALIAS.get(n, n)


def _tag_attested(tag, hay_zh, hay_en):
    """作品名/公司名是否在字幕里有据（自身或任一别名出现即算）。"""
    for a in [tag] + list(_TAG_WORK_ALIASES.get(tag, [])
                          ) + list(_TAG_COMPANY_ALIASES.get(tag, [])):
        if not a:
            continue
        if _ZH_RE.search(a):
            if a in hay_zh:
                return True
        elif a.lower() in hay_en:
            return True
    return False


def _tag_tier(tag, hay_zh="", hay_en=""):
    """① 作品/游戏专名=1 ／ ② 内容·类型=2 ／ ③ 公司·作者=3 ／
    1.5=字幕有据但**未登记**的词（角色名等）／ 0=无据未知词（剔除）。

    ⚠ 未登记词（不在作品表里的角色名，如 吉尔伽美什 / 万敌 / 简·杜）单列 tier 1.5：
      用户规则是「优先**游戏专名（作品名）**」，角色名不是作品专名，**不得与登记作品
      争占作品层名额**，只能在名额富余时补位（排在作品之后、内容类型之前）。
      字幕里查无此词 → 0（判幻觉剔除）。
    """
    if tag in _TAG_WORK_ALIASES or tag in _TAG_OFFICIAL_RENAME.values():
        return 1                       # 含改名后的官方中文名（如 星际战甲 ← Warframe）
    if tag in _TAG_COMPANY_ALIASES:
        return 3
    if tag in _TAG_GENRE_OK:
        return 2
    if hay_zh or hay_en:
        return 1.5 if _tag_attested(tag, hay_zh, hay_en) else 0
    return 2


def _tag_work_rank(hay_zh, hay_en):
    """字幕里**有据的作品**，按真实讨论频次降序返回 [(作品名, 命中数), …]。

    「以游戏专有名词为 tag 首要依据」的落点：补足名额时不靠主观表序，
    而是让片里被讨论得最多的作品优先入选。
    """
    scored = []
    for std, alias in _TAG_WORK_ALIASES.items():
        n = 0
        for a in alias:
            if not a:
                continue
            if _ZH_RE.search(a):
                n += hay_zh.count(a)
            else:
                n += hay_en.count(a.lower())
        if n:
            scored.append((std, n))
    scored.sort(key=lambda x: (-x[1], x[0]))
    return scored


def _tag_quota(count):
    """四层配额：① 作品 5 : ①b 版本·角色 2 : ② 内容/类型 2 : ③ 公司/作者 1（随 count 缩放，各层至少 1）。

    ⚠ 配额存在的意义：若只按「高优先级先占满名额」，作品层会把 count 吃光，
      内容类型/公司一个都进不来——违背用户「各层都要有」的要求。

    v1.17.1（基于 B 站 16636 条高播放视频实测）：新增 **版本·角色层保底名额**。
    实测「当期版本名 + 当期新角色」类标签富集度（Lift）普遍 4~9（战双「远信回响」
    达 48），是当期流量核心；而角色名原先只在「名额富余时补位」——单作品片源
    一旦作品层被补满，角色名就永远进不来。故为其固定保留名额。
    """
    n_work = max(1, round(count * 0.5))
    n_ver = max(1, round(count * 0.2))
    n_comp = max(1, round(count * 0.1))
    n_genre = max(1, count - n_work - n_ver - n_comp)
    return n_work, n_ver, n_genre, n_comp


def _genre_fill_order(hay_zh, hay_en):
    """体裁词补足顺序（v1.16.1）：**字幕里真有据的排前面**，通用体裁词垫后。

    用户 2026-09-28 要求「tag 来源为字幕内容」——补足时不能再无脑按固定表序填
    （会把"抽卡/氪金"塞进一个根本没聊抽卡的 PV reaction 片）。有据的优先，
    仍不够时才用通用体裁词凑满 count（否则数量保证不了）。
    """
    att = [g for g in _TAG_GENRE_ORDER if _tag_attested(g, hay_zh, hay_en)]
    return att + [g for g in _TAG_GENRE_ORDER if g not in att]


def _build_tags(model_tags, hay_zh, hay_en, count, log=None):
    """按分层优先级重排模型给的 tag，并做佐证过滤 + 配额封顶 + 补足到 count。

    优先级（用户 2026-09-21/22 指定）：① 游戏专有名词 ＞ ② 内容/类型 ＞ ③ 公司/作者；
    v1.17.1 在 ① 与 ② 之间插入 **①b 版本·角色层**（数据依据见 `_tag_quota`）。
    - 配额约 5:2:2:1（见 `_tag_quota`）：**各层都要有**，作品层不占满全部名额。
    - ①③ 必须在字幕里有据（自身或别名），否则判幻觉/无关 → 剔除并记日志。
    - 未登记但有据的词（**版本名 / 角色名**等）= tier 1.5，排在**登记作品之后**、
      体裁之前，并**保底 `n_ver` 个名额**（不再只在富余时补位）。
    - ② 已知体裁词免佐证；`_TAG_GENRE_ALIAS` 把书面短语归一（抄袭争议→抄袭）。
    - 排序：tier1 → tier1.5 → tier2 → tier3，层内保持模型原序（尊重其语义权重判断）。
    - 补足 ① 时按**片中讨论频次**降序，并跳过非游戏 IP（动漫/影视）、
      把 Warframe 这类换成 B 站更认的官方中文名（星际战甲）。
    """
    seen, t1, t15, t2, t3, dropped = set(), [], [], [], [], []
    for raw in (model_tags or []):
        n = _tag_norm(raw)
        if not n or n in seen:
            continue
        seen.add(n)
        tier = _tag_tier(n, hay_zh, hay_en)
        if tier == 0:
            dropped.append(n)
            continue
        if tier in (1, 3) and not _tag_attested(n, hay_zh, hay_en):
            dropped.append(n)
            seen.discard(n)          # 允许后续按表序补足时重新纳入（若有据）
            continue
        if tier == 1:
            t1.append(n)
        elif tier == 3:
            t3.append(n)
        elif tier == 2:
            t2.append(n)
        else:                        # tier 1.5：未登记但有据（角色名等）
            t15.append(n)

    n_work, n_ver, n_genre, n_comp = _tag_quota(count)
    # 补足 ①：字幕有据、模型未给的作品，按**片中讨论频次**降序
    if len(t1) < n_work:
        for std, _n in _tag_work_rank(hay_zh, hay_en):
            if std in _TAG_NON_GAME_IP:      # 动漫/影视 IP 不作「游戏专名」补位
                continue
            std = _TAG_OFFICIAL_RENAME.get(std, std)
            if std in seen:
                continue
            t1.append(std); seen.add(std)
            if len(t1) >= n_work:
                break
    t1 = t1[:n_work]                          # 作品层封顶，给其他层留名额
    # 补足 ②：体裁词——**字幕有据的优先**（tag 来源为字幕内容），不够再通用体裁词
    t2_all = list(t2)                         # 模型给的体裁词全量（含将被配额截掉的）
    if len(t2) < n_genre:
        for g in _genre_fill_order(hay_zh, hay_en):
            if g in seen:
                continue
            t2.append(g); seen.add(g)
            if len(t2) >= n_genre:
                break
    t2 = t2[:n_genre]
    # 补足 ③：有据公司
    if len(t3) < n_comp:
        for std in _TAG_COMPANY_ALIASES:
            if std in seen:
                continue
            if _tag_attested(std, hay_zh, hay_en):
                t3.append(std); seen.add(std)
                if len(t3) >= n_comp:
                    break
    t3 = t3[:n_comp]
    # tier 1.5（版本名 / 角色名）：**保底 n_ver 个名额**（v1.17.1）。
    #   实测这类标签 Lift 最高（版本名 + 当期新角色 = 当期流量核心），
    #   不能再「只在富余时补位」——单作品片源的作品层常被补满，角色名会被挤光。
    #   作品/体裁/公司层没占满时，仍可吃富余名额。排在作品之后、体裁之前。
    t15 = t15[:max(n_ver, count - len(t1) - len(t2) - len(t3))]
    # 兜底：片源太干净 / 上层封顶把体裁词挤掉时，用体裁词补齐到 count。
    #   候选顺序 = ① 字幕有据的体裁词 → ② 模型给过但被配额截掉的体裁词 → ③ 通用体裁词。
    #   ⚠ 补进来的词必须**插在 t3 之前**，否则会破坏「①→①b→②→③」的分层顺序
    #     （v1.17.1 实测：②层配额收紧到 2 后，兜底词被 append 到末尾，输出变成
    #      …/米哈游/二次元/搞笑，公司层夹在体裁词中间）。
    #   ⚠ 判重必须用最终列表而**不是** `seen`：`t2 = t2[:n_genre]` 截断掉的体裁词
    #     仍留在 seen 里，用 seen 判重会让它们永远补不回来，最终**少于 count 个**
    #     （2026-09-28 实测：模型给了一堆体裁词，报告里只出 8 个 tag）。
    extra = []
    if len(t1) + len(t15) + len(t2) + len(t3) < count:
        att = [g for g in _TAG_GENRE_ORDER if _tag_attested(g, hay_zh, hay_en)]
        cands = (att + [g for g in t2_all if g not in att]
                 + [g for g in _TAG_GENRE_ORDER if g not in att and g not in t2_all])
        for g in cands:
            if g in t1 or g in t15 or g in t2 or g in t3 or g in extra:
                continue
            extra.append(g)
            if len(t1) + len(t15) + len(t2) + len(t3) + len(extra) >= count:
                break
    order = t1 + t15 + t2 + extra + t3
    if dropped and log is not None:
        _log_do(log, "  ⚠ tag 佐证过滤剔除（字幕无据/疑似幻觉）："
                     + " / ".join(dropped), "err")
    return order[:count]


def _verify_official_terms_web(terms, web, log, max_queries=8):
    """对低把握官方核对条目做联网佐证（2026-11-24 W1-③）。

    旧 build_meta 是裸 chat，official_terms 的「把握」全凭模型自评，新名一律 low
    → _adopt_official_terms 只认 high 全部跳过（识别与执行断链）。这里给低把握条目
    一次联网查证：A 级来源（official/wiki）的标题/摘要 literally 含该官方名 → 升 high
    并附 source/note，使其可被采纳。仅处理「干净中文官方名」（2-12 字、纯汉字/间隔号），
    含括注/英文/超长的含混字段跳过；预算 max_queries 条，失败维持原把握，绝不阻断。
    """
    if not web or not callable(web.get("search_structured")):
        return terms
    queried = 0
    for it in terms:
        if queried >= max_queries:
            break
        if not isinstance(it, dict):
            continue
        if str(it.get("confidence") or "").strip().lower() in ("高", "high"):
            continue
        official = str(it.get("official") or "").strip()
        term = str(it.get("term") or "").strip()
        if not (2 <= len(official) <= 12
                and re.fullmatch(r"[一-鿿·]+", official)):
            continue
        if not term or term == official:
            continue
        queried += 1
        try:
            hits = web["search_structured"](f"{official} 官方中文名称")
        except Exception:                            # noqa: BLE001
            continue
        attested = None
        for h in hits or []:
            if str(h.get("tier") or "") not in VERIFIED_TIERS:
                continue
            blob = f"{h.get('title', '')} {h.get('snippet', '')}"
            if official in blob:
                attested = h
                break
        if attested:
            it["confidence"] = "high"
            it["verified"] = True
            it["source"] = str(attested.get("url") or "")
            it["note"] = (str(it.get("note") or "")
                          + f"（联网佐证：{attested.get('tier')} {attested.get('url', '')}）").strip()
            _log_do(log, f"  ✓ 官方核对联网佐证：{term} → {official}"
                         f"（{attested.get('tier')}）", "ok")
    return terms


def build_meta(chat, mode_flag, src, cues, accepted, log, round_no=1,
               max_tokens=65536, think=None, context_tokens=1000000,
               orig_title="", web=None) -> dict:
    """第 9 步：产出片源档案（中文标题 / 10 个 tag / 官方中文核对 / 脚本沉淀建议）。

    orig_title（v1.16.1）：原始视频标题——新标题的**参考基准**（提示词里要求
    「参考它改写、不要照抄」）；取不到时传 ""，模型完全依据字幕内容起标题。

    web（2026-11-24 W1-③）：calib_web_agent.make_tools() 产物。传入后对低把握
    官方核对条目做联网佐证（_verify_official_terms_web），A 级来源命中升 high 可采纳。
    None=纯自评（旧行为）。

    这是**附加产出**：任何失败都只记日志、不阻断校准（不能让整轮白跑）。
    """
    empty = {"title": "", "tags": [], "official_terms": [],
             "script_suggestions": [], "orig_title": str(orig_title or "")}
    _log_do(log, "[9/9] 片源档案：中文标题 / tag / 官方中文核对 / 脚本沉淀建议…")
    if orig_title:
        _log_do(log, f"  · 原始标题（供改写参考）：{orig_title}")
    try:
        sample = _sample_cues(cues, *meta_sample_budget(context_tokens))
        sample_text = "\n".join(f"{n}\t{zh}\t{en}" for n, zh, en in sample)
        prompt = _meta_prompt(mode_flag, src, sample_text, accepted, round_no,
                              META_TAG_COUNT, orig_title=orig_title)
        # 输出额度自适应（v1.15.4）：推理模型会先吐**思考链**，额度被吃光时
        # 正文为空（finish_reason=length）；而部分端点又不接受过大的
        # max_tokens（直接报参数错）。故按失败类型自适应调整：
        # 额度耗尽 → 翻倍；参数超限 → 减半；直到拿到合法 JSON。
        cur = int(max_tokens or 0) or 65536
        tried, obj, last = set(), {}, ""
        for _ in range(6):
            if cur in tried or cur < 256:
                break
            tried.add(cur)
            try:
                try:
                    raw = chat(prompt, META_SYSTEM, max_tokens=cur,
                               on_reasoning=think)
                except TypeError:             # chat 回调不支持 on_reasoning
                    raw = chat(prompt, META_SYSTEM, max_tokens=cur)
            except Exception as _e:            # noqa: BLE001
                last = str(_e)[:180]
                _log_do(log, f"  ⚠ 片源档案调用失败（max_tokens={cur}）：{last}",
                        "err")
                _kind = _budget_error_kind(last)
                if _kind == "exhausted":
                    cur = min(cur * 2, MAX_OUT_TOKENS)
                    _log_do(log, f"  ↻ 额度被思考链吃光，以 max_tokens={cur} 重试…")
                    continue
                if _kind == "too_big":
                    cur //= 2
                    _log_do(log, f"  ↻ 端点不接受该额度，以 max_tokens={cur} 重试…")
                    continue
                break                          # 与额度无关，重试无意义
            obj = _parse_meta_json(raw)
            if obj:
                last = ""
                break
            last = "模型未返回合法 JSON（多为输出被截断）"
            _nxt = min(cur * 2, MAX_OUT_TOKENS)
            _log_do(log, f"  ↠ max_tokens={cur} 下未取得合法 JSON，"
                         f"加大到 {_nxt} 重试…")
            cur = _nxt
        if not obj:
            _log_do(log, f"  ⚠ 片源档案未生成：{last}", "err")
            return dict(empty, _error=last or "未取得有效 JSON")
        # tag 三级优先级后处理（用户 2026-09-21 指定）：
        # ① 游戏专有名词 ＞ ② 内容/类型 ＞ ③ 公司/作者。
        # 用字幕原文做佐证，剔除模型编造的、片里根本没出现的作品名（防幻觉），
        # 再按优先级重排并补足到 META_TAG_COUNT 个。
        hay_zh = " ".join(zh for _n, zh, _e in cues)
        hay_en = " ".join((en or "") for _n, _zh, en in cues).lower()
        if OPT_ENABLED and orig_title:
            # 作品名往往只出现在标题里（正片一次不提）。不并入佐证池的话，
            # 「终末地 / 明日方舟」会被 `_tag_attested` 判成幻觉剔除，
            # 最终 10 个 tag 里一个作品名都不剩（2026-10-19 终末地 Si 片实测）。
            hay_zh = (hay_zh + " " + str(orig_title)).strip()
            hay_en = (hay_en + " " + str(orig_title).lower()).strip()
        tags = _build_tags([str(t) for t in (obj.get("tags") or []) if str(t).strip()],
                           hay_zh, hay_en, META_TAG_COUNT, log)
        meta = {
            "title": str(obj.get("title") or "").strip(),
            "tags": tags,
            "orig_title": str(orig_title or ""),
            "official_terms": [x for x in (obj.get("official_terms") or [])
                               if isinstance(x, dict)][:60],
            "script_suggestions": [x for x in (obj.get("script_suggestions") or [])
                                   if isinstance(x, dict)][:60],
        }
        if web:
            meta["official_terms"] = _verify_official_terms_web(
                meta["official_terms"], web, log)
        if not meta["title"] and meta["orig_title"]:
            # 模型没给标题（偶发）→ 退回原始标题，报告里至少有一行可用标题
            meta["title"] = meta["orig_title"]
            _log_do(log, "  · 模型未返回 title，暂用原始标题占位", "err")
        if meta["title"]:
            _log_do(log, f"  ✓ 中文标题：{meta['title']}", "ok")
        if meta["tags"]:
            _log_do(log, f"  ✓ tag（{len(meta['tags'])} 个）："
                         + " / ".join(meta["tags"]), "ok")
        if meta["official_terms"]:
            _log_do(log, f"  ✓ 官方中文核对：{len(meta['official_terms'])} 条")
        if meta["script_suggestions"]:
            _log_do(log, f"  ✓ 脚本沉淀建议：{len(meta['script_suggestions'])} 条")
        return meta
    except Exception as e:  # noqa: BLE001
        _log_do(log, f"  ⚠ 片源档案生成失败（不影响校准结果）：{e}", "err")
        return dict(empty, _error=str(e)[:180])


def run_learn(python, script, src, out, mode_flag, log, cancel=None,
              kb: str = None) -> dict:
    """把「源 → 本轮产物」投喂给脚本的 learn 子命令，让新错形沉淀进学习库。

    learn 自带频次门槛（count>=2 且无反例才 confirmed 自动生效），所以自动调用
    是安全的：它只"提候选"，不会立刻乱改术语表。这也是「基于改动优化脚本」的
    落点——校准发现的错形不再只躺在报告里，而是进了可复用的知识库。

    :param kb: 学习库路径；None = 脚本默认（cwd 下的 subtitle_learned_kb.json）。
               **自检必须显式传临时库**，否则测试数据会写进真实知识库
               （2026-09-19 踩过：测试用的「卡西亚→卡提希娅」被 confirmed 进真库）。
    """
    mode_key = _mode_key_of(mode_flag)
    _log_do(log, f"[学习] 沉淀本轮新错形（learn --mode {mode_key}）…")
    try:
        args = ["learn", src, out, "--mode", mode_key]
        if kb:
            args += ["--kb", kb]
        rc, text = run_script(python, script, args, log, cancel)
        tail = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
        for ln in tail[-6:]:
            _log_do(log, "  · " + ln)
        return {"ok": rc == 0, "mode": mode_key, "kb": kb or "",
                "output": "\n".join(tail[-8:])}
    except Exception as e:  # noqa: BLE001
        _log_do(log, f"  ⚠ 学习沉淀失败（不影响校准结果）：{e}", "err")
        return {"ok": False, "mode": mode_key, "kb": kb or "", "output": str(e)}


def _write_report(path, src, out, mode_flag, round_no, result, rules) -> None:
    """写 AI 校准报告（markdown）：采纳明细 + 拒绝明细 + 行宽体检 + 人工复核清单。

    长片源（2000+ cue / 双语）报告额外记录分块方式、规则注入规模与断点续跑起点，
    便于事后复盘「这次为什么这么改」以及下一轮 resume。
    """
    widest = result.get("width_widest") or ("", "")
    lines = [f"# AI 校准报告（第 {round_no} 轮）", "",
             f"- 源文件：`{src}`",
             f"- 输出文件：`{out}`",
             f"- 片源模式：{MODE_NAME.get(mode_flag, mode_flag or '中英双语')}",
             f"- 校准风格：{STYLE_NAME.get(result.get('style', 'term'), '术语级（只替换名词）')}",
             f"- 时间：{time.strftime('%Y-%m-%d %H:%M:%S')}"]
    if result.get("suggest_rewrite"):
        lines += ["", "> ⚠ **本片疑为机翻腔**：多条整句重写提议被名词级校验挡回。"
                  "建议改用 `rewrite` 风格（整句重写）重跑一轮。"]
    if result.get("style_auto_rewrite"):
        lines.append("- 风格自动改派：term → rewrite（本轮规则命中 0 条且为双语带参考行片源）")
    if result.get("rules_fallback_all"):
        lines.append("- ⚠ 知识库规则来源：本模式实体不足 10 个，已退化为全量规则"
                     "（可能混入跨模式错形）")
    if result.get("resumed_from"):
        lines.append(f"- 起点：以上轮结果 `{result['resumed_from']}` 为输入（未重跑脚本基线）")
    if result.get("web_enabled") or result.get("tool_calls"):
        lines.append(f"- 联网查证：{'启用' if result.get('web_enabled') else '未启用'}，"
                     f"共 {result.get('tool_calls') or 0} 次工具调用"
                     f"（思考轮次：{result.get('think_rounds') or '关闭（不限）'}）")
    clu = result.get("cluster") or {}
    if clu.get("enabled"):
        lines.append(f"- Agent 集群（多智能体协作）：提议 {clu.get('calibrate', 0)} 个 / "
                     f"评审 {clu.get('review', 0)} 个，协作轮数 {clu.get('rounds', 1)}；"
                     f"评审放行 {clu.get('reviewed', 0)} 处 / 驳回 {clu.get('rejected', 0)} 处"
                     f" / 整改往返 {clu.get('revised', 0)} 次")
    lines += [
        f"- 改动：术语脚本 {result['script_changes']} 处 + AI {result['ai_changes']} 处；"
        f"拒绝 {result['rejected']} 处",
        f"- 分块：{result.get('chunks') or '—'} 块；注入知识库片段 "
        f"{result.get('rules_injected') or 0} 条（其中 {result.get('rules_hot') or 0} 条命中本片）",
        "- 校验：序号 / 时间轴 / 英文行 / 换行 / BOM 全部一致（脚本 verify 通过）",
        f"- 行宽体检：超限 {result.get('width_over') or 0} 处；最宽内容行 "
        f"{widest[0] or '—'} / {MAX_LINE_WIDTH:.0f} 汉字当量"]
    # v1.15.1 / v1.16.1：片源档案——原始标题 → 新中文标题 / 10 个 tag / 学习沉淀。
    # v1.16.1 起这三行**恒定输出**（取不到就写「（未生成）」），
    # 免得用户分不清「没生成」和「生成了但为空」。
    meta = result.get("meta") or {}
    _orig = result.get("orig_title") or meta.get("orig_title") or ""
    lines.append(f"- **原始标题**：{_orig or '（未取到）'}")
    lines.append(f"- **中文标题（新）**：{meta.get('title') or '（未生成）'}")
    _tags = meta.get("tags") or []
    lines.append(f"- **标签（{META_TAG_COUNT} 个）**："
                 + (" / ".join(_tags) if _tags else "（未生成）"))
    learn = result.get("learn") or {}
    if learn.get("mode"):
        lines.append(f"- 学习沉淀：`learn --mode {learn['mode']}` "
                     + ("已投喂（新错形进入候选库，达频次门槛后自动生效）"
                        if learn.get("ok") else "未成功，详见日志"))
    lines += ["", "## 一、AI 采纳明细（仅中文行变化）", "",
              "| 序号 | 原文 | 校准后 | 依据 |", "| --- | --- | --- | --- |"]
    for num, old, new, why, soft in result["accepted"]:
        tag = ("⚠ " if soft else "") + why.replace("|", "/").replace("\n", "⏎")
        lines.append(f"| {num} | {old.replace('|', '/').replace(chr(10), '⏎')} | "
                     f"{new.replace('|', '/').replace(chr(10), '⏎')} | {tag} |")
    lines += ["", "## 二、被拒绝的模型提议", ""]
    if result["rejected_items"]:
        lines += ["| 序号 | 模型提议 | 拒绝原因 |", "| --- | --- | --- |"]
        for num, new, why in result["rejected_items"]:
            lines.append(f"| {num} | {str(new)[:60].replace('|', '/')} | {why} |")
    else:
        lines.append("（无）")
    manual = result.get("manual_check") or []
    lines += ["", "## 三、建议人工复核（机器判不准、值得看一眼）", ""]
    if manual:
        lines += ["| 序号 | 模型提议 | 拒绝原因 |", "| --- | --- | --- |"]
        for num, new, why in manual[:40]:
            lines.append(f"| {num} | {str(new)[:60].replace('|', '/')} | {why} |")
        lines += ["", "> 多为语序/断句层面的改写被规则挡下：若原行确实是机翻腔，"
                      "改用 `rewrite` 风格（整句重写）再跑一轮，或人工确认后逐条覆盖。"]
    else:
        lines.append("（无）")

    # 三b、跨 cue 一致性候选（2026-11-24 P1，报告-only，未自动改产物）
    cross = result.get("cross_cue") or []
    lines += ["", "## 三b、跨 cue 一致性候选（仅提示，未自动改）", ""]
    if cross:
        lines += ["| 类型 | 涉及序号 | 说明 |", "| --- | --- | --- |"]
        _kind_name = {"book_split": "书名号断裂", "boundary_dup": "相邻重复",
                      "same_src_diff": "同源异译"}
        for it in cross[:60]:
            lines.append(f"| {_kind_name.get(it.get('kind'), it.get('kind'))} "
                         f"| {'/'.join(str(n) for n in it.get('nums', []))} "
                         f"| {str(it.get('detail', '')).replace('|', '/')} |")
        lines += ["", "> 逐 cue 校验看不到跨 cue 问题；本表由全片字符串扫描得出，"
                      "供人工裁决或下轮 rewrite 处理，**不自动改动产物**。"]
    else:
        lines.append("（无）")

    # 三c、交付门禁（2026-11-24）：audit 三扫 / 不动点 / 会话回灌——日志里有、报告里也要能复盘
    _ag = result.get("audit_gate")
    _fp = result.get("fixed_point")
    _sc = result.get("session_canonicals") or []
    if _ag is not None or _fp is not None or _sc:
        lines += ["", "## 三c、交付门禁（audit 三扫 / 不动点 / 会话回灌）", ""]
        if _ag is not None:
            _inc = "；⚠ 无参考行锚点，三扫 inconclusive" if not _ag.get("anchors") else ""
            lines.append(f"- audit 三扫：锚点 {_ag.get('anchors', 0)}；高置信残留 {_ag.get('s2_hi', 0)}"
                         f"（机械补校 {result.get('audit_fixes') or 0} 处）；拉丁残留 {_ag.get('s1', 0)}；"
                         f"同族缺口 {_ag.get('s3', 0)}{_inc}")
        if _fp is True:
            lines.append(f"- 不动点：✓ 成立——引擎在机械基线上复跑零改动（SHA256 "
                         f"{(result.get('fixed_point_sha') or '')[:16]}…）")
        elif _fp is False:
            _cv = result.get("fixed_point_converges")
            lines.append(f"- 不动点：{'⚠' if _cv else '✗'} 未成立——引擎在机械基线上仍会改 "
                         f"{result.get('fixed_point_break') or '?'} 处；"
                         + (f"{result.get('fixed_point_passes')} 跑后收敛到稳定态（渐进精修）"
                            if _cv else
                            f"{result.get('fixed_point_passes')} 跑仍不收敛（振荡规则，需排查）"))
        else:
            lines.append("- 不动点：— 跳过（未跑脚本基线，无机械层可验）")
        if _sc:
            _pm = result.get("session_promote") or {}
            lines.append(f"- 会话回灌：{len(_sc)} 条当轮生效（`session_canonicals.jsonl`）；高置信条目"
                         + ("已固化进真源" if _pm.get("state") == "promoted"
                            else "未固化（设 VT_SESSION_PROMOTE=1 开启当轮固化）"))
            lines += ["", "| 错形 | 官方名 | 来源 | 置信 | cue |", "| --- | --- | --- | --- | --- |"]
            for e in _sc[:40]:
                lines.append(f"| {str(e.get('term')).replace('|', '/')} "
                             f"| {str(e.get('official')).replace('|', '/')} "
                             f"| {e.get('source')} | {e.get('confidence')} | {e.get('cue')} |")

    # 四、官方中文核对（v1.15.1）
    terms = meta.get("official_terms") or []
    lines += ["", "## 四、官方中文核对", ""]
    if terms:
        lines += ["| 字幕里的写法 | 建议官方中文 | 把握 | 说明 |",
                  "| --- | --- | --- | --- |"]
        for t in terms:
            conf = {"high": "高", "mid": "中", "low": "低 ⚠"}.get(
                str(t.get("confidence") or "").lower(),
                str(t.get("confidence") or "—"))
            lines.append(
                f"| {str(t.get('term') or '').replace('|', '/')} "
                f"| {str(t.get('official') or '').replace('|', '/')} "
                f"| {conf} | {str(t.get('note') or '').replace('|', '/')} |")
        lines += ["", "> ⚠ 本表由模型基于自身知识给出，**不是实时联网检索**："
                      "「把握」为低的行请人工核对官方来源后再采纳。"]
    else:
        # v1.15.4：区分「真的没有」与「本轮没生成」——后者把原因写出来，
        # 免得用户看到一片「无」却不知道是失败（实测踩过：推理模型思考链
        # 耗尽 max_tokens，整段落空）。
        _err = str(meta.get("_error") or "")
        lines.append("（**本轮未生成片源档案**：%s）" % _err if _err
                     else "（无——未发现疑似非官方译名）")

    # 五、脚本沉淀建议（v1.15.1）
    sugg = meta.get("script_suggestions") or []
    lines += ["", "## 五、脚本沉淀建议（可追加进术语表）", ""]
    if sugg:
        lines += ["| 错形 | 应改为 | 模式 | 依据 |", "| --- | --- | --- | --- |"]
        for s in sugg:
            lines.append(
                f"| {str(s.get('wrong') or '').replace('|', '/')} "
                f"| {str(s.get('right') or '').replace('|', '/')} "
                f"| {str(s.get('mode') or '').replace('|', '/')} "
                f"| {str(s.get('evidence') or '').replace('|', '/')} |")
        lines += ["", "> 本轮已自动把「源 → 产物」投喂给 `learn` 沉淀候选；"
                      "达频次门槛（≥2 且无反例）后自动生效。"
                      "上表是模型建议，采纳前请核对官方来源。"]
    else:
        _err = str(meta.get("_error") or "")
        lines.append("（**本轮未生成片源档案**：%s）" % _err if _err else "（无）")

    lines += ["", "## 六、备注", "",
              "- 标 ⚠ 的条目是知识库尚未收录的疑似新错形，建议用 "
              "`learn` 子命令沉淀进学习库后再次校准。",
              "- 行宽超限的条目（若有）只是提示：它意味着这一行在播放器里会偏长，"
              "`strict_width=True` 可让超限直接判失败。",
              "- 长片源第二轮建议带 `resume_from=<本轮输出>`：以上轮为起点继续，"
              "并把本轮采纳明细作为 `prev_changes` 传入以防回退。",
              "- 本报告不改变时间轴与格式：SRT 的序号 / 时间轴 / 英文行 / "
              "空行 / 换行 / BOM 均由校验脚本逐条断言。"]

    # 附加节保持旧「六、备注 / 七、官方核对」编号契约，只追加 Jev 证据。
    decision = result.get("decision") or {}
    lines += ["", "## 附：Jev 结构化影子复核（不改动已校验字幕）", "",
              "- 激活：%s；模式：%s；采纳项：%d；选中：%d；Jev 成功：%d；"
              "本地闸门：%d；超预算：%d"
              % ("是" if decision.get("active") else "否",
                 decision.get("mode") or "off", decision.get("accepted_total", 0),
                 decision.get("selected", 0), decision.get("jev_evaluated",
                                                           decision.get("evaluated", 0)),
                 decision.get("gated", 0), decision.get("truncated", 0))]
    if decision.get("gate_reasons"):
        lines.append("- 本地闸门原因：%s" % "、".join(
            "%s=%d" % (k, v) for k, v in decision["gate_reasons"].items()))
    if not decision.get("active"):
        lines.append("- 未激活原因：%s" % (decision.get("reason") or "not_configured"))
    if decision.get("items"):
        lines += ["", "| 序号 | 结论 | 置信度 | 概率 | 状态 |",
                  "| --- | --- | --- | --- | --- |"]
        import json as _json
        for item in decision["items"]:
            if item.get("status") == "ok":
                lines.append("| %s | %s | %.3f | %s | 已记录 |" % (
                    item.get("num"), item.get("choice"),
                    float(item.get("confidence") or 0.0),
                    _json.dumps(item.get("probabilities") or {},
                                ensure_ascii=False, sort_keys=True).replace("|", "/")))
            elif item.get("status") == "gated":
                lines.append("| %s | %s | — | — | 本地闸门：%s |" % (
                    item.get("num"), item.get("choice"),
                    str(item.get("gate") or "-").replace("|", "/")))
            else:
                lines.append("| %s | — | — | — | 降级：%s |" % (
                    item.get("num"), str(item.get("reason") or "-").replace("|", "/")))
    lines.append("> Jev 不生成替换文本；questionable 仅为复核建议，不会撤销本轮采纳项。")
    lines.append("> 本地证据闸门在 Jev 之前拦截目标冲突/非最小替换；Jev 只复核干净替换。")
    try:
        from features.calibrate.calib_mention_decision import render_mention_section
        lines += [""] + render_mention_section(result.get("mention_decision"))
    except Exception:                                # noqa: BLE001
        pass                                         # 影子小节渲染失败不影响报告主体
    try:
        from features.calibrate.calib_triage_decision import render_triage_section
        lines += [""] + render_triage_section(result.get("triage"))
    except Exception:                                # noqa: BLE001
        pass                                         # 影子小节渲染失败不影响报告主体
    try:
        from features.calibrate.calib_decision import render_r0_section
        lines += [""] + render_r0_section(result.get("decision_review"))
    except Exception:                                # noqa: BLE001
        pass                                         # 影子小节渲染失败不影响报告主体
    _write_text(path, "\n".join(lines) + "\n")
