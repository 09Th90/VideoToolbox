# -*- coding: utf-8 -*-
"""离线 ASR Agent（20 节点）单元测试 + 端到端（假适配器，零网络）。

运行：
    cd engine && tools\\python\\python.exe -m unittest tests.test_asr_agent -v

不依赖真实 ASR 模型与云端服务：
- 合成 16k 单声道 PCM / WAV（类人声谐波串、白噪、静音）驱动预筛与切片；
- 调度/仲裁/声纹/原型更新全部用假适配器、假编码器；
- 端到端用真实 ffmpeg 解 WAV → 切片 → 预筛 → 调度 → 断句 → 落盘。
"""
from __future__ import annotations

import json
import math
import os
import shutil
import sys
import tempfile
import threading
import unittest
import wave
from unittest import mock

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg.exe")
if SRC not in sys.path:
    sys.path.insert(0, SRC)

from features.transcribe.agent import adapters as A  # noqa: E402
from features.transcribe.agent import arbiter, audio, contracts, disagree  # noqa: E402
from features.transcribe.agent import hotwords, ledger, lid, orchestrator  # noqa: E402
from features.transcribe.agent import paths as apaths  # noqa: E402
from features.transcribe.agent import prefilter, prototype_update, scheduler  # noqa: E402
from features.transcribe.agent import sop, splitter, tracks  # noqa: E402
from features.transcribe.agent import voiceprint_stream as vps  # noqa: E402

SR = 16000


# ---------------------------------------------------------------- 合成信号
def voicelike(sec, sr=SR, f0=200.0):
    """谐波衰减串：能量集中在 formant 区，4k-8k 几乎为零 → 命中人声门控。"""
    t = np.arange(int(sec * sr), dtype=np.float32) / sr
    sig = np.zeros_like(t)
    for k in range(1, 7):
        sig += (1.0 / k) * np.sin(2 * np.pi * f0 * k * t)
    sig /= max(1e-6, float(np.abs(sig).max())) * 1.2
    return sig.astype(np.float32)


def silence(sec, sr=SR):
    return np.zeros(int(sec * sr), dtype=np.float32)


def whitenoise(sec, sr=SR, seed=7):
    rng = np.random.default_rng(seed)
    return (rng.normal(0, 0.2, int(sec * sr)).astype(np.float32))


def write_wav(path, samples, sr=SR):
    pcm = (np.clip(samples, -1, 1) * 32767.0).astype("<i2").tobytes()
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm)


# ---------------------------------------------------------------- 假适配器
class FakeAdapter:
    def __init__(self, engine="local", name="fake-a", script=None, fail=None,
                 lang_probs=None):
        self.engine = engine
        self.model_name = name
        self.engine_fp = "%s:%s" % (engine, name)
        self.fail = fail
        self.script = script
        self.lang_probs = lang_probs if lang_probs is not None else {"en": 0.95}
        self.calls = 0
        self.prompts = []
        self.languages = []

    def transcribe_chunk(self, chunk, prompt="", language=None):
        self.calls += 1
        self.prompts.append(prompt)
        self.languages.append(language)
        if self.fail is not None:
            exc = self.fail
            if isinstance(exc, list):
                exc = exc[min(self.calls - 1, len(exc) - 1)]
            if exc is not None:
                raise exc
        segs = self.script(chunk) if self.script else default_segments(chunk)
        return A.build_chunk_result(chunk, self.engine, self.model_name, segs,
                                    lang_probs=self.lang_probs, latency_ms=3)


def default_segments(chunk, text="Hello world."):
    dur = int(float(chunk.get("durationSec") or 1.0) * 1000)
    return [A.make_segment(0, min(dur, 2000), text)]


def mkseg(start, end, text, flags=None, avg_logprob=-0.2, no_speech_prob=0.02, words=None,
          lang=None):
    """测试用段：默认正常置信度；显式 flags 覆盖自动判定（如强制造低置信/幻觉）。"""
    seg = A.make_segment(start, end, text, words, avg_logprob, no_speech_prob, lang)
    if flags is not None:
        seg["flags"] = list(flags)
    return seg


class FakeEncoder:
    """按输入均值返回固定方向向量（确定性，不加载任何模型）。"""

    def __init__(self, vec=None):
        self.vec = np.asarray(vec if vec is not None else [1, 0, 0, 0], dtype=np.float32)

    def embed(self, samples, sample_rate=SR):
        a = np.asarray(samples, dtype=np.float32).reshape(-1)
        if a.size < int(0.1 * sample_rate):
            raise ValueError("too short")
        return self.vec.copy()


# ---------------------------------------------------------------- 测试基类
class _TmpDataRoot(unittest.TestCase):
    def setUp(self):
        self._old_env = {k: os.environ.get(k) for k in
                         ("VT_DATA_ROOT", "VT_ASR_AGENT_ENGINE", "VT_NO_VP_SYNC")}
        self.tmp = tempfile.mkdtemp(prefix="vt_asr_agent_test_")
        os.environ["VT_DATA_ROOT"] = self.tmp
        os.environ["VT_NO_VP_SYNC"] = "1"
        os.environ.pop("VT_ASR_AGENT_ENGINE", None)

    def tearDown(self):
        for k, v in self._old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)


# ================================================================ 契约
class ContractsTest(_TmpDataRoot):
    def test_validate_and_resolve_strategy(self):
        self.assertEqual(contracts.validate_strategy(None), {})
        self.assertEqual(contracts.validate_strategy({}), {})
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_strategy({"engine": "bogus"})
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_strategy({"unknownKey": 1})
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_strategy({"budget": {"maxCloudRatio": 1.5}})
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_strategy({"budget": {"nope": 1}})
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_strategy({"voiceprint": {"templates": []}})
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_strategy(
                {"voiceprint": {"templates": ["主播"], "threshold": 0.4, "low": 0.6}})

        res = contracts.resolve_strategy({"engine": "agent"}, work_id="w1")
        self.assertEqual(res["engine"], "agent")
        self.assertEqual(res["workId"], "w1")
        self.assertEqual(res["topology"], "cascade")
        self.assertEqual(res["budget"]["maxCloudRatio"], 0.3)
        self.assertEqual(res["budget"]["maxArbitratePerChunk"], 1)
        self.assertIsNone(res["hotwords"])

    def test_default_engine_agent_then_env_and_file(self):
        # P4 完整验收后：代码默认就是新链路 agent；legacy 只作内部回退（env / asr_agent.json）
        self.assertEqual(apaths.default_engine(), "agent")
        os.environ["VT_ASR_AGENT_ENGINE"] = "legacy"
        self.assertEqual(apaths.default_engine(), "legacy")
        os.environ.pop("VT_ASR_AGENT_ENGINE")
        os.makedirs(os.path.dirname(apaths.config_path()), exist_ok=True)
        with open(apaths.config_path(), "w", encoding="utf-8") as fh:
            json.dump({"engine": "legacy"}, fh)
        self.assertEqual(apaths.default_engine(), "legacy")
        os.remove(apaths.config_path())
        self.assertEqual(apaths.default_engine(), "agent")
        self.assertEqual(contracts.resolve_strategy(None)["engine"], "agent")
        # 显式 strategy.engine=legacy 仍可回退旧链
        self.assertEqual(contracts.resolve_strategy({"engine": "legacy"})["engine"], "legacy")

    def test_chunk_result_and_row_validation(self):
        chunk = {"chunkId": "c0000", "hash": "a" * 40}
        rec = A.build_chunk_result(chunk, "local", "m", [A.make_segment(0, 1000, "hi")])
        self.assertTrue(contracts.validate_chunk_result(rec))
        bad = dict(rec, hash="not-a-sha1")
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_chunk_result(bad)
        row = {"schemaVersion": 1, "id": 1, "startMs": 0, "endMs": 900,
               "text": "hello", "chunkId": "c0000"}
        self.assertTrue(contracts.validate_subtitle_row(row))
        with self.assertRaises(contracts.StrategyError):
            contracts.validate_subtitle_row(dict(row, text="   "))

    def test_jsonl_atomic_roundtrip(self):
        p = os.path.join(self.tmp, "x.jsonl")
        rows = [{"a": 1, "t": "中文"}, {"a": 2, "t": "ok"}]
        contracts.write_jsonl_atomic(p, rows)
        self.assertEqual(contracts.read_jsonl(p), rows)
        self.assertFalse(os.path.exists(p + ".tmp.%d" % os.getpid()))


# ================================================================ 节点 2 / 3
class AudioAndPrefilterTest(unittest.TestCase):
    def test_split_chunks_bounds_silence_and_hash(self):
        # 60s：每 10s 末尾有 0.8s 静音谷
        parts = []
        for _ in range(6):
            parts.append(voicelike(9.2))
            parts.append(silence(0.8))
        pcm = np.concatenate(parts)
        chunks = audio.split_chunks(pcm)
        self.assertGreaterEqual(len(chunks), 3)
        self.assertEqual(chunks[0]["chunkId"], "c0000")
        self.assertEqual(chunks[0]["startSample"], 0)
        self.assertEqual(chunks[-1]["endSample"], len(pcm))
        for a, b in zip(chunks, chunks[1:]):
            self.assertEqual(a["endSample"], b["startSample"])
        for c in chunks:
            self.assertLessEqual(c["durationSec"], 25.0 + 3.5)
            self.assertRegex(c["hash"], r"^[0-9a-f]{40}$")
            self.assertEqual(c["hash"], audio.pcm_hash(c["pcm"]))
        # 优先切在静音谷：第一刀落在第一个静音段附近（9.2s~10s）
        self.assertGreater(chunks[0]["durationSec"], 8.0)
        self.assertLess(chunks[0]["durationSec"], 22.0)
        # 同 PCM 同 hash；改样本即变
        self.assertEqual(audio.split_chunks(pcm)[0]["hash"], chunks[0]["hash"])
        pcm2 = pcm.copy()
        pcm2[100] += 0.05
        self.assertNotEqual(audio.split_chunks(pcm2)[0]["hash"], chunks[0]["hash"])

    def test_split_chunks_short_audio_single(self):
        chunks = audio.split_chunks(voicelike(5))
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0]["chunkId"], "c0000")
        self.assertAlmostEqual(chunks[0]["durationSec"], 5.0, places=2)

    def test_wav_bytes_header(self):
        b = audio.pcm_to_wav_bytes(voicelike(1))
        self.assertTrue(b.startswith(b"RIFF"))
        self.assertEqual(b[8:12], b"WAVE")

    def test_prefilter_kinds(self):
        self.assertEqual(prefilter.classify_chunk(silence(3))["kind"], "silence")
        bgm = prefilter.classify_chunk(whitenoise(3))
        self.assertEqual(bgm["kind"], "bgm", bgm)
        sp = prefilter.classify_chunk(voicelike(3))
        self.assertEqual(sp["kind"], "speech", sp)
        mixed = np.concatenate([voicelike(2), whitenoise(2)])
        ov = prefilter.classify_chunk(mixed)
        self.assertEqual(ov["kind"], "overlap", ov)
        self.assertFalse(prefilter.should_transcribe({"kind": "bgm"}))
        self.assertTrue(prefilter.should_transcribe({"kind": "speech"}))


# ================================================================ 节点 5 / 6
class LidAndHotwordsTest(unittest.TestCase):
    def test_lid(self):
        self.assertEqual(lid.detect_lang("Hello world, this is a test.")["lang"], "en")
        self.assertEqual(lid.detect_lang("今天天气真不错，我们去公园散步吧")["lang"], "zh")
        self.assertEqual(lid.detect_lang("こんにちは、今日はいい天気ですね")["lang"], "ja")
        self.assertEqual(lid.detect_lang("안녕하세요 오늘 날씨가 좋네요")["lang"], "ko")
        mixed = lid.detect_lang("Hello world 今天天气不错")
        self.assertEqual(mixed["lang"], "en")
        self.assertTrue(mixed["mixed"])
        self.assertEqual(lid.normalize_lang("zh-CN"), "zh")
        self.assertEqual(lid.normalize_lang("auto"), None)
        self.assertEqual(lid.normalize_lang("日本語"), "ja")

    def test_hotwords_file_override_prompt_and_rules(self):
        p = apaths.hotwords_path("work1")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as fh:
            json.dump({"terms": ["鸣潮", "战双帕弥什"], "weight": 1.0,
                       "aliases": {"鸣潮": ["明潮"]},
                       "replacements": {"帕弥什": "帕弥什"}}, fh, ensure_ascii=False)
        hw = hotwords.resolve_hotwords("work1", {"terms": ["今州"], "weight": 1.8})
        self.assertIn("鸣潮", hw["terms"])
        self.assertIn("今州", hw["terms"])
        self.assertEqual(hw["weight"], 1.8)
        prompt = hotwords.build_initial_prompt(hw)
        self.assertIn("鸣潮", prompt)
        self.assertIn("必须按原样准确转写", prompt)
        text, hits = hotwords.apply_post_rules("我记得明潮的剧情", hw)
        self.assertEqual(text, "我记得鸣潮的剧情")
        self.assertEqual(hits[0]["from"], "明潮")
        self.assertEqual(hotwords.find_terms("鸣潮和今州", hw["terms"]), ["鸣潮", "今州"])
        self.assertEqual(hotwords.build_initial_prompt({"terms": []}), "")


# ================================================================ 节点 8 / 10 / 11 / 12
class ArbitrationTest(unittest.TestCase):
    def test_sop(self):
        a = {"text": "Hello world.", "confidence": 0.8, "flags": []}
        b = {"text": "hello world", "confidence": 0.9, "flags": []}
        d = sop.arbitrate_span("en", a, b)
        self.assertEqual(d["action"], "keep")
        self.assertEqual(d["reason"], "agree")
        hal = {"text": "请不吝点赞 订阅 转发", "confidence": 0.9, "flags": ["hallucination"]}
        ok = {"text": "真正的台词", "confidence": 0.6, "flags": []}
        self.assertEqual(sop.arbitrate_span("zh", hal, ok)["action"], "replace")
        self.assertEqual(sop.arbitrate_span("zh", hal, hal)["action"], "drop")
        # 热词命中优先
        d = sop.arbitrate_span("zh", {"text": "明潮真好玩", "confidence": 0.99, "flags": []},
                               {"text": "鸣潮真好玩", "confidence": 0.6, "flags": []},
                               terms=["鸣潮"])
        self.assertEqual(d["action"], "replace")
        self.assertEqual(d["reason"], "hotword")
        # en 完整句优先
        d = sop.arbitrate_span("en", {"text": "This is a long sentence without end",
                                      "confidence": 0.9, "flags": []},
                               {"text": "This is a long sentence.", "confidence": 0.6,
                                "flags": []})
        self.assertEqual(d["action"], "replace")
        self.assertEqual(d["reason"], "en_completeness")
        # consensus 需要置信度领先 margin
        d = sop.arbitrate_span("en", {"text": "One two three four.", "confidence": 0.7, "flags": []},
                               {"text": "One two three five.", "confidence": 0.72, "flags": []},
                               topology="consensus")
        self.assertEqual(d["action"], "keep")
        d = sop.arbitrate_span("en", {"text": "One two three four.", "confidence": 0.7, "flags": []},
                               {"text": "One two three five.", "confidence": 0.9, "flags": []},
                               topology="consensus")
        self.assertEqual(d["action"], "replace")
        # zh 信息量优先
        d = sop.arbitrate_span("zh", {"text": "我们走吧", "confidence": 0.9, "flags": []},
                               {"text": "我们走吧，时间不早了", "confidence": 0.5, "flags": []})
        self.assertEqual(d["action"], "replace")
        self.assertEqual(d["reason"], "cjk_info")

    def test_disagree_spans_and_severity(self):
        res = A.build_chunk_result({"chunkId": "c0000", "hash": "a" * 40}, "local", "m", [
            mkseg(0, 1000, "正常的一句话", avg_logprob=-0.2, no_speech_prob=0.05),
            mkseg(1000, 2000, "低置信句子", ["low_confidence"]),
            mkseg(2000, 3000, "请不吝点赞 订阅 转发", ["hallucination"]),
        ])
        out = disagree.detect_spans(res, lang="zh")
        self.assertTrue(out["needs_b"])
        self.assertEqual([s["reason"] for s in out["spans"]], ["hallucination", "low_confidence"])
        clean = A.build_chunk_result({"chunkId": "c0001", "hash": "b" * 40}, "local", "m", [
            mkseg(0, 1000, "普通的一句话", avg_logprob=-0.2)])
        self.assertFalse(disagree.detect_spans(clean, lang="zh")["needs_b"])
        self.assertTrue(disagree.detect_spans(clean, lang="zh", track="PLOT")["needs_b"])

    def test_arbiter_sparse_budget(self):
        cid = {"chunkId": "c0000", "hash": "a" * 40}
        res_a = A.build_chunk_result(cid, "local", "A", [
            mkseg(0, 1000, "第一句低置信", ["low_confidence"]),
            mkseg(1000, 2000, "第二句正常文本", avg_logprob=-0.2),
            mkseg(2000, 3000, "第三句低置信", ["low_confidence"]),
        ])
        res_b = A.build_chunk_result(cid, "cloud", "B", [
            mkseg(0, 1000, "第一句低置信版本更完整版", avg_logprob=-0.1),
            mkseg(1000, 2000, "第二句不应该被改", avg_logprob=-0.1),
            mkseg(2000, 3000, "第三句低置信版本更完整版", avg_logprob=-0.1),
        ])
        patched = arbiter.arbitrate_chunk(res_a, res_b, lang="zh", max_spans=1,
                                          engine_b="cloud:B")
        self.assertEqual(len(patched["segments"]), 3)
        self.assertEqual(patched["segments"][1]["text"], "第二句正常文本")   # 未触发句不动
        self.assertTrue(any(p["action"] == "skipped" and p["reason"] == "budget"
                            for p in patched["patches"]))
        actions = [p["action"] for p in patched["patches"]]
        self.assertIn("replace", actions)
        self.assertEqual(res_a["patches"], [])                                # 原结果不被原地改
        changed = [s for s in patched["segments"] if "patched" in (s.get("flags") or [])]
        self.assertEqual(len(changed), 1)
        # 幻觉句：两边都幻觉 → drop
        res_a2 = A.build_chunk_result(cid, "local", "A", [
            mkseg(0, 1000, "请不吝点赞 订阅 转发", ["hallucination"])])
        res_b2 = A.build_chunk_result(cid, "cloud", "B", [
            mkseg(0, 1000, "请不吝点赞 订阅 转发", ["hallucination"])])
        out = arbiter.arbitrate_chunk(res_a2, res_b2, lang="zh", max_spans=1)
        self.assertEqual(out["segments"], [])
        self.assertEqual(out["patches"][0]["action"], "drop")

    def test_splitter_words_and_plain(self):
        words = [
            {"text": " The", "startMs": 0, "endMs": 300},
            {"text": " quick", "startMs": 300, "endMs": 700},
            {"text": " brown", "startMs": 700, "endMs": 1100},
            {"text": " fox", "startMs": 1100, "endMs": 1400},
            {"text": " jumps", "startMs": 1400, "endMs": 1850},
            {"text": " over", "startMs": 1850, "endMs": 2250},
            {"text": " the", "startMs": 2250, "endMs": 2500},
            {"text": " lazy", "startMs": 2500, "endMs": 2850},
            {"text": " dog.", "startMs": 2850, "endMs": 3250},
            {"text": " Another", "startMs": 4050, "endMs": 4550},
            {"text": " sentence.", "startMs": 4550, "endMs": 5150},
        ]
        seg = {"startMs": 0, "endMs": 5150, "text": "The quick brown fox jumps over the lazy dog. Another sentence.",
               "words": words}
        rows = splitter.split_segments([seg], lang="en", offset_ms=10000)
        self.assertEqual(len(rows), 2, rows)
        self.assertTrue(rows[0]["text"].startswith("The quick"))
        self.assertTrue(rows[0]["text"].endswith("dog."))
        self.assertEqual(rows[1]["startMs"], 14050)
        self.assertEqual(rows[0]["startMs"], 10000)
        for r in rows:
            self.assertLessEqual(len("".join(r["text"].split())), 43)
            self.assertNotIn("the", r["text"].split()[-1].lower().strip("."))  # 不在冠词处断
        # 无词级时间戳兜底（中文按字符上限切）
        long_zh = {"startMs": 0, "endMs": 6000,
                   "text": "今天天气真不错。我们去公园散步吧，顺便买点水果回家吃。晚上还要一起看电影呢！"}
        rows_zh = splitter.split_segments([long_zh], lang="zh")
        self.assertGreaterEqual(len(rows_zh), 2)
        for r in rows_zh:
            self.assertLessEqual(len("".join(r["text"].split())), 17)
            self.assertGreater(r["endMs"], r["startMs"])


# ================================================================ 节点 4 / 20
class SchedulerTest(_TmpDataRoot):
    def _chunks(self, n, dur=5.0, kind="speech"):
        pcm = voicelike(dur) if kind == "speech" else whitenoise(dur)
        out = []
        for i in range(n):
            p = pcm if i == 0 else (voicelike(dur) + np.float32(0.0001 * i)).astype(np.float32)
            out.append({
                "chunkId": "c%04d" % i, "index": i, "startMs": int(i * dur * 1000),
                "endMs": int((i + 1) * dur * 1000), "durationSec": dur,
                "hash": audio.pcm_hash(p), "pcm": p,
                "prefilter": {"kind": kind, "speechRatio": 0.9, "overlapRatio": 0.0},
            })
        return out

    def test_prefilter_skip_and_cloud_ratio_budget(self):
        chunks = self._chunks(4)
        chunks.append({"chunkId": "c0004", "index": 4, "startMs": 20000, "endMs": 23000,
                       "durationSec": 3.0, "hash": "f" * 40, "pcm": silence(3.0),
                       "prefilter": {"kind": "silence", "speechRatio": 0.0, "overlapRatio": 0.0}})
        local, cloud = FakeAdapter("local", "L"), FakeAdapter("cloud", "C")
        cache = {}
        led = ledger.Ledger("r1", cache=cache, path=os.path.join(self.tmp, "ledger.jsonl"))
        sch = scheduler.Scheduler(local=local, cloud=cloud, ledger=led,
                                  budget={"maxCloudRatio": 0.25, "localConcurrency": 2,
                                          "cloudConcurrency": 2})
        out = sch.run(chunks)
        self.assertEqual(out["stats"]["skippedChunks"], 1)
        self.assertIn("c0004", out["skipped"])
        self.assertEqual(cloud.calls, 1)       # floor(0.25 * 4) = 1
        self.assertEqual(local.calls, 3)
        self.assertEqual(out["stats"]["cloudChunks"], 1)
        self.assertEqual(out["stats"]["localChunks"], 3)
        self.assertAlmostEqual(out["stats"]["billableSeconds"], 5.0)
        self.assertAlmostEqual(out["stats"]["cloudRatio"], 0.25)
        # 账本：1 skipped + 4 miss
        entries = contracts.read_jsonl(os.path.join(self.tmp, "ledger.jsonl"))
        self.assertEqual(sum(1 for e in entries if e["status"] == "skipped"), 1)
        self.assertEqual(sum(1 for e in entries if e["status"] == "miss"), 4)
        # 第二次（同 cache）全部命中缓存，不再调用适配器
        local2, cloud2 = FakeAdapter("local", "L"), FakeAdapter("cloud", "C")
        out2 = scheduler.Scheduler(local=local2, cloud=cloud2, ledger=led,
                                   budget={"maxCloudRatio": 0.25}).run(chunks)
        self.assertEqual(local2.calls, 0)
        self.assertEqual(cloud2.calls, 0)
        self.assertEqual(out2["stats"]["cachedChunks"], 4)
        for rec in out2["results"].values():
            self.assertTrue(rec.get("fromCache"))

    def test_local_overflow_cloud_and_cloud_fallback_local(self):
        chunks = self._chunks(2)
        local = FakeAdapter("local", "L", fail=RuntimeError("CUDA out of memory"))
        cloud = FakeAdapter("cloud", "C")
        led = ledger.Ledger("r2", cache={}, path=os.path.join(self.tmp, "l2.jsonl"))
        out = scheduler.Scheduler(local=local, cloud=cloud, ledger=led,
                                  budget={"maxCloudRatio": 0.0}).run(chunks)
        self.assertIn("local-overflow-cloud", out["degraded"])
        self.assertEqual(out["stats"]["cloudChunks"], 2)
        self.assertEqual(out["stats"]["localChunks"], 0)
        self.assertFalse(out["failed"])

        chunks3 = self._chunks(2)
        local3 = FakeAdapter("local", "L3")
        cloud3 = FakeAdapter("cloud", "C3",
                             fail=RuntimeError("ASR 服务返回 HTTP 429：rate limit"))
        led3 = ledger.Ledger("r3", cache={}, path=os.path.join(self.tmp, "l3.jsonl"))
        out3 = scheduler.Scheduler(local=local3, cloud=cloud3, ledger=led3,
                                   budget={"maxCloudRatio": 1.0, "maxCloudRetries": 1},
                                   sleep_fn=lambda _s: None).run(chunks3)
        self.assertIn("cloud-fallback-local", out3["degraded"])
        self.assertEqual(out3["stats"]["localChunks"], 2)
        self.assertEqual(cloud3.calls, 4)      # 每块：1 次 + 重试 1 次
        self.assertEqual(local3.calls, 2)

    def test_all_failed_reported(self):
        chunks = self._chunks(1)
        local = FakeAdapter("local", "L", fail=RuntimeError("boom"))
        led = ledger.Ledger("r4", cache={}, path=os.path.join(self.tmp, "l4.jsonl"))
        out = scheduler.Scheduler(local=local, cloud=None, ledger=led).run(chunks)
        self.assertEqual(list(out["failed"]), ["c0000"])
        self.assertEqual(out["results"], {})

    def test_cloud_retry_backoff_jitter_and_retry_after(self):
        chunks = self._chunks(1)

        class RateLimited(RuntimeError):
            def __init__(self, msg, retry_after=None):
                super().__init__(msg)
                self.retry_after = retry_after

        # 429 连续 3 次后成功：等长抖动指数退避 1s→2s→4s（rand 固定 0.5 → 0.75/1.5/3.0）
        sleeps = []
        cloud = FakeAdapter("cloud", "C", fail=[
            RateLimited("HTTP 429"), RateLimited("HTTP 429"), RateLimited("HTTP 429"), None])
        out = scheduler.Scheduler(
            local=None, cloud=cloud, ledger=None,
            budget={"maxCloudRatio": 1.0, "maxCloudRetries": 3},
            sleep_fn=sleeps.append, rand_fn=lambda: 0.5, prefer="cloud").run(chunks)
        self.assertEqual(cloud.calls, 4)
        self.assertEqual(len(sleeps), 3)
        self.assertAlmostEqual(sleeps[0], 0.75)
        self.assertAlmostEqual(sleeps[1], 1.5)
        self.assertAlmostEqual(sleeps[2], 3.0)

        # 响应头 Retry-After 优先于退避
        sleeps2 = []
        cloud2 = FakeAdapter("cloud", "C2", fail=[RateLimited("HTTP 429", retry_after=3.0), None])
        scheduler.Scheduler(
            local=None, cloud=cloud2, ledger=None,
            budget={"maxCloudRatio": 1.0, "maxCloudRetries": 1},
            sleep_fn=sleeps2.append, rand_fn=lambda: 0.5, prefer="cloud").run(chunks)
        self.assertEqual(sleeps2, [3.0])

        # headers / response.headers 也能读出 Retry-After；HTTP-date 过期按 0 处理
        class HeaderErr(RuntimeError):
            def __init__(self, headers):
                super().__init__("HTTP 429")
                self.response = type("R", (), {"headers": headers})()

        self.assertEqual(A.retry_after_seconds(HeaderErr({"Retry-After": "2.5"})), 2.5)
        self.assertEqual(
            A.retry_after_seconds(HeaderErr({"Retry-After": "Wed, 21 Oct 2015 07:28:00 GMT"})),
            0.0)
        self.assertIsNone(A.retry_after_seconds(RuntimeError("HTTP 429")))


# ================================================================ 节点 13 / 14 / 15 / 18
class VoiceprintTracksPrototypeTest(_TmpDataRoot):
    def test_voiceprint_stream_host_and_other(self):
        chunks = []
        for i in range(2):
            p = voicelike(4.0) + np.float32(0.0001 * i)
            chunks.append({"chunkId": "c%04d" % i, "index": i, "startMs": i * 4000,
                           "endMs": (i + 1) * 4000, "durationSec": 4.0,
                           "hash": "a" * 40, "pcm": p,
                           "prefilter": {"kind": "speech"}})
        pcm = np.concatenate([c["pcm"] for c in chunks])
        tpl_host = [{"name": "主播", "embedding": [1, 0, 0, 0]}]
        res = vps.run_voiceprint_stream(pcm, chunks, tpl_host, encoder=FakeEncoder([1, 0, 0, 0]))
        self.assertIsNone(res["degraded"])
        self.assertEqual(res["threshold"], 0.55)
        for c in chunks:
            entry = res["chunks"][c["chunkId"]]
            self.assertEqual(entry["speakerId"], "host")
            self.assertAlmostEqual(entry["simScore"], 1.0, places=3)
            self.assertEqual(entry["cluster"], "c0")
        tpl_other = [{"name": "主播", "embedding": [-1, 0, 0, 0]}]
        res2 = vps.run_voiceprint_stream(pcm, chunks, tpl_other, encoder=FakeEncoder([1, 0, 0, 0]))
        for c in chunks:
            self.assertTrue(res2["chunks"][c["chunkId"]]["speakerId"].startswith("other:"))
        # 空模板 → 降级
        res3 = vps.run_voiceprint_stream(pcm, chunks, [], encoder=FakeEncoder())
        self.assertEqual(res3["degraded"], "no-voiceprint-templates")
        self.assertEqual(res3["chunks"], {})
        # bgm 块不参与声纹
        bg = {"chunkId": "c0002", "index": 2, "startMs": 8000, "endMs": 11000,
              "durationSec": 3.0, "hash": "b" * 40, "pcm": whitenoise(3.0),
              "prefilter": {"kind": "bgm"}}
        res4 = vps.run_voiceprint_stream(np.concatenate([pcm, bg["pcm"]]), chunks + [bg],
                                         tpl_host, encoder=FakeEncoder([1, 0, 0, 0]))
        self.assertNotIn("c0002", res4["chunks"])

    def test_tracks_and_aggregate(self):
        chunk = {"durationSec": 5.0, "prefilter": {"speechRatio": 0.9, "overlapRatio": 0.0}}
        segs_dense = [A.make_segment(0, 5000, "Today we are going to talk about this amazing game and its story.")]
        self.assertEqual(tracks.classify_chunk_track(chunk, segs_dense, ["host"], "en"),
                         "COMMENTARY")
        self.assertEqual(tracks.classify_chunk_track(chunk, segs_dense, ["host", "other:c1"], "en"),
                         "PLOT")
        quiet = {"durationSec": 20.0, "prefilter": {"speechRatio": 0.3, "overlapRatio": 0.0}}
        self.assertEqual(tracks.classify_chunk_track(quiet, [A.make_segment(0, 3000, "嗯。")],
                                                     ["host"], "zh"), "PLOT")
        rows = tracks.aggregate_chunks([
            {"chunkId": "c0001", "index": 1, "engine": "local", "track": "MIXED",
             "rows": [{"startMs": 6000, "endMs": 7000, "text": " second ", "lang": "en",
                       "flags": ["x"]}]},
            {"chunkId": "c0000", "index": 0, "engine": "local", "track": "COMMENTARY",
             "rows": [{"startMs": 100, "endMs": 900, "text": "first", "lang": "en",
                       "speakerId": "host", "simScore": 0.9, "cluster": "c0"}]},
        ])
        self.assertEqual([r["id"] for r in rows], [1, 2])
        self.assertEqual([r["text"] for r in rows], ["first", "second"])
        self.assertEqual(rows[0]["track"], "COMMENTARY")
        self.assertEqual(rows[0]["speakerId"], "host")
        self.assertEqual(tracks.track_summary(rows), {"PLOT": 0, "COMMENTARY": 1, "MIXED": 1})

    def test_prototype_update_gate_ema_revision(self):
        e0 = np.array([1.0, 0.0], dtype=np.float32)
        e1 = prototype_update.ema_update(e0, np.array([0.0, 1.0], dtype=np.float32), alpha=0.5)
        self.assertAlmostEqual(float(np.linalg.norm(e1)), 1.0, places=5)
        self.assertAlmostEqual(float(e1[0]), float(e1[1]), places=5)
        with self.assertRaises(ValueError):
            prototype_update.ema_update(e0, e1, alpha=0.0)
        tpl = {"name": "主播", "embedding": [1.0, 0.0],
               "path": os.path.join(self.tmp, "data", "voiceprint", "主播.json")}
        clip_ok = np.ones(int(SR * 3.2), dtype=np.float32) * 0.1
        clip_short = np.ones(int(SR * 1.0), dtype=np.float32) * 0.1
        clip_bad = np.ones(int(SR * 3.2), dtype=np.float32) * 0.2

        def gate(pcm, template, encoder=None):
            if float(np.mean(pcm)) > 0.15:
                return {"gate": "reject", "verdict": "risky", "warnings": ["bgm"]}
            return {"gate": "pass", "verdict": "clean", "warnings": []}

        hist_dir = os.path.join(self.tmp, "hist")
        res = prototype_update.update_prototype(
            tpl, [clip_ok, clip_short, clip_bad], encoder=FakeEncoder([0, 1, 0, 0]),
            alpha=0.15, gate_fn=gate, history_dir=hist_dir, persist=False)
        # FakeEncoder 是 4 维而模板 2 维 → dim_mismatch 拒绝；换匹配维度重测
        self.assertFalse(res["ok"])
        self.assertEqual(res["accepted"], 0)
        self.assertEqual(res["revision"], 0)
        self.assertEqual([g["gate"] for g in res["gates"]], ["reject", "reject", "reject"])

        res = prototype_update.update_prototype(
            tpl, [clip_ok, clip_short, clip_bad], encoder=FakeEncoder([0, 1]),
            alpha=0.15, gate_fn=gate, history_dir=hist_dir, persist=False)
        self.assertTrue(res["ok"])
        self.assertEqual(res["revision"], 1)
        self.assertEqual(res["accepted"], 1)
        self.assertEqual(res["rejected"], 2)
        self.assertEqual(len(res["prototypes"]), 1)
        self.assertTrue(os.path.isfile(res["history"]))
        snap = json.loads(open(res["history"], encoding="utf-8").read())
        self.assertEqual(snap["revision"], 1)
        self.assertEqual(len(snap["embedding"]), 2)
        # EMA：0.85*[1,0] + 0.15*[0,1] 归一化 → 第一维仍明显大于第二维
        self.assertGreater(snap["embedding"][0], snap["embedding"][1])
        # 第二次更新 → revision=2，多原型累加
        tpl2 = {"name": "主播", "embedding": snap["embedding"], "revision": 1,
                "prototypes": snap["prototypes"], "path": tpl["path"]}
        res2 = prototype_update.update_prototype(
            tpl2, [clip_ok], encoder=FakeEncoder([0, 1]), alpha=0.15, gate_fn=gate,
            history_dir=hist_dir, persist=False, max_prototypes=1)
        self.assertEqual(res2["revision"], 2)
        self.assertEqual(len(res2["prototypes"]), 1)     # 上限 1 → 只留最新
        self.assertEqual(res2["prototypes"][0]["revision"], 2)


# ================================================================ 端到端
class OrchestratorE2ETest(_TmpDataRoot):
    def _make_wav(self, seconds=8.0):
        src = os.path.join(self.tmp, "demo.wav")
        # 8s 连续类人声（预筛为 speech，单块 ≤ 25s）
        write_wav(src, voicelike(seconds))
        return src

    def _script_two_sentences(self, chunk):
        return [
            A.make_segment(0, 1500, "Hello there.", [
                {"text": "Hello", "startMs": 0, "endMs": 700, "confidence": 0.9},
                {"text": "there.", "startMs": 700, "endMs": 1500, "confidence": 0.9},
            ], avg_logprob=-0.2, no_speech_prob=0.02),
            A.make_segment(2000, 3500, "Welcome to the show.", [
                {"text": "Welcome", "startMs": 2000, "endMs": 2600, "confidence": 0.9},
                {"text": "to", "startMs": 2600, "endMs": 2800, "confidence": 0.9},
                {"text": "the", "startMs": 2800, "endMs": 3000, "confidence": 0.9},
                {"text": "show.", "startMs": 3000, "endMs": 3500, "confidence": 0.9},
            ], avg_logprob=-0.2, no_speech_prob=0.02),
        ]

    def test_end_to_end_agent_run_cache_and_artifacts(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        src = self._make_wav(8.0)
        out_srt = os.path.join(self.tmp, "out", "demo.srt")
        cache = {}
        local = FakeAdapter("local", "L", script=self._script_two_sentences)
        res = orchestrator.run_agent_transcribe(
            src, out_srt,
            strategy={"engine": "agent", "workId": "workE2E", "topology": "single",
                      "budget": {"maxCloudRatio": 0.0}},
            config=None, adapters={"local": local, "cloud": None, "modelB": None},
            ffmpeg=FFMPEG, cache=cache)
        self.assertTrue(res["ok"])
        self.assertEqual(local.calls, 1)
        self.assertTrue(os.path.isfile(out_srt))
        srt = open(out_srt, encoding="utf-8").read()
        self.assertIn("Hello there.", srt)
        self.assertIn("Welcome to the show.", srt)
        self.assertTrue(os.path.isfile(res["jsonl"]))
        self.assertTrue(os.path.isfile(res["bill"]))
        self.assertTrue(os.path.isfile(res["result"]))
        rows = contracts.read_jsonl(res["jsonl"])
        self.assertGreaterEqual(len(rows), 2)
        self.assertEqual([r["id"] for r in rows], list(range(1, len(rows) + 1)))
        self.assertEqual(rows[0]["text"], "Hello there.")
        self.assertEqual(rows[0]["chunkId"], "c0000")
        self.assertEqual(rows[0]["engine"], "local")
        self.assertIn(rows[0]["track"], tracks.TRACKS)
        # 产物契约：run 目录 + ledger
        rdir = apaths.run_dir(res["runId"])
        for name in ("checkpoint.json", "result.json", "subtitle.agent.jsonl",
                     "bill.json", os.path.join("chunks", "c0000.json")):
            self.assertTrue(os.path.isfile(os.path.join(rdir, name)), name)
        manifest = json.loads(open(res["result"], encoding="utf-8").read())
        self.assertEqual(manifest["status"], "done")
        self.assertEqual(manifest["rows"], len(rows))
        self.assertEqual(manifest["strategy"]["engine"], "agent")
        bill = json.loads(open(res["bill"], encoding="utf-8").read())
        self.assertEqual(bill["totals"]["localChunks"], 1)
        self.assertEqual(bill["totals"]["cloudChunks"], 0)
        self.assertEqual(bill["byEngine"]["local"]["chunks"], 1)
        self.assertEqual(bill["byNode"]["19"]["rows"], len(rows))
        entries = contracts.read_jsonl(apaths.ledger_path())
        self.assertTrue(any(e["runId"] == res["runId"] and e["status"] == "miss" for e in entries))

        # 第二次运行：缓存命中，0 次适配器调用；结果一致
        local2 = FakeAdapter("local", "L", script=self._script_two_sentences)
        res2 = orchestrator.run_agent_transcribe(
            src, out_srt,
            strategy={"engine": "agent", "workId": "workE2E", "topology": "single",
                      "budget": {"maxCloudRatio": 0.0}},
            config=None, adapters={"local": local2, "cloud": None, "modelB": None},
            ffmpeg=FFMPEG, cache=cache)
        self.assertEqual(local2.calls, 0)
        self.assertEqual(res2["runId"], res["runId"])
        self.assertEqual(res2["rows"], res["rows"])
        bill2 = json.loads(open(res2["bill"], encoding="utf-8").read())
        self.assertEqual(bill2["totals"]["cachedChunks"], 1)
        self.assertEqual(bill2["totals"]["localChunks"], 0)

    def test_end_to_end_arbitration_and_voiceprint_and_hotword(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        src = self._make_wav(8.0)
        out_srt = os.path.join(self.tmp, "out", "arb.srt")
        # 热词库：纠正「明潮」→「鸣潮」
        p = apaths.hotwords_path("workARB")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as fh:
            json.dump({"terms": ["鸣潮"], "weight": 1.0,
                       "replacements": {"明潮": "鸣潮"}}, fh, ensure_ascii=False)

        def script_a(chunk):
            return [mkseg(0, 3000, "明潮的剧情真不错", ["low_confidence"])]

        def script_b(chunk):
            return [mkseg(0, 3000, "鸣潮的剧情真不错", avg_logprob=-0.1)]

        local = FakeAdapter("local", "A", script=script_a)
        model_b = FakeAdapter("cloud", "B", script=script_b)
        # 用临时模板目录验证声纹流汇合（voiceprint 配置走 dict 模板列表）
        cache = {}
        res = orchestrator.run_agent_transcribe(
            src, out_srt,
            strategy={"engine": "agent", "workId": "workARB", "topology": "cascade",
                      "budget": {"maxCloudRatio": 0.0, "maxArbitratePerChunk": 1}},
            config=None,
            adapters={"local": local, "cloud": None, "modelB": model_b},
            ffmpeg=FFMPEG, cache=cache)
        rows = contracts.read_jsonl(res["jsonl"])
        self.assertEqual(rows[0]["text"], "鸣潮的剧情真不错")
        bill = json.loads(open(res["bill"], encoding="utf-8").read())
        self.assertEqual(bill["byEngine"]["modelB"]["calls"], 1)
        self.assertAlmostEqual(bill["totals"]["arbitratedSeconds"], 8.0, places=2)
        self.assertIn("replace", [p["action"] for p in
                                  json.loads(open(os.path.join(apaths.run_dir(res["runId"]),
                                                               "chunks", "c0000.json"),
                                                  encoding="utf-8").read())["patches"]])
        self.assertEqual(local.prompts[0], "专有名词：鸣潮。")
        self.assertEqual(model_b.calls, 1)
        # 声纹并行流：模板目录指向临时 data/voiceprint，dict 模板 + 假编码器
        from features.voiceprint import speaker_voiceprint as vp  # noqa: PLC0415
        old_dir, old_sel = vp.TEMPLATE_DIR, vp.SELECTION_PATH
        vp.TEMPLATE_DIR = os.path.join(self.tmp, "data", "voiceprint")
        vp.SELECTION_PATH = os.path.join(vp.TEMPLATE_DIR, "selection.json")
        try:
            os.makedirs(vp.TEMPLATE_DIR, exist_ok=True)
            vp.save_template("主播", np.array([1, 0, 0, 0], dtype=np.float32))
            res_vp = orchestrator.run_agent_transcribe(
                src, os.path.join(self.tmp, "out", "vp.srt"),
                strategy={"engine": "agent", "workId": "workVP", "topology": "single",
                          "budget": {"maxCloudRatio": 0.0},
                          "voiceprint": {"templates": ["主播"], "mode": "precision"}},
                config=None,
                adapters={"local": FakeAdapter("local", "A", script=script_b),
                          "cloud": None, "modelB": None},
                encoder=FakeEncoder([1, 0, 0, 0]), ffmpeg=FFMPEG, cache={})
            self.assertTrue(res_vp["ok"])
            rows_vp = contracts.read_jsonl(res_vp["jsonl"])
            self.assertEqual(rows_vp[0]["speakerId"], "host")
            self.assertAlmostEqual(rows_vp[0]["simScore"], 1.0, places=2)
            self.assertEqual(rows_vp[0]["cluster"], "c0")
            bill_vp = json.loads(open(res_vp["bill"], encoding="utf-8").read())
            self.assertTrue(bill_vp["byNode"]["13"]["enabled"])
            self.assertEqual(bill_vp["byNode"]["13"]["templates"], 1)
        finally:
            vp.TEMPLATE_DIR, vp.SELECTION_PATH = old_dir, old_sel

    def test_checkpoint_resume_reuses_done_chunks_without_cache(self):
        """中途重启续传：同源同 hash 时直接复用 checkpoint 里 done 的 chunk 结果，0 次适配器调用。"""
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        src = self._make_wav(8.0)
        out_srt = os.path.join(self.tmp, "out", "resume.srt")
        strat = {"engine": "agent", "workId": "workResume", "topology": "single",
                 "budget": {"maxCloudRatio": 0.0}}
        local1 = FakeAdapter("local", "L", script=self._script_two_sentences)
        res1 = orchestrator.run_agent_transcribe(
            src, out_srt, strategy=strat, config=None,
            adapters={"local": local1, "cloud": None, "modelB": None},
            ffmpeg=FFMPEG, cache={})
        self.assertEqual(local1.calls, 1)
        rdir = apaths.run_dir(res1["runId"])
        with open(os.path.join(rdir, "checkpoint.json"), encoding="utf-8") as fh:
            ck = json.load(fh)
        self.assertEqual(ck["done"], ["c0000"])
        self.assertTrue(res1["runId"].endswith(ck["sourceHash"][:10]))

        # 全新空缓存（dict，不作为 CacheHub 命中）+ 新适配器：不复用 checkpoint 就必然再调一次适配器
        local2 = FakeAdapter("local", "L", script=self._script_two_sentences)
        res2 = orchestrator.run_agent_transcribe(
            src, out_srt, strategy=strat, config=None,
            adapters={"local": local2, "cloud": None, "modelB": None},
            ffmpeg=FFMPEG, cache={})
        self.assertEqual(local2.calls, 0)
        self.assertEqual(res2["runId"], res1["runId"])
        self.assertEqual(res2["rows"], res1["rows"])
        rows1 = contracts.read_jsonl(res1["jsonl"])
        rows2 = contracts.read_jsonl(res2["jsonl"])
        self.assertEqual([r["text"] for r in rows2], [r["text"] for r in rows1])

    def test_checkpoint_flush_is_throttled(self):
        """每块只即时写 chunks/<id>.json；checkpoint.json 按「每 10 块 / 2s」节流，不再 O(n²) 重写。"""
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        src = self._make_wav(8.0)
        out_srt = os.path.join(self.tmp, "out", "throttle.srt")

        def fake_split(_pcm):
            out = []
            for i in range(25):
                p = voicelike(5.0) + np.float32(0.0001 * i)
                out.append({"chunkId": "c%04d" % i, "index": i, "startMs": i * 5000,
                            "endMs": (i + 1) * 5000, "durationSec": 5.0,
                            "hash": audio.pcm_hash(p), "pcm": p})
            return out

        orig_save = ledger.save_checkpoint
        saves = []

        def counting(run_dir, state):
            saves.append(list(state.get("done") or []))
            return orig_save(run_dir, state)

        local = FakeAdapter("local", "L", script=self._script_two_sentences)
        with mock.patch.object(audio, "split_chunks", side_effect=fake_split), \
                mock.patch.object(orchestrator, "CHECKPOINT_FLUSH_INTERVAL_SEC", 3600.0), \
                mock.patch.object(ledger, "save_checkpoint", side_effect=counting):
            res = orchestrator.run_agent_transcribe(
                src, out_srt,
                strategy={"engine": "agent", "workId": "workThrottle", "topology": "single",
                          "budget": {"maxCloudRatio": 0.0}},
                config=None, adapters={"local": local, "cloud": None, "modelB": None},
                ffmpeg=FFMPEG, cache={})
        self.assertTrue(res["ok"])
        self.assertGreaterEqual(res["rows"], 25)
        # 初始 1 + 第 10/20 块各 1 + 收尾 1 = 4（旧实现为 27 次全量重写）
        self.assertEqual(len(saves), 4)
        self.assertEqual([len(s) for s in saves], [0, 10, 20, 25])
        ck = json.loads(open(os.path.join(apaths.run_dir(res["runId"]), "checkpoint.json"),
                             encoding="utf-8").read())
        self.assertEqual(len(ck["done"]), 25)

    def test_voiceprint_timeout_degrades_without_blocking(self):
        """声纹流超过等待上限：以锁内 box done 判定超时并记 voiceprint:timeout，主流程照常出字幕。"""
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        src = self._make_wav(8.0)
        out_srt = os.path.join(self.tmp, "out", "vp_timeout.srt")
        release = threading.Event()

        def slow_stream(*_args, **_kwargs):
            release.wait(5.0)
            return {"chunks": {}, "degraded": None, "threshold": 0.55, "low": 0.45,
                    "thresholdSource": "default"}

        local = FakeAdapter("local", "A", script=self._script_two_sentences)
        try:
            with mock.patch.object(vps, "run_voiceprint_stream", side_effect=slow_stream), \
                    mock.patch.object(orchestrator, "_voiceprint_join_timeout", return_value=0.05):
                res = orchestrator.run_agent_transcribe(
                    src, out_srt,
                    strategy={"engine": "agent", "workId": "workVpTimeout", "topology": "single",
                              "budget": {"maxCloudRatio": 0.0},
                              "voiceprint": {"templates": ["主播"], "mode": "precision"}},
                    config=None,
                    adapters={"local": local, "cloud": None, "modelB": None},
                    encoder=FakeEncoder([1, 0, 0, 0]), ffmpeg=FFMPEG, cache={})
        finally:
            release.set()
        self.assertTrue(res["ok"])
        self.assertIn("voiceprint:timeout", res["degraded"])
        manifest = json.loads(open(res["result"], encoding="utf-8").read())
        self.assertIn("voiceprint:timeout", manifest["degraded"])
        bill = json.loads(open(res["bill"], encoding="utf-8").read())
        self.assertEqual(bill["byNode"]["13"]["degraded"], "timeout")
        self.assertTrue(contracts.read_jsonl(res["jsonl"]))

    def test_voiceprint_join_timeout_scales_with_duration(self):
        self.assertEqual(orchestrator._voiceprint_join_timeout(0), 180.0)
        self.assertEqual(orchestrator._voiceprint_join_timeout(600), 180.0)   # 600×0.25=150 → 取下限
        self.assertEqual(orchestrator._voiceprint_join_timeout(3600), 900.0)
        self.assertEqual(orchestrator._voiceprint_join_timeout(100000), 1800.0)

    def test_artifacts_match_json_schema(self):
        """真实产物逐类对 contracts/asr-agent.v1.schema.json 校验（oneOf 必须恰好命中对应分支）。"""
        try:
            from jsonschema import Draft202012Validator
        except Exception:  # noqa: BLE001
            self.skipTest("本机未安装 jsonschema")
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        here = os.path.dirname(os.path.abspath(__file__))
        schema_path = os.path.normpath(os.path.join(here, "..", "..", "contracts", "asr-agent.v1.schema.json"))
        schema = json.loads(open(schema_path, encoding="utf-8").read())
        Draft202012Validator.check_schema(schema)
        defs = schema["$defs"]
        top = Draft202012Validator(schema)
        branch_validators = {
            name: Draft202012Validator({"$ref": "#/$defs/" + name, "$defs": defs})
            for name in defs
        }

        def assert_kind(obj, expected, what):
            matched = [name for name, v in branch_validators.items() if v.is_valid(obj)]
            self.assertEqual(matched, [expected], "%s 命中分支 %s（期望仅 %s）" % (what, matched, expected))
            self.assertTrue(top.is_valid(obj), "%s 顶层 oneOf 校验失败" % what)

        src = self._make_wav(6.0)
        out_srt = os.path.join(self.tmp, "out", "schema.srt")
        local = FakeAdapter("local", "L", script=self._script_two_sentences)
        res = orchestrator.run_agent_transcribe(
            src, out_srt,
            strategy={"engine": "agent", "workId": "workSchema", "topology": "single",
                      "budget": {"maxCloudRatio": 0.0}},
            config=None, adapters={"local": local, "cloud": None, "modelB": None},
            ffmpeg=FFMPEG, cache={})
        self.assertTrue(res["ok"])
        rows = contracts.read_jsonl(res["jsonl"])
        self.assertTrue(rows)
        for row in rows:
            assert_kind(row, "SubtitleRow", "jsonl 行")
        assert_kind(json.loads(open(res["bill"], encoding="utf-8").read()), "Bill", "bill.json")
        manifest = json.loads(open(res["result"], encoding="utf-8").read())
        assert_kind(manifest, "RunManifest", "result.json")
        assert_kind(manifest["strategy"], "Strategy", "result.json.strategy")
        rdir = apaths.run_dir(res["runId"])
        chunks_dir = os.path.join(rdir, "chunks")
        chunk_files = sorted(os.listdir(chunks_dir))
        self.assertTrue(chunk_files)
        for name in chunk_files:
            assert_kind(json.loads(open(os.path.join(chunks_dir, name), encoding="utf-8").read()),
                        "ChunkResult", "chunks/" + name)
        entries = contracts.read_jsonl(apaths.ledger_path())
        self.assertTrue(entries)
        for e in entries:
            assert_kind(e, "LedgerEntry", "ledger.jsonl 行")

    def test_transcribe_command_routes_agent_and_rejects_bad_strategy(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        from features._api.commands import transcribe as tcmd  # noqa: PLC0415
        logs = []
        tcmd._log_ignored({"file": "x", "strategy": {"engine": "agent"}}, logs.append)
        self.assertEqual(logs, [])
        self.assertIn("strategy", tcmd.TENACITY_KEYS)
        # 非法 strategy → invalid-request（不触发任何 ASR 配置检查）
        src = self._make_wav(4.0)
        res = tcmd.run({"file": src, "strategy": {"engine": "nope"}}, logs.append)
        self.assertFalse(res["ok"])
        self.assertEqual(res["code"], "invalid-request")

    def test_transcribe_command_agent_branch_builds_config_and_language(self):
        """缺省 engine=agent 时 transcribe 命令能走通 agent 分支：config 已构建、--lang 生效。"""
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        from unittest import mock  # noqa: PLC0415
        from features._api.commands import transcribe as tcmd  # noqa: PLC0415
        from features.transcribe.agent import orchestrator as orch_mod  # noqa: PLC0415
        src = self._make_wav(4.0)
        out_srt = os.path.join(self.tmp, "out", "agent_cmd.srt")
        captured = {}

        def fake_run(src_arg, out_path, **kw):
            captured["src"] = src_arg
            captured["out"] = out_path
            captured["strategy"] = dict(kw.get("strategy") or {})
            captured["config"] = kw.get("config")
            os.makedirs(os.path.dirname(out_path), exist_ok=True)
            with open(out_path, "w", encoding="utf-8") as fh:
                fh.write("1\n00:00:00,000 --> 00:00:01,000\nx\n")
            return {"ok": True, "language": "ja", "runId": "r1", "jsonl": "j", "bill": "b",
                    "result": "res", "degraded": []}

        eng = mock.MagicMock()
        eng.apply_asr_to_engine.return_value = (True, "")
        eng.ensure_ffmpeg.return_value = (FFMPEG, None)
        logs = []
        with mock.patch.object(tcmd, "_engine", return_value=eng), \
                mock.patch.object(orch_mod, "run_agent_transcribe", side_effect=fake_run):
            res = tcmd.run({"file": src, "out": out_srt, "lang": "日本語"}, logs.append)
        self.assertTrue(res.get("ok"), res)
        self.assertEqual(res["agent"]["runId"], "r1")
        self.assertEqual(res["language"], "ja")
        self.assertEqual(captured["out"], out_srt)
        # 缺省（无 strategy）→ 代码默认 agent；workId = 文件名 stem；--lang 写进 strategy.language
        self.assertEqual(captured["strategy"]["engine"], "agent")
        self.assertEqual(captured["strategy"]["workId"], "demo")
        self.assertEqual(captured["strategy"]["language"], "ja")
        self.assertEqual(captured["config"].transcribe_language, "ja")
        # 显式 strategy.language 优先于 --lang
        captured.clear()
        with mock.patch.object(tcmd, "_engine", return_value=eng), \
                mock.patch.object(orch_mod, "run_agent_transcribe", side_effect=fake_run):
            res2 = tcmd.run({"file": src, "out": out_srt, "lang": "日本語",
                             "strategy": {"language": "en"}}, logs.append)
        self.assertTrue(res2.get("ok"), res2)
        self.assertEqual(captured["strategy"]["language"], "en")
        self.assertEqual(captured["config"].transcribe_language, "en")

    def test_subtitle_service_validate_transcribe_strategy(self):
        from features import _subtitle_service as svc  # noqa: PLC0415
        abs_src = os.path.join(self.tmp, "a.mp4")
        p = svc._validate_transcribe({"files": [{"src": abs_src}],
                                      "strategy": {"engine": "agent", "workId": "w"}})
        self.assertEqual(p["strategy"], {"engine": "agent", "workId": "w"})
        p2 = svc._validate_transcribe({"files": [{"src": abs_src}]})
        self.assertIsNone(p2["strategy"])
        with self.assertRaises(Exception) as ctx:
            svc._validate_transcribe({"files": [{"src": abs_src}],
                                      "strategy": {"engine": "bad"}})
        self.assertIn("engine", str(ctx.exception))


# ================================================================ 日语特调（仅日语生效）
class TuningTest(_TmpDataRoot):
    def _chunk(self):
        return {"chunkId": "c0000", "hash": "a" * 40, "index": 0,
                "pcm": np.zeros(SR, dtype=np.float32), "durationSec": 1.0}

    def test_japanese_detection_and_decode_profile(self):
        from features.transcribe import asr_tuning as T  # noqa: PLC0415
        self.assertTrue(T.is_japanese("ja"))
        self.assertTrue(T.is_japanese("日本語"))
        self.assertTrue(T.is_japanese("日语"))
        self.assertTrue(T.is_japanese("ja-JP"))
        for other in ("en", "zh", "ko", "英语", "中文", "法语", "", None, "auto"):
            self.assertFalse(T.is_japanese(other), other)

        kw = T.japanese_decode_kwargs(prompt="", vad_filter=True, vad_threshold=0.4)
        self.assertEqual(kw["language"], "ja")
        self.assertEqual(kw["task"], "transcribe")
        self.assertEqual(kw["beam_size"], 5)
        self.assertEqual(kw["best_of"], 5)
        self.assertEqual(tuple(kw["temperature"]), T.JA_TEMPERATURE_FALLBACK)
        self.assertFalse(kw["condition_on_previous_text"])
        self.assertTrue(kw["word_timestamps"])
        self.assertTrue(kw["vad_filter"])
        self.assertEqual(kw["vad_parameters"]["threshold"], 0.4)
        self.assertEqual(kw["vad_parameters"]["min_silence_duration_ms"], 350)
        self.assertEqual(kw["vad_parameters"]["speech_pad_ms"], 120)
        self.assertEqual(kw["vad_parameters"]["min_speech_duration_ms"], 200)
        self.assertEqual(kw["no_speech_threshold"], 0.6)
        self.assertEqual(kw["compression_ratio_threshold"], 2.4)
        self.assertEqual(kw["log_prob_threshold"], -1.0)
        self.assertEqual(kw["hallucination_silence_threshold"], 2.0)
        self.assertIn("日本語", kw["initial_prompt"])
        kw_no_words = T.japanese_decode_kwargs(prompt="", word_timestamps=False)
        self.assertNotIn("hallucination_silence_threshold", kw_no_words)
        # 显式提示词优先于日语默认提示
        kw_custom = T.japanese_decode_kwargs(prompt="自定義プロンプト")
        self.assertEqual(kw_custom["initial_prompt"], "自定義プロンプト")

    def test_local_adapter_japanese_only_tuning_and_fp(self):
        from types import SimpleNamespace  # noqa: PLC0415
        from features.transcribe import asr_tuning as T  # noqa: PLC0415

        class FakeModel:
            def __init__(self):
                self.calls = []

            def transcribe(self, pcm, **kw):
                self.calls.append(kw)
                seg = SimpleNamespace(text="こんにちは", start=0.0, end=1.0, words=[],
                                      avg_logprob=-0.1, no_speech_prob=0.01)
                return iter([seg]), SimpleNamespace(duration=1.0)

        # ---- 日语：启用日语增强解码参数 ----
        ad = A.LocalAdapter(model_path="large-v3", device="cpu", language="ja", prompt="")
        ad._model = FakeModel()
        ad._device_used = "cpu"
        rec = ad.transcribe_chunk(self._chunk(), prompt="", language="ja")
        self.assertEqual(rec["segments"][0]["text"], "こんにちは")
        kw = ad._model.calls[0]
        self.assertEqual(kw["language"], "ja")
        self.assertIn("日本語", kw["initial_prompt"])
        self.assertEqual(kw["best_of"], 5)
        self.assertFalse(kw["condition_on_previous_text"])
        self.assertTrue(kw["vad_filter"])
        self.assertEqual(kw["vad_parameters"]["min_silence_duration_ms"], 350)
        self.assertEqual(kw["temperature"], T.JA_TEMPERATURE_FALLBACK)
        self.assertTrue(ad.engine_fp.startswith("local:large-v3@ja-v1-"))

        # ---- 其它语种：原参数、原指纹逐字不变 ----
        for code in ("zh", "en", "ko"):
            ad_other = A.LocalAdapter(model_path="large-v3", device="cpu",
                                      language=code, prompt="不应使用")
            ad_other._model = FakeModel()
            ad_other._device_used = "cpu"
            ad_other.transcribe_chunk(self._chunk(), prompt="", language=code)
            okw = ad_other._model.calls[0]
            self.assertEqual(set(okw.keys()),
                             {"language", "beam_size", "word_timestamps", "vad_filter"})
            self.assertEqual(okw["language"], code)
            self.assertEqual(okw["beam_size"], 5)
            self.assertTrue(okw["word_timestamps"])
            self.assertFalse(okw["vad_filter"])
            self.assertNotIn("initial_prompt", okw)
            self.assertEqual(ad_other.engine_fp, "local:large-v3")

    def test_cloud_adapter_japanese_only_tuning_and_fp(self):
        ad = A.CloudAdapter(
            base_url="https://api.example.com/v1", api_key="test-key",
            model="qwen-audio-3.0-asr-flash", protocol="openai",
            language="ja", prompt="")
        captured = {}

        def fake_post(**kw):
            captured.update(kw)
            return {"segments": [{"start": 0.0, "end": 1.0, "text": "テスト"}]}

        with mock.patch("features.transcribe.engine_asr_http.post_transcription",
                        side_effect=fake_post):
            rec = ad.transcribe_chunk(self._chunk(), prompt="", language="ja")
        self.assertEqual(rec["segments"][0]["text"], "テスト")
        self.assertEqual(captured["language"], "ja")
        self.assertIn("日本語", captured["prompt"])
        self.assertTrue(ad.engine_fp.startswith(
            "cloud:qwen-audio-3.0-asr-flash@api.example.com@ja-v1-"))

        for code in ("zh", "en"):
            captured.clear()
            ad_other = A.CloudAdapter(
                base_url="https://api.example.com/v1", api_key="test-key",
                model="qwen-audio-3.0-asr-flash", protocol="openai",
                language=code, prompt="不应注入")
            with mock.patch("features.transcribe.engine_asr_http.post_transcription",
                            side_effect=fake_post):
                ad_other.transcribe_chunk(self._chunk(), prompt="", language=code)
            self.assertEqual(captured["language"], code)
            self.assertEqual(captured["prompt"], "")
            self.assertEqual(ad_other.engine_fp,
                             "cloud:qwen-audio-3.0-asr-flash@api.example.com")

    def test_legacy_local_japanese_only_kwargs_and_cache_key(self):
        import hashlib  # noqa: PLC0415
        from types import SimpleNamespace  # noqa: PLC0415
        from features.transcribe import engine_asr_local as L  # noqa: PLC0415
        from features.transcribe import asr_tuning as T  # noqa: PLC0415

        wav_path = os.path.join(self.tmp, "legacy.wav")
        write_wav(wav_path, voicelike(1.0))

        class FakeModel:
            def __init__(self):
                self.calls = []

            def transcribe(self, audio_path, **kw):
                self.calls.append(kw)
                seg = SimpleNamespace(text="こんにちは", start=0.0, end=1.0, words=[])
                return iter([seg]), SimpleNamespace(duration=1.0)

        asr_ja = L.FasterWhisperASR(
            audio_input=wav_path, whisper_model="large-v3", device="cpu",
            language="ja", use_cache=False, need_word_time_stamp=True,
            vad_filter=True, vad_threshold=0.4)
        asr_ja._resolved_model_dir = ""
        fm = FakeModel()
        srt = asr_ja._transcribe(fm, wav_path, lambda *_a: None)
        self.assertIn("こんにちは", srt)
        kw = fm.calls[0]
        self.assertEqual(kw["language"], "ja")
        self.assertIn("日本語", kw["initial_prompt"])
        self.assertEqual(kw["best_of"], 5)
        self.assertFalse(kw["condition_on_previous_text"])
        self.assertEqual(kw["vad_parameters"]["threshold"], 0.4)
        self.assertEqual(kw["vad_parameters"]["min_silence_duration_ms"], 350)
        self.assertEqual(kw["hallucination_silence_threshold"], 2.0)
        self.assertRegex(asr_ja._get_key(), r"^[0-9a-f]{8}-[0-9a-f]{32}$")

        # 其它语种：原参数集合，缓存键仍是 md5(原命令) 逐字不变
        asr_zh = L.FasterWhisperASR(
            audio_input=wav_path, whisper_model="large-v3", device="cpu",
            language="zh", use_cache=False, need_word_time_stamp=False,
            vad_filter=True, vad_threshold=0.4)
        asr_zh._resolved_model_dir = ""
        fm2 = FakeModel()
        asr_zh._transcribe(fm2, wav_path, lambda *_a: None)
        kw2 = fm2.calls[0]
        self.assertEqual(set(kw2.keys()),
                         {"language", "beam_size", "word_timestamps",
                          "vad_filter", "vad_parameters"})
        self.assertEqual(kw2["language"], "zh")
        self.assertEqual(kw2["vad_parameters"], {"threshold": 0.4})
        expect_zh = "%s-%s" % (
            asr_zh.crc32_hex,
            hashlib.md5(str(asr_zh._build_command("")).encode()).hexdigest())
        self.assertEqual(asr_zh._get_key(), expect_zh)

    def test_orchestrator_japanese_prompt_only_for_ja(self):
        if not os.path.isfile(FFMPEG):
            self.skipTest("本机无 ffmpeg")
        src = os.path.join(self.tmp, "prompt.wav")
        write_wav(src, voicelike(4.0))
        from types import SimpleNamespace  # noqa: PLC0415
        from features.transcribe import asr_tuning as T  # noqa: PLC0415
        cfg = SimpleNamespace(
            transcribe_model="whisper_api",
            transcribe_language="ja",
            whisper_api_base="https://api.example.com/v1", whisper_api_key="k",
            whisper_api_model="whisper-1", whisper_api_prompt="",
            faster_whisper_model="large-v3", faster_whisper_model_dir="",
            faster_whisper_device="cpu", faster_whisper_prompt="",
            faster_whisper_vad_filter=True, faster_whisper_vad_threshold=0.4,
        )
        local = FakeAdapter("local", "A")
        res = orchestrator.run_agent_transcribe(
            src, os.path.join(self.tmp, "out", "ja.srt"),
            strategy={"engine": "agent", "workId": "workJa", "language": "ja",
                      "topology": "single", "budget": {"maxCloudRatio": 0.0}},
            config=cfg, adapters={"local": local, "cloud": None, "modelB": None},
            ffmpeg=FFMPEG, cache={})
        self.assertTrue(res["ok"])
        self.assertEqual(local.prompts[0], T.JA_DEFAULT_PROMPT)
        self.assertEqual(local.languages[0], "ja")

        # 非日语：未配置提示词时仍传空串，不注入日语或中文默认提示
        for code in ("en", "zh"):
            other = FakeAdapter("local", "A")
            res_o = orchestrator.run_agent_transcribe(
                src, os.path.join(self.tmp, "out", code + ".srt"),
                strategy={"engine": "agent", "workId": "work" + code,
                          "language": code, "topology": "single",
                          "budget": {"maxCloudRatio": 0.0}},
                config=cfg, adapters={"local": other, "cloud": None, "modelB": None},
                ffmpeg=FFMPEG, cache={})
            self.assertTrue(res_o["ok"])
            self.assertEqual(other.prompts[0], "")

    def test_cloud_native_japanese_payload_only(self):
        from types import SimpleNamespace  # noqa: PLC0415
        from core.asr import protocol as P  # noqa: PLC0415
        from features.transcribe import asr_tuning as T  # noqa: PLC0415

        wav_path = os.path.join(self.tmp, "native.wav")
        write_wav(wav_path, voicelike(1.0))
        wav_bytes = open(wav_path, "rb").read()

        class Resp:
            status_code = 200

            @staticmethod
            def json():
                return {"sentence": {
                    "text": "こんにちは。",
                    "words": [{"text": "こんにちは", "punctuation": "。",
                               "begin_time": 0, "end_time": 1000}]}}

        def fake_obj(lang, prompt):
            return SimpleNamespace(
                base_url="https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                model="qwen-audio-3.0-asr-flash", api_key="test-key",
                language=lang, prompt=prompt, diarize=False,
                file_binary=wav_bytes, request_timeout=30)

        long_prompt = "前置き" * 150 + "末尾標識：エンドフィールド、ペリカ"
        with mock.patch("requests.post", return_value=Resp()) as mpost:
            out = P._asr_dashscope_native_submit(fake_obj("ja", long_prompt))
        self.assertEqual(out["text"], "こんにちは。")
        body = mpost.call_args.kwargs["json"]
        self.assertEqual(body["parameters"]["language_hints"], ["ja"])
        self.assertEqual(body["parameters"]["format"], "wav")
        msgs = body["input"]["messages"]
        self.assertEqual(len(msgs), 2)
        self.assertEqual(msgs[0]["role"], "user")
        ctx_item = msgs[0]["content"][0]
        self.assertEqual(ctx_item["type"], "input_text")
        self.assertEqual(len(ctx_item["text"]), T.JA_CLOUD_CONTEXT_MAX_CHARS)
        self.assertTrue(ctx_item["text"].endswith("末尾標識：エンドフィールド、ペリカ"))
        self.assertEqual(msgs[1]["content"][0]["type"], "input_audio")

        # 非日语：请求体结构与参数保持原样（单条音频消息、不传 language_hints/上下文）
        for lang in ("zh", "en"):
            with mock.patch("requests.post", return_value=Resp()) as mpost2:
                P._asr_dashscope_native_submit(fake_obj(lang, "不应注入上下文"))
            b2 = mpost2.call_args.kwargs["json"]
            self.assertNotIn("language_hints", b2["parameters"])
            m2 = b2["input"]["messages"]
            self.assertEqual(len(m2), 1)
            self.assertEqual(m2[0]["content"][0]["type"], "input_audio")

    def test_legacy_cloud_protocol_ja_default_prompt_only(self):
        from features.transcribe.engine_asr import WhisperAPI  # noqa: PLC0415
        from features.transcribe import asr_tuning as T  # noqa: PLC0415

        wav_path = os.path.join(self.tmp, "cloud.wav")
        write_wav(wav_path, voicelike(1.0))
        wav_bytes = open(wav_path, "rb").read()

        def submit_with(lang):
            api = WhisperAPI(
                audio_input=wav_bytes, whisper_model="qwen-audio-3.0-asr-flash",
                need_word_time_stamp=True, language=lang, prompt="",
                base_url="https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                api_key="k", use_cache=False)
            seen = {}

            def fake_submit(proto):
                seen["prompt"] = api.prompt
                return {}

            with mock.patch.object(WhisperAPI, "_protocol", return_value="dashscope_native"), \
                    mock.patch.object(WhisperAPI, "_submit_via_protocol", side_effect=fake_submit):
                api._submit()
            return seen.get("prompt")

        self.assertEqual(submit_with("ja"), T.JA_DEFAULT_PROMPT)
        self.assertEqual(submit_with("en"), "")
        self.assertEqual(submit_with("zh"), "")


if __name__ == "__main__":
    unittest.main()
