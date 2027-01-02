# ADR-0003：Round6 字幕编辑服务契约与播放器方案冻结

- 状态：**接受（Accepted）/ 冻结**（编辑 + 播放器均已裁决；U-07 透明窗口系统级边界留实现轮验）
- 日期：2026-11-28
- 范围：视频工具箱-TypeScript 的 features/edit 服务边界、编辑所有权、通道与积木清单；播放器架构由 player-spike-report.md 裁决后补冻
- 契约：`contracts/editor-service.schema.json`（起草中）；`contracts/feature.schema.json`（沿用）
- 盘点：`docs/round6/editor-behavior-inventory.md`（S1 行为清单）
- 前置：I0–I4 已验收（25 通道、panel、门禁 14 规则）；本轮只冻结，不实现页面

---

## 1. 背景

1. EditPage.tsx（423 行）纯 mock，0 IPC；legacy 注册项待退役（新积木 id=`edit` 接管，order 40）。
2. 权威编辑引擎 `src/subtitle_editor_core.py`（896 行纯逻辑零 Qt）：SubtitleDoc 字节不变式、编辑原语全集、UndoStack、render_ass + 说话人体系。**CLI/API 零暴露**，需服务化。
3. 播放器资产与旧计划假设不符：无 mpv.exe，只有 libmpv-2.dll + python-mpv；Qt 实证 wid=HWND 原生子窗口嵌入 + 「盖住一切 UI」硬约束。方案由 spike 实测裁决（§10）。
4. TS srt.ts 是字幕积木 IO 基础设施（I3 冻结），**编辑器不重用它做权威读写**——编辑域单源是 subtitle_editor_core（两份 parse/dump 判据不同，编辑器宽松解析 + speaker 对称 + 字节形态保持）。

## 2. 约束（不可协商）

1. 不新写第二套编辑引擎：所有 cue 变换与 SRT/ASS 读写经 Python `subtitle_editor_core`；TS 不重实现原语算法。
2. 引擎文件不改（subtitle_editor_core.py / subtitle_editor_media.py / calib_core/）；服务壳只包 JSON。
3. 字节不变式：打开-保存零编辑 = 逐字节相同（BOM/CRLF/编码/speaker 对称，SubtitleDoc 口径）。
4. 一次一进程模型用于编辑 op（同 media/subtitle-service）；**播放器有状态，例外见 §10**。
5. 测试隔离沿用全套 env（学习库零写入）；真实外网禁止。
6. 事件不新增通道，复用 subtitle:log/progress；LogScope 增 `'edit'`。

## 3. 决策总览

| 编号 | 决策 | 结果 |
|---|---|---|
| D1 | 进程模型 | 编辑 op 一次一 Python 子进程（stdin JSON / stdout 信封 / stderr NDJSON）；播放器 daemon 例外（§10） |
| D2 | 信封 | 同 media-service：version 1.0.0 / requestId / op / params；ok/status/error/result；32 MiB |
| D3 | op 集合 | `editor.load` / `editor.save` / `editor.transform`（action 判别联合）/ `editor.waveform` 四类 |
| D4 | 编辑所有权 | **Python 权威变换 + IO 字节**；TS 持交互态（doc cues / 选中 / 撤销快照栈 / 拖拽预览偏移），不重实现算法 |
| D5 | 撤销/重做 | TS 侧快照栈（depth 100，整档 cues 深拷贝 + label）；undo/redo 本地 restore，**不走服务**（即时）；快照语义对齐 doc.snapshot/restore |
| D6 | 拖拽时序 | mousedown 存快照 → 首次 move 压栈（label「拖动时间」，snapshot=先前）→ 本地预览偏移 → mouseup 提交 transform（权威结果替换 cues）；对齐 Qt 先存后压 |
| D7 | 导出编排 | .bak 首次覆盖；export 不改 dirty/path（TS 态）；说话人分轨命名 `-说话人N`/`-无归属`；ASS PlayRes 恒 1920x1080；SRT 恒 UTF-8±原 BOM |
| D8 | 样式持久化 | `<数据根>/data/subtitle_style.json` 由 editor 服务原子读写（不进 settings schema，不改 4 组/21 字段基线）；POS_KEYS 语义 TS 侧（改 alignment/margin 清自由位置） |
| D9 | 波形 | editor.waveform 一次一进程，ffmpeg peaks 200pps，磁盘缓存 `<数据根>/data/waveform_cache/`，600s 看门狗；进度 scope=edit |
| D10 | 通道 | 编辑 4 业务通道 `edit:load/save/transform/waveform` + `player:command`（25→**30**）；`player:rect`(send)/`player:state`(event) 独立平面不计业务（§10.5） |
| D11 | 事件 | 编辑事件复用 subtitle:log/progress，LogScope +`'edit'`；播放器状态走独立 player:state 事件平面（§10） |
| D12 | 超时 | load/save/transform 30s；waveform 默认 0（idle 180s + 硬 600s）；心跳 15s |
| D13 | 积木 | features/edit：id edit、order 40、section top、icon cut、nav label 字幕编辑；接管 legacy edit |
| D14 | 范围裁剪 | **不做** scale/snap 原语（引擎无、Qt 无）；**不做**音量（Qt 无）；画面字幕层方案待 spike（DOM 覆盖 / mpv sub-add / 独立透明窗） |

## 4. 服务协议（D1/D2/D12）

- 请求信封 `{version:"1.0.0", requestId, op, params}`；requestId 正则同 media；params additionalProperties:false。
- 响应：成功 `{ok:true, status:"ok", error:null, result}`；失败 `{ok:false, status:"failed"|"timeout", error:{code,message,detail,retryable}, result:null}`。编辑 op 无 partial（变换要么全成要么报错回滚）；waveform 失败 result:null。
- 错误码（新增）：`load-failed`（读取/解析失败）、`save-failed`（写出失败）、`invalid-cues`（cue 结构非法）、`boundary-too-short`（set_boundary/split 压短，引擎 MIN_DURATION_MS=40）、`waveform-failed`。复用：invalid-request / not-found / unreadable / timeout / internal / response-too-large。
- **非错误口径（裁决冻结）**：① 空选中/无重叠/无零长条等「无可操作」→ transform **成功** `changed:false` + label 提示文案（对齐 Qt 状态栏，**不是错误信封**；`nothing-to-do` 不作错误码）。② 波形无音轨 → **成功** `hasAudio:false, peaks:[], sampleCount:0`（对应「该媒体没有音频轨」，`no-audio` 不作错误码）。
- message 中文脱敏；detail 禁 URL 查询串（沿用 R5 F3 口径）。
- stderr NDJSON：log/progress，seq 递增，scope=`'edit'`。

## 5. op 行为

### 5.1 editor.load
- params：`{file}`（绝对路径，.srt/.txt/.ass）
- result：`{cues:EditorCue[], meta:{encoding, newline:'\r\n'|'\n', hasBom, path, skippedLines}, style:AssStyle, stats:{nCues,totalChars,overlaps,tooShort}}`
- 走 SubtitleDoc.load_file（宽松解析、speaker 剥前缀）；ASS 走 parse_ass；style 读 subtitle_style.json（缺省 ASS_DEFAULT_STYLE）
- 失败 load-failed；「跳过 %d 行」入 meta.skippedLines

### 5.2 editor.save
- params：`{file, cues, meta:{newline,hasBom}, mode:'save'|'export-srt'|'export-ass', speakerMode?:'merged'|'split', style?:AssStyle, persistStyle?:boolean}`
- result：`{files:[{path,bytes,nCues}], bakCreated:boolean}`
- save/export-srt：SubtitleDoc.to_bytes 口径（UTF-8±BOM、原 newline、HH:MM:SS,mmm、speaker 拼回）；export-srt + speakerMode=split → 分轨多文件（-说话人N/-无归属）
- export-ass：render_ass(cues, style, play_res=1920x1080)，UTF-8+LF
- .bak 首次覆盖（无同名 .bak 才留）；persistStyle=true 原子写 subtitle_style.json
- **零编辑 round-trip 字节不变**（验收：load→save Buffer.equals 原文件）

### 5.3 editor.transform（action 判别联合）
- params：`{cues:EditorCue[], action:Action}`；result：`{cues:EditorCue[], changed:boolean, label:string, extra?:{index?,fixed?,stats?,ass?}}`
- Action 联合（type 判别，映射引擎原语）：
  - `shift {indices, deltaMs, keepOrder?}` / `shift-all {deltaMs}`
  - `set-boundary {index, which:'start'|'end', ms}`（失败 boundary-too-short）
  - `split {index, atMs, minDurMs?}`（两侧≥min，tail 保 speaker）
  - `merge {indices, sep?}`（并集时间，speaker 同留异清）
  - `delete {indices}` / `insert {atMs, durationMs?=1500, text?=''}`（extra.index 新条）
  - `fix-overlaps {gapMs?=1}` / `clamp-zero` / `renumber`（extra.fixed）
  - `stats`（cues 不变，extra.stats）
  - `render-ass {style, playRes?}`（cues 不变，extra.ass 文本；预览/导出同源）
- label 由服务返回（「平移」「切分」「改起点」…对齐 Qt 撤销标签表）；changed=false 时 TS 不压栈
- 空选中/无重叠/无零长条等 → **成功** changed:false + 提示文案入 label（TS 透传状态栏；非错误，见 §4 裁决）

### 5.4 editor.waveform
- params：`{file, peaksPerSec?=200}`
- result：`{peaks:number[], durationSec, hasAudio, sampleCount}`；无音轨 hasAudio:false + peaks:[]（成功，对应「该媒体没有音频轨」）
- ffmpeg 管道提取（剥 Qt Signal），磁盘缓存键=文件路径+mtime+size；600s 看门狗强杀；进度 scope=edit
- 失败 waveform-failed

## 6. DTO 冻结

- `EditorCue {startMs:int≥0, endMs:int≥0, text:string, speaker:string}`——**int 毫秒**（引擎约定，避 mpv float 漂移）；内部换行 LF；不含序号（dump 时重编号）。**endMs 不强约束 >startMs**：引擎 `Cue.duration=max(0,end-start)` 容忍零长/倒挂，`clamp_zero_length` 原语专修此类——加载态/变换入参允许零长倒挂，set-boundary/split 等产出边界时引擎按 MIN_DURATION_MS=40 约束。speaker 引擎口径为**空串=无归属**（非 null），JSON 缺省归一为 ""
- `EditorMeta {encoding:string, newline:'\r\n'|'\n', hasBom:boolean, path:string, skippedLines:int}`
- `AssStyle`：**引擎 ASS_DEFAULT_STYLE 21 键逐字**（subtitle_editor_core.py:599）——font:string / size:number / color:string / **outline_color:string** / outline:number / shadow:number / bold:boolean / italic:boolean / underline:boolean / **strikeout:boolean** / alignment:int(1–9) / margin_v:number / margin_l:number / margin_r:number / scale_x:number / scale_y:number / spacing:number / border_style:int(1|3) / back_color:string / **pos_x:number|null / pos_y:number|null**；additionalProperties:false。（修正：早稿误写 strike、漏 outline_color；pos 两者都有值覆盖 alignment+margin 定位，任一空走对齐规则）
- `EditorStats {nCues, totalChars, overlaps, tooShort}`
- `playRes`：`[宽,高]` 数组，default [1920,1080]（引擎 ASS_PLAY_RES 元组直映）
- 与既有 CueDto（timecode 字符串，字幕积木 IO）**不混用**；编辑器域独立 DTO

## 7. 通道与 preload（D10/D11）

| 通道 | args | result | 归属 |
|---|---|---|---|
| edit:load | [file:string] | EditorLoadResult | edit |
| edit:save | [options:EditorSaveOptions] | EditorSaveResult | edit |
| edit:transform | [options:EditorTransformOptions] | EditorTransformResult | edit |
| edit:waveform | [options:EditorWaveformOptions] | EditorWaveformResult | edit |

- PRELOAD_INVOKE_CHANNELS +5：editLoad/editSave/editTransform/editWaveform/**playerCommand**；暴露类型 SubtitleApi & MediaApi & **EditorApi & PlayerApi**
- FEATURE_IPC_CHANNELS.edit = 4 编辑通道 + player:command；业务通道 25→**30**
- LogScope +`'edit'`；编辑事件仍 subtitle:log/progress
- player 平面（§10.5）：player:command(invoke，计业务) + player:rect(send) + player:state(event)，后两者独立计数同 win: 平面；preload +playerRect/onPlayerState

## 8. 积木与退役（D13）

- features/edit/feature.json：id edit、title 字幕编辑、nav {label:"字幕编辑",section:"top"}、order 40、icon cut、services [edit.load/save/transform/waveform + compose.run(optional，内嵌字幕) + player.command]、settings []、ui.entry ./page.tsx
- 退役：删 pages/EditPage.tsx + legacy-pages edit 项；ui/ComposeModal.tsx（死代码，内嵌字幕改调 compose:run，照 subtitle ComposePane）；lib/format.ts fmtTimecode 迁 editor 或留 lib；pages.css edit 专属类迁移
- mock.ts 不动（BG_PAGES edit 条目语义仍正确）
- 时间轴 Canvas 虚拟化（2000 cue 拖拽 60fps 验收）；撤销栈 TS 侧；快捷键全集照行为清单 §4

## 9. 验收口径

1. 字节级：load→save 零编辑 Buffer.equals；编辑后未改 cue 时间轴字符串原样（assertTimelineUnchanged 口径）
2. 变换等价：同一 cues+action，服务输出 vs 直接调引擎原语逐字段一致
3. 性能：2000 cue 时间轴拖拽 60fps（实现轮测）
4. 拔插：features/edit 移出导航 6→恢复 7（实现轮）
5. 门禁：14 规则 0/0（新积木过 schema + services 声明）

## 10. 播放器方案（spike 裁决后冻结）

证据：`docs/round6/player-spike-report.md` + 21 张截图 + `data/tmp/spike_s*_results.json`。

### 10.1 裁决（主模型 2026-11-28）

- **主路线 S1（GO）**：主 BrowserWindow `transparent:true + frame:false`；Python 子进程 ctypes `CreateWindowExW` 建 child window（父=Electron 顶层 HWND）+ libmpv `wid=child` 渲染；TS 主进程经 stdin/stdout JSON 控制 + 几何同步。
- **兜底 S4（GO）**：HEVC 在 Chromium 130 直解可播（rVFC 实证），不可解码时才出 ffmpeg 480p 代理（25x realtime）+ HTML5 `<video>`；缺口无逐帧步进（降级场景可接受）。
- **S2 排除（NO-GO）**：wid=顶层 HWND 直嵌，不透明窗口不可见、透明窗口破碎。

**关键机理（反直觉，生产照抄）**：Electron 33/Chromium 130 独占窗口合成——mpv 子窗口在不透明窗口下画面完全不可见；透明窗口下**不透明 HTML 像素压住一切（面板照常画 UI）、透明像素透出 mpv 子窗口**。Qt「原生子窗口盖 UI」问题在 Electron 下反转。视频区 = DOM 留空（透明）区。

### 10.2 横切生产变更（实现轮前置）

- `src/main/index.ts` 主窗口改 `transparent:true`（去 backgroundColor 不透明值），frame:false 保持。**所有页面必须自绘不透明背景**（现有 CSS 已满足，实现轮须全页 smoke/ui 回归验证透明窗口下渲染）。
- 风险（spike 未测成，实现轮验）：transparent 窗口在远程桌面/多屏混合 DPI/捕获工具下的表现；rect 1px 错位会透桌面；视频区点击归属设计。

### 10.3 player daemon 协议（常驻，偏离一次一进程——理由：播放有状态）

- TS 主进程持有 daemon 生命周期：editor 页挂载 spawn、卸载/退出 terminate（Qt 教训：不 terminate 临时目录删不掉）；崩溃重启上限 3 次。
- JSON-RPC over stdio（**显式 UTF-8**，cp936 会炸中文路径）；request/response/event 三类帧。
- 请求 ops：`load {file}` / `play` / `pause` / `seek {ms, exact?}` / `step {n}` / `speed {rate}` / `close` / `rect {x,y,w,h,dpr}`（几何同步，CSS×dpr→SetWindowPos）。
- 事件流：`position {ms}` / `duration {ms}` / `state {pause}` / `fps {container-fps}` / `aspect`——~40ms 节流推送（对齐 Qt 轮询，不用 mpv observe 回调避跨线程）。
- 播放参数照 MpvPlayer：`hr_seek=yes, input_default_bindings=False, input_vo_keyboard=False, keep_open=yes, sub_auto=no, sid=no`；child 窗口 `WM_MOUSEACTIVATE→MA_NOACTIVATE`（不抢激活）；父窗口持续泵消息（跨进程 CreateWindowExW 要求）；ctypes 64 位 HWND 设 argtypes。
- 截图/捕获：PrintWindow 抓不到外来子窗口，用前景化 BitBlt（测试取证用）。

### 10.4 画面字幕层（U-02 裁决）

- **DOM 覆盖层成立**：透明像素透出视频、不透明文字 glyph 盖在视频上 → React DOM 可在视频区渲染字幕预览（透明容器 + 不透明文本），拖动/把手写 pos_x/pos_y/scale 语义保留（行为清单 §7）。**不再需要** SubtitleStage 顶层透明窗 + mask 补丁。
- 纯预览备选：mpv `sub-add`（引擎 set_subtitles API 已有，sid=no 下临时挂轨）；交互式 pos/scale 编辑走 DOM。
- 实现轮验证 DOM 覆盖层点击归属与拖动层级。

### 10.5 player 通道平面

| 通道 | 类型 | 形状 | 计数 |
|---|---|---|---|
| `player:command` | invoke | {action:load/play/pause/seek/step/speed/close, ...}→result | 业务 invoke 29→**30** |
| `player:rect` | send | {x,y,w,h,dpr} | 独立平面（同 win:，不计业务） |
| `player:state` | event | position/duration/state/fps/aspect 节流推送 | 独立平面（不计业务） |

- preload +playerCommand/playerRect/onPlayerState；暴露类型 +PlayerApi；LogScope 不新增（player 日志 scope=edit）。
- player-service 形式 schema 留实现轮起草（daemon 协议异于一次一进程信封）；本节字段表为冻结依据。

## 11. 未决差异表

| 编号 | 项 | 状态 | 决策条件 |
|---|---|---|---|
| U-01 | 播放器架构与通道平面 | **Frozen** | spike 裁决：S1 主（transparent frameless + Python child libmpv）+ S4 兜底，S2 排除；§10 |
| U-02 | 画面字幕层 | **Frozen** | DOM 覆盖层成立（透明透视频/不透明 glyph 盖上）；纯预览备选 mpv sub-add；§10.4 |
| U-03 | scale/snap 原语 | Frozen（不做） | 引擎无、Qt 无；未来契约修订 |
| U-04 | 音量控制 | Frozen（不做） | Qt 无；未来按需 |
| U-05 | info 补 aspect | Accept（记录） | 编辑页用 mpv 属性；info 服务化时补 display_aspect_ratio |
| U-06 | 编辑 op 与播放器实现顺序 | Accept | 编辑先行（解耦）；播放器实现含主窗口透明化横切变更 |
| U-07 | transparent 窗口系统级边界 | **Open（实现轮验）** | 远程桌面/多屏混合 DPI/捕获工具；rect 1px 错位透桌面；视频区点击归属 |

## 12. 后果

- 编辑域单源确立（subtitle_editor_core），TS 不增第二套原语；srt.ts 仍归字幕积木 IO。
- 撤销即时（本地快照），变换权威（Python）；拖拽预览本地、提交权威——延迟与正确性兼顾。
- 播放器架构经 spike 裁决冻结（S1 主 + S4 兜底）；**主窗口透明化是横切生产变更**，实现轮须全页回归。编辑 op 与播放器解耦，可先行实现。
- 剩余 Open 仅 U-07（透明窗口系统级边界），属实现轮验证项，不阻塞契约。

## 13. ADR-0003 v1.1 修订附录（2027-01-02）

> 本节为 2027-01-02 修复轮追加的修订记录，不改写上文冻结原文；冲突处在本节范围内以本节为准。

### 13.1 修订项

| # | 修订 | 契约 / 实现落点 |
| --- | --- | --- |
| A1 | **样式按轨侧车持久化**：`mode==='save'` 且带 `persistStyleFor` 时写 `<数据根>/data/subtitle_styles/<sha256(规范绝对路径)>.json`；全局 `data/subtitle_style.json` 不再被单轨保存覆写；`export-srt` / `export-ass` 不写样式、不清 `styleDirty` / `dirty` / `meta` | `_editor_service.py` `_style_sidecar_path` / `_persist_track_style` / `persist_style_for`；`shared/contracts/editor.ts` `persistStyleFor`；`useEditorWorkspace.saveTo` 仅在 `mode==='save'` 且 `styleDirty` 时传 `persistStyleFor`（`persistStyle:false`） |
| A2 | **变换排序与 `indexMap`**：所有 transform 在服务端完成排序/规范化后返回 `cues` 与 `indexMap`（长度 = 请求旧 cues 长度，`-1` 表示被删/被并；merge 多源指向同一新下标）；`changed:false` 仍回传恒等映射；`extra.remaining` 如实上报重叠未清数 | `contracts/editor-service.schema.json` `indexMap`；`editor-python.ts` 按 `options.cues.length` 校验并检查映射值 ∈ `{-1} ∪ [0, len(cues))`；渲染层 `selection-model.ts` `mapSelectionAfterTransform` |
| A3 | **加载类型与失败显式化**：`editor.load` 接受 `kind: 'subtitle' | 'danmaku'`（缺省不下发），返回可选 `kind` 与 `warnings`；二进制/非字幕/解析 0 条且跳行 → `load-failed`，不再假成功 0 条；`dialog:pickMedia` 扩 `video/audio/subtitle/danmaku/image` 专属过滤器与 `kind-mismatch`；新增声明 `dialog:pickSaveFile` | `_editor_service.py` `_op_editor_load`；`main/services/dialog.ts`；`main/ipc/features/edit.ts`；`renderer/features/edit/api.ts`；`feature.json` |
| A4 | **`editor.save` 返回值扩展**：`files / bakCreated` 之外新增可选 `encoding`（`'utf-8' | 'utf-8-sig'`）与 `assStats`；`persistStyleFor` 去空白后透传，空白不下发 | `_editor_service.py` `assStats`；`editor-python.ts` `parseAssRenderStats` / `parseAssExportStats` |
| A5 | **弹幕弹性扩容与零静默丢弃**：弹幕泳道两趟渲染 + 按可用高度弹性扩容，放不下顺延排队；返回 `assStats = {rendered,total,delayed,lanes,maxDelaySec}`；主进程与渲染层逐级透传，状态栏显示「弹幕顺延 N」 | `subtitle_editor_core.render_ass_tracks_ex`；`_editor_service.py` `render-ass`；`useEditorPlayback` `danmakuDelayedInfo`；`StatusBar.tsx` |
| A6 | **软封装不变量**：非 burn（soft / mkv，含外挂音轨）一律使用 `buildSoftPackArgv`：`-c:v copy`、mp4 `mov_text` + `language=chi` + `+faststart`、mkv `srt`/`ass` 原生轨、非 m4a 音轨转 AAC；`.ass` + soft/mkv 目标非 `.mkv` 时自动改 `.mkv` 并写入 `warnings`，绝不静默硬烧；字幕输入仅接受 `.srt` / `.ass`；既有 `buildSoftArgv` / `buildBurnArgv` / `buildMergeArgv` 保持 parity 不放宽 | `main/services/compose-core.ts` `buildSoftPackArgv`；`compose-native.ts` `runComposeNative`；`subtitle-python.ts` compose 路径；`shared/contracts/subtitle.ts` `warnings`；`renderer/features/edit/compose-model.ts` `canRunComposeAction` / `describeSoftPackSource` |
| A7 | **播放器首帧与会话**：`firstFrameArrived` 仅当 `loaded === true && positionMs >= 0`；daemon 续帧带代际并由渲染层丢弃旧代/迟到帧；`PLAYER_READY_TIMEOUT_MS = 15000` 超时按失败提示；预览字幕下发检查 `{ok:false}`/reject 并限流上报；daemon 预览 ASS 按实例隔离；视频区点击由 `video-pointer-model.ts` 的 220ms 窗口统一，live 仅走 `player:pointer`、非 live 仅走 DOM | `player-contract.ts`；`_player_daemon.py`；`useEditorPlayback.ts`；`usePlayerRect.ts`；`video-pointer-model.ts`；`useEditorShortcuts.ts` |
