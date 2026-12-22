# 字幕校准「全文投喂 + AI 自主分块 + 1h 前缀缓存」优化方案书

- 版本：v1.2（按 ≥512K 上下文重做极限推演；省略重复字幕等榨干型优化）
- 日期：2026-12-22
- 适用项目：视频工具箱-TypeScript（`D:\Agent Work\软件开发\视频工具箱-TypeScript`）
- 涉及模块：`packages/agent-core`、`packages/calib`、`apps/agent-host`、`python/calib_mcp_server.py`、`engine/src/features/pipeline`、桌面端流水线 UI

> 修订记录
> - v1.1：修正运行时配置（不再误用 `data/ai_config.json`）；缓存改为供应商无关的通用方案。
> - v1.2：窗口基线改为 **≥512K**（客户端 `ai.contextTokens=0` 兜底出的 128,000 只是兜底值，不作为设计依据）；按 512K 做「榨干上下文」的极限推演：全量知识包进稳定前缀、动态后缀最小化、工具循环归零、自适应大块与并发、TTL 经济性。

---

## 1. 背景

### 1.1 触发问题（实测素材与真实配置）

素材：`《엔드필드》 귀여움주의： 케르 이벤트 스토리 「내 소원은 벌꿀 와플」🍓2026.12.18 금.zh.srt`

| 指标 | 实测值 |
|---|---|
| cue 总数 | 1466 |
| 完整字幕表（`#序号 时间 + 正文行`）字符数 | 77,274 字符 |
| 估算 token（整份字幕，多行格式） | 约 4–5.5 万 token；紧凑单行格式可再降 15–25% |
| 本次实际 PLAN 分块 | 37 块，每块 37–40 条 cue（按 `maxCues=40 / maxChars=6000` 切的） |
| 按现行 R1 预设（`maxCues=80 / maxChars=12000`）重算 | 19 块，平均 77.2 条 cue/块，最多 80 条 |
| 并发相关 | `calib_concurrency=3`（窗口并发 3 路，`prefetchWindow = concurrency × 3`） |

**运行时实际生效的配置（已核对进程与文件）：**

| 项 | 实际值 | 来源 |
|---|---|---|
| 桌面端 userData 目录 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\userData`（Electron 启动参数 `--user-data-dir=…\userData`） | 运行中的 electron 进程命令行 |
| 实际配置文件 | `userData\settings.json` | `agent_host_client.py:39 load_proposer()` 先读 `userData/settings.json`，读不到才回退 `data/ai_config.json` |
| 接口地址 | `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`（OpenAI 兼容协议） | `userData/settings.json → ai.baseUrl` |
| 文本模型 | `deepseek-v4.1-flash-1214` | `userData/settings.json → ai.textModel` |
| 上下文窗口 | **至少 512K**（模型能力基线；客户端 `ai.contextTokens=0` 时 `load_proposer` 落到兜底值 128,000，`ai.discovered.contextTokens=128000` 也只是探测 fallback，**不能当真实上限**） | 用户确认 + `agent_host_client.py:89` |
| 校准分块设置 | `chunkCues=80`、`maxChars=12000`、`thinking=true`、`reasoning_effort=medium`、`style=rewrite`、`agentV3=true` | `userData/settings.json → calib` |
| 单发与输出上限 | `singleShot=true`，单发 `maxTokens=16000`，role `maxTokens=32768`、`timeoutMs=180000` | `agent_host_client.py:77-91`、`agent-proposer.ts:443-463` |
| `data/ai_config.json` | **旧版配置仓（`glm-4.7-flash`、`calib_context_tokens=1000000` 等），桌面端运行时不读它** | 不能当作实际配置依据 |

> 窗口生效值改造：解析优先级改为「用户显式设置（`ai.contextTokens` > 0）→ `calib_context_tokens` → 模型能力表/探测的已知窗口 → 兜底 128000」；方案预算统一按**至少 512,000**推演，配置更大时按比例扩展，遇到只有 128K 的模型自动降档到精简模式（见 4.5.8）。

当前存在的问题：

1. **分块是机械切的**：`calib_plan` → `python/calib_engine_adapter.py:153 plan()` → `engine/src/features/calibrate/calib_ai_agent.py:869 plan_chunks()`，只按 `maxCues / maxChars` 阈值切，再向前回退最多 4 条找句子边界 / 时间间隙（≥800ms）。AI 没有分块权。
2. **每块只投喂本块切片**：`agent-proposer.ts:678 userParts()` 只把 `chunk.cues` 拼进 prompt；`llm-proposer.ts:106` 同样是「本块字幕」。模型看不到整片剧情、专名延续、前后语气，块与块之间是上下文孤岛。
3. **AI 自主分块钩子未接线**：`packages/calib/src/workflow/runner.ts:103-104` 已有 `planChunks` 声明，但全仓库没有任何传入/调用。
4. **计划与进度不一致**：09:51 的 PLAN 写死 37 块；10:22 同 lineage 续跑沿用旧 PLAN，即使现行预设能切成 19 块，UI 仍显示 `1/37 块`。计划没有文件化、没有 hash 校验。
5. **完全没有前缀缓存利用与统计**：`LlmUsage` 无缓存字段，响应里各家缓存命中字段被丢弃；`ContextBuilder` 超预算会剪掉前面 parts，可能破坏前缀稳定性。
6. **上下文被严重浪费**：窗口至少 512K，却只用了每块 3–5k 的切片；每块还可能走证据工具循环（多轮往返），而专名/官方参考这类全局知识本可以一次性放进稳定前缀，被所有块共享。
7. **进度阶段语义不完整**：PLAN 未完成前 `_chunk_progress()` 返回 `(0, 0)`，UI 只能显示 0/0 或 0%；没有「规划分块中…」状态，AI 分块标题/摘要无展示。

### 1.2 现状调用链（代码级）

```
engine pipeline._run_agent_round（pipeline.py:911）
  └─ host.lineage_start(params)               # round=“R1” / chunkConcurrency=3 / forced…
       └─ apps/agent-host/src/calib/service.ts execute()（:890）
            └─ new CalibWorkflow({... maxCues, maxChars, proposer, ...})
                 └─ packages/calib/src/workflow/runner.ts run()
                      OPEN  : calib_session_open      → sessionId / cueCount
                      PLAN  : calib_plan（MCP 工具）    → 确定性 plan_chunks 切块
                      PREPARE / PROPOSE / VALIDATE / FEEDBACK / COMMIT（逐块循环）
                        └─ AgentProposer.propose(input)（agent-proposer.ts:297）
                             ├─ collectTermEvidence（专名证据预检）
                             ├─ ContextBuilder.assemble(userParts(...))   # 仅本块 cues
                             └─ gateway.complete / AgentRuntime.run        # 单发或工具循环
                      MERGE → VERIFY（calib_finalize / calib_verify）→ CONSISTENCY → REPORT → DONE
```

进度消费链：

```
run.events.jsonl
  ├─ engine/src/features/_pipeline_daemon.py:405 _chunk_progress()
  │    total = 最近一条 step.finished(state=PLAN).data.chunks.length
  │    done  = step.finished(state=COMMIT).chunkId 去重数
  │    → 任务快照字段 chunkDone / chunkTotal
  └─ engine/src/features/pipeline/pipeline.py:793 _CalibEventTailer
       首次 _seed 静默播种 done/total；增量把 chunk.propose.finished / COMMIT / chunk.skipped
       转成流水线日志：[一校] 提交 chunk-007（7/37 块，19%）
```

### 1.3 需求约束（用户明确要求）

| 编号 | 要求 |
|---|---|
| R1 | 字幕**一次性完整投喂**，模型必须对全片有完整印象，不再一块一块看切片 |
| R2 | **拆分交由 AI 自主决定**（分几块、边界在哪、每块主题），程序只做校验与兜底 |
| R3 | **请求前缀写入上下文缓存，TTL = 1 小时**，并据此优化模型效率；**不针对某一家供应商特调，方案要通用** |
| R4 | **进度必须能正确识别**：规划中 / 规划完成总块数 / 逐块提交 / 跳过失败 / 续跑重试，都不出错 |
| R5 | **极限推演、榨干上下文、最大程度优化效率**：窗口按**至少 512K** 基线设计，把能放进稳定前缀的全局信息一次吃满，把每次调用的动态后缀和轮次压到最低 |

---

## 2. 目标与非目标

### 2.1 目标

- **G1 全文投喂**：同一轮（R1 / R2 / SUMMARY）内，所有模型调用共享同一份「全片字幕」固定前缀，模型在决策任何一条 cue 时都看得到整份字幕。
- **G2 AI 自主分块**：PLAN 阶段由 AI 阅读全文后输出分块方案 + 全片总纲（角色/专名统一译法、易错点、每块标题/摘要/起止范围）；程序只校验合法性与失败兜底。
- **G3 通用前缀缓存 + 1h TTL**：前缀稳定即可被任何支持前缀缓存的供应商复用；我方按 1 小时生命周期管理（建立 → 复用 → 续期 → 过期重建），命中情况归一化统计；供应商不支持或字段缺失时不报错、不阻塞。
- **G4 进度准确**：PLAN 前显示「规划分块中…」；PLAN 后 total 固定为 AI 块数；只认 COMMIT 推进度（同时新增按 cue 覆盖率加权的准确百分比）；跳过/失败单列；续跑沿用同一计划；换源重规划重置分母。
- **G5 极限效率**：在 ≥512K 窗口内把「全片字幕 + 全片术语/官方参考知识包 + AI 全片总纲」全部装入稳定前缀；动态后缀压到 <2k；工具循环归零（纯 single-shot）；AI 自适应大块（目标是 6–8 块，而不是 37 块）；预热探针确认命中后再放开并发；整轮尽量压在 1h TTL 内。
- **G6 不破坏既有硬契约**：只改中文行、英文行只读、时间轴/序号/行数不变、cue 不拆并不合并、标签与说话人标记保留、校验与裁断逻辑不变。

### 2.2 非目标

- 不做「一次 LLM 调用直接输出全片全部修改」：输出上限 16k/32k（含思考 token），1466 条全量改写约 25–35k 输出 token，随时截断；且无断点、进度只能 0→100%。
- 不改 R1/R2/SUMMARY 的校准口径与 prompt 规则本身（只在前面加全文语境、总纲与知识包）。
- 不改动下载 / 转录 / 翻译 / 发布等其它阶段。
- 不改变 MCP 的校验/提交接口语义（`calib_chunk_context`、`calib_validate_change`、`calib_commit_chunk`、`calib_finalize`、`calib_verify` 保持兼容）。
- 不对特定供应商的缓存字段、折扣、等待时间做硬编码特调。

---

## 3. 总体架构

```
┌────────────────────────────── 同一轮校准（R1）──────────────────────────────┐
│ OPEN                                                                        │
│   calib_session_open + calib_full_cues → 全量 cues（1466 条）                 │
│   渲染 COMPACT_SUBTITLE（单行紧凑、确定性、逐字节稳定）                        │
│   构建全局知识包（全片专名一次性提取/检索，确定性排序）                          │
│                                                                             │
│ PLAN（AI 自主分块 + 产出全片总纲；唯一一次带 tools 的调用，或纯文本也行）        │
│   前缀：[L1 规则] + [L3 全片字幕] + [L4 术语知识包(若有)]                     │
│   后缀：D0「输出分块计划 + 全片总纲」（无需全文再喂一遍）                        │
│   输出：overall + 术语统一决策 + 易错点 + chunks[{title,summary,start,end}]   │
│   程序校验 → 失败重试 ≤2 → 仍失败回退 calib_plan                              │
│   注册到 MCP session（calib_plan ranges）→ step.finished PLAN                │
│   写盘 plan.json（prefixHash / 计划 / 源 hash / lastWarmAt）                  │
│                                                                             │
│ 组装最终稳定前缀（每轮只做一次，之后所有块字节一致）                             │
│   L1 规则（2–4k）                                                            │
│   L2 tools：无（single-shot，不挂工具，省 schema 与工具轮）                    │
│   L3 全片字幕（紧凑格式，45–60k）                                             │
│   L4 全局术语/专名知识包（全片命中项，按需填至上限）                             │
│   L5 全片官方参考语料（全片实体一次性检索，按需填至上限）                        │
│   L6 AI 全片总纲（overall + 术语决策 + 易错点 + 每块标题摘要，3–8k）            │
│   ── 硬上限 calib_prefix_max_tokens（默认 360k，窗口 512k 的 ~70%）──          │
│                                                                             │
│ 预热探针（同前缀 + 极短后缀 + max_tokens 小）→ 首块单路 → 观测命中 → 放开并发   │
│                                                                             │
│ 逐块循环（n 个 AI 块，目标 n=6–8；每块一次 single-shot）                       │
│   messages 前缀 = L1..L6 原样不动（逐字节）                                   │
│   动态后缀：                                                                  │
│     D1 本块指令：chunk-003《…》仅处理 #201–#380（**不再重复字幕**，省 1–3k/块）  │
│     D2 邻块改动摘要（上一已提交块的术语决策/句尾衔接，≤1k）                      │
│     D3 输出指令/失败反馈（≤0.5k）                                              │
│   → 只输出本块需要改动的 cue（JSON 数组）→ 现有校验/裁断/提交链路不变           │
│   → TTL 看护：距上次前缀确认 ≥50min 且仍有块 → touch 续期；>60min → 重建         │
│                                                                             │
│ MERGE → VERIFY → CONSISTENCY → REPORT → DONE（沿用现有流程）                   │
└─────────────────────────────────────────────────────────────────────────────┘
```

进度视图：

```
state.entered PLAN ─────────► 任务卡/日志「规划分块中…」（分母未定，不显示 0/0）
step.finished PLAN (source=ai) ► total = AI 块数（如 8），cueTotal = 1466；UI：0/8 块 · 0%
step.started PROPOSE / chunk.propose.* ► 当前正在处理块（不计入 done）
step.finished COMMIT (chunkId) ► done+1（去重）；pct 按 cueDone / cueTotal 加权（更平滑准确）
chunk.skipped (chunkId) ─────► 跳过单列（不计入 done；分母不变）
```

---

## 4. 详细设计

### 4.1 数据契约

#### 4.1.1 PlanChunk（兼容扩展）

现有：

```ts
export interface PlanChunk {
  chunkId: string
  startIndex: number
  endIndex: number
  cueCount?: number
  textHash?: string
}
```

扩展（全部可选，旧消费方忽略即可）：

```ts
export interface PlanChunk {
  chunkId: string
  startIndex: number
  endIndex: number
  cueCount?: number
  textHash?: string
  title?: string        // 例：「开场白：许愿与华夫饼」
  summary?: string      // 1–2 句剧情/话题摘要（≤120 字）
}

export interface PlanMeta {
  source: 'ai' | 'fallback' | 'deterministic'
  overall?: string          // 全片总览（AI 给出）
  termDecisions?: string[]  // 全片术语/专名统一译法决策（AI 从全片视角给出，供所有块遵守）
  continuityNotes?: string[]// 跨块衔接/易错点（AI 给出）
  sourceSha256?: string     // 本次计划对应的源字幕 sha256；换源即重规划
  prefixHash?: string       // 前缀缓存指纹：endpoint + model + 采样参数 + 前缀文本 的 sha256
  prefixTokens?: number     // 前缀实测/估算 token
  generation?: number       // 计划代数；重规划 +1，进度消费端据此重置 done
  fallbackReason?: string
}
```

#### 4.1.2 `plan.json`（新增，写入 `<workDir>/plan.json`）

```json
{
  "version": 1,
  "generation": 1,
  "sourceSha256": "56c5f9…",
  "prefixHash": "7d0c9a…",
  "planSource": "ai",
  "overall": "整片为《엔드필드》角色凯尔的活动剧情，围绕「蜜糖华夫饼」展开……",
  "termDecisions": ["凯尔 / 凯尔希? 统一用「凯尔」…", "「벌꿀 와플」→「蜜糖华夫饼」"],
  "continuityNotes": ["第 3 块结尾的「그럼…」与第 4 块开头连读"],
  "prefixTokens": 312480,
  "layerTokens": { "rules": 3200, "subtitle": 50120, "glossary": 42100, "official": 210000, "plan": 5200 },
  "chunks": [
    { "chunkId": "chunk-001", "startIndex": 1, "endIndex": 180, "cueCount": 180,
      "title": "开场白：许愿与华夫饼", "summary": "角色登场，提出愿望……" }
  ],
  "lastWarmAt": "2026-12-22T02:40:12.000Z"
}
```

- 续跑/重试：`runner` 先读 `plan.json`；`sourceSha256` 一致且 chunks 通过覆盖校验 → 直接复用（不重规划、total 不变）；
- 源字幕变了 → 重新规划，`generation += 1`，新 PLAN 事件后进度分母重置；
- `prefixHash` 由端点标识（baseUrl 规范化 + model + 关键采样参数）+ 前缀文本 + 知识包内容共同决定。

#### 4.1.3 事件扩展（`WorkflowEvent`，全部向后兼容）

| 事件 | 新增字段（`data`） | 说明 |
|---|---|---|
| `step.finished PLAN` | `source`、`overall`、`termDecisions?`、`continuityNotes?`、`generation`、`prefixHash`、`prefixTokens`、`layerTokens`、`chunks[].title/summary` | 现有 `chunks` 数组保留，`_chunk_progress` 只读长度，不受影响 |
| `step.finished PLAN`（回退时） | `fallbackReason` | 日志打降级说明 |
| `plan.cache`（新增，可选） | `action: 'warm' \| 'renew' \| 'rewarm' \| 'miss'`、`prefixHash`、`prefixTokens`、`cachedTokens`、`cacheObservable` | 预热/续期/过期重建/提前失效打点，日志可观测 |
| `step.started PROPOSE`（现有） | `chunkTitle?` | 日志展示当前块标题用 |
| 其余 | 不变 | `chunk.propose.*`、`step.finished COMMIT`、`chunk.skipped`、`chunk.budget_skipped` 保持原样 |

### 4.2 OPEN：全文装载与窗口预算

1. MCP 增加只读工具 `calib_full_cues`（返回 `[{cueIndex,timing,lines[]}]`）；`calib_session_open` 原有字段不变。
2. 统一渲染函数 `renderFullSubtitle(cues, mode, round)`（紧凑确定性格式，例：`#[cueIndex] [start → end] ZH…｜EN…` 每条一至两行），**压缩 token 但不引入歧义**；禁止出现 runId/时间/块号等动态内容。
3. 窗口与预算解析（按 ≥512K 基线）：
   - `windowTokens` 解析优先级：`ai.contextTokens`（>0）→ `calib_context_tokens`（>0）→ 模型能力表 / 探测值 → 兜底 128000；
   - 用户已确认模型至少 512K → 方案以 `W = 512,000` 为基线；`W` 更大时按 `W / 512k` 线性放大各层预算；
   - 输出预留 `O = 32,768`（role 上限；单发实际 16,000），安全余量 `B = 8,192`；
   - 可用输入预算 `inputBudget = W − O − B = 471,040`（512K 基线）；
   - 动态后缀预留 `dynReserve = 8,192`；前缀硬上限 `prefixCap = min(calib_prefix_max_tokens, inputBudget − dynReserve) = 360,000`（默认 `calib_prefix_max_tokens=360000`，约窗口 70%）；
   - 若实际窗口只有 128K（兜底）：自动降档到「精简模式」（只保留 L1+L3+L6，不装 L4/L5 知识包；128K 下 `inputBudget = 128000 − 16000 − 4096 ≈ 107,904`，`prefixCap = min(70000, inputBudget − 8192) ≈ 70,000`，实测前缀约 62–70k，余量约 38k），保证任何窗口都不崩。

### 4.3 PLAN：AI 自主分块 + 全片总纲

#### 4.3.1 接入点

- 在 `runner.ts` 的 `OPEN` 之后、`calib_plan` 之前，调用 `options.planChunks?.(cues)`（现有钩子）：
  - 返回非空 `PlanChunk[]` → 走 AI 计划（`PlanMeta` 一并返回）；
  - 返回 `null` 或未提供 → 走现有 `calib_plan`（兼容旧入口 / mock 测试）。
- `apps/agent-host/src/calib/service.ts` 构造 `planChunks` 回调：
  - 用与 proposer 同一个 `LlmGateway`（可选独立 `planner` 角色，缺省复用 `proposer` 配置）；
  - 单次调用 `gateway.complete(role, { messages: [system(L1), user(L3 全文 + 若已备好 L4 知识包可加)], temperature: 0.1, maxTokens: 8192 })`；
  - 注意：知识包依赖全片专名提取，可在 OPEN 阶段先做（不依赖分块），因此**规划调用即可携带 L1+L3+L4**，与后续块前缀高度重合，直接完成前缀首次写入；
  - 尾部动态指令（分割线之后）：

    ```
    【任务】请通读全片字幕（必要时参考术语知识包），完成两件事：
    A. 给出全片总纲：overall（3–5 句）、termDecisions（全片专名/术语统一译法，逐条）、continuityNotes（跨块衔接与易错点）；
    B. 按剧情/场景/话题把全片分成若干连续块，并给每块 title / summary。
    【硬约束】
    1) 必须恰好覆盖 #1..#N：第一块 startIndex=1，最后一块 endIndex=N，相邻块 next.start = prev.end + 1，不重叠、不遗漏；
    2) 单块 cue 数上限 {maxBlockCues}（默认 320），估算改写输出 token 不超过单发预算的 60%（约 9,600 tokens）；
    3) 目标块数 {targetMin}–{targetMax}（长片默认 6–12；1466 条推荐 6–8 块，约 180–250 条/块）；
    4) 只在语义边界切：场景切换、话题/事件切换、说话人或时间大间隔；
    5) 只输出严格 JSON：{"overall":"…","termDecisions":["…"],"continuityNotes":["…"],"chunks":[{"title":"…","summary":"…","startIndex":1,"endIndex":180}]}
    ```

  - `maxBlockCues` 来自 `calib_ai_plan_max_cues`（默认 320，由输出预算反推，见 4.5.8）；`maxBlockChars` 默认 40000 或不设（以 cue 数为准）。

#### 4.3.2 输出解析与校验（程序只验不切）

`validateAiPlan(plan, cues, limits)` 校验项：

| 校验 | 规则 | 失败处理 |
|---|---|---|
| JSON 结构 | `overall` 为 string、`chunks` 非空数组，字段类型正确（`termDecisions/continuityNotes` 可缺省） | 重试 |
| 连续性 | 首块 `startIndex===1`；相邻 `next.start === prev.end + 1`；末块 `endIndex === N` | 重试 |
| 范围 | `1 ≤ start ≤ end ≤ N`，`cueCount === end-start+1` | 重试 |
| 重叠/遗漏 | 连续性推出 + 布尔数组全量核对 | 重试 |
| 单块上限 | `cueCount ≤ maxBlockCues`（且估算输出 ≤ 单发预算 60%） | 反馈超限块号要求细拆（第 2 次） |
| 块数 | `1 ≤ chunks.length ≤ N` | 重试 |

- 校验失败：把具体错误（如「chunk-003 的 endIndex=300，超出 N=1466」「第 4 块与第 5 块不连续：201 vs 204」）回给模型重出，**最多 2 次**。
- 仍失败 → 回退现有确定性 `calib_plan`（`planSource='fallback'`，`fallbackReason` 记录），发 `step.finished PLAN (source=fallback)`；流水线日志打 `[一校] AI 分块失败，已回退确定性分块：<原因>`。
- 程序兜底细分仅针对「AI 计划其余合法、个别块超限且不重拆」：按阈值均分该块并标 `split:chunk-003`，不改其它块边界。

#### 4.3.3 注册到 MCP session

- 扩展 `python/calib_mcp_server.py` 的 `calib_plan` 工具：
  - 入参新增可选 `ranges: [{startIndex, endIndex, title?, summary?}]`；
  - 带 `ranges` 时不再调确定性 `plan()`：按 ranges 建 `session.chunks`，做同样的覆盖校验；`chunkId` 顺序生成 `chunk-001…`；`chunk.textHash` 沿用 `make_chunk`；
  - 返回 `{sessionId, chunks, count, source: 'ai'}`。
- 不带 `ranges` 时行为不变（向后兼容）。

#### 4.3.4 R1 / R2 / SUMMARY 策略

| 轮次 | 分块来源 | 说明 |
|---|---|---|
| R1 | AI 读原始源字幕自动分块 + 总纲 | 生成 `plan.json`（generation=1） |
| R2 | 默认沿用 R1 块边界（可配置重规划） | 沿用便于对比一校/二校、进度与报告对齐；R2 重新渲染全文前缀与知识包并重新缓存 |
| SUMMARY | 沿用 R2 块边界（只读汇总） | 不强制 AI 分块 |

> R2 块边界按 cue 序号对齐，不依赖文本内容；R2 的 `prefixHash` 因文本变化自然不同。

### 4.4 PROPOSE：全文语境 + 本块任务

#### 4.4.1 Prompt 布局（极限版）

同一轮内，每条消息严格按以下顺序拼接，**L1–L6 为缓存前缀**（逐字节一致），动态后缀压到最低：

```
[system]  L1 系统提示（校准规则、输出契约；按轮次/风格固定；无任何动态内容）

[user]    L3 【全片字幕（只读语境，紧凑格式）】
              #1 00:00:00,000→00:00:02,120 ZH: … EN: …
              #2 …
              …（全部 1..N 条）
          L4 【全片术语/专名知识包】（若启用）
              来自校准库/术语库/官方参考，按全片实体一次性检索、确定性排序
          L5 【全片官方参考语料】（若启用）
              全片涉及的官方中文对照/剧情设定，按全局相关度排序填至预算上限
          L6 【全片总纲与分块】
              overall: …
              termDecisions: 1) … 2) …
              continuityNotes: …
              chunks: - chunk-001《…》#1–#180：…  …
          ══════════ 以上为缓存前缀（TTL 1h），以下为动态后缀 ══════════
          D1 【本块任务】chunk-003《…》，仅处理 #201–#380（180 条）。
              原文见上方【全片字幕】，不要重复输出未改动的 cue。
          D2 【邻块衔接】上一块结尾 #198–#200 已提交改动摘要 / 术语用法（≤1k）
          D3 【输出】只输出需要改动的 JSON 数组：[{"cueIndex":201,"text":"完整文本"}]
              （若有校验反馈/重试，只追加在这里）
```

关键变化（相对 v1.1）：

1. **D1 不再重复本块字幕**：全文已在 L3 中，按 cueIndex 范围定位即可；动态后缀从 3–5k 降到 <1k，且不会出现「前缀和本块字幕不一致」的风险。
2. **工具循环归零**：默认 single-shot，请求不挂 `tools`（OpenAI 协议里 `tools` 字段整体省略），省掉工具 schema 前缀与多轮往返（原 `maxTurns=6 / maxToolCalls=16`）。仅在配置 `calib_propose_tool_loop=true` 时才保留旧工具循环能力。
3. **证据/规则不再按块检索后塞进 D2**：改为 OPEN 阶段的全局知识包（L4/L5），一次构建、所有块共享、位于缓存前缀内；`collectTermEvidence` 预检保留作兼容路径或用于「本块应急补充」但默认关闭。
4. **动态段只有 D1–D3**：所有随块变化的东西都放在分割线后。
5. L2 tools 省略后，缓存前缀就是 `L1 + L3 + L4 + L5 + L6`；渲染顺序、JSON 键序、块排序全部固定。

#### 4.4.2 各路径保持一致

- **single-shot 路径**（默认）：messages = `[system(L1), user(L3+L4+L5+L6+D1+D2+D3)]`；`maxTokens` 默认 16000（按块大小可在 8000–32768 调整，受 role `maxTokens=32768` 限制）。
- **工具循环路径**（仅配置开启时）：首轮 messages 同上但带 `tools`（固定顺序/描述/Schema）；工具调用与结果追加在动态后缀之后；前缀不变。
- **裁断（adjudicate）**：同一前缀 + 裁断后缀（引用 L3 原文），不另拼精简 prompt。
- **fallback 修块 / consistency / audit**：同样 `prefix + 目标块`。
- 硬性验证：测试中断言同一轮所有块请求的 L1–L6 拼接结果完全相等；请求体在 auto 模式下只含标准字段（无 tools 时不含 `tools` 键）。

#### 4.4.3 输出与校验不变

- `ProposedChange[]` / `normalizeProposedChanges` / `calib_validate_change` / `calib_commit_chunk` 逻辑不变；
- 模型只输出本块 cueIndex 范围内的改动；越界会被现有校验拦截（`cue 不属于当前 chunk`）。

### 4.5 通用前缀缓存（TTL 1 小时）与效率优化

#### 4.5.1 设计原则：只依赖「前缀稳定」，不绑定供应商

1. **前缀稳定**：请求前导部分（L1 + L3/L4/L5/L6，+ 可选 tools）逐字节一致，任何支持上下文/前缀缓存的供应商都能复用这部分计算；是否支持、怎么计费、保留多久由供应商决定，不做特调。
2. **TTL = 1 小时是系统侧的缓存生命周期契约**：前缀 1 小时内视为有效；临近到期续期，过期重建；供应商实际缓存更短或不可观测时用命中反馈自适应，不假设固定行为。
3. **长前缀更依赖 TTL 看护**：前缀 300k+ 时一次冷重建代价高，续期动作必须自动化且可观测。

能力抽象（放在 `LlmGateway` 角色配置与 `LlmUsage` 归一化层，不写在业务代码）：

| 能力项 | 含义 | 默认 |
|---|---|---|
| `cacheMode` | `auto`（依赖自动前缀缓存）/ `explicit`（按角色声明在请求体附加显式缓存标记，如 `cache_control` + `ttl`）/ `off` | `auto` |
| `cacheObservable` | 响应是否提供缓存命中字段（归一化器自动识别） | 自动探测 |
| `cacheTtlSeconds` | 供应商声明或实测的缓存保留时间（可选） | 空 → 按系统 3600s 契约 |
| `cachePricing` | 缓存读计价系数（可选，仅报表用） | 不假设，默认 1.0 |

- `auto` 模式请求体保持标准 OpenAI 兼容格式，**绝不添加供应商私有字段**。
- `explicit` 模式仅在角色配置声明时启用，由 `llm.ts` 协议适配层附加；不按 baseUrl 硬编码判断。

#### 4.5.2 通用 usage 归一化

`packages/agent-core/src/llm.ts` 增加 `normalizeUsage(raw, customPath?)`，按顺序识别常见形态：

| 响应字段形态 | 读取 |
|---|---|
| OpenAI 兼容：`usage.prompt_tokens_details.cached_tokens`（或 `input_tokens_details.cached_tokens`） | `cachedTokens` |
| 自动缓存型：`usage.prompt_cache_hit_tokens` / `usage.prompt_cache_miss_tokens` | 命中 / 未命中 |
| 显式缓存型（Anthropic Message 协议风格）：`usage.cache_read_input_tokens` / `usage.cache_creation_input_tokens` | 读命中 / 写入量 |
| 其他兼容端点 | 可选配置 `calib_cache_usage_path`（点号路径） |
| 都找不到 | `cachedTokens = undefined`，`cacheObservable = false`；进程首次日志提示一次原始 usage 键名 |

```ts
export interface LlmUsage {
  promptTokens: number
  completionTokens: number
  cachedTokens?: number
  cacheWriteTokens?: number
  cacheObservable?: boolean
}
```

`LlmGateway` 的 `GatewayUsage` 增加 `cachedPromptTokens`、`cacheHitRate`（不可观测时为 `null`，不显示 0% 误导）。

#### 4.5.3 前缀构成与 `prefixHash`

```
prefixBytes =
  L1 system prompt(round, style)
+ L3 renderFullSubtitle(cues, mode, round)          // 紧凑确定性
+ L4 renderKnowledgePack(glossary/official, 排序确定)
+ L5 (与 L4 同一知识包渲染，按层预算切分，见 4.5.8)
+ L6 renderOverview(overall, termDecisions, continuityNotes, chunks[title/summary])
prefixHash = sha256(endpointId + model + 关键采样参数 + prefixBytes)
```

- `endpointId` 取 `baseUrl` 规范化值（去尾部 `/chat/completions`，不含 API Key）；换模型/换地址指纹变化。
- 同一轮内前缀只构建一次（`OPEN` 后、PLAN 前构建 L3/L4/L5；PLAN 完成后填 L6），之后所有块、裁断、重试字节不变。
- `prefixHash` 写入 `plan.json`；`ProposeCache` 的盐混入 `prefixHash`，防串用。

#### 4.5.4 缓存生命周期（TTL 1 小时，本系统自管）

每轮维护 `COLD → WARMING → WARM → RENEWING → EXPIRED` 与 `lastConfirmedAt`：

```
① 写入/预热
   - PLAN 调用已带 L1+L3(+L4)：算作前缀主体首次写入；PLAN 完成后补上 L6 形成最终前缀；
   - 立刻发「预热探针」：最终前缀 + 极短后缀（如「回复 OK」）+ max_tokens=4；
   - explicit 模式下这里补发显式缓存标记。
② 确认
   - 探针后首块（chunk-001）用并发 1；返回后读归一化 cachedTokens：
     · 可观测且 >0 → WARM，放开并发（4.5.5）；
     · 可观测且 =0 → 记一次 miss，不阻塞，按 4.5.5 降级试探；
     · 不可观测 → 不等待、不猜测，直接正常跑。
③ 复用
   - 同轮所有块/裁断/重试共享同一前缀；每次成功请求刷新 lastConfirmedAt；
   - 可选通用延迟 `calib_prefix_warmup_delay_ms`（默认 0），供实测需要短暂等待的端点使用。
④ 续期（TTL=3600s，提前量 lead=600s）
   - now - lastConfirmedAt ≥ 3000s 且仍有未完成块 → 发 touch 探针（同前缀 + 极短后缀 + max_tokens=4）→ 刷新 lastConfirmedAt，记 plan.cache{action:'renew'}；
   - 完整读取一次 360k 前缀的成本若命中只是一次缓存读；不命中相当于一次重写，仍优于续期后所有块全价。
⑤ 过期重建
   - now - lastConfirmedAt ≥ 3600s（停顿、重启、resume 间隔过久）→ 置 COLD → 预热探针 → 继续，记 plan.cache{action:'rewarm'}。
⑥ 提前失效自适应（可观测时）
   - 距上次确认 <3000s 就连续 2 个业务块 cachedTokens===0 → 判定实际缓存提前失效 → 立即补预热探针，并把本轮后续续期间隔缩短为「观测有效期 × 0.8」，日志写明；不改全局配置。
```

- 续跑读 `plan.json.lastWarmAt`：按上述规则直接继续 / 续期 / 重建；已提交块重放不消耗 LLM 调用。
- 所有动作通过 `plan.cache` 事件和日志审计，不依赖供应商私有接口。

#### 4.5.5 预热后的自适应并发

- `chunkConcurrency` 默认 3，上限从 4 放宽到 **8**（`VT_CALIB_CHUNK_CONCURRENCY` 1–8 钳制），窗口按 `min(剩余块数, chunkConcurrency)`。
- 预热探针 + 首块（chunk-001）并发 1：
  - 首块 `cachedTokens > 0` → 直接开满 `chunkConcurrency`；
  - 首块 `cachedTokens === 0`（可观测）→ 2 路小窗口试 chunk-002/003，仍全 0 → 本轮降串行并警告 `[缓存] 未观测到前缀命中，本轮按串行执行`；
  - 不可观测 → 探针成功即开满并发。
- 块数少（6–8 块）时并发 3 约 2–3 批即可完成主体，1h TTL 足够覆盖；大窗口/API 限流宽松时可调高。

#### 4.5.6 上下文预算与裁剪保护（512K 基线）

- `windowTokens = 512,000`（模型至少 512K；更大窗口按比例扩展）。
- 全文模式预算公式（不再用 `blockBudget(W)=min(floor(W×0.6), W−O−B)`）：
  - `inputBudget = windowTokens − roleMaxOutput(32768) − safety(8192) = 471,040`；
  - `prefixCap = min(calib_prefix_max_tokens(默认 360000), inputBudget − dynReserve(8192))`；
  - 约束：`prefixTokens + dynamicTokens ≤ inputBudget`，且 `dynamicTokens ≤ dynReserve`（alert 若超）。
- `ContextBuilder` 改造：
  - `ContextPart` 增加 `protected?: boolean`；裁剪循环跳过 protected；
  - 新增 `PartKind`：`'full-subtitle' | 'knowledge-glossary' | 'knowledge-official' | 'overview'`，固定排序在 `system` 之后、`chunk-cues` 之前；
  - 预算按上式传入；只裁剪动态段（evidence → 低相关 hot-rules → spill → microcompact digest）；全文模式下动态段极小，几乎不触发裁剪；
  - 若「protected 前缀 + 最小动态段」仍超 `inputBudget`：**不裁剪全文**，抛明确错误 `上下文超限：全文前缀约 X + 最低动态需求 Y > 可用输入预算 Z，请更换更大窗口模型、调低 calib_prefix_max_tokens 或关闭全文模式`。
- `layerTokens` 与 `needsBisect` 写入报告，便于核对。

#### 4.5.7 缓存度量与成本口径（不假设价格）

- `ProposerUsage.llm[role]` 增加 `cachedPromptTokens / cacheHitRate / cacheObservable`；`WorkflowReport.usage` 透出；
- 日志汇总行：`[一校] 前缀缓存：prefix ≈ 312480 tokens（rules 3k / sub 50k / glossary 42k / official 210k / plan 5k）· 探针 1 · 续期 0 · 命中块 7/8（87.5%，可观测）`；不可观测时 `命中率未知（端点未返回缓存字段）`。
- 成本口径：只报原始 token（`promptTokens / cachedPromptTokens / uncachedPromptTokens / completionTokens`）；不做价格假设；可选 `calib_cache_price_ratio`（默认 1.0）仅用于报表参考；`maxTotalTokens` 仍按真实 `promptTokens + completionTokens` 保守计数。

#### 4.5.8 极限推演：512K 上下文的榨干式利用与效率最大化

##### A. 预算分层（512K 基线，总前缀硬上限 360k）

| 层 | 内容 | 预算上限（tokens） | 是否必需 | 说明 |
|---|---|---:|---|---|
| L1 | 校准规则/输出契约 | 4,000 | 是 | 固定文本，不含动态内容 |
| L2 | tools | 0 | — | single-shot 不挂工具；开启工具循环时才占 ~1–2k |
| L3 | 全片字幕（紧凑 zh+en） | 60,000 | 是 | 实测 1466 条约 45–55k |
| L4 | 全局术语/专名知识包（校准库、术语表、会话内全部命中项） | 120,000 | 否（默认开） | 全片一次性提取/检索，确定性排序；不按块变化 |
| L5 | 全片官方参考语料（游戏 wiki/官方中文对照，全片实体一次性拉取） | 180,000 | 否（默认开，受内容量限制） | 同上，按全局相关度排序填到预算上限 |
| L6 | AI 全片总纲（overall/termDecisions/continuityNotes + 各块标题摘要） | 8,000 | 是 | PLAN 产出；给所有块统一口径 |
| **前缀合计** | L1+L3+L4+L5+L6 | **≤360,000** | | 内容不足上限时不硬凑（不填充无意义文本）；实际大小记入 `layerTokens` |

- **填充策略**：按 L1 → L3 → L6（必需层，约 65k）→ L4 → L5 的顺序填；L4/L5 每次按「全片所有实体」一次性检索，按确定性全局相关度排序逐条装入，直到内容耗尽或触达各层/总上限；排序结果与截断规则固定，同一轮内字节稳定。
- **为什么敢把 300k+ 塞进前缀**：这些内容只在首次写入付一次全价，之后被所有块/裁断/重试以缓存读复用；每多塞一块稳定知识，节省的是「每块重复做证据检索/工具调用」的 N 倍开销与跨块译名漂移。

##### B. 动态后缀压到最小

| 段 | 原方案（v1.1） | 极限版（v1.2） | 节省 |
|---|---|---|---:|
| D1 本块任务 | 重列本块 70–80 条 cue（约 2.5–4k） | 只写 `chunk-003 #201–#380`，原文看 L3（≈0.1k） | ≈2.5–3.9k/块 |
| D2 证据/规则 | 每块按块检索结果（≈1–2k） | 进 L4/L5 前缀后不再出现；仅留邻块改动摘要 ≤1k | ≈0.5–1.5k/块 |
| D3 输出/反馈 | ≈0.3k | ≈0.3k | — |
| 合计动态 | ≈3.5–6k | **<1.5k** | 约 −70% |

##### C. 工具循环归零

- 默认 single-shot：请求体省略 `tools`，`AgentRuntime` 工具轮不启用；原每块 `maxTurns=6 / maxToolCalls=16` 的潜在多轮 → **每块 1 次调用**。
- 省下的不只是输出/工具往返延迟，还有每块重复的系统+工具 schema 前缀和中间观测 token。

##### D. 块大小与块数的极限推演（核心公式）

- 单次输出为「需要改动的 cue JSON 数组」：平均每条改动输出 ≈ `f × (中文字符数/1.6 + ~10 JSON 开销)`；本片 zh 平均 15.5 字符，若改动比例 `f=0.6–0.8` → 约 10–16 tokens/cue。
- 单发 `maxTokens=16000`，扣除思考/重试余量按 60% 可用 → 最多约 `9600 / 13 ≈ 740` 条 cue/块；若把单发上限提到 role 的 32768（可用 60% ≈ 19.6k）→ 约 1,500 条 cue/块。
- **理论下限**：32768 输出下 1466 条可 1 块（太险，截断即全废）；16000 输出下理论 2 块（≈733 条/块）。**不推荐**：一块失败=整片重来、进度只有 0→50→100%、长输出质量下滑。
- **推荐极限档**：`maxBlockCues=320（默认）`、长片目标 `6–8 块`（≈180–250 条/块，输出约 2.4–4k tokens，含思考余量充足）；保留重试隔离与约 12–16% 的进度步长（8 块）；块数再少（如 4 块）也可通过配置 `calib_ai_plan_target_blocks` 调整。
- 与旧 37 块对比：业务调用 37 → 6–8；块内前缀读取次数降 80%+；单块失败重试代价约为全片的 1/8–1/6（旧方案 1/37 但调用与总开销高得多），而 single-shot + 充足输出余量使失败率显著下降；块内截断按 cue 中点动态二分重试（见 4.7），不必整片重来。

##### E. 极限效率账单（估算，公式化）

设前缀 `P`，块数 `n`，每块动态 `S≈1k`，输出 `O≈4k`；首次写入按全价，之后 `n+1` 次前缀读取（探针 1 + 块 n）按供应商缓存系数 `r`（0=免费、1=同价）计：

`等价输入 token ≈ P × (1 + (n+1) × r) + n × S`

| 配置 | P | n | r=1（同价） | r=0.5 | r=0.25 | r=0 |
|---|---:|---:|---:|---:|---:|---:|
| 精简（窗口只有128K时降档） | 60k | 8 | 600k | 330k | 195k | 60k |
| 标准（全文+总纲） | 70k | 8 | 700k | 385k | 227.5k | 70k |
| **榨干（+全量知识包）** | **360k** | **8** | **3,600k** | **1,980k** | **1,170k** | **360k** |
| 对比：旧方案 37 块×4k，无全文 | 4k | 37 | 148k + 工具轮 | — | — | — |

读法：
- 供应商缓存读越便宜（r 越小），越应该把知识包塞满前缀；r=0.5 时 360k 前缀比 60k 前缀多花约 1.65M 等价 token，但换来的是每块零工具轮、全片统一术语/官方参考、跨块一致性和更少调用；
- 若端点**不返回缓存字段/不以折扣计费**（r=1 且不可观测），默认降档到「标准」或让用户关闭知识包层（`calib_prefix_kb_enabled=false`），由配置控制，不盲目烧钱；
- 本方案默认 `kb enabled = true` 但设置层上限与总上限（360k），并在日志中打印实际 `layerTokens`，方便按实测命中率调 `calib_prefix_max_tokens`。

##### F. 延迟与调用次数（估算）

- 旧：≥37 次块调用 + 可能的工具轮；并发 3 → ≥13 批；每批 30–90s → 主体 ≥7–20 分钟。
- 极限版：1 次 PLAN + 1 次探针 + 1 次首块 + 7 块并发（并发 3 → 3 批）+ CONSISTENCY 等收尾；业务调用约 10 次 → 批次数约 5；每批 30–90s（思考模型可能更长）→ 主体约 3–8 分钟，通常远小于 1h TTL，基本不触发续期；若长片或排队跨过 50 分钟由 TTL 看护自动 touch。

##### G. 仍然保留的“不榨干”边界（防过度优化）

1. **不一次调用出全片**（见 2.2）。
2. **不跳过校验/裁断/最终 VERIFY/CONSISTENCY**：全局术语已进 L6，但最终一致性扫描保留，捕获漏网。
3. **不为了填满而填垃圾**：知识包内容不足时不凑字数；`layerTokens` 如实记录。
4. **不把动态内容塞前缀**：L1–L6 任何字节在轮内变化都会导致缓存整体失效；有单测断言。
5. **不默认关闭工具作为唯一路径**：保留 `calib_propose_tool_loop=true` 回退开关（个别块复杂专名问题时开启）。

### 4.6 进度识别（准确性与一致性）

#### 4.6.1 事件到 UI 的映射

| 时机 | run.events.jsonl 事件 | `_chunk_progress()` | 流水线日志（tailer） | 任务卡/UI |
|---|---|---|---|---|
| 进入 PLAN | `state.entered state=PLAN` | `(0,0)` | `[一校] 正在由 AI 规划分块（全文 1466 条）…` | 「规划分块中…」 |
| AI 计划确定 | `step.finished PLAN`（chunks/source/overall/generation/prefixHash/prefixTokens/layerTokens） | `(0, N)`，N=AI 块数 | `[一校] AI 分块完成：8 块（prefix 312480 tokens）` + 块标题列表 | `0/8 块 · 0%` |
| 回退确定性分块 | `step.finished PLAN`（source=fallback, fallbackReason） | `(0, N)` | `[一校] AI 分块失败，已回退确定性分块：…` | 同上 |
| 预热/续期/重建/失效 | `plan.cache` | 不变 | 对应文案（预热/续期/重建/提前失效） | 不变 |
| 块内提议 | `chunk.propose.started/finished` | 不变（不计入 done） | `chunk-003 提议完成（改动 52 条）` / 失败原因 | 可选「正在处理 chunk-003《标题》」 |
| 块提交 | `step.finished state=COMMIT`（顶层 chunkId） | `done.add(chunkId)` → `(k, N)` | `[一校] 提交 chunk-003（3/8 块，38%）` | `3/8 块 · 38%`（pct 按 cue 加权） |
| 块跳过 | `chunk.skipped`（顶层 chunkId） | 不计入 done | `[一校] 跳过 chunk-004：原因…` | 分母不变，可标「已跳过 n 块」 |
| 预算耗尽 | `chunk.budget_skipped` | 不计入 done | 日志说明 | 同上 |
| 计划重做（源变更） | 新 `step.finished PLAN`（generation+1） | 新 chunks 作 total，清空不属于新 plan 的 done | `[一校] 源字幕已变化，重新分块：新计划 9 块` | 分母重置，从 0 开始 |

#### 4.6.2 进度计算规则（单源、按 cue 加权）

- `total` = 最后一条 `step.finished(state=PLAN)` 的 `data.chunks.length`（AI 或 fallback 不变）。
- `chunkDone` = 同 generation 内 `step.finished(state=COMMIT)` 的 `chunkId` 去重数且 `chunkId ∈ plan.chunkIds`。
- **`cueTotal = N`（cue 总数）、`cueDone = Σ(已提交块 cueCount)`**；`pct = floor(cueDone / cueTotal × 100)`。AI 块大小不均时按 cue 加权的百分比更平滑、真实（避免 8 块里小块先提交时百分比虚高）。
- `skipped` = `chunk.skipped` / `chunk.budget_skipped` 的 `chunkId` 去重数（仅展示，不并入 done）。
- 兼容旧事件无 `generation` → 视为 1；无 `source` → `deterministic`；旧字段 `chunkDone/chunkTotal` 保留，新增可选 `cueDone/cueTotal`。
- 并发窗口不改变计数；只有 COMMIT 推进；同 chunk 多次 COMMIT 去重；`resume.replay` 不重复计数。

#### 4.6.3 消费端改动

- `engine/src/features/_pipeline_daemon.py:405 _chunk_progress()`：按 4.6.2 解析（按最新 PLAN 的 chunkId 集合过滤 COMMIT；跟踪 generation；新增 cueDone/cueTotal 计算）；快照 `chunkDone/chunkTotal` 契约不变，可增字段 `cueDone/cueTotal`。
- `engine/src/features/pipeline/pipeline.py:793 _CalibEventTailer`：PLAN 的 source/overall/title/layerTokens、`plan.cache`、`state.entered PLAN` 日志；COMMIT 文案不变；pct 改用 cue 加权。
- 桌面端任务卡（`apps/desktop/src/renderer/src/features/pipeline/`）：calib 阶段 running 且 `chunkTotal === 0` 显示「规划分块中…」；`chunkTotal > 0` 显示 `块 chunkDone/chunkTotal · pct%`，pct 取 cue 加权。

### 4.7 异常与降级矩阵

| 场景 | 行为 | 对外表现 |
|---|---|---|
| Planner 超时 / 网络失败 | 重试 1 次（网关 retry），失败 → fallback 确定性 `calib_plan` | `source=fallback`，日志说明 |
| Planner 输出非法 JSON / 校验不过 | 带错误重出 ≤2 次 → 仍失败 → fallback | 同上；报告记 `fallbackReason` |
| 整份字幕+知识包超预算 | OPEN 预算检查：按填充策略截断 L4/L5（不裁 L1/L3/L6）；仍超 → 报错退出，不静默裁全文；`calib_full_context=0` 回旧模式 | 错误原因明确；`layerTokens` 可核对 |
| 单块输出截断（finish_reason=length） | 该块动态二分（按 cue 中点拆两半重试，前缀不变）；二次仍失败 → 标记块失败并继续其它块 | 现有 truncated 分支 + 块拆半日志 |
| 分卷降级（可选） | 全文超窗口且无法调大：按 AI 分块把 2–4 个相邻块合并为一卷，卷内全文 + 前卷摘要；progress 仍按最终块计数 | 日志标「分卷全文模式」 |
| 端点不支持缓存/无字段 | 不报错、不等待；前缀仍稳定；命中率显示「未知」；配置可关知识包降成本 | 日志说明 |
| 缓存提前失效（可观测时连续 2 块命中=0） | 补预热探针 + 缩短本轮续期间隔（观测有效期 ×0.8） | `[缓存] 前缀提前失效，已重建…` |
| 缓存过期（>1h） | 下一个窗口前自动 re-warm（同前缀小请求） | 「缓存已过期，重新预热」 |
| 首块命中=0 且可观测 | 2 路试探后仍 0 → 本轮串行，打警告 | `[缓存] 未观测到前缀命中，本轮按串行执行` |
| 单块超大（planner 未遵守） | 校验拒绝并反馈重拆；仍超 → 程序均分该块标 `split` | 日志说明 |
| 块上下文被内容审核拦截 | 沿用现有 `content_inspection` 处理 | 现有行为 |
| 取消（用户停止） | 现有取消链：`host.lineage_cancel`；已提交块保留事件流 | 现有行为 |
| 续跑 | 读 `plan.json`：同源 hash 直接复用计划（不重规划、total 稳定）；按 `lastWarmAt` 判断续期/重建 | 「沿用 AI 分块计划：8 块」 |
| 旧调用/旧 mock（无 planChunks） | 走原 `calib_plan`（`source=deterministic`） | 行为不变 |

### 4.8 配置项

新增设置（`userData/settings.json` 的 `calib` 段 / 环境变量覆盖）：

| 键 | 默认 | 说明 |
|---|---|---|
| `calib_ai_plan` | `true` | 开启 AI 自主分块（false 回退确定性 `calib_plan`） |
| `calib_full_context` | `true` | 开启全片字幕前缀投喂 |
| `calib_prefix_kb_enabled` | `true` | 是否把 L4/L5 全局知识包装入前缀（false = 精简档，约 70k） |
| `calib_prefix_max_tokens` | `360000` | 稳定前缀硬上限（512K 窗口的约 70%；更大窗口按比例可调） |
| `calib_prefix_glossary_max_tokens` | `120000` | L4 术语/专名知识包上限 |
| `calib_prefix_official_max_tokens` | `180000` | L5 官方参考语料上限 |
| `calib_propose_tool_loop` | `false` | 是否保留旧工具循环（默认 single-shot 不挂 tools） |
| `calib_ai_plan_max_cues` | `320` | AI 单块 cue 数硬上限 |
| `calib_ai_plan_target_blocks` | `8` | 给 planner 的目标块数（长片 6–12 区间；1–64 钳制） |
| `calib_prefix_cache_mode` | `auto` | `auto` / `explicit` / `off` |
| `calib_prefix_cache_ttl_sec` | `3600` | 前缀缓存 TTL（1 小时） |
| `calib_prefix_cache_keepalive_lead_sec` | `600` | 提前续期余量（50 分钟触发 touch） |
| `calib_prefix_warmup_delay_ms` | `0` | 预热探针后可选延迟（通用开关） |
| `calib_cache_usage_path` | 空 | 自定义 usage 缓存字段路径 |
| `calib_cache_price_ratio` | `1.0` | 仅报表用的缓存读计价系数 |
| `calib_plan_model` | 空（复用 calibrate 模型） | 可选独立 planner 角色 |
| `calib_concurrency` / `VT_CALIB_CHUNK_CONCURRENCY` | `3`（1–8 钳制） | 并发上限从 4 放宽到 8 |

环境变量：`VT_CALIB_AI_PLAN=0/1`、`VT_CALIB_FULL_CONTEXT=0/1`、`VT_CALIB_PREFIX_CACHE_MODE`、`VT_CALIB_PREFIX_CACHE_TTL_SEC`、`VT_CALIB_WARMUP_DELAY_MS`。

---

## 5. 成本与性能评估（以本次素材估算，512K 基线）

假设：L1 3.2k、L3 字幕 50k、L4 术语 42k、L5 官方 210k、L6 总纲 5.2k → **P≈310–360k（榨干档）**；精简档 P≈60–70k；n=8 块（≈180 条/块）；动态 S≈1.2k/块；输出 O≈4k/块；r 为供应商缓存读系数。

### 5.1 输入侧对比

| 方案 | 每次 prompt | 调用数 | 等价输入 token（公式） |
|---|---|---|---|
| 旧方案：37 块 × 本块切片 | 3–5k | 37 + 工具轮 | ≈150–200k（无全局上下文） |
| 全文无缓存（8 块，P=60k 精简） | 61k | 8 | ≈500k |
| **榨干档 + 缓存（P=360k，8 块）** | 361k（其中 360k 命中） | 1 写 + 9 读 | `360k×(1+9r)` + 10k；r=0.5 → 1.99M；r=0.25 → 1.17M |

结论：榨干档的**绝对 prompt token 显著高于旧方案**，它买的是「全片统一语境 + 零工具轮 + 更少调用 + 更低重试代价」。只有当缓存读有折扣（r<1）或你愿意用 token 换质量时才默认开启；若端点无缓存折扣/不可观测，配置 `calib_prefix_kb_enabled=false` 回落精简档（≈60k 前缀），仍保留全文+总纲+无工具轮的核心收益。

### 5.2 延迟与调用次数

- 旧：≥37 批调用（并发 3 → ≥13 批）。
- 新：PLAN 1 + 探针 1 + 首块 1 + 剩余 7 块（并发 3 → 3 批）= 约 5 批；主体约 3–8 分钟（思考模型可能更长），通常远低于 1h TTL；长片跨 50 分钟自动 touch 续期。

### 5.3 Token 统计口径

- `WorkflowReport.usage.llm[role]` 新增 `cachedPromptTokens / cacheHitRate / cacheObservable`；
- `maxTotalTokens` 仍按真实 `promptTokens + completionTokens` 保守计数，另列 `uncachedPromptTokens` 与可选等价参考（`calib_cache_price_ratio`）；
- 日志汇总含 `layerTokens` 与命中率，便于按实测调 `calib_prefix_max_tokens`。

---

## 6. 改动清单（文件级）

| # | 文件 | 改动内容 |
|---|---|---|
| 1 | `packages/agent-core/src/llm.ts` | `LlmUsage` 加 `cachedTokens/cacheWriteTokens/cacheObservable`；`normalizeUsage()` 覆盖 4.5.2 通用形态；`complete()/stream()` 返回归一化 usage；`LlmRequest` 可选 `cacheHint`（仅 explicit 模式附加） |
| 2 | `packages/agent-core/src/llm-gateway.ts` | `GatewayUsage` 加 `cachedPromptTokens/cacheHitRate/cacheObservable`；`meter()` 统计；`LlmRoleConfig` 加 `cacheMode?/cacheTtlSeconds?/cachePricingRatio?`；不按 baseUrl 做供应商判断 |
| 3 | `packages/calib/src/workflow/proposer.ts` | `ProposeInput` 加 `fullContext?: { subtitleText; knowledgeGlossary?; knowledgeOfficial?; overviewText; prefixHash }`；保持 `ChunkContext` 兼容 |
| 4 | `packages/calib/src/workflow/agent-proposer.ts` | 新增 `renderFullSubtitle()`（紧凑确定性）、`renderOverview()`、`buildPrefixParts()`；`userParts()` 前置 L3–L6 标 protected；D1 只写范围不重列字幕；默认 single-shot 不带 tools；透出 cached 信息；预算改读 options |
| 5 | `packages/calib/src/workflow/llm-proposer.ts` | `buildLlmProposePrompt()` 同步加全文/总纲/知识包前缀（兼容路径） |
| 6 | `packages/calib/src/context/builder.ts` | `PartKind` 加 `'full-subtitle' | 'knowledge-glossary' | 'knowledge-official' | 'overview'`；`protected?: boolean`；裁剪跳过 protected；全文预算用 `inputBudget`（4.5.6）；`needsBisect` 仅动态段 |
| 7 | `packages/calib/src/workflow/runner.ts` | 接 `planChunks` 并传全文 cues；`validateAiPlan()` 校验/重试/fallback；PLAN 事件带 `source/overall/termDecisions/continuityNotes/generation/prefixHash/prefixTokens/layerTokens/chunks[].title/summary`；`plan.json` 读写/续跑复用；全局知识包一次性构建（确定性、按层上限）；`plan.cache` 事件；预热探针 + 首块单路 + 自适应并发；TTL 看护（50min touch / 1h re-warm / 提前失效）；`prefixHash` 混入 `proposeCacheSalt`；`WorkflowReport` 加 `planSource/prefixHash/planTitles/layerTokens/cache`；进度新增 `cueDone/cueTotal` |
| 8 | `packages/calib/src/workflow/events.ts` | `WorkflowEventType` 加 `'plan.cache'`；类型注释更新 |
| 9 | `apps/agent-host/src/calib/service.ts` | 构造 `planChunks`（规划调用 + 解析/重试/兜底，可带 L4 知识包）；传 `fullContext` 给 proposer；按配置传 `contextTokens/prefixMaxTokens/layerBudgets/ttl/lead/warmupDelay/cacheMode/toolLoop`；`windowTokens` 解析改为「显式设置 > calib_context_tokens > 模型能力表/探测 > 128000」；状态记录 `planSource/prefixHash/layerTokens` |
| 10 | `python/calib_mcp_server.py` | `calib_plan` 支持可选 `ranges`（AI 计划注册，校验全覆盖后建 chunks）；新增只读工具 `calib_full_cues`；其余接口不变 |
| 11 | `python/calib_engine_adapter.py` | 不改 `plan()`（继续 fallback）；如 `calib_full_cues` 走 adapter 则加小函数 |
| 12 | `engine/src/features/_pipeline_daemon.py` | `_chunk_progress()` 按最新 PLAN 的 chunkId 集合过滤 COMMIT，支持 generation 重置；新增 `cueDone/cueTotal`（兼容旧事件） |
| 13 | `engine/src/features/pipeline/pipeline.py` | `_CalibEventTailer` 解析 PLAN source/title/layerTokens、`plan.cache`、`state.entered PLAN`；COMMIT 文案不变、pct 用 cue 加权 |
| 14 | `apps/desktop/src/renderer/src/features/pipeline/` | calib 阶段 running 且 `chunkTotal===0` 显示「规划分块中…」；有 chunkTotal 时显示 `done/total 块 · pct%`（cue 加权）；可选当前块标题 |
| 15 | `engine/src/features/pipeline/agent_host_client.py` | `contextTokens` 回退链修正并在日志打印生效窗口；新配置键支持读 `userData/settings.json` 的 `calib` 段（`data/ai_config.json` 仅旧兜底） |

---

## 7. 实施计划（可独立验收）

### Phase 1：全文前缀 + 通用缓存观测（不改分块）
- 4.2 / 4.4 / 4.5.2 / 4.5.3 / 4.5.6 / 4.5.7；
- 先让现有确定性 `calib_plan` 的块带全文前缀跑通，验证前缀稳定、usage 归一化与命中率日志；
- 验收：同一轮所有块请求前缀字节一致；`cachedTokens` 归一化正确（有字段/无字段两种响应都能跑）。

### Phase 2：AI 自主分块 + 全片总纲 + plan.json
- 4.3 / 4.6 + `calib_plan` ranges + planner 回调（含 termDecisions/continuityNotes）；
- 验收：mock planner 多块计划 → `source=ai` → e2e 跑通；非法计划重试/fallback；续跑沿用 `plan.json`。

### Phase 3：榨干上下文（知识包 + 后缀最小化 + 工具归零 + 大块）
- 4.5.8 A–G：L4/L5 全局知识包一次性构建、紧凑字幕、D1 不重复字幕、single-shot 默认、`maxBlockCues=320`、目标 8 块；
- 验收：`layerTokens` 符合预算；请求体无 tools；动态后缀 <1.5k；同一轮所有请求前缀字节一致。

### Phase 4：1h TTL 生命周期 + 自适应并发 + UI 进度
- 4.5.4 预热/续期/重建/提前失效；4.5.5 首块单路→命中放开并发；4.6.3 UI「规划分块中…」+ cue 加权进度；全量回归与文档。

回滚：`calib_ai_plan=0` / `calib_full_context=0` / `calib_prefix_kb_enabled=false` / `calib_prefix_cache_mode=off` / `calib_propose_tool_loop=true` 均可单独退回。

---

## 8. 测试与验收标准

### 8.1 单元测试（新增/扩展）

| 用例 | 断言 |
|---|---|
| AI 计划校验-合法 / 非法（乱序/重叠/遗漏/越界） | 合法通过；非法拒绝并给出具体错误 |
| 计划重试 → 第 2 次合法 | 采纳；planner 调用次数=2 |
| 重试 2 次失败 → fallback | `planSource='fallback'`，确定性分块，total=确定性块数 |
| `calib_plan` ranges 注册 | 与传入 ranges 一一对应；非法 ranges 报错 |
| 全文前缀稳定性 | 同一轮 PLAN 与所有块请求的 L1–L6 字节相等；换模型/端点后 `prefixHash` 变化 |
| 知识包确定性 | 同样输入两次构建字节一致；超层上限时截断位置固定；L4/L5 不挤占 L1/L3/L6 |
| 动态后缀最小化 | D1 不含本块 cue 正文；动态段总估算 <1.5k |
| single-shot 请求体 | 默认请求体不含 `tools`；`calib_propose_tool_loop=true` 时才含且 schema 固定 |
| usage 归一化 | 4 种响应形态 → `cachedTokens` 正确；无字段 → `cacheObservable=false`、`cacheHitRate=null`；流式也解析 |
| ContextBuilder 裁剪保护 | 超预算只丢 D 段，不丢 L1–L6；`needsBisect` 不删全文；超限抛明确错误 |
| 预算解析 | 512000/128000 两档分别得出正确 `inputBudget/prefixCap`，128K 自动降档精简 |
| TTL 逻辑 | +50min 触发 touch；+60min 触发 re-warm；正常块不触发 |
| 提前失效自适应 | 连续 2 块 0 命中 → 重建探针 + 续期间隔缩短；不可观测不触发 |
| 并发门控 | 首块命中>0 → 放开到并发；恒 0 → 串行；不可观测 → 直接并发 |
| 进度计算 | PLAN(8) + COMMIT×1 → `(1,8)` 且 `cueDone=该块 cueCount`、pct 按 cue 加权；跳过不计；重复 COMMIT 去重；generation+1 重置；旧事件兼容 |
| tailer 日志 | `AI 分块完成：8 块（prefix … tokens）`、fallback、`plan.cache`、COMMIT 文案与 cue 加权 pct |

### 8.2 集成 / e2e（mock 模型，无真实网络）

1. mock planner 返回 5 块 + 总纲/术语决策 → `CalibWorkflow.run()` 完成，`report.chunkCount=5`，`planSource='ai'`，`plan.json` 含 termDecisions，事件流含 `step.finished PLAN(source=ai)` + 5 个 COMMIT。
2. 取消 → `lineage_resume`：复用 `plan.json`，已提交块重放不重复 COMMIT，total 仍 5，只跑剩余块。
3. 源字幕改动后重跑：`sourceSha256` 不一致 → 重规划，generation+1，进度重置。
4. fallback：planner 返回乱码/超限 → 重试 2 次 → fallback 确定性分块 → 全流程成功。
5. 缓存 mock：首请求 0 命中、后续命中 → `cacheHitRate` 正确；无缓存字段 mock → 全流程成功、`cacheObservable=false`。
6. 请求体兼容：`cacheMode=auto` 时无私有字段；`explicit` 才附加；single-shot 请求无 tools。
7. 截断拆块：某块 mock 返回 `finish_reason=length` → 该块按 cue 中点拆两半重试成功，前缀不变，总进度最终 100%。

### 8.3 回归

- `tools/calib-workflow/*`、`tools/calib-rounds/*`、`tools/agent-host/*` 现有测试全过（windowed-concurrency / windowed-prefetch / llm-proposer / workflow / calib-lineage 等）；
- `engine/tests/*`（`test_pipeline_calib_event_tailer`、`test_pipeline_chunk_concurrency`、`test_pipeline_folder_intake` 等）全绿；
- `typecheck` 通过；`npm run build -w @vt/calib` + `@vt/agent-host` 成功；
- 原有 `calib_plan`（无 ranges）行为不变。

### 8.4 验收标准（真实素材人工验收）

1. 新任务进入一校后：
   - 显示「规划分块中…」→ 日志 `AI 分块完成：N 块（prefix … tokens）`；
   - 任务卡 `0/N 块 · 0%` 按 cue 加权平滑递增到 `N/N 块 · 100%`；
   - `run.events.jsonl`：PLAN 的 chunks 即 AI 块；COMMIT 的 chunkId 均属于该计划；
   - 日志出现 `layerTokens` 与命中率（或「未知」）；报告 usage 与响应一致。
2. 人工中断重试：沿用同一 `plan.json`，total 不变，已提交块不重跑；间隔 >1h 日志出现「缓存已过期，重新预热」。
3. 全文投喂验证：任意两块请求的 L1–L6 前缀逐字节一致，包含全部 1466 条 cue 与知识包，且动态段不重复字幕。

---

## 9. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 端点不支持前缀缓存 / 无折扣（r=1） | 360k 前缀 × 每次读取，token 花费高 | `calib_prefix_kb_enabled=false` 降精简档；不假设价格，日志如实打印 `layerTokens` 与命中率；按实测调 `calib_prefix_max_tokens` |
| 360k 前缀在首块/探针期间多次冷写 | 首窗口成本 ×N | 探针先写、首块单路、命中后才放开并发；`calib_prefix_warmup_delay_ms` 可按实测设置 |
| 缓存提前失效或 TTL 短于 1h | 后续块全价重读 360k | 4.5.4 ⑥ 连续 2 块 0 命中立即重建 + 缩短本轮续期间隔；50min 主动 touch |
| 大块输出截断 / 思考 token 挤占 | 块失败重试 | 默认 `maxBlockCues=320` + 输出上限 60% 余量；截断则按 cue 中点拆半重试；planner 校验拒绝超限 |
| 块数过少（1–2 块） | 进度崩坏、失败全废 | 默认目标 8 块（6–12 建议）；`maxBlockCues=320` 使 1466 条至少 5 块 |
| 知识包内容超长/排序不稳 | 前缀抖动、缓存不命中 | 确定性全局排序 + 固定截断位置；单测字节一致；`layerTokens` 可核对 |
| AI 计划不稳定（块数/边界变化） | 进度/复现差异 | `plan.json` 持久化；同源续跑复用；记录 generation |
| 前缀被偷偷塞动态内容 | 缓存整体失效 | 前缀只在 OPEN/PLAN 构建一次；单测字节一致断言 |
| 旧测试/旧调用假设 `calib_plan` 唯一 | 回归风险 | `planChunks` 可选、无 ranges 行为不变、事件新增字段全部可选、旧事件兼容 |
| 显式缓存参数写错导致 400 | 请求失败 | 仅 `cacheMode=explicit` 且角色配置齐全时附加；auto 只用标准字段；报错指向配置 |

---

## 10. 附录

### 10.1 AI 计划输出示例

```json
{
  "overall": "整片为《엔드필드》凯尔活动剧情：主角许愿得到蜜糖华夫饼，与角色互动推进剧情，末尾收束。",
  "termDecisions": ["凯尔：全片统一用「凯尔」", "「벌꿀 와플」→「蜜糖华夫饼」"],
  "continuityNotes": ["第 3 块结尾的「그럼…」与第 4 块开头连读"],
  "chunks": [
    { "title": "开场白：许愿与华夫饼", "summary": "角色登场，提出愿望，引出活动主题。", "startIndex": 1, "endIndex": 180 },
    { "title": "第一段互动：厨房与材料", "summary": "准备食材过程中的对话与玩笑。", "startIndex": 181, "endIndex": 370 }
  ]
}
```

### 10.2 PLAN 事件示例（`run.events.jsonl`）

```json
{"type":"step.finished","state":"PLAN","at":"2026-12-22T02:40:05.120Z","runId":"eae38d…:R1:858a…","data":{"sessionId":"s-…","source":"ai","generation":1,"prefixHash":"7d0c9a…","prefixTokens":312480,"layerTokens":{"rules":3200,"subtitle":50120,"glossary":42100,"official":210000,"plan":5200},"overall":"…","termDecisions":["…"],"chunks":[{"chunkId":"chunk-001","startIndex":1,"endIndex":180,"cueCount":180,"title":"开场白：许愿与华夫饼","summary":"…"}],"count":8}}
```

### 10.3 `plan.cache` 事件示例

```json
{"type":"plan.cache","at":"2026-12-22T02:40:11.000Z","runId":"…","data":{"action":"warm","prefixHash":"7d0c9a…","prefixTokens":312480,"cacheObservable":true,"cachedTokens":0}}
{"type":"plan.cache","at":"2026-12-22T03:30:02.000Z","runId":"…","data":{"action":"renew","prefixHash":"7d0c9a…","ageMs":3000000}}
```

### 10.4 极限推演速查（一句话版）

- **窗口**：≥512K；`inputBudget≈471k`，前缀硬上限 360k，动态 <1.5k。
- **前缀**：L1 规则 + L3 全片字幕（紧凑）+ L4 术语知识包 + L5 官方参考（全片一次性）+ L6 AI 全片总纲与术语决策。
- **后缀**：D1 只给块区间（不重复字幕）+ D2 邻块摘要 + D3 输出指令。
- **轮次**：PLAN 1 次 + 探针 1 次 + 块 6–8 次（single-shot，无 tools 循环）。
- **TTL**：1h 契约；50min touch 续期，60min 重建，连续 2 块 0 命中自适应重建。
- **进度**：PLAN 前「规划分块中…」；PLAN 定 total；COMMIT 去重；pct 按 cue 加权。

### 10.5 关键代码定位速查

| 作用 | 位置 |
|---|---|
| 运行时配置读取 | `engine/src/features/pipeline/agent_host_client.py:39-91`（读 `userData/settings.json` → 回退 `data/ai_config.json`） |
| 确定性切块 | `engine/src/features/calibrate/calib_ai_agent.py:869 plan_chunks()` |
| 确定性分块 MCP 入口 | `python/calib_mcp_server.py:1118 calib_plan` |
| adapter.plan | `python/calib_engine_adapter.py:153` |
| 未接线钩子 | `packages/calib/src/workflow/runner.ts:103-104` |
| PLAN 调用点 | `packages/calib/src/workflow/runner.ts:569` |
| 块循环/窗口并发 | `packages/calib/src/workflow/runner.ts:665-714`（`canPrefetch` 668、`prepareWindow` 904、`proposeWindow` 936） |
| 逐块入口/提交 | `packages/calib/src/workflow/runner.ts:1039 runChunk()` 起 |
| 缓存盐 | `packages/calib/src/workflow/runner.ts:100`、`propose-cache.ts:93 ProposeCache` |
| 本块 prompt 拼装 | `packages/calib/src/workflow/agent-proposer.ts:678 userParts()` |
| 单发/prompt 调用 | `packages/calib/src/workflow/agent-proposer.ts:443-472` |
| 上下文组装/裁剪 | `packages/calib/src/context/builder.ts`、`budget.ts` |
| 网关/Provider | `packages/agent-core/src/llm-gateway.ts`、`llm.ts` |
| 服务编排/配置注入 | `apps/agent-host/src/calib/service.ts:890-956`、`:825-889` |
| 进度统计 | `engine/src/features/_pipeline_daemon.py:405-471` |
| 流水线日志 tailer | `engine/src/features/pipeline/pipeline.py:793-900` |
| 流水线调用校准 | `engine/src/features/pipeline/pipeline.py:911-1042` |
| 预设 | `packages/calib/src/rounds/presets.ts:11, 77-121` |