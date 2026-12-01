# 第三轮集成验收报告（R3-90）

- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 时间：2026-11-27 18:30–18:45（UTC+8）
- 范围：R3-00 三项尾项实际关闭、19 业务通道逐项回归、status/info 真实只读链路、home 整目录拔插、门禁基线刷新、I3 前置建议。
- 结论：**本轮验收 1–7 全部通过；第三轮整体不宣布完成**——真实模型连通、安装包形态、旧引擎配置热更新仍按边界未验证。

## 1. 验收对照

| # | 验收项 | 结果 | 关键证据 |
|---:|---|---|---|
| 1 | R3-00 三项尾项全部有负例测试并通过 | **PASS** | Python `tests.test_settings_service` 35/35；TS `test:settings` 38/38；服务声明负例夹具 exit 1 / 2 命中 |
| 2 | typecheck / build / calib / smoke / ui / settings / ipc 不回归 | **PASS** | 见第 6 节命令表；calib 逐字节、smoke `changes=111 / byteEqual=true` |
| 3 | test:status-info / home / home:electron / home:plug 全通过 | **PASS** | 10/10、4/4、7 导航基线、7→6→7 |
| 4 | 真实 status/info 只读链路成功，fixture 仍 142 cue | **PASS** | TS `getStatus()` / `probeMedia()` 调真实 Python；142 cue、59.5s、真实 ffprobe 音频 |
| 5 | home 7→6→7，默认页回退与快捷入口更新正确 | **PASS** | 移出后 `#page-download`、quick=0；恢复后 `#page-home`、quick=6 |
| 6 | 字幕四分段、术语库、settings 所有权不回归 | **PASS** | 四分段=4；术语库 SHA256 一致；`test:settings` 38 项；`settings-dual-write=0` |
| 7 | 刷新门禁基线，旧 21 条之外无新增红灯 | **PASS** | 21/4 逐规则 delta=0；新规则 `manifest-service-undeclared` 0 命中 |

## 2. R3-00 三项尾项关闭

### 2.1 短密钥脱敏（1–5 字符）

- 落点：`视频工具箱\src\features\_settings_service.py` 的 `_redact()`。
- 规则：≥6 字符精确替换为 `***`；1–5 字符一旦命中，整条错误降级为通用文案，通用文案本身也会校验不含任何密钥值。
- 负例覆盖：`ShortSecretRedactionTest` 8 项，覆盖 patch 保存失败、`settings:test` AI/ASR 草稿、CLI stdout/stderr、通用文案撞密钥、6 字符边界、长密钥不回归。
- 结果：Python `tests.test_settings_service` **35/35 OK**；TS `test:settings` **38/38 pass**。

### 2.2 DataRootPatch 互斥

- 落点：`contracts\settings-service.schema.json` 的 `DataRootPatch` 由 `anyOf` 改为 `oneOf`。
- 负例覆盖：Python `ContractSchemaTest.test_data_root_patch_mutual_exclusion` 让 `path+reset=true`、`reset=false`、只给 `migrate` 三类都抛 `jsonschema.ValidationError`；合法 `path`、`path+reset=false`、`reset=true` 通过。`DataRootTest` 另证服务层在写指针前拒绝 `path+reset=true`。
- TS 侧：`数据根契约：DataRootPatch 用 oneOf 互斥 path 与 reset=true` 与 `数据根补丁：path + reset=true 在服务层拒绝，合法 path / reset 不回归`；冲突补丁 runner 调用次数 0。
- 结果：Python 35/35、TS 38/38 全过。

### 2.3 settings 服务依赖声明

- 落点：`src\renderer\src\features\settings\feature.json` 的 `services` 从空数组改为 4 个对象声明：`settings.get / settings.patch / settings.test / settings.pickDirectory`，均带 channel。
- 正向：Python `FeatureManifestContractTest` 按 `contracts/feature.schema.json` 校验 4 项；TS `settings manifest：服务声明按对象形态通过 feature.schema.json 校验` 校验 id/channel/未知字段/解析结果。
- 负向：门禁 `manifest-service-undeclared` 的违规夹具故意不声明 `settings.get` + `info.probe`，扫描 **exit 1、2 命中、1 个文件**；合规夹具 **exit 0、0 命中**。自测里该夹具期望命中并通过。
- 结果：真实工程扫描该规则 **0 命中**；settings 4 项声明同时满足 `feature.json` 解析与门禁。

## 3. 19 业务通道

19 = **旧 12 + settings 4 + status/info/dialog 3**。逐项通道、归属、preload 方法、参数、返回与断言见 `docs/round3/19-channel-matrix.md`。

- `test:ipc` **12/12**：旧 12 逐字、settings 4 四重一致、服务 3 独立归属、preload 19 个 invoke 全部走白名单常量、主进程 10 个功能装配顺序、窗口 4 通道不混入 19。
- `ipc-registry.test.ts` **53/53**：契约 19、旧 12 声明顺序、preload 旧 12 方法名、真实处理器表、10 功能挂载 19 通道、独立注销/重挂、回滚、settings 4 / 服务 3 的逐项行为。
- Electron 真实启动：home 基线与拔插均通过；若 19 通道缺失，`registerIpc()` 会在建窗前抛错。

## 4. status / info 真实只读链路

`npm run test:status-info` 已扩展为 **10/10**：R3-04 原 5 项直接跑 Python CLI，集成新增 5 项从 TS 服务层调真实 Python（`tools/status-info/status-service-real.test.ts`）。另用 `npm run test:status-info:electron` 补了一条**首页 → preload → IPC → status 服务 → 真实 Python**的完整 Electron 链路：默认页 `page-home`、4 张首页卡、状态行 `19/19 在位（find_spec，仅模块存在性）`、preload 三方法齐全，`ai_config.json` 与 fixture 哈希前后不变。

| 断言 | 结果 |
|---|---|
| `getStatus({ config })` → 真实 `status --json` | ok=true；features 19、id 不重复、19/19 available；`probe='find_spec'`；`appRoot/python` 指向真实工程 |
| status 连续两次归一化 | `deepEqual` 通过 |
| `probeMedia(fixture)` → 真实 `info` | kind=subtitle、format=srt、**142 cue**、`durationSec=59.5`、`timeSpan=00:00:00.000 → 00:00:59.500`、`nTranslated=0` |
| 真实 ffprobe 音频 | `C:\Windows\Media\Windows Navigation Start.wav`：kind=audio、format=wav、`pcm_s16le`、2 声道、44100 Hz |
| 缺失文件失败路径 | `file-not-found`，真实 runner 调用次数 **0**，不创建文件 |
| 只读性 | 测试前后 fixture 与 Python `data/ai_config.json` SHA256 不变；集成前后 7 个 Python 文件哈希全部不变（`logs/python-config-before.txt` / `after.txt`） |
| 探针口径 | status 不追加 `--ping`；Python 契约测试 `test_schema_rejects_ping_payload` 明确拒绝带 `ai.ping` 的输出 |

fixture SHA256：`3cb01559c73096b0df93e73483691ac80eeac93d45e4e4cd4c19be6dc234c6e8`（12919 bytes）。
Python 契约回归：`tests.test_status_info_contract` **12/12 OK**。

## 5. home 整目录拔插（7→6→7）

工具：`tools/home/home-plug-test.mjs`，真实工程只读；复制到系统临时目录，`node_modules` 用 junction，`docs/data/out` 不复制；只移动副本里的 `src/renderer/src/features/home`，`try/finally` 恢复，未完成正常构建时再 `final-restore`。本次临时副本已清理，真实 `features/home` 11 个文件完整。

| 阶段 | 导航 | 默认页 | 快捷入口 | 逐页访问 | 字幕 / 设置 |
|---|---:|---|---:|---|---|
| 基线（home 在位） | **7**：首页/视频处理/视频库/字幕处理/字幕编辑/流水线/设置 | `#page-home` | **6**：download/library/subtitle/edit/pipeline/settings | 7 页逐项 active | 4 分段 / 9 卡 / 2 密码框 |
| 移出 `features/home` | **6**：无首页 | `#page-download` | **0**，`.home-launch` 不存在 | 6 页逐项 active | 4 分段 / 9 卡 / 2 密码框 |
| 恢复 home | **7**，回到首页默认 | `#page-home` | **6** | 7 页逐项 active | 4 分段 / 9 卡 / 2 密码框 |

- 快捷入口只消费 `shell.listPages()` + `shell.navigate(id)`，过滤 `showInNav` 并排除 home 自身；没有硬编码兄弟页面清单。
- 默认页由注册表 `default: true` 决定；home 移除后退回注册表第一可用页，不是硬编码 `download`。
- 证据：`logs/integration-home-plug.log`、`logs/home-plug-2026-11-27T10-36-29-107Z.log`、`logs/integration-home-electron.log`。

## 6. 主回归与第三轮测试

| 命令 | 结果 | 关键数字 / 证据 |
|---|---|---|
| `npm run typecheck` | PASS | node + web 0 错误 |
| `npm run build` | PASS | 主进程 119.68 kB / preload 4.77 kB / renderer 107 modules |
| `npm run test:calib` | PASS | 4 组格式夹具 + 10 个片源模式逐字节；bi 111 changes |
| `npm run test:smoke` | PASS | modeCount=12、changes=111、byteEqual=true、ffmpegOk=true |
| `npm run test:ui` | PASS | AI 提示、片源模式、DeepL 显隐、浅色主题全过 |
| `npm run test:settings` | PASS | **38/38**（含 config 所有权、短密钥） |
| `npm run test:ipc` | PASS | **12/12** |
| `ipc-registry.test.ts` | PASS | **53/53** |
| `npm run test:status-info` | PASS | **10/10**（Python CLI 5 + TS 服务真实链路 5） |
| `npm run test:status-info:electron` | PASS | 首页 4 卡、状态行 19/19 + find_spec、preload 三方法、配置/fixture 哈希不变 |
| `npm run test:home` | PASS | **4/4** |
| `npm run test:home:electron` | PASS | 7 导航 / 6 快捷 / 4 首页卡 / 7 页访问 / 4 分段 / 9 卡 |
| `npm run test:home:plug` | PASS | 7→6→7，finally 恢复 |
| Python `tests.test_settings_service` | PASS | **35/35** |
| Python `tests.test_status_info_contract` | PASS | **12/12** |

不回归专项：

- 字幕四分段：`home-electron` 与拔插两态均 `subtitlePanes=4`；`SubtitlePage.tsx` + 四 Pane + `useSubtitleWorkspace.ts` 共 6 个文件 SHA256 与第二轮快照一致。
- 术语库：`src/main/data/calib-terms.json` SHA256 `62ad0cadb11112107c37647aa35c10b8f854a2e6ee2f93a2fc808791b5ca3816`，与第二轮一致；`test:calib` 111/111。
- 字幕引擎：`calibrate.ts/translate.ts/transcribe.ts` 哈希与第二轮一致。
- settings 所有权：`config-ownership.test.ts` 通过；`config:set` 仍拒绝 `ai/asr/dirs`；真实工程 `settings-dual-write=0`、`settings-secret-leak=0`。

## 7. 门禁基线与差异

- `test:blocks:self`：**12/12 PASS**（10 条规则：9 条旧规则 + 1 条新规则；12 个合规/违规自测场景）。
- 真实工程扫描：**21 violations / 4 files**，exit 1（旧红灯导致，符合预期）。
- 新规则 `manifest-service-undeclared`：真实工程 **0 命中**；违规夹具 **2 命中 / 1 文件 / exit 1**；合规夹具 **0 / exit 0**。

| 规则 | 第二轮 | 第三轮 | 差异 |
|---|---:|---:|---:|
| `sibling-page-import` | 0 | 0 | 0 |
| `renderer-node-electron` | 0 | 0 | 0 |
| `bare-ipc` | 8 | 8 | 0 |
| `missing-feature-json` | 0 | 0 | 0 |
| `invalid-feature-json` | 0 | 0 | 0 |
| `page-too-large` | 0 | 0 | 0 |
| `page-bridge-bypass` | 13 | 13 | 0 |
| `settings-dual-write` | 0 | 0 | 0 |
| `settings-secret-leak` | 0 | 0 | 0 |
| `manifest-service-undeclared`（新） | — | 0 | — |
| **合计** | **21 / 4** | **21 / 4** | **0 / 0** |

- 规则数 9→10，夹具 10→12，自测 10/10→12/12；旧 21 条逐规则零变化，没有新增红灯。
- 未扩大门禁白名单：代码中仅保留既有 `settings-dual-write` 的 `src/main/services/config.ts` 写入例外；未新增按文件、页面或规则的忽略项。
- 旧红灯所有者不变：`bare-ipc` 8（窗口控制）、`page-bridge-bypass` 13（字幕页），本轮不修、不进入 I3。

## 8. 明确未验证 / 边界

1. **真实模型连通**：未执行 `settings:test` 真实供应商请求；只测了 fake runner 与 Python 无网络 fast-fail。
2. **安装包形态**：未打安装包，未验证 `resources/python` / `app.asar.unpacked/python` 的根发现。
3. **旧引擎配置热更新**：字幕转录、AI 校准仍从 `AppConfig` 读 AI/ASR；设置页新值不会热更新旧引擎，I3 才处理。
4. **真实配置写入**：本轮未执行 settings patch、未迁移数据根；只验证只读。
5. **dialog 真实 GUI 流程**：只做处理器级取消/选中/异常单测，未用 GUI 自动化点系统文件对话框。
6. **真实视频 ffprobe**：只验了字幕与一条 Windows WAV；未验视频容器流。
7. **I3 字幕服务化与最终打包**：未进入。
8. **第三轮整体完成**：不宣布；本报告只证明本轮集成验收 1–7。

## 9. I3 前置建议

1. **密钥安全的 AI/ASR 读路径**：把 `transcribe.ts` / `calib-ai.ts` 的配置读取切到 Python 设置真源；密钥只在主进程或 Python worker 内解析，绝不进渲染层；先出最小 ADR 再改代码。
2. **字幕页服务化**：新增 `features/subtitle/api.ts`，替换 `TaskPane.tsx` 2 处与 `useSubtitleWorkspace.ts` 11 处 `window.api` / `window.filePath` 直连，目标把 `page-bridge-bypass` 从 13 降到 0。
3. **窗口通道收债**：把 `win:minimize/toggle-maximize/close/maximized` 声明进契约，或明确列为壳层例外并写入门禁，目标把 `bare-ipc` 8 清零。
4. **status 口径补全**：TS `StatusSnapshot` 目前只透传 `probe='find_spec'`，未带 `feature_probe.end_to_end/methods`；若 I3 首页要展示完整口径，增加只读字段与“非端到端”固定文案。
5. **旧配置迁移**：设计一次性迁移（TS `config.json` 的 `ai/asr/dirs` → Python），带 marker 防重复、失败可重试、迁移后旧字段只读；必须用临时数据根测试。
6. **打包验证**：实际打一次安装包，验证 Python 根发现和 `VT_PYTHON_ROOT` 缺失时的降级。
7. **真实连通性**：用本地 HTTP mock 验证 `settings:test` 的请求形状；真实供应商密钥连通留给用户手动。
8. **dialog GUI**：补一次原生对话框的 Electron 自动化（选择与取消各一）。

## 10. 交付与证据索引

| 产物 | 路径 |
|---|---|
| 本报告 | `docs/round3/round3-integration-report.md` |
| 19 通道清单 | `docs/round3/19-channel-matrix.md` |
| 新增真实链路测试 | `tools/status-info/status-service-real.test.ts` |
| 首页→真实 Python 链路 | `tools/status-info/status-info-electron-real.js` |
| `test:status-info` 脚本 | `package.json`（含 CLI 5 项 + 服务 5 项 + Electron 链路脚本） |
| R3-00 Python 证据 | `docs/round3/logs/integration-python-settings.log`（35/35） |
| R3-00 TS 证据 | `docs/round3/logs/integration-test-settings.log`（38/38） |
| status/info 真实链路 | `docs/round3/logs/integration-status-info-service.log`（10/10） |
| 首页→真实 Python Electron 链路 | `docs/round3/logs/integration-status-real-electron.log`（PASS） |
| 只读哈希审计 | `docs/round3/logs/python-config-before.txt` / `python-config-after.txt` |
| home 基线 | `docs/round3/logs/integration-home-electron.log` |
| home 拔插 | `docs/round3/logs/integration-home-plug.log` + `home-plug-2026-11-27T10-36-29-107Z.log` |
| 门禁自测 | `docs/round3/logs/integration-gate-self.log`（12/12） |
| 门禁扫描 | `docs/round3/logs/integration-gate-scan.json`（21/4） |
| 门禁负例 | `docs/round3/logs/integration-fixture-undeclared.json`（2/1，exit 1） |
| 门禁正例 | `docs/round3/logs/integration-fixture-good.json`（0/0，exit 0） |
| 主回归日志 | `docs/round3/logs/integration-typecheck.log` / `integration-build.log` / `integration-test-calib.log` / `integration-test-smoke.log` / `integration-test-ui.log` / `integration-test-ipc.log` |
