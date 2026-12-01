# Round7 / I5 Phase 2 —— TS 主进程编辑接线报告（P2）

- 日期：2026-11-28
- 范围：shared 契约 + main 适配层 / handler + preload + 计数断言 + 编辑服务单测；**不碰** src/renderer（P3）、tools/media/python.test.ts（另一包）、tools/gates、package.json（P7）、Python 工程
- 契约依据：docs/round6/editor-adr.md（§4 协议 / §5 op / §6 DTO / §7 通道，冻结）+ contracts/editor-service.schema.json（DTO 逐字）

## 1. 交付清单（8 项全交付）

| # | 文件 | 动作 | 内容 |
| --- | --- | --- | --- |
| 1 | src/shared/types.ts | 改 | LogScope +`'edit'`（L8-9，注释注明编辑 4 op + 播放器共用、不新增 player scope）；新增编辑域 DTO：EditorCue（int 毫秒，endMs 容忍零长/倒挂，speaker 空串=无归属）、EditorMeta、EditorSaveMeta（save 用 newline/hasBom）、AssStyle（引擎 ASS_DEFAULT_STYLE 21 键逐字，outline_color/strikeout/pos_x/pos_y 齐）、EditorStats、EditorTransformAction（type 判别联合 12 种：shift/shift-all/set-boundary/split/merge/delete/insert/fix-overlaps/clamp-zero/renumber/stats/render-ass）、EditorTransformExtra、EditorLoadPayload、EditorSaveFileEntry、EditorServiceError（新增 5 码 + 复用 6 码）、EditorLoadResult/EditorSaveOptions/EditorSaveResult/EditorTransformOptions/EditorTransformResult/EditorWaveformOptions/EditorWaveformResult（ discriminated union，无 partial，只 failed|timeout）；新增 EditorApi（editLoad(file)/editSave/editTransform/editWaveform，ADR §7 口径 load 为原始 file 字符串） |
| 2 | src/shared/ipc-contract.ts | 改 | IpcContract +4（edit:load args[file:string] / edit:save / edit:transform / edit:waveform args[options]）；IPC_CHANNELS +4；FEATURE_IPC_CHANNELS +`edit:[4]`（表末尾追加）；PRELOAD_INVOKE_CHANNELS +4；四表同步；SubtitleInvokeMethod 交集改为 `SubtitleApi & MediaApi & EditorApi`；注释 25→29（头部通道总账、preload 白名单 29 键说明） |
| 3 | src/shared/player-contract.ts | 新建 | 骨架（照 window-contract.ts）：PLAYER_SEND_CHANNELS{rect:'player:rect'} / PLAYER_EVENT_CHANNELS{state:'player:state'} + PlayerRectPayload{x,y,w,h,dpr} / PlayerStatePayload（positionMs/durationMs/pause/fps/aspect 增量字段）+ PLAYER_CONTRACT 出口；player:command（业务 invoke）按 ADR §10.5 留给 phase 3 随接线加入 IpcContract，本骨架不预占 |
| 4 | src/main/services/editor-python.ts | 新建 | 照 media-python.ts 模板：入口候选只认 `_editor_cli|_editor_service.py`、默认 `src/features/_editor_cli.py`、`VT_EDITOR_SERVICE_ENTRY` 覆盖；复用 python-cli runner；EDITOR_OP_TIMEOUT_MS{load/save/transform:30s, waveform:0}、idle 180s、stdout 32 MiB；parseEnvelope（编辑 op 无 partial/canceled，status 仅 ok|failed|timeout）；handleStderrLine（scope 固定 'edit'，seq 严格递增 + requestId 匹配）；错误码 load-failed/save-failed/invalid-cues/boundary-too-short/waveform-failed + 复用 6 码；wire→DTO 严格解析（cues int 毫秒、style 21 键逐字校验、meta/stats/files/extra 全量校验，坏 result 一律 internal，不静默补默认值）；无音轨成功口径（hasAudio:false + peaks:[] + sampleCount:0 → ok；不一致反判 internal）；editorLoad/editorSave/editorTransform/editorWaveform 四入口，deps{runner/config/onLog/onProgress/requestId} 可注入 |
| 5 | src/main/ipc/features/edit.ts | 新建 | 照 compose.ts：4 handler 调 editor-python，deps={onLog:log, onProgress:progress}（事件复用 subtitle:log/progress，scope=edit） |
| 6 | src/main/ipc.ts + src/preload/index.ts | 改 | ipc.ts：FEATURE_MOUNTS 14→15（+edit，追加末尾），头部注释与启动自检注释 25→29 / 14→15；preload：apiImpl 类型 `SubtitleApi & MediaApi & EditorApi` +4 方法（editLoad 传原始 file 字符串），全部走 PRELOAD_INVOKE_CHANNELS 白名单 |
| 7 | 计数断言 25→29 / 14→15 | 改 | src/main/ipc/ipc-registry.test.ts（EDIT_CHANNELS 入 ALL_CHANNELS、契约 29 通道断言、preload 29 方法、REAL_FEATURES +edit、15 功能挂载 29 通道；旧通道组与事件断言未动）；tools/settings/ipc-contract.test.ts（EDIT_CHANNELS、五套→六套断言含 edit 互斥检查、preload 29 invoke 白名单计数与 4 方法绑定、15 功能装配顺序含 edit、29 通道三处计数；旧 12 通道 / 窗口平面断言保持）；tools/subtitle/contract.test.ts（L78-85 区 25→29 五处 + 用例名） |
| 8 | tools/editor/editor-service.test.ts | 新建 | 照 tools/media/media-service.test.ts：fake runner 全覆盖（不依赖真 Python，P1 并行安全）。15 用例：冻结常量表 / load 成功逐字段 + speaker 归一 + stdin 口径（op/params/30s/idle/32MiB）/ load 本地拒绝与错误码透传 / 信封校验 10 负例 + 坏 JSON + 空响应 / 32MiB 超限不解析截断 / save params 必填化（meta 只含 newline/hasBom、speakerMode 缺省 merged、persistStyle 缺省 false、style 仅显式下发）+ save-failed + 空 files/缺 bakCreated internal / transform action 逐字下发 + 11 种 action 抽查 + 空转 changed:false 成功口径 + boundary-too-short/invalid-cues 透传 + 缺 label/浮点毫秒 internal + 缺 action 本地拒绝 / waveform 成功映射 + peaksPerSec 缺省 200 + timeoutMs=0 + 无音轨成功口径 + 违约 internal + waveform-failed/timeout / stderr NDJSON（scope=edit、seq 递增、requestId 匹配、不匹配与坏行只落 dim）/ requestId 注入 + canceled 兜底 internal |

## 2. 验收数字（全部实跑，日志见 docs/round7/logs/p2-*.log）

| 项 | 要求 | 实测 | Exit |
| --- | --- | --- | --- |
| typecheck:node | 通过 | **PASS**（p2-typecheck.log，node+web 合并跑） | 0 |
| typecheck:web | 通过 | **PASS（0 错）**；过程观测：17:15 时 23 键全在 src/renderer（P3 在途），P3 落地后复跑归零（p2-typecheck-web.log exit 0） | 0 |
| test:ipc | 12/12 | **12/12**（p2-test-ipc.log） | 0 |
| test:subtitle:contract | 7/7（29 通道） | **7/7**，含「IPC 契约：29 个业务通道」 | 0 |
| ipc-registry.test.ts | 全绿 | **58/58**（p2-test-ipc-registry.log） | 0 |
| tools/editor/editor-service.test.ts | 全绿 | **15/15**（p2-test-editor.log） | 0 |
| test:settings | 46/46 不回归 | **46/46**（p2-test-settings.log） | 0 |
| 回归 test:media:unit | 不回归 | 18/18 | 0 |
| 回归 test:status-info | 不回归 | 10/10 | 0 |
| 回归 test:home | 不回归 | **4/4**（P3 落地后恢复；过程观测 2/4 见 §4） | 0 |
| 门禁 test:blocks:scan | 0 违规 | totals violations=0（新增 shared/main 文件未触发 14 规则） | 0 |

未跑 npm run build（按任务约束）；未新增事件通道；密钥脱敏沿用 python-cli 既有 redact 路径未改动。

## 3. 契约遵循要点（自检）

1. **DTO 逐字**：EditorCue/EditorMeta/AssStyle(21 键)/EditorStats 与 schema 一致；AssStyle 用 `outline_color`/`strikeout`（不是 strike），pos_x/pos_y `number|null`。
2. **通道签名**：edit:load args=[file:string]（ADR §7 表），其余三个 args=[options]，与任务清单一致。
3. **事件不新增通道**：编辑日志/进度走 subtitle:log/progress，adapter scope 固定 'edit'（EDITOR_LOG_SCOPE 导出供诊断）。
4. **非错误口径**：transform 空转（空选中/无重叠）= 成功 changed:false + label 提示，适配层原样透传不报错；波形无音轨 = 成功 hasAudio:false + peaks:[] + sampleCount:0，且对「hasAudio:false 却带 peaks」反判 internal（防服务违约）。
5. **超时冻结**：load/save/transform 30s、waveform 0（Python 侧 600s 看门狗 + idle 180s 由 runner 兜底）；params 不携带 timeoutMs。
6. **LogScope 只加 edit**；密钥脱敏沿用；旧通道组（LEGACY_CHANNELS/SETTINGS/SERVICE/COMPOSE/MEDIA）与事件断言逐字未动。

## 4. 并行协作记录（P3 在途碰撞 → 已收敛，非本包缺陷）

时间线：baseline 16:39-16:53 → P3 于 **17:02** 落地 `src/renderer/src/features/edit/feature.json` → 本包 17:15 复测出现两处包外红灯 → **P3 于 17:2x-17:3x 连续落地修复 → 17:3x 终测全绿**。

1. **typecheck:web**：过程观测 23 键全在 src/renderer/（features/edit 新组件 implicit-any / 缺模块 / `fps` 未定义，以及 `useSubtitleWorkspace.ts:161` 的 `Record<LogScope, LogEntry[]>` 缺 `'edit'`——后者由本包 LogScope 扩宽触发、修复点在渲染层 log store，按边界归 P3）。P3 落地后 web 0 错，typecheck 双 tsconfig 全过。
2. **test:home**：P3 落 features/edit/feature.json 但 legacy `edit` 项尚未退役时，导航 8 项（edit 重复）≠ 期望 7/6（2/4）；P3 完成 D13 legacy 退役后恢复 **4/4**。本包未越界改 src/renderer/。
3. **移交项**：tools/media/electron-ipc-check.js、tools/subtitle/electron-ipc-check.js 仍写死「25 invoke」注释/计数，属 build+electron 冒烟（test:media:electron / test:subtitle:electron），不在本轮验收清单与被授权改动文件内——留给后续轮次随 electron 冒烟一起修。
4. P1 的 `src/features/_editor_cli.py` 已在 Python 工程出现（本轮未依赖，单测全走 fake runner）；phase 3 集成时用 `VT_EDITOR_SERVICE_ENTRY`/`VT_PYTHON_ROOT` 走真实联调。

## 5. 日志清单

- docs/round7/logs/p2-typecheck.log（npm run typecheck 全量，node+web，exit 0）
- docs/round7/logs/p2-typecheck-web.log（typecheck:web 单独复跑，exit 0，0 错）
- docs/round7/logs/p2-test-ipc.log（12/12）
- docs/round7/logs/p2-test-subtitle-contract.log（7/7）
- docs/round7/logs/p2-test-ipc-registry.log（58/58）
- docs/round7/logs/p2-test-editor.log（15/15）
- docs/round7/logs/p2-test-settings.log（46/46）
- docs/round7/logs/p2-regression.log（home 4/4、media:unit 18/18、status-info 10/10）
