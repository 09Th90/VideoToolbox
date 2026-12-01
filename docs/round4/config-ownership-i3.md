# I3 配置所有权表与迁移状态

- 日期：2026-11-28
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- Python 生产根：`D:\Agent Work\软件开发\视频工具箱`
- 结论：**AI / ASR / dirs / calib 四类设置均以 Python `ai_config.json` 为唯一真源；TS `config.json` 只保留旧形状兼容与一次性迁移源。**
- 本文覆盖 R4-00a 冻结的 U-07=A，并记录 I3 实际实现口径；与旧文档冲突处以此文和代码为准。

## 1. 所有权总表

| 数据 | 权威存储 | 权威方 | 读取路径 | 唯一写回路径 | 旧 `config.json` 角色 | 证据 |
|---|---|---|---|---|---|---|
| AI：enabled / baseUrl / textModel / visionModel / key | `<dataRoot>/data/ai_config.json` | Python | `settings:get`（密钥只回 configured + 掩码） | `settings:patch` → Python stdin | `config.ai` 只读兼容；`config:set` 拒写 | `test:settings` 46/46 |
| ASR：mode / baseUrl / model / protocol / prompt / language / localModel / localModelDir / key | 同上 | Python | `settings:get`；`transcribe:run` 运行期由 Python 读设置 | `settings:patch`；**运行期只允许 `language` 覆盖** | `config.asr` 只读兼容；`config:set` 拒写 | `test:settings` 46/46；`test:subtitle:python` 4/8 |
| 目录：download / library / subtitle / output / dataRoot | 同上 | Python | `settings:get` | `settings:patch`（`dirs` / `dataRoot`） | `config.dirs` 只读兼容；`config:set` 拒写 | `test:settings` 46/46 |
| calib 六字段：chunkCues / maxChars / style / thinking / webEnabled / reasoningEffort | 同上（`calib_chunk_cues` 等） | Python | `settings:get` 回填；`calib:run --ai` 由 Python 直接读 | `settings:patch` 的 `calib` 段 | `config.calib` **只做一次性迁移源**；`config:set` 拒写 | `settings-contract` 24–31；`test:calib` 16/16 |
| 翻译偏好：service / source / target / deeplx endpoint / pro / enabled | TS `config.json`（未迁设置） | TS（UI 偏好） | `config:get`（不含密钥） | 字幕页 `config.save(buildTranslatePreferencePatch)`；**显式剔除 deeplKey** | 仍为真源，但不属于设置四组 | `tools/subtitle/contract`、settings-secret 静态断言 |
| 翻译运行密钥 `translate.deeplKey` | 旧 `config.json` 可保留；本次草稿只随请求 | 运行期一次性 | `translate:run` 选项；主进程合并旧 config 值 | **不可经 `config:set` 写入**（非空 → `secret-not-writable`，空串/缺省保留）；本次草稿只进 stdin | 明文永不回渲染层 | `test:settings` 46/46；`test:subtitle:python` 3/8 |
| 密钥 `ai.key` / `asr.key` | Python | Python | 仅主进程/Python；`settings:get` 只回掩码 | `settings:patch` 的 `secret`（stdin） | `config:get` 固定空串 | `test:settings` 46/46 |

`config:get` 形状不变（仍含 `ai` / `asr` / `dirs` / `calib` / `translate`），但：

- 三个密钥字段 `ai.key` / `asr.key` / `translate.deeplKey` 一律返回空串；
- 非密钥字段是旧 `config.json` 快照，**不是设置页/字幕页的运行真源**；新页面只读 `settings:get`。

## 2. calib 一次性迁移（实际实现）

| 项 | 实现 |
|---|---|
| 触发 | 主进程启动时 `runCalibSettingsMigration()`；marker 已存在则不再读目标 |
| marker | `<dataRoot>/data/calib-settings-migration.json`，`version: 1`、`status: "completed"`、`source: "ts-config"`、`written[]`、`skippedExisting[]`、`completedAt` |
| 覆盖规则 | 目标键存在且非 `null` 一律 `skippedExisting`；`""` / `false` / `0` 也算已配置，不覆盖 |
| 源范围 | 只允许 `blockSize/blockChars/style/thinking/webEnabled/effort` 六键；出现其它键（含任何密钥）→ `invalid-source` 整批拒绝 |
| 失败语义 | 写目标失败 → `target-write-failed`；marker 失败 → `marker-write-failed`；两者都不落 marker，可重试 |
| 幂等 | 重试时已写键 skip；marker 重写成功后 `already-completed` |
| 密钥 | 不迁移任何密钥；不读不写 `api_key` / `asr_api_key` / `deeplKey` |
| 旧值清理 | 不自动清空旧 `config.calib`，仅历史快照 |

> 冲突裁决：`calib-settings-migration.md` §4.4 的 marker 示例（字符串 `version: "1.0.0"` / `completed: true`）是 R4-00a 契约草案；R4-02 已实现为数值 `version: 1` / `status: "completed"`，测试按实现固化。I3 采用**已实现 schema**并回写文档，不为了示例改代码。

## 3. 必须单列的行为变化（不得宣称“旧行为完全不变”）

1. **config 密钥值变化**：旧 `config:get` 返回 `ai.key` / `asr.key` / `translate.deeplKey` 明文；现在三者固定空串。旧 `config:set` 可保存 DeepL Key；现在非空值抛 `secret-not-writable`，空串/缺省才表示保留。DeepL Key 的 UI 路径变为「仅本次运行」草稿（只进 stdin，不落盘）。
2. **ASR per-run 覆盖退役**：旧 `transcribe:run` 可覆盖 `mode / baseUrl / key / model / prompt / protocol / smartSplit / wordTimestamps / localModel / localModelDir`；现在只接受 `language`，其余发 `override-ignored` 日志后忽略。字幕页已移除这些“看似有效实际忽略”的控件，统一指向设置页。
3. **calib AI 旋钮所有权变化**：旧 `config.calib` 的 blockSize 等六项运行期不再读取；Python 设置六字段为唯一真源。旧值只在首次启动且 Python 缺键时补一次，绝不覆盖已有值。
4. **机械校准 changes 口径**：权威值为 `rows.length = 108`；旧 TS 引擎/旧 CLI 的 111 不再作为生产期望。
5. **翻译失败语义**：旧 TS 会把失败条写 `ERROR`；新 Python 双语文件保留原文、`translated=null`，预览以错误计数提示，不写 `ERROR`。
6. **字幕响应上限**：字幕服务独立 32 MiB stdout 上限；旧服务仍为 128 KiB 默认，不混用。

以上 1、2 为 owner 要求单列项；3–6 为 R4 已冻结差异，I3 一并列明。

## 4. 未执行项

- 未执行真实设置写入：所有迁移/补丁测试使用临时 `VT_DATA_ROOT` / fake runner。
- 未执行真实数据迁移：生产 `config.json` 与 `ai_config.json` 未被本任务改动。
- 真实供应商（AI / ASR / DeepL / Bing / Google）未请求；本地 mock 结果不代表供应商通过。
