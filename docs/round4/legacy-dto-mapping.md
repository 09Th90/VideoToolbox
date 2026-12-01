# I3 旧 DTO → 字幕服务映射表（v1.0，冻结稿）

- 状态：**冻结（Frozen）**，仅作为 R4 实现与验收依据；本文件不修改生产 `src`。
- 对应契约：`contracts/subtitle-service.schema.json`、`contracts/settings-service.schema.json`
- 迁移 ADR：`docs/round4/subtitle-migration-adr.md`
- U-07 迁移契约：`docs/round4/calib-settings-migration.md`
- 探测证据：`docs/round4/probes/probe-results.json`、`docs/round4/probes/contract-validation.json`、`settings-calib-validation.json`、`calib-migration-validation.json`

本表只回答一件事：**旧 IPC 的入参/返回结构，如何逐字段落到内部 `subtitle-service` 的五类请求/结果，再由适配层还原成旧 DTO。** 旧 12 个通道的键名、参数元组、返回对象形状不改；新增 `compose:run` 后总通道数为 20。

---

## 1. 20 通道总表

旧 12 个通道（顺序即 `src/shared/ipc-contract.ts` 当前声明顺序）：

| # | 通道 | 归属 | 内部服务 | 本表处理 |
|---|---|---|---|---|
| 1 | `config:get` | config | 无 | 返回 `AppConfig`，只改密钥值（见 §5） |
| 2 | `config:set` | config | 无 | 返回 `AppConfig`，新增密钥写入闸门 |
| 3 | `ffmpeg:check` | ffmpeg | 无 | 原样保留 |
| 4 | `calib:modes` | calib | 无 | 原样保留 12 项 UI 清单 |
| 5 | `subtitle:pickVideos` | subtitle | 无 | 原样保留 |
| 6 | `subtitle:probe` | subtitle | 无 | 原样保留 |
| 7 | `subtitle:pickSrt` | subtitle | 无 | 原样保留 |
| 8 | `subtitle:saveSrt` | subtitle | 无 | 原样保留 |
| 9 | `subtitle:writeSrt` | subtitle | 无 | 原样保留 |
| 10 | `calib:run` | calib | `calibrate` / `calibrate-ai` | 见 §3 |
| 11 | `translate:run` | translate | `translate` | 见 §4 |
| 12 | `transcribe:run` | transcribe | `transcribe` | 见 §5 |

当前已有的非旧 12 通道（本轮不改）：

| # | 通道 | 归属 |
|---|---|---|
| 13 | `settings:get` | settings |
| 14 | `settings:patch` | settings |
| 15 | `settings:test` | settings |
| 16 | `settings:pickDirectory` | settings |
| 17 | `status:get` | status |
| 18 | `info:probe` | info |
| 19 | `dialog:pickMedia` | dialog |

新增：

| # | 通道 | 归属 | 参数/返回 |
|---|---|---|---|
| 20 | `compose:run` | compose | `[options: ComposeRunOptions] → ComposeRunResult`，见 §6 |

合计 **20**。旧 12 的键名与 args tuple 一律不动；`calib:modes` 的 UI 顺序仍为 `bi/ja/jpe/ko/ak/akko/endo/zho/pgr/pgren/wwoc/react`，不把 Python 新子键塞进旧 UI。

---

## 2. 旧 12 返回结构逐项核对

| # | 通道 | 旧返回结构（`src/shared/types.ts`） | 迁移后映射 | 结构是否变化 |
|---|---|---|---|---|
| 1 | `config:get` | `AppConfig`：`dirs/ai/asr/translate/calib` 五分区 | 同形状；`ai.key=""`、`asr.key=""`、`translate.deeplKey=""`；`calib` 为历史快照（值不变） | 形状不变，密钥值变化 |
| 2 | `config:set` | `AppConfig` | 同形状；非空 `translate.deeplKey` 抛 `secret-not-writable`；`calib` 整体拒绝（`settings-owned-section`） | 形状不变，新增失败 |
| 3 | `ffmpeg:check` | `FfmpegSelfCheck` | 原样 | 否 |
| 4 | `calib:modes` | `CalibModeInfo[]`（12 项） | 原样；不返回 Python 新子键 | 否 |
| 5 | `subtitle:pickVideos` | `{ok:boolean; files:FileMeta[]}` | 原样 | 否 |
| 6 | `subtitle:probe` | `{ok:boolean; files:FileMeta[]}` | 原样 | 否 |
| 7 | `subtitle:pickSrt` | `PickSrtResult` | 原样 | 否 |
| 8 | `subtitle:saveSrt` | `{ok; canceled?; path?}` | 原样 | 否 |
| 9 | `subtitle:writeSrt` | `WriteSrtResult` | 原样 | 否 |
| 10 | `calib:run` | `CalibRunResult` | 见 §3 | 字段名不变；部分值语义固定 |
| 11 | `translate:run` | `TranslateRunResult` | 见 §4 | 字段名不变；`cues` 由 segments 生成 |
| 12 | `transcribe:run` | `TranscribeRunResult` | 见 §5 | 字段名不变；`duration` 可空 |

> `settings:* / status:get / info:probe / dialog:pickMedia` 不在“旧 12”内，本表不展开；它们继续走现有 Python 服务或 TS 壳层。

---

## 3. `calib:run` → `calibrate` / `calibrate-ai`

### 3.1 请求字段

旧 `CalibRunOptions`：

```ts
interface CalibRunOptions {
  src: string
  out?: string
  mode?: CalibMode
  fixEn?: boolean
  report?: boolean
  statsOnly?: boolean
  ai?: boolean
  round?: number
}
```

| 旧字段 | 内部请求 | 规则 |
|---|---|---|
| `src` | `src` | 必填；必须存在，否则 `not-found` |
| `out` | `out` | 有值即传；旧行为对显式 `out` 也做 `uniquePath`，故 `outputPolicy` 固定 `unique`（AI `round>1` 例外） |
| `out` 缺省 | `out` 省略 | 服务默认 `<src dir>/<stem>.calib.srt`，`unique` |
| `mode` | `mode` | 缺省 `bi`；传旧键原值；服务回传 `modeInput`/`modeKey` |
| `fixEn` | `fixEn` | `Boolean(...)`；仅 `mode=bi` 有意义 |
| `report` | `report` | `report === false` → `null`；`true`/缺省 → 省略，服务自动 `<out stem>.md` |
| `statsOnly` | `statsOnly` | `true` 时强制 `out=null`、`report=null`；忽略旧 `out`/`report` |
| `ai` | `op` | `false`/缺省 → `calibrate`；`true` → `calibrate-ai` |
| `round` | `round` | 仅 AI；缺省 1 |
| （无） | `outputPolicy` | 机械固定 `unique`；AI `round=1` 固定 `unique`；AI `round>1` 固定 `overwrite` |
| （无） | `resumeFrom` | 仅 AI；`round=1` 为 `null`；`round>1` 为旧 `options.src`（通常就是上一轮 `out`） |
| （无） | `prevChanges` | 仅 AI；旧 IPC 没有该字段，适配层传 `[]` 并记录 `prevChanges-missing` 警告 |
| （无） | `style` | 仅 AI；**旧 `calib:run` 默认不传**，由 Python `calib_style` 设置读取；旧 `config.calib.style` 不作为运行时请求来源。只有内部诊断/重放才可显式传，优先于设置 |
| （无） | `title/mediaPath/taskInstruction` | 仅 AI；旧 IPC 没有，适配层传 `null` |

**U-07=A：** 旧 `blockSize/blockChars/thinking/webEnabled/effort` **不映射**到 `CalibrateAiParams`；它们只做一次性迁移到 Python 设置。`style` 虽保留内部字段，旧 `calib:run` 默认不传；旧 `config.calib.style` 只作为迁移源（`term→term-locked`）。

`ai=true` 时旧 `report` 仍控制报告：`false` → 内部 `report=null`（服务用临时 sink 生成后删除，旧 DTO 无路径）；`true`/缺省 → 内部 `report=<out stem>.md`（内容 Python 权威，路径保持旧 `.md`）。

**AI `round>1` 强制规则（契约已写入 schema）：**

- `resumeFrom` 必填，等于 `options.src`（上一轮产物）。
- `out` 必填，等于 `options.out || options.src`；旧 `calibAgain()` 就是同一路径原地更新。
- `outputPolicy = overwrite`。
- `resumeFrom == out` 时，服务必须先把 `resumeFrom` 复制到临时文件，以临时副本为输入，成功后再原子替换 `out`；禁止边读边截断。

### 3.2 机械结果字段

旧 `CalibRunResult` → 内部 `CalibrateResult`：

| 旧字段 | 内部字段 | 规则 |
|---|---|---|
| `ok` | `status === "ok"` | 机械成功固定 true；失败见 §3.4 |
| `error` | `error.message` | 失败时取；成功为 `undefined` |
| `userError` | `error.code === "not-found"` | 旧 `UserError` 只在“请先选择 SRT”时置 true；`parse-error`/`engine-error` 保持 false |
| `mode` | `modeInput` | 回显旧入参，不归一；`modeKey` 不暴露给旧 DTO |
| `statsOnly` | `statsOnly` | 布尔 |
| `out` | `output ?? ""` | `statsOnly` 时内部 null → 旧空串 |
| `report` | `report ?? ""` | `report=false` 或无报告 → 旧空串 |
| `changes` | `changes` | **必须等于 `rows.length`**；禁止用 Python CLI 信封的 `changes` |
| `hits` | `hits` | 机械有；AI 不填 |
| `rows` | `rows` | 机械有；`{no,old,new,ref}` 一一对应；AI 不填 |
| `seconds` | `seconds.toFixed(2)` | 旧是字符串两位小数；内部是 number |
| `logs` | 不放入 DTO | 旧 handler 把 `logs` 逐条 emit 后从返回对象剥离 |

### 3.3 AI 结果字段

旧 `CalibRunResult`（AI 分支）→ 内部 `CalibrateAiResult`：

| 旧字段 | 内部字段 | 规则 |
|---|---|---|
| `ok` | `status === "ok"` | AI 成功完成为 true |
| `error` | `error.message` | 失败时取 |
| `userError` | 不设置 | 旧 AI 分支没有 `UserError` 语义 |
| `out` | `output` | 必填；旧 DTO 只回 `out` |
| `round` | `round` | 回显 |
| `scriptChanges` | `scriptChanges` | Python `script_changes`；round>1 通常为 0 |
| `aiChanges` | `aiChanges` | Python `ai_changes` |
| `rejected` | `rejected` | Python `rejected` 计数 |
| `changes` | 不设置 | 旧 AI 结果没有 `changes`；不要用 `scriptChanges` 冒充 |
| `hits/rows` | 不设置 | 旧 AI 结果没有；不要强补 |
| `report` | 不设置 | 旧 `runAiCalib` 返回对象没有 `report`；报告路径只打日志 |
| `mode` | 不设置 | 旧 AI 分支返回对象没有 `mode` |
| （新增） | `accepted/rejectedItems/style/widthOver` | 仅内部/未来 UI 用；旧 DTO 不暴露 |

> Python `calib_ai_agent` 的 `accepted` 是 5 元组 `(num, old, new, why, soft)`，`rejected_items` 是 3 元组 `(num, new, why)`；服务必须转成 schema 的 `{no,old,new,why,soft}` / `{no,new,reason}` 对象，不能把 tuple 直接进 JSON。

### 3.4 失败与超时

| 情况 | 内部 | 旧 `calib:run` |
|---|---|---|
| 源文件不存在 | `not-found`，`userError=true` | `{ok:false,error,userError:true}` |
| SRT 解析失败 | `parse-error` | `{ok:false,error,userError:false}` |
| 输出已存在且 `fail-if-exists` | `output-exists` | `{ok:false,error}` |
| 输出与源冲突 / 不可写 | `output-conflict` / `unreadable` | `{ok:false,error}` |
| Python 引擎异常 | `engine-error` | `{ok:false,error}` |
| AI 未配置/设置未就绪 | `ai-not-configured` / `settings-not-ready` | `{ok:false,error}` |
| 超时/取消 | `timeout` / `canceled` | `{ok:false,error}`；有产物时只记 `partialOutput`，旧 DTO 无字段 |
| 参数非法（如 round>1 缺 resumeFrom） | `invalid-request` | `{ok:false,error}` |

---

## 4. `translate:run` → `translate`

### 4.1 请求字段

旧 `TranslateRunOptions`：

```ts
interface TranslateRunOptions {
  src: string
  out?: string
  options?: Partial<TranslateConfig>
}
```

旧 handler 先 `getConfig()`，再 `{...config.translate, ...(options.options||{})}`。适配层必须先做同样的合并，再拆成内部请求。

| 旧来源 | 内部请求 | 规则 |
|---|---|---|
| `src` | `src` | 必填；不存在 → `not-found` |
| `out` 有值 | `out` | 原样；**旧显式 out 直接覆盖，不做 unique**，故 `outputPolicy=overwrite` |
| `out` 缺省 | `out` 省略 | 服务默认 `<src dir>/<stem>.<targetSuffix>.srt`，`outputPolicy=unique` |
| `translateOptions.target` | `target` | 默认 `简体中文`；旧五语言 + 其他 ISO 码 |
| `translateOptions.service` | `engine` | `bing/google/deeplx/deepl`；旧枚举同名 |
| `translateOptions.threads` | `threads` | `Math.max(1, Math.min(16, threads || 4))` |
| （旧无 batch） | `batch` | 固定 20；与旧 Bing `BING_BATCH=20` 对齐；Google 旧逐条，Python 按 batch 分块（记录为行为差异） |
| `translateOptions.deeplPro` | `deeplPro` | 仅 `deepl` 有意义；false=free，true=pro |
| `translateOptions.deeplxEndpoint` | `deeplxEndpoint` | 旧默认 `http://127.0.0.1:1188`；Python 当前注册表无自定义端点支持，见 §7 |
| `translateOptions.deeplKey` | `secret.deeplKey` | **仅** `engine=deepl` 且非空时放入；旧字段不得进入 argv/env/配置/日志 |
| `translateOptions.enabled` | 不传 | 旧 UI 的执行门禁，不是服务参数 |
| （无） | `timeoutMs` | 默认 1800000（ADR 超时表） |

**默认输出后缀**（旧 `TARGET_SUFFIX`）：

| `target` | 后缀 |
|---|---|
| `简体中文` | `zh-Hans` |
| `繁体中文` | `zh-Hant` |
| `英语` | `en` |
| `日语` | `ja` |
| `韩语` | `ko` |
| 其他 | `target`（旧 `|| 'target'`） |

### 4.2 结果字段

旧 `TranslateRunResult` → 内部 `TranslateResult`：

| 旧字段 | 内部字段 | 规则 |
|---|---|---|
| `ok` | `status` 为 `ok` 或 `partial` | **partial 也映射为旧 `ok:true`**；`failed/timeout/canceled` 为 false |
| `error` | `error.message` | 仅 `failed/timeout/canceled` 时设置；`partial` 时旧成功对象通常无 `error`，适配层丢弃 partial 的 `error` 或仅记日志 |
| `out` | `output` | Python 权威双语 SRT 路径 |
| `errors` | `errors` | `translated=null` 的 cue 数 |
| `total` | `total` | cue 数 |
| `cues` | `segments` 映射 | `{no, start: msToTimecode(startMs), end: msToTimecode(endMs), text: source, translated: translated ?? undefined}` |

**`cues` 必须由结构化 `segments` 生成，禁止拆双语 SRT 文本还原。** 探测已证实：对 Python 双语 SRT 重新 `ASRData.from_subtitle_file()`，多行 cue 的 `text` 会变成 `"第一句\n译:第一句"`，`translated_text` 为空；原文可能多行，按行拆有歧义。

### 4.3 翻译产物差异（冻结裁决）

| 维度 | 旧 TS | Python 权威 | 适配结论 |
|---|---|---|---|
| 文件布局 | 单译文 SRT（`serializeCues(..., mode:'translated')`） | `ORIGINAL_ON_TOP` 双语：原文在上、译文在下 | `out` 文件改为双语；旧 `cues` 仍给渲染层单译文视图 |
| 失败 cue | 写 `ERROR` 行 | 只保留纯原文，不写 `ERROR` | 旧文件不再有 `ERROR`；旧 `errors` 计数保留 |
| 部分失败 | `ok=true`，`errors>0` | `ok=false`，文件仍写出 | 旧适配层 partial → `ok:true`；内部 status=partial |
| 全部失败 | `ok=true`，所有 `ERROR` | `ok=false`，文件只含原文 | 旧适配层仍 partial→`ok:true`；靠 `errors=total` 提示 |
| `ERROR` 字符串 | cue 级标记 | 不落盘；内部 `translated=null` | 旧 UI 若依赖文件里的 `ERROR` 行，必须改读 `cues.errors` |

> 禁止为了保留旧“111”或旧文件形态去改 Python。111 是校准 CLI 的信封问题（§3/ADR），与翻译无关。

### 4.4 失败与超时

| 情况 | 内部 | 旧 `translate:run` |
|---|---|---|
| 源不存在 / 解析失败 | `not-found` / `parse-error` | `{ok:false,error}` |
| DeepL 注册表未适配 | `engine-unavailable` | `{ok:false,error}`；不得回退 TS `deeplTranslate` |
| DeepL 无草稿/主进程密钥 | `secret-missing` | `{ok:false,error}` |
| DeepLx 自定义端点不支持 | `unsupported-override` | `{ok:false,error}` |
| 部分 cue 失败但有输出 | `partial`，`ok=false`，`result.output` 存在 | `{ok:true,out,errors,total,cues}` |
| 全部 cue 失败但有输出 | `partial`，`ok=false` | `{ok:true,out,errors=total,total,cues}` |
| 无输出/引擎异常 | `failed`，`engine-error` | `{ok:false,error}` |
| 超时 | `failed`，`timeout` | `{ok:false,error}`；有输出则 `partialOutput` |

---

## 5. `transcribe:run` → `transcribe`

### 5.1 请求字段

旧 `TranscribeRunOptions`：

```ts
interface TranscribeRunOptions {
  files: string[]
  options?: Partial<AsrConfig>
}
```

| 旧来源 | 内部请求 | 规则 |
|---|---|---|
| `files[]` | `files[{src, out:null}]` | 逐个文件；服务按输入顺序串行循环调用 Python 单文件命令 |
| 每个文件 out | `out:null` | 旧行为：`<src dir>/<stem>.srt` + `uniquePath`；服务默认同一规则 |
| `options.language` | `language` | **唯一允许的 ASR 非敏感覆盖**；旧 `LANG_CODE` 归一后传 ISO 或 `null`（自动） |
| `options.mode` | 不传 | 读 Python 设置；旧 `service/local` 不作为 per-run 覆盖 |
| `options.model` | 不传 | 读 Python 设置 |
| `options.baseUrl` | 不传 | 读 Python 设置 |
| `options.key` | 不传 | 读 Python 设置；密钥绝不进入请求 |
| `options.prompt` | 不传 | 读 Python 设置 |
| `options.protocol` | 不传 | 读 Python 设置 |
| `options.smartSplit` | 不传 | 旧 TS 字段；服务无此参数，必须忽略并记录 `override-ignored` |
| `options.wordTimestamps` | 不传 | 同上 |
| `options.localModel/localModelDir` | 不传 | 读 Python 设置 |
| （无） | `outputPolicy` | 固定 `unique` |

**日志要求：** 旧 IPC 传来的 `mode/model/smartSplit/wordTimestamps` 被忽略时，服务/适配层必须发一条 `warn`/`info` 日志，写明 `override-ignored`，不能静默丢弃。

### 5.2 结果字段

旧 `TranscribeRunResult` / `TranscribeJob`：

```ts
interface TranscribeJob {
  name: string
  out?: string
  count?: number
  language?: string
  duration?: number
  error?: string
}
interface TranscribeRunResult {
  ok: boolean
  jobs: TranscribeJob[]
  activeCues: CueDto[] | null
  activeName: string
  failed: number
  total: number
}
```

| 旧字段 | 内部字段 | 规则 |
|---|---|---|
| `ok` | `status === "ok"` | partial（有失败 job）→ false；与旧 `failed===0` 一致 |
| `jobs[].name` | `jobs[].name` | 文件名（含扩展名） |
| `jobs[].out` | `jobs[].output ?? undefined` | 成功有路径；失败 null |
| `jobs[].count` | `jobs[].count ?? undefined` | Python `transcribe.py` 只返回 `ok/source/output/language`，**不返回条数**；服务/适配层解析输出 SRT 统计 cue 数，失败则 null（旧字段可空） |
| `jobs[].language` | `jobs[].language ?? undefined` | Python 返回语言；失败 null |
| `jobs[].duration` | `jobs[].durationSec ?? undefined` | **Python 不返回时长**；旧字段可空；适配层可用 ffprobe 补，否则 undefined |
| `jobs[].error` | `jobs[].error ?? undefined` | 失败原因 |
| `activeCues` | `active` + 读 `active.output` | **取最后一个成功 job**，不是第一个；读 SRT 后 `parseCues → toDto` |
| `activeName` | `active?.name ?? ""` | 无成功 job 时空串 |
| `failed` | `failed` | 失败 job 数 |
| `total` | `total` | `jobs.length` |

**输出文件名：** 每个文件 `<src dir>/<stem>.srt`，逐文件 `uniquePath`：`stem(2).srt`、`stem(3).srt`…。Python 原生默认 `agent_out/<stem>.srt` 且会覆盖，必须由服务/适配层覆盖成旧路径并预解析唯一名。

### 5.3 失败与超时

| 情况 | 内部 | 旧 `transcribe:run` |
|---|---|---|
| 单文件不存在 | 该 job `not-found` | `{name,error}`；整体 `ok` 由 failed 决定 |
| ASR 设置未就绪 | 整批前置 `settings-not-ready`，不启动模型 | `{ok:false,jobs:[],...}`（旧 TS 会在调用前检查 baseUrl/key） |
| 单文件转录失败 | 该 job `engine-error` | `{name,error}`；其余继续 |
| 部分 job 失败 | `partial`，`ok=false`，`result.jobs` 完整 | `{ok:false,jobs,activeCues:最后成功,...}` |
| 超时 | `timeout`，有输出则 `partialOutput` | `{ok:false,...}` |
| 取消 | `canceled` | 旧无取消；新语义 |

**临时音频：** Python 当前只在成功时删除 `<out stem>.tmpaudio.m4a`；失败会留下。服务契约要求失败/取消/超时也清理（或写 `partialOutput` 并标记），不得让临时文件污染源目录。

---

## 6. 新增 `compose:run` DTO

### 6.1 TS 侧类型（待 R4 实现写入 `src/shared/types.ts`，本轮不写）

```ts
export interface ComposeRunOptions {
  video: string
  sub: string
  audio?: string
  mode?: 'soft' | 'burn' | 'mkv'
  out?: string
}

export interface ComposeRunResult {
  ok: boolean
  error?: string
  /** 服务错误码；见 ADR §4.4（invalid-output / engine-error / timeout…）。 */
  code?: string
  out?: string
  mode?: 'soft' | 'burn' | 'mkv' | 'merge'
  container?: 'mp4' | 'mkv'
  /** 仅失败时：输出文件可能已落盘，调用方不得当成功。 */
  partialOutput?: boolean
}
```

通道：

```ts
'compose:run': { args: [options: ComposeRunOptions]; result: ComposeRunResult }
```

`IPC_CHANNELS.composeRun = 'compose:run'`；`FEATURE_IPC_CHANNELS.compose = ['compose:run']`；`SubtitleApi.composeRun()`；`PRELOAD_INVOKE_CHANNELS.composeRun`。`LogScope` 增加 `'compose'`（旧 `calib/translate/transcribe` 不动）。

### 6.2 请求映射

| 旧/新字段 | 内部 `ComposeParams` | 规则 |
|---|---|---|
| `video` | `video` | 必填、存在 |
| `sub` | `sub` | 必填、存在 |
| `audio` | `audio` | 可选；非空走 Python `merge_pair` |
| `mode` | `mode` | 缺省 `soft`；`soft/burn/mkv` |
| `out` | `out` | 缺省 `agent_out/<timestamp>/<video stem>.composed.mp4`；`mode=mkv` 时必须 `.mkv` |
| （无） | `outputPolicy` | 默认 `unique`；显式 `out` 已存在时生成 `stem(2).ext`，**不静默覆盖** |

### 6.3 结果映射

| 内部 | `ComposeRunResult` | 规则 |
|---|---|---|
| `output` | `out` | 成功必有 |
| `mode` | `mode` | `audio` 非空固定 `merge`；否则回显请求 mode |
| `container` | `container` | 由输出扩展名判定 `.mkv`→`mkv`，其余→`mp4` |
| 成功 | `ok:true` | 文件必须存在且可播放 |
| `error.message` | `error` | 失败时 |
| `error.code` | `code` | 服务错误码；旧 12 无此字段，新增 compose 可暴露 |
| `error.partialOutput` | `partialOutput` | 失败但输出文件存在 |

### 6.4 失败与超时

| 情况 | 内部 | 新 `compose:run` |
|---|---|---|
| 视频/字幕/音轨不存在 | `not-found` | `{ok:false,error}` |
| `mode=mkv` 且 `out` 非 `.mkv` | `invalid-output` | `{ok:false,error}`，不得按 soft 输出 mp4 |
| `out` 已存在且 `fail-if-exists` | `output-exists` | `{ok:false,error}` |
| ffmpeg 失败但有半成品 | `engine-error` + `partialOutput:true` | `{ok:false,error,partialOutput:true}`；调用方清理/标记 |
| 超时/取消 | `timeout`/`canceled` + `partialOutput` | `{ok:false,error,partialOutput?}` |

---

## 7. `config:get` 密钥收口（与旧 DTO 的关系）

旧 `AppConfig` 的密钥字段：

| 字段 | 旧 `config:get` | 冻结后的 `config:get` | `config:set` |
|---|---|---|---|
| `ai.key` | 明文 | `""` | `ai` 分区仍整体拒绝（`settings-owned-section`）；密钥只走 `settings:patch` |
| `asr.key` | 明文 | `""` | 同上 |
| `translate.deeplKey` | 明文 | `""` | 非空 → 抛 `secret-not-writable`；空/缺省 → **保留**原值，不得 `deepMerge` 清空 |
| `calib.*`（六字段） | 旧值（非密钥） | **原样返回**（历史快照） | `calib` 分区整体拒绝（`settings-owned-section`）；只允许 `settings:patch` 的 `calib` 段写 Python |

返回对象形状不变（字段仍在，类型仍 `string`；`calib` 六字段也仍在），只改密钥值；调用方不能从 `config:get` 判断“是否已配置”。DeepL 主进程留存的旧密钥只用于 `translate:run` 组装 stdin，不经渲染层；新草稿密钥只随 `translate` 请求进入，不落盘。`calib` 旧值只作为一次性迁移源/只读历史快照，不再驱动 AI 校准。完整收口方案见 ADR §9 / §9.5。

> 旧 `TranslatePane` 目前用 `config.translate.deeplKey` 初始化输入框，并把 `tlOptions`（含 key）写回 `config:set`；冻结后这条路径必须改为“草稿只用于运行、保存不写密钥”，否则保存会得到 `secret-not-writable`。这是 R4 UI 任务，不在本轮改生产代码。

### 7.1 `settings-service` 的 `calib` 分区

| 服务字段 | Python 键 | 类型/值域 | 默认 | 旧 TS 快照 |
|---|---|---|---|---|
| `calib.chunkCues` | `calib_chunk_cues` | int 20–1000 | 400 | `calib.blockSize` |
| `calib.maxChars` | `calib_max_chars` | int 1000–200000 | 60000 | `calib.blockChars` |
| `calib.style` | `calib_style` | `""`/`auto`/`term`/`term-locked`/`rewrite`；canonical 为 `""`/`term-locked`/`rewrite` | `""` | `calib.style` |
| `calib.thinking` | `calib_thinking` | boolean | true | `calib.thinking` |
| `calib.webEnabled` | `calib_web_enabled` | boolean | true | `calib.webEnabled` |
| `calib.reasoningEffort` | `calib_reasoning_effort` | `low`/`medium`/`high`/`xhigh`/`max` | `high` | `calib.effort` |

- 写入口：`settings:patch` 的 `calib` 段（stdin），一次可写 1–6 个字段；`CalibPatch` 没有 `blockSize`、没有密钥字段。
- `config:get` 仍返回旧 `AppConfig.calib` 六字段，只作为历史快照；`config:set` 对 `calib` 整体拒绝（`settings-owned-section`）。
- 一次性迁移的 `term→term-locked`、中文 effort→键值、已有值不覆盖、marker 失败重试、无密钥迁移，见 `docs/round4/calib-settings-migration.md`。

---

## 8. 两处必须由适配层覆盖的 Python 默认

| 操作 | 旧行为 | Python 原生 | 服务/适配层 |
|---|---|---|---|
| `translate` | `<src dir>/<stem>.<suffix>.srt`，unique | `agent_out/<stem>.zh.srt` | 必须覆盖为旧路径 + unique |
| `transcribe` | `<src dir>/<stem>.srt`，逐文件 unique | `agent_out/<stem>.srt`，直接写 | 必须覆盖为旧路径 + 预解析 unique |
| `calibrate` | `<src dir>/<stem>.calib.srt`，unique | 机械 CLI 不写 out 即算 statsOnly | 必须显式给 out；statsOnly 才不写 |
| `calibrate-ai` | `<src stem>.calib.srt` / 报告 `.md`；round>1 同路径覆盖 | 默认 `.calib.srt` / `.ai.md` | 必须显式给 out/report；round>1 out=resumeFrom，报告 `.md` |
| `compose` | 无旧行为 | `agent_out/<timestamp>/<stem>.composed.mp4` | 新 DTO 直接沿用；mkv 用 `.mkv` |

---

## 9. 未决差异索引

完整裁决见 `docs/round4/subtitle-migration-adr.md` §12；**Open 项已清零**。本表只做索引。

| ID | 差异 | 状态 |
|---|---|---|
| U-01 | `translate` 文件由“单译文 + ERROR”变“双语 + 纯原文”；旧 `cues` 由 segments 映射 | Frozen |
| U-02 | `translate` partial 映射为旧 `ok:true`；内部是 `ok:false` | Frozen |
| U-03 | 机械 `changes=rows.length=108`，不用 Python CLI 111 | Frozen |
| U-04 | statsOnly 的 rows/hits 由 `calib_core.engine.process` 提供 | Frozen |
| U-05 | AI `prevChanges` 旧 IPC 没有；适配层传 `[]` 并警告 | Accept |
| U-06 | AI 报告内容 Python 权威，路径保持旧 `.md` | Frozen |
| U-07 | AI 六旋钮迁 Python 设置；`CalibrateAiParams` 不加字段；旧 `config.calib` 只做迁移源/快照 | **Frozen（A）** |
| U-08 | `config:get` 三密钥空串；旧 `TranslatePane` 保存需改 | Frozen |
| U-09 | `config:set` 空串/缺省保留，非空 DeepL 拒绝 | Frozen |
| U-10 | DeepL 官方 Python 未适配；R4-01 前 `engine-unavailable` | Blocker |
| U-11 | DeepLx endpoint 旧本地/Python 远程不一致 | Blocker |
| U-12 | `compose mkv` + `.mp4` 降级 soft；契约 `invalid-output` | Frozen |
| U-13 | `compose burn` Windows 盘符路径 bug | Blocker |
| U-14 | `compose` 失败可能留半成品；`partialOutput` | Frozen |
| U-15 | `transcribe` per-run ASR 覆盖失效；仅 language | Frozen |
| U-16 | `transcribe` 不返回 count/duration | Accept |
| U-17 | `transcribe` 失败可能留 `.tmpaudio.m4a` | Frozen |
| U-18 | AI `out` 缺省可能双 `.calib.srt`；round>1 显式 out | Frozen |
| U-19 | 新超时/心跳/idle；旧无整体超时 | Frozen |
| U-20 | 旧 `calib:modes` 12 项不扩张 | Frozen |
| U-21 | 旧 translate 显式 out 覆盖；内部默认 unique | Frozen |
| U-22 | 新 compose 默认 unique | Frozen |
| U-23 | transcribe 逐文件 unique | Frozen |
| U-24 | AI 失败部分产物；旧 DTO 无 partialOutput | Accept |
| U-25 | Python 导入 banner 污染 stdout；wrapper 接管 | Frozen |
| U-26 | Google 旧逐条/新 batch=20 | Accept |

