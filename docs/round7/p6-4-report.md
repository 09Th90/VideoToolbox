# P6-4 覆盖层交互 / 脏退出 — 回执报告

- 日期：2026-11-29
- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（Python 生产根未改）
- 上游：P6-3 状态机 / 命令接线已验收；P6-2 桥边界（`getPlayerControls` / `resolvePlayerApi` / `closeWindowNow`）沿用
- 范围：host 几何巡检与 shield 舞台、overlay 内容区重构（pos/scale 拖拽 + 8 向把手）、脏退出与替换字幕确认；不改冻结引擎 / 服务，不新增 I5 业务通道，不跑真实外网，不碰真实 `features/edit` 目录，不开始 P7/I6。

## 1. 改动文件清单

| 文件 | 当前行数 | 基线 | 净增 | 关键锚点 |
| --- | ---: | ---: | ---: | --- |
| `features/edit/hooks/usePlayerRect.ts`（新增） | 97 | — | 97 | rAF 巡检；CSS/dpr 差量才发 `playerRect`；非 live 发零矩形；写 `--stage-x/y/w/h`；不触发 React 重渲染 |
| `features/edit/model.ts` | 452 | 298 | +154 | `videoContentRect` L315；`alignmentAnchor` L341；`posFromDrag` L353；`scaleFromHandle` L391；`playResToContent` L423；`contentToPlayRes` L435；`SCALE_MIN/MAX_PERCENT`、`PLAY_RES_X/Y` |
| `features/edit/components/SubtitleOverlay.tsx` | 267 | 76 | +191 | letterbox 内容区；字号 `size×contentH/1080`；pos/scale 拖拽；8 向把手；rAF ~25Hz 预览、松手提交；把手 counter-scale |
| `features/edit/page.tsx` | 255 | 200 | +55 | `hostRef` + `usePlayerRect`；`.ed-shield` 四向遮罩 + `.ed-content` 包装 + `.ed-stage-frame` 内框与 4 补片；双击空白 play/pause；pointerdown 聚焦；丢弃确认 `Modal`；overlay 接 `aspect/selected/onStyleChange` |
| `features/edit/hooks/useEditorWorkspace.ts` | 1411 | 1351 | +60 | `requestDiscard/confirmDiscard/cancelDiscard` L511–527；`beforeunload` 拦截 L529–543；open/new/拖入字幕三处替换确认 L1000/1004/1027；接口暴露 L177–180、L1377–1380 |
| `features/edit/styles/edit.css` | 289 | 220 | +69 | shield 四向遮罩、content 包装、stage-frame 内框、4 圆角补片、overlay-text、8 把手（仅追加新规则，未改既有规则） |
| `tools/editor/overlay-model.test.ts` | 314 | 194 | +120 | 新增 5 例几何纯函数（见 §5） |
| `tools/editor/electron-edit-smoke.js` | 147 | 124 | +23 | 冒烟补 shield/content/frame/4 补片/变量零值断言 |

未触碰：`src/shared`、`src/main`、`api.ts`、Python 文件、`package.json`、`feature.json`；未新增 IPC 通道。

## 2. 几何口径（与 P6-5 验收对齐）

### 2.1 内容区 letterbox（`videoContentRect`）

- 输入：host CSS px 矩形 + state 帧 `aspect`；`aspect<=0` 或宿主高为 0 时填满 host。
- 宽屏视频：宽度撑满 host，高度 = 宽 / aspect，上下居中；竖屏视频：高度撑满，宽度 = 高 × aspect，左右居中。
- **不加物理 bleed**：rect 仍精确 `round(CSS×dpr)`（换算在主进程 `physicalRectOf`，本包不复制）；内容区坐标全部整数 CSS px。

### 2.2 字号与位置

- 字号：`fontPx = round(style.size × content.h / 1080)`（PlayResY=1080），修旧版 1.56px 固定字号缺陷；纵向缩放由 `scale_y/100` 变换承担。
- 边距：`margin_v` 按内容区高 /1080 换算，`margin_l/r` 按内容区宽 /1920 换算。
- 自由位置：`pos_x/pos_y` 存 PlayRes px；渲染时 `playResToContent` 换算到内容区 px；拖拽松手 `contentToPlayRes` 回写。
- 九宫格：`alignmentAnchor(1..9)` → 左中右 × 上中下锚点；无自由位置时按锚点 + 边距起步。

### 2.3 拖拽与缩放

- 拖文字：`posFromDrag` 叠加位移，钳制在内容区内；预览走本地 state，松手才 `updateStyle({pos_x, pos_y})` 标 `styleDirty`。
- 拖把手：8 向（nw/n/ne/w/e/sw/s/se），`scaleFromHandle` 按锚点固定、对边位移换算宽高比，回推 `scale_x/scale_y`；钳制 **10–1000%**；水平 / 垂直独立。
- pointermove rAF 节流 ~25Hz（`pendingMoveRef` 合并帧）；松手提交最终值；把手 `counter-scale = 1/avg(scale/100)` 固定视觉尺寸。
- 选中态才显示把手；选中集合 = `workspace.selection.includes(currentIndex)`，与 P6-3 同源 `currentIndex`。

### 2.4 host 巡检（`usePlayerRect`）

- `active && live`（`playerStatus==='ready'`）时 rAF 巡检 host `getBoundingClientRect()` + `devicePixelRatio`；CSS 几何差 ≥1px 或 dpr 变化才发 `playerRect`；否则不刷屏。
- 非 live / 无视频 / 加载中：发一次零矩形 `{0,0,0,0,dpr:1}`，清 shield 变量。
- `--stage-x/y/w/h` 直接写 host DOM style，供 shield 四向遮罩与内框定位；全程 ref/DOM 写入，不触发 React 重渲染。
- 桥缺失静默空操作（状态机在 hook 落 `unavailable`）。

## 3. 脏退出 / 替换确认流程

| 触发点 | 脏状态判定 | 行为 | 确认后 |
| --- | --- | --- | --- |
| 窗口关闭（`beforeunload`） | `dirty \|\| styleDirty` 且无 `__playerCloseBypass` | `preventDefault` + 置 `returnValue`；打开自建 `Modal`（放弃改动 / 取消） | 「放弃改动」→ `closeWindowNow()`（置旁路标记 → `winControls.close()`）；「取消」留在页面 |
| 打开字幕文件（`openSubtitle`） | 脏 | 选完文件后弹确认，不直接覆盖 | 确认 → `loadSubtitleFrom(path)`；取消 → 不载入 |
| 新建空字幕（`newSubtitle`） | 脏 | 弹确认 | 确认 → 清空 cues/meta/style、复位脏标记；取消 → 保持现状 |
| 拖入字幕文件（`handleDrop` .srt/.ass/.txt） | 脏 | 弹确认 | 确认 → `loadSubtitleFrom(path)`；取消 → 不载入 |
| 页面切换（导航到其他积木） | — | **不拦截**：积木常驻、状态不丢（壳层无路由守卫钩子，按计划口径记录） | — |

- 确认对话框复用 `ui/primitives` 的 `Modal` + `Btn`；待执行动作存 `pendingDiscard { label, run }`，确认 / 取消均清空。
- 旁路标记 `window.__playerCloseBypass` 由 P6-2 `closeWindowNow()` 写入；本包只读不写。

## 4. 舞台结构（page.tsx）

- `.ed-shield`：四向 `<i>` 遮罩（t/b/l/r），按 `--stage-*` 变量盖住内容区外 letterbox 带；非 live 变量为 0，遮罩塌陷，host 显示不透明空态 / 加载 / 失败态。
- `.ed-content`：内容包装层（z-index 1），承载空态 / overlay / 文件名标签 / 进度条。
- `.ed-stage-frame`：1px 内框（`::before` 按内容区矩形描边）+ 4 个 8px 圆角补片（tl/tr/bl/br）盖住 host 圆角接缝。
- host `pointerdown` 聚焦页面（快捷键落点）；双击空白（`event.target === host`）触发 `playPause`。

## 5. 测试数字

| 套件 | 既有 / 新增 | tests | pass | fail |
| --- | --- | ---: | ---: | ---: |
| player-daemon.test.ts | 既有回归 | 26 | 26 | 0 |
| editor-service.test.ts | 既有回归 | 15 | 15 | 0 |
| python.test.ts | 既有回归 | 31 | 31 | 0 |
| overlay-model.test.ts | **本包新增/扩充** | 12 | 12 | 0 |
| editor 全量合计 | — | 84 | 84 | 0 |
| home-contract.test.ts | 既有回归 | 4 | 4 | 0 |
| IPC 契约 | 既有回归 | 12 | 12 | 0 |

`overlay-model.test.ts` 12 例明细：P6-3 七例（indexAtMs / 倍速钳制 / 首帧判定 / 防回跳 / step 瞬变 / 状态文案 / terminate 定时器收口）+ P6-4 五例：

1. `videoContentRect`：16:9 填满、宽屏上下留边、竖屏左右留边、aspect 非法填满；
2. `alignmentAnchor`：1–9 九宫格锚点映射；
3. `posFromDrag`：自由位置叠加位移、无自由位置按锚点 + 边距起步、越界钳制；
4. `scaleFromHandle`：se/nw/n 方向、水平垂直独立、10 / 1000 钳制；
5. PlayRes ↔ 内容区换算往返一致。

## 6. 门禁结果（全部实跑，日志落 `docs/round7/logs/`）

| 门禁 | 命令 | exit | 数字 | 日志 |
| --- | --- | ---: | --- | --- |
| 类型检查 | `npm run typecheck` | 0 | node + web 0 错误 | `p6-4-typecheck.log` |
| 生产构建 | `npm run build` | 0 | built in 3.25s | `p6-4-build.log` |
| editor 全量单测 | `node --import tsx --test tools/editor/*.test.ts` | 0 | 84 / 84 pass / 0 fail | `p6-4-all-editor-tests.log` |
| overlay-model 单测 | `node --import tsx --test tools/editor/overlay-model.test.ts` | 0 | 12 / 12 pass | `p6-4-overlay-model-test.log` |
| 阻断规则扫描 | `npm run test:blocks:scan` | 0 | 14 规则，violations 0，files 0 | `p6-4-blocks-scan.log` |
| IPC 契约 | `npm run test:ipc` | 0 | 12 / 12 pass；30 通道白名单不变 | `p6-4-test-ipc.log` |
| 注册表回归 | `node --import tsx --test tools/home/home-contract.test.ts` | 0 | 4 / 4 pass | （控制台） |
| 编辑页 Electron 冒烟 | `npx electron tools/editor/electron-edit-smoke.js` | 0 | PASS；consoleErrors=0；shield 4 片 / content / frame / 4 补片齐全；非 live 变量全 0；无视频无 overlay；点播放不乐观翻转 | `p6-4-electron-edit-smoke.log` |
| 既有 UI 冒烟回归 | `npx electron tools/electron_ui_smoke.js` | 0 | PASS（AI 提示 / 模式 / Deepl / 主题回包正常） | `p6-4-ui-smoke.log` |
| 进程残留复核 | `Get-Process electron/mpv/python` | 0 | 0 残留 | 本报告 §7 |

编辑页冒烟回包：

```json
{
  "statusText": "视频：未打开　|　字幕：未打开　|　0 条 / 0 字　|　缩放 100px/s　|　播放器 未打开视频…",
  "playLabel": "播放（空格）",
  "speedText": "1×",
  "overlayPresent": false,
  "shieldPresent": true,
  "shieldParts": 4,
  "contentPresent": true,
  "framePresent": true,
  "corners": 4,
  "stageVars": { "x": "0", "y": "0", "w": "0", "h": "0" },
  "flippedAfterWarn": false
}
```

## 7. 偏差与风险清单

| 编号 | 偏差 / 风险 | 口径与现状 | 缓解 / 后续 |
| --- | --- | --- | --- |
| D1 | `beforeunload` 在 Electron 壳内的拦截强度受框架限制 | 已按计划优先不改 30 通道：渲染层 `preventDefault` + 自建 Modal；`closeWindowNow()` 旁路标记放行。若主进程原生关闭路径绕过渲染层事件，P6-5 真机关闭复核时再评估主进程 close 拦截（不新增业务通道）。 | P6-5 脏关闭弹窗 / 放弃关闭实跑复核。 |
| D2 | 拖拽几何未接真实媒体实测 | 内容区 / 字号 / pos / scale 换算由纯函数单测覆盖；真实 aspect、host 尺寸、把手命中与视觉尺寸待 P6-5 live 检查。 | P6-5 CDP 拖文字 / 拖把手读 `data-pos-x/y`、`data-scale-x/y` 复核。 |
| D3 | 自由位置以 PlayRes px 存储，预览在内容区 px 换算 | 换算比例按冻结 PlayRes 1920×1080；若引擎 PlayRes 变更需同步模型常量。 | 与引擎 `render_ass` PlayRes 口径保持一致（已对齐 1920×1080）。 |
| D4 | 页面切换不拦脏状态 | 按计划口径：积木常驻、状态不丢；壳层无路由守卫钩子。仅窗口关闭与字幕替换拦截。 | 如后续需要路由级守卫，另立评估，不在本包范围。 |
| D5 | overlay 文本框尺寸在渲染期读 `offsetWidth/Height` | 首帧布局前 box 尺寸可能为 0，锚点起步位置退化为居中；真实文本渲染后下一帧校正。 | P6-5 真机观察首帧定位偏差。 |
| D6 | 把手 counter-scale 按平均缩放比换算 | 横纵缩放差异较大时把手视觉尺寸为折中值；固定视觉尺寸目标已达成，非等比精确。 | 如需分轴 counter-scale，P7 后评估。 |

## 8. 仍是 P6-5 才接的行为（本包未做）

- 真实媒体 CDP 拖拽：拖入本地 mp4 → ready → 探针验子窗 rect；播放 1.5s 读时间码；步进 1 帧；2x 1s 位移比；拖 overlay 文字 / 右下把手读 data 属性。
- 100% / 200% DPI 两轮 rect 实测（dpr2real 主证据，force-sf=2 仅对照）；bounds / maximized 截图。
- 2000 cue 整机 rAF fps：平均 ≥55fps、p95 帧 ≤20ms；不达标先 memo / 降频复测。
- 脏关闭弹窗 / 放弃关闭的真机闭环；播放 / 暂停 / 选中把手 / 弹窗截图落 `docs/round7/spike-shots/`。
- `p6-live-preview-report.md` 整机报告（U-07 引用、rect 数字、点击 / 键盘、性能、偏差）。

## 9. 边界确认

- 未改冻结引擎 / 服务；未新增 I5 业务通道；复用既有 `player.command` / `player.rect` / `player:state` 平面。
- 未跑真实外网；冒烟使用临时 `userData` / `VT_DATA_ROOT`，结束后清理；electron / mpv / python 残留 0。
- `edit.css` 仅追加 P6-4 新规则，未改动既有选择器；样式改动集中在 overlay / shield / frame / handles。
- 未开始 P7 / I6；P6-5 待主模型终审后按指令推进。
