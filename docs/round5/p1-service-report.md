# P1 实现报告：Python 媒体服务壳（R5/I4）

- 日期：2026-11-28
- 执行：P1 实现子模型
- 契约：`contracts/media-service.schema.json`（26 examples / 33 $defs，冻结）；`docs/round5/media-adr.md`（ADR-0002）；`docs/round5/engine-inventory.md`
- 源工程：`D:\Agent Work\软件开发\视频工具箱`（Python 3.12 便携运行时 `tools\python\python.exe`）

---

## 1. 交付清单（全部为新增/单点注册，引擎零改动）

| 文件 | 行数 | 说明 |
|---|---:|---|
| `src/features/_media_service.py` | 1453 | 服务实现：五类 op runner（download-probe / download-run / download-cancel / merge-run / split-run），复用 `_subtitle_service.py` 的 `_StdoutCapture` / `_Emitter`（scope 恒 `download`）/ `_Heartbeat` / `ServiceError` / `_read_*` 校验 / `_success/_partial/_failure` 信封 / `_read_stdin/_write_response` / main 三层兜底骨架 |
| `src/features/_media_cli.py` | 40 | 薄注册壳，仿 `_subtitle_cli.py`：sys.path 插入、延迟导入、`setup_media_service(sub)`、`__main__` 直跑 |
| `tests/test_media_service.py` | 1212 | 49 用例：协议负例 / 五 op 行为 / schema 校验 / MediaKbIsolationTest |
| `src/agent_cli.py` | +5 | 仅在 subtitle-service 注册旁追加 `from features._media_cli import setup_media_service; setup_media_service(sub)`（无 FeatureSpec，status 功能清单不变） |
| `docs/round5/p1-service-report.md` | — | 本报告（TS 工程） |
| `docs/round5/logs/p1-unittest-20261128-1205.log` | — | media 服务全套测试日志（TS 工程） |
| `docs/round5/logs/p1-subtitle-regression.log` | — | 注册后 subtitle 回归日志（TS 工程） |

引擎零改动声明：`core/` 全部、`features/split/video_split.py`、`features/merge/page.py`、`features/_api/commands/*`、`video_toolbox.py`、`calib_core/` 均未修改（git 工作区中这些路径的既有改动均为本轮之前已存在的他人改动，本任务仅新增上述文件并修改 `agent_cli.py` 注册处）。未新增 FeatureSpec。

---

## 2. 引擎调用面（逐条对应 engine-inventory §5 硬约束）

| op | 引擎落点（原样调用，未改参数/行为） |
|---|---|
| `download-probe` | `core.download.deps.ensure_ytdlp` → `core.download.ytdlp_util.fetch_info_json(cancel=Event, watchdog)` → `parse_qualities`；空列表 → `no-quality`，`recommendedFormatId = formats[0]` |
| `download-run` | 固定 job 路径：自组装 `DownloadJob + JobHooks + StreamingRunner` → `core.download.job.run_download_job`；不吃 `VT_DL_ORCH` 开关；`formatId` 逐条校验存在性（缺 → `format-not-found`）；`dir=null` → `core.shared.config.get_saved_download_dir()`；任务文件夹 = `core.download.util.sanitize_folder_name + unique_folder`（复用空文件夹） |
| `download-cancel` | `<数据根>/data/media_jobs/<sha256(jobId)[:24]>/`；写 `cancel.request{requestedAt,requestId}`；`waitMs` 内轮询 `job.json` 终态；目录不存在 → `not-running` accepted:false（幂等）；不删成品 |
| `merge-run` | auto：`scan_media + smart_pair`（七元组配对行），selection 非空按视频路径过滤，空则 perfect/duration、`force` 才含 name_only；manual：`probe_audio_codec` 实测（aac→m4a，否则 weba），首败 `reencode_video=True` 重试一次（仅手动，与 GUI `_manual_merge_worker` 一致）；字幕归一 SSA→ASS、vtt/sub/smi/lrc 忽略记 warning、ASS+ignore 摘字幕（与 `_resolve_sub` 同口径）；输出 `<stem>_merged.mp4` 冲突 `_1/_2`；每项 ffprobe 实测 `durationSec`，源-产物差 >3s 追加 D8 中文 warning |
| `split-run` | `features.split.video_split.probe_media → plan_split → split_video`（on_event 二元组解包接 emitter，verify_full 按 `verify`）；`out=null` → `<数据根>/data/agent_out/<stem>_split`（按 ADR §5.5，无时间戳子目录） |

download-run 的跨进程取消：启动即写 `job.json`（state=running，每 5s 刷 updatedAt）；守护线程 500ms 轮询 `cancel.request` → 置 cancel Event + `kill_process_tree` 已登记子进程；引擎内部按 `_cleanup_cancelled()` 清 `.part/.ytdl/.vtdl.*/.npe_*` 并删空任务文件夹；终态写 `completed/failed/cancelled`（线程停止后重写一次终态，压掉 updater 竞态）。

---

## 3. 测试证据（全部在源工程根跑）

| 项 | 命令 | 结果 |
|---|---|---|
| media 服务全套 | `tools\python\python.exe -m unittest tests.test_media_service -v` | **49 tests OK**（306.7s，日志 `p1-unittest-20261128-1205.log`） |
| subtitle 回归 | `tools\python\python.exe -m unittest tests.test_subtitle_service -v`（注册后复跑） | **32 tests OK**（33.2s，日志 `p1-subtitle-regression.log`） |
| schema examples | 逐 $def 校验 26 条 examples | 26/26 通过（`SchemaExamplesTest`） |
| 服务输出验 schema | 每个 `assert_service` 用例：stdout 信封逐条过 media schema + stderr 每行过 LogEvent/ProgressEvent | 全过 |
| 真实学习库指纹 | 跑测试前后 SHA256/size/mtime | **一致**：`SHA256=3B405C4ED7932E7F22CB1A079759B08BEC132BF8B12ADDE8F8F81B6F54F4680C`、2224530 字节、mtime 全程未变（详见 §5） |
| `agent_cli.py media-service --help` | 直跑 | 可用（--json/--data-root/--stdin） |
| `echo JSON \| python _media_cli.py` / `echo JSON \| python agent_cli.py media-service` | 直跑 download-cancel | 单 JSON 信封、rc=0 |

用例分布（49）：协议负例 8、params 校验 11、probe 3（HLS 成功/直链 no-quality/404 probe-failed）、download-run 3（直链成功/取消/格式缺失）、download-cancel 5（not-running/cancelling/两终态幂等/轮询收敛）、merge 7（auto/SRT+D8/VP8 重编码重试/partial/空目录/无音频/force）、split 5（copy 两段/durations/单关键帧 partial/越界/缺文件）、schema examples 1、隔离 2（`_job_dir` 数据根解析 + 真实库指纹负例）、服务单测 4（信封/错误码默认/事件 scope/五 op 校验分发）。

---

## 4. 已知行为差异（照实列，未改引擎）

1. **直链 `durationSec=null`**：generic 提取器的 meta 无 `duration`，`download-run` 成功结果回传 `null`（契约允许 `["number","null"]`）；HLS/带 formats 的源正常回传。
2. **SRT 软字幕受 `-shortest` 截短**（ADR D8，引擎原样）：字幕流 1.5s 时 5s 源产出 ~1.5s；服务回传 ffprobe 实测产物时长并在差 >3s 时追加中文 warning，未修 `merge_pair`。
3. **单关键帧源 copy 切片第二段必败**（引擎实测口径）：服务回传 `partial` + `failed[index=2]`；`mode=auto` 时引擎自动重编码兜底，本轮未改。
4. **探测失败吃满引擎重试**：`fetch_info_json` 默认 4 次尝试 + 5/10/15s 退避，`probe-failed` 用例耗时 ~35s —— 与 GUI 同口径，未缩短。
5. **cancel 的 `cancelling` 边界**：任务目录存在但 `job.json` 缺失（或 run 进程已死且未写终态）时，取消只能等满 `waitMs` 返回 `cancelling`；服务不探测对端进程存活性，终态由 TS 侧 `download:start` 的 resolve 收口（ADR §7.1）。
6. **split 默认目录无时间戳**：按 ADR §5.5 固定 `<数据根>/data/agent_out/<stem>_split`，与 legacy CLI `_agent_out_dir()` 的带秒级时间戳子目录行为不同（按 ADR 冻结执行）。
7. **`duplicate-queue` 由 TS 队列层产生**：Python 服务不产生该码（ADR §7.1，重复判定键在队列层）；schema 枚举保留。
8. **心跳口径**：probe 10s、download-run/merge-run/split-run 15s（`[心跳] 处理中（已运行 Ns）`，dim）；下载进度 label `下载 N%`、合并 `合并`、切片 `切片 N%`。

---

## 5. 学习库零写入证据

- 全程测试环境：模块级 `VT_DATA_ROOT=临时目录` + `VT_NO_SYNC=1` + `VT_NO_CALIB_SYNC=1`，子进程经 `_service_env()` 注入同组变量；`MediaKbIsolationTest` 以程序根为 cwd 跑真实 merge 服务（最接近生产的负例）。
- 指纹三次采样（全量测试前 / 全量测试后 / 回归后）：`SHA256=3B405C4E…F4680C`、size=2224530、mtime_ns=1795837231555102000 —— **完全一致**。
- 诚实边界：会话期间 `subtitle_learned_kb.json.bak_20261128_114030/114031` 两个备份由**并行的 TS 基线测试**（经 agent_cli 起 Python 子进程）产生，时间早于本任务首次测试运行；其写入后内容哈希仍等于冻结值（等内容重写），本任务自身的全部运行零写入。

---

## 6. 与契约的偏差汇总

无字段级偏差：五类 op 的 params/result 字段、错误码、超时默认值（probe 120s / run-merge-split 0 / cancel 30s）、心跳、32MiB 上限、`scope:"download"` 均按 schema/ADR 实现。§4 所列为引擎既有行为的服务侧呈现差异，均为契约已接受或已声明的语义。
