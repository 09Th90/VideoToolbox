# Round13 视频切片（split-run）Python → TypeScript 行为盘点

- 源仓（只读 oracle）：`D:\Agent Work\软件开发\视频工具箱\src\features\split\video_split.py`、`src\features\_media_service.py::_op_split_run`
- TS 落点：
  - 纯函数：`apps/desktop/src/main/services/split-core.ts`
  - 执行器：`apps/desktop/src/main/services/split-native.ts`
- 差分门禁：`tools/parity/split-parity.mjs`（oracle `tools/parity/oracles/split_oracle.py`，actual `tools/parity/split-actual.mts`）
- 单测：`tools/split/split-core.test.ts`、`tools/split/split-native.test.ts`
- 真实产物证据：`.cache/round13/split/`（`manifest.json` + copy/encode 各 3 段 mp4）

## 一、常量对齐

| Python | TS | 状态 |
| --- | --- | --- |
| `MIN_SEGMENT = 1.0` | `MIN_SEGMENT = 1.0` | 已对齐 |
| `_MP4_VCODECS = {h264, hevc, av1, vp9, mpeg4, mpeg2video}` | `MP4_VCODECS` 同集合 | 已对齐 |
| `_MP4_ACODECS = {aac, mp3, ac3, eac3, alac}` | `MP4_ACODECS` 同集合 | 已对齐 |
| `_SPLIT_RE = /[\s,，;；、|\n\r\t]+/` | 同一正则 | 已对齐 |
| `_DUR_RE`（h/时/小时、m/分/分钟、s/秒，忽略大小写） | 同一正则移植 JS | 已对齐 |

## 二、函数清单

| Python 函数 | 判定条件 / 边界 | TS 对应实现 | 状态 |
| --- | --- | --- | --- |
| `tokenize(text)` | 分隔符切词，空串丢弃；`(text or "").strip()` | `tokenize` | 已对齐 |
| `parse_hms(token)` | 全角冒号/句号归一；`HH:MM:SS`/`MM:SS`/`SS`；段数 >3 报错；非数字报错；负值报错；分/秒 ≥60 报错 | `parseHms` | 已对齐 |
| `parse_duration(token)` | 至少一个单位，纯数字不猜；`h/m/s` 与中文 `时/分/秒`；合计 ≤0 报错 | `parseDuration` | 已对齐 |
| `classify(tokens)` | 全含冒号 → points；全不含 → durations；混用报错（首冒号 token + 首无冒号 token 入文案）；空列表报错 | `classify` | 已对齐 |
| `plan_split(duration, text, kind)` | 见下表「方案边界」 | `planSplit` | 已对齐 |
| `probe_media(ffprobe, path)` | ffprobe JSON：format.duration + video/audio 流编码名/宽高；探测异常抛 `SplitError("ffprobe 探测失败：…")` | `probeMedia` | 已对齐 |
| `verify_segment(...)` | 存在且非空（<1024B 判空）；有视频流；时长 >0.2s；时长偏差容差；片头 3s + 片尾 `-sseof -3s` 解码抽检（`full_decode` 时全片解码）；校验失败返回 issues | `verifySegment`（split-native 内部） | 已对齐 |
| `hms(seconds, frac)` | 负数钳 0；非 frac 秒数 `int(round(sec))`（半偶舍入，不做秒→分进位）；frac 保留两位毫秒 | `hms` | 已对齐（含源仓「60 秒不进位」怪癖，见偏离 §四） |
| `stamp(seconds)` | `hms` 冒号替换为 `-` | `stamp` | 已对齐 |
| `_fmt(sec)` | 三位小数去尾零，空串回 `"0"` | `fmtArgv`（内部） | 已对齐 |
| `_copy_cmd(...)` | `-hide_banner -nostdin -v error -progress pipe:1 -nostats -ss … -i … -t … -map 0:v:0? -map 0:a? -c copy -avoid_negative_ts make_zero` | `buildCopyArgv` | 已对齐（argv 逐字节，差分门禁覆盖） |
| `_encode_cmd(...)` | `-c:v libx264 -preset veryfast -crf 18 -vf scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p -c:a aac -b:a 192k` | `buildEncodeArgv` | 已对齐（argv 逐字节，差分门禁覆盖） |
| `_target_ext(info, prefer_mp4)` | 非 prefer_mp4 → `.mkv`；视频编码在白名单且（无音轨或音频编码在白名单）→ `.mp4`，否则 `.mkv` | `targetExt` | 已对齐 |
| `_unique(path)` | 不冲突直用；冲突后缀从 `_2` 起递增 | `uniquePath(p, exists)` | 已对齐 |
| `split_video(...)` | 见下表「执行编排」 | `runSplitNative` 主体循环 | 已对齐 |
| `_run_ffmpeg(...)` | 读 `out_time_us=` 回调段内进度；stderr 线程排空；返回 `(rc, stderr)` | `runFfmpeg`（stdout 逐行解析 + stderr 流式累积） | 已对齐（线程排空 → Promise 流式收集，语义等价） |
| `_no_window()` | Windows `CREATE_NO_WINDOW` | spawn `windowsHide: true` | 已对齐 |
| `summarize(result)` | GUI/CLI 人读摘要（段数/合计时长/体积） | — | 未覆盖（服务 DTO 不经过该函数，前端摘要另行组装） |
| `_op_split_run(p, emitter, deadline)` | 服务编排：错误映射、默认输出目录、DTO 组装、partial/split-failed 信封 | `runSplitNative` 编排层 | 已对齐（见 §三） |

### 方案边界（`plan_split`）

| 边界 | Python 行为 | TS 行为 | 状态 |
| --- | --- | --- | --- |
| 时长 ≤0 | 抛「拿不到源视频时长…」 | 同文案 `SplitInputError` | 已对齐 |
| points 去重 | 重复记 warning「有重复时间点，已合并：N 个 → M 个」 | 同 | 已对齐 |
| points 反序 | 不报错，warning「时间点顺序写反了，已按由小到大重排」 | 同 | 已对齐 |
| 首点 ≤0 | 忽略并 warning「已忽略 00:00:00…」；只剩 0 抛「没有有效的切点…」 | 同 | 已对齐 |
| 切点越界 | `p >= dur - 1.0` 抛「时间点 … 已到/超过片尾…」 | 同 | 已对齐 |
| 段长 <1.0s | 抛「第 N 段只有 ….1 秒…切点挨得太近」 | 同 | 已对齐 |
| durations 单段 <1.0s | 抛「第 N 段只有 ….1 秒…时长太短」 | 同 | 已对齐 |
| 累计超片长 | `cursor + d > dur + 0.5` 抛「第 N 段超出片长…」 | 同 | 已对齐 |
| 片尾余 ≥1.0s | 追加一段，warning「片尾余 … 已追加为第 N 段」 | 同 | 已对齐 |
| 片尾余 >0.05s 且 <1.0s | warning「片尾余 ….2 秒…未单独成段」 | 同 | 已对齐 |
| 结果 <2 段 | 抛「只解析出 1 段——这不是拆分…」 | 同 | 已对齐 |
| 成功方案 | 段表 `{index, start, end, dur}` 均 round3；warning 列表 | 同结构 | 已对齐 |

### 执行编排（`split_video` / `_op_split_run`）

| 环节 | Python 行为 | TS 行为 | 状态 |
| --- | --- | --- | --- |
| 源文件不存在 | `not-found`「源视频不存在：…」 | 同 | 已对齐 |
| 探测失败 / 无视频流 | `SplitError` 文案含「探测失败」或「没有视频流」→ `unreadable`；其余 `SplitError` → `invalid-request` | 同一子串判定映射 | 已对齐 |
| 默认输出目录 | `<data_root>/data/agent_out/<主干>_split`；`data_root` = `VT_DATA_ROOT` > `data_dir.txt` > 程序根 | `resolveDataRoot` 同口径 | 已对齐 |
| 命名 | `<base>_part%02d_<start-stamp>-<end-stamp><ext>`；`_unique` 从 `_2` 起 | 同 | 已对齐 |
| 尝试顺序 | copy/auto：先 `target_ext` copy；mp4 不成再 copy `.mkv`；auto/encode：最后 encode `.mp4` | 同顺序，含两条兜底日志文案 | 已对齐 |
| copy 容差 | `max(1.5, min(5.0, segDur*0.01))` | 同公式 | 已对齐 |
| encode 容差 | `1.0` | 同 | 已对齐 |
| 校验失败 | 删除该段文件，计入 `failed`，不进 `outputs` | 同 | 已对齐 |
| 全部段失败 | `split-failed`「全部切片均未产出可播放文件。」，detail 取首条失败末行 | 同 | 已对齐 |
| 部分失败 | `partial`，保留已产出 DTO，message「N/M 段未能产出可播放文件。」 | 同，`partialOutput: true` | 已对齐 |
| DTO `plannedSegments` | 方案段数 | `plan.segments.length` | 已对齐 |
| DTO `segments` | `outputs.length`（不变量：二者相等） | 同，执行器直接以 `outputs.length` 回填 | 已对齐 |
| `outputs[].seconds` | 校验报告时长，round3 | 同 | 已对齐 |
| `failed[]` | `index/start/end/error`，error 截断 400 字 | 同 | 已对齐 |
| 日志 scope / 进度 label | scope 恒 `download`；进度「切片 NN%」 | 同 | 已对齐 |

## 三、错误映射对照（`_op_split_run`）

| 触发条件 | Python code | TS code | 状态 |
| --- | --- | --- | --- |
| 源路径不是文件 | `not-found` | `not-found` | 已对齐 |
| ffprobe 异常 / JSON 失败（文案含「探测失败」） | `unreadable` | `unreadable` | 已对齐 |
| 源无视频流（文案含「没有视频流」） | `unreadable` | `unreadable` | 已对齐 |
| 其余 `SplitError`（语法/切点/时长/方案） | `invalid-request` | `invalid-request` | 已对齐 |
| 全部段失败 | `split-failed` | `split-failed` | 已对齐 |
| 部分段失败 | `partial`（保留 result） | `partial`（保留 result） | 已对齐 |
| 执行期未预期异常 | `engine-error`「切片失败：…」 | 未单独映射 | 有意偏离（见 §四-3） |
| ffmpeg 引擎缺失 | `engine-unavailable`（`ensure_ffmpeg` 阶段） | 探测前 `-version` 预检 ffmpeg/ffprobe，任一启动失败/非 0 → `engine-unavailable`「ffmpeg 不可用：…」 | 已对齐 |
| 超时截止 `_deadline_check` | `timeout` | 未接线 | 未覆盖（见 §四-5） |

## 四、有意偏离 / 未覆盖

1. **`hms` 秒数不进位（保留源仓怪癖）**：Python 非 frac 分支 `int(round(sec))` 直接格式化，59.6s 输出 `00:00:60` 而非 `00:01:00`。TS 照抄该行为，未补进位；半偶舍入（`round(0.5)=0`）用 `pyRoundInt` 复刻。
2. **`round3` 舍入**：方案段表的 `round(x, 3)` 用 `Math.round` 近似；差分门禁数字容差 1e-6，tie 边界不影响比对结果。
3. **`engine-error` 未单独成码**：源仓把 `split_video` 内未预期异常包成 `engine-error`；TS 执行器当前让这类异常沿 Promise 拒绝上抛，由上层适配层兜底。本轮不新增 IPC/服务码，故未在 `runSplitNative` 内复刻该信封。
4. **`engine-unavailable` 已覆盖**：探测前对 ffmpeg/ffprobe 各跑一次 `-version` 预检，启动失败或退出码非 0 即返回 `engine-unavailable`，文案 `ffmpeg 不可用：<原因>`，与 Python `ensure_ffmpeg()` 阶段同构；预检失败不落盘任何产物。
5. **超时 / 取消未接线**：Python 的 `deadline` 截止检查与 `cancel` 事件未迁入 `SplitNativeDeps`；执行器目前无超时中止与中途取消钩子。
6. **`prefix` 段名前缀**：`split_video` 支持 `prefix` 覆盖源主干；服务层从不传该参数，TS 执行器固定用源文件名主干，与服务实际行为一致。
7. **`summarize` 摘要未迁**：纯展示函数，不进 run DTO。
8. **`split-failed` 全段失败分支仅代码对齐**：引擎预检会先于段级失败拦截缺失/不可启动的二进制；测试环境无确定性可触发「引擎正常但每段均校验失败」的真实样本，故该信封分支未在 native 单测中实跑，失败段删除不留半成品的清理逻辑同属此列。

## 五、验收证据

- 差分：`node tools/parity/split-parity.mjs` 退出码 0；golden/actual 落盘 `docs/round13/parity/split.golden.json`、`split.actual.json`。
- 单测：`node --import tsx --test tools/split/split-core.test.ts tools/split/split-native.test.ts` 24 项全绿；native 用 4 秒真实素材覆盖 copy / encode / auto / full 校验 / engine-unavailable 预检 / invalid-request / not-found / 无本进程派生的 python 子进程。
- 真实产物：`.cache/round13/split/manifest.json` + `sample-copy/`、`sample-encode/` 各 3 段 mp4。
