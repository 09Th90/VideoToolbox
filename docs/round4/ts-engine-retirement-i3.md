# TS 第二字幕引擎退役清单（I3）

- 日期：2026-11-28
- 判定：**生产只保留 Python 字幕引擎；TS 第二实现已删除，不是“保留但不用”。**
- 原则：先迁移最后一个生产引用，再删除；删除后不得双引擎并行。

## 1. 退役文件

| 文件 | 原职责 | 删除前生产引用 | 迁移/处置 | 状态 |
|---|---|---:|---|---|
| `src/main/services/calibrate.ts` | 机械校准 `processBuffer`、报告、唯一路径、AI 前置 | **0**（`calib:run` 已切 `subtitle-python`） | 直接删除；旧等价测试同步删除 | 已删除 |
| `src/main/services/calib-ai.ts` | AI 逐块复校、写回机械产物、拼旧 AI 报告 | **0** | 直接删除 | 已删除 |
| `src/main/services/calib-data.ts` | 术语表装载、模式资产编译、`uiModes()` | **1**：`features/calib.ts` 的 `calib:modes` | 先把 12 项展示目录迁到 `src/shared/calib-modes.ts`，改用常量后再删 | 已删除 |
| `src/main/services/translate.ts` | Bing/Google/DeepLx/DeepL 四种实现，失败写 `ERROR` | **0** | 删除；翻译统一走 `translate:run → subtitle-python` | 已删除 |
| `src/main/services/transcribe.ts` | Whisper 兼容 ASR（multipart + 时间轴兜底） | **0** | 删除；转写统一走 `transcribe:run → subtitle-python` | 已删除 |
| `src/main/data/calib-terms.json` | 2174 条术语 + 上下文/排除/词表规则（108,743 bytes） | 仅被 `calib-data.ts` 读取 | 随装载器一起删除；Python `calib_core/data/terms` 为唯一术语源 | 已删除 |
| `electron.vite.config.ts` 的 `copyCalibTerms` 插件 | 把术语表复制到 `out/main/data` | 构建期 | 移除插件；构建产物不再含 `calib-terms.json` | 已移除 |

## 2. 旧测试 / 旧脚本（不得充当生产证据）

| 文件 | 原用途 | 处置 |
|---|---|---|
| `tools/calib_equiv_test.ts` | 旧 TS vs 旧 Python 111 changes 等价 | 删除；`package.json` 的 `test:calib:legacy` 同步移除 |
| `tools/calib_modes_test.ts` | 旧 TS 模式资产测试 | 删除 |
| `tools/smoke_translate.ts` | 旧 TS 翻译 smoke | 删除 |
| `tools/smoke_translate_pipeline.ts` | 旧 TS 翻译流水线 smoke | 删除 |
| `tools/smoke_transcribe.ts` | 旧 TS ASR smoke | 删除 |
| `tools/check_regex.js` | 读取已删术语表做规则检查 | 删除 |
| `tools/extract_calib_terms.py` | 从 Python 生成 TS 术语表 | 删除（术语表不再存在） |
| `tools/gen_calib_fixture.py` | 生成旧引擎夹具 | 删除 |
| `tools/gen_calib_modes.py` | 生成旧模式夹具 | 删除 |
| `tools/fixtures/py_*.srt` | 旧引擎期望产物 | 删除；保留新测试仍在用的 `fixture_*.srt` / `mode_*.srt` |

## 3. 删除后校验

```text
src/ 内检索 calibrate|calib-data|calib-ai|services/translate|services/transcribe|calib-terms
→ 0 处生产引用（仅 shared/calib-modes.ts 注释解释历史，不是 import）

tools/subtitle/contract.test.ts
→ TS 第二引擎已退役：旧服务文件与 calib-terms 资产不存在  PASS
→ 字幕业务 handler 不再引用旧 TS 引擎或术语表           PASS

npm run test:blocks:scan
→ subtitle-engine-bypass 0；totals.violations 0 / files 0
```

门禁 `subtitle-engine-bypass` 已从「四文件」收紧到「四文件 + `calib-data` + `calib-terms` + `processBuffer/runCalibrate/translateCues/transcribeFile/calibrateAiSrt/modeAssets/uiModes`」，防止第二数据源以别名复活。

构建产物复核：`out/main/index.js` 检索 `processBuffer|calib-terms|runCalibrate|calib-data|services/translate|services/transcribe` → 0 处；`out/` 无 `*calib*` 文件。

## 4. 保留的 TS 字幕代码（不是引擎）

| 文件 | 角色 |
|---|---|
| `src/main/services/subtitle-python.ts` | Python 服务适配层：参数映射、stdin 密钥、NDJSON、超时、原子替换、DTO |
| `src/main/services/python-cli.ts` | 通用子进程调用器（与业务无关） |
| `src/main/services/srt.ts` | SRT 解析/序列化（字幕 IO 通道与预览用，非校准引擎） |
| `src/main/services/file-paths.ts` | `uniquePath` 等文件工具 |
| `src/shared/calib-modes.ts` | 12 项模式**展示目录**（key/flag/name/label，无术语、无算法） |

`calib-modes.ts` 与 Python `normalize_mode` 的关系：TS 只决定下拉框显示什么；实际 flag 原样传给 Python，由 Python 归一与执行。若 Python 模式注册表新增模式，展示目录需要下一轮同步（已列入建议）。
