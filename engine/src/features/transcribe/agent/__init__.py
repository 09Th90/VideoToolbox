# -*- coding: utf-8 -*-
# @version 4.26.1
"""离线语音识别 Agent（20 节点）子包。

只被 `features._api.commands.transcribe` 与 `features.transcribe.agent.orchestrator`
引用；不注册为独立 feature（features/ 下只有非下划线子包才是功能）。

模块地图：
- contracts  契约常量 / strategy 校验与解析 / JSONL 原子读写
- paths      数据根下的 asr_agent 目录、热词库、ffmpeg 定位
- audio      解复用 → 16k 单声道 PCM → 静音边界流式切片
- prefilter  0-Token 声学预筛（silence / bgm / overlap / speech，复用声纹门控特征）
- ledger     哈希账本 + 结果缓存 + checkpoint 续传
- lid        句级语种识别（Unicode 脚本计数，确定性）
- splitter   多信号智能断句（词级时间戳 + 停顿 + 语种字符/语速上限）
- adapters   Model A / Model B 适配（本地 faster-whisper / 云端 OpenAI 兼容）
- hotwords   热词库（<data>/hotwords/<workId>.json）与注入
- scheduler  异步有界队列微批调度（本地池 / 云端池 / 溢出与熔断）
- sop        三语仲裁 SOP（en / ja / ko / zh 判定口径）
- disagree   双模分流分歧判定（只把分歧 span 送 Model B）
- arbiter    文本仲裁稀疏补丁（≤ maxArbitratePerChunk 次）
- orchestrator 节点 1→19 主流程（产出 result.json / subtitle.agent.jsonl / bill.json）
- voiceprint_stream 声纹并行流（与 ASR 共享同一份 16k PCM）
- tracks     轨道归类聚合（PLOT / COMMENTARY / MIXED）
- prototype_update 声纹质量门禁 + 多原型 EMA（revision 快照）
"""

# @version 4.25.0
__all__ = ["contracts", "paths"]