# 片源模式游戏版本对齐与 Hermes 侧车/版式执行记录（2027-01-02）

## 一、4 处事实更正

1. **Hermes 路径原先只到规则建议层**：`calib_session_open(engine="delegate")` 原实现仅经 `calib_engine_adapter.build_rules → calib_core.kb._mode_export_entities` 取 `terms / ctx / exclude` 生成参考规则，不读 `layout / layers / sidecar`，也不调用 `calib_core.engine.process`。本次改造后 Hermes 作业会按 `MODE_REGISTRY[mode]` 真正执行版式与默认侧车（侧车命中即终稿）。
2. **侧车路径解析缺陷**：`engine/src/calib_core/data/modes.py` 的 `_calib_sidecar_local_path` 原先向上找第一个 `data/calib_sidecars` 就停止，命中了 `engine/data/calib_sidecars`（仅 1 个占位文件），根目录 `data/calib_sidecars`（77 个文件）不会命中。现改为按目标文件是否存在收集候选目录，35 个已声明侧车全部命中根目录；唯一缺失仍为 `pgr`（`pgr_overrides.tsv` 历史不存在）。已重建 `engine/subtitle_calib_merged.py` 与根目录副本，`npm run calib:monolith:check` 通过。
3. **引擎独有模式是 29 个可选模式**（原清单漏了 `wuwa-40sp`、`wuwa-40anna`），加 `fix-en` 独立开关共 30 个未进 UI；本次 29 个可选模式全部进入 UI 目录（64 个可选 = 65 个注册键去 `fix-en`）。
4. **`zel` 知识库原先为空**：`kb/calib/zelda` 有 30 条候选，但 `kb/wiki/zelda` 不存在。本次依据任天堂（香港）官方网站中文文案写入 3 个官方知识页（系列总览、官方名词与中文译名对照、主要作品官方中文名与年表），重建索引并验证 `wiki_list(mode='zel')` 与 `wiki_search(mode='zel')` 命中。

## 二、本次改动

### 1. 片源模式按游戏版本对齐

- 新增 `engine/src/calib_core/data/mode_catalog.py`：覆盖 `MODE_REGISTRY` 全部 65 键的 `game / game_label / game_version / version_label / label` 元数据；`fix-en` 标记 `ui=False`。
- 新增 `tools/calib/export-calib-modes.py` 与 npm 脚本 `modes:sync` / `modes:check`：从引擎注册表 + 元数据生成 `apps/desktop/src/shared/calib-modes.ts`（64 项，按「通用/跨作品 → 各游戏 → 版本」排序）。
- `CalibModeInfo` 增加 `game / gameLabel / gameVersion / versionLabel`；`ComboOption` 增加 `group` 分组标题；`CalibPane.tsx` 片源模式下拉按 `游戏 · 版本` 分组（如 `鸣潮 · 4.0`、`鸣潮 · 3.8`、`终末地 · 2.0`、`通用 · 跨作品`）。
- `tools/calib/export-calib-modes.py --check` 与 `tools/tests/test_calib_sidecar_paths.py` 做目录防漂移校验；设置页 `calib.modeKey` 校验改为同源白名单。

### 2. 侧车路径解析

- `_calib_sidecar_local_path` 支持每文件向上收集候选 `data/calib_sidecars`，`VT_CALIB_SIDECAR_DIR` 优先，命中包含目标文件的目录；`pgr` 不伪造侧车。

### 3. Hermes 真正执行版式与侧车（侧车优先）

- 宿主下发：`hermes-runner` 仍把 `mode` 传入 `runJob`；`bridge/kernel_host.py` 读取 `params['mode']` 并写入 `HERMES_HOME/active_job.json`（`bridge/config_render.py` 通过 `VT_CALIB_ACTIVE_JOB_FILE` 传给 MCP server），作业结束清理；`calib_session_open` 以宿主 `mode` 为准并回传 `modeSource / effectiveMode / modeConflict`。
- 版式：`calib_engine_adapter.py` 新增 `mode_layout / parse_for_mode`，按注册表 `layout`（`ref_first / ko_zh / ak_zh / endo_zh / bilingual / first_zh / sidecar`）重算 `zh_indices / ref_indices`；`calib_verify` 同源校验非中文行。
- 侧车：新增 `mode_sidecar / apply_mode_sidecar`，按注册表默认侧车与 `_load_override_tsv / _srt_signature / _sidecar_signature / _sidecar_fits` 校验；`calib_session_open` 预填命中 cue（整条锁定），`calib_full_cues / calib_chunk_context` 展示终稿；提交/校验/回滚/物化/定稿均强制侧车优先（模型改锁定 cue 会被保留侧车文本并记录 `sidecarPriority`）；`calib_finalize` 保底覆盖。
- 开关：`VT_CALIB_HERMES_MODE_EXEC=0` 可关闭宿主强制 mode、版式覆盖与侧车执行，回到旧行为。

### 4. zel 官方 wiki

- `tools/tests/test_calib_sidecar_paths.py` 校验 zel 页与索引；新增 `tools/tests/test_hermes_mode_execution.py` 覆盖版式/侧车预填、侧车优先、签名不符跳过、宿主 mode 覆盖、开关回退。

## 三、验收结果

- `npm run typecheck`：通过。
- `python tools/calib/export-calib-modes.py --check`：CHECK OK（64 项）。
- `npm run calib:monolith:check`：CHECK OK。
- Python 回归（内置 `.runtime/hermes-venv`）：
  - `tools/tests/test_calib_sidecar_paths.py`：7 项通过。
  - `tools/tests/test_hermes_mode_execution.py`：4 项通过。
  - `tools/tests/test_calib_extensions.py`、`tools/tests/test_calib_wiki.py`、`tools/python/tests/test_calib_mode_and_audit.py`：通过。
- TS 契约：`tools/subtitle/contract.test.ts` 的片源模式对齐用例通过；`npm run test:unit` 中 `tools/settings/quit-cleanup.test.ts`「全局超时兜底」失败、`contract.test.ts`「冻结字段 calib.thinking」失败为工作区既有问题，与本次改动无关。

## 四、已知剩余项

- `pgr` 顶层模式仍无词表与侧车（`pgr_overrides.tsv` 历史不存在），UI 保留但规则/侧车层为空；`pgr-7th` 等子模式正常。
- 29 个引擎独有模式中未标注明确版本的按「全版本 / 活动·联动」归组（如 `wuwa-showcase` 归鸣潮·全版本、`wuwa-ign` 归鸣潮·4.0），后续可按官方资料再细化。
