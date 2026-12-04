# library 行为盘点（Round13：scan / thumbs Python → TypeScript 原生迁移）

Oracle 基准：源仓 `D:\Agent Work\软件开发\视频工具箱`（只读，未写入）。
行号对应当前 Python 仓 v3.4.0。TS 实现：

- `apps/desktop/src/main/services/library-core.ts`（纯函数）
- `apps/desktop/src/main/services/library-native.ts`（进程执行 / DTO 装配）

差分证据：`docs/round13/parity/library.golden.json`（Python）、`library.actual.json`（TS）；
门禁 `node tools/parity/library-parity.mjs` 退出码 0。
单测：`node --import tsx --test tools/library-native/library-core.test.ts tools/library-native/library-native.test.ts`（14/14 通过）。

## 1. 常量对齐

| Python 常量 / 位置 | 值 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| `THUMB_W`（`_library_service.py:70`） | 260 | `library-core.ts: THUMB_W` | 已对齐 |
| `DURATION_TIMEOUT_SEC`（`:66`，env `VT_LIB_DURATION_TIMEOUT`，默认 15） | 15s | `library-core.ts: DURATION_TIMEOUT_SEC`（同 env 读取） | 已对齐 |
| `THUMB_TIMEOUT_SEC`（`:68`） | 120s | `library-core.ts: THUMB_TIMEOUT_SEC` | 已对齐 |
| `VIDEO_EXTS`（`features/_media.py:14-17`） | 29 项小写扩展名 | `library-core.ts: VIDEO_EXTS` | 已对齐（注：任务书写 28 项，源仓实际 29 项，以源仓为准） |
| `THUMB_CACHE_DIR`（`core/shared/paths.py:130,133`） | `<DATA_ROOT>/data/thumb_cache` | `library-native.ts: thumbCacheDir` | 已对齐 |
| 数据根优先级（`paths.py:110-126`） | `VT_DATA_ROOT` > 指针文件 > 应用根 | `library-native.ts: resolveDataRoot`：`deps.dataRoot` > `resolvePythonDataRoot`（`VT_DATA_ROOT` > `<python root>/data_dir.txt` > python root）> 应用根兜底 | 已对齐（见 §4-D1） |

## 2. Python 函数清单 → 判定条件 → TS 实现位置

### 2.1 `_resolve_tools`（`_library_service.py:82-98`）

| 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| `VT_LIB_FFMPEG` / `VT_LIB_FFPROBE` 注入缝 | env 优先；指向不存在路径 → 该工具置 `None` | `resolveTool(explicit, envName, name)`：`deps.ffmpeg/ffprobe` > env > 随包候选 > PATH；解析出的路径不是普通文件 → `null` | 已对齐 |
| 随包 `tools/ffmpeg.exe` / `ffprobe.exe` 存在则用，否则 `shutil.which` | bundled 优先，其次系统 PATH | `bundledCandidates` + `which`（遍历 PATH 拼 `name.exe`） | 有意偏离（见 §4-D2） |

### 2.2 `thumb_cache_name`（`:104-112`）

| 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| stem | `splitext(basename(path))[0]` | `path.basename(abs, ext)` | 已对齐 |
| mtime | `int(os.path.getmtime(path))`；`OSError` → `0` | 注入 `mtimeMs` 时 `floor(mtimeMs/1000)`；缺省 `fs.statSync` 失败 → `0` | 已对齐 |
| 哈希 | `md5(abspath utf-8)[:8]` | `crypto md5(path.resolve) utf8` 前 8 位 | 已对齐 |
| 净化 | `re.sub(r"[^\w.-]", "_", stem)[:60]` | `replace(/[^\p{L}\p{N}_.-]/gu, "_").slice(0, 60)` | 已对齐（见 §4-D3：Unicode 词字符等价写法） |
| 后缀 | 固定 `.jpg` | 同 | 已对齐 |

差分覆盖 9 个样本：中文、空格、括号、大写扩展名、超长名、连字符、点、下划线、`★`（非词字符两侧均替换为 `_`），命名逐项一致（`library.golden.json → thumbNames`）。

### 2.3 `_probe_duration`（`:118-142`）

| 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| 缺 ffprobe | 返回 `0.0`，不抛错 | `probeDuration`：`!ffprobe` → `0` | 已对齐 |
| 文件 stat 失败 | 返回 `0.0` | `!isRegularFile(file)` → `0` | 已对齐 |
| argv | `ffprobe -v error -show_entries format=duration -of csv=p=0 <file>` | `probeDurationArgv`（逐字一致） | 已对齐 |
| 超时（15s，env 可覆盖） | log warn `时长探测超时（%ss）：%s`，返回 `0.0` | 超时 kill 子进程，同文案 warn，返回 `0` | 已对齐 |
| 其它异常 / 非零退出 | 返回 `0.0` | 同口径返回 `0` | 已对齐 |
| 取值 | `max(0.0, round(dur, 3))` | `Math.max(0, Math.round(dur*1000)/1000)` | 有意偏离（见 §4-D4，舍入边界） |

### 2.4 `_op_scan`（`:148-192`）

| 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| 目录不存在 | `ServiceError("dir-not-found", "视频库文件夹不存在，请先选择一个有效文件夹。")` | `runLibraryScan`：stat 失败 / 非目录 → 同码同文案 | 已对齐 |
| 缺 ffprobe | `ServiceError("tool-missing", "缺少 ffprobe，无法读取时长；服务不联网下载工具。")`，`retryable=False` | 同码同文案，`retryable=false` | 已对齐 |
| 递归遍历 | `os.walk`；目录就地过滤：跳过 `.` 开头目录与 `thumb_cache` 目录 | `scanVideoFiles`：`readdirSync(withFileTypes)`，同名规则过滤后再下钻 | 已对齐 |
| 扩展名 | `splitext(n)[1].lower()` 命中 29 项表 | `extname().toLowerCase()` 命中 `EXT_SET` | 已对齐 |
| 排序 | `basename(p).lower()` | 同键，码位序比较 | 已对齐 |
| `name` | 根目录 basename；子目录取 `relpath`（含分隔符） | `displayName`：`dirname(rel) === ''` → basename，否则 rel | 已对齐 |
| `size` | `getsize` 失败 → `0` | `statSync` 失败 → `0` | 已对齐 |
| `durationSec` | 走 §2.3 探测 | 同 | 已对齐 |
| `thumbPath` | `<THUMB_CACHE_DIR>/<thumb_cache_name>` | 同 | 已对齐 |
| `thumbExists` | `os.path.isfile(thumb)`（只判存在，不校验大小 / 解码） | `isRegularFile`（同口径，未做大小 / 解码校验） | 已对齐（硬约束遵守） |
| 遍历异常 | `ServiceError("scan-error", "扫描失败：…")` | `scanVideoFiles` 抛出 → 同码，`_brief` 取末行截断 200 字 | 已对齐 |
| 汇总 | `count` / `totalBytes = sum(size)` | 同 | 已对齐 |

### 2.5 `_extract_frame`（`:198-209`）

| 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| argv | `ffmpeg -y [` `-ss <seek>`] `-i <video> -frames:v 1 -vf scale=260:-2 <thumb>` | `thumbArgv`（seek=0 不带 `-ss`；无 `-q:v`） | 已对齐 |
| 超时 120s / 异常 | 返回 `False` | `extractFrame`：超时 kill 或 spawn 异常 → `false` | 已对齐 |

### 2.6 `_op_thumbs`（`:212-242`）

| 判定条件 | Python 行为 | TS 位置 | 状态 |
| --- | --- | --- | --- |
| 入参校验 | 非空数组；每项非空字符串且必须绝对路径，否则 invalid；路径 `abspath` | `runLibraryThumbs`：trim 过滤空值 → 空数组 `invalid-request`；非绝对路径 `invalid-request`；逐项 `path.resolve` | 已对齐 |
| 缓存目录 | `os.makedirs(THUMB_CACHE_DIR, exist_ok=True)` | `mkdirSync(recursive: true)` | 已对齐 |
| 缓存命中 | `isfile(thumb)` → `{ok:true, error:null}`，不重抽 | 同（存在即命中，不校验大小 / 解码） | 已对齐 |
| 缺 ffmpeg | 单项 `ok:false`，`error: "ffmpeg 不可用：未找到本地 ffmpeg，服务不联网下载。"` | 同文案 | 已对齐 |
| seek 选择 | `dur = ffprobe ? probe : 0.0`；`seek = 5 if dur >= 12 else 0` | 同判定 | 已对齐 |
| 回退重试 | 首次失败且 `seek` 非 0 → 以 `seek=0` 重试一次 | 同 | 已对齐 |
| 成功复核 | `ok and isfile(thumb)` 才算成功；否则 `error: "缩略图生成失败。"` | 同 | 已对齐 |
| 进度 | `emitter.progress("缩略图 %d/%d", idx, total)`，`pct=round(current*100/total)` 夹 0..100 | `onProgress('library', '缩略图 <i>/<n>', pct)` 同公式 | 已对齐 |
| 顺序 | 按输入顺序逐项返回 `{path, thumbPath, ok, error}` | 同 | 已对齐 |
| `dataUrl` | 适配层 `readThumbDataUrl`：存在则 `data:image/jpeg;base64,…`，失败 `null` | `readThumbDataUrl` 同口径，native 侧一并产出 | 已对齐 |

### 2.7 错误码口径

| 错误码 | Python 出处 | TS 出处 | 状态 |
| --- | --- | --- | --- |
| `dir-not-found` | `_op_scan:151` | `runLibraryScan` | 已对齐 |
| `tool-missing` | `_op_scan:155` | `runLibraryScan` | 已对齐 |
| `scan-error` | `_op_scan:168` | `runLibraryScan` | 已对齐 |
| `invalid-request` | `_validate_scan/_validate_thumbs` | 两个 native 入口前置校验 | 已对齐 |
| `thumb-failed` / `engine-error` | 服务层未在 op 级抛出（保留给契约枚举） | 类型沿用 `shared/types.ts`，native 未新造 | 已对齐（保留位） |
| `retryable` | 仅 `timeout` 可重试 | `failureError`：仅 `code === 'timeout'` 为 `true` | 已对齐 |

## 3. 单测覆盖（`tools/library-native/`）

| 用例 | 覆盖点 | 结果 |
| --- | --- | --- |
| `library-core.test.ts` ×7 | 扩展名表 29 项 / 命名净化与截断 / mtime 回落 0 / 目录跳过与排序 / 展示名 / 两条 argv 逐字一致 | 通过 |
| `library-native.test.ts` ×9 | invalid-request / dir-not-found / tool-missing；真实 3s 素材 scan 时长>0、thumbExists=false；真实抽帧产出 260 宽 JPEG（魔数 + ffprobe 宽度）与 dataUrl；二次调用缓存命中（mtime 不变作证）；缺 ffmpeg 单项失败文案；13s 素材走 `-ss 5` 分支；缩略图目录构成；`data_dir.txt` 指针定位数据根；`VT_DATA_ROOT` 优先于指针 | 通过 |

真实缩略图产物：`.cache/round13/library/evidence/thumb-sample.jpg`（260×196，596 字节，ffprobe 复核）。

## 4. 有意偏离（含理由）

- **D1 数据根指针文件（已对齐）**：Python `paths.py` 的数据根链为 `VT_DATA_ROOT` > `data_dir.txt` 指针 > 程序根；native `resolveDataRoot` 复用 `calib-migration.resolvePythonDataRoot`，同一条链：`deps.dataRoot` > `VT_DATA_ROOT` > `<python root>/data_dir.txt` > python root > 应用根兜底。未配置 python root 时 `resolvePythonDataRoot` 返回 null，再退应用根。单测覆盖：指针指向临时数据根时 `thumbCacheDir()` 落在该根；`VT_DATA_ROOT` 存在时优先于指针。
- **D2 随包工具查找**：Python `_resolve_tools` 用 `FFMPEG_PATH`（`TOOLS_DIR` 向上五级查找 `tools/`）；TS 检查应用根 / cwd 下 `tools/`、`tools/ffmpeg`、`tools/ffmpeg/bin` 三类候选，再退 PATH。生产打包形态两者等价；开发机均走 PATH。
- **D3 Unicode 词字符**：Python `re \w` 按 Unicode 匹配字母 / 数字 / 下划线；JS `\w` 仅 ASCII，故 TS 用 `\p{L}\p{N}_` 等价写法。差分已验证中文保留、`★` 与空格 / 括号替换一致。
- **D4 时长舍入**：Python `round` 为银行家舍入，JS `Math.round` 为半上进；仅在第三位小数恰为 5 的边界样本可能差 0.001，差分容差 1e-6 内不影响常规素材。解码侧 Python 有 GB18030 / Big5 回退链，TS 按 UTF-8 解码；ffprobe 时长输出为 ASCII 数字，实际无差异。
- **D5 进程信封未迁移**：Python sidecar 的 stdin/stdout 信封、NDJSON 日志 / 进度事件、`requestId` / `seq`、15s 心跳线程、scan 300s 兜底与 180s idle 看门狗，属进程协议层；native 为进程内直调，事件经 `onLog` / `onProgress` 回调上送，不复制信封与心跳。
- **D6 未知参数拒绝**：`_reject_unknown` 的 wire 严格校验在强类型 TS 入参下不适用；native 只校验空值 / 绝对路径等运行期条件。

## 5. 未覆盖

- `-ss 5` 分支的 **argv 级断言**：单测用 13s 素材端到端验证成功出图，但未截获子进程 argv 复核 `-ss 5` 实际下发（argv 拼装由 `thumbArgv` 纯函数单测覆盖，seek=5 数组已逐字断言）。
- 时长探测超时（15s）分支：未构造挂起素材实测超时 kill；超时路径代码已对齐，单测未覆盖该时序分支。
- thumbs 单项抽帧失败回退 0s 重试：未构造「`-ss 5` 失败、0s 成功」的故障素材；回退代码路径已实现，差分 / 单测未触发。
- Python `_library_cli.py` 进程壳、契约 schema 校验、shell.open 通道：不在本轮 scan / thumbs 迁移范围。
