# -*- coding: utf-8 -*-
"""字幕编辑页的纯逻辑层：SRT 读写、时间换算、编辑操作、撤销栈。

与界面完全解耦（本模块**不 import Qt**），便于 `_selftest_*` 直接测试。

设计取舍
--------
1. **时间一律用 int 毫秒**。mpv 的 `time-pos` 是 float（实测出现
   `25.400000000000002` 这种值），一旦反复加减就会累积漂移；内部只存 int，
   仅在展示时格式化。
2. **解码口径与校准链路一致**：复用 `subtitle_calib_merged.py` 的
   `TEXT_ENCODINGS` 策略（BOM 优先 → utf-8 → gb18030 → big5 → shift_jis →
   latin-1），**写出统一 UTF-8**，并**按原样保留 BOM 与 CRLF**。
   该逻辑在此内建一份：编辑器跑在主程序 exe 内，不能假设
   `subtitle_calib_merged.py` 一定存在于磁盘。
3. **撤销用整档快照**。字幕文件通常几百 KB，快照比 diff 简单可靠得多，
   也不会出现"编辑后 diff 无法还原"的经典 bug。
4. 编辑操作**只改内存**，由调用方决定何时落盘（避免误写用户文件）。
"""
import copy
import re
from dataclasses import dataclass, field

# =============================================================
# 0. 统一解码（与 subtitle_calib_merged.py 保持同口径，改动需两边同步）
# =============================================================
TEXT_ENCODINGS = ("utf-8-sig", "utf-8", "gb18030", "big5", "shift_jis", "latin-1")


def decode_any(data, encodings=TEXT_ENCODINGS):
    """把任意字节流解码成文本（永不抛异常）。"""
    if isinstance(data, str):
        return data
    if not data:
        return ""
    if data[:4] in (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff"):
        try:
            return data.decode("utf-32")
        except UnicodeDecodeError:
            pass
    elif data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    if data[:3] == b"\xef\xbb\xbf":
        try:
            return data.decode("utf-8-sig")
        except UnicodeDecodeError:
            pass
    for enc in encodings:
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", "replace")


# =============================================================
# 1. 时间换算
# =============================================================
def ms_to_srt(ms):
    """int 毫秒 -> `HH:MM:SS,mmm`（负数按 0 处理）。"""
    ms = max(0, int(ms))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, milli = divmod(rem, 1000)
    return "%02d:%02d:%02d,%03d" % (h, m, s, milli)


def ms_to_clock(ms):
    """int 毫秒 -> `MM:SS.mmm`（打轴时读时间用，省掉小时位更省眼睛）。"""
    ms = max(0, int(ms))
    h, rem = divmod(ms, 3600000)
    m, rem = divmod(rem, 60000)
    s, milli = divmod(rem, 1000)
    if h:
        return "%d:%02d:%02d.%03d" % (h, m, s, milli)
    return "%02d:%02d.%03d" % (m, s, milli)


def clock_to_ms(text):
    """`[HH:]MM:SS[.,]mmm` / `SS[.,]mmm` -> int 毫秒；失败返回 None。

    供"手动输入时间"用，允许只写秒（如 `12.5`）。
    """
    if text is None:
        return None
    t = str(text).strip().replace(",", ".")
    if not t:
        return None
    if ":" not in t:
        try:
            return max(0, int(round(float(t) * 1000)))
        except ValueError:
            return None
    parts = t.split(":")
    if len(parts) > 3:
        return None
    try:
        sec = float(parts[-1])
        minutes = int(parts[-2]) if len(parts) >= 2 else 0
        hours = int(parts[-3]) if len(parts) >= 3 else 0
    except ValueError:
        return None
    return max(0, int(round(((hours * 60 + minutes) * 60 + sec) * 1000)))


_TS = r"(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})"
_TIME_LINE_RE = re.compile(r"^\s*" + _TS + r"\s*-->\s*" + _TS + r"\s*(?:X1:.*)?$")


def _ts_to_ms(m):
    """把 _TS 的 4 个捕获组换算成毫秒。"""
    h = int(m.group(1) or 0)
    mi = int(m.group(2))
    s = int(m.group(3))
    frac = m.group(4)
    milli = int(frac.ljust(3, "0")[:3])
    return ((h * 60 + mi) * 60 + s) * 1000 + milli


def _looks_like_ass(text):
    """按内容识别 ASS/SSA（比扩展名可靠——用户常把 ASS 内容存成 .srt）。

    `Dialogue:` 必须在**行首**：放宽到任意位置会把正文含 "dialogue:" 的
    SRT 误判成 ASS，导致整份 0 条。
    """
    t = str(text)[:4000].lower()
    if "[script info]" in t or "[v4+ styles]" in t or "[v4 styles]" in t:
        return True
    return re.search(r"^dialogue:", t, re.M) is not None


def _ass_strip_text(s):
    """ASS Dialogue 文本 → Cue 正文。

    · 剥掉全部覆盖标签 `{\\i1}` `{\\pos(x,y)}` `{\\an8}`（样式交给面板）；
    · 硬换行 `\\N` / 软换行 `\\n` → LF（Cue 内部约定）；
    · 不换行空格 `\\h` → 空格。
    """
    s = re.sub(r"\{[^{}]*\}", "", str(s))
    s = s.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ")
    return s.strip()


# =============================================================
# 2. 数据模型
# =============================================================
@dataclass
class Cue:
    """一条字幕。`start`/`end` 为 int 毫秒，`text` 内部用 LF 换行。

    `speaker`（v1.15.9）：说话人标签，形如 `说话人1`；空串 = 无归属。
    SRT 没有独立的说话人字段，因此**以正文行首 `[说话人N] ` 前缀承载**：
    解析时把前缀剥离进本字段、写出时再拼回，带前缀的 SRT 进出一致；
    同时 `text` 里只剩纯台词，彩色渲染与翻译锚定才拿得到干净正文。
    """

    start: int
    end: int
    text: str = ""
    speaker: str = ""

    @property
    def duration(self):
        return max(0, self.end - self.start)

    def clone(self):
        return Cue(self.start, self.end, self.text, self.speaker)

    def overlaps(self, other):
        return self.start < other.end and other.start < self.end


@dataclass
class SubtitleDoc:
    """一份字幕文档 + 写出所需的原始风格信息。"""

    cues: list = field(default_factory=list)
    newline: str = "\r\n"        # 原样保留（项目一贯要求）
    has_bom: bool = False
    src_encoding: str = "utf-8"  # 仅用于界面提示，写出统一 UTF-8
    path: str = ""

    # ---------- 读 ----------
    def load_bytes(self, data, path=""):
        """从字节流解析。返回 (成功解析条数, 跳过的可疑行数)。"""
        text = decode_any(data)
        self.has_bom = data[:3] == b"\xef\xbb\xbf" or data[:2] in (b"\xff\xfe", b"\xfe\xff")
        self.newline = "\r\n" if "\r\n" in text else "\n"
        self.src_encoding = _sniff_encoding(data)
        self.path = path
        return self.parse(text)

    def load_file(self, path):
        with open(path, "rb") as fh:
            return self.load_bytes(fh.read(), path)

    def parse(self, text):
        """宽松解析 SRT / ASS / SSA 文本。

        SRT 容错点：序号可缺/可错、时间分隔符 `,` 或 `.`、小时位可省、
        多余空行、文本行数不定（含空行也并入上一条，直到遇到下一条时间行）。
        ASS/SSA 走 `parse_ass`（`Dialogue:` 行，样式信息不保留）。
        """
        # ⚠️ 换行规范化要连**冗余 CR** 一起处理：`\r\r\n`（CR CR LF）常见于
        #    老工具导出或手工编辑过的字幕。只做 `\r\n→\n` + `\r→\n` 会把它拆成
        #    **两个**换行，多出来的空行让「纯数字行紧跟时间行 = 下一条序号」的
        #    判断失准，下一条的序号就被并进上一条正文（表现为字幕里多个数字）。
        text = re.sub(r"\r+\n", "\n", text).replace("\r", "\n")
        lines = text.split("\n")
        self.cues = []
        if _looks_like_ass(text):
            return self.parse_ass(lines)
        skipped = 0
        i = 0
        n = len(lines)
        while i < n:
            line = lines[i]
            m = _TIME_LINE_RE.match(line)
            if not m:
                if line.strip():
                    skipped += 1
                i += 1
                continue
            start = _ts_to_ms(m)
            end = _ts_to_ms(_second_ts(m))
            i += 1
            body = []
            while i < n:
                nxt = lines[i]
                if _TIME_LINE_RE.match(nxt):
                    break
                # 纯数字行若其后紧跟时间行，视作下一条的序号，不当正文
                if (nxt.strip().isdigit() and i + 1 < n
                        and _TIME_LINE_RE.match(lines[i + 1])):
                    break
                body.append(nxt)
                i += 1
            while body and not body[-1].strip():
                body.pop()
            # 行首 `[说话人N] ` 前缀剥离进 speaker 字段：text 里只留纯台词，
            # 彩色渲染 / 翻译锚定拿到的是干净正文；dump() 再拼回去，进出对称。
            spk, pure = split_speaker_prefix("\n".join(body))
            self.cues.append(Cue(start, max(start, end), pure, spk))
        return len(self.cues), skipped

    def parse_ass(self, lines):
        """解析 ASS/SSA 的 `Dialogue:` 行为 Cue。

        Dialogue 字段：Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,
        Effect,Text —— Text 从第 10 段起且**可含逗号**，必须 split(",", 9)。
        样式信息（Style / 覆盖标签 / 边距）不保留：本页导出 ASS 用右侧
        面板的样式（见 SubtitleEditPage.export_subtitle）。

        说话人（v1.15.9）：优先取 `Name` 列（render_ass 把 `说话人N` 写在
        这里）；Name 为空再回退解析正文行首 `[说话人N] ` 前缀，兼容手工
        标注的字幕。取到后正文里的前缀会被剥掉，与 SRT 路径同一口径。

        skipped 只统计「以 Dialogue: 开头但解析失败」的行——段落头、
        字段定义等 ASS 固有结构不算错误；空文本 Dialogue 保留（打轴时
        常先建空条再填词，与「插入」行为一致）。
        """
        skipped = 0
        for line in lines:
            if not line.startswith("Dialogue:"):
                continue
            parts = line.split(",", 9)
            if len(parts) < 10:
                skipped += 1
                continue
            start = clock_to_ms(parts[1])
            end = clock_to_ms(parts[2])
            if start is None or end is None:
                skipped += 1
                continue
            body = _ass_strip_text(parts[9])
            spk = str(parts[4] or "").strip()
            if not spk:
                spk, body = split_speaker_prefix(body)
            self.cues.append(Cue(min(start, end), max(start, end), body, spk))
        return len(self.cues), skipped

    # ---------- 写 ----------
    def dump(self):
        """写出标准 SRT 文本（UTF-8；BOM 与换行按原样）。

        有说话人的条目在正文前补回 `[说话人N] ` 前缀（SRT 无独立字段，
        前缀是它唯一的承载方式），保证「读进来什么形态、写出去什么形态」。
        """
        blocks = []
        for idx, c in enumerate(self.cues, 1):
            body = speaker_prefix(getattr(c, "speaker", "")) + (c.text or "")
            blocks.append("%d\n%s --> %s\n%s" % (
                idx, ms_to_srt(c.start), ms_to_srt(c.end), body))
        body = "\n\n".join(blocks)
        if body:
            body += "\n"
        return body

    def to_bytes(self):
        """写出字节流：保留原 BOM 与否。"""
        text = self.dump().replace("\n", self.newline)
        data = text.encode("utf-8")
        if self.has_bom:
            data = b"\xef\xbb\xbf" + data
        return data

    def save_file(self, path):
        with open(path, "wb") as fh:
            fh.write(self.to_bytes())
        self.path = path

    # ---------- 查询 ----------
    def index_at(self, ms):
        """返回覆盖该时刻的 cue 下标；没有则返回 -1。"""
        for i, c in enumerate(self.cues):
            if c.start <= ms < c.end:
                return i
        return -1

    def nearest_index(self, ms):
        """返回时间上最近的 cue 下标（打轴"切句"用，永不返回 -1，除非空）。"""
        if not self.cues:
            return -1
        best, best_d = 0, None
        for i, c in enumerate(self.cues):
            d = 0 if c.start <= ms <= c.end else min(abs(c.start - ms), abs(c.end - ms))
            if best_d is None or d < best_d:
                best, best_d = i, d
        return best

    def overlaps_count(self):
        return sum(1 for a, b in zip(self.cues, self.cues[1:]) if a.end > b.start)

    def total_chars(self):
        return sum(len(c.text) for c in self.cues)

    def snapshot(self):
        return copy.deepcopy(self.cues)

    def restore(self, snap):
        self.cues = copy.deepcopy(snap)


def _second_ts(m):
    """从时间行匹配里取出"结束时间"的 4 个组，拼成与 _ts_to_ms 同构的对象。"""
    return _FakeMatch(m.group(5), m.group(6), m.group(7), m.group(8))


class _FakeMatch:
    __slots__ = ("_g",)

    def __init__(self, a, b, c, d):
        self._g = (a, b, c, d)

    def group(self, i):
        return self._g[i - 1]


def _sniff_encoding(data):
    """猜出原编码名，仅用于界面显示（不参与写出）。"""
    if data[:3] == b"\xef\xbb\xbf":
        return "utf-8-sig"
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return "utf-16"
    for enc in ("utf-8", "gb18030", "big5", "shift_jis"):
        try:
            data.decode(enc)
            return enc
        except UnicodeDecodeError:
            continue
    return "latin-1"


# =============================================================
# 3. 编辑操作（原地修改 SubtitleDoc.cues）
# =============================================================
MIN_DURATION_MS = 40      # 一帧（25fps）；低于此值的 cue 视为无效


def shift_cues(cues, indices, delta_ms, keep_order=True):
    """把指定 cue 整体平移 delta_ms（负值提前）。返回实际平移量。"""
    if not indices:
        return 0
    sel = [cues[i] for i in indices if 0 <= i < len(cues)]
    if not sel:
        return 0
    # 不允许把任何一条推成负数起点：必要时整体削减位移
    lo = min(c.start for c in sel)
    if lo + delta_ms < 0:
        delta_ms = -lo
    if delta_ms == 0:
        return 0
    for c in sel:
        c.start += delta_ms
        c.end += delta_ms
    if keep_order:
        sort_cues(cues)
    return delta_ms


def shift_all(cues, delta_ms):
    """整轨平移，等价于全部选中。"""
    return shift_cues(cues, list(range(len(cues))), delta_ms, keep_order=False)


def set_boundary(cues, index, which, ms):
    """设置第 index 条的起点或终点（`which` 取 'start'/'end'）。"""
    if not (0 <= index < len(cues)):
        return False
    c = cues[index]
    ms = max(0, int(ms))
    if which == "start":
        if ms >= c.end:
            ms = max(0, c.end - MIN_DURATION_MS)
        c.start = ms
    else:
        if ms <= c.start:
            ms = c.start + MIN_DURATION_MS
        c.end = ms
    return True


def split_cue(cues, index, at_ms, min_dur=MIN_DURATION_MS):
    """在 at_ms 处把一条切成两条；不满足最小长度则返回 False。"""
    if not (0 <= index < len(cues)):
        return False
    c = cues[index]
    at_ms = int(at_ms)
    if at_ms - c.start < min_dur or c.end - at_ms < min_dur:
        return False
    # v1.16.5 修复：拆出的两条都须保留 speaker——此前 tail 丢标签，拆分后
    # 下半条说话人归属丢失（导出按说话人分轨 / 说话人统计会漏）。
    tail = Cue(at_ms, c.end, c.text, c.speaker)
    c.end = at_ms
    cues.insert(index + 1, tail)
    return True


def merge_cues(cues, indices, sep=" "):
    """合并若干条为一条（取并集范围，文本用 sep 连接）；返回新下标。"""
    idxs = sorted(set(i for i in indices if 0 <= i < len(cues)))
    if len(idxs) < 2:
        return idxs[0] if idxs else -1
    group = [cues[i] for i in idxs]
    start = min(c.start for c in group)
    end = max(c.end for c in group)
    text = sep.join(c.text.strip() for c in group if c.text.strip())
    # v1.16.5 修复：合并条保留 speaker——组内标签一致则沿用，不一致则清空
    # （此前一律丢标签，合并后说话人归属丢失）。
    _spks = {str(getattr(c, "speaker", "") or "").strip() for c in group}
    spk = _spks.pop() if len(_spks) == 1 else ""
    for i in reversed(idxs):
        del cues[i]
    cues.insert(idxs[0], Cue(start, end, text, spk))
    return idxs[0]


def delete_cues(cues, indices):
    """删除若干条；返回删除条数。"""
    idxs = sorted(set(i for i in indices if 0 <= i < len(cues)), reverse=True)
    for i in idxs:
        del cues[i]
    return len(idxs)


def insert_cue(cues, at_ms, duration_ms=1500, text=""):
    """在 at_ms 插入一条空白字幕；返回新下标。"""
    at_ms = max(0, int(at_ms))
    cue = Cue(at_ms, at_ms + max(MIN_DURATION_MS, int(duration_ms)), text)
    pos = len(cues)
    for i, c in enumerate(cues):
        if c.start > at_ms:
            pos = i
            break
    cues.insert(pos, cue)
    return pos


def sort_cues(cues):
    """按起点稳定排序（保持内容行顺序，避免"看似没动却全乱"）。"""
    cues.sort(key=lambda c: (c.start, c.end))


def fix_overlaps(cues, gap_ms=1):
    """消除相邻重叠：把前一条的终点截到后一条起点之前。返回修正条数。"""
    fixed = 0
    for a, b in zip(cues, cues[1:]):
        if a.end > b.start:
            new_end = max(a.start + MIN_DURATION_MS, b.start - gap_ms)
            if new_end < a.end:
                a.end = new_end
                fixed += 1
    return fixed


def clamp_zero_length(cues, min_dur=MIN_DURATION_MS):
    """把零长/倒挂的 cue 拉直成最短时长。返回修正条数。"""
    fixed = 0
    for c in cues:
        if c.end - c.start < min_dur:
            c.end = c.start + min_dur
            fixed += 1
    return fixed


def renumber(cues):
    """重排为「从 0 开始、彼此不重叠、首尾相接的空隙保留」的连续编号。

    这里只做排序（序号在写出时按顺序生成），保留函数是为了让界面上的
    「重编号」动作有明确语义：抵消用户手工排序造成的乱序。
    """
    sort_cues(cues)
    return len(cues)


def stats(cues):
    """汇总统计，供界面状态栏显示。"""
    if not cues:
        return {"count": 0, "chars": 0, "duration": 0, "overlaps": 0, "zero": 0}
    return {
        "count": len(cues),
        "chars": sum(len(c.text) for c in cues),
        "duration": max(c.end for c in cues) - min(c.start for c in cues),
        "overlaps": sum(1 for a, b in zip(cues, cues[1:]) if a.end > b.start),
        "zero": sum(1 for c in cues if c.end - c.start < MIN_DURATION_MS),
    }


# =============================================================
# 4. 撤销栈（整档快照）
# =============================================================
class UndoStack:
    """基于整档快照的撤销/重做。

    每次"原子编辑"前 push 一份当前 cues；undo 时把栈顶换回当前并推入 redo。
    深度默认 100：一份 3000 条字幕的快照约几百 KB，100 层完全可接受。
    """

    def __init__(self, depth=100):
        self.depth = depth
        self._undo = []
        self._redo = []
        self.label = ""

    def push(self, cues, label="", snapshot=None):
        """压入一份撤销快照。

        `snapshot` 为 None 时取 `cues` 当前状态的深拷贝；传入 snapshot 用于
        「改动已经发生、但快照必须是改动之前」的场景（典型是时间轴拖拽：
        控件边拖边改 cue，只能在拖拽开始前先把快照存下来）。
        """
        self._undo.append((copy.deepcopy(cues) if snapshot is None else snapshot, label))
        if len(self._undo) > self.depth:
            self._undo.pop(0)
        self._redo.clear()
        self.label = label

    def can_undo(self):
        return bool(self._undo)

    def can_redo(self):
        return bool(self._redo)

    def undo(self, cues):
        """返回 (新 cues, 动作名)；无可撤销则返回 (None, "")。"""
        if not self._undo:
            return None, ""
        snap, label = self._undo.pop()
        self._redo.append((copy.deepcopy(cues), label))
        return snap, label

    def redo(self, cues):
        if not self._redo:
            return None, ""
        snap, label = self._redo.pop()
        self._undo.append((copy.deepcopy(cues), label))
        return snap, label

    def clear(self):
        self._undo.clear()
        self._redo.clear()


# =============================================================
# 5. 画面字幕预览：cues -> ASS（交给 libmpv / libass 在画面上渲染）
# =============================================================
# 为什么是 ASS 而不是"用 Qt 画一层浮层"：编辑页的播放器是**原生子窗口**
# （`MPV(wid=hwnd)`），Qt 控件在 Windows 上永远盖不到它上面——浮层会被画面
# 整个吃掉。唯一能"透明地浮在画面上"的办法就是让 mpv 自己渲染：
# libass 把字幕画在视频帧之上，天然透明、逐帧精确，而且**不需要重新编码**。
# 改一个字只需重新生成这段文本再 `sub-reload`，用户的 .srt 文件不受影响。
#
# 样式字段与界面上的「字幕样式」区一一对应；任何一项变化都整份重新生成
# （ASS 头只有几百字节，重生成比增量改简单，且不会残留旧值）。
ASS_DEFAULT_STYLE = {
    "font": "Microsoft YaHei",
    "size": 46,              # 按 PlayResY 计的字号
    "color": "#FFFFFF",      # 主色（正文）
    "outline_color": "#000000",
    "outline": 2,            # 描边宽度
    "shadow": 0,
    "bold": False,
    "italic": False,
    "underline": False,
    "strikeout": False,
    "alignment": 2,          # 小键盘布局：2 = 底部居中
    "margin_v": 40,          # 距画面下沿的边距
    # v1.13.2：左右边距提到样式里（此前硬编码 10）。画面字幕层支持拖动改水平
    # 位置，走的就是「就地切对齐 + 这一对边距」，所以必须可配。
    "margin_l": 10,
    "margin_r": 10,
    # --- v1.13.4：属性面板复刻剪映时新增，对应 ASS Style 行的同名字段 ---
    "scale_x": 100,          # 横向缩放（ScaleX，100 = 原始）
    "scale_y": 100,          # 纵向缩放（ScaleY）
    "spacing": 0,            # 字间距（Spacing）
    "border_style": 1,       # 1 = 描边+阴影，3 = 不透明底框（ASS 的 BorderStyle）
    "back_color": "#000000",  # 背景 / 阴影色（BackColour）
    # --- v1.14.2：自由位置（画面上拖动 / 把手缩放后写入，按 PlayRes 1080 坐标）---
    # 两者都有值时**覆盖** alignment + margin 的定位规则（对应 ASS 的 \pos）；
    # 任一为空则仍走对齐规则。属性面板点一次对齐 = 清掉它，回到规则模式。
    "pos_x": None,
    "pos_y": None,
}

ASS_PLAY_RES = (1920, 1080)  # 参考分辨率；libass 会按实际画面等比缩放


# =============================================================
# 说话人（speaker / diarization）支持
# =============================================================
#: 说话人标记形态：行首 `[说话人N] `（与引擎 ASR_SPEAKER_PREFIX 同形）。
#: 容错多余空白与全角方括号，老字幕/手工标注都能认。
_SPEAKER_PREFIX_RE = re.compile(r"^\s*[\[［]\s*说话人\s*(\d+)\s*[\]］]\s*")

#: 说话人配色板（B 站 / YouTube 风格彩色多人字幕）——按出场顺序取色、循环使用。
#: 挑的都是深底浅底都看得清的高饱和色，与默认白色正文明显区分。
SPEAKER_PALETTE = (
    "#4FC3F7",  # 天蓝
    "#FFD54F",  # 琥珀
    "#81C784",  # 草绿
    "#FF8A80",  # 珊瑚红
    "#BA68C8",  # 紫罗兰
    "#4DD0E1",  # 青
    "#FFB74D",  # 橙
    "#F06292",  # 粉
    "#AED581",  # 黄绿
    "#90A4AE",  # 蓝灰
    "#FFDE00",  # 字幕黄
    "#00F5FF",  # 赛博青
    "#69F0AE",  # 薄荷绿
    "#FF619D",  # 桃红
    "#D580FF",  # 亮紫
    "#F9F3C4",  # 奶黄
)


def split_speaker_prefix(text):
    """把 `[说话人2] 台词` 拆成 (说话人标签, 纯台词)。

    没有标记时返回 `("", 原文)`。标签统一成 `说话人N` 形态（去方括号），
    便于当字典键、当 ASS 的 Name、以及给翻译做锚点。
    """
    t = str(text or "")
    m = _SPEAKER_PREFIX_RE.match(t)
    if not m:
        return "", t
    return "说话人" + m.group(1), t[m.end():]


def speaker_prefix(label):
    """`说话人2` -> `[说话人2] `（写回 SRT / 正文用）；空标签返回空串。"""
    lab = str(label or "").strip()
    return "[%s] " % lab if lab else ""


def cue_speakers(cues):
    """按**首次出场顺序**返回 cues 里出现过的说话人标签（去重、跳过空串）。"""
    seen = []
    for c in cues or []:
        spk = str(getattr(c, "speaker", "") or "").strip()
        if spk and spk not in seen:
            seen.append(spk)
    return seen


def speaker_color_map(speakers):
    """说话人 -> 颜色。按传入顺序（一般 = 首次出场顺序）循环取 SPEAKER_PALETTE。

    预览层（SubtitleStage）与 ASS 导出共用这一份映射，保证「画面上看到的
    颜色」和「导出文件里的颜色」严格一致——两边各算一份迟早会对不上。
    """
    out = {}
    for spk in speakers or []:
        key = str(spk or "").strip()
        if key and key not in out:
            out[key] = SPEAKER_PALETTE[len(out) % len(SPEAKER_PALETTE)]
    return out


def split_by_speaker(cues):
    """按说话人拆成多条**独立轨**：`[(说话人标签, [cue, ...]), ...]`。

    顺序 = 首次出场顺序；无说话人标记的条目归到 `""` 轨，且永远排在最后。
    每条轨各自保留原始时间轴，可直接独立打轴 / 翻译 / 渲染 / 导出。
    """
    order, groups = [], {}
    for c in cues or []:
        spk = str(getattr(c, "speaker", "") or "").strip()
        if spk not in groups:
            groups[spk] = []
            order.append(spk)
        groups[spk].append(c)
    if "" in groups:                    # 无归属轨排最后（有归属的才是主体）
        order.remove("")
        order.append("")
    return [(s, groups[s]) for s in order]


def speaker_stats(cues):
    """逐人统计：`[(说话人标签, 条数, 总时长ms, 字数), ...]`（按出场顺序）。

    供「逐人分析」用——谁说得最多、每人讲了多少字一眼可见；也便于据此
    分配 TTS 声线（说得多的优先给更贴合的声线）。
    """
    stats, idx = [], {}
    for c in cues or []:
        spk = str(getattr(c, "speaker", "") or "").strip()
        if spk not in idx:
            idx[spk] = len(stats)
            stats.append([spk, 0, 0, 0])
        row = stats[idx[spk]]
        row[1] += 1
        row[2] += max(0, int(c.end) - int(c.start))
        row[3] += len(str(getattr(c, "text", "") or ""))
    return [tuple(r) for r in stats]


def speaker_voice_map(speakers, voices):
    """给每个说话人分配一条 TTS 声线（配音用）：`{说话人: 声线id}`。

    `voices` 是候选声线 id 列表，按出场顺序循环分配——这正是"要配音必须
    知道哪句归哪个角色、才能分配声线"的最小实现。传空列表返回空字典。
    """
    vs = [str(v) for v in (voices or []) if str(v or "").strip()]
    if not vs:
        return {}
    out = {}
    for spk in speakers or []:
        key = str(spk or "").strip()
        if key and key not in out:
            out[key] = vs[len(out) % len(vs)]
    return out


def ms_to_ass(ms):
    """int 毫秒 -> `H:MM:SS.cc`（ASS 用**厘秒**，四舍五入避免系统性截断误差）。"""
    cs = (max(0, int(round(float(ms)))) + 5) // 10
    s, cs = divmod(cs, 100)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return "%d:%02d:%02d.%02d" % (h, m, s, cs)


def ass_escape(text):
    """转义进 ASS 正文：`\\` `{` `}` 是控制字符，换行写成 `\\N`。"""
    t = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    t = t.replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}")
    return t.replace("\n", "\\N")


def _ass_color(css, alpha=0):
    """`#RRGGBB` / `#RGB` / `#RRGGBBAA` -> ASS 的 `&HAABBGGRR`。

    ASS 是 BGR 序；alpha 0 = 不透明（255 = 全透明），与 CSS 的 AA（FF=不透明）
    相反，所以 8 位色取反：ASS_alpha = 255 - css_alpha。非法值回落白色（容错路径）。
    """
    h = str(css or "#FFFFFF").strip().lstrip("#")
    if len(h) == 3 and all(ch in "0123456789abcdefABCDEF" for ch in h):
        h = "".join(ch * 2 for ch in h)
    a = max(0, min(255, int(alpha)))
    if len(h) == 8 and all(ch in "0123456789abcdefABCDEF" for ch in h):
        a = 255 - int(h[6:8], 16)
        h = h[:6]
    if len(h) != 6 or any(ch not in "0123456789abcdefABCDEF" for ch in h):
        h = "FFFFFF"
    r, g, b = h[0:2], h[2:4], h[4:6]
    return "&H%02X%s%s%s" % (a, b.upper(), g.upper(), r.upper())


def ass_color_to_css(value):
    """ASS 颜色（`&HAABBGGRR` / `&HBBGGRR` / `HBBGGRR`）-> CSS `#RRGGBB`；非法返回 None。

    只取 RGB，丢弃 alpha（AssStyle 三个颜色键都是 6 位 hex）。
    """
    m = re.match(r"^&?[Hh]([0-9a-fA-F]{1,8})&?$", str(value or "").strip())
    if not m:
        return None
    hexv = m.group(1).upper().rjust(8, "0")
    bb, gg, rr = hexv[2:4], hexv[4:6], hexv[6:8]
    return "#" + rr + gg + bb


def parse_ass_style(text):
    """从 ASS/SSA 文本的 `[V4+ Styles]` 里提取样式 -> AssStyle 同名字段字典。

    选取顺序：名为 `Default` 的 Style → Dialogue 里引用最多的 Style → 第一条。
    `&HAABBGGRR` 转 `#RRGGBB`；字段缺项 / 非法时回落 `ASS_DEFAULT_STYLE`。
    返回 21 键齐全的字典（pos_x / pos_y 保持 None）。没有可识别的 Style 返回 None。
    """
    fmt = None
    styles = {}
    order = []
    usage = {}
    in_styles = False
    for raw in str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            in_styles = bool(re.match(r"^\[V4\+?\s*Styles\]$", line, re.I))
            fmt = None
            continue
        low = line.lower()
        if low.startswith("dialogue:"):
            parts = line.split(",", 9)
            if len(parts) >= 4:
                name = parts[3].strip()
                usage[name] = usage.get(name, 0) + 1
            continue
        if not in_styles:
            continue
        if low.startswith("format:"):
            fmt = [p.strip().lower() for p in line.split(":", 1)[1].split(",")]
            continue
        if not fmt or not low.startswith("style:"):
            continue
        vals = [p.strip() for p in line.split(":", 1)[1].split(",")]
        row = {}
        for i, key in enumerate(fmt):
            if i < len(vals):
                row[key] = vals[i]
        name = (vals[0] if vals else "").strip()
        if name:
            styles[name] = row
            order.append(name)
    if not styles:
        return None
    pick = None
    for name in order:
        if name.lower() == "default":
            pick = name
            break
    if pick is None:
        ranked = sorted(order, key=lambda n: (-usage.get(n, 0), order.index(n)))
        pick = ranked[0]
    row = styles[pick]

    def _int(key, default):
        v = row.get(key, "")
        try:
            return int(round(float(v)))
        except (TypeError, ValueError):
            return default

    def _flag(key):
        v = str(row.get(key, "") or "").strip()
        try:
            return int(round(float(v))) != 0
        except ValueError:
            return False

    def _color(key, default):
        c = ass_color_to_css(row.get(key))
        return c if c else default

    d = ASS_DEFAULT_STYLE
    st = dict(d)
    font = str(row.get("fontname", "") or "").strip()
    if font:
        st["font"] = font
    size = _int("fontsize", d["size"])
    st["size"] = size if size > 0 else d["size"]
    st["color"] = _color("primarycolour", d["color"])
    st["outline_color"] = _color("outlinecolour", d["outline_color"])
    st["back_color"] = _color("backcolour", d["back_color"])
    st["bold"] = _flag("bold")
    st["italic"] = _flag("italic")
    st["underline"] = _flag("underline")
    st["strikeout"] = _flag("strikeout")
    st["scale_x"] = max(1, _int("scalex", d["scale_x"]))
    st["scale_y"] = max(1, _int("scaley", d["scale_y"]))
    st["spacing"] = _int("spacing", d["spacing"])
    bs = _int("borderstyle", d["border_style"])
    st["border_style"] = 3 if bs == 3 else 1
    st["outline"] = max(0, _int("outline", d["outline"]))
    st["shadow"] = max(0, _int("shadow", d["shadow"]))
    align = _int("alignment", d["alignment"])
    st["alignment"] = align if 1 <= align <= 9 else d["alignment"]
    st["margin_l"] = max(0, _int("marginl", d["margin_l"]))
    st["margin_r"] = max(0, _int("marginr", d["margin_r"]))
    st["margin_v"] = max(0, _int("marginv", d["margin_v"]))
    st["pos_x"] = None
    st["pos_y"] = None
    return st


def _ass_num(value, default=0):
    """格式化 ASS 数值：整数不带小数点，小数保留最多 2 位并去尾零。"""
    try:
        n = float(default if value is None else value)
    except (TypeError, ValueError):
        n = float(default)
    if n != n or n in (float("inf"), float("-inf")):
        n = float(default)
    rounded = round(n, 2)
    if abs(rounded - round(rounded)) < 1e-6:
        return "%d" % int(round(rounded))
    return ("%.2f" % rounded).rstrip("0").rstrip(".")


def _ass_style_line(name, color, st):
    """按样式字典生成一条 `Style:` 行。

    字段顺序必须与 `render_ass` 里 Format 行严格一致（共 23 项）：
      Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour,
      BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing,
      Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR,
      MarginV, Encoding
    抽成函数是为了给「每个说话人一条 Style」复用——否则那段格式串要抄 N 遍。
    """
    return ("Style: %s,%s,%s,%s,&H000000FF,%s,%s,%d,%d,%d,%d,%s,%s,%s,0,%d,%s,%s,%d,%d,%d,%d,1" % (
        name,
        st["font"],
        _ass_num(st.get("size"), 46),
        _ass_color(color),
        _ass_color(st.get("outline_color", "#000000")),
        _ass_color(st.get("back_color", "#000000")),     # BackColour
        1 if st.get("bold") else 0,
        1 if st.get("italic") else 0,
        1 if st.get("underline") else 0,
        1 if st.get("strikeout") else 0,
        _ass_num(st.get("scale_x"), 100),
        _ass_num(st.get("scale_y"), 100),
        _ass_num(st.get("spacing"), 0),
        int(st.get("border_style", 1)),
        _ass_num(st.get("outline"), 2),
        _ass_num(st.get("shadow"), 0),
        int(st.get("alignment", 2)),
        int(st.get("margin_l", 10)),
        int(st.get("margin_r", 10)),
        int(st.get("margin_v", 40)),
    ))


def _ass_style_with_defaults(style):
    """AssStyle 字典 -> 键齐全的渲染样式（None 值不覆盖默认）。"""
    st = dict(ASS_DEFAULT_STYLE)
    if style:
        for k, v in style.items():
            if v is not None:
                st[k] = v
    try:
        st["font"] = str(st["font"]).replace(",", " ")   # 逗号会截断 Style 行
    except Exception:  # noqa: BLE001
        st["font"] = "Microsoft YaHei"
    return st


def _ass_danmaku_styles(st):
    """由轨道基础样式派生弹幕 / SuperChat 样式（每条轨道各自一份）。

    字号直接取轨道样式的 size：导入弹幕时服务端已把默认样式收敛到 36，
    之后用户在弹幕轨上把字号调大 / 调小都应生效，不再被硬上限截断。
    outline / shadow 允许显式设为 0（如「无样式」预设），仅在缺失 / None 时回落默认。
    """
    dm_font_size = max(16, int(round(float(st.get("size", 32) or 32))))
    raw_outline = st.get("outline")
    raw_shadow = st.get("shadow")
    dm_outline = 2.0 if raw_outline is None else max(0.0, float(raw_outline))
    dm_shadow = 1.0 if raw_shadow is None else max(0.0, float(raw_shadow))
    dm_st = dict(st)
    dm_st["size"] = dm_font_size
    dm_st["alignment"] = 7
    dm_st["outline"] = dm_outline
    dm_st["shadow"] = dm_shadow
    dm_st["outline_color"] = st.get("outline_color") or "#101010"
    sc_st = dict(dm_st)
    sc_st["size"] = dm_font_size + 4
    sc_st["bold"] = True
    sc_st["outline"] = max(2.2, dm_outline) if dm_outline > 0 else 0.0
    sc_st["shadow"] = max(1.0, dm_shadow) if dm_shadow > 0 else 0.0
    sc_st["alignment"] = 8
    return dm_st, sc_st


def render_ass_tracks(tracks, play_res=ASS_PLAY_RES):
    """多轨渲染：每条轨道（cues + 自己的 style）生成独立 ASS Style。

    `tracks` 为 [{"cues": [Cue, ...], "style": dict | None}, ...]。
    单轨时 Style 命名与旧版逐字一致（Default / Spk1 / Danmaku / SuperChat）；
    多轨时按轨道加前缀（T1 / T1Spk1 / T1Danmaku / T1SuperChat、T2 ...），
    让弹幕与字幕、字幕与字幕各自按自己的样式渲染，互不覆盖。
    """
    lanes = []
    for item in (tracks or []):
        if isinstance(item, dict):
            raw_cues = item.get("cues") or []
            raw_style = item.get("style")
        else:
            raw_cues, raw_style = item
        cues = list(raw_cues or [])
        st = _ass_style_with_defaults(raw_style)
        all_speakers = cue_speakers(cues)
        normal_speakers = [s for s in all_speakers if s not in ("弹幕", "SuperChat")]
        colors = speaker_color_map(normal_speakers)
        has_dm = any(
            str(getattr(c, "speaker", "") or "").strip() in ("弹幕", "SuperChat")
            for c in cues
        )
        lanes.append({"cues": cues, "st": st, "colors": colors, "has_dm": has_dm})
    if not lanes:
        lanes.append({"cues": [], "st": _ass_style_with_defaults(None),
                      "colors": {}, "has_dm": False})

    multi = len(lanes) > 1
    w, h = play_res
    style_lines = []
    for idx, lane in enumerate(lanes):
        st = lane["st"]
        base_color = str(st.get("color", "#FFFFFF") or "#FFFFFF").strip()
        # 只有「多说话人 (>=2) 且仍为默认纯白主色」时才自动套用调色板分色；
        # 单说话人或用户已选择预设主色时，尊重轨道预设 color，避免覆盖预设样式。
        use_palette = len(lane["colors"]) >= 2 and base_color.upper() == "#FFFFFF"
        prefix = "T%d" % (idx + 1) if multi else ""
        default_name = prefix or "Default"
        lane["default_name"] = default_name
        lane["spk_names"] = {
            spk: "%sSpk%d" % (prefix, i + 1) for i, spk in enumerate(lane["colors"])
        }
        style_lines.append(_ass_style_line(default_name, base_color, st))
        for spk, pal_color in lane["colors"].items():   # 每个说话人一条 Style（按出场顺序）
            eff_color = pal_color if use_palette else base_color
            style_lines.append(_ass_style_line(lane["spk_names"][spk], eff_color, st))
        if lane["has_dm"]:
            dm_st, sc_st = _ass_danmaku_styles(st)
            lane["dm_font"] = int(dm_st["size"])
            lane["dm_name"] = "%sDanmaku" % prefix
            lane["sc_name"] = "%sSuperChat" % prefix
            style_lines.append(_ass_style_line(lane["dm_name"], base_color, dm_st))
            style_lines.append(_ass_style_line(lane["sc_name"], "#FFD700", sc_st))
        else:
            lane["dm_font"] = 0
            lane["dm_name"] = "Danmaku"
            lane["sc_name"] = "SuperChat"

    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        "PlayResX: %d" % int(w),
        "PlayResY: %d" % int(h),
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "YCbCr Matrix: TV.709",
        "",
        "[V4+ Styles]",
        ("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
         "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, "
         "ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
         "MarginL, MarginR, MarginV, Encoding"),
        *style_lines,
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    dm_lanes = [ln for ln in lanes if ln["has_dm"]]
    if dm_lanes:
        import unicodedata
        max_dm_font = max(ln["dm_font"] for ln in dm_lanes)
        # 自动检测是否存在双语多行弹幕（如「上原下中」），对应抬高轨道间距
        def _normalize_dm_text(text_str):
            raw = str(text_str or "").replace("\r\n", "\n").replace("\r", "\n")
            if "\n" not in raw:
                m = re.match(r"^(.*?)\s*[|｜]\s*(.+)$", raw)
                if m:
                    left, right = m.group(1).strip(), m.group(2).strip()
                    if left and right and re.search(r"[\u4e00-\u9fff]", right):
                        raw = left + "\n" + right
            return raw

        max_lines = 1
        for ln in dm_lanes:
            for c in ln["cues"]:
                if str(getattr(c, "speaker", "") or "").strip() == "弹幕":
                    norm_text = _normalize_dm_text(getattr(c, "text", ""))
                    cnt = len([x for x in norm_text.split("\n") if x.strip()])
                    if cnt > max_lines:
                        max_lines = cnt
        line_h = int(max_dm_font * 1.18)
        lane_h = max(line_h * min(max_lines, 3) + 12, 46)
        scroll_top = 128 if any(
            str(getattr(c, "speaker", "") or "").strip() == "SuperChat"
            for ln in dm_lanes for c in ln["cues"]
        ) else 24
        bottom_reserved = 120
        num_lanes = max(1, (int(h) - bottom_reserved - scroll_top) // lane_h)
        speed = 240.0
        gap = 56.0
        max_delay = 3.0
        lane_free = [0.0] * num_lanes
        super_free = [0.0] * 2
        # 弹幕模式下禁用自动换行（WrapStyle: 2），避免滚动途中因像素宽差突然折行跳变
        for idx, hdr in enumerate(lines):
            if hdr == "WrapStyle: 0":
                lines[idx] = "WrapStyle: 2"
                break

        def _est_width(text_str, font_sz):
            best = 0.0
            for ln_text in str(text_str or "").split("\n"):
                tw = 0.0
                for ch in ln_text:
                    if ch == " ":
                        tw += font_sz * 0.30
                    elif unicodedata.east_asian_width(ch) in ("W", "F"):
                        tw += font_sz * 1.00
                    elif ch.isupper():
                        tw += font_sz * 0.62
                    else:
                        tw += font_sz * 0.50
                if tw > best:
                    best = tw
            return best

        def _bilingual_dm_body(escaped_body, font_sz):
            parts = escaped_body.split("\\N")
            if len(parts) < 2:
                return escaped_body
            top_sz = max(14, int(round(font_sz * 0.76)))
            # 不写死 \c&HE8E8E8& / \c&HFFFFFF&，避免覆盖用户设置的字幕颜色；
            # 仅通过字号与轻度透明（\1a&H66&）拉开双语主次层次。
            return "{\\fs%d\\1a&H66&}%s\\N{\\fs%d\\1a&H00&}%s" % (
                top_sz, parts[0], font_sz, "\\N".join(parts[1:])
            )
    else:
        def _normalize_dm_text(text_str):
            return str(text_str or "")
        num_lanes = 1
        lane_h = 46
        scroll_top = 24
        lane_free = [0.0]
        super_free = [0.0] * 2

    events = []
    seq = 0
    for li, lane in enumerate(lanes):
        for c in lane["cues"]:
            raw_c_text = getattr(c, "text", "")
            spk_c = str(getattr(c, "speaker", "") or "").strip()
            if dm_lanes and spk_c == "弹幕":
                raw_c_text = _normalize_dm_text(raw_c_text)
            body = ass_escape(raw_c_text)
            if not body.strip():
                continue
            events.append((int(getattr(c, "start", 0)), seq, li, c, body, raw_c_text))
            seq += 1
    if multi:
        events.sort(key=lambda e: (e[0], e[1]))

    for _, __, li, c, body, raw_c_text in events:
        lane = lanes[li]
        st = lane["st"]
        spk = str(getattr(c, "speaker", "") or "").strip()
        if dm_lanes and spk == "SuperChat":
            t0 = max(0.0, float(c.start) / 1000.0)
            super_lane = 0 if super_free[0] <= super_free[1] else 1
            st_sec = max(t0, super_free[super_lane])
            dur = 6.0
            super_free[super_lane] = st_sec + dur + 0.4
            y = 18 + super_lane * (lane["dm_font"] * 2 + 16)
            lines.append("Dialogue: 1,%s,%s,%s,%s,0,0,0,,{\\an8\\pos(%.0f,%d)}%s" % (
                ms_to_ass(int(st_sec * 1000)), ms_to_ass(int((st_sec + dur) * 1000)),
                lane["sc_name"], spk, float(w) / 2.0, y, body))
            continue
        if dm_lanes and spk == "弹幕":
            t0 = max(0.0, float(c.start) / 1000.0)
            width = max(60.0, min(1280.0, _est_width(raw_c_text, lane["dm_font"])))
            lane_idx = min(range(num_lanes), key=lambda i: lane_free[i])
            st_sec = max(t0, lane_free[lane_idx])
            if st_sec - t0 > max_delay:
                continue
            dur = (float(w) + width) / speed
            lane_free[lane_idx] = st_sec + (width + gap) / speed
            y = scroll_top + lane_idx * lane_h
            lines.append("Dialogue: 0,%s,%s,%s,%s,0,0,0,,{\\an7\\blur0.4\\move(%.1f,%d,%.1f,%d)}%s" % (
                ms_to_ass(int(round(st_sec * 1000))), ms_to_ass(int(round((st_sec + dur) * 1000))),
                lane["dm_name"], spk, float(w), y, -width, y,
                _bilingual_dm_body(body, lane["dm_font"])))
            continue
        # 自由位置（v1.14.2）：\an7 让 \pos 的坐标成为**文字块左上角**，
        # 与画面预览层 SubtitleStage 的算法一致；没有 pos 就纯走样式定位。
        prefix = ""
        px, py = st.get("pos_x"), st.get("pos_y")
        if px is not None and py is not None:
            prefix = "{\\an7\\pos(%.0f,%.0f)}" % (float(px), float(py))
        lines.append("Dialogue: 0,%s,%s,%s,%s,0,0,0,,%s%s" % (
            ms_to_ass(c.start), ms_to_ass(c.end),
            lane["spk_names"].get(spk, lane["default_name"]), spk, prefix, body))
    lines.append("")
    return "\n".join(lines)


def render_ass(cues, style=None, play_res=ASS_PLAY_RES):
    """把 cues 渲染成一份完整 ASS 文本（供 `MpvPlayer.set_subtitles` 用）。

    纯函数：只读 cues 与样式，不碰源字幕文件，也不落任何媒体中间文件。
    空文本的条目会被跳过——预览是为了"看当前这句长什么样"，
    空条目在画面上本来就该是空的。

    彩色多人字幕（v1.15.9）：条目带 `speaker` 时，按出场顺序为每个说话人
    生成一条独立 Style（颜色取自 `SPEAKER_PALETTE`），Dialogue 引用对应
    Style、并把说话人标签写进 ASS 的 `Name` 列——导出即 B 站 / YouTube
    风格的彩色多人字幕；重新导入时说话人信息也能从 Name 列还原。
    无说话人的条目仍走 `Default`，与旧版行为完全一致。
    多轨版本（每轨独立样式）见 render_ass_tracks。
    """
    return render_ass_tracks([{"cues": cues, "style": style}], play_res)


def cues_signature(cues):
    """cues 的轻量指纹：用于判断「预览字幕是否需要重新生成」。

    播放头每 40ms 推一次，若每次都重建 ASS 再喂给 mpv 会平白烧 CPU；
    只有指纹变了才重生成。
    """
    h = 0
    for c in cues:
        h = (h * 1000003 + c.start * 31 + c.end) & 0xFFFFFFFFFFFF
        for ch in c.text:
            h = (h * 131 + ord(ch)) & 0xFFFFFFFFFFFF
    return h
