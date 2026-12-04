# merge-run 行为盘点（音画合并 Python → TypeScript 迁移）

来源全部为源仓只读代码 `D:\Agent Work\软件开发\视频工具箱`（v3.4.0），行号对应当前 Python 仓；
TS 侧实现位于 `apps/desktop/src/main/services/merge-core.ts`（纯函数，不 spawn）与
`apps/desktop/src/main/services/merge-native.ts`（真实 spawn ffmpeg/ffprobe，组装 DTO）。

## 1. 分层与入口

| 层 | Python 位置 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| 服务编排 | `src/features/_media_service.py:1040 _op_merge_run` | `merge-native.ts: runMergeNative` | 已对齐 |
| 字幕归一 | `_media_service.py:998 _resolve_sub` | `merge-core.ts: resolveSubtitle` | 已对齐 |
| 行记录 | `_media_service.py:1020 _merge_item` | `merge-native.ts: makeItem` | 已对齐 |
| 输出命名 | `_media_service.py:1029 _unique_merge_out` | `merge-core.ts: uniqueMergeOutput` | 已对齐 |
| 扫描 | `src/core/download/media.py:117 scan_media` | `merge-core.ts: scanMediaDir` | 已对齐 |
| 基础名 | `media.py:156 get_base_name` | `merge-core.ts: getBaseName` | 已对齐 |
| 字幕关联 | `media.py:160 find_subtitle` | `merge-core.ts: findSubtitle`（内部） | 已对齐 |
| 智能配对 | `media.py:171 smart_pair` | `merge-core.ts: pairMedia` | 已对齐 |
| 合并 argv | `media.py:252 merge_pair` | `merge-core.ts: buildMergeArgv` / `finalMergeOutput` | 已对齐（执行期补丁见 §6.1） |
| 时长探测 | `media.py:31 get_duration` | `merge-native.ts: probeDuration` / `probeDurationSync` | 已对齐（缓存见 §6.3） |
| 编码探测 | `media.py:57 probe_audio_codec` | `merge-native.ts: probeAudioCodec` | 已对齐 |
| 视频容器表 | `media.py:87 MERGE_VIDEO_EXTS` | `merge-core.ts: MERGE_VIDEO_EXTS` | 已对齐 |
| 时长阈值 | `src/core/download/urls.py:14 DURATION_THRESHOLD = 1.0` | `merge-core.ts: DURATION_THRESHOLD` | 已对齐 |

## 2. 自动模式（`mode=auto`）判定顺序

口径对齐 `_op_merge_run` 1054-1082，TS 见 `runMergeNative` auto 分支：

| # | 判定条件 | Python 行为 / 错误码 | TS 位置 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | `inputDir` 不是目录 | `not-found`「输入目录不存在：%s」 | native auto 分支 | 已对齐 |
| 2 | 扫描结果无视频 | `merge-failed`「目录中没有可合并的视频文件。」 | `scanMediaDir` 空判断 | 已对齐 |
| 3 | 无 m4a 且无 weba | `merge-failed`「目录中没有 m4a/weba 音频文件，无法配对。」 | native auto 分支 | 已对齐 |
| 4 | `selection` 非空：`os.path.normcase` 比对视频路径，命中为空 | `merge-failed`「选中的视频没有可合并的配对。」 | `normCase` + filter | 已对齐 |
| 5 | `force=true` | 纳入全部配对（含 `name_only`） | `filter.force` 分支 | 已对齐 |
| 6 | 默认 | 只保留 `perfect` / `duration`；为空 → `merge-failed`「没有符合条件的音视频配对（可尝试 force=true）。」 | `filter.default` 分支 | 已对齐 |
| 7 | 默认输出目录 | `<inputDir>/合成结果`（`outDir` 优先） | native auto 分支 | 已对齐 |

## 3. 手动模式（`mode=manual`）判定顺序

口径对齐 1083-1102，TS 见 native manual 分支：

| # | 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | `audioType=auto` | `probe_audio_codec` 实测；`codec=='aac'` → m4a（copy），否则 weba（`-c:a aac -b:a 192k`）；日志「音频实测编码 %s → 直接封装/转 AAC 192k」 | `probeAudioCodec` + 规则分支 | 已对齐 |
| 2 | 字幕归一 | 走 `_resolve_sub`（见 §5） | `resolveSubtitle` | 已对齐 |
| 3 | 配对行 | `matchType='manual'`、`diff=0.0` | rows 构造 | 已对齐 |
| 4 | 默认输出目录 | `dirname(abspath(第一个视频))`（`outDir` 优先） | `path.dirname(path.resolve(firstVideo))` | 已对齐 |

## 4. 智能配对（`smart_pair`）分支细节

`pairMedia` 对齐 `media.py:171-249`：

| 分支 | 条件 | 产物 | 状态 |
| --- | --- | --- | --- |
| 阶段 1 同名 | 基础名相同；m4a 优先，其次 weba | `diff=abs(视频时长-音频时长)`；`diff ≤ 1.0` → `perfect`，否则 `name_only`；同名字幕关联（srt 优先于 ass） | 已对齐 |
| 阶段 2 时长 | 阶段 1 未配对；在剩余 m4a / weba 中找 diff 最小者（严格小于才换最佳，m4a 循环在前故平局归 m4a）；`bestDiff ≤ 1.0` | `duration` | 已对齐 |
| 排序 | `perfect(0) → duration(1) → name_only(2)`，稳定排序 | pairs 顺序 | 已对齐 |
| 剩余列表 | Python 返回的 `remaining_*` 是**阶段 2 之前的快照**（配对后不回写） | `snapshotVideo/M4a/Weba` | 已对齐 |
| 重名基础名 | dict 推导后者覆盖前者 | `Map` 插入顺序后者覆盖 | 已对齐 |

### 扫描（`scan_media`）

- 视频容器：`MERGE_VIDEO_EXTS` 11 种（mp4/mkv/webm/mov/m4v/avi/flv/ts/m4s/wmv/f4v），跨扩展名去重、按文件名小写排序。
- m4a / weba / srt / ass 各自按文件名小写排序。
- Windows glob 大小写不敏感：`*.m4a` 与 `*.M4A` 两条模式各命中同一真实文件名，**音频/字幕列表保留重复**（视频列表跨扩展名去重）；TS 侧 `globExt` 同口径复刻。
- vtt / sub / smi / lrc / txt 等不进入任何列表。

## 5. 字幕归一（`_resolve_sub`）

`resolveSubtitle` 对齐 998-1017：

| 输入 | 判定 | 结果 | warning | 状态 |
| --- | --- | --- | --- | --- |
| 空路径 | — | `sub=null, subType=null` | 无 | 已对齐 |
| `.ssa` | 扩展名归一为 `ass` | `ass` | 无 | 已对齐 |
| 非 srt/ass（vtt/sub/smi/lrc…） | 丢弃 | `null, null` | `%s: 字幕 %s 格式不受支持，已忽略（仅支持 srt/ass）` | 已对齐 |
| `ass` + `assMode=ignore` | 丢弃 | `null, null` | `%s: ASS 字幕已按 assMode=ignore 丢弃` | 已对齐 |
| srt / ass（burn/mkv） | 保留 | 原路径 + 类型 | 无 | 已对齐 |

服务层 1135-1136 另有一道兜底：`st=='ass' && assMode=='ignore'` 时二次置空（native 循环内同位置复刻）。

## 6. 合并执行与 argv（`merge_pair`）

### 6.1 四条 argv 分支（`buildMergeArgv`，逐字节对齐 `media.py:276-347`）

| 分支 | 关键参数 | 状态 |
| --- | --- | --- |
| 无字幕 | `-fflags +genpts`；`-map 0:v:0 -map 1:a:0`；`-movflags +faststart`；`-avoid_negative_ts make_zero`；`-shortest` | 已对齐 |
| srt 软字幕 | 多 `-i <sub>`；`-c:s mov_text`；`-map 2:s:0`；`-metadata:s:s:0 language=chi`；其余同上 | 已对齐 |
| ass + burn | 无 `-fflags` / 无 `-avoid_negative_ts`；`-vf subtitles='<转义路径>'`；视频强制 `libx264 -crf 18 -preset fast`；音频按类型 copy/aac；`-movflags +faststart`；`-shortest` | 已对齐（转义见下） |
| ass + mkv | 输出扩展名改写 `.mkv`；`-map 2:s:0`；`language=chi`；`-shortest`；无 `-movflags` / 无 `-avoid_negative_ts` | 已对齐 |
| ass + ignore / 未知组合 | 返回 `null`（Python `else: return False, output_path`） | 已对齐 |

转义口径（burn）：`os.path.abspath(sub).replace('\\','/').replace("'", "\\'")`，TS 用 `path.resolve(...).replace(/\\/g,'/').replace(/'/g,"\\'")`。

音频编码：`m4a → -c:a copy`；`weba → -c:a aac -b:a 192k`。
视频编码：默认 `-c:v copy`；重试路径 `reencodeVideo → -c:v libx264 -crf 18 -preset fast`。

### 6.2 执行结果判定（native 循环，对齐 1111-1188）

| 项 | 规则 | 状态 |
| --- | --- | --- |
| 缺文件 | 视频不存在 →「视频文件不存在」；否则音频不存在 →「音频文件不存在」；记 `ok=false, mode='none'`，继续下一对，不中断 | 已对齐 |
| 成功条件 | `ok && finalOut && 文件存在 && size>0` | 已对齐 |
| `mode_used` 优先级 | ass+burn → `burn`；ass+mkv → `mkv`；重试过 → `reencode`；否则 `copy` | 已对齐 |
| 重试 | **仅手动模式**首次失败后以 `reencode_video=True` 重试一次；自动模式不重试 | 已对齐 |
| 时长截短 warning | 产物时长比源短 `>3.0s` → `%s: 产物时长 %.2fs 比源 %.2fs 短 %.2fs（-shortest 截短…）` | 已对齐 |
| weba warning | 每对 weba 追加 `%s: weba → AAC 192k` | 已对齐 |
| 时长回传 | `round(dur,3)`；取不到或 ≤0 → `null` | 已对齐 |
| warning 去重 | `dict.fromkeys` 保序去重 → `Set` 保序 | 已对齐 |

### 6.3 收尾三态（对齐 1190-1201）

| 条件 | DTO | 状态 |
| --- | --- | --- |
| `okCount==0` | `status='failed'`，`error.code='merge-failed'`，message「全部配对均合并失败。」，detail=首个错误 | 已对齐 |
| `failCount>0` | `status='partial'`，`error.code='partial'`、`partialOutput:true`，message「%d/%d 对合并失败，已产出的文件保留。」 | 已对齐 |
| 全部成功 | `status='ok'`，`error=null`；日志「合并完成：成功 %d / 失败 %d」 | 已对齐 |

日志 scope 固定 `download`，进度 label「合并」，`pct=round(current*100/total)` 封顶 0–100。

## 7. 有意偏离（附理由）

| # | 偏离点 | Python 行为 | TS 行为 | 理由 |
| --- | --- | --- | --- | --- |
| 1 | burn 滤镜盘符冒号转义 | `merge_pair` 仅做 `\`→`/` 与 `'`→`\'`，盘符冒号原样保留 | `buildMergeArgv` 产出与 Python 逐字节一致；`merge-native.ts: patchBurnArgv` 在 **spawn 前**把 `C:/…` 补丁为 `C\:/…` | 本机 ffmpeg 2026-08-06 构建的 `subtitles` 滤镜把盘符冒号误判为选项分隔符（`Unable to parse "original_size" option value`），不转义打不开产物；Python 原写法在同一台机器同样失败。argv 构造不偏离，仅执行期补丁。 |
| 2 | ffmpeg 引擎缺失处理 | `ensure_ffmpeg` 工具目录缺失时回退 PATH，再缺失则自动下载 ffmpeg | 只做路径 / PATH 解析；解析不到 → `engine-unavailable`，不自动下载 | 桌面端打包环境不允许运行期拉取 170MB 二进制；自动下载链路不在本轮迁移范围。 |
| 3 | 时长探测缓存 | `_DUR_CACHE` 以 `(abspath, size, mtime_ns)` 为键缓存，超 5000 条清空 | 每次 ffprobe 实探，未做内存缓存 | 合并任务为短批处理，缓存命中率低；缓存键依赖 mtime_ns，跨平台语义需另议。 |
| 4 | 中途截止 / 取消 | `_deadline_check(deadline, ok_n>0)` 在每对之间检查超时/取消 | 未接入 deadline 轮询；`options.timeoutMs` 暂未生效 | 取消原语依赖服务端 job 目录与事件桥，属集成层接线；本轮只迁移合并主链。 |
| 5 | 前置校验口径 | Python 服务假定入参已由适配层校验；`media-python.ts` 另有 invalid-request 校验 | `merge-core.ts: validateMergeOptions` 复刻适配层校验（模式 / inputDir / pairs / selection / force / 单对缺路径） | 原生链路不再经过 Python 适配层，校验必须前移到 core；消息文案与 `media-python.ts` 一致。 |

## 8. 未覆盖（本轮未实现）

| 项 | 说明 |
| --- | --- |
| ffmpeg 自动下载 | `deps.ensure_ffmpeg` 的下载 / 解压 / 锁定流程未迁移（见 §7.2）。 |
| `merge_mode` CLI 交互 | `media.py:356 merge_mode` 为命令行问答入口（含 has_ass 交互选 burn/mkv/ignore），非服务路径，不迁移。 |
| 非 merge-run 辅助函数 | `calib_media_for_srt`、`make_cover_1280x720`、`CALIB_MEDIA_EXTS` 属字幕校准 / 封面链路，不在本刀范围。 |
| `timeout` / `canceled` 终态 | native 链路当前只产出 `ok / partial / failed`；超时取消状态待集成层接入（见 §7.4）。 |
| 视频流复制失败的容器兼容兜底 | 仅保留手动一次 H.264 重编码重试；未复刻 Python 注释中关于 VP8/VP9/webm 容器的历史实测矩阵结论。 |

## 9. 证据与复跑命令

- 差分门禁：`node tools/parity/merge-parity.mjs`（退出码 0）
  - golden：`docs/round13/parity/merge.golden.json`（Python oracle 直调源仓函数录制）
  - actual：`docs/round13/parity/merge.actual.json`（TS core 纯函数直出）
  - 命令输出：`docs/round13/parity/merge-parity.log`
- 单测：`node --import tsx --test tools/merge/merge-core.test.ts tools/merge/merge-native.test.ts`
  - 结果：17/17 pass（7 纯函数 + 10 真实 ffmpeg），日志 `docs/round13/parity/merge-test.log`
- 真实产物：`.cache/round13/merge/sample/`（copy / srt+mov_text / burn / mkv+ass / reencode 五条链路），
  ffprobe 回读报告 `.cache/round13/merge/sample/sample-probe.json`
- 差分场景覆盖：scan 扫描、pair 配对（perfect / name_only / duration / m4a 优先 / 字幕关联 / 剩余快照）、
  selection 命中与未命中、force / 默认过滤、resolveSub 五类、命名冲突 `_1→_2`、argv 八例（四分支 + weba + 重编码 + ignore 空）、
  codecAuto（aac / opus / 空串）。
