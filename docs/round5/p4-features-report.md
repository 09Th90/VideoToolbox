# P4 实现报告：download / merge / split 三积木 + mock 退役（R5/I4）

- 日期：2026-11-28
- 范围：`src/renderer/src/features/{download,merge,split}` 全新生产代码、`ui/FileSlot` + `ui/DirField` + `lib/clipboard` 共享上移、legacy download mock 退役
- 契约：`docs/round5/media-adr.md`（§5 op / §6.2 DTO / §6.3 事件 / §7 队列与目录 / §8 panel）、`contracts/feature.schema.json`（panel 修订案）
- 结论：**typecheck 通过（exit 0）；blocks:scan 14 规则 0 violations；test:home 4/4；7 份 feature.json 过 Draft202012 schema（含 panel 负例 2 条被拒）；DownloadPage / DL_LOGS / MG_LOGS 零残留引用**

---

## 1. 交付清单

### 1.1 features/download（视频处理宿主页，接管 legacy download）

| 文件 | 说明 |
|---|---|
| `feature.json` | id=download、title=视频处理、nav{label:视频处理,section:top}、order 10、icon download；services 6 项（见 §3.2）、settings ["dirs.download"]、ui.entry ./page.tsx |
| `api.ts` | 唯一 IPC 出口：probeQualities / startDownload / cancelDownload（信封透传，桥缺失返回 host-not-ready 失败，不伪造成功）、readDownloadDir（settings:get → dirs.download）、saveDownloadDir（settings:patch）、剪贴板（re-export lib/clipboard）；`mediaHostIssue()` 自检 |
| `hooks/useDownloadWorkspace.ts` | 任务状态机（排队中/下载中/取消中/已取消/完成/失败，无暂停/继续）；事件按 `ProgressPayload.label` 的 `[jobId] ` 前缀归属任务行；scope=download 日志单桶 1500 行上限；校验链照 Qt（http → 已检测且 URL 一致 → 已选档 → 本地查重 url+formatId 并自动选中已有行）；duplicate-queue 兜底移除新行并选中旧行；取消：置「取消中」→ downloadCancel → 终态由 start 的 Promise 收口，取消失败回滚状态；partialOutput=true 显示「存在残留」徽标 + 日志 |
| `components/DownloadForm.tsx` | 链接 + 粘贴（clipboard.readText catch 降级 toast）+ 保存位置（DirField：快照显示 / 浏览 onPick / 键盘 onCommit，均 settingsPatch 写回 + toast）+ 检测画质（进行中禁用）+ 画质单选 + 字幕开关默认开 + 整体进度条（跟随选中任务）+ 并行上限 2 只读文本 |
| `components/QualityList.tsx` | `{height}p {fps}fps   ~{size}   （最高，推荐）` 首档标记；空态占位「粘贴链接并点『检测画质』，这里会列出可用格式」 |
| `components/TaskTableCard.tsx` | 8 列任务表（任务/链接/画质/进度/速度/剩余/状态/保存位置），无值「—」，行选中，取消选中按钮；保存位置列「复制」按钮（clipboard.writeText catch 降级 toast，完成不自动打开文件夹） |
| `page.tsx`（61 行） | 下载本体 → 日志卡 → `shell.listPanels('download')` 顺序纵向装配 merge/split（h2 label + `shell.mountPanel`，ADR §8.4 写法）；不渲染一级分段；不 import 兄弟积木 |
| `styles/download.css` | `dl-` 前缀局部样式 |
| `README.md` | 职责 / 服务依赖 / 事件约定 / 契约裁剪记录 |

### 1.2 features/merge（音画合并，panel slot=merge order=10）

| 文件 | 说明 |
|---|---|
| `feature.json` | nav{show:false}、panel{host:download,slot:merge,order:10,label:音画合并}、order 400、icon merge、services [merge.run]、settings [] |
| `api.ts` | runMerge 薄包装（host-not-ready / engine-error 信封）、subtitleTypeOf（ssa 归一 ass、其它格式 null）、buildManualPairs（audioType 恒 auto，服务实测编码） |
| `hooks/useMergeWorkspace.ts` | auto/manual 双模式；auto 校验输入目录必填；manual 校验视频/音频必填 + 不支持字幕忽略提示；partial → 「部分成功」横幅 + warn（不得显示为完成）；warnings 原样进日志（含 -shortest 截短警告）；运行独占期收 scope=download 事件（过滤 `[dl-` 前缀的下载队列日志 / `[` 前缀的下载进度） |
| `components/MergeForm.tsx` | Segmented 自动/手动；自动：输入/输出目录（DirField）+ ASS Combo（烧录为硬字幕 burn / 封装为 MKV mkv / 忽略 ignore）+ 强制 Switch + 开始合成；手动：FileSlot 视频/音频/字幕三槽 + ASS Combo + 输出目录 + 开始合并 |
| `components/MergeResultCard.tsx` | 结果 items 表（视频/音频/字幕/输出/状态/模式/时长/大小/错误）+ okCount/failCount + outDir 复制路径 + 部分成功横幅 + warnings 列表 |
| `page.tsx`（45 行） | panel 形态：无页面级标题/导航；`data-panel-slot="merge"` |
| `styles/merge.css` | `mg-` 前缀 |
| `README.md` | 职责 / 裁剪记录 |

### 1.3 features/split（视频切片，panel slot=split order=20）

| 文件 | 说明 |
|---|---|
| `feature.json` | nav{show:false}、panel{host:download,slot:split,order:20,label:视频切片}、order 401、icon cut、services [split.run]、settings [] |
| `api.ts` | runSplit 薄包装 + classifySpec（与引擎 video_split.classify 同规则：token 含冒号→points，不含→durations，混用→引擎同款中文报错；只决定参数落点，不重写切点） |
| `hooks/useSplitWorkspace.ts` | 源视频换源清空旧结果；specMode auto/points/durations；runMode copy/auto(默认)/encode；verify quick(默认)/full；out 留空 null（数据目录 agent_out）；partial 横幅；错误文案原样展示；无中止按钮（R5 不支持外部取消） |
| `components/SplitForm.tsx` | FileSlot 源视频 + 输入方式 Combo + 多行输入（placeholder 照 Qt）+ 模式/校验 Combo + 输出目录 + 开始切片 |
| `components/SplitResultCard.tsx` | 段表（序号/路径/模式/时长/大小/校验）+ failed 逐条（index/start/end/error）+ warnings + outDir 复制 |
| `page.tsx`（45 行） | panel 形态，`data-panel-slot="split"` |
| `styles/split.css` | `sp-` 前缀 |
| `README.md` | 职责 / 裁剪记录（含 out 留空默认目录口径差异：数据目录 agent_out，非 Qt 的「视频所在文件夹\切片」） |

### 1.4 共享层上移（禁止兄弟 import 的替代）

| 文件 | 说明 |
|---|---|
| `ui/FileSlot.tsx` | 文件选择槽：点击 api.pickMedia（kind 校验）+ 拖放（壳层 filePathForDroppedFile + 扩展名校验）+ 文件名展示 / tooltip 全路径 + 清除按钮；merge/split 共用 |
| `ui/DirField.tsx` | 目录输入行：api.pickDirectory 浏览（onPick 仅浏览命中时触发）+ 键盘输入 onCommit（失焦/回车且值变化，避免逐键写回）；download/merge/split 共用 |
| `lib/clipboard.ts` | readClipboardText / writeClipboardText 共享助手（三个积木复用，避免跨积木 import） |
| `styles/components.css` | 追加 `.file-slot` / `.dir-field` 共享样式段 |

### 1.5 退役（R5/I4）

| 改动 | 结果 |
|---|---|
| 删除 `src/renderer/src/pages/DownloadPage.tsx` | mock 页退役 |
| `src/renderer/src/app/legacy-pages.tsx` | 删 download 登记项与 import，保留 edit/pipeline |
| `src/renderer/src/data/mock.ts` | 删 DL_LOGS / MG_LOGS 两导出（其余保留） |
| `tools/home/home-contract.test.ts` | L93 注释改「剩余 2 个登记项；subtitle / download 已迁为积木」，4 处断言 3→2 |

---

## 2. 验证结果

| 项 | 命令 | 结果 |
|---|---|---|
| typecheck | `npm run typecheck` | **通过（exit 0）**，node + web 两个 tsconfig 均零错误（P2 无在途红灯，未重跑） |
| 门禁扫描 | `node tools/gates/check-blocks.mjs --root .` | **14 规则 0 violations**（`logs/p4-scan.log` / `p4-scan.json` 逐规则计数全 0） |
| 导航契约 | `npm run test:home` | **4/4 pass**（legacy 2 口径；导航仍 7 项，download(10,视频处理) 由 feature 接管；移出 home 默认页回落 download） |
| 附加回归 | `npm run test:blocks:self`、`node tools/home/home-plug-test.mjs` | 门禁自测 17/17 PASS；home plug 测试 PASS（7 导航 / 默认首页 / 6 快捷入口含 download） |
| feature schema | Draft202012Validator（Python jsonschema 4.26） | download/merge/split + 既有 4 积木全 OK；panel 负例 2（panel+nav.show=true、panel 缺 label）均被拒（`logs/p4-schema-check.log`） |
| 残留引用 | grep `DL_LOGS\|MG_LOGS\|DownloadPage`（src+tools，排除 node_modules） | **0 命中** |
| 页面行数 | wc -l | download 61 / merge 45 / split 45（≤600 上限） |

日志：`docs/round5/logs/p4-typecheck.log`、`p4-scan.log`、`p4-scan.json`、`p4-test-home.log`、`p4-schema-check.log`。

## 3. 契约裁剪落实情况（任务六条，全部落实）

1. **无暂停/继续**：状态机只有 排队中/下载中/取消中/已取消/完成/失败；无暂停按钮（`DOWNLOAD_STATE_TEXT` 冻结六态）。
2. **无合并扫描预览 op**：自动模式 输入目录+ASS+强制+输出 → 「开始合成」，服务内部扫描配对；结果 items 表 9 列；selection 恒 `[]`，卡片说明注明「只合成完美/时长匹配项，勾选强制后才包含仅同名」。
3. **无切片解析预览 op**：输入切点/时长 → 「开始切片」；结果段表 outputs+failed+warnings；解析错误由 split-run invalid-request 信封原样展示（唯一例外见 §4.3）。
4. **并发只读展示**：「并行上限 2（达到上限后新任务排队等待；由主进程队列调度）」纯文本，无 stepper。
5. **无 split 中止按钮**。
6. **完成不自动打开文件夹**：任务表保存位置「复制」、merge/split 结果「复制路径」（navigator.clipboard.writeText，catch 降级 toast/日志）。
7. **panel 形态**：merge/split 不渲染页面级标题/导航；download 页纵向堆叠（下载本体 → merge(order10) → split(order20)），非 tab。

## 4. 偏差与如实说明

### 4.1 feature.json services 超出 ADR §8.3 冻结表

- **download 声明了 6 个服务**（download.probe/start/cancel + settings.get/settings.patch/settings.pickDirectory），后 3 个是门禁第 7 条（manifest-service-undeclared）对「feature 目录内出现 `.settingsGet/.settingsPatch/.pickDirectory` 属性访问」的强制要求；ADR 表只列 download 三通道。已在 feature.json purpose 与 README 说明。
- **merge/split 只声明 merge.run / split.run**（与 ADR 表一致）：文件/目录选择改由共享组件 `ui/FileSlot` / `ui/DirField` 直接持有 api（ui/ 不在门禁第 7 条扫描范围），因此两个 panel 无需声明 dialog.pickMedia / settings.pickDirectory。语义等价（选择能力仍经 preload 白名单），只是声明位置上移。

### 4.2 事件层能力差异导致的列空值

- `ProgressPayload`（scope/label/pct，DTO 冻结）没有速度 / ETA 字段：任务表「速度 / 剩余」两列恒显示「—」（列按任务口径保留）。Qt 的速度/剩余来自 yt-dlp progress hook 结构体，TS 事件层无对应载荷。
- merge/split 面板的日志视图只收「本面板运行期间」的 scope=download 事件（空闲期同类事件只进宿主页日志桶）；scope=download 无法区分来源功能（D11 冻结），采用运行独占期归属 + `[dl-` 前缀排除下载队列日志。宿主页（download）日志桶仍收全量（含 [合并]/[切片] 行），无信息丢失。

### 4.3 split「自动识别」混用语法的错误来源

- 适配层冻结规则要求 points/durations 恰好一个非空（invalid-request），「混用两种语法」的输入无法原样下发服务；前端按引擎 `video_split.classify` 同款规则（含冒号→points）归类，混用时直接给出**引擎同款中文文案**（"同一份输入里不要混用两种语法（既有时间点 X，又有 Y）；请统一成 HH:MM:SS 或 xHyMzS"），不下发服务。其余解析错误（越界 / 格式坏等）全部由 split-run 信封原样展示。

### 4.4 保存位置交互细节

- Qt 的保存位置输入框 `textChanged` 即写回；TS 改为「浏览（onPick）或失焦/回车（onCommit）且值变化」才 settingsPatch，避免逐键 IPC。文案「[设置] 保存位置已改为：…（已记住）」保留。
- `download:start` 恒传 `dir:null`（ADR §7.2：TS 不传默认值）；保存位置已写回 Python `dirs.download`，由服务端解析。

### 4.5 其它如实说明

- 下载任务的 jobId 前端生成：`dl-<HHMMSS>-<序号>`（requestId 合法字符集内），与任务书示例一致。
- 取消请求失败（非任务失败）时回滚「取消中」到原状态并 toast，防止状态卡死。
- 「检测画质」同一时刻只允许一个探测（Qt detecting 同语义）；探测失败清空画质列表与 detectedUrl，重新检测后自动选首档。
- 未做 Electron 实机装配冒烟（依赖 Vite import.meta.glob 与真实 Python 服务，属阶段 3 统一构建 / 联调范围）；panel 装配正确性由 P3 已验收的注册表/壳层 + 本轮 feature.json 过 schema/gate 保证。

## 5. 边界遵守

未改动：`src/shared/`、`src/main/`、`src/preload/`、`src/renderer/src/app/feature-*.ts`、`App.tsx`、`tools/gates/`、`tools/media/`、`package.json`、Python 工程（只读文案）。全局样式仅向 `src/renderer/styles/components.css` 追加共享 `.file-slot` / `.dir-field` 两段（共享组件样式，无既有规则改动）。未运行 `npm run build`。
