# 第四轮 · 20 业务通道矩阵（I3 逐项审计版）

- 日期：2026-11-28
- 契约唯一事实来源：`src/shared/ipc-contract.ts`
- 总量：**20 个 invoke 业务通道 + 2 个单向事件通道 + 4 个独立窗口平面通道**
- 原则：每个业务通道恰好归属一个功能；`FEATURE_IPC_CHANNELS` 无重复、无遗漏；**不允许用总数替代明细**。

## 1. 逐项审计

| # | 通道 | 归属 | 契约/归属断言 | 处理器 | 运行 / 行为证据 | I3 判定 |
|---:|---|---|---|---|---|---|
| 1 | `config:get` | config | `ipc-contract` 旧 12；`test:ipc` 1–2 | `features/config.ts` | `test:settings` 46/46 中的密钥脱敏；renderer 只拿空串密钥 | **PASS** |
| 2 | `config:set` | config | 同上 | `features/config.ts` | `test:settings` 46/46：ai/asr/dirs/calib 拒写；DeepL 非空拒写、空串保留 | **PASS** |
| 3 | `ffmpeg:check` | ffmpeg | `test:ipc` 1–2 | `features/ffmpeg.ts` | `test:smoke`：`ffmpegOk=true` | **PASS** |
| 4 | `calib:modes` | calib | `test:ipc` 1–2 | `features/calib.ts` | `test:smoke`：`modeCount=12`；`test:subtitle:contract`：12 项顺序/flag 固定 | **PASS** |
| 5 | `subtitle:pickVideos` | subtitle | `test:ipc` 1–2；electron 22 个 api 键 | `features/subtitle.ts` | preload 白名单存在；处理器未改；**原生文件对话框未自动点击** | **PASS（接线）** |
| 6 | `subtitle:probe` | subtitle | 同上 | `features/subtitle.ts` | 处理器未改；`fileMeta` 路径由 smoke 间接覆盖 | **PASS（接线）** |
| 7 | `subtitle:pickSrt` | subtitle | 同上 | `features/subtitle.ts` | preload 白名单存在；处理器未改；原生对话框未点击 | **PASS（接线）** |
| 8 | `subtitle:saveSrt` | subtitle | 同上 | `features/subtitle.ts` | 处理器未改；写盘仍走 `serializeCues`；原生对话框未点击 | **PASS（接线）** |
| 9 | `subtitle:writeSrt` | subtitle | 同上 | `features/subtitle.ts` | 处理器未改；错误回 `ok:false`，不抛未捕获异常 | **PASS** |
| 10 | `calib:run` | calib | `test:ipc` 1–2 | `features/calib.ts` → `subtitle-python.ts` | `test:calib` 16/16：108 处、BOM/CRLF/序号/时间轴逐字节一致；`test:smoke` 108；electron 108/12786 字节；statsOnly 零写入 | **PASS** |
| 11 | `translate:run` | translate | `test:ipc` 1–2 | `features/translate.ts` → `subtitle-python.ts` | `test:subtitle:python` 2/8、3/8：DeepLx/DeepL 本地 mock，双语落盘，密钥不进日志/响应，无 ERROR | **PASS（本地 mock）** |
| 12 | `transcribe:run` | transcribe | `test:ipc` 1–2 | `features/transcribe.ts` → `subtitle-python.ts` | `test:subtitle:python` 4/8：127.0.0.1 Whisper mock，成功/失败均清 tmpaudio，不删源 | **PASS（本地 mock）** |
| 13 | `compose:run` | compose | 独立 5 条：`ipc-registry.test.ts` 5–9；`test:ipc` 7 | `features/compose.ts` → `subtitle-python.ts` | 上述 5 条 + `test:subtitle:python` 5/8：soft/burn/mkv 真 ffmpeg（Windows burn 实测通过） | **PASS** |
| 14 | `settings:get` | settings | `test:ipc` 3–6 | `features/settings.ts` | `test:settings` 46/46；`settings:electron` cards=10 / passwords=2；`settings:real` 临时数据根 PASS；密钥只回 configured + 掩码 | **PASS** |
| 15 | `settings:patch` | settings | 同上 | `features/settings.ts` | 46/46；`settings:real` 写入全落临时根；calib 六字段走 stdin；AI/ASR/dirs 单源写回；calib 双写为 0 | **PASS** |
| 16 | `settings:test` | settings | 同上 | `features/settings.ts` | 46/46；仍只允许 `ai` / `asr`，calib 无测试按钮 | **PASS** |
| 17 | `settings:pickDirectory` | settings | 同上 | `features/settings.ts` | `ipc-registry.test.ts` 41–42：取消/选中都不落盘；`settings:plug` 10 卡拔插通过；原生对话框未自动点击 | **PASS（接线）** |
| 18 | `status:get` | status | `test:ipc` 11–12 | `features/status.ts` | `test:status-info` 10/10：真实 Python `status --json`，两次结果一致；`status-info:electron` 19/19 模块在位 | **PASS** |
| 19 | `info:probe` | info | 同上 | `features/info.ts` | `test:status-info` 10/10：真实 Python + ffprobe；`fixture_bi.srt` 142 cue，文件哈希不变；Electron 真实链路 PASS | **PASS** |
| 20 | `dialog:pickMedia` | dialog | 同上 | `features/dialog.ts` | `ipc-registry.test.ts` 54–57：取消/三类媒体/异常；原生对话框未自动点击 | **PASS（接线）** |

## 2. 事件通道

| 事件 | 方向 | preload 订阅 | 证据 |
|---|---|---|---|
| `subtitle:log` | 主 → 渲染 | `onLog` | electron IPC 检查收到 17 条；门禁/测试禁止非 NDJSON 行污染响应 |
| `subtitle:progress` | 主 → 渲染 | `onProgress` | 翻译/转写/合成路径；机械校准只发日志，不伪造百分比 |

## 3. 独立窗口平面（不计入 20）

| 通道 | 方向 | 契约常量 | 证据 |
|---|---|---|---|
| `win:minimize` | 渲染 → 主 | `WINDOW_SEND_CHANNELS.minimize` | `test:ipc` 8/12；`window-contract` 门禁 |
| `win:toggle-maximize` | 渲染 → 主 | `WINDOW_SEND_CHANNELS.toggleMaximize` | 同上；main 内最大化/还原行为不变 |
| `win:close` | 渲染 → 主 | `WINDOW_SEND_CHANNELS.close` | 同上 |
| `win:maximized` | 主 → 渲染 | `WINDOW_EVENT_CHANNELS.maximized` | 同上；`WinControlsApi.onMaximizedChange` 不变 |

- 通道字面量只存在于 `src/shared/window-contract.ts`；main / preload 只引用常量。
- 窗口控制**不是业务 invoke 通道**，不混入 20 计数；preload 只暴露 `WinControlsApi` 四个方法，不暴露原始 `ipcRenderer`。
- native 最大化/还原/关闭的 GUI 点击未自动验，属于「原生 GUI 未验项」。

## 4. 归属汇总

| 功能 | 通道数 | 通道 |
|---|---:|---|
| config | 2 | `config:get`, `config:set` |
| ffmpeg | 1 | `ffmpeg:check` |
| subtitle | 5 | `subtitle:pickVideos`, `subtitle:probe`, `subtitle:pickSrt`, `subtitle:saveSrt`, `subtitle:writeSrt` |
| calib | 2 | `calib:modes`, `calib:run` |
| translate | 1 | `translate:run` |
| transcribe | 1 | `transcribe:run` |
| compose | 1 | `compose:run` |
| settings | 4 | `settings:get`, `settings:patch`, `settings:test`, `settings:pickDirectory` |
| status | 1 | `status:get` |
| info | 1 | `info:probe` |
| dialog | 1 | `dialog:pickMedia` |
| **合计** | **20** | — |

## 5. 关键边界

- 20 个通道之外，渲染层不得直接拼 `ipcRenderer.invoke`；preload 白名单是最后闸门。
- 字幕四通道（calib / translate / transcribe / compose）必须经 `services/subtitle-python.ts` → 真实 Python 服务。
- 生产 src 已无 `calibrate.ts` / `calib-ai.ts` / `calib-data.ts` / `translate.ts` / `transcribe.ts` / `calib-terms.json`；`subtitle-engine-bypass` 门禁把 `calib-data` 与 `calib-terms` 也纳入回流面。
- `calib:modes` 只返回 `shared/calib-modes.ts` 的 12 项展示目录（无术语数据、无算法）；执行语义仍由 Python `normalize_mode` 决定。
