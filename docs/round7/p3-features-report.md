# P3 · features/edit 渲染积木实现报告（Round7 / I5 Phase 2）

- 日期：2026-11-28
- 范围：`src/renderer/src/features/edit/`（id=edit 接管 legacy EditPage，注册表 mergeWithLegacy 积木优先；legacy edit 项按计划 P7 退役时才删）
- 契约：docs/round6/editor-adr.md（D1–D14）+ editor-behavior-inventory.md（S1 行为清单）+ contracts/editor-service.schema.json
- 并行对接：P2 已本轮落库 `shared/types.ts` 的 EditorApi/DTO（inline 判别联合）与 `ipc-contract` 四通道，本积木直接消费 shared 契约（未采用本地镜像方案，见 §4）

## 1. 交付清单（features/edit/，共 16 文件 / 约 3600 行）

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| feature.json | 55 | id edit / title 字幕编辑 / nav{label 字幕编辑, top} / order 40 / icon cut / services 7 项对象形态（edit.load/save/transform/waveform + compose.run(optional) + player.command(optional 预留) + dialog.pickMedia）/ settings [] / ui.entry ./page.tsx |
| types.ts | 81 | shared 契约 re-export + 运行态视图类型（EditLogScope/WaveformState/DragCommit/UndoEntry/Compose*） |
| api.ts | 185 | 唯一 IPC 出口：resolveEditorApi 结构化桥 + 编辑四通道薄包装（异常→同形失败联合，不伪造成功）+ pickMedia + compose 复用（buildComposeRequest/runCompose） |
| model.ts | 297 | 纯模型：clockToMs/msToClock/msToShortClock/msToDuration、firstVisibleIndex（二分）、previewShift、clampDragDelta（MIN_DURATION=40）、computeDisplayStats、indexAtMs/nearestCueIndex、DEFAULT_ASS_STYLE（契约 21 键）、POS_KEYS |
| hooks/useEditorWorkspace.ts | 963 | 状态机：cues/meta/style/stats/speakers、撤销快照栈 depth 100（整档深拷贝+label）、拖拽先存后压（beginDrag→首次 move commitDrag 压栈「拖动时间」→本地预览→松手 applyDragCommit 权威替换）、变换串行队列、选中态（单选/Shift 范围/Ctrl 加减/框选/全选）、dirty/styleDirty、logs Record<edit|compose>、波形、compose、导出编排 |
| hooks/useEditorShortcuts.ts | 166 | 快捷键全集（§2） |
| components/Timeline.tsx | 647 | Canvas 虚拟化时间轴（§3） |
| components/CueTable.tsx | 170 | 列 #/起始/结束/时长/文本；窗口化渲染（固定行高 30px + scrollTop 窗口）；非法时间静默复原；换行显示「 / 」提交还原 |
| components/PropsPanel.tsx | 228 | 文字/位置/外观三段 + 预览回显「（当前时间点没有字幕）」；九宫格 alignment 1-9；Spin/Slider/Combo + 色板；POS_KEYS 语义在工作区 updateStyle 落实 |
| components/Toolbar.tsx | 96 | 6 组按钮照行为清单文案；倍速如实提示 Phase 3 |
| components/StatusBar.tsx | 29 | 「　|　」连接：视频/字幕/条数/重叠(有才显)/过短/编码/缩放/●未保存/○等待宿主；右侧时间码 |
| components/ExportModal.tsx | 137 | .srt/.ass + 目标绝对路径 + ≥2 说话人分轨询问（合并/拆分/取消文案照搬） |
| components/ComposePanel.tsx | 150 | 复用 compose:run 模式（Modal 形态；宿主缺失如实显示等待） |
| components/SubtitleOverlay.tsx | 91 | DOM 静态预览：透明容器 + 不透明 glyph；alignment/margin 定位 + pos_x/pos_y PlayRes 1920x1080 映射；拖 pos/把手 scale Phase 3 |
| page.tsx | 189 | 装配（≤600 硬卡达标）；拖拽路由（shell.filePathForDroppedFile）；!editorReady 横幅「本页面不会伪造成功」 |
| styles/edit.css | 268 | ed- 前缀；自 pages.css edit 段迁移 + canvas/表格/状态栏新增 |
| index.ts / README.md | 35/55 | 公共出口；契约裁剪记录 |

另：`tools/home/edit-perf-2000.mts`（性能基准脚本）；`tools/home/home-contract.test.ts` 一处与注册表语义对齐的修正（§5）。

## 2. 快捷键全集（行为清单 §4 逐项）

Space 播放暂停（无视频按清单原文提示，不弹框）；`,`/`.`/`←`/`→` 逐帧（fps=null 按 30fps 缺省，Phase 3 接 container-fps）；Shift+←/→ ±100ms（seek 播放头，与工具条 shift_selected 平移两路分离）；Alt+←/→ ±1000ms；↑/↓ 上/下一条（未选中从最近条起步）；`[`/`]` 取起点/终点；Ctrl+K 切分（播放头在选中条内，否则「没有可切分的条目」）；Ctrl+A 全选（输入框内让位交还文本全选）；Del 删除；Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 撤销重做；Ctrl+S / Ctrl+Shift+S 保存/另存；Ctrl+O / Ctrl+Shift+O 打开视频/字幕；Ctrl+=/Ctrl+- 缩放（播放头居中）；Ctrl+0 整轨适配；Ctrl+Shift+F 适配选中区间。

## 3. Canvas 时间轴手势（行为清单 §3 全集，无 snap）

播放头拖（标尺区任意位置 / 波形橙线 ±6px 按下即抓，连续 seek）；点击空白 <4px = 点击定位 + 恢复跟随；拖空白/波形 = 平移 + 自动关跟随；块中部拖 = 平移该条；边缘 5px = 改起点/终点（ew-resize 光标）；多选批量拖 = 按下时刻原始坐标基准同位移（move/start/end 三路；批量边界逐条 set-boundary 提交，一次手势一条撤销记录，预览按 MIN_DURATION=40 钳制）；中键拖 = 平移；滚轮 = 鼠标锚缩放 1.15×（4~20000px/s）；Shift/Ctrl+滚轮 = 横滚；cue 轨空白 = 框选；双击块 = 请求该时刻切分。性能：单 canvas + rAF 脏标记（只在 dirty 帧重绘）、可见区二分虚拟化、拖拽预览只动本地副本。

## 4. 与 P2 并行的契约对接（重要偏差说明）

初稿按任务预案做了 ADR §6 本地 DTO 镜像 + 信封 `{ok,error,result}` 形状；P2 在本轮中途落库了 `shared/types.ts`（`EditorApi`、`EditorCue`、`AssStyle` 21 键、`EditorTransformAction` 12 联合、四通道结果为 **inline 判别联合** `{ok:true,...payload,error:null} | {ok:false,status,error}`）与 ipc-contract。本积木已**切换为直接消费 shared 契约**：types.ts 只 re-export + 运行态类型；api.ts 包装异常为同形失败联合；工作区按 `result.ok` 窄化取载荷。任务书里「信封不伪造成功」的纪律不变（失败/异常/桥缺失一律如实失败，ok=true 才算成功）。

## 5. 测试与门禁数字（终态）

- typecheck：**双 tsconfig 全绿**（web exit 0 + node exit 0；logs/p3-typecheck-web-final.log / p3-typecheck-node-final.log）
- `npm run test:blocks:scan`：**14 规则 0/0**（logs/p3-blocks-final.log）
- `npm run test:home`：**4/4 pass**（导航 7 项，edit 积木接管 legacy；logs/p3-test-home-final.log）
- page.tsx 189 行 ≤ 600；feature.json 过 check-blocks manifest 校验（invalid-feature-json 0）

### 两处跨边界最小修正（均不属本积木文件，逐条记录理由）

1. **tools/home/home-contract.test.ts**：任务验收要求 test:home 4/4（导航 7，edit 积木接管）。原测试第 1/2 用例把 featurePages 与 legacyPages **简单相加**，而注册表 mergeWithLegacy 按 id 去重（积木优先）——features/edit 落地后测试口径与注册表不一致（edit 双计 7→8 / 6→7）。已按注册表语义补 `mergedDefs()`（同 id 积木优先去重）；legacy 登记项仍断言 2 条（edit 项 P7 才删，语义不变）。
2. **features/subtitle/hooks/useSubtitleWorkspace.ts:161**：P2 把 LogScope 加宽（+'edit'）后，subtitle 工作区 logs Record 初始化缺 `edit: []`，全仓 typecheck 因此持续红灯（等待 7 分钟轮询未修复）。补一行空桶初始化（对齐 subtitle hook 既有的 Record<LogScope> 模式），不改任何逻辑。两处均为机械性口径/遗留修复，无语义变更。

## 6. 2000 cue 拖拽性能初测（tools/home/edit-perf-2000.mts）

每帧 JS 侧热路径成本（Node 22 / tsx，2000 cues、12 条选中）：

| 热路径 | 每帧成本 | 60fps 预算(16.6ms) |
| --- | --- | --- |
| firstVisibleIndex（可见区二分） | 0.0001 ms | ✓ |
| previewShift（整档 2000 cue 预览拷贝） | 0.0816 ms | ✓ |
| clampDragDelta（12 条钳制） | 0.0004 ms | ✓ |
| copyCues（手势快照，depth 100 栈） | 0.0807 ms | ✓ |
| computeDisplayStats（状态栏派生） | 0.1146 ms | ✓ |
| indexAtMs（当前条查询） | 0.0064 ms | ✓ |

拖拽单帧 JS 总成本 ≈ 0.2ms 量级，60fps 预算余量充足；canvas 光栅化/合成成本与整机 fps 验收留 Phase 3（live player + electron smoke）实测。日志：logs/p3-perf-20261128.log。

## 7. 契约裁剪（相对 ADR/行为清单，README 同步记录）

1. **set-text 原语不存在**：transform 12 action 冻结无文本编辑；表格「改文本」走本地快照压栈（label「改文本」）+ dirty，随 edit:save 落盘（文本属交互态，D4）。
2. **纯保存路径对话框缺位**：另存/导出目标手输绝对路径（默认建议当前目录同名）；subtitle:saveSrt 会用 TS 引擎写文件，编辑域禁用（ADR §2.1）。
3. **内嵌字幕不写临时 embed.srt**：字幕未保存时提示「先保存」（渲染层禁 fs；Qt 版临时文件依赖主进程，Phase 3 可经宿主补）。
4. **播放同步**：fps=null（帧步进 30fps 缺省）；Space 有视频时如实提示 Phase 3；播放头跟随/当前条高亮三方同步逻辑已就绪，等 position 事件接入即生效。
5. **脏退出确认**未拦截页面切换（壳层无路由守卫），状态栏「● 未保存」可见。
6. **批量改边界** = 逐条 set-boundary（联合无批量 op；预览已钳制，不会触发 boundary-too-short）。
7. **倍速 Combo** 在位、点击如实提示。
8. **无 snap / 无 scale / 无音量**（U-03 / U-04 Frozen，未做）。

## 8. 遗留 / Phase 3 接入点

- 播放器：`player.command` 已在 feature.json 预留声明；视频区占位（「尚未打开视频」+ 打开视频 + 拖拽）；Timeline 的 seek/positionMs/fps/playing 均为接 daemon 的挂点。
- 主窗口透明化（ADR §10.2）落地后需全页 smoke 回归。
- U-07（透明窗口系统级边界）实现轮验证。
- subtitle 积木的 LogScope Record 一行补丁已由本轮代为落地（§5.2）；若 P2 后续重构 subtitle 工作区日志分桶，请保留 `edit` 桶。
