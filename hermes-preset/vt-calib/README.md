# vt-calib 预置包（VideoToolbox × Hermes-Agent）

Hermes-Agent 用作 VideoToolbox「字幕校准」提议器（`CalibProposer`）时的预置包：SOUL、技能、MCP 工具入口。

## 文件

| 文件 | 用途 |
| --- | --- |
| `plugin.json` / `mcp.json` | Portable Agent Plugin v1 清单；`mcp.json` 只使用 `${PLUGIN_ROOT}` 占位与 `./` 相对入口，可被 `hermes plugins validate` 校验 |
| `vt-calib-mcp.cmd` | MCP 启动器（相对路径定位仓库，环境变量可覆盖 python / 引擎 / 数据目录） |
| `SOUL.md` | Hermes 身份与口径（单块精校 + 校验裁断，只输出 JSON） |
| `skills/calib-subtitle/SKILL.md` | 单块作业 SOP（会话编排由宿主完成，不带 calib_session_* 编排指令） |
| `config.template.yaml` | 运行期 profile 的 `config.yaml` 模板；`<...>` 由 Host 在作业启动时按本机环境渲染（不落库、不进仓库） |

## 运行方式（由 `@vt/calib` 的 `HermesProposer` 驱动）

1. Host 把本目录复制到临时 profile 目录，渲染 `config.yaml`（模型 `custom` + `key_env: CUSTOM_API_KEY`，MCP 服务器 `vt_calib`，工具白名单 `tools.include`）。
2. 以 `HERMES_HOME=<profile>` 启动常驻 `hermes gateway run --listen 127.0.0.1:<port>`，密钥只经子进程环境变量传入（不进 argv、不进日志）。
3. 通过 `hermes gateway attach --json` 取 ticket，连 `/api/ws`（JSON-RPC）：`session.create`（`toolsets: [mcp-vt_calib]`, `skills: [calib-subtitle]`）→ `prompt.submit` → `session.events.since` / `prompt.receipt` → 解析最终 JSON 文本。
4. 作业结束销毁网关进程树与临时 profile。

## 启用 / 回退开关（不改业务代码）

- **后端开关**：`proposer.backend`（`'agent' | 'hermes'`，默认 `'agent'`）；环境变量 `VT_CALIB_PROPOSER_BACKEND=hermes` 优先于该字段。
- **Hermes 可执行文件**：`proposer.hermes.hermesExe` > `VT_CALIB_HERMES_EXE` > `VT_HERMES_EXE` > `PATH` 中的 `hermes`（venv：`<venv>\Scripts\hermes.exe`）。
- **预置包目录**：`proposer.hermes.presetDir` > `VT_CALIB_HERMES_PRESET` > 仓库 `<repo>/hermes-preset/vt-calib`（随 `python/calib_mcp_server.py` 相对定位）。
- **可选**：`proposer.hermes.{port, startupTimeoutMs, turnTimeoutMs, reasoningEffort, profileRoot}`；思考强度默认取 `customReasoningEffort` / `proposer.reasoningEffort` / `medium`。
- **密钥**：只走 Host 内存里的 `proposer.ai.roles.proposer.apiKey` → 网关子进程环境变量 `CUSTOM_API_KEY`（渲染到临时 `config.yaml` 的只有 `key_env`，没有明文）。
- 模型 `baseUrl` / `model` 复用设置页 `ai.baseUrl` / `ai.textModel`。

## 下线演练（对应计划 Phase 4）

- **演练 A（热回退）**：去掉 `VT_CALIB_PROPOSER_BACKEND`（或把 `backend` 设为 `agent`）重跑，默认 `AgentProposer` 原链路不受影响。
- **演练 B（移除预置包）**：直接删除 / 重命名 `hermes-preset/vt-calib` 后，Hermes 网关仍可用最小 `config.yaml` 做通用对话（不加载本目录的 SOUL / 技能 / MCP 白名单）。
- **演练 C（物理剥离）**：预置包缺失时 `agent` 模式构建、启动、校准仍正常；`backend='hermes'` 会快速给出中文错误「Hermes 预置包不存在」而不是静默降级。

## 实机验证脚本（人工验收，非门禁）

- `npx tsx tools/calib-workflow/hermes-subtitle-run.ts <源.srt> --hermes-exe <hermes.exe> --out <workDir/输出.srt> --workdir <workDir> [--concurrency N] [--reasoning medium]`：不经 Host，直接跑 `CalibWorkflow + HermesProposer`（加 `VT_CALIB_HERMES_DEBUG=1` 会在 workDir 写 `hermes-debug.jsonl`）。
- `node tools/calib-workflow/hermes-host-smoke.mjs --mode env|param|normal [--source <srt>] [--concurrency N] [--max-cues N] [--cancel-after <ms>]`：经 `agent-host.cjs` 的 `calib.start` 走完整宿主链路（含取消 / 回收 / 开关回退验证）。
- 单测：`tools/calib-workflow/hermes-proposer.test.ts`（已加入 `unit` 套件 `test:calib:proposer`）。

## 开关与灰度（默认关闭，随时可切回）

- 默认 `agent`：不设任何开关时，`apps/agent-host` 仍走原有 `AgentProposer`，本目录可不存在也不会被读取。
- 打开 Hermes：环境变量 `VT_CALIB_PROPOSER_BACKEND=hermes`（优先），或在 `calib.start` 的 `params.proposer.backend` 传 `'hermes'`。
- 路径覆盖：`VT_CALIB_HERMES_EXE`（/ `VT_HERMES_EXE`）指定 `hermes.exe`，`VT_CALIB_HERMES_PRESET` 指定预置包目录；缺省按 `<仓库>/hermes-preset/vt-calib` 与 PATH 中的 `hermes` 解析。
- 防双击：同一 `profileRoot` 同时只允许一个 Hermes 网关（进程内占用表 + `gateway.lock` 文件锁）；残留锁会在持锁进程退出后自动接管。
- 取消：网关启动阶段与回合进行中均可取消（`session.interrupt` + 进程树回收 + 临时 profile 清理）；失败/超时会标脏会话并在下一次重建。

## 验证脚本

- `tools/calib-workflow/hermes-subtitle-run.ts`：绕过 Host，直接以 `HermesProposer` 跑单文件（支持 `--concurrency`、`--hermes-exe`、`--preset`、`VT_CALIB_HERMES_DEBUG=1` 落盘原始响应）。
- `tools/calib-workflow/hermes-host-smoke.mjs`：走真实 `agent-host` stdio RPC（`calib.start`），支持 `--mode env|param|normal`、`--cancel-after <ms>`、`--concurrency`、`--max-cues`，用于端到端、取消回收与回退演练。
- 单测：`node --import tsx --test tools/calib-workflow/hermes-proposer.test.ts`（已登记到 `tools/test-suites.mjs` 的 `test:calib:proposer`）。

## 下线

- 主仓侧：去掉 `VT_CALIB_PROPOSER_BACKEND`（或把 `proposer.backend` 改回 `'agent'`）即可回到 `AgentProposer`，不改任何业务代码；彻底剥离可删除 `packages/calib/src/workflow/hermes-*.ts`、本目录及 `service.ts` 的 hermes 分支，`CalibProposer` 契约与其余流程不变。
- Hermes 侧：删除本目录后 Hermes 仍是通用 Agent，无 vt-calib 残留。

## 已知边界（2026-12-31 实测）

- 网关冷启动约 10–15 秒（Python 运行时启动 + attach），属 Hermes 运行时成本；`HermesProposer` 单作业内复用同一个常驻网关。
- 长文件（3689 条 / 10 块）每块仍会携带全片字幕前缀（约 120K tokens/块），依赖网关侧前缀缓存（实测缓存命中约 90%）；后续如需进一步降本可在预置包/适配器层改为按块裁剪全片上下文。
- Hermes 内部偶发附带一次辅助模型调用（如记忆/反思），`session.usage` 会把它计入 `requests`；`normalizeUsage` 原样按会话 usage 上报，不做隐藏。
- 进程回收：作业结束 / 取消 / 宿主机 `shutdown` 时 Host 调 `HermesProposer.close()` + `HermesGatewayClient.shutdown()` → `session.interrupt`、断开 WS、`taskkill /PID <pid> /T /F` 回收网关进程树、清理临时 profile；同机双击保护锁为 `<profileRoot>/gateway.lock`。
