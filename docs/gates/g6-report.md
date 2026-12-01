# G6（P6 Cockpit）报告

- 日期：2026-12-01
- 范围：`CalibJobService`、`AgentEventBridge`、`AgentRpcClient`、preload `window.vt.calibAgent`、Cockpit 页面与 feature flag。
- 命令：`npm run gate:g6`
- 结果：**G6 PASS 4/4**（`docs/gates/g6-results.json`）

## 门禁对照

| 门禁项 | 证据 | 结论 |
|---|---|---|
| 真实片源端到端 | `test:cockpit`：`mode_pgr.srt` start→done，commits=chunks，输出 `mode_pgr.calib.srt` | 通过 |
| 事件 seq 连续 | `AgentEventBridge` 100 事件 seq=1..100；取消→恢复跨 run 事件仍连续 | 通过 |
| 取消后无残留 | 取消后状态 `cancelled`，Python MCP 端口随 workflow `finally` 关闭；resume 从检查点继续至 done | 通过 |
| 密钥不出现在 UI/日志 | Cockpit 页面与作业服务源码扫描 `apiKey` / `authorization` / `bearer` / `sk-` 均为 0 | 通过 |
| 关闭 flag 旧链路不变 | `vt.cockpit.enabled` 关闭时页面不渲染新链路；`calib:run` handler 保持注册；IPC 契约 38 通道 / 21 功能全绿 | 通过 |

## 实现要点

- IPC：新增 `calibAgent:command` 与 `calibAgent:event`，业务通道 37→38；`calibAgent` 为第 21 个功能，旧 6 功能仍 12 通道。
- 作业：一 job 一 run 一 Python MCP 进程；`start/cancel/resume/status`；`AbortController` 在状态边界终止；工作目录默认 `userData/calib-jobs/<jobId>`。
- 事件：`AgentEventBridge` 单调 seq、重复丢弃、25ms 批量冲刷；工作流事件映射为 stage / commit / validation / resumed / done / failed / cancelled。
- UI：Cockpit 阶段时间线、块进度、diff、拒绝原因、事件列表、启动/取消/恢复、flag 开关；关闭 flag 显示旧链路入口。
- 回退：`vt.cockpit.enabled` 默认关闭；旧 `calib:run` 未改动。

## 偏差与遗留

- A/B 真实 LLM 尚未接入，Cockpit 当前使用 `NoopProposer`；P7 用 Mock 评测并在报告标记。
- Electron 页面截图/高 DPI 证据未在本轮落盘，构建与源码级可访问性检查通过；P8 安装验收补截图。
- `pythonArgsPrefix` 在 IPC 层固定 `['-3.12']`；打包后改用随包 Python，P8 处理。
