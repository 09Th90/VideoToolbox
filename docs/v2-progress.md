<!-- @version 4.26.0 -->

# VT-CalibAgent v2 阶段进度

> 状态：已过期历史快照（2026-12-01 阶段记录，2026-12-19 清理标注）；仅归档参考，不代表当前进度，现行状态见 `README.md` 与 `文件版本清单.md`。

- 分支：`arch/v2`
- 更新：2026-12-01
- 完成判据：G0–G8 全绿 + 12/12 黄金语料 + 20 片源 + 干净机安装 + 可回滚

| 阶段 | 内容 | 门禁 | 状态 | 证据 |
| --- | --- | --- | --- | --- |
| P0 | Electron 45 / Node 24 / workspaces / Host 骨架 | G0 | 完成（S0 收口后 22/22） | `docs/p0-report.md`、`docs/baseline/p0-gate-results.json` |
| S0 | pgr 语料 / 生产 CSP / blocks 正向 / TS7 / 工具路径修正 | G0+ | 完成 | 同上 + `docs/adr/ADR-109-*` |
| P1 | Host Supervisor / 路径与哈希 / IPC / E2E | G1 | 完成 4/4 | `docs/gates/g1-results.json`、`docs/gates/g1-report.md` |
| P2 | Agent Core | G2 | 完成 1/1（10/10 用例） | `docs/gates/g2-results.json`、`docs/gates/g2-report.md` |
| P3 | Python MCP 领域工具 | G3 | 完成 4/4 | `docs/gates/g3-results.json`、`docs/gates/g3-report.md` |
| P4 | 校准工作流 | G4 | 完成 2/2 | `docs/gates/g4-results.json`、`docs/gates/g4-report.md` |
| P5 | 记忆 / 隔离 / 评审 | G5 | 完成 4/4 | `docs/gates/g5-results.json`、`docs/gates/g5-report.md` |
| P6 | Cockpit / 作业服务 / 事件桥 / flag | G6 | 完成 4/4 | `docs/gates/g6-results.json`、`docs/gates/g6-report.md` |
| P7 | 评测 / 安全 / 性能 | G7 | 完成 6/6（Mock 评测） | `docs/gates/g7-results.json`、`docs/gates/g7-report.md`、`docs/eval/` |
| P8 | 打包 / 切换 / 删旧 | G8 | 完成 5/5（安装版烟测 + v1 回滚） | `docs/gates/g8-results.json`、`docs/gates/g8-report.md`、`docs/v2-release-report.md` |

## 近期关键结论

- 工具脚本产物路径已从仓库根 `out/` 改为 `apps/desktop/out`；8 个 Electron 专项在真实 v2 产物上 8/8 通过。
- Host 入口强制 SHA256 校验；缺失/不匹配直接 `failed`。
- 业务通道 38 个；preload 9 个冻结对象；Cockpit 作业服务接入 `window.vt.calibAgent`。
- `pgr` 真实译稿入黄金语料，12/12 模式覆盖。
- Python MCP 15 工具上线；TS↔Python schema 一致；15 语料 1010 cues 结构等价。

## 遗留

- 真实 LLM 端点/密钥未提供：P7 评测与 A/B 为 mock，不能作为模型质量结论；G7 人工抽检待确认。
- 无 Windows Sandbox/VM：干净机验收用独立安装目录 + 剥离 PATH + `/NOPYTHON` 模拟。
- 自研安装器已启用 ASAR，`app.asar.unpacked` 承载外部进程与 Python 资源；ASAR 哈希纳入运行时清单。
- v1 安装包已放入 `dist/rollback/`，回滚脚本与证据见 `docs/gates/p8-rollback-check.json`。
- 仓库根 `out/` 是 v1 构建残留，未纳入 v2 运行路径；如需彻底清理可单独确认。
