<!-- @version 4.26.1 -->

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
| set-text 原语 | transform 联合（12 action 冻结）无文本编辑 op；表格「改文本」走本地快照压栈（label「改文本」）+ dirty，随 edit:save 落盘 | 契约 §5.3 冻结无 set-text；文本属交互态（D4），不加第二套引擎 |
| 纯「保存路径」对话框 | 另存 / 导出目标路径手输绝对路径（默认建议当前目录同名） | 宿主暂无 save-path 对话框；subtitle:saveSrt 会用 TS 引擎写文件（编辑域禁用，ADR §2.1） |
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
