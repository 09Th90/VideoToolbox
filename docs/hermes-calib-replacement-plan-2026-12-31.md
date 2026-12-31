# Hermes-Agent 替换视频工具箱现有校准 Agent 实施计划书

- **日期**：2026-12-31
- **适用仓库**：
  - 视频工具箱主仓：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
  - Hermes-Agent 核心仓：`G:\hermes-agent`
  - 既有 PoC 验证仓：`G:\hermes-calib-test`
- **计划性质**：只读分析后的完整实施方案（本文档不改动任何现有业务代码）

## 1. 目标、范围与硬性约束

### 1.1 最终目标

用 **Hermes-Agent（保留全部核心代码）** 直接替换 `视频工具箱-TypeScript` 中现有的校准 Agent（`AgentProposer`），预先写完全套校准指令与工具配置，同时满足视频工具箱“**所有组件必须解耦、可随时下线**”的硬性要求。

### 1.2 硬性约束

1. **保留 `hermes-agent` 100% 核心代码**：不往 `run_agent.py`、`agent/`、`cli.py` 等核心模块写入任何 `vt_calib` 专属逻辑。
2. **业务零反向依赖**：`python/calib_mcp_server.py`、`calib_ledger.py`、`calib_engine_adapter.py` 不 `import` 任何 Hermes 模块，可独立于 Hermes 运行。
3. **单一可逆切换点**：保留 `packages/calib/src/workflow/proposer.ts` 中的 `CalibProposer` 接口契约不变，在 `apps/agent-host/src/calib/service.ts` 通过显式配置开关在 `AgentProposer` 与 `HermesProposer` 之间切换。
4. **随时无痕下线**：
   - 切回配置开关即可立即回到 `AgentProposer`；
   - 删除 `hermes-proposer.ts` 与 `vt-calib` 预置包后，视频工具箱构建、运行、测试不受影响；
   - 删除 `vt-calib` 预置包后，`G:\hermes-agent` 仍为干净通用 Agent。
5. **消除双重编排与明文凭据**：不再沿用 `hermes-calib-test` 中“每次任务冷启动 `spawn hermes.exe chat --api-key ...` + LLM 从头编排全部流程”的做法。

### 1.3 非目标（本阶段不做）

- 不重写字幕校准规则引擎（继续复用权威引擎与 `calib_ledger.py` 账本）。
- 不重构桌面端 UI 交互框架（复用现有进度、日志、报告与设置页面）。
- 不合并第三方业务代码进 `G:\hermes-agent` 核心分支。

## 2. 现状盘点与精确替换接缝

| 角色 | 仓库与精确路径 | 关键事实（已核实） | 本计划中的定位 |
| --- | --- | --- | --- |
| **解耦契约** | `packages\calib\src\workflow\proposer.ts:201` | 定义 `CalibProposer`：`propose(input)`、可选 `adjudicate(input)`、`usage()`、`evidenceStats()`、`lastProfile()`、`warmPrefix()` | **保持不变**，新旧 Agent 共用 |
| **现有校准 Agent** | `packages\calib\src\workflow\agent-proposer.ts`（69 KB） | 当前由 `AgentProposer` 实现单块提议与裁断 | 保留为可回退基线，确认稳定后再决定是否下线 |
| **唯一装配点** | `apps\agent-host\src\calib\service.ts:1241` | `new AgentProposer({ gateway, port, style, ... })`，运行在 Electron `utilityProcess`（ADR-102） | **新增后端开关**（`agent` \| `hermes`） |
| **工作流宿主** | `packages\calib\src\workflow\runner.ts:532-535,1598,1737` | 确定性编排 `open → plan → 逐块 propose → validate → commit → finalize → verify`；并发时要求每个 worker 独占一个 `CalibProposer` 实例（通过 `createProposer`） | **保持不变** |
| **MCP 工具面** | `python\calib_mcp_server.py`（132 KB，26 个工具） | `SERVER_NAME=vt-calib-mcp`，stdio JSON-RPC，零 Hermes 依赖 | 按工具职责拆分为“宿主直调”与“LLM 按需查证” |
| **Hermes 长连接入口** | `G:\hermes-agent\acp_adapter\entry.py`（`hermes acp`） | 现成 stdio JSON-RPC ACP 服务端（含 `session.py`、`tools.py`、`events.py`） | **首选通信通道**（替代冷启动 CLI） |
| **Hermes 备选服务入口** | `G:\hermes-agent\gateway\run_api.py`（`/api/ws`） | 本地 HTTP/WebSocket 监听器，自带 `SessionAuthority` | 多任务常驻/跨端备选方案 |
| **现有 PoC 缺陷基线** | `G:\hermes-calib-test\electron\hermes-runner.ts:293-316` | 12 条字幕触发 16 次工具调用、319K–367K input tokens、41.7–46 s；`--api-key` 走 argv；硬编码绝对路径 | **必须规避的反面基线** |

## 3. 目标架构（三层物理隔离）

```text
视频工具箱桌面端（Renderer / Main，保持不变）
        │  IPC / MessageChannelMain（ADR-102）
        ▼
apps/agent-host（utilityProcess）
  └── CalibRunner（runner.ts，确定性编排、账本、校验、定稿、报告）
        │  CalibProposer 接口（proposer.ts:201）
        ├── [backend = 'agent']   AgentProposer（旧实现，随时可回退）
        └── [backend = 'hermes']  HermesProposer（新增薄适配器，hermes-proposer.ts）
                                        │  ACP stdio JSON-RPC（长连接 + 独立 session）
                                        ▼
                            Hermes-Agent 本体（G:\hermes-agent，零核心改动）
                              ├── 预置包：vt-calib（SOUL.md + skills + mcp.json + plugin.json）
                              │     ├── ${PLUGIN_ROOT} / ${PLUGIN_DATA} 无硬编码路径
                              │     └── 可选 register_system_prompt_section 冻结指令
                              └── 按需挂载的查证 MCP 工具面（精简至 3–5 个核心查证工具）
                                        │  stdio MCP（无反向依赖）
                                        ▼
                            python/calib_mcp_server.py（独立进程，复用 calib_core 与账本）
```

### 关键架构决策：为什么采用「单块替换 `CalibProposer`」而非「整任务黑盒托管」

| 维度 | 单块替换 `CalibProposer`（推荐） | 整任务托管给 Hermes（类似现有 PoC） |
| --- | --- | --- |
| Token 成本 | **低**：每块独立短会话，无跨块上下文滚雪球 | **极高**：12 条字幕已达 319K–367K input tokens |
| 流程确定性 | **高**：`open / plan / validate / commit / finalize / verify` 全由 `runner.ts` 确定性执行 | **低**：依赖 LLM 遵守 10+ 步 SOP |
| 并发与断点续传 | **原生支持**：复用 `runner.ts` 的多 worker、`createProposer`、修订账本 | 需重新设计并发与中断恢复 |
| 改动范围 | **最小**：新增 1 个 `hermes-proposer.ts` + 改 `service.ts:1241` 开关 | 需绕过或重写 `runner.ts` |
| 随时下线 | **O(1)**：切配置开关或删适配器文件即恢复 | 牵连整条作业调度链路 |

## 4. 分阶段可执行改造计划

### Phase 0：基线冻结与契约确认（预计 0.5 天）

**任务清单**

1. 在 `视频工具箱-TypeScript` 上使用现有 `AgentProposer` 跑两组基准样本并落盘指标（耗时、input/output/cached token、改动条数、`calib_verify` 结果）：
   - 短样本：`sample12.srt`（12 条，1 块）
   - 长样本：`test_subfix.srt`（3,689 条，约 10 块）
2. 明确 `HermesProposer` 的配置开关字段与默认值（例如 `calib.proposerBackend: 'agent' | 'hermes'`，默认 `'agent'`，支持环境变量覆盖便于灰度测试）。
3. 核实 `G:\hermes-agent\acp_adapter` 的实际协议消息格式（初始化、新建 session、发送 prompt、流式事件、取消 turn、关闭 session、返回 usage 统计字段）。

**验收标准**

- 产出一份基线对照表（包含短/长样本的 token、耗时、改动数、verify 状态）。
- 确认 `acp_adapter` 能以 `python -m acp_adapter.entry --check` 或等价方式正常通过依赖检查。

### Phase 1：`vt-calib` 预置包标准化（零改 Hermes 核心，预计 1 天）

**任务清单**

1. 新建独立的预置包目录（建议放在视频工具箱内或独立目录，例如 `hermes-preset/vt-calib/`，不放进 `G:\hermes-agent` 核心目录）：
   - `plugin.json`：遵循 `G:\hermes-agent\hermes_cli\agent_plugins.py` Portable Agent Plugin v1 规范（`$schema`、`name: "vt-calib"`、`version`）。
   - `mcp.json`：使用 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}`（参考 `agent_plugins.py:56`），**彻底删除** `G:\hermes-calib-test\...` 硬编码绝对路径。
   - `SOUL.md`：固化校准角色、译名口径、二校口径与纯结构化 JSON diff 输出格式约束（移除让 LLM 自行执行 `calib_session_open / plan / finalize / verify` 的重复编排指令）。
   - `skills/calib-subtitle/SKILL.md`：精简为**单块精校与裁断 SOP**（仅覆盖 `propose` 和 `adjudicate`）。
   - 可选 `__init__.py`（若需把核心口径硬冻结进新会话）：仅调用公开 API `ctx.register_system_prompt_section(id="vt-calib-rules", content=..., position="after_memory")`（`hermes_cli/plugins_context.py:1244`）。
2. **工具面精简（核心降本项）**：
   - 将 `calib_mcp_server.py` 的 26 个工具逻辑上划分为两组（不破坏现有独立服务端兼容性，通过白名单/配置控制暴露给 Hermes 的工具）：
     - **宿主直调（不对 Hermes 暴露 schema）**：`calib_session_open`、`calib_session_close`、`calib_plan`、`calib_finalize`、`calib_verify`、`calib_rollback`、`calib_revision_log`、`calib_materialize`、`calib_ping`、`calib_meta`、`calib_full_cues`。
     - **暴露给 Hermes（单块查证按需调用，3–5 个）**：`kb_lookup`、`srt_context`、`calib_check_candidate`（以及开关开启时的 `web_search` / `web_fetch` 或 `media_*`）。
3. **凭据安全改造**：API Key、Base URL 与模型配置改由进程环境变量或受限临时 `.env` 文件注入，**严禁**走 `--api-key <key>` CLI 参数。

**验收标准**

- `grep` 检查 `vt-calib` 预置包内无任何 `G:\hermes-calib-test` 或个人磁盘硬编码路径，无明文密钥。
- 在临时 `HERMES_HOME` 下加载 `vt-calib` 插件，`hermes plugins list` 正常识别；执行 `hermes plugins remove vt-calib` 后 `portable_mcp` 与注册记录完全清空（参考 `plugins_cmd_remove.py:240-260`）。
- 暴露给单块精校的 MCP 工具数量从 26 个降至 ≤ 5 个（按需开启联网/媒体时除外）。

### Phase 2：`HermesProposer` 薄适配器与开关接入（预计 1.5 天）

**任务清单**

1. 新增 `packages/calib/src/workflow/hermes-acp-client.ts`（薄协议客户端）：
   - 负责启动/复用 `hermes acp` 子进程（stdio JSON-RPC，UTF-8）；
   - 封装 `createSession()`、`runTurn(sessionId, prompt, signal)`、`cancelTurn(sessionId)`、`closeSession(sessionId)`、`shutdown()`；
   - 完整处理 `AbortSignal` 取消、子进程异常退出、超时和 `readline` / 流资源关闭（避免主进程阻塞，禁止 `spawnSync`）。
2. 新增 `packages/calib/src/workflow/hermes-proposer.ts`，实现 `CalibProposer`：
   - `propose(input: ProposeInput): Promise<ProposedChange[]>`：将 `chunk.cues`、`glossary`、`rulesText`、`feedback`、`previousChanges`、`official`、`fullContext`、`globalEvidenceText` 组装为单块提示词，解析 Hermes 返回的结构化 diff（校验 `cueIndex`、保留英文参考行与行数不变量）。
   - `adjudicate?(input: AdjudicateInput): Promise<AdjudicateDecision>`：当 `runner.ts` 检测到仅剩 soft 违规时发起单次裁断请求。
   - `usage()` 与 `lastProfile()`：把 Hermes 返回的 `input_tokens` / `output_tokens` / `cache_read` / 工具调用次数 / 耗时映射回 `ProposerUsage` 和 `ProposeProfile`。
   - 并发隔离：每个 `HermesProposer` 实例绑定独立 Hermes `sessionId`，确保 `createProposer` 多并发 worker 之间不串块。
3. 在 `apps/agent-host/src/calib/service.ts:1241` 接入开关：
   - `backend === 'agent'`：保持现有 `new AgentProposer(...)` 分支完全不变；
   - `backend === 'hermes'`：返回 `new HermesProposer(...)`（传入共享或按 worker 管理的 `HermesAcpClient` 实例与预置包路径）。
   - 在 `packages/calib/src/workflow/index.ts` 导出 `HermesProposer`，不修改 `runner.ts` 核心调度逻辑。

**验收标准**

- `npm run typecheck` 与 `npm run build` 在 `packages/calib` 和 `apps/agent-host` 零错误通过。
- 新增 `hermes-proposer` 单元测试覆盖：正常 diff 解析、空改动 `[]`、非法 JSON/越界 `cueIndex` 报错、取消信号中断、`usage()` 与 `lastProfile()` 准确映射、多实例并发无串块。
- `backend = 'agent'` 模式下原有测试集全部保持绿灯（零回归）。

### Phase 3：稳定性、安全与并发加固（预计 1 天）

**任务清单**

1. **防双重触发与并发锁**：在启动入口确保提交前立即锁定状态，防止快速双击产生多份重复作业。
2. **主进程零阻塞**：探活（probe）、取消（cancel）与清理全走异步 `spawn` / ACP cancel RPC，不使用 `spawnSync(..., { timeout: 30000 })`。
3. **路径与沙箱收敛**：
   - 所有输出路径校验配合 `fs.realpathSync` 防止 symlink / junction 越界；
   - 凭据注入不出现在进程命令行参数或日志中；
   - 异常日志中对 `apiKey` / `Authorization` 做脱敏过滤。
4. **生命周期回收**：`apps/agent-host` 收到 `shutdown` 或作业结束/取消时，正确关闭 ACP 会话与子进程，确保无残留孤儿进程树。

**验收标准**

- 启动校准后第 5 秒触发取消：10 秒内任务状态转为 `cancelled`，`tasklist` 中无残留 `hermes` / `calib_mcp_server.py` 孤儿进程。
- 用 WMI / Process Explorer 检查运行中的 `hermes` 命令行参数：不包含 API Key 明文。
- 越界输出路径、缺失 API Key、缺失源文件均在发起模型请求前快速失败并给出明确中文错误。

### Phase 4：端到端验证与对照验收（预计 1 天）

**任务清单**

1. **短样本端到端测试（`sample12.srt`）**：
   - 使用 `backend = 'hermes'` 跑完整流程；
   - 验证 `calib_verify` 返回 `ok: true`，生成 `.calib.srt` 与 `.report.md`。
2. **长样本压测（`test_subfix.srt`，3,689 条 / ~10 块）**：
   - 分别以 `chunkConcurrency = 1` 和 `chunkConcurrency = 2`（如有条件）执行；
   - 对比 Phase 0 中 `AgentProposer` 的基线数据。
3. **随时下线演练（必做）**：
   - **演练 A（热回退）**：将配置从 `'hermes'` 改回 `'agent'`，重跑 `sample12.srt`，确认无需改代码即可正常产出。
   - **演练 B（移除预置包）**：执行 `hermes plugins remove vt-calib`，确认 `G:\hermes-agent` 可正常执行通用对话且无 `vt_calib` 工具残留。
   - **演练 C（物理剥离）**：临时移除 `vt-calib` 目录与禁用 `hermes` 运行时路径，确认 `视频工具箱-TypeScript` 在 `'agent'` 模式下启动、构建、校准全正常。

## 5. 量化验证矩阵与通过阈值

| 验证项 | 验证方式 | 通过阈值 |
| --- | --- | --- |
| 编译与类型安全 | `packages/calib` 与 `apps/agent-host` 执行 `typecheck` & `build` | 0 错误 |
| 结构不变量 | `calib_verify`（cue 数、时间轴、英文参考行、编码） | `ok: true`，`errors: []` |
| 短样本 Token 效率 | `sample12.srt` 对比 `hermes-calib-test` PoC 基线（319K–367K input） | input tokens 下降 ≥ 70%，无双重编排 |
| 长样本稳定性 | `test_subfix.srt`（3,689 条）端到端跑通 | 全部 chunk 正常提交，无 OOM/死锁/上下文崩溃 |
| 并发隔离 | 多 worker 并发跑同一/不同任务 | 无 `usage`/`lastEvidence` 串块，无重复提交 |
| 取消与清理 | 运行中触发 `AbortSignal` | 状态为 `cancelled`，无孤儿进程 |
| 凭据安全 | 检查进程命令行与日志 | 无明文 API Key |
| 解耦与随时下线 | 执行演练 A / B / C | 三项全部一次通过，零残留报错 |

## 6. 风险登记簿与回滚策略

| 风险 | 等级 | 症状 | 应对 / 回滚策略 |
| --- | --- | --- | --- |
| **Token 成本超预期** | 高 | 单块 input tokens 仍过高 | 核查是否误挂载了全部 26 个 MCP 工具或把整份字幕重复放进多轮上下文；确认每块结束后销毁/重置 short session |
| **模型输出格式漂移** | 中 | JSON diff 解析失败或行数不匹配 | 依赖 `runner.ts` 现有校验与最多 2 轮反馈重试；必要时启用 `adjudicate` |
| **Windows UTF-8 编码异常** | 中 | 中文乱码或孤立代理字符崩溃 | 子进程统一设置 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`，保留 `calib_mcp_server.py` 的 `_scrub_text` |
| **ACP 会话异常挂死** | 中 | 单块超时无响应 | 为 `runTurn` 设置严格超时与 `AbortSignal` 取消，失败时销毁当前 session 并重建或自动回退 `'agent'` |
| **上游 `hermes-agent` 升级** | 低 | `acp_adapter` 或插件接口变化 | 因零改 `hermes-agent` 核心代码，只需同步调整 `hermes-acp-client.ts` 薄协议层 |

**统一回滚动作**：在配置中把 `calib.proposerBackend` 切回 `'agent'`（无需数据库迁移、无需回滚账本格式、无需重新打包 UI）。

## 7. 执行前置确认清单（开工前核对）

- [ ] 已确认 `G:\hermes-agent` 在目标运行环境中可用（Python 3.14+ 依赖齐备）。
- [ ] 已完成 Phase 0 的 `AgentProposer` 短/长样本基线数据采集。
- [ ] 已确认 `vt-calib` 预置包中无绝对路径、无明文密钥。
- [ ] 已确认首期灰度默认值为 `backend = 'agent'`，仅显式配置时启用 `'hermes'`。
- [ ] 已约定 Phase 4 的三项“随时下线”演练均通过后，才考虑将 `'hermes'` 设为默认后端。
