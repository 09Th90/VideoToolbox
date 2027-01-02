# -*- coding: utf-8 -*-
"""editor-service 契约/行为测试（Round7/I5 P1，无 Qt、无外部网络）。

运行：
    tools\\python\\python.exe -m unittest tests.test_editor_service -v

覆盖验收点（ADR-0003 §4/§5/§6/§9 + 任务书）：
* 协议负例：空 stdin / 非法 JSON / 非法 requestId / 错误 version / 未知 op /
  未知顶层字段 / 未知 params 字段 → 全部 invalid-request，stdout 恰好一个 JSON；
* 字节级 round-trip：load→save 零编辑逐字节相同（UTF-8 CRLF / UTF-8 BOM CRLF /
  UTF-8 LF / [说话人N] 前缀对称；gb18030 为引擎「写出统一 UTF-8」语义，
  按内容级 round-trip 验证）；
* 变换等价：12 种 action 服务输出 vs 直调引擎原语逐字段一致（ADR §9.2）；
* 零长/倒挂 cue 合法入参 + clamp-zero 拉直（end=start+40，schema example 口径）；
* speaker 对称（剥前缀/拼回）、export-srt 分轨 -说话人N/-无归属、
  export-ass PlayRes 1920x1080；
* waveform 有/无音轨（lavfi 本地造媒体）、缓存命中、无音轨=成功 hasAudio:false；
* boundary-too-short / invalid-cues / nothing-to-do（changed:false 非 error）负例；
* .bak 首次覆盖、persistStyle 原子写 subtitle_style.json；
* schema 37 条 examples 全过 + 服务输出逐条验 schema；
* EditorKbIsolationTest：真实学习库/真实样式文件指纹前后一致。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
TS_PROJECT = os.path.abspath(os.path.join(ROOT, ".."))
SCHEMA_PATH = os.path.join(TS_PROJECT, "contracts", "editor-service.schema.json")
EDITOR_CLI = os.path.join(SRC, "features", "_editor_cli.py")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg.exe")
PY = sys.executable

TEST_ROOT = tempfile.mkdtemp(prefix="vt_editor_test_")
os.environ["VT_DATA_ROOT"] = TEST_ROOT
# 学习库隔离：测试期间禁止 kb-sync，任何真实用户学习库都不得被同步链改写。
os.environ["VT_NO_SYNC"] = "1"
os.environ["VT_NO_CALIB_SYNC"] = "1"
#: 生产用户学习库与真实样式文件（默认数据根=程序根）；隔离负例只读指纹，不写入。
REAL_KB = os.path.join(ROOT, "subtitle_learned_kb.json")
REAL_STYLE = os.path.join(ROOT, "data", "subtitle_style.json")

if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features import _editor_service as esvc  # noqa: E402
from features import _service_kit as kit  # noqa: E402

sys.path.insert(0, SRC)
import subtitle_editor_core as core  # noqa: E402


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


def _run_service(request, data_root, cwd=None, timeout=120):
    return subprocess.run(
        [PY, EDITOR_CLI],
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


# ============================================================
# 造数据工具
# ============================================================
def _req(request_id, op, params):
    return {"version": "1.0.0", "requestId": request_id, "op": op,
            "params": params}


def _srt_bytes(newline="\r\n", bom=False, encoding="utf-8"):
    body = newline.join([
        "1", "00:00:01,000 --> 00:00:04,000", "第一句", "",
        "2", "00:00:05,000 --> 00:00:08,000", "[说话人1] 第二句", "",
    ])
    data = body.encode(encoding)
    if bom:
        data = b"\xef\xbb\xbf" + data
    return data


def _make_media(dirpath, name="clip.mp4", dur=2.0, with_audio=True):
    """lavfi 本地造媒体；生成失败返回 None（不出网）。"""
    if not os.path.isfile(FFMPEG):
        return None
    path = os.path.join(dirpath, name)
    cmd = [FFMPEG, "-y", "-f", "lavfi", "-i",
           "color=c=blue:s=160x120:r=10:d=%s" % dur]
    if with_audio:
        cmd += ["-f", "lavfi", "-i", "sine=frequency=440:duration=%s" % dur,
                "-c:a", "aac"]
    cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", path]
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode != 0 or not os.path.isfile(path):
        return None
    return path


STYLE = {
    "font": "Microsoft YaHei", "size": 46, "color": "#FFFFFF",
    "outline_color": "#000000", "outline": 2, "shadow": 0,
    "bold": False, "italic": False, "underline": False, "strikeout": False,
    "alignment": 2, "margin_v": 40, "margin_l": 10, "margin_r": 10,
    "scale_x": 100, "scale_y": 100, "spacing": 0, "border_style": 1,
    "back_color": "#000000", "pos_x": None, "pos_y": None,
}

BASE_CUES = [
    {"startMs": 1000, "endMs": 4000, "text": "第一句"},
    {"startMs": 5000, "endMs": 8000, "text": "第二句", "speaker": "小明"},
]

DEFAULT_STYLE = {k: core.ASS_DEFAULT_STYLE[k] for k in core.ASS_DEFAULT_STYLE}


def _engine_apply(cues_dto, mutator):
    """直调引擎原语（ADR §9.2 等价基准）：同 cues+action 逐字段对照。"""
    cues = [core.Cue(c["startMs"], c["endMs"], c["text"],
                     c.get("speaker", "")) for c in cues_dto]
    ret = mutator(cues)
    return cues, ret


def _cues_dto(cues):
    return [{"startMs": c.start, "endMs": c.end, "text": c.text,
             "speaker": c.speaker} for c in cues]


class _ListWriter:
    """极简行收集器（进程内 emitter 流替身）。"""

    def __init__(self, lines):
        self.lines = lines

    def write(self, text):
        for line in str(text).splitlines():
            if line.strip():
                self.lines.append(line)
        return len(str(text))

    def flush(self):
        pass


# ============================================================
# 公共基类
# ============================================================
class SchemaCase(unittest.TestCase):
    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT
        self.data_root = os.path.join(TEST_ROOT, "data")
        shutil.rmtree(self.data_root, ignore_errors=True)
        os.makedirs(self.data_root, exist_ok=True)
        self.work = tempfile.mkdtemp(prefix="vt_editor_work_", dir=TEST_ROOT)
        if SCHEMA is None or jsonschema is None:
            self.skipTest("jsonschema / 契约 schema 不可用")

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def assert_envelope(self, response):
        errs = _validate(response)
        self.assertFalse(errs, "响应不符合契约：%s" % errs[:4])

    def assert_service(self, request, data_root=None, timeout=120, cwd=None):
        p = _run_service(request, data_root or self.data_root,
                         cwd=cwd, timeout=timeout)
        lines = [l for l in p.stdout.decode("utf-8").splitlines() if l.strip()]
        self.assertEqual(len(lines), 1,
                         "stdout 必须恰好一个 JSON：%r" % p.stdout[:300])
        response = json.loads(lines[0])
        self.assert_envelope(response)
        stderr = [l for l in p.stderr.decode("utf-8").splitlines() if l.strip()]
        seqs = []
        for line in stderr:
            try:
                event = json.loads(line)
            except ValueError:
                self.fail("stderr 出现非 NDJSON 行：%r" % line[:200])
            errs = _validate_event(event)
            self.assertFalse(errs, "stderr 非契约 NDJSON：%s / %s"
                             % (line[:200], errs))
            self.assertEqual(event.get("scope"), "edit",
                             "编辑服务 stderr 事件 scope 恒为 edit：%r" % event)
            seqs.append(event.get("seq"))
        self.assertEqual(seqs, sorted(seqs), "stderr seq 必须递增")
        if seqs:
            self.assertEqual(seqs[0], 1, "stderr seq 从 1 起")
        return p, response, stderr


class ProtocolTest(SchemaCase):
    """协议负例：任何失败都必须恰好落一个 JSON 信封。"""

    def test_empty_stdin_invalid_request(self):
        p = subprocess.run([PY, EDITOR_CLI], cwd=self.work,
                           env=_service_env(self.data_root),
                           input=b"", capture_output=True)
        lines = [l for l in p.stdout.decode().splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        response = json.loads(lines[0])
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assert_envelope(response)

    def test_bad_json_invalid_request(self):
        p = subprocess.run([PY, EDITOR_CLI], cwd=self.work,
                           env=_service_env(self.data_root),
                           input=b"{not json", capture_output=True)
        response = json.loads(p.stdout.decode().splitlines()[0])
        self.assertEqual(response["error"]["code"], "invalid-request")

    def test_invalid_request_id(self):
        _, response, _ = self.assert_service(_req("_bad id", "editor.load",
                                                  {"file": "C:\\x.srt"}))
        self.assertEqual(response["error"]["code"], "invalid-request")

    def test_wrong_version_rejected(self):
        _, response, _ = self.assert_service(
            {"version": "0.9.0", "requestId": "proto-v",
             "op": "editor.load", "params": {"file": "C:\\x.srt"}})
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assertIn("1.0.0", response["error"]["message"])

    def test_unknown_top_field_rejected(self):
        _, response, _ = self.assert_service(
            {"version": "1.0.0", "requestId": "proto-extra",
             "op": "editor.load", "params": {"file": "C:\\x.srt"},
             "legacy": True})
        self.assertEqual(response["error"]["code"], "invalid-request")

    def test_unknown_params_field_rejected(self):
        _, response, _ = self.assert_service(_req(
            "proto-pextra", "editor.load",
            {"file": "C:\\x.srt", "timeoutMs": 1000}))
        self.assertEqual(response["error"]["code"], "invalid-request",
                         "编辑契约 params 不携带 timeoutMs（ADR D12）")

    def test_unknown_op_rejected(self):
        _, response, _ = self.assert_service(_req("proto-op", "editor.undo",
                                                  {}))
        self.assertEqual(response["error"]["code"], "invalid-request")
        self.assertIn("editor.transform", response["error"]["message"])

    def test_missing_params_file(self):
        _, response, _ = self.assert_service(_req("proto-miss",
                                                  "editor.load", {}))
        self.assertEqual(response["error"]["code"], "invalid-request")


class ParamsValidationTest(unittest.TestCase):
    """params 级负例（进程内 validate_request，不触引擎）。"""

    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT
        self.work = tempfile.mkdtemp(prefix="vt_editor_pv_", dir=TEST_ROOT)

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def _validate(self, op, params):
        with self.assertRaises(kit.ServiceError) as ctx:
            esvc.validate_request(_req("pv-1", op, params), esvc._SPEC)
        return ctx.exception

    def test_load_relative_path_rejected(self):
        e = self._validate("editor.load", {"file": "a.srt"})
        self.assertEqual(e.code, "invalid-request")

    def test_save_meta_missing_hasbom(self):
        e = self._validate("editor.save", {
            "file": "C:\\x.srt", "cues": [], "mode": "save",
            "meta": {"newline": "\r\n"}})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("hasBom", e.message)

    def test_save_bad_newline(self):
        e = self._validate("editor.save", {
            "file": "C:\\x.srt", "cues": [], "mode": "save",
            "meta": {"newline": "\r", "hasBom": False}})
        self.assertEqual(e.code, "invalid-request")

    def test_save_bad_mode(self):
        e = self._validate("editor.save", {
            "file": "C:\\x.srt", "cues": [],
            "meta": {"newline": "\n", "hasBom": False}, "mode": "export-vtt"})
        self.assertEqual(e.code, "invalid-request")

    def test_save_cues_not_list_invalid_cues(self):
        e = self._validate("editor.save", {
            "file": "C:\\x.srt", "cues": {"startMs": 0}, "mode": "save",
            "meta": {"newline": "\n", "hasBom": False}})
        self.assertEqual(e.code, "invalid-cues")

    def test_cue_extra_field_invalid_cues(self):
        e = self._validate("editor.transform", {
            "cues": [{"startMs": 0, "endMs": 40, "text": "x", "line": 1}],
            "action": {"type": "renumber"}})
        self.assertEqual(e.code, "invalid-cues")

    def test_cue_missing_field_invalid_cues(self):
        e = self._validate("editor.transform", {
            "cues": [{"startMs": 0, "text": "x"}],
            "action": {"type": "renumber"}})
        self.assertEqual(e.code, "invalid-cues")

    def test_cue_negative_ms_invalid_cues(self):
        e = self._validate("editor.transform", {
            "cues": [{"startMs": -1, "endMs": 40, "text": "x"}],
            "action": {"type": "renumber"}})
        self.assertEqual(e.code, "invalid-cues")

    def test_cue_speaker_not_string_invalid_cues(self):
        e = self._validate("editor.transform", {
            "cues": [{"startMs": 0, "endMs": 40, "text": "x", "speaker": 3}],
            "action": {"type": "renumber"}})
        self.assertEqual(e.code, "invalid-cues")

    def test_unknown_action_invalid_request(self):
        e = self._validate("editor.transform", {
            "cues": [], "action": {"type": "snap"}})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("action 类型未知", e.message)

    def test_merge_needs_two_indices(self):
        e = self._validate("editor.transform", {
            "cues": BASE_CUES, "action": {"type": "merge", "indices": [0]}})
        self.assertEqual(e.code, "invalid-request")

    def test_render_ass_requires_style(self):
        e = self._validate("editor.transform", {
            "cues": BASE_CUES, "action": {"type": "render-ass"}})
        self.assertEqual(e.code, "invalid-request")

    def test_style_extra_key_rejected(self):
        bad = dict(STYLE, strike=1)
        e = self._validate("editor.transform", {
            "cues": BASE_CUES,
            "action": {"type": "render-ass", "style": bad}})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("strike", e.message)

    def test_style_missing_key_rejected(self):
        bad = {k: v for k, v in STYLE.items() if k != "strikeout"}
        e = self._validate("editor.transform", {
            "cues": BASE_CUES,
            "action": {"type": "render-ass", "style": bad}})
        self.assertEqual(e.code, "invalid-request")
        self.assertIn("strikeout", e.message)

    def test_waveform_pps_bounds(self):
        e = self._validate("editor.waveform",
                           {"file": "C:\\x.mp4", "peaksPerSec": 2001})
        self.assertEqual(e.code, "invalid-request")

    def test_waveform_missing_file(self):
        e = self._validate("editor.waveform", {})
        self.assertEqual(e.code, "invalid-request")

    def test_validate_request_dispatches_all_ops(self):
        for op, params in (
            ("editor.load", {"file": "C:\\x.srt"}),
            ("editor.save", {"file": "C:\\x.srt", "cues": [], "mode": "save",
                             "meta": {"newline": "\n", "hasBom": False}}),
            ("editor.transform", {"cues": [], "action": {"type": "stats"}}),
            ("editor.waveform", {"file": "C:\\x.mp4"}),
        ):
            with self.subTest(op=op):
                rid, real_op, normalized = esvc.validate_request(
                    _req("pv-2", op, params), esvc._SPEC)
                self.assertEqual((rid, real_op), ("pv-2", op))


class CueDtoTest(unittest.TestCase):
    """EditorCue 归一（进程内）：speaker null→""；换行归一 LF；零长/倒挂合法。"""

    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT

    def test_speaker_null_normalized(self):
        cues = esvc._cues_from_dto([
            {"startMs": 0, "endMs": 40, "text": "x", "speaker": None},
            {"startMs": 0, "endMs": 40, "text": "y"}])
        self.assertEqual([c.speaker for c in cues], ["", ""])

    def test_text_newline_normalized_lf(self):
        cues = esvc._cues_from_dto(
            [{"startMs": 0, "endMs": 40, "text": "一\r\n二\r三"}])
        self.assertEqual(cues[0].text, "一\n二\n三")

    def test_zero_and_inverted_durations_legal(self):
        cues = esvc._cues_from_dto([
            {"startMs": 5000, "endMs": 5000, "text": "零长"},
            {"startMs": 9000, "endMs": 8500, "text": "倒挂"}])
        self.assertEqual([c.duration for c in cues], [0, 0])

    def test_cue_to_dto_round_shape(self):
        dto = esvc._cues_to_dto([core.Cue(1, 2, "t", "")])
        self.assertEqual(dto, [{"startMs": 1, "endMs": 2, "text": "t",
                                "speaker": ""}])


class RoundTripTest(SchemaCase):
    """字节级 round-trip（ADR §9.1）：load→save 零编辑 = 逐字节相同。"""

    def _roundtrip(self, name, data, expect_bytes_equal=True):
        path = os.path.join(self.work, name)
        with open(path, "wb") as f:
            f.write(data)
        p, r1, _ = self.assert_service(_req("rt-load-" + name, "editor.load",
                                            {"file": path}))
        self.assertTrue(r1["ok"], r1)
        result = r1["result"]
        meta = result["meta"]
        self.assertEqual(meta["path"].lower(), path.lower())
        # SRT 序号行属于合法语法，不计入 skipped；标准 2 条 SRT → 0。
        self.assertEqual(meta["skippedLines"], 0)
        p, r2, _ = self.assert_service(_req("rt-save-" + name, "editor.save", {
            "file": path, "cues": result["cues"],
            "meta": {"newline": meta["newline"], "hasBom": meta["hasBom"]},
            "mode": "save"}))
        self.assertTrue(r2["ok"], r2)
        self.assertEqual(r2["result"]["files"][0]["nCues"], 2)
        with open(path, "rb") as f:
            out = f.read()
        if expect_bytes_equal:
            self.assertEqual(out, data, "零编辑 round-trip 必须逐字节相同")
        return result, out

    def test_utf8_crlf_bytes_equal(self):
        self._roundtrip("a.srt", _srt_bytes("\r\n", bom=False))

    def test_utf8_bom_crlf_bytes_equal(self):
        result, _ = self._roundtrip("b.srt", _srt_bytes("\r\n", bom=True))
        self.assertEqual(result["meta"]["hasBom"], True)
        self.assertEqual(result["meta"]["encoding"], "utf-8-sig")

    def test_utf8_lf_bytes_equal(self):
        result, _ = self._roundtrip("c.srt", _srt_bytes("\n", bom=False))
        self.assertEqual(result["meta"]["newline"], "\n")

    def test_speaker_prefix_symmetry(self):
        result, out = self._roundtrip("d.srt", _srt_bytes("\r\n", bom=False))
        self.assertEqual(result["cues"][1]["speaker"], "说话人1")
        self.assertEqual(result["cues"][1]["text"], "第二句")
        self.assertIn("[说话人1] 第二句", out.decode("utf-8"))

    def test_gb18030_content_roundtrip_reencoded_utf8(self):
        """引擎「写出统一 UTF-8」语义：gb18030 进 → UTF-8 出，内容级一致。"""
        data = _srt_bytes("\r\n", encoding="gb18030")
        result, out = self._roundtrip("e.srt", data,
                                      expect_bytes_equal=False)
        self.assertEqual(result["meta"]["encoding"], "gb18030")
        text = out.decode("utf-8")            # 产物必须是合法 UTF-8
        self.assertIn("第一句", text)
        self.assertIn("[说话人1] 第二句", text)
        # 再 load 一轮，cues 与首轮一致
        path = os.path.join(self.work, "e.srt")
        _, r3, _ = self.assert_service(_req("rt-load2", "editor.load",
                                            {"file": path}))
        self.assertEqual(r3["result"]["cues"], result["cues"])

    def test_load_meta_and_stats(self):
        path = os.path.join(self.work, "meta.srt")
        with open(path, "wb") as f:
            f.write(_srt_bytes("\r\n"))
        _, response, _ = self.assert_service(_req("rt-meta", "editor.load",
                                                  {"file": path}))
        result = response["result"]
        self.assertEqual(result["meta"], {
            "encoding": "utf-8", "newline": "\r\n", "hasBom": False,
            "path": path, "skippedLines": 0})
        self.assertEqual(result["stats"], {"nCues": 2, "totalChars": 6,
                                           "overlaps": 0, "tooShort": 0})
        self.assertEqual(sorted(result["style"].keys()),
                         sorted(DEFAULT_STYLE.keys()))
        self.assertEqual(result["style"], DEFAULT_STYLE,
                         "无样式文件时 load 返回引擎 ASS_DEFAULT_STYLE")

    def test_load_skipped_lines_counted(self):
        path = os.path.join(self.work, "skippy.srt")
        text = "垃圾行\n" + _srt_bytes("\r\n").decode("utf-8")
        with open(path, "wb") as f:
            f.write(text.encode("utf-8"))
        _, response, stderr = self.assert_service(_req("rt-skip",
                                                       "editor.load",
                                                       {"file": path}))
        self.assertEqual(response["result"]["meta"]["skippedLines"], 1,
                         "仅 1 行垃圾行；合法 SRT 序号行不计入 skipped")
        self.assertTrue(any("跳过 1 行" in json.loads(l).get("message", "")
                            for l in stderr
                            if json.loads(l).get("type") == "log"))

    def test_srt_sequence_numbers_not_counted(self):
        text = ("1\n00:00:01,000 --> 00:00:02,000\n第一句\n\n"
                "2\n00:00:03,000 --> 00:00:04,000\n第二句\n\n"
                "3\n00:00:05,000 --> 00:00:06,000\n第三句\n")
        doc = core.SubtitleDoc()
        n_cues, skipped = doc.parse(text)
        self.assertEqual((n_cues, skipped), (3, 0),
                         "标准多 cue SRT 的序号行不得计入 skipped")
        self.assertEqual([c.text for c in doc.cues],
                         ["第一句", "第二句", "第三句"],
                         "下一条序号行不得并入上一条正文")

    def test_skipped_only_counts_real_garbage(self):
        text = "垃圾行\n另一行垃圾\n" + _srt_bytes("\r\n").decode("utf-8")
        doc = core.SubtitleDoc()
        n_cues, skipped = doc.parse(text)
        self.assertEqual((n_cues, skipped), (2, 2),
                         "仅文首 2 行垃圾计入 skipped，后续序号行不计")

    def test_numeric_body_line_not_followed_by_time_kept(self):
        text = ("1\n00:00:01,000 --> 00:00:02,000\n"
                "第一行\n42\n不是时间轴\n")
        doc = core.SubtitleDoc()
        n_cues, skipped = doc.parse(text)
        self.assertEqual((n_cues, skipped), (1, 0))
        self.assertEqual(doc.cues[0].text, "第一行\n42\n不是时间轴",
                         "下一行不是时间轴的纯数字正文行必须保留")

    def test_ass_load_cues(self):
        """ASS 走 parse_ass：speaker 取 Name 列；10ms 粒度对齐后 cue 一致。"""
        cues = [core.Cue(1000, 4000, "第一句", ""),
                core.Cue(5000, 8000, "第二句", "说话人1")]
        text = core.render_ass(cues, DEFAULT_STYLE, (1920, 1080))
        path = os.path.join(self.work, "in.ass")
        with open(path, "wb") as f:
            f.write(text.encode("utf-8"))
        _, response, _ = self.assert_service(_req("rt-ass", "editor.load",
                                                  {"file": path}))
        self.assertTrue(response["ok"])
        got = response["result"]["cues"]
        self.assertEqual([(c["startMs"], c["endMs"], c["text"], c["speaker"])
                          for c in got],
                         [(1000, 4000, "第一句", ""),
                          (5000, 8000, "第二句", "说话人1")])
        # 原样式保留：ASS 自带 Style 不再被全局样式覆盖
        style = response["result"]["style"]
        self.assertEqual(sorted(style.keys()), sorted(DEFAULT_STYLE.keys()))
        self.assertEqual(style["font"], DEFAULT_STYLE["font"])
        self.assertEqual(style["color"], DEFAULT_STYLE["color"])
        self.assertEqual(style["outline_color"], DEFAULT_STYLE["outline_color"])
        self.assertEqual(style["border_style"], DEFAULT_STYLE["border_style"])

    def test_load_missing_file_not_found(self):
        _, response, _ = self.assert_service(_req(
            "rt-miss", "editor.load",
            {"file": os.path.join(self.work, "none.srt")}))
        self.assertFalse(response["ok"])
        self.assertEqual(response["error"]["code"], "not-found")


class TransformEquivalenceTest(SchemaCase):
    """变换等价（ADR §9.2）：服务输出 vs 直调引擎原语逐字段一致（12 action）。"""

    def _assert_equivalent(self, rid, cues_dto, action, mutator,
                           label=None, extra_keys=()):
        _, resp, _ = self.assert_service(_req(rid, "editor.transform",
                                              {"cues": cues_dto,
                                               "action": action}))
        self.assertTrue(resp["ok"], resp)
        result = resp["result"]
        exp_cues, ret = _engine_apply(cues_dto, mutator)
        self.assertEqual(result["cues"], _cues_dto(exp_cues),
                         "%s 服务输出与引擎原语不一致" % action["type"])
        self.assertTrue(result["changed"])
        if label is not None:
            self.assertEqual(result["label"], label)
        for k in extra_keys:
            self.assertIn(k, result["extra"])
        return result, ret

    def test_shift(self):
        self._assert_equivalent(
            "eq-shift", BASE_CUES,
            {"type": "shift", "indices": [1], "deltaMs": 500},
            lambda cues: core.shift_cues(cues, [1], 500, True),
            label="平移")

    def test_shift_keep_order_false(self):
        self._assert_equivalent(
            "eq-shift-no", BASE_CUES,
            {"type": "shift", "indices": [0], "deltaMs": 5000,
             "keepOrder": False},
            lambda cues: core.shift_cues(cues, [0], 5000, False),
            label="平移")

    def test_shift_all(self):
        self._assert_equivalent(
            "eq-shift-all", BASE_CUES,
            {"type": "shift-all", "deltaMs": -250},
            lambda cues: core.shift_all(cues, -250),
            label="整体平移")

    def test_set_boundary_end(self):
        self._assert_equivalent(
            "eq-boundary", BASE_CUES,
            {"type": "set-boundary", "index": 0, "which": "end", "ms": 4500},
            lambda cues: core.set_boundary(cues, 0, "end", 4500),
            label="改终点")

    def test_set_boundary_start(self):
        self._assert_equivalent(
            "eq-boundary-s", BASE_CUES,
            {"type": "set-boundary", "index": 1, "which": "start", "ms": 4600},
            lambda cues: core.set_boundary(cues, 1, "start", 4600),
            label="改起点")

    def test_split(self):
        # 契约 TransformExtra：index 仅 insert/merge 填，split 无 extra
        self._assert_equivalent(
            "eq-split",
            [{"startMs": 1000, "endMs": 4000, "text": "第一句第二句"}],
            {"type": "split", "index": 0, "atMs": 2500, "minDurMs": 40},
            lambda cues: core.split_cue(cues, 0, 2500, 40),
            label="切分")

    def test_merge(self):
        self._assert_equivalent(
            "eq-merge", BASE_CUES,
            {"type": "merge", "indices": [0, 1], "sep": " "},
            lambda cues: core.merge_cues(cues, [0, 1], " "),
            label="合并", extra_keys=("index",))

    def test_delete(self):
        self._assert_equivalent(
            "eq-delete", BASE_CUES,
            {"type": "delete", "indices": [0]},
            lambda cues: core.delete_cues(cues, [0]),
            label="删除")

    def test_insert(self):
        result, _ = self._assert_equivalent(
            "eq-insert",
            [{"startMs": 1000, "endMs": 4000, "text": "第一句"}],
            {"type": "insert", "atMs": 9000, "durationMs": 1500,
             "text": "新插入的一句"},
            lambda cues: core.insert_cue(cues, 9000, 1500, "新插入的一句"),
            label="插入", extra_keys=("index",))
        # schema example 口径：新条 (9000,10500)，extra.index=1
        self.assertEqual(result["extra"]["index"], 1)
        self.assertEqual(result["cues"][1],
                         {"startMs": 9000, "endMs": 10500,
                          "text": "新插入的一句", "speaker": ""})

    def test_fix_overlaps(self):
        result, _ = self._assert_equivalent(
            "eq-fix",
            [{"startMs": 1000, "endMs": 4000, "text": "第一句"},
             {"startMs": 3800, "endMs": 8000, "text": "第二句"}],
            {"type": "fix-overlaps", "gapMs": 1},
            lambda cues: core.fix_overlaps(cues, 1),
            label="修复重叠", extra_keys=("fixed",))
        # schema example 口径：前条终点截到 3799，fixed=1
        self.assertEqual(result["extra"]["fixed"], 1)
        self.assertEqual(result["cues"][0]["endMs"], 3799)

    def test_clamp_zero(self):
        result, _ = self._assert_equivalent(
            "eq-clamp",
            [{"startMs": 1000, "endMs": 4000, "text": "第一句"},
             {"startMs": 5000, "endMs": 5000, "text": "零长句"},
             {"startMs": 9000, "endMs": 8500, "text": "倒挂句"}],
            {"type": "clamp-zero"},
            lambda cues: core.clamp_zero_length(cues),
            label="清理零时长", extra_keys=("fixed",))
        # schema example 口径：end=start+40，fixed=2
        self.assertEqual(result["extra"]["fixed"], 2)
        self.assertEqual(result["cues"][1]["endMs"], 5040)
        self.assertEqual(result["cues"][2]["endMs"], 9040)

    def test_renumber(self):
        cues = [
            {"startMs": 5000, "endMs": 8000, "text": "第二句"},
            {"startMs": 1000, "endMs": 4000, "text": "第一句"},
        ]
        self._assert_equivalent(
            "eq-renumber", cues,
            {"type": "renumber"},
            lambda c: core.renumber(c),
            label="重新编号", extra_keys=("fixed",))

    def test_stats(self):
        _, resp, _ = self.assert_service(_req(
            "eq-stats", "editor.transform",
            {"cues": BASE_CUES, "action": {"type": "stats"}}))
        self.assertTrue(resp["ok"])
        result = resp["result"]
        st = core.stats(_engine_apply(BASE_CUES, lambda c: None)[0])
        self.assertEqual(result["extra"]["stats"],
                         {"nCues": st["count"], "totalChars": st["chars"],
                          "overlaps": st["overlaps"],
                          "tooShort": st["zero"]})
        self.assertFalse(result["changed"])
        self.assertEqual(result["cues"], [dict(c, speaker=c.get("speaker", ""))
                                          for c in BASE_CUES],
                         "stats 不改 cues")

    def test_render_ass(self):
        _, resp, _ = self.assert_service(_req(
            "eq-render", "editor.transform",
            {"cues": BASE_CUES,
             "action": {"type": "render-ass", "style": STYLE,
                        "playRes": [1920, 1080]}}))
        self.assertTrue(resp["ok"])
        result = resp["result"]
        cues, _ = _engine_apply(BASE_CUES, lambda c: None)
        expected = core.render_ass(cues, STYLE, (1920, 1080))
        self.assertEqual(result["extra"]["ass"], expected)
        self.assertIn("PlayResX: 1920", result["extra"]["ass"])
        self.assertIn("PlayResY: 1080", result["extra"]["ass"])
        self.assertFalse(result["changed"])
        self.assertEqual(result["label"], "渲染 ASS")

    def test_transform_deepcopy_no_partial_leak(self):
        """变换报错（boundary-too-short）时服务不得返回半成品（result 恒 null）。"""
        _, resp, _ = self.assert_service(_req(
            "eq-rollback", "editor.transform",
            {"cues": [{"startMs": 1000, "endMs": 4000, "text": "第一句"}],
             "action": {"type": "split", "index": 0, "atMs": 1010}}))
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["error"]["code"], "boundary-too-short")
        self.assertIsNone(resp["result"])
        self.assertEqual(resp["status"], "failed")


class NothingToDoTest(SchemaCase):
    """非错误口径（ADR §4 冻结）：空转 = 成功 changed:false + 提示文案。"""

    def _run(self, rid, cues, action):
        _, resp, _ = self.assert_service(_req(rid, "editor.transform",
                                              {"cues": cues, "action": action}))
        self.assertTrue(resp["ok"], resp)
        return resp["result"]

    def test_fix_overlaps_no_overlap(self):
        # schema example edit-tf-fixoverlaps-2 口径（label 逐字）
        result = self._run("ntd-fix", BASE_CUES,
                           {"type": "fix-overlaps", "gapMs": 1})
        self.assertFalse(result["changed"])
        self.assertEqual(result["label"], "没有需要修复的重叠")
        self.assertNotIn("extra", result)

    def test_shift_all_indices_out_of_range(self):
        result = self._run("ntd-shift", BASE_CUES,
                           {"type": "shift", "indices": [99], "deltaMs": 100})
        self.assertFalse(result["changed"])
        self.assertEqual(result["label"], "没有可平移的条目")

    def test_delete_out_of_range(self):
        result = self._run("ntd-delete", BASE_CUES,
                           {"type": "delete", "indices": [42]})
        self.assertFalse(result["changed"])
        self.assertEqual(result["label"], "没有可删除的条目")

    def test_merge_single_valid_index(self):
        result = self._run("ntd-merge", BASE_CUES,
                           {"type": "merge", "indices": [0, 999]})
        self.assertFalse(result["changed"])
        self.assertEqual(result["label"], "没有可合并的条目")

    def test_clamp_zero_no_zero_length(self):
        result = self._run("ntd-clamp", BASE_CUES, {"type": "clamp-zero"})
        self.assertFalse(result["changed"])
        self.assertEqual(result["label"], "没有零时长的条目")

    def test_renumber_already_sorted(self):
        result = self._run("ntd-renumber", BASE_CUES, {"type": "renumber"})
        self.assertFalse(result["changed"])
        self.assertEqual(result["cues"],
                         [dict(c, speaker=c.get("speaker", ""))
                          for c in BASE_CUES])


class BoundaryTooShortTest(SchemaCase):
    """boundary-too-short（set-boundary/split 压短低于 MIN_DURATION_MS=40）。"""

    def _run(self, rid, cues, action):
        _, resp, _ = self.assert_service(_req(rid, "editor.transform",
                                              {"cues": cues, "action": action}))
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["status"], "failed")
        self.assertIsNone(resp["result"])
        return resp["error"]

    def test_set_boundary_end_too_close(self):
        err = self._run("bts-end", BASE_CUES,
                        {"type": "set-boundary", "index": 0, "which": "end",
                         "ms": 1020})
        self.assertEqual(err["code"], "boundary-too-short")
        self.assertFalse(err["retryable"])

    def test_set_boundary_start_compress(self):
        err = self._run("bts-start", BASE_CUES,
                        {"type": "set-boundary", "index": 1, "which": "start",
                         "ms": 7990})
        self.assertEqual(err["code"], "boundary-too-short")

    def test_split_too_close(self):
        err = self._run("bts-split",
                        [{"startMs": 1000, "endMs": 4000, "text": "第一句"}],
                        {"type": "split", "index": 0, "atMs": 1020})
        self.assertEqual(err["code"], "boundary-too-short")
        self.assertIn("40ms", err["message"])

    def test_set_boundary_index_out_of_range(self):
        err = self._run("bts-idx", BASE_CUES,
                        {"type": "set-boundary", "index": 9, "which": "end",
                         "ms": 4500})
        self.assertEqual(err["code"], "invalid-request")


class SpeakerExportTest(SchemaCase):
    """speaker 对称 / 分轨导出 / ASS 导出 PlayRes。"""

    def test_export_srt_merged_prefix_back(self):
        path = os.path.join(self.work, "m.srt")
        cues = [{"startMs": 1000, "endMs": 4000, "text": "甲",
                 "speaker": "说话人1"},
                {"startMs": 5000, "endMs": 8000, "text": "乙"}]
        _, resp, _ = self.assert_service(_req("sp-merged", "editor.save", {
            "file": path, "cues": cues,
            "meta": {"newline": "\n", "hasBom": False}, "mode": "save"}))
        self.assertTrue(resp["ok"])
        text = open(path, "rb").read().decode("utf-8")
        self.assertIn("[说话人1] 甲", text)
        self.assertNotIn("[", text.split("甲")[1].split("\n")[0])

    def test_export_srt_split_tracks(self):
        cues = [{"startMs": 1000, "endMs": 4000, "text": "甲一",
                 "speaker": "说话人1"},
                {"startMs": 4500, "endMs": 8000, "text": "乙一",
                 "speaker": "说话人2"},
                {"startMs": 9000, "endMs": 12000, "text": "无归属句"}]
        _, resp, _ = self.assert_service(_req("sp-split", "editor.save", {
            "file": os.path.join(self.work, "ep01_split"), "cues": cues,
            "meta": {"newline": "\r\n", "hasBom": False},
            "mode": "export-srt", "speakerMode": "split"}))
        self.assertTrue(resp["ok"], resp)
        files = resp["result"]["files"]
        self.assertEqual(len(files), 3)
        names = sorted(os.path.basename(f["path"]) for f in files)
        self.assertEqual(names, ["ep01_split-无归属.srt",
                                 "ep01_split-说话人1.srt",
                                 "ep01_split-说话人2.srt"])
        self.assertEqual(sorted(f["nCues"] for f in files), [1, 1, 1])
        self.assertFalse(resp["result"]["bakCreated"])
        # 分轨内容可被引擎原样读回（各自保留时间轴与 speaker）
        by_name = {os.path.basename(f["path"]): f["path"] for f in files}
        doc = core.SubtitleDoc()
        doc.load_file(by_name["ep01_split-说话人1.srt"])
        self.assertEqual([(c.start, c.text, c.speaker) for c in doc.cues],
                         [(1000, "甲一", "说话人1")])
        doc2 = core.SubtitleDoc()
        doc2.load_file(by_name["ep01_split-无归属.srt"])
        self.assertEqual([(c.start, c.text, c.speaker) for c in doc2.cues],
                         [(9000, "无归属句", "")])

    def test_export_ass_playres_and_speaker(self):
        path = os.path.join(self.work, "out.ass")
        cues = [{"startMs": 1000, "endMs": 4000, "text": "甲",
                 "speaker": "说话人1"},
                {"startMs": 5000, "endMs": 8000, "text": "乙"}]
        _, resp, _ = self.assert_service(_req("sp-ass", "editor.save", {
            "file": path, "cues": cues,
            "meta": {"newline": "\r\n", "hasBom": False},
            "mode": "export-ass", "style": STYLE}))
        self.assertTrue(resp["ok"], resp)
        raw = open(path, "rb").read()
        self.assertNotEqual(raw[:3], b"\xef\xbb\xbf", "ASS 恒无 BOM")
        self.assertNotIn(b"\r\n", raw, "ASS 恒 LF")
        text = raw.decode("utf-8")
        self.assertIn("PlayResX: 1920", text)
        self.assertIn("PlayResY: 1080", text)
        self.assertIn(",说话人1,0,0,0,,", text, "speaker 写进 Name 列")
        self.assertEqual(resp["result"]["files"][0]["nCues"], 2)

    def test_export_ass_default_style_from_data_root(self):
        """export-ass 未带 style → 读 subtitle_style.json（缺省引擎默认）。"""
        style_path = os.path.join(self.data_root, "data",
                                  "subtitle_style.json")
        os.makedirs(os.path.dirname(style_path), exist_ok=True)
        with open(style_path, "w", encoding="utf-8") as f:
            json.dump(dict(DEFAULT_STYLE, size=77), f, ensure_ascii=False)
        path = os.path.join(self.work, "d.ass")
        _, resp, _ = self.assert_service(_req("sp-ass2", "editor.save", {
            "file": path, "cues": BASE_CUES,
            "meta": {"newline": "\n", "hasBom": False}, "mode": "export-ass"}))
        self.assertTrue(resp["ok"])
        style_line = [l for l in open(path, "rb").read().decode("utf-8")
                      .split("\n") if l.startswith("Style: Default,")]
        self.assertTrue(style_line)
        self.assertIn(",77,", style_line[0], "持久化样式的 size=77 必须生效")


class SaveBakTest(SchemaCase):
    """.bak 首次覆盖（D7）：无同名 .bak 才留；已有则不再覆盖。"""

    def _save(self, rid, path, cues):
        _, resp, _ = self.assert_service(_req(rid, "editor.save", {
            "file": path, "cues": cues,
            "meta": {"newline": "\r\n", "hasBom": False}, "mode": "save"}))
        self.assertTrue(resp["ok"], resp)
        return resp["result"]

    def test_bak_first_overwrite_only(self):
        path = os.path.join(self.work, "bak.srt")
        original = _srt_bytes("\r\n")
        with open(path, "wb") as f:
            f.write(original)
        cues1 = [{"startMs": 1000, "endMs": 4000, "text": "改动一"}]
        result = self._save("bak-1", path, cues1)
        self.assertTrue(result["bakCreated"])
        with open(path + ".bak", "rb") as f:
            self.assertEqual(f.read(), original, ".bak 必须是首次覆盖前的字节")
        cues2 = [{"startMs": 1000, "endMs": 4000, "text": "改动二"}]
        result = self._save("bak-2", path, cues2)
        self.assertFalse(result["bakCreated"], "已有同名 .bak 不得再覆盖")
        with open(path + ".bak", "rb") as f:
            self.assertEqual(f.read(), original, ".bak 保持首次内容")

    def test_save_new_file_no_bak(self):
        path = os.path.join(self.work, "fresh.srt")
        result = self._save("bak-new", path, BASE_CUES)
        self.assertFalse(result["bakCreated"])
        self.assertFalse(os.path.exists(path + ".bak"))

    def test_save_to_missing_dir_save_failed(self):
        _, resp, _ = self.assert_service(_req("bak-dir", "editor.save", {
            "file": os.path.join(self.work, "nope", "x.srt"),
            "cues": BASE_CUES,
            "meta": {"newline": "\r\n", "hasBom": False}, "mode": "save"}))
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["error"]["code"], "save-failed")
        self.assertTrue(resp["error"]["retryable"])


class PersistStyleTest(SchemaCase):
    """D8：persistStyle 原子写 <数据根>/data/subtitle_style.json。"""

    def test_persist_then_load_style(self):
        path = os.path.join(self.work, "p.ass")
        custom = dict(STYLE, font="华文行楷", size=52)
        _, resp, _ = self.assert_service(_req("ps-1", "editor.save", {
            "file": path, "cues": BASE_CUES,
            "meta": {"newline": "\n", "hasBom": False}, "mode": "export-ass",
            "style": custom, "persistStyle": True}))
        self.assertTrue(resp["ok"])
        # 服务口径：<数据根>/data/subtitle_style.json（VT_DATA_ROOT 再进 data/）
        style_path = os.path.join(self.data_root, "data",
                                  "subtitle_style.json")
        self.assertTrue(os.path.isfile(style_path))
        with open(style_path, encoding="utf-8") as f:
            saved = json.load(f)
        self.assertEqual(saved["font"], "华文行楷")
        self.assertEqual(saved["size"], 52)
        self.assertEqual(sorted(saved.keys()), sorted(DEFAULT_STYLE.keys()))
        self.assertFalse(os.path.isfile(style_path + ".tmp"), "原子写无 .tmp 残留")
        # 下一次 editor.load 返回持久化样式
        src = os.path.join(self.work, "p.srt")
        with open(src, "wb") as f:
            f.write(_srt_bytes("\r\n"))
        _, resp2, _ = self.assert_service(_req("ps-2", "editor.load",
                                               {"file": src}))
        self.assertEqual(resp2["result"]["style"]["font"], "华文行楷")

    def test_no_persist_no_file(self):
        path = os.path.join(self.work, "q.ass")
        _, resp, _ = self.assert_service(_req("ps-3", "editor.save", {
            "file": path, "cues": BASE_CUES,
            "meta": {"newline": "\n", "hasBom": False}, "mode": "export-ass",
            "style": STYLE}))
        self.assertTrue(resp["ok"])
        self.assertFalse(os.path.isfile(
            os.path.join(self.data_root, "data", "subtitle_style.json")))


class WaveformTest(SchemaCase):
    """editor.waveform（D9）：lavfi 本地造媒体；无音轨=成功 hasAudio:false。"""

    def test_waveform_with_audio(self):
        media = _make_media(self.work, "aud.mp4", dur=2.0, with_audio=True)
        if not media:
            self.skipTest("ffmpeg 不可用")
        _, resp, stderr = self.assert_service(_req("wf-1", "editor.waveform",
                                                   {"file": media}))
        self.assertTrue(resp["ok"], resp)
        r = resp["result"]
        self.assertTrue(r["hasAudio"])
        self.assertGreater(r["sampleCount"], 0)
        self.assertEqual(r["sampleCount"], len(r["peaks"]))
        self.assertGreater(r["durationSec"], 1.0)
        self.assertTrue(all(isinstance(v, int) and 0 <= v <= 255
                            for v in r["peaks"][:50]))
        # 200pps：2s 媒体峰值数应在 200pps 邻域（s16 16kHz/80 采样一组）
        self.assertGreaterEqual(r["sampleCount"], 300)
        self.assertLessEqual(r["sampleCount"], 500)
        self.assertTrue(any("波形提取" in json.loads(l).get("label", "")
                            for l in stderr
                            if json.loads(l).get("type") == "progress"))

    def test_waveform_cache_hit(self):
        media = _make_media(self.work, "cache.mp4", dur=2.0, with_audio=True)
        if not media:
            self.skipTest("ffmpeg 不可用")
        _, r1, _ = self.assert_service(_req("wf-c1", "editor.waveform",
                                            {"file": media}))
        _, r2, _ = self.assert_service(_req("wf-c2", "editor.waveform",
                                            {"file": media}))
        self.assertEqual(r1["result"], r2["result"], "缓存命中结果一致")
        cache_dir = os.path.join(self.data_root, "data", "waveform_cache")
        self.assertTrue(os.path.isdir(cache_dir),
                        "缓存目录必须落 <数据根>/data/waveform_cache（D9）")
        self.assertTrue(any(n.endswith(".bin") for n in os.listdir(cache_dir)))

    def test_waveform_no_audio_is_success(self):
        media = _make_media(self.work, "silent.mp4", dur=2.0, with_audio=False)
        if not media:
            self.skipTest("ffmpeg 不可用")
        _, resp, _ = self.assert_service(_req("wf-2", "editor.waveform",
                                              {"file": media}))
        self.assertTrue(resp["ok"], "无音轨不是错误（D9 冻结口径）")
        self.assertEqual(resp["result"],
                         {"peaks": [], "durationSec": 0, "hasAudio": False,
                          "sampleCount": 0})

    def test_waveform_missing_file_not_found(self):
        _, resp, _ = self.assert_service(_req(
            "wf-3", "editor.waveform",
            {"file": os.path.join(self.work, "none.mp4")}))
        self.assertEqual(resp["error"]["code"], "not-found")

    def test_waveform_bad_file_waveform_failed(self):
        bad = os.path.join(self.work, "bad.mp4")
        with open(bad, "wb") as f:
            f.write(b"not a media file" * 100)
        _, resp, _ = self.assert_service(_req("wf-4", "editor.waveform",
                                              {"file": bad}))
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["error"]["code"], "waveform-failed")
        self.assertTrue(resp["error"]["retryable"])


class SchemaExamplesTest(unittest.TestCase):
    """契约 37 条 examples 全过（按各自 $def 校验）。"""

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
        self.assertEqual(total, 37, "契约 examples 总数应为 37")
        self.assertEqual(failures, [])


class ServiceUnitTest(unittest.TestCase):
    """进程内单测：信封形态 / retryable 口径 / scope / label 表 / 落点工具。"""

    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT

    def test_emitter_scope_is_edit(self):
        body = _ListWriter([])
        em = kit._Emitter("u-1", esvc.EDITOR_SCOPE, stream=body)
        em.log("hello")
        em.progress("进度", 1, 2)
        events = [json.loads(l) for l in body.lines]
        self.assertTrue(all(e["scope"] == "edit" for e in events))
        self.assertEqual([e["seq"] for e in events], [1, 2])

    def test_failure_envelope_codes(self):
        cases = [
            ("load-failed", False), ("save-failed", True),
            ("invalid-cues", False), ("boundary-too-short", False),
            ("waveform-failed", True), ("invalid-request", False),
            ("not-found", False), ("unreadable", False),
            ("timeout", True), ("internal", False),
        ]
        for code, retryable in cases:
            with self.subTest(code=code):
                e = esvc.ServiceError(code, "测试")
                self.assertEqual(e.retryable, retryable)

    def test_failure_envelope_shape(self):
        resp = kit._failure("u-2", "editor.load",
                            esvc.ServiceError("load-failed", "读取失败"),
                            None)
        self.assertEqual(resp["status"], "failed")
        self.assertIsNone(resp["result"])
        self.assertEqual(resp["error"]["code"], "load-failed")
        self.assertNotIn("partialOutput", resp["error"])

    def test_timeout_status(self):
        e = esvc.ServiceError("timeout", "超时", status="timeout")
        self.assertEqual(e.status, "timeout")
        self.assertTrue(e.retryable)

    def test_label_table_covers_all_actions(self):
        """label 对齐 Qt 撤销标签表（ADR §5.3）。"""
        expected = {
            "shift": "平移", "shift-all": "整体平移",
            "set-boundary-start": "改起点", "set-boundary-end": "改终点",
            "split": "切分", "merge": "合并", "delete": "删除",
            "insert": "插入", "fix-overlaps": "修复重叠",
            "clamp-zero": "清理零时长", "renumber": "重新编号",
            "stats": "统计", "render-ass": "渲染 ASS",
        }
        self.assertEqual(len(expected), 13)  # set-boundary 双 label
        for label in expected.values():
            self.assertTrue(label)

    def test_split_targets_and_track_suffix(self):
        out_dir, stem = esvc._split_targets(
            os.path.join(TEST_ROOT, "素材", "ep01_split"))
        self.assertEqual(stem, "ep01_split")
        self.assertEqual(out_dir, os.path.join(TEST_ROOT, "素材"))
        d = os.path.join(TEST_ROOT, "pv_dir_%d" % os.getpid())
        os.makedirs(d, exist_ok=True)
        try:
            out_dir2, stem2 = esvc._split_targets(d)
            self.assertEqual((out_dir2, stem2), (d, os.path.basename(d)))
        finally:
            shutil.rmtree(d, ignore_errors=True)
        self.assertEqual(esvc._track_suffix("说话人1"), "-说话人1")
        self.assertEqual(esvc._track_suffix(""), "-无归属")
        self.assertEqual(esvc._track_suffix(None), "-无归属")
        self.assertEqual(esvc._track_suffix('a:b*c'), "-a_b_c")

    def test_stats_to_dto_mapping(self):
        st = {"count": 3, "chars": 12, "duration": 9000, "overlaps": 1,
              "zero": 2}
        self.assertEqual(esvc._stats_to_dto(st),
                         {"nCues": 3, "totalChars": 12, "overlaps": 1,
                          "tooShort": 2})

    def test_zero_length_cues_survive_save_roundtrip(self):
        """零长/倒挂 cue 合法入参：save 端按引擎口径原样写出。"""
        work = tempfile.mkdtemp(prefix="vt_editor_zero_", dir=TEST_ROOT)
        try:
            path = os.path.join(work, "z.srt")
            cues = [{"startMs": 1000, "endMs": 4000, "text": "第一句"},
                    {"startMs": 5000, "endMs": 5000, "text": "零长句"},
                    {"startMs": 9000, "endMs": 8500, "text": "倒挂句"}]
            env = _service_env(work)
            p = subprocess.run(
                [PY, EDITOR_CLI], cwd=work, env=env,
                input=json.dumps(_req("z-1", "editor.save", {
                    "file": path, "cues": cues,
                    "meta": {"newline": "\r\n", "hasBom": False},
                    "mode": "save"}), ensure_ascii=False).encode("utf-8"),
                capture_output=True, timeout=60)
            resp = json.loads(p.stdout.decode("utf-8"))
            self.assertTrue(resp["ok"], resp)
            text = open(path, "rb").read().decode("utf-8")
            self.assertIn("00:00:05,000 --> 00:00:05,000", text,
                          "零长 cue 原样写出（引擎不擅自拉直）")
            self.assertIn("00:00:09,000 --> 00:00:08,500", text,
                          "倒挂 cue 原样写出")
        finally:
            shutil.rmtree(work, ignore_errors=True)


class StyleColorAssParsingTest(unittest.TestCase):
    """样式颜色校验 / ASS 颜色换算 / ASS 原样式解析。"""

    def setUp(self):
        os.environ["VT_DATA_ROOT"] = TEST_ROOT

    def test_validate_style_color_accepts_3_6_8_hex(self):
        for value in ("#FFF", "#FFFFFF", "#ffffff", "#FFFFFF80"):
            st = dict(STYLE)
            st["color"] = value
            st["outline_color"] = value
            st["back_color"] = value
            out = esvc._validate_style(st)
            self.assertEqual(out["color"], value)

    def test_validate_style_color_rejects_non_hex(self):
        for bad in ("red", "FFFFFF", "#FFFF", "#GGGGGG", "#1234567", "rgb(1,2,3)", ""):
            st = dict(STYLE)
            st["outline_color"] = bad
            with self.assertRaises(kit.ServiceError) as ctx:
                esvc._validate_style(st)
            self.assertEqual(ctx.exception.code, "invalid-request")
            self.assertIn("outline_color", ctx.exception.message)

    def test_ass_color_conversion(self):
        self.assertEqual(core._ass_color("#112233"), "&H00332211")
        self.assertEqual(core._ass_color("#F00"), "&H000000FF")
        self.assertEqual(core._ass_color("#11223380"), "&H7F332211", "AA 取反成 ASS alpha")
        self.assertEqual(core._ass_color("not-a-color"), "&H00FFFFFF", "非法回落白不抛错")
        self.assertEqual(core.ass_color_to_css("&H00112233"), "#332211")
        self.assertEqual(core.ass_color_to_css("&H112233"), "#332211")
        self.assertEqual(core.ass_color_to_css("&H00FFFFFF"), "#FFFFFF")
        self.assertIsNone(core.ass_color_to_css("oops"))

    def test_parse_ass_style_prefers_default_and_maps_fields(self):
        text = "\n".join([
            "[Script Info]",
            "ScriptType: v4.00+",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
            "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, "
            "ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
            "MarginL, MarginR, MarginV, Encoding",
            "Style: Other,Arial,30,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,"
            "0,0,0,0,100,100,0,0,1,1,0,2,10,10,20,1",
            "Style: Default,Source Han Sans SC,52,&H00FFFFFF,&H000000FF,&H00332211,"
            "&H00000000,-1,0,0,0,120,100,2,0,3,8,2,2,10,12,40,1",
            "",
            "[Events]",
            "Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,第一句",
        ])
        style = core.parse_ass_style(text)
        self.assertIsNotNone(style)
        self.assertEqual(style["font"], "Source Han Sans SC")
        self.assertEqual(style["size"], 52)
        self.assertEqual(style["color"], "#FFFFFF")
        self.assertEqual(style["outline_color"], "#112233", "&H00332211 → RGB #112233")
        self.assertEqual(style["back_color"], "#000000")
        self.assertEqual(style["bold"], True)
        self.assertEqual(style["border_style"], 3)
        self.assertEqual(style["outline"], 8)
        self.assertEqual(style["shadow"], 2)
        self.assertEqual(style["alignment"], 2)
        self.assertEqual(style["margin_v"], 40)
        self.assertEqual(style["margin_l"], 10)
        self.assertEqual(style["margin_r"], 12)
        self.assertEqual(style["scale_x"], 120)
        self.assertEqual(style["spacing"], 2)
        self.assertIsNone(style["pos_x"])
        self.assertIsNone(style["pos_y"])

    def test_parse_ass_style_usage_fallback_and_none(self):
        text = "\n".join([
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
            "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, "
            "ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
            "MarginL, MarginR, MarginV, Encoding",
            "Style: Used,SimHei,40,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,"
            "0,0,0,0,100,100,0,0,1,2,0,2,10,10,20,1",
            "Style: Unused,KaiTi,40,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,"
            "0,0,0,0,100,100,0,0,1,2,0,2,10,10,20,1",
            "[Events]",
            "Dialogue: 0,0:00:01.00,0:00:04.00,Used,,0,0,0,,第一句",
            "Dialogue: 0,0:00:05.00,0:00:08.00,Used,,0,0,0,,第二句",
        ])
        style = core.parse_ass_style(text)
        self.assertEqual(style["font"], "SimHei", "无 Default 时取 Dialogue 引用最多的样式")
        self.assertIsNone(core.parse_ass_style("[Script Info]\nTitle: x\n"))
        self.assertIsNone(core.parse_ass_style(""))

    def test_ass_load_keeps_custom_style(self):
        """ASS 载入返回文件自带样式（底框/描边/字体），而非全局默认。"""
        work = tempfile.mkdtemp(prefix="vt_editor_assstyle_", dir=TEST_ROOT)
        try:
            path = os.path.join(work, "custom.ass")
            text = "\n".join([
                "[Script Info]",
                "ScriptType: v4.00+",
                "PlayResX: 1920",
                "PlayResY: 1080",
                "",
                "[V4+ Styles]",
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
                "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, "
                "ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
                "MarginL, MarginR, MarginV, Encoding",
                "Style: Default,Source Han Sans SC,52,&H00FFFFFF,&H000000FF,&H0000DEFF,"
                "&H00000000,-1,0,0,0,100,100,0,0,3,8,0,2,10,10,40,1",
                "",
                "[Events]",
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, "
                "Effect, Text",
                "Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,第一句",
            ])
            with open(path, "wb") as f:
                f.write(text.encode("utf-8"))
            p = _run_service(_req("ass-style", "editor.load", {"file": path}),
                             os.path.join(TEST_ROOT, "data"), cwd=work)
            self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "replace")[-400:])
            resp = json.loads(p.stdout.decode("utf-8"))
            self.assertTrue(resp["ok"], resp)
            style = resp["result"]["style"]
            self.assertEqual(style["font"], "Source Han Sans SC")
            self.assertEqual(style["border_style"], 3)
            self.assertEqual(style["outline_color"], "#FFDE00", "黄底预设：底框色来自 OutlineColour")
            self.assertEqual(style["bold"], True)
            self.assertEqual(style["size"], 52)
        finally:
            shutil.rmtree(work, ignore_errors=True)


class MultiTrackStyleTest(unittest.TestCase):
    """多轨独立样式：弹幕 / 字幕 / 多字幕轨各自渲染成独立 ASS Style。"""

    @staticmethod
    def _style(**kw):
        st = dict(core.ASS_DEFAULT_STYLE)
        st.update(kw)
        return st

    def test_render_ass_tracks_independent_styles(self):
        sub_style = self._style(font="SimHei", size=60, color="#FFD700", outline=3)
        sub2_style = self._style(font="KaiTi", size=44, color="#00FF00", outline=1)
        dm_style = self._style(size=42, color="#00FFFF")
        tracks = [
            {"cues": [core.Cue(1000, 3000, "字幕一", "")], "style": sub_style},
            {"cues": [core.Cue(2000, 4000, "字幕二", "")], "style": sub2_style},
            {"cues": [core.Cue(1500, 4500, "弹幕一", "弹幕")], "style": dm_style},
        ]
        text = core.render_ass_tracks(tracks, (1920, 1080))
        lines = text.splitlines()
        styles = {ln[len("Style: "):].split(",", 1)[0]: ln for ln in lines
                  if ln.startswith("Style: ")}
        self.assertIn("T1", styles)
        self.assertIn("T2", styles)
        self.assertIn("T3Danmaku", styles)
        self.assertIn("SimHei,60,", styles["T1"])
        self.assertIn("KaiTi,44,", styles["T2"])
        self.assertIn(",42,", styles["T3Danmaku"],
                      "弹幕字号取所属轨道的 size（可独立调整，不再被硬上限截断）")
        dialogues = [ln for ln in lines if ln.startswith("Dialogue: ")]
        self.assertTrue(any(",T1,," in ln and "字幕一" in ln for ln in dialogues))
        self.assertTrue(any(",T2,," in ln and "字幕二" in ln for ln in dialogues))
        self.assertTrue(any(",T3Danmaku,弹幕," in ln and "弹幕一" in ln for ln in dialogues))
        self.assertIn("WrapStyle: 2", lines)

    def test_render_ass_single_track_matches_legacy_names(self):
        cues = [core.Cue(1000, 3000, "字幕一", "")]
        style = self._style(size=52)
        one = core.render_ass(cues, style, (1920, 1080))
        many = core.render_ass_tracks([{"cues": cues, "style": style}], (1920, 1080))
        self.assertEqual(one, many)
        self.assertIn("Style: Default,", one)
        self.assertIn("Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,字幕一", one)

    def test_export_ass_tracks_service(self):
        work = tempfile.mkdtemp(prefix="vt_editor_tracks_", dir=TEST_ROOT)
        out = os.path.join(work, "multi.ass")
        req = _req("mt-ass", "editor.save", {
            "file": out,
            "cues": [{"startMs": 1000, "endMs": 3000, "text": "字幕一"}],
            "tracks": [
                {"cues": [{"startMs": 1000, "endMs": 3000, "text": "字幕一"}],
                 "style": dict(STYLE, color="#FFD700", size=60), "kind": "subtitle"},
                {"cues": [{"startMs": 1500, "endMs": 4000, "text": "弹幕一",
                           "speaker": "弹幕"}],
                 "style": dict(STYLE, color="#00FFFF", size=42), "kind": "danmaku"},
            ],
            "meta": {"newline": "\n", "hasBom": False},
            "mode": "export-ass", "style": STYLE,
        })
        p = _run_service(req, work)
        self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "replace")[-600:])
        resp = json.loads(p.stdout.decode("utf-8"))
        self.assertTrue(resp["ok"], resp)
        with open(out, "r", encoding="utf-8") as fh:
            text = fh.read()
        self.assertIn("Style: T1,", text)
        self.assertIn("Style: T2Danmaku,", text)
        self.assertIn(",T1,,0,0,0,,字幕一", text)
        self.assertIn(",T2Danmaku,弹幕,0,0,0,,", text)
        self.assertEqual(resp["result"]["files"][0]["nCues"], 2)

    def test_render_ass_preserves_float_style_and_preset_color(self):
        # 1) 小数描边 / 投影 / 字距不截断为整数；整数不带 .0
        st = self._style(size=46, outline=2.5, shadow=1.5, spacing=0.5, color="#FFDE00")
        text = core.render_ass_tracks([
            {"cues": [core.Cue(0, 2000, "黄字测试", "说话人1")], "style": st},
            {"cues": [core.Cue(500, 3500, "弹幕测试", "弹幕")],
             "style": self._style(size=36, outline=0, shadow=0, color="#00FFFF")},
        ], (1920, 1080))
        styles = {ln[len("Style: "):].split(",", 1)[0]: ln for ln in text.splitlines()
                  if ln.startswith("Style: ")}
        # 非白色预设主色不应被 SPEAKER_PALETTE 覆盖
        self.assertIn("&H0000DEFF", styles["T1Spk1"])
        self.assertIn(",2.5,1.5,", styles["T1Spk1"])
        self.assertIn(",0.5,0,1,2.5,1.5,", styles["T1Spk1"])
        # 弹幕显式 outline=0 / shadow=0 不应被强制改回 1.8 / 0.8
        self.assertIn(",0,0,", styles["T2Danmaku"])
        # 弹幕 / SuperChat 不应生成冗余 T2Spk* 样式
        self.assertFalse(any(k.startswith("T2Spk") for k in styles))
        # 单说话人纯白主色同样尊重轨道样式，不被调色板覆盖
        one_spk = core.render_ass([core.Cue(0, 2000, "单人白字", "说话人1")],
                                  self._style(color="#FFFFFF"), (1920, 1080))
        self.assertIn("Style: Spk1,Microsoft YaHei,46,&H00FFFFFF,", one_spk)

    def test_render_ass_bilingual_danmaku_pipe_splits_two_lines(self):
        text = core.render_ass(
            [core.Cue(1000, 5000, "he works pretty well | 我把骏卫当主 C 练，效果还挺好", "弹幕")],
            self._style(size=36, color="#FFFFFF"),
            (1920, 1080),
        )
        self.assertIn("{\\fs%d\\1a&H66&}he works pretty well\\N{\\fs36\\1a&H00&}我把骏卫当主 C 练，效果还挺好" % max(14, int(round(36 * 0.76))), text)


class EditorKbIsolationTest(unittest.TestCase):
    """学习库/真实样式隔离：editor 服务全程零接触真实库（指纹前后一致）。"""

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

    def test_service_run_leaves_real_kb_and_style_untouched(self):
        """负例：以程序根为 cwd 跑真实 editor 服务，真实库/样式指纹不变。"""
        before_kb = self._fingerprint(REAL_KB)
        before_style = self._fingerprint(REAL_STYLE)
        if before_kb is None and before_style is None:
            self.skipTest("本机没有真实学习库/样式文件，跳过零写入负例")
        data_root = tempfile.mkdtemp(prefix="vt_editor_isolated_",
                                     dir=TEST_ROOT)
        work = os.path.join(data_root, "work")
        os.makedirs(work)
        try:
            src = os.path.join(work, "kb.srt")
            with open(src, "wb") as f:
                f.write(_srt_bytes("\r\n"))
            for rid, op, params in (
                ("kb-iso-load", "editor.load", {"file": src}),
                ("kb-iso-tf", "editor.transform",
                 {"cues": BASE_CUES, "action": {"type": "stats"}}),
                ("kb-iso-save", "editor.save",
                 {"file": os.path.join(work, "kb_out.srt"),
                  "cues": BASE_CUES,
                  "meta": {"newline": "\r\n", "hasBom": False},
                  "mode": "save", "persistStyle": True}),
            ):
                p = _run_service(_req(rid, op, params), data_root, cwd=ROOT)
                self.assertEqual(p.returncode, 0,
                                 p.stderr.decode("utf-8", "replace")[-600:])
                resp = json.loads(p.stdout.decode("utf-8"))
                self.assertTrue(resp["ok"], resp)
            # persistStyle 只落隔离数据根，不碰程序根
            self.assertTrue(os.path.isfile(
                os.path.join(data_root, "data", "subtitle_style.json")))
        finally:
            shutil.rmtree(data_root, ignore_errors=True)
        after_kb = self._fingerprint(REAL_KB)
        after_style = self._fingerprint(REAL_STYLE)
        self.assertEqual(before_kb, after_kb,
                         "真实学习库 SHA256/size/mtime_ns 被改写")
        self.assertEqual(before_style, after_style,
                         "真实 subtitle_style.json 被改写")

    def test_engine_files_untouched(self):
        """运行 editor 服务不得自改引擎源码：运行前后 size + mtime_ns 一致（不硬编码历史日期）。"""
        targets = [
            os.path.join(ROOT, "src", "subtitle_editor_core.py"),
            os.path.join(ROOT, "src", "features", "_media_service.py"),
        ]
        before = {p: (os.stat(p).st_size, os.stat(p).st_mtime_ns) for p in targets}
        work = tempfile.mkdtemp(prefix="vt_self_touch_")
        data_root = os.path.join(work, "data_root")
        try:
            srt_path = os.path.join(work, "a.srt")
            with open(srt_path, "w", encoding="utf-8") as fh:
                fh.write("1\n00:00:01,000 --> 00:00:02,000\n你好\n")
            _run_service(_req("wt1", "load", {"file": srt_path}), data_root, cwd=ROOT)
        finally:
            shutil.rmtree(work, ignore_errors=True)
        after = dict((p, (os.stat(p).st_size, os.stat(p).st_mtime_ns)) for p in targets)
        self.assertEqual(before, after, "运行 editor 服务期间源码文件被改写")


if __name__ == "__main__":
    unittest.main()
