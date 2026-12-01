# I5 字幕编辑页 · S1 行为清单（Qt 版盘点 → React 重建依据）

- 日期：2026-11-28（Round6 冻结轮）
- 依据：Python 工程 `src/features/subtitle_edit/page.py`（1981 行）、`subtitle_editor.py`（1669 行控件）、`subtitle_editor_media.py`（578 行）、`subtitle_overlay.py`（978 行）、`src/subtitle_editor_core.py`（896 行引擎）——探测已精读，行号均指这些文件
- 用途：features/edit 实现轮的验收依据；文案原文照搬，交互语义保留，Qt 特有控件可简化（§13）

---

## 1. 文件操作

| 动作 | 行为 | 文案/细节 |
|---|---|---|
| 打开视频 | Ctrl+O；起点 `get_saved_download_dir()`；过滤器 MEDIA_FILE_FILTER | page.py:993 |
| 按路径载入 | 拖拽/命令行入口；mpv 缺失也降级载入+后台补装（v1.14.1） | :1004 |
| 关闭视频 | 只卸视频不动字幕 | :1037；「已关闭视频」:1065 |
| 打开字幕 | 过滤器 `字幕文件 (*.srt);;文本文件 (*.txt);;所有文件 (*.*)` | :1068 |
| 载入成功 | InfoBar | 「已载入 %d 条（编码 %s，换行 %s）」+ 可选「；跳过 %d 行无法识别的内容」:1106-1111 |
| 新建字幕 | 空文档 | :1113 |
| 保存 | Ctrl+S；无内容拒绝 | 「没有内容」/「当前没有可保存的字幕」:1144 |
| 另存为 | Ctrl+Shift+S；过滤器 `SRT (*.srt);;ASS 含当前样式 (*.ass);;所有文件` | :1151 |
| 写出 | **首次覆盖前自动留 `.bak`**（仅当无同名 .bak）；ASS 后缀走 render_ass+面板样式 | :1164-1182 |
| 脏退出确认 | 自建顶层模态 ConfirmDialog（qfluentwidgets MessageBox 会被 mpv 原生子窗口吃掉点击） | 标题「字幕尚未保存」正文「当前改动还没写回文件，确定要放弃吗？」按钮「放弃改动」/「取消」:982 |

## 2. Cue 列表（CueTable，subtitle_editor.py:764）

- 列：`# / 起始 / 结束 / 时长 / 文本`；可编辑列 = 起始/结束/文本
- 文本内换行显示为 ` / `（NL_SEP），提交还原
- 提交走 `_on_cell_committed`（page.py:1755）→ clock_to_ms / set_boundary / 改 text → 压撤销（标签「改起点」「改终点」「改文本」）；**非法时间静默复原该行**
- 列表在时间轴下**抽屉默认收起**，toggle_list 展开（:342-349, :557）

## 3. 时间轴手势（WaveformTimeline，subtitle_editor.py:130）

| 手势 | 语义 |
|---|---|
| 左键拖播放头 | 标尺区任意位置、或波形区橙线 ±6px（PLAYHEAD_GRAB_PX）按下即抓；cue 轨不抢占；拖动中连续 seek |
| 左键点空白 | 位移 <4px（PAN_THRESHOLD）= 点击定位 + 恢复播放头跟随 |
| 左键拖空白/波形 | 平移视图；平移自动**关播放头跟随** |
| 左键拖字幕块中部 | 平移该条 |
| 拖块边缘 5px | 改起点/终点 |
| 多选批量拖 | 所有选中条以按下时刻原始坐标为基准加同一位移（move/批量改起点/批量改终点三路） |
| 中键拖 | 平移 |
| 滚轮 | 以鼠标为锚缩放 1.15×；Shift/Ctrl+滚轮 = 横向滚动 |
| Shift 点选 / Ctrl 点选 | 范围选 / 加减选 |
| cue 轨空白拖 | 框选（band） |
| 双击字幕块 | 请求在该时刻切分 |
| **吸附** | **无**（全工程无 snap；帧对齐只靠 hr-seek/逐帧） |

- 缩放范围 4~20000 px/s；fit_all；帧刻度（≥5px 画线、≥56px 标帧号）；≥800pps 播放头旁显示 `MM:SS.mmm fN`；fps 来自 mpv container-fps
- 性能：局部重绘（set_position 窄带失效 + paintEvent clip）

## 4. 快捷键全集（page.py:574-608）

Space 播放/暂停；`,`/`.`/←/→ 逐帧；Shift+←/→ ±100ms（**seek 播放头**，与媒体条按钮的 shift_selected 平移选中条是两路）；Alt+←/→ ±1000ms；↑/↓ 上/下一条（未选中时从最近条起步）；`[`/`]` 取起点/终点；Ctrl+K 切分；Ctrl+A 全选（焦点在输入框时交还全选文本）；Del 删除；Ctrl+Z 撤销；Ctrl+Y/Ctrl+Shift+Z 重做；Ctrl+S/Ctrl+Shift+S 保存/另存；Ctrl+O/Ctrl+Shift+O 打开视频/字幕；Ctrl+=/Ctrl+- 缩放；Ctrl+0 整轨适配；Ctrl+Shift+F 适配选中区间。

## 5. 编辑操作（落库 + 撤销标签）

| 操作 | 行为 | 失败文案 |
|---|---|---|
| 切分 | 先压撤销「切分」，落不下回滚快照 | 「切分位置太靠近边界（每条至少保留 %.0fms）」/「没有可切分的条目」 |
| 合并 | 表格多选 ≥2 条 | 「合并需要选中至少两条」 |
| 删除 | 选中条 | 「已删除 %d 条（Ctrl+Z 可撤销）」/「没有选中的条目」 |
| 插入 | 播放头处 1.5s 空白并自动进入文本编辑 | — |
| 取起点/终点 | set_boundary | 「该时间点无法作为边界（会把条目压得过短）」/「先选中一条字幕」 |
| 平移 | 媒体条按钮 ±0.1s 两档（shift_selected） | 「先选中要平移的条目」 |
| 撤销/重做 | 整档快照 | 「已撤销：{label}」/「没有可撤销的操作」 |
| **拖拽撤销时序** | _on_drag_started 先存整档快照 _pre_drag，**首次 cue_dragged 才压撤销**（snapshot=先前快照） | :1706-1721 |

引擎有但 **UI 无入口**（服务化需要给它们正名）：shift_all / fix_overlaps（「没有相邻重叠」）/ clamp_zero_length（「没有零长/倒挂的条目」）/ renumber。

## 6. 播放同步

- MpvPlayer 信号 → _on_position 刷时间轴/时间码/_sync_current；_on_duration 补字幕轨/贴合视频框；_on_playing 切播放图标
- **当前 cue 高亮**：index_at(ms) → 属性面板回显「· %d/%d · %.2fs」+ 画面层 set_position/set_selected + 时间轴选中色；无命中显示「（当前时间点没有字幕）」
- 时间码：`%s / %s`（ms_to_clock）
- 无视频按空格**不弹对话框**，InfoBar「还没有视频」/「先打开一段视频（Ctrl+O，或把文件拖进窗口），空格才是播放/暂停」
- 播放头跟随：_ensure_visible 25% 边距；平移后自动关跟随

## 7. 画面字幕层（SubtitleStage，subtitle_overlay.py:88）

- **顶层透明窗口**（原因：mpv 原生子窗口盖住同父 UI；透明只对顶层生效）；60ms 定时几何同步；mask 只盖字幕块+18px 不挡主窗操作
- 交互：点选（单选语义）；拖动=写自由位置 pos_x/pos_y（不改 alignment/margin）；8 向把手缩放（写 scale_x/y 或 size）；双击字幕=就地编辑（Enter 提交/Shift+Enter 换行/Esc 取消/focusOut 提交）；双击空白=播放暂停；右键「删除此字幕」/「就地编辑」；层内 Del/Ctrl+Z/Ctrl+Y/Ctrl+A/Space 转命令
- 拖动过程 25Hz 节流预览，松手才落盘+重建

## 8. 预览样式与持久化

- 样式字典 = ASS_DEFAULT_STYLE（font/size/color/outline/shadow/bold/alignment/margin_v/l/r/scale_x/y/spacing/border_style/back_color/pos_x/pos_y）
- 持久化 `<DATA_DIR>/subtitle_style.json`（只认已知键；原子 .part+replace）
- **POS_KEYS=(alignment,margin_v,margin_l,margin_r)**：改这些清自由位置；改字号/颜色等保住自由位置

## 9. 导出

- export_subtitle 与另存为区别：**不改 doc.path/dirty**
- 无后缀补 .srt；只许 .srt/.ass（「不支持的格式」/「导出只支持 .srt / .ass（当前 %s）」）；_bak_once；按时间轴排序
- SRT 多说话人（≥2）弹询问：「检测到 %d 个说话人，按哪种方式导出 SRT？」说明「· 合并为一个文件…行首带 [说话人N] 前缀；· 按说话人拆分：每人一份独立 SRT（各自时间轴…）」按钮「合并为一个文件」/「按说话人拆分」/「取消」
- 拆分命名 `-说话人N` / `-无归属`；「已导出 %d 条独立字幕轨」
- ASS 用 render_ass+样式（PlayRes 恒 1920x1080）
- **无编码选项 UI**（SRT 恒 UTF-8±原 BOM；ASS 恒 UTF-8+LF）
- 内嵌字幕 open_compose 走 ComposeDialog（软封装 copy 不重编码；内存 cues 写临时 embed.srt）；「内嵌字幕需要一段视频；字幕用当前编辑的这份」/「先在波形上打轴，或用「插入」新建一条」

## 10. 状态栏

`　|　` 连接：视频：{basename|未打开}、字幕：{basename|未保存}、%d 条 / %d 字、重叠 %d（有才显）、过短 %d、编码 %s/CRLF|LF、缩放 %.0fpx/s、● 未保存。

## 11. 播放器相关文案

- 「播放器不可用」+err[:300]（同错误 60s 去重）
- 「正在补齐播放组件」/「libmpv-2.dll（约 39MB，仅首次）下载中，完成后自动恢复视频预览」/「播放组件补装失败」/「播放组件已就绪」/「视频预览已恢复可用」
- 缺失提示：「未找到播放组件：\n{dll}\n\n请在程序目录执行（首次约 40MB）：\n    python tools\download_open_source_deps.py --only mpv\n\n或到发布页手动下载 libmpv-2.zip 解压到 tools\mpv\。\n该组件为 LGPL 构建，不随安装包分发。」
- 波形：「无法生成波形」/「波形生成失败：{msg[:120]}」/「波形就绪（%d 个采样点）」/「该媒体没有音频轨」
- 读取失败/保存失败/导出失败/分轨导出失败

## 12. 引擎已有 vs 需提取/新建

| 能力 | subtitle_editor_core（直接服务化） | 需提取/新建 |
|---|---|---|
| SRT/ASS 解析 + 字节不变式 | SubtitleDoc.load_bytes/parse/dump/to_bytes（BOM/CRLF/speaker 对称） | 载入 InfoBar 文案拼接 |
| 时间换算 | ms_to_srt/ms_to_clock/clock_to_ms/ms_to_ass | — |
| 平移/边界/切分/合并/删除/插入/排序/修复/统计 | shift_cues/set_boundary/split_cue/merge_cues/delete_cues/insert_cue/sort_cues/fix_overlaps/clamp_zero_length/renumber/stats | 三方选中态解析、失败回滚+文案、多选拖动基准算法（控件 mouseMove 内，下沉为批量 op） |
| **时间轴缩放 scale** | **无** | **需新写原语**（Qt 也没有） |
| **吸附 snap** | **无** | 需新写（若复刻剪映体验；Qt 无） |
| 撤销/重做 | UndoStack（整档快照、label、pre-drag snapshot） | 标签命名表、dirty 联动、拖拽先存后压时序（TS 快照栈承接） |
| 查询 | index_at/nearest_index/overlaps_count/total_chars/snapshot/restore/cues_signature | 播放头跟随/当前条高亮 |
| ASS 预览/导出 | render_ass+样式字典+speaker 配色（预览导出同源） | 样式持久化、POS_KEYS 语义、导出编排（排序/分轨询问/.bak） |
| 说话人 | split_speaker_prefix/speaker_color_map/split_by_speaker/speaker_stats/speaker_voice_map | 分轨对话框与命名 |
| 播放器 | （media 层）wid/hr-seek/逐帧/倍速/aspect/fps | attach 时机、补装编排、降级、去重提示；**音量=不存在（新增能力）** |
| 波形 | （media 层）extract_peaks/WaveformCache（200pps、磁盘缓存、600s 看门狗） | 线程编排+进度（服务化剥 Qt Signal） |
| 画面字幕层 | — | SubtitleStage 全套；React 下 DOM 层或 mpv sub-add 替代，pos/scale 写入语义保留 |
| 视频探测 | info 命令 _info_av（**无 aspect**） | 编辑页用 mpv 属性（duration/container-fps/video-params.aspect）；服务化补 aspect 或前端自算 |

## 13. React 重建裁剪建议

**必须保留（契约级）**
1. 字节不变式：打开-保存零编辑=字节不变（BOM/CRLF/编码/speaker 对称）；.bak 首次覆盖
2. 拖拽撤销时序：先存整档快照、首次拖动才压栈、松手提交
3. 多选批量拖基准算法（按下时刻原始坐标+同一位移）
4. 播放头跟随开关语义（平移关跟随、点击定位恢复）
5. 当前 cue 高亮三方同步（列表/时间轴/预览）
6. 快捷键全集（§4）；非法时间静默复原
7. 导出编排（.srt/.ass 限制、说话人分轨询问、不改 dirty）
8. POS_KEYS 自由位置语义；样式持久化只认已知键
9. 失败文案原文（§1/5/9/11）

**可简化/替换**
1. 画面字幕层：Qt 顶层透明窗+mask 是 mpv 原生子窗口盖 UI 的补丁——**若 spike 证明 Electron 下 DOM 可覆盖视频区则用 DOM 层；若不能，预览走 mpv sub-add（引擎 API 已有 set_subtitles），交互式 pos/scale 编辑降级或独立透明窗（I7 overlay 先例）**。spike 结论决定。
2. ConfirmDialog 自建模态的原因（MessageBox 被 mpv 吃点击）在 React DOM 模态下若层级成立则自然消解
3. WaveformTimeline QPainter 局部重绘 → Canvas 虚拟化（2000 cue 拖拽 60fps 验收）
4. 抽屉/九宫格/色板等控件用 ui/primitives 现有件
5. 音量控制 Qt 没有——I5 是否新增由 ADR 决定（默认不加，保持对齐）
6. scale/snap 原语 Qt 没有——I5 默认不做（引擎无，新增属范围扩张），ADR 记录