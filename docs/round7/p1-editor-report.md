# Round7 / I5 · P1 实现报告：Python 字幕编辑服务（editor-service）

- 日期：2026-11-28
- 作者：P1 实现子模型（Python 侧）
- 契约：`contracts/editor-service.schema.json`（46 $defs / 37 examples / Action 判别联合 12 种，冻结）＋ `docs/round6/editor-adr.md`（ADR-0003 §4/§5/§6/§7）
- 工程根：`D:/Agent Work/软件开发/视频工具箱`（便携 Python `tools/python/python.exe` 3.12.10）
- 结论：**完成**。`tests.test_editor_service` **88/88 全绿**；schema 37 examples 全过；`agent_cli editor-service` 注册可用、`status` 功能计数保持 19/19；真实学习库零写入（SHA256/size/mtime_ns 前后一致）；引擎与已验收文件零改动（mtime/size 核实）。

---

## 1. 交付清单（全部新建于 src/features/，另加一处注册行）

| 文件 | 性质 | 说明 |
| --- | --- | --- |
| `src/features/_service_kit.py` | **提取副本** | 一次一进程服务壳骨架，自 `features/_media_service.py` 提取；来源行号与差异清单见 §2.1 |
| `src/features/_waveform.py` | **提取副本** | ffmpeg 波形峰值提取，自 `features/subtitle_edit/subtitle_editor_media.py` L76-253 提取；纯 stdlib 无 Qt；见 §2.2 |
| `src/features/_mpv_loader.py` | **提取副本** | `load_mpv` PATH+sys.path 双通道 dll 加载，自 `subtitle_editor_media.py` L28-73 逐字提取；不拖 PySide6，供后续 player daemon（ADR §10）用 |
| `src/features/_editor_service.py` | 新写 | 四类 op 权威实现（editor.load / editor.save / editor.transform / editor.waveform），引擎单源 `subtitle_editor_core`，见 §3 |
| `src/features/_editor_cli.py` | 新写 | 照 `_media_cli.py` 薄壳模板：sys.path 插入、handler 内延迟 import、`setup_editor_service` 注册、`__main__` 直跑 |
| `tests/test_editor_service.py` | 新写 | 88 用例，覆盖任务书第 6 点全集，见 §5 |
| `src/agent_cli.py` | **唯一既有文件改动** | 末尾追加 `editor-service` 注册 4 行（无 FeatureSpec，status 保持 19/19），位于全部测试通过之后 |

**零改动核实**（mtime/size 前后一致）：`src/subtitle_editor_core.py`（34938 B / 2026-11-26 09:07:29）、`src/features/_media_service.py`（58375 B / 2026-11-28 13:01:33）、`src/features/subtitle_edit/subtitle_editor_media.py`（23538 B / 2026-11-26 09:07:29）、`src/features/_media_cli.py`、`src/video_toolbox.py`。测试 `EditorKbIsolationTest.test_engine_files_untouched` 将该基线固化为回归守卫。

## 2. 提取副本来源与差异

### 2.1 _service_kit.py ← _media_service.py

| 内容 | 源行号 |
| --- | --- |
| ServiceError | L64-87 |
| _StdoutCapture | L92-133 |
| _Emitter | L139-225 |
| _Heartbeat | L228-251 |
| _invalid/_obj/_reject_unknown/_read_bool/_read_int/_read_str/_read_path/_read_request_id | L257-351（`_read_int_null`/`_read_url` 未带入：编辑契约用不到） |
| _peek_request | L358-369（参数化 ServiceSpec） |
| validate_request | L506-519（参数化 ServiceSpec） |
| _sanitize_urls / _brief | L546-571 |
| _deadline_check | L583-586 |
| _success / _failure | L1313-1341（`_partial` 未提取：编辑 op 无 partial，变换要么全成要么报错回滚） |
| _read_stdin / _write_response | L1356-1400 |
| main 骨架 | L1403-1474（op 集/校验器/执行器/心跳/固定超时全部经 `ServiceSpec` 注入） |

**与源的差异（全部为任务书/ADR 指定）**：
1. `ServiceError.RETRYABLE` 可配（类属性；编辑服务设为 `{timeout, save-failed, waveform-failed}`，对应 schema examples 的 retryable 口径）。
2. `_Emitter` scope **真参数化**（源文件接受形参却硬编码 `"download"`）；编辑服务恒 `"edit"`。
3. `ServiceSpec` 参数化装配：源文件的模块级 OPS/_VALIDATORS 常量改为宿主注入；编辑契约 params 不携带 timeoutMs（ADR D12），超时由 `ServiceSpec.timeouts` 按 op 固定（秒，0=无 deadline）。
4. 无 `canceled` 状态：编辑契约 status 仅 failed|timeout（ADR §4），`ServiceError` status 白名单收窄；KeyboardInterrupt 兜底由源 `canceled` 改为 `internal`「操作被中断。」。
5. 心跳线程名 `svc-heartbeat`；心跳间隔 15s（D12）。
6. 错误信封 `op` 兜底由 `download-probe` 改为 `spec.default_op`。

### 2.2 _waveform.py ← subtitle_editor_media.py L76-253

内容：`PEAKS_PER_SEC`(L79) / `WAVE_CACHE_DIRNAME`(L80) / `probe_duration`(L83-92) / `extract_peaks`(L95-165) / `_ffprobe_of`(L168-171) / `_unpack_s16`(L174-181) / `WaveformCache`(L184-253)。

**唯一差异**：`WAVE_CACHE_DIRNAME` 由 `"waveforms"` 改 `"waveform_cache"`（ADR D9：缓存落 `<数据根>/data/waveform_cache/`，宿主以 `<数据根>/data` 作为 data_root 传入）。回调 `on_progress`/`should_stop` 保持普通 callable（源文件本就不依赖 Qt 信号）。硬看门狗 600s（`threading.Timer` kill）随 extract_peaks 原样带入。

## 3. _editor_service.py 四 op 行为（对 ADR §5 逐条落点）

### 3.1 editor.load
`SubtitleDoc.load_file`（宽松解析 + `[说话人N]` 前缀剥离；ASS 走 `parse_ass`）。result：cues（EditorCue，speaker 恒显式输出，空串=无归属）/ meta（encoding=`doc.src_encoding`、newline、hasBom、path、skippedLines）/ style（读 `<数据根>/data/subtitle_style.json`，缺文件或坏 JSON → 引擎 `ASS_DEFAULT_STYLE`，21 键恒全）/ stats（引擎 `stats()`：count→nCues、chars→totalChars、zero→tooShort）。文件缺失 → `not-found`；OSError/解析异常 → `load-failed`。

### 3.2 editor.save
- save / export-srt(merged)：`SubtitleDoc.to_bytes` 字节不变式（UTF-8±原 BOM、原 newline、`HH:MM:SS,mmm`、speaker 拼回）；验收实测 **load→save 零编辑逐字节相同**（UTF-8 CRLF / UTF-8 BOM CRLF / UTF-8 LF / speaker 前缀对称）。
- export-srt + split：引擎 `split_by_speaker`（出场顺序，无归属轨恒最后）→ 分轨多文件 `<基名>-说话人N` / `<基名>-无归属`；`file` 语义取「基路径」（父目录为输出目录、basename 去扩展名为基名），路径本身是已存在目录时则该目录即输出目录、以目录名为基名（见 §6 偏差 7）。
- export-ass：`render_ass(cues, style, play_res=(1920,1080))`，恒 UTF-8+LF 无 BOM；style 缺省读 subtitle_style.json。
- `.bak` 首次覆盖（目标存在且无同名 `.bak` 才 `copyfile`，`bakCreated=true`；已有则不覆盖、值 false）。
- `persistStyle=true`：tmp + `os.replace` 原子写 `<数据根>/data/subtitle_style.json`（D8），下次 load 返回该样式。

### 3.3 editor.transform（12 action → 引擎原语）
shift/shift-all→`shift_cues`/`shift_all`；set-boundary→`set_boundary`；split→`split_cue`；merge→`merge_cues`（extra.index）；delete→`delete_cues`；insert→`insert_cue`（extra.index）；fix-overlaps→`fix_overlaps`（extra.fixed）；clamp-zero→`clamp_zero_length`（extra.fixed）；renumber→`renumber`（extra.fixed）；stats→`stats`（extra.stats，cues 不变 changed:false）；render-ass→`render_ass`（extra.ass，PlayRes 缺省 1920x1080）。

- **入参 deepcopy 回滚**：变换在 `copy.deepcopy(p["cues"])` 副本上进行，错误信封 result 恒 null，部分改原语（shift_cues/fix_overlaps 等原地改）绝不泄漏半成品；无 partial。
- **changed 判定**：优先用引擎返回值（shift 的实际位移、fixed 计数、删除条数），set-boundary/split/merge/insert 用前后元组快照对比兜底——set-boundary 设回原值也会正确给 changed:false。
- **非错误口径（§4 冻结）**：空选中/越界/无重叠/无零长条 → 成功 `changed:false` + 提示文案入 label（「没有可平移的条目」「没有需要修复的重叠」等，与 schema example 逐字一致）；`nothing-to-do` 不是错误码。
- **boundary-too-short**：引擎 `set_boundary` 是钳制语义（不报错），服务按冻结契约**前置校验**压短低于 `MIN_DURATION_MS=40` 即报 `boundary-too-short`（split 直接用引擎 False 返回）。label 表对齐 Qt：「平移/整体平移/改起点/改终点/切分/合并/删除/插入/修复重叠/清理零时长/重新编号/统计/渲染 ASS」。
- EditorCue 入参允许零长/倒挂（`endMs<startMs` 合法）；cue text 入站归一 CRLF→LF（防 `to_bytes` 撑成 `\r\r\n` 破坏字节不变式）；speaker null 归一 ""；cue 结构非法 → `invalid-cues`。

### 3.4 editor.waveform
`_waveform.WaveformCache.get_or_build`（磁盘缓存键=路径+size+mtime+pps）；进度 `emitter.progress`（scope=edit）；**双看门狗**：空闲 180s（经 `should_stop` 回调实现，有进度即续期）+ 硬 600s（extract_peaks 自带 Timer kill），空闲触发 → `timeout`（status=timeout，retryable）。空峰值时用 ffprobe 探测音频流区分两种情形：无音轨 → 成功 `hasAudio:false, peaks:[], sampleCount:0, durationSec:0`（D9 冻结：no-audio 不是错误码）；有音轨但零产出/探测失败 → `waveform-failed`（retryable）。缓存目录 `<数据根>/data/waveform_cache`（测试断言落点）。

### 3.5 协议与横切
- 信封同 media-service：`{version:"1.0.0", requestId, op, ok, status, error, result}`；成功恒 `ok:true/status:"ok"/error:null`；失败 `result:null`；32 MiB stdout 上限（`response-too-large`）。
- 错误码全集落契约：新增 load-failed / save-failed / invalid-cues / boundary-too-short / waveform-failed + 复用 invalid-request / not-found / unreadable / timeout / internal / response-too-large。
- stderr NDJSON：log/progress，seq 全局递增、scope 恒 `"edit"`；message 经 `_settings_service._redact` + `_sanitize_urls`（URL 去 query/fragment，R5 F3 口径）。
- 超时固定：load/save/transform 30s（骨架 deadline），waveform 无 deadline（双看门狗）；params 出现 `timeoutMs` 一律 invalid-request（契约 additionalProperties:false，测试覆盖）。
- 心跳 15s；学习库零接触。

## 4. 验收结果

| 验收项 | 结果 |
| --- | --- |
| `python -m unittest tests.test_editor_service -v` | **88/88 全绿**（~35s；日志 `docs/round7/logs/p1-test-editor.log`） |
| schema 校验 | 37 条 examples 按各自 $def 全过（`SchemaExamplesTest` 断言总数恰 37）；**每个**服务响应/stderr 事件在 `assert_service` 中逐条验 schema（top-level oneOf + LogEvent/ProgressEvent） |
| 字节级 round-trip | UTF-8 CRLF / UTF-8 BOM CRLF / UTF-8 LF / speaker 前缀对称：**Buffer.equals 原文件**；gb18030 内容级（引擎「写出统一 UTF-8」语义，见 §6 偏差 2） |
| 变换等价（ADR §9.2） | 12 action 逐个：服务输出 vs 直调引擎原语（`core.shift_cues(...)` 等）**逐字段一致**；fix-overlaps/clamp-zero 结果与 schema example 数值逐位一致（3799 / 5040 / 9040） |
| 零长/倒挂 | 合法入参；clamp-zero 拉直 end=start+40；save 端零长/倒挂 cue 原样写出（引擎不擅自拉直） |
| speaker 对称 | load 剥 `[说话人N] `、save 拼回、分轨 `-说话人N`/`-无归属`、ASS Name 列回写、PlayResX/Y 1920/1080 |
| waveform | lavfi 本地造媒体（无外网）：有音轨 hasAudio:true（2s≈400 峰值）、缓存命中一致、缓存目录落点正确；无音轨成功 `hasAudio:false`；坏文件 waveform-failed；not-found |
| 回归 | `tests.test_subtitle_service` **32/32 全过**；`tests.test_media_service` 实载 **50** 用例，49 过 + 1 个**既有环境 flaky**（`test_download_run_cancel_midway`，见 §6 偏差 9 取证：任务启动前首跑即失败、移除本轮注册行后仍失败，非本轮引入；组合跑 170 用例仅此 1 失败，editor 88 + subtitle 32 全绿。任务书「49/49」与实载数差 1，或为当次运行存在条件跳过用例） |
| agent_cli | `agent_cli editor-service --help` 可用；`echo JSON | python src/features/_editor_cli.py` 直跑通（load/transform/save/waveform 四 op 冒烟全过）；`status` 功能计数 **19/19** 不变 |
| 学习库零写入 | SHA256 `3B405C4E…` / size `2224530` / mtime_ns `1795839878258491000` 前后一致；`data/subtitle_style.json`（真实样式）指纹一致；persistStyle 只落隔离数据根 |
| 引擎零改动 | mtime/size 核实 + 测试守卫（§1） |

## 5. 测试矩阵（tests/test_editor_service.py，88 用例）

- **ProtocolTest**（8）：空 stdin / 非法 JSON / 非法 requestId / 错 version / 未知顶层字段 / params 携带 timeoutMs / 未知 op / 缺 file → 全 invalid-request 且 stdout 恰好一个 JSON。
- **ParamsValidationTest**（17）：相对路径、meta 缺 hasBom、坏 newline、坏 mode、cues 非数组、cue 多余字段/缺字段/负值/speaker 非串、未知 action type（「action 类型未知」）、merge 单下标、render-ass 缺 style、style 多余/缺失键、pps 越界、waveform 缺 file、四 op validate_request 直调分发。
- **CueDtoTest**（4）：speaker null→""、CRLF 归一 LF、零长/倒挂合法、DTO 形状。
- **RoundTripTest**（10）：四变体字节相等、gb18030 内容级、speaker 对称、meta/stats 断言（含 skippedLines 引擎口径）、skipped 计数、ASS 载入、not-found。
- **TransformEquivalenceTest**（15）：12 action 等价 + shift keepOrder=false + deepcopy 无半成品泄漏。
- **NothingToDoTest**（6）：fix-overlaps/shift 越界/delete 越界/merge 单有效/clamp 无零长/renumber 已有序 → changed:false + 提示 label。
- **BoundaryTooShortTest**（4）：set-boundary start/end 压短、split 太近、下标越界。
- **SpeakerExportTest**（4）：merged 拼回、split 三轨、ASS PlayRes+Name 列+无 BOM+LF、持久化样式生效。
- **SaveBakTest**（3）：首次覆盖/二次不覆盖、新文件无 bak、目录缺失 save-failed(retryable)。
- **PersistStyleTest**（2）：原子写+回读、不 persist 不落盘。
- **WaveformTest**（5）：有音轨、缓存命中+目录落点、无音轨、not-found、坏文件。
- **SchemaExamplesTest**（1）：37 examples。
- **ServiceUnitTest**（8）：scope=edit、retryable 全表、信封形状、timeout 状态、label 表、分轨落点/后缀工具、stats 映射、零长/倒挂 save 原样写出。
- **EditorKbIsolationTest**（2）：真实库+真实样式指纹（cwd=程序根跑真实服务三连）；引擎文件 mtime/size 基线守卫。

## 6. 与契约/任务书的偏差（照实记录）

1. **skippedLines 引擎口径**：引擎 `parse()` 把 SRT 序号行也计入 skipped（N 条字幕 → skippedLines=N，实测确认）。schema 描述为「非法行数」，但引擎冻结禁改，服务原样透传；测试按引擎口径断言（2 条 SRT → 2）。UI 若直接展示「跳过 N 行」需注意此语义。
2. **gb18030 round-trip 非字节级**：引擎「写出统一 UTF-8」，非 UTF-8 源 load→save 必然重编码；字节级等式只对 UTF-8±BOM 成立。gb18030 按「内容级 round-trip + 产物合法 UTF-8」验收（任务书将该变体列入字节级清单，此处照实降级为内容级，属引擎语义而非服务缺陷）。
3. **load 缺文件用 `not-found`**（复用码）而非 load-failed；打开/解析异常才 load-failed。未用 `unreadable`。
4. **set-boundary 前置校验**：引擎 set_boundary 是钳制语义，契约冻结「压短→boundary-too-short」，服务在调引擎前自查报错（引擎永不因压短失败）。
5. **无音轨判定加一次 ffprobe**：extract_peaks 对「无音轨」与「坏文件」都返回空峰值，为满足「no-audio=成功」冻结口径，空峰值时追加 ffprobe 音频流探测（探测失败归 waveform-failed，不误报无音轨）；空峰值不入缓存（提取副本自身规则）。
6. **空闲看门狗 180s** 以 `should_stop` 回调实现（extract_peaks 每 chunk 前轮询）；硬 600s 为副本内建 Timer。ADR「idle 180s + 硬 600s」双档落位。
7. **export-srt split 的 `file` 语义**：契约文字「时为输出目录」与 example `D:\素材\ep01_split`（基路径形态）并存，服务按「基路径（父目录+基名）；已是存在目录则目录即输出目录」双兼容实现，分轨名 `<基名>-说话人N/-无归属`。
8. **merge 返回 extra.index**（任务书「insert/merge→extra.index」）；split 不带 extra（TransformExtra 定义 index 仅 insert；renumber 恒带 extra.fixed 即使 changed:false）。
9. **既有 flaky（已取证非本轮引入）**：`tests.test_media_service.DownloadRunTest.test_download_run_cancel_midway`（24MB 节流下载 + 跨进程取消时间窗，断言「取消后不得残留未完成临时文件」）。取证：① 任务启动前的**首次基线组合跑**（P1 任何代码落盘之前）该用例即失败；② **移除本轮 editor-service 注册行**（Python 侧回到基线状态）后单独重跑仍失败；③ 单测隔离重跑 3/3 失败、另一次隔离通过——纯时序敏感竞态（服务端节流线程 ConnectionResetError / 清理窗口），受整机负载影响（并行 P2/P3 作业期间失败率上升）。与本轮交付无关，未修改该测试。
10. **`_service_kit` 工具子集**：任务书列出的工具全数带入，另加依赖项 `_invalid`/`_read_request_id`；`_read_int_null`/`_read_url` 未带入（编辑契约无对应字段，报告记录）。
11. **KeyboardInterrupt 兜底**改 `internal`（编辑契约无 canceled 状态，§2.1 差异 4）。

## 7. 日志

- `docs/round7/logs/p1-test-editor.log`：editor 套件 verbose 全量输出（88 tests, OK）。
- `docs/round7/logs/p1-regression.log`：三套件组合回归 + flaky 取证四条 + KB 指纹复验（170 tests，1 fail=既有 flaky；subtitle 32/32、editor 88/88 全绿）。
- `docs/round7/logs/p1-smoke.log`：四 op 直跑（`echo JSON | python src/features/_editor_cli.py`）冒烟记录。

## 8. 交接给 P2/TS 侧的注意点

1. `meta.skippedLines` 对常规 SRT = cue 条数（引擎口径），编辑页状态栏展示前建议换算 `skipped - nCues` 或直接用 `stats.nCues`。
2. transform `changed:false` 时 label 是提示文案（schema example「没有需要修复的重叠」逐字），TS 直接透传状态栏、不压撤销栈。
3. export-srt split 时 `file` 传**基路径**（如 `D:\素材\ep01_split`）；导出 ASS 恒 UTF-8+LF，`SaveMeta` 忽略。
4. waveform `durationSec` 在无音轨时恒 0（schema allOf 冻结）；有音轨时 peaks 值为 0..255 整数。
5. 波形缓存键含 pps：切换 `peaksPerSec` 会自动失效重建。
