# G6（P6 校准作业）报告

- 日期：2026-12-01
- 范围：`CalibJobService`、`AgentEventBridge`、`AgentRpcClient`、preload `window.vt.calibAgent`、字幕处理 →「字幕校准」页。
- 命令：`npm run gate:g6`
- 结果：**G6 PASS 4/4**（`docs/gates/g6-results.json`）

> 2026-12-01 追加：独立「驾驶舱 / 校准驾驶舱」页面与导航已删除；CalibAgent 直接接入既有「字幕处理 → 字幕校准」页，不再有 `vt.cockpit.enabled` 开关。以下保留 P6 服务层验收记录，页面相关描述已按当前实现更新。

## 门禁对照

| 门禁项 | 证据 | 结论 |
|---|---|---|
| 真实片源端到端 | `test:cockpit`：`mode_pgr.srt` start→done，commits=chunks，输出 `mode_pgr.calib.srt` | 通过 |
| 事件 seq 连续 | `AgentEventBridge` 100 事件 seq=1..100；取消→恢复跨 run 事件仍连续 | 通过 |
| 取消后无残留 | 取消后状态 `cancelled`，Python MCP 端口随 workflow `finally` 关闭；resume 从检查点继续至 done | 通过 |
| 密钥不出现在 UI/日志 | 字幕校准页与作业服务源码扫描 `apiKey` / `authorization` / `bearer` / `sk-` 均为 0 | 通过 |
| 页面入口 | 字幕校准页直接调用 `window.vt.calibAgent`；导航无「驾驶舱」；`calib:run` handler 仅保留 main 侧兼容；IPC 契约 38 通道 / 21 功能全绿 | 通过 |

## 实现要点

- IPC：新增 `calibAgent:command` 与 `calibAgent:event`，业务通道 37→38；`calibAgent` 为第 21 个功能，旧 6 功能仍 12 通道。
- 作业：一 job 一 run 一 Python MCP 进程；`start/cancel/resume/status`；`AbortController` 在状态边界终止；工作目录默认 `userData/calib-jobs/<jobId>`。
- 事件：`AgentEventBridge` 单调 seq、重复丢弃、25ms 批量冲刷；工作流事件映射为 stage / commit / validation / resumed / done / failed / cancelled。
- UI：字幕校准页显示阶段、进度、作业号与日志；提供开始/取消/恢复/重新校准/刷新；输入、输出位置、片源模式仍在原页面。
- 回退：整包回退上一版安装包；旧 `calib:run` handler 未删除，但字幕校准页不再调用。

## 偏差与遗留

- 真实 LLM 已接入：主进程 `createCalibProposer` 通过 Python 桥接 `calib_mcp_server.py --llm-chat` 调用 OpenAI-compatible 接口，`NoopProposer` 仅保留为测试默认回退；最终安装版 1.15.6 `mode_pgr.srt` 251 cue / 7 chunk / 真实改动 91 条 / 330s。P7 A/B 仍用 Mock 评测并在报告标记。
- Electron 页面截图/高 DPI 证据未在本轮落盘，构建与源码级可访问性检查通过；P8 安装验收补截图。
- `pythonArgsPrefix` 在 IPC 层固定 `['-3.12']`；打包后改用随包 Python，P8 处理。
