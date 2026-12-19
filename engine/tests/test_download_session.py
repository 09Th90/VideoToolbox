# -*- coding: utf-8 -*-
# @version 4.24.0

"""下载链路修复（2026-12-08）单测。

运行：
    tools\\python\\python.exe -m unittest tests.test_download_session -v

覆盖验收点：
* session 单源 parity：流水线与 download-run 同调 build_download_session，
  lock_proxy / cancel / register / 原语言字幕 / raw_info 注入全对齐；
* fetch_info_json -J 带 --socket-timeout 20 --retries 2（快速失败）；
* probe_cache 命中 / TTL 过期 / 跨进程（磁盘）复用；
* job_status 与 Qt status_text 同口径（六类代表样本）；
* 流水线下载阶段命中 probe 缓存时注入 raw_info、跳过重新提取。
"""
from __future__ import annotations

import inspect
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TEST_ROOT = tempfile.mkdtemp(prefix="vt_sess_test_")
os.environ["VT_DATA_ROOT"] = TEST_ROOT
os.environ["VT_NO_SYNC"] = "1"
os.environ["VT_NO_CALIB_SYNC"] = "1"
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from core.download import probe_cache, session as sess, subtitles, ytdlp_util  # noqa: E402
from core.download.job import DownloadJobResult  # noqa: E402
from features import _media_service as msvc  # noqa: E402
from features.pipeline import pipeline as pipe_mod  # noqa: E402


class SessionParityTest(unittest.TestCase):
    def test_session_fields_align_download_page(self):
        ev = threading.Event()
        reg = lambda _p: None
        meta = {"language": "en-US", "subtitles": {"en": {}}, "formats": []}
        spec, hooks = sess.build_download_session(
            "https://example.com/x", meta=meta, with_subs=True,
            cancel=ev, register=reg)
        self.assertTrue(spec.lock_proxy)          # 下载页同口径：锁代理节点
        self.assertTrue(spec.require_video)
        self.assertEqual(spec.sub_langs, subtitles.original_sub_lang(meta))
        self.assertEqual(spec.sub_langs, "en")    # 单语，不拉 9 语言列表
        self.assertIs(hooks.cancel, ev)
        self.assertIs(hooks.register, reg)

    def test_extract_hook_passes_cancel_and_register(self):
        ev = threading.Event()
        seen = {}

        def fake_extract(y, u, log=None, cancel=None, register=None):
            seen["cancel"] = cancel
            seen["register"] = register
            return '{"formats": []}'

        reg = lambda _p: None
        with mock.patch.object(sess, "fetch_info_json", fake_extract):
            _spec, hooks = sess.build_download_session(
                "https://example.com/x", cancel=ev, register=reg)
            hooks.extract("ytdlp", "https://example.com/x")
        self.assertIs(seen["cancel"], ev)
        self.assertIs(seen["register"], reg)

    def test_both_call_sites_use_session_single_source(self):
        src_pipe = inspect.getsource(pipe_mod._download_link_run_job)
        self.assertIn("build_download_session", src_pipe)
        self.assertIn("lock_proxy=True", src_pipe)
        self.assertNotIn("lock_proxy=False", src_pipe)
        src_media = inspect.getsource(msvc._op_download_run)
        self.assertIn("build_download_session", src_media)


class FetchInfoFastFailTest(unittest.TestCase):
    def test_j_command_has_socket_timeout_and_retries(self):
        captured = {}

        class FakeProc:
            returncode = 0

            def poll(self):
                return 0

        def fake_popen(cmd, stdout=None, stderr=None):
            captured["cmd"] = list(cmd)
            if stdout is not None:
                stdout.write(b'{"formats": []}')
            return FakeProc()

        with mock.patch.object(ytdlp_util, "popen_process", fake_popen), \
                mock.patch.object(ytdlp_util, "ytdlp_proxy_args", lambda: []), \
                mock.patch.object(ytdlp_util, "ytdlp_cookie_args",
                                  lambda **_kw: []):
            raw = ytdlp_util.fetch_info_json("ytdlp", "https://example.com/x")
        self.assertEqual(raw, '{"formats": []}')
        cmd = captured["cmd"]
        self.assertIn("-J", cmd)
        i = cmd.index("--socket-timeout")
        self.assertEqual(cmd[i + 1], "20")
        j = cmd.index("--retries")
        self.assertEqual(cmd[j + 1], "2")


class ProbeCacheTest(unittest.TestCase):
    def test_hit_ttl_and_cross_process(self):
        url = "https://example.com/probe-cache"
        raw = '{"title": "t", "formats": []}'
        probe_cache.put(url, raw)
        self.assertEqual(probe_cache.take(url), raw)
        # 跨进程：清记忆后走磁盘
        probe_cache._MEM.clear()
        self.assertEqual(probe_cache.take(url), raw)
        # TTL 过期
        with mock.patch.object(probe_cache.time, "time",
                               return_value=time.time() + probe_cache.TTL_SECONDS + 1):
            self.assertEqual(probe_cache.take(url), "")
        self.assertEqual(probe_cache.take("https://example.com/other"), "")


class JobStatusCaliberTest(unittest.TestCase):
    def _job(self, kind="link"):
        return pipe_mod.Job("j1", "n", "", kind=kind)

    def test_six_representative_samples_match_qt(self):
        cases = []
        j = self._job()
        j.stages["download"]["state"] = pipe_mod.RUNNING
        j.progress = 42.0
        cases.append((j, "running", "下载中 42%"))
        j = self._job()
        j.stages["download"]["state"] = pipe_mod.FAILED
        cases.append((j, "failed", "失败：下载"))
        j = self._job()
        j.stages["download"]["state"] = pipe_mod.DONE
        j.video = ""
        cases.append((j, "waiting", "素材缺失（原视频已不在下载目录）"))
        j = self._job()
        j.stages["download"]["state"] = pipe_mod.DONE
        j.video = "X"
        cases.append((j, "waiting", "等待文件"))
        j = self._job()
        for k in j.chain:
            j.stages[k]["state"] = pipe_mod.DONE
        j.video = "X"
        cases.append((j, "done", "已完成"))
        j = self._job()
        for k in j.chain:
            j.stages[k]["state"] = pipe_mod.DONE
        j.video = "X"
        j.stages["translate"]["state"] = pipe_mod.SKIPPED
        j.stages["translate"]["no_content"] = True
        j.stages["translate"]["reason"] = "无内容可处理"
        cases.append((j, "skipped", "已跳过：无内容可处理"))
        for job, enum, text in cases:
            got_enum, got_text = pipe_mod.job_status(
                job.chain, job.stages, job.kind, job.video,
                getattr(job, "bootstrap", False), job.progress)
            self.assertEqual(got_enum, enum)
            self.assertEqual(got_text, text)
            self.assertEqual(job.status_text(), text)

    def test_any_done_no_longer_means_done(self):
        # 审计 P0-1 核心反例：download done + 其余 waiting ≠ done
        j = self._job()
        j.stages["download"]["state"] = pipe_mod.DONE
        j.video = "X"
        enum, _text = pipe_mod.job_status(j.chain, j.stages, j.kind, j.video)
        self.assertNotEqual(enum, "done")


class PipelineProbeReuseTest(unittest.TestCase):
    def test_download_stage_reuses_probe_raw_info(self):
        url = "https://example.com/reuse"
        raw = json.dumps({"title": "复用片", "language": "ja",
                          "subtitles": {"ja": {}}, "formats": []})
        probe_cache.put(url, raw)
        seen = {}

        def fake_run(spec, hooks):
            seen["spec"] = spec
            return DownloadJobResult(ok=True, video=os.path.join(TEST_ROOT, "v.mp4"),
                                     folder=TEST_ROOT, title="复用片")

        logs = []
        ctx = SimpleNamespace(
            download_root=lambda: TEST_ROOT,
            ffmpeg=lambda: (os.path.join(ROOT, "tools", "ffmpeg.exe"), ""),
            log=lambda m: logs.append(m),
            progress=lambda _p: None,
            cancel=threading.Event(),
            register=lambda _p: None,
        )
        job = SimpleNamespace(url=url, dir="", name="", video="")
        with mock.patch("core.download.job.run_download_job", fake_run):
            folder = pipe_mod._download_link_run_job(job, ctx)
        self.assertEqual(folder, TEST_ROOT)
        self.assertEqual(seen["spec"].raw_info, raw)
        self.assertEqual(seen["spec"].sub_langs, "ja")
        self.assertTrue(seen["spec"].lock_proxy)
        self.assertTrue(any("复用下载页探测结果" in m for m in logs))


if __name__ == "__main__":
    unittest.main()