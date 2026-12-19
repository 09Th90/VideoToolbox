<!-- @version 4.26.0 -->

# 校准速度诊断报告

日期：2026-12-12
样本：`data/pipeline_work/lineage/38e39634e11e8db9/R1`（22 块 / 857 cue / 2026-12-11 21:13–22:12）
结论：**96.6% 的时间花在单块 LLM 提议上，而 22 块严格串行，从未启用已实现的窗口化并发。**

---

## 一、总量

| 指标 | 值 |
|------|-----|
| 墙钟总耗时 | 3568.5 秒 = **59.5 分钟** |
| 块数 | 22 |
| 每块平均 | **162 秒**（2.7 分钟） |
| 有效工作（四阶段合计） | 3472.2 秒，占墙钟 97.3% |
| 调度空转 | 约 96 秒（含 OPEN/PLAN/MERGE/VERIFY/REPORT） |

墙钟几乎全部是有效工作，说明**没有卡死或等待，纯粹是单块太慢 + 不并行**。

---

## 二、时间分解（22 块合计）

| 阶段 | 合计 | 均值 | 中位 | 最大 | 占四阶段 |
|------|------|------|------|------|----------|
| PREPARE | 0.1s | 0.0s | 0.0s | 0.0s | 0.0% |
| **PROPOSE** | **3354.4s** | **152.5s** | **135.6s** | **267.7s** | **96.6%** |
| VALIDATE | 116.5s | 5.3s | 3.3s | 23.6s | 3.4% |
| COMMIT | 1.1s | 0.1s | 0.0s | 0.1s | 0.0% |

**PROPOSE 是唯一瓶颈。** VALIDATE 只占 3.4%，本地计算和落盘都可忽略。

---

## 三、根因一：块级完全串行（最大杠杆）

### 证据

22 个块的 `[PREPARE 开始, COMMIT 结束]` 区间**零重叠**：

```
chunk-001  13:13:31 → 13:15:55
chunk-002  13:15:55 → 13:17:02      ← 紧接着 001 的 COMMIT
chunk-003  13:17:02 → 13:18:58
...
块数 22，与前一块时间重叠的块数 0
```

### 代码链路

runner **已经实现**窗口化并发（2026-12-09 就写了）：

```ts
// packages/calib-workflow/src/runner.ts:593
const canPrefetch = this.chunkConcurrency > 1
if (!canPrefetch) {
  for (let index = resumeIndex; index < plan.chunks.length; index += 1) {
    await this.runChunk(...)          // ← 实际走的是这条：纯串行
  }
} else {
  // prepareWindow（串行取上下文）→ proposeWindow（并发提议）→ 逐块提交
}
```

并发度由 `chunkConcurrency` 决定，而它来自：

```ts
// apps/agent-host/src/calib/service.ts:872
const envConcurrency = Number(process.env.VT_CALIB_CHUNK_CONCURRENCY ?? NaN)
const requestedConcurrency = params.chunkConcurrency ?? (Number.isFinite(envConcurrency) ? envConcurrency : 1)
```

**默认 1**。而流水线侧的调用参数里根本没有这个字段：

```python
# engine/src/features/pipeline/pipeline.py:704  _run_agent_round()
params = {
    "sourcePath": src,
    "mode": mode,
    "workRoot": WORK_ROOT,
    ...
    # ← 没有 chunkConcurrency，也没有 prefetchWindow
}
```

接口类型 `CalibHostLineageStartParams` **早已声明**这两个字段（`packages/shared/src/calib-host.ts:74-76`），agent-host 也会一路透传到 runner（`service.ts:398`）。缺的只是 Python 这一端的赋值。

### 影响

`calib_workers = 3` 是**任务级**并发（3 个不同 job 的校准并行），对单个 job 内部的 22 块无效——pipeline 有「同一 job 同一时刻只允许一个阶段线程」的单飞约束。

所以 59.5 分钟 = 22 块串行累加，一块都不能省。

---

## 四、根因二：单块 2–14 次 LLM 调用

### 证据

| 每块 LLM 调用次数 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 14 |
|---|---|---|---|---|---|---|---|---|---|
| 块数 | 2 | 5 | 4 | 3 | 3 | 1 | 1 | 1 | **2** |

| 每块 agent 轮次 | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 12 |
|---|---|---|---|---|---|---|---|---|---|
| 块数 | 1 | 1 | 6 | 6 | 3 | 1 | 1 | 1 | **2** |

### 配置

```ts
// packages/calib-rounds/src/presets.ts:88-89  R1
feedbackPolicy: { maxRounds: 4 }
budget: { maxTurns: 12, maxToolCalls: 48, budgetMs: 900000 }   // 15 分钟预算
```

- `maxTurns: 12`：模型可以连续 12 轮调工具（KB 查询 / wiki / 联网）才被迫收束；
- 轮次耗尽后还会再跑一次「禁工具收束」调用（`maxTurns: 1`，`agent-proposer.ts:464`）；
- `maxRounds: 4`：VALIDATE 不接受时最多带反馈重试 4 轮，**每轮都是完整的 12 轮 agent 循环**。

两块 `llmCalls: 14 / turns: 12` 就是**跑满 12 轮 + 收束 + 预检**的组合，单块耗时 262s / 267s，正好是长尾。

### token 效率异常

| 指标 | 合计 | 每块均值 | 最大 |
|------|------|----------|------|
| promptTokens | 603,939 | 27,452 | 121,871 |
| completionTokens | 429,441 | 19,520 | 35,187 |

重写产物总字符数 **42,510**，即 **每 completion token 只产出 0.10 个字符**。

正常中英双语重写约 1.5–2 字符/token。0.10 意味着 **约 95% 的 completion token 不是最终产物**——是 agent 多轮的中间推理、重复的 JSON 片段、以及每轮重述的上下文。

每块 prompt 27,452 token 也偏高：40 cue 的原文+译文约 4–6k token，其余是证据表、记忆、digest、以及上下文构建器的填充。

---

## 五、根因三：证据预检固定开销

| 指标 | 合计 | 每块均值 | 最大 |
|------|------|----------|------|
| preflightMs | 190,995ms（3.2 分钟） | 8,682ms | 21,475ms |

每块先对候选专名逐个查知识库 + 联网，再让模型在证据表上改。候选数分布：0 个（13 块）、2/4/7/8/9/12 个（9 块）。

占四阶段总时间的 5.4%，不是主因，但每块 8.7 秒的固定开销在 22 块上累积成 3.2 分钟。

---

## 六、为什么「以前没这么慢」

对比 2026-12-10 的 `11ef87a1600ba528/R1`（8 块，7 块已完成）：

| 项 | 12-10 那次 | 12-11 这次 |
|----|-----------|-----------|
| 块数 | 8 | 22 |
| maxCues | 40（推断） | 40 |
| 总耗时 | 约 20 分钟（估算） | 59.5 分钟 |

两次都是串行，差别只在块数。**不是变慢了，而是这次片源更长（857 cue → 22 块），串行成本被线性放大。**

---

## 七、修复方案与预期

### A. 补上 `chunkConcurrency` 接线（已实施）

`engine/src/features/pipeline/pipeline.py` 的 `_run_agent_round()` 现在显式传参：

```python
try:
    chunk_concurrency = int(os.environ.get("VT_CALIB_CHUNK_CONCURRENCY", "3"))
except (TypeError, ValueError):
    chunk_concurrency = 3
chunk_concurrency = max(1, min(4, chunk_concurrency))
params = {
    ...
    "chunkConcurrency": chunk_concurrency,
}
```

- 缺省 **3 路**；`VT_CALIB_CHUNK_CONCURRENCY=1` 可退回串行，`2/4` 可调；
- 上限 4 与 agent-host 的 `Math.min(4, ...)` 一致；
- 该参数同时作用于 `lineage_start` 与 `lineage_resume`（共用同一份 `params`）。

链路已逐段确认可达：

```
pipeline.py params.chunkConcurrency
  → calib-host-client.lineage_start(params)
  → service.lineageStart → lineageParams.set
  → pumpLineages → runRound(request, params)
  → this.start({ ..., chunkConcurrency })
  → requestedConcurrency = params.chunkConcurrency   // service.ts:872
  → new CalibWorkflow({ chunkConcurrency, createProposer: proposerRuntime.create })
  → runner: canPrefetch = chunkConcurrency > 1  → prepareWindow + proposeWindow
```

`createProposer` 存在（`buildProposerRuntime` 返回 `{ create }`），所以 runner 不会把并发强制降回 1。

预期：22 块从 59.5 分钟降到 **约 25 分钟**。

计算口径（按实测值推）：`prefetchWindow = chunkConcurrency × 3 = 9`，22 块分 3 窗；每窗 9 块 ÷ 3 路 × 152s ≈ 456s 提议 + 9 × 5.3s ≈ 48s 串行提交，三窗合计约 1512s。

安全性：runner 有兜底——连续两窗全部失败自动 `prefetchDisabled` 降级串行，不会因为限流把整轮拖垮。

### B. 收紧 `maxTurns`（未实施，需评估质量影响）

R1 的 `maxTurns: 12` 对 40 cue 的块偏宽松。降到 6 可把长尾块从 267s 压到约 150s，但可能减少专名核查轮次。

建议先只改 A，观察一轮实际质量与耗时，再决定是否动 B。

### C. 压缩每块 prompt（未实施）

27k token/块 里有相当部分是每轮重述。若上下文构建器能对「已收集证据」做去重压缩，每轮可省 30–40% 的 prompt，间接降低每轮延迟。

### D. 预检并行化（未实施）

预检是逐专名串行查询，8.7s/块。改成并发查询可降到 2–3s，但总量收益只有 2 分钟，优先级最低。

---

## 八、一句话结论

慢的原因不是模型慢，是**「已写好的并发从来没被打开」+「单块允许跑 12 轮工具循环」**两件事叠加：前者让 22 块排队，后者让每块平均要打 4 次 LLM。
