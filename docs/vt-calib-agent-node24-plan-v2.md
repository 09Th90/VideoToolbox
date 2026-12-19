<!-- @version 4.26.1 -->

# VT-CalibAgent v2：Electron 45 / Node 24 全面升级与架构重写计划书

> 状态：已实施完成（历史计划归档参考，2026-12-19 清理标注）。当前架构与维护口径以 `README.md`、`docs/程序说明书(开发版).md`、`docs/engine-migration-status.md` 为准。

- 文档版本：v2.0
- 日期：2026-12-01
- 状态：待评审；评审通过后作为 v2 重写基线
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 领域引擎：`D:\Agent Work\软件开发\视频工具箱`（Python 3.12 / 字幕权威逻辑）
- 参考工程：`G:\Zcode-github`（ZCode v4.0.0）、`D:\Agent Work\软件开发\视频工具箱\harness.bak-0.2.1-alpha.2`（DeepSeek Harness / dsh 0.2.1-alpha.2）
- 取代：`docs/vt-calib-agent-node24-plan.md`（v1，Electron 33 + Node 24 sidecar 方案）
- 版本依据：
  - Electron Releases：45.5.0 内置 Node 24.22.3、Chromium 156.0.8078.109（2026-11-25）
  - Electron 45 发布博客：Chromium 156、V8 15.6、Node 24.22.0
  - npm 当前版本：electron-vite 6.0.0、Vite 8.4.0、TypeScript 7.0.2、@types/node 24.x

> 本计划的核心变化：**不再把 Node 24 作为外挂 sidecar，而是把 Electron 整体升级到 45.x，让主进程与 utilityProcess Agent Host 都跑 Node 24.22.3；同时把仓库从单包 Electron 工程重写为 npm workspaces 多包工程。**
>
> 重写的是**进程边界、Agent 内核、构建与仓库结构**，不是把已经验证过的字幕语义重写一遍。Python 的 SRT 不变量、校验、合并、verify 仍是权威。

---

## 0. 重写结论

### 0.1 一句话方案

**Electron 45.5（Node 24.22.3）+ utilityProcess Agent Host + MessageChannel RPC + Python MCP 领域引擎 + 多包 monorepo。**

```text
Electron 45 Renderer（React 19 / Cockpit）
        │ typed IPC
Electron 45 Main（Node 24.22.3，薄客户端 / 进程监督）
        │ utilityProcess.fork + MessageChannelMain
VT Agent Host（Electron utilityProcess，Node 24.22.3）
        │ MCP stdio（一个校准 run 一个 Python 进程）
Python Calibration Engine（SRT / 规则 / 校验 / 合并 / verify）
        │ HTTPS
LLM Providers
```

### 0.2 与 v1 的差异

| 维度 | v1 计划 | v2 重写 |
|---|---|---|
| Electron | 保持 33.3.1 | 升级到 45.5.x |
| Node | Electron 20 + 外挂 Node 24 sidecar | Electron 内置 Node 24.22.3，无 sidecar |
| Agent Host | 独立 `node.exe` 子进程 | Electron `utilityProcess` |
| RPC | stdio JSON-RPC | `MessageChannelMain` + stdio adapter（CI） |
| 仓库 | 双工程、根目录保留旧壳 | npm workspaces 多包 monorepo，`apps/desktop` + `apps/agent-host` + `packages/*` |
| 构建 | electron-vite 5 / Vite 7 | electron-vite 6 / Vite 8 |
| TypeScript | 5.9 | 5.9 基线，7.0.2 作为 P0 门禁候选 |
| 打包 | 额外携带 node.exe | 不再携带 Node 运行时；只携带 Python 运行时 |
| 工期 | 18 周 | 22 周（含 Electron 45 迁移与仓库重写） |

### 0.3 五个关键决策

| # | 决策 | 理由 |
|---|---|---|
| D1 | 升级 Electron 到 45.5.x，直接用内置 Node 24.22.3 | 消除双运行时；不再打包 `node.exe`；主进程、utilityProcess、CI 版本一致 |
| D2 | Agent Host 跑在 `utilityProcess`，不跑在 Electron Main | 崩溃不拖垮 UI；保留进程隔离；仍使用 Electron 自带 Node，无需额外运行时 |
| D3 | Electron 内用 `MessageChannelMain`，CI 用 stdio adapter | UI 路径低延迟、无端口、无鉴权面；CI 可 headless 跑同一套 Host |
| D4 | 仓库重写为 npm workspaces 多包工程 | 明确 `desktop / agent-host / agent-core / calib-*` 边界；避免继续在单包 `src` 里堆 Agent |
| D5 | 工作流优先，模型只提议；commit 不对模型暴露 | 字幕正确性不能交给自由 Agent；校验器/合并器/verifier 是唯一权威 |

### 0.4 目标产物

1. **Electron 45.5 桌面应用**：现有功能不回归，构建/类型检查/冒烟通过。
2. **VT Agent Host（utilityProcess）**：可独立启动、可重启、可 headless CI。
3. **Agent Core 多包**：Runtime、Session、Tools、LLM、MCP、Workflow、Subagent、Context、Policy、Telemetry。
4. **Python Calibration MCP Server**：细粒度工具，一个校准 run 一个进程。
5. **Calibration Cockpit**：阶段、块、diff、拒绝原因、工具时间线、取消/恢复/回放。
6. **评测与学习闭环**：黄金语料、基线对比、拒绝原因聚类、提示词/模型 A/B。
7. **可回滚发布**：v1 安装包保留；v2 通过 feature flag 灰度；旧链路保留一个版本。

### 0.5 参考排期

按 4 个角色并行（Agent Core、Python Domain、Electron/UI、QA/Eval）约 **22 周**；单人顺序执行约 **36–42 周**。本计划按技术依赖排期，不按成本压缩。

---

## 1. 目标、边界与成功标准

### 1.1 业务目标

把当前“确定性流水线 + 自造文本工具协议”的 AI 校准，升级为：

- **可观测**：每次 LLM 请求、工具调用、校验拒绝、块提交都有结构化事件。
- **可恢复**：进程崩溃、用户取消、应用重启后，从最近检查点继续，不重复提交。
- **可评审**：提议、评审、仲裁角色分离；评审只看证据与提议，不看提议者推理。
- **可学习**：采纳/拒绝/人工修正进入语料库，驱动规则、提示词、模型路由迭代。
- **可隔离**：不同字幕、不同轮次、不同块、不同 cue 的状态与记忆不串。
- **可维护**：Electron、Node、构建工具、Agent 内核、领域引擎各自有清晰边界。

### 1.2 技术目标

| 目标 | 衡量方式 |
|---|---|
| Electron 45 升级完成 | `npm run build`、`typecheck`、现有冒烟测试全绿 |
| 单一 Node 24 运行时 | 应用内无额外 `node.exe`；主进程/utilityProcess 均 Node 24.22.3 |
| Agent Host 进程隔离 | Host 崩溃不导致主窗口退出；可自动重启 |
| Headless 可测 | 不启动 Electron，CI 可用 stdio adapter 跑完整校准 |
| 原生工具调用 | LLM 走 `tools/tool_calls/role:"tool"`，不再靠正则解析自然语言 JSON |
| 工作流可恢复 | 任意阶段 kill 进程，恢复后最终 SRT hash 与不中断一致 |
| 身份可追踪 | 每个事件、变更、提交都带 `subtitle_id/run_id/chunk_id/cue_key` |
| 旧链路可回退 | feature flag 关闭后，旧 `calib:run` 行为不变 |

### 1.3 非目标

- 不做 dsh 的 Web / Desktop / TUI 工作台。
- 不做 ZCode 的 IDE、文件编辑、终端、浏览器、插件商店。
- 不做通用聊天 Agent；校准 Agent 是“受约束的 Agentic Workflow”。
- 不在首版做多用户、云端多租户、远程 Agent Host。
- 不在首版做自动改知识库；规则候选必须人工/高置信审核。
- 不重写 Python 字幕语义；只把 Python 能力包成 MCP 工具。
- 不追求“所有依赖最新”；以 Electron 45 / Node 24 为主线，TypeScript 7 只做门禁候选。

### 1.4 成功标准

| 维度 | 成功标准 |
|---|---|
| 兼容性 | Electron 45 下现有窗口、设置、字幕、媒体、编辑器、Live 功能不回归 |
| 正确性 | 字幕不变量 100% 通过；非 `fix-en` 模式英文行 0 改动 |
| 基线 | 黄金语料变更集合与现有基线一致，或经人工确认的等价改进 |
| 恢复 | 中断恢复后最终输出 hash 与不中断一致 |
| 隔离 | 交错跑 A/B 两个字幕，零交叉污染；旧 `text_hash` 提交必须被拒 |
| 可观测 | 事件 seq 连续、可回放；UI 能看到工具/校验/提交 |
| 性能 | 1000 cue 片源可完成；Host 常驻内存 < 500 MB；无 OOM |
| 安全 | 无 shell/任意写盘；密钥不出现在日志/会话文件；SSRF 防护通过 |
| 发布 | 干净 Windows x64 安装即用；v1 安装包可回退 |

---

## 2. 为什么现在可以全面升级

### 2.1 旧约束已经消失

| 旧约束 | 现状 |
|---|---|
| Electron 33 只带 Node 20 | Electron 45.5.0 带 Node 24.22.3 |
| 需要外挂 Node 24 sidecar | `utilityProcess` 直接用 Electron 的 Node 24 |
| 需要单独打包 `node.exe` | 不再需要；只保留 Python 运行时 |
| 需要双工程隔离 Node 版本 | 可以统一为 Node 24 monorepo |
| 构建工具只支持 Vite 7 | electron-vite 6 支持 Vite 8；Vite 8 要求 Node >=22.12 |

### 2.2 升级收益

- **运行时统一**：Electron Main、utilityProcess、测试全部 Node 24.22.3，避免 ABI/语法/内置模块差异。
- **打包简化**：去掉 ~80 MB 的 Node sidecar，减少安装包体积与签名面。
- **进程隔离保留**：Agent Host 仍在 utilityProcess，不在 Main；崩溃不拖垮 UI。
- **现代工具链**：Electron 45 / Chromium 156 / Vite 8 / electron-vite 6，后续升级路径更短。
- **内置 SQLite**：Node 24 的 `node:sqlite` 可避免 native 模块 rebuild；需 P0 验证。
- **安全基线更好**：Electron 45 的 ASAR integrity、进程模型、Chromium 安全修复都可直接用。

### 2.3 升级代价

- Electron 33 → 45 跨 12 个大版本，Chromium 行为、`require()` 限制、窗口/捕获/Worker 行为都要回归。
- electron-vite 5 → 6、Vite 7 → 8，配置、插件、路径别名需要重写。
- 仓库从单包变多包，路径、构建、测试、安装器全部要改。
- TypeScript 7 是候选，不是硬目标；如果工具链不兼容，固定 5.9，不让版本升级阻塞主线。
- `node:sqlite` 在 Electron 中的可用性需要实测；不可用则回退 `better-sqlite3` + `@electron/rebuild`。

---

## 3. 目标架构

### 3.1 进程模型

```text
┌─────────────────────────────────────────────────────────────┐
│ Electron 45 Renderer（React 19）                              │
│  Calibration Cockpit：阶段 / 块 / diff / 拒绝原因 / 时间线    │
└──────────────────────────┬──────────────────────────────────┘
                           │ Electron IPC（typed / contextBridge）
┌──────────────────────────▼──────────────────────────────────┐
│ Electron 45 Main（Node 24.22.3）                              │
│  - AgentHostSupervisor：utilityProcess.fork / health / restart│
│  - CalibrationJobService：start/cancel/resume/snapshot        │
│  - AgentEventBridge：Host 事件 -> Renderer IPC                │
│  - 不持有 Agent 状态、不拼提示词、不做校验                    │
└──────────────────────────┬──────────────────────────────────┘
                           │ utilityProcess + MessageChannelMain
┌──────────────────────────▼──────────────────────────────────┐
│ VT Agent Host（Electron utilityProcess，Node 24.22.3）        │
│  Agent Core：Runtime / Session / Tools / LLM / MCP            │
│  Workflow：Durable Workflow / Subagents / Policy / Telemetry  │
│  Calib Domain Adapter：Prompts / Schemas / Eval               │
└──────────────────────────┬──────────────────────────────────┘
                           │ MCP stdio（一个 run 一个 Python 进程）
┌──────────────────────────▼──────────────────────────────────┐
│ Python Calibration Engine（现有工程，重构后）                 │
│  SRT 不变量 / 分块 / 规则 / 校验 / 合并 / verify / KB / 证据  │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS
                    LLM Providers / 外部 MCP Servers
```

### 3.2 三层职责

| 层 | 负责 | 不负责 |
|---|---|---|
| Electron Main | 进程生命周期、IPC、事件转发、文件对话框、密钥解密 | Agent 状态、LLM 调用、工具执行、校验 |
| VT Agent Host | 会话、LLM、工具、MCP、工作流、子代理、策略、事件 | SRT 解析、术语校验、合并、verify |
| Python Engine | 字幕领域确定性逻辑、KB/证据、MCP 工具、写盘提交 | LLM 循环、UI、会话投影 |

### 3.3 为什么用 utilityProcess，而不是 Main 或 sidecar

| 方案 | 结论 | 理由 |
|---|---|---|
| Agent 跑在 Electron Main | 拒绝 | LLM/工具/崩溃会影响 UI；Main 应保持薄 |
| 外挂 Node 24 sidecar | 不再需要 | Electron 45 已经带 Node 24；再带一个运行时是重复 |
| `utilityProcess` | 采用 | 有独立进程、使用 Electron Node、可通过 MessagePort 通信、生命周期可监督 |
| Worker Thread | 拒绝 | 不是进程隔离；崩溃/阻塞仍影响主进程 |
| 本地 HTTP 服务 | 拒绝 | 多一个端口/鉴权面；桌面应用不需要 |

### 3.4 传输抽象

Agent Host 不绑定 Electron，传输层抽象为：

```ts
interface HostTransport {
  start(): Promise<void>;
  send(message: RpcMessage): void;
  onMessage(handler: (message: RpcMessage) => void): void;
  onClose(handler: () => void): void;
  close(): Promise<void>;
}
```

两种实现：

| 实现 | 场景 | 说明 |
|---|---|---|
| `ElectronParentPortTransport` | Electron 运行时 | `process.parentPort` + `MessageChannelMain`，结构化消息 |
| `StdioTransport` | CI / headless | NDJSON JSON-RPC，stdin/stdout |

这样同一套 Agent Core 既能在 Electron 里跑，也能在 CI 里直接跑。

### 3.5 Python MCP 进程模型

- **一个校准 run 一个 Python MCP Server 进程**。
- Host 通过 `child_process.spawn` 启动 `python calib_mcp_server.py`，stdio 传输。
- 进程内只保存当前 run 的状态；不共享 `SESSIONS` 全局 map。
- run 结束/取消/失败：Host 先 `calib_session_close`，再 kill；超时强杀。
- 并发两个字幕：两个独立 Python 进程，独立 cwd/temp dir。
- 恢复：新进程从 SQLite/JSONL 检查点加载，不依赖旧进程内存。

### 3.6 进程生命周期

| 场景 | 行为 |
|---|---|
| 应用启动 | 不立即启动 Host；首次校准或打开 Cockpit 时懒启动 |
| Host 启动 | `utilityProcess.fork`，`serviceName: "vt-agent-host"`，`stdio: "pipe"` |
| 健康检查 | `host.ping` 2s 超时；连续 3 次失败重启 |
| Host 崩溃 | 指数退避重启（1s/2s/4s，最多 5 次）；保留最近 session 快照 |
| 应用退出 | 先 `host.shutdown`，5s 后 `kill()`；同时关闭所有 Python 子进程 |
| 更新 | 旧 Host 退出，新 Host 启动；未完成 run 标记 `interrupted`，可恢复 |
| 多窗口 | 一个应用一个 Host；session 级隔离；不按窗口起多 Host |

---

## 4. 版本升级矩阵

### 4.1 目标版本

| 组件 | 当前 | 目标 | 说明 |
|---|---|---|---|
| Electron | `^33.3.1` | `45.5.x` | 内置 Node 24.22.3、Chromium 156 |
| Chromium | Electron 33 自带 | 156.0.8078.x | 随 Electron 45 |
| Node | Electron 33 的 20.x；本机 22.23.2 | 24.22.3（Electron 内置） | 构建机也安装 Node 24 LTS |
| electron-vite | `^5.0.0` | `6.0.0` | 支持 Vite 8 |
| Vite | `^7.3.8` | `8.4.x` | Node >=22.12 |
| React | `^19.2.0` | `19.2.x` | 保持 |
| TypeScript | `^5.9.3` | 5.9.3 基线；7.0.2 门禁候选 | 不让 TS 7 阻塞 Electron 升级 |
| @types/node | `^22.15.0` | `^24.19.0` | 与 Node 24 对齐 |
| @types/react | `^19.3.0` | 19.3.x | 保持 |
| electron-vite 插件 | `@vitejs/plugin-react` 5.x | 最新兼容版 | P0 验证 |
| 包管理器 | npm + package-lock | npm workspaces + 单一 lock | 不引入 pnpm |

### 4.2 Node 24 能力使用边界

| 能力 | 用法 | 注意 |
|---|---|---|
| 原生 TypeScript type stripping | 开发/测试可跑可擦除语法 `.ts` | 生产仍用 esbuild 打包；避免 `enum`/`namespace`/参数属性 |
| `node:test` | 单元/契约/集成测试 | 统一测试入口；覆盖率用 c8 |
| `node:sqlite` | 会话索引/检查点/记忆表 | P0 在 Electron utilityProcess 中实测；不可用则 `better-sqlite3` + rebuild |
| `fetch` / `AbortSignal` | LLM HTTP、健康检查 | 统一超时、取消、重试 |
| `AsyncLocalStorage` | `sessionId/runId/traceId` 上下文 | 只用于日志/追踪，不作业务状态真源 |
| `worker_threads` | 大文件哈希、批量统计 | 不把 LLM/工具调用放 worker |
| `require(esm)` | 兼容 CJS 依赖 | 新代码统一 ESM |
| `crypto` | `sha256` 身份键、token | 用 `node:crypto` |

### 4.3 Electron 45 迁移审计清单

| # | 检查项 | 动作 |
|---|---|---|
| E1 | Renderer `require()` | Electron 45 只允许 `electron` 等模块；审计 `src/renderer`，改用 preload API |
| E2 | `contextIsolation` / `nodeIntegration` | 保持 `contextIsolation: true`、`nodeIntegration: false`；尽量启用 `sandbox` |
| E3 | preload 依赖 | preload 只用 `electron` 与共享类型；不引 fs/child_process |
| E4 | 原生模块 | 当前仅 `iconv-lite`（纯 JS）；无 native 模块，升级阻力小 |
| E5 | `BrowserWindow` / 透明窗口 | Chromium 156 下回归透明、无边框、覆盖窗、截图 |
| E6 | `webContents` 捕获/iframe/worker | 若使用，按 Electron 45 breaking changes 回归 |
| E7 | `shell.openExternal` | 只允许 http/https；禁止文件/自定义协议 |
| E8 | ASAR / 安装器 | Electron 45 仅 64-bit；确认安装器 x64；启用 ASAR integrity |
| E9 | `utilityProcess` | 入口从 asar 解包；验证 `process.parentPort`、MessagePort、stdio |
| E10 | `node:sqlite` | 在 utilityProcess 中做打开/WAL/写入/崩溃测试 |
| E11 | electron-vite 6 / Vite 8 | 重写配置、别名、插件、构建产物路径 |
| E12 | TypeScript 7 | 单独 spike；不通过则固定 5.9.3 |

### 4.4 P0 兼容性 Spike（必须先做）

1. **Electron 45 空壳启动**：主窗口、透明、无边框、IPC、preload。
2. **utilityProcess 启动**：`fork` 一个最小 Host，`process.parentPort` 收发消息。
3. **MessageChannelMain**：Main ↔ Host 双向 RPC，传输 1 MB 消息。
4. **`node:sqlite`**：在 utilityProcess 中打开 DB、WAL、写入、关闭、重开。
5. **Python MCP**：Host 用 stdio 启动 Python，列出工具，调用一个 `ping`。
6. **electron-vite 6 / Vite 8**：现有 renderer 能构建，overlay 多入口正常。
7. **现有测试**：`test:calib`、`test:subtitle:contract`、`test:subtitle:python`、`test:smoke`、`test:ui` 至少核心通过。
8. **TypeScript 7**：`tsc --noEmit` 是否能跑；不能则记录并回退 5.9。

**Spike 失败处理**：任一基础能力失败，先修 P0，不进入 P1；不得把问题留到 P4。

---

## 5. 仓库与构建重写

### 5.1 目标布局

```text
视频工具箱-TypeScript/
├── package.json                    # npm workspaces 根
├── package-lock.json
├── tsconfig.base.json
├── electron.vite.config.ts         # 或 apps/desktop/electron.vite.config.ts
├── apps/
│   ├── desktop/
│   │   ├── package.json
│   │   ├── electron.vite.config.ts
│   │   └── src/
│   │       ├── main/
│   │       ├── preload/
│   │       ├── renderer/
│   │       └── shared/
│   └── agent-host/
│       ├── package.json
│       ├── src/
│       │   ├── main.ts
│       │   ├── transport/
│       │   │   ├── electron-parent-port.ts
│       │   │   └── stdio.ts
│       │   └── lifecycle.ts
│       └── dist/
├── packages/
│   ├── agent-core/                 # runtime/session/tools/llm/mcp/workflow/subagent/context/policy
│   ├── agent-llm/                  # provider adapters
│   ├── agent-mcp/                  # MCP hub/client
│   ├── agent-workflow/             # durable workflow engine
│   ├── calib-domain/               # 校准类型/提示词/schema
│   ├── calib-workflow/             # 校准状态机
│   ├── calib-memory/               # 分层记忆/身份键/检索
│   ├── calib-preset/               # preset/角色/工具子集/policy
│   ├── calib-eval/                 # 黄金语料/指标/回放
│   └── shared/                     # IPC/RPC/事件共享类型
├── python/
│   └── calib_mcp_server.py         # 新增：MCP 入口，复用现有 Python 引擎
├── installer/                      # 现有安装器，更新资源
├── tools/                          # 现有测试/门禁，路径适配
├── docs/
│   ├── agent-calibration-refactor.md
│   ├── vt-calib-agent-platform.md
│   ├── vt-calib-agent-node24-plan.md       # v1，历史
│   └── vt-calib-agent-node24-plan-v2.md    # 本文
└── README.md
```

### 5.2 迁移映射

| 当前路径 | 目标路径 | 说明 |
|---|---|---|
| `src/main/**` | `apps/desktop/src/main/**` | 机械移动，不改逻辑 |
| `src/preload/**` | `apps/desktop/src/preload/**` | 机械移动 |
| `src/renderer/**` | `apps/desktop/src/renderer/**` | 机械移动 |
| `src/shared/**` | `apps/desktop/src/shared/**` 或 `packages/shared` | 先保留在 desktop，跨包类型再抽 |
| `tools/**` | `tools/**` | 路径适配，不移动业务 |
| `installer/**` | `installer/**` | 更新资源路径 |
| `src/features/...` Python | 外部 Python 工程 | 不复制；通过 MCP 适配 |
| `out/**` | `apps/desktop/out/**` | 构建产物 |
| `dist/**` | `installer/dist/**` | 安装产物 |

### 5.3 迁移策略

1. **先机械移动，再升级依赖**：第一步只改路径/配置，不改业务逻辑；用 git diff 确认。
2. **冻结 `main`**：v2 在 `arch/v2` 长分支开发；`main` 只接受 P0/P1 修复。
3. **每周 rebase**：`arch/v2` 每周 rebase `main`，避免大爆炸合并。
4. **旧链路保留**：v1 的 `calib:run` 路径在 v2 中保留到 G8；通过 feature flag 切换。
5. **分阶段删除**：G8 后再删旧 `calib_ai_agent` 顶层编排和旧文本工具协议；不在 P0 删除。

### 5.4 npm workspaces

根 `package.json`：

```json
{
  "name": "video-toolbox",
  "private": true,
  "workspaces": ["apps/*", "packages/*"],
  "engines": { "node": ">=24.0.0 <25" },
  "scripts": {
    "dev": "npm run dev -w @vt/desktop",
    "build": "npm run build -w @vt/agent-host && npm run build -w @vt/desktop",
    "typecheck": "npm run typecheck --workspaces --if-present",
    "test": "npm run test --workspaces --if-present"
  }
}
```

规则：

- 只有一个根 `package-lock.json`；CI 用 `npm ci`。
- `apps/desktop` 依赖 Electron；`apps/agent-host` 不依赖 Electron（只依赖类型）。
- `packages/agent-core` 不依赖 Electron；`apps/agent-host` 负责 `process.parentPort` 适配。
- `packages/calib-*` 不依赖 renderer；只依赖 Node/共享类型。
- 禁止跨包相对路径 `../../`；用 workspace 包名和 `exports`。

### 5.5 构建流水线

```text
npm ci
  -> build packages (tsc -b / esbuild)
  -> build agent-host (esbuild -> dist/agent-host.cjs)
  -> build desktop (electron-vite build)
  -> copy agent-host dist to installer resources
  -> build installer
```

- Agent Host 入口打成 **CJS 单文件**（`agent-host.cjs`），兼容 `utilityProcess.fork`；内部包可用 ESM。
- Desktop 主进程/preload/renderer 由 electron-vite 6 构建。
- `apps/agent-host/dist/**` 在安装器中 **asarUnpack**，因为 utilityProcess 需要真实文件路径。
- Python 运行时仍按现有方式打包；`python/calib_mcp_server.py` 与引擎一起解包。

### 5.6 开发/生产路径

```ts
function resolveAgentHostEntry(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app.asar.unpacked', 'agent-host', 'agent-host.cjs')
  }
  return path.join(app.getAppPath(), 'apps', 'agent-host', 'dist', 'agent-host.cjs')
}
```

- 开发态可用 `VT_AGENT_HOST_ENTRY` 覆盖。
- 生产态不读用户可写目录中的 Host，防止替换。
- Host 入口做 SHA256 校验（打包时写入 manifest），启动前比对。

### 5.7 分支与发布

| 分支/标签 | 用途 |
|---|---|
| `main` | v1 稳定；只接受 P0/P1 修复 |
| `arch/v2` | v2 长分支；每周 rebase |
| `feat/*` | 功能分支；PR 到 `arch/v2` |
| `v2.0.0-alpha.N` | 内部 alpha |
| `v2.0.0-beta.N` | 灰度 beta |
| `v2.0.0` | 正式版 |

---

## 6. Agent Core 设计

### 6.1 模块清单

```text
packages/agent-core/src/
├── runtime/
│   ├── agent-runtime.ts
│   ├── turn-machine.ts
│   ├── inbox.ts
│   └── cancellation.ts
├── session/
│   ├── event-store.ts
│   ├── event-types.ts
│   ├── projection.ts
│   └── checkpoint.ts
├── tools/
│   ├── registry.ts
│   ├── scheduler.ts
│   ├── executor.ts
│   └── policy.ts
├── llm/
│   ├── gateway.ts
│   ├── provider.ts
│   ├── openai-compat.ts
│   ├── anthropic.ts
│   └── token-meter.ts
├── mcp/
│   ├── hub.ts
│   ├── client.ts
│   ├── naming.ts
│   └── result.ts
├── workflow/
│   ├── engine.ts
│   ├── definition.ts
│   └── checkpoint-store.ts
├── subagent/
│   ├── manager.ts
│   ├── profiles.ts
│   └── result.ts
├── context/
│   ├── builder.ts
│   └── compaction.ts
├── policy/
│   ├── allowlist.ts
│   └── guard.ts
└── telemetry/
    ├── spans.ts
    └── metrics.ts
```

### 6.2 Session：append-only 事实源

每次校准运行一个 `session`，事件写 `sessions/<session_id>/events.jsonl`，SQLite 只做索引和投影缓存。

核心事件：

```ts
type AgentEvent =
  | { type: "session/created"; sessionId: string; preset: string; input: unknown }
  | { type: "session/started"; sessionId: string }
  | { type: "turn/started"; turnId: string; input: UserInput }
  | { type: "step/started"; stepId: string; index: number }
  | { type: "llm/request"; requestId: string; model: string; messagesHash: string; toolNames: string[]; tokensEst: number }
  | { type: "llm/delta"; requestId: string; kind: "text" | "reasoning" | "tool_args"; text: string }
  | { type: "llm/response"; requestId: string; finishReason: string; usage: Usage; toolCalls: ToolCall[] }
  | { type: "tool/call"; callId: string; name: string; argsDigest: string; round: number }
  | { type: "tool/result"; callId: string; ok: boolean; durationMs: number; resultBytes: number; errorCode?: string }
  | { type: "workflow/phase"; phase: string; status: "enter" | "exit"; detail?: unknown }
  | { type: "validation/reject"; chunkId: string; num: string; reason: string }
  | { type: "chunk/commit"; chunkId: string; accepted: number; rejected: number; changesHash: string }
  | { type: "turn/finished"; turnId: string; status: "completed" | "cancelled" | "failed"; error?: string }
  | { type: "session/ended"; sessionId: string; status: string; stats: SessionStats };
```

原则：

- **模型可见即已记录**：进入模型的每条消息都能从事件重建。
- 事件只追加，不修改；`seq` 严格递增。
- 大文本存 hash + artifact 引用，事件里只存摘要。
- 密钥/完整正文脱敏。
- 投影是事件纯函数，可重建 UI 状态。
- 检查点单独存，但与事件 `seq` 对齐。

### 6.3 Turn / Step 循环

```ts
async function runTurn(session: Session, input: UserInput) {
  const turn = session.startTurn(input);
  while (!turn.done) {
    const step = turn.startStep();
    const messages = context.build(session, step);
    const tools = toolRegistry.toModelSchemas(step.toolScope);

    const response = await llm.stream({
      model: step.model,
      messages,
      tools,
      toolChoice: "auto",
      signal: step.signal,
    });

    for await (const event of response) {
      session.append(event);
      if (event.type === "tool_call") {
        const result = await toolExecutor.execute(event, step);
        session.append({ type: "tool/result", ...result });
      }
    }

    if (!response.hasToolCalls) turn.finish(response);
    if (turn.steps >= maxSteps) turn.fail("MAX_STEPS");
  }
  return turn.result;
}
```

关键点：

- `tool_calls` 与最终文本在一个 step 内闭环。
- 工具结果以 `role:"tool"` 回填，不拼自然语言。
- 每个 step 有独立 `signal`，取消向上传播。
- 工具失败不终止 turn，作为错误结果回给模型。
- 达到 `maxSteps` / `maxToolCalls` / `maxWallClock` 显式失败，不静默截断。

### 6.4 ToolRegistry 与 ToolScheduler

```ts
interface ToolDefinition<I = unknown, O = unknown> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  readOnly: boolean;
  openWorld?: boolean;
  destructive?: boolean;
  concurrentSafe?: boolean;
  timeoutMs?: number;
  maxResultBytes?: number;
  execute(args: I, ctx: ToolContext): Promise<ToolResult<O>>;
}
```

调度规则：

- `readOnly && concurrentSafe` → 可并行。
- `destructive` → 独占、串行、作为并行组屏障。
- `openWorld` → 可并行，但受每服务器/每域名限流。
- 依赖关系用 `dependsOn` 表达，拓扑排序后分组。
- 每轮最多 `maxToolCallsPerRound`，全局最多 `maxToolCallsTotal`。
- 同一 `(tool, argsHash)` 在 TTL 内复用结果，避免模型重复查证。
- 结果超 `maxResultBytes` 截断，并写 artifact 引用。

### 6.5 LlmGateway

```ts
interface LlmProvider {
  id: string;
  capabilities(model: string): ModelCapabilities;
  stream(req: LlmRequest, opts: CallOptions): AsyncIterable<LlmEvent>;
  complete(req: LlmRequest, opts: CallOptions): Promise<LlmResponse>;
}

interface ModelCapabilities {
  contextWindow: number;
  maxOutput: number;
  tools: boolean;
  parallelToolCalls: boolean;
  jsonSchema: boolean;
  streaming: boolean;
  reasoning: boolean;
  vision: boolean;
}
```

能力探测顺序：

1. 配置显式声明优先。
2. 模型目录给出默认能力。
3. 首次请求失败按错误类型探测并缓存：
   - 不支持 `tools` → 切文本协议；
   - 不支持 `parallel_tool_calls` → 串行；
   - 不支持 `response_format` → 提示词 JSON + 修复；
   - 不支持 `stream` → 非流式；
   - 不支持 `reasoning_effort` → 去参数重试。

错误分类：

| 错误 | 动作 |
|---|---|
| `UnsupportedTools` | 切文本协议，记录能力缓存 |
| `ContextOverflow` | 压缩/二分块/降低证据 |
| `RateLimit` | 指数退避 + jitter，尊重 Retry-After |
| `QuotaExhausted` | 立即失败，给可操作提示 |
| `ContentInspection` | 不回问同一内容，二分隔离 |
| `Truncated` | 加倍输出预算，仍截断则二分 |
| `InvalidJSON` | 重问一次 + 整改要求，仍失败跳过并记失败 |
| `Cancelled` | 停止，保留已提交块 |

### 6.6 McpHub

```ts
interface McpServerConfig {
  name: string;
  transport: "stdio" | "streamable-http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  allowedTools?: string[];
  toolCallTimeoutMs?: number;
  reconnect?: { enabled: boolean; initialDelayMs: number; maxDelayMs: number; maxAttempts: number };
}
```

行为：

- 启动时连接，失败不阻塞 Host；工具列表为空并记录错误。
- 工具名 `mcp__<server>__<tool>`，避免与内置工具冲突。
- `list_changed` 通知触发后台刷新。
- 断线重连，退避上限。
- `getToolSnapshot()` 只读内存，不发起 I/O。
- `callTool()` 统一超时、取消、结果规范化。
- 外部 MCP 工具默认只读；写工具需显式 `allowWrite` + 审批。
- 服务器输出视为不可信数据，不进入 system prompt。

### 6.7 WorkflowEngine：持久化是核心补强

dsh 的 workflow 明确“没有日志化或恢复，进程重启后无法继续”。字幕校准经常跑几十分钟，必须补上。

```ts
interface WorkflowDefinition<S, R> {
  id: string;
  version: string;
  initial(input: unknown): S;
  steps: StepDefinition<S>[];
  run(ctx: WorkflowContext<S>): Promise<R>;
}

interface StepDefinition<S> {
  id: string;
  run(ctx: StepContext<S>): Promise<StepResult>;
  compensate?(ctx: StepContext<S>): Promise<void>;
}
```

能力：

- 顺序/分支/并行/扇出。
- 每步结束写 checkpoint：`{ runId, stepId, stateHash, state, seq }`。
- 重启时从最后一个 `completed` 检查点恢复。
- 每个写步骤有 `idempotencyKey`。
- 失败时按逆序执行 `compensate`（清理临时文件、释放 MCP session）。
- 事件：`workflow/start`、`workflow/phase`、`workflow/step`、`workflow/end`。
- 取消：协作式，保留已提交块。
- 回放：从事件 + 检查点重建运行。

### 6.8 Subagent 管理

| 角色 | 模型 | 工具 | 输出 | 用途 |
|---|---|---|---|---|
| `proposer` | 主校准模型 | 证据 + 预检 | `changes[]` | 逐块提议 |
| `reviewer` | 独立模型 | 只读证据 | `{verdict, reasons}` | 复核提议 |
| `arbiter` | 第三方模型 | 只读证据 | `{verdict, reasons}` | 处理分歧 |
| `explorer` | 轻量模型 | 只读证据 | 证据摘要 | 可选，先查证再提议 |

约束：

- 每个子代理有独立 system prompt、工具子集、模型配置、预算。
- 子代理只能返回结构化结果，父级不读它的中间消息。
- 子代理失败返回 `null`/错误，由 workflow 决定降级。
- 子代理不能提交，提交只由 workflow 执行。
- 所有子代理共享同一个 `McpHub`/ToolRegistry，但作用域隔离。

### 6.9 ContextBuilder 与 Compaction

- 先算 system + tools schema + output reserve，再决定块字符数。
- 规则按块裁剪（复用现有 `select_rules_for_chunk` 思路）。
- 证据按 token 预算裁剪，A 级优先。
- 超预算时先裁社区证据，再裁低相关规则，最后二分块。
- 工具结果只保留结构化摘要；完整结果写 artifact。
- 旧块只保留 `run_digest`，不保留完整对话。

### 6.10 Policy / Guard

- **无 shell、无文件写入**：Agent Host 不注册 shell/fs write 工具；唯一写路径是 Python 的 `calib_commit_chunk`。
- **工具 allowlist**：每个 preset 显式列出可用工具；默认只读。
- **路径策略**：`src/out/report` 只允许工作目录/数据根；禁止 `..`、符号链接逃逸。
- **URL 策略**：只允许 http/https；禁止 localhost、私有网段、云元数据、`file://`；重定向逐跳校验。
- **提示词注入**：外部工具输出只作为 `role:"tool"` 数据；不改变 system prompt；校验器不因外部文本放宽规则。
- **预算**：每 turn 的 token/工具调用/墙钟上限；超限显式失败。
- **重复调用**：同一工具+参数在窗口内重复 N 次 → 提醒/阻断。
- **审批**：写工具、外部 MCP 写工具、人工复核模式需要审批。

### 6.11 Telemetry

- LLM：请求数、token、首 token 延迟、总延迟、错误类型。
- 工具：调用数、成功率、P50/P95、结果大小。
- 校准：块数、采纳率、拒绝率、拒绝原因分布、verify 通过率。
- 工作流：阶段耗时、检查点恢复次数、取消次数。
- 成本：按模型/角色/块统计。
- 所有指标可按 session/run/model/mode 聚合。

---

## 7. 字幕校准领域层

### 7.1 领域对象

```ts
interface Cue { num: string; start: string; end: string; zh: string; ref: string; }
interface Chunk { id: string; cues: Cue[]; chars: number; rules: Rule[]; evidence: Evidence[]; }
interface Rule { wrong: string; canonical: string; source: string; hot: boolean; }
interface Evidence { kind: "kb" | "web" | "audio" | "frame"; tier: "official" | "wiki" | "encyclopedia" | "community" | "other"; text: string; url?: string; }
interface Change { num: string; oldZh: string; newZh: string; reason: string; style: "term" | "rewrite"; }
interface Verdict { ok: boolean; code: string; reason: string; normalized?: string; }
interface Commit { chunkId: string; accepted: Change[]; rejected: Array<{ change: Change; verdict: Verdict }>; hash: string; }
```

### 7.2 身份键

```text
subtitle_id = "sha256:" + sha256(原始字幕文件字节)
run_id      = ulid()
parent_run_id = 上一轮 run_id（再次校准）
chunk_id    = "sha256:" + sha256(run_id + ":" + cue_from + ":" + cue_to + ":" + planner_version)
cue_key     = "sha256:" + sha256(subtitle_id + ":" + cue_index + ":" + start + ":" + end)
text_hash   = "sha256:" + sha256(当前中文行)
```

规则：

- `subtitle_id` 用内容哈希，不用文件名；同名不同内容、改名、复制到别的目录都不会串。
- `cue_key` 用“序号 + 时间轴”；序号单独用不够，源字幕重排/插入时会错位。
- `chunk_id` 绑定 `run_id`；同一 cue 在不同轮次属于不同块。
- `context_key = (subtitle_id, mode, style, rules_version)`；同一文件不同模式是两份记忆。
- 用户手工编辑过的 cue 标 `human_edited=true`，后续轮次默认保护。

### 7.3 分层记忆

| 层级 | 内容 | 生命周期 | 用法 |
|---|---|---|---|
| L0 稳定层 | system prompt、工具 schema、模式规则、输出 schema | 全局只读 | 每块都带，保证行为一致 |
| L1 运行层 | mode/style、知识库快照、本轮目标、模型配置 | 一个 run | 每块按需注入 |
| L2 块层 | 当前 chunk 的 cue、参考行、hot/warm 规则、证据、上一轮拒绝原因 | 一个 chunk | 只给当前块 |
| L3 剧情层 | 已提交块的运行摘要：已确认官方名、未解决术语、反复错形 | 一个 run | 压缩后注入后续块 |
| L4 长期层 | 术语库、历史采纳/拒绝案例、人工修正、风格指南 | 跨 run | 按术语/作品检索，不整库注入 |

每块只组装一个 `ContextPackage`：

```json
{
  "subtitle_id": "sha256:...",
  "run_id": "01J...",
  "parent_run_id": "01J...",
  "chunk_id": "sha256:...",
  "mode": "wuwa-ko",
  "style": "term",
  "round": 2,
  "cue_range": [120, 180],
  "cues": [{"num": "120", "zh": "...", "ref": "..."}],
  "rules": [{"wrong": "...", "canonical": "...", "hot": true}],
  "prev_changes": [{"cue_key": "...", "old": "...", "new": "..."}],
  "run_digest": "已确认：...；未解决：...",
  "evidence": [{"kind": "web", "tier": "official", "text": "..."}],
  "feedback": "上一轮第 3 条因证据不足被拒",
  "output_schema": {"...": "..."}
}
```

多轮规则：

- 第二轮用 `parent_run_id` + `resume_from`，以第一轮产物为起点。
- `prev_changes` 按 `cue_key` 过滤，只注入当前块及相邻 cue。
- 不重新从原始源跑；源文件变化则新开 `subtitle_id`，不强行续接。
- `run_digest` 只放结论，不放原始对话。
- 人工修改默认保护，除非用户显式要求重校。

### 7.4 校准工作流

```text
OPEN
  -> BASELINE            机械基线（可跳过：resume_from）
  -> PROTECT_REFS        参考行保护
  -> EXTRACT             SRT -> cue 表
  -> KB_LOAD             术语库/规则
  -> PLAN                分块（cue 数/字符预算/句子边界）
  -> CHUNK_LOOP          对每个块：
       PREPARE           取块、规则、证据、上下文包
       PROPOSE           proposer agent（可多轮工具）
       VALIDATE          term/rewrite 确定性校验
       REVIEW            可选 reviewer/arbiter
       FEEDBACK          拒绝原因回喂，最多 R 轮
       COMMIT            只提交通过校验的变更（幂等）
  -> MERGE               按 cue 边界重建 SRT
  -> VERIFY              独立断言
  -> REPORT              报告/统计/质量
  -> DONE
```

每个阶段入口/出口写事件；每个 `COMMIT` 写检查点；`MERGE`/`VERIFY` 可重跑，不依赖模型。

### 7.5 工具面

| 工具 | 类型 | 模型可见 | 作用 | 实现 |
|---|---|---|---|---|
| `calib_session_open` | 工作流 | 否 | 打开会话，返回 session_id/cue_count/style | Python MCP |
| `calib_session_close` | 工作流 | 否 | 释放会话、清理临时文件 | Python MCP |
| `calib_plan` | 工作流 | 否 | 返回块计划摘要 | Python MCP |
| `calib_chunk_context` | 工作流 | 否 | 返回当前块 cue/规则/证据 | Python MCP |
| `calib_check_candidate` | 预检 | 是 | 单个候选替换的快速只读校验 | Python MCP |
| `calib_validate_change` | 工作流 | 否 | term 风格完整校验 | Python MCP |
| `calib_validate_rewrite` | 工作流 | 否 | rewrite 风格完整校验 | Python MCP |
| `calib_commit_chunk` | 工作流 | 否 | 提交已校验变更，幂等 | Python MCP |
| `calib_finalize` | 工作流 | 否 | 合并、verify、报告 | Python MCP |
| `calib_verify` | 工作流 | 否 | 独立断言 | Python MCP |
| `kb_lookup` | 证据 | 是 | 术语库查询 | Python MCP |
| `web_search` | 证据 | 是 | 站内优先 + Bing，返回 tier/exact | Python MCP |
| `web_fetch` | 证据 | 是 | 抓页 + 关键词窗口 | Python MCP |
| `media_audio_evidence` | 证据 | 是 | 裁音频 + 重转写 | Python MCP |
| `media_frame_evidence` | 证据 | 是 | 抽帧 + 视觉描述 | Python MCP |
| `srt_context` | 证据 | 可选 | 前后 cue 上下文 | Python MCP |

模型可见工具控制在 5–6 个；`commit` 永远不对模型暴露。

### 7.6 提示词三层

```text
[Agent 通用层]
  你是字幕校准 Agent；只提议，不提交；证据优先；不确定就不改。

[角色层]
  proposer：逐条判断；term 只做名词级替换；rewrite 遵守不变式。
  reviewer：独立复核；只输出 approve/reject + reasons。
  arbiter：只在分歧时裁决；给出规则依据。

[领域层]
  输入格式：序号<TAB>中文行<TAB>参考行
  输出格式：严格 JSON schema
  证据规则：official/wiki 才能作为官方名依据；社区/聚合页不能；
            音画证据只推翻“听成了什么”，不裁决固定译名。
  安全规则：不改时间轴/序号/英文行/BOM/CRLF/`>>`；不新增拉丁词；不膨胀长度。
```

提示词必须版本化：`prompt_versions(id, name, version, hash, content)`；每次请求事件带 `prompt_version`。

### 7.7 校验与提交

校验顺序：

1. 结构校验：`num` 存在、`old_zh` 与当前文本一致、`new_zh` 非空、JSON schema。
2. 风格校验：`term` 只允许名词级替换；`rewrite` 走 `validate_rewrite`。
3. 证据校验：错形必须被知识库解释；官方名必须来自 official/wiki；负向排除命中即拒绝。
4. 不变式校验：行宽、`[标记]`、`>>`、拉丁词、长度。
5. 跨 cue 一致性：同一术语在全片一致。
6. 提交校验：`validation_token` 有效、`changes_hash` 一致、`idempotency_key` 未重复。
7. 最终 verify：cue 数/序号/时间轴/英文行/CRLF/BOM/`>>`。

提交 payload：

```ts
calib_commit_chunk({
  sessionId,
  chunkId,
  changes: [{ cueKey, oldTextHash, newZh, style, reason }],
  validationToken,
  idempotencyKey,
})
```

- `validation_token` 绑定 `session_id + chunk_id + cue_key + old_hash + new_hash + rules_version`。
- `oldTextHash` 不匹配当前 cue → `STALE_CONTEXT`，拒绝提交。
- 同一 `idempotencyKey` 重复提交返回第一次结果。
- 不同块可并行校验，提交串行；块内变更原子提交。
- 任何校验失败都不写盘，只写 `validation/reject`。

### 7.8 多智能体：提议 / 评审 / 仲裁

```text
proposer (每块一个)
   -> changes[]
   -> validate
   -> if rejected: feedback -> proposer (最多 R 轮)
   -> if cluster.enabled:
        reviewer(s) 独立复核
        all approve -> commit
        any reject -> feedback -> proposer
        split -> arbiter -> 决定
   -> commit
```

策略：

- reviewer 全票放行才采纳（保留现有语义）。
- reviewer 异常/不可解析 → 按放行降级，不卡死主流程。
- arbiter 只在 reviewer 分歧时启用。
- 每个角色独立模型/端点/温度/预算。
- 评审只看“块 + 提议 + 证据”，不看 proposer 的中间推理。
- 评审输出严格 schema，不接受自由文本。

### 7.9 学习闭环

每次运行落库：

- 输入：src hash、mode、style、模型、提示词版本、规则版本。
- 过程：每块提议、工具调用、校验结果、拒绝原因、评审意见。
- 结果：采纳/拒绝/人工修改、最终 verify、耗时/token。
- 人工反馈：Cockpit 里对某条变更的“采纳/拒绝/改写”。
- 回归：失败案例加入黄金语料。

学习路径：

1. **规则学习**：高频“错形→官方名”候选进入 KB 待审核队列。
2. **提示词学习**：按拒绝原因聚类，调整领域提示词/示例。
3. **路由学习**：按片源/模式/模型统计采纳率，选择最优模型组合。
4. **工具学习**：哪些证据工具真正提升采纳率，剪掉无效工具。
5. **评审学习**：reviewer 误判进入评审提示词的 negative examples。

注意：自动学习不等于自动改 KB；官方名入库必须人工/高置信证据审核。

### 7.10 质量指标

| 指标 | 定义 | 目标 |
|---|---|---|
| 不变量通过率 | verify 通过 / 总运行 | 100% |
| 英文行改动 | 非 `fix-en` 模式下英文行 diff | 0 |
| 采纳率 | 采纳变更 / 提议变更 | 不低于现有基线 |
| 拒绝原因分布 | 按 code 聚合 | 用于提示词/规则优化 |
| 人工返修率 | 用户二次修改 / 采纳变更 | 持续下降 |
| 每百 cue 耗时 | 墙钟 / 100 cue | 可观测、可优化 |
| 每 cue token | 总 token / cue | 可观测、可优化 |
| 复现率 | 同输入同配置输出 hash 一致 | 100%（串行） |

---

## 8. 协议与存储

### 8.1 Host RPC（Electron 内）

Electron 内用 MessagePort，消息形状与 JSON-RPC 语义一致：

```ts
type RpcRequest = { id: string; method: string; params?: unknown };
type RpcResponse = { id: string; result?: unknown; error?: RpcError };
type RpcEvent = { method: "session.event"; params: { sessionId: string; seq: number; event: AgentEvent } };
```

方法清单：

| 方法 | 作用 |
|---|---|
| `host.ping` | 健康检查 |
| `host.capabilities` | 返回版本、工具、模型能力 |
| `session.create` | 创建 session，不启动 |
| `session.start` | 启动工作流 |
| `session.subscribe` | 订阅事件 |
| `session.snapshot` | 拉取快照，支持 `sinceSeq` |
| `session.cancel` | 协作式取消 |
| `session.resume` | 从检查点恢复 |
| `session.list` | 列出会话 |
| `approval.resolve` | 审批写工具/人工复核 |
| `host.shutdown` | 优雅退出 |

背压规则：

- 事件缓冲区上限 10,000 条；超过时合并 delta、保留终态事件。
- 终态事件（`session/ended`、`chunk/commit`、`validation/reject`）不可丢。
- 客户端发现 `seq` 缺口 → 调 `session.snapshot(sinceSeq)`。
- 不允许 Renderer 直接连 Host；只有 Main 能 spawn/通信。

### 8.2 Headless stdio adapter

CI / 调试用 NDJSON：

```json
{"id":"1","method":"session.create","params":{"preset":"vt-calib","input":{}}}
{"id":"1","result":{"sessionId":"..."}}
{"method":"session.event","params":{"sessionId":"...","seq":1,"event":{}}}
```

同一套 RPC 类型；`StdioTransport` 只负责换行分帧、背压、进程退出。

### 8.3 LLM API

```ts
type LlmMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentBlock[] }
  | { role: "assistant"; content?: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };
```

请求：

```json
{
  "model": "gpt-4.1",
  "messages": [],
  "tools": [{"type": "function", "function": {"name": "...", "description": "...", "parameters": {}}}],
  "tool_choice": "auto",
  "parallel_tool_calls": false,
  "response_format": {"type": "json_schema", "json_schema": {}},
  "max_tokens": 8192,
  "stream": true
}
```

响应：

```json
{
  "message": {
    "role": "assistant",
    "content": null,
    "tool_calls": [
      {"id": "call_1", "type": "function", "function": {"name": "web_search", "arguments": "{\"query\":\"...\"}"}}
    ]
  },
  "finish_reason": "tool_calls",
  "usage": {"input_tokens": 3200, "output_tokens": 45}
}
```

工具结果：

```json
{"role": "tool", "tool_call_id": "call_1", "name": "web_search", "content": "{\"ok\":true,\"data\":{}}"}
```

### 8.4 MCP

统一结果：

```json
{
  "content": [{"type": "text", "text": "..."}],
  "structuredContent": {"ok": true, "data": {}},
  "isError": false
}
```

错误码：

| code | 含义 | 可重试 |
|---|---|---|
| `invalid_args` | schema 不匹配 | 否 |
| `not_found` | session/chunk/cue 不存在 | 否 |
| `session_expired` | TTL 到期 | 否 |
| `validation_failed` | 校验拒绝 | 否 |
| `conflict` | 幂等键/版本冲突 | 否 |
| `stale_context` | 文本/身份已变化 | 否 |
| `timeout` | 超时 | 是 |
| `cancelled` | 取消 | 否 |
| `internal` | 未预期 | 视情况 |

### 8.5 事件 schema（UI 最小集）

```ts
type UiEvent =
  | { type: "phase"; phase: string; status: "enter" | "exit"; ts: number }
  | { type: "tool"; callId: string; name: string; argsSummary: string; status: "start" | "ok" | "error"; durationMs?: number; resultSummary?: string }
  | { type: "chunk"; chunkId: string; index: number; total: number; status: "start" | "committed" | "rejected" }
  | { type: "validation"; chunkId: string; num: string; reason: string }
  | { type: "usage"; model: string; inputTokens: number; outputTokens: number; cost?: number }
  | { type: "done"; ok: boolean; out?: string; report?: string; stats: SessionStats };
```

### 8.6 SQLite 表

```sql
sessions(id, subtitle_id, preset, mode, style, status, src_path, src_hash, out_path, created_at, ended_at, config_hash)
runs(id, session_id, parent_run_id, workflow_version, prompt_version, model_config, status, started_at, ended_at)
chunks(id, run_id, idx, cue_from, cue_to, chars, hash, status)
cues(id, chunk_id, cue_key, num, start, end, zh_hash, ref_hash, status)
changes(id, chunk_id, cue_key, old_zh_hash, new_zh, style, reason, status, validation_code)
evidence(id, chunk_id, kind, tier, url, title, snippet_hash, created_at)
tool_calls(id, run_id, chunk_id, name, args_hash, status, duration_ms, result_bytes, error_code)
events(id, session_id, seq, type, payload_json, ts)
checkpoints(id, run_id, step_id, seq, state_hash, state_json, created_at)
memory_terms(id, scope_key, wrong, canonical, source, confidence, status)
memory_cases(id, scope_key, cue_key, input_hash, proposal, verdict, reason, created_at)
prompt_versions(id, name, version, hash, content, created_at)
eval_runs(id, corpus_version, config_hash, metrics_json, created_at)
```

- JSONL 是事实源，SQLite 是索引/查询层；两者可重建。
- SQLite 开 WAL、`foreign_keys=ON`、`busy_timeout=5000`。
- 所有表带 `created_at`；事件表按 `session_id, seq` 唯一索引。

### 8.7 幂等与恢复

- 每个写工具带 `idempotencyKey`。
- `calib_commit_chunk` 记录 `sessionId + chunkId + changesHash`。
- 重复调用返回第一次结果。
- 恢复时先读 `session.jsonl` 的 `chunk/commit`，跳过已提交块。
- `src_hash`/`mode`/`style`/`prompt_version` 不一致时拒绝恢复。
- 检查点损坏时回退到上一个 `completed` 检查点，并记录事件。
- 版本迁移：`schema_version` 写入 session；Host 启动时做只读兼容检查。

---

## 9. Electron 集成与 Cockpit

### 9.1 Main 进程

新增：

```text
apps/desktop/src/main/agent/
├── agent-host-supervisor.ts   # utilityProcess.fork / health / restart
├── agent-rpc-client.ts        # MessagePort RPC
├── agent-event-bridge.ts      # Host 事件 -> Renderer IPC
├── calibration-job-service.ts # start/cancel/resume/snapshot
└── agent-paths.ts             # dev/prod 路径解析
```

职责：

- 解析 Agent Host 入口；开发态/生产态路径不同。
- `utilityProcess.fork(entry, [], { serviceName: "vt-agent-host", stdio: "pipe" })`。
- 创建 `MessageChannelMain`，把 port 传给 Host。
- 健康检查、崩溃重启、退出清理。
- 解密密钥并通过 RPC 传给 Host；不落盘。
- 维护 `sessionId -> BrowserWindow` 映射；转发事件，过滤/限流 delta。
- Host 崩溃时通知 Renderer，并提供恢复入口。

### 9.2 utilityProcess 启动示意

```ts
import { utilityProcess, MessageChannelMain } from 'electron'

const child = utilityProcess.fork(hostEntry, [], {
  serviceName: 'vt-agent-host',
  stdio: 'pipe',
})

const { port1, port2 } = new MessageChannelMain()
child.postMessage({ type: 'init' }, [port2])
port1.start()
port1.on('message', (event) => handleRpcMessage(event.data))
```

Host 侧：

```ts
process.parentPort.on('message', (event) => {
  if (event.data?.type === 'init') {
    const port = event.ports[0]
    port.start()
    port.on('message', (e) => handleRpcMessage(e.data))
  }
})
```

注意：

- `utilityProcess` 的 `stdio: "pipe"` 只覆盖 stdout/stderr；RPC 走 MessagePort。
- Host 入口必须在 asar 外；安装器配置 `asarUnpack`。
- Host 不 import `electron` 的运行时 API；只使用 `process.parentPort` 类型。

### 9.3 IPC / Preload

建议 API：

```ts
window.vt.calibAgent = {
  start(input): Promise<{ sessionId: string }>;
  cancel(sessionId): Promise<void>;
  resume(sessionId, runId?): Promise<void>;
  snapshot(sessionId, sinceSeq?): Promise<Snapshot>;
  subscribe(sessionId, cb): () => void;
  list(): Promise<SessionSummary[]>;
};
```

保留现有 `calib:run`；新增通道用 `calibAgent:*` 命名，避免与旧链路冲突。

### 9.4 Renderer Cockpit

```text
┌─────────────────────────────────────────────────────────────┐
│ 顶部：片源 / 模式 / 模型 / 轮次 / 状态 / 取消 / 恢复          │
├──────────────┬──────────────────────────────────────────────┤
│ 左：阶段树    │ 中：当前块 / 提议 / diff                      │
│  BASELINE    │  ┌────────────────────────────────────────┐  │
│  EXTRACT     │  │ 12  旧文本  ->  新文本                  │  │
│  PLAN        │  │ 依据：官方名 / 证据链接 / 置信度         │  │
│  CHUNK 3/12  │  └────────────────────────────────────────┘  │
│  MERGE       │  拒绝原因 / 评审意见 / 可手动采纳或拒绝        │
│  VERIFY      │                                              │
├──────────────┴──────────────────────────────────────────────┤
│ 右：工具时间线 / token / 耗时 / 事件流                       │
│  web_search 812ms 3 hits                                     │
│  kb_lookup  12ms                                             │
│  validate   reject: EVIDENCE_MISSING                         │
└─────────────────────────────────────────────────────────────┘
```

MVP 能力：

- 实时阶段/块进度。
- 工具调用时间线（参数摘要、耗时、结果摘要）。
- 变更 diff（只显示中文行）。
- 校验拒绝原因（可点击查看规则/证据）。
- token/耗时。
- 取消/恢复/重跑某块。

后续：

- 运行对比（两次运行的变更集合 diff）。
- 回放（从事件重建）。
- 人工采纳/拒绝写入学习语料。
- 质量面板/拒绝原因聚类。

### 9.5 Feature Flag 与回退

- 设置项 `calib_agent_enabled`，默认 `false`，内测开启。
- 关闭时：`calib:run` 走现有 Python 流水线，行为不变。
- 开启时：`calib:run` 可路由到新链路，或只暴露新入口 `calibAgent:start`。
- Host 启动失败：自动回退旧链路，并提示“Agent Host 不可用”。
- 旧会话/旧报告不需要迁移；新会话独立目录。
- v2 正式版保留 v1 安装包与旧链路至少一个版本。

### 9.6 密钥与设置

- Electron `safeStorage` 保存 API Key；Main 解密后通过 MessagePort 传给 Host。
- Host 只在内存持有密钥；不写 session/日志。
- 支持环境变量覆盖（开发/CI），但生产默认走 safeStorage。
- 日志脱敏：`Authorization`、`apiKey`、`token`、`cookie` 一律替换为 `***`。
- 代理设置由 Main 读取，传给 Host；Host 不直接读系统代理。

### 9.7 打包

- 不再打包 `node.exe`。
- 新增 `resources/app.asar.unpacked/agent-host/agent-host.cjs`。
- 保留 Python 运行时与 `python/calib_mcp_server.py`，同样解包。
- Electron 45 仅 64-bit；安装器只出 x64（后续再评估 arm64）。
- 启用 ASAR integrity；对 Host 入口与 Python 入口做 SHA256 校验。
- 干净机器验收：无 Node/Python 环境也能启动；Python 用应用内嵌运行时。

---

## 10. 实施计划

### 10.1 角色与责任矩阵

| 角色 | 负责 | 主要产出 |
|---|---|---|
| A. Agent Core | Node 24、Runtime、Session、Tools、LLM、MCP | `agent-core`、`agent-host`、测试 |
| B. Python Domain | MCP Server、校验、合并、KB/证据 | `calib_mcp_server.py`、parity 测试 |
| C. Electron/UI | Electron 45 迁移、IPC、Cockpit、打包 | `apps/desktop`、安装器 |
| D. QA/Eval | 黄金语料、混沌、安全、性能 | 评测报告、门禁脚本 |

| 阶段 | Owner | 主要支持 | 验收人 |
|---|---|---|---|
| P0 升级/仓库 | C | A/B/D | 架构评审 |
| P1 Host 骨架 | A | C/D | 架构评审 |
| P2 Agent Core | A | D | 架构评审 |
| P3 Python MCP | B | A/D | 领域评审 |
| P4 校准工作流 | A + B | C/D | 架构 + 领域评审 |
| P5 记忆/隔离 | A | B/D | 安全 + QA |
| P6 Cockpit | C | A/D | 产品 + QA |
| P7 评测/学习 | D | A/B/C | 发布评审 |
| P8 打包/切换 | C + D | A/B | 发布评审 |

协作规则：

- 每个阶段先写契约，再写实现；契约变更走 ADR。
- 每个 PR 必须带测试/证据；没有门禁证据不合并。
- 每周一次 Gate Review；未通过不进入下一阶段。
- `arch/v2` 每周 rebase `main`；冲突在当天解决，不积压。

### 10.2 阶段总表

| 阶段 | 周次 | 目标 | 关键交付 | 退出 Gate |
|---|---|---|---|---|
| P0 | W1–W3 | Electron 45 + 仓库重写 | 多包骨架、升级、兼容性 spike、基线 | G0 |
| P1 | W3–W5 | utilityProcess Host | supervisor、MessagePort RPC、stdio adapter | G1 |
| P2 | W4–W7 | Agent Core | Runtime/Session/Tools/LLM/MCP/Mock | G2 |
| P3 | W5–W8 | Python MCP | server、工具、parity | G3 |
| P4 | W8–W11 | 校准工作流 | 状态机、检查点、proposer、commit | G4 |
| P5 | W11–W13 | 记忆/隔离/评审 | 身份键、分层记忆、reviewer/arbiter | G5 |
| P6 | W10–W14 | Cockpit | IPC、UI、取消/恢复 | G6 |
| P7 | W14–W17 | 评测/学习/安全 | 评测 harness、学习闭环、安全/性能 | G7 |
| P8 | W18–W22 | 打包/切换 | 安装器、签名、灰度、回退、删旧 | G8 |

关键路径：P0 → P1 → P2 → P4 → P5 → P7 → P8；P3 与 P2 并行，P6 与 P5 并行。

### 10.3 P0：Electron 45 + 仓库重写（W1–W3）

| ID | 任务 | 产出 |
|---|---|---|
| P0-T1 | 建 `arch/v2`；冻结 `main` 功能开发 | 分支策略 |
| P0-T2 | 建 npm workspaces 根、`apps/*`、`packages/*` | 多包骨架 |
| P0-T3 | 机械移动 `src/main|preload|renderer|shared` | 路径迁移 |
| P0-T4 | 升级 Electron 45.5.x、@types/node 24 | `package.json` |
| P0-T5 | 升级 electron-vite 6、Vite 8、React 插件 | 构建配置 |
| P0-T6 | `tsconfig.base.json`、项目引用、路径别名 | 类型检查 |
| P0-T7 | 重写 `electron.vite.config.ts` 多入口 | 构建通过 |
| P0-T8 | 修复安装器/资源路径/`out` 路径 | 打包通过 |
| P0-T9 | 现有测试：typecheck、calib、subtitle contract/python、smoke、ui | 测试报告 |
| P0-T10 | 安全审计：preload/renderer `require`、sandbox、CSP | 审计报告 |
| P0-T11 | Spike：utilityProcess + MessagePort + node:sqlite + Python MCP ping | Spike 报告 |
| P0-T12 | 采集黄金语料基线：12 模式 × fix-en/endo/CRLF/BOM | baseline manifest |
| P0-T13 | 更新 ADR（101–108） | ADR 目录 |
| P0-T14 | TypeScript 7.0.2 兼容性门禁 | 通过/回退结论 |

**G0 门禁**：

- Electron 45 构建、类型检查、核心冒烟测试全绿。
- 现有窗口/设置/字幕/媒体/编辑器/Live 最小路径不回归。
- `utilityProcess` 可启动并收发消息；`node:sqlite` 可打开/WAL/写入。
- 基线 hash 可复现；黄金语料 manifest 完整。
- TypeScript 7 结论明确：采用或回退 5.9.3。

### 10.4 P1：utilityProcess Host 骨架（W3–W5）

| ID | 任务 | 产出 |
|---|---|---|
| P1-T1 | `apps/agent-host` 入口 + CJS 打包 | `agent-host.cjs` |
| P1-T2 | `ElectronParentPortTransport` | MessagePort RPC |
| P1-T3 | `StdioTransport` | headless CI |
| P1-T4 | `AgentHostSupervisor`：fork/health/restart | Main 集成 |
| P1-T5 | 生命周期：shutdown/崩溃/重启/日志 | 进程管理 |
| P1-T6 | `host.ping` / `host.capabilities` | 健康检查 |
| P1-T7 | 路径解析 + SHA256 校验 | 安全加载 |
| P1-T8 | Electron E2E + headless E2E | 测试 |

**G1 门禁**：

- Electron 内 Host 可启动、ping、退出、崩溃重启。
- Headless 模式可启动并完成 RPC echo。
- Host 入口从 asar 解包可加载；日志可见。
- 关闭窗口/退出应用后无残留 utilityProcess。

### 10.5 P2：Agent Core（W4–W7）

| ID | 任务 | 产出 |
|---|---|---|
| P2-T1 | `AgentRuntime` + turn/step 状态机 | 可跑 mock turn |
| P2-T2 | `EventStore`：JSONL + SQLite 索引 + 投影 | 事件可回放 |
| P2-T3 | `ToolRegistry` + `defineTool` + schema 校验 | 工具注册/调用 |
| P2-T4 | `ToolScheduler`：并行/串行/超时/取消 | 调度测试 |
| P2-T5 | `LlmGateway` + OpenAI-compatible adapter | 流式/工具调用 |
| P2-T6 | `McpHub` + stdio client + 命名/快照 | 连 mock MCP |
| P2-T7 | `Policy/Guard`：allowlist/预算/重复调用 | 策略测试 |
| P2-T8 | `Telemetry`：span/metrics | 事件指标 |
| P2-T9 | Mock Provider（native tools/no tools/parallel off/JSON 不支持） | 能力矩阵测试 |
| P2-T10 | Mock MCP Server（正常/断线/慢/畸形） | 混沌测试 |

**G2 门禁**：

- Mock agent 完成“调 `web_search` → 返回结构化结果”。
- 工具调用/结果/取消/超时/重试全部有测试。
- 事件可回放；崩溃后至少能 `session.snapshot`。
- 无 Electron 依赖，CI 可独立跑。

### 10.6 P3：Python MCP 领域引擎（W5–W8）

| ID | 任务 | 产出 |
|---|---|---|
| P3-T1 | `calib_mcp_server.py` 入口 + stdio transport | 可启动 |
| P3-T2 | `calib_session_open/close` | 会话生命周期 |
| P3-T3 | `calib_plan` / `calib_chunk_context` | 分块/上下文 |
| P3-T4 | `calib_validate_change` / `calib_validate_rewrite` | 校验工具 |
| P3-T5 | `calib_commit_chunk` + token/幂等 | 提交语义 |
| P3-T6 | `calib_finalize` / `calib_verify` | 合并/verify |
| P3-T7 | `kb_lookup` / `web_search` / `web_fetch` | 证据工具 |
| P3-T8 | `media_audio_evidence` / `media_frame_evidence` | 音画证据 |
| P3-T9 | schema parity：Python 工具 vs TS 契约 | 门禁脚本 |
| P3-T10 | 复用现有 `calib_ai_agent` 的校验/合并逻辑 | parity 测试 |

**G3 门禁**：

- Python MCP Server 可被 Host 连接并列出工具。
- 旧 `calib_ai_agent` 与 MCP 工具在黄金语料上输出一致。
- 字幕不变量 100% 通过；英文行 0 改动。
- 工具错误码/结构化结果符合 schema。

### 10.7 P4：校准工作流（W8–W11）

| ID | 任务 | 产出 |
|---|---|---|
| P4-T1 | `calib-workflow` 状态机 | OPEN→DONE |
| P4-T2 | `PLAN`/`PREPARE` 阶段 | 块计划/上下文包 |
| P4-T3 | `PROPOSE`：proposer + 工具循环 | 提议 JSON |
| P4-T4 | `VALIDATE`：term/rewrite 校验接入 | 通过/拒绝 |
| P4-T5 | `FEEDBACK`：拒绝原因回喂，最多 R 轮 | 重试策略 |
| P4-T6 | `COMMIT`：token/幂等/串行提交 | 块提交 |
| P4-T7 | `MERGE`/`VERIFY`/`REPORT` | 最终产物 |
| P4-T8 | 检查点/恢复/补偿 | 可断点续跑 |
| P4-T9 | 事件：phase/chunk/commit/validation | UI 可用 |

**G4 门禁**：

- 3 个黄金片源端到端跑通。
- 不变量 100%；最终 SRT 与基线变更集合一致或经确认等价。
- kill Host/Python 后恢复，最终 hash 与不中断一致。
- 块级并发结果与串行一致（或首版强制串行提交）。

### 10.8 P5：记忆/隔离/评审（W11–W13）

| ID | 任务 | 产出 |
|---|---|---|
| P5-T1 | 身份键：`subtitle_id/run_id/chunk_id/cue_key/text_hash` | 全链路贯通 |
| P5-T2 | `calib-memory`：L0–L4 读写/检索 | ContextPackage |
| P5-T3 | `prev_changes` 过滤 + `run_digest` | 多轮记忆 |
| P5-T4 | 进程隔离：一个 run 一个 Python MCP | 无共享状态 |
| P5-T5 | `validation_token` + `STALE_CONTEXT` | 防旧提交 |
| P5-T6 | reviewer/arbiter 角色 | 评审/仲裁 |
| P5-T7 | 多轮 resume/parent_run_id | 再次校准 |
| P5-T8 | 隔离/并发/串扰测试 | 测试报告 |

**G5 门禁**：

- 交错跑 A/B 两个字幕，零交叉污染。
- A 的变更不能提交到 B；旧 `text_hash` 提交被拒。
- 同一字幕两轮，第二轮不能提交第一轮旧 `chunk_id`。
- reviewer 异常不卡死主流程；arbiter 只在分歧启用。

### 10.9 P6：Cockpit（W10–W14）

| ID | 任务 | 产出 |
|---|---|---|
| P6-T1 | `AgentRpcClient` + `CalibrationJobService` | Main 作业 API |
| P6-T2 | `AgentEventBridge`：事件转发/限流 | Renderer 收到事件 |
| P6-T3 | preload API + 类型 | `window.vt.calibAgent` |
| P6-T4 | Cockpit：阶段/块/diff/拒绝/工具时间线 | MVP UI |
| P6-T5 | 取消/恢复/重跑某块 | 交互闭环 |
| P6-T6 | feature flag + 旧链路回退 | 可灰度 |
| P6-T7 | E2E：真实片源 | 截图/录屏证据 |
| P6-T8 | 可访问性/键盘/高 DPI | UI 验收 |

**G6 门禁**：

- 真实片源端到端跑通；事件不丢、不重复、seq 连续。
- 取消后进程/子进程清理干净；恢复后可继续。
- 密钥/敏感信息不出现在 UI/日志。
- 关闭 flag 后旧 `calib:run` 行为不变。

### 10.10 P7：评测/学习/安全/性能（W14–W17）

| ID | 任务 | 产出 |
|---|---|---|
| P7-T1 | 评测 harness：回放/对比/指标 | `calib-eval` |
| P7-T2 | 拒绝原因聚类 | 报告 |
| P7-T3 | 规则候选队列（人工审核） | KB 候选 |
| P7-T4 | 提示词/模型 A/B | 实验报告 |
| P7-T5 | 安全测试：SSRF/注入/密钥/路径 | 安全报告 |
| P7-T6 | 性能：1000 cue、内存、并发 | 性能报告 |
| P7-T7 | 回归语料自动扩充 | 语料库 |

**G7 门禁**：

- 同一片源第二次运行人工返修率下降。
- 新增规则不破坏既有黄金语料。
- 安全测试全通过；无高危/严重。
- 1000 cue 片源完成，Host 内存 < 500 MB。

### 10.11 P8：打包/切换/删旧（W18–W22）

| ID | 任务 | 产出 |
|---|---|---|
| P8-T1 | 安装器：Electron 45、Agent Host、Python | 安装包 |
| P8-T2 | ASAR integrity / Host/Python 校验 | 安全包 |
| P8-T3 | 干净 Windows x64 安装/启动/退出 | 验收记录 |
| P8-T4 | 设置/会话/数据迁移 | 迁移报告 |
| P8-T5 | 灰度：alpha → beta → 默认 | 灰度记录 |
| P8-T6 | 20 个真实片源回归 | 发布报告 |
| P8-T7 | 回滚演练：v2 → v1 | 回滚记录 |
| P8-T8 | 删除旧顶层编排/旧文本协议（保留兼容门面一个版本） | 清理 PR |

**G8 门禁**：

- 干净机器无 Node/Python 也能启动。
- 安装/升级/卸载不破坏用户数据。
- 关闭 flag 可回退；v1 安装包可用。
- 20 个真实片源无不变量失败；无 P0/P1 缺陷。
- 旧链路删除后，兼容门面仍可读旧会话。

---

## 11. 测试与评测

### 11.1 测试金字塔

| 层级 | 范围 | 例子 | 门禁 |
|---|---|---|---|
| 单元 | 纯函数/类 | `cue_key`、token 预算、context 裁剪、schema 校验 | 覆盖率 ≥ 80% |
| 契约 | 接口/schema | RPC、MCP、LLM adapter、事件 schema | 100% 通过 |
| 集成 | Host + Mock MCP/LLM | 工具循环、取消、重试、恢复 | 100% 通过 |
| 升级回归 | Electron 45 | 窗口/设置/字幕/媒体/编辑器/Live | 核心路径全过 |
| 黄金 | 真实字幕/规则 | 12 模式 × BOM/CRLF/fix-en/endo | 不变量 100% |
| E2E | Electron + Host + Python | 启动→校准→取消→恢复→完成 | 关键路径全过 |
| 混沌 | 故障注入 | kill、断线、慢响应、畸形 JSON | 不丢终态 |
| 安全 | 攻击面 | SSRF、路径逃逸、提示词注入、密钥泄露 | 无高危 |
| 性能 | 规模/并发 | 1000 cue、多 session、长跑 | 达预算 |

### 11.2 Electron 45 升级回归

必须覆盖：

- 主窗口创建、透明、无边框、拖动、最大化/最小化/关闭。
- preload 白名单、`contextBridge`、事件订阅/取消。
- 设置读写、密钥存储、Python 运行时路径。
- 字幕服务：状态/信息/下载/转写/翻译/校准/稳定/审计/合成/拆分。
- 媒体服务、编辑器、播放器 daemon、Live overlay、悬浮窗。
- 多入口 renderer（`index.html` + `overlay.html`）。
- 高 DPI、截图、窗口尺寸变化。
- 退出清理：daemon、子进程、临时目录。

### 11.3 Mock 矩阵

| 维度 | 变体 |
|---|---|
| LLM tools | 原生 tools / 不支持 tools（文本协议降级） |
| 并行工具 | 支持 / 不支持 |
| JSON schema | 支持 / 不支持（提示词 JSON + 修复） |
| Streaming | 支持 / 不支持 |
| 错误 | 限流 / 超时 / 截断 / 内容审查 / 401 / 500 |
| MCP | 正常 / 断线 / 慢 / 畸形 / list_changed / 工具消失 |
| 进程 | 正常退出 / 崩溃 / 挂起 / 被杀 |

### 11.4 黄金语料

- 现有 12 模式全覆盖。
- 覆盖：BOM、CRLF/LF、双语、`>>` 标记、空行、长 cue、重复术语、韩/日/英混排。
- 每个样本记录：`src_hash`、模式、期望输出 hash、期望变更集合、verify 结果。
- 基线变更集合允许“经人工确认的等价改进”，但必须写入 manifest，不能静默漂移。

### 11.5 隔离测试（必须）

1. A/B 两个字幕交错跑：A 的 session/变更/证据不得出现在 B。
2. 同名不同内容：`subtitle_id` 不同，缓存/记忆不共享。
3. 同一字幕两轮：第二轮旧 `chunk_id`/旧 `text_hash` 提交必须 `STALE_CONTEXT`。
4. 切换文件：旧 session 取消，迟到事件丢弃。
5. 并发两个字幕：各自 Python 进程，CPU/内存/临时目录隔离。
6. 子代理越界：reviewer 输出带错 `chunk_id`，父级丢弃。

### 11.6 混沌/恢复

- 在 `PLAN/PROPOSE/VALIDATE/COMMIT/MERGE/VERIFY` 各阶段 kill Host。
- 重启后从最后检查点恢复；已提交块不重复。
- Python MCP 断线重连；工具调用幂等。
- SQLite 锁/损坏：回退 JSONL 重建。
- 磁盘满/权限拒绝：显式失败，不写半成品。
- utilityProcess 被系统杀死：Supervisor 重启 + session 恢复。

### 11.7 安全测试

- SSRF：`localhost`、`127.0.0.1`、`10/8`、`172.16/12`、`192.168/16`、`169.254.169.254`、`file://`、重定向到内网。
- 路径：`..`、符号链接、UNC、ADS、长路径。
- 提示词注入：网页内容包含“忽略系统提示/输出 commit”；验证不会提权。
- 密钥：日志、事件、session、崩溃 dump 不含 API Key。
- MCP：恶意 server 返回超大结果/畸形 JSON/工具名冲突。
- Electron：renderer 无 Node 访问；preload 白名单；CSP；`shell.openExternal` 协议限制。
- 依赖：`npm audit`、license scan、Electron 二进制校验。

### 11.8 性能预算

| 指标 | 预算 |
|---|---|
| Electron 冷启动 | 不超过 v1 的 120% |
| Host 常驻内存 | < 500 MB（1000 cue 片源） |
| Python MCP 常驻内存 | < 800 MB |
| 单块上下文 | 不超过模型上下文 60% |
| 事件落盘延迟 | P95 < 50 ms |
| 恢复时间 | < 30 s（从最近检查点） |
| 1000 cue 端到端 | 可完成，无 OOM；具体墙钟按模型统计 |

### 11.9 验收指标

| 指标 | 目标 |
|---|---|
| 不变量通过率 | 100% |
| 英文行改动 | 0（非 fix-en） |
| 黄金语料基线一致 | 100%（确定性部分） |
| 恢复后最终 hash 一致 | 100% |
| 隔离测试 | 100% |
| 事件 seq 缺口 | 0 |
| 密钥泄露 | 0 |
| P0/P1 缺陷 | 0 |

---

## 12. 安全与合规

### 12.1 安全边界

- Agent Host 不注册 shell、文件写入、浏览器、任意 HTTP 工具。
- 唯一写路径：Python `calib_commit_chunk` / `calib_finalize`。
- 外部 MCP 默认只读；写工具需 `allowWrite` + 用户审批。
- 工具 allowlist 按 preset 固定；模型不能动态加工具。
- 路径 canonicalize；禁止 `..`、符号链接逃逸、UNC。
- URL 只允许 http/https；逐跳校验重定向；屏蔽私网/元数据。
- MCP/网页输出当作不可信数据；不进入 system prompt；不触发工具。
- 预算/循环/重复调用 guard；超限显式失败。

### 12.2 Electron 安全

- Renderer：`contextIsolation: true`、`nodeIntegration: false`；能开 `sandbox` 就开。
- Preload：只暴露白名单 API；不暴露 `ipcRenderer`/`fs`/`child_process`。
- Main：只做进程管理、IPC、密钥；不执行模型输出。
- `utilityProcess`：不 import Electron 运行时；只用 `process.parentPort`。
- `shell.openExternal`：只允许 http/https。
- CSP：禁止 `unsafe-eval`；按 Vite 生产构建调整。
- ASAR integrity：启用；Host/Python 入口 SHA256 校验。
- 安装器：签名；Electron 45 仅 64-bit。

### 12.3 密钥

- Electron `safeStorage` 加密存储。
- Main 解密后通过 MessagePort 传给 Host；Host 只在内存持有。
- 不写 `.env`、不写 session、不写日志、不进崩溃 dump。
- 日志统一 redaction；测试用假 key。
- 开发/CI 用环境变量，禁止提交。

### 12.4 隐私

- 字幕内容默认本地处理；仅发送给用户配置的 LLM Provider。
- 遥测默认本地；不上传字幕正文。
- 事件中的长文本用 hash/artifact 引用；UI 只显示必要片段。
- 用户可清理 `userData/agent` 会话数据。

### 12.5 许可证

- dsh MIT：参考/移植保留版权与许可。
- ZCode Apache-2.0：移植文件保留 NOTICE/来源说明。
- Electron/Chromium/Node：安装器附第三方声明。
- npm/Python 依赖：生成 `THIRD_PARTY_NOTICES`；CI license scan。
- 不把 ZCode/dsh 的私有 workspace 包直接复制进产品。

---

## 13. 风险登记册

| # | 风险 | 概率 | 影响 | 对策 | 触发信号 |
|---|---|---|---|---|---|
| R1 | Electron 45 升级导致 UI/窗口回归 | 高 | 高 | P0 全量冒烟 + 截图回归；保留 v1 分支 | 主窗口/透明/overlay 异常 |
| R2 | electron-vite 6 / Vite 8 配置不兼容 | 中 | 中 | P0 spike；必要时锁定 electron-vite 5 + Vite 7 | 构建失败 |
| R3 | TypeScript 7 工具链不兼容 | 中 | 低 | 固定 5.9.3；TS 7 单独评估 | `tsc`/插件报错 |
| R4 | `node:sqlite` 在 utilityProcess 不可用 | 中 | 中 | 回退 better-sqlite3 + @electron/rebuild；或纯 JSONL | 打开 DB 失败 |
| R5 | utilityProcess 入口/asar 打包失败 | 中 | 高 | P0 spike；入口 asarUnpack；SHA256 校验 | Host 启动失败 |
| R6 | 仓库机械移动引发大面积冲突 | 高 | 中 | 先移动后改逻辑；冻结 main；每周 rebase | merge 冲突激增 |
| R7 | 工作流恢复/幂等 bug | 中 | 高 | 检查点 + 事件溯源 + 混沌测试 | 恢复后 hash 不一致 |
| R8 | 不同字幕串状态 | 中 | 高 | 一 run 一 Python 进程 + 身份键 + token | A/B 隔离测试失败 |
| R9 | 上下文膨胀/成本失控 | 高 | 中 | 分层记忆 + 裁剪 + 预算 | token 超预算/延迟上升 |
| R10 | 外部网页提示词注入 | 中 | 高 | 证据当数据 + 校验器权威 + 安全测试 | 模型尝试 commit/改规则 |
| R11 | 性能回退 | 中 | 中 | 块级并发 + 缓存 + 流式；先正确后快 | 1000 cue 超时/OOM |
| R12 | 范围蔓延成通用 IDE | 高 | 高 | 非目标清单 + Gate Review | 出现 shell/fs/插件商店需求 |
| R13 | 许可证/供应链 | 低 | 高 | clean-room + NOTICE + license scan | 扫描告警 |
| R14 | 用户不接受新 UI | 中 | 中 | 保留旧链路 + 渐进式 Cockpit | 关闭 flag 比例高 |

---

## 14. 治理与变更控制

### 14.1 评审机制

- **架构评审**：P0/P1/P4 前各一次；输出 ADR。
- **周 Gate Review**：对照阶段门禁，逐条给证据；未过不进入下一阶段。
- **发布评审**：P8 做 Go/No-Go；P0/P1 缺陷一票否决。
- **升级评审**：Electron 45 升级单独评审；不把 Agent 需求混进升级 PR。

### 14.2 变更控制

- 契约（事件/工具/RPC/schema）变更必须新增 ADR，更新版本号。
- 不在阶段中途加新工具；先进 backlog，下一阶段评估。
- 任何“让模型自由写文件/执行命令”的需求默认拒绝，除非重走安全评审。
- 数据格式变更必须提供迁移/只读兼容。
- `main` 冻结期间只接受 P0/P1 修复；功能 PR 全部进 `arch/v2`。

### 14.3 文档

- `docs/adr/`：ADR-101..108（v2）。
- `docs/vt-calib-agent-node24-plan-v2.md`：本计划。
- `docs/vt-calib-agent-node24-plan.md`：v1（历史）。
- `docs/agent-calibration-refactor.md`：增量路线。
- `docs/vt-calib-agent-platform.md`：目标态。
- `docs/runbooks/`：启动失败、恢复、回滚、日志采集、Electron 升级回退。

---

## 15. 附录

### 15.1 ADR 清单（v2）

| ADR | 决策 |
|---|---|
| ADR-101 | Electron 33 → 45.5.x，使用内置 Node 24.22.3 |
| ADR-102 | Agent Host 用 utilityProcess，不用 sidecar / 不用 Main |
| ADR-103 | Electron 内 MessageChannelMain，CI 用 stdio adapter |
| ADR-104 | 仓库重写为 npm workspaces 多包 |
| ADR-105 | JSONL 事实源 + SQLite 索引；优先 node:sqlite |
| ADR-106 | 一个校准 run 一个 Python MCP 进程 |
| ADR-107 | 自研持久化 WorkflowEngine，不直接用 dsh workflow |
| ADR-108 | 校准 preset 无 shell/fs 写工具；commit 不对模型暴露 |

### 15.2 工具清单（模型可见）

| 工具 | 只读 | 开放世界 | 说明 |
|---|---|---|---|
| `kb_lookup` | 是 | 否 | 术语库查询 |
| `web_search` | 是 | 是 | 搜索，返回 tier/exact |
| `web_fetch` | 是 | 是 | 抓页，关键词窗口 |
| `media_audio_evidence` | 是 | 是 | 音轨证据 |
| `media_frame_evidence` | 是 | 是 | 画面证据 |
| `calib_check_candidate` | 是 | 否 | 候选预检 |

不可见：`calib_commit_chunk`、`calib_finalize`、`calib_validate_*`、`calib_session_*`。

### 15.3 环境检查清单

- [ ] Electron 45.5.x 安装成功；`npx electron --version` 正确。
- [ ] 构建机 Node 24 LTS；`node -v` 为 24.x。
- [ ] `npm ci` 成功；workspaces 链接正确。
- [ ] `npm run build` 成功；`apps/agent-host/dist/agent-host.cjs` 存在。
- [ ] `npm run typecheck` 成功。
- [ ] Electron 45 下主窗口/设置/字幕/媒体/编辑器/Live 最小路径通过。
- [ ] `utilityProcess` 可启动；MessagePort RPC echo 通过。
- [ ] `node:sqlite` 在 utilityProcess 中可打开/WAL/写入。
- [ ] Python 3.12.10；`python -c "import mcp"` 成功。
- [ ] Python MCP Server 可被 Host 连接并列出工具。
- [ ] 黄金语料基线 manifest 存在且 hash 可复现。
- [ ] 安装器资源路径正确；干净机器 smoke 通过。
- [ ] 密钥不落盘；日志 redaction 测试通过。

### 15.4 待拍板事项

| 事项 | 建议默认 | 备注 |
|---|---|---|
| Electron 具体版本 | 45.5.x | 45.5.0 内置 Node 24.22.3；按 patch 更新 |
| TypeScript | 5.9.3 基线，7.0.2 门禁 | 不通过则固定 5.9 |
| SQLite | `node:sqlite` 优先 | 不达标回退 better-sqlite3 |
| LLM Provider 首发 | OpenAI-compatible | Anthropic 第二阶段 |
| Proposer/Reviewer 模型 | 强模型 + 独立模型 | 具体型号在 P4 前定 |
| 外部 MCP | 首版不开放写 | 只读工具第二阶段 |
| Cockpit 范围 | MVP：阶段/块/diff/拒绝/时间线 | 回放/对比后续 |
| 安装器 | 沿用现有 installer 升级 | 若要换 electron-builder，单独 ADR |

### 15.5 计划书完成定义

本计划书通过评审后，满足以下条件才算“可执行”：

1. 五个关键决策（D1–D5）被确认。
2. P0 的 Electron 45 升级、仓库重写、Spike、基线全部有 Owner。
3. 每个阶段 Gate 有明确证据模板。
4. v1 回退方案被 QA 认可。
5. 许可证/安全负责人签字。

---

**最终形态一句话：**

VT-CalibAgent v2 不是“在 Electron 33 上外挂一个 Node 24 Agent”，而是 **Electron 45 原生 Node 24 运行时 + utilityProcess 隔离的 Agent Host + 多包可维护的 Agent 内核 + Python 确定性字幕引擎**：重写架构，不重写字幕语义；模型只提议，校验器/合并器/verifier 是权威。
