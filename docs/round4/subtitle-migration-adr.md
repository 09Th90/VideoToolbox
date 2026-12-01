# ADR-0001：I3 字幕服务化契约与旧行为迁移

- 状态：**接受（Accepted）/ 冻结**
- 日期：2026-11-27
- 范围：视频工具箱-TypeScript 的 I3 字幕服务边界；不改生产 `src`、不删除 TS 旧引擎、不执行真实翻译/ASR/AI 校准。
- 契约：`contracts/subtitle-service.schema.json`、`contracts/settings-service.schema.json`
- 旧 DTO 表：`docs/round4/legacy-dto-mapping.md`
- U-07 迁移契约：`docs/round4/calib-settings-migration.md`
- 证据：`docs/round4/probes/`（`probe-results.json`、`contract-validation.json`、`settings-calib-validation.json`、`calib-migration-validation.json`）

---

## 1. 背景与问题

当前 TS 的 `calib:run`、`translate:run`、`transcribe:run` 仍由主进程直接执行 TS 引擎：

- `src/main/services/calibrate.ts`：机械替换、报告、`uniquePath`、AI 前置。
- `src/main/services/calib-ai.ts`：逐块请求 AI、写回机械产物、拼旧 AI 报告。
- `src/main/services/translate.ts`：Bing/Google/DeepLx/DeepL 官方四种实现，写“单译文”SRT，失败 cue 写 `ERROR`。
- `src/main/ipc/features/transcribe.ts`：批处理、每文件 `uniquePath`、`activeCues` 取最后成功 job。

Python 源工程已有权威实现：`calib_core`、`features/_api/commands/{calibrate,translate,transcribe,compose}.py`、`features/calibrate/calib_ai_agent.py`、`engine_asr_data.py`、`features/translate/engine_translate.py`。I3 要把这些能力收口为一个**无 Qt 的内部 JSON 服务**，TS 只保留 IPC 适配、旧 DTO 还原与 UI 事件转发。

关键目标不是“功能等价”，而是**语义可判定**：每个操作成功/失败/部分成功/超时是什么、输出到底写到哪里、报告是什么格式、旧字段如何还原。否则 R4 实现会在细节上各自猜一套。

---

## 2. 约束（不可协商）

1. 旧 12 个 IPC 通道的键名、args tuple、返回对象形状不改；新增 `compose:run` 后总 20。
2. 不修改生产 `src`；不删除 TS 旧引擎；本 ADR 只冻结契约。
3. 不执行真实网络翻译、ASR、AI 校准。真实引擎探测只写临时目录，`VT_DATA_ROOT` 指向临时数据根，`VT_NO_CALIB_SYNC=1`。
4. Python 翻译产物是权威；禁止为保留旧 `111` 等数字去改 Python。
5. ASR/AI 配置读 Python 设置；请求只允许白名单非敏感覆盖。
6. DeepL 官方只由 R4-01 在 Python 翻译器注册表补适配；内部服务不得回退 TS `deeplTranslate`。
7. DeepL 草稿密钥只允许随 stdin 单向进入；不得出现在 argv/env/配置文件/日志/响应。
8. U-07 已选 A：AI 校准六个旋钮迁 Python 设置；`CalibrateAiParams` 不新增 `blockSize` 等字段；`config:set` 不再接受 `calib` 分区。

---

## 3. 决策总览

| 编号 | 决策 | 结果 |
|---|---|---|
| D1 | 内部服务边界 | 五个 op：`calibrate`、`calibrate-ai`、`translate`、`transcribe`、`compose`；一次调用一个进程 |
| D2 | 协议 | stdin 一个 UTF-8 JSON 请求；stdout 恰好一个响应 JSON；stderr NDJSON 日志/进度 |
| D3 | 状态 | `ok / partial / failed / timeout / canceled`；`partial` 只用于 translate/transcribe |
| D4 | 模式 | 旧键经 `normalize_mode` 归一；旧 UI 12 项清单不扩张；`zel` 保留兼容 |
| D5 | 机械校准 | 服务返回 `rows/hits`，`changes=rows.length`；不得用 Python CLI 的 111 |
| D6 | 翻译 | Python 双语 SRT 为权威；服务返回 `segments`，旧 `cues` 由 segments 映射 |
| D7 | 默认输出 | 旧三通道覆盖 Python `agent_out` 默认，保持旧路径 + `uniquePath` |
| D8 | AI 再次校准 | `round>1` 必须 `resumeFrom=src`、`out=src`、`overwrite`；同路径临时副本 + 原子替换 |
| D9 | ASR | 批请求由适配层循环单文件；ASR 配置读 Python 设置，仅 `language` 可覆盖 |
| D10 | 合成 | 新 `compose:run`；`mkv` 必须 `.mkv`；失败半成品标 `partialOutput` |
| D11 | 密钥 | `config:get` 三密钥一律空串；`config:set` 非空 DeepL 拒绝、空串保留；DeepL 草稿只 stdin |
| D12 | DeepL | R4-01 在 Python 注册表补 `deepl`；补之前返回 `engine-unavailable`，无 TS 回退 |
| D13 | 超时 | 各 op 有默认硬超时/心跳；超时由 supervisor 杀进程树并合成 `status=timeout` |
| D14 | AI 校准旋钮（U-07=A） | `calib_chunk_cues` 等六字段唯一真源在 Python 设置；旧 `config.calib` 只做一次性迁移源/历史快照；`CalibrateAiParams` 不增加旋钮字段 |

---

## 4. 服务协议（D2）

### 4.1 进程模型

- **每次操作一个 Python 子进程**：调用方写入一个请求 JSON 到 stdin，关闭 stdin；进程处理完写出一个响应 JSON 到 stdout 后退出。
- 不设长驻 daemon、不跨请求缓存密钥、不共享状态；`requestId` 只用于本次日志关联。
- 退出码不作为业务语义唯一依据：以 stdout 响应信封为准；若进程被杀/未写出响应，supervisor 合成 `timeout`/`internal` 信封。

### 4.2 请求信封

```json
{
  "version": "1.0.0",
  "requestId": "req-...",
  "op": "calibrate | calibrate-ai | translate | transcribe | compose",
  "params": { ... }
}
```

- `requestId` 由 TS 适配层生成（建议 `crypto.randomUUID()`），只允许 `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`。
- `version` 固定 `1.0.0`；不兼容变更必须升版本，不得静默改字段含义。
- `params` 的字段由 schema 的 `$defs/{Calibrate,CalibrateAi,Translate,Transcribe,Compose}Params` 冻结；`additionalProperties:false`。

### 4.3 响应信封

成功/部分成功：

```json
{
  "version": "1.0.0",
  "requestId": "req-...",
  "op": "translate",
  "ok": false,
  "status": "partial",
  "error": {
    "code": "partial",
    "message": "1 条 cue 未译出，文件已写出。",
    "detail": null,
    "retryable": false
  },
  "result": { ... }
}
```

失败/超时/取消：

```json
{
  "version": "1.0.0",
  "requestId": "req-...",
  "op": "compose",
  "ok": false,
  "status": "timeout",
  "error": {
    "code": "timeout",
    "message": "字幕合成超过超时上限，已终止。",
    "detail": null,
    "retryable": true,
    "partialOutput": true
  },
  "result": null
}
```

语义：

- `ok=true` 仅当 `status=ok`。
- `partial`：`ok=false` 但 `result` 非空；translate/transcribe 专用。**旧适配层对 translate 的 partial 映射为旧 `ok=true`；对 transcribe 的 partial 映射为旧 `ok=false`。**
- `failed`：没有可用结果；`result=null`。
- `timeout`/`canceled`：没有正常结果；`result=null`；`partialOutput` 表示输出文件可能已落盘。
- `error` 在成功时为 `null`；partial 时为 `PartialWarning`（`code:"partial"`）。
- `error.detail` 与 `message` 必须已脱敏；不得出现 DeepL 草稿密钥、AI/ASR 密钥。

### 4.4 错误码（冻结）

| code | 语义 | 典型触发 |
|---|---|---|
| `invalid-request` | 请求结构/条件不满足 | 未知 op、round>1 缺 resumeFrom、mkv 缺 `.mkv` |
| `not-found` | 输入文件不存在 | src/video/sub/audio 缺失 |
| `unreadable` | 存在但不可读 | 权限、路径是目录 |
| `parse-error` | 字幕/媒体解析失败 | SRT 无 cue、编码坏 |
| `settings-not-ready` | Python 设置/ASR 未就绪 | ASR 配置缺失 |
| `ai-not-configured` | AI 设置未启用/无密钥 | AI 校准前置 |
| `engine-unavailable` | Python 注册表没有该引擎 | DeepL 官方未适配 |
| `secret-missing` | 需要草稿密钥但没给 | engine=deepl 且 secret 空 |
| `unsupported-override` | 请求了 Python 不支持的覆盖 | 自定义 DeepLx 端点、旧 per-run ASR 参数 |
| `output-exists` | fail-if-exists 命中 | outputPolicy=fail-if-exists |
| `output-conflict` | 输出与源同路径/不可写/目录冲突 | out==src、父目录不可写 |
| `invalid-output` | 输出扩展名/路径不合法 | mode=mkv 但 out=.mp4 |
| `response-too-large` | 单条响应 JSON 超过 32 MiB | 超大 rows/segments；不得截断 |
| `engine-error` | Python/ffmpeg 执行失败 | 转录失败、合成失败 |
| `timeout` | 超过超时 | supervisor 杀进程 |
| `canceled` | 调用方取消 | 用户取消（未来） |
| `internal` | 未分类异常 | 未捕获异常 |

### 4.5 日志与进度（stderr NDJSON）

stdout 只允许最终响应；**任何引擎导入 banner、`print`、ffmpeg 输出都必须转到 stderr 事件或丢弃**。探测已发现 `calib_core` 导入时会向 stdout 打印“片源自适应…”；服务 wrapper 必须在导入前接管 stdout，否则响应 JSON 被污染。

每行一个 JSON：

```json
{"type":"log","requestId":"req-1","seq":1,"ts":"2026-11-27T19:30:00+08:00","level":"info","scope":"translate","message":"3 条 cue → 3 块"}
{"type":"progress","requestId":"req-1","seq":2,"ts":"2026-11-27T19:30:01+08:00","scope":"transcribe","label":"转录","current":1,"total":2,"pct":50}
```

规则：

- `seq` 从 1 单调递增；`ts` 为带时区 ISO-8601。
- `scope` 为服务 op（`calibrate`/`calibrate-ai`/`translate`/`transcribe`/`compose`）。
- `level`：`dim/info/ok/warn/err/think`；旧 `LogLevel` 没有 `think`，适配层把 `think` 映射为 `info`（AI 思考链仍可见）。
- 进度 `pct` 0–100；`current<=total`；长任务至少每 **30s** 发一次心跳 progress/log，供 supervisor 判定存活。
- **响应 JSON 独立上限 32 MiB**（单条 stdout 响应，含 `result`/`error`；不含 stderr 日志）：服务写出前序列化计量，超限返回 `error.code=response-too-large`，不得截断 JSON；日志可丢弃/限流，不影响响应上限。
- 所有消息先过密钥脱敏；`error.detail` 同样。

### 4.6 超时、取消、半成品（D13）

| op | 默认 `timeoutMs` | 说明 |
|---|---:|---|
| `calibrate` | 300000（5 分钟） | 机械校准；超时通常意味着输入异常/磁盘挂起 |
| `calibrate-ai` | 0（不设硬上限） | AI 多轮可能很长；靠 30s 心跳 + 180s idle 判定 |
| `translate` | 1800000（30 分钟） | 大字幕/限速服务；可用请求覆盖 |
| `transcribe` | 0（不设硬上限） | 长音频；靠心跳/进度 |
| `compose` | 0（不设硬上限） | 硬烧/大视频可能很久；靠心跳 |

- `timeoutMs=0` 只允许长任务；`>0` 为硬截止；上限 24h（schema 已限制）。
- supervisor 另设 **idleTimeout=180000ms**：连续 180s 没有 log/progress/response，判定卡死，杀进程树并合成 `status=timeout`。30s 心跳是存活前提；AI 思考链事件也算心跳。
- **Windows 进程树终止**：必须使用 Job Object（`TerminateJobObject`/关闭 job 句柄）或等价 API 递归终止，覆盖 python 子进程、ffmpeg、模型 worker；禁止只杀父进程留下孤儿。非 Windows 用 process group + signal。终止后等待回收并清理 stdout 管道，避免僵尸进程。
- 超时/取消后：若输出文件存在，`error.partialOutput=true`；适配层必须清理或显式标记，**不得返回旧 `ok:true`**。
- 旧 12 原无超时；这是新增保护，属于已接受的行为变化（长任务需要心跳/进度，不能静默假死）。

---

## 5. 五类操作的请求/成功/失败/日志/超时

> 字段级定义以 `contracts/subtitle-service.schema.json` 为准；本节冻结业务语义。

### 5.1 `calibrate`（机械校准）

请求核心：`src`、`mode`、`fixEn`、`statsOnly`、`out`、`report`、`outputPolicy`、`timeoutMs`。

成功 result：

- `modeInput` = 旧键原值；`modeKey` = `normalize_mode` 结果。
- `statsOnly=false`：`output` 必填、`report` 可空；`changes = rows.length`；`hits` 对象；`rows` 数组；`seconds` number。
- `statsOnly=true`：`output=null`、`report=null`；仍返回 `rows/hits/changes`；不写任何文件。
- `report` 省略时自动 `<out stem>.md`；`report:null` 不生成；`statsOnly` 强制 null。

失败：`not-found/unreadable/parse-error/output-exists/output-conflict/engine-error/timeout/canceled/internal`。旧 `userError` 仅 `not-found` 映射 true。

日志：开始、模式、输入、输出、hits、完成；`scope=calibrate`；进度可选（机械通常无分块进度）。

### 5.2 `calibrate-ai`（AI 复校）

请求核心：`src`、`mode`、`round`、`resumeFrom`、`out`、`report`、`outputPolicy`、`fixEn`、`style`、`prevChanges`、`title`、`mediaPath`、`taskInstruction`、`timeoutMs`。

成功 result：

- `output` 必填；`report` 可空；`round`；`scriptChanges`；`aiChanges`；`rejected`；`accepted`；`rejectedItems`；`seconds`；`resumedFrom`。
- `round=1`：`resumeFrom=null`，`outputPolicy=unique`。
- `round>1`：`resumeFrom` 必填，`out` 必填且通常等于 `resumeFrom`，`outputPolicy=overwrite`。
- Python `script_changes` 是机械基线改动数；round>1 用 `resumeFrom` 跳过基线时通常为 0。
- Python `resumed_from` 为空串时，服务响应 `resumedFrom=null`；round>1 成功必须有值，round=1 为 null。
- **U-07=A**：`CalibrateAiParams` 不接受 `blockSize/blockChars/thinking/webEnabled/effort`；这六个旋钮只从 Python 设置读取。`style` 虽保留为内部显式字段，旧 `calib:run` **默认不传**（`null`），由 Python `calib_style` 读取；只有内部诊断/重放可显式传。
- 旧 `config.calib` 的六字段是迁移源/历史快照，不是运行时真源；服务不得在每次 AI 调用时读取 TS `config.calib`。

失败：`ai-not-configured/settings-not-ready/invalid-request/engine-error/timeout/canceled/internal`；AI 失败但已写出部分产物时 `partialOutput=true`。

日志：机械阶段、AI 块进度、思考链、采纳/拒绝、报告路径；`scope=calibrate-ai`。

### 5.3 `translate`

请求核心：`src`、`out`、`target`、`engine`、`threads`、`batch`、`deeplPro`、`deeplxEndpoint`、`secret{deeplKey}`、`outputPolicy`、`timeoutMs`。

成功 result：`output`、`target`、`engine`、`total`、`errors`、`failedChunks`、`segments[]`。`segments` 每项 `no/startMs/endMs/source/translated`；`translated=null` 表示该 cue 未译出。

partial：文件已写出；`errors>0`；`status=partial`；`ok=false`。旧 DTO 映射为 `ok=true`（见 DTO §4.2）。

失败：`not-found/parse-error/engine-unavailable/secret-missing/unsupported-override/engine-error/timeout/canceled/internal`。

日志：引擎/目标/线程、块完成、失败块；`scope=translate`。

### 5.4 `transcribe`

请求核心：`files[{src,out?}]`、`language`、`outputPolicy`、`timeoutMs`。**不接受** `mode/model/baseUrl/key/prompt/protocol/smartSplit/wordTimestamps/localModel/localModelDir`。

成功 result：`total`、`failed`、`jobs[]`、`active`。`active` 是最后一个成功 job（不是第一个）；`jobs` 按输入顺序。

partial：`failed>0`，`status=partial`，`ok=false`，`jobs` 完整；旧 DTO `ok=false`。

失败：整批前置 `settings-not-ready`；单文件 `not-found/engine-error`；超时/取消。

日志：每文件开始/完成/失败；批进度；`scope=transcribe`。`language` 覆盖日志必须出现。

### 5.5 `compose`

请求核心：`video`、`sub`、`audio`、`mode`、`out`、`outputPolicy`、`timeoutMs`。

成功 result：`output`、`video`、`subtitle`、`audio`、`mode`、`container`。`audio` 非空时 `mode` 固定 `merge`；否则回显请求 mode。

失败：`not-found/invalid-output/output-exists/output-conflict/engine-error/timeout/canceled/internal`；半成品 `partialOutput=true`。

日志：开始、merge/soft/burn 分支、ffmpeg 完成/失败；`scope=compose`。

---

## 6. 旧模式映射（D4）

实测 `calib_core.data.modes.normalize_mode`：

| 旧键 | Python `modeKey` | 旧 UI 标签（`calib-data.ts`） |
|---|---|---|
| `bi` | `bi` | 中英双语（默认） |
| `ja` | `wuwa-ja` | 日语原声·鸣潮 |
| `jpe` | `endo-ja` | 日语原声·终末地 |
| `ko` | `wuwa-ko` | 韩语原声·鸣潮 |
| `ak` | `ak` | 明日方舟 |
| `akko` | `ak-ko` | 明日方舟·韩语 |
| `endo` | `endo` | 终末地 |
| `zho` | `zho` | 中文行专属 |
| `pgr` | `pgr` | 战双帕弥什 |
| `pgren` | `pgr-en` | 战双英文原声 |
| `wwoc` | `wwoc` | 综合手游 OST |
| `react` | `react` | 音乐点评 |
| `zel` | `zel` | 塞尔达传说（旧 `CalibMode` 有，UI 未列） |

- 服务接受旧键与 Python 新子键；`modeInput` 原样回传，`modeKey` 归一。
- 旧 `calib:modes` 仍只返回 12 项（不含 `zel`）；不主动扩张旧 UI，避免改变下拉框。
- Python 别名 `japanese→wuwa-ja`、`korean→wuwa-ko`、`arknights→ak`、`endobi→endo-bi`、`endoko→endo-ko`、`pgrja→pgr-ja` 也由 `normalize_mode` 接受；旧 UI 不暴露。
- 未知键 → `invalid-request`（不要静默 fallback 到 `bi`）。

---

## 7. 默认输出、唯一文件名、报告、statsOnly、resume（D5/D7/D8）

### 7.1 默认输出

| op | 旧 TS 默认 | Python 原生默认 | 冻结的服务默认 |
|---|---|---|---|
| `calibrate` | `<src dir>/<stem>.calib.srt`，unique | CLI 无 out = statsOnly；引擎可给 out | 旧路径 + unique；`statsOnly` 才不写 |
| `calibrate-ai` | `<src stem>.calib.srt`，round>1 同路径覆盖 | `<src stem>.calib.srt`（out 缺省） | 旧路径；round>1 必须显式 `out=resumeFrom` |
| `translate` | `<src dir>/<stem>.<targetSuffix>.srt`，unique | `agent_out/<stem>.zh.srt` | 旧路径 + unique；显式 out 用 overwrite |
| `transcribe` | `<src dir>/<stem>.srt`，逐文件 unique | `agent_out/<stem>.srt`，直接写 | 旧路径 + 预解析 unique |
| `compose` | 无旧行为 | `agent_out/<timestamp>/<video stem>.composed.mp4` | 同 Python；mkv 用 `.mkv`；显式 out 默认 unique |

`targetSuffix` 五语言映射见 DTO §4.1；未知 target 用 `target`（旧 `|| 'target'`）。

### 7.2 `uniquePath` 精确语义

旧 `src/main/services/calibrate.ts`：

```ts
if (!fs.existsSync(target)) return target
const ext = path.extname(target)
const stem = target.slice(0, target.length - ext.length)
let n = 2
while (fs.existsSync(stem + '(' + n + ')' + ext)) n++
return stem + '(' + n + ')' + ext
```

冻结：`stem(2).ext`、`stem(3).ext`…；无空格；大小写沿用文件系统（Windows 不区分）；服务必须在调用 Python 前解析，不能依赖 Python 覆盖。

### 7.3 报告格式

**机械校准报告**：TS 与 Python 均为 Markdown 表格：

```
# 字幕校准对照报告

序号 | 原文中文(机翻) | 校准后中文 | 参考行
--- | --- | --- | ---
`1` | ... | **...** | ...
```

探测 fixture：`lineCount=112`，`dataRows=108`，前四行固定；`changes` 应为 `108`。Python CLI 信封当前给 `111 = 112 - 1`，**不得作为契约值**；服务必须用 `calib_core.engine.process` 的 `rows` 长度。

**AI 报告**：

- 旧 TS：`# 字幕校准对照报告（AI 第 N 轮）`，机械段 + 采纳/拒绝段。
- Python：`# AI 校准报告（第 N 轮）`，元数据 + 采纳/拒绝/体检等。
- 裁决：**内容以 Python 为权威**；旧 `CalibRunResult.report` 只是路径字符串，UI 不解析内容。路径保持旧 `<out stem>.md`（不是 Python 原生 `.ai.md`）；`report=null` 不生成。
- **抑制报告的落地方式**：Python `calib_ai_agent.calibrate(report=None)` 会默认生成 `<out stem>.ai.md` 且无“关闭”参数；服务对 `report=null` 必须传一个临时 sink 路径并在成功后删除，或删除默认 `.ai.md`，响应仍为 `report=null`。对旧 `report !== false`，服务显式传 `<out stem>.md`，不要依赖 Python 默认 `.ai.md`。

### 7.4 `statsOnly`

- 旧 `runCalibrate`：`statsOnly=true` 时 `out=""`、`report=""`，但仍执行 `processBuffer` 并返回 `changes/hits/rows`。
- 服务：`statsOnly=true` 时 `out=null`、`report=null`，仍返回 `rows/hits/changes`；不写文件。
- Python CLI 不支持结构化 rows/hits，且 `changes` 多 3；服务必须包一层 `calib_core.engine.process`，不能直接透传 CLI 信封。

### 7.5 AI 再次校准（`resume_from`）

旧 TS `calibAgain()`：

```ts
runCalib(calibRound + 1, { src: lastCalib.out, out: lastCalib.out })
```

`runCalibrate` 在 `round>1` 时 `overwrite=true`，所以是**同一路径原地更新**，不是新一轮新文件。

冻结映射：

| 旧情况 | 内部请求 |
|---|---|
| `round=1` | `round=1`，`resumeFrom=null`，`out` 缺省走 `<src stem>.calib.srt`，`outputPolicy=unique` |
| `round>1` | `round=n`，`resumeFrom=options.src`（通常上一轮 out），`out=options.out || options.src`，`outputPolicy=overwrite` |
| `resumeFrom==out` | 服务先复制到临时文件读取，成功后原子替换；禁止原地截断 |
| `prevChanges` | 旧 IPC 没有；适配层传 `[]` 并在日志标 `prevChanges-missing`；Python `prev_changes` 期望 `[(no,old,new)]`，服务把对象转 tuple |
| `style` | 旧 `config.calib.style`（`term/rewrite`）可显式传；不传则 Python 读设置；`term-locked` 由 Python 归一为 term |

旧 IPC 没有 `prevChanges`，会削弱 Python 的“不得回退上一轮已采纳改动”保护；这是**已接受但需后续补**的差异（见 §10 U-05）。

---

## 8. 翻译权威差异（D6）

| 维度 | 旧 TS | Python | 裁决 |
|---|---|---|---|
| 文件布局 | 单译文 SRT | `ORIGINAL_ON_TOP` 双语：原文在上、译文在下 | Python 权威；旧文件内容改变 |
| 失败 cue | 写 `ERROR` | 只保留原文 | 不写 `ERROR`；用 `segments.translated=null` |
| 部分失败 | `ok=true`，`errors>0` | `ok=false`，文件仍写出 | 内部 `partial`；旧 DTO 映射 `ok=true` |
| 全部失败 | `ok=true`，全 `ERROR` | `ok=false`，文件只含原文 | 旧 DTO 仍 `ok=true`；`errors=total` |
| `cues` 来源 | 内存 `Cue[]` | 必须返回 `segments` | 禁止拆双语 SRT 还原 |
| `errors` | `ERROR` 计数 | `translated=null` 计数 | 语义等价 |

**探测证据**：正常 3 cue 输出为 `第一句\n译:第一句`；partial 第 2 cue 只有 `第二句`。把双语文件重新 `ASRData.from_subtitle_file()` 后，cue 的 `text` 变成 `"第一句\n译:第一句"`、`translated_text` 空，证明“拆文件还原”不可靠。

禁止为保留旧 `111` 或旧单译文格式修改 Python；`111` 是校准 CLI 的信封 bug，与翻译无关。

---

## 9. 密钥收口与 `config:get`（D11）

### 9.1 现状风险

- `config:get` 返回完整 `AppConfig`，带出 `ai.key`、`asr.key`、`translate.deeplKey` 明文。
- `config:set` 已拒绝 `ai/asr/dirs`（`SETTINGS_OWNED_CONFIG_SECTIONS`），但 `translate.deeplKey` 仍可写。
- `config:set` 的 `deepMerge` 会把空 `deeplKey` 覆盖旧值。
- `TranslatePane` 用 `config.translate.deeplKey` 初始化输入框，`save({translate:{...config.translate,...tlOptions}})` 会把 key 写回；`TranslateSection` 保存也展开旧 translate。
- AI/ASR 已走 `settings:*`，但 `config:get` 仍可能带旧值，渲染层可能误用。

### 9.2 冻结方案

| 字段 | `config:get` | `config:set` | 其他写入路径 |
|---|---|---|---|
| `ai.key` | 一律 `""` | `ai` 分区整体拒绝（`settings-owned-section`） | `settings:patch`（stdin） |
| `asr.key` | 一律 `""` | `asr` 分区整体拒绝 | `settings:patch`（stdin） |
| `translate.deeplKey` | 一律 `""` | 非空 → 抛 `secret-not-writable`；空/缺省 → **保留**原值，禁止 `deepMerge` 清空 | `translate` 请求 `secret.deeplKey`（stdin，一次性）；不持久化 |
| `calib.*` | 原样（历史快照） | `calib` 分区整体拒绝（`settings-owned-section`） | `settings:patch` 的 `calib` 段（stdin） |

实现要求（R4）：

1. 新增 `getRedactedConfig()` 仅供 `config:get` / `config:set` 返回；内部 `getConfig()` 保留真实密钥，供旧 AI/DeepL 运行路径使用。
2. `config:set` 在 `updateConfig` 前剥离 `translate.deeplKey`：
   - 非空 → 抛 `SecretNotWritableError`（`code:"secret-not-writable"`，`field:"translate.deeplKey"`），不写盘。
   - 空/缺省 → 从 patch 中删除该键，保留磁盘旧值；其他 translate 字段正常合并。
3. `config:set` 返回 redacted `AppConfig`；不得回显真实密钥。
4. 旧 DeepL 密钥只留在主进程内存/旧 config 文件；`translate` 适配层组装请求时放入 `secret.deeplKey`，随 stdin 进入 Python；不进入 argv/env/日志/响应。
5. 渲染层只持有用户输入的一次性草稿；`TranslatePane` 保存不得写 key；需要“已配置”提示时由主进程提供只读布尔（不在 `AppConfig` 增加明文字段）或由运行错误提示。
6. `settings:patch` 继续承担 AI/ASR 密钥写入与 redaction；DeepL 暂不加入 `settings:patch` 的持久化，R4-01 再决定安全存储。
7. 启动迁移：若旧 config 有 `translate.deeplKey`，迁移到安全存储后清空旧字段；迁移日志必须脱敏。

### 9.3 为什么不能只在前端隐藏

- 渲染层仍可通过旧 `config:get` 拿到 key；只改 UI 不是收口。
- `config:set` 仍能把 key 写回磁盘；只改读取不是收口。
- 因此必须同时冻结 **读 redaction + 写闸门 + 空串保留 + stdin 单向** 四件事。

### 9.4 已知过渡影响

- `config:get` 的 `deeplKey=""` 会使旧 `TranslatePane` 输入框为空；已存 key 仍可用于运行（主进程 fallback），但用户看不到“已配置”。
- 旧保存逻辑若把空 key 写回，必须靠“空串=保留”避免误清；若用户输入新 key 后保存，会得到 `secret-not-writable`，UI 必须改为“仅运行不保存”。
- 这是 R4 UI 任务；本轮只冻结后端语义。

### 9.5 `calib` 分区所有权（U-07=A）

- `config:get` 形状不变：仍返回旧 `AppConfig.calib`（`blockSize/blockChars/style/thinking/webEnabled/effort`），只作为历史快照；渲染层不得用它驱动新 AI 校准。
- `config:set` 把 `calib` 加入 `SETTINGS_OWNED_CONFIG_SECTIONS`，整个分区拒绝（`settings-owned-section`）；旧 `CalibSection` 的 `config.save({calib})` 必须改为只读快照或 `settings:patch`。
- 唯一可写入口是 `settings:patch` 的 `calib` 段；Python `ai_config.json` 六键为唯一真源。
- 设置基线（owner 口径）：**4 组 / 21 字段 / 10 卡**；相对 Round 2 的 3 组/15 字段/9 卡，增量 +1 组/+6 字段/+1 卡正是 U-07 预期增量。`dataRoot` 是独立顶层，不重复计组；旧 `CalibSection` 保留为只读历史快照，按 owner 口径计 10 卡。
- 一次性迁移的字段映射、缺省补值、已有值不覆盖、marker 失败重试、无密钥迁移，见 `docs/round4/calib-settings-migration.md`；**Open 项清零**。

---

## 10. DeepL 与 R4-01（D12）

### 10.1 现状

- TS `translate.ts` 独有 `deeplTranslate`：
  - `host = deeplPro ? https://api.deepl.com : https://api-free.deepl.com`
  - `POST /v2/translate`
  - form body `auth_key`、`target_lang`、`text`
- Python `features/translate/engine_translate.py` 的 `TRANSLATOR_PROBES` 只有：
  - `微软翻译` → `BingTranslator`
  - `谷歌翻译` → `GoogleTranslator`
  - `DeepLx 翻译` → `DeepLxTranslator`
  - `_BY_CODE`: `bing/google/deeplx`
- 没有 `deepl`，也没有官方 `auth_key` 实现。

### 10.2 裁决

1. `translate` 的 `engine` 枚举保留 `deepl`；请求 `secret.deeplKey` 必填（schema 条件）。
2. R4-01 必须在 Python 注册表新增 `deepl` → `DeepLTranslator`（名称可调），实现 free/pro host、`auth_key` form、`target_lang`、`text`、超时/错误映射；`deeplPro` 决定 host。
3. 注册前，服务遇到 `engine=deepl` 返回 `engine-unavailable`，**禁止回退 TS `deeplTranslate`**，禁止静默改用 Bing/DeepLx。
4. TS `deeplTranslate` 在 R4-01 验证通过后删除；本轮不删。
5. `secret.deeplKey` 只经 stdin；Python 不得把 key 写入日志/异常/响应；错误消息统一“检查 Key/套餐档位”，不拼接 key。
6. `deeplxEndpoint` 是另一个缺口：旧默认 `http://127.0.0.1:1188`，Python `DeepLxTranslator.endpoint` 固定 `https://api.deeplx.org/translate`，且 `translate.py` 不传 endpoint。R4-01 必须同时支持 endpoint 参数或明确返回 `unsupported-override`；**不得静默改到远程端点**。在支持前，旧 DeepLx 默认本地端点会失败，这是 R4-01 的阻塞项。

---

## 11. 旧通道与总数 20（D1/D10）

- 旧 12：`config:get/set`、`ffmpeg:check`、`calib:modes`、`subtitle:pickVideos/probe/pickSrt/saveSrt/writeSrt`、`calib:run`、`translate:run`、`transcribe:run`；键名/args/返回形状不动。
- 当前 19 = 旧 12 + `settings:get/patch/test/pickDirectory` + `status:get` + `info:probe` + `dialog:pickMedia`。
- 新增 `compose:run` → 20。
- R4 实现需同步修改：
  - `IpcContract` 增加 `'compose:run'`；
  - `IPC_CHANNELS.composeRun`；
  - `FEATURE_IPC_CHANNELS.compose`；
  - `SubtitleApi.composeRun` / `PRELOAD_INVOKE_CHANNELS.composeRun`；
  - `LogScope` 增加 `'compose'`（旧 3 个 scope 不动）；
  - 契约注释 19→20。
- 旧 `calib:modes` 仍返回 12 项；不把 Python 新子键加进旧 UI。

---

## 12. 未决差异清单（不得默认由实现猜）

> 标记：**Frozen** = 本 ADR 已裁决；**Accept** = 已接受的行为变化/限制；**Open** = 需产品/owner 决策；**Blocker** = 不解决不能宣称 I3 完成。

| ID | 差异 | 现状/证据 | 裁决/状态 | 影响/owner |
|---|---|---|---|---|
| U-01 | Python 翻译文件变双语，旧文件是单译文 + `ERROR` | `translate.py` `data.save`；探测输出 | **Frozen**：Python 权威；旧 `cues` 由 segments 映射 | 读旧文件的外部消费者；R4 适配 |
| U-02 | translate partial 内部 `ok=false`，旧 `ok=true` | `translate.py` `ok = n_bad == 0` | **Frozen**：适配层 partial→旧 true | 旧 UI 仍靠 `errors` |
| U-03 | Python CLI `changes=111`，实际 rows=108 | 探测：112 行、108 数据行、`changes=111` | **Frozen**：`changes=rows.length`；不改 Python | R4 wrapper |
| U-04 | CLI 不返回 rows/hits，statsOnly 无结构化 | `calibrate.py` `_enrich`；探测 | **Frozen**：服务包 `calib_core.engine.process` | R4 wrapper |
| U-05 | 旧 IPC 无 `prevChanges`；Python 需要它防回退 | `calib_ai_agent.calibrate` 有 `prev_changes`；旧 `calib:run` 无字段 | **Accept**：适配层传 `[]` + `prevChanges-missing` 警告；后续从上次报告/会话补 | AI 多轮可能回退；R4 产品/UI |
| U-06 | AI 报告内容格式/标题不同；旧路径 `.md`，Python 原生 `.ai.md` | `calib-ai.ts` 旧标题；`calib_ai_agent._write_report` 新标题 | **Frozen**：内容 Python 权威；路径 `.md`；`.ai.md` 不用 | 外部报告解析器（代码内未发现） |
| U-07 | 旧 `config:calib` 的 `blockSize/blockChars/thinking/webEnabled/effort` 不在服务请求，也未迁入 Python 设置服务 | 原 `settings-service.schema.json` 只有 ai/asr/dirs/dataRoot；本轮新增 `calib` 六字段，TS `CalibConfig` 仍有旧快照 | **Frozen（A）**：六字段迁 Python 设置；`calib` 加入 settings-owned-section；`CalibrateAiParams` 不加旋钮字段；旧值只做一次性迁移源/历史快照 | 旧 `CalibSection` 改只读或 settings:patch；R4 设置迁移 |
| U-08 | `config:get` 三密钥明文；`TranslatePane` 把 key 写回 | `config.ts` `getConfig`；`useSubtitleWorkspace` `save` | **Frozen**：读空串、写拒绝、空串保留、stdin 草稿 | 旧 UI 保存需改；R4 UI |
| U-09 | `config:set` `deepMerge` 会用空串清 DeepL key | `config.ts` `updateConfig` | **Frozen**：空/缺省=保留；非空拒绝 | 误清风险；R4 config service |
| U-10 | DeepL 官方只在 TS 有，Python 注册表没有 | `TRANSLATOR_PROBES` 无 deepl | **Blocker**：R4-01 补 Python 适配；之前 `engine-unavailable`，无 TS 回退 | DeepL 用户；R4-01 |
| U-11 | DeepLx 旧默认本地 endpoint，Python 固定远程且不传 endpoint | `DeepLxTranslator.endpoint`；`translate.py` 不传 | **Blocker**：R4-01 加 endpoint 参数或明确 unsupported；不得静默改远程 | 旧 DeepLx 默认配置会失败；R4-01 |
| U-12 | `compose mode=mkv` + out `.mp4` Python 静默 soft，产出 mp4 | 探测：wrong.mp4 为 h264/aac/mov_text，envelope mode=mkv | **Frozen**：契约 `invalid-output`；服务预检 | 误导用户；R4 compose |
| U-13 | `compose burn` 在 Windows 盘符路径下 ffmpeg 失败 | 探测：`Unable to parse "original_size" ... C:/...` | **Blocker**：R4 修 filter 路径转义/临时相对路径；不能宣称 burn 可用 | burn 用户；R4 compose |
| U-14 | `compose` 失败可能留半成品 | `compose.py` `subprocess.run` 后失败返回；探测未覆盖中断 | **Frozen**：`error.partialOutput`；适配层清理/标记 | 不能当成功；R4 |
| U-15 | `transcribe` 旧 per-run mode/model/smartSplit/wordTimestamps 不再生效 | 旧 `TranscribeRunOptions.options` 是 `Partial<AsrConfig>`；Python 读 settings | **Frozen**：忽略 + `override-ignored` 日志；仅 language 白名单 | 设置页改了才生效；R4 UI 提示 |
| U-16 | `transcribe` Python 不返回 `count/duration` | `transcribe.py` 返回 `source/output/language` | **Accept**：`count` 由输出 SRT 解析或 null，`durationSec` null/ffprobe 补；旧字段均可空 | UI 条数/时长可能为空；R4 adapter |
| U-17 | `transcribe` 失败时 Python 留 `.tmpaudio.m4a` | `transcribe.py` 只在成功后 `os.remove` | **Frozen**：服务 wrapper 失败/取消/超时也清理 | 源目录污染；R4 |
| U-18 | 旧 AI `out` 缺省对 `.calib.srt` 可能生成 `.calib.calib.srt` | Python `out = splitext(src)[0]+".calib.srt"` | **Frozen**：round>1 显式 `out=resumeFrom`；round1 默认旧路径 | 防重复后缀；R4 adapter |
| U-19 | 旧超时无上限，新服务有 5min/30min/0 默认 | TS 旧 fetch 20/30s；旧 IPC 无整体超时 | **Frozen**：ADR §4.6 表；长任务心跳 | 长任务需进度；R4 supervisor |
| U-20 | 旧 `calib:modes` 12 项，Python 注册表有更多子键/新片源 | `uiModes` order 12；`MODE_REGISTRY` 超集 | **Frozen**：旧 UI 不扩张；`zel` 仍可调用 | 新片源 UI 不可见；产品后续 |
| U-21 | 旧 `translate` 显式 out 直接覆盖；内部默认 unique | `translate.ts` 只对缺省 out unique | **Frozen**：适配层显式 out→`overwrite`；缺省→unique | 防止旧行为变 `(2)` |
| U-22 | Python `compose` 默认直接覆盖；新契约默认 unique | `compose.py` 用 `-y` | **Frozen**：新 DTO 默认 unique；显式 out 冲突 `(2)` | 新通道行为；R4 |
| U-23 | Python `transcribe` 直接覆盖 out；旧逐文件 unique | `transcribe.py` `asr_data.save(out_path)` | **Frozen**：服务预解析 unique | 防覆盖旧字幕；R4 |
| U-24 | AI 失败但已写部分产物；旧 DTO 无 `partialOutput` | `calib_ai_agent` 失败返回 result/out；旧 `CalibRunResult` 无字段 | **Accept**：服务 `partialOutput`；旧 DTO 只给 `ok:false`/error，日志提示 | 旧 UI 可能不知道文件已写；R4 |
| U-25 | Python 引擎导入 banner 可能污染 stdout | 探测文件开头两行“片源自适应…” | **Frozen**：wrapper 导入前接管 stdout，banner 转 stderr 事件/丢弃 | 响应 JSON 必须可解析；R4 |
| U-26 | `translate` 的 Google 旧逐条、新 batch=20 | 旧 `googleTranslate` 逐条；Python batch | **Accept**：记录为行为差异；不阻断 | 限速/耗时变化；R4 |

**U-07 决策记录（Frozen A）：** 六个旋钮 `calib_chunk_cues/calib_max_chars/calib_style/calib_thinking/calib_web_enabled/calib_reasoning_effort` 纳入 Python 设置；`settings-service.schema.json` 的 `calib` 分区为唯一可写入口。旧 `config.calib` 只做一次性迁移源与历史快照；`CalibrateAiParams` 不增加 `blockSize/blockChars/thinking/webEnabled/effort` 字段；旧 `calib:run` 默认不传 `style`。迁移细节见 `docs/round4/calib-settings-migration.md`。

**Open 项清零。** U-08 的后端语义已冻结，剩余是 R4 UI 实施；不构成后端契约歧义。

---

## 13. 验收对照

| 验收项 | 证据 |
|---|---|
| 五类操作请求/成功/失败/日志/超时完整 | schema `$defs` + ADR §4/§5 + 17 个有效样例/11 个无效样例 |
| 旧 12 返回结构逐项映射 | `docs/round4/legacy-dto-mapping.md` §2–§5 |
| 新增 compose DTO 完整 | 同文件 §6；schema `ComposeParams/ComposeResult` |
| `config:get` 密钥收口 | ADR §9；DTO §7 |
| U-07 设置所有权/迁移 | ADR §9.5、§12；`docs/round4/calib-settings-migration.md`；`settings-calib-validation.json`、`calib-migration-validation.json` |
| 未决差异全部列出 | ADR §12（U-01…U-26；Open 清零） |
| 契约可机器校验 | `docs/round4/probes/contract-validation.json`：`schemaDefs=42`、`valid=17`、`invalid=11`、`ok=true`；settings 样例另见 `settings-calib-validation.json` |
| 旧模式归一 | `probe-results.json` `modeMapping` 13 项 |
| `changes` 111 不修改 Python | 探测 `directRows=108`、`cliEnvelope.changes=111`、`delta=3` |
| 临时目录/不触网 | `run_probes.py` 设置 `VT_DATA_ROOT` 临时、`VT_NO_CALIB_SYNC=1`；translate 注入离线 fake；AI 未执行；正式证据不含有效 ASR 分支（初次试探发现默认 Whisper API 风险后停止，见探测报告 §1） |

---

## 14. 后果

### 14.1 正面

- R4 实现有唯一契约：字段、状态、错误码、默认输出、报告路径、超时都不必猜。
- 旧 111 被识别为 CLI 信封 bug，不再污染业务数字。
- 旧 12 通道结构保持；新增 compose 有完整 DTO。
- 密钥收口有明确读/写/保留三件套，不再靠 UI 隐藏。

### 14.2 代价/风险

- `translate` 产物由单译文变双语；旧文件消费者需迁移到 `cues`/segments。
- `config:get` 密钥变空串；旧 `TranslatePane` 必须改保存逻辑。
- `transcribe` 的 per-run ASR 覆盖失效，用户必须先保存 Python 设置。
- `compose burn` 当前 Windows 路径 bug 必须在 R4 修复，否则该模式不可宣称完成。
- DeepL/DeepLx 适配是 R4-01 的前置；在此之前相关引擎不可用是**预期失败**，不是回退 TS 的理由。

### 14.3 不做

- 不改生产 `src`。
- 不删除 TS 旧引擎（R4-01 验证后再删）。
- 不执行真实翻译/ASR/AI 校准。
- 不为保留旧 111 改 Python 报告或表格。
- 不把 DeepL 密钥放 argv/env/config/日志/响应。
- 不让 `config:get` 继续带明文密钥。
