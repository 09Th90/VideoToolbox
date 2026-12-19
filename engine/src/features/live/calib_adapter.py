# -*- coding: utf-8 -*-
# @version 4.26.0
"""术语校准适配层：直连项目一 ``calib_core`` 真源。

旧项目二动态 import ``subtitle_calib_merged.py`` 生成物，2026-11-22 子键化
重构后该生成物一度落后真源，``_check_registry_consistency()`` 抛 ``SystemExit``
（``except Exception`` 接不住）导致字幕线程直接断。本适配层改为：

* 直接 ``import calib_core``，不再依赖任何生成物/绝对路径；
* 旧模式键（``akja`` / ``endobi`` / ``pgren`` / ``ja`` / ``ko``）先经
  ``normalize_mode`` 归一，避免查表为空而静默不校准；
* 表按模式编译一次并缓存；``bi`` 模式额外合并 ``WORD_MAP``（对齐上游主流程）；
* 任何失败都降级为直通，绝不阻断字幕产出。

2026-12-11 实时字幕「输出前粗校」补齐：
* ``calibrate_pair(main, sub)`` 同时看原文/译文两行：中文行套术语表 +
  ``CONTEXT_MAP``（以另一语言行为锚，和 CLI ``--bi`` 同口径）+ ``WORD_MAP``；
  外文行套 ``EN_ASR_SPLIT_FIXES`` + ``EN_LINE_TERM_FIXES``（仅 ``bi`` 模式）；
* 单行 ``calibrate(text)`` 保留给旧调用方，中文行同口径、纯外文行只做 ASR 断词
  /英文术语修正，不再直接跳过。
"""
from __future__ import annotations

import threading

#: UI 展示用；值必须是 ``calib_core._MODE_TERM_TABLE`` 的键或可归一旧键。
MODE_LABELS: tuple[tuple[str, str], ...] = (
    ("bi", "中英双语"),
    ("ak", "明日方舟"),
    ("ak-ja", "明日方舟（日）"),
    ("ak-ko", "明日方舟（韩）"),
    ("endo", "终末地"),
    ("endo-bi", "终末地双语"),
    ("endo-ja", "终末地（日）"),
    ("endo-ko", "终末地（韩）"),
    ("wwoc", "综合手游OST"),
    ("wuwa-ja", "鸣潮（日）"),
    ("wuwa-ko", "鸣潮（韩）"),
    ("pgr-en", "战双（英）"),
    ("pgr-ja", "战双（日）"),
    ("ff14", "FF14"),
    ("ffrs", "FFRS"),
    ("pkm", "宝可梦"),
    ("react", "React"),
    ("zho", "纯中文"),
)


class Calibrator:
    def __init__(self, mode: str = "", enabled: bool = True,
                 extra_terms: dict | None = None):
        self.mode = mode or ""
        self.enabled = bool(enabled)
        self._extra = dict(extra_terms or {})
        self._core = None
        self._compiled: dict[str, tuple] = {}
        self._term_table: tuple | None = None
        self._ctx_table: list | None = None
        self._word_pairs: list[tuple[str, str]] | None = None
        self._enfix: tuple | None = None
        self._extra_pairs: tuple | None = None
        self._lock = threading.RLock()
        self.error = ""
        self.available = False
        self.last_mode = ""
        self.pair_calls = 0
        self.pair_changes = 0

    # ------------------------------------------------------------------ load
    def _load(self) -> bool:
        if self._core is not None:
            return self.available
        try:
            import calib_core as core  # noqa: PLC0415 —— 惰性，避免页面构建即加载 33 张表
            required = ("TABLES", "_MODE_TERM_TABLE", "_MODE_CTX_TABLE",
                        "_compile_map", "_replace_report", "_is_chinese_line",
                        "_ref_for_match", "EN_LINE_TERM_FIXES")
            missing = [n for n in required if not hasattr(core, n)]
            if missing:
                raise RuntimeError("missing symbols: " + ", ".join(missing))
            self._core = core
            self.available = True
            self.error = ""
        except Exception as e:  # noqa: BLE001
            self.error = f"calib_core load failed: {e!r}"
            self.available = False
        return self.available

    @staticmethod
    def _normalize(mode: str) -> str:
        try:
            from calib_core.data.modes import normalize_mode  # noqa: PLC0415
            return normalize_mode(mode)
        except Exception:  # noqa: BLE001
            return (mode or "").strip().lower()

    def set_mode(self, mode: str) -> None:
        with self._lock:
            self.mode = mode or ""
            self.last_mode = ""          # 让 ctx / WORD_MAP / fix-en 分支按新模式重算

    # ------------------------------------------------------------------ 编译
    def _prepare_locked(self) -> bool:
        """按当前模式编译术语/语境/英文修正表（调用方已持锁）。"""
        if not self._load():
            return False
        core = self._core
        assert core is not None
        mode = self._normalize(self.mode)
        table_name = core._MODE_TERM_TABLE.get(mode)
        if not table_name:
            self.last_mode = ""
            return False
        if table_name not in self._compiled:
            mapping = dict(core.TABLES.get(table_name, {}))
            mapping.update(self._extra)       # 用户补充词，所有模式生效
            self._compiled[table_name] = core._compile_map(mapping)
        self._term_table = self._compiled[table_name]
        if self._extra_pairs is None and self._extra:
            self._extra_pairs = core._compile_map(self._extra)
        if self.last_mode != mode:
            ctx_name = core._MODE_CTX_TABLE.get(mode, "")
            ctx = None
            if ctx_name:
                attr = ("_CONTEXT_COMPILED" if ctx_name == "CONTEXT_MAP"
                        else f"_{ctx_name}_COMPILED")
                ctx = getattr(core, attr, None)
            self._ctx_table = ctx
            if mode == "bi" and hasattr(core, "WORD_MAP"):
                self._word_pairs = sorted(
                    core.WORD_MAP.items(), key=lambda kv: len(kv[0]), reverse=True)
            else:
                self._word_pairs = None
            if mode == "bi" and hasattr(core, "EN_LINE_TERM_FIXES"):
                self._enfix = core._compile_map(core.EN_LINE_TERM_FIXES)
            else:
                self._enfix = None
            self.last_mode = mode
        return True

    # ------------------------------------------------------------------ 单行（旧接口）
    def calibrate(self, text: str) -> str:
        """单行粗校：中文行套术语+语境（无锚），外文行只做 ASR/英文修正。"""
        if not text or not self.enabled or not self.mode:
            return text
        with self._lock:
            if not self._prepare_locked():
                return text
            core = self._core
            assert core is not None
            try:
                if core._is_chinese_line(text):
                    return self._calib_zh(text, "")
                return self._fix_en(text)
            except Exception as e:  # noqa: BLE001
                self.error = f"calib replace failed: {e!r}"
                return text

    # ------------------------------------------------------------------ 双语对（实时出口）
    def calibrate_pair(self, main: str, sub: str) -> tuple[str, str]:
        """输出前对「译文/原文」双语对做一次粗校，返回同序 (main, sub)。

        - 只有一行含中文：英文/外文行先做 ASR 断词+英文术语修正，再用它作
          ``CONTEXT_MAP`` 的语境锚去修中文行（与 CLI ``--bi`` 同口径）；
        - 两行都含中文：各自只做术语+WORD_MAP，不用另一行做锚（避免中文锚误命中）；
        - 两行都不含中文：只修外文行，绝不把英文名改成中文。
        """
        a = main or ""
        b = sub or ""
        if not a and not b:
            return a, b
        if not self.enabled or not self.mode:
            return a, b
        with self._lock:
            if not self._prepare_locked():
                return a, b
            core = self._core
            assert core is not None
            try:
                a_zh = bool(a) and core._is_chinese_line(a)
                b_zh = bool(b) and core._is_chinese_line(b)
                if a_zh and b_zh:
                    a2, b2 = self._calib_zh(a, ""), self._calib_zh(b, "")
                elif a_zh:
                    b2 = self._fix_en(b)
                    a2 = self._calib_zh(a, b2)
                elif b_zh:
                    a2 = self._fix_en(a)
                    b2 = self._calib_zh(b, a2)
                else:
                    a2, b2 = self._fix_en(a), self._fix_en(b)
                self.pair_calls += 1
                if a2 != a or b2 != b:
                    self.pair_changes += 1
                return a2, b2
            except Exception as e:  # noqa: BLE001
                self.error = f"calib pair failed: {e!r}"
                return a, b

    # ------------------------------------------------------------------ 内部
    def _calib_zh(self, text: str, anchor: str) -> str:
        """中文行：术语表 → CONTEXT_MAP（外文行作锚）→ WORD_MAP。"""
        core = self._core
        assert core is not None
        pairs, charset = self._term_table or ((), frozenset())
        out = core._replace_report(text, pairs, charset, {}) if pairs else text
        if self._ctx_table and anchor:
            try:
                from calib_core.mention import ctx_apply  # noqa: PLC0415
                out, _used, _blocked = ctx_apply(out, self._ctx_table, anchor)
            except Exception:  # noqa: BLE001 —— 语境层失败不影响术语层
                for crx, wrong, right in self._ctx_table:
                    if wrong in out and crx.search(anchor):
                        out = core._ctx_replace(out, wrong, right)
        if self._word_pairs:
            out = self._absorb_replace(out, self._word_pairs)
        return out

    def _fix_en(self, text: str) -> str:
        """外文行：ASR 断词/粘连修正 + EN_LINE_TERM_FIXES + 用户补充词（仅 bi）。"""
        if not text:
            return text
        core = self._core
        assert core is not None
        out = core._ref_for_match(text) if self._enfix else text
        if self._enfix:
            pairs, charset = self._enfix
            out = core._replace_report(out, pairs, charset, {})
        if self._extra_pairs:
            pairs, charset = self._extra_pairs
            out = core._replace_report(out, pairs, charset, {})
        return out

    @staticmethod
    def _absorb_replace(text: str, pairs: list[tuple[str, str]]) -> str:
        """长键优先替换，并吸收替换值后缀与原文后续的重叠。

        上游 WORD_MAP 的键不含语境后缀（「暴跌」→「下落攻击」），朴素 replace
        会把「暴跌攻击」变成「下落攻击攻击」；命中键后若紧跟的文本恰为替换值
        的后缀，则一并吸收。
        """
        charset = frozenset("".join(k for k, _ in pairs))
        if charset.isdisjoint(text):
            return text
        for k, v in pairs:
            start = 0
            while True:
                i = text.find(k, start)
                if i < 0:
                    break
                j = i + len(k)
                absorb = 0
                for n in range(min(len(v), len(text) - j), 0, -1):
                    if v.endswith(text[j:j + n]):
                        absorb = n
                        break
                text = text[:i] + v + text[j + absorb:]
                start = i + len(v)
        return text

    def stats(self) -> dict:
        return {"enabled": self.enabled, "mode": self.mode,
                "normalized": self.last_mode,
                "available": self.available,
                "tables_compiled": len(self._compiled),
                "ctx": bool(self._ctx_table),
                "enfix": bool(self._enfix),
                "pair_calls": self.pair_calls,
                "pair_changes": self.pair_changes,
                "error": self.error}
