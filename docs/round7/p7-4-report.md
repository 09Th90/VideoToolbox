# P7-4 真实工程拔插（7→6→7）报告

- 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 执行时间：2026-11-29（UTC+8）
- 范围：本阶段唯一动真实工程目录的操作；仅拔插 `src/renderer/src/features/edit`，不碰其他 feature、不改 `package.json` 既有脚本、不改冻结引擎/服务。
- 所有数字来自实跑 sidecar / 日志 / 独立指纹复核，red 如实记录，未改阈值、未跳过断言。

## 1. 改动文件

| 文件 | 形态 | 行数 | 说明 |
|---|---|---|---|
| `tools/editor/editor-plug-test.mjs` | 在 P7-3 副本脚本上扩展真实模式 | **587** | 新增 `--real` / `VT_PLUG_REAL=1` 模式；抽出 `copyDirSync` 手工递归拷贝；备份→校验→删除→恢复→复核全链路 + journal；临时/真实两模式共用清单生成、相位断言、收口代码 |
| `tools/editor/editor-plug-check.js` | 未改（P7-3 产物） | 178 | 轻量 Electron 检查器，两模式复用 |

未改动 `electron-live-check.js`、`electron-editor-check.js`、`lib/electron-harness.js`、`lib/harness.mjs`、`src/**`、Python 生产文件、`package.json`（mtime 15:48:58，P7-2 时段）。

### 1.1 模式开关与默认语义

- 真实模式命令：`node tools/editor/editor-plug-test.mjs --real`（或 `VT_PLUG_REAL=1`）。
- 默认 `npm run test:editor:plug` **仍是 P7-3 已验证的临时副本模式**，语义未改；改造后已复跑副本回归（`p7-4-copy-regression2.log`）：nav 7/6/7、modules 197/181/197、清单 19/19 mismatch 0、`PASS red=0 exit=0`。

### 1.2 收口口径（与 P7-2/P7-3 同口径）

失败汇总 `RED: <id> <原因>` 并非零退出；成功 `PASS red=0 exit=0`。真实模式失败时额外打印备份绝对路径并保留备份，不重试破坏性操作。

## 2. 跨卷安全与一处环境缺陷处置

### 2.1 备份顺序（禁止先删后复制）

1. 拔插前进程占用检查：`electron.exe / python.exe / pythonw.exe` 必须为 0（`node.exe` 仅记录观察，不阻断）；
2. 先把 `features/edit` 复制到 `%TEMP%\vt-edit-backup-<ts>\edit`；
3. 对备份逐文件 sha256/size 与原目录全量比对，**全一致**才删除原目录；
4. 恢复时从备份复制回原目录 → sha256/size 全量比对；不一致再复制一次并复核（最多 2 次尝试）；仍不一致：标红、打印备份绝对路径、保留备份、不重试破坏性操作。

### 2.2 环境缺陷：递归 `cpSync` 确定性访问冲突（已绕开）

首次真实模式运行在备份复制阶段崩溃，退出码 `0xC0000005`（-1073741819）。Standalone 复现：Node v22.23.2 上 `fs.cpSync(src, dst, { recursive: true })` 对目录树**同卷/跨卷均确定性 AV**，单文件 `cpSync` 正常。崩溃发生在删除原目录之前，事后复核真实目录与拔插前指纹 **IDENTICAL**，未受损。

处置：脚本内不再使用递归 `cpSync`，改用 `copyDirSync`（`mkdirSync` + `copyFileSync` 逐文件拷贝，`editor-plug-test.mjs` L152-176）；手工拷贝跨卷实测 19 文件、mismatch 0、exit 0。副本搭建、备份、恢复三处拷贝均走该 helper。

## 3. 备份与 journal（保留，未清理）

- 备份绝对路径：`C:\Users\LENOVO\AppData\Local\Temp\vt-edit-backup-gH2oid`
- 备份 edit：`C:\Users\LENOVO\AppData\Local\Temp\vt-edit-backup-gH2oid\edit`
- 备份体积：**180,145 字节**，**19** 文件
- journal：`C:\Users\LENOVO\AppData\Local\Temp\vt-edit-backup-gH2oid\journal.json`

journal 阶段记录（崩溃后可人工按备份恢复）：

| 阶段 | 时间(UTC) | 结果 |
|---|---|---|
| pre-check | 09:28:11 | electron/python/pythonw = 0，node = 28（观察项） |
| backup-copied | 09:28:12 | 19 文件 / 180,145 字节 |
| backup-verified | 09:28:12 | 逐文件 sha256/size 全一致 |
| removing → removed | 09:28:36 | 原目录删除（备份已校验） |
| restore-attempt #1 | 09:28:58 | mismatch 0 |
| restored | 09:28:58 | verified=true，尝试 1 次 |
| finish | 09:29:22 | exitCode 0 |

## 4. 三态拔插断言（真实工程，7→6→7）

| 阶段 | build modules | 导航数 | `#page-edit` 文本 | 巡检逐页 | consoleErrors |
|---|---|---|---|---|---|
| baseline（在位） | **197** | **7**（首页/视频处理/视频库/字幕处理/字幕编辑/流水线/设置） | 在场，**640** 字 | 7 页全部激活非空 | 0 |
| without-edit（移出） | **181** | **6**（首页/视频处理/视频库/字幕处理/流水线/设置） | **缺席**（导航无「字幕编辑」） | 6 页全部激活非空 | 0 |
| restored（移回） | **197** | **7** | 在场，**640** 字 | 7 页全部激活非空 | 0 |

证据：`docs/round7/logs/p7-4-plug-real-evidence.json`；日志 `p7-4-plug-real.log`。

## 5. 清单与恢复校验

- 移出前清单：**19** 条（相对路径 + size + sha256）；移回后清单：**19** 条；**mismatch 0**。
- 脚本内恢复复核：`verified=true`，尝试 **1** 次，mismatch `[]`。
- 脚本外独立复核（PowerShell `Get-FileHash`，拔插前快照 `%TEMP%\p7-4-edit-before-manifest.json`）：真实目录 **IDENTICAL，19 文件 / 180,145 字节**，与拔插前逐文件 sha256/size 一致。
- 备份目录按计划保留；临时 `vt-edit-plug-*` 空槽位已回收。

## 6. 门禁实跑（日志 `docs/round7/logs/p7-4-*.log`）

| 门禁 | exit | 关键数字 |
|---|---|---|
| `test:editor:plug`（`--real`） | **0** | nav 7/6/7，modules 197/181/197，清单 19/19 mismatch 0，restore verified，`PASS red=0 exit=0` |
| `typecheck` | **0** | node + web 双 tsconfig 无错误 |
| `build` | **0** | main 41 + preload 4 + renderer 152 = **197** modules |
| `test:home` | **0** | 4/4 pass，0 fail |
| `test:blocks:scan` | **0** | violations **0** |
| `test:ipc` | **0** | 12/12 pass，0 fail |
| `test:editor:unit` | **0** | 53/53 pass，0 fail |
| `test:editor:python` | **0** | 31/31 pass，0 fail |
| `test:editor:electron` | **0** | 13 项检查全 pass，**red 0**；consoleErrors real 0，problems 0 |

### 6.1 最终工程可用性（单独结论）

真实工程在拔插恢复后 `npm run build` **绿**（exit 0，197 modules），`test:editor:electron` 全流程 13 项 pass / red 0 —— **真实工程已恢复可用**。

### 6.2 回归证据（本轮 electron sidecar 刷新）

- 2000 cue 性能：frames 496 / elapsed 3003ms / **avgFps 165.19** / **p95 6.2ms** / **max 6.3ms**（≥55fps、p95 ≤20ms 满足）。
- 四角特写（live 态，`playerReady/hostRect/stageVars` 均 true，整窗 2360×1458）：

| 角 | 裁剪(物理 px) | 放大 | 唯一颜色数 | 纯色 |
|---|---|---|---|---|
| tl | 16×16 | 320×320 | 2 | false |
| tr | 16×16 | 320×320 | 2 | false |
| bl | 16×16 | 320×320 | 13 | false |
| br | 16×16 | 320×320 | 2 | false |

- 7 页巡检：7 页全部激活、`display=flex`、内容高 689；`newConsoleErrors=0`，`pagesCssTouched=false`（未改 `pages.css`，无共用类塌陷）。

## 7. 进程残留（`p7-4-residual-probe.json`）

| 进程 | 数量 |
|---|---|
| electron.exe | **0** |
| python.exe | **0** |
| pythonw.exe | **0** |

## 8. 硬边界自检

- 冻结引擎/服务（`subtitle_editor_core.py`、`subtitle_editor_media.py`、`calib_core/**`、`_media_service.py`、`agent_cli.py` 注册面）零改动；学习库零写入；全程离线；未新增 IPC 通道；P6 已验收 live/rect/shield 未动；未启 I6。
- 拔插精度只动真实工程内 `features/edit`；其余 feature 目录未触碰。
- `src/` 最新 mtime 15:17–15:18（P7-1 时段），P7-4 期间 `src/` 无文件改动；`package.json` 未改。

## 9. 产物与日志清单

- 报告：`docs/round7/p7-4-report.md`
- 拔插证据：`docs/round7/logs/p7-4-plug-real-evidence.json`
- 拔插日志：`docs/round7/logs/p7-4-plug-real.log`
- 副本回归：`p7-4-copy-regression.log`、`p7-4-copy-regression2.log`
- 门禁日志：`p7-4-typecheck.log`、`p7-4-build.log`、`p7-4-test-home.log`、`p7-4-test-blocks-scan.log`、`p7-4-test-ipc.log`、`p7-4-test-editor-unit.log`、`p7-4-test-editor-python.log`、`p7-4-test-editor-electron.log`
- 门禁汇总：`p7-4-gate-summary.json`；残留探针：`p7-4-residual-probe.json`
- 保留备份：`C:\Users\LENOVO\AppData\Local\Temp\vt-edit-backup-gH2oid`（含 `edit/` 与 `journal.json`）
