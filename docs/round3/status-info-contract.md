# 第三轮 · status / info 跨功能只读服务契约

- 时间：2026-11-27（UTC+8）
- 源项目：`D:\Agent Work\软件开发\视频工具箱`
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 性质：契约冻结 + 两处薄适配 + 真实只读证据 + 隔离测试。
- 通道：`status:get` → `status --json`；`info:probe` → `info <绝对路径> --json`。
- 边界：未改 Electron / React；未新增 FeatureSpec；未改注册表；未重写 ffmpeg / ffprobe；未实现首页。

## 结论

1. **现有 Python CLI 可直接复用**：`status --json` 与 `info <file> --json` 的命令名、参数、退出码、原有字段全部保留；没有新建第二套状态或媒体探测引擎。
2. **只做了两处薄适配**：`status` 增加顶层 `feature_probe` 聚合口径；`info` 的字幕分支增加数值 `duration_sec`，并把 `time_span` 修正为「最小起点 → 最大终点」。
3. **status 仍为 19 个功能**：16 个走 `importlib.util.find_spec`，2 个清单级（status / info），1 个轻量自定义探针（mcp，内部同样是 `find_spec("mcp")`）。`feature_probe` 的所有字段都不改变 `features` 数组的 19 条计数。
4. **19/19 的语义已显式降级**：`feature_probe.end_to_end = false` 是契约常量；UI 只能把它展示为“模块在位”，不能解释为“全部功能运行正常”。
5. **info 的可区分字段齐备**：`kind` 区分 subtitle / audio / video；字幕给 `n_cues`、`duration_sec`、`time_span`、`n_translated`、`format`；媒体给 `duration_sec`、`size_bytes`、`format`、`video.codec`、`audio.codec`、`n_streams`；路径统一在 `file`。
6. **错误只返回 `ok:false` 信封**：不包含 API key / Authorization / `sk-`；不触发下载、转写、AI/ASR 或模型请求。
7. **测试结果**：新增契约测试 12 项全部通过；settings 回归 35 项全部通过。

## 调用契约

```text
tools\python\python.exe src\agent_cli.py status --json
tools\python\python.exe src\agent_cli.py info <绝对路径> --json
```

| 通道 | Python 命令 | stdout | 退出码 | 说明 |
|---|---|---|---|---|
| `status:get` | `status --json` | `StatusSuccess` / `ErrorResponse` | 0 / 1 | **绝不追加 `--ping`**；不发起真实 AI/ASR 请求 |
| `info:probe` | `info <path> --json` | `InfoSubtitleSuccess` / `InfoMediaSuccess` / `ErrorResponse` | 0 / 1 | 只读本地文件；路径不存在直接失败，不探测网络 |

`--ping` 仍是 status 的既有可选能力，但**不属于本契约**：带 `--ping` 的输出会多出 `ai.ping`，JSON Schema 会拒绝它。这样可以从契约层面防止 UI 把“自检”误当成“联网验收”。

完整 schema：`contracts/status-info.schema.json`（顶层 `oneOf` 校验 status 成功、字幕 info、媒体 info、统一错误信封）。

## status 字段与探针语义

| 字段 | 类型 | 语义 |
|---|---|---|
| `ok` | `true` | 命令执行成功；不代表全部功能端到端可用 |
| `version` | `"1.0.0"` | `features._api.runtime.API_VERSION`，不是工具箱产品版本 |
| `app_root` / `data_root` / `data_dir` | 绝对路径 | 程序根 / 生效数据根 / 数据目录 |
| `python` / `tools_dir` | 绝对路径 | 解释器 / tools 目录 |
| `ffmpeg` / `ffprobe` / `yt_dlp` / `deno` | 字符串 | 在位路径；缺失时是中文说明（以“缺失”开头） |
| `tools_files` | 字符串数组 | tools 目录前 20 项，仅展示 |
| `ai.configured` | 布尔 | `base_url + api_key + model` 齐备；不返回密钥 |
| `ai.base_url` / `model` / `vision_model` | 字符串 | 当前配置；不含密钥 |
| `ai.asr.mode` / `base_url` / `model` / `ready` | 字符串或 null / 布尔 | ASR 配置快照；`ready` 只表示配置就绪 |
| `features` | 19 条数组 | 每条 `{id, title, available, detail}`；`detail` 是探针证据（模块名 /「清单级功能」/ mcp SDK 在位 / 失败原因） |
| `feature_probe` | 对象 | 探针口径聚合；见下 |

### `feature_probe` 是本次唯一新增的 status 字段

```json
{
  "method": "find_spec",
  "scope": "module_presence",
  "end_to_end": false,
  "count": 19,
  "available": 19,
  "methods": {"find_spec": 16, "manifest": 2, "check": 1, "unavailable": 0},
  "note": "available=true 仅表示后端模块可定位（默认 find_spec；status/info 为清单级功能；mcp 为轻量 SDK 探针），不代表功能已端到端运行或验收。"
}
```

口径拆解：

| `methods` 键 | 数量 | 实际实现 | 含义 |
|---|---:|---|---|
| `find_spec` | 16 | `importlib.util.find_spec(backend)` | 只查后端模块可定位，不 import、不联网、零副作用 |
| `manifest` | 2 | `backend=""`，无 `check` | status / info 是清单级功能，探针固定返回「清单级功能」 |
| `check` | 1 | `features.mcp.feature:_probe` | mcp 的轻量 SDK 探针；内部同样只做 `find_spec("mcp")` |
| `unavailable` | 0 | 清单发现失败条目 | 单包损坏被注册表隔离后的计数 |

**禁止的 UI 解释**：

- ❌ “19/19 功能运行正常”
- ❌ “全部功能已验收”
- ❌ “AI / ASR 可用”（`ready` 只是配置就绪，连通性必须另行触发 `--ping`）
- ✅ “19/19 模块在位（find_spec 探针，非端到端验收）”

`feature_probe` 在功能清单发现异常时仍存在：`count=0`、`available=0`、`methods` 全 0，并带 `error`；此时 `features` 仍是既有 `{"error": ...}` 形状，UI 应显示“功能清单发现失败”，不能显示“0/0 全部正常”。

## info 字段与时长语义

### 字幕分支

```json
{
  "ok": true,
  "file": "…\\fixture_bi.srt",
  "kind": "subtitle",
  "format": "srt",
  "n_cues": 142,
  "time_span": "00:00:00.000 → 00:00:59.500",
  "duration_sec": 59.5,
  "n_translated": 0
}
```

| 字段 | 语义 |
|---|---|
| `file` | `os.path.abspath` 后的绝对路径 |
| `kind` | 固定 `subtitle` |
| `format` | 字幕后缀：`srt` / `ass` / `vtt` / `ssa` / `txt` / `json` |
| `n_cues` | `ASRData.from_subtitle_file` 解析后的有效 cue 数；空文本段会被过滤 |
| `time_span` | 展示串，取**最小 `start_time` → 最大 `end_time`**；无 cue 时为空串 |
| `duration_sec` | **数值时长** = `max(end_time) / 1000`，四舍五入 3 位；无 cue 时为 `null` |
| `n_translated` | `translated_text` 非空的 cue 数 |

`duration_sec` 是本次新增的字幕字段，用于修复此前只有 `time_span` 字符串、UI 无法排序/比较的问题。`time_span` 同时修正为整体时间轴起止：旧实现取“排序后最后一条的 end”，在重叠 cue 或异常夹具上会得到小于真实终点的值（本夹具旧值为 `00:00:01.500`，修正后为 `00:00:59.500`）。

### 媒体分支

```json
{
  "ok": true,
  "file": "C:\\Windows\\Media\\Windows Navigation Start.wav",
  "kind": "audio",
  "duration_sec": 0.064,
  "size_bytes": 11340,
  "format": "wav",
  "video": null,
  "audio": {"codec": "pcm_s16le", "channels": 2, "sample_rate": 44100},
  "n_streams": 1
}
```

| 字段 | 语义 |
|---|---|
| `kind` | `audio` / `video`；未知扩展名时由 ffprobe `format_name` 判定 |
| `duration_sec` | ffprobe `format.duration`，四舍五入 3 位；缺失为 `null` |
| `size_bytes` | ffprobe `format.size`；缺失为 `null` |
| `format` | ffprobe `format_name`（容器格式）；缺失为 `null` |
| `video` | 无视频流时为 `null`；否则 `{codec, width, height, fps}` |
| `audio` | 无音频流时为 `null`；否则 `{codec, channels, sample_rate}` |
| `n_streams` | ffprobe 报告的总流数 |

“编码”在契约中的落点：字幕看 `format`（字幕编码/容器后缀）；媒体看 `format`（容器）+ `video.codec` / `audio.codec`（流编码）。

## Python → TS 字段映射

> TS 侧已在 `src/main/services/status.ts`、`src/main/services/info.ts` 做类型化归一；本表冻结的是映射关系，不是要求 TS 逐字段照搬。

### status → `StatusSnapshot`

| Python 原始字段 | TS 字段 | 处理 |
|---|---|---|
| `version` | `version` | 原样 |
| `app_root` | `appRoot` | 原样 |
| `data_root` | `dataRoot` | 原样 |
| `data_dir` | `dataDir` | 原样 |
| `python` | `python` | 原样 |
| `tools_dir` | `toolsDir` | 原样 |
| `tools_files` | `toolsFiles` | 只保留字符串项 |
| `ffmpeg` | `ffmpeg: {detail, available}` | `available = 非空且不以“缺失”开头` |
| `ffprobe` | `ffprobe: {detail, available}` | 同上 |
| `yt_dlp` | `ytDlp: {detail, available}` | 同上 |
| `deno` | `deno: {detail, available}` | 同上 |
| `ai.configured` | `ai.configured` | 布尔 |
| `ai.base_url` | `ai.baseUrl` | 原样 |
| `ai.model` | `ai.model` | 原样 |
| `ai.vision_model` | `ai.visionModel` | 原样 |
| `ai.asr.mode` | `ai.asr.mode` | 原样 |
| `ai.asr.base_url` | `ai.asr.baseUrl` | 原样 |
| `ai.asr.model` | `ai.asr.model` | 原样 |
| `ai.asr.ready` | `ai.asr.ready` | 布尔 |
| `features` | `features` | 同字段直映；对象 `{error}` 时降为 `[]` 并填 `featuresError` |
| `feature_probe.method` | `probe` | TS 当前固定 `'find_spec'`，与契约一致；后续可改为读取该字段 |
| `feature_probe.end_to_end` | 不新增字段 | UI 必须用文案/提示表达“非端到端验收” |

### info → `MediaInfo`

| Python 原始字段 | TS 字段 | 备注 |
|---|---|---|
| `file` | `path` | 绝对路径 |
| `kind` | `kind` | `subtitle` / `audio` / `video` |
| `format` | `format` | null 降为 `''` |
| `duration_sec` | `durationSec` | 字幕与媒体都有；缺失为 `null` |
| `size_bytes` | `sizeBytes` | 字幕当前不提供，TS 为 `null` |
| `video.codec/width/height/fps` | `video` | 无视频流时 `null` |
| `audio.codec/channels/sample_rate` | `audio` | `sample_rate` → `sampleRate` |
| `n_streams` | `nStreams` | 媒体才有 |
| `n_cues` | `nCues` | 字幕才有 |
| `time_span` | `timeSpan` | 字幕展示串 |
| `n_translated` | `nTranslated` | 字幕才有 |

`info` 缺少 `file` 或 `kind` 时，TS 必须返回 `python-contract` 失败，不得渲染半成品。

## 错误契约

| 场景 | 退出码 | JSON | 说明 |
|---|---:|---|---|
| 文件不存在 | 1 | `{"ok": false, "error": "文件不存在：<绝对路径>"}` | 不启动 ffprobe / 解析 |
| 无法识别的扩展名且 ffprobe 失败 | 1 | `{"ok": false, "error": "无法识别的文件类型：<ext>"}` | 不联网 |
| ffprobe 解析失败 | 1 | `{"ok": false, "error": "ffprobe 解析失败：<路径>"}` | 本地子进程 |
| 字幕解析失败 | 1 | `{"ok": false, "error": "字幕解析失败：<异常>"}` | `ASRData` 抛出 |
| status 命令异常 | 1 | `{"ok": false, "error": "<异常>"}` | `_api.dispatch` 兜底 |
| status 功能清单发现失败 | 0（status 本体仍成功） | `features: {"error": "..."}` + `feature_probe.error` | 单包损坏被隔离，UI 显示“清单发现失败” |

约束：

- `ok:false` 一律是单个 JSON 对象；stdout 不混入日志（日志走 stderr）。
- 错误文本只含路径 / 扩展名 / 异常摘要；不返回 `api_key`、`asr_api_key`、`Authorization`、`Bearer `、`sk-`。
- 错误路径不会触发下载、转写、翻译、校准、AI/ASR 或任何模型请求。

真失败样例：`docs/round3/info-error.json`。

## 只读证据

### 真实命令

```text
$ tools\python\python.exe src\agent_cli.py status --json
EXIT=0
ok=true
features=19
feature_probe.method=find_spec
feature_probe.end_to_end=false
feature_probe.count=19
feature_probe.available=19
feature_probe.methods={"find_spec":16,"manifest":2,"check":1,"unavailable":0}
ai.ping=<不存在>
```

```text
$ tools\python\python.exe src\agent_cli.py info "…\fixture_bi.srt" --json
EXIT=0
ok=true
kind=subtitle
format=srt
n_cues=142
duration_sec=59.5
time_span=00:00:00.000 → 00:00:59.500
n_translated=0
```

```text
$ tools\python\python.exe src\agent_cli.py info "Z:\definitely-missing\no-such-file.srt" --json
EXIT=1
ok=false
error=文件不存在：Z:\definitely-missing\no-such-file.srt
```

媒体样例：

```text
$ tools\python\python.exe src\agent_cli.py info "C:\Windows\Media\Windows Navigation Start.wav" --json
EXIT=0
ok=true
kind=audio
duration_sec=0.064
size_bytes=11340
format=wav
audio.codec=pcm_s16le
n_streams=1
```

原始 JSON：`docs/round3/status-success.json`、`info-subtitle-success.json`、`info-media-success.json`、`info-error.json`。

### 隔离断言

| 断言 | 做法 | 结果 |
|---|---|---|
| 无 Qt | 子进程 import `features._api.commands.status|info` 后检查 `sys.modules` | `PySide6` / `vt_app` 均未出现 |
| 无网络 | mock `socket.create_connection` 抛 `AssertionError` 后调用 `run()` | status 19 条、info 142 cue 均正常 |
| 无写入 | `data\ai_config.json`、`data\credentials.json`、`data\config.json` 的 `st_mtime_ns` 前后比对 | 完全一致 |
| 无 `--ping` | 真实 status 输出不含 `ai.ping`；schema 的 `additionalProperties:false` 拒绝 `ping` | 通过 |
| 无凭据 | 所有成功/失败样例扫描 `api_key` / `asr_api_key` / `Authorization` / `Bearer ` / `sk-` | 均未命中 |
| 19 计数 | `features` 数组长度、唯一 id 数、`feature_probe.count` 三者相等 | 19 / 19 / 19 |
| 142 cue | `info` 真实运行 + 样例双校验 | 142 |

## 测试命令与结果

```text
cd D:\Agent Work\软件开发\视频工具箱
tools\python\python.exe -m unittest tests.test_status_info_contract -v
```

结果：`Ran 12 tests ... OK`（exit 0）。

```text
tools\python\python.exe -m unittest tests.test_settings_service -v
```

结果：`Ran 35 tests ... OK`（exit 0），status/info 改动未破坏第二轮设置服务。

## 产物路径

| 产物 | 路径 |
|---|---|
| JSON 契约 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\contracts\status-info.schema.json` |
| 本文档 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round3\status-info-contract.md` |
| status 薄适配 | `D:\Agent Work\软件开发\视频工具箱\src\features\_api\commands\status.py` |
| info 薄适配 | `D:\Agent Work\软件开发\视频工具箱\src\features\_api\commands\info.py` |
| 契约测试 | `D:\Agent Work\软件开发\视频工具箱\tests\test_status_info_contract.py` |
| 真实样例 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round3\*.json` |
| 验收记录 | `D:\Agent Work\软件开发\视频工具箱-TypeScript\docs\round3\verification.txt` |

## 验收对照

| # | 验收项 | 证据 |
|---|---|---|
| 1 | `status --json` 实跑成功，19/19 语义准确 | 真实样例 + 12 项测试；`feature_probe` 16/2/1/0 与 19 条计数 |
| 2 | `info fixture_bi.srt --json` 仍为 142 cue | 真实运行 + 样例 + 测试断言 `n_cues=142` |
| 3 | 成功与失败样例均过 JSON Schema | `jsonschema` Draft 2020-12 校验四份样例；失败样例走 `ErrorResponse` |
| 4 | 无 Qt、无写入、无真实网络 | 子进程 `sys.modules`、socket mock、真实配置文件 mtime 对照 |
| 5 | 不新增 FeatureSpec / 不改 19 计数 | `features` 数组仍 19；未改 `features/_registry.py` 与 `features/status|info/feature.py` |
| 6 | 不泄露凭据 | 全部样例扫描五个敏感片段均未命中；`status` 只返回 `ai.configured` 与 URL/model |
| 7 | 不启动下载 / 转写 / 模型请求 | 命令只走 `status` / `info`；`--ping` 不在契约内；测试 mock 网络 |

## 已知边界与风险

1. **`feature_probe.method` 是默认方法，不是全部 19 项的等价描述**：16 项 find_spec、2 项清单级、1 项 mcp 轻量 check；`methods` 字段必须一起看。
2. **status 的 `requires` 不参与硬阻断**：`ffmpeg` / `yt_dlp` 等缺失只影响对应功能，不会让 status 失败；UI 不应把“工具缺失说明”当成 status 失败。
3. **info 的 `duration_sec` 对字幕是时间轴终点，不是 cue 时长总和**：字幕 cue 可以重叠，长字幕的 `duration_sec` 可能小于各 cue 时长之和。
4. **字幕 `size_bytes` 未提供**：TS `MediaInfo.sizeBytes` 对字幕为 `null`；如后续需要文件体积，应在 info 契约 v2 统一增加，不在本轮临时拼字段。
5. **`info` 的扩展名白名单是既有行为**：`.txt` / `.json` 会按字幕解析，格式不匹配时返回 `字幕解析失败`；不会回退成网络探测。
6. **`--ping` 输出不符合本 schema**：这是故意的契约边界；设置页/首页的连通性测试必须走独立的 AI 测试通道，不能复用 `status:get`。
7. **TS 侧并行集成**：`src/main/services/status.ts` / `info.ts` 已在同轮接线；本契约不修改 Electron / React，若 TS 后续调整归一字段，需保持本表映射不变。现有 `ipc-registry.test.ts` 的字幕 fake payload 仍按旧形状（缺 `duration_sec`），其 `durationSec=null` 断言只验证归一化容错；真实 CLI 已返回 `59.5`，接线验收应以 `docs/round3/info-subtitle-success.json` 为准。
8. **TS 归一化尚未透传 `feature_probe` 全文**：当前 `StatusSnapshot` 只有 `probe:'find_spec'`，没有 `end_to_end` / `note`。若 UI 要显示完整口径（“模块在位，非端到端验收”），TS 侧需在 `src/main/services/status.ts` 增加只读字段或使用固定文案；本轮按边界未改 Electron / React。

## 明确未做

- 未修改 Electron / React / preload / IPC 注册代码。
- 未新增 `FeatureSpec`，未改变 `features` 的 19 功能计数。
- 未重写 ffmpeg / ffprobe 或媒体注册表。
- 未实现首页。
- 未执行下载、转写、翻译、校准、AI/ASR 测试或任何真实模型请求。
