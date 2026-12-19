<!-- @version 4.26.0 -->

# 离线 ASR Agent 改造进度（P0–P4）

日期：2026-12-19　工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（v4.25.0）

## 1. 结论

- P0–P3 全部落地并通过单测；**P4 已执行默认替换**：`engine/src/features/transcribe/agent/contracts.py` 的 `DEFAULT_ENGINE = "agent"`，`transcribe` 缺省即走 20 节点新链路，旧链仅作内部回退。
- 前端 UI 零改动（`apps/desktop/src/renderer/**`、`preload/**`、`shared/types.ts`、IPC 通道、设置 schema 均未改）；`strategy` 与 JSONL 重算都在主进程 / Python 内部完成。
- 新增文件全部带 `@version 4.25.0` 首行标记（TS `// @version 4.25.0`、Py `# @version 4.25.0`、Markdown `<!-- @version 4.25.0 -->`）。

## 2. 各批次完成项

### P0 契约与开关
- `contracts/asr-agent.v1.schema.json`：8 个 `$defs`（Strategy / Word / ChunkSegment / ChunkResult / SubtitleRow / RunManifest / Bill / LedgerEntry），顶层 `oneOf` 互斥；`RunManifest.status` 含 `partial`，`LedgerEntry.cacheKey` 允许 `null`（跳块无缓存键）。
- `contracts/subtitle-service.schema.json`：`TranscribeParams.strategy`（内联，不增 `$defs`，仍 42 个）+ `TranscribeJob.agent`；契约测试 7/7 通过。
- `_subtitle_service._validate_transcribe` 接受 `strategy` 并用 `validate_strategy` 严格校验；`transcribe.py` 在引擎配置检查**之前**解析 strategy（非法 → `invalid-request`）。
- TS `subtitle-python.ts`：`resolveInternalAgentStrategy` 组装 `strategy`（语言 + 声纹），`job.agent` 解析到本地 map，不污染 `TranscribeJob` 公共类型。

### P1 音频引擎 / 账本 / 预筛 / 断句 / LID
- `agent/audio.py`、`prefilter.py`、`ledger.py`、`lid.py`、`splitter.py` 全部落地并有单测（见 `engine/tests/test_asr_agent.py`）。
- 缓存键 `asr_agent:v1:chunk:<pcm sha1>:<engine_fp>` 与旧键隔离；`checkpoint.json` 同源重启复用 done chunk（实测 0 次适配器调用）。

### P2 调度 / 请求包 / 仲裁
- `hotwords.py`、`scheduler.py`、`disagree.py`、`sop.py`、`arbiter.py`、`adapters.py`、`orchestrator.py` 落地；`cascade`（默认）与 `consensus` 均可用，`maxArbitratePerChunk=1` 由单测钉死；Model B 缺失/失败只记 `degraded`。

### P3 声纹并行流 / JSONL 0 重转写 / 导出
- Python：`voiceprint_stream.py`、`tracks.py`、`prototype_update.py` 落地；`orchestrator` 并行跑声纹流并与转写汇合。
- TS：`voiceprint-filter.ts` 新增 `summarizeRefilter` / `refilterFromJsonl` / `parseSubtitleAgentJsonl` / `renderRowsSrt` / `resolveRefilterThresholds`（`runVoiceprintFilter` 原样保留作 legacy 回退）。
- TS：`apps/desktop/src/main/services/asr-agent.ts` 新增——`buildTranscribeStrategy`、`parseAgentJobInfo`、`resolveAgentRunFiles`、`listAgentRuns`、`summarizeAgentBill`、`exportAgentRun`。
- 接线：`transcribeSubtitles` 的 job 带 `agent.jsonl` → `applyVoiceprintFilter` 走 `refilterFromJsonl`（不 spawn Python）；旧链 job 仍走 `voiceprintFilter`。

### P4 完整验收与替换
- `DEFAULT_ENGINE: legacy → agent`；`data/asr_agent.json` 缺省等价于 `{"engine":"agent"}`（文件不存在即默认）；回退：`VT_ASR_AGENT_ENGINE=legacy` 或 `asr_agent.json` 写 `{"engine":"legacy"}` 或请求 `strategy.engine=legacy`。
- 修复验收中发现的问题：`transcribe.py` 的 agent 分支原先在 `config` 构建之前引用 `config`（UnboundLocalError）；已改为分支内先 `TaskFactory.create_transcribe_task` 取 `transcribe_config`，并让 CLI `--lang` / `language` 覆盖也进入 `strategy.language`（`strategy.language` 优先）。新增 `test_transcribe_command_agent_branch_builds_config_and_language` 钉住。
- 文档：`docs/asr-agent/README.md`（20 节点对照 + 校正）、本文件、`docs/程序说明书(开发版).md` §4.3 / §6.1 / §6.4 更新。

## 3. 验收证据（本机实测）

| 项 | 命令 | 结果 |
|---|---|---|
| Python Agent 单测（27 例：契约 / 切片 / 预筛 / LID / 热词 / SOP / 分歧 / 仲裁 / 断句 / 调度 / 声纹 / 轨道 / 原型 / e2e / schema 校验 / 续传 / 命令路由 / 服务校验） | `cd engine; .\tools\python\python.exe -m unittest tests.test_asr_agent`；或自检入口 `engine\src\_selftest_asr_agent.py` | **27 OK**（7.6s / 自检 6.7s）；`[selftest_asr_agent] tests=27 failures=0 errors=0 skipped=0` |
| 字幕服务回归 | `.\tools\python\python.exe -m unittest tests.test_subtitle_service` | **32 OK（28 skipped）** |
| 产物对 `asr-agent.v1.schema.json` 逐类校验（oneOf 恰中对应分支） | 含在 `test_artifacts_match_json_schema` | **OK** |
| JSONL 0 重转写重算（11 例，含 5000 行性能） | `npm run test:voiceprint:refilter` | **11 pass**；5000 行重算+落盘 **22.5ms**（验收线 <200ms） |
| 主进程接线 / 导出（7 例） | `npm run test:asr:agent` | **7 pass** |
| 字幕契约 schema | `npm run test:subtitle:contract` | **7 pass** |
| 既有声纹筛选回归 | `node --import tsx --test tools/voiceprint/filter-decide.test.ts tools/voiceprint/filter-run.test.ts tools/voiceprint/filter-real.test.ts tools/subtitle/voiceprint-chain.test.ts` | **20 pass / 2 skipped**（skip 原因：本机系统 Python 无 numpy，`filter-real` 属既有跳过路径） |
| 流水线 Python 回归 | `npm run test:pipeline:python` | **13 pass** |
| 声纹基础单测 | `npm run test:voiceprint` | **7 pass / 1 skipped** |
| 全仓 typecheck | `npm run typecheck` | **exit 0** |
| 构建 | `npm run build -w @vt/desktop`、`npm run build -w @vt/agent-host` | **均 exit 0** |
| 静态语法门禁 | `npm run test:syntax` | **通过**（116 个脚本，失败 0） |

## 4. 未做 / 需你确认的事项

1. **真实素材新旧链双跑对照**：本机仓库内无本地 ASR 模型文件，为避免消耗你的云端额度也没有真调云端 ASR；已用「真实 ffmpeg 解码 WAV + 假适配器/假编码器」跑通端到端（含 SRT 版式与旧 `ASRData.to_srt` 对齐断言）。配好模型后可直接用同一素材跑两次对照（`strategy.engine=legacy` vs 缺省 agent），产物在 `<数据根>/data/asr_agent/runs/<runId>/`。
2. **`test:subtitle:python` 的 calibrate statsOnly 断言失败（102 ≠ 108）**：失败点在字幕**校准**（`tools/subtitle/python.test.ts:66`），与本次 ASR 改动无关；工作区里本就有你未提交的校准相关改动（`apps/agent-host/src/calib/service.ts`、`packages/calib-workflow/*`、`engine/src/features/calibrate/calib_ai_agent.py` 等），未去动它，需要单独核对校准库计数。
3. **《文件版本清单》未重生成**：`npm run version:manifest` 要求工作区所有已跟踪改动先 `git add`（目前还混有你之前的校准 WIP），为避免动你的 git index 暂未执行；本次所有新文件已手工带 `@version 4.25.0` 首行，提交前一并 `git add` 后再跑 `npm run version:stamp && npm run version:manifest` 即可。
4. 按约定**未重建安装包**、未推送 GitHub、未改 Python 校准旧稿；`data/asr_agent.json` 未在仓库 `data/` 下预置（缺省即 `agent`，想回退再放该文件）。

## 5. 变更文件清单

新增：
- `contracts/asr-agent.v1.schema.json`
- `engine/src/features/transcribe/agent/__init__.py`、`contracts.py`、`paths.py`、`audio.py`、`prefilter.py`、`ledger.py`、`lid.py`、`splitter.py`、`hotwords.py`、`sop.py`、`disagree.py`、`arbiter.py`、`adapters.py`、`scheduler.py`、`voiceprint_stream.py`、`tracks.py`、`prototype_update.py`、`orchestrator.py`
- `engine/tests/test_asr_agent.py`、`engine/src/_selftest_asr_agent.py`（自检入口）
- `apps/desktop/src/main/services/asr-agent.ts`
- `tools/voiceprint/refilter-jsonl.test.ts`、`tools/subtitle/asr-agent.test.ts`
- `docs/asr-agent/README.md`、`docs/asr-agent/progress.md`

修改：
- `engine/src/features/_subtitle_service.py`、`engine/src/features/_api/commands/transcribe.py`、`engine/src/features/transcribe/engine_asr_http.py`（`post_transcription` 新增可选 `filename/mime`，旧调用不变）
- `contracts/subtitle-service.schema.json`
- `apps/desktop/src/main/services/subtitle-python.ts`、`apps/desktop/src/main/services/voiceprint-filter.ts`
- `package.json`（新增 `test:voiceprint:refilter`、`test:asr:agent`、`test:asr:agent:python`）
- `tools/gates/p0-gate.mjs`（P0 门禁纳入 `test:voiceprint:refilter`、`test:asr:agent`）
- `docs/程序说明书(开发版).md`