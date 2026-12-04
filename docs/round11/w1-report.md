# W1 交付报告：设置 v2（字段 / 契约 / 原生存储 / 差分门禁）

日期：2026-12-02 · 目标仓：`视频工具箱-TypeScript` · 基准：`视频工具箱` v3.4.0

## 1. 结论

W1 的「数据、契约、存储与差分」全部完成，设置读写已不再启动 Python。
`npm run test:p0` 全量 **22/22 PASS**（证据 `docs/baseline/p0-gate-results.json`）。

设置页与 v3.4.0 参考图的像素级对齐不在 W1 范围，按计划归 W5；本报告第 4 节保留已核对出的差异清单。

## 2. 已交付

| 项 | 内容 | 证据 |
| --- | --- | --- |
| 字段盘点 | 决策 / Cookie / 并发 / 校准高级 / 更新 五类新字段的口径、范围、默认值、Python 源码位置 | `docs/round11/settings-fields.md` |
| 契约 | `shared/settings-v2.ts`：类型 + 常量 + `decisionEnabledOf` / `decisionModeIndex` / `decisionCollectMode` / `clampConcurrency` / `clampCalibTokens` / `cookieRowsOf` / `validateV2Patch` / `normalizeV2Patch` | `apps/desktop/src/shared/settings-v2.ts` |
| 默认值 | 决策关 / shadow / 空端点；并发 2 / chrome / auto；1M + 64K / 音画证据关 / 思考 0 轮 / 集群关 / 协作 1；启动检查更新 true；ASR 说话人分离开 / 语音分离关 | `shared/defaults.ts` |
| 校验与落盘 | `ConfigValidationError(code='invalid-config', field)` + `guardV2Sections`：未知键 / 类型错 / 枚举错直接拒，不落盘；越界值夹取 | `main/services/config.ts` |
| 原生设置存储 | `settings-store.ts`：ai / asr / calib / dirs(含 dataRoot) 持久化到 `settings.json`（Electron userData），非 Electron 退化为 `cwd/settings.local.json`；tmp+rename 原子写；`applySettingsRequest` 返回 changed / restartRequired / secretActions / dataRootOperation | `main/services/settings-store.ts` |
| 设置服务去 Python | `settings:get/patch/test` 全部原生化：get 直读 store 载荷再走 `normalizeSnapshot`；patch 走 `normalizePatch → apply → 回读`；test 用原生 `fetch`（ai 打 `chat/completions`、asr 打 `/models`，AbortController 超时） | `main/services/settings.ts` |
| 错误码对齐 | `SettingsRequestError` 带 `pythonCode` / `field`，词表与 Python 一致（`invalid_request` / `unknown_field` / `invalid_value`），各校验点补 `field` | 同上 |
| 设置分组 | 四个新分片并挂到既有二级页：`downloads`（storage）、`decision`（ai）、`calib-advanced`（subtitle，排在 calib 前）、`update`（about）；首页仍保持 v3.4.0 的六入口 | `renderer/src/features/settings/groups/*.json`、`page.tsx` |
| ASR 协议 | 下拉 12 项改为「key 存值 + 中文标签」，与 Python `ASR_PROTO_KEYS` / `ASR_PROTO_LABELS` 顺序逐字一致；快照保留规范值 `auto` 而非标签 | `settings.ts`、`groups/asr.json` |
| 条件显隐 | `isFieldVisible` 支持布尔控制位（`"true"` / `"false"`）联动 | `renderer/src/features/settings/runtime/config.ts` |
| 差分门禁（决策） | AST 抽 Python 原函数（`decision_mode_index` / `decision_collect_mode` / `decision_enabled_of`）执行，与 TS 同形输出逐键对比 | `tools/parity/decision-parity.mjs`、`oracles/decision_oracle.py` |
| 差分门禁（设置） | ①协议表逐字对比 ②两侧 `settings get` 快照投影对比（机器路径 / 时间 / service 剔除） ③9 条非法补丁 `{code, field}` 对比 | `tools/parity/settings-parity.mjs`、`settings-actual.mts`、`oracles/settings_protocol_oracle.py`、`docs/round11/parity/*.json` |

## 3. 测试

| 套件 | 结果 |
| --- | --- |
| `test:settings` | 全部通过（含原生 store 契约用例 + 重写后的密钥安全用例） |
| `test:settings:v2` | 7/7（归一、夹取、显隐、拒绝非法补丁） |
| `test:settings:config-v2` | 4/4（临时 cwd 隔离：保存读回、部分补丁不冲掉其它字段、越界夹取、7 种非法补丁全部 `invalid-config` 且不改动已存配置） |
| `test:parity:decision` | PARITY OK（把一处 `shadow` 改成 `auto` 立即 FAIL） |
| `test:parity:settings` | 三条全 OK；两次变异验证均 FAIL：协议标签改「Google Gemini（误改）」→ `labels[6]` 差异；快照把 `protocol` 回填成界面标签 → `asr.protocol` 差异 |
| `test:ui`（含新增设置断言） | exit 0，`hasDecision/hasAdvanced/hasUpdateGroup=true`，Cookie 行 `hiddenBefore=true / shownAfter=true` |
| `test:p0` 全量 | 22/22 PASS |

密钥安全用例已随原生存储重写：不再伪造 Python 子进程，而是验证真实落盘路径——返回值只给 `configured` + 固定掩码、改其它字段不冲掉密钥、`clearSecret` 后磁盘无明文、空串被拒（`empty-patch`）、短密钥 1–5 字符不回显、连通测试失败文案脱敏。

> 已知不稳定点：`test:subtitle:python` 的 Deeplx 翻译用例在个别全量并行轮次里会 `code=1`，单跑稳定通过。W2 动字幕链路时一并加固。

## 4. 与 Python v3.4.0 的视觉差距（W5 收口，记录在案）

对照 `docs/round10/refs/13-settings-storage-v340.png` 与当前截图 `docs/round10/shots/settings-storage.png`：

1. 并发上限在 Python 里位于「目录」组内、紧跟在下载目录之后；当前独立成「下载与存储」组。
2. Cookie 段缺三个操作按钮：`检测`、`导入浏览器登录态`、cookies.txt 的 `选择…` + `检测`。
3. 缺「引擎工作目录」只读行、「数据根目录」的 `应用` 按钮与检测到旧数据时的迁移提示行。
4. 缺 cookies.txt 不可用时的黄色告警行。

对照 `settings-subtitle.png`：`calib-advanced` 的字段标签为窄列固定宽度，长标签（「输入（上下文预算）」）折行，与 Python 的单行布局不一致。

## 5. 未做（明确不声称完成）

- 以上第 4 节五条视觉差距；设置六页其余细节尚未逐像素核对。
- `decision.baseUrl` 仍用 `string` + 运行时白名单，未在契约层表达「空串 = 回落全局」。
- `SettingsServiceDeps.runner` / `config` 作为 deprecated 字段保留，未删除。
- W2 起的字幕 / 媒体 / 自动化 / 打包各波未开工。

## 6. 下一步（W2 字幕链路）

引擎切换（faster-whisper / whisperX / 云端）、格式多值、主播声纹录入、翻译的保存▾ / 译文在上▾ / Prompt、校准高级选项接线。
