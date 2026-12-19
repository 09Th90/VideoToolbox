# -*- coding: utf-8 -*-
# @version 4.26.1
"""流水线离线自检（v1.14.0）：临时目录 + 假文件 + mock 引擎调用。

不联网、不碰真实下载目录、不需要 GUI：
  · 目录：tempfile 自建，假 .mp4/.m4a/.srt 都是几 KB 的占位文件；
  · 引擎：ensure_ffmpeg / get_duration / merge_pair 全部 mock；
  · 校准：跑真实的 subtitle_calib_merged.py（纯本地脚本，离线安全）；
  · 事件循环：只用 QCoreApplication（QtCore，无 GUI）。
用法：python _selftest_pipeline.py   →  结果写入 <仓库根>/_selftest_pipeline_result.txt
"""

import ast
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
# ⚠️ HERE 已是 scripts/dev ⇒ 再上两层才是仓库根（勿多剥一层）
ROOT = os.path.dirname(os.path.dirname(HERE))
#: 主程序源码在 <仓库根>/src
SRC = os.environ.get("VT_PIPE_SRC") or os.path.join(ROOT, "src")
sys.path.insert(0, SRC)

from PySide6.QtCore import QCoreApplication, QTimer         # noqa: E402

app = QCoreApplication.instance() or QCoreApplication(sys.argv)

import video_toolbox as engine                             # noqa: E402
import features.library.media_registry as mreg            # noqa: E402
import features.pipeline.pipeline as pl                    # noqa: E402

RESULT_PATH = os.path.join(ROOT, "_selftest_pipeline_result.txt")
LINES = []
FAILS = []
PIPE_LOG = []


def _pipe_log(msg):
    PIPE_LOG.append(f"[{time.time() % 1000:7.2f}] " + str(msg))
    if len(PIPE_LOG) > 2000:
        del PIPE_LOG[:1000]


def check(name, cond, detail=""):
    ok = bool(cond)
    LINES.append(("PASS" if ok else "FAIL") + " | " + name +
                 ((" | " + str(detail)) if detail else ""))
    if not ok:
        FAILS.append(name)
    return ok


def note(text):
    LINES.append("     · " + str(text))


# ---------------------------- mock 区 ----------------------------
CALLS = {"smart_pair": 0, "merge": 0, "read_text_any": 0, "write_text_utf8": 0,
         "ytdlp": 0, "asr": 0}
#: 需要模拟“视频自带音轨”的文件名集合（其余文件按无音轨处理）
AUDIO_PROBE = set()

_smart_pair_orig = engine.smart_pair
_read_orig = engine.read_text_any
_write_orig = engine.write_text_utf8


def _mock_smart_pair(mp4s, m4as, webas, srts, asss, ffprobe_path):
    CALLS["smart_pair"] += 1
    return _smart_pair_orig(mp4s, m4as, webas, srts, asss, ffprobe_path)


def _mock_read(path, *a, **k):
    CALLS["read_text_any"] += 1
    return _read_orig(path, *a, **k)


def _mock_write(path, text, *a, **k):
    CALLS["write_text_utf8"] += 1
    return _write_orig(path, text, *a, **k)


def _mock_probe_audio_codec(path, ffprobe_path):
    """只给 AUDIO_PROBE 里的文件返回音轨编码；其余按探测失败处理。"""
    return "opus" if os.path.basename(path) in AUDIO_PROBE else ""


def _fake_transcribe_cli(job, out_path, ctx):
    """替身 ASR：写一份英文 SRT，验证重活不联网。"""
    CALLS["asr"] += 1
    put(out_path, text=SRT_EN)
    return out_path


def _fake_merge(mp4, audio, atype, sub, stype, out, ffmpeg, ass_mode="burn"):
    CALLS["merge"] += 1
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "wb") as f:
        f.write(b"\x00" * 2048)          # 假成品（只验证流程，不验证编码）
    return True, out


engine.smart_pair = _mock_smart_pair
engine.read_text_any = _mock_read
engine.write_text_utf8 = _mock_write
engine.merge_pair = _fake_merge
engine.ensure_ffmpeg = lambda: ("ffmpeg_mock", "ffprobe_mock")
engine.get_duration = lambda path, ffprobe: 100.0
engine.probe_audio_codec = _mock_probe_audio_codec
pl._run_transcribe_api = _fake_transcribe_cli


# ---------------------------- 工具 ----------------------------
def wait_until(pred, timeout=12.0, interval=0.05):
    end = time.time() + timeout
    while time.time() < end:
        app.processEvents()
        if pred():
            return True
        time.sleep(interval)
    return bool(pred())


def put(path, size=2048, text=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = (text or ("x" * size)).encode("utf-8")
    with open(path, "wb") as f:
        f.write(data)
    return path


SRT = ("1\n00:00:00,000 --> 00:00:02,000\n鸣潮 漂泊者 登场\n\n"
       "2\n00:00:02,000 --> 00:00:04,000\n对决 开始\n\n"
       "3\n00:00:04,000 --> 00:00:06,000\n谢谢观看\n\n")
SRT_EN = ("1\n00:00:00,000 --> 00:00:02,000\nHello world\n\n"
          "2\n00:00:02,000 --> 00:00:04,000\nWuthering Waves\n\n"
          "3\n00:00:04,000 --> 00:00:06,000\nThank you for watching\n\n")
INFO_JSON = {"title": "测试视频", "uploader": "tester",
             "formats": [
                 {"format_id": "137", "height": 1080, "vcodec": "avc1.640028",
                  "filesize": 10_000_000},
                 {"format_id": "140", "height": 0, "vcodec": "none",
                  "filesize": 5_000_000}]}


def make_pipeline(root, auto=True, poll=0.3, name="dl", workers=None,
                  state_name="pipeline_state.json"):
    d = os.path.join(root, name)
    os.makedirs(d, exist_ok=True)
    reg = mreg.MediaRegistry(dirs=[d], poll_interval=poll, use_watcher=False,
                             settle_seconds=SETTLE)
    pipe = pl.Pipeline(reg, auto=auto, ai_calib=False, workers=workers,
                       state_path=os.path.join(root, state_name),
                       log=_pipe_log, ignite_existing=True)
    reg.add_listener(pipe.on_files_changed)
    reg.start()
    return d, reg, pipe


# ---------------------------- 用例 ----------------------------
#: 自检里把"落盘稳定"阈值收紧（默认 2.0s），保证用例跑得快；
#: 机制本身（连续两次观察 + 稳定时长 + 无 .part）照常生效
SETTLE = 0.3
#: 中间产物目录隔离到系统临时目录，避免与历史残留互相污染（否则旧产物会被复用）
pl.WORK_ROOT = os.path.join(tempfile.gettempdir(), "vt_pipeline_work_selftest")
shutil.rmtree(pl.WORK_ROOT, ignore_errors=True)


def case_missing_audio_then_ready(root):
    """缺 m4a → 不点火；补放 m4a → 轮询兜底 5 秒内自动点火。"""
    d, reg, pipe = make_pipeline(root, name="dl_wait")
    vdir = os.path.join(d, "视频A")
    put(os.path.join(vdir, "视频A.mp4"))
    reg.poll_once()                                   # 首轮索引
    pipe.manual_evaluate()
    ok = wait_until(lambda: any(j["name"] == "视频A" for j in pipe.job_list()), 8)
    check("目录变更 → 生成 job", ok)
    # 只有 mp4：等 download 完成，merge 必须仍是 waiting（不点火）
    ok = wait_until(lambda: state_of(pipe, "视频A", "download") == pl.DONE, 10)
    check("DOWNLOAD 阶段已完成", ok,
          "download=" + state_of(pipe, "视频A", "download"))
    check("缺 m4a 时 MERGE 不点火",
          state_of(pipe, "视频A", "merge") == pl.WAITING,
          "merge=" + state_of(pipe, "视频A", "merge"))

    # 补放 m4a：靠 registry 的轮询兜底（不手动 poll）自动点火
    before = CALLS["merge"]
    put(os.path.join(vdir, "视频A.m4a"))
    t0 = time.time()
    trace = []
    fired = False
    while time.time() - t0 < 6.0:
        app.processEvents()
        if CALLS["merge"] > before:
            fired = True
            break
        if len(trace) < 30:
            trace.append(f"{time.time() - t0:.1f}s:{state_of(pipe, '视频A', 'merge')}"
                         f"/m{CALLS['merge']}/sp{CALLS['smart_pair']}")
        time.sleep(0.2)
    note("补放后轨迹 " + " ".join(trace))
    check("补放 m4a 后轮询兜底自动点火（≤5s）", fired and time.time() - t0 <= 5.0,
          f"用时 {time.time() - t0:.2f}s")
    ok = wait_until(lambda: state_of(pipe, "视频A", "merge") == pl.DONE, 8)
    check("MERGE 自动跑完", ok, "merge=" + state_of(pipe, "视频A", "merge"))
    check("配对复用 engine.smart_pair", CALLS["smart_pair"] >= 1,
          f"调用 {CALLS['smart_pair']} 次")
    reg.stop()


def state_of(pipe, name, stage):
    for j in pipe.job_list():
        if j["name"] == name:
            return (j.get("stages") or {}).get(stage, {}).get("state")
    return ""


def case_full_chain(root):
    """自带中文 srt：MERGE → TRANSLATE(跳过：已是中文) → 校准 → PACKAGE 全自动。"""
    d, reg, pipe = make_pipeline(root, name="dl_full")
    vdir = os.path.join(d, "视频B")
    put(os.path.join(vdir, "视频B.mp4"))
    put(os.path.join(vdir, "视频B.m4a"))
    put(os.path.join(vdir, "视频B.srt"), text=SRT)
    put(os.path.join(vdir, "封面.jpg"))
    reg.poll_once()
    pipe.manual_evaluate()
    ok = wait_until(lambda: state_of(pipe, "视频B", "package") == pl.DONE, 25)
    st = next((j["stages"] for j in pipe.job_list() if j["name"] == "视频B"), {})
    check("全链自动接续到 PACKAGE 完成", ok,
          " / ".join(f"{k}={st.get(k, {}).get('state')}" for k in pl.STAGE_ORDER))
    check("已是中文字幕 → TRANSLATE 标记 SKIPPED",
          st.get("translate", {}).get("state") == pl.SKIPPED,
          st.get("translate", {}).get("reason", ""))
    if os.path.isfile(engine.APP_DIR and os.path.join(engine.APP_DIR, "subtitle_calib_merged.py")):
        check("CALIB1 完成或按 AI 状态跳过（v3.3.1 起走 AI 精确校准）",
              st.get("calib1", {}).get("state") in (pl.DONE, pl.SKIPPED),
              "state=%s %s" % (st.get("calib1", {}).get("state"),
                               st.get("calib1", {}).get("error", "")))
    else:
        note("校准脚本缺失，CALIB1 断言降级为 SKIPPED")
    # 打包只复制、不移动：原始文件必须还在
    check("PACKAGE 不移动原始文件",
          os.path.isfile(os.path.join(vdir, "视频B.mp4"))
          and os.path.isfile(os.path.join(vdir, "视频B.srt")))
    # v1.17.1：不再建「成品」目录，交付字幕按「字幕翻译」格式写回原文件夹
    # （该用例字幕已是中文 → 翻译 SKIPPED → 与引擎 need_translate=False 一样不带服务后缀）
    check("PACKAGE 不再生成独立成品目录", not os.path.isdir(os.path.join(root, "成品")))
    deliver = os.path.join(vdir, "【字幕】视频B.srt")
    check("成品字幕按「字幕翻译」格式写回原文件夹", os.path.isfile(deliver),
          deliver if os.path.isfile(deliver) else "(未生成)")
    check("文本读写走 read_text_any / write_text_utf8",
          CALLS["read_text_any"] >= 1 and CALLS["write_text_utf8"] >= 1,
          f"read={CALLS['read_text_any']} write={CALLS['write_text_utf8']}")
    reg.stop()
    return pipe


def case_watch_embedded_audio(root):
    """mp4 自带音轨 + 中文字幕、没有 m4a：MERGE 直接完成，不空等音轨。"""
    d, reg, pipe = make_pipeline(root, name="dl_audio")
    vdir = os.path.join(d, "视频H")
    put(os.path.join(vdir, "视频H.mp4"))
    put(os.path.join(vdir, "视频H.srt"), text=SRT)
    AUDIO_PROBE.add("视频H.mp4")
    before = CALLS["merge"]
    reg.poll_once()
    pipe.manual_evaluate()
    ok = wait_until(lambda: state_of(pipe, "视频H", "package") == pl.DONE, 25)
    check("自带音轨 → MERGE 不等待 m4a",
          state_of(pipe, "视频H", "merge") == pl.DONE,
          "merge=" + state_of(pipe, "视频H", "merge"))
    check("自带音轨 → 不调用 ffmpeg 合并",
          CALLS["merge"] == before, f"调用 {CALLS['merge'] - before} 次")
    check("自带音轨 → 后续字幕链跑到 PACKAGE", ok,
          " / ".join(f"{k}={state_of(pipe, '视频H', k)}" for k in pl.CHAIN_WATCH))
    reg.stop()


def find_job(pipe, name):
    return next((j for j in pipe.job_list() if j["name"] == name), None)


def case_failure_isolation(root, pipe_full):
    """注入某阶段异常 → 该阶段 FAILED，其它 job 不受影响。"""
    d, reg, pipe = make_pipeline(root, name="dl_fail")
    vdir_ok = os.path.join(d, "视频C")
    put(os.path.join(vdir_ok, "视频C.mp4"))
    put(os.path.join(vdir_ok, "视频C.m4a"))
    vdir_bad = os.path.join(d, "视频D")
    put(os.path.join(vdir_bad, "视频D.mp4"))
    put(os.path.join(vdir_bad, "视频D.m4a"))
    reg.poll_once()
    note("索引文件：" + ", ".join(sorted(os.path.basename(p)
                                        for p in reg.index))[:200])

    orig_run = pl.STAGE_BY_KEY[pl.STAGE_MERGE].run

    def boom(job, ctx):
        if job.name == "视频D":
            raise RuntimeError("注入的合并失败")
        return orig_run(job, ctx)

    pl.STAGE_BY_KEY[pl.STAGE_MERGE].run = boom
    try:
        pipe.manual_evaluate()
        ok = wait_until(lambda: state_of(pipe, "视频D", "merge") == pl.FAILED, 12)
        check("注入异常 → 阶段 FAILED", ok,
              "merge=" + state_of(pipe, "视频D", "merge"))
        check("失败不阻塞其它 job",
              state_of(pipe, "视频C", "merge") == pl.DONE,
              "视频C merge=" + state_of(pipe, "视频C", "merge"))
        check("失败阶段后续不再自动推进",
              state_of(pipe, "视频D", "translate") == pl.WAITING,
              state_of(pipe, "视频D", "translate"))
        jd = find_job(pipe, "视频D")
        check("失败信息已记录",
              bool(jd and jd["stages"]["merge"]["error"]),
              (jd or {}).get("stages", {}).get("merge", {}).get("error", "(无 job)"))
        # 重试：清掉 FAILED 后应重新点火
        pl.STAGE_BY_KEY[pl.STAGE_MERGE].run = orig_run
        if jd:
            pipe.retry(jd["id"])
        check("重试后重新点火并成功",
              wait_until(lambda: state_of(pipe, "视频D", "merge") == pl.DONE, 12),
              "merge=" + state_of(pipe, "视频D", "merge"))
    finally:
        pl.STAGE_BY_KEY[pl.STAGE_MERGE].run = orig_run
        reg.stop()


def case_bootstrap_no_ignite(root):
    """默认 ignite_existing=False：启动前就在目录里的存量任务不自动点火，
    用户点「执行」后才开始跑（避免一启动就把几十个历史视频全部重跑）。"""
    d = os.path.join(root, "dl_boot")
    vdir = os.path.join(d, "视频G")
    put(os.path.join(vdir, "视频G.mp4"))
    put(os.path.join(vdir, "视频G.m4a"))
    reg = mreg.MediaRegistry(dirs=[d], poll_interval=0.3, use_watcher=False,
                             settle_seconds=SETTLE)
    pipe = pl.Pipeline(reg, auto=True,
                       ai_calib=False, state_path=os.path.join(root, "st_boot.json"),
                       log=_pipe_log)          # ignite_existing 默认 False
    reg.add_listener(pipe.on_files_changed)
    reg.start()
    reg.poll_once()
    pipe.manual_evaluate()
    wait_until(lambda: False, 1.5)
    check("存量任务不自动点火",
          state_of(pipe, "视频G", "merge") == pl.WAITING,
          "merge=" + state_of(pipe, "视频G", "merge"))
    job = find_job(pipe, "视频G")
    check("存量任务状态有提示",
          bool(job) and "存量" in (job.get("status") or ""),
          (job or {}).get("status", ""))
    if job:
        pipe.retry(job["id"])
    check("点「执行」后存量任务开始跑",
          wait_until(lambda: state_of(pipe, "视频G", "merge") == pl.DONE, 12),
          "merge=" + state_of(pipe, "视频G", "merge"))
    reg.stop()


def case_translate_unit(root):
    """翻译函数单测：双语输出、时间轴不动、中文字幕自动跳过、行数对齐兜底。"""
    import types

    def fake_bing(lines, target="zh-Hans", log=None):
        return [f"译{i}" for i in range(len(lines))]      # 始终按行数返回

    orig = pl._bing_translate_lines
    pl._bing_translate_lines = fake_bing
    ctx = types.SimpleNamespace(log=lambda m: None, proxy=lambda: "")
    try:
        src = os.path.join(root, "t_en.srt")
        put(src, text=SRT_EN)
        out = os.path.join(root, "t_zh.srt")
        pl._translate_srt_file(src, out, ctx)
        text = engine.read_text_any(out)
        check("翻译产物时间轴不变", text.count("-->") == 3
              and "00:00:00,000 --> 00:00:02,000" in text)
        check("翻译产物为双语（原文+译文）",
              "Hello world" in text and "译" in text)
        zh = os.path.join(root, "t_cn.srt")
        put(zh, text=SRT)
        try:
            pl._translate_srt_file(zh, os.path.join(root, "x.srt"), ctx)
            check("中文字幕 → 主动跳过", False, "未抛 SkipStage")
        except pl.SkipStage as e:
            check("中文字幕 → 主动跳过", "中文" in str(e), str(e))
    finally:
        pl._bing_translate_lines = orig


def case_state_migration(root):
    """旧链接链补 transcribe；auto_skip 重启后保留；目录链不插转录。"""
    legacy = {
        "id": "link_legacy", "name": "旧任务", "dir": root, "video": "",
        "kind": "link", "url": "https://example.com/old",
        "chain": ["download", "translate", "calib1", "calib2", "package"],
        "stages": {
            "download": {"state": "done"},
            "translate": {"state": "skipped", "auto_skip": True,
                          "reason": "无需执行（输入条件不满足）"},
        },
    }
    job = pl.Job.from_dict(legacy)
    check("旧链接链自动补 TRANSCRIBE/PUBLISH",
          job.chain == [pl.STAGE_DOWNLOAD, pl.STAGE_TRANSCRIBE,
                        pl.STAGE_TRANSLATE, pl.STAGE_CALIB1,
                        pl.STAGE_CALIB2, pl.STAGE_PUBLISH, pl.STAGE_PACKAGE],
          " / ".join(job.chain))
    check("auto_skip 重启后保留",
          job.stages[pl.STAGE_TRANSLATE].get("auto_skip") is True,
          str(job.stages[pl.STAGE_TRANSLATE]))
    watch = {"id": "w", "name": "目录任务", "dir": root, "video": "",
             "kind": "watch",
             "chain": ["download", "merge", "transcribe", "translate",
                       "calib1", "calib2", "package"]}
    jw = pl.Job.from_dict(watch)
    check("目录链不插 TRANSCRIBE", pl.STAGE_TRANSCRIBE not in jw.chain,
          " / ".join(jw.chain))


def case_link_full(root):
    """链接任务全链：add_link → 下载(原片/字幕/封面/信息) → 谷歌翻译 →
    校准一 → 二次校准（AI 关=SKIPPED；AI 开=DONE，mock）→ 打包。"""
    import types

    link_dir = os.path.join(root, "dl_link")
    os.makedirs(link_dir, exist_ok=True)
    # ---- mock 引擎侧下载依赖（不联网、不碰真实下载目录） ----
    saved = {name: getattr(engine, name) for name in
             ("get_saved_download_dir", "ensure_ytdlp", "fetch_info_json",
              "ytdlp_proxy_args", "ai_detect_language", "ytdlp_sub_langs",
              "write_info_txt", "make_cover_1280x720", "ai_mod", "calib_ai_run")}
    saved_run_ytdlp = pl._run_ytdlp
    engine.get_saved_download_dir = lambda: link_dir
    engine.ensure_ytdlp = lambda: "ytdlp_mock.exe"

    def fake_fetch_info(ytdlp, url, **k):
        meta = dict(INFO_JSON)
        if "nosub" in str(url):
            meta["title"] = "无字幕测试"
        return json.dumps(meta, ensure_ascii=False)

    engine.fetch_info_json = fake_fetch_info
    engine.ytdlp_proxy_args = lambda: []
    engine.ai_detect_language = lambda t: "en"
    engine.ytdlp_sub_langs = lambda c, d="": "en"

    def fake_info_txt(folder, data, quality_label=""):
        put(os.path.join(folder, "视频信息.txt"), text="info")

    def fake_cover(ffmpeg, folder, timeout=60):
        put(os.path.join(folder, "封面.jpg"))
        return True

    engine.write_info_txt = fake_info_txt
    engine.make_cover_1280x720 = fake_cover

    def fake_run_ytdlp(ctx, cmd):
        CALLS["ytdlp"] += 1
        i = list(cmd).index("-o")
        folder = os.path.dirname(str(cmd[i + 1]).replace("%%", "%"))
        if "--write-subs" in cmd:
            if "无字幕" not in folder:      # nosub 链接：模拟站点没有字幕
                put(os.path.join(folder, "video.en.srt"), text=SRT_EN)
        else:
            put(os.path.join(folder, "video.mp4"))
            put(os.path.join(folder, "video.jpg"))
        return 0, []

    pl._run_ytdlp = fake_run_ytdlp

    def fake_bing(lines, target="zh-Hans", log=None):
        return [f"译{i}" for i in range(len(lines))]

    saved_bing = pl._bing_translate_lines
    pl._bing_translate_lines = fake_bing

    def fake_calib_ai_run(src, out=None, **k):
        put(out, text=SRT)
        return {"ok": True, "out": out, "round": 2}

    engine.calib_ai_run = fake_calib_ai_run
    saved_set_cfg = pl.Pipeline.__dict__.get("_set_cfg")

    reg = mreg.MediaRegistry(dirs=[link_dir], poll_interval=0.3,
                             use_watcher=False, settle_seconds=SETTLE)
    pipe = pl.Pipeline(reg, auto=True,
                       ai_calib=False, state_path=os.path.join(root, "st_link.json"),
                       log=_pipe_log, ignite_existing=True)
    reg.add_listener(pipe.on_files_changed)
    reg.start()

    def job_state(url_suffix, stage):
        for j in pipe.job_list():
            if j.get("kind") == "link" and str(j.get("url", "")).endswith(url_suffix):
                return (j.get("stages") or {}).get(stage, {}).get("state")
        return ""

    try:
        jid, msg = pipe.add_link("https://www.youtube.com/watch?v=abc")
        check("add_link 创建任务", bool(jid), msg)
        jid2, _ = pipe.add_link("https://www.youtube.com/watch?v=abc")
        check("重复链接不重复建任务", jid2 == jid)
        ok = wait_until(lambda: job_state("v=abc", "package") == pl.DONE, 40)
        check("链接任务全链跑到 PACKAGE", ok,
              " / ".join(f"{k}={job_state('v=abc', k)}"
                         for k in pl.CHAIN_LINK))
        jl = [j for j in pipe.job_list()
              if j.get("kind") == "link" and j.get("url", "").endswith("v=abc")]
        check("下载产物已归档到 job（视频/字幕/封面/信息）",
              bool(jl) and os.path.isfile(jl[0].get("video") or "")
              and jl[0].get("files", {}).get("subtitle")
              and jl[0].get("files", {}).get("cover")
              and jl[0].get("files", {}).get("info"),
              str((jl or [{}])[0].get("files", {}))[:160])
        check("任务名来自视频标题", bool(jl) and jl[0].get("name") == "测试视频",
              (jl or [{}])[0].get("name", ""))
        check("下载目录不落在真实下载目录",
              bool(jl) and (jl[0].get("dir") or "").startswith(link_dir),
              (jl or [{}])[0].get("dir", ""))
        check("AI 关闭 → 二次校准 SKIPPED",
              job_state("v=abc", "calib2") == pl.SKIPPED,
              job_state("v=abc", "calib2"))
        check("英文字幕 → 翻译自动完成（双语）",
              job_state("v=abc", "translate") == pl.DONE,
              job_state("v=abc", "translate"))
        # v1.17.1：交付字幕按「字幕翻译」页同款格式（【字幕】名-谷歌翻译.srt、
        # 译文在上）直接写回下载时生成的原文件夹，不再另建成品目录
        vdir_link = (jl[0].get("dir") or "") if jl else ""
        deliver = os.path.join(vdir_link, "【字幕】测试视频-谷歌翻译.srt")

        def _zh_on_top(p):
            try:
                txt = engine.read_text_any(p)
            except Exception:  # noqa: BLE001
                return False
            for block in txt.replace("\r\n", "\n").split("\n\n"):
                lines = [l for l in block.split("\n") if l.strip()]
                if len(lines) >= 3:
                    return lines[2].startswith("译")
            return False

        check("交付字幕写回原文件夹（译文在上）",
              os.path.isfile(deliver) and _zh_on_top(deliver),
              deliver if os.path.isfile(deliver) else "(未生成)")
        check("不再生成独立成品目录", not os.path.isdir(os.path.join(link_dir, "成品")))
        # 链接任务目录不应再生成重复的 watch job
        n_jobs = sum(1 for j in pipe.job_list() if j.get("kind") == "watch"
                     and (j.get("dir") or "").startswith(link_dir))
        check("链接任务不产生重复 watch job", n_jobs == 0, f"{n_jobs} 个")

        # ---- AI 开启的第二个链接任务 → 二次校准 DONE ----
        class _FakeAI:
            @staticmethod
            def is_enabled():
                return True

        engine.ai_mod = lambda: _FakeAI()
        pl.Pipeline._set_cfg = staticmethod(lambda k, v: True)
        pipe.ai_calib = True
        jid3, _ = pipe.add_link("https://example.com/watch?v=v2")
        ok = wait_until(lambda: job_state("v=v2", "calib2") == pl.DONE, 40)
        check("AI 开启 → 二次校准自动完成", ok,
              "calib2=" + job_state("v=v2", "calib2"))
        check("二次校准后打包完成（成品引用最终 srt）",
              wait_until(lambda: job_state("v=v2", "package") == pl.DONE, 40),
              "package=" + job_state("v=v2", "package"))
        check("有字幕的链接 → 语音转录 SKIPPED",
              job_state("v=abc", "transcribe") == pl.SKIPPED,
              job_state("v=abc", "transcribe"))

        # ---- 无字幕链接 → 自动语音转录后继续 ----
        pipe.add_link("https://example.com/watch?v=nosub")
        ok = wait_until(lambda: job_state("v=nosub", "package") == pl.DONE, 40)
        check("无字幕链接 → 语音转录完成",
              job_state("v=nosub", "transcribe") == pl.DONE,
              job_state("v=nosub", "transcribe"))
        check("无字幕链接 → 转录后全链完成", ok,
              " / ".join(f"{k}={job_state('v=nosub', k)}"
                         for k in pl.CHAIN_LINK))
        jl4 = [j for j in pipe.job_list()
               if j.get("kind") == "link"
               and str(j.get("url", "")).endswith("v=nosub")]
        vdir4 = (jl4[0].get("dir") or "") if jl4 else ""
        deliver4 = os.path.join(vdir4, "【字幕】无字幕测试-谷歌翻译.srt")
        check("无字幕链接 → 交付字幕存在", os.path.isfile(deliver4),
              deliver4 if os.path.isfile(deliver4) else "(未生成)")
        check("无字幕链接 → ASR 已调用", CALLS["asr"] >= 1,
              f"调用 {CALLS['asr']} 次")
    finally:
        for name, fn in saved.items():
            setattr(engine, name, fn)
        pl._run_ytdlp = saved_run_ytdlp
        pl._bing_translate_lines = saved_bing
        if saved_set_cfg is not None:
            pl.Pipeline._set_cfg = saved_set_cfg
        reg.stop()


def case_persistence(root):
    """state 文件删除后重建；DONE 重启跳过；RUNNING 重启重置为 READY。"""
    d, reg, pipe = make_pipeline(root, name="dl_state")
    vdir = os.path.join(d, "视频E")
    put(os.path.join(vdir, "视频E.mp4"))
    put(os.path.join(vdir, "视频E.m4a"))
    reg.poll_once()
    pipe.manual_evaluate()
    wait_until(lambda: state_of(pipe, "视频E", "merge") == pl.DONE, 12)
    sp = pipe.state_path
    check("状态文件已写出", os.path.isfile(sp), sp)
    # 1) 删除 → 重建
    os.remove(sp)
    check("删除后重建（save 即重建）", (pipe._save(), os.path.isfile(sp))[1])
    # 2) 重启：DONE 阶段跳过（merge 不再被调用）
    before = CALLS["merge"]
    pid = next(j["id"] for j in pipe.job_list() if j["name"] == "视频E")
    reg2 = mreg.MediaRegistry(dirs=[d], poll_interval=0.5, use_watcher=False)
    reg2.settle_seconds = SETTLE
    pipe2 = pl.Pipeline(reg2, auto=True, ai_calib=False, state_path=sp)
    check("重启后 DONE 阶段保留",
          pipe2.get_job(pid).state(pl.STAGE_MERGE) == pl.DONE)
    wait_until(lambda: False, 0.3)
    pipe2.evaluate()
    wait_until(lambda: CALLS["merge"] == before, 4)
    check("重启后 DONE 阶段不再重跑（幂等）", CALLS["merge"] == before,
          f"merge 调用 {CALLS['merge'] - before} 次")
    # 3) RUNNING → READY（用链上的翻译阶段验证）
    pipe2.get_job(pid).stages[pl.STAGE_TRANSLATE]["state"] = pl.RUNNING
    pipe2._save()
    reg3 = mreg.MediaRegistry(dirs=[d], poll_interval=0.5, use_watcher=False)
    reg3.settle_seconds = SETTLE
    pipe3 = pl.Pipeline(reg3, auto=True, ai_calib=False, state_path=sp)
    check("进行中的阶段重启后重置为 READY",
          pipe3.get_job(pid).state(pl.STAGE_TRANSLATE) == pl.READY,
          pipe3.get_job(pid).state(pl.STAGE_TRANSLATE))
    # 4) 状态文件损坏 → 不崩、重建
    with open(sp, "w", encoding="utf-8") as f:
        f.write("{坏掉的 json")
    reg4 = mreg.MediaRegistry(dirs=[d], poll_interval=0.5, use_watcher=False)
    pipe4 = pl.Pipeline(reg4, auto=True, ai_calib=False, state_path=sp)
    check("状态文件损坏可容错启动", isinstance(pipe4.jobs, dict))
    reg.stop()


def case_auto_off(root):
    """关闭自动流水线：registry 照常索引，但无阶段自动点火。"""
    d, reg, pipe = make_pipeline(root, auto=False, name="dl_off")
    pipe.set_auto(False)
    vdir = os.path.join(d, "视频F")
    put(os.path.join(vdir, "视频F.mp4"))
    put(os.path.join(vdir, "视频F.m4a"))
    reg.poll_once()
    pipe.manual_evaluate()
    wait_until(lambda: False, 1.5)
    job = next((j for j in pipe.job_list() if j["name"] == "视频F"), None)
    check("关闭开关后仍建立索引与 job", job is not None and reg.index,
          f"索引 {len(reg.index)} 个文件")
    states = set((job or {}).get("stages", {}).get(k, {}).get("state")
                 for k in ((job or {}).get("chain") or pl.STAGE_ORDER))
    check("关闭开关后无阶段自动点火",
          states and pl.RUNNING not in states and pl.DONE not in states,
          "状态集=" + str(states))
    check("关闭开关后队列为空", not pipe._queue)
    # 打开开关 → 立即补点火
    pipe.set_auto(True)
    check("打开开关后补点火",
          wait_until(lambda: state_of(pipe, "视频F", "merge") == pl.DONE, 12),
          "merge=" + state_of(pipe, "视频F", "merge"))
    reg.stop()


def case_parallel_multi(root):
    """多任务并发：4 个任务同时推进，必须全部跑完（旧版单槽+泵竞态会卡死）。"""
    d, reg, pipe = make_pipeline(root, name="dl_par", workers=3,
                                 state_name="par_state.json")
    names = [f"视频P{i}" for i in range(4)]
    for nm in names:
        put(os.path.join(d, nm, nm + ".mp4"))
        put(os.path.join(d, nm, nm + ".m4a"))
        put(os.path.join(d, nm, nm + ".srt"), text=SRT)
    check("并发数夹取在 1~8",
          pl.Pipeline._clamp_workers(99) == pl.MAX_WORKERS
          and pl.Pipeline._clamp_workers(0) == pl.MIN_WORKERS
          and pl.Pipeline._clamp_workers("x") == pl.DEFAULT_WORKERS)
    reg.poll_once()
    pipe.manual_evaluate()
    # 一边等一边采样：并发峰值 与「同一 job 是否同时跑两个阶段」
    peak = [0]
    dup = [False]
    t_end = time.time() + 60
    while time.time() < t_end:
        app.processEvents()
        with pipe._lock:
            running = list(pipe._running)
        peak[0] = max(peak[0], len(running))
        if len(set(j for j, _k in running)) != len(running):
            dup[0] = True
        if all(state_of(pipe, nm, "package") == pl.DONE for nm in names):
            break
        time.sleep(0.05)
    ok = all(state_of(pipe, nm, "package") == pl.DONE for nm in names)
    check("4 个任务并发全部跑到 PACKAGE（不卡住）", ok,
          " / ".join(f"{nm}={state_of(pipe, nm, 'package')}" for nm in names))
    check("并发真的发生（峰值 >1）", peak[0] > 1, f"峰值 {peak[0]}")
    check("单任务内部严格串行（同 job 不会两个阶段同时在跑）", not dup[0])
    check("并发执行槽未泄漏（跑完后为空）", not pipe._workers and not pipe._running,
          f"workers={len(pipe._workers)} running={len(pipe._running)}")
    reg.stop()
    return pipe


def case_clear_jobs(root):
    """清空「任务进度」：清空即消失，且不会被目录评估原地重建。"""
    d, reg, pipe = make_pipeline(root, name="dl_clear", workers=2,
                                 state_name="clear_state.json")
    names = [f"视频C{i}" for i in range(3)]
    for nm in names:
        put(os.path.join(d, nm, nm + ".mp4"))
        put(os.path.join(d, nm, nm + ".m4a"))
        put(os.path.join(d, nm, nm + ".srt"), text=SRT)
    reg.poll_once()
    pipe.manual_evaluate()
    ok = wait_until(lambda: all(state_of(pipe, nm, "package") == pl.DONE
                                for nm in names), 45)
    check("清空前置：3 个任务跑完", ok,
          f"{len(pipe.job_list())} 个任务")

    now, deferred = pipe.clear_jobs()
    check("清空任务进度 → 任务列表为空", not pipe.job_list(),
          f"now={now} deferred={deferred} left={len(pipe.job_list())}")
    reg.poll_once()
    pipe.manual_evaluate()
    wait_until(lambda: False, 0.5)
    check("清空后目录评估不会原地重建历史任务", not pipe.job_list(),
          f"残留 {len(pipe.job_list())} 个")

    # 文件被替换（重新下载）→ 指纹变了，视为新任务正常建卡
    put(os.path.join(d, names[0], names[0] + ".mp4"), size=4096)
    reg.poll_once()
    pipe.manual_evaluate()
    ok = wait_until(lambda: len(pipe.job_list()) == 1, 10)
    check("清空后仅被替换的那一个重新出现", ok,
          f"当前 {len(pipe.job_list())} 个")

    # 链接任务：清空后重新添加同一链接必须还能入队
    jid, _msg = pipe.add_link("https://example.com/watch?v=clear-test")
    pipe.clear_jobs()
    jid2, _msg2 = pipe.add_link("https://example.com/watch?v=clear-test")
    check("清空后同链接任务可重新入队",
          bool(jid) and jid2 == jid
          and any(j["id"] == jid for j in pipe.job_list()))
    reg.stop()


def case_code_review():
    """代码审查：后台代码不得 import Qt 控件类；不得私自 open() 写文本。"""
    for fname in (os.path.join("features", "library", "media_registry.py"),
                  os.path.join("features", "pipeline", "pipeline.py")):
        path = os.path.join(SRC, fname) if os.path.isfile(os.path.join(SRC, fname)) \
            else os.path.join(HERE, fname)
        if not os.path.isfile(path):
            check(f"{fname} 存在", False, path)
            continue
        src = open(path, encoding="utf-8").read()
        tree = ast.parse(src)
        bad = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for a in node.names:
                    if a.name.split(".")[0] in ("qfluentwidgets",) or \
                       ".QtWidgets" in a.name or ".QtGui" in a.name:
                        bad.append(a.name)
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                if mod.split(".")[0] == "qfluentwidgets" or \
                   mod.endswith("QtWidgets") or mod.endswith("QtGui"):
                    bad.append(mod)
        check(f"{fname} 未 import Qt 控件模块", not bad, ",".join(bad))
        # 禁止私自 open() 写文本（urllib opener.open() 等方法调用不算）
        check(f"{fname} 未直接 open() 读写文本",
              re.search(r"(?<![.\w])open\(", src) is None)
        check(f"{fname} 使用统一编解码入口",
              "read_text_any" in src or "write_text_utf8" in src or "engine." in src)


def case_cli_import(root):
    """纯 CLI（无 QApplication）下可 import 且核心调度可跑。"""
    code = (
        "import sys, os, time\n"
        f"sys.path.insert(0, {SRC!r})\n"
        f"sys.path.insert(0, {HERE!r})\n"
        "import video_toolbox as engine\n"
        "import features.library.media_registry as mreg, features.pipeline.pipeline as pl\n"
        "engine.ensure_ffmpeg = lambda: ('ff','ff')\n"
        "engine.get_duration = lambda p, f: 100.0\n"
        "engine.merge_pair = lambda mp4, a, at, s, st, out, ff, ass_mode='burn': "
        "(open(os.path.join(os.path.dirname(out), os.path.basename(out)), 'wb').write(b'0'*64), (True, out))[1]\n"
        f"d = {os.path.join(root, 'dl_cli')!r}\n"
        "os.makedirs(os.path.join(d, 'V'), exist_ok=True)\n"
        "open(os.path.join(d, 'V', 'V.mp4'), 'wb').write(b'0'*64)\n"
        "open(os.path.join(d, 'V', 'V.m4a'), 'wb').write(b'0'*64)\n"
        "r = mreg.MediaRegistry(dirs=[d], poll_interval=0.2, use_watcher=False,"
        " settle_seconds=0.3)\n"
        "p = pl.Pipeline(r, auto=True,"
        " ai_calib=False, state_path=os.path.join(d, 'st.json'),"
        " ignite_existing=True)\n"
        "r.refresh(); time.sleep(0.4); r.refresh()\n"
        "p.evaluate()\n"
        "end = time.time() + 10\n"
        "ok = False\n"
        "while time.time() < end:\n"
        "    j = [x for x in p.job_list() if x['name'] == 'V']\n"
        "    if j and j[0]['stages']['merge']['state'] == 'done':\n"
        "        ok = True; break\n"
        "    time.sleep(0.1)\n"
        "print('CLI_OK' if ok else 'CLI_FAIL')\n"
    )
    py = engine.system_python() or sys.executable
    import subprocess
    try:
        out = subprocess.run([py, "-c", code], capture_output=True, text=True,
                             timeout=90, cwd=SRC)
        check("纯 CLI（无 QApplication）可 import 并跑通调度",
              "CLI_OK" in (out.stdout or ""),
              (out.stdout or "")[-200:] or (out.stderr or "")[-200:])
    except Exception as e:  # noqa: BLE001
        check("纯 CLI（无 QApplication）可 import 并跑通调度", False,
              f"{type(e).__name__}: {e}")


def main():
    root = tempfile.mkdtemp(prefix="vt_pipeline_selftest_")
    import traceback
    for fn in (lambda: case_missing_audio_then_ready(root),
               lambda: case_full_chain(root),
               lambda: case_watch_embedded_audio(root),
               lambda: case_failure_isolation(root, None),
               lambda: case_bootstrap_no_ignite(root),
               lambda: case_translate_unit(root),
               lambda: case_state_migration(root),
               lambda: case_link_full(root),
               lambda: case_persistence(root),
               lambda: case_auto_off(root),
               lambda: case_parallel_multi(root),
               lambda: case_clear_jobs(root),
               case_code_review,
               lambda: case_cli_import(root)):
        try:
            fn()
        except Exception:  # noqa: BLE001 - 单个用例炸了也要出报告
            check(f"{getattr(fn, '__name__', 'case')} 未异常退出", False,
                  traceback.format_exc(limit=3))
    try:
        shutil.rmtree(root, ignore_errors=True)
    except OSError:
        pass
    LINES.append("")
    LINES.append(f"总计 {len(LINES) - 1} 项，失败 {len(FAILS)} 项")
    if FAILS:
        LINES.append("失败项：" + "；".join(FAILS))
    if PIPE_LOG:
        LINES.append("")
        LINES.append("---- 流水线日志（末尾 40 条）----")
        LINES.extend(PIPE_LOG[-40:])
        LINES.append("---- 视频A 相关日志 ----")
        LINES.extend([x for x in PIPE_LOG if "视频A" in x][:40])
    with open(RESULT_PATH, "w", encoding="utf-8") as f:
        f.write("\n".join(LINES) + "\n")
    print("\n".join(LINES))
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
