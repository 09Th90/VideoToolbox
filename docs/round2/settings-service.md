# 第二轮 · 设置服务契约（无 Qt Python → Electron）

- 时间：2026-11-27（UTC+8）
- 源项目：`D:\Agent Work\软件开发\视频工具箱`
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 性质：Python 侧服务封装 + 契约冻结 + 隔离测试；未改 Electron / React / preload，未实现目录选择对话框，未启动真实模型测试。
- 后续：TS 侧设置服务 / IPC / 设置积木 / 真实链路 / settings 拔插已由 `round2-settings-integration-report.md` 验收；本文档保留为 Python 契约单源。
- R4 修订（U-07=A）：设置服务新增 `calib` 六字段，基线由本文的 3 组/15 字段/9 卡扩展为 4 组/21 字段/10 卡；以 `docs/round4/calib-settings-migration.md` 与 `contracts/settings-service.schema.json` 为准。本文其余内容仍是 Round 2 历史记录。

## 结论

1. 统一 CLI 新增 `settings` 三个动作：`get` / `patch` / `test`，全部输出单个 JSON 信封。
2. 服务层 `src/features/_settings_service.py` 不 import PySide6、vt_app 或任何页面；`settings get` 可在无 Qt 环境独立运行（测试子进程断言 `PySide6`/`vt_app` 未进入 `sys.modules`）。
3. AI、ASR、下载目录、数据根全部转调现有实现，没有第二套配置存储，也没有复制原函数。
4. 密钥三态已区分：省略/空 `secret` = 保留；非空 `secret` = 更新；`clearSecret: true` = 显式清除。任何响应、异常、stdout 都不含明文密钥。
5. 数据根 `patch` 默认 `migrate: false`；响应顶层 `restartRequired` 与 `settings.dataRoot.apply = "restart"` 明确标记重启语义。
6. 隔离测试 22 项全部通过（`tools\python\python.exe -m unittest tests.test_settings_service -v`）；`status` 仍为 19 个功能、`info` 仍返回 142 cue。

## 调用契约

统一入口与命令：

```text
tools\python\python.exe src\agent_cli.py settings get --json
tools\python\python.exe src\agent_cli.py settings patch --stdin --json
tools\python\python.exe src\agent_cli.py settings test --target ai|asr --stdin --json
```

| 动作 | stdin | stdout | 说明 |
|---|---|---|---|
| `get` | 无 | `GetResponse` | 读取配置 + 能力状态；密钥只给 `secretConfigured` 布尔 |
| `patch` | `PatchRequest` | `PatchResponse` / `ErrorResponse` | 只处理出现的段；未出现=不修改；密钥不进 argv |
| `test` | `TestRequest` | `TestResponse` / `ErrorResponse` | 测试显式草稿；不落盘；命令成功但测试失败时 `ok:true` + `passed:false` |

退出码：`ok:true` → 0；`ok:false` → 1。`test` 的 `passed:false` 仍返回退出码 0，便于 Electron 把“测试未通过”与“服务调用失败”分开处理。

### stdin 示例

`settings patch`：

```json
{
  "ai": {"enabled": true, "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
         "textModel": "glm-4.7-flash", "visionModel": "glm-4.6v-flash",
         "secret": "", "clearSecret": false},
  "asr": {"mode": "service", "baseUrl": "https://api.siliconflow.cn/v1",
          "model": "FunAudioLLM/SenseVoiceSmall", "protocol": "auto",
          "secret": "sk-xxx"},
  "dirs": {"download": "D:\\downloads"},
  "dataRoot": {"path": "D:\\vt-data", "migrate": false}
}
```

`settings test --target ai`：

```json
{"ai": {"baseUrl": "https://open.bigmodel.cn/api/paas/v4",
        "textModel": "glm-4.7-flash", "secret": ""}}
```

`settings test --target asr`：

```json
{"asr": {"mode": "local", "localModel": "large-v3", "localModelDir": ""}}
```

### 响应骨架

`get`：

```json
{
  "ok": true,
  "command": "get",
  "service": {"name": "settings", "version": "1.0.0", "python": "..."},
  "settings": {
    "ai": {"enabled": true, "baseUrl": "...", "textModel": "...", "visionModel": "...",
           "secretConfigured": true, "configured": true},
    "asr": {"mode": "service", "baseUrl": "...", "model": "...", "prompt": "",
            "protocol": "auto", "language": "自动检测", "diarize": false, "separate": false,
            "localModel": "large-v3", "localModelDir": "",
            "secretConfigured": true, "ready": true, "configured": true},
    "dirs": {"download": "...", "downloadConfigured": false, "downloadDefault": "...",
             "downloadExists": true, "downloadWritable": true},
    "dataRoot": {"current": "...", "pending": "", "isDefault": true,
                 "source": "默认（程序目录）", "apply": "restart",
                 "restartRequired": false, "writable": true}
  },
  "capabilities": {
    "ai": {"configured": true, "enabled": true},
    "asr": {"configured": true, "ready": true},
    "downloadDir": {"exists": true, "writable": true},
    "dataRoot": {"writable": true}
  }
}
```

`patch` 额外字段：`changed`（实际写入的字段路径）、`secretActions`（`kept|updated|cleared`）、`dataRootOperation`（仅数据根段）、`restartRequired`。

`test` 额外字段：`target`、`passed`、`detail`（已脱敏）、`secret`（`provided|cleared|kept|none`）、`fields`。

完整 schema：`contracts/settings-service.schema.json`（顶层 `oneOf` 校验三种成功响应与统一错误信封；`$defs` 内同时冻结 stdin 请求）。

## 服务字段所有权表

> 原则：这四个域的唯一真源都在 Python 数据根；目标工程 `config.json` 不再持有这些字段，只保留纯 UI 状态。本轮不改 Electron 代码，表描述的是契约冻结后的归属。

### AI

| 服务字段 | Python 键 | 唯一存储 | 读/写实现 | 归属 | TS `config.json` |
|---|---|---|---|---|---|
| `ai.enabled` | `enabled` | `data\ai_config.json` | `core.shared.ai.ai_load_config` / `ai_save_config` | Python | 不得持有；只读服务快照 |
| `ai.baseUrl` | `base_url` | `data\ai_config.json` | 同上 | Python | 不得持有 |
| `ai.textModel` | `model` | `data\ai_config.json` | 同上 | Python | 不得持有 |
| `ai.visionModel` | `vision_model` | `data\ai_config.json` | 同上 | Python | 不得持有 |
| `ai.secret`（入参） | `api_key` | `data\credentials.json`（只读、原子写） | `ai_save_config` → `ai_client.save_config` → `credential_store.set` | Python | 不得持有 |
| `ai.clearSecret`（入参） | 删除 `api_key` | `data\credentials.json` | `ai_client._cred.delete` + `ai_save_config` | Python | 不得持有 |
| `ai.secretConfigured`（出参） | 派生 | 不落盘 | `bool(api_key)` | Python | 只读布尔 |

### ASR

| 服务字段 | Python 键 | 唯一存储 | 读/写实现 | 归属 | TS `config.json` |
|---|---|---|---|---|---|
| `asr.mode` | `asr_mode` | `data\ai_config.json` | `core.shared.ai.ai_save_config` + `tools.ai_client.asr_config` | Python | 不得持有 |
| `asr.baseUrl` | `asr_base_url` | 同上 | 同上 | Python | 不得持有 |
| `asr.model` | `asr_model` | 同上 | 同上 | Python | 不得持有 |
| `asr.prompt` | `asr_prompt` | 同上 | 同上 | Python | 不得持有 |
| `asr.protocol` | `asr_protocol` | 同上 | 同上；白名单同 `ai_client.ASR_PROTOCOLS` | Python | 不得持有；不得写界面中文标签 |
| `asr.language` | `asr_language` | 同上 | 同上（引擎标签，如「自动检测」） | Python | 不得持有 |
| `asr.diarize` | `asr_diarize` | 同上 | 同上 | Python | 不得持有 |
| `asr.separate` | `asr_separate` | 同上 | 同上 | Python | 不得持有 |
| `asr.localModel` | `asr_local_model` | 同上 | 同上 | Python | 不得持有 |
| `asr.localModelDir` | `asr_local_model_dir` | 同上 | 同上 | Python | 不得持有 |
| `asr.secret`（入参） | `asr_api_key` | `data\credentials.json` | `ai_save_config` → `credential_store.set` | Python | 不得持有 |
| `asr.clearSecret`（入参） | 删除 `asr_api_key` | `data\credentials.json` | `ai_client._cred.delete` + `ai_save_config` | Python | 不得持有 |
| `asr.secretConfigured` / `ready` / `configured`（出参） | 派生 | 不落盘 | `asr_config` + 密钥存在性 | Python | 只读布尔 |

### 目录与数据根

| 服务字段 | Python 键 / 载体 | 唯一存储 | 读/写实现 | 归属 | TS `config.json` |
|---|---|---|---|---|---|
| `dirs.download` | `download_dir` | `data\config.json` | `core.shared.config.get_saved_download_dir` / `set_saved_download_dir` | Python | 不得持有 |
| `dirs.downloadDefault` | 派生 | 不落盘 | `paths.DEFAULT_DOWNLOAD_DIR` | Python | 只读 |
| `dirs.downloadConfigured` / `downloadExists` / `downloadWritable` | 派生 | 不落盘 | 读 `config.json` + 文件系统 | Python | 只读 |
| `dataRoot.current` | 运行期路径常量 | `VT_DATA_ROOT` / `data_dir.txt` / `APP_DIR` 解析结果 | `core.shared.env.data_root_info` | Python | 不得持有 |
| `dataRoot.pending` | `data_dir.txt` 指针 | `<程序目录>\data_dir.txt` | `core.shared.env.set_data_root`（写指针） | Python | 只读 |
| `dataRoot.isDefault` / `source` / `writable` | 派生 | 不落盘 | `data_root_info` + 文件系统 | Python | 只读 |
| `dataRoot.apply` / `restartRequired` | 派生 | 不落盘 | 指针与当前数据根比对 | Python | 只读；必须展示重启标记 |
| `service.name` / `version` / `python` | 派生 | 不落盘 | 服务元信息 | Python | 不适用 |

派生字段只用于展示，不接受写入；`patch` 的 `unknown_field` 会拒绝任何未登记字段。

## 密钥三态

| stdin | 结果 | `secretActions` | 说明 |
|---|---|---|---|
| 不写 `secret`，或 `"secret": ""` | 保留原密钥 | `kept` | 空串不是清除 |
| `"secret": "sk-…"` | 写入新密钥 | `updated` | 只进 `credentials.json`，不进 `ai_config.json` |
| `"clearSecret": true` | 删除对应凭据 | `cleared` | 独立字段；与非空 `secret` 同时出现返回 `secret_conflict` |

清除实现只用 `ai_client` 内部同一个 `credential_store` 实例（`ai_client._cred.delete`），不新建凭据文件、不复制 `SECRET_FIELDS` 白名单。写回仍走 `ai_save_config`，保留其字段兼容、自动匹配、引擎同步语义。

## 数据根语义

`settings patch` 的 `dataRoot` 段：

```json
{"dataRoot": {"path": "D:\\vt-data", "migrate": false}}
{"dataRoot": {"reset": true}}
```

- `migrate` 默认 `false`：只写 `data_dir.txt` 指针，不搬 `data/logs`；测试断言源 `data\sentinel.txt` 未被移动。
- `migrate: true` 才调用 `set_data_root(..., migrate=True)`，仍是原有“同名不覆盖”的搬移语义。
- `reset: true` 切回程序目录默认数据根（删除指针），不能同时给 `path`。
- 响应顶层 `restartRequired` 在目标目录与当前进程数据根不同时为 `true`；`settings.dataRoot.apply` 恒为 `"restart"`。
- `settings.dataRoot.current` 是当前进程已固化的路径；`pending` 是待重启生效的指针目标。二者分开，避免把“已写入”误报成“已生效”。

## 复用矩阵（未复制实现）

| 能力 | 复用入口 | 本服务用法 |
|---|---|---|
| AI 读取 | `core.shared.ai.ai_load_config()` | `get` / `patch` 基线 / `test` 基线 |
| AI 写入 | `core.shared.ai.ai_save_config(cfg)` | 唯一写路径；含字段白名单、自动匹配、引擎同步 |
| AI 自动匹配 | `core.shared.ai.ai_match_settings(cfg)` | 草稿测试前修正，不改磁盘 |
| AI 客户端 | `tools/ai_client.py` 的 `AIClient.chat_text` | 仅草稿测试；不调用会落盘的 `ai_test_connection(cfg)` |
| ASR 规范化 | `tools/ai_client.py` 的 `asr_config` | `get` 快照、协议白名单 |
| ASR 测试 | `core.shared.ai.ai_test_asr(cfg)` | 上游本身不落盘；本地模式含干跑 |
| 下载目录 | `core.shared.config.get_saved_download_dir` / `set_saved_download_dir` | `get` / `patch` |
| 数据根 | `core.shared.env.data_root_info` / `set_data_root` | `get` / `patch` |
| 凭据清除 | `ai_client._cred.delete`（同一个 `credential_store` 实例） | 仅 `clearSecret` |

**为什么草稿测试不直接调 `ai_test_connection(cfg)`**：该函数在 `cfg is not None` 时会调用 `ai_save_config(cfg)`（源码 `src\core\shared\ai.py:198`），即“测试一份草稿”会顺手落盘并同步引擎。设置服务的 `test` 契约要求不落盘，因此只用 `ai_match_settings` + `AIClient.chat_text` 组成只读探针；配置读写仍全部复用上游。

## 契约与产物路径

| 产物 | 路径 |
|---|---|
| 无 Qt 服务层 | `D:\Agent Work\软件开发\视频工具箱\src\features\_settings_service.py` |
| CLI 参数壳 | `D:\Agent Work\软件开发\视频工具箱\src\features\_settings_cli.py` |
| 统一 CLI 注册 | `D:\Agent Work\软件开发\视频工具箱\src\agent_cli.py`（新增 `setup_settings(sub)`） |
| 隔离测试 | `D:\Agent Work\软件开发\视频工具箱\tests\test_settings_service.py` |
| JSON 契约 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\contracts\settings-service.schema.json` |
| 本文档 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round2\settings-service.md` |

`settings` 没有新增 `FeatureSpec`，因此 `status --json` 的功能总数仍为 19；命令由统一入口显式注册，避免把跨功能服务伪装成 GUI 功能。

## 测试命令与关键结果

```text
cd D:\Agent Work\软件开发\视频工具箱
tools\python\python.exe -m unittest tests.test_settings_service -v
```

结果：`Ran 22 tests ... OK`（exit 0），日志 `data\tmp\settings_test_run.log`。覆盖：

- `get` 不含明文密钥，且不含 `api_key` / `asr_api_key` 字段；
- `patch` 的 AI 与 ASR 两套密钥均覆盖保留 / 更新 / 清除三态，`ai_config.json` 无密钥、`credentials.json` 有密钥；
- 下载目录原子写 + `.bak` 备份（第二次写入后 `.bak` 保留上一份可用副本）；
- 数据根 `migrate` 默认 false 不搬移、显式 true 才搬移、`reset` 删除指针并标重启；全部路径在系统临时目录；
- AI/ASR 测试用 `FakeClient` / fake tester，不发生真实网络请求；
- CLI 端到端 `get/patch/test` 走 stdin，错误信封 `unknown_field` 可被 schema 校验；
- CLI 子进程断言 `PySide6`/`vt_app` 未进入 `sys.modules`；
- 未创建/改写 `视频工具箱-TypeScript\config.local.json`；
- `status --json` 仍 19 个功能，`info <fixture_bi.srt> --json` 仍 `kind=subtitle, n_cues=142`。

附加门禁：

```text
tools\python\python.exe scripts\dev\check_schema_parity.py
```

结果：`A 46 参数 / B 30 模式旗标 / C 11 工具 / C2 11 工具` 全部 `[OK]`，`parity：三方一致`，exit 0。

## 已知边界与风险

1. **AI 配置写入不是原子写**：上游 `tools/ai_client.py:save_config` 是直接 `write_text`；本服务按要求复用，不另写一套。下载目录走 `core.shared.config.save_config`（临时文件 + fsync + `os.replace` + `.bak`），凭据文件走 `credential_store` 的原子写 + 只读位。若要把 AI 配置也升级为原子写，应改上游一次、全链路受益，不能在服务层复制第二套。
2. **引擎派生镜像仍含密钥**：`ai_save_config` 会把全局 AI/ASR 同步到 `data\VideoCaptioner\settings.json`（既有行为）。该文件不属于本契约的返回面，服务不读取、不返回；但它是磁盘上的明文镜像，后续安全整改应在上游统一处理。
3. **ASR 协议取值不一致**：目标工程 `features/settings/groups/asr.json` 的下拉当前保存中文标签（如 `OpenAI Whisper 兼容`），而 Python 只接受 `ai_client.ASR_PROTOCOLS` 的 ASCII 值；服务契约已冻结 ASCII 枚举，接线时必须做“显示文案 → 规范值”映射，否则服务会返回 `invalid_value`。同理，`asr.language` 必须写 Python 的引擎标签（如「自动检测」「日本語」），不能把 TS 默认的 `auto` 直接落盘。
4. **数据根切换需重启**：路径常量在 import 时固化，`patch` 只写指针；`current`/`pending` 分开返回，Electron 必须展示 `restartRequired`，不能立即假定新根生效。
5. **未做目录选择对话框**：`dirs.download` / `dataRoot.path` 只接受调用方给的绝对路径；本轮不新增 Electron dialog、不创建目录。
6. **补丁不是跨段事务**：服务先整体校验所有字段，再按 AI/ASR → 下载目录 → 数据根顺序写入；若数据根写入失败，前序段已生效。数据根是最容易失败的段（权限/只读盘），调用方应按 `ErrorResponse` 的 `error.message` 提示并重新 `get` 校正界面。
7. **未启动真实模型测试**：测试全部 mock/fake；真实 AI/ASR 连通仍由用户在设置页触发，本轮不产生网络请求。

## 验收对照

| # | 验收项 | 证据 |
|---|---|---|
| 1 | `settings get` 无 Qt、输出无明文密钥 | CLI 子进程测试 + `sys.modules` 断言；`GetResponse` schema 校验 |
| 2 | `patch` 区分保留/更新/清除，且不写 TS `config.json` | 三态单测 + `config.local.json` 前后比对 |
| 3 | AI/ASR 测试 mock/fake，无真实网络 | `FakeClient` / fake tester 单测；CLI 缺密钥快速失败 |
| 4 | 数据根测试仅临时目录，`migrate` 默认 false | `DataRootTest` 三个用例，指针/APP_DIR/DATA_ROOT 全部改写到临时目录 |
| 5 | `status`、`info` 不回归 | `RegressionTest`：19 功能、142 cue，exit 0 |
