# R4 / I3 字幕服务化冻结包

本目录是 R4 的“契约冻结”交付；**I3（2026-11-28）已按契约落地生产代码并退役 TS 第二引擎**，集成结论以 `i3-integration-report.md` 为准。

## 交付物

| 文件 | 用途 |
|---|---|
| `../../contracts/subtitle-service.schema.json` | 五类内部服务请求/响应/日志/错误/超时契约（JSON Schema 2020-12） |
| `../../contracts/settings-service.schema.json` | 设置服务契约；新增 `calib` 六字段（U-07=A） |
| `subtitle-migration-adr.md` | 迁移 ADR：协议、默认输出、报告、resume、密钥收口、U-07、DeepL、未决差异 |
| `legacy-dto-mapping.md` | 旧 12 通道逐项映射 + 新增 `compose:run` DTO + calib 所有权 |
| `calib-settings-migration.md` | U-07 六字段迁移契约、marker、负例矩阵、4/21/10 基线 |
| `subtitle-probe-report.md` | 临时目录探测摘要与约束记录 |
| `probes/probe-results.json` | 模式归一/校准/翻译/合成/转写前置失败的机器结果 |
| `probes/contract-validation.json` | subtitle schema 与 17+11 样例校验结果 |
| `probes/settings-calib-cases.json` | calib 六字段 6 有效 + 13 无效样例 |
| `probes/settings-calib-validation.json` | settings schema 校验结果 |
| `probes/calib-migration-cases.json` | 迁移负例 15 例（纯 planner，不写真实配置） |
| `probes/calib-migration-validation.json` | 迁移负例校验结果 |
| `probes/validate_settings_contract.py` | settings calib 样例校验脚本 |
| `probes/calib_migration_planner.py` | 离线迁移 planner/负例脚本 |
| `probes/run_probes.py` | 可复跑的临时探测脚本 |
| `probes/validate_contract.py` | subtitle 契约校验脚本 |
| `i3-integration-report.md` | **I3 集成报告**：20 通道、生产证据、退役、拔插、门禁、开放项、下一轮建议 |
| `20-channel-matrix.md` | 20 通道逐项审计 + 窗口平面 4 |
| `config-ownership-i3.md` | 配置所有权表 + 必须单列的行为变化 |
| `ts-engine-retirement-i3.md` | TS 第二引擎退役清单与删除后校验 |

## 复跑

```powershell
D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe `
  docs\round4\probes\run_probes.py

D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe `
  docs\round4\probes\validate_contract.py

D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe `
  docs\round4\probes\validate_settings_contract.py

D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe `
  docs\round4\probes\calib_migration_planner.py
```

## 状态

- Subtitle 契约：`$defs=42`、17 valid / 11 invalid，原样例无回归；新增 `response-too-large` 错误码与 32 MiB 上限。
- Settings 契约：新增 `calib` 六字段；6 valid / 13 invalid；设置页基线 **4 组/21 字段/10 卡**（U-07 预期增量）。
- U-07：**Frozen（A）**；旧 `CalibSection` 只做历史快照，旧 `config.calib` 只做一次性迁移源。
- 旧 12 通道：键名/args/返回形状未改；`config:get` 仅密钥值改为空串；`config:set` 的 `calib` 整体归 settings。
- 新增 `compose:run`：总通道 20；另有独立窗口平面 4（3 send + 1 event），不计入 20。
- 生产 `src`：**I3 已修改**；字幕五通道只走 Python；旧 TS 引擎与 `calib-terms.json` 已删除。
- R4 阻塞项：DeepL/DeepLx 真实端点、compose burn Windows 路径、config UI 密钥保存改造——I3 已完成本地 mock / Windows burn 实测，真实端点与打包仍开放。
- 约束记录：ASR 只做本地 127.0.0.1 mock，未接真实供应商。

## I3 复核（2026-11-28）

- `test:calib` 为「服务/IPC 产物 vs 直接 Python 引擎产物」逐字节比较，16/16；旧 `processBuffer` 测试与引擎已删除，`test:calib:legacy` 不再存在。
- `test:subtitle:contract` 7/7、`python` 8/8、`electron` PASS、`plug` 7→6→7；`test:smoke` 108 / byteEqual=true。
- 默认入口：`subtitle-python.ts` 已指向 `src/features/_subtitle_cli.py`；`electron_smoke.js` **显式删除** `VT_SUBTITLE_SERVICE_ENTRY` 后仍通过，证明走生产默认解析，不是测试绕过。
- 设置 4 组/21 字段/10 卡；门禁 13 rules / 16 fixtures / 0 violations / 0 files。
- 真实工程拔插：subtitle 7→6→7、home 7→6→7，日志在 `logs/i3-real-plug-*.log`。
- 通道矩阵见 `20-channel-matrix.md`；退役清单见 `ts-engine-retirement-i3.md`；配置所有权见 `config-ownership-i3.md`；完整判定见 `i3-integration-report.md`。
