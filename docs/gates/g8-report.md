# G8（P8 打包/切换/删旧）报告

- 日期：2026-12-01
- 命令：`npm run gate:g8`
- 结果：**G8 PASS 5/5**（`docs/gates/g8-results.json`）

## 安装包

| 项 | 值 |
|---|---|
| 文件 | `dist/installer/视频工具箱TS_Setup_v1.15.4.exe` |
| 大小 | 153.7 MB（161,206,445 bytes） |
| SHA256 | `c34817d633d023463f015c41ba63dbacefde350a8323781e77202e72308cf923` |
| Electron | 45.5 / x64 |
| Python | 3.12.10 embeddable（随包，无系统 Python） |
| ASAR 布局 | `resources/app.asar`（main/preload/renderer/package.json/node_modules/assets） |
| 解包目录 | `resources/app.asar.unpacked/{agent-host,python,python-runtime,python-engine,runtime-manifest.json}` |
| 完整性 | `runtime-manifest.json` 校验 ASAR 本体 + Host/server/python/SNAPSHOT，缺失/不符拒绝启动 |

## 已执行验收

1. **静默安装**：`/S /DIR=D:\VT-Clean /NOPYTHON`，退出码 0；不创建旧 Python 引擎联接（`resources/python` 不存在）。
2. **PATH 剥离启动**：`PATH` 仅 `System32;Windows`，安装版进程存活。
3. **安装版端到端**：CDP 调 `window.vt.calibAgent.start({mode_pgr.srt, pgr})`，7/7 chunk 提交、`verify.ok=true`、`runDigest` 非空、时间轴/英文行不变量通过；最终作业 `job-1796100397878-1`，截图 `docs/gates/p8-evidence/cockpit-installed.png`，报告 `docs/gates/p8-evidence/packaged-smoke.json`。
4. **运行时验收**：`tools/p8/verify-install.mjs` 16/16，含 ASAR 哈希、4 个解包文件哈希与随包 Python 版本。
5. **20 个真实片源**：2882 cue，结构等价、时间轴零漂移（`test:real`）。
6. **P0 回归**：22/22，见 `docs/baseline/p0-gate-results.json`。
7. **回滚演练**：v2(ASAR) 卸载 → v1 安装包启动（title `视频工具箱 v1.15.4`）→ 卸载 v1 → 重装 v2(ASAR)；用户数据目录 373→373→373 保留。证据 `docs/gates/p8-rollback-check.json`，脚本 `installer/rollback-v2.ps1`。
8. **灰度**：`vt.cockpit.enabled` 默认 off，alpha 手工开启；beta/default 计划见 `docs/release/gray-release.md`。

## 偏差与限制

- 自研安装器已启用 ASAR：应用代码进 `app.asar`，外部进程/资源进 `app.asar.unpacked`；ASAR 本体哈希写入运行时清单并在启动时校验。
- 未在 Windows Sandbox/VM 内执行“干净 OS”验收：本机无 Windows Sandbox，Docker 为 Linux 引擎；用独立安装目录 + 剥离 PATH + `/NOPYTHON` 模拟无 Node/Python 环境。
- 旧 `calib:run` 保留为兼容门面（旧字幕页仍可用）；旧 TS 校准引擎已在 P0 退役，Cockpit 默认关闭时走旧门面，打开时走新作业链路。
- v1 安装包已放入 `dist/rollback/`（SHA `e22609...`），用 `31d771a` 基线重建，回滚脚本 `installer/rollback-v2.ps1` 已做 v2→v1→v2 演练。
- 真实 LLM key 未提供，P7 A/B 仍为 mock。
