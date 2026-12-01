# P7-3 临时副本拔插（7→6→7）报告

- 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 执行时间：2026-11-29（UTC+8）
- 范围：仅 `tools/editor/**` 测试侧新增/实装；`src/**` 业务代码、Python 生产侧、冻结引擎/服务零改动。拔插精度只动副本内 `src/renderer/src/features/edit`，对真实工程目录只读。
- 所有数字均来自实跑 sidecar / 日志，red 如实记录；未改阈值、未跳过断言。

## 1. 改动文件

| 文件 | 形态 | 行数 | 说明 |
|---|---|---|---|
| `tools/editor/editor-plug-test.mjs` | 骨架实装（原 1047B `NOT IMPLEMENTED` exit 1） | 379 | 副本编排：复制 → junction → 三态 build/检查 → sha256 全量比对 → try/finally 恢复 |
| `tools/editor/editor-plug-check.js` | 新增轻量 Electron 检查器 | 178 | 按 env 期望 edit 在位/缺席，断言导航数、`#page-edit` 在场/非空、逐导航激活、consoleErrors=0 |

未改动 `electron-live-check.js`、`electron-editor-check.js`、`lib/electron-harness.js`、`lib/harness.mjs` 及任何 `src/`、Python 生产文件。

### 1.1 退出码口径（与 editor-check 同口径）

- `red(id, reason)` 汇总失败项并打印 `RED: <id> <原因>`：`editor-plug-test.mjs` L71-74。
- 收尾：`failures.length > 0` → 逐条 `RED:` 行 + `process.exit(1)`（L366-370）；否则 `PASS red=0 exit=0` + `process.exit(0)`（L373-379）。
- 负向 exit 链路已在 P7-2 验证（`docs/round7/logs/p7-2-negative-exit.log`：`RED:` 行 + exit 1）；本脚本复用同一汇总/退出结构，本轮正向跑绿。

## 2. 临时副本与 junction

- 副本根：`C:\Users\LENOVO\AppData\Local\Temp\vt-edit-plug-beqXDk\app`（脚本结束后已在 finally 中 `rmSync` 清理；证据先落 `p7-3-plug-evidence.json`）。
- 副本体积：**5,636,127 字节**（遍历统计，跳过 junction 目标，不含真实 `node_modules`）。
- 依赖联接：`fs.symlinkSync(真实 node_modules, 副本 node_modules, 'junction')`（`editor-plug-test.mjs` L107），**未执行 `npm i`**（离线）。
- 复制排除项：`node_modules`、`out`、`dist`、`.git`、`docs`、`data`、`logs`、`config.local.json`（L46、L100-105）。
- 降级：**未降级**。副本内三态 build 均成功（junction 解析依赖正常），未走「原地移出+备份」兜底路径；`degraded=false`，`degradationReason=null`。

## 3. 三态拔插断言（7→6→7）

数据源：副本内 `feature-registry.ts` 的 `import.meta.glob` 自动发现；移出 `features/edit` 后其 manifest 与页面 loader 一并缺席，构建不报缺失。

| 阶段 | build modules | 导航数 | 导航 labels | `#page-edit` | 巡检逐页 | consoleErrors |
|---|---|---|---|---|---|---|
| baseline（在位） | **197** | **7** | 首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置 | 在场，文本 **640** 字 | 7 页全部激活非空（home 1061 / download 771 / library 592 / subtitle 1588 / edit 640 / pipeline 552 / settings 4004） | 0 |
| without-edit（移出） | **181** | **6** | 首页 / 视频处理 / 视频库 / 字幕处理 / 流水线 / 设置 | **缺席**（导航无「字幕编辑」） | 6 页全部激活非空 | 0 |
| restored（移回） | **197** | **7** | 首页 / 视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置 | 在场，文本 **640** 字 | 7 页全部激活非空 | 0 |

- 导航断言：baseline 7、without = 7−1 = 6、restored = 7，三者一致；edit 在位时巡检必须激活 `#page-edit` 且文本 ≥20，缺席时导航与页面均不得残留。
- 证据：`docs/round7/logs/p7-3-plug-evidence.json`（`phases[*].check` 含原始 navLabels / visited / consoleErrors）；日志 `p7-3-plug-2026-11-29T09-07-45-248Z.log`、`p7-3-plug.log`。

## 4. sha256 全量清单比对

- 清单在**移出前**于副本内生成（`hashDir`，L147-170）：每条含相对路径 + `size` + `sha256`（大写 hex），按相对路径排序。
- 移回后重新清单并全量比对（`manifestDiff`，L172-190）：缺失 / size 不符 / sha256 变更 / 新增，任一即记 mismatch。
- 结果：**移出前 19 条，移回后 19 条，mismatch 0**。
- 清单覆盖 `features/edit` 全部 19 个文件：`api.ts`、`feature.json`、`index.ts`、`model.ts`、`page.tsx`、`README.md`、`types.ts`、`components/` 8 个、`hooks/` 3 个、`styles/edit.css`。

## 5. 门禁实跑结果（日志 `docs/round7/logs/p7-3-*.log`）

| 门禁 | 退出码 | 关键数字 |
|---|---|---|
| `test:editor:plug` | **0** | 导航 7/6/7，modules 197/181/197，清单 19/19 mismatch 0，consoleErrors 0，`PASS red=0 exit=0` |
| `typecheck` | **0** | node + web 双 tsconfig `--noEmit` 无错误 |
| `build` | **0** | main 41 + preload 4 + renderer 152 = **197** modules transformed |
| `test:home` | **0** | 4/4 pass，0 fail |
| `test:blocks:scan` | **0** | violations **0**，files 0 |
| `test:ipc` | **0** | 12/12 pass，0 fail |
| `test:editor:unit` | **0** | 53/53 pass，0 fail（927ms） |
| `test:editor:python` | **0** | 31/31 pass，0 fail（68.9s） |
| `test:editor:electron` | **0** | 全流程 sidecar 全 pass；见 §6 性能/四角/巡检数字 |
| `test:transparent` | **0** | 7 页透明态巡检 `consoleErrors=0`，problems 空 |

汇总：`p7-3-gate-summary-a.json`、`p7-3-gate-summary-b.json`。

### 5.1 进程残留（`p7-3-residual-probe.json`）

| 进程 | 数量 |
|---|---|
| electron.exe | **0** |
| python.exe | **0** |
| pythonw.exe | **0** |

## 6. 回归证据（本轮 `test:editor:electron` 复跑刷新，sidecar `p7-2-editor-check-sidecar.json`）

### 6.1 2000 cue 性能（`8-perf-2000` pass）

| frames | elapsedMs | avgFps | p95Ms | maxMs |
|---|---|---|---|---|
| 496 | 3002 | **165.25** | **6.2** | **6.3** |

口径：≥55fps、p95 ≤20ms 均满足。

### 6.2 四角特写（`4-corner-crops` pass，live 态，洞内见 mpv）

`liveState`：`playerReady=true`、`hostRect=true`、`stageVars=true`；整窗截图 `imageSize=[2360,1458]`（dpr=2）。

| 角 | 裁剪尺寸（物理 px） | 放大尺寸 | 唯一颜色数 | 纯色 |
|---|---|---|---|---|
| tl | 16×16 | 320×320 | **2** | false |
| tr | 16×16 | 320×320 | **2** | false |
| bl | 16×16 | 320×320 | **13** | false |
| br | 16×16 | 320×320 | **2** | false |

四角均非纯色，裁自 live 播放态（非空态）。

### 6.3 7 页巡检（`5-page-inspection` pass）

7 页全部激活、`display=flex`、内容高度 689；`newConsoleErrors=0`，**`pagesCssTouched=false`**——本轮未改 `pages.css`，巡检逐页计算样式（bg/color/height/display）无塌陷，可佐证裁剪/拔插未误删共用类。

### 6.4 并存证据：旧脚本 `electron-live-check.js` 仍可跑

- 最近一次 dpr2real sidecar：**`p6-live-p7-2-live-dpr2real.json`**（日志 `p7-2-live-dpr2real.log`）。
- 18 个检查项：**17 pass / 1 red**；配对 dpr1 sidecar `p6-live-p7-2-live-dpr1.json` 另有 **1 red**。
- 两条遗留 red 均为 `speed-ratio`：旧编排读取倍速位置时 `d1Ms=0` → `ratio=null`，属 **P6 旧编排 EOF/时序遗留**，非本轮回归；新编排 `electron-editor-check.js` 的 `7-live-controls`（暂停漂移/逐帧/倍速比）已 pass。该旧脚本本轮未改，保留现状。

## 7. 硬边界自检

- 未改冻结引擎/服务：`subtitle_editor_core.py`、`subtitle_editor_media.py`、`calib_core/**`、`_media_service.py`、`agent_cli.py` 注册面零改动。
- 未写学习库；全程离线，未 `npm i`；未新增 IPC 通道；P6 已验收的 live/rect/shield 与 P7-1 退役结果未动；未启 I6。
- 真实工程只读：三态移动/重命名/哈希全部发生在 `%TEMP%` 副本内；finally 无条件恢复副本并重建正常版本后清理临时目录。
- `src/` 最近修改时间为 15:17–15:18（P7-1/P7-2 时段），P7-3 期间 `src/` 无文件改动。

## 8. 产物与日志清单

- 报告：`docs/round7/p7-3-report.md`
- 拔插证据：`docs/round7/logs/p7-3-plug-evidence.json`
- 拔插日志：`docs/round7/logs/p7-3-plug-2026-11-29T09-07-45-248Z.log`、`p7-3-plug.log`
- 门禁日志：`p7-3-typecheck.log`、`p7-3-build.log`、`p7-3-test-home.log`、`p7-3-test-blocks-scan.log`、`p7-3-test-ipc.log`、`p7-3-test-editor-unit.log`、`p7-3-test-editor-python.log`、`p7-3-test-editor-electron.log`、`p7-3-test-transparent.log`
- 门禁汇总：`p7-3-gate-summary-a.json`、`p7-3-gate-summary-b.json`
- 残留探针：`p7-3-residual-probe.json`
- 临时副本/备份：脚本结束后已清理；路径与体积见 §2 与 evidence JSON。
