# U-07 / AI 校准设置迁移契约

- 状态：**Frozen**（owner 选择 U-07=A：旋钮迁 Python 设置，不增加 per-run 覆盖）
- 对应契约：`contracts/settings-service.schema.json`、`contracts/subtitle-service.schema.json`
- 对应 ADR：`docs/round4/subtitle-migration-adr.md` D14 / U-07
- 机器证据：`docs/round4/probes/calib-migration-validation.json`

## 1. 设置基线（owner 口径）

| 指标 | 迁移前（Round 2 基线） | U-07 后 |
|---|---:|---:|
| 声明式设置组 | 3（ai / asr / dirs） | **4**（加 calib） |
| 设置字段 | 15 | **21** |
| 设置页卡片 | 9 | **10** |

增量 = **+1 组 / +6 字段 / +1 卡**，即 U-07 的预期增量。`dataRoot` 是独立顶层，不重复计入四组。旧 `CalibSection` 保留为“历史快照”只读卡，不能再 `config.save({calib})`；按 owner 口径计 **10 卡**，与“旧值仅为历史快照”一致。

## 2. 所有权

| 层 | 字段 | 唯一真源 | 写入 |
|---|---|---|---|
| Python `data/ai_config.json` | `calib_chunk_cues` / `calib_max_chars` / `calib_style` / `calib_thinking` / `calib_web_enabled` / `calib_reasoning_effort` | Python | `settings:patch` 的 `calib` 段（stdin） |
| 设置服务 | `calib.chunkCues` / `calib.maxChars` / `calib.style` / `calib.thinking` / `calib.webEnabled` / `calib.reasoningEffort` | 映射到上表 | `settings:patch` |
| TS `config.json` | `calib.blockSize` / `blockChars` / `style` / `thinking` / `webEnabled` / `effort` | 历史快照 | `config:get` 只读；`config:set` 拒绝整个 `calib` 分区 |
| 字幕服务请求 | `CalibrateAiParams` | **不新增** `blockSize` 等旋钮 | 服务读 Python 设置；`style` 默认不传 |

`config:get` 的 `AppConfig` 形状不变（仍含 `calib` 对象），但值不参与新服务；`config:set` 必须把 `calib` 加入 `SETTINGS_OWNED_CONFIG_SECTIONS`，非 `settings:patch` 写入返回 `settings-owned-section`。

## 3. 六字段值域

| 服务字段 | Python 键 | 类型/值域 | 默认 | 旧 TS 来源 |
|---|---|---|---|---|
| `chunkCues` | `calib_chunk_cues` | int 20–1000，步长 10 | 400 | `blockSize` |
| `maxChars` | `calib_max_chars` | int 1000–200000，步长 500 | 60000 | `blockChars` |
| `style` | `calib_style` | `""` / `auto` / `term` / `term-locked` / `rewrite`；canonical 为 `""` / `term-locked` / `rewrite` | `""` | `style` |
| `thinking` | `calib_thinking` | boolean | true | `thinking` |
| `webEnabled` | `calib_web_enabled` | boolean | true | `webEnabled` |
| `reasoningEffort` | `calib_reasoning_effort` | `low` / `medium` / `high` / `xhigh` / `max` | `high` | `effort` |

`auto` / `term` 是 Python 兼容旧值的别名（等价于自动）；新 UI 只写 canonical 三值。旧 TS `term` 语义是“锁定术语级”，迁移必须映射为 `term-locked`，不能把旧 `term` 原样写进 Python 自动档。

旧 `effort` 中文/键值映射：`低→low`、`中→medium`、`高→high`、`极高→xhigh`、`极致→max`；已是英文键的原样保留。未知值整批拒绝，不猜。

旧 TS 默认是 `style='term'`、`webEnabled=false`、`effort='高'`，迁移会分别落为 `term-locked`、`false`、`high`。Python 默认 `calib_style=""`、`calib_web_enabled=true` 只在旧 `config.json` 完全缺失时生效；只要旧快照存在，不得用 Python 默认覆盖它。

## 4. 一次性迁移算法

### 4.1 顺序前提

迁移必须在**第一次 `settings:get` / 任何 `ai_load_config()` 之前**执行。Python `ai_load_config` 会把缺失键补成 `DEFAULT_CONFIG`，之后无法再区分“用户已配置”和“默认补齐”。迁移器只读原始 `ai_config.json` 的键存在性。

### 4.2 输入

- 源：TS `config.json` 的 `calib` 对象，只允许 `blockSize/blockChars/style/thinking/webEnabled/effort` 六键。
- 目标：Python `<dataRoot>/data/ai_config.json` 的原始 JSON（UTF-8 BOM）；文件不存在视为“六键全缺失”。
- 目标已存在判定：键存在且值非 `null`；`""`、`false`、`0` 都算“已配置”，绝不覆盖。

### 4.3 步骤

1. 读源 `calib`；若 `config.json` 或 `calib` 不存在，记录 `sourcePresent=false`，无候选，直接进入 marker。
2. 读目标原始 JSON；只取六个候选键，不读/不写任何 `api_key`、`asr_api_key`、`deeplKey`。
3. 对每个候选键：
   - 目标已有非 null 值 → `skippedExisting`；
   - 源缺该键或值为 null → `skippedMissingSource`；
   - 否则做类型/范围校验并映射 → `writes`。
4. 源出现六键之外的字段（尤其任何密钥）→ `invalid-source`；**不写入、不落 marker**，可重试。
5. 用一次 `settings:patch` 的 `calib` 段写 `writes`；失败 → `target-write-failed`、不落 marker，可重试。
6. 写 marker；失败 → `marker-write-failed`、可重试。重试时目标已存在的键一律 skip，因此不会覆盖；marker 重写成功后完成。
7. 不修改、不删除 TS `config.json`；旧 `config.calib` 原样保留，仅作为历史快照。

### 4.4 marker

路径：`<settings.dataRoot.current>/data/calib-settings-migration.json`。使用临时文件 + `os.replace` 原子写；内容不含任何密钥、不含绝对源路径。

> I3 实现口径（2026-11-28）：R4-02 落地的 schema 为数值 `version: 1` + `status: "completed"`，测试按实现固化；下方示例已从 R4-00a 草案的字符串 `"1.0.0"` / `completed: true` 更新为实际值。

```json
{
  "version": 1,
  "status": "completed",
  "completedAt": "2026-11-27T20:00:00.000Z",
  "source": "ts-config",
  "written": ["calib_chunk_cues", "calib_max_chars", "calib_style", "calib_thinking", "calib_web_enabled", "calib_reasoning_effort"],
  "skippedExisting": []
}
```

`status="completed"` 只在目标写入成功后落；marker 失败时目标可能已写，重试按“已有键 skip”收敛。读取时 `status === "completed" && version === 1` 才视为 `already-completed`，否则报 `marker-invalid` 并停止，不猜。

## 5. 负例矩阵（已离线验证）

`docs/round4/probes/calib-migration-cases.json` 的纯 planner 用例，`calib_migration_planner.py` 不读写真实配置；结果为 `calib-migration-validation.json`（15 cases / 0 failures）。

| 负例 | 断言 |
|---|---|
| `python-configured-all-not-overwritten` | 目标六键已有值（777/123456/rewrite/false/false/low）→ `writes={}`，全部进 `skippedExisting` |
| `python-empty-style-is-configured` | 目标 `calib_style=""` → 不覆盖，计入 `skippedExisting` |
| `target-write-failure-no-marker` | 写目标失败 → `writes={}`、`marker=false`、`retryable=true` |
| `marker-write-failure-no-marker` | 目标写成功但 marker 失败 → `marker=false`、`retryable=true` |
| `marker-write-retry-idempotent` | 重试时目标六键已存在 → `writes={}`、`marker=true` |
| `secret-source-rejected` | 源多出 `deeplKey` → `invalid-source`，`writes={}`，`secretsUntouched=true` |
| `target-secret-ignored` | 目标有 `deeplKey` → planner 不读不写，仍只写六个 calib 键 |
| `old-config-retained-not-cleared` | `sourceMutated=false`，旧快照不清空 |
| `missing-source-does-not-inject-defaults` | 源只给 `blockSize` → 只写 `calib_chunk_cues`，其余进 `skippedMissingSource` |
| `invalid-effort-no-write` / `invalid-block-size-no-write` / `invalid-max-chars-no-write` | 源非法 → 整批拒绝，`marker=false`，可重试 |

## 6. 不迁移项

- 不迁移任何密钥：`api.key`、`asr.key`、`translate.deeplKey` 均不在源、目标、patch、marker 中。
- 不迁移 `calib_max_tokens`、`calib_context_tokens`、`calib_concurrency`、`calib_think_rounds`、`calib_cluster_*`、`calib_media_enabled` 等 U-07 六字段之外的旋钮；这些由 Python 设置/默认自行管理。
- 不自动清空旧 `config.calib`；旧值只读展示，不能写回。

## 7. I3 落地复核（2026-11-28）

| 项 | 结果 | 证据 |
|---|---|---|
| Python 持有六字段 | **PASS** | `settings:patch` 只写 `calib` 段；`settings:get` 回填；`test:settings` 46/46 |
| 不覆盖 Python 已配置值 | **PASS** | `settings-contract` 24–29：已有值（含 `""` / `false` / `0`）全部 `skippedExisting` |
| 失败可重试 | **PASS** | `target-write-failed` / `marker-write-failed` 均不落 marker；重试幂等 |
| 非法源整批拒绝 | **PASS** | 多出 `deeplKey` → `invalid-source`，`writes={}`，`secretsUntouched=true` |
| 真实数据迁移 | **未执行**（按 I3 边界） | 生产 `config.json` / `ai_config.json` 未改动 |
| 旧 `config.calib` 运行期读取 | **已归零** | 生产 src 仅 `config.ts` / 迁移器保留形状兼容；`calib:run` 不读 `AppConfig.calib` |
| 单源写回 | **PASS** | `settings-contract` 17：AI/ASR/dirs 同一次 patch 只启动一次 runner |

> 本文件的 marker schema 已按实现更新；`docs/round4/i3-integration-report.md` §6 与 `docs/round4/config-ownership-i3.md` 为准。
