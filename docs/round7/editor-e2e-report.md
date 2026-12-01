# Round7 / I5 · 编辑服务真 Python 端到端测试报告（P7 集成前置）

- 日期：2026-11-28
- 作者：I5 编辑端到端测试子模型
- 被测链路：TS 测试（node:test）→ **真实 Python 子进程** `<Python根>/tools/python/python.exe <Python根>/src/features/_editor_cli.py`（引擎单源 `subtitle_editor_core`，服务壳 P1 已验收 88/88；TS 适配层 P2 已验收 15/15 fake 单测）
- 结论：**完成**。`tools/editor/python.test.ts` **31/31 全绿**；字节级 round-trip 三个 UTF-8 变体 `Buffer.equals=true` 实证；真实学习库/真实样式文件 SHA256/size/mtime_ns 全程零变化；`test:subtitle:python` 回归 **8/8**（harness import 无污染）；P2 fake 单测 15/15 未受影响。

---

## 1. 交付清单（全部新建，零生产代码改动）

| 文件 | 性质 | 说明 |
| --- | --- | --- |
| `tools/editor/lib/harness.mjs` | 新建 | 编辑服务测试夹具。import subtitle harness 复用模块级隔离（HARNESS_DATA_ROOT 临时数据根 / VT_NO_SYNC·VT_NO_CALIB_SYNC·VT_SYNC_*·VT_TEST_* 钉死 / sitecustomize 学习库重定向），不做二次隔离实现；导出 `runEditorService(request,{extraEnv?,timeoutMs?})`（隔离 env 在 extraEnv 之后强制覆盖、超时 taskkill /T /F、返回 `{stdout 信封, stderr NDJSON[], rc}`）、`makeSrtFixture`（utf8-crlf / utf8-bom-crlf / utf8-lf / gb18030-crlf 四变体）、`runEnginePrimitive`（子进程直调 `subtitle_editor_core` 原语）、`makeVideoOnlyMedia`（lavfi 无音轨）、`fileFingerprint`/`realLibraryFingerprints`（SHA256+size+mtime_ns）、`validateSchemaInstances`（Python jsonschema Draft2020-12 子进程）；媒体复用 subtitle harness `makeShortMedia`。两个桥脚本（引擎直调桥 / schema 校验桥）都落在 HARNESS_DATA_ROOT，不进生产代码 |
| `tools/editor/python.test.ts` | 新建 | 真 Python 端到端 31 用例，见 §2 |
| `docs/round7/logs/editor-e2e-*.log/.json` | 日志 | 见 §6 |

**未触碰**：`src/`（TS 与 Python 生产代码）、`tools/editor/editor-service.test.ts`（P2 fake 单测）、`package.json`（挂 test script 属 P7）、`tools/subtitle|media` 两处 harness（只 import 不改）、Python 源码、`tools/gates/`。与并行 P4（Python daemon）/P5（main/index.ts）无文件交集；本测试直跑 Python 编辑服务，不依赖 TS build。

## 2. 用例矩阵（31 用例，`node --import tsx --test tools/editor/python.test.ts`）

| 分组 | 用例 | 关键断言 |
| --- | --- | --- |
| 入口 | 1 | 默认入口 `_editor_cli.py` 存在；`VT_EDITOR_SERVICE_ENTRY` 覆盖生效并还原 |
| 字节级 round-trip | 3（utf8-crlf / utf8-bom-crlf / utf8-lf） | load→save 零编辑 `Buffer.equals` 原文件（§3 实证数据）；meta.encoding/newline/hasBom/path；`skippedLines=3`（引擎口径，P1 偏差 1）；speaker 剥/拼对称；`assertTimelineUnchanged` 口径；.bak 首次留/二次不留；files[].bytes 与实际一致 |
| gb18030 round-trip | 1 | **内容级**（P1 偏差 2 照实降级）：load cues 与夹具逐字段一致；产物为规范 UTF-8 CRLF 字节（`Buffer.equals(规范UTF-8)`），非字节级等式照实记录 |
| 变换等价 | 12（shift / shift-all / set-boundary / split / merge / delete / insert / fix-overlaps / clamp-zero / renumber / stats / render-ass） | 服务输出 cues vs 子进程直调 `subtitle_editor_core` 原语**逐字段**（startMs/endMs/text/speaker）一致；changed/label/extra 同步断言（平移/整体平移/改终点/切分/合并/删除/插入/修复重叠/清理零时长/重新编号/统计/渲染 ASS）；schema example 数值逐位复现：shift 5500/8500、fix-overlaps 3799(fixed=1)、clamp-zero 5040/9040(fixed=2)、insert (9000,10500,index=1)、merge extra.index=0 speaker 异清、split tail 保 speaker、stats 映射 count→nCues/chars→totalChars/zero→tooShort、render-ass `extra.ass` 与引擎逐字节相等 + PlayRes 1920x1080 |
| 错误口径 | 3 | set-boundary 压短（start/end）+ split 太近 → `boundary-too-short`（message 含 40ms）；cue 结构非法（负 startMs / speaker 非串 / 多余字段）→ `invalid-cues`；空选中三连（无重叠 fix-overlaps「没有需要修复的重叠」逐字 / shift 越界「没有可平移的条目」/ 无零长 clamp-zero「没有零时长的条目」）→ 成功 changed:false + result 无 extra |
| 导出 | 2 | export-srt split：三轨 `<基名>-说话人1/-说话人2/-无归属.srt`、出场顺序且无归属恒最后、nCues=[2,1,1]、前缀拼回、轨内重编号、bytes 字段核对；export-ass：恒 UTF-8+LF 无 BOM（无 0x0D、首字节 `[`）、PlayResX/Y 1920/1080、speaker 写 Name 列（Spk1）、meta 的 CRLF/BOM 被忽略 |
| save 细节 | 2 | .bak 首次覆盖（`.bak` 字节==改写前）/ 二次不覆盖 / 新文件无 .bak；persistStyle 原子写 `<隔离数据根>/data/subtitle_style.json` + 下次 load 生效（D8，真实样式文件零接触） |
| waveform | 3 | 有音轨（lavfi）：hasAudio:true、峰值 0..255 整数、1s@200pps ≈200 峰、durationSec 合理、progress(scope=edit) 事件存在、二次调用缓存命中峰值一致、缓存目录落点 `<数据根>/data/waveform_cache` 有 .bin；无音轨（lavfi video-only）：成功 `hasAudio:false + peaks:[] + sampleCount:0 + durationSec:0`（D9 冻结）；媒体缺失 → not-found |
| 协议 | 2 | stdout trim 后恰好一个 JSON 信封（键集冻结 7 键、version/requestId/op/ok/status/error 逐项）；stderr 全 NDJSON（log/progress）、scope 恒 edit、seq 严格递增、requestId 逐条匹配、ts 存在、skipped warn 文案逐字；未知 action「action 类型未知」/ params 未知字段 / params 携带 timeoutMs / 未知 op → invalid-request（result null、op 回显） |
| schema | 1 | 5 个信封（LoadSuccess/SaveSuccess/TransformSuccess/WaveformSuccess/ErrorEnvelope）+ LogEvent + ProgressEvent 对照 `contracts/editor-service.schema.json`，Python jsonschema Draft2020-12 子进程校验全过 |
| 隔离负例 | 1 | 真实学习库/真实样式文件指纹与模块加载时基线一致（另做套件前后外部对照，见 §4）；HARNESS_DATA_ROOT 不指向 Python 工程根 |

运行时长 ~52s（每用例一次 Python 子进程冷启动，符合一次一进程协议）。

## 3. 字节级实证（ADR-0003 §9.1 口径）

夹具 = 3 cue（1 号无归属 / 2 号 `[说话人1] ` 前缀 / 3 号无归属），引擎 `SubtitleDoc.dump()` 规范形：

| 变体 | 原文件 | 保存后 | Buffer.equals | meta |
| --- | --- | --- | --- | --- |
| utf8-crlf | 152 B | 152 B | **true** | encoding=utf-8 / newline="\r\n" / hasBom=false |
| utf8-bom-crlf | 155 B（含 3B BOM） | 155 B | **true** | encoding=utf-8-sig / hasBom=true |
| utf8-lf | 141 B | 141 B | **true** | encoding=utf-8 / newline="\n" |
| gb18030-crlf | 148 B（gb18030 字节） | 152 B（UTF-8 字节） | false（照实记录） | 内容级等价：load cues ≡ 夹具；产物 == 规范 UTF-8 CRLF 字节 |

所有变体另过 `assertTimelineUnchanged`（BOM/EOL/cue 数/序号/时间轴零漂移）。首次 save `bakCreated=true`（`.bak` 为改写前原字节），二次 `false`。

## 4. 隔离负例（真实库零写入）

套件前后外部对照（非测试内断言，双保险）：

| 文件 | SHA256 | size | mtime_ns | 前后 |
| --- | --- | --- | --- | --- |
| `视频工具箱/subtitle_learned_kb.json` | `3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C` | 2224530 | 1795839878258491000 | **一致**（且与 P1 报告基线逐位一致） |
| `视频工具箱/data/subtitle_style.json` | `38D4E223E3F9C602F725C1D684045929EBC5F6088DB97E3B468720EE3BB8DB7A` | 412 | 1791168597597239600 | **一致** |

指纹快照：`docs/round7/logs/editor-e2e-fingerprint-before.json` / `-after.json`。测试进程内（每个用例）的全部持久化（字幕文件、.bak、样式、波形缓存）都落在 `os.tmpdir()`/HARNESS_DATA_ROOT。

## 5. 回归

| 套件 | 结果 |
| --- | --- |
| `test:subtitle:python`（harness import 无污染确认） | **8/8 全绿** |
| `tools/editor/editor-service.test.ts`（P2 fake 单测，未改动） | 15/15 全绿 |

## 6. 日志

- `docs/round7/logs/editor-e2e-python-20261128-1759.log`：31 用例全量输出（31 pass / 0 fail）。
- `docs/round7/logs/editor-e2e-regression-subtitle-python-20261128.log`：test:subtitle:python 回归（8 pass）。
- `docs/round7/logs/editor-e2e-fingerprint-before.json` / `editor-e2e-fingerprint-after.json`：隔离指纹快照。

## 7. 偏差与 P7 交接注意点（照实记录）

1. **skippedLines 引擎口径**：常规 3-cue SRT load 返回 `skippedLines=3`（引擎把序号行计入 skipped，P1 偏差 1 复现）；测试按引擎口径断言，并断言 warn 文案「跳过 3 行无法解析的条目」逐字。UI 展示前建议换算 `skipped - nCues` 或改用 `stats.nCues`。
2. **gb18030 非字节级**：引擎「写出统一 UTF-8」语义冻结，gb18030 round-trip 按内容级验收（P1 偏差 2 复现），字节级等式只对 UTF-8±BOM 成立。
3. **waveform peaks 为 0..255 整数**（非 schema description 字面的 0..1 归一浮点；P1 报告 §8.4 已记录）：`Number.isInteger && 0<=p<=255` 口径断言通过，schema `type:number` 不冲突。
4. **transform 失败信封 rc=1**：invalid-request / boundary-too-short / invalid-cues / not-found 进程码均为 1，`result:null`；与 P2 fake 单测的 runner 口径一致。
5. **merge 返回 `extra.index`、split 无 extra**（P1 偏差 8 复现）；renumber 乱序时 `changed:true`、`extra.fixed` 恒等于条数。
6. **未挂 package.json**：运行命令 `node --import tsx --test tools/editor/python.test.ts`（照 `test:subtitle:python` 运行器）；建议 P7 以 `test:editor:python` 名挂接。
7. `validateSchemaInstances` 依赖便携 Python 自带 `jsonschema 4.26.0`（已在环境实测存在；缺失时该桥直接抛错，用例会显式红）。
