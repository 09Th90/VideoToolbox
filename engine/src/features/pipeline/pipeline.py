# -*- coding: utf-8 -*-
"""视频全流程流水线（引擎侧，v1.14.0 新增）：事件驱动的阶段状态机。

链接任务：填入链接 → 下载(原片+字幕+封面+信息) → 无字幕时语音转录 →
          字幕翻译(必应优先，谷歌兜底) → 字幕校准(脚本基线) →
          二次校准(AI 续跑) → 成品输出(写回原文件夹)
目录任务：下载目录里出现文件 → 下载完成判定 → (可选)智能合并 → 同上

调度原则
--------
* **事件驱动**：只有三类事件会触发评估——目录变更（registry 回调）、阶段完成、
  手动操作（重试 / 打开自动开关 / 点刷新 / 新建链接任务）。定时器只用于
  "发现文件"，绝不用于"推进阶段"。
* **多任务并发**：队列 FIFO，下载/合并、ASR、字幕翻译、字幕校准、发布素材、
  成品输出各自独立计数（默认 2/1/3/1/2/2，可配）；一个池满只挡住同池任务，
  不会占着别的池的空气槽。**单个 job 内部仍严格串行**（链上同一时刻只有
  一个阶段在跑，由 `_next_actionable` 保证），并行发生在 job 与 job 之间。
* **幂等**：状态持久化到 data\\pipeline_state.json（走 engine._atomic_write），
  重启后 DONE 的阶段直接跳过，RUNNING 重置为 READY；产物复用必须输入指纹一致。
* **失败隔离**：某阶段 FAILED 只停住该 job 的后续阶段，其它 job 照常推进。
* **线程铁律**：本模块不 import 任何 QtGui/QtWidgets；阶段执行体运行在后台线程，
  只通过回调/信号把结果交给上层（GUI 侧再投进 app.q）。

并发下的两条硬约束（历史 bug：多任务时流水线"卡住"不动）
--------------------------------------------------------
1. **执行槽必须在自己退出前释放**：`_run_stage` 的 finally 里先把 `(jid, key)`
   从 `_workers`/`_running` 摘掉，再补一次 `_pump()`。若像旧版那样在"线程还
   alive 时"就去泵，`_pump` 会以为槽位仍被占用而直接返回，队列里剩下的活
   永远没人拉 —— 表现为随机卡死（并发任务越多越容易命中）。
2. **只允许持锁期间登记/启动 worker**：`_pump` 在锁内完成"清理死线程 → 取队
   列 → 置 RUNNING → 建线程 → start"，否则未 start 的线程 `is_alive()` 为
   False，会被另一条 `_pump` 当成死线程清掉，导致并发上限失真。
"""

import json
import os
import re
import shutil
import subprocess
import sys
import hashlib
import threading
import time
import traceback

try:  # QtCore 可选
    from PySide6.QtCore import QObject, Signal
    _HAS_QT = True
except Exception:  # noqa: BLE001
    _HAS_QT = False
    QObject = object

    def Signal(*_a, **_k):  # noqa: N802
        return None

import video_toolbox as engine
from core.download.subtitles import rename_downloaded_subtitles
from core.shared.proc import kill_process_tree
from features.library.media_registry import KIND_BY_EXT as _KIND_BY_EXT
from features.pipeline.agent_host_client import (
    AgentHostClient,
    AgentHostRestarted,
    load_proposer,
    resolve_host_paths,
)
from features.pipeline import calib_progress as _calib_progress

# ---------- 状态与常量 ----------
WAITING, READY, RUNNING, DONE, FAILED, SKIPPED, CANCELLED = (
    "waiting", "ready", "running", "done", "failed", "skipped", "cancelled")
#: 终态集合（不会自动接续下一阶段，必须 retry 或重新添加才会复活）
TERMINAL = (DONE, SKIPPED, FAILED, CANCELLED)

STATE_VERSION = 3
STATE_FILE = os.path.join(engine.DATA_DIR, "pipeline_state.json")
WORK_ROOT = os.path.join(engine.DATA_DIR, "pipeline_work")
#: 下载完成判定：文件"大小 + mtime"稳定超过这么久才算落盘完毕
STABLE_SECS = 2.0
#: 校准脚本（与「字幕校准」页同一个，不另造）
CALIB_SCRIPT = os.path.join(engine.APP_DIR, "subtitle_calib_merged.py")

STAGE_DOWNLOAD, STAGE_MERGE, STAGE_TRANSCRIBE = "download", "merge", "transcribe"
STAGE_TRANSLATE, STAGE_CALIB1, STAGE_CALIB2 = "translate", "calib1", "calib2"
STAGE_PUBLISH = "publish"
STAGE_PACKAGE = "package"
STAGE_ORDER = [STAGE_DOWNLOAD, STAGE_MERGE, STAGE_TRANSCRIBE, STAGE_TRANSLATE,
               STAGE_CALIB1, STAGE_CALIB2, STAGE_PUBLISH, STAGE_PACKAGE]
STAGE_LABELS = {STAGE_DOWNLOAD: "下载", STAGE_MERGE: "智能合并",
                STAGE_TRANSCRIBE: "语音转录", STAGE_TRANSLATE: "字幕翻译",
                STAGE_CALIB1: "字幕校准", STAGE_CALIB2: "二次校准",
                STAGE_PUBLISH: "发布素材", STAGE_PACKAGE: "成品输出"}
#: 点击圆点跳转的功能页（MainWindow.page_by_key 的 key）
STAGE_JUMP = {STAGE_DOWNLOAD: "download", STAGE_MERGE: "merge",
              STAGE_TRANSCRIBE: "subtitle", STAGE_TRANSLATE: "subtitle",
              STAGE_CALIB1: "calib", STAGE_CALIB2: "calib",
              STAGE_PUBLISH: "publish", STAGE_PACKAGE: "library"}

#: 任务链：链接任务、目录监控任务、显式视频/音频/字幕任务
CHAIN_LINK = [STAGE_DOWNLOAD, STAGE_TRANSCRIBE, STAGE_TRANSLATE,
              STAGE_CALIB1, STAGE_CALIB2, STAGE_PUBLISH, STAGE_PACKAGE]
CHAIN_WATCH = [STAGE_DOWNLOAD, STAGE_MERGE, STAGE_TRANSLATE,
               STAGE_CALIB1, STAGE_CALIB2, STAGE_PUBLISH, STAGE_PACKAGE]
CHAIN_VIDEO = [STAGE_TRANSCRIBE, STAGE_TRANSLATE,
               STAGE_CALIB1, STAGE_CALIB2, STAGE_PUBLISH, STAGE_PACKAGE]
CHAIN_AUDIO = [STAGE_TRANSCRIBE, STAGE_TRANSLATE,
               STAGE_CALIB1, STAGE_CALIB2, STAGE_PUBLISH]
CHAIN_SUBTITLE = [STAGE_TRANSLATE, STAGE_CALIB1, STAGE_CALIB2, STAGE_PUBLISH]
_CHAIN_BY_KIND = {
    "link": CHAIN_LINK,
    "watch": CHAIN_WATCH,
    "video": CHAIN_VIDEO,
    "audio": CHAIN_AUDIO,
    "subtitle": CHAIN_SUBTITLE,
}

#: 显式输入识别（与 media_registry 同口径，额外接纳常见音频/字幕容器）
_INPUT_VIDEO_EXTS = set(engine.MERGE_VIDEO_EXTS) | {
    ".mp4", ".mkv", ".webm", ".mov", ".avi", ".flv", ".ts", ".m4v"}
_INPUT_AUDIO_EXTS = {
    ".mp3", ".m4a", ".wav", ".flac", ".aac", ".ogg", ".opus", ".weba", ".wma"}
_INPUT_SUBTITLE_EXTS = {".srt", ".ass", ".ssa", ".vtt"}
_INPUT_TEXT_EXTS = {".txt"}
_INPUT_SKIP_DIRS = {
    ".git", "__pycache__", "node_modules", "pipeline_work", "成品",
    "合成结果", "合成输出", "logs", "cache", ".cache"}

#: config.json 里的键
CFG_AUTO = "pipeline_auto"
CFG_AI = "pipeline_ai_calib"
CFG_WORKERS = "pipeline_workers"
CFG_ASR_WORKERS = "pipeline_asr_workers"
CFG_CALIB_WORKERS = "pipeline_calib_workers"
CFG_DOWNLOAD_WORKERS = "pipeline_download_workers"
CFG_PUBLISH_WORKERS = "pipeline_publish_workers"
CFG_OUTPUT_WORKERS = "pipeline_output_workers"

#: 并发执行槽：按阶段类别各自独立，互不抢占
DEFAULT_WORKERS = 3
DEFAULT_ASR_WORKERS = 1
DEFAULT_CALIB_WORKERS = 1
DEFAULT_DOWNLOAD_WORKERS = 2
DEFAULT_PUBLISH_WORKERS = 2
DEFAULT_OUTPUT_WORKERS = 2
MIN_WORKERS, MAX_WORKERS = 1, 8


class SkipStage(Exception):
    """阶段主动跳过（记录 reason，状态置 SKIPPED，不算失败）。

    no_content=True：因「这份字幕没有正文可处理」而跳过（空字幕 / 纯音乐无人声
    的转录产物）。任务终态据此把「已完成」改判「已跳过」——否则一条从头空到
    尾的链路的会被 all_done() 认成成功。
    """

    def __init__(self, reason, no_content=False):
        super().__init__(reason)
        self.no_content = bool(no_content)


def _safe_name(text, fallback="job"):
    s = re.sub(r'[\\/:*?"<>|]+', "_", str(text or "").strip())
    s = s.strip().strip(".") or fallback
    return s[:80]


def _fingerprint(paths, method=None):
    """输入文件指纹：文件名 → [大小, mtime]（用于判断旧产物还能不能用）。

    method（2026-11-25）：方法版本标记（如 "ai1"/"ai2"）。注入 "__method__" 键，
    使「同输入但换了校准方法」的旧产物指纹不匹配 → 强制重跑（一校由机械脚本改
    AI 后，旧 .calib.srt 不会被误复用）。None＝旧行为，其它阶段不受影响。
    """
    out = {}
    for p in paths or ():
        if not p or not isinstance(p, str):      # 无字幕时 sub 为 None
            continue
        try:
            st = os.stat(p)
            out[os.path.basename(p)] = [int(st.st_size), int(st.st_mtime)]
        except (OSError, TypeError, ValueError):
            out[str(p)] = None
    if method:
        out["__method__"] = method
    return out


def _reusable(out_path, srcs, method=None):
    """产物可复用：产物在 + 输入指纹与产出时一致。

    只判"文件在"会把换了源文件的旧产物当成现成结果（实测：换片重跑仍直接
    DONE），所以必须带输入指纹。
    """
    if not out_path or not os.path.isfile(out_path):
        return False
    meta = out_path + ".src.json"
    if not os.path.isfile(meta):
        return False
    try:
        return json.loads(engine.read_text_any(meta)) == _fingerprint(srcs, method)
    except Exception:  # noqa: BLE001
        return False


def _mark_reusable(out_path, srcs, method=None):
    try:
        engine.write_text_utf8(out_path + ".src.json",
                               json.dumps(_fingerprint(srcs, method), ensure_ascii=False))
    except OSError:
        pass


def _same_path(a, b):
    try:
        return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))
    except OSError:
        return False


def _file_fp(path):
    """文件指纹 "size:mtime"（用于「清空任务进度」后判断视频是否被换过）。

    取不到（文件不存在/被移走）时返回空串 —— 空串不代表"没变过"，调用方
    一律把空串当作"无法确认"，不据此隐藏任务。
    """
    try:
        st = os.stat(path)
        return "%d:%d" % (int(st.st_size), int(st.st_mtime))
    except (OSError, TypeError, ValueError):
        return ""


#: yt-dlp 单轨分片后缀：xxx.f251.webm / xxx.f137.mp4 / xxx.f251-2.webm
_FRAG_RE = re.compile(r"\.f\d+(?:-\d+)?$", re.I)


def _is_fragment_name(name):
    """文件名是否是 yt-dlp 的**下载中间产物**（单轨分片 / .temp / .part）。

    分片是「合并前」的素材，不是成品：`_sync_jobs` 拿它当 job.video 后，
    一旦「智能合并」把分片删掉，任务就会悬空成「失败：下载完成」。
    """
    stem, ext = os.path.splitext(str(name or ""))
    if ext.lower() in (".part", ".ytdl"):
        return True
    low = stem.lower()
    if low.endswith(".temp"):
        return True
    return bool(_FRAG_RE.search(low))


def _strip_frag_suffix(stem):
    """去掉分片/临时后缀：``xxx.f251-2`` / ``xxx.temp`` → ``xxx``。"""
    s = re.sub(r"\.temp$", "", str(stem or ""), flags=re.I)
    return _FRAG_RE.sub("", s)


def _finished_video_in(directory, name=""):
    """同目录的**成品**视频路径（排除分片/临时文件）；没有返回 ""。

    优先与 ``name`` 同名的（name 可能是 ``xxx.f251`` → 归一化后等于 ``xxx``），
    同分多个取体积最大的那个。用途：分片被合并删除后把 ``job.video`` 拉回
    成品，避免任务永远卡在「失败：下载完成」（实测 12 条误报全出自这里）。
    """
    if not directory:
        return ""
    try:
        names = os.listdir(directory)
    except OSError:
        return ""
    cands = []
    for n in names:
        if _is_fragment_name(n):
            continue
        if _KIND_BY_EXT.get(os.path.splitext(n)[1].lower()) != "video":
            continue
        p = os.path.join(directory, n)
        try:
            if os.path.isfile(p):
                cands.append(p)
        except OSError:
            continue
    if not cands:
        return ""
    want = _strip_frag_suffix(os.path.splitext(str(name or ""))[0]).lower()
    same = [p for p in cands
            if os.path.splitext(os.path.basename(p))[0].lower() == want]
    pool = same or cands
    try:
        pool.sort(key=os.path.getsize, reverse=True)
    except OSError:
        pass
    return pool[0]


def _heal_dangling_download(job, reason=""):
    """复位「因文件悬空而失败」的下载阶段（v1.16.2）。

    分片被「智能合并」删除后，``job.video`` 指向的分片不存在 → 下载阶段被判
    失败。两种收场都不是「下载失败」：成品还在同目录（回退到成品），或整个
    素材目录已被用户清理。无论哪种都必须复位，否则任务列表永远红着，点
    「重试」也只会再报一次同样的错。

    ⚠ 只认「视频文件不存在 / 为空」这类**路径悬空**错误；真正的下载失败
    （yt-dlp 退出码、网络错误）一律保留。
    """
    st = job.stages.get(STAGE_DOWNLOAD) or {}
    if st.get("state") != FAILED:
        return
    err = str(st.get("error") or "")
    # WinError 2 = 系统找不到指定的文件：拿悬空路径去起 ffmpeg/ffprobe 时的形态
    if ("视频文件不存在" not in err and "视频文件为空" not in err
            and "WinError 2" not in err):
        return
    base = reason or "原视频文件已不在（素材被移走或已清理）"
    # 原失败原因并进 reason 保留下来：这条失败**确实发生过**（多为站点风控），
    # 只是重试后成品已补齐，别把历史信息一并抹掉。
    st.update({"state": WAITING, "error": "",
               "reason": f"{base}｜原失败：{err[:120]}"})


# ============================ 阶段执行体 ============================
def _heal_skippable_calib2(job):
    """把「cue 表为空」造成的二次校准失败复位为「已跳过」（v1.16.2）。

    这类失败是**数据条件**（字幕里没有可校准的中文行，如纯韩文/英文轨），
    不是故障。新版 `_stage_calib2_run` 已改走 SkipStage，这里把历史状态一并
    修正，免得任务列表里长期挂着红条。
    """
    st = job.stages.get(STAGE_CALIB2) or {}
    if st.get("state") != FAILED:
        return
    if "cue 表为空" not in str(st.get("error") or ""):
        return
    st.update({"state": SKIPPED, "error": "",
               "reason": "无需二次校准：字幕没有可校准的中文行",
               "auto_skip": False, "no_content": True})


def _heal_no_content(job):
    """把「空字幕却记 done」的历史阶段复位为「已跳过」（无内容型）。

    纯音乐 / 无人声片子的转录产物是 0 字节 srt：旧版 calib1 照跑脚本产出一个
    空文件、package 照写一个 2 字节的 `【字幕】xxx.srt`，两段都记 DONE，任务
    列表显示「已完成」——实际一条字幕都没有。新版执行体已改为 SkipStage，
    这里把历史状态按**数据条件**复位（直接看产物有没有 cue，不认 reason
    字符串：旧 JSON 里根本没有 no_content 键）。
    """
    for key, reason in ((STAGE_CALIB1, "字幕为空，无内容可校准"),
                        (STAGE_PACKAGE, "无字幕内容可交付")):
        st = job.stages.get(key) or {}
        if st.get("state") != DONE:
            continue
        out = str(st.get("out") or "")
        if not out.lower().endswith(".srt") or not os.path.isfile(out):
            continue
        try:
            if _parse_srt_cues(engine.read_text_any(out)):
                continue          # 有正文：那是真完成，一个字节都不碰
        except Exception:  # noqa: BLE001 - 读不动就维持原状，别猜
            continue
        st.update({"state": SKIPPED, "error": "", "reason": reason,
                   "auto_skip": False, "no_content": True})


def _srt_has_cues(path):
    """安全检测 SRT 文件是否确实包含至少一条有效字幕块。"""
    if not path or not str(path).lower().endswith(".srt") or not os.path.isfile(path):
        return False
    try:
        return bool(_parse_srt_cues(engine.read_text_any(path)))
    except Exception:  # noqa: BLE001
        return False


def _reset_downstream_stages(job, after_key, states=None):
    """把 chain 中 ``after_key`` 之后的阶段复位为 WAITING（返回复位数量）。"""
    if not job.chain_contains(after_key):
        return 0
    idx = job.chain.index(after_key)
    reset_count = 0
    for key in job.chain[idx + 1:]:
        st = job.stages.get(key)
        if not st:
            continue
        if states is not None and st.get("state") not in states:
            continue
        st.update({"state": WAITING, "error": "", "reason": "",
                   "auto_skip": False, "no_content": False,
                   "recover": 0, "ts": time.time()})
        reset_count += 1
    return reset_count


def _heal_stale_no_content(job):
    """自愈「上游已有有效字幕，但下游仍停在旧的 no_content 跳过态」。

    典型故障（2026-12-21 实机）：`transcribe` 产出了 130KB 有效字幕（ts 更新），
    但此前某次运行已把 `translate / calib1 / calib2 / publish` 写成
    `skipped (no_content=True, auto_skip=False)`，`package` 也已 `done`——
    任务卡片长期误报「已跳过：字幕没有可翻译的正文」。
    另外修复 `publish` 因 AI 未启用而误标 `no_content=True` 的历史状态。
    """
    healed = False
    # 1) 历史 publish「AI 未启用」不属于无内容跳过
    pub_st = job.stages.get(STAGE_PUBLISH) or {}
    if (pub_st.get("state") == SKIPPED and pub_st.get("no_content")
            and "AI 未启用" in str(pub_st.get("reason") or "")):
        pub_st["no_content"] = False
        healed = True

    # 2) 上游已完成并产出有效 SRT，但下游还停在无内容跳过态 → 级联复位
    tr_st = job.stages.get(STAGE_TRANSLATE) or {}
    tr_out = str(tr_st.get("out") or "")
    ts_st = job.stages.get(STAGE_TRANSCRIBE) or {}
    ts_out = str(ts_st.get("out") or "")
    src_for_tr = _pick_source_srt(job, for_translate=True)
    has_src_for_tr = _srt_has_cues(src_for_tr)
    has_ts_srt = ts_st.get("state") == DONE and _srt_has_cues(ts_out)
    has_tr_srt = tr_st.get("state") == DONE and _srt_has_cues(tr_out)

    stale_from = None
    if tr_st.get("state") == SKIPPED and tr_st.get("no_content"):
        if has_src_for_tr or has_ts_srt:
            stale_from = STAGE_TRANSLATE
    c1_st = job.stages.get(STAGE_CALIB1) or {}
    if stale_from is None and c1_st.get("state") == SKIPPED and c1_st.get("no_content"):
        if has_tr_srt or has_ts_srt or _srt_has_cues(job.srt()):
            stale_from = STAGE_CALIB1
    if stale_from is not None and job.chain_contains(stale_from):
        idx = job.chain.index(stale_from)
        for key in job.chain[idx:]:
            st = job.stages.get(key)
            if not st or st.get("state") == RUNNING:
                continue
            st.update({"state": WAITING, "error": "", "reason": "",
                       "auto_skip": False, "no_content": False,
                       "recover": 0, "ts": time.time()})
            healed = True
    return healed


def _stage_download_ready(job, registry):
    """下载完成：链接任务有 URL 就绪（执行时真正去下载）；
    目录任务要求视频已落盘（连续两次观察内容未变 + 同目录无 .part）。"""
    if job.kind == "link":
        return bool(job.url)
    return bool(job.video) and registry.is_settled(job.video)


def _stage_download_run(job, ctx):
    if job.kind == "link":
        return _download_link_run(job, ctx)
    v = job.video
    if not v or not os.path.isfile(v):
        # 分片被「智能合并」删掉 → 同目录成品顶上（同步可能滞后一拍，再兜一次）
        fb = _finished_video_in(job.dir, job.name)
        if fb:
            v = job.video = fb
            job.name = os.path.splitext(os.path.basename(fb))[0]
            ctx.log(f"[下载完成] 原分片已不存在，改用同目录成品 "
                    f"{os.path.basename(fb)}")
        else:
            raise RuntimeError(
                "视频文件不存在" + (f"：{v}" if v else
                                "（该任务还没绑定视频文件，请确认素材已放进监控目录）"))
    if os.path.getsize(v) <= 0:
        raise RuntimeError(f"视频文件为空：{v}")
    ctx.log(f"[下载完成] {os.path.basename(v)} "
            f"({engine.format_size(os.path.getsize(v))})")
    return v


#: 视频是否自带音轨的探测缓存（path,size,mtime_ns → bool）
_AUDIO_CACHE = {}


def _video_has_audio(path):
    """视频容器里是否已有音频流（带缓存）。

    `probe_audio_codec` 失败返回空串——探测失败一律按“没有”处理，保持
    “缺音轨就等 m4a”的保守行为（自检 case_missing_audio_then_ready 钉住）。
    """
    try:
        st = os.stat(path)
        key = (os.path.abspath(path), st.st_size, st.st_mtime_ns)
    except (OSError, TypeError, ValueError):
        return False
    hit = _AUDIO_CACHE.get(key)
    if hit is not None:
        return hit
    try:
        _ffmpeg, ffprobe = engine.ensure_ffmpeg()
        codec = engine.probe_audio_codec(path, ffprobe)
    except Exception:  # noqa: BLE001
        codec = ""
    if len(_AUDIO_CACHE) > 512:
        _AUDIO_CACHE.clear()
    _AUDIO_CACHE[key] = bool(codec)
    return bool(codec)


def _stage_merge_ready(job, registry):
    """智能合并：有独立音轨配对就用；视频已自带音轨则无需合并。

    真正无音轨的视频仍保持 WAITING 等 m4a；同目录里存在未配对的 m4a/weba
    时也不抢跑，留给配对/人工处理。
    """
    if not job.video:
        return False
    # v1.18.0：不再只放行 .mp4。smart_pair/scan_media 已支持 mkv/webm/mov…
    # （见 engine.MERGE_VIDEO_EXTS），这里跟着放行，否则流水线仍会漏掉 webm。
    if os.path.splitext(job.video)[1].lower() not in engine.MERGE_VIDEO_EXTS:
        return False          # 配对侧不认的容器（如裸 .264 / .h264 流）
    pairs = registry.find_pairs()
    for p in pairs:
        if _same_path(p[0], job.video):
            job.pair = p
            return True
    job.pair = None
    if not _video_has_audio(job.video):
        return False
    # 有独立音轨文件但没配对上：不要因为视频自带音轨就直接跳过合并
    vdir = os.path.dirname(os.path.abspath(job.video))
    paired = {os.path.normcase(p[1]) for p in pairs if p[1]}
    for audio in registry.files(exts={".m4a", ".weba"}):
        if (os.path.dirname(os.path.abspath(audio)) == vdir
                and os.path.normcase(audio) not in paired):
            return False
    return True


def _stage_merge_run(job, ctx):
    if not job.pair:
        # 视频已自带音轨：不需要 ffmpeg，直接视为“合并完成”
        if _video_has_audio(job.video):
            ctx.log("[智能合并] 视频已自带音轨，无需合并")
            return job.video
        raise RuntimeError("配对信息缺失（文件可能已被移走）")
    mp4, audio, atype, _mtype, _diff, sub, stype = (
        list(job.pair) + [None] * 7)[:7]
    if not mp4 or not audio:
        raise RuntimeError("配对信息缺失（文件可能已被移走）")
    ffmpeg, _ffprobe = ctx.ffmpeg()
    work = ctx.work_dir(job)
    out = os.path.join(work, f"{_safe_name(job.name)}_merged.mp4")
    if _reusable(out, [mp4, audio, sub]):
        return out
    ok, final_out = engine.merge_pair(mp4, audio, atype, sub, stype,
                                      out, ffmpeg, ass_mode="ignore")
    if not ok or not final_out or not os.path.isfile(final_out):
        raise RuntimeError("ffmpeg 合并失败")
    _mark_reusable(final_out, [mp4, audio, sub])
    ctx.log(f"[智能合并] {os.path.basename(final_out)} "
            f"（{engine.format_size(os.path.getsize(final_out))}）")
    return final_out


def _job_media_path(job):
    """任务待转录媒体：链接/目录任务用 video，显式音频任务用 source_path。"""
    if job.kind == "audio":
        return job.source_path or job.video
    return job.video or (job.source_path if job.kind == "video" else "")


def _stage_transcribe_ready(job, registry):
    """链接/显式媒体没有同名字幕时自动语音转录；已有字幕则跳过。"""
    media = _job_media_path(job)
    if not media or not os.path.isfile(media):
        return False
    return not (_pick_source_srt(job) or job.srt())


def _run_cancellable_cli(ctx, args):
    """跑统一 agent_cli 子进程；取消时杀进程树，stdout 只回 JSON。"""
    cmd = [sys.executable, os.path.join(engine.APP_DIR, "src", "agent_cli.py")]
    cmd.extend(args)
    cmd.append("--json")
    kwargs = {}
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd, cwd=engine.APP_DIR, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8", errors="replace", bufsize=1, env=env, **kwargs)
    ctx.register(proc)
    stdout_lines, stderr_lines = [], []

    def read_stdout():
        for line in proc.stdout or ():
            stdout_lines.append(line)

    def read_stderr():
        for line in proc.stderr or ():
            text = line.rstrip()
            if text:
                stderr_lines.append(text)
                ctx.log("  " + text)

    threads = [threading.Thread(target=read_stdout, daemon=True),
               threading.Thread(target=read_stderr, daemon=True)]
    for thread in threads:
        thread.start()
    try:
        while proc.poll() is None:
            if ctx.cancel.wait(0.2):
                kill_process_tree(proc)
                proc.wait(timeout=10)
                raise RuntimeError("用户已取消")
        for thread in threads:
            thread.join(timeout=5)
        if ctx.cancel.is_set():
            raise RuntimeError("用户已取消")
        raw = "".join(stdout_lines).strip()
        try:
            start, end = raw.find("{"), raw.rfind("}")
            payload = json.loads(raw[start:end + 1]) if start >= 0 and end > start else None
            if not isinstance(payload, dict):
                raise ValueError("未找到 JSON 对象")
        except ValueError as exc:
            detail = "\n".join(stderr_lines[-6:])
            raise RuntimeError("子进程返回无效 JSON：%s %s" % (exc, detail)) from exc
        if proc.returncode != 0 or not payload.get("ok"):
            detail = str(payload.get("error") or payload.get("message") or "未知错误")
            raise RuntimeError(detail[:300])
        return payload
    finally:
        ctx.register(None)
        if proc.poll() is None:
            try:
                kill_process_tree(proc)
            except Exception:  # noqa: BLE001
                pass


def _run_transcribe_api(job, out_path, ctx):
    """独立进程调用统一 ASR CLI，取消时可杀进程树。"""
    media = _job_media_path(job)
    ctx.log("[转录] %s → %s" % (media, out_path))
    tmp_audio = os.path.splitext(out_path)[0] + ".tmpaudio.m4a"
    try:
        _run_cancellable_cli(ctx, ["transcribe", media, "--out", out_path])
    finally:
        try:
            os.remove(tmp_audio)
        except OSError:
            pass
    if not os.path.isfile(out_path) or os.path.getsize(out_path) <= 0:
        raise RuntimeError("语音转录失败：未生成有效字幕")
    return out_path


def _stage_transcribe_run(job, ctx):
    media = _job_media_path(job)
    if not media or not os.path.isfile(media):
        raise RuntimeError("找不到待转录的媒体文件")
    if _pick_source_srt(job) or job.srt():
        raise SkipStage("已有字幕，无需转录")
    work = ctx.work_dir(job)
    asr_out = os.path.join(work, f"{_safe_name(job.name)}.asr.srt")
    if not _reusable(asr_out, [media]):
        _run_transcribe_api(job, asr_out, ctx)
        _mark_reusable(asr_out, [media])
    dest_dir = job.dir or os.path.dirname(media)
    dst = os.path.join(
        dest_dir, os.path.splitext(os.path.basename(media))[0] + ".srt")
    if os.path.isfile(dst) and os.path.getsize(dst) > 0:
        ctx.log(f"[转录] 已有字幕，沿用 {os.path.basename(dst)}")
        return dst
    shutil.copy2(asr_out, dst)
    ctx.log(f"[转录] 已生成 {os.path.basename(dst)}"
            f"（{engine.format_size(os.path.getsize(dst))}）")
    return dst


def _stage_translate_ready(job, registry):
    """有原文字幕才翻译；双语或中文字幕直接跳过；转录未结束前不抢跑。"""
    if job.chain_contains(STAGE_TRANSCRIBE) and job.state(STAGE_TRANSCRIBE) in (WAITING, READY, RUNNING):
        return False
    src = _pick_source_srt(job, for_translate=True)
    if not src or _is_bilingual_srt(src):
        return False
    try:
        return _chinese_ratio(engine.read_text_any(src)) <= 0.3
    except OSError:
        return False


def _stage_translate_run(job, ctx):
    src = _pick_source_srt(job, for_translate=True)
    if not src:
        raise SkipStage("没有可翻译的字幕（下载阶段未取到字幕）", no_content=True)
    out = os.path.join(ctx.work_dir(job), f"{_safe_name(job.name)}.zh.srt")
    if _reusable(out, [src]):
        return out
    return _translate_srt_file(src, out, ctx)


def _stage_calib1_ready(job, registry):
    """字幕校准（脚本基线）：有 srt 就校准（翻译产物优先，其次原始字幕）；转录未结束前不抢跑。"""
    if job.chain_contains(STAGE_TRANSCRIBE) and job.state(STAGE_TRANSCRIBE) in (WAITING, READY, RUNNING):
        return False
    return bool(_pick_source_srt(job) or job.srt())


# 一校/二校自定义校准指令（2026-11-25，用户指定，经 task_instruction 注入 AI）
CALIB1_INSTRUCTION = (
    "对字幕内容进行精确人工校准，不需要管脚本，直接检索游戏wiki或官方内容，"
    "对中文名词进行精确翻译，然后优化中文的上下文，不允许对时间轴进行任何改变，"
    "以官方中文版本为依据，结合上下文逐句核查是否存在名词漏校或漏译的情况"
)
CALIB2_INSTRUCTION = (
    "对已有翻译内容进行二次校准：以官方中文版本为依据，结合上下文逐句核查是否存在"
    "名词漏校或漏译的情况，并基于已识别的改动同步优化校准脚本subtitle_calib_merged.py。"
    "仅调整文字内容，严格保持时间轴和原有格式不变。若单次无法完整读取，则自动拆分为"
    "多段分别处理，最终合并为完整的校准结果，确保整体一致且不遗漏任何片段。"
)


_CALIB_MODE_LOCAL_ALIASES = {
    "wuwa-bi": "bi", "wuwa": "bi", "ww": "bi",
    "arknights": "ak", "pgren": "pgr-en", "akja": "ak-ja", "endobi": "endo-bi",
    "jpe": "endo-ja", "endoko": "endo-ko", "akko": "ak-ko", "pgrja": "pgr-ja",
    "wuwa40ko": "wuwa-40ko", "wuwa40ign": "wuwa-40ign", "wuwa40pv": "wuwa-40pv",
    "wuwa40reveal": "wuwa-40reveal", "wuwa40anim": "wuwa-40anim", "wuwa40vs": "wuwa-40vs",
}


def _normalize_calib_mode(value):
    """把 detect-mode/旧状态里的 'DETECT=bi'、'--mode pgr-en' 等归一为干净模式键；空串保持空。"""
    raw = str(value or "").strip()
    for _ in range(4):
        prev = raw
        raw = re.sub(r"^(?:DETECT=|MODE=)+", "", raw, flags=re.I).strip()
        if raw.startswith("--"):
            rest = raw[2:].strip()
            if rest.lower().startswith(("mode ", "mode=")):
                rest = re.sub(r"^mode[\s=]+", "", rest, flags=re.I).strip()
            raw = rest
        elif raw.lower().startswith(("mode ", "mode=")):
            raw = re.sub(r"^mode[\s=]+", "", raw, flags=re.I).strip()
        if raw == prev:
            break
    if not raw:
        return ""
    low = raw.lower()
    if low in _CALIB_MODE_LOCAL_ALIASES:
        return _CALIB_MODE_LOCAL_ALIASES[low]
    try:
        from calib_core.data.modes import MODE_REGISTRY, normalize_mode  # noqa: PLC0415
        if raw in MODE_REGISTRY:
            return raw
        if low in MODE_REGISTRY:
            return low
        mapped = str(normalize_mode(low) or normalize_mode(raw) or raw)
        return _CALIB_MODE_LOCAL_ALIASES.get(mapped.lower(), mapped)
    except Exception:  # noqa: BLE001 - calib_core 不可用时保守保留清洗后的原串
        return low if low in ("bi", "ak", "endo", "zho", "pgr", "limbus", "pbz", "react", "fix-en", "wwoc") else raw


def _detect_calib_mode(src):
    """复用权威脚本的 detect-mode，失败时退回中英双语。"""
    try:
        result = subprocess.run(
            [sys.executable, CALIB_SCRIPT, "detect-mode", src],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=30, check=False, stdin=subprocess.DEVNULL)
        lines = [line.strip() for line in (result.stdout or "").splitlines() if line.strip()]
        if result.returncode == 0 and lines:
            detect_line = ""
            for line in lines:
                if line.upper().startswith("DETECT="):
                    detect_line = line
            normalized = _normalize_calib_mode(detect_line or lines[-1])
            if normalized:
                return normalized
    except Exception:  # noqa: BLE001
        pass
    return "bi"


def _srt_time_seconds(line):
    match = re.search(r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})", line)
    if not match:
        return 0
    hour, minute, second, milli = match.groups()
    return int(hour) * 3600 + int(minute) * 60 + int(second) + int(milli.ljust(3, "0")) / 1000.0


def _format_hms(seconds):
    seconds = max(0, int(seconds))
    return "%02d:%02d:%02d" % (seconds // 3600, (seconds % 3600) // 60, seconds % 60)


def _summary_to_material(summary_path, srt_path, out_dir):
    """把 Agent SUMMARY 的 summary.json 转成投稿信息/code/tags 三件套。"""
    with open(summary_path, "r", encoding="utf-8-sig") as handle:
        summary = json.load(handle)
    cues = _parse_srt_cues(engine.read_text_any(srt_path))
    starts = []
    for block in cues:
        timing = next((line for line in block if _CUE_TIME_RE.match(line)), "")
        starts.append(_srt_time_seconds(timing))
    segments = summary.get("segments10") or []
    code_lines = []
    for index, segment in enumerate(segments[:10]):
        cue_index = int(segment.get("startCue") or 0)
        seconds = 0 if index == 0 else (starts[cue_index] if cue_index < len(starts) else 0)
        code_lines.append("%s %s" % (_format_hms(seconds), str(segment.get("label") or "").strip()))
    os.makedirs(out_dir, exist_ok=True)
    engine.write_text_utf8(os.path.join(out_dir, "code.txt"), "\n".join(code_lines) + "\n")
    tags = [str(tag).strip() for tag in (summary.get("tags") or []) if str(tag).strip()]
    engine.write_text_utf8(os.path.join(out_dir, "tags.txt"), "\n".join(tags) + "\n")
    title = str(summary.get("title") or "").strip()
    synopsis = str(summary.get("synopsis") or "").strip()
    body = [title, "", "标签：" + "、".join(tags), "", synopsis, "", "时间轴："]
    body.extend(code_lines)
    engine.write_text_utf8(os.path.join(out_dir, "投稿信息.txt"), "\n".join(body) + "\n")
    return out_dir


def _resolve_chunk_concurrency(raw):
    """块级并发度解析：非法值回退 3，钳制 1–4。

    与 agent-host service.ts 的 Math.max(1, Math.min(4, Math.floor(...))) 同口径；
    缺省 3 路（VT_CALIB_CHUNK_CONCURRENCY 未设时由调用方传入 "3"）。
    抽成纯函数便于单测覆盖 env 钳制边界，不改变 _run_agent_round 行为。
    """
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = 3
    return max(1, min(4, value))


_CALIB_ROUND_LABELS = {"R1": "一校", "R2": "二校"}


class _CalibEventTailer:
    """增量 tail 校准 run.events.jsonl，把关键事件转成「流水线日志」。

    只看不改：任何异常都停用（disabled=True），但会尝试通过 log 留一行错误原因，
    绝不向上抛异常影响轮询与取消。
    * 首次 poll 静默播种已有事件里的 done/total（resume 后进度仍是真实的 n/总数），
      只对 attach 之后新写入的事件打日志；
    * 有 ``revisions/`` 修订账本（v1.3）时，done/total/cue 权重以账本 head +
      plan.json 为唯一权威（2026-12-22）：同一 lineage 的事件文件追加写，续跑/重启
      会残留旧 run 的 COMMIT、resume.replay 又不会重发 COMMIT；只按事件累计会把
      已作废的提交也计入、并让并发提交的几行日志卡在同一个分子上。没有账本的
      旧目录才按事件流增量累计；
    * 新事件：chunk.propose.finished（成功→改动数；失败→错误原因）、
      step.finished COMMIT（提交进度 n/总块数）、chunk.skipped（跳过原因）。
    """

    def __init__(self, path, log, label, work_dir=None):
        self.path = path
        self.log = log
        self.label = label
        # 轮次目录（.../lineage/<id>/<round>）：revisions/ 与 run.events.jsonl 同级
        self.work_dir = work_dir or os.path.dirname(os.path.abspath(path))
        self.offset = None      # None = 尚未 attach
        self.partial = b""
        self.done = set()
        self.total = 0
        self.plan_ids = set()
        self.cue_counts = {}
        self.cue_total = 0
        self.generation = None
        self.disabled = False
        # 账本优先：revisions/ 存在时以账本 head 为准（见 calib_progress）
        self.ledger_mode = False
        self._progress_cache = {}
        self._resume_note = False

    def poll(self):
        if self.disabled:
            return
        try:
            self._poll()
        except Exception as exc:  # noqa: BLE001
            self.disabled = True
            try:
                self.log("[%s] 事件监听已停用：%s" % (self.label, exc))
            except Exception:  # noqa: BLE001
                pass

    def _sync_from_ledger(self):
        """把 done/total/cue 权重同步为账本 head；有 revisions/ 时返回 True。"""
        try:
            prog = _calib_progress.read_progress(self.work_dir, cache=self._progress_cache)
        except Exception:  # noqa: BLE001
            return False
        if prog.get("source") != "ledger":
            self.ledger_mode = False
            return False
        self.ledger_mode = True
        self.plan_ids = set(str(cid) for cid in (prog.get("planIds") or []))
        self.total = int(prog.get("chunkTotal") or 0)
        self.cue_counts = dict(prog.get("cueCounts") or {})
        self.cue_total = int(prog.get("cueTotal") or 0)
        self.done = set(str(cid) for cid in (prog.get("doneIds") or []))
        return True

    def _poll(self):
        if self.offset is None:
            self._seed()
            return
        try:
            size = os.path.getsize(self.path)
        except OSError:
            return
        if size < self.offset:
            # 文件被重写（新一轮）：清零后从头按新事件上报
            self.offset = 0
            self.partial = b""
            self.done = set()
            self.total = 0
            self.plan_ids = set()
            self.cue_counts = {}
            self.cue_total = 0
            self.generation = None
            self.ledger_mode = False
            self._resume_note = False
        if size == self.offset:
            return
        with open(self.path, "rb") as fh:
            fh.seek(self.offset)
            data = fh.read(size - self.offset)
        self.offset += len(data)
        for raw in self._split_lines(data):
            self._consume(raw, emit=True)
        # 账本为唯一权威：批末对账，修正漏事件 / 账本被外部回滚等漂移
        self._sync_from_ledger()
        if self._resume_note:
            self._resume_note = False
            if self.total > 0 and self.done:
                self.log("[%s] 继续上次：已完成 %d/%d 块（%d%%）"
                         % (self.label, len(self.done), self.total, self._pct()))

    def _seed(self):
        try:
            with open(self.path, "rb") as fh:
                data = fh.read()
        except OSError:
            self.offset = 0
            self._sync_from_ledger()
            return
        tail = b""
        if data and not data.endswith(b"\n"):
            tail = data[data.rfind(b"\n") + 1:]
        body = data[: len(data) - len(tail)]
        self.offset = len(body)
        self.partial = tail
        for raw in body.splitlines():
            self._consume(raw, emit=False)
        # 账本优先：历史事件里残留的旧 run COMMIT 不能进入 done 的起点
        self._sync_from_ledger()

    def _split_lines(self, data):
        buf = self.partial + data
        lines = buf.split(b"\n")
        self.partial = lines.pop()
        return lines

    def _pct(self):
        if self.cue_total > 0 and self.cue_counts:
            cue_done = sum(self.cue_counts.get(cid, 0) for cid in self.done)
            return int(round(cue_done * 100.0 / self.cue_total))
        return int(round(len(self.done) * 100.0 / self.total)) if self.total else 0

    def _consume(self, raw, emit):
        raw = raw.strip()
        if not raw:
            return
        try:
            event = json.loads(raw.decode("utf-8", errors="replace"))
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        etype = event.get("type")
        state = event.get("state")
        chunk = str(event.get("chunkId") or "")
        data = event.get("data") if isinstance(event.get("data"), dict) else {}
        if etype == "run.started" or (etype == "step.finished" and state == "OPEN"):
            # 新 run / 续跑会话打开：账本可能被重建或续上，先与账本 head 对齐
            self._sync_from_ledger()
            return
        if etype == "resume.replay":
            # 账本续跑：已提交块只回放 resume.replay，不重发 COMMIT 事件；
            # 这里补齐 done，后续「提交」日志的分子才不会少算/错位
            if self._sync_from_ledger() and emit:
                self._resume_note = True
            return
        if etype == "state.entered" and state == "PLAN":
            if emit:
                self.log("[%s] 正在规划分块…" % self.label)
            return
        if etype == "step.finished" and state == "PLAN":
            chunks = data.get("chunks")
            if isinstance(chunks, list):
                new_gen = data.get("generation")
                new_ids = {
                    str(c.get("chunkId"))
                    for c in chunks
                    if isinstance(c, dict) and c.get("chunkId")
                }
                if (new_gen is not None and self.generation is not None and new_gen != self.generation) or (
                    self.plan_ids and new_ids and new_ids != self.plan_ids
                ):
                    self.done = {cid for cid in self.done if cid in new_ids}
                self.generation = new_gen
                self.plan_ids = new_ids
                self.total = len(chunks)
                self.cue_counts = {
                    str(c.get("chunkId")): int(c.get("cueCount") or 0)
                    for c in chunks
                    if isinstance(c, dict) and c.get("chunkId")
                }
                self.cue_total = sum(self.cue_counts.values())
                if emit:
                    src = data.get("source")
                    if src == "ai":
                        ptok = data.get("prefixTokens")
                        extra = "（prefix %s tokens）" % ptok if ptok else ""
                        self.log("[%s] AI 分块完成：%d 块%s" % (self.label, self.total, extra))
                    elif src == "fallback":
                        reason = data.get("fallbackReason") or "未知原因"
                        self.log("[%s] AI 分块失败，已回退确定性分块：%s（%d 块）"
                                 % (self.label, reason, self.total))
            return
        if etype == "plan.cache":
            if emit:
                action = str(data.get("action") or "")
                labels = {"warm": "预热前缀缓存", "renew": "续期前缀缓存", "rewarm": "缓存已过期，重新预热", "miss": "前缀缓存未命中"}
                self.log("[%s] [缓存] %s" % (self.label, labels.get(action, action)))
            return
        if etype in ("rollback.finished", "revision.rollback"):
            affected = data.get("affectedChunks") or []
            for cid in affected:
                self.done.discard(str(cid))
            if chunk:
                self.done.discard(chunk)
            if emit:
                reverted = data.get("revertedCues", 0)
                target = chunk or ",".join(str(c) for c in affected)
                self.log("[%s] [回滚] %s 还原 %s 条 cue（当前 %d/%d 块，%d%%）"
                         % (self.label, target, reverted, len(self.done), self.total, self._pct()))
            return
        if etype == "step.finished" and state == "COMMIT":
            if not chunk:
                return
            if not self.plan_ids or chunk in self.plan_ids:
                self.done.add(chunk)
            if emit:
                self.log("[%s] 提交 %s（%d/%d 块，%d%%）"
                         % (self.label, chunk, len(self.done), self.total, self._pct()))
            return
        if etype == "chunk.propose.finished":
            if not emit:
                return
            if data.get("ok"):
                self.log("[%s] %s 提议完成（改动 %s 处）"
                         % (self.label, chunk, data.get("changes", 0)))
            else:
                self.log("[%s] %s 提议失败：%s"
                         % (self.label, chunk, data.get("error") or "未知错误"))
            return
        if etype == "chunk.skipped":
            if emit:
                self.log("[%s] %s 跳过（保持原文）：%s"
                         % (self.label, chunk, data.get("reason") or "未知原因"))
            return


def _job_origin_subtitle(job, fallback):
    """定位任务的原始字幕源。

    R1 的 src 就是原始源；R2 的 src 是工作目录里的一校产物（...calib.srt），
    原始源仍在原片目录（job.source_path / files.subtitle）。Agent Host 建立
    谱系时需要原始源，显式传给 rootPath，不能再假设原始源与产物同目录。
    """
    candidates = [getattr(job, "source_path", "")]
    candidates.extend((getattr(job, "files", {}) or {}).get("subtitle") or [])
    for candidate in candidates:
        if candidate and os.path.isfile(candidate):
            return candidate
    return fallback


def _run_agent_round(job, ctx, src, round_name, out):
    """通过 TS Agent Host 执行一轮校准，等待该轮结算。"""
    host = ctx.pipeline.agent_host()
    paths = resolve_host_paths(engine.APP_DIR)
    mode = _normalize_calib_mode(job.calib_mode) if job.calib_mode else _detect_calib_mode(src)
    job.calib_mode = mode
    retry_skipped = bool(getattr(job, "_retry_skipped", False))
    # 块级并发（2026-12-12）：runner 的窗口化并发预取（prepareWindow +
    # proposeWindow）早就实现了，但这条参数链一直没接——calib-host 的
    # requestedConcurrency 缺省为 1，于是 22 块严格串行。实测 2026-12-11
    # 那次：块区间 0 重叠、PROPOSE 占 96.6%、22 块累加 59.5 分钟。
    # 缺省 3 路；VT_CALIB_CHUNK_CONCURRENCY=1 可退回串行。
    # 兜底在 runner 侧：连续两窗全部失败会自动 prefetchDisabled 降级串行，
    # 不会因为限流把整轮拖垮。
    chunk_concurrency = _resolve_chunk_concurrency(
        os.environ.get("VT_CALIB_CHUNK_CONCURRENCY", "3"))
    params = {
        "sourcePath": src,
        # 原始源锚点：二校的 src 是工作目录的一校产物，原始源在 job.source_path。
        "rootPath": _job_origin_subtitle(job, src),
        "mode": mode,
        "workRoot": WORK_ROOT,
        "outputDir": os.path.dirname(out),
        "python": {
            "exe": sys.executable,
            "serverPath": paths["server"],
            "env": {
                "VT_PYTHON_ROOT": engine.APP_DIR,
                "VT_CALIB_ENGINE_ROOT": engine.APP_DIR,
                "VT_DATA_ROOT": engine.DATA_ROOT,
            },
        },
        "proposer": load_proposer(engine.DATA_ROOT),
        "round": round_name,
        "stopAfter": round_name,
        "chunkConcurrency": chunk_concurrency,
        # 2026-12-09：流水线驱动的轮次一律强制新 run。否则驱动器遇到
        # 「该轮已有 failed 历史」直接 blocked，校准失败后永远无法重试；
        # 源变化后的重跑也需要重新校准而非沿用旧轮。
        "forced": True,
        # 2026-12-10：显式重试时不要沿用旧 chunk.skipped；让末块重新进入
        # PREPARE/PROPOSE/VALIDATE，而不是 replay 后直接跳一致性。
        **({"retrySkipped": True} if retry_skipped else {}),
    }
    try:
        status = host.lineage_start(params)
    except AgentHostRestarted:
        # Host 正好在启动瞬间退出：新 Host 已由客户端拉起，重发一次即可。
        status = host.lineage_start(params)
    lineage_id = str(status.get("lineageId") or "")
    if not lineage_id:
        raise RuntimeError("Agent Host 未返回 lineageId")
    job.active_lineage_id = lineage_id

    def _new_tailer():
        # 校准轮内部的逐块进展只写 run.events.jsonl；增量转成流水线日志，
        # 否则「流水线日志」整个一校期间只有阶段开头一行。
        # work_dir 同步传给 tailer：有 revisions/ 账本时进度以账本 head 为准。
        round_dir = os.path.join(WORK_ROOT, "lineage", lineage_id, round_name)
        return _CalibEventTailer(
            os.path.join(round_dir, "run.events.jsonl"),
            ctx.log, _CALIB_ROUND_LABELS.get(round_name, round_name),
            work_dir=round_dir)

    tailer = _new_tailer()
    # 2026-12-09：轮次预算按 cue 数缩放。固定 30 分钟只够短视频；
    # 45 分钟片（约 1100 cue / 29 块、每块约 4 分钟）需约 2 小时，
    # 固定 deadline 会把健康的长校准误判成超时。
    try:
        cue_count = len(_parse_srt_cues(engine.read_text_any(src)))
    except OSError:
        cue_count = 0
    deadline = time.time() + max(1800, cue_count * 10)
    recoveries = 0
    # 中断轮自动「继续上次」的次数与最近一次已发续跑请求的 interrupted runId。
    # 同一个中断轮只请求一次，避免 driver 还没登记新 run 时重复计数/重复入队。
    interrupt_resumes = 0
    resumed_interrupted_run = None

    def start_new_lineage():
        nonlocal lineage_id, tailer
        try:
            status = host.lineage_start(params)
        except AgentHostRestarted:
            status = host.lineage_start(params)
        lineage_id = str(status.get("lineageId") or "")
        if not lineage_id:
            raise RuntimeError("Agent Host 未返回 lineageId")
        job.active_lineage_id = lineage_id
        tailer = _new_tailer()
        ctx.log("[校准] 已重新登记谱系：%s" % lineage_id)

    try:
        while time.time() < deadline:
            try:
                status = host.lineage_status(lineage_id, WORK_ROOT)
            except (AgentHostRestarted, TimeoutError) as exc:
                if ctx.cancel.is_set():
                    raise RuntimeError("用户已取消")
                if recoveries >= 2:
                    raise
                recoveries += 1
                ctx.log("[校准] Agent Host 中断（%s），第 %s 次尝试恢复谱系 %s"
                        % (exc, recoveries, lineage_id))
                try:
                    host.lineage_resume(lineage_id, params, WORK_ROOT)
                    continue
                except Exception as resume_exc:  # noqa: BLE001
                    ctx.log("[校准] 谱系无法恢复（%s），重新登记" % resume_exc)
                    start_new_lineage()
                    continue
            except RuntimeError as exc:
                if "未知谱系" not in str(exc):
                    raise
                if recoveries >= 2:
                    raise
                recoveries += 1
                ctx.log("[校准] 新 Host 不认识谱系（%s），重新登记" % exc)
                start_new_lineage()
                continue
            rounds = status.get("rounds") or []
            target = next((item for item in reversed(rounds)
                           if item.get("round") == round_name), None)
            if target and target.get("status") == "interrupted":
                # Host 原生崩溃/重启会把在途轮标为 interrupted（不自动复活）。
                # 不能干等 deadline：按「继续上次」语义自动续跑——RoundDriver
                # 以 resume=true 起新 run，复用同目录 run.events.jsonl 回放已提交
                # 块与跳过记录，从未完成块继续 live。
                interrupted_run = str(target.get("runId") or "")
                if interrupted_run and interrupted_run == resumed_interrupted_run:
                    # 已为该中断轮发过续跑请求，等新 run 登记/推进。
                    if ctx.cancel.is_set():
                        host.lineage_cancel(lineage_id)
                        raise RuntimeError("用户已取消")
                    tailer.poll()
                    time.sleep(0.5)
                    continue
                blocker = target.get("blockerCode") or target.get("status")
                if interrupt_resumes >= 3:
                    tailer.poll()
                    raise RuntimeError(
                        "Agent %s 连续中断（%s），已自动续跑 %s 次仍失败"
                        % (round_name, blocker, interrupt_resumes))
                interrupt_resumes += 1
                resumed_interrupted_run = interrupted_run
                ctx.log("[校准] %s 中断（%s），自动继续上次（第 %s 次）"
                        % (round_name, blocker, interrupt_resumes))
                try:
                    host.lineage_resume(lineage_id, params, WORK_ROOT)
                except Exception as resume_exc:  # noqa: BLE001
                    # 新 Host 不认识谱系/续跑被拒：退回重新登记（同 source 会复用
                    # 同一谱系，run.events.jsonl 仍在，同样能回放）。
                    resumed_interrupted_run = None
                    ctx.log("[校准] 谱系无法恢复（%s），重新登记" % resume_exc)
                    start_new_lineage()
                continue
            if target and target.get("status") == "done":
                tailer.poll()  # 收尾前把最后几条事件也转出去
                return str(target.get("outPath") or out)
            if target and target.get("status") in ("failed", "cancelled"):
                tailer.poll()
                raise RuntimeError("Agent %s 失败：%s" % (round_name, target.get("blockerCode") or target.get("status")))
            if ctx.cancel.is_set():
                host.lineage_cancel(lineage_id)
                raise RuntimeError("用户已取消")
            tailer.poll()
            time.sleep(0.5)
        raise TimeoutError("Agent Host 轮次超时：%s" % round_name)
    finally:
        if retry_skipped:
            job._retry_skipped = False
        if job.active_lineage_id == lineage_id:
            job.active_lineage_id = ""


def _stage_calib1_run(job, ctx):
    """一校：TS Agent R1（检索官方/wiki + 名词精译 + 上下文优化）。"""
    src = _pick_source_srt(job) or job.srt()
    if not src or not os.path.isfile(src):
        raise RuntimeError("找不到待校准的 srt")
    if not _parse_srt_cues(engine.read_text_any(src)):
        raise SkipStage("字幕为空，无内容可校准", no_content=True)
    if not ctx.ai_enabled():
        raise SkipStage("AI 校准未启用（全局 AI 未配置或已关闭）")
    out = os.path.join(ctx.work_dir(job), f"{_safe_name(job.name)}.calib.srt")
    if _reusable(out, [src], method="ai1"):
        return out
    ctx.log("[一校·Agent R1] 检索官方/wiki + 名词精译 + 上下文优化")
    out = _run_agent_round(job, ctx, src, "R1", out)
    _mark_reusable(out, [src], method="ai1")
    return out


def _stage_calib2_ready(job, registry):
    """二次校准（AI 续跑）：第一轮校准完成即可；AI 未启用时执行体会主动跳过。"""
    return job.state(STAGE_CALIB1) == DONE


def _stage_calib2_run(job, ctx):
    src = job.stage_out(STAGE_CALIB1)
    if not src or not os.path.isfile(src):
        raise RuntimeError("找不到第一轮校准产物")
    if not ctx.ai_enabled():
        raise SkipStage("AI 校准未启用（全局 AI 未配置或已关闭）")
    out = os.path.join(ctx.work_dir(job), f"{_safe_name(job.name)}.calib2.srt")
    if _reusable(out, [src], method="ai2"):
        return out
    ctx.log("[二校·Agent R2] 逐句查漏 + 确认改动固化进校准脚本")
    out = _run_agent_round(job, ctx, src, "R2", out)
    _mark_reusable(out, [src], method="ai2")
    return out


def _stage_publish_ready(job, registry):
    """发布素材（2026-11-25）：校准链走到终态即可（需字幕，不强制成品视频）。"""
    if job.state(STAGE_CALIB1) not in (DONE, SKIPPED):
        return False
    if job.chain_contains(STAGE_CALIB2) and job.state(STAGE_CALIB2) not in (DONE, SKIPPED):
        return False
    return True


def _write_back_material(job, ctx, source_dir=""):
    """把发布素材增量复制回原视频文件夹。

    以前只有 `package` 阶段做这件事；纯字幕链 `translate→calib1→calib2→publish`
    没有 package，导致 `_素材` 永远留在 `data/pipeline_work`。publish 完成后
    直接调用本函数，素材才会出现在原片目录。
    """
    dest_dir = getattr(job, "dir", "")
    if not dest_dir or not os.path.isdir(dest_dir):
        return ""
    work = ctx.work_dir(job)
    src_dir = source_dir or os.path.join(work, _safe_name(job.name) + "_素材")
    if not os.path.isdir(src_dir):
        return ""
    dst_dir = os.path.join(dest_dir, _safe_name(job.name) + "_素材")
    try:
        os.makedirs(dst_dir, exist_ok=True)
        copied = 0
        for fn in os.listdir(src_dir):
            sp = os.path.join(src_dir, fn)
            if not os.path.isfile(sp) or fn.endswith(".src.json"):
                continue
            shutil.copy2(sp, os.path.join(dst_dir, fn))
            copied += 1
        if copied:
            ctx.log(f"[素材写回] → {os.path.basename(dst_dir)}（{copied} 个文件）")
        return dst_dir
    except OSError as exc:
        ctx.log(f"[素材写回] 失败（不影响链路）：{exc}")
        return ""


def _stage_publish_run(job, ctx):
    """素材：TS Agent SUMMARY（只读）→ 投稿信息/code/tags。"""
    if not ctx.ai_enabled():
        raise SkipStage("AI 未启用，跳过发布素材", no_content=False)
    src = job.stage_out(STAGE_CALIB2) or job.stage_out(STAGE_CALIB1)
    if not src or not os.path.isfile(src):
        raise SkipStage("无校准字幕，跳过发布素材",
                        no_content=not _srt_has_cues(job.srt()))
    work = ctx.work_dir(job)
    out = os.path.join(work, _safe_name(job.name) + "_素材")
    info = os.path.join(out, "投稿信息.txt")
    if _reusable(info, [src], method="pub1"):
        _write_back_material(job, ctx, out)
        return out
    summary_path = os.path.join(work, "summary.json")
    ctx.log("[素材·Agent SUMMARY] 生成 10 段时间轴 + 10 tag + 中文标题")
    summary_path = _run_agent_round(job, ctx, src, "SUMMARY", summary_path)
    _summary_to_material(summary_path, src, out)
    _mark_reusable(info, [src], method="pub1")
    _write_back_material(job, ctx, out)
    return out


def _stage_package_ready(job, registry):
    """成品输出：校准链已走到终态 + 成品视频存在。"""
    st1 = job.state(STAGE_CALIB1)
    if st1 not in (DONE, SKIPPED):
        return False
    if job.chain_contains(STAGE_CALIB2) and job.state(STAGE_CALIB2) not in (DONE, SKIPPED):
        return False
    return bool(job.final_video())


#: 交付字幕命名与「字幕翻译」页输出同款：`【字幕】名-谷歌翻译.srt`
#: （引擎 TaskFactory.create_subtitle_task 的格式；未走翻译链路的
#: —— 原始中文字幕直接校准 —— 与引擎 need_translate=False 一样不带服务后缀）
DELIVER_SRT_PREFIX = "【字幕】"
DELIVER_TRANSLATE_SUFFIX = "-谷歌翻译"


def _deliver_srt_name(job):
    """成品字幕文件名（与「字幕翻译」输出格式一致）。"""
    name = _safe_name(job.name)
    tr = job.stage_out(STAGE_TRANSLATE)
    if tr and os.path.isfile(tr):
        return f"{DELIVER_SRT_PREFIX}{name}{DELIVER_TRANSLATE_SUFFIX}.srt"
    return f"{DELIVER_SRT_PREFIX}{name}.srt"


def _zh_first_body(body):
    """双语 cue 的行块重排成「译文在上」。

    真实产物有两种形态，都要认：
      · 块状：``[en, en, zh, zh]``（2 行英文折行 + 2 行中文折行，最常见）；
      · 交替：``[en, zh, en, zh]``（逐行成对）。
    以前只按「奇数位是译文」的交替式判断，块状 cue 的 ``body[1]`` 是英文，
    整条 cue 被原样返回 —— 单行 cue 翻成中上、折行 cue 留在原上，交付字幕
    就成了半中半英的混合布局。

    识别不了（原文里夹汉字、译文里夹英文等）一律原样返回，布局重排绝不能
    弄坏字幕。
    """
    lines = list(body or [])
    if not lines:
        return lines
    has_zh = [any("\u4e00" <= ch <= "\u9fff" for ch in line) for line in lines]
    if all(has_zh) or not any(has_zh):
        return lines  # 全中文 / 全原文：本来就是单语 cue

    # 块状：[原文...][译文...] → 交换两块
    first = has_zh.index(True)
    if first > 0 and all(has_zh[first:]):
        return lines[first:] + lines[:first]

    # 交替：[原文, 译文, 原文, 译文] → 逐对交换
    if (len(lines) % 2 == 0
            and all(has_zh[i] for i in range(1, len(lines), 2))
            and not any(has_zh[i] for i in range(0, len(lines), 2))):
        out = []
        for i in range(0, len(lines), 2):
            out += [lines[i + 1], lines[i]]
        return out

    return lines


def _to_translate_on_top(text):
    """把（校准链产出的）双语 srt 重排成「译文在上」布局。"""
    text = _normalize_nl(text)          # 兼容历史 \r\r\n 坏产物（每行间多空行）
    rebuilt = []
    for block in _parse_srt_cues(text):
        head, body = block[:2], block[2:]
        rebuilt.extend(head + _zh_first_body(body))
        rebuilt.append("")
    return "\n".join(rebuilt).rstrip() + "\n"


def _norm_deliver_text(text):
    """交付字幕比较前的归一化：统一换行、去 BOM。

    2026-12-09：写回保护按内容比对区分「程序写的」与「用户改过的」，
    但 Windows 文本读写 / BOM 差异会让同一内容比对不等，误判成手动修改
    而拒绝更新，最终校准字幕写不进文件夹。比较前一律归一化。
    """
    return (text or "").replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")


def _is_program_deliver_text(job, text):
    """文件夹里的交付字幕是否为本程序链路产物（任一阶段产物的译文在上版）。

    用于区分「程序写的」与「用户手动改过的」——后者一律不覆盖。
    """
    target = _norm_deliver_text(text)
    for key in (STAGE_TRANSLATE, STAGE_CALIB1, STAGE_CALIB2):
        p = job.stage_out(key)
        if not p or not os.path.isfile(p):
            continue
        try:
            if _norm_deliver_text(_to_translate_on_top(engine.read_text_any(p))) == target:
                return True
        except OSError:
            continue
    return False


def _write_back_deliver_srt(job, ctx, reason="", source=""):
    """把机翻快照按交付格式（【字幕】名-谷歌翻译.srt、译文在上）写回视频文件夹。

    2026-12-10 用户确认：`【字幕】` 是「机翻快照」，只在翻译阶段完成时写一次；
    一校/二校/成品输出不再覆盖它，避免修改时间跳到二校、看起来像翻译了两次。
    `source` 为空时退回 `job.srt()`（兼容纯中文字幕直接校准、没有翻译阶段的任务）。
    """
    dest_dir = job.dir
    if not dest_dir or not os.path.isdir(dest_dir):
        return ""
    src = source or job.srt()
    if not src or not os.path.isfile(src):
        return ""
    try:
        text = engine.read_text_any(src)
        if not _parse_srt_cues(text):
            return ""
        new_text = _to_translate_on_top(text)
        dst = os.path.join(dest_dir, _deliver_srt_name(job))
        if os.path.exists(dst):
            existing = engine.read_text_any(dst)
            if _norm_deliver_text(existing) == _norm_deliver_text(new_text):
                return dst          # 已是最新，无需重写
            if not _is_program_deliver_text(job, existing):
                ctx.log(f"[字幕写回] {os.path.basename(dst)} 疑似手动修改过，不覆盖")
                return ""
        engine.write_text_utf8(dst, new_text)
        ctx.log(f"[字幕写回] {reason}产物 → {os.path.basename(dst)}")
        return dst
    except OSError as e:
        ctx.log(f"[字幕写回] 失败（不影响链路）：{e}")
        return ""


def _write_back_calib_stages(job, ctx):
    """一校/二校阶段产物按【一校】/【二校】名写回视频文件夹（译文在上）。

    2026-12-09 用户要求：文件夹里要能直接看到每一轮校准的字幕产物，
    而不是只有最终交付版。与交付写回同一保护口径：内容一致跳过、
    程序产物可更新、疑似手动改过的不覆盖。失败只记日志不影响链路。
    """
    dest_dir = job.dir
    if not dest_dir or not os.path.isdir(dest_dir):
        return
    name = _safe_name(job.name)
    for key, prefix in ((STAGE_CALIB1, "【一校】"), (STAGE_CALIB2, "【二校】")):
        src = job.stage_out(key)
        if not src or not os.path.isfile(src):
            continue
        try:
            text = engine.read_text_any(src)
            if not _parse_srt_cues(text):
                continue
            new_text = _to_translate_on_top(text)
            dst = os.path.join(dest_dir, f"{prefix}{name}.srt")
            if os.path.exists(dst):
                existing = engine.read_text_any(dst)
                if _norm_deliver_text(existing) == _norm_deliver_text(new_text):
                    continue        # 已是最新，无需重写
                if not _is_program_deliver_text(job, existing):
                    ctx.log(f"[字幕写回] {os.path.basename(dst)} 疑似手动修改过，不覆盖")
                    continue
            engine.write_text_utf8(dst, new_text)
            ctx.log(f"[字幕写回] {prefix}产物 → {os.path.basename(dst)}")
        except OSError as e:
            ctx.log(f"[字幕写回] {prefix}失败（不影响链路）：{e}")


def _stage_package_run(job, ctx):
    """成品输出：**不另建成品文件夹**，直接在下载时就生成、包含视频/封面/
    信息的原文件夹里增量落盘（v1.17.1）。

    · 视频：智能合并的产物在 work 目录，搬回原文件夹；本来就在的（下载成品）
      一个字节都不动。
    · 字幕：只在 `【字幕】` 不存在时用机翻快照补建；已存在的
      `【字幕】` 是一校/二校前的翻译快照，绝不被成品覆盖。
    · 封面/信息：下载阶段就已生成在原文件夹，无需搬运。
    已存在的文件一律不覆盖（用户可能手动改过）。
    """
    src_video = job.final_video()
    if not src_video or not os.path.isfile(src_video):
        raise RuntimeError("找不到成品视频")
    dest_dir = job.dir or os.path.dirname(src_video)
    os.makedirs(dest_dir, exist_ok=True)
    if not _same_path(os.path.dirname(src_video), dest_dir):
        dst_video = os.path.join(dest_dir, _safe_name(job.name)
                                 + os.path.splitext(src_video)[1])
        if not os.path.exists(dst_video):
            shutil.copy2(src_video, dst_video)
            ctx.log(f"[成品输出] 合并视频 → {os.path.basename(dst_video)}")
    srt = job.srt()
    out_path = dest_dir
    if srt and os.path.isfile(srt) and _parse_srt_cues(engine.read_text_any(srt)):
        dst_srt = os.path.join(dest_dir, _deliver_srt_name(job))
        # 【字幕】是机翻快照：已存在时绝不由成品/二校覆盖；只有翻译阶段
        # 没写成（例如旧任务）才补建一次。
        if not os.path.exists(dst_srt):
            _write_back_deliver_srt(
                job, ctx, reason="成品输出补建", source=job.stage_out(STAGE_TRANSLATE) or ""
            )
        _write_back_calib_stages(job, ctx)
        ctx.log(f"[成品输出] 字幕 → {os.path.basename(dst_srt)}")
        out_path = dst_srt
    else:
        # 空字幕（纯音乐 / 无人声）不再产出 2 字节的 `【字幕】xxx.srt` 交付物
        ctx.log("[成品输出] 没有可用字幕（无文件或无正文），仅确认视频在原文件夹")
    # 2026-12-09：发布素材（投稿信息/code/tags）一并写回原文件夹，让成品
    # 文件夹自包含完整投稿物料（与字幕写回同理：程序产物增量更新）。
    # publish 阶段已经写回时这里再执行一次是幂等复制，不会重复生成素材。
    _write_back_material(job, ctx)
    ctx.log(f"[成品输出] → {dest_dir}")
    return out_path


class StageDef:
    """阶段定义：名称 + 输入条件 + 执行体 + 产物路径。"""

    def __init__(self, key, label, ready, run, jump="download", optional=False):
        self.key = key
        self.label = label
        self.ready = ready          # (job, registry) -> bool
        self.run = run              # (job, ctx) -> 产物路径
        self.jump = jump
        #: optional=True：条件不满足时直接置 SKIPPED 并继续看后面的阶段
        #: （如"已有字幕 → 转录阶段无需执行"）；False 则保持 WAITING 等文件齐备
        self.optional = optional

    def output(self, job):
        return job.stages[self.key]["out"]


STAGES = [
    StageDef(STAGE_DOWNLOAD, STAGE_LABELS[STAGE_DOWNLOAD],
             _stage_download_ready, _stage_download_run, STAGE_JUMP[STAGE_DOWNLOAD]),
    StageDef(STAGE_MERGE, STAGE_LABELS[STAGE_MERGE],
             _stage_merge_ready, _stage_merge_run, STAGE_JUMP[STAGE_MERGE]),
    StageDef(STAGE_TRANSCRIBE, STAGE_LABELS[STAGE_TRANSCRIBE],
             _stage_transcribe_ready, _stage_transcribe_run,
             STAGE_JUMP[STAGE_TRANSCRIBE], optional=True),
    StageDef(STAGE_TRANSLATE, STAGE_LABELS[STAGE_TRANSLATE],
             _stage_translate_ready, _stage_translate_run, STAGE_JUMP[STAGE_TRANSLATE],
             optional=True),
    StageDef(STAGE_CALIB1, STAGE_LABELS[STAGE_CALIB1],
             _stage_calib1_ready, _stage_calib1_run, STAGE_JUMP[STAGE_CALIB1]),
    StageDef(STAGE_CALIB2, STAGE_LABELS[STAGE_CALIB2],
             _stage_calib2_ready, _stage_calib2_run, STAGE_JUMP[STAGE_CALIB2],
             optional=True),
    StageDef(STAGE_PUBLISH, STAGE_LABELS[STAGE_PUBLISH],
             _stage_publish_ready, _stage_publish_run, STAGE_JUMP[STAGE_PUBLISH],
             optional=True),
    StageDef(STAGE_PACKAGE, STAGE_LABELS[STAGE_PACKAGE],
             _stage_package_ready, _stage_package_run, STAGE_JUMP[STAGE_PACKAGE]),
]
STAGE_BY_KEY = {s.key: s for s in STAGES}


# ============================ 数据模型 ============================
class Job:
    """一个视频 = 一个 job。

    kind="watch"：目录感知（下载目录里出现的视频文件）；
    kind="link" ：用户填链接创建，下载阶段把原片/字幕/封面/信息一次拿齐。
    """

    def __init__(self, jid, name, directory, video="", kind="watch",
                 source_path="", source_root=""):
        self.id = jid
        self.name = name
        self.dir = directory
        self.video = video
        self.kind = kind if kind in _CHAIN_BY_KIND else "watch"
        self.url = ""
        self.source_path = source_path or (video if self.kind == "video" else "")
        self.source_root = source_root
        self.skip_package = self.kind in ("audio", "subtitle")
        self.calib_mode = ""
        self.active_lineage_id = ""
        self.files = {}          # kind -> [path]
        self.pair = None         # 最近一次 smart_pair 命中（不持久化）
        self.bootstrap = False   # 存量任务（启动前就在目录里，默认不自动点火）
        self._drop_after_run = False  # 「清空任务进度」：当前阶段跑完即整条移除
        self.progress = 0.0      # 下载进度 0~100（不持久化）
        self.created = time.time()
        self.chain = list(_CHAIN_BY_KIND[self.kind])
        self.stages = {k: {"state": WAITING, "error": "", "reason": "",
                           "out": "", "ts": 0.0, "recover": 0} for k in self.chain}

    def chain_contains(self, key):
        return key in self.chain

    # ---------- 产物查询 ----------
    def stage_out(self, key):
        return self.stages.get(key, {}).get("out") or ""

    def merged_video(self):
        p = self.stage_out(STAGE_MERGE)
        return p if p and os.path.isfile(p) else ""

    def final_video(self):
        return self.merged_video() or (self.video if os.path.isfile(self.video or "") else "")

    def source_srt(self):
        """待翻译/待校准的"源字幕"（不含校准产物）。"""
        return _pick_source_srt(self)

    def srt(self):
        """当前有效的最终 srt：二次校准 > 脚本校准 > 翻译 > 原始字幕。"""
        for key in (STAGE_CALIB2, STAGE_CALIB1, STAGE_TRANSLATE):
            p = self.stage_out(key)
            if p and p.lower().endswith(".srt") and _nonempty_file(p):
                return p
        for p in (self.files.get("subtitle") or []):
            if p.lower().endswith(".srt") and _nonempty_file(p):
                return p
        return ""

    def state(self, key):
        return self.stages.get(key, {}).get("state", WAITING)

    def all_done(self):
        return all(self.state(k) in (DONE, SKIPPED) for k in self.chain)

    def status_text(self):
        return job_status(self.chain, self.stages, self.kind, self.video,
                          getattr(self, "bootstrap", False),
                          getattr(self, "progress", 0.0))[1]

    def to_dict(self):
        return {"id": self.id, "name": self.name, "dir": self.dir,
                "video": self.video, "kind": self.kind, "url": self.url,
                "source_path": self.source_path, "source_root": self.source_root,
                "skip_package": self.skip_package,
                "calib_mode": self.calib_mode,
                "chain": list(self.chain),
                "files": {k: list(v) for k, v in self.files.items()},
                "created": self.created, "status": self.status_text(),
                # 下载进度（0~100）：daemon 与 CLI 都靠它显示实时百分比，
                # 缺了这项两边都只能拿到阶段枚举、看不到下载推进。
                # 注意：校准链不写这个字段（恒 0），块级进度看 active_lineage_id
                # 指向的 run.events.jsonl，由 daemon 的 chunkDone/chunkTotal 暴露。
                "progress": float(getattr(self, "progress", 0.0)),
                # 当前校准血缘：daemon 据此定位 run.events.jsonl 统计块进度。
                "active_lineage_id": str(getattr(self, "active_lineage_id", "") or ""),
                "bootstrap": bool(getattr(self, "bootstrap", False)),
                "stages": {k: dict(v) for k, v in self.stages.items()}}

    @classmethod
    def from_dict(cls, data):
        kind = data.get("kind") or ("link" if data.get("url") else "watch")
        job = cls(data.get("id") or "", data.get("name") or "",
                  data.get("dir") or "", data.get("video") or "", kind=kind)
        job.url = str(data.get("url") or "")
        job.source_path = str(data.get("source_path") or "")
        job.source_root = str(data.get("source_root") or "")
        job.skip_package = bool(data.get("skip_package") or kind in ("audio", "subtitle"))
        job.calib_mode = _normalize_calib_mode(str(data.get("calib_mode") or ""))
        chain = data.get("chain") or _CHAIN_BY_KIND.get(kind, CHAIN_WATCH)
        # 旧版状态迁移：calib→calib1；链接/显式媒体链补齐 transcribe。
        migrated = []
        for k in chain:
            if k == "transcribe":
                if kind in ("link", "video", "audio") and k not in migrated:
                    migrated.append(k)
                continue
            if k == "calib":
                k = STAGE_CALIB1
            if k not in migrated and k in STAGE_ORDER:
                migrated.append(k)
        if kind in ("link", "video", "audio") and STAGE_TRANSCRIBE not in migrated:
            pos = migrated.index(STAGE_DOWNLOAD) + 1 if STAGE_DOWNLOAD in migrated else 0
            migrated.insert(pos, STAGE_TRANSCRIBE)
        # 旧链补齐 publish（2026-11-25）：有校准链的任务在 package 前插发布素材阶段
        if STAGE_PUBLISH not in migrated and STAGE_CALIB1 in migrated:
            if STAGE_PACKAGE in migrated:
                migrated.insert(migrated.index(STAGE_PACKAGE), STAGE_PUBLISH)
            else:
                migrated.append(STAGE_PUBLISH)
        if job.skip_package and STAGE_PACKAGE in migrated:
            migrated.remove(STAGE_PACKAGE)
        job.chain = migrated or list(_CHAIN_BY_KIND.get(kind, CHAIN_WATCH))
        job.stages = {k: {"state": WAITING, "error": "", "reason": "",
                          "out": "", "ts": 0.0} for k in job.chain}
        job.files = {k: list(v) for k, v in (data.get("files") or {}).items()}
        job.created = float(data.get("created") or time.time())
        for k, st in (data.get("stages") or {}).items():
            if k == "calib":
                k = STAGE_CALIB1
            if k in job.stages:
                job.stages[k].update({
                    "state": st.get("state", WAITING),
                    "error": str(st.get("error") or ""),
                    "reason": str(st.get("reason") or ""),
                    "out": str(st.get("out") or ""),
                    "ts": float(st.get("ts") or 0.0),
                    "auto_skip": bool(st.get("auto_skip")),
                    "no_content": bool(st.get("no_content")),
                    "content_sig": list(st.get("content_sig") or []),
                    "recover": int(st.get("recover") or 0)})
        # 校准血缘：重启后仍需用它定位 run.events.jsonl 还原块进度。
        job.active_lineage_id = str(data.get("active_lineage_id") or "")
        return job


# ============================ 链接任务的下载执行体 ============================
#: 与下载页 DownloadPage.SUB_LANGS 保持同一份多语言兜底列表
DEFAULT_SUB_LANGS = "en,zh,ja,zh-Hans,zh-Hant,ko,es,fr,de"
_YTDLP_PCT_RE = re.compile(r"\[download\]\s+([\d.]+)%")


def _srt_state(folder, before=None):
    """目录里 .srt 的快照；给了 before 就只返回新增/刚改写的那些（与下载页同款）。"""
    now = {}
    try:
        names = os.listdir(folder)
    except OSError:
        return {} if before is None else []
    for name in names:
        if not name.lower().endswith(".srt"):
            continue
        p = os.path.join(folder, name)
        try:
            st = os.stat(p)
        except OSError:
            continue
        now[p] = (st.st_mtime_ns, st.st_size)
    if before is None:
        return now
    return sorted(p for p, sig in now.items() if before.get(p) != sig)


def _run_ytdlp(ctx, cmd):
    """跑一条 yt-dlp 命令：逐行透出日志、解析下载进度。返回 (rc, lines)。"""
    try:
        proc = engine.popen_process(cmd, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, bufsize=1)
    except Exception as e:  # noqa: BLE001
        ctx.log(f"[错误] 无法启动下载器: {e}")
        return 1, []
    ctx.register(proc)
    lines = []
    try:
        for raw in proc.stdout:
            if ctx.cancel.is_set():
                kill_process_tree(proc)
                break
            line = engine.decode_bytes_any(raw).rstrip()
            if not line:
                continue
            lines.append(line)
            m = _YTDLP_PCT_RE.search(line)
            if m:
                ctx.progress(float(m.group(1)))
            elif "WARNING" not in line and "Deprecated" not in line:
                ctx.log("  " + line)
        return proc.wait(), lines
    finally:
        ctx.register(None)


def _ytdlp_with_retry(ctx, cmd, attempts=4):
    """带风控重试的 yt-dlp（412 / 403 / 429 / "Sign in to confirm" 等）。

    判定复用引擎的 `ytdlp_error_retryable` —— 与下载页、信息提取**同一份
    口径**。此前这里只认 412 与 "Unable to download webpage"，而 YouTube
    直链失效 / 节点 IP 被判风控回的正是 403，于是流水线任务"下载失败"、
    到下载页手动重试却能成功（实测踩到，v1.16.2 修正）。
    """
    wait = 6
    rc, lines = 1, []
    for i in range(attempts):
        rc, lines = _run_ytdlp(ctx, cmd)
        if rc == 0:
            return 0, lines
        joined = "\n".join(lines)
        if not engine.ytdlp_error_retryable(joined):
            return rc, lines               # 确定性错误：重试无意义，别白等
        if i < attempts - 1:
            ctx.log(f"[重试] 站点风控/网络抖动（{engine.ytdlp_err_brief(joined)}），"
                    f"{wait}s 后重试 ({i + 2}/{attempts}) ...")
            time.sleep(wait)
            wait *= 2
    return rc, lines


class _PipelineJobRunner:
    """把 pipeline 现有的逐行 runner 适配成 core job 的 YtdlpRunner。"""

    def __init__(self, ctx):
        self.ctx = ctx

    def run(self, cmd, *, phase="download"):
        from core.download.job import RunResult
        rc, lines = _run_ytdlp(self.ctx, list(cmd))
        return RunResult(rc, tuple(lines))


def _download_link_run_job(job, ctx):
    """链接任务走统一 job 层；2026-12-08 起与下载页共用同一会话装配
    （build_download_session）：cancel/register、代理节点锁、原语言字幕、
    探测结果复用全对齐，消除适配器漂移。旧实现保留为 legacy（VT_DL_ORCH）。"""
    from core.download import probe_cache
    from core.download.job import run_download_job
    from core.download.session import build_download_session
    ytdlp = engine.ensure_ytdlp()
    ffmpeg, _ = ctx.ffmpeg()

    # 下载页探测过的同链接（TTL 内）直接复用 info，免二次提取撞风控/半开连接。
    raw = probe_cache.take(job.url)
    meta = None
    if raw:
        try:
            meta = json.loads(raw) or {}
        except ValueError:
            meta = None
        if meta:
            ctx.log("[流水线] 复用下载页探测结果，跳过重新提取")

    def on_ready(folder, title, _meta):
        job.dir = folder
        if title:
            job.name = title

    spec, hooks = build_download_session(
        job.url, dest_root=ctx.download_root(),
        raw_info=raw or "", meta=meta,
        with_subs=True,
        cancel=getattr(ctx, "cancel", None),
        register=getattr(ctx, "register", None),
        log=lambda m, lv="dim": ctx.log(m),
        progress=ctx.progress,
        on_ready=on_ready,
        detect_language=engine.ai_detect_language,
        normalize_srt=engine.normalize_rolling_srt,
        ytdlp=ytdlp, ffmpeg=ffmpeg,
        lock_proxy=True, require_video=True,
    )
    result = run_download_job(spec, hooks)
    if result.cancelled:
        raise RuntimeError("用户已取消")
    if not result.ok:
        raise RuntimeError(result.error or "视频下载失败")
    job.video = result.video
    ctx.progress(100.0)
    try:
        size = engine.format_size(os.path.getsize(result.video))
    except OSError:
        size = "?"
    ctx.log("[下载完成] %s (%s)" % (os.path.basename(result.video), size))
    return result.folder


def _download_link_run(job, ctx):
    """链接任务：原片 + 字幕 + 封面 + 信息一次性下载到位。

    与下载页同一套引擎原语（ensure_ytdlp / fetch_info_json / output_template /
    normalize_rolling_srt / write_info_txt / make_cover_1280x720），只是不带
    画质选择 UI —— 固定取检测到的最高画质（≥720p 的第一档）。
    """
    from core.download.job import download_orchestrator
    if download_orchestrator(default="job") == "job":
        return _download_link_run_job(job, ctx)
    url = job.url
    if not url:
        raise RuntimeError("任务缺少链接")
    ytdlp = engine.ensure_ytdlp()
    ffmpeg, _ = ctx.ffmpeg()
    proxy_args = engine.ytdlp_proxy_args()
    if proxy_args:
        ctx.log(f"[代理] 下载经本地代理 {proxy_args[1]}")
    ctx.progress(1.0)

    # 1) 视频信息（fetch_info_json 自带 4 次/退避重试）
    raw = engine.fetch_info_json(ytdlp, url, log=ctx.log)
    if not raw:
        raise RuntimeError("无法获取视频信息（站点风控或网络异常）")
    try:
        meta = json.loads(raw)
    except ValueError:
        meta = {}
    title = str(meta.get("title") or "").strip() or "video"
    dest_root = ctx.download_root()
    folder = engine.unique_folder(dest_root, engine.sanitize_folder_name(title, "video"))
    os.makedirs(folder, exist_ok=True)
    job.dir = folder
    job.name = title
    ctx.log(f"[下载] {title} → {folder}")
    ctx.progress(3.0)

    info_path = engine.save_info_json(raw)
    try:
        best = []
        try:
            best = engine.parse_qualities(raw) or []
        except Exception:  # noqa: BLE001
            best = []
        fid = best[0]["format_id"] if best else ""
        height = best[0].get("height") if best else 0
        # YouTube 直链（videoplayback）单条服务能力有限——约 5 次请求 / 数十 MB
        # 即失效回 403，大文件几乎必然失败。HLS 每片独立取、可并发 → 优先 HLS。
        alt = engine.hls_alt_format(meta, fid) if fid else None
        prefer = bool(alt) and engine.ytdlp_prefer_hls()
        use_fid = alt if prefer else fid
        fmt = f"{use_fid}+ba/b" if use_fid else "bv*+ba/b"
        if prefer:
            ctx.log(f"[策略] 直链单条服务能力有限，改用 HLS 分片源 {alt}"
                    f"（分片并发 {engine.YTDLP_CONCURRENT_FRAGMENTS}）")
        # ⚠️ `--http-chunk-size`、游客 cookie、分片并发/超时（COMMON_ARGS）都必须
        #    与下载页保持一致：
        #    · YouTube 直链强制 Range 请求，缺分片就一律 403（看着像风控）；
        #    · 无 cookie 时更容易撞 "Sign in to confirm you're not a bot"；
        #    · 缺 --socket-timeout 时代理断连会干等（实测卡过 9 分钟）。
        opts = ["-f", fmt, "--merge-output-format", "mp4",
                "--ffmpeg-location", os.path.dirname(ffmpeg),
                "--newline", "--no-playlist",
                "--http-chunk-size", engine.YTDLP_CHUNK_SIZE,
                # ⚠ 必须用函数 ytdlp_dl_args()：A3-1 拆分把原常量
                #   YTDLP_DL_COMMON_ARGS 改成了「每次调用重新生成」的函数
                #   （吃 VT_YTDLP_FRAGMENTS 运行期覆盖）。旧常量已不存在，
                #   写成 engine.YTDLP_DL_COMMON_ARGS 会让链接任务下载阶段
                #   必抛 AttributeError（_selftest_core_api 已加防回归断言）。
                *engine.ytdlp_dl_args(),
                "--write-thumbnail", "--convert-thumbnails", "jpg",
                *proxy_args,
                *engine.ytdlp_cookie_args(log=ctx.log),
                "-o", engine.output_template(folder)]
        # 2) 视频本体：先复用检测结果，CDN 过期再退回链接重提
        rc, lines = _run_ytdlp(ctx, [ytdlp, "--load-info-json", info_path, *opts])
        if rc != 0:
            ctx.log("[下载] 复用检测结果失败（多为 CDN 链接过期），改用链接重新提取")
            ctx.progress(0.0)
            rc, lines = _ytdlp_with_retry(ctx, [ytdlp, *opts, url])
        if rc != 0:
            # 2b) 换另一个源兜底：HLS 优先 → 退回直链；直链优先 → 改走 HLS
            other = fid if prefer else alt
            if other and other != use_fid:
                opts_alt = list(opts)
                try:
                    opts_alt[opts_alt.index("-f") + 1] = f"{other}+ba/b"
                except (ValueError, IndexError):
                    opts_alt += ["-f", f"{other}+ba/b"]
                ctx.log(f"[下载] 改用备用源 {other} 重试")
                ctx.progress(0.0)
                rc, lines = _ytdlp_with_retry(ctx, [ytdlp, *opts_alt, url])
        if rc != 0:
            raise RuntimeError(
                f"视频下载失败（退出码 {rc}）："
                f"{engine.ytdlp_err_brief(chr(10).join(lines))}")
        # 3) 字幕：按标题语言优先，空手再用多语言兜底（与下载页同策略）
        _fetch_subs_for_job(job, ctx, ytdlp, url, folder, info_path, title)
        # 4) 信息 txt + 封面
        try:
            engine.write_info_txt(folder, meta, f"{height}p" if height else "")
            ctx.log("[打包] 视频信息.txt 已生成")
        except Exception as e:  # noqa: BLE001
            ctx.log(f"[打包] 视频信息.txt 写入失败: {e}")
        if engine.make_cover_1280x720(ffmpeg, folder):
            ctx.log("[打包] 封面.jpg（1280x720）已生成")
        else:
            ctx.log("[打包] 该视频无可用封面，已跳过封面步骤")
    finally:
        try:
            os.remove(info_path)
        except OSError:
            pass
    # 5) 定位成品视频（目录里最大的 mp4）
    mp4s = []
    try:
        for name in os.listdir(folder):
            if name.lower().endswith(".mp4"):
                p = os.path.join(folder, name)
                try:
                    mp4s.append((os.path.getsize(p), p))
                except OSError:
                    pass
    except OSError:
        pass
    if not mp4s:
        raise RuntimeError("下载完成但没有找到 mp4 文件")
    mp4s.sort(reverse=True)
    job.video = mp4s[0][1]
    ctx.progress(100.0)
    ctx.log(f"[下载完成] {os.path.basename(job.video)} "
            f"（{engine.format_size(mp4s[0][0])}）")
    return folder


def _fetch_subs_for_job(job, ctx, ytdlp, url, folder, info_path, title):
    """给链接任务拉字幕（下载页 _fetch_subtitles 的引擎侧等价实现）。"""
    sub_langs = DEFAULT_SUB_LANGS
    code = ""
    try:
        code = engine.ai_detect_language(title) or ""
    except Exception:  # noqa: BLE001
        code = ""
    if code:
        langs = engine.ytdlp_sub_langs(code, "")
        if langs:
            sub_langs = langs
            ctx.log(f"[字幕] 标题语言 {code}，按标题语言拉取字幕（{langs}）")
    proxy_args = engine.ytdlp_proxy_args()
    before = _srt_state(folder)
    opts = ["--skip-download", "--newline", "--no-playlist",
            "--socket-timeout", "15", "--retries", "3",
            "--write-subs", "--write-auto-subs", "--sub-langs", sub_langs,
            "--sub-format", "srt/best", "--convert-subs", "srt",
            *proxy_args,
            *engine.ytdlp_cookie_args(log=ctx.log),   # 与下载页一致（反风控）
            "-o", engine.output_template(folder)]
    rc = 1
    if info_path and os.path.isfile(info_path):
        rc, _ = _run_ytdlp(ctx, [ytdlp, "--load-info-json", info_path, *opts])
    if rc != 0:
        rc, _ = _ytdlp_with_retry(ctx, [ytdlp, *opts, url])
    fresh = _srt_state(folder, before)
    if not fresh and sub_langs != DEFAULT_SUB_LANGS:
        ctx.log("[字幕] 首轮没取到字幕，改用多语言列表补拉一次")
        retry_opts = list(opts)
        k = retry_opts.index("--sub-langs")
        retry_opts[k + 1] = DEFAULT_SUB_LANGS
        _ytdlp_with_retry(ctx, [ytdlp, *retry_opts, url])
        fresh = _srt_state(folder, before)
    # 统一命名：`<视频名>_<语言>.srt`（与下载页/媒体服务同口径）
    fresh = rename_downloaded_subtitles(folder, fresh, title)
    fixed = 0
    for p in fresh:
        try:
            if engine.normalize_rolling_srt(p):
                fixed += 1
        except Exception:  # noqa: BLE001
            pass
    if fresh:
        extra = f"，其中 {fixed} 份做了去重叠整理" if fixed else ""
        ctx.log(f"[字幕] 已下载 {len(fresh)} 份字幕（.srt）{extra}")
    else:
        ctx.log("[字幕] 未取到字幕 —— 后续翻译/校准阶段将自动跳过，"
                "可在「字幕处理」页手动转录后再补跑")


# ============================ 字幕翻译（谷歌） ============================
_GT_URL = "https://translate.googleapis.com/translate_a/single"
_GT_BATCH_CHARS = 1200     # 单次请求的字符上限（保守，避免 413/限流）
_GT_BATCH_LINES = 40       # 单次请求的行数上限
_GT_RETRIES = 3
_CUE_ID_RE = re.compile(r"^\s*\d+\s*$")
_CUE_TIME_RE = re.compile(
    r"^\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}.*$")


def _gt_request(text, target="zh-CN", proxy="", timeout=20):
    """调一次谷歌翻译（gtx 免费端点），返回译文。失败抛异常。"""
    import urllib.parse
    import urllib.request
    params = urllib.parse.urlencode(
        {"client": "gtx", "sl": "auto", "tl": target, "dt": "t", "q": text})
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler(
            {"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)
    req = urllib.request.Request(
        f"{_GT_URL}?{params}", headers={"User-Agent": "Mozilla/5.0"})
    with opener.open(req, timeout=timeout) as resp:
        data = json.loads(engine.decode_bytes_any(resp.read()))
    segs = data[0] if isinstance(data, list) and data else []
    return "".join(s[0] for s in segs if isinstance(s, list) and s)


def _google_translate_lines(lines, target="zh-CN", proxy="", log=None):
    """批量翻译文本行，返回等长译文列表；单批彻底失败抛异常（阶段可重试）。"""
    out = [""] * len(lines)
    active = [i for i, t in enumerate(lines) if t.strip()]
    batches, cur, size = [], [], 0
    for i in active:
        if cur and (size + len(lines[i]) + 1 > _GT_BATCH_CHARS
                    or len(cur) >= _GT_BATCH_LINES):
            batches.append(cur)
            cur, size = [], 0
        cur.append(i)
        size += len(lines[i]) + 1
    if cur:
        batches.append(cur)
    for bi, batch in enumerate(batches):
        text = "\n".join(lines[i] for i in batch)
        got = None
        for attempt in range(_GT_RETRIES):
            try:
                got = _gt_request(text, target=target, proxy=proxy)
                break
            except Exception as e:  # noqa: BLE001
                if log:
                    log(f"[翻译] 批次 {bi + 1}/{len(batches)} 失败"
                        f"（{attempt + 1}/{_GT_RETRIES}）：{e}")
                time.sleep(1.5 * (attempt + 1))
        if got is None:
            raise RuntimeError(f"谷歌翻译请求失败（批次 {bi + 1}/{len(batches)}）")
        parts = got.split("\n")
        if len(parts) == len(batch):
            for i, t in zip(batch, parts):
                out[i] = t.strip()
        else:
            # 行数没对齐（谷歌合并/拆句了）：退化为逐行翻译兜底
            if log:
                log(f"[翻译] 批次 {bi + 1} 返回行数不齐"
                    f"（{len(parts)} vs {len(batch)}），逐行重译")
            for i in batch:
                try:
                    out[i] = _gt_request(lines[i], target=target,
                                         proxy=proxy).strip()
                except Exception:  # noqa: BLE001
                    out[i] = lines[i]
    return out


def _bing_translate_lines(lines, target="zh-Hans", log=None):
    """必应（Edge 免认证端点）批量翻译文本行；失败显式抛错，不回落原文。"""
    import types
    import features.translate.engine_translate as engine_translate
    out = [""] * len(lines)
    active = [i for i, t in enumerate(lines) if t.strip()]
    batches, cur, size = [], [], 0
    for i in active:
        if cur and (size + len(lines[i]) + 1 > _GT_BATCH_CHARS
                    or len(cur) >= _GT_BATCH_LINES):
            batches.append(cur)
            cur, size = [], 0
        cur.append(i)
        size += len(lines[i]) + 1
    if cur:
        batches.append(cur)
    if not batches:
        return out
    tr = engine_translate.make_translator("bing", target_language=target)
    for bi, batch in enumerate(batches):
        chunk = [types.SimpleNamespace(original_text=lines[i],
                                       translated_text="")
                 for i in batch]
        tr.translate(chunk)
        if any(d.translated_text == engine_translate.ERROR_MARK for d in chunk):
            raise RuntimeError(f"必应翻译失败（批次 {bi + 1}/{len(batches)}）")
        for i, d in zip(batch, chunk):
            out[i] = (d.translated_text or "").strip()
        if log and (bi + 1) % 5 == 0:
            log(f"[翻译] 必应 {bi + 1}/{len(batches)} 批")
    return out


def _normalize_nl(text):
    """坏换行归一：`\\r\\r\\n` / `\\r\\n` / `\\r` → `\\n`。

    历史 bug（v1.14~v1.17）：文本自带 `\\r\\n` 时再经文本模式 write_text_utf8
    写出会被二次翻译成 `\\r\\r\\n`，落盘后每行之间多一个空行 —— 播放器多半
    能容错，但按空行分块的 srt 解析会全乱。写出前先归一成 `\\n`，让
    write_text_utf8 的换行转换（Windows → `\\r\\n`）只做一次。
    """
    return text.replace("\r\r\n", "\n").replace("\r\n", "\n").replace("\r", "\n")


def _parse_srt_cues(text):
    """把 srt 拆成块列表：[ [行, 行, ...], ... ]（按空行分隔，保持原始顺序）。"""
    blocks, cur = [], []
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if line.strip():
            cur.append(line)
        elif cur:
            blocks.append(cur)
            cur = []
    if cur:
        blocks.append(cur)
    return blocks


def _nonempty_file(path):
    """文件存在且非空。0 字节的字幕（下载失败留下的空壳）一律当作「没有字幕」。"""
    try:
        return bool(path) and os.path.isfile(path) and os.path.getsize(path) > 0
    except OSError:
        return False


def _srt_has_body(path):
    """srt 是否真有可处理的正文：0 字节，或只有序号/时间轴的块都不算。"""
    if not _nonempty_file(path):
        return False
    try:
        blocks = _parse_srt_cues(engine.read_text_any(path))
    except Exception:  # noqa: BLE001
        return False
    for block in blocks:
        for line in block:
            s = line.strip()
            if s and not _CUE_ID_RE.match(s) and not _CUE_TIME_RE.match(s):
                return True
    return False


def _job_subtitle_sig(job):
    """当前字幕候选的 [路径, mtime_ns, 大小] 快照（JSON 可序列化）。

    用于判断「字幕内容相对阶段跳过时有没有补上/改写」：no_content 型跳过
    只有在字幕快照发生变化后才允许复活，避免「空字幕→跳过→立刻复活」死循环。
    """
    cands = []
    for key in (STAGE_TRANSLATE, STAGE_CALIB1, STAGE_CALIB2):
        p = job.stage_out(key)
        if p:
            cands.append(p)
    cands.extend(job.files.get("subtitle") or [])
    sig, seen = [], set()
    for p in cands:
        if not p or p in seen or not str(p).lower().endswith(".srt"):
            continue
        seen.add(p)
        try:
            st = os.stat(p)
        except OSError:
            continue
        sig.append([p, st.st_mtime_ns, st.st_size])
    return sig


def _chinese_ratio(text):
    """中文字符占全部字母类字符的比例（无字母时：有汉字=1，否则 0）。"""
    han = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    letters = sum(1 for ch in text if ch.isalpha())
    if not letters:
        return 1.0 if han else 0.0
    return han / float(letters)


_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_BILINGUAL_CACHE = {}
_SUBTITLE_SUFFIX_ORDER = (
    ".official.zh.srt", ".zh.srt", ".bilingual.srt", ".srt", ".ass", ".vtt")


def _subtitle_sort_key(path):
    name = os.path.basename(path).lower()
    for index, suffix in enumerate(_SUBTITLE_SUFFIX_ORDER):
        if name.endswith(suffix):
            return index, name
    return len(_SUBTITLE_SUFFIX_ORDER), name


def _classify_input(path):
    """显式输入类型：folder / video / audio / subtitle / text / None。"""
    if os.path.isdir(path):
        return "folder"
    ext = os.path.splitext(path)[1].lower()
    if ext in _INPUT_VIDEO_EXTS:
        return "video"
    if ext in _INPUT_AUDIO_EXTS:
        return "audio"
    if ext in _INPUT_SUBTITLE_EXTS:
        return "subtitle"
    if ext in _INPUT_TEXT_EXTS:
        return "text"
    return None


_LINK_LINE_RE = re.compile(r"^https?://\S+$", re.I)


def _is_bare_link_line(line):
    """整行就是一条 http(s) 链接（不带标题/说明等前后缀）。"""
    return bool(_LINK_LINE_RE.match(line))


def _looks_like_link_list(text):
    """整份文本是否就是纯链接清单：非空、非 # 注释行全部是裸链接。

    文件夹递归接管时用：投稿信息里的“视频信息.txt”会把原简介里的
    社交/频道链接单独成行地抄进来，不能当成待下载链接任务导入。
    """
    seen = 0
    for raw in str(text or "").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if not _is_bare_link_line(line):
            return False
        seen += 1
    return seen > 0


_LANG_TOKEN = (r"en|eng|ja|jpn|ko|kor|zh|chs|cht|zh-hans|zh-hant|"
               r"zh-cn|zh-tw|fr|de|es|ru")
_QUALITY_TOKEN = r"2160p|1440p|1080p|720p|480p|60fps|30fps|24fps"
_LANG_SUFFIX_RE = re.compile(r"[_.-](?:" + _LANG_TOKEN + r")$", re.I)
_VARIANT_TOKEN_RE = re.compile(
    r"[_.-](?:(?:" + _LANG_TOKEN + r")|(?:" + _QUALITY_TOKEN + r"))", re.I)
_VARIANT_SEQUENCE_RE = re.compile(
    r"(?:[_.-](?:(?:" + _LANG_TOKEN + r")|(?:" + _QUALITY_TOKEN + r")))+", re.I)


def _project_base_stem(path):
    stem = os.path.splitext(os.path.basename(path))[0]
    for suffix in (".official.zh", ".bilingual", ".calib2", ".calib", ".asr", ".zh"):
        if stem.lower().endswith(suffix):
            stem = stem[:-len(suffix)]
    return stem


def _strip_project_variants(stem):
    return _VARIANT_TOKEN_RE.sub("", stem).strip("_.-")


def _project_anchors(jobs):
    """同目录媒体锚点：去掉已知语言/质量后缀后的主干名。"""
    anchors = set()
    for job in jobs:
        if job.kind not in ("video", "audio"):
            continue
        stem = _project_base_stem(job.source_path or job.video)
        anchor = _strip_project_variants(stem)
        if anchor:
            anchors.add(anchor.lower())
    return anchors


def _project_key(job, anchors):
    directory = os.path.normcase(os.path.abspath(job.dir))
    stem = _project_base_stem(job.source_path or job.video).lower()
    for anchor in anchors:
        if stem == anchor:
            return directory, anchor
        if stem.startswith(anchor):
            rest = stem[len(anchor):]
            if rest and _VARIANT_SEQUENCE_RE.fullmatch(rest):
                return directory, anchor
    return directory, stem


def _progress_key(job):
    """阶段越靠后越高；同阶段 running > ready > failed > waiting。"""
    passed = {DONE, SKIPPED}
    frontier = len(STAGE_ORDER) + 1
    current_state = DONE
    for key in job.chain:
        if job.state(key) not in passed:
            frontier = STAGE_ORDER.index(key)
            current_state = job.state(key)
            break
    weight = {RUNNING: 4, READY: 3, WAITING: 2, FAILED: 1}.get(current_state, 0)
    done_count = sum(1 for key in job.chain if job.state(key) == DONE)
    input_rank = 0
    if job.kind == "subtitle":
        source = job.source_path or ((job.files.get("subtitle") or [""])[0])
        if source and _is_bilingual_srt(source):
            input_rank = 3
        else:
            try:
                input_rank = 2 if _chinese_ratio(engine.read_text_any(source)) > 0.3 else 1
            except OSError:
                input_rank = 1
    return frontier, weight, done_count, input_rank, job.created


def _ensure_srt(path):
    """ASS/SSA/VTT 先转 SRT；SRT 原样返回。失败返回空串。"""
    if path.lower().endswith(".srt"):
        return path
    folder = os.path.join(WORK_ROOT, "subtitle_converts")
    os.makedirs(folder, exist_ok=True)
    key = hashlib.md5(os.path.normcase(os.path.abspath(path)).encode("utf-8")).hexdigest()[:12]
    out = os.path.join(folder, key + ".srt")
    try:
        if os.path.isfile(out) and os.path.getmtime(out) >= os.path.getmtime(path):
            return out
        ffmpeg, _ = engine.ensure_ffmpeg()
        result = subprocess.run(
            [ffmpeg, "-y", "-nostdin", "-i", path, out],
            capture_output=True, timeout=120, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if result.returncode == 0 and os.path.isfile(out) and os.path.getsize(out) > 0:
            return out
    except Exception:  # noqa: BLE001
        pass
    return ""


def _iter_folder_files(folder):
    """递归枚举可接管文件；跳过缓存、产物与版本控制目录。"""
    for root, dirs, files in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if d not in _INPUT_SKIP_DIRS
                         and not d.startswith("."))
        for name in sorted(files):
            if name.startswith("."):
                continue
            path = os.path.join(root, name)
            if _classify_input(path) in ("video", "audio", "subtitle", "text"):
                yield path


def _companion_subtitles(media_path):
    """同目录同名字幕，优先官方中文/双语，其次原文字幕。"""
    folder = os.path.dirname(os.path.abspath(media_path))
    stem = os.path.splitext(os.path.basename(media_path))[0].lower()
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    media_norm = os.path.normcase(os.path.abspath(media_path))
    out = []
    for name in names:
        path = os.path.join(folder, name)
        if os.path.normcase(os.path.abspath(path)) == media_norm:
            continue
        if not os.path.isfile(path):
            continue
        if os.path.splitext(name)[1].lower() not in _INPUT_SUBTITLE_EXTS:
            continue
        base = os.path.splitext(name)[0].lower()
        if base == stem or base.startswith(stem + "."):
            srt = _ensure_srt(path)
            if srt:
                out.append(srt)
    return sorted(out, key=_subtitle_sort_key)


def _is_bilingual_srt(path):
    """字幕是否已含中文译文：同一 cue 同时有中文行与非中文行。"""
    try:
        st = os.stat(path)
        key = (os.path.abspath(path), int(st.st_size), int(st.st_mtime_ns))
    except (OSError, TypeError, ValueError):
        return False
    hit = _BILINGUAL_CACHE.get(key)
    if hit is not None:
        return hit
    name = os.path.basename(path).lower()
    if name.endswith((".official.zh.srt", ".zh.srt", ".bilingual.srt")):
        _BILINGUAL_CACHE[key] = True
        return True
    try:
        blocks = _parse_srt_cues(engine.read_text_any(path))[:200]
    except OSError:
        return False
    bilingual = 0
    total = 0
    for block in blocks:
        lines = [line.strip() for line in block
                 if line.strip() and not _CUE_ID_RE.match(line)
                 and not _CUE_TIME_RE.match(line)]
        if not lines:
            continue
        total += 1
        has_zh = any(_CJK_RE.search(line) for line in lines)
        has_other = any(any(ch.isalpha() for ch in line) and not _CJK_RE.search(line)
                        for line in lines)
        if has_zh and has_other:
            bilingual += 1
    result = total > 0 and bilingual >= max(1, int(total * 0.6 + 0.999))
    if len(_BILINGUAL_CACHE) > 512:
        _BILINGUAL_CACHE.clear()
    _BILINGUAL_CACHE[key] = result
    return result


def _pick_source_srt(job, for_translate=False):
    """挑待处理字幕：已翻译/校准产物优先；否则双语字幕优先于原文字幕。

    for_translate=True（翻译阶段选源）时必须排除翻译阶段自己的产物：
    否则续跑时 _pick_source_srt 返回旧 zh.srt（双语）→ translate ready
    判「已是双语」自动跳过，calib 却拿旧译文校准；且 _reusable(zh.srt,
    [zh.srt]) 恒真，翻译永不重跑——即使后来取到了更好的原文字幕
    （2026-12-09 实测：YT 自动字幕已取到，整条链仍在校准 ASR 旧译文）。
    """
    if not for_translate:
        p = job.stage_out(STAGE_TRANSLATE)
        if _nonempty_file(p):
            return p
    # 0 字节的 .srt 是下载失败留下的空壳，不是可用字幕（2026-12-21：
    # 它就是让 transcribe 误判「已有字幕」跳过、translate 误判「没有正文」的元凶）
    srts = [p for p in (job.files.get("subtitle") or [])
            if p.lower().endswith(".srt") and _nonempty_file(p)]
    if not srts:
        return ""
    bilingual = [p for p in srts if _is_bilingual_srt(p)]
    if bilingual:
        return sorted(bilingual, key=_subtitle_sort_key)[0]
    scored = []
    for p in srts:
        try:
            ratio = _chinese_ratio(engine.read_text_any(p))
        except OSError:
            continue
        scored.append((ratio, p))
    if not scored:
        return ""
    scored.sort(key=lambda t: (t[0], os.path.basename(t[1]).lower()))
    return scored[0][1]


def _translate_srt_file(src, out, ctx):
    """把 src 翻译成中文并写成**双语** srt（原文在上、译文在下），时间轴不动。"""
    text = engine.read_text_any(src)
    blocks = _parse_srt_cues(text)
    # 收集所有正文行（前两行的序号/时间轴不翻译；正文行可能含内嵌时间样式行）
    body_idx, body_lines = [], []
    for bi, block in enumerate(blocks):
        for li, line in enumerate(block):
            if li < 2 and (_CUE_TIME_RE.match(line) or _CUE_ID_RE.match(line)):
                continue
            body_idx.append((bi, li))
            body_lines.append(line)
    if not body_lines:
        raise SkipStage("字幕没有可翻译的正文", no_content=True)
    if _chinese_ratio("\n".join(body_lines)) > 0.3:
        raise SkipStage("字幕已是中文，无需翻译")
    ctx.log(f"[翻译] 必应翻译 {len(body_lines)} 行 "
            f"（源：{os.path.basename(src)}，目标：zh-Hans）")
    try:
        _run_cancellable_cli(ctx, [
            "translate", src, "--engine", "bing", "--to", "zh-Hans",
            "--threads", "1", "--batch", "40", "--out", out])
    except Exception as exc:  # noqa: BLE001 - 必应不可用时保留谷歌兜底
        if ctx.cancel.is_set():
            raise
        ctx.log(f"[翻译] 必应失败（{exc}），改用谷歌兜底")
        try:
            os.remove(out)
        except OSError:
            pass
        _run_cancellable_cli(ctx, [
            "translate", src, "--engine", "google", "--to", "zh-CN",
            "--threads", "1", "--batch", "40", "--out", out])
    if not os.path.isfile(out) or os.path.getsize(out) <= 0:
        raise RuntimeError("翻译失败：未生成双语字幕")
    _mark_reusable(out, [src])
    ctx.log(f"[翻译] 已生成双语字幕 {os.path.basename(out)}")
    return out


def job_status(chain, stages, kind, video, bootstrap=False, progress=0.0):
    """job 链 → (契约枚举, 人类可读文本)，Qt 与 daemon 的唯一口径。

    2026-12-08 下载链路修复：daemon 旧映射「任一 done 即整条 done」会把
    下载失败/等待中的任务显示成已完成。此函数复刻原 status_text 的逐链
    判定顺序，返回 (enum, text) 供两侧共用（契约 JobStatus 描述要求对齐）。
    """
    def state(k):
        return (stages.get(k) or {}).get("state", WAITING)

    if bootstrap and all(state(k) in (WAITING, READY) for k in chain):
        return "ready", "存量任务（点「执行」开始）"
    for k in chain:
        if state(k) == RUNNING:
            label = STAGE_LABELS.get(k, k)
            if k == STAGE_DOWNLOAD and kind == "link" and progress:
                return "running", f"下载中 {progress:.0f}%"
            return "running", f"进行中：{label}"
        if state(k) == FAILED:
            return "failed", f"失败：{STAGE_LABELS.get(k, k)}"
        if state(k) == CANCELLED:
            return "cancelled", f"已取消：{STAGE_LABELS.get(k, k)}"
        if state(k) == READY:
            return "ready", f"待执行：{STAGE_LABELS.get(k, k)}"
    if state(STAGE_DOWNLOAD) == DONE and not video:
        return "waiting", "素材缺失（原视频已不在下载目录）"
    if not all(state(k) in (DONE, SKIPPED) for k in chain):
        return "waiting", "等待文件"
    # 「无内容」型跳过（空字幕 / 纯音乐无人声）走到终态不算完成。
    for k in chain:
        st = stages.get(k) or {}
        if st.get("state") == SKIPPED and st.get("no_content"):
            return "skipped", "已跳过：" + (st.get("reason") or "无内容可处理")
    return "done", "已完成"


class Ctx:
    """阶段执行上下文（执行体唯一能拿到的"外部世界"，不含任何控件）。"""

    def __init__(self, pipeline, job):
        self.pipeline = pipeline
        self.job = job
        self.registry = pipeline.registry
        self.engine = engine
        self.log = pipeline._log
        # 2026-12-08 下载链路修复：取消/进程登记全链贯通（与下载页同口径），
        # Pipeline.cancel 置位后下载阶段立即退出并杀 yt-dlp 进程树。
        self.cancel = pipeline._cancel_event_for(job.id)
        self.register = lambda proc: pipeline._register_proc(job.id, proc)

    def work_dir(self, job):
        d = os.path.join(WORK_ROOT, _safe_name(job.id or job.name))
        os.makedirs(d, exist_ok=True)
        return d

    def ffmpeg(self):
        return engine.ensure_ffmpeg()

    def download_root(self):
        """链接任务的落盘根目录（与下载页同一个「上次使用的下载目录」）。"""
        return engine.get_saved_download_dir()

    def proxy(self):
        """谷歌翻译用的 HTTP 代理：与 yt-dlp 同源（内置 mihomo），拿不到就直连。"""
        try:
            args = engine.ytdlp_proxy_args()
        except Exception:  # noqa: BLE001
            args = []
        return args[1] if len(args) >= 2 else ""

    def progress(self, pct):
        """下载进度（0~100）：写回 job 并节流刷新 UI。"""
        self.pipeline._set_progress(self.job, pct)

    def ai_enabled(self):
        if not self.pipeline.ai_calib:
            return False
        try:
            return bool(engine.ai_mod().is_enabled())
        except Exception:  # noqa: BLE001
            return False


class _Emitter(QObject):
    if _HAS_QT:
        state_changed = Signal(object)   # dict（见 Pipeline._emit）

    def __init__(self):
        if _HAS_QT:
            super().__init__()
        self._listeners = []
        if not _HAS_QT:
            self.state_changed = None

    def add_listener(self, cb):
        if callable(cb) and cb not in self._listeners:
            self._listeners.append(cb)
        return cb

    def _emit(self, payload):
        # ⚠️ 关闭后不得再碰 Qt 信号：窗口销毁 / QApplication 退出之后 emit 会
        #    打到已删除的 C++ 对象上，表现为收尾阶段的崩溃。listener 同理。
        if self._closed:
            return
        try:
            listeners = list(self._listeners)
        except Exception:  # noqa: BLE001
            listeners = []
        for cb in listeners:
            try:
                cb(payload)
            except Exception:  # noqa: BLE001
                pass
        if _HAS_QT and self.state_changed is not None:
            try:
                self.state_changed.emit(payload)
            except Exception:  # noqa: BLE001
                pass


class Pipeline(_Emitter):
    """流水线调度器（引擎侧）。"""

    def __init__(self, registry, auto=None, ai_calib=None,
                 state_path=None, log=None, ignite_existing=False, workers=None,
                 session_id=""):
        _Emitter.__init__(self)
        self.registry = registry
        #: 启动前就躺在目录里的"存量任务"是否也自动点火。默认 False：程序一启动
        #: 就把几十个历史视频全部重跑一遍（合并/校准/复制）代价太大，也未必是用户
        #: 想要的；存量任务停在 WAITING，由用户在流水线页点「执行」或打开开关。
        self.ignite_existing = bool(ignite_existing)
        #: 本次进程/app 会话标识。desktop 每次启动生成新值；daemon 崩溃后由
        #: 同一 Electron 进程重启时保持不变。状态文件里的 session 与当前不一致
        #: 说明是「新会话」（开机 / 重开应用），未完成任务只恢复看板、不自动点火。
        self.session_id = str(session_id or "")
        if not self.session_id:
            # 旧 daemon / 测试入口可能没有 --session-id。绝不能把空串当成
            # 有效会话：否则每次启动都被判「同会话」而自动续跑历史任务。
            self.session_id = str(os.environ.get("VT_PIPELINE_SESSION") or "")
        if not self.session_id:
            self.session_id = "proc-%s-%s" % (os.getpid(), int(time.time()))
        self.state_path = state_path or STATE_FILE
        self.ai_calib = self._cfg(CFG_AI, True) if ai_calib is None else bool(ai_calib)
        self.auto = self._cfg(CFG_AUTO, True) if auto is None else bool(auto)
        self.max_workers = (self._cfg_int(CFG_WORKERS, DEFAULT_WORKERS)
                            if workers is None else self._clamp_workers(workers))
        self.max_asr_workers = self._cfg_int(CFG_ASR_WORKERS, DEFAULT_ASR_WORKERS)
        self.max_calib_workers = self._cfg_int(CFG_CALIB_WORKERS, DEFAULT_CALIB_WORKERS)
        self.max_download_workers = self._cfg_int(CFG_DOWNLOAD_WORKERS, DEFAULT_DOWNLOAD_WORKERS)
        self.max_publish_workers = self._cfg_int(CFG_PUBLISH_WORKERS, DEFAULT_PUBLISH_WORKERS)
        self.max_output_workers = self._cfg_int(CFG_OUTPUT_WORKERS, DEFAULT_OUTPUT_WORKERS)
        self._agent_host = None
        self._agent_host_lock = threading.Lock()
        self._intake_depth = 0
        self.jobs = {}
        self._closed = False
        self._log_cb = log
        self._lock = threading.RLock()
        self._queue = []           # FIFO: [(job_id, stage_key)]
        self._workers = {}         # (job_id, stage_key) -> Thread（并发执行槽）
        self._running = set()      # 正在执行的 (job_id, stage_key)
        self._cancel_events = {}   # job_id -> threading.Event（用户取消标志）
        self._job_procs = {}       # job_id -> 当前 yt-dlp 子进程（取消时杀树）
        self._dismissed = {}       # job_id -> 视频指纹（「清空任务进度」后不再自动重建）
        self._eval_thread = None
        self._eval_pending = False
        self._first_sync_done = False   # 首轮同步（存量任务标记）只做一次
        self._last_progress_emit = 0.0
        self.boot_notes = []            # 启动恢复说明（daemon 挂上 listener 后回放）
        self._last_saved_blob = None    # 状态指纹（内容没变不写盘）
        self._last_emit_sig = None      # 推送指纹（内容没变不推 jobs 事件）
        self._dir_cache = {}            # 目录列举缓存：path -> (mtime_ns, ts, names)
        self._load()
        self._purge_watch_jobs()
        self._coalesce_explicit_jobs()

    # ---------- 配置 ----------
    @staticmethod
    def _cfg(key, default):
        try:
            v = engine.load_config().get(key)
        except Exception:  # noqa: BLE001
            v = None
        return default if v is None else bool(v)

    @staticmethod
    def _cfg_int(key, default):
        try:
            v = engine.load_config().get(key)
        except Exception:  # noqa: BLE001
            v = None
        try:
            return int(v)
        except (TypeError, ValueError):
            return int(default)

    @staticmethod
    def _clamp_workers(n):
        try:
            n = int(n)
        except (TypeError, ValueError):
            n = DEFAULT_WORKERS
        return max(MIN_WORKERS, min(MAX_WORKERS, n))

    @staticmethod
    def _set_cfg(key, value):
        try:
            cfg = engine.load_config()
            cfg[key] = bool(value)
            engine.save_config(cfg)
            return True
        except Exception:  # noqa: BLE001
            return False

    @staticmethod
    def _set_cfg_int(key, value):
        try:
            cfg = engine.load_config()
            cfg[key] = int(value)
            engine.save_config(cfg)
            return True
        except Exception:  # noqa: BLE001
            return False

    def set_auto(self, flag):
        """自动流水线开关（持久化到 data\\config.json）。关闭后仍索引、不点火。"""
        flag = bool(flag)
        with self._lock:
            self.auto = flag
        self._set_cfg(CFG_AUTO, flag)
        self._emit({"type": "auto", "auto": flag})
        if flag:
            self._schedule_evaluate()      # 打开瞬间补一次评估（补点火）
        return flag

    def set_ai_calib(self, flag):
        with self._lock:
            self.ai_calib = bool(flag)
        self._set_cfg(CFG_AI, flag)
        return flag

    def set_workers(self, n):
        """并发执行槽数量（1~8，持久化）。调大后立刻补泵，无需等下一轮评估。"""
        n = self._clamp_workers(n)
        with self._lock:
            self.max_workers = n
        self._set_cfg_int(CFG_WORKERS, n)
        self._emit({"type": "workers", "workers": n})
        self._emit_jobs()
        if self.auto:
            self._pump()
        self._log(f"[流水线] 字幕翻译并发：{n}")
        return n

    def set_asr_workers(self, n):
        n = self._clamp_workers(n)
        with self._lock:
            self.max_asr_workers = n
        self._set_cfg_int(CFG_ASR_WORKERS, n)
        self._emit({"type": "workers", "asrWorkers": n})
        self._emit_jobs()
        if self.auto:
            self._pump()
        self._log(f"[流水线] ASR 转录并发：{n}")
        return n

    def set_calib_workers(self, n):
        n = self._clamp_workers(n)
        with self._lock:
            self.max_calib_workers = n
        self._set_cfg_int(CFG_CALIB_WORKERS, n)
        self._emit({"type": "workers", "calibWorkers": n})
        self._emit_jobs()
        if self.auto:
            self._pump()
        self._log(f"[流水线] 校准并发：{n}")
        return n

    def set_download_workers(self, n):
        n = self._clamp_workers(n)
        with self._lock:
            self.max_download_workers = n
        self._set_cfg_int(CFG_DOWNLOAD_WORKERS, n)
        self._emit({"type": "workers", "downloadWorkers": n})
        self._emit_jobs()
        if self.auto:
            self._pump()
        self._log(f"[流水线] 下载/合并并发：{n}")
        return n

    def set_publish_workers(self, n):
        n = self._clamp_workers(n)
        with self._lock:
            self.max_publish_workers = n
        self._set_cfg_int(CFG_PUBLISH_WORKERS, n)
        self._emit({"type": "workers", "publishWorkers": n})
        self._emit_jobs()
        if self.auto:
            self._pump()
        self._log(f"[流水线] 发布素材并发：{n}")
        return n

    def set_output_workers(self, n):
        n = self._clamp_workers(n)
        with self._lock:
            self.max_output_workers = n
        self._set_cfg_int(CFG_OUTPUT_WORKERS, n)
        self._emit({"type": "workers", "outputWorkers": n})
        self._emit_jobs()
        if self.auto:
            self._pump()
        self._log(f"[流水线] 成品输出并发：{n}")
        return n

    def agent_host(self):
        """懒启动流水线专用 Agent Host（stdio，与桌面 Host 隔离）。"""
        with self._agent_host_lock:
            if self._agent_host is not None:
                return self._agent_host
            paths = resolve_host_paths(engine.APP_DIR)
            env = {
                "VT_PYTHON_ROOT": engine.APP_DIR,
                "VT_CALIB_ENGINE_ROOT": engine.APP_DIR,
                "VT_DATA_ROOT": engine.DATA_ROOT,
                # Host 重启后 lineageParams 内存为空，必须让默认 registry 仍指向
                # 流水线工作根；否则会退到系统临时目录并报「未知谱系」。
                "VT_CALIB_WORK_ROOT": WORK_ROOT,
                "VT_CALIB_MAX_CONCURRENCY": "8",
                "VT_HOST_LOG": os.path.join(engine.DATA_ROOT, "logs", "agent-host.log"),
            }
            self._agent_host = AgentHostClient(
                paths["entry"], paths["node"], env=env,
                log=self._log, on_event=self._on_agent_host_event)
            return self._agent_host

    def _on_agent_host_event(self, message):
        params = message.get("params") or {}
        event_type = str(params.get("type") or "")
        state = str(params.get("state") or "")
        if event_type in ("job.done", "job.failed", "job.cancelled") or state:
            self._log(f"[Agent Host] {event_type or state}")

    # ---------- 任务清理 ----------
    def clear_jobs(self):
        """清空「任务进度」：移除全部历史任务（已完成 / 失败 / 存量 / 待执行）。

        正在跑的阶段无法安全中断（子进程/线程是 daemon），所以对其所属 job
        打 `_drop_after_run` 标记：该阶段一结束就整条 job 一起消失，且不再
        接续后续阶段。所有被清理的 job 都记入 `_dismissed`（带视频指纹），
        避免下一轮目录评估又把同一批历史视频原地重建出来。

        返回 (立即清理数, 等当前阶段跑完后清理数)。
        """
        now, deferred = 0, 0
        with self._lock:
            running = {jid for jid, _key in self._running}
            for jid in list(self.jobs):
                job = self.jobs[jid]
                self._dismiss(job)
                if jid in running:
                    job._drop_after_run = True
                    deferred += 1
                    continue
                self.jobs.pop(jid, None)
                self._cancel_events.pop(jid, None)
                self._job_procs.pop(jid, None)
                now += 1
            self._queue = []            # 队列里的待执行项一并作废
        self._save()
        self._emit_jobs()
        self._log(f"[流水线] 已清空任务进度：{now} 个历史任务"
                  + (f"，{deferred} 个执行中（跑完即移除）" if deferred else ""))
        return now, deferred

    def _dismiss(self, job):
        """记下"这个任务被用户清掉了"：按视频指纹登记，换过文件就自动复活。"""
        try:
            fp = _file_fp(job.video) if job.video else ""
        except Exception:  # noqa: BLE001
            fp = ""
        if fp:
            self._dismissed[job.id] = fp
            # 链接任务：其下载目录里的视频会被目录评估当成新的 watch job 重建，
            # 所以还要把"派生的 watch id"一并登记，否则清完立刻又冒出来。
            try:
                self._dismissed[self._job_id(job.video)] = fp
            except Exception:  # noqa: BLE001
                pass
        else:
            self._dismissed[job.id] = ""

    def _is_dismissed(self, jid, video):
        """该 job 是否已被「清空任务进度」隐藏（视频没换过才隐藏）。"""
        if jid not in self._dismissed:
            return False
        old = self._dismissed[jid]
        cur = _file_fp(video) if video else ""
        if old and cur and old == cur:
            return True
        # 指纹对不上（文件被替换/重新下载/被移走）→ 撤销隐藏，让任务正常出现
        self._dismissed.pop(jid, None)
        return False

    # ---------- 任务创建 ----------
    def add_link(self, url):
        """新建链接任务（用户在流水线页填链接）。返回 (job_id, 提示文案)。"""
        url = str(url or "").strip()
        if not url.lower().startswith(("http://", "https://")):
            return None, "请填入有效的 http(s) 链接"
        jid = "link_" + hashlib.md5(url.encode("utf-8")).hexdigest()[:10]
        with self._lock:
            for job in self.jobs.values():
                if (job.id != jid and job.kind == "link" and job.url == url
                        and job.state(STAGE_DOWNLOAD) in (WAITING, READY, RUNNING)):
                    return job.id, "该链接的任务已在队列中"
            job = self.jobs.get(jid)
            # 运行中拒绝重排：否则会把 download/transcribe 刷回 waiting，而旧阶段
            # 线程仍占着 _running，同一 job 两阶段并行、状态互相覆盖（实测）。
            running = any(j == jid for j, _k in self._running) or (
                job is not None and any(job.state(k) == RUNNING for k in job.chain))
            if running:
                return jid, "该链接的任务正在执行，请先点「停止」再重新添加"
            if job is not None and job.state(STAGE_DOWNLOAD) in (WAITING, READY):
                return jid, "该链接的任务已在队列中"
            # 无条件撤销历史取消标志 / 进程登记 / 清空隐藏：重新添加 = 用户
            # 明确要重跑。原先只在「job 已存在」分支 pop，新建分支会带着上一次
            # 取消残留的 Event 永久不点火（实测：清空→取消→重加，任务彻底卡死）。
            self._dismissed.pop(jid, None)
            self._cancel_events.pop(jid, None)
            self._job_procs.pop(jid, None)
            self._queue = [it for it in self._queue if it[0] != jid]
            if job is not None:
                # 同链接的历史任务已结束：清掉各阶段状态，按新一轮跑
                job.stages = {k: {"state": WAITING, "error": "", "reason": "",
                                  "out": "", "ts": 0.0} for k in job.chain}
                job.bootstrap = False
                job._drop_after_run = False
                job.progress = 0.0
                job.url = url
            else:
                job = Job(jid, "链接任务（获取标题中…）", "", "", kind="link")
                job.url = url
                self.jobs[jid] = job
        self._save()
        self._emit_jobs()
        self._log(f"[流水线] 新任务：{url}")
        self._schedule_evaluate()
        return jid, "已加入流水线，将自动完成 下载 → 翻译 → 校准 → 打包"

    def add_text(self, text):
        """逐行读取视频链接；空行与 # 注释行跳过。返回 (job_ids, 提示)。"""
        job_ids, invalid = [], 0
        for raw in str(text or "").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            jid, _message = self.add_link(line)
            if jid:
                job_ids.append(jid)
            else:
                invalid += 1
        if not job_ids:
            return [], "没有找到有效的 http(s) 视频链接"
        message = f"已从文本加入 {len(job_ids)} 个链接任务"
        if invalid:
            message += f"，忽略 {invalid} 行非链接内容"
        return job_ids, message

    def _add_folder_text(self, path):
        """文件夹里的 .txt：只有整份是纯链接清单才导入，普通文本/投稿信息直接跳过。"""
        try:
            text = engine.read_text_any(path)
        except OSError as exc:
            self._log(f"[流水线] 跳过无法读取的文本：{os.path.basename(path)}（{exc}）")
            return []
        if not _looks_like_link_list(text):
            self._log(f"[流水线] 跳过非链接文本：{os.path.basename(path)}")
            return []
        job_ids, _message = self.add_text(text)
        return job_ids

    def add_input(self, path):
        """接管单个文件或递归接管文件夹。返回 (job_ids, 提示)。"""
        path = os.path.abspath(str(path or "").strip().strip('"'))
        if not path or not os.path.exists(path):
            return [], "路径不存在：%s" % path
        kind = _classify_input(path)
        if kind is None:
            return [], "不支持的文件类型：%s" % os.path.basename(path)
        if kind == "text":
            try:
                text = engine.read_text_any(path)
            except OSError as exc:
                return [], "读取文本失败：%s" % exc
            return self.add_text(text)
        if kind == "folder":
            job_ids, failed = [], 0
            self._intake_begin()
            try:
                for file_path in _iter_folder_files(path):
                    file_kind = _classify_input(file_path)
                    if file_kind == "text":
                        ids = self._add_folder_text(file_path)
                        if not ids:
                            # 普通文本/投稿信息（如“视频信息.txt”）：不是链接清单，静默跳过
                            continue
                    else:
                        jid, _msg = self._add_file(file_path, file_kind, path)
                        ids = [jid] if jid else []
                        if not ids:
                            failed += 1
                    job_ids.extend(ids)
                self._drop_shadow_watch_jobs(path, folder=True)
            finally:
                self._intake_end()
            if not job_ids:
                return [], "文件夹里没有可处理的视频、音频、字幕或文本"
            with self._lock:
                job_ids = [jid for jid in job_ids if jid in self.jobs]
            message = f"已递归接管 {len(job_ids)} 个任务"
            if failed:
                message += f"，{failed} 个文件未能加入"
            return job_ids, message
        jid, message = self._add_file(path, kind)
        with self._lock:
            commit = self._intake_depth == 0
        if commit:
            self._coalesce_explicit_jobs()
            self._commit_intake()
        with self._lock:
            if jid not in self.jobs and self.jobs:
                jid = max(self.jobs.values(), key=lambda j: j.created).id
        return ([jid] if jid else []), message

    def add_inputs(self, paths):
        """批量接管文件/文件夹，逐项隔离失败。"""
        job_ids, errors = [], 0
        self._intake_begin()
        try:
            for path in paths or ():
                ids, message = self.add_input(path)
                job_ids.extend(ids)
                if not ids:
                    errors += 1
        finally:
            self._intake_end()
        if not job_ids:
            return [], "没有可加入的输入"
        with self._lock:
            job_ids = [jid for jid in job_ids if jid in self.jobs]
        message = f"已加入 {len(job_ids)} 个任务"
        if errors:
            message += f"，{errors} 个输入未能加入"
        return job_ids, message

    def _intake_begin(self):
        with self._lock:
            self._intake_depth += 1

    def _intake_end(self):
        with self._lock:
            self._intake_depth = max(0, self._intake_depth - 1)
            commit = self._intake_depth == 0
        if commit:
            self._coalesce_explicit_jobs()
            self._commit_intake()

    def _commit_intake(self):
        self._save()
        self._emit_jobs()
        self._schedule_evaluate()

    def _add_file(self, path, kind, source_root=""):
        path = os.path.abspath(path)
        name = os.path.splitext(os.path.basename(path))[0]
        directory = os.path.dirname(path)
        key = os.path.normcase(path)
        jid = "file_" + hashlib.md5(key.encode("utf-8")).hexdigest()[:10]
        with self._lock:
            self._dismissed.pop(jid, None)
            job = self.jobs.get(jid)
            if job is not None and any(job.state(k) in (WAITING, READY, RUNNING)
                                       for k in job.chain):
                return job.id, "该文件的任务已在队列中"
            if job is None:
                job = Job(jid, name, directory,
                          video=path if kind == "video" else "", kind=kind,
                          source_path=path, source_root=source_root)
                self.jobs[jid] = job
            else:
                job.stages = {k: {"state": WAITING, "error": "", "reason": "",
                                  "out": "", "ts": 0.0} for k in job.chain}
                job.bootstrap = False
                job._drop_after_run = False
                job.video = path if kind == "video" else ""
                job.source_path = path
                job.source_root = source_root
                job.dir = directory
                job.name = name
            if kind == "subtitle":
                srt = _ensure_srt(path)
                if not srt:
                    return None, "字幕转换为 SRT 失败：%s" % os.path.basename(path)
                job.files = {"subtitle": [srt]}
            else:
                job.files = {"subtitle": _companion_subtitles(path)}
            self._drop_shadow_watch_jobs(path, folder=False)
        self._log(f"[流水线] 新任务：{os.path.basename(path)}（{kind}）")
        return jid, "已加入流水线"

    def _purge_watch_jobs(self):
        """关闭目录自动接管：移除所有遗留 watch 任务。"""
        with self._lock:
            for jid, job in list(self.jobs.items()):
                if job.kind == "watch":
                    self._force_remove_job(job)

    def _coalesce_explicit_jobs(self):
        """同目录同项目只保留进度最高的任务，落选任务立即停止删除。"""
        with self._lock:
            groups = {}
            for job in self.jobs.values():
                if job.kind not in ("video", "audio", "subtitle"):
                    continue
                directory = os.path.normcase(os.path.abspath(job.dir))
                groups.setdefault(directory, []).append(job)
            removed = 0
            for jobs in groups.values():
                if len(jobs) < 2:
                    continue
                anchors = _project_anchors(jobs)
                projects = {}
                for job in jobs:
                    projects.setdefault(_project_key(job, anchors), []).append(job)
                for project_jobs in projects.values():
                    if len(project_jobs) < 2:
                        continue
                    winner = max(project_jobs, key=_progress_key)
                    subtitles = []
                    for item in project_jobs:
                        for subtitle in item.files.get("subtitle") or []:
                            if subtitle not in subtitles:
                                subtitles.append(subtitle)
                        if item is winner:
                            continue
                        self._force_remove_job(item)
                        removed += 1
                    winner.files["subtitle"] = sorted(
                        subtitles, key=lambda p: (os.path.basename(p).lower(), p))
                    if not winner.source_root:
                        winner.source_root = next(
                            (item.source_root for item in project_jobs
                             if item is not winner and item.source_root), "")
            return removed

    def _force_remove_job(self, job):
        """立即移除任务并终止可终止的执行；worker 槽位由 finally 释放。"""
        jid = job.id
        with self._lock:
            running = any(item == jid for item, _key in self._running)
            proc = self._job_procs.get(jid)
            lineage_id = getattr(job, "active_lineage_id", "")
            self._cancel_event_for(jid).set()
            self._queue = [item for item in self._queue if item[0] != jid]
            self.jobs.pop(jid, None)
            self._dismiss(job)
            self._cancel_events.pop(jid, None)
            self._job_procs.pop(jid, None)
        if proc is not None:
            try:
                kill_process_tree(proc)
            except Exception:  # noqa: BLE001
                pass
        if lineage_id:
            try:
                self.agent_host().lineage_cancel(lineage_id)
            except Exception as exc:  # noqa: BLE001
                self._log(f"[取消] {job.name} 的 Agent 轮次终止失败：{exc}")
        self._log(f"[合并] 移除低进度任务：{job.name}"
                  + ("（运行中，已请求终止）" if running else ""))

    def _drop_shadow_watch_jobs(self, path, folder=False):
        """显式接管后移除同路径（或接管目录下）未运行的 watch 影子任务。"""
        root = os.path.normcase(os.path.abspath(path))
        with self._lock:
            victims = []
            for jid, job in self.jobs.items():
                if job.kind != "watch" or not job.video:
                    continue
                candidate = os.path.normcase(os.path.abspath(job.video))
                if candidate == root or (folder and candidate.startswith(root + os.sep)):
                    if not any(item == jid for item, _key in self._running):
                        victims.append(jid)
            for jid in victims:
                self.jobs.pop(jid, None)
                self._cancel_events.pop(jid, None)
                self._job_procs.pop(jid, None)
            if victims:
                self._queue = [(jid, key) for jid, key in self._queue if jid not in victims]

    def _refresh_explicit_job_files(self, job):
        """刷新显式任务的同名字幕；源文件移走时保留任务与失败记录。"""
        path = job.source_path
        if not path:
            return
        if not os.path.isfile(path):
            if job.kind == "video":
                job.video = ""
            return
        if job.kind == "subtitle":
            srt = _ensure_srt(path)
            candidates = ([srt] if srt else []) + list(job.files.get("subtitle") or [])
        elif job.kind in ("video", "audio"):
            candidates = list(job.files.get("subtitle") or []) + _companion_subtitles(path)
            if job.kind == "video":
                job.video = path
        else:
            return
        job.files["subtitle"] = sorted(
            {item for item in candidates if item and os.path.isfile(item)},
            key=lambda p: (os.path.basename(p).lower(), p))

    def _set_progress(self, job, pct):
        """下载进度：写回 job 并节流刷新（≥1s 才推一次，避免刷屏）。"""
        try:
            job.progress = max(0.0, min(100.0, float(pct)))
        except (TypeError, ValueError):
            return
        now = time.time()
        if now - self._last_progress_emit >= 1.0:
            self._last_progress_emit = now
            self._emit_jobs()

    # ---------- 日志 ----------
    def _log(self, msg):
        text = str(msg)
        if self._log_cb is not None:
            try:
                self._log_cb(text)
            except Exception:  # noqa: BLE001
                pass
        self._emit({"type": "log", "text": text})

    def close(self):
        """停机（窗口关闭 / 程序退出时调用）：停止发信号与起新评估。

        已在跑的阶段线程是 daemon，不阻塞退出；这里只做"不再对外发声"和
        "不再点火"，避免收尾阶段往已销毁的 Qt 对象上 emit。
        """
        self._closed = True
        with self._lock:
            self._queue = []
            self._eval_pending = False
            self._workers = {}
            self._running = set()
            self._listeners = []
        try:
            # 退出前强制落一次盘：evaluate 的节流可能跳过最后一次中间态
            self._save()
        except Exception:  # noqa: BLE001
            pass
        try:
            if self.registry is not None:
                self.registry.stop()
        except Exception:  # noqa: BLE001
            pass
        with self._agent_host_lock:
            if self._agent_host is not None:
                try:
                    self._agent_host.close()
                except Exception:  # noqa: BLE001
                    pass
                self._agent_host = None

    # ---------- 事件入口 ----------
    def on_files_changed(self, paths=None):
        """目录变更事件（registry 回调/信号接进来）——唯一的外部驱动源。"""
        if self._closed:
            return
        self._schedule_evaluate()

    def on_stage_finished(self):
        """阶段完成也是事件：驱动同一 job 的下一阶段（顺序链）。"""
        self._schedule_evaluate()

    def manual_evaluate(self):
        """手动刷新（UI 按钮 / 自检）。"""
        self._schedule_evaluate()

    def _diag_skip(self, job, code, stage_key="", detail=""):
        """任务不能点火时打印一次「真实原因」（每任务每类原因只报一次）。

        为什么需要：跳过分支原先要么完全静默，要么一律写「无就绪阶段」，任务
        卡住时分不清是失败、取消、等待输入还是已完成。这里按 code 分型，且
        done / running / 取消处理中这些正常态**不打印**，不按 tick 刷屏。
        """
        try:
            label = STAGE_LABELS.get(stage_key, stage_key or "-")
            if code == "failed":
                msg = "停在失败阶段「%s」：%s（点「重试」重跑）" % (
                    label, detail or "未知错误")
            elif code == "cancelled":
                msg = "已取消（点「重试」恢复）"
            elif code == "bootstrap":
                msg = "存量任务，未自动点火（点「执行」开始）"
            elif code == "waiting_input":
                msg = "等待输入：「%s」条件未满足" % label
            elif code == "ready_error":
                msg = "「%s」条件判定异常：%s" % (label, detail)
            elif code == "no_stage":
                msg = "阶段链异常（%s 不在 STAGE_BY_KEY）" % stage_key
            else:
                return
            seen = getattr(self, "_diag_seen", None)
            if seen is None:
                seen = self._diag_seen = {}
            key = (job.id, code, stage_key, str(detail)[:80])
            if key in seen:
                return
            seen[key] = time.time()
            if len(seen) > 512:              # 防止长跑进程无限增长
                for old in list(seen)[:256]:
                    seen.pop(old, None)
            self._log("[诊断] %s：%s" % (job.name or job.id, msg))
        except Exception:  # noqa: BLE001 - 诊断失败绝不影响调度
            pass

    def _schedule_evaluate(self):
        """登记一次"待评估"：已有一个评估线程在跑就合并，否则起一个。

        注意 pending 先置 True 再判断线程是否活着——否则"首次调度/线程刚结束"
        这两种情况下线程会进来发现没有待办、直接退出，评估永远不执行。
        """
        if self._closed:
            return
        with self._lock:
            self._eval_pending = True
            alive = self._eval_thread is not None and self._eval_thread.is_alive()
            if alive:
                return
            self._eval_thread = threading.Thread(target=self._evaluate_loop,
                                                 daemon=True,
                                                 name="pipeline-eval")
            # v1.16.5 修复：start() 必须与创建同在锁内。未 start 的线程
            # is_alive() 为 False——放到锁外启动时，另一线程可能在此间隙
            # 进来看到 alive=False 而再起一个评估线程（与 _pump 的
            # 「锁内登记+启动」约定一致）。
            self._eval_thread.start()

    def _evaluate_loop(self):
        try:
            while True:
                with self._lock:
                    if not self._eval_pending:
                        self._eval_thread = None
                        return
                    self._eval_pending = False
                self.evaluate()
        except Exception:  # noqa: BLE001
            self._log("[流水线] 评估线程异常：\n" + traceback.format_exc())
        finally:
            with self._lock:
                if self._eval_thread is threading.current_thread():
                    self._eval_thread = None

    # ---------- 核心：评估 + 点火 ----------
    def _reconcile_running(self):
        """自愈：状态里 running、但本进程没有对应线程的阶段（线程丢失/强杀残留）。

        首次发现 → 复位 READY（日志「已自动复位」）；同一阶段再次出现同样矛盾
        → 判 FAILED，避免「复位→再丢→再复位」的无限重跑。返回复位数量。
        """
        healed, broken = [], []
        with self._lock:
            live = set(self._running)
            for job in self.jobs.values():
                for key in job.chain:
                    st = job.stages.get(key)
                    if st is None or st["state"] != RUNNING:
                        continue
                    if (job.id, key) in live:
                        continue
                    if int(st.get("recover") or 0) <= 0:
                        st["state"] = READY
                        st["recover"] = 1
                        st["reason"] = "上次退出时该阶段未收尾，已自动复位"
                        st["ts"] = time.time()
                        healed.append((job, key))
                    else:
                        st["state"] = FAILED
                        st["error"] = "阶段线程丢失（已自动复位过一次，仍反复丢失）"
                        st["ts"] = time.time()
                        broken.append((job, key))
        for job, key in healed:
            self._log(f"[恢复] {job.name}：{STAGE_LABELS.get(key, key)} "
                      f"上次未收尾，已自动复位")
        for job, key in broken:
            self._log(f"[恢复] {job.name}：{STAGE_LABELS.get(key, key)} "
                      f"阶段线程反复丢失，标记失败")
        if healed or broken:
            self._save()
            self._emit_jobs()
        return len(healed)

    def evaluate(self):
        """重新索引 → 同步 job → 找到每个 job 下一个可执行阶段 → 入队。"""
        if self._closed:
            return
        try:
            self.registry.refresh()
        except Exception:  # noqa: BLE001
            pass
        try:
            self._reconcile_running()
        except Exception:  # noqa: BLE001 - 自愈失败不影响正常调度
            pass
        self._sync_jobs()
        fired = []
        skipped = []          # 诊断：(job, code, stage, detail)，锁外打印，避免锁内写 stdout
        with self._lock:
            for job in list(self.jobs.values()):
                if getattr(job, "_drop_after_run", False):
                    continue        # 已被「清空任务进度」标记，不再接续下一阶段
                ev = self._cancel_events.get(job.id)
                if ev is not None and ev.is_set():
                    continue        # 取消处理中：等当前阶段收尾，不点火后续阶段
                key, block = self._next_actionable(job)
                if not key:
                    code, stage_key, detail = block or ("done", "", "")
                    if code in ("failed", "cancelled", "no_stage", "ready_error"):
                        skipped.append((job, code, stage_key, detail))
                    elif code == "waiting_input" and job.kind != "watch":
                        # 目录接管任务等文件是常态，不诊断；链接/显式任务该说清
                        skipped.append((job, code, stage_key, detail))
                    continue        # running / done / 取消处理中：正常态，不诊断
                if job.stages[key]["state"] == WAITING:
                    job.stages[key]["state"] = READY
                    job.stages[key]["ts"] = time.time()
                # 存量任务（本次启动前就在目录里的）默认不自动点火
                if getattr(job, "bootstrap", False) and not self.ignite_existing:
                    skipped.append((job, "bootstrap", "", ""))
                    continue
                item = (job.id, key)
                if item in self._running or item in self._queue:
                    continue
                if self.auto:
                    self._queue.append(item)
                    fired.append(item)
        for job, code, stage_key, detail in skipped:
            self._diag_skip(job, code, stage_key, detail)
        if fired:
            for jid, key in fired:
                job = self.jobs.get(jid)
                if job:
                    self._log(f"[流水线] {job.name}：进入「{STAGE_LABELS.get(key, key)}」阶段")
        self._save()
        self._emit_jobs()
        if self.auto:
            self._pump()

    def _next_actionable(self, job):
        """按阶段链返回 (key, block)。

        key 非空 = 该阶段可点火；否则 block=(code, stage_key, detail) 说明卡在哪：
        running / failed / cancelled / waiting_input / ready_error / no_stage / done。
        除 optional 阶段的 auto_skip 复活外均为纯查询，不推进其它阶段状态。
        """
        for key in job.chain:
            sd = STAGE_BY_KEY.get(key)
            if sd is None:
                return None, ("no_stage", key, "")
            st = job.stages.get(key)
            if st is None:
                return None, ("no_stage", key, "阶段条目缺失")
            state = st["state"]
            if state == DONE:
                continue
            if state == SKIPPED:
                # v1.16.5 修复：optional 阶段的 SKIPPED 只是「当时条件不满足」
                # 的快照。目录任务常见「先建任务、后放字幕」，一次性跳过会让
                # translate 永不重跑（整条链缺翻译）。此处对 optional 阶段重判
                # ready（两个 ready 均为纯查询、无副作用），满足则复活为 READY。
                # ⚠ 只复活 auto_skip 那一类（由下方 optional 分支设置）——执行体
                #   主动 SkipStage 的（如「字幕已是中文，无需翻译」）其 ready 恒真，
                #   若一并复活会与执行体判定形成死循环（实测日志刷屏）。
                # 2026-12-21：no_content 型跳过（跳过时字幕里没有可处理的正文）
                # 同样是「当时条件」的快照。下载若留下 0 字节空字幕，translate /
                # calib1 会误判「没正文」跳过；重新转录出真实字幕后上游已补齐，
                # 必须复活下游阶段，否则整条链停在一堆 skipped 上。复活条件比
                # auto_skip 更严：还要「字幕确有正文」且「字幕快照已变化」，
                # 二者缺一都可能每拍复活又重新跳过。
                auto = bool(sd.optional and st.get("auto_skip"))
                fresh_content = (
                    bool(st.get("no_content"))
                    and _job_subtitle_sig(job) != (st.get("content_sig") or [])
                    and _srt_has_body(_pick_source_srt(job) or job.srt())
                )
                if not auto and not fresh_content:
                    continue
                try:
                    if not sd.ready(job, self.registry):
                        continue
                except Exception:  # noqa: BLE001 - 判定异常不点火（与下方同口径）
                    continue
                st["state"] = READY
                st["reason"] = ""
                st["auto_skip"] = False
                st["no_content"] = False
                st["ts"] = time.time()
                return sd.key, None
            if state == RUNNING:
                return None, ("running", key, "")
            if state == FAILED:
                return None, ("failed", key, st.get("error") or "")
            if state == CANCELLED:
                return None, ("cancelled", key, st.get("error") or "用户已取消")
            if state == READY:
                return sd.key, None
            try:
                ready = sd.ready(job, self.registry)
            except Exception:  # noqa: BLE001 - 条件判定异常不点火，也不算失败
                err = traceback.format_exc(limit=1).strip()
                self._log(f"[流水线] {job.name}：{sd.label} 条件判定异常（{err}）")
                return None, ("ready_error", key, err)
            if ready:
                return sd.key, None
            if sd.optional:
                # 该阶段对这条片子不适用（如输入未就绪 → 暂不翻译）：跳过并继续。
                # auto_skip 标记「条件不满足」型跳过，使输入后到时可被复活
                # （见上方 SKIPPED 分支）。
                st["state"] = SKIPPED
                st["reason"] = "无需执行（输入条件不满足）"
                st["auto_skip"] = True
                st["ts"] = time.time()
                continue
            return None, ("waiting_input", key, "")
        return None, ("done", "", "")

    @staticmethod
    def _stage_category(key):
        if key in (STAGE_DOWNLOAD, STAGE_MERGE):
            return "download"
        if key == STAGE_TRANSCRIBE:
            return "asr"
        if key == STAGE_TRANSLATE:
            return "translate"
        if key in (STAGE_CALIB1, STAGE_CALIB2):
            return "calib"
        if key == STAGE_PUBLISH:
            return "publish"
        if key == STAGE_PACKAGE:
            return "output"
        return "normal"

    def _pump(self):
        """并发泵：并发上限内从队列取阶段，各起一个后台线程执行。

        整个"清理死线程 → 取队列 → 置 RUNNING → 建线程 → start"都在锁内完成：
        未 start 的线程 `is_alive()` 为 False，若放到锁外启动，会被另一条
        `_pump` 误判为"已结束"而清掉，并发上限随之失真。
        """
        started = False
        dropped = []
        with self._lock:
            # 清掉已经跑完的 worker，腾出执行槽；死线程连同 _running 残留一并摘掉
            # （正常路径由 _release_stage 清理，这里兜住「线程异常死亡」的情况）
            for item, t in list(self._workers.items()):
                if not t.is_alive():
                    self._workers.pop(item, None)
                    self._running.discard(item)
            # 2026-12-10：不再设全局 workers 硬上限。翻译/下载/ASR/校准/发布/
            # 成品各自独立计数，一个池满只挡住同池任务，不会让别的池空转。
            categories = ("download", "asr", "translate", "calib", "publish", "output")
            counts = {category: 0 for category in categories}
            for _jid, key in self._workers:
                category = self._stage_category(key)
                if category in counts:
                    counts[category] += 1
            caps = {
                "download": max(MIN_WORKERS, min(MAX_WORKERS, int(self.max_download_workers or 1))),
                "asr": max(MIN_WORKERS, min(MAX_WORKERS, int(self.max_asr_workers or 1))),
                # 现有「并发任务数」就定义为翻译并发，不再兼任全局槽位。
                "translate": max(MIN_WORKERS, min(MAX_WORKERS, int(self.max_workers or 1))),
                "calib": max(MIN_WORKERS, min(MAX_WORKERS, int(self.max_calib_workers or 1))),
                "publish": max(MIN_WORKERS, min(MAX_WORKERS, int(self.max_publish_workers or 1))),
                "output": max(MIN_WORKERS, min(MAX_WORKERS, int(self.max_output_workers or 1))),
            }
            wait_labels = {
                "download": "下载/合并",
                "asr": "ASR 转录",
                "translate": "字幕翻译",
                "calib": "字幕校准",
                "publish": "发布素材",
                "output": "成品输出",
            }
            pending = []
            for jid, key in self._queue:
                job = self.jobs.get(jid)
                if job is None:
                    continue
                st = job.stages.get(key)
                if st is None or st["state"] in (DONE, SKIPPED, RUNNING, FAILED, CANCELLED):
                    continue
                # 单飞（I1）：同一 job 同一时刻只允许一个阶段线程。正常调度下
                # 不会出现重复项；这里兜住 addLink/retry 与并发 evaluate 的竞态，
                # 否则同一 job 的 download 与 transcribe 会同时跑并互相覆盖状态。
                if any(j == jid for j, _k in self._running):
                    dropped.append((job, key))
                    continue
                category = self._stage_category(key)
                if category in caps and counts[category] >= caps[category]:
                    st["reason"] = f"等待{wait_labels.get(category, category)}槽位"
                    pending.append((jid, key))
                    continue
                st["state"] = RUNNING
                st["error"] = ""
                st["reason"] = ""
                st["ts"] = time.time()
                item = (jid, key)
                self._running.add(item)
                t = threading.Thread(target=self._run_stage, args=(jid, key),
                                     daemon=True, name=f"stage-{key}")
                self._workers[item] = t
                t.start()
                counts[category] = counts.get(category, 0) + 1
                started = True
            self._queue = pending
        for job, key in dropped:
            self._log(f"[调度] {job.name}：已有阶段在跑，忽略重复入队"
                      f"（{STAGE_LABELS.get(key, key)}）")
        if started:
            self._save()
            self._emit_jobs()

    def _run_stage(self, jid, key):
        sd = STAGE_BY_KEY[key]
        job = self.jobs.get(jid)
        if job is None:
            self._release_stage(jid, key, None)
            return
        ctx = Ctx(self, job)
        self._log(f"[开始] {job.name} → {sd.label}")
        try:
            if ctx.cancel.is_set():
                raise RuntimeError("用户已取消")
            out = sd.run(job, ctx)
            with self._lock:
                st = job.stages[key]
                st["state"] = DONE
                st["out"] = out or ""
                st["error"] = ""
                st["recover"] = 0
                st["auto_skip"] = False
                st["no_content"] = False
                st["ts"] = time.time()
                if key in (STAGE_DOWNLOAD, STAGE_MERGE, STAGE_TRANSCRIBE,
                           STAGE_TRANSLATE, STAGE_CALIB1, STAGE_CALIB2):
                    # 上游产出了新结果：把下游此前因「无内容/自动跳过」停住的
                    # 阶段复位为 WAITING，防止 transcribe 完成后 translate 仍停在旧 skipped。
                    _reset_downstream_stages(
                        job, key,
                        states=(SKIPPED,) if key != STAGE_TRANSCRIBE else (SKIPPED, DONE))
                    if key == STAGE_TRANSCRIBE:
                        _heal_stale_no_content(job)
            self._log(f"[完成] {job.name} → {sd.label}")
            if key == STAGE_TRANSLATE:
                # 机翻快照：只使用翻译阶段产物，一校/二校/成品都不再覆盖。
                _write_back_deliver_srt(
                    job, ctx, reason=sd.label, source=job.stage_out(STAGE_TRANSLATE) or ""
                )
            elif key in (STAGE_CALIB1, STAGE_CALIB2):
                # 每轮校准产物另按【一校】/【二校】名落盘，文件夹可见；
                # 不触碰【字幕】快照。
                _write_back_calib_stages(job, ctx)
        except SkipStage as e:
            with self._lock:
                st = job.stages[key]
                st["state"] = SKIPPED
                st["reason"] = str(e)
                # 执行体主动判定「无需执行」→ 不属可复活类（否则 ready 恒真会死循环）
                st["auto_skip"] = False
                st["no_content"] = bool(getattr(e, "no_content", False))
                # 记下跳过时的字幕快照：后续字幕补上/改写了才允许 no_content 复活
                st["content_sig"] = (_job_subtitle_sig(job) if st["no_content"] else [])
                st["ts"] = time.time()
            self._log(f"[跳过] {job.name} → {sd.label}：{e}")
        except Exception as e:  # noqa: BLE001
            # 用户取消是主动行为，不是错误：记 CANCELLED 而不是 FAILED，
            # 否则 UI 会把它渲染成红色失败、诊断也会说「停在失败阶段」。
            cancelled = ctx.cancel.is_set()
            with self._lock:
                st = job.stages[key]
                st["state"] = CANCELLED if cancelled else FAILED
                st["error"] = ("用户已取消" if cancelled
                               else f"{type(e).__name__}: {e}")
                st["ts"] = time.time()
            self._log(f"[{'取消' if cancelled else '失败'}] {job.name} → {sd.label}："
                      f"{st['error']}")
        finally:
            # ① 先释放执行槽（连同"清空任务进度"标记的 job 一并摘除），
            #    再补泵 —— 顺序反了就会出现"槽位还占着 → 没人拉队列 → 卡死"。
            self._release_stage(jid, key, job)
            self.on_stage_finished()     # 完成 = 新事件 → 驱动下一阶段 / 其它 job
            if self.auto:
                self._pump()             # 槽位已空 → 立刻补泵，绝不把活留在队列里

    def _release_stage(self, jid, key, job=None):
        """释放一个阶段的执行槽，并把该 job 的收尾状态清干净（幂等）。

        必须同时清掉三张表，否则会出现三类真实故障：
        * `_job_procs` 残留 → 下一轮 cancel 杀到已死亡的进程句柄；
        * `_cancel_events` 残留 → 新任务带着「已取消」标志永久不点火；
        * `_running` 残留 → 槽位永不释放 / 同 job 被误判为仍在跑。
        只有该 job 确实没有任何 running 阶段时才清取消标志（多阶段并行兜底）。
        """
        with self._lock:
            self._running.discard((jid, key))
            self._workers.pop((jid, key), None)
            self._job_procs.pop(jid, None)
            if job is not None and getattr(job, "_drop_after_run", False):
                self.jobs.pop(jid, None)
            if not any(j == jid for j, _k in self._running):
                self._cancel_events.pop(jid, None)
        self._save()
        self._emit_jobs()

    # ---------- job 同步 ----------
    def _job_id(self, path):
        with self._lock:
            roots = list(self.registry.dirs) or [engine.get_saved_download_dir()]
        ap = os.path.abspath(path)
        for root in roots:
            try:
                rel = os.path.relpath(ap, os.path.abspath(root))
            except ValueError:
                continue
            if not rel.startswith(".."):
                return os.path.splitext(rel.replace("\\", "/"))[0]
        return _safe_name(os.path.splitext(os.path.basename(ap))[0])

    def _listdir_cached(self, path, ttl=2.0):
        """目录列举节流：目录 mtime 未变且 ttl 内 → 复用上次结果。

        1s tick 下每个链接任务每轮一次 os.listdir；任务多时纯属浪费系统调用。
        目录内容增删必然改 mtime，按 mtime+ttl 缓存不会漏掉文件事件。
        """
        cache = getattr(self, "_dir_cache", None)
        if cache is None:
            cache = self._dir_cache = {}
        try:
            mt = os.stat(path).st_mtime_ns
        except OSError:
            cache.pop(path, None)
            return []
        now = time.time()
        hit = cache.get(path)
        if hit is not None and hit[0] == mt and now - hit[1] < ttl:
            return list(hit[2])
        try:
            names = os.listdir(path)
        except OSError:
            names = []
        cache[path] = (mt, now, names)
        if len(cache) > 256:
            cache.clear()
        return list(names)

    def _sync_jobs(self):
        """只同步链接与显式任务；下载目录不再自动创建 watch 任务。"""
        with self._lock:
            self._purge_watch_jobs()
            explicit_kinds = ("video", "audio", "subtitle")
            # 链接任务：下载完成后其目录里的字幕/封面/信息由这里归集到 job。
            for jid, job in list(self.jobs.items()):
                if job.kind != "link" or not job.dir:
                    continue
                stem = None
                if job.video:
                    stem = os.path.splitext(os.path.basename(job.video))[0].lower()
                files = {}
                names = self._listdir_cached(job.dir)
                for name in names:
                    p = os.path.join(job.dir, name)
                    ext = os.path.splitext(name)[1].lower()
                    kind = _KIND_BY_EXT.get(ext)
                    if kind is None:
                        continue
                    try:
                        if not os.path.isfile(p):
                            continue
                    except OSError:
                        continue
                    same = stem is not None and os.path.splitext(name)[0].lower() == stem
                    if same or kind in ("subtitle", "cover", "info"):
                        files.setdefault(kind, []).append(p)
                if files:
                    job.files = {k: sorted(v) for k, v in files.items()}
                if not job.video:
                    continue
                if os.path.isfile(job.video):
                    continue
                fb = _finished_video_in(job.dir, job.name)
                if fb:
                    job.video = fb
                    _heal_dangling_download(job)
                else:
                    job.video = ""
            # 显式文件任务：刷新同名字幕配对与项目合并。
            for job in self.jobs.values():
                if job.kind in explicit_kinds:
                    self._refresh_explicit_job_files(job)
            self._coalesce_explicit_jobs()
            for job in self.jobs.values():
                _heal_skippable_calib2(job)
                _heal_no_content(job)
                _heal_stale_no_content(job)
            self._first_sync_done = True

    # ---------- 对外查询 ----------
    def job_list(self):
        with self._lock:
            jobs = sorted(self.jobs.values(),
                          key=lambda j: (-j.created, j.name))
        return [j.to_dict() for j in jobs]

    def get_job(self, jid):
        with self._lock:
            return self.jobs.get(jid)

    # ---------- 取消 ----------
    def _cancel_event_for(self, jid):
        with self._lock:
            ev = self._cancel_events.get(jid)
            if ev is None:
                ev = threading.Event()
                self._cancel_events[jid] = ev
            return ev

    def _register_proc(self, jid, proc):
        with self._lock:
            if proc is None:
                self._job_procs.pop(jid, None)
            else:
                self._job_procs[jid] = proc

    def cancel(self, jid):
        """取消任务：运行中=置取消标志+杀 yt-dlp 进程树；排队中=出队并标 CANCELLED。

        返回 {"ok", "cancelled"}；cancelled=False 表示任务当前既没在跑也没排队。
        运行中的阶段由 `_run_stage` 收尾时写成 CANCELLED（不是 FAILED）；
        retry / 重新添加链接会清掉取消标志并恢复。
        """
        removed = []
        running = []
        proc = None
        with self._lock:
            job = self.jobs.get(jid)
            running = [k for j, k in self._running if j == jid]
            queued = [it for it in self._queue if it[0] == jid]
            if not running and not queued:
                return {"ok": True, "cancelled": False}
            if queued:
                self._queue = [it for it in self._queue if it[0] != jid]
                removed = [k for _j, k in queued]
                if job is not None:
                    for k in removed:
                        st = job.stages.get(k)
                        if st is not None and st["state"] in (WAITING, READY):
                            st["state"] = CANCELLED
                            st["error"] = "用户已取消"
                            st["ts"] = time.time()
            if running:
                self._cancel_event_for(jid).set()
                proc = self._job_procs.get(jid)
        if proc is not None:
            try:
                kill_process_tree(proc)
            except Exception:  # noqa: BLE001
                pass
        self._save()
        self._emit_jobs()
        job = self.jobs.get(jid)
        name = getattr(job, "name", jid)
        if running:
            self._log(f"[取消] {name}：已请求取消（当前阶段收尾后停止）")
        else:
            self._log(f"[取消] {name}：已从队列移除")
        return {"ok": True, "cancelled": True}

    def retry(self, jid, stage=None, cascade=True):
        """重试失败的阶段；也用于手动启动"存量任务"（不传则重试所有停滞阶段）。

        - 整链重试（stage=None）：重置 FAILED / CANCELLED / auto_skip=True 阶段，
          保留「已有字幕 / 已是中文」这类主动跳过（auto_skip=False）；
          若下游存在过期的 no_content 跳过态（上游已有有效字幕），自动一并自愈。
        - 单阶段重试（stage!=None）：重置目标阶段；cascade=True 时级联复位下游
          DONE / SKIPPED / FAILED / CANCELLED 阶段，避免下游留着旧产物。
        """
        with self._lock:
            job = self.jobs.get(jid)
            if job is None:
                return False
            running = [k for j, k in self._running if j == jid]
            if not stage and running:
                # 运行中拒绝整链重排：会把正在跑的阶段刷回 waiting，造成同 job 并行
                return False
            job.bootstrap = False           # 手动点过就不再当存量任务
            job._drop_after_run = False
            # 显式重试校准阶段：允许重跑上次被降级跳过的块（如韩语 cue 271）。
            if not stage or stage in (STAGE_CALIB1, STAGE_CALIB2):
                job._retry_skipped = True
            # 取消标志一律摘除（含历史残留），否则重试后 evaluate 仍会永久跳过
            self._cancel_events.pop(jid, None)
            self._job_procs.pop(jid, None)
            self._dismissed.pop(jid, None)  # 用户手动执行 → 撤销"清空"隐藏
            keys = [stage] if stage else list(job.chain)
            n = 0
            if not stage and _heal_stale_no_content(job):
                n += 1
            for k in keys:
                st = job.stages.get(k)
                if not st or (jid, k) in self._running:
                    continue
                state = st["state"]
                if stage:
                    should_reset = state in (FAILED, SKIPPED, CANCELLED, DONE)
                else:
                    should_reset = (
                        state in (FAILED, CANCELLED)
                        or (state == SKIPPED and st.get("auto_skip"))
                    )
                if should_reset:
                    st["state"] = WAITING
                    st["error"] = ""
                    st["reason"] = ""
                    st["recover"] = 0
                    st["auto_skip"] = False
                    st["no_content"] = False
                    st["content_sig"] = []
                    st["ts"] = time.time()
                    n += 1
                    if stage and cascade:
                        n += _reset_downstream_stages(
                            job, k, states=(DONE, SKIPPED, FAILED, CANCELLED))
            if not n and not stage:
                n = 1                        # 存量任务：无失败项也要重新评估一次
        if n:
            self._save()
            self._emit_jobs()
            self._schedule_evaluate()
        return bool(n)

    def remove_job(self, jid):
        with self._lock:
            proc = self._job_procs.get(jid)
            running = any(j == jid for j, _k in self._running)
            ev = self._cancel_events.get(jid)
            if ev is not None:
                ev.set()                     # 运行中：让执行体尽快退出
            self.jobs.pop(jid, None)
            self._job_procs.pop(jid, None)
            self._queue = [it for it in self._queue if it[0] != jid]
            # 正在跑的线程会自己在 finally 里摘掉 _workers 条目，这里不动它，
            # 否则执行槽被提前释放，并发上限会失真。没人跑时顺手清标志防泄漏。
            if not running:
                self._cancel_events.pop(jid, None)
        if proc is not None:
            try:
                kill_process_tree(proc)
            except Exception:  # noqa: BLE001
                pass
        self._save()
        self._emit_jobs()

    def _emit_jobs(self):
        payload = {"type": "jobs", "jobs": self.job_list(),
                   "auto": self.auto, "workers": self.max_workers,
                   "asrWorkers": self.max_asr_workers,
                   "calibWorkers": self.max_calib_workers,
                   "downloadWorkers": self.max_download_workers,
                   "publishWorkers": self.max_publish_workers,
                   "outputWorkers": self.max_output_workers,
                   "running": sorted(list(self._running))}
        # 指纹去重：1s tick × 每次 evaluate 都全量推送，会不断触发 daemon 的
        # _push_diff → 序列化整棵快照。内容没变就不推（仍必须推首帧）。
        try:
            sig = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
        except Exception:  # noqa: BLE001
            sig = None
        if sig is not None and sig == getattr(self, "_last_emit_sig", None):
            return
        self._last_emit_sig = sig
        self._emit(payload)

    # ---------- 持久化（幂等） ----------
    def _save(self):
        with self._lock:
            core = {"version": STATE_VERSION,
                    "session": self.session_id,
                    "auto": self.auto, "ai_calib": self.ai_calib,
                    "workers": self.max_workers,
                    "asr_workers": self.max_asr_workers,
                    "calib_workers": self.max_calib_workers,
                    "download_workers": self.max_download_workers,
                    "publish_workers": self.max_publish_workers,
                    "output_workers": self.max_output_workers,
                    "dismissed": dict(self._dismissed),
                    "jobs": {jid: j.to_dict() for jid, j in self.jobs.items()}}
            # 内容指纹：完成风暴 / 1s tick 里大量 _save 内容其实完全相同，
            # 全量序列化+写盘纯属浪费。注意 "saved" 不入指纹，否则永远不等。
            try:
                blob = json.dumps(core, ensure_ascii=False, sort_keys=True)
            except Exception:  # noqa: BLE001
                return
            if blob == getattr(self, "_last_saved_blob", None):
                return
        data = dict(core)
        data["saved"] = time.time()
        try:
            engine._atomic_write(self.state_path,
                                 json.dumps(data, ensure_ascii=False, indent=2))
            self._last_saved_blob = blob
        except Exception:  # noqa: BLE001
            self._last_saved_blob = None    # 写失败：下次必须重试，不能误判为已落盘

    def _load(self):
        path = self.state_path
        if not os.path.isfile(path):
            return
        try:
            data = json.loads(engine.read_text_any(path))
        except Exception:  # noqa: BLE001 - 状态文件损坏：重建，绝不让程序起不来
            self._backup_broken(path)
            return
        if not isinstance(data, dict):
            return
        # 新会话（开机 / 重开应用）：未完成任务只恢复状态，不自动点火。
        # 同一会话内的 daemon 崩溃重启（session 相同）仍按原逻辑自动续跑。
        same_session = str(data.get("session") or "") == self.session_id
        self.max_asr_workers = self._clamp_workers(data.get("asr_workers", self.max_asr_workers))
        self.max_calib_workers = self._clamp_workers(data.get("calib_workers", self.max_calib_workers))
        self.max_download_workers = self._clamp_workers(
            data.get("download_workers", self.max_download_workers))
        self.max_publish_workers = self._clamp_workers(
            data.get("publish_workers", self.max_publish_workers))
        self.max_output_workers = self._clamp_workers(
            data.get("output_workers", self.max_output_workers))
        dis = data.get("dismissed")
        if isinstance(dis, dict):
            self._dismissed = {str(k): str(v or "") for k, v in dis.items()}
        for jid, jd in (data.get("jobs") or {}).items():
            if not isinstance(jd, dict):
                continue
            job = Job.from_dict(jd)
            for k, st in job.stages.items():
                # 重启恢复：RUNNING 说明上次退出时该阶段没收尾。
                # 首次（recover=0）复位 READY 重新点火；若复位后又反复丢失
                # （recover≥1），判 FAILED，避免「崩→复位→再崩」死循环。
                if st["state"] == RUNNING:
                    # 进程重启＝全新的执行机会：一律复位 READY 重新点火。
                    # recover 计数只在同进程内由 _reconcile_running 递增，
                    # 不因「重启时正在跑」而累积（长下载跨重启是正常场景）。
                    st["state"] = READY
                    st["reason"] = "上次退出时该阶段未收尾，已自动复位"
                    self.boot_notes.append(
                        "[恢复] %s：%s 上次未收尾，已自动复位"
                        % (job.name or job.id, STAGE_LABELS.get(k, k)))
                elif st["state"] == READY:
                    st["state"] = WAITING
                elif st["state"] == FAILED and str(st.get("error") or "") == "用户已取消":
                    # v2 → v3：旧的「取消记成失败」迁移成独立的 cancelled 态
                    st["state"] = CANCELLED
                elif st["state"] not in (WAITING, DONE, FAILED, SKIPPED, CANCELLED):
                    st["state"] = WAITING
                # DONE 阶段的产物若已被删掉 → 回退到 WAITING 重做并级联复位下游
                if st["state"] == DONE and st["out"] and not os.path.exists(st["out"]):
                    if k != STAGE_DOWNLOAD:
                        st["state"] = WAITING
                        _reset_downstream_stages(job, k, states=(DONE, SKIPPED))
            _heal_stale_no_content(job)
            if not same_session:
                resumable = any(st["state"] in (WAITING, READY)
                                for st in job.stages.values())
                if resumable and not getattr(job, "bootstrap", False):
                    # 标记成存量任务：evaluate 会跳过自动点火，等用户点「执行」。
                    job.bootstrap = True
                    self.boot_notes.append(
                        "[恢复] %s：上次会话未完成，已暂停；点「执行」继续"
                        % (job.name or job.id))
            self.jobs[job.id or jid] = job

    @staticmethod
    def _backup_broken(path):
        try:
            os.replace(path, path + ".broken")
        except OSError:
            pass
