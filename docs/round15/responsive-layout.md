# Round15 响应式布局改造（最大化 / 全屏自适应）

> 目标：窗口双击最大化（或拖大）之后，内容随宽高铺满、不再堆在左上；同时 1180×729 基线不被破坏。
> 冻结文档的覆盖声明见 `docs/round14/w5-shell-freeze.md` §11。

## 1. 口径

用户选定的是**混合放大**：外壳与控件轻微放大（上限约 +15%），内容区流式铺满。因此：

- 放大对象：导航宽 / 标题栏高 / 状态栏高 / 控件高 / 页边距 / 标题字号。
- 不放大对象：正文 12px、说明 10px、次级 11px。长文与表格按原字号重排，避免整体等比放大导致的换行变形。
- 不变化对象：颜色令牌、圆角（卡 10 / 控件 6 / 分段 7 / 徽标 6）、图标尺寸。
- 1180×729 仍是基线档：外壳 200 / 48 / 26，首页 634 + 292，实时字幕 908，编辑页 421 / 641 / 292 / 150，全部由
  `tools/visual/responsive-audit.js` 逐值断言（超出 ±2px 直接 FAIL）。

## 2. 令牌（`styles/tokens.css`）

| 令牌 | 取值 | 1180 解析值 | 1440 | 1920 | 2560 |
| --- | --- | --- | --- | --- | --- |
| `--nav-w` | `clamp(200px, 13.6vw, 248px)` | 200 | 200 | 248 | 248 |
| `--titlebar-h` | `clamp(48px, 3.2vw, 56px)` | 48 | 48 | 56 | 56 |
| `--statusbar-h` | `clamp(26px, 1.7vw, 30px)` | 26 | 26 | 30 | 30 |
| `--ctl-h` | `clamp(30px, 2.1vw, 34px)` | 30 | 30 | 34 | 34 |
| `--page-pad-x` | `clamp(22px, 1.7vw, 32px)` | 22 | 24.5 | 32 | 32 |
| `--page-pad-y` | `clamp(10px, 0.8vw, 14px)` | 10 | 11.5 | 14 | 14 |
| `--gap-card` | `clamp(10px, 0.8vw, 14px)` | 10 | 11.5 | 14 | 14 |
| `--fs-title` | `clamp(20px, 1.35vw, 24px)` | 20 | 20 | 24 | 24 |
| `--fs-section` / `--fs-card-title` | `clamp(13px, 0.95vw, 15px)` | 13 | 13.7 | 15 | 15 |

窗口根尺寸与「界面缩放」：

- `html / body / #root` 全部 `width:100%; height:100%`；`.app-frame` 由 `100vw/100vh` 改 `100%/100%`。
- 缩放不再给 `<html>` 挂 `zoom`，改为 `#root { width: calc(100% / var(--user-scale,1)); height: calc(100% / var(--user-scale,1)); zoom: var(--user-scale,1) }`，
  `App.tsx` 只把 `ui.scale` 写成 `--user-scale`。125% / 150% 不再把布局撑出窗口。

## 3. 断点与流式规则

| 断点 | 规则 |
| --- | --- |
| `<=1080px` | 保留原有窄屏折叠（首页单列、设置入口 2 列等） |
| 默认（1180 基线） | 所有页面按基线几何，只把页边距/控件高换成令牌 |
| `min-height: 800px` | 编辑页 `.ed-hsplit` 由固定 421 改为吃余高，视频区随之增长 |
| `min-height: 900px` | 流水线日志区、AI 托管日志区吃余高 |
| `>=1440px` | 去掉设计稿限宽，页面容器/表格/输入框吃满；卡片网格按 `auto-fill/auto-fit` 自动加列 |
| `>=1680px` | 设置入口网格 3 → 4 列 |
| `>=2240px` | 设置入口网格 4 → 5 列 |

统一手法：

1. 限宽（1240 / 980 / 924 / 908 / 641 / 292 …）改为 `max-width:none` 或令牌；
2. 固定双列改 `minmax(0,1fr) + clamp(下限, 比例, 上限)`，1180 时数值回到基线；
3. 卡片网格改 `repeat(auto-fill|auto-fit, minmax(下限,1fr))`；
4. 固定行宽改 `flex:1 1 auto; min-width:0`，按钮保留最小宽只允许按上限伸展；
5. 绝对定位卡片（AI 托管 / 自动化）改 flex 文档流，用 padding / gap / min-height 复现原坐标间距；
6. 页面级左右留白统一引用 `--page-pad-x`，不再各写 22 / 24 / 26 / 30。

## 4. 每页改法

| 页面 | 改动 | 1180 结果 |
| --- | --- | --- |
| 外壳（W0） | `--nav-w/--titlebar-h/--statusbar-h` 令牌化；`.app-frame` 100%；导航项 `clamp(36px,2.4vw,40px)` | 200 / 48 / 26 不变 |
| 首页（W1） | `.home-stack` 去 `max-width:1240`；`.home-body` → `minmax(0,1fr) clamp(292px,21vw,360px)`；`.home-route` width 100%；`.hq-grid` → `auto-fit minmax(190px,1fr)`；`page-scroll` padding 令牌化 | 左 634 / 右 292 / 按钮 4×220；1920 右栏 360、左列 1238 |
| 视频库（W1） | `.lb-grid` 单列 286 + 居中 → `auto-fill minmax(264px,1fr)`；`.lb-card` width 100%；`.lb-thumb` width 100% + `aspect-ratio:16/9`；`.lb-grow` flex:1 | **3 列**（有意基线变更）；1920 → 5 列、2560 → 8 列 |
| 字幕编辑（W2） | `<800px` 高保持基线；`@media(min-height:800px)` hsplit 吃余高、video-col `1 1 641px`、video-host `flex:1`；props `clamp(292px,19vw,360px)`；timeline `clamp(150px,16vh,210px)`；drawer `clamp(200px,18vh,260px)` | 421 / 641 / 292 / 150；1920 高 769、视频列 1245、props 360 |
| 视频处理（W3） | 日志卡标题 884 → auto；`.dl-panel` 100%；表格 100% 不变 | 标题吃满卡片，文字左对齐位置不变 |
| 实时字幕（W3） | `.lv-section` 908 → `max(100%,908px)`；`.lv-actions .btn` → `flex:1 1 0` + `min/max 221/280`；WAV 行 775 → flex | 908（x=226）；1920 区块 1874 宽、按钮 280 封顶 |
| 流水线（W3） | 新增 `@media(min-height:900px)` 日志区吃余高；按钮组不拉伸 | 基线不变，900+ 高日志区变长 |
| 字幕处理三页（W3） | `pages.css`：`.engine-stack` 去 `max-width:980`；`seg-top/engine-pivot/seg-pane` padding 令牌化；`transcribe.css` 删 `.vc-note max-width:1080` | 内容列 936 → 宽屏 1608 |
| 设置（W4） | 入口网格显式 3 列 → 1680 四列 → 2240 五列；`.stg-fields.stg-cols-2 .input` `max-width:min(320px,100%)`；`.stg-card` 100% | 3 列；1920 → 4 列、2560 → 5 列 |
| AI 托管（W4） | `.hs-card` 924 → 100%；卡内 8 组绝对定位行改 flex（`padding:16px` + `margin-top:10px` 复现原坐标）；按钮定宽；`.hs-log` 吃余高、卡高 174/255/321 保持 | 卡高不变；1920 卡宽 1628 |
| 自动化（W4） | `.au-card` 908 → 100%；行/预览/日志/进度全部转文档流（`padding:12px 14px 14px`）；输入 flex、按钮 `clamp` 保最小宽；`.au-log` 吃余高、卡高 565/626 保持 | 卡高不变；顺带修掉基线里首行「环境自检」按钮被右缘裁切的问题 |
| 音画合并 / 视频切片（W4） | `.mg-page/.sp-page` 100%；outdir `max-width:min(320px,100%)`；结果表 `width:100%; table-layout:auto` | 面板通栏，表格列自适应 |

## 5. 四尺寸实测（`tools/visual/responsive-audit.js`）

### 5.1 命令与产物

```powershell
npx electron tools/visual/responsive-audit.js
# 产物：.cache/responsive/<w>x<h>/<id>.png（22 屏 × 4 档 = 88 张）+ .cache/responsive/summary.json
```

本轮（2026-12-04，轮次末版 CSS）：**88 项全 PASS，0 WARN，0 FAIL**。

### 5.2 逐屏结果（status / ratio）

`ratio` = 主内容右边界 ÷ 内容区可用宽度；`cols` 只列该屏被断言过的网格。

| 屏 | 1180×729 | 1440×900 | 1920×1080 | 2560×1440 |
| --- | --- | --- | --- | --- |
| home | PASS 0.978（hq 4） | PASS 0.980（hq 4） | PASS 0.981（hq 4） | PASS 0.986（hq 4） |
| video | PASS 0.967 | PASS 0.980 | PASS 0.981 | PASS 0.986 |
| merge | PASS 0.978 | PASS 0.980 | PASS 0.981 | PASS 0.986 |
| split | PASS 0.967 | PASS 0.980 | PASS 0.981 | PASS 0.986 |
| library | PASS 0.978（3 列） | PASS 0.980（4 列） | PASS 0.981（5 列） | PASS 0.986（8 列） |
| library-empty | PASS 0.978 | PASS 0.980 | PASS 0.981 | PASS 0.986 |
| live | PASS 0.953 | PASS 0.955 | PASS 0.972 | PASS 0.980 |
| subtitle-edit | PASS 1.000 | PASS 1.000 | PASS 1.000 | PASS 1.000 |
| pipeline | PASS 0.967 | PASS 0.982 | PASS 0.987 | PASS 0.990 |
| pipeline-empty | PASS 0.967 | PASS 0.982 | PASS 0.987 | PASS 0.990 |
| harness | PASS 0.967 | PASS 0.982 | PASS 0.987 | PASS 0.990 |
| automation | PASS 0.963 | PASS 0.971 | PASS 0.978 | PASS 0.989 |
| transcribe | PASS 0.924 | PASS 0.940 | PASS 0.956 | PASS 0.968 |
| translate | PASS 0.964 | PASS 0.972 | PASS 0.979 | PASS 0.985 |
| calib | PASS 0.924 | PASS 0.940 | PASS 0.956 | PASS 0.968 |
| settings-home | PASS 0.978（3 列） | PASS 0.982（3 列） | PASS 0.987（4 列） | PASS 0.990（5 列） |
| settings-ai | PASS 0.971 | PASS 0.977 | PASS 0.989 | PASS 0.992 |
| settings-asr | PASS 0.982 | PASS 0.985 | PASS 0.989 | PASS 0.992 |
| settings-engine | PASS 0.971 | PASS 0.977 | PASS 0.983 | PASS 0.992 |
| settings-storage | PASS 0.971 | PASS 0.985 | PASS 0.989 | PASS 0.992 |
| settings-appearance | PASS 0.971 | PASS 0.985 | PASS 0.989 | PASS 0.992 |
| settings-about | PASS 0.982 | PASS 0.985 | PASS 0.989 | PASS 0.992 |

- 最低值 0.924（transcribe / calib，1180）：右侧余量来自时间轴列与滚动槽位，不是死宽残留。
- subtitle-edit 恒为 1.000：视频区吃满 `.ed-video-col`，进度/滚动条在列内。

### 5.3 外壳几何实测

| 尺寸 | `--nav-w` | `--titlebar-h` | `--statusbar-h` |
| --- | --- | --- | --- |
| 1180×729 | 200 | 48 | 26 |
| 1440×900 | 200 | 48 | 26 |
| 1920×1080 | 248 | 56 | 30 |
| 2560×1440 | 248 | 56 | 30 |

1440 档三项仍落在 clamp 下限（13.6vw=195.8 < 200、3.2vw=46.1 < 48、1.7vw=24.5 < 26），
所以外壳在 1180/1440 完全一致；1920 起触顶 248/56/30，不再随窗口增长。

### 5.4 关键帧实测（基线冻结值 vs 宽屏）

| 断言 | 1180×729 | 1440×900 | 1920×1080 | 2560×1440 |
| --- | --- | --- | --- | --- |
| 首页 `.home-create` / `.home-route` 宽 | 634 / 292 | 878.7 / 302.4 | 1238 / 360 | 1878 / 360 |
| 首页常用入口 `.hq-btn` 宽（4 个） | 219.5 | 283.3 | 387.5 | 547.5 |
| 视频库 `.lb-grid` 列数 / 卡宽 | 3 / 304 | 4 / 288.8 | 5 / 312 | 8 / 270.5 |
| 实时字幕 `.lv-section` 宽 | 908（x=226） | 1158 | 1600 | 2240 |
| 编辑页 `.ed-hsplit` / `.ed-video-col` 宽 | 421 / 641 | 624 / 896.1 | 769.2 / 1245 | 1092 / 1885 |
| 编辑页 `.ed-props-panel` / `.ed-timeline` 高 | 292 / 150 | 292 / 150 | 360 / 172.8 | 360 / 210 |
| AI 托管 `.hs-card` 宽 / 卡高 | 926 / 174 | 1196 / 174 | 1628 / 174 | 2268 / 174 |
| 自动化 `.au-card` 宽 / 卡高 | 918 / 565 | 1178 / 565 | 1610 / 565 | 2260 / 565 |

（`.hs-card` 1180 实测 926 而非 936，差的 10px 是该页纵向溢出后出现的经典滚动条槽位，与基线一致。）

## 6. 回归命令

```powershell
# 构建（多 worker 共用 out/ 时必须走锁，禁止并发 npm run build）
node tools/visual/locked.mjs npm run build -w @vt/desktop

# 四尺寸 × 22 屏响应式审计（截图 .cache/responsive/<w>x<h>/<id>.png，汇总 .cache/responsive/summary.json）
npx electron tools/visual/responsive-audit.js
# 只跑某几屏 / 某几档
npx electron tools/visual/responsive-audit.js --sizes=1180x729,1920x1080 --only=home,library
```

### 6.1 门禁结果（2026-12-04，轮次末版）

| 门禁 | 命令 | 结果 | 证据 |
| --- | --- | --- | --- |
| 构建 | `node tools/visual/locked.mjs npm run build -w @vt/desktop` | **PASS**（tsc + vite，无 error） | `.cache/w5-build.log` |
| 类型检查 | `npm run typecheck` | **PASS**（exit 0） | `.cache/w5-typecheck.log` |
| 双击最大化 | `npx electron tools/window/titlebar-dblclick-check.js` | **PASS**（`win:maximized` 事件 [true,false]；**2026-12-15 更正**：旧版这条是假阳性，见 6.3） | `.cache/w5-dblclick.log` |
| UI 冒烟 | `npm run test:ui` | **PASS**（exit 0） | `.cache/w5-test-ui.log` |
| 视频库冒烟 | `npm run test:library:smoke` | **PASS**（exit 0） | `.cache/w5-test-library-smoke.log` |
| 透明窗口 | `npm run test:transparent` | **FAIL（= 改动前基线，非本轮引入）** 19 条，见 6.2 | `.cache/w5-test-transparent.log`、`.cache/r15-ab/transparent-head.log`、`.cache/r15-ab/transparent-r15-rerun.log` |
| 编辑页 | `npm run test:editor:electron` | **FAIL（= 改动前基线，非本轮引入）** `7-live-controls`，见 6.2 | `.cache/w5-test-editor-electron.log`、`.cache/r15-ab/editor-head.log` |

### 6.2 两项红灯的归因（A/B 实测，不是本轮回归）

做法：把本轮 13 个 CSS 临时回退到 HEAD（Round15 之前的状态）→ 重新构建 → 跑同一个检查器 → 再恢复 CSS 并重建。

| 检查 | 回退到 HEAD 后 | 本轮 CSS 下 | 结论 |
| --- | --- | --- | --- |
| `test:transparent` | FAIL，19 条 problems | FAIL，19 条 problems（逐条相同） | 同一条基线红灯，本轮未增未减 |
| `test:editor:electron` | FAIL，`7-live-controls`「倍速比 0.08 < 1.4（d1=1000, d2=80）」 | FAIL，同一项「d1=960, d2=80」 | 同一项基线红灯 |

- **透明检查**的红灯口径：检查器要求 `.page.active` 自身计算背景 `alpha=1`，而 Round10 起不透明底色改由 `.page` 的兄弟层 `.page-backdrop` / `.page-mask` 承担（`chrome.css` 里 `.page { background: transparent }`）。
  因此它对本仓库当前结构恒判失败，与窗口尺寸无关；报错里「九点采样落到 transparent 祖先链」是同一个原因。
  另：本轮有一次复跑多出「restore 后仍处于最大化」，单跑 HEAD 与本轮均未复现，判为 900ms 等待窗口下的偶发抖动。
- **编辑页检查**的红灯项是 `7-live-controls` 里的倍速比：1× 走 1s 记 960–1000ms，2× 走 1s 只推进 80ms，
  说明 2× 切换没作用到播放位置，属播放器通道问题，和布局无关（`.ed-video-host` 尺寸变化不影响 `positionMs`）。

两项都需要单独一轮修（前者是检查器口径 vs `.page-backdrop` 分层，后者是倍速下发），不在本轮响应式范围内。

### 6.3 更正：双击最大化这条曾经的 PASS 是假阳性（2026-12-15）

现象：真实双击顶栏没有任何反应，但检查器一直 PASS。

三个叠加原因：

1. `.shell-top` 当时挂着 `-webkit-app-region: drag`。Chromium 把拖拽区当非客户区（命中测试 `HTCAPTION`），**整个顶栏的指针事件被系统拿走**，渲染层收不到 `dblclick`。
2. 主窗是 `transparent: true`，Electron 对透明窗口摘掉 `WS_MAXIMIZEBOX`（PR #28207，官方文档明写「透明窗口不能双击标题栏最大化」），系统那条 `SC_MAXIMIZE` 本来就被关掉。
3. 旧检查器用 `SendMessageW(WM_NCLBUTTONDBLCLK)` 手工投消息，绕过了命中测试与真实输入链；而兜底的 `hookWindowMessage` 只吃得到 `SendMessage` 投递的消息，真实双击是 posted 消息，钩子收不到。

改法与现在的口径：

- 顶栏去掉 drag 区，拖动/双击改由渲染层 `useTitlebarGesture` 接管：位移 ≥4px 发 `win:start-system-move`（主进程 `ReleaseCapture` + `WM_SYSCOMMAND(SC_MOVE|HTCAPTION)` 进系统移动循环），双击发 `win:toggle-maximize`。
- 检查器改用 `webContents.sendInputEvent`（第二轮 `clickCount=2`）造**真实 DOM 双击**，并加一条守卫断言：`.shell-top` 的计算 `-webkit-app-region` 不能是 `drag`。
- 拖动另有一档 `--real-drag`：真实 OS 输入压住左键拖 60 DIP，断言窗口跟手（会真的动一下鼠标，约 1.5 秒，只在人工验收时跑）。2026-12-15 实测位移 53px（差值来自 4px 阈值与首帧延迟）。

### 6.4 补正：`sendInputEvent` 还漏了「顶边缩放热区」（2026-12-15 下午）

用户反馈「双击顶部依旧失败」。用真实 OS 输入复测（`--real-dblclick`）后定位到第三条独立原因：

- `sendInputEvent` 绕过 Windows 命中测试，所以顶边那段探不到。补 `WS_THICKFRAME` 之后，窗口**最上沿约 4 DIP 是原生缩放边框**（命中测试 `HTTOP`），指针事件归系统，DOM 收不到 `dblclick`；而最大化后「双击顶部还原」正是点在屏幕顶边上。
- 修法：最大化 / 还原事件里 `setResizable(!isMaximized())`。Chromium 的命中测试看 `resizable` 标志而不是窗口样式位，最大化时关掉可缩放就把这条热区收掉，双击回到客户区；还原时再开回来，四边缩放与 Aero Snap 不受影响。
- 另补一条「满屏但没最大化」的兜底：用户把窗口拖到铺满工作区时 `isMaximized()` 仍是 `false`，此时 `maximize()` 画面毫无变化（看起来就是双击没反应）；`toggleMaximizeWindow` 遇到这种状态先还原成 1180×729 基线尺寸。
- 门禁新增 `--real-dblclick`：真实 OS 输入先在面包屑双击断言最大化，再在**窗口最上沿 y=2 DIP** 双击断言还原，并断言还原后 `isResizable()` 已恢复。`sendInputEvent` 那条继续跑，两条互补。

启动方式也顺带记一笔：仓根 `electron .` 会报 `Unable to find Electron app`（根 `package.json` 没有 `main`），桌面端要从 `apps/desktop` 起（`npm start -w @vt/desktop`）。

## 7. 已知行为变化与风险

1. **视频库基线变更（有意）**：1180 由「单列 286 居中」改为 3 列 304 宽卡片，缩略图固定 16:9。
2. **`.lv-section` 的 908 下限**：1180 下实时字幕页纵向内容超出一屏会出现 10px 经典滚动条槽位，`width:100%` 会被压到 898；
   因此取 `max(100%, 908px)` 保住冻结值 908，代价是区块右缘被滚动体裁掉约 10px（与 Round14 固定 908 时的表现一致，非本轮新增）。
3. **首页常用入口只有 4 个**：`auto-fit` 在宽屏会把 4 个按钮拉宽（1920 单列 387，2560 单列 547）。属于「入口少」的内容问题，
   入口增加后会自动加列。
4. **设置字段输入宽 220 → max(320)**：1180 下 `stg-cols-2` 的输入框比 Round14 宽 100px（计划内改动），不影响布局。
5. **绝对定位转文档流**：AI 托管 / 自动化在 1180 下的行距由 `padding/gap` 复现，误差在 1–2px；卡片高度用固定 `height` 锁死，
   内容超量走卡内滚动（与原行为一致）。若后续新增字段，需要同时检查卡高是否够用。
6. **mpv 子窗对齐未在 live 态实测**：审计用的是非 live 态（无 mpv 子窗），最大化瞬间的 `usePlayerRect` 重算未观察到抖动，
   因此没有改 hook；真机加载视频后再最大化若出现错位，再补一次 `resize` 兜底。
7. **窄屏（<1080）未纳入本轮**：保留原有折叠规则，未逐屏实测。
