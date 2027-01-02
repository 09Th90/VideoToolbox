
# features/edit —— 字幕编辑积木（Round7 / I5）

id=`edit`，order 40，nav「字幕编辑」（top）。legacy `pages/EditPage.tsx` 与
`ui/ComposeModal.tsx` 已在 P7-1 退役删除，本积木是 `#page-edit` 的唯一来源。

## 本轮范围

- **live 播放器已接通**：视频区承载原生 mpv 子窗（libmpv daemon，经
  `player:command` / `player:state` / `player:rect` 平面），播放 / 暂停 / 步进 /
  倍速 / 位置三方同步均走真实 daemon；`player.command` 服务在本清单声明。
- 编辑 / 打轴能力完整：打开字幕（edit:load）、权威变换（edit:transform 全
  12 action）、保存 / 另存 / 导出（edit:save，.bak / 分轨 / 字节不变式由
  服务承担）、波形（edit:waveform）、撤销重做（TS 本地快照栈 depth 100）、
  Canvas 时间轴手势全集、快捷键全集、Cue 表格、属性面板（POS_KEYS 语义）、
  状态栏、导出模态（说话人分轨询问）、内嵌字幕（compose:run）。

## 契约裁剪记录（相对 ADR-0003 / 行为清单 S1）

| 项 | 裁剪 | 原因 |
| --- | --- | --- |
| set-text 原语 | transform 联合（12 action 冻结）无文本编辑 op；表格与属性面板顶部文本框「改文本」都走 `setCueText` 本地快照压栈（label「改文本」）+ dirty，随 edit:save 落盘；属性面板优先改唯一选中条，否则改播放头当前条，Enter / 失焦提交、Shift+Enter 换行、Esc 取消 | 契约 §5.3 冻结无 set-text；文本属交互态（D4），不加第二套引擎 |
| 保存路径对话框 | 另存 / 导出走原生 dialog.pickSaveFile（默认建议同目录同名，可手改文件名与目录）；路径仍校验绝对路径与扩展名 | 宿主已提供 dialog.pickSaveFile，feature.json 已声明；subtitle:saveSrt 仍禁用（编辑域 ADR §2.1） |
| 内嵌字幕临时文件 | soft / mkv 字幕未保存时仍不写临时 embed.srt，直接提示「先保存」；硬字幕烧录（burn）在合成前经 edit:save(export-ass) 把当前字幕 + 当前样式渲染成同目录 `.vt_edit_burn_<ts>.ass`（与预览同一份 render_ass），以 `.ass` 调 compose:run 并带 `removeSubAfter`，烧完由主进程清理 | 渲染层禁 fs；早期 burn 直接传 .srt，落进 compose-core 写死的 SRT_FORCE_STYLE（白字小号微软雅黑），与编辑页预览样式不一致 |
| 播放同步 | positionMs / fps 经 daemon `player:state` 三方同步；Space 播放暂停、步进、倍速走真实控制链路 | live 播放器已接通（P6） |
| 当前 cue 三方高亮 | 列表 / 时间轴 / 预览同步（indexAtMs 本地查询），播放头随 position 事件自动跟随 | live 播放器已接通（P6） |
| 脏退出确认 | 离开页 / 关闭时弹脏退出确认模态（保留 / 放弃 / 取消）；状态栏「● 未保存」可见 | P6-4 已落地 |
| 批量改边界提交 | 多选批量拖边界 = 逐条 set-boundary（一次手势一条撤销记录，预览已按 MIN_DURATION=40 钳制） | transform 联合无批量边界 op |
| 倍速 Combo | 控件在位，倍速经 daemon speed 命令生效 | live 播放器已接通（P6） |

## 与并行工作（P2）的边界

- `shared/types.ts` 的 `EditorApi` / DTO 由 P2 在建；本积木在
  `types.ts` 按 ADR §6 / editor-service.schema.json 本地镜像同一形状，
  `api.ts` 的 `resolveEditorApi` 做结构化桥接（运行期形状一致）。P2 落库后
  把 types.ts 的 import 切到 shared 即可，组件层无感。
- `edit:load/save/transform/waveform`、`player:command` 通道由 P2 落
  ipc-contract / preload；桥缺失时页面如实显示「等待宿主服务」，不伪造成功。
- Python 服务壳（subtitle_editor_core 单源）由 P1 负责；信封语义
  media-service 同款，本积木只透传。

## 文件

- `api.ts` —— 唯一宿主边界（props.api → EditorApi 桥 + 编辑四通道薄包装 +
  pickMedia + compose 复用）
- `model.ts` —— 纯模型（时间换算 / cue 查询 / 展示统计 / 拖拽钳制；性能基准覆盖）
- `hooks/useEditorWorkspace.ts` —— 状态机（撤销栈 depth 100 / 拖拽先存后压 /
  选中态 / dirty / 变换串行队列）
- `hooks/useEditorShortcuts.ts` —— 快捷键全集（输入框让位）
- `components/Timeline.tsx` —— Canvas 虚拟化时间轴（单 canvas + rAF 脏标记，
  2000 cue 只绘可见区）
- `components/` 其余 —— CueTable（窗口化）/ PropsPanel / Toolbar / StatusBar /
  ExportModal / ComposePanel / SubtitleOverlay
- `styles/edit.css` —— ed- 前缀样式（自 pages.css edit 段迁移）

## 验证

- `npm run typecheck`（web 侧）；`npm run test:blocks:scan` 14 规则 0/0；
  `npm run test:home` 4/4（导航 7 项，edit 为唯一 `#page-edit` 来源）。
- 2000 cue 拖拽性能初测：`tools/` 侧脚本对 model.ts 热路径
  （firstVisibleIndex / previewShift / copyCues）做每帧成本基准，记录于
  docs/round7/p3-features-report.md；整机 live 性能已在 P6 electron 巡检实测
  （2000 cue + 滚动负载下 ≥55fps / p95 ≤20ms，详见 docs/round7/p6-live-preview-report.md）。

## 2027-01-02 交互与设置修复（Round 6 审计闭环）

### 产品决策（v1 已拍板）

1. **样式按轨独立持久化**：`editor.save` 的 `mode==='save'` 且带 `persistStyleFor` 时写侧车 `<数据根>/data/subtitle_styles/<sha256(规范绝对路径)>.json`；不动全局 `data/subtitle_style.json`；`export-srt` / `export-ass` 不写样式、不清 `styleDirty` / `dirty` / `meta`。
2. **弹幕零静默丢弃**：`render_ass_tracks_ex` 两趟渲染 + 弹性扩容，放不下顺延排队；`edit:save` 返回 `assStats = {rendered,total,delayed,lanes,maxDelaySec}`，编辑页状态栏显示「弹幕顺延 N」。
3. **软封装（soft）不兼容自动改 `.mkv` 保软封装**：`-c:v copy` 不重编码；`.ass` 软封装一律输出真 `.mkv` 并在 `warnings` 告知；绝不静默硬烧。

### 关键行为变更

- **错误可见**：`saveTo` 返回 `SaveOutcome`；`ExportModal` 仅成功关闭，失败留在模态内 `[role="alert"]`；新增 `NoticeHost`（toast / 通知中心，warn/err 自动入队合并计数并定时消失）与 `EditLogDrawer`（可展开 `logs.edit`）；`StatusBar` 增加未读错误红点、弹幕顺延、源编码与 `dirty || styleDirty`。
- **按轨历史与代际守卫**：`history-model.ts` 按 `trackId` 分桶，`undo/redo` 仅作用当前轨，删轨 `forgetTrack`；`enqueueTransform` / `applyTransform` 以 `epochRef + activeTrackIdRef` 在排队、发送前、回包后三处校验，切轨即取消在途编辑；`undo/redo` 后 `clampSelectionNow` 裁剪选区。
- **排序与 indexMap 契约**：服务端所有 transform 统一排序并返回 `indexMap`（长度 = 请求旧 cues 长度，值 = 新下标或 `-1`）；前端 `selection-model.ts` 提供 `clampSelection` / `mapSelectionAfterTransform` / `resolveCueClickSelection`；主进程 `editor-python.ts` 按**请求旧 cues 长度**校验 `indexMap` 且映射值须为 `-1` 或落在新 cues 范围（本轮 E2E 发现并修复的回归：曾按响应新长度校验，导致 split/insert/delete/merge 全部被误拒为 internal）。
- **Cue 表格文本草稿**：`formatCueTextDraft` 以 `⏎` 表示换行、普通 `/` 原样保留；`CueRow` 用初始快照 + `draftRef`，失焦仅在归一值变化时提交（`normalizeTextDraft`），Esc 恢复不提交，Shift+Enter 在光标处插入 `⏎`；时间格非法/相等回显原值，提交被服务端钳制后 800ms 回显真实时间。
- **空态与属性面板**：`PropsPanel` 新增 `disabled`（无激活轨时禁用全部样式/对齐/外观/导出/坐标控件）与 `coveredByPlayer`（live 时底栏改提示数值与方向键微调）；删除假开关 `followAlign`；预设切换后滑块改动清为「自定义」，支持「重置为默认样式」；字号统一 8–200；新增说话人输入（`normalizeSpeakerInput`，非法保持原值并提示）与 `pos_x/pos_y` Spin + ◀▶▲▼ 微调（5px / Shift 20px）。
- **播放器与波形**：`firstFrameArrived` 收紧为 `loaded === true && positionMs >= 0`；`useEditorPlayback` 校验 `gen` 丢弃旧代/迟到帧，`PLAYER_READY_TIMEOUT_MS = 15000` 超时给失败提示；预览字幕下发检查 `{ok:false}` / reject 并以 `SUB_PUSH_ERROR_THROTTLE_MS = 10000` 节流上报；daemon 预览文件按实例隔离；`loadWaveform` 以 `waveReqRef` + `videoPathRef` 代际校验回包，换视频/关视频作废并清波形；`gotoCue` / `nudgePosition` 在视频 ready 时走 `seek`，并新增 `gotoPrevCue` / `gotoNextCue`。
- **导出与合成**：`exportDraftKey(mode, target, format, scopeKey)` 按激活轨 / 字幕路径 / 视频路径隔离草稿，`ExportModal` 以 `useEffect([mode, draftKey])` 重置 `speakerMode/submitError/dialogError/draft`；`validateExportTargetPath` 校验空路径 / 相对路径 / 扩展名；合成统一 `canRunComposeAction`（burn 查可见轨非空文本，soft/mkv 查 `.srt/.ass` 来源）与 `composeBusyRef` 重入锁；compose 输入不再写 `localStorage`；`pickMediaFile` 支持 `video/audio/subtitle/danmaku/image` 专属过滤器与 `kind-mismatch`；compose 非 burn 一律走 `buildSoftPackArgv`（`-c:v copy`）。
- **时间轴与覆盖层**：Timeline 移除首次 move 的 `onCommitDrag`，新增 `onPointerCancel`（不提交不压栈）；`SubtitleOverlay` 以 `cleanupRef` 统一解绑 `pointermove/pointerup/pointercancel` 并在卸载时清理；视频区点击由 `video-pointer-model.ts` 统一 220ms 窗口与 live/DOM 互斥；快捷键 `shouldYieldShortcut` 让位输入类与按钮类焦点（Ctrl+S 除外）；统计口径改 `countOverlaps`（与引擎一致）、`countTooShort`（<40ms 不过滤文本）、`countReadabilityShort`（<1s）分离；`firstVisibleIndex` 用前缀最大结束二分避免跨区重叠漏绘。

### 新增文件

- `selection-model.ts` / `history-model.ts` / `feedback-model.ts` / `compose-model.ts` / `video-pointer-model.ts` —— 纯模型（不 import Node/Electron、不跨 feature）。
- `hooks/useEditorHistory.ts`（已按轨分桶）、`hooks/useEditorPlayback.ts`、`hooks/useEditorShortcuts.ts`。
- `components/NoticeHost.tsx` / `components/EditLogDrawer.tsx`。

### 验证（2027-01-02 实测）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | exit 0 |
| `node tools/test-runner.mjs unit --filter editor` | 106/106 pass |
| `node tools/test-runner.mjs unit --filter compose` | 15/15 pass |
| `node tools/test-runner.mjs e2e --filter editor:service-unit` | Ran 113 OK（skipped 1） |
| `node tools/test-runner.mjs e2e --filter editor:electron` | PASS red=0（含新增 `3b-text-slash` 共 14 项） |
| `node tools/test-runner.mjs parity --filter compose` | PASS |
| `node tools/test-runner.mjs gate` | PASS 7 条目（含 blocks / csp / syntax / workspace graph） |
| `node --import tsx --test apps/desktop/src/main/ipc/ipc-registry.test.ts` | 44/44 pass |

既有与本积木无关的失败：`test:subtitle:contract` 中 `calib.thinking` 冻结字段缺失（设置分组 JSON 既有改动）；`tools/gates/test-suites-contract.test.mjs` 第 4 项因根 `package.json` 既有的 `modes:sync/check` 散装脚本失败。
