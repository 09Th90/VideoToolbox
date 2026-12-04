# Round13 / W2 声纹筛选执行链 —— 行为盘点

> 范围：转录成功后按 `selection.json` 开关自动调用 Python
> `speaker_voiceprint.filter_srt` 生成主播字幕；TS 侧负责触发条件、参数装配、
> 熔断（aborted）处置与失败隔离。
>
> Oracle（只读）：`D:\Agent Work\软件开发\视频工具箱\src\features\voiceprint\speaker_voiceprint.py`
> TS 实现：`apps/desktop/src/main/services/voiceprint-filter.ts`
> 单测：`tools/voiceprint/filter-decide.test.ts`、`filter-run.test.ts`、`filter-real.test.ts`
> 证据：`.cache/round13/voiceprint/filter-real.json`

## 1. Oracle 基线事实（先读再写）

### 1.1 `filter_srt` 签名（约 2683 行起）

```python
filter_srt(src, srt_path, template, threshold=None, low=None, out_path=None,
           encoder=None, keep_review=True, report=True, progress=None, *,
           min_keep_ratio=DEFAULT_MIN_KEEP_RATIO, in_place_backup=None,
           mode=None, decision_client=None)
```

- `template`：模板 dict / 模板名 / **模板名列表**（多声纹取并集）；空列表抛
  `VoiceprintError("没有可用的声纹模板（先 enroll 录入）")`。
- `mode`：缺省跟随 `load_filter_mode()`（出厂 `precision`，显式选过 `recall` 则尊重）；
  显式传 `recall | precision` 更可控；其它值抛 `VoiceprintError("未知筛选模式…")`。
- `min_keep_ratio`：误杀熔断线，出厂 `DEFAULT_MIN_KEEP_RATIO = 0.05`；传 `0` 关闭熔断。
- `out_path`：缺省 `<srt stem>_主播.srt`（CLI 段 3322 行范式）。
- 熔断 `aborted=True`：**绝不碰 `out_path`**，候选改写 `<stem>_疑似误杀.srt`
  （`kept_path`）；precision 模式另有 `<stem>_待复核.srt`（`review_path`）。
- `in_place_backup`：只把名字写进报告，函数本身不创建备份。
- `report=True`（出厂）：在产物旁写 txt 报告。

### 1.2 返回 dict 关键键

`out / total / keep / review / drop / kept_total / mode / review_path / kept_path /
keep_ratio / min_keep_ratio / aborted / threshold / threshold_source / templates`
（另有 `speakers / low / local_clusters / decisions / decision / review_reasons /
second_voice` 等调试 / 影子字段，不进 TS stats）。

### 1.3 触发决策相关 oracle 口径

- `load_selection()`（984 行）：读 `enabled`，**自动剔除已删除模板**。
- `load_filter_mode()`（1044 行）：缺省 / 脏值一律 `precision`，仅 `"recall"` 透传。
- `auto_filter`：`selection.json` 中为 `true` 才视为开启。

## 2. TS 接口与参数映射

### 2.1 触发决策（纯函数，不 spawn）

| 函数 | 说明 |
| --- | --- |
| `readSelectionState(dir)` | 读 `auto_filter / enabled / filter_mode`；文件缺失 / 损坏 / 非对象 → 默认 `{ autoFilter:false, enabled:[], filterMode:'precision' }`。 |
| `resolveFilterDecision(dir, env?)` | 产出 `{ run, reason, templates, mode }`；`run:false` 时调用方不得进入执行链。 |

`enabled` 归一规则：逐项 `String(...).trim()`，去空串、保序去重；**不做模板文件存在性过滤**
（见 §4 有意偏离）。

### 2.2 请求 → Python kwargs 装配

| `VoiceprintFilterRequest` | Python 形参 | 装配规则 |
| --- | --- | --- |
| `src` | `src` | 原样透传（转录源媒体）。 |
| `srtPath` | `srt_path` | 原样透传（转录产出 SRT）。 |
| `templates` | `template` | 归一后的模板名列表；空列表在 TS 侧即拦截 `invalid-request`，不进进程。 |
| `mode?` | `mode` | 仅 `recall / precision` 透传；缺省不传，由 Python 跟随 `load_filter_mode()`。 |
| `outPath?` | `out_path` | 缺省 `null`，由 Python 落 `<stem>_主播.srt`。 |
| `minKeepRatio?` | `min_keep_ratio` | 仅当为 number 时透传；`0` 关闭熔断；缺省不传，用 Python 默认 0.05。 |
| `inPlaceBackup?` | `in_place_backup` | 原样透传（仅写入报告，引擎不创建备份）。 |

未暴露给请求的 oracle 形参：`threshold / low / encoder / keep_review / report /
progress / decision_client`（见 §4）。

### 2.3 返回 dict → `VoiceprintFilterStats` 映射

| Python res 键 | TS stats 键 | 缺键 / 脏值兜底 |
| --- | --- | --- |
| `out` | `out` | 非空字符串否则 `null`。 |
| `total` | `total` | 数值化，非数 → `0`。 |
| `keep` | `keep` | 同上。 |
| `review` | `review` | 同上。 |
| `drop` | `drop` | 同上。 |
| `kept_total` | `keptTotal` | 同上。 |
| `mode` | `mode` | 非 `recall` 回落 `precision`。 |
| `keep_ratio` | `keepRatio` | 数值化，非数 → `0`。 |
| `min_keep_ratio` | `minKeepRatio` | 同上。 |
| `aborted` | `aborted` | **必须是布尔；缺键 / 非布尔拒绝伪造 `false`，按 `engine-error` 收口。** |
| `kept_path` | `keptPath` | 非空字符串否则 `null`。 |
| `review_path` | `reviewPath` | 同上。 |
| `threshold` | `threshold` | `null` 或有限数值，否则 `null`。 |
| `threshold_source` | `thresholdSource` | 字符串，缺省 `""`。 |
| `templates` | `templates` | 字符串列表，缺省 `[]`。 |

### 2.4 错误码映射

| TS code | 触发条件 |
| --- | --- |
| `invalid-request` | 缺 `src` / 缺 `srtPath` / 空 `templates`；在进入执行器前拦截，runner 零调用。 |
| `not-configured` | 解析不到 Python 根目录，或 `<root>\src` 不存在。 |
| `timeout` | 超过 `timeoutMs`（默认 15 分钟，与录入同档）；kill 进程后返回。 |
| `engine-error` | 进程启动失败 / 退出码非 0 / stdout 不可解析 / Python 异常 / stats 收敛失败 / `aborted` 缺键。 |
| `skipped` | 预留码位；本执行链不主动产出（决策不跑由 `resolveFilterDecision.run=false` 表达）。 |

stderr 取尾部 6 行进 `detail`；stdout 只认一个 JSON。

## 3. 触发决策分支（单测逐条覆盖）

| # | `selection.json` 形态 | `run` | reason 要点 | templates / mode |
| --- | --- | --- | --- | --- |
| 1 | 文件缺失 | `false` | 不存在，视为不跑 | `[]` / `precision` |
| 2 | `auto_filter=false` | `false` | 自动筛选未开启 | 名单不透出 / 透显状态 mode |
| 3 | `auto_filter=true` + `enabled=[]` | `false` | 启用名单为空 | `[]` |
| 4 | `auto_filter=true` + 名单 | `true` | 开关开启且名单非空 | 归一保序去重后的名单 |
| 5 | `filter_mode=recall` | `true` | 同上 | mode=`recall`；脏值回落 `precision` |
| 6 | 损坏 JSON | `false` | 损坏或格式非法 | `[]` / `precision` |

`run:false` 分支不 spawn、不调用注入 runner（单测以计数断言零调用）。

## 4. 对齐状态

### 4.1 已对齐

- 决策三要素（开关 / 名单 / 模式）读取口径与 oracle `load_auto_filter` /
  `load_selection` / `load_filter_mode` 一致；缺失 / 损坏 / 脏值回落默认。
- `mode` 缺省不传，交由 Python `load_filter_mode()` 持久化策略；显式值仅认
  `recall / precision`。
- `min_keep_ratio=0` 关闭熔断；缺省不传以保留 Python 出厂 0.05。
- 熔断语义：`aborted` 原样透出；TS 不把候选写回 `out`，产物路径以引擎返回的
  `kept_path / review_path` 为准。
- 失败隔离：任何 `ok:false` 路径（`invalid-request / not-configured / timeout /
  engine-error`）都不删除、不改写原 SRT；单测对临时 SRT 做 mtime + 内容快照比对。
- 执行环境：`spawn(executable, ['-c', SCRIPT])`，`cwd=<pythonRoot>\src`，stdin 传
  JSON，stdout 单 JSON，env 注入 `PYTHONIOENCODING / PYTHONUTF8 / VT_DATA_ROOT`。
- 超时默认 15 分钟，超时 kill 后返回 `timeout`。
- `aborted` 不伪造：缺键按引擎错误收口，不用 `false` 兜底。

### 4.2 有意偏离

- **决策层不做模板存在性过滤**：oracle `load_selection()` 会剔除已删除模板；TS
  决策只做字符串归一。存在性校验由文件层服务 `voiceprint.ts`（`normalizeSelection`）
  负责；名单里混入已删除模板时，引擎侧 `load_template` 兜底报错，走 `engine-error`。
  依据：本链路接口要求 `enabled` 为「已归一、非空的模板名」，且决策单测需要在
  不落地模板文件时验证「true + 名单 → run」。
- **阈值三级解析不下沉到 TS**：`threshold / low` 的「显式 > selection 全局覆盖 >
  模板 calib > 出厂常量」全部由 Python `resolve_thresholds` 完成；TS 只回读
  `threshold / threshold_source`。
- `skipped` 为预留错误码：决策不跑由 `resolveFilterDecision.run=false` 表达，
  `runVoiceprintFilter` 本身不产出该码。
- 报告产物（`*.报告.txt`）由引擎 `report=True` 写出，TS 不解析、不搬运。

### 4.3 未覆盖（本轮未做 / 未验证）

- **真人声「命中保留」(`keep > 0`) 分支未在真实素材上验证**：本机无人声替代素材，
  真实跑使用 3 秒正弦音轨 + 手工 6 条 SRT，6 条全部落 `review`（`keep=0`）。
- **`aborted=true` 熔断真实引擎分支未跑**：单测以注入 fake runner 覆盖 stats 透传；
  真实熔断需要保留率低于熔断线的真实素材，本轮未构造。
- **precision 模式 `_待复核.srt` 产物未在真实跑中验证**：真实跑为 recall。
- `threshold / low` 显式覆盖、模板 calib 校准值、全局覆盖三条阈值来源的实跑路径
  未逐条验证（仅回读 `threshold_source` 字段）。
- `encoder` 注入、`progress` 阶段回调、`decision_client` 影子路由、`second_voiceprint`
  影子、`keep_review` 旧 API 映射均未在 TS 侧暴露。
- 多模板并集（`templates` 长度 > 1）的真实相似度排序未用真实素材验证；类型与透传
  链路已就位。

## 5. 验证证据

### 5.1 单测

命令：

```powershell
Set-Location "D:\Agent Work\软件开发\视频工具箱-TypeScript"
$env:PATH = "$PWD\.tools\node-v24.22.3-win-x64;$env:PATH"
node --import tsx --test tools/voiceprint/filter-decide.test.ts tools/voiceprint/filter-run.test.ts tools/voiceprint/filter-real.test.ts
```

结果：**15 / 15 PASS**（决策 7、执行链 6、真实 spawn + 证据一致性 2）。

### 5.2 真实 Python 跑批

命令：`node tools/voiceprint/filter-real.mjs`（cwd=oracle `src`，`VT_DATA_ROOT` 指向
源仓根；产物全部写目标仓 `.cache/round13/voiceprint/`）。

夹具：`probe.wav`（220 Hz 正弦 3 秒，16k 单声道）、`probe.srt`（手工 6 条 cue）、
模板 `EmiMatcha`（源仓真实模板，只读）、`mode=recall`、`minKeepRatio=0`。

引擎返回（收敛后 stats，详见 `filter-real.json`）：

| 字段 | 值 |
| --- | --- |
| `total / keep / review / drop` | `6 / 0 / 6 / 0` |
| `keptTotal` | `6`（recall：`keep + review`） |
| `keepRatio` | `1.0`（= `keptTotal / total`） |
| `mode` | `recall` |
| `aborted` | `false` |
| `threshold / thresholdSource` | `0.55 / factory` |
| `templates` | `["EmiMatcha"]` |

自洽检查（mjs 内断言，全部 PASS）：`total = keep + review + drop`；recall 下
`keptTotal = keep + review`；`keepRatio ≈ keptTotal/total`；templates 回显；mode 回显。

### 5.3 隔离声明

- 源仓 `D:\Agent Work\软件开发\视频工具箱` 全程只读；未在其 `data/`、日志或临时目录
  写文件。Python 写出的 SRT / 报告 / 证据一律用绝对路径落在目标仓
  `.cache/round13/voiceprint/`。
- 未新增 IPC 通道；未改动 `subtitle-python.ts / voiceprint.ts / media-python.ts /
  library-python.ts / package.json / p0-gate.mjs / shared/types.ts`。
- 未跑 `npm run test:p0`、`npm run build`、`npm run typecheck` 全局命令。
