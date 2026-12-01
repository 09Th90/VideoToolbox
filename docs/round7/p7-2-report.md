# P7-2 测试挂载 + 编辑器全流程检查 报告（复审版）

- 工程根：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 执行时间：2026-11-29（UTC+8）
- 冻结约束：P6 已验收的 live/rect/shield 生产代码冻结，`src/**` 业务逻辑未改；本包仅改动 `package.json`、`tools/editor/**`、`docs/round7/**`。本轮未改任何 css（`pages.css` mtime 15:17:33，属 P7-1；15:49 后 `src/` 无文件改动）。
- 所有数字均来自实跑 sidecar / 日志；red 如实记录，未改阈值、未跳过。

## 1. package.json 新增 5 个脚本（只增不改，既有脚本未动）

```json
"test:editor:python": "node --import tsx --test tools/editor/python.test.ts",
"test:editor:unit": "node --import tsx --test tools/editor/editor-service.test.ts tools/editor/player-daemon.test.ts tools/editor/overlay-model.test.ts",
"test:editor:electron": "npm run build && electron tools/editor/electron-editor-check.js",
"test:editor:plug": "node tools/editor/editor-plug-test.mjs",
"test:transparent": "npm run build && electron tools/electron_transparent_check.js"
```

`test:editor:plug` 当前为骨架：打印 `NOT IMPLEMENTED (P7-3 实装)` 并 `process.exit(1)`，不做任何假断言；拔插三态逻辑在 P7-3 实装。

## 2. `will-prevent-unload` 五步判定（必须做 1）

临时探针（跑完已删，证据落 `docs/round7/logs/p7-2-unload-probe.json`）：起应用 → 开 SRT → 文本提交制造稳定 dirty → 主进程监听 `webContents.on('will-prevent-unload')` 计数 → 主进程 `win.close()` → CDP `Input.dispatchMouseEvent` 按按钮坐标真实点击（不用 DOM `.click()`）。

| 步骤 | 实测结果 |
|---|---|
| 3. 首次 `win.close()` | `will-prevent-unload` 触发 **1 次**；窗口 **存活**（destroyed=false）；ConfirmDialog 可见，标题 **「有未保存的改动」** |
| 4. CDP 点「取消」 | 按钮矩形 (815, 412.5, 56×32, 文本「取消」)；点击后 **存活**、弹窗 **消失**（modalOpen=false）、未销毁；`will-prevent-unload` 仍为 **1** 次 |
| 5. 再次 `win.close()` | `will-prevent-unload` 第 **2** 次触发；弹窗再现、存活；按钮矩形 (879, 412.5, 82×32, 文本「放弃改动」) |
| 5. CDP 点「放弃改动」 | 窗口 **销毁**（destroyed=true）；`will-prevent-unload` 停在 **2** 次（旁路 `__playerCloseBypass` 未触发第三次） |

**判定结论：产品侧 beforeunload 链路正常**——Electron 渲染层 `preventDefault()` 本身即可取消关闭，无需主进程额外拦截；先前 editor-check 的失败是**脚本时序 + DOM `.click()` 选择器**问题，非产品缺陷。已按探针口径修正正式脚本（主进程 `win.close()` + CDP 真实鼠标 + 触发次数断言），step9 转绿（见 §3）。

## 3. `electron-editor-check.js` 全流程 10 步结果

公共隔离 env / 对话框桩 / 快照 / 探针 / 等待 / 工具条 / 倍速 / rAF 基准 / 置顶截图 / console 收口 / **CDP 点击** 已抽到 `tools/editor/lib/electron-harness.js`，`electron-live-check.js` 与本脚本共用。每步独立 try/catch，失败记 red 但继续。

| 步骤 | 名称 | 状态 | 关键实测 |
|---|---|---|---|
| 1 | open-media | pass | fps=30, aspect=1.78, durationMs=10000, cueCount=3 |
| 2 | shift-split | pass | before=3, afterShift=3, dStart=100, dEnd=100, afterSplit=4 |
| 3 | insert-delete | pass | before=4, afterInsert=5, afterDelete=4 |
| 4 | undo-redo | pass | snapshot=4, undone=4, redone=3 |
| 5 | export-srt-ass | pass | srtBytes=163, srtBlocks=3, assBytes=747, assHeader=true, dialogueCount=2 |
| 6 | compose | pass | produced=3726842, sourceSize=3726252, bridgeOk=true |
| 7 | live-controls | pass | 见 §4 原始数字 |
| 8 | perf-2000 | pass | frames=496, elapsedMs=3005, avgFps=165.04, p95Ms=6.2, maxMs=6.5 |
| 9 | dirty-exit | **pass** | unloadFires=2；取消存活/弹窗消失；放弃销毁；见 §2 |
| 10 | residual | pass | 快照时刻 activeResources=6（PipeWrap×5, ProcessWrap×1），Timeouts=0 |

辅助巡检：`4-corner-crops` pass、`5-page-inspection` pass、`console-errors` pass（real=0, liveErrors=0）。

**总 red 数：0。**

### step9 正式脚本实测（sidecar `9-dirty-exit`）

- 取消子项：`ok=true, alive=true, modalClosed=true, unloadFires=1`，取消按钮 (815, 412.5, 56×32)。
- 放弃子项：`ok=true, closed=true, pendingClose=false, unloadFires=2`，放弃按钮 (879, 412.5, 82×32)。
- `will-prevent-unload` 共触发 2 次；放弃关闭后窗口销毁，无第三次触发。

## 4. 步进 / 倍速确定性测量原始数字

- **step**：确保暂停 → 读 `positionMs` → 发「下一帧」→ 轮询等 `player:state` 新帧（上限 150ms）→ 再读。
  - from=**667**，to=**700**，delta=**33** ms，fps=**30**，期望帧=**33.33** ms（±3ms，达标）。
- **speed**：重载样片复位播放头守 EOF；确认进入播放态后开 1s 窗；1× 读 d1 → 再重载 → 2× 读 d2。
  - d1=**967** ms（1×），d2=**1767** ms（2×），ratio=**1.83**，t0=700，t0b=1700。阈值 ≥1.4：**达标**。pauseDrift=0。

## 5. 撤销 / 重做断言与导出文件字节数

- 撤销：删 1 条后撤销，cue 数回到快照 4；逐条比对 start/end/text 与快照一致（mismatch=0）。
- 重做：重做回到删除后状态，条数=3。
- 导出：SRT **163 B** / 3 块 / 首条时码 `00:00:00,667 --> 00:00:12,100`；ASS **747 B** / 含 `[Script Info]` / `Dialogue:` 2 行 / `assBridgeOk=true`。
- 口径：ASS 无独立 UI 入口（冻结段未挂 export-ass 按钮），经宿主桥 `window.api.editSave({mode:'export-ass'})` 直调 `editor.save`；SRT 走属性面板「导出」真实模态。

## 6. 四角特写（舞台孔四角 8px，20× NEAREST 放大）

live 态确认：`liveState={playerReady:true, hostRect:true, stageVars:true}`（播放器就绪、宿主矩形与舞台变量在场，非空态）。宿主 `host={x:240, y:112.59375, w:648, h:181.40625, dpr:2}`；舞台孔 `stage={x:403, y:112.59375, w:322, h:181}`。

| 角 | 文件 | 放大后像素 | 裁剪物理尺寸 | 唯一颜色数 | 字节 | 物理矩形 | 纯色 |
|---|---|---|---|---|---|---|---|
| tl | `docs/round7/spike-shots/p7_corner_tl.png` | 320×320 | 16×16 | 2 | 1018 | [806, 225, 822, 241] | 否 |
| tr | `docs/round7/spike-shots/p7_corner_tr.png` | 320×320 | 16×16 | 2 | 1017 | [1434, 225, 1450, 241] | 否 |
| bl | `docs/round7/spike-shots/p7_corner_bl.png` | 320×320 | 16×16 | 13 | 1102 | [806, 571, 822, 587] | 否 |
| br | `docs/round7/spike-shots/p7_corner_br.png` | 320×320 | 16×16 | 2 | 1017 | [1434, 571, 1450, 587] | 否 |

四角唯一颜色数均 ≥2（非纯色），bl 角 13 色，可见 1px 内框与圆角补片过渡。像素尺寸已用 System.Drawing 复核为 320×320。

## 7. 7 页巡检结论 + consoleErrors + css 未塌陷依据

| 页面 | id | 文本长度 | 计算样式（bg / color / height / display） |
|---|---|---|---|
| 首页 | page-home | 1108 | rgb(23,24,27) / rgb(232,234,237) / 689 / flex |
| 视频处理 | page-download | 721 | rgb(23,24,27) / rgb(232,234,237) / 689 / flex |
| 视频库 | page-library | 592 | rgb(23,24,27) / rgb(232,234,237) / 689 / flex |
| 字幕处理 | page-subtitle | 1588 | rgb(23,24,27) / rgb(232,234,237) / 689 / flex |
| 字幕编辑 | page-edit | 1238 | rgba(0,0,0,0) / rgb(232,234,237) / 689 / flex |
| 流水线 | page-pipeline | 552 | rgb(23,24,27) / rgb(232,234,237) / 689 / flex |
| 设置 | page-settings | 3783 | rgb(23,24,27) / rgb(232,234,237) / 689 / flex |

7 页全部激活、`#page-edit` 在场；逐页计算样式 height=689、display=flex、文字色正常，无塌陷；巡检期间 `newConsoleErrors=0`。`pages.css` 本轮未改动（mtime 15:17:33，P7-1 遗留），计算样式一致说明 P7-1 裁剪未误删共用类。

## 8. 退出码规则（必须做 2）

- 规则：任何 step 非 pass（含辅助项 corner-crops / page-inspection / console-errors）→ 进程 `exit 1`，stdout 打 `RED: <step-id> <原因>` 汇总行；全 pass → `exit 0`。
- 实现位置（`tools/editor/electron-editor-check.js`）：`redCount()` / `syncExit()` 统计 red；`finish()` 遍历 reds 打印 `RED:` 行并 `app.exit(code)`；`win.once('closed')` 在销毁瞬间同步落盘 sidecar 并 `syncExit()`；`app.on('window-all-closed')` 以 `exitCode` 调 `app.exit(exitCode)`，覆盖主进程默认 0 退出。
- 负向证据：`P72_FORCE_RED=1` 注入一条合成 red 实跑，日志 `docs/round7/logs/p7-2-negative-exit.log`：
  - `RED: synthetic-force-red negative-test seam（验证 red → exit 1）`
  - `=== EDITOR CHECK FAIL red=1 exit=1 ===`，进程退出码 **1**。
- 正常跑（无 env）：`=== EDITOR CHECK PASS red=0 exit=0 ===`，退出码 **0**。

## 9. 五个新脚本退出码与关键数字

| 脚本 | exit | 关键数字 | 日志 |
|---|---|---|---|
| `test:editor:python` | 0 | tests 31 / pass 31 / fail 0 | `p7-2-editor-python.log` |
| `test:editor:unit` | 0 | tests 53 / pass 53 / fail 0（service 15 + daemon 26 + overlay 12） | `p7-2-editor-unit.log` |
| `test:editor:electron` | 0 | 13 项全 pass / red=0；wrapper 内含 `npm run build` | `p7-2-editor-electron.log` |
| `test:editor:plug` | **1** | 骨架未实装，`NOT IMPLEMENTED (P7-3 实装)`，无假断言 | `p7-2-editor-plug.log` |
| `test:transparent` | 0 | TRANSPARENT CHECK PASS，7 页，consoleErrors=0 | `p7-2-transparent.log` |

editor 单测 + python 合计 **84/84**。

## 10. 六项自审门禁（全部实跑）

| 门禁 | 结果 | 日志 |
|---|---|---|
| `npm run typecheck` | exit 0（node + web 两份 tsc 无 error） | `p7-2-typecheck.log` |
| `npm run build` | exit 0，renderer 152 modules，built in 2.47s | `p7-2-build.log` |
| `npm run test:home` | 4/4 pass，0 fail | `p7-2-test-home.log` |
| `npm run test:blocks:scan` | violations=0 | `p7-2-blocks-scan.log` |
| `npm run test:ipc` | 12/12 pass，0 fail | `p7-2-test-ipc.log` |
| editor 84 例 | unit 53/53 + python 31/31 = 84/84 | `p7-2-editor-unit.log` / `p7-2-editor-python.log` |

## 11. 进程残留

- 进程内快照（step10，关窗前）：activeResources 6（PipeWrap×5, ProcessWrap×1），Timeouts=0。
- 整机探针复核（全部 Electron 退出后）：`electron.exe=0, python.exe=0, pythonw.exe=0`，无残留。
- 探针结果：`docs/round7/logs/p7-2-residual-probe.json`。

## 12. 与 `electron-live-check.js` 并存跑通证据

公共模块抽取后旧脚本保留并复用 harness，两相位各跑一次：

| 相位 | sidecar | pass | red | 遗留 red |
|---|---|---|---|---|
| dpr2real | `docs/round7/logs/p6-live-p7-2-live-dpr2real.json` | 17 | 1 | `speed-ratio`（d1Ms=0, d2Ms=192, ratio=null） |
| dpr1 | `docs/round7/logs/p6-live-p7-2-live-dpr1.json` | 17 | 1 | `speed-ratio`（d1Ms=0, d2Ms=452, ratio=null） |

- 两条 `speed-ratio` red 为**旧编排 EOF 遗留**：旧脚本在 1× 测量窗内本地播放头未推进（d1Ms=0），撞 10s 夹具 EOF；`step-frame` 两相位均 pass（33ms）。新脚本已用确定性同步点修复（editor-check step7，ratio=1.83 ≥1.4）。**旧脚本已知 red，新脚本已修**；除该遗留外无新增 red。
- 日志：`p7-2-live-dpr2real.log`、`p7-2-live-dpr1.log`。

## 13. 产物与路径

- 报告：`docs/round7/p7-2-report.md`（本文件）
- editor-check sidecar：`docs/round7/logs/p7-2-editor-check-sidecar.json`
- unload 探针证据：`docs/round7/logs/p7-2-unload-probe.json`
- 负向退出码证据：`docs/round7/logs/p7-2-negative-exit.log`
- 四角裁剪探针 JSON：`docs/round7/logs/p7-2-corner-crops.json`
- 残留探针：`docs/round7/logs/p7-2-residual-probe.json`
- 公共 harness：`tools/editor/lib/electron-harness.js`
- 全流程入口：`tools/editor/electron-editor-check.js`
- 并存旧脚本：`tools/editor/electron-live-check.js`
- 拔插骨架：`tools/editor/editor-plug-test.mjs`（P7-3 实装）
