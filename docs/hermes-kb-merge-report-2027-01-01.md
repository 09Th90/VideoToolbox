# 校准库双库合并报告（CL-3）

- 生成时间：2027-01-01T10:54:35+08:00
- 主仓：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 分仓来源：`G:\hermes-calib-test`
- 备份目录：`D:\Agent Work\软件开发\视频工具箱-TypeScript\userData\backups\pre-merge-20270101-105435`
- 冲突数：0（conflicts.json 位于备份目录）

## 汇总

```json
{
  "scopes": 1,
  "main_json_entries": 1165,
  "source_sqlite_entries": 1532,
  "overlap": 1165,
  "only_main": 0,
  "only_source": 367,
  "conflicts": 0,
  "source_main_field_diffs": {},
  "sidecar_missing_in_main": 22,
  "sidecar_content_conflicts": 0
}
```

## 分 scope 对比

### wuthering-waves

- 分仓 SQLite：1532 条；主仓根 JSON：1165 条；重叠：1165 条；仅主仓：0 条；仅分仓：367 条；字段差异：{}

## 侧车对比

- 主仓 data/calib_sidecars：55 份；主仓 engine/data/calib_sidecars：1 份；分仓：77 份
- 合并前缺失于主仓：22 份；内容冲突：0 份
- 已补入主仓 data/calib_sidecars：22 份


## 合并后验证

- `kb/manage.py verify --json`：ok=true，1532 条 / confirmed 376，wiki 1 篇；
- `kb/manage.py stats --json`：libraryRoot 指向主仓 kb，fingerprint=0d58fbaf0d1aa1972da27387d9aa0178901950c507d7c23a1f1e9f41d9044f8b。
