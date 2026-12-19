<!-- @version 4.26.1 -->

# 离线语音识别 Agent（20 节点）落地说明

依据：`H:\VideoToolbox_语音识别Agent架构.docx`（6 大域 / 20 节点，2026-12-19）。
状态：**v4.26.0 起为默认转录链路**——`transcribe` 缺省 `engine=agent`，旧「整文件转写 + 转写后 `filter_srt` 声纹后处理」退为内部回退（`strategy.engine=legacy` / `VT_ASR_AGENT_ENGINE=legacy` / `data/asr_agent.json`），不进 UI。
前端 UI 零改动：渲染层、设置页、preload、`shared/types.ts`、IPC 通道、设置 schema 全部未动；`strategy` 是主进程内部字段。

## 1. 主链路

```text
TS  transcribeSubtitles（subtitle-python.ts）
      ├─ resolveInternalAgentStrategy（asr-agent.ts::buildTranscribeStrategy）
      │     strategy.language  ← UI 语言下拉（ISO 码）
      │     strategy.voiceprint ← selection.json（auto_filter + enabled + filter_mode）
      │     不带 engine：由 Python 侧默认决定（现为 agent）
      └─ invokeSubtitleService('transcribe', { files, language, strategy })
            │
Py  _subtitle_service._op_transcribe → _api/commands/transcribe.py::run
      ├─ resolve_strategy（白名单校验；非法 → invalid-request，先于 ASR 配置检查）
      └─ engine=agent → agent.orchestrator.run_agent_transcribe
            解码 16k PCM → 自适应切片 → 0-Token 预筛 → 热词 → 适配器（Model A）
            → 分歧判定 → Model B 稀疏补丁仲裁 → 断句 → 声纹并行流 → 轨道聚合
            → SRT/JSONL/bill/result/checkpoint 落盘
            │
TS  回包 job.agent = {runId,jsonl,bill,result,degraded}
      └─ applyVoiceprintFilter：job 带 agent.jsonl → voiceprint-filter.refilterFromJsonl
            （只读 JSONL 重算 keep/review/drop；0 重转写、0 子进程）
         旧链 job（无 agent）→ 仍走 runVoiceprintFilter（spawn Python filter_srt）
```

## 2. 20 节点对照表

| 节点 | 文档节点 | 落点 | 关键实现 | 单测 |
|---|---|---|---|---|
| 1 | 导入与运行策略 | `agent/contracts.py`、`agent/paths.py`、`_api/commands/transcribe.py`、`asr-agent.ts` | `resolve_strategy` 白名单校验 + 默认补全；`default_engine()` = env `VT_ASR_AGENT_ENGINE` > `<data>/asr_agent.json` > `DEFAULT_ENGINE="agent"`；workId 缺省取输入文件 stem | `ContractsTest`、`asr-agent.test.ts` |
| 2 | 解复用作流式切片 | `agent/audio.py` | `decode_pcm`（ffmpeg → 16k 单声道 s16le，一次解码）；`split_chunks` ≤25s 单块 / 超长在静音谷（400ms）中央切，min 3s、尾部 <3s 并入前块；`pcm_hash` = s16le sha1 | `AudioAndPrefilterTest` |
| 3 | 0-Token 声学预筛 | `agent/prefilter.py` | 帧级分类 `speech / bgm / silence / overlap`（复用 `speaker_voiceprint.spectral_frame_features`）；仅 `speech` 进 ASR，跳过块记账 | `test_prefilter_kinds` |
| 4 | 有界微批调度 | `agent/scheduler.py` | 本地/云端独立线程池 + 每路由信号量；按 `(-duration,index)` 取 `floor(maxCloudRatio×n)` 给云；本地失败→云溢出、云限流/超时→重试 maxCloudRetries→失败回本地；`degraded` 记 `local-overflow-cloud` / `cloud-fallback-local` / `local-unavailable` / `cloud-unavailable` | `SchedulerTest` |
| 5 | 句级 LID | `agent/lid.py` | `detect_lang`：假名/谚文/汉字/latin 占比规则 + `langdetect`；输出 `{lang, mixed, probs, counts}`；`normalize_lang` | `test_lid` |
| 6 | 热词 | `agent/hotwords.py` | `<data>/hotwords/<workId>.json` ∪ `strategy.hotwords`；权重 ≥1.5 用「必须按原样准确转写」prompt，否则「专有名词：…」；`apply_post_rules` 做 replacements | `test_hotwords_file_override_prompt_and_rules` |
| 7 | Model A 主引擎 | `agent/adapters.py` | `LocalAdapter`（faster-whisper：词级时间戳 / `avg_logprob` / `no_speech_prob` / `flags`；GPU 错自动标不可用并 CPU 重试）；`CloudAdapter`（OpenAI 兼容 `/audio/transcriptions` 或旧 `WhisperAPI`）；输出统一 `ChunkResult` | `test_end_to_end_agent_run_cache_and_artifacts` |
| 8 | 双模分歧判定 | `agent/disagree.py` | `detect_spans`：幻觉 0 > 低置信 1 > 语种混杂 2 > PLOT 无 span 3；只圈分歧 span，不整块重跑 | `test_disagree_spans_and_severity` |
| 9 | Model B | `agent/orchestrator.py` | 每块最多 `maxArbitratePerChunk` 次（默认 1）；缺失记 `modelB-unavailable`，失败记 `modelB-failed`，不阻断转写 | `test_end_to_end_arbitration_and_voiceprint_and_hotword` |
| 10 | 三语仲裁 SOP | `agent/sop.py` | `arbitrate_span`：幻觉→规整一致→热词命中→语种 SOP（en 句末标点/全大写/置信度；ko 长度差>3；zh/ja 信息量差≥2）→平手保 A；`consensus` 下 B 需领先 margin | `test_sop` |
| 11 | 稀疏补丁 | `agent/arbiter.py` | `arbitrate_chunk`：只改分歧 span，产出 `patches`（replace/drop/keep/skipped-budget），replace 清 words 与低置信/幻觉/混杂 flag；不原地改 Model A 结果 | `test_arbiter_sparse_budget` |
| 12 | 多信号断句 | `agent/splitter.py` | 词级时间戳优先（无 words 按句读分摊时间）；停顿 ≥350ms 断行；长行按语种上限（en 42/17、zh 16/9、ja 16/9、ko 18/10）在词边界拆；en 冠词/介词/连词禁断尾，日韩助词禁行首；行再过 LID 写 `lang` | `test_splitter_words_and_plain` |
| 13 | 声纹并行流 | `agent/voiceprint_stream.py` | 与 ASR 并行、吃同一份 PCM；只处理 speech 且 ≥0.2s 的块；复用 `cluster_cues` / `score_clusters` / `resolve_thresholds`；每块输出 `speakerId`（host / other:cN / uncertain:cN / unknown）、`simScore`、`cluster`；无模板等降级记 `voiceprint-*` | `test_voiceprint_stream_host_and_other` |
| 14 | 角色绑定 | `agent/tracks.py::apply_chunk_attrs` | 把声纹流结果与轨道写进每行 `speakerId/simScore/cluster` | `test_tracks_and_aggregate` |
| 15 | 轨道聚合 | `agent/tracks.py` | `classify_chunk_track`：≥2 说话人簇或 overlap≥0.3 → PLOT；CJK cps≥4 / 拉丁≥8 且 speechRatio≥0.6 → COMMENTARY；cps<2 且 speechRatio<0.45 → PLOT；其余 MIXED。`aggregate_chunks` 全局排序、id 从 1 连续、校验 SubtitleRow | 同上 |
| 16 | 声纹策略（JSONL 0 重转写） | `voiceprint-filter.ts::refilterFromJsonl` / `summarizeRefilter` | 读 `subtitle.agent.jsonl` 重算：`score≥threshold` keep、`<low` drop、其余（含 null）review；precision 留 keep + `_主播_待复核.srt`；recall 留 keep+review；`keepRatio<minKeepRatio` 熔断 → 成品不动、候选写 `_主播_疑似误杀.srt`；阈值优先级 explicit > selection.json `threshold_override` > 模板 `calib`（多模板取窄）> 出厂 0.55/0.45 | `tools/voiceprint/refilter-jsonl.test.ts`（11 例） |
| 17 | 交互微调（仅后端） | `VoiceprintRefilterPolicy.thresholdOverride` / `mode` / `templates` | 改阈值/模式/名单只重算 JSONL；5000 行重算含落盘实测 ~22ms（验收线 <200ms）；**不做**试听/滑块/样本勾选面板，UI 不变 | 同上（性能用例） |
| 18 | 质量门禁 + 多原型 EMA | `agent/prototype_update.py` | `assess_candidate` 复用 `assess_material`（clean→pass / caution→warn / risky→reject）；`ema_update` L2 归一化 EMA（alpha 0.15）；`update_prototype` 维护 `revision` 与历史快照（可回滚）、可选 `persist` 写回模板 | `test_prototype_update_gate_ema_revision` |
| 19 | 导出 JSONL + 账单 | `agent/orchestrator.py`、`asr-agent.ts::exportAgentRun` / `listAgentRuns` / `summarizeAgentBill` | 落盘 `subtitle.agent.jsonl`、`bill.json`（`totals/byEngine/byNode`）、`result.json`；SRT/ASS/TXT 仍经 `ASRData.save`（版式与旧链一致）；TS 侧导出为字节拷贝 + JSONL 重渲染 SRT（临时文件 + rename），不新增 IPC | `asr-agent.test.ts` |
| 20 | 版本化缓存仓 / 哈希账本 | `agent/ledger.py` | 缓存 `CacheHub(<data_root>/cache).get("asr")`，键 `asr_agent:v1:chunk:<pcm sha1>:<engine_fp>`；`ledger.jsonl` 追加 hit/miss/skipped/error；`checkpoint.json` 记录 `sourceHash/done/chunkIds`，同源重启只补跑未完成 chunk（0 次适配器调用） | `test_checkpoint_resume_reuses_done_chunks_without_cache` |

## 3. 与文档写法的校正（以仓库实际为准）

| 文档写法 | 仓库实际 | 处理 |
|---|---|---|
| 节点 12 只在架构图、映射表漏列 | 无对应模块；旧 `subtitle_llm.split_subtitle` 是 LLM 断句 | 补 `agent/splitter.py` 为确定性多信号断句，本表补回节点 12 |
| 「流式切片与调度复用 `live/audio.py` / `live/router.py`」 | `live/router.py` 是实时链路熔断状态机；`live/audio.py` 是 RMS VAD | 只复用口径与思路，新写 `prefilter.py` / `scheduler.py`，不改 `live/` |
| 「16 节点复用 `services/voiceprint-filter.ts`」 | 原文件只有触发决策 + spawn `filter_srt` | 保留 `runVoiceprintFilter` 不动，同文件新增 `refilterFromJsonl` / `summarizeRefilter` |
| 「动态三语策略包：`@vt/calib-registry`」 | calib-registry 是校准词库，不存热词 | 热词落 `<data>/hotwords/<workId>.json`（`agent/hotwords.py`） |
| 「18 节点 `voiceprint_decision.py`」 | 该模块是 LLM 影子路由，不是质量门禁 | 复用 `speaker_voiceprint.assess_material` + 模板 `revision` 快照（`prototype_update.py`） |
| 「13 声纹与 ASR 并行」 | 旧 `filter_srt` 是转写后二次解码音频 | `voiceprint_stream.py` 直接吃同一份 16k PCM |
| 策略字段名 | 文档草案写 `policy` / `modelB.mode` / `hotwords.bankId` | 冻结为 `voiceprint.mode`、`modelB.{engine,model}`、`hotwords.{terms,weight}`（白名单，未知键报错） |

## 4. 数据契约与落盘

- 契约：`contracts/asr-agent.v1.schema.json`（`Strategy / Word / ChunkSegment / ChunkResult / SubtitleRow / RunManifest / Bill / LedgerEntry`，顶层 `oneOf` 互斥）；`contracts/subtitle-service.schema.json` 的 `TranscribeParams.strategy`（内联对象）与 `TranscribeJob.agent`（可选摘要）同步。
- 落盘：

```text
<VT_DATA_ROOT>/data/asr_agent/
  runs/<runId>/                    # runId = <safe workId>-<pcm sha1[:10]>
    checkpoint.json
    chunks/<chunkId>.json
    subtitle.agent.jsonl
    bill.json
    result.json
  ledger.jsonl
<VT_DATA_ROOT>/data/hotwords/<workId>.json     # 可选热词库
<VT_DATA_ROOT>/data/asr_agent.json             # 可选 {"engine":"agent"|"legacy"}；缺省 agent
缓存：<VT_DATA_ROOT>/cache（CacheHub("asr")）键 asr_agent:v1:chunk:<sha1>:<engine_fp>
```

- 声纹产物（与原 `filter_srt` 同名规则，后缀加在成品 `_主播` stem 后）：`<stem>_主播.srt`、`<stem>_主播_待复核.srt`、熔断候选 `<stem>_主播_疑似误杀.srt`（已存在则 `_1`、`_2`…，不覆盖旧份）。

## 5. 开关与回退（不进 UI）

| 目的 | 方式 |
|---|---|
| 缺省（新链路） | 不传 `strategy` → `DEFAULT_ENGINE="agent"` |
| 临时回退旧链 | 环境变量 `VT_ASR_AGENT_ENGINE=legacy`，或 `<data>/asr_agent.json` 写 `{"engine":"legacy"}` |
| 单次内部对照 | 请求 `strategy: {"engine":"legacy"}`（主进程 `SubtitleAdapterDeps.agentStrategy` 仅供单测） |
| 拓扑 | `strategy.topology`: `cascade`（默认）/ `consensus` / `single` |
| 云端占比 | `strategy.budget.maxCloudRatio`（默认 0.3） |

## 6. 测试入口

```powershell
# Python 自检入口（真实 ffmpeg 解码 + 假适配器 / 假编码器；含 schema 校验、续传、转写命令路由）
$env:PYTHONUTF8="1"; & engine\tools\python\python.exe engine\src\_selftest_asr_agent.py
# 等价：cd engine; .\tools\python\python.exe -m unittest tests.test_asr_agent

# TS：JSONL 0 重转写重算（含 5000 行 <200ms）与主进程接线 / 导出
npm run test:voiceprint:refilter
npm run test:asr:agent
npm run test:subtitle:contract
```

更细的验收记录见 [progress.md](progress.md)。