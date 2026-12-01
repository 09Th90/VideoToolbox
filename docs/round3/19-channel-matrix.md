# 第三轮 · 19 个业务通道清单（逐项）

- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 契约源：`src/shared/ipc-contract.ts` 的 `IpcContract` / `IPC_CHANNELS` / `FEATURE_IPC_CHANNELS`
- 结论：**19 = 旧 12 + 设置 4 + 跨功能服务 3**；10 个功能装配项；preload 19 个 invoke 方法 + 2 个事件订阅；窗口控制 4 通道仍是契约外平面，不计入 19。
- 证据编号：E1 `npm run test:ipc`（12 项）、E2 `ipc-registry.test.ts`（53 项）、E3 Electron 真实启动（`test:home:electron` / `test:home:plug`，19 通道缺失时 `registerIpc()` 会在建窗前抛错）、E4 `npm run test:status-info` + `test:status-info:electron`（TS 服务与首页 UI 两条真实 Python 链路）。

## 1. 旧 12 通道（迁移前签名，逐字保留）

| # | 通道 | 归属功能 | preload 方法 | 参数 | 返回 |
|---:|---|---|---|---|---|
| 1 | `config:get` | `config` | `configGet` | `[]` | `AppConfig` |
| 2 | `config:set` | `config` | `configSet` | `[patch: ConfigPatch]` | `AppConfig` |
| 3 | `ffmpeg:check` | `ffmpeg` | `ffmpegCheck` | `[]` | `FfmpegSelfCheck` |
| 4 | `calib:modes` | `calib` | `calibModes` | `[]` | `CalibModeInfo[]` |
| 5 | `subtitle:pickVideos` | `subtitle` | `pickVideos` | `[]` | `{ ok: boolean; files: FileMeta[] }` |
| 6 | `subtitle:probe` | `subtitle` | `probe` | `[paths: string[]]` | `{ ok: boolean; files: FileMeta[] }` |
| 7 | `subtitle:pickSrt` | `subtitle` | `pickSrt` | `[options?: PickSrtOptions]` | `PickSrtResult` |
| 8 | `subtitle:saveSrt` | `subtitle` | `saveSrt` | `[options?: SaveSrtOptions]` | `{ ok: boolean; canceled?: boolean; path?: string }` |
| 9 | `subtitle:writeSrt` | `subtitle` | `writeSrt` | `[options: WriteSrtOptions]` | `WriteSrtResult` |
| 10 | `calib:run` | `calib` | `calibRun` | `[options: CalibRunOptions]` | `CalibRunResult` |
| 11 | `translate:run` | `translate` | `translateRun` | `[options: TranslateRunOptions]` | `TranslateRunResult` |
| 12 | `transcribe:run` | `transcribe` | `transcribeRun` | `[options: TranscribeRunOptions]` | `TranscribeRunResult` |

回归断言：E1 的两项“旧 12 通道”测试逐字比对契约常量、归属表、preload 方法，并断言旧 6 功能挂载后恰好 12 个；E2 另有一项“旧 12 通道逐项兼容”断言声明顺序未变。

## 2. 设置 4 通道（第二轮新增，本轮保持）

| # | 通道 | 归属功能 | preload 方法 | 参数 | 返回 |
|---:|---|---|---|---|---|
| 13 | `settings:get` | `settings` | `settingsGet` | `[]` | `SettingsGetResult` |
| 14 | `settings:patch` | `settings` | `settingsPatch` | `[patch: SettingsPatch]` | `SettingsPatchResult` |
| 15 | `settings:test` | `settings` | `settingsTest` | `[options: SettingsTestOptions]` | `SettingsTestResult` |
| 16 | `settings:pickDirectory` | `settings` | `pickDirectory` | `[options?: PickDirectoryOptions]` | `PickDirectoryResult` |

回归断言：E1 的“新增 settings 4 通道”四项覆盖契约 / 常量 / 归属 / preload、挂载后 16 通道、get/patch/test 分流、pickDirectory 不读不写；E2 的 settings 独立注销用例只移除 4 个设置通道，旧 12 原样保留。

## 3. 跨功能服务 3 通道（第三轮新增）

| # | 通道 | 归属功能 | preload 方法 | 参数 | 返回 | 服务实现 |
|---:|---|---|---|---|---|---|
| 17 | `status:get` | `status` | `statusGet` | `[]` | `StatusGetResult` | Python `status --json`，固定 `probe=find_spec`，绝不追加 `--ping` |
| 18 | `info:probe` | `info` | `infoProbe` | `[path: string]` | `MediaProbeResult` | 先校验本地绝对文件，再调用 Python `info <path> --json` |
| 19 | `dialog:pickMedia` | `dialog` | `pickMedia` | `[options?: PickMediaOptions]` | `PickMediaResult` | Electron 原生文件选择；取消只返回 `canceled` |

独立断言：E1 的“新增 status / info / dialog 3 通道”测试逐项核对三个归属、三个常量、三个 preload 方法、归属表 19 与契约 19；紧随其后的“可独立挂载”测试先注册服务 3 个通道，再挂 settings 4 个，确认互不覆盖。E2 的“status / info / dialog 可独立注销”和 5 个服务处理器用例进一步覆盖固定参数、失败码、路径注入拒绝与对话框取消。

真实链路：E4 的 10 项测试中，5 项直接跑 Python CLI，5 项从 TS `getStatus()` / `probeMedia()` 调真实 Python；status 为 19/19 `find_spec`，字幕 fixture 为 142 cue，另有一条真实 ffprobe 音频断言。

## 4. 不计入 19 的窗口控制平面

| 通道 | 位置 | 说明 |
|---|---|---|
| `win:minimize` | `src/main/index.ts` / `src/preload/index.ts` | 壳层窗口控制，既有 `bare-ipc` 债 |
| `win:toggle-maximize` | 同上 | 同上 |
| `win:close` | 同上 | 同上 |
| `win:maximized` | 主进程广播 / preload 订阅 | 同上 |

E1 明确断言这 4 个通道不在 19 业务契约、不在 preload invoke 白名单、不归属任何功能；它们是下一轮窗口债清理对象，不能拿“19 通道已齐”掩盖。

## 5. 计数与边界

- `IPC_CHANNEL_LIST.length = 19`；`FEATURE_IPC_CHANNELS` 展开去重后 19；`PRELOAD_INVOKE_CHANNELS` 19；事件订阅固定 2。
- `src/main/ipc.ts` 装配 10 个功能：旧 6 + settings + status + info + dialog；顺序为旧 7 项不变，服务 3 项排末尾。
- 19 是业务 invoke 通道数，不含窗口 4 通道与 2 个事件通道；不能把 19 解释为“所有功能端到端通过”。
