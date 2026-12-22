# 字幕校准长任务回滚与前文修正最终方案

- 版本：v1.3（v1.2 全文/分块/前缀缓存方案的回滚与长任务增补，配套实施）
- 日期：2026-12-22
- 适用项目：视频工具箱-TypeScript
- 关联文档：
  - `docs/calib-full-context-ai-plan-2026-12-22.md`（v1.2：全文投喂 + AI 自主分块 + 前缀缓存）
  - `docs/calib-efficiency-postmortem-2026-12-22.md`（实测效率复盘）

## 0. 一句话结论

**把「回滚前文」做成 cue 级、追加式、可预览的事务，而不是把文件倒回旧版再重跑。**

工具侧用一份持久化的修订账本作为唯一权威状态：每次提交只记录本次写到的 cue 的 before/after；回滚是追加一条反向事务，只还原目标 chunk/区间/cue，后文已提交内容不受影响；续跑直接读账本，不再从事件日志前缀重放。

配套三条硬约束：
1. **已提交块不可被重跑覆盖**：重跑必须显式 `replaceChunk`，零改动提交是 no-op。
2. **回滚不打断 1h 前缀缓存**：前缀里的全片字幕固定用原始源文，实时修改走动态增量区；回滚不改 `prefixHash`。
3. **5–10h 字幕按卷分前缀**：每卷独立前缀、独立缓存、独立计划命名空间；回滚只落在受影响卷/块。

---

## 1. 问题定义（为什么现在必须做）

### 1.1 运行规模变了

| 项 | 现素材（1.5h 左右） | 5h 字幕 | 10h 字幕 |
|---|---:|---:|---:|
| cue 数（按 1466 条/1466 估算约 16–20 条/分钟） | 1,466 | 约 4,500–6,000 | 约 9,000–12,000 |
| 全文字符 | 77,274 | 约 240k–320k | 约 480k–640k |
| 按 v1.2 压紧后 token | 约 4–5.5 万 | 约 15–22 万 | 约 30–45 万（已逼近/超过 360k 前缀硬上限） |
| 精校运行时长 | 实测 >1h 已发生 | 1–3h 属正常 | 3–6h 以上 |
| 单轮等待预算（现有 `cueCount×10s`） | 4.1h | 12.5–16.7h | 25–33h |

**结论**：超过 1 小时是常态，不是异常；不能把「一次跑完」当作默认假设。崩溃、取消、用户暂停、后文发现前文错译，都必须能低成本回滚/续跑，且不丢已提交的工作。

### 1.2 现有实现的结构性缺口（代码核对）

| 缺口 | 位置 | 后果 |
|---|---|---|
| `Session.committed` 只在内存，仅存最新文本 | `python/calib_mcp_server.py:124-127` | 没有 per-cue 历史、没有 before 值；进程退出即丢，靠下一次 run 从事件日志重放重建 |
| commit 直接覆写 `session.committed[cueIndex]`，没有冲突检测 | `python/calib_mcp_server.py:1245-1247` | 重跑同块/空改动无法清除旧改动，也无法判断是否被别的块改过；`idempotencyKey` 只存在进程内 |
| 续跑按计划前缀逐块 replay，遇 skipped 或 revalidate 失败就 `break` | `packages/calib/src/workflow/runner.ts:586-660` | 断点后的历史提交要么被丢弃（005 的 5 处→0 处），要么被 live 重跑覆盖（当前段 52% 算力重复） |
| `validation_token` 只绑定源文件 + 块原始 `textHash` | `python/calib_mcp_server.py:223-224` | 若某 cue 已被其他事务或回滚改过，旧 token 仍能通过，存在静默覆盖风险 |
| `calib_finalize` 直接渲染内存态 | `python/calib_mcp_server.py:1259-1270` | 没有历史版本导出，不能回滚；输出是唯一幸存态 |
| v1.2 前缀 L3 是「全片紧凑字幕」 | `docs/calib-full-context-ai-plan-2026-12-22.md` 4.x | 如果 L3 用实时提交稿，回滚任何前文 cue 都会改 `prefixHash`，导致整片 1h 前缀缓存失效、后续块全部重预热 |
| 没有「后文修正前文」的通道 | `agent-proposer.ts` / `runner.ts` | 后文发现前文术语错译只能靠整块重跑或重新开一轮；5–10h 字幕重跑代价不可接受 |

---

## 2. 最终设计

### 2.1 状态模型：修订账本（Ledger）是唯一权威

目录固定在轮次工作目录下，跨 run、跨进程存活，和 `run.events.jsonl` 并存但职责分离：

```
<workRoot>/lineage/<lineageId>/<R1|R2>/
  revisions/
    session.json        # 身份：sourceSha256 / mode / style / round / planHash / createdAt
    plan.json           # 计划（AI 分块；含 chunks、每块 cue 范围、volumeId、planHash）
    ledger.jsonl        # 唯一权威：追加式事务日志（commit / skip / rollback / repair）
    chunks/             # 可选内容寻址缓存：chunkId + contentHash → 渲染好的块文本（加速导出）
    history/            # 可选快照：按需导出的历史 SRT / 报告（不是权威）
  run.events.jsonl      # 保留：UI、审计、日志转发；不再承担重建文本状态的职责
```

**为什么是账本而不是事件日志**：
- 事件日志是 `runner` 写给 UI/恢复检查点用的，混有 propose/validate 等非状态事件，且 commit 里只有 `changes` 没有 before；回放要靠重新调用 `calib_commit_chunk`，被校验/覆盖逻辑污染。
- 账本只记录「谁把哪些 cue 从什么改成什么」，可独立折叠出任意 revision 的字幕文本；不依赖 Python 进程活着，不依赖 TS 事件日志格式。

### 2.2 数据结构

```jsonc
// session.json
{
  "schema": 1,
  "lineageId": "eae38da3090da131",
  "round": "R1",
  "sourceSha256": "…",
  "basePath": "…/xxx.zh.srt",     // R1=原始源；R2=R1 产物（不可变）
  "baseSha256": "…",
  "mode": "…",
  "style": "rewrite",
  "planHash": "sha256:…",
  "createdAt": "2026-12-22T…"
}

// ledger.jsonl 每行一条事务
{
  "schema": 1,
  "rev": 17,                       // 单调递增；回滚也占一个新 rev
  "txId": "tx-000017-<hash8>",
  "kind": "commit",                // commit | replaceChunk | skip | rollback | repair
  "at": "2026-12-22T…",
  "runId": "…",
  "generation": 2,
  "chunkId": "chunk-005",
  "baseRev": 16,                   // 客户端提交时看到的最新 rev（审计用）
  "stateToken": "…",               // 提交时校验：目标块 cue 当前文本哈希
  "idempotencyKey": "…",
  "mode": "merge",                 // merge | replaceChunk
  "writeSet": [201, 202, 207],     // 仅本事务真正写到的 cueIndex
  "before": [[201, "旧文本"], [202, "旧文本"], [207, "旧文本"]],
  "after":  [[201, "新文本"], [202, "新文本"], [207, "新文本"]],
  "acceptedOverrides": [],
  "reason": null,                  // rollback/repair 写原因
  "targetRev": null                // rollback 目标 revision（若按 rev 回滚）
}

// 回滚事务（追加，不删除历史）
{
  "schema": 1,
  "rev": 23,
  "txId": "tx-000023-<hash8>",
  "kind": "rollback",
  "scope": { "kind": "chunk", "chunkId": "chunk-005" },
  "strategy": "safe",
  "targetRev": 10,
  "before": [[201, "当前文本"]],
  "after":  [[201, "回滚目标文本"]],
  "reason": "后文发现术语误译",
  "at": "…"
}
```

**块状态**（由账本折叠派生，不单独手写）：

```ts
type ChunkStatus = 'pending' | 'committed' | 'skipped' | 'rolledBack' | 'stale'
```

- `committed`：该块当前有效提交在 head 中生效；
- `skipped`：账本中有 skip 事务（可重试）；
- `rolledBack`：被回滚且没有重新提交（`resumeAfterRollback=true` 时转为 `pending`）；
- `stale`：依赖的前文/术语/邻块摘要已变化，后文块仍保留文本但被标记需复核（不是自动作废）。

**per-cue 版本**：实现上无需单独存大表；折叠账本时每个 cue 维护 `lastTxId` 和 `version`（每次被写 +1），总内存 10k cue 也只有几百 KB。折叠逻辑：

```
state = base 文本
for tx in ledger[0..rev]:
  if tx.kind in (commit, replaceChunk, rollback, repair):
    for [idx, text] in tx.after: state[idx] = text
    lastTxId[idx] = tx.txId
  if tx.kind == skip: chunkStatus[...] = skipped
```

10h 字幕约 5–15 个卷、几十到一百多条事务，Python 侧折叠耗时 <100ms，不需要复杂快照即可在 1 秒内恢复。

### 2.3 提交协议（防丢、防覆盖、可回滚）

1. **`calib_chunk_context`** 返回：
   ```jsonc
   {
     "baseRevision": 16,
     "stateToken": "sha256(planHash|chunkId|当前块每条cue的已提交文本)",
     "cues": [...按 state 渲染的当前文本...],
     "validationToken": "..."
   }
   ```
   `stateToken` **只覆盖本块的 cue**，所以并发块各自提交不会互相把 token 顶成 stale；但本块被别的路径改过（重叠计划、回滚后重校、用户手工改）会立刻失效。

2. **`calib_commit_chunk`** 新参数与语义：
   - 入参新增：`mode: 'merge' | 'replaceChunk'`（默认 `merge`）、`expectedStateToken`、`reason?`、`baseRevision?`。
   - 校验顺序（Python 内串行、原子）：
     1. 持久化 idempotency：`(sessionKey, idempotencyKey)` 命中直接返回旧结果，不重复写账本；
     2. `expectedStateToken` 与当前块 `stateToken` 不等 → `STALE_CONTEXT`，返回当前块最新文本与 `stateToken`，绝不覆盖；
     3. 校验 hard/soft 规则（沿用现有 `validate_changes` + acceptedOverrides）；
     4. 计算 `writeSet`：`merge` 只含本次 `changes` 的 cue；`replaceChunk` 为整块 cue（未出现在 changes 的 cue 还原为**本块首次提交前的文本**，用于显式重校）；
     5. `before` 从当前 head 计算；`after` 来自校验后的文本；追加一条账本事务并 `fsync`，更新内存 head，返回 `{ ok, revision, committed, chunkStatus, stateToken }`。
   - **零改动提交**：`merge` + 空 changes → 写一条无写集的 no-op 事务（只记 rev/审计），**不删除**该块已生效改动；要清空旧改动必须显式 `mode=replaceChunk`（或先 `rollback` 再重校）。
   - **已提交块保护**：同一 `chunkId` 在 head 已是 `committed` 时，默认拒绝普通 `commit`（`CHUNK_ALREADY_COMMITTED`）；只有 `replaceChunk` 且经过 `calib_rollback` 标记为 `rolledBack/pending` 后才允许重新提交。

3. **崩溃安全**：每行一个 JSON，`append + flush + fsync`；启动读取时丢弃末尾半行。因为事务是单行原子写，进程被 kill 只会丢失「正在写的那一行」，上一行及之前的 head 都完整。`history/` 和输出文件都从账本重生成，不参与一致性。

### 2.4 回滚协议（核心）

新增工具：`calib_rollback`、`calib_revision_log`、`calib_materialize`。

```jsonc
// calib_rollback
{
  "sessionId": "…",
  "scope": { "kind": "chunk", "chunkId": "chunk-005" },
  // 或 { "kind": "range", "startCue": 1, "endCue": 40 }
  // 或 { "kind": "revision", "targetRev": 10 }   // 整片回到 rev 10
  // 或 { "kind": "source" }                      // 整片回原始源（R1 基线）
  "strategy": "safe",          // safe | force
  "resumeAfter": false,        // true：回滚后把受影响块置 pending，可继续重校
  "dryRun": true,              // 先预览，不写账本
  "reason": "…"
}
```

**返回**：
```jsonc
{
  "ok": true,
  "dryRun": true,
  "revertedCues": 12,
  "conflicts": [
    { "cueIndex": 203, "currentText": "…", "targetText": "…", "latestTxId": "tx-18", "latestChunkId": "chunk-006" }
  ],
  "affectedChunks": ["chunk-005"],
  "staleChunks": ["chunk-006"],
  "previewHash": "…",          // 与执行时的 head 校验，防预览后被并发提交改掉
  "revision": 17               // 实际执行后新 head rev（dryRun 为当前 rev）
}
```

**两种策略**：

| 策略 | 行为 | 适用 |
|---|---|---|
| `safe`（默认） | 只回滚「当前 cue 的 `lastTxId` 属于目标块/目标范围」的 cue；若该 cue 后来被其他块改过，则列入 `conflicts`，不覆盖，并把它所在的后来块标 `stale` 供复核 | 回滚单块、AI 后文修复、用户局部回滚 |
| `force` | 目标范围内所有 cue 全部还原到目标 revision/source 的文本；覆盖后来的重叠修改，被覆盖的 `tx` 标记 `supersededBy: 新 rev` | 用户明确「整片回滚到某版本」/「回滚到原文字幕」 |

**回滚流程**：
1. `dryRun` 计算 `before/after/conflicts/staleChunks`，返回预览和 `previewHash`；
2. 用户确认或程序策略自动确认后执行：带 `previewHash` 再校验 head 未变；写一条 `kind:'rollback'` 事务（`before`=当前文本，`after`=目标文本，`supersedes` 列出被覆盖的 tx）；`fsync`；更新块状态；
3. 若 `scope=chunk` 且 `resumeAfter=true`：该块状态置 `pending`，后续 worker 只重跑这一块；同块已提交但不在 `writeSet` 的 cue 保持不动；
4. 其他块：`safe` 模式下不受影响（只有真正重叠且列入 conflicts 的块标 `stale`，只做定点复核，不自动重跑整块）；
5. 回滚是**追加而非删除**：历史暂存到 `calib_revision_log`，可再次回滚回滚、导出任意旧版本。

**「回滚前文 + 重校」标准路径**（对应 chunk-005 5 处改动被重跑清零的旧问题）：

```
1. calib_rollback(scope=chunk-005, strategy=safe, dryRun=true)   → 预览：将还原 5 条 cue，0 冲突
2. calib_rollback(..., dryRun=false, resumeAfter=true)           → rev+1，chunk-005=pending
3. 只对 chunk-005 调 calib_chunk_context → 拿到还原后的文本 + 新 stateToken
4. propose → validate → calib_commit_chunk(mode=replaceChunk)    → rev+2，chunk-005=committed
5. 后续 chunk 不被触碰；若某块读取了 005 的旧术语摘要，仅把它标 stale 并跑一次定点检查
```

### 2.5 续跑与崩溃恢复：不再前缀重放

**新语义**（`runner.ts` + `service.ts`）：

1. `calib_session_open` 传入 `workDir`；Python 读 `revisions/session.json` 与 `ledger.jsonl`：
   - `sourceSha256`/`mode`/`style`/`round` 与本次一致 → 恢复 head（折叠账本），返回 `revision`、`planHash`、`chunks: {chunkId → {status, contentHash, rev}}`；
   - 不一致 → 拒绝复用并返回 `SESSION_MISMATCH`，由上层决定新开轮次/工作目录（不静默混账）。
2. `calib_plan(reuse=true)`：`plan.json` 存在且 `baseSha256` 匹配 → 直接返回持久化计划，不再让 AI 重新规划；不存在才走 AI 分块或确定性 `calib_plan`，写 `plan.json` 与 `session.json.planHash`。
3. `runner` 恢复逻辑变为：
   ```
   committed = ledger 中 status=committed 的 chunkId 集合
   liveQueue = plan.chunks.filter(c => !committed.has(c.chunkId)
                                   && (!skipped || retrySkipped))
   ```
   **不再**按顺序 replay 历史 commit，**不再**调用 `calib_commit_chunk` 重放旧账，**不再**因 revalidate 失败 `break` 把后面的块丢掉；已提交块直接跳过。
4. 可选 `verifyState: 'full'`：仅用户点「校验完整性」时，从账本折叠结果与输出 SRT 比对 hash（纯本地，无 LLM），不阻塞续跑。
5. 旧 lineage 兼容：没有 `revisions/ledger.jsonl` 的历史工作目录不自动迁移（旧事件流里后段提交可能实际未生效，强行按时间折叠会得到错误状态）；提供一次性显式导入：`以当前输出为基线新建账本`（把当前有效 SRT 作为 base，之后全走新账本）。新任务/新轮次一律走新账本。
6. 进度：`chunkDone/cueDone` 直接由账本 head 计算（`status=committed` 且属于当前 `planHash`），不再并历史事件日志；`rollback` 使对应块退出 done，事件推 `revision.rollback`，UI 进度只会随 head 真实状态变化，不会出现历史并集造成的 11→11→12→12→12 假卡顿。

### 2.6 AI 回滚前文（精校闭环）

**原则**：模型在块 i 不能直接改已提交的块 j（j < i）。它只能提交「回修请求」，由调度器做确定性判定后走回滚/补丁。

#### 2.6.1 模型输出新增 `backrefs`

在 R1/R2 writer 的 JSON 输出 schema 中增加可选字段：

```jsonc
{
  "changes": [ /* 本块自己的改动，不变 */ ],
  "backrefs": [
    {
      "cueIndex": 123,
      "expectedTextHash": "a1b2c3d4",     // 写请求时看到的该 cue 当前文本短 hash
      "suggestedText": "……",
      "reason": "后文官方中文名确认，前文译名不一致",
      "evidence": "官方/PRTS 引用…",
      "confidence": 0.95,
      "kind": "term|omission|consistency"
    }
  ]
}
```

- `expectedTextHash` 防止「请求基于旧文本」：执行时若该 cue 当前 hash 不匹配 → 丢弃/重新入队，不盲改。
- 解析在 `agent-proposer.ts` / `proposer.ts` 完成；`runner` 将 `backrefs` 写入账本旁的 `repairs.jsonl` 或 ledger `kind:'repair.request'` 事件（不入正文状态）。**不**计入本块 `changes`，不触发本块 validate 失败。

#### 2.6.2 Repair Scheduler（确定性、限流）

```
窗口/块提交后：
  1. 汇总 backrefs + 全局一致性检查 findings，按 targetCueIndex 映射到所属 chunk
  2. 过滤：confidence ≥ 阈值（默认 0.85）且有 evidence；同一 (cueIndex, hash) 去重
  3. 生成 repair 任务，按策略执行：
     A. 单 cue 术语型且目标 chunk 的其余内容不依赖上下文
        → 直接 validate + commit(kind=repair, mode=merge)，不调 LLM（确定性替换，仍走全量校验）
     B. 需要改写/多条受影响
        → rollback(target chunk, strategy=safe, resumeAfter=true)
          → 只对 target chunk 走 propose(repairPacket) → validate → commit(mode=replaceChunk)
         repairPacket 包含：目标 cue 列表、新术语/证据、原译→新译对照、邻块约束
  4. 如果目标 cue 当前 lastTxId 已变化（被别人改过）→ 不覆盖，返回 conflict，转为人工/下一轮
  5. 保护：每个 chunk 每轮最多被 repair 1 次；全局最多 1 个 repair wave（防止无限循环）；
     轮末一致性检查发现的 findings 走同一调度器
```

- 术语统一扩展：当术语版本更新（新 canonical），对全片账本做一次**确定性旧形扫描**（只找旧译名出现 cue），把命中的 cue 按 chunk 分组走 A/B；未命中的块一律不重跑。
- 后文块中同样含旧译名的，属于同一批 repair；若后文块尚未运行，则其后续 propose 自动使用新术语（动态区 D0 更新，前缀不变）。
- `backref` 涉及已交付给下一轮（R2/SUMMARY/发布）的轮次时，不直接改产物；标记下游 `stale` 并按规则重生成，见 2.8。

### 2.7 与 512K 前缀 / 1h 缓存的联动（关键）

v1.2 的前缀分层中 **L3（全片紧凑字幕）必须改为「轮次基线原文」**：
- R1：L1 规则 + L3 原始源字幕 + L4 知识包 + L5 官方参考 + L6 总纲（全部由源文/静态资料生成，运行中不变）；
- R2：L3 用 R1 产物（R2 启动时冻结的 base，不再随 R1 回滚漂移）。
- **动态区 D0（<1.5k token）**：本块之前已生效的术语决策版本、邻块改动摘要、当前块如存在修复/回滚产生的 delta 列表（仅本块/邻接范围的差异）。

效果：
- 回滚前文、repair 前文、重校一个已提交块 → `prefixHash` 不变 → 智谱/OpenAI/Anthropic 等任意缓存体系下的 1h 前缀缓存继续命中；重校块只需 1 次单发调用，无需重新预热。
- 只有计划本身变化（AI 重新分块 → `planHash` 变化）才进入新的 `prefixEpoch`，允许重新预热一次。
- 缓存 TTL 1h 仍由现有 `lastWarmAt` 看护（50min touch、60min 重建）执行；回滚/repair 调用本身会刷新看护时间。
- **5–10h 分卷**：`plan.json` 增加 `volumes[]`（按剧情/时间轴把原始字幕切成 2–4 卷，每卷紧凑原文 ≤100k token，保证 规则4k+原文≤100k+KB120k+总纲8k 稳定在前缀硬上限 360k 内）。每卷有自己的 stable prefix / prefixHash / 缓存；账本全局一份，但 `chunk.volumeId` 记录归属。
  - 回滚只影响目标块所在卷；同卷其他块前缀照常命中；
  - 跨卷术语修复只重开受影响卷的受影响块，不整体重建；
  - 若某卷缓存已超过 1h 未用，只多一次预热探针，不重跑已提交块。

### 2.8 输出、下游与 UI

**输出原子性**：
- `calib_finalize` 从账本 head 折叠生成 SRT（或 `calib_materialize(revision)` 生成任意历史版本），写临时文件 → `fsync` → `os.replace` 原子替换；旧输出永不半截。
- 每次输出前把上一份有效输出归入 `revisions/history/output-<rev>-<sha8>.srt`（保留最近 N 份，默认 5，磁盘不足可只保留 head 后 2 份）；原始源永不修改。
- 回滚执行后自动重新物化当前输出；用户可选择「只导出旧版本，不改工作状态」。

**下游失效**：
- R2 / SUMMARY / 发布素材依赖 R1 产物 sha256。若 R1 回滚导致输出 sha256 变化：在 lineage registry 中把这些下游 round 标记 `stale`（保留旧产物但不再视为有效）；流水线任务卡提示「上游已回滚，需重跑后续阶段」，不自动静默发布旧产物。
- 单轮内（R1 未 finalize）回滚不触发下游，只影响块状态与进度。

**UI（`TaskCard.tsx` / 流水线面板）**：
- 任务卡增加「修订历史」入口：列表按 rev 显示时间、来源（提交块 / 回滚 / AI 修复）、块号、改动 cues 数、简要原因；
- 每项可：查看 diff（cue 级 before/after）、导出该版本 SRT、回滚到此版本、仅回滚此块并重校；
- 回滚确认弹窗显示：将还原多少 cue、冲突多少条（safe 模式列出）、会影响哪些块、是否重校；
- 进度区显示 `已提交 x/y 块 · 按 cue 加权 % · 当前 rev`；回滚事件闪一条日志 `[回滚] chunk-005 还原 5 条 cue（rev 17→18）`。

### 2.9 5–10h / >1h 运行保障

| 风险 | 机制 |
|---|---|
| 跑到一半进程被杀/应用退出 | 账本 `fsync` 每事务原子写；重开折叠恢复到最后一个完整 tx；未完成块无副作用；已完成输出保留上一份 |
| 跑 1–6h 内存/上下文膨胀 | Python 只保留紧凑 head 文本（10k cue ~1–2MB）与账本路径；TS 不把全量历史留在内存；旧版本按需从账本折叠/导出 |
| 1h 前缀缓存过期 | 50min touch 看护；回滚不改变 prefixHash；仅重新预热一次；分卷后只影响空闲最久的卷 |
| 任务总超时 | 现有 `roundTimeoutMs = max(10min, cueCount × 10s)` 保留（10k cue≈28h），不对 1h 设硬上限；心跳按 COMMIT/rollback 事件续期；`budgetMs` 仍是单块预算，不限制整片 |
| 存储 | 账本只存增量（每事务几 KB），10h 约 100–300 事务 <5MB；`chunks/` 内容寻址去重；`history/` 只保留最近 5 份；>30 天旧 lineage 可清理 history 不动 ledger |
| 并发提交竞争 | 所有 commit/rollback 在 Python 单进程内串行（锁），单次 <10ms；proposal 仍并行；`stateToken` 只覆盖本块 cue，互不干扰 |
| 回滚重校风暴 | 每块每轮最多 1 次 repair；全局 1 个 repair wave；每次 repair 必须带 evidence/confidence；超限只报告不回滚 |

---

## 3. 接口变更清单

### 3.1 Python MCP（`python/calib_mcp_server.py` + 新 `python/calib_ledger.py`）

| 工具 | 变更 |
|---|---|
| `calib_session_open` | 入参加 `sessionKey?`（默认 `round`）；自动读 `workDir/revisions/session.json` + `ledger.jsonl`（存在则折叠恢复 head），返回 `revision / planHash / chunks / resumed`；不再只靠 source 新建空 session |
| `calib_plan` | 入参加 `reuse?: boolean`；`plan.json` 同源复用，生成后写 `revisions/plan.json` 并记录 `planHash`；支持 `volumes[]` |
| `calib_chunk_context` | 返回新增 `baseRevision / stateToken`；`cues` 从账本 head 渲染 |
| `calib_commit_chunk` | 新增 `mode`、`expectedStateToken`、`reason`；持久化幂等；写账本事务；`merge` 空改动为 no-op；`replaceChunk` 需块状态为 `pending/rolledBack`；冲突返回 `STALE_CONTEXT` 附最新文本 |
| `calib_rollback`（新） | 上述 scope/strategy/dryRun/resumeAfter/previewHash；写 rollback 事务并返回 conflicts/affectedChunks |
| `calib_revision_log`（新） | 列出 rev、kind、chunkId、writeSet 大小、reason、时间、runId，供 UI |
| `calib_materialize`（新） | 按 `revision` 或 head 输出完整 SRT 文本/hash，不改变工作状态 |
| `calib_finalize` | 默认渲染 head；可选 `revision?` 导出旧版本；写输出改为临时文件 + 原子替换 + history 备份 |
| `calib_session_close` | 只释放进程内缓存，不丢账本；下次 open 可恢复 |

### 3.2 TypeScript / 应用层

| 文件 | 改动 |
|---|---|
| `packages/calib/src/workflow/revision.ts`（新） | `LedgerTx`/`ChunkStatus`/`RollbackRequest`/`Backref` 类型与 schema 校验、diff 摘要、hash 工具 |
| `packages/calib/src/workflow/runner.ts` | 恢复改为读 session 返回的 `chunks/revision`，删掉对历史 commit 的前缀 replay 依赖；按 `committed` 集合生成 live 队列；`runChunk` 提交带 `expectedStateToken`；新增 `backrefs` 收集与 repair 队列；可选调用 `calib_rollback`；事件新增 `revision.committed / rollback.preview / rollback.finished` |
| `packages/calib/src/workflow/agent-proposer.ts`、`proposer.ts` | 输出 schema 支持 `backrefs` 解析并返回；repair 任务使用现有 single-shot 链路（带 repairPacket）；把 `profile` 写入 propose 事件（承接 P0-6） |
| `packages/calib/src/rounds/presets.ts` | 新增 repair 上限（每块每轮 1 次、全局 1 wave、confidence 阈值）；R1/R2 默认值 |
| `apps/agent-host/src/calib/service.ts` | 把 workDir/revisions 透传；新增 lineage 级 `rollback/preview/history` RPC；轮次结算前检查是否被回滚；`waitSettled` 超时保持 cue 数缩放；输出 sha 变化时标记下游 round stale |
| `engine/src/features/pipeline/pipeline.py` | tailer 改为订阅 `revision.committed / rollback.*`（或读 ledger head 快照）计算进度；转发 `[回滚] …` 日志；回滚后触发下游阶段 stale 状态；不再用历史 COMMIT 并集当 done |
| `engine/src/features/_pipeline_daemon.py` | 任务快照新增 `revision`、`rolledBack` 标记；`_chunk_progress` 从 ledger head（或 tailer 的 generation 快照）取值；新增回滚命令桥接 |
| `apps/desktop/src/renderer/src/features/pipeline/components/TaskCard.tsx` | 修订历史抽屉/diff/回滚按钮/重校确认；进度显示 rev、回滚状态；「导出旧版本」与「回滚并继续」分离 |
| `apps/desktop/src/shared/contracts/pipeline.ts` | 任务快照/事件补充 `revision`、`chunkRolledBack` 等字段 |

---

## 4. 分阶段实施

### Phase 0 —— 止血版账本（先解决“重跑覆盖 / 续跑丢提交 / 进度乱”）
范围：新任务与后续 run 启用账本；旧 lineage 不自动迁移。
- `calib_ledger.py`：append-only + 折叠 + per-cue lastTx/version + before/after + 持久化 idempotency；
- `calib_commit_chunk` 新语义：stateToken、merge/replaceChunk、no-op、已提交保护；
- `session_open/plan` 复用账本与 plan.json；`runner.ts` 删除前缀 replay，按账本跳过已提交块；
- 进度从账本状态计算。
验收：kill 进程后续跑不丢已完成块、不重复提议已提交块；重提交空改动不会清掉旧改动；进度单调。

### Phase 1 —— 可预览回滚 + 原子输出 + UI 历史
- `calib_rollback`（safe/force、dryRun、conflicts、previewHash）、`revision_log`、`materialize`；
- `finalize` 原子写 + history 备份；回滚后自动重物化；
- agent-host RPC + 流水线/daemon 事件 + TaskCard 修订历史/回滚确认/diff/导出旧版。
验收：回滚单块 <0.5s、0 次 LLM；冲突不静默覆盖；回滚到原文字幕输出与源一致；`verify` 通过。

### Phase 2 —— AI 回滚前文 + 缓存不变性
- `backrefs` schema/解析；repair scheduler（确定性 patch / 定向回滚重校；限额；去重）；
- v1.2 前缀实现时 L3 用不可变基线；D0 动态 delta；回滚不改 `prefixHash`；
- 5–10h 分卷：`volumes[]`、卷级 prefix/缓存、卷级计划与回滚范围；
- 依赖/影响：后文块读到的术语版本/邻块摘要变化时只标 `stale`，做局部复核而非全块重跑。
验收：后文发现前文错误 → 只重校目标块，缓存仍命中；10h 分卷计划下回滚只影响本卷；无误触发全量重跑。

### Phase 3 —— 长任务运维
- history 保留/GC、账本压缩（保留完整 tx，可选 checkpoint 折叠点）、旧 lineage 显式导入基线；
- 下游 R2/SUMMARY/发布 stale 联动；导出修订报告（回滚/修复审计）；回滚与 repair 指标（次数、节省重跑 cues、cache 命中）。
验收：连续 6h 模拟运行 + 中途多次 kill/回滚/续跑无状态错乱；10k cue 折叠/导出耗时达标。

---

## 5. 验收标准（可测试）

| # | 场景 | 预期 |
|---|---|---|
| 1 | 10,000 cue / 10h 模拟，commit 后 `kill -9` Python/agent-host，重启同 workDir | 恢复到最后一个完整 tx；已提交块不再 propose/commit；恢复 <3s；无半行账本导致状态损坏 |
| 2 | 块 003 已提交，004–008 已提交；回滚 003（safe，无重叠） | 只还原 003 写入的 cues；004–008 文本逐字节不变；003 可置 pending 仅重校该块；回滚耗时 <0.5s 且 0 LLM 调用 |
| 3 | 回滚 003 时 006 也改过同一 cue | safe 模式返回 conflict 列出 006 当前文本，不覆盖；006 标 stale；force 模式才覆盖并记录 supersede |
| 4 | 提交空 changes（005 旧有 5 处改动） | merge 为空改动 no-op，005 的 5 处仍在；要清空必须 replaceChunk/rollback |
| 5 | 旧 token 并发提交：worker A 拿 context 后，块内 cue 被 rollback 改动，A 再 commit | `STALE_CONTEXT`，返回新文本与新 token，不写入 |
| 6 | 回滚前文后重校同一块 | `prefixHash` 不变，下一次 LLM 请求 `cached_tokens > 0`，不触发重新预热；只重跑该块 |
| 7 | 回滚 R1 输出使 sha 变化 | R2/SUMMARY/发布 round 被标 stale，旧产物保留但不自动继续；UI 提示重跑后续阶段 |
| 8 | 导出 rev 5 与当前 head | `calib_materialize(rev=5)` 得到当时文本且不改 head；head 仍为最新 rev |
| 9 | 进度计数 | 只按当前 planHash 的 committed 块与 cue 加权统计；回滚后 done 正确减少；无历史并集 |
| 10 | 5–10h 分卷 | 每卷前缀 ≤360k；回滚卷 1 的块不重跑卷 2/3；卷 2/3 已提交状态保持 committed |
| 11 | AI 后文 backref 指向已提交 012 号 cue | 调度器先校验 expected hash；术语型走校验后直接 repair commit；否则只回滚并重校目标块；同一请求重复到达只执行一次 |
| 12 | 单块/整片性能 | 10k cue 折叠 <100ms；单块回滚+物化输出 <1s；10h 单轮内存占用不随 run 历史线性增长 |

---

## 6. 与既有 P0 / v1.2 的关系

- 本方案 **取代** 效率复盘中的 P0-1「续跑不再 break」和 P0-5「进度口径」：账本天然按 chunkId 状态跳过已提交块、天然按当前 head 计进度，且从根上消除前缀重放导致的 005 被清空问题。
- P0-2（去窗口屏障、worker pool）、P0-3（反馈定点修复）、P0-4（行宽前置）、P0-6（profile 埋点）仍按原计划推进，与账本互不冲突。
- v1.2 的全文投喂、AI 自主分块、1h 前缀缓存继续有效，仅补充两点约束：
  1. 前缀 L3 一律用**轮次不可变基线**，实时状态只放动态增量区；
  2. 超过约 100k token 的源文（5–10h）拆成多卷，每卷独立稳定前缀与回滚域。
- 所有回滚都不依赖具体模型供应商；与缓存实现（OpenAI 自动缓存 / Anthropic cache_control / 其他显式 TTL）无关。

---

## 7. 明确不做的事

- 不做每事务全片文件复制；不做按位移位式的「截断重来」；不自动静默覆盖用户/后续块对同一 cue 的修改。
- 不为了回滚把整个已提交阶段或整卷作废；只还原受影响 cues，后文块能不重跑就不重跑。
- 不把 1h 前缀缓存的命中和回滚正确性绑定：即使缓存全失效，回滚/续跑结果仍必须正确，只是多一次预热。