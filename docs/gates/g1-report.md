# G1 验收报告（P1 Host 接入）

- 日期：2026-12-01
- 门禁：`npm run gate:g1` → **4/4 PASS**
- 证据：`docs/gates/g1-results.json`
- 范围：AgentHostSupervisor、Host 入口/完整性、MessageChannel 传输、`window.agentHost`、headless 与 Electron E2E

## 1. 实现

| 任务 | 文件 | 结果 |
| --- | --- | --- |
| Supervisor | `apps/desktop/src/main/agent/host-supervisor.ts` | `utilityProcess.fork` + `MessageChannelMain`，ready 探测、3 次指数退避重启、退出回收 |
| 入口解析 | `apps/desktop/src/main/agent/host-paths.ts` | 开发/打包/`VT_AGENT_HOST_ENTRY` 三条路径；启动前 SHA256 校验 |
| 构建完整性 | `apps/agent-host/scripts/write-sha256.mjs` | `dist/agent-host.cjs` + `dist/agent-host.sha256` |
| 装配 | `apps/desktop/src/main/agent/index.ts`、`main/index.ts` | 启动即拉起；状态广播；`window-all-closed` 收口 |
| IPC | `agentHost:ping` / `agentHost:status` + `agentHost:status` 事件 | 业务通道 35 → 37，preload 8 个冻结对象 |
| 渲染层类型 | `shared/types.ts`、`shared/ipc-contract.ts`、`renderer/src/env.d.ts` | `window.agentHost` 类型与契约 |
| E2E | `tools/agent-host/{e2e-stdio.test.ts,electron-host-e2e.js,electron-host-e2e-run.mjs}` | headless + 真实 Electron |

## 2. 门禁结果

| 套件 | 结果 | 关键证据 |
| --- | --- | --- |
| `test:host:paths` | PASS | 5/5：开发布局、打包布局实际落盘、环境覆盖、哈希匹配/篡改/缺失、真实 bundle 哈希 |
| `test:ipc` | PASS | 12/12：37 通道五处一致，20 个功能挂载 |
| `test:host:stdio` | PASS | 2/2：ping → capabilities → shutdown 退出码 0；非法帧 + 未知方法返回 `method_not_found` |
| `test:host:electron` | PASS | 启动 ready；ping pid 一致；kill 后 `restarts=1`、新 pid；关窗后 wrapper 查 `tasklist` 无残留 |

Electron E2E 实测：`firstPid=2916 → secondPid=42780`，状态 `restarting → starting → ready`；wrapper `exit=0 pid=42780`。

## 3. 关键修正（P0 遗留）

- 20 个 `tools/**` Electron 脚本此前仍 `require('../out/main/index.js')`，实际加载仓库根 `out/`（v1 残留，2026-12-01 08:35 的旧产物），导致 P0 的 8 个专项可能在旧包上假绿。
- 已统一改为 `apps/desktop/out`，重跑 8 个专项 **8/8 PASS**（settings/home/subtitle/media/editor/live/transparent/library）。
- Host E2E 隔离 `VT_DATA_ROOT` 与 `VT_PYTHON_ROOT`，不再触发真实流水线任务。

## 4. 偏差与遗留

1. Host 入口哈希强制校验：开发态也必须先 `npm run build` 生成 `agent-host.sha256`，否则状态为 `failed`（不静默降级）。
2. 崩溃重启上限 3 次；超过后保持 `failed`，不无限拉起；应用下次启动会重新计数。
3. `agentHost:ping` 在 Host 未就绪时直接拒绝，渲染层需先读 `status` 或等待 `onStatus`；P6 的作业服务会封装重试。
4. Host 目前仍只有 ping/capabilities/shutdown/diagnostics；业务工具在 P2/P3 接入。

## 5. 复现

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
npm run build
npm run gate:g1
```
