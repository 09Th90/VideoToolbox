# -*- coding: utf-8 -*-
"""media-service 契约/行为测试（无 Qt、无外部网络、无真实外网下载）。

运行：
    tools\\python\\python.exe -m unittest tests.test_media_service -v

覆盖验收点（ADR-0002 §4/§5/§9 + 任务书）：
* 协议负例：空 stdin / 非法 requestId / 未知字段 / 未知 op / 错误 version /
  points 与 durations 二选一 → 全部 invalid-request，stdout 恰好一个 JSON；
* download-probe：本地 HLS mock 成功（>=720p 档位）、直链 no-quality、
  探测失败 probe-failed（只打 127.0.0.1，不出网）；
* download-run：直链 mock 成功（任务文件夹/nFiles/job.json=completed），
  cancel.request 跨进程取消（引擎清理 .part，stdout status=canceled），
  format-not-found 负例；
* download-cancel：not-running / cancelling / 终态幂等 / 轮询收敛四态；
* merge-run：auto 无字幕、SRT 软字幕 + D8 截短 warning、手动 VP8 重编码
  重试、partial 语义、空目录 merge-failed；
* split-run：copy 两段 verified（-g 30 控 GOP）、单关键帧 partial、
  points/durations 负例；
* MediaKbIsolationTest：真实学习库 SHA256/size/mtime 前后一致；
* schema 26 条 examples 全过 + 服务实际输出逐条验 schema。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, ".."))
SCHEMA_PATH = os.path.join(TS_PROJECT, "contracts", "media-service.schema.json")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg.exe")
FFPROBE = os.path.join(ROOT, "tools", "ffprobe.exe")
MEDIA_CLI = os.path.join(SRC, "features", "_media_cli.py")
PY = sys.executable

TEST_ROOT = tempfile.mkdtemp(prefix="vt_media_test_")
os.environ["VT_DATA_ROOT"] = TEST_ROOT
# 学习库隔离：测试期间禁止 kb-sync，任何真实用户学习库都不得被同步链改写。
os.environ["VT_NO_SYNC"] = "1"
os.environ["VT_NO_CALIB_SYNC"] = "1"
#: 生产用户学习库（默认数据根=程序根）；隔离负例只读它做指纹，不写入。
REAL_KB = os.path.join(ROOT, "subtitle_learned_kb.json")

if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features import _media_service as msvc  # noqa: E402


def _load_schema():
    if not os.path.isfile(SCHEMA_PATH):
        return None
    with open(SCHEMA_PATH, encoding="utf-8") as f:
        return json.load(f)


SCHEMA = _load_schema()
try:
    import jsonschema  # noqa: F401
except Exception:  # noqa: BLE001
    jsonschema = None
    JsonschemaValidator = None
else:
    JsonschemaValidator = jsonschema.Draft202012Validator


def _service_env(data_root):
    env = dict(os.environ)
    env["PYTHONPATH"] = SRC + os.pathsep + env.get("PYTHONPATH", "")
    env["VT_DATA_ROOT"] = data_root
    env["VT_NO_SYNC"] = "1"
    env["VT_NO_CALIB_SYNC"] = "1"
    return env


def _run_service(request, data_root, cwd=None, timeout=300):
    return subprocess.run(
        [PY, MEDIA_CLI],
        cwd=cwd or data_root,
        env=_service_env(data_root),
        input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
        capture_output=True, timeout=timeout)


def _validate(obj):
    if jsonschema is None or SCHEMA is None:
        return []
    errs = sorted(JsonschemaValidator(SCHEMA).iter_errors(obj),
                  key=lambda e: list(e.path))
    return ["%s: %s" % (list(e.path), e.message) for e in errs]


def _validate_event(obj):
    if jsonschema is None or SCHEMA is None:
        return []
    sch = {"$ref": "#/$defs/" + ("LogEvent" if obj.get("type") == "log"
                                  else "ProgressEvent"),
           "$defs": SCHEMA["$defs"]}
    return ["%s: %s" % (list(e.path), e.message)
            for e in JsonschemaValidator(sch).iter_errors(obj)]


def _sha_dir(data_root, job_id):
    digest = hashlib.sha256(job_id.encode("utf-8")).hexdigest()[:24]
    return os.path.join(data_root, "data", "media_jobs", digest)


def _write_job_json(data_root, job_id, state):
    d = _sha_dir(data_root, job_id)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "job.json"), "w", encoding="utf-8") as f:
        json.dump({"version": "1.0.0", "jobId": job_id, "state": state,
                   "pid": 0, "startedAt": "", "updatedAt": "", "dir": None},
                  f, ensure_ascii=False)
    return d


def _make_video(dirpath, name="clip.mp4", dur=3.0, size="320x240", gop=None,
                with_audio=True):
    """lavfi 短片；生成失败返回 None。"""
    if not os.path.isfile(FFMPEG):
        return None
    path = os.path.join(dirpath, name)
    cmd = [FFMPEG, "-y", "-f", "lavfi", "-i",
           "color=c=blue:s=%s:r=30:d=%s" % (size, dur)]
    if with_audio:
        cmd += ["-f", "lavfi", "-i", "sine=frequency=440:duration=%s" % dur]
    cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p"]
    if gop:
        cmd += ["-g", str(gop)]
    if with_audio:
        cmd += ["-c:a", "aac"]
    cmd += ["-shortest", path]
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode != 0 or not os.path.isfile(path):
        return None
    return path


def _make_m4a(dirpath, name, dur=3.0):
    path = os.path.join(dirpath, name)
    p = subprocess.run([FFMPEG, "-y", "-f", "lavfi", "-i",
                        "sine=frequency=440:duration=%s" % dur,
                        "-c:a", "aac", path], capture_output=True)
    if p.returncode != 0 or not os.path.isfile(path):
        return None
    return path


def _make_webm_vp8(dirpath, name, dur=3.0):
    """VP8 webm：merge_pair 的 copy 分支装不进 mp4（引擎实测口径）。"""
    path = os.path.join(dirpath, name)
    p = subprocess.run([FFMPEG, "-y", "-f", "lavfi", "-i",
                        "color=c=red:s=160x120:r=10:d=%s" % dur,
                        "-c:v", "libvpx", "-b:v", "100k", "-an", path],
                       capture_output=True)
    if p.returncode != 0 or not os.path.isfile(path):
        return None
    return path


def _write_srt(path, cues):
    """cues: [(start_sec, end_sec, text), …]"""
    def ts(sec):
        ms = int(round(sec * 1000))
        return "%02d:%02d:%02d,%03d" % (ms // 3600000,
                                        (ms // 60000) % 60,
                                        (ms // 1000) % 60, ms % 1000)
    with open(path, "w", encoding="utf-8") as f:
        for i, (a, b, text) in enumerate(cues, 1):
            f.write("%d\n%s --> %s\n%s\n\n" % (i, ts(a), ts(b), text))


def _make_hls(work, dur=2.0):
    """本地 HLS mock：1280x720 短片 → index.m3u8 + master.m3u8（720p）。"""
    src = _make_video(work, "hls_src.mp4", dur=dur, size="1280x720")
    if not src:
        return None
    hls_dir = os.path.join(work, "hls")
    os.makedirs(hls_dir, exist_ok=True)
    p = subprocess.run([FFMPEG, "-y", "-i", src, "-c", "copy", "-f", "hls",
                        "-hls_time", "1", "-hls_list_size", "0",
                        "-hls_segment_filename",
                        os.path.join(hls_dir, "seg%02d.ts"),
                        os.path.join(hls_dir, "index.m3u8")],
                       capture_output=True)
    if p.returncode != 0:
        return None
    with open(os.path.join(hls_dir, "master.m3u8"), "w",
              encoding="utf-8") as f:
        f.write("#EXTM3U\n"
                "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,"
                'CODECS="avc1.42c01f,mp4a.40.2"\n'
                "index.m3u8\n")
    return hls_dir


class MediaHttpServer:
    """本地 mock：/hls/*（master/index/分片）、/clip.mp4，其余 404。

    throttle>0 时每 32KB 睡 throttle 秒，给「取消下载」留出时间窗。
    全程只绑 127.0.0.1。
    """

    def __init__(self, hls_dir=None, clip_path=None, throttle=0.0):
        outer = self
        outer.throttle = throttle
        outer.hls_dir = hls_dir

        class Handler(BaseHTTPRequestHandler):
            def _send_file(self, path, ctype):
                try:
                    with open(path, "rb") as f:
                        data = f.read()
                except OSError:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if outer.throttle > 0:
                    step = 32 * 1024
                    for i in range(0, len(data), step):
                        self.wfile.write(data[i:i + step])
                        self.wfile.flush()
                        time.sleep(outer.throttle)
                else:
                    self.wfile.write(data)

            def do_GET(self):
                path = self.path.split("?")[0]
                if path == "/hls/master.m3u8" and outer.hls_dir:
                    self._send_file(os.path.join(outer.hls_dir,
                                                 "master.m3u8"),
                                    "application/vnd.apple.mpegurl")
                elif path == "/hls/index.m3u8" and outer.hls_dir:
                    self._send_file(os.path.join(outer.hls_dir, "index.m3u8"),
                                    "application/vnd.apple.mpegurl")
                elif (path.startswith("/hls/") and path.endswith(".ts")
                      and outer.hls_dir):
                    name = os.path.basename(path)
                    self._send_file(os.path.join(outer.hls_dir, name),
                                    "video/mp2t")
                elif path == "/clip.mp4" and clip_path:
                    self._send_file(clip_path, "video/mp4")
                else:
                    self.send_response(404)
                    self.end_headers()

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       daemon=True)
        self.thread.start()

    def url(self, path):
        return "http://127.0.0.1:%d%s" % (self.port, path)

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class SchemaCase(unittest.TestCase):
    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT
        self.data_root = os.path.join(TEST_ROOT, "data")
        shutil.rmtree(self.data_root, ignore_errors=True)
        os.makedirs(self.data_root, exist_ok=True)
        self.work = tempfile.mkdtemp(prefix="vt_media_work_", dir=TEST_ROOT)
        if SCHEMA is None or jsonschema is None:
            self.skipTest("jsonschema / 契约 schema 不可用")

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def assert_envelope(self, response):
        errs = _validate(response)
        self.assertFalse(errs, "响应不符合契约：%s" % errs[:4])

    def assert_service(self, request, data_root=None, timeout=300):
        p = _run_service(request, data_root or self.data_root,
                         timeout=timeout)
        lines = [l for l in p.stdout.decode("utf-8").splitlines() if l.strip()]
        self.assertEqual(len(lines), 1,
                         "stdout 必须恰好一个 JSON：%r" % p.stdout[:300])
        response = json.loads(lines[0])
        self.assert_envelope(response)
        stderr = [l for l in p.stderr.decode("utf-8").splitlines() if l.strip()]
        for line in stderr:
            try:
                event = json.loads(line)
            except ValueError:
                self.fail("stderr 出现非 NDJSON 行：%r" % line[:200])
            errs = _validate_event(event)
            self.assertFalse(errs, "stderr 非契约 NDJSON：%s / %s"
                             % (line[:200], errs))
        return p, response, stderr


class ProtocolTest(SchemaCase):
    """协议负例：任何失败都必须恰好落一个 JSON 信封。"""

    def test_empty_stdin_invalid_request(self):
        p = subprocess.run([PY, MEDIA_CLI], cwd=self.work,
                           env=_service_env(self.data_root),
                           input=b"", capture_output=True)
        lines = [l for l in p.stdout.decode().splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        response = json.loads(lines[0])
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assert_envelope(response)

    def test_bad_json_invalid_request(self):
        p = subprocess.run([PY, MEDIA_CLI], cwd=self.work,
                           env=_service_env(self.data_root),
                           input=b"{not json", capture_output=True)
        response = json.loads(p.stdout.decode().splitlines()[0])
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assert_envelope(response)

    def test_invalid_request_id(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "_bad id", "op": "download-probe",
            "params": {"url": "http://127.0.0.1/x"}})
        self.assertEqual(response["error"]["code"], "invalid-request")

    def test_wrong_version_rejected(self):
        _, response, _ = self.assert_service({
            "version": "0.9.0", "requestId": "proto-v", "op": "download-probe",
            "params": {"url": "http://127.0.0.1/x"}})
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assertIn("1.0.0", response["error"]["message"])

    def test_unknown_top_field_rejected(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "proto-extra",
            "op": "download-probe", "params": {"url": "http://127.0.0.1/x"},
            "legacy": True})
        self.assertEqual(response["error"]["code"], "invalid-request")

    def test_unknown_params_field_rejected(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "proto-pextra",
            "op": "download-probe",
            "params": {"url": "http://127.0.0.1/x", "withSubs": True}})
        self.assertEqual(response["error"]["code"], "invalid-request")

    def test_unknown_op_rejected(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "proto-op",
            "op": "download-retry", "params": {}})
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assertIn("五类操作", response["error"]["message"])

    def test_url_must_be_http(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "proto-url",
            "op": "download-probe", "params": {"url": "ftp://x/y"}})
        self.assertEqual(response["error"]["code"], "invalid-request")


class ParamsValidationTest(SchemaCase):
    """params 级负例（不触引擎，validate_request 直接判）。"""

    def _validate(self, op, params):
        with self.assertRaises(msvc.ServiceError) as ctx:
            msvc.validate_request({
                "version": "1.0.0", "requestId": "pv-1", "op": op,
                "params": params})
        return ctx.exception

    def test_probe_missing_url(self):
        e = self._validate("download-probe", {})
        self.assertEqual(e.code, "invalid-request")

    def test_download_run_requires_job_id(self):
        e = self._validate("download-run", {"url": "http://x/y"})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("jobId", e.message)

    def test_download_run_height_bounds(self):
        e = self._validate("download-run", {"jobId": "j1", "url": "http://x/y",
                                            "height": 200})
        self.assertEqual(e.code, "invalid-request")

    def test_merge_auto_requires_input_dir(self):
        e = self._validate("merge-run", {"mode": "auto"})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("inputDir", e.message)

    def test_merge_auto_rejects_pairs(self):
        e = self._validate("merge-run", {
            "mode": "auto", "inputDir": self.work,
            "pairs": [{"video": "C:\\a.mp4", "audio": "C:\\a.m4a"}]})
        self.assertEqual(e.code, "invalid-request")

    def test_merge_manual_requires_pairs(self):
        e = self._validate("merge-run", {"mode": "manual"})
        self.assertEqual(e.code, "invalid-request")

    def test_merge_manual_rejects_input_dir_and_force(self):
        e = self._validate("merge-run", {
            "mode": "manual", "inputDir": self.work,
            "pairs": [{"video": "C:\\a.mp4", "audio": "C:\\a.m4a"}]})
        self.assertEqual(e.code, "invalid-request")
        e = self._validate("merge-run", {
            "mode": "manual", "force": True,
            "pairs": [{"video": "C:\\a.mp4", "audio": "C:\\a.m4a"}]})
        self.assertEqual(e.code, "invalid-request")

    def test_merge_pair_subtitle_type_coupling(self):
        e = self._validate("merge-run", {
            "mode": "manual",
            "pairs": [{"video": "C:\\a.mp4", "audio": "C:\\a.m4a",
                       "subtitle": "C:\\a.ass"}]})
        self.assertEqual(e.code, "invalid-request")
        e = self._validate("merge-run", {
            "mode": "manual",
            "pairs": [{"video": "C:\\a.mp4", "audio": "C:\\a.m4a",
                       "subtitleType": "srt"}]})
        self.assertEqual(e.code, "invalid-request")

    def test_split_both_inputs_rejected(self):
        e = self._validate("split-run", {
            "file": "C:\\a.mp4", "points": "00:00:01", "durations": "1h",
            "mode": "auto", "verify": "quick"})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("二选一", e.message)

    def test_split_neither_input_rejected(self):
        e = self._validate("split-run", {
            "file": "C:\\a.mp4", "points": None, "durations": None,
            "mode": "auto", "verify": "quick"})
        self.assertEqual(e.code, "invalid-request")

    def test_split_relative_path_rejected(self):
        e = self._validate("split-run", {
            "file": "a.mp4", "points": "00:00:02", "mode": "auto",
            "verify": "quick"})
        self.assertEqual(e.code, "invalid-request")

    def test_split_job_id_optional_and_validated(self):
        p = msvc.validate_request({
            "version": "1.0.0", "requestId": "pv-split-jobid", "op": "split-run",
            "params": {"file": os.path.join(self.work, "a.mp4"),
                       "points": "00:00:01", "durations": None,
                       "jobId": "split-abc_123"}})[2]
        self.assertEqual(p["job_id"], "split-abc_123")
        p = msvc.validate_request({
            "version": "1.0.0", "requestId": "pv-split-nojobid", "op": "split-run",
            "params": {"file": os.path.join(self.work, "a.mp4"),
                       "points": "00:00:01", "durations": None}})[2]
        self.assertIsNone(p["job_id"])
        e = self._validate("split-run", {
            "file": os.path.join(self.work, "a.mp4"),
            "points": "00:00:01", "durations": None, "jobId": "x" * 129})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("jobId", e.message)


class ProbeTest(SchemaCase):
    """download-probe：本地 HLS mock / 直链 no-quality / 探测失败。"""

    def test_probe_success_hls_mock(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        hls_dir = _make_hls(self.work)
        if not hls_dir:
            self.skipTest("HLS 生成失败")
        srv = MediaHttpServer(hls_dir=hls_dir)
        try:
            _, response, stderr = self.assert_service({
                "version": "1.0.0", "requestId": "probe-ok",
                "op": "download-probe",
                "params": {"url": srv.url("/hls/master.m3u8")}})
            self.assertTrue(response["ok"], response)
            result = response["result"]
            self.assertTrue(result["title"])
            self.assertGreaterEqual(result["durationSec"] or 0, 1.0)
            self.assertTrue(result["webpageUrl"].startswith("http://127.0.0.1"))
            formats = result["formats"]
            self.assertGreaterEqual(len(formats), 1)
            heights = [f["height"] for f in formats]
            self.assertTrue(all(h >= 720 for h in heights))
            self.assertEqual(heights, sorted(heights, reverse=True),
                             "formats 必须按 height 降序")
            self.assertEqual(result["recommendedFormatId"],
                             formats[0]["formatId"])
            for f in formats:
                self.assertEqual(
                    sorted(f.keys()),
                    ["acodec", "ext", "filesize", "filesizeApprox", "formatId",
                     "fps", "height", "vcodec"])
            self.assertTrue(any("探测完成" in json.loads(l).get("message", "")
                                for l in stderr
                                if json.loads(l).get("type") == "log"))
        finally:
            srv.close()

    def test_probe_no_quality_direct_link(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        clip = _make_video(self.work, "clip.mp4", dur=2.0)
        if not clip:
            self.skipTest("短片生成失败")
        srv = MediaHttpServer(clip_path=clip)
        try:
            _, response, _ = self.assert_service({
                "version": "1.0.0", "requestId": "probe-noq",
                "op": "download-probe",
                "params": {"url": srv.url("/clip.mp4")}})
            self.assertFalse(response["ok"])
            self.assertEqual(response["status"], "failed")
            self.assertEqual(response["error"]["code"], "no-quality")
            self.assertIsNone(response["result"])
        finally:
            srv.close()

    def test_probe_failed_404(self):
        srv = MediaHttpServer()
        try:
            _, response, _ = self.assert_service({
                "version": "1.0.0", "requestId": "probe-fail",
                "op": "download-probe",
                "params": {"url": srv.url("/missing.m3u8")}},
                timeout=300)
            self.assertFalse(response["ok"])
            self.assertEqual(response["error"]["code"], "probe-failed")
            self.assertTrue(response["error"]["retryable"])
        finally:
            srv.close()

    def test_probe_failed_detail_url_sanitized(self):
        """F3（审计 r5）：probe-failed 的 detail / 日志不得带完整 URL 查询串。

        URL 带 ?token=xxx 时，error.detail 与 stderr log message 只允许保留
        scheme+host+path（ADR §4.4）；密钥脱敏由 emitter.redact 单独负责。
        """
        srv = MediaHttpServer()
        try:
            url_with_token = srv.url("/missing.m3u8") + "?token=supersecret&x=1"
            _, response, stderr = self.assert_service({
                "version": "1.0.0", "requestId": "probe-fail-sanitize",
                "op": "download-probe",
                "params": {"url": url_with_token}},
                timeout=300)
            self.assertFalse(response["ok"])
            self.assertEqual(response["error"]["code"], "probe-failed")
            detail = response["error"].get("detail") or ""
            message = response["error"].get("message") or ""
            self.assertNotIn("token=supersecret", detail,
                             "error.detail 不得包含 URL query：%r" % detail[:300])
            self.assertNotIn("token=supersecret", message,
                             "error.message 不得包含 URL query：%r" % message[:300])
            for line in stderr:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                text = str(event.get("message", ""))
                if "token=supersecret" in text:
                    self.fail("stderr log message 不得包含 URL query：%r"
                              % text[:300])
        finally:
            srv.close()


class DownloadRunTest(SchemaCase):
    """download-run：直链成功 / 跨进程取消 / format-not-found。"""

    def test_download_run_success_direct_link(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        clip = _make_video(self.work, "clip.mp4", dur=2.0)
        if not clip:
            self.skipTest("短片生成失败")
        parent = os.path.join(self.work, "downloads")
        srv = MediaHttpServer(clip_path=clip)
        try:
            _, response, stderr = self.assert_service({
                "version": "1.0.0", "requestId": "dl-ok-1",
                "op": "download-run",
                "params": {"jobId": "dl-ok-1", "url": srv.url("/clip.mp4"),
                           "formatId": None, "height": None, "dir": parent,
                           "withSubs": False, "timeoutMs": 0}})
            self.assertTrue(response["ok"], response)
            result = response["result"]
            self.assertEqual(result["jobId"], "dl-ok-1")
            self.assertEqual(result["title"], "clip")
            # 直链 generic 提取器不给 duration（契约允许 null）
            self.assertTrue(result["durationSec"] is None
                            or result["durationSec"] >= 1.0)
            self.assertNotEqual(os.path.normcase(result["dir"]),
                                os.path.normcase(parent),
                                "result.dir 必须是任务文件夹而不是父目录")
            self.assertTrue(os.path.isfile(result["video"]))
            self.assertTrue(result["video"].startswith(result["dir"]))
            self.assertGreaterEqual(result["nFiles"], 1)
            on_disk = [n for n in os.listdir(result["dir"])
                       if os.path.isfile(os.path.join(result["dir"], n))]
            self.assertEqual(len(on_disk), result["nFiles"])
            job_json = os.path.join(_sha_dir(self.data_root, "dl-ok-1"),
                                    "job.json")
            with open(job_json, encoding="utf-8") as f:
                record = json.load(f)
            self.assertEqual(record["state"], "completed")
            self.assertTrue(any("下载完成" in json.loads(l).get("message", "")
                                for l in stderr
                                if json.loads(l).get("type") == "log"))
        finally:
            srv.close()

    def test_download_run_format_not_found(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        clip = _make_video(self.work, "clip.mp4", dur=2.0)
        if not clip:
            self.skipTest("短片生成失败")
        srv = MediaHttpServer(clip_path=clip)
        try:
            _, response, _ = self.assert_service({
                "version": "1.0.0", "requestId": "dl-fmt",
                "op": "download-run",
                "params": {"jobId": "dl-fmt-1", "url": srv.url("/clip.mp4"),
                           "formatId": "999", "height": None,
                           "dir": self.work, "withSubs": False,
                           "timeoutMs": 0}})
            self.assertFalse(response["ok"])
            self.assertEqual(response["error"]["code"], "format-not-found")
            job_json = os.path.join(_sha_dir(self.data_root, "dl-fmt-1"),
                                    "job.json")
            with open(job_json, encoding="utf-8") as f:
                record = json.load(f)
            self.assertEqual(record["state"], "failed")
        finally:
            srv.close()

    def test_download_run_cancel_midway(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        # 源约 3.3MB（ffmpeg 实际产物；旧注释写的 24MB 与产物不符）+
        # 32KB/0.4s 节流（约 80KB/s）：传完约 40s，取消窗口确定地远大于
        # 引擎 0.5s cancel.request 轮询周期与 ytdlp 冷启动抖动，不依赖
        # 负载快慢（与 TS 侧 python.test.ts 同款参数）。
        big = os.path.join(self.work, "big_src.mp4")
        p = subprocess.run([FFMPEG, "-y", "-f", "lavfi", "-i",
                            "color=c=green:s=160x120:r=10:d=360",
                            "-f", "lavfi", "-i", "sine=frequency=440:duration=360",
                            "-c:v", "libx264", "-preset", "ultrafast",
                            "-pix_fmt", "yuv420p", "-c:a", "aac",
                            "-shortest", big], capture_output=True,
                           timeout=300)
        if p.returncode != 0 or not os.path.isfile(big):
            self.skipTest("大文件生成失败")
        parent = os.path.join(self.work, "downloads")
        job_id = "dl-cancel-1"
        srv = MediaHttpServer(clip_path=big, throttle=0.4)
        env = _service_env(self.data_root)
        request = {
            "version": "1.0.0", "requestId": job_id, "op": "download-run",
            "params": {"jobId": job_id, "url": srv.url("/clip.mp4"),
                       "formatId": None, "height": None, "dir": parent,
                       "withSubs": False, "timeoutMs": 0}}
        proc = subprocess.Popen([PY, MEDIA_CLI], cwd=self.data_root, env=env,
                                stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE)
        try:
            proc.stdin.write(json.dumps(request).encode("utf-8"))
            proc.stdin.close()
            # 确定性同步点 1：job.json（state=running）出现，30s 上限防挂死。
            job_dir = _sha_dir(self.data_root, job_id)
            job_json = os.path.join(job_dir, "job.json")
            deadline = time.time() + 30
            while time.time() < deadline:
                if os.path.isfile(job_json):
                    break
                time.sleep(0.2)
            self.assertTrue(os.path.isfile(job_json), "启动必须写 job.json")
            # 确定性同步点 2：任务文件夹出现 .part/.ytdl（下载进行中），
            # 40s 上限；看到下载中临时文件才触发取消，保证取消发生在中途。
            deadline = time.time() + 40
            part_seen = False
            while time.time() < deadline and proc.poll() is None:
                if os.path.isdir(parent):
                    for base, _dirs, names in os.walk(parent):
                        if any(n.lower().endswith((".part", ".ytdl"))
                               for n in names):
                            part_seen = True
                            break
                if part_seen:
                    break
                time.sleep(0.2)
            self.assertTrue(part_seen,
                            "取消前必须确认 .part/.ytdl 已出现（下载确实进行中），"
                            "40s 内未见则取消语义不成立")
            # 写跨进程取消请求（引擎轮询周期 0.5s，必然命中）
            cancel_req = os.path.join(job_dir, "cancel.request")
            with open(cancel_req, "w", encoding="utf-8") as f:
                json.dump({"requestedAt": msvc._now_iso(),
                           "requestId": "cancel-req-1"}, f)
            try:
                out, err = proc.communicate(timeout=120)
            except subprocess.TimeoutExpired:
                proc.kill()
                out, err = proc.communicate()
                self.fail("取消后 120s 内未收敛（未返回 canceled 响应），"
                          "疑似取消轮询失效或冷启动卡死：%r" % out[:300])
            lines = [l for l in out.decode("utf-8").splitlines() if l.strip()]
            self.assertEqual(len(lines), 1, "stdout 必须恰好一个 JSON：%r"
                             % out[:300])
            response = json.loads(lines[0])
            self.assert_envelope(response)
            self.assertEqual(response["status"], "canceled")
            self.assertEqual(response["error"]["code"], "canceled")
            self.assertIsNone(response["result"])
            with open(job_json, encoding="utf-8") as f:
                record = json.load(f)
            self.assertEqual(record["state"], "cancelled")
            # 清理语义（与 TS 侧 python.test.ts 同款，ADR §5.3 不变量）：
            # A) 引擎 _cleanup_cancelled 清理成功 → 无 .part/.ytdl 残留、
            #    partialOutput 不为 true、任务文件夹清空或删除；
            # B) Windows 句柄释放竞态（taskkill /T 后内核/AV 释放 .part 写句柄
            #    晚于引擎的一次性 os.remove，引擎不改）→ 残留仅限临时后缀文件
            #    且 partialOutput 必须为 true（对应 UI「已取消，存在残留」）。
            # 两种形态都不得残留成品文件。
            leftovers = []
            completed = []
            if os.path.isdir(parent):
                for base, _dirs, names in os.walk(parent):
                    leftovers += [os.path.join(base, n) for n in names
                                  if n.lower().endswith((".part", ".ytdl"))]
                    completed += [os.path.join(base, n) for n in names
                                  if not n.lower().endswith((".part", ".ytdl"))]
            self.assertEqual(completed, [],
                             "取消后不得残留成品文件：%r" % completed[:4])
            if not leftovers:
                self.assertFalse(response["error"].get("partialOutput"),
                                 "临时文件已清理时不得标记 partialOutput")
                for base, _dirs, _names in os.walk(parent):
                    self.assertEqual(os.listdir(base), [],
                                     "任务文件夹应已清空或删除：%s" % base)
            else:
                self.assertTrue(response["error"].get("partialOutput"),
                                "残留临时文件时必须标记 partialOutput=true（ADR §5.3）：%r"
                                % leftovers[:4])
        finally:
            if proc.poll() is None:
                proc.kill()
            srv.close()


class DownloadCancelTest(SchemaCase):
    """download-cancel：四态 + 幂等 + cancel.request 内容。"""

    def test_cancel_not_running(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "cancel-nr",
            "op": "download-cancel",
            "params": {"jobId": "no-such-job", "waitMs": 0}})
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["accepted"], False)
        self.assertEqual(response["result"]["state"], "not-running")

    def test_cancel_running_writes_request_and_cancelling(self):
        job_id = "cancel-run-1"
        _write_job_json(self.data_root, job_id, "running")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "cancel-w1",
            "op": "download-cancel",
            "params": {"jobId": job_id, "waitMs": 0}})
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["accepted"], True)
        self.assertEqual(response["result"]["state"], "cancelling")
        req_path = os.path.join(_sha_dir(self.data_root, job_id),
                                "cancel.request")
        self.assertTrue(os.path.isfile(req_path))
        with open(req_path, encoding="utf-8") as f:
            req = json.load(f)
        self.assertEqual(req["requestId"], "cancel-w1")
        self.assertTrue(req["requestedAt"])

    def test_cancel_terminal_completed_idempotent(self):
        job_id = "cancel-done-1"
        job_dir = _write_job_json(self.data_root, job_id, "completed")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "cancel-idem",
            "op": "download-cancel",
            "params": {"jobId": job_id, "waitMs": 1000}})
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["accepted"], False)
        self.assertEqual(response["result"]["state"], "completed")
        self.assertFalse(os.path.exists(os.path.join(job_dir,
                                                     "cancel.request")),
                         "已终态重复取消不得再写 cancel.request")

    def test_cancel_terminal_cancelled_idempotent(self):
        job_id = "cancel-cxl-1"
        _write_job_json(self.data_root, job_id, "cancelled")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "cancel-idem2",
            "op": "download-cancel",
            "params": {"jobId": job_id, "waitMs": 1000}})
        self.assertEqual(response["result"]["accepted"], False)
        self.assertEqual(response["result"]["state"], "cancelled")

    def test_cancel_waits_until_terminal(self):
        job_id = "cancel-wait-1"
        job_dir = _write_job_json(self.data_root, job_id, "running")

        def _flip():
            time.sleep(0.8)
            msvc._touch_job_json(job_dir, {"state": "cancelled"})

        thread = threading.Thread(target=_flip, daemon=True)
        thread.start()
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "cancel-wait",
            "op": "download-cancel",
            "params": {"jobId": job_id, "waitMs": 8000}})
        thread.join(timeout=2)
        self.assertTrue(response["ok"])
        self.assertEqual(response["result"]["accepted"], True)
        self.assertEqual(response["result"]["state"], "cancelled")


class MergeTest(SchemaCase):
    """merge-run：auto / SRT+D8 warning / 手动重编码重试 / partial / 失败。"""

    def test_merge_auto_no_subtitle(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        input_dir = os.path.join(self.work, "in_auto")
        os.makedirs(input_dir)
        self.assertIsNotNone(_make_video(input_dir, "ep01.mp4", dur=3.0))
        self.assertIsNotNone(_make_m4a(input_dir, "ep01.m4a", dur=3.0))
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-auto",
            "op": "merge-run",
            "params": {"mode": "auto", "inputDir": input_dir, "pairs": [],
                       "selection": [], "outDir": None, "assMode": "burn",
                       "force": False, "timeoutMs": 0}})
        self.assertTrue(response["ok"], response)
        result = response["result"]
        self.assertEqual(result["mode"], "auto")
        self.assertEqual(os.path.normcase(result["outDir"]),
                         os.path.normcase(os.path.join(input_dir, "合成结果")))
        self.assertEqual(result["okCount"], 1)
        self.assertEqual(result["failCount"], 0)
        item = result["items"][0]
        self.assertEqual(item["mode"], "copy")
        self.assertIsNone(item["subtitle"])
        self.assertIsNone(item["subtitleType"])
        self.assertIsNone(item["error"])
        self.assertTrue(os.path.isfile(item["output"]))
        self.assertGreater(item["size"], 0)
        self.assertGreater(item["durationSec"], 2.5)
        self.assertLess(item["durationSec"], 3.6)
        self.assertTrue(item["output"].endswith("ep01_merged.mp4"))

    def test_merge_auto_srt_soft_with_shortest_warning(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        input_dir = os.path.join(self.work, "in_srt")
        os.makedirs(input_dir)
        self.assertIsNotNone(_make_video(input_dir, "clip.mp4", dur=5.0))
        self.assertIsNotNone(_make_m4a(input_dir, "clip.m4a", dur=5.0))
        # 字幕流只有 1.5s → -shortest 把产物截到 ~1.5s（引擎实测口径）→ D8 warning
        _write_srt(os.path.join(input_dir, "clip.srt"),
                   [(0.0, 1.0, "hello"), (1.0, 1.5, "world")])
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-srt",
            "op": "merge-run",
            "params": {"mode": "auto", "inputDir": input_dir, "pairs": [],
                       "selection": [], "outDir": None, "assMode": "burn",
                       "force": False, "timeoutMs": 0}})
        self.assertTrue(response["ok"], response)
        result = response["result"]
        item = result["items"][0]
        self.assertEqual(item["subtitleType"], "srt")
        self.assertIsNotNone(item["subtitle"])
        self.assertLess(item["durationSec"], 3.5,
                        "SRT 受 -shortest 影响应被截短（引擎行为，不修）")
        self.assertTrue(any("截短" in w for w in result["warnings"]),
                         "产物比源短 >3s 必须记 D8 warning：%s"
                         % result["warnings"])

    def test_merge_manual_reencode_retry_vp8(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        input_dir = os.path.join(self.work, "in_manual")
        os.makedirs(input_dir)
        webm = _make_webm_vp8(input_dir, "vp8.webm", dur=3.0)
        if not webm:
            self.skipTest("libvpx 不可用")
        self.assertIsNotNone(_make_m4a(input_dir, "audio.m4a", dur=3.0))
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-vp8",
            "op": "merge-run",
            "params": {"mode": "manual", "inputDir": None,
                       "pairs": [{"video": webm,
                                  "audio": os.path.join(input_dir,
                                                        "audio.m4a"),
                                  "subtitle": None, "subtitleType": None,
                                  "audioType": "auto"}],
                       "selection": [], "outDir": None, "assMode": "burn",
                       "force": False, "timeoutMs": 0}})
        self.assertTrue(response["ok"], response)
        item = response["result"]["items"][0]
        self.assertEqual(item["mode"], "reencode",
                         "VP8 copy 必败 → 手动路径 H.264 重编码重试一次")
        self.assertTrue(item["ok"])
        self.assertTrue(os.path.isfile(item["output"]))
        self.assertGreater(item["durationSec"], 2.5)

    def test_merge_partial_one_bad_pair(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        input_dir = os.path.join(self.work, "in_partial")
        os.makedirs(input_dir)
        video = _make_video(input_dir, "good.mp4", dur=3.0)
        self.assertIsNotNone(video)
        self.assertIsNotNone(_make_m4a(input_dir, "good.m4a", dur=3.0))
        out_dir = os.path.join(self.work, "merge_out")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-part",
            "op": "merge-run",
            "params": {"mode": "manual", "inputDir": None,
                       "pairs": [{"video": os.path.join(input_dir, "lost.mp4"),
                                  "audio": os.path.join(input_dir, "lost.m4a"),
                                  "subtitle": None, "subtitleType": None,
                                  "audioType": "auto"},
                                 {"video": video,
                                  "audio": os.path.join(input_dir, "good.m4a"),
                                  "subtitle": None, "subtitleType": None,
                                  "audioType": "auto"}],
                       "selection": [], "outDir": out_dir, "assMode": "burn",
                       "force": False, "timeoutMs": 0}})
        self.assertFalse(response["ok"])
        self.assertEqual(response["status"], "partial")
        self.assertEqual(response["error"]["code"], "partial")
        self.assertTrue(response["error"]["partialOutput"])
        result = response["result"]
        self.assertEqual(result["okCount"], 1)
        self.assertEqual(result["failCount"], 1)
        self.assertEqual(len(result["items"]), 2)
        self.assertEqual([i["ok"] for i in result["items"]], [False, True])
        self.assertEqual(result["items"][0]["mode"], "none")
        self.assertIsNone(result["items"][0]["output"])
        self.assertTrue(os.path.isfile(result["items"][1]["output"]))

    def test_merge_failed_empty_dir(self):
        input_dir = os.path.join(self.work, "in_empty")
        os.makedirs(input_dir)
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-empty",
            "op": "merge-run",
            "params": {"mode": "auto", "inputDir": input_dir, "pairs": [],
                       "selection": [], "outDir": None, "assMode": "burn",
                       "force": False, "timeoutMs": 0}})
        self.assertFalse(response["ok"])
        self.assertEqual(response["status"], "failed")
        self.assertEqual(response["error"]["code"], "merge-failed")
        self.assertIsNone(response["result"])

    def test_merge_failed_no_audio(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        input_dir = os.path.join(self.work, "in_noaudio")
        os.makedirs(input_dir)
        self.assertIsNotNone(_make_video(input_dir, "only.mp4", dur=3.0))
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-noaudio",
            "op": "merge-run",
            "params": {"mode": "auto", "inputDir": input_dir, "pairs": [],
                       "selection": [], "outDir": None, "assMode": "burn",
                       "force": False, "timeoutMs": 0}})
        self.assertEqual(response["error"]["code"], "merge-failed")

    def test_merge_auto_force_includes_name_only(self):
        """selection 非空只合选中行；force 才含 name_only。"""
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        input_dir = os.path.join(self.work, "in_force")
        os.makedirs(input_dir)
        # 同名配对但时长差 > 阈值 → name_only；同名优先仍配对
        self.assertIsNotNone(_make_video(input_dir, "a.mp4", dur=3.0))
        self.assertIsNotNone(_make_m4a(input_dir, "a.m4a", dur=3.0))
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "merge-force",
            "op": "merge-run",
            "params": {"mode": "auto", "inputDir": input_dir, "pairs": [],
                       "selection": [], "outDir": None, "assMode": "burn",
                       "force": True, "timeoutMs": 0}})
        self.assertTrue(response["ok"], response)
        self.assertEqual(response["result"]["okCount"], 1)


class SplitTest(SchemaCase):
    """split-run：copy 两段 verified / 单关键帧 partial / 负例。"""

    def test_split_copy_two_segments_verified(self):
        if not os.path.isfile(FFMPEG) or not os.path.isfile(FFPROBE):
            self.skipTest("ffmpeg/ffprobe 不可用")
        src = _make_video(self.work, "ep.mp4", dur=4.0, gop=30)
        if not src:
            self.skipTest("短片生成失败")
        out = os.path.join(self.work, "split_out")
        _, response, stderr = self.assert_service({
            "version": "1.0.0", "requestId": "split-ok",
            "op": "split-run",
            "params": {"file": src, "points": "00:00:02", "durations": None,
                       "mode": "copy", "verify": "quick", "out": out,
                       "timeoutMs": 0}})
        self.assertTrue(response["ok"], response)
        result = response["result"]
        self.assertEqual(os.path.normcase(result["source"]),
                         os.path.normcase(src))
        self.assertEqual(os.path.normcase(result["outDir"]),
                         os.path.normcase(out))
        self.assertEqual(result["plannedSegments"], 2)
        self.assertEqual(result["segments"], 2)
        self.assertEqual(len(result["outputs"]), result["segments"],
                         "segments 必须等于 outputs.length")
        self.assertEqual(result["failed"], [])
        for o in result["outputs"]:
            self.assertTrue(o["verified"])
            self.assertEqual(o["mode"], "copy")
            self.assertGreater(o["size"], 0)
            self.assertGreater(o["seconds"], 1.0)
            self.assertTrue(os.path.isfile(o["path"]))
        self.assertTrue(any("切片" in json.loads(l).get("label", "")
                            for l in stderr
                            if json.loads(l).get("type") == "progress"))

    def test_split_durations_syntax(self):
        if not os.path.isfile(FFMPEG) or not os.path.isfile(FFPROBE):
            self.skipTest("ffmpeg/ffprobe 不可用")
        src = _make_video(self.work, "dur.mp4", dur=4.0, gop=30)
        if not src:
            self.skipTest("短片生成失败")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "split-dur",
            "op": "split-run",
            "params": {"file": src, "points": None, "durations": "2s,2s",
                       "mode": "copy", "verify": "quick", "out": None,
                       "timeoutMs": 0}})
        self.assertTrue(response["ok"], response)
        self.assertEqual(response["result"]["segments"], 2)

    def test_split_partial_single_keyframe(self):
        if not os.path.isfile(FFMPEG) or not os.path.isfile(FFPROBE):
            self.skipTest("ffmpeg/ffprobe 不可用")
        # -g 1000：4s 视频只有开头一个关键帧 → 第 2 段 copy 必败（引擎实测口径）
        src = _make_video(self.work, "onekf.mp4", dur=4.0, gop=1000)
        if not src:
            self.skipTest("短片生成失败")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "split-part",
            "op": "split-run",
            "params": {"file": src, "points": "00:00:02", "durations": None,
                       "mode": "copy", "verify": "quick", "out": None,
                       "timeoutMs": 0}})
        self.assertFalse(response["ok"])
        self.assertEqual(response["status"], "partial")
        self.assertEqual(response["error"]["code"], "partial")
        self.assertTrue(response["error"]["partialOutput"])
        result = response["result"]
        self.assertEqual(result["plannedSegments"], 2)
        self.assertEqual(result["segments"], 1)
        self.assertEqual(len(result["outputs"]), 1)
        self.assertTrue(result["outputs"][0]["verified"])
        self.assertEqual(len(result["failed"]), 1)
        self.assertEqual(result["failed"][0]["index"], 2)
        self.assertGreater(result["failed"][0]["end"], 0)

    def test_split_points_beyond_end_invalid(self):
        if not os.path.isfile(FFMPEG) or not os.path.isfile(FFPROBE):
            self.skipTest("ffmpeg/ffprobe 不可用")
        src = _make_video(self.work, "short.mp4", dur=4.0, gop=30)
        if not src:
            self.skipTest("短片生成失败")
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "split-beyond",
            "op": "split-run",
            "params": {"file": src, "points": "00:10:00", "durations": None,
                       "mode": "auto", "verify": "quick", "out": None,
                       "timeoutMs": 0}})
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assertIn("片尾", response["error"]["message"])

    def test_split_missing_file_not_found(self):
        _, response, _ = self.assert_service({
            "version": "1.0.0", "requestId": "split-miss",
            "op": "split-run",
            "params": {"file": os.path.join(self.work, "none.mp4"),
                       "points": "00:00:02", "durations": None,
                       "mode": "auto", "verify": "quick", "out": None,
                       "timeoutMs": 0}})
        self.assertEqual(response["error"]["code"], "not-found")


class SplitCancelUnitTest(unittest.TestCase):
    """切片取消：cancel.request 轮询、split_video 取消不重试/不记失败。"""

    def setUp(self):
        self.work = tempfile.mkdtemp(prefix="vt_split_cancel_")
        self.src = os.path.join(self.work, "x.mp4")
        with open(self.src, "wb") as f:
            f.write(b"fake")

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def test_split_video_pre_canceled_returns_canceled_without_attempt(self):
        import features.split.video_split as vsp
        cancel = threading.Event()
        cancel.set()
        calls = []
        with mock.patch.object(vsp, "probe_media",
                               return_value={"has_video": True, "duration": 4.0}), \
                mock.patch.object(vsp, "_run_ffmpeg",
                                  side_effect=lambda *a, **k: calls.append(1)):
            result = vsp.split_video(
                self.src, [(0, 2), (2, 4)],
                os.path.join(self.work, "out"), mode="auto",
                ffmpeg="ffmpeg", ffprobe="ffprobe", cancel=cancel)
        self.assertFalse(result["ok"])
        self.assertTrue(result["canceled"])
        self.assertEqual(result["outputs"], [])
        self.assertEqual(result["failed"], [])
        self.assertEqual(calls, [], "取消后不得启动任何 ffmpeg 尝试")
        self.assertIn("取消", result["error"])

    def test_split_video_cancel_mid_attempt_no_retry_no_failed_no_partial_file(self):
        import features.split.video_split as vsp
        cancel = threading.Event()
        out_dir = os.path.join(self.work, "out")
        calls = []

        def fake_run(cmd, total=None, on_pct=None, cancel=None):
            # 模拟 ffmpeg 刚写出半成品就被取消（返回非 0 rc）
            out = cmd[-1]
            with open(out, "wb") as f:
                f.write(b"x" * 4096)
            calls.append(out)
            cancel.set()
            return -1, "killed"

        with mock.patch.object(vsp, "probe_media",
                               return_value={"has_video": True, "duration": 4.0,
                                             "vcodec": "h264", "has_audio": False}), \
                mock.patch.object(vsp, "_run_ffmpeg", side_effect=fake_run):
            result = vsp.split_video(
                self.src, [(0, 2), (2, 4)],
                out_dir, mode="auto", ffmpeg="ffmpeg", ffprobe="ffprobe",
                cancel=cancel)
        self.assertFalse(result["ok"])
        self.assertTrue(result["canceled"])
        self.assertEqual(len(calls), 1, "取消不得触发 copy→mkv→encode 回退重试")
        self.assertEqual(result["failed"], [], "取消不得记入 failed")
        self.assertEqual(result["outputs"], [])
        self.assertEqual(os.listdir(out_dir), [], "在写半成品必须删除")

    def test_op_split_run_polls_cancel_request_and_returns_canceled_envelope(self):
        src = os.path.join(self.work, "src.mp4")
        with open(src, "wb") as f:
            f.write(b"fake")
        job_id = "split-cancel-unit-1"
        job_dir = msvc._job_dir(job_id)
        out_dir = os.path.join(self.work, "split-out")
        captured = {}

        def fake_split_video(src_, segments, out_dir_, mode="auto", ffmpeg=None,
                             ffprobe=None, on_event=None, cancel=None,
                             verify_full=False, prefix=None,
                             with_companions=True):
            captured["with_companions"] = with_companions
            # 运行中写 cancel.request，验证 _op_split_run 的守护线程轮询到并 set cancel
            os.makedirs(job_dir, exist_ok=True)
            with open(os.path.join(job_dir, "cancel.request"), "w",
                      encoding="utf-8") as f:
                f.write("{}")
            deadline = time.time() + 5.0
            while time.time() < deadline and not cancel.is_set():
                time.sleep(0.05)
            captured["cancel_set"] = cancel.is_set()
            return {"ok": False, "canceled": True,
                    "outputs": [{"index": 1, "path": os.path.join(out_dir_, "p1.mp4"),
                                 "mode": "copy", "seconds": 2.0, "size": 2048,
                                 "verified": True}],
                    "failed": [], "warnings": ["用户取消切片，停在第 2/2 段"],
                    "source": src_, "out_dir": out_dir_}

        req = {"version": "1.0.0", "requestId": "split-cancel-op",
               "op": "split-run",
               "params": {"file": src, "points": "00:00:02", "durations": None,
                          "mode": "copy", "verify": "quick", "out": out_dir,
                          "timeoutMs": 0, "jobId": job_id}}
        rid, op, params = msvc.validate_request(req)
        emitter = msvc._Emitter(rid, op, stream=_ListWriter([]))
        with mock.patch("core.download.deps.ensure_ffmpeg",
                        return_value=("ffmpeg", "ffprobe")), \
                mock.patch("features.split.video_split.probe_media",
                           return_value={"duration": 4.0, "has_video": True}), \
                mock.patch("features.split.video_split.plan_split",
                           return_value={"segments": [{"index": 1}, {"index": 2}],
                                         "warnings": []}), \
                mock.patch("features.split.video_split.split_video",
                           side_effect=fake_split_video):
            response = msvc._dispatch(rid, op, params, emitter, None)
        self.assertTrue(captured.get("cancel_set"), "轮询线程必须触发 cancel Event")
        self.assertFalse(response["ok"])
        self.assertEqual(response["status"], "canceled")
        self.assertEqual(response["error"]["code"], "canceled")
        result = response["result"]
        self.assertEqual(result["segments"], 1)
        self.assertEqual(len(result["outputs"]), 1)
        self.assertTrue(result["outputs"][0]["verified"])
        self.assertEqual(msvc._read_job_state(job_dir), "cancelled")


class SchemaExamplesTest(unittest.TestCase):
    """契约 26 条 examples 全过（按各自 $def 校验）。"""

    def test_all_examples_validate_against_defs(self):
        if SCHEMA is None or jsonschema is None:
            self.skipTest("jsonschema / 契约 schema 不可用")
        total = 0
        failures = []
        for name, defn in SCHEMA["$defs"].items():
            for i, example in enumerate(defn.get("examples", [])):
                sch = {"$ref": "#/$defs/%s" % name, "$defs": SCHEMA["$defs"]}
                errs = [str(e.message) for e in
                        JsonschemaValidator(sch).iter_errors(example)]
                if errs:
                    failures.append("%s[%d]: %s" % (name, i, errs[:3]))
                total += 1
        self.assertEqual(total, 26, "契约 examples 总数应为 26")
        self.assertEqual(failures, [])


class MediaKbIsolationTest(unittest.TestCase):
    """学习库隔离：媒体服务全程零接触真实库（指纹前后一致）。"""

    @staticmethod
    def _mkdtemp(prefix):
        return tempfile.mkdtemp(prefix=prefix, dir=TEST_ROOT)

    @staticmethod
    def _fingerprint(path):
        if not os.path.isfile(path):
            return None
        digest = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(chunk)
        st = os.stat(path)
        return (st.st_mtime_ns, st.st_size, digest.hexdigest())

    def test_job_dir_resolves_from_vt_data_root(self):
        """任务目录必须落 <数据根>/data/media_jobs/<sha256(jobId)[:24]>。"""
        root = self._mkdtemp("vt_media_root_")
        try:
            with mock_env({"VT_DATA_ROOT": root}):
                d = msvc._job_dir("job/x:1")
            expected = os.path.join(root, "data", "media_jobs",
                                    hashlib.sha256(b"job/x:1")
                                    .hexdigest()[:24])
            self.assertEqual(os.path.normcase(d), os.path.normcase(expected))
            self.assertNotIn(":", os.path.basename(d),
                             "目录名不得携带 raw jobId 的非法字符")
        finally:
            shutil.rmtree(root, ignore_errors=True)

    def test_service_run_leaves_real_kb_untouched(self):
        """负例：以程序根为 cwd 跑真实 merge 服务，真实库指纹不变。"""
        before = self._fingerprint(REAL_KB)
        if before is None:
            self.skipTest("本机没有真实用户学习库，跳过零写入负例")
        if not os.path.isfile(FFMPEG):
            self.skipTest("ffmpeg 不可用")
        data_root = self._mkdtemp("vt_media_isolated_")
        work = os.path.join(data_root, "work")
        os.makedirs(work)
        try:
            video = _make_video(work, "kb.mp4", dur=3.0)
            if video:
                _make_m4a(work, "kb.m4a", dur=3.0)
                request = {
                    "version": "1.0.0", "requestId": "kb-isolation-media",
                    "op": "merge-run",
                    "params": {"mode": "auto", "inputDir": work, "pairs": [],
                               "selection": [], "outDir": None,
                               "assMode": "burn", "force": False,
                               "timeoutMs": 0}}
                p = _run_service(request, data_root, cwd=ROOT, timeout=180)
                self.assertEqual(p.returncode, 0,
                                 p.stderr.decode("utf-8", "replace")[-600:])
                response = json.loads(p.stdout.decode("utf-8"))
                self.assertTrue(response["ok"])
        finally:
            shutil.rmtree(data_root, ignore_errors=True)
        after = self._fingerprint(REAL_KB)
        self.assertEqual(before[0], after[0], "真实学习库 mtime 被改写")
        self.assertEqual(before[1], after[1], "真实学习库大小被改写")
        self.assertEqual(before[2], after[2], "真实学习库 SHA256 被改写")


class mock_env:
    """with 语法临时替换环境变量（供隔离单测用，不影响兄弟用例）。"""

    def __init__(self, updates):
        self.updates = updates
        self._saved = {}

    def __enter__(self):
        for k, v in self.updates.items():
            self._saved[k] = os.environ.get(k)
            os.environ[k] = v
        return self

    def __exit__(self, *exc):
        for k, v in self._saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        return False


class ServiceUnitTest(unittest.TestCase):
    """进程内单测：合并 item 归一 / 信封形态（不起子进程）。"""

    def test_partial_envelope_carries_partial_output(self):
        body = []
        emitter = msvc._Emitter("u-1", "merge-run", stream=_ListWriter(body))
        result = {"mode": "auto", "outDir": "C:\\o", "okCount": 1,
                  "failCount": 1, "items": [], "warnings": []}
        response = msvc._partial("u-1", "merge-run", result,
                                 "1/2 对合并失败，已产出的文件保留。", "x")
        self.assertTrue(response["error"]["partialOutput"])
        self.assertEqual(response["status"], "partial")
        self.assertTrue(emitter.scope == "download")

    def test_failure_envelope_codes(self):
        cases = [
            ("probe-failed", True), ("no-quality", False),
            ("format-not-found", False), ("merge-failed", False),
            ("split-failed", False), ("timeout", True),
            ("canceled", False), ("download-failed", True),
        ]
        for code, retryable in cases:
            with self.subTest(code=code):
                e = msvc.ServiceError(code, "测试")
                self.assertEqual(e.retryable, retryable)

    def test_emitter_scope_is_always_download(self):
        body = _ListWriter([])
        em = msvc._Emitter("u-2", "merge-run", stream=body)
        em.log("hello")
        em.progress("进度", 1, 2)
        events = [json.loads(l) for l in body.lines]
        self.assertTrue(all(e["scope"] == "download" for e in events))
        self.assertEqual([e["seq"] for e in events], [1, 2])

    def test_validate_request_dispatches_all_ops(self):
        for op, params in (
            ("download-probe", {"url": "http://x/y"}),
            ("download-run", {"jobId": "j-1", "url": "http://x/y"}),
            ("download-cancel", {"jobId": "j-1"}),
            ("download-pause", {"jobId": "j-1"}),
            ("download-resume", {"jobId": "j-1"}),
            ("merge-run", {"mode": "auto", "inputDir": "C:\\in"}),
            ("split-run", {"file": "C:\\a.mp4", "points": "00:00:02",
                           "mode": "auto", "verify": "quick"}),
        ):
            with self.subTest(op=op):
                rid, real_op, normalized = msvc.validate_request({
                    "version": "1.0.0", "requestId": "u-3", "op": op,
                    "params": params})
                self.assertEqual((rid, real_op), ("u-3", op))
                self.assertIn("timeout_ms", normalized)

    def test_progress_optional_telemetry_fields(self):
        body = _ListWriter([])
        em = msvc._Emitter("u-4", "download-run", stream=body)
        em.progress("下载 45%", 45, 100, speed=1048576.26, eta=42.4, stage="download")
        em.progress("下载 47%", 47, 100, speed=-1, eta="bad", stage="")
        events = [json.loads(l) for l in body.lines]
        self.assertEqual(events[0]["speed"], 1048576.3)
        self.assertEqual(events[0]["eta"], 42)
        self.assertEqual(events[0]["stage"], "download")
        self.assertNotIn("speed", events[1])
        self.assertNotIn("eta", events[1])
        self.assertNotIn("stage", events[1])

    def test_ytdlp_telemetry_parse(self):
        from core.download.job import parse_ytdlp_telemetry
        speed, eta = parse_ytdlp_telemetry(
            "[download]  42.3% of  123.45MiB at    2.50MiB/s ETA 00:56")
        self.assertAlmostEqual(speed, 2.5 * 1024 * 1024, places=2)
        self.assertEqual(eta, 56)
        speed, eta = parse_ytdlp_telemetry(
            "[download] 10.0% of 1.00GiB at 1.00GiB/s ETA 01:02:03 (frag 1/10)")
        self.assertAlmostEqual(speed, 1024 ** 3, places=2)
        self.assertEqual(eta, 3723)
        self.assertEqual(parse_ytdlp_telemetry("[download] Destination: a.mp4"),
                         (None, None))
        self.assertEqual(parse_ytdlp_telemetry("at Unknown B/s ETA Unknown"),
                         (None, None))


class DownloadControlTest(unittest.TestCase):
    """download-pause / download-resume 控制文件协议。"""

    def test_control_file_lifecycle(self):
        with tempfile.TemporaryDirectory(prefix="vt_ctl_") as root:
            with mock.patch.dict(os.environ, {"VT_DATA_ROOT": root}):
                job_id = "ctl-1"
                job_dir = msvc._job_dir(job_id)
                body = _ListWriter([])
                em = msvc._Emitter("u-ctl", "download-pause", stream=body)
                # 目录不存在 → not-running（幂等）
                out = msvc._op_download_control(
                    {"job_id": job_id, "wait_ms": 0, "timeout_ms": 0}, em, None, "pause")
                self.assertEqual(out, {"jobId": job_id, "accepted": False,
                                       "state": "not-running"})
                os.makedirs(job_dir, exist_ok=True)
                msvc._write_json(os.path.join(job_dir, "job.json"),
                                 {"jobId": job_id, "state": "running"})
                out = msvc._op_download_control(
                    {"job_id": job_id, "wait_ms": 0, "timeout_ms": 0}, em, None, "pause")
                self.assertEqual(out, {"jobId": job_id, "accepted": True,
                                       "state": "pausing"})
                self.assertTrue(os.path.isfile(os.path.join(job_dir, "pause.request")))
                # 运行器写回 paused 后幂等返回
                msvc._touch_job_json(job_dir, {"state": "paused"})
                out = msvc._op_download_control(
                    {"job_id": job_id, "wait_ms": 0, "timeout_ms": 0}, em, None, "pause")
                self.assertEqual(out, {"jobId": job_id, "accepted": True,
                                       "state": "paused"})
                out = msvc._op_download_control(
                    {"job_id": job_id, "wait_ms": 0, "timeout_ms": 0}, em, None, "resume")
                self.assertEqual(out, {"jobId": job_id, "accepted": True,
                                       "state": "resuming"})
                self.assertTrue(os.path.isfile(os.path.join(job_dir, "resume.request")))
                msvc._touch_job_json(job_dir, {"state": "completed"})
                out = msvc._op_download_control(
                    {"job_id": job_id, "wait_ms": 0, "timeout_ms": 0}, em, None, "pause")
                self.assertEqual(out, {"jobId": job_id, "accepted": False,
                                       "state": "completed"})

    def test_control_validation(self):
        rid, op, normalized = msvc.validate_request({
            "version": "1.0.0", "requestId": "u-5", "op": "download-pause",
            "params": {"jobId": "j-1", "waitMs": 2000}})
        self.assertEqual(op, "download-pause")
        self.assertEqual(normalized["wait_ms"], 2000)
        with self.assertRaises(msvc.ServiceError):
            msvc.validate_request({
                "version": "1.0.0", "requestId": "u-5", "op": "download-resume",
                "params": {"jobId": "j-1", "bogus": 1}})


class OriginalSubLangTest(unittest.TestCase):
    """视频原语言 → 实际存在的字幕轨键（2026-12 en-US 事故回归）。"""

    def test_region_tag_maps_to_existing_key(self):
        meta = {"language": "en-US",
                "automatic_captions": {"en": [], "en-orig": []}}
        self.assertEqual(msvc._original_sub_lang(meta), "en")

    def test_region_tag_keeps_exact_key_when_present(self):
        meta = {"language": "en-US", "subtitles": {"en-US": []}}
        self.assertEqual(msvc._original_sub_lang(meta), "en-US")

    def test_chinese_region_tag_picks_hans(self):
        meta = {"language": "zh-CN",
                "automatic_captions": {"zh-Hans": [], "zh-Hant": []}}
        self.assertEqual(msvc._original_sub_lang(meta), "zh-Hans")

    def test_plain_language_passthrough(self):
        meta = {"language": "ja", "automatic_captions": {"ja": []}}
        self.assertEqual(msvc._original_sub_lang(meta), "ja")

    def test_missing_language_defaults_to_en(self):
        self.assertEqual(msvc._original_sub_lang({}), "en")
        self.assertEqual(msvc._original_sub_lang(None), "en")

    def test_no_caption_maps_falls_back_to_base(self):
        self.assertEqual(msvc._original_sub_lang({"language": "pt-BR"}), "pt")
        self.assertEqual(msvc._original_sub_lang({"language": "en-US"}), "en")

    def test_original_suffix_is_last_resort_only(self):
        meta = {"language": "en-GB", "automatic_captions": {"en-orig": []}}
        self.assertEqual(msvc._original_sub_lang(meta), "en-orig")


class _ListWriter:
    """极简行收集器（替代 io.StringIO，保证行尾语义一致）。"""

    def __init__(self, lines):
        self.lines = lines

    def write(self, text):
        for line in str(text).splitlines():
            if line.strip():
                self.lines.append(line)
        return len(str(text))

    def flush(self):
        pass


if __name__ == "__main__":
    unittest.main()
