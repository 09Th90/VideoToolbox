<!-- @version 4.26.1 -->

# 校准块级并发链路核查与加固验证

日期：2026-12-12
阶段：fix-verify（核查并加固校准块级并发链路，不做真实 LLM 复跑）
关联诊断：`docs/calib-speed-diagnosis-2026-12-12.md`
基线样本：`data/pipeline_work/lineage/38e39634e11e8db9/R1`（22 块 / 857 cue / 59.5 分钟）

---

## 一、结论摘要

1. **并发参数链路真实可达且正确**：`pipeline.py params.chunkConcurrency` → calib-host-client → agent-host RPC → `service.ts` 钳制 → `runner.ts` 窗口化并发，逐段核实无误（证据见第二节）。修复 A（Python 接线）已生效，缺省 3 路。
2. **窗口化并发核心逻辑无正确性缺陷**：并发提议结果归位、逐块串行提交、resume 窗口重建、连续两窗失败降级、prefetchWindow 与 chunkConcurrency 关系、createProposer 存在性判断——逐项读码核实均正确（第三节）。
3. **发现并修复 1 个真实缺口（可观测性）**：`proposeWindow` 并发提议段此前**不写任何事件**，导致 `run.events.jsonl` 里看不到真实 PROPOSE 时间区间，验收无法按诊断报告同款「块区间重叠」方法验证并发。已补上 `chunk.propose.started/finished` 事件（第四节 D1）。
4. **为可测性做 1 处行为等价重构**：把 Python 侧 env 钳制抽成纯函数 `_resolve_chunk_concurrency`，便于单测覆盖边界（第四节 D2）。
5. **新增聚焦测试全过**：runner 级 4 项 + Python 钳制 7 项；受影响既有测试 calib-workflow 33 项、agent-host 谱系 3 项全过；两包类型检查通过。agent-host `calib-host` 的 delegate 用例 1 项失败已证实为**既有问题**（与本次改动无关，第五节）。

---

## 二、链路逐段核查（文件:行号证据）

| # | 段 | 证据 | 结论 |
|---|----|------|------|
| 1 | Python 取值 + 钳制 | `engine/src/features/pipeline/pipeline.py:724` 调 `_resolve_chunk_concurrency(os.environ.get("VT_CALIB_CHUNK_CONCURRENCY","3"))`；helper 定义 `:696`（非法→3，`max(1,min(4,…))`） | 缺省 3，钳制 1–4 ✓ |
| 2 | Python 放入 params | `pipeline.py:743` `"chunkConcurrency": chunk_concurrency`；`lineage_start` 与 `lineage_resume` 共用同一份 `params`（`:753/756` start，`:796` resume） | start/resume 同源 ✓ |
| 3 | Python 客户端透传 | `engine/src/features/pipeline/agent_host_client.py:278-279` `lineage_start → request("calib.lineage.start", params)`；`:299-310` `lineage_resume → payload["params"]=params` | 原样 JSON 透传 ✓ |
| 4 | Host RPC 分发 | `apps/agent-host/src/main.ts:82-84` `calib.lineage.start → calibService.lineageStart(params)`；`:90-98` `calib.lineage.resume → lineageResume(lineageId, startParams, workRoot)` | 参数对象整体传入 ✓ |
| 5 | service 登记/合并 | `apps/agent-host/src/calib/service.ts:150-158` `lineageStart` 存 params 并入队；`:214-218` `lineageResume` 合并 `{...existing, ...params}`（chunkConcurrency 保留） | resume 透传同一值 ✓ |
| 6 | service 驱动轮次 | `service.ts:297-304` `kickDrive → new RoundDriver(..., (request)=>this.runRound(request, params))`（闭包捕获 params）；`packages/calib-rounds/src/driver.ts:176-186` 回调拿同一 params | 驱动器不改并发参数 ✓ |
| 7 | service 转 start | `service.ts:398` `...(params.chunkConcurrency ? { chunkConcurrency: params.chunkConcurrency } : {})`；`:399` prefetchWindow 同理 | 显式透传 ✓ |
| 8 | service 钳制 | `service.ts:872` `requestedConcurrency = params.chunkConcurrency ?? (env 有限值) ?? 1`；`:873-875` `Math.max(1, Math.min(4, Math.floor(...)))` | 与 Python 同口径 ✓ |
| 9 | service 装 proposer 工厂 | `service.ts:901` `proposer: proposerRuntime.create()`；`:902` `createProposer: proposerRuntime.create`；`:903` `chunkConcurrency`；`buildProposerRuntime`（`:819-853`）每 worker 独立 `LlmGateway`，共享 port/spill/webCircuit | createProposer 恒存在 ✓ |
| 10 | runner 钳制 + 工厂判断 | `packages/calib-workflow/src/runner.ts:331-335` 再钳制 1–4，且 `requestedConcurrency>1 && !createProposer → 1`；`:336-338` proposers 数组（index0=options.proposer，其余工厂创建） | 无工厂时安全降串行 ✓ |
| 11 | runner 窗口分支 | `runner.ts:593` `canPrefetch = this.chunkConcurrency > 1`；`:599-603` `windowSize = clamp(1,12, prefetchWindow ?? concurrency*3)`；`:604-626` 窗口循环 | 并发>1 才走窗口 ✓ |
| 12 | 接口声明 | `packages/shared/src/calib-host.ts:74-76` `chunkConcurrency?` / `prefetchWindow?` 早已声明 | 契约齐全 ✓ |

**基线反证**：`data/pipeline_work/lineage/38e39634e11e8db9/R1/workflow-report.json` 的 `concurrency = {chunkConcurrency:1, windowSize:1, prefetchHits:0, prefetchFallbacks:0, prefetchDisabled:false}`，`durationMs=3568471`（59.5 分钟）——确证当时走的是串行分支（`canPrefetch=false`），与诊断一致。

---

## 三、窗口化路径逐项正确性核查（无缺陷）

- **并发提议结果归位**：`prepareWindow`（`runner.ts:802-828`）按 chunk 顺序串行取 context 并 push；`proposeWindow`（`:834-895`）worker 用同步自增的 `next` 认领下标（读+增之间无 await，单线程下不会重复认领），结果写回 `prepared[index].changes/evidence/profile`；提交循环 `:623-625` 用 `prepared[offset]` 对应 `window[offset]`。下标全程对齐，无串块。✓
- **逐块串行提交**：`:623-625` `for offset … await this.runChunk(...)` 顺序 await；COMMIT 在 `runChunk` 内串行发生。新增测试断言 COMMIT 区间零重叠、顺序等于计划顺序。✓
- **resume 后窗口重建**：`run()` 先按 chunkId 重放检查点（`:522-585`）得 `resumeIndex`，窗口循环 `:604` `for (let start = resumeIndex; …)` 从首个未提交块重建窗口；重放不 enter 状态机，状态停在 PLAN，`PLAN→PREPARE` 合法（`state-machine.ts:24`）。新增 resume 测试断言 `resumed=true / replayedCommits=2 / concurrency=3 / 输出 hash 与不间断一致`。✓
- **失败计数与连续两窗降级**：`:616-622` 仅当 `failures === prepared.length`（整窗全失败）才 `consecutivePrefetchWindowsFailed += 1`，`>=2 → prefetchDisabled=true`（`:619`）；否则清零。下一窗起 `:606-611` 检测到 disabled 即对剩余块走串行 `runChunk`。单块预取失败先在 `runChunk` 内 `prefetchFallbacks+=1` 串行重提（`:938-952`），不丢块。✓
- **prefetchWindow 与 chunkConcurrency 关系**：`windowSize = max(1, min(12, prefetchWindow>0 ? prefetchWindow : concurrency*3))`（`:599-603`）；service 仅在 truthy 时透传 prefetchWindow（`:399`），缺省由 runner 按 `concurrency*3` 计算。✓
- **createProposer 存在性判断**：`:335` 无工厂强制降 1，避免同一实例并发导致 `lastEvidence/lastProfile/usage` 串块；service 恒提供工厂（`:902`），故生产并发不会被误降。✓
- **共享件并发安全**：`StdioCalibToolPort` 按请求 id 匹配响应（`mcp-client.ts:39/88-104`），并发 callTool 安全；`SpillStore.put` 全同步（`spill.ts:30-47`），单线程下原子；每 worker 独立 `AgentProposer`+`LlmGateway`，per-propose 计量不串账。✓

**两处需知悉的语义（非缺陷，未改）**：
- `report.evidence` 取 `options.proposer.evidenceStats()`，而 `AgentProposer.evidenceStats()` 返回 `lastEvidence`（最近一块，非累计；`agent-proposer.ts:259-261`）。故该字段本就是「末块样本」而非全 run 合计；逐块 PROPOSE 事件已携带各 worker 正确 evidence。并发下不改此语义。
- 跳过阈值 `cap = max(2, floor(chunksTotal*0.2))`（`:436-439`）：若遇**持续系统性故障**（预取与串行重提都失败），首窗串行回退阶段即可能触顶整单失败——这与串行模式行为一致，非窗口化回归。`prefetchDisabled` 降级保护的是「预取失败但串行可成功」（如并发限流）的场景。

---

## 四、发现并修复的缺陷清单

### D1（真实缺口·可观测性）并发提议段无事件，无法按块区间时间戳验证重叠
- **现象**：`proposeWindow` 是真正的 LLM 并发在飞段，但此前不调用 `this.append`；每块 PROPOSE 的 `step.finished` 事件是在随后**串行归位**时才写（`runChunk` 内），时间戳落在提交循环里。于是 `run.events.jsonl` 中各块 `[PREPARE,COMMIT]` 区间在窗口模式下**依旧零重叠**，诊断报告赖以成立的「块区间重叠」指标无法用于验证修复生效。
- **修复**：在 `proposeWindow` 每个 worker 的 propose 前后补 `chunk.propose.started` / `chunk.propose.finished` 事件，携带真实时间戳 + `window{start,size}` + `worker` 下标 + `ok/changes/error`。
  - `packages/calib-workflow/src/events.ts:18-19` 新增两个事件类型；
  - `packages/calib-workflow/src/runner.ts:855`（started）、`:874`（finished·ok）、`:884`（finished·error）。
- **影响面**：纯增量事件，不改提交/重放/报告逻辑（`finishedCommits`/`finalReport`/resume 只认既有类型）；`service.onWorkflowEvent` 对未知类型自然忽略。既有窗口预取门禁「输出逐字一致」仍通过。
- **验证**：新增测试 a 断言 `chunk.propose.*` 区间存在相交对（`overlappingPairs>0`），c 断言串行路径不产生这些事件。

### D2（可测性·行为等价重构）Python env 钳制内联，难以单测
- **修复**：把 `_run_agent_round` 内的 try/int/clamp 五行抽成模块级纯函数 `_resolve_chunk_concurrency(raw)`（`pipeline.py:696-707`），调用点 `:724` 传入 `os.environ.get(KEY,"3")`。语义逐字等价（缺省 3、非法回退 3、钳制 1–4）。
- **目的**：让 (d) 的 env 钳制边界可被 unittest 直接覆盖，无需启动整轮校准。

> 除 D1/D2 外，未发现其它真实缺陷；第二、三节给出逐段/逐项无恙证据。

---

## 五、受影响文件完整清单

**源码改动（3 个）**
- `packages/calib-workflow/src/events.ts`（git 已跟踪·修改）— 新增 2 个事件类型
- `packages/calib-workflow/src/runner.ts`（git 已跟踪·修改）— proposeWindow 补提议起止事件
- `engine/src/features/pipeline/pipeline.py`（**git 未跟踪**·修改）— 抽出 `_resolve_chunk_concurrency` 并在 `_run_agent_round` 调用

**新增测试（2 个）**
- `tools/calib-workflow/windowed-concurrency.test.ts`（新增·未跟踪）— runner 级 a/b/c/e
- `engine/tests/test_pipeline_chunk_concurrency.py`（**git 未跟踪**·新增）— Python 钳制 (d)

**新增文档（1 个）**
- `docs/calib-concurrency-verify-2026-12-12.md`（本文件）

**构建产物（重新生成，非源码改动；git 未跟踪/忽略）**
- `packages/calib-workflow/dist/*`（`npm run build -w @vt/calib-workflow`）
- `apps/agent-host/dist/agent-host.cjs` 及其 sha256（`npm run build -w @vt/agent-host`）

> ⚠️ `engine/` 整个目录在 git 中**未跟踪**（`git ls-files engine` 返回 0 条，且非 ignore），`git diff` 看不到其中改动。上面已显式列出 `engine/src/features/pipeline/pipeline.py` 与 `engine/tests/test_pipeline_chunk_concurrency.py` 两条 engine 路径，验收请据此核对，勿仅凭 git diff。

---

## 六、测试命令与结果

环境：Node v24.22.1；`py -3.12` = Python 3.12.10；bundled Python = `engine/tools/python/python.exe`（3.12.10）；MCP server `python/calib_mcp_server.py`；Host dist 已重建。全部新增测试零真实 LLM 调用（stub/Marker proposer + 内存 FakePort 或确定性 Python 引擎）。

| 命令（仓库根，除注明外） | 结果 |
|---|---|
| `node --import tsx --test tools/calib-workflow/windowed-concurrency.test.ts` | **4 pass / 0 fail**（a 重叠+串行提交、b 两窗降级、c 串行不回归、e resume 同并发） |
| `engine> tools\python\python.exe -m unittest tests.test_pipeline_chunk_concurrency -v` | **7 pass / 0 fail**（缺省/上下限/非法回退/env 集成/未设缺省） |
| `node --import tsx --test tools/calib-workflow/windowed-prefetch.test.ts tools/calib-workflow/adjudication.test.ts tools/calib-workflow/consistency.test.ts` | **10 pass / 0 fail**（含既有窗口预取门禁：输出逐字一致/并发上限/失败回退） |
| `node --import tsx --test tools/calib-workflow/workflow.test.ts tools/calib-workflow/retry-skipped.test.ts tools/calib-workflow/usage.test.ts tools/calib-workflow/workflow-memory.test.ts tools/calib-workflow/llm-proposer.test.ts` | **23 pass / 0 fail** |
| `node --import tsx --test tools/agent-host/calib-lineage.test.ts` | **3 pass / 0 fail**（R1→R2、产物入二校、kill→显式 resume 续跑两轮） |
| `node --import tsx --test tools/agent-host/calib-host.test.ts` | **2 pass / 1 fail**（见下） |
| `npm run typecheck -w @vt/calib-workflow` | **通过**（tsc --noEmit 无错） |
| `npm run typecheck -w @vt/agent-host` | **通过**（tsc --noEmit 无错） |

**关于 calib-host 的 1 项失败（既有问题，非本次回归）**：
- 失败用例：`headless stdio：delegate 权威引擎全链路（term 规则接地）`，断言 `status.commits === status.chunks` 实得 `72 !== 73`（一块被降级跳过）。
- 该用例走 `calib.start` 且未传 chunkConcurrency、env 未设 → `chunkConcurrency=1` **串行路径**，根本不经过本次改动的 `proposeWindow`。
- **已用 git stash 临时还原 `runner.ts`+`events.ts` 到 HEAD、重建后重跑**：同一用例在**原始源码**上同样 `72 !== 73` 失败。证实为既有/环境问题（delegate term 接地在该黄金片源上有一块跳过），与本次并发加固无关。marker 全链路、kill→resume 两项均通过。
- 处置建议：交 Test Engineer 单独排查 delegate 跳过块（不属本阶段范围）。

**未跑（说明）**：`tools/pipeline/python.test.ts` 等流水线广义套件未跑（本阶段只动钳制纯函数，已由聚焦 unittest 覆盖；广义流水线端到端留给 Test Engineer）。真实 LLM 复跑按任务约束不在本阶段执行。

---

## 七、给验收同事的【完整复跑操作说明】

目标：经**流水线入口**（会走 `_run_agent_round` 的那个入口，**不是**直接调 agent-host RPC）对诊断同源片源重跑 R1，验证块级并发真实生效。

### 7.0 基线与片源（已溯源）
- 任务 id：`file_ec3020faab`（`data/pipeline_state.json`）。
- 一校输入 SRT（双语，translate 产物）：
  `data/pipeline_work/file_ec3020faab/Ranking THE NEW MOST POPULAR GACHA GAMES by F2P FRIENDLINESS!_en.zh.srt`（存在，99265 字节）。
  溯源依据：`data/pipeline_work/lineage/38e39634e11e8db9/R1/run.events.jsonl` 首条 `run.started.data.sourcePath`。
- 谱系：`38e39634e11e8db9`；R1 轮目录：`data/pipeline_work/lineage/38e39634e11e8db9/R1`；mode `DETECT=limbus`。
- 基线：22 块 / 857 cue / `concurrency.chunkConcurrency=1` / 59.5 分钟。

### 7.1 入口说明（为何走流水线而非直调 Host）
一校阶段执行体 `_stage_calib1_run`（`pipeline.py:830-845`）在 `:843` 调 `_run_agent_round(job, ctx, src, "R1", out)`，后者读 env 钳制并发并 `lineage_start`。流水线 daemon（`engine/src/features/_pipeline_daemon.py`，stdin/stdout JSON 行协议）由桌面端 `apps/desktop/src/main/services/pipeline-daemon.ts` 拉起，`env: {...process.env}` 继承环境变量。**只有经此入口，`VT_CALIB_CHUNK_CONCURRENCY` 才会被 `_run_agent_round` 读到。**

### 7.2 关键前置：挪走旧 R1 轮目录（否则会被旧 run.finished 短路）
`runner.run()` 开头 `const finished = this.eventLog.finalReport(); if (finished) return finished`（`runner.ts:455-456`）。基线 R1 已 DONE（`run.events.jsonl` 含 `run.finished`），且 forced 重跑**不会**自动清理旧轮目录（service/driver 无此逻辑，已核实）。若不挪走，forced 新 run 会直接返回旧报告、**不真正重跑**。
- 操作：把 `data/pipeline_work/lineage/38e39634e11e8db9/R1` 改名为 `R1.bak-2026-12-12`（保留留痕，不删）。
- 如需干净记忆态（避免旧「已采纳不得回退」过滤影响重跑），可一并把同级 `memory.jsonl` 改名挪走；仅验 R1 并发时可选。
- 谱系身份由源 sha 经 registry 解析，挪走轮目录不改谱系 id；forced 会开新 run、重建空轮目录。

### 7.3 设置并发环境变量（确认未被覆写为 1）
- 在**启动桌面端之前**设置进程环境：`VT_CALIB_CHUNK_CONCURRENCY=3`（或**不设**——缺省即 3）。务必确认没有把它设成 `1`。
  - Windows 示例（启动桌面端的同一终端）：`set VT_CALIB_CHUNK_CONCURRENCY=3` 后再启动应用；或系统环境变量里设 3。
- 该值经 `pipeline.py:724` 钳制（1–4）后入 params，再经 `service.ts:872-875` 二次钳制。两处都允许 3。
- **跑完后硬确认**（见 7.6）：`workflow-report.json.concurrency.chunkConcurrency` 应为 `3`、`prefetchHits>0`；`run.events.jsonl` 应出现 `chunk.propose.started/finished` 事件（串行=1 时这些事件**不存在**）。这是「未被覆写为 1」的最可靠证据。

### 7.4 触发 R1（二选一）
**方式 A·桌面 UI（推荐）**
1. 启动桌面端（已带 7.3 的环境）。
2. 流水线页 → 添加输入文件，选 7.0 的双语 SRT（`pipeline.addInput`）。新任务链为 `translate→calib1→calib2→publish`；因输入已是双语，`_stage_translate_ready`（`pipeline.py:602-604` `_is_bilingual_srt` 判定）会**跳过翻译**，直接进一校，源 SRT 不被改写。
3. 观察「一校·Agent R1」阶段跑完（日志 `[一校·Agent R1] 检索官方/wiki + 名词精译 + 上下文优化`）。

**方式 B·headless daemon（等价入口）**
1. 在 engine 根、带 7.3 环境启动 daemon：`tools\python\python.exe src\features\_pipeline_daemon.py`（stdin/stdout JSON 行协议；桌面端正是拉起此入口）。
2. 发 `{"op":"pipeline.addInput","params":{"paths":["<7.0 双语 SRT 绝对路径>"]}}`，返回 jobIds。
3. 轮询 `{"op":"pipeline.status","params":{}}` 直到该 job 的 calib1 阶段 DONE。
   （也可对原任务 `file_ec3020faab` 发 `pipeline.retry` + `stage:"calib1"`，但 retry 只重置 FAILED/SKIPPED/CANCELLED 阶段；原任务 calib1 已 DONE，需先按 7.2 挪走轮目录并清空该阶段进度，故新输入任务更省事。）

### 7.5 预计耗时与 deadline
- 预计 **约 25 分钟**（诊断口径：`prefetchWindow=3×3=9`，22 块分 3 窗；每窗 9÷3×152s≈456s 提议 + 9×5.3s≈48s 串行提交，三窗≈1512s≈25 分钟）。
- deadline 按 cue 数缩放，不会误杀：`pipeline.py:768` `deadline = now + max(1800, cue_count*10)` → 857×10=8570s≈**143 分钟**上限；`service.ts:406-410` 轮次预算 `max(600000, cueCount*10*1000)`≈143 分钟。25 分钟远在预算内。
- 若中途 Host 中断，`pipeline.py:796` 用**同一份 params**（含 chunkConcurrency=3）`lineage_resume` 续跑，窗口按同一并发度重建（新增 resume 测试已证）。

### 7.6 跑完后从哪里读块区间时间戳验证重叠
产物目录：`data/pipeline_work/lineage/38e39634e11e8db9/R1/`（重跑后重建）。
1. **并发配置硬证据**：`workflow-report.json` → `concurrency`：
   - `chunkConcurrency` 应 = 3（若 =1 说明被覆写或降串行）；
   - `windowSize` 应 = 9；`prefetchHits` 应 > 0（命中预取的块数）；`prefetchDisabled` 正常应 = false。
2. **真实重叠（诊断同款指标）**：`run.events.jsonl` 中本次新增的
   - `chunk.propose.started`（`at` = 该块 LLM 提议真实开始）
   - `chunk.propose.finished`（`at` = 真实结束，`data.ok/changes/error`，`data.window{start,size}`、`data.worker`）
   按 chunkId 配对成区间 `[started.at, finished.at]`，统计**严格相交**的块对数（端点相接不算）。窗口模式下应 > 0（同一 window 内最多 3 块同时在飞）。
   - 注意：`runChunk` 里另有 `state.entered PROPOSE` / `step.finished PROPOSE`（`data.prefetched=true`），那是**串行归位时刻**，不要用它算重叠；真实在飞区间只认 `chunk.propose.*`。
   - 对照基线：基线 R1 无 `chunk.propose.*` 事件且 `concurrency.chunkConcurrency=1`、块区间零重叠。
3. **提交仍串行**：`step.finished COMMIT` 事件按 chunk 顺序、区间互不重叠（并发只在提议段，提交段恒串行）。
4. **墙钟佐证**：`workflow-report.json.durationMs` 应从基线 3568471ms（59.5 分钟）降到约 1.5×10^6ms（≈25 分钟）量级。

> 复跑属真实 LLM 校准，按任务约束不在本阶段执行；以上为交验收同事的完整操作与判读说明。