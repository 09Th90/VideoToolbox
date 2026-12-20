# ADR-0002：Round5 媒体服务契约、通道与 panel 装配冻结

- 状态：**接受（Accepted）/ 冻结**
- 日期：2026-11-28
- 范围：视频工具箱-TypeScript 的 download / merge / split 服务边界与积木装配；不改 React 页面、不改 IPC 实现、不改任何 Python 媒体引擎。
- 契约：`contracts/media-service.schema.json`；`contracts/feature.schema.json`（panel 修订案）
- 盘点：`docs/round5/engine-inventory.md`
- 前置：I3 已验收（20 业务通道、门禁 0/0、TS 字幕引擎已退役）；Round5 只冻结，不实现页面。

---

## 1. 背景

现状与问题：

1. `DownloadPage.tsx` 是纯 mock，路径、队列、画质、任务状态都是硬编码示例；没有真实 download/merge/split 通道。
2. Python 源工程已有权威实现：
   - download：`core/download/job.py:run_download_job`（job）与 `features/_api/commands/download.py`（legacy 同源）；画质探测 `ytdlp_util.parse_qualities`。
   - merge：`core/download/media.py:merge_pair`（视频 + 独立音轨，可选 SRT/ASS）；**不是 concat，也没有独立 CLI**。
   - split：`features/split/video_split.py:split_video`（copy → MKV → H.264 三级回退，逐段可播校验）；GUI 与 CLI 同源。
3. 学习库隔离遗留已在本轮修复：`_subtitle_service.py:_learned_kb()` 不再跟随 cwd，改按 `VT_DATA_ROOT > data_dir.txt > 程序根` 的数据根解析；TS 测试 harness 注入 `VT_NO_SYNC=1`、`VT_NO_CALIB_SYNC=1` 与临时 `VT_DATA_ROOT`，Python 负例断言真实库 mtime/SHA256 前后一致。
4. 若不冻结，R5 实现会在四个地方各猜一套：取消到底杀不杀进程、队列上限多少、输出目录谁说了算、merge/split 怎么装进下载页。

---

## 2. 约束（不可协商）

1. 不新写第二套媒体引擎：download 走 `run_download_job`/legacy 同源；merge 走 `merge_pair`；split 走 `split_video`。
2. 不改 React/IPC 生产代码；本 ADR 只冻结契约、DTO、通道表与 panel 修订案。
3. 不改 `merge_pair` / `split_video` / `run_download_job` 的参数与行为；发现的行为差异只记录、不修。
4. 真实外网下载不在验收范围；R5 用本地 HTTP mock（HLS/直链）验证链路。
5. 输出目录唯一真源是 Python `dirs.download`；TS 不得用 `DownloadPage.tsx` 里的 mock 路径。
6. 测试期间真实学习库零写入；任何新测试必须沿用既有隔离环境。
7. 业务通道 20→25；事件仍走既有 `subtitle:log` / `subtitle:progress`，只新增 `download` scope。

---

## 3. 决策总览

| 编号 | 决策 | 结果 |
|---|---|---|
| D1 | 进程模型 | 与 subtitle-service 相同：一次 op 一个 Python 子进程；stdin 一个 JSON；stdout 恰好一个响应；stderr NDJSON |
| D2 | 信封 | `version=1.0.0`、`requestId`、`op`、`ok/status/error/result`；成功 `status=ok`，失败 `failed/timeout/canceled`，部分成功 `status=partial` |
| D3 | op 集合 | 五类：`download-probe`、`download-run`、`download-cancel`、`merge-run`、`split-run` |
| D4 | 取消 | 跨进程取消文件：`<数据根>/data/media_jobs/<sha256(jobId)[:24]>/cancel.request`；run 轮询 500ms，杀进程树并按 `_cleanup_cancelled` 清理；cancel op 幂等 |
| D5 | 队列 | TS 主进程持有队列；默认 2，硬范围 1–6；调低不打断运行中任务；FIFO；重复任务拒绝 |
| D6 | 输出目录 | `dirs.download`（Python 设置）为父目录真源；服务再建 `<sanitize(title)>` 任务文件夹并唯一化；merge/split 默认目录按各自引擎口径 |
| D7 | 通道 | 新增 5 个业务通道：`download:probe`、`download:start`、`download:cancel`、`merge:run`、`split:run`；20→25 |
| D8 | merge 行为 | 保留 `merge_pair` 原样；SRT 软字幕受 `-shortest` 影响可能截短，服务回传实际产物时长并在偏差 >3s 时 warning |
| D9 | panel | merge/split 声明 `showInNav:false` + `panel{host,slot,order,label}`；download 页经 `shell.listPanels()`/`shell.mountPanel()` 装配；禁止兄弟 import |
| D10 | 积木形态 | 三个独立目录 `features/download`、`features/merge`、`features/split`；merge/split 不注册导航；download 保持导航首项 |
| D11 | 事件 | 不新增事件通道；`LogScope` 增加 `download`；三个功能的事件全部用 `scope:"download"` |
| D12 | 超时/心跳 | 探测 120s；下载/合并/切片的整批默认 0（看门狗 180s 无事件杀进程树）；取消 30s；响应 32 MiB 上限 |
| D13 | 失败语义 | 全失败 `status=failed` + `result:null`；部分成功 `status=partial` + `result` 保留已成功产物；适配层不得把 partial 当成功 |
| D14 | 不改引擎 | merge/split 的实现落点与参数冻结在 engine-inventory；R5 实现只做服务壳与 DTO 还原 |

---

## 4. 服务协议（D1–D3）

### 4.1 进程模型

- 每次 op 启动一个 Python 子进程：调用方写一个 UTF-8 JSON 到 stdin 并关闭；服务写一个响应 JSON 到 stdout 后退出。
- 不设 daemon、不跨请求缓存状态、不共享密钥；`requestId` 只用于日志关联。
- 退出码不是业务语义唯一依据；以 stdout 信封为准。进程被杀/未写出响应时，由 supervisor 合成 `timeout` 或 `internal` 信封。
- 单条响应 JSON 独立上限 32 MiB（不含 stderr）；超限 `response-too-large`。
- 32 MiB 只约束 stdout；stderr 每行必须是一个 NDJSON 对象，禁止裸文本。

### 4.2 请求信封

```json
{
  "version": "1.0.0",
  "requestId": "dl-20261128-001",
  "op": "download-run | download-probe | download-cancel | merge-run | split-run",
  "params": { }
}
```

- `requestId` 允许 `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`。
- `params` 字段由 schema 的 `$defs/*Params` 冻结，`additionalProperties:false`。
- `download-run` 的 `jobId` 必填，建议等于 `requestId`；取消用它定位任务目录。

### 4.3 响应信封

成功：

```json
{
  "version": "1.0.0",
  "requestId": "dl-20261128-001",
  "op": "download-run",
  "ok": true,
  "status": "ok",
  "error": null,
  "result": { "jobId": "dl-20261128-001", "title": "Demo", "durationSec": 125.5, "dir": "D:\\downloads\\Demo", "video": "D:\\downloads\\Demo\\Demo.mp4", "nFiles": 3 }
}
```

失败/超时/取消：

```json
{
  "version": "1.0.0",
  "requestId": "dl-20261128-003",
  "op": "download-run",
  "ok": false,
  "status": "canceled",
  "error": {
    "code": "canceled",
    "message": "用户已取消下载，未完成文件已清理。",
    "detail": null,
    "retryable": false,
    "partialOutput": false
  },
  "result": null
}
```

部分成功（merge/split）：

```json
{
  "version": "1.0.0",
  "requestId": "split-002",
  "op": "split-run",
  "ok": false,
  "status": "partial",
  "error": { "code": "partial", "message": "1/2 段未能产出可播放文件。", "detail": "第 2 段：copy 校验不过且重编码失败", "retryable": false, "partialOutput": true },
  "result": { "source": "D:\\素材\\ep01.mp4", "outDir": "D:\\Data\\data\\agent_out\\ep01_split", "plannedSegments": 2, "segments": 1, "outputs": [ ... ], "warnings": [], "failed": [ ... ] }
}
```

### 4.4 错误码

在 subtitle-service 既有错误码之外，媒体服务新增：

| code | 触发 | retryable |
|---|---|---|
| `probe-failed` | yt-dlp 提取失败/无返回 | true |
| `no-quality` | 无 >=720p 可选画质 | false |
| `format-not-found` | 请求的 formatId 在本次提取中不存在 | false |
| `download-failed` | 下载失败（网络/风控/磁盘） | 视原因 true |
| `duplicate-queue` | 同 url+formatId/height 已在队列 | false |
| `merge-failed` | 全部配对失败 | false |
| `split-failed` | 全部分段失败 | false |

复用：`invalid-request`、`not-found`、`unreadable`、`parse-error`、`settings-not-ready`、`engine-unavailable`、`output-exists`、`output-conflict`、`invalid-output`、`response-too-large`、`engine-error`、`timeout`、`canceled`、`internal`。

- `message` 必须中文、已脱敏。
- `detail` 可空，禁止出现密钥、cookie、完整 URL 查询串。
- `partialOutput=true` 时，适配层不得把产物当成功；UI 必须显示“未完成/部分产物”。

### 4.5 日志 / 进度 / 心跳

- stderr 每行：`{"type":"log","requestId","seq","ts","level","scope":"download","message"}`。
- 进度：`{"type":"progress","requestId","seq","ts","scope":"download","label","current","total","pct":0-100}`。
- `seq` 从 1 单调递增；`ts` 为 ISO-8601（UTC）。
- 心跳：长任务每 15s 至少一条 log（无进度时 `level:"dim"`、`message:"[心跳] …"`）；下载探测每 10s。
- 事件只走 `subtitle:log` / `subtitle:progress`，payload 增加 `scope:"download"`；**不新增事件通道、不计业务通道**。

### 4.6 超时表

| op | 默认 timeoutMs | 心跳 | 看门狗（无任何 stderr 事件） | 超时后 |
|---|---:|---:|---:|---|
| `download-probe` | 120000 | 10s | 120s | supervisor 杀进程树 → `status=timeout` |
| `download-run` | 0 | 15s | 180s | 杀进程树 → `status=timeout`；`partialOutput` 按目录内容 |
| `download-cancel` | 30000 | 不需要 | 30s | `status=timeout`；取消请求可能已写入，调用方可重试 |
| `merge-run` | 0 | 15s/对 | 180s | 杀 ffmpeg → `status=timeout`；已有产物标 partial |
| `split-run` | 0 | 15s/段 | 180s | 杀 ffmpeg → `status=timeout`；已有段标 partial |

- `timeoutMs` 显式值优先于默认值；`0` 表示不设硬截止，只靠心跳/看门狗。
- 超时信封由**调用方**合成，不要求被杀进程自己写 stdout。

---

## 5. 五类 op（D3）

### 5.1 `download-probe`

请求 `params`：`{url, timeoutMs?}`。

结果：

```json
{
  "title": "Demo Clip",
  "durationSec": 125.5,
  "webpageUrl": "https://example.com/watch?v=demo",
  "formats": [
    { "formatId": "137", "height": 1080, "fps": 30, "filesize": 52428800, "filesizeApprox": null, "ext": "mp4", "vcodec": "avc1.640028", "acodec": "none" }
  ],
  "recommendedFormatId": "137"
}
```

冻结规则：

1. 只返回 `height >= 720`；低于 720 一律不出现。
2. 每个高度只保留一档：优先 `fps > 30`，再取 `filesize`（缺失用 `filesize_approx`）最大者；按 height 降序。
3. `formats` 为空 → `status=failed`、`code=no-quality`，不得返回空成功。
4. `recommendedFormatId` = 第一档。
5. 复用 `fetch_info_json` + `parse_qualities`；TS 不做二次挑选。
6. 探测不落盘到用户目录；临时信息文件由 Python 自己管理（若实现需要缓存，放 `<数据根>/data/media_cache/` 并在 24h 后清理）。

### 5.2 `download-run`

请求 `params`：

```json
{
  "jobId": "dl-20261128-001",
  "url": "https://example.com/watch?v=demo",
  "formatId": "137",
  "height": null,
  "dir": null,
  "withSubs": true,
  "timeoutMs": 0
}
```

冻结规则：

1. `formatId` 非空时优先；服务重新提取并校验该 id 仍存在，否则 `format-not-found`。
2. `formatId` 为空时按 `height` 选择：达标中优先 60fps，再取文件最大者；`height=null` = 最佳。
3. `dir=null` → Python `get_saved_download_dir()`（`dirs.download`，缺省 `<数据根>/downloads`）。
4. **任务文件夹始终由服务创建**：`<父目录>/<sanitize_folder_name(title)>`；冲突 `name (2)`、`name (3)`…；空文件夹复用。`result.dir` 是任务文件夹，不是父目录。
5. `withSubs=true` 时下载可用字幕并做滚动字幕归一；字幕失败不阻断视频成功，只记 warning。
6. 成功的 `result.video` 必须是任务文件夹内的成品视频；`nFiles` 统计任务文件夹内所有文件（含 `视频信息.txt`、封面）。
7. `download-run` 的 stdout 只在任务终态写一次；运行期进度/日志全走 stderr。
8. 失败时 `result:null`；`partialOutput` 按任务文件夹内是否残留成品/半成品设置。
9. 真实外网下载不在 R5 验收；本地 HTTP mock 已验证直链与 HLS。

### 5.3 `download-cancel`（取消语义冻结）

请求 `params`：`{jobId, waitMs=5000, timeoutMs=30000}`。

任务目录与文件：

```
<数据根>/data/media_jobs/<sha256(jobId)[:24]>/
  job.json          # {version, jobId, requestId, pid, state, startedAt, updatedAt, dir}
  cancel.request    # {requestedAt, requestId, reason?}
```

- 目录名用 `sha256(jobId)` 前 24 位十六进制，**不把 raw jobId 拼进路径**，避免 `:` 等非法字符。
- `download-run` 启动即写 `job.json`（`state:"running"`），每 5s 更新 `updatedAt`；终态写 `completed/failed/cancelled`。
- `download-cancel` 写 `cancel.request`；`download-run` 每 500ms 轮询：
  1. 若仍在提取/下载：设置 cancel 事件；`StreamingRunner` 杀 yt-dlp 进程树；
  2. 按 `DownloadJob._cleanup_cancelled()` 清理 `.part/.ytdl/.vtdl.*/.npe_*` 等临时文件；空任务文件夹删除；
  3. 写 `state:"cancelled"`；stdout 返回 `status=canceled`、`code=canceled`。
- `download-cancel` 等待 `waitMs`：
  - 任务进入终态 → `state` = `cancelled/completed/failed`；
  - 仍未终态 → `state:"cancelling"`、`accepted:true`（不报错）；
  - 目录不存在 → `state:"not-running"`、`accepted:false`（幂等，不报错）；
  - 重复取消已终态任务 → `accepted:false` + 实际终态。
- `accepted` 定义为“请求到达时任务处于非终态”。
- 已产出的成品不删除；`partialOutput=true` 表示任务目录仍有文件，UI 必须提示“已取消，存在残留”。
- 队列中的任务（尚未 spawn 服务）由 TS 队列直接取消，不调用本 op；只有已 spawn 的运行中任务才调用。
- 任务目录 TTL：TS 主进程在应用启动时删除 24h 前的 `media_jobs/*`；服务本身不主动清理别人的目录。

### 5.4 `merge-run`

请求 `params`：

```json
{
  "mode": "auto",
  "inputDir": "D:\\素材\\待合并",
  "pairs": [],
  "selection": [],
  "outDir": null,
  "assMode": "burn",
  "force": false,
  "timeoutMs": 0
}
```

冻结规则：

1. `mode=auto`：`inputDir` 必填；服务调用 `scan_media` + `smart_pair`；`pairs` 必须为空。
   - `selection` 非空 → 只合成这些视频绝对路径对应的行；
   - `selection` 为空 → 只合成 `perfect/duration`；`force=true` 才包含 `name_only`。
2. `mode=manual`：`pairs` 至少 1；`inputDir` 必须 null；`selection` 必须为空；`force` 必须 false。
3. `outDir=null`：auto → `<inputDir>/合成结果`；manual → 第一条视频所在目录。
4. 输出名：`<video stem>_merged.mp4`；冲突 `_1`、`_2`…（从 1 开始）；ASS+mkv 时扩展名改 `.mkv`。
5. 音频：`audioType=auto` → `probe_audio_codec`；aac → m4a（copy），其他 → weba（AAC 192k）。auto 模式用 `smart_pair` 给出的 `audioType`，不再二次探测。
6. 字幕：SSA 归一 ass；vtt/sub/smi/lrc 视为无字幕并记 warning；ASS+`ignore` 直接丢弃。
7. `assMode=burn` 只对 ASS 生效（视频重编码 H.264 CRF18）；SRT 始终 `mov_text` 软字幕。
8. 手动模式首次 copy 失败 → 重编码 H.264 重试一次；自动模式**不重试**（与 GUI `_merge_worker` 一致）。`item.mode` 记录 `copy/reencode/mkv/burn/none`。
9. `result` 必带每项 `durationSec`（ffprobe 实际产物时长，不是源时长）；SRT 受 `-shortest` 影响可能截短，若 `sourceDuration - outputDuration > 3s`，`warnings` 追加一条中文提示。
10. 全部失败 → `merge-failed`、`result:null`；部分成功 → `partial` + 已成功项；`failCount` 为失败数。
11. 复用 `merge_pair`；禁止 concat、禁止新引擎。

### 5.5 `split-run`

请求 `params`：

```json
{
  "file": "D:\\素材\\ep01.mp4",
  "points": "00:00:00, 00:12:30",
  "durations": null,
  "mode": "auto",
  "verify": "quick",
  "out": null,
  "timeoutMs": 0
}
```

冻结规则：

1. `points` 与 `durations` 恰好一个非空；两个都给或都不给 → `invalid-request`。
2. `mode` 默认 `auto`；`verify` 默认 `quick`；`out=null` → `<数据根>/data/agent_out/<stem>_split`。
3. 复用 `probe_media` → `plan_split` → `split_video`；TS 不重写切点、不重写校验。
4. `result.plannedSegments` 是方案段数；`result.segments` 是实际通过校验的段数（= outputs.length）。
5. 部分段失败 → `partial` + `failed[]`（index/start/end/error）；全部失败 → `split-failed`、`result:null`。
6. 每段必须带 `verified:true`；未过校验的段不得出现在 `outputs`。
7. 取消：R5 不支持外部取消 split；`video_split` 内部的 `cancel` 只用于测试/内部调用。

---

## 6. 业务通道：20 → 25（D7）

### 6.1 新增通道（逐条冻结）

追加到 `src/shared/ipc-contract.ts` 的 `IpcContract`：

```ts
'download:probe': { args: [url: string]; result: DownloadProbeResult }
'download:start': { args: [options: DownloadStartOptions]; result: DownloadRunResult }
'download:cancel': { args: [options: DownloadCancelOptions]; result: DownloadCancelResult }
'merge:run': { args: [options: MergeRunOptions]; result: MergeRunResult }
'split:run': { args: [options: SplitRunOptions]; result: SplitRunResult }
```

`FEATURE_IPC_CHANNELS` 追加：

```ts
download: ['download:probe', 'download:start', 'download:cancel'],
merge: ['merge:run'],
split: ['split:run']
```

合计：config 2 + ffmpeg 1 + subtitle 5 + calib 2 + translate 1 + transcribe 1 + compose 1 + settings 4 + status 1 + info 1 + dialog 1 + **download 3 + merge 1 + split 1 = 25**。

### 6.2 DTO（冻结字段）

```ts
export type MediaStatus = 'ok' | 'partial' | 'failed' | 'timeout' | 'canceled'

export interface MediaServiceError {
  code: string
  message: string
  detail: string | null
  retryable: boolean
  partialOutput?: boolean
}

export interface DownloadFormatOption {
  formatId: string
  height: number
  fps: number | null
  filesize: number | null
  filesizeApprox: number | null
  ext: string | null
  vcodec: string | null
  acodec: string | null
}

export interface DownloadStartOptions {
  jobId: string
  url: string
  formatId?: string | null
  height?: number | null
  dir?: string | null
  withSubs?: boolean
  timeoutMs?: number
}

export interface DownloadCancelOptions {
  jobId: string
  waitMs?: number
  timeoutMs?: number
}

export interface MergeRunOptions {
  mode: 'auto' | 'manual'
  inputDir?: string | null
  pairs?: MergePairDto[]
  selection?: string[]
  outDir?: string | null
  assMode?: 'burn' | 'mkv' | 'ignore'
  force?: boolean
  timeoutMs?: number
}

export interface SplitRunOptions {
  file: string
  points?: string | null
  durations?: string | null
  mode?: 'copy' | 'auto' | 'encode'
  verify?: 'quick' | 'full'
  out?: string | null
  timeoutMs?: number
}
```

结果 DTO：

```ts
export type DownloadProbeResult =
  | { ok: true; title: string; durationSec: number | null; webpageUrl: string | null; formats: DownloadFormatOption[]; recommendedFormatId: string; error: null }
  | { ok: false; status: 'failed' | 'timeout'; error: MediaServiceError }

export type DownloadRunResult =
  | { ok: true; status: 'ok'; jobId: string; title: string; durationSec: number | null; dir: string; video: string; nFiles: number; error: null }
  | { ok: false; status: 'failed' | 'timeout' | 'canceled'; jobId: string; error: MediaServiceError }

export type DownloadCancelState = 'cancelled' | 'cancelling' | 'completed' | 'failed' | 'not-running'

export type DownloadCancelResult =
  | { ok: true; jobId: string; accepted: boolean; state: DownloadCancelState; error: null }
  | { ok: false; status: 'failed' | 'timeout'; jobId: string; error: MediaServiceError }
```

`MergeRunResult` / `SplitRunResult` 的完整 DTO（字段与 schema 一一对应，禁止增删）：

```ts
export interface MergePairDto {
  video: string
  audio: string
  subtitle?: string | null
  subtitleType?: 'srt' | 'ass' | null
  audioType?: 'auto' | 'm4a' | 'weba'
}

export interface MergeItemDto {
  video: string
  audio: string
  subtitle: string | null
  subtitleType: 'srt' | 'ass' | null
  output: string | null
  ok: boolean
  mode: 'copy' | 'reencode' | 'mkv' | 'burn' | 'none'
  durationSec: number | null
  size: number | null
  error: string | null
}

export interface MergeResultDto {
  mode: 'auto' | 'manual'
  outDir: string
  okCount: number
  failCount: number
  items: MergeItemDto[]
  warnings: string[]
}

export type MergeRunResult =
  | { ok: true; status: 'ok'; result: MergeResultDto; error: null }
  | { ok: false; status: 'partial'; result: MergeResultDto; error: MediaServiceError }
  | { ok: false; status: 'failed' | 'timeout'; result: null; error: MediaServiceError }

export interface SplitOutputDto {
  index: number
  path: string
  mode: 'copy' | 'encode'
  seconds: number
  size: number
  verified: true
}

export interface SplitFailureDto {
  index: number
  start: number
  end: number
  error: string
}

export interface SplitResultDto {
  source: string
  outDir: string
  plannedSegments: number
  segments: number
  outputs: SplitOutputDto[]
  warnings: string[]
  failed: SplitFailureDto[]
}

export type SplitRunResult =
  | { ok: true; status: 'ok'; result: SplitResultDto; error: null }
  | { ok: false; status: 'partial'; result: SplitResultDto; error: MediaServiceError }
  | { ok: false; status: 'failed' | 'timeout'; result: null; error: MediaServiceError }
```

`MergeRunResult` 成功/部分成功都带 `result`；`partial` 的 `error.code` 固定 `'partial'`、`partialOutput:true`。`split` 的 `segments` 必须等于 `outputs.length`（由适配层校验，不等则视为内部错误）。

### 6.3 preload / renderer API

- `PRELOAD_INVOKE_CHANNELS` 追加 5 个方法：`downloadProbe`、`downloadStart`、`downloadCancel`、`mergeRun`、`splitRun`。
- 新增 `MediaApi`：

```ts
export interface MediaApi {
  downloadProbe(url: string): Promise<DownloadProbeResult>
  downloadStart(options: DownloadStartOptions): Promise<DownloadRunResult>
  downloadCancel(options: DownloadCancelOptions): Promise<DownloadCancelResult>
  mergeRun(options: MergeRunOptions): Promise<MergeRunResult>
  splitRun(options: SplitRunOptions): Promise<SplitRunResult>
}
```

- 暴露给页面的类型由 `SubtitleApi` 改为 `SubtitleApi & MediaApi`（保持 `onLog/onProgress` 不变）。
- `download:start` 的 Promise **只在任务终态 resolve**；运行期通过 `subtitle:progress`（scope=download）更新 UI。`download:cancel` 可并发 invoke，不受该 Promise 阻塞。
- `download:probe` 不弹原生对话框；URL 由页面输入。

### 6.4 事件

- 不新增 `IPC_EVENTS` 键；仍为 `subtitle:log` / `subtitle:progress`。
- `src/shared/types.ts` 的 `LogScope` 增加 `'download'`。
- download/merge/split 的所有日志与进度一律 `scope:'download'`；不新增 merge/split scope。
- 现有 2 个事件通道不计入 25 个业务通道。

---

## 7. 队列、输出目录、取消（D5/D6）

### 7.1 队列上限

- 归属：TS 主进程 `DownloadQueueService`（单例，按应用生命周期）；页面只调用通道，不自己起 Python。
- 默认并发：**2**；硬范围 **1–6**；`VT_DL_MAX_CONCURRENT` 可在测试中覆盖，越界钳制。
- 调低不打断正在运行的任务；空出的槽位按 FIFO 立即补位。
- 重复判定键：`url + '\u0000' + (formatId ?? '') + '\u0000' + (height ?? 0)`；在 queued/running 中存在则拒绝，返回 `status=failed`、`code=duplicate-queue`，不占槽。
- 排队中的任务收到取消 → 立即从队列移除并 resolve 一个 `status=canceled` 的 `DownloadRunResult`，不 spawn 服务。
- 运行中的任务取消 → 调 `download:cancel`，等 `waitMs`；`cancelling` 时 UI 保持“正在取消”，终态由 `download:start` 的 resolve 收口。
- 应用退出：先 `cancel_all` 并等待最多 5s，再杀进程树；不做“下次继续下载”。

### 7.2 输出目录（Python 真源）

- `dirs.download` 是父目录唯一真源：Python `core/shared/paths.py:132`（`DEFAULT_DOWNLOAD_DIR`）与 `core/shared/config.py:109`（`get_saved_download_dir`）。
- `download:start` 的 `dir` 只能是用户显式覆盖的**父目录**；null 时 Python 自己解析，TS 不传默认值。
- 任务文件夹由服务建：`sanitize_folder_name(title)` + `unique_folder()`；TS 不得拼、不得猜、不得复用 mock 的 `I:\Agent Work\软件开发\视频工具箱\downloads`。
- `result.dir` 是唯一可信落点；UI 的“打开文件夹”只能用 `result.dir`。

### 7.3 结果与残留

- 成功：`nFiles >= 1`、`video` 存在；UI 可打开文件夹。
- 失败：`error.partialOutput=true` 时，任务文件夹中可能有半成品；UI 必须显示“下载失败，存在残留”，不得显示完成。
- 取消：`partialOutput=true` 时同样提示残留；`false` 时任务文件夹应已删除或为空。

---

## 8. Panel 契约（D9/D10）

### 8.1 feature.json 新增字段（`contracts/feature.schema.json` 已修订）

```json
{
  "panel": {
    "host": "download",
    "slot": "merge",
    "order": 10,
    "label": "音画合并",
    "description": "可选"
  }
}
```

冻结规则：

1. `panel` 出现时 `nav.show` 必须为 `false`（`nav:false` 或 `{"show":false}`）；否则清单非法。
2. `host` 必须是同注册表内已存在的可见积木 id，且 **不能等于自身 id**。
3. `host + slot` 全局唯一；冲突时注册表报错并跳过后注册者，门禁必须失败。
4. `slot` 为 `^[a-z][a-z0-9-]{0,31}$`；R5 固定 `download` 页的 `merge`（order 10）与 `split`（order 20）。
5. `label` 是宿主页显示的板块标题；panel 页面不得再渲染页面级标题或导航。
6. 声明 panel 的积木不得设 `default:true`。
7. panel 积木仍完整注册（进入 `PAGE_DEFINITIONS`、`listPages()`），但不进 `buildNavigation()`。
8. panel 页面导出签名与普通积木相同：默认导出 React 组件，接收 `FeaturePageProps`。

### 8.2 注册表 / 壳层 API

`FeatureManifest` 增加 `panel?: FeaturePanelManifest`；`FeaturePageInfo` 增加 `panel?: FeaturePanelInfo`：

```ts
export interface FeaturePanelInfo {
  featureId: string
  host: string
  slot: string
  order: number
  label: string
}

export interface FeatureShellContext {
  // …既有字段不变…
  listPanels(host: string): FeaturePanelInfo[]          // 按 order 升序，host 不存在返回 []
  mountPanel(host: string, slot: string): ReactNode | null  // 缺省/冲突返回 null
}
```

冻结语义：

- `listPanels` 只返回元数据，不返回组件；用于宿主页决定渲染哪些板块、标题与顺序。
- `mountPanel` 返回已注入 `FeaturePageProps` 的 React 元素：`api/config/events` 与宿主页同一实例；`active` = 宿主页是否激活；panel 页面不感知导航。
- `mountPanel` 必须惰性加载（复用注册表 `loadPage`），不得在宿主模块顶层 import panel 页面。
- 宿主页每次 render 对同一 slot 只能调用一次 `mountPanel`；重复调用由壳层缓存同一元素。

### 8.3 三个积木的冻结清单

| 目录 | id | title | nav | order | icon | panel | services | settings |
|---|---|---|---|---:|---|---|---|---|
| `features/download` | `download` | 视频处理 | `{"label":"视频处理","section":"top"}` | 10 | `download` | 无 | `download.probe`/`download.start`/`download.cancel`（channel 对应 3 通道） | `["dirs.download"]` |
| `features/merge` | `merge` | 音画合并 | `{"show":false}` | 400 | `merge` | `{"host":"download","slot":"merge","order":10,"label":"音画合并"}` | `merge.run` | `[]` |
| `features/split` | `split` | 视频切片 | `{"show":false}` | 401 | `cut` | `{"host":"download","slot":"split","order":20,"label":"视频切片"}` | `split.run` | `[]` |

- `download` 接管现有 legacy `download`（order 10、navLabel 视频处理、icon download）；legacy-pages 中对应项删除。
- merge/split **不得**出现在导航；它们的页面只渲染板块内容，不渲染自身标题。
- 装配结果：download 页按 `listPanels('download')` 顺序渲染 —— 上方“视频下载”本体，其下“音画合并”，再下“视频切片”；panel 缺失时对应板块整体缺席（与 Python 注册表 `build_page` 缺失时自动缺席一致）。
- 禁止兄弟 import：`features/download/page.tsx` 不得 import `../merge/*` 或 `../split/*`；merge/split 不得 import download。`check-blocks` 门禁需增加“跨积木相对 import”扫描（实现任务）。

### 8.4 panel 装配示例（冻结写法）

```tsx
// features/download/page.tsx（只依赖壳层，不 import 兄弟积木）
const panels = shell?.listPanels('download') ?? []
...
{panels.map((p) => (
  <section key={p.slot} data-panel-slot={p.slot}>
    <h2>{p.label}</h2>
    {shell?.mountPanel('download', p.slot)}
  </section>
))}
```

- 以上是契约示例，不是要求逐字复制；但 `listPanels` + `mountPanel` 的调用方式与“不 import 兄弟”必须一致。

---

## 9. 学习库隔离修复（Round5 前置）

- `_subtitle_service.py:_learned_kb()` 改为：
  - 数据根：`VT_DATA_ROOT`（非空）→ `data_dir.txt` → 程序根（`src/features/` 上三级）；
  - 路径：`<数据根>/subtitle_learned_kb.json`；存在才返回。
  - 不再使用 `os.path.exists(LEARNED_KB_DEFAULT)` 这种 cwd 相对判断。
- 生产行为保持：未设 `VT_DATA_ROOT` 时仍加载 `<程序根>/subtitle_learned_kb.json`；已有回归测试断言。
- 测试 harness `tools/subtitle/lib/harness.mjs`：
  - 模块级 `HARNESS_DATA_ROOT` 临时目录，以及 `HARNESS_SYNC_DIR` / `HARNESS_SYNC_ROOT` / `HARNESS_SYNC_KB` 临时同步状态与目标库；
  - harness 加载时把测试进程的 `VT_DATA_ROOT` / `VT_NO_SYNC` / `VT_NO_CALIB_SYNC` / `VT_SYNC_DIR` / `VT_SYNC_ROOT` / `VT_SYNC_KB` / `VT_TEST_*` 全部钉死（覆盖走 IPC 适配器、由 `python-cli` 继承 `process.env` 的路径）；
  - `runSubtitleService` / `runDirectCalibrate` 统一注入上述变量，且放在 `extraEnv` 之后强制覆盖；
  - `runDirectCalibrate` 额外传 `--kb <临时根>/subtitle_learned_kb.json`，阻断 `agent_cli` 按 cwd 自动加载真实库；
  - `PYTHONPATH` 注入临时 `sitecustomize.py`：把 `calib_core.sync.CALIB_KB_PATH`、`sync.APP_DIR`、`learn.LEARNED_KB_DEFAULT` 以及 `_save_learned_kb` / `_learned_kb_backup` 的实际写入路径统一改写到临时根，覆盖“环境变量被后代进程丢掉”的路径。
- 额外发现的写入路径（仅靠 `VT_DATA_ROOT` / `VT_NO_SYNC` 不够）：
  1. `calib_core.cli` 每次校准入口无条件调用 `_sync_inject_all()`，会读取 `<cwd>/data/calib_sync/applied.json` 并回写 `VT_SYNC_KB` 指向的学习库；
  2. GitHub 整文件通道 `sync._pull_and_merge()` 的本地目标直接用 `APP_DIR/subtitle_learned_kb.json`，不看 `VT_SYNC_KB`；
  3. 部分 ASR/转写测试的 Python 后代进程会丢掉 `VT_SYNC_KB`，退回 cwd 默认库。
  上述三条均已由 `VT_SYNC_DIR` / `VT_SYNC_ROOT` / `VT_SYNC_KB` + `sitecustomize` 写入路径重定向覆盖。
- Python 测试 `tests/test_subtitle_service.py`：
  - 模块级与 `_service_env()` 均设 `VT_NO_SYNC=1` / `VT_NO_CALIB_SYNC=1`；
  - 新增 `LearnedKbIsolationTest` 四个用例：数据根优先、缺库返回 None、默认根仍找到生产库、以程序根为 cwd 跑真实服务后真实库 mtime/size/SHA256 不变。
- 证据（最终隔离版本）：Python 32/32 通过；TS `test:calib` 16/16、`test:subtitle:contract` 7/7、`test:subtitle:python` 8/8 通过；以上运行前后真实库指纹完全一致：`SHA256=3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C`、长度 2,224,530、mtime `2026-11-28T10:55:54+08`。
- 诚实边界：诊断期间（隔离硬化完成前）真实库被多次改写，产生 `subtitle_learned_kb.json.bak_20261128_1045*` / `1047*` / `1052*` / `1055*` 等备份；其中 10:45–10:47 的 200KB 损坏态已另存为 `data/tmp/round5_kb_damaged_20261128.json`。随后从 `data/tmp/_local_kb.json`（2244 候选）恢复并合并到当前 2,224,530 字节 / 2244 候选；原始 `BF48…` 备份已被自动轮转清除，未能逐字节还原。硬化后的全部测试零写入；备份与审计副本均未删除。

---

## 10. 验收证据

| 项 | 命令 | 结果 |
|---|---|---|
| Python 字幕服务测试 | `tools\python\python.exe -m unittest tests.test_subtitle_service -v`（源工程根） | 32 tests OK；真实学习库 SHA256/mtime 前后一致 |
| TS 字幕 Python 测试 | `npm run test:subtitle:python` | 8/8 pass；真实学习库 SHA256/mtime 前后一致 |
| TS 校准等价测试 | `npm run test:calib` | 16/16 pass；真实学习库零写入（SHA256/mtime 前后一致） |
| TS 字幕契约测试 | `npm run test:subtitle:contract` | 7/7 pass；不触碰学习库 |
| media schema 自校验 | `Draft202012Validator.check_schema(media-service.schema.json)` | OK |
| media 样例校验 | 遍历 schema 内 26 条 `examples` | 26/26 通过；含 probe 成功/失败、download-run 成功/失败/超时/取消、download-cancel 成功（cancelled/cancelling/not-running）与失败、merge 成功/部分/失败、split 成功/部分/失败、log/progress |
| feature schema 回归 | 5 个现有 `feature.json` + merge/split panel 正例 2 + 负例 2 | 全通过；负例（nav=true、缺 label）均被拒 |
| merge 实测 | `data\tmp\round5_media_probe.py` | 无字幕 3.023s（h264+aac）；SRT 1.523s（h264+aac+mov_text） |
| split 实测 | 同上 | 2/2 段 verified；2.020s / 2.003s |
| download 实测 | 同上（本地 HLS mock） | probe 1 档 720p；run rc=0，产物 2.043s（h264+aac），2 个文件 |

---

## 11. 无 Open 项

以下问题已在本文档内闭环，不留实现任务猜：

1. 五类 op 名称、参数、结果、错误码、超时、心跳 → §4/§5 + schema。
2. 取消是跨进程文件，不是 daemon；queued 取消在 TS 队列层，running 取消走 op → §5.3/§7.1。
3. 队列上限默认 2、范围 1–6、调低不打断、FIFO、重复拒绝 → §7.1。
4. 输出目录以 Python `dirs.download` 为真源；任务文件夹命名与唯一化 → §7.2。
5. 5 个新通道的名称/args/result、归属、preload 方法、事件 scope → §6。
6. panel 字段、隐藏导航、注册表 API、装配顺序、禁止兄弟 import → §8 + `feature.schema.json`。
7. merge 真实引擎是 `merge_pair`（不是 concat）；split 是 `split_video`；download 是 job/legacy 同源 → engine-inventory + §5。
8. SRT `-shortest` 截短行为 → §5.4 D8，服务回传实际时长并 warning；本轮不修引擎。
9. 学习库隔离的生产/测试双口径与负例 → §9。

---

## 12. 边界与未做

- 未改 React 页面、未改 IPC handler/preload、未改任何 Python 媒体引擎。
- 契约层唯一额外改动是 `contracts/feature.schema.json` 的 `panel` 修订案（任务第 6 条明确要求写入该文件）；其余生产代码零改动。
- 未发起真实外网下载；只用本地 HTTP mock。
- 未实现 download/merge/split 页面与队列；本 ADR 只冻结。
- 未删除 `DownloadPage.tsx` mock；R5 实现任务接管 `download` 积木时删除。

---

## 13. 后续修订（ADR-110 / 体验补齐，2026-12-20）

本轮经批准在既有冻结契约上做兼容性扩展，相应条目以本节为准：

1. **D3（op 集合）**：新增 `download-pause`、`download-resume` 两个幂等 op，与 `download-cancel` 共用媒体任务目录控制文件（增加 `pause.request` / `resume.request`）；`split-run` 允许可选 `jobId`（Python 回退路径据此轮询取消文件）。
2. **D5（队列）**：调度真源迁移为主进程统一 `JobManager`（见 `docs/adr/ADR-110-unified-job-abstraction.md`）；按 pool 分池，下载池仍默认 2、硬范围 1–6，调低不打断运行中任务；暂停释放槽位，恢复重新拿槽；重复 id 仍拒绝。
3. **D11（事件平面）**：新增独立 `job:command` / `job:event` 平面，不计业务通道、不进 `IpcEventContract`；旧 `subtitle:log` / `subtitle:progress` 保留，进度事件新增可选 `speed` / `eta` / `stage` 字段（旧消费方可忽略）。
4. **业务通道**：新增 `merge:preview`（只读配对预览）与 `dialog:pickSaveFile`（原生另存为路径选择，不写文件），同步更新 `contracts/media-service.schema.json`、`shared/ipc-contract.ts` 及 IPC 注册计数测试。
5. **D13（失败语义）**：`split-run` 新增 `status: 'canceled'` 结果，取消保留已完成分段的 `result`；取消不等同于 `partial` 失败，也不当作成功。
