<!-- @version 4.22.5 -->

# 架构决策记录（v2）

本目录记录 VT-CalibAgent v2 重写的关键决策。P0 阶段先落 ADR-101..108，后续阶段新增编号从 109 起，不复用旧号。

| 编号 | 决策 | 状态 |
| --- | --- | --- |
| [ADR-101](./ADR-101-electron-45-node-24.md) | Electron 升级到 45.5.x，直接使用内置 Node 24.22.3 | Accepted，P0 已验证 |
| [ADR-102](./ADR-102-agent-host-utility-process.md) | Agent Host 跑在 `utilityProcess`，不跑在 Electron Main | Accepted，P0 已验证 |
| [ADR-103](./ADR-103-message-channel-and-stdio.md) | Electron 内用 `MessageChannelMain`，CI 用 stdio adapter | Accepted，P0 已验证 |
| [ADR-104](./ADR-104-npm-workspaces.md) | 仓库重写为 npm workspaces 多包工程 | Accepted，P0 已落地 |
| [ADR-105](./ADR-105-jsonl-and-sqlite.md) | JSONL 为事实源 + SQLite 为索引；优先 `node:sqlite` | Accepted，P0 验证可用性 |
| [ADR-106](./ADR-106-one-python-mcp-per-run.md) | 一个校准 run 一个 Python MCP 进程 | Accepted，P0 已用骨架验证 |
| [ADR-107](./ADR-107-persistent-workflow-engine.md) | 自研持久化 WorkflowEngine，不直接用 dsh workflow | Accepted，P2 实现 |
| [ADR-108](./ADR-108-calib-preset-no-write.md) | 校准 preset 无 shell/文件写工具；commit 不对模型暴露 | Accepted，P1/P2 落地 |
| [ADR-109](./ADR-109-typescript-7-preview.md) | TypeScript 7 仅作前瞻预检，暂不切默认 | Accepted，P0 已验证 4/4 |

## 写法约定

- 状态只用 `Proposed / Accepted / Superseded / Deprecated`，并注明落地阶段与验证程度，避免“写了就算实现”。
- 每篇必须包含：背景、决策、证据（实测命令或数字）、后果（正/负/约束/风险）、备选方案。
- 决策变更不修改原文结论，新建 ADR 并标注 `Supersedes`。
