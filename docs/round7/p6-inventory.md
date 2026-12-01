# P6 改动前只读盘点 + 基线（p6-inventory）

- 盘点时间：2026-11-28 19:29–19:40（UTC+8）
- TS 工程（本轮产物落点）：`D:\Agent Work\软件开发\视频工具箱-TypeScript`（video-toolbox@1.15.4）
- Python 生产根（只读参照）：`D:\Agent Work\软件开发\视频工具箱`
- 指纹（早于任何 build/test）：`docs/round7/logs/p6-fingerprint-before.json`
- 基线日志（7 项逐条 tee）：`docs/round7/logs/p6-baseline-20261128-192910.log`
- 铁律执行：本包只读；未修改/删除/重命名任何源码、配置、package.json、测试。新增文件仅本报告、基线日志、指纹 JSON 三份；`npm run build` 自然更新 `out/`。
- 路径前缀约定：未标注者相对 TS 工程根；`[PY]` 前缀表示位于 Python 生产根。

---

## 0. 基线测量结果（本轮实跑，数字均来自日志）

| # | 命令 | Exit | 关键数字 | 日志落点 |
| --- | --- | --- | --- | --- |
| 1 | `npm run typecheck` | 0 | node + web 双 tsconfig 无错误 | 日志 `[1]` 段 |
| 2 | `npm run build` | 0 | main 221.54 kB（41 modules）/ preload 7.09 kB（4 modules）/ renderer index js 743.99 kB（153 modules） | 日志 `[2]` 段 |
| 3 | `npm run test:blocks:scan` | 0 | 规则 14 条；violations=0；`totals.files=0`（注：该字段是**违规文件去重数**，扫描器不输出扫描文件总数，见 §8.3） | 日志 `[3]` 段 |
| 4 | `npm run test:home` | 0 | pass 4 / total 4；导航 7 项 | 日志 `[4]` 段 |
| 5 | `npm run test:ipc` | 0 | pass 12 / total 12；业务通道 30；win 平面 4 通道在业务契约外 | 日志 `[5]` 段 |
| 6 | `npm run test:subtitle:contract` | 0 | pass 7 / total 7；业务通道 30 | 日志 `[6]` 段 |
| 7 | `npx electron tools/electron_transparent_check.js` | 0 | `=== TRANSPARENT CHECK PASS ===`；pageCount=7；problems=[]；consoleErrors=0；bridge 全 true；playerCommand rejected=true；winMaximizedEvents=[true,false]；bounds 1080×720；maximized=true；restored=false | 日志 `[7]` 段 |

### 0.1 本轮未实跑、沿用 `docs/round7/baseline-r7.md` 结论的项

以下脚本本轮**未执行**，结论直接引用基线文档，不得读作"本轮实跑通过"：

- `test:blocks:self` 17/17（baseline-r7.md:20）
- `test:status-info` 10/10（:25）
- `test:settings` 46/46（:26）
- `test:calib` 16/16（:32）
- `test:subtitle:python` 8/8（:33）
- `test:media:unit` 18/18（:34）
- `test:media:python` 22/23，1 条确定性时序红灯（:35，tools/media/python.test.ts:666）；本轮按任务书要求**不跑**
- `test:smoke`、`test:ui`（:36-37）
- `tools/editor/` 三个测试文件（editor-service fake 单测、player-daemon fake 单测、python 真进程 e2e），package.json 中本就无对应 script（见 §8.3）

### 0.2 指纹对照

- KB `subtitle_learned_kb.json`：sha256 `3b405c4e…f4680c`，size 2224530，mtime_ns 1795839878258491000，与 baseline-r7.md:97-99 完全一致；基线跑完后复核 size/mtime_ns 仍一致。
- 冻结引擎文件 + daemon 改前值（path/sha256/size/mtime_ns）见 `p6-fingerprint-before.json`；跑完后复核 23 条冻结条目 + daemon 全部未变（0 mismatch）。

---

## 1. wire 字段对照表（daemon 实际帧 vs TS 契约 vs 服务层映射）

### 1.1 事件帧（event）

| daemon 实际发出 | 位置 `[PY]src/features/_player_daemon.py` | 字段 | TS 契约认识的事件名 | 位置 `src/shared/player-contract.ts` | 服务层处理 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| `ready` | :534-536 | `event, child, parent, pid, getParentOk` | `ready` | :106 白名单；:157 命中 | player-daemon.ts:444-451 置 `state='ready'` | 兼容；多余字段被忽略 |
| `pos` | :415 | `event, ms, pause` | **无**（白名单是 `position`） | :106 `['ready','position','duration','state','fps','aspect']`；:157 不命中 → :184 `return null` | player-daemon.ts:560-563 非 JSON/未知行走 dim 日志 `[daemon] <text>` | **不兼容：25Hz（POS_INTERVAL_MS=40，:217）位置帧每帧被当未知行丢弃并打一条 dim 日志** |
| `duration` | :419 | `event, ms` | `duration` | :106；:166-167 读 `record.ms ?? record.value` | player-daemon.ts 增量转发 | 兼容 |
| `state` | :412 | `event, pause` | `state` | :106；:169-170 读 `record.pause` | 同上 | 兼容 |
| `fps` | :423 | `event, fps` | `fps` | :106；:172-173 读 `record.fps ?? record.value` | 同上 | 兼容 |
| `aspect` | :427 | `event, aspect` | `aspect` | :106；:180 读 `record.aspect ?? record.value` | 同上 | 兼容 |
| `bye` | :271（fatal）、:597（正常退出） | `event`（:271 另带 `fatal`） | **无** | :106 白名单不含 `bye`；:184 `return null` | player-daemon.ts:560-563 dim 日志 | **不兼容：退出帧不被识别** |

### 1.2 响应帧（resp）

| daemon 实际发出 | 位置 `[PY]…/_player_daemon.py` | 字段 | TS 解析读取 | 位置 `player-contract.ts` | 结论 |
| --- | --- | --- | --- | --- | --- |
| 成功 | :563-564 | `event:"resp", req, ok:true, op, result` | 关联 id 读 `record.req ?? record.id`（:115，兼容）；成功载荷读 `record.value`（:142、:153） | :136-143 / :149-154 | **字段名不匹配：daemon 发 `result`，TS 读 `value`，成功载荷被丢弃** |
| 失败 | :568-569 | `event:"resp", req, ok:false, op, err:msg` | 错误读 `record.error`（:141、:152） | 同上 | **字段名不匹配：daemon 发 `err`，TS 读 `error`，错误消息丢失** |
| 坏 JSON | :550-551 | `event:"resp", req:None, ok:false, err` | 同上读 `error` | 同上 | 同上，错误消息丢失 |

服务层丢失位置：`src/main/services/player-daemon.ts:663-669`——`if (!resp.ok)` 时取 `resp.error || '播放器 daemon 拒绝了「<op>」请求。'`；因 `resp.error` 恒为 `null`，daemon 的原始 `err` 永远走兜底文案。

### 1.3 请求 op（TS 发出 vs daemon 分发）

- TS 冻结 op 集合：`player-contract.ts:58-71`（load/play/pause/seek/step/speed/close/rect/quit）。
- daemon 分发：`[PY]…/_player_daemon.py:447-514`（load/play/pause/seek/step/speed/close/rect/**get**/**set**/**cmd**；:515-518 quit）。
- 差异：daemon 额外支持 `get`（:503-505）/ `set`（:506-509）/ `cmd`（:510-513），TS 冻结集不发这三个；`parseCommand` 对未知 op 本地拒绝（player-contract.ts:72-74）。
- `pause` 载荷：TS 发空参数（player-contract.ts:335-336）；daemon 读 `o.get("on", True)`（:466），即 TS 无法显式下发 `on=false` 之外的语义，暂停态永远按默认 True 解析。
- `rect` 载荷：daemon 回包带 `dpr: o.get("dpr")`（:502）；TS `sendRect` 只发 `{id, op:'rect', x, y, w, h}`（player-daemon.ts:700），不带 dpr。

---

## 2. 透明祖先链（哪一层不透明 → mpv 原生子窗口必被压住）

### 2.1 背景声明逐条

| 层 / 选择器 | 文件:行号 | 背景声明 | 颜色 / alpha |
| --- | --- | --- | --- |
| `html` | `src/renderer/styles/base.css:11-15` | 仅 height/overflow，**无 background 声明** | 透明（继承） |
| `body` | `src/renderer/styles/base.css:17-24` | `background: var(--page-bg)` :21 | 不透明；`--page-bg` 暗色 `#17181b`（tokens.css:8）/ 亮色 `#f4f5f7`（tokens.css:58） |
| `.content-host` | `src/renderer/styles/chrome.css:148-154` | `background: var(--page-bg)` :153 | 不透明，同上 |
| `.page` | `chrome.css:155-166` | `background: var(--page-bg)` :165 | 不透明，同上 |
| `.dl-panel` / `.mg-page` / `.sp-page` | `chrome.css:172-176` | `background: var(--page-bg)` | 不透明（其他积木页面） |
| `.ed-video-host`（mpv 子窗口直接宿主） | `src/renderer/src/features/edit/styles/edit.css:25-37` | `background: #000` :28 | **不透明纯黑** |
| `.ed-video-col .media-bar` | `edit.css:70` | `background: var(--media-bar-bg)` | 不透明；`--media-bar-bg` `#1b1b1b`（tokens.css:48）/ `#f4f6f8`（:95） |
| `.ed-props-panel` | `edit.css:96` | `background: var(--card)` | 不透明；`--card` `#26292e`（tokens.css:12）/ `#ffffff`（:62） |
| `.ed-timeline` | `edit.css:145` | `background: var(--card)` | 不透明 |
| `.ed-cue-table` | `edit.css:160` | `background: var(--card)` | 不透明 |

### 2.2 压住链

```
body(#17181b 不透明)
  └─ .content-host(#17181b 不透明, chrome.css:153)
       └─ .page(#17181b 不透明, chrome.css:165)
            └─ .ed-video-col
                 └─ .ed-video-host(#000 不透明, edit.css:28)  ← mpv 原生子窗口的直接父位置
```

- 主窗口本身已开透明：`src/main/index.ts:38` `transparent: true`，且按注释 :35-37 删除了 `backgroundColor`。
- 结论：即使把 body / .content-host / .page 改成透明，**`.ed-video-host` 的 `#000`（edit.css:28）仍会在子窗口位置画出不透明黑底，mpv 原生子窗口被 DOM 像素压在下面**。P6 接线时该宿主区域必须按 ADR-0003 §10.2 改为透明且自身不绘制背景，只留定位框。
- 旁证：legacy 演示页 `src/renderer/src/pages/EditPage.tsx` 的 `.video-host` 是另一套静态 mock，不在本次 live 链路内。

---

## 3. rect 生命周期

### 3.1 主进程服务（`src/main/services/player-daemon.ts`）

- 未 ready 丢弃：`sendRect` :697-702；守卫 :699 `if (this.state !== 'ready' || !transport) return`——未就绪静默丢弃，不反向拉起 daemon。
- `activeReady`：声明 :400（`Promise<void> | null`）；幂等获取 :427；首启置位 :436-437；崩溃重启链 :611-615；终止清空 :719。
- `state='ready'` 置位：:450（收到 daemon `ready` 帧后）。
- rect 帧写出：:700 `{ id, op: 'rect', x, y, w, h }`（物理像素，无 dpr）。
- 单测：`tools/editor/player-daemon.test.ts:455-470`（就绪转发 / 未就绪丢弃）。

### 3.2 几何换算

- `physicalRectOf`：`src/shared/player-contract.ts:192-211`（dpr 截断两位小数 → CSS×dpr 取整；非法载荷返回 null）。
- 单测：`tools/editor/player-daemon.test.ts:441-452`（含 dpr=0 / 缺 dpr / 负坐标 / Infinity 拒绝）。

### 3.3 daemon 侧初始尺寸与位置

- 子窗口初始尺寸：`[PY]…/_player_daemon.py:607-608` `--width` 默认 800、`--height` 默认 450。
- 创建位置：:294 父窗口客户区 `0,0`；`CreateWindowExW` :177-181。
- `SetWindowPos`：:189-191，flags `SWP_NOZORDER | SWP_NOACTIVATE`。

### 3.4 load 与 rect 的先后 / 渲染侧谁发 rect

- `load` 走命令通道 `rpc({op:'load', file})`（player-contract.ts:291-295 → player-daemon.ts 命令封装）；`rect` 走独立 send 平面，二者无编排顺序。
- **渲染侧当前没有任何 rect 发送方**：全仓 grep `playerRect` / `playerControls` 在 `src/renderer/` 下 0 命中。链路现状：
  - preload 暴露 `playerRect`：`src/preload/index.ts:83`（`player:rect` send）；
  - 主进程接收：`src/main/index.ts:93-97` → `physicalRectOf` → `ensurePlayerDaemon().sendRect(rect)`；
  - 渲染层无调用点；`#videoHost`（`src/renderer/src/features/edit/page.tsx:95`）没有 ResizeObserver、没有 `getBoundingClientRect` 上报（edit 积木内 ResizeObserver 只用于 CueTable 高度 `CueTable.tsx:44` 与 Timeline 画布 `Timeline.tsx:127`）。
- 推论：daemon 起来后子窗口将一直停在初始 800×450 @ 0,0，直到渲染侧补上几何同步。

---

## 4. overlay 缺陷（`SubtitleOverlay.tsx`）

文件：`src/renderer/src/features/edit/components/SubtitleOverlay.tsx`（91 行）。

### 4.1 字号写法与实际像素推算

- 写法：:73 `fontSize: ${Math.max(12, (style.size / PLAY_RES.height) * 100)}%`；`PLAY_RES.height = 1080`（:18）。
- 问题性质：CSS `font-size` 百分比**相对父元素字号**解析，不相对容器高度；该写法把"按 1080 高度缩放"的意图写成了继承字号百分比。
- 父级字号：overlay 挂在 `.ed-video-host` 内，该容器 `font-size: 13px`（edit.css:34），body 基线 13px（base.css:19）。
- 默认样式 `size: 46`（model.ts:22 `DEFAULT_ASS_STYLE`）：
  - 比值 = 46/1080×100 = 4.259%；
  - `Math.max(12, 4.259)` = 12 → 最终 `font-size: 12%`；
  - 实际像素 ≈ 13px × 0.12 ≈ **1.56px**。
  - 即便不夹下限：13 × 0.0426 ≈ 0.55px。只有 `size ≥ 129.6` 时比值才超过 12% 下限；`size=200` 时 18.52% → ≈2.41px。按 1080 高度缩放的预期字号（46 号约等于画面 4.26% 高）完全没有落地。

### 4.2 aspect / letterbox 缺失

- Props：:12-15 仅 `cue / style`，**没有 aspect、没有 video 尺寸、没有 letterbox 边距**。
- 容器：:25-30 `inset: 0` 铺满宿主；位置映射 :51-57 把 `pos_x/pos_y` 直接按 1920×1080（PLAY_RES :18）百分比落位，不按实际视频宽高比留黑边。
- daemon 已推 `aspect` 帧（:427），但 overlay / 页面都未消费（渲染侧连 `onPlayerState` 订阅都没有，见 §3.4）。

### 4.3 拖 pos 坐标系现状

- 容器 `pointerEvents: 'none'`（:28）；文件头注释 :7 明确"Phase 3 接播放器后补拖 pos"。当前无拖拽手势、无命中测试、无坐标回写。

### 4.4 `model.ts` 现有纯函数清单（`src/renderer/src/features/edit/model.ts`，297 行）

| 行号 | 导出 | 用途 |
| --- | --- | --- |
| :11 | `MIN_DURATION_MS` | 最小时长常量 40ms |
| :14 | `TOO_SHORT_MS` | 过短阈值 1000ms |
| :17 | `POS_KEYS` | 位置相关样式键 |
| :20 | `DEFAULT_ASS_STYLE` | 默认 ASS 样式 21 键 |
| :49 | `msToClock` | ms → `HH:MM:SS,mmm` |
| :64 | `msToShortClock` | ms → `MM:SS.mmm` |
| :80 | `clockToMs` | 时间码 → ms（非法 null） |
| :100 | `msToDuration` | 时长文本 |
| :116 | `normalizeCue` | 单条 cue 归一化 |
| :133 | `normalizeCues` | 整表归一化 |
| :138 | `copyCues` | 深拷贝 |
| :142 | `cueDuration` | 单条时长 |
| :146 | `cuesTotalChars` | 总字数 |
| :153 | `indexAtMs` | 按播放头定位 cue 下标 |
| :161 | `nearestCueIndex` | 最近 cue 下标 |
| :178 | `countOverlaps` | 重叠条数 |
| :189 | `countTooShort` | 过短条数 |
| :197 | `computeDisplayStats` | 显示统计聚合 |
| :207 | `cuesEndMs` | 末条结束时间 |
| :217 | `speakerCount` | 说话人数 |
| :224 | `firstLine` | 首行文本 |
| :234 | `firstVisibleIndex` | 首个可见下标 |
| :246 | `previewShift` | 平移预览（不落盘） |
| :258 | `clampDragDelta` | 拖拽 delta 钳制 |
| :292 | `baseName` | 文件名取尾 |

---

## 5. Timeline / CueTable 高亮（当前 cue 独立高亮缺什么）

### 5.1 Timeline（`components/Timeline.tsx`，647 行）

- Props：:38-62（cues/selection/anchor/positionMs/zoom/viewportWidth/回调等），**无 `currentCue` / `currentIndex`**。
- 选中态渲染：:280-287 `const selected = selection.has(i)`，填充 `accent + 66`；选中与"播放头所在条"是两套概念。
- 播放头线：:319-334 仅画竖线，不反查当前 cue。
- 导入：:20-27 从 model 引入 `MIN_DURATION_MS / clampDragDelta / firstLine / firstVisibleIndex / msToShortClock / previewShift`，**未引入 `indexAtMs`**。

### 5.2 CueTable（`components/CueTable.tsx`，170 行）

- Props：:17-25（cues/selection/三个选择回调/边界回调/文本回调），**无 `positionMs`、无 `currentCue`**。
- 选中态：:114 `selected.has(index) ? ' selected' : ''`；样式 `.ed-cue-row.selected` edit.css:188-189。
- 导入：:12 仅 `clockToMs / cueDuration / msToClock / msToDuration`，未引入定位函数。

### 5.3 已有定位工具与现有接线

- `indexAtMs`：model.ts:153；`nearestCueIndex`：model.ts:161。
- 页面侧已算 `currentCue`：`page.tsx:38-41`（`useMemo` + `indexAtMs`）；另 :47、:54 用 `nearestCueIndex` 做上下条导航。
- 但 `currentCue` 只传给两处：`SubtitleOverlay`（page.tsx:106）、`PropsPanel`（page.tsx:128）；**Timeline 与 CueTable 都没拿到当前 cue**，列表/时间轴上没有"播放头所在条"的独立高亮。

---

## 6. 脏标记与 beforeunload

### 6.1 现有 dirty / styleDirty（`hooks/useEditorWorkspace.ts`）

- `styleDirty` 声明：:173；`dirty` 声明：:175。
- `dirty` 置位：undo :246、redo :259、transform 回填 :288、改文本 :788；清零：载入 :486、新建 :573、保存 :676。
- `styleDirty` 置位：:823（`updateStyle`）；清零：载入 :485、新建 :572、保存 :678（:641 `persist = styleDirty && styleRef.current`）。
- 对外暴露：返回对象 :896 `dirty`、:897 `styleDirty`；接口声明 :65。
- 状态栏只显示 `dirty`：`StatusBar.tsx:12`（字幕名/未保存）、:18（`● 未保存`）；**`styleDirty` 未在状态栏露出**。

### 6.2 关窗 / 替换字幕拦截现状

- 全 renderer grep `beforeunload` / `onbeforeunload` / `preventClose`：**0 命中**；页面无任何关窗前确认。
- 替换字幕无脏检查：`openSubtitle` :558-566 → `loadSubtitleFrom` :468-501 直接覆盖 cues/meta，不询问 `dirty`/`styleDirty`；快捷键入口 `useEditorShortcuts.ts:101-106`（Ctrl+Shift+O 打开字幕）。
- preload 已暴露关窗：`src/preload/index.ts:72` `close: () => ipcRenderer.send(WINDOW_SEND_CHANNELS.close)`；挂载 :135。
- 主进程关窗直关：`src/main/index.ts:89` `ipcMain.on(close, () => mainWindow?.close())`，无 dirty 拦截、无对话框。
- 结论：脏标记数据结构已存在，但既没接 `beforeunload`，也没接关窗通道拦截；打开新字幕/关闭窗口两条路径都会丢未保存改动。

---

## 7. daemon WndProc 现状（`[PY]src/features/_player_daemon.py`）

### 7.1 消息处理

- WndProc：:159-162。
  - :160 `if m == WM_MOUSEACTIVATE`（:89 常量 0x0021）→ :161 返回 `MA_NOACTIVATE`（点击视频区不抢键盘焦点）。
  - :162 其余消息全部 `DefWindowProcW`。
- **无 `WM_NCHITTEST` 处理**（grep `WM_NCHITTEST` / `NCHITTEST` 0 命中）；子窗口不参与命中测试定制。
- 销毁路径：:589 `PostMessageW(child, WM_CLOSE, 0, 0)`（:87 常量），由消息泵线程经 DefWindowProc 自毁；:594 `PostThreadMessageW(WM_QUIT, …)`（:88 常量）退出线程。

### 7.2 窗口风格位

- 创建：:177 `CreateWindowExW`，第一参数（exStyle）= **0**（无任何 `WS_EX_*`；grep `WS_EX_` 0 命中）。
- style：:179 `WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS`（`WS_CHILD` 常量 :81）。
- 位置/尺寸：:189-191 `SetWindowPos`，HWND_TOP，flags `SWP_NOZORDER | SWP_NOACTIVATE`。

---

## 8. 文件清单

### 8.1 `src/renderer/src/features/edit/` 全文件 + 行数（Get-Content 行数口径）

| 行数 | 相对路径 |
| --- | --- |
| 185 | `api.ts` |
| 64 | `feature.json` |
| 21 | `index.ts` |
| 297 | `model.ts` |
| 189 | `page.tsx` |
| 62 | `README.md` |
| 81 | `types.ts` |
| 150 | `components/ComposePanel.tsx` |
| 170 | `components/CueTable.tsx` |
| 130 | `components/ExportModal.tsx` |
| 228 | `components/PropsPanel.tsx` |
| 29 | `components/StatusBar.tsx` |
| 91 | `components/SubtitleOverlay.tsx` |
| 647 | `components/Timeline.tsx` |
| 96 | `components/Toolbar.tsx` |
| 166 | `hooks/useEditorShortcuts.ts` |
| 963 | `hooks/useEditorWorkspace.ts` |
| 220 | `styles/edit.css` |
| **3789** | **合计（18 个文件）** |

### 8.2 `tools/editor/` 现有测试与 `lib/harness.mjs` 能力

| 行数 | 文件 | 性质 / 覆盖 |
| --- | --- | --- |
| 687 | `editor-service.test.ts` | Python editor-service 适配层 fake runner 单测（冻结常量 / 信封负例 / 错误码 / 12 action / 无音轨波形） |
| 607 | `player-daemon.test.ts` | daemon 单测 fake transport（握手 / 重启 ≤3 / req-resp 关联 / 事件映射 / rect 换算 / terminate / 本地拒绝 / 启动配置解析） |
| 752 | `python.test.ts` | 真 Python 子进程 e2e（字节 round-trip / 变换等价 / 边界 clamp / 库指纹隔离） |
| 559 | `lib/harness.mjs` | 测试夹具（见下） |
| 512 | `u07_probe.py` | **另一子 agent 新建探针**（快照时点已存在，非本包产物） |
| 136 | `u07-probe.html` | 同上探针 |
| 579 | `u07-probe.js` | 同上探针（快照后仍在被并发改写，见 §10） |

`harness.mjs` 导出能力（行号）：
- 隔离与常量：`REAL_STYLE` :79、`EDITOR_ENTRY` :82、`editorEntry()` :88、`verifyEditor()` :95、`EDITOR_SCHEMA_FILE` :102；复用 subtitle harness 的 `FFMPEG/FFPROBE/HARNESS_*`、`PYTHON_EXE/PYTHON_ROOT/REAL_KB/TS_ROOT`、`makeShortMedia/probeMedia/readBytes/readText/srtStructure/tempDir/uniqueRequestId/verifyPython` :54-76。
- 服务调用：`startEditorService()` :111、`runEditorService()` :198、`parseNdjsonEvents()` :204。
- 夹具：`FIXTURE_CUES` :223、`msToSrt()` :229、`canonicalSrtText()` :240、`makeSrtFixture()` :255（UTF-8±BOM / CRLF / LF / gb18030）、`loadRequest()` :280、`saveRequest()` :285、`transformRequest()` :290、`waveformRequest()` :295。
- 引擎直调与比对：`runEnginePrimitive()` :374、`assertCuesEqualPerField()` :400、`engineStatsToDto()` :416、`makeVideoOnlyMedia()` :430、`fileFingerprint()` :449、`realLibraryFingerprints()` :460、`assertFingerprintsUnchanged()` :469、`validateSchemaInstances()` :533。

### 8.3 package.json scripts 里的 editor / player / transparent 缺口

`package.json:7-38` 现有 31 个 script，**没有**任何指向 `tools/editor/` 或 transparent 检查的条目。建议新增（命名对齐现有 `test:<域>:<层>` 惯例）：

| 缺口 | 建议 script 名 | 目标文件 / 命令 |
| --- | --- | --- |
| editor-service fake 单测未挂 script | `test:editor` | `node --import tsx --test tools/editor/editor-service.test.ts` |
| daemon fake 单测未挂 script | `test:player-daemon` | `node --import tsx --test tools/editor/player-daemon.test.ts` |
| editor 真 Python e2e 未挂 script（测试头注释自称 `test:editor:python`） | `test:editor:python` | `node --import tsx --test tools/editor/python.test.ts` |
| 透明窗口检查未挂 script | `test:transparent` | `npm run build && electron tools/electron_transparent_check.js`（检查器要求 `out/main/index.js` 存在，tools/electron_transparent_check.js:30） |

补充：`test:blocks:scan` 的 JSON `totals.files`（check-blocks.mjs:1026-1027）是"出现违规的文件去重数"，不是扫描文件总数；扫描器不输出扫描文件总数，故基线只记录 violations=0 / files=0。

---

## 9. P6 风险清单（按严重度排序）

### R1（致命）wire 事件名 / 字段名三处不匹配，live 位置与错误到不了渲染层

- `pos` 事件名不在 TS 白名单（`player-contract.ts:106`），daemon 每 40ms 推一帧（`[PY]…/_player_daemon.py:217,415`），全部在 `player-daemon.ts:560-563` 被当未知行丢弃并打 dim 日志；`bye` 同样不被识别（:271/:597）。
- 错误字段 `err`（daemon :568-569）vs TS 读 `error`（player-contract.ts:141,152）；成功载荷 `result`（daemon :563-564）vs TS 读 `value`（:142,153）。错误消息在 `player-daemon.ts:667` 被兜底文案替换。
- 不修这三处，播放器连上后渲染层拿不到进度/暂停/时长/宽高比，也看不到 daemon 真实报错。

### R2（致命）渲染层 player 平面完全未接线，daemon 不会被 UI 拉起、rect 永远不上报

- renderer 全仓 0 处调用 `playerCommand` / `playerRect` / `onPlayerState`；`player:command` 主进程 handler 已接好（`src/main/ipc/features/edit.ts:44-47`），但 UI 侧无触发点。
- rect 链路只有 preload（preload/index.ts:83）→ 主进程（main/index.ts:93-97）→ daemon（player-daemon.ts:697-702），渲染侧无发送方；子窗口将停在初始 800×450 @ 0,0（`[PY]…/_player_daemon.py:607-608,294`）。

### R3（致命）不透明祖先链，`.ed-video-host` 纯黑底会压住 mpv 子窗口

- 链：body `base.css:21` → .content-host `chrome.css:153` → .page `chrome.css:165` → `.ed-video-host { background:#000 }` `edit.css:28`。最后一层是子窗口直接宿主，不透明黑底必压原生子窗口；P6 必须把该宿主区域背景改透明并停止绘制占位黑底。

### R4（高）overlay 字号公式失效 + 无 aspect/letterbox 映射

- `SubtitleOverlay.tsx:73` 百分比字号相对继承 13px 解析，默认 46 号实测 ≈1.56px（推算见 §4.1）；Props 无 aspect/视频尺寸（:12-15），位置按固定 1920×1080 落位（:51-57），letterbox 缺失。即便播放器接通，字幕预览尺寸与位置也是错的。

### R5（中）脏标记存在但无任何关窗 / 替换字幕拦截，存在丢稿路径

- `dirty`/`styleDirty` 已在 `useEditorWorkspace.ts:173,175` 维护并暴露（:896-897），但 renderer 无 `beforeunload`；`openSubtitle`（:558-566）覆盖前不查脏；关窗通道 `preload/index.ts:72` → `main/index.ts:89` 直关，无确认。另 `styleDirty` 未在状态栏露出（StatusBar.tsx:12,18）。

---

## 10. 读数与计划 / 基线描述不一致的地方（不抹平，单列）

1. **业务通道数：基线文档写 25，本轮实测 30。** `baseline-r7.md:23` 记 "IPC 契约：25 个业务通道"；本轮 `test:ipc` / `test:subtitle:contract` 断言均为 **30 个业务通道**（P5 补 edit 4 + player:command 1；`src/shared/ipc-contract.ts:116,162,195`）。属基线文档数字过期，非本轮回归。
2. **构建产物体积与基线不同。** baseline-r7.md:14 记 main 171.69 / preload 5.93 / renderer 741.37（138 modules）；本轮实测 main 221.54（41 modules）/ preload 7.09（4 modules）/ renderer 743.99（153 modules）。增量来自 P5 player-daemon 主进程 + preload 平面，属预期漂移，记录备查。
3. **daemon 文件位置与任务书路径不符。** 任务书称 `src/features/_player_daemon.py`；TS 工程树内不存在该文件，实际位于 Python 生产根 `[PY]src/features/_player_daemon.py`（26244 字节）。本报告所有 daemon 行号均按 Python 根文件引用。
4. **探针文件名与任务书列举略有出入，且快照后仍在被并发改写。** 快照时点 `tools/editor/` 下新增未跟踪探针为 `u07_probe.py` / `u07-probe.html` / `u07-probe.js` 三个（任务书列举 `u07-probe.js` / `u07_probe.py`）；指纹 JSON 记录快照大小，收尾扫描时 `u07-probe.js` 已由 22175 → 22111 字节、mtime 后移，系另一子 agent 并发写入，非本包改动。
5. **`totals.files` 不是扫描文件数。** 任务书要求"扫描文件数"，但 check-blocks.mjs:1026 的 `files` 是违规文件去重集合；扫描器不输出扫描总数。本轮 violations=0，故该字段=0，不能解读为"只扫了 0 个文件"。
6. **renderer 侧 player 接线缺口比 P5 报告表述更进一步。** P5 报告（p5-daemon-transparent-report.md）聚焦透明与 daemon 单例；本轮盘点确认渲染层不仅没接 rect/state，连 `playerCommand` 也无任何调用点（grep 0 命中），feature.json:46-50 标注的仍是 "Phase 3 接入"。
7. **`test:media:python` 红灯本轮未复跑。** 按任务书要求本包不跑该脚本；其 22/23 与确定性时序红灯结论沿用 baseline-r7.md:35,41-85，不作为本轮实测结果。

---

## 11. 只读性举证

- TS 工程根 **非 git 仓库**（`Test-Path .git` = False）；Python 根为 git 仓库（`C:\Program Files\Git\cmd\git.exe status --porcelain` 可读）。
- Python 根：指纹 JSON 记录 23 条冻结条目 + daemon 改前 sha256/size/mtime_ns；基线跑完后用同口径复核，**全部未变（0 mismatch）**，KB size/mtime_ns 一致。git status 中既有的 `M` 条目为历史轮次 / 并发 agent 遗留，本会话未对 Python 根做任何写操作。
- TS 工程：会话起点（19:25）之后被修改的文件扫描结果，排除 `out/`、`node_modules/`、`docs/round7/logs/`、`spike-shots/` 后，仅剩：另一子 agent 的探针三件套（`tools/editor/u07_probe.py`、`u07-probe.html`、`u07-probe.js`）、`docs/round7/p6-u07-report.md`、`docs/round4/probes/contract-validation.json`；**`src/`、`contracts/`、`tools/gates`、`tools/subtitle`、`tools/media`、`package.json` 均无 19:25 之后的写入**（package.json mtime 12:52:14）。
- 本会话新建文件仅三份：`docs/round7/p6-inventory.md`（本文件）、`docs/round7/logs/p6-baseline-20261128-192910.log`、`docs/round7/logs/p6-fingerprint-before.json`；`out/` 为 `npm run build` 自然产物。
- transparent 检查器固定覆写三张 spike-shot PNG（tools/electron_transparent_check.js:188,194,211）；运行前已备份至临时目录并记录 sha256，跑完后恢复，复核三张 PNG 哈希与运行前一致。
