# 第二轮设置集成报告（设置服务 / IPC / 积木 / 拔插）

- 工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 时间：2026-11-27 17:20–17:40（UTC+8）
- 范围：第二轮设置集成。不改 Python 其他引擎，不进入 I2 首页/status/info，不进入 I3 字幕服务化。
- Python 源码改动：**无**（只调用既有 `settings get/patch/test` 与 `--data-root` 能力）。
- 结论：**本轮验收 1–7 的自动化项全部通过**；真实模型连通、打包安装形态、I3 引擎读取迁移未验证，已单列，不冒充完成。

## 1. 完成项

| # | 完成项 | 落点 | 证据 |
|---|---|---|---|
| 1 | 启动时自动发现 Python 工程根，不再要求每次手动设 `VT_PYTHON_ROOT` | `src/main/services/python-runtime.ts`、`src/main/index.ts` | `python-runtime.test.ts` 6 项；`electron_settings_real_smoke.js` 无 `VT_PYTHON_ROOT` 仍成功 |
| 2 | 设置页 AI / ASR / dirs 的读取与写入全部经 Python 设置服务 | `src/main/services/settings.ts`、`src/main/ipc/features/settings.ts`、`src/renderer/src/features/settings/` | 真实 Python 集成测试 + 真实 Electron 冒烟，均命中临时数据根 |
| 3 | `config:set` 拒绝 `ai / asr / dirs`，杜绝第二条写回路径 | `src/main/services/config.ts` 的 `ConfigSectionOwnershipError` / `assertSettingsOwnedSections` | `config-ownership.test.ts` 2 项；`settings-dual-write` 门禁 0 |
| 4 | 设置页增加「清除已保存密钥」显式入口 | `runtime/config.ts`、`api.ts`、`page.tsx`、`SchemaGroupCard.tsx`、`SchemaField.tsx` | `settings-contract.test.ts` 新增 clearSecret 打包断言；`test:settings` 34 项 |
| 5 | 设置页密钥只写不读：Python 回传明文时统一丢弃，只给 configured + 固定掩码 | `services/settings.ts` 的 `normalizeSnapshot` / `redactSettings` | `settings-secret.test.ts`、真实 Python 测试均断言返回值不含明文 |
| 6 | settings 整目录拔插自动化验收（临时副本，finally 恢复） | `tools/settings/settings-plug-test.mjs`、`plug-check.js`、`package.json` 的 `test:settings:plug` | 基线/移出/恢复三阶段全 PASS，详见第 4 节 |
| 7 | 真实 Python 写入测试与 Electron 真实链路测试全部使用临时数据根 | `tools/settings/settings-python.test.ts`、`tools/electron_settings_real_smoke.js` | 真实配置 4 个文件 SHA256 前后一致 |
| 8 | 门禁基线刷新并记录与第一轮逐规则差异 | `docs/round2/round2-gate-baseline.md`、`docs/round2/logs/final-gate-scan.*` | 21/4，设置规则 0，差异 -3/-2，详见第 6 节 |

### 1.1 启动自动发现顺序

`configurePythonRuntimeFromApp(app.getAppPath())` 在 `app.whenReady()` 内、注册 IPC 前调用，候选顺序：

1. `VT_PYTHON_ROOT`（显式，原样使用，不猜测）；
2. `<app>/python`；
3. `<app>/../python`（打包 resources/python）；
4. `<app>/../app.asar.unpacked/python`；
5. `<app>/resources/python`；
6. `<app>/../视频工具箱`（本机开发布局）；
7. `<app>/../../视频工具箱`（从子目录启动的兜底）。

找不到时保持未配置，设置页如实显示 `python-not-configured`，不会退回 mock。

## 2. 配置所有权

| 配置组 | 读取 | 写入 | 实际落盘 |
|---|---|---|---|
| `ai`（全局 AI） | Python `settings get` | Python `settings patch` | `<python-data-root>/data/ai_config.json`；密钥在 `credentials.json` |
| `asr`（语音识别） | Python `settings get` | Python `settings patch` | 同上（ASR 引擎镜像同步由 Python 服务负责） |
| `dirs.download` | Python `settings get` | Python `settings patch` | `<python-data-root>/data/config.json` |
| `dirs.dataRoot` | Python `settings get` | Python `settings patch`，`migrate` 默认 false | `<python-root>/data_dir.txt` 指针；勾选迁移才移动文件 |
| `translate` / `calib` | `AppConfig` | `config.save` | `%APPDATA%/视频工具箱/config.json`（Electron 外测试回退 `config.local.json`） |
| 主题 / 主题色 / 缩放 | `FeatureShellContext` | `shell` 回调 | 壳层状态，不写配置 |
| 同步 / 界面美化 / 关于 | 静态或无键 | 不写 | — |

关键约束：

- `config:set` 对 `ai` / `asr` / `dirs` 抛出 `ConfigSectionOwnershipError`，错误信息明确指向 `settings:patch`；空分区视为无操作。
- `config:get` 仍返回旧的 `ai/asr/dirs` 字段，这是给字幕转录、AI 校准等旧引擎的**兼容读取路径**，不是写回路径；本轮不把它伪装成已迁移。
- 设置页保存 AI / ASR 时只调用 `settings:patch`；路由冒烟断言 `config.save` 0 次。未迁分组只调用 `config.save`；路由冒烟断言 `settingsPatch` 0 次。

## 3. 验证命令与关键结果

| 命令 | 结果 | 关键数字 / 说明 | 日志 |
|---|---|---|---|
| `npm run typecheck` | PASS | node + web 均 0 错误 | `logs/final-typecheck.log` |
| `npm run build` | PASS | 渲染层 99 modules；设置页 chunk 88.35 KB | `logs/final-build.log` |
| `npm run test:calib` | PASS | 4 组格式夹具 + 10 个片源模式全部逐字节 PASS；pgr 无夹具未纳入 | `logs/final-test-calib.log` |
| `npm run test:smoke` | PASS | `modeCount=12`、`changes=111`、`byteEqual=true`、ffmpeg OK | `logs/final-test-smoke.log` |
| `npm run test:ui` | PASS | AI 开关提示、片源模式、DeepL 密钥显隐、主题浅色全部通过，无 console.error | `logs/final-test-ui.log` |
| `npm run test:settings` | PASS | **34 项**：分片/路由/密钥/fake runner/Python 根/config 所有权 | `logs/final-test-settings.log` |
| `npm run test:ipc` | PASS | **10 项**：旧 12 通道逐项 + 新增 4 通道 + preload 白名单 + settings 独立注销 | `logs/final-test-ipc.log` |
| `node --import tsx --test src/main/ipc/ipc-registry.test.ts` | PASS | **37 项**：注册表/总线/处理器/超时/脱敏 | 本次运行输出 |
| `npm run test:blocks:self` | PASS | 10/10 夹具，含 settings 双写/密钥泄漏负向夹具 | `logs/final-test-blocks-self.log` |
| `npm run test:settings:python` | PASS | 真实 Python + 临时数据根：AI/ASR/dirs 写入、回读、清除；真实配置哈希不变；无 network | `logs/final-test-settings-python.log` |
| `npm run test:settings:electron` | PASS | fake CLI：cards=9、password=2、patch/test/get 桥接；真实 userData 未触碰 | `logs/final-test-settings-electron.log` |
| `npm run test:settings:real` | PASS | 无 `VT_PYTHON_ROOT`：自动发现真实 Python；真实 get/patch/clear 命中临时数据根；真实配置哈希不变 | `logs/final-test-settings-real.log` |
| `npm run test:settings:plug` | PASS | 6→5→6 导航，9 卡，finally 恢复；详见第 4 节 | `logs/final-test-settings-plug.log` |
| Python `unittest tests.test_settings_service` | PASS | **22 项**：含 dataRoot 迁移、密钥保留/更新/清除、无网络 fast-fail | `logs/final-python-settings-unittest.log` |
| `schema-smoke.mts` / `settings-routing-smoke.mts` | PASS | 3 组 15 字段；AI/ASR/dirs 走 settings，未迁组走 config；密钥留空省略 | 本次运行输出 |

真实 Python 测试的“未触碰”证据：`settings-python.test.ts` 对 Python 工程 `data/ai_config.json`、`data/credentials.json`、`data/config.json`、`data_dir.txt` 计算 SHA256，测试前后逐项相等；`electron_settings_real_smoke.js` 对同一组文件再算一次，仍相等。

## 4. settings 整目录拔插结果

工具：`tools/settings/settings-plug-test.mjs`。真实工程不动；复制到 `%TEMP%\vt-settings-plug-*\app`，`node_modules` 用 junction，排除 `out/docs/data`。

| 阶段 | 构建 | Electron 检查 | 结果 |
|---|---|---|---|
| 基线（有 settings） | PASS | 6 导航：视频处理 / 视频库 / 字幕处理 / 字幕编辑 / 流水线 / 设置；逐页 active；字幕 4 分段；设置 9 卡 / 2 密码框 / 无服务错误 | PASS |
| 移出 `src/renderer/src/features/settings/` | PASS | 5 导航，设置导航与 `#page-settings` 消失；其余 5 页仍逐项 active 且有内容；字幕 4 分段 | PASS |
| `finally` 恢复 | PASS | 6 导航；设置 9 卡 / 2 密码框 / 无服务错误 | PASS |

失败保护：`finally` 检测 `settings-hold` 是否还在；若在则移回。若恢复后未完成正常构建，会再执行一次 `final-restore` build + Electron 检查。本次有意先跑出一次失败（检查器等待时间过短），确认 `finally` 确实重建了正常版本，随后修正检查器等待逻辑并三阶段全过。

## 5. 无回归证据

| 对象 | 证据 |
|---|---|
| 字幕四分段 | `test:ui` 全部交互 PASS；`plug-check` 三阶段均 `subtitlePanes=4`；`useSubtitleWorkspace.ts` / 四个 Pane / `SubtitlePage.tsx` SHA256 与集成前完全一致 |
| 术语库 | `src/main/data/calib-terms.json` SHA256 与集成前一致；`test:calib` 术语行 111/111 PASS |
| 旧 12 IPC 通道 | `test:ipc` 逐项断言旧 12 通道；`ipc-registry.test.ts` 37 项通过；新增 4 通道独立断言并验证 settings 可单独注销/原位重挂 |
| 字幕引擎 | `calibrate.ts` / `translate.ts` / `transcribe.ts` / `calib-data.ts` / `calib-ai.ts` SHA256 与集成前一致；`test:calib`、`test:smoke` PASS |
| 共享契约 | `src/shared/ipc-contract.ts`、`src/main/ipc.ts`、`src/preload/index.ts` SHA256 与集成前一致 |

集成前后哈希对比文件：`docs/round2/logs/hashes-settings-before.txt`、`hashes-settings-after.txt`；唯一变化是 `src/main/index.ts`（新增启动自动发现调用）。

## 6. 门禁基线与第一轮差异

- 命令：`node tools/gates/check-blocks.mjs --root . --json`
- 结果：**21 violations / 4 files**，退出码 1（有既有红灯）。
- 原始输出：`docs/round2/logs/final-gate-scan.json` / `.txt`。
- 第一轮快照：`docs/round1/gate-baseline.json` → **24 / 6**。

| 规则 | 第一轮 | 本轮 | 差异 | 说明 |
|---|---:|---:|---:|---|
| `sibling-page-import` | 1 | 0 | -1 | 旧设置页兼容 import 已删除 |
| `renderer-node-electron` | 0 | 0 | 0 | — |
| `bare-ipc` | 8 | 8 | 0 | 窗口控制 4 通道 × main/preload；既有债 |
| `missing-feature-json` | 0 | 0 | 0 | — |
| `invalid-feature-json` | 0 | 0 | 0 | — |
| `page-too-large` | 1 | 0 | -1 | 旧 `SettingsPage.tsx` 640 行已删除 |
| `page-bridge-bypass` | 14 | 13 | -1 | library 兼容层删除；字幕页 13 条仍在 |
| `settings-dual-write` | 第二轮新增 | 0 | — | 生产源码无第二写回路径 |
| `settings-secret-leak` | 第二轮新增 | 0 | — | 生产源码无明显密钥外泄 |
| **合计** | **24 / 6** | **21 / 4** | **-3 / -2** | 全部是前序拆分/清理结果，本轮未扩大白名单 |

遗留红灯按所有者：

| 规则 | 数量 | 所有者 | 处置建议 |
|---|---:|---|---|
| `bare-ipc` | 8 | 壳层窗口控制（`src/main/index.ts` 4 + `src/preload/index.ts` 4） | 下一轮把 `win:minimize/toggle-maximize/close/maximized` 声明进 `src/shared/ipc-contract.ts`，或明确列为壳层例外 |
| `page-bridge-bypass` | 13 | I3 字幕服务化（`TaskPane.tsx` 2 + `useSubtitleWorkspace.ts` 11） | 等字幕页迁 `features/subtitle/api.ts`，不在本轮改 |
| `settings-dual-write` | 0 | 设置积木/设置服务 | 本轮已清零 |
| `settings-secret-leak` | 0 | 设置积木/设置服务 | 本轮已清零 |

## 7. 遗留项与未完成项（不冒充通过）

| # | 遗留项 | 状态 | 所有者 | 说明 |
|---|---|---|---|---|
| 1 | 字幕转录 / AI 校准等运行期引擎仍从 `AppConfig` 读 AI/ASR | **未迁移**（本轮明确边界） | I3 字幕服务化 | 设置页保存的新值不会热更新旧引擎；I3 需解决密钥不落渲染层的前提下把读路径切到 Python |
| 2 | 旧 TS `config.json` 里的 AI/ASR/dirs 旧值未自动导入 Python | **未做** | 设置服务下一轮 | 当前只保证新写入单源；老用户首次打开设置页可能看到 Python 默认值，而旧引擎仍用 TS 旧值 |
| 3 | `settings:test` 真实模型请求 | **未执行**（约束要求 fake/临时环境） | 设置页 / 用户 | 已测 fake runner 与 Python 无网络 fast-fail；真实连通性需用户点页面按钮人工验证 |
| 4 | 打包安装形态的 Python 根发现 | **未实测** | 打包 / 发布 | 开发布局与 packaged 候选有单测；未实际打安装包验证 `resources/python` 或 `app.asar.unpacked/python` |
| 5 | 目录选择原生对话框的 GUI 流程 | **仅处理器单测** | 设置页 | `pickDirectory` 取消/选中路径已单测；未用 GUI 自动化点系统对话框 |
| 6 | `bare-ipc` 8 条 | **未修** | 壳层窗口控制 | 既有债；本轮未扩白名单 |
| 7 | `page-bridge-bypass` 13 条 | **未修** | I3 字幕服务化 | 既有债；本轮未动字幕页 |

## 8. 下一轮建议

1. **I3 字幕服务化**：把 `transcribe.ts` / `calib-ai.ts` 的 AI/ASR 读取切到 Python 设置服务；密钥传输不能走 renderer，建议在 main 侧做受限凭据解析或把模型请求下沉到 Python worker，先出最小 ADR 再动手。
2. **旧值迁移**：设计一次性迁移（`config.json` ai/asr/dirs → Python，带 marker 防重复、失败可重试、迁移后旧字段保留只读），并用临时数据根测试。
3. **清门禁债**：窗口控制 4 通道进 `ipc-contract.ts`；字幕页按 I3 拆 api 层，目标把 `page-bridge-bypass` 从 13 降到 0。
4. **打包验证**：真正打一次安装包，验证 resources/python 布局和 `VT_PYTHON_ROOT` 缺失时的自动发现。
5. **设置 GUI 流程**：补目录选择原生对话框与保存后 UI 状态刷新的 Electron 自动化。
6. **真实连通性**：用假端点（本地 HTTP mock）验证 `settings:test` 的 AI/ASR 请求形状，不调用真实供应商；真实密钥连通留给用户手动。

## 9. 复现命令

```powershell
cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"

npm run typecheck
npm run build
npm run test:calib
npm run test:smoke
npm run test:ui
npm run test:settings
npm run test:ipc
npm run test:blocks:self
npm run test:settings:python
npm run test:settings:electron
npm run test:settings:real
npm run test:settings:plug

cd "D:\Agent Work\软件开发\视频工具箱"
.\tools\python\python.exe -m unittest tests.test_settings_service -v

cd "D:\Agent Work\软件开发\视频工具箱-TypeScript"
node tools/gates/check-blocks.mjs --root . --json
```
