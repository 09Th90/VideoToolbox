# Hermes-Agent 替换校准 Agent：实施与验收报告（2026-12-31）

对应计划：`docs/hermes-calib-replacement-plan-2026-12-31.md`（按用户授权“基于计划，动态调整”执行）。

## 1. 结论

- **已完成落地**：`HermesProposer` 实现 `CalibProposer` 契约，`apps/agent-host` 通过单一开关在 `AgentProposer`（默认）与 `HermesProposer` 间切换；Hermes 核心零改动，`calib_mcp_server.py` 零反向依赖。
- **关键动态调整**：计划首选的 `hermes acp` 在本机不可用（缺 Python `acp` 包，且它只是网关查看器）；改用 Hermes 官方桌面端同款架构——常驻 `hermes gateway run` + `/api/ws` JSON-RPC（`HermesGatewayClient`）。
- **工具面调整**：`srt_context` / `calib_check_candidate` 依赖宿主同进程会话，Hermes 侧 MCP 独立进程无法复用，故只白名单暴露无状态只读工具 `kb_lookup` / `web_search` / `web_fetch`；确定性编排、校验、提交、定稿、verify 仍全部由 `runner.ts` 负责，不交给 LLM。
- **可回退**：默认 `agent`；`VT_CALIB_PROPOSER_BACKEND=hermes` 或 `params.proposer.backend='hermes'` 才启用 Hermes。删除 `hermes-preset/vt-calib` 与 Hermes 适配器后原链路无感。

## 2. 改动清单

新增：
- `hermes-preset/vt-calib/`：`plugin.json`、`mcp.json`、`vt-calib-mcp.cmd`、`SOUL.md`、`skills/calib-subtitle/SKILL.md`、`config.template.yaml`、`README.md`（已通过 `hermes plugins validate`，无绝对路径/明文密钥）。
- `packages/calib/src/workflow/hermes-gateway-client.ts`：临时 profile 渲染、`CUSTOM_API_KEY` 环境变量注入、TCP 就绪探测 + `attach --json` + `/api/ws`、`session.create / prompt.submit / prompt.receipt / session.events.since / session.interrupt / session.detach`、取消（启动/回合中）、超时、退出清理、双击锁、日志脱敏。
- `packages/calib/src/workflow/hermes-proposer.ts`：`HermesProposer`（提示拼装、JSON 补丁解析、裁断解析、usage/profile 记账、会话复用/换块释放/失败标脏重建）。
- `tools/calib-workflow/hermes-subtitle-run.ts`、`hermes-host-smoke.mjs`：真实链路与 Host RPC 验收脚本。
- `tools/calib-workflow/hermes-proposer.test.ts`：16 条单测（已登记 `test:calib:proposer`）。

修改：
- `packages/calib/src/workflow/index.ts` 导出新增模块；
- `packages/shared/src/calib-host.ts` 新增 `backend?: 'agent' | 'hermes'` 与 `CalibHostHermesParams`；
- `apps/agent-host/src/calib/service.ts` 新增开关解析、Hermes 分支与作业收尾 `dispose`。

## 3. 验收数据

| 场景 | 结果 |
| --- | --- |
| 类型检查/构建 | `npm run typecheck`、`tsc -p packages/calib`、`apps/agent-host npm run build` 全部 0 错误；host bundle 约 598 KB |
| 单测 | `test:calib:proposer` 78 项全过（含 Hermes 16 项）；全量 `unit` 仅有一项与本次无关的既有失败 `tools/settings/quit-cleanup.test.ts`（单独运行同样失败，未改其文件） |
| 短样本 AgentProposer 基线 | 19,396 prompt / 408 completion / 7,168 cached / 4 次调用 / 6.9s / 改 1 条 / verify ok |
| 短样本 Hermes（Host `agent-host`） | 10,517 prompt / 239 completion / 2,048 cached / 1 次调用 / 总耗时约 23.5s（网关冷启动约 15.5s）/ 改 1 条（cue 6）/ verify ok；相对 PoC 319K–367K input 下降约 96.8%，相对 AgentProposer 基线下降约 45.8% |
| 多块并发（24 条 / 2 块 / concurrency=2） | 2 会话并发无串块，2 次提交，verify ok，usage 精确按块计账 |
| 取消 | 启动中取消（+2s）：约 1.1s 后 `job.cancelled`，无残留；回合中取消（+18s）：约 0.8s 后 `job.cancelled`，临时 profile 与网关/MCP 进程均清理 |
| 凭据安全 | 配置文件无明文密钥（仅 `key_env`）；运行中 WMI 命令行检查 `agent-host` / `hermes` / `calib_mcp_server.py` 均不含密钥；日志统一脱敏 |
| 防双击/快速失败 | 第二个并发 Hermes 网关 1ms 内被中文报错拒绝；缺 `hermes.exe`/缺 apiKey 均 1ms 内快速中文报错；陈旧锁可接管 |
| 长样本（合成 3689 条 / 10 块） | concurrency=1：159.2s，10 块全提交，verify ok（3689 条不变量保持），12 次调用 / 1,481,426 prompt / 1,358,592 cached；concurrency=2：55.4s，10 块全提交，verify ok，10 次调用 / 1,224,280 prompt / 1,102,208 cached（缓存命中约 90%） |
| 下线演练 A（切回 agent） | 不设开关跑 `agent-host`：13.5s，`job.done`，cue 6 照常修正，verify ok |
| 下线演练 B（移除预置包） | 临时移走 `hermes-preset/vt-calib`，裸 `hermes gateway` 仅凭最小 config 正常对话并返回 `OK`（无 vt-calib 残留） |
| 下线演练 C（物理剥离） | 预置包移走状态下 `agent` 模式 Host 仍 `job.done`（11.3s，1 commit，输出存在）；演练后已恢复预置包 |

## 4. 已知边界与后续建议

1. 网关冷启动约 10–15s（Hermes Python 运行时），每作业起一次；如需进一步提速可在 Host 内做跨作业常驻网关池。
2. 长文件每块仍携带全片字幕前缀，prompt 体量大（3689 条约 1.22M，其中约 90% 命中缓存）；若需压成本，可在适配器层对 Hermes 只投喂块级上下文+按需全片词典。
3. 模型偶发漏改长样本中的同型错误（并发 2 时 cue 18 未改而 cue 6 已改），属模型非确定输出，不改适配器语义；可依赖校验/裁断或提高思考强度。
4. 计划中的 `test_subfix.srt` 在本机不存在，长样本对照采用同规模合成样本（3689 条），未重跑 AgentProposer 长样本基线（成本高，且短样本阈值已满足）。
