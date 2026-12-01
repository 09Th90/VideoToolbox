# Round6 报告：I5 字幕编辑页 — 播放器 spike + 行为盘点 + 契约冻结

- 日期：2026-11-28
- 性质：**冻结轮**（spike 定方案 + S1 行为清单 + ADR-0003/schema），生产 src/ 零改动（已三重佐证）
- 执行：T0（主模型亲控设计与裁决，spike/schema/验证自愿派子模型）
- 一句话结论：**播放器架构经实测定案（S1 主 + S4 兜底，S2 排除），编辑契约完全冻结并与引擎逐字对齐；I5 实现可开工，编辑 op 与播放器解耦可先行。**

## 1. 播放器 spike 裁决（关键产出）

证据：player-spike-report.md + 21 张截图（spike-shots/）+ data/tmp/spike_s*_results.json。

| 路线 | 结论 | 要点 |
|---|---|---|
| **S1 主** | **GO** | 主窗口 `transparent:true + frame:false` + Python 子进程 ctypes child window（父=Electron HWND）+ libmpv wid=child + stdin/stdout JSON 控制 + 几何同步 |
| S2 对照 | NO-GO | wid=顶层 HWND 直嵌：不透明窗口不可见、透明窗口破碎 |
| **S4 兜底** | **GO** | HEVC Chromium 130 直解可播（rVFC 实证）；不可解码才出 ffmpeg 480p 代理（25x realtime）+ HTML5 video；缺口无逐帧步进 |

**反直觉机理（生产照抄）**：Electron 33/Chromium 130 独占窗口合成，mpv 子窗口在不透明窗口下完全不可见；透明窗口下**不透明 HTML 像素压住一切（面板照常画 UI）、透明像素透出 mpv 子窗口**——Qt「原生子窗口盖 UI」问题在 Electron 下反转。视频区=DOM 留空（透明）区。

**S3 播放能力**：hr-seek 均值 1.7ms/最大 11ms（帧吸附）；逐帧精确 33.3333ms；30 次快速 seek 无花屏；mp4/mkv/HEVC(软解)/ASS 轨 mkv 全可播；倍速 0.4985/1.938。

**生产踩坑清单**：跨进程 CreateWindowExW 需父窗口持续泵消息；ctypes 64 位 HWND 设 argtypes；子进程 stdin/stdout 显式 UTF-8（cp936 炸中文路径）；WM_MOUSEACTIVATE→MA_NOACTIVATE 不抢激活；PrintWindow 抓不到外来子窗口（取证用前景化 BitBlt）；terminate 必须调。

**横切变更**：主窗口透明化（index.ts），所有页面自绘不透明背景，实现轮全页回归。

## 2. 交付物

| 文件 | 内容 |
|---|---|
| editor-behavior-inventory.md | Qt 编辑页交互全集（文件/列表/时间轴手势/快捷键/编辑/播放同步/画面字幕层/样式/导出/状态栏/文案）+ 引擎对照 + React 裁剪 |
| editor-adr.md（ADR-0003） | **全冻结**：编辑所有权（Python 权威变换 + TS 交互态/撤销快照栈）、4 op、拖拽先存后压、字节不变式、播放器 S1+S4 协议、DOM 字幕覆盖层、通道 25→30 |
| contracts/editor-service.schema.json | 46 $defs / 37 正例 / 21 负例 / 12 action 全覆盖，Draft 2020-12 全过 |
| player-spike-report.md + spike-shots/ | spike 四问实测 + go/no-go + 21 截图 |
| probes/validate_editor_contract.py + validation.json | 可复跑校验 |
| tools/spike/（TS）+ data/tmp/spike*（Python） | spike 脚本（非生产，不进 build） |

## 3. 主模型裁决记录

**schema 4 项修正**（起草者标出 → 读引擎核实 → 修 ADR → schema 复跑）：
1. AssStyle **21 键**对齐引擎 ASS_DEFAULT_STYLE（早稿误写 strike/漏 outline_color；pos_x/y 可空）
2. EditorCue **允许零长/倒挂**（引擎 duration=max(0,end-start) + clamp_zero_length 原语证明加载态合法；删 endMs>startMs 强约束）；speaker 空串=无归属（非 null）
3. nothing-to-do / no-audio **非错误**：changed:false / hasAudio:false 成功口径
4. playRes [宽,高] 数组 default [1920,1080]

**播放器裁决**：S1 主 + S4 兜底，S2 排除；画面字幕层 DOM 覆盖（透明透视频/不透明 glyph 盖上），纯预览备选 mpv sub-add。

## 4. 验证（生产零改动）

- typecheck 0 错；blocks:self 17/17、scan 14 规则 0 violations；home 4/4；smoke 108 byteEqual
- src/ 三重佐证未接线：grep editor-service/EditorApi/edit:load 零匹配 + src mtime（13:08）早于 round6 产物（14:29+）+ contracts 7 schema
- KB 指纹 SHA/size/mtime_ns 逐位一致（3B405C4E… / 2224530 / 1795839878258491000）
- 日志：logs/r6-zero-change-20261128-144517.log

## 5. 通道规划（实现轮接线）

- 业务 invoke 25→**30**：edit:load/save/transform/waveform + player:command
- 独立平面：player:rect(send) + player:state(event)（同 win:，不计业务）
- preload +5 invoke（editLoad/editSave/editTransform/editWaveform/playerCommand）+ playerRect/onPlayerState；类型 +EditorApi & PlayerApi；LogScope +edit

## 6. Open 项（不阻塞契约）

- **U-07**：transparent 窗口系统级边界（远程桌面/多屏混合 DPI/捕获工具）、rect 1px 错位透桌面、视频区点击归属——实现轮验
- spike 未测成：键盘焦点归属深验证、HEVC 硬解仅单机单样本、libmpv render API 共享纹理替代路线未调研、倍速 2x -3% 偏差未深究

## 7. 下一轮（I5 实现，冻结已就绪）

1. Python editor 服务壳（_editor_cli.py + _editor_service.py，包 subtitle_editor_core 原语）+ player daemon（剥 MpvPlayer Qt Signal，child window + JSON-RPC）
2. TS 适配层 + 30 通道 + preload + **主窗口透明化横切变更**（全页回归）
3. features/edit 渲染：Canvas 虚拟化时间轴（2000 cue 60fps）+ cue 表 + 撤销快照栈 + DOM 字幕覆盖层 + 播放器集成 + 快捷键全集
4. 测试：字节级 round-trip / 变换等价 / 拖拽性能 / 拔插 / 门禁
5. EditPage 退役（+ ComposeModal/fmtTimecode/pages.css 处置）

编辑 op 与播放器解耦——可先实现编辑（不依赖透明化），播放器接线随后。