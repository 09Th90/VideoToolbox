# Round5 引擎盘点：download / merge / split

- 日期：2026-11-28
- 源工程：`D:\Agent Work\软件开发\视频工具箱`（下文路径均相对该根）
- 目标工程：`D:\Agent Work\软件开发\视频工具箱-TypeScript`
- 结论：三条链路都有现成的 Python 权威实现，**不允许再写第二套**。merge 不是 ffmpeg concat，也不是新引擎；它是 `core/download/media.py:merge_pair()` 的「视频 + 独立音轨（+ 可选字幕）」封装合成。TS 侧只做进程编排、DTO 还原与 UI。

---

## 1. 总表

| 能力 | GUI 入口 | 真实引擎（代码落点） | CLI | TS 应调用 | 判定 |
|---|---|---|---|---|---|
| 画质探测 download-probe | `src/features/download/page.py:377 detect()` | `engine.fetch_info_json()` → `core/download/ytdlp_util.py:451 parse_qualities()` → `core/download/ytdlp_util.py:472 save_info_json()` | 无独立 CLI（`agent_cli download` 内部先提取） | `download-probe` op | 有权威实现；只缺 JSON 服务壳 |
| 下载 download-run | `page.py:466 start_download()` / `page.py:988 _download_worker_job()` | `src/features/_api/commands/download.py:15 _download_job()` → `core/download/job.py:822 run_download_job()`；legacy 分支同文件 79；orchestrator 开关 `job.py:836 download_orchestrator()` | `agent_cli download <url> [--dir/--height/--subs]` | `download-run` op | job/legacy 双路径都在；TS 不重写 |
| 下载取消 download-cancel | `page.py` 队列取消 + `core/download/scheduler.py:210 cancel()` | `DownloadQueue.cancel()` 状态机（QUEUED→CANCELLED，DOWNLOADING→CANCELLING）；`job.py:208 _cancelled()` / `job.py:598 _cleanup_cancelled()` 杀进程与清理 | 无 | `download-cancel` op（跨进程 cancel.request） | 语义可冻结；本服务以文件标志复用同一 cancel 链 |
| 音画合并 merge-run | `src/features/download/page.py:249–266` 经注册表装 `merge.build_page`；`src/features/merge/page.py` | `core/download/media.py:252 merge_pair()`；扫描/配对 `media.py:117 scan_media()`、`171 smart_pair()`；音频实测 `media.py:57 probe_audio_codec()` | **无 CLI 子命令**（feature 清单未注册 cli） | `merge-run` op | 有独立实现；**禁止**改写成 concat 或另写一套 |
| 视频切片 split-run | `src/features/download/page.py:261–265` 装 `split.build_page`；`src/features/split/page.py:349 build_page()` | `features/split/video_split.py:423 split_video()`；解析 `133 plan_split()`；探测/校验 `219 probe_media()`、`249 verify_segment()` | `agent_cli split <file> --points/--durations --mode --out --verify` | `split-run` op | 有权威实现；GUI/CLI 同源纯标准库 |

功能注册证据：

- `src/features/merge/feature.py:6`：`id="merge"`，backend `core.download.media`，服务 `merge_pair` / `build_page`，**无 cli**。
- `src/features/split/feature.py:6`：`id="split"`，backend `features.split.video_split`，服务 `probe_media/plan_split/split_video/build_page`，CLI `split`。
- `src/features/download/page.py:255` 与 `:264`：宿主页用 `registry().service("merge"/"split", "build_page")` 组装子板块，**不 import 兄弟页面**。这是 Round5 panel 契约的既有先例。

---

## 2. download：探测 / 下载 / 取消

### 2.1 画质探测

`page.py:377 detect()` 的链路：

1. `engine.fetch_info_json(ytdlp, url)` 跑 `yt-dlp -J`，失败重试后仍空 → GUI 提示“提取失败”。
2. `engine.parse_qualities(raw)`：
   - 过滤 `vcodec not in (None,"none")` 且 `height >= 720`；
   - 按高度分组，每组优先 `fps > 30`，再取 `filesize`（缺失则 `filesize_approx`）最大者；
   - 按 height 降序返回。低于 720p 的档位一律不展示。
3. `save_info_json(raw)` 把 `-J` 原文写临时文件，下载阶段 `--load-info-json` 复用，避免二次提取触发风控。

实测（本地 HLS mock，非外网）：`rawFormatCount=1`、`rawHeights=[720]`、`qualities=[{formatId:"2500",height:720,fps:null,filesize:null}]`。直链单文件没有 `formats` 列表，`parse_qualities` 返回空；契约因此把空列表定为失败 `no-quality`，不伪造档位。

### 2.2 下载

`features/_api/commands/download.py`：

- `_download_job()`（默认路径，`VT_DL_ORCH` 缺省 `job`）：
  - 提取元数据 → `title/duration`；
  - `out_dir = params["dir"]` 或 `DATA_DIR/downloads/agent/<title>`；注意 **GUI 默认目录更准**：`page.py:486` 用 `engine.DEFAULT_DOWNLOAD_DIR`（即 Python 设置 `dirs.download`，`core/shared/paths.py:132`）。Round5 契约取 GUI 口径：父目录 = `dirs.download`，其下再建 `<sanitize(title)>` 任务文件夹。
  - `DownloadJob` + `JobHooks(run=StreamingRunner, extract, make_cover, write_info, normalize_srt)`；
  - 结果 `{ok,title,duration_sec,dir,video,n_files}`，统计任务文件夹内文件数。
- legacy 分支同文件 `run()`：`yt-dlp -f bv*[height<=N]+ba/b --merge-output-format mp4`，同样落 `<dir>`。
- 任务文件夹命名（`core/download/util.py:102 sanitize_folder_name` + `113 unique_folder`）：
  - 净化 `\/:*?"<>|%` → 空格，压缩空白，去首尾点/空格，Windows 保留名加 `_`，截 80 字符；
  - 冲突时 `name (2)`、`name (3)`…；已存在的空文件夹直接复用。
- 打包：`write_info_txt` 写 `视频信息.txt`（utf-8-sig）；封面 `make_cover_1280x720` 失败仅跳过，不影响成功。
- 取消/暂停残留清理：`job.py:598 _cleanup_cancelled()` 删除 `.part/.ytdl/.vtdl.*/.npe_*` 等临时文件；空文件夹删除。

### 2.3 队列上限与取消

- 队列状态机 `core/download/scheduler.py:77 DownloadQueue`：`queued/downloading/pausing/paused/cancelling/cancelled/completed/failed`（`:18 TaskState`）。
- GUI 并发：`page.py:432 _load_max_concurrent()` 读 Python 配置 `download_max_concurrent`，默认 **2**，钳制 **1–6**；`apply_max_concurrent()` 调 `set_max_concurrent()`，**调低不打断正在下载的任务**（`:464` 日志原文）。
- 取消：`scheduler.py:210 cancel()`：排队/暂停 → 立即 `cancelled`；下载中/暂停中 → `cancelling`，由 worker 收尾后 `cancelled`。重复任务 `find_active(url, format_id)` 拒绝；GUI 对重复任务直接提示“已在队列中”。

Round5 把这些冻结为服务/宿主契约（详见 `media-adr.md` §7），不修改引擎。

---

## 3. merge：音画合并

### 3.1 真实实现

`core/download/media.py:252 merge_pair(mp4_path, audio_path, audio_type, sub_path, sub_type, output_path, ffmpeg_path, ass_mode='burn', reencode_video=False)`。

参数与命令分支（**实测依据**，`media.py:260–353`）：

| 输入 | 视频 | 音频 | 字幕 | 输出 |
|---|---|---|---|---|
| 无字幕 | `-c:v copy`（失败重试时 `libx264 -crf 18 -preset fast`） | `audio_type=m4a` → `-c:a copy`；`weba` → `-c:a aac -b:a 192k` | 无 | `-map 0:v:0 -map 1:a:0`，`+faststart`，`-avoid_negative_ts make_zero`，`-shortest`，mp4 |
| SRT | 同上 | 同上 | `-c:s mov_text`、`language=chi` | `-map 2:s:0`，mp4 |
| ASS + burn | 强制 `libx264 -crf 18 -preset fast` | 同上 | `-vf subtitles='<abs path>'` | mp4 |
| ASS + mkv | 同上 copy/重试 | 同上 | `-c:s copy` 语义（`-map 2:s:0`） | 强制改后缀 `.mkv` |
| ASS + ignore | 视为无字幕 | 同上 | 丢弃 | mp4 |

**不是 concat**：没有 `concat` demuxer、没有拼接多视频；它是“视频流 + 独立音轨”重新封装。`merge` 功能没有独立 CLI，也不允许为 Round5 新写第二套。

### 3.2 GUI 编排（自动 / 手动）

- 自动配对（`src/features/merge/page.py`）：
  - 扫描 `scan_media(inputDir)`：视频支持 `MERGE_VIDEO_EXTS`（mp4/mkv/webm/mov/m4v…），音频 m4a 优先、weba 兜底，字幕 srt/ass；
  - `smart_pair()`：同名优先 → 时长差 ≤ `DURATION_THRESHOLD` 记 `perfect`，否则 `name_only`；输出 `(video,audio,audioType,matchType,diff,sub,subType)`；
  - `start_merge()`（`:416`）：选中的行只合选中项；未选中只合 `perfect/duration`，勾“强制”才含 `name_only`；
  - 输出目录：`out_edit` 或 `<inputDir>/合成结果`；文件名 `<video stem>_merged.mp4`，冲突 `_1`、`_2`…（`:452–457`）。
- 手动合并（`:517 start_manual_merge()`）：
  - 用户给任意视频 + 音频 + 可选字幕；音频用 `probe_audio_codec` 实测：aac → m4a copy，其他 → weba/AAC 192k；
  - 字幕只认 srt/ass（ssa 归一 ass；vtt/sub/smi/lrc 忽略并记日志）；
  - 输出目录默认视频所在目录；首次 `merge_pair` 失败 → **重编码 H.264 重试一次**（`:571–580`）。
- 自动路径没有“失败重试重编码”；只有手动路径有。Round5 契约按此冻结，避免把两条路混成一条。

### 3.3 临时目录实测证据

命令：`tools\python\python.exe data\tmp\round5_media_probe.py`（工作目录为源工程根；脚本只写 `data\tmp\vt_round5_media_*`，`VT_DATA_ROOT` 指向临时根，`VT_NO_SYNC=1`）。结果（`workDir=D:\Agent Work\软件开发\视频工具箱\data\tmp\vt_round5_media_asj5c9p8`）：

| 用例 | 结果 | ffprobe |
|---|---|---|
| `merge_pair` 无字幕（3s 视频 + 3s m4a） | `ok=true`，产物存在 | `duration=3.023`；streams=`video/h264`、`audio/aac` |
| `merge_pair` SRT 软字幕 | `ok=true`，产物存在 | `duration=1.523`；streams=`video/h264`、`audio/aac`、`subtitle/mov_text` |

**重要实测发现（本轮不修引擎）**：SRT 用例的输出被截到 **1.523s**，因为 `merge_pair` 统一加了 `-shortest`，而字幕流长度只有 1.5s；`-shortest` 把字幕也计入了结束条件。真实字幕通常覆盖全片，影响小；但契约必须回传**产物实际时长**，TS 不得把源时长当产物时长。若产物比源短超过 3s，服务在 `warnings` 记一条，UI 显示警告。该行为已写入 ADR D8，禁止实现任务私自改 `merge_pair`。

---

## 4. split：视频切片

### 4.1 真实实现

`features/split/video_split.py`（纯标准库 + ffmpeg，无 Qt）：

- `plan_split(duration, text, kind)`：`points` / `durations` 二选一，产出 `segments=[{index,start,end,dur}]` + `warnings`；最短一段 1.0s；支持 `HH:MM:SS` / `MM:SS` / `1h30m`，分隔符含中英文逗号、分号、顿号、空格、换行。
- `split_video(src, segments, out_dir, mode, ffmpeg, ffprobe, on_event, cancel, verify_full, prefix)`：
  - `copy` 无损快切 → `_copy_cmd()`：`-ss` 在 `-i` 前、`-t` 在输入后、`-map 0:v:0? -map 0:a?`、`-c copy -avoid_negative_ts make_zero`；
  - `encode` → `libx264 -crf 18 -preset veryfast` + AAC 192k，偶数尺寸；
  - `auto`（默认）→ 先 copy，mp4 失败改 MKV 无损，再失败改 H.264/AAC 重编码；
  - 每段 `verify_segment()`：存在/非空、有视频流、时长偏差（copy `max(1.5,min(5,seg*1%)`，encode 1.0s）、片头片尾各 3s 解码抽检（`verify=full` 全片）；
  - 任一段最终失败 → `ok=false`，但已成功段保留；`failed[]` 带每段原因；`cancel` 事件可在段间中止并记 warning。
- 输出文件名：`<base>_part%02d_<start>-<end><ext>`，冲突 `_2`、`_3`…；默认目录 `<数据根>/data/agent_out/<stem>_split`（`_api/runtime.py:46 _agent_out_dir()`）。
- CLI：`agent_cli split`（`features/split/cli.py:16`）；`_api/commands/split.py:16 run()` 与 GUI 共用同一 `video_split`。

### 4.2 实测证据

同一临时目录：

| 用例 | 结果 | 产物 |
|---|---|---|
| 4s 视频（每 2s 一个关键帧），`points=00:00:02`，`mode=copy` | `ok=true`，2/2 段 `verified=true` | `part01` 2.020s、`part02` 2.003s，均含 h264+aac |

补充实测（同脚本，未入上表）：源视频只有开头一个关键帧时，第二段 `-c copy` 实际产出 4.0s，`verify_segment` 判失败并回退 MKV 仍失败；说明 `copy` 切点必须落在关键帧，真实录像 GOP 2–10s 通常可行。契约不隐藏该差异：`split-run` 返回 `failed[]`，`mode=auto` 会自动重编码兜底。

---

## 5. 对实现任务的硬约束

1. `merge-run` 必须调用 `core.download.media.merge_pair`；禁止新写 concat/第二套合并。
2. `split-run` 必须调用 `features.split.video_split.split_video`；禁止在 TS 侧重写切点/校验。
3. `download-run` 必须走 `core.download.job.run_download_job`（或 legacy 同源 `_api/commands/download.py`）；禁止在 TS 侧拼 yt-dlp 参数。
4. `download-probe` 必须复用 `fetch_info_json` + `parse_qualities`；不得在 TS 侧实现画质挑选。
5. `download-cancel` 必须复用 `DownloadQueue.cancel()` 的语义 + `DownloadJob._cleanup_cancelled()` 的清理清单；不得只删文件夹了事。
6. 输出目录唯一真源是 Python `dirs.download`（`core/shared/paths.py:132` / `core/shared/config.py:109 get_saved_download_dir`）；TS 不得用 `DownloadPage.tsx` 里的 mock 路径。
7. merge/split 的 GUI 侧装配先例是注册表 `build_page`（`download/page.py:255/264`）；Round5 用 feature.json `panel` 元数据复刻，不允许兄弟 import。

---

## 6. 证据文件

- 实测脚本：`data\tmp\round5_media_probe.py`（一次性，非交付物）
- 实测输出：`data\tmp\round5_media_probe.out.txt`
- 临时产物：`data\tmp\vt_round5_media_asj5c9p8\`（merge_out / split_out / dl_out / hls / cancel_demo）
- 契约样例校验：`contracts/media-service.schema.json` 的 26 条 `examples`，Draft 2020-12 全通过（见 `media-adr.md` §10）。
