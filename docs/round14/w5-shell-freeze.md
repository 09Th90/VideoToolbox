# W5 全局壳冻结基线（Round14，Organizer 冻结，Worker 只读遵守）

本文件是四路页面 Worker 的**硬约束**。壳层（顶部栏 / 导航 / 状态栏 / 全局令牌）已由 Organizer 按 v3.4.0 基线逐像素冻结，
Worker **不得**修改下列文件：`styles/tokens.css`、`styles/chrome.css`、`styles/base.css`、`src/App.tsx`、
`src/ui/Icon.tsx` 的既有图标、`shared/ipc-contract.ts`、`shared/types.ts` 的通道类型、`preload/index.ts`、
`main/ipc.ts`、`main/ipc/features/*`、`package.json`、`tools/gates/p0-gate.mjs`、`docs/round14/**`。

## 1. 冻结尺寸（实测自 docs/round14/refs/home.png 逐像素采样）

| 元素 | 值 | 证据 |
| --- | --- | --- |
| 标题栏高 | 48px，底部 1px `#31353b` 分隔线 | y=47 处整行 `#31353b` |
| 导航宽 | 200px，直通窗口底部（覆盖状态栏行） | HomePage x=200；x<200 在 y=728 仍是 `#1a1d21` |
| 状态栏高 | 26px，**只占内容列**（x≥200），底色 `#14171a` | y≥703 时 x=100 为 `#1a1d21`、x=600 为 `#14171a` |
| 导航项 | 36px 高 / 间距 4px / 内边距 0 16px / 圆角 6 / 图标 16 / 文字 12px | 项框 56..92、文字 x 48 起 |
| 导航分组线 | 实时字幕与字幕处理之间 1px `#31353b`，margin 1/2 | y=217 |
| 导航选中底 | `rgba(255,255,255,.04)` → 实测 `#23262a` | y=74 行采样 |
| 标题栏左 | 8px 起 home 按钮 32×32（图标 16），logo 16×16 在 x=59 | 簇 (16,31)(59,74) |
| 面包屑 | 12px / 400 / `#e7e9ec`，左边界 x≈220 | ink x220..314, y18..29 |
| 窗口按钮 | 3 个 46×48（最小化 / 最大化-还原 / 关闭），图标 12px；贴靠布局浮层挂在「最大化-还原」按钮 hover 上 | 图标簇中心 1065/1111/1157 |
| 状态栏文字 | 10px / `#9ba0a8`，左起 x=222，右端 1161 | 组宽 40px「本地模式」 |

## 2. 页面级配色（按 screen 采样，Worker 逐屏照抄）

- 内容区底：`#1a1d21`（14/17 屏主导色）。下沉块用 `--window-bg` `#14171a`。
- 卡片：通用 `#202328`；设置页卡片 `#272a2e`；首页主卡 `#31353b`；引擎工作台（转录/翻译/校准）底 `#202328`、内层面板 `#2d3035`。
- 文字：主 `#e7e9ec`、次 `#9ba0a8`、弱 `#8a9097`。
- 强调色：`#45c877`（默认亮绿）；链接/次要强调在基线里出现过 `#2f8d63`（首页「查看日志」），按屏取。
- 圆角：卡片 10、控件 6、分段容器 7、徽标 6。

## 3. 字号体系（Qt 像素值，Electron 直接同值）

20（页标题 600）/ 14（卡片主标题 600）/ 13（分区标题 600）/ 12（正文 400）/ 11（次级 400）/ 10（说明 400）/ 9.5（极小）。
行高：页标题 1.4（20px → 28px），说明 1.3~1.5 按 ref JSON 的 `h` 反算。

## 4. 间距

页头 `padding: 16px 22px 0`；滚动体 `padding: 10px 22px 14px`；卡片内边距 14/12/14；卡片间距 10；
控件高 30（输入框在首页主卡为 40、宽 552 + 40×40 主按钮）；页边距左 22（内容区 x=222 起）。

## 5. 取数方式（唯一可信来源）

```powershell
# 基线控件树（真实 Qt 几何/字号/颜色）
Get-Content docs\round14\refs\<id>.json      # controls[]: class/objectName/text/geometry/font{pointSize,pixelSize,weight}/fg/bg
# 基线截图
docs\round14\refs\<id>.png                    # 17 屏 + library-empty / pipeline-empty
```

需要看像素级差异时（**必须经锁**，避免并发 build 互相破坏产物）：

```powershell
node tools/visual/locked.mjs npm run build
node tools/visual/locked.mjs npx electron tools/visual/capture_ts.js --only=<id>[,<id>]
python tools\visual\diff.py --ref docs\round14\refs\<id>.png --actual docs\round14\shots\<id>.png --out .cache\round14\diff-<id>.json
# 输出 ssim / pixelRatio / 热点；--bbox <id> 会给控件级 dx/dy/dw/dh
```

## 6. 新增 IPC 能力（Organizer 已落地，Worker 直接调用，**不得新增通道**）

契约 37 → **40** 个通道。渲染层可用：

```ts
// 1) 设置页一次性动作（真实副作用：文件系统 / 对话框 / 网络）
await window.api.action({ op: 'cookieDetect', browser?: 'edge'|'chrome'|'firefox' })
// op: cookieDetect | cookieImport | cookiesOpen | cookiesTemplate
//   | engineWorkdirPick | dataRootPick | dataRootApply | checkUpdate
// → { ok, op, message, path?, count?, detail?, update?{current,latest,hasUpdate,url,publishedAt?,notes?} }
// cookieImport / dataRootApply 需带 path；dataRootApply 写 <PythonRoot>/data_dir.txt 指针

// 2) Agent Host 生命周期 + 只读 RPC
await window.agentHost.control({ action: 'start'|'stop'|'restart'|'status'|'capabilities'|'rpc', method?, params? })
// → { ok, status: AgentHostStatus, result?, methods?, error? }
// 状态事件仍走 window.agentHost.onStatus

// 3) 自动化命令（Python CLI + 本机假投稿服务；永不真发 B 站）
await window.api.run({ action: 'harnessProbe' })                        // status --json
await window.api.run({ action: 'visionPlan', sourcePath, shotSec? })    // info --json → 切镜
await window.api.run({ action: 'biliDryRun', payload:{materialDir?, videoPath?, title?, desc?, tags?, tid?, cover? } })
await window.api.run({ action: 'biliFakeSubmit', payload:{...} })       // POST 127.0.0.1:8791（VT_FAKE_BILI_ENDPOINT 可改）
// → { ok, action, message, plan?, vision?, response?, error? }
```

## 7. 验收口径（每屏都要过）

1. 与 `refs/<id>.png` 同尺寸 1180×729；关键控件 bounding box 偏差 ≤ 2px（`diff.py --bbox`）。
2. 颜色/字号与 `refs/<id>.json` 一致（`fg`/`bg`/`pixelSize`/`weight`）。
3. SSIM ≥ 0.985（`diff.py` 输出的 `ssim`）。
4. 每个可见控件都有可点击/可输入的 smoke 用例（随页面测试交付）。
5. 用户可见文案禁止出现「未接入 / 占位 / 敬请期待 / 暂不支持」。
6. 不得整页 `disabled`；不得把失败态写成假成功。

## 8. 汇报格式

每路返回：逐屏表格（id / SSIM / 最大 bbox 偏差 / 未解释差异条数）、接线清单（控件 → 真实通道 → 证据）、
未验证项（不得把没跑过的写成已通过）、文件清单（绝对路径）。

## 9. 每类页面的骨架几何（从 refs/*.json 直接读出的容器链，**照抄**）

页面根一律是 `x=200 y=48 w=980 h=655`（即内容列 980×655）。下面是各类页面在根之内的真实层级与内边距：

| 页面族 | 容器链（class x,y,w,h） | 内容首行落点 |
| --- | --- | --- |
| 首页 home | `HomePage 200,48,980,655` → 主卡 `UICard 222,132,634,331`／次卡 `UICard 222,473,936,97` | 页标题 (222,64)；内容 x=222 |
| 视频库 library | `ScrollPage 200,48,980,655` → `FlatPageBody 222,60,936,629` → `FlatSection 222,60,936,98` → `ScrollArea 222,198,936,491` | 区块 x=226（FlatSection 内再让 4） |
| 实时字幕 live | `ScrollPage` → `ScrollArea 222,60,936,629` → `FlatPageBody 222,60,924,817` → `FlatSection 226,62,908,194` / `226,268,908,109` / `226,389,908,326` | 区块 (226,62) |
| 流水线 pipeline | `TabPage 200,48,980,655` → `ScrollArea` → `FlatBody 200,48,980,655` → `FlatSection 222,144,936,134` / `222,288,936,82` / `222,380,936,149` → `LogView 222,539,936,150` | 首块 (222,144) |
| 引擎三页 transcribe/translate/calib | `SubtitlePage 200,48,980,655` → `EngineScroll 222,62,936,627` → `FlatSection` → `EngineHost 234,72,912,607` → `SegmentedWidget 264,82,852,33` → `QStackedWidget 264,121,852,528` → `CommandBar 273,130,834,34` | 分段条 (264,82) w=284×3；工具条 (273,130) |
| 设置六页 settings-* | `ScrollPage 200,48,980,655` → `ScrollArea 222,121,936,570` → `FlatBody` → `FlatSection 226,167,920,***` | 页头占 48..121（73 高），卡片 x=226 y=167 起 |
| AI 托管 harness | `HarnessPage 200,48,980,655` → 视口 `200,48,968,643` → 卡片 `222,62,924,174` / `222,246,924,255` / `222,511,924,321` | 卡片 x=222 w=924 |
| 自动化 automation | `AutoVisionPage 200,48,980,655` → `ScrollArea 222,62,936,627` → `UICard 226,64,908,565` / `226,641,908,626` | 卡片 x=226 w=908 |

推导规则（三处内边距叠加，别用「看起来差不多」估）：
- 通用页：页面内让 `(22,14)` 到 `(222,62)`；区块卡再让 `(4,2)` 到 `(226,64)`；设置页滚动区顶从 y=121 起（页头更高）。
- 引擎页：`(22,14)` → `(12,10)` → `(30,10)` → 内容 `(264,82)`；工具条再让 `(9,9)`。
- 卡片高度照 ref 写死，内部放不下就做卡内滚动，**不允许由内容撑高**（撑高会把后续卡片整体推下去，这是本轮返工的主因）。

## 10. 批量像素审计（Organizer 新增，Worker 直接跑）

```powershell
python tools\visual\audit_screens.py                 # 全量 19 张
python tools\visual\audit_screens.py --only=home,library
# 产物：docs\round14\visual-diff-ledger.json
# 每屏：ssim / pixelRatio / maxPositionDelta / maxBBoxDelta / controlsCompared /
#       stretchedContainers / worstPairs（最差 5 个控件）/ missingInActual / verdict
```

判定：`maxPositionDelta ≤ 2`、`maxBBoxDelta ≤ 2`、`missingInActual` 为空、`ssim ≥ 0.985`。

两个必须知道的口径坑：
1. `refs/<id>.json` 的 `controls[]` 含 **QStackedWidget 里所有隐藏页**的子控件，比对前必须过滤 `visible === true`，否则会误报大批「实现侧缺失」。
2. `diff.py --bbox` 以 `(text, class)` 为键，而实现侧截图 JSON 只有 `boxes[]`（DOM 盒模型、无 class），键必然对不上。批量审计器已内置「文本唯一锚点」兜底：只比位置（dx/dy）与尺寸（dw/dh），并把「Qt 里被拉伸到整行宽的容器」（ref.w ≥ 300 且比实现侧宽 40 以上）单列为 `stretchedContainers`，不判为错位。

## 11. Round15 用户明确覆盖壳层几何冻结（2026-12-04）

**本节是覆盖声明，与上文冲突时以本节为准。**

Round14 把「外壳 + 全页面几何」逐像素冻结在 1180×729。Round15 用户明确提出新需求：双击标题栏最大化后
内容必须随窗口铺满、随宽高增长，不允许固定像素把内容堆在左上。因此以下冻结项**被用户明确覆盖**：

| 原冻结项 | Round15 状态 |
| --- | --- |
| 壳层尺寸写死 200 / 48 / 26 | 改为 clamp 令牌：`--nav-w clamp(200px,13.6vw,248px)`、`--titlebar-h clamp(48px,3.2vw,56px)`、`--statusbar-h clamp(26px,1.7vw,30px)`；**1180×729 下实测仍是 200 / 48 / 26** |
| 页面容器与卡片宽度写死（1240 / 980 / 924 / 908 / 641 / 292 …） | 改为 `minmax(0,1fr)` + `clamp()` + `auto-fill/auto-fit`；1180 下关键基线（首页 634/292、实时字幕 908、编辑页 421/641/292/150）仍精确保持 |
| `maxPositionDelta ≤ 2` / `maxBBoxDelta ≤ 2` / `ssim ≥ 0.985` 全量适用 | 1180×729 只对外壳与上表基线几何、以及**颜色 / 字号体系 / 圆角**继续按 ≤2px 口径验收；宽屏布局属于新增能力，不参与与 Qt 基线的像素比对 |
| 视频库单列 286px 卡（`docs/round14/shots/library.png`） | **有意变更**：改为 `repeat(auto-fill,minmax(264px,1fr))`，1180 下 3 列。属设计修正，不是回归 |

仍然有效的冻结项：颜色令牌与语义、字号体系（20/14/13/12/11/10/9.5，正文 12px 不整体放大）、圆角（卡 10 / 控件 6 /
分段 7 / 徽标 6）、导航与窗口按钮的形状与交互。

新增回归门禁：`tools/visual/responsive-audit.js` 四尺寸（1180×729 / 1440×900 / 1920×1080 / 2560×1440）×
21 屏（Round14 的 19 屏 + 音画合并 / 视频切片两个面板屏），断言外壳基线、关键帧、root 溢出、元素越界、
主内容右边界占比。设计与实测记录见 `docs/round15/responsive-layout.md`。
