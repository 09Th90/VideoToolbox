#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# @version 4.26.1
"""离线 ASR Agent 自检入口（离线：真实 ffmpeg 解码 + 假适配器 / 假编码器，不联网、不读模型）。

运行：tools/python/python.exe src/_selftest_asr_agent.py
等价于：cd engine && tools\\python\\python.exe -m unittest tests.test_asr_agent

覆盖（tests/test_asr_agent.py，27 例）：
  · 契约：strategy 白名单校验 / 默认补全 / 默认引擎 agent 与 legacy 回退 / ChunkResult 与行校验 / JSONL 原子读写
  · 音频：16k PCM 切片（静音谷切、min/max 时长、尾部并块）/ sha1 / WAV 头；预筛 speech/bgm/silence/overlap
  · LID / 热词库（override、prompt 注入、post rules）/ SOP / 分歧判定 / 稀疏补丁预算 / 确定性断句
  · 调度：预筛跳过、云端占比预算、本地失败溢出云、云端失败回本地、全失败汇总
  · 声纹并行流与轨道聚合 / 原型更新门禁 + EMA + revision 快照
  · e2e：产物落盘 + 缓存命中 + checkpoint 续传（0 次适配器调用）
  · 产物对 contracts/asr-agent.v1.schema.json 逐类校验（oneOf 恰好命中）
  · transcribe 命令 agent 分支（config 构建 / --lang 覆盖 / strategy 透传）与字幕服务 strategy 校验
"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.path.dirname(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if ENGINE not in sys.path:
    sys.path.insert(0, ENGINE)
os.environ.setdefault("PYTHONUTF8", "1")


def main():
    suite = unittest.defaultTestLoader.loadTestsFromName("tests.test_asr_agent")
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    print("\n[selftest_asr_agent] tests=%d failures=%d errors=%d skipped=%d" % (
        result.testsRun, len(result.failures), len(result.errors), len(result.skipped)))
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())