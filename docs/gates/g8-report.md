# G8（P8 打包/切换/删旧）报告

- 日期：2026-12-01
- 命令：`npm run gate:g8`
- 结果：**G8 PASS 5/5**（`docs/gates/g8-results.json`）

## 安装包

| 项 | 值 |
|---|---|
| 文件 | `dist/installer/视频工具箱TS_Setup_v1.15.6.exe` |
| 大小 | 154.6 MB（162,099,605 bytes） |
| SHA256 | `63c85acaa3059ea88fce4db67e8634da4409ddf4e28c029d21ea5844499b2964` |
| Electron | 45.5 / x64 |
| Python | 3.12.10 embeddable（随包，无系统 Python） |
| ASAR 布局 | `resources/app.asar`（main/preload/renderer/package.json/node_modules/assets） |
| 解包目录 | `resources/app.asar.unpacked/{agent-host,python,python-runtime,python-engine,runtime-manifest.json}` |
| 完整性 | `runtime-manifest.json` 校验 ASAR 本体 + Host/server/python/SNAPSHOT，缺失/不符拒绝启动 |

## 已执行验收

1. **静默安装**：`/S /DIR=D:\VT-Clean /PYTHONROOT=D:\VideoToolbox /NODESKTOP /NOSTARTMENU`，退出码 0；`resources/python` 目录联接指向现有 Python 引擎。
2. **PATH 剥离启动**：`PATH` 仅 `System32;Windows`，安装版进程存活。
3. **安装版端到端（真实 LLM）**：CDP 调 `window.vt.calibAgent.start({mode_pgr.srt, pgr})`，7/7 chunk 提交、`verify.ok=true`、`runDigest` 非空、时间轴/英文行不变量通过；最终作业 `job-1796106877682-1`，251 cue 中真实改动 91 条，耗时 330.0s。截图 `docs/gates/p8-evidence-calib-merge/real-api-bridge-full/subtitle-calib-page.png`，报告 `docs/gates/p8-evidence-calib-merge/packaged-smoke.json`，配置与密钥未落盘。截图确认导航无「驾驶舱」，当前页为「字幕处理 → 字幕校准」。
4. **运行时验收**：`tools/p8/verify-install.mjs D:\VT-Clean` 16/16，含 ASAR 哈希、4 个解包文件哈希与随包 Python 版本。
5. **20 个真实片源**：2882 cue，结构等价、时间轴零漂移（`test:real`）。
6. **P0 回归**：22/22，见 `docs/baseline/p0-gate-results.json`。
7. **回滚演练**：v2(ASAR) 卸载 → v1 安装包启动（title `视频工具箱 v1.15.4`）→ 卸载 v1 → 重装 v2(ASAR)；用户数据目录 373→373→373 保留。证据 `docs/gates/p8-rollback-check.json`，脚本 `installer/rollback-v2.ps1`。
8. **入口变更**：独立「驾驶舱」页面与导航已删除；CalibAgent 直接接入既有「字幕校准」页，不再有 `vt.cockpit.enabled` 开关。灰度与回退见 `docs/release/gray-release.md`。

## 偏差与限制

- 自研安装器已启用 ASAR：应用代码进 `app.asar`，外部进程/资源进 `app.asar.unpacked`；ASAR 本体哈希写入运行时清单并在启动时校验。
- 未在 Windows Sandbox/VM 内执行“干净 OS”验收：本机无 Windows Sandbox，Docker 为 Linux 引擎；用独立安装目录 + 剥离 PATH + `/NOPYTHON` 模拟无 Node/Python 环境。
- 旧 `calib:run` handler 保留在 main 侧作为兼容门面；当前字幕校准页不再调用它，旧 TS 校准引擎已在 P0 退役。
- v1 安装包已放入 `dist/rollback/`（SHA `e22609...`），用 `31d771a` 基线重建，回滚脚本 `installer/rollback-v2.ps1` 已做 v2→v1→v2 演练。
- 真实 LLM 已接入并完成实网测试：主进程 `createCalibProposer` 通过 Python 桥接 `calib_mcp_server.py --llm-chat` 调用 OpenAI-compatible 接口，`NoopProposer` 仅作为测试默认回退；最终安装版 1.15.6 全片源 251 cue / 7 chunk / 改动 91 条 / 330s / `verify.ok=true`，小样本 5 cue / 改动 2 条。P7 A/B 仍为 mock。
