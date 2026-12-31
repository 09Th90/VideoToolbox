# 学习库 confirmed → 校准库（engine 内置数据表）迁移记录（2026-12-31）

把 `subtitle_learned_kb.json` 里全部 `confirmed`（376 条）固化进 `engine/src/calib_core/data/*.py` 的静态校准数据表，
重建 `engine/subtitle_calib_merged.py`，并把 `subtitle_learned_kb.json` 精简到最简形态。

## 1. 迁移结果一览

| 类别 | 条数 | 说明 |
|---|---:|---|
| `add` | 351 | 写入静态表：`BILINGUAL_TERMS` +348、`KO_TERMS` +3（按 `_learn_extended` 应用形态） |
| `covered_same` | 17 | 静态表已有同键同值（不再重复写，从学习库删除） |
| `conflict_existing` | 4 | 静态表同键不同值（不覆盖，留在学习库） |
| `conflict_gate` | 4 | 术语前后缀闸门 hard 冲突（不可无损落表，不写，留在学习库） |
| `conflict_batch` / `anomaly` | 0 | — |

- 源文件：`subtitle_learned_kb.json`（candidates 1533 = confirmed 376 + candidate 1157 + rejected 0）
- 351 条 `add` 的 training 分布：`quarantined_shape` 134、`quarantined_no_canonical` 70、`quarantined_ambiguous` 61、
  `none` 50、`already_covered` 33、`conflict` 3（其中 50 条迁移前即在运行期生效；另外 301 条为迁入静态表后新解锁）
- 65 个模式校验：迁移前生效集合 **全部** 仍在迁移后（missing=0）；迁移后无「额外靠学习库注入生效」的规则（still_active=0）
- 模式级新增生效术语对：5883（同表共享模式的重复计数；去重后 = 351 条新表项）

## 2. 冲突未写入的 8 条（仍留在学习库）

### 2.1 同键不同值（conflict_existing，4 条）

| 学习库键 | 错形 → 目标 | 静态表现值 | 备注 |
|---|---|---|---|
| `bi\|枯萎之波` | 枯萎之波 → 鸣潮之波 | 鸣潮 | 运行期本就跳过 |
| `bi\|Arkn ights` | Arkn ights → 明日方舟 | 《明日方舟》 | 运行期本就跳过 |
| `bi\|女孩前线` | 女孩前线 → 《少女前线》 | 少女前线 | 运行期本就跳过（值不同） |
| `bi\|林布斯` | 林布斯 → 《边狱公司》 | 边狱公司 | 运行期本就跳过（值不同） |

### 2.2 术语闸门 hard 冲突（conflict_gate，4 条）

| 学习库键 | 错形 → 目标 | 闸门原因 | training |
|---|---|---|---|
| `bi\|Mecha` | Mecha → 机甲 | 切碎长键 `Mechanist`（应得 机械师，实得 机甲nist） | quarantined_ambiguous |
| `bi\|Rena` | Rena → 黎那汐塔 | 切碎长键 `Renature`（应得 初旬，实得 黎那汐塔ture） | already_covered |
| `bi\|百合` | 百合 → 莉莉 | 切碎长键 `蜘蛛百合`（应得 彼岸花，实得 蜘蛛莉莉） | already_covered |
| `bi\|舒欣看起来像一` | 舒欣看起来像一 → 溯心看起来像一 | 长键 `舒欣看起来像一个` 二次命中（应得 舒欣看起来是个） | quarantined_no_canonical |

> 这 4 条在迁移前都是被 training 门禁挡掉的休眠项（runtime_active_before=False），留在学习库不会改变现状；
> 若以后要收编，需要改写成更窄的键或带上下文的 `CONTEXT_MAP` 规则。

## 3. 写入的数据表与备份

- `engine/src/calib_core/data/bilingual.py`：`BILINGUAL_TERMS` 字面量末尾插入 348 条（第 1943 行起注释块
  `# --- 2026-12-31 学习库 confirmed 迁移（subtitle_learned_kb.json，348 条） ---`），469503 → 484369 字节
- `engine/src/calib_core/data/ko.py`：`KO_TERMS` 字面量末尾插入 3 条（第 639 行起），244851 → 245041 字节
- 备份（改前原样）：`engine/data/backup/bilingual_20261231_221051.py`、`ko_20261231_221051.py`、
  `subtitle_calib_merged_20261231_221051.py`
- 重建单体：`engine/subtitle_calib_merged.py` 3002759 → 3018164 字节
- 未改：`data/calib_sync_kb_base.json`、`data/calib_sync_base.py`、根目录 `subtitle_calib_merged.py` 旧副本、任何代码逻辑

## 4. 闸门与校验

- `npm run calib:monolith:check`：**CHECK OK**（与生成结果一致）
- 术语前后缀闸门：改前 hard 0 / warn 48 → 改后 **hard 0 / warn 52**
  - 新增 4 条 warn：`舒欣→溯心`（二次命中 舒欣看起来像一个）、`天鹅→玄方`（切碎 黑天鹅）、
    `盛宴→会`（切碎 昼梦盛宴）、`达尼亚→达妮娅`（切碎 达斯维达尼亚）
  - 预演时检出的 4 条 hard 冲突已按「不写、留在学习库」剔除（见 2.2），故最终 hard 仍为 0
- 生效术语对比：65 模式 missing=0；`_learned_terms_for_mode` 迁移后仅剩 8 条（4+4 未迁项），
  均被静态表/门禁挡住（still_active=0）
- `kb-lint`：150 处问题 / 3573 条提示 → 245 处问题 / 4175 条提示
  - ⚠ 级新增 98 行、消失 3 行（旧变体冲突 3 行因 mode 列表变长被改写）= 新变体冲突 6 条
    （Jingo / Jingjo / Gingjo → 今州、Epic Seven / 史诗七 → 《第七史诗》、TD → 残象）
    + 级联互含 92 行（6 个变体 × 15 个共享模式：光辉、Jinzhou、残象不和谐、舒欣、Trickcal、达尼亚；另 天鹅、盛宴 各 1）
- `terms-check`：60 处隐患 → 68 处隐患（+8）
- 单测：`test:calib:learning` PASS（6/6）；`unit --filter calib` 11 个条目全 PASS；
  `test:calib:promote`、`test:sync:calib` PASS
- 既有失败（与本迁移无关，已 A/B 复核：换回迁移前文件同样失败）：`test:calib:delegate`、`test:host:kb`
  （两者都依赖 pgr 模式的 KB scope，而 pgr 现为 `terms=__EMPTY__`、无 ctx、objects=0，迁移前后一样）

## 5. 学习库精简与同步回流防护

- `subtitle_learned_kb.json`：1368251 → **696461 字节（-49.1%）**
  - 删除已迁/已覆盖 368 条 confirmed；保留 candidate 1157 + 未迁 confirmed 8（= 2.1 + 2.2 那 8 条）
  - 顶段 `training_version` / `trained_at` / `training_policy` 已去（无 training 条目残留）
  - 紧凑 JSON（无缩进，末尾换行）
- 原文件备份：`subtitle_learned_kb.json.bak_20261231`（sha256 `AF6916C5…4A1E22`）
- 同步回流防护：`data/calib_sync/config.json` 的 `disabled_keys` 追加 **368** 条
  `["LEARNED_CANDIDATE", mode, wrong]`（与 inbox 中重放的条目精确对应），防止下次 `kb-sync` 重放 inbox 时把已迁条目写回学习库

## 6. 回滚

1. 数据表：`engine/data/backup/{bilingual,ko}_20261231_221051.py` 覆盖回 `engine/src/calib_core/data/` 同名文件
2. 单体：`engine/data/backup/subtitle_calib_merged_20261231_221051.py` 覆盖回 `engine/subtitle_calib_merged.py`
3. 学习库：`subtitle_learned_kb.json.bak_20261231` 覆盖回 `subtitle_learned_kb.json`
4. 同步配置：把 `data/calib_sync/config.json` 的 `disabled_keys` 清空

## 7. 过程产物（data/tmp，均为临时）

- `migrate_learned_kb_to_calib.py`：本次迁移脚本（--analyze / --apply / --simplify / --verify / --sync-guard）
- `learned_kb_migration_manifest_20261231.json`：376 条逐条 outcome 明细（含 add/covered/conflict 明细）
- `learned_kb_before_terms_20261231.json`：迁移前 65 模式生效术语快照
- `learned_kb_migration_verify_20261231.json`：迁移后校验结果
- `kb_lint_{before,after}_20261231.txt`、`terms_check_{before,after}_20261231.txt`：前后体检原始输出
- `delegate_test_out_20261231.txt`、`host_kb_test_out_20261231.txt`：既有失败原始输出
