# I3 字幕服务临时探测报告

- 日期：2026-11-27
- 范围：只读/临时目录正式探测；正式证据不包含真实翻译/ASR/AI 端点的有效调用（初次 ASR 门禁试探的偏差见 §1）。
- 脚本：`docs/round4/probes/run_probes.py`
- 机器结果：`docs/round4/probes/probe-results.json`
- 契约校验：`docs/round4/probes/contract-validation.json`
- 体系：Windows，PowerShell 7；Python：`D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe`

---

## 1. 执行方式与隔离

```powershell
D:\Agent Work\软件开发\视频工具箱\tools\python\python.exe `
  docs\round4\probes\run_probes.py
```

脚本内：

- `tempfile.mkdtemp(prefix="vt-r4-probe-")` 作为唯一工作目录。
- `VT_DATA_ROOT = <tmp>/data-root`；`VT_NO_CALIB_SYNC=1`；`PYTHONDONTWRITEBYTECODE=1`。
- `cwd = <tmp>`；所有产物、报告、临时音频只落临时目录。
- `translate` 用进程内 `FakeTranslator` 替换 `make_translator`，真实执行 `features._api.commands.translate.run` 与 `ASRData.save`，**不触网**。
- `calibrate-ai` 只读函数签名/源码事实，不调用。
- `compose` 用本地 ffmpeg 生成 2 秒 320×240 测试视频 + 2 条 SRT；只做本地合成。

### 约束执行记录（重要）

- 最终脚本**没有**执行有效音频的 transcribe；只测了“文件不存在”的前置失败。
- 在最初的探测设计里，曾用 1 秒静音 WAV 触发过一次 transcribe 门禁；日志显示默认落到 `TranscribeModelEnum.WHISPER_API` 并进入“提交转写请求”，随即失败退出。发现该分支可能触网后**立即停止**，该次结果未纳入 `probe-results.json`，最终脚本已移除有效音频分支。审计日志保留在 `docs/round4/probes/logs/probe-first-attempt.json`。
- 该次尝试没有产出 SRT；但这是一次约束执行偏差，记录在此供审计。后续所有 ASR 结论均来自代码阅读与缺失文件前置失败，不来自真实转录。
- Python 源仓库 `git status` 中有大量**既有**未提交改动；`subtitle_learned_kb.json` 的 mtime 为 19:25:05，早于正式 probe 开始 19:28，不是本轮探测写入，本轮也没有回退它。

---

## 2. 模式归一（13 项）

`calib_core.data.modes.normalize_mode` 实测：

| 旧键 | 归一后 |
|---|---|
| `bi` | `bi` |
| `ja` | `wuwa-ja` |
| `jpe` | `endo-ja` |
| `ko` | `wuwa-ko` |
| `ak` | `ak` |
| `akko` | `ak-ko` |
| `endo` | `endo` |
| `zho` | `zho` |
| `pgr` | `pgr` |
| `pgren` | `pgr-en` |
| `wwoc` | `wwoc` |
| `react` | `react` |
| `zel` | `zel` |

结论：旧 12 UI 键全部命中；`zel` 也可调用（旧 UI 未列）。未出现未知键 fallback；契约要求未知键 `invalid-request`。

---

## 3. 机械校准：rows 与 CLI `changes` 的 3 行偏差

fixture：`tools/fixtures/fixture_bi.srt`，`mode=bi`：

| 指标 | 值 |
|---|---:|
| `calib_core.engine.process` 返回 rows | **108** |
| 报告总行数 | **112** |
| 报告数据行（以 `` ` `` 开头） | **108** |
| 报告前四行 | `# 字幕校准对照报告`、空行、表头、`--- | --- | --- | ---` |
| `agent_cli calibrate --json` 的 `changes` | **111** |
| `111 - 108` | **3** |

根因：`features/_api/commands/calibrate.py` 的 `_enrich` 用“报告总行数 - 1”算 `changes`；报告实际有 4 行前缀（标题、空行、表头、分隔行），所以多 3。

**裁决**：内部 `CalibrateResult.changes` 必须等于 `rows.length`（108），不得使用 CLI 信封的 111；不修改 Python CLI。

### statsOnly

- `calib_core.engine.process(src, None, None, mode="bi")` 返回 `rows=108`、`hits` 非空；`out/report` 均不存在。
- `agent_cli calibrate --json`（不传 out）返回信封只有 `ok/script/exit_code`，**没有 `changes`、没有 rows/hits**。
- 结论：`statsOnly` 的结构化 rows/hits 必须由服务包一层 `calib_core.engine.process`，不能透传 CLI。

---

## 4. 翻译：双语布局与 `cues` 不可拆

离线 `FakeTranslator` 对 3 条中文 cue 翻译，`batch=1`：

正常输出 `translate_ok.srt`：

```
1
00:00:00,000 --> 00:00:01,000
第一句
译:第一句

2
...
```

部分失败（第 2 条抛错）输出 `translate_partial.srt`：

```
1
...
第一句
译:第一句

2
...
第二句

3
...
第三句
译:第三句
```

响应：

- 正常：`ok=true`、`n_cues=3`、`n_failed_lines=0`。
- 部分：`ok=false`、`n_failed_lines=1`、`n_failed_chunks=1`，文件仍存在。
- 失败 cue 只保留原文，没有 `ERROR`。

**关键证据**：对生成的正常双语 SRT 重新 `ASRData.from_subtitle_file()`：

| no | `source`（重解析后） | `translated` |
|---|---|---|
| 1 | `第一句\n译:第一句` | 空 |
| 2 | `第二句\n译:第二句` | 空 |
| 3 | `第三句\n译:第三句` | 空 |

因此旧 `translate:run` 的 `cues` **不能**靠拆双语 SRT 还原；内部服务必须返回 `segments`（no/startMs/endMs/source/translated），适配层再映射 `CueDto`。

---

## 5. Compose：本地 ffmpeg 真实行为

测试视频：2 秒、320×240、h264 + aac；字幕 2 条。

| 场景 | 结果 | ffprobe 流 |
|---|---|---|
| `--mode soft --out soft.mp4` | `ok=true`，16916 bytes | h264 / aac / mov_text |
| `--mode burn --out burn.mp4` | `ok=false`，ffmpeg 退出码 4294967274 | 无输出 |
| `--mode mkv --out good.mkv` | `ok=true`，15324 bytes | h264 / aac / subrip |
| `--mode mkv --out wrong.mp4` | `ok=true`，16916 bytes | h264 / aac / **mov_text**（实际 mp4） |
| 缺省 out | `ok=true`，`<tmp>/data-root/data/agent_out/20261127-193054/clip.composed.mp4` | — |

### 5.1 `mkv` + `.mp4` 静默 soft

`wrong.mp4` 的 envelope 仍返回 `mode:"mkv"`，但输出是 mp4/mov_text；Python `compose.py` 在无 audio 时只判断 `mode=="burn"`，否则一律走 soft，不校验扩展名。

**契约**：`mode=mkv` 且 `out` 非空时必须 `.mkv`，否则 `invalid-output`；服务在调用 Python 前预检，不能依赖 Python。

### 5.2 `burn` 的 Windows 路径 bug

失败尾部：

```
Unable to parse "original_size" option value
"/Users/LENOVO/AppData/Local/Temp/vt-r4-probe-.../clip.srt" as image size
Error applying option 'original_size' to filter 'subtitles': Invalid argument
```

`compose.py` 把 `sub` 变成 `C:/Users/...` 后直接拼进 `subtitles='...'`；ffmpeg filter 把盘符冒号误解析成 `original_size` 选项。**R4 必须修路径转义（如 `C\:/...`）或改用临时相对路径/安全 copy；否则 burn 在 Windows 不可用。**

---

## 6. ASR：只测前置失败

`features._api.commands.transcribe.run({"file": missing})`：

```
{"ok": false, "error": "文件不存在：...\\missing.mp4"}
```

在 `_engine()` 之后、`prepare_runtime_env` / `apply_asr_to_engine` 之前失败；未启动模型。

有效音频分支未纳入正式探测（见 §1 约束记录）。代码事实：

- `transcribe.py` 在 `apply_asr_to_engine()` 失败时返回 `ASR 配置未就绪：...`。
- `TaskFactory.create_transcribe_task` 的配置从 Python 设置来；`params` 只接受 `lang`。
- 视频/音频临时文件 `<out stem>.tmpaudio.m4a` 只在成功后 `os.remove`；失败会留下。
- 旧 IPC 的 `mode/model/smartSplit/wordTimestamps` 没有对应 Python per-run 参数，只能忽略并记录 `override-ignored`。

---

## 7. AI 校准：未执行，只读签名

`inspect.signature(features.calibrate.calib_ai_agent.calibrate)`：

- 有 `resume_from`、`prev_changes`、`round_no`、`style`、`thinking`、`web`、`media`、`chunk_cues`、`max_chars` 等参数。
- 结果键包含：`ok/out/report/script_changes/ai_changes/rejected/round/error/accepted/rejected_items/seconds/resumed_from`。
- `resume_from` 优先于脚本基线；`prev_changes` 期望 `[(no, old, new)]`，不是对象数组。
- `out` 缺省 `<src stem>.calib.srt`；`report` 缺省 `<out stem>.ai.md`；报告标题 `# AI 校准报告（第 N 轮）`。

**未执行任何 AI/网络调用。**

---

## 8. 契约机器校验

`docs/round4/probes/validate_contract.py`：

- `jsonschema.Draft202012Validator.check_schema` 通过。
- `$defs = 42`。
- 17 个有效样例全部通过；11 个无效样例全部被拒。
- 结果：`docs/round4/probes/contract-validation.json`：`ok=true`、`failures=[]`。

覆盖的负例包括：未知 op、AI round>1 缺 resumeFrom/out、AI round=1 带 resumeFrom、compose mkv 输出 `.mp4`、deepl 缺 secret/null secret、transcribe 传 `mode` 覆盖、calibrate statsOnly 带 out、负 timeout、status=failed 但 ok=true。

---

## 9. 结论

1. 模式归一表可直接作为旧键→新子键的权威映射。
2. 机械 `changes` 的 111 是报告行数 bug；服务必须用 rows=108。
3. `statsOnly` 的结构化 rows/hits 只能由 `calib_core.engine.process` 提供。
4. 翻译必须返回 segments；双语 SRT 不可靠地反解。
5. `compose` 的 mkv/mp4 静默 soft 与 Windows burn 路径 bug 是必须由 R4 修的真实问题。
6. ASR/AI 未被真实执行；契约中相关结论来自代码与前置失败，不来自网络探测。
