# compose 行为盘点（W2 第三刀的 oracle 基准）

来源全部为源仓只读代码，未凭记忆补参数。行号对应当前 Python 仓 v3.4.0。

## 1. 分层与入口

| 层 | 文件 | 作用 |
| --- | --- | --- |
| 服务 | `src/features/_subtitle_service.py:1109 _op_compose` | 校验输入、算默认输出、套 outputPolicy、落到临时目录再 `os.replace` 到最终路径、统计 `partial_output` |
| 命令 | `src/features/_api/commands/compose.py:56 run` | soft / burn / 带音轨 merge 三种编排 |
| 纯函数 | `src/features/compose/subtitle_compose_core.py:25 build_command` | soft 模式 argv 拼装（mp4 → mov_text，mkv → srt） |
| 纯函数 | `src/core/download/media.py:252 merge_pair` | 带独立音轨的音视频合并 argv |

## 2. 输入校验（顺序即行为）

1. `video` / `sub` 必须存在且是普通文件（`_check_src`，错误码 `not-found` / `unreadable`）。
2. `audio` 可选；给了就必须存在。
3. `mode ∈ {soft, burn, mkv}`（服务层只透传；命令层 `mode == mkv` 时输出必须以 `.mkv` 结尾，否则 `invalid-output`）。
4. 输出路径：
   - 未给 `out` → `<_data_root>/data/agent_out/<YYYYMMDD-HHMMSS>/<视频名去扩展名>.composed.<mp4|mkv>`（`_op_compose` 1116-1123 + `_api/runtime.py:46`）。
   - `out` 与「原视频 / 字幕 / 音轨」同一路径 → `output-conflict`。
   - 扩展名必须是 `.mp4` 或 `.mkv`，且与容器一致（TS 侧已校验）。
5. `outputPolicy`：`unique`（默认，存在则追加 `(2)(3)…`）/ `overwrite` / `fail-if-exists`（`_resolve_output` 572-584）。
6. 父目录不存在则创建；创建失败或不可写 → `output-conflict`。

## 3. soft（软封装，不重编码）

`subtitle_compose_core.build_command`（25-62）：

```
ffmpeg -y -hide_banner -nostdin -i <video> -progress pipe:1 -nostats -i <sub>
  -map 0:v:0 -map 0:a? -map 1:0
  -c:v copy -c:a copy -c:s <mov_text|srt>
  -metadata:s:s:0 language=chi
  <out>
```

- `.mp4/.m4v/.mov` → `mov_text`；`.mkv` → `srt`（`SOFT_CODECS` 17-22）。
- 输出不能等于原视频（26-49），否则报「输出文件不能就是原视频本身」。
- 输出目录不存在 → `invalid-output`。

## 4. burn（硬烧，视频重编码）

`_api/commands/compose.py:45 _burn_argv`：

```
ffmpeg -y -nostdin -i <video>
  -vf subtitles=sub.<ext>
  -c:v libx264 -crf 18 -preset fast -c:a copy
  <out>
```

- 字幕先复制到 `tempfile.mkdtemp(prefix="vt_burn_")` 下的 `sub.<ext>`，**以该临时目录为 cwd** 运行，滤镜只写相对名，绕开 Windows 盘符与中文路径转义（文件头注 8-14）。
- 临时目录在 `finally` 删除。

## 5. 带独立音轨（merge_pair）

`core/download/media.py:252-353`，`audio_type` 由扩展名决定：`.m4a` → m4a，否则 weba。

| 字幕类型 / 模式 | 关键参数 |
| --- | --- |
| 无字幕 | `-fflags +genpts -i video -i audio -c:v copy -c:a copy|aac 192k -map 0:v:0 -map 1:a:0 -movflags +faststart -avoid_negative_ts make_zero -shortest` |
| srt（软字幕） | 同上 + `-c:s mov_text -map 2:s:0 -metadata:s:s:0 language=chi` |
| ass + burn | `-vf subtitles='<abs path>'` + `-c:v libx264 -crf 18 -preset fast`，音频按类型 |
| ass + mkv | 输出改 `.mkv`，`-map 0:v:0 -map 1:a:0 -map 2:s:0 -metadata:s:s:0 language=chi -shortest`，`-c:v copy` |

- 音轨编码：m4a → `-c:a copy`；weba → `-c:a aac -b:a 192k`。
- 命令层选择：`ass_mode = burn`（mode=burn）/ `mkv`（输出 .mkv）/ 其它已由 TS 侧映射；`sub_type = srt` 只有 `.srt`，其余按 ass。
- 命令层日志：`[信息] 走引擎 merge_pair（<atype> 音轨 + <sub_type> 字幕，<硬烧|封装>）`。
- 返回 `mode: "merge"`，容器按输出扩展名。

## 6. 进度口径

`subtitle_compose_core.parse_progress`（68-91）：

- 只认 `-progress pipe:1` 的 `key=value` 行。
- `progress=end` → 100；其它 `progress=*` 忽略。
- `out_time_ms` / `out_time_us` 的**单位是微秒**（字段名是 ffmpeg 历史坑）：`min(99, int(us/1000*100/total_ms))`。
- 无总时长或解析失败 → 不报进度。

## 7. 失败与半成品

服务层（`_op_compose` 1131-1167）：

- 先写到 `<final 父目录>/.vt_compose_* / <basename>`，成功后 `os.replace` 到最终路径；失败时若临时产物存在则 `partial_output=true` 并删除。
- `ffmpeg` 退出码非 0 或产物不存在 → `engine-error`，错误文本取 stderr 末 6 行。
- 启动失败 → `engine-error`（ffmpeg 启动失败：…）。

## 8. TS 侧现状差异（本轮要补齐）

| 项 | Python | 当前 TS（composeSubtitles） | 本轮动作 |
| --- | --- | --- | --- |
| 执行 | Python `compose_cmd.run` | `invokeSubtitleService('compose')` | 改原生 ffmpeg |
| 默认输出 | `data/agent_out/<ts>/<名>.composed.<ext>` | 由 Python 决定 | 原生按同口径 |
| outputPolicy | unique/overwrite/fail-if-exists | 仅传 `unique` | 原生实现三策略（当前调用只用到 unique） |
| 临时目录 + 原子移动 | 有 | Python 内部 | 原生复刻 |
| 输出＝输入校验 | 服务层 | 未做 | 补 `output-conflict` |
| 进度 | `-progress pipe:1` | 无（仅完成日志） | 原生解析并发 `compose` 进度 |

## 9. 本轮落地与有意偏离

已落地：`compose-core.ts`（argv / 进度 / 命名 / 默认名）+ `compose-native.ts`（校验、临时目录、原子移动、失败清理），
`composeSubtitles` 不再走 Python 服务。

两处有意偏离，均有理由且已在报告登记：

1. **不预检父目录 `W_OK`**：Python `_ensure_parent` 用 `os.access(parent, W_OK)`，Windows 上对 ACL 易给假阳性；改为真写失败时返回 `output-conflict`。
2. **默认数据根少一层 `data_dir.txt`**：TS 取 `VT_DATA_ROOT` → App 根；Python 还有源仓根下的 `data_dir.txt` 指针。显式 `out` 不受影响。

另：`merge_pair` 的 `reencode_video` 重试开关在 Python 服务层本就没有传入，本轮同样不自动重试，保持行为一致。
