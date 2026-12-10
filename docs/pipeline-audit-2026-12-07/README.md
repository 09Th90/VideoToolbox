<!-- @version 4.22.5 -->

# 流水线审计（2026-12-07）

先读 `REPORT.md`；需要机器可读结论看 `findings.json`。

- `REPORT.md`：完整审计报告（结论、测试结果、9 op、生产现状、缺陷、修复优先级、证据索引）
- `findings.json`：11 条结论的机器可读清单（级别/证据/代码位置/建议）
- `evidence/`：生产摘要、daemon 探针、UI 截图与 sidecar
- `logs/`：三套核心测试、IPC、shots、崩溃重启、死 PID、retry、协议、quit 的原始日志
- `scripts/`：可复现探针脚本（均使用临时数据根，不写生产）

生产状态未被修改：`data/pipeline_state.json` SHA256 仍为
`6CD06B04643EE51C6D9D3222EC767EAF1ECDB371145EF96ADF621B0396E3D023`。
