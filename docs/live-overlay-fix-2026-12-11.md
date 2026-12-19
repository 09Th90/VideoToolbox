<!-- @version 4.26.1 -->

# 实时字幕悬浮窗：显示裁切 + 无法调整大小（2026-12-11 修复记录）

## 一、现场问题

截图里三行字幕（history / main / sub）挤在一起、长句第二行被切掉，且用户无法拖动或缩放悬浮窗。

## 二、根因

1. **窗口高度与 CSS 盒模型不一致（主因）**
   - 旧 `measureHeight()`：`(history + main + sub) × 1.35 + 28`；
   - CSS 实际：三行 `line-height 1.3` + 上下内边距 `26 × 2 = 52` + 行距 `4 × 2 = 8`；
   - 默认字号 32 / 25 / 19 时，窗口约 **131px**，内容需要约 **159px**；每行还带 `overflow:hidden`，flex 一收缩就把字形上下切掉；
   - 高度按“每行只占一行”写死，**长句换行不会长高**，截图里蓝色英文的后半行就是这样消失的。

2. **无法调整大小**
   - 窗口 `resizable:false`，渲染页没有任何拖拽 / 缩放把手；
   - 唯一入口是右键菜单和滚轮 ±2 字号；滚轮在 `focusable:false` 的置顶窗上还受 Windows「悬停滚动非活动窗口」设置影响；
   - 页面「运行状态」卡只回显字号，没有可点的尺寸控件。

3. **无法移动**：无边框透明窗没写 `-webkit-app-region: drag`，也没有自绘拖动，`movable:true` 对鼠标拖动不生效。

4. **附带**：首显悬浮窗时主进程没有历史字幕缓存，要等下一条 cue 才出字；最新一条是 interim 时 history 会误删最后一条终版。

## 三、修复内容

### 1. 高度自适应（根治裁切）

- `overlay.html`：三行外包 `#ov-content`；
- `overlay.css`：根节点 `height:auto; min-height:100%`，底对齐；去掉每行 `overflow:hidden` / `text-overflow`；`line-height:1.3`；
- `overlay/main.ts`：每次 `render()` 后 rAF 量 `#ov-content` 高度 + computed 上下内边距，经 `overlay:content-height` 上报；内容为空不上报，变化 ≤1px 不上报；
- `live-overlay.ts`：
  - `setContentHeight()`：clamp 到 `[minHeight(font), 工作区高−80]`；
  - 锚定规则：下半屏保底边（向上长高），上半屏保顶边；
  - `computeMinHeight()` = `round((history+main+sub)×1.3) + 8 + 52`，与 CSS 逐项对齐；
  - `show()` 恢复持久化 bounds 时不再按字号重算高度（避免覆盖用户 / 巡检写入的几何）。

实测：2048px 宽、默认字号下三行实际为 25 + 83 + 65 = 180.9px 内容 + 52 内边距 = **232.9px**；旧公式只给 **~160px**，等于裁掉 73px。

### 2. 宽度与位置（自绘，不启用原生 resize）

- 左右各 10px 热区（`ew-resize`，hover 微亮）：
  - 拖右边缘 → `resizeWidth(delta, 'left')`；拖左边缘 → `resizeWidth(delta, 'right')`；
  - 主进程 clamp 到 `[320, 工作区宽]`，改 x/y 后 `setBounds` 并落盘；
- 卡片任意位置按住拖动 → `moveBy(dx, dy)`（rAF 节流）；
- 可见性兜底：与任一显示器工作区交集 <35% 时回默认底部居中；
- 右键菜单顶部加灰色提示「拖动移动 · 左右边缘调宽」，原「回到屏幕底部 / 鼠标穿透 / 字号 ±2 / 隐藏」保留。
- 透明无边框窗在 Windows 上原生 resize 不可靠，`resizable:false` 保持不变。

### 3. 页面尺寸控件

「运行状态」卡新增一行：**字号 −/+、宽度 −/+**，右侧回显当前 `宽 × 高`；不可用时禁用。字号与宽度命令走 `live-api.ts → window.liveControls`，与滚轮 / 右键菜单同源。

### 4. 首帧与 history

- 主进程缓存最近一帧 `live:cues`（截最近 8 条），overlay `did-finish-load` / `show()` 时补发；
- `deriveLines()`：最新 cue 为 interim 时，history 从全部终版取最近 2 条，不再误删最新终版。

### 5. 契约

overlay 平面由 send 5 + event 1 扩为 **send 8 + event 1**：

| 通道 | 方向 | 用途 |
| --- | --- | --- |
| `overlay:resize-width` | send | `{delta, anchor}` 宽度增量 |
| `overlay:content-height` | send | 渲染层实测内容高度 |
| `overlay:move-by` | send | 自绘拖动位移增量 |

仍属独立窗口平面，不计业务通道（业务 35 不变）。

## 四、验证

- `npm run build -w @vt/desktop`：通过（tsc 双 project + electron-vite build）。
- `npm run test:live:contract`：7/7 通过（overlay 通道数 9）。
- `npm run test:live:overlay-store`：8/8 通过（新增纯几何用例：宽度 clamp / 三锚点、移动可见性、内容高度锚定、minHeight 与 CSS 对齐）。
- `electron tools/live/overlay-fit-check.js`：全部通过（证据：`docs/live-overlay-fix/overlay-fit.json` + `overlay-fit.png`）
  - 2048px 宽：三行 2/2 行换行，窗口 234px，内容 232.9px，`innerH` 与内容差 1.1px，三行 rect 不越界；
  - 调窄到 600px：窗口自动长到 440px（内容 438.3px），仍不裁字；
  - 宽度 600 落盘到 `live_overlay.json`；
  - 最新一条为 interim 时 history 仍有两条终版。

> 说明：接用户「不允许启动新的程序」指令后，未再重复运行 `test:live:electron` 的 60s 稳定巡检；该脚本的静态断言（窗口选项、字号公式、原子写、状态文件）与本次改动已逐项核对，运行期几何用例由上面的 `overlay-fit-check` 覆盖。

## 五、改动文件

- `apps/desktop/src/main/services/live-overlay.ts`
- `apps/desktop/src/main/ipc/features/live.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/shared/live-contract.ts`
- `apps/desktop/src/shared/types.ts`
- `apps/desktop/src/preload/index.ts`
- `apps/desktop/src/renderer/overlay.html`
- `apps/desktop/src/renderer/src/overlay/{main.ts,overlay.css,composition.ts}`
- `apps/desktop/src/renderer/src/features/live/{live-api.ts,use-live.ts,page.tsx}`
- `apps/desktop/src/renderer/src/features/live/components/StatusCard.tsx`
- `apps/desktop/src/renderer/src/features/live/styles/live.css`
- `tools/live/{contract.test.ts,overlay-store.test.ts,overlay-fit-check.js}`
- `package.json`（新增 `test:live:overlay-fit`）
- `docs/round9/live-adr.md`（A.8 / A.12）
- `docs/程序说明书(用户版).md`（10.3）

## 六、二次修复：双语两行 + 拖动 / 拖宽可靠性（同日）

用户验收反馈两件事：**拖动和拖边框仍然无效**；**显示数量不对，要双语两行，不要三行**。

### 1. 双语两行（覆盖 D-5 的三行口径）

- `overlay.html` 删除 `#ov-history`；`composition.ts` 只派生 `main/sub`，删除 history 连接符、160 字截断与 history 字号；
- main 空仍退回 sub，sub==main 仍隐藏 sub，degraded 仍用 `#FFB86C`；
- `computeMinHeight` 改为两行：`round((main+sub)×1.3) + 4 + 52`；`OVERLAY_GAP_Y` 8 → 4；
  - 默认 32/25：**130px**；14/12：**90px**；
- 真实高度仍由渲染层实测上报，长句换行照常自动长高。

### 2. 拖动 / 拖宽为什么还是"没反应"

排查结论分两层：

1. **运行实例可能仍是旧构建**：Electron 主进程和已打开的 overlay 页面都不会热更新；`data/live_overlay.json` 里仍留着 `h:131`（旧公式 32/25/19 三行的结果），说明该状态至少由旧窗口写过。改完源码后必须**完全退出再启动**才会加载新窗口；只刷新页面或重新显示悬浮窗不够。
2. **新构建里原来的拖动入口太"隐形"**：只有自绘 pointer 拖动和 10px 全透明边条，`focusable:false` 的置顶透明窗上任何一环不灵，用户都只会看到"拖不动"。

二次修复把"必须依赖 pointer 事件"的面收窄，并给出多条退路：

- **顶部 14px 原生拖拽条** `#ov-drag`（`-webkit-app-region: drag`）：由 Windows 命中测试直接走 `HTCAPTION` 拖动，不经过渲染层 pointer；顶部中央有一条 36×3 的小横线作为可见把手；
- 卡片其余区域仍保留自绘 pointer 拖动（`moveBy`）；
- **左右边条加 1.2% 白底**，底部新增 **18×18 斜角把手**（左右各一，`nesw/nwse-resize`，拖动的同样是宽度）；边条 hover 仍会亮起竖线；
- 右键菜单新增 **宽度 +80 / −80**，作为不依赖拖拽的宽度入口；
- `win.on('system-context-menu')` 拦截非客户区右键，顶部拖拽条上右键也能弹出同一个菜单；
- 页面「运行状态」在穿透开启时显示 **取消穿透** 按钮——穿透态下悬浮窗收不到任何鼠标事件，页面是唯一出口。

### 3. 怎么确认跑的是新构建

新悬浮窗有三个肉眼可辨的标志：

1. 顶部中央有一条小横线（拖拽把手）；
2. 底部左右两角各有一个 `⌟` / `⌞` 斜角标记（拖宽把手）；
3. 只显示两行字幕（原文 + 译文），不再有灰色"上一句"。

如果看不到这三个标志，说明当前窗口仍是旧实例：完全退出程序（托盘也要退），重新 `npm run dev` 或重新打包安装后再试。

### 4. 验证状态

- 源码层：`deriveLines` 两行化、`computeMinHeight` 130/90、拖拽条 / 边条 / 斜角 / 菜单宽度项 / 取消穿透入口均已落地；
- `tools/live/overlay-fit-check.js` 已加三类断言：拖拽条 / 边条 / 斜角存在且边条有绘制像素、`moveBy` 端到端挪窗、只显示两行且旧 history 文案不出现；
- **已重新构建**（`npm run build -w @vt/desktop`：tsc 双 project + electron-vite 通过），`out/main` / `out/preload` / `out/renderer` 均含本轮代码；
- `npm run test:live:overlay-store` 8/8、`npm run test:live:contract` 7/7 通过；
- **受“不允许启动新的程序”约束，没有启动 Electron 跑 `test:live:overlay-fit`**；需在完全退出并重启后的实例上人工验收（顶部横线 / 底部斜角 / 仅两行三个标志）。

## 七、三次修复：专有名词粗校 + 未翻译字幕（同日）

用户反馈：**实时字幕专有名词错**（如「碎凯」应为「隧铠」），且**不少字幕没有翻译就输出**。

### 1. 专有名词：翻译前单行粗校 + 输出前双语对粗校

- `engine/src/features/live/backends/cloud.py`
  - ASR 出原文后先 `Calibrator.calibrate(text)`：中文行归正错形（`碎凯→隧铠`），英文行先修 ASR 断词/英文术语；**必须在翻译前**，否则错专名会被翻译器带进译文。
  - 翻译完成的终版不再单独校译文，统一交给 `LiveService._emit` 的双语对出口。
- `engine/src/features/live/calib_adapter.py`
  - 新增 `calibrate_pair(main, sub)`：中文行套 `BILINGUAL_TERMS + CONTEXT_MAP（另一语言行作锚）+ WORD_MAP`；外文行套 `EN_ASR_SPLIT_FIXES + EN_LINE_TERM_FIXES`（仅 `bi` 模式）；
  - 两行都中文时只用术语表，不拿中文互作锚；两行都外文时只修外文行，绝不把英文名改成中文；
  - 单行 `calibrate(text)` 保留，中文行同口径，外文行不再直接跳过。
- `engine/src/features/live/service.py`
  - `_emit` 在去重前对每对 `main/sub` 调 `calibrate_pair`，本地/云端、预识别/终版统一走同一出口。
- 词表补充
  - `calib_core/data/bilingual.py`：`碎凯/遂凯/穗凯 → 隧铠`（鸣潮 4.0 穿戴式机甲官方中文）；
  - `calib_core/data/misc.py`：`Sui Kai/Suikai/Sui-Kai → Mecha Suit`（官方英文名，英文行归正）。

### 2. 未翻译字幕：删除翻译前单语上屏

`cues.jsonl` 实测每句都有两条：先一条 `degraded:true`（只有原文、`sub` 为空），约 0.5–2s 后才来双语终版。悬浮窗在这段窗口里显示的就是**无译文行**。

- `CloudBackend.produce` 删除 `on_partial` 单语预上屏；
- 预识别段 `interim` 也先翻译，翻译失败直接不上屏（返回 `[]`），不再输出「只有原文」的预识别行；
- 终版翻译为空时补一次 0.15s 重试；
- `EdgeTranslator.translate` 增加 512 条原文→译文 FIFO 缓存，减少预识别/终版同句重复请求与空响应抖动。

### 3. 生效条件与验证状态

- 本轮改的是 **Python 引擎源码**，不需要重新构建 Electron；但运行中的 Python 实时字幕进程不会热加载，需在页面**停止实时字幕再启动**（或完全退出程序重开）才生效。
- 遵守用户「不允许启动新的程序 / 不允许动电脑」约束，**未启动 Python/Electron 做运行期验证**；已做源码级核对：
  - `CloudBackend` 已无 `on_partial` 调用，`interim` 分支先翻译后上屏；
  - `_emit` 的双语对校准位于去重之前；
  - `BILINGUAL_TERMS` / `EN_LINE_TERM_FIXES` 新增键无重复定义。
- 当前运行实例（19:27:36 启动）加载的是 19:26 构建：overlay 窗口实测 `1118×125`，字号 30 时两行最小高度正好 125px，说明**双语两行构建已加载**；拖动/拖宽仍未在当前实例上人工验收（用户未允许操作桌面）。

