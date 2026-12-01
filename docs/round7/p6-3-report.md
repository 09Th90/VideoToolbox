# P6-3 播放状态 / 控制 / 三方同步 — 回执报告

- 日期：2026-11-29
- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（Python 生产根未改）
- 上游契约：P6-2（`resolvePlayerApi` / `getPlayerControls` / `closeWindowNow`，见 `docs/round7/p6-2-report.md`）
- 范围：编辑页播放器会话状态机、命令接线、当前 cue 三方同源同步、UI 状态露出；不改冻结引擎 / 服务，不新增 I5 业务通道，不跑真实外网，不碰真实 `features/edit` 目录，不开始 P7/I6。

## 1. 改动文件清单

| 文件 | 当前行数 | 基线 | 净增 | 关键锚点（行号） |
| --- | ---: | ---: | ---: | --- |
| `src/renderer/src/features/edit/hooks/useEditorWorkspace.ts` | 1351 | 963 | +388 | 常量与纯辅助 L66–127；`playerStatus` 等会话状态 L200–235；`applyPlayerState` L336；状态帧订阅 L387；`resetPlayerSession` L396；videoPath 生命周期 L417；卸载定时器收口 L485；`durationMs` 合并 L687；`seek` L696；`stepFrame`/`localStep` L720–758；`playPause` L760；`setSpeed` L798；`reportVideoRect` L819；`closeVideo` L929 |
| `src/renderer/src/features/edit/components/Toolbar.tsx` | 100 | 未盘点 | — | 冻结倍速集合 `PLAYER_SPEEDS`；播放键图标 / aria-label 随 `playing`；倍速 Combo 绑 `workspace.speed` 并下发 `setSpeed` |
| `src/renderer/src/features/edit/components/StatusBar.tsx` | 42 | 未盘点 | — | 露出 `playerStatus` / `speed` / `fps` / `aspect`；`failed`/`unavailable` 时露出 `playerError` 摘要（截断 40 字） |
| `src/renderer/src/features/edit/components/Timeline.tsx` | 653 | 647 | +6 | 新增 `currentIndex` prop；当前 cue accent 虚线描边，选中态优先（实线 + 实心） |
| `src/renderer/src/features/edit/components/CueTable.tsx` | 184 | 170 | +14 | 新增 `currentIndex` prop；当前行左侧 accent 条 + 背景（内联样式，未改 `edit.css`） |
| `src/renderer/src/features/edit/page.tsx` | 200 | 190 | +10 | 单一 `currentIndex` memo；下发 Timeline / CueTable；`currentCue` 由其派生供 overlay / PropsPanel；未就绪时宿主显示状态文案 |
| `tools/editor/overlay-model.test.ts`（新增） | 194 | — | 194 | 7 例：indexAtMs 边界、倍速钳制、首帧判定、防回跳窗口、step 瞬变窗口、状态文案、terminate 定时器收口 |
| `tools/editor/electron-edit-smoke.js`（新增） | 124 | — | 124 | 编辑页 Electron 冒烟：进页装配、idle 状态、1× 倍速、无视频不渲染 overlay、无视频点播放不乐观翻转、consoleErrors=0 |

未触碰：`SubtitleOverlay.tsx`、`edit.css`、`model.ts`、`src/shared`、`src/main`、`api.ts`、任何 Python 文件、`package.json`、`feature.json`。

## 2. playerStatus 状态机表

| 状态 | 进入条件 | 退出 / 迁移 | UI 表现 | 禁止行为（口径） |
| --- | --- | --- | --- | --- |
| `idle` | 初始；`closeVideo` / videoPath 清空 | 选文件 → `loading` | 状态栏「未打开视频」；宿主空态；无 overlay | 不显示播放头前进；不挂播放命令 |
| `loading` | 桥校验通过后，`load` 命令受理前 / 首帧到达前 | 真实首帧 → `ready`；`load` 拒绝 / 异常 → `failed`；桥缺失不进此态 | 宿主「播放器加载中…」；播放键点击给如实提示 | 不伪造 ready；时间轴 / 表格 / 播放头不自走 |
| `ready` | `load` 受理成功且收到真实首帧（`durationMs>0` 或 `positionMs>=0`）；或 400ms 兜底放行（见偏差 D1） | 换源 → `loading`；关闭 → `idle`；运行期失败 → `failed` | 播放键可下发 play/pause；倍速可下发；状态栏「就绪」+ fps / 比例 | UI 翻转只能由命令成功或 `state` 帧驱动 |
| `failed` | `load` 命令 `ok=false`；命令抛异常；加载超时类错误 | 换源 → `loading`；关闭 → `idle` | 状态栏「播放失败」+ 错误摘要；宿主显示 `playerError` | 不允许进入 `ready`；播放 / 倍速 / 步进命令被如实拒绝 |
| `unavailable` | `resolvePlayerApi(api)` 为空或 `getPlayerControls()` 为空（桥缺失） | 换源（桥恢复后）→ `loading`；关闭 → `idle` | 状态栏「播放器桥不可用」+ 错误摘要 | 不伪造 ready；本地字幕编辑仍可用 |

首帧判定纯函数 `firstFrameArrived(payload)`：`durationMs>0` 或 `positionMs>=0` 才算；daemon 换媒体先发的清零帧（`durationMs=0` / `positionMs=-1`）不算首帧，不能据此置 ready（单测 `firstFrameArrived` 覆盖）。

## 3. 命令接线口径

| 命令 | 本地动作 | 下发命令 | 成功 / 失败口径 | 时序保护 |
| --- | --- | --- | --- | --- |
| `seek(ms)` | 本地播放头立即落地（钳制到 duration） | 33ms 合并防抖后 `seek { ms, exact: true }`；仅 `ready` 且桥在时下发 | 命令 `!ok` / 异常写 err 日志，本地播放头不回退 | seek 后 250ms 内且未播放，忽略迟到 `position` 帧（防回跳）；`isLatePosition` |
| `stepFrame(n)` | `ready`：不下发前不改本地；非 ready：本地帧步进（fps 未知按 30fps 缺省） | `ready` 时 `step { n }` | 命令失败 / 异常 → 退回本地帧步进 + warn 日志 | step 后 150ms 内忽略 `pause` 瞬变；`isStepTransient` |
| `playPause()` | 不做乐观翻转 | `ready` 时按目标态发 `play` / `pause` | **命令 `ok` 才翻 `playing`**；失败保持原态 + err 日志；`loading`/`failed`/`unavailable`/无视频分别如实提示 | `state` 帧 `pause` 同步 `playing`，受 step 瞬变窗口保护 |
| `setSpeed(rate)` | 未 ready 不改倍速态 | 仅 `ready` 时 `speed { rate }`；集合钳制 `0.5/1/1.5/2`，非法归一 1 | 命令 `ok` 才写 `speed`；失败 err 日志；未 ready warn 提示 | — |
| `state` 帧 | `fps`（>0 取值，否则 null）、`aspect`（>0 取值，否则 null）、`durationMs`（≥0）、`pause`、`positionMs` 各自独立更新 | — | 帧只做增量落地，不触发 ready 伪造 | position 防回跳窗口；pause step 瞬变窗口 |
| `closeVideo()` | 清波形 / 清会话 |  best-effort `close` 命令（异常静默） | 生命周期 effect 复位到 `idle` | 在途 `load` 异步结果由 session 代际作废 |

`durationMs`：有真实媒体时长（`playerDurationMs>0`）时以 player duration 为准；无视频退回波形时长 / SRT 尾端 +5000ms。`fps` 用于帧步进与时间码；缺失退回 30fps。

## 4. 三方同步口径（同一 `indexAtMs` 同源）

- 唯一调用点：`page.tsx` `currentIndex = indexAtMs(workspace.cues, workspace.positionMs)`；`currentCue` 由 `currentIndex` 派生。
- 四个消费点全部消费这一个 `currentIndex`：
  1. `Timeline`：`currentIndex` prop，当前 cue accent 虚线描边；
  2. `CueTable`：`currentIndex` prop，当前行左侧 accent 条 + 背景；
  3. `SubtitleOverlay`：`cue={currentCue}`（本包只接 props，渲染结构 P6-4 改）；
  4. `PropsPanel`：`currentCue={currentCue}`。
- 未另写第二套命中函数；边界闭区间口径沿用 `model.ts indexAtMs`（单测覆盖 1000/2000/2500/3000/4000/4001 / 空表）。

## 5. 定时器复核（主模型点名偏差项）

### 5.1 渲染层（hook 内 ref 定时器，卸载 / 收口路径）

| 定时器 | 用途 | 清理点 |
| --- | --- | --- |
| `seekTimerRef`（33ms） | seek 命令合并防抖 | 下次 seek 覆盖；卸载 effect 清空 |
| `watchdogRef`（400ms） | 首帧兜底看门狗 | 首帧到达 `clearWatchdog`；生命周期 effect 清理；卸载 effect 清空 |
| step 瞬变 / seek 防回跳 | 仅时间戳，不挂定时器 | — |

卸载收口 effect（hook L485）：`seekTimerRef` / `watchdogRef` 均 `clearTimeout` 后置空；生命周期 effect cleanup 作废在途 `load` 并清看门狗。

### 5.2 守护进程层（可观测断言）

`overlay-model.test.ts` 第 7 例：fake transport 完成 spawn → ready → 在途 `pause` 命令（waiter 定时器挂上后回响应）→ `terminate`，用 `process.getActiveResourcesInfo()` 快照 `Timeout` 句柄数，断言 `afterTerminate <= beforeTerminate`（只允许持平，不得新增残留）；二次 `terminate` 幂等同样断言。结果见 `docs/round7/logs/p6-3-overlay-model-test.log`。

### 5.3 冒烟后进程残留

Electron 冒烟结束后复核：`electron` / `mpv` / `python` 进程数均为 0（见 §7）。

## 6. 门禁结果（全部实跑，日志落 `docs/round7/logs/`）

| 门禁 | 命令 | exit | 数字 | 日志 |
| --- | --- | ---: | --- | --- |
| 类型检查 | `npm run typecheck` | 0 | node + web 均 0 错误 | `p6-3-typecheck.log` |
| 生产构建 | `npm run build` | 0 | 153 modules transformed，built in 3.04s | `p6-3-build.log` |
| daemon 回归 | `node --import tsx --test tools/editor/player-daemon.test.ts` | 0 | 26 tests / 26 pass / 0 fail | `p6-3-player-daemon-test.log` |
| 编辑服务回归 | `node --import tsx --test tools/editor/editor-service.test.ts` | 0 | 15 tests / 15 pass / 0 fail | `p6-3-editor-service-test.log` |
| 新增单测 | `node --import tsx --test tools/editor/overlay-model.test.ts` | 0 | 7 tests / 7 pass / 0 fail | `p6-3-overlay-model-test.log` |
| Python 链路回归 | `node --import tsx --test tools/editor/python.test.ts` | 0 | 31 tests / 31 pass / 0 fail | 汇总 `p6-3-all-editor-tests.log` |
| editor 全量 | `node --import tsx --test tools/editor/*.test.ts` | 0 | 79 tests / 79 pass / 0 fail | `p6-3-all-editor-tests.log` |
| 阻断规则扫描 | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-3-blocks-scan.log` |
| IPC 契约 | `npm run test:ipc` | 0 | 12 tests / 12 pass；preload 30 通道白名单不变 | `p6-3-test-ipc.log` |
| 注册表回归 | `node --import tsx --test tools/home/home-contract.test.ts` | 0 | 4 tests / 4 pass | （控制台，未单独落盘） |
| Electron 编辑页冒烟 | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；consoleErrors=0；`overlayPresent=false`；`flippedAfterWarn=false`；倍速 `1×`；状态栏「播放器 未打开视频」 | `p6-3-electron-edit-smoke.log` |
| 进程残留复核 | `Get-Process electron/mpv/python` | 0 | 0 残留 | 本报告 §5.3 |

冒烟页面实测回包：

```json
{
  "statusText": "视频：未打开　|　字幕：未打开　|　0 条 / 0 字　|　缩放 100px/s　|　播放器 未打开视频00:00.000 / 00:05.000",
  "playLabel": "播放（空格）",
  "speedText": "1×",
  "overlayPresent": false,
  "flippedAfterWarn": false
}
```

## 7. 测试数字汇总

| 套件 | 既有 / 新增 | tests | pass | fail |
| --- | --- | ---: | ---: | ---: |
| player-daemon.test.ts | 既有回归 | 26 | 26 | 0 |
| editor-service.test.ts | 既有回归 | 15 | 15 | 0 |
| python.test.ts | 既有回归 | 31 | 31 | 0 |
| overlay-model.test.ts | **本包新增** | 7 | 7 | 0 |
| editor 全量合计 | — | 79 | 79 | 0 |
| home-contract.test.ts | 既有回归 | 4 | 4 | 0 |
| IPC 契约 | 既有回归 | 12 | 12 | 0 |

新增 7 例明细：indexAtMs 闭区间边界 1；倍速钳制 1；首帧判定（含清零帧反例）1；防回跳窗口 1；step 瞬变窗口 1；状态文案 1；terminate 定时器收口 1。

## 8. 偏差与风险清单

| 编号 | 偏差 / 风险 | 口径与现状 | 缓解 / 后续 |
| --- | --- | --- | --- |
| D1 | 400ms 首帧兜底放行 | `load` 受理成功但属性帧延迟时，看门狗 400ms 后把 `loading` 置 `ready`；此时 `playing=false`，播放头不自行前进，等真实 `position` 帧驱动。与「不伪造 ready」的边界：兜底只在命令已受理成功后触发；`load` 失败 / 桥缺失仍只能到 `failed`/`unavailable`。 | P6-4/P6-5 真实媒体冒烟复核首帧时序；若实测兜底频繁触发，再收紧为超时 `failed`。 |
| D2 | 渲染层定时器未在 Node 单测中断言句柄数 | 33ms seek 防抖 / 400ms 看门狗为 React effect 内 ref 定时器，无 React 测试宿主；收口路径由代码审查 + 卸载 effect 保证；守护进程层定时器残留已用 `getActiveResourcesInfo()` 实测断言。 | 后续若引入组件测试宿主，补 effect 卸载句柄断言。 |
| D3 | 宿主几何未在本包巡检 | `reportVideoRect` 边界已暴露，但 rAF 巡检 hook 属 P6-4；daemon 侧 `pendingRect` 缓存兜底，ready 时先 flush rect 再 settle（P6-2 已保证，渲染层不重复排队）。 | P6-4 `usePlayerRect.ts` 接入巡检与上报。 |
| D4 | 真实媒体链路未在本包实跑 | 冒烟只覆盖空态装配；play/pause/seek/step/speed 的真实帧往返未接真实视频（禁跑真实外网 / 真实媒体不在本包范围）。命令成功才翻 UI 的口径由状态机代码 + 单测辅助函数保证。 | P6-5 Electron 真实媒体冒烟复核命令往返与 fps / p95 指标。 |
| D5 | 当前行高亮样式走内联样式 | `edit.css` 本包禁改，当前行背景 / accent 条用内联 `style` 落地；未新增 CSS 类规则。 | P6-4 如需主题化，再评估迁回 CSS 类。 |
| D6 | `playerDurationMs` 未返回时 duration 退回 SRT / 波形 | 无媒体或媒体时长帧未到时，时间轴跨度按 SRT 尾端 +5000ms / 波形时长兜底；不会出现负跨度。 | — |

## 9. 仍是 P6-4 才接的行为（本包未做）

- `usePlayerRect.ts` rAF 巡检：host 几何 → CSS×dpr → `playerRect` 上报；rect 变动差量比对。
- overlay 渲染结构：内容区几何、1px 内框 + 8px 四角补片、字号按内容区高度 px、安全边距；overlay 当前仅接 `cue`/`style` props。
- 脏退出保护：`beforeunload` + 替换字幕前确认；`dirty`/`styleDirty` 现有状态未接退出拦截。
- 宿主空态 / 加载态 / 失败态画面的完整排版（本包仅复用 `ed-wave-progress` 显示一行状态文案）。
- 波形服务与播放器时长 / 播放头的进一步联动。
- 真实媒体帧往返的 UI 验收（P6-5）。

## 10. 边界确认

- 未改 `SubtitleOverlay.tsx`、`edit.css`、`model.ts` 以外的样式；未碰 `src/shared`、`src/main`、`api.ts`、Python 文件、`package.json`、`feature.json`。
- 未新增 I5 业务通道；复用 P6-2 既有 `player.command` / `player.rect` / `player:state` 平面。
- 未跑真实外网；冒烟使用临时 `userData` / `VT_DATA_ROOT`，结束后清理。
- 未开始 P7 / I6；P6-4、P6-5 待主模型终审后按指令推进。
