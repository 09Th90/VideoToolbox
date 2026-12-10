<!-- @version 4.22.5 -->

# VT-CalibAgent v2 发布报告

- 版本：`1.15.6`
- 分支：`arch/v2`
- 日期：2026-12-01
- 完成判据：G0–G8 全绿 + 12/12 黄金语料 + 20 真实片源 + 安装版烟测 + v1 回滚演练

## 交付物

| 交付物 | 路径 / 值 |
|---|---|
| 安装包 | `dist/installer/视频工具箱TS_Setup_v1.15.6.exe` |
| SHA256 | `63c85acaa3059ea88fce4db67e8634da4409ddf4e28c029d21ea5844499b2964` |
| 安装包大小 | 154.6 MB（162,099,605 bytes） |
| 校验文件 | `dist/installer/SHA256SUMS.txt` |
| 构建报告 | `dist/installer/build-report.json` |
| 门禁结果 | `docs/gates/g0-results.json` … `g8-results.json` |
| 阶段报告 | `docs/gates/g1-report.md` … `g8-report.md` |
| 评测证据 | `docs/eval/g7-eval.json`、`g7-ab.json`、`rule-candidates.json` |
| 安装截图 | `docs/gates/p8-evidence-calib-merge/subtitle-calib-installed.png` |
| 回滚证据 | `docs/gates/p8-rollback-check.json` |

## 门禁汇总

| 门禁 | 结果 | 证据 |
|---|---|---|
| G0 / P0 | 22/22 | `docs/baseline/p0-gate-results.json` |
| G1 Host | 4/4 | `docs/gates/g1-results.json` |
| G2 Agent Core | 1/1（10/10 用例） | `docs/gates/g2-results.json` |
| G3 Python MCP | 4/4 | `docs/gates/g3-results.json` |
| G4 工作流 | 2/2 | `docs/gates/g4-results.json` |
| G5 记忆/评审 | 4/4 | `docs/gates/g5-results.json` |
| G6 Cockpit | 4/4 | `docs/gates/g6-results.json` |
| G7 评测/安全/性能 | 6/6 | `docs/gates/g7-results.json` |
| G8 发布 | 5/5 | `docs/gates/g8-results.json` |

关键数字：黄金语料 15 文件 / 1010 cue / 12 模式全覆盖；真实片源 20 个 / 2882 cue；1000 cue 全链路 699 ms、RSS 峰值 62.5 MB；最终安装版 1.15.6 `mode_pgr.srt` 251 cue / 7/7 chunk / 真实 LLM 改动 91 条 / 330s、`verify.ok=true`；小样本真实 API 5 cue / 1 chunk / 改动 2 条 / 6.1s。

## 已知限制

1. 真实 LLM 已接入并完成实网测试（`mode_pgr.srt` 251 cue / 7 chunk，最终安装版 1.15.6 改动 91 条 / 330s，`verify.ok=true`）；P7 评测与 A/B 仍为 mock，模型质量结论以人工抽检为准，证据 `docs/gates/p8-evidence-calib-merge/real-api-smoke.json`。
2. 无 Windows Sandbox/VM：干净 OS 验收用独立安装目录 + 剥离 PATH + `/NOPYTHON` 模拟，未覆盖真实无系统 Python 的全新 Windows。
3. ASAR 已启用：`app.asar` 承载应用代码，`app.asar.unpacked` 承载 Host/Python/运行时清单；ASAR 本体哈希纳入启动校验。
4. 旧 `calib:run` 保留为 main 侧兼容 handler；字幕校准页已直接接入 `window.vt.calibAgent`，不再使用旧入口。
5. v1 回滚工具在 `dist/rollback/视频工具箱TS_Setup_v1.15.4_v1.exe`（基线 `31d771a`），回滚脚本 `installer/rollback-v2.ps1`。

## 回滚

- 整包回退：安装上一版安装包；字幕校准页已直接接入 CalibAgent，不依赖隐藏开关。
- 卸载/重装：`installer/rollback-v2.ps1 -InstallDir D:\VT-Clean`；默认保留 `%APPDATA%\视频工具箱`。
- v1：`installer/rollback-v2.ps1 -V1Installer <v1.exe>`；v1 基线 `31d771a`。
