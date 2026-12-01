# G8（P8 打包/切换/删旧）报告

- 日期：2026-12-01
- 命令：`npm run gate:g8`
- 结果：**G8 PASS 5/5**（`docs/gates/g8-results.json`）

## 安装包

| 项 | 值 |
|---|---|
| 文件 | `dist/installer/视频工具箱TS_Setup_v1.15.4.exe` |
| 大小 | 153.7 MB（161,216,545 bytes） |
| SHA256 | `a5f0f553494e1a9b55ef1959bcf0076c4af4592fc5e900c6af3a63ebf15304fd` |
| Electron | 45.5 / x64 |
| Python | 3.12.10 embeddable（随包，无系统 Python） |
| 引擎快照 | `resources/app/python-engine/calib_core` + `SNAPSHOT.json` |
| Host | `resources/app/agent-host/agent-host.cjs` + SHA256 |
| 完整性 | `resources/app/runtime-manifest.json`，启动时校验 4 个关键文件，缺失/不符拒绝启动 |

## 已执行验收

1. **静默安装**：`/S /DIR=D:\VT-Clean /NOPYTHON`，退出码 0；不创建旧 Python 引擎联接（`resources/python` 不存在）。
2. **PATH 剥离启动**：`PATH` 仅 `System32;Windows`，安装版进程存活。
3. **安装版端到端**：CDP 调 `window.vt.calibAgent.start({mode_pgr.srt, pgr})`，7/7 chunk 提交、`verify.ok=true`、`runDigest` 非空、时间轴/英文行不变量通过；最终作业 `job-1796093816264-1`，截图 `docs/gates/p8-evidence/cockpit-installed.png`，报告 `docs/gates/p8-evidence/packaged-smoke.json`。
4. **运行时验收**：`tools/p8/verify-install.mjs` 13/13，含 4 个清单哈希与随包 Python 版本。
5. **20 个真实片源**：2882 cue，结构等价、时间轴零漂移（`test:real`）。
6. **P0 回归**：22/22，见 `docs/baseline/p0-gate-results.json`。
7. **回滚演练**：v2 卸载 → v1 安装包启动（title `视频工具箱 v1.15.4`）→ 卸载 v1 → 重装 v2；用户数据目录始终保留。证据 `docs/gates/p8-rollback-check.json`，脚本 `installer/rollback-v2.ps1`。
8. **灰度**：`vt.cockpit.enabled` 默认 off，alpha 手工开启；beta/default 计划见 `docs/release/gray-release.md`。

## 偏差与限制

- 自研安装器不使用 ASAR（v2 运行时是 `resources/app` 目录）；完整性由 `runtime-manifest.json` + Host SHA256 双重校验替代。计划中的 `asarUnpack` 不适用。
- 未在 Windows Sandbox/VM 内执行“干净 OS”验收：本机无 Windows Sandbox，Docker 为 Linux 引擎；用独立安装目录 + 剥离 PATH + `/NOPYTHON` 模拟无 Node/Python 环境。
- 旧 `calib:run` 保留为兼容门面（旧字幕页仍可用）；旧 TS 校准引擎已在 P0 退役，Cockpit 默认关闭时走旧门面，打开时走新作业链路。
- v1 安装包已放入 `dist/rollback/`（SHA `e22609...`），用 `31d771a` 基线重建，回滚脚本 `installer/rollback-v2.ps1` 已做 v2→v1→v2 演练。
- 真实 LLM key 未提供，P7 A/B 仍为 mock。
