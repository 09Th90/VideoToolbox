# 主播声纹：行为盘点与落地取舍（W2 第四刀）

对象是源仓 `src/features/voiceprint/speaker_voiceprint.py` 与
`speaker_voiceprint_page.py` / `vt_engine_ui/transcription_interface.py` 的声纹区。
本轮按「**文件层原生、向量推理复用 Python**」落地，这里记录为什么这样切、
切在哪、还有哪些没接。

## 1. 为什么不全原生

声纹能不能用，取决于 192 维 CAM++ 向量与 Python 侧的 fbank / 归一化实现。
TS 重写等于另立一套特征口径，同一段人声在两边得分不可比，已有模板也会失效；
Python 录入还带自动选段、素材体检（`quality.verdict`）、库内混淆检查。
这些是「算出来的东西」，不是「搬文件」，复用的收益远大于重写。

反过来，名单、勾选、开关、删除只是 `selection.json` 的读改写。
以前每开一次转录页都要为一次状态查询付 numpy 冷启动（本机实测约 2.5s），
这部分原生化收益明确，于是切在**文件层**。

## 2. 目录与命名

- 目录：`VT_VOICEPRINT_DIR` > `resolvePythonDataRoot()` > `resolvePythonCliConfig().root`，
  最终拼 `<root>/data/voiceprint`。与 Python `TEMPLATE_DIR` 同源。
- 模板文件：`<净化后的名字>.json`。净化规则照 `template_path`：
  去掉 `\ / : * ? " < > |`、空名回落「主播」、与 `selection.json` 撞名时加 `_声纹`。
- 列表：扫目录内 `*.json`，排除 `selection.json`，按名排序（与 `list_templates` 一致）。

## 3. `selection.json` 的读-改-写

同一个文件住着三样东西，Python 侧任何写入都只改自己那一项：

```json
{ "enabled": ["A"], "auto_filter": false, "filter_mode": "precision", "updated": "..." }
```

TS 侧的约束：

- `select` 只替换 `enabled`，`auto_filter` / `filter_mode` / 未知键原样保留；
- `autoFilter` 只改 `auto_filter`，不清空名单；
- `delete` 删模板文件后重新读名单、摘掉该项，再整体落盘；
- `enabled` 读出后过滤掉已不存在的模板并去重（与 `save_selection` 的过滤同义）；
- `auto_filter` 只有 `=== true` 算开；`filter_mode` 缺省 `precision`。

## 4. IPC 形状

`voiceprint:call` 一条通道五类动作，归属 `transcribe` 功能（不新增 FeatureId，
避免为它单开一页导航）：

| action | 入参 | 行为 |
| --- | --- | --- |
| `status` | — | 读模板 / 名单 / 开关 / 策略 / 目录 |
| `select` | `names` | 整份名单落盘，过滤不存在项 |
| `autoFilter` | `enabled` | 只写 `auto_filter` |
| `delete` | `name` | 删模板并摘名单 |
| `enroll` | `src` / `auto` / `start` / `duration` / `name` / `append` | 复用 Python 推理 |

成功的写操作都回填**最新 state**（`{ok, status}`），渲染层不必二次查询；
失败统一 `{ok:false, error}`，钩子按需回滚乐观更新。

## 5. 录入链路（复用 Python）

- 入口：`python -c <ENROLL_SCRIPT>`，`cwd=<root>/src`，`VT_DATA_ROOT` 指向数据根，
  `PYTHONIOENCODING/PYTHONUTF8` 固定 UTF-8；请求走 stdin JSON，结果走 stdout JSON。
- `auto=true` 调 `enroll_auto(src, name, append)`；否则调
  `enroll(src, start, duration, name, append)`。
- 超时 15 分钟（解码 + 推理 + 体检），失败取 stderr 末 6 行；成功把
  `warnings` 与 `体检：<verdict>` 拼成提示。
- 这是一次**同步阻塞 IPC**：渲染层只有按钮 busy 与提示行，没有进度流。
  Python `enroll_auto(progress=...)` 有回调位，后续要进度得改成事件通道。

## 6. 界面行为

- 命令栏：声纹开关（写 `selection.json`）+「名单（已选/总数）」入口。
- 名单弹窗：勾选即落盘（失败回滚）、逐项删除、刷新、显示数据目录；空名单给引导文案。
- 录入区：声音源走系统文件选择，自动选段 / 手工起止秒、名字、追加开关，
  无源或录入中按钮禁用；完成后刷新名单并回填开关真值。

## 7. 与 Python 的差异 / 未接

1. **筛选执行链未接**：Python 在转录完成后按名单过滤 SRT（`filter_srt`）；
   TS 目前只把名单和开关写对，转录结果还没执行过滤。这是本轮明确未交付项。
2. **没有独立声纹管理页**：原版 `speaker_voiceprint_page.py` 的批量管理、试听、
   重命名等未移植，只保留转录页内的名单与录入。
3. **无进度**：见 §5，录入期间 UI 只有不确定态提示。
4. `AppConfig.transcribe.voiceprintAutoFilter` 降级为旧快照兼容；真值以
   `selection.json` 为准，该字段是否彻底移除尚未定。

## 8. 证据与复现

- 单测（含与 Python 的同目录差分）：`npm run test:voiceprint`，8/8。
  差分用例在临时数据根造同构目录，分别读 TS `readVoiceprintStatus` 与
  Python `list_templates` / `load_selection` / `load_auto_filter` / `load_filter_mode`，
  模板、名单、开关、策略四项逐项相等；Python 不可用时该条 skip 而非假绿。
- 契约：`npm run test:ipc`、`test:subtitle:contract`、`test:live:contract`、
  `test:library:contract` 均已按 40 通道更新。
- UI 冒烟：`npx electron tools/electron_ui_smoke.js`（日志 `docs/round12/ui-smoke.log`）断言名单入口文案、
  弹窗可开、行数=模板数、目录已解析，并把开关拨回冒烟前的值。冒烟跑在临时数据根上，实测量为
  `名单（0/0）`、目录 `...\Temp\vt-ui-smoke-*\data-root\data\voiceprint`。
- 全量：`npm run test:p0` → **30/30**（新增 `test:voiceprint` 一项；日志 `docs/round12/p0-gate.log`
  可见该 suite 8/8、`skipped 0`，即差分确实执行）。
