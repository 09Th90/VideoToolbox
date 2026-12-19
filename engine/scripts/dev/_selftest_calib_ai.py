# -*- coding: utf-8 -*-
# @version 4.26.1
"""AI 校准 Agent 自检（离线，不联网、不调用真实 LLM）。

覆盖：
  1. SRT 解析 / 回填：只换中文行，序号 / 时间轴 / 英文行 / 换行 / BOM 不变；
  2. 知识库展开：对象级实体 → 规则（用真实脚本 kb-export，本地毫秒级）；
  3. 改动校验：合法替换接受；整句改写 / 行数变化 / 无依据改动一律拒绝；
  4. 分块：条数与字符预算双约束；
  5. 端到端：假模型（按知识库规则生成改动 + 注入非法提议）跑完整流水线，
     产物通过脚本 verify 断言；
  6. v1.16.0 单元：_esc/_unesc 转义对称、内置 JSON 抢救、块级规则裁剪、
     重问反馈注入（build_user_prompt）；
  7. v1.16.0 重问带反馈：invalid / truncated 原地重试并附具体整改要求；
  8. v1.16.0 受控并发：多路取回与串行结果等价，产物 verify 通过；
  9. v1.16.0 断点续跑：ckpt 全量列不写空，已完成块不再重问；
  10. tag 分层优先级：① 游戏专名 ＞ ①b 版本/角色 ＞ ② 内容/类型 ＞ ③ 公司/作者
      ——配额 5:2:2:1（v1.17.1 起）、
      幻觉词剔除、书面短语归一、非游戏 IP 不占作品名额、Warframe→星际战甲；
  11. 2026-11-24 五缺陷修复：_candidates 确定性最长匹配（拦短键先行污染）、
      hot==0 双语片自动改派 rewrite（显式 term 只强提示）、INCLUDE_REF_MODES
      补全（wuwa-40* / ak-arcaea 携带参考行）、拒绝整改回路（每块限 1 次）、
      build_rules 退全量显式告警。

用法：tools\\python\\python.exe scripts\\dev\\_selftest_calib_ai.py
"""
import os
import re
import sys
import tempfile

#: 自检不碰知识同步：脚本的校准入口会自动执行 kb-sync（拉取/合并/三道门/应用），
#: 会改写 data/calib_sync* 下的状态文件。测试用不到，一律关掉。
#: VT_NO_SYNC 由脚本自身识别（见 subtitle_calib_merged.py 帮助的 D 节）。
os.environ["VT_NO_SYNC"] = "1"

HERE = os.path.dirname(os.path.abspath(__file__))
#: 脚本位于 <仓库根>/scripts/dev/，校准脚本 subtitle_calib_merged.py 在仓库根
#: ⚠️ HERE 已是 scripts/dev ⇒ 再上两层才是仓库根（勿多剥一层）
_VT_ROOT = os.path.dirname(os.path.dirname(HERE))
if os.path.join(_VT_ROOT, "src") not in sys.path:
    sys.path.insert(0, os.path.join(_VT_ROOT, "src"))

import features.calibrate.calib_ai_agent as ag  # noqa: E402

SCRIPT = os.path.join(_VT_ROOT, ag.SCRIPT_NAME)
PYTHON = sys.executable

#: 自检**绝不**真调 learn：它除了写学习库，还会产生知识同步增量
#: （data/calib_sync*/…），测试数据会一路污染真实知识库。
#: 2026-09-19 踩过：用例里的「卡西亚→卡提希娅」被 confirmed 进真库，
#: 并生成了 calib_sync_remote/inbox 增量。这里整体换成桩。
_orig_run_learn = ag.run_learn


def _stub_run_learn(python, script, src, out, mode_flag, log, cancel=None,
                    kb=None):
    return {"ok": True, "mode": ag.MODE_KEY.get(mode_flag, "bi"),
            "kb": "<stub>", "output": "（自检桩：未真正调用 learn）"}


ag.run_learn = _stub_run_learn

SRT = (
    "1\r\n"
    "00:00:01,000 --> 00:00:02,000\r\n"
    "卡西亚登场\r\n"
    "Carty appears\r\n"
    "\r\n"
    "2\r\n"
    "00:00:03,000 --> 00:00:04,500\r\n"
    "少女与卡西亚\r\n"
    "相遇在鸣潮\r\n"
    "Carty and the girl\r\n"
    "\r\n"
    "3\r\n"
    "00:00:05,000 --> 00:00:06,000\r\n"
    "Only english line\r\n"
)

FAILED = []

#: 整句重写风格用的样例：带 `>>` 与 [标记]（验证标记保护）、被机翻拉长的行
SRT_RW = (
    "1\r\n"
    "00:00:01,000 --> 00:00:02,000\r\n"
    ">> 我要你跪下[音乐]\r\n"
    "I want you on your knees\r\n"
    "\r\n"
    "2\r\n"
    "00:00:03,000 --> 00:00:04,500\r\n"
    "这是一行被机翻得很长的中文用来验证行宽门禁\r\n"
    "this is a long reference line\r\n"
    "\r\n"
    "3\r\n"
    "00:00:05,000 --> 00:00:06,000\r\n"
    "因为这样所以那样\r\n"
    "because of this, therefore that\r\n"
)


#: --endo 用于单语终末地片源；2026-10-23 起按语言只改中文行，
#: 英文参考行必须保留（此前会连 Typhon 一起替换，靠 _protect_ref_lines 补救）。
SRT_ENDO = (
    "1\r\n"
    "00:00:01,000 --> 00:00:02,000\r\n"
    "任何明日方舟恩菲尔德，但我\r\n"
    "out anything Arknights Enfield, but I\r\n"
    "\r\n"
    "2\r\n"
    "00:00:03,000 --> 00:00:04,000\r\n"
    "与新干员 Typhon 一起\r\n"
    "out along with the new operator Typhon\r\n"
)


def check(label, cond, detail=""):
    print(("  [OK] " if cond else "  [FAIL] ") + label + (f"  {detail}" if detail else ""))
    if not cond:
        FAILED.append(label)


def test_parse_rebuild():
    print("\n== 1. 解析 / 回填 ==")
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "a.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(SRT)
        with open(src, "rb") as f:
            bom_src = f.read()
        lines, cues, crlf, bom = ag.parse_srt(src)
        check("cue 数 = 3", len(cues) == 3, f"got {len(cues)}")
        check("多行 cue 的中文行 = 2", len(cues[1].zh_lines) == 2,
              str(cues[1].zh_lines))
        check("单文本行 cue 无中文行", cues[2].zh_lines == [])
        check("CRLF 识别", crlf and not bom)
        out = ag.rebuild_srt(lines, cues, {"1": "卡提希娅登场"}, crlf, bom)
        with open(os.path.join(d, "b.srt"), "w", encoding="utf-8", newline="") as f:
            f.write(out)
        l2, c2, crlf2, _ = ag.parse_srt(os.path.join(d, "b.srt"))
        check("序号/时间轴/英文行不变",
              all(c1.num == c2_.num and c1.time_line == c2_.time_line
                  and c1.ref_line == c2_.ref_line for c1, c2_ in zip(cues, c2)))
        check("中文行已替换", c2[0].zh_lines == ["卡提希娅登场"])
        check("未指定条目的多行中文原样保留",
              c2[1].zh_lines == ["少女与卡西亚", "相遇在鸣潮"])
        check("BOM 状态保持（无 BOM → 无 BOM）",
              not open(os.path.join(d, "b.srt"), "rb").read().startswith(b"\xef\xbb\xbf"))
        check("CRLF 保持", b"\r\n" in open(os.path.join(d, "b.srt"), "rb").read())
        # v1.16.5 修复：原断言只判 bom_src 非空（恒真），未做长度对照。
        # 改为验证输出与源文件结构一致（行数不增删）。
        _out_bytes = open(os.path.join(d, "b.srt"), "rb").read()
        check("输出与源文件行数一致（结构未增删）",
              _out_bytes.count(b"\n") == bom_src.count(b"\n"),
              f"{_out_bytes.count(b'\\n')} vs {bom_src.count(b'\\n')}")

        # 2026-10-23：英文在上、中文在下的双语片源（translate 的默认版式）
        en_src = os.path.join(d, "en_first.srt")
        with open(en_src, "w", encoding="utf-8", newline="") as f:
            f.write(
                "1\r\n00:00:01,000 --> 00:00:02,000\r\n"
                "Carty appears\r\n卡西亚登场\r\n\r\n"
                "2\r\n00:00:03,000 --> 00:00:04,500\r\n"
                "Carty and the girl\r\n少女与卡西亚\r\n"
            )
        el, ec, ecrlf, ebom = ag.parse_srt(en_src)
        check("英文在上：中文行识别", ec[0].zh_lines == ["卡西亚登场"], str(ec[0].zh_lines))
        check("英文在上：参考行识别", ec[0].ref_line == "Carty appears", repr(ec[0].ref_line))
        eout = os.path.join(d, "en_first.out.srt")
        with open(eout, "w", encoding="utf-8", newline="") as f:
            f.write(ag.rebuild_srt(el, ec, {"1": "卡提希娅登场"}, ecrlf, ebom))
        _el, eoc, _, _ = ag.parse_srt(eout)
        check("英文在上：回填只改中文行、英文参考行原样",
              eoc[0].zh_lines == ["卡提希娅登场"] and eoc[0].ref_line == "Carty appears",
              f"{eoc[0].zh_lines!r} / {eoc[0].ref_line!r}")


def test_rules_and_validate():
    print("\n== 2/3. 知识库规则与改动校验 ==")
    with tempfile.TemporaryDirectory() as d:
        kb = os.path.join(d, "kb.json")
        rc, _out = ag.run_script(PYTHON, SCRIPT, ["kb-export", "--json",
                                                 "--out", kb], print)
        check("kb-export 成功", rc == 0 and os.path.isfile(kb))
        ents = ag.json.loads(ag._read_text(kb))
        rules, excludes, canonicals, _st = ag.build_rules(ents, "bi")
        check("规则数 > 200", len(rules) > 200, f"got {len(rules)}")
        check("官方名集合非空", len(canonicals) > 50, f"got {len(canonicals)}")
        # 合法：错形 → 官方名
        ok, why, soft = ag.validate_change("卡西亚登场", "卡提希娅登场",
                                           rules, excludes, canonicals)
        check("合法名词替换被接受", ok and not soft, why)
        # 非法：整句改写
        ok, why, _ = ag.validate_change("少女与卡西亚相遇在鸣潮",
                                        "两位主角在鸣潮相遇并成为了伙伴",
                                        rules, excludes, canonicals)
        check("整句改写被拒绝", not ok, why)
        # 非法：行数变化
        ok, why, _ = ag.validate_change("少女与卡西亚\n相遇在鸣潮",
                                        "少女与卡提希娅相遇在鸣潮",
                                        rules, excludes, canonicals)
        check("行数变化被拒绝", not ok, why)
        # 非法：无依据
        ok, why, _ = ag.validate_change("今天天气不错", "今天天气非常好",
                                        rules, excludes, canonicals)
        check("无依据改动被拒绝", not ok, why)
        # 非法：空
        ok, why, _ = ag.validate_change("今天天气不错", "",
                                        rules, excludes, canonicals)
        check("空文本被拒绝", not ok, why)


def test_verified_evidence_gate():
    """2026-11-24：A 级来源证据入采纳闸门（查证到的官方名不该被 0 采纳挡回）。

    缺陷场景：模型联网查到官方名，但知识库尚未沉淀该名 ⇒ validate_change
    以「无知识库依据且未落在官方名上」拒绝。修复后：official/wiki 来源里
    literally 出现的名字，与 canonicals 同一放行口（跨度等硬约束不变）。
    """
    print("\n== 2b. 查证证据入采纳闸门 ==")
    ev_official = ("永明的烬焰｜鸣潮WIKI\n"
                   "「永明的烬焰」是该角色的官方技能名，效果为……")
    rules, excludes = [], []

    ok, why, soft = ag.validate_change(
        "永明官员的余烬", "永明的烬焰", rules, excludes, set(),
        verified_evidence=ev_official)
    check("证据佐证的官方名被接受（canonicals 为空）", ok and soft, why)
    check("依据写明官方来源佐证", "官方来源佐证" in why, why)

    ok2, why2, _ = ag.validate_change(
        "永明官员的余烬", "永明的烬焰", rules, excludes, set())
    check("无证据时同一条改动仍被拒（默认空串 → 旧逻辑等价）", not ok2, why2)

    ok3, why3, _ = ag.validate_change(
        "永明官员的余烬", "永明的烈焰", rules, excludes, set(),
        verified_evidence=ev_official)
    check("证据里没有的名字仍被拒绝", not ok3, why3)

    # 2026-11-24 收尾硬化 B：覆盖率守卫——半佐证前缀不得放行未佐证全名
    ev_prefix = "永明的护心｜鸣潮WIKI\n「永明的护心」是另一技能的官方名，效果为……"
    ok_h, why_h, _ = ag.validate_change(
        "余烬燃起", "永明的烈焰燃起", rules, excludes, set(),
        verified_evidence=ev_prefix)
    check("半佐证拒：只佐证到公共前缀「永明的」、未佐证「烈焰」",
          not ok_h and ag._verified_hit("余烬燃起", "永明的烈焰燃起", ev_prefix) == "",
          why_h)
    ok_f, why_f, soft_f = ag.validate_change(
        "余烬燃起", "永明的护心燃起", rules, excludes, set(),
        verified_evidence=ev_prefix)
    check("完整佐证放行：新名整体见于证据",
          ok_f and soft_f
          and ag._verified_hit("余烬燃起", "永明的护心燃起", ev_prefix) == "永明的护心",
          why_f)
    two = "卡提希娅、洛瑟菈均为官方角色名｜库街区WIKI"
    check("一行两个官方名各自被佐证（并集覆盖）放行",
          ag._verified_hit("卡提西亚和洛瑟拉", "卡提希娅和洛瑟菈", two) == "卡提希娅",
          ag._verified_hit("卡提西亚和洛瑟拉", "卡提希娅和洛瑟菈", two))
    check("名字全佐证 + 1 个标点（2/3）仍放行",
          ag._verified_hit("卡提西亚很强", "卡提希娅很强！", "卡提希娅") == "卡提希娅")
    check("覆盖率阈值常量=0.6（严格大于）", ag._VERIFIED_COVER_MIN == 0.6)

    # 会话级收集：只收 official/wiki，community 不入证据；原回填文本不变
    stats = {}
    web = {
        "search": lambda q: "（回填文本）",
        "search_structured": lambda q: [
            {"title": "永明的烬焰", "url": "https://wiki.kurobbs.com/mc/item/1",
             "tier": "official", "snippet": "官方技能名", "exact": True},
            {"title": "永明的烬焰讨论", "url": "https://tieba.baidu.com/p/1",
             "tier": "community", "snippet": "玩家猜测", "exact": False},
        ],
    }
    out = ag.run_tools([{"tool": "web_search", "query": "鸣潮 永明"}], web,
                       stats=stats)
    ve = stats.get("verified_evidence") or ""
    check("run_tools 只把 official/wiki 命中并入会话证据",
          "永明的烬焰" in ve and "官方技能名" in ve and "玩家猜测" not in ve, ve)
    check("原有回填文本不变（web_search 仍走 search）", out == "（回填文本）", out)
    ok4, why4, _ = ag.validate_change(
        "永明官员的余烬", "永明的烬焰", rules, excludes, set(),
        verified_evidence=ve)
    check("会话证据闭环：查证 → 放行同一官方名", ok4, why4)

    # rewrite：官方来源里的英文名放行；无证据时新增拉丁仍被拒
    ok5, why5, _ = ag.validate_rewrite(
        "永明官员的余烬燃起", "永明的烬焰 Ember 燃起", [], [], set(), "",
        verified_evidence="Official: Ember")
    check("rewrite：官方来源里的英文名放行", ok5, why5)
    ok6, why6, _ = ag.validate_rewrite(
        "永明官员的余烬燃起", "永明的烬焰 Ember 燃起", [], [], set(), "")
    check("rewrite：无证据时新增拉丁仍被拒（旧逻辑）", not ok6, why6)

    # 统一分级：库街区站内命中与 Bing 收录的同一页必须同级别
    import features.calibrate.calib_web_agent as web_ag
    check("wiki.kurobbs.com 站内/Bing 同级别（官网↔official）",
          web_ag._tier_of("https://wiki.kurobbs.com/mc/item/123") == "官网"
          and web_ag.tier_key_of("https://wiki.kurobbs.com/mc/item/123") == "official",
          web_ag._tier_of("https://wiki.kurobbs.com/mc/item/123"))
    check("库街区论坛帖仍归社区（不被整域提升为官网）",
          web_ag.tier_key_of("https://www.kurobbs.com/post/1") == "community",
          web_ag.tier_key_of("https://www.kurobbs.com/post/1"))

    # search_structured：结构化字段 + 与 search 共享检索缓存（不二次出网）
    from unittest import mock as _mock
    fake_site = [("永明的烬焰", "https://wiki.kurobbs.com/mc/item/1",
                  "官方技能名", "官网", "库街区WIKI")]
    with _mock.patch.object(web_ag, "_site_hits", return_value=fake_site) as m1, \
            _mock.patch.object(web_ag, "_bing_hits", return_value=[]):
        t2 = web_ag.make_tools(proxy={}, timeout=1, work="鸣潮")
        txt = t2["search"]("鸣潮 永明的烬焰 官方名称")
        rows = t2["search_structured"]("鸣潮 永明的烬焰 官方名称")
    check("search 文本格式不变（编号/级别·站点）",
          "1. [官网·库街区WIKI] 永明的烬焰" in txt, txt)
    check("search_structured 字段齐全且 tier 统一英文键",
          bool(rows) and set(rows[0]) == {"title", "url", "tier", "snippet", "exact"}
          and rows[0]["tier"] == "official" and rows[0]["exact"] is True, str(rows))
    check("search 与 search_structured 共享检索缓存（只出网一次）",
          m1.call_count == 1, f"站点检索调用 {m1.call_count} 次")
    printed = t2["search_structured"]("")
    check("空查询/异常降级为空列表", printed == [], str(printed))


def test_split():
    print("\n== 4. 分块 ==")
    cues = [(str(i), "字" * 20, "en") for i in range(1, 26)]
    chunks = ag._split_chunks(cues, 10, 10_000)
    check("按条数切块 = 3 块", len(chunks) == 3, f"got {len(chunks)}")
    chunks = ag._split_chunks(cues, 1000, 100)
    check("按字符预算切块 > 1 块", len(chunks) > 1, f"got {len(chunks)}")
    check("所有 cue 均被覆盖",
          sum(len(c) for c in chunks) == len(cues))


def _fake_chat_factory(rules):
    """假模型：从提示词里读出待校准条目，按知识库规则做替换，
    并故意注入两条非法提议（整句改写 / 行数变化）以验证拒绝链路。

    注意条目自 2026-09-14 起是**三列** `序号<TAB>中文行<TAB>参考行`，解析要跟着走。
    """
    hits = [(w, c) for w, c in rules if len(w) >= 2]

    def fake_chat(prompt, system=None, max_tokens=8192):
        seg = prompt.split("【待校准条目", 1)[-1]
        items = []
        for ln in seg.splitlines():
            m = re.match(r"^(\d+)\t([^\t]*)(?:\t(.*))?$", ln)
            if m:
                items.append((m.group(1), m.group(2), m.group(3) or ""))
        out = []
        for num, zh, _ref in items:
            new = zh
            for w, c in hits:
                if w in new:
                    new = new.replace(w, c)
            if new != zh:
                out.append({"num": num, "new_zh": new.replace("\n", "\\n"),
                            "reason": "术语表替换"})
        if items:
            base_num, base_zh, _r = items[0]
            out.append({"num": base_num, "new_zh": "这是一句被模型自由改写的长句子",
                        "reason": "非法：整句改写"})
            if len(items) > 1:
                n2, z2, _r2 = items[1]
                out.append({"num": n2, "new_zh": z2, "reason": "非法：无改动"})
        return ag.json.dumps(out, ensure_ascii=False)
    return fake_chat


def test_end_to_end(use_baseline):
    tag = "基线" if use_baseline else "跳过基线"
    print(f"\n== 5. 端到端流水线（{tag}） ==")
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "ep.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(SRT)
        kb = os.path.join(d, "kb.json")
        ag.run_script(PYTHON, SCRIPT, ["kb-export", "--json", "--out", kb], print)
        rules, _ex, _cn, _st = ag.build_rules(ag.json.loads(ag._read_text(kb)), "bi")
        logs = []
        res = ag.calibrate(
            src, out=os.path.join(d, "ep.calib.srt"),
            report=os.path.join(d, "ep.calib.ai.md"),
            script=SCRIPT, python=PYTHON,
            log=lambda m, level="dim": logs.append(f"[{level}] {m}"),
            chat=_fake_chat_factory(rules),
            baseline=use_baseline, round_no=1, workdir=os.path.join(d, "work"))
        check("流水线成功", res["ok"], res.get("error", ""))
        check("输出文件存在", os.path.isfile(res["out"]))
        check("报告文件存在", os.path.isfile(res["report"]))
        check("日志含 ≥6 个阶段（8 阶段流水线的关键步骤）",
              sum(1 for x in logs if x.startswith("[dim] [")
                  or x.startswith("[ok] [")) >= 6,
              f"{len(logs)} 行")
        check("拒绝了非法提议", res["rejected"] >= 1, str(res["rejected"]))
        if use_baseline:
            # 基线模式：机械部分由脚本完成（卡西亚→卡提希娅），AI 只补残留；
            # 两者合计必须有产出，且 AI 的改动不得与脚本冲突（verify 已断言）。
            check("基线或 AI 至少一方有产出",
                  res["script_changes"] + res["ai_changes"] >= 1,
                  f"script={res['script_changes']} ai={res['ai_changes']}")
        else:
            check("跳过基线时 AI 阶段有产出（含疑似新错形）", res["ai_changes"] >= 1,
                  str(res["ai_changes"]))
        # 用脚本 verify 独立断言
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, res["out"]], print)
        check("脚本 verify 通过", rc == 0 and "VERIFY OK" in out, out[-200:])
        # 再次校准（第 2 轮）
        res2 = ag.calibrate(
            res["out"], out=os.path.join(d, "ep.calib2.srt"),
            report=os.path.join(d, "ep.calib2.ai.md"),
            script=SCRIPT, python=PYTHON, log=lambda m, level="dim": None,
            chat=_fake_chat_factory(rules), baseline=False, round_no=2,
            workdir=os.path.join(d, "work2"))
        check("再次校准（第 2 轮）成功", res2["ok"], res2.get("error", ""))
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", res["out"], res2["out"]],
                                print)
        check("第 2 轮 verify 通过", rc == 0 and "VERIFY OK" in out)


def test_long_and_rewrite():
    """长时双语片源特化：句子边界分块 / 行宽判据 / 整句重写校验与端到端。"""
    print("\n== 6. 长片源特化（句子边界 / 行宽 / 整句重写） ==")
    # 6.1 句子边界切块：切点应落在「参考行句末标点」之后
    cues = [("1", "甲" * 30, "One sentence ends here."),
            ("2", "乙" * 30, "Second ends here."),
            ("3", "丙" * 30, "third"),
            ("4", "丁" * 30, "fourth")]
    budget = len(cues[0][1]) * 2 + 16
    chunks = ag.plan_chunks(cues, 10, budget, sentence_aware=True)
    check("句子边界切块 > 1 块", len(chunks) > 1, f"got {len(chunks)}")
    check("切点落在句末标点之后",
          all(ag._is_sentence_end(ch[-1][2]) for ch in chunks[:-1]),
          str([[c[0] for c in ch] for ch in chunks]))
    check("所有 cue 恰好覆盖一次",
          [c[0] for ch in chunks for c in ch] == [c[0] for c in cues])
    greedy = ag.plan_chunks(cues, 2, 100000, sentence_aware=False)
    check("sentence_aware=False 时退回纯贪心", len(greedy) == 2, f"got {len(greedy)}")

    # 6.2 行宽判据（与校准脚本 length 同一口径）
    check("行宽：32 汉字 = 32.0", abs(ag.line_width("汉" * 32) - 32.0) < 1e-6)
    check("行宽：64 英文字符 = 32.0",
          abs(ag.line_width("A" * 64) - 32.0) < 1e-6)
    check("时间轴解析", ag._parse_span("00:00:01,500 --> 00:00:02,250") == (1500, 2250))

    # 6.3 validate_rewrite 的「没破坏什么」断言
    rules, excludes, canonicals = [("卡西亚", "卡提希娅")], [], {"卡提希娅"}
    ok, why, _ = ag.validate_rewrite(">> 我要你跪下[音乐]", ">> 我要你跪下来[音乐]",
                                     rules, excludes, canonicals)
    check("整句重写被接受（标记保留）", ok, why)
    ok, why, _ = ag.validate_rewrite(">> 我要你跪下[音乐]", "我要你跪下",
                                     rules, excludes, canonicals)
    check("丢失 >> / [标记] 被拒绝", not ok, why)
    ok, why, _ = ag.validate_rewrite("汉" * 30, "汉" * 34,
                                     rules, excludes, canonicals)
    check("行宽超限被拒绝", (not ok) and ("行宽" in why), why)
    ok, why, _ = ag.validate_rewrite("卡西亚登场", "Khasia 登场",
                                     rules, excludes, canonicals)
    check("新增原文没有的拉丁词被拒绝", not ok, why)
    ok, why, _ = ag.validate_rewrite("卡提希娅登场", "卡西亚登场",
                                     rules, excludes, canonicals)
    check("改坏已有官方名被拒绝", not ok, why)
    ok, why, _ = ag.validate_rewrite("少女与卡西亚\n相遇在鸣潮",
                                     "少女与卡提希娅\n相遇在鸣潮",
                                     rules, excludes, canonicals)
    check("多行重写行数一致时接受", ok, why)

    # 官方名恰为更长规则错形子串：规则已生效的替换不算改坏官方名（pgr chunk-051）
    sub_rules = [("斯普林菲尔德", "春田步枪")]
    sub_canon = {"菲尔德"}
    ok, why, _ = ag.validate_rewrite("她一只手拿着斯普林菲尔德，什么", "她一只手拿着春田步枪，什么",
                                     sub_rules, [], sub_canon)
    check("官方名被规则错形整段覆盖时放行", ok, why)
    ok, why, _ = ag.validate_rewrite("她一只手拿着斯普林菲尔德，什么", "她一只手拿着春田步枪，什么",
                                     sub_rules, [], {"斯普林", "菲尔德"})
    check("覆盖范围内多个子串官方名同样放行", ok, why)
    ok, why, _ = ag.validate_rewrite("菲尔德和斯普林菲尔德", "春田步枪",
                                     sub_rules, [], sub_canon)
    check("未被规则覆盖的官方名仍拒绝", (not ok) and ("改坏了官方名" in why), why)
    ok, why, _ = ag.validate_rewrite("她一只手拿着斯普林菲尔德，什么", "她一只手拿着步枪，什么",
                                     sub_rules, [], sub_canon)
    check("规则未真正生效时仍保护官方名", (not ok) and ("改坏了官方名" in why), why)

    # 6.4 整句重写端到端（含行宽体检 + 人工复核节）
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "rw.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(SRT_RW)

        def fake_rw_chat(prompt, system=None, max_tokens=8192):
            seg = prompt.split("【待校准条目", 1)[-1]
            items = []
            for ln in seg.splitlines():
                m = re.match(r"^(\d+)\t([^\t]*)(?:\t(.*))?$", ln)
                if m:
                    items.append((m.group(1), m.group(2), m.group(3) or ""))
            out = []
            if items:
                out.append({"num": items[0][0], "new_zh": ">> 我要你双膝跪地[音乐]",
                            "reason": "语序理顺"})
                out.append({"num": items[0][0], "new_zh": "我要你双膝跪地",
                            "reason": "非法：丢标记"})
            if len(items) > 1:
                out.append({"num": items[1][0], "new_zh": "这" * 40,
                            "reason": "非法：超宽"})
            return ag.json.dumps(out, ensure_ascii=False)

        res = ag.calibrate(
            src, out=os.path.join(d, "rw.calib.srt"),
            report=os.path.join(d, "rw.calib.ai.md"),
            script=SCRIPT, python=PYTHON, log=lambda m, level="dim": None,
            chat=fake_rw_chat, baseline=False, style="rewrite",
            workdir=os.path.join(d, "work"))
        check("整句重写流水线成功", res["ok"], res.get("error", ""))
        check("采纳了合法重写", res["ai_changes"] >= 1, str(res["ai_changes"]))
        check("标记丢失 / 超宽提议被拒", res["rejected"] >= 2, str(res["rejected"]))
        check("行宽体检已执行", bool((res.get("width_widest") or ("", ""))[0]),
              str(res.get("width_widest")))
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, res["out"]], print)
        check("重写后 verify 通过", rc == 0 and "VERIFY OK" in out, out[-160:])
        check("报告含人工复核节", "建议人工复核" in ag._read_text(res["report"]))


def test_ref_line_protection():
    """P0 回归：--endo 全文本行模式不得污染英文参考行（否则 verify 必败）。"""
    print("\n== 7. 参考行保护（--endo 不污染英文行） ==")
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "endo.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(SRT_ENDO)
        # 1) 直接跑脚本 --endo，复现「英文参考行被改」这一缺陷前提
        polluted = os.path.join(d, "polluted.srt")
        ag.run_script(PYTHON, SCRIPT, [src, "--endo", "--out", polluted], print)
        _l, pcues, _c, _b = ag.parse_srt(polluted)
        ref2 = next(c.ref_line for c in pcues if c.num == "2")
        # 2026-10-23：--endo 改为按语言只改中文行，不应再污染英文参考行。
        check("--endo 不污染英文参考行（Typhon 保留）",
              "Typhon" in ref2, repr(ref2))
        # 2) 参考行既未被污染，_protect_ref_lines 应为空操作
        n = ag._protect_ref_lines(src, polluted)
        check("参考行保护无需还原（--endo 已按语言隔离）", n == 0, f"restored={n}")
        _l2, pcues2, _c2, _b2 = ag.parse_srt(polluted)
        ref2b = next(c.ref_line for c in pcues2 if c.num == "2")
        check("还原后英文参考行与原始一致",
              ref2b == "out along with the new operator Typhon", repr(ref2b))
        zh2 = "".join(next(c.zh_lines for c in pcues2 if c.num == "2"))
        check("保护不动中文行（--endo 术语校准仍在）",
              "提弗洛斯" in zh2, zh2)
        # 3) 端到端：calibrate(--endo, baseline=True) 最终产物 verify 必须通过
        res = ag.calibrate(src, out=os.path.join(d, "endo.calib.srt"),
                           report=os.path.join(d, "endo.calib.ai.md"),
                           mode_flag="--endo", script=SCRIPT, python=PYTHON,
                           log=lambda m, level="dim": None,
                           chat=lambda *a, **k: "[]",
                           baseline=True, workdir=os.path.join(d, "work"))
        check("--endo 端到端成功（未因英文行被改而中止）",
              res["ok"], res.get("error", ""))
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, res["out"]], print)
        check("--endo 产物 verify 通过（英文行 0 改动）",
              rc == 0 and "VERIFY OK" in out, out[-200:])


def test_suggest_rewrite():
    """P1 回归：term 风格下机翻腔重写被大面积挡回时，应建议改派 rewrite。"""
    print("\n== 8. term 风格机翻腔 → 建议改派 rewrite ==")
    with tempfile.TemporaryDirectory() as d:
        rows = "".join(
            f"{i}\r\n00:00:0{i},000 --> 00:00:0{i},900\r\n"
            "哥哥一个人她看起来很可爱看看\r\n"
            "bro she looks so cute look at\r\n\r\n"
            for i in range(1, 9))
        src = os.path.join(d, "rw.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        def rewrite_chat(prompt, system=None, max_tokens=8192):
            seg = prompt.split("【待校准条目", 1)[-1]
            out = []
            for ln in seg.splitlines():
                m = re.match(r"^(\d+)\t", ln)
                if m:
                    out.append({"num": m.group(1),
                                "new_zh": "兄弟她实在是太可爱了你快看看这个设计",
                                "reason": "整句重写"})
            return ag.json.dumps(out, ensure_ascii=False)
        res = ag.calibrate(src, out=os.path.join(d, "rw.calib.srt"),
                           report=os.path.join(d, "rw.calib.ai.md"),
                           script=SCRIPT, python=PYTHON,
                           log=lambda m, level="dim": None,
                           chat=rewrite_chat, baseline=False, style="term",
                           workdir=os.path.join(d, "work"))
        check("term 风格机翻腔 → suggest_rewrite=True",
              res.get("suggest_rewrite") is True, str(res.get("suggest_rewrite")))
        check("报告含改派 rewrite 提示",
              "rewrite" in ag._read_text(res["report"]))


def test_v16_units():
    """v1.16.0 单元级：转义对称 / 内置 JSON 抢救 / 块级规则裁剪 / 反馈注入。"""
    print("\n== 9. v1.16.0 单元（转义 / JSON 抢救 / 块级裁剪 / 反馈注入） ==")
    # 9.1 _esc ↔ _unesc 往返（\t 设计上不可逆——_esc 替换为空格，单独断言）
    samples = ["卡提希娅登场", "第一行\n第二行", "反斜杠\\path",
               "混合\\n真实\\与\n换行", "C:\\new\\night", ""]
    for s in samples:
        check(f"_esc/_unesc 往返 {s[:10]!r}", ag._unesc(ag._esc(s)) == s,
              repr(ag._unesc(ag._esc(s))))
    check("_esc 把 \\t 替换为空格", ag._esc("制\t表符") == "制 表符",
          repr(ag._esc("制\t表符")))
    check("_esc/_unesc 空安全", ag._unesc(None) == "" and ag._esc(None) == "")

    # 9.2 内置 JSON 抢救器（零依赖，替代可选第三方库 json_repair）
    check("完整数组原样解析",
          ag._repair_json('[{"num":"1","new_zh":"甲"}]') == [{"num": "1", "new_zh": "甲"}])
    cut = '[{"num":"1","new_zh":"甲","reason":"术语"},{"num":"2","new_z'
    check("截断数组抢救完整前半段",
          ag._repair_json(cut) == [{"num": "1", "new_zh": "甲", "reason": "术语"}],
          str(ag._repair_json(cut)))
    check("单引号对象修补",
          ag._repair_json("[{'num':'1','new_zh':'甲'}]") == [{"num": "1", "new_zh": "甲"}])
    esc = '{"num":"1","new_zh":"他说\\"好\\""}{"num":"2","new_zh":"乙"}'
    check("字符串内转义引号不影响配对",
          ag._repair_json(esc) == [{"num": "1", "new_zh": '他说"好"'},
                                   {"num": "2", "new_zh": "乙"}],
          str(ag._repair_json(esc)))
    nl = '{"num":"1","new_zh":"第一行\n第二行"}'
    check("字符串内真实换行修补为 \\n 转义",
          ag._repair_json(nl) == [{"num": "1", "new_zh": "第一行\n第二行"}],
          str(ag._repair_json(nl)))
    check("空输入 / 无法抢救返回空",
          ag._repair_json("") == [] and ag._repair_json("[") == [])
    # 集成：parse_changes 对截断数组返回 ok（完整前半段照常采纳，尾部残缺丢弃）
    data, status = ag.parse_changes(cut)
    check("截断数组经 parse_changes 记为 ok",
          status == "ok" and len(data) == 1, f"{status}/{len(data)}")

    # 9.3 块级规则裁剪：只注入本块（中文行 hot / 参考行 warm）命中的规则
    rules4 = [("卡西亚", "卡提希娅"), ("Typhon", "提弗洛斯"),
              ("黑冠", "黑冠主"), ("散布", "散步")]
    chunk4 = [("1", "卡西亚登场", "Carty appears"),
              ("2", "与新干员同行", "out along with Typhon")]
    txt, hot = ag.select_rules_for_chunk(rules4, chunk4)
    check("hot 命中计数 = 1", hot == 1, str(hot))
    check("注入中文行命中的规则", "卡西亚 → 卡提希娅" in txt)
    check("注入参考行命中的规则", "Typhon → 提弗洛斯" in txt)
    check("未命中规则不注入", "黑冠" not in txt and "散布" not in txt)
    check("预算为 0 时不注入",
          ag.select_rules_for_chunk(rules4, chunk4, budget=0)[0] == "")
    txt_b, _ = ag.select_rules_for_chunk(rules4, chunk4, budget=11)
    check("预算内只保留第一条（hot 优先）", txt_b == "卡西亚 → 卡提希娅", repr(txt_b))

    # 9.4 重问反馈注入：位于本块范围之后、术语表之前
    p = ag.build_user_prompt("", "R1\nR2", chunk4, 1, scope_text="【本块范围】X",
                             feedback="上一次没闭合，请整改")
    check("feedback 段已注入", "【上一次回复的问题（必须整改）】" in p
          and "上一次没闭合，请整改" in p)
    check("注入位置：范围之后、术语表之前",
          0 <= p.find("【本块范围】") < p.find("必须整改") < p.find("【术语知识库"))
    check("无 feedback 时不出现在该段",
          "必须整改" not in ag.build_user_prompt("", "R", chunk4, 1))


def test_ask_block_retry_feedback():
    """v1.16.0：invalid / truncated 的原地重问必须携带具体整改反馈。"""
    print("\n== 10. 重问带反馈（invalid / truncated） ==")
    chunk5 = [("1", "卡西亚登场", "Carty appears")]

    def _ok():
        return ag.json.dumps([{"num": "1", "new_zh": "卡提希娅登场",
                               "reason": "术语表"}], ensure_ascii=False)

    log_fn = lambda m, level="dim": None      # noqa: E731
    tick_fn = lambda: None                    # noqa: E731

    calls = []

    def flaky_chat(prompt, system=None, max_tokens=8192):
        calls.append((prompt, max_tokens))
        return "模型走神了，这不是 JSON" if len(calls) == 1 else _ok()

    changes, fail = ag._ask_block(flaky_chat, "", "R", chunk5, 1, 8192,
                                  log_fn, tick_fn)
    check("invalid 重问后采纳",
          bool(changes) and changes[0]["num"] == "1" and not fail,
          f"fail={fail}")
    check("invalid 重问附整改反馈（要求严格 JSON）",
          len(calls) == 2 and "必须整改" in calls[1][0] and "JSON" in calls[1][0])

    calls2 = []

    def cut_chat(prompt, system=None, max_tokens=8192):
        calls2.append((prompt, max_tokens))
        return '[{"num":"1","new_zh":"卡提希' if len(calls2) == 1 else _ok()

    changes2, fail2 = ag._ask_block(cut_chat, "", "R", chunk5, 1, 4096,
                                    log_fn, tick_fn)
    check("truncated 重问后采纳", bool(changes2) and not fail2, f"fail={fail2}")
    check("truncated 重问输出预算加倍",
          len(calls2) == 2 and calls2[1][1] == 8192, str([c[1] for c in calls2]))
    check("truncated 反馈含整改要求", "必须整改" in calls2[1][0])


def test_concurrency_equivalence():
    """v1.16.0：并发取回与串行结果等价（同一输入、同一假模型），产物 verify 通过。"""
    print("\n== 11. 受控并发：多路取回与串行等价 ==")
    with tempfile.TemporaryDirectory() as d:
        rows = "".join(
            f"{i}\r\n00:00:{i:02d},000 --> 00:00:{i:02d},900\r\n"
            "卡西亚登场\r\nCarty appears\r\n\r\n"
            for i in range(1, 10))
        src = os.path.join(d, "conc.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        kb = os.path.join(d, "kb.json")
        ag.run_script(PYTHON, SCRIPT, ["kb-export", "--json", "--out", kb], print)
        rules, _ex, _cn, _st = ag.build_rules(ag.json.loads(ag._read_text(kb)), "bi")

        def run(conc, tag):
            return ag.calibrate(
                src, out=os.path.join(d, f"conc{tag}.srt"),
                report=os.path.join(d, f"conc{tag}.md"),
                script=SCRIPT, python=PYTHON,
                log=lambda m, level="dim": None,
                chat=_fake_chat_factory(rules), baseline=False,
                chunk_cues=3, workdir=os.path.join(d, "work" + tag),
                concurrency=conc)

        r1 = run(1, "1")
        r3 = run(3, "3")
        check("串行跑通", r1["ok"], r1.get("error", ""))
        check("并发跑通", r3["ok"], r3.get("error", ""))
        check("分块一致且 > 1 块",
              r1["chunks"] == r3["chunks"] and r3["chunks"] > 1,
              f"{r1['chunks']}/{r3['chunks']}")
        check("result 记录并发度 = 3", r3.get("concurrency") == 3,
              str(r3.get("concurrency")))
        k1 = sorted((t[0], t[1], t[2]) for t in r1["accepted"])
        k3 = sorted((t[0], t[1], t[2]) for t in r3["accepted"])
        check("并发与串行采纳集一致", k3 == k1,
              f"串行 {len(k1)} 条 / 并发 {len(k3)} 条")
        check("并发与串行拒绝计数一致", r3["rejected"] == r1["rejected"],
              f"{r1['rejected']}/{r3['rejected']}")
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, r3["out"]], print)
        check("并发产物 verify 通过（时间轴/格式未动）",
              rc == 0 and "VERIFY OK" in out, out[-160:])


def test_ckpt_resume():
    """v1.16.0：断点续跑——ckpt 全量列不写空（旧版只按当前块回填会把跨块
    条目的 zh/ref 写成空列），已完成块不再重问，续跑产物与整跑一致。"""
    print("\n== 12. 断点续跑（ckpt 全量列 + 跳过已完成块） ==")
    with tempfile.TemporaryDirectory() as d:
        rows = "".join(
            f"{i}\r\n00:00:{i:02d},000 --> 00:00:{i:02d},900\r\n"
            "卡西亚登场\r\nCarty appears\r\n\r\n"
            for i in range(1, 7))
        src = os.path.join(d, "ck.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        kb = os.path.join(d, "kb.json")
        ag.run_script(PYTHON, SCRIPT, ["kb-export", "--json", "--out", kb], print)
        rules, _ex, _cn, _st = ag.build_rules(ag.json.loads(ag._read_text(kb)), "bi")

        calls = {"n": 0, "nums": set()}
        base_chat = _fake_chat_factory(rules)

        def counting_chat(prompt, system=None, max_tokens=8192):
            # 只统计「待校准块」请求：v1.15.1 起收尾还会多一次「片源档案」调用
            # （中文标题 / tag / 官方中文核对），它的 prompt 不带"【待校准条目"，
            # 一并计入会把整片序号混进来，误判成"没有跳过已完成块"。
            if "【待校准条目" in prompt:
                seg = prompt.split("【待校准条目", 1)[-1]
                for ln in seg.splitlines():
                    m = re.match(r"^(\d+)\t", ln)
                    if m:
                        calls["nums"].add(m.group(1))
            calls["n"] += 1
            return base_chat(prompt, system, max_tokens)

        work = os.path.join(d, "work")
        kw = dict(script=SCRIPT, python=PYTHON,
                  log=lambda m, level="dim": None,
                  chat=counting_chat, baseline=False, chunk_cues=3, workdir=work)
        res = ag.calibrate(src, out=os.path.join(d, "ck1.srt"),
                           report=os.path.join(d, "ck1.md"), **kw)
        check("整跑成功", res["ok"], res.get("error", ""))
        ckpt_rows = [ln.split("\t") for ln in ag._read_text(
            os.path.join(work, "ckpt.tsv")).splitlines()[1:] if ln.strip()]
        check("ckpt 覆盖全部 6 条", len(ckpt_rows) == 6, str(len(ckpt_rows)))
        check("ckpt zh/ref 全量列非空（v1.16.0 修复）",
              all(len(p) >= 4 and p[1] and p[2] for p in ckpt_rows),
              str(ckpt_rows[:1]))

        # 伪造「只完成块 1」的断点：ckpt 只留序号 1–3，done 只留块 1
        half = "\n".join("\t".join(p) for p in ckpt_rows if p[0] in {"1", "2", "3"})
        ag._write_text(os.path.join(work, "ckpt.tsv"),
                       "num\tzh\tref\tnew\n" + half + "\n")
        ag._write_text(os.path.join(work, "ckpt.done"), "1\n")
        calls = {"n": 0, "nums": set()}
        res2 = ag.calibrate(src, out=os.path.join(d, "ck2.srt"),
                            report=os.path.join(d, "ck2.md"), **kw)
        check("续跑成功", res2["ok"], res2.get("error", ""))
        check("续跑只重问块 2（序号 4–6，不重问 1–3）",
              calls["nums"] == {"4", "5", "6"}, str(calls["nums"]))
        check("续跑产物与整跑一致",
              ag._read_text(res2["out"]) == ag._read_text(res["out"]))
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, res2["out"]], print)
        check("续跑产物 verify 通过", rc == 0 and "VERIFY OK" in out, out[-160:])


def test_meta_dossier():
    """v1.15.1：片源档案——中文标题 / 10 个 tag / 官方中文核对 / 脚本沉淀建议，
    以及「校准报告只保留一份、多轮复写同一个文件」。"""
    print("\n== 13. 片源档案（标题 / tag / 官方中文 / 脚本沉淀） ==")
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "md.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(SRT)
        kb = os.path.join(d, "kb.json")
        ag.run_script(PYTHON, SCRIPT, ["kb-export", "--json", "--out", kb], print)
        rules, _ex, _cn, _st = ag.build_rules(ag.json.loads(ag._read_text(kb)), "bi")
        base_chat = _fake_chat_factory(rules)

        meta_json = ag.json.dumps({
            "title": "终末地 提弗洛斯特工档案",
            "tags": ["明日方舟终末地", "角色档案", "提弗洛斯", "游戏剧情",
                     "日语配音", "干员介绍", "塔卫二", "终末地工业",
                     "剧情解析", "二次元游戏"],
            "official_terms": [
                {"term": "提弗洛斯", "official": "提弗洛斯",
                 "confidence": "high", "note": "与官方写法一致"},
                {"term": "卡西亚", "official": "卡提希娅",
                 "confidence": "high", "note": "鸣潮角色官方译名"},
            ],
            "script_suggestions": [
                {"wrong": "卡西亚", "right": "卡提希娅", "mode": "bi",
                 "evidence": "cue 1、2"},
            ],
        }, ensure_ascii=False)

        seen = {"meta": 0}

        def chat(prompt, system=None, max_tokens=8192):
            if "【要做的四件事】" in prompt:      # 片源档案请求
                seen["meta"] += 1
                seen["meta_tokens"] = max_tokens
                return meta_json
            return base_chat(prompt, system, max_tokens)

        report = os.path.join(d, "one.md")
        kw = dict(script=SCRIPT, python=PYTHON,
                  log=lambda m, level="dim": None, chat=chat,
                  baseline=False, chunk_cues=3)
        r1 = ag.calibrate(src, out=os.path.join(d, "a1.srt"), report=report, **kw)
        check("第 1 轮成功", r1["ok"], r1.get("error", ""))
        check("片源档案被调用一次", seen["meta"] == 1, str(seen["meta"]))
        check("片源档案的 max_tokens 与主流程同级（≥8192；压到 4096 会被推理模型的"
              "思考链吃光、整段落空）",
              seen.get("meta_tokens", 0) >= 8192, str(seen.get("meta_tokens")))
        m1 = r1.get("meta") or {}
        check("中文标题解析", m1.get("title") == "终末地 提弗洛斯特工档案",
              str(m1.get("title"))[:40])
        check("tag 恰好 10 个", len(m1.get("tags") or []) == 10,
              str(len(m1.get("tags") or [])))
        check("官方中文核对 2 条", len(m1.get("official_terms") or []) == 2,
              str(len(m1.get("official_terms") or [])))
        check("脚本沉淀建议 1 条", len(m1.get("script_suggestions") or []) == 1,
              str(len(m1.get("script_suggestions") or [])))
        check("学习沉淀已记录", bool(r1.get("learn")), str(r1.get("learn") or "")[:60])

        md1 = ag._read_text(report)
        check("报告含原始标题行", "- **原始标题**：" in md1)
        check("报告含中文标题（新）",
              "**中文标题（新）**：终末地 提弗洛斯特工档案" in md1)
        check("报告含标签行（带 10 个计数）", "**标签（10 个）**：" in md1)
        check("报告含「四、官方中文核对」", "## 四、官方中文核对" in md1)
        check("报告含「五、脚本沉淀建议」", "## 五、脚本沉淀建议" in md1)
        check("报告节号顺延到「六、备注」", "## 六、备注" in md1)
        check("报告记录学习沉淀", "学习沉淀：" in md1)

        # 第 2 轮写同一个 report → 覆盖，目录里不该出现第二个 md
        r2 = ag.calibrate(src, out=os.path.join(d, "a2.srt"), report=report,
                          round_no=2, resume_from=os.path.join(d, "a1.srt"), **kw)
        check("第 2 轮成功", r2["ok"], r2.get("error", ""))
        mds = [x for x in os.listdir(d) if x.endswith(".md")]
        check("报告只保留一个文件（多轮复写）", mds == ["one.md"], str(mds))
        md2 = ag._read_text(report)
        check("第 2 轮复写了同一份报告", "第 2 轮" in md2,
              md2.splitlines()[0] if md2 else "")


def test_tag_priority():
    """tag 分层优先级（用户 2026-09-21/22 指定）：① 游戏专名 ＞ ①b 版本/角色
    ＞ ② 内容/类型 ＞ ③ 公司/作者（①b 为 v1.17.1 依 B 站实测数据新增）。

    覆盖五类回归：配额封顶（作品层不得占满全部名额）、幻觉词剔除、
    未登记有据词（版本名/角色名）保底名额、非游戏 IP 剔除 + 官方改名、
    兜底补词不破坏分层顺序。
    """
    print("\n== 14. tag 分层优先级（作品 / 版本·角色 / 内容类型 / 公司） ==")
    check("配额 5:2:2:1（count=10）", ag._tag_quota(10) == (5, 2, 2, 1),
          str(ag._tag_quota(10)))
    check("配额随 count 缩放（count=8 → 4:2:1:1）", ag._tag_quota(8) == (4, 2, 1, 1),
          str(ag._tag_quota(8)))

    # 场景 A：片里多作品 + 公司；模型给了幻觉词与书面短语
    hz = ("米哈游的原神与鸣潮、崩坏星穹铁道、绝区零、明日方舟、战双帕弥什都很能打，"
          "幻塔和艾尔登法环也常被拿来对比")
    he = ("genshin wuthering waves honkai star rail zenless zone zero arknights "
          "punishing gray raven tower of fantasy elden ring mihoyo")
    out = ag._build_tags(["抽卡游戏", "游戏杂谈", "抄袭争议", "米哈游",
                          "原神", "鸣潮", "吉尔伽美什"], hz, he, 10)
    tiers = [ag._tag_tier(t, hz, he) for t in out]
    check("tag 输出 10 个", len(out) == 10, str(len(out)))
    check("输出顺序按优先级单调不降（①→②→③）", tiers == sorted(tiers), str(tiers))
    check("幻觉词被剔除（字幕无据）", "吉尔伽美什" not in out, " / ".join(out))
    check("书面短语归一为真实 tag（抄袭争议→抄袭）",
          "抄袭" in out and "抄袭争议" not in out, " / ".join(out))
    check("作品层按配额封顶 5（不占满全部名额）",
          sum(1 for t in tiers if t == 1) == 5, str(tiers))
    check("内容/类型层至少保留 2 个名额",
          sum(1 for t in tiers if t == 2) >= 2, str(tiers))
    check("公司层保留名额（米哈游）", "米哈游" in out, " / ".join(out))

    # 场景 B：模型只给体裁词 → 补足按片源频次补作品，但跳过非游戏 IP、改官方名
    #   ⚠ 英文别名须落在 hay_en（拉丁词按 hay_en 匹配），中文别名落在 hay_zh
    hz2 = "原神 怪物猎人 电锯人 无职转生"
    he2 = "warframe chainsaw man mushoku tensei"
    out2 = ag._build_tags([], hz2, he2, 10)
    check("非游戏 IP（动漫/影视）不占游戏专名名额",
          not any(t in ag._TAG_NON_GAME_IP for t in out2), " / ".join(out2))
    check("Warframe 改用官方中文名（星际战甲）",
          "星际战甲" in out2 and "Warframe" not in out2, " / ".join(out2))

    # 场景 C：作品层满额时，未登记有据词（角色名）只能排到作品层之后
    hz3 = "原神 鸣潮 崩坏星穹铁道 绝区零 明日方舟 战双帕弥什 吉尔伽美什"
    out3 = ag._build_tags(["吉尔伽美什", "原神"], hz3, "", 10)
    if "吉尔伽美什" in out3:
        i = out3.index("吉尔伽美什")
        check("未登记有据词（角色名）排在作品层之后",
              all(ag._tag_tier(t, hz3, "") != 1 for t in out3[i:]),
              " / ".join(out3))
    else:
        # v1.16.5 修复：原断言直接传字面量 True（恒真）——改为校验确实产出了标签。
        check("未登记有据词（角色名）未出现时不误报", bool(out3),
              " / ".join(out3))

    # 场景 D（v1.16.1）：补足优先用**字幕有据**的体裁词（用户：tag 来源为字幕内容）
    hz4 = "这片主要聊抽卡和氪金，别的不提"
    out4 = ag._build_tags([], hz4, "", 10)
    check("补足优先字幕有据的体裁词（抽卡/氪金 排最前）",
          out4[:2] == ["抽卡", "氪金"], " / ".join(out4))
    check("字幕有据的体裁词优先于无关体裁词",
          out4.index("抽卡") < out4.index("二次元")
          and out4.index("氪金") < out4.index("二次元"), " / ".join(out4))
    hz5 = "完全无关的一段话，没有任何体裁词"
    out5 = ag._build_tags([], hz5, "", 10)
    check("字幕无体裁词时仍凑满 10 个（通用体裁词兜底）", len(out5) == 10,
          " / ".join(out5))

    # 场景 E（v1.16.1 修 bug）：模型给了一大堆体裁词 → ②层封顶 t2[:n_genre] 砍掉的
    #   词仍留在 seen 里，旧代码的兜底用 seen 判重会把它们当"已用过"跳过，
    #   最终**凑不满 10 个**（2026-09-28 实测：某片报告只出 8 个 tag）。
    out6 = ag._build_tags(["鸣潮"] + list(ag._TAG_GENRE_ORDER), "鸣潮", "", 10)
    check("模型给一堆体裁词时仍凑满 10 个（封顶词可被兜底补回）",
          len(out6) == 10, "%d 个: %s" % (len(out6), " / ".join(out6)))
    check("补足后标签不重复", len(set(out6)) == len(out6), " / ".join(out6))

    # 场景 F（v1.17.1）：版本名 / 角色名（未登记但有据）**保底名额**。
    #   依据：B 站四游戏 16636 条高播放视频实测，「版本名 + 当期新角色」类标签的
    #   Lift 普遍 4~9（战双「远信回响」达 48），是当期流量核心；
    #   旧逻辑「只在富余时补位」会被补满的作品层挤光，角色名永远进不来。
    hz7 = "原神 鸣潮 崩坏星穹铁道 绝区零 明日方舟 战双帕弥什 清宵 心月狐"
    out7 = ag._build_tags(["原神", "清宵", "心月狐"], hz7, "", 10)
    n15 = sum(1 for t in out7 if ag._tag_tier(t, hz7, "") == 1.5)
    check("版本/角色名保底名额（未登记有据 ≥2 个）", n15 >= 2,
          "%d 个: %s" % (n15, " / ".join(out7)))
    if n15:
        i7 = min(out7.index(t) for t in out7
                 if ag._tag_tier(t, hz7, "") == 1.5)
        check("版本/角色名排在作品层之后",
              all(ag._tag_tier(t, hz7, "") != 1 for t in out7[i7:]),
              " / ".join(out7))


def test_web_tool_loop():
    """联网查证工具环（离线）：请求解析 / 执行回填 / 至多一轮 / 计数统计。"""
    print("\n== 联网查证工具环（离线 mock） ==")
    import features.calibrate.calib_web_agent as web_ag

    # 1 工具请求识别与边界
    reqs = ag.parse_tool_requests(
        '[{"tool":"web_search","query":"鸣潮 守钟者 官方名"}]')
    check("识别单条工具请求", len(reqs) == 1
          and reqs[0]["tool"] == "web_search" and "守钟者" in reqs[0]["query"],
          str(reqs))
    check("改动数组不误判为工具请求", ag.parse_tool_requests(
        '[{"num":"3","new_zh":"卡提希娅登场","reason":"错形→官方名"}]') == [])
    check("混有 num 的数组不当作工具请求", ag.parse_tool_requests(
        '[{"tool":"web_search","query":"x"},{"num":"1","new_zh":"y"}]') == [])
    check("空回复/坏 JSON 返回 []", ag.parse_tool_requests("") == []
          and ag.parse_tool_requests("[{broken") == [])
    check("解析保留全部请求由调用方截断（v2：至多 8 个）", len(ag.parse_tool_requests(
        '[{"tool":"web_search","query":"a"},{"tool":"web_search","query":"b"},'
        '{"tool":"web_search","query":"c"}]')) == 3)

    # 2 run_tools 对未知工具的降级
    calls = []

    def fake_web(q):
        calls.append(q)
        return f"证据<{q}>"
    out = ag.run_tools([{"tool": "web_search", "query": "鸣潮 术语", "url": ""},
                        {"tool": "nope", "query": "", "url": ""}],
                       {"search": fake_web})
    check("执行结果拼接回填", "证据<鸣潮 术语>" in out and "未知工具" in out, out)

    # 3 _ask_block 工具环：模型先要证据、拿到后给改动
    seen = {"n": 0, "has_evidence": False}

    def two_phase_chat(prompt, system=None, max_tokens=8192):
        seen["n"] += 1
        assert "web_search" in (system or ""), "系统提示词应含工具说明"
        if seen["n"] == 1:
            return '[{"tool":"web_search","query":"卡提希娅 官方"}]'
        seen["has_evidence"] = "【联网查证结果" in prompt
        return '[{"num":"1","new_zh":"卡提希娅登场","reason":"查证+知识库"}]'
    stats = {}
    changes, fail = ag._ask_block(
        two_phase_chat, "", "卡西亚 → 卡提希娅",
        [("1", "卡西亚登场", "Carty appears")], 1, 1024,
        lambda m, level="dim": None, tick=lambda: None,
        web={"search": lambda q: "官方名：卡提希娅"}, stats=stats)
    check("工具轮后拿到最终改动", len(changes) == 1
          and changes[0]["num"] == "1" and not fail, str(changes))
    check("证据回填进第二轮提示词", seen["has_evidence"])
    check("调用计数进 stats", stats.get("tool_calls") == 1, str(stats))

    # 4 工具环轮数由 think_rounds 控制（v1.16.1）：0=关闭（用内部安全上限兜底）
    n2 = {"n": 0}

    def stubborn_chat(prompt, system=None, max_tokens=8192):
        n2["n"] += 1
        return '[{"tool":"web_search","query":"whatever"}]'
    changes, fail = ag._ask_block(
        stubborn_chat, "", "r", [("1", "甲", "a")], 1, 1024,
        lambda m, level="dim": None, tick=lambda: None,
        web={"search": lambda q: "无结果"}, think_rounds=1)
    check("思考轮次=1 时顽固请求不死循环（≤1 工具轮）", n2["n"] <= 3,
          f"chat 调用 {n2['n']} 次")

    # 4b 关闭（0＝不限）仍有内部安全上限兜底，绝不无限往返
    n3 = {"n": 0}

    def stubborn_chat2(prompt, system=None, max_tokens=8192):
        n3["n"] += 1
        return '[{"tool":"web_search","query":"whatever"}]'
    ag._ask_block(
        stubborn_chat2, "", "r", [("1", "甲", "a")], 1, 1024,
        lambda m, level="dim": None, tick=lambda: None,
        web={"search": lambda q: "无结果"}, think_rounds=0)
    check("思考轮次=0（关闭）仍受内部安全上限约束",
          n3["n"] <= ag.HARD_MAX_THINK_ROUNDS + 3,
          f"chat 调用 {n3['n']} 次（上限 {ag.HARD_MAX_THINK_ROUNDS}）")

    # 5 calib_web_agent 纯函数（不出网）：HTML 剥离 / proxy 三态 / 入参降级
    stripped = web_ag._strip_html(
        "<html><script>var x=1;</script><p>官方名：<b>卡提希娅</b></p>"
        "<br><p>第二条&amp;继续</p></html>")
    check("HTML 剥离去脚本留文本", "卡提希娅" in stripped and "var x" not in stripped,
          stripped)
    from unittest import mock as _mock
    # 不依赖宿主机恰好配置了系统代理：显式模拟一组系统代理，才能稳定区分
    # proxy=None（应读取系统值）与 proxy={}（显式直连）。
    with _mock.patch("urllib.request.getproxies",
                     return_value={"http": "http://127.0.0.1:7897",
                                   "https": "http://127.0.0.1:7897"}):
        op1 = web_ag._opener(None)
    op2 = web_ag._opener({})
    op3 = web_ag._opener({"http": "http://127.0.0.1:7897",
                          "https": "http://127.0.0.1:7897"})
    import urllib.request as _ur
    def _proxies_of(op):
        for h in op.handlers:
            if isinstance(h, _ur.ProxyHandler):
                return h.proxies
        return "NONE"     # 没挂 ProxyHandler = 强制直连
    # v1.16.5 修复：原断言 dict-or-NONE 覆盖了全部可能取值（恒真）。改为
    # 校验「跟随系统」与「强制直连」确实走了不同分支。
    check("proxy=None（跟随系统）≠ proxy={}（强制直连）",
          _proxies_of(op1) != _proxies_of(op2),
          f"op1={_proxies_of(op1)} op2={_proxies_of(op2)}")
    check("proxy={} 强制直连（链上无 ProxyHandler）",
          _proxies_of(op2) == "NONE", str(_proxies_of(op2)))
    check("proxy 注入 7897", "7897" in str(_proxies_of(op3)), str(_proxies_of(op3)))
    t = web_ag.make_tools(proxy={}, timeout=1)
    r1 = t["fetch"]("ftp://invalid.example/x")
    check("非法协议拒绝并给文本", "失败" in r1, r1)
    r2 = t["search"]("")
    check("空查询给文本不抛异常", "失败" in r2, r2)


def test_cluster():
    """v1.16.1：Agent 集群（多智能体协作）——提议/评审分工、驳回回喂整改、报告留痕。"""
    print("\n== 14. Agent 集群（多智能体协作，默认关闭） ==")
    # --- 单元：评审回复解析 / 评审提示词 ---
    check("_parse_rejects 正常解析",
          ag._parse_rejects('{"reject":[{"num":"3","reason":"无据"}]}') == {"3": "无据"})
    check("_parse_rejects 全通过 → 空 dict", ag._parse_rejects('{"reject":[]}') == {})
    check("_parse_rejects 坏回复 → None（按放行降级）",
          ag._parse_rejects("抱歉我无法评审") is None
          and ag._parse_rejects("") is None)
    rp = ag.build_review_prompt([("1", "卡西亚登场", "Carty appears")],
                                [{"num": "1", "new_zh": "卡提希娅登场"}])
    check("build_review_prompt 带原文 + 提案 + 参考行",
          "卡西亚登场" in rp and "卡提希娅登场" in rp and "Carty appears" in rp)

    with tempfile.TemporaryDirectory() as d:
        rows = "".join(
            f"{i}\r\n00:00:{i:02d},000 --> 00:00:{i:02d},900\r\n"
            "卡西亚登场\r\nCarty appears\r\n\r\n"
            for i in range(1, 7))
        src = os.path.join(d, "cl.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        kb = os.path.join(d, "kb.json")
        ag.run_script(PYTHON, SCRIPT, ["kb-export", "--json", "--out", kb], print)
        rules, _ex, _cn, _st = ag.build_rules(ag.json.loads(ag._read_text(kb)), "bi")
        propose = _fake_chat_factory(rules)
        members = [{"name": "提议A", "role": "calibrate"},
                   {"name": "提议B", "role": "calibrate"},
                   {"name": "评审R", "role": "review"}]

        def _prop_nums(prompt):
            seg = prompt.split("【待评审的改动提案】")[-1]
            return re.findall(r"^(\d+)\t", seg, re.M)

        # ① 首轮驳回一次 → 回喂整改 → 次轮放行
        seen = {"review": 0, "first": True}

        def chat_round1(prompt, system=None, max_tokens=8192):
            if system != ag.CLUSTER_REVIEW_SYSTEM:
                return propose(prompt, system, max_tokens)
            seen["review"] += 1
            nums = _prop_nums(prompt)
            if seen["first"]:
                seen["first"] = False
                return ag.json.dumps(
                    {"reject": [{"num": n, "reason": "缺依据"} for n in nums]},
                    ensure_ascii=False)
            return '{"reject":[]}'

        res = ag.calibrate(
            src, out=os.path.join(d, "cl1.srt"), report=os.path.join(d, "cl1.md"),
            script=SCRIPT, python=PYTHON, log=lambda m, level="dim": None,
            chat=propose, chat_for_member=lambda m: chat_round1, baseline=False,
            chunk_cues=3, workdir=os.path.join(d, "w1"),
            cluster={"enabled": True, "members": members, "rounds": 2})
        check("集群跑通（产物生成）", res["ok"], res.get("error", ""))
        check("集群统计：提议 2 / 评审 1 / 协作轮数 2",
              res["cluster"]["calibrate"] == 2 and res["cluster"]["review"] == 1
              and res["cluster"]["rounds"] == 2, str(res["cluster"]))
        check("首轮驳回触发整改往返（revised ≥ 1）",
              res["cluster"]["revised"] >= 1, str(res["cluster"]))
        check("整改后放行并采纳", res["ai_changes"] >= 1
              and res["cluster"]["reviewed"] >= 1, str(res["cluster"]))

        # ② 评审持续驳回 → 改动被丢弃并写进报告
        def chat_reject_all(prompt, system=None, max_tokens=8192):
            if system != ag.CLUSTER_REVIEW_SYSTEM:
                return propose(prompt, system, max_tokens)
            return ag.json.dumps(
                {"reject": [{"num": n, "reason": "始终无据"} for n in _prop_nums(prompt)]},
                ensure_ascii=False)

        res2 = ag.calibrate(
            src, out=os.path.join(d, "cl2.srt"), report=os.path.join(d, "cl2.md"),
            script=SCRIPT, python=PYTHON, log=lambda m, level="dim": None,
            chat=propose, chat_for_member=lambda m: chat_reject_all, baseline=False,
            chunk_cues=3, workdir=os.path.join(d, "w2"),
            cluster={"enabled": True, "members": members, "rounds": 1})
        check("评审持续驳回 → 改动被丢弃（rejected ≥ 1）",
              res2["cluster"]["rejected"] >= 1, str(res2["cluster"]))
        check("驳回写进报告（集群评审驳回）",
              "集群评审驳回" in ag._read_text(os.path.join(d, "cl2.md")))
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, res2["out"]], print)
        check("集群产物 verify 通过（时间轴/格式未动）",
              rc == 0 and "VERIFY OK" in out, out[-160:])

        # ③ 集群关闭：统计为空、行为与单智能体一致
        res3 = ag.calibrate(
            src, out=os.path.join(d, "cl3.srt"), script=SCRIPT, python=PYTHON,
            log=lambda m, level="dim": None, chat=propose, baseline=False,
            chunk_cues=3, workdir=os.path.join(d, "w3"))
        check("集群默认关闭（enabled=False，无评审成员）",
              res3["cluster"].get("enabled") is False
              and res3["cluster"].get("review") == 0, str(res3["cluster"]))


def test_orig_title():
    """v1.16.1：原始标题提取（视频信息.txt → 视频文件名 → 字幕名去噪）+ 提示词带入。"""
    print("\n== 15. 原始标题（改写新标题的参考基准） ==")
    with tempfile.TemporaryDirectory() as d0:
        # ⚠ read_original_title 会向上走 **3 层**目录找「*信息.txt / 视频文件名」，
        #   而 tempfile 的父目录是**共享的系统 Temp**——别的自检残留的 .mp4 会被
        #   当成片源标题（本组曾因此把 `npe_selftest_…_v` 当答案而误报 FAIL）。
        #   垫两层私有目录，让向上查找止步于本自检自己的地盘（密闭化）。
        d = os.path.join(d0, "_iso_a", "_iso_b")
        os.makedirs(d)
        vdir = os.path.join(d, "某视频目录")
        os.makedirs(vdir)
        srt = os.path.join(vdir, "【字幕】某视频.en-谷歌翻译.srt")
        with open(srt, "w", encoding="utf-8", newline="") as f:
            f.write(SRT)
        check("① 无信息文件 → 字幕名去噪", ag.read_original_title(srt) == "某视频",
              ag.read_original_title(srt))
        with open(os.path.join(vdir, "正式标题.mp4"), "wb") as f:
            f.write(b"x")
        check("② 有视频文件 → 视频文件名",
              ag.read_original_title(srt) == "正式标题",
              ag.read_original_title(srt))
        with open(os.path.join(vdir, "视频信息.txt"), "w",
                  encoding="utf-8-sig") as f:
            f.write("视频信息\n" + "=" * 40 + "\n\n标题: 原视频的原始标题\n\n"
                    "简介:\n随便写点\n\n标签: a,b\n")
        check("③ 视频信息.txt 的「标题:」优先",
              ag.read_original_title(srt) == "原视频的原始标题",
              ag.read_original_title(srt))
        # 全角冒号 + 前后空白也要认
        with open(os.path.join(vdir, "视频信息.txt"), "w",
                  encoding="utf-8-sig") as f:
            f.write("标题　：　全角冒号的标题　\n")
        check("③b 容忍全角冒号/空白",
              ag.read_original_title(srt) == "全角冒号的标题",
              ag.read_original_title(srt))
        # v1.16.5 实测更正：该函数对「完全取不到元信息」的文件**回落到字幕名
        # 去噪**（不存在.srt → "不存在"），并非返回空串——原标签写反了，断言
        # `!= ""` 才是对的。此处只把标签改成与实际行为一致。
        check("③c 无任何元信息 → 回落到字幕名去噪（不抛异常）",
              ag.read_original_title(os.path.join(d, "不存在.srt")) != "",
              repr(ag.read_original_title(os.path.join(d, "不存在.srt"))))

    # 提示词：必须把原始标题作为「参考基准」喂进去，并要求改写而非照抄
    p = ag._meta_prompt("", "x.srt", "1\t甲\tA", [], 1, 10,
                        orig_title="原视频的原始标题")
    check("提示词带【原始标题】且要求参考改写、不照抄",
          "原视频的原始标题" in p and "不得原样返回" in p
          and "参考基准" in p)
    check("提示词要求 tag 只能来自字幕采样",
          "tag 只能来自【字幕采样】" in p)
    p2 = ag._meta_prompt("", "x.srt", "1\t甲\tA", [], 1, 10, orig_title="")
    check("无原始标题时提示词降级（完全依据字幕）", "未取到" in p2)


def test_candidates_deterministic():
    """2026-11-24：_candidates 只给最长匹配唯一结果，拦短键先行污染。

    缺陷复现：rules 里同时有长键「西吉兰机甲→隧铠机甲」与短键「西吉→西格莉卡」，
    旧版穷举替换顺序会生成「西吉兰机甲 → 西格莉卡兰机甲」（短键先替换后残留
    「兰机甲」），validate_change 误判 True。修复后短键拼接结果不在候选集。
    """
    print("\n== 16. 确定性候选（拦短键先行污染） ==")
    rules = [("西吉兰机甲", "隧铠机甲"), ("西吉兰", "西格莉卡"), ("西吉", "西格莉卡")]
    ok, why, _ = ag.validate_change("西吉兰机甲", "西格莉卡兰机甲", rules, [], set())
    check("短键先行拼接的伪官方名被拒绝", not ok, why)
    ok, why, _ = ag.validate_change("西吉兰机甲", "隧铠机甲", rules, [], set())
    check("最长匹配的唯一官方名仍被接受", ok, why)
    cands = ag._candidates("西吉兰机甲", rules)
    check("_candidates 恒为 {原文, 唯一最长匹配结果}",
          cands == {"西吉兰机甲", "隧铠机甲"}, str(sorted(cands)))
    # 无任何命中 → 候选集只有原文（旧版同样如此）
    check("无命中时只含原文", ag._candidates("今天天气不错", rules) == {"今天天气不错"})


def test_auto_style_route():
    """2026-11-24：规则命中 0 条的双语片自动改派 rewrite；显式 term 只强提示。"""
    print("\n== 17. hot==0 双语片自动改派 rewrite ==")
    with tempfile.TemporaryDirectory() as d:
        rows = "".join(
            f"{i}\r\n00:00:0{i},000 --> 00:00:0{i},900\r\n"
            "这是一句机翻腔很重的中文\r\nthis is a badly translated line\r\n\r\n"
            for i in range(1, 4))
        src = os.path.join(d, "auto.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        logs, prompts = [], []

        def chat(prompt, system=None, max_tokens=8192, **kw):
            if "【待校准条目" in prompt:
                prompts.append((system or "", prompt))
            return "[]"

        def log(m, level="dim"):
            logs.append(f"[{level}] {m}")

        res = ag.calibrate(src, out=os.path.join(d, "auto1.srt"),
                           report=os.path.join(d, "auto1.md"),
                           script=SCRIPT, python=PYTHON, log=log, chat=chat,
                           baseline=False)
        check("规则命中 0 条（前提成立）", res.get("rules_hot") == 0,
              str(res.get("rules_hot")))
        check("style=None 智能默认 → 自动改派 rewrite",
              res.get("style") == "rewrite" and res.get("style_auto_rewrite") is True,
              f"style={res.get('style')}")
        check("自动改派写入日志（说明原因）",
              any("自动改派 rewrite" in x for x in logs))
        check("系统提示词切换到 rewrite 版",
              bool(prompts) and "改写" in prompts[0][0], prompts[0][0][:30])
        check("报告记录风格自动改派", "风格自动改派" in ag._read_text(res["report"]))

        # 显式 term：不强制覆盖，但给强提示（result 与日志都要有）；
        # 同时验证 hot==0 的块级兜底：规则文本注入官方名全集（resume 空 KB 破解）。
        logs2, prompts2 = [], []

        def chat2(prompt, system=None, max_tokens=8192, **kw):
            if "【待校准条目" in prompt:
                prompts2.append(prompt)
            return "[]"

        res2 = ag.calibrate(src, out=os.path.join(d, "auto2.srt"),
                            report=os.path.join(d, "auto2.md"),
                            script=SCRIPT, python=PYTHON,
                            log=lambda m, level="dim": logs2.append(f"[{level}] {m}"),
                            chat=chat2, baseline=False, style="term")
        check("显式 term 不被自动覆盖", res2.get("style") == "term",
              str(res2.get("style")))
        check("显式 term + hot==0 → suggest_rewrite 强提示",
              res2.get("suggest_rewrite") is True
              and any("显式配置" in x for x in logs2),
              f"suggest={res2.get('suggest_rewrite')}")
        check("hot==0 块级注入官方名清单（resume 空 KB 不再空转）",
              bool(prompts2) and "知识库官方名清单" in prompts2[0],
              prompts2[0][prompts2[0].find("【术语知识库"):][:80]
              if prompts2 else "（无提示词）")
        fb_txt = ag.fallback_rules_text({"卡提希娅", "西格莉卡"}, "官方证据：卡提希娅")
        check("兜底规则含官方名与会话证据提示",
              "卡提希娅" in fb_txt and "已收集官方/维基来源证据" in fb_txt, fb_txt[:80])


def test_ref_modes_complete():
    """2026-11-24：wuwa-40ko/ign/pv/reveal 与 ak-arcaea 有参考行却不喂 = 盲替换。"""
    print("\n== 18. 参考行模式补全（wuwa-40* / ak-arcaea） ==")
    want = {"wuwa-40ko", "wuwa-40ign", "wuwa-40pv", "wuwa-40reveal", "ak-arcaea"}
    check("_REF_MODE_KEYS 覆盖补全的 5 个模式键",
          want <= set(ag._REF_MODE_KEYS), str(sorted(ag._REF_MODE_KEYS)))
    for f in ("--wuwa40ko", "--wuwa40ign", "--wuwa40pv", "--wuwa40reveal",
              "--mode ak-arcaea"):
        check(f"INCLUDE_REF_MODES 含 {f}", f in ag.INCLUDE_REF_MODES)
    with tempfile.TemporaryDirectory() as d:
        rows = ("1\r\n00:00:01,000 --> 00:00:02,000\r\n"
                "这是一句机翻腔很重的中文\r\nthis is a reference line\r\n\r\n")
        src = os.path.join(d, "refmode.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        prompts = []

        def chat(prompt, system=None, max_tokens=8192, **kw):
            if "【待校准条目" in prompt:
                prompts.append(prompt)
            return "[]"

        res = ag.calibrate(src, out=os.path.join(d, "refmode.out.srt"),
                           report=os.path.join(d, "refmode.md"),
                           mode_flag="--wuwa40reveal", script=SCRIPT,
                           python=PYTHON, log=lambda m, level="dim": None,
                           chat=chat, baseline=False, style="term")
        check("wuwa-40reveal 跑通", res.get("ok"), res.get("error", ""))
        check("wuwa-40reveal 提示词携带参考行（不再盲替换）",
              bool(prompts) and "this is a reference line" in prompts[0],
              (prompts[0][-160:] if prompts else "（无提示词）"))


def test_reject_remediation():
    """2026-11-24：普通 validate 拒绝回喂模型整改一次（每块限 1 次）。"""
    print("\n== 19. 拒绝整改回路（每块限 1 次） ==")
    with tempfile.TemporaryDirectory() as d:
        rows = ("1\r\n00:00:01,000 --> 00:00:02,000\r\n"
                "卡西亚登场\r\nCarty appears\r\n\r\n"
                "2\r\n00:00:03,000 --> 00:00:04,000\r\n"
                "少女与卡西亚同行\r\nCarty and the girl\r\n")
        src = os.path.join(d, "rej.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(rows)
        calls = []

        def chat(prompt, system=None, max_tokens=8192, **kw):
            if "【待校准条目" not in prompt:
                return "[]"
            calls.append(prompt)
            if len(calls) == 1:       # 首答：无依据的乱改 → 被 validate 拒绝
                return ag.json.dumps(
                    [{"num": "1", "new_zh": "我随便改了一句", "reason": "x"},
                     {"num": "2", "new_zh": "少女和那个女孩一起", "reason": "x"}],
                    ensure_ascii=False)
            # 整改答：按知识库给官方名
            return ag.json.dumps(
                [{"num": "1", "new_zh": "卡提希娅登场", "reason": "错形→官方名"},
                 {"num": "2", "new_zh": "少女与卡提希娅同行", "reason": "错形→官方名"}],
                ensure_ascii=False)

        res = ag.calibrate(src, out=os.path.join(d, "rej.out.srt"),
                           report=os.path.join(d, "rej.md"),
                           script=SCRIPT, python=PYTHON,
                           log=lambda m, level="dim": None, chat=chat,
                           baseline=False, style="term")
        check("整改后改动被采纳", res.get("ai_changes") == 2,
              f"ai_changes={res.get('ai_changes')}")
        check("待校准请求恰好 2 次（原答 + 整改，不循环）", len(calls) == 2,
              str(len(calls)))
        fb = calls[1] if len(calls) > 1 else ""
        check("整改请求列出被拒条目与原因",
              "未通过证据校验" in fb and "序号 1" in fb and "序号 2" in fb)
        check("整改请求带可执行整改要求（官方名完整形式）",
              "整改要求" in fb and "官方名" in fb)
        rc, out = ag.run_script(PYTHON, SCRIPT, ["verify", src, res["out"]], print)
        check("整改产物 verify 通过", rc == 0 and "VERIFY OK" in out, out[-160:])


def test_rules_fallback_warning():
    """2026-11-24：build_rules 退全量必须带 stats 标记，calibrate 显式告警。"""
    print("\n== 20. 规则退全量告警 ==")
    ents = [{"canonical": "甲", "variants": ["错甲"], "modes": ["bi"]}]
    _rules, _ex, _can, st = ag.build_rules(ents, "不存在的模式")
    check("退全量标记（fallback_all / 命中实体数）",
          st.get("fallback_all") is True and st.get("picked") == 0, str(st))
    ents10 = [{"canonical": f"官名{i}", "variants": [f"错形{i}"], "modes": ["bi"]}
              for i in range(10)]
    _r2, _e2, _c2, st2 = ag.build_rules(ents10, "bi")
    check("正常模式不误报", st2.get("fallback_all") is False
          and st2.get("picked") == 10, str(st2))

    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "fb.srt")
        with open(src, "w", encoding="utf-8", newline="") as f:
            f.write(SRT)
        _orig = ag.build_rules
        logs = []

        def patched(entities, mode_key, **kw):
            r, e, c, s = _orig(entities, mode_key, **kw)
            s["fallback_all"] = True
            s["picked"] = 3
            return r, e, c, s

        ag.build_rules = patched
        try:
            ag.calibrate(src, out=os.path.join(d, "fb.out.srt"),
                         report=os.path.join(d, "fb.md"),
                         script=SCRIPT, python=PYTHON,
                         log=lambda m, level="dim": logs.append(f"[{level}] {m}"),
                         chat=lambda *a, **k: "[]", baseline=False, style="term")
        finally:
            ag.build_rules = _orig
        hit = [x for x in logs if "退化为全量" in x]
        check("calibrate 显式告警（含模式与实体数）",
              bool(hit) and "模式 bi" in hit[0] and "3 个实体" in hit[0],
              hit[0] if hit else "（无告警）")


if __name__ == "__main__":
    print(f"脚本：{SCRIPT}\n解释器：{PYTHON}")
    test_parse_rebuild()
    test_rules_and_validate()
    test_verified_evidence_gate()
    test_split()
    test_end_to_end(use_baseline=True)
    test_end_to_end(use_baseline=False)
    test_long_and_rewrite()
    test_ref_line_protection()
    test_suggest_rewrite()
    test_v16_units()
    test_ask_block_retry_feedback()
    test_concurrency_equivalence()
    test_ckpt_resume()
    test_meta_dossier()
    test_tag_priority()
    test_web_tool_loop()
    test_cluster()
    test_orig_title()
    test_candidates_deterministic()
    test_auto_style_route()
    test_ref_modes_complete()
    test_reject_remediation()
    test_rules_fallback_warning()
    print("\n" + ("全部通过 ✅" if not FAILED else f"失败 {len(FAILED)} 项 ❌：{FAILED}"))
    sys.exit(1 if FAILED else 0)
