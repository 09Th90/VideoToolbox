# 历史校准数据补齐·试算差异报告（dry-run，未改库）

- 校准词条库现有 scope 行合计：14063
- 计划涉及校准 scope 数：23（其中含非零库新建的以 netNewKeys>0 为准）
- 侧车：77 份 / 124708 行；签名不符 0 份；与 manifest sha256 不符 0 份；zip 中有而本地缺失 0 份。
- 被隔离的 rejected/pending 历史候选：346 条（{"rejected": 346}）。
- sidecar_only 高风险词（只写知识库说明页，不进词条表）：8 组。
- 同 (scope, mode, 错形) 不同正形数据库冲突（保留高优先级目标并记入 alts，绝不覆盖原 confirmed）：1 条。
- 计划生成/更新知识库页：235 页（约 237015 字）。

## 各 scope 试算结果

| scope | 名称 | 现有 | 本次净新增 key | 更新已有行 | 落库后合计 | confirmed | candidate | db 冲突 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `arknights` | 明日方舟 | 1566 | 0 | 0 | 1566 | 0 | 1566 | 0 |
| `bnb` | 不完全燃烧（Burn Nor Blaze） | 16 | 0 | 0 | 16 | 0 | 16 | 0 |
| `endfield` | 明日方舟：终末地 | 2392 | 0 | 0 | 2392 | 0 | 2392 | 0 |
| `ff14` | 最终幻想14 | 8 | 0 | 0 | 8 | 0 | 8 | 0 |
| `ff14-rs` | 最终幻想：共鸣（FFRS） | 62 | 0 | 0 | 62 | 0 | 62 | 0 |
| `gacha-mix` | 抽卡游戏综合话题 | 70 | 0 | 0 | 70 | 0 | 70 | 0 |
| `girls-frontline-2` | 少女前线2 | 19 | 0 | 0 | 19 | 0 | 19 | 0 |
| `honkai-star-rail` | 崩坏：星穹铁道 | 53 | 0 | 0 | 53 | 0 | 53 | 0 |
| `limbus-company` | 边狱公司 | 64 | 0 | 0 | 64 | 0 | 64 | 0 |
| `morimens` | 忘却前夜 | 31 | 0 | 0 | 31 | 0 | 31 | 0 |
| `multi-game-ost` | 综合手游OST | 137 | 0 | 0 | 137 | 0 | 137 | 0 |
| `pbz` | 影之刃零 | 87 | 0 | 0 | 87 | 0 | 87 | 0 |
| `pgr` | 战双帕弥什 | 236 | 0 | 0 | 236 | 0 | 236 | 0 |
| `pokemon` | 宝可梦 | 17 | 0 | 0 | 17 | 0 | 17 | 0 |
| `react` | 音乐点评 | 101 | 0 | 0 | 101 | 0 | 101 | 0 |
| `reverse-1999` | 重返未来：1999 | 47 | 0 | 0 | 47 | 0 | 47 | 0 |
| `silver-palace` | 白银之城 | 32 | 0 | 0 | 32 | 0 | 32 | 0 |
| `ssv` | 星之救援者 | 35 | 0 | 0 | 35 | 0 | 35 | 0 |
| `tga-awards` | TGA 游戏大奖 | 179 | 0 | 0 | 179 | 0 | 179 | 0 |
| `where-winds-meet` | 燕云十六声 | 32 | 0 | 0 | 32 | 0 | 32 | 0 |
| `wuthering-waves` | 鸣潮 | 8833 | 0 | 0 | 8833 | 801 | 8032 | 1 |
| `zelda` | 塞尔达传说 | 30 | 0 | 0 | 30 | 0 | 30 | 0 |
| `zh-only` | 中文行专属 | 16 | 0 | 0 | 16 | 0 | 16 | 0 |

## 侧车分布

| scope | 文件数 | 行数 |
|---|---:|---:|
| `arknights`（明日方舟） | 9 | 11416 |
| `bnb`（不完全燃烧（Burn Nor Blaze）） | 5 | 3254 |
| `endfield`（明日方舟：终末地） | 7 | 3297 |
| `gacha-mix`（抽卡游戏综合话题） | 3 | 4809 |
| `league-of-legends`（英雄联盟） | 1 | 218 |
| `limbus-company`（边狱公司） | 1 | 1585 |
| `morimens`（忘却前夜） | 1 | 841 |
| `pgr`（战双帕弥什） | 1 | 410 |
| `reverse-1999`（重返未来：1999） | 1 | 1099 |
| `silver-palace`（白银之城） | 1 | 10056 |
| `tga-awards`（TGA 游戏大奖） | 1 | 5805 |
| `where-winds-meet`（燕云十六声） | 1 | 343 |
| `wuthering-waves`（鸣潮） | 45 | 81575 |

## 数据来源核对

```json
{
  "existingSqliteRows": 14063,
  "subtitle_learned_kb.json": {
    "sha256": "bb73d385120f8c0d6f4c4c874fc109f82e0b19e6732db79b6f6f45541d7751ac",
    "candidatesInJson": 1165,
    "accepted": 1165,
    "excludedOrInvalid": 0
  },
  "subtitle_learned_kb.json.bak_20261223_114523": {
    "sha256": "a692dfa62a3f90db0974ee8f08b3f1525b1c22dd2c1e88b574247ac12dc7e490",
    "candidatesInJson": 1478,
    "accepted": 1478,
    "excludedOrInvalid": 0
  },
  "subtitle_learned_kb.json.bak_20261225_105955": {
    "sha256": "1d6515ebf67d339a7cb4654e5bcfff775f16f80af9c5ee7cad1ea40139ea1880",
    "candidatesInJson": 1494,
    "accepted": 1494,
    "excludedOrInvalid": 0
  },
  "subtitle_learned_kb.json.bak_20261230": {
    "sha256": "e826b67c4ec6345dbcb4065fbfd7b91dcd3039b8c77064962bbd20c57bb60283",
    "candidatesInJson": 1494,
    "accepted": 1494,
    "excludedOrInvalid": 0
  },
  "subtitle_learned_kb.json.bak_20261231": {
    "sha256": "af6916c5ae0a386892618f344e94e77459115baf139cc344625603afd64a1e22",
    "candidatesInJson": 1533,
    "accepted": 1533,
    "excludedOrInvalid": 0
  },
  "calib_sync_kb_base.json": {
    "sha256": "57bee91c851c9ebd31e64f510445da7eff3212d7d01114d4524dcea12ae3b3ec",
    "candidatesInJson": 391,
    "accepted": 391,
    "excludedOrInvalid": 0
  },
  "zipSubtitleLearnedKb": {
    "candidatesInJson": 598,
    "accepted": 252,
    "excludedOrInvalid": 346
  },
  "syncOps": {
    "files": 7,
    "rawOps": 1164,
    "uniqueOps": 401,
    "accepted": 399,
    "skipped": 2
  },
  "subrepoPreSplit": {
    "subtitle_learned_kb.json": {
      "candidatesInJson": 0,
      "accepted": 0,
      "excludedOrInvalid": 0
    },
    "calib_kb.sqlite": {
      "candidatesInJson": 1532,
      "accepted": 1532,
      "excludedOrInvalid": 0
    }
  },
  "officialRefsTsv": {
    "accepted": 398,
    "skipped": 2
  },
  "engineKbViewVariants": {
    "entities": 5426,
    "accepted": 8010
  }
}
```

## 引擎 `_TERMS` 表过滤明细

| 表 | scope | 表大小 | 接纳 | 过滤 |
|---|---|---:|---:|---|
| `ARCAK_TERMS` | `arknights` | 45 | 44 | `{"too_long_gt30": 1}` |
| `WWOC_TERMS` | `multi-game-ost` | 140 | 140 | `{}` |
| `PGR_EN_TERMS` | `pgr` | 96 | 96 | `{}` |
| `PGR7_TERMS` | `pgr` | 57 | 57 | `{}` |
| `AK_TERMS` | `arknights` | 511 | 511 | `{}` |
| `AK_KO_TERMS` | `arknights` | 93 | 93 | `{}` |
| `AK_JA_TERMS` | `arknights` | 128 | 128 | `{}` |
| `BILINGUAL_TERMS` | `wuthering-waves` | 2330 | 2326 | `{"too_long_gt30": 2, "inject_blocklist": 2}` |
| `FFRS_TERMS` | `ff14-rs` | 62 | 62 | `{}` |
| `MORIMENS_TERMS` | `morimens` | 31 | 31 | `{}` |
| `TOO_MANY_GACHA_TERMS` | `gacha-mix` | 45 | 45 | `{}` |
| `GACHA_F2P_TERMS` | `gacha-mix` | 23 | 23 | `{}` |
| `ENDFIELD_TERMS` | `endfield` | 300 | 300 | `{}` |
| `ENDFIELD_BI_TERMS` | `endfield` | 1205 | 1205 | `{}` |
| `ENDFIELD_KO_TERMS` | `endfield` | 187 | 187 | `{}` |
| `GFL2_TERMS` | `girls-frontline-2` | 17 | 17 | `{}` |
| `JA_TERMS` | `wuthering-waves` | 186 | 185 | `{"retired_key": 1}` |
| `JA_ENDFIELD_TERMS` | `endfield` | 88 | 88 | `{}` |
| `JA_PGR_TERMS` | `pgr` | 37 | 37 | `{}` |
| `KO_TERMS` | `wuthering-waves` | 533 | 533 | `{}` |
| `KO_ASR_TERMS` | `wuthering-waves` | 206 | 206 | `{}` |
| `LIMBUS_TERMS` | `limbus-company` | 9 | 9 | `{}` |
| `LIMBUS_AK_TERMS` | `limbus-company` | 20 | 20 | `{}` |
| `ZH_ONLY_TERMS` | `zh-only` | 16 | 16 | `{}` |
| `REACT_TERMS` | `react` | 91 | 90 | `{"too_long_gt30": 1}` |
| `HSR_TERMS` | `honkai-star-rail` | 37 | 37 | `{}` |
| `POKEMON_TERMS` | `pokemon` | 17 | 17 | `{}` |
| `ZELDA_TERMS` | `zelda` | 30 | 30 | `{}` |
| `FF14_TERMS` | `ff14` | 7 | 7 | `{}` |
| `PBZ_TERMS` | `pbz` | 64 | 64 | `{}` |
| `REVERSE1999_TERMS` | `reverse-1999` | 39 | 39 | `{}` |
| `SILVER_PALACE_KO_TERMS` | `silver-palace` | 13 | 13 | `{}` |
| `SSV_TERMS` | `ssv` | 31 | 31 | `{}` |
| `TGA_TERMS` | `tga-awards` | 181 | 178 | `{"too_long_gt30": 3}` |
| `WWM_TERMS` | `where-winds-meet` | 32 | 32 | `{}` |
